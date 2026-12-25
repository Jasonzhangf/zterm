//! Pure input point policy tables.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RememberedInputPointChoice {
    UseVerifiedEditable,
    UseLastWindowClick,
    None,
}

// @table:decisions id=zterm_input.remembered_input_point_rules object=WindowFocus module=zterm_input
pub const REMEMBERED_INPUT_POINT_RULES: &[(bool, Option<bool>, RememberedInputPointChoice)] = &[
    (true, None, RememberedInputPointChoice::UseVerifiedEditable),
    (false, Some(true), RememberedInputPointChoice::UseLastWindowClick),
    (false, Some(false), RememberedInputPointChoice::None),
];

pub fn decide_remembered_input_point_choice(
    has_verified_editable: bool,
    has_last_window_click: bool,
) -> RememberedInputPointChoice {
    appsdk_table_engine::decide(
        REMEMBERED_INPUT_POINT_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.0 == has_verified_editable && row.1.is_none_or(|v| v == has_last_window_click),
        |row| Ok(row.2),
    )
    .expect("complete disjoint WindowFocus remembered input point rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputBoxFocusAction {
    KeepFocusedEditable,
    ClickRememberedEditable,
    ClickDiscoveredEditable,
    ClickLastWindowPoint,
    NoInputPointFound,
}

#[derive(Debug, Clone, Copy)]
pub struct InputBoxFocusRule {
    pub already_focused_editable: bool,
    pub has_verified_remembered: Option<bool>,
    pub has_discovered_editable: Option<bool>,
    pub has_last_window_click: Option<bool>,
    pub action: InputBoxFocusAction,
}

// @table:decisions id=zterm_input.input_box_focus_strategy_rules object=WindowFocus module=zterm_input
pub const INPUT_BOX_FOCUS_STRATEGY_RULES: &[InputBoxFocusRule] = &[
    InputBoxFocusRule {
        already_focused_editable: true,
        has_verified_remembered: None,
        has_discovered_editable: None,
        has_last_window_click: None,
        action: InputBoxFocusAction::KeepFocusedEditable,
    },
    InputBoxFocusRule {
        already_focused_editable: false,
        has_verified_remembered: Some(true),
        has_discovered_editable: None,
        has_last_window_click: None,
        action: InputBoxFocusAction::ClickRememberedEditable,
    },
    InputBoxFocusRule {
        already_focused_editable: false,
        has_verified_remembered: Some(false),
        has_discovered_editable: Some(true),
        has_last_window_click: None,
        action: InputBoxFocusAction::ClickDiscoveredEditable,
    },
    InputBoxFocusRule {
        already_focused_editable: false,
        has_verified_remembered: Some(false),
        has_discovered_editable: Some(false),
        has_last_window_click: Some(true),
        action: InputBoxFocusAction::ClickLastWindowPoint,
    },
    InputBoxFocusRule {
        already_focused_editable: false,
        has_verified_remembered: Some(false),
        has_discovered_editable: Some(false),
        has_last_window_click: Some(false),
        action: InputBoxFocusAction::NoInputPointFound,
    },
];

pub fn decide_input_box_focus_action_with_rules(
    rules: &[InputBoxFocusRule],
    already_focused_editable: bool,
    has_verified_remembered: bool,
    has_discovered_editable: bool,
    has_last_window_click: bool,
) -> InputBoxFocusAction {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.already_focused_editable == already_focused_editable
                && row.has_verified_remembered.is_none_or(|v| v == has_verified_remembered)
                && row.has_discovered_editable.is_none_or(|v| v == has_discovered_editable)
                && row.has_last_window_click.is_none_or(|v| v == has_last_window_click)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WindowFocus input box focus strategy rules")[0]
}

pub fn decide_input_box_focus_action(
    already_focused_editable: bool,
    has_verified_remembered: bool,
    has_discovered_editable: bool,
    has_last_window_click: bool,
) -> InputBoxFocusAction {
    decide_input_box_focus_action_with_rules(
        INPUT_BOX_FOCUS_STRATEGY_RULES,
        already_focused_editable,
        has_verified_remembered,
        has_discovered_editable,
        has_last_window_click,
    )
}

// @table:decisions id=zterm_input.editable_role_score_rules object=WindowFocus module=zterm_input
pub const EDITABLE_ROLE_SCORE_RULES: &[(&str, i32)] = &[
    ("AXTextArea", 400),
    ("AXGroup", 350),
    ("AXTextField", 220),
    ("AXComboBox", 180),
    ("AXSearchField", 80),
];

pub fn score_editable_candidate_in_window(
    rect: (f64, f64, f64, f64),
    win_bounds: (f64, f64, f64, f64),
    role: &str,
) -> i64 {
    let (_, ry, rw, rh) = rect;
    let (_, wy, _, wh) = win_bounds;
    let role_score = appsdk_table_engine::find_rule(EDITABLE_ROLE_SCORE_RULES, |row| row.0 == role)
        .ok()
        .flatten()
        .map(|row| row.1 as i64)
        .unwrap_or(100);
    let safe_wh = wh.max(1.0);
    let center_rel_y = ((ry + rh * 0.5) - wy) / safe_wh;
    let lower_half_bonus = ((center_rel_y.clamp(0.0, 1.0)) * 300.0).round() as i64;
    let width_bonus = (rw.clamp(0.0, 800.0) * 0.25).round() as i64;
    let height_bonus = (rh.clamp(0.0, 260.0) * 0.5).round() as i64;
    role_score + lower_half_bonus + width_bonus + height_bonus
}

#[cfg(test)]
mod input_box_focus_policy_tests {
    use super::*;

    #[test]
    fn input_box_focus_strategy_covers_all_states_and_keeps_focused_editable() {
        assert_eq!(
            decide_input_box_focus_action(true, true, true, true),
            InputBoxFocusAction::KeepFocusedEditable
        );
        assert_eq!(
            decide_input_box_focus_action(false, true, true, true),
            InputBoxFocusAction::ClickRememberedEditable
        );
        assert_eq!(
            decide_input_box_focus_action(false, false, true, true),
            InputBoxFocusAction::ClickDiscoveredEditable
        );
        assert_eq!(
            decide_input_box_focus_action(false, false, false, true),
            InputBoxFocusAction::ClickLastWindowPoint
        );
        assert_eq!(
            decide_input_box_focus_action(false, false, false, false),
            InputBoxFocusAction::NoInputPointFound
        );
    }

    #[test]
    fn input_box_focus_strategy_changes_behavior_when_table_is_swapped() {
        let custom_rules = &[
            InputBoxFocusRule {
                already_focused_editable: true,
                has_verified_remembered: None,
                has_discovered_editable: None,
                has_last_window_click: None,
                action: InputBoxFocusAction::ClickRememberedEditable,
            },
            InputBoxFocusRule {
                already_focused_editable: false,
                has_verified_remembered: None,
                has_discovered_editable: None,
                has_last_window_click: None,
                action: InputBoxFocusAction::NoInputPointFound,
            },
        ];
        assert_eq!(
            decide_input_box_focus_action_with_rules(custom_rules, true, false, false, false),
            InputBoxFocusAction::ClickRememberedEditable
        );
        assert_eq!(
            decide_input_box_focus_action_with_rules(custom_rules, false, true, true, true),
            InputBoxFocusAction::NoInputPointFound
        );
    }

    #[test]
    fn editable_candidate_scoring_prefers_bottom_chat_composer_over_top_search_bar() {
        let win = (0.0, 0.0, 1200.0, 800.0);
        let top_search = (200.0, 40.0, 400.0, 30.0);
        let bottom_composer = (300.0, 680.0, 600.0, 80.0);
        let search_score = score_editable_candidate_in_window(top_search, win, "AXSearchField");
        let composer_score = score_editable_candidate_in_window(bottom_composer, win, "AXTextArea");
        let group_composer_score = score_editable_candidate_in_window(bottom_composer, win, "AXGroup");
        assert!(composer_score > search_score);
        assert!(group_composer_score > search_score);
    }
}
