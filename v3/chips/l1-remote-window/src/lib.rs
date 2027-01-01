// @chip:circuit-pure
//! Pure L1 domain chips for remote window streaming, input target leasing,
//! ABR control, 3-layer viewport geometry mapping, and codec negotiation.

pub mod abr_ladder;
pub mod atlas_view;
pub mod codec_gate;
pub mod host_stream_control;
pub mod input_lease;
pub mod mac_ops;
pub mod overlay_geometry;
pub mod overlay_helpers;
pub mod remote_audio;
pub mod semantics_misc;
pub mod stage_misc;
pub mod stream_fsm;
pub mod touch_gestures;
pub mod touch_host_controls;
pub mod video_quality;
pub mod viewport_geometry;
pub mod virtual_controls;
pub mod virtual_controls_state;
pub mod webrtc_diagnostics;

pub use abr_ladder::{
    pick_stream_path, step_abr_control, AbrControlPolicy, AbrTickIn, AbrTickOut,
    ABR_BACKOFF_ROWS, ABR_CONTROL_CHIP_ID, ABR_COST_BUCKETS, ABR_FPS_BY_TIER, ABR_TIER_ROWS,
    DEFAULT_ABR_CONTROL_POLICY,
};
pub use atlas_view::{
    decide_atlas_frame_commit_gate, is_atlas_slot_quarter_scaled, is_target_in_atlas_layout,
    project_atlas_input_point, project_tiled_layout_to_canvas_layout, resolve_near_square_grid,
    AtlasCommitAction, AtlasCommitReason, AtlasFrameCommitGateIn, AtlasFrameCommitGateOut,
    AtlasNormCropRect, AtlasProjectedPoint, AtlasRectF64, AtlasViewPolicy, CanvasLayoutProjected,
    CanvasRectPx, CanvasWindowEntry, TiledLayoutSlotIn, TiledToCanvasOptions,
    ATLAS_FRAME_COMMIT_GATE_DEFAULT_ASPECT_TOLERANCE, ATLAS_FRAME_COMMIT_GATE_ROWS,
    ATLAS_FRAME_COMMIT_GATE_SAFETY_TIMEOUT_MS, ATLAS_VIEW_CHIP_ID, DEFAULT_ATLAS_VIEW_POLICY,
    MULTI_WINDOW_SQUARE_PACK_TABLE,
};
pub use codec_gate::{
    negotiate_stream_codec, CodecFrameIn, CodecGateOut, CodecNegotiationPolicy,
    CODEC_GATE_CHIP_ID, CODEC_KEYFRAME_POLICY, CODEC_PREFIX_ROUTES,
    DEFAULT_CODEC_NEGOTIATION_POLICY,
};
pub use host_stream_control::{
    are_host_stream_controls_equal, extract_host_stream_control_from_relay_apps,
    normalize_host_stream_control_descriptor, resolve_host_stream_control_descriptor,
    HostStreamControlDescriptor, HostStreamControlField, HostStreamControlKind,
    HostStreamControlOption, HostStreamControlPolicy, HostStreamControlResolution,
    HostStreamControlScope, HostStreamControlSource, HostStreamControlStatus,
    HostVirtualDisplayPreset, RelayMediaAppCandidate, DEFAULT_HOST_STREAM_CONTROL_POLICY,
    HOST_STREAM_CONTROL_CHIP_ID, HOST_STREAM_CONTROL_SOURCE_ROWS,
};
pub use input_lease::{
    guard_input_target_lease, InputLeasePolicy, InputTargetLeaseIn, InputTargetLeaseOut,
    DEFAULT_INPUT_LEASE_POLICY, INPUT_LEASE_CHIP_ID,
};
pub use mac_ops::{
    clamp_rect_to_bounds, clamp_scalar, clamp_target_corner_menu_position,
    classify_panel_drag_facts, classify_platform_string, format_file_hub_target_payload,
    format_virtual_display_title, is_bridge_dispatch_message_type,
    is_bridge_file_transfer_message_type, is_lite_or_router_name, is_point_inside_rect,
    is_remote_stream_source_kind, is_stream_capability_key, is_virtual_display_target,
    is_virtual_display_target_id, match_sibling_bridge_server, normalize_bind_pane_host_mode,
    normalize_rect_between, parse_virtual_display_dims, resolve_bridge_error_recovery,
    resolve_bridge_heartbeat_action, resolve_bridge_input_action,
    resolve_display_target_match_disposition, resolve_host_listing_visibility,
    resolve_host_online_status, resolve_host_stream_capability, resolve_legacy_stream_source_kind,
    resolve_local_desktop_audience_keys, resolve_panel_drop_label, resolve_panel_drop_meta,
    resolve_screenshot_status_message, resolve_screenshot_tool_spec,
    resolve_stage_context_menu_action, resolve_stage_effective_source_kind,
    resolve_stage_recovery_banner, resolve_stream_source_behavior, resolve_target_source_kind,
    select_file_hub_target_option_indices, strip_png_data_url_prefix, to_png_data_url,
    BindPaneHostMode, BridgeErrorDisposition, BridgeErrorRecoveryOut, BridgeHeartbeatAction,
    BridgeInputAction, DesktopOpsPolicy, DesktopRectF64, DisplayTargetMatchDisposition,
    HostOnlineIn, HostRefreshStatus, HostStreamCapabilityIn, PanelDropAction, PanelDropFactsIn,
    PlatformClassOut, RemoteStreamSourceKind, ScreenshotAnnotationToolId, ScreenshotHubPushStatus,
    ScreenshotRemoteSyncStatus, ScreenshotToolSpec, SiblingServerMatchIn, StageContextMenuAction,
    StageRecoveryPhaseClass, StreamSourceBehaviorOut, TargetCornerMenuPosOut, TransferDropKind,
    BRIDGE_BUSINESS_ERROR_CODES, BRIDGE_DIAG_DIRECT_ENDPOINT_KINDS, BRIDGE_DISPATCH_MESSAGE_TYPES,
    BRIDGE_ERROR_RECOVERY_ROWS, BRIDGE_FATAL_AUTH_ERROR_CODES, BRIDGE_FATAL_SESSION_ERROR_CODES,
    BRIDGE_FILE_TRANSFER_MESSAGE_TYPES, BRIDGE_HEARTBEAT_ACTION_ROWS, BRIDGE_INPUT_RECOVERY_ROWS,
    DEFAULT_DESKTOP_OPS_POLICY, DESKTOP_PLATFORM_EXACT, DESKTOP_PLATFORM_PREFIXES,
    DISPLAY_TARGET_MATCH_ROWS, HEADLESS_OR_MOBILE_PLATFORM_KEYWORDS, HOST_LISTING_VISIBILITY_ROWS,
    HOST_ONLINE_ROWS, HOST_STREAM_CAPABILITY_ROWS, LEGACY_STREAM_SOURCE_ROWS,
    LOCAL_DESKTOP_AUDIENCE_KEYS, MAC_OPS_CHIP_ID, PANE_TAB_MIME, PANEL_DROP_ACTION_META,
    PANEL_DROP_PAYLOAD_ROWS, PNG_DATA_URL_PREFIX, SCREENSHOT_STATUS_MESSAGES,
    SCREENSHOT_TOOL_SPECS, STAGE_CONTEXT_MENU_ROWS, STAGE_EFFECTIVE_SOURCE_KIND_ROWS,
    STAGE_RECOVERY_BANNER_SPECS, STREAM_CAPABILITY_KEYS, STREAM_SOURCE_BEHAVIOR_SPECS,
    TARGET_SOURCE_KIND_ROWS, TRANSFER_ITEM_MIME,
};
pub use overlay_geometry::{
    clamp_float_range, clamp_fullscreen_viewport, resolve_aspect_rect_f64,
    resolve_floating_overlay_bounds, resolve_fullscreen_manual_upward_lift_allowance_px,
    resolve_remote_window_focused_video_style, resolve_settled_display_source_size,
    resolve_split_projection_surface, AspectRectF64, ClampRectF64, FloatingBoundsOut,
    FocusedVideoRectF64, FullscreenViewportF64, GeometryLatchSource, OverlayGeometryPolicy,
    SettledDisplaySourceIn, SurfaceSizeF64, DEFAULT_OVERLAY_GEOMETRY_POLICY,
    FULLSCREEN_MANUAL_LIFT_ROWS, FULLSCREEN_MAX_SCALE, FULLSCREEN_MIN_SCALE,
    GEOMETRY_LATCH_ROWS, OVERLAY_GEOMETRY_CHIP_ID,
};
pub use overlay_helpers::{
    can_pipeline_reliable_input, decide_bottom_quick_strip_order,
    decide_bottom_quick_strip_visibility, decide_composer_enter_action,
    decide_dock_occlusion_plan, decide_pc_key_dispatch, format_remote_window_quality_profile,
    format_remote_window_route_latency, format_remote_window_sender_degraded_suffix,
    format_remote_window_stage_label, format_target_subtitle, resolve_locked_mode,
    resolve_remote_window_route_label, ComposerEnterAction, DockOcclusionMode, DockOcclusionOut,
    LockedModeKind, OverlayHelpersPolicy, PcKeyDispatchAction, PcKeyDispatchOut,
    QualityProfileIn, QuickStripOrder, COMPOSER_ENTER_ACTION_ROWS,
    DEFAULT_DOCK_FALLBACK_PC_HEIGHT_PX, DEFAULT_INPUT_MAX_PIPELINED_KEYS,
    DEFAULT_OVERLAY_HELPERS_POLICY, DEFAULT_SWIPE_SUPPRESS_WINDOW_MS, DOCK_OCCLUSION_ROWS,
    OVERLAY_HELPERS_CHIP_ID, PC_KEY_DISPATCH_ROWS, QUICK_STRIP_VISIBILITY_ROWS,
    REMOTE_WINDOW_INPUT_ROUTE_LABELS, REMOTE_WINDOW_LOCKED_MODE_ROWS,
    REMOTE_WINDOW_RESOLVED_ROUTE_LABELS, REMOTE_WINDOW_STAGE_LABELS,
};
pub use remote_audio::{
    format_remote_audio_stats_summary, normalize_remote_audio_route_mode,
    resolve_remote_audio_command, RemoteAudioCommand, RemoteAudioCommandIn, RemoteAudioPolicy,
    RemoteAudioRouteMode, RemoteAudioStatsIn, DEFAULT_REMOTE_AUDIO_POLICY, REMOTE_AUDIO_CHIP_ID,
    REMOTE_AUDIO_COMMAND_ROWS, REMOTE_AUDIO_ROUTE_MODES,
};
pub use semantics_misc::{
    finalize_remote_window_video_profile, fold_receiver_stats_deltas, format_bundle_id_tail,
    format_remote_window_app_name, is_desktop_display_target_id, is_virtual_display_stream_target,
    list_movable_host_apps, read_receiver_inbound_counters, resolve_display_app_mover_mode,
    resolve_receiver_peer_health, resolve_video_profile_unclamped_source, DisplayAppMoverModeKind,
    DisplayAppMoverModeOut, GameModeVideoCapsIn, MovableHostAppCandidate, ReceiverPeerHealth,
    ReceiverRawCounters, ReceiverStatsBaseline, ReceiverStatsDeltas,
    RemoteWindowQualityPresetKind, RemoteWindowQualityPresetSpec, RemoteWindowVideoProfileIn,
    RemoteWindowVideoProfileOut, SemanticsMiscPolicy, VideoProfileSourceIn, VideoProfileSourceOut,
    DEFAULT_SEMANTICS_MISC_POLICY, DESKTOP_DISPLAY_LABEL, DESKTOP_DISPLAY_TARGET_INFIX,
    DESKTOP_DISPLAY_TARGET_PREFIXES, DISPLAY_APP_MOVER_MODE_ROWS, RECEIVER_PEER_HEALTH_ROWS,
    RECEIVER_PEER_STATE_CLASSES, RECEIVER_STATS_MIN_RATE_WINDOW_MS, REMOTE_WINDOW_QUALITY_PRESETS,
    REMOTE_WINDOW_REF_4K30_SHARP_BPS, REMOTE_WINDOW_REF_4K_PIXELS, SEMANTICS_MISC_CHIP_ID,
    VIRTUAL_DISPLAY_BUNDLE_ID, VIRTUAL_DISPLAY_WINDOW_PREFIX,
};
pub use stage_misc::{
    compute_display_pixels, derive_scaled_stage_font_tier_config,
    is_window_on_active_transmission_page, normalize_gamepad_axis, normalize_stage_font_tier_id,
    resolve_atlas_strategy_from_axes, validate_virtual_display_dimensions,
    AtlasBandwidthStrategyKind, StageFontTierConfig, StageFontTierId, StageMiscPolicy,
    StageRectF64, StageTierDimensions, TransmissionWindowCandidate, ATLAS_STRATEGY_AXES_ROWS,
    DEFAULT_STAGE_MISC_POLICY, STAGE_BASE_HEIGHT, STAGE_BASE_WIDTH, STAGE_FONT_TIER_ALIASES,
    STAGE_MISC_CHIP_ID, VIRTUAL_DISPLAY_DEFAULT_HEIGHT, VIRTUAL_DISPLAY_DEFAULT_WIDTH,
    VIRTUAL_DISPLAY_MAX_AREA, VIRTUAL_DISPLAY_MAX_DIM, VIRTUAL_DISPLAY_MIN_DIM,
};
pub use stream_fsm::{
    project_stream_ops, step_stream_lifecycle, SlotDisposition, StreamAction, StreamEvent,
    StreamLifecycleIn, StreamLifecycleOut, StreamLifecyclePolicy, StreamOp, StreamPhase,
    DEFAULT_STREAM_LIFECYCLE_POLICY, STAGE_SLOT_DECISIONS, STREAM_ENABLED_OPS,
    STREAM_FSM_CHIP_ID, STREAM_TRANSITIONS,
};
pub use touch_gestures::{
    decide_two_finger_tap_action, has_coherent_two_finger_motion_intent,
    has_dominant_pinch_differential_motion, is_pinch_intent_pair, measure_two_finger_span,
    resolve_attachment_batch_download_action, resolve_image_viewer_touch_move,
    resolve_image_viewer_touch_start, resolve_pointer_projection_ratio,
    resolve_touch_pair_pointer_down, resolve_touch_pair_pointer_move,
    resolve_touch_pair_pointer_up, resolve_touch_wheel_delta, AttachmentBatchDownloadAction,
    ImageViewerTouchMode, ImageViewerTouchMoveEffect, ImageViewerTouchSession,
    TouchGesturesPolicy, TouchPairDownIn, TouchPairLocalEffectKind, TouchPairMode, TouchPairMoveIn,
    TouchPairMoveOut, TouchPairSample, TouchPairState, TouchPairUpIn, TouchPairUpOut, TouchPoint2D,
    TouchScrollPhase, TwoFingerTapAction, TwoFingerTapFactsIn,
    ATTACHMENT_BATCH_DOWNLOAD_ACTION_ROWS, DEFAULT_TOUCH_GESTURES_POLICY,
    IMAGE_VIEWER_TOUCH_MOVE_ROWS, IMAGE_VIEWER_TOUCH_START_ROWS, TOUCH_GESTURES_CHIP_ID,
    TOUCH_PAIR_CANDIDATE_COMMIT_ROWS, TOUCH_PAIR_DOWN_ROWS, TOUCH_SCROLL_DEFAULT_FRACTION,
    TOUCH_SCROLL_MAX_FRACTION, TOUCH_SCROLL_MIN_FRACTION, TWO_FINGER_OBSERVE_MOVES,
    TWO_FINGER_OBSERVE_MS, TWO_FINGER_PINCH_MIN_DIFF_TO_COMMON_RATIO,
    TWO_FINGER_PINCH_MIN_SCALE_RATIO, TWO_FINGER_SCROLL_DEADZONE_PX,
    TWO_FINGER_SCROLL_MIN_MIDPOINT_PX, TWO_FINGER_TAP_MAX_DRIFT_PX, TWO_FINGER_TAP_MAX_MS,
    TWO_FINGER_TAP_MAX_SCALE_DELTA, TWO_FINGER_TAP_RIGHT_CLICK_ROWS,
};
pub use touch_host_controls::{
    build_drag_swipe_pointer_events, build_virtual_pinch_pointer_events, is_mobile_remote_target,
    is_touch_screen_host_or_target, resolve_mobile_stage_aspect_ratio,
    resolve_touch_fullscreen_chrome_mode, resolve_touch_stream_launch_policy, DragSwipeParamsIn,
    TouchFullscreenChromeMode, TouchHostControlsPolicy, TouchStreamLaunchMode,
    TouchStreamLaunchPolicyOut, VirtualPinchParamsIn, VirtualPointerEventOut, VirtualPointerPhase,
    DEFAULT_DESKTOP_FLOATING_ASPECT_RATIO, DEFAULT_MOBILE_ASPECT_RATIO,
    DEFAULT_MOBILE_COORD_SPACES, DEFAULT_MOBILE_TARGET_KINDS, DEFAULT_TOUCH_CAPABILITIES,
    DEFAULT_TOUCH_FLOATING_ASPECT_RATIO, DEFAULT_TOUCH_HOST_CONTROLS_POLICY,
    TOUCH_FULLSCREEN_CHROME_MODE_ROWS, TOUCH_HOST_CONTROLS_CHIP_ID,
    TOUCH_STREAM_LAUNCH_POLICY_ROWS,
};
pub use video_quality::{
    apply_remote_window_video_total_cap, is_valid_video_preference, migrate_legacy_bitrate_preset,
    migrate_legacy_multiplier_to_mbps, resolve_legacy_multiplier,
    resolve_remote_window_video_cap_bps, VideoPreferenceKind, VideoQualityPolicy,
    DEFAULT_VIDEO_QUALITY_POLICY, LEGACY_BITRATE_PRESET_MIGRATION, LEGACY_MULTIPLIER_BASE_BPS,
    QUALITY_BASE_BITRATE_BPS, SMOOTH_BASE_BITRATE_BPS, VIDEO_CAP_MAX_MBPS, VIDEO_CAP_MIN_MBPS,
    VIDEO_PREFERENCE_NAMES, VIDEO_QUALITY_CHIP_ID,
};
pub use viewport_geometry::{
    map_viewport_touch, ViewportGeometryPolicy, ViewportTouchIn, ViewportTouchOut,
    DEFAULT_VIEWPORT_GEOMETRY_POLICY, VIEWPORT_GEOMETRY_CHIP_ID,
};
pub use virtual_controls::{
    clamp_virtual_control_coord, format_virtual_control_action_summary,
    format_virtual_control_key_spec, parse_virtual_control_key_expression,
    parse_virtual_control_key_from_keyboard_event, resolve_virtual_control_drag_mode,
    resolve_virtual_control_layer_active, resolve_virtual_control_modifier,
    resolve_virtual_control_tap_action, VirtualControlDragIn, VirtualControlDragMode,
    VirtualControlKeySpec, VirtualControlKind, VirtualControlLayerIn,
    VirtualControlLayoutProfileId, VirtualControlModifierKind, VirtualControlOpacityMode,
    VirtualControlTapActionKind, VirtualControlsPolicy, DEFAULT_VIRTUAL_CONTROLS_POLICY,
    KEY_DISPLAY_LABELS, MODIFIER_SPEC_TABLE, SHIFTED_SYMBOLS, SPECIAL_KEY_ALIASES,
    STANDALONE_MOD_CODES, STANDALONE_MOD_LABELS, UNSHIFTED_SYMBOLS, VIRTUAL_CONTROLS_CHIP_ID,
    VIRTUAL_CONTROL_DRAG_MODE_ROWS, VIRTUAL_CONTROL_LAYER_ACTIVE_ROWS,
    VIRTUAL_CONTROL_MODIFIER_ALIASES, VIRTUAL_CONTROL_TAP_ACTION_ROWS,
};
pub use virtual_controls_state::{
    add_custom_virtual_key_widget, add_virtual_control_widget,
    apply_virtual_control_layout_profile, create_default_virtual_controls_state,
    create_virtual_control_widgets_for_profile, move_virtual_control_dock,
    move_virtual_control_widget, normalize_virtual_controls_state, remove_virtual_control_widget,
    reset_default_virtual_controls, set_virtual_controls_opacity_mode,
    set_virtual_controls_visible, toggle_virtual_control_collapsed,
    update_custom_virtual_key_widget, virtual_controls_need_cursor, OPACITY_WIRE_NAMES,
    VirtualControlPresetRow, VirtualControlProfileRow, VirtualControlWidget, VirtualControlsState,
    VIRTUAL_CONTROLS_STATE_CHIP_ID, VIRTUAL_CONTROL_PRESETS, VIRTUAL_CONTROL_PROFILES,
};
pub use webrtc_diagnostics::{
    extract_webrtc_stats_snapshot, resolve_active_webrtc_candidate_pair,
    resolve_webrtc_data_channel_role, resolve_webrtc_peer_connection_state_action,
    WebRtcCandidatePairStat, WebRtcCandidateStat, WebRtcDataChannelRoleSpec,
    WebRtcDiagnosticsPolicy, WebRtcInputChannelSlot, WebRtcPeerConnectionLifecycleAction,
    WebRtcStatsReportIn, WebRtcStatsSnapshot, DEFAULT_WEBRTC_DIAGNOSTICS_POLICY,
    WEBRTC_DATA_CHANNEL_ROLES, WEBRTC_DIAGNOSTICS_CHIP_ID, WEBRTC_DISCONNECTED_GRACE_MS,
    WEBRTC_PEER_CONNECTION_STATE_ACTIONS,
};
