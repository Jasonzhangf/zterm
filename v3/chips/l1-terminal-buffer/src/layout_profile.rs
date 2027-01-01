// @chip:circuit-pure
//! Pure terminal layout profile, session-group axis, quickbar virtual-mic label,
//! tmux picker policy, and live-TUI runtime policy chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, lut, mux,
};
use zterm_v3_l0::decide_flag_priority;

pub const LAYOUT_PROFILE_CHIP_ID: &str = "l1.terminal_buffer.layout_profile";

// -----------------------------------------------------------------------------
// 1. Terminal Layout Profile & Session-Group Axis
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionGroupLayoutMode {
    Auto,
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionGroupLayoutAxis {
    Horizontal,
    Vertical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminalLayoutProfileKind {
    SinglePane,
    PhonePortraitVerticalGroup,
    TabletPortraitHorizontalGroup,
    SplitDefault,
    SplitLandscape,
}

// @table:protocols id=zterm_v3_l1_terminal_buffer.session_group_mode_parse direction=ui
pub const SESSION_GROUP_MODE_PARSE: &[(&str, SessionGroupLayoutMode)] = &[
    ("horizontal", SessionGroupLayoutMode::Horizontal),
    ("vertical", SessionGroupLayoutMode::Vertical),
    ("auto", SessionGroupLayoutMode::Auto),
];

// @table:protocols id=zterm_v3_l1_terminal_buffer.session_group_mode_labels direction=ui
pub const SESSION_GROUP_MODE_LABELS: &[(SessionGroupLayoutMode, &str)] = &[
    (SessionGroupLayoutMode::Horizontal, "左右布局"),
    (SessionGroupLayoutMode::Vertical, "上下布局"),
    (SessionGroupLayoutMode::Auto, "自动"),
];

// Facts: [is_landscape, is_narrow_portrait, mode_is_vertical]
// @table:decisions id=zterm_v3_l1_terminal_buffer.session_group_axis_rules hit=ordered
pub const SESSION_GROUP_AXIS_RULES: &[FlagRow<SessionGroupLayoutAxis, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: SessionGroupLayoutAxis::Horizontal },
    FlagRow { when: [NOT, IS, ANY], out: SessionGroupLayoutAxis::Vertical },
    FlagRow { when: [NOT, NOT, IS], out: SessionGroupLayoutAxis::Vertical },
    FlagRow { when: [NOT, NOT, NOT], out: SessionGroupLayoutAxis::Horizontal },
];

// Facts: [split_visible, landscape, session_group_visible, axis_is_horizontal]
// @table:decisions id=zterm_v3_l1_terminal_buffer.layout_profile_kind_rules hit=ordered
pub const LAYOUT_PROFILE_KIND_RULES: &[FlagRow<TerminalLayoutProfileKind, 4>] = &[
    FlagRow { when: [IS, IS, ANY, ANY], out: TerminalLayoutProfileKind::SplitLandscape },
    FlagRow { when: [IS, NOT, ANY, ANY], out: TerminalLayoutProfileKind::SplitDefault },
    FlagRow { when: [NOT, NOT, IS, IS], out: TerminalLayoutProfileKind::TabletPortraitHorizontalGroup },
    FlagRow { when: [NOT, NOT, IS, NOT], out: TerminalLayoutProfileKind::PhonePortraitVerticalGroup },
    FlagRow { when: [NOT, ANY, ANY, ANY], out: TerminalLayoutProfileKind::SinglePane },
];

// Facts: [virtual_mic_active, virtual_mic_pending]
// @table:decisions id=zterm_v3_l1_terminal_buffer.virtual_mic_label_rules hit=ordered
pub const VIRTUAL_MIC_LABEL_RULES: &[FlagRow<&'static str, 2>] = &[
    FlagRow { when: [IS, ANY], out: "麦·开" },
    FlagRow { when: [NOT, IS], out: "麦…" },
    FlagRow { when: [NOT, NOT], out: "麦·关" },
];

// -----------------------------------------------------------------------------
// 2. Tmux Session Picker Policy
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmuxPickerRefreshAction {
    RejectMissingHostRelayHint,
    RejectMissingHostDirectHint,
    RejectMissingAuthToken,
    ExecuteRemoteDiscovery,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmuxPickerCreateAction {
    RejectMissingTarget,
    RejectEmptySessionName,
    CreateAndOpenHerdr,
    CreateAndRefreshTmux,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmuxPickerRenameAction {
    IgnoreEmptyOrNoTarget,
    DismissUnchangedOpenTab,
    CommitOpenTabRename,
    IgnoreUnchangedRemoteSession,
    ExecuteRemoteSessionRename,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmuxPickerRowClickMode {
    IgnoreMissingRemote,
    SwitchAndCloseOpenTab,
    ToggleRemoteSelection,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TmuxPickerRowPrimaryAction {
    NoneMissingRemote,
    EnterOpenTab,
    OpenRemoteSession,
}

// Facts: [has_bridge_host_or_relay, relay_enabled, has_auth_or_relay]
// @table:decisions id=zterm_v3_l1_terminal_buffer.tmux_picker_refresh_rules hit=ordered
pub const TMUX_PICKER_REFRESH_RULES: &[FlagRow<(TmuxPickerRefreshAction, Option<&'static str>), 3>] = &[
    FlagRow {
        when: [NOT, IS, ANY],
        out: (
            TmuxPickerRefreshAction::RejectMissingHostRelayHint,
            Some("先输入 Tailscale IP / bridge host，或选择带 relay-rtc 的在线 daemon。"),
        ),
    },
    FlagRow {
        when: [NOT, NOT, ANY],
        out: (
            TmuxPickerRefreshAction::RejectMissingHostDirectHint,
            Some("先输入 Tailscale IP / bridge host，再点击 Connect。"),
        ),
    },
    FlagRow {
        when: [IS, ANY, NOT],
        out: (
            TmuxPickerRefreshAction::RejectMissingAuthToken,
            Some("先填写 bridge auth token，再点击 Connect。"),
        ),
    },
    FlagRow {
        when: [IS, ANY, IS],
        out: (TmuxPickerRefreshAction::ExecuteRemoteDiscovery, None),
    },
];

// Facts: [has_target_route, has_session_name, is_herdr_backend]
// @table:decisions id=zterm_v3_l1_terminal_buffer.tmux_picker_create_rules hit=ordered
pub const TMUX_PICKER_CREATE_RULES: &[FlagRow<(TmuxPickerCreateAction, Option<&'static str>), 3>] = &[
    FlagRow {
        when: [NOT, ANY, ANY],
        out: (
            TmuxPickerCreateAction::RejectMissingTarget,
            Some("先输入 Tailscale IP 或选择服务器"),
        ),
    },
    FlagRow {
        when: [IS, NOT, ANY],
        out: (
            TmuxPickerCreateAction::RejectEmptySessionName,
            Some("请输入新的 session 名称"),
        ),
    },
    FlagRow {
        when: [IS, IS, IS],
        out: (TmuxPickerCreateAction::CreateAndOpenHerdr, None),
    },
    FlagRow {
        when: [IS, IS, NOT],
        out: (TmuxPickerCreateAction::CreateAndRefreshTmux, None),
    },
];

// Facts: [has_valid_rename_input, is_open_tab_kind, name_changed]
// @table:decisions id=zterm_v3_l1_terminal_buffer.tmux_picker_rename_rules hit=ordered
pub const TMUX_PICKER_RENAME_RULES: &[FlagRow<TmuxPickerRenameAction, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: TmuxPickerRenameAction::IgnoreEmptyOrNoTarget },
    FlagRow { when: [IS, IS, NOT], out: TmuxPickerRenameAction::DismissUnchangedOpenTab },
    FlagRow { when: [IS, IS, IS], out: TmuxPickerRenameAction::CommitOpenTabRename },
    FlagRow { when: [IS, NOT, NOT], out: TmuxPickerRenameAction::IgnoreUnchangedRemoteSession },
    FlagRow { when: [IS, NOT, IS], out: TmuxPickerRenameAction::ExecuteRemoteSessionRename },
];

// Facts: [remote_present, has_open_tab]
// @table:decisions id=zterm_v3_l1_terminal_buffer.tmux_picker_row_view_rules hit=ordered
pub const TMUX_PICKER_ROW_VIEW_RULES: &[FlagRow<(TmuxPickerRowClickMode, TmuxPickerRowPrimaryAction, bool), 2>] = &[
    FlagRow {
        when: [NOT, IS],
        out: (TmuxPickerRowClickMode::IgnoreMissingRemote, TmuxPickerRowPrimaryAction::NoneMissingRemote, false),
    },
    FlagRow {
        when: [NOT, NOT],
        out: (TmuxPickerRowClickMode::IgnoreMissingRemote, TmuxPickerRowPrimaryAction::NoneMissingRemote, false),
    },
    FlagRow {
        when: [IS, IS],
        out: (TmuxPickerRowClickMode::SwitchAndCloseOpenTab, TmuxPickerRowPrimaryAction::EnterOpenTab, false),
    },
    FlagRow {
        when: [IS, NOT],
        out: (TmuxPickerRowClickMode::ToggleRemoteSelection, TmuxPickerRowPrimaryAction::OpenRemoteSession, true),
    },
];

// -----------------------------------------------------------------------------
// 3. Live TUI Runtime Policy
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveTuiToolRoute {
    OpenFileTransfer,
    TriggerImagePicker,
    ResumeTransport,
    RequestRemoteScreenshot,
    OpenScheduleSheet,
    SendAnsiSequence,
    OpenShortcutEditor,
    OpenQuickActionEditor,
    Noop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveTuiHostSourceKind {
    Relay,
    Bridge,
    Saved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveTuiProfileSaveAction {
    RejectRexBackend,
    RejectUnsavedHost,
    AdmitSaveTab,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LiveTuiProfileRestoreAction {
    RejectUnsupportedTargetType,
    RejectMissingHost,
    RejectMissingRexIdentity,
    AdmitRestoreTab,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppDeepLinkRouteAction {
    IgnoreEmpty,
    SwitchExistingSession,
    OpenHostTmuxSession,
    WarnMissingChannelSession,
    WarnMissingTargetSession,
}

// @table:protocols id=zterm_v3_l1_terminal_buffer.live_tui_tool_routes direction=ui
pub const LIVE_TUI_TOOL_ACTION_ROUTE_ROWS: &[(&str, (LiveTuiToolRoute, Option<&'static str>))] = &[
    ("file-transfer", (LiveTuiToolRoute::OpenFileTransfer, None)),
    ("image-paste", (LiveTuiToolRoute::TriggerImagePicker, None)),
    ("buffer-sync", (LiveTuiToolRoute::ResumeTransport, None)),
    ("remote-screenshot", (LiveTuiToolRoute::RequestRemoteScreenshot, None)),
    ("schedule", (LiveTuiToolRoute::OpenScheduleSheet, None)),
    ("scroll-up", (LiveTuiToolRoute::SendAnsiSequence, Some("\x1b[5~"))),
    ("scroll-down", (LiveTuiToolRoute::SendAnsiSequence, Some("\x1b[6~"))),
    ("shortcut-editor", (LiveTuiToolRoute::OpenShortcutEditor, None)),
    ("quick-action-editor", (LiveTuiToolRoute::OpenQuickActionEditor, None)),
];

// Facts: [has_relay_binding, has_bridge_server_tag]
// @table:decisions id=zterm_v3_l1_terminal_buffer.live_tui_host_source_rules hit=ordered
pub const LIVE_TUI_HOST_SOURCE_RULES: &[FlagRow<LiveTuiHostSourceKind, 2>] = &[
    FlagRow { when: [IS, ANY], out: LiveTuiHostSourceKind::Relay },
    FlagRow { when: [NOT, IS], out: LiveTuiHostSourceKind::Bridge },
    FlagRow { when: [NOT, NOT], out: LiveTuiHostSourceKind::Saved },
];

// Facts: [is_rex_backend, host_found]
// @table:decisions id=zterm_v3_l1_terminal_buffer.live_tui_profile_save_rules hit=ordered
pub const LIVE_TUI_PROFILE_SAVE_RULES: &[FlagRow<LiveTuiProfileSaveAction, 2>] = &[
    FlagRow { when: [IS, ANY], out: LiveTuiProfileSaveAction::RejectRexBackend },
    FlagRow { when: [NOT, NOT], out: LiveTuiProfileSaveAction::RejectUnsavedHost },
    FlagRow { when: [NOT, IS], out: LiveTuiProfileSaveAction::AdmitSaveTab },
];

// Facts: [is_remote_tui_target, host_found, missing_rex_explicit_backend]
// @table:decisions id=zterm_v3_l1_terminal_buffer.live_tui_profile_restore_rules hit=ordered
pub const LIVE_TUI_PROFILE_RESTORE_RULES: &[FlagRow<LiveTuiProfileRestoreAction, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: LiveTuiProfileRestoreAction::RejectUnsupportedTargetType },
    FlagRow { when: [IS, NOT, ANY], out: LiveTuiProfileRestoreAction::RejectMissingHost },
    FlagRow { when: [IS, IS, IS], out: LiveTuiProfileRestoreAction::RejectMissingRexIdentity },
    FlagRow { when: [IS, IS, NOT], out: LiveTuiProfileRestoreAction::AdmitRestoreTab },
];

// Facts: [has_target_and_session, has_matching_session, has_matching_host, has_channel_id]
// @table:decisions id=zterm_v3_l1_terminal_buffer.app_deep_link_route_rules hit=ordered
pub const APP_DEEP_LINK_ROUTE_RULES: &[FlagRow<(AppDeepLinkRouteAction, &'static str), 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: (AppDeepLinkRouteAction::IgnoreEmpty, "") },
    FlagRow { when: [IS, IS, ANY, ANY], out: (AppDeepLinkRouteAction::SwitchExistingSession, "") },
    FlagRow { when: [IS, NOT, IS, ANY], out: (AppDeepLinkRouteAction::OpenHostTmuxSession, "") },
    FlagRow { when: [IS, NOT, NOT, IS], out: (AppDeepLinkRouteAction::WarnMissingChannelSession, "会话不可用") },
    FlagRow { when: [IS, NOT, NOT, NOT], out: (AppDeepLinkRouteAction::WarnMissingTargetSession, "会话不可用") },
];

// -----------------------------------------------------------------------------
// Policy Bundles & Typed Port Structs (all <= 128B)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct TmuxPickerPolicy<'a> {
    pub refresh_rules: &'a [FlagRow<(TmuxPickerRefreshAction, Option<&'static str>), 3>],
    pub create_rules: &'a [FlagRow<(TmuxPickerCreateAction, Option<&'static str>), 3>],
    pub rename_rules: &'a [FlagRow<TmuxPickerRenameAction, 3>],
    pub row_view_rules: &'a [FlagRow<(TmuxPickerRowClickMode, TmuxPickerRowPrimaryAction, bool), 2>],
}

pub const DEFAULT_TMUX_PICKER_POLICY: TmuxPickerPolicy<'static> = TmuxPickerPolicy {
    refresh_rules: TMUX_PICKER_REFRESH_RULES,
    create_rules: TMUX_PICKER_CREATE_RULES,
    rename_rules: TMUX_PICKER_RENAME_RULES,
    row_view_rules: TMUX_PICKER_ROW_VIEW_RULES,
};

#[derive(Debug, Clone, Copy)]
pub struct LiveTuiRuntimePolicy<'a> {
    pub tool_routes: &'a [(&'static str, (LiveTuiToolRoute, Option<&'static str>))],
    pub host_source_rules: &'a [FlagRow<LiveTuiHostSourceKind, 2>],
    pub profile_save_rules: &'a [FlagRow<LiveTuiProfileSaveAction, 2>],
    pub profile_restore_rules: &'a [FlagRow<LiveTuiProfileRestoreAction, 3>],
    pub deep_link_rules: &'a [FlagRow<(AppDeepLinkRouteAction, &'static str), 4>],
}

pub const DEFAULT_LIVE_TUI_RUNTIME_POLICY: LiveTuiRuntimePolicy<'static> = LiveTuiRuntimePolicy {
    tool_routes: LIVE_TUI_TOOL_ACTION_ROUTE_ROWS,
    host_source_rules: LIVE_TUI_HOST_SOURCE_RULES,
    profile_save_rules: LIVE_TUI_PROFILE_SAVE_RULES,
    profile_restore_rules: LIVE_TUI_PROFILE_RESTORE_RULES,
    deep_link_rules: APP_DEEP_LINK_ROUTE_RULES,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TmuxPickerOp {
    #[default]
    Refresh,
    Create,
    Rename,
    RowView,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TmuxPickerRequest<'a> {
    pub op: TmuxPickerOp,
    pub bridge_host: &'a str,
    pub auth_token: Option<&'a str>,
    pub raw_name: &'a str,
    pub previous_name: &'a str,
    pub relay_enabled: bool,
    pub can_use_relay_transport: bool,
    pub is_herdr_backend: bool,
    pub has_target: bool,
    pub is_open_tab_kind: bool,
    pub remote_present: bool,
    pub has_open_tab: bool,
    pub is_active_tab: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TmuxPickerResponse {
    Refresh {
        action: TmuxPickerRefreshAction,
        error_message: Option<&'static str>,
        allowed: bool,
    },
    Create {
        action: TmuxPickerCreateAction,
        session_name: String,
        error_message: Option<&'static str>,
    },
    Rename {
        action: TmuxPickerRenameAction,
        normalized_name: String,
    },
    RowView {
        missing_remote: bool,
        open_status: &'static str,
        show_checkbox: bool,
        click_mode: TmuxPickerRowClickMode,
        primary_action: TmuxPickerRowPrimaryAction,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum LiveTuiOp {
    #[default]
    ToolActionRoute,
    HostSourceProjection,
    ProfileSaveTab,
    ProfileRestoreTab,
    DeepLinkSessionRoute,
}

/// Compact unified dispatch port (`<= 128B`) for `eval_live_tui_runtime_policy`.
/// Field meaning per `op`:
/// - `ToolActionRoute`: `primary = tool_id`
/// - `HostSourceProjection`: `opt_a = relay_host_id`, `opt_b = relay_device_id`, `flag_a = has_bridge_server_tag`
/// - `ProfileSaveTab`: `opt_a = terminal_backend`, `flag_a = host_found`
/// - `ProfileRestoreTab`: `opt_a = target_type`, `opt_b = target_backend`, `tertiary = host_terminal_backend`, `flag_a = host_found`
/// - `DeepLinkSessionRoute`: `primary = target_key`, `secondary = channel_id`, `tertiary = session_name`, `opt_a = matching_session_id`, `flag_a = matching_host_found`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LiveTuiRuntimeRequest<'a> {
    pub op: LiveTuiOp,
    pub primary: &'a str,
    pub secondary: &'a str,
    pub tertiary: &'a str,
    pub opt_a: Option<&'a str>,
    pub opt_b: Option<&'a str>,
    pub flag_a: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LiveTuiRuntimeResponse {
    ToolActionRoute {
        route: LiveTuiToolRoute,
        ansi_sequence: Option<&'static str>,
    },
    HostSourceProjection { source: LiveTuiHostSourceKind },
    ProfileSaveTab { action: LiveTuiProfileSaveAction },
    ProfileRestoreTab { action: LiveTuiProfileRestoreAction },
    DeepLinkSessionRoute {
        action: AppDeepLinkRouteAction,
        target_key: String,
        session_name: String,
        matching_session_id: Option<String>,
        warning_title: &'static str,
        warning_message: Option<String>,
    },
}

const _: () = assert!(core::mem::size_of::<TmuxPickerRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<TmuxPickerResponse>() <= 128);
const _: () = assert!(core::mem::size_of::<LiveTuiRuntimeRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<LiveTuiRuntimeResponse>() <= 128);

// -----------------------------------------------------------------------------
// Pure Chip Functions
// -----------------------------------------------------------------------------

pub fn normalize_session_group_layout_mode(raw: &str) -> SessionGroupLayoutMode {
    lut::lookup_value(SESSION_GROUP_MODE_PARSE, &raw)
        .ok()
        .flatten()
        .unwrap_or(SessionGroupLayoutMode::Auto)
}

pub fn resolve_session_group_layout_label(mode: SessionGroupLayoutMode) -> &'static str {
    lut::lookup_value(SESSION_GROUP_MODE_LABELS, &mode)
        .ok()
        .flatten()
        .unwrap_or("自动")
}

pub fn resolve_session_group_layout_axis(
    viewport_width: i32,
    viewport_height: i32,
    landscape: Option<bool>,
    mode: SessionGroupLayoutMode,
) -> Result<SessionGroupLayoutAxis, &'static str> {
    let safe_w = i64::from(viewport_width.max(0));
    let safe_h = i64::from(viewport_height.max(1));
    let is_landscape = landscape.unwrap_or(safe_w >= safe_h);
    // Exact integer equivalent of `safe_w / safe_h <= 0.4`.
    let is_narrow_portrait = safe_w.saturating_mul(5) <= safe_h.saturating_mul(2);
    let mode_is_vertical = cmp::eq(mode, SessionGroupLayoutMode::Vertical);
    decide_flag_priority(
        &FlagRowPolicy {
            rules: SESSION_GROUP_AXIS_RULES,
        },
        [is_landscape, is_narrow_portrait, mode_is_vertical],
    )
}

pub fn resolve_terminal_layout_profile_kind(
    split_visible: bool,
    landscape: bool,
    session_group_visible: bool,
    session_group_axis: SessionGroupLayoutAxis,
) -> Result<TerminalLayoutProfileKind, &'static str> {
    let axis_is_horizontal = cmp::eq(session_group_axis, SessionGroupLayoutAxis::Horizontal);
    decide_flag_priority(
        &FlagRowPolicy {
            rules: LAYOUT_PROFILE_KIND_RULES,
        },
        [split_visible, landscape, session_group_visible, axis_is_horizontal],
    )
}

pub fn resolve_virtual_mic_tool_label(
    virtual_mic_active: bool,
    virtual_mic_pending: bool,
) -> Result<&'static str, &'static str> {
    decide_flag_priority(
        &FlagRowPolicy {
            rules: VIRTUAL_MIC_LABEL_RULES,
        },
        [virtual_mic_active, virtual_mic_pending],
    )
}

pub fn eval_tmux_picker_refresh(
    policy: &TmuxPickerPolicy<'_>,
    bridge_host: &str,
    auth_token: Option<&str>,
    relay_enabled: bool,
    can_use_relay_transport: bool,
) -> Result<TmuxPickerResponse, &'static str> {
    let has_bridge_host_or_relay = logic::or(
        logic::not(bridge_host.trim().is_empty()),
        can_use_relay_transport,
    );
    let has_auth_or_relay = logic::or(
        auth_token
            .map(|t| logic::not(t.trim().is_empty()))
            .unwrap_or(false),
        can_use_relay_transport,
    );
    let (action, error_message) = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.refresh_rules,
        },
        [has_bridge_host_or_relay, relay_enabled, has_auth_or_relay],
    )?;
    Ok(TmuxPickerResponse::Refresh {
        action,
        error_message,
        allowed: cmp::eq(action, TmuxPickerRefreshAction::ExecuteRemoteDiscovery),
    })
}

pub fn eval_tmux_picker_create(
    policy: &TmuxPickerPolicy<'_>,
    bridge_host: &str,
    can_use_relay_transport: bool,
    raw_session_name: &str,
    is_herdr_backend: bool,
) -> Result<TmuxPickerResponse, &'static str> {
    let session_name = raw_session_name.trim().to_owned();
    let has_target_route = logic::or(
        logic::not(bridge_host.trim().is_empty()),
        can_use_relay_transport,
    );
    let has_session_name = logic::not(session_name.is_empty());
    let (action, error_message) = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.create_rules,
        },
        [has_target_route, has_session_name, is_herdr_backend],
    )?;
    Ok(TmuxPickerResponse::Create {
        action,
        session_name,
        error_message,
    })
}

