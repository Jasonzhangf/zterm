//! Stateless loopback HTTP/JSON daemon server (`zterm daemon`).
//!
//! Enforces the daemon zero-client-state invariant:
//! - Owns physical transport, isolated tmux source access, persistent Transactional Outbox,
//!   schedules, File/Clipboard Hub, remote-window preview target, and bounded debug ring.
//! - Stores ZERO logical client session state (`activeTab`, `viewport`, `clientSessionId`, `widthMode`).

use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use zterm_v3_exec_source_backend::{DaemonMirrorFactsIn, TmuxExecutor};
use zterm_v3_l1_file_hub::{
    evaluate_file_path, resolve_contained_path, step_transfer_window, FilePathCheckIn,
    TransferWindowIn, DEFAULT_FILE_PATH_POLICY, DEFAULT_TRANSFER_WINDOW_POLICY,
    NATIVE_WRITE_BATCH_CHUNKS, SEND_HIGH_WATERMARK_BYTES, SEND_LOW_WATERMARK_BYTES,
    UPLOAD_WINDOW_CHUNKS, WIRE_CHUNK_BYTES,
};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, REX_API_REVISION};

use crate::files_api::FilesAndClipboardStore;
use crate::observability::EventRingBuffer;
use crate::remote_window_api::RemoteWindowState;
use crate::schedules::{spawn_schedule_runner, ScheduleStore};
use crate::sessions_api::{snapshot_to_json, SessionControlState};
use crate::store::{
    handle_v3_handshake, monotonic_ms, percent_decode, query_param, read_http_request,
    write_http_empty, write_http_json, DeliveryOutboxStore, EnqueueDeliveryRequest, HttpRequest,
};

