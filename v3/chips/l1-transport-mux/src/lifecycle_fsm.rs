// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    fsm::{EnabledOp, EnabledOpRow, TransitionRow},
    logic, mux,
};
use zterm_v3_l0::{
    eval_lease_fence, project_enabled_ops, step_fsm, FsmPolicyTable, LeaseCheckIn, LeasePolicyTable,
};

pub const LIFECYCLE_FSM_CHIP_ID: &str = "l1.transport_mux.lifecycle_fsm";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportState {
    Disconnected,
    Connecting,
    Open,
    Draining,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportEvent {
    DialRequested,
    MuxAccepted,
    OpenCongested,
    ChannelClosedPeer,
    GracefulDrain,
    TransportLost,
    LeaseExpired,
    ResetIdle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportAction {
    StartHandshake,
    MarkOpenReady,
    ThrottleSenderOnly,
    CloseChannelKeepLink,
    DrainChannels,
    EmitTransportClosed,
    ScheduleReconnect,
    ReturnIdle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransportOp {
    SendChannelData,
    OpenMuxChannel,
    ApplyBackpressure,
    InitiateReconnect,
}

// @table:transitions id=zterm_v3_l1_transport_mux.transport_transitions
pub const TRANSPORT_TRANSITIONS: &[TransitionRow<TransportState, TransportEvent, TransportAction>] = &[
    TransitionRow { from: TransportState::Disconnected, on: TransportEvent::DialRequested, to: TransportState::Connecting, action: TransportAction::StartHandshake },
    TransitionRow { from: TransportState::Connecting, on: TransportEvent::MuxAccepted, to: TransportState::Open, action: TransportAction::MarkOpenReady },
    TransitionRow { from: TransportState::Connecting, on: TransportEvent::TransportLost, to: TransportState::Closed, action: TransportAction::EmitTransportClosed },
    TransitionRow { from: TransportState::Connecting, on: TransportEvent::LeaseExpired, to: TransportState::Closed, action: TransportAction::EmitTransportClosed },
    TransitionRow { from: TransportState::Open, on: TransportEvent::OpenCongested, to: TransportState::Open, action: TransportAction::ThrottleSenderOnly },
    TransitionRow { from: TransportState::Open, on: TransportEvent::ChannelClosedPeer, to: TransportState::Open, action: TransportAction::CloseChannelKeepLink },
    TransitionRow { from: TransportState::Open, on: TransportEvent::GracefulDrain, to: TransportState::Draining, action: TransportAction::DrainChannels },
    TransitionRow { from: TransportState::Open, on: TransportEvent::TransportLost, to: TransportState::Closed, action: TransportAction::EmitTransportClosed },
    TransitionRow { from: TransportState::Open, on: TransportEvent::LeaseExpired, to: TransportState::Closed, action: TransportAction::EmitTransportClosed },
    TransitionRow { from: TransportState::Draining, on: TransportEvent::ChannelClosedPeer, to: TransportState::Draining, action: TransportAction::CloseChannelKeepLink },
    TransitionRow { from: TransportState::Draining, on: TransportEvent::TransportLost, to: TransportState::Closed, action: TransportAction::EmitTransportClosed },
    TransitionRow { from: TransportState::Closed, on: TransportEvent::DialRequested, to: TransportState::Connecting, action: TransportAction::ScheduleReconnect },
    TransitionRow { from: TransportState::Closed, on: TransportEvent::ResetIdle, to: TransportState::Disconnected, action: TransportAction::ReturnIdle },
];

// Companion enabled-operations projection for `DEFAULT_TRANSPORT_FSM_POLICY`.
pub const TRANSPORT_ENABLED_OPS: &[EnabledOpRow<TransportState, TransportOp>] = &[
    EnabledOpRow { op: TransportOp::SendChannelData, allowed_states: &[TransportState::Open], disabled_reason: "TRANSPORT_NOT_OPEN" },
    EnabledOpRow { op: TransportOp::OpenMuxChannel, allowed_states: &[TransportState::Open], disabled_reason: "TRANSPORT_NOT_OPEN" },
    EnabledOpRow { op: TransportOp::ApplyBackpressure, allowed_states: &[TransportState::Open, TransportState::Draining], disabled_reason: "NOT_STREAMING" },
    EnabledOpRow { op: TransportOp::InitiateReconnect, allowed_states: &[TransportState::Closed, TransportState::Disconnected], disabled_reason: "HEALTHY_LINK_ACTIVE" },
];

pub const DEFAULT_TRANSPORT_LEASE_POLICY: LeasePolicyTable = LeasePolicyTable {
    ttl_ms: 30_000,
    heartbeat_timeout_ms: 6_000,
    max_missed_beats: 3,
    require_strict_generation: false,
    zero_ttl_expires: true,
};

pub const DEFAULT_TRANSPORT_FSM_POLICY: FsmPolicyTable<
    'static,
    TransportState,
    TransportEvent,
    TransportAction,
    TransportOp,
> = FsmPolicyTable {
    transitions: TRANSPORT_TRANSITIONS,
    ops: TRANSPORT_ENABLED_OPS,
    halt_state: TransportState::Closed,
    block_from_halt: false,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportLifecycleIn {
    pub current_state: TransportState,
    pub event: TransportEvent,
    pub now_mono_ms: u64,
    pub granted_at_ms: u64,
    pub last_beat_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub miss_streak: u8,
    pub active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportLifecycleOut {
    pub next_state: TransportState,
    pub action: TransportAction,
    pub effective_generation: u64,
    pub remaining_ms: u64,
    pub applied: bool,
    pub stale_fenced: bool,
    pub transport_stays_open: bool,
}

const _: () = assert!(core::mem::size_of::<TransportLifecycleIn>() <= 128);
const _: () = assert!(core::mem::size_of::<TransportLifecycleOut>() <= 128);

pub fn step_transport_lifecycle(
    lease_policy: &LeasePolicyTable,
    fsm_policy: &FsmPolicyTable<'_, TransportState, TransportEvent, TransportAction, TransportOp>,
    input: TransportLifecycleIn,
) -> Result<TransportLifecycleOut, &'static str> {
    let fence = eval_lease_fence(
        lease_policy,
        LeaseCheckIn {
            now_mono_ms: input.now_mono_ms,
            granted_at_ms: input.granted_at_ms,
            last_beat_ms: input.last_beat_ms,
            active_generation: input.active_generation,
            caller_generation: input.caller_generation,
            miss_streak: input.miss_streak,
            active: input.active,
        },
    );

    let generation_stale = cmp::lt(input.caller_generation, input.active_generation);
    let allow_tx = logic::and(logic::not(generation_stale), fence.admitted);

    let out = mux::mux2_lazy(
        allow_tx,
        input,
        |req| {
            let tx = step_fsm(fsm_policy, req.current_state, req.event)?;
            Ok(TransportLifecycleOut {
                next_state: tx.to,
                action: tx.action,
                effective_generation: fence.effective_generation,
                remaining_ms: fence.remaining_ms,
                applied: true,
                stale_fenced: false,
                transport_stays_open: cmp::eq(tx.to, TransportState::Open),
            })
        },
        |req| {
            Ok(TransportLifecycleOut {
                next_state: req.current_state,
                action: TransportAction::ReturnIdle,
                effective_generation: fence.effective_generation,
                remaining_ms: fence.remaining_ms,
                applied: false,
                stale_fenced: generation_stale,
                transport_stays_open: cmp::eq(req.current_state, TransportState::Open),
            })
        },
    )?;

    Ok(out)
}

pub fn transport_enabled_ops(
    fsm_policy: &FsmPolicyTable<'_, TransportState, TransportEvent, TransportAction, TransportOp>,
    state: TransportState,
) -> Vec<EnabledOp<TransportOp>> {
    project_enabled_ops(fsm_policy, &state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_req(state: TransportState, event: TransportEvent) -> TransportLifecycleIn {
        TransportLifecycleIn {
            current_state: state,
            event,
            now_mono_ms: 5_000,
            granted_at_ms: 1_000,
            last_beat_ms: 4_500,
            active_generation: 10,
            caller_generation: 10,
            miss_streak: 0,
            active: true,
        }
    }

    #[test]
    fn open_congestion_and_channel_close_keep_physical_transport_open() {
        let congested = step_transport_lifecycle(
            &DEFAULT_TRANSPORT_LEASE_POLICY,
            &DEFAULT_TRANSPORT_FSM_POLICY,
            base_req(TransportState::Open, TransportEvent::OpenCongested),
        )
        .unwrap();
        assert_eq!(congested.next_state, TransportState::Open);
        assert_eq!(congested.action, TransportAction::ThrottleSenderOnly);
        assert!(congested.applied && congested.transport_stays_open);

        let chan_closed = step_transport_lifecycle(
            &DEFAULT_TRANSPORT_LEASE_POLICY,
            &DEFAULT_TRANSPORT_FSM_POLICY,
            base_req(TransportState::Open, TransportEvent::ChannelClosedPeer),
        )
        .unwrap();
        assert_eq!(chan_closed.next_state, TransportState::Open);
        assert_eq!(chan_closed.action, TransportAction::CloseChannelKeepLink);
        assert!(chan_closed.transport_stays_open);

        let open_ops = transport_enabled_ops(&DEFAULT_TRANSPORT_FSM_POLICY, TransportState::Open);
        assert!(open_ops[0].enabled);
        assert!(!open_ops[3].enabled);
    }

    #[test]
    fn stale_generation_callback_is_fenced_without_state_mutation() {
        let mut stale = base_req(TransportState::Open, TransportEvent::TransportLost);
        stale.caller_generation = 9;
        let out = step_transport_lifecycle(
            &DEFAULT_TRANSPORT_LEASE_POLICY,
            &DEFAULT_TRANSPORT_FSM_POLICY,
            stale,
        )
        .unwrap();
        assert!(!out.applied);
        assert!(out.stale_fenced);
        assert_eq!(out.next_state, TransportState::Open);
        assert!(out.transport_stays_open);
        assert_eq!(out.effective_generation, 10);
    }

    #[test]
    fn table_swap_changes_transition_outcome() {
        const ALT_TX: &[TransitionRow<TransportState, TransportEvent, TransportAction>] = &[
            TransitionRow {
                from: TransportState::Open,
                on: TransportEvent::GracefulDrain,
                to: TransportState::Closed,
                action: TransportAction::EmitTransportClosed,
            },
        ];
        let alt_fsm = FsmPolicyTable {
            transitions: ALT_TX,
            ops: TRANSPORT_ENABLED_OPS,
            halt_state: TransportState::Closed,
            block_from_halt: false,
        };
        let out_default = step_transport_lifecycle(
            &DEFAULT_TRANSPORT_LEASE_POLICY,
            &DEFAULT_TRANSPORT_FSM_POLICY,
            base_req(TransportState::Open, TransportEvent::GracefulDrain),
        )
        .unwrap();
        let out_alt = step_transport_lifecycle(
            &DEFAULT_TRANSPORT_LEASE_POLICY,
            &alt_fsm,
            base_req(TransportState::Open, TransportEvent::GracefulDrain),
        )
        .unwrap();
        assert_eq!(out_default.next_state, TransportState::Draining);
        assert_eq!(out_alt.next_state, TransportState::Closed);
    }
}
