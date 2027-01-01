// @chip:circuit-pure
//! L1 pure domain chips for top-level page navigation, mutually exclusive shell panels,
//! single cross-size layout profiles, decoupled `OPEN_TABS` / `SESSION_GROUPS` projection,
//! and coordinate-keyed preview lattice rules.
//!
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

pub mod config_form;
pub mod connections_home;
pub mod lattice_projection;
pub mod layout_profile;
pub mod navigation_fsm;
pub mod preview_rail;
pub mod workspace_split;
pub mod workspace_stream_target;

pub use config_form::{
    clamp_config_form_number, filter_visible_section_indices, ConfigFormPolicy,
    FormSectionGateIn, DEFAULT_CONFIG_FORM_POLICY, DEFAULT_SECTION_VISIBILITY_ROWS,
    L1_CONFIG_FORM_CHIP_ID, SECTION_VISIBILITY_LABELS,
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
