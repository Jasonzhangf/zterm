// @chip:circuit-pure
//! Pure desktop bridge transport, host visibility, virtual display target matching,
//! panel drop, screenshot editor, stream source, stage recovery/menu, file-hub target
//! storage, and stage context-menu policy chips.
//! Zero I/O, zero handwritten control flow outside `#[cfg(test)]`.

use std::collections::BTreeSet;

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};

use crate::semantics_misc::{
    is_desktop_display_target_id, VIRTUAL_DISPLAY_BUNDLE_ID, VIRTUAL_DISPLAY_WINDOW_PREFIX,
};
use crate::virtual_controls::{eval_rw_flag_decode, FLAG_BOOL_DECODE};

pub const MAC_OPS_CHIP_ID: &str = "l1.remote_window.mac_ops";
pub const PNG_DATA_URL_PREFIX: &str = "data:image/png;base64,";
pub const PANE_TAB_MIME: &str = "application/x-zterm-pane-tab";
pub const TRANSFER_ITEM_MIME: &str = "application/x-zterm-transfer-item";

// ---------------------------------------------------------------------------
// 1. Bridge transport decisions
// ---------------------------------------------------------------------------

pub const BRIDGE_DIAG_DIRECT_ENDPOINT_KINDS: &[&str] = &["lan", "tailscale", "ipv4", "ipv6"];
pub const BRIDGE_FILE_TRANSFER_MESSAGE_TYPES: &[&str] = &[
    "file-list-response",
    "file-list-error",
    "file-download-chunk",
    "file-download-complete",
    "file-download-error",
    "file-upload-progress",
    "file-upload-complete",
    "file-upload-error",
];
pub const BRIDGE_DISPATCH_MESSAGE_TYPES: &[&str] = &[
    "pong",
    "schedule-state",
    "schedule-event",
    "remote-screenshot-status",
    "file-download-chunk",
    "file-download-complete",
    "file-download-error",
];
pub const BRIDGE_FATAL_AUTH_ERROR_CODES: &[&str] = &["unauthorized", "forbidden", "auth_failed"];
pub const BRIDGE_FATAL_SESSION_ERROR_CODES: &[&str] = &[
    "session_identity_mismatch",
    "tmux_session_unavailable",
    "session_not_found",
];
pub const BRIDGE_BUSINESS_ERROR_CODES: &[&str] = &[
    "paste_image_failed",
    "herdr_file_transfer_unsupported",
    "paste_image_no_pending",
    "attachment_read_failed",
    "attach_file_failed",
    "attach_file_size_mismatch",
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeErrorDisposition {
    FatalError = 0,
    BusinessError = 1,
    RecoverableError = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BridgeErrorRecoveryOut {
    pub disposition: BridgeErrorDisposition,
    pub close_socket: bool,
    pub schedule_reconnect: bool,
    pub preserve_connected_status: bool,
}

// Facts: [is_auth_failure, is_session_fatal, is_business_error]
// @table:decisions id=zterm_v3_l1_remote_window.bridge_error_recovery hit=unique
pub const BRIDGE_ERROR_RECOVERY_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: BridgeErrorDisposition::FatalError as u16 },
    FlagRow { when: [NOT, IS, ANY], out: BridgeErrorDisposition::FatalError as u16 },
    FlagRow { when: [NOT, NOT, IS], out: BridgeErrorDisposition::BusinessError as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: BridgeErrorDisposition::RecoverableError as u16 },
];

const BRIDGE_ERROR_RECOVERY_SPECS: &[(u16, BridgeErrorRecoveryOut)] = &[
    (
        BridgeErrorDisposition::FatalError as u16,
        BridgeErrorRecoveryOut {
            disposition: BridgeErrorDisposition::FatalError,
            close_socket: true,
            schedule_reconnect: false,
            preserve_connected_status: false,
        },
    ),
    (
        BridgeErrorDisposition::BusinessError as u16,
        BridgeErrorRecoveryOut {
            disposition: BridgeErrorDisposition::BusinessError,
            close_socket: false,
            schedule_reconnect: false,
            preserve_connected_status: true,
        },
    ),
    (
        BridgeErrorDisposition::RecoverableError as u16,
        BridgeErrorRecoveryOut {
            disposition: BridgeErrorDisposition::RecoverableError,
            close_socket: true,
            schedule_reconnect: true,
            preserve_connected_status: false,
        },
    ),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeHeartbeatAction {
    Noop = 0,
    TimeoutReconnect = 1,
    SendPing = 2,
}

// Facts: [socket_open, pong_timed_out]
// @table:decisions id=zterm_v3_l1_remote_window.bridge_heartbeat_action hit=unique
pub const BRIDGE_HEARTBEAT_ACTION_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, ANY], out: BridgeHeartbeatAction::Noop as u16 },
    FlagRow { when: [IS, IS], out: BridgeHeartbeatAction::TimeoutReconnect as u16 },
    FlagRow { when: [IS, NOT], out: BridgeHeartbeatAction::SendPing as u16 },
];

const BRIDGE_HEARTBEAT_DECODE: &[(u16, BridgeHeartbeatAction)] = &[
    (BridgeHeartbeatAction::Noop as u16, BridgeHeartbeatAction::Noop),
    (BridgeHeartbeatAction::TimeoutReconnect as u16, BridgeHeartbeatAction::TimeoutReconnect),
    (BridgeHeartbeatAction::SendPing as u16, BridgeHeartbeatAction::SendPing),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BridgeInputAction {
    Send = 0,
    ReconnectNow = 1,
    Drop = 2,
}

// Facts: [connected_and_open, has_last_connect_args, is_non_retryable, reconnect_pending, is_connecting]
// @table:decisions id=zterm_v3_l1_remote_window.bridge_input_recovery hit=unique
pub const BRIDGE_INPUT_RECOVERY_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY], out: BridgeInputAction::Send as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT], out: BridgeInputAction::ReconnectNow as u16 },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY], out: BridgeInputAction::Drop as u16 },
    FlagRow { when: [NOT, IS, IS, ANY, ANY], out: BridgeInputAction::Drop as u16 },
    FlagRow { when: [NOT, IS, NOT, IS, ANY], out: BridgeInputAction::Drop as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, IS], out: BridgeInputAction::Drop as u16 },
];

const BRIDGE_INPUT_DECODE: &[(u16, BridgeInputAction)] = &[
    (BridgeInputAction::Send as u16, BridgeInputAction::Send),
    (BridgeInputAction::ReconnectNow as u16, BridgeInputAction::ReconnectNow),
    (BridgeInputAction::Drop as u16, BridgeInputAction::Drop),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SiblingServerMatchIn<'a> {
    pub server_name: &'a str,
    pub server_target_host: Option<&'a str>,
    pub server_relay_host_id: Option<&'a str>,
    pub query_daemon_host_id: Option<&'a str>,
    pub query_relay_host_id: Option<&'a str>,
    pub query_bridge_host: &'a str,
    pub query_host_name_lower: &'a str,
}

// ---------------------------------------------------------------------------
// 2. Host visibility & stream capability
// ---------------------------------------------------------------------------

