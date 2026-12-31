//! OS IO shell managing default privacy screen curtain and global host local
//! speaker mute during active remote streaming sessions.
//!
//! Policy evaluation delegates strictly to `crate::stream_privacy_policy`.

use crate::stream_privacy_policy::{
    decide_stream_privacy_control, DEFAULT_MUTE_LOCAL_AUDIO_ENABLED,
    DEFAULT_PRIVACY_SCREEN_ENABLED,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostPrivacyPrefs {
    #[serde(default = "default_true")]
    pub privacy_screen: bool,
    #[serde(default = "default_true")]
    pub mute_local_audio: bool,
}

fn default_true() -> bool {
    true
}

impl Default for HostPrivacyPrefs {
    fn default() -> Self {
        Self {
            privacy_screen: DEFAULT_PRIVACY_SCREEN_ENABLED,
            mute_local_audio: DEFAULT_MUTE_LOCAL_AUDIO_ENABLED,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct HostPrivacySnapshot {
    pub privacy_screen: bool,
    pub mute_local_audio: bool,
    pub privacy_curtain_active: bool,
    pub local_audio_muted: bool,
}

struct InnerState {
    prefs: HostPrivacyPrefs,
    audio_route_mute_leases: HashMap<u64, bool>,
    curtain_active: bool,
    local_audio_muted: bool,
}

fn aggregate_audio_route_mute_leases(leases: &HashMap<u64, bool>) -> Option<bool> {
    if leases.is_empty() {
        None
    } else {
        Some(leases.values().any(|&mute| mute))
    }
}

pub struct HostPrivacyAudioManager {
    inner: Mutex<InnerState>,
}

fn zterm_config_dir() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("HOME").ok().filter(|s| !s.trim().is_empty()))?;
    Some(PathBuf::from(home).join(".zterm"))
}

fn prefs_file_path() -> Option<PathBuf> {
    Some(zterm_config_dir()?.join("host-privacy.json"))
}

fn audio_restore_marker_path() -> Option<PathBuf> {
    Some(zterm_config_dir()?.join("host-audio-mute-restore.json"))
}

fn load_prefs() -> HostPrivacyPrefs {
    let Some(path) = prefs_file_path() else {
        return HostPrivacyPrefs::default();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return HostPrivacyPrefs::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_prefs(prefs: HostPrivacyPrefs) {
    let Some(path) = prefs_file_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(encoded) = serde_json::to_string_pretty(&prefs) {
        let _ = std::fs::write(&path, encoded);
    }
}

fn write_audio_restore_marker() {
    let Some(path) = audio_restore_marker_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, r#"{"mutedByZterm":true}"#);
}

fn clear_audio_restore_marker() {
    if let Some(path) = audio_restore_marker_path() {
        let _ = std::fs::remove_file(&path);
    }
}

fn recover_crashed_audio_mute() {
    let Some(path) = audio_restore_marker_path() else {
        return;
    };
    if path.exists() {
        tracing::info!("recovering local audio mute left by previous zterm-media-rs session");
        zterm_capture_vt::set_local_audio_muted(false);
        let _ = std::fs::remove_file(&path);
    }
}

impl HostPrivacyAudioManager {
    pub fn new() -> Self {
        recover_crashed_audio_mute();
        let prefs = load_prefs();
        Self {
            inner: Mutex::new(InnerState {
                prefs,
                audio_route_mute_leases: HashMap::new(),
                curtain_active: false,
                local_audio_muted: false,
            }),
        }
    }

    pub fn snapshot(&self) -> HostPrivacySnapshot {
        let guard = self.inner.lock().unwrap();
        HostPrivacySnapshot {
            privacy_screen: guard.prefs.privacy_screen,
            mute_local_audio: guard.prefs.mute_local_audio,
            privacy_curtain_active: guard.curtain_active,
            local_audio_muted: guard.local_audio_muted,
        }
    }

    pub fn update_prefs(
        &self,
        privacy_screen: Option<bool>,
        mute_local_audio: Option<bool>,
        active_stream_count: usize,
    ) -> HostPrivacySnapshot {
        let prefs = {
            let mut guard = self.inner.lock().unwrap();
            if let Some(p) = privacy_screen {
                guard.prefs.privacy_screen = p;
            }
            if let Some(m) = mute_local_audio {
                guard.prefs.mute_local_audio = m;
            }
            guard.prefs
        };
        save_prefs(prefs);
        self.reconcile(active_stream_count)
    }

    pub fn set_audio_route_mute_lease(
        &self,
        conn_id: u64,
        mute_override: Option<bool>,
        active_stream_count: usize,
    ) -> HostPrivacySnapshot {
        {
            let mut guard = self.inner.lock().unwrap();
            match mute_override {
                Some(mute) => {
                    guard.audio_route_mute_leases.insert(conn_id, mute);
                }
                None => {
                    guard.audio_route_mute_leases.remove(&conn_id);
                }
            }
        }
        self.reconcile(active_stream_count)
    }

    pub fn clear_audio_route_mute_lease(
        &self,
        conn_id: u64,
        active_stream_count: usize,
    ) -> HostPrivacySnapshot {
        self.set_audio_route_mute_lease(conn_id, None, active_stream_count)
    }

    fn reconcile_locked(
        guard: &mut InnerState,
        active_stream_count: usize,
        has_physical_display: bool,
    ) -> (Option<bool>, Option<bool>, HostPrivacySnapshot) {
        if active_stream_count == 0 {
            guard.audio_route_mute_leases.clear();
        }
        let effective_mute_pref = aggregate_audio_route_mute_leases(&guard.audio_route_mute_leases)
            .unwrap_or(guard.prefs.mute_local_audio);
        let word = decide_stream_privacy_control(
            active_stream_count,
            guard.prefs.privacy_screen,
            effective_mute_pref,
            has_physical_display,
        );
        let curtain_delta = (word.privacy_curtain_active != guard.curtain_active)
            .then_some(word.privacy_curtain_active);
        let mute_delta = (word.local_audio_muted != guard.local_audio_muted)
            .then_some(word.local_audio_muted);
        guard.curtain_active = word.privacy_curtain_active;
        guard.local_audio_muted = word.local_audio_muted;
        let snap = HostPrivacySnapshot {
            privacy_screen: guard.prefs.privacy_screen,
            mute_local_audio: guard.prefs.mute_local_audio,
            privacy_curtain_active: guard.curtain_active,
            local_audio_muted: guard.local_audio_muted,
        };
        (curtain_delta, mute_delta, snap)
    }

    pub fn reconcile(&self, active_stream_count: usize) -> HostPrivacySnapshot {
        let has_physical_display = cfg!(any(target_os = "macos", target_os = "windows"));
        let (curtain_delta, mute_delta, snap) = {
            let mut guard = self.inner.lock().unwrap();
            Self::reconcile_locked(&mut guard, active_stream_count, has_physical_display)
        };
        if let Some(active) = curtain_delta {
            tracing::info!(active, active_stream_count, "updated host privacy screen curtain");
            zterm_capture_vt::set_privacy_screen_active(active);
        }
        if let Some(muted) = mute_delta {
            if muted {
                write_audio_restore_marker();
            }
            tracing::info!(muted, active_stream_count, "updated host local audio mute");
            zterm_capture_vt::set_local_audio_muted(muted);
            if !muted {
                clear_audio_restore_marker();
            }
        }
        snap
    }

    pub fn force_release(&self) {
        let (was_curtain, was_muted) = {
            let mut guard = self.inner.lock().unwrap();
            let prev = (guard.curtain_active, guard.local_audio_muted);
            guard.audio_route_mute_leases.clear();
            guard.curtain_active = false;
            guard.local_audio_muted = false;
            prev
        };
        if was_curtain {
            zterm_capture_vt::set_privacy_screen_active(false);
        }
        if was_muted {
            zterm_capture_vt::set_local_audio_muted(false);
            clear_audio_restore_marker();
        }
    }
}

async fn count_manual_active_streams(
    state: &std::sync::Arc<crate::encoder_pool::AppState>,
) -> usize {
    state
        .active_streams
        .lock()
        .await
        .values()
        .filter(|a| a.manual_connect)
        .count()
}

pub(crate) async fn reconcile_state(state: &std::sync::Arc<crate::encoder_pool::AppState>) {
    let count = count_manual_active_streams(state).await;
    state.privacy_audio.reconcile(count);
}

pub(crate) async fn on_ws_disconnect(
    state: &std::sync::Arc<crate::encoder_pool::AppState>,
    conn_id: u64,
) {
    let count = count_manual_active_streams(state).await;
    state.privacy_audio.clear_audio_route_mute_lease(conn_id, count);
}

pub(crate) fn snapshot_json(snap: HostPrivacySnapshot) -> serde_json::Value {
    serde_json::json!({
        "privacyScreen": snap.privacy_screen,
        "muteLocalAudio": snap.mute_local_audio,
        "privacyCurtainActive": snap.privacy_curtain_active,
        "localAudioMuted": snap.local_audio_muted,
    })
}

pub(crate) async fn set_host_privacy_http(
    headers: axum::http::HeaderMap,
    axum::extract::State(state): axum::extract::State<std::sync::Arc<crate::encoder_pool::AppState>>,
    axum::Json(body): axum::Json<serde_json::Value>,
) -> impl axum::response::IntoResponse {
    if let Some(expected) = state.ipc_token.as_deref() {
        let provided = headers
            .get("x-zterm-ipc-token")
            .and_then(|v| v.to_str().ok());
        if provided != Some(expected) {
            return (
                axum::http::StatusCode::UNAUTHORIZED,
                axum::Json(serde_json::json!({ "ok": false, "error": "unauthorized" })),
            );
        }
    }
    let privacy = body.get("privacyScreen").and_then(serde_json::Value::as_bool);
    let mute = body.get("muteLocalAudio").and_then(serde_json::Value::as_bool);
    let count = count_manual_active_streams(&state).await;
    let snap = state.privacy_audio.update_prefs(privacy, mute, count);
    state.stream_control_revision.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    (
        axum::http::StatusCode::OK,
        axum::Json(serde_json::json!({
            "ok": true,
            "privacyScreen": snap.privacy_screen,
            "muteLocalAudio": snap.mute_local_audio,
            "privacyCurtainActive": snap.privacy_curtain_active,
            "localAudioMuted": snap.local_audio_muted,
        })),
    )
}

pub(crate) async fn handle_host_privacy_ws_if_matching(
    msg_type: &str,
    msg: &serde_json::Value,
    state: &std::sync::Arc<crate::encoder_pool::AppState>,
    out_tx: &crate::encoder_pool::OutboundWsTx,
) {
    if msg_type != "remote-window-host-privacy-set" {
        return;
    }
    let payload = msg.get("payload").unwrap_or(msg);
    let privacy = payload.get("privacyScreen").and_then(serde_json::Value::as_bool);
    let mute = payload.get("muteLocalAudio").and_then(serde_json::Value::as_bool);
    let count = count_manual_active_streams(state).await;
    let snap = state.privacy_audio.update_prefs(privacy, mute, count);
    state.stream_control_revision.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let cached_cat = state
        .targets_cache
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|(_, val)| std::sync::Arc::clone(val)));
    let active_groups = crate::collect_active_encoder_groups(
        state,
        cached_cat
            .as_ref()
            .and_then(|v| v.get("windows"))
            .and_then(serde_json::Value::as_array)
            .map(Vec::as_slice),
    )
    .await;
    let stream_control =
        crate::host_stream_control::snapshot_host_stream_control(state, &active_groups).await;
    let mut payload_val = snapshot_json(snap);
    if let Some(obj) = payload_val.as_object_mut() {
        obj.insert("streamControl".to_string(), stream_control);
    }
    crate::encoder_pool::broadcast_control_frame(
        state,
        out_tx,
        serde_json::json!({
            "type": "remote-window-host-privacy-state",
            "payload": payload_val,
        }),
    )
    .await;
}

pub(crate) fn run_with_platform_main_loop<F>(fut: F) -> anyhow::Result<()>
where
    F: std::future::Future<Output = anyhow::Result<()>> + Send + 'static,
{
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel::<anyhow::Result<()>>();
        let handle = std::thread::Builder::new()
            .name("zterm-tokio-main".into())
            .spawn(move || {
                let res = tokio::runtime::Builder::new_multi_thread()
                    .enable_all()
                    .build()
                    .map_err(anyhow::Error::from)
                    .and_then(|rt| rt.block_on(fut));
                zterm_capture_vt::stop_macos_main_loop();
                let _ = tx.send(res);
            })?;
        zterm_capture_vt::run_macos_main_loop();
        let _ = handle.join();
        return rx.recv().unwrap_or(Ok(()));
    }
    #[cfg(not(target_os = "macos"))]
    {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()?
            .block_on(fut)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_manager(mute_local_audio_pref: bool) -> HostPrivacyAudioManager {
        HostPrivacyAudioManager {
            inner: Mutex::new(InnerState {
                prefs: HostPrivacyPrefs {
                    privacy_screen: false,
                    mute_local_audio: mute_local_audio_pref,
                },
                audio_route_mute_leases: HashMap::new(),
                curtain_active: false,
                local_audio_muted: false,
            }),
        }
    }

    #[test]
    fn audio_route_mute_leases_aggregate_privacy_first_and_release_per_conn() {
        let mgr = test_manager(false);
        let apply = |mgr: &HostPrivacyAudioManager,
                     conn_id: u64,
                     mute_override: Option<bool>,
                     active: usize| {
            let mut guard = mgr.inner.lock().unwrap();
            match mute_override {
                Some(m) => {
                    guard.audio_route_mute_leases.insert(conn_id, m);
                }
                None => {
                    guard.audio_route_mute_leases.remove(&conn_id);
                }
            }
            HostPrivacyAudioManager::reconcile_locked(&mut guard, active, false).2
        };

        // Conn 1 requests remote-mute-host -> muted without touching persisted pref.
        let s1 = apply(&mgr, 1, Some(true), 2);
        assert!(s1.local_audio_muted);
        assert!(!s1.mute_local_audio);

        // Conn 2 requests both (unmuted) while Conn 1 holds mute -> stays muted (privacy-first).
        let s2 = apply(&mgr, 2, Some(false), 2);
        assert!(s2.local_audio_muted);
        assert!(!s2.mute_local_audio);

        // Conn 1 disconnects -> Conn 2 lease (false) wins -> unmuted.
        let s3 = apply(&mgr, 1, None, 1);
        assert!(!s3.local_audio_muted);

        // Persisted pref=true case: explicit unmute lease overrides until last lease releases.
        let mgr_pref_muted = test_manager(true);
        assert!(!apply(&mgr_pref_muted, 10, Some(false), 2).local_audio_muted);
        assert!(apply(&mgr_pref_muted, 11, Some(true), 2).local_audio_muted);
        assert!(!apply(&mgr_pref_muted, 11, None, 2).local_audio_muted);
        assert!(apply(&mgr_pref_muted, 10, None, 1).local_audio_muted);
        assert!(!apply(&mgr_pref_muted, 99, None, 0).local_audio_muted);
    }
}
