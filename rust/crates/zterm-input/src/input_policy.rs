//! Pure input point policy tables.

include!("generated/input_policy_tables.rs");
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RememberedInputPointChoice {
    UseVerifiedEditable,
    UseLastWindowClick,
    None,
}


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
#[path = "input_policy_input_box_focus_policy_tests_test.rs"]
mod input_box_focus_policy_tests;
