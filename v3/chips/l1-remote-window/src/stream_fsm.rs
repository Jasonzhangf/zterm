// @chip:circuit-pure
use pipeline_runtime::operators::{
    flag_lut::{FlagRow, ANY, IS, NOT},
    fsm::{EnabledOp, EnabledOpRow, TransitionRow},
    logic, mux,
};
use zterm_v3_l0::{
    flag_decide::{decide_flag_bus, FlagDecisionPolicy, FlagEvalIn},
    fsm_step::{project_enabled_ops, step_fsm_port, FsmPolicyTable, FsmStepIn},
};

pub const STREAM_FSM_CHIP_ID: &str = "l1.remote_window.stream_fsm";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamPhase {
    Idle = 0,
    Negotiating = 1,
    Capturing = 2,
    Streaming = 3,
    Degraded = 4,
    Paused = 5,
    Closed = 6,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamEvent {
    Start = 1,
    Negotiated = 2,
    FirstFrame = 3,
    PressureSpike = 4,
    Recover = 5,
    Pause = 6,
    Resume = 7,
    Close = 8,
    FatalError = 9,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamAction {
    None = 0,
    SendOffer = 1,
    BindEncoder = 2,
    EmitFrames = 3,
    ThrottleAbr = 4,
    SuspendCapture = 5,
    Teardown = 6,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamOp {
    StartCapture = 1,
    SendInput = 2,
    PauseStream = 3,
    ResumeStream = 4,
    CloseStream = 5,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlotDisposition {
    Reject = 0,
    AcquireNew = 1,
    ReuseActive = 2,
    SwitchEncoder = 3,
    EvictIdle = 4,
}

// @table:transitions id=zterm_v3_l1_remote_window.stream_transitions initial=0 terminal=6
pub const STREAM_TRANSITIONS: &[TransitionRow<u16, u16, u16>] = &[
    TransitionRow { from: StreamPhase::Idle as u16, on: StreamEvent::Start as u16, to: StreamPhase::Negotiating as u16, action: StreamAction::SendOffer as u16 },
    TransitionRow { from: StreamPhase::Negotiating as u16, on: StreamEvent::Negotiated as u16, to: StreamPhase::Capturing as u16, action: StreamAction::BindEncoder as u16 },
    TransitionRow { from: StreamPhase::Negotiating as u16, on: StreamEvent::FatalError as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
    TransitionRow { from: StreamPhase::Capturing as u16, on: StreamEvent::FirstFrame as u16, to: StreamPhase::Streaming as u16, action: StreamAction::EmitFrames as u16 },
    TransitionRow { from: StreamPhase::Capturing as u16, on: StreamEvent::FatalError as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
    TransitionRow { from: StreamPhase::Streaming as u16, on: StreamEvent::PressureSpike as u16, to: StreamPhase::Degraded as u16, action: StreamAction::ThrottleAbr as u16 },
    TransitionRow { from: StreamPhase::Streaming as u16, on: StreamEvent::Pause as u16, to: StreamPhase::Paused as u16, action: StreamAction::SuspendCapture as u16 },
    TransitionRow { from: StreamPhase::Streaming as u16, on: StreamEvent::Close as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
    TransitionRow { from: StreamPhase::Streaming as u16, on: StreamEvent::FatalError as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
    TransitionRow { from: StreamPhase::Degraded as u16, on: StreamEvent::Recover as u16, to: StreamPhase::Streaming as u16, action: StreamAction::EmitFrames as u16 },
    TransitionRow { from: StreamPhase::Degraded as u16, on: StreamEvent::Pause as u16, to: StreamPhase::Paused as u16, action: StreamAction::SuspendCapture as u16 },
    TransitionRow { from: StreamPhase::Degraded as u16, on: StreamEvent::Close as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
    TransitionRow { from: StreamPhase::Degraded as u16, on: StreamEvent::FatalError as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
    TransitionRow { from: StreamPhase::Paused as u16, on: StreamEvent::Resume as u16, to: StreamPhase::Capturing as u16, action: StreamAction::BindEncoder as u16 },
    TransitionRow { from: StreamPhase::Paused as u16, on: StreamEvent::Close as u16, to: StreamPhase::Closed as u16, action: StreamAction::Teardown as u16 },
];

// Enabled-operations projection paired with `zterm_v3_l1_remote_window.stream_transitions`
// (typed `EnabledOpRow` table; `chip-netlist` transition schema requires `from`/`on`/`to`).
pub const STREAM_ENABLED_OPS: &[EnabledOpRow<u16, u16>] = &[
    EnabledOpRow {
        op: StreamOp::StartCapture as u16,
        allowed_states: &[StreamPhase::Idle as u16],
        disabled_reason: "STREAM_ALREADY_ACTIVE",
    },
    EnabledOpRow {
        op: StreamOp::SendInput as u16,
        allowed_states: &[StreamPhase::Streaming as u16, StreamPhase::Degraded as u16],
        disabled_reason: "STREAM_NOT_INTERACTIVE",
    },
    EnabledOpRow {
        op: StreamOp::PauseStream as u16,
        allowed_states: &[StreamPhase::Streaming as u16, StreamPhase::Degraded as u16],
        disabled_reason: "STREAM_NOT_RUNNING",
    },
    EnabledOpRow {
        op: StreamOp::ResumeStream as u16,
        allowed_states: &[StreamPhase::Paused as u16],
        disabled_reason: "STREAM_NOT_PAUSED",
    },
    EnabledOpRow {
        op: StreamOp::CloseStream as u16,
        allowed_states: &[
            StreamPhase::Negotiating as u16,
            StreamPhase::Capturing as u16,
            StreamPhase::Streaming as u16,
            StreamPhase::Degraded as u16,
            StreamPhase::Paused as u16,
        ],
        disabled_reason: "STREAM_ALREADY_CLOSED",
    },
];

// Facts: [slot_occupied, target_matches, encoder_ready, transport_ok, pressure_high, exclusive, allow_evict, input_held]
// @table:decisions id=zterm_v3_l1_remote_window.stage_slot_decisions hit=unique
pub const STAGE_SLOT_DECISIONS: &[FlagRow<u16, 8>] = &[
    FlagRow { when: [ANY, ANY, ANY, NOT, ANY, ANY, ANY, ANY], out: SlotDisposition::Reject as u16 },
    FlagRow { when: [NOT, ANY, ANY, IS, ANY, ANY, ANY, ANY], out: SlotDisposition::AcquireNew as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT, ANY, ANY, ANY], out: SlotDisposition::ReuseActive as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS, ANY, ANY, ANY], out: SlotDisposition::SwitchEncoder as u16 },
    FlagRow { when: [IS, IS, NOT, IS, ANY, ANY, ANY, ANY], out: SlotDisposition::SwitchEncoder as u16 },
    FlagRow { when: [IS, NOT, ANY, IS, ANY, IS, IS, NOT], out: SlotDisposition::EvictIdle as u16 },
    FlagRow { when: [IS, NOT, ANY, IS, ANY, IS, IS, IS], out: SlotDisposition::Reject as u16 },
    FlagRow { when: [IS, NOT, ANY, IS, ANY, IS, NOT, ANY], out: SlotDisposition::Reject as u16 },
    FlagRow { when: [IS, NOT, ANY, IS, ANY, NOT, ANY, ANY], out: SlotDisposition::AcquireNew as u16 },
];

#[derive(Debug, Clone, Copy)]
pub struct StreamLifecyclePolicy<'a> {
    pub fsm: FsmPolicyTable<'a, u16, u16, u16, u16>,
    pub slot_policy: FlagDecisionPolicy<'a, u16, 8>,
    pub encoder_reset_on_teardown: bool,
}

pub const DEFAULT_STREAM_LIFECYCLE_POLICY: StreamLifecyclePolicy<'static> = StreamLifecyclePolicy {
    fsm: FsmPolicyTable {
        transitions: STREAM_TRANSITIONS,
        ops: STREAM_ENABLED_OPS,
        halt_state: StreamPhase::Closed as u16,
        block_from_halt: true,
    },
    slot_policy: FlagDecisionPolicy {
        rows: STAGE_SLOT_DECISIONS,
        required_mask: 0,
        enforce_mask: false,
        deny_on_empty_mask: false,
    },
    encoder_reset_on_teardown: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamLifecycleIn {
    pub phase: u16,
    pub event: u16,
    pub seq: u64,
    pub slot_facts: [bool; 8],
    pub stream_token: u64,
    pub allow_step: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamLifecycleOut {
    pub next_phase: u16,
    pub action: u16,
    pub next_seq: u64,
    pub slot_disposition: u16,
    pub stream_token: u64,
    pub input_enabled: bool,
    pub encoder_reset_required: bool,
}

const _: () = assert!(core::mem::size_of::<StreamLifecycleIn>() <= 128);
const _: () = assert!(core::mem::size_of::<StreamLifecycleOut>() <= 128);

pub fn step_stream_lifecycle(
    policy: &StreamLifecyclePolicy<'_>,
    input: StreamLifecycleIn,
) -> Result<StreamLifecycleOut, &'static str> {
    let fsm_out = step_fsm_port(
        &policy.fsm,
        FsmStepIn {
            current_state: input.phase,
            event_code: input.event,
            seq: input.seq,
            allow_step: input.allow_step,
        },
    )?;
    let slot_out = decide_flag_bus(
        &policy.slot_policy,
        FlagEvalIn {
            facts: input.slot_facts,
            context_id: input.stream_token,
            mask_override: 0,
        },
    )
    .map_err(|_| "STAGE_SLOT_RULE_ERROR")?;
    let is_streaming = fsm_out.next_state == StreamPhase::Streaming as u16;
    let is_degraded = fsm_out.next_state == StreamPhase::Degraded as u16;
    let input_enabled = logic::or(is_streaming, is_degraded);
    let teardown = fsm_out.action_code == StreamAction::Teardown as u16;
    let encoder_reset_required = mux::mux2(
        teardown,
        policy.encoder_reset_on_teardown,
        slot_out.verdict == SlotDisposition::SwitchEncoder as u16,
    );
    Ok(StreamLifecycleOut {
        next_phase: fsm_out.next_state,
        action: fsm_out.action_code,
        next_seq: fsm_out.seq,
        slot_disposition: slot_out.verdict,
        stream_token: slot_out.context_id,
        input_enabled,
        encoder_reset_required,
    })
}

pub fn project_stream_ops(policy: &StreamLifecyclePolicy<'_>, phase: u16) -> Vec<EnabledOp<u16>> {
    project_enabled_ops(&policy.fsm, &phase)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_lifecycle_transitions_and_halt_enforcement() {
        let req = StreamLifecycleIn {
            phase: StreamPhase::Streaming as u16,
            event: StreamEvent::PressureSpike as u16,
            seq: 10,
            slot_facts: [true, true, true, true, true, true, false, false],
            stream_token: 99,
            allow_step: true,
        };
        let out = step_stream_lifecycle(&DEFAULT_STREAM_LIFECYCLE_POLICY, req).unwrap();
        assert_eq!(out.next_phase, StreamPhase::Degraded as u16);
        assert_eq!(out.action, StreamAction::ThrottleAbr as u16);
        assert_eq!(out.slot_disposition, SlotDisposition::SwitchEncoder as u16);
        assert!(out.input_enabled);
        assert!(out.encoder_reset_required);

        let closed_err = step_stream_lifecycle(
            &DEFAULT_STREAM_LIFECYCLE_POLICY,
            StreamLifecycleIn {
                phase: StreamPhase::Closed as u16,
                event: StreamEvent::Start as u16,
                ..req
            },
        );
        assert_eq!(closed_err.unwrap_err(), "FSM_STATE_HALTED");
        assert!(!project_stream_ops(&DEFAULT_STREAM_LIFECYCLE_POLICY, StreamPhase::Idle as u16)[1].enabled);
    }

    #[test]
    fn table_swap_mutates_slot_disposition_and_fsm_action() {
        const ALT_TX: &[TransitionRow<u16, u16, u16>] = &[TransitionRow {
            from: StreamPhase::Streaming as u16,
            on: StreamEvent::PressureSpike as u16,
            to: StreamPhase::Paused as u16,
            action: StreamAction::SuspendCapture as u16,
        }];
        const ALT_SLOTS: &[FlagRow<u16, 8>] = &[
            FlagRow { when: [IS, IS, IS, IS, IS, ANY, ANY, ANY], out: SlotDisposition::Reject as u16 },
        ];
        let alt_policy = StreamLifecyclePolicy {
            fsm: FsmPolicyTable {
                transitions: ALT_TX,
                ..DEFAULT_STREAM_LIFECYCLE_POLICY.fsm
            },
            slot_policy: FlagDecisionPolicy {
                rows: ALT_SLOTS,
                ..DEFAULT_STREAM_LIFECYCLE_POLICY.slot_policy
            },
            encoder_reset_on_teardown: false,
        };
        let req = StreamLifecycleIn {
            phase: StreamPhase::Streaming as u16,
            event: StreamEvent::PressureSpike as u16,
            seq: 3,
            slot_facts: [true, true, true, true, true, false, false, false],
            stream_token: 42,
            allow_step: true,
        };
        let default_out = step_stream_lifecycle(&DEFAULT_STREAM_LIFECYCLE_POLICY, req).unwrap();
        let alt_out = step_stream_lifecycle(&alt_policy, req).unwrap();
        assert_eq!(default_out.next_phase, StreamPhase::Degraded as u16);
        assert_eq!(alt_out.next_phase, StreamPhase::Paused as u16);
        assert_eq!(alt_out.slot_disposition, SlotDisposition::Reject as u16);
        assert!(!alt_out.input_enabled);
    }
}
