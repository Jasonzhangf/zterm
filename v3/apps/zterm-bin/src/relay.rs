//! Standalone loopback HTTP/JSON Relay server (`zterm relay`).
//!
//! Enforces strict credential domain isolation (`signalToken` != daemon `authToken`)
//! via `zterm-v3-l1-transport-mux::check_credential_domain_isolation`.

#[cfg(test)]
use std::net::TcpListener;
use std::path::PathBuf;
#[cfg(test)]
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use serde_json::{json, Value};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, REX_API_REVISION};

use crate::store::{
    bind_and_serve, handle_v3_handshake, monotonic_ms, HttpRequest, RelayDirectoryStore,
    RelayRegisterRequest,
};

#[derive(Debug, Clone)]
pub struct RelayConfig {
    pub bind: String,
    pub state_dir: PathBuf,
    pub relay_id: String,
}

pub struct RelayState {
    relay_id: String,
    directory: Mutex<RelayDirectoryStore>,
    started_mono_ms: u64,
}

impl RelayState {
    pub fn open(cfg: &RelayConfig) -> Result<Self, String> {
        let directory = RelayDirectoryStore::open(&cfg.state_dir)?;
        Ok(Self {
            relay_id: cfg.relay_id.clone(),
            directory: Mutex::new(directory),
            started_mono_ms: monotonic_ms(),
        })
    }

    pub fn handle(&self, req: HttpRequest) -> (u16, &'static str, Value) {
        match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/v1/health") => (
                200,
                "OK",
                json!({
                    "ok": true,
                    "service": "zterm-relay",
                    "protocolMajor": PROTOCOL_MAJOR_VERSION,
                    "rexApiRevision": REX_API_REVISION,
                    "credentialIsolation": true,
                    "relayId": self.relay_id,
                    "uptimeMs": monotonic_ms().saturating_sub(self.started_mono_ms),
                }),
            ),
            ("POST", "/v1/handshake") => handle_v3_handshake(&req.body, &self.relay_id),
            ("POST", "/v1/register") => {
                let parsed: RelayRegisterRequest = match serde_json::from_slice(&req.body) {
                    Ok(val) => val,
                    Err(err) => {
                        return (
                            400,
                            "Bad Request",
                            json!({ "error": "INVALID_REGISTER_REQUEST", "message": err.to_string() }),
                        );
                    }
                };
                let mut guard = match self.directory.lock() {
                    Ok(g) => g,
                    Err(err) => {
                        return (
                            500,
                            "Internal Server Error",
                            json!({ "error": "DIRECTORY_LOCK_POISONED", "message": err.to_string() }),
                        );
                    }
                };
                match guard.register(parsed) {
                    Ok(entry) => (200, "OK", json!({ "ok": true, "entry": entry })),
                    Err((status, msg)) => {
                        let reason = if status == 403 {
                            "Forbidden"
                        } else if status == 400 {
                            "Bad Request"
                        } else {
                            "Internal Server Error"
                        };
                        (
                            status,
                            reason,
                            json!({ "error": "REGISTER_REJECTED", "message": msg }),
                        )
                    }
                }
            }
            ("GET", "/v1/directory") => {
                let guard = match self.directory.lock() {
                    Ok(g) => g,
                    Err(err) => {
                        return (
                            500,
                            "Internal Server Error",
                            json!({ "error": "DIRECTORY_LOCK_POISONED", "message": err.to_string() }),
                        );
                    }
                };
                let entries = guard.entries();
                (
                    200,
                    "OK",
                    json!({
                        "ok": true,
                        "count": entries.len(),
                        "entries": entries,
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

pub fn run_relay(cfg: RelayConfig) -> Result<(), String> {
    let state = RelayState::open(&cfg)?;
    bind_and_serve("relay", &cfg.bind, &cfg.state_dir, |req| state.handle(req))
}

#[cfg(test)]
pub fn serve_relay_with_stop(
    listener: TcpListener,
    state: &RelayState,
    stop: &AtomicBool,
) -> Result<(), String> {
    crate::store::serve_listener(listener, stop, |req| state.handle(req))
}
