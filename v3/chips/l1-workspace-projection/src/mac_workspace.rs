// @chip:circuit-pure
//! Pure workbench layout synchronization, instance guard, new-tab home grid,
//! quickbar formatting, panel screenshot FSM, rail tone, pane header/switcher
//! specifications, and stop-status settlement policies.
//!
//! Zero I/O, zero platform names in code or comments, zero handwritten branches
//! outside `#[cfg(test)]`.

use crate::workspace_split::eval_ws_flag_decode;
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    fsm::{EnabledOpRow, TransitionRow},
    logic,
    lut::{self, range_bucket_lut, RangeBucketRow},
    mux,
};
use zterm_v3_l0::fsm_step::{step_fsm, FsmPolicyTable};

pub const L1_WORKBENCH_SYNC_CHIP_ID: &str = "l1.workspace_projection.workbench_sync";
pub const DEFAULT_ACTIVE_WINDOW_HEARTBEAT_TTL_MS: u64 = 30_000;
pub const DEFAULT_SYNC_SPLIT_RATIO_MIN: f64 = 0.15;
pub const DEFAULT_SYNC_SPLIT_RATIO_MAX: f64 = 0.85;
pub const DEFAULT_SYNC_MAX_ITEMS: usize = 32;

// -----------------------------------------------------------------------------
// 1. Layout Sync Enums & Tables
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncedTargetKind {
    Empty = 0,
    RemoteDisplay = 1,
    RemoteWindow = 2,
    Terminal = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncWindowGroupRole {
    Standalone = 0,
    GroupPrimary = 1,
    GroupMember = 2,
}

// @table:decisions id=l1_workspace_projection.sync_target_kind hit=unique
// Wire order: [is_empty, is_remote_stream, is_display_target]
pub const DEFAULT_SYNC_TARGET_KIND_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: SyncedTargetKind::Empty as u16 },
    FlagRow { when: [NOT, IS, IS], out: SyncedTargetKind::RemoteDisplay as u16 },
    FlagRow { when: [NOT, IS, NOT], out: SyncedTargetKind::RemoteWindow as u16 },
    FlagRow { when: [NOT, NOT, ANY], out: SyncedTargetKind::Terminal as u16 },
];

pub const SYNC_TARGET_KIND_LABELS: &[(u16, SyncedTargetKind)] = &[
    (SyncedTargetKind::Empty as u16, SyncedTargetKind::Empty),
    (SyncedTargetKind::RemoteDisplay as u16, SyncedTargetKind::RemoteDisplay),
    (SyncedTargetKind::RemoteWindow as u16, SyncedTargetKind::RemoteWindow),
    (SyncedTargetKind::Terminal as u16, SyncedTargetKind::Terminal),
];

// @table:decisions id=l1_workspace_projection.sync_window_group_role hit=unique
// Wire order: [is_window_non_fullscreen, has_host_key, group_ge_2, is_primary]
pub const DEFAULT_SYNC_GROUP_ROLE_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: SyncWindowGroupRole::Standalone as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY], out: SyncWindowGroupRole::Standalone as u16 },
    FlagRow { when: [IS, IS, NOT, ANY], out: SyncWindowGroupRole::Standalone as u16 },
    FlagRow { when: [IS, IS, IS, IS], out: SyncWindowGroupRole::GroupPrimary as u16 },
    FlagRow { when: [IS, IS, IS, NOT], out: SyncWindowGroupRole::GroupMember as u16 },
];

pub const SYNC_GROUP_ROLE_LABELS: &[(u16, SyncWindowGroupRole)] = &[
    (SyncWindowGroupRole::Standalone as u16, SyncWindowGroupRole::Standalone),
    (SyncWindowGroupRole::GroupPrimary as u16, SyncWindowGroupRole::GroupPrimary),
    (SyncWindowGroupRole::GroupMember as u16, SyncWindowGroupRole::GroupMember),
];

// -----------------------------------------------------------------------------
// 2. Window Instance Guard
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowInitialRestorePolicy {
    RestoreOwnTabs = 0,
    RestoreLastSession = 1,
    FreshEmptyWindow = 2,
    ApplyDefaultProfile = 3,
}

// @table:decisions id=l1_workspace_projection.window_initial_restore hit=unique
// Wire order: [has_own_saved_tabs, has_initial_display_layout, has_other_live_window, has_last_session_tabs]
pub const DEFAULT_WINDOW_RESTORE_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: WindowInitialRestorePolicy::RestoreOwnTabs as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS], out: WindowInitialRestorePolicy::RestoreLastSession as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: WindowInitialRestorePolicy::FreshEmptyWindow as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY], out: WindowInitialRestorePolicy::FreshEmptyWindow as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: WindowInitialRestorePolicy::ApplyDefaultProfile as u16 },
];

pub const WINDOW_RESTORE_LABELS: &[(u16, WindowInitialRestorePolicy)] = &[
    (WindowInitialRestorePolicy::RestoreOwnTabs as u16, WindowInitialRestorePolicy::RestoreOwnTabs),
    (WindowInitialRestorePolicy::RestoreLastSession as u16, WindowInitialRestorePolicy::RestoreLastSession),
    (WindowInitialRestorePolicy::FreshEmptyWindow as u16, WindowInitialRestorePolicy::FreshEmptyWindow),
    (WindowInitialRestorePolicy::ApplyDefaultProfile as u16, WindowInitialRestorePolicy::ApplyDefaultProfile),
];

