// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure terminal renderer follow / reading scroll policy chips
//! (`terminal_follow_scroll.*`).
//!
//! Migrated from `packages/shared/src/fsm/terminal-follow-scroll-fsm.ts`.
//! Zero IO: enabled-operation projection and ordered transition selection
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`. Renderer ownership of follow / reading / renderBottomIndex
//! remains unchanged.

include!("generated/terminal_follow_scroll_tables.rs");
use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_FOLLOWING_BOTTOM: &str = "FOLLOWING_BOTTOM";
const STATE_USER_READING: &str = "USER_READING";
const STATE_PROGRAMMATIC_SCROLLING: &str = "PROGRAMMATIC_SCROLLING";
const STATE_LAYOUT_SETTLING: &str = "LAYOUT_SETTLING";

const ALL_STATES: &[&str] = &[
    STATE_FOLLOWING_BOTTOM,
    STATE_USER_READING,
    STATE_PROGRAMMATIC_SCROLLING,
    STATE_LAYOUT_SETTLING,
];

const FOLLOWING_STATES: &[&str] = &[STATE_FOLLOWING_BOTTOM];
const READING_ALLOWED_STATES: &[&str] = &[STATE_FOLLOWING_BOTTOM, STATE_USER_READING];
const SETTLE_ALLOWED_STATES: &[&str] = &[
    STATE_FOLLOWING_BOTTOM,
    STATE_USER_READING,
    STATE_PROGRAMMATIC_SCROLLING,
];

const REASON_SCROLL_TO_BOTTOM: u8 = 0;
const REASON_ENTER_READING: u8 = 1;
const REASON_BEGIN_LAYOUT_SETTLE: u8 = 2;
const REASON_AUTO_FOLLOW_OUTPUT: u8 = 3;

const ACTION_USER_SCROLL_UP: u8 = 1;
const ACTION_USER_SCROLL_TO_BOTTOM: u8 = 2;
const ACTION_PROGRAMMATIC_SCROLL_START: u8 = 3;
const ACTION_SCROLL_END: u8 = 4;
const ACTION_LAYOUT_SETTLE_START: u8 = 5;
const ACTION_OUTPUT_APPENDED_FOLLOW: u8 = 6;
const ACTION_OUTPUT_APPENDED_PRESERVE: u8 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalFollowScrollEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub reason: u8,
}

impl TerminalFollowScrollEnabledOpRule {
    pub const fn new(op: &'static str, allowed_states: &'static [&'static str], reason: u8) -> Self {
        Self { op, allowed_states, reason }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalFollowScrollTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub action: u8,
}

impl TerminalFollowScrollTransitionRule {
    pub const fn new(states: &'static [&'static str], op: &'static str, action: u8) -> Self {
        Self { states, op, action }
    }
}

// Ordered rules: FOLLOWING_BOTTOM output-append row precedes the wildcard row.

#[derive(Debug, Clone, Copy)]
pub struct TerminalFollowScrollColdPolicy {
    pub enabled_ops: &'static [TerminalFollowScrollEnabledOpRule],
    pub transitions: &'static [TerminalFollowScrollTransitionRule],
}

pub const DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY: TerminalFollowScrollColdPolicy =
    TerminalFollowScrollColdPolicy {
        enabled_ops: TERMINAL_FOLLOW_SCROLL_ENABLED_OPS_RULES,
        transitions: TERMINAL_FOLLOW_SCROLL_TRANSITION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollMemory {
    pub state: String,
    pub render_bottom_index: f64,
    pub total_lines: f64,
    pub entered_state_at_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollEnabledOpsRequest {
    pub memory: TerminalFollowScrollMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalFollowScrollEnabledOpsOutcome {
    pub operations: Vec<TerminalFollowScrollEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub render_bottom_index: Option<f64>,
    #[serde(default)]
    pub total_lines: Option<f64>,
    #[serde(default)]
    pub at_bottom: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollTransitionRequest {
    pub memory: TerminalFollowScrollMemory,
    pub event: TerminalFollowScrollEventInput,
    pub ctx: TerminalFollowScrollEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TerminalFollowScrollTransitionFacts {
    pub memory: TerminalFollowScrollMemory,
    pub event: TerminalFollowScrollEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFollowScrollTransitionOutcome {
    pub memory: TerminalFollowScrollMemory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused_reason: Option<String>,
}

fn reason_for_op(kind: u8, state: &str) -> String {
    mux::mux_opt_lazy(mux::mux2_lazy((kind == REASON_SCROLL_TO_BOTTOM), (), |_| Some( format!("already following or settling ({state})")), |_| None)
        .or(mux::mux2_lazy((kind == REASON_ENTER_READING), (), |_| Some( format!("scroll locked in {state}")), |_| None))
        .or(mux::mux2_lazy((kind == REASON_BEGIN_LAYOUT_SETTLE), (), |_| Some( "already settling".to_string()), |_| None)), |value| Some(value), || {
            mux::mux2_lazy((kind == REASON_AUTO_FOLLOW_OUTPUT), (), |_| Some( format!("auto-follow paused in {state}")), |_| None)
        })
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &TerminalFollowScrollColdPolicy,
    request: TerminalFollowScrollEnabledOpsRequest,
) -> Result<TerminalFollowScrollEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &TerminalFollowScrollColdPolicy,
    request: TerminalFollowScrollEnabledOpsRequest,
) -> Result<TerminalFollowScrollEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let enabled = rule.allowed_states.contains(&request.memory.state.as_str());
            TerminalFollowScrollEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( reason_for_op(rule.reason, &request.memory.state)), |_| None),
            }
        })
        .collect();
    Ok(TerminalFollowScrollEnabledOpsOutcome { operations })
}

zterm_chips_chain!(
    pub terminal_follow_scroll_enabled_ops_chips, CompositeChip< TerminalFollowScrollColdPolicy, TerminalFollowScrollEnabledOpsRequest, TerminalFollowScrollEnabledOpsOutcome, >,
    chain "terminal_follow_scroll.fsm_enabled_ops", "terminal_follow_scroll_enabled_ops_request", "terminal_follow_scroll_enabled_ops_outcome",
    stages [
        ("prepare_terminal_follow_scroll_enabled_ops", "terminal_follow_scroll_enabled_ops_request", "terminal_follow_scroll_enabled_ops_facts", chip_prepare_enabled_ops),
        ("decide_terminal_follow_scroll_enabled_ops", "terminal_follow_scroll_enabled_ops_facts", "terminal_follow_scroll_enabled_ops_outcome", chip_decide_enabled_ops),
    ],
);

fn chip_prepare_transition(
    _cold: &TerminalFollowScrollColdPolicy,
    request: TerminalFollowScrollTransitionRequest,
) -> Result<TerminalFollowScrollTransitionFacts, String> {
    Ok(TerminalFollowScrollTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn reduce_transition(
    rule: &TerminalFollowScrollTransitionRule,
    facts: &TerminalFollowScrollTransitionFacts,
) -> TerminalFollowScrollTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let now_ms = facts.now_ms;
    let mut next = memory.clone();
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_USER_SCROLL_UP), (), |_| Some( {
        next.state = STATE_USER_READING.to_string();
        next.render_bottom_index = event.render_bottom_index.unwrap_or(0.0);
        next.total_lines = event.total_lines.unwrap_or(0.0);
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_USER_SCROLL_TO_BOTTOM), (), |_| Some( {
        let total = event.total_lines.unwrap_or(0.0);
        next.state = STATE_FOLLOWING_BOTTOM.to_string();
        next.render_bottom_index = total;
        next.total_lines = total;
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_PROGRAMMATIC_SCROLL_START), (), |_| Some( {
        next.state = STATE_PROGRAMMATIC_SCROLLING.to_string();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_SCROLL_END), (), |_| Some( {
        let target = mux::mux2(
            event.at_bottom.unwrap_or(false),
            STATE_FOLLOWING_BOTTOM,
            STATE_USER_READING,
        );
        next.state = target.to_string();
        next.render_bottom_index = event.render_bottom_index.unwrap_or(0.0);
        next.total_lines = event.total_lines.unwrap_or(0.0);
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_LAYOUT_SETTLE_START), (), |_| Some( {
        next.state = STATE_LAYOUT_SETTLING.to_string();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_OUTPUT_APPENDED_FOLLOW), (), |_| Some( {
        let total = event.total_lines.unwrap_or(memory.total_lines);
        next.total_lines = total;
        next.render_bottom_index = total;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_OUTPUT_APPENDED_PRESERVE), (), |_| Some( {
        next.total_lines = event.total_lines.unwrap_or(memory.total_lines);
    }), |_| None);

    TerminalFollowScrollTransitionOutcome {
        memory: next,
        refused_reason: None,
    }
}

fn chip_decide_transition(
    cold: &TerminalFollowScrollColdPolicy,
    facts: TerminalFollowScrollTransitionFacts,
) -> Result<TerminalFollowScrollTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.state.as_str();
    let matched = lut::pla_ordered(
        cold.transitions,
        |rule| logic::and(rule.states.contains(&state), rule.op == event_type),
        |rule| Ok(*rule),
    );
    let outcome = mux::mux_result_lazy(
        matched,
        |rule| Ok(reduce_transition(&rule, &facts)),
        |err| {
            mux::mux2_owned(
                err == "TABLE_NO_MATCH",
                Ok(TerminalFollowScrollTransitionOutcome {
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
    pub terminal_follow_scroll_transition_chips, CompositeChip< TerminalFollowScrollColdPolicy, TerminalFollowScrollTransitionRequest, TerminalFollowScrollTransitionOutcome, >,
    chain "terminal_follow_scroll.fsm_transition", "terminal_follow_scroll_transition_request", "terminal_follow_scroll_transition_outcome",
    stages [
        ("prepare_terminal_follow_scroll_transition", "terminal_follow_scroll_transition_request", "terminal_follow_scroll_transition_facts", chip_prepare_transition),
        ("decide_terminal_follow_scroll_transition", "terminal_follow_scroll_transition_facts", "terminal_follow_scroll_transition_outcome", chip_decide_transition),
    ],
);

#[cfg(test)]
#[path = "terminal_follow_scroll_tests_test.rs"]
mod tests;
