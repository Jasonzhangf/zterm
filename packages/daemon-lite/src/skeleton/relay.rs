use crate::config::DaemonConfig;
use crate::operators::android_shell_file_scope_policy::resolve_android_full_fs_enabled;
use crate::operators::android_host_tier_policy::{
    resolve_android_host_tier, shell_backends_for_tier, AndroidHostTier, AndroidHostTierFacts,
    MIN_ANDROID_HOST_API_LEVEL,
};
use crate::operators::client_telemetry::ClientTelemetryStore;
use crate::operators::delivery::DeliveryManager;
use crate::operators::media_bridge::MediaBridge;
use crate::operators::net_probe::{detect_lan_ip, detect_tailscale_ip};
use crate::operators::pty::PtyManager;
use crate::operators::public_v1::PublicV1Runtime;
use crate::operators::remote_window_catalog::RemoteWindowCatalog;
use crate::operators::transfer::TransferManager;
use crate::skeleton::webrtc::WebRtcPeerManager;
use crate::skeleton::ws::run_relay_mux_peer;
use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

#[derive(Debug, Clone)]
pub(crate) enum RelaySignalPayload {
    Value(Value),
    RawJson(Arc<str>),
}

impl From<Value> for RelaySignalPayload {
    fn from(v: Value) -> Self {
        Self::Value(v)
    }
}

fn format_relay_signal_envelope(peer_id: &str, msg: RelaySignalPayload) -> String {
    let peer_json = serde_json::to_string(peer_id).unwrap_or_else(|_| "\"\"".to_string());
    match msg {
        RelaySignalPayload::RawJson(raw) => {
            let mut out = String::with_capacity(peer_json.len() + raw.len() + 48);
            out.push_str(r#"{"type":"relay-signal","peerId":"#);
            out.push_str(&peer_json);
            out.push_str(r#","message":"#);
            out.push_str(&raw);
            out.push('}');
            out
        }
        RelaySignalPayload::Value(val) => {
            json!({
                "type": "relay-signal",
                "peerId": peer_id,
                "message": val,
            })
            .to_string()
        }
    }
}

#[path = "relay_dns_cache.rs"]
mod relay_dns_cache;

#[path = "relay_policy.rs"]
mod relay_policy;
use relay_policy::*;

struct RelayLoginTokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_at: Option<String>,
    user: Option<Value>,
}

async fn login_relay(
    base: &str,
    username: &str,
    password: &str,
    dns_cache_path: &Path,
) -> Result<RelayLoginTokens> {
    let login_url = url::Url::parse(base)?.join("api/auth/login")?.to_string();
    let payload = json!({ "username": username, "password": password });
    let resp = relay_dns_cache::post_json_with_dns_fallback(
        &login_url,
        &payload,
        Duration::from_secs(15),
        dns_cache_path,
    )
    .await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("relay login failed ({status}): {body}");
    }
    let body: Value = resp.json().await?;
    let access_token = body
        .get("accessToken")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .context("relay login response missing accessToken")?;
    let refresh_token = body
        .get("refreshToken")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let expires_at = body
        .get("expiresAt")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let user = body.get("user").cloned();
    Ok(RelayLoginTokens {
        access_token,
        refresh_token,
        expires_at,
        user,
    })
}

async fn ack_telemetry_events(
    base: &str,
    access_token: &str,
    host_id: &str,
    event_ids: &[String],
    dns_cache_path: &Path,
) -> Result<()> {
    if event_ids.is_empty() {
        return Ok(());
    }
    let ack_url = url::Url::parse(base)?
        .join("api/telemetry/host-events/ack")?
        .to_string();
    let payload = json!({
        "hostId": host_id,
        "eventIds": event_ids,
    });
    let resp = relay_dns_cache::post_json_with_bearer_dns_fallback(
        &ack_url,
        access_token,
        &payload,
        Duration::from_secs(10),
        dns_cache_path,
    )
    .await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("relay telemetry ack failed ({status}): {body}");
    }
    Ok(())
}

async fn pull_pending_telemetry_events(
    base: &str,
    access_token: &str,
    host_id: &str,
    dns_cache_path: &Path,
    store: &ClientTelemetryStore,
) -> Result<usize> {
    let mut pull_url = url::Url::parse(base)?.join("api/telemetry/host-events")?;
    pull_url
        .query_pairs_mut()
        .append_pair("hostId", host_id)
        .append_pair("limit", "50");
    let resp = relay_dns_cache::get_json_with_bearer_dns_fallback(
        pull_url.as_str(),
        access_token,
        Duration::from_secs(10),
        dns_cache_path,
    )
    .await?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("relay telemetry pull failed ({status}): {body}");
    }
    let body: Value = resp.json().await?;
    let events = body
        .get("events")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if events.is_empty() {
        return Ok(0);
    }
    let result = store.ingest_batch(&events)?;
    if !result.ack_event_ids.is_empty() {
        ack_telemetry_events(base, access_token, host_id, &result.ack_event_ids, dns_cache_path)
            .await?;
    }
    Ok(result.newly_written)
}

