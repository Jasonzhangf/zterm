// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure mutually-exclusive workspace/right-rail panel policy chips
//! (`workspace_ui_shell.*`).
//!
//! Migrated from `packages/shared/src/fsm/workspace-ui-shell-fsm.ts`.
//! Zero IO: enabled-operation projection and guarded transition selection
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_NONE: &str = "NONE";
const STATE_PIP_COMPACT: &str = "PIP_COMPACT";

const NON_PIP_PANELS: &[&str] = &[
    STATE_NONE,
    "NETWORK_HUD",
    "QUALITY_MENU",
    "ROUTE_MENU",
    "CONTROL_CENTER",
    "DIAGNOSTICS",
    "APP_PICKER",
];

const OPEN_PANELS: &[&str] = &[
    "NETWORK_HUD",
    "QUALITY_MENU",
    "ROUTE_MENU",
    "CONTROL_CENTER",
    "DIAGNOSTICS",
    "APP_PICKER",
];

const NO_OPEN_PANEL_STATES: &[&str] = &[STATE_NONE, STATE_PIP_COMPACT];
const PIP_STATES: &[&str] = &[STATE_PIP_COMPACT];

const ACTION_REFUSE: u8 = 1;
const ACTION_OPEN_PANEL: u8 = 2;
const ACTION_TOGGLE_PANEL: u8 = 3;
const ACTION_CLOSE_PANEL: u8 = 4;
const ACTION_ENTER_PIP: u8 = 5;
const ACTION_EXIT_PIP: u8 = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkspaceUiShellEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub disabled_reason: &'static str,
}

