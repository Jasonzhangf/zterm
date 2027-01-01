// @chip:circuit-pure
//! Pure virtual control key expression parsing, formatting, modifier resolution,
//! coordinate clamping, tap action, layer activation, and drag-mode policy chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use std::collections::BTreeSet;

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, Tagged, ANY, IS, NOT},
    identity::AliasRow,
    logic, lut, mux,
};
use zterm_v3_l0::flag_decide::{decide_tagged_flags, FlagDecisionPolicy};

pub const VIRTUAL_CONTROLS_CHIP_ID: &str = "l1.remote_window.virtual_controls";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualControlModifierKind {
    Ctrl = 0,
    Alt = 1,
    Shift = 2,
    Meta = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualControlKind {
    VirtualMouse = 0,
    VirtualWheel = 1,
    MouseLeft = 2,
    MouseRight = 3,
    MouseMiddle = 4,
    VirtualDpad = 5,
    VirtualKey = 6,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualControlLayoutProfileId {
    MinimalTouch = 0,
    StandardDesktop = 1,
    CompactMouse = 2,
    DpadGame = 3,
    OfficeFull = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualControlOpacityMode {
    Standard = 0,
    Translucent = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualControlDragMode {
    ImmediateDrag = 0,
    LongPressDrag = 1,
    WidgetLocal = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtualControlTapActionKind {
    None = 0,
    LatchedModifier = 1,
    KeySequence = 2,
    TextSequence = 3,
    SingleKey = 4,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualControlKeySpec {
    pub key: String,
    pub code: String,
    pub ctrl_key: bool,
    pub shift_key: bool,
    pub alt_key: bool,
    pub meta_key: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VirtualControlLayerIn {
    pub is_target_locked: bool,
    pub is_interactive_mode: bool,
    pub interaction_enabled: bool,
    pub has_input_authority: bool,
    pub pip_active: bool,
    pub target_suppressed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VirtualControlDragIn {
    pub kind: VirtualControlKind,
    pub collapsed: bool,
    pub editing: bool,
    pub is_drag_handle: bool,
    pub is_scroll_zone: bool,
}

const _: () = assert!(core::mem::size_of::<VirtualControlLayerIn>() <= 128);
const _: () = assert!(core::mem::size_of::<VirtualControlDragIn>() <= 128);

// @table:protocols id=zterm_v3_l1_remote_window.vc_modifier_aliases direction=req_in
pub const VIRTUAL_CONTROL_MODIFIER_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "ctl", canonical: "ctrl" },
    AliasRow { alias: "control", canonical: "ctrl" },
    AliasRow { alias: "opt", canonical: "alt" },
    AliasRow { alias: "option", canonical: "alt" },
    AliasRow { alias: "shf", canonical: "shift" },
    AliasRow { alias: "super", canonical: "meta" },
    AliasRow { alias: "cmd", canonical: "meta" },
    AliasRow { alias: "command", canonical: "meta" },
    AliasRow { alias: "⌘", canonical: "meta" },
];

pub const MODIFIER_SPEC_TABLE: &[(VirtualControlModifierKind, (&str, &str, &str, &str))] = &[
    (VirtualControlModifierKind::Ctrl, ("ctrl", "Control", "ControlLeft", "ControlRight")),
    (VirtualControlModifierKind::Alt, ("alt", "Alt", "AltLeft", "AltRight")),
    (VirtualControlModifierKind::Shift, ("shift", "Shift", "ShiftLeft", "ShiftRight")),
    (VirtualControlModifierKind::Meta, ("meta", "Meta", "MetaLeft", "MetaRight")),
];

pub const STANDALONE_MOD_LABELS: &[(VirtualControlModifierKind, &str)] = &[
    (VirtualControlModifierKind::Ctrl, "Ctrl"),
    (VirtualControlModifierKind::Alt, "Alt"),
    (VirtualControlModifierKind::Shift, "Shift"),
    (VirtualControlModifierKind::Meta, "Super/⌘"),
];

pub const STANDALONE_MOD_CODES: &[&str] = &[
    "ControlLeft",
    "ControlRight",
    "AltLeft",
    "AltRight",
    "ShiftLeft",
    "ShiftRight",
    "MetaLeft",
    "MetaRight",
];

// (lowercase_alias, (key, code, shift_key))
// @table:protocols id=zterm_v3_l1_remote_window.vc_special_keys direction=req_in
pub const SPECIAL_KEY_ALIASES: &[(&str, (&str, &str, bool))] = &[
    ("esc", ("Escape", "Escape", false)),
    ("escape", ("Escape", "Escape", false)),
    ("tab", ("Tab", "Tab", false)),
    ("enter", ("Enter", "Enter", false)),
    ("return", ("Enter", "Enter", false)),
    ("cr", ("Enter", "Enter", false)),
    ("space", (" ", "Space", false)),
    ("spc", (" ", "Space", false)),
    ("bksp", ("Backspace", "Backspace", false)),
    ("bs", ("Backspace", "Backspace", false)),
    ("backspace", ("Backspace", "Backspace", false)),
    ("del", ("Delete", "Delete", false)),
    ("delete", ("Delete", "Delete", false)),
    ("ins", ("Insert", "Insert", false)),
    ("insert", ("Insert", "Insert", false)),
    ("up", ("ArrowUp", "ArrowUp", false)),
    ("arrowup", ("ArrowUp", "ArrowUp", false)),
    ("↑", ("ArrowUp", "ArrowUp", false)),
    ("down", ("ArrowDown", "ArrowDown", false)),
    ("arrowdown", ("ArrowDown", "ArrowDown", false)),
    ("↓", ("ArrowDown", "ArrowDown", false)),
    ("left", ("ArrowLeft", "ArrowLeft", false)),
    ("arrowleft", ("ArrowLeft", "ArrowLeft", false)),
    ("←", ("ArrowLeft", "ArrowLeft", false)),
    ("right", ("ArrowRight", "ArrowRight", false)),
    ("arrowright", ("ArrowRight", "ArrowRight", false)),
    ("→", ("ArrowRight", "ArrowRight", false)),
    ("home", ("Home", "Home", false)),
    ("end", ("End", "End", false)),
    ("pgup", ("PageUp", "PageUp", false)),
    ("pageup", ("PageUp", "PageUp", false)),
    ("pgdn", ("PageDown", "PageDown", false)),
    ("pagedown", ("PageDown", "PageDown", false)),
    ("plus", ("+", "Equal", true)),
    ("minus", ("-", "Minus", false)),
    ("comma", (",", "Comma", false)),
    ("period", (".", "Period", false)),
    ("slash", ("/", "Slash", false)),
    ("backslash", ("\\", "Backslash", false)),
    ("semicolon", (";", "Semicolon", false)),
    ("quote", ("'", "Quote", false)),
    ("backquote", ("`", "Backquote", false)),
    ("tilde", ("~", "Backquote", true)),
    ("caps", ("CapsLock", "CapsLock", false)),
    ("capslock", ("CapsLock", "CapsLock", false)),
];

pub const UNSHIFTED_SYMBOLS: &[(char, &str)] = &[
    ('-', "Minus"),
    ('=', "Equal"),
    ('[', "BracketLeft"),
    (']', "BracketRight"),
    ('\\', "Backslash"),
    (';', "Semicolon"),
    ('\'', "Quote"),
    (',', "Comma"),
    ('.', "Period"),
    ('/', "Slash"),
    ('`', "Backquote"),
];

pub const SHIFTED_SYMBOLS: &[(char, &str)] = &[
    ('!', "Digit1"),
    ('@', "Digit2"),
    ('#', "Digit3"),
    ('$', "Digit4"),
    ('%', "Digit5"),
    ('^', "Digit6"),
    ('&', "Digit7"),
    ('*', "Digit8"),
    ('(', "Digit9"),
    (')', "Digit0"),
    ('_', "Minus"),
    ('+', "Equal"),
    ('{', "BracketLeft"),
    ('}', "BracketRight"),
    ('|', "Backslash"),
    (':', "Semicolon"),
    ('"', "Quote"),
    ('<', "Comma"),
    ('>', "Period"),
    ('?', "Slash"),
    ('~', "Backquote"),
];

pub const KEY_DISPLAY_LABELS: &[(&str, &str)] = &[
    (" ", "Space"),
    ("Escape", "Esc"),
    ("Backspace", "Bksp"),
    ("Delete", "Del"),
    ("ArrowUp", "↑"),
    ("ArrowDown", "↓"),
    ("ArrowLeft", "←"),
    ("ArrowRight", "→"),
    ("PageUp", "PgUp"),
    ("PageDown", "PgDn"),
];

// Facts: [editing, is_mouse, collapsed, is_drag_handle, is_scroll_zone]
// @table:decisions id=zterm_v3_l1_remote_window.vc_drag_mode hit=unique
pub const VIRTUAL_CONTROL_DRAG_MODE_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY], out: VirtualControlDragMode::ImmediateDrag as u16 },
    FlagRow { when: [NOT, IS, IS, ANY, ANY], out: VirtualControlDragMode::ImmediateDrag as u16 },
    FlagRow { when: [NOT, IS, NOT, IS, ANY], out: VirtualControlDragMode::ImmediateDrag as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, IS], out: VirtualControlDragMode::WidgetLocal as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT], out: VirtualControlDragMode::ImmediateDrag as u16 },
    FlagRow { when: [NOT, NOT, ANY, IS, ANY], out: VirtualControlDragMode::ImmediateDrag as u16 },
    FlagRow { when: [NOT, NOT, ANY, NOT, IS], out: VirtualControlDragMode::WidgetLocal as u16 },
    FlagRow { when: [NOT, NOT, ANY, NOT, NOT], out: VirtualControlDragMode::LongPressDrag as u16 },
];

const DRAG_MODE_DECODE: &[(u16, VirtualControlDragMode)] = &[
    (VirtualControlDragMode::ImmediateDrag as u16, VirtualControlDragMode::ImmediateDrag),
    (VirtualControlDragMode::LongPressDrag as u16, VirtualControlDragMode::LongPressDrag),
    (VirtualControlDragMode::WidgetLocal as u16, VirtualControlDragMode::WidgetLocal),
];

// Facts: [has_key_sequence, has_text_sequence, has_key_spec, is_standalone_mod]
// @table:decisions id=zterm_v3_l1_remote_window.vc_tap_action hit=unique
pub const VIRTUAL_CONTROL_TAP_ACTION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: VirtualControlTapActionKind::KeySequence as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: VirtualControlTapActionKind::TextSequence as u16 },
    FlagRow { when: [NOT, NOT, IS, IS], out: VirtualControlTapActionKind::LatchedModifier as u16 },
    FlagRow { when: [NOT, NOT, IS, NOT], out: VirtualControlTapActionKind::SingleKey as u16 },
    FlagRow { when: [NOT, NOT, NOT, ANY], out: VirtualControlTapActionKind::None as u16 },
];

