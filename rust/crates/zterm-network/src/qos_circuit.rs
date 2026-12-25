// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Zero-IO, zero-branch, gate-level + PLA truth-table + register-tick QoS circuits.
//!
//! Circuits:
//! - `net.qos.initial_encode_cap` (L1)
//! - `net.qos.ceiling_probe`      (L1)
//! - `net.qos.pli_recovery`       (L1)
//! - `net.qos.tick`               (L2, 6-chip synchronous RTCP QoS tick)
//!
//! Zero handwritten `if` / `match`: every condition, multiplexer, clamp, EMA,
//! latch, streak counter, ladder step, and PLA lookup runs through
//! `pipeline_runtime::operators` (`logic`, `mux`, `cmp`, `arith`, `lut`).

use zterm_chip_wrapper::zterm_chips_typed;
use crate::config::{active_network_policy, ProbePolicyConfig};
use crate::qos_fsm::{
    self, VideoQosMemory, VideoQosOp, VideoQosState, VideoQosTransitionSpecRow,
};
use crate::qos_tables::{
    apply_locked_probe_config, resolve_pli_recovery_plan, resolve_qos_adaptive_ceiling_probe_policy,
    resolve_qos_degradation_stage, resolve_qos_preference_priority_policy,
    resolve_qos_ramp_phase_override, resolve_qos_recovery_stage,
    resolve_qos_route_preference_policy, resolve_resolution_degrade_action,
    resolve_sampling_gradient_step, resolve_severe_cut_factor, resolve_wan_early_brake_action,
    resolve_wan_fps_plus_gate, PliRecoveryPlan, QosAdaptiveCeilingProbeRule, QosDegradeBitrateOp,
    QosProbeAxisRule, QosProbeStreakOp, QosProbeStreakRule,
    QosRecoverOp, ResolutionDegradeAction, SamplingGradientDirection, VideoQualityPreference,
    WanEarlyBrakeAction, WanInitialEncodeCapRule, QOS_ADAPTIVE_CEILING_PROBE_RULES, QOS_FPS_LADDER,
    QOS_PREFERENCE_PRIORITY_RULES, QOS_PROBE_AXIS_RULES, QOS_PROBE_STREAK_RULES,
    QOS_SAMPLING_LADDER, WAN_INITIAL_ENCODE_CAP_RULES,
};
use crate::scenario::{
    chip_classify_network_path, classify_network_path, NetworkPathClass, NetworkPathColdPolicy,
    NetworkPathFlags, NetworkPathPolicySource, PathClassified, DEFAULT_NETWORK_PATH_COLD_POLICY,
};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::operators::{arith, cmp, logic, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};

pub const QOS_FLOOR_BPS: u32 = 500_000;
pub const QOS_CONGESTION_FPS_FLOOR: u32 = 10;
pub const QOS_QUALITY_CUT_FPS_THRESHOLD: u32 = 15;

// ---------------------------------------------------------------------------------------------
// L1 net.qos.initial_encode_cap
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct InitialEncodeCapColdPolicy {
    pub path: NetworkPathColdPolicy,
    pub rules: &'static [WanInitialEncodeCapRule],
}

impl NetworkPathPolicySource for InitialEncodeCapColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        &self.path
    }
}

pub const DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY: InitialEncodeCapColdPolicy =
    InitialEncodeCapColdPolicy {
        path: DEFAULT_NETWORK_PATH_COLD_POLICY,
        rules: WAN_INITIAL_ENCODE_CAP_RULES,
    };

#[derive(Debug, Clone, Copy)]
pub struct InitialEncodeCapHotInput {
    pub effective_relay: bool,
    pub lan_direct: bool,
    pub high_res_4k: bool,
    pub high_fps: bool,
    pub preference: VideoQualityPreference,
}

impl NetworkPathFlags for InitialEncodeCapHotInput {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

pub type InitialEncodeCap = Option<(u32, u32, u32)>;

fn chip_decide_initial_encode_cap(
    cold: &InitialEncodeCapColdPolicy,
    classified: PathClassified<InitialEncodeCapHotInput>,
) -> Result<InitialEncodeCap, String> {
    let hot = classified.hot;
    let row = table_engine::find_rule(cold.rules, |r| {
        logic::all(&[
            cmp::eq(r.path_class, classified.class),
            r.high_res_4k.is_none_or(|v| cmp::eq(v, hot.high_res_4k)),
            r.high_fps.is_none_or(|v| cmp::eq(v, hot.high_fps)),
            r.preference.is_none_or(|v| cmp::eq(v, hot.preference)),
        ])
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "INITIAL_ENCODE_CAP_NO_MATCH".to_string())?;
    Ok(row.cap)
}

zterm_chips_typed!(
    pub initial_encode_cap_chips,
    CompositeChip<InitialEncodeCapColdPolicy, InitialEncodeCapHotInput, InitialEncodeCap>,
    pre {
const { assert!(std::mem::size_of::<InitialEncodeCapHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<PathClassified<InitialEncodeCapHotInput>>() <= 128) };
    const { assert!(std::mem::size_of::<InitialEncodeCap>() <= 128) };
    },
    StaticChain::bind_chips(
        "net.qos.initial_encode_cap",
        "initial_cap_request",
        "initial_encode_cap",
        [
            Chip::new(
                "classify_network_path",
                "initial_cap_request",
                "initial_cap_path",
                Effect::Pure,
                chip_classify_network_path,
            ),
            Chip::new(
                "decide_initial_encode_cap",
                "initial_cap_path",
                "initial_encode_cap",
                Effect::Pure,
                chip_decide_initial_encode_cap,
            ),
        ],
    )
);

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
            InitialEncodeCapHotInput {
                effective_relay,
                lan_direct,
                high_res_4k,
                high_fps,
                preference,
            },
        )
        .expect("complete WAN_INITIAL_ENCODE_CAP_RULES")
}

// ---------------------------------------------------------------------------------------------
// L1 net.qos.pli_recovery
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct PliRecoveryColdPolicy {
    pub marker: u8,
}

pub const DEFAULT_PLI_RECOVERY_COLD_POLICY: PliRecoveryColdPolicy =
    PliRecoveryColdPolicy { marker: 0 };

#[derive(Debug, Clone, Copy)]
pub struct PliRecoveryHotInput {
    pub consecutive_plis: u32,
    pub lan_direct: bool,
    pub cached_idr_bytes: Option<usize>,
}

#[derive(Debug, Clone, Copy)]
pub struct PliRecoverySensed {
    pub consecutive_plis: u32,
    pub lan_direct: bool,
    pub cached_idr_bytes: Option<usize>,
}

fn chip_sense_pli_signals(
    _cold: &PliRecoveryColdPolicy,
    hot: PliRecoveryHotInput,
) -> Result<PliRecoverySensed, String> {
    Ok(PliRecoverySensed {
        consecutive_plis: hot.consecutive_plis,
        lan_direct: hot.lan_direct,
        cached_idr_bytes: hot.cached_idr_bytes,
    })
}

fn chip_decide_pli_recovery_plan(
    _cold: &PliRecoveryColdPolicy,
    sensed: PliRecoverySensed,
) -> Result<PliRecoveryPlan, String> {
    Ok(resolve_pli_recovery_plan(
        sensed.consecutive_plis,
        sensed.lan_direct,
        sensed.cached_idr_bytes,
    ))
}

zterm_chips_typed!(
    pub pli_recovery_chips,
    CompositeChip<PliRecoveryColdPolicy, PliRecoveryHotInput, PliRecoveryPlan>,
    pre {
const { assert!(std::mem::size_of::<PliRecoveryHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<PliRecoveryPlan>() <= 128) };
    },
    StaticChain::bind_chips(
        "net.qos.pli_recovery",
        "pli_recovery_request",
        "pli_recovery_plan",
        [
            Chip::new(
                "sense_pli_signals",
                "pli_recovery_request",
                "pli_recovery_sensed",
                Effect::Pure,
                chip_sense_pli_signals,
            ),
            Chip::new(
                "decide_pli_recovery_plan",
                "pli_recovery_sensed",
                "pli_recovery_plan",
                Effect::Pure,
                chip_decide_pli_recovery_plan,
            ),
        ],
    )
);

pub fn run_pli_recovery_circuit(
    consecutive_plis: u32,
    lan_direct: bool,
    cached_idr_bytes: Option<usize>,
) -> PliRecoveryPlan {
    pli_recovery_chips()
        .run(
            &DEFAULT_PLI_RECOVERY_COLD_POLICY,
            PliRecoveryHotInput {
                consecutive_plis,
                lan_direct,
                cached_idr_bytes,
            },
        )
        .expect("complete PLI recovery circuit")
}

