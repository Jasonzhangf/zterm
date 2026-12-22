// @chip:circuit-pure
//! Pure viewport zoom/pan, IME lift, display-mode and PiP policy chips
//! (`viewport.zoom_pan_*`).
//!
//! Migrated from `packages/shared/src/fsm/viewport-zoom-pan-fsm.ts`.
//! Zero IO: enabled-operation projection, ordered guarded transition selection,
//! clamping, state resolution and memory reduction evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{arith, cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_FIT_WIDTH_CENTERED: &str = "FIT_WIDTH_CENTERED";
const STATE_FILL_CONTAINER: &str = "FILL_CONTAINER";
const STATE_ZOOMED_INTERACTIVE: &str = "ZOOMED_INTERACTIVE";
const STATE_IME_LIFTED: &str = "IME_LIFTED";
const STATE_PIP_LOCKED: &str = "PIP_LOCKED";

const ALL_STATES: &[&str] = &[
    STATE_FIT_WIDTH_CENTERED,
    STATE_FILL_CONTAINER,
    STATE_ZOOMED_INTERACTIVE,
    STATE_IME_LIFTED,
    STATE_PIP_LOCKED,
];

const NON_PIP_STATES: &[&str] = &[
    STATE_FIT_WIDTH_CENTERED,
    STATE_FILL_CONTAINER,
    STATE_ZOOMED_INTERACTIVE,
    STATE_IME_LIFTED,
];

const DISPLAY_MODE_FILL: &str = "fill";
const PAN_THRESHOLD: f64 = 1.01;

const EGUARD_NONE: u8 = 0;
const EGUARD_ZOOM_IN: u8 = 1;
const EGUARD_ZOOM_OUT: u8 = 2;
const EGUARD_CAN_PAN: u8 = 3;
const EGUARD_VIEWPORT_CHANGED: u8 = 4;

const REASON_ZOOM_IN: u8 = 0;
const REASON_ZOOM_OUT: u8 = 1;
const REASON_PAN: u8 = 2;
const REASON_RESET: u8 = 3;
const REASON_SWITCH_MODE: u8 = 4;

const TGUARD_NONE: u8 = 0;
const TGUARD_PIP_ACTIVE: u8 = 1;
const TGUARD_PAN_DISABLED: u8 = 2;

const ACTION_SET_PIP_LOCKED: u8 = 1;
const ACTION_SET_PIP_RESTORE: u8 = 2;
const ACTION_REFUSE: u8 = 3;
const ACTION_SET_DISPLAY_MODE: u8 = 4;
const ACTION_ZOOM_TO: u8 = 5;
const ACTION_PAN_BY: u8 = 6;
const ACTION_RESET_VIEWPORT: u8 = 7;
const ACTION_IME_LIFT_CHANGED: u8 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportZoomPanEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub guard: u8,
    pub reason: u8,
}

// @table:decisions object=ViewportZoomPanEnabledOps module=zterm_network
pub const VIEWPORT_ZOOM_PAN_ENABLED_OPS_RULES: &[ViewportZoomPanEnabledOpRule] = &[
    ViewportZoomPanEnabledOpRule { op: "zoomIn", allowed_states: NON_PIP_STATES, guard: EGUARD_ZOOM_IN, reason: REASON_ZOOM_IN },
    ViewportZoomPanEnabledOpRule { op: "zoomOut", allowed_states: NON_PIP_STATES, guard: EGUARD_ZOOM_OUT, reason: REASON_ZOOM_OUT },
    ViewportZoomPanEnabledOpRule { op: "pan", allowed_states: NON_PIP_STATES, guard: EGUARD_CAN_PAN, reason: REASON_PAN },
    ViewportZoomPanEnabledOpRule { op: "resetZoom", allowed_states: NON_PIP_STATES, guard: EGUARD_VIEWPORT_CHANGED, reason: REASON_RESET },
    ViewportZoomPanEnabledOpRule { op: "switchDisplayMode", allowed_states: NON_PIP_STATES, guard: EGUARD_NONE, reason: REASON_SWITCH_MODE },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportZoomPanTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub action: u8,
    pub refusal: &'static str,
}