const TAP_ACTION_DECODE: &[(u16, VirtualControlTapActionKind)] = &[
    (VirtualControlTapActionKind::None as u16, VirtualControlTapActionKind::None),
    (VirtualControlTapActionKind::LatchedModifier as u16, VirtualControlTapActionKind::LatchedModifier),
    (VirtualControlTapActionKind::KeySequence as u16, VirtualControlTapActionKind::KeySequence),
    (VirtualControlTapActionKind::TextSequence as u16, VirtualControlTapActionKind::TextSequence),
    (VirtualControlTapActionKind::SingleKey as u16, VirtualControlTapActionKind::SingleKey),
];

// Facts: [is_target_locked, is_interactive_mode, interaction_enabled, has_input_authority, pip_active, target_suppressed]
// @table:decisions id=zterm_v3_l1_remote_window.vc_layer_active hit=unique
pub const VIRTUAL_CONTROL_LAYER_ACTIVE_ROWS: &[FlagRow<u16, 6>] = &[
    FlagRow { when: [IS, IS, IS, IS, NOT, NOT], out: 1 },
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [IS, IS, IS, NOT, ANY, ANY], out: 0 },
    FlagRow { when: [IS, IS, IS, IS, IS, ANY], out: 0 },
    FlagRow { when: [IS, IS, IS, IS, NOT, IS], out: 0 },
];

