//! Zero-import synchronous `wasm32-unknown-unknown` ABI bridge for `zterm-network`.
//!
//! Exposes a tiny C-ABI surface (`abi_version`, `alloc`, `dealloc`, `result_ptr`,
//! `result_len`, `eval_json`) with ZERO host imports and no `i64`/`u64` return types
//! (safe across Node, Electron, Android WebView, HarmonyOS WebView, and browsers).

use pipeline_runtime::ontology::CompositeChip;
use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::slice;
use zterm_network::client_abr::{
    apply_bitrate_to_resolution, classify_loss_attribution_full, decide_profile_apply_action,
    eval_auto_route_switch, eval_client_codec_negotiation, eval_loss_attribution,
    eval_smooth_bitrate_scale, eval_step_phase_action, evaluate_client_link_telemetry,
    is_baseline_relative_rtt_healthy, is_baseline_relative_rtt_spike,
    resolve_adaptive_abr_ceiling_policy, resolve_preferred_codec_order,
    resolve_resolution_dimensions, resolve_slow_start_bitrate_bps, resolve_stream_resolution,
    step_down_smooth_resolution_gradient, step_remote_window_abr, update_baseline_rtt_ms,
    AbrAutoRouteSwitchInput, AbrAutoRouteSwitchThresholds, AbrLossAttribution,
    AbrLossAttributionInput, AbrLossAttributionRow, AbrLossAttributionThresholds, AbrPathKind,
    AbrPreference, AbrStepPhaseActionInput, AbrStepPhaseActionRow, AbrStepPhaseThresholds,
    AutoRouteSwitchTableRow, AutoRouteSwitchTarget, ClientCodecNegotiationInput,
    ClientCodecNegotiationRow, ClientLinkTelemetryInput, ClientLinkTelemetryState, Dimensions,
    ProfileShape, RemoteWindowAbrState, RemoteWindowAbrStepInput, ResolutionMode,
    ResolutionPreset, SmoothBitrateScaleInput, SmoothBitrateScaleRow,
};
use zterm_network::client_route::{
    client_candidate_selection_chips, DEFAULT_CLIENT_CANDIDATE_SELECTION_COLD,
    classify_client_path_label, derive_client_effective_route_policy,
    derive_client_ice_transport_policy, enabled_client_route_operations,
    eval_client_ice_policy, evaluate_client_media_stall_recovery,
    evaluate_client_route_transition, project_client_transition_plan,
    rank_client_traversal_indices, select_best_client_route_candidate, CandidateSelectionRequest,
    ClientIcePolicyInput, ClientIcePolicyRow, ClientNetworkRouteEvent, ClientPathClassifyRow,
    ClientTransitionPlanInput, ClientTransitionPlanRow, MediaStallRecoveryInput,
    NetworkRouteEvalContext, NetworkRouteMemory, RankableTraversalCandidate,
};
use zterm_network::config::active_network_policy;
use zterm_network::receiver_engine::{
    receiver_peer_health_resolve, receiver_peer_lifecycle_chips, receiver_stats_fold,
    receiver_stats_recovery_chips, ReceiverPeerHealthResolveRequest, ReceiverPeerLifecycleRequest,
    ReceiverStatsFoldRequest, ReceiverStatsRecoveryRequest, DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
};
use zterm_network::recovery_gate::{
    recovery_keyframe_chips, recovery_reconnect_gate_chips, KeyframeRecoveryRequest,
    ReconnectGateRequest, DEFAULT_RECOVERY_GATE_COLD_POLICY,
};
use zterm_network::recovery_policy::{
    recovery_filter_endpoints_chips, recovery_prepare_preflight_chips, recovery_resolve_outcome_chips,
    RecoveryFilterEndpointsRequest, RecoveryPreparePreflightRequest, RecoveryResolveOutcomeRequest,
    DEFAULT_RECOVERY_COLD_POLICY,
};
use zterm_network::route_health::{
    route_health_build_key_chips, route_health_failure_status_chips, route_health_is_expired_chips,
    route_health_matches_scope_chips, route_health_smooth_rtt_chips, RouteHealthBuildKeyRequest,
    RouteHealthExpiredRequest, RouteHealthFailureStatusRequest, RouteHealthMatchesScopeRequest,
    RouteHealthSmoothRttRequest, DEFAULT_ROUTE_HEALTH_COLD_POLICY,
};
use zterm_network::route_selector::{
    route_selector_select_route_chips, RouteSelectorRequest,
    DEFAULT_ROUTE_SELECTOR_COLD_POLICY,
};
use zterm_network::bridge_settings::{
    bridge_settings_default_server_resolve_chips, bridge_settings_drawer_filter_mode_chips,
    bridge_settings_server_canonical_score_chips, bridge_settings_server_name_normalize_chips,
    BridgeDefaultServerResolveRequest, BridgeDrawerFilterModeRequest,
    BridgeServerCanonicalScoreRequest, BridgeServerNameNormalizeRequest,
    DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
};
use zterm_network::connection_config_share::{
    connection_share_normalize_actions_chips, connection_share_normalize_host_chips,
    ConnectionShareNormalizeActionsRequest, ConnectionShareNormalizeHostRequest,
    DEFAULT_CONNECTION_SHARE_COLD_POLICY,
};
use zterm_network::bridge_endpoint::{
    bridge_endpoint_normalize_port_chips, bridge_endpoint_resolve_plain_chips,
    BridgeEndpointNormalizePortRequest, BridgeEndpointResolvePlainRequest,
    DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY,
};
use zterm_network::socket_backends::{
    socket_backends_webrtc_connection_state_chips, socket_backends_webrtc_ready_state_chips,
    socket_backends_webrtc_route_detect_chips, socket_backends_webrtc_signal_frame_chips,
    WebRtcConnectionStateRequest, WebRtcReadyStateRequest, WebRtcResolvedRouteRequest,
    WebRtcSignalFrameRequest, DEFAULT_SOCKET_BACKENDS_COLD_POLICY,
};
use zterm_network::network_diagnostics::{
    network_diagnostics_dns_target_classify_chips, network_diagnostics_layer_status_rollup_chips,
    network_diagnostics_measured_route_rank_chips, network_diagnostics_nat_hole_punch_chips,
    network_diagnostics_packet_size_matrix_verdict_chips,
    network_diagnostics_report_upload_route_chips, network_diagnostics_topology_summary_chips,
    DnsTargetRequest, LayerRollupRequest, MeasuredRouteRankRequest, NatHolePunchDiagnosisRequest,
    PacketSizeMatrixVerdictRequest, ReportUploadRequest, TopologySummaryRequest,
    DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
};
use zterm_network::traversal_socket::{
    traversal_candidate_batch_plan_chips, traversal_initial_control_gate_chips,
    traversal_initial_failure_fallback_chips, traversal_standard_close_route_chips,
    traversal_initial_event_route_chips, traversal_race_fallback_gate_chips,
    traversal_standby_control_gate_chips, traversal_standard_message_route_chips,
    traversal_standard_open_route_chips, CandidateBatchPlanRequest, InitialControlGateRequest,
    InitialEventRouteRequest, InitialFailureFallbackRequest, RaceFallbackGateRequest,
    StandbyControlGateRequest, StandardCloseRequest, StandardMessageRouteRequest,
    StandardOpenRequest, DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
};
use zterm_network::traversal_config::{
    traversal_config_allowed_auto_ws_candidate_chips, traversal_config_direct_ice_servers_chips,
    traversal_config_endpoint_matches_daemon_chips, traversal_config_infer_direct_path_chips,
    traversal_config_is_likely_tailscale_chips, traversal_config_normalize_transport_mode_chips,
    traversal_config_resolve_path_order_chips, traversal_config_turn_ice_servers_chips,
    TraversalAutoWsCandidateRequest, TraversalDirectIceRequest, TraversalDirectPathRequest,
    TraversalEndpointDaemonMatchRequest, TraversalPathOrderRequest, TraversalTailscaleHostRequest,
    TraversalTransportModeRequest, TraversalTurnIceRequest, DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY,
};
use zterm_network::route_auth::{
    route_auth_classify_direct_route_chips, route_auth_classify_host_chips,
    route_auth_extract_host_chips, route_auth_is_auth_failure_chips,
    route_auth_normalize_close_code_chips, RouteAuthClassifyDirectRouteRequest,
    RouteAuthClassifyHostRequest, RouteAuthExtractHostRequest, RouteAuthIsAuthFailureRequest,
    RouteAuthNormalizeCloseCodeRequest, DEFAULT_ROUTE_AUTH_COLD_POLICY,
};
use zterm_network::endpoint_host::{
    endpoint_host_loopback_chips, endpoint_host_parse_chips, endpoint_host_private_lan_chips,
    endpoint_host_split_port_chips, EndpointHostLoopbackRequest, EndpointHostParseRequest,
    EndpointHostPrivateLanRequest, EndpointHostSplitPortRequest,
    DEFAULT_ENDPOINT_HOST_COLD_POLICY,
};
use zterm_network::file_browser::{
    file_browser_extension_chips, file_browser_join_path_chips,
    file_browser_normalize_path_chips, file_browser_parent_path_chips, file_browser_preview_chips,
    FileBrowserExtensionRequest, FileBrowserJoinPathRequest, FileBrowserNormalizePathRequest,
    FileBrowserParentPathRequest, FileBrowserPreviewRequest, DEFAULT_FILE_BROWSER_COLD_POLICY,
};
use zterm_network::relay_directory::{
    relay_app_normalization_chips, relay_directory_filter_chips, relay_endpoint_normalization_chips,
    relay_session_normalization_chips, relay_update_validation_chips,
    RelayDirectoryFilterRequest, RelayNormalizeRequest, RelayUpdateValidationRequest,
    DEFAULT_RELAY_DIRECTORY_COLD_POLICY,
};
use zterm_network::terminal_follow_scroll::{
    terminal_follow_scroll_enabled_ops_chips, terminal_follow_scroll_transition_chips,
    TerminalFollowScrollEnabledOpsRequest, TerminalFollowScrollTransitionRequest,
    DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
};
use zterm_network::workspace_ui_shell::{
    workspace_ui_shell_enabled_ops_chips, workspace_ui_shell_transition_chips,
    WorkspaceUiShellEnabledOpsRequest, WorkspaceUiShellTransitionRequest,
    DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
};
use zterm_network::app_page_navigation::{
    app_page_nav_enabled_ops_chips, app_page_nav_transition_chips,
    AppPageNavEnabledOpsRequest, AppPageNavTransitionRequest,
    DEFAULT_APP_PAGE_NAV_COLD_POLICY,
};
use zterm_network::viewport_zoom_pan::{
    viewport_zoom_pan_enabled_ops_chips, viewport_zoom_pan_transition_chips,
    ViewportZoomPanEnabledOpsRequest, ViewportZoomPanTransitionRequest,
    DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY,
};
use zterm_network::app_update::{
    app_update_delivery_chips, app_update_download_completion_chips,
    app_update_ota_enabled_ops_chips, app_update_ota_transition_chips,
    AppUpdateDeliveryRequest, AppUpdateDownloadCompletionRequest,
    AppUpdateOtaEnabledOpsRequest, AppUpdateOtaTransitionRequest,
    DEFAULT_APP_UPDATE_COLD_POLICY,
};
use zterm_network::stream_recovery::{
    stream_recovery_chips, StreamIntentRecoveryFacts,
    DEFAULT_STREAM_RECOVERY_COLD_POLICY,
};
use zterm_network::file_transfer_resume::{
    file_transfer_resume_accept_proof_chips, file_transfer_resume_compute_percent_chips,
    file_transfer_resume_download_chunk_gate_chips, file_transfer_resume_resolve_parent_directory_chips,
    file_transfer_resume_select_resume_event_chips, file_transfer_resume_validate_complete_chips,
    AcceptDownloadProofRequest, ComputeTransferPercentRequest, DownloadChunkGateRequest,
    ResolveParentDirectoryRequest, SelectResumeEventRequest, ValidateDownloadCompleteRequest,
    DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY,
};
use zterm_network::file_transfer::{
    file_transfer_enabled_ops_chips, file_transfer_transition_chips,
    FileTransferEnabledOpsRequest, FileTransferTransitionRequest,
    DEFAULT_FILE_TRANSFER_COLD_POLICY,
};
use zterm_network::last_stream_target::{
    app_identity_matches_chips, app_name_chips, resolve_canonical_app_target_chips,
    selection_decision_chips, target_match_chips, AppIdentityMatchesRequest, AppNameRequest,
    ResolveCanonicalAppTargetRequest, SelectionDecisionRequest, TargetMatchRequest,
    DEFAULT_LAST_STREAM_TARGET_COLD_POLICY,
};
use zterm_network::remote_window_semantics::{
    aspect_rect_chips, canvas_pixel_size_chips, default_target_chips, display_source_size_chips,
    dynamic_playout_delay_chips, ice_direct_tier_chips, media_content_rect_chips,
    normalized_point_chips, playout_delay_chips, preview_slots_chips, semantics_groups_chips,
    stream_bitrate_chips, target_semantics_chips, tiled_viewer_crop_chips,
    zoomed_content_rect_chips, AspectRectRequest, CanvasPixelSizeRequest, DefaultTargetRequest,
    DisplaySourceSizeRequest, DynamicPlayoutDelayRequest, IceDirectTierRequest,
    MediaContentRectRequest, NormalizedPointRequest, PlayoutDelayRequest, PreviewSlotsRequest,
    SemanticsGroupsRequest, StreamBitrateRequest, TargetSemanticsRequest, TiledViewerCropRequest,
    ZoomedContentRectRequest, DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY,
};
use zterm_network::cli_client::{
    cli_auth_bootstrap_chips, cli_argv_normalize_chips, cli_exec_session_select_chips,
    CliArgvNormalizeRequest, CliAuthBootstrapRequest, CliExecSessionSelectRequest,
    DEFAULT_CLI_CLIENT_COLD_POLICY, NormalizedCliArgs,
};
use zterm_network::cli_hub::{
    cli_hub_backend_admission_chips, cli_hub_command_dispatch_chips,
    cli_hub_option_classify_chips, cli_hub_ttl_parse_chips, CliHubBackendAdmissionRequest,
    CliHubCommandDispatchRequest, CliHubOptionClassifyRequest, CliHubTtlParseRequest,
    DEFAULT_CLI_HUB_COLD_POLICY,
};
use zterm_network::cli_sync::{
    cli_sync_os_scheduler_backend_chips, cli_sync_publish_entry_diff_chips,
    cli_sync_pull_entry_disposition_chips, cli_sync_pull_prune_chips,
    CliSyncOsSchedulerBackendOutput, CliSyncOsSchedulerBackendRequest,
    CliSyncPublishEntryDiffRequest, CliSyncPullEntryDispositionRequest,
    CliSyncPullPruneRequest, DEFAULT_CLI_SYNC_COLD_POLICY,
};
use zterm_network::cli_connection::{
    cli_connection_channel_opened_admission_chips, cli_connection_mux_error_disposition_chips,
    cli_connection_mux_ready_admission_chips, cli_connection_target_response_settle_chips,
    CliChannelOpenedAdmissionRequest, CliMuxErrorDispositionRequest, CliMuxReadyAdmissionRequest,
    CliTargetResponseRequest, DEFAULT_CLI_CONNECTION_COLD_POLICY,
};
use zterm_network::cli_mirror_consumer::{
    cli_mirror_effective_bounds_chips, cli_mirror_frame_rejection_chips,
    cli_mirror_head_epoch_chips, cli_mirror_visible_request_chips,
    CliMirrorEffectiveBoundsRequest, CliMirrorFrameRejectionOutput,
    CliMirrorFrameRejectionRequest, CliMirrorHeadEpochOutput, CliMirrorHeadEpochRequest,
    CliMirrorVisibleRequestRequest, DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
};
use zterm_network::cli_slots::{
    cli_slots_mutation_outcome_chips, cli_slots_preview_verify_chips,
    cli_slots_server_match_chips, cli_slots_session_match_chips,
    CliSlotMutationOutcomeOutput, CliSlotMutationOutcomeRequest,
    CliSlotPreviewVerifyOutput, CliSlotPreviewVerifyRequest, CliSlotServerMatchOutput,
    CliSlotServerMatchRequest, CliSlotSessionMatchOutput, CliSlotSessionMatchRequest,
    DEFAULT_CLI_SLOTS_COLD_POLICY,
};
use zterm_network::shared_remote_window_chips::{
    shared_remote_window_app_stream_routing_chips,
    shared_remote_window_display_app_mover_chips,
    shared_remote_window_focus_canvas_backend_chips,
    shared_remote_window_atlas_focus_uv_crop_chips,
    shared_remote_window_game_mode_profile_chips,
    shared_remote_window_game_mode_capture_policy_chips,
    shared_remote_window_game_mode_capture_bounds_chips,
    shared_remote_window_gamepad_projection_chips,
    shared_remote_window_remote_audio_command_chips,
    shared_remote_window_source_picker_visible_kinds_chips,
    shared_remote_window_source_picker_shared_group_chips,
    shared_remote_window_source_picker_launcher_chips,
    shared_remote_window_stage_side_gutter_chips,
    shared_remote_window_atlas_normalize_strategy_chips,
    shared_remote_window_atlas_strategy_spec_chips,
    shared_remote_window_atlas_decompose_strategy_chips, shared_remote_window_atlas_view_switch_chips,
    shared_remote_window_atlas_from_axes_chips,
    shared_remote_window_stream_visibility_chips,
    shared_remote_window_thumbnail_projection_chips,
    shared_remote_window_virtual_control_tap_action_chips,
    shared_remote_window_virtual_control_drag_mode_chips,
    shared_remote_window_virtual_display_validation_chips,
    DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, SharedRemoteWindowValueRequest,
};
use zterm_network::host_chips::{
    host_ios_bridge_binding_chips, host_ios_native_host_admit_bridges_chips,
    ios_device_app_state_chips, ios_host_control_payload_chips, ios_host_lifecycle_signal_chips,
    ios_ime_project_context_chips, ios_permissions_validate_chips,
    host_windows_profile_normalize_chips, host_windows_profile_validate_chips,
    host_windows_remote_access_client_chips, host_windows_workspace_close_plan_chips,
    host_windows_workspace_move_plan_chips, host_windows_workspace_open_plan_chips,
    host_windows_workspace_target_admit_chips, DEFAULT_HOST_COLD_POLICY, HostValueRequest,
};
use zterm_network::android_workspace_chips::{
    android_connection_service_transition_chips,
    android_remote_window_dual_stream_transition_chips, android_remote_window_receiver_plan_reconcile_chips, android_remote_window_recovery_decide_chips, android_remote_window_screenshot_preview_transition_chips,
    android_workspace_decide_exact_chips, android_workspace_decide_fact_chips,
    android_workspace_decide_ordered_chips, android_workspace_decide_range_chips,
    android_workspace_focus_chips, android_workspace_state_fact_chips, android_workspace_state_fact_unique_chips, android_workspace_stream_member_chips,
    WorkspaceTableRequest, DEFAULT_ANDROID_WORKSPACE_COLD_POLICY,
};
use zterm_network::shared_business_chips::{
    shared_business_terminal_cache_trim_chips,
    shared_business_terminal_local_window_chips,
    shared_business_terminal_update_kind_chips,
    DEFAULT_SHARED_BUSINESS_COLD_POLICY,
};
use zterm_network::android_terminal_chips::{
    android_terminal_terminal_keyboard_shell_height_chips,
    android_terminal_terminal_keyboard_toggle_chips,
    android_terminal_terminal_keyboard_ime_emit_chips,
    android_terminal_terminal_keyboard_ime_key_route_chips,
    android_terminal_terminal_quickbar_shell_surface_chips,
    android_terminal_terminal_quickbar_draft_sync_chips,
    android_terminal_terminal_quickbar_split_tool_chips,
    android_terminal_terminal_quickbar_file_attach_chips,
    android_terminal_terminal_quickbar_row_layout_chips,
    android_terminal_terminal_page_pane_attach_chips,
    android_terminal_terminal_page_tab_swipe_chips,
    android_terminal_terminal_page_workspace_pane_close_chips,
    android_terminal_terminal_page_workspace_restore_chips,
    android_terminal_remote_window_overlay_video_primary_mode_chips,
    android_terminal_remote_window_overlay_target_select_chips,
    android_terminal_remote_window_overlay_fresh_target_match_chips,
    android_terminal_remote_window_overlay_stream_setup_admit_chips,
    android_terminal_remote_window_stream_starter_admission_intent_chips,
    android_terminal_remote_window_stream_starter_video_profile_mode_chips,
    android_terminal_remote_window_stream_starter_launch_dispatch_chips,
    android_terminal_remote_window_stream_starter_settlement_policy_chips,
    android_terminal_terminal_view_mirror_fixed_bounds_chips,
    android_terminal_terminal_view_follow_scroll_guard_chips,
    android_terminal_terminal_view_surface_layer_style_chips,
    android_terminal_terminal_view_follow_scroll_target_chips,
    android_terminal_remote_window_overlay_projection_close_dialog_chips,
    android_terminal_remote_window_overlay_projection_aspect_resize_chips,
    android_terminal_remote_window_overlay_projection_controller_disposition_chips,
    android_terminal_remote_window_message_input_enqueue_chips,
    android_terminal_remote_window_message_input_ack_chips,
    android_terminal_remote_window_message_atlas_verify_chips,
    android_terminal_remote_window_message_quality_settle_chips,
    android_terminal_remote_window_video_quality_zoom_capture_chips,
    android_terminal_remote_window_video_quality_pressure_classify_chips,
    android_terminal_remote_window_video_quality_adaptive_step_chips,
    android_terminal_remote_window_video_quality_initial_network_chips,
    android_terminal_remote_window_surface_source_rect_chips,
    android_terminal_remote_window_surface_pinch_disposition_chips,
    android_terminal_remote_window_surface_classic_double_tap_chips,
    android_terminal_remote_window_surface_wheel_route_chips,
    android_terminal_remote_window_surface_workspace_pinch_stage_chips,
    android_terminal_remote_window_surface_pinch_fullscreen_chips,
    android_terminal_remote_window_surface_long_press_chips,
    android_terminal_remote_window_docks_composer_ime_chips,
    android_terminal_remote_window_docks_draft_ack_chips,
    android_terminal_remote_window_docks_occlusion_chips,
    android_terminal_remote_window_docks_pc_key_dispatch_chips,
    DEFAULT_ANDROID_TERMINAL_COLD_POLICY, TerminalValueRequest,
};
use zterm_network::android_session_chips::{
    android_session_buffer_frame_repair_preflight_chips,
    android_session_buffer_head_pull_plan_chips, android_session_buffer_post_apply_followup_chips,
    android_session_buffer_pull_suppression_chips, android_session_buffer_sync_epoch_gate_chips,
    android_session_frame_rejection_disposition_chips, android_session_full_tail_authority_chips,
    android_session_mux_channel_close_chips, android_session_mux_channel_control_status_chips,
    android_session_post_apply_visible_range_chips,
    android_session_remote_window_media_ice_route_chips,
    android_session_remote_window_payload_envelope_chips,
    android_session_remote_window_stream_start_preflight_chips,
    android_session_remote_window_transport_poll_chips,
    android_session_session_close_disposition_chips, android_session_session_connect_reuse_chips,
    android_session_session_http_transfer_eligibility_chips,
    android_session_session_http_transfer_response_chips, android_session_session_image_paste_lane_chips,
    android_session_session_live_buffer_admission_chips, android_session_session_mux_channel_opened_chips,
    android_session_session_mux_open_intent_chips, android_session_session_mux_ready_dispatch_chips,
    android_session_session_paste_transport_recovery_chips,
    android_session_session_schedule_reconnect_chips, android_session_session_target_paste_receipt_chips,
    android_session_target_mux_channel_failure_chips, android_session_target_network_probe_admission_chips,
    android_session_target_network_probe_failure_route_chips,
    android_session_target_network_signal_sweep_chips, android_session_target_socket_failure_route_chips,
    SessionValueRequest, DEFAULT_ANDROID_SESSION_COLD_POLICY,
};
use zterm_network::android_traversal_relay::{
    android_relay_client_peer_admit_chips, android_relay_client_signal_forward_chips,
    android_relay_device_stream_frame_chips, android_relay_host_envelope_route_chips,
    android_relay_host_registration_chips, android_relay_http_auth_gate_chips,
    android_relay_store_account_auth_chips, android_relay_store_challenge_consume_chips,
    android_relay_store_daemon_directory_chips, android_relay_store_machine_access_chips,
    android_relay_store_machine_enroll_chips, android_relay_store_offline_device_cleanup_chips,
    android_relay_store_token_lifecycle_chips, android_relay_store_token_retention_chips,
    android_relay_update_static_serve_chips, RelayValueRequest,
    DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY,
};
use zterm_network::cli_terminal_session::{
    cli_terminal_session_connection_event_chips, cli_terminal_session_exit_synthesis_chips,
    cli_terminal_session_local_command_chips, cli_terminal_session_stage_failure_chips,
    CliSessionConnectionEventRequest, CliSessionLocalCommandRouteOutput,
    CliSessionLocalCommandRouteRequest, CliSessionStageFailureOutput,
    CliSessionStageFailureRequest, CliSessionTerminalExitOutput,
    CliSessionTerminalExitRequest, DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY,
};
use zterm_network::mac_chips::{
    mac_mac_bridge_envelope_admit_chips,
    mac_mac_app_shell_ota_progress_chips,
    mac_mac_app_shell_ota_check_outcome_chips,
    mac_mac_app_shell_restore_disposition_chips,
    mac_mac_app_shell_draft_save_route_chips,
    mac_mac_app_shell_tab_runtime_ensure_chips,
    mac_mac_app_shell_shared_workspace_route_chips,
    mac_mac_network_diagnostics_self_test_verdict_chips,
    mac_mac_network_diagnostics_target_identity_chips,
    mac_mac_network_diagnostics_upload_route_chips,
    mac_mac_network_diagnostics_store_flush_and_cache_chips,
    mac_mac_quickbar_shortcut_route_chips,
    mac_mac_quickbar_button_action_chips,
    mac_mac_quickbar_drag_commit_chips,
    mac_mac_remote_rail_source_label_chips,
    mac_mac_remote_rail_action_route_chips,
    mac_mac_remote_rail_status_tone_chips,
    mac_mac_remote_rail_video_option_update_chips,
    mac_mac_remote_window_ice_candidate_policy_chips,
    mac_mac_remote_window_ice_path_label_chips,
    mac_mac_remote_window_transport_recovery_chips,
    mac_mac_remote_window_stream_start_mode_chips,
    mac_mac_remote_window_silent_recovery_chips,
    mac_mac_remote_window_targets_catalog_chips,
    mac_mac_remote_window_stop_settlement_chips,
    mac_mac_remote_window_stage_viewport_geometry_chips,
    mac_mac_remote_window_stage_intercepted_key_chips,
    mac_mac_remote_window_stage_menu_anchor_chips,
    mac_mac_remote_window_stage_slot_crop_chips,
    mac_mac_settings_menu_file_hub_view_chips,
    mac_mac_settings_menu_profile_sync_view_chips,
    mac_mac_ui_hierarchy_pane_micro_header_chips,
    mac_mac_ui_hierarchy_dual_switcher_route_chips,
    mac_mac_ui_hierarchy_four_corner_capsule_chips,
    mac_mac_ui_hierarchy_input_corner_tab_chips,
    mac_mac_workbench_tab_close_chips,
    mac_mac_workbench_connection_open_route_chips,
    mac_mac_workbench_tiled_sync_chips,
    mac_mac_workbench_target_resolve_chips,
    mac_mac_workbench_app_tab_lifecycle_chips,
    mac_mac_workbench_pane_mutation_chips,
    mac_mac_workbench_pane_split_chips,
    mac_mac_workbench_tab_move_chips,
    mac_mac_workspace_store_tree_upgrade_chips,
    mac_mac_workspace_store_tab_creation_chips,
    mac_mac_workspace_store_tab_open_chips,
    mac_mac_workspace_store_tab_close_chips,
    mac_mac_rule_exact_strict_null_chips,
    mac_mac_rule_numeric_range_chips,
    mac_mac_display_preset_parse_chips,
    mac_mac_display_recommend_layout_chips,
    mac_mac_display_projection_plan_chips,
    mac_mac_display_window_action_chips,
    mac_mac_display_collapsed_pill_bounds_chips,
    mac_mac_pane_drop_zone_chips,
    mac_mac_pane_drop_preview_style_chips,
    mac_mac_pane_layout_rects_chips,
    mac_mac_floating_orientation_chips,
    mac_mac_floating_format_label_chips,
    mac_mac_floating_aspect_resolve_chips,
    mac_panel_screenshot_transition_chips, mac_app_stream_mode_enabled_ops_chips, mac_app_stream_mode_transition_chips,
    MacValueRequest, DEFAULT_MAC_COLD_POLICY,
};
use zterm_network::cli_daemon_management::{
    cli_daemon_management_native_probe_chips, cli_daemon_management_payload_compat_chips,
    cli_daemon_management_public_manifest_chips, cli_daemon_management_readonly_preflight_chips,
    CliDaemonNativeProbeOutput, CliDaemonNativeProbeRequest,
    CliDaemonPayloadCompatOutput, CliDaemonPayloadCompatRequest,
    CliDaemonPublicManifestOutput, CliDaemonPublicManifestRequest,
    CliDaemonReadOnlyPreflightOutput, CliDaemonReadOnlyPreflightRequest,
    DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY,
};
use zterm_network::cli_app_messaging::{
    cli_app_messaging_cli_error_code_chips, cli_app_messaging_file_chunk_step_chips,
    cli_app_messaging_file_start_continuation_chips, cli_app_messaging_frame_exit_code_chips,
    CliAppCliErrorCodeRequest, CliAppFileChunkStepOutput, CliAppFileChunkStepRequest,
    CliAppFileStartContinuationOutput, CliAppFileStartContinuationRequest,
    CliAppFrameExitCodeRequest, DEFAULT_CLI_APP_MESSAGING_COLD_POLICY,
};
use zterm_network::cli_account_client::{
    cli_account_client_http_response_gate_chips, cli_account_client_relay_url_validate_chips,
    cli_account_client_slot_http_action_chips, cli_account_client_slot_server_error_chips,
    CliAccountHttpResponseGateRequest, CliAccountRelayUrlValidateOutput,
    CliAccountRelayUrlValidateRequest, CliAccountSlotHttpActionRequest,
    CliAccountSlotServerErrorOutput, CliAccountSlotServerErrorRequest,
    DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY,
};
use zterm_network::cli_slot_cli::{
    cli_slot_cli_binding_preflight_chips, cli_slot_cli_list_projection_chips,
    cli_slot_cli_set_and_preview_chips, cli_slot_cli_sync_scope_chips,
    CliSlotBindingPreflightOutput, CliSlotBindingPreflightRequest,
    CliSlotListProjectionOutput, CliSlotListProjectionRequest, CliSlotSetAndPreviewRequest,
    CliSlotSyncScopeOutput, CliSlotSyncScopeRequest, DEFAULT_CLI_SLOT_CLI_COLD_POLICY,
};
use zterm_network::hub_policy::{
    hub_best_route_chips, hub_clipboard_filter_chips, hub_clipboard_idempotent_sync_chips,
    hub_storage_selection_chips, BestRouteRequest, ClipboardFilterRequest,
    ClipboardIdempotentSyncRequest, StorageSelectionRequest, DEFAULT_HUB_COLD_POLICY,
};
use zterm_network::workspace_synced_layout::{
    workspace_adaptive_stage_chips, workspace_atlas_grid_chips, workspace_desktop_arrangement_chips,
    workspace_download_action_chips, workspace_host_resolve_chips, workspace_phone_pool_chips,
    workspace_sync_status_chips, workspace_upload_action_chips, AdaptiveStageRequest,
    AtlasGridRequest, DesktopArrangementRequest, DownloadActionRequest, HostResolveRequest,
    PhonePoolRequest, SyncStatusRequest, UploadActionRequest, DEFAULT_SYNCED_LAYOUT_COLD_POLICY,
};
use zterm_network::remote_window_stream::{
    stream_enabled_ops_chips, stream_legacy_phase_chips, stream_transition_chips,
    LegacyPhaseRequest, StreamEnabledOpsRequest, StreamTransitionRequest,
    DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY,
};
use zterm_network::ui_projection::{
    ui_projection_file_transfer_chips, ui_projection_network_route_chips,
    ui_projection_ota_button_chips, ui_projection_session_runtime_capability_chips,
    ui_projection_stream_lifecycle_chips, ui_projection_transport_session_status_chips,
    ui_projection_viewport_zoom_chips, UiProjectionFileTransferRequest,
    UiProjectionNetworkRouteRequest, UiProjectionOtaButtonRequest,
    UiProjectionSessionRuntimeCapabilityRequest, UiProjectionStreamLifecycleRequest,
    UiProjectionTransportSessionStatusRequest, UiProjectionViewportZoomRequest,
    DEFAULT_UI_PROJECTION_COLD_POLICY,
};
use zterm_network::client_transport_mux::{
    client_transport_mux_enabled_ops_chips, client_transport_mux_transition_chips,
    ClientTransportMuxEnabledOpsRequest, ClientTransportMuxTransitionRequest,
    DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
};
use zterm_network::video_render_pipeline::{
    video_render_pipeline_derive_state_chips, video_render_pipeline_enabled_ops_chips,
    video_render_pipeline_transition_chips, VideoRenderPipelineDeriveStateRequest,
    VideoRenderPipelineEnabledOpsRequest, VideoRenderPipelineTransitionRequest,
    DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
};
use zterm_network::network_transport_plane::{
    network_transport_plane_enabled_ops_chips, network_transport_plane_transition_chips,
    NetworkTransportPlaneEnabledOpsRequest, NetworkTransportPlaneTransitionRequest,
    DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
};
use zterm_network::remote_window_policy::{
    group_member_sync_chips, group_members_changed_chips, group_prompt_order_chips,
    host_stream_capability_chips, host_stream_catalog_chips, GroupMemberSyncRequest,
    GroupMembersChangedRequest, GroupPromptOrderRequest, HostStreamCapabilityInput,
    StreamCatalogInput, DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY,
};
use zterm_network::path_prober::{
    apply_post_switch_rollback_penalty, compute_historical_success_rate,
    compute_path_quality_score, create_initial_path_health, create_post_switch_guard,
    evaluate_post_switch_health, is_path_due_for_probe, record_active_path_telemetry,
    record_multi_path_probe_result, select_best_healthy_path, should_probe_entry,
    ActivePathTelemetry, MachinePathCandidate, MachinePathHealth, MultiPathProbeOutcome,
    MultiPathSwitchPolicy, PostSwitchGuardOptions, PostSwitchGuardState, ProberSelectRequest,
};

