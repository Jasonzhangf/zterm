// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure top-level client page navigation policy chips (`app_page_nav.*`).
//!
//! Migrated from `packages/shared/src/fsm/app-page-navigation-fsm.ts`.
//! Zero IO: enabled-operation projection and guarded transition selection
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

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

// @table:transitions object=AppPageNavEnabledOps module=zterm_network
pub const APP_PAGE_NAV_ENABLED_OPS_RULES: &[AppPageNavEnabledOpRule] = &[
    AppPageNavEnabledOpRule::new("openTuiSession", OPS_FROM_HOME_OR_TERMINAL, REASON_OPEN_TUI),
    AppPageNavEnabledOpRule::new("openStream", OPS_FROM_HOME_OR_TERMINAL, REASON_OPEN_STREAM),
    AppPageNavEnabledOpRule::new("openSettings", OPS_FROM_CONNECTIONS_TERMINAL_STREAM, REASON_OPEN_SETTINGS),
    AppPageNavEnabledOpRule::new("openHostProps", OPS_FROM_CONNECTIONS, REASON_OPEN_HOST_PROPS),
    AppPageNavEnabledOpRule::new("closeStream", OPS_FROM_STREAM, REASON_NOT_STREAM),
    AppPageNavEnabledOpRule::new("switchToTui", OPS_FROM_STREAM, REASON_NOT_STREAM),
    AppPageNavEnabledOpRule::new("backToHome", OPS_FROM_NON_HOME, REASON_ALREADY_HOME),
];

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
// @table:transitions object=AppPageNavTransitions module=zterm_network
pub const APP_PAGE_NAV_TRANSITION_RULES: &[AppPageNavTransitionRule] = &[
    AppPageNavTransitionRule::new(OPS_FROM_HOME_OR_TERMINAL, "OPEN_TUI_SESSION", GUARD_HAS_SESSION_ID, STATE_TERMINAL, ACTION_OPEN_TUI_SESSION, ""),
    AppPageNavTransitionRule::new(OPS_FROM_CONNECTIONS_TERMINAL_STREAM, "OPEN_STREAM", GUARD_HAS_STREAM_ID, STATE_STREAM, ACTION_OPEN_STREAM, ""),
    AppPageNavTransitionRule::new(OPS_FROM_STREAM, "CLOSE_STREAM", GUARD_NONE, STATE_CONNECTIONS, ACTION_CLOSE_STREAM, ""),
    AppPageNavTransitionRule::new(OPS_FROM_STREAM, "SWITCH_TO_TUI", GUARD_IMPLICIT_SWITCH, STATE_STREAM, ACTION_REFUSE, "implicit switch from STREAM to TUI is forbidden"),
    AppPageNavTransitionRule::new(OPS_FROM_STREAM, "SWITCH_TO_TUI", GUARD_EXPLICIT_SWITCH, STATE_TERMINAL, ACTION_SWITCH_TO_TUI, ""),
    AppPageNavTransitionRule::new(OPS_FROM_CONNECTIONS_TERMINAL_STREAM, "OPEN_SETTINGS", GUARD_NONE, STATE_SETTINGS, ACTION_OPEN_SETTINGS, ""),
    AppPageNavTransitionRule::new(OPS_FROM_CONNECTIONS, "OPEN_HOST_PROPS", GUARD_NONE, STATE_CONNECTION_PROPERTIES, ACTION_OPEN_HOST_PROPS, ""),
    AppPageNavTransitionRule::new(OPS_FROM_NON_HOME, "BACK_TO_HOME", GUARD_NONE, STATE_CONNECTIONS, ACTION_BACK_TO_HOME, ""),
];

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

