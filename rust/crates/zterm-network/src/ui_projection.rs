// @chip:circuit-pure
//! Pure declarative UI projection chips (`ui_projection.*`).
//!
//! Migrated from `packages/shared/src/fsm/ui-projection-tables.ts`.
//! Zero IO: OTA button, network route, stream lifecycle, viewport zoom, file
//! transfer, transport session status and session runtime capability views
//! evaluate through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const LABEL_IDLE: u8 = 0;
const LABEL_CHECKING: u8 = 1;
const LABEL_UP_TO_DATE: u8 = 2;
const LABEL_UPDATE_AVAILABLE: u8 = 3;
const LABEL_DOWNLOADING: u8 = 4;
const LABEL_VERIFYING: u8 = 5;
const LABEL_INSTALLING: u8 = 6;
const LABEL_RESTARTING: u8 = 7;
const LABEL_ERROR: u8 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionOtaButtonRule {
    pub state: &'static str,
    pub tone: &'static str,
    pub action: &'static str,
    pub label_kind: u8,
}

// @table:decisions object=UiProjectionOtaButton module=zterm_network
pub const UI_PROJECTION_OTA_BUTTON_RULES: &[UiProjectionOtaButtonRule] = &[
    UiProjectionOtaButtonRule { state: "IDLE", tone: "neutral", action: "check", label_kind: LABEL_IDLE },
    UiProjectionOtaButtonRule { state: "CHECKING", tone: "info", action: "none", label_kind: LABEL_CHECKING },
    UiProjectionOtaButtonRule { state: "UP_TO_DATE", tone: "success", action: "check", label_kind: LABEL_UP_TO_DATE },
    UiProjectionOtaButtonRule { state: "UPDATE_AVAILABLE", tone: "info", action: "downloadAndInstall", label_kind: LABEL_UPDATE_AVAILABLE },
    UiProjectionOtaButtonRule { state: "DOWNLOADING", tone: "info", action: "none", label_kind: LABEL_DOWNLOADING },
    UiProjectionOtaButtonRule { state: "VERIFYING_AND_EXTRACTING", tone: "info", action: "none", label_kind: LABEL_VERIFYING },
    UiProjectionOtaButtonRule { state: "INSTALLING", tone: "info", action: "none", label_kind: LABEL_INSTALLING },
    UiProjectionOtaButtonRule { state: "RESTARTING", tone: "info", action: "none", label_kind: LABEL_RESTARTING },
    UiProjectionOtaButtonRule { state: "ERROR", tone: "danger", action: "check", label_kind: LABEL_ERROR },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionNetworkRouteRule {
    pub state: &'static str,
    pub badge_label: &'static str,
    pub tone: &'static str,
}

// @table:decisions object=UiProjectionNetworkRoute module=zterm_network
pub const UI_PROJECTION_NETWORK_ROUTE_RULES: &[UiProjectionNetworkRouteRule] = &[
    UiProjectionNetworkRouteRule { state: "IDLE", badge_label: "未连接", tone: "neutral" },
    UiProjectionNetworkRouteRule { state: "PROBING_DIRECT_FIRST", badge_label: "优先直连探测中", tone: "info" },
    UiProjectionNetworkRouteRule { state: "CONNECTED_DIRECT", badge_label: "直连 / 局域网", tone: "success" },
    UiProjectionNetworkRouteRule { state: "DEGRADED_OBSERVING", badge_label: "链路波动观察中", tone: "warning" },
    UiProjectionNetworkRouteRule { state: "FALLBACK_RELAY", badge_label: "Relay 兜底（30s 自动回切）", tone: "warning" },
    UiProjectionNetworkRouteRule { state: "RECOVERY_PROBING", badge_label: "自动回切直连中", tone: "info" },
    UiProjectionNetworkRouteRule { state: "POST_SWITCH_VERIFY", badge_label: "切后质量验证中", tone: "info" },
    UiProjectionNetworkRouteRule { state: "MANUAL_LOCKED", badge_label: "手动锁定通道", tone: "neutral" },
    UiProjectionNetworkRouteRule { state: "FAILED_EXHAUSTED", badge_label: "连接失败", tone: "danger" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionStreamLifecycleRule {
    pub state: &'static str,
    pub status_label: &'static str,
    pub tone: &'static str,
}

// @table:decisions object=UiProjectionStreamLifecycle module=zterm_network
pub const UI_PROJECTION_STREAM_LIFECYCLE_RULES: &[UiProjectionStreamLifecycleRule] = &[
    UiProjectionStreamLifecycleRule { state: "IDLE", status_label: "未开始串流", tone: "neutral" },
    UiProjectionStreamLifecycleRule { state: "LOADING_TARGETS", status_label: "读取可串流窗口…", tone: "info" },
    UiProjectionStreamLifecycleRule { state: "CONNECTING", status_label: "正在建立串流…", tone: "info" },
    UiProjectionStreamLifecycleRule { state: "AWAITING_FIRST_FRAME", status_label: "等待首帧画面…", tone: "info" },
    UiProjectionStreamLifecycleRule { state: "STREAMING", status_label: "串流中", tone: "success" },
    UiProjectionStreamLifecycleRule { state: "SWITCHING_TARGET", status_label: "切换窗口中…", tone: "info" },
    UiProjectionStreamLifecycleRule { state: "STOPPING", status_label: "正在停止…", tone: "neutral" },
    UiProjectionStreamLifecycleRule { state: "CLEANUP_PENDING", status_label: "等待远端释放资源…", tone: "warning" },
    UiProjectionStreamLifecycleRule { state: "OCCUPIED", status_label: "已被其他设备占用", tone: "warning" },
    UiProjectionStreamLifecycleRule { state: "ERROR", status_label: "串流异常", tone: "danger" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionViewportZoomRule {
    pub state: &'static str,
    pub mode_label: &'static str,
}

// @table:decisions object=UiProjectionViewportZoom module=zterm_network
pub const UI_PROJECTION_VIEWPORT_ZOOM_RULES: &[UiProjectionViewportZoomRule] = &[
    UiProjectionViewportZoomRule { state: "FIT_WIDTH_CENTERED", mode_label: "适应（完整宽度）" },
    UiProjectionViewportZoomRule { state: "FILL_CONTAINER", mode_label: "铺满容器" },
    UiProjectionViewportZoomRule { state: "ZOOMED_INTERACTIVE", mode_label: "缩放浏览" },
    UiProjectionViewportZoomRule { state: "IME_LIFTED", mode_label: "输入法避让" },
    UiProjectionViewportZoomRule { state: "PIP_LOCKED", mode_label: "画中画锁定" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionFileTransferRule {
    pub state: &'static str,
    pub status_label: &'static str,
    pub tone: &'static str,
}

// @table:decisions object=UiProjectionFileTransfer module=zterm_network
pub const UI_PROJECTION_FILE_TRANSFER_RULES: &[UiProjectionFileTransferRule] = &[
    UiProjectionFileTransferRule { state: "IDLE", status_label: "等待开始", tone: "neutral" },
    UiProjectionFileTransferRule { state: "TRANSFERRING", status_label: "传输中", tone: "info" },
    UiProjectionFileTransferRule { state: "PAUSED", status_label: "已暂停", tone: "warning" },
    UiProjectionFileTransferRule { state: "SAVING", status_label: "落盘校验中", tone: "info" },
    UiProjectionFileTransferRule { state: "DONE", status_label: "已完成", tone: "success" },
    UiProjectionFileTransferRule { state: "CANCELLED", status_label: "已取消", tone: "neutral" },
    UiProjectionFileTransferRule { state: "ERROR", status_label: "传输失败", tone: "danger" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionTransportSessionStatusRule {
    pub status: &'static str,
    pub label: &'static str,
    pub tone: &'static str,
}

// @table:decisions object=UiProjectionTransportSessionStatus module=zterm_network
pub const UI_PROJECTION_TRANSPORT_SESSION_STATUS_RULES: &[UiProjectionTransportSessionStatusRule] = &[
    UiProjectionTransportSessionStatusRule { status: "idle", label: "idle", tone: "neutral" },
    UiProjectionTransportSessionStatusRule { status: "connecting", label: "connecting", tone: "info" },
    UiProjectionTransportSessionStatusRule { status: "connected", label: "connected", tone: "success" },
    UiProjectionTransportSessionStatusRule { status: "error", label: "error", tone: "danger" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UiProjectionSessionRuntimeCapabilityRule {
    pub state: &'static str,
    pub can_sync_buffer_over_transport: bool,
    pub is_open_entry: bool,
    pub can_send_connected_control: bool,
    pub tui_connection_state: &'static str,
}

// @table:decisions object=UiProjectionSessionRuntimeCapability module=zterm_network
pub const UI_PROJECTION_SESSION_RUNTIME_CAPABILITY_RULES: &[UiProjectionSessionRuntimeCapabilityRule] = &[
    UiProjectionSessionRuntimeCapabilityRule { state: "connected", can_sync_buffer_over_transport: true, is_open_entry: true, can_send_connected_control: true, tui_connection_state: "connected" },
    UiProjectionSessionRuntimeCapabilityRule { state: "connecting", can_sync_buffer_over_transport: true, is_open_entry: true, can_send_connected_control: false, tui_connection_state: "connecting" },
    UiProjectionSessionRuntimeCapabilityRule { state: "reconnecting", can_sync_buffer_over_transport: true, is_open_entry: true, can_send_connected_control: false, tui_connection_state: "disconnected" },
    UiProjectionSessionRuntimeCapabilityRule { state: "idle", can_sync_buffer_over_transport: false, is_open_entry: true, can_send_connected_control: false, tui_connection_state: "disconnected" },
    UiProjectionSessionRuntimeCapabilityRule { state: "disconnected", can_sync_buffer_over_transport: false, is_open_entry: true, can_send_connected_control: false, tui_connection_state: "disconnected" },
    UiProjectionSessionRuntimeCapabilityRule { state: "error", can_sync_buffer_over_transport: false, is_open_entry: true, can_send_connected_control: false, tui_connection_state: "disconnected" },
    UiProjectionSessionRuntimeCapabilityRule { state: "closed", can_sync_buffer_over_transport: false, is_open_entry: false, can_send_connected_control: false, tui_connection_state: "disconnected" },
];

const SESSION_RUNTIME_FALLBACK: UiProjectionSessionRuntimeCapabilityRule =
    UiProjectionSessionRuntimeCapabilityRule {
        state: "",
        can_sync_buffer_over_transport: false,
        is_open_entry: false,
        can_send_connected_control: false,
        tui_connection_state: "disconnected",
    };

#[derive(Debug, Clone, Copy)]
pub struct UiProjectionColdPolicy {
    pub ota_button: &'static [UiProjectionOtaButtonRule],
    pub network_route: &'static [UiProjectionNetworkRouteRule],
    pub stream_lifecycle: &'static [UiProjectionStreamLifecycleRule],
    pub viewport_zoom: &'static [UiProjectionViewportZoomRule],
    pub file_transfer: &'static [UiProjectionFileTransferRule],
    pub transport_session_status: &'static [UiProjectionTransportSessionStatusRule],
    pub session_runtime_capability: &'static [UiProjectionSessionRuntimeCapabilityRule],
}

pub const DEFAULT_UI_PROJECTION_COLD_POLICY: UiProjectionColdPolicy = UiProjectionColdPolicy {
    ota_button: UI_PROJECTION_OTA_BUTTON_RULES,
    network_route: UI_PROJECTION_NETWORK_ROUTE_RULES,
    stream_lifecycle: UI_PROJECTION_STREAM_LIFECYCLE_RULES,
    viewport_zoom: UI_PROJECTION_VIEWPORT_ZOOM_RULES,
    file_transfer: UI_PROJECTION_FILE_TRANSFER_RULES,
    transport_session_status: UI_PROJECTION_TRANSPORT_SESSION_STATUS_RULES,
    session_runtime_capability: UI_PROJECTION_SESSION_RUNTIME_CAPABILITY_RULES,
};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct UiProjectionEnabledOpInput {
    pub op: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionOtaButtonRequest {
    pub state: String,
    pub current_version: String,
    #[serde(default)]
    pub available_version: Option<String>,
    #[serde(default)]
    pub download_percent: f64,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub progress_label: Option<String>,
    #[serde(default)]
    pub ops: Vec<UiProjectionEnabledOpInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionOtaButtonOutcome {
    pub label: String,
    pub tone: String,
    pub disabled: bool,
    pub action: String,
    pub tooltip: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionNetworkRouteRequest {
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionNetworkRouteOutcome {
    pub badge_label: String,
    pub tone: String,
    pub is_fallback_relay: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionStreamLifecycleRequest {
    pub state: String,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub ops: Vec<UiProjectionEnabledOpInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionStreamLifecycleOutcome {
    pub status_label: String,
    pub tone: String,
    pub show_retry_button: bool,
    pub show_takeover_button: bool,
    pub show_stop_button: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionViewportZoomRequest {
    pub state: String,
    #[serde(default)]
    pub ops: Vec<UiProjectionEnabledOpInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionViewportZoomOutcome {
    pub mode_label: String,
    pub can_pan: bool,
    pub can_reset_zoom: bool,
    pub can_switch_mode: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionFileTransferRequest {
    pub state: String,
    #[serde(default)]
    pub ops: Vec<UiProjectionEnabledOpInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionFileTransferOutcome {
    pub status_label: String,
    pub tone: String,
    pub can_pause: bool,
    pub can_resume: bool,
    pub can_retry: bool,
    pub can_cancel: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionTransportSessionStatusRequest {
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiProjectionTransportSessionStatusOutcome {
    pub label: String,
    pub tone: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionSessionRuntimeCapabilityRequest {
    #[serde(default)]
    pub state: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProjectionSessionRuntimeCapabilityOutcome {
    pub can_sync_buffer_over_transport: bool,
    pub is_open_entry: bool,
    pub can_send_connected_control: bool,
    pub tui_connection_state: String,
}

fn op_enabled(ops: &[UiProjectionEnabledOpInput], name: &str) -> bool {
    ops.iter()
        .any(|entry| logic::and(entry.enabled, cmp::eq(entry.op.as_str(), name)))
}

fn ota_label(kind: u8, request: &UiProjectionOtaButtonRequest) -> String {
    let has_version = logic::not(cmp::eq(request.current_version.as_str(), ""));
    let progress = request
        .progress_label
        .as_deref()
        .filter(|text| !text.is_empty());
    let available = request.available_version.clone().unwrap_or_default();
    mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux2_lazy((kind == LABEL_IDLE), (), |_| Some( {
            mux::mux2_owned(
                has_version,
                format!("检查更新 v{}", request.current_version),
                "检查更新".to_string(),
            )
        }), |_| None)
        .or(mux::mux2_lazy((kind == LABEL_CHECKING), (), |_| Some( "检查中…".to_string()), |_| None)), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_UP_TO_DATE), (), |_| Some( {
                mux::mux2_owned(
                    has_version,
                    format!("✓ v{} 最新", request.current_version),
                    "✓ 已是最新".to_string(),
                )
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_UPDATE_AVAILABLE), (), |_| Some( format!("⬆ 升级 {available}").trim().to_string()), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_DOWNLOADING), (), |_| Some( {
                mux::mux2_owned(
                    progress.is_some(),
                    progress.unwrap_or_default().to_string(),
                    format!("下载中 {}%", request.download_percent),
                )
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_VERIFYING), (), |_| Some( {
                mux::mux2_owned(
                    progress.is_some(),
                    progress.unwrap_or_default().to_string(),
                    "解压校验中…".to_string(),
                )
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_INSTALLING), (), |_| Some( {
                mux::mux2_owned(
                    progress.is_some(),
                    progress.unwrap_or_default().to_string(),
                    "安装中…".to_string(),
                )
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_RESTARTING), (), |_| Some( {
                mux::mux2_owned(
                    progress.is_some(),
                    progress.unwrap_or_default().to_string(),
                    "正在自动重启…".to_string(),
                )
            }), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy((kind == LABEL_ERROR), (), |_| Some( {
                mux::mux2_owned(
                    has_version,
                    format!("重试更新 v{}", request.current_version),
                    "重试检查更新".to_string(),
                )
            }), |_| None)
        })
        .unwrap_or_default()
}

fn chip_prepare_ota_button(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionOtaButtonRequest,
) -> Result<UiProjectionOtaButtonRequest, String> {
    Ok(request)
}

fn chip_decide_ota_button(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionOtaButtonRequest,
) -> Result<UiProjectionOtaButtonOutcome, String> {
    let rule = lut::lookup_unique(
        cold.ota_button,
        |row| cmp::eq(row.state, request.state.as_str()),
    )
    .map_err(str::to_string)?;
    let action_enabled = op_enabled(&request.ops, rule.action);
    let disabled = logic::or(
        cmp::eq(rule.action, "none"),
        logic::not(action_enabled),
    );
    let action = mux::mux2(disabled, "none", rule.action).to_string();
    let tooltip = request
        .error_message
        .as_deref()
        .filter(|text| !text.is_empty())
        .unwrap_or("检查并安装客户端更新")
        .to_string();
    Ok(UiProjectionOtaButtonOutcome {
        label: ota_label(rule.label_kind, &request),
        tone: rule.tone.to_string(),
        disabled,
        action,
        tooltip,
    })
}

#[compile_chips(typed)]
pub fn ui_projection_ota_button_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionOtaButtonRequest,
    UiProjectionOtaButtonOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.ota_button",
        "ui_projection_ota_button_request",
        "ui_projection_ota_button_outcome",
        [
            Chip::new(
                "prepare_ui_projection_ota_button",
                "ui_projection_ota_button_request",
                "ui_projection_ota_button_facts",
                Effect::Pure,
                chip_prepare_ota_button,
            ),
            Chip::new(
                "decide_ui_projection_ota_button",
                "ui_projection_ota_button_facts",
                "ui_projection_ota_button_outcome",
                Effect::Pure,
                chip_decide_ota_button,
            ),
        ],
    )
}

fn chip_prepare_network_route(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionNetworkRouteRequest,
) -> Result<UiProjectionNetworkRouteRequest, String> {
    Ok(request)
}

fn chip_decide_network_route(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionNetworkRouteRequest,
) -> Result<UiProjectionNetworkRouteOutcome, String> {
    let rule = lut::lookup_unique(
        cold.network_route,
        |row| cmp::eq(row.state, request.state.as_str()),
    )
    .map_err(str::to_string)?;
    Ok(UiProjectionNetworkRouteOutcome {
        badge_label: rule.badge_label.to_string(),
        tone: rule.tone.to_string(),
        is_fallback_relay: cmp::eq(request.state.as_str(), "FALLBACK_RELAY"),
    })
}

#[compile_chips(typed)]
pub fn ui_projection_network_route_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionNetworkRouteRequest,
    UiProjectionNetworkRouteOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.network_route",
        "ui_projection_network_route_request",
        "ui_projection_network_route_outcome",
        [
            Chip::new(
                "prepare_ui_projection_network_route",
                "ui_projection_network_route_request",
                "ui_projection_network_route_facts",
                Effect::Pure,
                chip_prepare_network_route,
            ),
            Chip::new(
                "decide_ui_projection_network_route",
                "ui_projection_network_route_facts",
                "ui_projection_network_route_outcome",
                Effect::Pure,
                chip_decide_network_route,
            ),
        ],
    )
}

fn chip_prepare_stream_lifecycle(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionStreamLifecycleRequest,
) -> Result<UiProjectionStreamLifecycleRequest, String> {
    Ok(request)
}

fn chip_decide_stream_lifecycle(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionStreamLifecycleRequest,
) -> Result<UiProjectionStreamLifecycleOutcome, String> {
    let rule = lut::lookup_unique(
        cold.stream_lifecycle,
        |row| cmp::eq(row.state, request.state.as_str()),
    )
    .map_err(str::to_string)?;
    let error_state = logic::or(
        cmp::eq(request.state.as_str(), "ERROR"),
        cmp::eq(request.state.as_str(), "OCCUPIED"),
    );
    let error_message = request
        .error_message
        .as_deref()
        .filter(|text| !text.is_empty());
    let status_label = mux::mux2_owned(
        logic::and(error_state, error_message.is_some()),
        error_message.unwrap_or_default().to_string(),
        rule.status_label.to_string(),
    );
    Ok(UiProjectionStreamLifecycleOutcome {
        status_label,
        tone: rule.tone.to_string(),
        show_retry_button: op_enabled(&request.ops, "retry"),
        show_takeover_button: op_enabled(&request.ops, "takeover"),
        show_stop_button: op_enabled(&request.ops, "stopStream"),
    })
}

#[compile_chips(typed)]
pub fn ui_projection_stream_lifecycle_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionStreamLifecycleRequest,
    UiProjectionStreamLifecycleOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.stream_lifecycle",
        "ui_projection_stream_lifecycle_request",
        "ui_projection_stream_lifecycle_outcome",
        [
            Chip::new(
                "prepare_ui_projection_stream_lifecycle",
                "ui_projection_stream_lifecycle_request",
                "ui_projection_stream_lifecycle_facts",
                Effect::Pure,
                chip_prepare_stream_lifecycle,
            ),
            Chip::new(
                "decide_ui_projection_stream_lifecycle",
                "ui_projection_stream_lifecycle_facts",
                "ui_projection_stream_lifecycle_outcome",
                Effect::Pure,
                chip_decide_stream_lifecycle,
            ),
        ],
    )
}

fn chip_prepare_viewport_zoom(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionViewportZoomRequest,
) -> Result<UiProjectionViewportZoomRequest, String> {
    Ok(request)
}

fn chip_decide_viewport_zoom(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionViewportZoomRequest,
) -> Result<UiProjectionViewportZoomOutcome, String> {
    let rule = lut::lookup_unique(
        cold.viewport_zoom,
        |row| cmp::eq(row.state, request.state.as_str()),
    )
    .map_err(str::to_string)?;
    Ok(UiProjectionViewportZoomOutcome {
        mode_label: rule.mode_label.to_string(),
        can_pan: op_enabled(&request.ops, "pan"),
        can_reset_zoom: op_enabled(&request.ops, "resetZoom"),
        can_switch_mode: op_enabled(&request.ops, "switchDisplayMode"),
    })
}

#[compile_chips(typed)]
pub fn ui_projection_viewport_zoom_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionViewportZoomRequest,
    UiProjectionViewportZoomOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.viewport_zoom",
        "ui_projection_viewport_zoom_request",
        "ui_projection_viewport_zoom_outcome",
        [
            Chip::new(
                "prepare_ui_projection_viewport_zoom",
                "ui_projection_viewport_zoom_request",
                "ui_projection_viewport_zoom_facts",
                Effect::Pure,
                chip_prepare_viewport_zoom,
            ),
            Chip::new(
                "decide_ui_projection_viewport_zoom",
                "ui_projection_viewport_zoom_facts",
                "ui_projection_viewport_zoom_outcome",
                Effect::Pure,
                chip_decide_viewport_zoom,
            ),
        ],
    )
}

fn chip_prepare_file_transfer(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionFileTransferRequest,
) -> Result<UiProjectionFileTransferRequest, String> {
    Ok(request)
}

fn chip_decide_file_transfer(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionFileTransferRequest,
) -> Result<UiProjectionFileTransferOutcome, String> {
    let rule = lut::lookup_unique(
        cold.file_transfer,
        |row| cmp::eq(row.state, request.state.as_str()),
    )
    .map_err(str::to_string)?;
    Ok(UiProjectionFileTransferOutcome {
        status_label: rule.status_label.to_string(),
        tone: rule.tone.to_string(),
        can_pause: op_enabled(&request.ops, "pause"),
        can_resume: op_enabled(&request.ops, "resume"),
        can_retry: op_enabled(&request.ops, "retry"),
        can_cancel: op_enabled(&request.ops, "cancel"),
    })
}

#[compile_chips(typed)]
pub fn ui_projection_file_transfer_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionFileTransferRequest,
    UiProjectionFileTransferOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.file_transfer",
        "ui_projection_file_transfer_request",
        "ui_projection_file_transfer_outcome",
        [
            Chip::new(
                "prepare_ui_projection_file_transfer",
                "ui_projection_file_transfer_request",
                "ui_projection_file_transfer_facts",
                Effect::Pure,
                chip_prepare_file_transfer,
            ),
            Chip::new(
                "decide_ui_projection_file_transfer",
                "ui_projection_file_transfer_facts",
                "ui_projection_file_transfer_outcome",
                Effect::Pure,
                chip_decide_file_transfer,
            ),
        ],
    )
}

fn chip_prepare_transport_session_status(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionTransportSessionStatusRequest,
) -> Result<UiProjectionTransportSessionStatusRequest, String> {
    Ok(request)
}

fn chip_decide_transport_session_status(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionTransportSessionStatusRequest,
) -> Result<UiProjectionTransportSessionStatusOutcome, String> {
    let rule = lut::lookup_unique(
        cold.transport_session_status,
        |row| cmp::eq(row.status, request.status.as_str()),
    )
    .map_err(str::to_string)?;
    Ok(UiProjectionTransportSessionStatusOutcome {
        label: rule.label.to_string(),
        tone: rule.tone.to_string(),
    })
}

#[compile_chips(typed)]
pub fn ui_projection_transport_session_status_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionTransportSessionStatusRequest,
    UiProjectionTransportSessionStatusOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.transport_session_status",
        "ui_projection_transport_session_status_request",
        "ui_projection_transport_session_status_outcome",
        [
            Chip::new(
                "prepare_ui_projection_transport_session_status",
                "ui_projection_transport_session_status_request",
                "ui_projection_transport_session_status_facts",
                Effect::Pure,
                chip_prepare_transport_session_status,
            ),
            Chip::new(
                "decide_ui_projection_transport_session_status",
                "ui_projection_transport_session_status_facts",
                "ui_projection_transport_session_status_outcome",
                Effect::Pure,
                chip_decide_transport_session_status,
            ),
        ],
    )
}

fn chip_prepare_session_runtime_capability(
    _cold: &UiProjectionColdPolicy,
    request: UiProjectionSessionRuntimeCapabilityRequest,
) -> Result<UiProjectionSessionRuntimeCapabilityRequest, String> {
    Ok(request)
}

fn chip_decide_session_runtime_capability(
    cold: &UiProjectionColdPolicy,
    request: UiProjectionSessionRuntimeCapabilityRequest,
) -> Result<UiProjectionSessionRuntimeCapabilityOutcome, String> {
    let state = request.state.as_deref().unwrap_or("");
    let rule = lut::lookup_unique(
        cold.session_runtime_capability,
        |row| cmp::eq(row.state, state),
    )
    .unwrap_or(&SESSION_RUNTIME_FALLBACK);
    Ok(UiProjectionSessionRuntimeCapabilityOutcome {
        can_sync_buffer_over_transport: rule.can_sync_buffer_over_transport,
        is_open_entry: rule.is_open_entry,
        can_send_connected_control: rule.can_send_connected_control,
        tui_connection_state: rule.tui_connection_state.to_string(),
    })
}

#[compile_chips(typed)]
pub fn ui_projection_session_runtime_capability_chips() -> impl CompositeChip<
    UiProjectionColdPolicy,
    UiProjectionSessionRuntimeCapabilityRequest,
    UiProjectionSessionRuntimeCapabilityOutcome,
> {
    StaticChain::bind_chips(
        "ui_projection.session_runtime_capability",
        "ui_projection_session_runtime_capability_request",
        "ui_projection_session_runtime_capability_outcome",
        [
            Chip::new(
                "prepare_ui_projection_session_runtime_capability",
                "ui_projection_session_runtime_capability_request",
                "ui_projection_session_runtime_capability_facts",
                Effect::Pure,
                chip_prepare_session_runtime_capability,
            ),
            Chip::new(
                "decide_ui_projection_session_runtime_capability",
                "ui_projection_session_runtime_capability_facts",
                "ui_projection_session_runtime_capability_outcome",
                Effect::Pure,
                chip_decide_session_runtime_capability,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op(name: &str, enabled: bool) -> UiProjectionEnabledOpInput {
        UiProjectionEnabledOpInput {
            op: name.to_string(),
            enabled,
        }
    }

    #[test]
    fn projects_ota_button_label_tone_and_enabled_action() {
        let initial = UiProjectionOtaButtonRequest {
            state: "IDLE".to_string(),
            current_version: "0.1.0.51".to_string(),
            available_version: None,
            download_percent: 0.0,
            error_message: None,
            progress_label: None,
            ops: vec![op("check", true)],
        };
        let view = ui_projection_ota_button_chips()
            .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, initial)
            .unwrap();
        assert_eq!(view.label, "检查更新 v0.1.0.51");
        assert_eq!(view.action, "check");
        assert_eq!(view.tone, "neutral");
        assert!(!view.disabled);

        let available = UiProjectionOtaButtonRequest {
            state: "UPDATE_AVAILABLE".to_string(),
            current_version: "0.1.0.51".to_string(),
            available_version: Some("0.1.0.52".to_string()),
            download_percent: 0.0,
            error_message: None,
            progress_label: None,
            ops: vec![op("downloadAndInstall", true)],
        };
        let update = ui_projection_ota_button_chips()
            .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, available)
            .unwrap();
        assert_eq!(update.label, "⬆ 升级 0.1.0.52");
        assert_eq!(update.action, "downloadAndInstall");
        assert_eq!(update.tone, "info");

        let checking = UiProjectionOtaButtonRequest {
            state: "CHECKING".to_string(),
            current_version: "0.1.0.51".to_string(),
            available_version: None,
            download_percent: 0.0,
            error_message: None,
            progress_label: None,
            ops: vec![op("check", true)],
        };
        let busy = ui_projection_ota_button_chips()
            .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, checking)
            .unwrap();
        assert_eq!(busy.label, "检查中…");
        assert!(busy.disabled);
        assert_eq!(busy.action, "none");
    }

    #[test]
    fn projects_route_stream_viewport_and_file_transfer_views() {
        let route = ui_projection_network_route_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionNetworkRouteRequest {
                    state: "FALLBACK_RELAY".to_string(),
                },
            )
            .unwrap();
        assert!(route.is_fallback_relay);
        assert_eq!(route.badge_label, "Relay 兜底（30s 自动回切）");

        let stream = ui_projection_stream_lifecycle_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionStreamLifecycleRequest {
                    state: "OCCUPIED".to_string(),
                    error_message: Some("busy".to_string()),
                    ops: vec![op("takeover", true), op("retry", false)],
                },
            )
            .unwrap();
        assert_eq!(stream.status_label, "busy");
        assert!(stream.show_takeover_button);
        assert!(!stream.show_retry_button);

        let viewport = ui_projection_viewport_zoom_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionViewportZoomRequest {
                    state: "ZOOMED_INTERACTIVE".to_string(),
                    ops: vec![op("pan", true), op("resetZoom", true)],
                },
            )
            .unwrap();
        assert_eq!(viewport.mode_label, "缩放浏览");
        assert!(viewport.can_pan);
        assert!(viewport.can_reset_zoom);
        assert!(!viewport.can_switch_mode);

        let transfer = ui_projection_file_transfer_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionFileTransferRequest {
                    state: "PAUSED".to_string(),
                    ops: vec![op("resume", true)],
                },
            )
            .unwrap();
        assert_eq!(transfer.status_label, "已暂停");
        assert_eq!(transfer.tone, "warning");
        assert!(transfer.can_resume);
        assert!(!transfer.can_retry);
    }

    #[test]
    fn projects_transport_status_and_session_runtime_capabilities() {
        let status = ui_projection_transport_session_status_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionTransportSessionStatusRequest {
                    status: "connected".to_string(),
                },
            )
            .unwrap();
        assert_eq!(status.label, "connected");
        assert_eq!(status.tone, "success");

        let connected = ui_projection_session_runtime_capability_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionSessionRuntimeCapabilityRequest {
                    state: Some("connected".to_string()),
                },
            )
            .unwrap();
        assert!(connected.can_sync_buffer_over_transport);
        assert!(connected.is_open_entry);
        assert!(connected.can_send_connected_control);
        assert_eq!(connected.tui_connection_state, "connected");

        let missing = ui_projection_session_runtime_capability_chips()
            .run(
                &DEFAULT_UI_PROJECTION_COLD_POLICY,
                UiProjectionSessionRuntimeCapabilityRequest { state: None },
            )
            .unwrap();
        assert!(!missing.can_sync_buffer_over_transport);
        assert!(!missing.is_open_entry);
        assert!(!missing.can_send_connected_control);
        assert_eq!(missing.tui_connection_state, "disconnected");
    }
}