thread_local! {
    static LAST_RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn abi_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        let _ = Vec::from_raw_parts(ptr, 0, len.max(1));
    }
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    LAST_RESULT.with(|cell| cell.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn result_len() -> usize {
    LAST_RESULT.with(|cell| cell.borrow().len())
}

fn store_result(bytes: Vec<u8>) {
    LAST_RESULT.with(|cell| {
        *cell.borrow_mut() = bytes;
    });
}

fn parse<T: for<'de> Deserialize<'de>>(raw: &[u8]) -> Result<T, String> {
    serde_json::from_slice(raw).map_err(|e| format!("invalid request JSON: {e}"))
}

fn to_json<T: serde::Serialize>(val: &T) -> Result<Vec<u8>, String> {
    serde_json::to_vec(val).map_err(|e| format!("serialize failed: {e}"))
}

macro_rules! simple_dispatch {
    ($( $name:literal : $ty:ty => |$req:ident| $body:expr ),* $(,)?) => {
        fn dispatch_simple(op: &str, req: &[u8]) -> Option<Result<Vec<u8>, String>> {
            Some(match op {
                $(
                    $name => (|| -> Result<Vec<u8>, String> {
                        let $req: $ty = parse(req)?;
                        let out = $body;
                        to_json(&out)
                    })(),
                )*
                _ => return None,
            })
        }
    };
}

simple_dispatch! {
    "mac_mac_bridge_envelope_admit" : MacValueRequest => |r| mac_mac_bridge_envelope_admit_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_app_shell_ota_progress" : MacValueRequest => |r| mac_mac_app_shell_ota_progress_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_app_shell_ota_check_outcome" : MacValueRequest => |r| mac_mac_app_shell_ota_check_outcome_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_app_shell_restore_disposition" : MacValueRequest => |r| mac_mac_app_shell_restore_disposition_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_app_shell_draft_save_route" : MacValueRequest => |r| mac_mac_app_shell_draft_save_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_app_shell_tab_runtime_ensure" : MacValueRequest => |r| mac_mac_app_shell_tab_runtime_ensure_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_app_shell_shared_workspace_route" : MacValueRequest => |r| mac_mac_app_shell_shared_workspace_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_network_diagnostics_self_test_verdict" : MacValueRequest => |r| mac_mac_network_diagnostics_self_test_verdict_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_network_diagnostics_target_identity" : MacValueRequest => |r| mac_mac_network_diagnostics_target_identity_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_network_diagnostics_upload_route" : MacValueRequest => |r| mac_mac_network_diagnostics_upload_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_network_diagnostics_store_flush_and_cache" : MacValueRequest => |r| mac_mac_network_diagnostics_store_flush_and_cache_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_quickbar_shortcut_route" : MacValueRequest => |r| mac_mac_quickbar_shortcut_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_quickbar_button_action" : MacValueRequest => |r| mac_mac_quickbar_button_action_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_quickbar_drag_commit" : MacValueRequest => |r| mac_mac_quickbar_drag_commit_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_rail_source_label" : MacValueRequest => |r| mac_mac_remote_rail_source_label_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_rail_action_route" : MacValueRequest => |r| mac_mac_remote_rail_action_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_rail_status_tone" : MacValueRequest => |r| mac_mac_remote_rail_status_tone_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_rail_video_option_update" : MacValueRequest => |r| mac_mac_remote_rail_video_option_update_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_ice_candidate_policy" : MacValueRequest => |r| mac_mac_remote_window_ice_candidate_policy_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_ice_path_label" : MacValueRequest => |r| mac_mac_remote_window_ice_path_label_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_transport_recovery" : MacValueRequest => |r| mac_mac_remote_window_transport_recovery_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_stream_start_mode" : MacValueRequest => |r| mac_mac_remote_window_stream_start_mode_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_silent_recovery" : MacValueRequest => |r| mac_mac_remote_window_silent_recovery_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_targets_catalog" : MacValueRequest => |r| mac_mac_remote_window_targets_catalog_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_stop_settlement" : MacValueRequest => |r| mac_mac_remote_window_stop_settlement_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_stage_viewport_geometry" : MacValueRequest => |r| mac_mac_remote_window_stage_viewport_geometry_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_stage_intercepted_key" : MacValueRequest => |r| mac_mac_remote_window_stage_intercepted_key_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_stage_menu_anchor" : MacValueRequest => |r| mac_mac_remote_window_stage_menu_anchor_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_remote_window_stage_slot_crop" : MacValueRequest => |r| mac_mac_remote_window_stage_slot_crop_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_settings_menu_file_hub_view" : MacValueRequest => |r| mac_mac_settings_menu_file_hub_view_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_settings_menu_profile_sync_view" : MacValueRequest => |r| mac_mac_settings_menu_profile_sync_view_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_ui_hierarchy_pane_micro_header" : MacValueRequest => |r| mac_mac_ui_hierarchy_pane_micro_header_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_ui_hierarchy_dual_switcher_route" : MacValueRequest => |r| mac_mac_ui_hierarchy_dual_switcher_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_ui_hierarchy_four_corner_capsule" : MacValueRequest => |r| mac_mac_ui_hierarchy_four_corner_capsule_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_ui_hierarchy_input_corner_tab" : MacValueRequest => |r| mac_mac_ui_hierarchy_input_corner_tab_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_tab_close" : MacValueRequest => |r| mac_mac_workbench_tab_close_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_connection_open_route" : MacValueRequest => |r| mac_mac_workbench_connection_open_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_tiled_sync" : MacValueRequest => |r| mac_mac_workbench_tiled_sync_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_target_resolve" : MacValueRequest => |r| mac_mac_workbench_target_resolve_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_app_tab_lifecycle" : MacValueRequest => |r| mac_mac_workbench_app_tab_lifecycle_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_pane_mutation" : MacValueRequest => |r| mac_mac_workbench_pane_mutation_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_pane_split" : MacValueRequest => |r| mac_mac_workbench_pane_split_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workbench_tab_move" : MacValueRequest => |r| mac_mac_workbench_tab_move_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workspace_store_tree_upgrade" : MacValueRequest => |r| mac_mac_workspace_store_tree_upgrade_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workspace_store_tab_creation" : MacValueRequest => |r| mac_mac_workspace_store_tab_creation_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workspace_store_tab_open" : MacValueRequest => |r| mac_mac_workspace_store_tab_open_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_workspace_store_tab_close" : MacValueRequest => |r| mac_mac_workspace_store_tab_close_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_rule_exact_strict_null" : MacValueRequest => |r| mac_mac_rule_exact_strict_null_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_rule_numeric_range" : MacValueRequest => |r| mac_mac_rule_numeric_range_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_display_preset_parse" : MacValueRequest => |r| mac_mac_display_preset_parse_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_display_recommend_layout" : MacValueRequest => |r| mac_mac_display_recommend_layout_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_display_projection_plan" : MacValueRequest => |r| mac_mac_display_projection_plan_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_display_window_action" : MacValueRequest => |r| mac_mac_display_window_action_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_display_collapsed_pill_bounds" : MacValueRequest => |r| mac_mac_display_collapsed_pill_bounds_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_pane_drop_zone" : MacValueRequest => |r| mac_mac_pane_drop_zone_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_pane_drop_preview_style" : MacValueRequest => |r| mac_mac_pane_drop_preview_style_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_pane_layout_rects" : MacValueRequest => |r| mac_mac_pane_layout_rects_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_floating_orientation" : MacValueRequest => |r| mac_mac_floating_orientation_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_floating_format_label" : MacValueRequest => |r| mac_mac_floating_format_label_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_app_stream_mode_transition" : MacValueRequest => |r| mac_app_stream_mode_transition_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_app_stream_mode_enabled_ops" : MacValueRequest => |r| mac_app_stream_mode_enabled_ops_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_panel_screenshot_transition" : MacValueRequest => |r| mac_panel_screenshot_transition_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "mac_mac_floating_aspect_resolve" : MacValueRequest => |r| mac_mac_floating_aspect_resolve_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?,
    "route_select_best_candidate" : CandidateSelectionRequest => |r| client_candidate_selection_chips() .run(&DEFAULT_CLIENT_CANDIDATE_SELECTION_COLD, r)?,
    "route_media_stall_recovery" : MediaStallRecoveryInput => |r| evaluate_client_media_stall_recovery(r)?,
    "relay_validate_update" : RelayUpdateValidationRequest => |r| relay_update_validation_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?,
    "relay_normalize_endpoints" : RelayNormalizeRequest => |r| relay_endpoint_normalization_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?,
    "relay_normalize_sessions" : RelayNormalizeRequest => |r| relay_session_normalization_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?,
    "relay_normalize_apps" : RelayNormalizeRequest => |r| relay_app_normalization_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?,
    "relay_filter_directory" : RelayDirectoryFilterRequest => |r| relay_directory_filter_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?,
    "file_transfer_resume_accept_proof" : AcceptDownloadProofRequest => |req| file_transfer_resume_accept_proof_chips() .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?,
    "file_transfer_resume_validate_complete" : ValidateDownloadCompleteRequest => |req| file_transfer_resume_validate_complete_chips() .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?,
    "file_transfer_resume_download_chunk_gate" : DownloadChunkGateRequest => |req| file_transfer_resume_download_chunk_gate_chips() .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?,
    "file_transfer_resume_select_resume_event" : SelectResumeEventRequest => |req| file_transfer_resume_select_resume_event_chips() .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?,
    "file_transfer_resume_compute_percent" : ComputeTransferPercentRequest => |req| file_transfer_resume_compute_percent_chips() .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?,
    "file_transfer_resume_resolve_parent_directory" : ResolveParentDirectoryRequest => |req| file_transfer_resume_resolve_parent_directory_chips() .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?,
    "file_transfer_enabled_ops" : FileTransferEnabledOpsRequest => |r| file_transfer_enabled_ops_chips() .run(&DEFAULT_FILE_TRANSFER_COLD_POLICY, r)?,
    "file_transfer_transition" : FileTransferTransitionRequest => |r| file_transfer_transition_chips() .run(&DEFAULT_FILE_TRANSFER_COLD_POLICY, r)?,
    "endpoint_host_parse" : EndpointHostParseRequest => |req| endpoint_host_parse_chips() .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?,
    "endpoint_host_private_lan" : EndpointHostPrivateLanRequest => |req| endpoint_host_private_lan_chips() .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?,
    "endpoint_host_loopback" : EndpointHostLoopbackRequest => |req| endpoint_host_loopback_chips() .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?,
    "endpoint_host_split_port" : EndpointHostSplitPortRequest => |req| endpoint_host_split_port_chips() .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?,
    "recovery_prepare_preflight" : RecoveryPreparePreflightRequest => |req| recovery_prepare_preflight_chips() .run(&DEFAULT_RECOVERY_COLD_POLICY, req)?,
    "recovery_filter_endpoints" : RecoveryFilterEndpointsRequest => |req| recovery_filter_endpoints_chips() .run(&DEFAULT_RECOVERY_COLD_POLICY, req)?,
    "recovery_resolve_outcome" : RecoveryResolveOutcomeRequest => |req| recovery_resolve_outcome_chips() .run(&DEFAULT_RECOVERY_COLD_POLICY, req)?,
    "traversal_config_resolve_path_order" : TraversalPathOrderRequest => |req| traversal_config_resolve_path_order_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_normalize_transport_mode" : TraversalTransportModeRequest => |req| traversal_config_normalize_transport_mode_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_infer_direct_path" : TraversalDirectPathRequest => |req| traversal_config_infer_direct_path_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_is_likely_tailscale" : TraversalTailscaleHostRequest => |req| traversal_config_is_likely_tailscale_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_endpoint_matches_daemon" : TraversalEndpointDaemonMatchRequest => |req| traversal_config_endpoint_matches_daemon_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_allowed_auto_ws_candidate" : TraversalAutoWsCandidateRequest => |req| traversal_config_allowed_auto_ws_candidate_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_turn_ice_servers" : TraversalTurnIceRequest => |req| traversal_config_turn_ice_servers_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "traversal_config_direct_ice_servers" : TraversalDirectIceRequest => |req| traversal_config_direct_ice_servers_chips() .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?,
    "route_health_build_key" : RouteHealthBuildKeyRequest => |req| route_health_build_key_chips() .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?,
    "route_selector_select_route" : RouteSelectorRequest => |req| route_selector_select_route_chips() .run(&DEFAULT_ROUTE_SELECTOR_COLD_POLICY, req)?,
    "bridge_settings_server_name_normalize" : BridgeServerNameNormalizeRequest => |req| bridge_settings_server_name_normalize_chips() .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?,
    "bridge_settings_server_canonical_score" : BridgeServerCanonicalScoreRequest => |req| bridge_settings_server_canonical_score_chips() .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?,
    "bridge_settings_drawer_filter_mode" : BridgeDrawerFilterModeRequest => |req| bridge_settings_drawer_filter_mode_chips() .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?,
    "bridge_settings_default_server_resolve" : BridgeDefaultServerResolveRequest => |req| bridge_settings_default_server_resolve_chips() .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?,
    "connection_share_normalize_actions" : ConnectionShareNormalizeActionsRequest => |req| connection_share_normalize_actions_chips() .run(&DEFAULT_CONNECTION_SHARE_COLD_POLICY, req)?,
    "connection_share_normalize_host_fields" : ConnectionShareNormalizeHostRequest => |req| connection_share_normalize_host_chips() .run(&DEFAULT_CONNECTION_SHARE_COLD_POLICY, req)?,
    "bridge_endpoint_normalize_port" : BridgeEndpointNormalizePortRequest => |req| bridge_endpoint_normalize_port_chips() .run(&DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY, req)?,
    "bridge_endpoint_resolve_plain" : BridgeEndpointResolvePlainRequest => |req| bridge_endpoint_resolve_plain_chips() .run(&DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY, req)?,
    "socket_backends_webrtc_ready_state" : WebRtcReadyStateRequest => |req| socket_backends_webrtc_ready_state_chips() .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?,
    "socket_backends_webrtc_route_detect" : WebRtcResolvedRouteRequest => |req| socket_backends_webrtc_route_detect_chips() .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?,
    "socket_backends_webrtc_connection_state" : WebRtcConnectionStateRequest => |req| socket_backends_webrtc_connection_state_chips() .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?,
    "socket_backends_webrtc_signal_frame" : WebRtcSignalFrameRequest => |req| socket_backends_webrtc_signal_frame_chips() .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?,
    "traversal_candidate_batch_plan" : CandidateBatchPlanRequest => |req| traversal_candidate_batch_plan_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_standard_open_route" : StandardOpenRequest => |req| traversal_standard_open_route_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_standard_close_route" : StandardCloseRequest => |req| traversal_standard_close_route_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_initial_failure_fallback" : InitialFailureFallbackRequest => |req| traversal_initial_failure_fallback_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_initial_control_gate" : InitialControlGateRequest => |req| traversal_initial_control_gate_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_standard_message_route" : StandardMessageRouteRequest => |req| traversal_standard_message_route_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_standby_control_gate" : StandbyControlGateRequest => |req| traversal_standby_control_gate_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_race_fallback_gate" : RaceFallbackGateRequest => |req| traversal_race_fallback_gate_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "traversal_initial_event_route" : InitialEventRouteRequest => |req| traversal_initial_event_route_chips() .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?,
    "diagnostics_layer_status_rollup" : LayerRollupRequest => |req| network_diagnostics_layer_status_rollup_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "diagnostics_dns_target_classify" : DnsTargetRequest => |req| network_diagnostics_dns_target_classify_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "diagnostics_topology_summary" : TopologySummaryRequest => |req| network_diagnostics_topology_summary_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "diagnostics_report_upload_route" : ReportUploadRequest => |req| network_diagnostics_report_upload_route_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "diagnostics_packet_size_matrix_verdict" : PacketSizeMatrixVerdictRequest => |req| network_diagnostics_packet_size_matrix_verdict_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "diagnostics_nat_hole_punch_diagnosis" : NatHolePunchDiagnosisRequest => |req| network_diagnostics_nat_hole_punch_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "diagnostics_measured_route_rank" : MeasuredRouteRankRequest => |req| network_diagnostics_measured_route_rank_chips() .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?,
    "receiver_stats_fold" : ReceiverStatsFoldRequest => |req| receiver_stats_fold(req),
    "receiver_stats_recovery_plan" : ReceiverStatsRecoveryRequest => |req| receiver_stats_recovery_chips() .run(&DEFAULT_RECEIVER_ENGINE_COLD_POLICY, req)?,
    "receiver_peer_health_resolve" : ReceiverPeerHealthResolveRequest => |req| receiver_peer_health_resolve(req)?,
    "receiver_peer_lifecycle_plan" : ReceiverPeerLifecycleRequest => |req| receiver_peer_lifecycle_chips() .run(&DEFAULT_RECEIVER_ENGINE_COLD_POLICY, req)?,
    "reconnect_gate_plan" : ReconnectGateRequest => |req| recovery_reconnect_gate_chips() .run(&DEFAULT_RECOVERY_GATE_COLD_POLICY, req)?,
    "keyframe_recovery_plan" : KeyframeRecoveryRequest => |req| recovery_keyframe_chips() .run(&DEFAULT_RECOVERY_GATE_COLD_POLICY, req)?,
    "route_health_is_expired" : RouteHealthExpiredRequest => |req| route_health_is_expired_chips() .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?,
    "route_health_matches_scope" : RouteHealthMatchesScopeRequest => |req| route_health_matches_scope_chips() .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?,
    "route_health_smooth_rtt" : RouteHealthSmoothRttRequest => |req| route_health_smooth_rtt_chips() .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?,
    "route_health_failure_status" : RouteHealthFailureStatusRequest => |req| route_health_failure_status_chips() .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?,
    "route_auth_normalize_close_code" : RouteAuthNormalizeCloseCodeRequest => |req| route_auth_normalize_close_code_chips() .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?,
    "route_auth_is_auth_failure" : RouteAuthIsAuthFailureRequest => |req| route_auth_is_auth_failure_chips() .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?,
    "route_auth_extract_host" : RouteAuthExtractHostRequest => |req| route_auth_extract_host_chips() .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?,
    "route_auth_classify_host" : RouteAuthClassifyHostRequest => |req| route_auth_classify_host_chips() .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?,
    "route_auth_classify_direct_route" : RouteAuthClassifyDirectRouteRequest => |req| route_auth_classify_direct_route_chips() .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?,
    "file_browser_normalize_path" : FileBrowserNormalizePathRequest => |req| file_browser_normalize_path_chips() .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?,
    "file_browser_join_path" : FileBrowserJoinPathRequest => |req| file_browser_join_path_chips() .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?,
    "file_browser_parent_path" : FileBrowserParentPathRequest => |req| file_browser_parent_path_chips() .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?,
    "file_browser_extension" : FileBrowserExtensionRequest => |req| file_browser_extension_chips() .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?,
    "file_browser_preview_decision" : FileBrowserPreviewRequest => |req| file_browser_preview_chips() .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?,
    "ui_projection_ota_button" : UiProjectionOtaButtonRequest => |req| ui_projection_ota_button_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "ui_projection_network_route" : UiProjectionNetworkRouteRequest => |req| ui_projection_network_route_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "ui_projection_stream_lifecycle" : UiProjectionStreamLifecycleRequest => |req| ui_projection_stream_lifecycle_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "ui_projection_viewport_zoom" : UiProjectionViewportZoomRequest => |req| ui_projection_viewport_zoom_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "ui_projection_file_transfer" : UiProjectionFileTransferRequest => |req| ui_projection_file_transfer_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "ui_projection_transport_session_status" : UiProjectionTransportSessionStatusRequest => |req| ui_projection_transport_session_status_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "ui_projection_session_runtime_capability" : UiProjectionSessionRuntimeCapabilityRequest => |req| ui_projection_session_runtime_capability_chips() .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?,
    "client_transport_mux_enabled_ops" : ClientTransportMuxEnabledOpsRequest => |req| client_transport_mux_enabled_ops_chips() .run(&DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY, req)?,
    "client_transport_mux_transition" : ClientTransportMuxTransitionRequest => |req| client_transport_mux_transition_chips() .run(&DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY, req)?,
    "video_render_pipeline_enabled_ops" : VideoRenderPipelineEnabledOpsRequest => |req| video_render_pipeline_enabled_ops_chips() .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, req)?,
    "video_render_pipeline_transition" : VideoRenderPipelineTransitionRequest => |req| video_render_pipeline_transition_chips() .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, req)?,
    "video_render_pipeline_derive_state" : VideoRenderPipelineDeriveStateRequest => |req| video_render_pipeline_derive_state_chips() .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, req)?,
    "network_transport_plane_enabled_ops" : NetworkTransportPlaneEnabledOpsRequest => |req| network_transport_plane_enabled_ops_chips() .run(&DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY, req)?,
    "network_transport_plane_transition" : NetworkTransportPlaneTransitionRequest => |req| network_transport_plane_transition_chips() .run(&DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY, req)?,
    "terminal_follow_scroll_enabled_ops" : TerminalFollowScrollEnabledOpsRequest => |req| terminal_follow_scroll_enabled_ops_chips() .run(&DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY, req)?,
    "terminal_follow_scroll_transition" : TerminalFollowScrollTransitionRequest => |req| terminal_follow_scroll_transition_chips() .run(&DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY, req)?,
    "workspace_ui_shell_enabled_ops" : WorkspaceUiShellEnabledOpsRequest => |req| workspace_ui_shell_enabled_ops_chips() .run(&DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY, req)?,
    "workspace_ui_shell_transition" : WorkspaceUiShellTransitionRequest => |req| workspace_ui_shell_transition_chips() .run(&DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY, req)?,
    "app_page_nav_enabled_ops" : AppPageNavEnabledOpsRequest => |req| app_page_nav_enabled_ops_chips() .run(&DEFAULT_APP_PAGE_NAV_COLD_POLICY, req)?,
    "app_page_nav_transition" : AppPageNavTransitionRequest => |req| app_page_nav_transition_chips() .run(&DEFAULT_APP_PAGE_NAV_COLD_POLICY, req)?,
    "viewport_zoom_pan_enabled_ops" : ViewportZoomPanEnabledOpsRequest => |req| viewport_zoom_pan_enabled_ops_chips() .run(&DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY, req)?,
    "viewport_zoom_pan_transition" : ViewportZoomPanTransitionRequest => |req| viewport_zoom_pan_transition_chips() .run(&DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY, req)?,
    "app_update_delivery_decide" : AppUpdateDeliveryRequest => |req| app_update_delivery_chips() .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?,
    "app_update_download_completion_decide" : AppUpdateDownloadCompletionRequest => |req| app_update_download_completion_chips() .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?,
    "app_update_ota_enabled_ops" : AppUpdateOtaEnabledOpsRequest => |req| app_update_ota_enabled_ops_chips() .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?,
    "app_update_ota_transition" : AppUpdateOtaTransitionRequest => |req| app_update_ota_transition_chips() .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?,
    "stream_recovery_decide" : StreamIntentRecoveryFacts => |facts| stream_recovery_chips() .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, facts)?,
    "window_stream_capability" : HostStreamCapabilityInput => |r| host_stream_capability_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?,
    "window_stream_catalog" : StreamCatalogInput => |r| host_stream_catalog_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?,
    "window_group_prompt_order" : GroupPromptOrderRequest => |r| group_prompt_order_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?,
    "window_group_members_changed" : GroupMembersChangedRequest => |r| group_members_changed_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?,
    "window_stream_enabled_ops" : StreamEnabledOpsRequest => |r| stream_enabled_ops_chips().run(&DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY, r)?,
    "window_stream_transition" : StreamTransitionRequest => |r| stream_transition_chips().run(&DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY, r)?,
    "window_stream_legacy_phase" : LegacyPhaseRequest => |r| stream_legacy_phase_chips().run(&DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY, r)?,
    "cli_argv_normalize" : CliArgvNormalizeRequest => |r| cli_argv_normalize_chips().run(&DEFAULT_CLI_CLIENT_COLD_POLICY, r)?,
    "cli_auth_bootstrap" : CliAuthBootstrapRequest => |r| cli_auth_bootstrap_chips().run(&DEFAULT_CLI_CLIENT_COLD_POLICY, r)?,
    "cli_exec_session_select" : CliExecSessionSelectRequest => |r| cli_exec_session_select_chips().run(&DEFAULT_CLI_CLIENT_COLD_POLICY, r)?,
    "cli_hub_command_dispatch" : CliHubCommandDispatchRequest => |r| cli_hub_command_dispatch_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?,
    "cli_hub_ttl_parse" : CliHubTtlParseRequest => |r| cli_hub_ttl_parse_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?,
    "cli_hub_backend_admission" : CliHubBackendAdmissionRequest => |r| cli_hub_backend_admission_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?,
    "cli_hub_option_classify" : CliHubOptionClassifyRequest => |r| cli_hub_option_classify_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?,
    "cli_slots_server_match" : CliSlotServerMatchRequest => |r| cli_slots_server_match_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?,
    "cli_slots_session_match" : CliSlotSessionMatchRequest => |r| cli_slots_session_match_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?,
    "cli_slots_preview_verify" : CliSlotPreviewVerifyRequest => |r| cli_slots_preview_verify_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?,
    "cli_slots_mutation_outcome" : CliSlotMutationOutcomeRequest => |r| cli_slots_mutation_outcome_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?,
    "cli_slot_cli_binding_preflight" : CliSlotBindingPreflightRequest => |r| cli_slot_cli_binding_preflight_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?,
    "cli_slot_cli_list_projection" : CliSlotListProjectionRequest => |r| cli_slot_cli_list_projection_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?,
    "cli_slot_cli_sync_scope" : CliSlotSyncScopeRequest => |r| cli_slot_cli_sync_scope_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?,
    "cli_slot_cli_set_and_preview" : CliSlotSetAndPreviewRequest => |r| cli_slot_cli_set_and_preview_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?,
    "cli_account_client_slot_server_error" : CliAccountSlotServerErrorRequest => |r| cli_account_client_slot_server_error_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?,
    "cli_account_client_slot_http_action" : CliAccountSlotHttpActionRequest => |r| cli_account_client_slot_http_action_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?,
    "cli_account_client_http_response_gate" : CliAccountHttpResponseGateRequest => |r| cli_account_client_http_response_gate_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?,
    "cli_account_client_relay_url_validate" : CliAccountRelayUrlValidateRequest => |r| cli_account_client_relay_url_validate_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?,
    "cli_app_messaging_cli_error_code" : CliAppCliErrorCodeRequest => |r| cli_app_messaging_cli_error_code_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?,
    "cli_app_messaging_frame_exit_code" : CliAppFrameExitCodeRequest => |r| cli_app_messaging_frame_exit_code_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?,
    "cli_app_messaging_file_start_continuation" : CliAppFileStartContinuationRequest => |r| cli_app_messaging_file_start_continuation_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?,
    "cli_app_messaging_file_chunk_step" : CliAppFileChunkStepRequest => |r| cli_app_messaging_file_chunk_step_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?,
    "cli_daemon_management_public_manifest" : CliDaemonPublicManifestRequest => |r| cli_daemon_management_public_manifest_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?,
    "cli_daemon_management_payload_compat" : CliDaemonPayloadCompatRequest => |r| cli_daemon_management_payload_compat_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?,
    "cli_daemon_management_native_probe" : CliDaemonNativeProbeRequest => |r| cli_daemon_management_native_probe_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?,
    "cli_daemon_management_readonly_preflight" : CliDaemonReadOnlyPreflightRequest => |r| cli_daemon_management_readonly_preflight_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?,
    "android_session_remote_window_stream_start_preflight" : SessionValueRequest => |r| android_session_remote_window_stream_start_preflight_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_target_network_probe_failure_route" : SessionValueRequest => |r| android_session_target_network_probe_failure_route_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_http_transfer_eligibility" : SessionValueRequest => |r| android_session_session_http_transfer_eligibility_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_paste_transport_recovery" : SessionValueRequest => |r| android_session_session_paste_transport_recovery_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_remote_window_payload_envelope" : SessionValueRequest => |r| android_session_remote_window_payload_envelope_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_http_transfer_response" : SessionValueRequest => |r| android_session_session_http_transfer_response_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_target_network_probe_admission" : SessionValueRequest => |r| android_session_target_network_probe_admission_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_buffer_frame_repair_preflight" : SessionValueRequest => |r| android_session_buffer_frame_repair_preflight_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_remote_window_media_ice_route" : SessionValueRequest => |r| android_session_remote_window_media_ice_route_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_live_buffer_admission" : SessionValueRequest => |r| android_session_session_live_buffer_admission_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_remote_window_transport_poll" : SessionValueRequest => |r| android_session_remote_window_transport_poll_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_target_paste_receipt" : SessionValueRequest => |r| android_session_session_target_paste_receipt_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_frame_rejection_disposition" : SessionValueRequest => |r| android_session_frame_rejection_disposition_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_target_socket_failure_route" : SessionValueRequest => |r| android_session_target_socket_failure_route_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_target_network_signal_sweep" : SessionValueRequest => |r| android_session_target_network_signal_sweep_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_buffer_post_apply_followup" : SessionValueRequest => |r| android_session_buffer_post_apply_followup_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_schedule_reconnect" : SessionValueRequest => |r| android_session_session_schedule_reconnect_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_mux_channel_control_status" : SessionValueRequest => |r| android_session_mux_channel_control_status_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_target_mux_channel_failure" : SessionValueRequest => |r| android_session_target_mux_channel_failure_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_mux_channel_opened" : SessionValueRequest => |r| android_session_session_mux_channel_opened_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_mux_ready_dispatch" : SessionValueRequest => |r| android_session_session_mux_ready_dispatch_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_close_disposition" : SessionValueRequest => |r| android_session_session_close_disposition_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_post_apply_visible_range" : SessionValueRequest => |r| android_session_post_apply_visible_range_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_image_paste_lane" : SessionValueRequest => |r| android_session_session_image_paste_lane_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_buffer_pull_suppression" : SessionValueRequest => |r| android_session_buffer_pull_suppression_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_mux_open_intent" : SessionValueRequest => |r| android_session_session_mux_open_intent_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_buffer_sync_epoch_gate" : SessionValueRequest => |r| android_session_buffer_sync_epoch_gate_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_buffer_head_pull_plan" : SessionValueRequest => |r| android_session_buffer_head_pull_plan_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_session_connect_reuse" : SessionValueRequest => |r| android_session_session_connect_reuse_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_full_tail_authority" : SessionValueRequest => |r| android_session_full_tail_authority_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_session_mux_channel_close" : SessionValueRequest => |r| android_session_mux_channel_close_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?,
    "android_relay_http_auth_gate" : RelayValueRequest => |r| android_relay_http_auth_gate_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_host_registration" : RelayValueRequest => |r| android_relay_host_registration_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_client_peer_admit" : RelayValueRequest => |r| android_relay_client_peer_admit_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_host_envelope_route" : RelayValueRequest => |r| android_relay_host_envelope_route_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_update_static_serve" : RelayValueRequest => |r| android_relay_update_static_serve_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_device_stream_frame" : RelayValueRequest => |r| android_relay_device_stream_frame_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_client_signal_forward" : RelayValueRequest => |r| android_relay_client_signal_forward_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_challenge_consume" : RelayValueRequest => |r| android_relay_store_challenge_consume_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_offline_device_cleanup" : RelayValueRequest => |r| android_relay_store_offline_device_cleanup_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_machine_enroll" : RelayValueRequest => |r| android_relay_store_machine_enroll_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_machine_access" : RelayValueRequest => |r| android_relay_store_machine_access_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_account_auth" : RelayValueRequest => |r| android_relay_store_account_auth_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_token_lifecycle" : RelayValueRequest => |r| android_relay_store_token_lifecycle_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_token_retention" : RelayValueRequest => |r| android_relay_store_token_retention_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "android_relay_store_daemon_directory" : RelayValueRequest => |r| android_relay_store_daemon_directory_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?,
    "cli_terminal_session_local_command" : CliSessionLocalCommandRouteRequest => |r| cli_terminal_session_local_command_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?,
    "cli_terminal_session_connection_event" : CliSessionConnectionEventRequest => |r| cli_terminal_session_connection_event_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?,
    "cli_terminal_session_exit_synthesis" : CliSessionTerminalExitRequest => |r| cli_terminal_session_exit_synthesis_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?,
    "cli_terminal_session_stage_failure" : CliSessionStageFailureRequest => |r| cli_terminal_session_stage_failure_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?,
    "cli_mirror_effective_bounds" : CliMirrorEffectiveBoundsRequest => |r| cli_mirror_effective_bounds_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?,
    "cli_mirror_visible_request" : CliMirrorVisibleRequestRequest => |r| cli_mirror_visible_request_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?,
    "cli_mirror_head_epoch" : CliMirrorHeadEpochRequest => |r| cli_mirror_head_epoch_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?,
    "cli_mirror_frame_rejection" : CliMirrorFrameRejectionRequest => |r| cli_mirror_frame_rejection_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?,
    "cli_connection_target_response_settle" : CliTargetResponseRequest => |r| cli_connection_target_response_settle_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?,
    "cli_connection_mux_ready_admission" : CliMuxReadyAdmissionRequest => |r| cli_connection_mux_ready_admission_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?,
    "cli_connection_channel_opened_admission" : CliChannelOpenedAdmissionRequest => |r| cli_connection_channel_opened_admission_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?,
    "cli_connection_mux_error_disposition" : CliMuxErrorDispositionRequest => |r| cli_connection_mux_error_disposition_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?,
    "cli_sync_publish_entry_diff" : CliSyncPublishEntryDiffRequest => |r| cli_sync_publish_entry_diff_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?,
    "cli_sync_pull_entry_disposition" : CliSyncPullEntryDispositionRequest => |r| cli_sync_pull_entry_disposition_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?,
    "cli_sync_pull_prune" : CliSyncPullPruneRequest => |r| cli_sync_pull_prune_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?,
    "cli_sync_os_scheduler_backend" : CliSyncOsSchedulerBackendRequest => |r| cli_sync_os_scheduler_backend_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?,
    "hub_best_route" : BestRouteRequest => |r| hub_best_route_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?,
    "hub_storage_selection" : StorageSelectionRequest => |r| hub_storage_selection_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?,
    "hub_clipboard_filter" : ClipboardFilterRequest => |r| hub_clipboard_filter_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?,
    "hub_clipboard_idempotent_sync" : ClipboardIdempotentSyncRequest => |r| hub_clipboard_idempotent_sync_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?,
    "workspace_atlas_grid" : AtlasGridRequest => |r| workspace_atlas_grid_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_host_resolve" : HostResolveRequest => |r| workspace_host_resolve_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_desktop_arrangement" : DesktopArrangementRequest => |r| workspace_desktop_arrangement_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_phone_window_pool" : PhonePoolRequest => |r| workspace_phone_pool_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_sync_status" : SyncStatusRequest => |r| workspace_sync_status_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_upload_action" : UploadActionRequest => |r| workspace_upload_action_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_download_action" : DownloadActionRequest => |r| workspace_download_action_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "workspace_adaptive_stage" : AdaptiveStageRequest => |r| workspace_adaptive_stage_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?,
    "window_semantics_target" : TargetSemanticsRequest => |r| target_semantics_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_semantics_groups" : SemanticsGroupsRequest => |r| semantics_groups_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_semantics_default_target" : DefaultTargetRequest => |r| default_target_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_display_source_size" : DisplaySourceSizeRequest => |r| display_source_size_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_media_content_rect" : MediaContentRectRequest => |r| media_content_rect_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_aspect_rect" : AspectRectRequest => |r| aspect_rect_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_zoomed_content_rect" : ZoomedContentRectRequest => |r| zoomed_content_rect_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_canvas_pixel_size" : CanvasPixelSizeRequest => |r| canvas_pixel_size_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_normalized_point" : NormalizedPointRequest => |r| normalized_point_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_tiled_viewer_crop" : TiledViewerCropRequest => |r| tiled_viewer_crop_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_preview_slots" : PreviewSlotsRequest => |r| preview_slots_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_stream_bitrate" : StreamBitrateRequest => |r| stream_bitrate_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_playout_delay" : PlayoutDelayRequest => |r| playout_delay_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_dynamic_playout_delay" : DynamicPlayoutDelayRequest => |r| dynamic_playout_delay_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_ice_direct_tier" : IceDirectTierRequest => |r| ice_direct_tier_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?,
    "window_app_name" : AppNameRequest => |r| app_name_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?,
    "window_app_identity_matches" : AppIdentityMatchesRequest => |r| app_identity_matches_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?,
    "window_app_target_resolve" : ResolveCanonicalAppTargetRequest => |r| resolve_canonical_app_target_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?,
    "window_target_match" : TargetMatchRequest => |r| target_match_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?,
    "window_selection_decision" : SelectionDecisionRequest => |r| selection_decision_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?,
    "window_group_member_sync" : GroupMemberSyncRequest => |r| group_member_sync_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?,
    "android_workspace_decide_exact" : WorkspaceTableRequest => |r| android_workspace_decide_exact_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_decide_ordered" : WorkspaceTableRequest => |r| android_workspace_decide_ordered_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_decide_fact" : WorkspaceTableRequest => |r| android_workspace_decide_fact_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_decide_range" : WorkspaceTableRequest => |r| android_workspace_decide_range_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_stream_member" : WorkspaceTableRequest => |r| android_workspace_stream_member_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_focus" : WorkspaceTableRequest => |r| android_workspace_focus_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_state_fact" : WorkspaceTableRequest => |r| android_workspace_state_fact_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_workspace_state_fact_unique" : WorkspaceTableRequest => |r| android_workspace_state_fact_unique_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?,
    "android_remote_window_recovery_decide" : serde_json::Value => |s| android_remote_window_recovery_decide_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?,
    "android_connection_service_transition" : serde_json::Value => |s| android_connection_service_transition_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?,
    "android_remote_window_dual_stream_transition" : serde_json::Value => |s| android_remote_window_dual_stream_transition_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?,
    "android_remote_window_receiver_plan_reconcile" : serde_json::Value => |s| android_remote_window_receiver_plan_reconcile_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?,
    "android_remote_window_screenshot_preview_transition" : serde_json::Value => |s| android_remote_window_screenshot_preview_transition_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?,
    "android_terminal_terminal_keyboard_shell_height" : TerminalValueRequest => |r| android_terminal_terminal_keyboard_shell_height_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_keyboard_toggle" : TerminalValueRequest => |r| android_terminal_terminal_keyboard_toggle_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_keyboard_ime_emit" : TerminalValueRequest => |r| android_terminal_terminal_keyboard_ime_emit_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_keyboard_ime_key_route" : TerminalValueRequest => |r| android_terminal_terminal_keyboard_ime_key_route_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_quickbar_shell_surface" : TerminalValueRequest => |r| android_terminal_terminal_quickbar_shell_surface_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_quickbar_draft_sync" : TerminalValueRequest => |r| android_terminal_terminal_quickbar_draft_sync_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_quickbar_split_tool" : TerminalValueRequest => |r| android_terminal_terminal_quickbar_split_tool_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_quickbar_file_attach" : TerminalValueRequest => |r| android_terminal_terminal_quickbar_file_attach_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_quickbar_row_layout" : TerminalValueRequest => |r| android_terminal_terminal_quickbar_row_layout_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_page_pane_attach" : TerminalValueRequest => |r| android_terminal_terminal_page_pane_attach_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_page_tab_swipe" : TerminalValueRequest => |r| android_terminal_terminal_page_tab_swipe_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_page_workspace_pane_close" : TerminalValueRequest => |r| android_terminal_terminal_page_workspace_pane_close_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_page_workspace_restore" : TerminalValueRequest => |r| android_terminal_terminal_page_workspace_restore_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_video_primary_mode" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_video_primary_mode_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_target_select" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_target_select_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_fresh_target_match" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_fresh_target_match_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_stream_setup_admit" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_stream_setup_admit_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_stream_starter_admission_intent" : TerminalValueRequest => |r| android_terminal_remote_window_stream_starter_admission_intent_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_stream_starter_video_profile_mode" : TerminalValueRequest => |r| android_terminal_remote_window_stream_starter_video_profile_mode_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_stream_starter_launch_dispatch" : TerminalValueRequest => |r| android_terminal_remote_window_stream_starter_launch_dispatch_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_stream_starter_settlement_policy" : TerminalValueRequest => |r| android_terminal_remote_window_stream_starter_settlement_policy_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_view_mirror_fixed_bounds" : TerminalValueRequest => |r| android_terminal_terminal_view_mirror_fixed_bounds_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_view_follow_scroll_guard" : TerminalValueRequest => |r| android_terminal_terminal_view_follow_scroll_guard_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_view_surface_layer_style" : TerminalValueRequest => |r| android_terminal_terminal_view_surface_layer_style_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_terminal_view_follow_scroll_target" : TerminalValueRequest => |r| android_terminal_terminal_view_follow_scroll_target_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_projection_close_dialog" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_projection_close_dialog_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_projection_aspect_resize" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_projection_aspect_resize_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_overlay_projection_controller_disposition" : TerminalValueRequest => |r| android_terminal_remote_window_overlay_projection_controller_disposition_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_message_input_enqueue" : TerminalValueRequest => |r| android_terminal_remote_window_message_input_enqueue_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_message_input_ack" : TerminalValueRequest => |r| android_terminal_remote_window_message_input_ack_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_message_atlas_verify" : TerminalValueRequest => |r| android_terminal_remote_window_message_atlas_verify_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_message_quality_settle" : TerminalValueRequest => |r| android_terminal_remote_window_message_quality_settle_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_video_quality_zoom_capture" : TerminalValueRequest => |r| android_terminal_remote_window_video_quality_zoom_capture_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_video_quality_pressure_classify" : TerminalValueRequest => |r| android_terminal_remote_window_video_quality_pressure_classify_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_video_quality_adaptive_step" : TerminalValueRequest => |r| android_terminal_remote_window_video_quality_adaptive_step_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_video_quality_initial_network" : TerminalValueRequest => |r| android_terminal_remote_window_video_quality_initial_network_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_source_rect" : TerminalValueRequest => |r| android_terminal_remote_window_surface_source_rect_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_pinch_disposition" : TerminalValueRequest => |r| android_terminal_remote_window_surface_pinch_disposition_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_classic_double_tap" : TerminalValueRequest => |r| android_terminal_remote_window_surface_classic_double_tap_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_wheel_route" : TerminalValueRequest => |r| android_terminal_remote_window_surface_wheel_route_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_workspace_pinch_stage" : TerminalValueRequest => |r| android_terminal_remote_window_surface_workspace_pinch_stage_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_pinch_fullscreen" : TerminalValueRequest => |r| android_terminal_remote_window_surface_pinch_fullscreen_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_surface_long_press" : TerminalValueRequest => |r| android_terminal_remote_window_surface_long_press_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_docks_composer_ime" : TerminalValueRequest => |r| android_terminal_remote_window_docks_composer_ime_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_docks_draft_ack" : TerminalValueRequest => |r| android_terminal_remote_window_docks_draft_ack_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_docks_occlusion" : TerminalValueRequest => |r| android_terminal_remote_window_docks_occlusion_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "android_terminal_remote_window_docks_pc_key_dispatch" : TerminalValueRequest => |r| android_terminal_remote_window_docks_pc_key_dispatch_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?,
    "windows.workspace.target_admit" : HostValueRequest => |r| host_windows_workspace_target_admit_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "windows.remote_access_client" : HostValueRequest => |r| host_windows_remote_access_client_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "windows.profile.normalize" : HostValueRequest => |r| host_windows_profile_normalize_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "windows.profile.validate" : HostValueRequest => |r| host_windows_profile_validate_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "windows.workspace.open_plan" : HostValueRequest => |r| host_windows_workspace_open_plan_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "windows.workspace.close_plan" : HostValueRequest => |r| host_windows_workspace_close_plan_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "windows.workspace.move_plan" : HostValueRequest => |r| host_windows_workspace_move_plan_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "ios.native_host.admit_bridges" : HostValueRequest => |r| host_ios_native_host_admit_bridges_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "shared_remote_window_app_stream_routing" : SharedRemoteWindowValueRequest => |r| shared_remote_window_app_stream_routing_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_display_app_mover" : SharedRemoteWindowValueRequest => |r| shared_remote_window_display_app_mover_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_focus_canvas_backend" : SharedRemoteWindowValueRequest => |r| shared_remote_window_focus_canvas_backend_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_atlas_focus_uv_crop" : SharedRemoteWindowValueRequest => |r| shared_remote_window_atlas_focus_uv_crop_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_game_mode_profile" : SharedRemoteWindowValueRequest => |r| shared_remote_window_game_mode_profile_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_game_mode_capture_policy" : SharedRemoteWindowValueRequest => |r| shared_remote_window_game_mode_capture_policy_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_game_mode_capture_bounds" : SharedRemoteWindowValueRequest => |r| shared_remote_window_game_mode_capture_bounds_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_gamepad_projection" : SharedRemoteWindowValueRequest => |r| shared_remote_window_gamepad_projection_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_remote_audio_command" : SharedRemoteWindowValueRequest => |r| shared_remote_window_remote_audio_command_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_source_picker_visible_kinds" : SharedRemoteWindowValueRequest => |r| shared_remote_window_source_picker_visible_kinds_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_source_picker_shared_group" : SharedRemoteWindowValueRequest => |r| shared_remote_window_source_picker_shared_group_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_source_picker_launcher" : SharedRemoteWindowValueRequest => |r| shared_remote_window_source_picker_launcher_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_stage_side_gutter" : SharedRemoteWindowValueRequest => |r| shared_remote_window_stage_side_gutter_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_atlas_normalize_strategy" : SharedRemoteWindowValueRequest => |r| shared_remote_window_atlas_normalize_strategy_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_atlas_strategy_spec" : SharedRemoteWindowValueRequest => |r| shared_remote_window_atlas_strategy_spec_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_atlas_view_switch" : SharedRemoteWindowValueRequest => |r| shared_remote_window_atlas_view_switch_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_atlas_decompose_strategy" : SharedRemoteWindowValueRequest => |r| shared_remote_window_atlas_decompose_strategy_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_atlas_from_axes" : SharedRemoteWindowValueRequest => |r| shared_remote_window_atlas_from_axes_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_stream_visibility" : SharedRemoteWindowValueRequest => |r| shared_remote_window_stream_visibility_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_thumbnail_projection" : SharedRemoteWindowValueRequest => |r| shared_remote_window_thumbnail_projection_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_virtual_control_tap_action" : SharedRemoteWindowValueRequest => |r| shared_remote_window_virtual_control_tap_action_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_virtual_control_drag_mode" : SharedRemoteWindowValueRequest => |r| shared_remote_window_virtual_control_drag_mode_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "shared_remote_window_virtual_display_validation" : SharedRemoteWindowValueRequest => |r| shared_remote_window_virtual_display_validation_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?,
    "ios_host_bind_adapter" : HostValueRequest => |r| host_ios_bridge_binding_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "ios.host.lifecycle_signal" : HostValueRequest => |r| ios_host_lifecycle_signal_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "ios.device.app_state" : HostValueRequest => |r| ios_device_app_state_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "ios.ime.project_context" : HostValueRequest => |r| ios_ime_project_context_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "ios.permissions.validate" : HostValueRequest => |r| ios_permissions_validate_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "ios.host.control_payload" : HostValueRequest => |r| ios_host_control_payload_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?,
    "shared_business_terminal_cache_trim" : serde_json::Value => |v| shared_business_terminal_cache_trim_chips().run(&DEFAULT_SHARED_BUSINESS_COLD_POLICY, v)?,
    "shared_business_terminal_local_window" : serde_json::Value => |v| shared_business_terminal_local_window_chips().run(&DEFAULT_SHARED_BUSINESS_COLD_POLICY, v)?,
    "shared_business_terminal_update_kind" : serde_json::Value => |v| shared_business_terminal_update_kind_chips().run(&DEFAULT_SHARED_BUSINESS_COLD_POLICY, v)?,
}

