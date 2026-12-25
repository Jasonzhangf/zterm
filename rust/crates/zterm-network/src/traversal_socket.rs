// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure traversal socket orchestration policies (`traversal.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/traversal-socket-chips.ts`
//! (candidate batch planning, standard open/close routes, initial failure
//! fallback, initial control gate). Socket objects, timers, URL token parsing
//! and object identity stay in the TS shell.

use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use crate::chip_decide::typed_find_decide;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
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
    let pool: Vec<&CandidateBatchDiagnosticInput> = mux::mux2_lazy(selectable
        .is_empty(), (), |_| hot.diagnostics.iter().collect(), |_| selectable);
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
        mux::mux_opt_lazy(mux::mux2_lazy(hot.has_standby_host_id, (), |_| Some( pool_candidate_indices.clone()), |_| None), |value| value, || {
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

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_candidate_batch,
    CandidateBatchFacts,
    CandidateBatchPlanOutcome,
    "candidate batch plan table has no matching row",
    |facts, row| {
            logic::and(
                cmp::eq(row.has_non_empty_batch, facts.has_non_empty_batch),
                cmp::eq(row.bound_initial, facts.bound_initial),
            )
        },
    |facts, row| Ok(CandidateBatchPlanOutcome {
        batch_indices: facts.batch_indices,
        action: row.action.clone(),
    }),
);


zterm_chips_chain!(
    pub traversal_candidate_batch_plan_chips, CompositeChip< TraversalSocketColdPolicy, CandidateBatchPlanRequest, CandidateBatchPlanOutcome, >,
    chain "traversal.candidate_batch_plan", "traversal_candidate_batch_plan_request", "traversal_candidate_batch_plan_outcome",
    stages [
        ("assemble_tier_or_standby_candidate_batch", "traversal_candidate_batch_plan_request", "assembled_candidate_batch", chip_assemble_candidate_batch),
        ("decide_candidate_batch_dispatch", "assembled_candidate_batch", "traversal_candidate_batch_plan_outcome", chip_decide_candidate_batch),
    ],
);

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

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_standard_open,
    StandardOpenFacts,
    StandardOpenOutcome,
    "standard open route table has no matching row",
    |facts, row| {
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
        },
    |facts, row| Ok(StandardOpenOutcome {
        action: row.action.clone(),
    }),
);


zterm_chips_chain!(
    pub traversal_standard_open_route_chips, CompositeChip< TraversalSocketColdPolicy, StandardOpenRequest, StandardOpenOutcome, >,
    chain "traversal.standard_open_route", "traversal_standard_open_request", "traversal_standard_open_outcome",
    stages [
        ("normalize_standard_open_state", "traversal_standard_open_request", "normalized_standard_open_state", chip_classify_standard_open),
        ("decide_standard_open_action", "normalized_standard_open_state", "traversal_standard_open_outcome", chip_decide_standard_open),
    ],
);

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

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_standard_close,
    StandardCloseFacts,
    StandardCloseOutcome,
    "standard close route table has no matching row",
    |facts, row| {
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
        },
    |facts, row| Ok(StandardCloseOutcome {
        action: row.action.clone(),
    }),
);


zterm_chips_chain!(
    pub traversal_standard_close_route_chips, CompositeChip< TraversalSocketColdPolicy, StandardCloseRequest, StandardCloseOutcome, >,
    chain "traversal.standard_close_route", "traversal_standard_close_request", "traversal_standard_close_outcome",
    stages [
        ("normalize_standard_close_state", "traversal_standard_close_request", "normalized_standard_close_state", chip_classify_standard_close),
        ("decide_standard_close_action", "normalized_standard_close_state", "traversal_standard_close_outcome", chip_decide_standard_close),
    ],
);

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

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_initial_failure,
    InitialFailureFacts,
    InitialFailureFallbackOutcome,
    "initial failure fallback table has no matching row",
    |facts, row| {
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
        },
    |facts, row| Ok(InitialFailureFallbackOutcome {
        action: row.action.clone(),
        record_auth_failure: row.record_auth_failure,
    }),
);


