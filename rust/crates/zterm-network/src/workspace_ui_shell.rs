// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure mutually-exclusive workspace/right-rail panel policy chips
//! (`workspace_ui_shell.*`).
//!
//! Migrated from `packages/shared/src/fsm/workspace-ui-shell-fsm.ts`.
//! Zero IO: enabled-operation projection and guarded transition selection
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

include!("generated/workspace_ui_shell_tables.rs");
use zterm_chip_wrapper::zterm_chips_chain;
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

zterm_chips_chain!(
    pub workspace_ui_shell_enabled_ops_chips, CompositeChip< WorkspaceUiShellColdPolicy, WorkspaceUiShellEnabledOpsRequest, WorkspaceUiShellEnabledOpsOutcome, >,
    chain "workspace_ui_shell.fsm_enabled_ops", "workspace_ui_shell_enabled_ops_request", "workspace_ui_shell_enabled_ops_outcome",
    stages [
        ("prepare_workspace_ui_shell_enabled_ops", "workspace_ui_shell_enabled_ops_request", "workspace_ui_shell_enabled_ops_facts", chip_prepare_enabled_ops),
        ("decide_workspace_ui_shell_enabled_ops", "workspace_ui_shell_enabled_ops_facts", "workspace_ui_shell_enabled_ops_outcome", chip_decide_enabled_ops),
    ],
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

zterm_chips_chain!(
    pub workspace_ui_shell_transition_chips, CompositeChip< WorkspaceUiShellColdPolicy, WorkspaceUiShellTransitionRequest, WorkspaceUiShellTransitionOutcome, >,
    chain "workspace_ui_shell.fsm_transition", "workspace_ui_shell_transition_request", "workspace_ui_shell_transition_outcome",
    stages [
        ("prepare_workspace_ui_shell_transition", "workspace_ui_shell_transition_request", "workspace_ui_shell_transition_facts", chip_prepare_transition),
        ("decide_workspace_ui_shell_transition", "workspace_ui_shell_transition_facts", "workspace_ui_shell_transition_outcome", chip_decide_transition),
    ],
);

#[cfg(test)]
#[path = "workspace_ui_shell_tests_test.rs"]
mod tests;