pub fn eval_tmux_picker_rename(
    policy: &TmuxPickerPolicy<'_>,
    has_target: bool,
    is_open_tab_kind: bool,
    previous_name: &str,
    raw_next_name: &str,
) -> Result<TmuxPickerResponse, &'static str> {
    let normalized_name = raw_next_name.trim().to_owned();
    let has_valid_input = logic::and(has_target, logic::not(normalized_name.is_empty()));
    let name_changed = cmp::ne(normalized_name.as_str(), previous_name);
    let action = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.rename_rules,
        },
        [has_valid_input, is_open_tab_kind, name_changed],
    )?;
    Ok(TmuxPickerResponse::Rename {
        action,
        normalized_name,
    })
}

pub fn eval_tmux_picker_row_view(
    policy: &TmuxPickerPolicy<'_>,
    remote_present: bool,
    has_open_tab: bool,
    is_active_tab: bool,
) -> Result<TmuxPickerResponse, &'static str> {
    let (click_mode, primary_action, show_checkbox) = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.row_view_rules,
        },
        [remote_present, has_open_tab],
    )?;
    let open_status = mux::mux2(
        has_open_tab,
        mux::mux2(
            remote_present,
            mux::mux2(is_active_tab, "Open tab · Active", "Open tab"),
            "Open tab · not reported by daemon",
        ),
        "Daemon session",
    );
    Ok(TmuxPickerResponse::RowView {
        missing_remote: logic::not(remote_present),
        open_status,
        show_checkbox,
        click_mode,
        primary_action,
    })
}

