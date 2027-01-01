// @chip:circuit-pure
//! L1 pure domain chips for top-level page navigation, mutually exclusive shell panels,
//! single cross-size layout profiles, decoupled `OPEN_TABS` / `SESSION_GROUPS` projection,
//! and coordinate-keyed preview lattice rules.
//!
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

pub mod config_form;
pub mod connections_home;
pub mod ios_and_win;
pub mod lattice_projection;
pub mod layout_profile;
pub mod mac_workspace;
pub mod navigation_fsm;
pub mod preview_rail;
pub mod workspace_split;
pub mod workspace_stream_target;

pub use mac_workspace::{
    build_host_fullscreen_identity_key, build_remote_stream_instance_key, clamp_sync_split_ratio,
    classify_synced_target_kind, clip_ui_text, compute_balanced_grid_dims,
    compute_sync_status_fallback, decide_stop_status_settlement, decide_sync_window_group_role,
    dedupe_sync_item_id, format_shortcut_draft_label, is_empty_single_pane_tab,
    is_registry_entry_fresh, key_to_dom_code, resolve_batch_layout_shape,
    resolve_cloud_layout_host_key, resolve_new_tab_layout, resolve_pane_header_action_spec,
    resolve_pane_switcher_policy, resolve_pane_switcher_tier_spec,
    resolve_panel_group_membership_action, resolve_quickbar_mic_badge,
    resolve_rail_diag_tone_color, resolve_synced_host_group_key, resolve_synced_tab_mode,
    resolve_synced_terminal_backend, resolve_top_right_stream_config_spec,
    resolve_window_initial_restore_policy, should_replace_cloud_layout, step_panel_screenshot,
    tab_matches_host_identity, BatchLayoutShape, NewTabLayoutConfig, NewTabLayoutMode,
    PaneHeaderActionSpec, PaneSwitcherTierSpec, PanelGroupMembershipMode, PanelGroupMembershipSpec,
    ScreenshotOp, ScreenshotPhase, StopSettlementAction, SyncWindowGroupRole, SyncedTargetKind,
    TopRightStreamConfigSpec, WindowInitialRestorePolicy, WorkbenchSyncPolicy,
    BATCH_LAYOUT_LABELS, BOOL_CODE_LABELS, DEFAULT_ACTIVE_WINDOW_HEARTBEAT_TTL_MS,
    DEFAULT_BATCH_LAYOUT_ROWS, DEFAULT_NEW_TAB_WIDTH_BUCKETS, DEFAULT_PANE_HEADER_ACTION_SPECS,
    DEFAULT_PANE_SWITCHER_POLICY_ROWS, DEFAULT_PANE_SWITCHER_TIER_SPECS,
    DEFAULT_PANEL_GROUP_MEMBERSHIP_ROWS, DEFAULT_RAIL_DIAG_TONE_COLORS,
    DEFAULT_SCREENSHOT_TRANSITIONS, DEFAULT_STOP_SETTLEMENT_ROWS, DEFAULT_SYNC_GROUP_ROLE_ROWS,
    DEFAULT_SYNC_MAX_ITEMS, DEFAULT_SYNC_SPLIT_RATIO_MAX, DEFAULT_SYNC_SPLIT_RATIO_MIN,
    DEFAULT_SYNC_TARGET_KIND_ROWS, DEFAULT_TERMINAL_STOP_STATUSES,
    DEFAULT_TOP_RIGHT_STREAM_CONFIG_SPECS, DEFAULT_WINDOW_RESTORE_ROWS,
    DEFAULT_WORKBENCH_SYNC_POLICY, L1_WORKBENCH_SYNC_CHIP_ID, NEW_TAB_LAYOUT_CONFIGS,
    PANEL_GROUP_MEMBERSHIP_SPECS, SCREENSHOT_PHASE_LABELS, STOP_SETTLEMENT_LABELS,
    SYNC_GROUP_ROLE_LABELS, SYNC_TARGET_KIND_LABELS, WINDOW_RESTORE_LABELS,
};

