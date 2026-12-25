//! Pure main-loop stream/quality/paste policy tables.

// @table:decisions id=main.encoder_group_kind_rules object=HardwareEncoder module=main
pub(crate) const ENCODER_GROUP_KIND_RULES: &[(bool, bool, &str)] = &[
    (true, false, "display"),
    (true, true, "display"),
    (false, true, "app-group"),
    (false, false, "standalone-app"),
];

pub(crate) fn classify_encoder_group_kind(is_display: bool, is_group: bool) -> &'static str {
    appsdk_table_engine::find_rule(ENCODER_GROUP_KIND_RULES, |r| {
        r.0 == is_display && r.1 == is_group
    })
    .ok()
    .flatten()
    .map(|r| r.2)
    .unwrap_or("standalone-app")
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum QualityResizeOp {
    LiveResize,
    KeepCurrent,
}

#[derive(Clone, Copy)]
struct QualityResizeRule {
    exclusive_encoder: Option<bool>,
    is_atlas: Option<bool>,
    req_dims_valid: Option<bool>,
    dims_differ: Option<bool>,
    op: QualityResizeOp,
}

// @table:decisions object=HardwareEncoder module=main_policy
pub(crate) const QUALITY_REQUEST_RESIZE_RULES: &[QualityResizeRule] = &[
    QualityResizeRule {
        exclusive_encoder: Some(true),
        is_atlas: Some(false),
        req_dims_valid: Some(true),
        dims_differ: Some(true),
        op: QualityResizeOp::LiveResize,
    },
    QualityResizeRule {
        exclusive_encoder: Some(false),
        is_atlas: None,
        req_dims_valid: None,
        dims_differ: None,
        op: QualityResizeOp::KeepCurrent,
    },
    QualityResizeRule {
        exclusive_encoder: Some(true),
        is_atlas: Some(true),
        req_dims_valid: None,
        dims_differ: None,
        op: QualityResizeOp::KeepCurrent,
    },
    QualityResizeRule {
        exclusive_encoder: Some(true),
        is_atlas: Some(false),
        req_dims_valid: Some(false),
        dims_differ: None,
        op: QualityResizeOp::KeepCurrent,
    },
    QualityResizeRule {
        exclusive_encoder: Some(true),
        is_atlas: Some(false),
        req_dims_valid: Some(true),
        dims_differ: Some(false),
        op: QualityResizeOp::KeepCurrent,
    },
];

pub(crate) fn resolve_quality_resize_op(
    exclusive_encoder: bool,
    is_atlas: bool,
    req_dims_valid: bool,
    dims_differ: bool,
) -> QualityResizeOp {
    appsdk_table_engine::find_rule(QUALITY_REQUEST_RESIZE_RULES, |r| {
        r.exclusive_encoder.is_none_or(|v| v == exclusive_encoder)
            && r.is_atlas.is_none_or(|v| v == is_atlas)
            && r.req_dims_valid.is_none_or(|v| v == req_dims_valid)
            && r.dims_differ.is_none_or(|v| v == dims_differ)
    })
    .ok()
    .flatten()
    .map(|r| r.op)
    .unwrap_or(QualityResizeOp::KeepCurrent)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum QualityKeyframeOp {
    ForceKeyframe,
    KeepGop,
}

// @table:decisions id=main.quality_keyframe_trigger_rules object=HardwareEncoder module=main
pub(crate) const QUALITY_KEYFRAME_TRIGGER_RULES: &[(bool, Option<bool>, QualityKeyframeOp)] = &[
    (true, None, QualityKeyframeOp::ForceKeyframe),
    (false, Some(true), QualityKeyframeOp::ForceKeyframe),
    (false, Some(false), QualityKeyframeOp::KeepGop),
];

pub(crate) fn resolve_quality_keyframe_op(
    resumed: bool,
    prev_bps: u32,
    prev_fps: u32,
    next_bps: u32,
    next_fps: u32,
    is_paused: bool,
) -> QualityKeyframeOp {
    let promoted = !is_paused
        && (next_bps >= prev_bps.saturating_mul(3) / 2 || next_fps >= prev_fps.saturating_mul(2));
    appsdk_table_engine::find_rule(QUALITY_KEYFRAME_TRIGGER_RULES, |r| {
        r.0 == resumed && r.1.is_none_or(|p| p == promoted)
    })
    .ok()
    .flatten()
    .map(|r| r.2)
    .unwrap_or(QualityKeyframeOp::KeepGop)
}

// @table:decisions id=main.target_already_in_capture_rules object=HardwareEncoder module=main
pub(crate) const TARGET_ALREADY_IN_CAPTURE_RULES: &[(Option<bool>, Option<bool>, Option<bool>, bool)] = &[
    (Some(true), Some(true), None, true),
    (Some(true), Some(false), Some(true), true),
    (Some(true), Some(false), Some(false), false),
    (Some(false), None, Some(true), true),
    (Some(false), None, Some(false), false),
];

pub(crate) fn decide_target_already_in_capture(
    requested_matches: bool,
    staged_matches: bool,
    direct_encoder_matches: bool,
) -> bool {
    appsdk_table_engine::find_rule(TARGET_ALREADY_IN_CAPTURE_RULES, |r| {
        r.0.is_none_or(|v| v == requested_matches)
            && r.1.is_none_or(|v| v == staged_matches)
            && r.2.is_none_or(|v| v == direct_encoder_matches)
    })
    .ok()
    .flatten()
    .map(|r| r.3)
    .unwrap_or(false)
}

// @table:decisions id=main.desktop_stage_switch_eligible_rules object=HardwareEncoder module=main
pub(crate) const DESKTOP_STAGE_SWITCH_ELIGIBLE_RULES: &[(Option<bool>, Option<bool>, Option<bool>, bool)] = &[
    (Some(true), Some(false), Some(true), true),
    (Some(true), Some(false), Some(false), false),
    (Some(true), Some(true), None, false),
    (Some(false), None, None, false),
];

pub(crate) fn decide_desktop_stage_switch_eligible(
    desktop_stage_enabled: bool,
    is_windows: bool,
    has_window_target: bool,
) -> bool {
    appsdk_table_engine::find_rule(DESKTOP_STAGE_SWITCH_ELIGIBLE_RULES, |r| {
        r.0.is_none_or(|v| v == desktop_stage_enabled)
            && r.1.is_none_or(|v| v == is_windows)
            && r.2.is_none_or(|v| v == has_window_target)
    })
    .ok()
    .flatten()
    .map(|r| r.3)
    .unwrap_or(false)
}

// @table:decisions id=main.host_paste_shortcut_rules object=HardwareEncoder module=main
pub(crate) const HOST_PASTE_SHORTCUT_RULES: &[(bool, Option<bool>, bool)] = &[
    (false, None, true),
    (true, Some(true), true),
    (true, Some(false), false),
];

pub(crate) fn decide_host_paste_use_ctrl(is_macos: bool, requested_ctrl_v: bool) -> bool {
    appsdk_table_engine::find_rule(HOST_PASTE_SHORTCUT_RULES, |r| {
        r.0 == is_macos && r.1.is_none_or(|v| v == requested_ctrl_v)
    })
    .ok()
    .flatten()
    .map(|r| r.2)
    .unwrap_or(!is_macos)
}