// -----------------------------------------------------------------------------
// 3. New-Tab Home & Multi-Pane Batch Layout
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewTabLayoutMode {
    Wide = 0,
    Medium = 1,
    Narrow = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BatchLayoutShape {
    Single = 0,
    LinearRow = 1,
    LinearColumn = 2,
    Grid2d = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NewTabLayoutConfig {
    pub mode: NewTabLayoutMode,
    pub host_columns: u8,
    pub cloud_columns: u8,
    pub split_two_column: bool,
}

// @table:decisions id=l1_workspace_projection.new_tab_layout_buckets hit=unique
pub const DEFAULT_NEW_TAB_WIDTH_BUCKETS: &[RangeBucketRow<u64, u16>] = &[
    RangeBucketRow { min_incl: Some(0), max_excl: Some(600), out: NewTabLayoutMode::Narrow as u16 },
    RangeBucketRow { min_incl: Some(600), max_excl: Some(920), out: NewTabLayoutMode::Medium as u16 },
    RangeBucketRow { min_incl: Some(920), max_excl: None, out: NewTabLayoutMode::Wide as u16 },
];

pub const NEW_TAB_LAYOUT_CONFIGS: &[(u16, NewTabLayoutConfig)] = &[
    (NewTabLayoutMode::Wide as u16, NewTabLayoutConfig { mode: NewTabLayoutMode::Wide, host_columns: 2, cloud_columns: 1, split_two_column: true }),
    (NewTabLayoutMode::Medium as u16, NewTabLayoutConfig { mode: NewTabLayoutMode::Medium, host_columns: 2, cloud_columns: 2, split_two_column: false }),
    (NewTabLayoutMode::Narrow as u16, NewTabLayoutConfig { mode: NewTabLayoutMode::Narrow, host_columns: 1, cloud_columns: 1, split_two_column: false }),
];

// @table:decisions id=l1_workspace_projection.batch_layout_shape hit=unique
// Wire order: [count_le_1, preset_horizontal, preset_vertical, preset_grid, count_eq_2, portrait]
pub const DEFAULT_BATCH_LAYOUT_ROWS: &[FlagRow<u16, 6>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY, ANY], out: BatchLayoutShape::Single as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY, ANY], out: BatchLayoutShape::LinearRow as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY, ANY, ANY], out: BatchLayoutShape::LinearColumn as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS, NOT, ANY], out: BatchLayoutShape::Grid2d as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS, IS, NOT], out: BatchLayoutShape::LinearRow as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS, IS, IS], out: BatchLayoutShape::LinearColumn as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS, IS], out: BatchLayoutShape::LinearColumn as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS, NOT], out: BatchLayoutShape::LinearRow as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, ANY], out: BatchLayoutShape::Grid2d as u16 },
];

pub const BATCH_LAYOUT_LABELS: &[(u16, BatchLayoutShape)] = &[
    (BatchLayoutShape::Single as u16, BatchLayoutShape::Single),
    (BatchLayoutShape::LinearRow as u16, BatchLayoutShape::LinearRow),
    (BatchLayoutShape::LinearColumn as u16, BatchLayoutShape::LinearColumn),
    (BatchLayoutShape::Grid2d as u16, BatchLayoutShape::Grid2d),
];

