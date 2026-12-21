//! Frozen `@table:decisions` VideoQoS cold policy tables and their resolvers.

use crate::qos_chips::NetworkPathClass;
use crate::VideoQualityPreference;

#[derive(Debug, Clone, Copy)]
pub(crate) struct WanInitialEncodeCapRule {
    pub(crate) path_class: NetworkPathClass,
    pub(crate) high_res_4k: Option<bool>,
    pub(crate) high_fps: Option<bool>,
    pub(crate) preference: Option<VideoQualityPreference>,
    pub(crate) cap: Option<(u32, u32, u32)>,
}

// (path_class, high_res_4k, high_fps, preference) -> conservative non-LAN initial (bitrate_bps, fps, sampling_scale_pct)
// All non-LAN paths start readable at full resolution (100%) and low bitrate, then climb only when link stays clean.
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const WAN_INITIAL_ENCODE_CAP_RULES: &[WanInitialEncodeCapRule] = &[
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
        cap: Some((2_500_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((4_000_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((4_000_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((2_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((2_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((4_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((4_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((4_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((4_000_000, 30, 100)),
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
pub(crate) enum PliRecoveryAction {
    ReplayCachedIdr,
    ForceNormalKeyframe,
    ForceCompactRecoveryKeyframe { bitrate_pct: u32 },
}

pub(crate) const NON_LAN_MAX_REPLAY_IDR_BYTES: usize = 45_000;

#[derive(Debug, Clone, Copy)]
pub(crate) struct PliRecoveryFacts {
    pub(crate) consecutive_plis: u32,
    pub(crate) lan_direct: bool,
    pub(crate) cached_idr_bytes: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PliRecoveryPlan {
    pub(crate) cooldown_ms: u64,
    pub(crate) action: PliRecoveryAction,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PliRecoveryRule {
    pub(crate) when: fn(&PliRecoveryFacts) -> bool,
    pub(crate) cooldown_ms: u64,
    pub(crate) action: PliRecoveryAction,
}

// (lan_direct, consecutive_plis, cached_idr_bytes) -> cooldown & keyframe recovery action
// On non-LAN links, never replay an oversized cached IDR; escalate directly to compact recovery IDRs.
// @table:decisions object=PliRecoveryPolicy module=zterm_webrtc
pub(crate) const PLI_RECOVERY_ESCALATION_RULES: &[PliRecoveryRule] = &[
    PliRecoveryRule {
        when: |f| f.lan_direct && f.consecutive_plis <= 1,
        cooldown_ms: 900,
        action: PliRecoveryAction::ReplayCachedIdr,
    },
    PliRecoveryRule {
        when: |f| f.lan_direct,
        cooldown_ms: 900,
        action: PliRecoveryAction::ForceNormalKeyframe,
    },
    PliRecoveryRule {
        when: |f| {
            !f.lan_direct
                && f.consecutive_plis <= 1
                && f.cached_idr_bytes
                    .is_some_and(|b| b <= NON_LAN_MAX_REPLAY_IDR_BYTES)
        },
        cooldown_ms: 900,
        action: PliRecoveryAction::ReplayCachedIdr,
    },
    PliRecoveryRule {
        when: |f| !f.lan_direct && f.consecutive_plis <= 2,
        cooldown_ms: 1200,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 75 },
    },
    PliRecoveryRule {
        when: |f| !f.lan_direct && f.consecutive_plis == 3,
        cooldown_ms: 2000,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 50 },
    },
    PliRecoveryRule {
        when: |_| true,
        cooldown_ms: 2500,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 30 },
    },
];

pub(crate) fn resolve_pli_recovery_plan(
    consecutive_plis: u32,
    lan_direct: bool,
    cached_idr_bytes: Option<usize>,
) -> PliRecoveryPlan {
    let facts = PliRecoveryFacts {
        consecutive_plis,
        lan_direct,
        cached_idr_bytes,
    };
    appsdk_table_engine::decide(
        PLI_RECOVERY_ESCALATION_RULES,
        appsdk_table_engine::Mode::Ordered,
        |row| (row.when)(&facts),
        |row| {
            Ok(PliRecoveryPlan {
                cooldown_ms: row.cooldown_ms,
                action: row.action,
            })
        },
    )
    .expect("complete PLI recovery escalation rules")[0]
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PliRecoveryBitrateCapRule {
    pub(crate) lan_direct: Option<bool>,
    pub(crate) relay_only: Option<bool>,
    pub(crate) cap_bps: Option<u32>,
}

// (lan_direct, relay_only) -> max bitrate cap for compact PLI recovery IDR (None = keyframe only, never crush LAN bitrate)
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const PLI_RECOVERY_BITRATE_CAP_RULES: &[PliRecoveryBitrateCapRule] = &[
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

pub(crate) fn resolve_pli_recovery_cap_bps(lan_direct: bool, relay_only: bool) -> Option<u32> {
    appsdk_table_engine::decide(
        PLI_RECOVERY_BITRATE_CAP_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.lan_direct.is_none_or(|v| v == lan_direct)
                && row.relay_only.is_none_or(|v| v == relay_only)
        },
        |row| Ok(row.cap_bps),
    )
    .expect("complete PLI recovery bitrate cap rules")[0]
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosAdaptiveCeilingProbePolicy {
    pub(crate) max_probe_bps: u32,
    pub(crate) max_probe_fps: u32,
    pub(crate) max_probe_jitter_ms: u32,
    pub(crate) clean_ticks_required: u8,
    pub(crate) step_num: u64,
    pub(crate) step_add_bps: u64,
    pub(crate) lan_game_floor_bps: u32,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosAdaptiveCeilingProbeRule {
    pub(crate) path_class: NetworkPathClass,
    pub(crate) is_atlas: Option<bool>,
    pub(crate) high_res_4k: Option<bool>,
    pub(crate) policy: QosAdaptiveCeilingProbePolicy,
}

// (path_class, is_atlas, high_res_4k) -> adaptive upward bandwidth & FPS ceiling probing policy ("拓上限")
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const QOS_ADAPTIVE_CEILING_PROBE_RULES: &[QosAdaptiveCeilingProbeRule] = &[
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
            max_probe_bps: 150_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 20,
            clean_ticks_required: 6,
            step_num: 112,
            step_add_bps: 300_000,
            lan_game_floor_bps: 2_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::WanDirect,
        is_atlas: Some(false),
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 150_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 20,
            clean_ticks_required: 6,
            step_num: 112,
            step_add_bps: 300_000,
            lan_game_floor_bps: 2_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::Relay,
        is_atlas: None,
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 150_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 20,
            clean_ticks_required: 8,
            step_num: 110,
            step_add_bps: 200_000,
            lan_game_floor_bps: 1_000_000,
        },
    },
];

pub(crate) fn resolve_qos_adaptive_ceiling_probe_policy(
    path_class: NetworkPathClass,
    high_res_4k: bool,
    is_atlas: bool,
) -> QosAdaptiveCeilingProbePolicy {
    let mut policy = appsdk_table_engine::decide(
        QOS_ADAPTIVE_CEILING_PROBE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.path_class == path_class
                && row.is_atlas.is_none_or(|v| v == is_atlas)
                && row.high_res_4k.is_none_or(|v| v == high_res_4k)
        },
        |row| Ok(row.policy),
    )
    .expect("complete QOS adaptive ceiling probe rules")[0];
    let cfg = zterm_network::active_network_policy().profile.probe;
    match path_class {
        NetworkPathClass::LanDirect => {
            policy.clean_ticks_required = cfg.lan_clean_ticks_required;
            policy.step_num = cfg.lan_step_num;
            policy.step_add_bps = cfg.lan_step_add_bps;
        }
        NetworkPathClass::WanDirect => {
            policy.clean_ticks_required = cfg.wan_clean_ticks_required;
            policy.step_num = cfg.wan_step_num;
            policy.step_add_bps = cfg.wan_step_add_bps;
            policy.max_probe_jitter_ms = cfg.wan_max_jitter_ms;
        }
        NetworkPathClass::Relay => {
            policy.clean_ticks_required = cfg.relay_clean_ticks_required;
            policy.step_num = cfg.relay_step_num;
            policy.step_add_bps = cfg.relay_step_add_bps;
            policy.max_probe_jitter_ms = cfg.relay_max_jitter_ms;
        }
    }
    policy
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosPreferencePriorityPolicy {
    pub(crate) probe_fps_first: bool,
    pub(crate) congestion_shed_bitrate_before_fps: bool,
    pub(crate) fps_probe_min_bps: u32,
    pub(crate) bps_probe_min_fps: u32,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosPreferencePriorityRule {
    pub(crate) preference: VideoQualityPreference,
    pub(crate) policy: QosPreferencePriorityPolicy,
}

// preference -> ordering priority across resolution / FPS / bitrate during probing & congestion
// @table:decisions object=VideoQosPreferencePolicy module=zterm_webrtc
pub(crate) const QOS_PREFERENCE_PRIORITY_RULES: &[QosPreferencePriorityRule] = &[
    QosPreferencePriorityRule {
        preference: VideoQualityPreference::Quality,
        policy: QosPreferencePriorityPolicy {
            probe_fps_first: false,
            congestion_shed_bitrate_before_fps: false,
            fps_probe_min_bps: 4_000_000,
            bps_probe_min_fps: 0,
        },
    },
    QosPreferencePriorityRule {
        preference: VideoQualityPreference::Balanced,
        policy: QosPreferencePriorityPolicy {
            probe_fps_first: false,
            congestion_shed_bitrate_before_fps: false,
            fps_probe_min_bps: 2_500_000,
            bps_probe_min_fps: 0,
        },
    },
    QosPreferencePriorityRule {
        preference: VideoQualityPreference::Smooth,
        policy: QosPreferencePriorityPolicy {
            probe_fps_first: true,
            congestion_shed_bitrate_before_fps: true,
            fps_probe_min_bps: 0,
            bps_probe_min_fps: 60,
        },
    },
];

pub(crate) fn resolve_qos_preference_priority_policy(
    preference: VideoQualityPreference,
) -> QosPreferencePriorityPolicy {
    appsdk_table_engine::decide(
        QOS_PREFERENCE_PRIORITY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.preference == preference,
        |row| Ok(row.policy),
    )
    .expect("complete QOS preference priority rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SubscriberQosApplyMode {
    AdjustEncoderAndPacer,
    MatchSharedEncoderPacerOnly,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct SubscriberQosApplyRule {
    pub(crate) exclusive_encoder: Option<bool>,
    pub(crate) is_lan_direct: Option<bool>,
    pub(crate) has_lan_subscriber: Option<bool>,
    pub(crate) has_wan_subscriber: Option<bool>,
    pub(crate) explicit_lan_primary: Option<bool>,
    pub(crate) mode: SubscriberQosApplyMode,
}

// (exclusive_encoder, is_lan_direct, has_lan_subscriber, has_wan_subscriber, explicit_lan_primary) -> whether QoS adjusts capture or matches pacer only
// When WAN and LAN share an encoder without explicit LAN primary, WAN ALWAYS leads and LAN yields peacefully.
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const SUBSCRIBER_QOS_APPLY_RULES: &[SubscriberQosApplyRule] = &[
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

pub(crate) fn resolve_subscriber_qos_apply_mode(
    exclusive_encoder: bool,
    is_lan_direct: bool,
    has_lan_subscriber: bool,
    has_wan_subscriber: bool,
    explicit_lan_primary: bool,
) -> SubscriberQosApplyMode {
    appsdk_table_engine::decide(
        SUBSCRIBER_QOS_APPLY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.exclusive_encoder.is_none_or(|v| v == exclusive_encoder)
                && row.is_lan_direct.is_none_or(|v| v == is_lan_direct)
                && row.has_lan_subscriber.is_none_or(|v| v == has_lan_subscriber)
                && row.has_wan_subscriber.is_none_or(|v| v == has_wan_subscriber)
                && row.explicit_lan_primary.is_none_or(|v| v == explicit_lan_primary)
        },
        |row| Ok(row.mode),
    )
    .map(|plan| plan[0])
    .unwrap_or(SubscriberQosApplyMode::MatchSharedEncoderPacerOnly)
}

pub(crate) const COMPACT_WINDOW_LOCK_MAX_PIXELS: u64 = 1_200_000;

#[derive(Debug, Clone, Copy)]
pub(crate) struct ResolutionLockRule {
    pub(crate) is_fullscreen_display: bool,
    pub(crate) shared_multi_subscriber: Option<bool>,
    pub(crate) compact_window: Option<bool>,
    pub(crate) lock_full_resolution: bool,
}

// (is_fullscreen_display, shared_multi_subscriber, compact_window <= 1.2MP) -> lock full 100% sampling resolution
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const RESOLUTION_LOCK_RULES: &[ResolutionLockRule] = &[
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

pub(crate) fn should_lock_full_resolution(
    is_fullscreen_display: bool,
    frame_pixels: u64,
    shared_multi_subscriber: bool,
) -> bool {
    let compact_window = frame_pixels > 0 && frame_pixels <= COMPACT_WINDOW_LOCK_MAX_PIXELS;
    appsdk_table_engine::decide(
        RESOLUTION_LOCK_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_fullscreen_display == is_fullscreen_display
                && row.shared_multi_subscriber.is_none_or(|v| v == shared_multi_subscriber)
                && row.compact_window.is_none_or(|v| v == compact_window)
        },
        |row| Ok(row.lock_full_resolution),
    )
    .map(|plan| plan[0])
    .unwrap_or(is_fullscreen_display || shared_multi_subscriber)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct StreamStartupRateRule {
    pub(crate) path_class: NetworkPathClass,
    pub(crate) preference: Option<VideoQualityPreference>,
    pub(crate) high_fps: Option<bool>,
    pub(crate) bitrate_bps: u32,
    pub(crate) fps: u32,
}

// Single authoritative startup rate table for VideoQoS controllers and ICE-connected transitions.
// All unverified / non-LAN streams start conservatively (<= 4 Mbps WAN, <= 1.5 Mbps Relay),
// and LAN starts at 12 Mbps / 60 fps (16 Mbps game mode) before probing upward cleanly.
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const STREAM_STARTUP_RATE_RULES: &[StreamStartupRateRule] = &[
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
        bitrate_bps: 2_500_000,
        fps: 30,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Smooth),
        high_fps: Some(true),
        bitrate_bps: 2_500_000,
        fps: 60,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Balanced),
        high_fps: Some(false),
        bitrate_bps: 4_000_000,
        fps: 30,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Balanced),
        high_fps: Some(true),
        bitrate_bps: 4_000_000,
        fps: 60,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Quality),
        high_fps: Some(false),
        bitrate_bps: 4_000_000,
        fps: 30,
    },
    StreamStartupRateRule {
        path_class: NetworkPathClass::WanDirect,
        preference: Some(VideoQualityPreference::Quality),
        high_fps: Some(true),
        bitrate_bps: 4_000_000,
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

pub(crate) fn resolve_stream_startup_rate(
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
    high_fps: bool,
) -> (u32, u32) {
    appsdk_table_engine::decide(
        STREAM_STARTUP_RATE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.path_class == path_class
                && row.preference.is_none_or(|v| v == preference)
                && row.high_fps.is_none_or(|v| v == high_fps)
        },
        |row| Ok((row.bitrate_bps, row.fps)),
    )
    .expect("complete disjoint STREAM_STARTUP_RATE_RULES")[0]
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct SevereCutFactorRule {
    pub(crate) min_loss_pct: u8,
    pub(crate) max_loss_pct_excl: u8,
    pub(crate) high_fps: Option<bool>,
    pub(crate) bitrate_num: u64,
    pub(crate) bitrate_den: u64,
    pub(crate) fps_steps: usize,
}

// (loss_pct, high_fps) -> multiplicative cut & FPS step-down
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const SEVERE_CUT_FACTOR_RULES: &[SevereCutFactorRule] = &[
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

pub(crate) fn resolve_severe_cut_factor(high_fps: bool, loss_pct: u8) -> SevereCutFactorRule {
    appsdk_table_engine::decide(
        SEVERE_CUT_FACTOR_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            loss_pct >= row.min_loss_pct
                && loss_pct < row.max_loss_pct_excl
                && row.high_fps.is_none_or(|v| v == high_fps)
        },
        |row| Ok(*row),
    )
    .map(|plan| plan[0])
    .unwrap_or(SEVERE_CUT_FACTOR_RULES[0])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum QosDegradeBitrateOp {
    HoldOnModerateCutOnSevere,
    CutAllToFloor,
}

/// @table:decisions QoS 固定阶段降级表：先降帧率至质量门槛，再降至帧率下限，再降码率至下限；仅当帧率与码率均已触底才进入最终阶段（at_final_stage=true）
#[derive(Clone, Copy)]
pub(crate) struct QosDegradationStageRule {
    pub(crate) fps_above_quality_gate: Option<bool>,
    pub(crate) fps_above_floor: Option<bool>,
    pub(crate) bitrate_above_floor: Option<bool>,
    pub(crate) step_fps: bool,
    pub(crate) bitrate_op: QosDegradeBitrateOp,
    pub(crate) at_final_stage: bool,
}

pub(crate) const QOS_DEGRADATION_STAGE_RULES: &[QosDegradationStageRule] = &[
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

pub(crate) fn resolve_qos_degradation_stage(
    fps_above_quality_gate: bool,
    fps_above_floor: bool,
    bitrate_above_floor: bool,
) -> QosDegradationStageRule {
    appsdk_table_engine::decide(
        QOS_DEGRADATION_STAGE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.fps_above_quality_gate.is_none_or(|v| v == fps_above_quality_gate)
                && row.fps_above_floor.is_none_or(|v| v == fps_above_floor)
                && row.bitrate_above_floor.is_none_or(|v| v == bitrate_above_floor)
        },
        |row| Ok(*row),
    )
    .map(|plan| plan[0])
    .unwrap_or(QOS_DEGRADATION_STAGE_RULES[3])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ResolutionDegradeAction {
    KeepFull100,
    HoldCurrent,
    StepDownOneGradient,
}

#[derive(Clone, Copy)]
pub(crate) struct ResolutionDegradePolicyRule {
    pub(crate) is_lan_direct: bool,
    pub(crate) resolution_locked: Option<bool>,
    pub(crate) preference: Option<VideoQualityPreference>,
    pub(crate) at_final_stage: Option<bool>,
    pub(crate) sampling_above_floor: Option<bool>,
    pub(crate) action: ResolutionDegradeAction,
}

// Strict resolution preservation table:
// - Never auto-downscale on LAN, locked (fullscreen / shared / compact), Quality, or Balanced.
// - Smooth mode ONLY steps down one gradient notch at the final stage (FPS and bitrate both at floor).
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const RESOLUTION_DEGRADE_POLICY_RULES: &[ResolutionDegradePolicyRule] = &[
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

pub(crate) fn resolve_resolution_degrade_action(
    is_lan_direct: bool,
    preference: VideoQualityPreference,
    resolution_locked: bool,
    at_final_stage: bool,
    sampling_above_floor: bool,
) -> ResolutionDegradeAction {
    appsdk_table_engine::decide(
        RESOLUTION_DEGRADE_POLICY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_lan_direct == is_lan_direct
                && row.resolution_locked.is_none_or(|v| v == resolution_locked)
                && row.preference.is_none_or(|v| v == preference)
                && row.at_final_stage.is_none_or(|v| v == at_final_stage)
                && row.sampling_above_floor.is_none_or(|v| v == sampling_above_floor)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint RESOLUTION_DEGRADE_POLICY_RULES")[0]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SamplingGradientDirection {
    StepDown,
    StepUp,
}

#[derive(Clone, Copy)]
pub(crate) struct SamplingGradientStepRule {
    pub(crate) direction: SamplingGradientDirection,
    pub(crate) min_pct: u32,
    pub(crate) max_pct_incl: u32,
    pub(crate) next_pct: u32,
}

// Gentle 10% sampling gradient ladder: 100 <-> 90 <-> 80 <-> 70 <-> 60 <-> 50.
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const SAMPLING_GRADIENT_STEP_RULES: &[SamplingGradientStepRule] = &[
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepDown, min_pct: 91, max_pct_incl: u32::MAX, next_pct: 90 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepDown, min_pct: 81, max_pct_incl: 90, next_pct: 80 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepDown, min_pct: 71, max_pct_incl: 80, next_pct: 70 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepDown, min_pct: 61, max_pct_incl: 70, next_pct: 60 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepDown, min_pct: 0, max_pct_incl: 60, next_pct: 50 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepUp, min_pct: 0, max_pct_incl: 59, next_pct: 60 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepUp, min_pct: 60, max_pct_incl: 69, next_pct: 70 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepUp, min_pct: 70, max_pct_incl: 79, next_pct: 80 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepUp, min_pct: 80, max_pct_incl: 89, next_pct: 90 },
    SamplingGradientStepRule { direction: SamplingGradientDirection::StepUp, min_pct: 90, max_pct_incl: u32::MAX, next_pct: 100 },
];

pub(crate) fn resolve_sampling_gradient_step(
    current_scale_pct: u32,
    direction: SamplingGradientDirection,
    floor_pct: u32,
) -> u32 {
    let raw = appsdk_table_engine::decide(
        SAMPLING_GRADIENT_STEP_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.direction == direction
                && current_scale_pct >= row.min_pct
                && current_scale_pct <= row.max_pct_incl
        },
        |row| Ok(row.next_pct),
    )
    .expect("complete disjoint SAMPLING_GRADIENT_STEP_RULES")[0];
    match direction {
        SamplingGradientDirection::StepDown => raw.max(floor_pct).min(100),
        SamplingGradientDirection::StepUp => raw.clamp(floor_pct, 100),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum QosRecoverOp {
    RampBitrateOnly,
    StepUpSamplingAndRampBitrate,
    StepUpFpsAndRampBitrate,
}

/// @table:decisions QoS 固定逆序恢复表：LAN 恒定 100% 采样；非 LAN 在采样低于 100% 时先抬码率脱离下限，再逐档梯度恢复采样 50->60->70->80->90->100，最后恢复帧率至上限
#[derive(Clone, Copy)]
pub(crate) struct QosRecoveryStageRule {
    pub(crate) lan_direct: Option<bool>,
    pub(crate) sampling_below_full: Option<bool>,
    pub(crate) bitrate_at_floor: Option<bool>,
    pub(crate) op: QosRecoverOp,
}

pub(crate) const QOS_RECOVERY_STAGE_RULES: &[QosRecoveryStageRule] = &[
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

pub(crate) fn resolve_qos_recovery_stage(
    lan_direct: bool,
    sampling_below_full: bool,
    bitrate_at_floor: bool,
) -> QosRecoveryStageRule {
    appsdk_table_engine::decide(
        QOS_RECOVERY_STAGE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.lan_direct.is_none_or(|v| v == lan_direct)
                && row.sampling_below_full.is_none_or(|v| v == sampling_below_full)
                && row.bitrate_at_floor.is_none_or(|v| v == bitrate_at_floor)
        },
        |row| Ok(*row),
    )
    .expect("complete disjoint QOS_RECOVERY_STAGE_RULES")[0]
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosRoutePreferencePolicy {
    pub(crate) sampling_floor: u32,
    pub(crate) learned_ceiling_hold_secs: u64,
    pub(crate) learned_ceiling_relax_num: u64,
    pub(crate) learned_ceiling_relax_add_bps: u64,
    pub(crate) post_cut_clean_secs: u64,
    pub(crate) ramp_interval_secs: u64,
    pub(crate) ramp_max_jitter_ms: u32,
    pub(crate) ramp_num: u64,
    pub(crate) ramp_add_bps: u64,
    pub(crate) post_cut_clean_required: u8,
    pub(crate) ramp_clean_interval: u8,
    pub(crate) min_bitrate_pct_of_ceiling: u64,
    pub(crate) min_bitrate_bps: u32,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosRoutePreferenceRule {
    pub(crate) path_class: NetworkPathClass,
    pub(crate) preference: VideoQualityPreference,
    pub(crate) policy: QosRoutePreferencePolicy,
}

// (path_class, preference) -> strict LAN vs Non-LAN policy:
// - LAN: crisp fast recovery, high jitter tolerance (VFR pauses ignored), never drops sampling.
// - WanDirect/Relay: minute-scale continuous zero-loss stability before gentle +5% steps.
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const QOS_ROUTE_PREFERENCE_RULES: &[QosRoutePreferenceRule] = &[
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
            learned_ceiling_hold_secs: 90,
            learned_ceiling_relax_num: 105,
            learned_ceiling_relax_add_bps: 50_000,
            post_cut_clean_secs: 30,
            ramp_interval_secs: 20,
            ramp_max_jitter_ms: 25,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 6,
            ramp_clean_interval: 5,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_200_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 90,
            learned_ceiling_relax_num: 105,
            learned_ceiling_relax_add_bps: 50_000,
            post_cut_clean_secs: 30,
            ramp_interval_secs: 20,
            ramp_max_jitter_ms: 25,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 6,
            ramp_clean_interval: 5,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 800_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 90,
            learned_ceiling_relax_num: 105,
            learned_ceiling_relax_add_bps: 50_000,
            post_cut_clean_secs: 30,
            ramp_interval_secs: 20,
            ramp_max_jitter_ms: 25,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 6,
            ramp_clean_interval: 5,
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
            ramp_max_jitter_ms: 25,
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
            ramp_max_jitter_ms: 25,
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
            ramp_max_jitter_ms: 25,
            ramp_num: 105,
            ramp_add_bps: 50_000,
            post_cut_clean_required: 8,
            ramp_clean_interval: 6,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 500_000,
        },
    },
];

pub(crate) fn resolve_qos_route_preference_policy(
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
) -> QosRoutePreferencePolicy {
    appsdk_table_engine::decide(
        QOS_ROUTE_PREFERENCE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.path_class == path_class && row.preference == preference,
        |row| Ok(row.policy),
    )
    .map(|plan| plan[0])
    .unwrap_or(QOS_ROUTE_PREFERENCE_RULES[4].policy)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WanEarlyBrakeAction {
    None,
    HoldBrake,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct WanEarlyBrakeRule {
    pub(crate) is_lan_direct: bool,
    pub(crate) low_loss_brake: Option<bool>,
    pub(crate) early_jitter_brake: Option<bool>,
    pub(crate) action: WanEarlyBrakeAction,
}

// Anti-sawtooth early brake on non-LAN links: lock learned ceiling at current bitrate when
// loss is 1-2% or jitter is 25-50ms so QoS never climbs into 40-78% loss walls.
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const WAN_EARLY_BRAKE_RULES: &[WanEarlyBrakeRule] = &[
    WanEarlyBrakeRule { is_lan_direct: true, low_loss_brake: None, early_jitter_brake: None, action: WanEarlyBrakeAction::None },
    WanEarlyBrakeRule { is_lan_direct: false, low_loss_brake: Some(true), early_jitter_brake: None, action: WanEarlyBrakeAction::HoldBrake },
    WanEarlyBrakeRule { is_lan_direct: false, low_loss_brake: Some(false), early_jitter_brake: Some(true), action: WanEarlyBrakeAction::HoldBrake },
    WanEarlyBrakeRule { is_lan_direct: false, low_loss_brake: Some(false), early_jitter_brake: Some(false), action: WanEarlyBrakeAction::None },
];

pub(crate) fn resolve_wan_early_brake_action(
    is_lan_direct: bool,
    loss_pct: u8,
    jitter_ms: u32,
) -> WanEarlyBrakeAction {
    let low_loss_brake = (1..=2).contains(&loss_pct);
    let early_jitter_brake = loss_pct == 0 && (25..=50).contains(&jitter_ms);
    appsdk_table_engine::decide(
        WAN_EARLY_BRAKE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_lan_direct == is_lan_direct
                && row.low_loss_brake.is_none_or(|v| v == low_loss_brake)
                && row.early_jitter_brake.is_none_or(|v| v == early_jitter_brake)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WAN_EARLY_BRAKE_RULES")[0]
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct WanFpsPlusGateRule {
    pub(crate) is_lan_direct: bool,
    pub(crate) preference: Option<VideoQualityPreference>,
    pub(crate) high_res_4k: Option<bool>,
    pub(crate) fps_plus_min_bps: u32,
    pub(crate) fps_plus_max_jitter_ms: u32,
}

// 30 fps sweet-spot -> 60 fps Plus gate:
// On WAN/Relay, hold FPS at 30 until quality has reached saturation bitrate and link stays ultra-clean.
// @table:decisions object=VideoQosPreferencePolicy module=zterm_webrtc
pub(crate) const WAN_FPS_PLUS_GATE_RULES: &[WanFpsPlusGateRule] = &[
    WanFpsPlusGateRule { is_lan_direct: true, preference: None, high_res_4k: None, fps_plus_min_bps: 0, fps_plus_max_jitter_ms: 200 },
    WanFpsPlusGateRule { is_lan_direct: false, preference: Some(VideoQualityPreference::Quality), high_res_4k: Some(true), fps_plus_min_bps: 14_000_000, fps_plus_max_jitter_ms: 20 },
    WanFpsPlusGateRule { is_lan_direct: false, preference: Some(VideoQualityPreference::Quality), high_res_4k: Some(false), fps_plus_min_bps: 8_000_000, fps_plus_max_jitter_ms: 20 },
    WanFpsPlusGateRule { is_lan_direct: false, preference: Some(VideoQualityPreference::Balanced), high_res_4k: Some(true), fps_plus_min_bps: 10_000_000, fps_plus_max_jitter_ms: 20 },
    WanFpsPlusGateRule { is_lan_direct: false, preference: Some(VideoQualityPreference::Balanced), high_res_4k: Some(false), fps_plus_min_bps: 6_000_000, fps_plus_max_jitter_ms: 20 },
    WanFpsPlusGateRule { is_lan_direct: false, preference: Some(VideoQualityPreference::Smooth), high_res_4k: Some(true), fps_plus_min_bps: 6_000_000, fps_plus_max_jitter_ms: 20 },
    WanFpsPlusGateRule { is_lan_direct: false, preference: Some(VideoQualityPreference::Smooth), high_res_4k: Some(false), fps_plus_min_bps: 4_000_000, fps_plus_max_jitter_ms: 20 },
];

pub(crate) fn resolve_wan_fps_plus_gate(
    is_lan_direct: bool,
    preference: VideoQualityPreference,
    high_res_4k: bool,
) -> (u32, u32) {
    appsdk_table_engine::decide(
        WAN_FPS_PLUS_GATE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_lan_direct == is_lan_direct
                && row.preference.is_none_or(|v| v == preference)
                && row.high_res_4k.is_none_or(|v| v == high_res_4k)
        },
        |row| Ok((row.fps_plus_min_bps, row.fps_plus_max_jitter_ms)),
    )
    .expect("complete disjoint WAN_FPS_PLUS_GATE_RULES")[0]
}
