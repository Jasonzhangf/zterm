// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
use crate::config::DaemonConfig;
pub use crate::skeleton::public_v1_http::v1_router;
use axum::http::{HeaderMap, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{broadcast, Notify};

pub const DEFAULT_APP_ID: &str = "zterm";
pub(crate) const DEFAULT_LEASE_TTL_MS: u64 = 60_000;
pub(crate) const MIN_LEASE_TTL_MS: u64 = 1_000;
pub(crate) const MAX_LEASE_TTL_MS: u64 = 600_000;

use pipeline_runtime::ontology::CompositeChip;
use zterm_chip_wrapper::zterm_chips_stages;

/// Typed cold policy table for the app lease circuit. Lease TTL bounds and
/// registration defaults come from this table, not from chip-body literals.
pub(crate) struct AppLeasePolicyTable {
    pub min_ttl_ms: u64,
    pub max_ttl_ms: u64,
    pub default_ttl_ms: u64,
    pub default_version: &'static str,
    pub default_protocol_version: u32,
    pub online_status: &'static str,
    pub offline_status: &'static str,
}

pub(crate) const APP_LEASE_POLICY_TABLE: AppLeasePolicyTable = AppLeasePolicyTable {
    min_ttl_ms: MIN_LEASE_TTL_MS,
    max_ttl_ms: MAX_LEASE_TTL_MS,
    default_ttl_ms: DEFAULT_LEASE_TTL_MS,
    default_version: "0.1.0",
    default_protocol_version: 1,
    online_status: "online",
    offline_status: "offline",
};

/// Cold slot of the app lease circuit: the policy table plus the runtime handle
/// that owns the lease directory.
pub(crate) struct AppLeaseColdCtx<'a> {
    pub rt: &'a PublicV1Runtime,
    pub policy: &'a AppLeasePolicyTable,
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub(crate) fn atomic_write_file(path: &Path, content: &str, mode_0600: bool) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}.{}", std::process::id(), now_ms()));
    fs::write(&tmp, content)?;
    #[cfg(unix)]
    if mode_0600 {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)?;
    #[cfg(unix)]
    if mode_0600 {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredApp {
    pub app_id: String,
    pub instance_id: String,
    pub version: String,
    pub protocol_version: u32,
    pub status: String,
    pub capabilities: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<Value>,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub(crate) struct AppLeaseEntry {
    pub(crate) app: RegisteredApp,
    pub(crate) lease_ttl_ms: u64,
    pub(crate) expires_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AuthState {
    pub logged_in: bool,
    pub relay_base_url: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<String>,
    pub user: Option<Value>,
    pub relay_connected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeRecord {
    pub source_app_id: String,
    pub target_app_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    pub content_type: String,
    pub body: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<String>,
    pub delivery_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageRecord {
    pub message_id: String,
    pub direction: String, // "outbound" | "inbound"
    pub status: String,
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_kind: Option<String>,
    pub queued: bool,
    pub acked: bool,
    pub consumed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_device_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_daemon_host_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_device_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender_daemon_host_id: Option<String>,
    pub envelope: EnvelopeRecord,
    pub created_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<u64>,
    pub updated_at: String,
}

const TERMINAL_MESSAGE_RETENTION_MS: u64 = 60_000;
const MAX_IN_MEMORY_MESSAGES: usize = 128;

fn is_terminal_message_status(status: &str) -> bool {
    matches!(
        status,
        "delivered" | "peer_unreachable" | "target_app_offline" | "ttl_expired" | "failed"
    )
}

fn is_persistable_inflight_message(msg: &MessageRecord, now: u64) -> bool {
    if msg.acked || msg.consumed {
        return false;
    }
    if let Some(exp) = msg.expires_at_ms {
        if exp <= now {
            return false;
        }
    }
    if msg.queued {
        return true;
    }
    !is_terminal_message_status(&msg.status)
        && now.saturating_sub(msg.created_at_ms) <= 300_000
}

fn prune_terminal_messages(messages: &mut HashMap<String, MessageRecord>, now: u64) -> bool {
    let before = messages.len();
    messages.retain(|_, msg| {
        if msg.queued {
            return true;
        }
        if msg.acked || msg.consumed {
            return false;
        }
        if is_terminal_message_status(&msg.status)
            && now.saturating_sub(msg.created_at_ms) > TERMINAL_MESSAGE_RETENTION_MS
        {
            return false;
        }
        true
    });
    if messages.len() > MAX_IN_MEMORY_MESSAGES {
        let mut non_queued: Vec<(String, u64)> = messages
            .iter()
            .filter(|(_, m)| !m.queued)
            .map(|(k, m)| (k.clone(), m.created_at_ms))
            .collect();
        non_queued.sort_by_key(|(_, ts)| *ts);
        let to_drop = messages.len().saturating_sub(MAX_IN_MEMORY_MESSAGES);
        for (id, _) in non_queued.into_iter().take(to_drop) {
            messages.remove(&id);
        }
    }
    messages.len() != before
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PersistedV1State {
    messages: HashMap<String, MessageRecord>,
}

#[derive(Debug, Clone)]
pub(crate) struct SseBroadcastItem {
    pub(crate) target_app_id: Option<String>, // None = broadcast to all streams
    pub(crate) event_name: String,
    pub(crate) data: Value,
}

pub(crate) struct InnerState {
    pub(crate) auth: AuthState,
    pub(crate) apps: HashMap<String, AppLeaseEntry>,
    pub(crate) messages: HashMap<String, MessageRecord>,
}

pub struct PublicV1Runtime {
    pub device_id: String,
    pub daemon_host_id: String,
    pub local_token: String,
    pub base_url: String,
    pub ws_url: String,
    pub zterm_dir: PathBuf,
    pub local_storage: Option<crate::config::StorageConfig>,
    pub runtime_file_path: PathBuf,
    state_file_path: PathBuf,
    pub(crate) file_hub_manifest_lock: tokio::sync::Mutex<()>,
    pub(crate) clipboard_hub_items: tokio::sync::RwLock<Vec<crate::operators::clipboard_hub::ClipboardHubItem>>,
    pub(crate) pty: Mutex<Option<Arc<crate::operators::pty::PtyManager>>>,
    pub(crate) http_client: reqwest::Client,
    pub(crate) inner: Mutex<InnerState>,
    pub(crate) sse_tx: broadcast::Sender<SseBroadcastItem>,
    pub directory_changed: Notify,
    pub relay_reconnect: Notify,
}

impl PublicV1Runtime {
    pub fn new(cfg: &DaemonConfig, port: u16) -> Arc<Self> {
        let local_token = if !cfg.auth_token.trim().is_empty() {
            cfg.auth_token.trim().to_string()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        let base_url = format!("http://127.0.0.1:{port}");
        let ws_url = format!("ws://127.0.0.1:{port}");
        let runtime_file_path = std::env::var("ZTERM_DAEMON_RUNTIME_PATH")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| cfg.zterm_dir.join("daemon-runtime.json"));
        let state_dir = std::env::var("ZTERM_PUBLIC_V1_STATE_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| cfg.zterm_dir.clone());
        let state_file_path = state_dir.join("public-v1-state.json");

        let now = now_ms();
        let mut persisted: PersistedV1State = fs::read_to_string(&state_file_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        let loaded_count = persisted.messages.len();
        persisted
            .messages
            .retain(|_, msg| is_persistable_inflight_message(msg, now));
        let pruned_on_load = persisted.messages.len() != loaded_count;
        if pruned_on_load {
            if let Ok(text) = serde_json::to_string(&persisted) {
                let _ = atomic_write_file(&state_file_path, &text, true);
            }
        }

        let initial_relay_url = cfg
            .relay
            .as_ref()
            .map(|r| r.relay_url.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty());

        let (sse_tx, _) = broadcast::channel(512);
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let rt = Arc::new(Self {
            device_id: cfg.device_id.clone(),
            daemon_host_id: cfg.daemon_host_id.clone(),
            local_token,
            base_url,
            ws_url,
            zterm_dir: cfg.zterm_dir.clone(),
            local_storage: cfg.storage.clone(),
            runtime_file_path,
            state_file_path,
            file_hub_manifest_lock: tokio::sync::Mutex::new(()),
            clipboard_hub_items: tokio::sync::RwLock::new(Vec::new()),
            pty: Mutex::new(None),
            http_client,
            inner: Mutex::new(InnerState {
                auth: AuthState {
                    logged_in: false,
                    relay_base_url: initial_relay_url,
                    access_token: None,
                    refresh_token: None,
                    expires_at: None,
                    user: None,
                    relay_connected: false,
                },
                apps: HashMap::new(),
                messages: persisted.messages,
            }),
            sse_tx,
            directory_changed: Notify::new(),
            relay_reconnect: Notify::new(),
        });

        let _ = rt.write_runtime_discovery_file();
        rt.spawn_background_sweeper();
        rt
    }

    pub fn attach_pty(&self, pty: Arc<crate::operators::pty::PtyManager>) {
        if let Ok(mut guard) = self.pty.lock() {
            *guard = Some(pty);
        }
    }

    pub(crate) fn pty_manager(&self) -> Option<Arc<crate::operators::pty::PtyManager>> {
        self.pty.lock().ok().and_then(|g| g.clone())
    }

    pub fn write_runtime_discovery_file(&self) -> std::io::Result<()> {
        let payload = json!({
            "baseUrl": self.base_url,
            "wsUrl": self.ws_url,
            "localToken": self.local_token,
            "deviceId": self.device_id,
            "daemonHostId": self.daemon_host_id,
            "protocolVersion": 1,
            "pid": std::process::id(),
            "capabilities": ["auth.v1", "apps.v1", "directory.v1", "messages.v1", "file-hub.v1"],
            "updatedAt": now_iso(),
        });
        let text = serde_json::to_string_pretty(&payload).unwrap_or_default() + "\n";
        atomic_write_file(&self.runtime_file_path, &text, true)
    }

    pub(crate) fn persist_state_locked(&self, state: &InnerState) {
        let now = now_ms();
        let inflight: HashMap<String, MessageRecord> = state
            .messages
            .iter()
            .filter(|(_, m)| is_persistable_inflight_message(m, now))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let payload = PersistedV1State { messages: inflight };
        if let Ok(text) = serde_json::to_string(&payload) {
            let _ = atomic_write_file(&self.state_file_path, &text, true);
        }
    }

    pub fn update_relay_auth(
        &self,
        relay_base_url: String,
        access_token: String,
        refresh_token: Option<String>,
        expires_at: Option<String>,
        user: Option<Value>,
        connected: bool,
    ) {
        let mut guard = self.inner.lock().unwrap();
        guard.auth.logged_in = true;
        guard.auth.relay_base_url = Some(relay_base_url.trim().trim_end_matches('/').to_string());
        guard.auth.access_token = Some(access_token);
        if refresh_token.is_some() {
            guard.auth.refresh_token = refresh_token;
        }
        if expires_at.is_some() {
            guard.auth.expires_at = expires_at;
        }
        if user.is_some() {
            guard.auth.user = user;
        }
        guard.auth.relay_connected = connected;
    }

    pub fn set_relay_connected(&self, connected: bool) {
        let mut guard = self.inner.lock().unwrap();
        guard.auth.relay_connected = connected;
        let _ = self.sse_tx.send(SseBroadcastItem {
            target_app_id: None,
            event_name: "link_state".to_string(),
            data: json!({
                "relayConnected": connected,
                "updatedAt": now_iso(),
            }),
        });
    }

    pub fn registered_apps_snapshot(&self) -> Vec<RegisteredApp> {
        let guard = self.inner.lock().unwrap();
        guard.apps.values().map(|e| e.app.clone()).collect()
    }

    pub(crate) fn emit_sse(&self, target_app_id: Option<String>, event_name: &str, data: Value) {
        let _ = self.sse_tx.send(SseBroadcastItem {
            target_app_id,
            event_name: event_name.to_string(),
            data,
        });
    }

    fn spawn_background_sweeper(self: &Arc<Self>) {
        let rt = Arc::clone(self);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(2));
            loop {
                interval.tick().await;
                let now = now_ms();
                let mut changed_apps = false;
                let mut expired_events: Vec<(String, Value)> = Vec::new();
                let mut retry_ids: Vec<String> = Vec::new();

                {
                    let mut guard = rt.inner.lock().unwrap();
                    let mut dirty_messages = false;

                    for entry in guard.apps.values_mut() {
                        if entry.app.status != "offline" && entry.expires_at_ms <= now {
                            if let Ok(next_status) =
                                crate::config::ontology::transition_app_lease_expire(&entry.app.status)
                            {
                                entry.app.status = next_status.to_string();
                                entry.app.updated_at = now_iso();
                                changed_apps = true;
                            }
                        }
                    }

                    for msg in guard.messages.values_mut() {
                        if msg.direction == "outbound" && msg.queued {
                            if let Some(exp) = msg.expires_at_ms {
                                if exp <= now {
                                    msg.status = "ttl_expired".to_string();
                                    msg.stage = "expired".to_string();
                                    msg.queued = false;
                                    msg.updated_at = now_iso();
                                    dirty_messages = true;
                                    expired_events.push((
                                        msg.envelope.source_app_id.clone(),
                                        json!({
                                            "messageId": msg.message_id,
                                            "status": "ttl_expired",
                                            "targetDeviceId": msg.target_device_id,
                                            "targetAppId": msg.envelope.target_app_id,
                                            "updatedAt": msg.updated_at,
                                        }),
                                    ));
                                    continue;
                                }
                            }
                            if msg.status == "peer_unreachable" || msg.status == "resultUnknown" {
                                retry_ids.push(msg.message_id.clone());
                            }
                        }
                    }

                    if prune_terminal_messages(&mut guard.messages, now) {
                        dirty_messages = true;
                    }

                    if dirty_messages {
                        rt.persist_state_locked(&guard);
                    }
                }

                if changed_apps {
                    rt.directory_changed.notify_one();
                }
                for (app_id, data) in expired_events {
                    rt.emit_sse(Some(app_id), "ttl_expired", data);
                }
                for message_id in retry_ids {
                    let _ = rt.retry_outbound_message(&message_id).await;
                }
            }
        });
    }

    pub fn is_local_authorized(&self, headers: &HeaderMap, query_token: Option<&str>) -> bool {
        let header_match = headers
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|auth| {
                auth.strip_prefix("Bearer ")
                    .or_else(|| auth.strip_prefix("bearer "))
            })
            .is_some_and(|tok| tok.trim() == self.local_token);
        let query_match = query_token.is_some_and(|tok| tok.trim() == self.local_token);
        crate::config::ontology::authorize_channel(
            "http_v1",
            "public_v1.api",
            header_match || query_match,
        )
        .is_ok()
    }

    pub fn apply_app_lease(
        &self,
        op: crate::config::ontology::AppLeaseOp,
        app_id: String,
        instance_id: String,
        version: Option<String>,
        protocol_version: Option<u32>,
        status: Option<String>,
        capabilities: Option<Vec<String>>,
        metadata: Option<Value>,
        lease_ttl_ms: Option<u64>,
    ) -> Result<(RegisteredApp, u64), String> {
        app_lease_pipeline().run(
            &AppLeaseColdCtx {
                rt: self,
                policy: &APP_LEASE_POLICY_TABLE,
            },
            AppLeaseRequest {
                op,
                app_id,
                instance_id,
                version,
                protocol_version,
                status,
                capabilities,
                metadata,
                lease_ttl_ms,
            },
        )
    }

    async fn try_refresh_relay_token(&self) -> bool {
        let (relay_base, refresh_token) = {
            let guard = self.inner.lock().unwrap();
            (
                guard.auth.relay_base_url.clone(),
                guard.auth.refresh_token.clone(),
            )
        };
        let (Some(base), Some(rtok)) = (relay_base, refresh_token) else {
            self.emit_sse(
                None,
                "auth_required",
                json!({ "code": "auth_invalid", "reason": "missing_refresh_token", "updatedAt": now_iso() }),
            );
            return false;
        };

        let url = format!("{}/api/auth/refresh", base.trim_end_matches('/'));
        let resp = match self
            .http_client
            .post(&url)
            .json(&json!({ "refreshToken": rtok }))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => {
                self.emit_sse(
                    None,
                    "auth_required",
                    json!({ "code": "auth_invalid", "reason": "refresh_network_error", "updatedAt": now_iso() }),
                );
                return false;
            }
        };

        if !resp.status().is_success() {
            {
                let mut guard = self.inner.lock().unwrap();
                guard.auth.logged_in = false;
                guard.auth.access_token = None;
            }
            self.emit_sse(
                None,
                "auth_required",
                json!({ "code": "auth_invalid", "reason": "refresh_rejected", "updatedAt": now_iso() }),
            );
            return false;
        }

        if let Ok(body) = resp.json::<Value>().await {
            if let Some(new_access) = body.get("accessToken").and_then(|v| v.as_str()) {
                let new_refresh = body
                    .get("refreshToken")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let new_expires = body
                    .get("expiresAt")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let mut guard = self.inner.lock().unwrap();
                guard.auth.logged_in = true;
                guard.auth.access_token = Some(new_access.to_string());
                if let Some(r) = new_refresh {
                    guard.auth.refresh_token = Some(r);
                }
                if let Some(e) = new_expires {
                    guard.auth.expires_at = Some(e);
                }
                return true;
            }
        }
        false
    }

    pub(crate) async fn relay_request_json(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, (StatusCode, Value)> {
        let (relay_base, token) = {
            let guard = self.inner.lock().unwrap();
            (
                guard.auth.relay_base_url.clone(),
                guard.auth.access_token.clone(),
            )
        };
        let Some(base) = relay_base else {
            return Err((
                StatusCode::UNAUTHORIZED,
                json!({ "ok": false, "code": "auth_invalid", "message": "not logged in to relay" }),
            ));
        };
        let Some(mut access_token) = token else {
            return Err((
                StatusCode::UNAUTHORIZED,
                json!({ "ok": false, "code": "auth_invalid", "message": "missing access token" }),
            ));
        };

        let normalized_path = if path.starts_with('/') {
            path.to_string()
        } else {
            format!("/{path}")
        };
        let url = format!("{}{}", base.trim_end_matches('/'), normalized_path);

        for attempt in 0..2 {
            let mut req = self
                .http_client
                .request(method.clone(), &url)
                .bearer_auth(&access_token);
            if let Some(ref payload) = body {
                req = req.json(payload);
            }
            let resp = req.send().await.map_err(|e| {
                (
                    StatusCode::BAD_GATEWAY,
                    json!({ "ok": false, "code": "peer_unreachable", "message": e.to_string() }),
                )
            })?;

            if resp.status() == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
                if self.try_refresh_relay_token().await {
                    let refreshed = self.inner.lock().unwrap().auth.access_token.clone();
                    if let Some(tok) = refreshed {
                        access_token = tok;
                        continue;
                    }
                }
                return Err((
                    StatusCode::UNAUTHORIZED,
                    json!({ "ok": false, "code": "auth_invalid", "message": "relay access token expired" }),
                ));
            }

            let status = StatusCode::from_u16(resp.status().as_u16())
                .unwrap_or(StatusCode::BAD_GATEWAY);
            let parsed = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
            if !status.is_success() {
                return Err((status, parsed));
            }
            return Ok(parsed);
        }

        Err((
            StatusCode::UNAUTHORIZED,
            json!({ "ok": false, "code": "auth_invalid", "message": "relay auth failed" }),
        ))
    }

    pub(crate) async fn fetch_directory_from_relay(&self, app_id: Option<&str>) -> Result<Value, (StatusCode, Value)> {
        let mut path = "/api/directory".to_string();
        if let Some(aid) = app_id.filter(|s| !s.trim().is_empty()) {
            let encoded: String = url::form_urlencoded::byte_serialize(aid.as_bytes()).collect();
            path.push_str(&format!("?appId={encoded}"));
        }
        self.relay_request_json(reqwest::Method::GET, &path, None).await
    }

    pub(crate) async fn resolve_peer_endpoints_with_auth(
        &self,
        target_device_id: &str,
        target_daemon_host_id: Option<&str>,
    ) -> Vec<(String, String, Option<String>)> {
        let mut candidates: Vec<(String, String, Option<String>)> = Vec::new();
        let Ok(dir) = self.fetch_directory_from_relay(None).await else {
            return candidates;
        };
        let Some(devices) = dir
            .get("directory")
            .and_then(|d| d.get("devices"))
            .or_else(|| dir.get("devices"))
            .and_then(|d| d.as_array())
        else {
            return candidates;
        };

        let target = devices.iter().find(|d| {
            let dev_id = d.get("deviceId").and_then(|v| v.as_str()).unwrap_or("");
            let host_id = d
                .get("daemon")
                .and_then(|dm| dm.get("daemonHostId"))
                .or_else(|| d.get("daemon").and_then(|dm| dm.get("hostId")))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            dev_id == target_device_id
                || target_daemon_host_id.is_some_and(|h| !h.is_empty() && host_id == h)
        });

        let Some(dev) = target else {
            return candidates;
        };

        if let Some(endpoints) = dev
            .get("daemon")
            .and_then(|dm| dm.get("endpoints"))
            .and_then(|e| e.as_array())
        {
            for kind_pref in ["lan", "tailscale"] {
                for ep in endpoints {
                    let kind = ep.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    if kind != kind_pref {
                        continue;
                    }
                    let auth_token = ep
                        .get("authToken")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    if let (Some(host), Some(port)) = (
                        ep.get("host").and_then(|v| v.as_str()),
                        ep.get("port").and_then(|v| v.as_u64()),
                    ) {
                        candidates.push((kind.to_string(), format!("http://{host}:{port}"), auth_token));
                    } else if let Some(ws_url) = ep.get("wsUrl").and_then(|v| v.as_str()) {
                        let http_url = ws_url
                            .replacen("wss://", "https://", 1)
                            .replacen("ws://", "http://", 1);
                        candidates.push((kind.to_string(), http_url, auth_token));
                    }
                }
            }
        }
        candidates
    }

    async fn resolve_peer_endpoints(
        &self,
        target_device_id: &str,
        target_daemon_host_id: Option<&str>,
    ) -> Vec<(String, String)> {
        self.resolve_peer_endpoints_with_auth(target_device_id, target_daemon_host_id)
            .await
            .into_iter()
            .map(|(kind, url, _)| (kind, url))
            .collect()
    }

    pub(crate) async fn deliver_to_peer(
        &self,
        record: &MessageRecord,
        explicit_peer_url: Option<&str>,
    ) -> (String, String, Option<String>, bool) {
        let mut candidates: Vec<(String, String)> = Vec::new();
        if let Some(url) = explicit_peer_url.filter(|s| !s.trim().is_empty()) {
            candidates.push(("direct".to_string(), url.trim_end_matches('/').to_string()));
        }
        if let Some(ref target_dev) = record.target_device_id {
            candidates.extend(
                self.resolve_peer_endpoints(target_dev, record.target_daemon_host_id.as_deref())
                    .await,
            );
        }

        let payload = json!({
            "messageId": record.message_id,
            "senderDeviceId": self.device_id,
            "senderDaemonHostId": self.daemon_host_id,
            "envelope": record.envelope,
        });

        for (route_kind, base_url) in candidates {
            let url = format!("{}/v1/peer/deliver", base_url.trim_end_matches('/'));
            match self.http_client.post(&url).json(&payload).send().await {
                Ok(resp) => {
                    if let Ok(body) = resp.json::<Value>().await {
                        let status = body
                            .get("status")
                            .and_then(|v| v.as_str())
                            .unwrap_or("delivered")
                            .to_string();
                        let stage = body
                            .get("stage")
                            .and_then(|v| v.as_str())
                            .unwrap_or("peer_accepted")
                            .to_string();
                        let queued = body.get("queued").and_then(|v| v.as_bool()).unwrap_or(false);
                        return (status, stage, Some(route_kind), queued);
                    }
                    return (
                        "resultUnknown".to_string(),
                        "ack_parse_failed".to_string(),
                        Some(route_kind),
                        record.envelope.delivery_mode == "durable_queue",
                    );
                }
                Err(_) => continue,
            }
        }

        let queued = record.envelope.delivery_mode == "durable_queue";
        (
            "peer_unreachable".to_string(),
            if queued { "queued_outbox" } else { "failed" }.to_string(),
            None,
            queued,
        )
    }

    async fn retry_outbound_message(&self, message_id: &str) -> bool {
        let record = {
            let guard = self.inner.lock().unwrap();
            guard.messages.get(message_id).cloned()
        };
        let Some(rec) = record else { return false };
        if rec.direction != "outbound" || !rec.queued {
            return false;
        }
        let (status, stage, route_kind, still_queued) = self.deliver_to_peer(&rec, None).await;
        if status == "delivered" || status == "target_app_offline" {
            let updated_at = now_iso();
            let source_app_id = rec.envelope.source_app_id.clone();
            {
                let mut guard = self.inner.lock().unwrap();
                if let Some(m) = guard.messages.get_mut(message_id) {
                    m.status = status.clone();
                    m.stage = stage.clone();
                    m.route_kind = route_kind.clone();
                    m.queued = still_queued;
                    m.updated_at = updated_at.clone();
                }
                self.persist_state_locked(&guard);
            }
            self.emit_sse(
                Some(source_app_id),
                "delivery_status",
                json!({
                    "messageId": message_id,
                    "status": status,
                    "stage": stage,
                    "routeKind": route_kind,
                    "queued": still_queued,
                    "updatedAt": updated_at,
                }),
            );
            return true;
        }
        false
    }

    pub(crate) fn flush_queued_inbound_for_app(&self, app_id: &str) {
        let mut to_emit: Vec<MessageRecord> = Vec::new();
        {
            let mut guard = self.inner.lock().unwrap();
            let mut dirty = false;
            for msg in guard.messages.values_mut() {
                if msg.direction == "inbound"
                    && msg.envelope.target_app_id == app_id
                    && !msg.consumed
                    && msg.status == "target_app_offline"
                {
                    if let Ok(next_status) =
                        crate::config::ontology::transition_inbound_delivery_ready(&msg.status)
                    {
                        msg.status = next_status.to_string();
                        msg.stage = "delivered_to_app".to_string();
                        msg.queued = false;
                        msg.updated_at = now_iso();
                        to_emit.push(msg.clone());
                        dirty = true;
                    }
                }
            }
            if dirty {
                self.persist_state_locked(&guard);
            }
        }
        for msg in to_emit {
            self.emit_sse(
                Some(app_id.to_string()),
                "message",
                serde_json::to_value(&msg).unwrap_or_default(),
            );
        }
    }
}



struct AppLeaseRequest {
    op: crate::config::ontology::AppLeaseOp,
    app_id: String,
    instance_id: String,
    version: Option<String>,
    protocol_version: Option<u32>,
    status: Option<String>,
    capabilities: Option<Vec<String>>,
    metadata: Option<Value>,
    lease_ttl_ms: Option<u64>,
}

struct ParsedAppLease {
    op: crate::config::ontology::AppLeaseOp,
    key: String,
    app_id: String,
    instance_id: String,
    version: Option<String>,
    protocol_version: Option<u32>,
    status: Option<String>,
    capabilities: Option<Vec<String>>,
    metadata: Option<Value>,
    clamped_ttl: Option<u64>,
    facts: crate::config::ontology::AppLeaseFacts,
}

struct AdmittedAppLease {
    op: crate::config::ontology::AppLeaseOp,
    key: String,
    app_id: String,
    instance_id: String,
    version: Option<String>,
    protocol_version: Option<u32>,
    status: Option<String>,
    capabilities: Option<Vec<String>>,
    metadata: Option<Value>,
    clamped_ttl: Option<u64>,
}

fn chip_parse_app_lease(
    cold: &AppLeaseColdCtx<'_>,
    req: AppLeaseRequest,
) -> Result<ParsedAppLease, String> {
    let policy = cold.policy;
    let app_id = req.app_id.trim().to_string();
    let instance_id = req.instance_id.trim().to_string();
    let key = format!("{app_id}:{instance_id}");
    let clamped_ttl = req
        .lease_ttl_ms
        .map(|t| t.clamp(policy.min_ttl_ms, policy.max_ttl_ms));
    let facts = crate::config::ontology::AppLeaseFacts {
        has_valid_identity: !app_id.is_empty() && !instance_id.is_empty(),
        ttl_within_bounds: true,
    };
    Ok(ParsedAppLease {
        op: req.op,
        key,
        app_id,
        instance_id,
        version: req.version,
        protocol_version: req.protocol_version,
        status: req.status,
        capabilities: req.capabilities,
        metadata: req.metadata,
        clamped_ttl,
        facts,
    })
}

fn chip_admit_app_lease(
    cold: &AppLeaseColdCtx<'_>,
    parsed: ParsedAppLease,
) -> Result<AdmittedAppLease, String> {
    let rt = cold.rt;
    let policy = cold.policy;
    let chip = crate::config::ontology::app_lease_chip().map_err(str::to_string)?;
    let (current, next_count) = {
        let guard = rt.inner.lock().unwrap();
        let cur = match guard.apps.get(&parsed.key) {
            None => crate::config::ontology::AppLeaseState::Unregistered,
            Some(entry) if entry.app.status == policy.offline_status => {
                crate::config::ontology::AppLeaseState::Offline
            }
            Some(_) => crate::config::ontology::AppLeaseState::Active,
        };
        let next_cnt = guard.apps.len() + usize::from(!guard.apps.contains_key(&parsed.key));
        (cur, next_cnt)
    };
    if matches!(parsed.op, crate::config::ontology::AppLeaseOp::Heartbeat)
        && current == crate::config::ontology::AppLeaseState::Unregistered
    {
        return Err("NOT_FOUND:app instance not registered".into());
    }
    chip.transitions
        .transition(current, parsed.op, &parsed.facts)
        .map_err(|e| match e {
            "APP_LEASE_IDENTITY_REQUIRED" => {
                "INVALID_REQUEST:appId and instanceId are required".into()
            }
            other => other.to_string(),
        })?;
    chip.population
        .check_count(next_count)
        .map_err(str::to_string)?;
    Ok(AdmittedAppLease {
        op: parsed.op,
        key: parsed.key,
        app_id: parsed.app_id,
        instance_id: parsed.instance_id,
        version: parsed.version,
        protocol_version: parsed.protocol_version,
        status: parsed.status,
        capabilities: parsed.capabilities,
        metadata: parsed.metadata,
        clamped_ttl: parsed.clamped_ttl,
    })
}

fn chip_commit_app_lease(
    cold: &AppLeaseColdCtx<'_>,
    admitted: AdmittedAppLease,
) -> Result<(RegisteredApp, u64), String> {
    let rt = cold.rt;
    let policy = cold.policy;
    let chip = crate::config::ontology::app_lease_chip().map_err(str::to_string)?;
    let (result_app, effective_ttl) = {
        let mut guard = rt.inner.lock().unwrap();
        let next_cnt = guard.apps.len() + usize::from(!guard.apps.contains_key(&admitted.key));
        chip.population
            .check_count(next_cnt)
            .map_err(str::to_string)?;
        match admitted.op {
            crate::config::ontology::AppLeaseOp::Register => {
                let ttl = admitted.clamped_ttl.unwrap_or(policy.default_ttl_ms);
                let app = RegisteredApp {
                    app_id: admitted.app_id.clone(),
                    instance_id: admitted.instance_id,
                    version: admitted
                        .version
                        .unwrap_or_else(|| policy.default_version.to_string()),
                    protocol_version: admitted
                        .protocol_version
                        .unwrap_or(policy.default_protocol_version),
                    status: admitted
                        .status
                        .unwrap_or_else(|| policy.online_status.to_string()),
                    capabilities: admitted.capabilities.unwrap_or_default(),
                    metadata: admitted.metadata,
                    updated_at: now_iso(),
                };
                guard.apps.insert(
                    admitted.key,
                    AppLeaseEntry {
                        app: app.clone(),
                        lease_ttl_ms: ttl,
                        expires_at_ms: now_ms() + ttl,
                    },
                );
                (app, ttl)
            }
            crate::config::ontology::AppLeaseOp::Heartbeat => {
                let Some(entry) = guard.apps.get_mut(&admitted.key) else {
                    return Err("NOT_FOUND:app instance not registered".into());
                };
                if let Some(st) = admitted.status {
                    entry.app.status = st;
                } else if entry.app.status == policy.offline_status {
                    entry.app.status = policy.online_status.to_string();
                }
                if let Some(meta) = admitted.metadata {
                    entry.app.metadata = Some(meta);
                }
                if let Some(ttl) = admitted.clamped_ttl {
                    entry.lease_ttl_ms = ttl;
                }
                entry.expires_at_ms = now_ms() + entry.lease_ttl_ms;
                entry.app.updated_at = now_iso();
                (entry.app.clone(), entry.lease_ttl_ms)
            }
            _ => return Err("UNSUPPORTED_LEASE_PIPELINE_OP".into()),
        }
    };
    rt.directory_changed.notify_one();
    if result_app.status != policy.offline_status {
        rt.flush_queued_inbound_for_app(&result_app.app_id);
    }
    Ok((result_app, effective_ttl))
}

zterm_chips_stages!(
    app_lease_pipeline<'a>, CompositeChip<AppLeaseColdCtx<'a>, AppLeaseRequest, (RegisteredApp, u64)>,
    pre {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
        },
    chain "daemon.public_v1.app_lease", "request", "lease_granted",
    [
        ("parse_lease", "request", "parsed", Effect::Pure, chip_parse_app_lease),
        ("admit_transition_and_population", "parsed", "admitted", Effect::Read, chip_admit_app_lease),
        ("commit_lease", "admitted", "lease_granted", Effect::Write, chip_commit_app_lease),
    ],
);

pub(crate) fn app_lease_inspection() -> pipeline_runtime::ontology::Inspection {
    app_lease_pipeline().inspect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DaemonConfig;
    use tokio::net::TcpListener;

    fn test_cfg(dir: &Path, id: &str, token: &str) -> DaemonConfig {
        DaemonConfig {
            zterm_dir: dir.to_path_buf(),
            config_path: dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 0,
            auth_token: token.to_string(),
            daemon_host_id: id.to_string(),
            device_id: id.to_string(),
            relay: None,
            storage: None,
        }
    }

    #[tokio::test]
    async fn dual_rust_daemon_public_v1_blackbox_e2e() {
        let base_dir = std::env::temp_dir().join(format!("zterm-rs-v1-e2e-{}", uuid::Uuid::new_v4()));
        let dir_a = base_dir.join("a");
        let dir_b = base_dir.join("b");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();

        let listener_a = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_a = listener_a.local_addr().unwrap().port();
        let listener_b = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_b = listener_b.local_addr().unwrap().port();

        let rt_a = PublicV1Runtime::new(&test_cfg(&dir_a, "dev-a", "tok-a"), port_a);
        let rt_b = PublicV1Runtime::new(&test_cfg(&dir_b, "dev-b", "tok-b"), port_b);

        let app_a = v1_router(Arc::clone(&rt_a));
        let app_b = v1_router(Arc::clone(&rt_b));

        let srv_a = tokio::spawn(async move { axum::serve(listener_a, app_a).await.unwrap() });
        let srv_b = tokio::spawn(async move { axum::serve(listener_b, app_b).await.unwrap() });

        // 1. Verify runtime discovery file exists with mode 0600
        assert!(rt_a.runtime_file_path.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&rt_a.runtime_file_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let client = reqwest::Client::new();

        // 2. Unauthorized rejected, authorized health passes
        let unauth = client
            .get(format!("http://127.0.0.1:{port_a}/v1/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let health: Value = client
            .get(format!("http://127.0.0.1:{port_a}/v1/health"))
            .bearer_auth("tok-a")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(health["ok"], true);
        assert_eq!(health["deviceId"], "dev-a");

        // 3. Send to B while humanagent is NOT registered on B -> target_app_offline (durable_queue)
        let queued_res: Value = client
            .post(format!("http://127.0.0.1:{port_a}/v1/messages/send"))
            .bearer_auth("tok-a")
            .json(&json!({
                "targetDeviceId": "dev-b",
                "peerBaseUrl": format!("http://127.0.0.1:{port_b}"),
                "envelope": {
                    "sourceAppId": "humanagent",
                    "targetAppId": "humanagent",
                    "topic": "ticket.create",
                    "contentType": "application/json",
                    "body": { "ticketId": "T-1" },
                    "deliveryMode": "durable_queue",
                    "ttlMs": 60000
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(queued_res["status"], "target_app_offline");
        assert_eq!(queued_res["queued"], true);
        let msg_id_1 = queued_res["messageId"].as_str().unwrap().to_string();

        // 4. Register humanagent on B -> queued message transitions to delivered and is readable via status/ack/consume
        let reg_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/apps/register"))
            .bearer_auth("tok-b")
            .json(&json!({
                "appId": "humanagent",
                "instanceId": "ha-b-1",
                "version": "0.1.0",
                "protocolVersion": 1,
                "capabilities": ["ticket.v1"],
                "leaseTtlMs": 60000
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(reg_b["ok"], true);

        let st_b: Value = client
            .get(format!("http://127.0.0.1:{port_b}/v1/messages/{msg_id_1}/status"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(st_b["message"]["status"], "delivered");
        assert_eq!(st_b["message"]["envelope"]["body"]["ticketId"], "T-1");

        // 5. Ack & consume on B
        let ack_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/messages/{msg_id_1}/ack"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ack_b["message"]["acked"], true);

        let cons_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/messages/{msg_id_1}/consume"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(cons_b["message"]["consumed"], true);

        // 5b. evo-audio-input registers on B like any other app; fail_fast audio
        //     frames on topic `evo.asr.stream` deliver immediately when online
        //     and are rejected without queueing when the voice node is offline.
        let evo_reg_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/apps/register"))
            .bearer_auth("tok-b")
            .json(&json!({
                "appId": "evo-audio-input",
                "instanceId": "evo-mac-studio",
                "version": "0.1.0",
                "protocolVersion": 1,
                "status": "online",
                "capabilities": [
                    "asr.offload.v1",
                    "asr.frames.opus",
                    "lexicon.sync.v1",
                    "quick-phrases.sync.v1"
                ],
                "leaseTtlMs": 60000
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(evo_reg_b["ok"], true);
        assert_eq!(evo_reg_b["app"]["appId"], "evo-audio-input");

        let audio_frame: Value = client
            .post(format!("http://127.0.0.1:{port_a}/v1/messages/send"))
            .bearer_auth("tok-a")
            .json(&json!({
                "targetDeviceId": "dev-b",
                "peerBaseUrl": format!("http://127.0.0.1:{port_b}"),
                "envelope": {
                    "sourceAppId": "zterm-android",
                    "targetAppId": "evo-audio-input",
                    "topic": "evo.asr.stream",
                    "contentType": "application/octet-stream",
                    "body": { "encoding": "opus", "seq": 1, "data": "T2dnUwACAAAAAAAA" },
                    "deliveryMode": "fail_fast",
                    "ttlMs": 5000
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(audio_frame["ok"], true);
        assert_eq!(audio_frame["status"], "delivered");
        assert_eq!(audio_frame["queued"], false);
        let audio_msg_id = audio_frame["messageId"].as_str().unwrap().to_string();

        let audio_status: Value = client
            .get(format!("http://127.0.0.1:{port_b}/v1/messages/{audio_msg_id}/status"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(audio_status["message"]["envelope"]["topic"], "evo.asr.stream");
        assert_eq!(audio_status["message"]["envelope"]["deliveryMode"], "fail_fast");

        let audio_offline: Value = client
            .post(format!("http://127.0.0.1:{port_a}/v1/messages/send"))
            .bearer_auth("tok-a")
            .json(&json!({
                "targetDeviceId": "dev-a",
                "peerBaseUrl": format!("http://127.0.0.1:{port_a}"),
                "envelope": {
                    "sourceAppId": "zterm-android",
                    "targetAppId": "evo-audio-input",
                    "topic": "evo.asr.stream",
                    "contentType": "application/octet-stream",
                    "body": { "encoding": "opus", "seq": 2, "data": "T2dnUwACAAAAAAAA" },
                    "deliveryMode": "fail_fast",
                    "ttlMs": 5000
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(audio_offline["ok"], false);
        assert_eq!(audio_offline["status"], "target_app_offline");
        assert_eq!(audio_offline["queued"], false);

        // 6. Send to unreachable peer with fail_fast -> peer_unreachable, queued=false
        let unreach: Value = client
            .post(format!("http://127.0.0.1:{port_a}/v1/messages/send"))
            .bearer_auth("tok-a")
            .json(&json!({
                "targetDeviceId": "dev-offline",
                "envelope": {
                    "sourceAppId": "humanagent",
                    "targetAppId": "humanagent",
                    "body": "ping",
                    "deliveryMode": "fail_fast"
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(unreach["status"], "peer_unreachable");
        assert_eq!(unreach["queued"], false);

        srv_a.abort();
        srv_b.abort();
        let _ = fs::remove_dir_all(&base_dir);
    }

    #[tokio::test]
    async fn app_lease_ontology_chips_enforce_transitions_ownership_and_population_cap() {
        use crate::config::ontology::{app_lease_chip, AppLeaseOp, MAX_REGISTERED_APP_LEASES};

        let tmp = std::env::temp_dir().join(format!("zterm-app-lease-onto-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let rt = PublicV1Runtime::new(&test_cfg(&tmp, "dev-onto", "tok-onto"), 19999);

        let chip = app_lease_chip().expect("app_lease_chip");
        assert_eq!(
            chip.ownership
                .keys(&json!({ "daemonHostId": "dev-onto", "appId": "humanagent" })),
            Ok(("dev-onto", "humanagent"))
        );

        // Heartbeat on unregistered app must be refused before write
        let missing_hb = rt
            .apply_app_lease(
                AppLeaseOp::Heartbeat,
                "humanagent".into(),
                "inst-1".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .expect_err("unregistered heartbeat must fail");
        assert!(missing_hb.starts_with("NOT_FOUND:"));

        // Empty identity rejected by transition guard
        let empty_id = rt
            .apply_app_lease(
                AppLeaseOp::Register,
                "  ".into(),
                "inst-1".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .expect_err("empty app_id must fail");
        assert!(empty_id.starts_with("INVALID_REQUEST:"));

        // Register up to MAX_REGISTERED_APP_LEASES (64) succeeds
        for i in 0..MAX_REGISTERED_APP_LEASES {
            let (app, ttl) = rt
                .apply_app_lease(
                    AppLeaseOp::Register,
                    format!("app-{i}"),
                    "inst-0".into(),
                    Some("1.0.0".into()),
                    Some(1),
                    None,
                    None,
                    None,
                    Some(30_000),
                )
                .expect("lease within 0..64 population cap");
            assert_eq!(app.status, "online");
            assert_eq!(ttl, 30_000);
        }

        // Re-registering or heartbeating an existing lease at capacity (64) still succeeds
        let (hb_app, _) = rt
            .apply_app_lease(
                AppLeaseOp::Heartbeat,
                "app-0".into(),
                "inst-0".into(),
                None,
                None,
                Some("busy".into()),
                None,
                None,
                None,
            )
            .expect("heartbeat at cap succeeds");
        assert_eq!(hb_app.status, "busy");

        // 65th distinct lease must be rejected by BoundRelation::check_count BEFORE write
        let over_cap = rt
            .apply_app_lease(
                AppLeaseOp::Register,
                "app-overflow".into(),
                "inst-0".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .expect_err("65th app lease must be rejected by Ontology cardinality");
        assert_eq!(over_cap, "ONTOLOGY_CARDINALITY_MISMATCH");
        assert_eq!(rt.registered_apps_snapshot().len(), MAX_REGISTERED_APP_LEASES);

        let _ = fs::remove_dir_all(&tmp);
    }
}
