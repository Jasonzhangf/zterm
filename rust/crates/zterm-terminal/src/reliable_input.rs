// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure reliable-input queue policy circuits migrated from
//! `packages/shared/src/terminal/reliable-input/reliable-input-queue-chips.ts`.
//!
//! Every circuit is a two-chip chain: derive facts from the hot input, then
//! lookup a unique cold decision row (undefined row fields are wildcards).

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct ReliableInputColdPolicy;

pub const DEFAULT_RELIABLE_INPUT_COLD_POLICY: ReliableInputColdPolicy = ReliableInputColdPolicy;

fn decide_unique<T>(matches: Vec<&T>, clone_row: impl Fn(&T) -> T) -> Result<T, String> {
    let ambiguous = cmp::gt(matches.len() as i64, 1);
    mux::mux_opt_lazy(mux::mux2_lazy(ambiguous, (), |_| Some( Err("TABLE_RULE_AMBIGUOUS".to_string())), |_| None), |value| value, || {
            matches
                .first()
                .map(|row| clone_row(row))
                .ok_or_else(|| "TABLE_NO_MATCH".to_string())
        })
}

fn wildcard_eq<T: PartialEq + Copy>(expected: Option<T>, actual: &T) -> bool {
    expected.map_or(true, |value| cmp::eq(value, *actual))
}

