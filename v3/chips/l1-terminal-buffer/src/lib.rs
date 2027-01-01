// @chip:circuit-pure
//! Pure L1 domain chips for terminal sparse buffer assembly, gap repair planning,
//! renderer scroll mode FSM, and `adaptive-phone` vs `mirror-fixed` width leases.
//!
//! Architectural invariants enforced via tables and L0 chips:
//! - Multi-chunk `buffer-sync` frames are assembled atomically before repaint.
//! - `buffer-head` metadata updates never trigger body repaint.
//! - Daemon mirror truth holds zero client-owned state (`activeTab`, `viewport`,
//!   `clientSessionId`, or `widthMode`).
//! - Under `mirror-fixed`, client viewport changes never resize the backend.

pub mod assembly;
pub mod layout_profile;
pub mod scroll_fsm;
pub mod session_stores;
pub mod width_lease;

pub use assembly::{
    evaluate_daemon_mirror_purity, plan_buffer_sync_assembly, BufferAssemblyPolicy,
    BufferSyncAssemblyIn, BufferSyncAssemblyOut, DaemonMirrorAudit, DaemonMirrorAuditOut,
    DaemonMirrorFactsIn, RepaintVerdict, BUFFER_ASSEMBLY_CHIP_ID, BUFFER_REPAINT_RULES,
    DAEMON_STATELESS_POLICY, DAEMON_STATELESS_RULES, DEFAULT_ASSEMBLY_RANGE_POLICY,
    DEFAULT_BUFFER_ASSEMBLY_POLICY, DEFAULT_BUFFER_REPAINT_POLICY, DEFAULT_PUBLISHER_FLOW_POLICY,
};
pub use layout_profile::{
    eval_app_deep_link_route, eval_live_tui_host_source, eval_live_tui_profile_restore,
    eval_live_tui_profile_save, eval_live_tui_runtime_policy, eval_live_tui_tool_action,
    eval_tmux_picker_create, eval_tmux_picker_policy, eval_tmux_picker_refresh,
    eval_tmux_picker_rename, eval_tmux_picker_row_view, normalize_session_group_layout_mode,
    resolve_session_group_layout_axis, resolve_session_group_layout_label,
    resolve_terminal_layout_profile_kind, resolve_virtual_mic_tool_label, AppDeepLinkRouteAction,
    LiveTuiHostSourceKind, LiveTuiOp, LiveTuiProfileRestoreAction, LiveTuiProfileSaveAction,
    LiveTuiRuntimePolicy, LiveTuiRuntimeRequest, LiveTuiRuntimeResponse, LiveTuiToolRoute,
    SessionGroupLayoutAxis, SessionGroupLayoutMode, TerminalLayoutProfileKind,
    TmuxPickerCreateAction, TmuxPickerOp, TmuxPickerPolicy, TmuxPickerRefreshAction,
    TmuxPickerRenameAction, TmuxPickerRequest, TmuxPickerResponse, TmuxPickerRowClickMode,
    TmuxPickerRowPrimaryAction,
    APP_DEEP_LINK_ROUTE_RULES, DEFAULT_LIVE_TUI_RUNTIME_POLICY, DEFAULT_TMUX_PICKER_POLICY,
    LAYOUT_PROFILE_CHIP_ID, LAYOUT_PROFILE_KIND_RULES, LIVE_TUI_HOST_SOURCE_RULES,
    LIVE_TUI_PROFILE_RESTORE_RULES, LIVE_TUI_PROFILE_SAVE_RULES, LIVE_TUI_TOOL_ACTION_ROUTE_ROWS,
    SESSION_GROUP_AXIS_RULES, SESSION_GROUP_MODE_LABELS, SESSION_GROUP_MODE_PARSE,
    TMUX_PICKER_CREATE_RULES, TMUX_PICKER_REFRESH_RULES, TMUX_PICKER_RENAME_RULES,
    TMUX_PICKER_ROW_VIEW_RULES, VIRTUAL_MIC_LABEL_RULES,
};
pub use scroll_fsm::{
    renderer_scroll_enabled_ops, step_renderer_scroll, RendererScrollIn, RendererScrollOut,
    ScrollAction, ScrollEvent, ScrollFsmPolicy, ScrollMode, ScrollOp,
    DEFAULT_FOLLOW_FLAG_POLICY, DEFAULT_SCROLL_FSM_POLICY, FOLLOW_FLAG_ROWS,
    SCROLL_ENABLED_OPS, SCROLL_FSM_CHIP_ID, SCROLL_TRANSITIONS,
};
pub use session_stores::{
    are_cursors_equal, are_gap_ranges_equal, can_fulfill_visible_non_gap_repair,
    eval_buffer_commit_decision, eval_session_history_collab_merge,
    eval_session_history_group_admission, eval_session_history_last_opened,
    eval_session_history_remote_prune, is_visible_non_gap_repair_in_flight,
    normalize_repair_window_key, plan_visible_non_gap_repair_eviction,
    step_visible_non_gap_repair_status, BufferCommitDecision, GroupAdmissionOut, LastOpenedOut,
    RemotePruneOut, RepairWindowKey, SessionHistoryCollabMergeAction, SessionHistoryGroupIdSource,
    SessionHistoryLastOpenedPick, SessionHistoryRemotePruneAction, SessionStoresPolicy,
    VisibleNonGapDispatchDecision, VisibleNonGapRepairOp, VisibleNonGapRepairStatus,
    DEFAULT_REPAIR_LEDGER_FSM_POLICY, DEFAULT_SESSION_STORES_POLICY, HISTORY_COLLAB_MERGE_RULES,
    HISTORY_GROUP_ADMISSION_RULES, HISTORY_LAST_OPENED_RULES, HISTORY_REMOTE_PRUNE_RULES,
    SESSION_STORES_CHIP_ID, VISIBLE_NON_GAP_DISPATCH_RULES, VISIBLE_NON_GAP_REPAIR_TRANSITIONS,
};
pub use width_lease::{
    eval_width_lease, project_mirror_entries, project_mirror_head_page, WidthLeaseIn,
    WidthLeaseOut, WidthLeasePolicy, WidthResizeAction, DEFAULT_MIRROR_PROJECTION_POLICY,
    DEFAULT_TERMINAL_LAYOUT_POLICY, DEFAULT_WIDTH_LEASE_POLICY, DEFAULT_WIDTH_RESIZE_POLICY,
    WIDTH_LEASE_CHIP_ID, WIDTH_RESIZE_RULES,
};
