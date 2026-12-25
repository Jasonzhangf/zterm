// @chip:circuit-pure
//! Pure policy circuit for remote Computer Use admission, 30-minute human mouse/keyboard
//! idle detection, write-gate lease epoch verification, and approval outcome mapping.

include!("generated/computer_use_policy_tables.rs");
use pipeline_runtime::operators::{cmp, mux};

pub const DEFAULT_HUMAN_IDLE_THRESHOLD_SECS: u64 = 1800;
pub const DEFAULT_CU_LEASE_TTL_MS: u64 = 120_000;
pub const DEFAULT_CU_PROMPT_TIMEOUT_SECS: u32 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnattendedCuPolicy {
    AllowSilent = 0,
    AllowReadOnly = 1,
    RequirePrompt = 2,
    Deny = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CuRequestedMode {
    ReadOnly = 0,
    Control = 1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CuAdmissionDecision {
    AllowSilent,
    AllowReadOnly,
    PromptUser,
    Deny,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CuOwnershipState {
    HumanActive,
    TakeoverRequested,
    AgentControlled,
    AgentHandedOff,
    HumanReclaimed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CuApprovalOutcome {
    Deny = 0,
    AllowControl = 1,
    AllowReadOnly = 2,
    Timeout = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CuAdmissionRow {
    pub decision: CuAdmissionDecision,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CuWriteGateRow {
    pub allowed: bool,
}



pub const COMPUTER_USE_APPROVAL_OUTCOME_TABLE: [CuApprovalOutcome; 4] = [
    CuApprovalOutcome::Deny,
    CuApprovalOutcome::AllowControl,
    CuApprovalOutcome::AllowReadOnly,
    CuApprovalOutcome::Timeout,
];

pub fn decide_human_is_active(
    local_idle_secs: u64,
    remote_idle_secs: u64,
    threshold_secs: u64,
    has_active_human_stream: bool,
) -> bool {
    let local_recent = cmp::lt(local_idle_secs, threshold_secs);
    let remote_recent = cmp::lt(remote_idle_secs, threshold_secs);
    let any_input_recent = mux::mux2(local_recent, true, remote_recent);
    mux::mux2(has_active_human_stream, true, any_input_recent)
}

pub fn decide_cu_admission_with_table(
    host_enabled: bool,
    mode: CuRequestedMode,
    human_active: bool,
    unattended: UnattendedCuPolicy,
    table: &[CuAdmissionRow; 32],
) -> CuAdmissionDecision {
    let b4 = mux::mux2(host_enabled, 16usize, 0usize);
    let b3 = mux::mux2(cmp::eq(mode as usize, CuRequestedMode::Control as usize), 8usize, 0usize);
    let b2 = mux::mux2(human_active, 4usize, 0usize);
    let b10 = unattended as usize;
    table[b4 | b3 | b2 | b10].decision
}

pub fn decide_cu_admission(
    host_enabled: bool,
    mode: CuRequestedMode,
    human_active: bool,
    unattended: UnattendedCuPolicy,
) -> CuAdmissionDecision {
    decide_cu_admission_with_table(
        host_enabled,
        mode,
        human_active,
        unattended,
        &COMPUTER_USE_ADMISSION_TABLE,
    )
}

pub fn decide_cu_write_allowed(
    is_agent_controlled: bool,
    is_control_mode: bool,
    lease_id_matches: bool,
    epoch_matches: bool,
    not_expired: bool,
) -> bool {
    let b4 = mux::mux2(is_agent_controlled, 16usize, 0usize);
    let b3 = mux::mux2(is_control_mode, 8usize, 0usize);
    let b2 = mux::mux2(lease_id_matches, 4usize, 0usize);
    let b1 = mux::mux2(epoch_matches, 2usize, 0usize);
    let b0 = mux::mux2(not_expired, 1usize, 0usize);
    COMPUTER_USE_WRITE_GATE_TABLE[b4 | b3 | b2 | b1 | b0].allowed
}

pub fn decode_approval_outcome(code: i32) -> CuApprovalOutcome {
    let is_valid = mux::mux2(cmp::ge(code, 0i32), cmp::le(code, 3i32), false);
    let idx = mux::mux2(is_valid, code as usize, 3usize);
    COMPUTER_USE_APPROVAL_OUTCOME_TABLE[idx]
}

#[cfg(test)]
#[path = "computer_use_policy_tests_test.rs"]
mod tests;
