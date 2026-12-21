//! Zero-IO `#[compile_chips(typed)]` VideoQoS circuits for `zterm-webrtc`.
//!
//! - L0 `webrtc.classify_network_path`: `(effective_relay, lan_direct)` -> `NetworkPathClass`
//!   via the frozen `NETWORK_PATH_CLASS_RULES` cold table. Reused by the pacer policy circuit
//!   (`pacer.rs`) and the initial encode cap circuit below (fan-in >= 2).
//! - L1 `webrtc.qos.initial_encode_cap`: safe non-LAN initial `(bitrate, fps, sampling)` cap.
//! - L1 `webrtc.qos.ceiling_probe`: adaptive upward bitrate/FPS ceiling probe ("拓上限") with
//!   mode priority gates (`Quality` = clarity first, `Balanced`, `Smooth` = fluid / game FPS first).
//!
//! Cold slots are typed `&...ColdPolicy` tables (never `()`); every decision is a table row
//! evaluated by `appsdk_table_engine::find_rule`. Chips only fold facts or do continuous math.
use crate::qos_policy::{
    resolve_wan_fps_plus_gate, QosAdaptiveCeilingProbeRule, QosPreferencePriorityRule,
    WanInitialEncodeCapRule, QOS_ADAPTIVE_CEILING_PROBE_RULES, QOS_PREFERENCE_PRIORITY_RULES,
    WAN_INITIAL_ENCODE_CAP_RULES,
};
use crate::VideoQualityPreference;
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};

// ---------------------------------------------------------------------------------------------
// L0 webrtc.classify_network_path
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NetworkPathClass {
    LanDirect,
    WanDirect,
    Relay,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct NetworkPathRule {
    pub(crate) effective_relay: Option<bool>,
    pub(crate) lan_direct: Option<bool>,
    pub(crate) class: NetworkPathClass,
}

// (effective_relay, lan_direct) -> network path class (relay dominates; LAN only when direct)
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const NETWORK_PATH_CLASS_RULES: &[NetworkPathRule] = &[
    NetworkPathRule { effective_relay: Some(true), lan_direct: None, class: NetworkPathClass::Relay },
    NetworkPathRule { effective_relay: Some(false), lan_direct: Some(true), class: NetworkPathClass::LanDirect },
    NetworkPathRule { effective_relay: Some(false), lan_direct: Some(false), class: NetworkPathClass::WanDirect },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct NetworkPathColdPolicy {
    pub(crate) rules: &'static [NetworkPathRule],
}

pub(crate) const DEFAULT_NETWORK_PATH_COLD_POLICY: NetworkPathColdPolicy =
    NetworkPathColdPolicy { rules: NETWORK_PATH_CLASS_RULES };

/// Cold slot accessor so the shared L0 chip can be wired into circuits with different cold tables.
pub(crate) trait NetworkPathPolicySource {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy;
}

impl NetworkPathPolicySource for NetworkPathColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        self
    }
}

/// Hot input accessor for the shared L0 chip.
pub(crate) trait NetworkPathFlags {
    fn effective_relay(&self) -> bool;
    fn lan_direct(&self) -> bool;
}

/// L0 output port: the classified path plus the untouched hot payload for the next chip.
#[derive(Debug, Clone, Copy)]
pub(crate) struct PathClassified<I> {
    pub(crate) class: NetworkPathClass,
    pub(crate) hot: I,
}

