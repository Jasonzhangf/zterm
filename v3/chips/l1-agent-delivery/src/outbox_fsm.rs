// @chip:circuit-pure
//! Transactional Outbox delivery FSM (`received -> delivered -> consumed` + `resultUnknown`)
//! composed on `l0.fsm_step` and `l0.flag_decide`.

use pipeline_runtime::operators::{
    flag_lut::{FlagRow, ANY, IS, NOT},
    fsm::{EnabledOp, EnabledOpRow, TransitionRow},
    logic, mux,
};
use zterm_v3_l0::{
    flag_decide::{decide_flag_bus, FlagDecisionPolicy, FlagEvalIn, FlagEvalOut},
    fsm_step::{project_enabled_ops, step_fsm_port, FsmPolicyTable, FsmStepIn, FsmStepOut},
};

pub const L1_OUTBOX_FSM_CHIP_ID: &str = "l1.agent_delivery.outbox_fsm";

pub const DISPATCH_DENY: u16 = 0;
pub const DISPATCH_NOW: u16 = 1;
pub const DISPATCH_HOLD_UNKNOWN: u16 = 2;
pub const DISPATCH_QUARANTINE_DLQ: u16 = 3;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryState {
    Received = 0,
    Delivered = 1,
    Consumed = 2,
    ResultUnknown = 3,
    DeadLetter = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryEvent {
    DispatchAck = 0,
    ConsumeAck = 1,
    TransportAmbiguous = 2,
    ReconcileDelivered = 3,
    ReconcileConsumed = 4,
    QuarantineDlq = 5,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryAction {
    PersistOutbox = 0,
    MarkDelivered = 1,
    MarkConsumed = 2,
    AwaitReconcile = 3,
    MoveToDlq = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeliveryOp {
    Dispatch = 0,
    ConfirmConsume = 1,
    Reconcile = 2,
    InspectDlq = 3,
}

// @table:transitions id=l1_agent_delivery.outbox_transitions initial=0 terminal=2,4
pub const DEFAULT_OUTBOX_TRANSITIONS: &[TransitionRow<u16, u16, u16>] = &[
    TransitionRow {
        from: DeliveryState::Received as u16,
        on: DeliveryEvent::DispatchAck as u16,
        to: DeliveryState::Delivered as u16,
        action: DeliveryAction::MarkDelivered as u16,
    },
    TransitionRow {
        from: DeliveryState::Received as u16,
        on: DeliveryEvent::TransportAmbiguous as u16,
        to: DeliveryState::ResultUnknown as u16,
        action: DeliveryAction::AwaitReconcile as u16,
    },
    TransitionRow {
        from: DeliveryState::Received as u16,
        on: DeliveryEvent::QuarantineDlq as u16,
        to: DeliveryState::DeadLetter as u16,
        action: DeliveryAction::MoveToDlq as u16,
    },
    TransitionRow {
        from: DeliveryState::Delivered as u16,
        on: DeliveryEvent::ConsumeAck as u16,
        to: DeliveryState::Consumed as u16,
        action: DeliveryAction::MarkConsumed as u16,
    },
    TransitionRow {
        from: DeliveryState::Delivered as u16,
        on: DeliveryEvent::QuarantineDlq as u16,
        to: DeliveryState::DeadLetter as u16,
        action: DeliveryAction::MoveToDlq as u16,
    },
    TransitionRow {
        from: DeliveryState::ResultUnknown as u16,
        on: DeliveryEvent::ReconcileDelivered as u16,
        to: DeliveryState::Delivered as u16,
        action: DeliveryAction::MarkDelivered as u16,
    },
    TransitionRow {
        from: DeliveryState::ResultUnknown as u16,
        on: DeliveryEvent::ReconcileConsumed as u16,
        to: DeliveryState::Consumed as u16,
        action: DeliveryAction::MarkConsumed as u16,
    },
    TransitionRow {
        from: DeliveryState::ResultUnknown as u16,
        on: DeliveryEvent::QuarantineDlq as u16,
        to: DeliveryState::DeadLetter as u16,
        action: DeliveryAction::MoveToDlq as u16,
    },
];

// Enabled-operations projection paired with `l1_agent_delivery.outbox_transitions`
// (typed `EnabledOpRow` table; schema requires `from`/`on`/`to` for transition parser).
pub const DEFAULT_OUTBOX_OPS: &[EnabledOpRow<u16, u16>] = &[
    EnabledOpRow {
        op: DeliveryOp::Dispatch as u16,
        allowed_states: &[DeliveryState::Received as u16],
        disabled_reason: "OUTBOX_NOT_DISPATCHABLE",
    },
    EnabledOpRow {
        op: DeliveryOp::ConfirmConsume as u16,
        allowed_states: &[DeliveryState::Delivered as u16],
        disabled_reason: "OUTBOX_NOT_DELIVERED",
    },
    EnabledOpRow {
        op: DeliveryOp::Reconcile as u16,
        allowed_states: &[DeliveryState::ResultUnknown as u16],
        disabled_reason: "OUTBOX_NOT_AMBIGUOUS",
    },
    EnabledOpRow {
        op: DeliveryOp::InspectDlq as u16,
        allowed_states: &[DeliveryState::DeadLetter as u16],
        disabled_reason: "OUTBOX_NOT_IN_DLQ",
    },
];

// @table:decisions id=l1_agent_delivery.dispatch_gate hit=unique
// Wire order: [persisted, has_idempotency_key, target_ready, poison_flagged, is_ambiguous, reserved...]
pub const DEFAULT_DISPATCH_FLAG_ROWS: &[FlagRow<u16, 8>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: DISPATCH_DENY },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY, ANY, ANY, ANY], out: DISPATCH_DENY },
    FlagRow { when: [IS, IS, ANY, IS, ANY, ANY, ANY, ANY], out: DISPATCH_QUARANTINE_DLQ },
    FlagRow { when: [IS, IS, ANY, NOT, IS, ANY, ANY, ANY], out: DISPATCH_HOLD_UNKNOWN },
    FlagRow { when: [IS, IS, NOT, NOT, NOT, ANY, ANY, ANY], out: DISPATCH_DENY },
    FlagRow { when: [IS, IS, IS, NOT, NOT, ANY, ANY, ANY], out: DISPATCH_NOW },
];

