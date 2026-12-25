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

// @table:transitions object=TerminalFollowScrollEnabledOps module=zterm_network
pub const TERMINAL_FOLLOW_SCROLL_ENABLED_OPS_RULES: &[TerminalFollowScrollEnabledOpRule] = &[
    TerminalFollowScrollEnabledOpRule::new("scrollToBottom", &[STATE_USER_READING], REASON_SCROLL_TO_BOTTOM),
    TerminalFollowScrollEnabledOpRule::new("enterReading", READING_ALLOWED_STATES, REASON_ENTER_READING),
    TerminalFollowScrollEnabledOpRule::new("beginLayoutSettle", SETTLE_ALLOWED_STATES, REASON_BEGIN_LAYOUT_SETTLE),
    TerminalFollowScrollEnabledOpRule::new("autoFollowOutput", FOLLOWING_STATES, REASON_AUTO_FOLLOW_OUTPUT),
];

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
// @table:transitions object=TerminalFollowScrollTransitions module=zterm_network
pub const TERMINAL_FOLLOW_SCROLL_TRANSITION_RULES: &[TerminalFollowScrollTransitionRule] = &[
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "USER_SCROLL_UP", ACTION_USER_SCROLL_UP),
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "USER_SCROLL_TO_BOTTOM", ACTION_USER_SCROLL_TO_BOTTOM),
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "PROGRAMMATIC_SCROLL_START", ACTION_PROGRAMMATIC_SCROLL_START),
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "PROGRAMMATIC_SCROLL_END", ACTION_SCROLL_END),
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "LAYOUT_SETTLE_END", ACTION_SCROLL_END),
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "LAYOUT_SETTLE_START", ACTION_LAYOUT_SETTLE_START),
    TerminalFollowScrollTransitionRule::new(FOLLOWING_STATES, "OUTPUT_APPENDED", ACTION_OUTPUT_APPENDED_FOLLOW),
    TerminalFollowScrollTransitionRule::new(ALL_STATES, "OUTPUT_APPENDED", ACTION_OUTPUT_APPENDED_PRESERVE),
];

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

