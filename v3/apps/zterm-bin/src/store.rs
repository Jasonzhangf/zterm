//! Shared persistence, loopback HTTP/1.1 framing, handshake handler,
//! transactional outbox store, relay directory store, and fail-closed legacy importer.

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use pipeline_runtime::operators::timer::{CircuitBreakerState, CircuitState};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use zterm_v3_l1_agent_delivery::{
    eval_inbox_delivery, step_outbox_delivery, DeliveryEvent, DeliveryState, InboxEvalIn,
    OutboxStepIn,
};
use zterm_v3_l1_transport_mux::{
    check_credential_domain_isolation, CredentialCheckIn, CredentialDomain,
    CredentialTargetSurface, DEFAULT_CREDENTIAL_ISOLATION_POLICY, DEFAULT_CREDENTIAL_SCOPE_POLICY,
};
use zterm_v3_l2::{run_agent_delivery_circuit, AgentDeliveryCircuitPolicy, AgentDeliveryRequest};
use zterm_v3_protocol::{
    negotiate_handshake, HandshakeHello, HandshakeOutcome, HandshakeRejectCode,
    PROTOCOL_MAJOR_VERSION, REQUIRED_V3_CAPABILITIES, REX_API_REVISION,
};

const MAX_HTTP_BODY_BYTES: usize = 4 * 1024 * 1024;
const CORS_HEADERS: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-Correlation-Id\r\n";
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);
static PROCESS_START: OnceLock<Instant> = OnceLock::new();

pub fn monotonic_ms() -> u64 {
    let origin = PROCESS_START.get_or_init(Instant::now);
    u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX)
}

pub fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("create dir {} failed: {err}", parent.display()))?;
        }
    }
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|err| format!("serialize {} failed: {err}", path.display()))?;
    let seq = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("state.json");
    let tmp_path = path.with_file_name(format!(".{file_name}.tmp-{}-{seq}", std::process::id()));
    let write_res = (|| -> Result<(), String> {
        let mut file = File::create(&tmp_path)
            .map_err(|err| format!("create temp {} failed: {err}", tmp_path.display()))?;
        file.write_all(&bytes)
            .map_err(|err| format!("write temp {} failed: {err}", tmp_path.display()))?;
        file.sync_all()
            .map_err(|err| format!("fsync temp {} failed: {err}", tmp_path.display()))?;
        Ok(())
    })();
    if let Err(err) = write_res {
        if let Err(rm_err) = fs::remove_file(&tmp_path) {
            return Err(format!("{err} (cleanup failed: {rm_err})"));
        }
        return Err(err);
    }
    fs::rename(&tmp_path, path)
        .map_err(|err| format!("rename {} -> {} failed: {err}", tmp_path.display(), path.display()))
}

pub fn read_json_or_default<T: DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    if !path.exists() {
        return Ok(T::default());
    }
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("read {} failed: {err}", path.display()))?;
    serde_json::from_str(&raw)
        .map_err(|err| format!("parse {} failed (fail-closed): {err}", path.display()))
}

// ---------------------------------------------------------------------------
// Minimal loopback HTTP/1.1 helpers (shared by daemon, relay, and CLI)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub query: String,
    pub body: Vec<u8>,
}

pub fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn query_param(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if percent_decode(k) == key {
            return Some(percent_decode(v));
        }
    }
    None
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 { u32::from(chunk[1]) } else { 0 };
        let b2 = if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3f) as usize] as char } else { '=' });
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if clean.len() % 4 != 0 {
        return Err("invalid base64 length".to_owned());
    }
    let val = |b: u8| -> Result<Option<u32>, String> {
        match b {
            b'A'..=b'Z' => Ok(Some(u32::from(b - b'A'))),
            b'a'..=b'z' => Ok(Some(u32::from(b - b'a' + 26))),
            b'0'..=b'9' => Ok(Some(u32::from(b - b'0' + 52))),
            b'+' => Ok(Some(62)),
            b'/' => Ok(Some(63)),
            b'=' => Ok(None),
            other => Err(format!("invalid base64 character byte 0x{other:02x}")),
        }
    };
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks(4) {
        let v0 = val(chunk[0])?.ok_or_else(|| "unexpected base64 padding".to_owned())?;
        let v1 = val(chunk[1])?.ok_or_else(|| "unexpected base64 padding".to_owned())?;
        let v2 = val(chunk[2])?;
        let v3 = val(chunk[3])?;
        let triple = (v0 << 18) | (v1 << 12) | (v2.unwrap_or(0) << 6) | v3.unwrap_or(0);
        out.push(((triple >> 16) & 0xff) as u8);
        if v2.is_some() {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if v3.is_some() {
            out.push((triple & 0xff) as u8);
        }
    }
    Ok(out)
}

