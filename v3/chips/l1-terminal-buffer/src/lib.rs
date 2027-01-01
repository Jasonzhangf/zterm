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
pub mod scroll_fsm;
pub mod width_lease;

pub use assembly::{
    evaluate_daemon_mirror_purity, plan_buffer_sync_assembly, BufferAssemblyPolicy,
    BufferSyncAssemblyIn, BufferSyncAssemblyOut, DaemonMirrorAudit, DaemonMirrorAuditOut,
    DaemonMirrorFactsIn, RepaintVerdict, BUFFER_ASSEMBLY_CHIP_ID, BUFFER_REPAINT_RULES,
    DAEMON_STATELESS_POLICY, DAEMON_STATELESS_RULES, DEFAULT_ASSEMBLY_RANGE_POLICY,
    DEFAULT_BUFFER_ASSEMBLY_POLICY, DEFAULT_BUFFER_REPAINT_POLICY, DEFAULT_PUBLISHER_FLOW_POLICY,
};
pub use scroll_fsm::{
    renderer_scroll_enabled_ops, step_renderer_scroll, RendererScrollIn, RendererScrollOut,
    ScrollAction, ScrollEvent, ScrollFsmPolicy, ScrollMode, ScrollOp,
    DEFAULT_FOLLOW_FLAG_POLICY, DEFAULT_SCROLL_FSM_POLICY, FOLLOW_FLAG_ROWS,
    SCROLL_ENABLED_OPS, SCROLL_FSM_CHIP_ID, SCROLL_TRANSITIONS,
};
pub use width_lease::{
    eval_width_lease, project_mirror_entries, project_mirror_head_page, WidthLeaseIn,
    WidthLeaseOut, WidthLeasePolicy, WidthResizeAction, DEFAULT_MIRROR_PROJECTION_POLICY,
    DEFAULT_TERMINAL_LAYOUT_POLICY, DEFAULT_WIDTH_LEASE_POLICY, DEFAULT_WIDTH_RESIZE_POLICY,
    WIDTH_LEASE_CHIP_ID, WIDTH_RESIZE_RULES,
};
