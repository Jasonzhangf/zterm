pub(crate) use crate::encoder_pool_policy::*;
use crate::virtual_stage::DesktopStageManager;
use pipeline_runtime::operators::{arith, cmp, mux};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use tokio::sync::Mutex;
use zterm_capture_vt::CaptureVtSession;
use crate::virtual_display::VirtualDisplayLease;
use zterm_input::InputExecutor;
use zterm_virtual_mic::VirtualMicManager;
use zterm_webrtc::WebRtcStreamSession;

pub(crate) const RELAY_MAX_BITRATE_BPS: u32 = 150_000_000;
pub(crate) const MIN_ENCODER_BITRATE_BPS: u32 = 500_000;
/// Sentinel `target_pid` for the unified rectangular multi-APP / multi-window Stage Atlas encoder.
pub(crate) const STAGE_ATLAS_PID: i32 = -1;
/// Sentinel `target_pid` for the shared virtual stage display encoder so live virtual display
/// resolution swaps (`make-before-break` new `display_id`) never break encoder sharing identity.
pub(crate) const VIRTUAL_DISPLAY_ENCODER_PID: i32 = -12;
const DEFAULT_HOST_MAX_UPLINK_MBPS: u32 = 200;
/// Default concurrent distinct hardware encoders per Host (e.g. 1x 4K desktop + 7x distinct APPs on macOS/Windows).
/// Clients watching the SAME target/APP ALWAYS share 1 push encoder (unlimited subscribers).
#[cfg(target_os = "linux")]
const DEFAULT_HOST_MAX_ENCODERS: usize = 4;
#[cfg(not(target_os = "linux"))]
const DEFAULT_HOST_MAX_ENCODERS: usize = 8;