// @table:protocols id=zterm_v3_l1_remote_window.desktop_platform_prefixes direction=req_in
pub const DESKTOP_PLATFORM_PREFIXES: &[&str] = &["darwin", "macos", "mac ", "win32", "windows"];
pub const DESKTOP_PLATFORM_EXACT: &[&str] = &["mac", "win"];
pub const HEADLESS_OR_MOBILE_PLATFORM_KEYWORDS: &[&str] = &[
    "linux", "ubuntu", "debian", "centos", "alpine", "android", "ios", "harmony",
];
pub const STREAM_CAPABILITY_KEYS: &[&str] = &["remote-window-stream", "zterm-media"];
pub const LOCAL_DESKTOP_AUDIENCE_KEYS: &[&str] = &["mac", "macos", "darwin"];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostRefreshStatus {
    Idle = 0,
    Loading = 1,
    Ready = 2,
    Error = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlatformClassOut {
    pub is_empty: bool,
    pub is_desktop: bool,
    pub is_headless_or_mobile: bool,
    pub is_openwrt: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostOnlineIn {
    pub refresh_status: HostRefreshStatus,
    pub is_loopback: bool,
    pub has_relay_presence: bool,
    pub relay_connected: bool,
    pub has_offline_tag: bool,
    pub has_online_tag: bool,
    pub has_directory_online: bool,
    pub directory_is_online: bool,
    pub has_live_sessions: bool,
}

// Facts: [is_ready, relay_online, relay_offline, is_error, is_loopback, dir_online, dir_offline, offline_tag, online_tag, live_sessions]
// @table:decisions id=zterm_v3_l1_remote_window.host_online_status hit=unique
pub const HOST_ONLINE_ROWS: &[FlagRow<u16, 10>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, IS, ANY, ANY, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS, ANY, ANY, ANY, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, IS, ANY, ANY, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, NOT, IS, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, NOT, NOT, IS, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, NOT, NOT, NOT, IS, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, NOT, NOT, NOT, NOT, IS], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT, NOT, NOT, NOT, NOT, NOT], out: 0 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostStreamCapabilityIn {
    pub is_self_or_loopback: bool,
    pub is_lite_or_router: bool,
    pub has_health_media: bool,
    pub health_media_available: bool,
    pub has_explicit_media_cap: bool,
    pub is_desktop_platform: bool,
    pub is_headless_or_mobile_platform: bool,
    pub has_empty_platform_non_lite: bool,
}

// Facts: [self_or_loopback, lite_or_router, has_health, health_avail, explicit_cap, is_desktop, is_headless, empty_non_lite]
// @table:decisions id=zterm_v3_l1_remote_window.host_stream_capability hit=unique
pub const HOST_STREAM_CAPABILITY_ROWS: &[FlagRow<u16, 8>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, IS, NOT, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, IS, IS, ANY, ANY, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, ANY, IS, ANY, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, ANY, NOT, IS, ANY, ANY], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, ANY, NOT, NOT, IS, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, ANY, NOT, NOT, NOT, IS], out: 1 },
    FlagRow { when: [NOT, NOT, NOT, ANY, NOT, NOT, NOT, NOT], out: 0 },
];

// Facts: [is_online, supports_stream]
// @table:decisions id=zterm_v3_l1_remote_window.host_listing_visibility hit=unique
pub const HOST_LISTING_VISIBILITY_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [IS, IS], out: 1 },
    FlagRow { when: [NOT, ANY], out: 0 },
    FlagRow { when: [IS, NOT], out: 0 },
];

// ---------------------------------------------------------------------------
// 3. Virtual display target match
// ---------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayTargetMatchDisposition {
    VirtualExact = 0,
    VirtualSynthesizeSized = 1,
    VirtualTemplate = 2,
    VirtualMissing = 3,
    PhysicalExact = 4,
    PhysicalFirst = 5,
}

// Facts: [prefers_virtual, has_exact_virtual, has_virtual_template, has_parsed_virtual_dims, has_exact_physical]
// @table:decisions id=zterm_v3_l1_remote_window.display_target_match hit=unique
pub const DISPLAY_TARGET_MATCH_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, IS, ANY, ANY, ANY], out: DisplayTargetMatchDisposition::VirtualExact as u16 },
    FlagRow { when: [IS, NOT, IS, IS, ANY], out: DisplayTargetMatchDisposition::VirtualSynthesizeSized as u16 },
    FlagRow { when: [IS, NOT, IS, NOT, ANY], out: DisplayTargetMatchDisposition::VirtualTemplate as u16 },
    FlagRow { when: [IS, NOT, NOT, ANY, ANY], out: DisplayTargetMatchDisposition::VirtualMissing as u16 },
    FlagRow { when: [NOT, ANY, ANY, ANY, IS], out: DisplayTargetMatchDisposition::PhysicalExact as u16 },
    FlagRow { when: [NOT, ANY, ANY, ANY, NOT], out: DisplayTargetMatchDisposition::PhysicalFirst as u16 },
];

const DISPLAY_TARGET_MATCH_DECODE: &[(u16, DisplayTargetMatchDisposition)] = &[
    (DisplayTargetMatchDisposition::VirtualExact as u16, DisplayTargetMatchDisposition::VirtualExact),
    (
        DisplayTargetMatchDisposition::VirtualSynthesizeSized as u16,
        DisplayTargetMatchDisposition::VirtualSynthesizeSized,
    ),
    (
        DisplayTargetMatchDisposition::VirtualTemplate as u16,
        DisplayTargetMatchDisposition::VirtualTemplate,
    ),
    (
        DisplayTargetMatchDisposition::VirtualMissing as u16,
        DisplayTargetMatchDisposition::VirtualMissing,
    ),
    (DisplayTargetMatchDisposition::PhysicalExact as u16, DisplayTargetMatchDisposition::PhysicalExact),
    (DisplayTargetMatchDisposition::PhysicalFirst as u16, DisplayTargetMatchDisposition::PhysicalFirst),
];

// ---------------------------------------------------------------------------
// 4. Panel drop classification & labels
// ---------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanelDropAction {
    PaneReorder = 0,
    PasteText = 1,
    PasteImage = 2,
    DownloadAndPastePath = 3,
    Ignore = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferDropKind {
    None = 0,
    Text = 1,
    Image = 2,
    File = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PanelDropFactsIn {
    pub has_pane_tab: bool,
    pub has_transfer_item: bool,
    pub transfer_kind: TransferDropKind,
    pub has_image_file: bool,
    pub has_non_image_file: bool,
    pub has_files_type: bool,
    pub has_plain_text: bool,
}

// Facts: [pane_tab, transfer, kind_img, kind_file, kind_text, img_file, non_img_file, files_type, plain_text]
// @table:decisions id=zterm_v3_l1_remote_window.panel_drop_payload hit=unique
pub const PANEL_DROP_PAYLOAD_ROWS: &[FlagRow<u16, 9>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: PanelDropAction::PaneReorder as u16 },
    FlagRow { when: [NOT, IS, IS, ANY, ANY, ANY, ANY, ANY, ANY], out: PanelDropAction::PasteImage as u16 },
    FlagRow { when: [NOT, IS, NOT, IS, ANY, ANY, ANY, ANY, ANY], out: PanelDropAction::DownloadAndPastePath as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, IS, ANY, ANY, ANY, ANY], out: PanelDropAction::PasteText as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT, IS, ANY, ANY, ANY], out: PanelDropAction::PasteImage as u16 },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT, NOT, ANY, ANY, ANY], out: PanelDropAction::PasteText as u16 },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, IS, ANY, ANY, ANY], out: PanelDropAction::PasteImage as u16 },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, NOT, IS, ANY, ANY], out: PanelDropAction::DownloadAndPastePath as u16 },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, NOT, NOT, IS, ANY], out: PanelDropAction::DownloadAndPastePath as u16 },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, NOT, NOT, NOT, IS], out: PanelDropAction::PasteText as u16 },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, NOT, NOT, NOT, NOT], out: PanelDropAction::Ignore as u16 },
];

const PANEL_DROP_ACTION_DECODE: &[(u16, PanelDropAction)] = &[
    (PanelDropAction::PaneReorder as u16, PanelDropAction::PaneReorder),
    (PanelDropAction::PasteText as u16, PanelDropAction::PasteText),
    (PanelDropAction::PasteImage as u16, PanelDropAction::PasteImage),
    (PanelDropAction::DownloadAndPastePath as u16, PanelDropAction::DownloadAndPastePath),
    (PanelDropAction::Ignore as u16, PanelDropAction::Ignore),
];

pub const PANEL_DROP_ACTION_META: &[(PanelDropAction, (bool, &str))] = &[
    (PanelDropAction::PaneReorder, (false, "")),
    (PanelDropAction::PasteImage, (true, "松开粘贴图片到 {target}")),
    (PanelDropAction::PasteText, (true, "松开粘贴文字到 {target}")),
    (PanelDropAction::DownloadAndPastePath, (true, "松开下载并贴入文件路径到 {target}")),
    (PanelDropAction::Ignore, (false, "")),
];