#[derive(Debug, Clone, Copy)]
pub struct OutboxPolicyTable<'a> {
    pub fsm: FsmPolicyTable<'a, u16, u16, u16, u16>,
    pub dispatch_gate: FlagDecisionPolicy<'a, u16, 8>,
    pub require_persisted_before_dispatch: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutboxStepIn {
    pub current_state: u16,
    pub event_code: u16,
    pub revision: u64,
    pub persisted_on_disk: bool,
    pub has_idempotency_key: bool,
    pub allow_transition: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutboxStepOut {
    pub transition: FsmStepOut,
    pub dispatch_verdict: u16,
    pub persisted_verified: bool,
}

const _: () = assert!(core::mem::size_of::<OutboxStepIn>() <= 128);
const _: () = assert!(core::mem::size_of::<OutboxStepOut>() <= 128);

pub fn eval_dispatch_eligibility(
    policy: &OutboxPolicyTable<'_>,
    facts: [bool; 8],
    delivery_hash: u64,
) -> Result<FlagEvalOut, String> {
    decide_flag_bus(
        &policy.dispatch_gate,
        FlagEvalIn {
            facts,
            context_id: delivery_hash,
            mask_override: 0,
        },
    )
}

pub fn step_outbox_delivery(
    policy: &OutboxPolicyTable<'_>,
    input: OutboxStepIn,
) -> Result<OutboxStepOut, &'static str> {
    let persisted_verified = logic::implies(
        policy.require_persisted_before_dispatch,
        input.persisted_on_disk,
    );
    mux::require(persisted_verified, "OUTBOX_PERSIST_REQUIRED")?;
    let gate_ok = logic::and(persisted_verified, input.has_idempotency_key);
    mux::require(gate_ok, "OUTBOX_IDEMPOTENCY_KEY_REQUIRED")?;
    let transition = step_fsm_port(
        &policy.fsm,
        FsmStepIn {
            current_state: input.current_state,
            event_code: input.event_code,
            seq: input.revision,
            allow_step: input.allow_transition,
        },
    )?;
    let dispatch_verdict = mux::mux2(
        transition.next_state == DeliveryState::DeadLetter as u16,
        DISPATCH_QUARANTINE_DLQ,
        mux::mux2(
            transition.next_state == DeliveryState::ResultUnknown as u16,
            DISPATCH_HOLD_UNKNOWN,
            DISPATCH_NOW,
        ),
    );
    Ok(OutboxStepOut {
        transition,
        dispatch_verdict,
        persisted_verified,
    })
}

