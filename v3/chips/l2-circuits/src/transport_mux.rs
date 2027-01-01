// @chip:circuit-pure
//! L2 transport mux composite circuit: wire lane gating, 128KiB/64KiB watermark flow,
//! control ACK range reconciliation, retry ladder, ICE ranking, and generation fencing.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{
    flag_lut::FlagRowPolicy,
    range::RangeU32,
    timer::CircuitBreakerState,
};
use zterm_v3_l0::{
    FlowSampleIn, FlowWatermarkTable, FsmPolicyTable, LadderBudgetTable, LeasePolicyTable,
    ProtocolFrameIn, ProtocolNegotiationTable, RangeCheckIn, RangePolicyTable,
    RetryDlqPolicyTable, RouteCandidateIn, RouteScorePolicyTable, ScopePrefixTable,
};
use zterm_v3_l1_transport_mux::{
    eval_control_frame_dedupe_retry, eval_transport_send_flow, reconcile_control_ack_ranges,
    route_mux_wire_frame, select_best_ice_route, step_transport_lifecycle, ControlRetryIn,
    FlowAction, IceTier, MuxWireLane, TransportAction, TransportEvent, TransportLifecycleIn,
    TransportOp, TransportState, DEFAULT_CONGESTION_ACTION_POLICY, DEFAULT_CONTROL_RANGE_POLICY,
    DEFAULT_FLOW_WATERMARK_POLICY, DEFAULT_ICE_SCOPE_POLICY, DEFAULT_ICE_SCORE_POLICY,
    DEFAULT_MUX_PROTOCOL_POLICY, DEFAULT_RETRY_DLQ_POLICY, DEFAULT_RETRY_LADDER_POLICY,
    DEFAULT_TRANSPORT_FSM_POLICY, DEFAULT_TRANSPORT_LEASE_POLICY,
};

pub const TRANSPORT_MUX_CIRCUIT_ID: &str = "l2.transport_mux.admit_and_route";

#[derive(Debug, Clone, Copy)]
pub struct TransportMuxCircuitPolicy {
    pub protocol: ProtocolNegotiationTable<'static, u16>,
    pub flow: FlowWatermarkTable,
    pub congestion_actions: FlagRowPolicy<'static, FlowAction, 3>,
    pub control_ranges: RangePolicyTable,
    pub retry_dlq: RetryDlqPolicyTable,
    pub retry_ladder: LadderBudgetTable<'static>,
    pub ice_score: RouteScorePolicyTable<'static>,
    pub ice_scope: ScopePrefixTable<'static>,
    pub lease: LeasePolicyTable,
    pub fsm: FsmPolicyTable<'static, TransportState, TransportEvent, TransportAction, TransportOp>,
}

impl Default for TransportMuxCircuitPolicy {
    fn default() -> Self {
        Self {
            protocol: DEFAULT_MUX_PROTOCOL_POLICY,
            flow: DEFAULT_FLOW_WATERMARK_POLICY,
            congestion_actions: DEFAULT_CONGESTION_ACTION_POLICY,
            control_ranges: DEFAULT_CONTROL_RANGE_POLICY,
            retry_dlq: DEFAULT_RETRY_DLQ_POLICY,
            retry_ladder: DEFAULT_RETRY_LADDER_POLICY,
            ice_score: DEFAULT_ICE_SCORE_POLICY,
            ice_scope: DEFAULT_ICE_SCOPE_POLICY,
            lease: DEFAULT_TRANSPORT_LEASE_POLICY,
            fsm: DEFAULT_TRANSPORT_FSM_POLICY,
        }
    }
}

/// Borrowed transport mux request passed by reference to avoid wide ports.
#[derive(Debug, Clone, Copy)]
pub struct TransportMuxRequest<'a> {
    pub frame: &'a [u8],
    pub version_text: &'a str,
    pub endpoint_url: &'a str,
    pub candidates: &'a [RouteCandidateIn],
    pub acked_segments: &'a [RangeU32],
    pub seen_ring: &'a [Option<u64>],
    pub breaker_state: CircuitBreakerState,
    pub queued_bytes: u64,
    pub now_mono_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub key_hash: u64,
    pub current_state: TransportState,
    pub event: TransportEvent,
    pub attempt: u8,
    pub currently_paused: bool,
}