fn dispatch(op: &str, req: &[u8]) -> Result<Vec<u8>, String> {
    if let Some(result) = dispatch_simple(op, req) {
        return result;
    }
    match op {
"policy_info" => {
            let p = active_network_policy();
            to_json(&json!({
                "schemaVersion": p.schema_version,
                "policyVersion": p.policy_version,
                "baselineCommit": p.baseline_commit,
                "lockStatus": p.lock_status,
                "baselineSha256": p.baseline_sha256,
                "activeSha256": p.active_sha256,
            }))
        }
"route_ice_policy" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: ClientIcePolicyInput,
                #[serde(default)]
                rules: Option<Vec<ClientIcePolicyRow>>,
            }
            let r: Req = parse(req)?;
            let out = eval_client_ice_policy(r.input, r.rules.as_deref())?;
            to_json(&out)
        }
"route_derive_ice_transport" => {
            let mem: NetworkRouteMemory = parse(req)?;
            to_json(&derive_client_ice_transport_policy(&mem))
        }
"route_derive_effective_policy" => {
            let mem: NetworkRouteMemory = parse(req)?;
            to_json(&derive_client_effective_route_policy(&mem))
        }
"route_path_classify" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(default)]
                label: Option<String>,
                #[serde(default)]
                rules: Option<Vec<ClientPathClassifyRow>>,
            }
            let r: Req = parse(req)?;
            let out = classify_client_path_label(r.label.as_deref(), r.rules.as_deref())?;
            to_json(&out)
        }