pub fn eval_tmux_picker_policy(
    policy: &TmuxPickerPolicy<'_>,
    req: TmuxPickerRequest<'_>,
) -> Result<TmuxPickerResponse, &'static str> {
    mux::mux2_lazy(
        cmp::eq(req.op, TmuxPickerOp::Refresh),
        req,
        |r| {
            eval_tmux_picker_refresh(
                policy,
                r.bridge_host,
                r.auth_token,
                r.relay_enabled,
                r.can_use_relay_transport,
            )
        },
        |r| {
            mux::mux2_lazy(
                cmp::eq(r.op, TmuxPickerOp::Create),
                r,
                |c| {
                    eval_tmux_picker_create(
                        policy,
                        c.bridge_host,
                        c.can_use_relay_transport,
                        c.raw_name,
                        c.is_herdr_backend,
                    )
                },
                |c| {
                    mux::mux2_lazy(
                        cmp::eq(c.op, TmuxPickerOp::Rename),
                        c,
                        |rn| {
                            eval_tmux_picker_rename(
                                policy,
                                rn.has_target,
                                rn.is_open_tab_kind,
                                rn.previous_name,
                                rn.raw_name,
                            )
                        },
                        |rv| {
                            eval_tmux_picker_row_view(
                                policy,
                                rv.remote_present,
                                rv.has_open_tab,
                                rv.is_active_tab,
                            )
                        },
                    )
                },
            )
        },
    )
}

