#![cfg_attr(all(target_os = "windows", not(test)), windows_subsystem = "windows")]

mod main_policy;
use crate::main_policy::*;

mod browser_launch;
mod browser_launch_policy;
mod computer_use;
mod computer_use_policy;
mod encoder_fsm;
mod encoder_pool;
mod encoder_pool_policy;
mod encoder_recovery_policy;
mod host_audio_hub;
mod host_audio_hub_policy;
mod host_privacy_audio;
mod host_stream_control;
mod host_stream_control_policy;
mod input_dispatch;
mod input_dispatch_policy;
mod linux_browser_pin;
mod linux_browser_policy;
mod media_chips;
mod ontology;
mod stage_fsm;
mod stream_privacy_policy;
mod stream_start;
mod stream_start_policy;
mod virtual_stage;
mod virtual_stage_policy;
mod virtual_display;
mod virtual_display_policy;
mod workspace_atlas;
mod workspace_atlas_policy;
mod workspace_atlas_chips;
mod workspace_attempt;
mod workspace_attempt_policy;
mod workspace_access;
mod workspace_access_policy;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use encoder_pool::{
    reconcile_shared_encoder, schedule_desktop_stage_release_if_unused, release_stream_owner,
    ActiveStreamOwner, AppState, EncodingDemand, OutboundMessage, OutboundWsTx,
};
use futures_util::{SinkExt, StreamExt};
use input_dispatch::{handle_remote_input_envelope, make_ptt_key_event, map_ptt_key};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use stream_start::handle_start_v2;
use tokio::sync::{mpsc, Mutex};
use virtual_stage::DesktopStageManager;
use zterm_input::InputExecutor;
use zterm_protocol::{
    RemoteClipboardDataPayload, RemoteClipboardGetPayload, RemoteClipboardSetPayload,
    RemoteWindowInputEventPayload, RemoteWindowStreamAnswerV2Payload,
    RemoteWindowStreamIceCandidatePayload, RemoteWindowStreamQualityRequestPayload,
    RemoteWindowStreamStartRequestV2Payload, RemoteWindowStreamStopRequestPayload,
    VirtualMicAudioPayload, VirtualMicStartPayload,
};
use zterm_virtual_mic::VirtualMicManager;

#[cfg(windows)]
fn enable_windows_dpi_awareness() {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const std::ffi::c_char) -> isize;
        fn GetProcAddress(h_module: isize, lp_proc_name: *const std::ffi::c_char) -> isize;
    }
    #[link(name = "user32")]
    extern "system" {
        fn SetProcessDPIAware() -> i32;
    }
    unsafe {
        let user32 = GetModuleHandleA(b"user32.dll\0".as_ptr().cast());
        if user32 != 0 {
            let proc_addr = GetProcAddress(user32, b"SetProcessDpiAwarenessContext\0".as_ptr().cast());
            if proc_addr != 0 {
                let func: extern "system" fn(isize) -> i32 = std::mem::transmute(proc_addr);
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if func(-4) != 0 {
                    return;
                }
            }
        }
        let _ = SetProcessDPIAware();
    }
}

fn resolve_default_media_ipc_token_path() -> Option<std::path::PathBuf> {
    if let Ok(path) = std::env::var("ZTERM_MEDIA_IPC_TOKEN_FILE") {
        let trimmed = path.trim();
        if !trimmed.is_empty() {
            return Some(std::path::PathBuf::from(trimmed));
        }
    }
    let home = std::env::var("USERPROFILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("HOME").ok().filter(|s| !s.trim().is_empty()))?;
    Some(std::path::PathBuf::from(home).join(".zterm").join("media-ipc.token"))
}

fn resolve_media_ipc_token() -> Option<String> {
    if let Ok(token) = std::env::var("ZTERM_MEDIA_IPC_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let path = resolve_default_media_ipc_token_path()?;
    if let Ok(raw) = std::fs::read_to_string(&path) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let mut bytes = [0u8; 16];
    let now_nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let seed = now_nanos ^ (pid.rotate_left(32));
    for (idx, chunk) in bytes.chunks_mut(4).enumerate() {
        let val = ((seed >> (idx * 24)) as u32) ^ (std::process::id().wrapping_mul((idx as u32) + 1));
        chunk.copy_from_slice(&val.to_le_bytes());
    }
    let generated: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if std::fs::write(&path, format!("{generated}\n")).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        return Some(generated);
    }
    None
}

fn main() -> anyhow::Result<()> {
    host_privacy_audio::run_with_platform_main_loop(async_main())
}

async fn async_main() -> anyhow::Result<()> {
    #[cfg(windows)]
    enable_windows_dpi_awareness();

    #[cfg(windows)]
    {
        let filter = tracing_subscriber::EnvFilter::try_from_default_env()
            .unwrap_or_else(|_| "zterm_media_rs=info,zterm_webrtc=info,zterm_capture_vt=info,webrtc=warn".into());
        let file = std::env::var_os("USERPROFILE").and_then(|profile| {
            let log_dir = std::path::PathBuf::from(profile).join(".zterm").join("logs");
            let _ = std::fs::create_dir_all(&log_dir);
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_dir.join("zterm-media-rs.log"))
                .ok()
        });
        if let Some(file) = file {
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_ansi(false)
                .with_writer(std::sync::Mutex::new(file))
                .init();
        } else {
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .init();
        }
    }
    #[cfg(not(windows))]
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "zterm_media_rs=info,zterm_webrtc=info,zterm_capture_vt=info,webrtc=warn".into()),
        )
        .init();

    const DEFAULT_MEDIA_RS_PORT: u16 = 3334;
    let port: u16 = std::env::var("ZTERM_MEDIA_RS_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_MEDIA_RS_PORT);
    let allow_unauthenticated_dev = std::env::args().any(|a| a == "--allow-unauthenticated-dev");
    let ipc_token = resolve_media_ipc_token();
    if ipc_token.is_none() && !allow_unauthenticated_dev {
        anyhow::bail!("ZTERM_MEDIA_IPC_TOKEN is required (pass --allow-unauthenticated-dev only for local dev)");
    }

    let _idle_system_sleep_guard = zterm_capture_vt::MacIdleSystemSleepGuard::acquire();
    tracing::info!(
        idle_system_sleep_prevented = _idle_system_sleep_guard.is_active(),
        "initialized macOS idle system sleep guard"
    );

    let net_policy = zterm_network::active_network_policy();
    tracing::info!(
        policy_version = %net_policy.policy_version,
        baseline_commit = %net_policy.baseline_commit,
        lock_status = net_policy.lock_status.as_str(),
        lock_sha256 = %net_policy.active_sha256,
        override_active = matches!(net_policy.lock_status, zterm_network::PolicyLockStatus::OverrideActive),
        rejected_reason = net_policy.rejected_reason.as_deref().unwrap_or(""),
        "zterm-network policy loaded and lock verified"
    );

    let _ = tokio::task::spawn_blocking(|| crate::virtual_display::recover_orphaned_virtual_display_state(false)).await;

    let stream_control_revision = Arc::new(AtomicU64::new(1));
    let computer_use = computer_use::ComputerUseManager::new(Arc::clone(&stream_control_revision));
    let state = Arc::new(AppState {
        next_conn_id: AtomicU64::new(1),
        next_epoch: AtomicU64::new(1),
        atlas_layout_rev: AtomicU64::new(1),
        stream_control_revision,
        ipc_token,
        active_streams: Mutex::new(HashMap::new()),
        shared_encoders: Mutex::new(HashMap::new()),
        encoder_recovery_state: Mutex::new(HashMap::new()),
        atlas_metas: Mutex::new(HashMap::new()),
        encoder_starts: Default::default(),
        encoder_priority: Mutex::new(HashMap::new()),
        global_network_priority: Mutex::new(encoder_pool::load_global_network_priority()),
        shared_encoder_applied: Mutex::new(HashMap::new()),
        original_window_bounds: Mutex::new(HashMap::new()),
        desktop_stage: Arc::new(std::sync::Mutex::new(DesktopStageManager::new())),
        stage_transition: Mutex::new(()),
        stage_release_gen: AtomicU64::new(0),
        last_written_clipboard_sig: std::sync::Mutex::new(None),
        last_written_clipboard_change_count: std::sync::Mutex::new(None),
        targets_cache: std::sync::Mutex::new(None),
        virtual_display_manager: Default::default(),
        virtual_display_resize_gate: Mutex::new(()),
        input: InputExecutor::spawn(),
        vmic: VirtualMicManager::new(),
        host_audio_hub: host_audio_hub::HostAudioHub::new(),
        privacy_audio: host_privacy_audio::HostPrivacyAudioManager::new(),
        computer_use,
        deferred_paste_queue: std::sync::Mutex::new(std::collections::VecDeque::new()),
        deferred_paste_worker_active: std::sync::atomic::AtomicBool::new(false),
    });

    // Background lease TTL reaper for remote Computer Use.
    {
        let cu_reap = Arc::clone(&state.computer_use);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(5));
            loop {
                interval.tick().await;
                cu_reap.reap_expired();
            }
        });
    }

    // Pre-warm window target catalog in the background on startup so the first
    // `/api/targets` request returns immediately without blocking on enumeration.
    {
        let warm_state = Arc::clone(&state);
        tokio::spawn(async move {
            let raw = tokio::task::spawn_blocking(zterm_capture_vt::list_window_targets_json)
                .await
                .unwrap_or_else(|_| r#"{"windows":[]}"#.to_string());
            let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({ "windows": [] }));
            let parsed = Arc::new(browser_launch::with_auto_launch_browser_target(with_virtual_display_target(parsed)));
            if let Ok(mut guard) = warm_state.targets_cache.lock() {
                *guard = Some((std::time::Instant::now(), parsed));
            }
        });
    }

    let has_auth = state.ipc_token.is_some();
    let shutdown_state = Arc::clone(&state);
    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/status", get(status))
        .route("/api/targets", get(targets))
        .route("/api/dagpipe", get(dagpipe_inspect))
        .route("/api/network-priority", post(set_network_priority))
        .route("/api/host-privacy", post(host_privacy_audio::set_host_privacy_http))
        .route("/ws", get(ws_handler))
        .route("/", get(ws_handler))
        .with_state(state);

    // Watch local OS clipboard changes and push non-echo updates to local daemon-lite clipboard hub.
    {
        let watch_state = Arc::clone(&shutdown_state);
        tokio::spawn(async move {
            let mut last_cc = tokio::task::spawn_blocking(zterm_clipboard::change_count)
                .await
                .unwrap_or(0);
            let mut last_pushed_sig: Option<String> = None;
            let mut tick = tokio::time::interval(std::time::Duration::from_millis(1500));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                let ws = Arc::clone(&watch_state);
                let prev_cc = last_cc;
                let prev_pushed = last_pushed_sig.clone();
                let res = tokio::task::spawn_blocking(move || {
                    let cc = zterm_clipboard::change_count();
                    if cc == prev_cc {
                        return None;
                    }
                    if zterm_clipboard::is_transient_paste_active() {
                        return Some((cc, None));
                    }
                    let same_written_cc = *ws.last_written_clipboard_change_count.lock().unwrap() == Some(cc);
                    if same_written_cc {
                        return Some((cc, None));
                    }
                    let last_written_sig = ws.last_written_clipboard_sig.lock().unwrap().clone();
                    let (kind, sig, text, img) = if let Some(b64) = zterm_clipboard::read_png_base64() {
                        ("image", zterm_clipboard::image_signature(&b64), None, Some(b64))
                    } else if let Some(t) = zterm_clipboard::read_text() {
                        let s = zterm_clipboard::text_signature(&t);
                        ("text", s, Some(t), None)
                    } else {
                        return Some((cc, None));
                    };
                    if sig.is_empty()
                        || last_written_sig.as_deref() == Some(sig.as_str())
                        || prev_pushed.as_deref() == Some(sig.as_str())
                    {
                        return Some((cc, None));
                    }
                    Some((cc, Some((kind.to_string(), sig, text, img))))
                })
                .await
                .ok()
                .flatten();

                if let Some((cc, maybe_payload)) = res {
                    last_cc = cc;
                    if let Some((kind, sig, text, img)) = maybe_payload {
                        if post_clipboard_hub_item_local(&kind, &sig, text.as_deref(), img.as_deref()).await {
                            last_pushed_sig = Some(sig);
                        }
                    }
                }
            }
        });
    }

    // Monitor geometry and membership on the same tick while a stage is active.
    // Follow manual moves without arranging the desktop.
    {
        let monitor_state = Arc::clone(&shutdown_state);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(std::time::Duration::from_millis(500));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tick.tick().await;
                if monitor_state.active_streams.lock().await.is_empty() {
                    continue;
                }
                let ds = Arc::clone(&monitor_state.desktop_stage);
                let changed = tokio::task::spawn_blocking(move || {
                    let Ok(mut guard) = ds.lock() else {
                        return Vec::new();
                    };
                    if guard.staged_window_count() == 0 {
                        return Vec::new();
                    }
                    guard.poll_and_sync_bounds()
                })
                .await
                .unwrap_or_default();
                if !changed.is_empty() {
                    sync_stage_bounds_to_active_streams(&monitor_state, &changed).await;
                }
                // Discover same-app popups inside the selected surface.
                sync_new_same_app_popups_to_active_streams(&monitor_state).await;
            }
        });
    }

    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    tracing::info!(%addr, auth = %has_auth, "zterm-media-rs listening");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;

    // Release privacy screen curtain, local speaker mute, and CU control banner unconditionally on exit.
    shutdown_state.privacy_audio.force_release();
    shutdown_state.computer_use.force_hide_banner();
    // Release only windows explicitly borrowed from the Dock.
    let ds = Arc::clone(&shutdown_state.desktop_stage);
    let _ = tokio::task::spawn_blocking(move || {
        if let Ok(mut guard) = ds.lock() {
            guard.finish_stream_session();
        }
    })
    .await;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("zterm-media-rs received shutdown signal, releasing virtual stage");
}

async fn dagpipe_inspect() -> impl IntoResponse {
    match ontology::inspect_media_dagpipe() {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "ok": false, "error": err }))).into_response(),
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn query_tcc_permissions() -> (bool, bool) {
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }
    unsafe { (AXIsProcessTrusted(), CGPreflightScreenCaptureAccess()) }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn query_tcc_permissions() -> (bool, bool) {
    (true, true)
}

async fn health() -> impl IntoResponse {
    let (accessibility_trusted, screen_capture_trusted) = query_tcc_permissions();
    Json(json!({
        "ok": true,
        "engine": "rust-vt",
        "version": env!("CARGO_PKG_VERSION"),
        "accessibilityTrusted": accessibility_trusted,
        "screenCaptureTrusted": screen_capture_trusted,
    }))
}

async fn targets(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    const TARGETS_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(2);
    let cached_val: Arc<Value> = {
        let cached = state.targets_cache.lock().ok().and_then(|guard| {
            guard.as_ref().and_then(|(captured_at, val)| {
                (captured_at.elapsed() < TARGETS_CACHE_TTL).then(|| Arc::clone(val))
            })
        });
        if let Some(val) = cached {
            val
        } else {
            let raw = tokio::task::spawn_blocking(zterm_capture_vt::list_window_targets_json)
                .await
                .unwrap_or_else(|_| r#"{"windows":[]}"#.to_string());
            let decoded: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!({ "windows": [] }));
            let enriched = Arc::new(browser_launch::with_auto_launch_browser_target(with_virtual_display_target(decoded)));
            if let Ok(mut guard) = state.targets_cache.lock() {
                *guard = Some((std::time::Instant::now(), Arc::clone(&enriched)));
            }
            enriched
        }
    };
    let active_groups = collect_active_encoder_groups(
        &state,
        cached_val.get("windows").and_then(Value::as_array).map(Vec::as_slice),
    )
    .await;
    let mut out = serde_json::Map::with_capacity(
        cached_val.as_object().map_or(1, |m| m.len() + 1),
    );
    if let Some(obj) = cached_val.as_object() {
        for (k, v) in obj {
            if k == "activeGroups" {
                continue;
            }
            out.insert(k.clone(), v.clone());
        }
    }
    out.insert("activeGroups".to_string(), json!(active_groups));
    Json(Value::Object(out))
}

fn with_virtual_display_target(mut catalog: Value) -> Value {
    if let Some(windows) = catalog.get_mut("windows").and_then(Value::as_array_mut) {
        if virtual_display::is_available() {
            windows.retain(|target| target.get("appBundleId").and_then(Value::as_str) != Some("com.zterm.virtual-display"));
            windows.push(virtual_display::default_target());
        }
        for row in windows.iter_mut().filter(|row| row.is_object()) {
            row["workspaceTransactions"] = json!(cfg!(any(target_os = "macos", target_os = "windows")));
            if !crate::workspace_atlas::HOST_WORKSPACE_ATLAS_AVAILABLE { continue; }
            let eligible = workspace_atlas::catalog_grant(row, DesktopStageManager::is_enabled());
            row["geometryPolicy"] = json!(if eligible { "adapt" } else { "preserve" });
            row["workspaceAtlas"] = json!(eligible);
            row["workspaceAtlasSlots"] = json!(eligible);
        }
    }
    catalog
}

#[cfg(test)]
mod target_catalog_tests {
    use super::*;

    #[test]
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn transfer_catalog_only_offers_app_geometry() {
        let catalog = with_virtual_display_target(json!({"windows":[
            {"pid":7,"windowId":"12","appBundleId":"com.example.app"},
            {"pid":7,"windowId":"13","appBundleId":"com.googlecode.iterm2"},
            {"pid":0,"windowId":"display:17","appBundleId":"com.zterm.desktop"}
        ]}));
        assert_eq!(catalog["windows"][0]["geometryPolicy"], "adapt");
        assert_eq!(catalog["windows"][0]["workspaceAtlas"], true);
        assert_eq!(catalog["windows"][1]["geometryPolicy"], "adapt");
        assert_eq!(catalog["windows"][1]["workspaceAtlas"], true);
        assert!(catalog["windows"].as_array().unwrap().iter().all(|row| row["workspaceTransactions"] == true));
        for row in &catalog["windows"].as_array().unwrap()[2..] {
            assert_ne!(row["workspaceAtlas"], true);
            assert_eq!(row["geometryPolicy"], "preserve");
        }
    }

