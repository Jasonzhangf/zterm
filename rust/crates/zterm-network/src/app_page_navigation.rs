// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure top-level client page navigation policy chips (`app_page_nav.*`).
//!
//! Migrated from `packages/shared/src/fsm/app-page-navigation-fsm.ts`.
//! Zero IO: enabled-operation projection and guarded transition selection
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

include!("generated/app_page_navigation_tables.rs");
use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_CONNECTIONS: &str = "CONNECTIONS";
const STATE_TERMINAL: &str = "TERMINAL";
const STATE_STREAM: &str = "STREAM";
const STATE_SETTINGS: &str = "SETTINGS";
const STATE_CONNECTION_PROPERTIES: &str = "CONNECTION_PROPERTIES";

const OPS_FROM_CONNECTIONS: &[&str] = &[STATE_CONNECTIONS];
const OPS_FROM_HOME_OR_TERMINAL: &[&str] = &[STATE_CONNECTIONS, STATE_TERMINAL];
const OPS_FROM_STREAM: &[&str] = &[STATE_STREAM];
const OPS_FROM_CONNECTIONS_TERMINAL_STREAM: &[&str] =
    &[STATE_CONNECTIONS, STATE_TERMINAL, STATE_STREAM];
const OPS_FROM_NON_HOME: &[&str] = &[
    STATE_TERMINAL,
    STATE_STREAM,
    STATE_SETTINGS,
    STATE_CONNECTION_PROPERTIES,
];

const REASON_OPEN_TUI: u8 = 0;
const REASON_OPEN_STREAM: u8 = 1;
const REASON_OPEN_SETTINGS: u8 = 2;
const REASON_OPEN_HOST_PROPS: u8 = 3;
const REASON_NOT_STREAM: u8 = 4;
const REASON_ALREADY_HOME: u8 = 5;

const GUARD_NONE: u8 = 0;
const GUARD_HAS_SESSION_ID: u8 = 1;
const GUARD_IMPLICIT_SWITCH: u8 = 2;
const GUARD_HAS_STREAM_ID: u8 = 3;
const GUARD_EXPLICIT_SWITCH: u8 = 4;

const ACTION_OPEN_TUI_SESSION: u8 = 1;
const ACTION_OPEN_STREAM: u8 = 2;
const ACTION_CLOSE_STREAM: u8 = 3;
const ACTION_REFUSE: u8 = 4;
const ACTION_SWITCH_TO_TUI: u8 = 5;
const ACTION_OPEN_SETTINGS: u8 = 6;
const ACTION_OPEN_HOST_PROPS: u8 = 7;
const ACTION_BACK_TO_HOME: u8 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppPageNavEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub reason: u8,
}