// ---------------------------------------------------------------------------
// 5. Screenshot editor specs, status messages, rect math
// ---------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScreenshotAnnotationToolId {
    Crop = 0,
    Arrow = 1,
    RedactBrush = 2,
    RedactBlock = 3,
    Box = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenshotToolSpec {
    pub label: &'static str,
    pub tooltip: &'static str,
    pub cursor: &'static str,
    pub geometry_kind: &'static str,
}

pub const SCREENSHOT_TOOL_SPECS: &[(ScreenshotAnnotationToolId, ScreenshotToolSpec)] = &[
    (
        ScreenshotAnnotationToolId::Crop,
        ScreenshotToolSpec {
            label: "裁切",
            tooltip: "拖动或调整选区边界（仅限当前面板）",
            cursor: "move",
            geometry_kind: "crop",
        },
    ),
    (
        ScreenshotAnnotationToolId::Arrow,
        ScreenshotToolSpec {
            label: "箭头",
            tooltip: "拖动绘制红色箭头",
            cursor: "crosshair",
            geometry_kind: "vector",
        },
    ),
    (
        ScreenshotAnnotationToolId::RedactBrush,
        ScreenshotToolSpec {
            label: "涂抹遮挡",
            tooltip: "自由涂抹遮挡敏感内容",
            cursor: "crosshair",
            geometry_kind: "polyline",
        },
    ),
    (
        ScreenshotAnnotationToolId::RedactBlock,
        ScreenshotToolSpec {
            label: "遮挡块",
            tooltip: "拖动绘制马赛克遮挡块",
            cursor: "crosshair",
            geometry_kind: "rect",
        },
    ),
    (
        ScreenshotAnnotationToolId::Box,
        ScreenshotToolSpec {
            label: "矩形框",
            tooltip: "拖动绘制红色矩形框",
            cursor: "crosshair",
            geometry_kind: "rect",
        },
    ),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ScreenshotHubPushStatus {
    Shared = 0,
    Unavailable = 1,
    Failed = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum ScreenshotRemoteSyncStatus {
    None = 0,
    Synced = 1,
    Failed = 2,
}

// @table:protocols id=zterm_v3_l1_remote_window.screenshot_status_messages direction=req_in
pub const SCREENSHOT_STATUS_MESSAGES: &[((ScreenshotHubPushStatus, bool, ScreenshotRemoteSyncStatus), &str)] = &[
    ((ScreenshotHubPushStatus::Shared, true, ScreenshotRemoteSyncStatus::None), "已入全局中转站并复制"),
    ((ScreenshotHubPushStatus::Shared, true, ScreenshotRemoteSyncStatus::Synced), "已入全局中转站并复制（已同步远端）"),
    ((ScreenshotHubPushStatus::Shared, true, ScreenshotRemoteSyncStatus::Failed), "已入全局中转站并复制（远端同步失败）"),
    ((ScreenshotHubPushStatus::Shared, false, ScreenshotRemoteSyncStatus::None), "已入全局中转站（本机剪贴板不可用）"),
    ((ScreenshotHubPushStatus::Shared, false, ScreenshotRemoteSyncStatus::Synced), "已入全局中转站并同步远端（本机剪贴板不可用）"),
    ((ScreenshotHubPushStatus::Shared, false, ScreenshotRemoteSyncStatus::Failed), "已入全局中转站（本机剪贴板与远端同步失败）"),
    ((ScreenshotHubPushStatus::Unavailable, true, ScreenshotRemoteSyncStatus::None), "已复制到本机剪贴板（全局中转站不可用）"),
    ((ScreenshotHubPushStatus::Unavailable, true, ScreenshotRemoteSyncStatus::Synced), "已复制到本机剪贴板并同步远端（全局中转站不可用）"),
    ((ScreenshotHubPushStatus::Unavailable, true, ScreenshotRemoteSyncStatus::Failed), "已复制到本机剪贴板（全局中转站不可用，远端同步失败）"),
    ((ScreenshotHubPushStatus::Unavailable, false, ScreenshotRemoteSyncStatus::None), "截图已完成，但本机剪贴板与全局中转站不可用"),
    ((ScreenshotHubPushStatus::Unavailable, false, ScreenshotRemoteSyncStatus::Synced), "已同步远端（本机剪贴板与全局中转站不可用）"),
    ((ScreenshotHubPushStatus::Unavailable, false, ScreenshotRemoteSyncStatus::Failed), "截图已完成，但复制与同步均失败"),
    ((ScreenshotHubPushStatus::Failed, true, ScreenshotRemoteSyncStatus::None), "已复制到本机剪贴板（全局中转站推送失败）"),
    ((ScreenshotHubPushStatus::Failed, true, ScreenshotRemoteSyncStatus::Synced), "已复制到本机剪贴板并同步远端（全局中转站推送失败）"),
    ((ScreenshotHubPushStatus::Failed, true, ScreenshotRemoteSyncStatus::Failed), "已复制到本机剪贴板（全局中转站与远端同步均失败）"),
    ((ScreenshotHubPushStatus::Failed, false, ScreenshotRemoteSyncStatus::None), "截图已完成，但复制与全局中转站推送均失败"),
    ((ScreenshotHubPushStatus::Failed, false, ScreenshotRemoteSyncStatus::Synced), "已同步远端（本机剪贴板与全局中转站推送失败）"),
    ((ScreenshotHubPushStatus::Failed, false, ScreenshotRemoteSyncStatus::Failed), "截图已完成，但复制与同步均失败"),
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DesktopRectF64 {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

// ---------------------------------------------------------------------------
// 6. Stream source policy
// ---------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteStreamSourceKind {
    Group = 0,
    Standalone = 1,
    Fullscreen = 2,
    Browser = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BindPaneHostMode {
    Tui = 0,
    StreamGroup = 1,
    StreamStandalone = 2,
    StreamFullscreen = 3,
    Browser = 4,
    RemoteStream = 5,
    Web = 6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamSourceBehaviorOut {
    pub source_kind: RemoteStreamSourceKind,
    pub allow_auto_join_shared_group: bool,
    pub allow_auto_join_saved_server_group: bool,
    pub allow_auto_fallback_to_app: bool,
    pub require_explicit_target_when_embedded: bool,
    pub allow_tiled_follower_sync: bool,
    pub persist_shared_group_layout: bool,
    pub prefer_display_target: bool,
    pub prefer_browser_target: bool,
    pub isolation: &'static str,
    pub default_mode: Option<&'static str>,
}

pub const STREAM_SOURCE_BEHAVIOR_SPECS: &[(RemoteStreamSourceKind, StreamSourceBehaviorOut)] = &[
    (
        RemoteStreamSourceKind::Group,
        StreamSourceBehaviorOut {
            source_kind: RemoteStreamSourceKind::Group,
            allow_auto_join_shared_group: true,
            allow_auto_join_saved_server_group: false,
            allow_auto_fallback_to_app: false,
            require_explicit_target_when_embedded: false,
            allow_tiled_follower_sync: true,
            persist_shared_group_layout: true,
            prefer_display_target: false,
            prefer_browser_target: false,
            isolation: "merged",
            default_mode: None,
        },
    ),
    (
        RemoteStreamSourceKind::Standalone,
        StreamSourceBehaviorOut {
            source_kind: RemoteStreamSourceKind::Standalone,
            allow_auto_join_shared_group: false,
            allow_auto_join_saved_server_group: false,
            allow_auto_fallback_to_app: false,
            require_explicit_target_when_embedded: true,
            allow_tiled_follower_sync: false,
            persist_shared_group_layout: false,
            prefer_display_target: false,
            prefer_browser_target: false,
            isolation: "standalone",
            default_mode: None,
        },
    ),
    (
        RemoteStreamSourceKind::Fullscreen,
        StreamSourceBehaviorOut {
            source_kind: RemoteStreamSourceKind::Fullscreen,
            allow_auto_join_shared_group: false,
            allow_auto_join_saved_server_group: false,
            allow_auto_fallback_to_app: false,
            require_explicit_target_when_embedded: false,
            allow_tiled_follower_sync: false,
            persist_shared_group_layout: false,
            prefer_display_target: true,
            prefer_browser_target: false,
            isolation: "standalone",
            default_mode: Some("desktop"),
        },
    ),
    (
        RemoteStreamSourceKind::Browser,
        StreamSourceBehaviorOut {
            source_kind: RemoteStreamSourceKind::Browser,
            allow_auto_join_shared_group: false,
            allow_auto_join_saved_server_group: false,
            allow_auto_fallback_to_app: false,
            require_explicit_target_when_embedded: false,
            allow_tiled_follower_sync: false,
            persist_shared_group_layout: false,
            prefer_display_target: false,
            prefer_browser_target: true,
            isolation: "standalone",
            default_mode: None,
        },
    ),
];

const SOURCE_KIND_DECODE: &[(u16, RemoteStreamSourceKind)] = &[
    (RemoteStreamSourceKind::Group as u16, RemoteStreamSourceKind::Group),
    (RemoteStreamSourceKind::Standalone as u16, RemoteStreamSourceKind::Standalone),
    (RemoteStreamSourceKind::Fullscreen as u16, RemoteStreamSourceKind::Fullscreen),
    (RemoteStreamSourceKind::Browser as u16, RemoteStreamSourceKind::Browser),
];

// Facts: [is_browser, is_desktop_display, is_standalone]
// @table:decisions id=zterm_v3_l1_remote_window.legacy_stream_source hit=unique
pub const LEGACY_STREAM_SOURCE_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: RemoteStreamSourceKind::Browser as u16 },
    FlagRow { when: [NOT, IS, ANY], out: RemoteStreamSourceKind::Fullscreen as u16 },
    FlagRow { when: [NOT, NOT, IS], out: RemoteStreamSourceKind::Standalone as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: RemoteStreamSourceKind::Group as u16 },
];

// Facts: [is_display, current_group_merged, is_browser, multi_or_merged, is_standalone]
// @table:decisions id=zterm_v3_l1_remote_window.target_source_kind hit=unique
pub const TARGET_SOURCE_KIND_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY], out: RemoteStreamSourceKind::Fullscreen as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY], out: RemoteStreamSourceKind::Group as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY, ANY], out: RemoteStreamSourceKind::Browser as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS, ANY], out: RemoteStreamSourceKind::Group as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS], out: RemoteStreamSourceKind::Standalone as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT], out: RemoteStreamSourceKind::Group as u16 },
];