    #[test]
    fn target_catalog_preserves_physical_rows_and_publishes_one_virtual_template() {
        let catalog = json!({ "windows": [
            { "pid": 0, "windowId": "display:17", "appBundleId": "com.zterm.desktop" },
            { "pid": 0, "windowId": "display:virtual:999x999", "appBundleId": "com.zterm.virtual-display" }
        ]});
        let merged = with_virtual_display_target(catalog);
        let windows = merged["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0]["windowId"], "display:17");
        assert_eq!(windows[1]["windowId"], if virtual_display::is_available() {
            "display:virtual:600x800"
        } else {
            "display:virtual:999x999"
        });
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn close_native_window(pid: i32, window_id: u32) -> (&'static str, Option<&'static str>) {
    match tokio::task::spawn_blocking(move || zterm_input::close_app_window(pid, window_id)).await {
        Ok(Ok(Some(true))) => ("closed", None),
        Ok(Ok(Some(false))) => ("not_closed", None),
        Ok(Ok(None)) => ("unverified", Some("Native window observation is unavailable")),
        Ok(Err(error)) => ("failed", Some(error)),
        Err(_) => ("failed", Some("Native window close task did not complete")),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn close_native_window(_pid: i32, _window_id: u32) -> (&'static str, Option<&'static str>) {
    ("unsupported", Some("Exact app-window close is unavailable on this platform"))
}

pub(crate) fn lookup_catalog_window_title(
    catalog_windows: Option<&[Value]>,
    pid: i32,
    wid: u32,
    fallback: &str,
) -> String {
    let Some(rows) = catalog_windows else {
        return fallback.to_string();
    };
    let wid_str = wid.to_string();
    let Some(row) = rows.iter().find(|r| {
        r.get("pid").and_then(Value::as_i64) == Some(pid as i64)
            && r.get("windowId").and_then(Value::as_str) == Some(wid_str.as_str())
    }) else {
        return fallback.to_string();
    };
    let owner = row.get("ownerName").and_then(Value::as_str).map(str::trim).unwrap_or("");
    let title = row.get("title").and_then(Value::as_str).map(str::trim).unwrap_or("");
    if !owner.is_empty() && !title.is_empty() && title != owner {
        format!("{owner} · {title}")
    } else if !owner.is_empty() {
        owner.to_string()
    } else if !title.is_empty() {
        title.to_string()
    } else {
        fallback.to_string()
    }
}

pub(crate) async fn collect_live_active_encoder_groups(
    state: &Arc<AppState>,
    catalog_windows: Option<&[Value]>,
) -> Vec<Value> {
    let applied_snapshot = state.shared_encoder_applied.lock().await.clone();
    let guard = state.active_streams.lock().await;
    let mut grouped: HashMap<(i32, u32, u32), Vec<(&String, &encoder_pool::ActiveStreamOwner)>> = HashMap::new();
    for (stream_id, active) in guard.iter() {
        grouped
            .entry((
                active.encoder_key.target_pid,
                active.encoder_key.target_window_id,
                active.encoder_key.target_display_id,
            ))
            .or_default()
            .push((stream_id, active));
    }
    let mut out: Vec<(u8, String, Value)> = Vec::with_capacity(grouped.len());
    for ((enc_pid, enc_wid, enc_disp), mut entries) in grouped {
        entries.sort_by(|a, b| a.0.cmp(b.0));
        let Some((_, rep)) = entries.first().copied() else { continue };
        let is_display = enc_disp > 0
            || (enc_pid == 0 && enc_wid == 0)
            || enc_pid == encoder_pool::VIRTUAL_DISPLAY_ENCODER_PID;
        let is_group = !is_display
            && (rep.workspace_atlas.is_some()
                || rep.requested_windows.len() >= 2
                || enc_pid == workspace_atlas::ATLAS_PID);
        let kind = classify_encoder_group_kind(is_display, is_group);
        let group_id = format!("{kind}:{enc_pid}:{enc_wid}:{enc_disp}");
        let members: Vec<Value> = if kind == "app-group" {
            if let Some(ref atlas) = rep.workspace_atlas {
                atlas
                    .slots
                    .iter()
                    .map(|s| {
                        let title = lookup_catalog_window_title(catalog_windows, s.pid, s.window_id, &s.target_id);
                        json!({
                            "targetId": s.target_id,
                            "pid": s.pid,
                            "windowId": s.window_id.to_string(),
                            "title": title,
                        })
                    })
                    .collect()
            } else {
                rep.requested_windows
                    .iter()
                    .map(|(pid, wid, tid)| {
                        let title = lookup_catalog_window_title(catalog_windows, *pid, *wid, tid);
                        json!({
                            "targetId": tid,
                            "pid": *pid,
                            "windowId": wid.to_string(),
                            "title": title,
                        })
                    })
                    .collect()
            }
        } else if kind == "display" {
            let wid_str = if enc_disp > 0 {
                format!("display:{enc_disp}")
            } else {
                "0".to_string()
            };
            vec![json!({
                "targetId": rep.target_id,
                "pid": 0,
                "windowId": wid_str,
                "title": rep.target_title,
            })]
        } else {
            vec![json!({
                "targetId": rep.target_id,
                "pid": rep.focused_pid,
                "windowId": rep.focused_window_id.to_string(),
                "title": rep.target_title,
            })]
        };
        let title = if kind == "app-group" {
            format!("App 组合 ({} 个窗口)", members.len())
        } else {
            rep.target_title.clone()
        };
        let effective_demand = applied_snapshot
            .get(&rep.encoder_key)
            .copied()
            .unwrap_or(rep.demand);
        let stream_ids: Vec<&String> = entries.iter().map(|(id, _)| *id).collect();
        let rank = match kind {
            "display" => 0u8,
            "app-group" => 1u8,
            _ => 2u8,
        };
        out.push((
            rank,
            group_id.clone(),
            json!({
                "groupId": group_id,
                "kind": kind,
                "title": title,
                "subscriberCount": entries.len(),
                "streamIds": stream_ids,
                "width": rep.canvas_width,
                "height": rep.canvas_height,
                "fps": effective_demand.fps,
                "bitrateBps": effective_demand.bitrate_bps,
                "members": members,
            }),
        ));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    out.into_iter().map(|(_, _, v)| v).collect()
}

pub(crate) async fn collect_active_encoder_groups(
    state: &Arc<AppState>,
    catalog_windows: Option<&[Value]>,
) -> Vec<Value> {
    let mut groups = collect_live_active_encoder_groups(state, catalog_windows).await;
    let has_live_app_group = groups
        .iter()
        .any(|g| g.get("kind").and_then(Value::as_str) == Some("app-group"));
    if !has_live_app_group {
        if let (Some(rows), Some(path)) = (catalog_windows, workspace_atlas::shared_group_store_path()) {
            if let Some(saved) = workspace_atlas::load_persisted_shared_group(&path) {
                if let Some(saved_group) =
                    workspace_atlas::resolve_persisted_shared_group_against_catalog(&saved, rows)
                {
                    groups.push(saved_group);
                }
            }
        }
    }
    groups
}

async fn set_network_priority(
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if let Some(expected) = state.ipc_token.as_deref() {
        let provided = headers
            .get("x-zterm-ipc-token")
            .and_then(|v| v.to_str().ok());
        if provided != Some(expected) {
            return (StatusCode::UNAUTHORIZED, Json(json!({ "ok": false, "error": "unauthorized" })));
        }
    }
    let primary_raw = body
        .get("primaryNetwork")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let Some(primary_net) = encoder_pool::EncoderNetworkClass::from_wire(primary_raw) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "error": "primaryNetwork must be lan or wan" })),
        );
    };
    let updated_at_ms = body
        .get("updatedAtMs")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let active = encoder_pool::apply_global_network_priority(&state, primary_net, updated_at_ms, None).await;
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "primaryNetwork": active.primary_network.as_str(),
            "updatedAtMs": active.updated_at_ms,
        })),
    )
}

async fn status(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let max_uplink_mbps = encoder_pool::host_max_uplink_mbps();
    let applied_snapshot: HashMap<encoder_pool::EncoderKey, EncodingDemand> = {
        state.shared_encoder_applied.lock().await.clone()
    };
    let applied_encoding_by_key: HashMap<encoder_pool::EncoderKey, (u32, u32, u32)> = {
        state
            .shared_encoders
            .lock()
            .await
            .iter()
            .map(|(k, cap)| (*k, cap.applied_encoding()))
            .collect()
    };
    let active_encoders = applied_encoding_by_key.len();
    let total_outbound_bps: u64 = applied_snapshot
        .iter()
        .map(|(k, d)| applied_encoding_by_key.get(k).map(|(b, _, _)| *b).unwrap_or(d.bitrate_bps) as u64)
        .sum();
    let total_outbound_mbps = ((total_outbound_bps as f64) / 1_000_000.0 * 10.0).round() / 10.0;
    let active_streams: Vec<Value> = {
        let guard = state.active_streams.lock().await;
        guard
            .iter()
            .map(|(stream_id, active)| {
                let effective_bps = applied_snapshot
                    .get(&active.encoder_key)
                    .map(|d| d.bitrate_bps)
                    .unwrap_or(active.demand.bitrate_bps);
                let (applied_bps, applied_fps, applied_scale) = applied_encoding_by_key
                    .get(&active.encoder_key)
                    .copied()
                    .unwrap_or((effective_bps, active.demand.fps, 100));
                json!({
                    "streamId": stream_id,
                    "targetId": active.target_id,
                    "targetTitle": active.target_title,
                    "targetPid": active.encoder_key.target_pid,
                    "targetWindowId": active.encoder_key.target_window_id,
                    "tier": encoder_pool::classify_encoding_tier(active.demand.bitrate_bps, active.relay_only).as_str(),
                    "networkTier": match active.network_tier {
                        encoder_pool::SubscriberNetworkTier::LanDirect => "lan",
                        encoder_pool::SubscriberNetworkTier::WanDirect => "wan",
                        encoder_pool::SubscriberNetworkTier::Relay => "relay",
                    },
                    "relayOnly": active.relay_only,
                    "bitrateBps": effective_bps,
                    "appliedBitrateBps": applied_bps,
                    "fps": active.demand.fps,
                    "appliedFps": applied_fps,
                    "appliedScalePct": applied_scale,
                    "width": active.canvas_width,
                    "height": active.canvas_height,
                })
            })
            .collect()
    };
    let desktop_stage_json = state
        .desktop_stage
        .lock()
        .ok()
        .map(|g| g.snapshot_json());
    let cached_catalog = state
        .targets_cache
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|(_, val)| Arc::clone(val)));
    let active_groups = collect_active_encoder_groups(
        &state,
        cached_catalog
            .as_ref()
            .and_then(|v| v.get("windows"))
            .and_then(Value::as_array)
            .map(Vec::as_slice),
    )
    .await;
    let stream_control = host_stream_control::snapshot_host_stream_control(&state, &active_groups).await;
    let snapshot = json!({
        "ok": true,
        "activeEncoders": active_encoders,
        "activeStreamsCount": active_streams.len(),
        "totalOutboundMbps": total_outbound_mbps,
        "maxUplinkMbps": max_uplink_mbps,
        "activeStreams": active_streams,
        "activeGroups": active_groups,
        "desktopStage": desktop_stage_json,
        "streamControl": stream_control,
        "hostPrivacy": host_privacy_audio::snapshot_json(state.privacy_audio.snapshot()),
        "computerUse": state.computer_use.status_json(&state).await,
        "networkPolicy": zterm_network::build_status_json(),
    });
    #[cfg(windows)]
    let snapshot = {
        let mut snapshot = snapshot;
        snapshot["interactiveDisplayAvailable"] =
            json!(zterm_capture_vt::capture_display_bounds(1).is_some());
        snapshot["virtualGamepadAvailable"] =
            json!(zterm_input::is_virtual_gamepad_available());
        snapshot
    };
    Json(snapshot)
}

