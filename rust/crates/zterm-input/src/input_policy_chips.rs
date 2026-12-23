//! Compile-time `#[compile_chips(typed)]` (`StaticChain::bind_chips`) circuits for
//! `zterm-input` policy branches:
//! - Windows key injection mode (`input.windows.key_injection`)
//! - Windows UIA editable hit (`input.windows.uia_editable`)
//! - Windows focused fallback (`input.windows.focused_fallback`)
//! - Windows Win32 editable class (`input.windows.win32_editable`)
//! - Windows pointer/click flag dispatch (`input.windows.pointer_dispatch`)
//! - macOS AX editable hit (`input.macos.editable_hit`)
//! - macOS AX focused fallback (`input.macos.focused_fallback`)
//! - macOS AX window focus guard (`input.macos.window_focus`)
//! - macOS text injection dispatch (`input.macos.text_dispatch`)
//! - macOS pointer event dispatch (`input.macos.pointer_event`)
//!
//! AppSDK Chip Spec §2.1, §3 & §4.1:
//! - Cold slot (`&C`): typed `XxxColdPolicy` holding frozen `@table:decisions` rows and thresholds.
//! - Hot slot (`I`): compact `Copy` fact structs; every port is size-locked to `<= 128` bytes.
//! - Rules are evaluated only through `appsdk_table_engine::{authorize, decide, find_rule}`.
//! - IO/FFI stays outside in `windows.rs`, `macos/mod.rs`, and `macos/ax_window.rs`.

use crate::windows_keyboard_table::{
    WindowsKeyInjectionFacts, WindowsKeyInjectionMode, WindowsKeyInjectionRule,
    WINDOWS_KEY_INJECTION_RULES,
};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::lut;

/// Copies up to `N` bytes of a UTF-8 role/class string into a fixed stack buffer.
pub fn pack_fixed_str<const N: usize>(s: &str) -> ([u8; N], u8) {
    let bytes = s.as_bytes();
    let len = bytes.len().min(N);
    let mut buf = [0u8; N];
    buf[..len].copy_from_slice(&bytes[..len]);
    (buf, len as u8)
}

fn unpack_fixed_str<'a, const N: usize>(buf: &'a [u8; N], len: u8) -> Result<&'a str, String> {
    let end = (len as usize).min(N);
    std::str::from_utf8(&buf[..end]).map_err(|_| "INPUT_CHIP_INVALID_UTF8".to_string())
}

// =============================================================================================
// Circuit 1: Windows key injection mode  (classify -> decide mode)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyInjectionColdPolicy {
    pub rules: &'static [WindowsKeyInjectionRule],
}

pub const DEFAULT_WINDOWS_KEY_INJECTION_COLD_POLICY: WindowsKeyInjectionColdPolicy =
    WindowsKeyInjectionColdPolicy {
        rules: WINDOWS_KEY_INJECTION_RULES,
    };

fn chip_classify_windows_key_facts(
    _cold: &WindowsKeyInjectionColdPolicy,
    facts: WindowsKeyInjectionFacts,
) -> Result<WindowsKeyInjectionFacts, String> {
    Ok(facts)
}

fn chip_decide_windows_key_mode(
    cold: &WindowsKeyInjectionColdPolicy,
    facts: WindowsKeyInjectionFacts,
) -> Result<WindowsKeyInjectionMode, String> {
    table_engine::decide(
        cold.rules,
        table_engine::Mode::Unique,
        |row| {
            row.hardware_keycode.is_none_or(|v| v == facts.hardware_keycode)
                && row.has_modifier.is_none_or(|v| v == facts.has_modifier)
                && row.has_text.is_none_or(|v| v == facts.has_text)
                && row.has_scancode.is_none_or(|v| v == facts.has_scancode)
        },
        |row| Ok(row.mode),
    )
    .map(|plan| plan[0])
    .map_err(str::to_string)
}

#[compile_chips(typed)]
pub fn windows_key_injection_chips() -> impl CompositeChip<
    WindowsKeyInjectionColdPolicy,
    WindowsKeyInjectionFacts,
    WindowsKeyInjectionMode,