pub fn list_outbox_enabled_ops(
    policy: &OutboxPolicyTable<'_>,
    state: u16,
) -> Vec<EnabledOp<u16>> {
    project_enabled_ops(&policy.fsm, &state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_policy() -> OutboxPolicyTable<'static> {
        OutboxPolicyTable {
            fsm: FsmPolicyTable {
                transitions: DEFAULT_OUTBOX_TRANSITIONS,
                ops: DEFAULT_OUTBOX_OPS,
                halt_state: DeliveryState::DeadLetter as u16,
                block_from_halt: true,
            },
            dispatch_gate: FlagDecisionPolicy {
                rows: DEFAULT_DISPATCH_FLAG_ROWS,
                required_mask: 0,
                enforce_mask: false,
                deny_on_empty_mask: false,
            },
            require_persisted_before_dispatch: true,
        }
    }

    #[test]
    fn outbox_lifecycle_covers_delivered_consumed_and_result_unknown() {
        let pol = base_policy();
        let delivered = step_outbox_delivery(
            &pol,
            OutboxStepIn {
                current_state: DeliveryState::Received as u16,
                event_code: DeliveryEvent::DispatchAck as u16,
                revision: 1,
                persisted_on_disk: true,
                has_idempotency_key: true,
                allow_transition: true,
            },
        )
        .unwrap();
        assert_eq!(delivered.transition.next_state, DeliveryState::Delivered as u16);
        assert_eq!(delivered.transition.seq, 2);

        let consumed = step_outbox_delivery(
            &pol,
            OutboxStepIn {
                current_state: delivered.transition.next_state,
                event_code: DeliveryEvent::ConsumeAck as u16,
                revision: delivered.transition.seq,
                persisted_on_disk: true,
                has_idempotency_key: true,
                allow_transition: true,
            },
        )
        .unwrap();
        assert_eq!(consumed.transition.next_state, DeliveryState::Consumed as u16);

        let unknown = step_outbox_delivery(
            &pol,
            OutboxStepIn {
                current_state: DeliveryState::Received as u16,
                event_code: DeliveryEvent::TransportAmbiguous as u16,
                revision: 10,
                persisted_on_disk: true,
                has_idempotency_key: true,
                allow_transition: true,
            },
        )
        .unwrap();
        assert_eq!(unknown.transition.next_state, DeliveryState::ResultUnknown as u16);
        assert_eq!(unknown.dispatch_verdict, DISPATCH_HOLD_UNKNOWN);

        let ops = list_outbox_enabled_ops(&pol, DeliveryState::ResultUnknown as u16);
        assert!(ops.iter().find(|o| o.op == DeliveryOp::Reconcile as u16).unwrap().enabled);
        assert!(!ops.iter().find(|o| o.op == DeliveryOp::Dispatch as u16).unwrap().enabled);
    }

    #[test]
    fn outbox_refuses_unpersisted_dispatch_and_halted_dlq() {
        let pol = base_policy();
        let err = step_outbox_delivery(
            &pol,
            OutboxStepIn {
                current_state: DeliveryState::Received as u16,
                event_code: DeliveryEvent::DispatchAck as u16,
                revision: 1,
                persisted_on_disk: false,
                has_idempotency_key: true,
                allow_transition: true,
            },
        )
        .unwrap_err();
        assert_eq!(err, "OUTBOX_PERSIST_REQUIRED");

        let dlq_err = step_outbox_delivery(
            &pol,
            OutboxStepIn {
                current_state: DeliveryState::DeadLetter as u16,
                event_code: DeliveryEvent::ReconcileDelivered as u16,
                revision: 5,
                persisted_on_disk: true,
                has_idempotency_key: true,
                allow_transition: true,
            },
        )
        .unwrap_err();
        assert_eq!(dlq_err, "FSM_STATE_HALTED");
    }

    #[test]
    fn table_swap_mutates_outbox_target_and_dispatch_verdict() {
        const ALT_TX: &[TransitionRow<u16, u16, u16>] = &[TransitionRow {
            from: DeliveryState::Received as u16,
            on: DeliveryEvent::DispatchAck as u16,
            to: DeliveryState::ResultUnknown as u16,
            action: DeliveryAction::AwaitReconcile as u16,
        }];
        const ALT_FLAGS: &[FlagRow<u16, 8>] = &[FlagRow {
            when: [IS, IS, IS, NOT, NOT, ANY, ANY, ANY],
            out: DISPATCH_HOLD_UNKNOWN,
        }];
        let pol_a = base_policy();
        let pol_b = OutboxPolicyTable {
            fsm: FsmPolicyTable {
                transitions: ALT_TX,
                ..pol_a.fsm
            },
            dispatch_gate: FlagDecisionPolicy {
                rows: ALT_FLAGS,
                ..pol_a.dispatch_gate
            },
            require_persisted_before_dispatch: false,
        };
        let facts = [true, true, true, false, false, false, false, false];
        assert_eq!(eval_dispatch_eligibility(&pol_a, facts, 9).unwrap().verdict, DISPATCH_NOW);
        assert_eq!(eval_dispatch_eligibility(&pol_b, facts, 9).unwrap().verdict, DISPATCH_HOLD_UNKNOWN);

        let step_b = step_outbox_delivery(
            &pol_b,
            OutboxStepIn {
                current_state: DeliveryState::Received as u16,
                event_code: DeliveryEvent::DispatchAck as u16,
                revision: 3,
                persisted_on_disk: false,
                has_idempotency_key: true,
                allow_transition: true,
            },
        )
        .unwrap();
        assert_eq!(step_b.transition.next_state, DeliveryState::ResultUnknown as u16);
    }
}