#[derive(Debug, Clone, Copy)]
pub struct VirtualControlsPolicy<'a> {
    pub drag_rows: &'a [FlagRow<u16, 5>],
    pub tap_rows: &'a [FlagRow<u16, 4>],
    pub layer_rows: &'a [FlagRow<u16, 6>],
}

pub const DEFAULT_VIRTUAL_CONTROLS_POLICY: VirtualControlsPolicy<'static> = VirtualControlsPolicy {
    drag_rows: VIRTUAL_CONTROL_DRAG_MODE_ROWS,
    tap_rows: VIRTUAL_CONTROL_TAP_ACTION_ROWS,
    layer_rows: VIRTUAL_CONTROL_LAYER_ACTIVE_ROWS,
};

pub(crate) const FLAG_BOOL_DECODE: &[(u16, bool)] = &[(0, false), (1, true)];

/// Shared `l0.flag_decide` + LUT decode helper across `l1-remote-window` policy chips.
pub(crate) fn eval_rw_flag_decode<T: Copy, const N: usize>(
    rows: &[FlagRow<u16, N>],
    facts: [bool; N],
    decode: &[(u16, T)],
    rule_err: &'static str,
    decode_err: &'static str,
) -> Result<T, &'static str> {
    let pol = FlagDecisionPolicy {
        rows,
        required_mask: 0,
        enforce_mask: false,
        deny_on_empty_mask: false,
    };
    let tagged = decide_tagged_flags(&pol, Tagged { value: facts, payload: () })
        .map_err(|_| rule_err)?;
    lut::lookup_value(decode, &tagged.value)?.ok_or(decode_err)
}