// Ordered rules; refusal rows precede the general pan action.
// @table:decisions object=ViewportZoomPanTransitions module=zterm_network
pub const VIEWPORT_ZOOM_PAN_TRANSITION_RULES: &[ViewportZoomPanTransitionRule] = &[
    ViewportZoomPanTransitionRule { states: ALL_STATES, op: "SET_PIP", guard: TGUARD_PIP_ACTIVE, action: ACTION_SET_PIP_LOCKED, refusal: "" },
    ViewportZoomPanTransitionRule { states: ALL_STATES, op: "SET_PIP", guard: TGUARD_NONE, action: ACTION_SET_PIP_RESTORE, refusal: "" },
    ViewportZoomPanTransitionRule { states: &[STATE_PIP_LOCKED], op: "SET_DISPLAY_MODE", guard: TGUARD_NONE, action: ACTION_REFUSE, refusal: "viewport locked in PiP" },
    ViewportZoomPanTransitionRule { states: &[STATE_PIP_LOCKED], op: "ZOOM_TO", guard: TGUARD_NONE, action: ACTION_REFUSE, refusal: "viewport locked in PiP" },
    ViewportZoomPanTransitionRule { states: &[STATE_PIP_LOCKED], op: "PAN_BY", guard: TGUARD_NONE, action: ACTION_REFUSE, refusal: "viewport locked in PiP" },
    ViewportZoomPanTransitionRule { states: &[STATE_PIP_LOCKED], op: "RESET_VIEWPORT", guard: TGUARD_NONE, action: ACTION_REFUSE, refusal: "viewport locked in PiP" },
    ViewportZoomPanTransitionRule { states: &[STATE_PIP_LOCKED], op: "IME_LIFT_CHANGED", guard: TGUARD_NONE, action: ACTION_REFUSE, refusal: "viewport locked in PiP" },
    ViewportZoomPanTransitionRule { states: NON_PIP_STATES, op: "SET_DISPLAY_MODE", guard: TGUARD_NONE, action: ACTION_SET_DISPLAY_MODE, refusal: "" },
    ViewportZoomPanTransitionRule { states: NON_PIP_STATES, op: "ZOOM_TO", guard: TGUARD_NONE, action: ACTION_ZOOM_TO, refusal: "" },
    ViewportZoomPanTransitionRule { states: NON_PIP_STATES, op: "PAN_BY", guard: TGUARD_PAN_DISABLED, action: ACTION_REFUSE, refusal: "pan disabled at baseline fit" },
    ViewportZoomPanTransitionRule { states: NON_PIP_STATES, op: "PAN_BY", guard: TGUARD_NONE, action: ACTION_PAN_BY, refusal: "" },
    ViewportZoomPanTransitionRule { states: NON_PIP_STATES, op: "RESET_VIEWPORT", guard: TGUARD_NONE, action: ACTION_RESET_VIEWPORT, refusal: "" },
    ViewportZoomPanTransitionRule { states: NON_PIP_STATES, op: "IME_LIFT_CHANGED", guard: TGUARD_NONE, action: ACTION_IME_LIFT_CHANGED, refusal: "" },
];

#[derive(Debug, Clone, Copy)]
pub struct ViewportZoomPanColdPolicy {
    pub enabled_ops: &'static [ViewportZoomPanEnabledOpRule],
    pub transitions: &'static [ViewportZoomPanTransitionRule],
}

