//! Session control & low-latency persistent SSE streaming endpoints
//! (`rename`, `detach`, `keys`, `width-lease`, `stream`).

use std::collections::BTreeMap;
use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};
use zterm_v3_exec_source_backend::{AdaptiveWidthLeaseOwner, SessionBufferSnapshot, TmuxExecutor};
use zterm_v3_protocol::WidthMode;

use crate::observability::EventRingBuffer;
use crate::store::{monotonic_ms, write_sse_event, write_sse_headers};

const SSE_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
const SSE_ACTIVE_CADENCE: Duration = Duration::from_millis(33);

pub fn snapshot_to_json(snap: &SessionBufferSnapshot) -> Value {
    json!({
        "session": snap.session_name,
        "head": snap.head,
        "sync": snap.sync,
        "lines": snap.lines,
        "content": snap.content,
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RenameSessionRequest {
    new_name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendKeyRequest {
    key: String,
    #[serde(default)]
    include_buffer: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WidthLeaseRequest {
    holder_id: String,
    mode: WidthMode,
    #[serde(default = "default_cols")]
    cols: u16,
    #[serde(default)]
    now_ms: Option<u64>,
    #[serde(default)]
    release: bool,
}

fn default_cols() -> u16 {
    80
}

pub struct SessionControlState {
    width_owner: Mutex<AdaptiveWidthLeaseOwner>,
    subscribers: Mutex<BTreeMap<String, usize>>,
    wakeup: Arc<(Mutex<u64>, Condvar)>,
}

impl Default for SessionControlState {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionControlState {
    pub fn new() -> Self {
        Self {
            width_owner: Mutex::new(AdaptiveWidthLeaseOwner::default()),
            subscribers: Mutex::new(BTreeMap::new()),
            wakeup: Arc::new((Mutex::new(0), Condvar::new())),
        }
    }

    /// Wake all active SSE streams in `<1ms` after input, key, or shutdown events.
    pub fn notify_wakeup(&self) {
        let (lock, cvar) = &*self.wakeup;
        if let Ok(mut seq) = lock.lock() {
            *seq = seq.saturating_add(1);
            cvar.notify_all();
        }
    }

    pub fn rename(
        &self,
        tmux: &TmuxExecutor,
        session_name: &str,
        body: &[u8],
        events: &EventRingBuffer,
    ) -> (u16, &'static str, Value) {
        let parsed: RenameSessionRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_RENAME_REQUEST", "message": err.to_string() }),
                );
            }
        };
        match tmux.rename_session(session_name, &parsed.new_name) {
            Ok(session) => {
                events.record(
                    "session.rename",
                    "sessions",
                    json!({ "from": session_name, "to": parsed.new_name }),
                );
                self.notify_wakeup();
                (200, "OK", json!({ "ok": true, "session": session }))
            }
            Err(err) => (
                400,
                "Bad Request",
                json!({ "error": "SESSION_RENAME_FAILED", "message": err.to_string() }),
            ),
        }
    }

    /// Detach releases mirror subscription state only — NEVER runs `tmux kill-session`.
    pub fn detach(
        &self,
        session_name: &str,
        events: &EventRingBuffer,
    ) -> (u16, &'static str, Value) {
        let remaining = match self.subscribers.lock() {
            Ok(mut map) => {
                let next = map
                    .get(session_name)
                    .copied()
                    .unwrap_or(0)
                    .saturating_sub(1);
                if next == 0 {
                    map.remove(session_name);
                } else {
                    map.insert(session_name.to_owned(), next);
                }
                next
            }
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "SUBSCRIBERS_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        events.record(
            "session.detach",
            "sessions",
            json!({ "session": session_name, "remainingSubscribers": remaining }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "session": session_name,
                "killedTmux": false,
                "remainingSubscribers": remaining,
            }),
        )
    }

    pub fn send_key(
        &self,
        tmux: &TmuxExecutor,
        session_name: &str,
        body: &[u8],
        revision: &AtomicU64,
        events: &EventRingBuffer,
    ) -> (u16, &'static str, Value) {
        let parsed: SendKeyRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_KEY_REQUEST", "message": err.to_string() }),
                );
            }
        };
        match tmux.send_key(session_name, &parsed.key) {
            Ok(sent_key) => {
                let rev = revision.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                self.notify_wakeup();
                events.record(
                    "session.key",
                    "sessions",
                    json!({ "session": session_name, "key": sent_key, "revision": rev }),
                );
                let mut payload = json!({
                    "ok": true,
                    "session": session_name,
                    "key": sent_key,
                    "revision": rev,
                });
                if parsed.include_buffer {
                    if let Ok(snap) = tmux.capture_buffer_snapshot(session_name, 200, rev) {
                        payload["buffer"] = snapshot_to_json(&snap);
                    }
                }
                (200, "OK", payload)
            }
            Err(err) => (
                400,
                "Bad Request",
                json!({ "error": "KEY_REJECTED", "message": err.to_string() }),
            ),
        }
    }

    pub fn update_width_lease(
        &self,
        tmux: &TmuxExecutor,
        session_name: &str,
        body: &[u8],
        events: &EventRingBuffer,
    ) -> (u16, &'static str, Value) {
        let parsed: WidthLeaseRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_WIDTH_LEASE_REQUEST", "message": err.to_string() }),
                );
            }
        };
        let now_ms = parsed.now_ms.unwrap_or_else(monotonic_ms);
        let mut guard = match self.width_owner.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "WIDTH_LEASE_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        match guard.update(
            tmux,
            session_name,
            &parsed.holder_id,
            parsed.mode,
            parsed.cols,
            now_ms,
            parsed.release,
        ) {
            Ok(res) => {
                self.notify_wakeup();
                events.record(
                    "session.width_lease",
                    "sessions",
                    json!({
                        "session": session_name,
                        "mode": res.mode,
                        "activeHolders": res.active_holders,
                        "effectiveCols": res.effective_cols,
                        "backendResized": res.backend_resized,
                        "baselineRestored": res.baseline_restored,
                    }),
                );
                (200, "OK", json!({ "ok": true, "lease": res }))
            }
            Err(err) => (
                400,
                "Bad Request",
                json!({ "error": "WIDTH_LEASE_FAILED", "message": err.to_string() }),
            ),
        }
    }

    /// Persistent low-latency SSE stream (no 20s cap; 15s keepalive; `<1ms` Condvar wakeup on
    /// input/key events with `33ms` active cadence for background tmux output).
    pub fn stream_sse(
        &self,
        stream: &mut TcpStream,
        tmux: &TmuxExecutor,
        session_name: &str,
        revision: &AtomicU64,
        stop: &AtomicBool,
        events: &EventRingBuffer,
    ) {
        if let Ok(mut map) = self.subscribers.lock() {
            let count = map.entry(session_name.to_owned()).or_insert(0);
            *count = count.saturating_add(1);
        }
        struct SubDrop<'a>(&'a Mutex<BTreeMap<String, usize>>, String);
        impl Drop for SubDrop<'_> {
            fn drop(&mut self) {
                if let Ok(mut map) = self.0.lock() {
                    if let Some(cnt) = map.get_mut(&self.1) {
                        *cnt = cnt.saturating_sub(1);
                        if *cnt == 0 {
                            map.remove(&self.1);
                        }
                    }
                }
            }
        }
        let _sub_guard = SubDrop(&self.subscribers, session_name.to_owned());

        if let Err(err) = stream.set_nodelay(true) {
            events.record("sse.nodelay_warn", "sessions", json!({ "session": session_name, "error": err.to_string() }));
        }
        if let Err(err) = write_sse_headers(stream) {
            events.record("sse.error", "sessions", json!({ "session": session_name, "error": err }));
            return;
        }
        let mut last_content = String::new();
        let mut last_keepalive = Instant::now();
        let mut first = true;
        let (lock, cvar) = &*self.wakeup;
        let mut seen_seq = lock.lock().map(|g| *g).unwrap_or(0);

        while !stop.load(Ordering::Acquire) {
            let peek_rev = revision.load(Ordering::Acquire);
            match tmux.capture_buffer_snapshot(session_name, 200, peek_rev) {
                Ok(snap) => {
                    if first || snap.content != last_content {
                        let rev = revision.fetch_add(1, Ordering::AcqRel).saturating_add(1);
                        last_content = snap.content.clone();
                        first = false;
                        let head_payload = json!({
                            "session": session_name,
                            "revision": rev,
                            "totalLines": snap.head.total_lines,
                            "cols": snap.head.cols,
                            "rows": snap.head.rows,
                        });
                        let sync_payload = json!({
                            "session": session_name,
                            "revision": rev,
                            "frameChunkIndex": 0,
                            "frameChunkCount": 1,
                            "frameStartIndex": 0,
                            "frameEndIndex": snap.sync.frame_end_index,
                            "lines": snap.lines,
                            "content": snap.content,
                        });
                        if write_sse_event(stream, "buffer-head", &head_payload).is_err()
                            || write_sse_event(stream, "buffer-sync", &sync_payload).is_err()
                        {
                            break;
                        }
                        last_keepalive = Instant::now();
                    } else if last_keepalive.elapsed() >= SSE_KEEPALIVE_INTERVAL {
                        if stream
                            .write_all(b": keepalive\n\n")
                            .and_then(|()| stream.flush())
                            .is_err()
                        {
                            break;
                        }
                        last_keepalive = Instant::now();
                    }
                }
                Err(err) => {
                    let err_payload = json!({
                        "code": "TERMINAL_CHANNEL_CLOSED",
                        "session": session_name,
                        "message": err.to_string(),
                    });
                    if write_sse_event(stream, "terminal-error", &err_payload).is_err() {
                        events.record("sse.closed", "sessions", json!({ "session": session_name }));
                    }
                    break;
                }
            }
            if let Ok(seq_guard) = lock.lock() {
                if *seq_guard == seen_seq {
                    if let Ok((next_guard, _)) = cvar.wait_timeout(seq_guard, SSE_ACTIVE_CADENCE) {
                        seen_seq = *next_guard;
                    }
                } else {
                    seen_seq = *seq_guard;
                }
            } else {
                std::thread::sleep(SSE_ACTIVE_CADENCE);
            }
        }
    }
}