fn build_modifier_spec(mod_kind: VirtualControlModifierKind) -> Option<VirtualControlKeySpec> {
    lut::lookup_value(MODIFIER_SPEC_TABLE, &mod_kind)
        .ok()
        .flatten()
        .map(|(_, key, left_code, _)| VirtualControlKeySpec {
            key: key.to_owned(),
            code: left_code.to_owned(),
            ctrl_key: cmp::eq(mod_kind, VirtualControlModifierKind::Ctrl),
            alt_key: cmp::eq(mod_kind, VirtualControlModifierKind::Alt),
            shift_key: cmp::eq(mod_kind, VirtualControlModifierKind::Shift),
            meta_key: cmp::eq(mod_kind, VirtualControlModifierKind::Meta),
        })
}

fn parse_modifier_token(token: &str) -> Option<VirtualControlModifierKind> {
    let lower = token.to_lowercase();
    let canonical = pipeline_runtime::operators::identity::canonical_key(
        lower.as_str(),
        VIRTUAL_CONTROL_MODIFIER_ALIASES,
    )
    .ok()
    .unwrap_or(lower);
    MODIFIER_SPEC_TABLE
        .iter()
        .find(|(_, (name, _, _, _))| *name == canonical.as_str())
        .map(|(kind, _)| *kind)
}

pub fn resolve_virtual_control_modifier(
    spec: Option<&VirtualControlKeySpec>,
) -> Option<VirtualControlModifierKind> {
    mux::mux_opt_lazy(
        spec,
        |s| {
            MODIFIER_SPEC_TABLE
                .iter()
                .find(|(_, (_, key_name, left_code, right_code))| {
                    logic::or3(
                        s.code == *left_code,
                        s.code == *right_code,
                        s.key == *key_name,
                    )
                })
                .map(|(kind, _)| *kind)
        },
        || None,
    )
}

fn parse_function_key_token(token: &str) -> Option<VirtualControlKeySpec> {
    let upper = token.to_ascii_uppercase();
    let rest = upper.strip_prefix('F')?;
    let num = rest.parse::<u8>().ok()?;
    let valid = logic::and(cmp::ge(num, 1), cmp::le(num, 12));
    mux::gate_opt(
        valid,
        VirtualControlKeySpec {
            key: upper.clone(),
            code: upper,
            ctrl_key: false,
            shift_key: false,
            alt_key: false,
            meta_key: false,
        },
    )
}

fn single_ascii_char(token: &str) -> Option<char> {
    let mut chars = token.chars();
    let first = chars.next()?;
    let only_one = chars.next().is_none();
    mux::gate_opt(only_one, first)
}