pub(crate) fn chip_classify_network_path<C: NetworkPathPolicySource, I: NetworkPathFlags>(
    cold: &C,
    hot: I,
) -> Result<PathClassified<I>, String> {
    let (effective_relay, lan_direct) = (hot.effective_relay(), hot.lan_direct());
    let row = table_engine::find_rule(cold.network_path_policy().rules, |r| {
        r.effective_relay.is_none_or(|v| v == effective_relay)
            && r.lan_direct.is_none_or(|v| v == lan_direct)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "NETWORK_PATH_CLASS_NO_MATCH".to_string())?;
    Ok(PathClassified { class: row.class, hot })
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PathFlags {
    pub(crate) effective_relay: bool,
    pub(crate) lan_direct: bool,
}

impl NetworkPathFlags for PathFlags {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

/// Direct L0 call (no single-chip shell) for the session shell that only needs the class.
pub(crate) fn classify_network_path(effective_relay: bool, lan_direct: bool) -> NetworkPathClass {
    chip_classify_network_path(&DEFAULT_NETWORK_PATH_COLD_POLICY, PathFlags { effective_relay, lan_direct })
        .expect("complete NETWORK_PATH_CLASS_RULES")
        .class
}

// ---------------------------------------------------------------------------------------------
// L1 webrtc.qos.initial_encode_cap
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub(crate) struct InitialEncodeCapColdPolicy {
    pub(crate) path: NetworkPathColdPolicy,
    pub(crate) rules: &'static [WanInitialEncodeCapRule],
}

impl NetworkPathPolicySource for InitialEncodeCapColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        &self.path
    }
}

pub(crate) const DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY: InitialEncodeCapColdPolicy =
    InitialEncodeCapColdPolicy { path: DEFAULT_NETWORK_PATH_COLD_POLICY, rules: WAN_INITIAL_ENCODE_CAP_RULES };

#[derive(Debug, Clone, Copy)]
pub(crate) struct InitialEncodeCapHotInput {
    pub(crate) effective_relay: bool,
    pub(crate) lan_direct: bool,
    pub(crate) high_res_4k: bool,
    pub(crate) high_fps: bool,
    pub(crate) preference: VideoQualityPreference,
}

impl NetworkPathFlags for InitialEncodeCapHotInput {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

/// `(bitrate_bps, fps, sampling_scale_pct)`; `None` = keep full LAN target.
pub(crate) type InitialEncodeCap = Option<(u32, u32, u32)>;

fn chip_decide_initial_encode_cap(
    cold: &InitialEncodeCapColdPolicy,
    classified: PathClassified<InitialEncodeCapHotInput>,
) -> Result<InitialEncodeCap, String> {
    let hot = classified.hot;
    let row = table_engine::find_rule(cold.rules, |r| {
        r.path_class == classified.class
            && r.high_res_4k.is_none_or(|v| v == hot.high_res_4k)
            && r.high_fps.is_none_or(|v| v == hot.high_fps)
            && r.preference.is_none_or(|v| v == hot.preference)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "INITIAL_ENCODE_CAP_NO_MATCH".to_string())?;
    Ok(row.cap)
}

#[compile_chips(typed)]
pub(crate) fn initial_encode_cap_chips(
) -> impl CompositeChip<InitialEncodeCapColdPolicy, InitialEncodeCapHotInput, InitialEncodeCap> {
    const { assert!(std::mem::size_of::<InitialEncodeCapHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<PathClassified<InitialEncodeCapHotInput>>() <= 128) };
    const { assert!(std::mem::size_of::<InitialEncodeCap>() <= 128) };
    StaticChain::bind_chips(
        "webrtc.qos.initial_encode_cap",
        "initial_cap_request",
        "initial_encode_cap",
        [
            Chip::new("classify_network_path", "initial_cap_request", "initial_cap_path", Effect::Pure, chip_classify_network_path),
            Chip::new("decide_initial_encode_cap", "initial_cap_path", "initial_encode_cap", Effect::Pure, chip_decide_initial_encode_cap),
        ],
    )
}

pub fn resolve_initial_encode_cap(
    effective_relay: bool,
    lan_direct: bool,
    high_res_4k: bool,
    high_fps: bool,
    preference: VideoQualityPreference,
) -> InitialEncodeCap {
    initial_encode_cap_chips()
        .run(
            &DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY,
            InitialEncodeCapHotInput { effective_relay, lan_direct, high_res_4k, high_fps, preference },
        )
        .expect("complete WAN_INITIAL_ENCODE_CAP_RULES")
}

// ---------------------------------------------------------------------------------------------
// L1 webrtc.qos.ceiling_probe
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QosProbeStreakOp {
    Reset,
    Hold,
    Increment,
    ResetAfterProbe,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeStreakRule {
    pub(crate) link_clean: Option<bool>,
    pub(crate) eligible: Option<bool>,
    pub(crate) streak_reached: Option<bool>,
    pub(crate) streak_action: QosProbeStreakOp,
    pub(crate) probe_window: bool,
}

// (link_clean, eligible, streak_reached) -> clean-at-ceiling streak op & whether a probe window opens
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const QOS_PROBE_STREAK_RULES: &[QosProbeStreakRule] = &[
    QosProbeStreakRule { link_clean: Some(false), eligible: None, streak_reached: None, streak_action: QosProbeStreakOp::Reset, probe_window: false },
    QosProbeStreakRule { link_clean: Some(true), eligible: Some(false), streak_reached: None, streak_action: QosProbeStreakOp::Hold, probe_window: false },
    QosProbeStreakRule { link_clean: Some(true), eligible: Some(true), streak_reached: Some(false), streak_action: QosProbeStreakOp::Increment, probe_window: false },
    QosProbeStreakRule { link_clean: Some(true), eligible: Some(true), streak_reached: Some(true), streak_action: QosProbeStreakOp::ResetAfterProbe, probe_window: true },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeAxisRule {
    pub(crate) probe_window: Option<bool>,
    pub(crate) fps_first: Option<bool>,
    pub(crate) bps_headroom: Option<bool>,
    pub(crate) fps_headroom: Option<bool>,
    pub(crate) fps_gate_met: Option<bool>,
    pub(crate) bps_gate_met: Option<bool>,
    pub(crate) probe_bps: bool,
    pub(crate) probe_fps: bool,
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

// Mode priority across the two probe axes once a probe window opens:
// - fps_first (Smooth / fluid / game): FPS probes whenever it has headroom; bitrate probes only
//   after FPS reached the mode's `bps_probe_min_fps` gate.
// - !fps_first (Quality / Balanced): bitrate probes whenever it has headroom; FPS probes once
//   bitrate reached the mode's `fps_probe_min_bps` gate (or bitrate is already at its probe max).
// (probe_window, fps_first, bps_headroom, fps_headroom, fps_gate_met, bps_gate_met) -> (probe_bps, probe_fps)
// @table:decisions object=VideoQosPreferencePolicy module=zterm_webrtc
pub(crate) const QOS_PROBE_AXIS_RULES: &[QosProbeAxisRule] = &[
    QosProbeAxisRule { probe_window: Some(false), fps_first: None, bps_headroom: None, fps_headroom: None, fps_gate_met: None, bps_gate_met: None, probe_bps: false, probe_fps: false },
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

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeColdPolicy {
    pub(crate) probe_rules: &'static [QosAdaptiveCeilingProbeRule],
    pub(crate) priority_rules: &'static [QosPreferencePriorityRule],
    pub(crate) streak_rules: &'static [QosProbeStreakRule],
    pub(crate) axis_rules: &'static [QosProbeAxisRule],
    pub(crate) fps_ladder: &'static [u32],
}

pub(crate) const QOS_FPS_LADDER: [u32; 13] = [5, 8, 10, 15, 20, 24, 30, 45, 60, 75, 90, 120, 144];

pub(crate) const DEFAULT_QOS_PROBE_COLD_POLICY: QosProbeColdPolicy = QosProbeColdPolicy {
    probe_rules: QOS_ADAPTIVE_CEILING_PROBE_RULES,
    priority_rules: QOS_PREFERENCE_PRIORITY_RULES,
    streak_rules: QOS_PROBE_STREAK_RULES,
    axis_rules: QOS_PROBE_AXIS_RULES,
    fps_ladder: &QOS_FPS_LADDER,
};

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeHotInput {
    pub(crate) path_class: NetworkPathClass,
    pub(crate) preference: VideoQualityPreference,
    pub(crate) high_res_4k: bool,
    pub(crate) is_atlas: bool,
    pub(crate) probe_enabled: bool,
    pub(crate) has_learned_ceiling: bool,
    pub(crate) queue_overflow_recent: bool,
    pub(crate) loss_pct: u8,
    pub(crate) clean_streak: u8,
    pub(crate) jitter_ms: u32,
    pub(crate) current_bps: u32,
    pub(crate) current_fps: u32,
    pub(crate) base_ceiling_bps: u32,
    pub(crate) base_fps_cap: u32,
    pub(crate) sampling_full: bool,
    pub(crate) clean_window_secs: u64,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeFacts {
    pub(crate) link_clean: bool,
    pub(crate) eligible: bool,
    pub(crate) streak_reached: bool,
    pub(crate) fps_first: bool,
    pub(crate) bps_headroom: bool,
    pub(crate) fps_headroom: bool,
    pub(crate) fps_gate_met: bool,
    pub(crate) bps_gate_met: bool,
    pub(crate) clean_streak: u8,
    pub(crate) incremented_streak: u8,
    pub(crate) base_ceiling_bps: u32,
    pub(crate) base_fps_cap: u32,
    pub(crate) max_probe_bps: u32,
    pub(crate) max_probe_fps: u32,
    pub(crate) step_num: u64,
    pub(crate) step_add_bps: u64,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeStreakDecision {
    pub(crate) next_streak: u8,
    pub(crate) probe_window: bool,
    pub(crate) facts: QosProbeFacts,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct QosProbeAxisPlan {
    pub(crate) next_streak: u8,
    pub(crate) probe_bps: bool,
    pub(crate) probe_fps: bool,
    pub(crate) facts: QosProbeFacts,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct QosProbeOutcome {
    pub(crate) next_streak: u8,
    pub(crate) probed_ceiling_bps: Option<u32>,
    pub(crate) probed_ceiling_fps: Option<u32>,
}

/// Next rung on the FPS ladder strictly above `current`, capped to `ceiling_fps`.
pub(crate) fn step_up_fps_on_ladder(ladder: &[u32], current: u32, ceiling_fps: u32) -> u32 {
    let cap = ceiling_fps.clamp(ladder[0], 144);
    if current >= cap {
        return cap;
    }
    ladder.iter().copied().find(|&f| f > current).map(|f| f.min(cap)).unwrap_or(cap)
}

fn chip_classify_probe_facts(cold: &QosProbeColdPolicy, hot: QosProbeHotInput) -> Result<QosProbeFacts, String> {
    let probe = table_engine::find_rule(cold.probe_rules, |r| {
        r.path_class == hot.path_class
            && r.is_atlas.is_none_or(|v| v == hot.is_atlas)
            && r.high_res_4k.is_none_or(|v| v == hot.high_res_4k)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_CEILING_PROBE_POLICY_NO_MATCH".to_string())?
    .policy;
    let priority = table_engine::find_rule(cold.priority_rules, |r| r.preference == hot.preference)
        .map_err(str::to_string)?
        .ok_or_else(|| "QOS_PREFERENCE_PRIORITY_NO_MATCH".to_string())?
        .policy;
    let base_ceiling = hot.base_ceiling_bps;
    let base_fps_cap = hot.base_fps_cap;
    let link_clean = hot.loss_pct == 0 && !hot.queue_overflow_recent;
    let is_lan_direct = hot.path_class == NetworkPathClass::LanDirect;
    let (fps_plus_min_bps, fps_plus_max_jitter_ms) =
        resolve_wan_fps_plus_gate(is_lan_direct, hot.preference, hot.high_res_4k);
    let bps_headroom = base_ceiling < probe.max_probe_bps;
    let fps_plus_unlocked = is_lan_direct
        || base_fps_cap < 30
        || (hot.sampling_full
            && base_ceiling >= fps_plus_min_bps
            && hot.jitter_ms <= fps_plus_max_jitter_ms);
    let fps_headroom = base_fps_cap < probe.max_probe_fps && fps_plus_unlocked;
    let clean_window_min_secs = match hot.path_class {
        NetworkPathClass::LanDirect => 0,
        NetworkPathClass::WanDirect => 60,
        NetworkPathClass::Relay => 90,
    };
    let eligible = hot.probe_enabled
        && hot.jitter_ms <= probe.max_probe_jitter_ms
        && !hot.has_learned_ceiling
        && hot.clean_window_secs >= clean_window_min_secs
        && (hot.current_bps >= base_ceiling || hot.current_fps >= base_fps_cap)
        && (bps_headroom || fps_headroom);
    let incremented_streak = hot.clean_streak.saturating_add(1);
    let effective_fps_first = priority.probe_fps_first && is_lan_direct;
    Ok(QosProbeFacts {
        link_clean,
        eligible,
        streak_reached: incremented_streak >= probe.clean_ticks_required,
        fps_first: effective_fps_first,
        bps_headroom,
        fps_headroom,
        fps_gate_met: base_fps_cap >= priority.bps_probe_min_fps.min(probe.max_probe_fps),
        bps_gate_met: if is_lan_direct {
            base_ceiling >= priority.fps_probe_min_bps
        } else if base_fps_cap < 30 {
            true
        } else {
            base_ceiling >= fps_plus_min_bps
        },
        clean_streak: hot.clean_streak,
        incremented_streak,
        base_ceiling_bps: base_ceiling,
        base_fps_cap,
        max_probe_bps: probe.max_probe_bps,
        max_probe_fps: probe.max_probe_fps,
        step_num: probe.step_num,
        step_add_bps: probe.step_add_bps,
    })
}

fn chip_decide_probe_streak(cold: &QosProbeColdPolicy, f: QosProbeFacts) -> Result<QosProbeStreakDecision, String> {
    let row = table_engine::find_rule(cold.streak_rules, |r| {
        r.link_clean.is_none_or(|v| v == f.link_clean)
            && r.eligible.is_none_or(|v| v == f.eligible)
            && r.streak_reached.is_none_or(|v| v == f.streak_reached)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_PROBE_STREAK_NO_MATCH".to_string())?;
    let next_streak = match row.streak_action {
        QosProbeStreakOp::Reset | QosProbeStreakOp::ResetAfterProbe => 0,
        QosProbeStreakOp::Hold => f.clean_streak,
        QosProbeStreakOp::Increment => f.incremented_streak,
    };
    Ok(QosProbeStreakDecision { next_streak, probe_window: row.probe_window, facts: f })
}

fn chip_decide_probe_axes(cold: &QosProbeColdPolicy, d: QosProbeStreakDecision) -> Result<QosProbeAxisPlan, String> {
    let f = d.facts;
    let row = table_engine::find_rule(cold.axis_rules, |r| {
        r.probe_window.is_none_or(|v| v == d.probe_window)
            && r.fps_first.is_none_or(|v| v == f.fps_first)
            && r.bps_headroom.is_none_or(|v| v == f.bps_headroom)
            && r.fps_headroom.is_none_or(|v| v == f.fps_headroom)
            && r.fps_gate_met.is_none_or(|v| v == f.fps_gate_met)
            && r.bps_gate_met.is_none_or(|v| v == f.bps_gate_met)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_PROBE_AXIS_NO_MATCH".to_string())?;
    Ok(QosProbeAxisPlan { next_streak: d.next_streak, probe_bps: row.probe_bps, probe_fps: row.probe_fps, facts: f })
}

fn chip_compute_probed_ceiling(cold: &QosProbeColdPolicy, p: QosProbeAxisPlan) -> Result<QosProbeOutcome, String> {
    let f = p.facts;
    let base = f.base_ceiling_bps as u64;
    let next_bps = ((base * f.step_num) / 100)
        .max(base.saturating_add(f.step_add_bps))
        .min(f.max_probe_bps as u64) as u32;
    let next_fps = step_up_fps_on_ladder(cold.fps_ladder, f.base_fps_cap, f.max_probe_fps);
    Ok(QosProbeOutcome {
        next_streak: p.next_streak,
        probed_ceiling_bps: (p.probe_bps && next_bps > f.base_ceiling_bps).then_some(next_bps),
        probed_ceiling_fps: (p.probe_fps && next_fps > f.base_fps_cap).then_some(next_fps),
    })
}

#[compile_chips(typed)]
pub(crate) fn qos_ceiling_probe_chips() -> impl CompositeChip<QosProbeColdPolicy, QosProbeHotInput, QosProbeOutcome> {
    const { assert!(std::mem::size_of::<QosProbeHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeFacts>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeStreakDecision>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeAxisPlan>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeOutcome>() <= 128) };
    StaticChain::bind_chips(
        "webrtc.qos.ceiling_probe",
        "probe_sample",
        "probe_outcome",
        [
            Chip::new("classify_probe_facts", "probe_sample", "probe_facts", Effect::Pure, chip_classify_probe_facts),
            Chip::new("decide_probe_streak", "probe_facts", "probe_streak", Effect::Pure, chip_decide_probe_streak),
            Chip::new("decide_probe_axes", "probe_streak", "probe_axes", Effect::Pure, chip_decide_probe_axes),
            Chip::new("compute_probed_ceiling", "probe_axes", "probe_outcome", Effect::Pure, chip_compute_probed_ceiling),
        ],
    )
}

pub(crate) fn inspect_qos_chips() -> [Inspection; 2] {
    [initial_encode_cap_chips().inspect(), qos_ceiling_probe_chips().inspect()]
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn l0_ports_fit() -> bool {
        std::mem::size_of::<PathFlags>() <= 64
            && std::mem::size_of::<PathClassified<PathFlags>>() <= 64
    }
    const _: () = assert!(l0_ports_fit());

    #[test]
    fn network_path_l0_is_complete_and_relay_dominates() {
        assert_eq!(classify_network_path(true, true), NetworkPathClass::Relay);
        assert_eq!(classify_network_path(true, false), NetworkPathClass::Relay);
        assert_eq!(classify_network_path(false, true), NetworkPathClass::LanDirect);
        assert_eq!(classify_network_path(false, false), NetworkPathClass::WanDirect);
    }

    #[test]
    fn network_path_cold_row_override_changes_initial_encode_cap() {
        let hot = InitialEncodeCapHotInput {
            effective_relay: false,
            lan_direct: true,
            high_res_4k: false,
            high_fps: false,
            preference: VideoQualityPreference::Balanced,
        };
        // Default: LAN direct keeps full target (no cap).
        assert_eq!(initial_encode_cap_chips().run(&DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY, hot).unwrap(), None);
        // Override: treat every non-relay path as WAN -> the WAN Balanced 1080p cap now applies.
        static WAN_ONLY_PATH_RULES: &[NetworkPathRule] = &[
            NetworkPathRule { effective_relay: Some(true), lan_direct: None, class: NetworkPathClass::Relay },
            NetworkPathRule { effective_relay: Some(false), lan_direct: None, class: NetworkPathClass::WanDirect },
        ];
        let cold = InitialEncodeCapColdPolicy {
            path: NetworkPathColdPolicy { rules: WAN_ONLY_PATH_RULES },
            ..DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY
        };
        assert_eq!(initial_encode_cap_chips().run(&cold, hot).unwrap(), Some((2_000_000, 30, 100)));
    }

    #[test]
    fn initial_encode_cap_cold_row_override_changes_cap() {
        let hot = InitialEncodeCapHotInput {
            effective_relay: true,
            lan_direct: false,
            high_res_4k: false,
            high_fps: false,
            preference: VideoQualityPreference::Quality,
        };
        assert_eq!(resolve_initial_encode_cap(true, false, false, false, VideoQualityPreference::Quality), Some((2_000_000, 24, 100)));
        static RELAY_QUALITY_OVERRIDE: &[WanInitialEncodeCapRule] = &[WanInitialEncodeCapRule {
            path_class: NetworkPathClass::Relay,
            high_res_4k: None,
            high_fps: None,
            preference: None,
            cap: Some((900_000, 15, 50)),
        }];
        let cold = InitialEncodeCapColdPolicy { rules: RELAY_QUALITY_OVERRIDE, ..DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY };
        assert_eq!(initial_encode_cap_chips().run(&cold, hot).unwrap(), Some((900_000, 15, 50)));
    }

    fn probe_hot(preference: VideoQualityPreference, base_ceiling_bps: u32, base_fps_cap: u32, clean_streak: u8) -> QosProbeHotInput {
        QosProbeHotInput {
            path_class: NetworkPathClass::LanDirect,
            preference,
            high_res_4k: false,
            is_atlas: false,
            probe_enabled: true,
            has_learned_ceiling: false,
            queue_overflow_recent: false,
            loss_pct: 0,
            clean_streak,
            jitter_ms: 5,
            current_bps: base_ceiling_bps,
            current_fps: base_fps_cap,
            base_ceiling_bps,
            base_fps_cap,
            sampling_full: true,
            clean_window_secs: 120,
        }
    }

    #[test]
    fn ceiling_probe_streak_and_mode_priority_follow_default_tables() {
        let chips = qos_ceiling_probe_chips();
        let cold = &DEFAULT_QOS_PROBE_COLD_POLICY;
        // First clean tick on LAN (clean_ticks_required = 2) only increments the streak.
        let first = chips.run(cold, probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 0)).unwrap();
        assert_eq!(first, QosProbeOutcome { next_streak: 1, probed_ceiling_bps: None, probed_ceiling_fps: None });
        // Second clean tick: Smooth probes FPS first; bitrate waits for the 60fps gate.
        let smooth = chips.run(cold, probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 1)).unwrap();
        assert_eq!(smooth, QosProbeOutcome { next_streak: 0, probed_ceiling_bps: None, probed_ceiling_fps: Some(45) });
        // Quality probes bitrate first; FPS waits for the 4 Mbps gate.
        let quality = chips.run(cold, probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1)).unwrap();
        assert_eq!(quality, QosProbeOutcome { next_streak: 0, probed_ceiling_bps: Some(7_000_000), probed_ceiling_fps: None });
        // Loss resets the streak and never probes.
        let mut lossy = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1);
        lossy.loss_pct = 3;
        assert_eq!(chips.run(cold, lossy).unwrap(), QosProbeOutcome { next_streak: 0, probed_ceiling_bps: None, probed_ceiling_fps: None });
    }

    #[test]
    fn ceiling_probe_axis_row_override_flips_mode_priority() {
        let hot = probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 1);
        // Override: fps_first modes may probe bitrate together with FPS even below the FPS gate.
        static SMOOTH_PROBES_BOTH: &[QosProbeAxisRule] = &[
            QosProbeAxisRule { probe_window: Some(false), fps_first: None, bps_headroom: None, fps_headroom: None, fps_gate_met: None, bps_gate_met: None, probe_bps: false, probe_fps: false },
            QosProbeAxisRule { probe_window: Some(true), fps_first: None, bps_headroom: None, fps_headroom: None, fps_gate_met: None, bps_gate_met: None, probe_bps: true, probe_fps: true },
        ];
        let cold = QosProbeColdPolicy { axis_rules: SMOOTH_PROBES_BOTH, ..DEFAULT_QOS_PROBE_COLD_POLICY };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap(),
            QosProbeOutcome { next_streak: 0, probed_ceiling_bps: Some(7_000_000), probed_ceiling_fps: Some(45) }
        );
    }

    #[test]
    fn ceiling_probe_streak_row_override_changes_probe_cadence() {
        let hot = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 0);
        // Override: open a probe window on every eligible clean tick (no streak accumulation).
        static PROBE_EVERY_TICK: &[QosProbeStreakRule] = &[
            QosProbeStreakRule { link_clean: Some(false), eligible: None, streak_reached: None, streak_action: QosProbeStreakOp::Reset, probe_window: false },
            QosProbeStreakRule { link_clean: Some(true), eligible: Some(false), streak_reached: None, streak_action: QosProbeStreakOp::Hold, probe_window: false },
            QosProbeStreakRule { link_clean: Some(true), eligible: Some(true), streak_reached: None, streak_action: QosProbeStreakOp::ResetAfterProbe, probe_window: true },
        ];
        let cold = QosProbeColdPolicy { streak_rules: PROBE_EVERY_TICK, ..DEFAULT_QOS_PROBE_COLD_POLICY };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap().probed_ceiling_bps,
            Some(7_000_000)
        );
        assert_eq!(qos_ceiling_probe_chips().run(&DEFAULT_QOS_PROBE_COLD_POLICY, hot).unwrap().probed_ceiling_bps, None);
    }

    #[test]
    fn ceiling_probe_policy_row_override_changes_probe_ceiling() {
        let hot = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1);
        static TIGHT_LAN_PROBE: &[QosAdaptiveCeilingProbeRule] = &[QosAdaptiveCeilingProbeRule {
            path_class: NetworkPathClass::LanDirect,
            is_atlas: None,
            high_res_4k: None,
            policy: crate::qos_policy::QosAdaptiveCeilingProbePolicy {
                max_probe_bps: 5_000_000,
                max_probe_fps: 60,
                max_probe_jitter_ms: 200,
                clean_ticks_required: 2,
                step_num: 135,
                step_add_bps: 4_000_000,
                lan_game_floor_bps: 12_000_000,
            },
        }];
        let cold = QosProbeColdPolicy { probe_rules: TIGHT_LAN_PROBE, ..DEFAULT_QOS_PROBE_COLD_POLICY };
        assert_eq!(qos_ceiling_probe_chips().run(&cold, hot).unwrap().probed_ceiling_bps, Some(5_000_000));
    }

    #[test]
    fn qos_chips_inspect_with_expected_ids() {
        let ids: Vec<String> = inspect_qos_chips().iter().map(|i| i.graph.id.clone()).collect();
        assert_eq!(ids, vec!["webrtc.qos.initial_encode_cap", "webrtc.qos.ceiling_probe"]);
    }
}