fn write_http_head(
    stream: &mut TcpStream,
    status_line: &str,
    extra_headers: &str,
    label: &str,
) -> Result<(), String> {
    let header = format!("{status_line}\r\n{CORS_HEADERS}{extra_headers}\r\n\r\n");
    stream
        .write_all(header.as_bytes())
        .and_then(|()| stream.flush())
        .map_err(|err| format!("write {label} failed: {err}"))
}

pub fn write_sse_headers(stream: &mut TcpStream) -> Result<(), String> {
    write_http_head(
        stream,
        "HTTP/1.1 200 OK",
        "Content-Type: text/event-stream\r\nCache-Control: no-cache\r\nX-Accel-Buffering: no\r\nConnection: close",
        "SSE headers",
    )
}

pub fn json_locked_list<T, F>(
    lock: &std::sync::Mutex<T>,
    err_code: &str,
    build: F,
) -> (u16, &'static str, Value)
where
    F: FnOnce(&T) -> Value,
{
    match lock.lock() {
        Ok(guard) => (200, "OK", build(&guard)),
        Err(err) => (
            500,
            "Internal Server Error",
            json!({ "error": err_code, "message": err.to_string() }),
        ),
    }
}

pub fn write_sse_event(stream: &mut TcpStream, event: &str, data: &Value) -> Result<(), String> {
    let json_text = serde_json::to_string(data)
        .map_err(|err| format!("serialize SSE payload failed: {err}"))?;
    let frame = format!("event: {event}\ndata: {json_text}\n\n");
    stream
        .write_all(frame.as_bytes())
        .and_then(|()| stream.flush())
        .map_err(|err| format!("write SSE event failed: {err}"))
}

pub fn read_http_request(stream: &mut TcpStream) -> Result<Option<HttpRequest>, String> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|err| format!("set read timeout failed: {err}"))?;
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    let n = reader
        .read_line(&mut request_line)
        .map_err(|err| format!("read request line failed: {err}"))?;
    if n == 0 {
        return Ok(None);
    }
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "malformed HTTP request line: missing method".to_owned())?
        .to_owned();
    let raw_target = parts
        .next()
        .ok_or_else(|| "malformed HTTP request line: missing target".to_owned())?;
    let (raw_path, raw_query) = raw_target
        .split_once('?')
        .unwrap_or((raw_target, ""));
    let path = raw_path.to_owned();
    let query = raw_query.to_owned();

    let mut content_length: usize = 0;
    loop {
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|err| format!("read header line failed: {err}"))?;
        if read == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                content_length = val
                    .trim()
                    .parse::<usize>()
                    .map_err(|err| format!("invalid Content-Length: {err}"))?;
            }
        }
    }
    if content_length > MAX_HTTP_BODY_BYTES {
        return Err(format!("HTTP body exceeds max size {MAX_HTTP_BODY_BYTES}"));
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader
            .read_exact(&mut body)
            .map_err(|err| format!("read HTTP body failed: {err}"))?;
    }
    Ok(Some(HttpRequest { method, path, query, body }))
}

pub fn write_http_empty(stream: &mut TcpStream, status: u16, reason: &str) -> Result<(), String> {
    write_http_head(
        stream,
        &format!("HTTP/1.1 {status} {reason}"),
        "Content-Length: 0\r\nConnection: close",
        "HTTP empty response",
    )
}

pub fn write_http_json(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    payload: &Value,
) -> Result<(), String> {
    let body = serde_json::to_vec(payload)
        .map_err(|err| format!("serialize HTTP response failed: {err}"))?;
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\n{CORS_HEADERS}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(header.as_bytes())
        .and_then(|()| stream.write_all(&body))
        .and_then(|()| stream.flush())
        .map_err(|err| format!("write HTTP response failed: {err}"))
}