pub(crate) fn host_max_encoders() -> usize {
    std::env::var("ZTERM_MAX_ENCODERS")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .map(|v| v.clamp(1, 8))
        .unwrap_or(DEFAULT_HOST_MAX_ENCODERS)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReservationError {
    Capacity(usize),
    Policy(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum EncodingTier {
    Low,
    Mid,
    High,
}

impl EncodingTier {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            EncodingTier::Low => "low",
            EncodingTier::Mid => "mid",
            EncodingTier::High => "high",
        }
    }
}

pub(crate) fn host_max_uplink_mbps() -> u32 {
    std::env::var("ZTERM_HOST_MAX_UPLINK_MBPS")
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .map(|v| v.clamp(4, 200))
        .unwrap_or(DEFAULT_HOST_MAX_UPLINK_MBPS)
}

pub(crate) fn host_max_uplink_bps() -> u32 {
    host_max_uplink_mbps().saturating_mul(1_000_000)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum EncoderQualityLane {
    Sharp,
    Balanced,
    Smooth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum SubscriberNetworkTier {
    LanDirect,
    WanDirect,
    Relay,
}

impl SubscriberNetworkTier {
    pub(crate) fn is_lan(self) -> bool {
        matches!(self, SubscriberNetworkTier::LanDirect)
    }

    pub(crate) fn network_class(self) -> EncoderNetworkClass {
        if self.is_lan() {
            EncoderNetworkClass::Lan
        } else {
            EncoderNetworkClass::Wan
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum EncoderNetworkClass {
    Lan,
    Wan,
}

impl EncoderNetworkClass {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            EncoderNetworkClass::Lan => "lan",
            EncoderNetworkClass::Wan => "wan",
        }
    }

    pub(crate) fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "lan" => Some(EncoderNetworkClass::Lan),
            "wan" | "relay" => Some(EncoderNetworkClass::Wan),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GlobalNetworkPriorityState {
    pub(crate) primary_network: EncoderNetworkClass,
    pub(crate) updated_at_ms: u64,
}

fn network_priority_policy_path() -> Option<std::path::PathBuf> {
    let home = std::env::var("USERPROFILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("HOME").ok().filter(|s| !s.trim().is_empty()))?;
    Some(std::path::PathBuf::from(home).join(".zterm").join("network-priority-policy.json"))
}

pub(crate) fn load_global_network_priority() -> Option<GlobalNetworkPriorityState> {
    let path = network_priority_policy_path()?;
    let raw = std::fs::read_to_string(&path).ok()?;
    let parsed: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let primary_network = parsed
        .get("primaryNetwork")
        .and_then(|v| v.as_str())
        .and_then(EncoderNetworkClass::from_wire)?;
    let updated_at_ms = parsed
        .get("updatedAtMs")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    Some(GlobalNetworkPriorityState {
        primary_network,
        updated_at_ms,
    })
}

pub(crate) fn save_global_network_priority(state: GlobalNetworkPriorityState) {
    let Some(path) = network_priority_policy_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let body = serde_json::json!({
        "schemaVersion": 1,
        "primaryNetwork": state.primary_network.as_str(),
        "updatedAtMs": state.updated_at_ms,
    });
    if let Ok(encoded) = serde_json::to_string_pretty(&body) {
        if std::fs::write(&tmp, encoded).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        } else {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

pub(crate) async fn apply_global_network_priority(
    state: &Arc<AppState>,
    primary_net: EncoderNetworkClass,
    updated_at_ms: u64,
    requester: Option<(&OutboundWsTx, &str)>,
) -> GlobalNetworkPriorityState {
    let effective_ts = if updated_at_ms > 0 {
        updated_at_ms
    } else {
        current_epoch_ms()
    };
    let (active, changed) = {
        let mut global = state.global_network_priority.lock().await;
        if let Some(current) = *global {
            if current.updated_at_ms > effective_ts {
                (current, false)
            } else {
                let next = GlobalNetworkPriorityState {
                    primary_network: primary_net,
                    updated_at_ms: effective_ts,
                };
                let changed = current.primary_network != next.primary_network
                    || current.updated_at_ms != next.updated_at_ms;
                *global = Some(next);
                (next, changed)
            }
        } else {
            let next = GlobalNetworkPriorityState {
                primary_network: primary_net,
                updated_at_ms: effective_ts,
            };
            *global = Some(next);
            (next, true)
        }
    };

    if changed {
        save_global_network_priority(active);
        state.stream_control_revision.fetch_add(1, Ordering::Relaxed);
    }

    let keys: Vec<EncoderKey> = {
        let mut set: std::collections::HashSet<EncoderKey> = std::collections::HashSet::new();
        {
            let guard = state.active_streams.lock().await;
            for s in guard.values() {
                set.insert(s.encoder_key);
            }
        }
        {
            let encoders = state.shared_encoders.lock().await;
            for k in encoders.keys() {
                set.insert(*k);
            }
        }
        set.into_iter().collect()
    };

    if !keys.is_empty() {
        {
            let mut prio = state.encoder_priority.lock().await;
            for key in &keys {
                let entry = prio.entry(*key).or_default();
                entry.primary_network = Some(active.primary_network);
                entry.user_quality_leader_stream_id = None;
            }
        }
        reconcile_all_encoders(state).await;

        let lan_stats_by_key: HashMap<EncoderKey, (u32, u32, usize)> = {
            let guard = state.active_streams.lock().await;
            let mut map: HashMap<EncoderKey, (u32, u32, usize)> = HashMap::new();
            for s in guard.values().filter(|s| !s.video_paused && s.network_tier.is_lan()) {
                let entry = map.entry(s.encoder_key).or_insert((0, 0, 0));
                entry.0 = entry.0.max(s.demand.bitrate_bps);
                entry.1 = entry.1.max(s.demand.fps);
                entry.2 += 1;
            }
            map
        };

        let caps: Vec<(EncoderKey, Arc<CaptureVtSession>)> = {
            let encoders = state.shared_encoders.lock().await;
            encoders.iter().map(|(k, c)| (*k, Arc::clone(c))).collect()
        };
        for (key, cap) in caps {
            let (lan_max_bps, lan_max_fps, lan_count) =
                lan_stats_by_key.get(&key).copied().unwrap_or((0, 0, 0));
            apply_network_priority_to_capture(&cap, active.primary_network, lan_max_bps, lan_max_fps, lan_count);
        }
    }

    tracing::info!(
        primary_network = active.primary_network.as_str(),
        updated_at_ms = active.updated_at_ms,
        changed,
        encoder_count = keys.len(),
        "applied global LWW network priority policy"
    );

    let targets: Vec<(String, OutboundWsTx)> = {
        let guard = state.active_streams.lock().await;
        guard
            .iter()
            .map(|(sid, s)| (sid.clone(), s.out_tx.clone()))
            .collect()
    };
    let mut notified_requester = false;
    for (sid, tx) in targets {
        if requester.is_some_and(|(_, rsid)| !rsid.is_empty() && rsid == sid) {
            notified_requester = true;
        }
        let _ = tx.send(serde_json::json!({
            "type": "remote-window-encoder-priority-result",
            "payload": {
                "streamId": sid,
                "ok": true,
                "primaryNetwork": active.primary_network.as_str(),
                "updatedAtMs": active.updated_at_ms,
                "global": true,
            }
        }));
    }
    if let Some((req_tx, req_sid)) = requester {
        if !notified_requester {
            let _ = req_tx.send(serde_json::json!({
                "type": "remote-window-encoder-priority-result",
                "payload": {
                    "streamId": req_sid,
                    "ok": true,
                    "primaryNetwork": active.primary_network.as_str(),
                    "updatedAtMs": active.updated_at_ms,
                    "global": true,
                }
            }));
        }
    }

    active
}

fn apply_network_priority_to_capture(
    cap: &Arc<CaptureVtSession>,
    primary_net: EncoderNetworkClass,
    lan_max_bps: u32,
    lan_max_fps: u32,
    lan_count: usize,
) {
    let is_lan = cmp::eq(primary_net, EncoderNetworkClass::Lan);
    let (cur_bps, cur_fps, _) = cap.applied_encoding();
    let lan_bps = mux::mux2(cmp::gt(lan_max_bps, 0), lan_max_bps, cap.max_bitrate_bps());
    let lan_fps = mux::mux2(cmp::gt(lan_max_fps, 0), lan_max_fps, cap.max_fps());
    let wan_bps = arith::clamp_u32(cur_bps, 1_200_000, 4_000_000);
    let wan_fps = arith::clamp_u32(cur_fps, 15, 30);
    let target_bps = mux::mux2(is_lan, lan_bps, wan_bps);
    let target_fps = mux::mux2(is_lan, lan_fps, wan_fps);
    let mode = mux::mux2(is_lan, 1u8, 2u8);
    cap.set_lan_direct(is_lan);
    cap.set_encoder_priority_mode(mode);
    let _ = mux::mux2_lazy(
        is_lan && cmp::gt(lan_count, 0),
        (),
        |_| cap.set_lan_subscribers(lan_count),
        |_| (),
    );
    cap.apply_congestion_encoding_with_scale(target_bps, target_fps, 100);
}

pub(crate) async fn apply_encoder_network_priority_for_stream(
    state: &Arc<AppState>,
    stream_id: &str,
    primary_net: EncoderNetworkClass,
    updated_at_ms: u64,
    requester: (&OutboundWsTx, &str),
) -> bool {
    let target_key = {
        let guard = state.active_streams.lock().await;
        guard.get(stream_id).map(|s| s.encoder_key)
    };
    let Some(target_key) = target_key else {
        let _ = requester.0.send(serde_json::json!({
            "type": "remote-window-encoder-priority-result",
            "payload": {
                "streamId": requester.1,
                "ok": false,
                "primaryNetwork": primary_net.as_str(),
                "reason": "stream not found",
                "global": false,
            }
        }));
        return false;
    };

    let effective_ts = mux::mux2(cmp::gt(updated_at_ms, 0), updated_at_ms, current_epoch_ms());

    {
        let mut prio = state.encoder_priority.lock().await;
        let entry = prio.entry(target_key).or_default();
        entry.primary_network = Some(primary_net);
        entry.user_quality_leader_stream_id = None;
    }

    reconcile_all_encoders(state).await;

    let (lan_max_bps, lan_max_fps, lan_count) = {
        let guard = state.active_streams.lock().await;
        guard
            .values()
            .filter(|s| s.encoder_key == target_key && !s.video_paused && s.network_tier.is_lan())
            .fold((0u32, 0u32, 0usize), |acc, s| {
                (acc.0.max(s.demand.bitrate_bps), acc.1.max(s.demand.fps), acc.2 + 1)
            })
    };

    let cap = {
        let encoders = state.shared_encoders.lock().await;
        encoders.get(&target_key).map(Arc::clone)
    };
    let _ = cap.as_ref().map(|c| {
        apply_network_priority_to_capture(c, primary_net, lan_max_bps, lan_max_fps, lan_count)
    });

    tracing::info!(
        stream_id,
        primary_network = primary_net.as_str(),
        updated_at_ms = effective_ts,
        target_pid = target_key.target_pid,
        target_window_id = target_key.target_window_id,
        "applied per-unit network priority policy"
    );

    let targets: Vec<(String, OutboundWsTx)> = {
        let guard = state.active_streams.lock().await;
        guard
            .iter()
            .filter(|(_, s)| s.encoder_key == target_key)
            .map(|(sid, s)| (sid.clone(), s.out_tx.clone()))
            .collect()
    };
    let notified_requester = targets.iter().fold(false, |seen, (sid, tx)| {
        let _ = tx.send(serde_json::json!({
            "type": "remote-window-encoder-priority-result",
            "payload": {
                "streamId": sid,
                "ok": true,
                "primaryNetwork": primary_net.as_str(),
                "updatedAtMs": effective_ts,
                "global": false,
            }
        }));
        seen || (!requester.1.is_empty() && requester.1 == sid)
    });
    let _ = mux::mux2_lazy(
        !notified_requester,
        (),
        |_| {
            let _ = requester.0.send(serde_json::json!({
                "type": "remote-window-encoder-priority-result",
                "payload": {
                    "streamId": requester.1,
                    "ok": true,
                    "primaryNetwork": primary_net.as_str(),
                    "updatedAtMs": effective_ts,
                    "global": false,
                }
            }));
        },
        |_| (),
    );
    true
}

#[derive(Debug, Clone, Default)]
pub(crate) struct EncoderPriorityPolicy {
    pub(crate) primary_network: Option<EncoderNetworkClass>,
    pub(crate) user_quality_leader_stream_id: Option<String>,
    pub(crate) user_quality_leader_seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SharedEncoderLeaderMode {
    UserQualityLeader,
    WanPrimary,
    LanPrimary,
    DefaultCohort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct EncoderKey {
    pub target_pid: i32,
    pub target_window_id: u32,
    pub target_display_id: u32,
    pub codec_id: u8,
}

#[derive(Default)]
pub(crate) struct EncoderStarts(HashMap<EncoderKey, Weak<Mutex<()>>>);

impl EncoderStarts {
    pub(crate) fn reserve(
        &mut self,
        published_keys: Vec<EncoderKey>,
        requested: EncoderKey,
        max_encoders: usize,
    ) -> Result<Arc<Mutex<()>>, ReservationError> {
        self.reserve_with(ADMISSION, published_keys, requested, max_encoders)
    }

    fn reserve_with(
        &mut self,
        rules: &[AdmissionRule],
        mut published_keys: Vec<EncoderKey>,
        requested: EncoderKey,
        max_encoders: usize,
    ) -> Result<Arc<Mutex<()>>, ReservationError> {
        for (key, opening) in &self.0 {
            if opening.strong_count() != 0 && !published_keys.contains(key) {
                published_keys.push(*key);
            }
        }
        match can_admit_encoder(rules, &published_keys, requested, max_encoders) {
            Ok(true) => {}
            Ok(false) => return Err(ReservationError::Capacity(published_keys.len())),
            Err(error) => return Err(ReservationError::Policy(error)),
        }
        self.0.retain(|_, opening| opening.strong_count() != 0);
        if let Some(opening) = self.0.get(&requested).and_then(Weak::upgrade) {
            return Ok(opening);
        }
        let opening = Arc::new(Mutex::new(()));
        self.0.insert(requested, Arc::downgrade(&opening));
        Ok(opening)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct EncodingDemand {
    pub bitrate_bps: u32,
    pub fps: u32,
    pub gop: u32,
    pub shows_cursor: bool,
    pub game_mode: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct ActiveStagedSlot {
    pub anchor: bool,
    pub pid: i32,
    pub window_id: u32,
    pub target_id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Debug)]
pub(crate) enum OutboundMessage {
    Json(serde_json::Value),
    PreSerialized(Arc<str>),
}

#[derive(Clone)]
pub(crate) struct OutboundWsTx(tokio::sync::mpsc::UnboundedSender<OutboundMessage>);

impl OutboundWsTx {
    pub(crate) fn new(tx: tokio::sync::mpsc::UnboundedSender<OutboundMessage>) -> Self {
        Self(tx)
    }

    pub(crate) fn send(
        &self,
        val: serde_json::Value,
    ) -> Result<(), tokio::sync::mpsc::error::SendError<OutboundMessage>> {
        self.0.send(OutboundMessage::Json(val))
    }

    pub(crate) fn send_pre_serialized(
        &self,
        raw: Arc<str>,
    ) -> Result<(), tokio::sync::mpsc::error::SendError<OutboundMessage>> {
        self.0.send(OutboundMessage::PreSerialized(raw))
    }
}

pub(crate) struct AudioSubscriberEntry {
    pub epoch: u64,
    pub enabled: Arc<AtomicBool>,
    pub out_tx: OutboundWsTx,
    pub webrtc: Option<Weak<WebRtcStreamSession>>,
}

pub(crate) type AudioSubscriberRegistry = Arc<std::sync::Mutex<HashMap<String, AudioSubscriberEntry>>>;

pub(crate) struct AudioSubscriptionGuard {
    pub stream_id: String,
    pub epoch: u64,
    pub registry: AudioSubscriberRegistry,
}

impl Drop for AudioSubscriptionGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.registry.lock() {
            if guard.get(&self.stream_id).is_some_and(|e| e.epoch == self.epoch) {
                guard.remove(&self.stream_id);
            }
        }
    }
}

fn encode_legacy_audio_json(pcm: &[i16], sample_rate: u32) -> Arc<str> {
    use base64::Engine;
    #[cfg(target_endian = "little")]
    let b64 = {
        let bytes = unsafe {
            std::slice::from_raw_parts(pcm.as_ptr().cast::<u8>(), std::mem::size_of_val(pcm))
        };
        base64::engine::general_purpose::STANDARD.encode(bytes)
    };
    #[cfg(not(target_endian = "little"))]
    let b64 = {
        let mut le_bytes = Vec::with_capacity(pcm.len() * 2);
        for &sample in pcm {
            le_bytes.extend_from_slice(&sample.to_le_bytes());
        }
        base64::engine::general_purpose::STANDARD.encode(&le_bytes)
    };
    Arc::from(format!(
        r#"{{"type":"remote-audio-data","payload":{{"sampleRate":{},"channels":1,"dataBase64":"{}"}}}}"#,
        sample_rate.max(8000),
        b64
    ))
}

fn fanout_audio_pcm<T, P: Clone>(
    targets: Vec<(Option<T>, OutboundWsTx)>,
    pcm: &[i16],
    sample_rate: u32,
    has_open_binary: impl Fn(&T) -> bool,
    encode_binary: impl Fn(u32, &[i16]) -> P,
    mut send_binary: impl FnMut(&T, P) -> bool,
) {
    let mut binary_targets: Vec<(T, OutboundWsTx)> = Vec::new();
    let mut legacy_targets: Vec<OutboundWsTx> = Vec::new();
    for (webrtc, out_tx) in targets {
        if let Some(session) = webrtc.filter(&has_open_binary) {
            binary_targets.push((session, out_tx));
        } else {
            legacy_targets.push(out_tx);
        }
    }
    if !binary_targets.is_empty() {
        let packet = encode_binary(sample_rate, pcm);
        for (session, out_tx) in binary_targets {
            if !send_binary(&session, packet.clone()) {
                legacy_targets.push(out_tx);
            }
        }
    }
    if legacy_targets.is_empty() {
        return;
    }
    let encoded = encode_legacy_audio_json(pcm, sample_rate);
    for tx in legacy_targets {
        let _ = tx.send_pre_serialized(Arc::clone(&encoded));
    }
}

pub(crate) fn publish_audio_pcm_to_subscribers(
    registry: &AudioSubscriberRegistry,
    pcm: &[i16],
    sample_rate: u32,
) {
    if pcm.is_empty() {
        return;
    }
    let targets: Vec<(Option<Arc<WebRtcStreamSession>>, OutboundWsTx)> = {
        let Ok(guard) = registry.lock() else { return; };
        guard
            .values()
            .filter(|entry| entry.enabled.load(Ordering::Relaxed))
            .map(|entry| (entry.webrtc.as_ref().and_then(Weak::upgrade), entry.out_tx.clone()))
            .collect()
    };
    if targets.is_empty() {
        return;
    }
    fanout_audio_pcm(
        targets,
        pcm,
        sample_rate,
        |session| session.has_open_audio_channel(),
        WebRtcStreamSession::encode_audio_pcm_frame,
        |session, packet| session.send_audio_pcm_binary(packet),
    );
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SubscriberClientClass {
    Desktop,
    Mobile,
}

pub(crate) struct ActiveStreamOwner {
    pub ime_click_revision: u64,
    // The exact capture instance. Encoder keys may be reused by replacements.
    #[cfg(target_os = "macos")]
    pub source_slot: Weak<zterm_capture_vt::LatestFrameSlot>,
    pub overview: bool,
    pub workspace_attempt: Option<crate::workspace_attempt::Attempt>,
    pub workspace_atlas: Option<zterm_protocol::RemoteWindowTiledLayout>,
    pub adapt_geometry: bool,
    pub owner_conn_id: u64,
    pub slot_key: String,
    pub epoch: u64,
    pub encoder_key: EncoderKey,
    pub crop_rect: Option<(f64, f64, f64, f64)>,
    pub display_bounds: Option<(f64, f64, f64, f64)>,
    pub staged_slots: Vec<ActiveStagedSlot>,
    // Per-subscriber intent. staged_slots is the shared page projection.
    pub requested_windows: Vec<(i32, u32, String)>,
    pub focused_pid: i32,
    pub focused_window_id: u32,
    pub target_id: String,
    pub target_title: String,
    pub relay_only: bool,
    pub network_tier: SubscriberNetworkTier,
    pub quality_lane: EncoderQualityLane,
    pub client_class: SubscriberClientClass,
    pub requested_virtual_size: Option<(u32, u32)>,
    pub last_active_ms: u64,
    pub last_heartbeat_at_ms: Arc<AtomicU64>,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub is_focused: bool,
    pub video_paused: bool,
    pub demand: EncodingDemand,
    pub webrtc: Arc<WebRtcStreamSession>,
    pub out_tx: OutboundWsTx,
    pub remote_audio_enabled: Arc<AtomicBool>,
    pub manual_connect: bool,
    pub _audio_subscription: AudioSubscriptionGuard,
    // Drop order is declaration order: per-stream app placements restore if any, then shared virtual display drops.
    pub _virtual_app_placements: Vec<crate::virtual_display::VirtualDisplayAppPlacementGuard>,
    pub _virtual_display: Option<Arc<VirtualDisplayLease>>,
}

impl ActiveStreamOwner {
    pub(crate) fn stage_keys(&self) -> impl Iterator<Item = (i32,u32)> + '_ {
        self.staged_slots.iter().map(|s| (s.pid,s.window_id))
            .filter(|&(p,w)| p > 0 && w > 0)
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct EncoderRecoveryTracker {
    pub(crate) in_flight: bool,
    pub(crate) attempts_in_window: u32,
    pub(crate) last_attempt_ms: u64,
}

pub(crate) struct AppState {
    pub next_conn_id: AtomicU64,
    pub next_epoch: AtomicU64,
    pub atlas_layout_rev: AtomicU64,
    pub stream_control_revision: Arc<AtomicU64>,
    pub ipc_token: Option<String>,
    pub active_streams: Mutex<HashMap<String, ActiveStreamOwner>>,
    pub shared_encoders: Mutex<HashMap<EncoderKey, Arc<CaptureVtSession>>>,
    pub encoder_recovery_state: Mutex<HashMap<EncoderKey, EncoderRecoveryTracker>>,
    pub atlas_metas: Mutex<HashMap<EncoderKey, crate::workspace_atlas::AtlasMeta>>,
    pub encoder_starts: std::sync::Mutex<EncoderStarts>,
    pub encoder_priority: Mutex<HashMap<EncoderKey, EncoderPriorityPolicy>>,
    pub global_network_priority: Mutex<Option<GlobalNetworkPriorityState>>,
    pub shared_encoder_applied: Mutex<HashMap<EncoderKey, EncodingDemand>>,
    /// Original (width, height) of an app window before remote auto-resize,
    /// keyed by (pid, window_id). Restored when the last subscriber leaves.
    pub original_window_bounds: Mutex<HashMap<(i32, u32), (f64, f64)>>,
    pub desktop_stage: Arc<std::sync::Mutex<DesktopStageManager>>,
    // A staged open owns the desktop until its encoder publishes the new subscriber.
    pub stage_transition: Mutex<()>,
    pub stage_release_gen: AtomicU64,
    pub last_written_clipboard_sig: std::sync::Mutex<Option<String>>,
    pub last_written_clipboard_change_count: std::sync::Mutex<Option<i64>>,
    pub targets_cache: std::sync::Mutex<Option<(std::time::Instant, Arc<serde_json::Value>)>>,
    pub virtual_display_manager: crate::virtual_display::SharedVirtualDisplayManager,
    pub virtual_display_resize_gate: Mutex<()>,
    pub input: InputExecutor,
    pub vmic: VirtualMicManager,
    pub audio_subscribers: AudioSubscriberRegistry,
    pub privacy_audio: crate::host_privacy_audio::HostPrivacyAudioManager,
    pub computer_use: Arc<crate::computer_use::ComputerUseManager>,
}

/// Shared encoder demand = table-declared per-lane fold over every subscriber demand
/// (`media.encoder_pool.demand_aggregate`); a peer is never downgraded by another subscriber.
pub(crate) fn aggregate_encoding_demands(demands: &[EncodingDemand]) -> Option<EncodingDemand> {
    use crate::media_chips::{demand_aggregate_chips, DEFAULT_DEMAND_AGGREGATE_COLD_POLICY};
    use pipeline_runtime::ontology::CompositeChip as _;
    demand_aggregate_chips()
        .run(&DEFAULT_DEMAND_AGGREGATE_COLD_POLICY, demands)
        .expect("complete encoder demand aggregation policy")
}

pub(crate) fn allocate_uplink_budget(
    demands: &HashMap<EncoderKey, EncodingDemand>,
    max_uplink_bps: u32,
) -> HashMap<EncoderKey, EncodingDemand> {
    use crate::media_chips::{
        encoder_uplink_scale_chips, EncoderUplinkColdPolicy, EncoderUplinkHotInput,
        ENCODER_UPLINK_ALLOCATION_TABLE,
    };
    use pipeline_runtime::ontology::CompositeChip as _;
    let total_bps: u64 = demands.values().map(|d| d.bitrate_bps as u64).sum();
    let cold = EncoderUplinkColdPolicy {
        rules: ENCODER_UPLINK_ALLOCATION_TABLE,
        min_encoder_bitrate_bps: MIN_ENCODER_BITRATE_BPS,
    };
    let pipeline = encoder_uplink_scale_chips();
    demands
        .iter()
        .map(|(key, demand)| {
            let bitrate_bps = pipeline
                .run(
                    &cold,
                    EncoderUplinkHotInput {
                        demand_bitrate_bps: demand.bitrate_bps,
                        total_demanded_bps: total_bps,
                        max_uplink_bps,
                    },
                )
                .expect("complete uplink allocation policy");
            (*key, EncodingDemand { bitrate_bps, ..*demand })
        })
        .collect()
}

pub(crate) fn current_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct SubscriberProfileInput {
    pub owner_conn_id: u64,
    pub encoder_key: EncoderKey,
    pub demand: EncodingDemand,
    pub is_focused: bool,
    pub video_paused: bool,
    pub network_tier: SubscriberNetworkTier,
    pub quality_lane: EncoderQualityLane,
}

pub(crate) fn plan_demands_with_focus(
    rules: &[crate::encoder_fsm::EncoderTransitionRule],
    subscribers: impl Iterator<Item = SubscriberProfileInput> + Clone,
    max_uplink_bps: u32,
) -> Result<(HashMap<EncoderKey, EncodingDemand>, HashMap<EncoderKey, (usize, bool)>), &'static str> {
    let all_subs: Vec<SubscriberProfileInput> = subscribers.collect();
    let mut by_key_indices: HashMap<EncoderKey, Vec<usize>> = HashMap::new();
    for (idx, sub) in all_subs.iter().enumerate() {
        by_key_indices.entry(sub.encoder_key).or_default().push(idx);
    }

    use crate::media_chips::{
        focus_cohort_chips, subscriber_demand_chips, subscriber_tally_chips, SubscriberDemandHotInput,
        SubscriberTallyHotInput, DEFAULT_FOCUS_COHORT_COLD_POLICY, DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY,
        DEFAULT_SUBSCRIBER_TALLY_COLD_POLICY,
    };
    use pipeline_runtime::ontology::CompositeChip as _;
    let rejected = |stage: &'static str| {
        move |reason: String| {
            tracing::error!(%reason, stage, "shared encoder cohort policy rejected");
            stage
        }
    };
    let (tally_chips, demand_chips) = (subscriber_tally_chips(), subscriber_demand_chips());
    let mut lan_meta_by_key: HashMap<EncoderKey, (usize, bool)> = HashMap::new();
    let mut effective_streams: Vec<(u64, EncoderKey, EncodingDemand, bool, bool)> = Vec::new();

    for (key, idxs) in &by_key_indices {
        let tallies = idxs
            .iter()
            .map(|&idx| {
                let s = &all_subs[idx];
                tally_chips
                    .run(
                        &DEFAULT_SUBSCRIBER_TALLY_COLD_POLICY,
                        SubscriberTallyHotInput {
                            video_paused: s.video_paused,
                            is_focused: s.is_focused,
                            network_tier: s.network_tier,
                            quality_lane: s.quality_lane,
                        },
                    )
                    .map(|tally| tally.value)
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(rejected("SUBSCRIBER_TALLY_POLICY_REJECTED"))?;
        let verdict = focus_cohort_chips()
            .run(&DEFAULT_FOCUS_COHORT_COLD_POLICY, &tallies)
            .map_err(rejected("FOCUS_COHORT_POLICY_REJECTED"))?;
        lan_meta_by_key.insert(*key, (verdict.lan_protect_count, verdict.path_constrained));

        for &idx in idxs {
            let s = &all_subs[idx];
            let effective = demand_chips
                .run(
                    &DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY,
                    SubscriberDemandHotInput {
                        demand: s.demand,
                        lan_filter: verdict.lan_filter,
                        focus_filter: verdict.focus_filter,
                        video_paused: s.video_paused,
                        is_focused: s.is_focused,
                        network_tier: s.network_tier,
                        quality_lane: s.quality_lane,
                    },
                )
                .map_err(rejected("SUBSCRIBER_DEMAND_POLICY_REJECTED"))?;
            effective_streams.extend(effective.map(|e| {
                (s.owner_conn_id, s.encoder_key, e.demand, e.is_focused, e.sub_constrained)
            }));
        }
    }

    let mut streams_per_conn: HashMap<u64, usize> = HashMap::new();
    let mut peak_bps_by_key: HashMap<EncoderKey, u32> = HashMap::new();
    for (owner, key, demand, _, _) in &effective_streams {
        *streams_per_conn.entry(*owner).or_insert(0) += 1;
        peak_bps_by_key
            .entry(*key)
            .and_modify(|cur| *cur = (*cur).max(demand.bitrate_bps))
            .or_insert(demand.bitrate_bps);
    }
    let total_requested_bps: u64 = peak_bps_by_key.values().map(|&bps| bps as u64).sum();
    let uplink_over_budget = total_requested_bps > max_uplink_bps as u64;
    let mut grouped: HashMap<EncoderKey, Vec<EncodingDemand>> = HashMap::new();
    for (owner, key, demand, is_focused, sub_constrained) in effective_streams {
        let network_constrained = is_stream_network_constrained(
            false,
            sub_constrained,
            uplink_over_budget,
        )?;
        let fsm_mem =
            crate::encoder_fsm::EncoderMemory::initial(demand.bitrate_bps, demand.fps, demand.gop);
        let plan = crate::encoder_fsm::apply_with(
            rules,
            fsm_mem,
            crate::encoder_fsm::EncoderEvent::SubscriberAttached {
                is_focused,
                connection_streams: streams_per_conn[&owner],
                network_constrained,
            },
        )?;
        grouped.entry(key).or_default().push(EncodingDemand {
            bitrate_bps: plan.effective_bitrate_bps.max(MIN_ENCODER_BITRATE_BPS),
            fps: plan.effective_fps,
            gop: plan.effective_gop_sec,
            shows_cursor: demand.shows_cursor,
            game_mode: demand.game_mode,
        });
    }
    let demands = grouped
        .into_iter()
        .filter_map(|(k, ds)| aggregate_encoding_demands(&ds).map(|agg| (k, agg)))
        .collect();
    Ok((demands, lan_meta_by_key))
}

pub(crate) fn plan_demands(
    rules: &[crate::encoder_fsm::EncoderTransitionRule],
    streams: impl Iterator<Item = (u64, EncoderKey, EncodingDemand, bool)> + Clone,
    max_uplink_bps: u32,
) -> Result<HashMap<EncoderKey, EncodingDemand>, &'static str> {
    let converted = streams.map(|(owner_conn_id, encoder_key, demand, is_focused)| SubscriberProfileInput {
        owner_conn_id,
        encoder_key,
        demand,
        is_focused,
        video_paused: false,
        network_tier: SubscriberNetworkTier::LanDirect,
        quality_lane: EncoderQualityLane::Balanced,
    });
    plan_demands_with_focus(rules, converted, max_uplink_bps).map(|(demands, _)| demands)
}

/// Test probe of `media.encoder_pool.subscriber_demand` with an all-accepting cohort filter.
#[cfg(test)]
pub(crate) fn effective_subscriber_demand(
    owner_conn_id: u64,
    encoder_key: EncoderKey,
    demand: EncodingDemand,
    is_focused: bool,
    video_paused: bool,
) -> (u64, EncoderKey, EncodingDemand, bool) {
    use crate::media_chips::{subscriber_demand_chips, SubscriberDemandHotInput, DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY};
    use pipeline_runtime::ontology::CompositeChip as _;
    let effective = subscriber_demand_chips()
        .run(
            &DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY,
            SubscriberDemandHotInput {
                demand,
                lan_filter: None,
                focus_filter: None,
                video_paused,
                is_focused,
                network_tier: SubscriberNetworkTier::LanDirect,
                quality_lane: EncoderQualityLane::Balanced,
            },
        )
        .expect("complete subscriber demand policy")
        .expect("all-accepting cohort filter includes every subscriber");
    (owner_conn_id, encoder_key, effective.demand, effective.is_focused)
}

fn resolve_priority_mode_from_primary(primary: Option<EncoderNetworkClass>) -> u8 {
    match primary {
        Some(EncoderNetworkClass::Lan) => 1,
        Some(EncoderNetworkClass::Wan) => 2,
        None => 0,
    }
}

pub(crate) async fn reconcile_all_encoders(state: &Arc<AppState>) {
    let max_uplink_bps = host_max_uplink_bps();
    let atlas_strategy_spec = state
        .desktop_stage
        .lock()
        .ok()
        .map(|g| {
            crate::workspace_atlas::resolve_atlas_bandwidth_strategy(
                g.font_tier_config().atlas_bandwidth_strategy,
            )
        });
    let mut cleared_priority_keys: Vec<EncoderKey> = Vec::new();
    let priority_map = {
        let guard = state.active_streams.lock().await;
        let mut net_presence: HashMap<EncoderKey, (bool, bool)> = HashMap::new();
        for s in guard.values() {
            if s.video_paused {
                continue;
            }
            let entry = net_presence.entry(s.encoder_key).or_insert((false, false));
            if s.network_tier.is_lan() {
                entry.0 = true;
            } else {
                entry.1 = true;
            }
        }
        let mut prio = state.encoder_priority.lock().await;
        for (key, policy) in prio.iter_mut() {
            if policy.primary_network.is_some() {
                let (has_lan, has_wan) = net_presence.get(key).copied().unwrap_or((false, false));
                if !should_retain_encoder_priority(has_lan, has_wan) {
                    policy.primary_network = None;
                    cleared_priority_keys.push(*key);
                }
            }
        }
        prio.clone()
    };
    let _ = cleared_priority_keys;
    let planned = {
        let guard = state.active_streams.lock().await;
        let mut override_demands: HashMap<EncoderKey, EncodingDemand> = HashMap::new();
        let mut override_lan_meta: HashMap<EncoderKey, (usize, bool)> = HashMap::new();
        let mut priority_mode_by_key: HashMap<EncoderKey, u8> = HashMap::new();
        let mut leader_override_keys: std::collections::HashSet<EncoderKey> = std::collections::HashSet::new();

        let mut streams_by_key: HashMap<EncoderKey, Vec<(&String, &ActiveStreamOwner)>> = HashMap::new();
        for (sid, s) in guard.iter() {
            streams_by_key.entry(s.encoder_key).or_default().push((sid, s));
        }
        for (key, members) in &streams_by_key {
            let policy = priority_map.get(key);
            let active_user_leader = policy
                .and_then(|p| p.user_quality_leader_stream_id.as_deref())
                .and_then(|lid| members.iter().find(|(sid, s)| sid.as_str() == lid && !s.video_paused).copied());
            let leader_mode = resolve_shared_encoder_leader_mode(
                active_user_leader.is_some(),
                policy.and_then(|p| p.primary_network),
            );
            match leader_mode {
                SharedEncoderLeaderMode::UserQualityLeader => {
                    if let Some((_sid, leader)) = active_user_leader {
                        override_demands.insert(*key, leader.demand);
                        override_lan_meta.insert(
                            *key,
                            (usize::from(leader.network_tier.is_lan()), !leader.network_tier.is_lan()),
                        );
                        // Only set explicit LAN primary (1) when user explicitly chose PrimaryLan.
                        // Never let user_quality_leader implicitly block WAN's 4 Mbps startup cap.
                        priority_mode_by_key.insert(
                            *key,
                            resolve_priority_mode_from_primary(policy.and_then(|p| p.primary_network)),
                        );
                        leader_override_keys.insert(*key);
                    }
                }
                SharedEncoderLeaderMode::WanPrimary => {
                    let wan_demands: Vec<EncodingDemand> = members
                        .iter()
                        .filter(|(_, s)| !s.video_paused && !s.network_tier.is_lan())
                        .map(|(_, s)| s.demand)
                        .collect();
                    if let Some(agg) = aggregate_encoding_demands(&wan_demands) {
                        override_demands.insert(*key, agg);
                        override_lan_meta.insert(*key, (0, true));
                        priority_mode_by_key.insert(*key, 2);
                        leader_override_keys.insert(*key);
                    }
                }
                SharedEncoderLeaderMode::LanPrimary => {
                    priority_mode_by_key.insert(*key, 1);
                }
                SharedEncoderLeaderMode::DefaultCohort => {
                    priority_mode_by_key.insert(*key, 0);
                }
            }
        }

        let streams = guard.values().filter(|s| !leader_override_keys.contains(&s.encoder_key)).map(|s| SubscriberProfileInput {
            owner_conn_id: s.owner_conn_id,
            encoder_key: s.encoder_key,
            demand: s.demand,
            is_focused: s.is_focused,
            video_paused: s.video_paused,
            network_tier: s.network_tier,
            quality_lane: s.quality_lane,
        });
        plan_demands_with_focus(crate::encoder_fsm::ENCODER_TRANSITIONS, streams, max_uplink_bps)
            .map(|(mut demands, mut meta)| {
                for (k, d) in override_demands {
                    demands.insert(k, d);
                }
                for (k, m) in override_lan_meta {
                    meta.insert(k, m);
                }
                (demands, meta, priority_mode_by_key)
            })
    };
    let (raw_by_key, lan_meta_by_key, priority_mode_by_key) = match planned {
        Ok(res) => res,
        Err(reason) => {
            tracing::error!(
                reason,
                "Encoder reconciliation rejected before planning demands"
            );
            return;
        }
    };
    if let Err(reason) = publish_demands(
        Ok(raw_by_key),
        max_uplink_bps,
        &state.shared_encoder_applied,
        &state.shared_encoders,
        |cap, demand| {
            cap.update_encoding_profile(
                demand.bitrate_bps,
                demand.fps,
                demand.gop,
                demand.shows_cursor,
                demand.game_mode,
            );
        },
    )
    .await
    {
        tracing::error!(
            reason,
            "Encoder reconciliation rejected before applying demands"
        );
        return;
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let atlas_captures: Vec<(EncoderKey, Arc<CaptureVtSession>)> = {
        let captures = state.shared_encoders.lock().await;
        let mut atlas = Vec::new();
        for (key, cap) in captures.iter() {
            if let Some(&(lan_count, _)) = lan_meta_by_key.get(key) {
                cap.set_lan_subscribers(lan_count);
            }
            if let Some(&mode) = priority_mode_by_key.get(key) {
                cap.set_encoder_priority_mode(mode);
            }
            if key.target_pid == crate::workspace_atlas::ATLAS_PID {
                atlas.push((*key, Arc::clone(cap)));
            }
        }
        atlas
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let captures = state.shared_encoders.lock().await;
        for (key, cap) in captures.iter() {
            if let Some(&(lan_count, _)) = lan_meta_by_key.get(key) {
                cap.set_lan_subscribers(lan_count);
            }
            if let Some(&mode) = priority_mode_by_key.get(key) {
                cap.set_encoder_priority_mode(mode);
            }
        }
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    if !atlas_captures.is_empty() {
        let owners = state.active_streams.lock().await;
        for (key, cap) in atlas_captures {
            let mut windows = owners.values()
                .filter(|s| s.encoder_key == key && !s.video_paused)
                .map(|s| s.focused_window_id);
            if let Some(window) = windows.next() {
                let exclusive = windows.next().is_none();
                let path_constrained = lan_meta_by_key.get(&key).is_some_and(|&(_, constrained)| constrained);
                if let Some(spec) = atlas_strategy_spec {
                    cap.set_atlas_strategy(
                        spec.strategy.code(),
                        spec.secondary_fps_divisor,
                        spec.allow_dynamic_resolution_scale,
                    );
                }
                cap.set_atlas_primary(window, exclusive, path_constrained);
            }
        }
    }
    crate::virtual_display::reconcile_virtual_display_size(state).await;
}

pub(crate) async fn publish_demands<C: Clone>(
    plans: Result<HashMap<EncoderKey, EncodingDemand>, &'static str>,
    budget: u32,
    applied: &Mutex<HashMap<EncoderKey, EncodingDemand>>,
    encoders: &Mutex<HashMap<EncoderKey, C>>,
    mut update: impl FnMut(C, EncodingDemand),
) -> Result<(), &'static str> {
    let budgeted = allocate_uplink_budget(&plans?, budget);
    let mut updates: Vec<(EncoderKey, EncodingDemand)> = Vec::new();
    {
        let mut applied = applied.lock().await;
        for (key, target_demand) in budgeted {
            if applied.get(&key) != Some(&target_demand) {
                applied.insert(key, target_demand);
                updates.push((key, target_demand));
            }
        }
    }
    if updates.is_empty() {
        return Ok(());
    }
    let caps: Vec<_> = {
        let encoders = encoders.lock().await;
        updates
            .into_iter()
            .filter_map(|(k, d)| encoders.get(&k).cloned().map(|c| (c, d)))
            .collect()
    };
    for (cap, target_demand) in caps {
        update(cap, target_demand);
    }
    Ok(())
}

pub(crate) async fn reconcile_shared_encoder(_encoder_key: EncoderKey, state: &Arc<AppState>) {
    reconcile_all_encoders(state).await;
}

pub(crate) async fn release_stream_owner(removed: ActiveStreamOwner, state: &Arc<AppState>) {
    if release_stream_resources(removed, state).await {
        crate::sync_new_same_app_popups_to_active_streams(state).await;
    }
}

/// Drop `CaptureVtSession` handles off tokio async workers so native
/// `SCStream.stopCapture()` / VideoToolbox teardown never holds async mutexes
/// or stalls the async runtime.
pub(crate) async fn drop_captures_blocking(captures: Vec<Arc<CaptureVtSession>>) {
    if captures.is_empty() {
        return;
    }
    let _ = tokio::task::spawn_blocking(move || drop(captures)).await;
}

/// Return whether a shared page still needs its membership refreshed.
pub(crate) async fn release_stream_resources(mut removed: ActiveStreamOwner, state: &Arc<AppState>) -> bool {
    // Restore an unconfirmed candidate before the first asynchronous close.
    drop(removed.workspace_attempt.take());
    removed.webrtc.close().await;
    let mut dropped_captures = Vec::new();
    let release = {
        let mut encoders = state.shared_encoders.lock().await;
        if let Some(cap) = encoders.get(&removed.encoder_key) {
            let count = cap.subscriber_count();
            let mut detach_mem = crate::encoder_fsm::EncoderMemory::initial(
                removed.demand.bitrate_bps,
                removed.demand.fps,
                removed.demand.gop,
            );
            detach_mem.state = crate::encoder_fsm::EncoderLifecycleState::ActiveFocused;
            detach_mem.subscriber_count = count.saturating_add(1);
            let decision = crate::encoder_fsm::apply_encoder_event(
                detach_mem,
                crate::encoder_fsm::EncoderEvent::SubscriberDetached,
            )
            .and_then(|plan| {
                if plan.should_stop_capture {
                    crate::encoder_fsm::apply_encoder_event(
                        plan.next_memory,
                        crate::encoder_fsm::EncoderEvent::ReleaseConfirmed,
                    )?;
                }
                Ok(plan.should_stop_capture)
            });
            if decision == Ok(true) {
                if let Some(old_cap) = encoders.remove(&removed.encoder_key) {
                    dropped_captures.push(old_cap);
                }
                state
                    .shared_encoder_applied
                    .lock()
                    .await
                    .remove(&removed.encoder_key);
                state
                    .encoder_priority
                    .lock()
                    .await
                    .remove(&removed.encoder_key);
            } else {
                let mut prio = state.encoder_priority.lock().await;
                if let Some(entry) = prio.get_mut(&removed.encoder_key) {
                    if entry.user_quality_leader_stream_id.as_deref() == Some(removed._audio_subscription.stream_id.as_str()) {
                        entry.user_quality_leader_stream_id = None;
                    }
                }
            }
            decision
        } else {
            Ok(true)
        }
    };
    drop_captures_blocking(dropped_captures).await;
    match release {
        Ok(stopped) => {
            reconcile_all_encoders(state).await;
            if !stopped && removed.encoder_key.target_pid == crate::workspace_atlas::ATLAS_PID {
                crate::stream_start::reconcile_atlas_packing_mode(removed.encoder_key, state, None).await;
            }
        }
        Err(reason) => tracing::error!(reason, "Encoder release rejected"),
    }
    if release == Ok(true) && removed.encoder_key.target_pid > 0 && removed.encoder_key.target_window_id > 0 {
        let win_key = (
            removed.encoder_key.target_pid,
            removed.encoder_key.target_window_id,
        );
        state.original_window_bounds.lock().await.remove(&win_key);
    }
    let has_stage_keys = removed.stage_keys().next().is_some();
    let had_virtual_display = removed._virtual_display.is_some();
    removed._virtual_app_placements.clear();
    drop(removed._virtual_display.take());
    if had_virtual_display {
        let any_virtual_active = state
            .active_streams
            .lock()
            .await
            .values()
            .any(|s| s._virtual_display.is_some());
        if !any_virtual_active {
            let _ = tokio::task::spawn_blocking(move || {
                crate::virtual_display::recover_orphaned_virtual_display_state(any_virtual_active);
            })
            .await;
        }
    }
    if state.active_streams.lock().await.is_empty() {
        state.input.release_all();
    }
    crate::host_privacy_audio::reconcile_state(state).await;
    if has_stage_keys {
        schedule_desktop_stage_release_if_unused(state).await;
        return release == Ok(false);
    }
    false
}

pub(crate) async fn schedule_desktop_stage_release_if_unused(state: &Arc<AppState>) {
    if state.active_streams.lock().await.values().flat_map(ActiveStreamOwner::stage_keys).next().is_some() {
        return;
    }
    let gen = state.stage_release_gen.fetch_add(1, Ordering::Relaxed) + 1;
    let state_clone = Arc::clone(state);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        let _transition = state_clone.stage_transition.lock().await;
        if state_clone.stage_release_gen.load(Ordering::Relaxed) != gen {
            return;
        }
        let still_unused = state_clone.active_streams.lock().await.values()
            .flat_map(ActiveStreamOwner::stage_keys).next().is_none();
        if still_unused {
            let ds = Arc::clone(&state_clone.desktop_stage);
            let release_state = Arc::clone(&state_clone);
            let _ = tokio::task::spawn_blocking(move || {
                if let Ok(mut guard) = ds.lock() {
                    if release_state.stage_release_gen.load(Ordering::SeqCst) == gen {
                        guard.finish_stream_session();
                    }
                }
            })
            .await;
        }
    });
}

#[cfg(test)]
#[path = "encoder_pool_tests_test.rs"]
mod tests;
