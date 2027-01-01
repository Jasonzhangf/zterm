// @chip:circuit-pure
//! L1 pure domain chips for durable agent delivery, transactional outbox FSM,
//! poison-pill DLQ retry gating, monotonic-clock causal leases, and directory routing.
//!
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

pub mod causal_lease;
pub mod directory_route;
pub mod dlq_retry;
pub mod outbox_fsm;

pub use causal_lease::{
    eval_schedule_causal_lease, recompute_next_fire_ms, ScheduleCausalIn, ScheduleCausalOut,
    ScheduleLeasePolicy, DEFAULT_SCHEDULE_LEASE_POLICY, L1_CAUSAL_LEASE_CHIP_ID,
};
pub use directory_route::{
    check_directory_endpoint, diff_slot_catalog, normalize_actor_slot_key, select_relay_peer,
    DirectoryCheckIn, DirectoryCheckOut, DirectoryRoutePolicy, DEFAULT_DIRECTORY_ALIASES,
    DEFAULT_DIRECTORY_PREFIX_ROUTES, DEFAULT_ROUTE_COST_BUCKETS, L1_DIRECTORY_ROUTE_CHIP_ID,
};
pub use dlq_retry::{
    classify_delivery_marker, eval_inbox_delivery, InboxEvalIn, InboxEvalOut, InboxPolicyTable,
    RetryPolicyCode, DEFAULT_RETRY_BACKOFF_ROWS, DEFAULT_RETRY_LADDER, DEFAULT_RETRY_TIER_ROWS,
    L1_DLQ_RETRY_CHIP_ID,
};
pub use outbox_fsm::{
    eval_dispatch_eligibility, list_outbox_enabled_ops, step_outbox_delivery, DeliveryAction,
    DeliveryEvent, DeliveryOp, DeliveryState, OutboxPolicyTable, OutboxStepIn, OutboxStepOut,
    DEFAULT_DISPATCH_FLAG_ROWS, DEFAULT_OUTBOX_OPS, DEFAULT_OUTBOX_TRANSITIONS,
    L1_OUTBOX_FSM_CHIP_ID,
};
