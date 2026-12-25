// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure reconnect and keyframe recovery gate circuits (`shared.*`).
//!
//! Migrated from `packages/shared/src/operators/recovery-gate-chips.ts`.
//! Guarded transition specs, retry backoff rows and command rows are cold data;
//! this module performs only deterministic state reduction and table lookup.

use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct RecoveryGateColdPolicy;

pub const DEFAULT_RECOVERY_GATE_COLD_POLICY: RecoveryGateColdPolicy = RecoveryGateColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryMemory {
    pub state: String,
    pub attempt: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEvent {
    #[serde(rename = "type")]
    pub event_type: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryHotInput {
    pub memory: RecoveryMemory,
    pub event: RecoveryEvent,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionSpecRow {
    #[serde(default)]
    pub from: Vec<String>,
    #[serde(default)]
    pub on: Vec<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub reduce: Option<String>,
    #[serde(default)]
    pub refuse: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackoffRow {
    pub min_attempt: i64,
    #[serde(default)]
    pub max_attempt: Option<i64>,
    pub action: String,
    pub base_delay_ms: f64,
    pub multiplier: f64,
    pub max_delay_ms: f64,
}

#[derive(Debug, Clone)]
struct TransitionEvaluation {
    matched: bool,
    memory: RecoveryMemory,
    refused_reason: Option<String>,
}

fn matches_transition(
    spec: &TransitionSpecRow,
    memory: &RecoveryMemory,
    event: &RecoveryEvent,
) -> bool {
    logic::and(
        spec.from
            .iter()
            .any(|state| cmp::eq(state.as_str(), memory.state.as_str())),
        spec.on
            .iter()
            .any(|kind| cmp::eq(kind.as_str(), event.event_type.as_str())),
    )
}

fn reduce_transition(memory: &RecoveryMemory, spec: &TransitionSpecRow) -> TransitionEvaluation {
    let is_refuse = spec.refuse.is_some();
    let next_state = spec.to.clone().unwrap_or(memory.state.clone());
    let next_attempt = spec.reduce.as_deref().map_or(memory.attempt, |op| {
        mux::mux2_lazy(cmp::eq(op, "increment"), (), |_| memory.attempt + 1, |_| 0)
    });
    let reduced = RecoveryMemory {
        state: next_state,
        attempt: next_attempt,
    };
    TransitionEvaluation {
        matched: true,
        memory: mux::mux2_lazy(is_refuse, (), |_| memory.clone(), |_| reduced),
        refused_reason: spec.refuse.clone(),
    }
}

fn evaluate_transition(
    rows: &[TransitionSpecRow],
    memory: &RecoveryMemory,
    event: &RecoveryEvent,
) -> TransitionEvaluation {
    rows.iter()
        .find(|spec| matches_transition(spec, memory, event))
        .map_or_else(
            || TransitionEvaluation {
                matched: false,
                memory: memory.clone(),
                refused_reason: None,
            },
            |spec| reduce_transition(memory, spec),
        )
}

fn fold_backoff(rows: &[BackoffRow], attempt: i64) -> Result<(String, i64), String> {
    let row = rows
        .iter()
        .find(|row| {
            logic::and(
                cmp::ge(attempt, row.min_attempt),
                row.max_attempt.map_or(true, |max| cmp::le(attempt, max)),
            )
        })
        .ok_or_else(|| "TABLE_NO_MATCH".to_string())?;
    let exponent = (attempt - row.min_attempt) as i32;
    let raw = row.base_delay_ms * row.multiplier.powi(exponent);
    let delay_ms = row.max_delay_ms.min(raw).round() as i64;
    Ok((row.action.clone(), delay_ms))
}

// ---------------------------------------------------------------------------
// 1. Reconnect gate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectGateRequest {
    #[serde(default)]
    pub transition_specs: Vec<TransitionSpecRow>,
    #[serde(default)]
    pub backoff: Vec<BackoffRow>,
    pub input: RecoveryHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectGateOutcome {
    pub matched: bool,
    pub refused_reason: Option<String>,
    pub memory: RecoveryMemory,
    pub action: String,
    pub delay_ms: i64,
}

#[derive(Debug, Clone)]
struct ReconnectFacts {
    backoff: Vec<BackoffRow>,
    matched: bool,
    memory: RecoveryMemory,
    refused_reason: Option<String>,
}

fn chip_reconnect_evaluate(
    _: &RecoveryGateColdPolicy,
    request: ReconnectGateRequest,
) -> Result<ReconnectFacts, String> {
    let evaluation = evaluate_transition(
        &request.transition_specs,
        &request.input.memory,
        &request.input.event,
    );
    Ok(ReconnectFacts {
        backoff: request.backoff,
        matched: evaluation.matched,
        memory: evaluation.memory,
        refused_reason: evaluation.refused_reason,
    })
}

fn chip_reconnect_plan(
    _: &RecoveryGateColdPolicy,
    facts: ReconnectFacts,
) -> Result<ReconnectGateOutcome, String> {
    let (action, delay_ms) = fold_backoff(&facts.backoff, facts.memory.attempt)?;
    Ok(ReconnectGateOutcome {
        matched: logic::and(facts.matched, facts.refused_reason.is_none()),
        refused_reason: facts.refused_reason,
        memory: facts.memory,
        action,
        delay_ms,
    })
}

zterm_chips_chain!(
    pub recovery_reconnect_gate_chips, CompositeChip< RecoveryGateColdPolicy, ReconnectGateRequest, ReconnectGateOutcome, >,
    chain "shared.reconnect_gate", "reconnect_gate_request", "reconnect_gate_plan",
    stages [
        ("l0.fsm_guard_transition", "reconnect_gate_request", "reconnect_gate_evaluation", chip_reconnect_evaluate),
        ("l0.retry_backoff_fold", "reconnect_gate_evaluation", "reconnect_gate_plan", chip_reconnect_plan),
    ],
);

// ---------------------------------------------------------------------------
// 2. Keyframe recovery
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyframeCommandRow {
    #[serde(default)]
    pub state: Option<String>,
    pub action: String,
    pub command: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyframeRecoveryRequest {
    #[serde(default)]
    pub transition_specs: Vec<TransitionSpecRow>,
    #[serde(default)]
    pub backoff: Vec<BackoffRow>,
    #[serde(default)]
    pub commands: Vec<KeyframeCommandRow>,
    pub input: RecoveryHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyframeRecoveryOutcome {
    pub memory: RecoveryMemory,
    pub refused_reason: Option<String>,
    pub command: String,
    pub delay_ms: i64,
}

#[derive(Debug, Clone)]
struct KeyframeFacts {
    backoff: Vec<BackoffRow>,
    commands: Vec<KeyframeCommandRow>,
    memory: RecoveryMemory,
    refused_reason: Option<String>,
}

#[derive(Debug, Clone)]
struct KeyframeFolded {
    commands: Vec<KeyframeCommandRow>,
    memory: RecoveryMemory,
    refused_reason: Option<String>,
    action: String,
    delay_ms: i64,
}

fn chip_keyframe_evaluate(
    _: &RecoveryGateColdPolicy,
    request: KeyframeRecoveryRequest,
) -> Result<KeyframeFacts, String> {
    let evaluation = evaluate_transition(
        &request.transition_specs,
        &request.input.memory,
        &request.input.event,
    );
    Ok(KeyframeFacts {
        backoff: request.backoff,
        commands: request.commands,
        memory: evaluation.memory,
        refused_reason: evaluation.refused_reason,
    })
}

fn chip_keyframe_fold(
    _: &RecoveryGateColdPolicy,
    facts: KeyframeFacts,
) -> Result<KeyframeFolded, String> {
    let (action, delay_ms) = fold_backoff(&facts.backoff, facts.memory.attempt)?;
    Ok(KeyframeFolded {
        commands: facts.commands,
        memory: facts.memory,
        refused_reason: facts.refused_reason,
        action,
        delay_ms,
    })
}

fn chip_keyframe_command(
    _: &RecoveryGateColdPolicy,
    folded: KeyframeFolded,
) -> Result<KeyframeRecoveryOutcome, String> {
    let row = folded
        .commands
        .iter()
        .find(|row| {
            logic::and(
                row.state
                    .as_deref()
                    .map_or(true, |state| cmp::eq(state, folded.memory.state.as_str())),
                cmp::eq(row.action.as_str(), folded.action.as_str()),
            )
        })
        .ok_or_else(|| "TABLE_NO_MATCH".to_string())?;
    Ok(KeyframeRecoveryOutcome {
        memory: folded.memory,
        refused_reason: folded.refused_reason,
        command: row.command.clone(),
        delay_ms: folded.delay_ms,
    })
}

zterm_chips_chain!(
    pub recovery_keyframe_chips, CompositeChip< RecoveryGateColdPolicy, KeyframeRecoveryRequest, KeyframeRecoveryOutcome, >,
    chain "shared.keyframe_recovery", "keyframe_recovery_request", "keyframe_recovery_plan",
    stages [
        ("l0.fsm_guard_transition", "keyframe_recovery_request", "keyframe_recovery_evaluation", chip_keyframe_evaluate),
        ("l0.retry_backoff_fold", "keyframe_recovery_evaluation", "keyframe_recovery_folded", chip_keyframe_fold),
        ("l0.table_decide", "keyframe_recovery_folded", "keyframe_recovery_plan", chip_keyframe_command),
    ],
);

#[cfg(test)]
#[path = "recovery_gate_tests_test.rs"]
mod tests;
