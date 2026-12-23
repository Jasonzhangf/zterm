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
    ObjectRule::new("RecoveryEndpointFilter", "id", "zterm_network::recovery_policy::RECOVERY_ENDPOINT_FILTER_RULES", "/api/status#recovery", "zterm_network", false),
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
    ObjectRule::new("StagePackGeometryPolicy", "top_menu_margin", "zterm_media_rs::stage_pack_chips::STAGE_PACK_RULES", "/api/status#desktopStage", "stage_pack_chips", false),
    ObjectRule::new("AtlasGeometryPolicy", "member_count", "zterm_media_rs::workspace_atlas_chips::ATLAS_UNIFORM_GRID_RULES", "/api/status#desktopStage", "workspace_atlas_chips", false),
    ObjectRule::new("AtlasBandwidthStrategyPolicy", "strategy", "zterm_media_rs::workspace_atlas::ATLAS_BANDWIDTH_STRATEGY_RULES", "/api/status#desktopStage", "workspace_atlas", false),
    ObjectRule::new("TerminalAvailableEndSourceRule", "id", "zterm_terminal::terminal_planner::AVAILABLE_END_SOURCE_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("TerminalAuthoritativeEndSourceRule", "id", "zterm_terminal::terminal_planner::AUTHORITATIVE_END_SOURCE_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("ForegroundResumeRule", "out", "zterm_terminal::terminal_planner::FOREGROUND_RESUME_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("TailRefreshBranchRule", "out", "zterm_terminal::terminal_planner::TAIL_REFRESH_BRANCH_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("ForegroundStateActionRule", "token", "zterm_terminal::terminal_planner::FOREGROUND_STATE_ACTION_RULES", "/api/status#terminalBuffer", "zterm_terminal", false),
    ObjectRule::new("PliRecoveryPolicy", "streamId", "zterm_network::qos_tables::PLI_RECOVERY_ESCALATION_RULES", "/api/status#activeStreams", "zterm_network", false),
    ObjectRule::new("VideoQosPreferencePolicy", "streamId", "zterm_network::qos_tables::QOS_PREFERENCE_PRIORITY_RULES", "/api/status#activeStreams", "zterm_network", false),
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
        decision: HostOsFocusDecision::PreserveCurrentOsFocus,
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
            HostOsFocusTrigger::StreamViewFocusUpdate,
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

/// One authoritative `@table:chips` row per compiled circuit in this crate.
#[allow(dead_code)]
pub struct ChipRegistryRow {
    pub chip_id: &'static str,
    pub tier: &'static str,
    pub cold_policy: &'static str,
    pub in_port: &'static str,
    pub out_port: &'static str,
    pub effect: &'static str,
    pub owner: &'static str,
    pub sealed_ref: &'static str,
}

// @table:chips module=chip_registry
#[allow(dead_code)]
pub const CHIP_REGISTRY: &[ChipRegistryRow] = &[
    ChipRegistryRow {
        chip_id: "media.stream_start.candidate_preflight",
        tier: "L2",
        cold_policy: "Stateless",
        in_port: "preflight_input",
        out_port: "preflight_verdict",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.capture_source_admit",
        tier: "L2",
        cold_policy: "Stateless",
        in_port: "capture_source_input",
        out_port: "capture_source_rejection",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.initial_budget",
        tier: "L2",
        cold_policy: "InitialBudgetColdPolicy",
        in_port: "budget_request",
        out_port: "initial_bitrate_bps",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.encoder_pool.uplink_scale",
        tier: "L2",
        cold_policy: "EncoderUplinkColdPolicy",
        in_port: "uplink_demand",
        out_port: "allocated_bitrate_bps",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.virtual_stage.near_square_grid",
        tier: "L2",
        cold_policy: "NearSquareGridColdPolicy",
        in_port: "grid_query",
        out_port: "grid_dimensions",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.virtual_stage.bounds_confirm",
        tier: "L2",
        cold_policy: "Stateless",
        in_port: "bounds_observation",
        out_port: "bounds_disposition",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.virtual_stage.grid_geometry",
        tier: "L2",
        cold_policy: "Stateless",
        in_port: "stage_bounds",
        out_port: "stage_grid_metrics",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.switch_target.arbitrate",
        tier: "L2",
        cold_policy: "SwitchTargetColdPolicy",
        in_port: "switch_request",
        out_port: "switch_plan",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.clipboard.paste_route",
        tier: "L2",
        cold_policy: "Stateless",
        in_port: "paste_query",
        out_port: "paste_outcome",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.capture_profile",
        tier: "L2",
        cold_policy: "StreamCaptureProfileColdPolicy",
        in_port: "profile_request",
        out_port: "profile_plan",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.clipboard.read_echo",
        tier: "L2",
        cold_policy: "ClipboardReadEchoColdPolicy",
        in_port: "clipboard_read_facts",
        out_port: "clipboard_read_disposition",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream.admit",
        tier: "L2",
        cold_policy: "StreamAdmissionColdPolicy",
        in_port: "request",
        out_port: "admitted",
        effect: "Read",
        owner: "rust/bins/zterm-media-rs/src/ontology.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.encoder_pool.demand_aggregate",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "subscriber_demands",
        out_port: "aggregated_demand",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.encoder_pool.subscriber_tally",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "subscriber_profile",
        out_port: "cohort_tally",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.encoder_pool.focus_cohort",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "encoder_tallies",
        out_port: "cohort_verdict",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.encoder_pool.subscriber_demand",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "subscriber_request",
        out_port: "effective_demand",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.focus_claim",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "focus_request",
        out_port: "focus_plan",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.virtual_admission",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "virtual_admission_request",
        out_port: "virtual_admission_outcome",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.standalone_subsume",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "subsume_request",
        out_port: "subsume_verdict",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.stage_fallback",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "fallback_request",
        out_port: "fallback_action",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "capture.windows.encoder_select",
        tier: "L2",
        cold_policy: "WindowsEncoderSelectPolicy",
        in_port: "encoder_select_input",
        out_port: "encoder_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-capture-vt/src/windows_capture_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "capture.windows.capture_input",
        tier: "L2",
        cold_policy: "WindowsCaptureInputPolicy",
        in_port: "capture_input_request",
        out_port: "capture_input_kind",
        effect: "Pure",
        owner: "rust/crates/zterm-capture-vt/src/windows_capture_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "capture.windows.display_input",
        tier: "L2",
        cold_policy: "WindowsDisplayInputPolicy",
        in_port: "display_input_request",
        out_port: "ffmpeg_input_spec",
        effect: "Pure",
        owner: "rust/crates/zterm-capture-vt/src/windows_capture_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "capture.windows.ffmpeg_args",
        tier: "L2",
        cold_policy: "WindowsFfmpegArgsPolicy",
        in_port: "ffmpeg_args_request",
        out_port: "ffmpeg_args",
        effect: "Pure",
        owner: "rust/crates/zterm-capture-vt/src/windows_capture_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "capture.windows.failure_recovery",
        tier: "L2",
        cold_policy: "WindowsFailureRecoveryPolicy",
        in_port: "capture_exit_observation",
        out_port: "capture_recovery",
        effect: "Pure",
        owner: "rust/crates/zterm-capture-vt/src/windows_capture_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.qos.initial_encode_cap",
        tier: "L1",
        cold_policy: "InitialEncodeCapColdPolicy",
        in_port: "initial_cap_request",
        out_port: "initial_encode_cap",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/qos_circuit.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.qos.ceiling_probe",
        tier: "L1",
        cold_policy: "QosProbeColdPolicy",
        in_port: "probe_sample",
        out_port: "probe_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/qos_circuit.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.qos.pli_recovery",
        tier: "L1",
        cold_policy: "PliRecoveryColdPolicy",
        in_port: "pli_recovery_request",
        out_port: "pli_recovery_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/qos_circuit.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.qos.tick",
        tier: "L2",
        cold_policy: "QosTickColdPolicy",
        in_port: "qos_tick_entry",
        out_port: "qos_tick_output",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/qos_circuit.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.ice.schedule",
        tier: "L1",
        cold_policy: "IceScheduleColdPolicy",
        in_port: "ice_candidate",
        out_port: "ice_candidate_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ice_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.pacer.policy",
        tier: "L1",
        cold_policy: "PacerColdPolicy",
        in_port: "pacer_request",
        out_port: "pacer_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/pacer_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.scenario.fsm_select",
        tier: "L2",
        cold_policy: "ScenarioFsmColdPolicy",
        in_port: "scenario_transition_request",
        out_port: "selected_scenario_policy",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/scenario.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.route.transition",
        tier: "L1",
        cold_policy: "NetworkRouteColdPolicy",
        in_port: "route_transition_request",
        out_port: "route_transition_decision",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_fsm.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stream_start.codec_negotiation",
        tier: "L2",
        cold_policy: "CodecNegotiationColdPolicy",
        in_port: "codec_negotiation_hot",
        out_port: "codec_negotiation_action",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/media_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_route.ice_policy",
        tier: "L1",
        cold_policy: "ClientIcePolicyCold",
        in_port: "client_ice_policy_input",
        out_port: "client_ice_policy_output",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_route.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_route.path_classify",
        tier: "L1",
        cold_policy: "ClientPathClassifyCold",
        in_port: "raw_network_path_label",
        out_port: "classified_network_path_kind",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_route.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_route.transition",
        tier: "L2",
        cold_policy: "ClientTransitionPlanCold",
        in_port: "evaluated_fsm_table_outcome",
        out_port: "network_route_transition_result",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_route.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_abr.smooth_scale",
        tier: "L1",
        cold_policy: "SmoothBitrateScaleCold",
        in_port: "abr_smooth_bitrate_facts",
        out_port: "abr_smooth_bitrate_scale",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_abr.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_abr.codec_negotiation",
        tier: "L1",
        cold_policy: "Stateless",
        in_port: "client_codec_request",
        out_port: "client_codec_negotiation",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_abr.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_abr.loss_attribution",
        tier: "L1",
        cold_policy: "AbrLossAttributionCold",
        in_port: "abr_loss_attribution_facts",
        out_port: "abr_loss_attribution_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_abr.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_abr.auto_route_switch",
        tier: "L1",
        cold_policy: "AbrAutoRouteSwitchCold",
        in_port: "abr_auto_route_facts",
        out_port: "abr_auto_route_recommendation",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_abr.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_abr.step",
        tier: "L1",
        cold_policy: "AbrStepPhaseCold",
        in_port: "abr_step_phase_facts",
        out_port: "abr_step_phase_action",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_abr.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.prober.record_result",
        tier: "L2",
        cold_policy: "PathProberColdPolicy",
        in_port: "probe_record_request",
        out_port: "probe_record_next_health",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/path_prober.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.prober.rollback_penalty",
        tier: "L1",
        cold_policy: "PathProberColdPolicy",
        in_port: "prober_rollback_request",
        out_port: "prober_rollback_health",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/path_prober.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.prober.select_path",
        tier: "L2",
        cold_policy: "PathProberColdPolicy",
        in_port: "prober_select_request",
        out_port: "prober_selection_result",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/path_prober.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.prober.evaluate_post_switch",
        tier: "L2",
        cold_policy: "PathProberColdPolicy",
        in_port: "post_switch_eval_request",
        out_port: "post_switch_verdict",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/path_prober.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.relay_dir.validate_update",
        tier: "L2",
        cold_policy: "RelayDirectoryColdPolicy",
        in_port: "relay_update_request",
        out_port: "relay_update_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/relay_directory.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.relay_dir.normalize_endpoints",
        tier: "L2",
        cold_policy: "RelayDirectoryColdPolicy",
        in_port: "relay_normalize_request",
        out_port: "relay_endpoint_candidates",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/relay_directory.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.relay_dir.normalize_sessions",
        tier: "L2",
        cold_policy: "RelayDirectoryColdPolicy",
        in_port: "relay_normalize_request",
        out_port: "relay_session_snapshots",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/relay_directory.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.relay_dir.normalize_apps",
        tier: "L2",
        cold_policy: "RelayDirectoryColdPolicy",
        in_port: "relay_normalize_request",
        out_port: "relay_registered_apps",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/relay_directory.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.relay_dir.filter_by_app_id",
        tier: "L2",
        cold_policy: "RelayDirectoryColdPolicy",
        in_port: "relay_filter_request",
        out_port: "relay_filter_directory",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/relay_directory.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.semantics_target",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "target_semantics_request",
        out_port: "target_semantics_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.semantics_groups",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "semantics_groups_request",
        out_port: "semantics_groups_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.semantics_default_target",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "default_target_request",
        out_port: "default_target_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.display_source_size",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "display_source_size_request",
        out_port: "display_source_size_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.media_content_rect",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "media_content_rect_request",
        out_port: "media_content_rect_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.aspect_rect",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "aspect_rect_request",
        out_port: "aspect_rect_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.zoomed_content_rect",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "zoomed_content_rect_request",
        out_port: "zoomed_content_rect_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.canvas_pixel_size",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "canvas_pixel_size_request",
        out_port: "canvas_pixel_size_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.normalized_point",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "normalized_point_request",
        out_port: "normalized_point_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.tiled_viewer_crop",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "tiled_viewer_crop_request",
        out_port: "tiled_viewer_crop_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.preview_slots",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "preview_slots_request",
        out_port: "preview_slots_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_bitrate",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "stream_bitrate_request",
        out_port: "stream_bitrate_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.playout_delay",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "playout_delay_request",
        out_port: "playout_delay_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.dynamic_playout_delay",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "dynamic_playout_request",
        out_port: "dynamic_playout_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.ice_direct_tier",
        tier: "L2",
        cold_policy: "RemoteWindowSemanticsColdPolicy",
        in_port: "ice_direct_tier_request",
        out_port: "ice_direct_tier_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_semantics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow { chip_id: "cli.argv.normalize", tier: "L2", cold_policy: "CliClientColdPolicy", in_port: "raw_argv", out_port: "normalized_args", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_auth.bootstrap", tier: "L2", cold_policy: "CliClientColdPolicy", in_port: "cli_auth_bootstrap_facts", out_port: "cli_auth_bootstrap_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_exec.session_select", tier: "L2", cold_policy: "CliClientColdPolicy", in_port: "cli_exec_session_select_facts", out_port: "cli_exec_session_select_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_hub.command_dispatch", tier: "L2", cold_policy: "CliHubColdPolicy", in_port: "cli_hub_command_dispatch_facts", out_port: "cli_hub_command_dispatch_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_hub.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_hub.ttl_parse", tier: "L2", cold_policy: "CliHubColdPolicy", in_port: "cli_hub_ttl_parse_facts", out_port: "cli_hub_ttl_parse_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_hub.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_hub.backend_admission", tier: "L2", cold_policy: "CliHubColdPolicy", in_port: "cli_hub_backend_admission_facts", out_port: "cli_hub_backend_admission_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_hub.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_hub.option_classify", tier: "L2", cold_policy: "CliHubColdPolicy", in_port: "cli_hub_option_classify_facts", out_port: "cli_hub_option_classify_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_hub.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_sync.publish_entry_diff", tier: "L2", cold_policy: "CliSyncColdPolicy", in_port: "sync_publish_entry_delta_facts", out_port: "sync_publish_entry_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_sync.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_sync.pull_entry_disposition", tier: "L2", cold_policy: "CliSyncColdPolicy", in_port: "sync_pull_entry_local_facts", out_port: "sync_pull_entry_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_sync.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_sync.pull_prune_policy", tier: "L2", cold_policy: "CliSyncColdPolicy", in_port: "sync_pull_prune_facts", out_port: "sync_pull_prune_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_sync.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_sync.os_scheduler_backend", tier: "L2", cold_policy: "CliSyncColdPolicy", in_port: "sync_os_scheduler_env_facts", out_port: "sync_os_scheduler_backend_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_sync.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_connection.target_response_settle", tier: "L2", cold_policy: "CliConnectionColdPolicy", in_port: "cli_target_response_context", out_port: "cli_target_response_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_connection.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_connection.mux_ready_admission", tier: "L2", cold_policy: "CliConnectionColdPolicy", in_port: "mux_ready_handshake_context", out_port: "mux_ready_admission_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_connection.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_connection.channel_opened_admission", tier: "L2", cold_policy: "CliConnectionColdPolicy", in_port: "channel_opened_frame_context", out_port: "channel_opened_admission_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_connection.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_connection.mux_error_disposition", tier: "L2", cold_policy: "CliConnectionColdPolicy", in_port: "mux_error_frame_context", out_port: "mux_error_disposition_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_connection.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_mirror.effective_bounds", tier: "L2", cold_policy: "CliMirrorConsumerColdPolicy", in_port: "mirror_bounds_authority_facts", out_port: "mirror_bounds_source", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_mirror_consumer.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_mirror.visible_request_route", tier: "L2", cold_policy: "CliMirrorConsumerColdPolicy", in_port: "mirror_visible_demand_facts", out_port: "mirror_visible_request_route", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_mirror_consumer.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_mirror.head_epoch_transition", tier: "L2", cold_policy: "CliMirrorConsumerColdPolicy", in_port: "mirror_head_revision_facts", out_port: "mirror_head_epoch_transition", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_mirror_consumer.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_mirror.frame_rejection", tier: "L2", cold_policy: "CliMirrorConsumerColdPolicy", in_port: "mirror_frame_rejection_facts", out_port: "mirror_frame_rejection_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_mirror_consumer.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slots.server_match", tier: "L2", cold_policy: "CliSlotsColdPolicy", in_port: "slot_server_match_facts", out_port: "slot_server_match_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slots.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slots.session_match", tier: "L2", cold_policy: "CliSlotsColdPolicy", in_port: "slot_session_match_facts", out_port: "slot_session_match_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slots.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slots.preview_verification", tier: "L2", cold_policy: "CliSlotsColdPolicy", in_port: "slot_preview_verify_facts", out_port: "slot_preview_verify_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slots.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slots.mutation_outcome", tier: "L2", cold_policy: "CliSlotsColdPolicy", in_port: "slot_mutation_outcome_facts", out_port: "slot_mutation_outcome_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slots.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slot_cli.binding_preflight", tier: "L2", cold_policy: "CliSlotCliColdPolicy", in_port: "cli_slot_binding_preflight_facts", out_port: "cli_slot_binding_preflight_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slot_cli.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slot_cli.list_projection", tier: "L2", cold_policy: "CliSlotCliColdPolicy", in_port: "cli_slot_list_projection_facts", out_port: "cli_slot_list_projection_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slot_cli.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slot_cli.sync_scope", tier: "L2", cold_policy: "CliSlotCliColdPolicy", in_port: "cli_slot_sync_scope_facts", out_port: "cli_slot_sync_scope_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slot_cli.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_slot_cli.set_and_preview", tier: "L2", cold_policy: "CliSlotCliColdPolicy", in_port: "cli_slot_set_and_preview_facts", out_port: "cli_slot_set_and_preview_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_slot_cli.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_account_client.slot_server_error", tier: "L2", cold_policy: "CliAccountClientColdPolicy", in_port: "account_slot_server_error_facts", out_port: "account_slot_server_error_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_account_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_account_client.slot_http_action", tier: "L2", cold_policy: "CliAccountClientColdPolicy", in_port: "account_slot_http_action_facts", out_port: "account_slot_http_action_text", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_account_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_account_client.http_response_gate", tier: "L2", cold_policy: "CliAccountClientColdPolicy", in_port: "account_http_response_gate_facts", out_port: "account_http_response_gate_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_account_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_account_client.relay_url_validate", tier: "L2", cold_policy: "CliAccountClientColdPolicy", in_port: "account_relay_url_facts", out_port: "account_relay_url_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_account_client.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_app_messaging.cli_error_code", tier: "L2", cold_policy: "CliAppMessagingColdPolicy", in_port: "app_cli_error_code_facts", out_port: "mapped_app_error_code", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_app_messaging.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_app_messaging.frame_exit_code", tier: "L2", cold_policy: "CliAppMessagingColdPolicy", in_port: "app_frame_exit_code_facts", out_port: "app_frame_exit_code", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_app_messaging.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_app_messaging.file_start_continuation", tier: "L2", cold_policy: "CliAppMessagingColdPolicy", in_port: "app_file_start_continuation_facts", out_port: "app_file_start_continuation_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_app_messaging.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_app_messaging.file_chunk_step", tier: "L2", cold_policy: "CliAppMessagingColdPolicy", in_port: "app_file_chunk_step_facts", out_port: "app_file_chunk_step_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_app_messaging.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_daemon_management.public_manifest_validation", tier: "L2", cold_policy: "CliDaemonManagementColdPolicy", in_port: "daemon_public_manifest_facts", out_port: "daemon_public_manifest_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_daemon_management.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_daemon_management.payload_compatibility", tier: "L2", cold_policy: "CliDaemonManagementColdPolicy", in_port: "daemon_payload_compat_facts", out_port: "daemon_payload_compat_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_daemon_management.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_daemon_management.darwin_helper_probe", tier: "L2", cold_policy: "CliDaemonManagementColdPolicy", in_port: "daemon_native_probe_facts", out_port: "daemon_native_probe_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_daemon_management.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_daemon_management.readonly_command_preflight", tier: "L2", cold_policy: "CliDaemonManagementColdPolicy", in_port: "daemon_readonly_preflight_facts", out_port: "daemon_readonly_preflight_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_daemon_management.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_terminal_session.local_command_route", tier: "L2", cold_policy: "CliTerminalSessionColdPolicy", in_port: "cli_local_command_facts", out_port: "cli_local_command_route_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_terminal_session.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_terminal_session.connection_event_route", tier: "L2", cold_policy: "CliTerminalSessionColdPolicy", in_port: "cli_connection_event_facts", out_port: "cli_connection_event_action", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_terminal_session.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_terminal_session.exit_synthesis", tier: "L2", cold_policy: "CliTerminalSessionColdPolicy", in_port: "cli_terminal_exit_facts", out_port: "cli_terminal_exit_result", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_terminal_session.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "cli_terminal_session.stage_failure_policy", tier: "L2", cold_policy: "CliTerminalSessionColdPolicy", in_port: "cli_stage_failure_facts", out_port: "cli_stage_failure_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/cli_terminal_session.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.http_auth_gate", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_http_route_match_context", out_port: "relay_http_auth_gate_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.host_registration_admit", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_host_ws_registration_request", out_port: "relay_host_ws_registration_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.client_peer_admit", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_client_peer_ws_request", out_port: "relay_client_peer_lease_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.host_envelope_route", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_host_ws_envelope", out_port: "relay_host_envelope_route_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.update_static_serve", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_update_static_request", out_port: "relay_update_static_serve_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.device_stream_frame_policy", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_device_stream_frame_request", out_port: "relay_device_stream_frame_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay.client_signal_forward", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_client_signal_forward_request", out_port: "relay_client_signal_forward_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.challenge_consume", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_machine_challenge_attempt", out_port: "relay_machine_challenge_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.offline_device_cleanup", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_device_cleanup_candidate", out_port: "relay_device_cleanup_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.machine_enroll", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_machine_enroll_context", out_port: "relay_machine_enroll_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.machine_access_gate", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_machine_access_request", out_port: "relay_machine_access_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.account_auth", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_account_auth_request", out_port: "relay_account_auth_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.token_lifecycle", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_token_lifecycle_request", out_port: "relay_token_lifecycle_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.token_retention", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_token_retention_bucket", out_port: "relay_token_retention_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "relay_store.daemon_directory_projection", tier: "L2", cold_policy: "AndroidTraversalRelayColdPolicy", in_port: "relay_daemon_directory_state", out_port: "relay_daemon_directory_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/android_traversal_relay.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "app_stream_routing.decide.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "app_stream_routing_facts", out_port: "app_stream_routing_action", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "display_app_mover.resolve.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "display_app_mover_facts", out_port: "display_app_mover_mode", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "focus_canvas.backend.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "focus_canvas_backend_facts", out_port: "focus_canvas_backend", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "focus_canvas.atlas_uv_crop.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "atlas_focus_uv_crop_params", out_port: "atlas_focus_uv_crop", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "game_mode.profile.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "game_mode_profile_facts", out_port: "game_mode_profile_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "game_mode.capture_policy.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "game_mode_capture_facts", out_port: "game_mode_capture_policy", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "game_mode.capture_bounds.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "game_mode_capture_bounds_facts", out_port: "game_mode_capture_bounds", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "gamepad.input_projection.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "gamepad_raw_state", out_port: "gamepad_input_event", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_audio.command.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "remote_audio_command_facts", out_port: "remote_audio_command", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "source_picker.visible_kinds.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "source_picker_visible_kinds_facts", out_port: "source_picker_visible_kinds", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "source_picker.shared_group_visibility.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "source_picker_shared_group_facts", out_port: "source_picker_shared_group_visibility", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "source_picker.launcher_actions.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "source_picker_launcher_facts", out_port: "source_picker_launcher_actions", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "stage.side_gutter.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "stage_side_gutter_facts", out_port: "stage_side_gutter_layout", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "atlas_strategy.normalize.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "atlas_strategy_raw", out_port: "atlas_strategy_normalized", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "atlas_strategy.spec.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "atlas_strategy_request", out_port: "atlas_strategy_spec", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "atlas_strategy.decompose.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "atlas_strategy_axes_request", out_port: "atlas_strategy_axes", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "atlas_strategy.from_axes.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "atlas_strategy_axes_facts", out_port: "atlas_strategy_from_axes", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "stream.visibility.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "stream_visibility_facts", out_port: "stream_visibility_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "thumbnail.canvas_projection.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "thumbnail_projection_facts", out_port: "thumbnail_draw_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "virtual_controls.tap_action.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "virtual_control_tap_widget", out_port: "virtual_control_tap_action", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "virtual_controls.drag_mode.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "virtual_control_drag_facts", out_port: "virtual_control_drag_mode", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "virtual_display.size_validation.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "virtual_display_dimensions", out_port: "virtual_display_validation_error", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios_host.bind_adapter", tier: "L2", cold_policy: "HostColdPolicy", in_port: "raw_pair", out_port: "verified_pair", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios.native_host.admit_bridges", tier: "L2", cold_policy: "HostColdPolicy", in_port: "raw_deps", out_port: "verified_deps", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.workspace.target_admit", tier: "L2", cold_policy: "HostColdPolicy", in_port: "request", out_port: "admitted_target", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.remote_access_client", tier: "L2", cold_policy: "HostColdPolicy", in_port: "arc.request", out_port: "arc.windows_remote_access_result", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.profile.normalize", tier: "L2", cold_policy: "HostColdPolicy", in_port: "profile_request", out_port: "normalized_profile", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.profile.validate", tier: "L2", cold_policy: "HostColdPolicy", in_port: "profile_validate_request", out_port: "profile_validation", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.workspace.open_plan", tier: "L2", cold_policy: "HostColdPolicy", in_port: "workspace_open_request", out_port: "workspace_open_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.workspace.close_plan", tier: "L2", cold_policy: "HostColdPolicy", in_port: "workspace_close_request", out_port: "workspace_close_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "windows.workspace.move_plan", tier: "L2", cold_policy: "HostColdPolicy", in_port: "workspace_move_request", out_port: "workspace_move_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios.host.lifecycle_signal", tier: "L2", cold_policy: "HostColdPolicy", in_port: "ios_lifecycle_request", out_port: "ios_lifecycle_validation", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios.device.app_state", tier: "L2", cold_policy: "HostColdPolicy", in_port: "ios_app_state_request", out_port: "ios_app_state_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios.ime.project_context", tier: "L2", cold_policy: "HostColdPolicy", in_port: "ios_ime_request", out_port: "ios_ime_context", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios.permissions.validate", tier: "L2", cold_policy: "HostColdPolicy", in_port: "ios_permission_request", out_port: "ios_permission_validation", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "ios.host.control_payload", tier: "L2", cold_policy: "HostColdPolicy", in_port: "ios_control_payload_request", out_port: "ios_control_payload_validation", effect: "Pure", owner: "rust/crates/zterm-network/src/host_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_keyboard.shell_height.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "shell_height_facts", out_port: "shell_height_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_keyboard.toggle.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "keyboard_toggle_facts", out_port: "keyboard_toggle_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_keyboard.ime_emit.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "ime_emit_facts", out_port: "ime_emit_gate", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_keyboard.ime_key_route.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "ime_key_facts", out_port: "ime_key_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_quickbar.shell_surface.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "quickbar_surface_facts", out_port: "quickbar_surface_state", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_quickbar.draft_sync.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "quickbar_draft_facts", out_port: "quickbar_draft_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_quickbar.split_tool.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "quickbar_split_facts", out_port: "quickbar_split_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_quickbar.file_attach.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "quickbar_attach_facts", out_port: "quickbar_attach_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_quickbar.row_layout.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "quickbar_orientation_facts", out_port: "quickbar_row_layout_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_page.pane_attach_admission.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "pane_attach_input", out_port: "pane_attach_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_page.tab_swipe.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "tab_swipe_input", out_port: "tab_swipe_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_page.workspace_pane_close.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "pane_close_input", out_port: "pane_close_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_page.workspace_restore.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "workspace_restore_input", out_port: "workspace_restore_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.video_primary_mode.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "video_render_hot_facts", out_port: "video_render_mode_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.target_select.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "overlay_target_select_facts", out_port: "overlay_target_select_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.fresh_target_match.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "fresh_target_candidate_counts", out_port: "fresh_target_match_source", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.stream_setup_admit.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_setup_request_facts", out_port: "stream_setup_admission_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_stream_starter.admission_intent.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_start_admission_facts", out_port: "stream_start_admission_intent", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_stream_starter.video_profile_mode.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_start_video_profile_facts", out_port: "stream_start_video_profile_mode", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_stream_starter.launch_dispatch.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_start_launch_facts", out_port: "stream_start_launch_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_stream_starter.settlement_policy.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_start_settlement_facts", out_port: "stream_start_settlement_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_view.mirror_fixed_bounds.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "mirror_fixed_bounds_input", out_port: "mirror_fixed_bounds_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_view.follow_scroll_guard.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "follow_scroll_guard_input", out_port: "follow_scroll_guard_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_view.surface_layer_style.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "surface_layer_style_input", out_port: "surface_layer_style_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal_view.follow_scroll_target.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "follow_scroll_target_input", out_port: "follow_scroll_target_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.close_dialog.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "close_dialog_facts", out_port: "close_dialog_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.aspect_resize.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "aspect_resize_facts", out_port: "aspect_resize_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_overlay.controller_disposition.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "controller_disposition_facts", out_port: "controller_disposition_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.input_enqueue_plan.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "raw_remote_window_input", out_port: "remote_window_input_enqueue_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.input_ack_disposition.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "remote_window_input_ack_frame", out_port: "remote_window_input_ack_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.workspace_atlas_verify.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_start_reply_context", out_port: "workspace_atlas_verification", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.quality_settle_outcome.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "stream_quality_result_status", out_port: "stream_quality_settle_outcome", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.zoom_capture_factor.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "zoom_scale_observation", out_port: "zoom_capture_factor_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.video_pressure_classify.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "receiver_stats_sample", out_port: "classified_video_pressure", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.video_adaptive_step.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "adaptive_step_facts", out_port: "adaptive_step_outcome", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window.initial_network_profile.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "network_quality_hint", out_port: "initial_network_tier", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.source_rect.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "surface_source_facts", out_port: "surface_source_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.pinch_disposition.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "pinch_facts", out_port: "pinch_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.classic_double_tap.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "double_tap_facts", out_port: "double_tap_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.wheel_route.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "wheel_facts", out_port: "wheel_route", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.workspace_pinch_stage.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "workspace_pinch_facts", out_port: "workspace_pinch_stage_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.pinch_fullscreen_mode.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "pinch_fullscreen_facts", out_port: "pinch_fullscreen_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_surface.long_press_action.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "surface_long_press_facts", out_port: "surface_long_press_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_docks.composer_ime.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "composer_ime_facts", out_port: "composer_ime_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_docks.draft_ack.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "draft_ack_facts", out_port: "draft_ack_settlement", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_docks.occlusion.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "dock_occlusion_facts", out_port: "dock_occlusion_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "remote_window_docks.pc_key_dispatch.chips", tier: "L2", cold_policy: "AndroidTerminalColdPolicy", in_port: "pc_key_facts", out_port: "pc_key_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_terminal_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_buffer_helpers.frame_repair_preflight.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "buffer_frame_repair_preflight_facts", out_port: "buffer_frame_repair_preflight_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_buffer_helpers.frame_rejection_disposition.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "buffer_frame_rejection_facts", out_port: "buffer_frame_rejection_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_buffer_helpers.post_apply_visible_range.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "buffer_post_apply_visible_range_facts", out_port: "buffer_post_apply_visible_range_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_buffer_helpers.full_tail_authority.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "buffer_full_tail_authority_facts", out_port: "buffer_is_authoritative_full_tail", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "buffer.head_pull_plan.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "buffer_head_snapshot", out_port: "buffer_head_pull_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "buffer.pull_suppression_gate.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "pull_request_candidate", out_port: "pull_suppression_outcome", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "buffer.sync_epoch_gate.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "resolved_sync_epoch_facts", out_port: "sync_epoch_gate_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "buffer.post_apply_followup.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "post_apply_gap_facts", out_port: "post_apply_followup_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.connect_reuse_disposition.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "transport_reuse_plan", out_port: "connect_reuse_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.close_disposition.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "session_close_context", out_port: "session_close_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.schedule_reconnect_gate.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "schedule_reconnect_request", out_port: "schedule_reconnect_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_remote_window.transport_poll.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "remote_window_transport_poll_facts", out_port: "remote_window_transport_poll_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_remote_window.media_ice_route.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "remote_window_media_ice_facts", out_port: "remote_window_media_ice_route_key", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_remote_window.stream_start_preflight.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "remote_window_stream_start_preflight_facts", out_port: "remote_window_stream_start_preflight_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_remote_window.payload_envelope.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "remote_window_payload_envelope_facts", out_port: "remote_window_payload_envelope_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transfer.image_paste_lane.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "image_paste_lane_request_facts", out_port: "image_paste_lane_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transfer.target_paste_receipt.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "target_paste_receipt_frame_facts", out_port: "target_paste_receipt_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transfer.paste_transport_recovery.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "paste_transport_recovery_facts", out_port: "paste_transport_recovery_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transfer.http_eligibility.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "direct_http_transfer_endpoint_facts", out_port: "direct_http_transfer_eligibility_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transfer.http_response.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "direct_http_response_status_facts", out_port: "direct_http_response_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.mux_channel_close.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "mux_channel_close_signal", out_port: "mux_channel_close_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.mux_channel_control_status.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "control_session_list", out_port: "control_status_outcome", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.target_failure_route.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "target_failure_event", out_port: "target_failure_route", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.target_mux_channel_failure.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "channel_failure_facts", out_port: "channel_replay_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.mux_open_intent_admit.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "mux_open_intent_facts", out_port: "mux_open_intent_admission", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.mux_channel_opened_admit.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "mux_channel_opened_frame", out_port: "mux_channel_opened_admission", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session.mux_ready_dispatch_gate.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "mux_ready_channel_context", out_port: "mux_ready_dispatch_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transport.network_signal_sweep.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "target_network_signal_observation", out_port: "target_network_signal_sweep_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transport.network_probe_admission.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "target_probe_socket_context", out_port: "target_probe_admission_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transport.network_probe_failure_route.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "target_probe_failure_context", out_port: "target_probe_failure_route_action", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "session_transport.live_buffer_admission.chips", tier: "L2", cold_policy: "AndroidSessionColdPolicy", in_port: "session_live_buffer_context", out_port: "session_live_buffer_admission", effect: "Pure", owner: "rust/crates/zterm-network/src/android_session_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac.bridge_envelope.admit", tier: "L2", cold_policy: "MacColdPolicy", in_port: "raw_frame", out_port: "admitted_frame", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_shell.ota_progress.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "ota_progress_input", out_port: "ota_progress_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_shell.ota_check_outcome.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "ota_check_input", out_port: "ota_check_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_shell.restore_disposition.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "restore_disposition_input", out_port: "restore_disposition_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_shell.draft_save_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "draft_save_input", out_port: "draft_save_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_shell.tab_runtime_ensure.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "tab_runtime_ensure_input", out_port: "tab_runtime_ensure_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_shell.shared_workspace_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "shared_workspace_input", out_port: "shared_workspace_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_network_diagnostics.self_test_verdict.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_diag_self_test_probe_facts", out_port: "mac_diag_self_test_probe_verdict", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_network_diagnostics.target_identity.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_diag_target_identity_facts", out_port: "mac_diag_target_identity_source", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_network_diagnostics.upload_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_diag_upload_route_facts", out_port: "mac_diag_upload_route_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_network_diagnostics.store_flush_and_cache.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_diag_store_policy_facts", out_port: "mac_diag_store_policy_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_quickbar.shortcut_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "quickbar_shortcut_descriptor", out_port: "quickbar_shortcut_route_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_quickbar.button_action.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "quickbar_button_action_input", out_port: "quickbar_button_action_output", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_quickbar.drag_commit.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "quickbar_drag_input", out_port: "quickbar_drag_output", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_rail.source_label.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "rail_source_label_input", out_port: "rail_source_label_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_rail.action_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "rail_action_route_input", out_port: "rail_action_route_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_rail.status_tone.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "rail_status_tone_input", out_port: "rail_status_tone_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_rail.video_option_update.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "rail_video_option_input", out_port: "rail_video_option_patch", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.ice_candidate_policy.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "ice_candidate_route_facts", out_port: "ice_candidate_allowed", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.ice_path_label.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "ice_pair_address_facts", out_port: "ice_pair_path_label", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.transport_recovery.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "transport_status_transition_facts", out_port: "transport_recovery_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.stream_start_mode.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "stream_start_transition_facts", out_port: "stream_start_execution_mode", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.silent_recovery.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "silent_recovery_facts", out_port: "silent_recovery_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.targets_catalog.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "targets_catalog_facts", out_port: "targets_catalog_disposition", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.stop_settlement.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "stream_stop_facts", out_port: "stream_stop_settlement", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.stage_viewport_geometry.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "stage_viewport_facts", out_port: "stage_viewport_geometry", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.stage_intercepted_key.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "intercepted_key_event", out_port: "intercepted_key_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.stage_menu_anchor.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "menu_anchor_facts", out_port: "menu_anchor_styles", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_remote_window.stage_slot_crop.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "slot_crop_candidates", out_port: "resolved_slot_crop", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_settings_menu.file_hub_view.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "settings_file_hub_view_input", out_port: "settings_file_hub_view_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_settings_menu.profile_sync_view.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "settings_profile_sync_input", out_port: "settings_profile_sync_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_ui_hierarchy.pane_micro_header.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "pane_micro_header_facts", out_port: "pane_micro_header_projection", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_ui_hierarchy.dual_switcher_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "dual_switcher_selection_facts", out_port: "dual_switcher_route_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_ui_hierarchy.four_corner_capsule.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "stage_corner_interaction", out_port: "stage_corner_layout_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_ui_hierarchy.input_corner_tab.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "input_corner_tab_request", out_port: "input_corner_tab_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.tab_close.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "workbench_tab_close_facts", out_port: "workbench_tab_close_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.connection_open_route.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "workbench_connection_open_facts", out_port: "workbench_connection_open_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.tiled_sync.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "workbench_tiled_sync_facts", out_port: "workbench_tiled_sync_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.target_resolve.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "workbench_tab_target_facts", out_port: "workbench_tab_target_source", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.app_tab_lifecycle.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "app_tab_lifecycle_facts", out_port: "app_tab_lifecycle_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.pane_mutation.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "pane_mutation_facts", out_port: "pane_mutation_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.pane_split.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "pane_split_facts", out_port: "pane_split_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workbench.tab_move.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "tab_move_facts", out_port: "tab_move_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workspace_store.tree_upgrade.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_workspace_tree_upgrade_facts", out_port: "mac_workspace_tree_upgrade_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workspace_store.tab_creation.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_workspace_tab_creation_facts", out_port: "mac_workspace_tab_creation_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workspace_store.tab_open.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_workspace_tab_open_facts", out_port: "mac_workspace_tab_open_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_workspace_store.tab_close.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_workspace_store_tab_close_facts", out_port: "mac_workspace_store_tab_close_action", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_rule.exact_strict_null.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_rule_exact_strict_null_request", out_port: "mac_rule_exact_strict_null_row", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_rule.numeric_range.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_rule_numeric_range_request", out_port: "mac_rule_numeric_range_row", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_display.preset_parse.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_display_preset_parse_request", out_port: "mac_display_preset_parse_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_display.recommend_layout.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_display_recommend_layout_request", out_port: "mac_display_recommend_layout_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_display.projection_plan.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_display_projection_plan_request", out_port: "mac_display_projection_plan_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_display.window_action.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_display_window_action_request", out_port: "mac_display_window_action_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_display.collapsed_pill_bounds.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_display_collapsed_pill_bounds_request", out_port: "mac_display_collapsed_pill_bounds_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_pane.drop_zone.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_pane_drop_zone_request", out_port: "mac_pane_drop_zone_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_pane.drop_preview_style.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_pane_drop_preview_style_request", out_port: "mac_pane_drop_preview_style_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_pane.layout_rects.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_pane_layout_rects_request", out_port: "mac_pane_layout_rects_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_floating.orientation.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_floating_orientation_request", out_port: "mac_floating_orientation_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_floating.format_label.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_floating_format_label_request", out_port: "mac_floating_format_label_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_floating.aspect_resolve.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_floating_aspect_resolve_request", out_port: "mac_floating_aspect_resolve_result", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "shared_business.terminal_cache_trim.chips", tier: "L2", cold_policy: "SharedBusinessColdPolicy", in_port: "shared_terminal_cache_trim_input", out_port: "shared_terminal_cache_trim_output", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_business_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "shared_business.terminal_local_window.chips", tier: "L2", cold_policy: "SharedBusinessColdPolicy", in_port: "shared_terminal_local_window_input", out_port: "shared_terminal_local_window_output", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_business_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "shared_business.terminal_update_kind.chips", tier: "L2", cold_policy: "SharedBusinessColdPolicy", in_port: "shared_terminal_update_kind_input", out_port: "shared_terminal_update_kind_output", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_business_chips.rs", sealed_ref: "" },
    ChipRegistryRow {
        chip_id: "hub.best_route",
        tier: "L2",
        cold_policy: "HubPolicyColdPolicy",
        in_port: "best_route_request",
        out_port: "best_route_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/hub_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "hub.storage_selection",
        tier: "L2",
        cold_policy: "HubPolicyColdPolicy",
        in_port: "storage_selection_request",
        out_port: "storage_selection_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/hub_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "hub.clipboard_filter",
        tier: "L2",
        cold_policy: "HubPolicyColdPolicy",
        in_port: "clipboard_filter_request",
        out_port: "clipboard_filter_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/hub_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "hub.clipboard_idempotent_sync",
        tier: "L2",
        cold_policy: "HubPolicyColdPolicy",
        in_port: "clipboard_idempotent_sync_request",
        out_port: "clipboard_idempotent_sync_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/hub_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.atlas_grid",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "atlas_grid_request",
        out_port: "atlas_grid_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.host_resolve",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "host_resolve_request",
        out_port: "host_resolve_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.desktop_arrangement",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "desktop_arrangement_request",
        out_port: "desktop_arrangement_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.phone_window_pool",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "phone_window_pool_request",
        out_port: "phone_window_pool_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.sync_status",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "sync_status_request",
        out_port: "sync_status_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.upload_action",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "upload_action_request",
        out_port: "upload_action_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.download_action",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "download_action_request",
        out_port: "download_action_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace.adaptive_stage",
        tier: "L2",
        cold_policy: "SyncedLayoutColdPolicy",
        in_port: "adaptive_stage_request",
        out_port: "adaptive_stage_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_synced_layout.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.app_name",
        tier: "L2",
        cold_policy: "LastStreamTargetColdPolicy",
        in_port: "app_name_request",
        out_port: "app_name_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/last_stream_target.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.app_identity_matches",
        tier: "L2",
        cold_policy: "LastStreamTargetColdPolicy",
        in_port: "app_identity_matches_request",
        out_port: "app_identity_matches_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/last_stream_target.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.app_target_resolve",
        tier: "L2",
        cold_policy: "LastStreamTargetColdPolicy",
        in_port: "app_target_resolve_request",
        out_port: "app_target_resolve_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/last_stream_target.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.target_match",
        tier: "L2",
        cold_policy: "LastStreamTargetColdPolicy",
        in_port: "target_match_request",
        out_port: "target_match_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/last_stream_target.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.selection_decision",
        tier: "L2",
        cold_policy: "LastStreamTargetColdPolicy",
        in_port: "selection_decision_request",
        out_port: "selection_decision_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/last_stream_target.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_fsm_enabled_ops",
        tier: "L2",
        cold_policy: "RemoteWindowStreamColdPolicy",
        in_port: "stream_enabled_ops_request",
        out_port: "stream_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_stream.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_fsm_transition",
        tier: "L2",
        cold_policy: "RemoteWindowStreamColdPolicy",
        in_port: "stream_transition_request",
        out_port: "stream_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_stream.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_legacy_phase",
        tier: "L2",
        cold_policy: "RemoteWindowStreamColdPolicy",
        in_port: "legacy_phase_request",
        out_port: "legacy_phase_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_stream.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.resolve_path_order",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_path_order_request",
        out_port: "traversal_path_order_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.normalize_transport_mode",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_transport_mode_request",
        out_port: "traversal_transport_mode_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.infer_direct_path",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_direct_path_request",
        out_port: "traversal_direct_path_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.is_likely_tailscale",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_tailscale_host_request",
        out_port: "traversal_tailscale_host_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.endpoint_matches_daemon",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_endpoint_daemon_match_request",
        out_port: "traversal_endpoint_daemon_match_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.allowed_auto_ws_candidate",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_auto_ws_candidate_request",
        out_port: "traversal_auto_ws_candidate_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.turn_ice_servers",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_turn_ice_request",
        out_port: "traversal_ice_servers_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal_config.direct_ice_servers",
        tier: "L2",
        cold_policy: "TraversalConfigColdPolicy",
        in_port: "traversal_direct_ice_request",
        out_port: "traversal_ice_servers_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_config.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_health.build_key",
        tier: "L2",
        cold_policy: "RouteHealthColdPolicy",
        in_port: "route_health_build_key_request",
        out_port: "route_health_key_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_health.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_health.is_expired",
        tier: "L2",
        cold_policy: "RouteHealthColdPolicy",
        in_port: "route_health_expired_request",
        out_port: "route_health_expired_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_health.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_health.matches_scope",
        tier: "L2",
        cold_policy: "RouteHealthColdPolicy",
        in_port: "route_health_matches_scope_request",
        out_port: "route_health_matches_scope_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_health.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_health.smooth_rtt",
        tier: "L2",
        cold_policy: "RouteHealthColdPolicy",
        in_port: "route_health_smooth_rtt_request",
        out_port: "route_health_smooth_rtt_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_health.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_health.failure_status",
        tier: "L2",
        cold_policy: "RouteHealthColdPolicy",
        in_port: "route_health_failure_status_request",
        out_port: "route_health_failure_status_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_health.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "endpoint_host.parse",
        tier: "L2",
        cold_policy: "EndpointHostColdPolicy",
        in_port: "endpoint_host_parse_request",
        out_port: "endpoint_host_parse_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/endpoint_host.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "endpoint_host.private_lan",
        tier: "L2",
        cold_policy: "EndpointHostColdPolicy",
        in_port: "endpoint_host_private_lan_request",
        out_port: "endpoint_host_private_lan_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/endpoint_host.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "endpoint_host.loopback",
        tier: "L2",
        cold_policy: "EndpointHostColdPolicy",
        in_port: "endpoint_host_loopback_request",
        out_port: "endpoint_host_loopback_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/endpoint_host.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "endpoint_host.split_port",
        tier: "L2",
        cold_policy: "EndpointHostColdPolicy",
        in_port: "endpoint_host_split_port_request",
        out_port: "endpoint_host_split_port_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/endpoint_host.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "recovery.prepare_preflight",
        tier: "L2",
        cold_policy: "RecoveryColdPolicy",
        in_port: "recovery_prepare_preflight_request",
        out_port: "recovery_prepare_preflight_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/recovery_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "recovery.filter_endpoints",
        tier: "L2",
        cold_policy: "RecoveryColdPolicy",
        in_port: "recovery_filter_endpoints_request",
        out_port: "recovery_filter_endpoints_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/recovery_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "recovery.resolve_outcome",
        tier: "L2",
        cold_policy: "RecoveryColdPolicy",
        in_port: "recovery_resolve_outcome_request",
        out_port: "recovery_resolve_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/recovery_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_auth.normalize_close_code",
        tier: "L2",
        cold_policy: "RouteAuthColdPolicy",
        in_port: "route_auth_normalize_close_code_request",
        out_port: "route_auth_normalize_close_code_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_auth.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_auth.is_auth_failure",
        tier: "L2",
        cold_policy: "RouteAuthColdPolicy",
        in_port: "route_auth_is_auth_failure_request",
        out_port: "route_auth_is_auth_failure_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_auth.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_auth.extract_host",
        tier: "L2",
        cold_policy: "RouteAuthColdPolicy",
        in_port: "route_auth_extract_host_request",
        out_port: "route_auth_extract_host_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_auth.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_auth.classify_host",
        tier: "L2",
        cold_policy: "RouteAuthColdPolicy",
        in_port: "route_auth_classify_host_request",
        out_port: "route_auth_classify_host_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_auth.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_auth.classify_direct_route",
        tier: "L2",
        cold_policy: "RouteAuthColdPolicy",
        in_port: "route_auth_classify_direct_route_request",
        out_port: "route_auth_classify_direct_route_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_auth.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_browser.normalize_path",
        tier: "L2",
        cold_policy: "FileBrowserColdPolicy",
        in_port: "file_browser_normalize_path_request",
        out_port: "file_browser_normalize_path_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_browser.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_browser.join_path",
        tier: "L2",
        cold_policy: "FileBrowserColdPolicy",
        in_port: "file_browser_join_path_request",
        out_port: "file_browser_join_path_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_browser.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_browser.parent_path",
        tier: "L2",
        cold_policy: "FileBrowserColdPolicy",
        in_port: "file_browser_parent_path_request",
        out_port: "file_browser_parent_path_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_browser.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_browser.extension",
        tier: "L2",
        cold_policy: "FileBrowserColdPolicy",
        in_port: "file_browser_extension_request",
        out_port: "file_browser_extension_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_browser.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_browser.preview_decision",
        tier: "L2",
        cold_policy: "FileBrowserColdPolicy",
        in_port: "file_browser_preview_request",
        out_port: "file_browser_preview_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_browser.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.ota_button",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_ota_button_request",
        out_port: "ui_projection_ota_button_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.network_route",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_network_route_request",
        out_port: "ui_projection_network_route_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.stream_lifecycle",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_stream_lifecycle_request",
        out_port: "ui_projection_stream_lifecycle_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.viewport_zoom",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_viewport_zoom_request",
        out_port: "ui_projection_viewport_zoom_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.file_transfer",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_file_transfer_request",
        out_port: "ui_projection_file_transfer_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.transport_session_status",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_transport_session_status_request",
        out_port: "ui_projection_transport_session_status_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "ui_projection.session_runtime_capability",
        tier: "L2",
        cold_policy: "UiProjectionColdPolicy",
        in_port: "ui_projection_session_runtime_capability_request",
        out_port: "ui_projection_session_runtime_capability_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/ui_projection.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "client_transport_mux.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "ClientTransportMuxColdPolicy",
        in_port: "client_transport_mux_enabled_ops_request",
        out_port: "client_transport_mux_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_transport_mux.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "client_transport_mux.fsm_transition",
        tier: "L2",
        cold_policy: "ClientTransportMuxColdPolicy",
        in_port: "client_transport_mux_transition_request",
        out_port: "client_transport_mux_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_transport_mux.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "video_render_pipeline.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "VideoRenderPipelineColdPolicy",
        in_port: "video_render_pipeline_enabled_ops_request",
        out_port: "video_render_pipeline_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/video_render_pipeline.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "video_render_pipeline.fsm_transition",
        tier: "L2",
        cold_policy: "VideoRenderPipelineColdPolicy",
        in_port: "video_render_pipeline_transition_request",
        out_port: "video_render_pipeline_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/video_render_pipeline.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "video_render_pipeline.derive_state",
        tier: "L2",
        cold_policy: "VideoRenderPipelineColdPolicy",
        in_port: "video_render_pipeline_derive_state_request",
        out_port: "video_render_pipeline_derive_state_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/video_render_pipeline.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "network_transport_plane.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "NetworkTransportPlaneColdPolicy",
        in_port: "network_transport_plane_enabled_ops_request",
        out_port: "network_transport_plane_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_transport_plane.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "network_transport_plane.fsm_transition",
        tier: "L2",
        cold_policy: "NetworkTransportPlaneColdPolicy",
        in_port: "network_transport_plane_transition_request",
        out_port: "network_transport_plane_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_transport_plane.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "terminal_follow_scroll.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "TerminalFollowScrollColdPolicy",
        in_port: "terminal_follow_scroll_enabled_ops_request",
        out_port: "terminal_follow_scroll_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/terminal_follow_scroll.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "terminal_follow_scroll.fsm_transition",
        tier: "L2",
        cold_policy: "TerminalFollowScrollColdPolicy",
        in_port: "terminal_follow_scroll_transition_request",
        out_port: "terminal_follow_scroll_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/terminal_follow_scroll.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace_ui_shell.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "WorkspaceUiShellColdPolicy",
        in_port: "workspace_ui_shell_enabled_ops_request",
        out_port: "workspace_ui_shell_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_ui_shell.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "workspace_ui_shell.fsm_transition",
        tier: "L2",
        cold_policy: "WorkspaceUiShellColdPolicy",
        in_port: "workspace_ui_shell_transition_request",
        out_port: "workspace_ui_shell_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/workspace_ui_shell.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "app_page_nav.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "AppPageNavColdPolicy",
        in_port: "app_page_nav_enabled_ops_request",
        out_port: "app_page_nav_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/app_page_navigation.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "app_page_nav.fsm_transition",
        tier: "L2",
        cold_policy: "AppPageNavColdPolicy",
        in_port: "app_page_nav_transition_request",
        out_port: "app_page_nav_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/app_page_navigation.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "viewport.zoom_pan_enabled_ops",
        tier: "L2",
        cold_policy: "ViewportZoomPanColdPolicy",
        in_port: "viewport_zoom_pan_enabled_ops_request",
        out_port: "viewport_zoom_pan_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/viewport_zoom_pan.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "viewport.zoom_pan_transition",
        tier: "L2",
        cold_policy: "ViewportZoomPanColdPolicy",
        in_port: "viewport_zoom_pan_transition_request",
        out_port: "viewport_zoom_pan_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/viewport_zoom_pan.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "update.delivery_policy",
        tier: "L2",
        cold_policy: "AppUpdateColdPolicy",
        in_port: "app_update_delivery_request",
        out_port: "app_update_delivery_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/app_update.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "update.download_completion",
        tier: "L2",
        cold_policy: "AppUpdateColdPolicy",
        in_port: "app_update_download_completion_request",
        out_port: "app_update_action_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/app_update.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "update.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "AppUpdateColdPolicy",
        in_port: "app_update_ota_enabled_ops_request",
        out_port: "app_update_ota_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/app_update.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "update.fsm_transition",
        tier: "L2",
        cold_policy: "AppUpdateColdPolicy",
        in_port: "app_update_ota_transition_request",
        out_port: "app_update_ota_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/app_update.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_recovery",
        tier: "L2",
        cold_policy: "StreamRecoveryColdPolicy",
        in_port: "stream_recovery_request",
        out_port: "stream_recovery_decision",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/stream_recovery.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "route_selector.select_route",
        tier: "L2",
        cold_policy: "RouteSelectorColdPolicy",
        in_port: "route_selector_request",
        out_port: "route_selector_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/route_selector.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "bridge_settings.server_name_normalize",
        tier: "L2",
        cold_policy: "BridgeSettingsColdPolicy",
        in_port: "bridge_server_name_normalize_request",
        out_port: "bridge_server_name_normalize_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/bridge_settings.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "bridge_settings.server_canonical_score",
        tier: "L2",
        cold_policy: "BridgeSettingsColdPolicy",
        in_port: "bridge_server_canonical_score_request",
        out_port: "bridge_server_canonical_score_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/bridge_settings.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "bridge_settings.drawer_filter_mode",
        tier: "L2",
        cold_policy: "BridgeSettingsColdPolicy",
        in_port: "bridge_drawer_filter_mode_request",
        out_port: "bridge_drawer_filter_mode_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/bridge_settings.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "bridge_settings.default_server_resolve",
        tier: "L2",
        cold_policy: "BridgeSettingsColdPolicy",
        in_port: "bridge_default_server_resolve_request",
        out_port: "bridge_default_server_resolve_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/bridge_settings.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "connection_share.normalize_actions",
        tier: "L2",
        cold_policy: "ConnectionShareColdPolicy",
        in_port: "connection_share_actions_request",
        out_port: "connection_share_actions_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/connection_config_share.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "connection_share.normalize_host",
        tier: "L2",
        cold_policy: "ConnectionShareColdPolicy",
        in_port: "connection_share_host_request",
        out_port: "connection_share_host_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/connection_config_share.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "bridge_endpoint.normalize_port",
        tier: "L2",
        cold_policy: "BridgeEndpointColdPolicy",
        in_port: "bridge_endpoint_normalize_port_request",
        out_port: "bridge_endpoint_normalize_port_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/bridge_endpoint.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "bridge_endpoint.resolve_plain",
        tier: "L2",
        cold_policy: "BridgeEndpointColdPolicy",
        in_port: "bridge_endpoint_resolve_plain_request",
        out_port: "bridge_endpoint_resolve_plain_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/bridge_endpoint.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "socket_backends.webrtc_ready_state",
        tier: "L2",
        cold_policy: "SocketBackendsColdPolicy",
        in_port: "webrtc_ready_state_request",
        out_port: "webrtc_ready_state_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/socket_backends.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "socket_backends.webrtc_route_detect",
        tier: "L2",
        cold_policy: "SocketBackendsColdPolicy",
        in_port: "webrtc_route_detect_request",
        out_port: "webrtc_route_detect_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/socket_backends.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "socket_backends.webrtc_connection_state",
        tier: "L2",
        cold_policy: "SocketBackendsColdPolicy",
        in_port: "webrtc_connection_state_request",
        out_port: "webrtc_connection_state_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/socket_backends.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "socket_backends.webrtc_signal_frame",
        tier: "L2",
        cold_policy: "SocketBackendsColdPolicy",
        in_port: "webrtc_signal_frame_request",
        out_port: "webrtc_signal_frame_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/socket_backends.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.candidate_batch_plan",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_candidate_batch_plan_request",
        out_port: "traversal_candidate_batch_plan_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.standard_open_route",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_standard_open_request",
        out_port: "traversal_standard_open_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.standard_close_route",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_standard_close_request",
        out_port: "traversal_standard_close_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.initial_failure_fallback",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_initial_failure_fallback_request",
        out_port: "traversal_initial_failure_fallback_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.initial_control_gate",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_initial_control_gate_request",
        out_port: "traversal_initial_control_gate_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.standard_message_route",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_standard_message_route_request",
        out_port: "traversal_standard_message_route_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.standby_control_gate",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_standby_control_gate_request",
        out_port: "traversal_standby_control_gate_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.race_fallback_gate",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_race_fallback_gate_request",
        out_port: "traversal_race_fallback_gate_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "traversal.initial_event_route",
        tier: "L2",
        cold_policy: "TraversalSocketColdPolicy",
        in_port: "traversal_initial_event_route_request",
        out_port: "traversal_initial_event_route_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/traversal_socket.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.layer_status_rollup",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_layer_status_rollup_request",
        out_port: "diagnostics_layer_status_rollup_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.dns_target_classify",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_dns_target_classify_request",
        out_port: "diagnostics_dns_target_classify_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.topology_summary",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_topology_summary_request",
        out_port: "diagnostics_topology_summary_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.report_upload_route",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_report_upload_route_request",
        out_port: "diagnostics_report_upload_route_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.packet_size_matrix_verdict",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_packet_size_matrix_verdict_request",
        out_port: "diagnostics_packet_size_matrix_verdict_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.nat_hole_punch_diagnosis",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_nat_hole_punch_request",
        out_port: "diagnostics_nat_hole_punch_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "diagnostics.measured_route_rank",
        tier: "L2",
        cold_policy: "NetworkDiagnosticsColdPolicy",
        in_port: "diagnostics_measured_route_rank_request",
        out_port: "diagnostics_measured_route_rank_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/network_diagnostics.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "receiver_engine.stats_recovery",
        tier: "L2",
        cold_policy: "ReceiverEngineColdPolicy",
        in_port: "receiver_stats_tick",
        out_port: "receiver_recovery_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/receiver_engine.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "receiver_engine.peer_lifecycle",
        tier: "L2",
        cold_policy: "ReceiverEngineColdPolicy",
        in_port: "receiver_peer_states",
        out_port: "receiver_peer_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/receiver_engine.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "shared.reconnect_gate",
        tier: "L1",
        cold_policy: "RecoveryGateColdPolicy",
        in_port: "reconnect_gate_request",
        out_port: "reconnect_gate_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/recovery_gate.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "shared.keyframe_recovery",
        tier: "L1",
        cold_policy: "RecoveryGateColdPolicy",
        in_port: "keyframe_recovery_request",
        out_port: "keyframe_recovery_plan",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/recovery_gate.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "net.client_route.candidate_selection",
        tier: "L2",
        cold_policy: "ClientCandidateSelectionCold",
        in_port: "route_candidate_pool_context",
        out_port: "selected_best_route_candidate",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/client_route.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_transfer_resume.accept_proof",
        tier: "L2",
        cold_policy: "FileTransferResumeColdPolicy",
        in_port: "accept_download_proof_request",
        out_port: "accept_download_proof_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer_resume.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_transfer_resume.validate_complete",
        tier: "L2",
        cold_policy: "FileTransferResumeColdPolicy",
        in_port: "validate_download_complete_request",
        out_port: "validate_download_complete_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer_resume.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_transfer_resume.download_chunk_gate",
        tier: "L2",
        cold_policy: "FileTransferResumeColdPolicy",
        in_port: "download_chunk_gate_request",
        out_port: "download_chunk_gate_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer_resume.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_transfer_resume.select_resume_event",
        tier: "L2",
        cold_policy: "FileTransferResumeColdPolicy",
        in_port: "select_resume_event_request",
        out_port: "select_resume_event_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer_resume.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_transfer_resume.compute_percent",
        tier: "L2",
        cold_policy: "FileTransferResumeColdPolicy",
        in_port: "compute_transfer_percent_request",
        out_port: "compute_transfer_percent_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer_resume.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "file_transfer_resume.resolve_parent_directory",
        tier: "L2",
        cold_policy: "FileTransferResumeColdPolicy",
        in_port: "resolve_parent_directory_request",
        out_port: "resolve_parent_directory_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer_resume.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "transfer.fsm_enabled_ops",
        tier: "L2",
        cold_policy: "FileTransferColdPolicy",
        in_port: "file_transfer_enabled_ops_request",
        out_port: "file_transfer_enabled_ops_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "transfer.fsm_transition",
        tier: "L2",
        cold_policy: "FileTransferColdPolicy",
        in_port: "file_transfer_transition_request",
        out_port: "file_transfer_transition_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/file_transfer.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_capability",
        tier: "L2",
        cold_policy: "RemoteWindowPolicyColdPolicy",
        in_port: "host_capability_input",
        out_port: "host_capability_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.stream_catalog",
        tier: "L2",
        cold_policy: "RemoteWindowPolicyColdPolicy",
        in_port: "stream_catalog_input",
        out_port: "stream_catalog_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.group_prompt_order",
        tier: "L2",
        cold_policy: "RemoteWindowPolicyColdPolicy",
        in_port: "group_prompt_request",
        out_port: "group_prompt_order",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.group_members_changed",
        tier: "L2",
        cold_policy: "RemoteWindowPolicyColdPolicy",
        in_port: "group_members_changed_request",
        out_port: "group_members_changed_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "window.group_member_sync",
        tier: "L2",
        cold_policy: "RemoteWindowPolicyColdPolicy",
        in_port: "group_member_sync_request",
        out_port: "group_member_sync_outcome",
        effect: "Pure",
        owner: "rust/crates/zterm-network/src/remote_window_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.atlas.primary_secondary_tiles",
        tier: "L2",
        cold_policy: "AtlasGeometryColdPolicy",
        in_port: "atlas_primary_secondary_request",
        out_port: "atlas_primary_secondary_layout",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/workspace_atlas_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.atlas.uniform_native_tiles",
        tier: "L2",
        cold_policy: "AtlasGeometryColdPolicy",
        in_port: "atlas_uniform_native_request",
        out_port: "atlas_uniform_native_layout",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/workspace_atlas_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stage.pack_row_major",
        tier: "L2",
        cold_policy: "StagePackColdPolicy",
        in_port: "row_major_pack_request",
        out_port: "row_major_pack_outcome",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/stage_pack_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stage.pack_fixed_slots",
        tier: "L2",
        cold_policy: "StagePackColdPolicy",
        in_port: "fixed_slot_pack_request",
        out_port: "fixed_slot_pack_outcome",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/stage_pack_chips.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.encoder.lifecycle",
        tier: "L2",
        cold_policy: "EncoderLifecycleColdPolicy",
        in_port: "encoder_transition_request",
        out_port: "encoder_transition_plan",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/encoder_fsm.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "media.stage.slot_assignment",
        tier: "L2",
        cold_policy: "StageAssignmentColdPolicy",
        in_port: "stage_assign_request",
        out_port: "stage_assignment_outcome",
        effect: "Pure",
        owner: "rust/bins/zterm-media-rs/src/stage_fsm.rs",
        sealed_ref: "",
    },
    ChipRegistryRow { chip_id: "capture.vt.rate_control", tier: "L2", cold_policy: "VtRateControlColdPolicy", in_port: "vt_rate_request", out_port: "vt_rate_plan", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.mac.display_wake", tier: "L2", cold_policy: "MacDisplayWakeColdPolicy", in_port: "mac_wake_facts", out_port: "mac_wake_action", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.mac.window_filter", tier: "L2", cold_policy: "MacWindowFilterColdPolicy", in_port: "mac_window_filter_facts", out_port: "mac_window_filter_mode", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.atlas.budget_roi", tier: "L2", cold_policy: "AtlasBudgetColdPolicy", in_port: "atlas_budget_input", out_port: "atlas_budget_decision", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.atlas.tile_quality", tier: "L2", cold_policy: "AtlasQualityColdPolicy", in_port: "atlas_tile_request", out_port: "atlas_tile_quality", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.linux.abr_respawn", tier: "L2", cold_policy: "LinuxAbrRespawnColdPolicy", in_port: "linux_abr_input", out_port: "linux_abr_decision", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.linux.x11_encoder_plan", tier: "L2", cold_policy: "LinuxEncoderPlanColdPolicy", in_port: "linux_encoder_input", out_port: "linux_encoder_plan", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "capture.virtual_display.topology", tier: "L2", cold_policy: "VirtualDisplayTopologyColdPolicy", in_port: "vdd_topology_input", out_port: "vdd_topology_action", effect: "Pure", owner: "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.windows.key_injection", tier: "L2", cold_policy: "WindowsKeyInjectionColdPolicy", in_port: "win_key_facts", out_port: "win_key_mode", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.windows.uia_editable", tier: "L2", cold_policy: "WindowsUiaEditableColdPolicy", in_port: "win_uia_input", out_port: "win_uia_editable", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.windows.focused_fallback", tier: "L2", cold_policy: "WindowsFocusedFallbackColdPolicy", in_port: "win_fallback_input", out_port: "win_fallback_allowed", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.windows.win32_editable", tier: "L2", cold_policy: "Win32EditableColdPolicy", in_port: "win32_editable_input", out_port: "win32_editable_allowed", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.windows.pointer_dispatch", tier: "L2", cold_policy: "WindowsPointerDispatchColdPolicy", in_port: "win_pointer_input", out_port: "win_pointer_plan", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.macos.editable_hit", tier: "L2", cold_policy: "MacEditableHitColdPolicy", in_port: "mac_editable_input", out_port: "mac_editable_allowed", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.macos.focused_fallback", tier: "L2", cold_policy: "MacFocusedFallbackColdPolicy", in_port: "mac_fallback_input", out_port: "mac_fallback_allowed", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.macos.window_focus", tier: "L2", cold_policy: "MacWindowFocusColdPolicy", in_port: "mac_focus_input", out_port: "mac_focus_skip_raise", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.macos.text_dispatch", tier: "L2", cold_policy: "MacTextDispatchColdPolicy", in_port: "mac_text_input", out_port: "mac_text_mode", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.macos.pointer_event", tier: "L2", cold_policy: "MacPointerEventColdPolicy", in_port: "mac_pointer_input", out_port: "mac_pointer_plan", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "input.window.readiness", tier: "L2", cold_policy: "WindowReadinessColdPolicy", in_port: "window_readiness_facts", out_port: "window_readiness_action", effect: "Pure", owner: "rust/crates/zterm-input/src/input_policy_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "reliable_input.cli_no_replay_policy", tier: "L2", cold_policy: "ReliableInputColdPolicy", in_port: "reliable_input_policy_event_facts", out_port: "reliable_input_cli_no_replay_decision", effect: "Pure", owner: "rust/crates/zterm-terminal/src/reliable_input.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "reliable_input.policy_application", tier: "L2", cold_policy: "ReliableInputColdPolicy", in_port: "reliable_input_policy_action_facts", out_port: "reliable_input_policy_application_plan", effect: "Pure", owner: "rust/crates/zterm-terminal/src/reliable_input.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "reliable_input.pump_transport_gate", tier: "L2", cold_policy: "ReliableInputColdPolicy", in_port: "reliable_input_pump_transport_facts", out_port: "reliable_input_pump_transport_plan", effect: "Pure", owner: "rust/crates/zterm-terminal/src/reliable_input.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "reliable_input.ack_admission", tier: "L2", cold_policy: "ReliableInputColdPolicy", in_port: "reliable_input_ack_facts", out_port: "reliable_input_ack_admission_plan", effect: "Pure", owner: "rust/crates/zterm-terminal/src/reliable_input.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.gap.merge_ranges", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_gap_ranges_request", out_port: "terminal_gap_ranges_merged", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.gap.intersect_ranges", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_gap_intersect_request", out_port: "terminal_gap_intersect_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.gap.requested_window", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_gap_window_request", out_port: "terminal_resolved_window", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.sync.should_pull", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_pull_decision_request", out_port: "terminal_pull_decision", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.sync.should_catch_up", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_catch_up_request", out_port: "terminal_catch_up_decision", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.repair.visible_ranges", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_visible_repair_request", out_port: "terminal_visible_repair_ranges", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.request.tail_window", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_tail_window_request", out_port: "terminal_tail_window", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.request.reading_missing", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_reading_missing_request", out_port: "terminal_reading_missing_ranges", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.pull.repair_signature", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_repair_signature_request", out_port: "terminal_repair_signature", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.pull.satisfies", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_satisfy_request", out_port: "terminal_satisfy_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.pull.covers_request", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_pull_cover_request", out_port: "terminal_pull_cover_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.pull.matches_exact", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_pull_exact_request", out_port: "terminal_pull_exact_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.head.inspect", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_head_inspect_request", out_port: "terminal_head_inspect_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.head.authoritative_end", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_authoritative_end_request", out_port: "terminal_authoritative_end_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.head.has_local_window", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_local_window_request", out_port: "terminal_local_window_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.foreground.resume", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_foreground_resume_request", out_port: "terminal_foreground_resume_decision", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.foreground.state", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_foreground_state_request", out_port: "terminal_foreground_state_result", effect: "Pure", owner: "rust/crates/zterm-terminal/src/terminal_planner.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.frame.assemble", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_frame_assemble_request", out_port: "terminal_frame_assemble_action", effect: "Pure", owner: "rust/crates/zterm-terminal/src/frame_assembly.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "terminal.frame.expire", tier: "L2", cold_policy: "TerminalColdPolicy", in_port: "terminal_frame_expire_request", out_port: "terminal_frame_expire_action", effect: "Pure", owner: "rust/crates/zterm-terminal/src/frame_assembly.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.decide_exact.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_decision_request", out_port: "workspace_decision_row", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.decide_ordered.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_ordered_request", out_port: "workspace_ordered_row", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.decide_fact.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_fact_request", out_port: "workspace_fact_row", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.decide_range.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_range_request", out_port: "workspace_range_row", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.stream_member.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_stream_member_request", out_port: "workspace_stream_member_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.focus.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_focus_request", out_port: "workspace_focus_plan", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.state_fact.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_state_fact_request", out_port: "workspace_state_fact_row", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_workspace.state_fact_unique.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "workspace_state_fact_unique_request", out_port: "workspace_state_fact_unique_row", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_connection_service.transition.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "connection_service_signal", out_port: "connection_service_next", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_remote_window_dual_stream.transition.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "dual_stream_signal", out_port: "dual_stream_next_state", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_remote_window_receiver_plan.reconcile.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "receiver_plan_request", out_port: "receiver_plan_rule", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_remote_window_screenshot_preview.transition.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "screenshot_signal", out_port: "screenshot_next_state", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_stream_mode.enabled_ops.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_app_stream_mode_ops_request", out_port: "mac_app_stream_mode_ops", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_app_stream_mode.transition.chips", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_app_stream_mode_request", out_port: "mac_app_stream_mode_state", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "mac_panel_screenshot.transition", tier: "L2", cold_policy: "MacColdPolicy", in_port: "mac_panel_screenshot_request", out_port: "mac_panel_screenshot_state", effect: "Pure", owner: "rust/crates/zterm-network/src/mac_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "shared_remote_window_atlas_view_switch.chips", tier: "L2", cold_policy: "SharedRemoteWindowColdPolicy", in_port: "atlas_view_switch_request", out_port: "atlas_view_switch_result", effect: "Pure", owner: "rust/crates/zterm-network/src/shared_remote_window_chips.rs", sealed_ref: "" },
    ChipRegistryRow { chip_id: "android_remote_window_recovery.decide.chips", tier: "L2", cold_policy: "AndroidWorkspaceColdPolicy", in_port: "remote_window_recovery_signal", out_port: "remote_window_recovery_decision", effect: "Pure", owner: "rust/crates/zterm-network/src/android_workspace_chips.rs", sealed_ref: "" },
];