#[derive(Debug, Clone)]
pub struct DaemonConfig {
    pub bind: String,
    pub state_dir: PathBuf,
    pub tmux_socket: Option<PathBuf>,
    pub host_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CreateSessionRequest {
    name: String,
    #[serde(default = "default_cols")]
    cols: u16,
    #[serde(default = "default_rows")]
    rows: u16,
}

fn default_cols() -> u16 {
    80
}

fn default_rows() -> u16 {
    24
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SessionInputRequest {
    data: String,
    #[serde(default)]
    include_buffer: bool,
    #[serde(default)]
    raw: bool,
}

fn send_raw_literal(tmux: &TmuxExecutor, session_name: &str, data: &str) -> Result<usize, String> {
    let sock = tmux.socket_path().ok_or_else(|| {
        "mutating tmux operations require an explicit isolated --tmux-socket".to_owned()
    })?;
    if session_name.is_empty()
        || session_name.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        || session_name.contains('/')
        || session_name.contains(':')
    {
        return Err(format!("invalid session target: {session_name}"));
    }
    if data.is_empty() || data.contains('\0') {
        return Err("input data must be non-empty and contain no NUL bytes".to_owned());
    }
    let output = std::process::Command::new("tmux")
        .args(["-S", &sock.to_string_lossy(), "send-keys", "-t", session_name, "-l", "--", data])
        .output()
        .map_err(|err| err.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(data.len())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileCheckRequest {
    path: String,
    #[serde(default)]
    file_size_bytes: u64,
    #[serde(default = "default_true")]
    is_regular_file: bool,
    #[serde(default = "default_true")]
    mime_previewable: bool,
    #[serde(default)]
    is_symlink: bool,
    #[serde(default)]
    hidden_entry: bool,
    #[serde(default)]
    executable_bit: bool,
}

fn default_true() -> bool {
    true
}

fn parse_session_subpath(path: &str) -> Option<(String, &str)> {
    let tail = path.strip_prefix("/v1/sessions/")?;
    let (name, leaf) = tail.split_once('/')?;
    if name.is_empty() || leaf.contains('/') {
        return None;
    }
    Some((percent_decode(name), leaf))
}

fn parse_schedule_id_route(path: &str) -> Option<(String, &str)> {
    let tail = path.strip_prefix("/v1/schedules/")?;
    if let Some((id, leaf)) = tail.split_once('/') {
        if !id.is_empty() && !leaf.contains('/') {
            return Some((percent_decode(id), leaf));
        }
        return None;
    }
    if !tail.is_empty() {
        return Some((percent_decode(tail), ""));
    }
    None
}

pub struct DaemonState {
    host_id: String,
    tmux: TmuxExecutor,
    outbox: Mutex<DeliveryOutboxStore>,
    sessions: SessionControlState,
    schedules: Arc<ScheduleStore>,
    files: FilesAndClipboardStore,
    remote_window: RemoteWindowState,
    events: Arc<EventRingBuffer>,
    buffer_revision: AtomicU64,
    started_mono_ms: u64,
}

impl DaemonState {
    pub fn open(cfg: &DaemonConfig) -> Result<Self, String> {
        let tmux = TmuxExecutor::new(cfg.tmux_socket.clone()).map_err(|err| err.to_string())?;
        let outbox = DeliveryOutboxStore::open(&cfg.state_dir)?;
        let schedules = Arc::new(ScheduleStore::open(&cfg.state_dir)?);
        let files = FilesAndClipboardStore::open(&cfg.state_dir)?;
        let purity = TmuxExecutor::audit_mirror_purity(DaemonMirrorFactsIn {
            has_active_tab: false,
            has_viewport: false,
            has_client_session_id: false,
            has_width_mode: false,
        })
        .map_err(|err| err.to_string())?;
        if !purity.mirror_pure {
            return Err("daemon mirror purity invariant failed".to_owned());
        }
        Ok(Self {
            host_id: cfg.host_id.clone(),
            tmux,
            outbox: Mutex::new(outbox),
            sessions: SessionControlState::new(),
            schedules,
            files,
            remote_window: RemoteWindowState::new(),
            events: Arc::new(EventRingBuffer::new()),
            buffer_revision: AtomicU64::new(0),
            started_mono_ms: monotonic_ms(),
        })
    }

    pub fn spawn_background(&self, stop: Arc<AtomicBool>) -> std::thread::JoinHandle<()> {
        spawn_schedule_runner(
            Arc::clone(&self.schedules),
            self.tmux.clone(),
            Arc::clone(&self.events),
            stop,
        )
    }

    pub fn handle(&self, req: HttpRequest) -> (u16, &'static str, Value) {
        if let Some((session_name, leaf)) = parse_session_subpath(&req.path) {
            return match (req.method.as_str(), leaf) {
                ("GET", "buffer") => {
                    let rev = self.buffer_revision.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                    match self.tmux.capture_buffer_snapshot(&session_name, 200, rev) {
                        Ok(snap) => {
                            let mut payload = snapshot_to_json(&snap);
                            payload["ok"] = json!(true);
                            (200, "OK", payload)
                        }
                        Err(err) => (
                            400,
                            "Bad Request",
                            json!({ "error": "BUFFER_CAPTURE_FAILED", "message": err.to_string() }),
                        ),
                    }
                }
                ("POST", "input") => {
                    let parsed: SessionInputRequest = match serde_json::from_slice(&req.body) {
                        Ok(val) => val,
                        Err(err) => {
                            return (
                                400,
                                "Bad Request",
                                json!({ "error": "INVALID_INPUT_REQUEST", "message": err.to_string() }),
                            );
                        }
                    };
                    let send_res = if parsed.raw {
                        send_raw_literal(&self.tmux, &session_name, &parsed.data)
                    } else {
                        self.tmux.send_input(&session_name, &parsed.data).map_err(|err| err.to_string())
                    };
                    match send_res {
                        Ok(bytes_sent) => {
                            let rev =
                                self.buffer_revision.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                            self.sessions.notify_wakeup();
                            self.events.record(
                                "session.input",
                                "sessions",
                                json!({ "session": session_name, "bytesSent": bytes_sent, "revision": rev, "raw": parsed.raw }),
                            );
                            let mut payload = json!({
                                "ok": true,
                                "session": session_name,
                                "revision": rev,
                                "bytesSent": bytes_sent,
                            });
                            if parsed.include_buffer {
                                if let Ok(snap) = self.tmux.capture_buffer_snapshot(&session_name, 200, rev) {
                                    payload["buffer"] = snapshot_to_json(&snap);
                                }
                            }
                            (200, "OK", payload)
                        }
                        Err(err) => (
                            400,
                            "Bad Request",
                            json!({ "error": "INPUT_REJECTED", "message": err }),
                        ),
                    }
                }
                ("POST", "rename") => self.sessions.rename(&self.tmux, &session_name, &req.body, &self.events),
                ("POST", "detach") => self.sessions.detach(&session_name, &self.events),
                ("POST", "keys") => self.sessions.send_key(&self.tmux, &session_name, &req.body, &self.buffer_revision, &self.events),
                ("POST", "width-lease") => self.sessions.update_width_lease(&self.tmux, &session_name, &req.body, &self.events),
                _ => (404, "Not Found", json!({ "error": "NOT_FOUND", "path": req.path })),
            };
        }

        if let Some((sch_id, leaf)) = parse_schedule_id_route(&req.path) {
            return match (req.method.as_str(), leaf) {
                ("POST", "toggle") => self.schedules.toggle(&sch_id, &self.events),
                ("DELETE", "") => self.schedules.delete(&sch_id, &self.events),
                _ => (404, "Not Found", json!({ "error": "NOT_FOUND", "path": req.path })),
            };
        }

        match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/v1/health") => (
                200,
                "OK",
                json!({
                    "ok": true,
                    "service": "zterm-daemon",
                    "protocolMajor": PROTOCOL_MAJOR_VERSION,
                    "rexApiRevision": REX_API_REVISION,
                    "zeroClientState": true,
                    "hostId": self.host_id,
                    "uptimeMs": monotonic_ms().saturating_sub(self.started_mono_ms),
                }),
            ),
            ("POST", "/v1/handshake") => {
                let res = handle_v3_handshake(&req.body, &self.host_id);
                self.events.record("handshake", "protocol", json!({ "status": res.0 }));
                res
            }
            ("GET", "/v1/sessions") => match self.tmux.list_sessions() {
                Ok(sessions) => (
                    200,
                    "OK",
                    json!({
                        "ok": true,
                        "isolatedSocket": self.tmux.socket_path().map(|p| p.to_string_lossy().into_owned()),
                        "startedTmux": false,
                        "sessions": sessions,
                    }),
                ),
                Err(err) => (
                    500,
                    "Internal Server Error",
                    json!({ "error": "TMUX_LIST_FAILED", "message": err.to_string() }),
                ),
            },
            ("POST", "/v1/sessions") => {
                let parsed: CreateSessionRequest = match serde_json::from_slice(&req.body) {
                    Ok(val) => val,
                    Err(err) => {
                        return (
                            400,
                            "Bad Request",
                            json!({ "error": "INVALID_SESSION_REQUEST", "message": err.to_string() }),
                        );
                    }
                };
                match self
                    .tmux
                    .create_or_ensure_session(&parsed.name, parsed.cols, parsed.rows)
                {
                    Ok(session) => {
                        self.events.record("session.create", "sessions", json!({ "name": session.session_name }));
                        (200, "OK", json!({ "ok": true, "session": session }))
                    }
                    Err(err) => (
                        400,
                        "Bad Request",
                        json!({ "error": "SESSION_CREATE_FAILED", "message": err.to_string() }),
                    ),
                }
            }
            ("GET", "/v1/schedules") => self.schedules.list(),
            ("POST", "/v1/schedules") => self.schedules.create(&req.body, &self.events),
            ("GET", "/v1/files/list") => {
                let rel = query_param(&req.query, "path").unwrap_or_default();
                self.files.list_dir(&rel)
            }
            ("POST", "/v1/files/upload/start") => self.files.upload_start(&req.body, &self.events),
            ("POST", "/v1/files/upload/chunk") => self.files.upload_chunk(&req.body),
            ("POST", "/v1/files/upload/finish") => self.files.upload_finish(&req.body, &self.events),
            ("GET", "/v1/files/download") => {
                let rel = query_param(&req.query, "path").unwrap_or_default();
                self.files.download(&rel)
            }
            ("POST", "/v1/files/paste-image") => self.files.paste_image(&self.tmux, &req.body, &self.events),
            ("GET", "/v1/clipboard") => self.files.list_clipboard(),
            ("POST", "/v1/clipboard") => self.files.post_clipboard(&req.body, &self.events),
            ("GET", "/v1/remote-window/catalog") => self.remote_window.catalog(),
            ("GET", "/v1/remote-window/screenshot") => {
                let wid = query_param(&req.query, "windowId").unwrap_or_default();
                self.remote_window.screenshot(&wid)
            }
            ("POST", "/v1/remote-window/stream/start") => self.remote_window.stream_start(&req.body, &self.events),
            ("POST", "/v1/remote-window/stream/stop") => self.remote_window.stream_stop(&req.body, &self.events),
            ("POST", "/v1/remote-window/input") => self.remote_window.send_input(&req.body, &self.events),
            ("GET", "/v1/debug/events") => {
                let kind = query_param(&req.query, "kind");
                let limit = query_param(&req.query, "limit")
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(100);
                let items = self.events.snapshot(kind.as_deref(), limit);
                (200, "OK", json!({ "ok": true, "count": items.len(), "events": items }))
            }
            ("POST", "/v1/files/check") => {
                let parsed: FileCheckRequest = match serde_json::from_slice(&req.body) {
                    Ok(val) => val,
                    Err(err) => {
                        return (
                            400,
                            "Bad Request",
                            json!({ "error": "INVALID_FILE_CHECK_REQUEST", "message": err.to_string() }),
                        );
                    }
                };
                let normalized = resolve_contained_path(&DEFAULT_FILE_PATH_POLICY, &parsed.path).ok();
                let verdict = evaluate_file_path(
                    &DEFAULT_FILE_PATH_POLICY,
                    FilePathCheckIn {
                        raw_path: &parsed.path,
                        file_size_bytes: parsed.file_size_bytes,
                        is_regular_file: parsed.is_regular_file,
                        mime_previewable: parsed.mime_previewable,
                        is_symlink: parsed.is_symlink,
                        hidden_entry: parsed.hidden_entry,
                        executable_bit: parsed.executable_bit,
                    },
                );
                (
                    200,
                    "OK",
                    json!({
                        "ok": true,
                        "normalizedPath": normalized,
                        "pathAllowed": verdict.path_allowed,
                        "sizeWithinLimit": verdict.size_within_limit,
                        "previewEligible": verdict.preview_eligible,
                        "previewVerdict": verdict.preview_verdict,
                    }),
                )
            }
            ("GET", "/v1/files/window") => {
                let sample = step_transfer_window(
                    &DEFAULT_TRANSFER_WINDOW_POLICY,
                    TransferWindowIn {
                        queued_bytes: 0,
                        elapsed_ms: 0,
                        available_tokens: 8,
                        applied_revision: 0,
                        incoming_revision: 1,
                        inflight_chunks: 0,
                        ack_advance_chunks: 0,
                        total_chunks: UPLOAD_WINDOW_CHUNKS,
                        currently_paused: false,
                    },
                    &[],
                );
                match sample {
                    Ok(win) => (
                        200,
                        "OK",
                        json!({
                            "ok": true,
                            "wireChunkBytes": WIRE_CHUNK_BYTES,
                            "uploadWindowChunks": UPLOAD_WINDOW_CHUNKS,
                            "nativeWriteBatchChunks": NATIVE_WRITE_BATCH_CHUNKS,
                            "sendHighWatermarkBytes": SEND_HIGH_WATERMARK_BYTES,
                            "sendLowWatermarkBytes": SEND_LOW_WATERMARK_BYTES,
                            "windowCredits": win.window_credits,
                            "canSend": win.can_send,
                            "paused": win.paused,
                        }),
                    ),
                    Err(err) => (
                        500,
                        "Internal Server Error",
                        json!({ "error": "FILE_WINDOW_POLICY_ERROR", "message": err }),
                    ),
                }
            }
            ("POST", "/api/v1/deliveries") => {
                let payload: EnqueueDeliveryRequest = match serde_json::from_slice(&req.body) {
                    Ok(parsed) => parsed,
                    Err(err) => {
                        return (
                            400,
                            "Bad Request",
                            json!({ "error": "INVALID_DELIVERY_REQUEST", "message": err.to_string() }),
                        );
                    }
                };
                let mut guard = match self.outbox.lock() {
                    Ok(g) => g,
                    Err(err) => {
                        return (
                            500,
                            "Internal Server Error",
                            json!({ "error": "OUTBOX_LOCK_POISONED", "message": err.to_string() }),
                        );
                    }
                };
                match guard.enqueue(payload) {
                    Ok(outcome) => {
                        self.events.record(
                            "delivery.enqueue",
                            "deliveries",
                            json!({
                                "messageId": outcome.delivery.message_id,
                                "deduplicated": outcome.deduplicated,
                                "quarantinedDlq": outcome.quarantined_dlq,
                            }),
                        );
                        (
                            200,
                            "OK",
                            json!({
                                "ok": true,
                                "deduplicated": outcome.deduplicated,
                                "quarantinedDlq": outcome.quarantined_dlq,
                                "delivery": outcome.delivery,
                            }),
                        )
                    }
                    Err(err) => (
                        400,
                        "Bad Request",
                        json!({ "error": "DELIVERY_REJECTED", "message": err }),
                    ),
                }
            }
            ("GET", "/api/v1/deliveries") => {
                let guard = match self.outbox.lock() {
                    Ok(g) => g,
                    Err(err) => {
                        return (
                            500,
                            "Internal Server Error",
                            json!({ "error": "OUTBOX_LOCK_POISONED", "message": err.to_string() }),
                        );
                    }
                };
                let (deliveries, dlq_count) = guard.list();
                (
                    200,
                    "OK",
                    json!({
                        "ok": true,
                        "totalCount": deliveries.len(),
                        "dlqCount": dlq_count,
                        "deliveries": deliveries,
                    }),
                )
            }
            _ => (
                404,
                "Not Found",
                json!({ "error": "NOT_FOUND", "path": req.path }),
            ),
        }
    }
}

pub fn serve_daemon_loop(
    listener: TcpListener,
    state: Arc<DaemonState>,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    let sched_handle = state.spawn_background(Arc::clone(&stop));
    listener
        .set_nonblocking(true)
        .map_err(|err| format!("set nonblocking failed: {err}"))?;
    let mut loop_err: Option<String> = None;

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
                let req = match read_http_request(&mut stream) {
                    Ok(Some(r)) => r,
                    Ok(None) => continue,
                    Err(err) => {
                        if let Err(werr) = write_http_json(
                            &mut stream,
                            400,
                            "Bad Request",
                            &json!({ "error": "BAD_REQUEST", "message": err }),
                        ) {
                            eprintln!("http write error: {werr}");
                        }
                        continue;
                    }
                };
                if req.method == "OPTIONS" {
                    if let Err(err) = write_http_empty(&mut stream, 204, "No Content") {
                        eprintln!("http options write error: {err}");
                    }
                    continue;
                }
                if req.method == "GET" {
                    if let Some((session_name, "stream")) = parse_session_subpath(&req.path) {
                        let st = Arc::clone(&state);
                        let st_stop = Arc::clone(&stop);
                        std::thread::spawn(move || {
                            st.sessions.stream_sse(
                                &mut stream,
                                &st.tmux,
                                &session_name,
                                &st.buffer_revision,
                                &st_stop,
                                &st.events,
                            );
                        });
                        continue;
                    }
                }
                let (status, reason, payload) = state.handle(req);
                if let Err(err) = write_http_json(&mut stream, status, reason, &payload) {
                    eprintln!("http write error: {err}");
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(1));
            }
            Err(err) => {
                loop_err = Some(format!("accept failed: {err}"));
                break;
            }
        }
    }

    stop.store(true, Ordering::Release);
    state.sessions.notify_wakeup();
    if let Err(err) = sched_handle.join() {
        eprintln!("schedule runner join warning: {err:?}");
    }
    match loop_err {
        Some(err) => Err(err),
        None => Ok(()),
    }
}

pub fn run_daemon(cfg: DaemonConfig) -> Result<(), String> {
    let state = Arc::new(DaemonState::open(&cfg)?);
    let listener = TcpListener::bind(&cfg.bind)
        .map_err(|err| format!("daemon bind {} failed: {err}", cfg.bind))?;
    let bound = listener
        .local_addr()
        .map_err(|err| format!("daemon local_addr failed: {err}"))?;
    eprintln!("zterm daemon listening on http://{bound} (state_dir={})", cfg.state_dir.display());
    let stop = Arc::new(AtomicBool::new(false));
    serve_daemon_loop(listener, state, stop)
}

#[cfg(test)]
pub fn serve_daemon_with_stop(
    listener: TcpListener,
    state: Arc<DaemonState>,
    stop: Arc<AtomicBool>,
) -> Result<(), String> {
    serve_daemon_loop(listener, state, stop)
}