pub fn eval_live_tui_tool_action(
    policy: &LiveTuiRuntimePolicy<'_>,
    tool_id: &str,
) -> LiveTuiRuntimeResponse {
    let trimmed = tool_id.trim();
    let (route, ansi_sequence) = lut::lookup_value(policy.tool_routes, &trimmed)
        .ok()
        .flatten()
        .unwrap_or((LiveTuiToolRoute::Noop, None));
    LiveTuiRuntimeResponse::ToolActionRoute {
        route,
        ansi_sequence,
    }
}

pub fn eval_live_tui_host_source(
    policy: &LiveTuiRuntimePolicy<'_>,
    relay_host_id: Option<&str>,
    relay_device_id: Option<&str>,
    has_bridge_server_tag: bool,
) -> Result<LiveTuiRuntimeResponse, &'static str> {
    let has_relay_host = relay_host_id
        .map(|s| logic::not(s.trim().is_empty()))
        .unwrap_or(false);
    let has_relay_device = relay_device_id
        .map(|s| logic::not(s.trim().is_empty()))
        .unwrap_or(false);
    let has_relay_binding = logic::or(has_relay_host, has_relay_device);
    let source = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.host_source_rules,
        },
        [has_relay_binding, has_bridge_server_tag],
    )?;
    Ok(LiveTuiRuntimeResponse::HostSourceProjection { source })
}