pub const DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY: ViewportZoomPanColdPolicy =
    ViewportZoomPanColdPolicy {
        enabled_ops: VIEWPORT_ZOOM_PAN_ENABLED_OPS_RULES,
        transitions: VIEWPORT_ZOOM_PAN_TRANSITION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanMemory {
    pub state: String,
    pub display_mode: String,
    pub scale: f64,
    pub min_scale: f64,
    pub max_scale: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub ime_lift_px: f64,
    pub entered_state_at_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanEnabledOpsRequest {
    pub memory: ViewportZoomPanMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ViewportZoomPanEnabledOpsOutcome {
    pub operations: Vec<ViewportZoomPanEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub pan_x: Option<f64>,
    #[serde(default)]
    pub pan_y: Option<f64>,
    #[serde(default)]
    pub delta_x: Option<f64>,
    #[serde(default)]
    pub delta_y: Option<f64>,
    #[serde(default)]
    pub max_pan_x: Option<f64>,
    #[serde(default)]
    pub max_pan_y: Option<f64>,
    #[serde(default)]
    pub ime_lift_px: Option<f64>,
    #[serde(default)]
    pub active: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanTransitionRequest {
    pub memory: ViewportZoomPanMemory,
    pub event: ViewportZoomPanEventInput,
    pub ctx: ViewportZoomPanEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ViewportZoomPanTransitionFacts {
    pub memory: ViewportZoomPanMemory,
    pub event: ViewportZoomPanEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportZoomPanTransitionOutcome {
    pub memory: ViewportZoomPanMemory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused_reason: Option<String>,
}

fn clamp_f64(value: f64, min: f64, max: f64) -> f64 {
    arith::clamp_f64(value, min, max)
}

fn resolve_base_state(display_mode: &str, scale: f64, ime_lift_px: f64) -> String {
    let baseline = mux::mux2(
        cmp::eq(display_mode, DISPLAY_MODE_FILL),
        STATE_FILL_CONTAINER,
        STATE_FIT_WIDTH_CENTERED,
    );
    let scaled = mux::mux2(cmp::gt(scale, PAN_THRESHOLD), STATE_ZOOMED_INTERACTIVE, baseline);
    mux::mux2(cmp::gt(ime_lift_px, 0.0), STATE_IME_LIFTED, scaled).to_string()
}

fn can_pan(memory: &ViewportZoomPanMemory) -> bool {
    logic::or(
        cmp::gt(memory.scale, PAN_THRESHOLD),
        logic::or(
            cmp::eq(memory.display_mode.as_str(), DISPLAY_MODE_FILL),
            cmp::gt(memory.ime_lift_px, 0.0),
        ),
    )
}

fn viewport_changed(memory: &ViewportZoomPanMemory) -> bool {
    logic::or(
        cmp::gt(memory.scale, PAN_THRESHOLD),
        logic::or(
            cmp::ne(memory.pan_x, 0.0),
            cmp::ne(memory.pan_y, 0.0),
        ),
    )
}

fn enabled_guard_ok(kind: u8, memory: &ViewportZoomPanMemory) -> bool {
    logic::or(
        kind == EGUARD_NONE,
        logic::or(
            logic::and(kind == EGUARD_ZOOM_IN, cmp::lt(memory.scale, memory.max_scale)),
            logic::or(
                logic::and(kind == EGUARD_ZOOM_OUT, cmp::gt(memory.scale, memory.min_scale)),
                logic::or(
                    logic::and(kind == EGUARD_CAN_PAN, can_pan(memory)),
                    logic::and(kind == EGUARD_VIEWPORT_CHANGED, viewport_changed(memory)),
                ),
            ),
        ),
    )
}

fn enabled_reason(kind: u8, memory: &ViewportZoomPanMemory) -> String {
    let pip_locked = cmp::eq(memory.state.as_str(), STATE_PIP_LOCKED);
    let zoom_in_reason = mux::mux2(pip_locked, "locked in PiP", "at maxScale");
    let zoom_out_reason = mux::mux2(pip_locked, "locked in PiP", "at minScale");
    mux::mux2_lazy((kind == REASON_ZOOM_IN), (), |_| Some( zoom_in_reason.to_string()), |_| None)
        .or(mux::mux2_lazy((kind == REASON_ZOOM_OUT), (), |_| Some( zoom_out_reason.to_string()), |_| None))
        .or(mux::mux2_lazy((kind == REASON_PAN), (), |_| Some( "viewport fits without pan".to_string()), |_| None))
        .or(mux::mux2_lazy((kind == REASON_RESET), (), |_| Some( "already at baseline viewport".to_string()), |_| None))
        .or(mux::mux2_lazy((kind == REASON_SWITCH_MODE), (), |_| Some( "locked in PiP".to_string()), |_| None))
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &ViewportZoomPanColdPolicy,
    request: ViewportZoomPanEnabledOpsRequest,
) -> Result<ViewportZoomPanEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &ViewportZoomPanColdPolicy,
    request: ViewportZoomPanEnabledOpsRequest,
) -> Result<ViewportZoomPanEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let state_allowed = rule.allowed_states.contains(&request.memory.state.as_str());
            let guard_ok = enabled_guard_ok(rule.guard, &request.memory);
            let enabled = logic::and(state_allowed, guard_ok);
            ViewportZoomPanEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( enabled_reason(rule.reason, &request.memory)), |_| None),
            }
        })
        .collect();
    Ok(ViewportZoomPanEnabledOpsOutcome { operations })
}