fn build_storage_registered_app(
    cfg: &DaemonConfig,
    now_iso: &str,
) -> Option<crate::operators::public_v1::RegisteredApp> {
    let storage = cfg.storage.as_ref()?;
    Some(crate::operators::public_v1::RegisteredApp {
        app_id: "zterm-storage".to_string(),
        instance_id: "storage-node".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        protocol_version: 1,
        status: "online".to_string(),
        capabilities: vec!["file-hub-storage".to_string(), "nas-share".to_string()],
        metadata: Some(json!({
            "role": storage.role,
            "storageKind": storage.storage_kind,
            "defaultStorageRoot": storage.default_root_path,
            "shareSubdir": storage.share_subdir,
            "mountHint": storage.mount_hint,
            "label": storage.label,
        })),
        updated_at: now_iso.to_string(),
    })
}

fn build_android_host_registered_app_from_facts(
    enabled: bool,
    facts: AndroidHostTierFacts,
    explicit_tier: Option<AndroidHostTier>,
    termux_available: bool,
    tmux_available: bool,
    full_fs_enabled: bool,
    now_iso: &str,
) -> Option<crate::operators::public_v1::RegisteredApp> {
    if !enabled {
        return None;
    }
    let effective_facts = match explicit_tier {
        Some(AndroidHostTier::Standard) => AndroidHostTierFacts {
            root_ready: false,
            shizuku_ready: false,
            adb_worker_ready: false,
            ..facts
        },
        Some(AndroidHostTier::ShizukuAdb) => AndroidHostTierFacts {
            root_ready: false,
            ..facts
        },
        Some(AndroidHostTier::Unsupported) => AndroidHostTierFacts {
            api_level: 0,
            ..facts
        },
        Some(AndroidHostTier::Root) | None => facts,
    };
    let resolved = resolve_android_host_tier(effective_facts);
    let effective_tier = resolved.tier;
    let effective_caps: Vec<String> = resolved
        .capabilities
        .iter()
        .map(|s| (*s).to_string())
        .collect();
    let shell_backends: Vec<String> =
        shell_backends_for_tier(effective_tier, termux_available, tmux_available)
            .into_iter()
            .map(|s| s.to_string())
            .collect();
    Some(crate::operators::public_v1::RegisteredApp {
        app_id: "zterm-android-host".to_string(),
        instance_id: "android-host".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        protocol_version: 1,
        status: "online".to_string(),
        capabilities: effective_caps,
        metadata: Some(json!({
            "hostTier": effective_tier.as_str(),
            "apiLevel": facts.api_level,
            "unlockSupported": resolved.unlock_supported,
            "privacyScreenOffSupported": resolved.privacy_screen_off_supported,
            "rootModuleInstalled": resolved.root_module_installed,
            "shellBackends": shell_backends,
            "fullFsEnabled": resolve_android_full_fs_enabled(effective_tier, full_fs_enabled),
        })),
        updated_at: now_iso.to_string(),
    })
}

fn env_flag_enabled(key: &str) -> bool {
    crate::config::settings::env_flag_enabled(key)
}

fn build_android_host_registered_app(
    now_iso: &str,
) -> Option<crate::operators::public_v1::RegisteredApp> {
    let enabled = cfg!(target_os = "android") || env_flag_enabled("ZTERM_ANDROID_HOST_ENABLED");
    if !enabled {
        return None;
    }
    let api_level = std::env::var("ZTERM_ANDROID_API_LEVEL")
        .ok()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(MIN_ANDROID_HOST_API_LEVEL);
    let explicit_tier = std::env::var("ZTERM_ANDROID_HOST_TIER")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| AndroidHostTier::parse(&s));
    let root_ready = env_flag_enabled("ZTERM_ANDROID_ROOT_READY")
        || explicit_tier == Some(AndroidHostTier::Root);
    let shizuku_ready = env_flag_enabled("ZTERM_ANDROID_SHIZUKU_READY")
        || explicit_tier == Some(AndroidHostTier::ShizukuAdb);
    let adb_worker_ready = env_flag_enabled("ZTERM_ANDROID_ADB_WORKER_READY");
    let accessibility_ready = env_flag_enabled("ZTERM_ANDROID_ACCESSIBILITY_READY");
    let module_installed = env_flag_enabled("ZTERM_ANDROID_ROOT_MODULE_INSTALLED");
    let termux_available = env_flag_enabled("ZTERM_ANDROID_TERMUX_AVAILABLE")
        || std::env::var("ZTERM_ANDROID_SHELL")
            .ok()
            .is_some_and(|s| s.contains("com.termux"));
    let tmux_available = env_flag_enabled("ZTERM_ANDROID_TMUX_AVAILABLE");
    let full_fs_enabled = env_flag_enabled("ZTERM_ANDROID_FULL_FS_ENABLED");
    let facts = AndroidHostTierFacts {
        api_level,
        accessibility_ready,
        shizuku_ready,
        adb_worker_ready,
        root_ready,
        module_installed,
    };
    build_android_host_registered_app_from_facts(
        enabled,
        facts,
        explicit_tier,
        termux_available,
        tmux_available,
        full_fs_enabled,
        now_iso,
    )
}