// Facts: [prefer_browser, is_dedicated_desktop, is_dedicated_any, wants_shared_group_restore]
// @table:decisions id=zterm_v3_l1_remote_window.stage_effective_source_kind hit=unique
pub const STAGE_EFFECTIVE_SOURCE_KIND_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, NOT, NOT, ANY], out: RemoteStreamSourceKind::Browser as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: RemoteStreamSourceKind::Fullscreen as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY], out: RemoteStreamSourceKind::Standalone as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS], out: RemoteStreamSourceKind::Group as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: RemoteStreamSourceKind::Standalone as u16 },
    FlagRow { when: [IS, IS, ANY, ANY], out: RemoteStreamSourceKind::Fullscreen as u16 },
    FlagRow { when: [IS, NOT, IS, ANY], out: RemoteStreamSourceKind::Standalone as u16 },
];

const BIND_PANE_HOST_MODE_MAP: &[(BindPaneHostMode, &str)] = &[
    (BindPaneHostMode::Tui, "tui"),
    (BindPaneHostMode::StreamGroup, "group"),
    (BindPaneHostMode::StreamStandalone, "standalone"),
    (BindPaneHostMode::StreamFullscreen, "fullscreen"),
    (BindPaneHostMode::Browser, "browser"),
    (BindPaneHostMode::RemoteStream, "fullscreen"),
    (BindPaneHostMode::Web, "browser"),
];

// ---------------------------------------------------------------------------
// 7. Stage recovery banner, corner menu clamping & context menu
// ---------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageRecoveryPhaseClass {
    LoadingTargets = 0,
    Connecting = 1,
    Error = 2,
    Default = 3,
}

pub const STAGE_RECOVERY_BANNER_SPECS: &[(StageRecoveryPhaseClass, (bool, &str))] = &[
    (StageRecoveryPhaseClass::LoadingTargets, (false, "正在获取可串流窗口与桌面…")),
    (StageRecoveryPhaseClass::Connecting, (false, "正在建立/恢复远程视频流…")),
    (StageRecoveryPhaseClass::Error, (true, "无法恢复连接，请检查网络")),
    (StageRecoveryPhaseClass::Default, (false, "正在连接默认全屏桌面…")),
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TargetCornerMenuPosOut {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub max_height: f64,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageContextMenuAction {
    Ignore = 0,
    RemotePassthrough = 1,
    OpenLocalSplitMenu = 2,
}

// Facts: [is_overlay_target, is_shift_key, has_rendered_media_rect, is_inside_rendered_media]
// @table:decisions id=zterm_v3_l1_remote_window.stage_context_menu hit=unique
pub const STAGE_CONTEXT_MENU_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: StageContextMenuAction::Ignore as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: StageContextMenuAction::Ignore as u16 },
    FlagRow { when: [NOT, NOT, IS, IS], out: StageContextMenuAction::RemotePassthrough as u16 },
    FlagRow { when: [NOT, NOT, IS, NOT], out: StageContextMenuAction::OpenLocalSplitMenu as u16 },
    FlagRow { when: [NOT, NOT, NOT, ANY], out: StageContextMenuAction::OpenLocalSplitMenu as u16 },
];

const STAGE_CONTEXT_MENU_DECODE: &[(u16, StageContextMenuAction)] = &[
    (StageContextMenuAction::Ignore as u16, StageContextMenuAction::Ignore),
    (StageContextMenuAction::RemotePassthrough as u16, StageContextMenuAction::RemotePassthrough),
    (StageContextMenuAction::OpenLocalSplitMenu as u16, StageContextMenuAction::OpenLocalSplitMenu),
];

// ---------------------------------------------------------------------------
// Policy bundle & fixed-port size locks
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct DesktopOpsPolicy<'a> {
    pub error_recovery_rows: &'a [FlagRow<u16, 3>],
    pub heartbeat_rows: &'a [FlagRow<u16, 2>],
    pub input_recovery_rows: &'a [FlagRow<u16, 5>],
    pub host_online_rows: &'a [FlagRow<u16, 10>],
    pub host_stream_rows: &'a [FlagRow<u16, 8>],
    pub host_visibility_rows: &'a [FlagRow<u16, 2>],
    pub display_match_rows: &'a [FlagRow<u16, 5>],
    pub panel_drop_rows: &'a [FlagRow<u16, 9>],
    pub legacy_source_rows: &'a [FlagRow<u16, 3>],
    pub target_source_rows: &'a [FlagRow<u16, 5>],
    pub stage_effective_rows: &'a [FlagRow<u16, 4>],
    pub context_menu_rows: &'a [FlagRow<u16, 4>],
    pub stage_edge_margin_px: f64,
    pub stage_target_max_width_px: f64,
    pub stage_target_max_height_ratio: f64,
}

pub const DEFAULT_DESKTOP_OPS_POLICY: DesktopOpsPolicy<'static> = DesktopOpsPolicy {
    error_recovery_rows: BRIDGE_ERROR_RECOVERY_ROWS,
    heartbeat_rows: BRIDGE_HEARTBEAT_ACTION_ROWS,
    input_recovery_rows: BRIDGE_INPUT_RECOVERY_ROWS,
    host_online_rows: HOST_ONLINE_ROWS,
    host_stream_rows: HOST_STREAM_CAPABILITY_ROWS,
    host_visibility_rows: HOST_LISTING_VISIBILITY_ROWS,
    display_match_rows: DISPLAY_TARGET_MATCH_ROWS,
    panel_drop_rows: PANEL_DROP_PAYLOAD_ROWS,
    legacy_source_rows: LEGACY_STREAM_SOURCE_ROWS,
    target_source_rows: TARGET_SOURCE_KIND_ROWS,
    stage_effective_rows: STAGE_EFFECTIVE_SOURCE_KIND_ROWS,
    context_menu_rows: STAGE_CONTEXT_MENU_ROWS,
    stage_edge_margin_px: 8.0,
    stage_target_max_width_px: 320.0,
    stage_target_max_height_ratio: 0.72,
};

