use crate::config::DaemonConfig;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::stream::Stream;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::convert::Infallible;
use std::fs;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{broadcast, Notify};

pub const DEFAULT_APP_ID: &str = "zterm";
const DEFAULT_LEASE_TTL_MS: u64 = 60_000;
const MIN_LEASE_TTL_MS: u64 = 1_000;
const MAX_LEASE_TTL_MS: u64 = 600_000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn atomic_write_file(path: &Path, content: &str, mode_0600: bool) -> std::io::Result<()> {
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
struct AppLeaseEntry {
    app: RegisteredApp,
    lease_ttl_ms: u64,
    expires_at_ms: u64,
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PersistedV1State {
    messages: HashMap<String, MessageRecord>,
}

#[derive(Debug, Clone)]
struct SseBroadcastItem {
    target_app_id: Option<String>, // None = broadcast to all streams
    event_name: String,
    data: Value,
}

struct InnerState {
    auth: AuthState,
    apps: HashMap<String, AppLeaseEntry>,
    messages: HashMap<String, MessageRecord>,
}

pub struct PublicV1Runtime {
    pub device_id: String,
    pub daemon_host_id: String,
    pub local_token: String,
    pub base_url: String,
    pub ws_url: String,
    pub runtime_file_path: PathBuf,
    state_file_path: PathBuf,
    http_client: reqwest::Client,
    inner: Mutex<InnerState>,
    sse_tx: broadcast::Sender<SseBroadcastItem>,
    pub directory_changed: Notify,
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

        let persisted: PersistedV1State = fs::read_to_string(&state_file_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();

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
            runtime_file_path,
            state_file_path,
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
        });

        let _ = rt.write_runtime_discovery_file();
        rt.spawn_background_sweeper();
        rt
    }

    pub fn write_runtime_discovery_file(&self) -> std::io::Result<()> {
        let payload = json!({
            "baseUrl": self.base_url,
            "wsUrl": self.ws_url,
            "localToken": self.local_token,
            "deviceId": self.device_id,
            "daemonHostId": self.daemon_host_id,
            "protocolVersion": 1,
            "updatedAt": now_iso(),
        });
        let text = serde_json::to_string_pretty(&payload).unwrap_or_default() + "\n";
        atomic_write_file(&self.runtime_file_path, &text, true)
    }

    fn persist_state_locked(&self, state: &InnerState) {
        let payload = PersistedV1State {
            messages: state.messages.clone(),
        };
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

    fn emit_sse(&self, target_app_id: Option<String>, event_name: &str, data: Value) {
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
                            entry.app.status = "offline".to_string();
                            entry.app.updated_at = now_iso();
                            changed_apps = true;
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
        if let Some(auth) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
            if let Some(tok) = auth
                .strip_prefix("Bearer ")
                .or_else(|| auth.strip_prefix("bearer "))
            {
                if tok.trim() == self.local_token {
                    return true;
                }
            }
        }
        if let Some(tok) = query_token {
            if tok.trim() == self.local_token {
                return true;
            }
        }
        false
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

    async fn fetch_directory_from_relay(&self, app_id: Option<&str>) -> Result<Value, (StatusCode, Value)> {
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

        let mut url = format!("{}/api/directory", base.trim_end_matches('/'));
        if let Some(aid) = app_id.filter(|s| !s.trim().is_empty()) {
            let encoded: String = url::form_urlencoded::byte_serialize(aid.as_bytes()).collect();
            url.push_str(&format!("?appId={encoded}"));
        }

        for attempt in 0..2 {
            let resp = self
                .http_client
                .get(&url)
                .bearer_auth(&access_token)
                .send()
                .await
                .map_err(|e| {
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
            let body = resp.json::<Value>().await.unwrap_or_else(|_| json!({}));
            if !status.is_success() {
                return Err((status, body));
            }
            return Ok(body);
        }

        Err((
            StatusCode::UNAUTHORIZED,
            json!({ "ok": false, "code": "auth_invalid", "message": "relay auth failed" }),
        ))
    }

    async fn resolve_peer_endpoints(
        &self,
        target_device_id: &str,
        target_daemon_host_id: Option<&str>,
    ) -> Vec<(String, String)> {
        let mut candidates: Vec<(String, String)> = Vec::new();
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
                    if let (Some(host), Some(port)) = (
                        ep.get("host").and_then(|v| v.as_str()),
                        ep.get("port").and_then(|v| v.as_u64()),
                    ) {
                        candidates.push((kind.to_string(), format!("http://{host}:{port}")));
                    } else if let Some(ws_url) = ep.get("wsUrl").and_then(|v| v.as_str()) {
                        let http_url = ws_url
                            .replacen("wss://", "https://", 1)
                            .replacen("ws://", "http://", 1);
                        candidates.push((kind.to_string(), http_url));
                    }
                }
            }
        }
        candidates
    }

    async fn deliver_to_peer(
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

    fn flush_queued_inbound_for_app(&self, app_id: &str) {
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
                    msg.status = "delivered".to_string();
                    msg.stage = "delivered_to_app".to_string();
                    msg.queued = false;
                    msg.updated_at = now_iso();
                    to_emit.push(msg.clone());
                    dirty = true;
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

// --- Request DTOs ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthLoginBody {
    username: String,
    password: String,
    relay_base_url: Option<String>,
    app_id: Option<String>,
    client_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterAppBody {
    app_id: String,
    instance_id: String,
    version: Option<String>,
    protocol_version: Option<u32>,
    status: Option<String>,
    capabilities: Option<Vec<String>>,
    metadata: Option<Value>,
    lease_ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatAppBody {
    app_id: String,
    instance_id: String,
    status: Option<String>,
    metadata: Option<Value>,
    lease_ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendMessageBody {
    target_device_id: String,
    target_daemon_host_id: Option<String>,
    peer_base_url: Option<String>,
    envelope: SendEnvelopeInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendEnvelopeInput {
    source_app_id: Option<String>,
    target_app_id: Option<String>,
    topic: Option<String>,
    content_type: Option<String>,
    body: Value,
    correlation_id: Option<String>,
    delivery_mode: Option<String>,
    ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PeerDeliverBody {
    message_id: String,
    sender_device_id: Option<String>,
    sender_daemon_host_id: Option<String>,
    envelope: EnvelopeRecord,
}

#[derive(Deserialize)]
struct AuthQuery {
    token: Option<String>,
    #[serde(rename = "appId")]
    app_id: Option<String>,
}

fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "ok": false, "code": "auth_invalid", "message": "unauthorized local token" })),
    )
        .into_response()
}

// --- Route Handlers ---

async fn handle_health(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let (apps_count, logged_in) = {
        let guard = rt.inner.lock().unwrap();
        let active = guard.apps.values().filter(|a| a.app.status != "offline").count();
        (active, guard.auth.logged_in)
    };
    Json(json!({
        "ok": true,
        "protocolVersion": 1,
        "deviceId": rt.device_id,
        "daemonHostId": rt.daemon_host_id,
        "appsCount": apps_count,
        "loggedIn": logged_in,
        "updatedAt": now_iso(),
    }))
    .into_response()
}

async fn handle_auth_status(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let auth = rt.inner.lock().unwrap().auth.clone();
    Json(json!({
        "ok": true,
        "loggedIn": auth.logged_in,
        "user": auth.user,
        "relayBaseUrl": auth.relay_base_url,
        "relayConnected": auth.relay_connected,
        "expiresAt": auth.expires_at,
    }))
    .into_response()
}

async fn handle_auth_login(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<AuthLoginBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let relay_base = body
        .relay_base_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| rt.inner.lock().unwrap().auth.relay_base_url.clone());
    let Some(base) = relay_base else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "code": "invalid_request", "message": "relayBaseUrl is required" })),
        )
            .into_response();
    };
    let url = format!("{}/api/auth/login", base.trim_end_matches('/'));
    let resp = match rt
        .http_client
        .post(&url)
        .json(&json!({
            "username": body.username,
            "password": body.password,
            "appId": body.app_id.unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
            "clientName": body.client_name.unwrap_or_else(|| rt.daemon_host_id.clone()),
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "ok": false, "code": "peer_unreachable", "message": e.to_string() })),
            )
                .into_response();
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let parsed: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        return (status, Json(parsed)).into_response();
    }

    let access_token = parsed
        .get("accessToken")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let refresh_token = parsed
        .get("refreshToken")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let expires_at = parsed
        .get("expiresAt")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let user = parsed.get("user").cloned();

    rt.update_relay_auth(
        base.clone(),
        access_token,
        refresh_token,
        expires_at.clone(),
        user.clone(),
        true,
    );

    Json(json!({
        "ok": true,
        "loggedIn": true,
        "user": user,
        "relayBaseUrl": base,
        "expiresAt": expires_at,
    }))
    .into_response()
}