#[derive(Debug, Clone, Copy)]
struct MuxWireDigest {
    lane: MuxWireLane,
    flow_action: FlowAction,
    selected_tier: Option<IceTier>,
    ack_has_gap: bool,
    should_retry: bool,
    triggers_reconnect: bool,
}

#[derive(Debug, Clone, Copy)]
struct MuxWireCtx<'a> {
    req: &'a TransportMuxRequest<'a>,
    digest: MuxWireDigest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportMuxCircuitOut {
    pub lane: MuxWireLane,
    pub flow_action: FlowAction,
    pub selected_tier: Option<IceTier>,
    pub next_state: TransportState,
    pub effective_generation: u64,
    pub ack_has_gap: bool,
    pub should_retry: bool,
    pub stale_fenced: bool,
    pub triggers_reconnect: bool,
}

const _: () = assert!(core::mem::size_of::<&TransportMuxRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<MuxWireCtx<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<TransportMuxCircuitOut>() <= 128);

fn mux_admit_lane<'a>(
    policy: &TransportMuxCircuitPolicy,
    req: &'a TransportMuxRequest<'a>,
) -> Result<MuxWireCtx<'a>, String> {
    let payload_len = req.frame.len().saturating_sub(4);
    let routed = route_mux_wire_frame(
        &policy.protocol,
        ProtocolFrameIn { frame: req.frame, version_text: req.version_text, payload_offset: 4, payload_len },
    )
    .map_err(String::from)?;
    let digest = MuxWireDigest {
        lane: routed.lane,
        flow_action: FlowAction::SendNow,
        selected_tier: None,
        ack_has_gap: false,
        should_retry: false,
        triggers_reconnect: false,
    };
    Ok(MuxWireCtx { req, digest })
}

fn mux_gate_watermark<'a>(
    policy: &TransportMuxCircuitPolicy,
    mut ctx: MuxWireCtx<'a>,
) -> Result<MuxWireCtx<'a>, String> {
    let sample = FlowSampleIn {
        queued_bytes: ctx.req.queued_bytes,
        elapsed_ms: 50,
        available_tokens: 16,
        request_cost: 1,
        inflight_units: 1,
        ack_advance_units: 0,
        currently_paused: ctx.req.currently_paused,
    };
    let flow = eval_transport_send_flow(&policy.flow, &policy.congestion_actions, sample)
        .map_err(String::from)?;
    ctx.digest.flow_action = flow.action;
    ctx.digest.triggers_reconnect = flow.triggers_reconnect;
    Ok(ctx)
}

fn mux_check_ack_window<'a>(
    policy: &TransportMuxCircuitPolicy,
    mut ctx: MuxWireCtx<'a>,
) -> Result<MuxWireCtx<'a>, String> {
    let plan = reconcile_control_ack_ranges(
        &policy.control_ranges,
        RangeCheckIn { applied_revision: 0, incoming_revision: 1, window_start: 0, window_end: 8 },
        ctx.req.acked_segments,
    )
    .map_err(String::from)?;
    ctx.digest.ack_has_gap = plan.has_gap;
    Ok(ctx)
}

fn mux_score_retry_budget<'a>(
    policy: &TransportMuxCircuitPolicy,
    mut ctx: MuxWireCtx<'a>,
) -> Result<MuxWireCtx<'a>, String> {
    let retry_in = ControlRetryIn {
        breaker_state: ctx.req.breaker_state,
        last_fired_ms: None,
        debounce_since_ms: None,
        key_hash: ctx.req.key_hash,
        now_ms: ctx.req.now_mono_ms,
        current_level: 250,
        metric: 0,
        attempt: u32::from(ctx.req.attempt.max(1)),
        cursor: 0,
        attempts: ctx.req.attempt,
        last_failed: false,
        pressure_active: false,
        recovery_ready: true,
    };
    let res = eval_control_frame_dedupe_retry(
        &policy.retry_dlq,
        &policy.retry_ladder,
        retry_in,
        ctx.req.seen_ring,
    )
    .map_err(String::from)?;
    ctx.digest.should_retry = res.should_retry;
    Ok(ctx)
}