async fn build_directory_update(
    cfg: &DaemonConfig,
    pty: &PtyManager,
    public_v1: &PublicV1Runtime,
    media: &MediaBridge,
) -> (Value, Option<String>) {
    let now_iso = chrono::Utc::now().to_rfc3339();
    let auth_required = !cfg.auth_token.is_empty();
    let mut endpoints = Vec::new();
    if let Some(lan_ip) = detect_lan_ip() {
        endpoints.push(json!({
            "id": format!("lan:{lan_ip}:{}", cfg.port),
            "kind": "lan",
            "host": lan_ip,
            "port": cfg.port,
            "wsUrl": format!("ws://{lan_ip}:{}", cfg.port),
            "authRequired": auth_required,
            "lastSeenAt": now_iso,
        }));
    }
    if let Some(ts_ip) = detect_tailscale_ip() {
        endpoints.push(json!({
            "id": format!("tailscale:{ts_ip}:{}", cfg.port),
            "kind": "tailscale",
            "host": ts_ip,
            "port": cfg.port,
            "wsUrl": format!("ws://{ts_ip}:{}", cfg.port),
            "authRequired": auth_required,
            "lastSeenAt": now_iso,
        }));
    }
    // The authenticated account directory supplies the configured credential
    // for direct WebSocket routes. RTC signaling uses the Relay account.
    if auth_required {
        for endpoint in &mut endpoints {
            endpoint["authToken"] = json!(cfg.auth_token);
        }
    }
    endpoints.push(json!({
        "id": format!("rtc-direct:{}", cfg.daemon_host_id),
        "kind": "rtc-direct",
        "relayHostId": cfg.daemon_host_id,
        "authRequired": auth_required,
        "lastSeenAt": now_iso,
    }));
    endpoints.push(json!({
        "id": format!("relay-rtc:{}", cfg.daemon_host_id),
        "kind": "relay-rtc",
        "relayHostId": cfg.daemon_host_id,
        "authRequired": auth_required,
        "lastSeenAt": now_iso,
    }));

    let sessions: Vec<Value> = pty
        .list_sessions()
        .into_iter()
        .map(|s| {
            json!({
                "name": s.name,
                "cwd": s.cwd,
                "updatedAt": now_iso,
            })
        })
        .collect();

    let mut apps = public_v1.registered_apps_snapshot();
    if let Some(storage_app) = build_storage_registered_app(cfg, &now_iso) {
        apps.push(storage_app);
    }
    if let Some(android_host_app) = build_android_host_registered_app(&now_iso) {
        apps.push(android_host_app);
    }
    let mut stream_control_digest: Option<String> = None;
    if media.is_available() {
        let live_control = media.fetch_stream_control().await;
        let (capabilities, metadata) = match live_control {
            Some((caps, stream_control, digest)) => {
                if !digest.is_empty() {
                    stream_control_digest = Some(digest);
                }
                let final_caps = if caps.is_empty() {
                    build_media_app_capabilities(std::env::consts::OS)
                } else {
                    caps
                };
                (final_caps, Some(json!({ "streamControl": stream_control })))
            }
            None => (build_media_app_capabilities(std::env::consts::OS), None),
        };
        apps.push(crate::operators::public_v1::RegisteredApp {
            app_id: "zterm-media".to_string(),
            instance_id: "media-sidecar".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            protocol_version: 1,
            status: "online".to_string(),
            capabilities,
            metadata,
            updated_at: now_iso.clone(),
        });
    }
    let mut directory = json!({
        "endpoints": endpoints,
        "sessions": sessions,
        "publishedAt": now_iso,
    });
    if !apps.is_empty() {
        directory["apps"] = serde_json::to_value(&apps).unwrap_or_else(|_| json!([]));
    }

    (
        json!({
            "type": "directory-update",
            "directory": directory
        }),
        stream_control_digest,
    )
}