// ---------------------------------------------------------------------------
// 1. CLI no-replay policy
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliNoReplayRow {
    pub event_kind: String,
    #[serde(default)]
    pub ack_accepted: Option<bool>,
    pub decision_kind: String,
    #[serde(default)]
    pub failure_stage: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliNoReplayInput {
    pub event_kind: String,
    pub ack_accepted: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliNoReplayRequest {
    pub table: Vec<CliNoReplayRow>,
    pub input: CliNoReplayInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliNoReplayOutput {
    pub decision_kind: String,
    #[serde(default)]
    pub failure_stage: Option<String>,
}

#[derive(Debug, Clone)]
struct CliNoReplayFacts {
    table: Vec<CliNoReplayRow>,
    event_kind: String,
    ack_accepted: bool,
}

fn chip_classify_cli_no_replay(
    _: &ReliableInputColdPolicy,
    request: CliNoReplayRequest,
) -> Result<CliNoReplayFacts, String> {
    Ok(CliNoReplayFacts {
        table: request.table,
        event_kind: request.input.event_kind,
        ack_accepted: request.input.ack_accepted,
    })
}

fn chip_decide_cli_no_replay(
    _: &ReliableInputColdPolicy,
    facts: CliNoReplayFacts,
) -> Result<CliNoReplayOutput, String> {
    let matches = facts
        .table
        .iter()
        .filter(|row| {
            logic::and(
                cmp::eq(row.event_kind.as_str(), facts.event_kind.as_str()),
                wildcard_eq(row.ack_accepted, &facts.ack_accepted),
            )
        })
        .collect::<Vec<_>>();
    let row = decide_unique(matches, |row| (*row).clone())?;
    Ok(CliNoReplayOutput {
        decision_kind: row.decision_kind,
        failure_stage: row.failure_stage,
    })
}

zterm_chips_typed!(
    pub cli_no_replay_policy_chips,
    CompositeChip< ReliableInputColdPolicy, CliNoReplayRequest, CliNoReplayOutput, >,
    StaticChain::bind_chips(
        "reliable_input.cli_no_replay_policy",
        "reliable_input_policy_event_facts",
        "reliable_input_cli_no_replay_decision",
        [
            Chip::new(
                "reliable_input.classify_cli_no_replay_event_facts",
                "reliable_input_policy_event_facts",
                "classified_cli_no_replay_event_facts",
                Effect::Pure,
                chip_classify_cli_no_replay,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_cli_no_replay_event_facts",
                "reliable_input_cli_no_replay_decision",
                Effect::Pure,
                chip_decide_cli_no_replay,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. Policy action application
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyApplicationRow {
    pub action_kind: String,
    #[serde(default)]
    pub is_zero_delay_retry: Option<bool>,
    pub settlement_mode: String,
    pub continue_pump: bool,
    pub immediate_pump_on_retry: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyApplicationInput {
    pub action_kind: String,
    pub safe_retry_delay_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyApplicationRequest {
    pub table: Vec<PolicyApplicationRow>,
    pub input: PolicyApplicationInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyApplicationOutput {
    pub settlement_mode: String,
    pub continue_pump: bool,
    pub immediate_pump_on_retry: bool,
}

#[derive(Debug, Clone)]
struct PolicyApplicationFacts {
    table: Vec<PolicyApplicationRow>,
    action_kind: String,
    is_zero_delay_retry: bool,
}

fn chip_classify_policy_application(
    _: &ReliableInputColdPolicy,
    request: PolicyApplicationRequest,
) -> Result<PolicyApplicationFacts, String> {
    Ok(PolicyApplicationFacts {
        table: request.table,
        action_kind: request.input.action_kind,
        is_zero_delay_retry: cmp::eq(request.input.safe_retry_delay_ms, 0.0),
    })
}

fn chip_decide_policy_application(
    _: &ReliableInputColdPolicy,
    facts: PolicyApplicationFacts,
) -> Result<PolicyApplicationOutput, String> {
    let matches = facts
        .table
        .iter()
        .filter(|row| {
            logic::and(
                cmp::eq(row.action_kind.as_str(), facts.action_kind.as_str()),
                wildcard_eq(row.is_zero_delay_retry, &facts.is_zero_delay_retry),
            )
        })
        .collect::<Vec<_>>();
    let row = decide_unique(matches, |row| (*row).clone())?;
    Ok(PolicyApplicationOutput {
        settlement_mode: row.settlement_mode,
        continue_pump: row.continue_pump,
        immediate_pump_on_retry: row.immediate_pump_on_retry,
    })
}

zterm_chips_typed!(
    pub policy_application_chips,
    CompositeChip< ReliableInputColdPolicy, PolicyApplicationRequest, PolicyApplicationOutput, >,
    StaticChain::bind_chips(
        "reliable_input.policy_application",
        "reliable_input_policy_action_facts",
        "reliable_input_policy_application_plan",
        [
            Chip::new(
                "reliable_input.classify_policy_action_facts",
                "reliable_input_policy_action_facts",
                "classified_reliable_input_policy_action_facts",
                Effect::Pure,
                chip_classify_policy_application,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_reliable_input_policy_action_facts",
                "reliable_input_policy_application_plan",
                Effect::Pure,
                chip_decide_policy_application,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. Pump transport gate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PumpTransportGateRow {
    pub queue_closed: bool,
    #[serde(default)]
    pub has_active_items: Option<bool>,
    #[serde(default)]
    pub transport_closed: Option<bool>,
    #[serde(default)]
    pub transport_ready_and_available: Option<bool>,
    #[serde(default)]
    pub transport_backpressured: Option<bool>,
    pub entry_action: String,
    pub post_gen_action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PumpTransportGateInput {
    pub queue_closed: bool,
    pub active_item_count: f64,
    pub transport_closed: bool,
    pub transport_available: bool,
    pub transport_ready: bool,
    pub transport_backpressured: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PumpTransportGateRequest {
    pub table: Vec<PumpTransportGateRow>,
    pub input: PumpTransportGateInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PumpTransportGateOutput {
    pub entry_action: String,
    pub post_gen_action: String,
}

#[derive(Debug, Clone)]
struct PumpTransportFacts {
    table: Vec<PumpTransportGateRow>,
    queue_closed: bool,
    has_active_items: bool,
    transport_closed: bool,
    transport_ready_and_available: bool,
    transport_backpressured: bool,
}

fn chip_classify_pump_transport(
    _: &ReliableInputColdPolicy,
    request: PumpTransportGateRequest,
) -> Result<PumpTransportFacts, String> {
    Ok(PumpTransportFacts {
        table: request.table,
        queue_closed: request.input.queue_closed,
        has_active_items: cmp::gt(request.input.active_item_count, 0.0),
        transport_closed: request.input.transport_closed,
        transport_ready_and_available: logic::and(
            request.input.transport_available,
            request.input.transport_ready,
        ),
        transport_backpressured: request.input.transport_backpressured,
    })
}

fn chip_decide_pump_transport(
    _: &ReliableInputColdPolicy,
    facts: PumpTransportFacts,
) -> Result<PumpTransportGateOutput, String> {
    let matches = facts
        .table
        .iter()
        .filter(|row| {
            logic::and(
                logic::and(
                    cmp::eq(row.queue_closed, facts.queue_closed),
                    wildcard_eq(row.has_active_items, &facts.has_active_items),
                ),
                logic::and(
                    wildcard_eq(row.transport_closed, &facts.transport_closed),
                    logic::and(
                        wildcard_eq(
                            row.transport_ready_and_available,
                            &facts.transport_ready_and_available,
                        ),
                        wildcard_eq(
                            row.transport_backpressured,
                            &facts.transport_backpressured,
                        ),
                    ),
                ),
            )
        })
        .collect::<Vec<_>>();
    let row = decide_unique(matches, |row| (*row).clone())?;
    Ok(PumpTransportGateOutput {
        entry_action: row.entry_action,
        post_gen_action: row.post_gen_action,
    })
}

zterm_chips_typed!(
    pub pump_transport_gate_chips,
    CompositeChip< ReliableInputColdPolicy, PumpTransportGateRequest, PumpTransportGateOutput, >,
    StaticChain::bind_chips(
        "reliable_input.pump_transport_gate",
        "reliable_input_pump_transport_facts",
        "reliable_input_pump_transport_plan",
        [
            Chip::new(
                "reliable_input.classify_pump_transport_facts",
                "reliable_input_pump_transport_facts",
                "classified_reliable_input_pump_transport_facts",
                Effect::Pure,
                chip_classify_pump_transport,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_reliable_input_pump_transport_facts",
                "reliable_input_pump_transport_plan",
                Effect::Pure,
                chip_decide_pump_transport,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. ACK admission
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckAdmissionRow {
    pub has_string_seq: bool,
    #[serde(default)]
    pub sent_item_found: Option<bool>,
    #[serde(default)]
    pub context_matched: Option<bool>,
    #[serde(default)]
    pub protocol_envelope_valid: Option<bool>,
    #[serde(default)]
    pub accepted_bytes_mismatch: Option<bool>,
    pub ack_action: String,
    #[serde(default)]
    pub fixed_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckAdmissionInput {
    pub has_string_seq: bool,
    pub sent_item_found: bool,
    pub context_matched: bool,
    pub payload_version_is_v1: bool,
    pub payload_accepted_is_boolean: bool,
    pub payload_bytes_is_non_negative_safe_int: bool,
    pub payload_accepted: bool,
    pub payload_bytes: f64,
    pub sent_item_bytes: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckAdmissionRequest {
    pub table: Vec<AckAdmissionRow>,
    pub input: AckAdmissionInput,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckAdmissionOutput {
    pub ack_action: String,
    #[serde(default)]
    pub fixed_reason: Option<String>,
}

#[derive(Debug, Clone)]
struct AckAdmissionFacts {
    table: Vec<AckAdmissionRow>,
    has_string_seq: bool,
    sent_item_found: bool,
    context_matched: bool,
    protocol_envelope_valid: bool,
    accepted_bytes_mismatch: bool,
}

fn chip_classify_ack_admission(
    _: &ReliableInputColdPolicy,
    request: AckAdmissionRequest,
) -> Result<AckAdmissionFacts, String> {
    Ok(AckAdmissionFacts {
        table: request.table,
        has_string_seq: request.input.has_string_seq,
        sent_item_found: request.input.sent_item_found,
        context_matched: request.input.context_matched,
        protocol_envelope_valid: logic::and(
            logic::and(
                request.input.payload_version_is_v1,
                request.input.payload_accepted_is_boolean,
            ),
            request.input.payload_bytes_is_non_negative_safe_int,
        ),
        accepted_bytes_mismatch: logic::and(
            request.input.payload_accepted,
            !cmp::eq(request.input.payload_bytes, request.input.sent_item_bytes),
        ),
    })
}

fn chip_decide_ack_admission(
    _: &ReliableInputColdPolicy,
    facts: AckAdmissionFacts,
) -> Result<AckAdmissionOutput, String> {
    let matches = facts
        .table
        .iter()
        .filter(|row| {
            logic::and(
                logic::and(
                    cmp::eq(row.has_string_seq, facts.has_string_seq),
                    wildcard_eq(row.sent_item_found, &facts.sent_item_found),
                ),
                logic::and(
                    wildcard_eq(row.context_matched, &facts.context_matched),
                    logic::and(
                        wildcard_eq(
                            row.protocol_envelope_valid,
                            &facts.protocol_envelope_valid,
                        ),
                        wildcard_eq(
                            row.accepted_bytes_mismatch,
                            &facts.accepted_bytes_mismatch,
                        ),
                    ),
                ),
            )
        })
        .collect::<Vec<_>>();
    let row = decide_unique(matches, |row| (*row).clone())?;
    Ok(AckAdmissionOutput {
        ack_action: row.ack_action,
        fixed_reason: row.fixed_reason,
    })
}

zterm_chips_typed!(
    pub ack_admission_chips,
    CompositeChip< ReliableInputColdPolicy, AckAdmissionRequest, AckAdmissionOutput, >,
    StaticChain::bind_chips(
        "reliable_input.ack_admission",
        "reliable_input_ack_facts",
        "reliable_input_ack_admission_plan",
        [
            Chip::new(
                "reliable_input.classify_ack_facts",
                "reliable_input_ack_facts",
                "classified_reliable_input_ack_facts",
                Effect::Pure,
                chip_classify_ack_admission,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_reliable_input_ack_facts",
                "reliable_input_ack_admission_plan",
                Effect::Pure,
                chip_decide_ack_admission,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn cli_table() -> Vec<CliNoReplayRow> {
        vec![
            CliNoReplayRow { event_kind: "ack".into(), ack_accepted: Some(true), decision_kind: "accept".into(), failure_stage: None },
            CliNoReplayRow { event_kind: "ack".into(), ack_accepted: Some(false), decision_kind: "stop-uncertain".into(), failure_stage: Some("nack".into()) },
            CliNoReplayRow { event_kind: "timeout".into(), ack_accepted: None, decision_kind: "stop-uncertain".into(), failure_stage: Some("timeout".into()) },
        ]
    }

    #[test]
    fn cli_no_replay_matches_ack_and_timeout_rows() {
        let run = |event_kind: &str, ack_accepted: bool| {
            cli_no_replay_policy_chips()
                .run(
                    &DEFAULT_RELIABLE_INPUT_COLD_POLICY,
                    CliNoReplayRequest {
                        table: cli_table(),
                        input: CliNoReplayInput {
                            event_kind: event_kind.into(),
                            ack_accepted,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run("ack", true).decision_kind, "accept");
        let refused = run("ack", false);
        assert_eq!(refused.decision_kind, "stop-uncertain");
        assert_eq!(refused.failure_stage.as_deref(), Some("nack"));
        assert_eq!(run("timeout", true).failure_stage.as_deref(), Some("timeout"));
    }

    #[test]
    fn ack_admission_and_pump_gate_classify_facts() {
        let ack = ack_admission_chips()
            .run(
                &DEFAULT_RELIABLE_INPUT_COLD_POLICY,
                AckAdmissionRequest {
                    table: vec![
                        AckAdmissionRow { has_string_seq: true, sent_item_found: Some(true), context_matched: Some(true), protocol_envelope_valid: Some(true), accepted_bytes_mismatch: Some(true), ack_action: "apply-bytes-mismatch".into(), fixed_reason: Some("bytes-mismatch".into()) },
                    ],
                    input: AckAdmissionInput {
                        has_string_seq: true,
                        sent_item_found: true,
                        context_matched: true,
                        payload_version_is_v1: true,
                        payload_accepted_is_boolean: true,
                        payload_bytes_is_non_negative_safe_int: true,
                        payload_accepted: true,
                        payload_bytes: 3.0,
                        sent_item_bytes: 2.0,
                    },
                },
            )
            .unwrap();
        assert_eq!(ack.ack_action, "apply-bytes-mismatch");
        let gate = pump_transport_gate_chips()
            .run(
                &DEFAULT_RELIABLE_INPUT_COLD_POLICY,
                PumpTransportGateRequest {
                    table: vec![PumpTransportGateRow {
                        queue_closed: false,
                        has_active_items: Some(true),
                        transport_closed: Some(false),
                        transport_ready_and_available: Some(true),
                        transport_backpressured: Some(true),
                        entry_action: "check-generation-then-gate".into(),
                        post_gen_action: "wait-backpressure".into(),
                    }],
                    input: PumpTransportGateInput {
                        queue_closed: false,
                        active_item_count: 2.0,
                        transport_closed: false,
                        transport_available: true,
                        transport_ready: true,
                        transport_backpressured: true,
                    },
                },
            )
            .unwrap();
        assert_eq!(gate.post_gen_action, "wait-backpressure");
    }
}
