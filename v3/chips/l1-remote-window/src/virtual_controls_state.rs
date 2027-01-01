// @chip:circuit-pure
//! Pure virtual control state normalization and immutable state transitions.
//! Reuses `virtual_controls` primitives with zero I/O and zero handwritten branches.

use std::collections::BTreeSet;

use pipeline_runtime::operators::{cmp, logic, lut, mux};

use crate::virtual_controls::{
    clamp_virtual_control_coord, format_virtual_control_action_summary, VirtualControlKeySpec,
    VirtualControlKind, VirtualControlLayoutProfileId, VirtualControlOpacityMode,
};

pub const VIRTUAL_CONTROLS_STATE_CHIP_ID: &str = "l1.remote_window.virtual_controls_state";

#[derive(Debug, Clone, PartialEq)]
pub struct VirtualControlWidget {
    pub id: String,
    pub kind: VirtualControlKind,
    pub label: String,
    pub x_pct: f64,
    pub y_pct: f64,
    pub collapsed: Option<bool>,
    pub key_spec: Option<VirtualControlKeySpec>,
    pub key_sequence: Vec<VirtualControlKeySpec>,
    pub text_sequence: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VirtualControlsState {
    pub visible: bool,
    pub profile_id: VirtualControlLayoutProfileId,
    pub opacity_mode: VirtualControlOpacityMode,
    pub dock_x_pct: f64,
    pub dock_y_pct: f64,
    pub widgets: Vec<VirtualControlWidget>,
}

#[derive(Debug, Clone, Copy)]
pub struct VirtualControlPresetRow {
    pub preset_id: &'static str,
    pub kind: VirtualControlKind,
    pub label: &'static str,
    pub default_x_pct: f64,
    pub default_y_pct: f64,
    pub key: Option<&'static str>,
    pub code: Option<&'static str>,
    pub ctrl_key: bool,
    pub alt_key: bool,
    pub shift_key: bool,
    pub meta_key: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct VirtualControlProfileRow {
    pub profile_id: VirtualControlLayoutProfileId,
    pub wire_name: &'static str,
    pub preset_ids: &'static [&'static str],
    pub collapsed_ids: &'static [&'static str],
}