fn build_media_app_capabilities(os: &str) -> Vec<String> {
    let base: &[&str] = match os {
        "macos" => &[
            "remote-window-stream",
            "codec:h264",
            "codec:hevc",
            "codec-negotiation:v1",
            "atlas:uniform-native",
        ],
        _ => &[
            "remote-window-stream",
            "codec:h264",
            "codec-negotiation:v1",
        ],
    };
    base.iter().map(|s| (*s).to_string()).collect()
}

fn current_platform_name() -> &'static str {
    match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    }
}

pub async fn run_relay_loop(
    cfg: DaemonConfig,
    pty: Arc<PtyManager>,
    public_v1: Arc<PublicV1Runtime>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
) {
    if std::env::var("ZTERM_DISABLE_RELAY").ok().as_deref() == Some("1") {
        println!("traversal relay: disabled (ZTERM_DISABLE_RELAY=1)");
        std::future::pending::<()>().await;
        return;
    }
    let relay = match cfg.relay {
        Some(ref r) => r.clone(),
        None => {
            println!("traversal relay: disabled (missing relay config)");
            std::future::pending::<()>().await;
            return;
        }
    };
    let base = normalize_relay_base(&relay.relay_url);
    let dns_cache_path = relay_dns_cache::relay_dns_cache_path(&cfg.zterm_dir);
    let client_telemetry = Arc::new(ClientTelemetryStore::new(&cfg.zterm_dir));
    println!("traversal relay: {base} (host={})", relay.host_id);

    let mut reconnect_attempt: u32 = 0;
    let mut skip_next_backoff = false;
    loop {
        let tokens = if !relay.password.is_empty() && !relay.username.is_empty() {
            match login_relay(&base, &relay.username, &relay.password, &dns_cache_path).await {
                Ok(t) => t,
                Err(err) => {
                    eprintln!("relay login error: {err}");
                    public_v1.set_relay_connected(false);
                    let delay = resolve_relay_reconnect_delay_ms(reconnect_attempt);
                    reconnect_attempt = reconnect_attempt.saturating_add(1);
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
                        _ = public_v1.relay_reconnect.notified() => {
                            reconnect_attempt = 0;
                        }
                    }
                    continue;
                }
            }
        } else if !relay.access_token.is_empty() {
            RelayLoginTokens {
                access_token: relay.access_token.clone(),
                refresh_token: None,
                expires_at: None,
                user: None,
            }
        } else {
            eprintln!("relay login error: missing relay password and accessToken");
            public_v1.set_relay_connected(false);
            tokio::time::sleep(Duration::from_secs(5)).await;
            continue;
        };
        public_v1.update_relay_auth(
            base.clone(),
            tokens.access_token.clone(),
            tokens.refresh_token.clone(),
            tokens.expires_at.clone(),
            tokens.user.clone(),
            false,
        );

        let mut ws_url = match to_ws_url(&base, "ws/host").and_then(|u| Ok(url::Url::parse(&u)?)) {
            Ok(u) => u,
            Err(err) => {
                eprintln!("invalid relay ws/host URL: {err}");
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            }
        };
        ws_url
            .query_pairs_mut()
            .append_pair("token", &tokens.access_token)
            .append_pair("hostId", &relay.host_id)
            .append_pair("deviceId", &relay.device_id)
            .append_pair("deviceName", &relay.device_name)
            .append_pair("platform", current_platform_name())
            .append_pair("appVersion", env!("CARGO_PKG_VERSION"))
            .append_pair("daemonVersion", env!("CARGO_PKG_VERSION"));

        let ws_stream =
            match relay_dns_cache::connect_ws_with_dns_fallback(ws_url.as_str(), &dns_cache_path)
                .await
            {
                Ok((stream, _)) => stream,
            Err(err) => {
                eprintln!("relay ws connect error: {err}");
                let delay = resolve_relay_reconnect_delay_ms(reconnect_attempt);
                reconnect_attempt = reconnect_attempt.saturating_add(1);
                tokio::select! {
                    _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
                    _ = public_v1.relay_reconnect.notified() => {
                        reconnect_attempt = 0;
                    }
                }
                continue;
            }
        };

        let (mut write, mut read) = ws_stream.split();
        let (signal_out_tx, mut signal_out_rx) = mpsc::channel::<(String, RelaySignalPayload)>(256);
        let relay_stun_host = url::Url::parse(&base)
            .ok()
            .and_then(|u| u.host_str().map(|h| format!("{h}:3479")));
        let mut rtc_peers = WebRtcPeerManager::new(
            cfg.daemon_host_id.clone(),
            relay_stun_host,
            Arc::clone(&pty),
            Arc::clone(&media),
            Arc::clone(&catalog),
            Arc::clone(&transfer),
            Arc::clone(&delivery),
            signal_out_tx.clone(),
        );
        let mut ws_relay_peers: HashMap<String, mpsc::Sender<Value>> = HashMap::new();
        let mut ping_tick = tokio::time::interval(Duration::from_secs(8));
        let mut publish_tick = tokio::time::interval(Duration::from_secs(30));
        let mut control_watch_tick = tokio::time::interval(Duration::from_secs(5));
        let mut last_stream_control_digest: Option<String> = None;
        let mut last_rx = tokio::time::Instant::now();
        const RELAY_RX_TIMEOUT: Duration = Duration::from_secs(20);

        loop {
            tokio::select! {
                _ = ping_tick.tick() => {
                    if last_rx.elapsed() > RELAY_RX_TIMEOUT {
                        eprintln!("relay ws heartbeat timeout (>20s without pong/rx), reconnecting...");
                        break;
                    }
                    if write.send(Message::Ping(vec![])).await.is_err() {
                        break;
                    }
                }
                _ = publish_tick.tick() => {
                    let (update, digest) = build_directory_update(&cfg, &pty, &public_v1, &media).await;
                    if digest.is_some() {
                        last_stream_control_digest = digest;
                    }
                    if write.send(Message::Text(update.to_string())).await.is_err() {
                        break;
                    }
                }
                _ = control_watch_tick.tick() => {
                    if media.is_available() {
                        if let Some((_, _, digest)) = media.fetch_stream_control().await {
                            if !digest.is_empty() && last_stream_control_digest.as_deref() != Some(digest.as_str()) {
                                let (update, next_digest) = build_directory_update(&cfg, &pty, &public_v1, &media).await;
                                if next_digest.is_some() {
                                    last_stream_control_digest = next_digest;
                                } else {
                                    last_stream_control_digest = Some(digest);
                                }
                                if write.send(Message::Text(update.to_string())).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
                _ = public_v1.directory_changed.notified() => {
                    let (update, digest) = build_directory_update(&cfg, &pty, &public_v1, &media).await;
                    if digest.is_some() {
                        last_stream_control_digest = digest;
                    }
                    if write.send(Message::Text(update.to_string())).await.is_err() {
                        break;
                    }
                }
                _ = public_v1.relay_reconnect.notified() => {
                    eprintln!("relay reconnect requested, reconnecting immediately...");
                    reconnect_attempt = 0;
                    skip_next_backoff = true;
                    break;
                }
                Some((peer_id, msg)) = signal_out_rx.recv() => {
                    let env = format_relay_signal_envelope(&peer_id, msg);
                    if write.send(Message::Text(env)).await.is_err() {
                        break;
                    }
                }
                incoming = read.next() => {
                    match incoming {
                        Some(Ok(Message::Text(text))) => {
                            last_rx = tokio::time::Instant::now();
                            if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
                                match parsed.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                                    "relay-ready" => {
                                        reconnect_attempt = 0;
                                        println!("traversal relay host online: {}", relay.host_id);
                                        public_v1.set_relay_connected(true);
                                        let (update, digest) = build_directory_update(&cfg, &pty, &public_v1, &media).await;
                                        if digest.is_some() {
                                            last_stream_control_digest = digest;
                                        }
                                        if write.send(Message::Text(update.to_string())).await.is_err() {
                                            break;
                                        }
                                        let pull_base = base.clone();
                                        let pull_token = tokens.access_token.clone();
                                        let pull_host_id = relay.host_id.clone();
                                        let pull_dns = dns_cache_path.clone();
                                        let pull_store = Arc::clone(&client_telemetry);
                                        tokio::spawn(async move {
                                            if let Err(err) = pull_pending_telemetry_events(
                                                &pull_base,
                                                &pull_token,
                                                &pull_host_id,
                                                &pull_dns,
                                                &pull_store,
                                            )
                                            .await
                                            {
                                                eprintln!("relay telemetry pull error: {err}");
                                            }
                                        });
                                    }
                                    "relay-signal" => {
                                        if let (Some(pid), Some(msg)) = (
                                            parsed.get("peerId").and_then(|v| v.as_str()),
                                            parsed.get("message").cloned(),
                                        ) {
                                            let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                            if msg_type.starts_with("mux-") {
                                                let tx = ws_relay_peers
                                                    .entry(pid.to_string())
                                                    .or_insert_with(|| {
                                                        let (in_tx, in_rx) = mpsc::channel::<Value>(256);
                                                        tokio::spawn(run_relay_mux_peer(
                                                            pid.to_string(),
                                                            cfg.daemon_host_id.clone(),
                                                            Arc::clone(&pty),
                                                            Arc::clone(&media),
                                                            Arc::clone(&catalog),
                                                            Arc::clone(&transfer),
                                                            Arc::clone(&delivery),
                                                            in_rx,
                                                            signal_out_tx.clone(),
                                                        ));
                                                        in_tx
                                                    });
                                                if tx.try_send(msg).is_err() {
                                                    ws_relay_peers.remove(pid);
                                                }
                                            } else {
                                                rtc_peers.handle_signal(pid, msg).await;
                                            }
                                        }
                                    }
                                    "relay-peer-close" => {
                                        if let Some(pid) = parsed.get("peerId").and_then(|v| v.as_str()) {
                                            ws_relay_peers.remove(pid);
                                            rtc_peers.close_peer(pid).await;
                                        }
                                    }
                                    "global-network-policy-update" => {
                                        if let Some((primary_net, updated_at_ms)) = parse_global_network_policy_update(&parsed) {
                                            let media_clone = Arc::clone(&media);
                                            tokio::spawn(async move {
                                                if let Err(err) = media_clone.apply_network_priority(&primary_net, updated_at_ms).await {
                                                    eprintln!("failed to apply global network policy ({primary_net}): {err}");
                                                }
                                            });
                                        }
                                    }
                                    "client-telemetry-events" => {
                                        if let Some(events) = parsed
                                            .get("payload")
                                            .and_then(|p| p.get("events"))
                                            .and_then(Value::as_array)
                                        {
                                            match client_telemetry.ingest_batch(events) {
                                                Ok(result) if !result.ack_event_ids.is_empty() => {
                                                    let ack_base = base.clone();
                                                    let ack_token = tokens.access_token.clone();
                                                    let ack_host_id = relay.host_id.clone();
                                                    let ack_dns = dns_cache_path.clone();
                                                    let ack_ids = result.ack_event_ids;
                                                    tokio::spawn(async move {
                                                        if let Err(err) = ack_telemetry_events(
                                                            &ack_base,
                                                            &ack_token,
                                                            &ack_host_id,
                                                            &ack_ids,
                                                            &ack_dns,
                                                        )
                                                        .await
                                                        {
                                                            eprintln!("relay telemetry ack error: {err}");
                                                        }
                                                    });
                                                }
                                                Ok(_) => {}
                                                Err(err) => {
                                                    eprintln!("relay telemetry ingest error: {err}");
                                                }
                                            }
                                        }
                                    }
                                    "relay-error" => {
                                        eprintln!("relay error: {parsed}");
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Some(Ok(Message::Pong(_))) | Some(Ok(Message::Ping(_))) | Some(Ok(Message::Binary(_))) => {
                            last_rx = tokio::time::Instant::now();
                        }
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                        _ => {}
                    }
                }
            }
        }

        public_v1.set_relay_connected(false);
        if skip_next_backoff {
            skip_next_backoff = false;
            eprintln!("relay ws reconnecting immediately...");
            continue;
        }
        let delay = resolve_relay_reconnect_delay_ms(reconnect_attempt);
        reconnect_attempt = reconnect_attempt.saturating_add(1);
        eprintln!("relay ws disconnected, reconnecting in {delay}ms...");
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
            _ = public_v1.relay_reconnect.notified() => {
                reconnect_attempt = 0;
            }
        }
    }
}

fn parse_global_network_policy_update(envelope: &Value) -> Option<(String, u64)> {
    let payload = envelope.get("payload")?;
    let primary = payload
        .get("primaryNetwork")
        .and_then(Value::as_str)?
        .trim()
        .to_ascii_lowercase();
    if primary != "lan" && primary != "wan" {
        return None;
    }
    let updated_at_ms = payload
        .get("updatedAtMs")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    Some((primary, updated_at_ms))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::StorageConfig;

    #[test]
    fn parses_global_network_policy_update_envelope() {
        let ok = json!({
            "type": "global-network-policy-update",
            "payload": {
                "schemaVersion": 1,
                "primaryNetwork": "WAN",
                "updatedAtMs": 123456789
            }
        });
        assert_eq!(
            parse_global_network_policy_update(&ok),
            Some(("wan".to_string(), 123456789))
        );
        let bad = json!({
            "type": "global-network-policy-update",
            "payload": { "primaryNetwork": "invalid" }
        });
        assert_eq!(parse_global_network_policy_update(&bad), None);
    }

    #[test]
    fn storage_registered_app_emits_zterm_storage_metadata() {
        let base_dir = std::env::temp_dir().join(format!("zterm-daemon-lite-storage-{}", uuid::Uuid::new_v4()));
        let cfg = DaemonConfig {
            zterm_dir: base_dir.clone(),
            config_path: base_dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 3333,
            auth_token: String::new(),
            daemon_host_id: "t2s".to_string(),
            device_id: "t2s".to_string(),
            relay: None,
            storage: Some(StorageConfig {
                role: "storage".to_string(),
                storage_kind: "nas".to_string(),
                default_root_path: "/tmp/zfsv3/nvme11/data/zterm-hub".to_string(),
                share_subdir: "share".to_string(),
                mount_hint: Some("~/Mounts/t2s-nvme11/zterm-hub".to_string()),
                label: Some("T2S NAS".to_string()),
            }),
        };
        let app = build_storage_registered_app(&cfg, "2026-12-18T00:00:00Z").expect("storage app");
        let serialized = serde_json::to_value(&app).expect("serialize");
        assert_eq!(serialized["appId"], "zterm-storage");
        assert_eq!(serialized["capabilities"], json!(["file-hub-storage", "nas-share"]));
        assert_eq!(serialized["metadata"]["role"], "storage");
        assert_eq!(serialized["metadata"]["storageKind"], "nas");
        assert_eq!(serialized["metadata"]["defaultStorageRoot"], "/tmp/zfsv3/nvme11/data/zterm-hub");
        assert_eq!(serialized["metadata"]["shareSubdir"], "share");
    }

    #[test]
    fn android_host_registered_app_publishes_tier_and_capability_metadata() {
        let disabled = build_android_host_registered_app_from_facts(
            false,
            AndroidHostTierFacts {
                api_level: 34,
                accessibility_ready: true,
                shizuku_ready: false,
                adb_worker_ready: false,
                root_ready: false,
                module_installed: false,
            },
            None,
            false,
            false,
            false,
            "2026-12-25T00:00:00Z",
        );
        assert!(disabled.is_none());

        let app = build_android_host_registered_app_from_facts(
            true,
            AndroidHostTierFacts {
                api_level: 34,
                accessibility_ready: true,
                shizuku_ready: false,
                adb_worker_ready: false,
                root_ready: true,
                module_installed: true,
            },
            None,
            true,
            true,
            true,
            "2026-12-25T00:00:00Z",
        )
        .expect("android host app");
        let serialized = serde_json::to_value(&app).expect("serialize");
        assert_eq!(serialized["appId"], "zterm-android-host");
        assert_eq!(serialized["metadata"]["hostTier"], "root");
        assert_eq!(serialized["metadata"]["apiLevel"], 34);
        assert_eq!(serialized["metadata"]["unlockSupported"], true);
        assert_eq!(serialized["metadata"]["privacyScreenOffSupported"], true);
        assert_eq!(serialized["metadata"]["rootModuleInstalled"], true);
        assert_eq!(
            serialized["metadata"]["shellBackends"],
            json!(["sh", "termux", "su", "tmux"])
        );
        assert_eq!(serialized["metadata"]["fullFsEnabled"], true);

        let std_app = build_android_host_registered_app_from_facts(
            true,
            AndroidHostTierFacts {
                api_level: 33,
                accessibility_ready: true,
                shizuku_ready: false,
                adb_worker_ready: false,
                root_ready: false,
                module_installed: false,
            },
            Some(AndroidHostTier::Standard),
            false,
            true,
            true,
            "2026-12-25T00:00:00Z",
        )
        .expect("standard android host app");
        let std_json = serde_json::to_value(&std_app).expect("serialize");
        assert_eq!(std_json["metadata"]["hostTier"], "standard");
        assert_eq!(std_json["metadata"]["unlockSupported"], false);
        assert_eq!(std_json["metadata"]["privacyScreenOffSupported"], false);
        assert_eq!(std_json["metadata"]["shellBackends"], json!(["sh"]));
        assert_eq!(std_json["metadata"]["fullFsEnabled"], false);
    }

    #[test]
    fn relay_raw_json_envelope_matches_value_envelope_and_backoff_table_steps() {
        let raw_msg: Arc<str> = Arc::from(r#"{"type":"mux-pong","payload":{"sentAt":42}}"#);
        let env_raw = format_relay_signal_envelope("peer-\"1\"", RelaySignalPayload::RawJson(raw_msg));
        let parsed_raw: Value = serde_json::from_str(&env_raw).expect("valid raw envelope json");
        let env_val = format_relay_signal_envelope(
            "peer-\"1\"",
            RelaySignalPayload::Value(json!({"type":"mux-pong","payload":{"sentAt":42}})),
        );
        let parsed_val: Value = serde_json::from_str(&env_val).expect("valid value envelope json");
        assert_eq!(parsed_raw, parsed_val);

        assert_eq!(resolve_relay_reconnect_delay_ms(0), 300);
        assert_eq!(resolve_relay_reconnect_delay_ms(1), 600);
        assert_eq!(resolve_relay_reconnect_delay_ms(2), 1_200);
        assert_eq!(resolve_relay_reconnect_delay_ms(3), 3_000);
        assert_eq!(resolve_relay_reconnect_delay_ms(10), 3_000);

        assert_eq!(to_ws_url("http://127.0.0.1:9000/", "ws/host").unwrap(), "ws://127.0.0.1:9000/ws/host");
        assert_eq!(to_ws_url("https://relay.example/", "ws/host").unwrap(), "wss://relay.example/ws/host");
        assert_eq!(to_ws_url("ws://relay.example/", "ws/host").unwrap(), "ws://relay.example/ws/host");
    }

    #[test]
    fn media_app_capabilities_advertise_hevc_only_on_macos() {
        let mac_caps = build_media_app_capabilities("macos");
        assert!(mac_caps.contains(&"remote-window-stream".to_string()));
        assert!(mac_caps.contains(&"codec:h264".to_string()));
        assert!(mac_caps.contains(&"codec:hevc".to_string()));
        assert!(mac_caps.contains(&"codec-negotiation:v1".to_string()));

        for other in ["windows", "linux"] {
            let caps = build_media_app_capabilities(other);
            assert!(caps.contains(&"codec:h264".to_string()));
            assert!(caps.contains(&"codec-negotiation:v1".to_string()));
            assert!(!caps.contains(&"codec:hevc".to_string()), "{other} must not advertise codec:hevc");
        }
    }

    #[tokio::test]
    async fn media_bridge_fetch_stream_control_reads_schema_and_detects_digest_change() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let rev = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(1));
        let rev_srv = std::sync::Arc::clone(&rev);
        let server = tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let r = rev_srv.load(std::sync::atomic::Ordering::Relaxed);
                let digest = if r == 1 { "digest-v1" } else { "digest-v2" };
                let body = json!({
                    "ok": true,
                    "streamControl": {
                        "schemaVersion": 1,
                        "revision": r,
                        "digest": digest,
                        "capabilities": ["remote-window-stream", "codec:h264", "host-stream-control:v1"],
                        "groupControls": [],
                        "streamControls": [],
                        "virtualDisplayPresets": []
                    }
                })
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        let bridge = MediaBridge::new_for_test_port(port);
        let (caps1, ctrl1, dig1) = bridge.fetch_stream_control().await.expect("first streamControl");
        assert!(caps1.contains(&"host-stream-control:v1".to_string()));
        assert_eq!(ctrl1["schemaVersion"], 1);
        assert_eq!(dig1, "digest-v1");
        rev.store(2, std::sync::atomic::Ordering::Relaxed);
        let (_, _, dig2) = bridge.fetch_stream_control().await.expect("second streamControl");
        assert_eq!(dig2, "digest-v2");
        assert_ne!(dig1, dig2);
        let _ = server.await;
    }

    #[tokio::test]
    async fn pulls_pending_telemetry_writes_jsonl_and_posts_ack() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for i in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap();
                let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
                requests.push(req_text);
                let body = if i == 0 {
                    json!({
                        "ok": true,
                        "hostId": "mac-studio",
                        "events": [
                            {
                                "eventId": "evt-pull-1",
                                "deviceId": "phone-1",
                                "platform": "android",
                                "trigger": "connect-timeout",
                                "reason": "direct timeout",
                                "accessToken": "must-strip"
                            }
                        ]
                    })
                    .to_string()
                } else {
                    json!({ "ok": true, "hostId": "mac-studio", "ackedCount": 1 }).to_string()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
            requests
        });

        let dir = std::env::temp_dir().join(format!("zterm-relay-pull-test-{}", uuid::Uuid::new_v4()));
        let store = ClientTelemetryStore::new(&dir);
        let base = format!("http://127.0.0.1:{port}/");
        let dns_cache = dir.join("relay-dns-cache.json");
        let written = pull_pending_telemetry_events(&base, "tok-abc", "mac-studio", &dns_cache, &store)
            .await
            .expect("pull telemetry");
        assert_eq!(written, 1);

        let requests = server.await.unwrap();
        assert!(requests[0].starts_with("GET /api/telemetry/host-events?hostId=mac-studio&limit=50"));
        assert!(requests[0].to_ascii_lowercase().contains("authorization: bearer tok-abc"));
        assert!(requests[1].starts_with("POST /api/telemetry/host-events/ack"));
        assert!(requests[1].contains("evt-pull-1"));

        let content = std::fs::read_to_string(store.log_path()).expect("read telemetry jsonl");
        assert!(content.contains("evt-pull-1"));
        assert!(!content.contains("must-strip"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