// -----------------------------------------------------------------------------
// 4. Panel Screenshot FSM
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenshotPhase {
    Idle = 0,
    Edit = 1,
    Apps = 2,
    Capture = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenshotOp {
    Edit = 0,
    Apps = 1,
    Select = 2,
    Back = 3,
    Confirm = 4,
    Failed = 5,
    Copied = 6,
    Cancel = 7,
}

// @table:transitions id=l1_workspace_projection.panel_screenshot_transitions initial=0
pub const DEFAULT_SCREENSHOT_TRANSITIONS: &[TransitionRow<u16, u16, u16>] = &[
    TransitionRow { from: 0, on: 0, to: 1, action: 1 },
    TransitionRow { from: 0, on: 1, to: 2, action: 2 },
    TransitionRow { from: 1, on: 1, to: 2, action: 2 },
    TransitionRow { from: 2, on: 2, to: 1, action: 1 },
    TransitionRow { from: 2, on: 3, to: 1, action: 1 },
    TransitionRow { from: 1, on: 4, to: 3, action: 3 },
    TransitionRow { from: 3, on: 5, to: 1, action: 1 },
    TransitionRow { from: 3, on: 6, to: 0, action: 0 },
    TransitionRow { from: 2, on: 7, to: 0, action: 0 },
    TransitionRow { from: 1, on: 7, to: 0, action: 0 },
];

const EMPTY_ENABLED_OPS: &[EnabledOpRow<u16, u16>] = &[];

pub const SCREENSHOT_PHASE_LABELS: &[(u16, ScreenshotPhase)] = &[
    (ScreenshotPhase::Idle as u16, ScreenshotPhase::Idle),
    (ScreenshotPhase::Edit as u16, ScreenshotPhase::Edit),
    (ScreenshotPhase::Apps as u16, ScreenshotPhase::Apps),
    (ScreenshotPhase::Capture as u16, ScreenshotPhase::Capture),
];

// -----------------------------------------------------------------------------
// 5. Pane Header, Switcher Tiers, Stream Config & Group Membership
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaneHeaderActionSpec {
    pub action_id: &'static str,
    pub icon: &'static str,
    pub label: &'static str,
    pub tooltip: &'static str,
    pub stream_only: bool,
    pub requires_handler: bool,
}

pub const DEFAULT_PANE_HEADER_ACTION_SPECS: &[(&str, PaneHeaderActionSpec)] = &[
    ("detach", PaneHeaderActionSpec { action_id: "detach", icon: "layout-single", label: "独立串流", tooltip: "将当前窗口独立为单独串流，不受组合降清影响", stream_only: true, requires_handler: true }),
    ("split-right", PaneHeaderActionSpec { action_id: "split-right", icon: "split-vertical", label: "向右分屏", tooltip: "在当前面板右侧新建分屏", stream_only: false, requires_handler: false }),
    ("split-down", PaneHeaderActionSpec { action_id: "split-down", icon: "split-horizontal", label: "向下分屏", tooltip: "在当前面板下方新建分屏", stream_only: false, requires_handler: false }),
    ("float", PaneHeaderActionSpec { action_id: "float", icon: "grid", label: "弹出浮窗", tooltip: "将此面板弹出为独立浮窗（保持比例缩放）", stream_only: false, requires_handler: true }),
    ("fullscreen", PaneHeaderActionSpec { action_id: "fullscreen", icon: "fullscreen", label: "单格全屏", tooltip: "将此分屏铺满整个显示器 (Esc 退出)", stream_only: false, requires_handler: true }),
    ("close", PaneHeaderActionSpec { action_id: "close", icon: "close", label: "关闭面板", tooltip: "关闭当前分屏面板", stream_only: false, requires_handler: true }),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PaneSwitcherTierSpec {
    pub tier: &'static str,
    pub title: &'static str,
    pub show_detach_from_group_button: bool,
    pub show_current_host_apps: bool,
    pub show_active_groups: bool,
    pub show_displays: bool,
    pub show_virtual_displays: bool,
    pub show_host_list: bool,
    pub show_host_actions: bool,
    pub back_tier: Option<&'static str>,
    pub back_label: Option<&'static str>,
    pub next_tier: Option<&'static str>,
    pub next_tier_label: Option<&'static str>,
}

pub const DEFAULT_PANE_SWITCHER_TIER_SPECS: &[(&str, PaneSwitcherTierSpec)] = &[
    ("current-stream", PaneSwitcherTierSpec { tier: "current-stream", title: "当前主机应用与虚拟屏", show_detach_from_group_button: true, show_current_host_apps: true, show_active_groups: false, show_displays: false, show_virtual_displays: true, show_host_list: false, show_host_actions: false, back_tier: None, back_label: None, next_tier: Some("host-sources"), next_tier_label: Some("本机其他组合 / 物理显示器 ›") }),
    ("host-sources", PaneSwitcherTierSpec { tier: "host-sources", title: "本机其他组合 · 物理显示器", show_detach_from_group_button: false, show_current_host_apps: false, show_active_groups: true, show_displays: true, show_virtual_displays: false, show_host_list: false, show_host_actions: false, back_tier: Some("current-stream"), back_label: Some("‹ 返回应用与虚拟屏"), next_tier: Some("choose-host"), next_tier_label: Some("切换其他机器 ›") }),
    ("choose-host", PaneSwitcherTierSpec { tier: "choose-host", title: "选择机器", show_detach_from_group_button: false, show_current_host_apps: false, show_active_groups: false, show_displays: false, show_virtual_displays: false, show_host_list: true, show_host_actions: false, back_tier: Some("current-stream"), back_label: Some("‹ 返回当前应用"), next_tier: None, next_tier_label: None }),
    ("host-actions", PaneSwitcherTierSpec { tier: "host-actions", title: "目标机器操作", show_detach_from_group_button: false, show_current_host_apps: false, show_active_groups: false, show_displays: false, show_virtual_displays: false, show_host_list: false, show_host_actions: true, back_tier: Some("choose-host"), back_label: Some("‹ 返回机器列表"), next_tier: None, next_tier_label: None }),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TopRightStreamConfigSpec {
    pub scope: &'static str,
    pub heading: &'static str,
    pub scope_badge: &'static str,
    pub show_edit_current_group: bool,
    pub edit_current_group_hint: &'static str,
    pub show_bandwidth_axes: bool,
    pub show_dynamic_weak_net_scale: bool,
    pub show_font_tier_selector: bool,
    pub show_encoder_controls: bool,
    pub encoder_scope_notice: &'static str,
}

pub const DEFAULT_TOP_RIGHT_STREAM_CONFIG_SPECS: &[(&str, TopRightStreamConfigSpec)] = &[
    ("combined-group", TopRightStreamConfigSpec { scope: "combined-group", heading: "串流配置", scope_badge: "共享组合", show_edit_current_group: true, edit_current_group_hint: "修改组合会同步影响共享此组合推流的窗口", show_bandwidth_axes: true, show_dynamic_weak_net_scale: true, show_font_tier_selector: true, show_encoder_controls: true, encoder_scope_notice: "编码参数作用于当前串流连接" }),
    ("single-stream", TopRightStreamConfigSpec { scope: "single-stream", heading: "串流配置", scope_badge: "仅当前这一路", show_edit_current_group: false, edit_current_group_hint: "", show_bandwidth_axes: false, show_dynamic_weak_net_scale: false, show_font_tier_selector: false, show_encoder_controls: true, encoder_scope_notice: "仅影响当前这一路" }),
];

// @table:decisions id=l1_workspace_projection.pane_switcher_policy hit=unique
// Wire order: [is_split_pane, has_slot_crop]
pub const DEFAULT_PANE_SWITCHER_POLICY_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, NOT], out: 1 },
    FlagRow { when: [NOT, IS], out: 0 },
    FlagRow { when: [IS, NOT], out: 0 },
    FlagRow { when: [IS, IS], out: 0 },
];

pub const BOOL_CODE_LABELS: &[(u16, bool)] = &[(0, false), (1, true)];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanelGroupMembershipMode {
    None = 0,
    Detach = 1,
    Rejoin = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PanelGroupMembershipSpec {
    pub mode: PanelGroupMembershipMode,
    pub label: &'static str,
    pub menu_label: &'static str,
    pub tooltip: &'static str,
}

// @table:decisions id=l1_workspace_projection.panel_group_membership hit=unique
// Wire order: [is_streaming, is_app_window, is_in_combined_group, has_detach_handler, has_rejoin_handler]
pub const DEFAULT_PANEL_GROUP_MEMBERSHIP_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY], out: PanelGroupMembershipMode::None as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY], out: PanelGroupMembershipMode::None as u16 },
    FlagRow { when: [IS, IS, IS, IS, ANY], out: PanelGroupMembershipMode::Detach as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY], out: PanelGroupMembershipMode::None as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, IS], out: PanelGroupMembershipMode::Rejoin as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, NOT], out: PanelGroupMembershipMode::None as u16 },
];