zterm_chips_typed!(
    pub terminal_follow_scroll_enabled_ops_chips,
    CompositeChip< TerminalFollowScrollColdPolicy, TerminalFollowScrollEnabledOpsRequest, TerminalFollowScrollEnabledOpsOutcome, >,
    StaticChain::bind_chips(
        "terminal_follow_scroll.fsm_enabled_ops",
        "terminal_follow_scroll_enabled_ops_request",
        "terminal_follow_scroll_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_terminal_follow_scroll_enabled_ops",
                "terminal_follow_scroll_enabled_ops_request",
                "terminal_follow_scroll_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_terminal_follow_scroll_enabled_ops",
                "terminal_follow_scroll_enabled_ops_facts",
                "terminal_follow_scroll_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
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

zterm_chips_typed!(
    pub terminal_follow_scroll_transition_chips,
    CompositeChip< TerminalFollowScrollColdPolicy, TerminalFollowScrollTransitionRequest, TerminalFollowScrollTransitionOutcome, >,
    StaticChain::bind_chips(
        "terminal_follow_scroll.fsm_transition",
        "terminal_follow_scroll_transition_request",
        "terminal_follow_scroll_transition_outcome",
        [
            Chip::new(
                "prepare_terminal_follow_scroll_transition",
                "terminal_follow_scroll_transition_request",
                "terminal_follow_scroll_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_terminal_follow_scroll_transition",
                "terminal_follow_scroll_transition_facts",
                "terminal_follow_scroll_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(now_ms: f64) -> TerminalFollowScrollMemory {
        TerminalFollowScrollMemory {
            state: STATE_FOLLOWING_BOTTOM.to_string(),
            render_bottom_index: 0.0,
            total_lines: 0.0,
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: TerminalFollowScrollMemory,
        event: TerminalFollowScrollEventInput,
        now_ms: f64,
    ) -> TerminalFollowScrollTransitionOutcome {
        terminal_follow_scroll_transition_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollTransitionRequest {
                    memory,
                    event,
                    ctx: TerminalFollowScrollEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(
        event_type: &str,
        render_bottom_index: Option<f64>,
        total_lines: Option<f64>,
        at_bottom: Option<bool>,
    ) -> TerminalFollowScrollEventInput {
        TerminalFollowScrollEventInput {
            event_type: event_type.to_string(),
            render_bottom_index,
            total_lines,
            at_bottom,
        }
    }

    #[test]
    fn enabled_ops_follow_reading_and_settle_guards() {
        let initial_memory = initial(100.0);
        let outcome = terminal_follow_scroll_enabled_ops_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollEnabledOpsRequest { memory: initial_memory },
            )
            .unwrap();
        let find = |ops: &TerminalFollowScrollEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&outcome, "autoFollowOutput").enabled);
        assert_eq!(
            find(&outcome, "scrollToBottom").reason.as_deref(),
            Some("already following or settling (FOLLOWING_BOTTOM)")
        );

        let mut reading = initial(100.0);
        reading.state = STATE_USER_READING.to_string();
        let reading_ops = terminal_follow_scroll_enabled_ops_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollEnabledOpsRequest { memory: reading },
            )
            .unwrap();
        assert!(find(&reading_ops, "scrollToBottom").enabled);
        assert_eq!(
            find(&reading_ops, "autoFollowOutput").reason.as_deref(),
            Some("auto-follow paused in USER_READING")
        );

        let mut settling = initial(100.0);
        settling.state = STATE_LAYOUT_SETTLING.to_string();
        let settling_ops = terminal_follow_scroll_enabled_ops_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollEnabledOpsRequest { memory: settling },
            )
            .unwrap();
        assert_eq!(
            find(&settling_ops, "enterReading").reason.as_deref(),
            Some("scroll locked in LAYOUT_SETTLING")
        );
        assert_eq!(
            find(&settling_ops, "beginLayoutSettle").reason.as_deref(),
            Some("already settling")
        );
    }

    #[test]
    fn reading_output_does_not_yank_viewport_and_user_can_return_to_bottom() {
        let followed = run(initial(100.0), event("OUTPUT_APPENDED", None, Some(100.0), None), 200.0);
        assert_eq!(followed.memory.render_bottom_index, 100.0);
        assert_eq!(followed.memory.total_lines, 100.0);

        let reading = run(
            followed.memory.clone(),
            event("USER_SCROLL_UP", Some(60.0), Some(100.0), None),
            300.0,
        );
        assert_eq!(reading.memory.state, STATE_USER_READING);
        assert_eq!(reading.memory.render_bottom_index, 60.0);
        assert_eq!(reading.memory.entered_state_at_ms, 300.0);

        let output = run(
            reading.memory.clone(),
            event("OUTPUT_APPENDED", None, Some(120.0), None),
            400.0,
        );
        assert_eq!(output.memory.state, STATE_USER_READING);
        assert_eq!(output.memory.render_bottom_index, 60.0);
        assert_eq!(output.memory.total_lines, 120.0);
        assert_eq!(output.memory.entered_state_at_ms, 300.0);

        let bottom = run(
            output.memory.clone(),
            event("USER_SCROLL_TO_BOTTOM", None, Some(120.0), None),
            500.0,
        );
        assert_eq!(bottom.memory.state, STATE_FOLLOWING_BOTTOM);
        assert_eq!(bottom.memory.render_bottom_index, 120.0);
        assert_eq!(bottom.memory.entered_state_at_ms, 500.0);
    }

    #[test]
    fn programmatic_and_layout_settles_resolve_follow_or_reading_by_at_bottom() {
        let started = run(initial(100.0), event("PROGRAMMATIC_SCROLL_START", None, None, None), 200.0);
        assert_eq!(started.memory.state, STATE_PROGRAMMATIC_SCROLLING);
        assert_eq!(started.memory.render_bottom_index, 0.0);

        let ended_at_bottom = run(
            started.memory.clone(),
            event("PROGRAMMATIC_SCROLL_END", Some(50.0), Some(50.0), Some(true)),
            300.0,
        );
        assert_eq!(ended_at_bottom.memory.state, STATE_FOLLOWING_BOTTOM);
        assert_eq!(ended_at_bottom.memory.render_bottom_index, 50.0);

        let settling = run(
            ended_at_bottom.memory.clone(),
            event("LAYOUT_SETTLE_START", None, None, None),
            350.0,
        );
        assert_eq!(settling.memory.state, STATE_LAYOUT_SETTLING);

        let ended_reading = run(
            settling.memory.clone(),
            event("LAYOUT_SETTLE_END", Some(42.0), Some(60.0), Some(false)),
            400.0,
        );
        assert_eq!(ended_reading.memory.state, STATE_USER_READING);
        assert_eq!(ended_reading.memory.render_bottom_index, 42.0);
        assert_eq!(ended_reading.memory.total_lines, 60.0);

        let unknown = run(
            ended_reading.memory.clone(),
            event("UNKNOWN_SCROLL_EVENT", None, None, None),
            450.0,
        );
        assert_eq!(
            unknown.refused_reason.as_deref(),
            Some("event UNKNOWN_SCROLL_EVENT refused in state USER_READING")
        );
        assert_eq!(unknown.memory, ended_reading.memory);
    }
}