"route_enabled_ops" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                memory: NetworkRouteMemory,
                ctx: NetworkRouteEvalContext,
            }
            let r: Req = parse(req)?;
            to_json(&enabled_client_route_operations(&r.memory, r.ctx))
        }
"route_transition_plan" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: ClientTransitionPlanInput,
                #[serde(default)]
                plan_rules: Option<Vec<ClientTransitionPlanRow>>,
                #[serde(default)]
                ice_rules: Option<Vec<ClientIcePolicyRow>>,
            }
            let r: Req = parse(req)?;
            let out = project_client_transition_plan(
                r.input,
                r.plan_rules.as_deref(),
                r.ice_rules.as_deref(),
            )?;
            to_json(&out)
        }
"route_evaluate_transition" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                memory: NetworkRouteMemory,
                event: ClientNetworkRouteEvent,
                ctx: NetworkRouteEvalContext,
            }
            let r: Req = parse(req)?;
            let out = evaluate_client_route_transition(&r.memory, &r.event, r.ctx)?;
            to_json(&out)
        }
"route_rank_traversal_candidates" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                candidates: Vec<RankableTraversalCandidate>,
            }
            let r: Req = parse(req)?;
            to_json(&rank_client_traversal_indices(&r.candidates))
        }
"abr_resolution_dimensions" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                source: Dimensions,
                mode: ResolutionMode,
            }
            let r: Req = parse(req)?;
            let out = resolve_resolution_dimensions(r.source, r.mode)?;
            to_json(&out)
        }