pub const PANEL_GROUP_MEMBERSHIP_SPECS: &[(u16, PanelGroupMembershipSpec)] = &[
    (PanelGroupMembershipMode::None as u16, PanelGroupMembershipSpec { mode: PanelGroupMembershipMode::None, label: "", menu_label: "", tooltip: "" }),
    (PanelGroupMembershipMode::Detach as u16, PanelGroupMembershipSpec { mode: PanelGroupMembershipMode::Detach, label: "独立", menu_label: "把当前面板切为独立单流", tooltip: "将当前窗口独立为单独串流（可随时加回组合）" }),
    (PanelGroupMembershipMode::Rejoin as u16, PanelGroupMembershipSpec { mode: PanelGroupMembershipMode::Rejoin, label: "加回组合", menu_label: "把当前窗口加回主机组合", tooltip: "将当前独立窗口重新加入主机共享组合（保持当前排版）" }),
];

// -----------------------------------------------------------------------------
// 6. Stop Status Settlement
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopSettlementAction {
    IgnoreNonTerminal = 0,
    CompleteLocalStop = 1,
    RecoverUnexpectedRemoteStop = 2,
    ResetIdleAfterStop = 3,
}

pub const DEFAULT_TERMINAL_STOP_STATUSES: &[&str] =
    &["stopping", "cleanup-pending", "released", "absent", "stopped"];

// @table:decisions id=l1_workspace_projection.stop_status_settlement hit=unique
// Wire order: [is_terminal_stop_status, local_stop_pending, can_silent_recover]
pub const DEFAULT_STOP_SETTLEMENT_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: StopSettlementAction::IgnoreNonTerminal as u16 },
    FlagRow { when: [IS, IS, ANY], out: StopSettlementAction::CompleteLocalStop as u16 },
    FlagRow { when: [IS, NOT, IS], out: StopSettlementAction::RecoverUnexpectedRemoteStop as u16 },
    FlagRow { when: [IS, NOT, NOT], out: StopSettlementAction::ResetIdleAfterStop as u16 },
];

pub const STOP_SETTLEMENT_LABELS: &[(u16, StopSettlementAction)] = &[
    (StopSettlementAction::IgnoreNonTerminal as u16, StopSettlementAction::IgnoreNonTerminal),
    (StopSettlementAction::CompleteLocalStop as u16, StopSettlementAction::CompleteLocalStop),
    (StopSettlementAction::RecoverUnexpectedRemoteStop as u16, StopSettlementAction::RecoverUnexpectedRemoteStop),
    (StopSettlementAction::ResetIdleAfterStop as u16, StopSettlementAction::ResetIdleAfterStop),
];

// @table:protocols id=l1_workspace_projection.rail_diag_tone_colors direction=ui
pub const DEFAULT_RAIL_DIAG_TONE_COLORS: &[(&str, &str)] = &[
    ("pass", "#86efac"),
    ("fail", "#fca5a5"),
];

// -----------------------------------------------------------------------------
// Cold Policy Struct
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct WorkbenchSyncPolicy<'a> {
    pub target_kind_rows: &'a [FlagRow<u16, 3>],
    pub group_role_rows: &'a [FlagRow<u16, 4>],
    pub window_restore_rows: &'a [FlagRow<u16, 4>],
    pub width_buckets: &'a [RangeBucketRow<u64, u16>],
    pub batch_layout_rows: &'a [FlagRow<u16, 6>],
    pub screenshot_fsm: FsmPolicyTable<'a, u16, u16, u16, u16>,
    pub switcher_policy_rows: &'a [FlagRow<u16, 2>],
    pub membership_rows: &'a [FlagRow<u16, 5>],
    pub stop_settlement_rows: &'a [FlagRow<u16, 3>],
    pub terminal_stop_statuses: &'a [&'a str],
    pub tone_colors: &'a [(&'a str, &'a str)],
    pub split_ratio_min: f64,
    pub split_ratio_max: f64,
    pub heartbeat_ttl_ms: u64,
}

pub const DEFAULT_WORKBENCH_SYNC_POLICY: WorkbenchSyncPolicy<'static> = WorkbenchSyncPolicy {
    target_kind_rows: DEFAULT_SYNC_TARGET_KIND_ROWS,
    group_role_rows: DEFAULT_SYNC_GROUP_ROLE_ROWS,
    window_restore_rows: DEFAULT_WINDOW_RESTORE_ROWS,
    width_buckets: DEFAULT_NEW_TAB_WIDTH_BUCKETS,
    batch_layout_rows: DEFAULT_BATCH_LAYOUT_ROWS,
    screenshot_fsm: FsmPolicyTable {
        transitions: DEFAULT_SCREENSHOT_TRANSITIONS,
        ops: EMPTY_ENABLED_OPS,
        halt_state: u16::MAX,
        block_from_halt: false,
    },
    switcher_policy_rows: DEFAULT_PANE_SWITCHER_POLICY_ROWS,
    membership_rows: DEFAULT_PANEL_GROUP_MEMBERSHIP_ROWS,
    stop_settlement_rows: DEFAULT_STOP_SETTLEMENT_ROWS,
    terminal_stop_statuses: DEFAULT_TERMINAL_STOP_STATUSES,
    tone_colors: DEFAULT_RAIL_DIAG_TONE_COLORS,
    split_ratio_min: DEFAULT_SYNC_SPLIT_RATIO_MIN,
    split_ratio_max: DEFAULT_SYNC_SPLIT_RATIO_MAX,
    heartbeat_ttl_ms: DEFAULT_ACTIVE_WINDOW_HEARTBEAT_TTL_MS,
};

