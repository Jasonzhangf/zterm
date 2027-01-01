//! Stateless loopback HTTP/JSON daemon server (`zterm daemon`).
//!
//! Enforces the daemon zero-client-state invariant:
//! - Owns physical transport, isolated tmux source access, and persistent Transactional Outbox.
//! - Stores ZERO logical client session state (`activeTab`, `viewport`, `clientSessionId`, `widthMode`).

#[cfg(test)]
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(test)]
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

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

use crate::store::{
    bind_and_serve, handle_v3_handshake, monotonic_ms, DeliveryOutboxStore, EnqueueDeliveryRequest,
    HttpRequest,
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

fn parse_session_subpath(path: &str) -> Option<(&str, &str)> {
    let tail = path.strip_prefix("/v1/sessions/")?;
    let (name, leaf) = tail.split_once('/')?;
    if name.is_empty() || leaf.contains('/') {
        return None;
    }
    Some((name, leaf))
}

pub struct DaemonState {
    host_id: String,
    tmux: TmuxExecutor,
    outbox: Mutex<DeliveryOutboxStore>,
    buffer_revision: AtomicU64,
    started_mono_ms: u64,
}

impl DaemonState {
    pub fn open(cfg: &DaemonConfig) -> Result<Self, String> {
        let tmux = TmuxExecutor::new(cfg.tmux_socket.clone()).map_err(|err| err.to_string())?;
        let outbox = DeliveryOutboxStore::open(&cfg.state_dir)?;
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
            buffer_revision: AtomicU64::new(0),
            started_mono_ms: monotonic_ms(),
        })
    }

    pub fn handle(&self, req: HttpRequest) -> (u16, &'static str, Value) {
        if let Some((session_name, leaf)) = parse_session_subpath(&req.path) {
            return match (req.method.as_str(), leaf) {
                ("GET", "buffer") => {
                    let rev = self.buffer_revision.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                    match self.tmux.capture_buffer_snapshot(session_name, 200, rev) {
                        Ok(snap) => (
                            200,
                            "OK",
                            json!({
                                "ok": true,
                                "session": snap.session_name,
                                "head": snap.head,
                                "sync": snap.sync,
                                "lines": snap.lines,
                                "content": snap.content,
                            }),
                        ),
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
                    match self.tmux.send_input(session_name, &parsed.data) {
                        Ok(bytes_sent) => {
                            let rev =
                                self.buffer_revision.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                            (
                                200,
                                "OK",
                                json!({
                                    "ok": true,
                                    "session": session_name,
                                    "revision": rev,
                                    "bytesSent": bytes_sent,
                                }),
                            )
                        }
                        Err(err) => (
                            400,
                            "Bad Request",
                            json!({ "error": "INPUT_REJECTED", "message": err.to_string() }),
                        ),
                    }
                }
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
            ("POST", "/v1/handshake") => handle_v3_handshake(&req.body, &self.host_id),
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
                    Ok(session) => (200, "OK", json!({ "ok": true, "session": session })),
                    Err(err) => (
                        400,
                        "Bad Request",
                        json!({ "error": "SESSION_CREATE_FAILED", "message": err.to_string() }),
                    ),
                }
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
                    Ok(outcome) => (
                        200,
                        "OK",
                        json!({
                            "ok": true,
                            "deduplicated": outcome.deduplicated,
                            "quarantinedDlq": outcome.quarantined_dlq,
                            "delivery": outcome.delivery,
                        }),
                    ),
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

pub fn run_daemon(cfg: DaemonConfig) -> Result<(), String> {
    let state = DaemonState::open(&cfg)?;
    bind_and_serve("daemon", &cfg.bind, &cfg.state_dir, |req| state.handle(req))
}

#[cfg(test)]
pub fn serve_daemon_with_stop(
    listener: TcpListener,
    state: &DaemonState,
    stop: &AtomicBool,
) -> Result<(), String> {
    crate::store::serve_listener(listener, stop, |req| state.handle(req))
}