#[compile_chips(typed)]
pub fn viewport_zoom_pan_enabled_ops_chips() -> impl CompositeChip<
    ViewportZoomPanColdPolicy,
    ViewportZoomPanEnabledOpsRequest,
    ViewportZoomPanEnabledOpsOutcome,
> {
    StaticChain::bind_chips(
        "viewport.zoom_pan_enabled_ops",
        "viewport_zoom_pan_enabled_ops_request",
        "viewport_zoom_pan_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_viewport_zoom_pan_enabled_ops",
                "viewport_zoom_pan_enabled_ops_request",
                "viewport_zoom_pan_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_viewport_zoom_pan_enabled_ops",
                "viewport_zoom_pan_enabled_ops_facts",
                "viewport_zoom_pan_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
}

fn chip_prepare_transition(
    _cold: &ViewportZoomPanColdPolicy,
    request: ViewportZoomPanTransitionRequest,
) -> Result<ViewportZoomPanTransitionFacts, String> {
    Ok(ViewportZoomPanTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn transition_guard_ok(
    kind: u8,
    memory: &ViewportZoomPanMemory,
    event: &ViewportZoomPanEventInput,
) -> bool {
    logic::or(
        kind == TGUARD_NONE,
        logic::or(
            logic::and(kind == TGUARD_PIP_ACTIVE, event.active.unwrap_or(false)),
            logic::and(kind == TGUARD_PAN_DISABLED, logic::not(can_pan(memory))),
        ),
    )
}

fn reduce_transition(
    rule: &ViewportZoomPanTransitionRule,
    facts: &ViewportZoomPanTransitionFacts,
) -> ViewportZoomPanTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let now_ms = facts.now_ms;
    let mut next = memory.clone();
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_SET_PIP_LOCKED), (), |_| Some( {
        next.state = STATE_PIP_LOCKED.to_string();
        next.scale = 1.0;
        next.pan_x = 0.0;
        next.pan_y = 0.0;
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_SET_PIP_RESTORE), (), |_| Some( {
        next.state = resolve_base_state(&memory.display_mode, memory.scale, memory.ime_lift_px);
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_SET_DISPLAY_MODE), (), |_| Some( {
        let mode = event
            .mode
            .clone()
            .unwrap_or(memory.display_mode.clone());
        next.display_mode = mode.clone();
        next.scale = 1.0;
        next.pan_x = 0.0;
        next.pan_y = 0.0;
        next.state = resolve_base_state(&mode, 1.0, memory.ime_lift_px);
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_ZOOM_TO), (), |_| Some( {
        let scale = clamp_f64(
            event.scale.unwrap_or(memory.scale),
            memory.min_scale,
            memory.max_scale,
        );
        let keep_pan = cmp::gt(scale, PAN_THRESHOLD);
        next.scale = scale;
        next.pan_x = mux::mux2(keep_pan, event.pan_x.unwrap_or(memory.pan_x), 0.0);
        next.pan_y = mux::mux2(keep_pan, event.pan_y.unwrap_or(memory.pan_y), 0.0);
        next.state = resolve_base_state(&memory.display_mode, scale, memory.ime_lift_px);
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_PAN_BY), (), |_| Some( {
        let max_x = event.max_pan_x.unwrap_or(0.0).abs();
        let max_y = event.max_pan_y.unwrap_or(0.0).abs();
        next.pan_x = clamp_f64(
            memory.pan_x + event.delta_x.unwrap_or(0.0),
            -max_x,
            max_x,
        );
        next.pan_y = clamp_f64(
            memory.pan_y + event.delta_y.unwrap_or(0.0),
            -max_y,
            max_y,
        );
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_RESET_VIEWPORT), (), |_| Some( {
        next.scale = 1.0;
        next.pan_x = 0.0;
        next.pan_y = 0.0;
        next.state = resolve_base_state(&memory.display_mode, 1.0, memory.ime_lift_px);
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_IME_LIFT_CHANGED), (), |_| Some( {
        let rounded = event
            .ime_lift_px
            .unwrap_or(memory.ime_lift_px)
            .round();
        let lift = mux::mux2(cmp::gt(rounded, 0.0), rounded, 0.0);
        next.ime_lift_px = lift;
        next.state = resolve_base_state(&memory.display_mode, memory.scale, lift);
        next.entered_state_at_ms = now_ms;
    }), |_| None);

    let refused = is_action(ACTION_REFUSE);
    ViewportZoomPanTransitionOutcome {
        memory: mux::mux2_owned(refused, memory.clone(), next),
        refused_reason: mux::mux2_lazy(refused, (), |_| Some( rule.refusal.to_string()), |_| None),
    }
}

fn chip_decide_transition(
    cold: &ViewportZoomPanColdPolicy,
    facts: ViewportZoomPanTransitionFacts,
) -> Result<ViewportZoomPanTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.state.as_str();
    let matched = lut::pla_ordered(
        cold.transitions,
        |rule| {
            logic::and3(
                rule.states.contains(&state),
                rule.op == event_type,
                transition_guard_ok(rule.guard, &facts.memory, &facts.event),
            )
        },
        |rule| Ok(*rule),
    );
    let outcome = mux::mux_result_lazy(
        matched,
        |rule| Ok(reduce_transition(&rule, &facts)),
        |err| {
            mux::mux2_owned(
                err == "TABLE_NO_MATCH",
                Ok(ViewportZoomPanTransitionOutcome {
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

#[compile_chips(typed)]
pub fn viewport_zoom_pan_transition_chips() -> impl CompositeChip<
    ViewportZoomPanColdPolicy,
    ViewportZoomPanTransitionRequest,
    ViewportZoomPanTransitionOutcome,
> {
    StaticChain::bind_chips(
        "viewport.zoom_pan_transition",
        "viewport_zoom_pan_transition_request",
        "viewport_zoom_pan_transition_outcome",
        [
            Chip::new(
                "prepare_viewport_zoom_pan_transition",
                "viewport_zoom_pan_transition_request",
                "viewport_zoom_pan_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_viewport_zoom_pan_transition",
                "viewport_zoom_pan_transition_facts",
                "viewport_zoom_pan_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(now_ms: f64) -> ViewportZoomPanMemory {
        ViewportZoomPanMemory {
            state: STATE_FIT_WIDTH_CENTERED.to_string(),
            display_mode: "fit".to_string(),
            scale: 1.0,
            min_scale: 1.0,
            max_scale: 4.0,
            pan_x: 0.0,
            pan_y: 0.0,
            ime_lift_px: 0.0,
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: ViewportZoomPanMemory,
        event: ViewportZoomPanEventInput,
        now_ms: f64,
    ) -> ViewportZoomPanTransitionOutcome {
        viewport_zoom_pan_transition_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanTransitionRequest {
                    memory,
                    event,
                    ctx: ViewportZoomPanEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str) -> ViewportZoomPanEventInput {
        ViewportZoomPanEventInput {
            event_type: event_type.to_string(),
            mode: None,
            scale: None,
            pan_x: None,
            pan_y: None,
            delta_x: None,
            delta_y: None,
            max_pan_x: None,
            max_pan_y: None,
            ime_lift_px: None,
            active: None,
        }
    }

    #[test]
    fn enabled_ops_match_baseline_zoom_and_pip_guards() {
        let mut memory = initial(100.0);
        let base = viewport_zoom_pan_enabled_ops_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanEnabledOpsRequest { memory: memory.clone() },
            )
            .unwrap();
        let find = |ops: &ViewportZoomPanEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&base, "zoomIn").enabled);
        assert_eq!(find(&base, "zoomOut").reason.as_deref(), Some("at minScale"));
        assert_eq!(find(&base, "pan").reason.as_deref(), Some("viewport fits without pan"));
        assert_eq!(find(&base, "resetZoom").reason.as_deref(), Some("already at baseline viewport"));

        memory.scale = 2.0;
        memory.state = STATE_ZOOMED_INTERACTIVE.to_string();
        let zoomed = viewport_zoom_pan_enabled_ops_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanEnabledOpsRequest { memory: memory.clone() },
            )
            .unwrap();
        assert!(find(&zoomed, "pan").enabled);
        assert!(find(&zoomed, "zoomOut").enabled);
        assert!(find(&zoomed, "resetZoom").enabled);

        memory.state = STATE_PIP_LOCKED.to_string();
        let pip = viewport_zoom_pan_enabled_ops_chips()
            .run(
                &DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
                ViewportZoomPanEnabledOpsRequest { memory },
            )
            .unwrap();
        assert_eq!(find(&pip, "zoomIn").reason.as_deref(), Some("locked in PiP"));
        assert_eq!(find(&pip, "switchDisplayMode").reason.as_deref(), Some("locked in PiP"));
    }

    #[test]
    fn zoom_pan_ime_display_mode_and_pip_transitions_match_ts_contract() {
        let mut zoom = event("ZOOM_TO");
        zoom.scale = Some(10.0);
        let out = run(initial(100.0), zoom, 200.0);
        let memory = out.memory;
        assert_eq!(out.refused_reason, None);
        assert_eq!(memory.scale, 4.0);
        assert_eq!(memory.state, STATE_ZOOMED_INTERACTIVE);
        assert_eq!(memory.entered_state_at_ms, 200.0);

        let mut pan = event("PAN_BY");
        pan.delta_x = Some(500.0);
        pan.delta_y = Some(-500.0);
        pan.max_pan_x = Some(120.0);
        pan.max_pan_y = Some(80.0);
        let panned = run(memory.clone(), pan, 300.0);
        assert_eq!(panned.memory.pan_x, 120.0);
        assert_eq!(panned.memory.pan_y, -80.0);
        assert_eq!(panned.memory.entered_state_at_ms, 200.0);

        let mut lift = event("IME_LIFT_CHANGED");
        lift.ime_lift_px = Some(42.6);
        let lifted = run(panned.memory.clone(), lift, 400.0);
        assert_eq!(lifted.memory.ime_lift_px, 43.0);
        assert_eq!(lifted.memory.state, STATE_IME_LIFTED);

        let mut mode = event("SET_DISPLAY_MODE");
        mode.mode = Some(DISPLAY_MODE_FILL.to_string());
        let fill = run(lifted.memory.clone(), mode, 500.0);
        assert_eq!(fill.memory.display_mode, DISPLAY_MODE_FILL);
        assert_eq!(fill.memory.scale, 1.0);
        assert_eq!(fill.memory.pan_x, 0.0);
        assert_eq!(fill.memory.state, STATE_IME_LIFTED);

        let reset = run(fill.memory.clone(), event("RESET_VIEWPORT"), 600.0);
        assert_eq!(reset.memory.scale, 1.0);
        assert_eq!(reset.memory.state, STATE_IME_LIFTED);

        let mut pip_on = event("SET_PIP");
        pip_on.active = Some(true);
        let pip = run(reset.memory.clone(), pip_on, 700.0);
        assert_eq!(pip.memory.state, STATE_PIP_LOCKED);
        assert_eq!(pip.memory.scale, 1.0);

        let mut blocked_zoom = event("ZOOM_TO");
        blocked_zoom.scale = Some(3.0);
        let blocked = run(pip.memory.clone(), blocked_zoom, 800.0);
        assert_eq!(blocked.refused_reason.as_deref(), Some("viewport locked in PiP"));
        assert_eq!(blocked.memory, pip.memory);

        let mut pip_off = event("SET_PIP");
        pip_off.active = Some(false);
        let restored = run(pip.memory.clone(), pip_off, 900.0);
        assert_eq!(restored.memory.state, STATE_IME_LIFTED);
        assert_eq!(restored.memory.entered_state_at_ms, 900.0);
    }

    #[test]
    fn pan_refused_at_baseline_fit_and_unknown_event_refused_without_mutation() {
        let mut pan = event("PAN_BY");
        pan.delta_x = Some(10.0);
        pan.delta_y = Some(10.0);
        pan.max_pan_x = Some(100.0);
        pan.max_pan_y = Some(100.0);
        let refused = run(initial(100.0), pan, 200.0);
        assert_eq!(refused.refused_reason.as_deref(), Some("pan disabled at baseline fit"));
        assert_eq!(refused.memory, initial(100.0));

        let unknown = run(initial(100.0), event("RESET_VIEWPORT_MISSING"), 200.0);
        assert_eq!(
            unknown.refused_reason.as_deref(),
            Some("event RESET_VIEWPORT_MISSING refused in state FIT_WIDTH_CENTERED")
        );
        assert_eq!(unknown.memory, initial(100.0));
    }
}