pub fn http_request_json(
    addr: &str,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
) -> Result<(u16, String), String> {
    let mut stream = TcpStream::connect(addr)
        .map_err(|err| format!("connect {addr} failed: {err}"))?;
    if let Err(err) = stream.set_nodelay(true) {
        eprintln!("http client set_nodelay warning: {err}");
    }
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|err| format!("set read timeout failed: {err}"))?;
    let body_bytes = body.unwrap_or(&[]);
    let content_header = if body.is_some() {
        "Content-Type: application/json\r\n"
    } else {
        ""
    };
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\n{content_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body_bytes.len()
    );
    stream
        .write_all(req.as_bytes())
        .and_then(|()| stream.write_all(body_bytes))
        .and_then(|()| stream.flush())
        .map_err(|err| format!("send HTTP request failed: {err}"))?;

    let mut raw = String::new();
    stream
        .read_to_string(&mut raw)
        .map_err(|err| format!("read HTTP response failed: {err}"))?;
    let (head, resp_body) = raw
        .split_once("\r\n\r\n")
        .or_else(|| raw.split_once("\n\n"))
        .ok_or_else(|| "malformed HTTP response: missing header separator".to_owned())?;
    let status_line = head.lines().next().unwrap_or("");
    let status = status_line
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| format!("malformed HTTP status line: {status_line}"))?
        .parse::<u16>()
        .map_err(|err| format!("invalid HTTP status code: {err}"))?;
    Ok((status, resp_body.to_owned()))
}