const _: () = assert!(core::mem::size_of::<BridgeErrorRecoveryOut>() <= 128);
const _: () = assert!(core::mem::size_of::<HostOnlineIn>() <= 128);
const _: () = assert!(core::mem::size_of::<HostStreamCapabilityIn>() <= 128);
const _: () = assert!(core::mem::size_of::<PanelDropFactsIn>() <= 128);
const _: () = assert!(core::mem::size_of::<DesktopRectF64>() <= 128);
const _: () = assert!(core::mem::size_of::<TargetCornerMenuPosOut>() <= 128);

// ---------------------------------------------------------------------------
// Exported pure chips
// ---------------------------------------------------------------------------

pub fn match_sibling_bridge_server(in_data: SiblingServerMatchIn<'_>) -> bool {
    let by_daemon = in_data
        .query_daemon_host_id
        .filter(|s| !s.is_empty())
        .zip(in_data.server_relay_host_id)
        .map(|(q, s)| cmp::eq(q, s))
        .unwrap_or(false);
    let by_relay = in_data
        .query_relay_host_id
        .filter(|s| !s.is_empty())
        .zip(in_data.server_relay_host_id)
        .map(|(q, s)| cmp::eq(q, s))
        .unwrap_or(false);
    let by_host = logic::and(
        !in_data.query_bridge_host.is_empty(),
        in_data
            .server_target_host
            .map(|s| cmp::eq(s, in_data.query_bridge_host))
            .unwrap_or(false),
    );
    let by_name = logic::and(
        !in_data.query_host_name_lower.is_empty(),
        cmp::eq(in_data.server_name.trim().to_ascii_lowercase().as_str(), in_data.query_host_name_lower),
    );
    logic::or(logic::or(by_daemon, by_relay), logic::or(by_host, by_name))
}

pub fn is_bridge_file_transfer_message_type(message_type: &str) -> bool {
    BRIDGE_FILE_TRANSFER_MESSAGE_TYPES.iter().any(|t| cmp::eq(*t, message_type))
}

pub fn is_bridge_dispatch_message_type(message_type: &str) -> bool {
    BRIDGE_DISPATCH_MESSAGE_TYPES.iter().any(|t| cmp::eq(*t, message_type))
}

pub fn resolve_bridge_error_recovery(
    policy: &DesktopOpsPolicy<'_>,
    code: Option<&str>,
    is_auth_failure_hint: bool,
) -> Result<BridgeErrorRecoveryOut, &'static str> {
    let c = code.unwrap_or("");
    let auth_code = BRIDGE_FATAL_AUTH_ERROR_CODES.iter().any(|k| cmp::eq(*k, c));
    let session_fatal = BRIDGE_FATAL_SESSION_ERROR_CODES.iter().any(|k| cmp::eq(*k, c));
    let business = BRIDGE_BUSINESS_ERROR_CODES.iter().any(|k| cmp::eq(*k, c));
    eval_rw_flag_decode(
        policy.error_recovery_rows,
        [logic::or(auth_code, is_auth_failure_hint), session_fatal, business],
        BRIDGE_ERROR_RECOVERY_SPECS,
        "BRIDGE_ERROR_RECOVERY_RULE_ERROR",
        "UNKNOWN_BRIDGE_ERROR_DISPOSITION",
    )
}

pub fn resolve_bridge_heartbeat_action(
    policy: &DesktopOpsPolicy<'_>,
    socket_open: bool,
    now_ms: f64,
    last_pong_at_ms: f64,
    pong_timeout_ms: f64,
) -> Result<BridgeHeartbeatAction, &'static str> {
    let timed_out = logic::and(
        last_pong_at_ms > 0.0,
        (now_ms - last_pong_at_ms) > pong_timeout_ms,
    );
    eval_rw_flag_decode(
        policy.heartbeat_rows,
        [socket_open, timed_out],
        BRIDGE_HEARTBEAT_DECODE,
        "BRIDGE_HEARTBEAT_RULE_ERROR",
        "UNKNOWN_BRIDGE_HEARTBEAT_ACTION",
    )
}

pub fn resolve_bridge_input_action(
    policy: &DesktopOpsPolicy<'_>,
    status: &str,
    socket_open: bool,
    has_last_connect_args: bool,
    is_non_retryable: bool,
    reconnect_pending: bool,
) -> Result<BridgeInputAction, &'static str> {
    let connected_and_open = logic::and(cmp::eq(status, "connected"), socket_open);
    let is_connecting = cmp::eq(status, "connecting");
    eval_rw_flag_decode(
        policy.input_recovery_rows,
        [connected_and_open, has_last_connect_args, is_non_retryable, reconnect_pending, is_connecting],
        BRIDGE_INPUT_DECODE,
        "BRIDGE_INPUT_RULE_ERROR",
        "UNKNOWN_BRIDGE_INPUT_ACTION",
    )
}

pub fn classify_platform_string(platform: Option<&str>) -> PlatformClassOut {
    let norm = platform.unwrap_or("").trim().to_ascii_lowercase();
    let is_empty = norm.is_empty();
    let is_openwrt = norm.contains("openwrt");
    let is_desktop = logic::and(
        !is_empty,
        logic::or(
            DESKTOP_PLATFORM_EXACT.iter().any(|k| cmp::eq(*k, norm.as_str())),
            DESKTOP_PLATFORM_PREFIXES.iter().any(|p| norm.starts_with(p)),
        ),
    );
    let is_headless_or_mobile = logic::and(
        !is_empty,
        HEADLESS_OR_MOBILE_PLATFORM_KEYWORDS.iter().any(|kw| norm.contains(kw)),
    );
    PlatformClassOut { is_empty, is_desktop, is_headless_or_mobile, is_openwrt }
}

pub fn is_lite_or_router_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let has_lite_prefix = logic::or(
        lower.starts_with("lite-"),
        lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '-').any(|tok| tok.starts_with("lite-")),
    );
    logic::or(has_lite_prefix, lower.contains("openwrt"))
}

pub fn is_stream_capability_key(cap: &str) -> bool {
    let key = cap.trim().to_ascii_lowercase();
    logic::or(
        STREAM_CAPABILITY_KEYS.iter().any(|k| cmp::eq(*k, key.as_str())),
        key.starts_with("codec:"),
    )
}

pub fn resolve_host_online_status(
    policy: &DesktopOpsPolicy<'_>,
    input: HostOnlineIn,
) -> Result<bool, &'static str> {
    eval_rw_flag_decode(
        policy.host_online_rows,
        [
            cmp::eq(input.refresh_status, HostRefreshStatus::Ready),
            logic::and(input.has_relay_presence, input.relay_connected),
            logic::and(input.has_relay_presence, !input.relay_connected),
            cmp::eq(input.refresh_status, HostRefreshStatus::Error),
            input.is_loopback,
            logic::and(input.has_directory_online, input.directory_is_online),
            logic::and(input.has_directory_online, !input.directory_is_online),
            input.has_offline_tag,
            input.has_online_tag,
            input.has_live_sessions,
        ],
        FLAG_BOOL_DECODE,
        "HOST_ONLINE_RULE_ERROR",
        "UNKNOWN_HOST_ONLINE_FLAG",
    )
}