async fn handle_auth_logout(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let (relay_base, access_token) = {
        let mut guard = rt.inner.lock().unwrap();
        let rb = guard.auth.relay_base_url.clone();
        let at = guard.auth.access_token.take();
        guard.auth.refresh_token = None;
        guard.auth.expires_at = None;
        guard.auth.user = None;
        guard.auth.logged_in = false;
        guard.auth.relay_connected = false;
        (rb, at)
    };
    if let (Some(base), Some(tok)) = (relay_base, access_token) {
        let url = format!("{}/api/auth/logout", base.trim_end_matches('/'));
        let _ = rt.http_client.post(&url).bearer_auth(tok).send().await;
    }
    Json(json!({ "ok": true, "loggedIn": false })).into_response()
}

async fn handle_apps_register(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<RegisterAppBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let app_id = body.app_id.trim().to_string();
    let instance_id = body.instance_id.trim().to_string();
    if app_id.is_empty() || instance_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "code": "invalid_request", "message": "appId and instanceId are required" })),
        )
            .into_response();
    }
    let ttl = body
        .lease_ttl_ms
        .unwrap_or(DEFAULT_LEASE_TTL_MS)
        .clamp(MIN_LEASE_TTL_MS, MAX_LEASE_TTL_MS);
    let app = RegisteredApp {
        app_id: app_id.clone(),
        instance_id: instance_id.clone(),
        version: body.version.unwrap_or_else(|| "0.1.0".to_string()),
        protocol_version: body.protocol_version.unwrap_or(1),
        status: body.status.unwrap_or_else(|| "online".to_string()),
        capabilities: body.capabilities.unwrap_or_default(),
        metadata: body.metadata,
        updated_at: now_iso(),
    };
    let key = format!("{app_id}:{instance_id}");
    {
        let mut guard = rt.inner.lock().unwrap();
        guard.apps.insert(
            key,
            AppLeaseEntry {
                app: app.clone(),
                lease_ttl_ms: ttl,
                expires_at_ms: now_ms() + ttl,
            },
        );
    }
    rt.directory_changed.notify_one();
    if app.status != "offline" {
        rt.flush_queued_inbound_for_app(&app_id);
    }
    Json(json!({ "ok": true, "app": app, "leaseTtlMs": ttl })).into_response()
}

