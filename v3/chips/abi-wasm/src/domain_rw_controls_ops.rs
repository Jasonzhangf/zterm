//! Cold-path JSON dispatch for op `39` (`virtual_controls_eval`):
//! covers `l1-remote-window::{virtual_controls, virtual_controls_state}`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_remote_window::{
    add_custom_virtual_key_widget, add_virtual_control_widget,
    apply_virtual_control_layout_profile, clamp_virtual_control_coord,
    create_default_virtual_controls_state, create_virtual_control_widgets_for_profile,
    format_virtual_control_action_summary, format_virtual_control_key_spec,
    move_virtual_control_dock, move_virtual_control_widget, normalize_virtual_controls_state,
    parse_virtual_control_key_expression, parse_virtual_control_key_from_keyboard_event,
    remove_virtual_control_widget, reset_default_virtual_controls,
    resolve_virtual_control_drag_mode, resolve_virtual_control_layer_active,
    resolve_virtual_control_modifier, resolve_virtual_control_tap_action,
    set_virtual_controls_opacity_mode, set_virtual_controls_visible,
    toggle_virtual_control_collapsed, update_custom_virtual_key_widget,
    virtual_controls_need_cursor, VirtualControlDragIn, VirtualControlDragMode,
    VirtualControlKeySpec, VirtualControlKind, VirtualControlLayerIn,
    VirtualControlLayoutProfileId, VirtualControlModifierKind, VirtualControlOpacityMode,
    VirtualControlTapActionKind, VirtualControlWidget, VirtualControlsState,
    DEFAULT_VIRTUAL_CONTROLS_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_VIRTUAL_CONTROLS_EVAL: u32 = 39;

macro_rules! vc_enum {
    ($wire:ident <-> $domain:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum $wire { $($variant),+ }
        impl From<$wire> for $domain {
            fn from(v: $wire) -> Self { match v { $($wire::$variant => $domain::$variant),+ } }
        }
        impl From<$domain> for $wire {
            fn from(v: $domain) -> Self { match v { $($domain::$variant => $wire::$variant),+ } }
        }
    };
}

vc_enum!(WireModKind <-> VirtualControlModifierKind { Ctrl, Alt, Shift, Meta });
vc_enum!(WireControlKind <-> VirtualControlKind {
    VirtualMouse, VirtualWheel, MouseLeft, MouseRight, MouseMiddle, VirtualDpad, VirtualKey,
});
vc_enum!(WireProfileId <-> VirtualControlLayoutProfileId {
    MinimalTouch, StandardDesktop, CompactMouse, DpadGame, OfficeFull,
});
vc_enum!(WireOpacityMode <-> VirtualControlOpacityMode { Standard, Translucent });
vc_enum!(WireDragMode <-> VirtualControlDragMode { ImmediateDrag, LongPressDrag, WidgetLocal });
vc_enum!(WireTapAction <-> VirtualControlTapActionKind {
    None, LatchedModifier, KeySequence, TextSequence, SingleKey,
});

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireKeySpec {
    key: String,
    code: String,
    #[serde(default)]
    ctrl_key: bool,
    #[serde(default)]
    shift_key: bool,
    #[serde(default)]
    alt_key: bool,
    #[serde(default)]
    meta_key: bool,
}

impl From<WireKeySpec> for VirtualControlKeySpec {
    fn from(w: WireKeySpec) -> Self {
        Self {
            key: w.key,
            code: w.code,
            ctrl_key: w.ctrl_key,
            shift_key: w.shift_key,
            alt_key: w.alt_key,
            meta_key: w.meta_key,
        }
    }
}