pub use config_form::{
    clamp_config_form_number, filter_visible_section_indices, ConfigFormPolicy,
    FormSectionGateIn, DEFAULT_CONFIG_FORM_POLICY, DEFAULT_SECTION_VISIBILITY_ROWS,
    L1_CONFIG_FORM_CHIP_ID, SECTION_VISIBILITY_LABELS,
};
pub use ios_and_win::{
    admit_native_bridges, check_host_generation, find_forbidden_control_key,
    is_device_lifecycle_signal, is_host_lifecycle_signal, is_supported_workspace_schema_version,
    project_app_state_change, project_permission_status, resolve_hydrated_pane_ids,
    select_active_tab_id, validate_adapter_subscribe, validate_host_command, validate_host_event,
    validate_host_snapshot, validate_leaf_node, validate_permission_kind,
    validate_permission_state, validate_split_node, validate_terminal_target,
    validate_workspace_tab, AdapterSubscribeVerdict, AppStateSignal, BridgeAdmissionVerdict,
    HostCommandAdmission, HostCommandCheckIn, HostEventAdmission, HostEventCheckIn,
    HostGenerationCheckIn, HostGenerationVerdict, HostSnapshotAdmission,
    MobileDesktopHostPolicy, PermissionCheckVerdict, WorkspaceTabVerdict,
    APP_STATE_SIGNAL_LABELS, BRIDGE_ADMISSION_LABELS, DEFAULT_APP_STATE_PROJECTION_ROWS,
    DEFAULT_BRIDGE_ADMISSION_ROWS, DEFAULT_DEVICE_LIFECYCLE_SIGNALS,
    DEFAULT_FORBIDDEN_CONTROL_KEYS, DEFAULT_HOST_COMMAND_ROWS, DEFAULT_HOST_EVENT_ROWS,
    DEFAULT_HOST_GENERATION_ROWS, DEFAULT_HOST_LIFECYCLE_SIGNALS, DEFAULT_HOST_SNAPSHOT_ROWS,
    DEFAULT_KNOWN_HOST_COMMANDS, DEFAULT_LOW_BATTERY_THRESHOLD, DEFAULT_MOBILE_DESKTOP_HOST_POLICY,
    DEFAULT_PERMISSION_CHECK_ROWS, DEFAULT_PERMISSION_KINDS, DEFAULT_PERMISSION_STATES,
    DEFAULT_SPLIT_RATIO_MAX, DEFAULT_SPLIT_RATIO_MIN, DEFAULT_WORKSPACE_SCHEMA_VERSION,
    DEFAULT_WORKSPACE_TAB_CHECK_ROWS, HOST_COMMAND_ADMISSION_LABELS, HOST_EVENT_ADMISSION_LABELS,
    HOST_GENERATION_LABELS, HOST_SNAPSHOT_ADMISSION_LABELS, L1_MOBILE_DESKTOP_HOST_CHIP_ID,
    PERMISSION_CHECK_LABELS, WORKSPACE_TAB_CHECK_LABELS,
};

