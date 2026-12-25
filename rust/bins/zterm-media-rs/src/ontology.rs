//! Authoritative V1 Media Service Ontology, Scoped Populations, WS Permissions,
//! and Compiled `CompositeChip` (`#[compile_chips(typed)]`) Stream Admission Pipeline (`media.stream.admit`).
use appsdk_table_engine as table_engine;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{
    BoundRelation, Chip, CompositeChip, Effect, ObjectRule, Ontology, Ownership, RelationRule,
    StaticChain,
};
use serde_json::{json, Value};
use std::sync::OnceLock;
// @table:objects module=zterm_media_rs
pub const OBJECTS: &[ObjectRule] = &[
    ObjectRule::new("MediaHost", "hostId", "zterm-media-rs::AppState", "/api/status", "media", false),
    ObjectRule::new("WsUpgradeAuth", "upgradeId", "ontology::WS_UPGRADE_AUTH_RULES", "/api/status", "ontology", false),
    ObjectRule::new("DesktopStage", "stageId", "virtual_stage::DesktopStageManager", "/api/status#desktopStage", "virtual_stage", true),
    ObjectRule::new("VirtualDisplay", "displayId", "virtual_display::Admission", "/api/targets", "virtual_display", true),
    ObjectRule::new("HardwareEncoder", "encoderKey", "encoder_pool::shared_encoders", "/api/status#activeEncoders", "encoder_pool", true),
    ObjectRule::new("StreamSubscription", "streamId", "AppState::active_streams", "/api/status#activeStreams", "stream_start", true),
    ObjectRule::new("StreamPlacement", "placementId", "virtual_stage::StreamPlacement", "/api/status#desktopStage", "virtual_stage", false),
    ObjectRule::new("RequestedSurface", "surfaceId", "virtual_stage::RequestedSurface", "/api/status#desktopStage", "virtual_stage", false),
    ObjectRule::new("LiveCell", "cellId", "virtual_stage::LiveCell", "/api/status#desktopStage", "virtual_stage", true),
    ObjectRule::new("EncoderAdmission", "encoderKey", "encoder_pool::EncoderAdmission", "/api/status#activeEncoders", "encoder_pool", false),
    ObjectRule::new("EncodingTier", "tierId", "encoder_pool::EncodingTier", "/api/status#activeEncoders", "encoder_pool", false),
    ObjectRule::new("EncoderLifecycle", "encoderKey", "encoder_fsm::EncoderLifecycle", "/api/status#activeEncoders", "encoder_fsm", true),
    ObjectRule::new("EncoderRuntimeRecoveryPolicy", "encoderKey", "zterm_media_rs::encoder_recovery_policy::ENCODER_RECOVERY_POLICY_RULES", "/api/status#activeEncoders", "encoder_recovery_policy", false),
    ObjectRule::new("WebRtcPumpWriteTimeoutPolicy", "id", "zterm_webrtc::pump_policy::WRITE_SAMPLE_TIMEOUT_POLICY_RULES", "/api/status#activeStreams", "zterm_webrtc", false),
    ObjectRule::new("StageCapacity", "stageId", "stage_fsm::StageCapacity", "/api/status#desktopStage", "stage_fsm", true),
    ObjectRule::new("MacDisplayCaptureWakePolicy", "displayId", "zterm_capture_vt::WakePolicy", "/api/targets", "zterm-capture-vt", false),
    ObjectRule::new("MacWindowCaptureFilterPolicy", "windowId", "zterm_capture_vt::MAC_WINDOW_CAPTURE_FILTER_DECISION_SPEC", "/api/targets", "zterm-capture-vt", false),
    ObjectRule::new("VideoToolboxRateControlPolicy", "encoderKey", "zterm_capture_vt::VT_RATE_CONTROL_RULES", "/api/status#activeEncoders", "zterm-capture-vt", false),
    ObjectRule::new("VideoQos", "streamId", "zterm_network::qos_fsm", "/api/status#activeStreams", "zterm_network", true),
    ObjectRule::new("NetworkPolicyProfile", "policyVersion", "zterm_network::config::ActiveNetworkPolicy", "/api/status#networkPolicy", "zterm_network", true),
    ObjectRule::new("NetworkScenarioPolicy", "streamId", "zterm_network::scenario::SCENARIO_FSM_TRANSITIONS", "/api/status#networkPolicy", "zterm_network", true),
    ObjectRule::new("NetworkRoutePolicy", "streamId", "zterm_network::route_fsm::NETWORK_ROUTE_TRANSITIONS", "/api/status#networkPolicy", "zterm_network", true),
    ObjectRule::new("ClientAbrPolicy", "streamId", "zterm_network::client_abr", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("NetworkIcePolicy", "streamId", "zterm_network::ice_policy::ICE_CANDIDATE_SCHEDULE_RULES", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("NetworkDiagnosticsPolicy", "probeId", "zterm_network::network_diagnostics::PACKET_SIZE_MATRIX_VERDICT_RULES", "/api/v1/diagnostics/probe-burst", "zterm_network", false),
    ObjectRule::new("NetworkPacerPolicy", "streamId", "zterm_network::pacer_policy::PACER_POLICY_RULES", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("MachinePathHealth", "pathId", "zterm_network::path_prober::PATH_PREFERENCE_WEIGHT_RULES", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("RelayEndpointKindRule", "wire", "zterm_network::relay_directory::RELAY_ENDPOINT_KIND_RULES", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("RelayWireTokenRule", "token", "zterm_network::relay_directory::RELAY_COLLAB_ROLE_RULES", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("RelayAllowedFieldRule", "field", "zterm_network::relay_directory::RELAY_ALLOWED_FIELD_RULES", "/api/status#networkPolicy", "zterm_network", false),
    ObjectRule::new("HostStreamCapability", "id", "zterm_network::remote_window_policy::HOST_STREAM_CAPABILITY_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("HostStreamCatalog", "from", "zterm_network::remote_window_policy::HOST_STREAM_CATALOG_TRANSITIONS", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("HostStreamCatalogOperation", "op", "zterm_network::remote_window_policy::HOST_STREAM_CATALOG_OPERATIONS", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("SyncedWindowGroupSync", "kind", "zterm_network::remote_window_policy::GROUP_PRIORITY_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowStreamEnabledOps", "op", "zterm_network::remote_window_stream::STREAM_ENABLED_OP_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowStreamTransitions", "op", "zterm_network::remote_window_stream::STREAM_TRANSITION_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowStreamLegacyPhase", "state", "zterm_network::remote_window_stream::LEGACY_PHASE_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("AppUpdateDeliveryPolicy", "action", "zterm_network::app_update::APP_UPDATE_DELIVERY_RULES", "/api/status#appUpdate", "zterm_network", false),
    ObjectRule::new("AppUpdateDownloadCompletionPolicy", "action", "zterm_network::app_update::APP_UPDATE_DOWNLOAD_COMPLETION_RULES", "/api/status#appUpdate", "zterm_network", false),
    ObjectRule::new("AppUpdateOtaEnabledOps", "op", "zterm_network::app_update::APP_UPDATE_ENABLED_OP_RULES", "/api/status#appUpdate", "zterm_network", false),
    ObjectRule::new("AppUpdateOta", "op", "zterm_network::app_update::APP_UPDATE_TRANSITION_RULES", "/api/status#appUpdate", "zterm_network", false),
    ObjectRule::new("NetworkTransportPlaneEnabledOps", "op", "zterm_network::network_transport_plane::NETWORK_TRANSPORT_PLANE_ENABLED_OPS_RULES", "/api/status#networkTransportPlane", "zterm_network", false),
    ObjectRule::new("VideoRenderPipelineEnabledOps", "op", "zterm_network::video_render_pipeline::VIDEO_RENDER_PIPELINE_ENABLED_OPS_RULES", "/api/status#videoRenderPipeline", "zterm_network", false),
    ObjectRule::new("ClientTransportMuxEnabledOps", "op", "zterm_network::client_transport_mux::CLIENT_TRANSPORT_MUX_ENABLED_OPS_RULES", "/api/status#clientTransportMux", "zterm_network", false),
    ObjectRule::new("TraversalPathRule", "path", "zterm_network::traversal_config::DEFAULT_TRAVERSAL_PATH_PRIORITY", "/api/status#traversalConfig", "zterm_network", false),
    ObjectRule::new("TraversalStunHostRule", "url", "zterm_network::traversal_config::PUBLIC_UDP_HOLE_PUNCH_STUN_HOSTS", "/api/status#traversalConfig", "zterm_network", false),
    ObjectRule::new("EndpointHostLoopbackToken", "token", "zterm_network::endpoint_host::ENDPOINT_HOST_LOOPBACK_DIRECT_TOKENS", "/api/status#endpointHost", "zterm_network", false),
    ObjectRule::new("EndpointHostLoopbackSuffix", "token", "zterm_network::endpoint_host::ENDPOINT_HOST_LOOPBACK_SUFFIXES", "/api/status#endpointHost", "zterm_network", false),
    ObjectRule::new("RouteAuthCloseCode", "code", "zterm_network::route_auth::ROUTE_AUTH_CLOSE_CODES", "/api/status#routeAuth", "zterm_network", false),
    ObjectRule::new("RouteAuthErrorSubstring", "token", "zterm_network::route_auth::ROUTE_AUTH_ERROR_SUBSTRINGS", "/api/status#routeAuth", "zterm_network", false),
    ObjectRule::new("RouteAuthScheme", "prefix", "zterm_network::route_auth::ROUTE_AUTH_SCHEME_PREFIXES", "/api/status#routeAuth", "zterm_network", false),
    ObjectRule::new("RouteAuthDirectRoute", "id", "zterm_network::route_auth::ROUTE_AUTH_DIRECT_ROUTE_RULES", "/api/status#routeAuth", "zterm_network", false),
    ObjectRule::new("FileBrowserToken", "token", "zterm_network::file_browser::FILE_BROWSER_TEXT_EXTENSIONS", "/api/status#fileBrowser", "zterm_network", false),
    ObjectRule::new("FileBrowserPreview", "id", "zterm_network::file_browser::FILE_BROWSER_PREVIEW_RULES", "/api/status#fileBrowser", "zterm_network", false),
    ObjectRule::new("LinuxBrowserPolicy", "id", "crate::linux_browser_policy::LINUX_BROWSER_UA_PROFILES", "/api/status#linuxBrowserPolicy", "linux_browser_policy", false),
    ObjectRule::new("HostPrivacyAudioPolicy", "id", "crate::stream_privacy_policy::STREAM_PRIVACY_CONTROL_TABLE", "/api/status#hostPrivacy", "stream_privacy_policy", false),
    ObjectRule::new("ComputerUsePolicy", "id", "crate::computer_use_policy::COMPUTER_USE_ADMISSION_TABLE", "/api/status#computerUse", "computer_use_policy", false),
    ObjectRule::new("UiProjectionOtaButton", "state", "zterm_network::ui_projection::UI_PROJECTION_OTA_BUTTON_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("UiProjectionNetworkRoute", "state", "zterm_network::ui_projection::UI_PROJECTION_NETWORK_ROUTE_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("UiProjectionStreamLifecycle", "state", "zterm_network::ui_projection::UI_PROJECTION_STREAM_LIFECYCLE_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("UiProjectionViewportZoom", "state", "zterm_network::ui_projection::UI_PROJECTION_VIEWPORT_ZOOM_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("UiProjectionFileTransfer", "state", "zterm_network::ui_projection::UI_PROJECTION_FILE_TRANSFER_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("UiProjectionTransportSessionStatus", "status", "zterm_network::ui_projection::UI_PROJECTION_TRANSPORT_SESSION_STATUS_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("UiProjectionSessionRuntimeCapability", "state", "zterm_network::ui_projection::UI_PROJECTION_SESSION_RUNTIME_CAPABILITY_RULES", "/api/status#uiProjection", "zterm_network", false),
    ObjectRule::new("ClientTransportMuxTransitions", "op", "zterm_network::client_transport_mux::CLIENT_TRANSPORT_MUX_TRANSITION_RULES", "/api/status#clientTransportMux", "zterm_network", false),
    ObjectRule::new("VideoRenderPipelineTransitions", "op", "zterm_network::video_render_pipeline::VIDEO_RENDER_PIPELINE_TRANSITION_RULES", "/api/status#videoRenderPipeline", "zterm_network", false),
    ObjectRule::new("NetworkTransportPlaneTransitions", "op", "zterm_network::network_transport_plane::NETWORK_TRANSPORT_PLANE_TRANSITION_RULES", "/api/status#networkTransportPlane", "zterm_network", false),
    ObjectRule::new("TerminalFollowScrollEnabledOps", "op", "zterm_network::terminal_follow_scroll::TERMINAL_FOLLOW_SCROLL_ENABLED_OPS_RULES", "/api/status#terminalFollowScroll", "zterm_network", false),
    ObjectRule::new("TerminalFollowScrollTransitions", "op", "zterm_network::terminal_follow_scroll::TERMINAL_FOLLOW_SCROLL_TRANSITION_RULES", "/api/status#terminalFollowScroll", "zterm_network", false),
    ObjectRule::new("WorkspaceUiShellEnabledOps", "op", "zterm_network::workspace_ui_shell::WORKSPACE_UI_SHELL_ENABLED_OPS_RULES", "/api/status#workspaceUiShell", "zterm_network", false),
    ObjectRule::new("WorkspaceUiShellTransitions", "op", "zterm_network::workspace_ui_shell::WORKSPACE_UI_SHELL_TRANSITION_RULES", "/api/status#workspaceUiShell", "zterm_network", false),
    ObjectRule::new("AppPageNavEnabledOps", "op", "zterm_network::app_page_navigation::APP_PAGE_NAV_ENABLED_OPS_RULES", "/api/status#appPageNav", "zterm_network", false),
    ObjectRule::new("AppPageNavTransitions", "op", "zterm_network::app_page_navigation::APP_PAGE_NAV_TRANSITION_RULES", "/api/status#appPageNav", "zterm_network", false),
    ObjectRule::new("ViewportZoomPanEnabledOps", "op", "zterm_network::viewport_zoom_pan::VIEWPORT_ZOOM_PAN_ENABLED_OPS_RULES", "/api/status#viewport", "zterm_network", false),
    ObjectRule::new("ViewportZoomPanTransitions", "op", "zterm_network::viewport_zoom_pan::VIEWPORT_ZOOM_PAN_TRANSITION_RULES", "/api/status#viewport", "zterm_network", false),
    ObjectRule::new("StreamIntentRecovery", "id", "zterm_network::stream_recovery::STREAM_RECOVERY_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("FileTransferEnabledOps", "op", "zterm_network::file_transfer::FILE_TRANSFER_ENABLED_OP_RULES", "/api/status#fileTransfer", "zterm_network", false),
    ObjectRule::new("FileTransferTransitions", "op", "zterm_network::file_transfer::FILE_TRANSFER_TRANSITION_RULES", "/api/status#fileTransfer", "zterm_network", false),
    ObjectRule::new("CanonicalAppAliasRule", "canonicalKey", "zterm_network::last_stream_target::CANONICAL_APP_ALIAS_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("StreamTargetRecoveryPolicy", "fact", "zterm_network::last_stream_target::STREAM_TARGET_RECOVERY_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RememberedTargetMatchRules", "id", "zterm_network::last_stream_target::REMEMBERED_TARGET_MATCH_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("SavedSessionTargetMatchRules", "id", "zterm_network::last_stream_target::SAVED_SESSION_TARGET_MATCH_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowPixelBudget", "preset", "zterm_network::remote_window_semantics::PIXEL_BUDGET_PRESET_TABLE", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowPlayoutDelay", "pathKind", "zterm_network::remote_window_semantics::PLAYOUT_DELAY_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowDynamicPlayoutDelay", "pathKind", "zterm_network::remote_window_semantics::DYNAMIC_PLAYOUT_DELAY_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("RemoteWindowIceDirectTier", "tier", "zterm_network::remote_window_semantics::ICE_DIRECT_TIER_RULES", "/api/status#remoteWindow", "zterm_network", false),
    ObjectRule::new("FileHubBestRoutePolicy", "route", "zterm_network::hub_policy::FILE_HUB_BEST_ROUTE_RULES", "/api/status#fileHub", "zterm_network", false),
    ObjectRule::new("FileHubStorageSelectionPolicy", "selection", "zterm_network::hub_policy::FILE_HUB_STORAGE_SELECTION_RULES", "/api/status#fileHub", "zterm_network", false),
    ObjectRule::new("ClipboardHubFilterPolicy", "filter_mode", "zterm_network::hub_policy::CLIPBOARD_FILTER_RULES", "/api/status#clipboardHub", "zterm_network", false),
    ObjectRule::new("ClipboardIdempotentSyncPolicy", "action", "zterm_network::hub_policy::CLIPBOARD_IDEMPOTENT_SYNC_RULES", "/api/status#clipboardHub", "zterm_network", false),
    ObjectRule::new("WorkspaceAtlasGridPolicy", "min_slot", "zterm_network::workspace_synced_layout::WORKSPACE_ATLAS_GRID_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("HostResolutionPriorityPolicy", "rank", "zterm_network::workspace_synced_layout::HOST_RESOLUTION_PRIORITY_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("DesktopArrangementPolicy", "preference", "zterm_network::workspace_synced_layout::DESKTOP_ARRANGEMENT_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("SyncedLayoutSyncStatusPolicy", "status", "zterm_network::workspace_synced_layout::SYNCED_LAYOUT_STATUS_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("SyncedLayoutUploadPolicy", "action", "zterm_network::workspace_synced_layout::SYNCED_LAYOUT_UPLOAD_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("SyncedLayoutDownloadPolicy", "action", "zterm_network::workspace_synced_layout::SYNCED_LAYOUT_DOWNLOAD_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("AdaptiveStageLayoutPolicy", "width_class", "zterm_network::workspace_synced_layout::ADAPTIVE_STAGE_LAYOUT_RULES", "/api/status#workspaceLayout", "zterm_network", false),
    ObjectRule::new("AtlasGeometryPolicy", "member_count", "zterm_media_rs::workspace_atlas_chips::ATLAS_UNIFORM_GRID_RULES", "/api/status#desktopStage", "workspace_atlas_chips", false),
    ObjectRule::new("AtlasBandwidthStrategyPolicy", "strategy", "zterm_media_rs::workspace_atlas::ATLAS_BANDWIDTH_STRATEGY_RULES", "/api/status#desktopStage", "workspace_atlas", false),
    ObjectRule::new("TerminalAvailableEndSourceRule", "id", "zterm_terminal::terminal_planner::AVAILABLE_END_SOURCE_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("TerminalAuthoritativeEndSourceRule", "id", "zterm_terminal::terminal_planner::AUTHORITATIVE_END_SOURCE_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("ForegroundResumeRule", "out", "zterm_terminal::terminal_planner::FOREGROUND_RESUME_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("TailRefreshBranchRule", "out", "zterm_terminal::terminal_planner::TAIL_REFRESH_BRANCH_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("ForegroundStateActionRule", "token", "zterm_terminal::terminal_planner::FOREGROUND_STATE_ACTION_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("PliRecoveryPolicy", "streamId", "zterm_network::qos_tables::PLI_RECOVERY_ESCALATION_RULES", "/api/status#activeStreams", "zterm_network", false),
    ObjectRule::new("VideoQosPreferencePolicy", "streamId", "zterm_network::qos_tables::QOS_PREFERENCE_PRIORITY_RULES", "/api/status#activeStreams", "zterm_network", false),
    ObjectRule::new("VideoQosResolutionDegradePolicy", "action", "zterm_network::qos_tables::RESOLUTION_DEGRADE_POLICY_RULES", "/api/status#activeStreams", "zterm_network", false),
    ObjectRule::new("VideoQosRecoveryStagePolicy", "action", "zterm_network::qos_tables::QOS_RECOVERY_STAGE_RULES", "/api/status#activeStreams", "zterm_network", false),
    ObjectRule::new("VideoQosWanEarlyBrakePolicy", "action", "zterm_network::qos_tables::WAN_EARLY_BRAKE_RULES", "/api/status#activeStreams", "zterm_network", false),
    ObjectRule::new("StageTransfer", "streamId", "input_dispatch::TRANSFER_GRANTS", "/api/status#desktopStage", "remote_window_input", false),
    ObjectRule::new("RemoteInput", "streamId", "input_dispatch::INPUT_GRANTS", "/api/status#activeStreams", "remote_window_input", false),
    ObjectRule::new("InitialEncoderBudget", "encoderKey", "stream_start::INITIAL_ENCODER_BUDGET_FLOORS", "/api/status#activeEncoders", "stream_start", false),
    ObjectRule::new("WorkspaceAction", "streamId", "workspace_access::GRANTS", "/api/status#activeStreams", "workspace_access", false),
    ObjectRule::new("AtlasBudget", "encoderKey", "zterm_capture_vt::atlas_budget::ROI", "/api/status#activeEncoders", "zterm-capture-vt", true),
    ObjectRule::new("AtlasQuality", "encoderKey", "zterm_capture_vt::ATLAS_QUALITY", "/api/status#activeEncoders", "zterm-capture-vt", false),
    ObjectRule::new("RemoteEditableHit", "windowId", "zterm_input::macos::EDITOR_ROLES", "/api/status#activeStreams", "macos_accessibility", false),
    ObjectRule::new("MacFocusedFallbackRole", "windowId", "zterm_input::macos::FOCUSED_FALLBACK_CONTAINER_ROLES", "/api/status#activeStreams", "macos_accessibility", false),
    ObjectRule::new("WindowsEditableHit", "windowId", "zterm_input::windows_ime_table::WINDOWS_UIA_EDITOR_RULES", "/api/status#activeStreams", "windows_accessibility", false),
    ObjectRule::new("WindowsFocusedFallbackType", "windowId", "zterm_input::windows_ime_table::WINDOWS_FOCUSED_FALLBACK_TYPES", "/api/status#activeStreams", "windows_accessibility", false),
    ObjectRule::new("WindowsWin32EditableClass", "windowId", "zterm_input::windows_ime_table::WIN32_EDITABLE_CLASS_PREFIXES", "/api/status#activeStreams", "windows_accessibility", false),
    ObjectRule::new("VirtualDisplayRestore", "windowId", "virtual_display::VIRTUAL_DISPLAY_RESTORE_RULES", "/api/status#desktopStage", "virtual_display", false),
    ObjectRule::new("WindowFocus", "windowId", "zterm_input::macos::FOCUSED_TARGETS", "/api/status#activeStreams", "macos_accessibility", false),
    ObjectRule::new("WindowCaptureReadiness", "windowId", "zterm_input::input_policy_chips::WINDOW_READINESS_RULES", "/api/status#activeStreams", "zterm_input", false),
    ObjectRule::new("StreamStartAdmissionPolicy", "streamId", "ontology::STREAM_START_ADMISSION_RULES", "/api/status#activeStreams", "zterm_media_rs", false),
    ObjectRule::new("StreamCandidatePreflightPolicy", "streamId", "media_chips::STREAM_CANDIDATE_PREFLIGHT_TABLE", "/api/status#activeStreams", "media_chips", false),
    ObjectRule::new("StreamCaptureSourceAdmissionPolicy", "streamId", "media_chips::STREAM_CAPTURE_SOURCE_ADMISSION_TABLE", "/api/status#activeStreams", "media_chips", false),
    ObjectRule::new("EncoderUplinkAllocationPolicy", "encoderKey", "media_chips::ENCODER_UPLINK_ALLOCATION_TABLE", "/api/status#activeEncoders", "media_chips", false),
    ObjectRule::new("MultiWindowSquarePackPolicy", "stageId", "media_chips::MULTI_WINDOW_SQUARE_PACK_TABLE", "/api/status#desktopStage", "media_chips", false),
    ObjectRule::new("RegisteredCellBoundsConfirmPolicy", "cellId", "media_chips::REGISTERED_CELL_BOUNDS_CONFIRM_TABLE", "/api/status#desktopStage", "media_chips", false),
    ObjectRule::new("DesktopStageGeometryPolicy", "stageId", "media_chips::STAGE_FONT_TIER_TABLE", "/api/status#desktopStage", "media_chips", false),
    ObjectRule::new("StreamSwitchTargetPolicy", "streamId", "media_chips::STREAM_SWITCH_TARGET_TABLE", "/api/status#activeStreams", "media_chips", false),
    ObjectRule::new("ClipboardPasteTargetPolicy", "streamId", "media_chips::CLIPBOARD_PASTE_TARGET_TABLE", "/api/status#activeStreams", "media_chips", false),
    ObjectRule::new("StreamCaptureProfilePolicy", "streamId", "media_chips::STREAM_CAPTURE_PROFILE_TABLE", "/api/status#activeStreams", "media_chips", false),
    ObjectRule::new("ClipboardReadEchoPolicy", "streamId", "media_chips::CLIPBOARD_READ_ECHO_TABLE", "/api/status#activeStreams", "media_chips", false),
    ObjectRule::new("ServerStreamReentry", "streamId", "ontology::SERVER_STREAM_REENTRY_RULES", "/api/status#activeStreams", "stream_start", false),
    ObjectRule::new("ServerEncoderReuse", "encoderKey", "ontology::SERVER_ENCODER_REUSE_RULES", "/api/status#activeEncoders", "stream_start", false),
    ObjectRule::new("WindowsKeyInjection", "windowId", "zterm_input::windows_keyboard_table::WINDOWS_KEY_INJECTION_RULES", "/api/status#activeStreams", "zterm_input", false),
    ObjectRule::new("WindowsScancode", "code", "zterm_input::windows_keyboard_table::WINDOWS_DOM_CODE_SCANCODES", "/api/status#activeStreams", "zterm_input", false),
    ObjectRule::new("WindowsCaptureInputPolicy", "encoderKey", "zterm_capture_vt::windows_capture_policy::WINDOWS_CAPTURE_INPUT_RULES", "/api/status#activeEncoders", "zterm-capture-vt", false),
    ObjectRule::new("Graph", "id", "DAGPipe", "/api/dagpipe", "dagpipe", false),
];
// @table:relations module=zterm_media_rs
pub const RELATIONS: &[RelationRule] = &[
    RelationRule { from: "MediaHost", relation: "owns", to: "DesktopStage", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "MediaHost", relation: "owns", to: "VirtualDisplay", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "MediaHost", relation: "owns", to: "HardwareEncoder", cardinality: "0..8", direction: "downward" },
    RelationRule { from: "MediaHost", relation: "owns", to: "StreamSubscription", cardinality: "0..32", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "governs", to: "StageCapacity", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "places", to: "StreamPlacement", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "projects", to: "RequestedSurface", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "renders", to: "LiveCell", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "admits", to: "EncoderAdmission", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "selects", to: "EncodingTier", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "tracks", to: "EncoderLifecycle", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "VirtualDisplay", relation: "wakes_via", to: "MacDisplayCaptureWakePolicy", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "regulates", to: "VideoQos", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "VideoQos", relation: "escalates_pli_via", to: "PliRecoveryPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "VideoQos", relation: "orders_preference_via", to: "VideoQosPreferencePolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "configures_vt_rate_via", to: "VideoToolboxRateControlPolicy", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "authorizes_transfer_via", to: "StageTransfer", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "authorizes_input_via", to: "RemoteInput", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "budgets_initial_via", to: "InitialEncoderBudget", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "authorizes_workspace_via", to: "WorkspaceAction", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "allocates_roi_via", to: "AtlasBudget", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "adapts_tiles_via", to: "AtlasQuality", cardinality: "0..4", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "filters_window_via", to: "MacWindowCaptureFilterPolicy", cardinality: "0..8", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "probes_editor_via", to: "RemoteEditableHit", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "probes_mac_fallback_via", to: "MacFocusedFallbackRole", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "probes_windows_editor_via", to: "WindowsEditableHit", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "probes_windows_fallback_via", to: "WindowsFocusedFallbackType", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "probes_win32_class_via", to: "WindowsWin32EditableClass", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "VirtualDisplay", relation: "restores_app_via", to: "VirtualDisplayRestore", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "focuses_window_via", to: "WindowFocus", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "checks_window_readiness_via", to: "WindowCaptureReadiness", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "admits_start_via", to: "StreamStartAdmissionPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "preflights_candidate_via", to: "StreamCandidatePreflightPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "validates_capture_source_via", to: "StreamCaptureSourceAdmissionPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "scales_uplink_via", to: "EncoderUplinkAllocationPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "packs_square_grid_via", to: "MultiWindowSquarePackPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "LiveCell", relation: "confirms_registered_bounds_via", to: "RegisteredCellBoundsConfirmPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "sizes_grid_via", to: "DesktopStageGeometryPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "selects_atlas_strategy_via", to: "AtlasBandwidthStrategyPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "arbitrates_switch_via", to: "StreamSwitchTargetPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "routes_paste_via", to: "ClipboardPasteTargetPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "locks_capture_profile_via", to: "StreamCaptureProfilePolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "gates_clipboard_read_echo_via", to: "ClipboardReadEchoPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "reenters_via", to: "ServerStreamReentry", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "reuses_via", to: "ServerEncoderReuse", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "injects_windows_key_via", to: "WindowsKeyInjection", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "selects_windows_capture_via", to: "WindowsCaptureInputPolicy", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "MediaHost", relation: "exposes", to: "Graph", cardinality: "1..*", direction: "forward" },
    RelationRule { from: "MediaHost", relation: "locks_network_policy_via", to: "NetworkPolicyProfile", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "NetworkPolicyProfile", relation: "selects_scenario_via", to: "NetworkScenarioPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "NetworkPolicyProfile", relation: "routes_via", to: "NetworkRoutePolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "NetworkPolicyProfile", relation: "governs_client_abr_via", to: "ClientAbrPolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "NetworkPolicyProfile", relation: "schedules_ice_via", to: "NetworkIcePolicy", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "NetworkPolicyProfile", relation: "paces_via", to: "NetworkPacerPolicy", cardinality: "1..1", direction: "downward" },
];
pub struct WsPermissionRule {
    pub actor: &'static str,
    pub channel: &'static str,
    pub target: &'static str,
    pub effect: &'static str,
    pub guard: fn(&WsUpgradeFacts) -> bool,
}
pub struct WsUpgradeFacts {
    pub has_cross_origin_header: bool,
    pub token_valid: bool,
}
fn same_origin_and_token_valid(facts: &WsUpgradeFacts) -> bool {
    !facts.has_cross_origin_header && facts.token_valid
}
// @table:permissions module=zterm_media_rs
pub const MEDIA_WS_PERMISSIONS: &[WsPermissionRule] = &[WsPermissionRule {
    actor: "daemon_bridge",
    channel: "ws_ipc",
    target: "media.stream",
    effect: "allow",
    guard: same_origin_and_token_valid,
}];
pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}
pub struct StreamOntologyBinding {
    pub subscription_population: BoundRelation<'static>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub subscription_ownership: Ownership<'static>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub encoder_population: BoundRelation<'static>,
}
pub fn stream_binding() -> Result<&'static StreamOntologyBinding, &'static str> {
    static BINDING: OnceLock<Result<StreamOntologyBinding, &'static str>> = OnceLock::new();
    BINDING
        .get_or_init(|| {
            let m = model()?;
            let sub_rel = m.relation("MediaHost", "owns", "StreamSubscription")?;
            let enc_rel = m.relation("MediaHost", "owns", "HardwareEncoder")?;
            Ok(StreamOntologyBinding {
                subscription_population: sub_rel.bind("downward")?,
                subscription_ownership: Ownership::bind(sub_rel.from, sub_rel.rule, sub_rel.to)?,
                encoder_population: enc_rel.bind("downward")?,
            })
        })
        .as_ref()
        .map_err(|e| *e)
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsAuthError {
    ForbiddenOrigin,
    UnauthorizedToken,
}
pub struct WsAuthRule {
    pub has_cross_origin_header: bool,
    pub token_valid: bool,
    pub error: Option<WsAuthError>,
}
// @table:decisions object=WsUpgradeAuth module=ontology
pub const WS_UPGRADE_AUTH_RULES: &[WsAuthRule] = &[
    WsAuthRule { has_cross_origin_header: true, token_valid: true, error: Some(WsAuthError::ForbiddenOrigin) },
    WsAuthRule { has_cross_origin_header: true, token_valid: false, error: Some(WsAuthError::ForbiddenOrigin) },
    WsAuthRule { has_cross_origin_header: false, token_valid: false, error: Some(WsAuthError::UnauthorizedToken) },
    WsAuthRule { has_cross_origin_header: false, token_valid: true, error: None },
];
pub fn authorize_ws_upgrade(
    has_cross_origin_header: bool,
    token_valid: bool,
) -> Result<(), WsAuthError> {
    WS_UPGRADE_AUTH_RULES
        .iter()
        .find(|row| {
            row.has_cross_origin_header == has_cross_origin_header && row.token_valid == token_valid
        })
        .map(|row| row.error)
        .unwrap_or(Some(WsAuthError::UnauthorizedToken))
        .map_or(Ok(()), Err)
}
#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionRule {
    pub has_composite_virtual_display: Option<bool>,
    pub requires_window_capture: Option<bool>,
    pub window_capture_available: Option<bool>,
    pub relay_only: Option<bool>,
    pub has_udp_turn: Option<bool>,
    pub rejection: Option<&'static str>,
}
// @table:decisions object=StreamStartAdmissionPolicy module=zterm_media_rs
pub const STREAM_START_ADMISSION_RULES: &[StreamAdmissionRule] = &[
    StreamAdmissionRule {
        has_composite_virtual_display: Some(true),
        requires_window_capture: None,
        window_capture_available: None,
        relay_only: None,
        has_udp_turn: None,
        rejection: Some("SOURCE:触控扩展屏不能作为组合窗口。"),
    },
    StreamAdmissionRule {
        has_composite_virtual_display: Some(false),
        requires_window_capture: Some(true),
        window_capture_available: Some(false),
        relay_only: None,
        has_udp_turn: None,
        rejection: Some("SOURCE:此主机暂不支持应用窗口采集。"),
    },
    StreamAdmissionRule {
        has_composite_virtual_display: Some(false),
        requires_window_capture: None,
        window_capture_available: None,
        relay_only: Some(true),
        has_udp_turn: Some(false),
        rejection: Some("TURN:仅中继串流需要可用的 TURN/UDP 服务器。"),
    },
    StreamAdmissionRule {
        has_composite_virtual_display: Some(false),
        requires_window_capture: None,
        window_capture_available: None,
        relay_only: None,
        has_udp_turn: None,
        rejection: None,
    },
];
#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionColdPolicy {
    pub rules: &'static [StreamAdmissionRule],
    pub capacity_exceeded_error: &'static str,
}
pub const DEFAULT_STREAM_ADMISSION_COLD_POLICY: StreamAdmissionColdPolicy =
    StreamAdmissionColdPolicy {
        rules: STREAM_START_ADMISSION_RULES,
        capacity_exceeded_error:
            "CAPACITY:主机串流订阅数量已达上限（上限 32 路），请先关闭闲置串流。",
    };
#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionInput {
    pub has_composite_virtual_display: bool,
    pub virtual_admission_error: Option<&'static str>,
    pub requires_window_capture: bool,
    pub window_capture_available: bool,
    pub relay_only: bool,
    pub has_udp_turn: bool,
    pub next_subscription_count: usize,
}
#[derive(Debug, Clone, Copy)]
pub struct SourceCheckedStreamFacts {
    pub relay_only: bool,
    pub next_subscription_count: usize,
    pub table_rejection: Option<&'static str>,
}
#[derive(Debug, Clone, Copy)]
pub struct TransportCheckedStreamFacts {
    pub relay_only: bool,
    pub next_subscription_count: usize,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdmittedStreamReceipt {
    pub relay_only: bool,
    pub next_subscription_count: usize,
}
fn chip_validate_capture_source(
    cold: &StreamAdmissionColdPolicy,
    hot: StreamAdmissionInput,
) -> Result<SourceCheckedStreamFacts, String> {
    let virtual_rejection = hot
        .virtual_admission_error
        .filter(|_| !hot.has_composite_virtual_display)
        .map(|msg| format!("SOURCE:{msg}"));
    let matched = cold
        .rules
        .iter()
        .find(|r| {
            r.has_composite_virtual_display
                .is_none_or(|v| v == hot.has_composite_virtual_display)
                && r.requires_window_capture
                    .is_none_or(|v| v == hot.requires_window_capture)
                && r.window_capture_available
                    .is_none_or(|v| v == hot.window_capture_available)
                && r.relay_only.is_none_or(|v| v == hot.relay_only)
                && r.has_udp_turn.is_none_or(|v| v == hot.has_udp_turn)
        })
        .ok_or_else(|| "SOURCE:串流准入规则未命中。".to_string())?;
    let rejection = matched
        .rejection
        .filter(|rej| rej.starts_with("SOURCE:"))
        .map(str::to_string);
    virtual_rejection
        .or(rejection)
        .map(|reason| Err(reason))
        .unwrap_or(Ok(SourceCheckedStreamFacts {
            relay_only: hot.relay_only,
            next_subscription_count: hot.next_subscription_count,
            table_rejection: matched.rejection,
        }))
}
fn chip_validate_turn_transport(
    _cold: &StreamAdmissionColdPolicy,
    facts: SourceCheckedStreamFacts,
) -> Result<TransportCheckedStreamFacts, String> {
    facts
        .table_rejection
        .map(|reason| Err(reason.to_string()))
        .unwrap_or(Ok(TransportCheckedStreamFacts {
            relay_only: facts.relay_only,
            next_subscription_count: facts.next_subscription_count,
        }))
}
fn chip_enforce_subscription_population(
    cold: &StreamAdmissionColdPolicy,
    facts: TransportCheckedStreamFacts,
) -> Result<AdmittedStreamReceipt, String> {
    let binding = stream_binding().map_err(str::to_string)?;
    binding
        .subscription_population
        .check_count(facts.next_subscription_count)
        .map_err(|_| cold.capacity_exceeded_error.to_string())?;
    Ok(AdmittedStreamReceipt {
        relay_only: facts.relay_only,
        next_subscription_count: facts.next_subscription_count,
    })
}
#[compile_chips(typed)]
fn stream_admit_pipeline(
) -> impl CompositeChip<StreamAdmissionColdPolicy, StreamAdmissionInput, AdmittedStreamReceipt> {
    StaticChain::bind_chips(
        "media.stream.admit",
        "request",
        "admitted",
        [
            Chip::new(
                "validate_capture_source",
                "request",
                "source_checked",
                Effect::Pure,
                chip_validate_capture_source,
            ),
            Chip::new(
                "validate_turn_transport",
                "source_checked",
                "transport_checked",
                Effect::Pure,
                chip_validate_turn_transport,
            ),
            Chip::new(
                "enforce_subscription_population",
                "transport_checked",
                "admitted",
                Effect::Read,
                chip_enforce_subscription_population,
            ),
        ],
    )
}
pub fn admit_stream_start(input: &StreamAdmissionInput) -> Result<AdmittedStreamReceipt, String> {
    stream_admit_pipeline().run(&DEFAULT_STREAM_ADMISSION_COLD_POLICY, *input)
}
pub fn inspect_media_dagpipe() -> Result<Value, String> {
    let _ = stream_binding().map_err(str::to_string)?;
    let mut execution = serde_json::Map::new();
    let mut graphs = Vec::with_capacity(10);
    let admit_insp = stream_admit_pipeline().inspect();
    execution.insert(
        admit_insp.graph.id.clone(),
        serde_json::to_value(&admit_insp.execution).map_err(|e| e.to_string())?,
    );
    graphs.push(serde_json::to_value(&admit_insp.graph).map_err(|e| e.to_string())?);
    for insp in crate::media_chips::inspect_all_media_chips() {
        execution.insert(
            insp.graph.id.clone(),
            serde_json::to_value(&insp.execution).map_err(|e| e.to_string())?,
        );
        graphs.push(serde_json::to_value(&insp.graph).map_err(|e| e.to_string())?);
    }
    let objects: Vec<Value> = OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();
    Ok(json!({
        "objects": objects,
        "relations": relations,
        "execution": Value::Object(execution),
        "graphs": graphs,
    }))
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerReentryDecision {
    RejectForeignStreamId,
    RejectCandidateSlotCollision,
    ReleaseSameConnAndRestart,
    RejectForeignPendingWorkspace,
    Proceed,
}

#[derive(Debug, Clone, Copy)]
pub struct ServerStreamReentryFacts {
    pub foreign_stream_id_conflict: bool,
    pub foreign_pending_workspace: bool,
    pub touches_workspace_stage: bool,
    pub same_conn_stale_pending_workspace: bool,
    pub same_slot_active_non_pending: bool,
    pub candidate_request: bool,
}

pub struct ServerStreamReentryRule {
    pub when: fn(&ServerStreamReentryFacts) -> bool,
    pub op: ServerReentryDecision,
}

// @table:decisions object=ServerStreamReentry module=ontology
pub const SERVER_STREAM_REENTRY_RULES: &[ServerStreamReentryRule] = &[
    ServerStreamReentryRule {
        when: |f| f.foreign_stream_id_conflict,
        op: ServerReentryDecision::RejectForeignStreamId,
    },
    ServerStreamReentryRule {
        when: |f| !f.foreign_stream_id_conflict && f.same_slot_active_non_pending && f.candidate_request,
        op: ServerReentryDecision::RejectCandidateSlotCollision,
    },
    ServerStreamReentryRule {
        when: |f| {
            !f.foreign_stream_id_conflict
                && !(f.same_slot_active_non_pending && f.candidate_request)
                && f.same_conn_stale_pending_workspace
        },
        op: ServerReentryDecision::ReleaseSameConnAndRestart,
    },
    ServerStreamReentryRule {
        when: |f| {
            !f.foreign_stream_id_conflict
                && !(f.same_slot_active_non_pending && f.candidate_request)
                && !f.same_conn_stale_pending_workspace
                && f.foreign_pending_workspace
                && f.touches_workspace_stage
        },
        op: ServerReentryDecision::RejectForeignPendingWorkspace,
    },
    ServerStreamReentryRule {
        when: |f| {
            !f.foreign_stream_id_conflict
                && !(f.same_slot_active_non_pending && f.candidate_request)
                && !f.same_conn_stale_pending_workspace
                && !(f.foreign_pending_workspace && f.touches_workspace_stage)
        },
        op: ServerReentryDecision::Proceed,
    },
];

pub fn decide_server_stream_reentry(facts: ServerStreamReentryFacts) -> ServerReentryDecision {
    table_engine::decide(
        SERVER_STREAM_REENTRY_RULES,
        table_engine::Mode::Unique,
        |row| (row.when)(&facts),
        |row| Ok(row.op),
    )
    .expect("complete disjoint ServerStreamReentry rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerEncoderReuseDecision {
    CreateFresh,
    EvictStaleAndCreateFresh,
    ReuseExisting,
    CreateDistinctEncoder,
}

#[derive(Debug, Clone, Copy)]
pub struct ServerEncoderReuseFacts {
    pub has_existing_encoder: bool,
    pub subscriber_count_zero: bool,
    pub encoder_wedged: bool,
    pub workspace_matches: bool,
    pub route_compatible: bool,
}

pub struct ServerEncoderReuseRule {
    pub when: fn(&ServerEncoderReuseFacts) -> bool,
    pub op: ServerEncoderReuseDecision,
}

// @table:decisions object=ServerEncoderReuse module=ontology
pub const SERVER_ENCODER_REUSE_RULES: &[ServerEncoderReuseRule] = &[
    ServerEncoderReuseRule {
        when: |f| !f.has_existing_encoder,
        op: ServerEncoderReuseDecision::CreateFresh,
    },
    ServerEncoderReuseRule {
        when: |f| f.has_existing_encoder && (f.subscriber_count_zero || f.encoder_wedged),
        op: ServerEncoderReuseDecision::EvictStaleAndCreateFresh,
    },
    ServerEncoderReuseRule {
        when: |f| {
            f.has_existing_encoder
                && !f.subscriber_count_zero
                && !f.encoder_wedged
                && f.workspace_matches
                && f.route_compatible
        },
        op: ServerEncoderReuseDecision::ReuseExisting,
    },
    ServerEncoderReuseRule {
        when: |f| {
            f.has_existing_encoder
                && !f.subscriber_count_zero
                && !f.encoder_wedged
                && (!f.workspace_matches || !f.route_compatible)
        },
        op: ServerEncoderReuseDecision::CreateDistinctEncoder,
    },
];

pub fn decide_server_encoder_reuse(facts: ServerEncoderReuseFacts) -> ServerEncoderReuseDecision {
    table_engine::decide(
        SERVER_ENCODER_REUSE_RULES,
        table_engine::Mode::Unique,
        |row| (row.when)(&facts),
        |row| Ok(row.op),
    )
    .expect("complete disjoint ServerEncoderReuse rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostOsFocusTrigger {
    StreamStart,
    StagePlacement,
    WorkspaceCommit,
    StreamViewFocusUpdate,
    StreamHotSwitch,
    VirtualDisplayPlacement,
    PassiveScroll,
    OccludedScroll,
    UserClickOrPointerDown,
    UserKeyDown,
    UserGamepadButton,
    UserExplicitPaste,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostOsFocusDecision {
    PreserveCurrentOsFocus,
    FocusInteractedWindow,
}

pub struct HostOsFocusRule {
    pub trigger: HostOsFocusTrigger,
    pub decision: HostOsFocusDecision,
}

// @table:decisions object=WindowFocus module=ontology
pub const HOST_OS_FOCUS_RULES: &[HostOsFocusRule] = &[
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::StreamStart,
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::StagePlacement,
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::WorkspaceCommit,
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::StreamViewFocusUpdate,
        decision: HostOsFocusDecision::FocusInteractedWindow,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::StreamHotSwitch,
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::VirtualDisplayPlacement,
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::PassiveScroll,
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::OccludedScroll,
        decision: HostOsFocusDecision::FocusInteractedWindow,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::UserClickOrPointerDown,
        decision: HostOsFocusDecision::FocusInteractedWindow,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::UserKeyDown,
        decision: HostOsFocusDecision::FocusInteractedWindow,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::UserGamepadButton,
        decision: HostOsFocusDecision::FocusInteractedWindow,
    },
    HostOsFocusRule {
        trigger: HostOsFocusTrigger::UserExplicitPaste,
        decision: HostOsFocusDecision::FocusInteractedWindow,
    },
];

pub fn decide_host_os_focus(trigger: HostOsFocusTrigger) -> HostOsFocusDecision {
    table_engine::decide(
        HOST_OS_FOCUS_RULES,
        table_engine::Mode::Unique,
        |row| row.trigger == trigger,
        |row| Ok(row.decision),
    )
    .expect("complete disjoint WindowFocus host OS focus rules")[0]
}

#[derive(Clone, Copy)]
pub struct ScrollHostOsFocusRule {
    pub point_occluded_by_foreign_app: bool,
    pub trigger: HostOsFocusTrigger,
}

// @table:decisions object=WindowFocus module=ontology
pub const SCROLL_HOST_OS_FOCUS_RULES: &[ScrollHostOsFocusRule] = &[
    ScrollHostOsFocusRule {
        point_occluded_by_foreign_app: false,
        trigger: HostOsFocusTrigger::PassiveScroll,
    },
    ScrollHostOsFocusRule {
        point_occluded_by_foreign_app: true,
        trigger: HostOsFocusTrigger::OccludedScroll,
    },
];

pub fn decide_scroll_host_os_focus(point_occluded_by_foreign_app: bool) -> HostOsFocusTrigger {
    table_engine::decide(
        SCROLL_HOST_OS_FOCUS_RULES,
        table_engine::Mode::Unique,
        |row| row.point_occluded_by_foreign_app == point_occluded_by_foreign_app,
        |row| Ok(row.trigger),
    )
    .expect("complete disjoint WindowFocus scroll occlusion rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientFocusLeaseAcquireAction {
    NoLeaseDesktopStream,
    NoLeaseKeepFocus,
    ExtendActiveLease,
    AcquireAndScheduleRelease,
    NoLeaseTargetAlreadyFrontmost,
}

#[derive(Clone, Copy)]
pub struct TransientFocusLeaseAcquireRule {
    pub is_app_window: bool,
    pub allow_transient_release: bool,
    pub has_active_lease_for_target: bool,
    pub previous_is_competing_user_window: bool,
    pub action: TransientFocusLeaseAcquireAction,
}

// @table:decisions object=WindowFocus module=ontology
pub const APP_STREAM_FOCUS_LEASE_ACQUIRE_RULES: &[TransientFocusLeaseAcquireRule] = &[
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: false, has_active_lease_for_target: false, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: false, has_active_lease_for_target: false, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: false, has_active_lease_for_target: true, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: false, has_active_lease_for_target: true, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: true, has_active_lease_for_target: false, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: true, has_active_lease_for_target: false, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: true, has_active_lease_for_target: true, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: false, allow_transient_release: true, has_active_lease_for_target: true, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::NoLeaseDesktopStream },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: false, has_active_lease_for_target: false, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseKeepFocus },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: false, has_active_lease_for_target: false, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::NoLeaseKeepFocus },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: false, has_active_lease_for_target: true, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseKeepFocus },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: false, has_active_lease_for_target: true, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::NoLeaseKeepFocus },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: true, has_active_lease_for_target: true, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::ExtendActiveLease },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: true, has_active_lease_for_target: true, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::ExtendActiveLease },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: true, has_active_lease_for_target: false, previous_is_competing_user_window: true, action: TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease },
    TransientFocusLeaseAcquireRule { is_app_window: true, allow_transient_release: true, has_active_lease_for_target: false, previous_is_competing_user_window: false, action: TransientFocusLeaseAcquireAction::NoLeaseTargetAlreadyFrontmost },
];

pub const NON_COMPETING_SHELL_PROCESS_NAMES: &[&str] = &[
    "finder",
    "dock",
    "loginwindow",
    "windowserver",
    "controlcenter",
    "notificationcenter",
    "spotlight",
    "systemuiserver",
    "zterm",
    "zterm daemon",
    "zterm-media-rs",
    "zterm-daemon-lite",
];

pub fn is_non_competing_shell_process_path(path: &str) -> bool {
    let trimmed = path.trim();
    let lowered = trimmed.to_ascii_lowercase();
    let basename = lowered.rsplit(['/', '\\']).next().unwrap_or(lowered.as_str());
    let basename_no_ext = basename.strip_suffix(".exe").unwrap_or(basename);
    let bundled = lowered
        .split(['/', '\\'])
        .filter_map(|seg| seg.strip_suffix(".app"))
        .any(|bundle| NON_COMPETING_SHELL_PROCESS_NAMES.contains(&bundle));
    !trimmed.is_empty()
        && (NON_COMPETING_SHELL_PROCESS_NAMES.contains(&basename_no_ext) || bundled)
}
pub fn decide_app_stream_focus_lease_acquire(
    is_app_window: bool,
    allow_transient_release: bool,
    has_active_lease_for_target: bool,
    previous_is_competing_user_window: bool,
) -> TransientFocusLeaseAcquireAction {
    table_engine::decide(
        APP_STREAM_FOCUS_LEASE_ACQUIRE_RULES,
        table_engine::Mode::Unique,
        |row| {
            row.is_app_window == is_app_window
                && row.allow_transient_release == allow_transient_release
                && row.has_active_lease_for_target == has_active_lease_for_target
                && row.previous_is_competing_user_window == previous_is_competing_user_window
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WindowFocus transient focus acquire rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientFocusLeaseReleaseAction {
    SkipStaleGeneration,
    RestorePreviousWindow,
    DropLeaseUserChangedFocus,
}

#[derive(Clone, Copy)]
pub struct TransientFocusLeaseReleaseRule {
    pub generation_matches: bool,
    pub current_frontmost_matches_leased: bool,
    pub action: TransientFocusLeaseReleaseAction,
}

// @table:decisions object=WindowFocus module=ontology
pub const APP_STREAM_FOCUS_LEASE_RELEASE_RULES: &[TransientFocusLeaseReleaseRule] = &[
    TransientFocusLeaseReleaseRule { generation_matches: false, current_frontmost_matches_leased: false, action: TransientFocusLeaseReleaseAction::SkipStaleGeneration },
    TransientFocusLeaseReleaseRule { generation_matches: false, current_frontmost_matches_leased: true, action: TransientFocusLeaseReleaseAction::SkipStaleGeneration },
    TransientFocusLeaseReleaseRule { generation_matches: true, current_frontmost_matches_leased: true, action: TransientFocusLeaseReleaseAction::RestorePreviousWindow },
    TransientFocusLeaseReleaseRule { generation_matches: true, current_frontmost_matches_leased: false, action: TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus },
];

pub fn decide_app_stream_focus_lease_release(
    generation_matches: bool,
    current_frontmost_matches_leased: bool,
) -> TransientFocusLeaseReleaseAction {
    table_engine::decide(
        APP_STREAM_FOCUS_LEASE_RELEASE_RULES,
        table_engine::Mode::Unique,
        |row| {
            row.generation_matches == generation_matches
                && row.current_frontmost_matches_leased == current_frontmost_matches_leased
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WindowFocus transient focus release rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientFocusReleaseKind {
    KeyOrText,
    ClickOrPointerUp,
    PointerDownHold,
    ScrollGesture,
    ExplicitPaste,
    ImmediateErrorCleanup,
}

#[derive(Clone, Copy)]
pub struct TransientFocusReleaseDelayRule {
    pub kind: TransientFocusReleaseKind,
    pub delay_ms: u64,
}

// @table:decisions object=WindowFocus module=ontology
pub const APP_STREAM_FOCUS_RELEASE_DELAY_RULES: &[TransientFocusReleaseDelayRule] = &[
    TransientFocusReleaseDelayRule { kind: TransientFocusReleaseKind::KeyOrText, delay_ms: 220 },
    TransientFocusReleaseDelayRule { kind: TransientFocusReleaseKind::ClickOrPointerUp, delay_ms: 260 },
    TransientFocusReleaseDelayRule { kind: TransientFocusReleaseKind::PointerDownHold, delay_ms: 3000 },
    TransientFocusReleaseDelayRule { kind: TransientFocusReleaseKind::ScrollGesture, delay_ms: 450 },
    TransientFocusReleaseDelayRule { kind: TransientFocusReleaseKind::ExplicitPaste, delay_ms: 260 },
    TransientFocusReleaseDelayRule { kind: TransientFocusReleaseKind::ImmediateErrorCleanup, delay_ms: 0 },
];

pub fn resolve_transient_focus_release_delay_ms(kind: TransientFocusReleaseKind) -> u64 {
    table_engine::decide(
        APP_STREAM_FOCUS_RELEASE_DELAY_RULES,
        table_engine::Mode::Unique,
        |row| row.kind == kind,
        |row| Ok(row.delay_ms),
    )
    .expect("complete disjoint WindowFocus transient focus delay rules")[0]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_focus_lease_tables_are_exhaustive() {
        for is_app_window in [false, true] {
            for allow_transient_release in [false, true] {
                for has_active_lease in [false, true] {
                    for prev_competing in [false, true] {
                        let action = decide_app_stream_focus_lease_acquire(
                            is_app_window,
                            allow_transient_release,
                            has_active_lease,
                            prev_competing,
                        );
                        if !is_app_window {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseDesktopStream);
                        } else if !allow_transient_release {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseKeepFocus);
                        } else if has_active_lease {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::ExtendActiveLease);
                        } else if prev_competing {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::AcquireAndScheduleRelease);
                        } else {
                            assert_eq!(action, TransientFocusLeaseAcquireAction::NoLeaseTargetAlreadyFrontmost);
                        }
                    }
                }
            }
        }
        assert!(is_non_competing_shell_process_path("/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder"));
        assert!(is_non_competing_shell_process_path("/Applications/ZTerm Daemon.app/Contents/MacOS/ZTerm Daemon"));
        assert!(is_non_competing_shell_process_path("/usr/local/bin/zterm-media-rs"));
        assert!(!is_non_competing_shell_process_path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
        assert!(!is_non_competing_shell_process_path("/Applications/Antigravity.app/Contents/MacOS/Antigravity"));
        assert_eq!(decide_app_stream_focus_lease_release(false, false), TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(decide_app_stream_focus_lease_release(false, true), TransientFocusLeaseReleaseAction::SkipStaleGeneration);
        assert_eq!(decide_app_stream_focus_lease_release(true, true), TransientFocusLeaseReleaseAction::RestorePreviousWindow);
        assert_eq!(decide_app_stream_focus_lease_release(true, false), TransientFocusLeaseReleaseAction::DropLeaseUserChangedFocus);
        assert_eq!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ImmediateErrorCleanup), 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::KeyOrText) > 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ClickOrPointerUp) > 0);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::PointerDownHold) >= 1000);
        assert_eq!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ScrollGesture), 450);
        assert!(resolve_transient_focus_release_delay_ms(TransientFocusReleaseKind::ExplicitPaste) > 0);
    }

    #[test]
    fn server_encoder_reuse_evicts_wedged_encoder_and_is_exhaustive() {
        let mut seen = 0;
        for has_existing_encoder in [false, true] {
            for subscriber_count_zero in [false, true] {
                for encoder_wedged in [false, true] {
                    for workspace_matches in [false, true] {
                        for route_compatible in [false, true] {
                            let decision = decide_server_encoder_reuse(ServerEncoderReuseFacts {
                                has_existing_encoder,
                                subscriber_count_zero,
                                encoder_wedged,
                                workspace_matches,
                                route_compatible,
                            });
                            seen += 1;
                            if has_existing_encoder && !subscriber_count_zero && encoder_wedged {
                                assert_eq!(
                                    decision,
                                    ServerEncoderReuseDecision::EvictStaleAndCreateFresh
                                );
                            }
                            if has_existing_encoder
                                && !subscriber_count_zero
                                && !encoder_wedged
                                && (!workspace_matches || !route_compatible)
                            {
                                assert_eq!(
                                    decision,
                                    ServerEncoderReuseDecision::CreateDistinctEncoder
                                );
                            }
                            if has_existing_encoder
                                && !subscriber_count_zero
                                && !encoder_wedged
                                && workspace_matches
                                && route_compatible
                            {
                                assert_eq!(decision, ServerEncoderReuseDecision::ReuseExisting);
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(seen, 32);
    }

    #[test]
    fn host_os_focus_table_only_allows_explicit_user_input_triggers() {
        for trigger in [
            HostOsFocusTrigger::StreamStart,
            HostOsFocusTrigger::StagePlacement,
            HostOsFocusTrigger::WorkspaceCommit,
            HostOsFocusTrigger::StreamHotSwitch,
            HostOsFocusTrigger::VirtualDisplayPlacement,
            HostOsFocusTrigger::PassiveScroll,
        ] {
            assert_eq!(
                decide_host_os_focus(trigger),
                HostOsFocusDecision::PreserveCurrentOsFocus
            );
        }
        for trigger in [
            HostOsFocusTrigger::StreamViewFocusUpdate,
            HostOsFocusTrigger::OccludedScroll,
            HostOsFocusTrigger::UserClickOrPointerDown,
            HostOsFocusTrigger::UserKeyDown,
            HostOsFocusTrigger::UserGamepadButton,
            HostOsFocusTrigger::UserExplicitPaste,
        ] {
            assert_eq!(
                decide_host_os_focus(trigger),
                HostOsFocusDecision::FocusInteractedWindow
            );
        }
        assert_eq!(decide_scroll_host_os_focus(false), HostOsFocusTrigger::PassiveScroll);
        assert_eq!(decide_scroll_host_os_focus(true), HostOsFocusTrigger::OccludedScroll);
    }

    #[test]
    fn media_ontology_and_10_compiled_chips_enforce_bounds_permissions_and_cold_swap() {
        let inspected = inspect_media_dagpipe().expect("inspect media dagpipe");
        assert_eq!(inspected["objects"].as_array().unwrap().len(), OBJECTS.len());
        assert_eq!(inspected["relations"].as_array().unwrap().len(), RELATIONS.len());
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 12);
        assert_eq!(
            inspected["execution"]["media.stream.admit"]
                .as_array()
                .unwrap()
                .len(),
            3
        );

        let binding = stream_binding().expect("stream binding");
        assert_eq!(
            binding
                .subscription_ownership
                .keys(&json!({ "hostId": "macbookair", "streamId": "rw-1" })),
            Ok(("macbookair", "rw-1"))
        );
        assert!(binding.encoder_population.check_count(8).is_ok());
        assert_eq!(
            binding.encoder_population.check_count(9),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );

        let ok = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: true,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: true,
            next_subscription_count: 32,
        })
        .expect("32 subscriptions allowed");
        assert_eq!(ok.next_subscription_count, 32);

        // Cold-Table swap proof on stream_admit_pipeline
        let relay_no_turn = StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: false,
            next_subscription_count: 1,
        };
        assert!(stream_admit_pipeline()
            .run(&DEFAULT_STREAM_ADMISSION_COLD_POLICY, relay_no_turn)
            .is_err());
        static ALLOW_TCP_TURN_RULES: &[StreamAdmissionRule] = &[StreamAdmissionRule {
            has_composite_virtual_display: None,
            requires_window_capture: None,
            window_capture_available: None,
            relay_only: None,
            has_udp_turn: None,
            rejection: None,
        }];
        let swapped_policy = StreamAdmissionColdPolicy {
            rules: ALLOW_TCP_TURN_RULES,
            ..DEFAULT_STREAM_ADMISSION_COLD_POLICY
        };
        assert!(stream_admit_pipeline()
            .run(&swapped_policy, relay_no_turn)
            .is_ok());

        let over = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: false,
            has_udp_turn: false,
            next_subscription_count: 33,
        })
        .expect_err("33rd subscription must be refused");
        assert!(over.starts_with("CAPACITY:"));

        assert_eq!(authorize_ws_upgrade(false, true), Ok(()));
        assert_eq!(
            authorize_ws_upgrade(true, true),
            Err(WsAuthError::ForbiddenOrigin)
        );
        assert_eq!(
            authorize_ws_upgrade(false, false),
            Err(WsAuthError::UnauthorizedToken)
        );
    }
}