fn resolve_single_key_token(token: &str) -> Option<VirtualControlKeySpec> {
    let lower = token.to_lowercase();
    let space = mux::gate_opt(
        token == " ",
        VirtualControlKeySpec {
            key: " ".to_owned(),
            code: "Space".to_owned(),
            ctrl_key: false,
            shift_key: false,
            alt_key: false,
            meta_key: false,
        },
    );
    let alias = lut::lookup_value(SPECIAL_KEY_ALIASES, &lower.as_str())
        .ok()
        .flatten()
        .map(|(key, code, shift_key)| VirtualControlKeySpec {
            key: key.to_owned(),
            code: code.to_owned(),
            ctrl_key: false,
            shift_key,
            alt_key: false,
            meta_key: false,
        });
    let fn_key = parse_function_key_token(token);
    let mod_key = parse_modifier_token(token).and_then(build_modifier_spec);
    let single = single_ascii_char(token);
    let alpha = single
        .filter(|ch| ch.is_ascii_alphabetic())
        .map(|ch| VirtualControlKeySpec {
            key: ch.to_ascii_lowercase().to_string(),
            code: format!("Key{}", ch.to_ascii_uppercase()),
            ctrl_key: false,
            shift_key: false,
            alt_key: false,
            meta_key: false,
        });
    let digit = single
        .filter(|ch| ch.is_ascii_digit())
        .map(|ch| VirtualControlKeySpec {
            key: ch.to_string(),
            code: format!("Digit{ch}"),
            ctrl_key: false,
            shift_key: false,
            alt_key: false,
            meta_key: false,
        });
    let unshifted = single.and_then(|ch| {
        lut::lookup_value(UNSHIFTED_SYMBOLS, &ch)
            .ok()
            .flatten()
            .map(|code| VirtualControlKeySpec {
                key: ch.to_string(),
                code: code.to_owned(),
                ctrl_key: false,
                shift_key: false,
                alt_key: false,
                meta_key: false,
            })
    });
    let shifted = single.and_then(|ch| {
        lut::lookup_value(SHIFTED_SYMBOLS, &ch)
            .ok()
            .flatten()
            .map(|code| VirtualControlKeySpec {
                key: ch.to_string(),
                code: code.to_owned(),
                ctrl_key: false,
                shift_key: true,
                alt_key: false,
                meta_key: false,
            })
    });
    mux::gate_opt(logic::not(token.is_empty()), ())
        .and_then(|_| space.or(alias).or(fn_key).or(mod_key).or(alpha).or(digit).or(unshifted).or(shifted))
}

fn parse_chord_key_parts(parts: &[String]) -> Option<VirtualControlKeySpec> {
    let last = parts.last()?;
    let head = parts.get(..parts.len().saturating_sub(1))?;
    let mods: Vec<Option<VirtualControlModifierKind>> =
        head.iter().map(|token| parse_modifier_token(token.as_str())).collect();
    let all_valid = mods.iter().all(Option::is_some);
    let mod_set: BTreeSet<u16> = mods.iter().filter_map(|m| m.map(|k| k as u16)).collect();
    let base = mux::gate_opt(all_valid, last.as_str()).and_then(resolve_single_key_token)?;
    let not_standalone_mod = resolve_virtual_control_modifier(Some(&base)).is_none();
    mux::gate_opt(
        not_standalone_mod,
        VirtualControlKeySpec {
            ctrl_key: logic::or(mod_set.contains(&(VirtualControlModifierKind::Ctrl as u16)), base.ctrl_key),
            alt_key: logic::or(mod_set.contains(&(VirtualControlModifierKind::Alt as u16)), base.alt_key),
            shift_key: logic::or(mod_set.contains(&(VirtualControlModifierKind::Shift as u16)), base.shift_key),
            meta_key: logic::or(mod_set.contains(&(VirtualControlModifierKind::Meta as u16)), base.meta_key),
            key: base.key,
            code: base.code,
        },
    )
}

