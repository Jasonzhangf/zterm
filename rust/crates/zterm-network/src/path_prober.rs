// @chip:circuit-pure
//! Pure multi-path background prober policy (`net.prober.*`), migrated from
//! `packages/shared/src/connection/traversal/multi-path-prober.ts`.
//!
//! Zero IO: cadence timers, socket probes and Promise scheduling stay in the
//! TypeScript shell; probe backoff, quality scoring, fallback-upgrade hysteresis
//! and post-switch rollback all evaluate through `pipeline_runtime::operators`
//! chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::operators::{arith, cmp, fold, logic, mux, timer};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

pub use crate::client_route::PostSwitchGuardState;

const BASE_FAILURE_COOLDOWN_MS: u64 = 10_000;
const MAX_FAILURE_COOLDOWN_MS: u64 = 120_000;
const ROLLBACK_PENALTY_COOLDOWN_MS: u64 = 60_000;
const MAX_HISTORY_SAMPLES: usize = 20;
const SWITCH_MIN_CONSECUTIVE_SUCCESSES: u32 = 3;
const SWITCH_SCORE_HYSTERESIS: f64 = 8.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MachinePathKind {
    Lan,
    WebrtcP2p,
    Ipv4,
    Ipv6,
    Tailscale,
    Relay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum MultiPathSwitchPolicy {
    LatencyFirst,
    StabilityFirst,
    #[default]
    DirectPreferred,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachinePathCandidate {
    pub id: String,
    pub kind: MachinePathKind,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathHistorySample {
    pub at_ms: u64,
    pub ok: bool,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub bandwidth_bps: Option<f64>,
    #[serde(default)]
    pub loss_pct: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MachinePathStatus {
    Unknown,
    Healthy,
    Cooldown,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachinePathHealth {
    pub candidate: MachinePathCandidate,
    pub status: MachinePathStatus,
    #[serde(default)]
    pub ewma_rtt_ms: Option<f64>,
    #[serde(default)]
    pub last_rtt_ms: Option<f64>,
    #[serde(default)]
    pub measured_bandwidth_bps: Option<f64>,
    #[serde(default)]
    pub ewma_loss_pct: f64,
    #[serde(default)]
    pub consecutive_successes: u32,
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default)]
    pub cooldown_until_ms: Option<u64>,
    #[serde(default)]
    pub last_checked_at_ms: Option<u64>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub history: Vec<PathHistorySample>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiPathProbeOutcome {
    pub ok: bool,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub bandwidth_bps: Option<f64>,
    #[serde(default)]
    pub loss_pct: Option<f64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivePathTelemetry {
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub bandwidth_bps: Option<f64>,
    #[serde(default)]
    pub loss_pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiPathSelectionResult {
    pub recommended_path_id: Option<String>,
    pub should_switch: bool,
    pub reason: String,
    pub best_score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "verdict", rename_all = "lowercase")]
pub enum PostSwitchVerdict {
    Observing {
        guard: PostSwitchGuardState,
    },
    Confirmed,
    #[serde(rename_all = "camelCase")]
    Rollback {
        rollback_to_path_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostSwitchGuardOptions {
    pub previous_path_id: String,
    pub previous_score: f64,
    pub previous_loss_pct: f64,
    pub new_path_id: String,
    pub now_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PathPreferenceWeightRule {
    pub kind: MachinePathKind,
    pub weight: f64,
}

// @table:decisions object=MachinePathHealth module=zterm_network
pub const PATH_PREFERENCE_WEIGHT_RULES: &[PathPreferenceWeightRule] = &[
    PathPreferenceWeightRule { kind: MachinePathKind::Lan, weight: 22.0 },
    PathPreferenceWeightRule { kind: MachinePathKind::WebrtcP2p, weight: 18.0 },
    PathPreferenceWeightRule { kind: MachinePathKind::Ipv4, weight: 14.0 },
    PathPreferenceWeightRule { kind: MachinePathKind::Ipv6, weight: 13.0 },
    PathPreferenceWeightRule { kind: MachinePathKind::Tailscale, weight: 10.0 },
    PathPreferenceWeightRule { kind: MachinePathKind::Relay, weight: 0.0 },
];

// @table:decisions object=MachinePathHealth module=zterm_network
pub const PROBER_BACKOFF_ROWS: &[timer::RetryBackoffRow<()>] = &[timer::RetryBackoffRow {
    min_attempt: 1,
    max_attempt: None,
    action: (),
    base_delay_ms: BASE_FAILURE_COOLDOWN_MS,
    multiplier_num: 2,
    multiplier_den: 1,
    max_delay_ms: MAX_FAILURE_COOLDOWN_MS,
}];

#[derive(Debug, Clone, Copy)]
pub struct PathProberColdPolicy {
    pub preference_weights: &'static [PathPreferenceWeightRule],
    pub backoff_rows: &'static [timer::RetryBackoffRow<()>],
}

pub const DEFAULT_PATH_PROBER_COLD_POLICY: PathProberColdPolicy = PathProberColdPolicy {
    preference_weights: PATH_PREFERENCE_WEIGHT_RULES,
    backoff_rows: PROBER_BACKOFF_ROWS,
};

fn js_round(value: f64) -> f64 {
    arith::round_decimals_f64(value, 0, arith::RoundMode::HalfTowardPosInf)
}

fn round_to_2(value: f64) -> f64 {
    arith::round_decimals_f64(value, 2, arith::RoundMode::HalfTowardPosInf)
}

fn clamp_f64(value: f64, low: f64, high: f64) -> f64 {
    arith::clamp_f64(value, low, high)
}

pub fn static_preference_weight(kind: MachinePathKind) -> f64 {
    table_engine::find_rule(PATH_PREFERENCE_WEIGHT_RULES, |r| cmp::eq(r.kind, kind))
        .ok()
        .flatten()
        .map_or(0.0, |r| r.weight)
}

pub fn create_initial_path_health(candidate: MachinePathCandidate) -> MachinePathHealth {
    MachinePathHealth {
        candidate,
        status: MachinePathStatus::Unknown,
        ewma_rtt_ms: None,
        last_rtt_ms: None,
        measured_bandwidth_bps: None,
        ewma_loss_pct: 0.0,
        consecutive_successes: 0,
        consecutive_failures: 0,
        cooldown_until_ms: None,
        last_checked_at_ms: None,
        last_error: None,
        history: Vec::new(),
    }
}

pub fn is_path_due_for_probe(health: &MachinePathHealth, now_ms: u64, force: bool) -> bool {
    logic::or(
        force,
        health
            .cooldown_until_ms
            .is_none_or(|until| cmp::ge(now_ms, until)),
    )
}

pub fn should_probe_entry(
    entry: &MachinePathHealth,
    active_path_id: Option<&str>,
    force: bool,
    now_ms: u64,
    interval_ms: u64,
) -> bool {
    let skip_active = logic::and3(
        logic::not(force),
        active_path_id.is_some_and(|active| cmp::eq(entry.candidate.id.as_str(), active)),
        entry.last_checked_at_ms.is_some_and(|checked| {
            cmp::lt(now_ms.saturating_sub(checked), interval_ms)
        }),
    );
    logic::and(
        logic::not(skip_active),
        is_path_due_for_probe(entry, now_ms, force),
    )
}

#[derive(Debug, Clone)]
pub struct ProbeRecordRequest {
    pub prev: MachinePathHealth,
    pub outcome: MultiPathProbeOutcome,
    pub now_ms: u64,
}

impl ProbeRecordRequest {
    pub fn from_telemetry(
        prev: &MachinePathHealth,
        telemetry: &ActivePathTelemetry,
        now_ms: u64,
    ) -> Self {
        Self {
            prev: prev.clone(),
            outcome: MultiPathProbeOutcome {
                ok: true,
                rtt_ms: telemetry.rtt_ms,
                bandwidth_bps: telemetry.bandwidth_bps,
                loss_pct: Some(telemetry.loss_pct.unwrap_or(0.0)),
                error: None,
            },
            now_ms,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ProbeSample {
    pub rtt_ms: Option<f64>,
    pub bandwidth_bps: Option<f64>,
    pub loss_pct: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct ProbeRecordFacts {
    pub prev: MachinePathHealth,
    pub outcome: MultiPathProbeOutcome,
    pub now_ms: u64,
    pub sample: ProbeSample,
    pub history: Vec<PathHistorySample>,
}

fn chip_classify_probe_record(
    _cold: &PathProberColdPolicy,
    request: ProbeRecordRequest,
) -> Result<ProbeRecordFacts, String> {
    let sample = ProbeSample {
        rtt_ms: request
            .outcome
            .rtt_ms
            .filter(|v| logic::and(v.is_finite(), cmp::ge(*v, 0.0)))
            .map(js_round),
        bandwidth_bps: arith::positive_finite(request.outcome.bandwidth_bps).map(js_round),
        loss_pct: request
            .outcome
            .loss_pct
            .filter(|v| logic::and(v.is_finite(), cmp::ge(*v, 0.0)))
            .map(round_to_2),
    };
    let mut history = request.prev.history.clone();
    let keep_from = history.len().saturating_sub(MAX_HISTORY_SAMPLES - 1);
    history.drain(..keep_from);
    history.push(PathHistorySample {
        at_ms: request.now_ms,
        ok: request.outcome.ok,
        rtt_ms: sample.rtt_ms,
        bandwidth_bps: sample.bandwidth_bps,
        loss_pct: sample.loss_pct,
    });
    Ok(ProbeRecordFacts {
        prev: request.prev,
        outcome: request.outcome,
        now_ms: request.now_ms,
        sample,
        history,
    })
}

fn chip_apply_probe_record(
    cold: &PathProberColdPolicy,
    facts: ProbeRecordFacts,
) -> Result<MachinePathHealth, String> {
    let prev = &facts.prev;
    let sample = facts.sample;
    let ok_ewma_rtt = sample.rtt_ms.map_or(prev.ewma_rtt_ms, |s| {
        prev.ewma_rtt_ms
            .map_or(Some(s), |p| Some(js_round(p * 0.7 + s * 0.3)))
    });
    let ok_bandwidth = sample
        .bandwidth_bps
        .map_or(prev.measured_bandwidth_bps, |s| {
            prev.measured_bandwidth_bps
                .map_or(Some(s), |p| Some(js_round(p * 0.65 + s * 0.35)))
        });
    let ok_loss = round_to_2(
        sample
            .loss_pct
            .map_or(prev.ewma_loss_pct * 0.8, |s| {
                prev.ewma_loss_pct * 0.7 + s * 0.3
            }),
    );
    let ok_health = MachinePathHealth {
        candidate: prev.candidate.clone(),
        status: MachinePathStatus::Healthy,
        ewma_rtt_ms: ok_ewma_rtt,
        last_rtt_ms: sample.rtt_ms.or(prev.last_rtt_ms),
        measured_bandwidth_bps: ok_bandwidth,
        ewma_loss_pct: ok_loss,
        consecutive_successes: prev.consecutive_successes.saturating_add(1),
        consecutive_failures: 0,
        cooldown_until_ms: None,
        last_checked_at_ms: Some(facts.now_ms),
        last_error: None,
        history: facts.history.clone(),
    };
    let failures = prev.consecutive_failures.saturating_add(1);
    let backoff_ms = timer::retry_backoff_fold(cold.backoff_rows, failures)
        .map(|out| out.delay_ms)
        .unwrap_or(BASE_FAILURE_COOLDOWN_MS);
    let fail_health = MachinePathHealth {
        candidate: prev.candidate.clone(),
        status: mux::mux2(
            cmp::ge(failures, 3),
            MachinePathStatus::Unreachable,
            MachinePathStatus::Cooldown,
        ),
        ewma_rtt_ms: prev.ewma_rtt_ms,
        last_rtt_ms: sample.rtt_ms.or(prev.last_rtt_ms),
        measured_bandwidth_bps: prev.measured_bandwidth_bps,
        ewma_loss_pct: clamp_f64(round_to_2(prev.ewma_loss_pct * 0.7 + 15.0), 0.0, 100.0),
        consecutive_successes: 0,
        consecutive_failures: failures,
        cooldown_until_ms: Some(facts.now_ms.saturating_add(backoff_ms)),
        last_checked_at_ms: Some(facts.now_ms),
        last_error: Some(
            facts
                .outcome
                .error
                .clone()
                .filter(|e| !e.is_empty())
                .unwrap_or_else(|| "probe failed".to_string()),
        ),
        history: facts.history,
    };
    Ok(mux::mux2_owned(facts.outcome.ok, ok_health, fail_health))
}

#[compile_chips(typed)]
pub fn probe_record_chips(
) -> impl CompositeChip<PathProberColdPolicy, ProbeRecordRequest, MachinePathHealth> {
    StaticChain::bind_chips(
        "net.prober.record_result",
        "probe_record_request",
        "probe_record_next_health",
        [
            Chip::new(
                "classify_probe_record",
                "probe_record_request",
                "probe_record_facts",
                Effect::Pure,
                chip_classify_probe_record,
            ),
            Chip::new(
                "apply_probe_record",
                "probe_record_facts",
                "probe_record_next_health",
                Effect::Pure,
                chip_apply_probe_record,
            ),
        ],
    )
}

pub fn record_multi_path_probe_result(
    prev: &MachinePathHealth,
    outcome: &MultiPathProbeOutcome,
    now_ms: u64,
) -> MachinePathHealth {
    let request = ProbeRecordRequest {
        prev: prev.clone(),
        outcome: outcome.clone(),
        now_ms,
    };
    probe_record_chips()
        .run(&DEFAULT_PATH_PROBER_COLD_POLICY, request)
        .expect("net.prober.record_result is total")
}

pub fn record_active_path_telemetry(
    prev: &MachinePathHealth,
    telemetry: &ActivePathTelemetry,
    now_ms: u64,
) -> MachinePathHealth {
    let request = ProbeRecordRequest::from_telemetry(prev, telemetry, now_ms);
    probe_record_chips()
        .run(&DEFAULT_PATH_PROBER_COLD_POLICY, request)
        .expect("net.prober.record_result is total")
}

#[derive(Debug, Clone)]
pub struct RollbackPenaltyRequest {
    pub prev: MachinePathHealth,
    pub now_ms: u64,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct RollbackPenaltyFacts {
    pub prev: MachinePathHealth,
    pub now_ms: u64,
    pub reason: String,
    pub failures: u32,
}

fn chip_classify_rollback_penalty(
    _cold: &PathProberColdPolicy,
    request: RollbackPenaltyRequest,
) -> Result<RollbackPenaltyFacts, String> {
    let failures = arith::max_u32(2, request.prev.consecutive_failures.saturating_add(1));
    Ok(RollbackPenaltyFacts {
        prev: request.prev,
        now_ms: request.now_ms,
        reason: request.reason,
        failures,
    })
}

fn chip_apply_rollback_penalty(
    _cold: &PathProberColdPolicy,
    facts: RollbackPenaltyFacts,
) -> Result<MachinePathHealth, String> {
    Ok(MachinePathHealth {
        status: MachinePathStatus::Cooldown,
        consecutive_successes: 0,
        consecutive_failures: facts.failures,
        cooldown_until_ms: Some(facts.now_ms.saturating_add(ROLLBACK_PENALTY_COOLDOWN_MS)),
        last_checked_at_ms: Some(facts.now_ms),
        last_error: Some(facts.reason),
        ..facts.prev
    })
}

#[compile_chips(typed)]
pub fn rollback_penalty_chips(
) -> impl CompositeChip<PathProberColdPolicy, RollbackPenaltyRequest, MachinePathHealth> {
    StaticChain::bind_chips(
        "net.prober.rollback_penalty",
        "prober_rollback_request",
        "prober_rollback_health",
        [
            Chip::new(
                "classify_rollback_penalty",
                "prober_rollback_request",
                "prober_rollback_facts",
                Effect::Pure,
                chip_classify_rollback_penalty,
            ),
            Chip::new(
                "apply_rollback_penalty",
                "prober_rollback_facts",
                "prober_rollback_health",
                Effect::Pure,
                chip_apply_rollback_penalty,
            ),
        ],
    )
}

pub fn apply_post_switch_rollback_penalty(
    prev: &MachinePathHealth,
    now_ms: u64,
    reason: &str,
) -> MachinePathHealth {
    let request = RollbackPenaltyRequest {
        prev: prev.clone(),
        now_ms,
        reason: reason.to_string(),
    };
    rollback_penalty_chips()
        .run(&DEFAULT_PATH_PROBER_COLD_POLICY, request)
        .expect("net.prober.rollback_penalty is total")
}

pub fn compute_historical_success_rate(health: &MachinePathHealth) -> f64 {
    let total = health.history.len();
    let ok_count = health.history.iter().filter(|s| s.ok).count() as f64;
    let rate = ok_count / total as f64;
    mux::mux2(
        cmp::eq(total, 0),
        mux::mux2(
            cmp::eq(health.status, MachinePathStatus::Healthy),
            1.0,
            0.0,
        ),
        rate,
    )
}

pub fn compute_path_quality_score(
    health: &MachinePathHealth,
    policy: MultiPathSwitchPolicy,
) -> f64 {
    let pref_base = static_preference_weight(health.candidate.kind);
    let pref_score = mux::mux2(
        cmp::eq(policy, MultiPathSwitchPolicy::DirectPreferred),
        pref_base,
        js_round(pref_base * 0.45),
    );
    let rtt = health.ewma_rtt_ms.or(health.last_rtt_ms).unwrap_or(120.0);
    let rtt_score = clamp_f64(js_round(20.0 - rtt / 12.5), 0.0, 20.0);
    let bw_mbps = health.measured_bandwidth_bps.unwrap_or(6_000_000.0) / 1_000_000.0;
    let bw_score = clamp_f64(js_round((bw_mbps / 25.0) * 35.0), 0.0, 35.0);
    let hist_rate = compute_historical_success_rate(health);
    let hist_weight = mux::mux2(
        cmp::eq(policy, MultiPathSwitchPolicy::StabilityFirst),
        30.0,
        23.0,
    );
    let hist_score = js_round(hist_rate * hist_weight);
    let loss_penalty = js_round(health.ewma_loss_pct * 4.5);
    let score = pref_score + rtt_score + bw_score + hist_score - loss_penalty;
    mux::mux2(
        cmp::ne(health.status, MachinePathStatus::Healthy),
        -100.0,
        score,
    )
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProberSelectRequest {
    pub table: Vec<MachinePathHealth>,
    #[serde(default)]
    pub current_path_id: Option<String>,
    #[serde(default)]
    pub policy: MultiPathSwitchPolicy,
}

#[derive(Debug, Clone)]
pub struct ProberSelectFacts {
    pub table: Vec<MachinePathHealth>,
    pub current_path_id: Option<String>,
    pub policy: MultiPathSwitchPolicy,
    pub best_index: Option<usize>,
    pub best_score: Option<f64>,
}

fn chip_classify_prober_select_facts(
    _cold: &PathProberColdPolicy,
    request: ProberSelectRequest,
) -> Result<ProberSelectFacts, String> {
    let healthy_indices: Vec<usize> = request
        .table
        .iter()
        .enumerate()
        .filter(|(_, h)| cmp::eq(h.status, MachinePathStatus::Healthy))
        .map(|(index, _)| index)
        .collect();
    let best = fold::argmax_by(&healthy_indices, |&index| {
        compute_path_quality_score(&request.table[index], request.policy)
    });
    let best_index = best.map(|(_, &index)| index);
    let best_score = best_index.map(|index| {
        compute_path_quality_score(&request.table[index], request.policy)
    });
    Ok(ProberSelectFacts {
        table: request.table,
        current_path_id: request.current_path_id,
        policy: request.policy,
        best_index,
        best_score,
    })
}

fn decide_prober_selection(facts: &ProberSelectFacts) -> MultiPathSelectionResult {
    let no_healthy = MultiPathSelectionResult {
        recommended_path_id: None,
        should_switch: false,
        reason: "当前没有实测健康的候选链路".to_string(),
        best_score: None,
    };
    facts.best_index.map_or(no_healthy, |best_index| {
        let table = &facts.table;
        let best_health = &table[best_index];
        let best_score = facts.best_score.unwrap_or(0.0);
        let best_id = best_health.candidate.id.as_str();
        let best_label = best_health.candidate.label.as_str();
        let best_rtt_text = best_health
            .ewma_rtt_ms
            .map_or_else(|| "--".to_string(), |v| format!("{v}"));
        let current_id = facts
            .current_path_id
            .as_deref()
            .filter(|id| !id.is_empty());
        let no_current = MultiPathSelectionResult {
            recommended_path_id: Some(best_id.to_string()),
            should_switch: true,
            reason: format!(
                "选中最优健康链路 {best_label} (评分 {best_score} · {best_rtt_text}ms)"
            ),
            best_score: Some(best_score),
        };
        let current_opt = current_id
            .and_then(|id| table.iter().find(|h| cmp::eq(h.candidate.id.as_str(), id)));
        let unavailable = MultiPathSelectionResult {
            recommended_path_id: Some(best_id.to_string()),
            should_switch: current_id.is_none_or(|id| !cmp::eq(best_id, id)),
            reason: format!("当前链路不可用，切换至 {best_label} (评分 {best_score})"),
            best_score: Some(best_score),
        };
        let current_healthy =
            current_opt.filter(|current| cmp::eq(current.status, MachinePathStatus::Healthy));
        let with_current = current_healthy.map_or(unavailable, |current| {
            let current_score = compute_path_quality_score(current, facts.policy);
            let current_label = current.candidate.label.as_str();
            let same_as_best = cmp::eq(current.candidate.id.as_str(), best_id);
            let best_consecutive = best_health.consecutive_successes;
            let direct_upgrade_from_relay = logic::and3(
                cmp::eq(current.candidate.kind, MachinePathKind::Relay),
                cmp::ne(best_health.candidate.kind, MachinePathKind::Relay),
                cmp::ge(best_score, current_score),
            );
            let switch = logic::or(
                direct_upgrade_from_relay,
                cmp::ge(best_score, current_score + SWITCH_SCORE_HYSTERESIS),
            );
            let switch_result = MultiPathSelectionResult {
                recommended_path_id: Some(best_id.to_string()),
                should_switch: true,
                reason: mux::mux2_owned(
                    direct_upgrade_from_relay,
                    format!(
                        "直连/打洞链路 {best_label} (评分 {best_score}) 稳定恢复，从 Relay 回切"
                    ),
                    format!(
                        "链路 {best_label} (评分 {best_score}) 综合质量明显优于当前 {current_label} (评分 {current_score})，建议切换"
                    ),
                ),
                best_score: Some(best_score),
            };
            let hold_result = MultiPathSelectionResult {
                recommended_path_id: Some(current.candidate.id.clone()),
                should_switch: false,
                reason: format!(
                    "当前链路 {current_label} (评分 {current_score}) 仍稳定，无需频繁切换"
                ),
                best_score: Some(current_score),
            };
            let hysteresis_result = MultiPathSelectionResult {
                recommended_path_id: Some(current.candidate.id.clone()),
                should_switch: false,
                reason: format!(
                    "候选链路 {best_label} 连续健康次数不足 ({best_consecutive}/{SWITCH_MIN_CONSECUTIVE_SUCCESSES})，暂保持当前链路"
                ),
                best_score: Some(current_score),
            };
            let same_result = MultiPathSelectionResult {
                recommended_path_id: Some(current.candidate.id.clone()),
                should_switch: false,
                reason: format!("保持当前最优链路 {current_label} (评分 {current_score})"),
                best_score: Some(current_score),
            };
            mux::mux2_owned(
                same_as_best,
                same_result,
                mux::mux2_owned(
                    cmp::lt(best_consecutive, SWITCH_MIN_CONSECUTIVE_SUCCESSES),
                    hysteresis_result,
                    mux::mux2_owned(switch, switch_result, hold_result),
                ),
            )
        });
        mux::mux2_owned(current_id.is_none(), no_current, with_current)
    })
}

fn chip_decide_prober_selection(
    _cold: &PathProberColdPolicy,
    facts: ProberSelectFacts,
) -> Result<MultiPathSelectionResult, String> {
    Ok(decide_prober_selection(&facts))
}

#[compile_chips(typed)]
pub fn prober_select_chips(
) -> impl CompositeChip<PathProberColdPolicy, ProberSelectRequest, MultiPathSelectionResult> {
    StaticChain::bind_chips(
        "net.prober.select_path",
        "prober_select_request",
        "prober_selection_result",
        [
            Chip::new(
                "classify_prober_select_facts",
                "prober_select_request",
                "prober_select_facts",
                Effect::Pure,
                chip_classify_prober_select_facts,
            ),
            Chip::new(
                "decide_prober_selection",
                "prober_select_facts",
                "prober_selection_result",
                Effect::Pure,
                chip_decide_prober_selection,
            ),
        ],
    )
}

pub fn select_best_healthy_path(
    table: &[MachinePathHealth],
    current_path_id: Option<&str>,
    policy: MultiPathSwitchPolicy,
) -> MultiPathSelectionResult {
    let request = ProberSelectRequest {
        table: table.to_vec(),
        current_path_id: current_path_id.map(str::to_string),
        policy,
    };
    prober_select_chips()
        .run(&DEFAULT_PATH_PROBER_COLD_POLICY, request)
        .expect("net.prober.select_path is total")
}

pub fn create_post_switch_guard(options: &PostSwitchGuardOptions) -> PostSwitchGuardState {
    PostSwitchGuardState {
        previous_path_id: options.previous_path_id.clone(),
        previous_score: options.previous_score,
        previous_loss_pct: options.previous_loss_pct,
        new_path_id: options.new_path_id.clone(),
        switched_at_ms: options.now_ms,
        post_clean_samples: 0,
        post_degraded_samples: 0,
    }
}

#[derive(Debug, Clone)]
pub struct PostSwitchEvalRequest {
    pub guard: PostSwitchGuardState,
    pub new_health: MachinePathHealth,
    pub policy: MultiPathSwitchPolicy,
}

#[derive(Debug, Clone)]
pub struct PostSwitchEvalFacts {
    pub guard: PostSwitchGuardState,
    pub new_label: String,
    pub healthy: bool,
    pub new_score: f64,
    pub new_loss_pct: f64,
    pub loss_worse: bool,
    pub score_worse: bool,
}

fn chip_classify_post_switch_health(
    _cold: &PathProberColdPolicy,
    request: PostSwitchEvalRequest,
) -> Result<PostSwitchEvalFacts, String> {
    let new_score = compute_path_quality_score(&request.new_health, request.policy);
    let loss_worse = logic::and(
        cmp::ge(request.new_health.ewma_loss_pct, 5.0),
        cmp::gt(
            request.new_health.ewma_loss_pct,
            request.guard.previous_loss_pct + 2.5,
        ),
    );
    let score_worse = cmp::lt(new_score, request.guard.previous_score - 10.0);
    Ok(PostSwitchEvalFacts {
        healthy: cmp::eq(request.new_health.status, MachinePathStatus::Healthy),
        new_label: request.new_health.candidate.label,
        new_score,
        new_loss_pct: request.new_health.ewma_loss_pct,
        loss_worse,
        score_worse,
        guard: request.guard,
    })
}

fn chip_decide_post_switch_verdict(
    _cold: &PathProberColdPolicy,
    facts: PostSwitchEvalFacts,
) -> Result<PostSwitchVerdict, String> {
    let guard = facts.guard;
    let degraded = guard.post_degraded_samples.saturating_add(1);
    let clean = guard.post_clean_samples.saturating_add(1);
    let degraded_now = logic::or(facts.loss_worse, facts.score_worse);
    let degraded_guard = PostSwitchGuardState {
        post_degraded_samples: degraded,
        post_clean_samples: 0,
        ..guard.clone()
    };
    let clean_guard = PostSwitchGuardState {
        post_clean_samples: clean,
        post_degraded_samples: 0,
        ..guard.clone()
    };
    let rollback_unreachable = PostSwitchVerdict::Rollback {
        rollback_to_path_id: guard.previous_path_id.clone(),
        reason: format!("切换至 {} 后链路不可达，自动回滚至原链路", facts.new_label),
    };
    let rollback_degraded = PostSwitchVerdict::Rollback {
        rollback_to_path_id: guard.previous_path_id.clone(),
        reason: format!(
            "切换至 {} 后质量变差 (评分 {} < 原评分 {}，丢包 {}%)，自动回滚",
            facts.new_label, facts.new_score, guard.previous_score, facts.new_loss_pct
        ),
    };
    let observing_degraded = PostSwitchVerdict::Observing {
        guard: degraded_guard,
    };
    let observing_clean = PostSwitchVerdict::Observing { guard: clean_guard };
    let confirmed = PostSwitchVerdict::Confirmed;
    let healthy_verdict = mux::mux2_owned(
        degraded_now,
        mux::mux2_owned(cmp::ge(degraded, 2), rollback_degraded, observing_degraded),
        mux::mux2_owned(cmp::ge(clean, 3), confirmed, observing_clean),
    );
    Ok(mux::mux2_owned(
        facts.healthy,
        healthy_verdict,
        rollback_unreachable,
    ))
}

#[compile_chips(typed)]
pub fn post_switch_verdict_chips(
) -> impl CompositeChip<PathProberColdPolicy, PostSwitchEvalRequest, PostSwitchVerdict> {
    StaticChain::bind_chips(
        "net.prober.evaluate_post_switch",
        "post_switch_eval_request",
        "post_switch_verdict",
        [
            Chip::new(
                "classify_post_switch_health",
                "post_switch_eval_request",
                "post_switch_facts",
                Effect::Pure,
                chip_classify_post_switch_health,
            ),
            Chip::new(
                "decide_post_switch_verdict",
                "post_switch_facts",
                "post_switch_verdict",
                Effect::Pure,
                chip_decide_post_switch_verdict,
            ),
        ],
    )
}

pub fn evaluate_post_switch_health(
    guard: &PostSwitchGuardState,
    new_health: &MachinePathHealth,
    policy: MultiPathSwitchPolicy,
) -> PostSwitchVerdict {
    let request = PostSwitchEvalRequest {
        guard: guard.clone(),
        new_health: new_health.clone(),
        policy,
    };
    post_switch_verdict_chips()
        .run(&DEFAULT_PATH_PROBER_COLD_POLICY, request)
        .expect("net.prober.evaluate_post_switch is total")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(id: &str, kind: MachinePathKind) -> MachinePathCandidate {
        MachinePathCandidate {
            id: id.to_string(),
            kind,
            label: id.to_string(),
            url: format!("http://{id}"),
        }
    }

    fn failure() -> MultiPathProbeOutcome {
        MultiPathProbeOutcome {
            ok: false,
            rtt_ms: Some(4000.0),
            error: Some("timeout".to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn backs_off_unreachable_paths_with_exponential_cooldown() {
        let lan = create_initial_path_health(candidate("lan", MachinePathKind::Lan));
        assert_eq!(lan.status, MachinePathStatus::Unknown);
        assert_eq!(lan.cooldown_until_ms, None);
        let lan = record_multi_path_probe_result(&lan, &failure(), 1_000);
        assert_eq!(lan.status, MachinePathStatus::Cooldown);
        assert!(!is_path_due_for_probe(&lan, 5_000, false));
        assert!(is_path_due_for_probe(&lan, 11_000, false));
        let lan = record_multi_path_probe_result(&lan, &failure(), 11_000);
        let lan = record_multi_path_probe_result(&lan, &failure(), 31_000);
        assert_eq!(lan.status, MachinePathStatus::Unreachable);
        assert_eq!(lan.cooldown_until_ms, Some(71_000));
    }

    #[test]
    fn prefers_webrtc_and_upgrades_from_relay_after_three_healthy_probes() {
        let relay = record_active_path_telemetry(
            &create_initial_path_health(candidate("relay", MachinePathKind::Relay)),
            &ActivePathTelemetry {
                rtt_ms: Some(90.0),
                bandwidth_bps: Some(5_000_000.0),
                loss_pct: Some(0.5),
            },
            1_000,
        );
        let webrtc = record_multi_path_probe_result(
            &create_initial_path_health(candidate("webrtc", MachinePathKind::WebrtcP2p)),
            &MultiPathProbeOutcome {
                ok: true,
                rtt_ms: Some(22.0),
                bandwidth_bps: Some(22_000_000.0),
                loss_pct: Some(0.0),
                error: None,
            },
            1_000,
        );
        let ts = record_multi_path_probe_result(
            &create_initial_path_health(candidate("ts", MachinePathKind::Tailscale)),
            &MultiPathProbeOutcome {
                ok: true,
                rtt_ms: Some(28.0),
                bandwidth_bps: Some(18_000_000.0),
                loss_pct: Some(0.0),
                error: None,
            },
            1_000,
        );
        let policy = MultiPathSwitchPolicy::DirectPreferred;
        assert!(compute_path_quality_score(&webrtc, policy) > compute_path_quality_score(&ts, policy));
        assert!(compute_path_quality_score(&ts, policy) > compute_path_quality_score(&relay, policy));

        let hold = select_best_healthy_path(&[relay.clone(), webrtc.clone(), ts.clone()], Some("relay"), policy);
        assert!(!hold.should_switch);

        let ok_probe = MultiPathProbeOutcome {
            ok: true,
            rtt_ms: Some(20.0),
            bandwidth_bps: Some(24_000_000.0),
            loss_pct: Some(0.0),
            error: None,
        };
        let webrtc = record_multi_path_probe_result(&webrtc, &ok_probe, 2_000);
        let webrtc = record_multi_path_probe_result(&webrtc, &ok_probe, 3_000);
        let upgrade = select_best_healthy_path(&[relay, webrtc, ts], Some("relay"), policy);
        assert!(upgrade.should_switch);
        assert_eq!(upgrade.recommended_path_id.as_deref(), Some("webrtc"));
    }

    #[test]
    fn rolls_back_and_penalizes_when_new_path_degrades() {
        let ts = record_active_path_telemetry(
            &create_initial_path_health(candidate("ts", MachinePathKind::Tailscale)),
            &ActivePathTelemetry {
                rtt_ms: Some(20.0),
                bandwidth_bps: Some(18_000_000.0),
                loss_pct: Some(0.0),
            },
            1_000,
        );
        let prev_score = compute_path_quality_score(&ts, MultiPathSwitchPolicy::DirectPreferred);
        let guard = create_post_switch_guard(&PostSwitchGuardOptions {
            previous_path_id: "ts".to_string(),
            previous_score: prev_score,
            previous_loss_pct: 0.0,
            new_path_id: "webrtc".to_string(),
            now_ms: 2_000,
        });
        let webrtc = record_active_path_telemetry(
            &create_initial_path_health(candidate("webrtc", MachinePathKind::WebrtcP2p)),
            &ActivePathTelemetry {
                rtt_ms: Some(180.0),
                bandwidth_bps: Some(1_500_000.0),
                loss_pct: Some(12.0),
            },
            3_000,
        );
        let v1 = evaluate_post_switch_health(&guard, &webrtc, MultiPathSwitchPolicy::DirectPreferred);
        let PostSwitchVerdict::Observing { guard } = v1 else {
            panic!("expected observing, got {v1:?}");
        };
        let webrtc = record_active_path_telemetry(
            &webrtc,
            &ActivePathTelemetry {
                rtt_ms: Some(210.0),
                bandwidth_bps: Some(1_200_000.0),
                loss_pct: Some(14.0),
            },
            4_000,
        );
        let v2 = evaluate_post_switch_health(&guard, &webrtc, MultiPathSwitchPolicy::DirectPreferred);
        let PostSwitchVerdict::Rollback { rollback_to_path_id, reason } = v2 else {
            panic!("expected rollback, got {v2:?}");
        };
        assert_eq!(rollback_to_path_id, "ts");
        let penalized = apply_post_switch_rollback_penalty(&webrtc, 4_000, &reason);
        assert_eq!(penalized.status, MachinePathStatus::Cooldown);
        assert!(!is_path_due_for_probe(&penalized, 10_000, false));
    }
}