> {
    const { assert!(std::mem::size_of::<WindowsKeyInjectionFacts>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsKeyInjectionMode>() <= 128); }
    StaticChain::bind_chips(
        "input.windows.key_injection",
        "win_key_facts",
        "win_key_mode",
        [
            Chip::new(
                "classify_windows_key_facts",
                "win_key_facts",
                "win_key_classified",
                Effect::Pure,
                chip_classify_windows_key_facts,
            ),
            Chip::new(
                "decide_windows_key_mode",
                "win_key_classified",
                "win_key_mode",
                Effect::Pure,
                chip_decide_windows_key_mode,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 2: Windows UIA editable hit  (lookup requirement -> evaluate writeability)
// =============================================================================================

pub const UIA_COMBO_BOX_CONTROL_TYPE_ID: i32 = 50003;
pub const UIA_EDIT_CONTROL_TYPE_ID: i32 = 50004;
pub const UIA_IMAGE_CONTROL_TYPE_ID: i32 = 50006;
pub const UIA_TEXT_CONTROL_TYPE_ID: i32 = 50020;
pub const UIA_CUSTOM_CONTROL_TYPE_ID: i32 = 50025;
pub const UIA_GROUP_CONTROL_TYPE_ID: i32 = 50026;
pub const UIA_DOCUMENT_CONTROL_TYPE_ID: i32 = 50030;
pub const UIA_WINDOW_CONTROL_TYPE_ID: i32 = 50032;
pub const UIA_PANE_CONTROL_TYPE_ID: i32 = 50033;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UiaRequirement {
    EnabledAndWritable,
    FocusableCombo,
    DocumentCaretOrValue,
    TextEditPatternFocusable,
}

// @table:decisions object=WindowsEditableHit module=windows_accessibility
pub const WINDOWS_UIA_EDITOR_RULES: &[(i32, UiaRequirement)] = &[
    (UIA_EDIT_CONTROL_TYPE_ID, UiaRequirement::EnabledAndWritable),
    (UIA_COMBO_BOX_CONTROL_TYPE_ID, UiaRequirement::FocusableCombo),
    (UIA_DOCUMENT_CONTROL_TYPE_ID, UiaRequirement::DocumentCaretOrValue),
    (UIA_CUSTOM_CONTROL_TYPE_ID, UiaRequirement::TextEditPatternFocusable),
];

#[derive(Debug, Clone, Copy)]
pub struct WindowsUiaRequirementPolicy {
    pub requirement: UiaRequirement,
    pub always: bool,
    pub keyboard_focusable: bool,
    pub caret: bool,
    pub value_writable: bool,
    pub text_pattern: bool,
    pub text_edit_pattern: bool,
}

pub const WINDOWS_UIA_REQUIREMENT_POLICIES: &[WindowsUiaRequirementPolicy] = &[
    WindowsUiaRequirementPolicy {
        requirement: UiaRequirement::EnabledAndWritable,
        always: true,
        keyboard_focusable: false,
        caret: false,
        value_writable: false,
        text_pattern: false,
        text_edit_pattern: false,
    },
    WindowsUiaRequirementPolicy {
        requirement: UiaRequirement::FocusableCombo,
        always: false,
        keyboard_focusable: true,
        caret: false,
        value_writable: false,
        text_pattern: false,
        text_edit_pattern: false,
    },
    WindowsUiaRequirementPolicy {
        requirement: UiaRequirement::DocumentCaretOrValue,
        always: false,
        keyboard_focusable: false,
        caret: true,
        value_writable: true,
        text_pattern: true,
        text_edit_pattern: false,
    },
    WindowsUiaRequirementPolicy {
        requirement: UiaRequirement::TextEditPatternFocusable,
        always: false,
        keyboard_focusable: false,
        caret: false,
        value_writable: false,
        text_pattern: false,
        text_edit_pattern: true,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct WindowsUiaEditableColdPolicy {
    pub rules: &'static [(i32, UiaRequirement)],
    pub requirement_policies: &'static [WindowsUiaRequirementPolicy],
}

pub const DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY: WindowsUiaEditableColdPolicy =
    WindowsUiaEditableColdPolicy {
        rules: WINDOWS_UIA_EDITOR_RULES,
        requirement_policies: WINDOWS_UIA_REQUIREMENT_POLICIES,
    };

#[derive(Debug, Clone, Copy)]
pub struct WindowsUiaEditorChipInput {
    pub control_type_id: i32,
    pub enabled: bool,
    pub read_only: bool,
    pub keyboard_focusable: bool,
    pub value_writable: bool,
    pub text_pattern_writable: bool,
    pub text_edit_pattern: bool,
    pub has_caret: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsUiaRequirementMatch {
    pub input: WindowsUiaEditorChipInput,
    pub requirement: Option<UiaRequirement>,
}

fn chip_lookup_windows_uia_requirement(
    cold: &WindowsUiaEditableColdPolicy,
    input: WindowsUiaEditorChipInput,
) -> Result<WindowsUiaRequirementMatch, String> {
    let requirement =
        lut::lookup_value(cold.rules, &input.control_type_id).map_err(str::to_string)?;
    Ok(WindowsUiaRequirementMatch { input, requirement })
}

fn chip_evaluate_windows_uia_editable(
    cold: &WindowsUiaEditableColdPolicy,
    matched: WindowsUiaRequirementMatch,
) -> Result<bool, String> {
    let f = matched.input;
    let policy = table_engine::find_rule(cold.requirement_policies, |row| {
        Some(row.requirement) == matched.requirement
    })
    .map_err(str::to_string)?;
    let (always, keyboard_focusable, caret, value_writable, text_pattern, text_edit_pattern) = policy
        .map(|p| {
            (
                p.always,
                p.keyboard_focusable,
                p.caret,
                p.value_writable,
                p.text_pattern,
                p.text_edit_pattern,
            )
        })
        .unwrap_or((false, false, false, false, false, false));
    let enabled = f.enabled && !f.read_only;
    let editable = always
        || (keyboard_focusable && f.keyboard_focusable)
        || (caret && f.has_caret)
        || (value_writable && f.value_writable)
        || (text_pattern && f.text_pattern_writable && f.keyboard_focusable)
        || (text_edit_pattern && f.text_edit_pattern && f.keyboard_focusable);
    Ok(enabled && editable)
}

#[compile_chips(typed)]
pub fn windows_uia_editable_chips() -> impl CompositeChip<
    WindowsUiaEditableColdPolicy,
    WindowsUiaEditorChipInput,
    bool,
> {
    const { assert!(std::mem::size_of::<WindowsUiaEditorChipInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsUiaRequirementMatch>() <= 128); }
    StaticChain::bind_chips(
        "input.windows.uia_editable",
        "win_uia_input",
        "win_uia_editable",
        [
            Chip::new(
                "lookup_windows_uia_requirement",
                "win_uia_input",
                "win_uia_requirement",
                Effect::Pure,
                chip_lookup_windows_uia_requirement,
            ),
            Chip::new(
                "evaluate_windows_uia_editable",
                "win_uia_requirement",
                "win_uia_editable",
                Effect::Pure,
                chip_evaluate_windows_uia_editable,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 3: Windows focused fallback  (classify -> decide allow)
// =============================================================================================

// @table:decisions object=WindowsFocusedFallbackType module=windows_accessibility
pub const WINDOWS_FOCUSED_FALLBACK_TYPES: &[(i32, bool)] = &[
    (UIA_IMAGE_CONTROL_TYPE_ID, true),
    (UIA_TEXT_CONTROL_TYPE_ID, true),
    (UIA_CUSTOM_CONTROL_TYPE_ID, true),
    (UIA_GROUP_CONTROL_TYPE_ID, true),
    (UIA_DOCUMENT_CONTROL_TYPE_ID, true),
    (UIA_WINDOW_CONTROL_TYPE_ID, true),
    (UIA_PANE_CONTROL_TYPE_ID, true),
];

#[derive(Debug, Clone, Copy)]
pub struct WindowsFocusedFallbackColdPolicy {
    pub rules: &'static [(i32, bool)],
}

pub const DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY: WindowsFocusedFallbackColdPolicy =
    WindowsFocusedFallbackColdPolicy {
        rules: WINDOWS_FOCUSED_FALLBACK_TYPES,
    };

#[derive(Debug, Clone, Copy)]
pub struct WindowsFocusedFallbackInput {
    pub hit_control_type_id: Option<i32>,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsFocusedFallbackFacts {
    pub has_hit: bool,
    pub hit_id: i32,
}

fn chip_classify_windows_fallback_target(
    _cold: &WindowsFocusedFallbackColdPolicy,
    input: WindowsFocusedFallbackInput,
) -> Result<WindowsFocusedFallbackFacts, String> {
    Ok(WindowsFocusedFallbackFacts {
        has_hit: input.hit_control_type_id.is_some(),
        hit_id: input.hit_control_type_id.unwrap_or(0),
    })
}

fn chip_decide_windows_fallback_allow(
    cold: &WindowsFocusedFallbackColdPolicy,
    facts: WindowsFocusedFallbackFacts,
) -> Result<bool, String> {
    let found = lut::enabled_key(cold.rules, &facts.hit_id).map_err(str::to_string)?;
    Ok(!facts.has_hit || found)
}

#[compile_chips(typed)]
pub fn windows_focused_fallback_chips() -> impl CompositeChip<
    WindowsFocusedFallbackColdPolicy,
    WindowsFocusedFallbackInput,
    bool,
> {
    const { assert!(std::mem::size_of::<WindowsFocusedFallbackInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsFocusedFallbackFacts>() <= 128); }
    StaticChain::bind_chips(
        "input.windows.focused_fallback",
        "win_fallback_input",
        "win_fallback_allowed",
        [
            Chip::new(
                "classify_windows_fallback_target",
                "win_fallback_input",
                "win_fallback_facts",
                Effect::Pure,
                chip_classify_windows_fallback_target,
            ),
            Chip::new(
                "decide_windows_fallback_allow",
                "win_fallback_facts",
                "win_fallback_allowed",
                Effect::Pure,
                chip_decide_windows_fallback_allow,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 4: Windows Win32 editable class  (check pid/caret -> prefix table match)
// =============================================================================================

// @table:decisions object=WindowsWin32EditableClass module=windows_accessibility
pub const WIN32_EDITABLE_CLASS_PREFIXES: &[(&str, bool)] = &[
    ("Edit", true),
    ("RichEdit", true),
    ("RICHEDIT", true),
    ("Scintilla", true),
    ("DirectUIHWND", true),
];

#[derive(Debug, Clone, Copy)]
pub struct Win32EditableColdPolicy {
    pub prefixes: &'static [(&'static str, bool)],
}

pub const DEFAULT_WIN32_EDITABLE_COLD_POLICY: Win32EditableColdPolicy = Win32EditableColdPolicy {
    prefixes: WIN32_EDITABLE_CLASS_PREFIXES,
};

#[derive(Debug, Clone, Copy)]
pub struct Win32EditableHotInput {
    pub class_buf: [u8; 64],
    pub class_len: u8,
    pub has_active_caret: bool,
    pub same_pid: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct Win32EditableFacts {
    pub class_buf: [u8; 64],
    pub class_len: u8,
    pub short_circuit: Option<bool>,
}

fn chip_guard_win32_editable_pid_caret(
    _cold: &Win32EditableColdPolicy,
    input: Win32EditableHotInput,
) -> Result<Win32EditableFacts, String> {
    let caret_choice = [None, Some(true)][input.has_active_caret as usize];
    let short_circuit = [Some(false), caret_choice][input.same_pid as usize];
    Ok(Win32EditableFacts {
        class_buf: input.class_buf,
        class_len: input.class_len,
        short_circuit,
    })
}

fn chip_match_win32_editable_class(
    cold: &Win32EditableColdPolicy,
    facts: Win32EditableFacts,
) -> Result<bool, String> {
    let compute = || -> Result<bool, String> {
        let class_name = unpack_fixed_str(&facts.class_buf, facts.class_len)?;
        Ok(table_engine::find_rule(cold.prefixes, |row| {
            row.1 && class_name.starts_with(row.0)
        })
        .map_err(str::to_string)?
        .is_some())
    };
    facts.short_circuit.map_or_else(compute, Ok)
}

#[compile_chips(typed)]
pub fn win32_editable_class_chips() -> impl CompositeChip<
    Win32EditableColdPolicy,
    Win32EditableHotInput,
    bool,
> {
    const { assert!(std::mem::size_of::<Win32EditableHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<Win32EditableFacts>() <= 128); }
    StaticChain::bind_chips(
        "input.windows.win32_editable",
        "win32_editable_input",
        "win32_editable_allowed",
        [
            Chip::new(
                "guard_win32_editable_pid_caret",
                "win32_editable_input",
                "win32_editable_facts",
                Effect::Pure,
                chip_guard_win32_editable_pid_caret,
            ),
            Chip::new(
                "match_win32_editable_class",
                "win32_editable_facts",
                "win32_editable_allowed",
                Effect::Pure,
                chip_match_win32_editable_class,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 5: Windows pointer/click dispatch  (classify -> decide MOUSEEVENTF flags)
// =============================================================================================

const WIN_MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
const WIN_MOUSEEVENTF_LEFTUP: u32 = 0x0004;
const WIN_MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
const WIN_MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
const WIN_MOUSEEVENTF_MIDDLEDOWN: u32 = 0x0020;
const WIN_MOUSEEVENTF_MIDDLEUP: u32 = 0x0040;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerButtonKind {
    Left,
    Right,
    Middle,
}

pub const POINTER_BUTTON_STR_RULES: &[(&str, PointerButtonKind)] = &[
    ("right", PointerButtonKind::Right),
    ("middle", PointerButtonKind::Middle),
    ("left", PointerButtonKind::Left),
];

impl PointerButtonKind {
    pub fn from_str(s: &str) -> Self {
        lut::lookup_value(POINTER_BUTTON_STR_RULES, &s)
            .ok()
            .flatten()
            .unwrap_or(Self::Left)
    }
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerPhaseKind {
    Move = 0,
    Down = 1,
    Up = 2,
    Click = 3,
    Other = 4,
}

pub const POINTER_PHASE_STR_RULES: &[(&str, PointerPhaseKind)] = &[
    ("move", PointerPhaseKind::Move),
    ("down", PointerPhaseKind::Down),
    ("up", PointerPhaseKind::Up),
    ("click", PointerPhaseKind::Click),
];

impl PointerPhaseKind {
    pub fn from_str(s: &str) -> Self {
        lut::lookup_value(POINTER_PHASE_STR_RULES, &s)
            .ok()
            .flatten()
            .unwrap_or(Self::Other)
    }
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsPointerFlagRule {
    pub button: PointerButtonKind,
    pub down_flag: u32,
    pub up_flag: u32,
}

pub const WINDOWS_POINTER_FLAG_RULES: &[WindowsPointerFlagRule] = &[
    WindowsPointerFlagRule {
        button: PointerButtonKind::Right,
        down_flag: WIN_MOUSEEVENTF_RIGHTDOWN,
        up_flag: WIN_MOUSEEVENTF_RIGHTUP,
    },
    WindowsPointerFlagRule {
        button: PointerButtonKind::Middle,
        down_flag: WIN_MOUSEEVENTF_MIDDLEDOWN,
        up_flag: WIN_MOUSEEVENTF_MIDDLEUP,
    },
    WindowsPointerFlagRule {
        button: PointerButtonKind::Left,
        down_flag: WIN_MOUSEEVENTF_LEFTDOWN,
        up_flag: WIN_MOUSEEVENTF_LEFTUP,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct WindowsPointerDispatchColdPolicy {
    pub rules: &'static [WindowsPointerFlagRule],
    pub max_click_count: u32,
}

pub const DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY: WindowsPointerDispatchColdPolicy =
    WindowsPointerDispatchColdPolicy {
        rules: WINDOWS_POINTER_FLAG_RULES,
        max_click_count: 3,
    };

#[derive(Debug, Clone, Copy)]
pub struct WindowsPointerDispatchInput {
    pub phase: PointerPhaseKind,
    pub button: PointerButtonKind,
    pub click_count: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsPointerFlagMatch {
    pub phase: PointerPhaseKind,
    pub down_flag: u32,
    pub up_flag: u32,
    pub click_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsPointerDispatchPlan {
    Ignore,
    MoveOnly,
    SingleFlag(u32),
    ClickSequence { down_flag: u32, up_flag: u32, count: u32 },
}

fn chip_lookup_windows_pointer_flags(
    cold: &WindowsPointerDispatchColdPolicy,
    input: WindowsPointerDispatchInput,
) -> Result<WindowsPointerFlagMatch, String> {
    let row = table_engine::find_rule(cold.rules, |r| r.button == input.button)
        .map_err(str::to_string)?
        .ok_or_else(|| "WINDOWS_POINTER_BUTTON_NO_MATCH".to_string())?;
    Ok(WindowsPointerFlagMatch {
        phase: input.phase,
        down_flag: row.down_flag,
        up_flag: row.up_flag,
        click_count: input.click_count.clamp(1, cold.max_click_count.max(1)),
    })
}

fn chip_decide_windows_pointer_plan(
    _cold: &WindowsPointerDispatchColdPolicy,
    matched: WindowsPointerFlagMatch,
) -> Result<WindowsPointerDispatchPlan, String> {
    let plans = [
        WindowsPointerDispatchPlan::MoveOnly,
        WindowsPointerDispatchPlan::SingleFlag(matched.down_flag),
        WindowsPointerDispatchPlan::SingleFlag(matched.up_flag),
        WindowsPointerDispatchPlan::ClickSequence {
            down_flag: matched.down_flag,
            up_flag: matched.up_flag,
            count: matched.click_count,
        },
        WindowsPointerDispatchPlan::Ignore,
    ];
    Ok(plans[matched.phase as usize])
}

#[compile_chips(typed)]
pub fn windows_pointer_dispatch_chips() -> impl CompositeChip<
    WindowsPointerDispatchColdPolicy,
    WindowsPointerDispatchInput,
    WindowsPointerDispatchPlan,
> {
    const { assert!(std::mem::size_of::<WindowsPointerDispatchInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsPointerFlagMatch>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsPointerDispatchPlan>() <= 128); }
    StaticChain::bind_chips(
        "input.windows.pointer_dispatch",
        "win_pointer_input",
        "win_pointer_plan",
        [
            Chip::new(
                "lookup_windows_pointer_flags",
                "win_pointer_input",
                "win_pointer_flags",
                Effect::Pure,
                chip_lookup_windows_pointer_flags,
            ),
            Chip::new(
                "decide_windows_pointer_plan",
                "win_pointer_flags",
                "win_pointer_plan",
                Effect::Pure,
                chip_decide_windows_pointer_plan,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 6: macOS AX editable hit  (check editor role -> authorize writeability)
// =============================================================================================

// @table:decisions object=RemoteEditableHit module=macos_accessibility
pub const MAC_EDITOR_ROLES: &[(&str, bool)] = &[
    ("AXTextArea", true),
    ("AXTextField", true),
    ("AXSearchField", true),
    ("AXComboBox", true),
    ("AXGroup", true),
];

// Only structural descendants of a Chromium composer inherit its editability.
// A button inside an editor still owns its click.
pub const MAC_EDITOR_DESCENDANTS: &[&str] = &["AXStaticText", "AXGroup"];

#[derive(Debug, Clone, Copy)]
pub struct MacEditableHitColdPolicy {
    pub editor_roles: &'static [(&'static str, bool)],
    pub descendant_roles: &'static [&'static str],
}

pub const DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY: MacEditableHitColdPolicy =
    MacEditableHitColdPolicy {
        editor_roles: MAC_EDITOR_ROLES,
        descendant_roles: MAC_EDITOR_DESCENDANTS,
    };

pub fn is_mac_editor_role(cold: &MacEditableHitColdPolicy, role: &str) -> bool {
    lut::contains_key(cold.editor_roles, &role).unwrap_or(false)
}

pub fn can_mac_inherit_editor(cold: &MacEditableHitColdPolicy, role: &str) -> bool {
    matches!(
        table_engine::find_rule(cold.descendant_roles, |r| *r == role),
        Ok(Some(_))
    )
}

#[derive(Debug, Clone, Copy)]
pub struct MacEditableHitInput {
    pub role_buf: [u8; 32],
    pub role_len: u8,
    pub enabled: Option<bool>,
    pub read_only: Option<bool>,
    pub editable: Option<bool>,
    pub value_writable: bool,
    pub selected_text_writable: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct MacEditableRoleMatch {
    pub input: MacEditableHitInput,
    pub role_allowed: bool,
}

fn chip_lookup_mac_editor_role(
    cold: &MacEditableHitColdPolicy,
    input: MacEditableHitInput,
) -> Result<MacEditableRoleMatch, String> {
    let role = unpack_fixed_str(&input.role_buf, input.role_len)?;
    let role_allowed = lut::enabled_key(cold.editor_roles, &role).map_err(str::to_string)?;
    Ok(MacEditableRoleMatch { input, role_allowed })
}

fn chip_authorize_mac_editable_hit(
    _cold: &MacEditableHitColdPolicy,
    matched: MacEditableRoleMatch,
) -> Result<bool, String> {
    let f = matched.input;
    Ok(matched.role_allowed
        && f.enabled != Some(false)
        && f.read_only != Some(true)
        && f.editable != Some(false)
        && (f.editable == Some(true) || f.value_writable || f.selected_text_writable))
}

#[compile_chips(typed)]
pub fn mac_editable_hit_chips() -> impl CompositeChip<
    MacEditableHitColdPolicy,
    MacEditableHitInput,
    bool,
> {
    const { assert!(std::mem::size_of::<MacEditableHitInput>() <= 128); }
    const { assert!(std::mem::size_of::<MacEditableRoleMatch>() <= 128); }
    StaticChain::bind_chips(
        "input.macos.editable_hit",
        "mac_editable_input",
        "mac_editable_allowed",
        [
            Chip::new(
                "lookup_mac_editor_role",
                "mac_editable_input",
                "mac_editable_role",
                Effect::Pure,
                chip_lookup_mac_editor_role,
            ),
            Chip::new(
                "authorize_mac_editable_hit",
                "mac_editable_role",
                "mac_editable_allowed",
                Effect::Pure,
                chip_authorize_mac_editable_hit,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 7: macOS AX focused fallback  (classify -> decide allow)
// =============================================================================================

// @table:decisions object=MacFocusedFallbackRole module=macos_accessibility
pub const MAC_FOCUSED_FALLBACK_CONTAINER_ROLES: &[(&str, bool)] = &[
    ("AXWindow", true),
    ("AXWebArea", true),
    ("AXScrollArea", true),
    ("AXGroup", true),
    ("AXUnknown", true),
];

#[derive(Debug, Clone, Copy)]
pub struct MacFocusedFallbackColdPolicy {
    pub rules: &'static [(&'static str, bool)],
}

pub const DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY: MacFocusedFallbackColdPolicy =
    MacFocusedFallbackColdPolicy {
        rules: MAC_FOCUSED_FALLBACK_CONTAINER_ROLES,
    };

#[derive(Debug, Clone, Copy)]
pub struct MacFocusedFallbackInput {
    pub has_role: bool,
    pub role_buf: [u8; 32],
    pub role_len: u8,
}

#[derive(Debug, Clone, Copy)]
pub struct MacFocusedFallbackFacts {
    pub has_role: bool,
    pub role_buf: [u8; 32],
    pub role_len: u8,
}

fn chip_classify_mac_fallback_role(
    _cold: &MacFocusedFallbackColdPolicy,
    input: MacFocusedFallbackInput,
) -> Result<MacFocusedFallbackFacts, String> {
    Ok(MacFocusedFallbackFacts {
        has_role: input.has_role,
        role_buf: input.role_buf,
        role_len: input.role_len,
    })
}

fn chip_decide_mac_fallback_allow(
    cold: &MacFocusedFallbackColdPolicy,
    facts: MacFocusedFallbackFacts,
) -> Result<bool, String> {
    let compute = || -> Result<bool, String> {
        let role = unpack_fixed_str(&facts.role_buf, facts.role_len)?;
        lut::enabled_key(cold.rules, &role).map_err(str::to_string)
    };
    [Ok(true), compute()][facts.has_role as usize].clone()
}

#[compile_chips(typed)]
pub fn mac_focused_fallback_chips() -> impl CompositeChip<
    MacFocusedFallbackColdPolicy,
    MacFocusedFallbackInput,
    bool,
> {
    const { assert!(std::mem::size_of::<MacFocusedFallbackInput>() <= 128); }
    const { assert!(std::mem::size_of::<MacFocusedFallbackFacts>() <= 128); }
    StaticChain::bind_chips(
        "input.macos.focused_fallback",
        "mac_fallback_input",
        "mac_fallback_allowed",
        [
            Chip::new(
                "classify_mac_fallback_role",
                "mac_fallback_input",
                "mac_fallback_facts",
                Effect::Pure,
                chip_classify_mac_fallback_role,
            ),
            Chip::new(
                "decide_mac_fallback_allow",
                "mac_fallback_facts",
                "mac_fallback_allowed",
                Effect::Pure,
                chip_decide_mac_fallback_allow,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 8: macOS AX window focus guard  (classify -> decide already focused)
// =============================================================================================

// @table:decisions object=WindowFocus module=macos_accessibility
pub const MAC_FOCUSED_TARGETS: &[(bool, Option<bool>)] = &[(true, None), (true, Some(true))];

#[derive(Debug, Clone, Copy)]
pub struct MacWindowFocusColdPolicy {
    pub rules: &'static [(bool, Option<bool>)],
}

pub const DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY: MacWindowFocusColdPolicy =
    MacWindowFocusColdPolicy {
        rules: MAC_FOCUSED_TARGETS,
    };

#[derive(Debug, Clone, Copy)]
pub struct MacWindowFocusInput {
    pub same_app: bool,
    pub has_window_id: bool,
    pub window_matches: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct MacWindowFocusFacts {
    pub same_app: bool,
    pub exact: Option<bool>,
}

fn chip_classify_mac_window_focus(
    _cold: &MacWindowFocusColdPolicy,
    input: MacWindowFocusInput,
) -> Result<MacWindowFocusFacts, String> {
    Ok(MacWindowFocusFacts {
        same_app: input.same_app,
        exact: [None, Some(input.window_matches)][(input.same_app && input.has_window_id) as usize],
    })
}

fn chip_decide_mac_window_focus(
    cold: &MacWindowFocusColdPolicy,
    facts: MacWindowFocusFacts,
) -> Result<bool, String> {
    Ok(table_engine::find_rule(cold.rules, |row| *row == (facts.same_app, facts.exact))
        .map_err(str::to_string)?
        .is_some())
}

#[compile_chips(typed)]
pub fn mac_window_focus_chips() -> impl CompositeChip<
    MacWindowFocusColdPolicy,
    MacWindowFocusInput,
    bool,
> {
    const { assert!(std::mem::size_of::<MacWindowFocusInput>() <= 128); }
    const { assert!(std::mem::size_of::<MacWindowFocusFacts>() <= 128); }
    StaticChain::bind_chips(
        "input.macos.window_focus",
        "mac_focus_input",
        "mac_focus_skip_raise",
        [
            Chip::new(
                "classify_mac_window_focus",
                "mac_focus_input",
                "mac_focus_facts",
                Effect::Pure,
                chip_classify_mac_window_focus,
            ),
            Chip::new(
                "decide_mac_window_focus",
                "mac_focus_facts",
                "mac_focus_skip_raise",
                Effect::Pure,
                chip_decide_mac_window_focus,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 9: macOS text injection dispatch  (classify -> decide HID / Pasteboard / Unicode)
// =============================================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MacTextInjectionMode {
    HidKeycodes,
    PasteboardCmdV,
    DirectUnicode,
}

#[derive(Debug, Clone, Copy)]
pub struct MacTextDispatchRule {
    pub is_ascii: Option<bool>,
    pub use_hid: Option<bool>,
    pub needs_pasteboard: Option<bool>,
    pub mode: MacTextInjectionMode,
}

pub const MAC_TEXT_DISPATCH_RULES: &[MacTextDispatchRule] = &[
    MacTextDispatchRule {
        is_ascii: Some(true),
        use_hid: Some(true),
        needs_pasteboard: None,
        mode: MacTextInjectionMode::HidKeycodes,
    },
    MacTextDispatchRule {
        is_ascii: Some(true),
        use_hid: Some(false),
        needs_pasteboard: Some(true),
        mode: MacTextInjectionMode::PasteboardCmdV,
    },
    MacTextDispatchRule {
        is_ascii: Some(true),
        use_hid: Some(false),
        needs_pasteboard: Some(false),
        mode: MacTextInjectionMode::DirectUnicode,
    },
    MacTextDispatchRule {
        is_ascii: Some(false),
        use_hid: None,
        needs_pasteboard: Some(true),
        mode: MacTextInjectionMode::PasteboardCmdV,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct MacTextDispatchColdPolicy {
    pub rules: &'static [MacTextDispatchRule],
    pub max_direct_utf16_len: usize,
}

pub const DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY: MacTextDispatchColdPolicy =
    MacTextDispatchColdPolicy {
        rules: MAC_TEXT_DISPATCH_RULES,
        max_direct_utf16_len: 12,
    };

#[derive(Debug, Clone, Copy)]
pub struct MacTextDispatchInput {
    pub is_ascii: bool,
    pub screen_locked: bool,
    pub hardware_keycode: bool,
    pub frontmost_vm: bool,
    pub utf16_len: usize,
}

#[derive(Debug, Clone, Copy)]
pub struct MacTextDispatchFacts {
    pub is_ascii: bool,
    pub use_hid: bool,
    pub needs_pasteboard: bool,
}

fn chip_classify_mac_text_dispatch(
    cold: &MacTextDispatchColdPolicy,
    input: MacTextDispatchInput,
) -> Result<MacTextDispatchFacts, String> {
    let use_hid =
        input.is_ascii && (input.screen_locked || input.hardware_keycode || input.frontmost_vm);
    let needs_pasteboard = !input.is_ascii || input.utf16_len > cold.max_direct_utf16_len;
    Ok(MacTextDispatchFacts {
        is_ascii: input.is_ascii,
        use_hid,
        needs_pasteboard,
    })
}

fn chip_decide_mac_text_dispatch(
    cold: &MacTextDispatchColdPolicy,
    facts: MacTextDispatchFacts,
) -> Result<MacTextInjectionMode, String> {
    table_engine::decide(
        cold.rules,
        table_engine::Mode::Unique,
        |row| {
            row.is_ascii.is_none_or(|v| v == facts.is_ascii)
                && row.use_hid.is_none_or(|v| v == facts.use_hid)
                && row.needs_pasteboard.is_none_or(|v| v == facts.needs_pasteboard)
        },
        |row| Ok(row.mode),
    )
    .map(|plan| plan[0])
    .map_err(str::to_string)
}

#[compile_chips(typed)]
pub fn mac_text_dispatch_chips() -> impl CompositeChip<
    MacTextDispatchColdPolicy,
    MacTextDispatchInput,
    MacTextInjectionMode,
> {
    const { assert!(std::mem::size_of::<MacTextDispatchInput>() <= 128); }
    const { assert!(std::mem::size_of::<MacTextDispatchFacts>() <= 128); }
    const { assert!(std::mem::size_of::<MacTextInjectionMode>() <= 128); }
    StaticChain::bind_chips(
        "input.macos.text_dispatch",
        "mac_text_input",
        "mac_text_mode",
        [
            Chip::new(
                "classify_mac_text_dispatch",
                "mac_text_input",
                "mac_text_facts",
                Effect::Pure,
                chip_classify_mac_text_dispatch,
            ),
            Chip::new(
                "decide_mac_text_dispatch",
                "mac_text_facts",
                "mac_text_mode",
                Effect::Pure,
                chip_decide_mac_text_dispatch,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 10: macOS pointer event dispatch  (classify button/phase -> CG button & event type)
// =============================================================================================

const CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
const CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
const CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
const CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
const CG_EVENT_MOUSE_MOVED: u32 = 5;
const CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
const CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
const CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
const CG_EVENT_OTHER_MOUSE_UP: u32 = 26;
const CG_EVENT_OTHER_MOUSE_DRAGGED: u32 = 27;

#[derive(Debug, Clone, Copy)]
pub struct MacPointerEventRule {
    pub button: PointerButtonKind,
    pub cg_button: u32,
    pub btn_id: u8,
    pub down_type: u32,
    pub up_type: u32,
    pub drag_type: u32,
}

pub const MAC_POINTER_EVENT_RULES: &[MacPointerEventRule] = &[
    MacPointerEventRule {
        button: PointerButtonKind::Right,
        cg_button: 1,
        btn_id: 1,
        down_type: CG_EVENT_RIGHT_MOUSE_DOWN,
        up_type: CG_EVENT_RIGHT_MOUSE_UP,
        drag_type: CG_EVENT_RIGHT_MOUSE_DRAGGED,
    },
    MacPointerEventRule {
        button: PointerButtonKind::Middle,
        cg_button: 2,
        btn_id: 2,
        down_type: CG_EVENT_OTHER_MOUSE_DOWN,
        up_type: CG_EVENT_OTHER_MOUSE_UP,
        drag_type: CG_EVENT_OTHER_MOUSE_DRAGGED,
    },
    MacPointerEventRule {
        button: PointerButtonKind::Left,
        cg_button: 0,
        btn_id: 0,
        down_type: CG_EVENT_LEFT_MOUSE_DOWN,
        up_type: CG_EVENT_LEFT_MOUSE_UP,
        drag_type: CG_EVENT_LEFT_MOUSE_DRAGGED,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct MacPointerEventColdPolicy {
    pub rules: &'static [MacPointerEventRule],
}

pub const DEFAULT_MAC_POINTER_EVENT_COLD_POLICY: MacPointerEventColdPolicy =
    MacPointerEventColdPolicy {
        rules: MAC_POINTER_EVENT_RULES,
    };

#[derive(Debug, Clone, Copy)]
pub struct MacPointerEventInput {
    pub phase: PointerPhaseKind,
    pub button: PointerButtonKind,
    pub buttons: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct MacPointerEventFacts {
    pub phase: PointerPhaseKind,
    pub button: PointerButtonKind,
    pub effective_drag_button: PointerButtonKind,
    pub dragging: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MacPointerEventPlan {
    pub cg_button: u32,
    pub btn_id: u8,
    pub cg_event_type: u32,
}

fn chip_classify_mac_pointer_event(
    _cold: &MacPointerEventColdPolicy,
    input: MacPointerEventInput,
) -> Result<MacPointerEventFacts, String> {
    let dragging = input.phase == PointerPhaseKind::Move && input.buttons > 0;
    let right = (input.buttons & 2) != 0 || input.button == PointerButtonKind::Right;
    let middle = (input.buttons & 4) != 0 || input.button == PointerButtonKind::Middle;
    let drag_button_index = (right as usize) * 2 + ((!right && middle) as usize);
    let effective_drag_button = [
        PointerButtonKind::Left,
        PointerButtonKind::Middle,
        PointerButtonKind::Right,
    ][drag_button_index];
    Ok(MacPointerEventFacts {
        phase: input.phase,
        button: input.button,
        effective_drag_button,
        dragging,
    })
}

fn chip_decide_mac_pointer_event(
    cold: &MacPointerEventColdPolicy,
    facts: MacPointerEventFacts,
) -> Result<MacPointerEventPlan, String> {
    let btn_row = table_engine::find_rule(cold.rules, |r| r.button == facts.button)
        .map_err(str::to_string)?
        .ok_or_else(|| "MAC_POINTER_BUTTON_NO_MATCH".to_string())?;
    let drag_row = table_engine::find_rule(cold.rules, |r| r.button == facts.effective_drag_button)
        .map_err(str::to_string)?
        .ok_or_else(|| "MAC_POINTER_DRAG_BUTTON_NO_MATCH".to_string())?;
    let move_type = [CG_EVENT_MOUSE_MOVED, drag_row.drag_type][facts.dragging as usize];
    let cg_event_type = [
        move_type,
        btn_row.down_type,
        btn_row.up_type,
        CG_EVENT_MOUSE_MOVED,
        CG_EVENT_MOUSE_MOVED,
    ][facts.phase as usize];
    Ok(MacPointerEventPlan {
        cg_button: btn_row.cg_button,
        btn_id: btn_row.btn_id,
        cg_event_type,
    })
}

#[compile_chips(typed)]
pub fn mac_pointer_event_chips() -> impl CompositeChip<
    MacPointerEventColdPolicy,
    MacPointerEventInput,
    MacPointerEventPlan,
> {
    const { assert!(std::mem::size_of::<MacPointerEventInput>() <= 128); }
    const { assert!(std::mem::size_of::<MacPointerEventFacts>() <= 128); }
    const { assert!(std::mem::size_of::<MacPointerEventPlan>() <= 128); }
    StaticChain::bind_chips(
        "input.macos.pointer_event",
        "mac_pointer_input",
        "mac_pointer_plan",
        [
            Chip::new(
                "classify_mac_pointer_event",
                "mac_pointer_input",
                "mac_pointer_facts",
                Effect::Pure,
                chip_classify_mac_pointer_event,
            ),
            Chip::new(
                "decide_mac_pointer_event",
                "mac_pointer_facts",
                "mac_pointer_plan",
                Effect::Pure,
                chip_decide_mac_pointer_event,
            ),
        ],
    )
}

// =============================================================================================
// Circuit 11: Window capture readiness  (classify -> decide readiness action)
// =============================================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowReadinessAction {
    RejectClosed,
    RestoreNoActivateAndClamp,
    AliveMinimized,
    ClampOnscreenNoActivate,
    Ready,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowReadinessFacts {
    pub window_exists: bool,
    pub is_minimized: bool,
    pub allow_restore: bool,
    pub offscreen_clipped: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowReadinessRule {
    pub window_exists: Option<bool>,
    pub is_minimized: Option<bool>,
    pub allow_restore: Option<bool>,
    pub offscreen_clipped: Option<bool>,
    pub action: WindowReadinessAction,
}

// @table:decisions object=WindowCaptureReadiness module=zterm_input
pub const WINDOW_READINESS_RULES: &[WindowReadinessRule] = &[
    WindowReadinessRule {
        window_exists: Some(false),
        is_minimized: None,
        allow_restore: None,
        offscreen_clipped: None,
        action: WindowReadinessAction::RejectClosed,
    },
    WindowReadinessRule {
        window_exists: Some(true),
        is_minimized: Some(true),
        allow_restore: Some(true),
        offscreen_clipped: None,
        action: WindowReadinessAction::RestoreNoActivateAndClamp,
    },
    WindowReadinessRule {
        window_exists: Some(true),
        is_minimized: Some(true),
        allow_restore: Some(false),
        offscreen_clipped: None,
        action: WindowReadinessAction::AliveMinimized,
    },
    WindowReadinessRule {
        window_exists: Some(true),
        is_minimized: Some(false),
        allow_restore: Some(true),
        offscreen_clipped: Some(true),
        action: WindowReadinessAction::ClampOnscreenNoActivate,
    },
    WindowReadinessRule {
        window_exists: Some(true),
        is_minimized: Some(false),
        allow_restore: Some(true),
        offscreen_clipped: Some(false),
        action: WindowReadinessAction::Ready,
    },
    WindowReadinessRule {
        window_exists: Some(true),
        is_minimized: Some(false),
        allow_restore: Some(false),
        offscreen_clipped: None,
        action: WindowReadinessAction::Ready,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct WindowReadinessColdPolicy {
    pub rules: &'static [WindowReadinessRule],
}

pub const DEFAULT_WINDOW_READINESS_COLD_POLICY: WindowReadinessColdPolicy =
    WindowReadinessColdPolicy {
        rules: WINDOW_READINESS_RULES,
    };

fn chip_classify_window_readiness(
    _cold: &WindowReadinessColdPolicy,
    facts: WindowReadinessFacts,
) -> Result<WindowReadinessFacts, String> {
    Ok(facts)
}

fn chip_decide_window_readiness(
    cold: &WindowReadinessColdPolicy,
    facts: WindowReadinessFacts,
) -> Result<WindowReadinessAction, String> {
    table_engine::decide(
        cold.rules,
        table_engine::Mode::Unique,
        |row| {
            row.window_exists.is_none_or(|v| v == facts.window_exists)
                && row.is_minimized.is_none_or(|v| v == facts.is_minimized)
                && row.allow_restore.is_none_or(|v| v == facts.allow_restore)
                && row.offscreen_clipped.is_none_or(|v| v == facts.offscreen_clipped)
        },
        |row| Ok(row.action),
    )
    .map(|plan| plan[0])
    .map_err(str::to_string)
}

#[compile_chips(typed)]
pub fn window_readiness_chips() -> impl CompositeChip<
    WindowReadinessColdPolicy,
    WindowReadinessFacts,
    WindowReadinessAction,
> {
    const { assert!(std::mem::size_of::<WindowReadinessFacts>() <= 128); }
    const { assert!(std::mem::size_of::<WindowReadinessAction>() <= 128); }
    StaticChain::bind_chips(
        "input.window.readiness",
        "window_readiness_facts",
        "window_readiness_action",
        [
            Chip::new(
                "classify_window_readiness",
                "window_readiness_facts",
                "window_readiness_classified",
                Effect::Pure,
                chip_classify_window_readiness,
            ),
            Chip::new(
                "decide_window_readiness",
                "window_readiness_classified",
                "window_readiness_action",
                Effect::Pure,
                chip_decide_window_readiness,
            ),
        ],
    )
}

fn compute_clamped_window_origin_inner(
    wx: f64,
    wy: f64,
    ww: f64,
    wh: f64,
    work_areas: &[(f64, f64, f64, f64)],
) -> Option<(f64, f64)> {
    let win_area = ww * wh;
    let total_overlap = work_areas
        .iter()
        .filter(|&&(_, _, dw, dh)| dw > 0.0 && dh > 0.0)
        .fold(0.0_f64, |total, &(dx, dy, dw, dh)| {
            let ox = (wx + ww).min(dx + dw) - wx.max(dx);
            let oy = (wy + wh).min(dy + dh) - wy.max(dy);
            let overlap = [0.0, ox * oy][(ox > 0.0 && oy > 0.0) as usize];
            (total + overlap).min(win_area)
        });
    let wcx = wx + ww * 0.5;
    let wcy = wy + wh * 0.5;
    let &(dx, dy, dw, dh) = work_areas
        .iter()
        .filter(|&&(_, _, dw, dh)| dw > 0.0 && dh > 0.0)
        .min_by(|&&(ax, ay, aw, ah), &&(bx, by, bw, bh)| {
            let da = (wcx - (ax + aw * 0.5)).powi(2) + (wcy - (ay + ah * 0.5)).powi(2);
            let db = (wcx - (bx + bw * 0.5)).powi(2) + (wcy - (by + bh * 0.5)).powi(2);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })?;
    let nx = wx.clamp(dx, (dx + dw - ww).max(dx));
    let ny = wy.clamp(dy, (dy + dh - wh).max(dy));
    let moved = (nx - wx).abs() > 1.0 || (ny - wy).abs() > 1.0;
    let candidate = (total_overlap / win_area < 0.50) && moved;
    [None, Some((nx, ny))][candidate as usize]
}

pub fn compute_clamped_window_origin(
    wx: f64,
    wy: f64,
    ww: f64,
    wh: f64,
    work_areas: &[(f64, f64, f64, f64)],
) -> Option<(f64, f64)> {
    let valid = !work_areas.is_empty()
        && wx.is_finite()
        && wy.is_finite()
        && ww.is_finite()
        && wh.is_finite()
        && ww >= 32.0
        && wh >= 32.0;
    let result = compute_clamped_window_origin_inner(wx, wy, ww, wh, work_areas);
    [None, result][valid as usize]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_lut_keys_fail_closed_in_input_circuits() {
        const DUP_FALLBACK_TYPES: &[(i32, bool)] = &[(UIA_PANE_CONTROL_TYPE_ID, true), (UIA_PANE_CONTROL_TYPE_ID, true)];
        let dup_cold = WindowsFocusedFallbackColdPolicy { rules: DUP_FALLBACK_TYPES };
        let err = windows_focused_fallback_chips()
            .run(
                &dup_cold,
                WindowsFocusedFallbackInput { hit_control_type_id: Some(UIA_PANE_CONTROL_TYPE_ID) },
            )
            .unwrap_err();
        assert_eq!(err, "TABLE_RULE_AMBIGUOUS");

        const DUP_ROLES: &[(&str, bool)] = &[("AXTextArea", true), ("AXTextArea", true)];
        let dup_mac = MacEditableHitColdPolicy { editor_roles: DUP_ROLES, descendant_roles: MAC_EDITOR_DESCENDANTS };
        let (role_buf, role_len) = pack_fixed_str("AXTextArea");
        let err = mac_editable_hit_chips()
            .run(
                &dup_mac,
                MacEditableHitInput {
                    role_buf,
                    role_len,
                    enabled: Some(true),
                    read_only: Some(false),
                    editable: Some(true),
                    value_writable: true,
                    selected_text_writable: false,
                },
            )
            .unwrap_err();
        assert_eq!(err, "TABLE_RULE_AMBIGUOUS");
    }

    #[test]
    fn windows_key_injection_circuit_covers_all_6_rows() {
        let cases = [
            ((true, false, false, true), WindowsKeyInjectionMode::HardwareScancode),
            ((true, true, true, true), WindowsKeyInjectionMode::HardwareScancode),
            ((true, false, true, false), WindowsKeyInjectionMode::UnicodeText),
            ((true, false, false, false), WindowsKeyInjectionMode::VirtualKeyWithScancode),
            ((false, false, true, false), WindowsKeyInjectionMode::UnicodeText),
            ((false, true, true, true), WindowsKeyInjectionMode::ModifiedChord),
            ((false, false, false, false), WindowsKeyInjectionMode::VirtualKeyWithScancode),
        ];
        for ((hw, m, txt, sc), expected) in cases {
            assert_eq!(
                windows_key_injection_chips()
                    .run(
                        &DEFAULT_WINDOWS_KEY_INJECTION_COLD_POLICY,
                        WindowsKeyInjectionFacts {
                            hardware_keycode: hw,
                            has_modifier: m,
                            has_text: txt,
                            has_scancode: sc,
                        },
                    )
                    .unwrap(),
                expected
            );
        }
    }

    #[test]
    fn windows_uia_fallback_and_win32_circuits_enforce_tables() {
        assert!(windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: true,
                    text_pattern_writable: false,
                    text_edit_pattern: false,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(!windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: 50000,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: true,
                    text_pattern_writable: true,
                    text_edit_pattern: true,
                    has_caret: true,
                },
            )
            .unwrap());
        assert!(windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: false,
                    text_pattern_writable: true,
                    text_edit_pattern: false,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_CUSTOM_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: false,
                    text_pattern_writable: false,
                    text_edit_pattern: true,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(!windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_CUSTOM_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: false,
                    text_pattern_writable: false,
                    text_edit_pattern: false,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(windows_focused_fallback_chips()
            .run(
                &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
                WindowsFocusedFallbackInput {
                    hit_control_type_id: None,
                },
            )
            .unwrap());
        assert!(windows_focused_fallback_chips()
            .run(
                &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
                WindowsFocusedFallbackInput {
                    hit_control_type_id: Some(UIA_PANE_CONTROL_TYPE_ID),
                },
            )
            .unwrap());
        assert!(!windows_focused_fallback_chips()
            .run(
                &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
                WindowsFocusedFallbackInput {
                    hit_control_type_id: Some(50000),
                },
            )
            .unwrap());

        let (class_buf, class_len) = pack_fixed_str("RichEditD2DPT");
        assert!(win32_editable_class_chips()
            .run(
                &DEFAULT_WIN32_EDITABLE_COLD_POLICY,
                Win32EditableHotInput {
                    class_buf,
                    class_len,
                    has_active_caret: false,
                    same_pid: true,
                },
            )
            .unwrap());
        assert!(!win32_editable_class_chips()
            .run(
                &DEFAULT_WIN32_EDITABLE_COLD_POLICY,
                Win32EditableHotInput {
                    class_buf,
                    class_len,
                    has_active_caret: true,
                    same_pid: false,
                },
            )
            .unwrap());
    }

    #[test]
    fn windows_pointer_dispatch_circuit_covers_all_phases_and_clamps_clicks() {
        assert_eq!(
            windows_pointer_dispatch_chips()
                .run(
                    &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
                    WindowsPointerDispatchInput {
                        phase: PointerPhaseKind::Down,
                        button: PointerButtonKind::Right,
                        click_count: 1,
                    },
                )
                .unwrap(),
            WindowsPointerDispatchPlan::SingleFlag(WIN_MOUSEEVENTF_RIGHTDOWN)
        );
        assert_eq!(
            windows_pointer_dispatch_chips()
                .run(
                    &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
                    WindowsPointerDispatchInput {
                        phase: PointerPhaseKind::Click,
                        button: PointerButtonKind::Middle,
                        click_count: 9,
                    },
                )
                .unwrap(),
            WindowsPointerDispatchPlan::ClickSequence {
                down_flag: WIN_MOUSEEVENTF_MIDDLEDOWN,
                up_flag: WIN_MOUSEEVENTF_MIDDLEUP,
                count: 3,
            }
        );
        assert_eq!(
            windows_pointer_dispatch_chips()
                .run(
                    &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
                    WindowsPointerDispatchInput {
                        phase: PointerPhaseKind::Move,
                        button: PointerButtonKind::Left,
                        click_count: 1,
                    },
                )
                .unwrap(),
            WindowsPointerDispatchPlan::MoveOnly
        );
    }

    #[test]
    fn mac_editable_fallback_and_focus_circuits_enforce_tables() {
        let (role_buf, role_len) = pack_fixed_str("AXTextArea");
        assert!(mac_editable_hit_chips()
            .run(
                &DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY,
                MacEditableHitInput {
                    role_buf,
                    role_len,
                    enabled: Some(true),
                    read_only: Some(false),
                    editable: None,
                    value_writable: true,
                    selected_text_writable: false,
                },
            )
            .unwrap());
        assert!(!mac_editable_hit_chips()
            .run(
                &DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY,
                MacEditableHitInput {
                    role_buf,
                    role_len,
                    enabled: Some(true),
                    read_only: Some(true),
                    editable: Some(true),
                    value_writable: true,
                    selected_text_writable: true,
                },
            )
            .unwrap());

        let (btn_buf, btn_len) = pack_fixed_str("AXButton");
        assert!(!mac_focused_fallback_chips()
            .run(
                &DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY,
                MacFocusedFallbackInput {
                    has_role: true,
                    role_buf: btn_buf,
                    role_len: btn_len,
                },
            )
            .unwrap());
        assert!(mac_focused_fallback_chips()
            .run(
                &DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY,
                MacFocusedFallbackInput {
                    has_role: false,
                    role_buf: [0; 32],
                    role_len: 0,
                },
            )
            .unwrap());

        assert!(mac_window_focus_chips()
            .run(
                &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
                MacWindowFocusInput {
                    same_app: true,
                    has_window_id: true,
                    window_matches: true,
                },
            )
            .unwrap());
        assert!(!mac_window_focus_chips()
            .run(
                &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
                MacWindowFocusInput {
                    same_app: true,
                    has_window_id: true,
                    window_matches: false,
                },
            )
            .unwrap());
        assert!(mac_window_focus_chips()
            .run(
                &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
                MacWindowFocusInput {
                    same_app: true,
                    has_window_id: false,
                    window_matches: false,
                },
            )
            .unwrap());
    }

    #[test]
    fn mac_text_and_pointer_dispatch_circuits_cover_all_branches() {
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: true,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 4,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::HidKeycodes
        );
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: false,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 13,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::PasteboardCmdV
        );
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: false,
                        screen_locked: true,
                        hardware_keycode: true,
                        frontmost_vm: true,
                        utf16_len: 2,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::PasteboardCmdV
        );
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: false,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 5,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::DirectUnicode
        );
        // Custom cold threshold override
        let tighter = MacTextDispatchColdPolicy {
            max_direct_utf16_len: 4,
            ..DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY
        };
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &tighter,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: false,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 5,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::PasteboardCmdV
        );

        assert_eq!(
            mac_pointer_event_chips()
                .run(
                    &DEFAULT_MAC_POINTER_EVENT_COLD_POLICY,
                    MacPointerEventInput {
                        phase: PointerPhaseKind::Move,
                        button: PointerButtonKind::Left,
                        buttons: 2,
                    },
                )
                .unwrap(),
            MacPointerEventPlan {
                cg_button: 0,
                btn_id: 0,
                cg_event_type: CG_EVENT_RIGHT_MOUSE_DRAGGED,
            }
        );
        assert_eq!(
            mac_pointer_event_chips()
                .run(
                    &DEFAULT_MAC_POINTER_EVENT_COLD_POLICY,
                    MacPointerEventInput {
                        phase: PointerPhaseKind::Down,
                        button: PointerButtonKind::Middle,
                        buttons: 4,
                    },
                )
                .unwrap(),
            MacPointerEventPlan {
                cg_button: 2,
                btn_id: 2,
                cg_event_type: CG_EVENT_OTHER_MOUSE_DOWN,
            }
        );
    }

    #[test]
    fn window_readiness_circuit_covers_all_16_combinations() {
        for window_exists in [false, true] {
            for is_minimized in [false, true] {
                for allow_restore in [false, true] {
                    for offscreen_clipped in [false, true] {
                        let expected = match (window_exists, is_minimized, allow_restore, offscreen_clipped) {
                            (false, _, _, _) => WindowReadinessAction::RejectClosed,
                            (true, true, true, _) => WindowReadinessAction::RestoreNoActivateAndClamp,
                            (true, true, false, _) => WindowReadinessAction::AliveMinimized,
                            (true, false, true, true) => WindowReadinessAction::ClampOnscreenNoActivate,
                            (true, false, _, _) => WindowReadinessAction::Ready,
                        };
                        let actual = window_readiness_chips()
                            .run(
                                &DEFAULT_WINDOW_READINESS_COLD_POLICY,
                                WindowReadinessFacts {
                                    window_exists,
                                    is_minimized,
                                    allow_restore,
                                    offscreen_clipped,
                                },
                            )
                            .expect("unique disjoint window readiness rule");
                        assert_eq!(
                            actual, expected,
                            "mismatch for ({window_exists}, {is_minimized}, {allow_restore}, {offscreen_clipped})"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn compute_clamped_window_origin_restores_offscreen_wechat_and_keeps_onscreen_windows() {
        // Exact WeChat repro on jason-hw-desktop: only 8px horizontally visible on 3840x2160 monitor.
        let primary = [(0.0, 0.0, 3840.0, 2120.0)];
        assert_eq!(
            compute_clamped_window_origin(3832.0, -8.0, 816.0, 960.0, &primary),
            Some((3024.0, 0.0))
        );
        // Already onscreen window must not move.
        assert_eq!(
            compute_clamped_window_origin(100.0, 100.0, 816.0, 960.0, &primary),
            None
        );
        // Window cleanly positioned on a secondary display must not move.
        let dual = [(0.0, 0.0, 3840.0, 2120.0), (3840.0, 0.0, 1920.0, 1080.0)];
        assert_eq!(
            compute_clamped_window_origin(3840.0, 0.0, 1920.0, 1080.0, &dual),
            None
        );
        // Oversized window larger than the monitor clamps to the monitor origin.
        assert_eq!(
            compute_clamped_window_origin(-2000.0, -1500.0, 4200.0, 2600.0, &primary),
            Some((0.0, 0.0))
        );
    }
}