fn trimmed_non_empty<'a>(raw: &'a str) -> Option<&'a str> {
    let t = raw.trim();
    mux::mux2(logic::not(t.is_empty()), Some(t), None)
}

// -----------------------------------------------------------------------------
// Pure Exported Operators
// -----------------------------------------------------------------------------

pub fn classify_synced_target_kind(
    policy: &WorkbenchSyncPolicy<'_>,
    is_empty: bool,
    is_remote_stream: bool,
    is_display_target: bool,
) -> Result<SyncedTargetKind, &'static str> {
    eval_ws_flag_decode(
        policy.target_kind_rows,
        [is_empty, is_remote_stream, is_display_target],
        SYNC_TARGET_KIND_LABELS,
        SyncedTargetKind::Empty,
    )
}

pub fn decide_sync_window_group_role(
    policy: &WorkbenchSyncPolicy<'_>,
    is_window_non_fullscreen: bool,
    has_host_key: bool,
    group_size: usize,
    is_primary: bool,
) -> Result<SyncWindowGroupRole, &'static str> {
    eval_ws_flag_decode(
        policy.group_role_rows,
        [
            is_window_non_fullscreen,
            has_host_key,
            cmp::ge(group_size as u64, 2),
            is_primary,
        ],
        SYNC_GROUP_ROLE_LABELS,
        SyncWindowGroupRole::Standalone,
    )
}

pub fn clamp_sync_split_ratio(policy: &WorkbenchSyncPolicy<'_>, ratio: f64) -> f64 {
    let finite_ratio = mux::mux2(ratio.is_finite(), ratio, 0.5);
    let lo = policy.split_ratio_min.min(policy.split_ratio_max);
    let hi = policy.split_ratio_min.max(policy.split_ratio_max);
    finite_ratio.max(lo).min(hi)
}

pub fn resolve_synced_host_group_key(
    daemon_host_id: &str,
    device_id: &str,
    hostname: &str,
) -> String {
    trimmed_non_empty(daemon_host_id)
        .or_else(|| trimmed_non_empty(device_id))
        .map(str::to_owned)
        .or_else(|| trimmed_non_empty(hostname).map(str::to_ascii_lowercase))
        .unwrap_or_default()
}

pub fn resolve_synced_terminal_backend(raw_backend: &str) -> &'static str {
    mux::mux2(cmp::eq(raw_backend.trim(), "herdr"), "herdr", "tmux")
}

pub fn resolve_synced_tab_mode(raw_mode: &str) -> Option<&'static str> {
    mux::mux2(cmp::eq(raw_mode.trim(), "fullscreen-app"), Some("fullscreen-app"), None)
}

pub fn dedupe_sync_item_id(
    base_id: &str,
    fallback_id: &str,
    seen_ids: &[String],
    seq_num: usize,
) -> String {
    let seed = trimmed_non_empty(base_id).unwrap_or_else(|| fallback_id.trim());
    let exists = seen_ids.iter().any(|existing| existing == seed);
    mux::mux2_owned(exists, format!("{seed}-{seq_num}"), seed.to_owned())
}

pub fn compute_sync_status_fallback(has_cloud: bool) -> &'static str {
    mux::mux2(has_cloud, "diverged", "local-only")
}

pub fn resolve_window_initial_restore_policy(
    policy: &WorkbenchSyncPolicy<'_>,
    has_own_saved_tabs: bool,
    has_initial_display_layout: bool,
    has_other_live_window: bool,
    has_last_session_tabs: bool,
) -> Result<WindowInitialRestorePolicy, &'static str> {
    eval_ws_flag_decode(
        policy.window_restore_rows,
        [
            has_own_saved_tabs,
            has_initial_display_layout,
            has_other_live_window,
            has_last_session_tabs,
        ],
        WINDOW_RESTORE_LABELS,
        WindowInitialRestorePolicy::ApplyDefaultProfile,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_remote_stream_instance_key(
    is_remote_stream: bool,
    persisted_host_id: &str,
    daemon_host_id: &str,
    relay_host_id: &str,
    bridge_host: &str,
    bridge_port: u16,
    source_kind: &str,
) -> Option<String> {
    let resolved = trimmed_non_empty(persisted_host_id)
        .map(|id| format!("remote-stream:{id}:{source_kind}"))
        .or_else(|| {
            let has_target = logic::or3(
                trimmed_non_empty(daemon_host_id).is_some(),
                trimmed_non_empty(relay_host_id).is_some(),
                trimmed_non_empty(bridge_host).is_some(),
            );
            mux::mux2_owned(
                has_target,
                trimmed_non_empty(daemon_host_id)
                    .map(|id| format!("remote-stream:daemon:{id}:{source_kind}"))
                    .or_else(|| trimmed_non_empty(relay_host_id).map(|id| format!("remote-stream:relay:{id}:{source_kind}")))
                    .or_else(|| Some(format!("remote-stream:{}:{}:{source_kind}", bridge_host.trim(), bridge_port))),
                None,
            )
        });
    mux::mux2_owned(is_remote_stream, resolved, None)
}

pub fn build_host_fullscreen_identity_key(
    host_id: &str,
    daemon_host_id: &str,
    relay_host_id: &str,
    bridge_host: &str,
    bridge_port: u16,
) -> String {
    trimmed_non_empty(daemon_host_id)
        .map(|id| format!("daemon:{id}"))
        .or_else(|| trimmed_non_empty(relay_host_id).map(|id| format!("relay:{id}")))
        .or_else(|| trimmed_non_empty(host_id).map(|id| format!("id:{id}")))
        .unwrap_or_else(|| format!("endpoint:{}:{bridge_port}", bridge_host.trim()))
}

#[allow(clippy::too_many_arguments)]
pub fn tab_matches_host_identity(
    tab_persisted_id: &str,
    host_id: &str,
    tab_daemon_id: &str,
    host_daemon_id: &str,
    tab_relay_id: &str,
    host_relay_id: &str,
    tab_bridge_host: &str,
    tab_bridge_port: u16,
    host_bridge_host: &str,
    host_bridge_port: u16,
) -> bool {
    let eq_non_empty = |a: &str, b: &str| {
        let ta = a.trim();
        let tb = b.trim();
        logic::and3(logic::not(ta.is_empty()), logic::not(tb.is_empty()), ta == tb)
    };
    let endpoint_match = logic::and(
        eq_non_empty(tab_bridge_host, host_bridge_host),
        cmp::eq(tab_bridge_port as u64, host_bridge_port as u64),
    );
    logic::or(
        logic::or3(
            eq_non_empty(tab_persisted_id, host_id),
            eq_non_empty(tab_daemon_id, host_daemon_id),
            eq_non_empty(tab_relay_id, host_relay_id),
        ),
        endpoint_match,
    )
}

pub fn is_registry_entry_fresh(
    policy: &WorkbenchSyncPolicy<'_>,
    updated_at_ms: f64,
    now_ms: f64,
) -> bool {
    logic::and(
        updated_at_ms.is_finite(),
        now_ms - updated_at_ms <= policy.heartbeat_ttl_ms as f64,
    )
}

pub fn is_empty_single_pane_tab(pane_count: usize, all_tabs_empty: bool) -> bool {
    logic::and(cmp::eq(pane_count as u64, 1), all_tabs_empty)
}

pub fn resolve_new_tab_layout(
    policy: &WorkbenchSyncPolicy<'_>,
    width: f64,
) -> Result<NewTabLayoutConfig, &'static str> {
    let safe_width = mux::mux2(logic::and(width.is_finite(), width > 0.0), width, 1024.0);
    let mode_code = range_bucket_lut(policy.width_buckets, safe_width.floor() as u64)?;
    lut::map_key_or(
        NEW_TAB_LAYOUT_CONFIGS,
        &mode_code,
        NEW_TAB_LAYOUT_CONFIGS[0].1,
    )
}