impl From<VirtualControlKeySpec> for WireKeySpec {
    fn from(s: VirtualControlKeySpec) -> Self {
        Self {
            key: s.key,
            code: s.code,
            ctrl_key: s.ctrl_key,
            shift_key: s.shift_key,
            alt_key: s.alt_key,
            meta_key: s.meta_key,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireWidget {
    id: String,
    kind: WireControlKind,
    label: String,
    x_pct: f64,
    y_pct: f64,
    #[serde(default)]
    collapsed: Option<bool>,
    #[serde(default)]
    key_spec: Option<WireKeySpec>,
    #[serde(default)]
    key_sequence: Vec<WireKeySpec>,
    #[serde(default)]
    text_sequence: Option<String>,
}

impl From<WireWidget> for VirtualControlWidget {
    fn from(w: WireWidget) -> Self {
        Self {
            id: w.id,
            kind: w.kind.into(),
            label: w.label,
            x_pct: w.x_pct,
            y_pct: w.y_pct,
            collapsed: w.collapsed,
            key_spec: w.key_spec.map(Into::into),
            key_sequence: w.key_sequence.into_iter().map(Into::into).collect(),
            text_sequence: w.text_sequence,
        }
    }
}

impl From<VirtualControlWidget> for WireWidget {
    fn from(w: VirtualControlWidget) -> Self {
        Self {
            id: w.id,
            kind: w.kind.into(),
            label: w.label,
            x_pct: w.x_pct,
            y_pct: w.y_pct,
            collapsed: w.collapsed,
            key_spec: w.key_spec.map(Into::into),
            key_sequence: w.key_sequence.into_iter().map(Into::into).collect(),
            text_sequence: w.text_sequence,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireState {
    visible: bool,
    profile_id: WireProfileId,
    opacity_mode: WireOpacityMode,
    dock_x_pct: f64,
    dock_y_pct: f64,
    widgets: Vec<WireWidget>,
}

impl From<WireState> for VirtualControlsState {
    fn from(s: WireState) -> Self {
        Self {
            visible: s.visible,
            profile_id: s.profile_id.into(),
            opacity_mode: s.opacity_mode.into(),
            dock_x_pct: s.dock_x_pct,
            dock_y_pct: s.dock_y_pct,
            widgets: s.widgets.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<VirtualControlsState> for WireState {
    fn from(s: VirtualControlsState) -> Self {
        Self {
            visible: s.visible,
            profile_id: s.profile_id.into(),
            opacity_mode: s.opacity_mode.into(),
            dock_x_pct: s.dock_x_pct,
            dock_y_pct: s.dock_y_pct,
            widgets: s.widgets.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum VirtualControlsReq {
    #[serde(rename_all = "camelCase")]
    ResolveModifier { spec: Option<WireKeySpec> },
    #[serde(rename_all = "camelCase")]
    ParseKeyExpression { raw: String },
    #[serde(rename_all = "camelCase")]
    ParseKeyFromEvent {
        key: String,
        code: String,
        #[serde(default)]
        ctrl_key: bool,
        #[serde(default)]
        alt_key: bool,
        #[serde(default)]
        shift_key: bool,
        #[serde(default)]
        meta_key: bool,
    },
    #[serde(rename_all = "camelCase")]
    FormatKeySpec { spec: WireKeySpec },
    #[serde(rename_all = "camelCase")]
    FormatActionSummary {
        #[serde(default)]
        key_spec: Option<WireKeySpec>,
        #[serde(default)]
        key_sequence: Vec<WireKeySpec>,
        #[serde(default)]
        text_sequence: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ResolveTapAction {
        has_key_sequence: bool,
        has_text_sequence: bool,
        #[serde(default)]
        key_spec: Option<WireKeySpec>,
    },
    #[serde(rename_all = "camelCase")]
    ResolveLayerActive {
        is_target_locked: bool,
        is_interactive_mode: bool,
        interaction_enabled: bool,
        has_input_authority: bool,
        pip_active: bool,
        target_suppressed: bool,
    },
    #[serde(rename_all = "camelCase")]
    ClampCoord { value: f64, is_y_axis: bool },
    #[serde(rename_all = "camelCase")]
    ResolveDragMode {
        kind: WireControlKind,
        collapsed: bool,
        editing: bool,
        is_drag_handle: bool,
        is_scroll_zone: bool,
    },
    DefaultState,
    #[serde(rename_all = "camelCase")]
    WidgetsForProfile { profile_id: WireProfileId },
    #[serde(rename_all = "camelCase")]
    NormalizeState {
        #[serde(default)]
        visible: Option<bool>,
        #[serde(default)]
        profile_wire: Option<String>,
        #[serde(default)]
        opacity_wire: Option<String>,
        #[serde(default)]
        dock_x_pct: Option<f64>,
        #[serde(default)]
        dock_y_pct: Option<f64>,
        #[serde(default)]
        widgets: Option<Vec<WireWidget>>,
    },
    #[serde(rename_all = "camelCase")]
    SetVisible { state: WireState, visible: bool },
    #[serde(rename_all = "camelCase")]
    ApplyProfile { state: WireState, profile_id: WireProfileId },
    #[serde(rename_all = "camelCase")]
    MoveDock { state: WireState, x_pct: f64, y_pct: f64 },
    #[serde(rename_all = "camelCase")]
    SetOpacityMode { state: WireState, opacity_mode: WireOpacityMode },
    #[serde(rename_all = "camelCase")]
    AddWidget { state: WireState, preset_id: String },
    #[serde(rename_all = "camelCase")]
    AddCustomKey {
        state: WireState,
        id: String,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        key_spec: Option<WireKeySpec>,
        #[serde(default)]
        key_sequence: Vec<WireKeySpec>,
        #[serde(default)]
        text_sequence: Option<String>,
        #[serde(default)]
        x_pct: Option<f64>,
        #[serde(default)]
        y_pct: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    UpdateCustomKey {
        state: WireState,
        widget_id: String,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        key_spec: Option<WireKeySpec>,
        #[serde(default)]
        key_sequence: Vec<WireKeySpec>,
        #[serde(default)]
        text_sequence: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    RemoveWidget { state: WireState, widget_id: String },
    #[serde(rename_all = "camelCase")]
    MoveWidget { state: WireState, widget_id: String, x_pct: f64, y_pct: f64 },
    #[serde(rename_all = "camelCase")]
    ToggleCollapsed { state: WireState, widget_id: String },
    #[serde(rename_all = "camelCase")]
    ResetDefault { visible: bool },
    #[serde(rename_all = "camelCase")]
    NeedCursor { state: WireState },
}

#[derive(Serialize)]
#[serde(untagged)]
enum VirtualControlsResp {
    Modifier { modifier: Option<WireModKind> },
    Spec { spec: Option<WireKeySpec> },
    Text { text: String },
    Summary { summary: String },
    TapAction { action: WireTapAction },
    Active { active: bool },
    Value { value: f64 },
    DragMode { mode: WireDragMode },
    State { state: WireState },
    Widgets { widgets: Vec<WireWidget> },
    NeedCursor { #[serde(rename = "needCursor")] need_cursor: bool },
}

pub(crate) fn dispatch_virtual_controls(req_bytes: &[u8]) -> Result<Vec<u8>, i32> {
    run_json(req_bytes, |req: VirtualControlsReq| match req {
        VirtualControlsReq::ResolveModifier { spec } => {
            let dom = spec.map(VirtualControlKeySpec::from);
            Ok(VirtualControlsResp::Modifier {
                modifier: resolve_virtual_control_modifier(dom.as_ref()).map(Into::into),
            })
        }
        VirtualControlsReq::ParseKeyExpression { raw } => Ok(VirtualControlsResp::Spec {
            spec: parse_virtual_control_key_expression(&raw).map(Into::into),
        }),
        VirtualControlsReq::ParseKeyFromEvent { key, code, ctrl_key, alt_key, shift_key, meta_key } => {
            Ok(VirtualControlsResp::Spec {
                spec: parse_virtual_control_key_from_keyboard_event(
                    &key, &code, ctrl_key, alt_key, shift_key, meta_key,
                )
                .map(Into::into),
            })
        }
        VirtualControlsReq::FormatKeySpec { spec } => Ok(VirtualControlsResp::Text {
            text: format_virtual_control_key_spec(&spec.into()),
        }),
        VirtualControlsReq::FormatActionSummary { key_spec, key_sequence, text_sequence } => {
            let dom_spec = key_spec.map(VirtualControlKeySpec::from);
            let dom_seq: Vec<VirtualControlKeySpec> = key_sequence.into_iter().map(Into::into).collect();
            Ok(VirtualControlsResp::Summary {
                summary: format_virtual_control_action_summary(
                    dom_spec.as_ref(), &dom_seq, text_sequence.as_deref(),
                ),
            })
        }
        VirtualControlsReq::ResolveTapAction { has_key_sequence, has_text_sequence, key_spec } => {
            let dom_spec = key_spec.map(VirtualControlKeySpec::from);
            let action = resolve_virtual_control_tap_action(
                &DEFAULT_VIRTUAL_CONTROLS_POLICY,
                has_key_sequence,
                has_text_sequence,
                dom_spec.as_ref(),
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(VirtualControlsResp::TapAction { action: action.into() })
        }
        VirtualControlsReq::ResolveLayerActive {
            is_target_locked, is_interactive_mode, interaction_enabled,
            has_input_authority, pip_active, target_suppressed,
        } => {
            let active = resolve_virtual_control_layer_active(
                &DEFAULT_VIRTUAL_CONTROLS_POLICY,
                VirtualControlLayerIn {
                    is_target_locked, is_interactive_mode, interaction_enabled,
                    has_input_authority, pip_active, target_suppressed,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(VirtualControlsResp::Active { active })
        }
        VirtualControlsReq::ClampCoord { value, is_y_axis } => Ok(VirtualControlsResp::Value {
            value: clamp_virtual_control_coord(value, is_y_axis),
        }),
        VirtualControlsReq::ResolveDragMode { kind, collapsed, editing, is_drag_handle, is_scroll_zone } => {
            let mode = resolve_virtual_control_drag_mode(
                &DEFAULT_VIRTUAL_CONTROLS_POLICY,
                VirtualControlDragIn {
                    kind: kind.into(), collapsed, editing, is_drag_handle, is_scroll_zone,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(VirtualControlsResp::DragMode { mode: mode.into() })
        }
        VirtualControlsReq::DefaultState => Ok(VirtualControlsResp::State {
            state: create_default_virtual_controls_state().into(),
        }),
        VirtualControlsReq::WidgetsForProfile { profile_id } => Ok(VirtualControlsResp::Widgets {
            widgets: create_virtual_control_widgets_for_profile(profile_id.into())
                .into_iter().map(Into::into).collect(),
        }),
        VirtualControlsReq::NormalizeState { visible, profile_wire, opacity_wire, dock_x_pct, dock_y_pct, widgets } => {
            Ok(VirtualControlsResp::State {
                state: normalize_virtual_controls_state(
                    visible,
                    profile_wire.as_deref(),
                    opacity_wire.as_deref(),
                    dock_x_pct,
                    dock_y_pct,
                    widgets.map(|list| list.into_iter().map(Into::into).collect()),
                ).into(),
            })
        }
        VirtualControlsReq::SetVisible { state, visible } => Ok(VirtualControlsResp::State {
            state: set_virtual_controls_visible(&state.into(), visible).into(),
        }),
        VirtualControlsReq::ApplyProfile { state, profile_id } => Ok(VirtualControlsResp::State {
            state: apply_virtual_control_layout_profile(&state.into(), profile_id.into()).into(),
        }),
        VirtualControlsReq::MoveDock { state, x_pct, y_pct } => Ok(VirtualControlsResp::State {
            state: move_virtual_control_dock(&state.into(), x_pct, y_pct).into(),
        }),
        VirtualControlsReq::SetOpacityMode { state, opacity_mode } => Ok(VirtualControlsResp::State {
            state: set_virtual_controls_opacity_mode(&state.into(), opacity_mode.into()).into(),
        }),
        VirtualControlsReq::AddWidget { state, preset_id } => Ok(VirtualControlsResp::State {
            state: add_virtual_control_widget(&state.into(), &preset_id).into(),
        }),
        VirtualControlsReq::AddCustomKey { state, id, label, key_spec, key_sequence, text_sequence, x_pct, y_pct } => {
            Ok(VirtualControlsResp::State {
                state: add_custom_virtual_key_widget(
                    &state.into(),
                    id,
                    label.as_deref(),
                    key_spec.map(Into::into),
                    key_sequence.into_iter().map(Into::into).collect(),
                    text_sequence,
                    x_pct,
                    y_pct,
                ).into(),
            })
        }
        VirtualControlsReq::UpdateCustomKey { state, widget_id, label, key_spec, key_sequence, text_sequence } => {
            Ok(VirtualControlsResp::State {
                state: update_custom_virtual_key_widget(
                    &state.into(),
                    &widget_id,
                    label.as_deref(),
                    key_spec.map(Into::into),
                    key_sequence.into_iter().map(Into::into).collect(),
                    text_sequence,
                ).into(),
            })
        }
        VirtualControlsReq::RemoveWidget { state, widget_id } => Ok(VirtualControlsResp::State {
            state: remove_virtual_control_widget(&state.into(), &widget_id).into(),
        }),
        VirtualControlsReq::MoveWidget { state, widget_id, x_pct, y_pct } => Ok(VirtualControlsResp::State {
            state: move_virtual_control_widget(&state.into(), &widget_id, x_pct, y_pct).into(),
        }),
        VirtualControlsReq::ToggleCollapsed { state, widget_id } => Ok(VirtualControlsResp::State {
            state: toggle_virtual_control_collapsed(&state.into(), &widget_id).into(),
        }),
        VirtualControlsReq::ResetDefault { visible } => Ok(VirtualControlsResp::State {
            state: reset_default_virtual_controls(visible).into(),
        }),
        VirtualControlsReq::NeedCursor { state } => Ok(VirtualControlsResp::NeedCursor {
            need_cursor: virtual_controls_need_cursor(&state.into()),
        }),
    })
}