pub fn eval_live_tui_profile_save(
    policy: &LiveTuiRuntimePolicy<'_>,
    terminal_backend: Option<&str>,
    host_found: bool,
) -> Result<LiveTuiRuntimeResponse, &'static str> {
    let is_rex = cmp::eq(terminal_backend, Some("rex"));
    let action = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.profile_save_rules,
        },
        [is_rex, host_found],
    )?;
    Ok(LiveTuiRuntimeResponse::ProfileSaveTab { action })
}

pub fn eval_live_tui_profile_restore(
    policy: &LiveTuiRuntimePolicy<'_>,
    target_type: Option<&str>,
    host_found: bool,
    target_backend: Option<&str>,
    host_terminal_backend: Option<&str>,
) -> Result<LiveTuiRuntimeResponse, &'static str> {
    let is_remote_tui = cmp::eq(target_type, Some("remote-tui"));
    let missing_rex_identity = logic::and(
        target_backend.is_none(),
        cmp::eq(host_terminal_backend, Some("rex")),
    );
    let action = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.profile_restore_rules,
        },
        [is_remote_tui, host_found, missing_rex_identity],
    )?;
    Ok(LiveTuiRuntimeResponse::ProfileRestoreTab { action })
}

pub fn eval_app_deep_link_route(
    policy: &LiveTuiRuntimePolicy<'_>,
    target_key: &str,
    channel_id: &str,
    session_name: &str,
    matching_session_id: Option<&str>,
    matching_host_found: bool,
) -> Result<LiveTuiRuntimeResponse, &'static str> {
    let tk = target_key.trim().to_owned();
    let ch = channel_id.trim();
    let sn = session_name.trim().to_owned();
    let has_target_and_session = logic::and(logic::not(tk.is_empty()), logic::not(sn.is_empty()));
    let has_matching_session = matching_session_id.is_some();
    let has_channel_id = logic::not(ch.is_empty());

    let (action, warning_title) = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.deep_link_rules,
        },
        [
            has_target_and_session,
            has_matching_session,
            matching_host_found,
            has_channel_id,
        ],
    )?;
    let warning_message = mux::mux2_owned(
        cmp::eq(action, AppDeepLinkRouteAction::WarnMissingChannelSession),
        Some(format!("未找到目标 {tk} 的会话 {sn}。")),
        mux::mux2_owned(
            cmp::eq(action, AppDeepLinkRouteAction::WarnMissingTargetSession),
            Some(format!("未找到目标 {tk} 的会话。")),
            None,
        ),
    );
    Ok(LiveTuiRuntimeResponse::DeepLinkSessionRoute {
        action,
        target_key: tk,
        session_name: sn,
        matching_session_id: matching_session_id.map(str::to_owned),
        warning_title,
        warning_message,
    })
}

