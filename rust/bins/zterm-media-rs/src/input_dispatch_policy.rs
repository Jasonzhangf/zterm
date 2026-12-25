//! Pure remote input policy tables, grants, and key mapping (no IO).

include!("generated/input_dispatch_policy_tables.rs");
const PTT_KEY_DEFAULT: (&str, &str) = ("Alt", "AltRight");

pub(crate) fn map_ptt_key(ptt_key: &str) -> (String, String) {
    let (key, code) = appsdk_table_engine::find_rule(PTT_KEY_ROWS, |row| row.0 == ptt_key)
        .ok()
        .flatten()
        .map(|row| (row.1, row.2))
        .unwrap_or(PTT_KEY_DEFAULT);
    (key.to_string(), code.to_string())
}


pub(crate) fn transfer_allowed(adapt: bool, exact: bool, exclusive: bool) -> bool {
    matches!(appsdk_table_engine::find_rule(TRANSFER_GRANTS, |row| {
        *row == (adapt, exact, exclusive)
    }), Ok(Some(_)))
}

#[test]
fn transfer_requires_authorized_exclusive_target() {
    assert!(transfer_allowed(true, true, true));
    assert!(!transfer_allowed(false, true, true));
    assert!(!transfer_allowed(true, false, true));
    assert!(!transfer_allowed(true, true, false));
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RegisteredWindowResizeDecision {
    RefusePreserveStageCell,
    ApplyResize,
}


pub(crate) fn decide_registered_window_resize(
    is_registered_desktop_stage: bool,
) -> RegisteredWindowResizeDecision {
    appsdk_table_engine::decide(
        REGISTERED_WINDOW_RESIZE_POLICY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.0 == is_registered_desktop_stage,
        |row| Ok(row.1),
    )
    .expect("complete disjoint StageTransfer resize rules")[0]
}

#[test]
fn registered_desktop_stage_refuses_remote_window_resize() {
    assert_eq!(
        decide_registered_window_resize(true),
        RegisteredWindowResizeDecision::RefusePreserveStageCell
    );
    assert_eq!(
        decide_registered_window_resize(false),
        RegisteredWindowResizeDecision::ApplyResize
    );
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct InputFacts {
    pub(crate) owner: bool,
    pub(crate) epoch: bool,
    pub(crate) target: bool,
    // None is an ordinary capture. Atlas inputs require the active member.
    pub(crate) atlas_focus: Option<bool>,
}


pub(crate) fn authorize_input(grants: &[InputFacts], facts: InputFacts) -> Result<(), &'static str> {
    appsdk_table_engine::authorize(grants, |row| *row == facts, |_| true,
        "input_target_not_authorized", |_| Ok(())).map(|_| ())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DesktopClickFocusAction {
    KeepCurrent,
    ClearCacheAndFocusDesktopOnly,
    ActivateHitWindow,
}

#[derive(Clone, Copy)]
pub(crate) struct DesktopClickFocusRule {
    pub(crate) is_desktop_stream: bool,
    pub(crate) is_primary_down_or_click: bool,
    pub(crate) hit_differs_from_frontmost: bool,
    pub(crate) action: DesktopClickFocusAction,
}


pub(crate) fn decide_desktop_click_focus(
    is_desktop_stream: bool,
    is_primary_down_or_click: bool,
    hit_differs_from_frontmost: bool,
) -> DesktopClickFocusAction {
    appsdk_table_engine::find_rule(DESKTOP_CLICK_FOCUS_RULES, |row| {
        row.is_desktop_stream == is_desktop_stream
            && row.is_primary_down_or_click == is_primary_down_or_click
            && row.hit_differs_from_frontmost == hit_differs_from_frontmost
    })
    .ok()
    .flatten()
    .map(|row| row.action)
    .unwrap_or(DesktopClickFocusAction::KeepCurrent)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeyInputBoxFocusAction {
    WindowFocusOnly,
    EnsureInputBoxFast,
    EnsureInputBoxWithAxDiscovery,
}

#[derive(Clone, Copy)]
pub(crate) struct KeyInputBoxFocusRule {
    pub(crate) is_hardware_vm: bool,
    pub(crate) is_paste_shortcut: Option<bool>,
    pub(crate) is_multi_char_text: Option<bool>,
    pub(crate) is_single_char_text: Option<bool>,
    pub(crate) action: KeyInputBoxFocusAction,
}


pub(crate) fn decide_key_input_box_focus_with_rules(
    rules: &[KeyInputBoxFocusRule],
    is_hardware_vm: bool,
    is_paste_shortcut: bool,
    is_multi_char_text: bool,
    is_single_char_text: bool,
) -> KeyInputBoxFocusAction {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_hardware_vm == is_hardware_vm
                && row.is_paste_shortcut.is_none_or(|v| v == is_paste_shortcut)
                && row.is_multi_char_text.is_none_or(|v| v == is_multi_char_text)
                && row.is_single_char_text.is_none_or(|v| v == is_single_char_text)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint RemoteInput key input box focus rules")[0]
}

pub(crate) fn decide_key_input_box_focus(
    is_hardware_vm: bool,
    is_paste_shortcut: bool,
    is_multi_char_text: bool,
    is_single_char_text: bool,
) -> KeyInputBoxFocusAction {
    decide_key_input_box_focus_with_rules(
        KEY_INPUT_BOX_FOCUS_RULES,
        is_hardware_vm,
        is_paste_shortcut,
        is_multi_char_text,
        is_single_char_text,
    )
}

#[cfg(test)]
#[path = "input_dispatch_policy_key_input_box_focus_tests_test.rs"]
mod key_input_box_focus_tests;