async fn handle_apps_heartbeat(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<HeartbeatAppBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let key = format!("{}:{}", body.app_id.trim(), body.instance_id.trim());
    let updated_app = {
        let mut guard = rt.inner.lock().unwrap();
        let Some(entry) = guard.apps.get_mut(&key) else {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "code": "not_found", "message": "app instance not registered" })),
            )
                .into_response();
        };
        if let Some(status) = body.status {
            entry.app.status = status;
        } else if entry.app.status == "offline" {
            entry.app.status = "online".to_string();
        }
        if let Some(meta) = body.metadata {
            entry.app.metadata = Some(meta);
        }
        if let Some(ttl) = body.lease_ttl_ms {
            entry.lease_ttl_ms = ttl.clamp(MIN_LEASE_TTL_MS, MAX_LEASE_TTL_MS);
        }
        entry.expires_at_ms = now_ms() + entry.lease_ttl_ms;
        entry.app.updated_at = now_iso();
        entry.app.clone()
    };
    rt.directory_changed.notify_one();
    if updated_app.status != "offline" {
        rt.flush_queued_inbound_for_app(&updated_app.app_id);
    }
    Json(json!({ "ok": true, "app": updated_app })).into_response()
}

async fn handle_apps_delete(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath((app_id, instance_id)): AxumPath<(String, String)>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let key = format!("{}:{}", app_id.trim(), instance_id.trim());
    let removed = rt.inner.lock().unwrap().apps.remove(&key).is_some();
    if removed {
        rt.directory_changed.notify_one();
    }
    Json(json!({ "ok": true, "removed": removed })).into_response()
}

