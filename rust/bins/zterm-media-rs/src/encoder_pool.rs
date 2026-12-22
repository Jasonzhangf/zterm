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

#[derive(Clone, Copy)]
struct EncoderRule<F, O> {
    state: bool,
    fact: F,
    op: O,
}
type AdmissionRule = EncoderRule<bool, bool>;
// (key already active, capacity available) -> admit
// @table:decisions object=EncoderAdmission module=encoder_pool
const ADMISSION: &[AdmissionRule] = &[
    AdmissionRule { state: true, fact: true, op: true },
    AdmissionRule { state: true, fact: false, op: true },
    AdmissionRule { state: false, fact: true, op: true },
    AdmissionRule { state: false, fact: false, op: false },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReservationError {
    Capacity(usize),
    Policy(&'static str),
}

fn can_admit_encoder(
    rules: &[AdmissionRule],
    active_keys: &[EncoderKey],
    requested: EncoderKey,
    max_encoders: usize,
) -> Result<bool, &'static str> {
    let facts = (active_keys.contains(&requested), active_keys.len() < max_encoders.max(1));
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| (row.state, row.fact) == facts,
        |row| Ok(row.op),
    ).map(|plan| plan[0])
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

type TierRule = EncoderRule<std::ops::RangeInclusive<u32>, EncodingTier>;
// (relay only, requested bits per second) -> encoder tier
// @table:decisions object=EncodingTier module=encoder_pool
const TIERS: &[TierRule] = &[
    TierRule { state: true, fact: 0..=u32::MAX, op: EncodingTier::Low },
    TierRule { state: false, fact: 0..=3_000_000, op: EncodingTier::Low },
    TierRule { state: false, fact: 3_000_001..=8_000_000, op: EncodingTier::Mid },
    TierRule { state: false, fact: 8_000_001..=u32::MAX, op: EncodingTier::High },
];

pub(crate) fn classify_encoding_tier(bitrate_bps: u32, relay_only: bool) -> EncodingTier {
    classify_with(TIERS, bitrate_bps, relay_only).expect("one tier per route and bitrate")
}

fn classify_with(rules: &[TierRule], bitrate_bps: u32, relay_only: bool) -> Result<EncodingTier, &'static str> {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| row.state == relay_only && row.fact.contains(&bitrate_bps),
        |row| Ok(row.op),
    ).map(|plan| plan[0])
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

#[derive(Clone)]
struct QualityLaneRule {
    relay_only: Option<bool>,
    is_smooth: Option<bool>,
    bitrate_range: Option<std::ops::RangeInclusive<u32>>,
    lane: EncoderQualityLane,
}

// @table:decisions object=HardwareEncoder module=encoder_pool
const ENCODER_QUALITY_LANE_RULES: &[QualityLaneRule] = &[
    QualityLaneRule {
        relay_only: Some(true),
        is_smooth: None,
        bitrate_range: None,
        lane: EncoderQualityLane::Smooth,
    },
    QualityLaneRule {
        relay_only: Some(false),
        is_smooth: Some(true),
        bitrate_range: None,
        lane: EncoderQualityLane::Smooth,
    },
    QualityLaneRule {
        relay_only: Some(false),
        is_smooth: Some(false),
        bitrate_range: Some(18_000_000..=u32::MAX),
        lane: EncoderQualityLane::Sharp,
    },
    QualityLaneRule {
        relay_only: Some(false),
        is_smooth: Some(false),
        bitrate_range: Some(0..=17_999_999),
        lane: EncoderQualityLane::Balanced,
    },
];