pub fn eval_live_tui_runtime_policy(
    policy: &LiveTuiRuntimePolicy<'_>,
    req: LiveTuiRuntimeRequest<'_>,
) -> Result<LiveTuiRuntimeResponse, &'static str> {
    mux::mux2_lazy(
        cmp::eq(req.op, LiveTuiOp::ToolActionRoute),
        req,
        |r| Ok(eval_live_tui_tool_action(policy, r.primary)),
        |r| {
            mux::mux2_lazy(
                cmp::eq(r.op, LiveTuiOp::HostSourceProjection),
                r,
                |h| eval_live_tui_host_source(policy, h.opt_a, h.opt_b, h.flag_a),
                |h| {
                    mux::mux2_lazy(
                        cmp::eq(h.op, LiveTuiOp::ProfileSaveTab),
                        h,
                        |s| eval_live_tui_profile_save(policy, s.opt_a, s.flag_a),
                        |s| {
                            let host_backend =
                                logic::not(s.tertiary.is_empty()).then_some(s.tertiary);
                            mux::mux2_lazy(
                                cmp::eq(s.op, LiveTuiOp::ProfileRestoreTab),
                                s,
                                |p| {
                                    eval_live_tui_profile_restore(
                                        policy,
                                        p.opt_a,
                                        p.flag_a,
                                        p.opt_b,
                                        host_backend,
                                    )
                                },
                                |d| {
                                    eval_app_deep_link_route(
                                        policy,
                                        d.primary,
                                        d.secondary,
                                        d.tertiary,
                                        d.opt_a,
                                        d.flag_a,
                                    )
                                },
                            )
                        },
                    )
                },
            )
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_mode_axis_profile_and_labels_match_ts() {
        assert_eq!(normalize_session_group_layout_mode("horizontal"), SessionGroupLayoutMode::Horizontal);
        assert_eq!(normalize_session_group_layout_mode("vertical"), SessionGroupLayoutMode::Vertical);
        assert_eq!(normalize_session_group_layout_mode("bogus"), SessionGroupLayoutMode::Auto);

        assert_eq!(resolve_session_group_layout_label(SessionGroupLayoutMode::Horizontal), "左右布局");
        assert_eq!(resolve_session_group_layout_label(SessionGroupLayoutMode::Vertical), "上下布局");
        assert_eq!(resolve_session_group_layout_label(SessionGroupLayoutMode::Auto), "自动");

        assert_eq!(
            resolve_session_group_layout_axis(800, 600, None, SessionGroupLayoutMode::Vertical).unwrap(),
            SessionGroupLayoutAxis::Horizontal
        );
        assert_eq!(
            resolve_session_group_layout_axis(400, 1000, None, SessionGroupLayoutMode::Horizontal).unwrap(),
            SessionGroupLayoutAxis::Vertical
        );
        assert_eq!(
            resolve_session_group_layout_axis(700, 1000, None, SessionGroupLayoutMode::Auto).unwrap(),
            SessionGroupLayoutAxis::Horizontal
        );
        assert_eq!(
            resolve_session_group_layout_axis(700, 1000, None, SessionGroupLayoutMode::Vertical).unwrap(),
            SessionGroupLayoutAxis::Vertical
        );

        assert_eq!(
            resolve_terminal_layout_profile_kind(true, true, false, SessionGroupLayoutAxis::Horizontal).unwrap(),
            TerminalLayoutProfileKind::SplitLandscape
        );
        assert_eq!(
            resolve_terminal_layout_profile_kind(true, false, false, SessionGroupLayoutAxis::Horizontal).unwrap(),
            TerminalLayoutProfileKind::SplitDefault
        );
        assert_eq!(
            resolve_terminal_layout_profile_kind(false, false, true, SessionGroupLayoutAxis::Horizontal).unwrap(),
            TerminalLayoutProfileKind::TabletPortraitHorizontalGroup
        );
        assert_eq!(
            resolve_terminal_layout_profile_kind(false, false, true, SessionGroupLayoutAxis::Vertical).unwrap(),
            TerminalLayoutProfileKind::PhonePortraitVerticalGroup
        );
        assert_eq!(
            resolve_terminal_layout_profile_kind(false, false, false, SessionGroupLayoutAxis::Vertical).unwrap(),
            TerminalLayoutProfileKind::SinglePane
        );

        assert_eq!(resolve_virtual_mic_tool_label(true, false).unwrap(), "麦·开");
        assert_eq!(resolve_virtual_mic_tool_label(false, true).unwrap(), "麦…");
        assert_eq!(resolve_virtual_mic_tool_label(false, false).unwrap(), "麦·关");
    }

    #[test]
    fn tmux_picker_policy_covers_all_four_surfaces() {
        let p = &DEFAULT_TMUX_PICKER_POLICY;
        assert_eq!(
            eval_tmux_picker_policy(
                p,
                TmuxPickerRequest {
                    op: TmuxPickerOp::Refresh,
                    relay_enabled: true,
                    ..TmuxPickerRequest::default()
                }
            )
            .unwrap(),
            TmuxPickerResponse::Refresh {
                action: TmuxPickerRefreshAction::RejectMissingHostRelayHint,
                error_message: Some("先输入 Tailscale IP / bridge host，或选择带 relay-rtc 的在线 daemon。"),
                allowed: false,
            }
        );
        assert_eq!(
            eval_tmux_picker_policy(
                p,
                TmuxPickerRequest {
                    op: TmuxPickerOp::Create,
                    bridge_host: "100.77.11.8",
                    raw_name: "  work  ",
                    is_herdr_backend: true,
                    ..TmuxPickerRequest::default()
                }
            )
            .unwrap(),
            TmuxPickerResponse::Create {
                action: TmuxPickerCreateAction::CreateAndOpenHerdr,
                session_name: "work".to_owned(),
                error_message: None,
            }
        );
        assert_eq!(
            eval_tmux_picker_policy(
                p,
                TmuxPickerRequest {
                    op: TmuxPickerOp::Rename,
                    has_target: true,
                    is_open_tab_kind: true,
                    previous_name: "old",
                    raw_name: " old ",
                    ..TmuxPickerRequest::default()
                }
            )
            .unwrap(),
            TmuxPickerResponse::Rename {
                action: TmuxPickerRenameAction::DismissUnchangedOpenTab,
                normalized_name: "old".to_owned(),
            }
        );
        assert_eq!(
            eval_tmux_picker_policy(
                p,
                TmuxPickerRequest {
                    op: TmuxPickerOp::RowView,
                    remote_present: true,
                    has_open_tab: true,
                    is_active_tab: true,
                    ..TmuxPickerRequest::default()
                }
            )
            .unwrap(),
            TmuxPickerResponse::RowView {
                missing_remote: false,
                open_status: "Open tab · Active",
                show_checkbox: false,
                click_mode: TmuxPickerRowClickMode::SwitchAndCloseOpenTab,
                primary_action: TmuxPickerRowPrimaryAction::EnterOpenTab,
            }
        );
    }

    #[test]
    fn live_tui_runtime_policy_covers_all_five_surfaces() {
        let p = &DEFAULT_LIVE_TUI_RUNTIME_POLICY;
        assert_eq!(
            eval_live_tui_runtime_policy(
                p,
                LiveTuiRuntimeRequest {
                    op: LiveTuiOp::ToolActionRoute,
                    primary: " scroll-up ",
                    ..LiveTuiRuntimeRequest::default()
                }
            )
            .unwrap(),
            LiveTuiRuntimeResponse::ToolActionRoute {
                route: LiveTuiToolRoute::SendAnsiSequence,
                ansi_sequence: Some("\x1b[5~"),
            }
        );
        assert_eq!(
            eval_live_tui_runtime_policy(
                p,
                LiveTuiRuntimeRequest {
                    op: LiveTuiOp::ToolActionRoute,
                    primary: "unknown",
                    ..LiveTuiRuntimeRequest::default()
                }
            )
            .unwrap(),
            LiveTuiRuntimeResponse::ToolActionRoute {
                route: LiveTuiToolRoute::Noop,
                ansi_sequence: None,
            }
        );
        assert_eq!(
            eval_live_tui_runtime_policy(
                p,
                LiveTuiRuntimeRequest {
                    op: LiveTuiOp::HostSourceProjection,
                    opt_a: Some("h1"),
                    flag_a: true,
                    ..LiveTuiRuntimeRequest::default()
                }
            )
            .unwrap(),
            LiveTuiRuntimeResponse::HostSourceProjection {
                source: LiveTuiHostSourceKind::Relay,
            }
        );
        assert_eq!(
            eval_live_tui_runtime_policy(
                p,
                LiveTuiRuntimeRequest {
                    op: LiveTuiOp::ProfileSaveTab,
                    opt_a: Some("rex"),
                    flag_a: true,
                    ..LiveTuiRuntimeRequest::default()
                }
            )
            .unwrap(),
            LiveTuiRuntimeResponse::ProfileSaveTab {
                action: LiveTuiProfileSaveAction::RejectRexBackend,
            }
        );
        assert_eq!(
            eval_live_tui_runtime_policy(
                p,
                LiveTuiRuntimeRequest {
                    op: LiveTuiOp::ProfileRestoreTab,
                    opt_a: Some("remote-tui"),
                    tertiary: "rex",
                    flag_a: true,
                    ..LiveTuiRuntimeRequest::default()
                }
            )
            .unwrap(),
            LiveTuiRuntimeResponse::ProfileRestoreTab {
                action: LiveTuiProfileRestoreAction::RejectMissingRexIdentity,
            }
        );
        assert_eq!(
            eval_live_tui_runtime_policy(
                p,
                LiveTuiRuntimeRequest {
                    op: LiveTuiOp::DeepLinkSessionRoute,
                    primary: " host-a ",
                    secondary: "ch-1",
                    tertiary: " main ",
                    ..LiveTuiRuntimeRequest::default()
                }
            )
            .unwrap(),
            LiveTuiRuntimeResponse::DeepLinkSessionRoute {
                action: AppDeepLinkRouteAction::WarnMissingChannelSession,
                target_key: "host-a".to_owned(),
                session_name: "main".to_owned(),
                matching_session_id: None,
                warning_title: "会话不可用",
                warning_message: Some("未找到目标 host-a 的会话 main。".to_owned()),
            }
        );
    }

    #[test]
    fn table_swap_mutates_picker_and_live_tui_policies() {
        const ALT_REFRESH: &[FlagRow<(TmuxPickerRefreshAction, Option<&'static str>), 3>] = &[
            FlagRow {
                when: [ANY, ANY, ANY],
                out: (TmuxPickerRefreshAction::ExecuteRemoteDiscovery, None),
            },
        ];
        const ALT_HOST_SOURCE: &[FlagRow<LiveTuiHostSourceKind, 2>] = &[
            FlagRow { when: [ANY, ANY], out: LiveTuiHostSourceKind::Saved },
        ];
        let alt_picker = TmuxPickerPolicy {
            refresh_rules: ALT_REFRESH,
            ..DEFAULT_TMUX_PICKER_POLICY
        };
        let alt_tui = LiveTuiRuntimePolicy {
            host_source_rules: ALT_HOST_SOURCE,
            ..DEFAULT_LIVE_TUI_RUNTIME_POLICY
        };
        assert_eq!(
            eval_tmux_picker_refresh(&alt_picker, "", None, false, false).unwrap(),
            TmuxPickerResponse::Refresh {
                action: TmuxPickerRefreshAction::ExecuteRemoteDiscovery,
                error_message: None,
                allowed: true,
            }
        );
        assert_eq!(
            eval_live_tui_host_source(&alt_tui, Some("relay-1"), None, true).unwrap(),
            LiveTuiRuntimeResponse::HostSourceProjection {
                source: LiveTuiHostSourceKind::Saved,
            }
        );
    }
}