"abr_stream_resolution" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                source_size: Dimensions,
                quality_preset: ResolutionPreset,
                resolution_mode: ResolutionMode,
            }
            let r: Req = parse(req)?;
            let out = resolve_stream_resolution(r.source_size, r.quality_preset, r.resolution_mode)?;
            to_json(&out)
        }
"abr_profile_apply_action" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                prev: ProfileShape,
                next: ProfileShape,
            }
            let r: Req = parse(req)?;
            let out = decide_profile_apply_action(&r.prev, &r.next)?;
            to_json(&out)
        }
"abr_step_down_smooth_scale" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                current_scale: f64,
            }
            let r: Req = parse(req)?;
            to_json(&step_down_smooth_resolution_gradient(r.current_scale))
        }
"abr_smooth_scale" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: SmoothBitrateScaleInput,
                #[serde(default)]
                rules: Option<Vec<SmoothBitrateScaleRow>>,
            }
            let r: Req = parse(req)?;
            let out = eval_smooth_bitrate_scale(r.input, r.rules.as_deref())?;
            to_json(&out)
        }
"abr_apply_bitrate_to_resolution" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                base_width: f64,
                base_height: f64,
                bitrate_bps: f64,
                #[serde(default)]
                preference: Option<AbrPreference>,
                #[serde(default)]
                at_final_stage: Option<bool>,
                #[serde(default)]
                current_scale: Option<f64>,
            }
            let r: Req = parse(req)?;
            let out = apply_bitrate_to_resolution(
                r.base_width,
                r.base_height,
                r.bitrate_bps,
                r.preference.unwrap_or(AbrPreference::Balanced),
                r.at_final_stage,
                r.current_scale,
            )?;
            to_json(&out)
        }