pub fn resolve_host_stream_capability(
    policy: &DesktopOpsPolicy<'_>,
    input: HostStreamCapabilityIn,
) -> Result<bool, &'static str> {
    let effective_health = logic::and(input.has_health_media, input.health_media_available);
    let facts = [
        input.is_self_or_loopback,
        input.is_lite_or_router,
        input.has_health_media,
        effective_health,
        input.has_explicit_media_cap,
        input.is_desktop_platform,
        input.is_headless_or_mobile_platform,
        input.has_empty_platform_non_lite,
    ];
    eval_rw_flag_decode(
        policy.host_stream_rows,
        facts,
        FLAG_BOOL_DECODE,
        "HOST_STREAM_CAP_RULE_ERROR",
        "UNKNOWN_HOST_STREAM_CAP_FLAG",
    )
}

pub fn resolve_host_listing_visibility(
    policy: &DesktopOpsPolicy<'_>,
    is_online: bool,
    supports_stream: bool,
) -> Result<bool, &'static str> {
    eval_rw_flag_decode(
        policy.host_visibility_rows,
        [is_online, supports_stream],
        FLAG_BOOL_DECODE,
        "HOST_VISIBILITY_RULE_ERROR",
        "UNKNOWN_HOST_VISIBILITY_FLAG",
    )
}

pub fn is_virtual_display_target_id(target_id: Option<&str>) -> bool {
    target_id.unwrap_or("").trim().contains(VIRTUAL_DISPLAY_WINDOW_PREFIX)
}

pub fn is_virtual_display_target(
    app_bundle_id: Option<&str>,
    window_id: Option<&str>,
    stream_target_id: Option<&str>,
) -> bool {
    logic::or(
        cmp::eq(app_bundle_id, Some(VIRTUAL_DISPLAY_BUNDLE_ID)),
        logic::or(
            is_virtual_display_target_id(window_id),
            is_virtual_display_target_id(stream_target_id),
        ),
    )
}

pub fn parse_virtual_display_dims(target_id: Option<&str>) -> Option<(u32, u32)> {
    let trimmed = target_id.unwrap_or("").trim();
    let tail = trimmed.rfind(VIRTUAL_DISPLAY_WINDOW_PREFIX).and_then(|idx| {
        trimmed.get(idx + VIRTUAL_DISPLAY_WINDOW_PREFIX.len()..)
    });
    tail.and_then(|dims| {
        let mut parts = dims.split('x');
        let w = parts.next().and_then(|s| {
            mux::mux2(logic::and(!s.is_empty(), s.bytes().all(|b| b.is_ascii_digit())), s.parse::<u32>().ok(), None)
        });
        let h = parts.next().and_then(|s| {
            mux::mux2(logic::and(!s.is_empty(), s.bytes().all(|b| b.is_ascii_digit())), s.parse::<u32>().ok(), None)
        });
        let no_extra = parts.next().is_none();
        w.zip(h).filter(|(wv, hv)| logic::and(no_extra, logic::and(*wv > 0, *hv > 0)))
    })
}

pub fn format_virtual_display_title(width: u32, height: u32, adapted_label: Option<&str>) -> String {
    let label = adapted_label.map(str::trim).filter(|s| !s.is_empty());
    mux::mux_opt_lazy(
        label,
        |name| format!("虚拟屏 {width}×{height} · {name}"),
        || format!("虚拟屏 ({width}×{height})"),
    )
}

pub fn resolve_display_target_match_disposition(
    policy: &DesktopOpsPolicy<'_>,
    prefers_virtual: bool,
    has_exact_virtual: bool,
    has_virtual_template: bool,
    has_parsed_virtual_dims: bool,
    has_exact_physical: bool,
) -> Result<DisplayTargetMatchDisposition, &'static str> {
    eval_rw_flag_decode(
        policy.display_match_rows,
        [prefers_virtual, has_exact_virtual, has_virtual_template, has_parsed_virtual_dims, has_exact_physical],
        DISPLAY_TARGET_MATCH_DECODE,
        "DISPLAY_TARGET_MATCH_RULE_ERROR",
        "UNKNOWN_DISPLAY_TARGET_MATCH",
    )
}

pub fn classify_panel_drag_facts(
    policy: &DesktopOpsPolicy<'_>,
    facts: PanelDropFactsIn,
) -> Result<PanelDropAction, &'static str> {
    eval_rw_flag_decode(
        policy.panel_drop_rows,
        [
            facts.has_pane_tab,
            facts.has_transfer_item,
            cmp::eq(facts.transfer_kind, TransferDropKind::Image),
            cmp::eq(facts.transfer_kind, TransferDropKind::File),
            cmp::eq(facts.transfer_kind, TransferDropKind::Text),
            facts.has_image_file,
            facts.has_non_image_file,
            facts.has_files_type,
            facts.has_plain_text,
        ],
        PANEL_DROP_ACTION_DECODE,
        "PANEL_DROP_RULE_ERROR",
        "UNKNOWN_PANEL_DROP_ACTION",
    )
}

pub fn resolve_panel_drop_meta(action: PanelDropAction) -> (bool, &'static str) {
    lut::lookup_value(PANEL_DROP_ACTION_META, &action)
        .ok()
        .flatten()
        .unwrap_or((false, ""))
}

pub fn resolve_panel_drop_label(action: PanelDropAction, target_title: Option<&str>) -> String {
    let (show, template) = resolve_panel_drop_meta(action);
    let target = target_title.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("当前面板");
    mux::mux2_owned(
        logic::and(show, !template.is_empty()),
        template.replace("{target}", target),
        String::new(),
    )
}

pub fn resolve_screenshot_tool_spec(tool_id: ScreenshotAnnotationToolId) -> Option<ScreenshotToolSpec> {
    lut::lookup_value(SCREENSHOT_TOOL_SPECS, &tool_id).ok().flatten()
}

pub fn resolve_screenshot_status_message(
    hub_status: ScreenshotHubPushStatus,
    local_copied: bool,
    remote_status: ScreenshotRemoteSyncStatus,
) -> &'static str {
    lut::lookup_value(SCREENSHOT_STATUS_MESSAGES, &(hub_status, local_copied, remote_status))
        .ok()
        .flatten()
        .unwrap_or("截图已完成，但复制与同步均失败")
}

pub fn clamp_scalar(value: f64, min: f64, max: f64) -> f64 {
    value.max(min).min(max.max(min))
}

pub fn clamp_rect_to_bounds(rect: DesktopRectF64, bounds: DesktopRectF64) -> DesktopRectF64 {
    let max_x = bounds.left + bounds.width.max(0.0);
    let max_y = bounds.top + bounds.height.max(0.0);
    let left = clamp_scalar(rect.left, bounds.left, max_x);
    let top = clamp_scalar(rect.top, bounds.top, max_y);
    let right = clamp_scalar(rect.left + rect.width.max(0.0), left, max_x);
    let bottom = clamp_scalar(rect.top + rect.height.max(0.0), top, max_y);
    DesktopRectF64 { left, top, width: (right - left).max(0.0), height: (bottom - top).max(0.0) }
}

pub fn normalize_rect_between(ax: f64, ay: f64, bx: f64, by: f64, bounds: DesktopRectF64) -> DesktopRectF64 {
    let max_x = bounds.left + bounds.width.max(0.0);
    let max_y = bounds.top + bounds.height.max(0.0);
    let pax = clamp_scalar(ax, bounds.left, max_x);
    let pay = clamp_scalar(ay, bounds.top, max_y);
    let pbx = clamp_scalar(bx, bounds.left, max_x);
    let pby = clamp_scalar(by, bounds.top, max_y);
    DesktopRectF64 {
        left: pax.min(pbx),
        top: pay.min(pby),
        width: (pax - pbx).abs(),
        height: (pay - pby).abs(),
    }
}

pub fn strip_png_data_url_prefix(input: &str) -> String {
    let trimmed = input.trim();
    trimmed.strip_prefix(PNG_DATA_URL_PREFIX).unwrap_or(trimmed).to_owned()
}

pub fn to_png_data_url(input: &str) -> String {
    let trimmed = input.trim();
    mux::mux2_owned(
        trimmed.starts_with("data:"),
        trimmed.to_owned(),
        format!("{PNG_DATA_URL_PREFIX}{trimmed}"),
    )
}