// @table:protocols id=zterm_v3_l1_remote_window.vc_preset_catalog direction=req_in
pub const VIRTUAL_CONTROL_PRESETS: &[VirtualControlPresetRow] = &[
    VirtualControlPresetRow { preset_id: "virtual-mouse", kind: VirtualControlKind::VirtualMouse, label: "虚拟鼠标", default_x_pct: 0.84, default_y_pct: 0.54, key: None, code: None, ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "virtual-wheel", kind: VirtualControlKind::VirtualWheel, label: "虚拟滑轮", default_x_pct: 0.92, default_y_pct: 0.75, key: None, code: None, ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "mouse-left", kind: VirtualControlKind::MouseLeft, label: "鼠标左键", default_x_pct: 0.12, default_y_pct: 0.24, key: None, code: None, ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "mouse-right", kind: VirtualControlKind::MouseRight, label: "鼠标右键", default_x_pct: 0.24, default_y_pct: 0.24, key: None, code: None, ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "mouse-middle", kind: VirtualControlKind::MouseMiddle, label: "鼠标中键", default_x_pct: 0.36, default_y_pct: 0.24, key: None, code: None, ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "virtual-dpad", kind: VirtualControlKind::VirtualDpad, label: "方向键盘", default_x_pct: 0.80, default_y_pct: 0.82, key: None, code: None, ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-esc", kind: VirtualControlKind::VirtualKey, label: "Esc", default_x_pct: 0.08, default_y_pct: 0.32, key: Some("Escape"), code: Some("Escape"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-tab", kind: VirtualControlKind::VirtualKey, label: "Tab", default_x_pct: 0.08, default_y_pct: 0.41, key: Some("Tab"), code: Some("Tab"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-ctrl", kind: VirtualControlKind::VirtualKey, label: "Ctrl", default_x_pct: 0.08, default_y_pct: 0.50, key: Some("Control"), code: Some("ControlLeft"), ctrl_key: true, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-alt", kind: VirtualControlKind::VirtualKey, label: "Alt", default_x_pct: 0.08, default_y_pct: 0.59, key: Some("Alt"), code: Some("AltLeft"), ctrl_key: false, alt_key: true, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-shift", kind: VirtualControlKind::VirtualKey, label: "Shift", default_x_pct: 0.08, default_y_pct: 0.68, key: Some("Shift"), code: Some("ShiftLeft"), ctrl_key: false, alt_key: false, shift_key: true, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-enter", kind: VirtualControlKind::VirtualKey, label: "Enter", default_x_pct: 0.08, default_y_pct: 0.77, key: Some("Enter"), code: Some("Enter"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-meta", kind: VirtualControlKind::VirtualKey, label: "Super/⌘", default_x_pct: 0.20, default_y_pct: 0.32, key: Some("Meta"), code: Some("MetaLeft"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: true },
    VirtualControlPresetRow { preset_id: "key-backspace", kind: VirtualControlKind::VirtualKey, label: "退格", default_x_pct: 0.20, default_y_pct: 0.41, key: Some("Backspace"), code: Some("Backspace"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-delete", kind: VirtualControlKind::VirtualKey, label: "Del", default_x_pct: 0.20, default_y_pct: 0.50, key: Some("Delete"), code: Some("Delete"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-space", kind: VirtualControlKind::VirtualKey, label: "Space", default_x_pct: 0.20, default_y_pct: 0.59, key: Some(" "), code: Some("Space"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-copy", kind: VirtualControlKind::VirtualKey, label: "复制", default_x_pct: 0.20, default_y_pct: 0.68, key: Some("c"), code: Some("KeyC"), ctrl_key: true, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-paste", kind: VirtualControlKind::VirtualKey, label: "粘贴", default_x_pct: 0.20, default_y_pct: 0.77, key: Some("v"), code: Some("KeyV"), ctrl_key: true, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-select-all", kind: VirtualControlKind::VirtualKey, label: "Ctrl+A", default_x_pct: 0.32, default_y_pct: 0.68, key: Some("a"), code: Some("KeyA"), ctrl_key: true, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-undo", kind: VirtualControlKind::VirtualKey, label: "Ctrl+Z", default_x_pct: 0.32, default_y_pct: 0.77, key: Some("z"), code: Some("KeyZ"), ctrl_key: true, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-find", kind: VirtualControlKind::VirtualKey, label: "搜索", default_x_pct: 0.88, default_y_pct: 0.24, key: Some("f"), code: Some("KeyF"), ctrl_key: true, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-alt-tab", kind: VirtualControlKind::VirtualKey, label: "切窗", default_x_pct: 0.32, default_y_pct: 0.32, key: Some("Tab"), code: Some("Tab"), ctrl_key: false, alt_key: true, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-super-d", kind: VirtualControlKind::VirtualKey, label: "桌面", default_x_pct: 0.32, default_y_pct: 0.41, key: Some("d"), code: Some("KeyD"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: true },
    VirtualControlPresetRow { preset_id: "key-maximize", kind: VirtualControlKind::VirtualKey, label: "最大化", default_x_pct: 0.14, default_y_pct: 0.24, key: Some("ArrowUp"), code: Some("ArrowUp"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: true },
    VirtualControlPresetRow { preset_id: "key-minimize", kind: VirtualControlKind::VirtualKey, label: "最小化", default_x_pct: 0.26, default_y_pct: 0.24, key: Some("ArrowDown"), code: Some("ArrowDown"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: true },
    VirtualControlPresetRow { preset_id: "key-back", kind: VirtualControlKind::VirtualKey, label: "Back", default_x_pct: 0.90, default_y_pct: 0.32, key: Some("ArrowLeft"), code: Some("ArrowLeft"), ctrl_key: false, alt_key: true, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-home", kind: VirtualControlKind::VirtualKey, label: "Home", default_x_pct: 0.32, default_y_pct: 0.50, key: Some("Home"), code: Some("Home"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-end", kind: VirtualControlKind::VirtualKey, label: "End", default_x_pct: 0.32, default_y_pct: 0.59, key: Some("End"), code: Some("End"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-pageup", kind: VirtualControlKind::VirtualKey, label: "PgUp", default_x_pct: 0.44, default_y_pct: 0.50, key: Some("PageUp"), code: Some("PageUp"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-pagedown", kind: VirtualControlKind::VirtualKey, label: "PgDn", default_x_pct: 0.44, default_y_pct: 0.59, key: Some("PageDown"), code: Some("PageDown"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-f5", kind: VirtualControlKind::VirtualKey, label: "F5", default_x_pct: 0.44, default_y_pct: 0.32, key: Some("F5"), code: Some("F5"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
    VirtualControlPresetRow { preset_id: "key-f11", kind: VirtualControlKind::VirtualKey, label: "F11", default_x_pct: 0.44, default_y_pct: 0.41, key: Some("F11"), code: Some("F11"), ctrl_key: false, alt_key: false, shift_key: false, meta_key: false },
];

// @table:protocols id=zterm_v3_l1_remote_window.vc_layout_profiles direction=req_in
pub const VIRTUAL_CONTROL_PROFILES: &[VirtualControlProfileRow] = &[
    VirtualControlProfileRow {
        profile_id: VirtualControlLayoutProfileId::MinimalTouch,
        wire_name: "minimal-touch",
        preset_ids: &["virtual-mouse"],
        collapsed_ids: &["virtual-mouse"],
    },
    VirtualControlProfileRow {
        profile_id: VirtualControlLayoutProfileId::StandardDesktop,
        wire_name: "rustdesk-standard",
        preset_ids: &["virtual-mouse", "virtual-wheel", "key-esc", "key-tab", "key-ctrl", "key-alt", "key-shift", "key-enter"],
        collapsed_ids: &[],
    },
    VirtualControlProfileRow {
        profile_id: VirtualControlLayoutProfileId::CompactMouse,
        wire_name: "compact-mouse",
        preset_ids: &["virtual-mouse", "virtual-wheel", "key-esc", "key-enter"],
        collapsed_ids: &[],
    },
    VirtualControlProfileRow {
        profile_id: VirtualControlLayoutProfileId::DpadGame,
        wire_name: "dpad-game",
        preset_ids: &["virtual-mouse", "virtual-wheel", "virtual-dpad", "key-esc", "key-tab", "key-space", "key-shift"],
        collapsed_ids: &["virtual-mouse"],
    },
    VirtualControlProfileRow {
        profile_id: VirtualControlLayoutProfileId::OfficeFull,
        wire_name: "office-full",
        preset_ids: &["virtual-mouse", "virtual-wheel", "key-esc", "key-tab", "key-ctrl", "key-alt", "key-shift", "key-meta", "key-copy", "key-paste", "key-backspace", "key-enter"],
        collapsed_ids: &[],
    },
];

pub const OPACITY_WIRE_NAMES: &[(&str, VirtualControlOpacityMode)] = &[
    ("standard", VirtualControlOpacityMode::Standard),
    ("translucent", VirtualControlOpacityMode::Translucent),
];

fn preset_to_widget(preset: &VirtualControlPresetRow, collapsed: Option<bool>) -> VirtualControlWidget {
    let key_spec = preset.key.zip(preset.code).map(|(k, c)| VirtualControlKeySpec {
        key: k.to_owned(),
        code: c.to_owned(),
        ctrl_key: preset.ctrl_key,
        shift_key: preset.shift_key,
        alt_key: preset.alt_key,
        meta_key: preset.meta_key,
    });
    VirtualControlWidget {
        id: preset.preset_id.to_owned(),
        kind: preset.kind,
        label: preset.label.to_owned(),
        x_pct: preset.default_x_pct,
        y_pct: preset.default_y_pct,
        collapsed,
        key_spec,
        key_sequence: Vec::new(),
        text_sequence: None,
    }
}

pub fn create_virtual_control_widgets_for_profile(
    profile_id: VirtualControlLayoutProfileId,
) -> Vec<VirtualControlWidget> {
    let profile = VIRTUAL_CONTROL_PROFILES
        .iter()
        .find(|row| cmp::eq(row.profile_id, profile_id))
        .unwrap_or(&VIRTUAL_CONTROL_PROFILES[0]);
    profile
        .preset_ids
        .iter()
        .filter_map(|preset_id| {
            VIRTUAL_CONTROL_PRESETS
                .iter()
                .find(|preset| preset.preset_id == *preset_id)
                .map(|preset| {
                    let is_mouse = cmp::eq(preset.kind, VirtualControlKind::VirtualMouse);
                    let collapsed = mux::gate_opt(
                        is_mouse,
                        profile.collapsed_ids.iter().any(|c| *c == preset.preset_id),
                    );
                    preset_to_widget(preset, collapsed)
                })
        })
        .collect()
}

pub fn create_default_virtual_controls_state() -> VirtualControlsState {
    VirtualControlsState {
        visible: true,
        profile_id: VirtualControlLayoutProfileId::MinimalTouch,
        opacity_mode: VirtualControlOpacityMode::Standard,
        dock_x_pct: 0.93,
        dock_y_pct: 0.22,
        widgets: create_virtual_control_widgets_for_profile(
            VirtualControlLayoutProfileId::MinimalTouch,
        ),
    }
}

fn normalize_key_spec_opt(raw: Option<VirtualControlKeySpec>) -> Option<VirtualControlKeySpec> {
    raw.filter(|s| logic::and(logic::not(s.key.is_empty()), logic::not(s.code.is_empty())))
}

fn normalize_widgets(raw_widgets: Vec<VirtualControlWidget>) -> Vec<VirtualControlWidget> {
    let mut seen = BTreeSet::<String>::new();
    raw_widgets
        .into_iter()
        .filter_map(|w| {
            let id = w.id.trim().to_owned();
            let label = w.label.trim().to_owned();
            let non_empty = logic::and(logic::not(id.is_empty()), logic::not(label.is_empty()));
            let fresh = mux::mux2_lazy(
                non_empty,
                (&mut seen, id.as_str()),
                |(set, key)| set.insert(key.to_owned()),
                |_| false,
            );
            mux::gate_opt(fresh, (id, label, w))
        })
        .map(|(id, label, w)| {
            let key_sequence: Vec<VirtualControlKeySpec> = w
                .key_sequence
                .into_iter()
                .filter_map(|step| normalize_key_spec_opt(Some(step)))
                .take(12)
                .collect();
            let text_sequence = w
                .text_sequence
                .filter(|s| logic::not(s.is_empty()))
                .map(|s| s.chars().take(512).collect::<String>());
            VirtualControlWidget {
                id,
                kind: w.kind,
                label,
                x_pct: clamp_virtual_control_coord(w.x_pct, false),
                y_pct: clamp_virtual_control_coord(w.y_pct, true),
                collapsed: w.collapsed,
                key_spec: normalize_key_spec_opt(w.key_spec),
                key_sequence,
                text_sequence,
            }
        })
        .collect()
}

pub fn normalize_virtual_controls_state(
    visible: Option<bool>,
    profile_wire: Option<&str>,
    opacity_wire: Option<&str>,
    dock_x_pct: Option<f64>,
    dock_y_pct: Option<f64>,
    widgets: Option<Vec<VirtualControlWidget>>,
) -> VirtualControlsState {
    let defaults = create_default_virtual_controls_state();
    let profile_id = profile_wire
        .and_then(|name| {
            VIRTUAL_CONTROL_PROFILES
                .iter()
                .find(|row| row.wire_name == name)
                .map(|row| row.profile_id)
        })
        .unwrap_or(defaults.profile_id);
    let opacity_mode = opacity_wire
        .and_then(|name| lut::lookup_value(OPACITY_WIRE_NAMES, &name).ok().flatten())
        .unwrap_or(defaults.opacity_mode);
    let resolved_widgets = widgets
        .map(normalize_widgets)
        .unwrap_or_else(|| create_virtual_control_widgets_for_profile(profile_id));
    VirtualControlsState {
        visible: visible.unwrap_or(defaults.visible),
        profile_id,
        opacity_mode,
        dock_x_pct: dock_x_pct
            .filter(|v| v.is_finite())
            .map(|v| clamp_virtual_control_coord(v, false))
            .unwrap_or(defaults.dock_x_pct),
        dock_y_pct: dock_y_pct
            .filter(|v| v.is_finite())
            .map(|v| clamp_virtual_control_coord(v, true))
            .unwrap_or(defaults.dock_y_pct),
        widgets: resolved_widgets,
    }
}

pub fn set_virtual_controls_visible(
    state: &VirtualControlsState,
    visible: bool,
) -> VirtualControlsState {
    let should_restore = logic::and(visible, state.widgets.is_empty());
    let widgets = mux::mux2_owned(
        should_restore,
        create_virtual_control_widgets_for_profile(state.profile_id),
        state.widgets.clone(),
    );
    VirtualControlsState {
        visible,
        widgets,
        ..state.clone()
    }
}

pub fn apply_virtual_control_layout_profile(
    state: &VirtualControlsState,
    profile_id: VirtualControlLayoutProfileId,
) -> VirtualControlsState {
    VirtualControlsState {
        visible: true,
        profile_id,
        widgets: create_virtual_control_widgets_for_profile(profile_id),
        ..state.clone()
    }
}

pub fn move_virtual_control_dock(
    state: &VirtualControlsState,
    x_pct: f64,
    y_pct: f64,
) -> VirtualControlsState {
    VirtualControlsState {
        dock_x_pct: clamp_virtual_control_coord(x_pct, false),
        dock_y_pct: clamp_virtual_control_coord(y_pct, true),
        ..state.clone()
    }
}

pub fn set_virtual_controls_opacity_mode(
    state: &VirtualControlsState,
    opacity_mode: VirtualControlOpacityMode,
) -> VirtualControlsState {
    VirtualControlsState {
        opacity_mode,
        ..state.clone()
    }
}

pub fn add_virtual_control_widget(
    state: &VirtualControlsState,
    preset_id: &str,
) -> VirtualControlsState {
    let preset = VIRTUAL_CONTROL_PRESETS
        .iter()
        .find(|item| item.preset_id == preset_id);
    let already_exists = state.widgets.iter().any(|w| w.id == preset_id);
    mux::mux_opt_lazy(
        preset,
        |p| {
            let mut next_widgets = state.widgets.clone();
            let collapsed = mux::gate_opt(cmp::eq(p.kind, VirtualControlKind::VirtualMouse), false);
            next_widgets.extend(mux::gate_opt(logic::not(already_exists), preset_to_widget(p, collapsed)));
            VirtualControlsState {
                visible: true,
                widgets: next_widgets,
                ..state.clone()
            }
        },
        || state.clone(),
    )
}

fn normalize_custom_action(
    label: Option<&str>,
    key_spec: Option<VirtualControlKeySpec>,
    key_sequence: Vec<VirtualControlKeySpec>,
    text_sequence: Option<String>,
) -> Option<(String, Option<VirtualControlKeySpec>, Vec<VirtualControlKeySpec>, Option<String>)> {
    let norm_seq: Vec<VirtualControlKeySpec> = key_sequence
        .into_iter()
        .filter_map(|item| normalize_key_spec_opt(Some(item)))
        .take(12)
        .collect();
    let norm_text = text_sequence
        .filter(|s| logic::not(s.is_empty()))
        .map(|s| s.chars().take(512).collect::<String>());
    let norm_key = mux::gate_opt(
        logic::and(norm_seq.is_empty(), norm_text.is_none()),
        key_spec,
    )
    .flatten()
    .and_then(|spec| normalize_key_spec_opt(Some(spec)));
    let has_action = logic::or3(
        norm_key.is_some(),
        logic::not(norm_seq.is_empty()),
        norm_text.is_some(),
    );
    let summary = format_virtual_control_action_summary(
        norm_key.as_ref(),
        &norm_seq,
        norm_text.as_deref(),
    );
    let fallback_label = mux::mux2(summary.is_empty(), "按键", summary.as_str());
    let trimmed = label.map(str::trim).unwrap_or("");
    let final_label: String = mux::mux2(trimmed.is_empty(), fallback_label, trimmed)
        .chars()
        .take(16)
        .collect();
    mux::gate_opt(has_action, (final_label, norm_key, norm_seq, norm_text))
}

#[allow(clippy::too_many_arguments)]
pub fn add_custom_virtual_key_widget(
    state: &VirtualControlsState,
    id: String,
    label: Option<&str>,
    key_spec: Option<VirtualControlKeySpec>,
    key_sequence: Vec<VirtualControlKeySpec>,
    text_sequence: Option<String>,
    x_pct: Option<f64>,
    y_pct: Option<f64>,
) -> VirtualControlsState {
    mux::mux_opt_lazy(
        normalize_custom_action(label, key_spec, key_sequence, text_sequence),
        |(final_label, norm_key, norm_seq, norm_text)| {
            let mut widgets = state.widgets.clone();
            widgets.push(VirtualControlWidget {
                id,
                kind: VirtualControlKind::VirtualKey,
                label: final_label,
                x_pct: clamp_virtual_control_coord(x_pct.unwrap_or(0.5), false),
                y_pct: clamp_virtual_control_coord(y_pct.unwrap_or(0.5), true),
                collapsed: None,
                key_spec: norm_key,
                key_sequence: norm_seq,
                text_sequence: norm_text,
            });
            VirtualControlsState {
                visible: true,
                widgets,
                ..state.clone()
            }
        },
        || state.clone(),
    )
}

pub fn update_custom_virtual_key_widget(
    state: &VirtualControlsState,
    widget_id: &str,
    label: Option<&str>,
    key_spec: Option<VirtualControlKeySpec>,
    key_sequence: Vec<VirtualControlKeySpec>,
    text_sequence: Option<String>,
) -> VirtualControlsState {
    mux::mux_opt_lazy(
        normalize_custom_action(label, key_spec, key_sequence, text_sequence),
        |(final_label, norm_key, norm_seq, norm_text)| VirtualControlsState {
            widgets: state
                .widgets
                .iter()
                .map(|w| {
                    let hit = logic::and(w.id == widget_id, cmp::eq(w.kind, VirtualControlKind::VirtualKey));
                    mux::mux2_owned(
                        hit,
                        VirtualControlWidget {
                            id: w.id.clone(),
                            kind: w.kind,
                            label: final_label.clone(),
                            x_pct: w.x_pct,
                            y_pct: w.y_pct,
                            collapsed: w.collapsed,
                            key_spec: norm_key.clone(),
                            key_sequence: norm_seq.clone(),
                            text_sequence: norm_text.clone(),
                        },
                        w.clone(),
                    )
                })
                .collect(),
            ..state.clone()
        },
        || state.clone(),
    )
}

pub fn remove_virtual_control_widget(
    state: &VirtualControlsState,
    widget_id: &str,
) -> VirtualControlsState {
    VirtualControlsState {
        widgets: state.widgets.iter().filter(|w| w.id != widget_id).cloned().collect(),
        ..state.clone()
    }
}

pub fn move_virtual_control_widget(
    state: &VirtualControlsState,
    widget_id: &str,
    x_pct: f64,
    y_pct: f64,
) -> VirtualControlsState {
    let clamped_x = clamp_virtual_control_coord(x_pct, false);
    let clamped_y = clamp_virtual_control_coord(y_pct, true);
    VirtualControlsState {
        widgets: state
            .widgets
            .iter()
            .map(|w| {
                let mut next = w.clone();
                next.x_pct = mux::mux2(w.id == widget_id, clamped_x, w.x_pct);
                next.y_pct = mux::mux2(w.id == widget_id, clamped_y, w.y_pct);
                next
            })
            .collect(),
        ..state.clone()
    }
}

pub fn toggle_virtual_control_collapsed(
    state: &VirtualControlsState,
    widget_id: &str,
) -> VirtualControlsState {
    VirtualControlsState {
        widgets: state
            .widgets
            .iter()
            .map(|w| {
                let mut next = w.clone();
                let toggled = Some(logic::not(w.collapsed.unwrap_or(false)));
                next.collapsed = mux::mux2(w.id == widget_id, toggled, w.collapsed);
                next
            })
            .collect(),
        ..state.clone()
    }
}

pub fn reset_default_virtual_controls(visible: bool) -> VirtualControlsState {
    VirtualControlsState {
        visible,
        ..create_default_virtual_controls_state()
    }
}

pub fn virtual_controls_need_cursor(state: &VirtualControlsState) -> bool {
    logic::and(
        state.visible,
        state.widgets.iter().any(|w| {
            logic::and(
                cmp::eq(w.kind, VirtualControlKind::VirtualMouse),
                logic::not(w.collapsed.unwrap_or(false)),
            )
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::virtual_controls::parse_virtual_control_key_expression;

    #[test]
    fn state_transitions_match_shared_virtual_controls_contract() {
        let mut s = create_default_virtual_controls_state();
        assert_eq!(s.profile_id, VirtualControlLayoutProfileId::MinimalTouch);
        assert_eq!(s.widgets.len(), 1);
        assert_eq!(s.widgets[0].collapsed, Some(true));
        assert!(!virtual_controls_need_cursor(&s));

        s = toggle_virtual_control_collapsed(&s, "virtual-mouse");
        assert!(virtual_controls_need_cursor(&s));
        s = toggle_virtual_control_collapsed(&s, "virtual-mouse");
        assert!(!virtual_controls_need_cursor(&s));

        s = apply_virtual_control_layout_profile(&s, VirtualControlLayoutProfileId::StandardDesktop);
        assert_eq!(s.widgets.len(), 8);
        assert!(virtual_controls_need_cursor(&s));

        s = set_virtual_controls_visible(&s, false);
        assert!(!virtual_controls_need_cursor(&s));

        s = apply_virtual_control_layout_profile(&s, VirtualControlLayoutProfileId::DpadGame);
        assert!(!virtual_controls_need_cursor(&s));
        assert!(s.widgets.iter().any(|w| w.kind == VirtualControlKind::VirtualDpad));

        s = move_virtual_control_dock(&s, 0.01, 0.99);
        assert_eq!((s.dock_x_pct, s.dock_y_pct), (0.04, 0.90));

        let k1 = parse_virtual_control_key_expression("Ctrl+B").unwrap();
        let k2 = parse_virtual_control_key_expression("C").unwrap();
        s = add_custom_virtual_key_widget(&s, "custom-1".to_owned(), Some(""), None, vec![k1, k2], None, Some(0.35), Some(0.65));
        let added = s.widgets.iter().find(|w| w.id == "custom-1").unwrap();
        assert_eq!(added.label, "Ctrl+B → C");

        s = update_custom_virtual_key_widget(&s, "custom-1", Some("分屏"), None, Vec::new(), Some("/split\r".to_owned()));
        let updated = s.widgets.iter().find(|w| w.id == "custom-1").unwrap();
        assert_eq!((updated.label.as_str(), updated.text_sequence.as_deref(), updated.x_pct), ("分屏", Some("/split\r"), 0.35));
        assert!(updated.key_sequence.is_empty());

        s = remove_virtual_control_widget(&s, "virtual-wheel");
        assert!(!s.widgets.iter().any(|w| w.id == "virtual-wheel"));

        let reset = reset_default_virtual_controls(true);
        assert_eq!(reset.widgets.len(), 1);
        assert!(!virtual_controls_need_cursor(&reset));
    }

    #[test]
    fn normalize_deduplicates_widgets_and_clamps_bounds() {
        let dup = VirtualControlWidget {
            id: " w1 ".to_owned(),
            kind: VirtualControlKind::VirtualKey,
            label: " Ok ".to_owned(),
            x_pct: -1.0,
            y_pct: 9.0,
            collapsed: None,
            key_spec: None,
            key_sequence: Vec::new(),
            text_sequence: Some("abc".to_owned()),
        };
        let norm = normalize_virtual_controls_state(
            Some(true),
            Some("compact-mouse"),
            Some("translucent"),
            Some(0.01),
            Some(0.99),
            Some(vec![dup.clone(), dup]),
        );
        assert_eq!(norm.profile_id, VirtualControlLayoutProfileId::CompactMouse);
        assert_eq!(norm.opacity_mode, VirtualControlOpacityMode::Translucent);
        assert_eq!((norm.dock_x_pct, norm.dock_y_pct), (0.04, 0.90));
        assert_eq!(norm.widgets.len(), 1);
        assert_eq!((norm.widgets[0].x_pct, norm.widgets[0].y_pct), (0.04, 0.90));
    }
}