pub fn resolve_batch_layout_shape(
    policy: &WorkbenchSyncPolicy<'_>,
    pane_count: usize,
    preset: &str,
    portrait: bool,
) -> Result<BatchLayoutShape, &'static str> {
    eval_ws_flag_decode(
        policy.batch_layout_rows,
        [
            cmp::le(pane_count as u64, 1),
            cmp::eq(preset, "horizontal"),
            cmp::eq(preset, "vertical"),
            cmp::eq(preset, "grid"),
            cmp::eq(pane_count as u64, 2),
            portrait,
        ],
        BATCH_LAYOUT_LABELS,
        BatchLayoutShape::Grid2d,
    )
}

pub fn compute_balanced_grid_dims(item_count: usize) -> (usize, usize) {
    let safe_n = item_count.max(1);
    let group_count = (safe_n as f64).sqrt().ceil().max(1.0) as usize;
    let per_group = ((safe_n as f64) / (group_count as f64)).ceil().max(1.0) as usize;
    (group_count, per_group)
}

pub fn resolve_cloud_layout_host_key(
    daemon_host_id: &str,
    device_id: &str,
    hostname: &str,
    group_id: &str,
) -> String {
    let base = resolve_synced_host_group_key(daemon_host_id, device_id, hostname);
    mux::mux2_owned(
        base.is_empty(),
        format!("unscoped:{group_id}"),
        format!("host:{base}"),
    )
}

pub fn should_replace_cloud_layout(
    has_existing: bool,
    existing_time_ms: f64,
    existing_version: u64,
    next_time_ms: f64,
    next_version: u64,
) -> bool {
    let newer_time = next_time_ms > existing_time_ms;
    let same_time_newer_ver = logic::and(
        next_time_ms == existing_time_ms,
        cmp::gt(next_version, existing_version),
    );
    logic::or3(logic::not(has_existing), newer_time, same_time_newer_ver)
}

pub fn key_to_dom_code(raw_key: &str) -> String {
    let trimmed = raw_key.trim();
    let is_space = raw_key == " ";
    let is_single_alpha = logic::and(
        cmp::eq(trimmed.len() as u64, 1),
        trimmed.bytes().all(|b| b.is_ascii_alphabetic()),
    );
    let is_single_digit = logic::and(
        cmp::eq(trimmed.len() as u64, 1),
        trimmed.bytes().all(|b| b.is_ascii_digit()),
    );
    mux::mux2_owned(
        is_space,
        "Space".to_owned(),
        mux::mux2_owned(
            is_single_alpha,
            format!("Key{}", trimmed.to_ascii_uppercase()),
            mux::mux2_owned(
                is_single_digit,
                format!("Digit{trimmed}"),
                trimmed.to_owned(),
            ),
        ),
    )
}

pub fn format_shortcut_draft_label(
    draft_label: &str,
    key: &str,
    ctrl_key: bool,
    alt_key: bool,
    shift_key: bool,
    meta_key: bool,
) -> String {
    let trimmed = draft_label.trim();
    let fallback = format!(
        "{}{}{}{}{}",
        mux::mux2(ctrl_key, "⌃", ""),
        mux::mux2(alt_key, "⌥", ""),
        mux::mux2(shift_key, "⇧", ""),
        mux::mux2(meta_key, "⌘", ""),
        key.to_ascii_uppercase()
    );
    mux::mux2_owned(trimmed.is_empty(), fallback, trimmed.to_owned())
}

pub fn resolve_quickbar_mic_badge(mic_pending: bool, mic_active: bool) -> Option<&'static str> {
    mux::mux2(mic_pending, Some("…"), mux::mux2(mic_active, Some("开"), None))
}

pub fn step_panel_screenshot(
    policy: &WorkbenchSyncPolicy<'_>,
    phase: ScreenshotPhase,
    op: ScreenshotOp,
) -> Option<ScreenshotPhase> {
    step_fsm(&policy.screenshot_fsm, phase as u16, op as u16)
        .ok()
        .and_then(|out| lut::lookup_value(SCREENSHOT_PHASE_LABELS, &out.to).ok().flatten())
}

