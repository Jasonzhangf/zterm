// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure viewport zoom/pan, IME lift, display-mode and PiP policy chips
//! (`viewport.zoom_pan_*`).
//!
//! Migrated from `packages/shared/src/fsm/viewport-zoom-pan-fsm.ts`.
//! Zero IO: enabled-operation projection, ordered guarded transition selection,
//! clamping, state resolution and memory reduction evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

include!("generated/viewport_zoom_pan_tables.rs");
use zterm_chip_wrapper::zterm_chips_linear;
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

impl ViewportZoomPanEnabledOpRule {
    pub const fn new(op: &'static str, allowed_states: &'static [&'static str], guard: u8, reason: u8) -> Self {
        Self { op, allowed_states, guard, reason }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportZoomPanTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub action: u8,
    pub refusal: &'static str,
}

impl ViewportZoomPanTransitionRule {
    pub const fn new(states: &'static [&'static str], op: &'static str, guard: u8, action: u8, refusal: &'static str) -> Self {
        Self { states, op, guard, action, refusal }
    }
}

// Ordered rules; refusal rows precede the general pan action.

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

// ============================================================================
// Single PDP A: Keyboard Viewport Projection (`viewport.keyboard_projection`)
// Single PDP B: Remote Window IME Lift Plan (`viewport.ime_lift_plan`)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KeyboardCapRatioRule {
    pub is_square_foldable: bool,
    pub is_landscape: Option<bool>,
    pub is_compact_height: Option<bool>,
    pub cap_ratio: f64,
}