const MEDIA_IPC_WS_MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    let has_cross_origin = headers
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| !v.trim().is_empty());
    let token_valid = match state.ipc_token.as_deref() {
        Some(expected) => {
            let provided = query
                .get("token")
                .map(String::as_str)
                .or_else(|| headers.get("x-zterm-ipc-token").and_then(|v| v.to_str().ok()));
            provided == Some(expected)
        }
        None => true,
    };
    match ontology::authorize_ws_upgrade(has_cross_origin, token_valid) {
        Ok(()) => {}
        Err(ontology::WsAuthError::ForbiddenOrigin) => {
            tracing::warn!("rejecting cross-origin zterm-media-rs websocket connection");
            return StatusCode::FORBIDDEN.into_response();
        }
        Err(ontology::WsAuthError::UnauthorizedToken) => {
            tracing::warn!("rejecting unauthorized zterm-media-rs websocket connection");
            return StatusCode::UNAUTHORIZED.into_response();
        }
    }
    ws.max_frame_size(MEDIA_IPC_WS_MAX_FRAME_BYTES)
        .max_message_size(MEDIA_IPC_WS_MAX_FRAME_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(socket: WebSocket, state: Arc<AppState>) {
    let conn_id = state.next_conn_id.fetch_add(1, Ordering::Relaxed);
    tracing::info!(conn_id, "ws client connected");
    let conn_owner_key = format!("ws-{conn_id}");
    let mut held_ptt_key: Option<(String, String)> = None;
    let (mut ws_sink, mut ws_stream) = socket.split();
    let (out_tx_raw, mut out_rx) = mpsc::unbounded_channel::<OutboundMessage>();
    let out_tx = OutboundWsTx::new(out_tx_raw);

    let writer = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            let text = match msg {
                OutboundMessage::Json(val) => match serde_json::to_string(&val) {
                    Ok(s) => s,
                    Err(_) => continue,
                },
                OutboundMessage::PreSerialized(raw) => raw.as_ref().to_string(),
            };
            if ws_sink.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    while let Some(frame) = ws_stream.next().await {
        let msg = match frame {
            Ok(msg) => msg,
            Err(err) => {
                tracing::warn!(conn_id, error = %err, "ws client read error; closing socket");
                break;
            }
        };
        let Message::Text(text) = msg else {
            continue;
        };
        let Ok(envelope) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let Some(msg_type) = envelope.get("type").and_then(|v| v.as_str()) else {
            continue;
        };
        let payload = envelope.get("payload").cloned().unwrap_or(Value::Null);

        match msg_type {
            "remote-window-stream-start-v2-request" => {
                let adapt_geometry = payload["target"]["geometryPolicy"] == "adapt";
                let attempt = payload.get("workspaceAttemptId").cloned();
                let atlas = match (&payload["workspaceAtlas"], &payload["workspaceAtlasSlots"]) {
                    (Value::Null | Value::Bool(false), Value::Null) => Ok(None),
                    (Value::Bool(true), slots) => serde_json::from_value::<Vec<u8>>(slots.clone())
                        .map(Some).map_err(|_| "组合串流缺少有效的固定格号。"),
                    _ => Err("组合串流标记和格号不匹配。"),
                };
                let primary_target_ids: Vec<String> = payload
                    .get("primaryTargetIds")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let policy_override = payload
                    .get("atlasPolicyOverride")
                    .and_then(Value::as_str)
                    .and_then(workspace_atlas::AtlasPolicyOverride::from_wire)
                    .unwrap_or(workspace_atlas::AtlasPolicyOverride::Auto);
                let atlas_opts = workspace_atlas::AtlasStartOptions {
                    primary_target_ids: workspace_atlas::dedupe_target_ids(&primary_target_ids),
                    policy_override,
                };
                match serde_json::from_value::<RemoteWindowStreamStartRequestV2Payload>(payload) {
                    Ok(req) => handle_start_v2(conn_id, req, adapt_geometry, atlas, atlas_opts, attempt, &state, &out_tx).await,
                    Err(err) => {
                        tracing::error!(%err, "failed to deserialize start-v2 payload");
                    }
                }
            }
            "remote-window-stream-answer-v2" => {
                match serde_json::from_value::<RemoteWindowStreamAnswerV2Payload>(payload) {
                    Ok(ans) => {
                        tracing::info!(stream_id = %ans.stream_id, "received answer-v2");
                        let mut guard = state.active_streams.lock().await;
                        if let Some(active) = guard.get(&ans.stream_id).filter(|s| s.owner_conn_id == conn_id) {
                            if let Err(err) = active.webrtc.set_answer(&ans.answer.sdp).await {
                                tracing::warn!(%err, "set_answer failed");
                                let pending_candidate = active.workspace_attempt.as_ref().is_some_and(|a| a.pending());
                                let removed = guard.remove(&ans.stream_id);
                                drop(guard);
                                if let Some(owner) = removed {
                                    release_stream_owner(owner, &state).await;
                                }
                                let (code, message) = if pending_candidate {
                                    ("workspace_answer_failed", "候选串流协商失败，布局未提交。")
                                } else {
                                    ("remote_window_answer_failed", "串流协商失败，已释放失效会话，请重试。")
                                };
                                let _ = out_tx.send(json!({"type":"remote-window-error","payload":{
                                    "streamId":ans.stream_id,"code":code,"message":message
                                }}));
                            } else {
                                tracing::info!(stream_id = %ans.stream_id, "set_answer ok");
                            }
                        }
                    }
                    Err(err) => tracing::error!(%err, "failed to deserialize answer-v2 payload"),
                }
            }
            "remote-window-stream-ice-candidate" => {
                if let Ok(cand) = serde_json::from_value::<RemoteWindowStreamIceCandidatePayload>(payload) {
                    let guard = state.active_streams.lock().await;
                    if let Some(active) = guard.get(&cand.stream_id).filter(|s| s.owner_conn_id == conn_id) {
                        let _ = active.webrtc.add_ice_candidate(cand.candidate).await;
                    }
                }
            }
            "remote-window-stream-heartbeat" => {
                let sid = payload
                    .get("streamId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let now_ms = encoder_pool::current_epoch_ms();
                if !sid.is_empty() {
                    let guard = state.active_streams.lock().await;
                    if let Some(active) = guard.get(&sid).filter(|s| s.owner_conn_id == conn_id) {
                        active.last_heartbeat_at_ms.store(now_ms, Ordering::Relaxed);
                        let _ = out_tx.send(json!({
                            "type": "remote-window-stream-heartbeat-ack",
                            "payload": {
                                "streamId": sid,
                                "ts": now_ms,
                            }
                        }));
                    }
                }
            }
            "remote-window-encoder-priority-request" => {
                let sid = payload
                    .get("streamId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let primary_raw = payload
                    .get("primaryNetwork")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let updated_at_ms = payload
                    .get("updatedAtMs")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                if let Some(primary_net) = encoder_pool::EncoderNetworkClass::from_wire(primary_raw) {
                    if !sid.is_empty() {
                        let guard = state.active_streams.lock().await;
                        if let Some(active) = guard.get(&sid).filter(|s| s.owner_conn_id == conn_id) {
                            active.last_heartbeat_at_ms.store(encoder_pool::current_epoch_ms(), Ordering::Relaxed);
                        }
                    }
                    let _ = encoder_pool::apply_encoder_network_priority_for_stream(
                        &state,
                        &sid,
                        primary_net,
                        updated_at_ms,
                        (&out_tx, &sid),
                    )
                    .await;
                } else {
                    let _ = out_tx.send(json!({
                        "type": "remote-window-encoder-priority-result",
                        "payload": {
                            "streamId": sid,
                            "ok": false,
                            "primaryNetwork": primary_raw,
                            "reason": "invalid primaryNetwork",
                        }
                    }));
                }
            }
            "remote-window-stream-quality-request" => {
                if payload.get("workspaceAction").is_some() {
                    let ack = workspace_attempt::resolve(&state, conn_id, &payload).await;
                    let ack_payload = &ack["payload"];
                    tracing::info!(
                        conn_id,
                        stream_id = %ack_payload["streamId"].as_str().unwrap_or(""),
                        workspace_action = %ack_payload["workspaceAction"].as_str().unwrap_or(""),
                        accepted = ack_payload["accepted"].as_bool().unwrap_or(false),
                        reason = %ack_payload["reason"].as_str().unwrap_or(""),
                        "resolved workspace attempt action"
                    );
                    let _ = out_tx.send(ack);
                    continue;
                }
                if let Ok(q) = serde_json::from_value::<RemoteWindowStreamQualityRequestPayload>(payload.clone()) {
                                        let paused = q.video_profile.video_paused.unwrap_or(false);
                    let game_mode = q.video_profile.game_mode.unwrap_or(false);
                    let is_smooth = q.video_profile.preference.eq_ignore_ascii_case("smooth");
                    let high_fps_or_game = game_mode || q.video_profile.max_frame_rate_fps > 60;
                    let resumed_stream;
                    let mut keyframe_op = QualityKeyframeOp::KeepGop;
                    let mut live_resize_info: Option<(encoder_pool::EncoderKey, u32, u32)> = None;
                    let encoder_key = {
                        let mut guard = state.active_streams.lock().await;
                        if let Some(active) = guard.get_mut(&q.stream_id).filter(|s| s.owner_conn_id == conn_id) {
                            let prev_bitrate_bps = active.demand.bitrate_bps;
                            let prev_fps = active.demand.fps;
                            let fps = q.video_profile.max_frame_rate_fps.clamp(1, 144);
                            let max_bps = stream_start::resolve_stream_max_bitrate_cap(
                                active.relay_only,
                                is_smooth,
                                high_fps_or_game,
                            );
                            let (req_w, req_h) = stream_start::fit_capture_resolution_for_host(
                                q.video_profile.max_capture_width,
                                q.video_profile.max_capture_height,
                                active.display_bounds,
                                is_smooth,
                                active.relay_only,
                                active.encoder_key.target_display_id != 0 || active.focused_window_id == 0,
                            );
                            let req_dims_valid = q.video_profile.max_capture_width >= 320
                                && q.video_profile.max_capture_height >= 240;
                            let is_atlas = active.workspace_atlas.is_some()
                                || active.encoder_key.target_pid < 0;
                            let dims_differ = req_w != active.canvas_width || req_h != active.canvas_height;
                            if req_dims_valid && !is_atlas && dims_differ {
                                live_resize_info = Some((active.encoder_key, req_w, req_h));
                            }
                            let demand = EncodingDemand {
                                bitrate_bps: q
                                    .video_profile
                                    .max_bitrate_bps
                                    .clamp(encoder_pool::MIN_ENCODER_BITRATE_BPS, max_bps),
                                fps,
                                gop: q.video_profile.keyframe_interval_sec.unwrap_or(20).clamp(1, 30),
                                shows_cursor: matches!(
                                    q.video_profile.cursor_mode.as_deref(),
                                    Some("both") | Some("remote-only")
                                ),
                                game_mode,
                            };
                            let prev_paused = active.video_paused;
                            let user_initiated = q.video_profile.user_initiated.unwrap_or(false);
                            active.demand = demand;
                            active.remote_audio_game_mode.store(game_mode, Ordering::Relaxed);
                            active.video_paused = paused;
                            active.last_heartbeat_at_ms.store(encoder_pool::current_epoch_ms(), Ordering::Relaxed);
                            active.quality_lane = encoder_pool::classify_encoder_quality_lane(
                                active.relay_only,
                                is_smooth,
                                demand.bitrate_bps,
                            );
                            resumed_stream = active.webrtc.set_video_paused(paused);
                            if resumed_stream || (prev_paused && !paused) {
                                active.last_active_ms = encoder_pool::current_epoch_ms();
                            }
                            keyframe_op = resolve_quality_keyframe_op(
                                resumed_stream,
                                prev_bitrate_bps,
                                prev_fps,
                                demand.bitrate_bps,
                                demand.fps,
                                paused,
                            );
                            Some((active.encoder_key, user_initiated))
                        } else {
                            None
                        }
                    };
                    let (encoder_key, user_initiated_quality) = match encoder_key {
                        Some((k, ui)) => (Some(k), ui),
                        None => (None, false),
                    };
                    if user_initiated_quality {
                        if let Some(key) = encoder_key {
                            let mut prio = state.encoder_priority.lock().await;
                            let entry = prio.entry(key).or_default();
                            entry.user_quality_leader_stream_id = Some(q.stream_id.clone());
                            entry.user_quality_leader_seq = entry.user_quality_leader_seq.wrapping_add(1);
                        }
                    }
                    if let Some((key, req_w, req_h)) = live_resize_info {
                        let cap_opt = state.shared_encoders.lock().await.get(&key).cloned();
                        let exclusive = cap_opt.as_ref().is_some_and(|c| c.subscriber_count() <= 1);
                        let resize_op = resolve_quality_resize_op(exclusive, false, true, true);
                        if resize_op == QualityResizeOp::LiveResize {
                            if let Some(cap) = cap_opt {
                                if cap.update_capture_dimensions(req_w, req_h) {
                                    let (new_w, new_h) = cap.dimensions();
                                    let mut guard = state.active_streams.lock().await;
                                    if let Some(active) = guard.get_mut(&q.stream_id).filter(|s| s.owner_conn_id == conn_id) {
                                        active.canvas_width = new_w;
                                        active.canvas_height = new_h;
                                    }
                                    tracing::info!(
                                        stream_id = %q.stream_id,
                                        width = new_w,
                                        height = new_h,
                                        "live-resized capture dimensions on remote-window-stream-quality-request"
                                    );
                                }
                            }
                        }
                    }
                    if let Some(key) = encoder_key {
                        reconcile_shared_encoder(key, &state).await;
                        if keyframe_op == QualityKeyframeOp::ForceKeyframe {
                            if let Some(cap) = state.shared_encoders.lock().await.get(&key).cloned() {
                                cap.force_keyframe();
                            }
                        }
                    }
                    let ack = serde_json::json!({
                        "type": "remote-window-stream-quality-result",
                        "payload": {
                            "accepted": encoder_key.is_some(),
                            "status": if encoder_key.is_some() { "applied" } else { "rejected" },
                            "requestId": q.request_id,
                            "streamId": q.stream_id,
                            "streamGroupId": payload.get("streamGroupId").and_then(|v| v.as_str()).unwrap_or(&q.stream_id),
                            "mediaPlan": payload.get("mediaPlan").cloned().unwrap_or_else(|| serde_json::json!(q.media_plan.as_deref().unwrap_or("single-focus"))),
                            "mediaPlanVersion": payload.get("mediaPlanVersion").and_then(|v| v.as_u64()).unwrap_or(2),
                            "revision": payload.get("revision").and_then(|v| v.as_u64()).unwrap_or(0),
                            "targetId": q.target_id.as_deref().unwrap_or(""),
                            "requestedVideoProfile": payload.get("videoProfile").cloned().unwrap_or_else(|| serde_json::json!({})),
                            "appliedVideoProfile": payload.get("videoProfile").cloned().unwrap_or_else(|| serde_json::json!({})),
                        }
                    });
                    let _ = out_tx.send(ack);
                }
            }
            "remote-window-stream-switch-target" | "remote-window-stream-update-focus" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let stream_id = payload
                    .get("streamId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let target_id = payload
                    .get("targetId")
                    .and_then(|v| v.as_str())
                    .or_else(|| {
                        payload
                            .get("target")
                            .and_then(|t| t.get("streamTargetId"))
                            .and_then(|v| v.as_str())
                    })
                    .unwrap_or("")
                    .to_string();
                let target_pid = payload
                    .get("targetPid")
                    .and_then(|v| v.as_i64())
                    .or_else(|| {
                        payload
                            .get("target")
                            .and_then(|t| t.get("videoTarget"))
                            .and_then(|vt| vt.get("pid"))
                            .and_then(|v| v.as_i64())
                    })
                    .unwrap_or(0) as i32;
                let target_window_id = payload
                    .get("targetWindowId")
                    .and_then(|v| {
                        v.as_u64()
                            .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                    })
                    .or_else(|| {
                        payload
                            .get("target")
                            .and_then(|t| t.get("videoTarget"))
                            .and_then(|vt| vt.get("windowId"))
                            .and_then(|v| {
                                v.as_u64()
                                    .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                            })
                    })
                    .unwrap_or(0) as u32;
                let is_display_target = payload
                    .pointer("/target/videoTarget/windowId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id.starts_with("display:"));
                let logical_w = payload.get("logicalWidth").and_then(|v| v.as_f64());
                let logical_h = payload.get("logicalHeight").and_then(|v| v.as_f64());
                let req_primary_target_ids: Vec<String> = payload
                    .get("primaryTargetIds")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let req_atlas_policy_override = payload
                    .get("atlasPolicyOverride")
                    .and_then(Value::as_str)
                    .and_then(workspace_atlas::AtlasPolicyOverride::from_wire);

                let _transition = state.stage_transition.lock().await;
                let mut switched = false;
                let mut reason = "stream_not_found";
                let stream_snapshot = {
                    let guard = state.active_streams.lock().await;
                    guard
                        .get(&stream_id)
                        .map(|a| {
                            let requested_matches = a.requested_windows.iter().any(|(p, w, id)| {
                                *p == target_pid
                                    && *w == target_window_id
                                    && (a.workspace_atlas.is_none() || id == &target_id)
                            });
                            let staged_matches = a
                                .staged_slots
                                .iter()
                                .any(|s| s.pid == target_pid && s.window_id == target_window_id);
                            let direct_encoder_matches = target_pid > 0
                                && target_window_id > 0
                                && a.workspace_atlas.is_none()
                                && a.staged_slots.is_empty()
                                && a.encoder_key.target_pid == target_pid
                                && a.encoder_key.target_window_id == target_window_id
                                && a.encoder_key.target_display_id == 0;
                            let already_in_capture = decide_target_already_in_capture(
                                requested_matches,
                                staged_matches,
                                direct_encoder_matches,
                            );
                            (a.encoder_key, workspace_access::Session::active(conn_id, a), already_in_capture)
                        })
                };

                if let Some((old_key, session, already_in_capture)) = stream_snapshot {
                    use workspace_access::{Action, Resource};
                    if msg_type == "remote-window-stream-update-focus"
                        && target_pid == 0
                        && (old_key.target_display_id != 0
                            || old_key.target_pid == 0
                            || old_key.target_pid == encoder_pool::VIRTUAL_DISPLAY_ENCODER_PID
                            || is_display_target)
                    {
                        if let Err(denied) = session.check(Action::Focus, Resource::Display) {
                            reason = denied;
                        } else {
                            let now_ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            {
                                let mut guard = state.active_streams.lock().await;
                                for (sid, active) in guard.iter_mut() {
                                    if active.owner_conn_id == conn_id {
                                        let is_target = sid == &stream_id;
                                        active.is_focused = is_target;
                                        if is_target {
                                            active.last_active_ms = now_ms;
                                        }
                                    }
                                }
                            }
                            input_dispatch::clear_last_focus_cache();
                            reconcile_shared_encoder(old_key, &state).await;
                            switched = true;
                            reason = "ok_display_focus";
                        }
                    } else {
                    let window = Resource::Window(target_pid, target_window_id);
                    let permission = session.check(Action::Focus, window).and_then(|()| {
                        if already_in_capture && msg_type == "remote-window-stream-update-focus" {
                            return Ok(());
                        }
                        session.check(Action::CaptureWindow, window)?;
                        session.check(Action::Place, window)
                    });
                    if let Err(denied) = permission {
                        reason = denied;
                    } else if state.desktop_stage.lock().map_or(true, |stage| stage.has_pending_workspace()) {
                        reason = "workspace_placement_pending";
                    } else if !zterm_capture_vt::APP_WINDOW_CAPTURE_AVAILABLE && target_window_id > 0 {
                        reason = "app_window_capture_unavailable";
                    } else if old_key.target_display_id != 0 || is_display_target {
                        reason = "display_switch_requires_start_v2";
                    } else if already_in_capture && msg_type == "remote-window-stream-update-focus" && target_pid > 0 && target_window_id > 0 {
                        // Switching to an app in App mode is explicit user intent: focus the exact
                        // host window and its primary editable input box via AX so quick phrases can
                        // be injected without tapping the field (and raising the phone IME first).
                        let (focus_ok, native_focus_confirmed) = if crate::ontology::decide_host_os_focus(
                            crate::ontology::HostOsFocusTrigger::StreamViewFocusUpdate,
                        ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
                        {
                            let focus_res = workspace_attempt::focus_window_and_input_box(target_pid, target_window_id).await;
                            if let Ok(input_focused) = focus_res {
                                if !input_focused {
                                    tracing::debug!(
                                        stream_id = %stream_id,
                                        pid = target_pid,
                                        wid = target_window_id,
                                        "app switch focused host window but found no editable input box"
                                    );
                                }
                                (true, true)
                            } else {
                                let still_exists = tokio::task::spawn_blocking(move || {
                                    zterm_input::ensure_window_capturable(target_pid, target_window_id).is_some()
                                        || zterm_input::is_window_alive(target_window_id)
                                })
                                .await
                                .unwrap_or(false);
                                if still_exists {
                                    tracing::warn!(
                                        stream_id = %stream_id,
                                        pid = target_pid,
                                        wid = target_window_id,
                                        "native focus readback lagged on live staged window; reconciling focus internally"
                                    );
                                    (true, false)
                                } else {
                                    reason = "window_closed";
                                    (false, false)
                                }
                            }
                        } else {
                            let still_exists = tokio::task::spawn_blocking(move || {
                                zterm_input::ensure_window_capturable(target_pid, target_window_id).is_some()
                                    || zterm_input::is_window_alive(target_window_id)
                            })
                            .await
                            .unwrap_or(false);
                            if !still_exists {
                                reason = "window_closed";
                            }
                            (still_exists, true)
                        };
                        if focus_ok {
                            let now_ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            let mut guard = state.active_streams.lock().await;
                            for (sid, active) in guard.iter_mut() {
                                if active.owner_conn_id == conn_id {
                                    active.is_focused = sid == &stream_id;
                                }
                            }
                            if let Some(active) = guard.get_mut(&stream_id) {
                                active.focused_pid = target_pid;
                                active.focused_window_id = target_window_id;
                                active.is_focused = true;
                                active.last_active_ms = now_ms;
                                if !target_id.is_empty() {
                                    active.target_id = target_id.clone();
                                }
                                let sub_primary_keys = workspace_atlas::resolve_primary_keys_from_target_ids(
                                    &active.requested_windows,
                                    &req_primary_target_ids,
                                    (target_pid, target_window_id),
                                );
                                workspace_atlas::update_subscriber_atlas_focus_and_override(
                                    &stream_id,
                                    active.epoch,
                                    workspace_atlas::dedupe_target_ids(&req_primary_target_ids),
                                    sub_primary_keys,
                                    req_atlas_policy_override,
                                );
                            }
                            drop(guard);
                            reconcile_shared_encoder(old_key, &state).await;
                            // The client already has every workspace tile in the same frame.
                            // For multi-primary Workspace Atlas (`K大+M小`, K in 1..=3), promote
                            // the union of active unpaused subscribers' primary panes to full
                            // native resolution (and demote remaining panes to 1/4 scale).
                            if old_key.target_pid == workspace_atlas::ATLAS_PID {
                                let sub_tuples = stream_start::collect_atlas_subscriber_tuples(&state, old_key).await;
                                let candidate_promotion = {
                                    let metas = state.atlas_metas.lock().await;
                                    metas.get(&old_key).and_then(|meta| {
                                        let agg = workspace_atlas::aggregate_atlas_subscribers(&sub_tuples, &meta.members);
                                        let desired_mode = workspace_atlas::resolve_atlas_packing_mode_for_policy(
                                            agg.effective_override,
                                            agg.effective_route_class,
                                            agg.union_primaries.len(),
                                        );
                                        let mode_matches = meta.mode == desired_mode
                                            && desired_mode == workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter;
                                        let primaries_changed = !agg.union_primaries.is_empty()
                                            && meta.primaries != agg.union_primaries;
                                        (mode_matches && primaries_changed).then_some(()).and_then(|_| {
                                            workspace_atlas::compute_multi_primary_secondary_tiles(
                                                &meta.members,
                                                &agg.union_primaries,
                                                meta.cols,
                                                meta.rows,
                                                meta.secondary_fps_divisor,
                                            )
                                            .map(|atlas| {
                                                (
                                                    atlas,
                                                    agg.union_primaries,
                                                    agg.union_primary_target_ids,
                                                    agg.effective_override,
                                                )
                                            })
                                        })
                                    })
                                };
                                if let Some((atlas, union_primaries, primary_target_ids, effective_override)) = candidate_promotion {
                                    let cap_opt = state.shared_encoders.lock().await.get(&old_key).cloned();
                                    let cap_dims = cap_opt.as_ref().map(|c| c.dimensions());
                                    let action = workspace_atlas::decide_atlas_focus_promotion_action(
                                        true,
                                        true,
                                        cap_dims == Some(atlas.canvas),
                                    );
                                    if action == workspace_atlas::AtlasFocusPromotionAction::UpdateTilesInPlace {
                                        let updated_ok = cap_opt.is_some_and(|cap| cap.update_atlas_tiles(&atlas.tiles));
                                        if updated_ok {
                                            {
                                                let mut metas = state.atlas_metas.lock().await;
                                                if let Some(meta) = metas.get_mut(&old_key) {
                                                    meta.primaries = union_primaries;
                                                    meta.primary = meta.primaries.first().copied().unwrap_or(meta.primary);
                                                    meta.policy_override = effective_override;
                                                }
                                            }
                                            reconcile_shared_encoder(old_key, &state).await;
                                            let subs: Vec<(String, encoder_pool::OutboundWsTx)> = {
                                                let mut guard = state.active_streams.lock().await;
                                                let mut out = Vec::new();
                                                for (sid, active) in guard.iter_mut() {
                                                    if active.encoder_key == old_key {
                                                        active.workspace_atlas = Some(atlas.layout.clone());
                                                        active.canvas_width = atlas.canvas.0;
                                                        active.canvas_height = atlas.canvas.1;
                                                        out.push((sid.clone(), active.out_tx.clone()));
                                                    }
                                                }
                                                out
                                            };
                                            let rev = state.atlas_layout_rev.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                                            for (sid, tx) in subs {
                                                let _ = tx.send(json!({
                                                    "type": "remote-window-atlas-layout",
                                                    "payload": {
                                                        "streamId": sid,
                                                        "layoutRev": rev,
                                                        "packingMode": atlas.meta.mode.as_wire(),
                                                        "atlasPolicyOverride": effective_override.as_wire(),
                                                        "primaryTargetIds": primary_target_ids,
                                                        "secondaryFpsDivisor": atlas.meta.secondary_fps_divisor,
                                                        "atlasBounds": { "x": 0, "y": 0, "w": atlas.canvas.0, "h": atlas.canvas.1 },
                                                        "tiledLayout": atlas.layout,
                                                    }
                                                }));
                                            }
                                            tracing::info!(
                                                ?old_key,
                                                primary_count = primary_target_ids.len(),
                                                canvas_w = atlas.canvas.0,
                                                canvas_h = atlas.canvas.1,
                                                "promoted focused atlas primary pane set to native full resolution"
                                            );
                                        }
                                    } else if action == workspace_atlas::AtlasFocusPromotionAction::RebuildCaptureInReconcile {
                                        tracing::info!(
                                            ?old_key,
                                            ?cap_dims,
                                            target_canvas = ?atlas.canvas,
                                            primary_count = primary_target_ids.len(),
                                            "deferring atlas primary promotion to reconcile due to canvas size change"
                                        );
                                    }
                                }
                                // Never block the focus reply on a full SCStream packing-mode restart.
                                let bg_state = Arc::clone(&state);
                                tokio::spawn(async move {
                                    stream_start::reconcile_atlas_packing_mode(old_key, &bg_state, None).await;
                                });
                            } else if let Some(cap) = state.shared_encoders.lock().await.get(&old_key).cloned() {
                                cap.refresh_capture_region();
                                cap.force_keyframe();
                            }
                            switched = true;
                            reason = if native_focus_confirmed {
                                "ok_roi_focus"
                            } else {
                                "ok_roi_focus_deferred"
                            };
                        }
                    } else if matches!(old_key.target_pid, workspace_atlas::ATLAS_PID | workspace_attempt::WINDOW_PID) {
                        reason = "workspace_membership_requires_start_v2";
                    } else if decide_desktop_stage_switch_eligible(
                        DesktopStageManager::is_enabled(),
                        cfg!(target_os = "windows"),
                        target_pid > 0 && target_window_id > 0,
                    ) {
                        // Fast Main-Desktop 2-Row Tiled Stage switch (works from Desktop OR another App):
                        // update SCStreamConfiguration.sourceRect to the target app's
                        // tiled slot coordinates + focus it (~10-20ms, zero SCShareableContent
                        // scan, zero updateContentFilter rebuild).
                        let t0 = std::time::Instant::now();
                        let ds = Arc::clone(&state.desktop_stage);
                        let new_key = encoder_pool::EncoderKey {
                            target_pid: encoder_pool::STAGE_ATLAS_PID,
                            target_window_id: target_pid as u32,
                            target_display_id: 0,
                            codec_id: old_key.codec_id,
                        };
                        let available = {
                            let pool = state.shared_encoders.lock().await;
                            pool.get(&old_key).is_some_and(|c| c.subscriber_count() <= 1)
                                && (old_key == new_key || !pool.get(&new_key).is_some_and(|c| c.subscriber_count() > 0))
                        };
                        let protected = state.active_streams.lock().await.iter()
                            .filter(|(sid,_)| *sid != &stream_id)
                            .flat_map(|(_,s)| s.stage_keys())
                            .collect();
                        let switch_state = Arc::clone(&state);
                        let next_slot = tokio::task::spawn_blocking(move || {
                            if !available { return None; }
                            let mut guard = ds.lock().ok()?;
                            guard.ensure_stage()?;
                            switch_state.stage_release_gen.fetch_add(1, Ordering::SeqCst);
                            #[cfg(target_os="macos")]
                            let visible = virtual_stage::visible_windows().ok()?;
                            #[cfg(not(target_os="macos"))]
                            let visible = Vec::new();
                            let target = [(target_pid, target_window_id, String::new())];
                            guard.select_on_desktop(&target, &target, &[], &visible, protected)?.slots.first().map(|s| s.slot)
                        })
                        .await
                        .ok()
                        .flatten();
                        if let Some(slot) = next_slot {
                            let mut evicted_captures = Vec::new();
                            let cap_opt = {
                                let mut encoders = state.shared_encoders.lock().await;
                                if old_key != new_key {
                                    let stale_new = encoders
                                        .get(&new_key)
                                        .is_some_and(|c| c.subscriber_count() == 0);
                                    if stale_new {
                                        if let Some(old_cap) = encoders.remove(&new_key) {
                                            evicted_captures.push(old_cap);
                                        }
                                        state.shared_encoder_applied.lock().await.remove(&new_key);
                                    }
                                }
                                if let Some(cap) = encoders.get(&old_key).cloned() {
                                    if cap.subscriber_count() > 1 {
                                        None
                                    } else if old_key != new_key && !encoders.contains_key(&new_key) {
                                        encoders.remove(&old_key);
                                        encoders.insert(new_key, Arc::clone(&cap));
                                        let mut applied = state.shared_encoder_applied.lock().await;
                                        if let Some(d) = applied.remove(&old_key) {
                                            applied.insert(new_key, d);
                                        }
                                        Some((cap, new_key))
                                    } else if old_key == new_key {
                                        Some((cap, old_key))
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            };
                            encoder_pool::drop_captures_blocking(evicted_captures).await;
                            if let Some((cap, effective_key)) = cap_opt {
                                cap.set_source_rect(slot.x, slot.y, slot.w, slot.h);
                                cap.force_keyframe();
                                {
                                    let mut guard = state.active_streams.lock().await;
                                    if let Some(active) = guard.get_mut(&stream_id) {
                                        active.encoder_key = effective_key;
                                        active.adapt_geometry = payload["target"]["geometryPolicy"] == "adapt";
                                        (active.canvas_width, active.canvas_height) = cap.dimensions();
                                        active.requested_windows = vec![(target_pid, target_window_id, target_id.clone())];
                                        active.crop_rect = Some((slot.x, slot.y, slot.w, slot.h));
                                        active.staged_slots = vec![encoder_pool::ActiveStagedSlot {
                                            anchor: true,
                                            pid: target_pid, window_id: target_window_id, target_id: target_id.clone(),
                                            x: slot.x, y: slot.y, w: slot.w, h: slot.h,
                                        }];
                                        active.focused_pid = target_pid;
                                        active.focused_window_id = target_window_id;
                                        if !target_id.is_empty() {
                                            active.target_id = target_id.clone();
                                        }
                                    }
                                }
                                switched = true;
                                reason = "ok";
                                tracing::info!(
                                    conn_id,
                                    stream_id = %stream_id,
                                    target_pid,
                                    target_window_id,
                                    row = slot.row,
                                    col = slot.col,
                                    slot_x = slot.x,
                                    slot_y = slot.y,
                                    elapsed_ms = t0.elapsed().as_millis() as u64,
                                    "instant desktop-stage sourceRect switch (zero filter rebuild)"
                                );
                            } else {
                                reason = "shared_encoder_busy_or_missing";
                            }
                        } else {
                            schedule_desktop_stage_release_if_unused(&state).await;
                            reason = if available { "stage_slot_unavailable" } else { "shared_encoder_busy_or_missing" };
                        }
                    } else if target_pid == 0 && target_window_id == 0 {
                        // Fast switch back to full desktop: clear SCStreamConfiguration.sourceRect (~10ms)
                        let new_key = encoder_pool::EncoderKey {
                            target_pid: 0,
                            target_window_id: 0,
                            target_display_id: 0,
                            codec_id: old_key.codec_id,
                        };
                        let cap_opt = {
                            let mut encoders = state.shared_encoders.lock().await;
                            if let Some(cap) = encoders.get(&old_key).cloned() {
                                if old_key == new_key {
                                    Some((cap, old_key))
                                } else if cap.subscriber_count() > 1 {
                                    None
                                } else if !encoders.contains_key(&new_key) {
                                    encoders.remove(&old_key);
                                    encoders.insert(new_key, Arc::clone(&cap));
                                    let mut applied = state.shared_encoder_applied.lock().await;
                                    if let Some(d) = applied.remove(&old_key) {
                                        applied.insert(new_key, d);
                                    }
                                    Some((cap, new_key))
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        };
                        if let Some((cap, effective_key)) = cap_opt {
                            cap.set_source_rect(0.0, 0.0, 0.0, 0.0);
                            {
                                let mut guard = state.active_streams.lock().await;
                                if let Some(active) = guard.get_mut(&stream_id) {
                                    active.encoder_key = effective_key;
                                    active.adapt_geometry = false;
                                    (active.canvas_width, active.canvas_height) = cap.dimensions();
                                    active.crop_rect = None;
                                    active.staged_slots.clear();
                                    active.focused_pid = 0;
                                    active.focused_window_id = 0;
                                    if !target_id.is_empty() {
                                        active.target_id = target_id.clone();
                                    }
                                }
                            }
                            schedule_desktop_stage_release_if_unused(&state).await;
                            switched = true;
                            reason = "ok";
                        } else {
                            reason = "shared_encoder_busy_or_missing";
                        }
                    } else {
                    let new_key = encoder_pool::EncoderKey {
                        target_pid,
                        target_window_id,
                        target_display_id: 0,
                        codec_id: old_key.codec_id,
                    };
                    let mut evicted_captures = Vec::new();
                    let cap_opt = {
                        let mut encoders = state.shared_encoders.lock().await;
                        // Evict any zero-subscriber stale entry at new_key so switching back to a
                        // previously visited APP never fails with shared_encoder.
                        if old_key != new_key {
                            let stale_new = encoders
                                .get(&new_key)
                                .is_some_and(|c| c.subscriber_count() == 0);
                            if stale_new {
                                if let Some(old_cap) = encoders.remove(&new_key) {
                                    evicted_captures.push(old_cap);
                                }
                                state.shared_encoder_applied.lock().await.remove(&new_key);
                            }
                        }
                        if let Some(cap) = encoders.get(&old_key) {
                            if old_key == new_key {
                                Some(Arc::clone(cap))
                            } else if cap.subscriber_count() <= 1 && !encoders.contains_key(&new_key) {
                                let moved = encoders.remove(&old_key).unwrap();
                                encoders.insert(new_key, Arc::clone(&moved));
                                let mut applied = state.shared_encoder_applied.lock().await;
                                if let Some(d) = applied.remove(&old_key) {
                                    applied.insert(new_key, d);
                                }
                                Some(moved)
                            } else {
                                reason = "shared_encoder";
                                None
                            }
                        } else {
                            reason = "encoder_not_found";
                            None
                        }
                    };
                    encoder_pool::drop_captures_blocking(evicted_captures).await;

                    if let Some(cap) = cap_opt {
                        {
                            let mut guard = state.active_streams.lock().await;
                            if let Some(active) = guard.get_mut(&stream_id) {
                                active.encoder_key = new_key;
                                active.focused_pid = target_pid;
                                active.focused_window_id = target_window_id;
                            }
                        }

                        // Hot-switching stream targets never mutates host window geometry or steals OS focus.
                        let _ = (logical_w, logical_h);
                        if target_pid > 0
                            && crate::ontology::decide_host_os_focus(
                                crate::ontology::HostOsFocusTrigger::StreamHotSwitch,
                            ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
                        {
                            let _ = tokio::task::spawn_blocking(move || {
                                zterm_input::focus_app_window(target_pid)
                            })
                            .await;
                        }
                        cap.switch_target(target_pid, target_window_id);
                        cap.force_keyframe();
                        let cap_delayed = Arc::clone(&cap);
                        tokio::spawn(async move {
                            tokio::time::sleep(std::time::Duration::from_millis(180)).await;
                            cap_delayed.force_keyframe();
                        });
                        switched = true;
                        reason = "ok";
                        tracing::info!(
                            conn_id,
                            stream_id = %stream_id,
                            old_pid = old_key.target_pid,
                            old_win = old_key.target_window_id,
                            target_pid,
                            target_window_id,
                            "hot-switched stream target on locked canvas without WebRTC reconnect"
                        );
                    }
                    }
                    }
                }

                let _ = out_tx.send(serde_json::json!({
                    "type": "remote-window-stream-switched",
                    "payload": {
                        "requestId": request_id,
                        "streamId": stream_id,
                        "targetId": target_id,
                        "targetPid": target_pid,
                        "targetWindowId": target_window_id,
                        "switched": switched,
                        "reason": reason,
                    }
                }));
            }
            "remote-window-stream-stop-request" => {
                if let Ok(stop) = serde_json::from_value::<RemoteWindowStreamStopRequestPayload>(payload) {
                    let removed = {
                        let mut guard = state.active_streams.lock().await;
                        if guard.get(&stop.stream_id).is_some_and(|a| a.owner_conn_id == conn_id) {
                            guard.remove(&stop.stream_id)
                        } else {
                            None
                        }
                    };
                    let cleanup_status = if removed.is_some() { "released" } else { "absent" };
                    tracing::info!(
                        conn_id,
                        stream_id = %stop.stream_id,
                        cleanup_status,
                        "received stream stop request"
                    );
                    if let Some(removed) = removed {
                        workspace_atlas::remove_subscriber_atlas_intent(&stop.stream_id, removed.epoch);
                        release_stream_owner(removed, &state).await;
                    }
                    let mut status_payload = serde_json::json!({
                        "requestId": stop.request_id,
                        "streamId": stop.stream_id,
                        "phase": "stopped",
                        "cleanup": {
                            "status": cleanup_status,
                            "remainingResources": [],
                            "errors": [],
                        },
                    });
                    if let Some(purpose) = stop.purpose {
                        status_payload["purpose"] = serde_json::json!(purpose);
                    }
                    let _ = out_tx.send(serde_json::json!({
                        "type": "remote-window-stream-status",
                        "payload": status_payload,
                    }));
                }
            }
            "remote-window-close-request" => {
                let request_id = payload.get("requestId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let session_id = payload.get("sessionId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let stream_id = payload.get("streamId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let target_id = payload.get("targetId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let target = {
                    let streams = state.active_streams.lock().await;
                    streams.get(&stream_id)
                        .filter(|stream| stream.owner_conn_id == conn_id)
                        .and_then(|stream| {
                            if let Some(slot) = stream.staged_slots.iter().find(|s| s.target_id == target_id && s.pid > 0 && s.window_id > 0) {
                                return Some((slot.pid, slot.window_id, Some(stream.epoch)));
                            }
                            if stream.target_id == target_id && stream.encoder_key.target_pid > 0 && stream.encoder_key.target_window_id > 0 {
                                return Some((stream.encoder_key.target_pid, stream.encoder_key.target_window_id, Some(stream.epoch)));
                            }
                            if let Some(slot) = stream.staged_slots.first().filter(|s| s.pid > 0 && s.window_id > 0) {
                                return Some((slot.pid, slot.window_id, Some(stream.epoch)));
                            }
                            None
                        })
                        .or_else(|| {
                            parse_app_window_target_id(&target_id).map(|(pid, window_id)| (pid, window_id, None))
                        })
                };
                let (status, error) = match target {
                    Some((pid, window_id, _)) if pid > 0 && window_id > 0 => close_native_window(pid, window_id).await,
                    Some(_) => ("unsupported", Some("This stream does not address an app window")),
                    None => ("failed", Some("The connection does not own the requested stream target")),
                };
                if let Some((pid, window_id, epoch_opt)) = target.filter(|_| status == "closed") {
                    if let Ok(mut guard) = state.targets_cache.lock() {
                        *guard = None;
                    }
                    let mut to_release = Vec::new();
                    {
                        let mut streams = state.active_streams.lock().await;
                        if let Some(epoch) = epoch_opt {
                            if streams.get(&stream_id).is_some_and(|stream| stream.epoch == epoch) {
                                if let Some(removed) = streams.remove(&stream_id) {
                                    to_release.push(removed);
                                }
                            }
                        } else {
                            let matching_ids: Vec<String> = streams
                                .iter()
                                .filter(|(_, stream)| {
                                    stream.owner_conn_id == conn_id
                                        && ((stream.encoder_key.target_pid == pid
                                            && stream.encoder_key.target_window_id == window_id)
                                            || stream
                                                .staged_slots
                                                .iter()
                                                .any(|s| s.pid == pid && s.window_id == window_id))
                                })
                                .map(|(id, _)| id.clone())
                                .collect();
                            for id in matching_ids {
                                if let Some(removed) = streams.remove(&id) {
                                    to_release.push(removed);
                                }
                            }
                        }
                    };
                    for removed in to_release {
                        release_stream_owner(removed, &state).await;
                    }
                }
                let mut response = json!({
                    "requestId": request_id,
                    "sessionId": session_id,
                    "streamId": stream_id,
                    "targetId": target_id,
                    "status": status,
                });
                if let Some(error) = error {
                    response["error"] = json!(error);
                }
                let _ = out_tx.send(json!({ "type": "remote-window-close-result", "payload": response }));
            }
            "remote-window-launch-request" => {
                let request_id = payload.get("requestId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let session_id = payload.get("sessionId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let kind = payload.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let app_name = payload.get("appName").and_then(|v| v.as_str()).map(str::to_string);
                let app_bundle_id = payload.get("appBundleId").and_then(|v| v.as_str()).map(str::to_string);
                let new_window = payload.get("newWindow").and_then(|v| v.as_bool()).unwrap_or(false);
                let (status, error) = tokio::task::spawn_blocking(move || {
                    browser_launch::launch_remote_window_target(
                        &kind,
                        app_name.as_deref(),
                        app_bundle_id.as_deref(),
                        new_window,
                    )
                })
                .await
                .unwrap_or(("failed", Some("远程启动任务异常中断".to_string())));
                if status == "launched" {
                    if let Ok(mut guard) = state.targets_cache.lock() {
                        *guard = None;
                    }
                }
                let mut response = json!({
                    "requestId": request_id,
                    "sessionId": session_id,
                    "status": status,
                });
                if let Some(error) = error {
                    response["error"] = json!(error);
                }
                let _ = out_tx.send(json!({ "type": "remote-window-launch-result", "payload": response }));
            }
            "remote-clipboard-paste" => {
                let request_id = payload.get("requestId").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
                let image_b64 = payload.get("imagePngBase64").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()).map(str::to_string);
                let image_path = payload.get("imagePath").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
                let text = payload.get("text").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(str::to_string);
                let default_paste_shortcut = if cfg!(target_os = "macos") { "cmd+v" } else { "ctrl+v" };
                let requested_paste_shortcut = payload
                    .get("pasteShortcut")
                    .and_then(|v| v.as_str())
                    .unwrap_or(default_paste_shortcut);
                let use_ctrl_paste = decide_host_paste_use_ctrl(
                    cfg!(target_os = "macos"),
                    requested_paste_shortcut == "ctrl+v",
                );
                let paste_shortcut = if use_ctrl_paste { "ctrl+v" } else { "cmd+v" }.to_string();
                let stream_id = payload.get("streamId").and_then(|v| v.as_str()).map(str::to_string);
                let target_id = payload.get("targetId").and_then(|v| v.as_str()).map(str::to_string);
                tracing::info!(
                    stream_id = ?stream_id,
                    target_id = ?target_id,
                    has_image = image_b64.is_some() || image_path.is_some(),
                    has_image_path = image_path.is_some(),
                    image_b64_len = image_b64.as_ref().map(|s| s.len()).unwrap_or(0),
                    has_text = text.is_some(),
                    paste_shortcut = %paste_shortcut,
                    "handling remote-clipboard-paste"
                );
                if image_b64.is_none() && image_path.is_none() && text.is_none() {
                    emit_remote_clipboard_paste_result(&out_tx, request_id.as_deref(), false, Some("remote-clipboard-paste requires non-empty imagePngBase64, imagePath, or text".to_string()));
                    continue;
                }
                let resolved_target = {
                    let guard = state.active_streams.lock().await;
                    resolve_media_paste_target(stream_id.as_deref(), target_id.as_deref(), &guard)
                };
                let resolved_target = match resolved_target {
                    Ok(t) => t,
                    Err(err) => {
                        tracing::warn!(stream_id = ?stream_id, target_id = ?target_id, error = %err, "rejecting remote-clipboard-paste target");
                        emit_remote_clipboard_paste_result(&out_tx, request_id.as_deref(), false, Some(err));
                        continue;
                    }
                };
                let state_clone = Arc::clone(&state);
                let out_clone = out_tx.clone();
                let rt_handle = tokio::runtime::Handle::current();
                tokio::task::spawn_blocking(move || {
                    use base64::Engine as _;
                    zterm_capture_vt::wake_display_for_remote_activity();
                    let deferred_image_path = image_path.clone();
                    let resolved_image_b64 = match (image_b64, image_path) {
                        (Some(b64), _) => Some(b64),
                        (None, Some(path)) => match std::fs::read(&path) {
                            Ok(bytes) => Some(base64::engine::general_purpose::STANDARD.encode(&bytes)),
                            Err(err) => {
                                tracing::warn!(request_id = ?request_id, image_path = %path, error = %err, "failed to read remote-clipboard-paste imagePath");
                                emit_remote_clipboard_paste_result(&out_clone, request_id.as_deref(), false, Some(format!("failed to read paste image file '{path}': {err}")));
                                return;
                            }
                        },
                        (None, None) => None,
                    };
                    let has_image = resolved_image_b64.is_some();
                    let has_text = text.is_some();
                    if let Some(ref b64) = resolved_image_b64 {
                        let sig = zterm_clipboard::image_signature(b64);
                        match zterm_clipboard::write_png_base64(b64) {
                            Ok(true) => record_clipboard_write(&state_clone, sig),
                            Ok(false) => {
                                tracing::warn!(request_id = ?request_id, "zterm_clipboard::write_png_base64 returned false");
                                emit_remote_clipboard_paste_result(&out_clone, request_id.as_deref(), false, Some("failed to write PNG image into host clipboard".to_string()));
                                return;
                            }
                            Err(err) => {
                                tracing::warn!(request_id = ?request_id, error = %err, "zterm_clipboard::write_png_base64 failed");
                                emit_remote_clipboard_paste_result(&out_clone, request_id.as_deref(), false, Some(format!("failed to write PNG image into host clipboard: {err}")));
                                return;
                            }
                        }
                    }
                    let mut paste_lease_gen: Option<u64> = None;
                    match resolved_target {
                        ResolvedMediaPasteTarget::AppWindow { pid, window_id, verify_os_window } => {
                            if verify_os_window
                                && zterm_input::ensure_window_capturable(pid, window_id).is_none()
                                && !zterm_input::is_window_alive(window_id)
                            {
                                emit_remote_clipboard_paste_result(&out_clone, request_id.as_deref(), false, Some(format!("remote-window target window {window_id} is no longer open")));
                                return;
                            }
                            if pid > 0
                                && crate::ontology::decide_host_os_focus(
                                    crate::ontology::HostOsFocusTrigger::UserExplicitPaste,
                                ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
                            {
                                let (lg, refocused) = input_dispatch::acquire_transient_app_focus_blocking(pid, window_id, true, true);
                                paste_lease_gen = lg;
                                let clicked_input_box = zterm_input::focus_remembered_input_box(pid, window_id);
                                std::thread::sleep(std::time::Duration::from_millis(80));
                                let mut actual_frontmost = zterm_input::frontmost_focused_window();
                                let mismatch = (cfg!(any(target_os = "windows", target_os = "macos")) && actual_frontmost.is_none())
                                    || actual_frontmost.is_some_and(|(fp, _)| fp != pid);
                                if mismatch {
                                    let _ = zterm_input::focus_specific_window(pid, window_id);
                                    let _ = zterm_input::focus_remembered_input_box(pid, window_id);
                                    std::thread::sleep(std::time::Duration::from_millis(60));
                                    actual_frontmost = zterm_input::frontmost_focused_window();
                                }
                                tracing::info!(
                                    request_id = ?request_id,
                                    pid,
                                    window_id,
                                    refocused,
                                    clicked_input_box,
                                    actual_frontmost = ?actual_frontmost,
                                    has_image,
                                    has_text,
                                    "remote-clipboard-paste focus check"
                                );
                                if cfg!(any(target_os = "windows", target_os = "macos")) {
                                    if let Some((fp, _)) = actual_frontmost {
                                        if fp != pid {
                                            input_dispatch::schedule_transient_app_focus_release_on(
                                                &rt_handle,
                                                paste_lease_gen,
                                                crate::ontology::TransientFocusReleaseKind::ImmediateErrorCleanup,
                                            );
                                            let target_alive = zterm_input::is_window_alive(window_id)
                                                || zterm_input::ensure_window_capturable(pid, window_id).is_some();
                                            let fg_is_locked = foreground_pid_is_lock_screen(fp);
                                            let disposition = ontology::classify_paste_focus_mismatch(target_alive, fg_is_locked);
                                            let (reason_code, reason_msg) = ontology::paste_focus_mismatch_wire_meta(disposition);
                                            if disposition == ontology::PasteFocusMismatchDisposition::RejectTargetClosed {
                                                emit_remote_clipboard_paste_result(
                                                    &out_clone,
                                                    request_id.as_deref(),
                                                    false,
                                                    Some(format!("{reason_msg} (pid={pid}, wid={window_id})")),
                                                );
                                                return;
                                            }
                                            let job = encoder_pool::DeferredPasteJob {
                                                request_id: request_id.clone(),
                                                pid,
                                                window_id,
                                                use_ctrl_paste,
                                                image_b64: if deferred_image_path.is_some() {
                                                    None
                                                } else {
                                                    resolved_image_b64.clone()
                                                },
                                                image_path: deferred_image_path,
                                                text: text.clone(),
                                                enqueued_at: std::time::Instant::now(),
                                                unlocked_attempts: 0,
                                                reason: disposition,
                                            };
                                            let queue_len = state_clone
                                                .deferred_paste_queue
                                                .lock()
                                                .map(|mut q| encoder_pool::enqueue_deferred_paste_job(&mut q, job))
                                                .unwrap_or(0);
                                            tracing::info!(
                                                request_id = ?request_id,
                                                pid,
                                                window_id,
                                                foreground_pid = fp,
                                                ?disposition,
                                                queue_len,
                                                "queued deferred remote-clipboard-paste for automatic retry"
                                            );
                                            spawn_deferred_paste_worker(&rt_handle, Arc::clone(&state_clone));
                                            emit_remote_clipboard_paste_queued(
                                                &out_clone,
                                                request_id.as_deref(),
                                                reason_code,
                                                reason_msg.to_string(),
                                            );
                                            return;
                                        }
                                    }
                                }
                            }
                        }
                        ResolvedMediaPasteTarget::DesktopOrCurrentFocus => {
                            let actual_frontmost = zterm_input::frontmost_focused_window();
                            tracing::info!(
                                request_id = ?request_id,
                                actual_frontmost = ?actual_frontmost,
                                has_image,
                                has_text,
                                "remote-clipboard-paste focus check"
                            );
                        }
                    }
                    let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<()>(1);
                    if !has_image {
                        if let Some(txt) = text {
                            let release_handle = rt_handle.clone();
                            state_clone.input.inject_ordered(zterm_protocol::RemoteWindowInputEvent::Key {
                                phase: "down".to_string(), key: txt.clone(), code: String::new(), text: Some(txt),
                                hardware_keycode: None,
                                repeat: None, shift_key: None, alt_key: None, ctrl_key: None, meta_key: None,
                            }, move || {
                                let _ = done_tx.send(());
                                input_dispatch::schedule_transient_app_focus_release_on(
                                    &release_handle,
                                    paste_lease_gen,
                                    crate::ontology::TransientFocusReleaseKind::ExplicitPaste,
                                );
                            });
                            let _ = done_rx.recv_timeout(std::time::Duration::from_secs(2));
                            emit_remote_clipboard_paste_result(&out_clone, request_id.as_deref(), true, None);
                            return;
                        }
                    }
                    let use_ctrl = use_ctrl_paste;
                    for (phase, sleep_after) in [("down", true), ("up", false)] {
                        let ev = zterm_protocol::RemoteWindowInputEvent::Key {
                            phase: phase.to_string(), key: "v".to_string(), code: "KeyV".to_string(), text: None,
                            hardware_keycode: None,
                            repeat: None, shift_key: Some(false), alt_key: Some(false), ctrl_key: Some(use_ctrl), meta_key: Some(!use_ctrl),
                        };
                        if phase == "up" {
                            let release_handle = rt_handle.clone();
                            let done_tx_up = done_tx.clone();
                            state_clone.input.inject_ordered(ev, move || {
                                let _ = done_tx_up.send(());
                                input_dispatch::schedule_transient_app_focus_release_on(
                                    &release_handle,
                                    paste_lease_gen,
                                    crate::ontology::TransientFocusReleaseKind::ExplicitPaste,
                                );
                            });
                        } else {
                            state_clone.input.inject(ev);
                        }
                        if sleep_after {
                            std::thread::sleep(std::time::Duration::from_millis(25));
                        }
                    }
                    let _ = done_rx.recv_timeout(std::time::Duration::from_secs(2));
                    emit_remote_clipboard_paste_result(&out_clone, request_id.as_deref(), true, None);
                });
            }
            "remote-window-stage-relayout-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let state_clone = Arc::clone(&state);
                let out_clone = out_tx.clone();
                tokio::spawn(async move {
                    let _transition = state_clone.stage_transition.lock().await;
                    let pinned_streaming: std::collections::HashSet<(i32, u32)> = {
                        let guard = state_clone.active_streams.lock().await;
                        guard
                            .values()
                            .flat_map(|s| s.staged_slots.iter().map(|slot| (slot.pid, slot.window_id)))
                            .filter(|&(p, w)| p > 0 && w > 0)
                            .collect()
                    };
                    let ds = Arc::clone(&state_clone.desktop_stage);
                    let (changed, snap) = tokio::task::spawn_blocking(move || {
                        let Ok(mut guard) = ds.lock() else {
                            return (Vec::new(), json!(null));
                        };
                        if guard.has_pending_workspace() || guard.ensure_stage().is_none() {
                            return (Vec::new(), json!(null));
                        }
                        #[cfg(target_os="macos")]
                        let Ok(visible) = virtual_stage::visible_windows() else {
                            return (Vec::new(), json!(null));
                        };
                        #[cfg(not(target_os="macos"))]
                        let visible = Vec::new();
                        if !guard.observe_visible(&visible, pinned_streaming) {
                            return (Vec::new(), json!(null));
                        }
                        let changed = guard.relayout_by_priority();
                        let snap = guard.snapshot_json();
                        (changed, snap)
                    })
                    .await
                    .unwrap_or_else(|_| (Vec::new(), json!(null)));
                    if !changed.is_empty() {
                        sync_stage_bounds_to_active_streams(&state_clone, &changed).await;
                    }
                    state_clone.stream_control_revision.fetch_add(1, Ordering::Relaxed);
                    let cached_cat = state_clone
                        .targets_cache
                        .lock()
                        .ok()
                        .and_then(|guard| guard.as_ref().map(|(_, val)| Arc::clone(val)));
                    let active_groups = collect_active_encoder_groups(
                        &state_clone,
                        cached_cat
                            .as_ref()
                            .and_then(|v| v.get("windows"))
                            .and_then(Value::as_array)
                            .map(Vec::as_slice),
                    )
                    .await;
                    let stream_control =
                        host_stream_control::snapshot_host_stream_control(&state_clone, &active_groups)
                            .await;
                    encoder_pool::broadcast_control_frame(
                        &state_clone,
                        &out_clone,
                        json!({
                            "type": "remote-window-stage-layout-state",
                            "payload": {
                                "requestId": request_id,
                                "stage": snap,
                                "streamControl": stream_control,
                            }
                        }),
                    )
                    .await;
                });
            }
            "remote-window-atlas-bandwidth-set" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let atlas_primary_secondary_scaling = payload
                    .get("atlasPrimarySecondaryScaling")
                    .and_then(|v| v.as_bool());
                let atlas_bandwidth_strategy = payload
                    .get("atlasBandwidthStrategy")
                    .and_then(|v| v.as_str())
                    .and_then(workspace_atlas::AtlasBandwidthStrategy::from_wire);
                let atlas_policy_override = payload
                    .get("atlasPolicyOverride")
                    .and_then(|v| v.as_str())
                    .and_then(workspace_atlas::AtlasPolicyOverride::from_wire);
                let policy_override_updated = atlas_policy_override.is_some_and(|next| {
                    workspace_atlas::set_host_default_atlas_policy_override(next);
                    workspace_atlas::set_all_subscribers_atlas_policy_override(next);
                    true
                });
                let state_clone = Arc::clone(&state);
                let out_clone = out_tx.clone();
                tokio::spawn(async move {
                    let ds = Arc::clone(&state_clone.desktop_stage);
                    let (bw_changed, bw_strategy, bw_override) = tokio::task::spawn_blocking(move || {
                        let Ok(mut guard) = ds.lock() else {
                            return (
                                false,
                                workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps,
                                workspace_atlas::host_default_atlas_policy_override(),
                            );
                        };
                        let changed = guard.update_atlas_bandwidth_config(
                            atlas_bandwidth_strategy,
                            atlas_primary_secondary_scaling,
                            atlas_policy_override,
                        );
                        let cfg = guard.atlas_bandwidth_config();
                        (changed, cfg.atlas_bandwidth_strategy, cfg.atlas_policy_override)
                    })
                    .await
                    .unwrap_or((
                        false,
                        workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps,
                        workspace_atlas::host_default_atlas_policy_override(),
                    ));
                    if bw_changed || policy_override_updated || atlas_bandwidth_strategy.is_some() || atlas_primary_secondary_scaling.is_some() {
                        let spec = workspace_atlas::resolve_atlas_bandwidth_strategy(bw_strategy);
                        {
                            let encoders = state_clone.shared_encoders.lock().await;
                            for (key, cap) in encoders.iter() {
                                if key.target_pid == workspace_atlas::ATLAS_PID {
                                    cap.set_atlas_strategy(
                                        spec.strategy.code(),
                                        spec.secondary_fps_divisor,
                                        spec.allow_dynamic_resolution_scale,
                                    );
                                }
                            }
                        }
                        let atlas_keys: Vec<encoder_pool::EncoderKey> = {
                            let encoders = state_clone.shared_encoders.lock().await;
                            encoders
                                .keys()
                                .copied()
                                .filter(|k| k.target_pid == workspace_atlas::ATLAS_PID)
                                .collect()
                        };
                        for key in atlas_keys {
                            stream_start::reconcile_atlas_packing_mode(key, &state_clone, None).await;
                        }
                    }
                    state_clone.stream_control_revision.fetch_add(1, Ordering::Relaxed);
                    let cached_cat = state_clone
                        .targets_cache
                        .lock()
                        .ok()
                        .and_then(|guard| guard.as_ref().map(|(_, val)| Arc::clone(val)));
                    let active_groups = collect_active_encoder_groups(
                        &state_clone,
                        cached_cat
                            .as_ref()
                            .and_then(|v| v.get("windows"))
                            .and_then(Value::as_array)
                            .map(Vec::as_slice),
                    )
                    .await;
                    let stream_control =
                        host_stream_control::snapshot_host_stream_control(&state_clone, &active_groups)
                            .await;
                    encoder_pool::broadcast_control_frame(
                        &state_clone,
                        &out_clone,
                        json!({
                            "type": "remote-window-atlas-bandwidth-state",
                            "payload": {
                                "requestId": request_id,
                                "atlasBandwidthStrategy": bw_strategy.as_str(),
                                "atlasPolicyOverride": bw_override.as_wire(),
                                "streamControl": stream_control,
                            }
                        }),
                    )
                    .await;
                });
            }
            "remote-window-stage-font-scale-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let tier = payload
                    .get("tier")
                    .and_then(|v| v.as_str())
                    .and_then(virtual_stage::StageFontTier::from_str_lossy);
                let parse_dims = |key: &str| -> Option<virtual_stage::StageTierDimensions> {
                    let obj = payload.get("tiers").and_then(|t| t.get(key))?;
                    let width = obj.get("width").and_then(|v| v.as_f64())?;
                    let height = obj.get("height").and_then(|v| v.as_f64())?;
                    Some(virtual_stage::StageTierDimensions { width, height })
                };
                let small = parse_dims("small").or_else(|| parse_dims("standard"));
                let medium = parse_dims("medium");
                let large = parse_dims("large").or_else(|| parse_dims("xlarge"));
                let has_geometry_update =
                    tier.is_some() || small.is_some() || medium.is_some() || large.is_some();
                let atlas_primary_secondary_scaling = payload
                    .get("atlasPrimarySecondaryScaling")
                    .and_then(|v| v.as_bool());
                let atlas_bandwidth_strategy = payload
                    .get("atlasBandwidthStrategy")
                    .and_then(|v| v.as_str())
                    .and_then(workspace_atlas::AtlasBandwidthStrategy::from_wire);
                let atlas_policy_override = payload
                    .get("atlasPolicyOverride")
                    .and_then(|v| v.as_str())
                    .and_then(workspace_atlas::AtlasPolicyOverride::from_wire);
                let policy_override_updated = atlas_policy_override.is_some_and(|next| {
                    workspace_atlas::set_host_default_atlas_policy_override(next);
                    workspace_atlas::set_all_subscribers_atlas_policy_override(next);
                    true
                });
                let state_clone = Arc::clone(&state);
                let out_clone = out_tx.clone();
                tokio::spawn(async move {
                    let ds = Arc::clone(&state_clone.desktop_stage);
                    let (changed, snap, active_dims, strategy_spec, scaling_updated) = tokio::task::spawn_blocking(move || {
                        let Ok(mut guard) = ds.lock() else {
                            return (Vec::new(), json!(null), None, None, false);
                        };
                        if guard.has_pending_workspace() {
                            return (Vec::new(), json!(null), None, None, false);
                        }
                        let bw_updated = atlas_bandwidth_strategy.is_some()
                            || atlas_primary_secondary_scaling.is_some()
                            || atlas_policy_override.is_some();
                        let bw_changed = if bw_updated {
                            guard.update_atlas_bandwidth_config(
                                atlas_bandwidth_strategy,
                                atlas_primary_secondary_scaling,
                                atlas_policy_override,
                            )
                        } else {
                            false
                        };
                        let changed = if has_geometry_update {
                            guard.update_font_tier_config(tier, small, medium, large)
                        } else {
                            Vec::new()
                        };
                        let cfg = guard.font_tier_config();
                        let active_dims = cfg.active_window_dimensions();
                        let strategy_spec = workspace_atlas::resolve_atlas_bandwidth_strategy(
                            guard.atlas_bandwidth_config().atlas_bandwidth_strategy,
                        );
                        let snap = guard.snapshot_json();
                        (changed, snap, Some(active_dims), Some(strategy_spec), bw_changed || bw_updated)
                    })
                    .await
                    .unwrap_or_else(|_| (Vec::new(), json!(null), None, None, false));
                    let mut all_changed = changed;
                    if let Some(dims) = active_dims {
                        if has_geometry_update {
                            let (solo_targets, vdisp_target_size) = {
                                let guard = state_clone.active_streams.lock().await;
                                let mut seen = std::collections::HashSet::new();
                                let solo: Vec<(i32, u32)> = guard
                                    .values()
                                    .filter(|s| {
                                        !s.overview
                                            && s._virtual_display.is_none()
                                            && s.focused_pid > 0
                                            && s.focused_window_id > 0
                                            && s.encoder_key.target_display_id == 0
                                            && !all_changed.iter().any(|c| c.0 == s.focused_pid && c.1 == s.focused_window_id)
                                    })
                                    .filter_map(|s| {
                                        let key = (s.focused_pid, s.focused_window_id);
                                        seen.insert(key).then_some(key)
                                    })
                                    .collect();
                                let has_vdisp = guard
                                    .values()
                                    .any(|s| !s.overview && s._virtual_display.is_some());
                                let vdisp_size = if has_vdisp {
                                    normalize_virtual_display_stage_target_dims(dims.width, dims.height)
                                } else {
                                    None
                                };
                                (solo, vdisp_size)
                            };
                            if let Some((target_w, target_h)) = vdisp_target_size {
                                let now_ms = std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .map(|d| d.as_millis() as u64)
                                    .unwrap_or(0);
                                {
                                    let mut guard = state_clone.active_streams.lock().await;
                                    for active in guard.values_mut() {
                                        if !active.overview && active._virtual_display.is_some() {
                                            active.requested_virtual_size = Some((target_w, target_h));
                                            active.last_active_ms = now_ms;
                                        }
                                    }
                                }
                                virtual_display::reconcile_virtual_display_size(&state_clone, None).await;
                            }
                            if !solo_targets.is_empty() {
                                let ds_solo = Arc::clone(&state_clone.desktop_stage);
                                let resized = tokio::task::spawn_blocking(move || {
                                    let Ok(mut guard) = ds_solo.lock() else {
                                        return Vec::new();
                                    };
                                    let mut out = Vec::new();
                                    for (pid, wid) in solo_targets {
                                        if let Some(updated) = guard.resize_solo_window_to_active_tier(pid, wid) {
                                            out.push(updated);
                                        }
                                    }
                                    out
                                })
                                .await
                                .unwrap_or_default();
                                all_changed.extend(resized);
                            }
                        }
                    }
                    if !all_changed.is_empty() {
                        sync_stage_bounds_to_active_streams(&state_clone, &all_changed).await;
                    }
                    if scaling_updated || policy_override_updated {
                        if let Some(spec) = strategy_spec {
                            let encoders = state_clone.shared_encoders.lock().await;
                            for (key, cap) in encoders.iter() {
                                if key.target_pid == workspace_atlas::ATLAS_PID {
                                    cap.set_atlas_strategy(
                                        spec.strategy.code(),
                                        spec.secondary_fps_divisor,
                                        spec.allow_dynamic_resolution_scale,
                                    );
                                }
                            }
                        }
                        let atlas_keys: Vec<encoder_pool::EncoderKey> = {
                            let encoders = state_clone.shared_encoders.lock().await;
                            encoders
                                .keys()
                                .copied()
                                .filter(|k| k.target_pid == workspace_atlas::ATLAS_PID)
                                .collect()
                        };
                        for key in atlas_keys {
                            stream_start::reconcile_atlas_packing_mode(key, &state_clone, None).await;
                        }
                    }
                    state_clone.stream_control_revision.fetch_add(1, Ordering::Relaxed);
                    let cached_cat = state_clone
                        .targets_cache
                        .lock()
                        .ok()
                        .and_then(|guard| guard.as_ref().map(|(_, val)| Arc::clone(val)));
                    let active_groups = collect_active_encoder_groups(
                        &state_clone,
                        cached_cat
                            .as_ref()
                            .and_then(|v| v.get("windows"))
                            .and_then(Value::as_array)
                            .map(Vec::as_slice),
                    )
                    .await;
                    let stream_control =
                        host_stream_control::snapshot_host_stream_control(&state_clone, &active_groups)
                            .await;
                    encoder_pool::broadcast_control_frame(
                        &state_clone,
                        &out_clone,
                        json!({
                            "type": "remote-window-stage-layout-state",
                            "payload": {
                                "requestId": request_id,
                                "stage": snap,
                                "streamControl": stream_control,
                            }
                        }),
                    )
                    .await;
                });
            }
            "remote-window-shortcuts-get-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let out_clone = out_tx.clone();
                tokio::spawn(async move {
                    let stored = tokio::task::spawn_blocking(|| {
                        let home = std::env::var("HOME").ok()?;
                        let path = std::path::PathBuf::from(home).join(".zterm").join("remote-window-shortcuts.json");
                        let raw = std::fs::read_to_string(path).ok()?;
                        serde_json::from_str::<serde_json::Value>(&raw).ok()
                    })
                    .await
                    .ok()
                    .flatten();
                    let items = stored
                        .as_ref()
                        .and_then(|v| v.get("items"))
                        .cloned()
                        .unwrap_or_else(|| json!([]));
                    let updated_at = stored
                        .as_ref()
                        .and_then(|v| v.get("updatedAt"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    let _ = out_clone.send(json!({
                        "type": "remote-window-shortcuts-state",
                        "payload": {
                            "requestId": request_id,
                            "items": items,
                            "updatedAt": updated_at,
                        }
                    }));
                });
            }
            "remote-window-shortcuts-sync-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let items = payload.get("items").cloned().unwrap_or_else(|| json!([]));
                let updated_at = payload
                    .get("updatedAt")
                    .and_then(|v| v.as_u64())
                    .unwrap_or_else(|| {
                        std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0)
                    });
                let state_clone = Arc::clone(&state);
                let out_clone = out_tx.clone();
                tokio::spawn(async move {
                    let items_for_write = items.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        let Ok(home) = std::env::var("HOME") else { return; };
                        let dir = std::path::PathBuf::from(home).join(".zterm");
                        let _ = std::fs::create_dir_all(&dir);
                        let path = dir.join("remote-window-shortcuts.json");
                        let doc = json!({
                            "items": items_for_write,
                            "updatedAt": updated_at,
                        });
                        if let Ok(text) = serde_json::to_string_pretty(&doc) {
                            let _ = std::fs::write(path, text);
                        }
                    })
                    .await;
                    encoder_pool::broadcast_control_frame(
                        &state_clone,
                        &out_clone,
                        json!({
                            "type": "remote-window-shortcuts-state",
                            "payload": {
                                "requestId": request_id,
                                "items": items,
                                "updatedAt": updated_at,
                            }
                        }),
                    )
                    .await;
                });
            }
            "remote-window-move-app-to-display-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let stream_id = payload
                    .get("streamId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let target_pid = payload
                    .get("targetPid")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0) as i32;
                let target_window_id = payload
                    .get("targetWindowId")
                    .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok())))
                    .unwrap_or(0) as u32;
                let requested_fullscreen = payload.get("fullscreen").and_then(|v| v.as_bool());
                tracing::info!(
                    conn_id,
                    request_id = %request_id,
                    stream_id = %stream_id,
                    target_pid,
                    target_window_id,
                    ?requested_fullscreen,
                    "received remote-window-move-app-to-display-request"
                );
                let state_clone = Arc::clone(&state);
                let out_clone = out_tx.clone();
                tokio::spawn(async move {
                    let display_ctx = {
                        let guard = state_clone.active_streams.lock().await;
                        guard
                            .get(&stream_id)
                            .filter(|active| active.owner_conn_id == conn_id)
                            .and_then(|active| {
                                active
                                    ._virtual_display
                                    .as_ref()
                                    .map(|v| v.bounds())
                                    .or(active.display_bounds)
                                    .map(|bounds| (bounds, active._virtual_display.is_some()))
                            })
                    };
                    let Some((bounds, is_virtual_display)) = display_ctx else {
                        tracing::warn!(
                            conn_id,
                            request_id = %request_id,
                            stream_id = %stream_id,
                            "rejected remote-window-move-app-to-display-request: stream has no display_bounds"
                        );
                        let _ = out_clone.send(json!({
                            "type": "remote-window-move-app-to-display-result",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "error": "当前串流不是屏幕视图，无法移入应用",
                            }
                        }));
                        return;
                    };
                    let fullscreen = requested_fullscreen.unwrap_or(is_virtual_display);
                    let res = tokio::task::spawn_blocking(move || {
                        virtual_display::move_app_to_display_bounds(
                            target_pid,
                            target_window_id,
                            bounds,
                            is_virtual_display,
                            fullscreen,
                        )
                    })
                    .await
                    .unwrap_or(Err("Host worker 异常"));
                    match res {
                        Ok(maybe_guard) => {
                            if let Some(guard) = maybe_guard {
                                let mut active_guard = state_clone.active_streams.lock().await;
                                if let Some(active) = active_guard.get_mut(&stream_id) {
                                    if let Some(ref lease) = active._virtual_display {
                                        lease.add_app_placement(guard);
                                    } else {
                                        let already_tracked = active
                                            ._virtual_app_placements
                                            .iter()
                                            .any(|g| g.pid() == guard.pid() && g.window_id() == guard.window_id());
                                        if !already_tracked {
                                            active._virtual_app_placements.push(guard);
                                        } else {
                                            std::mem::forget(guard);
                                        }
                                    }
                                }
                            }
                            if let Ok(mut cache) = state_clone.targets_cache.lock() {
                                *cache = None;
                            }
                            tracing::info!(
                                conn_id,
                                request_id = %request_id,
                                stream_id = %stream_id,
                                target_pid,
                                target_window_id,
                                is_virtual_display,
                                fullscreen,
                                ?bounds,
                                "completed remote-window-move-app-to-display-request"
                            );
                            let _ = out_clone.send(json!({
                                "type": "remote-window-move-app-to-display-result",
                                "payload": {
                                    "requestId": request_id,
                                    "ok": true,
                                    "fullscreen": fullscreen,
                                }
                            }));
                        }
                        Err(err) => {
                            tracing::warn!(
                                conn_id,
                                request_id = %request_id,
                                stream_id = %stream_id,
                                target_pid,
                                target_window_id,
                                is_virtual_display,
                                error = err,
                                "failed remote-window-move-app-to-display-request"
                            );
                            let _ = out_clone.send(json!({
                                "type": "remote-window-move-app-to-display-result",
                                "payload": {
                                    "requestId": request_id,
                                    "ok": false,
                                    "error": err,
                                }
                            }));
                        }
                    }
                });
            }
            "remote-window-input" => {
                let seq = envelope
                    .get("control")
                    .and_then(|c| c.get("sequence"))
                    .and_then(|s| s.as_str())
                    .map(|s| s.to_string());
                match serde_json::from_value::<RemoteWindowInputEventPayload>(payload.clone()) {
                    Ok(input_payload) => {
                        // Preserve wire order relative to focus and resize commands.
                        handle_remote_input_envelope(conn_id, None, &state, &out_tx, input_payload, seq).await;
                    }
                    Err(err) => {
                        tracing::warn!(%err, conn_id, "failed to deserialize remote-window-input payload");
                        if let Some(seq) = seq {
                            let now_ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            let stream_id = payload.get("streamId").and_then(|v| v.as_str()).unwrap_or("");
                            let target_id = payload.get("targetId").and_then(|v| v.as_str()).unwrap_or("");
                            let _ = out_tx.send(json!({
                                "type": "remote-window-input-ack",
                                "control": {
                                    "version": 1,
                                    "sequence": seq,
                                    "accepted": false,
                                    "retryable": false,
                                    "duplicate": false,
                                    "receivedAtMs": now_ms,
                                },
                                "payload": {
                                    "streamId": stream_id,
                                    "targetId": target_id,
                                },
                            }));
                        }
                    }
                }
            }
            "remote-clipboard-set" => {
                if let Ok(clip) = serde_json::from_value::<RemoteClipboardSetPayload>(payload) {
                    let state_clone = Arc::clone(&state);
                    tokio::task::spawn_blocking(move || {
                        let current_cc = zterm_clipboard::change_count();
                        if let Some(b64) = clip.image_png_base64 {
                            let sig = zterm_clipboard::image_signature(&b64);
                            if is_recent_clipboard_echo(&state_clone, &sig, current_cc) {
                                return;
                            }
                            match zterm_clipboard::write_png_base64(&b64) {
                                Ok(true) => {
                                    let cc = zterm_clipboard::change_count();
                                    *state_clone.last_written_clipboard_sig.lock().unwrap() = Some(sig);
                                    *state_clone.last_written_clipboard_change_count.lock().unwrap() = Some(cc);
                                    tracing::info!(b64_len = b64.len(), change_count = cc, "remote-clipboard-set wrote png image");
                                }
                                Ok(false) => {
                                    tracing::warn!(b64_len = b64.len(), "remote-clipboard-set write_png_base64 returned false");
                                }
                                Err(err) => {
                                    tracing::warn!(error = %err, b64_len = b64.len(), "remote-clipboard-set write_png_base64 failed");
                                }
                            }
                        } else if let Some(text) = clip.text {
                            let sig = zterm_clipboard::text_signature(&text);
                            if is_recent_clipboard_echo(&state_clone, &sig, current_cc) {
                                return;
                            }
                            if zterm_clipboard::write_text(&text) {
                                let cc = zterm_clipboard::change_count();
                                *state_clone.last_written_clipboard_sig.lock().unwrap() = Some(sig);
                                *state_clone.last_written_clipboard_change_count.lock().unwrap() = Some(cc);
                                tracing::info!(text_len = text.len(), change_count = cc, "remote-clipboard-set wrote text");
                            } else {
                                tracing::warn!(text_len = text.len(), "remote-clipboard-set write_text returned false");
                            }
                        }
                    });
                }
            }
            "remote-clipboard-get" => {
                if let Ok(req) = serde_json::from_value::<RemoteClipboardGetPayload>(payload) {
                    let tx = out_tx.clone();
                    let state_clone = Arc::clone(&state);
                    tokio::task::spawn_blocking(move || {
                        use media_chips::{clipboard_read_echo_chips, ClipboardReadEchoDisposition, ClipboardReadEchoHotInput, DEFAULT_CLIPBOARD_READ_ECHO_COLD_POLICY};
                        use pipeline_runtime::ontology::CompositeChip as _;
                        let last_written = state_clone.last_written_clipboard_sig.lock().unwrap().clone();
                        let transient = zterm_clipboard::is_transient_paste_active();
                        let explicit = req.explicit_text == Some(true);
                        let same_cc = !transient && !explicit && *state_clone.last_written_clipboard_change_count.lock().unwrap() == Some(zterm_clipboard::change_count());
                        let (sig, txt, img) = if transient || same_cc {
                            (last_written.clone().unwrap_or_default(), None, None)
                        } else if explicit {
                            let t = zterm_clipboard::read_text();
                            (t.as_deref().map(zterm_clipboard::text_signature).unwrap_or_default(), t, None)
                        } else if let Some(b64) = zterm_clipboard::read_png_base64() {
                            (zterm_clipboard::image_signature(&b64), None, Some(b64))
                        } else if let Some(t) = zterm_clipboard::read_text() {
                            (zterm_clipboard::text_signature(&t), Some(t), None)
                        } else {
                            (String::new(), None, None)
                        };
                        let known = req.last_signature.as_deref() == Some(sig.as_str()) || last_written.as_deref() == Some(sig.as_str());
                        match clipboard_read_echo_chips().run(&DEFAULT_CLIPBOARD_READ_ECHO_COLD_POLICY, ClipboardReadEchoHotInput {
                            is_transient_paste: transient, explicit_text: explicit, same_written_change_count: same_cc,
                            has_payload: txt.is_some() || img.is_some(), sig_matches_known: known,
                        }).expect("complete clipboard_read_echo table") {
                            ClipboardReadEchoDisposition::SuppressUnchanged => send_clipboard_data(&tx, req.request_id, sig, None, None, Some(true)),
                            ClipboardReadEchoDisposition::ForceEmitText => send_clipboard_data(&tx, req.request_id, sig, txt, None, None),
                            ClipboardReadEchoDisposition::EmitSignatureUnchanged => send_clipboard_data(&tx, req.request_id, sig, None, None, Some(true)),
                            ClipboardReadEchoDisposition::EmitFullPayload => send_clipboard_data(&tx, req.request_id, sig, txt, img, None),
                            ClipboardReadEchoDisposition::NoClipboardPayload => {}
                        }
                    });
                }
            }
            "virtual-mic-start" => {
                if let Ok(req) = serde_json::from_value::<VirtualMicStartPayload>(payload) {
                    let vmic_state = state.vmic.start(&conn_owner_key, req.sample_rate);
                    let _ = out_tx.send(json!({
                        "type": "virtual-mic-state",
                        "payload": vmic_state,
                    }));
                }
            }
            "virtual-mic-audio" => {
                if let Ok(audio) = serde_json::from_value::<VirtualMicAudioPayload>(payload) {
                    state.vmic.push_audio_base64(&conn_owner_key, &audio.data_base64);
                }
            }
            "virtual-mic-stop" => {
                if let Some((key, code)) = held_ptt_key.take() {
                    state.input.inject(make_ptt_key_event("up", key, code));
                }
                let vmic_state = state.vmic.stop(&conn_owner_key);
                let _ = out_tx.send(json!({
                    "type": "virtual-mic-state",
                    "payload": vmic_state,
                }));
            }
            "virtual-mic-ptt-down" => {
                let ptt_key = payload
                    .get("pttKey")
                    .and_then(|v| v.as_str())
                    .unwrap_or("right-option");
                let (key, code) = map_ptt_key(ptt_key);
                held_ptt_key = Some((key.clone(), code.clone()));
                state.input.inject(make_ptt_key_event("down", key, code));
            }
            "virtual-mic-ptt-up" => {
                if let Some((key, code)) = held_ptt_key.take() {
                    state.input.inject(make_ptt_key_event("up", key, code));
                }
            }
            "remote-audio-start" => {
                let payload = envelope.get("payload");
                let requested_mode = payload
                    .and_then(|p| p.get("routeMode"))
                    .and_then(|v| v.as_str())
                    .and_then(zterm_network::AudioRouteMode::parse_str);
                let mute_host = payload.and_then(|p| p.get("muteHost")).and_then(|v| v.as_bool());
                let decision = zterm_network::resolve_audio_route_mode_decision(
                    zterm_network::AudioRouteCommandKind::Start,
                    requested_mode,
                    mute_host,
                );
                let active_stream_count = {
                    let guard = state.active_streams.lock().await;
                    for active in guard.values() {
                        if active.owner_conn_id == conn_id {
                            active
                                .remote_audio_enabled
                                .store(decision.remote_audio_enabled, Ordering::Relaxed);
                            let _ = out_tx.send(json!({
                                "type": "remote-audio-state",
                                "payload": {
                                    "active": decision.remote_audio_enabled,
                                    "sampleRate": 48000,
                                    "channels": 2,
                                    "codec": "opus",
                                    "routeMode": decision.route_mode.as_str(),
                                },
                            }));
                        }
                    }
                    guard.values().filter(|a| a.manual_connect).count()
                };
                state.privacy_audio.set_audio_route_mute_lease(
                    conn_id,
                    decision.mute_override,
                    active_stream_count,
                );
                state.host_audio_hub.reconcile_capture();
            }
            "remote-audio-stop" => {
                let requested_mode = envelope
                    .get("payload")
                    .and_then(|p| p.get("routeMode"))
                    .and_then(|v| v.as_str())
                    .and_then(zterm_network::AudioRouteMode::parse_str);
                let decision = zterm_network::resolve_audio_route_mode_decision(
                    zterm_network::AudioRouteCommandKind::Stop,
                    requested_mode,
                    None,
                );
                let active_stream_count = {
                    let guard = state.active_streams.lock().await;
                    for active in guard.values() {
                        if active.owner_conn_id == conn_id {
                            active.remote_audio_enabled.store(false, Ordering::Relaxed);
                            let _ = out_tx.send(json!({
                                "type": "remote-audio-state",
                                "payload": {
                                    "active": false,
                                    "sampleRate": 48000,
                                    "channels": 2,
                                    "codec": "opus",
                                    "routeMode": decision.route_mode.as_str(),
                                },
                            }));
                        }
                    }
                    guard.values().filter(|a| a.manual_connect).count()
                };
                state.privacy_audio.set_audio_route_mute_lease(
                    conn_id,
                    decision.mute_override,
                    active_stream_count,
                );
                state.host_audio_hub.reconcile_capture();
            }
            other => {
                if !state.computer_use.handle_ws_if_matching(other, &envelope, conn_id, &state, &out_tx).await {
                    host_privacy_audio::handle_host_privacy_ws_if_matching(other, &envelope, &state, &out_tx).await;
                }
            }
        }
    }

    // Cleanup on WebSocket disconnect
    state.computer_use.on_ws_disconnect(conn_id);
    if let Some((key, code)) = held_ptt_key.take() {
        state.input.inject(make_ptt_key_event("up", key, code));
    }
    state.vmic.stop(&conn_owner_key);
    let owned: Vec<ActiveStreamOwner> = {
        let mut guard = state.active_streams.lock().await;
        let ids: Vec<String> = guard
            .iter()
            .filter(|(_, v)| v.owner_conn_id == conn_id)
            .map(|(k, _)| k.clone())
            .collect();
        ids.into_iter().filter_map(|id| guard.remove(&id)).collect()
    };
    for removed in owned {
        release_stream_owner(removed, &state).await;
    }
    host_privacy_audio::on_ws_disconnect(&state, conn_id).await;
    writer.abort();
}

async fn sync_stage_bounds_to_active_streams(
    state: &Arc<AppState>,
    changed: &[(i32, u32, f64, f64, f64, f64)],
) {
    if changed.is_empty() {
        return;
    }
    for &(pid, wid, rx, ry, rw, rh) in changed {
        crate::input_dispatch::invalidate_window_bounds_cache(wid);
        let mut encoder_updates: Vec<(
            crate::encoder_pool::EncoderKey,
            (f64, f64, f64, f64),
            Option<(OutboundWsTx, zterm_protocol::RemoteWindowTiledLayout)>,
        )> = Vec::new();
        {
            let mut guard = state.active_streams.lock().await;
            for s in guard.values_mut() {
                if s.staged_slots.iter().any(|slot| slot.pid == pid && slot.window_id == wid) {
                    for slot in &mut s.staged_slots {
                        if slot.pid == pid && slot.window_id == wid {
                            slot.x = rx;
                            slot.y = ry;
                            slot.w = rw;
                            slot.h = rh;
                        }
                    }
                    if s.encoder_key.target_pid == workspace_attempt::WINDOW_PID {
                        s.crop_rect = Some((rx,ry,rw,rh));
                        continue;
                    }
                    if s.workspace_atlas.is_some() {
                        continue;
                    }
                    let mut min_x = f64::INFINITY;
                    let mut min_y = f64::INFINITY;
                    let mut max_x = f64::NEG_INFINITY;
                    let mut max_y = f64::NEG_INFINITY;
                    // Only selected windows define encoder geometry. Popup membership
                    // is rechecked against these bounds on the same monitor tick.
                    for slot in s.staged_slots.iter().filter(|slot| slot.anchor) {
                        min_x = min_x.min(slot.x);
                        min_y = min_y.min(slot.y);
                        max_x = max_x.max(slot.x + slot.w);
                        max_y = max_y.max(slot.y + slot.h);
                    }
                    if min_x.is_finite() && max_x > min_x && max_y > min_y {
                        let uw = (max_x - min_x).max(1.0);
                        let uh = (max_y - min_y).max(1.0);
                        let u = (min_x, min_y, uw, uh);
                        s.crop_rect = Some(u);
                        let tl = zterm_protocol::RemoteWindowTiledLayout {
                            cols: s.staged_slots.len().max(1),
                            rows: 1,
                            slots: s
                                .staged_slots
                                .iter()
                                .map(|slot| zterm_protocol::RemoteWindowTiledSlot {
                                    target_id: slot.target_id.clone(),
                                    pid: slot.pid,
                                    window_id: slot.window_id,
                                    nx: (slot.x - min_x) / uw,
                                    ny: (slot.y - min_y) / uh,
                                    nw: slot.w / uw,
                                    nh: slot.h / uh,
                                })
                                .collect(),
                            mask_rects: Vec::new(),
                        };
                        // Stacked siblings share one surface. Sending overlapping tiles
                        // would make clients crop a second layout over that same surface.
                        let stacked = s.staged_slots.len() > 1 && s.staged_slots.iter().all(|slot| slot.pid == pid);
                        encoder_updates.push((s.encoder_key, u, (!stacked).then(|| (s.out_tx.clone(), tl))));
                    }
                } else if s.encoder_key.target_pid == pid && s.encoder_key.target_window_id == wid {
                    let u = (rx, ry, rw, rh);
                    s.crop_rect = Some(u);
                    encoder_updates.push((s.encoder_key, u, None));
                }
            }
        }
        for (enc_key, (ux, uy, uw, uh), notify_opt) in encoder_updates {
            let cap_opt = state.shared_encoders.lock().await.get(&enc_key).cloned();
            if let Some(cap) = cap_opt {
                cap.set_source_rect(ux, uy, uw, uh);
                let dimensions = cap.dimensions();
                for active in state.active_streams.lock().await.values_mut().filter(|s| {
                    s.encoder_key == enc_key && s.crop_rect == Some((ux, uy, uw, uh))
                }) {
                    (active.canvas_width, active.canvas_height) = dimensions;
                }
            }
            if let Some((tx, tl)) = notify_opt {
                let rev = state.atlas_layout_rev.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                let _ = tx.send(json!({
                    "type": "remote-window-atlas-layout",
                    "payload": {
                        "layoutRev": rev,
                        "atlasBounds": { "x": ux, "y": uy, "w": uw, "h": uh },
                        "tiledLayout": tl,
                    }
                }));
            }
        }
    }
    stream_start::refresh_atlas_layout_after_bounds_change(state, changed).await;
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
async fn end_unavailable_window_streams(
    state: &Arc<AppState>, visible: &[(i32,u32)],
    sampled: &std::collections::HashMap<String,virtual_stage::WindowRequest>,
) -> bool {
    let removed = {
        let mut streams = state.active_streams.lock().await;
        let mut expired = Vec::new();
        for (id, owner) in streams.iter() {
            let key = owner.encoder_key;
            if key.target_pid != encoder_pool::STAGE_ATLAS_PID || key.target_window_id & 0x8000_0000 != 0 {
                continue;
            }
            if !virtual_stage::matches_sample(sampled.get(id),owner.epoch,&owner.requested_windows) {
                continue;
            }
            let Some(end) = virtual_stage::requested_surface_lost(&owner.requested_windows, visible) else {
                return false;
            };
            if end {
                expired.push(id.clone());
            }
        }
        expired.into_iter().filter_map(|id| streams.remove(&id).map(|owner| (id,owner))).collect::<Vec<_>>()
    };
    for (stream_id, owner) in removed {
        tracing::warn!(
            stream_id = %stream_id,
            reason = "remote_window_source_unavailable",
            "ending stream because requested window surface is no longer visible"
        );
        let out = owner.out_tx.clone();
        encoder_pool::release_stream_resources(owner, state).await;
        let _ = out.send(json!({
            "type":"remote-window-stream-status",
            "payload":{"streamId":stream_id,"phase":"stopped","reason":"remote_window_source_unavailable","message":"remote_window_source_unavailable"}
        }));
    }
    true
}

/// Periodically checks whether an actively streamed single-app StageAtlas page has opened a new
/// popup/sibling window (or closed a popup window) on the active transmission display. Only
/// re-stages and broadcasts an updated `remote-window-atlas-layout` when the app's on-page window
/// set actually changed — keeping static desktop layouts untouched otherwise.
async fn sync_new_same_app_popups_to_active_streams(state: &Arc<AppState>) {
    let Ok(_transition) = state.stage_transition.try_lock() else { return };
    if !DesktopStageManager::is_enabled() {
        return;
    }
    #[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(unused_variables))]
    let (active, sampled) = {
        let streams = state.active_streams.lock().await;
        let active = streams.values().flat_map(ActiveStreamOwner::stage_keys).collect::<Vec<_>>();
        let sampled = streams.iter().map(|(id,s)| (id.clone(),(s.epoch,s.requested_windows.clone()))).collect::<std::collections::HashMap<_,_>>();
        (active, sampled)
    };
    if active.is_empty() {
        return;
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let Ok(Some(visible)) = tokio::task::spawn_blocking({
        let stage = Arc::clone(&state.desktop_stage);
        move || {
            let visible = virtual_stage::visible_windows().ok()?;
            let mut guard = stage.lock().ok()?;
            if guard.has_pending_workspace() { return Some(visible); }
            guard.sync_visible_windows(&visible, &active).then_some(visible)
        }
    }).await else { return };
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if !end_unavailable_window_streams(state, &visible, &sampled).await {
        return;
    }
    if state.desktop_stage.lock().map_or(true, |s| s.has_pending_workspace()) { return; }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let visible: Vec<(i32, u32)> = Vec::new();
    let candidate_pages: Vec<(
        crate::encoder_pool::EncoderKey,
        i32,
        u32,
        Vec<crate::encoder_pool::ActiveStagedSlot>,
        Vec<(i32,u32,String)>,
    )> = {
        let guard = state.active_streams.lock().await;
        let mut by_key: std::collections::HashMap<
            crate::encoder_pool::EncoderKey,
            (i32, u32, Vec<crate::encoder_pool::ActiveStagedSlot>, Vec<(i32,u32,String)>),
        > = std::collections::HashMap::new();
        for active in guard.values() {
            let k = active.encoder_key;
            if k.target_pid == crate::encoder_pool::STAGE_ATLAS_PID
                && k.target_display_id == 0
                && k.target_window_id > 0
                && (k.target_window_id & 0x8000_0000) == 0
            {
                let app_pid = k.target_window_id as i32;
                let slots = active
                    .staged_slots
                    .iter()
                    .filter(|s| s.pid == app_pid && s.window_id > 0)
                    .cloned()
                    .collect();
                let page = by_key
                    .entry(k)
                    .or_insert_with(|| (app_pid, active.focused_window_id, slots, Vec::new()));
                page.3.extend(active.requested_windows.iter().cloned());
            }
        }
        by_key
            .into_iter()
            .map(|(k, (pid, fwid, slots, anchors))| (k, pid, fwid, slots, anchors))
            .collect()
    };

    for (enc_key, app_pid, focused_wid, existing_slots, anchors) in candidate_pages {
        let visible_wids: Vec<u32> = visible
            .iter()
            .filter(|&&(p, w)| p == app_pid && w > 0)
            .map(|&(_, w)| w)
            .collect();
        if visible_wids.is_empty() {
            continue;
        }
        let roles_changed = existing_slots.iter().any(|s| {
            s.anchor != anchors.iter().any(|&(p,w,_)| (p,w)==(s.pid,s.window_id))
        });
        let mut prev_set: Vec<u32> = existing_slots.iter().map(|s| s.window_id).collect();
        prev_set.sort_unstable();
        prev_set.dedup();
        let mut next_set = visible_wids.clone();
        next_set.sort_unstable();
        next_set.dedup();
        if !roles_changed && prev_set == next_set && existing_slots.iter().all(|s| s.anchor) {
            continue;
        }

        // Observe popups without raising or moving them.
        let newly_opened_wid = next_set
            .iter()
            .copied()
            .find(|w| !prev_set.contains(w));
        let mut targets_for_stage: Vec<(i32, u32, String)> = Vec::with_capacity(next_set.len());
        let preferred_top = newly_opened_wid.unwrap_or(focused_wid);
        for &wid in &visible_wids {
            let tid = existing_slots
                .iter()
                .find(|s| s.window_id == wid)
                .map(|s| s.target_id.clone())
                .unwrap_or_else(|| format!("app-window:{app_pid}:{wid}"));
            targets_for_stage.push((app_pid, wid, tid));
        }
        if let Some(pos) = targets_for_stage.iter().position(|&(_, w, _)| w == preferred_top) {
            if pos > 0 {
                let top_item = targets_for_stage.remove(pos);
                targets_for_stage.insert(0, top_item);
            }
        }

        let ds = Arc::clone(&state.desktop_stage);
        let staged_opt = tokio::task::spawn_blocking(move || {
            let mut guard = ds.lock().ok()?;
            guard.ensure_stage()?;
            guard.observe_page(&targets_for_stage, &anchors)
        })
        .await
        .ok()
        .flatten();

        let Some(multi) = staged_opt else {
            continue;
        };
        let mut included: Vec<_> = multi.slots.iter().map(|s| s.window_id).collect();
        included.sort_unstable();
        if !roles_changed && included == prev_set {
            continue;
        }
        let newly_opened_wid = newly_opened_wid.filter(|w| included.contains(w));
        let (rx, ry, rw, rh) = multi.union_rect;
        let new_staged_slots: Vec<crate::encoder_pool::ActiveStagedSlot> = multi
            .slots
            .iter()
            .map(|s| crate::encoder_pool::ActiveStagedSlot {
                anchor: s.anchor,
                pid: s.pid,
                window_id: s.window_id,
                target_id: s.target_id.clone(),
                x: s.slot.x,
                y: s.slot.y,
                w: s.slot.w,
                h: s.slot.h,
            })
            .collect();
        let tl = if multi.is_whole_frame_fallback {
            None
        } else {
            Some(zterm_protocol::RemoteWindowTiledLayout {
            cols: multi.cols,
            rows: multi.rows,
            slots: multi
                .slots
                .iter()
                .map(|s| zterm_protocol::RemoteWindowTiledSlot {
                    target_id: s.target_id.clone(),
                    pid: s.pid,
                    window_id: s.window_id,
                    nx: s.nx,
                    ny: s.ny,
                    nw: s.nw,
                    nh: s.nh,
                })
                .collect(),
            mask_rects: multi
                .mask_rects
                .iter()
                .map(|&(nx, ny, nw, nh)| zterm_protocol::RemoteWindowNormalizedRect {
                    nx,
                    ny,
                    nw,
                    nh,
                })
                .collect(),
        }) };

        let next_layout_rev =
            state.atlas_layout_rev.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let (subscribers, bbox_changed) = {
            let mut guard = state.active_streams.lock().await;
            let mut subs = Vec::new();
            let mut changed = false;
            for active in guard.values_mut() {
                if active.encoder_key == enc_key {
                    if let Some((px, py, pw, ph)) = active.crop_rect {
                        if (px - rx).abs() > 1.0
                            || (py - ry).abs() > 1.0
                            || (pw - rw).abs() > 1.0
                            || (ph - rh).abs() > 1.0
                        {
                            changed = true;
                        }
                    } else {
                        changed = true;
                    }
                    active.crop_rect = Some((rx, ry, rw, rh));
                    active.staged_slots = new_staged_slots.clone();
                    if let Some(new_wid) = newly_opened_wid.or_else(|| {
                        (!included.contains(&active.focused_window_id)).then(|| new_staged_slots.iter().find(|s| s.anchor).map(|s| s.window_id)).flatten()
                    }) {
                        active.focused_pid = app_pid;
                        active.focused_window_id = new_wid;
                    }
                    subs.push(active.out_tx.clone());
                }
            }
            (subs, changed)
        };

        if bbox_changed && !subscribers.is_empty() {
            if let Ok(encoded) = serde_json::to_string(&json!({
                "type": "remote-window-atlas-expanding",
                "payload": {
                    "nextLayoutRev": next_layout_rev,
                    "nextAtlasBounds": { "x": rx, "y": ry, "w": rw, "h": rh },
                }
            })) {
                let raw: Arc<str> = Arc::from(encoded);
                for tx in &subscribers {
                    let _ = tx.send_pre_serialized(Arc::clone(&raw));
                }
            }
        }
        if let Some(cap) = state.shared_encoders.lock().await.get(&enc_key).cloned() {
            cap.set_source_rect(rx, ry, rw, rh);
            cap.force_keyframe();
        }
        if !subscribers.is_empty() {
            if let Ok(encoded) = serde_json::to_string(&json!({
                "type": "remote-window-atlas-layout",
                "payload": {
                    "layoutRev": next_layout_rev,
                    "atlasBounds": { "x": rx, "y": ry, "w": rw, "h": rh },
                    "tiledLayout": tl,
                }
            })) {
                let raw: Arc<str> = Arc::from(encoded);
                for tx in &subscribers {
                    let _ = tx.send_pre_serialized(Arc::clone(&raw));
                }
            }
        }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ResolvedMediaPasteTarget {
    AppWindow { pid: i32, window_id: u32, verify_os_window: bool },
    DesktopOrCurrentFocus,
}

#[derive(Debug, Clone)]
pub(crate) struct PasteStreamSnapshot {
    pub stream_id: String,
    pub target_id: String,
    pub focused_pid: i32,
    pub focused_window_id: u32,
    pub encoder_target_pid: i32,
    pub encoder_target_window_id: u32,
    pub staged_slots: Vec<(String, i32, u32)>,
}

pub(crate) fn parse_app_window_target_id(tid: &str) -> Option<(i32, u32)> {
    let rest = tid.strip_prefix("app-window:")?;
    let (pid_s, wid_s) = rest.split_once(':')?;
    let pid = pid_s.parse::<i32>().ok().filter(|&p| p > 0)?;
    let wid = wid_s.parse::<u32>().ok().filter(|&w| w > 0)?;
    Some((pid, wid))
}

fn resolve_local_daemon_endpoint() -> (u16, Option<String>) {
    let runtime_path = std::env::var_os("ZTERM_DAEMON_RUNTIME_PATH")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|home| std::path::PathBuf::from(home).join(".zterm").join("daemon-runtime.json"))
        });
    if let Some(path) = runtime_path {
        if let Ok(raw) = std::fs::read_to_string(path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let port = val
                    .get("port")
                    .and_then(|v| v.as_u64())
                    .and_then(|p| u16::try_from(p).ok())
                    .or_else(|| {
                        val.get("baseUrl")
                            .and_then(|v| v.as_str())
                            .and_then(|u| u.rsplit(':').next())
                            .and_then(|p| p.trim_end_matches('/').parse().ok())
                    })
                    .unwrap_or(3333);
                let token = val
                    .get("localToken")
                    .or_else(|| val.get("authToken"))
                    .or_else(|| val.get("token"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                return (port, token);
            }
        }
    }
    let port = std::env::var("ZTERM_DAEMON_PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(3333);
    (port, None)
}

async fn post_clipboard_hub_item_local(
    kind: &str,
    sig: &str,
    text: Option<&str>,
    image_png_base64: Option<&str>,
) -> bool {
    use tokio::io::AsyncWriteExt as _;
    let (port, token) = resolve_local_daemon_endpoint();
    let body = serde_json::to_string(&json!({
        "kind": kind,
        "text": text,
        "imagePngBase64": image_png_base64,
        "contentHash": sig,
    }))
    .unwrap_or_default();
    if body.is_empty() {
        return false;
    }
    let mut req = format!(
        "POST /v1/clipboard-hub/items HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    if let Some(tok) = token {
        req.push_str(&format!("Authorization: Bearer {tok}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(&body);
    let Ok(Ok(mut stream)) = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::net::TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    else {
        return false;
    };
    stream.write_all(req.as_bytes()).await.is_ok()
}

fn is_recent_clipboard_echo(state: &AppState, sig: &str, current_cc: i64) -> bool {
    state.last_written_clipboard_sig.lock().unwrap().as_deref() == Some(sig)
        && *state.last_written_clipboard_change_count.lock().unwrap() == Some(current_cc)
}
fn record_clipboard_write(state: &AppState, sig: String) {
    let cc = zterm_clipboard::change_count();
    *state.last_written_clipboard_sig.lock().unwrap() = Some(sig);
    *state.last_written_clipboard_change_count.lock().unwrap() = Some(cc);
}
fn send_clipboard_data(
    tx: &OutboundWsTx,
    request_id: String,
    signature: String,
    text: Option<String>,
    image_png_base64: Option<String>,
    unchanged: Option<bool>,
) {
    let _ = tx.send(json!({
        "type": "remote-clipboard-data",
        "payload": RemoteClipboardDataPayload {
            request_id: Some(request_id),
            signature,
            text,
            image_png_base64,
            unchanged,
        },
    }));
}
pub(crate) fn resolve_media_paste_target_from_snapshots(
    stream_id: Option<&str>,
    target_id: Option<&str>,
    streams: &[PasteStreamSnapshot],
) -> Result<ResolvedMediaPasteTarget, String> {
    use media_chips::{
        clipboard_paste_target_chips, is_desktop_or_display_target_id, ClipboardPasteHotInput,
        PasteRouteAction, PasteRouteOutcome, DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
    };
    use pipeline_runtime::ontology::CompositeChip as _;
    let sid = stream_id.map(str::trim).filter(|s| !s.is_empty());
    let tid = target_id.map(str::trim).filter(|s| !s.is_empty());
    let matched_stream = sid.and_then(|id| streams.iter().find(|s| s.stream_id == id));
    let target_is_desktop = tid.is_some_and(is_desktop_or_display_target_id);
    let parsed_candidate = tid.and_then(parse_app_window_target_id).unwrap_or((0, 0));
    let focused_win = |s: &PasteStreamSnapshot| {
        (s.focused_pid > 0 && s.focused_window_id > 0).then_some((s.focused_pid, s.focused_window_id))
    };
    let (desktop_eligible, active_candidate) = match (matched_stream, sid, tid) {
        (Some(stream), Some(_), Some(t)) => {
            let desk = target_is_desktop || (stream.target_id == t && is_desktop_or_display_target_id(&stream.target_id));
            let win = stream
                .staged_slots
                .iter()
                .find(|(st, pid, _)| st == t && *pid > 0)
                .map(|&(_, pid, wid)| (pid, wid))
                .or_else(|| {
                    (stream.target_id == t && stream.encoder_target_pid > 0)
                        .then_some((stream.encoder_target_pid, stream.encoder_target_window_id))
                })
                .or_else(|| (desk || stream.target_id == t).then(|| focused_win(stream)).flatten())
                .unwrap_or((0, 0));
            (desk, win)
        }
        (Some(stream), Some(_), None) => {
            let win = (stream.focused_pid > 0)
                .then_some((stream.focused_pid, stream.focused_window_id))
                .or_else(|| stream.staged_slots.iter().find(|(_, p, _)| *p > 0).map(|&(_, p, w)| (p, w)))
                .or_else(|| (stream.encoder_target_pid > 0).then_some((stream.encoder_target_pid, stream.encoder_target_window_id)))
                .unwrap_or((0, 0));
            (false, win)
        }
        (None, Some(_), Some(_)) => {
            let active_desk = target_is_desktop
                .then(|| streams.iter().find(|s| is_desktop_or_display_target_id(&s.target_id)))
                .flatten();
            (active_desk.is_some(), active_desk.and_then(focused_win).unwrap_or((0, 0)))
        }
        (None, Some(_), None) => (false, (0, 0)),
        (_, None, Some(t)) => {
            let active_desk = target_is_desktop
                .then(|| streams.iter().find(|s| is_desktop_or_display_target_id(&s.target_id)))
                .flatten();
            let win = streams
                .iter()
                .flat_map(|s| s.staged_slots.iter())
                .find(|(st, pid, _)| st == t && *pid > 0)
                .map(|&(_, pid, wid)| (pid, wid))
                .or_else(|| active_desk.and_then(focused_win))
                .unwrap_or((0, 0));
            (active_desk.is_some(), win)
        }
        (_, None, None) => (false, (0, 0)),
    };
    match clipboard_paste_target_chips()
        .run(
            &DEFAULT_CLIPBOARD_PASTE_COLD_POLICY,
            ClipboardPasteHotInput {
                active_candidate,
                parsed_candidate,
                has_stream_id: sid.is_some(),
                stream_found: matched_stream.is_some(),
                has_target_id: tid.is_some(),
                target_is_desktop,
                desktop_eligible,
            },
        )
        .map_err(|e| e.to_string())?
    {
        PasteRouteOutcome::DesktopOrCurrentFocus => Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus),
        PasteRouteOutcome::AppWindow { pid, window_id, verify_os_window } => {
            Ok(ResolvedMediaPasteTarget::AppWindow { pid, window_id, verify_os_window })
        }
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectTargetNotInStream) => {
            Err(format!("remote-window target '{}' is not active in stream '{}'", tid.unwrap_or(""), sid.unwrap_or("")))
        }
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectStreamNotActive) => {
            Err(format!("remote-window stream '{}' is not active", sid.unwrap_or("")))
        }
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectDesktopTargetNotActive) => {
            Err(format!("desktop stream target '{}' is not active", tid.unwrap_or("")))
        }
        PasteRouteOutcome::Rejected(_) => {
            Err(format!("remote-window target '{}' is not active", tid.unwrap_or("")))
        }
    }
}

fn resolve_media_paste_target(
    stream_id: Option<&str>,
    target_id: Option<&str>,
    active_streams: &HashMap<String, ActiveStreamOwner>,
) -> Result<ResolvedMediaPasteTarget, String> {
    let snapshots: Vec<PasteStreamSnapshot> = active_streams
        .iter()
        .map(|(sid, owner)| PasteStreamSnapshot {
            stream_id: sid.clone(),
            target_id: owner.target_id.clone(),
            focused_pid: owner.focused_pid,
            focused_window_id: owner.focused_window_id,
            encoder_target_pid: owner.encoder_key.target_pid,
            encoder_target_window_id: owner.encoder_key.target_window_id,
            staged_slots: owner.staged_slots.iter().map(|s| (s.target_id.clone(), s.pid, s.window_id)).collect(),
        })
        .collect();
    resolve_media_paste_target_from_snapshots(stream_id, target_id, &snapshots)
}

fn foreground_pid_is_lock_screen(pid: i32) -> bool {
    #[cfg(target_os = "macos")]
    {
        zterm_input::process_path_for_pid(pid)
            .as_deref()
            .is_some_and(ontology::is_lock_screen_process_path)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = pid;
        false
    }
}

fn build_remote_clipboard_paste_queued_envelope(
    request_id: Option<&str>,
    reason: &str,
    message: String,
) -> Value {
    let mut payload = json!({
        "ok": true,
        "queued": true,
        "reason": reason,
        "message": message,
    });
    if let Some(req_id) = request_id {
        payload["requestId"] = json!(req_id);
    }
    json!({ "type": "remote-clipboard-paste-result", "payload": payload })
}

fn emit_remote_clipboard_paste_queued(
    out_tx: &OutboundWsTx,
    request_id: Option<&str>,
    reason: &str,
    message: String,
) {
    let _ = out_tx.send(build_remote_clipboard_paste_queued_envelope(
        request_id, reason, message,
    ));
}

fn spawn_deferred_paste_worker(rt: &tokio::runtime::Handle, state: Arc<AppState>) {
    if state
        .deferred_paste_worker_active
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let worker_rt = rt.clone();
    rt.spawn(async move {
        loop {
            tokio::time::sleep(encoder_pool::DEFERRED_PASTE_POLL_INTERVAL).await;
            let (pruned, is_empty) = state
                .deferred_paste_queue
                .lock()
                .map(|mut q| {
                    let pruned =
                        encoder_pool::prune_expired_deferred_paste_jobs(&mut q, std::time::Instant::now());
                    (pruned, q.is_empty())
                })
                .unwrap_or((0, true));
            if pruned > 0 {
                tracing::warn!(pruned, "dropped expired deferred remote-clipboard-paste jobs");
            }
            if is_empty {
                state
                    .deferred_paste_worker_active
                    .store(false, Ordering::Release);
                let still_empty = state
                    .deferred_paste_queue
                    .lock()
                    .map(|q| q.is_empty())
                    .unwrap_or(true);
                if still_empty
                    || state
                        .deferred_paste_worker_active
                        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                        .is_err()
                {
                    break;
                }
                continue;
            }
            let tick_state = Arc::clone(&state);
            let tick_rt = worker_rt.clone();
            let _ = tokio::task::spawn_blocking(move || {
                use base64::Engine as _;
                if let Some((fp, _)) = zterm_input::frontmost_focused_window() {
                    if foreground_pid_is_lock_screen(fp) {
                        return;
                    }
                }
                let next_job = tick_state
                    .deferred_paste_queue
                    .lock()
                    .ok()
                    .and_then(|mut q| q.pop_front());
                let Some(mut job) = next_job else {
                    return;
                };
                let target_alive = zterm_input::is_window_alive(job.window_id)
                    || zterm_input::ensure_window_capturable(job.pid, job.window_id).is_some();
                if !target_alive {
                    tracing::warn!(
                        request_id = ?job.request_id,
                        pid = job.pid,
                        window_id = job.window_id,
                        "dropping deferred remote-clipboard-paste because target window closed"
                    );
                    return;
                }
                let image_b64 = match (&job.image_b64, &job.image_path) {
                    (Some(b64), _) => Some(b64.clone()),
                    (None, Some(path)) => match std::fs::read(path) {
                        Ok(bytes) => Some(base64::engine::general_purpose::STANDARD.encode(&bytes)),
                        Err(err) => {
                            tracing::warn!(
                                request_id = ?job.request_id,
                                image_path = %path,
                                error = %err,
                                "dropping deferred remote-clipboard-paste because imagePath is unreadable"
                            );
                            return;
                        }
                    },
                    (None, None) => None,
                };
                if let Some(ref b64) = image_b64 {
                    let sig = zterm_clipboard::image_signature(b64);
                    match zterm_clipboard::write_png_base64(b64) {
                        Ok(true) => record_clipboard_write(&tick_state, sig),
                        Ok(false) => {
                            tracing::warn!(request_id = ?job.request_id, "deferred clipboard write returned false");
                        }
                        Err(err) => {
                            tracing::warn!(request_id = ?job.request_id, error = %err, "deferred clipboard write failed");
                        }
                    }
                }
                let (paste_lease_gen, _) =
                    input_dispatch::acquire_transient_app_focus_blocking(job.pid, job.window_id, true, true);
                let _ = zterm_input::focus_remembered_input_box(job.pid, job.window_id);
                std::thread::sleep(std::time::Duration::from_millis(80));
                let mut actual_frontmost = zterm_input::frontmost_focused_window();
                let mismatch = actual_frontmost.is_some_and(|(fp, _)| fp != job.pid)
                    || actual_frontmost.is_none();
                if mismatch {
                    let _ = zterm_input::focus_specific_window(job.pid, job.window_id);
                    let _ = zterm_input::focus_remembered_input_box(job.pid, job.window_id);
                    std::thread::sleep(std::time::Duration::from_millis(60));
                    actual_frontmost = zterm_input::frontmost_focused_window();
                }
                let focused = actual_frontmost.is_some_and(|(fp, _)| fp == job.pid);
                if !focused {
                    input_dispatch::schedule_transient_app_focus_release_on(
                        &tick_rt,
                        paste_lease_gen,
                        crate::ontology::TransientFocusReleaseKind::ImmediateErrorCleanup,
                    );
                    let still_locked = actual_frontmost
                        .map(|(fp, _)| foreground_pid_is_lock_screen(fp))
                        .unwrap_or(false);
                    if !still_locked {
                        job.unlocked_attempts = job.unlocked_attempts.saturating_add(1);
                    }
                    if job.unlocked_attempts < encoder_pool::DEFERRED_PASTE_MAX_UNLOCKED_ATTEMPTS {
                        let _ = tick_state
                            .deferred_paste_queue
                            .lock()
                            .map(|mut q| encoder_pool::enqueue_deferred_paste_job(&mut q, job));
                    } else {
                        tracing::warn!(
                            request_id = ?job.request_id,
                            pid = job.pid,
                            window_id = job.window_id,
                            attempts = job.unlocked_attempts,
                            "dropping deferred remote-clipboard-paste after exhausting unlocked retries"
                        );
                    }
                    return;
                }
                let (done_tx, done_rx) = std::sync::mpsc::sync_channel::<()>(1);
                let has_image = image_b64.is_some();
                if !has_image {
                    if let Some(txt) = job.text.clone() {
                        let release_handle = tick_rt.clone();
                        tick_state.input.inject_ordered(
                            zterm_protocol::RemoteWindowInputEvent::Key {
                                phase: "down".to_string(),
                                key: txt.clone(),
                                code: String::new(),
                                text: Some(txt),
                                hardware_keycode: None,
                                repeat: None,
                                shift_key: None,
                                alt_key: None,
                                ctrl_key: None,
                                meta_key: None,
                            },
                            move || {
                                let _ = done_tx.send(());
                                input_dispatch::schedule_transient_app_focus_release_on(
                                    &release_handle,
                                    paste_lease_gen,
                                    crate::ontology::TransientFocusReleaseKind::ExplicitPaste,
                                );
                            },
                        );
                        let _ = done_rx.recv_timeout(std::time::Duration::from_secs(2));
                        tracing::info!(
                            request_id = ?job.request_id,
                            pid = job.pid,
                            window_id = job.window_id,
                            attempts = job.unlocked_attempts + 1,
                            "deferred remote-clipboard-paste delivered after retry"
                        );
                        return;
                    }
                }
                let use_ctrl = job.use_ctrl_paste;
                for (phase, sleep_after) in [("down", true), ("up", false)] {
                    let ev = zterm_protocol::RemoteWindowInputEvent::Key {
                        phase: phase.to_string(),
                        key: "v".to_string(),
                        code: "KeyV".to_string(),
                        text: None,
                        hardware_keycode: None,
                        repeat: None,
                        shift_key: Some(false),
                        alt_key: Some(false),
                        ctrl_key: Some(use_ctrl),
                        meta_key: Some(!use_ctrl),
                    };
                    if phase == "up" {
                        let release_handle = tick_rt.clone();
                        let done_tx_up = done_tx.clone();
                        tick_state.input.inject_ordered(ev, move || {
                            let _ = done_tx_up.send(());
                            input_dispatch::schedule_transient_app_focus_release_on(
                                &release_handle,
                                paste_lease_gen,
                                crate::ontology::TransientFocusReleaseKind::ExplicitPaste,
                            );
                        });
                    } else {
                        tick_state.input.inject(ev);
                    }
                    if sleep_after {
                        std::thread::sleep(std::time::Duration::from_millis(25));
                    }
                }
                let _ = done_rx.recv_timeout(std::time::Duration::from_secs(2));
                tracing::info!(
                    request_id = ?job.request_id,
                    pid = job.pid,
                    window_id = job.window_id,
                    attempts = job.unlocked_attempts + 1,
                    "deferred remote-clipboard-paste delivered after retry"
                );
            })
            .await;
        }
    });
}

fn emit_remote_clipboard_paste_result(
    out_tx: &OutboundWsTx,
    request_id: Option<&str>,
    ok: bool,
    message: Option<String>,
) {
    let mut payload = json!({ "ok": ok });
    if let Some(req_id) = request_id {
        payload["requestId"] = json!(req_id);
    }
    if let Some(msg) = message {
        payload["message"] = json!(msg);
    }
    let _ = out_tx.send(json!({ "type": "remote-clipboard-paste-result", "payload": payload }));
}

#[cfg(test)]
mod paste_target_tests {
    use super::*;
    #[test]
    fn host_paste_shortcut_forces_ctrl_v_on_non_macos() {
        assert!(decide_host_paste_use_ctrl(false, false));
        assert!(decide_host_paste_use_ctrl(false, true));
        assert!(decide_host_paste_use_ctrl(true, true));
        assert!(!decide_host_paste_use_ctrl(true, false));
    }
    #[test]
    fn direct_capture_and_desktop_stage_switch_tables() {
        // Windows direct single-window stream: staged_slots is empty, encoder_key matches (pid, wid).
        assert!(decide_target_already_in_capture(false, false, true));
        assert!(decide_target_already_in_capture(true, false, true));
        // Staged/atlas stream requires both requested_windows and staged_slots match.
        assert!(decide_target_already_in_capture(true, true, false));
        assert!(!decide_target_already_in_capture(true, false, false));
        assert!(!decide_target_already_in_capture(false, true, false));
        assert!(!decide_target_already_in_capture(false, false, false));
        // DesktopStageManager sourceRect hot-switch is disabled for Windows single-window streams.
        assert!(!decide_desktop_stage_switch_eligible(true, true, true));
        assert!(decide_desktop_stage_switch_eligible(true, false, true));
        assert!(!decide_desktop_stage_switch_eligible(false, false, true));
        assert!(!decide_desktop_stage_switch_eligible(true, false, false));
    }
    #[test]
    fn rejects_inactive_stream_and_mismatched_target() {
        let streams = vec![PasteStreamSnapshot {
            stream_id: "rw-1".to_string(),
            target_id: "app-window:42:100".to_string(),
            focused_pid: 42,
            focused_window_id: 100,
            encoder_target_pid: 42,
            encoder_target_window_id: 100,
            staged_slots: vec![("app-window:42:100".to_string(), 42, 100)],
        }];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(Some("rw-1"), Some("app-window:42:100"), &streams),
            Ok(ResolvedMediaPasteTarget::AppWindow { pid: 42, window_id: 100, verify_os_window: false })
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(Some("rw-1"), None, &streams),
            Ok(ResolvedMediaPasteTarget::AppWindow { pid: 42, window_id: 100, verify_os_window: false })
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(Some("rw-stale"), Some("app-window:55:202"), &streams),
            Ok(ResolvedMediaPasteTarget::AppWindow { pid: 55, window_id: 202, verify_os_window: true })
        );
        assert!(resolve_media_paste_target_from_snapshots(Some("rw-stale"), Some("desktop:main"), &streams).is_err());
        assert!(resolve_media_paste_target_from_snapshots(Some("rw-stale"), Some("app-window:0:display:virtual:800x1000"), &streams).is_err());
        assert!(resolve_media_paste_target_from_snapshots(Some("rw-1"), Some("unknown-slot"), &streams).is_err());

        let vdisp_streams = vec![PasteStreamSnapshot {
            stream_id: "rw-vdisp".to_string(),
            target_id: "app-window:0:display:virtual:800x1000".to_string(),
            focused_pid: 0,
            focused_window_id: 0,
            encoder_target_pid: 0,
            encoder_target_window_id: 0,
            staged_slots: vec![],
        }];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-vdisp"),
                Some("app-window:0:display:virtual:800x1000"),
                &vdisp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                None,
                Some("app-window:0:display:virtual:800x1000"),
                &vdisp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-old"),
                Some("app-window:0:display:virtual:800x1000"),
                &vdisp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );

        let disp_streams = vec![PasteStreamSnapshot {
            stream_id: "rw-disp".to_string(),
            target_id: "app-window:0:display:1".to_string(),
            focused_pid: 0,
            focused_window_id: 0,
            encoder_target_pid: 0,
            encoder_target_window_id: 0,
            staged_slots: vec![],
        }];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-disp"),
                Some("app-window:0:display:1"),
                &disp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );

        let focused_vdisp_streams = vec![PasteStreamSnapshot {
            stream_id: "rw-vdisp-focused".to_string(),
            target_id: "app-window:0:display:virtual:800x1000".to_string(),
            focused_pid: 57776,
            focused_window_id: 1836840,
            encoder_target_pid: 0,
            encoder_target_window_id: 0,
            staged_slots: vec![],
        }];
        let expected_app = Ok(ResolvedMediaPasteTarget::AppWindow {
            pid: 57776,
            window_id: 1836840,
            verify_os_window: false,
        });
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-vdisp-focused"),
                Some("app-window:0:display:virtual:800x1000"),
                &focused_vdisp_streams,
            ),
            expected_app
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                None,
                Some("app-window:0:display:virtual:800x1000"),
                &focused_vdisp_streams,
            ),
            expected_app
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-old"),
                Some("app-window:0:display:virtual:800x1000"),
                &focused_vdisp_streams,
            ),
            expected_app
        );
    }

    #[test]
    fn untargeted_paste_keeps_current_os_focus_instead_of_hijacking_phone_stream() {
        let streams = vec![
            PasteStreamSnapshot {
                stream_id: "rw-phone".to_string(),
                target_id: "app-window:4064:9617".to_string(),
                focused_pid: 4064,
                focused_window_id: 9617,
                encoder_target_pid: 4064,
                encoder_target_window_id: 9617,
                staged_slots: vec![("app-window:4064:9617".to_string(), 4064, 9617)],
            },
            PasteStreamSnapshot {
                stream_id: "rw-mac-desktop".to_string(),
                target_id: "app-window:0:display:4".to_string(),
                focused_pid: 0,
                focused_window_id: 0,
                encoder_target_pid: 0,
                encoder_target_window_id: 0,
                staged_slots: vec![],
            },
        ];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(None, None, &streams),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-phone"),
                Some("app-window:4064:9617"),
                &streams,
            ),
            Ok(ResolvedMediaPasteTarget::AppWindow {
                pid: 4064,
                window_id: 9617,
                verify_os_window: false,
            })
        );
    }

    #[test]
    fn encoder_group_kind_table_covers_all_variants() {
        assert_eq!(classify_encoder_group_kind(true, false), "display");
        assert_eq!(classify_encoder_group_kind(true, true), "display");
        assert_eq!(classify_encoder_group_kind(false, true), "app-group");
        assert_eq!(classify_encoder_group_kind(false, false), "standalone-app");
    }

    #[test]
    fn quality_keyframe_trigger_snaps_on_resume_or_preview_promotion() {
        assert_eq!(
            resolve_quality_keyframe_op(true, 150_000, 1, 8_000_000, 60, false),
            QualityKeyframeOp::ForceKeyframe
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 800_000, 8, 8_000_000, 60, false),
            QualityKeyframeOp::ForceKeyframe
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 8_000_000, 60, 800_000, 8, false),
            QualityKeyframeOp::KeepGop
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 8_000_000, 60, 8_000_000, 60, false),
            QualityKeyframeOp::KeepGop
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 150_000, 1, 800_000, 8, true),
            QualityKeyframeOp::KeepGop
        );
    }

    #[test]
    fn deferred_paste_queue_bounds_capacity_and_prunes_expired_and_poison_jobs() {
        let mut q = std::collections::VecDeque::new();
        let now = std::time::Instant::now();
        for i in 0..10 {
            let len = encoder_pool::enqueue_deferred_paste_job(
                &mut q,
                encoder_pool::DeferredPasteJob {
                    request_id: Some(format!("req-{i}")),
                    pid: 100,
                    window_id: 200,
                    use_ctrl_paste: false,
                    image_path: Some(format!("/tmp/img-{i}.png")),
                    image_b64: None,
                    text: None,
                    enqueued_at: now,
                    unlocked_attempts: 0,
                    reason: ontology::PasteFocusMismatchDisposition::QueueScreenLocked,
                },
            );
            assert!(len <= encoder_pool::DEFERRED_PASTE_MAX_ITEMS);
        }
        assert_eq!(q.len(), encoder_pool::DEFERRED_PASTE_MAX_ITEMS);
        assert_eq!(q.front().and_then(|j| j.request_id.as_deref()), Some("req-2"));

        q.front_mut().unwrap().unlocked_attempts = encoder_pool::DEFERRED_PASTE_MAX_UNLOCKED_ATTEMPTS;
        let pruned_poison = encoder_pool::prune_expired_deferred_paste_jobs(&mut q, now);
        assert_eq!(pruned_poison, 1);

        let after_ttl = now + encoder_pool::DEFERRED_PASTE_TTL + std::time::Duration::from_secs(1);
        let pruned_ttl = encoder_pool::prune_expired_deferred_paste_jobs(&mut q, after_ttl);
        assert_eq!(pruned_ttl, encoder_pool::DEFERRED_PASTE_MAX_ITEMS - 1);
        assert!(q.is_empty());

        let env = build_remote_clipboard_paste_queued_envelope(
            Some("req-queued-1"),
            "host_screen_locked",
            "locked".to_string(),
        );
        assert_eq!(env["type"], "remote-clipboard-paste-result");
        assert_eq!(env["payload"]["ok"], true);
        assert_eq!(env["payload"]["queued"], true);
        assert_eq!(env["payload"]["reason"], "host_screen_locked");
        assert_eq!(env["payload"]["requestId"], "req-queued-1");
    }

    #[test]
    fn normalize_virtual_display_stage_target_dims_enforces_even_bounds() {
        assert_eq!(normalize_virtual_display_stage_target_dims(500.0, 600.0), Some((500, 600)));
        assert_eq!(normalize_virtual_display_stage_target_dims(501.4, 601.2), Some((500, 600)));
        assert_eq!(normalize_virtual_display_stage_target_dims(240.0, 288.0), Some((320, 320)));
        assert_eq!(normalize_virtual_display_stage_target_dims(4096.0, 4096.0), None);
        assert_eq!(normalize_virtual_display_stage_target_dims(f64::NAN, 600.0), None);
    }
}

pub(crate) fn normalize_virtual_display_stage_target_dims(width: f64, height: f64) -> Option<(u32, u32)> {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return None;
    }
    let target_w = (width.round() as u32).clamp(320, 4096) & !1;
    let target_h = (height.round() as u32).clamp(320, 4096) & !1;
    virtual_display::valid_virtual_display_size(target_w, target_h).then_some((target_w, target_h))
}