zterm_chips_chain!(
    pub traversal_initial_failure_fallback_chips, CompositeChip< TraversalSocketColdPolicy, InitialFailureFallbackRequest, InitialFailureFallbackOutcome, >,
    chain "traversal.initial_failure_fallback", "traversal_initial_failure_fallback_request", "traversal_initial_failure_fallback_outcome",
    stages [
        ("inspect_direct_ws_unauthenticated_rtc_escape", "traversal_initial_failure_fallback_request", "inspected_initial_failure_facts", chip_inspect_initial_failure),
        ("decide_initial_failure_settlement", "inspected_initial_failure_facts", "traversal_initial_failure_fallback_outcome", chip_decide_initial_failure),
    ],
);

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

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_initial_control,
    InitialControlFacts,
    InitialControlGateOutcome,
    "initial control gate table has no matching row",
    |facts, row| {
            logic::and(
                cmp::eq(row.eligible_active_attempt, facts.eligible_active_attempt),
                bool_wildcard(row.satisfies_open_requirement, facts.satisfies_open_requirement),
            )
        },
    |facts, row| Ok(InitialControlGateOutcome {
        allowed: row.allowed,
    }),
);


zterm_chips_chain!(
    pub traversal_initial_control_gate_chips, CompositeChip< TraversalSocketColdPolicy, InitialControlGateRequest, InitialControlGateOutcome, >,
    chain "traversal.initial_control_gate", "traversal_initial_control_gate_request", "traversal_initial_control_gate_outcome",
    stages [
        ("classify_initial_control_gate", "traversal_initial_control_gate_request", "classified_initial_control", chip_classify_initial_control),
        ("decide_initial_control_gate", "classified_initial_control", "traversal_initial_control_gate_outcome", chip_decide_initial_control),
    ],
);

