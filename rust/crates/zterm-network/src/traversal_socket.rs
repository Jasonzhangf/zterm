// @chip:circuit-pure
//! Pure traversal socket orchestration policies (`traversal.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/traversal-socket-chips.ts`
//! (candidate batch planning, standard open/close routes, initial failure
//! fallback, initial control gate). Socket objects, timers, URL token parsing
//! and object identity stay in the TS shell.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct TraversalSocketColdPolicy;

pub const DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY: TraversalSocketColdPolicy = TraversalSocketColdPolicy;

fn bool_wildcard(expected: Option<bool>, actual: bool) -> bool {
    expected.map_or(true, |value| value == actual)
}

fn string_wildcard(expected: Option<&str>, actual: &str) -> bool {
    expected.map_or(true, |value| value == actual)
}

// ---------------------------------------------------------------------------
// 1. Candidate batch plan
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchSelectedInput {
    #[serde(default)]
    pub id: Option<String>,
    pub path: String,
    pub endpoint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchDiagnosticInput {
    #[serde(default)]
    pub candidate_id: Option<String>,
    pub path: String,
    pub endpoint: String,
    pub selectable: bool,
    #[serde(default)]
    pub tier_cost: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchCandidateInput {
    #[serde(default)]
    pub id: Option<String>,
    pub path: String,
    pub endpoint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchPlanHotInput {
    #[serde(default)]
    pub selected: Option<CandidateBatchSelectedInput>,
    #[serde(default)]
    pub diagnostics: Vec<CandidateBatchDiagnosticInput>,
    #[serde(default)]
    pub remaining_candidates: Vec<CandidateBatchCandidateInput>,
    #[serde(default)]
    pub has_standby_host_id: bool,
    #[serde(default)]
    pub bound_initial: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchPlanRow {
    pub has_non_empty_batch: bool,
    pub bound_initial: bool,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchPlanRequest {
    #[serde(default)]
    pub table: Vec<CandidateBatchPlanRow>,
    pub input: CandidateBatchPlanHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateBatchPlanOutcome {
    pub batch_indices: Vec<usize>,
    pub action: String,
}

#[derive(Debug, Clone)]
struct CandidateBatchFacts {
    table: Vec<CandidateBatchPlanRow>,
    batch_indices: Vec<usize>,
    has_non_empty_batch: bool,
    bound_initial: bool,
}

fn diagnostic_matches_candidate(
    diagnostic: &CandidateBatchDiagnosticInput,
    candidate: &CandidateBatchCandidateInput,
) -> bool {
    logic::and(
        cmp::eq(diagnostic.candidate_id.as_deref(), candidate.id.as_deref()),
        logic::and(
            cmp::eq(diagnostic.path.as_str(), candidate.path.as_str()),
            cmp::eq(diagnostic.endpoint.as_str(), candidate.endpoint.as_str()),
        ),
    )
}

fn selected_diagnostic<'a>(
    selected: &CandidateBatchSelectedInput,
    diagnostics: &'a [CandidateBatchDiagnosticInput],
) -> Option<&'a CandidateBatchDiagnosticInput> {
    diagnostics.iter().find(|diagnostic| {
        logic::and(
            cmp::eq(diagnostic.candidate_id.as_deref(), selected.id.as_deref()),
            logic::and(
                cmp::eq(diagnostic.path.as_str(), selected.path.as_str()),
                cmp::eq(diagnostic.endpoint.as_str(), selected.endpoint.as_str()),
            ),
        )
    })
}

fn chip_assemble_candidate_batch(
    _: &TraversalSocketColdPolicy,
    input: CandidateBatchPlanRequest,
) -> Result<CandidateBatchFacts, String> {
    let hot = &input.input;
    let selectable: Vec<&CandidateBatchDiagnosticInput> = hot
        .diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.selectable)
        .collect();
    let pool: Vec<&CandidateBatchDiagnosticInput> = selectable
        .is_empty()
        .then(|| hot.diagnostics.iter().collect())
        .unwrap_or(selectable);
    let pool_candidate_indices: Vec<usize> = hot
        .remaining_candidates
        .iter()
        .enumerate()
        .filter(|(_, candidate)| {
            pool.iter().any(|diagnostic| {
                cmp::eq(diagnostic.candidate_id.as_deref(), candidate.id.as_deref())
            })
        })
        .map(|(index, _)| index)
        .collect();
    let batch_indices = hot.selected.as_ref().map_or_else(Vec::new, |selected| {
        let selected_tier = selected_diagnostic(selected, &hot.diagnostics)
            .and_then(|diagnostic| diagnostic.tier_cost);
        hot.has_standby_host_id.then(|| pool_candidate_indices.clone()).unwrap_or_else(|| {
            selected_tier.map_or_else(
                || {
                    hot.remaining_candidates
                        .iter()
                        .enumerate()
                        .filter(|(_, candidate)| {
                            cmp::eq(candidate.id.as_deref(), selected.id.as_deref())
                        })
                        .map(|(index, _)| index)
                        .collect()
                },
                |tier| {
                    pool_candidate_indices
                        .iter()
                        .copied()
                        .filter(|index| {
                            let candidate = &hot.remaining_candidates[*index];
                            hot.diagnostics
                                .iter()
                                .find(|diagnostic| diagnostic_matches_candidate(diagnostic, candidate))
                                .and_then(|diagnostic| diagnostic.tier_cost)
                                .map_or(false, |value| cmp::eq(value, tier))
                        })
                        .collect()
                },
            )
        })
    });
    let has_non_empty_batch = !batch_indices.is_empty();
    Ok(CandidateBatchFacts {
        table: input.table,
        batch_indices,
        has_non_empty_batch,
        bound_initial: hot.bound_initial,
    })
}

fn chip_decide_candidate_batch(
    _: &TraversalSocketColdPolicy,
    facts: CandidateBatchFacts,
) -> Result<CandidateBatchPlanOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.has_non_empty_batch, facts.has_non_empty_batch),
                cmp::eq(row.bound_initial, facts.bound_initial),
            )
        })
        .ok_or_else(|| "candidate batch plan table has no matching row".to_string())?;
    Ok(CandidateBatchPlanOutcome {
        batch_indices: facts.batch_indices,
        action: row.action.clone(),
    })
}