pub(crate) fn classify_encoder_quality_lane(
    relay_only: bool,
    is_smooth: bool,
    bitrate_bps: u32,
) -> EncoderQualityLane {
    appsdk_table_engine::find_rule(ENCODER_QUALITY_LANE_RULES, |row| {
        row.relay_only.is_none_or(|v| v == relay_only)
            && row.is_smooth.is_none_or(|v| v == is_smooth)
            && row
                .bitrate_range
                .as_ref()
                .is_none_or(|range| range.contains(&bitrate_bps))
    })
    .expect("unique quality lane rules")
    .expect("complete quality lane rules")
    .lane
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

#[derive(Debug, Clone, Copy)]
struct SharedEncoderLeaderRule {
    has_active_user_leader: Option<bool>,
    primary_network: Option<EncoderNetworkClass>,
    has_explicit_primary: Option<bool>,
    mode: SharedEncoderLeaderMode,
}

// (has_active_user_leader, has_explicit_primary, primary_network) -> shared encoder leader mode
// User's explicit quality selection always wins ("用户的操作为主").
// @table:decisions object=HardwareEncoder module=encoder_pool
const SHARED_ENCODER_PRIORITY_LEADER_RULES: &[SharedEncoderLeaderRule] = &[
    SharedEncoderLeaderRule { has_active_user_leader: Some(true), has_explicit_primary: None, primary_network: None, mode: SharedEncoderLeaderMode::UserQualityLeader },
    SharedEncoderLeaderRule { has_active_user_leader: Some(false), has_explicit_primary: Some(true), primary_network: Some(EncoderNetworkClass::Wan), mode: SharedEncoderLeaderMode::WanPrimary },
    SharedEncoderLeaderRule { has_active_user_leader: Some(false), has_explicit_primary: Some(true), primary_network: Some(EncoderNetworkClass::Lan), mode: SharedEncoderLeaderMode::LanPrimary },
    SharedEncoderLeaderRule { has_active_user_leader: Some(false), has_explicit_primary: Some(false), primary_network: None, mode: SharedEncoderLeaderMode::DefaultCohort },
];

pub(crate) fn resolve_shared_encoder_leader_mode(
    has_active_user_leader: bool,
    primary_network: Option<EncoderNetworkClass>,
) -> SharedEncoderLeaderMode {
    let has_explicit_primary = primary_network.is_some();
    appsdk_table_engine::decide(
        SHARED_ENCODER_PRIORITY_LEADER_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.has_active_user_leader.is_none_or(|v| v == has_active_user_leader)
                && row.has_explicit_primary.is_none_or(|v| v == has_explicit_primary)
                && row.primary_network.is_none_or(|v| Some(v) == primary_network)
        },
        |row| Ok(row.mode),
    )
    .expect("complete disjoint SHARED_ENCODER_PRIORITY_LEADER_RULES")[0]
}

// (has_active_lan, has_active_wan) -> retain_explicit_primary
// Explicit per-encoder LAN/WAN preference stays active while ANY subscriber remains on that EncoderKey.
// @table:decisions object=HardwareEncoder module=encoder_pool
const ENCODER_PRIORITY_LIFECYCLE_RULES: &[(bool, bool, bool)] = &[
    (true, true, true),
    (true, false, true),
    (false, true, true),
    (false, false, false),
];