"abr_auto_route_switch" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: AbrAutoRouteSwitchInput,
                #[serde(default)]
                table: Option<Vec<AutoRouteSwitchTableRow>>,
                #[serde(default)]
                thresholds: Option<AbrAutoRouteSwitchThresholds>,
            }
            let r: Req = parse(req)?;
            let out = eval_auto_route_switch(r.input, r.table.as_deref(), r.thresholds)?;
            to_json(&out)
        }
"abr_resolve_auto_route" => {
            let input: AbrAutoRouteSwitchInput = parse(req)?;
            let out = eval_auto_route_switch(input, None, None)?;
            match out.switch_to {
                Some(AutoRouteSwitchTarget::RelayOnly) => to_json(&json!({
                    "switchTo": "relay-only",
                    "reason": format!(
                        "当前路由高延迟抖动 ({}ms)，Auto 自动切换至 Relay TURN ({}ms)",
                        out.current_observed_rtt_ms,
                        out.relay_probe_rtt_ms.map(|v| v.to_string()).unwrap_or_else(|| "null".to_string())
                    )
                })),
                None => to_json(&json!({ "switchTo": Value::Null, "reason": Value::Null })),
            }
        }
"abr_slow_start_bitrate" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                target_bitrate_bps: f64,
                #[serde(default)]
                user_locked_bitrate: bool,
                #[serde(default)]
                bypass_slow_start: bool,
            }
            let r: Req = parse(req)?;
            to_json(&resolve_slow_start_bitrate_bps(
                r.target_bitrate_bps,
                r.user_locked_bitrate,
                r.bypass_slow_start,
            ))
        }
