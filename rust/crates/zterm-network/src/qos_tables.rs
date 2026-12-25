// @chip:circuit-pure
//! Frozen `@table:decisions` VideoQoS cold policy tables and branchless resolvers.
//!
//! Zero handwritten `if` / `match`: every resolver evaluates through the shared
//! `pipeline_runtime::operators` base operator library (`lut`, `logic`,
//! `mux`, `cmp`, `arith`).

use crate::config::active_network_policy;
use crate::scenario::NetworkPathClass;
use pipeline_runtime::operators::{arith, cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VideoQualityPreference {
    Quality,
    Balanced,
    Smooth,
}

#[derive(Debug, Clone, Copy)]
pub struct WanInitialEncodeCapRule {
    pub path_class: NetworkPathClass,
    pub high_res_4k: Option<bool>,
    pub high_fps: Option<bool>,
    pub preference: Option<VideoQualityPreference>,
    pub cap: Option<(u32, u32, u32)>,
}

// (path_class, high_res_4k, high_fps, preference) -> conservative non-LAN initial (bitrate_bps, fps, sampling_scale_pct)
// All non-LAN paths start readable at full resolution (100%) and low bitrate, then climb only when link stays clean.
// @table:decisions id=zterm_network.wan_initial_encode_cap_rules object=VideoQos module=zterm_network
pub const WAN_INITIAL_ENCODE_CAP_RULES: &[WanInitialEncodeCapRule] = &[
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::Relay,
        high_res_4k: Some(true),
        high_fps: None,
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((1_000_000, 20, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::Relay,
        high_res_4k: Some(false),
        high_fps: None,
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((1_000_000, 20, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::Relay,
        high_res_4k: Some(true),
        high_fps: None,
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((1_500_000, 24, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::Relay,
        high_res_4k: Some(false),
        high_fps: None,
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((1_500_000, 24, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::Relay,
        high_res_4k: None,
        high_fps: None,
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((1_500_000, 24, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((2_000_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((2_500_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((2_500_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((2_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((2_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((2_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((2_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((2_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((2_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::LanDirect,
        high_res_4k: None,
        high_fps: None,
        preference: None,
        cap: None,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PliRecoveryAction {
    ReplayCachedIdr,
    ForceNormalKeyframe,
    ForceCompactRecoveryKeyframe { bitrate_pct: u32 },
}

pub const NON_LAN_MAX_REPLAY_IDR_BYTES: usize = 180_000;

#[derive(Debug, Clone, Copy)]
pub struct PliRecoveryFacts {
    pub consecutive_plis: u32,
    pub lan_direct: bool,
    pub cached_idr_bytes: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PliRecoveryPlan {
    pub cooldown_ms: u64,
    pub action: PliRecoveryAction,
}

#[derive(Debug, Clone, Copy)]
pub struct PliRecoveryRule {
    pub when: fn(&PliRecoveryFacts) -> bool,
    pub cooldown_ms: u64,
    pub action: PliRecoveryAction,
}

fn pli_lan_first(f: &PliRecoveryFacts) -> bool {
    logic::and(f.lan_direct, cmp::le(f.consecutive_plis, 1))
}
fn pli_lan_subsequent(f: &PliRecoveryFacts) -> bool {
    f.lan_direct
}
fn pli_wan_replay_small(f: &PliRecoveryFacts) -> bool {
    logic::and3(
        logic::not(f.lan_direct),
        cmp::le(f.consecutive_plis, 1),
        f.cached_idr_bytes
            .is_some_and(|b| cmp::le(b, NON_LAN_MAX_REPLAY_IDR_BYTES)),
    )
}
fn pli_wan_compact_75(f: &PliRecoveryFacts) -> bool {
    logic::and(logic::not(f.lan_direct), cmp::le(f.consecutive_plis, 2))
}
fn pli_wan_compact_50(f: &PliRecoveryFacts) -> bool {
    logic::and(logic::not(f.lan_direct), cmp::eq(f.consecutive_plis, 3))
}
fn pli_always(_f: &PliRecoveryFacts) -> bool {
    true
}

// (lan_direct, consecutive_plis, cached_idr_bytes) -> cooldown & keyframe recovery action
// On non-LAN links, never replay an oversized cached IDR; escalate directly to compact recovery IDRs.
// @table:decisions object=PliRecoveryPolicy module=zterm_network
pub const PLI_RECOVERY_ESCALATION_RULES: &[PliRecoveryRule] = &[
    PliRecoveryRule {
        when: pli_lan_first,
        cooldown_ms: 900,
        action: PliRecoveryAction::ReplayCachedIdr,
    },
    PliRecoveryRule {
        when: pli_lan_subsequent,
        cooldown_ms: 900,
        action: PliRecoveryAction::ForceNormalKeyframe,
    },
    PliRecoveryRule {
        when: pli_wan_replay_small,
        cooldown_ms: 900,
        action: PliRecoveryAction::ReplayCachedIdr,
    },
    PliRecoveryRule {
        when: pli_wan_compact_75,
        cooldown_ms: 1200,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 75 },
    },
    PliRecoveryRule {
        when: pli_wan_compact_50,
        cooldown_ms: 2000,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 50 },
    },
    PliRecoveryRule {
        when: pli_always,
        cooldown_ms: 2500,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 30 },
    },
];

pub fn resolve_pli_recovery_plan(
    consecutive_plis: u32,
    lan_direct: bool,
    cached_idr_bytes: Option<usize>,
) -> PliRecoveryPlan {
    let facts = PliRecoveryFacts {
        consecutive_plis,
        lan_direct,
        cached_idr_bytes,
    };
    lut::pla_ordered(
        PLI_RECOVERY_ESCALATION_RULES,
        |row| (row.when)(&facts),
        |row| {
            Ok(PliRecoveryPlan {
                cooldown_ms: row.cooldown_ms,
                action: row.action,
            })
        },
    )
    .expect("complete PLI recovery escalation rules")
}

#[derive(Debug, Clone, Copy)]
pub struct PliRecoveryBitrateCapRule {
    pub lan_direct: Option<bool>,
    pub relay_only: Option<bool>,
    pub cap_bps: Option<u32>,
}

// (lan_direct, relay_only) -> max bitrate cap for compact PLI recovery IDR (None = keyframe only, never crush LAN bitrate)
// @table:decisions id=zterm_network.pli_recovery_bitrate_cap_rules object=VideoQos module=zterm_network
pub const PLI_RECOVERY_BITRATE_CAP_RULES: &[PliRecoveryBitrateCapRule] = &[
    PliRecoveryBitrateCapRule {
        lan_direct: Some(true),
        relay_only: None,
        cap_bps: None,
    },
    PliRecoveryBitrateCapRule {
        lan_direct: Some(false),
        relay_only: Some(true),
        cap_bps: Some(2_500_000),
    },
    PliRecoveryBitrateCapRule {
        lan_direct: Some(false),
        relay_only: Some(false),
        cap_bps: Some(3_500_000),
    },
];

pub fn resolve_pli_recovery_cap_bps(lan_direct: bool, relay_only: bool) -> Option<u32> {
    lut::pla_unique(
        PLI_RECOVERY_BITRATE_CAP_RULES,
        |row| {
            logic::and(
                row.lan_direct.is_none_or(|v| cmp::eq(v, lan_direct)),
                row.relay_only.is_none_or(|v| cmp::eq(v, relay_only)),
            )
        },
        |row| Ok(row.cap_bps),
    )
    .expect("complete PLI recovery bitrate cap rules")
}

#[derive(Debug, Clone, Copy)]
pub struct QosAdaptiveCeilingProbePolicy {
    pub max_probe_bps: u32,
    pub max_probe_fps: u32,
    pub max_probe_jitter_ms: u32,
    pub clean_ticks_required: u8,
    pub step_num: u64,
    pub step_add_bps: u64,
    pub lan_game_floor_bps: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct QosAdaptiveCeilingProbeRule {
    pub path_class: NetworkPathClass,
    pub is_atlas: Option<bool>,
    pub high_res_4k: Option<bool>,
    pub policy: QosAdaptiveCeilingProbePolicy,
}

// (path_class, is_atlas, high_res_4k) -> adaptive upward bandwidth & FPS ceiling probing policy ("拓上限")
// @table:decisions id=zterm_network.qos_adaptive_ceiling_probe_rules object=VideoQos module=zterm_network
pub const QOS_ADAPTIVE_CEILING_PROBE_RULES: &[QosAdaptiveCeilingProbeRule] = &[
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::LanDirect,
        is_atlas: Some(true),
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 80_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 200,
            clean_ticks_required: 2,
            step_num: 135,
            step_add_bps: 4_000_000,
            lan_game_floor_bps: 12_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::LanDirect,
        is_atlas: Some(false),
        high_res_4k: Some(false),
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 80_000_000,
            max_probe_fps: 120,
            max_probe_jitter_ms: 200,
            clean_ticks_required: 2,
            step_num: 135,
            step_add_bps: 4_000_000,
            lan_game_floor_bps: 12_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::LanDirect,
        is_atlas: Some(false),
        high_res_4k: Some(true),
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 80_000_000,
            max_probe_fps: 90,
            max_probe_jitter_ms: 200,
            clean_ticks_required: 2,
            step_num: 135,
            step_add_bps: 4_000_000,
            lan_game_floor_bps: 12_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::WanDirect,
        is_atlas: Some(true),
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 25_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 50,
            clean_ticks_required: 4,
            step_num: 120,
            step_add_bps: 1_000_000,
            lan_game_floor_bps: 2_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::WanDirect,
        is_atlas: Some(false),
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 25_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 50,
            clean_ticks_required: 4,
            step_num: 120,
            step_add_bps: 1_000_000,
            lan_game_floor_bps: 2_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::Relay,
        is_atlas: None,
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 8_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 50,
            clean_ticks_required: 10,
            step_num: 108,
            step_add_bps: 150_000,
            lan_game_floor_bps: 1_000_000,
        },
    },
];

pub fn apply_locked_probe_config(
    path_class: NetworkPathClass,
    base: QosAdaptiveCeilingProbePolicy,
) -> QosAdaptiveCeilingProbePolicy {
    let cfg = active_network_policy().profile.probe;
    let is_lan = cmp::eq(path_class, NetworkPathClass::LanDirect);
    let is_wan = cmp::eq(path_class, NetworkPathClass::WanDirect);
    let clean_ticks_required = mux::priority_mux(
        [
            (is_lan, cfg.lan_clean_ticks_required),
            (is_wan, cfg.wan_clean_ticks_required),
        ],
        cfg.relay_clean_ticks_required,
    );
    let step_num = mux::priority_mux(
        [(is_lan, cfg.lan_step_num), (is_wan, cfg.wan_step_num)],
        cfg.relay_step_num,
    );
    let step_add_bps = mux::priority_mux(
        [
            (is_lan, cfg.lan_step_add_bps),
            (is_wan, cfg.wan_step_add_bps),
        ],
        cfg.relay_step_add_bps,
    );
    let max_probe_jitter_ms = mux::priority_mux(
        [
            (is_lan, base.max_probe_jitter_ms),
            (is_wan, cfg.wan_max_jitter_ms),
        ],
        cfg.relay_max_jitter_ms,
    );
    QosAdaptiveCeilingProbePolicy {
        clean_ticks_required,
        step_num,
        step_add_bps,
        max_probe_jitter_ms,
        ..base
    }
}

pub fn resolve_qos_adaptive_ceiling_probe_policy(
    path_class: NetworkPathClass,
    high_res_4k: bool,
    is_atlas: bool,
) -> QosAdaptiveCeilingProbePolicy {
    let base = lut::pla_unique(
        QOS_ADAPTIVE_CEILING_PROBE_RULES,
        |row| {
            logic::and3(
                cmp::eq(row.path_class, path_class),
                row.is_atlas.is_none_or(|v| cmp::eq(v, is_atlas)),
                row.high_res_4k.is_none_or(|v| cmp::eq(v, high_res_4k)),
            )
        },
        |row| Ok(row.policy),
    )
    .expect("complete QOS adaptive ceiling probe rules");
    apply_locked_probe_config(path_class, base)
}

#[derive(Debug, Clone, Copy)]
pub struct QosPreferencePriorityPolicy {
    pub probe_fps_first: bool,
    pub congestion_shed_bitrate_before_fps: bool,
    pub fps_probe_min_bps: u32,
    pub bps_probe_min_fps: u32,
}// preference -> ordering priority across resolution / FPS / bitrate during probing & congestion
// @table:decisions id=zterm_network.qos_preference_priority_rules object=VideoQosPreferencePolicy module=zterm_network
pub const QOS_PREFERENCE_PRIORITY_RULES: &[(VideoQualityPreference, QosPreferencePriorityPolicy)] = &[
    (VideoQualityPreference::Quality, QosPreferencePriorityPolicy {
            probe_fps_first: false,
            congestion_shed_bitrate_before_fps: false,
            fps_probe_min_bps: 4_000_000,
            bps_probe_min_fps: 0,
        }),
    (VideoQualityPreference::Balanced, QosPreferencePriorityPolicy {
            probe_fps_first: false,
            congestion_shed_bitrate_before_fps: false,
            fps_probe_min_bps: 2_500_000,
            bps_probe_min_fps: 0,
        }),
    (VideoQualityPreference::Smooth, QosPreferencePriorityPolicy {
            probe_fps_first: true,
            congestion_shed_bitrate_before_fps: true,
            fps_probe_min_bps: 0,
            bps_probe_min_fps: 60,
        }),
];

pub fn resolve_qos_preference_priority_policy(
    preference: VideoQualityPreference,
) -> QosPreferencePriorityPolicy {
    lut::pla_unique(
        QOS_PREFERENCE_PRIORITY_RULES,
        |row| cmp::eq(row.0, preference),
        |row| Ok(row.1),
    )
    .expect("complete QOS preference priority rules")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubscriberQosApplyMode {
    AdjustEncoderAndPacer,
    MatchSharedEncoderPacerOnly,
}

#[derive(Debug, Clone, Copy)]
pub struct SubscriberQosApplyRule {
    pub exclusive_encoder: Option<bool>,
    pub is_lan_direct: Option<bool>,
    pub has_lan_subscriber: Option<bool>,
    pub has_wan_subscriber: Option<bool>,
    pub explicit_lan_primary: Option<bool>,
    pub mode: SubscriberQosApplyMode,
}

// (exclusive_encoder, is_lan_direct, has_lan_subscriber, has_wan_subscriber, explicit_lan_primary) -> whether QoS adjusts capture or matches pacer only
// When WAN and LAN share an encoder without explicit LAN primary, WAN ALWAYS leads and LAN yields peacefully.
// @table:decisions id=zterm_network.subscriber_qos_apply_rules object=VideoQos module=zterm_network
pub const SUBSCRIBER_QOS_APPLY_RULES: &[SubscriberQosApplyRule] = &[
    SubscriberQosApplyRule {
        exclusive_encoder: Some(true),
        is_lan_direct: None,
        has_lan_subscriber: None,
        has_wan_subscriber: None,
        explicit_lan_primary: None,
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(true),
        has_lan_subscriber: None,
        has_wan_subscriber: Some(false),
        explicit_lan_primary: None,
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(true),
        has_lan_subscriber: None,
        has_wan_subscriber: Some(true),
        explicit_lan_primary: Some(true),
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(true),
        has_lan_subscriber: None,
        has_wan_subscriber: Some(true),
        explicit_lan_primary: Some(false),
        mode: SubscriberQosApplyMode::MatchSharedEncoderPacerOnly,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(false),
        has_lan_subscriber: Some(true),
        has_wan_subscriber: None,
        explicit_lan_primary: Some(true),
        mode: SubscriberQosApplyMode::MatchSharedEncoderPacerOnly,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(false),
        has_lan_subscriber: Some(true),
        has_wan_subscriber: None,
        explicit_lan_primary: Some(false),
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(false),
        has_lan_subscriber: Some(false),
        has_wan_subscriber: None,
        explicit_lan_primary: None,
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
];

pub fn resolve_subscriber_qos_apply_mode(
    exclusive_encoder: bool,
    is_lan_direct: bool,
    has_lan_subscriber: bool,
    has_wan_subscriber: bool,
    explicit_lan_primary: bool,
) -> SubscriberQosApplyMode {
    lut::pla_unique(
        SUBSCRIBER_QOS_APPLY_RULES,
        |row| {
            logic::all(&[
                row.exclusive_encoder
                    .is_none_or(|v| cmp::eq(v, exclusive_encoder)),
                row.is_lan_direct.is_none_or(|v| cmp::eq(v, is_lan_direct)),
                row.has_lan_subscriber
                    .is_none_or(|v| cmp::eq(v, has_lan_subscriber)),
                row.has_wan_subscriber
                    .is_none_or(|v| cmp::eq(v, has_wan_subscriber)),
                row.explicit_lan_primary
                    .is_none_or(|v| cmp::eq(v, explicit_lan_primary)),
            ])
        },
        |row| Ok(row.mode),
    )
    .unwrap_or(SubscriberQosApplyMode::MatchSharedEncoderPacerOnly)
}

pub const COMPACT_WINDOW_LOCK_MAX_PIXELS: u64 = 1_200_000;

#[derive(Debug, Clone, Copy)]
pub struct ResolutionLockRule {
    pub is_fullscreen_display: bool,
    pub shared_multi_subscriber: Option<bool>,
    pub compact_window: Option<bool>,
    pub lock_full_resolution: bool,
}

// (is_fullscreen_display, shared_multi_subscriber, compact_window <= 1.2MP) -> lock full 100% sampling resolution
// @table:decisions id=zterm_network.resolution_lock_rules object=VideoQos module=zterm_network
pub const RESOLUTION_LOCK_RULES: &[ResolutionLockRule] = &[
    ResolutionLockRule {
        is_fullscreen_display: true,
        shared_multi_subscriber: None,
        compact_window: None,
        lock_full_resolution: true,
    },
    ResolutionLockRule {
        is_fullscreen_display: false,
        shared_multi_subscriber: Some(true),
        compact_window: None,
        lock_full_resolution: true,
    },
    ResolutionLockRule {
        is_fullscreen_display: false,
        shared_multi_subscriber: Some(false),
        compact_window: Some(true),
        lock_full_resolution: true,
    },
    ResolutionLockRule {
        is_fullscreen_display: false,
        shared_multi_subscriber: Some(false),
        compact_window: Some(false),
        lock_full_resolution: false,
    },
];

pub fn should_lock_full_resolution(
    is_fullscreen_display: bool,
    frame_pixels: u64,
    shared_multi_subscriber: bool,
) -> bool {
    let compact_window = logic::and(
        cmp::gt(frame_pixels, 0),
        cmp::le(frame_pixels, COMPACT_WINDOW_LOCK_MAX_PIXELS),
    );
    lut::pla_unique(
        RESOLUTION_LOCK_RULES,
        |row| {
            logic::and3(
                cmp::eq(row.is_fullscreen_display, is_fullscreen_display),
                row.shared_multi_subscriber
                    .is_none_or(|v| cmp::eq(v, shared_multi_subscriber)),
                row.compact_window.is_none_or(|v| cmp::eq(v, compact_window)),
            )
        },
        |row| Ok(row.lock_full_resolution),
    )
    .unwrap_or(logic::or(is_fullscreen_display, shared_multi_subscriber))
}

#[derive(Debug, Clone, Copy)]
pub struct StreamStartupRateRule {
    pub path_class: NetworkPathClass,
    pub preference: Option<VideoQualityPreference>,
    pub high_fps: Option<bool>,
    pub bitrate_bps: u32,
    pub fps: u32,
}

// Single authoritative startup rate table for VideoQoS controllers and ICE-connected transitions.
// @table:decisions id=zterm_network.stream_startup_rate_rules object=VideoQos module=zterm_network
pub const STREAM_STARTUP_RATE_RULES: &[StreamStartupRateRule] = &[
    StreamStartupRateRule {
        path_class: NetworkPathClass::Relay,
        preference: Some(VideoQualityPreference::Smooth),
        high_fps: None,
        bitrate_bps: 1_000_000,
        fps: 20,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::Relay,
        preference: Some(VideoQualityPreference::Balanced),
        high_fps: None,
        bitrate_bps: 1_500_000,
        fps: 24,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::Relay,
        preference: Some(VideoQualityPreference::Quality),
        high_fps: None,
        bitrate_bps: 1_500_000,
        fps: 24,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Smooth),
        high_fps: Some(false),
        bitrate_bps: 2_000_000,
        fps: 30,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Smooth),
        high_fps: Some(true),
        bitrate_bps: 2_000_000,
        fps: 60,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Balanced),
        high_fps: Some(false),
        bitrate_bps: 2_500_000,
        fps: 30,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Balanced),
        high_fps: Some(true),
        bitrate_bps: 2_500_000,
        fps: 60,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Quality),
        high_fps: Some(false),
        bitrate_bps: 2_500_000,
        fps: 30,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Quality),
        high_fps: Some(true),
        bitrate_bps: 2_500_000,
        fps: 60,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::LanDirect,
        preference: None,
        high_fps: Some(false),
        bitrate_bps: 12_000_000,
        fps: 60,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::LanDirect,
        preference: None,
        high_fps: Some(true),
        bitrate_bps: 16_000_000,
        fps: 60,
    },
];

pub fn resolve_stream_startup_rate(
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
    high_fps: bool,
) -> (u32, u32) {
    lut::pla_unique(
        STREAM_STARTUP_RATE_RULES,
        |row| {
            logic::and3(
                cmp::eq(row.path_class, path_class),
                row.preference.is_none_or(|v| cmp::eq(v, preference)),
                row.high_fps.is_none_or(|v| cmp::eq(v, high_fps)),
            )
        },
        |row| Ok((row.bitrate_bps, row.fps)),
    )
    .expect("complete disjoint STREAM_STARTUP_RATE_RULES")
}

#[derive(Debug, Clone, Copy)]
pub struct SevereCutFactorRule {
    pub min_loss_pct: u8,
    pub max_loss_pct_excl: u8,
    pub high_fps: Option<bool>,
    pub bitrate_num: u64,
    pub bitrate_den: u64,
    pub fps_steps: usize,
}

// (loss_pct, high_fps) -> multiplicative cut & FPS step-down
// @table:decisions id=zterm_network.severe_cut_factor_rules object=VideoQos module=zterm_network
pub const SEVERE_CUT_FACTOR_RULES: &[SevereCutFactorRule] = &[
    SevereCutFactorRule {
        min_loss_pct: 50,
        max_loss_pct_excl: u8::MAX,
        high_fps: None,
        bitrate_num: 35,
        bitrate_den: 100,
        fps_steps: 2,
    },
    SevereCutFactorRule {
        min_loss_pct: 20,
        max_loss_pct_excl: 50,
        high_fps: None,
        bitrate_num: 50,
        bitrate_den: 100,
        fps_steps: 2,
    },
    SevereCutFactorRule {
        min_loss_pct: 0,
        max_loss_pct_excl: 20,
        high_fps: Some(true),
        bitrate_num: 70,
        bitrate_den: 100,
        fps_steps: 2,
    },
    SevereCutFactorRule {
        min_loss_pct: 0,
        max_loss_pct_excl: 20,
        high_fps: Some(false),
        bitrate_num: 65,
        bitrate_den: 100,
        fps_steps: 1,
    },
];

pub fn resolve_severe_cut_factor(high_fps: bool, loss_pct: u8) -> SevereCutFactorRule {
    lut::pla_unique(
        SEVERE_CUT_FACTOR_RULES,
        |row| {
            logic::and(
                cmp::in_range_half_open(loss_pct, row.min_loss_pct, row.max_loss_pct_excl),
                row.high_fps.is_none_or(|v| cmp::eq(v, high_fps)),
            )
        },
        |row| Ok(*row),
    )
    .unwrap_or(SEVERE_CUT_FACTOR_RULES[0])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QosDegradeBitrateOp {
    HoldOnModerateCutOnSevere,
    CutAllToFloor,
}

// @table:decisions id=zterm_network.qosdegradationstagerule object=VideoQos module=zterm_network
#[derive(Clone, Copy)]
pub struct QosDegradationStageRule {
    pub fps_above_quality_gate: Option<bool>,
    pub fps_above_floor: Option<bool>,
    pub bitrate_above_floor: Option<bool>,
    pub step_fps: bool,
    pub bitrate_op: QosDegradeBitrateOp,
    pub at_final_stage: bool,
}

pub const QOS_DEGRADATION_STAGE_RULES: &[QosDegradationStageRule] = &[
    QosDegradationStageRule {
        fps_above_quality_gate: Some(true),
        fps_above_floor: None,
        bitrate_above_floor: None,
        step_fps: true,
        bitrate_op: QosDegradeBitrateOp::HoldOnModerateCutOnSevere,
        at_final_stage: false,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(false),
        fps_above_floor: Some(true),
        bitrate_above_floor: None,
        step_fps: true,
        bitrate_op: QosDegradeBitrateOp::CutAllToFloor,
        at_final_stage: false,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(false),
        fps_above_floor: Some(false),
        bitrate_above_floor: Some(true),
        step_fps: false,
        bitrate_op: QosDegradeBitrateOp::CutAllToFloor,
        at_final_stage: false,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(false),
        fps_above_floor: Some(false),
        bitrate_above_floor: Some(false),
        step_fps: false,
        bitrate_op: QosDegradeBitrateOp::CutAllToFloor,
        at_final_stage: true,
    },
];

pub fn resolve_qos_degradation_stage(
    fps_above_quality_gate: bool,
    fps_above_floor: bool,
    bitrate_above_floor: bool,
) -> QosDegradationStageRule {
    lut::pla_unique(
        QOS_DEGRADATION_STAGE_RULES,
        |row| {
            logic::and3(
                row.fps_above_quality_gate
                    .is_none_or(|v| cmp::eq(v, fps_above_quality_gate)),
                row.fps_above_floor
                    .is_none_or(|v| cmp::eq(v, fps_above_floor)),
                row.bitrate_above_floor
                    .is_none_or(|v| cmp::eq(v, bitrate_above_floor)),
            )
        },
        |row| Ok(*row),
    )
    .unwrap_or(QOS_DEGRADATION_STAGE_RULES[3])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResolutionDegradeAction {
    KeepFull100,
    HoldCurrent,
    StepDownOneGradient,
}

#[derive(Clone, Copy)]
pub struct ResolutionDegradePolicyRule {
    pub is_lan_direct: bool,
    pub resolution_locked: Option<bool>,
    pub preference: Option<VideoQualityPreference>,
    pub at_final_stage: Option<bool>,
    pub sampling_above_floor: Option<bool>,
    pub action: ResolutionDegradeAction,
}

// Strict resolution preservation table:
// - Never auto-downscale on LAN, locked (fullscreen / shared / compact), Quality, or Balanced.
// - Smooth mode ONLY steps down one gradient notch at the final stage (FPS and bitrate both at floor).
// @table:decisions object=VideoQosResolutionDegradePolicy module=zterm_network
pub const RESOLUTION_DEGRADE_POLICY_RULES: &[ResolutionDegradePolicyRule] = &[
    ResolutionDegradePolicyRule {
        is_lan_direct: true,
        resolution_locked: None,
        preference: None,
        at_final_stage: None,
        sampling_above_floor: None,
        action: ResolutionDegradeAction::KeepFull100,
    },
    ResolutionDegradePolicyRule {
        is_lan_direct: false,
        resolution_locked: Some(true),
        preference: None,
        at_final_stage: None,
        sampling_above_floor: None,
        action: ResolutionDegradeAction::KeepFull100,
    },
    ResolutionDegradePolicyRule {
        is_lan_direct: false,
        resolution_locked: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        at_final_stage: None,
        sampling_above_floor: None,
        action: ResolutionDegradeAction::KeepFull100,
    },
    ResolutionDegradePolicyRule {
        is_lan_direct: false,
        resolution_locked: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        at_final_stage: None,
        sampling_above_floor: None,
        action: ResolutionDegradeAction::KeepFull100,
    },
    ResolutionDegradePolicyRule {
        is_lan_direct: false,
        resolution_locked: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        at_final_stage: Some(false),
        sampling_above_floor: None,
        action: ResolutionDegradeAction::HoldCurrent,
    },
    ResolutionDegradePolicyRule {
        is_lan_direct: false,
        resolution_locked: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        at_final_stage: Some(true),
        sampling_above_floor: Some(true),
        action: ResolutionDegradeAction::StepDownOneGradient,
    },
    ResolutionDegradePolicyRule {
        is_lan_direct: false,
        resolution_locked: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        at_final_stage: Some(true),
        sampling_above_floor: Some(false),
        action: ResolutionDegradeAction::HoldCurrent,
    },
];

pub fn resolve_resolution_degrade_action(
    is_lan_direct: bool,
    preference: VideoQualityPreference,
    resolution_locked: bool,
    at_final_stage: bool,
    sampling_above_floor: bool,
) -> ResolutionDegradeAction {
    lut::pla_unique(
        RESOLUTION_DEGRADE_POLICY_RULES,
        |row| {
            logic::all(&[
                cmp::eq(row.is_lan_direct, is_lan_direct),
                row.resolution_locked
                    .is_none_or(|v| cmp::eq(v, resolution_locked)),
                row.preference.is_none_or(|v| cmp::eq(v, preference)),
                row.at_final_stage
                    .is_none_or(|v| cmp::eq(v, at_final_stage)),
                row.sampling_above_floor
                    .is_none_or(|v| cmp::eq(v, sampling_above_floor)),
            ])
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint RESOLUTION_DEGRADE_POLICY_RULES")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SamplingGradientDirection {
    StepDown,
    StepUp,
}

#[derive(Clone, Copy)]
pub struct SamplingGradientStepRule {
    pub direction: SamplingGradientDirection,
    pub min_pct: u32,
    pub max_pct_incl: u32,
    pub next_pct: u32,
}

// Gentle 10% sampling gradient ladder: 100 <-> 90 <-> 80 <-> 70 <-> 60 <-> 50.
// @table:decisions id=zterm_network.sampling_gradient_step_rules object=VideoQos module=zterm_network
pub const SAMPLING_GRADIENT_STEP_RULES: &[SamplingGradientStepRule] = &[
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepDown,
        min_pct: 91,
        max_pct_incl: u32::MAX,
        next_pct: 90,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepDown,
        min_pct: 81,
        max_pct_incl: 90,
        next_pct: 80,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepDown,
        min_pct: 71,
        max_pct_incl: 80,
        next_pct: 70,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepDown,
        min_pct: 61,
        max_pct_incl: 70,
        next_pct: 60,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepDown,
        min_pct: 0,
        max_pct_incl: 60,
        next_pct: 50,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepUp,
        min_pct: 0,
        max_pct_incl: 59,
        next_pct: 60,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepUp,
        min_pct: 60,
        max_pct_incl: 69,
        next_pct: 70,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepUp,
        min_pct: 70,
        max_pct_incl: 79,
        next_pct: 80,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepUp,
        min_pct: 80,
        max_pct_incl: 89,
        next_pct: 90,
    },
    SamplingGradientStepRule {
        direction: SamplingGradientDirection::StepUp,
        min_pct: 90,
        max_pct_incl: u32::MAX,
        next_pct: 100,
    },
];

pub fn resolve_sampling_gradient_step(
    current_scale_pct: u32,
    direction: SamplingGradientDirection,
    floor_pct: u32,
) -> u32 {
    let raw = lut::pla_unique(
        SAMPLING_GRADIENT_STEP_RULES,
        |row| {
            logic::and(
                cmp::eq(row.direction, direction),
                cmp::in_range_incl(current_scale_pct, row.min_pct, row.max_pct_incl),
            )
        },
        |row| Ok(row.next_pct),
    )
    .expect("complete disjoint SAMPLING_GRADIENT_STEP_RULES");
    arith::clamp_u32(raw, floor_pct, 100)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QosRecoverOp {
    RampBitrateOnly,
    StepUpSamplingAndRampBitrate,
    StepUpFpsAndRampBitrate,
}

#[derive(Clone, Copy)]
pub struct QosRecoveryStageRule {
    pub lan_direct: Option<bool>,
    pub sampling_below_full: Option<bool>,
    pub bitrate_at_floor: Option<bool>,
    pub op: QosRecoverOp,
}

// @table:decisions object=VideoQosRecoveryStagePolicy module=zterm_network
pub const QOS_RECOVERY_STAGE_RULES: &[QosRecoveryStageRule] = &[
    QosRecoveryStageRule {
        lan_direct: Some(true),
        sampling_below_full: None,
        bitrate_at_floor: None,
        op: QosRecoverOp::StepUpFpsAndRampBitrate,
    },
    QosRecoveryStageRule {
        lan_direct: Some(false),
        sampling_below_full: Some(true),
        bitrate_at_floor: Some(true),
        op: QosRecoverOp::RampBitrateOnly,
    },
    QosRecoveryStageRule {
        lan_direct: Some(false),
        sampling_below_full: Some(true),
        bitrate_at_floor: Some(false),
        op: QosRecoverOp::StepUpSamplingAndRampBitrate,
    },
    QosRecoveryStageRule {
        lan_direct: Some(false),
        sampling_below_full: Some(false),
        bitrate_at_floor: None,
        op: QosRecoverOp::StepUpFpsAndRampBitrate,
    },
];

pub fn resolve_qos_recovery_stage(
    lan_direct: bool,
    sampling_below_full: bool,
    bitrate_at_floor: bool,
) -> QosRecoveryStageRule {
    lut::pla_unique(
        QOS_RECOVERY_STAGE_RULES,
        |row| {
            logic::and3(
                row.lan_direct.is_none_or(|v| cmp::eq(v, lan_direct)),
                row.sampling_below_full
                    .is_none_or(|v| cmp::eq(v, sampling_below_full)),
                row.bitrate_at_floor
                    .is_none_or(|v| cmp::eq(v, bitrate_at_floor)),
            )
        },
        |row| Ok(*row),
    )
    .expect("complete disjoint QOS_RECOVERY_STAGE_RULES")
}

#[derive(Debug, Clone, Copy)]
pub struct QosRoutePreferencePolicy {
    pub sampling_floor: u32,
    pub learned_ceiling_hold_secs: u64,
    pub learned_ceiling_relax_num: u64,
    pub learned_ceiling_relax_add_bps: u64,
    pub post_cut_clean_secs: u64,
    pub ramp_interval_secs: u64,
    pub ramp_max_jitter_ms: u32,
    pub ramp_num: u64,
    pub ramp_add_bps: u64,
    pub post_cut_clean_required: u8,
    pub ramp_clean_interval: u8,
    pub min_bitrate_pct_of_ceiling: u64,
    pub min_bitrate_bps: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct QosRoutePreferenceRule {
    pub path_class: NetworkPathClass,
    pub preference: VideoQualityPreference,
    pub policy: QosRoutePreferencePolicy,
}

// @table:decisions id=zterm_network.qos_route_preference_rules object=VideoQos module=zterm_network
pub const QOS_ROUTE_PREFERENCE_RULES: &[QosRoutePreferenceRule] = &[
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::LanDirect,
        preference: VideoQualityPreference::Quality,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 4,
            learned_ceiling_relax_num: 115,
            learned_ceiling_relax_add_bps: 0,
            post_cut_clean_secs: 3,
            ramp_interval_secs: 3,
            ramp_max_jitter_ms: 250,
            ramp_num: 145,
            ramp_add_bps: 1_500_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 40,
            min_bitrate_bps: 2_000_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::LanDirect,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 4,
            learned_ceiling_relax_num: 115,
            learned_ceiling_relax_add_bps: 0,
            post_cut_clean_secs: 3,
            ramp_interval_secs: 3,
            ramp_max_jitter_ms: 250,
            ramp_num: 140,
            ramp_add_bps: 1_200_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 2_000_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::LanDirect,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 6,
            learned_ceiling_relax_num: 115,
            learned_ceiling_relax_add_bps: 0,
            post_cut_clean_secs: 3,
            ramp_interval_secs: 3,
            ramp_max_jitter_ms: 250,
            ramp_num: 130,
            ramp_add_bps: 500_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_200_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Quality,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 45,
            learned_ceiling_relax_num: 112,
            learned_ceiling_relax_add_bps: 250_000,
            post_cut_clean_secs: 15,
            ramp_interval_secs: 8,
            ramp_max_jitter_ms: 50,
            ramp_num: 115,
            ramp_add_bps: 300_000,
            post_cut_clean_required: 4,
            ramp_clean_interval: 3,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_200_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 45,
            learned_ceiling_relax_num: 112,
            learned_ceiling_relax_add_bps: 250_000,
            post_cut_clean_secs: 15,
            ramp_interval_secs: 8,
            ramp_max_jitter_ms: 50,
            ramp_num: 115,
            ramp_add_bps: 300_000,
            post_cut_clean_required: 4,
            ramp_clean_interval: 3,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 800_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 45,
            learned_ceiling_relax_num: 112,
            learned_ceiling_relax_add_bps: 250_000,
            post_cut_clean_secs: 15,
            ramp_interval_secs: 8,
            ramp_max_jitter_ms: 50,
            ramp_num: 115,
            ramp_add_bps: 300_000,
            post_cut_clean_required: 4,
            ramp_clean_interval: 3,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 500_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::Relay,
        preference: VideoQualityPreference::Quality,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 120,
            learned_ceiling_relax_num: 105,
            learned_ceiling_relax_add_bps: 50_000,
            post_cut_clean_secs: 45,
            ramp_interval_secs: 30,
            ramp_max_jitter_ms: 50,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 8,
            ramp_clean_interval: 6,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_000_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::Relay,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 120,
            learned_ceiling_relax_num: 105,
            learned_ceiling_relax_add_bps: 50_000,
            post_cut_clean_secs: 45,
            ramp_interval_secs: 30,
            ramp_max_jitter_ms: 50,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 8,
            ramp_clean_interval: 6,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 800_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::Relay,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 120,
            learned_ceiling_relax_num: 105,
            learned_ceiling_relax_add_bps: 50_000,
            post_cut_clean_secs: 45,
            ramp_interval_secs: 30,
            ramp_max_jitter_ms: 50,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 8,
            ramp_clean_interval: 6,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 500_000,
        },
    },
];

pub fn resolve_qos_route_preference_policy(
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
) -> QosRoutePreferencePolicy {
    lut::pla_unique(
        QOS_ROUTE_PREFERENCE_RULES,
        |row| logic::and(cmp::eq(row.path_class, path_class), cmp::eq(row.preference, preference)),
        |row| Ok(row.policy),
    )
    .unwrap_or(QOS_ROUTE_PREFERENCE_RULES[4].policy)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QueueOverflowAttributionRule {
    pub path_class: NetworkPathClass,
    pub overflow_recent_raw: bool,
    pub has_loss: Option<bool>,
    pub high_jitter: Option<bool>,
    pub treat_as_congestion: bool,
}

// Local pacer queue overflow attribution:
// - Relay stays strict (always counts as congestion to protect shared relay buffers).
// - WanDirect & LanDirect only count overflow as network congestion when accompanied by
//   actual packet loss (>0%) or elevated jitter (>=50ms WAN / >=80ms LAN), preventing
//   local 4K IDR pacer backpressure from permanently locking bitrate discovery at 2.5 Mbps.
// @table:decisions id=zterm_network.queue_overflow_attribution_rules object=VideoQos module=zterm_network
pub const QUEUE_OVERFLOW_ATTRIBUTION_RULES: &[QueueOverflowAttributionRule] = &[
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::Relay,
        overflow_recent_raw: false,
        has_loss: None,
        high_jitter: None,
        treat_as_congestion: false,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::Relay,
        overflow_recent_raw: true,
        has_loss: None,
        high_jitter: None,
        treat_as_congestion: true,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::WanDirect,
        overflow_recent_raw: false,
        has_loss: None,
        high_jitter: None,
        treat_as_congestion: false,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::WanDirect,
        overflow_recent_raw: true,
        has_loss: Some(true),
        high_jitter: None,
        treat_as_congestion: true,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::WanDirect,
        overflow_recent_raw: true,
        has_loss: Some(false),
        high_jitter: Some(true),
        treat_as_congestion: true,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::WanDirect,
        overflow_recent_raw: true,
        has_loss: Some(false),
        high_jitter: Some(false),
        treat_as_congestion: false,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::LanDirect,
        overflow_recent_raw: false,
        has_loss: None,
        high_jitter: None,
        treat_as_congestion: false,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::LanDirect,
        overflow_recent_raw: true,
        has_loss: Some(true),
        high_jitter: None,
        treat_as_congestion: true,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::LanDirect,
        overflow_recent_raw: true,
        has_loss: Some(false),
        high_jitter: Some(true),
        treat_as_congestion: true,
    },
    QueueOverflowAttributionRule {
        path_class: NetworkPathClass::LanDirect,
        overflow_recent_raw: true,
        has_loss: Some(false),
        high_jitter: Some(false),
        treat_as_congestion: false,
    },
];

pub fn resolve_queue_overflow_congestion(
    path_class: NetworkPathClass,
    overflow_recent_raw: bool,
    loss_pct: u8,
    jitter_ms: u32,
) -> bool {
    let jitter_threshold = mux::mux2(cmp::eq(path_class, NetworkPathClass::LanDirect), 80u32, 50u32);
    let has_loss = cmp::gt(loss_pct, 0u8);
    let high_jitter = cmp::ge(jitter_ms, jitter_threshold);
    lut::pla_unique(
        QUEUE_OVERFLOW_ATTRIBUTION_RULES,
        |row| {
            logic::all(&[
                cmp::eq(row.path_class, path_class),
                cmp::eq(row.overflow_recent_raw, overflow_recent_raw),
                row.has_loss.is_none_or(|v| cmp::eq(v, has_loss)),
                row.high_jitter.is_none_or(|v| cmp::eq(v, high_jitter)),
            ])
        },
        |row| Ok(row.treat_as_congestion),
    )
    .expect("complete disjoint QUEUE_OVERFLOW_ATTRIBUTION_RULES")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QosRampPhasePolicy {
    pub ramp_interval_secs: u64,
    pub ramp_clean_interval: u8,
    pub ramp_num: u64,
    pub ramp_add_bps: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct QosRampPhaseRule {
    pub path_class: NetworkPathClass,
    pub discovery_phase: Option<bool>,
    pub override_policy: Option<QosRampPhasePolicy>,
}

// Two-phase WAN discovery slow-start vs steady ramp:
// Before the first loss cut or learned ceiling on WanDirect, probe bandwidth aggressively
// (+45% or +1 Mbps every 3s) so clean P2P links discover real capacity quickly, then latch
// immediately on the first early brake / loss signal and switch to cautious steady climbing.
// @table:decisions id=zterm_network.qos_ramp_phase_rules object=VideoQos module=zterm_network
pub const QOS_RAMP_PHASE_RULES: &[QosRampPhaseRule] = &[
    QosRampPhaseRule {
        path_class: NetworkPathClass::WanDirect,
        discovery_phase: Some(true),
        override_policy: Some(QosRampPhasePolicy {
            ramp_interval_secs: 3,
            ramp_clean_interval: 2,
            ramp_num: 145,
            ramp_add_bps: 1_000_000,
        }),
    },
    QosRampPhaseRule {
        path_class: NetworkPathClass::WanDirect,
        discovery_phase: Some(false),
        override_policy: None,
    },
    QosRampPhaseRule {
        path_class: NetworkPathClass::LanDirect,
        discovery_phase: None,
        override_policy: None,
    },
    QosRampPhaseRule {
        path_class: NetworkPathClass::Relay,
        discovery_phase: None,
        override_policy: None,
    },
];

pub fn resolve_qos_ramp_phase_override(
    path_class: NetworkPathClass,
    discovery_phase: bool,
) -> Option<QosRampPhasePolicy> {
    lut::pla_unique(
        QOS_RAMP_PHASE_RULES,
        |row| {
            logic::and(
                cmp::eq(row.path_class, path_class),
                row.discovery_phase
                    .is_none_or(|v| cmp::eq(v, discovery_phase)),
            )
        },
        |row| Ok(row.override_policy),
    )
    .expect("complete disjoint QOS_RAMP_PHASE_RULES")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WanEarlyBrakeAction {
    None,
    HoldBrake,
}

#[derive(Debug, Clone, Copy)]
pub struct WanEarlyBrakeRule {
    pub is_lan_direct: bool,
    pub low_loss_brake: Option<bool>,
    pub early_jitter_brake: Option<bool>,
    pub action: WanEarlyBrakeAction,
}

// @table:decisions object=VideoQosWanEarlyBrakePolicy module=zterm_network
pub const WAN_EARLY_BRAKE_RULES: &[WanEarlyBrakeRule] = &[
    WanEarlyBrakeRule {
        is_lan_direct: true,
        low_loss_brake: None,
        early_jitter_brake: None,
        action: WanEarlyBrakeAction::None,
    },
    WanEarlyBrakeRule {
        is_lan_direct: false,
        low_loss_brake: Some(true),
        early_jitter_brake: None,
        action: WanEarlyBrakeAction::HoldBrake,
    },
    WanEarlyBrakeRule {
        is_lan_direct: false,
        low_loss_brake: Some(false),
        early_jitter_brake: Some(true),
        action: WanEarlyBrakeAction::HoldBrake,
    },
    WanEarlyBrakeRule {
        is_lan_direct: false,
        low_loss_brake: Some(false),
        early_jitter_brake: Some(false),
        action: WanEarlyBrakeAction::None,
    },
];

pub fn resolve_wan_early_brake_action(
    is_lan_direct: bool,
    loss_pct: u8,
    jitter_ms: u32,
) -> WanEarlyBrakeAction {
    let low_loss_brake = cmp::in_range_incl(loss_pct, 1, 2);
    let early_jitter_brake = logic::and(cmp::eq(loss_pct, 0), cmp::in_range_incl(jitter_ms, 55, 90));
    lut::pla_unique(
        WAN_EARLY_BRAKE_RULES,
        |row| {
            logic::and3(
                cmp::eq(row.is_lan_direct, is_lan_direct),
                row.low_loss_brake
                    .is_none_or(|v| cmp::eq(v, low_loss_brake)),
                row.early_jitter_brake
                    .is_none_or(|v| cmp::eq(v, early_jitter_brake)),
            )
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WAN_EARLY_BRAKE_RULES")
}

#[derive(Debug, Clone, Copy)]
pub struct WanFpsPlusGateRule {
    pub is_lan_direct: bool,
    pub preference: Option<VideoQualityPreference>,
    pub high_res_4k: Option<bool>,
    pub fps_plus_min_bps: u32,
    pub fps_plus_max_jitter_ms: u32,
}

// @table:decisions id=zterm_network.wan_fps_plus_gate_rules object=VideoQosPreferencePolicy module=zterm_network
pub const WAN_FPS_PLUS_GATE_RULES: &[WanFpsPlusGateRule] = &[
    WanFpsPlusGateRule {
        is_lan_direct: true,
        preference: None,
        high_res_4k: None,
        fps_plus_min_bps: 0,
        fps_plus_max_jitter_ms: 200,
    },
    WanFpsPlusGateRule {
        is_lan_direct: false,
        preference: Some(VideoQualityPreference::Quality),
        high_res_4k: Some(true),
        fps_plus_min_bps: 14_000_000,
        fps_plus_max_jitter_ms: 20,
    },
    WanFpsPlusGateRule {
        is_lan_direct: false,
        preference: Some(VideoQualityPreference::Quality),
        high_res_4k: Some(false),
        fps_plus_min_bps: 8_000_000,
        fps_plus_max_jitter_ms: 20,
    },
    WanFpsPlusGateRule {
        is_lan_direct: false,
        preference: Some(VideoQualityPreference::Balanced),
        high_res_4k: Some(true),
        fps_plus_min_bps: 10_000_000,
        fps_plus_max_jitter_ms: 20,
    },
    WanFpsPlusGateRule {
        is_lan_direct: false,
        preference: Some(VideoQualityPreference::Balanced),
        high_res_4k: Some(false),
        fps_plus_min_bps: 6_000_000,
        fps_plus_max_jitter_ms: 20,
    },
    WanFpsPlusGateRule {
        is_lan_direct: false,
        preference: Some(VideoQualityPreference::Smooth),
        high_res_4k: Some(true),
        fps_plus_min_bps: 6_000_000,
        fps_plus_max_jitter_ms: 20,
    },
    WanFpsPlusGateRule {
        is_lan_direct: false,
        preference: Some(VideoQualityPreference::Smooth),
        high_res_4k: Some(false),
        fps_plus_min_bps: 4_000_000,
        fps_plus_max_jitter_ms: 20,
    },
];

pub fn resolve_wan_fps_plus_gate(
    is_lan_direct: bool,
    preference: VideoQualityPreference,
    high_res_4k: bool,
) -> (u32, u32) {
    lut::pla_unique(
        WAN_FPS_PLUS_GATE_RULES,
        |row| {
            logic::and3(
                cmp::eq(row.is_lan_direct, is_lan_direct),
                row.preference.is_none_or(|v| cmp::eq(v, preference)),
                row.high_res_4k.is_none_or(|v| cmp::eq(v, high_res_4k)),
            )
        },
        |row| Ok((row.fps_plus_min_bps, row.fps_plus_max_jitter_ms)),
    )
    .expect("complete disjoint WAN_FPS_PLUS_GATE_RULES")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QosProbeStreakOp {
    Reset,
    Hold,
    Increment,
    ResetAfterProbe,
}

#[derive(Debug, Clone, Copy)]
pub struct QosProbeStreakRule {
    pub link_clean: Option<bool>,
    pub eligible: Option<bool>,
    pub streak_reached: Option<bool>,
    pub streak_action: QosProbeStreakOp,
    pub probe_window: bool,
}

// @table:decisions id=zterm_network.qos_probe_streak_rules object=VideoQos module=zterm_network
pub const QOS_PROBE_STREAK_RULES: &[QosProbeStreakRule] = &[
    QosProbeStreakRule {
        link_clean: Some(false),
        eligible: None,
        streak_reached: None,
        streak_action: QosProbeStreakOp::Reset,
        probe_window: false,
    },
    QosProbeStreakRule {
        link_clean: Some(true),
        eligible: Some(false),
        streak_reached: None,
        streak_action: QosProbeStreakOp::Hold,
        probe_window: false,
    },
    QosProbeStreakRule {
        link_clean: Some(true),
        eligible: Some(true),
        streak_reached: Some(false),
        streak_action: QosProbeStreakOp::Increment,
        probe_window: false,
    },
    QosProbeStreakRule {
        link_clean: Some(true),
        eligible: Some(true),
        streak_reached: Some(true),
        streak_action: QosProbeStreakOp::ResetAfterProbe,
        probe_window: true,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct QosProbeAxisRule {
    pub probe_window: Option<bool>,
    pub fps_first: Option<bool>,
    pub bps_headroom: Option<bool>,
    pub fps_headroom: Option<bool>,
    pub fps_gate_met: Option<bool>,
    pub bps_gate_met: Option<bool>,
    pub probe_bps: bool,
    pub probe_fps: bool,
}

const fn axis(
    fps_first: bool,
    bps_headroom: bool,
    fps_headroom: bool,
    fps_gate_met: Option<bool>,
    bps_gate_met: Option<bool>,
    probe_bps: bool,
    probe_fps: bool,
) -> QosProbeAxisRule {
    QosProbeAxisRule {
        probe_window: Some(true),
        fps_first: Some(fps_first),
        bps_headroom: Some(bps_headroom),
        fps_headroom: Some(fps_headroom),
        fps_gate_met,
        bps_gate_met,
        probe_bps,
        probe_fps,
    }
}

// @table:decisions id=zterm_network.qos_probe_axis_rules object=VideoQosPreferencePolicy module=zterm_network
pub const QOS_PROBE_AXIS_RULES: &[QosProbeAxisRule] = &[
    QosProbeAxisRule {
        probe_window: Some(false),
        fps_first: None,
        bps_headroom: None,
        fps_headroom: None,
        fps_gate_met: None,
        bps_gate_met: None,
        probe_bps: false,
        probe_fps: false,
    },
    axis(true, true, true, Some(true), None, true, true),
    axis(true, true, false, Some(true), None, true, false),
    axis(true, true, true, Some(false), None, false, true),
    axis(true, true, false, Some(false), None, false, false),
    axis(true, false, true, None, None, false, true),
    axis(true, false, false, None, None, false, false),
    axis(false, true, true, None, Some(true), true, true),
    axis(false, true, true, None, Some(false), true, false),
    axis(false, true, false, None, None, true, false),
    axis(false, false, true, None, None, false, true),
    axis(false, false, false, None, None, false, false),
];

pub const QOS_FPS_LADDER: [u32; 13] = [5, 8, 10, 15, 20, 24, 30, 45, 60, 75, 90, 120, 144];
pub const QOS_SAMPLING_LADDER: [u32; 6] = [50, 60, 70, 80, 90, 100];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SteadyGopRatePolicy {
    pub gop_sec: u32,
    pub headroom_pct: u32,
    pub steady_ceiling_bps: u32,
    pub idr_budget_window_ms: u32,
    pub idr_min_bytes: u32,
    pub idr_max_bytes: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct SteadyGopRateRule {
    pub path_class: NetworkPathClass,
    pub is_mobile_client: Option<bool>,
    pub game_mode: Option<bool>,
    pub policy: SteadyGopRatePolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedSteadyGopRate {
    pub gop_sec: u32,
    pub effective_ceiling_bps: u32,
    pub idr_max_bytes: u32,
    pub idr_budget_window_ms: u32,
}

// Declarative steady-state GOP, rate-ceiling headroom and IDR byte-budget table.
// Non-mobile fixed links prefer long GOP (8-10s) and conservative headroom below ISP policer cliffs.
// @table:decisions id=zterm_network.stream_steady_gop_rate_rules object=VideoQos module=zterm_network
pub const STREAM_STEADY_GOP_RATE_RULES: &[SteadyGopRateRule] = &[
    SteadyGopRateRule {
        path_class: NetworkPathClass::LanDirect,
        is_mobile_client: None,
        game_mode: Some(false),
        policy: SteadyGopRatePolicy {
            gop_sec: 10,
            headroom_pct: 95,
            steady_ceiling_bps: 80_000_000,
            idr_budget_window_ms: 80,
            idr_min_bytes: 60_000,
            idr_max_bytes: 240_000,
        },
    },
    SteadyGopRateRule {
        path_class: NetworkPathClass::LanDirect,
        is_mobile_client: None,
        game_mode: Some(true),
        policy: SteadyGopRatePolicy {
            gop_sec: 8,
            headroom_pct: 95,
            steady_ceiling_bps: 80_000_000,
            idr_budget_window_ms: 80,
            idr_min_bytes: 60_000,
            idr_max_bytes: 240_000,
        },
    },
    SteadyGopRateRule {
        path_class: NetworkPathClass::WanDirect,
        is_mobile_client: Some(false),
        game_mode: None,
        policy: SteadyGopRatePolicy {
            gop_sec: 10,
            headroom_pct: 80,
            steady_ceiling_bps: 25_000_000,
            idr_budget_window_ms: 80,
            idr_min_bytes: 32_000,
            idr_max_bytes: 85_000,
        },
    },
    SteadyGopRateRule {
        path_class: NetworkPathClass::WanDirect,
        is_mobile_client: Some(true),
        game_mode: None,
        policy: SteadyGopRatePolicy {
            gop_sec: 6,
            headroom_pct: 75,
            steady_ceiling_bps: 12_000_000,
            idr_budget_window_ms: 60,
            idr_min_bytes: 28_000,
            idr_max_bytes: 65_000,
        },
    },
    SteadyGopRateRule {
        path_class: NetworkPathClass::Relay,
        is_mobile_client: Some(false),
        game_mode: None,
        policy: SteadyGopRatePolicy {
            gop_sec: 10,
            headroom_pct: 80,
            steady_ceiling_bps: 8_000_000,
            idr_budget_window_ms: 80,
            idr_min_bytes: 30_000,
            idr_max_bytes: 75_000,
        },
    },
    SteadyGopRateRule {
        path_class: NetworkPathClass::Relay,
        is_mobile_client: Some(true),
        game_mode: None,
        policy: SteadyGopRatePolicy {
            gop_sec: 6,
            headroom_pct: 75,
            steady_ceiling_bps: 4_000_000,
            idr_budget_window_ms: 60,
            idr_min_bytes: 28_000,
            idr_max_bytes: 55_000,
        },
    },
];

pub fn resolve_steady_gop_rate_policy_with(
    rules: &[SteadyGopRateRule],
    path_class: NetworkPathClass,
    is_mobile_client: bool,
    game_mode: bool,
    measured_clean_bps: u32,
) -> ResolvedSteadyGopRate {
    let policy = lut::pla_unique(
        rules,
        |row| {
            logic::and3(
                cmp::eq(row.path_class, path_class),
                row.is_mobile_client.is_none_or(|v| cmp::eq(v, is_mobile_client)),
                row.game_mode.is_none_or(|v| cmp::eq(v, game_mode)),
            )
        },
        |row| Ok(row.policy),
    )
    .expect("complete disjoint STREAM_STEADY_GOP_RATE_RULES");
    let measured_cap = arith::scale_ratio_u32(measured_clean_bps, policy.headroom_pct as u64, 100, 0, 0, u32::MAX);
    let effective_ceiling_bps = mux::mux2(
        cmp::gt(measured_clean_bps, 0),
        arith::min_u32(policy.steady_ceiling_bps, measured_cap),
        policy.steady_ceiling_bps,
    );
    let bytes_per_sec = effective_ceiling_bps / 8;
    let idr_max_bytes = arith::scale_ratio_u32(
        bytes_per_sec,
        policy.idr_budget_window_ms as u64,
        1000,
        0,
        policy.idr_min_bytes,
        policy.idr_max_bytes,
    );
    ResolvedSteadyGopRate {
        gop_sec: policy.gop_sec,
        effective_ceiling_bps,
        idr_max_bytes,
        idr_budget_window_ms: policy.idr_budget_window_ms,
    }
}

pub fn resolve_steady_gop_rate_policy(
    path_class: NetworkPathClass,
    is_mobile_client: bool,
    game_mode: bool,
    measured_clean_bps: u32,
) -> ResolvedSteadyGopRate {
    resolve_steady_gop_rate_policy_with(
        STREAM_STEADY_GOP_RATE_RULES,
        path_class,
        is_mobile_client,
        game_mode,
        measured_clean_bps,
    )
}

#[cfg(test)]
mod steady_gop_rate_tests {
    use super::*;

    #[test]
    fn steady_gop_rate_table_covers_all_paths_and_clamps_measured_ceiling() {
        let relay_desk = resolve_steady_gop_rate_policy(NetworkPathClass::Relay, false, false, 0);
        assert_eq!(relay_desk.gop_sec, 10);
        assert_eq!(relay_desk.effective_ceiling_bps, 8_000_000);
        assert_eq!(relay_desk.idr_max_bytes, 75_000);

        let relay_measured = resolve_steady_gop_rate_policy(NetworkPathClass::Relay, false, false, 8_000_000);
        assert_eq!(relay_measured.effective_ceiling_bps, 6_400_000);
        assert_eq!(relay_measured.idr_max_bytes, 64_000);

        let relay_mobile = resolve_steady_gop_rate_policy(NetworkPathClass::Relay, true, false, 0);
        assert_eq!(relay_mobile.gop_sec, 6);
        assert_eq!(relay_mobile.effective_ceiling_bps, 4_000_000);

        let lan_std = resolve_steady_gop_rate_policy(NetworkPathClass::LanDirect, false, false, 0);
        assert_eq!(lan_std.gop_sec, 10);
        assert_eq!(lan_std.effective_ceiling_bps, 80_000_000);
    }

    #[test]
    fn swapping_steady_gop_rate_table_changes_output_purely_from_data() {
        let custom: &[SteadyGopRateRule] = &[SteadyGopRateRule {
            path_class: NetworkPathClass::Relay,
            is_mobile_client: None,
            game_mode: None,
            policy: SteadyGopRatePolicy {
                gop_sec: 12,
                headroom_pct: 70,
                steady_ceiling_bps: 7_000_000,
                idr_budget_window_ms: 50,
                idr_min_bytes: 20_000,
                idr_max_bytes: 60_000,
            },
        }];
        let out = resolve_steady_gop_rate_policy_with(custom, NetworkPathClass::Relay, false, false, 10_000_000);
        assert_eq!(out.gop_sec, 12);
        assert_eq!(out.effective_ceiling_bps, 7_000_000);
        assert_eq!(out.idr_max_bytes, 43_750);
    }

    #[test]
    fn queue_overflow_attribution_distinguishes_local_pacer_spikes_from_network_congestion() {
        // No raw overflow -> never congestion.
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::Relay, false, 10, 120));
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, false, 10, 120));
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, false, 10, 120));

        // Relay stays strict unconditionally.
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::Relay, true, 0, 5));

        // WanDirect ignores local overflow when loss==0 and jitter<50ms.
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, true, 0, 49));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, true, 1, 10));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, true, 0, 50));

        // LanDirect ignores local overflow when loss==0 and jitter<80ms.
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, true, 0, 79));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, true, 1, 10));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, true, 0, 80));
    }

    #[test]
    fn wan_discovery_phase_override_applies_only_to_wandirect_discovery() {
        let wan_disc = resolve_qos_ramp_phase_override(NetworkPathClass::WanDirect, true)
            .expect("wan discovery override");
        assert_eq!(wan_disc.ramp_interval_secs, 3);
        assert_eq!(wan_disc.ramp_clean_interval, 2);
        assert_eq!(wan_disc.ramp_num, 145);
        assert_eq!(wan_disc.ramp_add_bps, 1_000_000);

        assert!(resolve_qos_ramp_phase_override(NetworkPathClass::WanDirect, false).is_none());
        assert!(resolve_qos_ramp_phase_override(NetworkPathClass::LanDirect, true).is_none());
        assert!(resolve_qos_ramp_phase_override(NetworkPathClass::Relay, true).is_none());
    }
}