async fn handle_directory(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    match rt.fetch_directory_from_relay(q.app_id.as_deref()).await {
        Ok(body) => Json(body).into_response(),
        Err((status, body)) => (status, Json(body)).into_response(),
    }
}

async fn handle_messages_send(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<SendMessageBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let message_id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    let delivery_mode = body
        .envelope
        .delivery_mode
        .unwrap_or_else(|| "durable_queue".to_string());
    let envelope = EnvelopeRecord {
        source_app_id: body
            .envelope
            .source_app_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
        target_app_id: body
            .envelope
            .target_app_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
        topic: body.envelope.topic,
        content_type: body
            .envelope
            .content_type
            .unwrap_or_else(|| "application/json".to_string()),
        body: body.envelope.body,
        correlation_id: body.envelope.correlation_id,
        delivery_mode: delivery_mode.clone(),
        ttl_ms: body.envelope.ttl_ms,
    };
    let mut record = MessageRecord {
        message_id: message_id.clone(),
        direction: "outbound".to_string(),
        status: "pending".to_string(),
        stage: "sending".to_string(),
        route_kind: None,
        queued: false,
        acked: false,
        consumed: false,
        target_device_id: Some(body.target_device_id),
        target_daemon_host_id: body.target_daemon_host_id,
        sender_device_id: Some(rt.device_id.clone()),
        sender_daemon_host_id: Some(rt.daemon_host_id.clone()),
        envelope,
        created_at_ms: now,
        expires_at_ms: body.envelope.ttl_ms.map(|ttl| now + ttl),
        updated_at: now_iso(),
    };

    let (status, stage, route_kind, queued) = rt
        .deliver_to_peer(&record, body.peer_base_url.as_deref())
        .await;
    record.status = status.clone();
    record.stage = stage.clone();
    record.route_kind = route_kind.clone();
    record.queued = queued;
    record.updated_at = now_iso();

    {
        let mut guard = rt.inner.lock().unwrap();
        guard.messages.insert(message_id.clone(), record.clone());
        rt.persist_state_locked(&guard);
    }

    Json(json!({
        "ok": status == "delivered" || queued,
        "messageId": message_id,
        "status": status,
        "stage": stage,
        "routeKind": route_kind,
        "queued": queued,
    }))
    .into_response()
}

async fn handle_peer_deliver(
    State(rt): State<Arc<PublicV1Runtime>>,
    Json(body): Json<PeerDeliverBody>,
) -> Response {
    let target_app_id = if body.envelope.target_app_id.trim().is_empty() {
        DEFAULT_APP_ID.to_string()
    } else {
        body.envelope.target_app_id.trim().to_string()
    };
    let now = now_ms();
    let app_online = {
        let guard = rt.inner.lock().unwrap();
        guard.apps.values().any(|entry| {
            entry.app.app_id == target_app_id
                && entry.app.status != "offline"
                && entry.expires_at_ms > now
        })
    };

    let is_durable = body.envelope.delivery_mode == "durable_queue";
    if !app_online && !is_durable {
        return Json(json!({
            "ok": false,
            "messageId": body.message_id,
            "status": "target_app_offline",
            "stage": "rejected_fail_fast",
            "queued": false,
        }))
        .into_response();
    }

    let status = if app_online {
        "delivered".to_string()
    } else {
        "target_app_offline".to_string()
    };
    let stage = if app_online {
        "delivered_to_app".to_string()
    } else {
        "queued_peer_inbox".to_string()
    };
    let queued = !app_online;

    let record = MessageRecord {
        message_id: body.message_id.clone(),
        direction: "inbound".to_string(),
        status: status.clone(),
        stage: stage.clone(),
        route_kind: Some("peer-http".to_string()),
        queued,
        acked: false,
        consumed: false,
        target_device_id: Some(rt.device_id.clone()),
        target_daemon_host_id: Some(rt.daemon_host_id.clone()),
        sender_device_id: body.sender_device_id,
        sender_daemon_host_id: body.sender_daemon_host_id,
        envelope: body.envelope,
        created_at_ms: now,
        expires_at_ms: None,
        updated_at: now_iso(),
    };

    {
        let mut guard = rt.inner.lock().unwrap();
        guard.messages.insert(body.message_id.clone(), record.clone());
        rt.persist_state_locked(&guard);
    }

    if app_online {
        rt.emit_sse(
            Some(target_app_id),
            "message",
            serde_json::to_value(&record).unwrap_or_default(),
        );
    }

    Json(json!({
        "ok": true,
        "messageId": body.message_id,
        "status": status,
        "stage": stage,
        "queued": queued,
    }))
    .into_response()
}