fn mux_pick_ice_candidate<'a>(
    policy: &TransportMuxCircuitPolicy,
    mut ctx: MuxWireCtx<'a>,
) -> Result<MuxWireCtx<'a>, String> {
    let best = select_best_ice_route(
        &policy.ice_score,
        &policy.ice_scope,
        ctx.req.endpoint_url,
        ctx.req.candidates,
    )
    .map_err(String::from)?;
    ctx.digest.selected_tier = best.selected_tier;
    Ok(ctx)
}

fn mux_fence_transport_gen<'a>(
    policy: &TransportMuxCircuitPolicy,
    ctx: MuxWireCtx<'a>,
) -> Result<TransportMuxCircuitOut, String> {
    let life = step_transport_lifecycle(
        &policy.lease,
        &policy.fsm,
        TransportLifecycleIn {
            current_state: ctx.req.current_state,
            event: ctx.req.event,
            now_mono_ms: ctx.req.now_mono_ms,
            granted_at_ms: ctx.req.now_mono_ms,
            last_beat_ms: ctx.req.now_mono_ms,
            active_generation: ctx.req.active_generation,
            caller_generation: ctx.req.caller_generation,
            miss_streak: 0,
            active: true,
        },
    )
    .map_err(String::from)?;
    Ok(TransportMuxCircuitOut {
        lane: ctx.digest.lane,
        flow_action: ctx.digest.flow_action,
        selected_tier: ctx.digest.selected_tier,
        next_state: life.next_state,
        effective_generation: life.effective_generation,
        ack_has_gap: ctx.digest.ack_has_gap,
        should_retry: ctx.digest.should_retry,
        stale_fenced: life.stale_fenced,
        triggers_reconnect: ctx.digest.triggers_reconnect,
    })
}

#[compile_chips(typed)]
pub fn admit_and_route_circuit<'a>() -> impl CompositeChip<TransportMuxCircuitPolicy, &'a TransportMuxRequest<'a>, TransportMuxCircuitOut> {
    StaticChain::bind_chips(
        "l2.transport_mux.admit_and_route",
        "TransportMuxCircuitIn",
        "TransportMuxCircuitOut",
        [
            Chip::new("l0.protocol_gate", "TransportMuxCircuitIn", "MuxLaneCtx", Effect::Pure, mux_admit_lane),
            Chip::new("l0.sliding_window_flow", "MuxLaneCtx", "MuxFlowCtx", Effect::Pure, mux_gate_watermark),
            Chip::new("l0.range_reconcile", "MuxFlowCtx", "MuxAckCtx", Effect::Pure, mux_check_ack_window),
            Chip::new("l0.rate_ladder", "MuxAckCtx", "MuxRetryCtx", Effect::Pure, mux_score_retry_budget),
            Chip::new("l0.route_rank", "MuxRetryCtx", "MuxRouteCtx", Effect::Pure, mux_pick_ice_candidate),
            Chip::new("l0.lease_fence", "MuxRouteCtx", "TransportMuxCircuitOut", Effect::Pure, mux_fence_transport_gen),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;

    #[test]
    fn high_watermark_never_triggers_reconnect_and_prefers_lan() {
        let policy = TransportMuxCircuitPolicy::default();
        let cands = [
            RouteCandidateIn { prev_cost: Some(120), sample_cost: 120, weight_score: 10, candidate_id: 2, tier_order: 5, enabled: true },
            RouteCandidateIn { prev_cost: Some(15), sample_cost: 15, weight_score: 50, candidate_id: 1, tier_order: 1, enabled: true },
        ];
        let segs = [RangeU32::new(0, 8)];
        let ring = [None; 4];
        let req = TransportMuxRequest {
            frame: b"ZTV3mux-channel-message",
            version_text: "v3.0.0",
            endpoint_url: "ice://100.64.0.10:443",
            candidates: &cands,
            acked_segments: &segs,
            seen_ring: &ring,
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            queued_bytes: 131_072,
            now_mono_ms: 1_000,
            active_generation: 2,
            caller_generation: 2,
            key_hash: 42,
            current_state: TransportState::Open,
            event: TransportEvent::OpenCongested,
            attempt: 1,
            currently_paused: false,
        };
        let circuit = admit_and_route_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert_eq!(out.lane, MuxWireLane::SessionChannel);
        assert_eq!(out.flow_action, FlowAction::PauseSenderOnly);
        assert!(!out.triggers_reconnect);
        assert_eq!(out.selected_tier, Some(IceTier::Lan));
        assert_eq!(out.next_state, TransportState::Open);
    }
}