pub fn parse_virtual_control_key_expression(raw: &str) -> Option<VirtualControlKeySpec> {
    let trimmed = raw.trim();
    let normalized = mux::mux2_owned(
        trimmed.ends_with("++"),
        format!("{}__PLUS__", trimmed.strip_suffix('+').unwrap_or(trimmed)),
        trimmed.to_owned(),
    );
    let parts: Vec<String> = mux::mux2_owned(
        trimmed.contains('+'),
        normalized
            .split('+')
            .map(|part| mux::mux2_owned(part == "__PLUS__", "+".to_owned(), part.trim().to_owned()))
            .filter(|part| logic::not(part.is_empty()))
            .collect::<Vec<String>>(),
        trimmed
            .split_whitespace()
            .map(str::to_owned)
            .collect::<Vec<String>>(),
    );
    let is_plain_single = logic::and(
        logic::not(trimmed.contains('+')),
        logic::not(trimmed.chars().any(char::is_whitespace)),
    );
    let direct_space = mux::gate_opt(
        raw == " ",
        VirtualControlKeySpec {
            key: " ".to_owned(),
            code: "Space".to_owned(),
            ctrl_key: false,
            shift_key: false,
            alt_key: false,
            meta_key: false,
        },
    );
    let direct_plus = mux::gate_opt(
        trimmed == "+",
        VirtualControlKeySpec {
            key: "+".to_owned(),
            code: "Equal".to_owned(),
            ctrl_key: false,
            shift_key: true,
            alt_key: false,
            meta_key: false,
        },
    );
    let body = mux::mux2_lazy(
        is_plain_single,
        trimmed,
        resolve_single_key_token,
        |_| {
            mux::mux2_lazy(
                cmp::eq(parts.len() as u64, 1),
                parts.as_slice(),
                |slice| slice.first().and_then(|s| resolve_single_key_token(s.as_str())),
                |slice| mux::gate_opt(cmp::gt(slice.len() as u64, 1), slice).and_then(parse_chord_key_parts),
            )
        },
    );
    mux::gate_opt(logic::not(raw.is_empty()), ()).and_then(|_| {
        direct_space.or_else(|| mux::gate_opt(logic::not(trimmed.is_empty()), ()).and_then(|_| direct_plus.or(body)))
    })
}

pub fn parse_virtual_control_key_from_keyboard_event(
    key: &str,
    code: &str,
    ctrl_key: bool,
    alt_key: bool,
    shift_key: bool,
    meta_key: bool,
) -> Option<VirtualControlKeySpec> {
    let invalid = logic::or3(
        logic::or(key.is_empty(), code.is_empty()),
        logic::or(key == "Process", key == "Unidentified"),
        STANDALONE_MOD_CODES.iter().any(|c| *c == code),
    );
    let is_alpha_code = logic::and3(
        cmp::eq(key.len() as u64, 1),
        key.bytes().all(|b| b.is_ascii_alphabetic()),
        logic::and(code.starts_with("Key"), cmp::eq(code.len() as u64, 4)),
    );
    let norm_key = mux::mux2_owned(is_alpha_code, key.to_ascii_lowercase(), key.to_owned());
    mux::gate_opt(
        logic::not(invalid),
        VirtualControlKeySpec {
            key: norm_key,
            code: code.to_owned(),
            ctrl_key,
            alt_key,
            shift_key,
            meta_key,
        },
    )
}

pub fn format_virtual_control_key_spec(spec: &VirtualControlKeySpec) -> String {
    let standalone = resolve_virtual_control_modifier(Some(spec))
        .and_then(|kind| lut::lookup_value(STANDALONE_MOD_LABELS, &kind).ok().flatten());
    let mapped_key = lut::lookup_value(KEY_DISPLAY_LABELS, &spec.key.as_str())
        .ok()
        .flatten()
        .map(str::to_owned);
    let lower_alpha = logic::and(
        cmp::eq(spec.key.len() as u64, 1),
        spec.key.bytes().all(|b| b.is_ascii_lowercase()),
    );
    let key_label = mapped_key.unwrap_or_else(|| {
        mux::mux2_owned(lower_alpha, spec.key.to_ascii_uppercase(), spec.key.clone())
    });
    let parts = [
        mux::mux2(spec.ctrl_key, "Ctrl", ""),
        mux::mux2(spec.alt_key, "Alt", ""),
        mux::mux2(spec.shift_key, "Shift", ""),
        mux::mux2(spec.meta_key, "⌘", ""),
        key_label.as_str(),
    ];
    let joined = parts
        .iter()
        .copied()
        .filter(|part| logic::not(part.is_empty()))
        .collect::<Vec<&str>>()
        .join("+");
    mux::mux_opt_lazy(standalone, str::to_owned, || joined)
}