pub fn serve_listener<F>(
    listener: TcpListener,
    stop: &AtomicBool,
    handler: F,
) -> Result<(), String>
where
    F: Fn(HttpRequest) -> (u16, &'static str, Value),
{
    listener
        .set_nonblocking(true)
        .map_err(|err| format!("set nonblocking failed: {err}"))?;
    while !stop.load(Ordering::Acquire) {
        match listener.accept() {
            Ok((mut stream, _peer)) => {
                if let Err(err) = stream.set_nonblocking(false) {
                    eprintln!("http accept set_nonblocking error: {err}");
                    continue;
                }
                if let Err(err) = stream.set_nodelay(true) {
                    eprintln!("http accept set_nodelay warning: {err}");
                }
                let (status, reason, payload) = match read_http_request(&mut stream) {
                    Ok(Some(req)) if req.method == "OPTIONS" => {
                        if let Err(err) = write_http_empty(&mut stream, 204, "No Content") {
                            eprintln!("http options write error: {err}");
                        }
                        continue;
                    }
                    Ok(Some(req)) => handler(req),
                    Ok(None) => continue,
                    Err(err) => (400, "Bad Request", json!({ "error": "BAD_REQUEST", "message": err })),
                };
                if let Err(err) = write_http_json(&mut stream, status, reason, &payload) {
                    eprintln!("http write error: {err}");
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(1));
            }
            Err(err) => return Err(format!("accept failed: {err}")),
        }
    }
    Ok(())
}

pub fn bind_and_serve<F>(role: &str, bind: &str, state_dir: &Path, handler: F) -> Result<(), String>
where
    F: Fn(HttpRequest) -> (u16, &'static str, Value),
{
    let listener =
        TcpListener::bind(bind).map_err(|err| format!("{role} bind {bind} failed: {err}"))?;
    let bound = listener
        .local_addr()
        .map_err(|err| format!("{role} local_addr failed: {err}"))?;
    eprintln!("zterm {role} listening on http://{bound} (state_dir={})", state_dir.display());
    let stop = AtomicBool::new(false);
    serve_listener(listener, &stop, handler)
}

pub fn handle_v3_handshake(body: &[u8], server_host_id: &str) -> (u16, &'static str, Value) {
    let hello: HandshakeHello = match serde_json::from_slice(body) {
        Ok(parsed) => parsed,
        Err(err) => {
            return (
                400,
                "Bad Request",
                json!({
                    "outcome": "reject",
                    "error": "INVALID_HANDSHAKE_FRAME",
                    "message": err.to_string(),
                }),
            );
        }
    };
    let outcome = negotiate_handshake(
        &hello,
        server_host_id,
        REQUIRED_V3_CAPABILITIES,
        REQUIRED_V3_CAPABILITIES,
    );
    let (status, reason) = match &outcome {
        HandshakeOutcome::Accept(_) => (200, "OK"),
        HandshakeOutcome::Reject(rej) => match rej.code {
            HandshakeRejectCode::VersionMismatch | HandshakeRejectCode::RexRevisionMismatch => {
                (426, "Upgrade Required")
            }
            HandshakeRejectCode::EmptyClientId | HandshakeRejectCode::MissingCapability => {
                (400, "Bad Request")
            }
        },
    };
    let payload = serde_json::to_value(outcome)
        .unwrap_or_else(|err| json!({ "error": "SERIALIZE_ERROR", "message": err.to_string() }));
    (status, reason, payload)
}

// ---------------------------------------------------------------------------
// Transactional Outbox Delivery Store (delegates to L1/L2 agent-delivery)
// ---------------------------------------------------------------------------

pub fn fnv1a_64(input: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn delivery_state_label(code: u16) -> &'static str {
    if code == DeliveryState::Received as u16 {
        "received"
    } else if code == DeliveryState::Delivered as u16 {
        "delivered"
    } else if code == DeliveryState::Consumed as u16 {
        "consumed"
    } else if code == DeliveryState::ResultUnknown as u16 {
        "resultUnknown"
    } else {
        "deadLetter"
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EnqueueDeliveryRequest {
    pub client_request_id: String,
    pub payload: String,
    #[serde(default)]
    pub target: Option<String>,
    #[serde(default)]
    pub attempt_count: Option<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryRecord {
    pub client_request_id: String,
    pub message_id: String,
    pub payload: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub state: String,
    pub state_code: u16,
    pub revision: u64,
    pub attempts: u8,
    pub created_mono_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dlq_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OutboxDiskState {
    revision: u64,
    deliveries: Vec<DeliveryRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueOutcome {
    pub deduplicated: bool,
    pub quarantined_dlq: bool,
    pub delivery: DeliveryRecord,
}

pub struct DeliveryOutboxStore {
    file_path: PathBuf,
    disk: OutboxDiskState,
    policy: AgentDeliveryCircuitPolicy,
}

impl DeliveryOutboxStore {
    pub fn open(state_dir: &Path) -> Result<Self, String> {
        let file_path = state_dir.join("deliveries.json");
        let disk = read_json_or_default(&file_path)?;
        Ok(Self {
            file_path,
            disk,
            policy: AgentDeliveryCircuitPolicy::default(),
        })
    }

    pub fn list(&self) -> (&[DeliveryRecord], usize) {
        let dlq_count = self
            .disk
            .deliveries
            .iter()
            .filter(|rec| rec.state_code == DeliveryState::DeadLetter as u16)
            .count();
        (&self.disk.deliveries, dlq_count)
    }

    pub fn enqueue(&mut self, req: EnqueueDeliveryRequest) -> Result<EnqueueOutcome, String> {
        let req_id = req.client_request_id.trim();
        if req_id.is_empty() {
            return Err("clientRequestId must be non-empty".to_owned());
        }
        if req.payload.is_empty() {
            return Err("payload must be non-empty".to_owned());
        }
        let key_hash = fnv1a_64(req_id);
        let attempts = req.attempt_count.unwrap_or(1).max(1);
        let now_ms = monotonic_ms();

        let mut seen_ring = vec![None; self.disk.deliveries.len().max(1)];
        for (idx, existing) in self.disk.deliveries.iter().enumerate() {
            seen_ring[idx] = Some(fnv1a_64(&existing.client_request_id));
        }

        let inbox_eval = eval_inbox_delivery(
            &self.policy.inbox,
            InboxEvalIn {
                breaker_state: CircuitBreakerState {
                    phase: CircuitState::Closed,
                    failure_streak: 0,
                    success_streak: 0,
                    opened_at_ms: None,
                },
                request_key_hash: key_hash,
                last_fired_ms: None,
                debounce_since_ms: None,
                now_mono_ms: now_ms,
                ring_cursor: 0,
                attempt_count: attempts,
                last_failed: attempts > 1,
            },
            &seen_ring,
        )
        .map_err(|err| err.to_owned())?;

        if inbox_eval.gate.duplicate {
            if let Some(existing) = self
                .disk
                .deliveries
                .iter()
                .find(|rec| rec.client_request_id == req_id)
                .cloned()
            {
                let quarantined = existing.state_code == DeliveryState::DeadLetter as u16;
                return Ok(EnqueueOutcome {
                    deduplicated: true,
                    quarantined_dlq: quarantined,
                    delivery: existing,
                });
            }
        }

        let prev_rev = self.disk.revision;
        let next_rev = prev_rev.saturating_add(1);
        let message_id = format!("msg-{key_hash:016x}-{next_rev}");

        // Step 1: persist in Received state BEFORE running dispatch FSM (Transactional Outbox).
        let mut record = DeliveryRecord {
            client_request_id: req_id.to_owned(),
            message_id,
            payload: req.payload,
            target: req.target,
            state: delivery_state_label(DeliveryState::Received as u16).to_owned(),
            state_code: DeliveryState::Received as u16,
            revision: next_rev,
            attempts,
            created_mono_ms: now_ms,
            dlq_reason: None,
        };
        self.disk.revision = next_rev;
        self.disk.deliveries.push(record.clone());
        atomic_write_json(&self.file_path, &self.disk)?;

        // Step 2: delegate dispatch / poison-pill DLQ decision to L1/L2 chips.
        let quarantined = inbox_eval.poison_quarantined;
        let final_state_code = if quarantined {
            let dlq_step = step_outbox_delivery(
                &self.policy.outbox,
                OutboxStepIn {
                    current_state: DeliveryState::Received as u16,
                    event_code: DeliveryEvent::QuarantineDlq as u16,
                    revision: next_rev,
                    persisted_on_disk: true,
                    has_idempotency_key: true,
                    allow_transition: true,
                },
            )
            .map_err(|err| err.to_owned())?;
            record.dlq_reason = Some(format!(
                "attempt_count ({attempts}) reached poison-pill limit ({})",
                self.policy.inbox.poison_attempt_limit
            ));
            dlq_step.transition.next_state
        } else {
            let circuit_req = AgentDeliveryRequest {
                path: "deliveries/outbox",
                endpoint: "100.64.0.1:8080",
                frame: b"ZTV3DLV:outbox",
                version_text: "v3.0.0",
                peers: &[],
                seen_keys: &seen_ring,
                breaker_state: CircuitBreakerState {
                    phase: CircuitState::Closed,
                    failure_streak: 0,
                    success_streak: 0,
                    opened_at_ms: None,
                },
                request_key_hash: key_hash,
                now_mono_ms: now_ms,
                active_generation: prev_rev,
                caller_generation: next_rev,
                active_revision: prev_rev,
                incoming_revision: next_rev,
                current_state: DeliveryState::Received as u16,
                event_code: DeliveryEvent::DispatchAck as u16,
                attempt_count: attempts,
                persisted_on_disk: true,
                has_idempotency_key: true,
            };
            let circuit_out = run_agent_delivery_circuit(&self.policy, &circuit_req)?;
            circuit_out.next_state
        };

        record.state_code = final_state_code;
        record.state = delivery_state_label(final_state_code).to_owned();
        if let Some(slot) = self.disk.deliveries.last_mut() {
            *slot = record.clone();
        }
        atomic_write_json(&self.file_path, &self.disk)?;

        Ok(EnqueueOutcome {
            deduplicated: false,
            quarantined_dlq: quarantined,
            delivery: record,
        })
    }
}

// ---------------------------------------------------------------------------
// Relay Directory Store (enforces credential domain isolation via L1 chip)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RelayRegisterRequest {
    pub device_id: String,
    pub daemon_host_id: String,
    pub endpoint: String,
    pub token_domain: String,
    pub target_surface: String,
    pub signal_url_from_relay: bool,
    pub signal_token: String,
    #[serde(default)]
    pub daemon_auth_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RelayDirectoryEntry {
    pub device_id: String,
    pub daemon_host_id: String,
    pub endpoint: String,
    pub registered_mono_ms: u64,
    pub revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RelayDiskState {
    revision: u64,
    entries: Vec<RelayDirectoryEntry>,
}

pub struct RelayDirectoryStore {
    file_path: PathBuf,
    disk: RelayDiskState,
}

impl RelayDirectoryStore {
    pub fn open(state_dir: &Path) -> Result<Self, String> {
        let file_path = state_dir.join("relay-directory.json");
        let disk = read_json_or_default(&file_path)?;
        Ok(Self { file_path, disk })
    }

    pub fn entries(&self) -> &[RelayDirectoryEntry] {
        &self.disk.entries
    }

    pub fn register(&mut self, req: RelayRegisterRequest) -> Result<RelayDirectoryEntry, (u16, String)> {
        if req.device_id.trim().is_empty()
            || req.daemon_host_id.trim().is_empty()
            || req.signal_token.trim().is_empty()
        {
            return Err((
                400,
                "deviceId, daemonHostId, and signalToken must be non-empty".to_owned(),
            ));
        }
        if let Some(ref auth_tok) = req.daemon_auth_token {
            if auth_tok == &req.signal_token {
                return Err((
                    403,
                    "CREDENTIAL_DOMAIN_VIOLATION: signalToken must not equal daemonAuthToken"
                        .to_owned(),
                ));
            }
        }
        let domain = match req.token_domain.as_str() {
            "relay-signal-token" => CredentialDomain::RelaySignalToken,
            "daemon-auth-token" => CredentialDomain::DaemonAuthToken,
            other => {
                return Err((
                    400,
                    format!("unknown tokenDomain: {other}"),
                ));
            }
        };
        let target_surface = match req.target_surface.as_str() {
            "relay-signaling" => CredentialTargetSurface::RelaySignaling,
            "daemon-rpc" => CredentialTargetSurface::DaemonRpc,
            other => {
                return Err((
                    400,
                    format!("unknown targetSurface: {other}"),
                ));
            }
        };
        let scope_path = match target_surface {
            CredentialTargetSurface::RelaySignaling => "relay/register",
            CredentialTargetSurface::DaemonRpc => "daemon/rpc",
        };
        let check = check_credential_domain_isolation(
            &DEFAULT_CREDENTIAL_ISOLATION_POLICY,
            &DEFAULT_CREDENTIAL_SCOPE_POLICY,
            CredentialCheckIn {
                domain,
                target_surface,
                signal_url_from_relay: req.signal_url_from_relay,
                scope_path,
                endpoint: &req.endpoint,
                ttl_token: "30",
            },
        )
        .map_err(|err| (500, err.to_owned()))?;
        if !check.domain_allowed || !check.admitted {
            return Err((
                403,
                format!(
                    "CREDENTIAL_DOMAIN_VIOLATION: domain_allowed={} path_allowed={} host_valid={}",
                    check.domain_allowed, check.scope.path_allowed, check.scope.host_valid
                ),
            ));
        }

        let next_rev = self.disk.revision.saturating_add(1);
        let entry = RelayDirectoryEntry {
            device_id: req.device_id.trim().to_owned(),
            daemon_host_id: req.daemon_host_id.trim().to_owned(),
            endpoint: req.endpoint.trim().to_owned(),
            registered_mono_ms: monotonic_ms(),
            revision: next_rev,
        };
        self.disk.revision = next_rev;
        self.disk
            .entries
            .retain(|item| !(item.device_id == entry.device_id && item.daemon_host_id == entry.daemon_host_id));
        self.disk.entries.push(entry.clone());
        atomic_write_json(&self.file_path, &self.disk).map_err(|err| (500, err))?;
        Ok(entry)
    }
}

// ---------------------------------------------------------------------------
// One-Shot Fail-Closed Read-Only Legacy Config Importer
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedHost {
    pub id: String,
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportedRelayAccount {
    pub id: String,
    pub relay_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct V3ImportedConfig {
    pub schema_version: u16,
    pub protocol_major: u16,
    pub rex_api_revision: u32,
    pub hosts: Vec<ImportedHost>,
    pub relay_accounts: Vec<ImportedRelayAccount>,
    pub tmux_sockets: Vec<String>,
    pub ignored_legacy_fields: Vec<String>,
}

fn require_non_empty_str<'a>(obj: &'a serde_json::Map<String, Value>, keys: &[&str], ctx: &str) -> Result<&'a str, String> {
    for key in keys {
        if let Some(val) = obj.get(*key) {
            let s = val
                .as_str()
                .ok_or_else(|| format!("legacy import failed: {ctx}.{key} must be a string"))?;
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Err(format!("legacy import failed: {ctx}.{key} must be non-empty"));
            }
            return Ok(trimmed);
        }
    }
    Err(format!("legacy import failed: {ctx} missing required field ({})", keys.join("|")))
}

fn collect_tmux_sockets(value: &Value, ctx: &str, out: &mut Vec<String>) -> Result<(), String> {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.contains('\0') {
                return Err(format!("legacy import failed: {ctx} contains invalid socket path"));
            }
            out.push(trimmed.to_owned());
            Ok(())
        }
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("legacy import failed: {ctx}[{idx}] must be a string"))?;
                let trimmed = s.trim();
                if trimmed.is_empty() || trimmed.contains('\0') {
                    return Err(format!("legacy import failed: {ctx}[{idx}] invalid socket path"));
                }
                out.push(trimmed.to_owned());
            }
            Ok(())
        }
        _ => Err(format!("legacy import failed: {ctx} must be string or string[]")),
    }
}

/// Strictly read-only importer migrating legacy hosts, Relay accounts, and
/// `zterm.android.daemon.tmux` socket paths into a fresh v3 config file.
/// Fails closed on malformed input without creating or modifying `out_path`.
pub fn import_legacy_config(input_path: &Path, out_path: &Path) -> Result<V3ImportedConfig, String> {
    let abs_in = fs::canonicalize(input_path)
        .map_err(|err| format!("legacy import failed: cannot access input {}: {err}", input_path.display()))?;
    if let Ok(abs_out) = fs::canonicalize(out_path) {
        if abs_in == abs_out {
            return Err("legacy import failed: output path must differ from input path".to_owned());
        }
    } else if input_path == out_path {
        return Err("legacy import failed: output path must differ from input path".to_owned());
    }

    let raw = fs::read_to_string(&abs_in)
        .map_err(|err| format!("legacy import failed: read {} error: {err}", abs_in.display()))?;
    let root: Value = serde_json::from_str(&raw)
        .map_err(|err| format!("legacy import failed: malformed JSON: {err}"))?;
    let obj = root
        .as_object()
        .ok_or_else(|| "legacy import failed: root document must be a JSON object".to_owned())?;

    let mut hosts = Vec::new();
    let mut relay_accounts = Vec::new();
    let mut tmux_sockets = Vec::new();
    let mut ignored_legacy_fields = Vec::new();

    for (key, val) in obj {
        match key.as_str() {
            "hosts" => {
                let arr = val
                    .as_array()
                    .ok_or_else(|| "legacy import failed: hosts must be an array".to_owned())?;
                for (idx, item) in arr.iter().enumerate() {
                    let hobj = item
                        .as_object()
                        .ok_or_else(|| format!("legacy import failed: hosts[{idx}] must be an object"))?;
                    let id = require_non_empty_str(hobj, &["id", "name"], &format!("hosts[{idx}]"))?;
                    let endpoint =
                        require_non_empty_str(hobj, &["endpoint", "host"], &format!("hosts[{idx}]"))?;
                    hosts.push(ImportedHost {
                        id: id.to_owned(),
                        endpoint: endpoint.to_owned(),
                    });
                }
            }
            "relayAccounts" | "relay_accounts" => {
                let arr = val
                    .as_array()
                    .ok_or_else(|| format!("legacy import failed: {key} must be an array"))?;
                for (idx, item) in arr.iter().enumerate() {
                    let aobj = item
                        .as_object()
                        .ok_or_else(|| format!("legacy import failed: {key}[{idx}] must be an object"))?;
                    let id = require_non_empty_str(aobj, &["id", "accountId"], &format!("{key}[{idx}]"))?;
                    let relay_url =
                        require_non_empty_str(aobj, &["relayUrl", "url"], &format!("{key}[{idx}]"))?;
                    relay_accounts.push(ImportedRelayAccount {
                        id: id.to_owned(),
                        relay_url: relay_url.to_owned(),
                    });
                }
            }
            "zterm.android.daemon.tmux" => {
                collect_tmux_sockets(val, "zterm.android.daemon.tmux", &mut tmux_sockets)?;
            }
            other => {
                ignored_legacy_fields.push(other.to_owned());
            }
        }
    }

    ignored_legacy_fields.sort();
    let migrated = V3ImportedConfig {
        schema_version: 3,
        protocol_major: PROTOCOL_MAJOR_VERSION,
        rex_api_revision: REX_API_REVISION,
        hosts,
        relay_accounts,
        tmux_sockets,
        ignored_legacy_fields,
    };
    atomic_write_json(out_path, &migrated)?;
    Ok(migrated)
}
