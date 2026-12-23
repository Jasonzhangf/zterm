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

fn dispatch(op: &str, req: &[u8]) -> Result<Vec<u8>, String> {
    match op {
        "mac_mac_bridge_envelope_admit" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_bridge_envelope_admit_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_app_shell_ota_progress" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_app_shell_ota_progress_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_app_shell_ota_check_outcome" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_app_shell_ota_check_outcome_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_app_shell_restore_disposition" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_app_shell_restore_disposition_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_app_shell_draft_save_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_app_shell_draft_save_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_app_shell_tab_runtime_ensure" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_app_shell_tab_runtime_ensure_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_app_shell_shared_workspace_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_app_shell_shared_workspace_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_network_diagnostics_self_test_verdict" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_network_diagnostics_self_test_verdict_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_network_diagnostics_target_identity" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_network_diagnostics_target_identity_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_network_diagnostics_upload_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_network_diagnostics_upload_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_network_diagnostics_store_flush_and_cache" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_network_diagnostics_store_flush_and_cache_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_quickbar_shortcut_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_quickbar_shortcut_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_quickbar_button_action" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_quickbar_button_action_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_quickbar_drag_commit" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_quickbar_drag_commit_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_rail_source_label" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_rail_source_label_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_rail_action_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_rail_action_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_rail_status_tone" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_rail_status_tone_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_rail_video_option_update" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_rail_video_option_update_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_ice_candidate_policy" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_ice_candidate_policy_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_ice_path_label" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_ice_path_label_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_transport_recovery" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_transport_recovery_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_stream_start_mode" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_stream_start_mode_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_silent_recovery" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_silent_recovery_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_targets_catalog" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_targets_catalog_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_stop_settlement" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_stop_settlement_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_stage_viewport_geometry" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_stage_viewport_geometry_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_stage_intercepted_key" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_stage_intercepted_key_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_stage_menu_anchor" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_stage_menu_anchor_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_remote_window_stage_slot_crop" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_remote_window_stage_slot_crop_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_settings_menu_file_hub_view" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_settings_menu_file_hub_view_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_settings_menu_profile_sync_view" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_settings_menu_profile_sync_view_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_ui_hierarchy_pane_micro_header" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_ui_hierarchy_pane_micro_header_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_ui_hierarchy_dual_switcher_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_ui_hierarchy_dual_switcher_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_ui_hierarchy_four_corner_capsule" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_ui_hierarchy_four_corner_capsule_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_ui_hierarchy_input_corner_tab" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_ui_hierarchy_input_corner_tab_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_tab_close" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_tab_close_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_connection_open_route" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_connection_open_route_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_tiled_sync" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_tiled_sync_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_target_resolve" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_target_resolve_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_app_tab_lifecycle" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_app_tab_lifecycle_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_pane_mutation" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_pane_mutation_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_pane_split" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_pane_split_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workbench_tab_move" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workbench_tab_move_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workspace_store_tree_upgrade" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workspace_store_tree_upgrade_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workspace_store_tab_creation" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workspace_store_tab_creation_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workspace_store_tab_open" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workspace_store_tab_open_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_workspace_store_tab_close" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_workspace_store_tab_close_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_rule_exact_strict_null" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_rule_exact_strict_null_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_rule_numeric_range" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_rule_numeric_range_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_display_preset_parse" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_display_preset_parse_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_display_recommend_layout" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_display_recommend_layout_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_display_projection_plan" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_display_projection_plan_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_display_window_action" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_display_window_action_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_display_collapsed_pill_bounds" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_display_collapsed_pill_bounds_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_pane_drop_zone" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_pane_drop_zone_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_pane_drop_preview_style" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_pane_drop_preview_style_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_pane_layout_rects" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_pane_layout_rects_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_floating_orientation" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_floating_orientation_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_floating_format_label" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_floating_format_label_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_app_stream_mode_transition" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_app_stream_mode_transition_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_app_stream_mode_enabled_ops" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_app_stream_mode_enabled_ops_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_panel_screenshot_transition" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_panel_screenshot_transition_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "mac_mac_floating_aspect_resolve" => {
            let r: MacValueRequest = parse(req)?;
            let out: serde_json::Value = mac_mac_floating_aspect_resolve_chips().run(&DEFAULT_MAC_COLD_POLICY, r)?;
            to_json(&out)
        }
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
        "route_select_best_candidate" => {
            let r: CandidateSelectionRequest = parse(req)?;
            let out = client_candidate_selection_chips()
                .run(&DEFAULT_CLIENT_CANDIDATE_SELECTION_COLD, r)?;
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
        "route_media_stall_recovery" => {
            let r: MediaStallRecoveryInput = parse(req)?;
            let out = evaluate_client_media_stall_recovery(r)?;
            to_json(&out)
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
        "relay_validate_update" => {
            let r: RelayUpdateValidationRequest = parse(req)?;
            let out = relay_update_validation_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "relay_normalize_endpoints" => {
            let r: RelayNormalizeRequest = parse(req)?;
            let out = relay_endpoint_normalization_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "relay_normalize_sessions" => {
            let r: RelayNormalizeRequest = parse(req)?;
            let out = relay_session_normalization_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "relay_normalize_apps" => {
            let r: RelayNormalizeRequest = parse(req)?;
            let out = relay_app_normalization_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "relay_filter_directory" => {
            let r: RelayDirectoryFilterRequest = parse(req)?;
            let out = relay_directory_filter_chips().run(&DEFAULT_RELAY_DIRECTORY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "file_transfer_resume_accept_proof" => {
            let req: AcceptDownloadProofRequest = parse(req)?;
            let out = file_transfer_resume_accept_proof_chips()
                .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_transfer_resume_validate_complete" => {
            let req: ValidateDownloadCompleteRequest = parse(req)?;
            let out = file_transfer_resume_validate_complete_chips()
                .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_transfer_resume_download_chunk_gate" => {
            let req: DownloadChunkGateRequest = parse(req)?;
            let out = file_transfer_resume_download_chunk_gate_chips()
                .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_transfer_resume_select_resume_event" => {
            let req: SelectResumeEventRequest = parse(req)?;
            let out = file_transfer_resume_select_resume_event_chips()
                .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_transfer_resume_compute_percent" => {
            let req: ComputeTransferPercentRequest = parse(req)?;
            let out = file_transfer_resume_compute_percent_chips()
                .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_transfer_resume_resolve_parent_directory" => {
            let req: ResolveParentDirectoryRequest = parse(req)?;
            let out = file_transfer_resume_resolve_parent_directory_chips()
                .run(&DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_transfer_enabled_ops" => {
            let r: FileTransferEnabledOpsRequest = parse(req)?;
            let out = file_transfer_enabled_ops_chips()
                .run(&DEFAULT_FILE_TRANSFER_COLD_POLICY, r)?;
            to_json(&out)
        }
        "file_transfer_transition" => {
            let r: FileTransferTransitionRequest = parse(req)?;
            let out = file_transfer_transition_chips()
                .run(&DEFAULT_FILE_TRANSFER_COLD_POLICY, r)?;
            to_json(&out)
        }
        "endpoint_host_parse" => {
            let req: EndpointHostParseRequest = parse(req)?;
            let out = endpoint_host_parse_chips()
                .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?;
            to_json(&out)
        }
        "endpoint_host_private_lan" => {
            let req: EndpointHostPrivateLanRequest = parse(req)?;
            let out = endpoint_host_private_lan_chips()
                .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?;
            to_json(&out)
        }
        "endpoint_host_loopback" => {
            let req: EndpointHostLoopbackRequest = parse(req)?;
            let out = endpoint_host_loopback_chips()
                .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?;
            to_json(&out)
        }
        "endpoint_host_split_port" => {
            let req: EndpointHostSplitPortRequest = parse(req)?;
            let out = endpoint_host_split_port_chips()
                .run(&DEFAULT_ENDPOINT_HOST_COLD_POLICY, req)?;
            to_json(&out)
        }
        "recovery_prepare_preflight" => {
            let req: RecoveryPreparePreflightRequest = parse(req)?;
            let out = recovery_prepare_preflight_chips()
                .run(&DEFAULT_RECOVERY_COLD_POLICY, req)?;
            to_json(&out)
        }
        "recovery_filter_endpoints" => {
            let req: RecoveryFilterEndpointsRequest = parse(req)?;
            let out = recovery_filter_endpoints_chips()
                .run(&DEFAULT_RECOVERY_COLD_POLICY, req)?;
            to_json(&out)
        }
        "recovery_resolve_outcome" => {
            let req: RecoveryResolveOutcomeRequest = parse(req)?;
            let out = recovery_resolve_outcome_chips()
                .run(&DEFAULT_RECOVERY_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_resolve_path_order" => {
            let req: TraversalPathOrderRequest = parse(req)?;
            let out = traversal_config_resolve_path_order_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_normalize_transport_mode" => {
            let req: TraversalTransportModeRequest = parse(req)?;
            let out = traversal_config_normalize_transport_mode_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_infer_direct_path" => {
            let req: TraversalDirectPathRequest = parse(req)?;
            let out = traversal_config_infer_direct_path_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_is_likely_tailscale" => {
            let req: TraversalTailscaleHostRequest = parse(req)?;
            let out = traversal_config_is_likely_tailscale_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_endpoint_matches_daemon" => {
            let req: TraversalEndpointDaemonMatchRequest = parse(req)?;
            let out = traversal_config_endpoint_matches_daemon_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_allowed_auto_ws_candidate" => {
            let req: TraversalAutoWsCandidateRequest = parse(req)?;
            let out = traversal_config_allowed_auto_ws_candidate_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_turn_ice_servers" => {
            let req: TraversalTurnIceRequest = parse(req)?;
            let out = traversal_config_turn_ice_servers_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_config_direct_ice_servers" => {
            let req: TraversalDirectIceRequest = parse(req)?;
            let out = traversal_config_direct_ice_servers_chips()
                .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_health_build_key" => {
            let req: RouteHealthBuildKeyRequest = parse(req)?;
            let out = route_health_build_key_chips()
                .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_selector_select_route" => {
            let req: RouteSelectorRequest = parse(req)?;
            let out = route_selector_select_route_chips()
                .run(&DEFAULT_ROUTE_SELECTOR_COLD_POLICY, req)?;
            to_json(&out)
        }
        "bridge_settings_server_name_normalize" => {
            let req: BridgeServerNameNormalizeRequest = parse(req)?;
            let out = bridge_settings_server_name_normalize_chips()
                .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "bridge_settings_server_canonical_score" => {
            let req: BridgeServerCanonicalScoreRequest = parse(req)?;
            let out = bridge_settings_server_canonical_score_chips()
                .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "bridge_settings_drawer_filter_mode" => {
            let req: BridgeDrawerFilterModeRequest = parse(req)?;
            let out = bridge_settings_drawer_filter_mode_chips()
                .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "bridge_settings_default_server_resolve" => {
            let req: BridgeDefaultServerResolveRequest = parse(req)?;
            let out = bridge_settings_default_server_resolve_chips()
                .run(&DEFAULT_BRIDGE_SETTINGS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "connection_share_normalize_actions" => {
            let req: ConnectionShareNormalizeActionsRequest = parse(req)?;
            let out = connection_share_normalize_actions_chips()
                .run(&DEFAULT_CONNECTION_SHARE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "connection_share_normalize_host_fields" => {
            let req: ConnectionShareNormalizeHostRequest = parse(req)?;
            let out = connection_share_normalize_host_chips()
                .run(&DEFAULT_CONNECTION_SHARE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "bridge_endpoint_normalize_port" => {
            let req: BridgeEndpointNormalizePortRequest = parse(req)?;
            let out = bridge_endpoint_normalize_port_chips()
                .run(&DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY, req)?;
            to_json(&out)
        }
        "bridge_endpoint_resolve_plain" => {
            let req: BridgeEndpointResolvePlainRequest = parse(req)?;
            let out = bridge_endpoint_resolve_plain_chips()
                .run(&DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY, req)?;
            to_json(&out)
        }
        "socket_backends_webrtc_ready_state" => {
            let req: WebRtcReadyStateRequest = parse(req)?;
            let out = socket_backends_webrtc_ready_state_chips()
                .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "socket_backends_webrtc_route_detect" => {
            let req: WebRtcResolvedRouteRequest = parse(req)?;
            let out = socket_backends_webrtc_route_detect_chips()
                .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "socket_backends_webrtc_connection_state" => {
            let req: WebRtcConnectionStateRequest = parse(req)?;
            let out = socket_backends_webrtc_connection_state_chips()
                .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "socket_backends_webrtc_signal_frame" => {
            let req: WebRtcSignalFrameRequest = parse(req)?;
            let out = socket_backends_webrtc_signal_frame_chips()
                .run(&DEFAULT_SOCKET_BACKENDS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_candidate_batch_plan" => {
            let req: CandidateBatchPlanRequest = parse(req)?;
            let out = traversal_candidate_batch_plan_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_standard_open_route" => {
            let req: StandardOpenRequest = parse(req)?;
            let out = traversal_standard_open_route_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_standard_close_route" => {
            let req: StandardCloseRequest = parse(req)?;
            let out = traversal_standard_close_route_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_initial_failure_fallback" => {
            let req: InitialFailureFallbackRequest = parse(req)?;
            let out = traversal_initial_failure_fallback_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_initial_control_gate" => {
            let req: InitialControlGateRequest = parse(req)?;
            let out = traversal_initial_control_gate_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_standard_message_route" => {
            let req: StandardMessageRouteRequest = parse(req)?;
            let out = traversal_standard_message_route_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_standby_control_gate" => {
            let req: StandbyControlGateRequest = parse(req)?;
            let out = traversal_standby_control_gate_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_race_fallback_gate" => {
            let req: RaceFallbackGateRequest = parse(req)?;
            let out = traversal_race_fallback_gate_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "traversal_initial_event_route" => {
            let req: InitialEventRouteRequest = parse(req)?;
            let out = traversal_initial_event_route_chips()
                .run(&DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_layer_status_rollup" => {
            let req: LayerRollupRequest = parse(req)?;
            let out = network_diagnostics_layer_status_rollup_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_dns_target_classify" => {
            let req: DnsTargetRequest = parse(req)?;
            let out = network_diagnostics_dns_target_classify_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_topology_summary" => {
            let req: TopologySummaryRequest = parse(req)?;
            let out = network_diagnostics_topology_summary_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_report_upload_route" => {
            let req: ReportUploadRequest = parse(req)?;
            let out = network_diagnostics_report_upload_route_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_packet_size_matrix_verdict" => {
            let req: PacketSizeMatrixVerdictRequest = parse(req)?;
            let out = network_diagnostics_packet_size_matrix_verdict_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_nat_hole_punch_diagnosis" => {
            let req: NatHolePunchDiagnosisRequest = parse(req)?;
            let out = network_diagnostics_nat_hole_punch_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "diagnostics_measured_route_rank" => {
            let req: MeasuredRouteRankRequest = parse(req)?;
            let out = network_diagnostics_measured_route_rank_chips()
                .run(&DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY, req)?;
            to_json(&out)
        }
        "receiver_stats_fold" => {
            let req: ReceiverStatsFoldRequest = parse(req)?;
            let out = receiver_stats_fold(req);
            to_json(&out)
        }
        "receiver_stats_recovery_plan" => {
            let req: ReceiverStatsRecoveryRequest = parse(req)?;
            let out = receiver_stats_recovery_chips()
                .run(&DEFAULT_RECEIVER_ENGINE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "receiver_peer_health_resolve" => {
            let req: ReceiverPeerHealthResolveRequest = parse(req)?;
            let out = receiver_peer_health_resolve(req)?;
            to_json(&out)
        }
        "receiver_peer_lifecycle_plan" => {
            let req: ReceiverPeerLifecycleRequest = parse(req)?;
            let out = receiver_peer_lifecycle_chips()
                .run(&DEFAULT_RECEIVER_ENGINE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "reconnect_gate_plan" => {
            let req: ReconnectGateRequest = parse(req)?;
            let out = recovery_reconnect_gate_chips()
                .run(&DEFAULT_RECOVERY_GATE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "keyframe_recovery_plan" => {
            let req: KeyframeRecoveryRequest = parse(req)?;
            let out = recovery_keyframe_chips()
                .run(&DEFAULT_RECOVERY_GATE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_health_is_expired" => {
            let req: RouteHealthExpiredRequest = parse(req)?;
            let out = route_health_is_expired_chips()
                .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_health_matches_scope" => {
            let req: RouteHealthMatchesScopeRequest = parse(req)?;
            let out = route_health_matches_scope_chips()
                .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_health_smooth_rtt" => {
            let req: RouteHealthSmoothRttRequest = parse(req)?;
            let out = route_health_smooth_rtt_chips()
                .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_health_failure_status" => {
            let req: RouteHealthFailureStatusRequest = parse(req)?;
            let out = route_health_failure_status_chips()
                .run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_auth_normalize_close_code" => {
            let req: RouteAuthNormalizeCloseCodeRequest = parse(req)?;
            let out = route_auth_normalize_close_code_chips()
                .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_auth_is_auth_failure" => {
            let req: RouteAuthIsAuthFailureRequest = parse(req)?;
            let out = route_auth_is_auth_failure_chips()
                .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_auth_extract_host" => {
            let req: RouteAuthExtractHostRequest = parse(req)?;
            let out = route_auth_extract_host_chips()
                .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_auth_classify_host" => {
            let req: RouteAuthClassifyHostRequest = parse(req)?;
            let out = route_auth_classify_host_chips()
                .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "route_auth_classify_direct_route" => {
            let req: RouteAuthClassifyDirectRouteRequest = parse(req)?;
            let out = route_auth_classify_direct_route_chips()
                .run(&DEFAULT_ROUTE_AUTH_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_browser_normalize_path" => {
            let req: FileBrowserNormalizePathRequest = parse(req)?;
            let out = file_browser_normalize_path_chips()
                .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_browser_join_path" => {
            let req: FileBrowserJoinPathRequest = parse(req)?;
            let out = file_browser_join_path_chips()
                .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_browser_parent_path" => {
            let req: FileBrowserParentPathRequest = parse(req)?;
            let out = file_browser_parent_path_chips()
                .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_browser_extension" => {
            let req: FileBrowserExtensionRequest = parse(req)?;
            let out = file_browser_extension_chips()
                .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?;
            to_json(&out)
        }
        "file_browser_preview_decision" => {
            let req: FileBrowserPreviewRequest = parse(req)?;
            let out = file_browser_preview_chips()
                .run(&DEFAULT_FILE_BROWSER_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_ota_button" => {
            let req: UiProjectionOtaButtonRequest = parse(req)?;
            let out = ui_projection_ota_button_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_network_route" => {
            let req: UiProjectionNetworkRouteRequest = parse(req)?;
            let out = ui_projection_network_route_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_stream_lifecycle" => {
            let req: UiProjectionStreamLifecycleRequest = parse(req)?;
            let out = ui_projection_stream_lifecycle_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_viewport_zoom" => {
            let req: UiProjectionViewportZoomRequest = parse(req)?;
            let out = ui_projection_viewport_zoom_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_file_transfer" => {
            let req: UiProjectionFileTransferRequest = parse(req)?;
            let out = ui_projection_file_transfer_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_transport_session_status" => {
            let req: UiProjectionTransportSessionStatusRequest = parse(req)?;
            let out = ui_projection_transport_session_status_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "ui_projection_session_runtime_capability" => {
            let req: UiProjectionSessionRuntimeCapabilityRequest = parse(req)?;
            let out = ui_projection_session_runtime_capability_chips()
                .run(&DEFAULT_UI_PROJECTION_COLD_POLICY, req)?;
            to_json(&out)
        }
        "client_transport_mux_enabled_ops" => {
            let req: ClientTransportMuxEnabledOpsRequest = parse(req)?;
            let out = client_transport_mux_enabled_ops_chips()
                .run(&DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY, req)?;
            to_json(&out)
        }
        "client_transport_mux_transition" => {
            let req: ClientTransportMuxTransitionRequest = parse(req)?;
            let out = client_transport_mux_transition_chips()
                .run(&DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY, req)?;
            to_json(&out)
        }
        "video_render_pipeline_enabled_ops" => {
            let req: VideoRenderPipelineEnabledOpsRequest = parse(req)?;
            let out = video_render_pipeline_enabled_ops_chips()
                .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "video_render_pipeline_transition" => {
            let req: VideoRenderPipelineTransitionRequest = parse(req)?;
            let out = video_render_pipeline_transition_chips()
                .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "video_render_pipeline_derive_state" => {
            let req: VideoRenderPipelineDeriveStateRequest = parse(req)?;
            let out = video_render_pipeline_derive_state_chips()
                .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "network_transport_plane_enabled_ops" => {
            let req: NetworkTransportPlaneEnabledOpsRequest = parse(req)?;
            let out = network_transport_plane_enabled_ops_chips()
                .run(&DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "network_transport_plane_transition" => {
            let req: NetworkTransportPlaneTransitionRequest = parse(req)?;
            let out = network_transport_plane_transition_chips()
                .run(&DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "terminal_follow_scroll_enabled_ops" => {
            let req: TerminalFollowScrollEnabledOpsRequest = parse(req)?;
            let out = terminal_follow_scroll_enabled_ops_chips()
                .run(&DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY, req)?;
            to_json(&out)
        }
        "terminal_follow_scroll_transition" => {
            let req: TerminalFollowScrollTransitionRequest = parse(req)?;
            let out = terminal_follow_scroll_transition_chips()
                .run(&DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY, req)?;
            to_json(&out)
        }
        "workspace_ui_shell_enabled_ops" => {
            let req: WorkspaceUiShellEnabledOpsRequest = parse(req)?;
            let out = workspace_ui_shell_enabled_ops_chips()
                .run(&DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY, req)?;
            to_json(&out)
        }
        "workspace_ui_shell_transition" => {
            let req: WorkspaceUiShellTransitionRequest = parse(req)?;
            let out = workspace_ui_shell_transition_chips()
                .run(&DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY, req)?;
            to_json(&out)
        }
        "app_page_nav_enabled_ops" => {
            let req: AppPageNavEnabledOpsRequest = parse(req)?;
            let out = app_page_nav_enabled_ops_chips()
                .run(&DEFAULT_APP_PAGE_NAV_COLD_POLICY, req)?;
            to_json(&out)
        }
        "app_page_nav_transition" => {
            let req: AppPageNavTransitionRequest = parse(req)?;
            let out = app_page_nav_transition_chips()
                .run(&DEFAULT_APP_PAGE_NAV_COLD_POLICY, req)?;
            to_json(&out)
        }
        "viewport_zoom_pan_enabled_ops" => {
            let req: ViewportZoomPanEnabledOpsRequest = parse(req)?;
            let out = viewport_zoom_pan_enabled_ops_chips()
                .run(&DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY, req)?;
            to_json(&out)
        }
        "viewport_zoom_pan_transition" => {
            let req: ViewportZoomPanTransitionRequest = parse(req)?;
            let out = viewport_zoom_pan_transition_chips()
                .run(&DEFAULT_VIEWPORT_ZOOM_PAN_COLD_POLICY, req)?;
            to_json(&out)
        }
        "app_update_delivery_decide" => {
            let req: AppUpdateDeliveryRequest = parse(req)?;
            let out = app_update_delivery_chips()
                .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "app_update_download_completion_decide" => {
            let req: AppUpdateDownloadCompletionRequest = parse(req)?;
            let out = app_update_download_completion_chips()
                .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "app_update_ota_enabled_ops" => {
            let req: AppUpdateOtaEnabledOpsRequest = parse(req)?;
            let out = app_update_ota_enabled_ops_chips()
                .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "app_update_ota_transition" => {
            let req: AppUpdateOtaTransitionRequest = parse(req)?;
            let out = app_update_ota_transition_chips()
                .run(&DEFAULT_APP_UPDATE_COLD_POLICY, req)?;
            to_json(&out)
        }
        "stream_recovery_decide" => {
            let facts: StreamIntentRecoveryFacts = parse(req)?;
            let out = stream_recovery_chips()
                .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, facts)?;
            to_json(&out)
        }
        "window_stream_capability" => {
            let r: HostStreamCapabilityInput = parse(req)?;
            let out = host_stream_capability_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_stream_catalog" => {
            let r: StreamCatalogInput = parse(req)?;
            let out = host_stream_catalog_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_group_prompt_order" => {
            let r: GroupPromptOrderRequest = parse(req)?;
            let out = group_prompt_order_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_group_members_changed" => {
            let r: GroupMembersChangedRequest = parse(req)?;
            let out = group_members_changed_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_stream_enabled_ops" => {
            let r: StreamEnabledOpsRequest = parse(req)?;
            let out = stream_enabled_ops_chips().run(&DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_stream_transition" => {
            let r: StreamTransitionRequest = parse(req)?;
            let out = stream_transition_chips().run(&DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_stream_legacy_phase" => {
            let r: LegacyPhaseRequest = parse(req)?;
            let out = stream_legacy_phase_chips().run(&DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_argv_normalize" => {
            let r: CliArgvNormalizeRequest = parse(req)?;
            let out: NormalizedCliArgs = cli_argv_normalize_chips().run(&DEFAULT_CLI_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_auth_bootstrap" => {
            let r: CliAuthBootstrapRequest = parse(req)?;
            let out = cli_auth_bootstrap_chips().run(&DEFAULT_CLI_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_exec_session_select" => {
            let r: CliExecSessionSelectRequest = parse(req)?;
            let out = cli_exec_session_select_chips().run(&DEFAULT_CLI_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_hub_command_dispatch" => {
            let r: CliHubCommandDispatchRequest = parse(req)?;
            let out = cli_hub_command_dispatch_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_hub_ttl_parse" => {
            let r: CliHubTtlParseRequest = parse(req)?;
            let out = cli_hub_ttl_parse_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_hub_backend_admission" => {
            let r: CliHubBackendAdmissionRequest = parse(req)?;
            let out = cli_hub_backend_admission_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_hub_option_classify" => {
            let r: CliHubOptionClassifyRequest = parse(req)?;
            let out = cli_hub_option_classify_chips().run(&DEFAULT_CLI_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slots_server_match" => {
            let r: CliSlotServerMatchRequest = parse(req)?;
            let out: CliSlotServerMatchOutput = cli_slots_server_match_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slots_session_match" => {
            let r: CliSlotSessionMatchRequest = parse(req)?;
            let out: CliSlotSessionMatchOutput = cli_slots_session_match_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slots_preview_verify" => {
            let r: CliSlotPreviewVerifyRequest = parse(req)?;
            let out: CliSlotPreviewVerifyOutput = cli_slots_preview_verify_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slots_mutation_outcome" => {
            let r: CliSlotMutationOutcomeRequest = parse(req)?;
            let out: CliSlotMutationOutcomeOutput = cli_slots_mutation_outcome_chips().run(&DEFAULT_CLI_SLOTS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slot_cli_binding_preflight" => {
            let r: CliSlotBindingPreflightRequest = parse(req)?;
            let out: CliSlotBindingPreflightOutput = cli_slot_cli_binding_preflight_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slot_cli_list_projection" => {
            let r: CliSlotListProjectionRequest = parse(req)?;
            let out: CliSlotListProjectionOutput = cli_slot_cli_list_projection_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slot_cli_sync_scope" => {
            let r: CliSlotSyncScopeRequest = parse(req)?;
            let out: CliSlotSyncScopeOutput = cli_slot_cli_sync_scope_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_slot_cli_set_and_preview" => {
            let r: CliSlotSetAndPreviewRequest = parse(req)?;
            let out: String = cli_slot_cli_set_and_preview_chips().run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_account_client_slot_server_error" => {
            let r: CliAccountSlotServerErrorRequest = parse(req)?;
            let out: CliAccountSlotServerErrorOutput = cli_account_client_slot_server_error_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_account_client_slot_http_action" => {
            let r: CliAccountSlotHttpActionRequest = parse(req)?;
            let out: String = cli_account_client_slot_http_action_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_account_client_http_response_gate" => {
            let r: CliAccountHttpResponseGateRequest = parse(req)?;
            let out: String = cli_account_client_http_response_gate_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_account_client_relay_url_validate" => {
            let r: CliAccountRelayUrlValidateRequest = parse(req)?;
            let out: CliAccountRelayUrlValidateOutput = cli_account_client_relay_url_validate_chips().run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_app_messaging_cli_error_code" => {
            let r: CliAppCliErrorCodeRequest = parse(req)?;
            let out: String = cli_app_messaging_cli_error_code_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_app_messaging_frame_exit_code" => {
            let r: CliAppFrameExitCodeRequest = parse(req)?;
            let out: i64 = cli_app_messaging_frame_exit_code_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_app_messaging_file_start_continuation" => {
            let r: CliAppFileStartContinuationRequest = parse(req)?;
            let out: CliAppFileStartContinuationOutput = cli_app_messaging_file_start_continuation_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_app_messaging_file_chunk_step" => {
            let r: CliAppFileChunkStepRequest = parse(req)?;
            let out: CliAppFileChunkStepOutput = cli_app_messaging_file_chunk_step_chips().run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_daemon_management_public_manifest" => {
            let r: CliDaemonPublicManifestRequest = parse(req)?;
            let out: CliDaemonPublicManifestOutput = cli_daemon_management_public_manifest_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_daemon_management_payload_compat" => {
            let r: CliDaemonPayloadCompatRequest = parse(req)?;
            let out: CliDaemonPayloadCompatOutput = cli_daemon_management_payload_compat_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_daemon_management_native_probe" => {
            let r: CliDaemonNativeProbeRequest = parse(req)?;
            let out: CliDaemonNativeProbeOutput = cli_daemon_management_native_probe_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_daemon_management_readonly_preflight" => {
            let r: CliDaemonReadOnlyPreflightRequest = parse(req)?;
            let out: CliDaemonReadOnlyPreflightOutput = cli_daemon_management_readonly_preflight_chips().run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_remote_window_stream_start_preflight" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_remote_window_stream_start_preflight_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_target_network_probe_failure_route" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_target_network_probe_failure_route_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_http_transfer_eligibility" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_http_transfer_eligibility_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_paste_transport_recovery" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_paste_transport_recovery_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_remote_window_payload_envelope" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_remote_window_payload_envelope_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_http_transfer_response" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_http_transfer_response_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_target_network_probe_admission" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_target_network_probe_admission_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_buffer_frame_repair_preflight" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_buffer_frame_repair_preflight_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_remote_window_media_ice_route" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_remote_window_media_ice_route_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_live_buffer_admission" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_live_buffer_admission_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_remote_window_transport_poll" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_remote_window_transport_poll_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_target_paste_receipt" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_target_paste_receipt_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_frame_rejection_disposition" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_frame_rejection_disposition_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_target_socket_failure_route" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_target_socket_failure_route_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_target_network_signal_sweep" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_target_network_signal_sweep_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_buffer_post_apply_followup" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_buffer_post_apply_followup_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_schedule_reconnect" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_schedule_reconnect_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_mux_channel_control_status" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_mux_channel_control_status_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_target_mux_channel_failure" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_target_mux_channel_failure_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_mux_channel_opened" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_mux_channel_opened_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_mux_ready_dispatch" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_mux_ready_dispatch_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_close_disposition" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_close_disposition_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_post_apply_visible_range" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_post_apply_visible_range_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_image_paste_lane" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_image_paste_lane_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_buffer_pull_suppression" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_buffer_pull_suppression_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_mux_open_intent" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_mux_open_intent_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_buffer_sync_epoch_gate" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_buffer_sync_epoch_gate_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_buffer_head_pull_plan" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_buffer_head_pull_plan_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_session_connect_reuse" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_session_connect_reuse_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_full_tail_authority" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_full_tail_authority_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_session_mux_channel_close" => {
            let r: SessionValueRequest = parse(req)?;
            let out: serde_json::Value = android_session_mux_channel_close_chips().run(&DEFAULT_ANDROID_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_http_auth_gate" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_http_auth_gate_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_host_registration" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_host_registration_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_client_peer_admit" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_client_peer_admit_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_host_envelope_route" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_host_envelope_route_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_update_static_serve" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_update_static_serve_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_device_stream_frame" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_device_stream_frame_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_client_signal_forward" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_client_signal_forward_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_challenge_consume" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_challenge_consume_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_offline_device_cleanup" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_offline_device_cleanup_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_machine_enroll" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_machine_enroll_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_machine_access" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_machine_access_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_account_auth" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_account_auth_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_token_lifecycle" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_token_lifecycle_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_token_retention" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_token_retention_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_relay_store_daemon_directory" => {
            let r: RelayValueRequest = parse(req)?;
            let out: serde_json::Value = android_relay_store_daemon_directory_chips().run(&DEFAULT_ANDROID_TRAVERSAL_RELAY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_terminal_session_local_command" => {
            let r: CliSessionLocalCommandRouteRequest = parse(req)?;
            let out: CliSessionLocalCommandRouteOutput = cli_terminal_session_local_command_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_terminal_session_connection_event" => {
            let r: CliSessionConnectionEventRequest = parse(req)?;
            let out: String = cli_terminal_session_connection_event_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_terminal_session_exit_synthesis" => {
            let r: CliSessionTerminalExitRequest = parse(req)?;
            let out: CliSessionTerminalExitOutput = cli_terminal_session_exit_synthesis_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_terminal_session_stage_failure" => {
            let r: CliSessionStageFailureRequest = parse(req)?;
            let out: CliSessionStageFailureOutput = cli_terminal_session_stage_failure_chips().run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_mirror_effective_bounds" => {
            let r: CliMirrorEffectiveBoundsRequest = parse(req)?;
            let out: String = cli_mirror_effective_bounds_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_mirror_visible_request" => {
            let r: CliMirrorVisibleRequestRequest = parse(req)?;
            let out: String = cli_mirror_visible_request_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_mirror_head_epoch" => {
            let r: CliMirrorHeadEpochRequest = parse(req)?;
            let out: CliMirrorHeadEpochOutput = cli_mirror_head_epoch_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_mirror_frame_rejection" => {
            let r: CliMirrorFrameRejectionRequest = parse(req)?;
            let out: CliMirrorFrameRejectionOutput = cli_mirror_frame_rejection_chips().run(&DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_connection_target_response_settle" => {
            let r: CliTargetResponseRequest = parse(req)?;
            let out: String = cli_connection_target_response_settle_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_connection_mux_ready_admission" => {
            let r: CliMuxReadyAdmissionRequest = parse(req)?;
            let out: String = cli_connection_mux_ready_admission_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_connection_channel_opened_admission" => {
            let r: CliChannelOpenedAdmissionRequest = parse(req)?;
            let out: String = cli_connection_channel_opened_admission_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_connection_mux_error_disposition" => {
            let r: CliMuxErrorDispositionRequest = parse(req)?;
            let out: String = cli_connection_mux_error_disposition_chips().run(&DEFAULT_CLI_CONNECTION_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_sync_publish_entry_diff" => {
            let r: CliSyncPublishEntryDiffRequest = parse(req)?;
            let out: String = cli_sync_publish_entry_diff_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_sync_pull_entry_disposition" => {
            let r: CliSyncPullEntryDispositionRequest = parse(req)?;
            let out: String = cli_sync_pull_entry_disposition_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_sync_pull_prune" => {
            let r: CliSyncPullPruneRequest = parse(req)?;
            let out: String = cli_sync_pull_prune_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "cli_sync_os_scheduler_backend" => {
            let r: CliSyncOsSchedulerBackendRequest = parse(req)?;
            let out: CliSyncOsSchedulerBackendOutput = cli_sync_os_scheduler_backend_chips().run(&DEFAULT_CLI_SYNC_COLD_POLICY, r)?;
            to_json(&out)
        }
        "hub_best_route" => {
            let r: BestRouteRequest = parse(req)?;
            let out = hub_best_route_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "hub_storage_selection" => {
            let r: StorageSelectionRequest = parse(req)?;
            let out = hub_storage_selection_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "hub_clipboard_filter" => {
            let r: ClipboardFilterRequest = parse(req)?;
            let out = hub_clipboard_filter_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "hub_clipboard_idempotent_sync" => {
            let r: ClipboardIdempotentSyncRequest = parse(req)?;
            let out = hub_clipboard_idempotent_sync_chips().run(&DEFAULT_HUB_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_atlas_grid" => {
            let r: AtlasGridRequest = parse(req)?;
            let out = workspace_atlas_grid_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_host_resolve" => {
            let r: HostResolveRequest = parse(req)?;
            let out = workspace_host_resolve_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_desktop_arrangement" => {
            let r: DesktopArrangementRequest = parse(req)?;
            let out = workspace_desktop_arrangement_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_phone_window_pool" => {
            let r: PhonePoolRequest = parse(req)?;
            let out = workspace_phone_pool_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_sync_status" => {
            let r: SyncStatusRequest = parse(req)?;
            let out = workspace_sync_status_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_upload_action" => {
            let r: UploadActionRequest = parse(req)?;
            let out = workspace_upload_action_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_download_action" => {
            let r: DownloadActionRequest = parse(req)?;
            let out = workspace_download_action_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "workspace_adaptive_stage" => {
            let r: AdaptiveStageRequest = parse(req)?;
            let out = workspace_adaptive_stage_chips().run(&DEFAULT_SYNCED_LAYOUT_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_semantics_target" => {
            let r: TargetSemanticsRequest = parse(req)?;
            let out = target_semantics_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_semantics_groups" => {
            let r: SemanticsGroupsRequest = parse(req)?;
            let out = semantics_groups_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_semantics_default_target" => {
            let r: DefaultTargetRequest = parse(req)?;
            let out = default_target_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_display_source_size" => {
            let r: DisplaySourceSizeRequest = parse(req)?;
            let out = display_source_size_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_media_content_rect" => {
            let r: MediaContentRectRequest = parse(req)?;
            let out = media_content_rect_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_aspect_rect" => {
            let r: AspectRectRequest = parse(req)?;
            let out = aspect_rect_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_zoomed_content_rect" => {
            let r: ZoomedContentRectRequest = parse(req)?;
            let out = zoomed_content_rect_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_canvas_pixel_size" => {
            let r: CanvasPixelSizeRequest = parse(req)?;
            let out = canvas_pixel_size_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_normalized_point" => {
            let r: NormalizedPointRequest = parse(req)?;
            let out = normalized_point_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_tiled_viewer_crop" => {
            let r: TiledViewerCropRequest = parse(req)?;
            let out = tiled_viewer_crop_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_preview_slots" => {
            let r: PreviewSlotsRequest = parse(req)?;
            let out = preview_slots_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_stream_bitrate" => {
            let r: StreamBitrateRequest = parse(req)?;
            let out = stream_bitrate_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_playout_delay" => {
            let r: PlayoutDelayRequest = parse(req)?;
            let out = playout_delay_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_dynamic_playout_delay" => {
            let r: DynamicPlayoutDelayRequest = parse(req)?;
            let out = dynamic_playout_delay_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_ice_direct_tier" => {
            let r: IceDirectTierRequest = parse(req)?;
            let out = ice_direct_tier_chips().run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_app_name" => {
            let r: AppNameRequest = parse(req)?;
            let out = app_name_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_app_identity_matches" => {
            let r: AppIdentityMatchesRequest = parse(req)?;
            let out = app_identity_matches_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_app_target_resolve" => {
            let r: ResolveCanonicalAppTargetRequest = parse(req)?;
            let out = resolve_canonical_app_target_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_target_match" => {
            let r: TargetMatchRequest = parse(req)?;
            let out = target_match_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_selection_decision" => {
            let r: SelectionDecisionRequest = parse(req)?;
            let out = selection_decision_chips().run(&DEFAULT_LAST_STREAM_TARGET_COLD_POLICY, r)?;
            to_json(&out)
        }
        "window_group_member_sync" => {
            let r: GroupMemberSyncRequest = parse(req)?;
            let out = group_member_sync_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_decide_exact" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_decide_exact_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_decide_ordered" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_decide_ordered_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_decide_fact" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_decide_fact_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_decide_range" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_decide_range_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_stream_member" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_stream_member_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_focus" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_focus_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_state_fact" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_state_fact_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_workspace_state_fact_unique" => {
            let r: WorkspaceTableRequest = parse(req)?;
            let out: serde_json::Value = android_workspace_state_fact_unique_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, r)?;
            to_json(&out)
        }

        "android_remote_window_recovery_decide" => {
            let s: serde_json::Value = parse(req)?;
            let out: serde_json::Value = android_remote_window_recovery_decide_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?;
            to_json(&out)
        }
        "android_connection_service_transition" => {
            let s: serde_json::Value = parse(req)?;
            let out: serde_json::Value = android_connection_service_transition_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?;
            to_json(&out)
        }
        "android_remote_window_dual_stream_transition" => {
            let s: serde_json::Value = parse(req)?;
            let out: serde_json::Value = android_remote_window_dual_stream_transition_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?;
            to_json(&out)
        }
        "android_remote_window_receiver_plan_reconcile" => {
            let s: serde_json::Value = parse(req)?;
            let out: serde_json::Value = android_remote_window_receiver_plan_reconcile_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?;
            to_json(&out)
        }
        "android_remote_window_screenshot_preview_transition" => {
            let s: serde_json::Value = parse(req)?;
            let out: serde_json::Value = android_remote_window_screenshot_preview_transition_chips().run(&DEFAULT_ANDROID_WORKSPACE_COLD_POLICY, s)?;
            to_json(&out)
        }
        "android_terminal_terminal_keyboard_shell_height" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_keyboard_shell_height_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_keyboard_toggle" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_keyboard_toggle_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_keyboard_ime_emit" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_keyboard_ime_emit_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_keyboard_ime_key_route" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_keyboard_ime_key_route_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_quickbar_shell_surface" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_quickbar_shell_surface_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_quickbar_draft_sync" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_quickbar_draft_sync_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_quickbar_split_tool" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_quickbar_split_tool_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_quickbar_file_attach" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_quickbar_file_attach_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_quickbar_row_layout" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_quickbar_row_layout_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_page_pane_attach" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_page_pane_attach_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_page_tab_swipe" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_page_tab_swipe_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_page_workspace_pane_close" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_page_workspace_pane_close_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_page_workspace_restore" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_page_workspace_restore_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_video_primary_mode" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_video_primary_mode_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_target_select" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_target_select_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_fresh_target_match" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_fresh_target_match_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_stream_setup_admit" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_stream_setup_admit_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_stream_starter_admission_intent" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_stream_starter_admission_intent_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_stream_starter_video_profile_mode" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_stream_starter_video_profile_mode_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_stream_starter_launch_dispatch" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_stream_starter_launch_dispatch_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_stream_starter_settlement_policy" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_stream_starter_settlement_policy_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_view_mirror_fixed_bounds" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_view_mirror_fixed_bounds_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_view_follow_scroll_guard" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_view_follow_scroll_guard_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_view_surface_layer_style" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_view_surface_layer_style_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_terminal_view_follow_scroll_target" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_terminal_view_follow_scroll_target_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_projection_close_dialog" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_projection_close_dialog_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_projection_aspect_resize" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_projection_aspect_resize_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_overlay_projection_controller_disposition" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_overlay_projection_controller_disposition_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_message_input_enqueue" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_message_input_enqueue_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_message_input_ack" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_message_input_ack_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_message_atlas_verify" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_message_atlas_verify_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_message_quality_settle" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_message_quality_settle_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_video_quality_zoom_capture" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_video_quality_zoom_capture_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_video_quality_pressure_classify" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_video_quality_pressure_classify_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_video_quality_adaptive_step" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_video_quality_adaptive_step_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_video_quality_initial_network" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_video_quality_initial_network_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_source_rect" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_source_rect_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_pinch_disposition" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_pinch_disposition_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_classic_double_tap" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_classic_double_tap_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_wheel_route" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_wheel_route_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_workspace_pinch_stage" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_workspace_pinch_stage_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_pinch_fullscreen" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_pinch_fullscreen_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_surface_long_press" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_surface_long_press_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_docks_composer_ime" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_docks_composer_ime_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_docks_draft_ack" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_docks_draft_ack_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_docks_occlusion" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_docks_occlusion_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "android_terminal_remote_window_docks_pc_key_dispatch" => {
            let r: TerminalValueRequest = parse(req)?;
            let out: serde_json::Value = android_terminal_remote_window_docks_pc_key_dispatch_chips().run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.workspace.target_admit" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_workspace_target_admit_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.remote_access_client" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_remote_access_client_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.profile.normalize" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_profile_normalize_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.profile.validate" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_profile_validate_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.workspace.open_plan" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_workspace_open_plan_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.workspace.close_plan" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_workspace_close_plan_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "windows.workspace.move_plan" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_windows_workspace_move_plan_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios.native_host.admit_bridges" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_ios_native_host_admit_bridges_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_app_stream_routing" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_app_stream_routing_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_display_app_mover" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_display_app_mover_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_focus_canvas_backend" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_focus_canvas_backend_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_atlas_focus_uv_crop" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_atlas_focus_uv_crop_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_game_mode_profile" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_game_mode_profile_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_game_mode_capture_policy" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_game_mode_capture_policy_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_game_mode_capture_bounds" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_game_mode_capture_bounds_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_gamepad_projection" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_gamepad_projection_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_remote_audio_command" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_remote_audio_command_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_source_picker_visible_kinds" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_source_picker_visible_kinds_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_source_picker_shared_group" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_source_picker_shared_group_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_source_picker_launcher" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_source_picker_launcher_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_stage_side_gutter" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_stage_side_gutter_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_atlas_normalize_strategy" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_atlas_normalize_strategy_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_atlas_strategy_spec" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_atlas_strategy_spec_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_atlas_view_switch" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_atlas_view_switch_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_atlas_decompose_strategy" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_atlas_decompose_strategy_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_atlas_from_axes" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_atlas_from_axes_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_stream_visibility" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_stream_visibility_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_thumbnail_projection" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_thumbnail_projection_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_virtual_control_tap_action" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_virtual_control_tap_action_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_virtual_control_drag_mode" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_virtual_control_drag_mode_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_remote_window_virtual_display_validation" => {
            let r: SharedRemoteWindowValueRequest = parse(req)?;
            let out: serde_json::Value = shared_remote_window_virtual_display_validation_chips().run(&DEFAULT_SHARED_REMOTE_WINDOW_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios_host_bind_adapter" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = host_ios_bridge_binding_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios.host.lifecycle_signal" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = ios_host_lifecycle_signal_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios.device.app_state" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = ios_device_app_state_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios.ime.project_context" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = ios_ime_project_context_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios.permissions.validate" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = ios_permissions_validate_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "ios.host.control_payload" => {
            let r: HostValueRequest = parse(req)?;
            let out: serde_json::Value = ios_host_control_payload_chips().run(&DEFAULT_HOST_COLD_POLICY, r)?;
            to_json(&out)
        }
        "shared_business_terminal_cache_trim" => {
            let v: serde_json::Value = parse(req)?;
            let out: serde_json::Value = shared_business_terminal_cache_trim_chips().run(&DEFAULT_SHARED_BUSINESS_COLD_POLICY, v)?;
            to_json(&out)
        }
        "shared_business_terminal_local_window" => {
            let v: serde_json::Value = parse(req)?;
            let out: serde_json::Value = shared_business_terminal_local_window_chips().run(&DEFAULT_SHARED_BUSINESS_COLD_POLICY, v)?;
            to_json(&out)
        }
        "shared_business_terminal_update_kind" => {
            let v: serde_json::Value = parse(req)?;
            let out: serde_json::Value = shared_business_terminal_update_kind_chips().run(&DEFAULT_SHARED_BUSINESS_COLD_POLICY, v)?;
            to_json(&out)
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
