// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    fsm::{EnabledOp, EnabledOpRow, TransitionRow},
    logic, mux,
};
use zterm_v3_l0::fsm_step::{project_enabled_ops, step_fsm_port, FsmPolicyTable, FsmStepIn};

pub const TRANSFER_FSM_CHIP_ID: &str = "l1.file_hub.transfer_fsm";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferState {
    Idle = 0,
    Opening = 1,
    Transferring = 2,
    Verifying = 3,
    Completed = 4,
    Failed = 5,
    Cancelled = 6,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferEvent {
    Begin = 1,
    Opened = 2,
    ChunkAck = 3,
    FinalizeRequested = 4,
    ProofVerified = 5,
    ProofMismatch = 6,
    Abort = 7,
    Retry = 8,
    Cancel = 9,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferAction {
    None = 0,
    AllocateTarget = 1,
    SendChunks = 2,
    RunProofCheck = 3,
    CommitArtifact = 4,
    QuarantineMismatch = 5,
    CleanupTemp = 6,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferOp {
    Start = 1,
    WriteChunk = 2,
    Finalize = 3,
    Cancel = 4,
    Retry = 5,
}

// @table:transitions id=zterm_v3_l1_file_hub.transfer_transitions initial=0 terminal=4,6
pub const TRANSFER_TRANSITIONS: &[TransitionRow<u16, u16, u16>] = &[
    TransitionRow { from: TransferState::Idle as u16, on: TransferEvent::Begin as u16, to: TransferState::Opening as u16, action: TransferAction::AllocateTarget as u16 },
    TransitionRow { from: TransferState::Opening as u16, on: TransferEvent::Opened as u16, to: TransferState::Transferring as u16, action: TransferAction::SendChunks as u16 },
    TransitionRow { from: TransferState::Opening as u16, on: TransferEvent::Abort as u16, to: TransferState::Failed as u16, action: TransferAction::CleanupTemp as u16 },
    TransitionRow { from: TransferState::Opening as u16, on: TransferEvent::Cancel as u16, to: TransferState::Cancelled as u16, action: TransferAction::CleanupTemp as u16 },
    TransitionRow { from: TransferState::Transferring as u16, on: TransferEvent::ChunkAck as u16, to: TransferState::Transferring as u16, action: TransferAction::SendChunks as u16 },
    TransitionRow { from: TransferState::Transferring as u16, on: TransferEvent::FinalizeRequested as u16, to: TransferState::Verifying as u16, action: TransferAction::RunProofCheck as u16 },
    TransitionRow { from: TransferState::Transferring as u16, on: TransferEvent::Abort as u16, to: TransferState::Failed as u16, action: TransferAction::CleanupTemp as u16 },
    TransitionRow { from: TransferState::Transferring as u16, on: TransferEvent::Cancel as u16, to: TransferState::Cancelled as u16, action: TransferAction::CleanupTemp as u16 },
    TransitionRow { from: TransferState::Verifying as u16, on: TransferEvent::ProofVerified as u16, to: TransferState::Completed as u16, action: TransferAction::CommitArtifact as u16 },
    TransitionRow { from: TransferState::Verifying as u16, on: TransferEvent::ProofMismatch as u16, to: TransferState::Failed as u16, action: TransferAction::QuarantineMismatch as u16 },
    TransitionRow { from: TransferState::Verifying as u16, on: TransferEvent::Abort as u16, to: TransferState::Failed as u16, action: TransferAction::CleanupTemp as u16 },
    TransitionRow { from: TransferState::Failed as u16, on: TransferEvent::Retry as u16, to: TransferState::Opening as u16, action: TransferAction::AllocateTarget as u16 },
    TransitionRow { from: TransferState::Failed as u16, on: TransferEvent::Cancel as u16, to: TransferState::Cancelled as u16, action: TransferAction::CleanupTemp as u16 },
];

// Enabled-operations projection paired with `zterm_v3_l1_file_hub.transfer_transitions`
// (typed `EnabledOpRow` table; `chip-netlist` transition schema requires `from`/`on`/`to`).
pub const TRANSFER_ENABLED_OPS: &[EnabledOpRow<u16, u16>] = &[
    EnabledOpRow {
        op: TransferOp::Start as u16,
        allowed_states: &[TransferState::Idle as u16],
        disabled_reason: "TRANSFER_ALREADY_STARTED",
    },
    EnabledOpRow {
        op: TransferOp::WriteChunk as u16,
        allowed_states: &[TransferState::Transferring as u16],
        disabled_reason: "TRANSFER_NOT_ACTIVE",
    },
    EnabledOpRow {
        op: TransferOp::Finalize as u16,
        allowed_states: &[TransferState::Transferring as u16, TransferState::Verifying as u16],
        disabled_reason: "TRANSFER_NOT_FINALIZABLE",
    },
    EnabledOpRow {
        op: TransferOp::Cancel as u16,
        allowed_states: &[
            TransferState::Opening as u16,
            TransferState::Transferring as u16,
            TransferState::Failed as u16,
        ],
        disabled_reason: "TRANSFER_TERMINAL",
    },
    EnabledOpRow {
        op: TransferOp::Retry as u16,
        allowed_states: &[TransferState::Failed as u16],
        disabled_reason: "TRANSFER_NOT_FAILED",
    },
];

#[derive(Debug, Clone, Copy)]
pub struct TransferLifecyclePolicy<'a> {
    pub fsm: FsmPolicyTable<'a, u16, u16, u16, u16>,
    pub require_chunk_count_match: bool,
    pub require_byte_total_match: bool,
    pub require_stat_match: bool,
}

pub const DEFAULT_TRANSFER_LIFECYCLE_POLICY: TransferLifecyclePolicy<'static> =
    TransferLifecyclePolicy {
        fsm: FsmPolicyTable {
            transitions: TRANSFER_TRANSITIONS,
            ops: TRANSFER_ENABLED_OPS,
            halt_state: TransferState::Cancelled as u16,
            block_from_halt: true,
        },
        require_chunk_count_match: true,
        require_byte_total_match: true,
        require_stat_match: true,
    };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferStepIn {
    pub state: u16,
    pub event: u16,
    pub seq: u64,
    pub expected_chunks: u32,
    pub received_chunks: u32,
    pub expected_bytes: u64,
    pub received_bytes: u64,
    pub stat_size_bytes: u64,
    pub stat_present: bool,
    pub allow_step: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferStepOut {
    pub prev_state: u16,
    pub next_state: u16,
    pub action: u16,
    pub next_seq: u64,
    pub proof_ok: bool,
    pub chunk_count_ok: bool,
    pub byte_total_ok: bool,
    pub stat_ok: bool,
}

const _: () = assert!(core::mem::size_of::<TransferStepIn>() <= 128);
const _: () = assert!(core::mem::size_of::<TransferStepOut>() <= 128);

pub fn step_transfer_lifecycle(
    policy: &TransferLifecyclePolicy<'_>,
    input: TransferStepIn,
) -> Result<TransferStepOut, &'static str> {
    let chunk_count_ok = logic::implies(
        policy.require_chunk_count_match,
        cmp::eq(input.received_chunks, input.expected_chunks),
    );
    let byte_total_ok = logic::implies(
        policy.require_byte_total_match,
        cmp::eq(input.received_bytes, input.expected_bytes),
    );
    let stat_ok = logic::implies(
        policy.require_stat_match,
        logic::and(
            input.stat_present,
            cmp::eq(input.stat_size_bytes, input.expected_bytes),
        ),
    );
    let proof_ok = logic::and3(chunk_count_ok, byte_total_ok, stat_ok);
    let is_verify_event = cmp::eq(input.event, TransferEvent::ProofVerified as u16);
    let effective_event = mux::mux2(
        logic::and(is_verify_event, logic::not(proof_ok)),
        TransferEvent::ProofMismatch as u16,
        input.event,
    );
    let out = step_fsm_port(
        &policy.fsm,
        FsmStepIn {
            current_state: input.state,
            event_code: effective_event,
            seq: input.seq,
            allow_step: input.allow_step,
        },
    )?;
    Ok(TransferStepOut {
        prev_state: out.prev_state,
        next_state: out.next_state,
        action: out.action_code,
        next_seq: out.seq,
        proof_ok,
        chunk_count_ok,
        byte_total_ok,
        stat_ok,
    })
}

pub fn project_transfer_ops(policy: &TransferLifecyclePolicy<'_>, state: u16) -> Vec<EnabledOp<u16>> {
    project_enabled_ops(&policy.fsm, &state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completion_requires_exact_chunk_count_bytes_and_stat_match() {
        let valid = TransferStepIn {
            state: TransferState::Verifying as u16,
            event: TransferEvent::ProofVerified as u16,
            seq: 5,
            expected_chunks: 4,
            received_chunks: 4,
            expected_bytes: 60_000,
            received_bytes: 60_000,
            stat_size_bytes: 60_000,
            stat_present: true,
            allow_step: true,
        };
        let ok = step_transfer_lifecycle(&DEFAULT_TRANSFER_LIFECYCLE_POLICY, valid).unwrap();
        assert_eq!(ok.next_state, TransferState::Completed as u16);
        assert_eq!(ok.action, TransferAction::CommitArtifact as u16);
        assert!(ok.proof_ok);

        let bad_stat = step_transfer_lifecycle(
            &DEFAULT_TRANSFER_LIFECYCLE_POLICY,
            TransferStepIn {
                stat_size_bytes: 59_999,
                ..valid
            },
        )
        .unwrap();
        assert_eq!(bad_stat.next_state, TransferState::Failed as u16);
        assert_eq!(bad_stat.action, TransferAction::QuarantineMismatch as u16);
        assert!(!bad_stat.proof_ok && !bad_stat.stat_ok);

        let bad_chunks = step_transfer_lifecycle(
            &DEFAULT_TRANSFER_LIFECYCLE_POLICY,
            TransferStepIn {
                received_chunks: 3,
                ..valid
            },
        )
        .unwrap();
        assert_eq!(bad_chunks.next_state, TransferState::Failed as u16);
        assert!(!bad_chunks.chunk_count_ok);
    }

    #[test]
    fn table_swap_mutates_halt_state_and_proof_gate() {
        let relaxed = TransferLifecyclePolicy {
            fsm: FsmPolicyTable {
                halt_state: TransferState::Completed as u16,
                ..DEFAULT_TRANSFER_LIFECYCLE_POLICY.fsm
            },
            require_chunk_count_match: false,
            require_byte_total_match: true,
            require_stat_match: false,
        };
        let req = TransferStepIn {
            state: TransferState::Verifying as u16,
            event: TransferEvent::ProofVerified as u16,
            seq: 2,
            expected_chunks: 4,
            received_chunks: 3,
            expected_bytes: 1_024,
            received_bytes: 1_024,
            stat_size_bytes: 0,
            stat_present: false,
            allow_step: true,
        };
        let default_out = step_transfer_lifecycle(&DEFAULT_TRANSFER_LIFECYCLE_POLICY, req).unwrap();
        let relaxed_out = step_transfer_lifecycle(&relaxed, req).unwrap();
        assert_eq!(default_out.next_state, TransferState::Failed as u16);
        assert_eq!(relaxed_out.next_state, TransferState::Completed as u16);
        assert!(project_transfer_ops(&relaxed, TransferState::Failed as u16)[4].enabled);
    }
}