struct ChannelSseStream {
    rx: tokio::sync::mpsc::Receiver<Event>,
}

impl Stream for ChannelSseStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(Some(ev)) => Poll::Ready(Some(Ok(ev))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

async fn handle_messages_stream(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let app_id = q
        .app_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_APP_ID.to_string());

    let mut broadcast_rx = rt.sse_tx.subscribe();
    let (tx, rx) = tokio::sync::mpsc::channel::<Event>(256);

    let initial_events = {
        let mut list = Vec::new();
        list.push(
            Event::default()
                .event("ready")
                .data(json!({ "appId": app_id, "deviceId": rt.device_id }).to_string()),
        );
        let guard = rt.inner.lock().unwrap();
        let mut unconsumed: Vec<&MessageRecord> = guard
            .messages
            .values()
            .filter(|m| {
                m.direction == "inbound"
                    && m.envelope.target_app_id == app_id
                    && !m.consumed
            })
            .collect();
        unconsumed.sort_by_key(|m| m.created_at_ms);
        for msg in unconsumed {
            list.push(
                Event::default()
                    .event("message")
                    .data(serde_json::to_value(msg).unwrap_or_default().to_string()),
            );
        }
        list
    };

    tokio::spawn(async move {
        for ev in initial_events {
            if tx.send(ev).await.is_err() {
                return;
            }
        }
        loop {
            match broadcast_rx.recv().await {
                Ok(item) => {
                    let matches = match &item.target_app_id {
                        None => true,
                        Some(target) => target == &app_id,
                    };
                    if matches {
                        let ev = Event::default()
                            .event(item.event_name)
                            .data(item.data.to_string());
                        if tx.send(ev).await.is_err() {
                            return;
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    });

    Sse::new(ChannelSseStream { rx })
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response()
}

async fn handle_message_ack(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(message_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let mut guard = rt.inner.lock().unwrap();
    let Some(msg) = guard.messages.get_mut(&message_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "code": "not_found", "message": "message not found" })),
        )
            .into_response();
    };
    msg.acked = true;
    msg.updated_at = now_iso();
    let snapshot = msg.clone();
    rt.persist_state_locked(&guard);
    Json(json!({ "ok": true, "message": snapshot })).into_response()
}

async fn handle_message_consume(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(message_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let mut guard = rt.inner.lock().unwrap();
    let Some(msg) = guard.messages.get_mut(&message_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "code": "not_found", "message": "message not found" })),
        )
            .into_response();
    };
    msg.acked = true;
    msg.consumed = true;
    msg.updated_at = now_iso();
    let snapshot = msg.clone();
    rt.persist_state_locked(&guard);
    Json(json!({ "ok": true, "message": snapshot })).into_response()
}

async fn handle_message_status(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(message_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let guard = rt.inner.lock().unwrap();
    let Some(msg) = guard.messages.get(&message_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "code": "not_found", "message": "message not found" })),
        )
            .into_response();
    };
    Json(json!({ "ok": true, "message": msg })).into_response()
}

pub fn v1_router(rt: Arc<PublicV1Runtime>) -> Router {
    Router::new()
        .route("/v1/health", get(handle_health))
        .route("/v1/auth/status", get(handle_auth_status))
        .route("/v1/auth/login", post(handle_auth_login))
        .route("/v1/auth/logout", post(handle_auth_logout))
        .route("/v1/apps/register", post(handle_apps_register))
        .route("/v1/apps/heartbeat", post(handle_apps_heartbeat))
        .route("/v1/apps/:app_id/:instance_id", delete(handle_apps_delete))
        .route("/v1/directory", get(handle_directory))
        .route("/v1/messages/send", post(handle_messages_send))
        .route("/v1/messages/stream", get(handle_messages_stream))
        .route("/v1/messages/:message_id/ack", post(handle_message_ack))
        .route("/v1/messages/:message_id/consume", post(handle_message_consume))
        .route("/v1/messages/:message_id/status", get(handle_message_status))
        .route("/v1/peer/deliver", post(handle_peer_deliver))
        .with_state(rt)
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
}