pub fn format_virtual_control_action_summary(
    key_spec: Option<&VirtualControlKeySpec>,
    key_sequence: &[VirtualControlKeySpec],
    text_sequence: Option<&str>,
) -> String {
    let seq_text = mux::gate_opt(
        logic::not(key_sequence.is_empty()),
        key_sequence
            .iter()
            .map(format_virtual_control_key_spec)
            .collect::<Vec<String>>()
            .join(" → "),
    );
    let macro_text = text_sequence
        .filter(|s| logic::not(s.is_empty()))
        .map(|s| {
            let cleaned = s.strip_suffix('\r').unwrap_or(s);
            let with_enter = s.ends_with('\r');
            let base = mux::mux2(cleaned.is_empty(), "⏎", cleaned);
            mux::mux2_owned(with_enter, format!("{base} ⏎"), base.to_owned())
        });
    seq_text
        .or(macro_text)
        .or_else(|| key_spec.map(format_virtual_control_key_spec))
        .unwrap_or_default()
}

pub fn resolve_virtual_control_tap_action(
    policy: &VirtualControlsPolicy<'_>,
    has_key_sequence: bool,
    has_text_sequence: bool,
    key_spec: Option<&VirtualControlKeySpec>,
) -> Result<VirtualControlTapActionKind, &'static str> {
    let is_mod = resolve_virtual_control_modifier(key_spec).is_some();
    eval_rw_flag_decode(
        policy.tap_rows,
        [has_key_sequence, has_text_sequence, key_spec.is_some(), is_mod],
        TAP_ACTION_DECODE,
        "VC_TAP_ACTION_RULE_ERROR",
        "UNKNOWN_VC_TAP_ACTION",
    )
}

pub fn resolve_virtual_control_layer_active(
    policy: &VirtualControlsPolicy<'_>,
    input: VirtualControlLayerIn,
) -> Result<bool, &'static str> {
    eval_rw_flag_decode(
        policy.layer_rows,
        [
            input.is_target_locked,
            input.is_interactive_mode,
            input.interaction_enabled,
            input.has_input_authority,
            input.pip_active,
            input.target_suppressed,
        ],
        FLAG_BOOL_DECODE,
        "VC_LAYER_ACTIVE_RULE_ERROR",
        "UNKNOWN_VC_LAYER_ACTIVE",
    )
}

pub fn clamp_virtual_control_coord(value: f64, is_y_axis: bool) -> f64 {
    let min = mux::mux2(is_y_axis, 0.10_f64, 0.04_f64);
    let max = mux::mux2(is_y_axis, 0.90_f64, 0.96_f64);
    let rounded = (value * 10_000.0).round() / 10_000.0;
    mux::mux2(value.is_finite(), rounded.clamp(min, max), 0.5_f64)
}