"abr_baseline_rtt_update" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(default)]
                previous_baseline_ms: Option<f64>,
                #[serde(default)]
                sample_rtt_ms: Option<f64>,
            }
            let r: Req = parse(req)?;
            to_json(&update_baseline_rtt_ms(r.previous_baseline_ms, r.sample_rtt_ms))
        }
"abr_baseline_rtt_spike" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(default)]
                rtt_ms: Option<f64>,
                #[serde(default)]
                baseline_rtt_ms: Option<f64>,
            }
            let r: Req = parse(req)?;
            to_json(&is_baseline_relative_rtt_spike(r.rtt_ms, r.baseline_rtt_ms))
        }
"abr_baseline_rtt_healthy" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(default)]
                rtt_ms: Option<f64>,
                #[serde(default)]
                baseline_rtt_ms: Option<f64>,
            }
            let r: Req = parse(req)?;
            to_json(&is_baseline_relative_rtt_healthy(r.rtt_ms, r.baseline_rtt_ms))
        }
"abr_preferred_codec_order" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(default)]
                pref: Option<String>,
            }
            let r: Req = parse(req)?;
            to_json(&resolve_preferred_codec_order(r.pref.as_deref()))
        }
"abr_codec_negotiation" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: ClientCodecNegotiationInput,
                #[serde(default)]
                rules: Option<Vec<ClientCodecNegotiationRow>>,
            }
            let r: Req = parse(req)?;
            let out = eval_client_codec_negotiation(r.input, r.rules.as_deref())?;
            to_json(&out)
        }