// ---------------------------------------------------------------------------
// 6. Standard backend message route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardMessageRouteRow {
    pub is_inactive: bool,
    #[serde(default)]
    pub awaiting_race_ready: Option<bool>,
    #[serde(default)]
    pub is_valid_mux_ready_for_standby: Option<bool>,
    #[serde(default)]
    pub blocked_by_open_confirmation: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardMessageRouteHotInput {
    #[serde(default)]
    pub is_advanced: bool,
    #[serde(default)]
    pub is_settled: bool,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub has_race_hello: bool,
    #[serde(default)]
    pub is_valid_mux_ready_for_standby: bool,
    #[serde(default)]
    pub require_open_confirmation: bool,
    #[serde(default)]
    pub is_provisional_attempt: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardMessageRouteRequest {
    #[serde(default)]
    pub table: Vec<StandardMessageRouteRow>,
    pub input: StandardMessageRouteHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandardMessageRouteOutcome {
    pub action: String,
}

#[derive(Debug, Clone)]
struct StandardMessageFacts {
    table: Vec<StandardMessageRouteRow>,
    is_inactive: bool,
    awaiting_race_ready: bool,
    is_valid_mux_ready_for_standby: bool,
    blocked_by_open_confirmation: bool,
}

fn chip_classify_standard_message(
    _: &TraversalSocketColdPolicy,
    input: StandardMessageRouteRequest,
) -> Result<StandardMessageFacts, String> {
    let hot = input.input;
    Ok(StandardMessageFacts {
        table: input.table,
        is_inactive: logic::or(
            logic::and(hot.is_advanced, !hot.is_settled),
            hot.closed_by_client,
        ),
        awaiting_race_ready: logic::and(hot.has_race_hello, !hot.is_settled),
        is_valid_mux_ready_for_standby: hot.is_valid_mux_ready_for_standby,
        blocked_by_open_confirmation: logic::and(
            hot.require_open_confirmation,
            logic::and(!hot.is_settled, !hot.is_provisional_attempt),
        ),
    })
}

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_standard_message,
    StandardMessageFacts,
    StandardMessageRouteOutcome,
    "standard message route table has no matching row",
    |facts, row| {
            logic::and(
                cmp::eq(row.is_inactive, facts.is_inactive),
                logic::and(
                    bool_wildcard(row.awaiting_race_ready, facts.awaiting_race_ready),
                    logic::and(
                        bool_wildcard(
                            row.is_valid_mux_ready_for_standby,
                            facts.is_valid_mux_ready_for_standby,
                        ),
                        bool_wildcard(
                            row.blocked_by_open_confirmation,
                            facts.blocked_by_open_confirmation,
                        ),
                    ),
                ),
            )
        },
    |facts, row| Ok(StandardMessageRouteOutcome {
        action: row.action.clone(),
    }),
);


zterm_chips_chain!(
    pub traversal_standard_message_route_chips, CompositeChip< TraversalSocketColdPolicy, StandardMessageRouteRequest, StandardMessageRouteOutcome, >,
    chain "traversal.standard_message_route", "traversal_standard_message_route_request", "traversal_standard_message_route_outcome",
    stages [
        ("classify_standard_message_facts", "traversal_standard_message_route_request", "classified_standard_message_facts", chip_classify_standard_message),
        ("decide_standard_message_action", "classified_standard_message_facts", "traversal_standard_message_route_outcome", chip_decide_standard_message),
    ],
);

// ---------------------------------------------------------------------------
// 7. Standby & race control gate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandbyControlGateRow {
    pub op: String,
    pub has_standby_host_id: bool,
    #[serde(default)]
    pub has_pending_settle: Option<bool>,
    #[serde(default)]
    pub is_stage_open: Option<bool>,
    #[serde(default)]
    pub closed_by_client: Option<bool>,
    #[serde(default)]
    pub has_standby_routes: Option<bool>,
    pub allowed: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandbyControlGateHotInput {
    #[serde(default)]
    pub op: String,
    #[serde(default)]
    pub has_standby_host_id: bool,
    #[serde(default)]
    pub has_pending_settle: bool,
    #[serde(default)]
    pub is_stage_open: bool,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub has_standby_routes: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandbyControlGateRequest {
    #[serde(default)]
    pub table: Vec<StandbyControlGateRow>,
    pub input: StandbyControlGateHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandbyControlGateOutcome {
    pub allowed: bool,
}

#[derive(Debug, Clone)]
struct StandbyControlFacts {
    table: Vec<StandbyControlGateRow>,
    op: String,
    has_standby_host_id: bool,
    has_pending_settle: bool,
    is_stage_open: bool,
    closed_by_client: bool,
    has_standby_routes: bool,
}

fn chip_classify_standby_control(
    _: &TraversalSocketColdPolicy,
    input: StandbyControlGateRequest,
) -> Result<StandbyControlFacts, String> {
    let hot = input.input;
    Ok(StandbyControlFacts {
        table: input.table,
        op: hot.op,
        has_standby_host_id: hot.has_standby_host_id,
        has_pending_settle: hot.has_pending_settle,
        is_stage_open: hot.is_stage_open,
        closed_by_client: hot.closed_by_client,
        has_standby_routes: hot.has_standby_routes,
    })
}

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_standby_control,
    StandbyControlFacts,
    StandbyControlGateOutcome,
    "standby control gate table has no matching row",
    |facts, row| {
            logic::and(
                cmp::eq(row.op.as_str(), facts.op.as_str()),
                logic::and(
                    cmp::eq(row.has_standby_host_id, facts.has_standby_host_id),
                    logic::and(
                        bool_wildcard(row.has_pending_settle, facts.has_pending_settle),
                        logic::and(
                            bool_wildcard(row.is_stage_open, facts.is_stage_open),
                            logic::and(
                                bool_wildcard(row.closed_by_client, facts.closed_by_client),
                                bool_wildcard(row.has_standby_routes, facts.has_standby_routes),
                            ),
                        ),
                    ),
                ),
            )
        },
    |facts, row| Ok(StandbyControlGateOutcome {
        allowed: row.allowed,
    }),
);


zterm_chips_chain!(
    pub traversal_standby_control_gate_chips, CompositeChip< TraversalSocketColdPolicy, StandbyControlGateRequest, StandbyControlGateOutcome, >,
    chain "traversal.standby_control_gate", "traversal_standby_control_gate_request", "traversal_standby_control_gate_outcome",
    stages [
        ("normalize_standby_control_facts", "traversal_standby_control_gate_request", "normalized_standby_control_facts", chip_classify_standby_control),
        ("decide_standby_control_gate", "normalized_standby_control_facts", "traversal_standby_control_gate_outcome", chip_decide_standby_control),
    ],
);

// ---------------------------------------------------------------------------
// 8. Race fallback flush & confirmation promotion gate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceFallbackGateRow {
    pub phase: String,
    pub eligible: bool,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceFallbackGateHotInput {
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub has_race_hello: bool,
    #[serde(default)]
    pub winner_settled: bool,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub has_attempt: bool,
    #[serde(default)]
    pub attempt_settled: bool,
    #[serde(default)]
    pub attempt_advanced: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceFallbackGateRequest {
    #[serde(default)]
    pub table: Vec<RaceFallbackGateRow>,
    pub input: RaceFallbackGateHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaceFallbackGateOutcome {
    pub action: String,
}

#[derive(Debug, Clone)]
struct RaceFallbackFacts {
    table: Vec<RaceFallbackGateRow>,
    phase: String,
    eligible: bool,
}

fn chip_classify_race_fallback(
    _: &TraversalSocketColdPolicy,
    input: RaceFallbackGateRequest,
) -> Result<RaceFallbackFacts, String> {
    let hot = input.input;
    let flush_eligible = logic::and(
        hot.has_race_hello,
        logic::and(!hot.winner_settled, !hot.closed_by_client),
    );
    let attempt_eligible = logic::and(
        hot.has_attempt,
        logic::and(
            !hot.attempt_settled,
            logic::and(!hot.attempt_advanced, !hot.closed_by_client),
        ),
    );
    let eligible = mux::mux2_lazy(cmp::eq(hot.phase.as_str(), "flush-batch"), (), |_| flush_eligible, |_| attempt_eligible);
    Ok(RaceFallbackFacts {
        table: input.table,
        phase: hot.phase,
        eligible,
    })
}

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_race_fallback,
    RaceFallbackFacts,
    RaceFallbackGateOutcome,
    "race fallback gate table has no matching row",
    |facts, row| {
            logic::and(
                cmp::eq(row.phase.as_str(), facts.phase.as_str()),
                cmp::eq(row.eligible, facts.eligible),
            )
        },
    |facts, row| Ok(RaceFallbackGateOutcome {
        action: row.action.clone(),
    }),
);


zterm_chips_chain!(
    pub traversal_race_fallback_gate_chips, CompositeChip< TraversalSocketColdPolicy, RaceFallbackGateRequest, RaceFallbackGateOutcome, >,
    chain "traversal.race_fallback_gate", "traversal_race_fallback_gate_request", "traversal_race_fallback_gate_outcome",
    stages [
        ("classify_race_fallback_eligibility", "traversal_race_fallback_gate_request", "classified_race_fallback_eligibility", chip_classify_race_fallback),
        ("decide_race_fallback_action", "classified_race_fallback_eligibility", "traversal_race_fallback_gate_outcome", chip_decide_race_fallback),
    ],
);

// ---------------------------------------------------------------------------
// 9. Initial attempt lifecycle event route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialEventRouteRow {
    pub event_kind: String,
    #[serde(default)]
    pub is_committed: Option<bool>,
    #[serde(default)]
    pub is_blocked: Option<bool>,
    #[serde(default)]
    pub has_current: Option<bool>,
    #[serde(default)]
    pub is_current: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialEventRouteHotInput {
    #[serde(default)]
    pub event_kind: String,
    #[serde(default)]
    pub transaction_state: String,
    #[serde(default)]
    pub closed_by_client: bool,
    #[serde(default)]
    pub has_current: bool,
    #[serde(default)]
    pub is_current: bool,
    #[serde(default)]
    pub settled: bool,
    #[serde(default)]
    pub advanced: bool,
    #[serde(default)]
    pub invalidated: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialEventRouteRequest {
    #[serde(default)]
    pub table: Vec<InitialEventRouteRow>,
    pub input: InitialEventRouteHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialEventRouteOutcome {
    pub action: String,
}

#[derive(Debug, Clone)]
struct InitialEventFacts {
    table: Vec<InitialEventRouteRow>,
    event_kind: String,
    is_committed: bool,
    is_blocked: bool,
    has_current: bool,
    is_current: bool,
}

fn chip_classify_initial_event(
    _: &TraversalSocketColdPolicy,
    input: InitialEventRouteRequest,
) -> Result<InitialEventFacts, String> {
    let hot = input.input;
    let is_closed = cmp::eq(hot.transaction_state.as_str(), "closed");
    let onopen = cmp::eq(hot.event_kind.as_str(), "onopen");
    let onmessage = cmp::eq(hot.event_kind.as_str(), "onmessage");
    let onclose = cmp::eq(hot.event_kind.as_str(), "onclose");
    let onpath = cmp::eq(hot.event_kind.as_str(), "onpath");
    let is_blocked = logic::or(
        logic::and(onopen, logic::or(is_closed, hot.closed_by_client)),
        logic::or(
            logic::and(
                onmessage,
                logic::or(is_closed, logic::or(!hot.is_current, hot.advanced)),
            ),
            logic::or(
                logic::and(
                    onclose,
                    logic::or(is_closed, logic::or(hot.settled, hot.advanced)),
                ),
                logic::and(
                    onpath,
                    logic::or(
                        is_closed,
                        logic::or(
                            hot.closed_by_client,
                            logic::or(hot.invalidated, hot.advanced),
                        ),
                    ),
                ),
            ),
        ),
    );
    Ok(InitialEventFacts {
        table: input.table,
        event_kind: hot.event_kind,
        is_committed: cmp::eq(hot.transaction_state.as_str(), "committed"),
        is_blocked,
        has_current: hot.has_current,
        is_current: hot.is_current,
    })
}

typed_find_decide!(
    TraversalSocketColdPolicy,
    chip_decide_initial_event,
    InitialEventFacts,
    InitialEventRouteOutcome,
    "initial event route table has no matching row",
    |facts, row| {
            logic::and(
                cmp::eq(row.event_kind.as_str(), facts.event_kind.as_str()),
                logic::and(
                    bool_wildcard(row.is_committed, facts.is_committed),
                    logic::and(
                        bool_wildcard(row.is_blocked, facts.is_blocked),
                        logic::and(
                            bool_wildcard(row.has_current, facts.has_current),
                            bool_wildcard(row.is_current, facts.is_current),
                        ),
                    ),
                ),
            )
        },
    |facts, row| Ok(InitialEventRouteOutcome {
        action: row.action.clone(),
    }),
);


zterm_chips_chain!(
    pub traversal_initial_event_route_chips, CompositeChip< TraversalSocketColdPolicy, InitialEventRouteRequest, InitialEventRouteOutcome, >,
    chain "traversal.initial_event_route", "traversal_initial_event_route_request", "traversal_initial_event_route_outcome",
    stages [
        ("classify_initial_event_generation_guard", "traversal_initial_event_route_request", "classified_initial_event_facts", chip_classify_initial_event),
        ("decide_initial_event_action", "classified_initial_event_facts", "traversal_initial_event_route_outcome", chip_decide_initial_event),
    ],
);

#[cfg(test)]
#[path = "traversal_socket_tests_wave41_test.rs"]
mod tests_wave41;

#[cfg(test)]
#[path = "traversal_socket_tests_test.rs"]
mod tests;