pub fn resolve_virtual_control_drag_mode(
    policy: &VirtualControlsPolicy<'_>,
    input: VirtualControlDragIn,
) -> Result<VirtualControlDragMode, &'static str> {
    let is_mouse = cmp::eq(input.kind, VirtualControlKind::VirtualMouse);
    eval_rw_flag_decode(
        policy.drag_rows,
        [input.editing, is_mouse, input.collapsed, input.is_drag_handle, input.is_scroll_zone],
        DRAG_MODE_DECODE,
        "VC_DRAG_MODE_RULE_ERROR",
        "UNKNOWN_VC_DRAG_MODE",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_formats_key_expressions_and_events() {
        let b = parse_virtual_control_key_expression("B").unwrap();
        assert_eq!((b.key.as_str(), b.code.as_str()), ("b", "KeyB"));

        let chord = parse_virtual_control_key_expression("Ctrl+Shift+P").unwrap();
        assert_eq!(chord.key, "p");
        assert!(chord.ctrl_key && chord.shift_key && !chord.alt_key && !chord.meta_key);
        assert_eq!(format_virtual_control_key_spec(&chord), "Ctrl+Shift+P");

        let meta_sp = parse_virtual_control_key_expression("⌘+Space").unwrap();
        assert_eq!((meta_sp.key.as_str(), meta_sp.code.as_str(), meta_sp.meta_key), (" ", "Space", true));

        let ctrl_plus = parse_virtual_control_key_expression("Ctrl++").unwrap();
        assert_eq!((ctrl_plus.key.as_str(), ctrl_plus.code.as_str(), ctrl_plus.ctrl_key, ctrl_plus.shift_key), ("+", "Equal", true, true));

        assert!(parse_virtual_control_key_from_keyboard_event("Shift", "ShiftLeft", false, false, true, false).is_none());
        let evt = parse_virtual_control_key_from_keyboard_event("A", "KeyA", true, false, false, false).unwrap();
        assert_eq!((evt.key.as_str(), evt.code.as_str(), evt.ctrl_key), ("a", "KeyA", true));
        assert_eq!(format_virtual_control_action_summary(None, &[b, chord], None), "B → Ctrl+Shift+P");
        assert_eq!(format_virtual_control_action_summary(None, &[], Some("run\r")), "run ⏎");
    }

    #[test]
    fn drag_mode_tap_action_layer_active_and_coord_clamp() {
        let p = &DEFAULT_VIRTUAL_CONTROLS_POLICY;
        assert_eq!(
            resolve_virtual_control_drag_mode(
                p,
                VirtualControlDragIn { kind: VirtualControlKind::VirtualMouse, collapsed: false, editing: false, is_drag_handle: false, is_scroll_zone: true },
            ).unwrap(),
            VirtualControlDragMode::WidgetLocal
        );
        assert_eq!(
            resolve_virtual_control_drag_mode(
                p,
                VirtualControlDragIn { kind: VirtualControlKind::VirtualMouse, collapsed: false, editing: false, is_drag_handle: false, is_scroll_zone: false },
            ).unwrap(),
            VirtualControlDragMode::ImmediateDrag
        );
        assert_eq!(
            resolve_virtual_control_drag_mode(
                p,
                VirtualControlDragIn { kind: VirtualControlKind::VirtualKey, collapsed: false, editing: false, is_drag_handle: false, is_scroll_zone: false },
            ).unwrap(),
            VirtualControlDragMode::LongPressDrag
        );
        let mod_spec = parse_virtual_control_key_expression("Ctrl").unwrap();
        assert_eq!(resolve_virtual_control_tap_action(p, false, false, Some(&mod_spec)).unwrap(), VirtualControlTapActionKind::LatchedModifier);
        assert_eq!(resolve_virtual_control_tap_action(p, true, false, None).unwrap(), VirtualControlTapActionKind::KeySequence);
        assert_eq!(resolve_virtual_control_tap_action(p, false, true, None).unwrap(), VirtualControlTapActionKind::TextSequence);
        assert_eq!(clamp_virtual_control_coord(0.01, false), 0.04);
        assert_eq!(clamp_virtual_control_coord(0.99, true), 0.90);
        assert_eq!(clamp_virtual_control_coord(f64::NAN, false), 0.5);

        let active = VirtualControlLayerIn {
            is_target_locked: true,
            is_interactive_mode: true,
            interaction_enabled: true,
            has_input_authority: true,
            pip_active: false,
            target_suppressed: false,
        };
        assert!(resolve_virtual_control_layer_active(p, active).unwrap());
        assert!(!resolve_virtual_control_layer_active(p, VirtualControlLayerIn { pip_active: true, ..active }).unwrap());
        assert!(!resolve_virtual_control_layer_active(p, VirtualControlLayerIn { target_suppressed: true, ..active }).unwrap());
    }

    #[test]
    fn table_swap_mutates_drag_mode_and_tap_action() {
        const ALT_DRAG: &[FlagRow<u16, 5>] = &[
            FlagRow { when: [NOT, NOT, ANY, NOT, NOT], out: VirtualControlDragMode::ImmediateDrag as u16 },
        ];
        const ALT_TAP: &[FlagRow<u16, 4>] = &[
            FlagRow { when: [IS, ANY, ANY, ANY], out: VirtualControlTapActionKind::SingleKey as u16 },
        ];
        let alt = VirtualControlsPolicy { drag_rows: ALT_DRAG, tap_rows: ALT_TAP, ..DEFAULT_VIRTUAL_CONTROLS_POLICY };
        assert_eq!(
            resolve_virtual_control_drag_mode(
                &alt,
                VirtualControlDragIn { kind: VirtualControlKind::VirtualKey, collapsed: false, editing: false, is_drag_handle: false, is_scroll_zone: false },
            ).unwrap(),
            VirtualControlDragMode::ImmediateDrag
        );
        assert_eq!(resolve_virtual_control_tap_action(&alt, true, false, None).unwrap(), VirtualControlTapActionKind::SingleKey);
    }
}