pub fn resolve_stream_source_behavior(source_kind: RemoteStreamSourceKind) -> Option<StreamSourceBehaviorOut> {
    lut::lookup_value(STREAM_SOURCE_BEHAVIOR_SPECS, &source_kind).ok().flatten()
}

pub fn is_remote_stream_source_kind(value: &str) -> bool {
    matches_any_str(value, &["group", "standalone", "fullscreen", "browser"])
}

fn matches_any_str(value: &str, allowed: &[&str]) -> bool {
    allowed.iter().any(|item| cmp::eq(*item, value))
}

pub fn resolve_legacy_stream_source_kind(
    policy: &DesktopOpsPolicy<'_>,
    explicit: Option<RemoteStreamSourceKind>,
    is_browser: bool,
    remote_stream_mode: Option<&str>,
    remote_stream_target_id: Option<&str>,
    is_isolation_standalone: bool,
) -> Result<RemoteStreamSourceKind, &'static str> {
    mux::mux_opt_lazy(
        explicit,
        Ok,
        || {
            let is_desktop = logic::or(
                cmp::eq(remote_stream_mode, Some("desktop")),
                is_desktop_display_target_id(remote_stream_target_id),
            );
            let is_standalone = logic::or(
                is_isolation_standalone,
                cmp::eq(remote_stream_mode, Some("fullscreen-app")),
            );
            eval_rw_flag_decode(
                policy.legacy_source_rows,
                [is_browser, is_desktop, is_standalone],
                SOURCE_KIND_DECODE,
                "LEGACY_STREAM_SOURCE_RULE_ERROR",
                "UNKNOWN_STREAM_SOURCE_KIND",
            )
        },
    )
}

pub fn resolve_target_source_kind(
    policy: &DesktopOpsPolicy<'_>,
    is_display: bool,
    current_group_merged: bool,
    is_browser: bool,
    multi_or_merged: bool,
    is_standalone: bool,
) -> Result<RemoteStreamSourceKind, &'static str> {
    eval_rw_flag_decode(
        policy.target_source_rows,
        [is_display, current_group_merged, is_browser, multi_or_merged, is_standalone],
        SOURCE_KIND_DECODE,
        "TARGET_SOURCE_KIND_RULE_ERROR",
        "UNKNOWN_STREAM_SOURCE_KIND",
    )
}

pub fn resolve_stage_effective_source_kind(
    policy: &DesktopOpsPolicy<'_>,
    explicit: Option<RemoteStreamSourceKind>,
    prefer_browser_target: bool,
    dedicated_stream_mode: Option<&str>,
    prefer_shared_group_restore: bool,
    has_source_persist_key: bool,
) -> Result<RemoteStreamSourceKind, &'static str> {
    mux::mux_opt_lazy(
        explicit,
        Ok,
        || {
            let is_desktop = cmp::eq(dedicated_stream_mode, Some("desktop"));
            let is_any_dedicated = dedicated_stream_mode.is_some();
            let wants_shared = logic::and(prefer_shared_group_restore, !has_source_persist_key);
            eval_rw_flag_decode(
                policy.stage_effective_rows,
                [prefer_browser_target, is_desktop, is_any_dedicated, wants_shared],
                SOURCE_KIND_DECODE,
                "STAGE_EFFECTIVE_SOURCE_RULE_ERROR",
                "UNKNOWN_STREAM_SOURCE_KIND",
            )
        },
    )
}

pub fn normalize_bind_pane_host_mode(mode: BindPaneHostMode) -> &'static str {
    lut::lookup_value(BIND_PANE_HOST_MODE_MAP, &mode)
        .ok()
        .flatten()
        .unwrap_or("fullscreen")
}

pub fn resolve_stage_recovery_banner(phase_class: StageRecoveryPhaseClass, error: &str) -> String {
    let (use_err, fallback) = lut::lookup_value(STAGE_RECOVERY_BANNER_SPECS, &phase_class)
        .ok()
        .flatten()
        .unwrap_or((false, "正在连接默认全屏桌面…"));
    mux::mux2_owned(
        logic::and(use_err, !error.is_empty()),
        error.to_owned(),
        fallback.to_owned(),
    )
}

pub fn clamp_target_corner_menu_position(
    policy: &DesktopOpsPolicy<'_>,
    trigger_right: f64,
    trigger_bottom: f64,
    container_bounds: Option<DesktopRectF64>,
    viewport_width: f64,
    viewport_height: f64,
) -> TargetCornerMenuPosOut {
    let m = policy.stage_edge_margin_px;
    let valid_bounds = container_bounds.filter(|b| b.width > 0.0);
    let c = valid_bounds.unwrap_or(DesktopRectF64 {
        left: 0.0,
        top: 0.0,
        width: viewport_width,
        height: viewport_height,
    });
    let width = (c.width - m * 2.0).min(policy.stage_target_max_width_px).max(0.0);
    let max_height = (viewport_height * policy.stage_target_max_height_ratio)
        .min(c.height - m * 2.0)
        .max(0.0);
    let min_left = c.left + m;
    let max_left = (c.left + c.width - width - m).max(min_left);
    let min_top = c.top + m;
    let max_top = (c.top + c.height - max_height - m).max(min_top);
    TargetCornerMenuPosOut {
        left: (trigger_right - width).max(min_left).min(max_left),
        top: (trigger_bottom + m).max(min_top).min(max_top),
        width,
        max_height,
    }
}

pub fn format_file_hub_target_payload(target_id: &str) -> String {
    let normalized = target_id.trim();
    let is_all = logic::or(
        normalized.is_empty(),
        logic::or(cmp::eq(normalized, "all"), cmp::eq(normalized, "*")),
    );
    mux::mux2_owned(is_all, "all".to_owned(), normalized.to_owned())
}

pub fn resolve_local_desktop_audience_keys(local_host_name: Option<&str>) -> Vec<String> {
    let trimmed = local_host_name.map(str::trim).filter(|s| !s.is_empty());
    let base: Vec<String> = LOCAL_DESKTOP_AUDIENCE_KEYS.iter().map(|s| (*s).to_owned()).collect();
    mux::mux_opt_lazy(
        trimmed,
        |name| {
            let mut out = Vec::with_capacity(base.len() + 1);
            out.push(name.to_owned());
            out.extend(base.clone());
            out
        },
        || base.clone(),
    )
}

pub fn select_file_hub_target_option_indices(target_ids: &[&str]) -> Vec<usize> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    seen.insert("all".to_owned());
    target_ids
        .iter()
        .enumerate()
        .filter_map(|(idx, raw)| {
            let key = raw.trim().to_ascii_lowercase();
            let inserted = mux::mux2_lazy(
                !key.is_empty(),
                (&mut seen, key),
                |(set, k)| set.insert(k),
                |_| false,
            );
            mux::mux2(inserted, Some(idx), None)
        })
        .collect()
}

pub fn resolve_stage_context_menu_action(
    policy: &DesktopOpsPolicy<'_>,
    is_overlay_target: bool,
    is_shift_key: bool,
    has_rendered_media_rect: bool,
    is_inside_rendered_media: bool,
) -> Result<StageContextMenuAction, &'static str> {
    eval_rw_flag_decode(
        policy.context_menu_rows,
        [is_overlay_target, is_shift_key, has_rendered_media_rect, is_inside_rendered_media],
        STAGE_CONTEXT_MENU_DECODE,
        "STAGE_CONTEXT_MENU_RULE_ERROR",
        "UNKNOWN_STAGE_CONTEXT_MENU_ACTION",
    )
}

