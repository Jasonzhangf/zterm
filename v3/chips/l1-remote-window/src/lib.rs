// @chip:circuit-pure
//! Pure L1 domain chips for remote window streaming, input target leasing,
//! ABR control, 3-layer viewport geometry mapping, and codec negotiation.

pub mod abr_ladder;
pub mod codec_gate;
pub mod input_lease;
pub mod stream_fsm;
pub mod viewport_geometry;

pub use abr_ladder::{
    pick_stream_path, step_abr_control, AbrControlPolicy, AbrTickIn, AbrTickOut,
    ABR_BACKOFF_ROWS, ABR_CONTROL_CHIP_ID, ABR_COST_BUCKETS, ABR_FPS_BY_TIER, ABR_TIER_ROWS,
    DEFAULT_ABR_CONTROL_POLICY,
};
pub use codec_gate::{
    negotiate_stream_codec, CodecFrameIn, CodecGateOut, CodecNegotiationPolicy,
    CODEC_GATE_CHIP_ID, CODEC_KEYFRAME_POLICY, CODEC_PREFIX_ROUTES,
    DEFAULT_CODEC_NEGOTIATION_POLICY,
};
pub use input_lease::{
    guard_input_target_lease, InputLeasePolicy, InputTargetLeaseIn, InputTargetLeaseOut,
    DEFAULT_INPUT_LEASE_POLICY, INPUT_LEASE_CHIP_ID,
};
pub use stream_fsm::{
    project_stream_ops, step_stream_lifecycle, SlotDisposition, StreamAction, StreamEvent,
    StreamLifecycleIn, StreamLifecycleOut, StreamLifecyclePolicy, StreamOp, StreamPhase,
    DEFAULT_STREAM_LIFECYCLE_POLICY, STAGE_SLOT_DECISIONS, STREAM_ENABLED_OPS,
    STREAM_FSM_CHIP_ID, STREAM_TRANSITIONS,
};
pub use viewport_geometry::{
    map_viewport_touch, ViewportGeometryPolicy, ViewportTouchIn, ViewportTouchOut,
    DEFAULT_VIEWPORT_GEOMETRY_POLICY, VIEWPORT_GEOMETRY_CHIP_ID,
};