impl KeyboardCapRatioRule {
    pub const fn new(
        is_square_foldable: bool,
        is_landscape: Option<bool>,
        is_compact_height: Option<bool>,
        cap_ratio: f64,
    ) -> Self {
        Self {
            is_square_foldable,
            is_landscape,
            is_compact_height,
            cap_ratio,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyboardShellHeightPolicyRule {
    pub has_ime_activity: bool,
    pub is_android: Option<bool>,
    pub viewport_already_resized: Option<bool>,
    pub has_positive_raw_height: Option<bool>,
    pub keep_pre_ime_height: bool,
    pub height_source: &'static str,
    pub sync_stable_height: bool,
}

impl KeyboardShellHeightPolicyRule {
    pub const fn new(
        has_ime_activity: bool,
        is_android: Option<bool>,
        viewport_already_resized: Option<bool>,
        has_positive_raw_height: Option<bool>,
        keep_pre_ime_height: bool,
        height_source: &'static str,
        sync_stable_height: bool,
    ) -> Self {
        Self {
            has_ime_activity,
            is_android,
            viewport_already_resized,
            has_positive_raw_height,
            keep_pre_ime_height,
            height_source,
            sync_stable_height,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemainingKeyboardOverlayRule {
    pub has_occlusion: bool,
    pub os_shrunk_viewport: Option<bool>,
    pub has_remaining_lift: Option<bool>,
    pub mode: &'static str,
}

impl RemainingKeyboardOverlayRule {
    pub const fn new(
        has_occlusion: bool,
        os_shrunk_viewport: Option<bool>,
        has_remaining_lift: Option<bool>,
        mode: &'static str,
    ) -> Self {
        Self {
            has_occlusion,
            os_shrunk_viewport,
            has_remaining_lift,
            mode,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TapAnchorLiftModeRule {
    pub has_fresh_tap: bool,
    pub tap_below_target_max: Option<bool>,
    pub mode: &'static str,
}

impl TapAnchorLiftModeRule {
    pub const fn new(
        has_fresh_tap: bool,
        tap_below_target_max: Option<bool>,
        mode: &'static str,
    ) -> Self {
        Self {
            has_fresh_tap,
            tap_below_target_max,
            mode,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AutoPanActionRule {
    pub eligible: bool,
    pub has_lift: Option<bool>,
    pub has_prev_auto_pan: Option<bool>,
    pub matches_prev_auto_pan: Option<bool>,
    pub has_manual_pan: Option<bool>,
    pub action: &'static str,
}

impl AutoPanActionRule {
    pub const fn new(
        eligible: bool,
        has_lift: Option<bool>,
        has_prev_auto_pan: Option<bool>,
        matches_prev_auto_pan: Option<bool>,
        has_manual_pan: Option<bool>,
        action: &'static str,
    ) -> Self {
        Self {
            eligible,
            has_lift,
            has_prev_auto_pan,
            matches_prev_auto_pan,
            has_manual_pan,
            action,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ViewportImeProjectionColdPolicy {
    pub cap_ratios: &'static [KeyboardCapRatioRule],
    pub shell_heights: &'static [KeyboardShellHeightPolicyRule],
    pub remaining_overlay_modes: &'static [RemainingKeyboardOverlayRule],
    pub tap_anchor_modes: &'static [TapAnchorLiftModeRule],
    pub auto_pan_actions: &'static [AutoPanActionRule],
}

pub const DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY: ViewportImeProjectionColdPolicy =
    ViewportImeProjectionColdPolicy {
        cap_ratios: KEYBOARD_CAP_RATIO_RULES,
        shell_heights: KEYBOARD_SHELL_HEIGHT_POLICY_RULES,
        remaining_overlay_modes: REMAINING_KEYBOARD_OVERLAY_RULES,
        tap_anchor_modes: TAP_ANCHOR_LIFT_MODE_RULES,
        auto_pan_actions: AUTO_PAN_ACTION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardViewportProjectionRequest {
    #[serde(default)]
    pub reported_keyboard_inset_px: f64,
    #[serde(default)]
    pub device_pixel_ratio: f64,
    #[serde(default)]
    pub layout_viewport_width: f64,
    #[serde(default)]
    pub stable_layout_viewport_height: f64,
    #[serde(default)]
    pub current_layout_viewport_height: f64,
    #[serde(default)]
    pub raw_shell_height: f64,
    #[serde(default)]
    pub visual_viewport_height: f64,
    #[serde(default)]
    pub visual_viewport_offset_top: f64,
    #[serde(default)]
    pub has_visual_viewport: bool,
    #[serde(default)]
    pub is_android: bool,
    #[serde(default)]
    pub terminal_keyboard_requested: bool,
    #[serde(default)]
    pub viewport_already_resized_override: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardViewportProjectionFacts {
    pub safe_reported_inset_px: f64,
    pub dpr: f64,
    pub layout_viewport_width: f64,
    pub base_layout_h: f64,
    pub cur_layout_h: f64,
    pub raw_shell_h: f64,
    pub vv_bottom: f64,
    pub has_visual_viewport: bool,
    pub is_android: bool,
    pub terminal_keyboard_requested: bool,
    pub viewport_already_resized_override: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardViewportProjectionOutcome {
    pub normalized_inset_px: f64,
    pub keyboard_occlusion_px: f64,
    pub actual_layout_shrink_px: f64,
    pub viewport_already_resized: bool,
    pub keyboard_lift_px: f64,
    pub shell_height: f64,
    pub orientation_viewport_height: f64,
    pub is_landscape: bool,
    pub keep_pre_ime_height: bool,
    pub height_source: String,
    pub sync_stable_height: bool,
    pub ime_active: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowImeLiftRequest {
    #[serde(default)]
    pub base_surface_height: f64,
    #[serde(default)]
    pub base_surface_clip_height: f64,
    #[serde(default)]
    pub current_surface_height: f64,
    #[serde(default)]
    pub base_rect_top: f64,
    #[serde(default)]
    pub base_rect_height: f64,
    #[serde(default)]
    pub bottom_inset_px: f64,
    #[serde(default)]
    pub bottom_chrome_inset_px: f64,
    #[serde(default)]
    pub keyboard_occlusion_px: f64,
    #[serde(default)]
    pub quick_bar_height_px: f64,
    #[serde(default)]
    pub extra_bottom_dock_height_px: f64,
    #[serde(default)]
    pub persistent_bottom_dock_reserve_px: f64,
    #[serde(default)]
    pub has_tap_anchor: bool,
    #[serde(default)]
    pub tap_normalized_y: f64,
    #[serde(default = "default_tap_age_ms")]
    pub tap_age_ms: f64,
    #[serde(default = "default_tap_freshness_window_ms")]
    pub tap_freshness_window_ms: f64,
    #[serde(default)]
    pub has_prev_auto_pan: bool,
    #[serde(default)]
    pub current_pan_y: f64,
    #[serde(default)]
    pub prev_auto_pan_y: f64,
    #[serde(default)]
    pub width_fit: bool,
    #[serde(default)]
    pub fullscreen_target_locked: bool,
}

fn default_tap_age_ms() -> f64 {
    -1.0
}

fn default_tap_freshness_window_ms() -> f64 {
    4000.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowImeLiftFacts {
    pub base_surface_height: f64,
    pub viewport_height: f64,
    pub base_visible_height: f64,
    pub base_rect_top: f64,
    pub base_rect_height: f64,
    pub safe_bottom_inset_px: f64,
    pub safe_chrome_inset_px: f64,
    pub keyboard_lift_px: f64,
    pub safe_keyboard_occlusion_px: f64,
    pub effective_keyboard_occlusion_px: f64,
    pub safe_extra_dock_px: f64,
    pub safe_quick_bar_height_px: f64,
    pub shrunk_by_os_px: f64,
    pub has_tap_anchor: bool,
    pub clamped_tap_norm_y: f64,
    pub tap_age_ms: f64,
    pub tap_freshness_window_ms: f64,
    pub has_prev_auto_pan: bool,
    pub current_pan_y: f64,
    pub prev_auto_pan_y: f64,
    pub width_fit: bool,
    pub fullscreen_target_locked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowImeLiftPlan {
    pub ime_active: bool,
    pub os_already_shrank_without_lift: bool,
    pub keyboard_lift_px: f64,
    pub effective_keyboard_occlusion_px: f64,
    pub shrunk_by_os_px: f64,
    pub remaining_keyboard_overlay_px: f64,
    pub safe_quick_bar_height_px: f64,
    pub total_lift_px: f64,
    pub visible_bottom_px: f64,
    pub overlap_px: f64,
    pub effective_lift_allowance_px: f64,
    pub clamp_keyboard_allowance_px: f64,
    pub action: String,
    pub requested_pan_y: f64,
    pub manual_pan_active: bool,
}

fn non_neg_round(value: f64) -> f64 {
    let finite = mux::mux2(value.is_finite(), value, 0.0);
    let rounded = finite.round();
    mux::mux2(cmp::gt(rounded, 0.0), rounded, 0.0)
}

fn opt_bool_matches(expected: Option<bool>, actual: bool) -> bool {
    expected.map(|flag| flag == actual).unwrap_or(true)
}

fn max2(a: f64, b: f64) -> f64 {
    mux::mux2(cmp::ge(a, b), a, b)
}

fn min2(a: f64, b: f64) -> f64 {
    mux::mux2(cmp::le(a, b), a, b)
}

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

zterm_chips_linear!(
    pub viewport_zoom_pan_enabled_ops_chips, CompositeChip< ViewportZoomPanColdPolicy, ViewportZoomPanEnabledOpsRequest, ViewportZoomPanEnabledOpsOutcome, >,
    "viewport.zoom_pan_enabled_ops", "viewport_zoom_pan_enabled_ops_request", "viewport_zoom_pan_enabled_ops_facts", "viewport_zoom_pan_enabled_ops_outcome",
    ("prepare_viewport_zoom_pan_enabled_ops", chip_prepare_enabled_ops), ("decide_viewport_zoom_pan_enabled_ops", chip_decide_enabled_ops),
);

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
        let next_state = STATE_PIP_LOCKED.to_string();
        next.state = next_state;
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

zterm_chips_linear!(
    pub viewport_zoom_pan_transition_chips, CompositeChip< ViewportZoomPanColdPolicy, ViewportZoomPanTransitionRequest, ViewportZoomPanTransitionOutcome, >,
    "viewport.zoom_pan_transition", "viewport_zoom_pan_transition_request", "viewport_zoom_pan_transition_facts", "viewport_zoom_pan_transition_outcome",
    ("prepare_viewport_zoom_pan_transition", chip_prepare_transition), ("decide_viewport_zoom_pan_transition", chip_decide_transition),
);

fn chip_prepare_keyboard_viewport(
    _cold: &ViewportImeProjectionColdPolicy,
    request: KeyboardViewportProjectionRequest,
) -> Result<KeyboardViewportProjectionFacts, String> {
    let safe_reported_inset_px = non_neg_round(request.reported_keyboard_inset_px);
    let dpr = max2(
        1.0,
        mux::mux2(request.device_pixel_ratio.is_finite(), request.device_pixel_ratio, 1.0),
    );
    let layout_viewport_width = non_neg_round(request.layout_viewport_width);
    let base_layout_h = non_neg_round(request.stable_layout_viewport_height);
    let cur_layout_h = non_neg_round(request.current_layout_viewport_height);
    let raw_shell_h = non_neg_round(request.raw_shell_height);
    let vv_h = mux::mux2(request.visual_viewport_height.is_finite(), request.visual_viewport_height, 0.0);
    let vv_top = mux::mux2(request.visual_viewport_offset_top.is_finite(), request.visual_viewport_offset_top, 0.0);
    let vv_bottom = non_neg_round(vv_h + vv_top);
    Ok(KeyboardViewportProjectionFacts {
        safe_reported_inset_px,
        dpr,
        layout_viewport_width,
        base_layout_h,
        cur_layout_h,
        raw_shell_h,
        vv_bottom,
        has_visual_viewport: request.has_visual_viewport,
        is_android: request.is_android,
        terminal_keyboard_requested: request.terminal_keyboard_requested,
        viewport_already_resized_override: request.viewport_already_resized_override,
    })
}

fn chip_decide_keyboard_viewport(
    cold: &ViewportImeProjectionColdPolicy,
    facts: KeyboardViewportProjectionFacts,
) -> Result<KeyboardViewportProjectionOutcome, String> {
    let css_inset = non_neg_round(facts.safe_reported_inset_px / max2(1.0, facts.dpr));
    let safe_denom = max2(1.0, facts.base_layout_h);
    let reported_ratio = facts.safe_reported_inset_px / safe_denom;
    let css_ratio = css_inset / safe_denom;
    let looks_like_physical = logic::and(
        logic::and(cmp::gt(facts.dpr, 1.0), cmp::gt(facts.base_layout_h, 0.0)),
        logic::and(
            cmp::gt(css_inset, 0.0),
            logic::and3(
                cmp::gt(reported_ratio, 0.72),
                cmp::ge(css_ratio, 0.18),
                cmp::le(css_ratio, 0.60),
            ),
        ),
    );
    let normalized_inset_px = mux::mux2(
        looks_like_physical,
        css_inset,
        facts.safe_reported_inset_px,
    );

    let min_dim = max2(1.0, min2(facts.layout_viewport_width, facts.base_layout_h));
    let max_dim = max2(facts.layout_viewport_width, facts.base_layout_h);
    let is_square_foldable = logic::and3(
        cmp::ge(facts.layout_viewport_width, 600.0),
        cmp::ge(facts.base_layout_h, 600.0),
        cmp::le(max_dim / min_dim, 1.25),
    );
    let is_landscape = cmp::gt(facts.layout_viewport_width, facts.base_layout_h);
    let is_compact_height = mux::mux2(
        is_landscape,
        cmp::lt(facts.base_layout_h, 500.0),
        cmp::lt(facts.base_layout_h, 1000.0),
    );
    let cap_ratio = lut::pla_ordered(
        cold.cap_ratios,
        |rule| {
            logic::and3(
                rule.is_square_foldable == is_square_foldable,
                opt_bool_matches(rule.is_landscape, is_landscape),
                opt_bool_matches(rule.is_compact_height, is_compact_height),
            )
        },
        |rule| Ok(rule.cap_ratio),
    )
    .unwrap_or(0.45);
    let cap_px = non_neg_round(facts.base_layout_h * cap_ratio);
    let has_reported = cmp::gt(facts.safe_reported_inset_px, 0.0);
    let keyboard_occlusion_px = mux::mux2(
        logic::and(has_reported, cmp::gt(cap_px, 0.0)),
        min2(normalized_inset_px, cap_px),
        mux::mux2(has_reported, normalized_inset_px, 0.0),
    );

    let actual_layout_shrink_px = mux::mux2(
        cmp::gt(facts.cur_layout_h, 0.0),
        max2(0.0, facts.base_layout_h - facts.cur_layout_h),
        0.0,
    );
    let vv_matches_layout = cmp::le((facts.cur_layout_h - facts.vv_bottom).abs(), 2.0);
    let computed_resized = logic::and(
        logic::and3(has_reported, facts.has_visual_viewport, cmp::gt(facts.cur_layout_h, 0.0)),
        logic::and3(
            cmp::gt(facts.vv_bottom, 0.0),
            vv_matches_layout,
            cmp::ge(actual_layout_shrink_px, max2(24.0, keyboard_occlusion_px - 56.0)),
        ),
    );
    let viewport_already_resized = facts
        .viewport_already_resized_override
        .unwrap_or(computed_resized);

    let remaining_after_shrink = mux::mux2(
        cmp::gt(actual_layout_shrink_px, 24.0),
        max2(0.0, keyboard_occlusion_px - actual_layout_shrink_px),
        keyboard_occlusion_px,
    );
    let effective_h = mux::mux2(
        cmp::gt(facts.cur_layout_h, 0.0),
        facts.cur_layout_h,
        facts.base_layout_h,
    );
    let visual_occluded = max2(0.0, effective_h - facts.vv_bottom);
    let tiny_threshold = max2(24.0, non_neg_round(remaining_after_shrink * 0.2));
    let lift_with_vv = mux::mux2(
        logic::or(
            cmp::le(visual_occluded, 0.0),
            cmp::le(visual_occluded, tiny_threshold),
        ),
        remaining_after_shrink,
        min2(remaining_after_shrink, visual_occluded),
    );
    let keyboard_lift_px = mux::mux2(
        cmp::le(keyboard_occlusion_px, 0.0),
        0.0,
        mux::mux2(
            logic::not(facts.has_visual_viewport),
            keyboard_occlusion_px,
            mux::mux2(viewport_already_resized, 0.0, lift_with_vv),
        ),
    );

    let has_ime_activity = logic::or(has_reported, facts.terminal_keyboard_requested);
    let has_positive_raw_height = cmp::gt(facts.raw_shell_h, 0.0);
    let shell_rule = lut::pla_ordered(
        cold.shell_heights,
        |rule| {
            logic::and(
                logic::and(
                    rule.has_ime_activity == has_ime_activity,
                    opt_bool_matches(rule.is_android, facts.is_android),
                ),
                logic::and(
                    opt_bool_matches(rule.viewport_already_resized, viewport_already_resized),
                    opt_bool_matches(rule.has_positive_raw_height, has_positive_raw_height),
                ),
            )
        },
        |rule| Ok(*rule),
    )
    .map_err(str::to_string)?;
    let use_stable = logic::and(
        cmp::eq(shell_rule.height_source, "stable-pre-ime"),
        cmp::gt(facts.base_layout_h, 0.0),
    );
    let shell_height = mux::mux2(
        use_stable,
        facts.base_layout_h,
        mux::mux2(
            cmp::gt(facts.cur_layout_h, 0.0),
            facts.cur_layout_h,
            facts.raw_shell_h,
        ),
    );
    let ime_active = logic::or(
        cmp::gt(keyboard_occlusion_px, 0.0),
        cmp::gt(keyboard_lift_px, 0.0),
    );
    let non_ime_h = mux::mux2(
        cmp::gt(facts.cur_layout_h, 0.0),
        facts.cur_layout_h,
        facts.raw_shell_h,
    );
    let orientation_viewport_height = mux::mux2(
        logic::and(ime_active, cmp::gt(facts.base_layout_h, 0.0)),
        facts.base_layout_h,
        non_ime_h,
    );
    let is_landscape = logic::and(
        logic::and(
            cmp::gt(facts.layout_viewport_width, 0.0),
            cmp::gt(orientation_viewport_height, 0.0),
        ),
        cmp::gt(facts.layout_viewport_width, orientation_viewport_height),
    );

    Ok(KeyboardViewportProjectionOutcome {
        normalized_inset_px,
        keyboard_occlusion_px,
        actual_layout_shrink_px,
        viewport_already_resized,
        keyboard_lift_px,
        shell_height,
        orientation_viewport_height,
        is_landscape,
        keep_pre_ime_height: shell_rule.keep_pre_ime_height,
        height_source: shell_rule.height_source.to_string(),
        sync_stable_height: shell_rule.sync_stable_height,
        ime_active,
    })
}

zterm_chips_linear!(
    pub viewport_keyboard_projection_chips, CompositeChip< ViewportImeProjectionColdPolicy, KeyboardViewportProjectionRequest, KeyboardViewportProjectionOutcome, >,
    "viewport.keyboard_projection", "viewport_keyboard_projection_request", "viewport_keyboard_projection_facts", "viewport_keyboard_projection_outcome",
    ("prepare_viewport_keyboard_projection", chip_prepare_keyboard_viewport), ("decide_viewport_keyboard_projection", chip_decide_keyboard_viewport),
);

fn chip_prepare_ime_lift_plan(
    _cold: &ViewportImeProjectionColdPolicy,
    request: RemoteWindowImeLiftRequest,
) -> Result<RemoteWindowImeLiftFacts, String> {
    let base_surface_height = non_neg_round(request.base_surface_height);
    let viewport_height = mux::mux2(
        cmp::gt(request.base_surface_clip_height, 0.0),
        non_neg_round(request.base_surface_clip_height),
        base_surface_height,
    );
    let current_surface_h = non_neg_round(request.current_surface_height);
    let base_visible_height = min2(
        viewport_height,
        mux::mux2(cmp::gt(current_surface_h, 0.0), current_surface_h, viewport_height),
    );
    let safe_bottom_inset_px = non_neg_round(request.bottom_inset_px);
    let safe_chrome_inset_px = clamp_f64(
        non_neg_round(request.bottom_chrome_inset_px),
        0.0,
        safe_bottom_inset_px,
    );
    let keyboard_lift_px = max2(0.0, safe_bottom_inset_px - safe_chrome_inset_px);
    let safe_keyboard_occlusion_px = non_neg_round(request.keyboard_occlusion_px);
    let effective_keyboard_occlusion_px = max2(keyboard_lift_px, safe_keyboard_occlusion_px);
    let safe_reserve_px = non_neg_round(request.persistent_bottom_dock_reserve_px);
    let safe_extra_dock_px = non_neg_round(request.extra_bottom_dock_height_px);
    let raw_quick_bar_px = non_neg_round(request.quick_bar_height_px);
    let quick_bar_minus_reserve = mux::mux2(
        cmp::gt(effective_keyboard_occlusion_px, 0.0),
        max2(0.0, raw_quick_bar_px - safe_reserve_px),
        0.0,
    );
    let extra_minus_reserve = max2(0.0, safe_extra_dock_px - safe_reserve_px);
    let safe_quick_bar_height_px = max2(quick_bar_minus_reserve, extra_minus_reserve);
    let shrunk_by_os_px = non_neg_round(max2(0.0, viewport_height - base_visible_height));
    let clamped_tap_norm_y = clamp_f64(
        mux::mux2(request.tap_normalized_y.is_finite(), request.tap_normalized_y, 1.0),
        0.0,
        1.0,
    );
    let tap_freshness_window_ms = mux::mux2(
        cmp::gt(request.tap_freshness_window_ms, 0.0),
        request.tap_freshness_window_ms,
        4000.0,
    );
    Ok(RemoteWindowImeLiftFacts {
        base_surface_height,
        viewport_height,
        base_visible_height,
        base_rect_top: mux::mux2(request.base_rect_top.is_finite(), request.base_rect_top, 0.0),
        base_rect_height: max2(0.0, mux::mux2(request.base_rect_height.is_finite(), request.base_rect_height, 0.0)),
        safe_bottom_inset_px,
        safe_chrome_inset_px,
        keyboard_lift_px,
        safe_keyboard_occlusion_px,
        effective_keyboard_occlusion_px,
        safe_extra_dock_px,
        safe_quick_bar_height_px,
        shrunk_by_os_px,
        has_tap_anchor: request.has_tap_anchor,
        clamped_tap_norm_y,
        tap_age_ms: mux::mux2(request.tap_age_ms.is_finite(), request.tap_age_ms, -1.0),
        tap_freshness_window_ms,
        has_prev_auto_pan: request.has_prev_auto_pan,
        current_pan_y: mux::mux2(request.current_pan_y.is_finite(), request.current_pan_y, 0.0),
        prev_auto_pan_y: mux::mux2(request.prev_auto_pan_y.is_finite(), request.prev_auto_pan_y, 0.0),
        width_fit: request.width_fit,
        fullscreen_target_locked: request.fullscreen_target_locked,
    })
}

fn chip_decide_ime_lift_plan(
    cold: &ViewportImeProjectionColdPolicy,
    facts: RemoteWindowImeLiftFacts,
) -> Result<RemoteWindowImeLiftPlan, String> {
    let ime_active = cmp::gt(facts.effective_keyboard_occlusion_px, 0.0);
    let os_already_shrank_without_lift = logic::and(
        cmp::gt(facts.safe_keyboard_occlusion_px, 0.0),
        cmp::lt(
            facts.keyboard_lift_px,
            non_neg_round(facts.safe_keyboard_occlusion_px * 0.5),
        ),
    );
    let raw_diff = max2(0.0, facts.effective_keyboard_occlusion_px - facts.shrunk_by_os_px);
    let overlay_mode = lut::pla_ordered(
        cold.remaining_overlay_modes,
        |rule| {
            logic::and3(
                rule.has_occlusion == ime_active,
                opt_bool_matches(rule.os_shrunk_viewport, cmp::ge(facts.shrunk_by_os_px, 24.0)),
                opt_bool_matches(rule.has_remaining_lift, cmp::gt(facts.keyboard_lift_px, 0.0)),
            )
        },
        |rule| Ok(rule.mode),
    )
    .map_err(str::to_string)?;
    let remaining_keyboard_overlay_px = mux::mux2(
        cmp::eq(overlay_mode, "zero"),
        0.0,
        mux::mux2(
            cmp::eq(overlay_mode, "clamped-partial-lift"),
            min2(raw_diff, facts.keyboard_lift_px),
            raw_diff,
        ),
    );
    let total_lift_px =
        facts.shrunk_by_os_px + remaining_keyboard_overlay_px + facts.safe_quick_bar_height_px;
    let visible_bottom_px = max2(
        0.0,
        facts.base_visible_height - remaining_keyboard_overlay_px - facts.safe_quick_bar_height_px,
    );
    let overlap_px = non_neg_round(facts.base_rect_top + facts.base_rect_height - visible_bottom_px);
    let overflow_height_px = max2(0.0, facts.base_surface_height - facts.viewport_height);
    let effective_lift_allowance_px = max2(total_lift_px, overlap_px) + overflow_height_px;
    let fallback_allowance_px = max2(
        facts.safe_bottom_inset_px,
        facts.safe_keyboard_occlusion_px + facts.safe_extra_dock_px,
    );
    let clamp_keyboard_allowance_px = mux::mux2(
        cmp::gt(total_lift_px, 0.0),
        effective_lift_allowance_px,
        fallback_allowance_px,
    );

    let has_fresh_tap = logic::and(
        facts.has_tap_anchor,
        logic::or(
            cmp::lt(facts.tap_age_ms, 0.0),
            cmp::le(facts.tap_age_ms, facts.tap_freshness_window_ms),
        ),
    );
    let tap_y = facts.base_rect_top + facts.clamped_tap_norm_y * facts.base_rect_height;
    let target_max_y = max2(36.0, visible_bottom_px - 44.0);
    let tap_below_target_max = cmp::gt(tap_y, target_max_y);
    let tap_mode = lut::pla_ordered(
        cold.tap_anchor_modes,
        |rule| {
            logic::and(
                rule.has_fresh_tap == has_fresh_tap,
                opt_bool_matches(rule.tap_below_target_max, tap_below_target_max),
            )
        },
        |rule| Ok(rule.mode),
    )
    .map_err(str::to_string)?;
    let max_window_lift = max2(0.0, min2(overlap_px, effective_lift_allowance_px));
    let raw_tap_lift = non_neg_round(max2(0.0, tap_y - target_max_y));
    let needed_lift = min2(raw_tap_lift, max_window_lift);
    let top_safe_cap = non_neg_round(max2(0.0, tap_y - 24.0));
    let safe_tap_lift = min2(needed_lift, top_safe_cap);
    let full_window_pan = mux::mux2(cmp::gt(max_window_lift, 0.0), -max_window_lift, 0.0);
    let tap_anchored_pan = mux::mux2(cmp::gt(safe_tap_lift, 0.0), -safe_tap_lift, 0.0);
    let requested_pan_y = mux::mux2(
        cmp::eq(tap_mode, "full-window-overlap"),
        full_window_pan,
        mux::mux2(cmp::eq(tap_mode, "tap-anchored"), tap_anchored_pan, 0.0),
    );

    let has_lift = cmp::gt(total_lift_px, 0.0);
    let skip_for_width_fit = logic::and3(
        facts.width_fit,
        logic::not(has_lift),
        logic::not(facts.has_prev_auto_pan),
    );
    let eligible = logic::and(
        facts.fullscreen_target_locked,
        logic::and(cmp::gt(facts.base_surface_height, 0.0), logic::not(skip_for_width_fit)),
    );
    let matches_prev_auto_pan = logic::and(
        facts.has_prev_auto_pan,
        cmp::le((facts.current_pan_y - facts.prev_auto_pan_y).abs(), 1.0),
    );
    let manual_pan_active = mux::mux2(
        facts.has_prev_auto_pan,
        cmp::gt((facts.current_pan_y - facts.prev_auto_pan_y).abs(), 1.0),
        cmp::gt(facts.current_pan_y.abs(), 1.0),
    );
    let action = lut::pla_ordered(
        cold.auto_pan_actions,
        |rule| {
            logic::and(
                logic::and3(
                    rule.eligible == eligible,
                    opt_bool_matches(rule.has_lift, has_lift),
                    opt_bool_matches(rule.has_prev_auto_pan, facts.has_prev_auto_pan),
                ),
                logic::and(
                    opt_bool_matches(rule.matches_prev_auto_pan, matches_prev_auto_pan),
                    opt_bool_matches(rule.has_manual_pan, manual_pan_active),
                ),
            )
        },
        |rule| Ok(rule.action),
    )
    .map_err(str::to_string)?;

    Ok(RemoteWindowImeLiftPlan {
        ime_active,
        os_already_shrank_without_lift,
        keyboard_lift_px: facts.keyboard_lift_px,
        effective_keyboard_occlusion_px: facts.effective_keyboard_occlusion_px,
        shrunk_by_os_px: facts.shrunk_by_os_px,
        remaining_keyboard_overlay_px,
        safe_quick_bar_height_px: facts.safe_quick_bar_height_px,
        total_lift_px,
        visible_bottom_px,
        overlap_px,
        effective_lift_allowance_px,
        clamp_keyboard_allowance_px,
        action: action.to_string(),
        requested_pan_y,
        manual_pan_active,
    })
}

zterm_chips_linear!(
    pub viewport_ime_lift_plan_chips, CompositeChip< ViewportImeProjectionColdPolicy, RemoteWindowImeLiftRequest, RemoteWindowImeLiftPlan, >,
    "viewport.ime_lift_plan", "viewport_ime_lift_plan_request", "viewport_ime_lift_plan_facts", "viewport_ime_lift_plan_outcome",
    ("prepare_viewport_ime_lift_plan", chip_prepare_ime_lift_plan), ("decide_viewport_ime_lift_plan", chip_decide_ime_lift_plan),
);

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

    #[test]
    fn keyboard_projection_protects_harmony_stable_height_and_caps_foldables() {
        let harmony_ime = viewport_keyboard_projection_chips()
            .run(
                &DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY,
                KeyboardViewportProjectionRequest {
                    reported_keyboard_inset_px: 320.0,
                    device_pixel_ratio: 3.0,
                    layout_viewport_width: 412.0,
                    stable_layout_viewport_height: 820.0,
                    current_layout_viewport_height: 500.0,
                    raw_shell_height: 500.0,
                    visual_viewport_height: 500.0,
                    visual_viewport_offset_top: 0.0,
                    has_visual_viewport: true,
                    is_android: false,
                    terminal_keyboard_requested: true,
                    viewport_already_resized_override: None,
                },
            )
            .unwrap();
        assert_eq!(harmony_ime.keyboard_occlusion_px, 320.0);
        assert!(harmony_ime.viewport_already_resized);
        assert_eq!(harmony_ime.keyboard_lift_px, 0.0);
        assert!(!harmony_ime.sync_stable_height);
        assert!(harmony_ime.ime_active);

        let foldable = viewport_keyboard_projection_chips()
            .run(
                &DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY,
                KeyboardViewportProjectionRequest {
                    reported_keyboard_inset_px: 400.0,
                    device_pixel_ratio: 1.0,
                    layout_viewport_width: 780.0,
                    stable_layout_viewport_height: 740.0,
                    current_layout_viewport_height: 740.0,
                    raw_shell_height: 740.0,
                    visual_viewport_height: 740.0,
                    visual_viewport_offset_top: 0.0,
                    has_visual_viewport: true,
                    is_android: true,
                    terminal_keyboard_requested: true,
                    viewport_already_resized_override: Some(false),
                },
            )
            .unwrap();
        assert_eq!(foldable.keyboard_occlusion_px, 355.0);
        assert_eq!(foldable.keyboard_lift_px, 355.0);
        assert_eq!(foldable.height_source, "stable-pre-ime");
        assert!(!foldable.sync_stable_height);

        let physical_px = viewport_keyboard_projection_chips()
            .run(
                &DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY,
                KeyboardViewportProjectionRequest {
                    reported_keyboard_inset_px: 760.0,
                    device_pixel_ratio: 2.0,
                    layout_viewport_width: 393.0,
                    stable_layout_viewport_height: 900.0,
                    current_layout_viewport_height: 900.0,
                    raw_shell_height: 900.0,
                    visual_viewport_height: 900.0,
                    visual_viewport_offset_top: 0.0,
                    has_visual_viewport: true,
                    is_android: true,
                    terminal_keyboard_requested: true,
                    viewport_already_resized_override: None,
                },
            )
            .unwrap();
        assert_eq!(physical_px.normalized_inset_px, 380.0);
        assert_eq!(physical_px.keyboard_lift_px, 380.0);
    }

    #[test]
    fn ime_lift_plan_lifts_full_overlap_on_stale_tap_and_anchors_fresh_tap() {
        let base_req = RemoteWindowImeLiftRequest {
            base_surface_height: 580.0,
            base_surface_clip_height: 0.0,
            current_surface_height: 260.0,
            base_rect_top: 0.0,
            base_rect_height: 520.0,
            bottom_inset_px: 48.0,
            bottom_chrome_inset_px: 48.0,
            keyboard_occlusion_px: 320.0,
            quick_bar_height_px: 56.0,
            extra_bottom_dock_height_px: 56.0,
            persistent_bottom_dock_reserve_px: 56.0,
            has_tap_anchor: true,
            tap_normalized_y: 0.28,
            tap_age_ms: 8000.0,
            tap_freshness_window_ms: 4000.0,
            has_prev_auto_pan: false,
            current_pan_y: 0.0,
            prev_auto_pan_y: 0.0,
            width_fit: false,
            fullscreen_target_locked: true,
        };
        let stale_plan = viewport_ime_lift_plan_chips()
            .run(&DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY, base_req.clone())
            .unwrap();
        assert!(stale_plan.ime_active);
        assert!(stale_plan.os_already_shrank_without_lift);
        assert_eq!(stale_plan.remaining_keyboard_overlay_px, 0.0);
        assert_eq!(stale_plan.safe_quick_bar_height_px, 0.0);
        assert_eq!(stale_plan.overlap_px, 260.0);
        assert_eq!(stale_plan.action, "apply-auto-pan");
        assert_eq!(stale_plan.requested_pan_y, -260.0);

        let mut fresh_top = base_req.clone();
        fresh_top.tap_normalized_y = 0.12;
        fresh_top.tap_age_ms = 500.0;
        let top_plan = viewport_ime_lift_plan_chips()
            .run(&DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY, fresh_top)
            .unwrap();
        assert_eq!(top_plan.action, "apply-auto-pan");
        assert_eq!(top_plan.requested_pan_y, 0.0);

        let mut manual = base_req.clone();
        manual.current_pan_y = -90.0;
        let manual_plan = viewport_ime_lift_plan_chips()
            .run(&DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY, manual)
            .unwrap();
        assert!(manual_plan.manual_pan_active);
        assert_eq!(manual_plan.action, "preserve-manual-pan-y");
    }

    #[test]
    fn ime_lift_plan_respects_cold_table_swap_for_remaining_overlay() {
        let req = RemoteWindowImeLiftRequest {
            base_surface_height: 580.0,
            base_surface_clip_height: 0.0,
            current_surface_height: 310.0,
            base_rect_top: 0.0,
            base_rect_height: 519.0,
            bottom_inset_px: 48.0,
            bottom_chrome_inset_px: 48.0,
            keyboard_occlusion_px: 340.0,
            quick_bar_height_px: 56.0,
            extra_bottom_dock_height_px: 56.0,
            persistent_bottom_dock_reserve_px: 56.0,
            has_tap_anchor: false,
            tap_normalized_y: 1.0,
            tap_age_ms: -1.0,
            tap_freshness_window_ms: 4000.0,
            has_prev_auto_pan: false,
            current_pan_y: 0.0,
            prev_auto_pan_y: 0.0,
            width_fit: false,
            fullscreen_target_locked: true,
        };
        let default_out = viewport_ime_lift_plan_chips()
            .run(&DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY, req.clone())
            .unwrap();
        assert_eq!(default_out.remaining_keyboard_overlay_px, 0.0);

        const SWAPPED_OVERLAY: &[RemainingKeyboardOverlayRule] = &[
            RemainingKeyboardOverlayRule::new(false, None, None, "zero"),
            RemainingKeyboardOverlayRule::new(true, Some(true), Some(false), "raw-difference"),
            RemainingKeyboardOverlayRule::new(true, Some(true), Some(true), "clamped-partial-lift"),
            RemainingKeyboardOverlayRule::new(true, Some(false), None, "raw-difference"),
        ];
        let swapped_policy = ViewportImeProjectionColdPolicy {
            remaining_overlay_modes: SWAPPED_OVERLAY,
            ..DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY
        };
        let swapped_out = viewport_ime_lift_plan_chips()
            .run(&swapped_policy, req)
            .unwrap();
        assert_eq!(swapped_out.remaining_keyboard_overlay_px, 70.0);
    }

    #[test]
    fn keyboard_projection_preserves_pre_ime_orientation_for_harmony_portrait_and_foldable() {
        let pura_x = viewport_keyboard_projection_chips()
            .run(
                &DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY,
                KeyboardViewportProjectionRequest {
                    reported_keyboard_inset_px: 280.0,
                    device_pixel_ratio: 3.0,
                    layout_viewport_width: 394.0,
                    stable_layout_viewport_height: 667.0,
                    current_layout_viewport_height: 387.0,
                    raw_shell_height: 387.0,
                    visual_viewport_height: 387.0,
                    visual_viewport_offset_top: 0.0,
                    has_visual_viewport: true,
                    is_android: false,
                    terminal_keyboard_requested: true,
                    viewport_already_resized_override: None,
                },
            )
            .unwrap();
        assert_eq!(pura_x.orientation_viewport_height, 667.0);
        assert!(!pura_x.is_landscape);
        assert_eq!(pura_x.actual_layout_shrink_px, 280.0);
        assert!(pura_x.viewport_already_resized);
        assert!(pura_x.ime_active);

        let foldable = viewport_keyboard_projection_chips()
            .run(
                &DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY,
                KeyboardViewportProjectionRequest {
                    reported_keyboard_inset_px: 280.0,
                    device_pixel_ratio: 3.0,
                    layout_viewport_width: 643.0,
                    stable_layout_viewport_height: 667.0,
                    current_layout_viewport_height: 387.0,
                    raw_shell_height: 387.0,
                    visual_viewport_height: 387.0,
                    visual_viewport_offset_top: 0.0,
                    has_visual_viewport: true,
                    is_android: false,
                    terminal_keyboard_requested: true,
                    viewport_already_resized_override: None,
                },
            )
            .unwrap();
        assert_eq!(foldable.orientation_viewport_height, 667.0);
        assert!(!foldable.is_landscape);
        assert_eq!(foldable.actual_layout_shrink_px, 280.0);

        let real_landscape = viewport_keyboard_projection_chips()
            .run(
                &DEFAULT_VIEWPORT_IME_PROJECTION_COLD_POLICY,
                KeyboardViewportProjectionRequest {
                    reported_keyboard_inset_px: 0.0,
                    device_pixel_ratio: 2.0,
                    layout_viewport_width: 800.0,
                    stable_layout_viewport_height: 394.0,
                    current_layout_viewport_height: 394.0,
                    raw_shell_height: 394.0,
                    visual_viewport_height: 394.0,
                    visual_viewport_offset_top: 0.0,
                    has_visual_viewport: true,
                    is_android: false,
                    terminal_keyboard_requested: false,
                    viewport_already_resized_override: None,
                },
            )
            .unwrap();
        assert_eq!(real_landscape.orientation_viewport_height, 394.0);
        assert!(real_landscape.is_landscape);
    }
}