pub use connections_home::{
    authorize_control_capability, compute_server_probability_score, decide_control_admission,
    get_host_badge, get_host_endpoint, get_server_mark, is_ip_like_server_label,
    is_transient_stream_catalog_error, resolve_active_stream_target, resolve_home_stream_target,
    resolve_preferred_server_name, resolve_stream_catalog_post_load_launch_mode,
    resolve_stream_catalog_retry_delay_ms, resolve_stream_machine_activation_action,
    ConnectionsHomePolicy, ControlAdmissionIn, ControlAdmissionOp, HomeStreamRecoverySource,
    StreamCatalogPostLoadLaunchMode, StreamMachineActivationAction, DEFAULT_BRIDGE_PORT,
    DEFAULT_CATALOG_LAUNCH_ROWS, DEFAULT_CONNECTIONS_HOME_POLICY, DEFAULT_CONTROL_ADMISSION_ROWS,
    DEFAULT_CONTROL_PERMISSION_ROWS, DEFAULT_HOME_STREAM_RECOVERY_ROWS,
    DEFAULT_STREAM_ACTIVATION_ROWS, DEFAULT_STREAM_CATALOG_RETRY_DELAYS_MS,
    DEFAULT_TRANSIENT_CATALOG_ERROR_TOKENS, L1_CONNECTIONS_HOME_CHIP_ID,
};
pub use lattice_projection::{
    canonicalize_group_key, canonicalize_tab_key, eval_preview_lattice_cell,
    project_open_tabs, project_session_groups, LatticeCellIn, LatticeCellOut,
    LatticeProjectionPolicy, DEFAULT_LATTICE_FLAG_ROWS, DEFAULT_OPEN_TAB_ALIASES,
    DEFAULT_SESSION_GROUP_ALIASES, L1_LATTICE_PROJECTION_CHIP_ID, LATTICE_GLYPH_EMPTY,
    LATTICE_GLYPH_LIVE, LATTICE_GLYPH_STALE_PLUS,
};
pub use layout_profile::{
    resolve_layout_profile, LayoutProfilePolicy, ProfileResolveIn, ProfileResolveOut,
    DEFAULT_LAYOUT_PROFILE_POLICY, L1_LAYOUT_PROFILE_CHIP_ID,
};
pub use navigation_fsm::{
    project_nav_enabled_ops, resolve_panel_exclusivity, step_workspace_nav, NavEvent, NavOp,
    NavStepIn, NavStepOut, NavigationPolicyTable, ShellPanelState, WorkspacePage,
    DEFAULT_NAV_OPS, DEFAULT_NAV_TRANSITIONS, DEFAULT_PANEL_MUTEX_ROWS, L1_NAVIGATION_FSM_CHIP_ID,
    PANEL_CLOSE_ALL, PANEL_OPEN_COMMAND, PANEL_OPEN_HUB, PANEL_OPEN_PIP, PANEL_OPEN_SEARCH,
};
pub use preview_rail::{
    clipboard_filter_include, compute_clipboard_content_hash, decide_clipboard_idempotent_sync,
    normalize_preview_source_aspect, project_proportional_preview_rail, reorder_ids_by_id,
    resolve_preview_rail_overscroll, resolve_preview_rail_reorder_target, ClipboardSyncLoopAction,
    OverscrollEdge, OverscrollOut, PreviewRailPolicy, ProportionalRailReq, ProportionalRailResult,
    RailItemOut, RailMainSlotOut, RailMode, RailModeRule, RailRect, RailSlotIn,
    DEFAULT_CLIPBOARD_FILTER_ROWS, DEFAULT_CLIPBOARD_IDEMPOTENT_POLICY,
    DEFAULT_CLIPBOARD_SYNC_ACTIONS, DEFAULT_OVERSCROLL_ROWS, DEFAULT_PREVIEW_RAIL_POLICY,
    DEFAULT_RAIL_MODE_RULES, L1_PREVIEW_RAIL_CHIP_ID, PREVIEW_RAIL_LONG_PRESS_MOVE_SLOP_PX,
    PREVIEW_RAIL_LONG_PRESS_MS, PREVIEW_RAIL_OVERSCROLL_ARM_PX,
    PREVIEW_RAIL_OVERSCROLL_DEADZONE_PX, PREVIEW_RAIL_OVERSCROLL_MAX_PULL_PX,
};
pub use workspace_split::{
    close_quad_pane, reconcile_workspace_split_tree, set_quad_layout, CloseQuadOp, QuadLayoutPlan,
    SplitPaneDescriptor, WorkspaceSplitPolicy, DEFAULT_CLOSE_QUAD_BUCKETS,
    DEFAULT_WORKSPACE_SPLIT_POLICY, L1_WORKSPACE_SPLIT_CHIP_ID, MAX_QUAD_PANES, MIN_QUAD_PANES,
    QUAD_PANE_COUNT,
};
pub use workspace_stream_target::{
    compute_adaptive_virtual_display_size, format_compact_workspace_tab_label,
    release_recycled_window, resolve_active_soft_keyboard_inset_px,
    resolve_workspace_stream_target, resolve_workspace_virtual_display_size, same_application,
    validate_workspace_virtual_display_size, StreamBindingAction, StreamTargetPolicy,
    TabLabelSource, DEFAULT_APPLICATION_BINDING_ROWS, DEFAULT_STREAM_TARGET_POLICY,
    DEFAULT_TAB_LABEL_ROWS, DISPLAY_SIZE_ERROR_MESSAGES, L1_WORKSPACE_STREAM_TARGET_CHIP_ID,
    SOFT_KEYBOARD_VV_MIN_DELTA_PX, VIRTUAL_DISPLAY_AREA_MAX, VIRTUAL_DISPLAY_DIMENSION_MAX,
    VIRTUAL_DISPLAY_DIMENSION_MIN, VIRTUAL_DISPLAY_TARGET_PREFIX, VIRTUAL_DISPLAY_TARGET_TITLE,
};
