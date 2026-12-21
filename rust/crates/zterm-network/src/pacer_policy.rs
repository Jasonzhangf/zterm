// @chip:circuit-pure
//! Table-driven RTP pacer policy circuit (`net.pacer.policy`) and sleep quantum math.
//! Reads configurable floors/bursts/multipliers/caps/sleep from `active_network_policy().profile.pacer`.

use crate::config::{active_network_policy, PacerPolicyConfig};
use crate::scenario::{
    chip_classify_network_path, NetworkPathClass, NetworkPathColdPolicy, NetworkPathFlags,
    NetworkPathPolicySource, PathClassified, DEFAULT_NETWORK_PATH_COLD_POLICY,
};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::operators::{cmp, logic, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PacerPolicy {
    pub bypass: bool,
    pub burst_bytes: f64,
    pub multiplier: f64,
    pub floor_bps: u64,
    pub cap_bps: u64,
    pub max_sleep_ms: u64,
    pub min_sleep_ms: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct PacerPolicyRule {
    pub path_class: NetworkPathClass,
    pub bypass: bool,
}

// @table:decisions object=NetworkPacerPolicy module=zterm_network
pub const PACER_POLICY_RULES: &[PacerPolicyRule] = &[
    PacerPolicyRule {
        path_class: NetworkPathClass::Relay,
        bypass: false,
    },
    PacerPolicyRule {
        path_class: NetworkPathClass::WanDirect,
        bypass: false,
    },
    PacerPolicyRule {
        path_class: NetworkPathClass::LanDirect,
        bypass: true,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct PacerColdPolicy {
    pub path: NetworkPathColdPolicy,
    pub rules: &'static [PacerPolicyRule],
    pub config: PacerPolicyConfig,
}

impl NetworkPathPolicySource for PacerColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        &self.path
    }
}

pub fn default_pacer_cold_policy() -> PacerColdPolicy {
    PacerColdPolicy {
        path: DEFAULT_NETWORK_PATH_COLD_POLICY,
        rules: PACER_POLICY_RULES,
        config: active_network_policy().profile.pacer,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PacerHotInput {
    pub encoder_bitrate_bps: u32,
    pub effective_relay: bool,
    pub lan_direct: bool,
}

impl NetworkPathFlags for PacerHotInput {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SelectedPacerPolicy {
    pub policy: PacerPolicy,
    pub encoder_bitrate_bps: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PacerPlan {
    pub policy: PacerPolicy,
    pub pacer_bps: u64,
}

fn chip_select_pacer_policy(
    cold: &PacerColdPolicy,
    classified: PathClassified<PacerHotInput>,
) -> Result<SelectedPacerPolicy, String> {
    let row = table_engine::find_rule(cold.rules, |r| r.path_class == classified.class)
        .map_err(str::to_string)?
        .ok_or_else(|| "PACER_POLICY_NO_MATCH".to_string())?;
    let c = cold.config;
    let is_relay = cmp::eq(row.path_class, NetworkPathClass::Relay);
    let is_wan = cmp::eq(row.path_class, NetworkPathClass::WanDirect);
    let policy = mux::priority_mux(
        [
            (
                is_relay,
                PacerPolicy {
                    bypass: row.bypass,
                    burst_bytes: c.relay_burst_bytes as f64,
                    multiplier: c.relay_multiplier_pct as f64 / 100.0,
                    floor_bps: c.relay_floor_bps,
                    cap_bps: c.relay_cap_bps,
                    max_sleep_ms: c.relay_max_sleep_ms,
                    min_sleep_ms: c.min_sleep_ms,
                },
            ),
            (
                is_wan,
                PacerPolicy {
                    bypass: row.bypass,
                    burst_bytes: c.wan_direct_burst_bytes as f64,
                    multiplier: c.wan_direct_multiplier_pct as f64 / 100.0,
                    floor_bps: c.wan_direct_floor_bps,
                    cap_bps: c.wan_direct_cap_bps,
                    max_sleep_ms: c.wan_direct_max_sleep_ms,
                    min_sleep_ms: c.min_sleep_ms,
                },
            ),
        ],
        PacerPolicy {
            bypass: row.bypass,
            burst_bytes: c.lan_direct_burst_bytes as f64,
            multiplier: c.lan_direct_multiplier_pct as f64 / 100.0,
            floor_bps: c.lan_direct_floor_bps,
            cap_bps: c.lan_direct_cap_bps,
            max_sleep_ms: c.lan_direct_max_sleep_ms,
            min_sleep_ms: c.min_sleep_ms,
        },
    );
    Ok(SelectedPacerPolicy {
        policy,
        encoder_bitrate_bps: classified.hot.encoder_bitrate_bps,
    })
}

fn chip_compute_pacer_bps(
    _cold: &PacerColdPolicy,
    selected: SelectedPacerPolicy,
) -> Result<PacerPlan, String> {
    let policy = selected.policy;
    let pacer_bps = (((selected.encoder_bitrate_bps as f64) * policy.multiplier).round() as u64)
        .max(policy.floor_bps)
        .min(policy.cap_bps);
    Ok(PacerPlan { policy, pacer_bps })
}

#[compile_chips(typed)]
pub fn network_pacer_chips() -> impl CompositeChip<PacerColdPolicy, PacerHotInput, PacerPlan> {
    const { assert!(std::mem::size_of::<PacerHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<PathClassified<PacerHotInput>>() <= 128) };
    const { assert!(std::mem::size_of::<SelectedPacerPolicy>() <= 128) };
    const { assert!(std::mem::size_of::<PacerPlan>() <= 128) };
    StaticChain::bind_chips(
        "net.pacer.policy",
        "pacer_request",
        "pacer_plan",
        [
            Chip::new(
                "classify_network_path",
                "pacer_request",
                "pacer_path",
                Effect::Pure,
                chip_classify_network_path,
            ),
            Chip::new(
                "select_pacer_policy",
                "pacer_path",
                "pacer_policy",
                Effect::Pure,
                chip_select_pacer_policy,
            ),
            Chip::new(
                "compute_pacer_bps",
                "pacer_policy",
                "pacer_plan",
                Effect::Pure,
                chip_compute_pacer_bps,
            ),
        ],
    )
}

pub fn inspect_pacer_chips() -> Inspection {
    network_pacer_chips().inspect()
}

pub fn resolve_pacer_plan(
    encoder_bitrate_bps: u32,
    effective_relay: bool,
    lan_direct: bool,
) -> PacerPlan {
    let cold = default_pacer_cold_policy();
    network_pacer_chips()
        .run(
            &cold,
            PacerHotInput {
                encoder_bitrate_bps,
                effective_relay,
                lan_direct,
            },
        )
        .expect("complete PACER_POLICY_RULES")
}

pub fn resolve_pacer_policy(effective_relay: bool, lan_direct: bool) -> PacerPolicy {
    resolve_pacer_plan(0, effective_relay, lan_direct).policy
}

pub fn compute_stream_pacer_bps(
    encoder_bitrate_bps: u32,
    effective_relay: bool,
    lan_direct: bool,
) -> u64 {
    resolve_pacer_plan(encoder_bitrate_bps, effective_relay, lan_direct).pacer_bps
}

pub fn compute_pacer_sleep(
    tokens_bytes: f64,
    rate_bytes_per_sec: f64,
    max_sleep_ms: u64,
    min_sleep_ms: u64,
) -> Duration {
    let no_deficit = logic::or(cmp::ge(tokens_bytes, 0.0), cmp::le(rate_bytes_per_sec, 0.0));
    let safe_rate = rate_bytes_per_sec.max(f64::EPSILON);
    let raw_secs = (-tokens_bytes).max(0.0) / safe_rate;
    let deficit_dur = Duration::from_secs_f64(mux::mux2(no_deficit, 0.0, raw_secs));
    let below_quantum = cmp::lt(deficit_dur, Duration::from_millis(min_sleep_ms));
    mux::mux2(
        logic::or(no_deficit, below_quantum),
        Duration::ZERO,
        deficit_dur.min(Duration::from_millis(max_sleep_ms)),
    )
}
