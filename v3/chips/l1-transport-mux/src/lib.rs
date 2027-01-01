// @chip:circuit-pure
//! Pure L1 domain chips for transport multiplexing, control/data lane routing,
//! typed error separation, generation fencing, ICE candidate ranking, credential
//! domain isolation, 128KiB/64KiB backpressure hysteresis, and retry/dedupe gates.
//!
//! Architectural invariants enforced via tables and L0 chips:
//! - After `mux-hello`, only recognized mux wire lanes are admitted.
//! - `TRANSPORT_CLOSED` stays strictly separate from `TERMINAL_CHANNEL_CLOSED`.
//! - OPEN congestion never triggers reconnect.
//! - `signalToken` (valid only when `signalUrlFromRelay` is true) stays strictly
//!   isolated from `authToken`.
//! - ICE ranking obeys `LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay`.

pub mod flow_retry;
pub mod ice_route;
pub mod lifecycle_fsm;
pub mod mux_routing;

pub use flow_retry::{
    eval_control_frame_dedupe_retry, eval_transport_send_flow, reconcile_control_ack_ranges,
    ControlRetryIn, ControlRetryOut, FlowAction, TransportSendFlowOut,
    DEFAULT_CONGESTION_ACTION_POLICY, DEFAULT_CONGESTION_ACTION_RULES,
    DEFAULT_CONTROL_RANGE_POLICY, DEFAULT_FLOW_WATERMARK_POLICY, DEFAULT_RETRY_BACKOFF_ROWS,
    DEFAULT_RETRY_DLQ_POLICY, DEFAULT_RETRY_LADDER_POLICY, DEFAULT_TRANSPORT_CONGESTION_TIERS,
    FLOW_RETRY_CHIP_ID, TRANSPORT_HIGH_WATERMARK_BYTES, TRANSPORT_LOW_WATERMARK_BYTES,
};
pub use ice_route::{
    select_best_ice_route, IceRouteSelectionOut, IceTier, DEFAULT_ICE_COST_BUCKETS,
    DEFAULT_ICE_SCOPE_POLICY, DEFAULT_ICE_SCORE_POLICY, ICE_ROUTE_CHIP_ID, ICE_TIER_BY_ORDER,
};
pub use lifecycle_fsm::{
    step_transport_lifecycle, transport_enabled_ops, TransportAction, TransportEvent,
    TransportLifecycleIn, TransportLifecycleOut, TransportOp, TransportState,
    DEFAULT_TRANSPORT_FSM_POLICY, DEFAULT_TRANSPORT_LEASE_POLICY, LIFECYCLE_FSM_CHIP_ID,
    TRANSPORT_ENABLED_OPS, TRANSPORT_TRANSITIONS,
};
pub use mux_routing::{
    check_credential_domain_isolation, classify_transport_error, lookup_mux_lane_prefix,
    route_mux_wire_frame, CredentialCheckIn, CredentialCheckOut, CredentialDomain,
    CredentialTargetSurface, ErrorDisposition, MuxFrameRouteOut, MuxWireLane,
    TransportErrorClassIn, TransportErrorClassOut, CREDENTIAL_ISOLATION_RULES,
    DEFAULT_CREDENTIAL_ISOLATION_POLICY, DEFAULT_CREDENTIAL_SCOPE_POLICY,
    DEFAULT_ERROR_DISPOSITION_POLICY, DEFAULT_MUX_PROTOCOL_POLICY, ERROR_DISPOSITION_RULES,
    MUX_FRAME_ROUTES, MUX_ROUTING_CHIP_ID, WIRE_LANE_BY_CODE,
};
