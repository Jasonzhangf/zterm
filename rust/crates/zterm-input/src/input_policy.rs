//! Pure input point policy tables.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RememberedInputPointChoice {
    UseVerifiedEditable,
    UseLastWindowClick,
    None,
}

// @table:decisions object=WindowFocus module=zterm_input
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