impl WorkspaceUiShellEnabledOpRule {
    pub const fn new(op: &'static str, allowed_states: &'static [&'static str], disabled_reason: &'static str) -> Self {
        Self { op, allowed_states, disabled_reason }
    }
}

// @table:transitions object=WorkspaceUiShellEnabledOps module=zterm_network
pub const WORKSPACE_UI_SHELL_ENABLED_OPS_RULES: &[WorkspaceUiShellEnabledOpRule] = &[
    WorkspaceUiShellEnabledOpRule::new("openPanel", NON_PIP_PANELS, "panels disabled in PiP"),
    WorkspaceUiShellEnabledOpRule::new("togglePanel", NON_PIP_PANELS, "panels disabled in PiP"),
    WorkspaceUiShellEnabledOpRule::new("closePanel", OPEN_PANELS, "no open panel"),
    WorkspaceUiShellEnabledOpRule::new("enterPip", NON_PIP_PANELS, "already in PiP"),
    WorkspaceUiShellEnabledOpRule::new("exitPip", PIP_STATES, "not in PiP"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkspaceUiShellTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub action: u8,
    pub refusal: &'static str,
}

impl WorkspaceUiShellTransitionRule {
    pub const fn new(states: &'static [&'static str], op: &'static str, action: u8, refusal: &'static str) -> Self {
        Self { states, op, action, refusal }
    }
}

// @table:transitions object=WorkspaceUiShellTransitions module=zterm_network
pub const WORKSPACE_UI_SHELL_TRANSITION_RULES: &[WorkspaceUiShellTransitionRule] = &[
    WorkspaceUiShellTransitionRule::new(PIP_STATES, "OPEN_PANEL", ACTION_REFUSE, "cannot open panel in PiP"),
    WorkspaceUiShellTransitionRule::new(NON_PIP_PANELS, "OPEN_PANEL", ACTION_OPEN_PANEL, ""),
    WorkspaceUiShellTransitionRule::new(PIP_STATES, "TOGGLE_PANEL", ACTION_REFUSE, "cannot toggle panel in PiP"),
    WorkspaceUiShellTransitionRule::new(NON_PIP_PANELS, "TOGGLE_PANEL", ACTION_TOGGLE_PANEL, ""),
    WorkspaceUiShellTransitionRule::new(OPEN_PANELS, "CLOSE_PANEL", ACTION_CLOSE_PANEL, ""),
    WorkspaceUiShellTransitionRule::new(NO_OPEN_PANEL_STATES, "CLOSE_PANEL", ACTION_REFUSE, "no active panel to close"),
    WorkspaceUiShellTransitionRule::new(NON_PIP_PANELS, "ENTER_PIP", ACTION_ENTER_PIP, ""),
    WorkspaceUiShellTransitionRule::new(PIP_STATES, "ENTER_PIP", ACTION_REFUSE, "already in PiP"),
    WorkspaceUiShellTransitionRule::new(PIP_STATES, "EXIT_PIP", ACTION_EXIT_PIP, ""),
    WorkspaceUiShellTransitionRule::new(NON_PIP_PANELS, "EXIT_PIP", ACTION_REFUSE, "not in PiP"),
];

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceUiShellColdPolicy {
    pub enabled_ops: &'static [WorkspaceUiShellEnabledOpRule],
    pub transitions: &'static [WorkspaceUiShellTransitionRule],
}

pub const DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY: WorkspaceUiShellColdPolicy =
    WorkspaceUiShellColdPolicy {
        enabled_ops: WORKSPACE_UI_SHELL_ENABLED_OPS_RULES,
        transitions: WORKSPACE_UI_SHELL_TRANSITION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellMemory {
    pub state: String,
    pub active_panel: String,
    pub previous_panel: String,
    pub entered_state_at_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellEnabledOpsRequest {
    pub memory: WorkspaceUiShellMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceUiShellEnabledOpsOutcome {
    pub operations: Vec<WorkspaceUiShellEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub panel: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellTransitionRequest {
    pub memory: WorkspaceUiShellMemory,
    pub event: WorkspaceUiShellEventInput,
    pub ctx: WorkspaceUiShellEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkspaceUiShellTransitionFacts {
    pub memory: WorkspaceUiShellMemory,
    pub event: WorkspaceUiShellEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUiShellTransitionOutcome {
    pub memory: WorkspaceUiShellMemory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused_reason: Option<String>,
}

fn chip_prepare_enabled_ops(
    _cold: &WorkspaceUiShellColdPolicy,
    request: WorkspaceUiShellEnabledOpsRequest,
) -> Result<WorkspaceUiShellEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &WorkspaceUiShellColdPolicy,
    request: WorkspaceUiShellEnabledOpsRequest,
) -> Result<WorkspaceUiShellEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let enabled = rule.allowed_states.contains(&request.memory.state.as_str());
            WorkspaceUiShellEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( rule.disabled_reason.to_string()), |_| None),
            }
        })
        .collect();
    Ok(WorkspaceUiShellEnabledOpsOutcome { operations })
}

zterm_chips_typed!(
    pub workspace_ui_shell_enabled_ops_chips,
    CompositeChip< WorkspaceUiShellColdPolicy, WorkspaceUiShellEnabledOpsRequest, WorkspaceUiShellEnabledOpsOutcome, >,
    StaticChain::bind_chips(
        "workspace_ui_shell.fsm_enabled_ops",
        "workspace_ui_shell_enabled_ops_request",
        "workspace_ui_shell_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_workspace_ui_shell_enabled_ops",
                "workspace_ui_shell_enabled_ops_request",
                "workspace_ui_shell_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_workspace_ui_shell_enabled_ops",
                "workspace_ui_shell_enabled_ops_facts",
                "workspace_ui_shell_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
);

fn chip_prepare_transition(
    _cold: &WorkspaceUiShellColdPolicy,
    request: WorkspaceUiShellTransitionRequest,
) -> Result<WorkspaceUiShellTransitionFacts, String> {
    Ok(WorkspaceUiShellTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn reduce_transition(
    rule: &WorkspaceUiShellTransitionRule,
    facts: &WorkspaceUiShellTransitionFacts,
) -> WorkspaceUiShellTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let now_ms = facts.now_ms;
    let mut next = memory.clone();
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_OPEN_PANEL), (), |_| Some( {
        let panel = event
            .panel
            .clone()
            .unwrap_or(STATE_NONE.to_string());
        next.state = panel.clone();
        next.active_panel = panel;
        next.previous_panel = memory.active_panel.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_TOGGLE_PANEL), (), |_| Some( {
        let requested = event
            .panel
            .clone()
            .unwrap_or(STATE_NONE.to_string());
        let same_panel = cmp::eq(memory.active_panel.as_str(), requested.as_str());
        let toggled = mux::mux2_owned(same_panel, STATE_NONE.to_string(), requested);
        next.state = toggled.clone();
        next.active_panel = toggled;
        next.previous_panel = memory.active_panel.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CLOSE_PANEL), (), |_| Some( {
        next.state = STATE_NONE.to_string();
        next.active_panel = STATE_NONE.to_string();
        next.previous_panel = memory.active_panel.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_ENTER_PIP), (), |_| Some( {
        next.state = STATE_PIP_COMPACT.to_string();
        next.active_panel = STATE_PIP_COMPACT.to_string();
        next.previous_panel = memory.active_panel.clone();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_EXIT_PIP), (), |_| Some( {
        next.state = STATE_NONE.to_string();
        next.active_panel = STATE_NONE.to_string();
        next.previous_panel = STATE_PIP_COMPACT.to_string();
        next.entered_state_at_ms = now_ms;
    }), |_| None);

    let refused = is_action(ACTION_REFUSE);
    WorkspaceUiShellTransitionOutcome {
        memory: mux::mux2_owned(refused, memory.clone(), next),
        refused_reason: mux::mux2_lazy(refused, (), |_| Some( rule.refusal.to_string()), |_| None),
    }
}

fn chip_decide_transition(
    cold: &WorkspaceUiShellColdPolicy,
    facts: WorkspaceUiShellTransitionFacts,
) -> Result<WorkspaceUiShellTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.state.as_str();
    let matched = lut::lookup_unique(cold.transitions, |rule| {
        logic::and(rule.states.contains(&state), rule.op == event_type)
    });
    let outcome = mux::mux_result_lazy(
        matched,
        |rule| Ok(reduce_transition(rule, &facts)),
        |err| {
            mux::mux2_owned(
                err == "TABLE_NO_MATCH",
                Ok(WorkspaceUiShellTransitionOutcome {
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
    pub workspace_ui_shell_transition_chips,
    CompositeChip< WorkspaceUiShellColdPolicy, WorkspaceUiShellTransitionRequest, WorkspaceUiShellTransitionOutcome, >,
    StaticChain::bind_chips(
        "workspace_ui_shell.fsm_transition",
        "workspace_ui_shell_transition_request",
        "workspace_ui_shell_transition_outcome",
        [
            Chip::new(
                "prepare_workspace_ui_shell_transition",
                "workspace_ui_shell_transition_request",
                "workspace_ui_shell_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_workspace_ui_shell_transition",
                "workspace_ui_shell_transition_facts",
                "workspace_ui_shell_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(now_ms: f64) -> WorkspaceUiShellMemory {
        WorkspaceUiShellMemory {
            state: STATE_NONE.to_string(),
            active_panel: STATE_NONE.to_string(),
            previous_panel: STATE_NONE.to_string(),
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: WorkspaceUiShellMemory,
        event: WorkspaceUiShellEventInput,
        now_ms: f64,
    ) -> WorkspaceUiShellTransitionOutcome {
        workspace_ui_shell_transition_chips()
            .run(
                &DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
                WorkspaceUiShellTransitionRequest {
                    memory,
                    event,
                    ctx: WorkspaceUiShellEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str, panel: Option<&str>) -> WorkspaceUiShellEventInput {
        WorkspaceUiShellEventInput {
            event_type: event_type.to_string(),
            panel: panel.map(str::to_string),
        }
    }

    #[test]
    fn enabled_ops_reflect_open_panel_and_pip_locks() {
        let initial_memory = initial(100.0);
        let outcome = workspace_ui_shell_enabled_ops_chips()
            .run(
                &DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
                WorkspaceUiShellEnabledOpsRequest { memory: initial_memory },
            )
            .unwrap();
        let find = |ops: &WorkspaceUiShellEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&outcome, "openPanel").enabled);
        assert_eq!(find(&outcome, "closePanel").reason.as_deref(), Some("no open panel"));
        assert_eq!(find(&outcome, "exitPip").reason.as_deref(), Some("not in PiP"));

        let mut pip = initial(100.0);
        pip.state = STATE_PIP_COMPACT.to_string();
        pip.active_panel = STATE_PIP_COMPACT.to_string();
        let pip_ops = workspace_ui_shell_enabled_ops_chips()
            .run(
                &DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
                WorkspaceUiShellEnabledOpsRequest { memory: pip },
            )
            .unwrap();
        assert_eq!(find(&pip_ops, "openPanel").reason.as_deref(), Some("panels disabled in PiP"));
        assert_eq!(find(&pip_ops, "enterPip").reason.as_deref(), Some("already in PiP"));
        assert!(find(&pip_ops, "exitPip").enabled);
    }

    #[test]
    fn panels_are_mutually_exclusive_and_pip_refuses_panel_intents() {
        let toggled = run(initial(100.0), event("TOGGLE_PANEL", Some("DIAGNOSTICS")), 200.0);
        assert_eq!(toggled.memory.state, "DIAGNOSTICS");
        assert_eq!(toggled.memory.active_panel, "DIAGNOSTICS");
        assert_eq!(toggled.memory.previous_panel, "NONE");

        let toggled_off = run(toggled.memory.clone(), event("TOGGLE_PANEL", Some("DIAGNOSTICS")), 250.0);
        assert_eq!(toggled_off.memory.state, "NONE");
        assert_eq!(toggled_off.memory.active_panel, "NONE");
        assert_eq!(toggled_off.memory.previous_panel, "DIAGNOSTICS");

        let opened = run(toggled.memory.clone(), event("OPEN_PANEL", Some("CONTROL_CENTER")), 300.0);
        assert_eq!(opened.memory.state, "CONTROL_CENTER");
        assert_eq!(opened.memory.active_panel, "CONTROL_CENTER");
        assert_eq!(opened.memory.previous_panel, "DIAGNOSTICS");

        let pip = run(opened.memory.clone(), event("ENTER_PIP", None), 400.0);
        assert_eq!(pip.memory.state, STATE_PIP_COMPACT);
        assert_eq!(pip.memory.active_panel, STATE_PIP_COMPACT);
        assert_eq!(pip.memory.previous_panel, "CONTROL_CENTER");

        let blocked = run(pip.memory.clone(), event("OPEN_PANEL", Some("NETWORK_HUD")), 450.0);
        assert_eq!(blocked.refused_reason.as_deref(), Some("cannot open panel in PiP"));
        assert_eq!(blocked.memory, pip.memory);

        let exited = run(pip.memory.clone(), event("EXIT_PIP", None), 500.0);
        assert_eq!(exited.memory.state, "NONE");
        assert_eq!(exited.memory.active_panel, "NONE");
        assert_eq!(exited.memory.previous_panel, STATE_PIP_COMPACT);
    }

    #[test]
    fn close_panel_and_invalid_pip_intents_refuse_without_mutation() {
        let initial_memory = initial(100.0);
        let refused_close = run(initial_memory.clone(), event("CLOSE_PANEL", None), 200.0);
        assert_eq!(refused_close.refused_reason.as_deref(), Some("no active panel to close"));
        assert_eq!(refused_close.memory, initial_memory);

        let refused_exit = run(initial_memory.clone(), event("EXIT_PIP", None), 300.0);
        assert_eq!(refused_exit.refused_reason.as_deref(), Some("not in PiP"));
        assert_eq!(refused_exit.memory, initial_memory);

        let mut pip = initial(100.0);
        pip.state = STATE_PIP_COMPACT.to_string();
        pip.active_panel = STATE_PIP_COMPACT.to_string();
        let refused_enter = run(pip.clone(), event("ENTER_PIP", None), 400.0);
        assert_eq!(refused_enter.refused_reason.as_deref(), Some("already in PiP"));
        assert_eq!(refused_enter.memory, pip);

        let unknown = run(initial_memory.clone(), event("UNKNOWN_EVENT", None), 500.0);
        assert_eq!(
            unknown.refused_reason.as_deref(),
            Some("event UNKNOWN_EVENT refused in state NONE")
        );
        assert_eq!(unknown.memory, initial_memory);
    }
}