#[compile_chips(typed)]
pub fn traversal_candidate_batch_plan_chips() -> impl CompositeChip<
    TraversalSocketColdPolicy,
    CandidateBatchPlanRequest,
    CandidateBatchPlanOutcome,
> {
    StaticChain::bind_chips(
        "traversal.candidate_batch_plan",
        "traversal_candidate_batch_plan_request",
        "traversal_candidate_batch_plan_outcome",
        [
            Chip::new(
                "assemble_tier_or_standby_candidate_batch",
                "traversal_candidate_batch_plan_request",
                "assembled_candidate_batch",
                Effect::Pure,
                chip_assemble_candidate_batch,
            ),
            Chip::new(
                "decide_candidate_batch_dispatch",
                "assembled_candidate_batch",
                "traversal_candidate_batch_plan_outcome",
                Effect::Pure,
                chip_decide_candidate_batch,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 2. Standard backend open route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardOpenRow {
    pub is_attempt_inactive: bool,
    #[serde(default)]
    pub has_race_hello: Option<bool>,
    #[serde(default)]
    pub require_open_confirmation: Option<bool>,
    #[serde(default)]
    pub has_pending_settle: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardOpenHotInput {
    #[serde(default)]
    pub is_advanced: bool,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub has_race_hello: bool,
    #[serde(default)]
    pub require_open_confirmation: bool,
    #[serde(default)]
    pub has_pending_settle: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardOpenRequest {
    #[serde(default)]
    pub table: Vec<StandardOpenRow>,
    pub input: StandardOpenHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardOpenOutcome {
    pub action: String,
}

#[derive(Debug, Clone)]
struct StandardOpenFacts {
    table: Vec<StandardOpenRow>,
    is_attempt_inactive: bool,
    has_race_hello: bool,
    require_open_confirmation: bool,
    has_pending_settle: bool,
}

fn chip_classify_standard_open(
    _: &TraversalSocketColdPolicy,
    input: StandardOpenRequest,
) -> Result<StandardOpenFacts, String> {
    Ok(StandardOpenFacts {
        table: input.table,
        is_attempt_inactive: logic::or(input.input.is_advanced, input.input.closed_by_client),
        has_race_hello: input.input.has_race_hello,
        require_open_confirmation: input.input.require_open_confirmation,
        has_pending_settle: input.input.has_pending_settle,
    })
}

fn chip_decide_standard_open(
    _: &TraversalSocketColdPolicy,
    facts: StandardOpenFacts,
) -> Result<StandardOpenOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.is_attempt_inactive, facts.is_attempt_inactive),
                logic::and(
                    bool_wildcard(row.has_race_hello, facts.has_race_hello),
                    logic::and(
                        bool_wildcard(row.require_open_confirmation, facts.require_open_confirmation),
                        bool_wildcard(row.has_pending_settle, facts.has_pending_settle),
                    ),
                ),
            )
        })
        .ok_or_else(|| "standard open route table has no matching row".to_string())?;
    Ok(StandardOpenOutcome {
        action: row.action.clone(),
    })
}

#[compile_chips(typed)]
pub fn traversal_standard_open_route_chips() -> impl CompositeChip<
    TraversalSocketColdPolicy,
    StandardOpenRequest,
    StandardOpenOutcome,
> {
    StaticChain::bind_chips(
        "traversal.standard_open_route",
        "traversal_standard_open_request",
        "traversal_standard_open_outcome",
        [
            Chip::new(
                "normalize_standard_open_state",
                "traversal_standard_open_request",
                "normalized_standard_open_state",
                Effect::Pure,
                chip_classify_standard_open,
            ),
            Chip::new(
                "decide_standard_open_action",
                "normalized_standard_open_state",
                "traversal_standard_open_outcome",
                Effect::Pure,
                chip_decide_standard_open,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 3. Standard backend close route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardCloseRow {
    pub is_superseded_unsettled: bool,
    #[serde(default)]
    pub is_settled: Option<bool>,
    #[serde(default)]
    pub closed_by_client: Option<bool>,
    #[serde(default)]
    pub auto_reconnect: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardCloseHotInput {
    #[serde(default)]
    pub is_advanced: bool,
    #[serde(default)]
    pub is_settled: bool,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub auto_reconnect: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardCloseRequest {
    #[serde(default)]
    pub table: Vec<StandardCloseRow>,
    pub input: StandardCloseHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardCloseOutcome {
    pub action: String,
}

#[derive(Debug, Clone)]
struct StandardCloseFacts {
    table: Vec<StandardCloseRow>,
    is_superseded_unsettled: bool,
    is_settled: bool,
    closed_by_client: bool,
    auto_reconnect: bool,
}

fn chip_classify_standard_close(
    _: &TraversalSocketColdPolicy,
    input: StandardCloseRequest,
) -> Result<StandardCloseFacts, String> {
    Ok(StandardCloseFacts {
        table: input.table,
        is_superseded_unsettled: logic::and(input.input.is_advanced, !input.input.is_settled),
        is_settled: input.input.is_settled,
        closed_by_client: input.input.closed_by_client,
        auto_reconnect: input.input.auto_reconnect,
    })
}

fn chip_decide_standard_close(
    _: &TraversalSocketColdPolicy,
    facts: StandardCloseFacts,
) -> Result<StandardCloseOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.is_superseded_unsettled, facts.is_superseded_unsettled),
                logic::and(
                    bool_wildcard(row.is_settled, facts.is_settled),
                    logic::and(
                        bool_wildcard(row.closed_by_client, facts.closed_by_client),
                        bool_wildcard(row.auto_reconnect, facts.auto_reconnect),
                    ),
                ),
            )
        })
        .ok_or_else(|| "standard close route table has no matching row".to_string())?;
    Ok(StandardCloseOutcome {
        action: row.action.clone(),
    })
}

#[compile_chips(typed)]
pub fn traversal_standard_close_route_chips() -> impl CompositeChip<
    TraversalSocketColdPolicy,
    StandardCloseRequest,
    StandardCloseOutcome,
> {
    StaticChain::bind_chips(
        "traversal.standard_close_route",
        "traversal_standard_close_request",
        "traversal_standard_close_outcome",
        [
            Chip::new(
                "normalize_standard_close_state",
                "traversal_standard_close_request",
                "normalized_standard_close_state",
                Effect::Pure,
                chip_classify_standard_close,
            ),
            Chip::new(
                "decide_standard_close_action",
                "normalized_standard_close_state",
                "traversal_standard_close_outcome",
                Effect::Pure,
                chip_decide_standard_close,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 4. Bound-initial failure fallback
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialFailureFallbackRow {
    pub failure_action: String,
    #[serde(default)]
    pub is_auth_termination: Option<bool>,
    #[serde(default)]
    pub can_fallback_past_direct_ws_auth: Option<bool>,
    pub action: String,
    pub record_auth_failure: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialFailureFallbackHotInput {
    #[serde(default)]
    pub candidate_kind: String,
    #[serde(default)]
    pub candidate_url: String,
    #[serde(default)]
    pub failure_action: String,
    #[serde(default)]
    pub failure_category: Option<String>,
    #[serde(default)]
    pub has_rtc_candidate_in_plan: bool,
    #[serde(default)]
    pub has_non_empty_token_query_param: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialFailureFallbackRequest {
    #[serde(default)]
    pub table: Vec<InitialFailureFallbackRow>,
    pub input: InitialFailureFallbackHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialFailureFallbackOutcome {
    pub action: String,
    pub record_auth_failure: bool,
}

#[derive(Debug, Clone)]
struct InitialFailureFacts {
    table: Vec<InitialFailureFallbackRow>,
    failure_action: String,
    is_auth_termination: bool,
    can_fallback_past_direct_ws_auth: bool,
}

fn chip_inspect_initial_failure(
    _: &TraversalSocketColdPolicy,
    input: InitialFailureFallbackRequest,
) -> Result<InitialFailureFacts, String> {
    let failure_action = input.input.failure_action;
    let is_terminate = cmp::eq(failure_action.as_str(), "terminate");
    let is_auth_category = cmp::eq(input.input.failure_category.as_deref().unwrap_or(""), "auth");
    let is_auth_termination = logic::and(is_terminate, is_auth_category);
    let can_fallback_past_direct_ws_auth = logic::and(
        cmp::eq(input.input.candidate_kind.as_str(), "ws"),
        logic::and(
            is_auth_termination,
            logic::and(
                !input.input.has_non_empty_token_query_param,
                input.input.has_rtc_candidate_in_plan,
            ),
        ),
    );
    Ok(InitialFailureFacts {
        table: input.table,
        failure_action,
        is_auth_termination,
        can_fallback_past_direct_ws_auth,
    })
}

fn chip_decide_initial_failure(
    _: &TraversalSocketColdPolicy,
    facts: InitialFailureFacts,
) -> Result<InitialFailureFallbackOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                string_wildcard(Some(row.failure_action.as_str()), facts.failure_action.as_str()),
                logic::and(
                    bool_wildcard(row.is_auth_termination, facts.is_auth_termination),
                    bool_wildcard(
                        row.can_fallback_past_direct_ws_auth,
                        facts.can_fallback_past_direct_ws_auth,
                    ),
                ),
            )
        })
        .ok_or_else(|| "initial failure fallback table has no matching row".to_string())?;
    Ok(InitialFailureFallbackOutcome {
        action: row.action.clone(),
        record_auth_failure: row.record_auth_failure,
    })
}

#[compile_chips(typed)]
pub fn traversal_initial_failure_fallback_chips() -> impl CompositeChip<
    TraversalSocketColdPolicy,
    InitialFailureFallbackRequest,
    InitialFailureFallbackOutcome,
> {
    StaticChain::bind_chips(
        "traversal.initial_failure_fallback",
        "traversal_initial_failure_fallback_request",
        "traversal_initial_failure_fallback_outcome",
        [
            Chip::new(
                "inspect_direct_ws_unauthenticated_rtc_escape",
                "traversal_initial_failure_fallback_request",
                "inspected_initial_failure_facts",
                Effect::Pure,
                chip_inspect_initial_failure,
            ),
            Chip::new(
                "decide_initial_failure_settlement",
                "inspected_initial_failure_facts",
                "traversal_initial_failure_fallback_outcome",
                Effect::Pure,
                chip_decide_initial_failure,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 5. Initial attempt control gate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialControlGateRow {
    pub eligible_active_attempt: bool,
    #[serde(default)]
    pub satisfies_open_requirement: Option<bool>,
    pub allowed: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialControlGateHotInput {
    #[serde(default)]
    pub transaction_state: String,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub current_attempt_id: Option<i64>,
    #[serde(default)]
    pub requested_attempt_id: i64,
    #[serde(default)]
    pub settled: bool,
    #[serde(default)]
    pub advanced: bool,
    #[serde(default)]
    pub opened: bool,
    #[serde(default)]
    pub require_opened: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialControlGateRequest {
    #[serde(default)]
    pub table: Vec<InitialControlGateRow>,
    pub input: InitialControlGateHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialControlGateOutcome {
    pub allowed: bool,
}

#[derive(Debug, Clone)]
struct InitialControlFacts {
    table: Vec<InitialControlGateRow>,
    eligible_active_attempt: bool,
    satisfies_open_requirement: bool,
}

fn chip_classify_initial_control(
    _: &TraversalSocketColdPolicy,
    input: InitialControlGateRequest,
) -> Result<InitialControlFacts, String> {
    let hot = &input.input;
    let active = logic::and(
        cmp::eq(hot.transaction_state.as_str(), "active"),
        logic::and(
            !hot.closed_by_client,
            logic::and(
                hot.current_attempt_id.is_some(),
                logic::and(
                    cmp::eq(hot.current_attempt_id, Some(hot.requested_attempt_id)),
                    logic::and(!hot.settled, !hot.advanced),
                ),
            ),
        ),
    );
    Ok(InitialControlFacts {
        table: input.table,
        eligible_active_attempt: active,
        satisfies_open_requirement: logic::or(!hot.require_opened, hot.opened),
    })
}

fn chip_decide_initial_control(
    _: &TraversalSocketColdPolicy,
    facts: InitialControlFacts,
) -> Result<InitialControlGateOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.eligible_active_attempt, facts.eligible_active_attempt),
                bool_wildcard(row.satisfies_open_requirement, facts.satisfies_open_requirement),
            )
        })
        .ok_or_else(|| "initial control gate table has no matching row".to_string())?;
    Ok(InitialControlGateOutcome {
        allowed: row.allowed,
    })
}

#[compile_chips(typed)]
pub fn traversal_initial_control_gate_chips() -> impl CompositeChip<
    TraversalSocketColdPolicy,
    InitialControlGateRequest,
    InitialControlGateOutcome,
> {
    StaticChain::bind_chips(
        "traversal.initial_control_gate",
        "traversal_initial_control_gate_request",
        "traversal_initial_control_gate_outcome",
        [
            Chip::new(
                "classify_initial_control_gate",
                "traversal_initial_control_gate_request",
                "classified_initial_control",
                Effect::Pure,
                chip_classify_initial_control,
            ),
            Chip::new(
                "decide_initial_control_gate",
                "classified_initial_control",
                "traversal_initial_control_gate_outcome",
                Effect::Pure,
                chip_decide_initial_control,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batch_table() -> Vec<CandidateBatchPlanRow> {
        vec![
            CandidateBatchPlanRow { has_non_empty_batch: false, bound_initial: true, action: "emit-initial-terminal".into() },
            CandidateBatchPlanRow { has_non_empty_batch: false, bound_initial: false, action: "finish-standard-failure".into() },
            CandidateBatchPlanRow { has_non_empty_batch: true, bound_initial: true, action: "connect-initial-batch".into() },
            CandidateBatchPlanRow { has_non_empty_batch: true, bound_initial: false, action: "connect-standard-batch".into() },
        ]
    }

    #[test]
    fn candidate_batch_matches_ranked_tier_or_standby() {
        let candidates = vec![
            CandidateBatchCandidateInput { id: Some("lan".into()), path: "lan".into(), endpoint: "192.168.1.2:3333".into() },
            CandidateBatchCandidateInput { id: Some("ts".into()), path: "tailscale".into(), endpoint: "mac.ts:3333".into() },
            CandidateBatchCandidateInput { id: Some("relay".into()), path: "rtc-relay".into(), endpoint: "relay".into() },
        ];
        let diagnostics = vec![
            CandidateBatchDiagnosticInput { candidate_id: Some("lan".into()), path: "lan".into(), endpoint: "192.168.1.2:3333".into(), selectable: true, tier_cost: Some(0.0) },
            CandidateBatchDiagnosticInput { candidate_id: Some("ts".into()), path: "tailscale".into(), endpoint: "mac.ts:3333".into(), selectable: true, tier_cost: Some(200.0) },
            CandidateBatchDiagnosticInput { candidate_id: Some("relay".into()), path: "rtc-relay".into(), endpoint: "relay".into(), selectable: true, tier_cost: Some(300.0) },
        ];
        let run = |has_standby| {
            traversal_candidate_batch_plan_chips()
                .run(
                    &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                    CandidateBatchPlanRequest {
                        table: batch_table(),
                        input: CandidateBatchPlanHotInput {
                            selected: Some(CandidateBatchSelectedInput { id: Some("lan".into()), path: "lan".into(), endpoint: "192.168.1.2:3333".into() }),
                            diagnostics: diagnostics.clone(),
                            remaining_candidates: candidates.clone(),
                            has_standby_host_id: has_standby,
                            bound_initial: false,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false).batch_indices, vec![0]);
        assert_eq!(run(false).action, "connect-standard-batch");
        assert_eq!(run(true).batch_indices, vec![0, 1, 2]);
    }

    #[test]
    fn standard_open_close_and_control_gate_table_decisions() {
        let open = traversal_standard_open_route_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                StandardOpenRequest {
                    table: vec![
                        StandardOpenRow { is_attempt_inactive: true, has_race_hello: None, require_open_confirmation: None, has_pending_settle: None, action: "ignore-inactive-open".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(true), require_open_confirmation: None, has_pending_settle: None, action: "send-race-mux-hello".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(false), require_open_confirmation: Some(false), has_pending_settle: None, action: "settle-winner-immediately".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(false), require_open_confirmation: Some(true), has_pending_settle: Some(true), action: "enqueue-opened-fallback".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(false), require_open_confirmation: Some(true), has_pending_settle: Some(false), action: "promote-provisional-and-notify".into() },
                    ],
                    input: StandardOpenHotInput { is_advanced: false, closed_by_client: false, has_race_hello: true, require_open_confirmation: false, has_pending_settle: false },
                },
            )
            .unwrap();
        assert_eq!(open.action, "send-race-mux-hello");

        let close = traversal_standard_close_route_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                StandardCloseRequest {
                    table: vec![
                        StandardCloseRow { is_superseded_unsettled: true, is_settled: None, closed_by_client: None, auto_reconnect: None, action: "ignore-superseded-close".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: Some(false), closed_by_client: Some(false), auto_reconnect: None, action: "fail-unsettled-attempt".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: Some(true), closed_by_client: Some(false), auto_reconnect: Some(true), action: "record-disconnect-and-reconnect".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: Some(true), closed_by_client: Some(false), auto_reconnect: Some(false), action: "record-disconnect-and-release".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: None, closed_by_client: Some(true), auto_reconnect: None, action: "emit-client-closed".into() },
                    ],
                    input: StandardCloseHotInput { is_advanced: true, is_settled: true, closed_by_client: false, auto_reconnect: true },
                },
            )
            .unwrap();
        assert_eq!(close.action, "record-disconnect-and-reconnect");

        let gate = traversal_initial_control_gate_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                InitialControlGateRequest {
                    table: vec![
                        InitialControlGateRow { eligible_active_attempt: false, satisfies_open_requirement: None, allowed: false },
                        InitialControlGateRow { eligible_active_attempt: true, satisfies_open_requirement: Some(false), allowed: false },
                        InitialControlGateRow { eligible_active_attempt: true, satisfies_open_requirement: Some(true), allowed: true },
                    ],
                    input: InitialControlGateHotInput { transaction_state: "active".into(), closed_by_client: false, current_attempt_id: Some(2), requested_attempt_id: 2, settled: false, advanced: false, opened: false, require_opened: false },
                },
            )
            .unwrap();
        assert!(gate.allowed);
    }

    #[test]
    fn initial_failure_fallback_promotes_unauth_direct_ws_only_when_rtc_exists() {
        let table = vec![
            InitialFailureFallbackRow { failure_action: "advance".into(), is_auth_termination: None, can_fallback_past_direct_ws_auth: None, action: "advance-to-fallback".into(), record_auth_failure: false },
            InitialFailureFallbackRow { failure_action: "terminate".into(), is_auth_termination: Some(true), can_fallback_past_direct_ws_auth: Some(true), action: "advance-past-unauthenticated-direct-ws".into(), record_auth_failure: true },
            InitialFailureFallbackRow { failure_action: "terminate".into(), is_auth_termination: Some(true), can_fallback_past_direct_ws_auth: Some(false), action: "terminate-initial-transaction".into(), record_auth_failure: true },
            InitialFailureFallbackRow { failure_action: "terminate".into(), is_auth_termination: Some(false), can_fallback_past_direct_ws_auth: None, action: "terminate-initial-transaction".into(), record_auth_failure: false },
        ];
        let run = |has_token, has_rtc| {
            traversal_initial_failure_fallback_chips()
                .run(
                    &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                    InitialFailureFallbackRequest {
                        table: table.clone(),
                        input: InitialFailureFallbackHotInput {
                            candidate_kind: "ws".into(),
                            candidate_url: "ws://mac:3333".into(),
                            failure_action: "terminate".into(),
                            failure_category: Some("auth".into()),
                            has_rtc_candidate_in_plan: has_rtc,
                            has_non_empty_token_query_param: has_token,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false, true).action, "advance-past-unauthenticated-direct-ws");
        assert!(run(false, true).record_auth_failure);
        assert_eq!(run(true, true).action, "terminate-initial-transaction");
        assert_eq!(run(false, false).action, "terminate-initial-transaction");
    }
}