pub fn resolve_rail_diag_tone_color<'a>(
    policy: &WorkbenchSyncPolicy<'a>,
    status: &str,
) -> &'a str {
    lut::map_key_or(policy.tone_colors, &status, "#fbbf24").unwrap_or("#fbbf24")
}

pub fn clip_ui_text(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let char_count = trimmed.chars().count();
    let keep = max_chars.saturating_sub(1).max(4);
    let clipped: String = trimmed.chars().take(keep).collect();
    mux::mux2_owned(
        cmp::le(char_count as u64, max_chars as u64),
        trimmed.to_owned(),
        format!("{clipped}…"),
    )
}

pub fn resolve_pane_header_action_spec(action_id: &str) -> Result<PaneHeaderActionSpec, &'static str> {
    lut::lookup_value(DEFAULT_PANE_HEADER_ACTION_SPECS, &action_id)?
        .ok_or("UNKNOWN_PANE_HEADER_ACTION")
}

pub fn resolve_pane_switcher_tier_spec(tier: &str) -> Result<PaneSwitcherTierSpec, &'static str> {
    lut::lookup_value(DEFAULT_PANE_SWITCHER_TIER_SPECS, &tier)?
        .ok_or("UNKNOWN_PANE_SWITCHER_TIER")
}

pub fn resolve_top_right_stream_config_spec(
    scope: &str,
) -> Result<TopRightStreamConfigSpec, &'static str> {
    lut::lookup_value(DEFAULT_TOP_RIGHT_STREAM_CONFIG_SPECS, &scope)?
        .ok_or("UNKNOWN_STREAM_CONFIG_SCOPE")
}

pub fn resolve_pane_switcher_policy(
    policy: &WorkbenchSyncPolicy<'_>,
    is_split_pane: bool,
    has_slot_crop: bool,
    has_bound_host: bool,
) -> Result<(bool, &'static str), &'static str> {
    let allow_group = eval_ws_flag_decode(
        policy.switcher_policy_rows,
        [is_split_pane, has_slot_crop],
        BOOL_CODE_LABELS,
        false,
    )?;
    let default_step = mux::mux2(has_bound_host, "current-stream", "choose-host");
    Ok((allow_group, default_step))
}

pub fn resolve_panel_group_membership_action(
    policy: &WorkbenchSyncPolicy<'_>,
    is_streaming: bool,
    is_app_window: bool,
    is_in_combined_group: bool,
    has_detach_handler: bool,
    has_rejoin_handler: bool,
) -> Result<PanelGroupMembershipSpec, &'static str> {
    eval_ws_flag_decode(
        policy.membership_rows,
        [
            is_streaming,
            is_app_window,
            is_in_combined_group,
            has_detach_handler,
            has_rejoin_handler,
        ],
        PANEL_GROUP_MEMBERSHIP_SPECS,
        PANEL_GROUP_MEMBERSHIP_SPECS[0].1,
    )
}