"abr_loss_attribution" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: AbrLossAttributionInput,
                #[serde(default)]
                table: Option<Vec<AbrLossAttributionRow>>,
                #[serde(default)]
                thresholds: Option<AbrLossAttributionThresholds>,
            }
            let r: Req = parse(req)?;
            let out = eval_loss_attribution(r.input, r.table.as_deref(), r.thresholds)?;
            to_json(&out)
        }
"abr_classify_loss_attribution" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                current_bitrate_bps: f64,
                #[serde(default)]
                estimated_ceiling_bps: Option<f64>,
                ewma_loss_pct: f64,
                clamped_loss: f64,
                #[serde(default)]
                rtt_ms: Option<f64>,
                #[serde(default)]
                baseline_rtt_ms: Option<f64>,
                rtt_congested: bool,
                congested: bool,
                #[serde(default)]
                playback_stalled: bool,
            }
            let r: Req = parse(req)?;
            let (attribution, diagnosis): (AbrLossAttribution, String) =
                classify_loss_attribution_full(
                    r.current_bitrate_bps,
                    r.estimated_ceiling_bps,
                    r.ewma_loss_pct,
                    r.clamped_loss,
                    r.rtt_ms,
                    r.baseline_rtt_ms,
                    r.rtt_congested,
                    r.congested,
                    r.playback_stalled,
                )?;
            to_json(&json!({ "attribution": attribution, "diagnosis": diagnosis }))
        }
"abr_step_phase_action" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(flatten)]
                input: AbrStepPhaseActionInput,
                #[serde(default)]
                table: Option<Vec<AbrStepPhaseActionRow>>,
                #[serde(default)]
                thresholds: Option<AbrStepPhaseThresholds>,
            }
            let r: Req = parse(req)?;
            let out = eval_step_phase_action(r.input, r.table.as_deref(), r.thresholds)?;
            to_json(&out)
        }
"abr_step" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                prev: RemoteWindowAbrState,
                input: RemoteWindowAbrStepInput,
            }
            let r: Req = parse(req)?;
            let out = step_remote_window_abr(&r.prev, &r.input)?;
            to_json(&out)
        }
"abr_adaptive_ceiling" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                path_kind: AbrPathKind,
                high_res_4k: bool,
                game_mode: bool,
            }
            let r: Req = parse(req)?;
            let out = resolve_adaptive_abr_ceiling_policy(r.path_kind, r.high_res_4k, r.game_mode)?;
            to_json(&out)
        }
"abr_link_telemetry" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                prev: ClientLinkTelemetryState,
                input: ClientLinkTelemetryInput,
            }
            let r: Req = parse(req)?;
            let out = evaluate_client_link_telemetry(&r.prev, r.input)?;
            to_json(&out)
        }
"prober_initial_health" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                candidate: MachinePathCandidate,
            }
            let r: Req = parse(req)?;
            to_json(&create_initial_path_health(r.candidate))
        }
"prober_is_due" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                health: MachinePathHealth,
                now_ms: u64,
                #[serde(default)]
                force: bool,
            }
            let r: Req = parse(req)?;
            to_json(&is_path_due_for_probe(&r.health, r.now_ms, r.force))
        }
"prober_should_probe" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                entry: MachinePathHealth,
                #[serde(default)]
                active_path_id: Option<String>,
                #[serde(default)]
                force: bool,
                now_ms: u64,
                interval_ms: u64,
            }
            let r: Req = parse(req)?;
            to_json(&should_probe_entry(
                &r.entry,
                r.active_path_id.as_deref(),
                r.force,
                r.now_ms,
                r.interval_ms,
            ))
        }
"prober_record_result" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                prev: MachinePathHealth,
                outcome: MultiPathProbeOutcome,
                now_ms: u64,
            }
            let r: Req = parse(req)?;
            to_json(&record_multi_path_probe_result(
                &r.prev,
                &r.outcome,
                r.now_ms,
            ))
        }
"prober_record_telemetry" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                prev: MachinePathHealth,
                telemetry: ActivePathTelemetry,
                now_ms: u64,
            }
            let r: Req = parse(req)?;
            to_json(&record_active_path_telemetry(
                &r.prev,
                &r.telemetry,
                r.now_ms,
            ))
        }
"prober_rollback_penalty" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                prev: MachinePathHealth,
                now_ms: u64,
                reason: String,
            }
            let r: Req = parse(req)?;
            to_json(&apply_post_switch_rollback_penalty(
                &r.prev,
                r.now_ms,
                &r.reason,
            ))
        }
"prober_historical_success_rate" => {
            let health: MachinePathHealth = parse(req)?;
            to_json(&compute_historical_success_rate(&health))
        }
"prober_quality_score" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                health: MachinePathHealth,
                #[serde(default)]
                policy: MultiPathSwitchPolicy,
            }
            let r: Req = parse(req)?;
            to_json(&compute_path_quality_score(&r.health, r.policy))
        }
"prober_select_path" => {
            let r: ProberSelectRequest = parse(req)?;
            to_json(&select_best_healthy_path(
                &r.table,
                r.current_path_id.as_deref(),
                r.policy,
            ))
        }
"prober_create_guard" => {
            let r: PostSwitchGuardOptions = parse(req)?;
            to_json(&create_post_switch_guard(&r))
        }
"prober_evaluate_post_switch" => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                guard: PostSwitchGuardState,
                new_health: MachinePathHealth,
                #[serde(default)]
                policy: MultiPathSwitchPolicy,
            }
            let r: Req = parse(req)?;
            to_json(&evaluate_post_switch_health(
                &r.guard,
                &r.new_health,
                r.policy,
            ))
        }
other => Err(format!("unknown zterm-network wasm op: {other}")),
    }
}

#[no_mangle]
pub unsafe extern "C" fn eval_json(
    op_ptr: *const u8,
    op_len: usize,
    req_ptr: *const u8,
    req_len: usize,
) -> i32 {
    let op_bytes = if op_ptr.is_null() || op_len == 0 {
        &[]
    } else {
        slice::from_raw_parts(op_ptr, op_len)
    };
    let req_bytes = if req_ptr.is_null() || req_len == 0 {
        &[]
    } else {
        slice::from_raw_parts(req_ptr, req_len)
    };
    let Ok(op) = std::str::from_utf8(op_bytes) else {
        store_result(b"invalid utf-8 op".to_vec());
        return -1;
    };
    match dispatch(op, req_bytes) {
        Ok(bytes) => {
            store_result(bytes);
            0
        }
        Err(msg) => {
            store_result(msg.into_bytes());
            -1
        }
    }
}

#[allow(dead_code)]
fn main() {}