zterm_chips_typed!(
    pub app_page_nav_enabled_ops_chips,
    CompositeChip< AppPageNavColdPolicy, AppPageNavEnabledOpsRequest, AppPageNavEnabledOpsOutcome, >,
    StaticChain::bind_chips(
        "app_page_nav.fsm_enabled_ops",
        "app_page_nav_enabled_ops_request",
        "app_page_nav_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_app_page_nav_enabled_ops",
                "app_page_nav_enabled_ops_request",
                "app_page_nav_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_app_page_nav_enabled_ops",
                "app_page_nav_enabled_ops_facts",
                "app_page_nav_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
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

zterm_chips_typed!(
    pub app_page_nav_transition_chips,
    CompositeChip< AppPageNavColdPolicy, AppPageNavTransitionRequest, AppPageNavTransitionOutcome, >,
    StaticChain::bind_chips(
        "app_page_nav.fsm_transition",
        "app_page_nav_transition_request",
        "app_page_nav_transition_outcome",
        [
            Chip::new(
                "prepare_app_page_nav_transition",
                "app_page_nav_transition_request",
                "app_page_nav_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_app_page_nav_transition",
                "app_page_nav_transition_facts",
                "app_page_nav_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(now_ms: f64) -> AppPageNavMemory {
        AppPageNavMemory {
            state: STATE_CONNECTIONS.to_string(),
            active_tui_session_id: None,
            active_stream_session_id: None,
            editing_host_id: None,
            previous_state: STATE_CONNECTIONS.to_string(),
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: AppPageNavMemory,
        event: AppPageNavEventInput,
        now_ms: f64,
    ) -> AppPageNavTransitionOutcome {
        app_page_nav_transition_chips()
            .run(
                &DEFAULT_APP_PAGE_NAV_COLD_POLICY,
                AppPageNavTransitionRequest {
                    memory,
                    event,
                    ctx: AppPageNavEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str) -> AppPageNavEventInput {
        AppPageNavEventInput {
            event_type: event_type.to_string(),
            session_id: None,
            stream_session_id: None,
            host_id: None,
            explicit_user_intent: None,
        }
    }

    #[test]
    fn enabled_ops_match_allowed_states_and_reasons() {
        let home = initial(100.0);
        let outcome = app_page_nav_enabled_ops_chips()
            .run(
                &DEFAULT_APP_PAGE_NAV_COLD_POLICY,
                AppPageNavEnabledOpsRequest { memory: home.clone() },
            )
            .unwrap();
        let find = |ops: &AppPageNavEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&outcome, "openStream").enabled);
        assert_eq!(find(&outcome, "closeStream").reason.as_deref(), Some("not in STREAM"));
        assert_eq!(find(&outcome, "backToHome").reason.as_deref(), Some("already on CONNECTIONS"));

        let mut stream = home;
        stream.state = STATE_STREAM.to_string();
        let stream_ops = app_page_nav_enabled_ops_chips()
            .run(
                &DEFAULT_APP_PAGE_NAV_COLD_POLICY,
                AppPageNavEnabledOpsRequest { memory: stream },
            )
            .unwrap();
        assert_eq!(
            find(&stream_ops, "openTuiSession").reason.as_deref(),
            Some("cannot open TUI directly from STREAM")
        );
        assert_eq!(
            find(&stream_ops, "openHostProps").reason.as_deref(),
            Some("host editor only opens from CONNECTIONS (STREAM)")
        );
        assert!(find(&stream_ops, "closeStream").enabled);
        assert!(find(&stream_ops, "switchToTui").enabled);
    }

    #[test]
    fn stream_launch_never_hijacks_tui_and_switch_requires_explicit_intent() {
        let mut open = event("OPEN_STREAM");
        open.stream_session_id = Some("stream-ctrl-1".to_string());
        let streamed = run(initial(100.0), open, 200.0);
        assert_eq!(streamed.refused_reason, None);
        assert_eq!(streamed.memory.state, STATE_STREAM);
        assert_eq!(streamed.memory.active_stream_session_id.as_deref(), Some("stream-ctrl-1"));
        assert_eq!(streamed.memory.active_tui_session_id, None);
        assert_eq!(streamed.memory.previous_state, STATE_CONNECTIONS);
        assert_eq!(streamed.memory.entered_state_at_ms, 200.0);

        let mut implicit = event("SWITCH_TO_TUI");
        implicit.session_id = Some("tui-1".to_string());
        implicit.explicit_user_intent = Some(false);
        let refused = run(streamed.memory.clone(), implicit, 300.0);
        assert_eq!(
            refused.refused_reason.as_deref(),
            Some("implicit switch from STREAM to TUI is forbidden")
        );
        assert_eq!(refused.memory, streamed.memory);

        let closed = run(streamed.memory.clone(), event("CLOSE_STREAM"), 400.0);
        assert_eq!(closed.memory.state, STATE_CONNECTIONS);
        assert_eq!(closed.memory.active_stream_session_id, None);
        assert_eq!(closed.memory.active_tui_session_id, None);

        let mut explicit = event("SWITCH_TO_TUI");
        explicit.session_id = Some("tui-1".to_string());
        explicit.explicit_user_intent = Some(true);
        let switched = run(streamed.memory.clone(), explicit, 500.0);
        assert_eq!(switched.memory.state, STATE_TERMINAL);
        assert_eq!(switched.memory.active_tui_session_id.as_deref(), Some("tui-1"));
        assert_eq!(switched.memory.active_stream_session_id, None);
        assert_eq!(switched.memory.previous_state, STATE_STREAM);
    }

    #[test]
    fn empty_ids_are_refused_and_back_home_preserves_expected_session_fields() {
        let open = event("OPEN_TUI_SESSION");
        let refused = run(initial(100.0), open, 200.0);
        assert_eq!(
            refused.refused_reason.as_deref(),
            Some("event OPEN_TUI_SESSION refused in state CONNECTIONS")
        );
        assert_eq!(refused.memory, initial(100.0));

        let mut terminal = initial(100.0);
        terminal.state = STATE_TERMINAL.to_string();
        terminal.active_tui_session_id = Some("tui-1".to_string());
        terminal.editing_host_id = Some("host-1".to_string());
        let home = run(terminal.clone(), event("BACK_TO_HOME"), 300.0);
        assert_eq!(home.memory.state, STATE_CONNECTIONS);
        assert_eq!(home.memory.active_tui_session_id.as_deref(), Some("tui-1"));
        assert_eq!(home.memory.editing_host_id, None);
        assert_eq!(home.memory.previous_state, STATE_TERMINAL);

        let mut stream = initial(100.0);
        stream.state = STATE_STREAM.to_string();
        stream.active_stream_session_id = Some("stream-1".to_string());
        stream.editing_host_id = Some("host-1".to_string());
        let home_from_stream = run(stream, event("BACK_TO_HOME"), 400.0);
        assert_eq!(home_from_stream.memory.state, STATE_CONNECTIONS);
        assert_eq!(home_from_stream.memory.active_stream_session_id, None);
        assert_eq!(home_from_stream.memory.editing_host_id, None);
    }
}