pub fn decide_stop_status_settlement(
    policy: &WorkbenchSyncPolicy<'_>,
    status: &str,
    local_stop_pending: bool,
    has_active_target: bool,
    disposed: bool,
) -> Result<(StopSettlementAction, bool), &'static str> {
    let is_terminal = policy.terminal_stop_statuses.contains(&status);
    let can_recover = logic::and(has_active_target, logic::not(disposed));
    let action = eval_ws_flag_decode(
        policy.stop_settlement_rows,
        [is_terminal, local_stop_pending, can_recover],
        STOP_SETTLEMENT_LABELS,
        StopSettlementAction::IgnoreNonTerminal,
    )?;
    Ok((action, is_terminal))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_sync_and_instance_guard_plus_table_swap() {
        let pol = &DEFAULT_WORKBENCH_SYNC_POLICY;
        assert_eq!(classify_synced_target_kind(pol, true, true, true), Ok(SyncedTargetKind::Empty));
        assert_eq!(classify_synced_target_kind(pol, false, true, true), Ok(SyncedTargetKind::RemoteDisplay));
        assert_eq!(classify_synced_target_kind(pol, false, true, false), Ok(SyncedTargetKind::RemoteWindow));
        assert_eq!(classify_synced_target_kind(pol, false, false, false), Ok(SyncedTargetKind::Terminal));
        assert_eq!(decide_sync_window_group_role(pol, true, true, 2, true), Ok(SyncWindowGroupRole::GroupPrimary));
        assert_eq!(decide_sync_window_group_role(pol, true, true, 2, false), Ok(SyncWindowGroupRole::GroupMember));
        assert_eq!(clamp_sync_split_ratio(pol, 0.99), 0.85);
        assert_eq!(resolve_synced_host_group_key("", "", "Studio.Local"), "studio.local");
        assert_eq!(resolve_synced_terminal_backend("herdr"), "herdr");
        assert_eq!(resolve_synced_terminal_backend("other"), "tmux");
        assert_eq!(dedupe_sync_item_id("a", "fb", &["a".to_owned()], 2), "a-2");

        assert_eq!(
            resolve_window_initial_restore_policy(pol, false, false, false, true),
            Ok(WindowInitialRestorePolicy::RestoreLastSession)
        );
        assert_eq!(
            resolve_window_initial_restore_policy(pol, false, false, true, true),
            Ok(WindowInitialRestorePolicy::FreshEmptyWindow)
        );
        assert_eq!(
            build_remote_stream_instance_key(true, "", "d1", "", "", 3333, "fullscreen"),
            Some("remote-stream:daemon:d1:fullscreen".to_owned())
        );
        assert_eq!(build_host_fullscreen_identity_key("h1", "", "r1", "b", 3333), "relay:r1");
        assert!(tab_matches_host_identity("", "", "d1", "d1", "", "", "", 0, "b", 3333));
        assert!(is_registry_entry_fresh(pol, 10_000.0, 20_000.0));
        assert!(!is_registry_entry_fresh(pol, 10_000.0, 50_000.0));
        assert!(is_empty_single_pane_tab(1, true));

        // Table-swap: widen split clamp range
        let wide_pol = WorkbenchSyncPolicy { split_ratio_min: 0.1, split_ratio_max: 0.9, ..*pol };
        assert_eq!(clamp_sync_split_ratio(&wide_pol, 0.99), 0.9);
    }

    #[test]
    fn new_tab_home_batch_quickbar_fsm_and_tone() {
        let pol = &DEFAULT_WORKBENCH_SYNC_POLICY;
        assert_eq!(resolve_new_tab_layout(pol, 1200.0).unwrap().mode, NewTabLayoutMode::Wide);
        assert_eq!(resolve_new_tab_layout(pol, 700.0).unwrap().mode, NewTabLayoutMode::Medium);
        assert_eq!(resolve_new_tab_layout(pol, 400.0).unwrap().mode, NewTabLayoutMode::Narrow);
        assert_eq!(resolve_batch_layout_shape(pol, 1, "grid", true), Ok(BatchLayoutShape::Single));
        assert_eq!(resolve_batch_layout_shape(pol, 2, "auto", true), Ok(BatchLayoutShape::LinearColumn));
        assert_eq!(resolve_batch_layout_shape(pol, 4, "auto", false), Ok(BatchLayoutShape::Grid2d));
        assert_eq!(compute_balanced_grid_dims(5), (3, 2));
        assert!(should_replace_cloud_layout(true, 100.0, 1, 100.0, 2));
        assert!(!should_replace_cloud_layout(true, 200.0, 1, 100.0, 9));

        assert_eq!(key_to_dom_code(" "), "Space");
        assert_eq!(key_to_dom_code("a"), "KeyA");
        assert_eq!(key_to_dom_code("7"), "Digit7");
        assert_eq!(format_shortcut_draft_label("", "k", true, false, false, true), "⌃⌘K");
        assert_eq!(resolve_quickbar_mic_badge(true, false), Some("…"));
        assert_eq!(resolve_quickbar_mic_badge(false, true), Some("开"));
        assert_eq!(resolve_quickbar_mic_badge(false, false), None);

        assert_eq!(step_panel_screenshot(pol, ScreenshotPhase::Idle, ScreenshotOp::Edit), Some(ScreenshotPhase::Edit));
        assert_eq!(step_panel_screenshot(pol, ScreenshotPhase::Edit, ScreenshotOp::Confirm), Some(ScreenshotPhase::Capture));
        assert_eq!(step_panel_screenshot(pol, ScreenshotPhase::Capture, ScreenshotOp::Copied), Some(ScreenshotPhase::Idle));
        assert_eq!(step_panel_screenshot(pol, ScreenshotPhase::Idle, ScreenshotOp::Confirm), None);

        assert_eq!(resolve_rail_diag_tone_color(pol, "pass"), "#86efac");
        assert_eq!(resolve_rail_diag_tone_color(pol, "fail"), "#fca5a5");
        assert_eq!(resolve_rail_diag_tone_color(pol, "warn"), "#fbbf24");
        assert_eq!(clip_ui_text("hello", 10), "hello");
        assert_eq!(clip_ui_text("abcdefghij", 6), "abcde…");
    }

    #[test]
    fn pane_header_switcher_membership_and_stop_settlement_plus_table_swap() {
        let pol = &DEFAULT_WORKBENCH_SYNC_POLICY;
        assert_eq!(resolve_pane_header_action_spec("detach").unwrap().label, "独立串流");
        assert_eq!(resolve_pane_switcher_tier_spec("host-sources").unwrap().back_tier, Some("current-stream"));
        assert!(resolve_top_right_stream_config_spec("combined-group").unwrap().show_edit_current_group);
        assert_eq!(resolve_pane_switcher_policy(pol, false, false, true), Ok((true, "current-stream")));
        assert_eq!(resolve_pane_switcher_policy(pol, false, false, false), Ok((true, "choose-host")));
        assert_eq!(resolve_pane_switcher_policy(pol, true, false, true), Ok((false, "current-stream")));
        assert_eq!(
            resolve_panel_group_membership_action(pol, true, true, true, true, false).unwrap().mode,
            PanelGroupMembershipMode::Detach
        );
        assert_eq!(
            resolve_panel_group_membership_action(pol, true, true, false, false, true).unwrap().mode,
            PanelGroupMembershipMode::Rejoin
        );
        for terminal_status in ["stopping", "cleanup-pending", "released", "absent", "stopped"] {
            assert_eq!(
                decide_stop_status_settlement(pol, terminal_status, false, true, false),
                Ok((StopSettlementAction::RecoverUnexpectedRemoteStop, true))
            );
        }
        assert_eq!(
            decide_stop_status_settlement(pol, "streaming", false, true, false),
            Ok((StopSettlementAction::IgnoreNonTerminal, false))
        );

        // Table-swap: override stop settlement to always ResetIdleAfterStop on terminal status
        const RESET_ONLY: &[FlagRow<u16, 3>] = &[
            FlagRow { when: [NOT, ANY, ANY], out: StopSettlementAction::IgnoreNonTerminal as u16 },
            FlagRow { when: [IS, ANY, ANY], out: StopSettlementAction::ResetIdleAfterStop as u16 },
        ];
        let alt_pol = WorkbenchSyncPolicy { stop_settlement_rows: RESET_ONLY, ..*pol };
        assert_eq!(
            decide_stop_status_settlement(&alt_pol, "stopped", false, true, false),
            Ok((StopSettlementAction::ResetIdleAfterStop, true))
        );
    }
}