pub fn is_point_inside_rect(x: f64, y: f64, rect: DesktopRectF64) -> bool {
    logic::and(
        logic::and(rect.width > 0.0, rect.height > 0.0),
        logic::and(
            logic::and(x >= rect.left, x <= rect.left + rect.width),
            logic::and(y >= rect.top, y <= rect.top + rect.height),
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_transport_recovery_heartbeat_input_and_table_swap() {
        assert!(match_sibling_bridge_server(SiblingServerMatchIn {
            server_name: "Studio",
            server_target_host: Some("10.0.0.2"),
            server_relay_host_id: Some("d1"),
            query_daemon_host_id: Some("d1"),
            query_relay_host_id: None,
            query_bridge_host: "",
            query_host_name_lower: "",
        }));
        assert!(is_bridge_file_transfer_message_type("file-download-chunk"));
        assert!(!is_bridge_file_transfer_message_type("pong"));
        assert!(is_bridge_dispatch_message_type("schedule-event"));

        let auth = resolve_bridge_error_recovery(&DEFAULT_DESKTOP_OPS_POLICY, Some("unauthorized"), false).unwrap();
        assert_eq!(auth.disposition, BridgeErrorDisposition::FatalError);
        assert!(auth.close_socket && !auth.schedule_reconnect);

        let biz = resolve_bridge_error_recovery(&DEFAULT_DESKTOP_OPS_POLICY, Some("paste_image_failed"), false).unwrap();
        assert_eq!(biz.disposition, BridgeErrorDisposition::BusinessError);
        assert!(biz.preserve_connected_status && !biz.close_socket);

        let rec = resolve_bridge_error_recovery(&DEFAULT_DESKTOP_OPS_POLICY, Some("network_reset"), false).unwrap();
        assert_eq!(rec.disposition, BridgeErrorDisposition::RecoverableError);
        assert!(rec.schedule_reconnect);

        assert_eq!(
            resolve_bridge_heartbeat_action(&DEFAULT_DESKTOP_OPS_POLICY, true, 5000.0, 1000.0, 3000.0).unwrap(),
            BridgeHeartbeatAction::TimeoutReconnect
        );
        assert_eq!(
            resolve_bridge_input_action(&DEFAULT_DESKTOP_OPS_POLICY, "error", false, true, false, false).unwrap(),
            BridgeInputAction::ReconnectNow
        );

        // Table swap on heartbeat
        const SWAPPED: &[FlagRow<u16, 2>] = &[
            FlagRow { when: [NOT, ANY], out: BridgeHeartbeatAction::Noop as u16 },
            FlagRow { when: [IS, IS], out: BridgeHeartbeatAction::SendPing as u16 },
            FlagRow { when: [IS, NOT], out: BridgeHeartbeatAction::SendPing as u16 },
        ];
        let mut pol = DEFAULT_DESKTOP_OPS_POLICY;
        pol.heartbeat_rows = SWAPPED;
        assert_eq!(
            resolve_bridge_heartbeat_action(&pol, true, 5000.0, 1000.0, 3000.0).unwrap(),
            BridgeHeartbeatAction::SendPing
        );
    }

    #[test]
    fn host_visibility_stream_capability_and_platform_classification() {
        let cls = classify_platform_string(Some("Darwin 24.0"));
        assert!(cls.is_desktop && !cls.is_headless_or_mobile);
        let linux = classify_platform_string(Some("Linux OpenWrt"));
        assert!(linux.is_headless_or_mobile && linux.is_openwrt);
        assert!(is_lite_or_router_name("zterm lite-node"));
        assert!(is_stream_capability_key("codec:hevc"));

        let online = resolve_host_online_status(
            &DEFAULT_DESKTOP_OPS_POLICY,
            HostOnlineIn {
                refresh_status: HostRefreshStatus::Idle,
                is_loopback: false,
                has_relay_presence: true,
                relay_connected: false,
                has_offline_tag: false,
                has_online_tag: true,
                has_directory_online: false,
                directory_is_online: false,
                has_live_sessions: true,
            },
        )
        .unwrap();
        assert!(!online);

        let stream_ok = resolve_host_stream_capability(
            &DEFAULT_DESKTOP_OPS_POLICY,
            HostStreamCapabilityIn {
                is_self_or_loopback: false,
                is_lite_or_router: false,
                has_health_media: false,
                health_media_available: false,
                has_explicit_media_cap: false,
                is_desktop_platform: true,
                is_headless_or_mobile_platform: false,
                has_empty_platform_non_lite: false,
            },
        )
        .unwrap();
        assert!(stream_ok);
        assert!(resolve_host_listing_visibility(&DEFAULT_DESKTOP_OPS_POLICY, true, true).unwrap());
        assert!(!resolve_host_listing_visibility(&DEFAULT_DESKTOP_OPS_POLICY, true, false).unwrap());
    }

    #[test]
    fn virtual_display_drop_screenshot_source_stage_and_context_menu() {
        assert_eq!(parse_virtual_display_dims(Some("app-window:0:display:virtual:1280x800")), Some((1280, 800)));
        assert_eq!(parse_virtual_display_dims(Some("display:virtual:abc")), None);
        assert_eq!(format_virtual_display_title(1280, 800, None), "虚拟屏 (1280×800)");
        assert_eq!(format_virtual_display_title(1280, 800, Some("Editor")), "虚拟屏 1280×800 · Editor");
        assert_eq!(
            resolve_display_target_match_disposition(&DEFAULT_DESKTOP_OPS_POLICY, true, false, true, true, false).unwrap(),
            DisplayTargetMatchDisposition::VirtualSynthesizeSized
        );

        let drop_act = classify_panel_drag_facts(
            &DEFAULT_DESKTOP_OPS_POLICY,
            PanelDropFactsIn {
                has_pane_tab: false,
                has_transfer_item: true,
                transfer_kind: TransferDropKind::File,
                has_image_file: false,
                has_non_image_file: false,
                has_files_type: false,
                has_plain_text: false,
            },
        )
        .unwrap();
        assert_eq!(drop_act, PanelDropAction::DownloadAndPastePath);
        assert_eq!(resolve_panel_drop_label(drop_act, Some("Term")), "松开下载并贴入文件路径到 Term");

        assert_eq!(
            resolve_screenshot_status_message(
                ScreenshotHubPushStatus::Shared,
                true,
                ScreenshotRemoteSyncStatus::Synced,
            ),
            "已入全局中转站并复制（已同步远端）"
        );
        assert_eq!(strip_png_data_url_prefix("data:image/png;base64,AAA"), "AAA");
        assert_eq!(to_png_data_url("AAA"), "data:image/png;base64,AAA");
        let norm = normalize_rect_between(20.0, 30.0, 5.0, 10.0, DesktopRectF64 { left: 0.0, top: 0.0, width: 100.0, height: 100.0 });
        assert_eq!(norm, DesktopRectF64 { left: 5.0, top: 10.0, width: 15.0, height: 20.0 });

        assert!(resolve_stream_source_behavior(RemoteStreamSourceKind::Group).unwrap().allow_tiled_follower_sync);
        assert_eq!(
            resolve_legacy_stream_source_kind(&DEFAULT_DESKTOP_OPS_POLICY, None, false, Some("desktop"), None, false).unwrap(),
            RemoteStreamSourceKind::Fullscreen
        );
        assert_eq!(
            resolve_target_source_kind(&DEFAULT_DESKTOP_OPS_POLICY, false, false, false, false, true).unwrap(),
            RemoteStreamSourceKind::Standalone
        );
        assert_eq!(normalize_bind_pane_host_mode(BindPaneHostMode::Web), "browser");
        assert_eq!(resolve_stage_recovery_banner(StageRecoveryPhaseClass::Error, "boom"), "boom");
        let pos = clamp_target_corner_menu_position(&DEFAULT_DESKTOP_OPS_POLICY, 900.0, 40.0, None, 1000.0, 800.0);
        assert_eq!(pos.width, 320.0);
        assert_eq!(format_file_hub_target_payload("*"), "all");
        assert_eq!(select_file_hub_target_option_indices(&["all", "dev1", "DEV1", "", "dev2"]), vec![1, 4]);
        assert_eq!(resolve_local_desktop_audience_keys(Some("Studio"))[0], "Studio");

        assert_eq!(
            resolve_stage_context_menu_action(&DEFAULT_DESKTOP_OPS_POLICY, false, false, true, true).unwrap(),
            StageContextMenuAction::RemotePassthrough
        );
        assert!(is_point_inside_rect(10.0, 10.0, DesktopRectF64 { left: 0.0, top: 0.0, width: 20.0, height: 20.0 }));
    }
}