pub(crate) fn should_retain_encoder_priority(has_active_lan: bool, has_active_wan: bool) -> bool {
    appsdk_table_engine::find_rule(ENCODER_PRIORITY_LIFECYCLE_RULES, |r| {
        r.0 == has_active_lan && r.1 == has_active_wan
    })
    .ok()
    .flatten()
    .is_some_and(|r| r.2)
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

#[derive(Clone, Copy)]
struct SubscriberClientClassRule {
    prefix: Option<&'static str>,
    preserve_geometry: Option<bool>,
    class: SubscriberClientClass,
}

// @table:decisions object=HardwareEncoder module=encoder_pool
const SUBSCRIBER_CLIENT_CLASS_RULES: &[SubscriberClientClassRule] = &[
    SubscriberClientClassRule { prefix: Some("mac-"), preserve_geometry: None, class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: Some("win-"), preserve_geometry: None, class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: Some("desktop-"), preserve_geometry: None, class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: Some("android-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("ios-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("mobile-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("phone-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: Some("harmony-"), preserve_geometry: None, class: SubscriberClientClass::Mobile },
    SubscriberClientClassRule { prefix: None, preserve_geometry: Some(true), class: SubscriberClientClass::Desktop },
    SubscriberClientClassRule { prefix: None, preserve_geometry: Some(false), class: SubscriberClientClass::Mobile },
];

pub(crate) fn classify_subscriber_client_class(
    client_instance_id: Option<&str>,
    geometry_policy: Option<&str>,
) -> SubscriberClientClass {
    let cid = client_instance_id
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    let preserve_geo = geometry_policy
        .map(str::trim)
        .is_some_and(|p| p.eq_ignore_ascii_case("preserve"));
    if let Ok(Some(rule)) = appsdk_table_engine::find_rule(SUBSCRIBER_CLIENT_CLASS_RULES, |r| {
        if let Some(prefix) = r.prefix {
            cid.starts_with(prefix)
        } else {
            false
        }
    }) {
        return rule.class;
    }
    appsdk_table_engine::find_rule(SUBSCRIBER_CLIENT_CLASS_RULES, |r| {
        r.prefix.is_none() && r.preserve_geometry == Some(preserve_geo)
    })
    .ok()
    .flatten()
    .map(|r| r.class)
    .unwrap_or(SubscriberClientClass::Mobile)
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

pub(crate) struct AppState {
    pub next_conn_id: AtomicU64,
    pub next_epoch: AtomicU64,
    pub atlas_layout_rev: AtomicU64,
    pub stream_control_revision: AtomicU64,
    pub ipc_token: Option<String>,
    pub active_streams: Mutex<HashMap<String, ActiveStreamOwner>>,
    pub shared_encoders: Mutex<HashMap<EncoderKey, Arc<CaptureVtSession>>>,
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

// (relay_only, is_smooth_lane, uplink_over_budget) -> network_constrained
// @table:decisions object=HardwareEncoder module=encoder_pool
const STREAM_NETWORK_CONSTRAINED_RULES: &[(bool, bool, bool, bool)] = &[
    (false, false, false, false),
    (false, false, true, true),
    (false, true, false, true),
    (false, true, true, true),
    (true, false, false, true),
    (true, false, true, true),
    (true, true, false, true),
    (true, true, true, true),
];

fn is_stream_network_constrained(
    relay_only: bool,
    is_smooth_lane: bool,
    uplink_over_budget: bool,
) -> Result<bool, &'static str> {
    appsdk_table_engine::decide(
        STREAM_NETWORK_CONSTRAINED_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| (row.0, row.1, row.2) == (relay_only, is_smooth_lane, uplink_over_budget),
        |row| Ok(row.3),
    )
    .map(|plan| plan[0])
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
mod tests {
    use super::*;

    #[test]
    fn shared_encoder_priority_leader_table_prioritizes_user_then_explicit_primary() {
        assert_eq!(
            resolve_shared_encoder_leader_mode(true, Some(EncoderNetworkClass::Lan)),
            SharedEncoderLeaderMode::UserQualityLeader
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(true, Some(EncoderNetworkClass::Wan)),
            SharedEncoderLeaderMode::UserQualityLeader
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(true, None),
            SharedEncoderLeaderMode::UserQualityLeader
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(false, Some(EncoderNetworkClass::Wan)),
            SharedEncoderLeaderMode::WanPrimary
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(false, Some(EncoderNetworkClass::Lan)),
            SharedEncoderLeaderMode::LanPrimary
        );
        assert_eq!(
            resolve_shared_encoder_leader_mode(false, None),
            SharedEncoderLeaderMode::DefaultCohort
        );
        // Never implicitly lock explicit LAN primary (1) without user choosing PrimaryLan.
        assert_eq!(resolve_priority_mode_from_primary(None), 0);
        assert_eq!(resolve_priority_mode_from_primary(Some(EncoderNetworkClass::Lan)), 1);
        assert_eq!(resolve_priority_mode_from_primary(Some(EncoderNetworkClass::Wan)), 2);
    }

    #[test]
    fn counts_pending_displays_and_coalesces_simultaneous_opens_of_one_display() {
        let display = |id| EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: id,
            codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        let external = starts.reserve(vec![display(1)], display(3), 2).unwrap();
        assert_eq!(
            starts.reserve(vec![display(1)], display(4), 2).unwrap_err(),
            ReservationError::Capacity(2)
        );
        let same_external = starts.reserve(vec![display(1)], display(3), 2).unwrap();
        assert!(Arc::ptr_eq(&external, &same_external));
        drop(external);
        drop(same_external);
        assert!(starts.reserve(vec![display(1)], display(4), 2).is_ok());
    }

    #[test]
    fn aggregates_concurrent_desktop_and_phone_demands_without_downgrading_peer() {
        let desktop = EncodingDemand {
            bitrate_bps: 10_000_000,
            fps: 30,
            gop: 6,
            shows_cursor: true,
            game_mode: false,
        };
        let phone = EncodingDemand {
            bitrate_bps: 4_000_000,
            fps: 24,
            gop: 3,
            shows_cursor: false,
            game_mode: false,
        };
        assert_eq!(
            aggregate_encoding_demands(&[desktop, phone]),
            Some(EncodingDemand {
                bitrate_bps: 10_000_000,
                fps: 30,
                gop: 3,
                shows_cursor: true,
                game_mode: false,
            })
        );
        assert_eq!(aggregate_encoding_demands(&[]), None);
    }

    #[test]
    fn rejected_reservation_does_not_prune_or_insert() {
        let key = |id| EncoderKey {
            target_pid: 0, target_window_id: 0, target_display_id: id, codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        drop(starts.reserve(vec![], key(1), 0).unwrap());
        assert_eq!(starts.reserve(vec![key(2)], key(3), 1).unwrap_err(), ReservationError::Capacity(1));
        assert!(starts.0.contains_key(&key(1)));
        assert_eq!(starts.0.len(), 1);
    }

    #[test]
    fn encoder_priority_lifecycle_retains_while_any_subscriber_active() {
        assert!(should_retain_encoder_priority(true, true));
        assert!(should_retain_encoder_priority(true, false));
        assert!(should_retain_encoder_priority(false, true));
        assert!(!should_retain_encoder_priority(false, false));
    }

    #[test]
    fn conflicting_admission_rules_do_not_mutate_reservations() {
        let key = |id| EncoderKey {
            target_pid: 0, target_window_id: 0, target_display_id: id, codec_id: 0,
        };
        let mut starts = EncoderStarts::default();
        let _opening = starts.reserve(vec![], key(1), 2).unwrap();
        let mut rules = ADMISSION.to_vec();
        rules[2].op = false;
        assert_eq!(
            starts.reserve_with(&rules, vec![], key(2), 2).unwrap_err(),
            ReservationError::Capacity(1)
        );
        rules.push(ADMISSION[2]);
        assert_eq!(
            starts.reserve_with(&rules, vec![], key(2), 2).unwrap_err(),
            ReservationError::Policy("TABLE_RULE_AMBIGUOUS")
        );
        assert!(starts.0.contains_key(&key(1)));
        assert_eq!(starts.0.len(), 1);
    }

    #[test]
    fn classifies_encoding_tiers_and_isolates_relay_clients() {
        assert_eq!(classify_encoding_tier(3_000_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(3_000_001, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(8_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(8_000_001, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(22_000_000, false), EncodingTier::High);
        assert_eq!(classify_encoding_tier(6_000_000, false), EncodingTier::Mid);
        assert_eq!(classify_encoding_tier(2_500_000, false), EncodingTier::Low);
        assert_eq!(classify_encoding_tier(12_000_000, true), EncodingTier::Low);
    }

    #[test]
    fn changing_or_conflicting_tier_rules_changes_resolution() {
        let mut rules = TIERS.to_vec();
        rules[1].op = EncodingTier::High;
        assert_eq!(classify_with(&rules, 2_500_000, false), Ok(EncodingTier::High));
        rules[1].fact = 0..=2_000_000;
        assert_eq!(classify_with(&rules, 2_500_000, false), Err("TABLE_NO_MATCH"));
        rules.push(TIERS[1].clone());
        rules.push(TierRule { state: false, fact: 2_000_001..=3_000_000, op: EncodingTier::High });
        assert_eq!(classify_with(&rules, 2_500_000, false), Err("TABLE_RULE_AMBIGUOUS"));
    }

    #[test]
    fn allocates_host_uplink_budget_proportionally_across_active_encoders() {
        let desktop_key = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 1,
        };
        let phone_key = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 0,
        };
        let mut demands = HashMap::new();
        demands.insert(
            desktop_key,
            EncodingDemand {
                bitrate_bps: 22_000_000,
                fps: 30,
                gop: 6,
                shows_cursor: true,
                game_mode: false,
            },
        );
        demands.insert(
            phone_key,
            EncodingDemand {
                bitrate_bps: 10_000_000,
                fps: 24,
                gop: 4,
                shows_cursor: false,
                game_mode: false,
            },
        );

        let allocated = allocate_uplink_budget(&demands, 24_000_000);
        let desktop_bps = allocated[&desktop_key].bitrate_bps;
        let phone_bps = allocated[&phone_key].bitrate_bps;
        assert!(desktop_bps + phone_bps <= 24_000_000);
        assert_eq!(desktop_bps, 16_500_000);
        assert_eq!(phone_bps, 7_500_000);
    }

    #[test]
    fn enforces_host_encoder_budget_while_allowing_unlimited_same_target_reuse() {
        let desktop_key = EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            codec_id: 0,
        };
        let app_a = EncoderKey {
            target_pid: 100,
            target_window_id: 1,
            target_display_id: 0,
            codec_id: 0,
        };
        let app_b = EncoderKey {
            target_pid: 200,
            target_window_id: 2,
            target_display_id: 0,
            codec_id: 0,
        };
        // 1x 4K desktop + 1x APP A active (2/2 budget used):
        let active = vec![desktop_key, app_a];
        // Another phone joining APP A shares the same encoder -> allowed!
        assert_eq!(can_admit_encoder(ADMISSION, &active, app_a, 2), Ok(true));
        let secondary_display = EncoderKey { target_display_id: 2, ..desktop_key };
        assert_eq!(can_admit_encoder(ADMISSION, &active, secondary_display, 2), Ok(false));
        // A new distinct APP B exceeds 2/2 budget -> blocked for user eviction choice!
        assert_eq!(can_admit_encoder(ADMISSION, &active, app_b, 2), Ok(false));
        // Once APP A or desktop is evicted -> admitted!
        assert_eq!(can_admit_encoder(ADMISSION, &[desktop_key], app_b, 2), Ok(true));
    }

    #[test]
    fn audio_subscribers_receive_pcm_only_when_enabled_and_cleanup_by_epoch() {
        let registry: AudioSubscriberRegistry = Arc::new(std::sync::Mutex::new(HashMap::new()));
        let (tx_on_raw, mut rx_on) = tokio::sync::mpsc::unbounded_channel();
        let (tx_on2_raw, mut rx_on2) = tokio::sync::mpsc::unbounded_channel();
        let (tx_off_raw, mut rx_off) = tokio::sync::mpsc::unbounded_channel();
        let tx_on = OutboundWsTx::new(tx_on_raw);
        let tx_on2 = OutboundWsTx::new(tx_on2_raw);
        let tx_off = OutboundWsTx::new(tx_off_raw);
        let enabled_on = Arc::new(AtomicBool::new(true));
        let enabled_off = Arc::new(AtomicBool::new(false));
        {
            let mut guard = registry.lock().unwrap();
            guard.insert("s-on".to_string(), AudioSubscriberEntry {
                epoch: 1,
                enabled: Arc::clone(&enabled_on),
                out_tx: tx_on,
                webrtc: None,
            });
            guard.insert("s-on2".to_string(), AudioSubscriberEntry {
                epoch: 1,
                enabled: Arc::clone(&enabled_on),
                out_tx: tx_on2,
                webrtc: None,
            });
            guard.insert("s-off".to_string(), AudioSubscriberEntry {
                epoch: 2,
                enabled: Arc::clone(&enabled_off),
                out_tx: tx_off,
                webrtc: None,
            });
        }
        let guard_on = AudioSubscriptionGuard {
            stream_id: "s-on".to_string(),
            epoch: 1,
            registry: Arc::clone(&registry),
        };
        publish_audio_pcm_to_subscribers(&registry, &[1000, -1000], 24_000);
        let (raw1, raw2) = match (
            rx_on.try_recv().expect("enabled subscriber 1 receives audio"),
            rx_on2.try_recv().expect("enabled subscriber 2 receives audio"),
        ) {
            (OutboundMessage::PreSerialized(a), OutboundMessage::PreSerialized(b)) => (a, b),
            _ => panic!("expected PreSerialized audio broadcast"),
        };
        assert!(Arc::ptr_eq(&raw1, &raw2), "audio fan-out must share identical Arc<str>");
        let msg: serde_json::Value = serde_json::from_str(&raw1).expect("valid audio json");
        assert_eq!(msg["type"], "remote-audio-data");
        assert_eq!(msg["payload"]["sampleRate"], 24_000);
        assert_eq!(msg["payload"]["channels"], 1);
        assert!(rx_off.try_recv().is_err());

        // Replace s-on with epoch 3: dropping old guard(epoch=1) must keep epoch=3 intact.
        {
            let (tx_new_raw, _) = tokio::sync::mpsc::unbounded_channel();
            registry.lock().unwrap().insert("s-on".to_string(), AudioSubscriberEntry {
                epoch: 3,
                enabled: Arc::new(AtomicBool::new(true)),
                out_tx: OutboundWsTx::new(tx_new_raw),
                webrtc: None,
            });
        }
        drop(guard_on);
        assert_eq!(registry.lock().unwrap().get("s-on").map(|e| e.epoch), Some(3));
    }

    #[test]
    fn audio_fanout_skips_legacy_json_when_binary_open_and_falls_back_per_subscriber() {
        let samples = [1234i16, -5678i16, 0i16];
        let (bin1_ws_tx, mut bin1_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let (bin2_ws_tx, mut bin2_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let (legacy_ws_tx, mut legacy_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let (race_ws_tx, mut race_ws_rx) = tokio::sync::mpsc::unbounded_channel();

        let received = std::sync::Mutex::new(Vec::<(usize, usize, Vec<u8>)>::new());
        let encode_calls = std::sync::atomic::AtomicUsize::new(0);

        // (id, has_open, send_succeeds)
        let targets = vec![
            (Some((1usize, true, true)), OutboundWsTx::new(bin1_ws_tx)),
            (Some((2usize, true, true)), OutboundWsTx::new(bin2_ws_tx)),
            (None, OutboundWsTx::new(legacy_ws_tx)),
            (Some((3usize, true, false)), OutboundWsTx::new(race_ws_tx)),
        ];

        fanout_audio_pcm(
            targets,
            &samples,
            48_000,
            |&(_id, open, _ok)| open,
            |rate, pcm| {
                encode_calls.fetch_add(1, Ordering::Relaxed);
                WebRtcStreamSession::encode_audio_pcm_frame(rate, pcm)
            },
            |&(id, _open, ok), packet| {
                if ok {
                    received.lock().unwrap().push((id, packet.as_ptr() as usize, packet.as_ref().to_vec()));
                }
                ok
            },
        );

        assert_eq!(encode_calls.load(Ordering::Relaxed), 1, "binary frame must be encoded once");
        let sent_bin = received.lock().unwrap();
        assert_eq!(sent_bin.len(), 2);
        assert_eq!(sent_bin[0].1, sent_bin[1].1, "binary fan-out must share identical backing buffer");
        assert_eq!(&sent_bin[0].2[..4], b"ZAU1");
        assert_eq!(u32::from_le_bytes(sent_bin[0].2[4..8].try_into().unwrap()), 48_000);
        assert_eq!(sent_bin[0].2.len(), 8 + samples.len() * 2);

        // Binary subscribers must NOT receive legacy Base64 JSON.
        assert!(bin1_ws_rx.try_recv().is_err());
        assert!(bin2_ws_rx.try_recv().is_err());

        // Legacy & closed-race subscribers DO receive legacy Base64 JSON.
        assert!(matches!(legacy_ws_rx.try_recv(), Ok(OutboundMessage::PreSerialized(_))));
        assert!(matches!(race_ws_rx.try_recv(), Ok(OutboundMessage::PreSerialized(_))));

        // When all enabled subscribers succeed over binary, zero legacy JSON messages are emitted.
        let (only_bin_ws_tx, mut only_bin_ws_rx) = tokio::sync::mpsc::unbounded_channel();
        let mut only_bin_sent = 0usize;
        fanout_audio_pcm(
            vec![(Some(()), OutboundWsTx::new(only_bin_ws_tx))],
            &samples,
            24_000,
            |()| true,
            WebRtcStreamSession::encode_audio_pcm_frame,
            |(), packet| {
                only_bin_sent += packet.len();
                true
            },
        );
        assert_eq!(only_bin_sent, 8 + samples.len() * 2);
        assert!(only_bin_ws_rx.try_recv().is_err());
    }

    #[test]
    fn paused_subscribers_drop_demand_to_1fps_without_starving_active_subscribers() {
        let k = EncoderKey { target_pid: 9, target_window_id: 2, target_display_id: 0, codec_id: 0 };
        let high = EncodingDemand { bitrate_bps: 6_000_000, fps: 30, gop: 2, shows_cursor: true, game_mode: false };
        let all_paused = vec![
            effective_subscriber_demand(1, k, high, false, true),
        ];
        let planned_paused = plan_demands(crate::encoder_fsm::ENCODER_TRANSITIONS, all_paused.into_iter(), 100_000_000).unwrap();
        assert_eq!(planned_paused[&k].fps, 1);
        assert_eq!(planned_paused[&k].bitrate_bps, MIN_ENCODER_BITRATE_BPS);

        let mixed = vec![
            effective_subscriber_demand(1, k, high, false, true),
            effective_subscriber_demand(1, k, high, true, false),
        ];
        let planned_mixed = plan_demands(crate::encoder_fsm::ENCODER_TRANSITIONS, mixed.into_iter(), 100_000_000).unwrap();
        assert_eq!(planned_mixed[&k].fps, 30);
        assert_eq!(planned_mixed[&k].bitrate_bps, 6_000_000);
    }

    #[test]
    fn converged_shared_encoder_prioritizes_active_lan_and_yields_to_active_wan_when_lan_unfocused() {
        let shared_key = EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 8,
            codec_id: 0,
        };
        let lan_demand = EncodingDemand {
            bitrate_bps: 22_000_000,
            fps: 60,
            gop: 6,
            shows_cursor: true,
            game_mode: false,
        };
        let wan_demand = EncodingDemand {
            bitrate_bps: 2_500_000,
            fps: 15,
            gop: 4,
            shows_cursor: true,
            game_mode: false,
        };

        // Case 1: Both LAN and WAN active -> LAN wins on shared encoder, LAN protect count = 1.
        let (planned_both, meta_both) = plan_demands_with_focus(
            crate::encoder_fsm::ENCODER_TRANSITIONS,
            [
                SubscriberProfileInput {
                    owner_conn_id: 1,
                    encoder_key: shared_key,
                    demand: lan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::LanDirect,
                    quality_lane: EncoderQualityLane::Sharp,
                },
                SubscriberProfileInput {
                    owner_conn_id: 2,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::Relay,
                    quality_lane: EncoderQualityLane::Smooth,
                },
            ]
            .into_iter(),
            100_000_000,
        )
        .unwrap();
        assert_eq!(planned_both[&shared_key].bitrate_bps, 22_000_000);
        assert_eq!(planned_both[&shared_key].fps, 60);
        assert_eq!(meta_both[&shared_key], (1, false));

        // Case 2: LAN unfocused (background), WAN focused -> WAN wins on the exact SAME encoder!
        let (planned_wan, meta_wan) = plan_demands_with_focus(
            crate::encoder_fsm::ENCODER_TRANSITIONS,
            [
                SubscriberProfileInput {
                    owner_conn_id: 1,
                    encoder_key: shared_key,
                    demand: lan_demand,
                    is_focused: false,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::LanDirect,
                    quality_lane: EncoderQualityLane::Sharp,
                },
                SubscriberProfileInput {
                    owner_conn_id: 2,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::Relay,
                    quality_lane: EncoderQualityLane::Smooth,
                },
            ]
            .into_iter(),
            100_000_000,
        )
        .unwrap();
        assert_eq!(planned_wan[&shared_key].bitrate_bps, 2_500_000);
        assert_eq!(planned_wan[&shared_key].fps, 15);
        assert_eq!(meta_wan[&shared_key], (1, true));

        // Case 3: Focused Smooth-lane LAN subscriber sharing with focused Relay subscriber
        // still preserves lan_count >= 1 so Relay RTCP congestion cannot ping-pong the encoder.
        let (planned_smooth_lan, meta_smooth_lan) = plan_demands_with_focus(
            crate::encoder_fsm::ENCODER_TRANSITIONS,
            [
                SubscriberProfileInput {
                    owner_conn_id: 1,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::LanDirect,
                    quality_lane: EncoderQualityLane::Smooth,
                },
                SubscriberProfileInput {
                    owner_conn_id: 2,
                    encoder_key: shared_key,
                    demand: wan_demand,
                    is_focused: true,
                    video_paused: false,
                    network_tier: SubscriberNetworkTier::Relay,
                    quality_lane: EncoderQualityLane::Smooth,
                },
            ]
            .into_iter(),
            100_000_000,
        )
        .unwrap();
        assert_eq!(planned_smooth_lan[&shared_key].bitrate_bps, 2_500_000);
        assert!(meta_smooth_lan[&shared_key].0 >= 1);
        assert!(meta_smooth_lan[&shared_key].1);
    }

    #[test]
    fn classifies_subscriber_client_class_by_prefix_and_geometry_fallback() {
        assert_eq!(classify_subscriber_client_class(Some("mac-abc123"), None), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("win-xyz"), None), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("desktop-1"), None), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("android-session-1"), Some("preserve")), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("ios-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("mobile-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("phone-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(Some("harmony-1"), None), SubscriberClientClass::Mobile);
        assert_eq!(classify_subscriber_client_class(None, Some("preserve")), SubscriberClientClass::Desktop);
        assert_eq!(classify_subscriber_client_class(Some("custom-client"), None), SubscriberClientClass::Mobile);
    }
}
