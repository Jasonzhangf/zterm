// @chip:circuit-pure
//! Generic parameterized L0 primitive chips built on AppSDK `pipeline_runtime::operators`.
//! Zero I/O, zero domain terminology, typed read-only cold policies, and compile-time
//! port size locks (`<= 64` bytes).

pub mod flag_decide;
pub mod fsm_step;
pub mod idempotent_gate;
pub mod lease_fence;
pub mod path_scope;
pub mod protocol_gate;
pub mod range_reconcile;
pub mod rate_ladder;
pub mod rect_layout;
pub mod route_rank;
pub mod sliding_window_flow;
pub mod snapshot_projection;

pub use flag_decide::{
    decide_flag_bus, decide_flag_priority, decide_tagged_flags, FlagDecisionPolicy, FlagEvalIn,
    FlagEvalOut, FLAG_DECIDE_CHIP_ID,
};
pub use fsm_step::{
    project_enabled_ops, step_fsm, step_fsm_port, FsmPolicyTable, FsmStepIn, FsmStepOut,
    FSM_STEP_CHIP_ID,
};
pub use idempotent_gate::{
    classify_idempotent_marker, eval_idempotent_gate, IdempotentCheckIn, IdempotentGateOut,
    RetryDlqPolicyTable, IDEMPOTENT_GATE_CHIP_ID,
};
pub use lease_fence::{
    eval_lease_fence, LeaseCheckIn, LeasePolicyTable, LeaseVerdictOut, LEASE_FENCE_CHIP_ID,
};
pub use path_scope::{
    check_path_scope, extract_endpoint_host, normalize_scoped_path, ScopeCheckOut, ScopePortIn,
    ScopePrefixTable, PATH_SCOPE_CHIP_ID,
};
pub use protocol_gate::{
    eval_protocol_gate, lookup_protocol_route, ProtocolFrameIn, ProtocolGateOut,
    ProtocolNegotiationTable, PROTOCOL_GATE_CHIP_ID,
};
pub use range_reconcile::{
    reconcile_ranges, RangeCheckIn, RangePlanOut, RangePolicyTable, RANGE_RECONCILE_CHIP_ID,
};
pub use rate_ladder::{
    step_rate_ladder, LadderBudgetTable, LadderTickIn, LadderTickOut, RATE_LADDER_CHIP_ID,
};
pub use rect_layout::{
    compute_rect_layout, RectLayoutOut, RectTransformIn, LayoutGeometryTable, RECT_LAYOUT_CHIP_ID,
};
pub use route_rank::{
    pick_best_candidate, rank_candidate_indices, RouteCandidateIn, RoutePickOut,
    RouteScorePolicyTable, ROUTE_RANK_CHIP_ID,
};
pub use sliding_window_flow::{
    eval_sliding_window_flow, FlowGateOut, FlowSampleIn, FlowWatermarkTable,
    SLIDING_WINDOW_FLOW_CHIP_ID,
};
pub use snapshot_projection::{
    canonicalize_entry_key, diff_and_page_entries, project_page_meta, ProjectionCursorIn,
    ProjectionOrderTable, ProjectionPageMetaOut, SNAPSHOT_PROJECTION_CHIP_ID,
};
