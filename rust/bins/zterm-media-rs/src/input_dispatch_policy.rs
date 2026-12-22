//! Pure remote input policy tables, grants, and key mapping (no IO).

// @table:decisions object=RemoteInput module=remote_window_input
const PTT_KEY_ROWS: &[(&str, &str, &str)] = &[
    ("right-command", "Meta", "MetaRight"),
    ("left-command", "Meta", "MetaLeft"),
    ("right-control", "Control", "ControlRight"),
    ("left-control", "Control", "ControlLeft"),
    ("left-option", "Alt", "AltLeft"),
    ("f18", "F18", "F18"),
    ("fn", "Fn", "Fn"),
];
const PTT_KEY_DEFAULT: (&str, &str) = ("Alt", "AltRight");

pub(crate) fn map_ptt_key(ptt_key: &str) -> (String, String) {
    let (key, code) = appsdk_table_engine::find_rule(PTT_KEY_ROWS, |row| row.0 == ptt_key)
        .ok()
        .flatten()
        .map(|row| (row.1, row.2))
        .unwrap_or(PTT_KEY_DEFAULT);
    (key.to_string(), code.to_string())
}

// @table:decisions object=StageTransfer module=remote_window_input
const TRANSFER_GRANTS: &[(bool, bool, bool)] = &[(true, true, true)];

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

#[derive(Clone, Copy)]
pub(crate) struct RegisteredWindowResizeRule {
    pub(crate) is_registered_desktop_stage: bool,
    pub(crate) decision: RegisteredWindowResizeDecision,
}

// @table:decisions object=StageTransfer module=remote_window_input
const REGISTERED_WINDOW_RESIZE_POLICY_RULES: &[RegisteredWindowResizeRule] = &[
    RegisteredWindowResizeRule {
        is_registered_desktop_stage: true,
        decision: RegisteredWindowResizeDecision::RefusePreserveStageCell,
    },
    RegisteredWindowResizeRule {
        is_registered_desktop_stage: false,
        decision: RegisteredWindowResizeDecision::ApplyResize,
    },
];

pub(crate) fn decide_registered_window_resize(
    is_registered_desktop_stage: bool,
) -> RegisteredWindowResizeDecision {
    appsdk_table_engine::decide(
        REGISTERED_WINDOW_RESIZE_POLICY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.is_registered_desktop_stage == is_registered_desktop_stage,
        |row| Ok(row.decision),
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

// @table:decisions object=RemoteInput module=remote_window_input
pub(crate) const INPUT_GRANTS: &[InputFacts] = &[
    InputFacts { owner: true, epoch: true, target: true, atlas_focus: None },
    InputFacts { owner: true, epoch: true, target: true, atlas_focus: Some(true) },
];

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

// @table:decisions object=RemoteInput module=remote_window_input
const DESKTOP_CLICK_FOCUS_RULES: &[DesktopClickFocusRule] = &[
    DesktopClickFocusRule { is_desktop_stream: false, is_primary_down_or_click: false, hit_differs_from_frontmost: false, action: DesktopClickFocusAction::KeepCurrent },
    DesktopClickFocusRule { is_desktop_stream: false, is_primary_down_or_click: false, hit_differs_from_frontmost: true, action: DesktopClickFocusAction::KeepCurrent },
    DesktopClickFocusRule { is_desktop_stream: false, is_primary_down_or_click: true, hit_differs_from_frontmost: false, action: DesktopClickFocusAction::KeepCurrent },
    DesktopClickFocusRule { is_desktop_stream: false, is_primary_down_or_click: true, hit_differs_from_frontmost: true, action: DesktopClickFocusAction::KeepCurrent },
    DesktopClickFocusRule { is_desktop_stream: true, is_primary_down_or_click: false, hit_differs_from_frontmost: false, action: DesktopClickFocusAction::KeepCurrent },
    DesktopClickFocusRule { is_desktop_stream: true, is_primary_down_or_click: false, hit_differs_from_frontmost: true, action: DesktopClickFocusAction::KeepCurrent },
    DesktopClickFocusRule { is_desktop_stream: true, is_primary_down_or_click: true, hit_differs_from_frontmost: false, action: DesktopClickFocusAction::ClearCacheAndFocusDesktopOnly },
    DesktopClickFocusRule { is_desktop_stream: true, is_primary_down_or_click: true, hit_differs_from_frontmost: true, action: DesktopClickFocusAction::ActivateHitWindow },
];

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