impl AppPageNavEnabledOpRule {
    pub const fn new(op: &'static str, allowed_states: &'static [&'static str], reason: u8) -> Self {
        Self { op, allowed_states, reason }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppPageNavTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub to: &'static str,
    pub action: u8,
    pub refusal: &'static str,
}

impl AppPageNavTransitionRule {
    pub const fn new(states: &'static [&'static str], op: &'static str, guard: u8, to: &'static str, action: u8, refusal: &'static str) -> Self {
        Self { states, op, guard, to, action, refusal }
    }
}

// Guard codes: 0 none, 1 non-empty sessionId, 2 implicit switch, 3 explicit switch.

#[derive(Debug, Clone, Copy)]
pub struct AppPageNavColdPolicy {
    pub enabled_ops: &'static [AppPageNavEnabledOpRule],
    pub transitions: &'static [AppPageNavTransitionRule],
}

pub const DEFAULT_APP_PAGE_NAV_COLD_POLICY: AppPageNavColdPolicy = AppPageNavColdPolicy {
    enabled_ops: APP_PAGE_NAV_ENABLED_OPS_RULES,
    transitions: APP_PAGE_NAV_TRANSITION_RULES,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavMemory {
    pub state: String,
    pub active_tui_session_id: Option<String>,
    pub active_stream_session_id: Option<String>,
    pub editing_host_id: Option<String>,
    pub previous_state: String,
    pub entered_state_at_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavEnabledOpsRequest {
    pub memory: AppPageNavMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppPageNavEnabledOpsOutcome {
    pub operations: Vec<AppPageNavEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub stream_session_id: Option<String>,
    #[serde(default)]
    pub host_id: Option<String>,
    #[serde(default)]
    pub explicit_user_intent: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavTransitionRequest {
    pub memory: AppPageNavMemory,
    pub event: AppPageNavEventInput,
    pub ctx: AppPageNavEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AppPageNavTransitionFacts {
    pub memory: AppPageNavMemory,
    pub event: AppPageNavEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPageNavTransitionOutcome {
    pub memory: AppPageNavMemory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused_reason: Option<String>,
}

fn has_non_empty_text(value: Option<&String>) -> bool {
    value.is_some_and(|text| !text.trim().is_empty())
}

fn reason_for_op(kind: u8, state: &str) -> String {
    mux::mux_opt_lazy(mux::mux2_lazy((kind == REASON_OPEN_TUI), (), |_| Some( format!("cannot open TUI directly from {state}")), |_| None)
        .or(mux::mux2_lazy((kind == REASON_OPEN_STREAM), (), |_| Some( format!("cannot open stream from {state}")), |_| None))
        .or(mux::mux2_lazy((kind == REASON_OPEN_SETTINGS), (), |_| Some( format!("settings unavailable in {state}")), |_| None)), |value| Some(value), || {
            mux::mux2_lazy((kind == REASON_OPEN_HOST_PROPS), (), |_| Some( format!("host editor only opens from CONNECTIONS ({state})")), |_| None)
        })
        .or(mux::mux2_lazy((kind == REASON_NOT_STREAM), (), |_| Some( "not in STREAM".to_string()), |_| None))
        .or(mux::mux2_lazy((kind == REASON_ALREADY_HOME), (), |_| Some( "already on CONNECTIONS".to_string()), |_| None))
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &AppPageNavColdPolicy,
    request: AppPageNavEnabledOpsRequest,
) -> Result<AppPageNavEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &AppPageNavColdPolicy,
    request: AppPageNavEnabledOpsRequest,
) -> Result<AppPageNavEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let enabled = rule.allowed_states.contains(&request.memory.state.as_str());
            AppPageNavEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( reason_for_op(rule.reason, &request.memory.state)), |_| None),
            }
        })
        .collect();
    Ok(AppPageNavEnabledOpsOutcome { operations })
}

zterm_chips_chain!(
    pub app_page_nav_enabled_ops_chips, CompositeChip< AppPageNavColdPolicy, AppPageNavEnabledOpsRequest, AppPageNavEnabledOpsOutcome, >,
    chain "app_page_nav.fsm_enabled_ops", "app_page_nav_enabled_ops_request", "app_page_nav_enabled_ops_outcome",
    stages [
        ("prepare_app_page_nav_enabled_ops", "app_page_nav_enabled_ops_request", "app_page_nav_enabled_ops_facts", chip_prepare_enabled_ops),
        ("decide_app_page_nav_enabled_ops", "app_page_nav_enabled_ops_facts", "app_page_nav_enabled_ops_outcome", chip_decide_enabled_ops),
    ],
);

fn chip_prepare_transition(
    _cold: &AppPageNavColdPolicy,
    request: AppPageNavTransitionRequest,
) -> Result<AppPageNavTransitionFacts, String> {
    Ok(AppPageNavTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn transition_guard_ok(
    kind: u8,
    event: &AppPageNavEventInput,
) -> bool {
    let explicit = event.explicit_user_intent.unwrap_or(false);
    logic::or(
        kind == GUARD_NONE,
        logic::or(
            logic::and(kind == GUARD_HAS_SESSION_ID, has_non_empty_text(event.session_id.as_ref())),
            logic::or(
                logic::and(kind == GUARD_HAS_STREAM_ID, has_non_empty_text(event.stream_session_id.as_ref())),
                logic::or(
                    logic::and(kind == GUARD_IMPLICIT_SWITCH, logic::not(explicit)),
                    logic::and(
                        kind == GUARD_EXPLICIT_SWITCH,
                        logic::and(explicit, has_non_empty_text(event.session_id.as_ref())),
                    ),
                ),
            ),
        ),
    )
}

fn reduce_transition(
    rule: &AppPageNavTransitionRule,
    facts: &AppPageNavTransitionFacts,
) -> AppPageNavTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let now_ms = facts.now_ms;
    let mut next = memory.clone();
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_OPEN_TUI_SESSION), (), |_| Some( {
        next.state = rule.to.to_string();
        next.active_tui_session_id = event.session_id.clone();
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_OPEN_STREAM), (), |_| Some( {
        next.state = rule.to.to_string();
        next.active_stream_session_id = event.stream_session_id.clone();
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CLOSE_STREAM), (), |_| Some( {
        next.state = rule.to.to_string();
        next.active_stream_session_id = None;
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_SWITCH_TO_TUI), (), |_| Some( {
        next.state = rule.to.to_string();
        next.active_stream_session_id = None;
        next.active_tui_session_id = event.session_id.clone();
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_OPEN_SETTINGS), (), |_| Some( {
        next.state = rule.to.to_string();
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_OPEN_HOST_PROPS), (), |_| Some( {
        next.state = rule.to.to_string();
        next.editing_host_id = event.host_id.clone();
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_BACK_TO_HOME), (), |_| Some( {
        let from_stream = cmp::eq(memory.state.as_str(), STATE_STREAM);
        next.state = rule.to.to_string();
        next.active_stream_session_id =
            mux::mux2_owned(from_stream, None, memory.active_stream_session_id.clone());
        next.editing_host_id = None;
        next.previous_state = memory.state.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);

    let refused = is_action(ACTION_REFUSE);
    AppPageNavTransitionOutcome {
        memory: mux::mux2_owned(refused, memory.clone(), next),
        refused_reason: mux::mux2_lazy(refused, (), |_| Some( rule.refusal.to_string()), |_| None),
    }
}

fn chip_decide_transition(
    cold: &AppPageNavColdPolicy,
    facts: AppPageNavTransitionFacts,
) -> Result<AppPageNavTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.state.as_str();
    let matched = lut::lookup_unique(cold.transitions, |rule| {
        logic::and3(
            rule.states.contains(&state),
            rule.op == event_type,
            transition_guard_ok(rule.guard, &facts.event),
        )
    });
    let outcome = mux::mux_result_lazy(
        matched,
        |rule| Ok(reduce_transition(rule, &facts)),
        |err| {
            mux::mux2_owned(
                err == "TABLE_NO_MATCH",
                Ok(AppPageNavTransitionOutcome {
                    memory: facts.memory.clone(),
                    refused_reason: Some(format!(
                        "event {} refused in state {}",
                        facts.event.event_type, facts.memory.state
                    )),
                }),
                Err(err),
            )
        },
    )
    .map_err(str::to_string)?;
    Ok(outcome)
}

zterm_chips_chain!(
    pub app_page_nav_transition_chips, CompositeChip< AppPageNavColdPolicy, AppPageNavTransitionRequest, AppPageNavTransitionOutcome, >,
    chain "app_page_nav.fsm_transition", "app_page_nav_transition_request", "app_page_nav_transition_outcome",
    stages [
        ("prepare_app_page_nav_transition", "app_page_nav_transition_request", "app_page_nav_transition_facts", chip_prepare_transition),
        ("decide_app_page_nav_transition", "app_page_nav_transition_facts", "app_page_nav_transition_outcome", chip_decide_transition),
    ],
);

#[cfg(test)]
#[path = "app_page_navigation_tests_test.rs"]
mod tests;