// ---------------------------------------------------------------------------------------------
// L1 net.qos.ceiling_probe
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct QosProbeColdPolicy {
    pub probe_rules: &'static [QosAdaptiveCeilingProbeRule],
    pub priority_rules: &'static [(VideoQualityPreference, crate::qos_tables::QosPreferencePriorityPolicy)],
    pub streak_rules: &'static [QosProbeStreakRule],
    pub axis_rules: &'static [QosProbeAxisRule],
    pub fps_ladder: &'static [u32],
    pub apply_locked_config: bool,
}

pub const DEFAULT_QOS_PROBE_COLD_POLICY: QosProbeColdPolicy = QosProbeColdPolicy {
    probe_rules: QOS_ADAPTIVE_CEILING_PROBE_RULES,
    priority_rules: QOS_PREFERENCE_PRIORITY_RULES,
    streak_rules: QOS_PROBE_STREAK_RULES,
    axis_rules: QOS_PROBE_AXIS_RULES,
    fps_ladder: &QOS_FPS_LADDER,
    apply_locked_config: true,
};

#[derive(Debug, Clone, Copy)]
pub struct QosProbeHotInput {
    pub path_class: NetworkPathClass,
    pub preference: VideoQualityPreference,
    pub high_res_4k: bool,
    pub is_atlas: bool,
    pub probe_enabled: bool,
    pub has_learned_ceiling: bool,
    pub queue_overflow_recent: bool,
    pub loss_pct: u8,
    pub clean_streak: u8,
    pub jitter_ms: u32,
    pub current_bps: u32,
    pub current_fps: u32,
    pub base_ceiling_bps: u32,
    pub base_fps_cap: u32,
    pub sampling_full: bool,
    pub clean_window_secs: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct QosProbeFacts {
    pub link_clean: bool,
    pub eligible: bool,
    pub streak_reached: bool,
    pub fps_first: bool,
    pub bps_headroom: bool,
    pub fps_headroom: bool,
    pub fps_gate_met: bool,
    pub bps_gate_met: bool,
    pub clean_streak: u8,
    pub incremented_streak: u8,
    pub base_ceiling_bps: u32,
    pub base_fps_cap: u32,
    pub max_probe_bps: u32,
    pub max_probe_fps: u32,
    pub step_num: u64,
    pub step_add_bps: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct QosProbeStreakDecision {
    pub next_streak: u8,
    pub probe_window: bool,
    pub facts: QosProbeFacts,
}

#[derive(Debug, Clone, Copy)]
pub struct QosProbeAxisPlan {
    pub next_streak: u8,
    pub probe_bps: bool,
    pub probe_fps: bool,
    pub facts: QosProbeFacts,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QosProbeOutcome {
    pub next_streak: u8,
    pub probed_ceiling_bps: Option<u32>,
    pub probed_ceiling_fps: Option<u32>,
}

/// Next rung on the FPS ladder strictly above `current`, capped to `ceiling_fps`.
pub fn step_up_fps_on_ladder(ladder: &[u32], current: u32, ceiling_fps: u32) -> u32 {
    let cap = arith::clamp_u32(ceiling_fps, ladder[0], 144);
    let next = arith::ladder_step_up(ladder, current, cap);
    mux::mux2(cmp::ge(current, cap), cap, next)
}

fn chip_classify_probe_facts(
    cold: &QosProbeColdPolicy,
    hot: QosProbeHotInput,
) -> Result<QosProbeFacts, String> {
    let raw_probe = table_engine::find_rule(cold.probe_rules, |r| {
        logic::and3(
            cmp::eq(r.path_class, hot.path_class),
            r.is_atlas.is_none_or(|v| cmp::eq(v, hot.is_atlas)),
            r.high_res_4k.is_none_or(|v| cmp::eq(v, hot.high_res_4k)),
        )
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_CEILING_PROBE_POLICY_NO_MATCH".to_string())?
    .policy;
    let probe = mux::mux2(
        cold.apply_locked_config,
        apply_locked_probe_config(hot.path_class, raw_probe),
        raw_probe,
    );
    let priority = table_engine::find_rule(cold.priority_rules, |r| {
        cmp::eq(r.0, hot.preference)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_PREFERENCE_PRIORITY_NO_MATCH".to_string())?
    .1;
    let base_ceiling = hot.base_ceiling_bps;
    let base_fps_cap = hot.base_fps_cap;
    let link_clean = logic::and(cmp::eq(hot.loss_pct, 0), logic::not(hot.queue_overflow_recent));
    let is_lan_direct = cmp::eq(hot.path_class, NetworkPathClass::LanDirect);
    let is_wan_direct = cmp::eq(hot.path_class, NetworkPathClass::WanDirect);
    let (fps_plus_min_bps, fps_plus_max_jitter_ms) =
        resolve_wan_fps_plus_gate(is_lan_direct, hot.preference, hot.high_res_4k);
    let bps_headroom = cmp::lt(base_ceiling, probe.max_probe_bps);
    let fps_plus_unlocked = logic::or3(
        is_lan_direct,
        cmp::lt(base_fps_cap, 30),
        logic::and3(
            hot.sampling_full,
            cmp::ge(base_ceiling, fps_plus_min_bps),
            cmp::le(hot.jitter_ms, fps_plus_max_jitter_ms),
        ),
    );
    let fps_headroom = logic::and(cmp::lt(base_fps_cap, probe.max_probe_fps), fps_plus_unlocked);
    let clean_window_min_secs = mux::priority_mux([(is_lan_direct, 0u64), (is_wan_direct, 20)], 90);
    let eligible = logic::all(&[
        hot.probe_enabled,
        cmp::le(hot.jitter_ms, probe.max_probe_jitter_ms),
        logic::not(hot.has_learned_ceiling),
        cmp::ge(hot.clean_window_secs, clean_window_min_secs),
        logic::or(
            cmp::ge(hot.current_bps, base_ceiling),
            cmp::ge(hot.current_fps, base_fps_cap),
        ),
        logic::or(bps_headroom, fps_headroom),
    ]);
    let incremented_streak = hot.clean_streak.saturating_add(1);
    let effective_fps_first = logic::and(priority.probe_fps_first, is_lan_direct);
    let bps_gate_met = mux::priority_mux(
        [
            (is_lan_direct, cmp::ge(base_ceiling, priority.fps_probe_min_bps)),
            (cmp::lt(base_fps_cap, 30), true),
        ],
        cmp::ge(base_ceiling, fps_plus_min_bps),
    );
    Ok(QosProbeFacts {
        link_clean,
        eligible,
        streak_reached: cmp::ge(incremented_streak, probe.clean_ticks_required),
        fps_first: effective_fps_first,
        bps_headroom,
        fps_headroom,
        fps_gate_met: cmp::ge(
            base_fps_cap,
            arith::min_u32(priority.bps_probe_min_fps, probe.max_probe_fps),
        ),
        bps_gate_met,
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

fn chip_decide_probe_streak(
    cold: &QosProbeColdPolicy,
    f: QosProbeFacts,
) -> Result<QosProbeStreakDecision, String> {
    let row = table_engine::find_rule(cold.streak_rules, |r| {
        logic::and3(
            r.link_clean.is_none_or(|v| cmp::eq(v, f.link_clean)),
            r.eligible.is_none_or(|v| cmp::eq(v, f.eligible)),
            r.streak_reached.is_none_or(|v| cmp::eq(v, f.streak_reached)),
        )
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_PROBE_STREAK_NO_MATCH".to_string())?;
    let next_streak = mux::priority_mux(
        [
            (cmp::eq(row.streak_action, QosProbeStreakOp::Hold), f.clean_streak),
            (
                cmp::eq(row.streak_action, QosProbeStreakOp::Increment),
                f.incremented_streak,
            ),
        ],
        0,
    );
    Ok(QosProbeStreakDecision {
        next_streak,
        probe_window: row.probe_window,
        facts: f,
    })
}

fn chip_decide_probe_axes(
    cold: &QosProbeColdPolicy,
    d: QosProbeStreakDecision,
) -> Result<QosProbeAxisPlan, String> {
    let f = d.facts;
    let row = table_engine::find_rule(cold.axis_rules, |r| {
        logic::all(&[
            r.probe_window.is_none_or(|v| cmp::eq(v, d.probe_window)),
            r.fps_first.is_none_or(|v| cmp::eq(v, f.fps_first)),
            r.bps_headroom.is_none_or(|v| cmp::eq(v, f.bps_headroom)),
            r.fps_headroom.is_none_or(|v| cmp::eq(v, f.fps_headroom)),
            r.fps_gate_met.is_none_or(|v| cmp::eq(v, f.fps_gate_met)),
            r.bps_gate_met.is_none_or(|v| cmp::eq(v, f.bps_gate_met)),
        ])
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "QOS_PROBE_AXIS_NO_MATCH".to_string())?;
    Ok(QosProbeAxisPlan {
        next_streak: d.next_streak,
        probe_bps: row.probe_bps,
        probe_fps: row.probe_fps,
        facts: f,
    })
}

fn chip_compute_probed_ceiling(
    cold: &QosProbeColdPolicy,
    p: QosProbeAxisPlan,
) -> Result<QosProbeOutcome, String> {
    let f = p.facts;
    let base = f.base_ceiling_bps as u64;
    let mult_bps = base.saturating_mul(f.step_num) / 100;
    let add_bps = base.saturating_add(f.step_add_bps);
    let next_bps = arith::min_u64(arith::max_u64(mult_bps, add_bps), f.max_probe_bps as u64) as u32;
    let next_fps = step_up_fps_on_ladder(cold.fps_ladder, f.base_fps_cap, f.max_probe_fps);
    Ok(QosProbeOutcome {
        next_streak: p.next_streak,
        probed_ceiling_bps: mux::gate_opt(
            logic::and(p.probe_bps, cmp::gt(next_bps, f.base_ceiling_bps)),
            next_bps,
        ),
        probed_ceiling_fps: mux::gate_opt(
            logic::and(p.probe_fps, cmp::gt(next_fps, f.base_fps_cap)),
            next_fps,
        ),
    })
}

zterm_chips_typed!(
    pub qos_ceiling_probe_chips,
    CompositeChip<QosProbeColdPolicy, QosProbeHotInput, QosProbeOutcome>,
    pre {
const { assert!(std::mem::size_of::<QosProbeHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeFacts>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeStreakDecision>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeAxisPlan>() <= 128) };
    const { assert!(std::mem::size_of::<QosProbeOutcome>() <= 128) };
    },
    StaticChain::bind_chips(
        "net.qos.ceiling_probe",
        "probe_sample",
        "probe_outcome",
        [
            Chip::new(
                "classify_probe_facts",
                "probe_sample",
                "probe_facts",
                Effect::Pure,
                chip_classify_probe_facts,
            ),
            Chip::new(
                "decide_probe_streak",
                "probe_facts",
                "probe_streak",
                Effect::Pure,
                chip_decide_probe_streak,
            ),
            Chip::new(
                "decide_probe_axes",
                "probe_streak",
                "probe_axes",
                Effect::Pure,
                chip_decide_probe_axes,
            ),
            Chip::new(
                "compute_probed_ceiling",
                "probe_axes",
                "probe_outcome",
                Effect::Pure,
                chip_compute_probed_ceiling,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------------------------
// L2 net.qos.tick (complete synchronous RTCP QoS register-tick circuit)
// ---------------------------------------------------------------------------------------------

const REG_HAS_LEARNED: u8 = 1 << 0;
const REG_HAS_LAST_CUT: u8 = 1 << 1;
const REG_HAS_ZERO_LOSS: u8 = 1 << 2;
const REG_HAS_LAST_RAMP: u8 = 1 << 3;
const REG_HAS_EMA: u8 = 1 << 4;

const WIRE_EARLY_BRAKE: u8 = 1 << 0;
const WIRE_STRICTLY_CLEAN: u8 = 1 << 1;
const WIRE_BELOW_CEILING: u8 = 1 << 2;
const WIRE_RELAX_READY: u8 = 1 << 3;
const WIRE_RELAX_CLEARS: u8 = 1 << 4;
const WIRE_EMIT_DELTA: u8 = 1 << 5;

const CFG_PROBE_ENABLED: u8 = 1 << 0;
const CFG_HIGH_RES_4K: u8 = 1 << 1;
const CFG_IS_ATLAS: u8 = 1 << 2;
const CFG_LOCK_FULL_RES: u8 = 1 << 3;

/// Compact `Copy`, deterministic QoS state register (timestamps in `u64` ms).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosRegister {
    pub last_severe_cut_at_ms: u64,
    pub clean_zero_loss_since_ms: u64,
    pub last_ramp_at_ms: u64,
    pub clean_goodput_ema_bps: u64,
    pub fsm_memory: VideoQosMemory,
    pub current_bitrate_bps: u32,
    pub current_fps: u32,
    pub sampling_scale_pct: u32,
    pub probed_ceiling_bps: u32,
    pub probed_ceiling_fps: u32,
    pub learned_ceiling_bps: u32,
    pub post_cut_clean_streak: u8,
    pub clean_at_ceiling_streak: u8,
    pub path_class: NetworkPathClass,
    pub preference: VideoQualityPreference,
    pub config_flags: u8,
    pub opt_flags: u8,
}

impl VideoQosRegister {
    pub fn new(
        initial_bitrate_bps: u32,
        initial_fps: u32,
        path_class: NetworkPathClass,
        preference: VideoQualityPreference,
    ) -> Self {
        Self {
            last_severe_cut_at_ms: 0,
            clean_zero_loss_since_ms: 0,
            last_ramp_at_ms: 0,
            clean_goodput_ema_bps: 0,
            fsm_memory: VideoQosMemory::initial(0),
            current_bitrate_bps: arith::max_u32(initial_bitrate_bps, QOS_FLOOR_BPS),
            current_fps: arith::clamp_u32(initial_fps, QOS_FPS_LADDER[0], 144),
            sampling_scale_pct: 100,
            probed_ceiling_bps: 0,
            probed_ceiling_fps: 0,
            learned_ceiling_bps: 0,
            post_cut_clean_streak: 0,
            clean_at_ceiling_streak: 0,
            path_class,
            preference,
            config_flags: 0,
            opt_flags: 0,
        }
    }

    pub fn set_flag(&mut self, bit: u8, enabled: bool) {
        self.config_flags = mux::mux2(enabled, self.config_flags | bit, self.config_flags & !bit);
    }

    pub const fn has_flag(&self, bit: u8) -> bool {
        (self.config_flags & bit) != 0
    }

    pub fn set_probe_enabled(&mut self, enabled: bool) {
        self.set_flag(CFG_PROBE_ENABLED, enabled);
    }

    pub fn set_high_res_4k(&mut self, enabled: bool) {
        self.set_flag(CFG_HIGH_RES_4K, enabled);
    }

    pub fn set_atlas_mode(&mut self, enabled: bool) {
        self.set_flag(CFG_IS_ATLAS, enabled);
    }

    pub fn set_lock_full_resolution(&mut self, lock: bool) {
        self.set_flag(CFG_LOCK_FULL_RES, lock);
        self.sampling_scale_pct = mux::mux2(lock, 100, self.sampling_scale_pct);
    }

    pub fn apply_wan_initial_cap(&mut self, cap_bps: u32, cap_fps: u32, scale_pct: u32) {
        self.current_bitrate_bps = arith::max_u32(
            arith::min_u32(self.current_bitrate_bps, cap_bps),
            QOS_FLOOR_BPS,
        );
        self.current_fps = arith::clamp_u32(
            arith::min_u32(self.current_fps, cap_fps),
            QOS_FPS_LADDER[0],
            144,
        );
        let force_100 = logic::or(
            self.has_flag(CFG_LOCK_FULL_RES),
            cmp::ne(self.preference, VideoQualityPreference::Smooth),
        );
        self.sampling_scale_pct = mux::mux2(
            force_100,
            100,
            arith::clamp_u32(scale_pct, QOS_SAMPLING_LADDER[0], 100),
        );
    }

    pub fn is_lan_direct(&self) -> bool {
        cmp::eq(self.path_class, NetworkPathClass::LanDirect)
    }

    pub fn learned_ceiling(&self) -> Option<u32> {
        mux::gate_opt(
            (self.opt_flags & REG_HAS_LEARNED) != 0,
            self.learned_ceiling_bps,
        )
    }

    pub fn last_severe_cut_at(&self) -> Option<u64> {
        mux::gate_opt(
            (self.opt_flags & REG_HAS_LAST_CUT) != 0,
            self.last_severe_cut_at_ms,
        )
    }

    pub fn clean_zero_loss_since(&self) -> Option<u64> {
        mux::gate_opt(
            (self.opt_flags & REG_HAS_ZERO_LOSS) != 0,
            self.clean_zero_loss_since_ms,
        )
    }

    pub fn last_ramp_at(&self) -> Option<u64> {
        mux::gate_opt(
            (self.opt_flags & REG_HAS_LAST_RAMP) != 0,
            self.last_ramp_at_ms,
        )
    }

    pub fn clean_goodput_ema(&self) -> Option<u64> {
        mux::gate_opt(
            (self.opt_flags & REG_HAS_EMA) != 0,
            self.clean_goodput_ema_bps,
        )
    }
}

#[inline(always)]
fn set_bit(flags: u8, bit: u8, present: bool) -> u8 {
    mux::mux2(present, flags | bit, flags & !bit)
}

#[inline(always)]
const fn has_bit(flags: u8, bit: u8) -> bool {
    (flags & bit) != 0
}

fn resolve_target_sampling_scale(
    cur_scale: u32,
    is_lan: bool,
    pref: VideoQualityPreference,
    lock_res: bool,
    at_final_stage: bool,
    sampling_floor: u32,
) -> u32 {
    let action = resolve_resolution_degrade_action(
        is_lan,
        pref,
        lock_res,
        at_final_stage,
        cmp::gt(cur_scale, sampling_floor),
    );
    mux::priority_mux(
        [
            (cmp::eq(action, ResolutionDegradeAction::KeepFull100), 100),
            (
                cmp::eq(action, ResolutionDegradeAction::HoldCurrent),
                cur_scale,
            ),
        ],
        resolve_sampling_gradient_step(
            cur_scale,
            SamplingGradientDirection::StepDown,
            sampling_floor,
        ),
    )
}

#[derive(Debug, Clone, Copy)]
pub struct QosTickEntry {
    pub now_ms: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct QosTickColdPolicy<'a> {
    pub fsm_rows: &'a [VideoQosTransitionSpecRow],
    pub probe_cold: QosProbeColdPolicy,
    pub probe_cfg: ProbePolicyConfig,
    pub fps_ladder: &'static [u32],
    pub prev_reg: VideoQosRegister,
    pub fraction_lost: u8,
    pub jitter_ms: u32,
    pub ceiling_bps: u32,
    pub ceiling_fps: u32,
    pub now_ms: u64,
    pub queue_overflow_recent: bool,
}

pub fn default_qos_tick_cold<'a>(
    fsm_rows: &'a [VideoQosTransitionSpecRow],
    prev_reg: VideoQosRegister,
    fraction_lost: u8,
    jitter_ms: u32,
    ceiling_bps: u32,
    ceiling_fps: u32,
    now_ms: u64,
    queue_overflow_recent: bool,
) -> QosTickColdPolicy<'a> {
    QosTickColdPolicy {
        fsm_rows,
        probe_cold: DEFAULT_QOS_PROBE_COLD_POLICY,
        probe_cfg: active_network_policy().profile.probe,
        fps_ladder: &QOS_FPS_LADDER,
        prev_reg,
        fraction_lost,
        jitter_ms,
        ceiling_bps,
        ceiling_fps,
        now_ms,
        queue_overflow_recent,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QosTickDelta {
    pub bitrate_bps: u32,
    pub fps: u32,
    pub reason: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QosTickOutput {
    pub next_register: VideoQosRegister,
    pub delta: Option<QosTickDelta>,
}

// Flat compact intermediate wire structs (every single port <= 128 bytes).
#[derive(Debug, Clone, Copy)]
pub struct QosTickSensed {
    clean_window_secs: u64,
    clean_zero_loss_since_ms: u64,
    clean_goodput_ema_bps: u64,
    base_ceiling: u32,
    base_fps_cap: u32,
    early_brake_learned_bps: u32,
    loss_pct: u8,
    opt_flags: u8,
    wire_flags: u8,
}

#[derive(Debug, Clone, Copy)]
pub struct QosTickProbed {
    clean_window_secs: u64,
    clean_zero_loss_since_ms: u64,
    clean_goodput_ema_bps: u64,
    base_ceiling: u32,
    base_fps_cap: u32,
    probed_ceiling_bps: u32,
    probed_ceiling_fps: u32,
    early_brake_learned_bps: u32,
    loss_pct: u8,
    opt_flags: u8,
    wire_flags: u8,
    clean_at_ceiling_streak: u8,
}

#[derive(Debug, Clone, Copy)]
pub struct QosTickBounded {
    clean_window_secs: u64,
    clean_zero_loss_since_ms: u64,
    clean_goodput_ema_bps: u64,
    base_ceiling: u32,
    base_fps_cap: u32,
    probed_ceiling_bps: u32,
    probed_ceiling_fps: u32,
    early_brake_learned_bps: u32,
    floor: u32,
    fps_floor: u32,
    effective_ceiling: u32,
    fsm_jitter_ms: u32,
    relaxed_val: u32,
    loss_pct: u8,
    opt_flags: u8,
    wire_flags: u8,
    clean_at_ceiling_streak: u8,
}

#[derive(Debug, Clone, Copy)]
pub struct QosTickFsmOut {
    next_memory: VideoQosMemory,
    reason: &'static str,
    clean_window_secs: u64,
    clean_goodput_ema_bps: u64,
    last_cut_after_relax_ms: u64,
    zero_loss_after_relax_ms: u64,
    learned_after_relax_bps: u32,
    floor: u32,
    fps_floor: u32,
    effective_ceiling: u32,
    base_fps_cap: u32,
    probed_ceiling_bps: u32,
    probed_ceiling_fps: u32,
    clamped_bps: u32,
    clamped_fps: u32,
    early_brake_learned_bps: u32,
    fsm_op: Option<VideoQosOp>,
    opt_flags: u8,
    wire_flags: u8,
    loss_pct: u8,
    clean_at_ceiling_streak: u8,
}

#[derive(Debug, Clone, Copy)]
pub struct QosTickActionOut {
    next_register: VideoQosRegister,
    reason: &'static str,
    wire_flags: u8,
}

fn chip_qos_sense_signals(
    cold: &QosTickColdPolicy<'_>,
    entry: QosTickEntry,
) -> Result<QosTickSensed, String> {
    let reg = cold.prev_reg;
    let route_policy = resolve_qos_route_preference_policy(reg.path_class, reg.preference);
    let ceiling = arith::max_u32(cold.ceiling_bps, QOS_FLOOR_BPS);
    let fps_cap = arith::clamp_u32(cold.ceiling_fps, cold.fps_ladder[0], 144);
    let loss_pct = ((cold.fraction_lost as u32 * 100) / 255) as u8;
    let is_strictly_clean = logic::and3(
        cmp::eq(loss_pct, 0),
        cmp::lt(cold.jitter_ms, route_policy.ramp_max_jitter_ms),
        logic::not(cold.queue_overflow_recent),
    );
    let next_zero_loss =
        arith::latch_u64(reg.clean_zero_loss_since(), entry.now_ms, is_strictly_clean);
    let cur_bps_u64 = arith::max_u32(reg.current_bitrate_bps, QOS_FLOOR_BPS) as u64;
    let next_ema = mux::mux2(
        is_strictly_clean,
        Some(arith::ema_u64(reg.clean_goodput_ema(), cur_bps_u64, 7, 8)),
        reg.clean_goodput_ema(),
    );
    let mut opt_flags = reg.opt_flags;
    opt_flags = set_bit(opt_flags, REG_HAS_ZERO_LOSS, cmp::is_some(&next_zero_loss));
    opt_flags = set_bit(opt_flags, REG_HAS_EMA, cmp::is_some(&next_ema));
    let clean_window_secs =
        next_zero_loss.map_or(0, |since| entry.now_ms.saturating_sub(since) / 1000);
    let early_brake =
        resolve_wan_early_brake_action(reg.is_lan_direct(), loss_pct, cold.jitter_ms);
    let early_brake_active = logic::and(
        cmp::eq(early_brake, WanEarlyBrakeAction::HoldBrake),
        logic::not(cold.queue_overflow_recent),
    );
    let safe_bps = arith::max_u32(
        next_ema.map_or(reg.current_bitrate_bps, |ema| {
            arith::min_u32(ema as u32, reg.current_bitrate_bps)
        }),
        QOS_FLOOR_BPS,
    );
    let early_brake_learned_bps =
        arith::min_latch_u32(reg.learned_ceiling(), safe_bps, true).unwrap_or(safe_bps);
    let mut wire_flags = 0u8;
    wire_flags = set_bit(wire_flags, WIRE_EARLY_BRAKE, early_brake_active);
    wire_flags = set_bit(wire_flags, WIRE_STRICTLY_CLEAN, is_strictly_clean);
    Ok(QosTickSensed {
        clean_window_secs,
        clean_zero_loss_since_ms: next_zero_loss.unwrap_or(0),
        clean_goodput_ema_bps: next_ema.unwrap_or(0),
        base_ceiling: arith::max_u32(ceiling, reg.probed_ceiling_bps),
        base_fps_cap: arith::max_u32(fps_cap, reg.probed_ceiling_fps),
        early_brake_learned_bps,
        loss_pct,
        opt_flags,
        wire_flags,
    })
}

fn chip_qos_probe_ceiling(
    cold: &QosTickColdPolicy<'_>,
    s: QosTickSensed,
) -> Result<QosTickProbed, String> {
    let reg = cold.prev_reg;
    let early = has_bit(s.wire_flags, WIRE_EARLY_BRAKE);
    let probe = qos_ceiling_probe_chips()
        .run(
            &cold.probe_cold,
            QosProbeHotInput {
                path_class: reg.path_class,
                preference: reg.preference,
                high_res_4k: reg.has_flag(CFG_HIGH_RES_4K),
                is_atlas: reg.has_flag(CFG_IS_ATLAS),
                probe_enabled: reg.has_flag(CFG_PROBE_ENABLED),
                has_learned_ceiling: cmp::is_some(&reg.learned_ceiling()),
                queue_overflow_recent: cold.queue_overflow_recent,
                loss_pct: s.loss_pct,
                clean_streak: reg.clean_at_ceiling_streak,
                jitter_ms: cold.jitter_ms,
                current_bps: reg.current_bitrate_bps,
                current_fps: reg.current_fps,
                base_ceiling_bps: s.base_ceiling,
                base_fps_cap: s.base_fps_cap,
                sampling_full: cmp::eq(reg.sampling_scale_pct, 100),
                clean_window_secs: s.clean_window_secs,
            },
        )
        .map_err(|_| "QOS_CEILING_PROBE_REJECTED".to_string())?;
    let next_probed_bps = probe.probed_ceiling_bps.unwrap_or(reg.probed_ceiling_bps);
    let next_probed_fps = probe.probed_ceiling_fps.unwrap_or(reg.probed_ceiling_fps);
    let base_ceiling = probe.probed_ceiling_bps.unwrap_or(s.base_ceiling);
    let base_fps_cap = probe.probed_ceiling_fps.unwrap_or(s.base_fps_cap);
    Ok(QosTickProbed {
        clean_window_secs: s.clean_window_secs,
        clean_zero_loss_since_ms: s.clean_zero_loss_since_ms,
        clean_goodput_ema_bps: s.clean_goodput_ema_bps,
        base_ceiling,
        base_fps_cap,
        probed_ceiling_bps: mux::mux2(early, reg.probed_ceiling_bps, next_probed_bps),
        probed_ceiling_fps: mux::mux2(early, reg.probed_ceiling_fps, next_probed_fps),
        early_brake_learned_bps: s.early_brake_learned_bps,
        loss_pct: s.loss_pct,
        opt_flags: s.opt_flags,
        wire_flags: s.wire_flags,
        clean_at_ceiling_streak: mux::mux2(early, 0, probe.next_streak),
    })
}

fn chip_qos_bounds_and_relax(
    cold: &QosTickColdPolicy<'_>,
    p: QosTickProbed,
) -> Result<QosTickBounded, String> {
    let reg = cold.prev_reg;
    let route_policy = resolve_qos_route_preference_policy(reg.path_class, reg.preference);
    let probe_policy = resolve_qos_adaptive_ceiling_probe_policy(
        reg.path_class,
        reg.has_flag(CFG_HIGH_RES_4K),
        reg.has_flag(CFG_IS_ATLAS),
    );
    let fps_floor = arith::min_u32(p.base_fps_cap, QOS_CONGESTION_FPS_FLOOR);
    let min_lan_quality = mux::mux2(cmp::ge(p.base_ceiling, 12_000_000), 6_000_000u64, 2_000_000);
    let pct_floor = arith::min_u64(
        arith::max_u64(
            ((p.base_ceiling as u64).saturating_mul(route_policy.min_bitrate_pct_of_ceiling)) / 100,
            min_lan_quality,
        ),
        p.base_ceiling as u64,
    ) as u32;
    let fixed_floor = arith::min_u32(route_policy.min_bitrate_bps, p.base_ceiling);
    let raw_floor = mux::mux2(
        cmp::gt(route_policy.min_bitrate_pct_of_ceiling, 0),
        pct_floor,
        fixed_floor,
    );
    let floor = mux::mux2(
        logic::and(reg.is_lan_direct(), cmp::gt(p.base_fps_cap, 60)),
        arith::max_u32(
            raw_floor,
            arith::min_u32(probe_policy.lan_game_floor_bps, p.base_ceiling),
        ),
        raw_floor,
    );
    let learned_opt = reg.learned_ceiling();
    let has_learned_and_cut = logic::and(
        cmp::is_some(&learned_opt),
        cmp::is_some(&reg.last_severe_cut_at()),
    );
    let relax_ready = logic::and3(
        has_learned_and_cut,
        has_bit(p.wire_flags, WIRE_STRICTLY_CLEAN),
        cmp::ge(p.clean_window_secs, route_policy.learned_ceiling_hold_secs),
    );
    let relaxed_val = arith::scale_ratio_u32(
        learned_opt.unwrap_or(0),
        route_policy.learned_ceiling_relax_num,
        100,
        route_policy.learned_ceiling_relax_add_bps,
        floor,
        u32::MAX,
    );
    let relax_clears = cmp::ge(relaxed_val, p.base_ceiling);
    let effective_ceiling = mux::priority_mux(
        [
            (logic::and(relax_ready, relax_clears), p.base_ceiling),
            (
                logic::and(relax_ready, logic::not(relax_clears)),
                arith::min_u32(p.base_ceiling, relaxed_val),
            ),
            (
                cmp::is_some(&learned_opt),
                arith::min_u32(
                    p.base_ceiling,
                    arith::max_u32(learned_opt.unwrap_or(0), floor),
                ),
            ),
        ],
        p.base_ceiling,
    );
    let below_ceiling = logic::or3(
        cmp::lt(reg.current_bitrate_bps, effective_ceiling),
        cmp::lt(reg.current_fps, p.base_fps_cap),
        cmp::lt(reg.sampling_scale_pct, 100),
    );
    let fsm_jitter_ms = mux::mux2(
        cmp::ge(cold.jitter_ms, route_policy.ramp_max_jitter_ms),
        qos_fsm::RAMP_MAX_JITTER_MS,
        cold.jitter_ms,
    );
    let mut wire_flags = p.wire_flags;
    wire_flags = set_bit(wire_flags, WIRE_BELOW_CEILING, below_ceiling);
    wire_flags = set_bit(wire_flags, WIRE_RELAX_READY, relax_ready);
    wire_flags = set_bit(wire_flags, WIRE_RELAX_CLEARS, relax_clears);
    Ok(QosTickBounded {
        clean_window_secs: p.clean_window_secs,
        clean_zero_loss_since_ms: p.clean_zero_loss_since_ms,
        clean_goodput_ema_bps: p.clean_goodput_ema_bps,
        base_ceiling: p.base_ceiling,
        base_fps_cap: p.base_fps_cap,
        probed_ceiling_bps: p.probed_ceiling_bps,
        probed_ceiling_fps: p.probed_ceiling_fps,
        early_brake_learned_bps: p.early_brake_learned_bps,
        floor,
        fps_floor,
        effective_ceiling,
        fsm_jitter_ms,
        relaxed_val,
        loss_pct: p.loss_pct,
        opt_flags: p.opt_flags,
        wire_flags,
        clean_at_ceiling_streak: p.clean_at_ceiling_streak,
    })
}

fn chip_qos_fsm_step(
    cold: &QosTickColdPolicy<'_>,
    b: QosTickBounded,
) -> Result<QosTickFsmOut, String> {
    let reg = cold.prev_reg;
    let skip_fsm = has_bit(b.wire_flags, WIRE_EARLY_BRAKE);
    let sample = qos_fsm::VideoQosSample {
        loss_pct: b.loss_pct,
        jitter_ms: b.fsm_jitter_ms,
        now_ms: cold.now_ms,
        below_ceiling: has_bit(b.wire_flags, WIRE_BELOW_CEILING),
        queue_overflow_recent: cold.queue_overflow_recent,
    };
    let fsm_result = mux::mux2_lazy(
        skip_fsm,
        (cold.fsm_rows, reg.fsm_memory, sample),
        |(_, mem, _)| {
            Ok(qos_fsm::VideoQosPlan {
                next_memory: mem,
                action: None,
                reason: "wan-early-brake",
            })
        },
        |(rows, mem, s)| qos_fsm::evaluate_sample(rows, mem, s),
    )
    .map_err(str::to_string)?;
    let clamped_bps = arith::min_u32(reg.current_bitrate_bps, b.base_ceiling);
    let clamped_fps = arith::min_u32(reg.current_fps, b.base_fps_cap);
    let relax_ready = has_bit(b.wire_flags, WIRE_RELAX_READY);
    let relax_clears = has_bit(b.wire_flags, WIRE_RELAX_CLEARS);
    let relax_update_present = logic::and(relax_ready, logic::not(relax_clears));
    let learned_after_relax = mux::mux2(
        relax_ready,
        mux::gate_opt(relax_update_present, b.relaxed_val),
        reg.learned_ceiling(),
    );
    let last_cut_after_relax = mux::mux2(
        relax_ready,
        mux::gate_opt(relax_update_present, cold.now_ms),
        reg.last_severe_cut_at(),
    );
    let prev_zero_loss = mux::gate_opt(
        has_bit(b.opt_flags, REG_HAS_ZERO_LOSS),
        b.clean_zero_loss_since_ms,
    );
    let zero_loss_after_relax = mux::mux2(
        relax_ready,
        mux::gate_opt(relax_update_present, cold.now_ms),
        prev_zero_loss,
    );
    let mut opt_flags = b.opt_flags;
    opt_flags = set_bit(opt_flags, REG_HAS_LEARNED, cmp::is_some(&learned_after_relax));
    opt_flags = set_bit(opt_flags, REG_HAS_LAST_CUT, cmp::is_some(&last_cut_after_relax));
    opt_flags = set_bit(opt_flags, REG_HAS_ZERO_LOSS, cmp::is_some(&zero_loss_after_relax));
    Ok(QosTickFsmOut {
        next_memory: fsm_result.next_memory,
        reason: fsm_result.reason,
        clean_window_secs: b.clean_window_secs,
        clean_goodput_ema_bps: b.clean_goodput_ema_bps,
        last_cut_after_relax_ms: last_cut_after_relax.unwrap_or(0),
        zero_loss_after_relax_ms: zero_loss_after_relax.unwrap_or(0),
        learned_after_relax_bps: learned_after_relax.unwrap_or(0),
        floor: b.floor,
        fps_floor: b.fps_floor,
        effective_ceiling: b.effective_ceiling,
        base_fps_cap: b.base_fps_cap,
        probed_ceiling_bps: b.probed_ceiling_bps,
        probed_ceiling_fps: b.probed_ceiling_fps,
        clamped_bps,
        clamped_fps,
        early_brake_learned_bps: b.early_brake_learned_bps,
        fsm_op: fsm_result.action,
        opt_flags,
        wire_flags: b.wire_flags,
        loss_pct: b.loss_pct,
        clean_at_ceiling_streak: b.clean_at_ceiling_streak,
    })
}

fn chip_qos_compute_action(
    cold: &QosTickColdPolicy<'_>,
    f: QosTickFsmOut,
) -> Result<QosTickActionOut, String> {
    let reg = cold.prev_reg;
    let is_lan = reg.is_lan_direct();
    let route_policy = resolve_qos_route_preference_policy(reg.path_class, reg.preference);
    let pref_priority = resolve_qos_preference_priority_policy(reg.preference);
    let cur_bps = f.clamped_bps;
    let cur_fps = f.clamped_fps;
    let cur_scale = reg.sampling_scale_pct;
    let floor = f.floor;
    let fps_floor = f.fps_floor;
    let lock_res = reg.has_flag(CFG_LOCK_FULL_RES);
    let learned_after_relax =
        mux::gate_opt(has_bit(f.opt_flags, REG_HAS_LEARNED), f.learned_after_relax_bps);
    let last_cut_after_relax =
        mux::gate_opt(has_bit(f.opt_flags, REG_HAS_LAST_CUT), f.last_cut_after_relax_ms);
    let zero_loss_after_relax =
        mux::gate_opt(has_bit(f.opt_flags, REG_HAS_ZERO_LOSS), f.zero_loss_after_relax_ms);
    let ema_opt = mux::gate_opt(has_bit(f.opt_flags, REG_HAS_EMA), f.clean_goodput_ema_bps);

    let is_cut = cmp::eq(f.fsm_op, Some(VideoQosOp::CutSevere));
    let is_trim = cmp::eq(f.fsm_op, Some(VideoQosOp::TrimModerate));
    let is_ramp = cmp::eq(f.fsm_op, Some(VideoQosOp::RampUp));

    // ---- CutSevere wires ----
    let cut_stage = resolve_qos_degradation_stage(
        cmp::gt(cur_fps, QOS_QUALITY_CUT_FPS_THRESHOLD),
        cmp::gt(cur_fps, fps_floor),
        cmp::gt(cur_bps, floor),
    );
    let cut_factor = resolve_severe_cut_factor(cmp::gt(cur_fps, 60), f.loss_pct);
    let shedding_wan_plus_fps = logic::and(logic::not(is_lan), cmp::gt(cur_fps, 30));
    let cut_hold_bps = logic::and(shedding_wan_plus_fps, cmp::lt(f.loss_pct, 25));
    let cut_scaled_bps = arith::scale_ratio_u32(
        cur_bps,
        cut_factor.bitrate_num,
        cut_factor.bitrate_den,
        0,
        floor,
        u32::MAX,
    );
    let cut_bps = mux::mux2(cut_hold_bps, cur_bps, cut_scaled_bps);
    let cut_safe_cap = arith::max_u32(
        ema_opt.map_or(cut_bps, |ema| arith::min_u32(ema as u32, cut_bps)),
        floor,
    );
    let cut_learned = arith::min_latch_u32(learned_after_relax, cut_safe_cap, true);
    let cut_fps = mux::priority_mux(
        [
            (
                shedding_wan_plus_fps,
                arith::ladder_step_down(
                    cold.fps_ladder,
                    cur_fps,
                    cut_factor.fps_steps,
                    arith::max_u32(30, fps_floor),
                ),
            ),
            (
                cut_stage.step_fps,
                arith::ladder_step_down(cold.fps_ladder, cur_fps, cut_factor.fps_steps, fps_floor),
            ),
        ],
        arith::max_u32(cur_fps, fps_floor),
    );
    let cut_scale = resolve_target_sampling_scale(
        cur_scale,
        is_lan,
        reg.preference,
        lock_res,
        cut_stage.at_final_stage,
        route_policy.sampling_floor,
    );
    let cut_probed_bps = mux::mux2(
        cmp::gt(f.probed_ceiling_bps, 0),
        arith::min_u32(f.probed_ceiling_bps, cur_bps),
        0,
    );
    let cut_probed_fps = mux::mux2(
        cmp::gt(f.probed_ceiling_fps, 0),
        arith::min_u32(f.probed_ceiling_fps, cur_fps),
        0,
    );

    // ---- TrimModerate wires ----
    let trim_bps_first = pref_priority.congestion_shed_bitrate_before_fps;
    let trim_bps_above = cmp::gt(cur_bps, floor);
    let trim_fps_above = cmp::gt(cur_fps, fps_floor);
    let trim_85_bps = arith::scale_ratio_u32(cur_bps, 85, 100, 0, floor, u32::MAX);
    let trim_94_bps = arith::scale_ratio_u32(cur_bps, 94, 100, 0, floor, u32::MAX);
    let trim_bf_bps = mux::mux2(trim_bps_above, trim_85_bps, floor);
    let trim_bf_fps = mux::priority_mux(
        [
            (trim_bps_above, cur_fps),
            (
                trim_fps_above,
                arith::ladder_step_down(cold.fps_ladder, cur_fps, 1, fps_floor),
            ),
        ],
        arith::max_u32(cur_fps, fps_floor),
    );
    let trim_bf_final = logic::and(logic::not(trim_bps_above), logic::not(trim_fps_above));
    let trim_bf_scale = resolve_target_sampling_scale(
        cur_scale,
        is_lan,
        reg.preference,
        lock_res,
        trim_bf_final,
        route_policy.sampling_floor,
    );
    let trim_keep_pct_bps = mux::mux2(cmp::gt(cur_fps, 60), trim_94_bps, trim_85_bps);
    let trim_ff_bps = mux::priority_mux(
        [
            (shedding_wan_plus_fps, cur_bps),
            (
                cmp::eq(cut_stage.bitrate_op, QosDegradeBitrateOp::CutAllToFloor),
                trim_keep_pct_bps,
            ),
            (logic::not(is_lan), trim_85_bps),
        ],
        cur_bps,
    );
    let trim_ff_fps = mux::priority_mux(
        [
            (
                shedding_wan_plus_fps,
                arith::ladder_step_down(
                    cold.fps_ladder,
                    cur_fps,
                    1,
                    arith::max_u32(30, fps_floor),
                ),
            ),
            (
                cut_stage.step_fps,
                arith::ladder_step_down(cold.fps_ladder, cur_fps, 1, fps_floor),
            ),
        ],
        arith::max_u32(cur_fps, fps_floor),
    );
    let trim_ff_scale = resolve_target_sampling_scale(
        cur_scale,
        is_lan,
        reg.preference,
        lock_res,
        cut_stage.at_final_stage,
        route_policy.sampling_floor,
    );
    let trim_bps = mux::mux2(trim_bps_first, trim_bf_bps, trim_ff_bps);
    let trim_fps = mux::mux2(trim_bps_first, trim_bf_fps, trim_ff_fps);
    let trim_scale = mux::mux2(trim_bps_first, trim_bf_scale, trim_ff_scale);
    let trim_learned = arith::min_latch_u32(
        learned_after_relax,
        arith::max_u32(trim_bps, floor),
        logic::not(is_lan),
    );

    // ---- RampUp wires ----
    let inc_post_cut = reg.post_cut_clean_streak.saturating_add(1);
    let has_cut = cmp::is_some(&last_cut_after_relax);
    let discovery_phase = logic::and(
        logic::not(has_cut),
        logic::not(cmp::is_some(&learned_after_relax)),
    );
    let phase_override = resolve_qos_ramp_phase_override(reg.path_class, discovery_phase);
    let eff_ramp_interval_secs =
        phase_override.map_or(route_policy.ramp_interval_secs, |p| p.ramp_interval_secs);
    let eff_ramp_clean_interval =
        phase_override.map_or(route_policy.ramp_clean_interval, |p| p.ramp_clean_interval);
    let eff_ramp_num = phase_override.map_or(route_policy.ramp_num, |p| p.ramp_num);
    let eff_ramp_add_bps = phase_override.map_or(route_policy.ramp_add_bps, |p| p.ramp_add_bps);
    let required_clean = mux::mux2(
        has_cut,
        route_policy.post_cut_clean_required,
        eff_ramp_clean_interval,
    );
    let streak_gate_ok = cmp::ge(inc_post_cut, required_clean);
    let required_clean_secs = mux::mux2(
        has_cut,
        route_policy.post_cut_clean_secs,
        eff_ramp_interval_secs,
    );
    let wan_window_ok = cmp::ge(f.clean_window_secs, required_clean_secs);
    let wan_interval_ok = reg.last_ramp_at().is_none_or(|t| {
        cmp::elapsed_ge(
            cold.now_ms,
            t,
            eff_ramp_interval_secs.saturating_mul(1000),
        )
    });
    let ramp_allowed = logic::and(
        streak_gate_ok,
        logic::or(is_lan, logic::and(wan_window_ok, wan_interval_ok)),
    );
    let recover_stage =
        resolve_qos_recovery_stage(is_lan, cmp::lt(cur_scale, 100), cmp::le(cur_bps, floor));
    let ramped_bps = arith::scale_ratio_u32(
        cur_bps,
        eff_ramp_num,
        100,
        eff_ramp_add_bps,
        0,
        f.effective_ceiling,
    );
    let step_fps_blocked = logic::and(logic::not(is_lan), cmp::gt(ramped_bps, cur_bps));
    let ramp_fps_candidate = mux::mux2(
        logic::and(
            cmp::eq(recover_stage.op, QosRecoverOp::StepUpFpsAndRampBitrate),
            logic::not(step_fps_blocked),
        ),
        step_up_fps_on_ladder(cold.fps_ladder, cur_fps, f.base_fps_cap),
        cur_fps,
    );
    let ramp_scale_candidate = mux::priority_mux(
        [
            (
                cmp::eq(recover_stage.op, QosRecoverOp::RampBitrateOnly),
                cur_scale,
            ),
            (
                cmp::eq(
                    recover_stage.op,
                    QosRecoverOp::StepUpSamplingAndRampBitrate,
                ),
                resolve_sampling_gradient_step(
                    cur_scale,
                    SamplingGradientDirection::StepUp,
                    QOS_SAMPLING_LADDER[0],
                ),
            ),
        ],
        100,
    );
    let ramp_bps = mux::mux2(ramp_allowed, ramped_bps, cur_bps);
    let ramp_fps = mux::mux2(ramp_allowed, ramp_fps_candidate, cur_fps);
    let ramp_scale = mux::mux2(ramp_allowed, ramp_scale_candidate, cur_scale);
    let ramp_changed = logic::or3(
        cmp::ne(ramp_bps, cur_bps),
        cmp::ne(ramp_fps, cur_fps),
        cmp::ne(ramp_scale, cur_scale),
    );
    let ramp_post_cut_streak = mux::mux2(
        logic::and(ramp_allowed, logic::not(is_lan)),
        0,
        inc_post_cut,
    );
    let next_last_ramp = mux::mux2(
        logic::and(is_ramp, ramp_changed),
        Some(cold.now_ms),
        reg.last_ramp_at(),
    );

    // ---- Top-level action multiplexer (EarlyBrake > CutSevere > TrimModerate > RampUp > Hold) ----
    let early = has_bit(f.wire_flags, WIRE_EARLY_BRAKE);
    let normal_bps = mux::priority_mux(
        [(is_cut, cut_bps), (is_trim, trim_bps), (is_ramp, ramp_bps)],
        cur_bps,
    );
    let normal_fps = mux::priority_mux(
        [(is_cut, cut_fps), (is_trim, trim_fps), (is_ramp, ramp_fps)],
        cur_fps,
    );
    let normal_scale = mux::priority_mux(
        [
            (is_cut, cut_scale),
            (is_trim, trim_scale),
            (is_ramp, ramp_scale),
        ],
        cur_scale,
    );
    let final_bps = mux::mux2(early, reg.current_bitrate_bps, normal_bps);
    let final_fps = mux::mux2(early, reg.current_fps, normal_fps);
    let final_scale = mux::mux2(early, cur_scale, normal_scale);
    let final_learned = mux::priority_mux(
        [
            (early, Some(f.early_brake_learned_bps)),
            (is_cut, cut_learned),
            (is_trim, trim_learned),
        ],
        learned_after_relax,
    );
    let final_last_cut = mux::priority_mux(
        [(early, Some(cold.now_ms)), (is_cut, Some(cold.now_ms))],
        last_cut_after_relax,
    );
    let final_zero_loss = mux::priority_mux(
        [(early, None), (is_cut, None), (is_trim, None)],
        zero_loss_after_relax,
    );
    let final_post_cut_streak = mux::priority_mux(
        [
            (early, 0),
            (is_cut, 0),
            (is_trim, 0),
            (is_ramp, ramp_post_cut_streak),
        ],
        reg.post_cut_clean_streak,
    );
    let final_clean_at_ceiling = mux::mux2(
        logic::or(early, is_cut),
        0,
        f.clean_at_ceiling_streak,
    );
    let final_probed_bps = mux::mux2(
        early,
        reg.probed_ceiling_bps,
        mux::mux2(is_cut, cut_probed_bps, f.probed_ceiling_bps),
    );
    let final_probed_fps = mux::mux2(
        early,
        reg.probed_ceiling_fps,
        mux::mux2(is_cut, cut_probed_fps, f.probed_ceiling_fps),
    );
    let final_last_ramp = mux::mux2(early, reg.last_ramp_at(), next_last_ramp);

    let mut opt_flags = f.opt_flags;
    opt_flags = set_bit(opt_flags, REG_HAS_LEARNED, cmp::is_some(&final_learned));
    opt_flags = set_bit(opt_flags, REG_HAS_LAST_CUT, cmp::is_some(&final_last_cut));
    opt_flags = set_bit(opt_flags, REG_HAS_ZERO_LOSS, cmp::is_some(&final_zero_loss));
    opt_flags = set_bit(opt_flags, REG_HAS_LAST_RAMP, cmp::is_some(&final_last_ramp));

    let next_register = VideoQosRegister {
        last_severe_cut_at_ms: final_last_cut.unwrap_or(0),
        clean_zero_loss_since_ms: final_zero_loss.unwrap_or(0),
        last_ramp_at_ms: final_last_ramp.unwrap_or(0),
        clean_goodput_ema_bps: f.clean_goodput_ema_bps,
        fsm_memory: f.next_memory,
        current_bitrate_bps: final_bps,
        current_fps: final_fps,
        sampling_scale_pct: final_scale,
        probed_ceiling_bps: final_probed_bps,
        probed_ceiling_fps: final_probed_fps,
        learned_ceiling_bps: final_learned.unwrap_or(0),
        post_cut_clean_streak: final_post_cut_streak,
        clean_at_ceiling_streak: final_clean_at_ceiling,
        path_class: reg.path_class,
        preference: reg.preference,
        config_flags: reg.config_flags,
        opt_flags,
    };
    let rate_changed = logic::or3(
        cmp::ne(final_bps, cur_bps),
        cmp::ne(final_fps, cur_fps),
        cmp::ne(final_scale, cur_scale),
    );
    let emit_delta = logic::and4(
        logic::not(early),
        cmp::is_some(&f.fsm_op),
        logic::or(logic::not(is_ramp), ramp_allowed),
        rate_changed,
    );
    Ok(QosTickActionOut {
        next_register,
        reason: f.reason,
        wire_flags: set_bit(f.wire_flags, WIRE_EMIT_DELTA, emit_delta),
    })
}

fn chip_qos_commit_register(
    _cold: &QosTickColdPolicy<'_>,
    action: QosTickActionOut,
) -> Result<QosTickOutput, String> {
    let reg = action.next_register;
    let delta = mux::gate_opt(
        has_bit(action.wire_flags, WIRE_EMIT_DELTA),
        QosTickDelta {
            bitrate_bps: reg.current_bitrate_bps,
            fps: reg.current_fps,
            reason: action.reason,
        },
    );
    Ok(QosTickOutput {
        next_register: reg,
        delta,
    })
}

zterm_chips_typed!(
    pub qos_tick_chips<'a>,
    CompositeChip<QosTickColdPolicy<'a>, QosTickEntry, QosTickOutput>,
    pre {
const { assert!(std::mem::size_of::<QosTickEntry>() <= 128) };
    const { assert!(std::mem::size_of::<VideoQosRegister>() <= 128) };
    const { assert!(std::mem::size_of::<QosTickSensed>() <= 128) };
    const { assert!(std::mem::size_of::<QosTickProbed>() <= 128) };
    const { assert!(std::mem::size_of::<QosTickBounded>() <= 128) };
    const { assert!(std::mem::size_of::<QosTickFsmOut>() <= 128) };
    const { assert!(std::mem::size_of::<QosTickActionOut>() <= 128) };
    const { assert!(std::mem::size_of::<QosTickOutput>() <= 128) };
    },
    StaticChain::bind_chips(
        "net.qos.tick",
        "qos_tick_entry",
        "qos_tick_output",
        [
            Chip::new(
                "qos_sense_signals",
                "qos_tick_entry",
                "qos_sensed",
                Effect::Pure,
                chip_qos_sense_signals,
            ),
            Chip::new(
                "qos_probe_ceiling",
                "qos_sensed",
                "qos_probed",
                Effect::Pure,
                chip_qos_probe_ceiling,
            ),
            Chip::new(
                "qos_bounds_and_relax",
                "qos_probed",
                "qos_bounded",
                Effect::Pure,
                chip_qos_bounds_and_relax,
            ),
            Chip::new(
                "qos_fsm_step",
                "qos_bounded",
                "qos_fsm_out",
                Effect::Pure,
                chip_qos_fsm_step,
            ),
            Chip::new(
                "qos_compute_action",
                "qos_fsm_out",
                "qos_action_out",
                Effect::Pure,
                chip_qos_compute_action,
            ),
            Chip::new(
                "qos_commit_register",
                "qos_action_out",
                "qos_tick_output",
                Effect::Pure,
                chip_qos_commit_register,
            ),
        ],
    )
);

pub fn tick_video_qos(
    fsm_rows: &[VideoQosTransitionSpecRow],
    prev_reg: VideoQosRegister,
    fraction_lost: u8,
    jitter_ms: u32,
    ceiling_bps: u32,
    ceiling_fps: u32,
    now_ms: u64,
    queue_overflow_recent: bool,
) -> Result<QosTickOutput, String> {
    let cold = default_qos_tick_cold(
        fsm_rows,
        prev_reg,
        fraction_lost,
        jitter_ms,
        ceiling_bps,
        ceiling_fps,
        now_ms,
        queue_overflow_recent,
    );
    qos_tick_chips().run(&cold, QosTickEntry { now_ms })
}

pub fn inspect_qos_chips() -> [Inspection; 4] {
    [
        initial_encode_cap_chips().inspect(),
        qos_ceiling_probe_chips().inspect(),
        pli_recovery_chips().inspect(),
        qos_tick_chips().inspect(),
    ]
}

pub fn is_lan_direct_flags(effective_relay: bool, lan_direct: bool) -> bool {
    cmp::eq(
        classify_network_path(effective_relay, lan_direct),
        NetworkPathClass::LanDirect,
    )
}

#[allow(dead_code)]
fn _assert_qos_state_copy() {
    fn assert_copy<T: Copy>() {}
    assert_copy::<VideoQosRegister>();
    assert_copy::<VideoQosState>();
    assert_copy::<QosTickOutput>();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::qos_tables::{QosAdaptiveCeilingProbePolicy, QosProbeAxisRule, QosProbeStreakOp};
    use crate::scenario::NetworkPathRule;

    const fn l0_ports_fit() -> bool {
        std::mem::size_of::<crate::ScenarioTransitionInput>() <= 64
            && std::mem::size_of::<PathClassified<crate::ScenarioTransitionInput>>() <= 64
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
        assert_eq!(
            initial_encode_cap_chips()
                .run(&DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY, hot)
                .unwrap(),
            None
        );
        static WAN_ONLY_PATH_RULES: &[NetworkPathRule] = &[
            NetworkPathRule {
                effective_relay: Some(true),
                lan_direct: None,
                class: NetworkPathClass::Relay,
            },
            NetworkPathRule {
                effective_relay: Some(false),
                lan_direct: None,
                class: NetworkPathClass::WanDirect,
            },
        ];
        let cold = InitialEncodeCapColdPolicy {
            path: NetworkPathColdPolicy {
                rules: WAN_ONLY_PATH_RULES,
            },
            ..DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY
        };
        assert_eq!(
            initial_encode_cap_chips().run(&cold, hot).unwrap(),
            Some((2_500_000, 30, 100))
        );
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
        assert_eq!(
            resolve_initial_encode_cap(true, false, false, false, VideoQualityPreference::Quality),
            Some((1_500_000, 24, 100))
        );
        static RELAY_QUALITY_OVERRIDE: &[WanInitialEncodeCapRule] = &[WanInitialEncodeCapRule {
            path_class: NetworkPathClass::Relay,
            high_res_4k: None,
            high_fps: None,
            preference: None,
            cap: Some((900_000, 15, 50)),
        }];
        let cold = InitialEncodeCapColdPolicy {
            rules: RELAY_QUALITY_OVERRIDE,
            ..DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY
        };
        assert_eq!(
            initial_encode_cap_chips().run(&cold, hot).unwrap(),
            Some((900_000, 15, 50))
        );
    }

    fn probe_hot(
        preference: VideoQualityPreference,
        base_ceiling_bps: u32,
        base_fps_cap: u32,
        clean_streak: u8,
    ) -> QosProbeHotInput {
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
        let first = chips
            .run(cold, probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 0))
            .unwrap();
        assert_eq!(
            first,
            QosProbeOutcome {
                next_streak: 1,
                probed_ceiling_bps: None,
                probed_ceiling_fps: None
            }
        );
        let smooth = chips
            .run(cold, probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 1))
            .unwrap();
        assert_eq!(
            smooth,
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: None,
                probed_ceiling_fps: Some(45)
            }
        );
        let quality = chips
            .run(cold, probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1))
            .unwrap();
        assert_eq!(
            quality,
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: Some(7_000_000),
                probed_ceiling_fps: None
            }
        );
        let mut lossy = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1);
        lossy.loss_pct = 3;
        assert_eq!(
            chips.run(cold, lossy).unwrap(),
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: None,
                probed_ceiling_fps: None
            }
        );
    }

    #[test]
    fn ceiling_probe_axis_row_override_flips_mode_priority() {
        let hot = probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 1);
        static SMOOTH_PROBES_BOTH: &[QosProbeAxisRule] = &[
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
            QosProbeAxisRule {
                probe_window: Some(true),
                fps_first: None,
                bps_headroom: None,
                fps_headroom: None,
                fps_gate_met: None,
                bps_gate_met: None,
                probe_bps: true,
                probe_fps: true,
            },
        ];
        let cold = QosProbeColdPolicy {
            axis_rules: SMOOTH_PROBES_BOTH,
            ..DEFAULT_QOS_PROBE_COLD_POLICY
        };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap(),
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: Some(7_000_000),
                probed_ceiling_fps: Some(45)
            }
        );
    }

    #[test]
    fn ceiling_probe_streak_row_override_changes_probe_cadence() {
        let hot = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 0);
        static PROBE_EVERY_TICK: &[QosProbeStreakRule] = &[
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
                streak_reached: None,
                streak_action: QosProbeStreakOp::ResetAfterProbe,
                probe_window: true,
            },
        ];
        let cold = QosProbeColdPolicy {
            streak_rules: PROBE_EVERY_TICK,
            ..DEFAULT_QOS_PROBE_COLD_POLICY
        };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap().probed_ceiling_bps,
            Some(7_000_000)
        );
        assert_eq!(
            qos_ceiling_probe_chips()
                .run(&DEFAULT_QOS_PROBE_COLD_POLICY, hot)
                .unwrap()
                .probed_ceiling_bps,
            None
        );
    }

    #[test]
    fn ceiling_probe_policy_row_override_changes_probe_ceiling() {
        let hot = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1);
        static TIGHT_LAN_PROBE: &[QosAdaptiveCeilingProbeRule] = &[QosAdaptiveCeilingProbeRule {
            path_class: NetworkPathClass::LanDirect,
            is_atlas: None,
            high_res_4k: None,
            policy: QosAdaptiveCeilingProbePolicy {
                max_probe_bps: 5_000_000,
                max_probe_fps: 60,
                max_probe_jitter_ms: 200,
                clean_ticks_required: 2,
                step_num: 135,
                step_add_bps: 4_000_000,
                lan_game_floor_bps: 12_000_000,
            },
        }];
        let cold = QosProbeColdPolicy {
            probe_rules: TIGHT_LAN_PROBE,
            ..DEFAULT_QOS_PROBE_COLD_POLICY
        };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap().probed_ceiling_bps,
            Some(5_000_000)
        );
    }

    #[test]
    fn qos_chips_inspect_with_expected_ids() {
        let ids: Vec<String> = inspect_qos_chips().iter().map(|i| i.graph.id.clone()).collect();
        assert_eq!(
            ids,
            vec![
                "net.qos.initial_encode_cap",
                "net.qos.ceiling_probe",
                "net.qos.pli_recovery",
                "net.qos.tick",
            ]
        );
    }
}
