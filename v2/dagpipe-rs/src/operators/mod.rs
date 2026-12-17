//! V2 Compile-Time 4-Slot `CompositeChip` (`#[compile_chips(typed)]`) Pipelines
//! with `OnceLock`-Memoized Static Topology Inspection (`pipeline_runtime` `0.4.0`).

use crate::config::{self, ontology};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::catalog::Catalog;
use pipeline_runtime::ontology::{Chip, Inspection, CompositeChip, Effect, StaticChain};
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

fn check_ontology_relation(
    from: &'static str,
    relation: &'static str,
    to: &'static str,
    direction: &'static str,
    count: usize,
) -> Result<(), String> {
    ontology::model()
        .map_err(str::to_owned)?
        .relation(from, relation, to)
        .map_err(str::to_owned)?
        .bind(direction)
        .map_err(str::to_owned)?
        .check_count(count)
        .map_err(str::to_owned)
}

// ---------------------------------------------------------------------------
// 1. Terminal Admission (`v2.terminal.admission`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct TerminalAdmissionColdPolicy {
    pub route_channel: &'static str,
    pub route_target: &'static str,
    pub required_binding_population: usize,
    pub stale_generation_err: &'static str,
    pub link_unavailable_err: &'static str,
    pub target_mismatch_err: &'static str,
}

pub const DEFAULT_TERMINAL_ADMISSION_COLD_POLICY: TerminalAdmissionColdPolicy =
    TerminalAdmissionColdPolicy {
        route_channel: "sse_v2",
        route_target: "terminal.stream_and_input",
        required_binding_population: 1,
        stale_generation_err: "BINDING_GENERATION_STALE",
        link_unavailable_err: "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        target_mismatch_err: "TERMINAL_TARGET_IDENTITY_MISMATCH",
    };

#[derive(Debug, Clone, Copy)]
pub struct TerminalAdmissionContext {
    pub caller_authenticated: bool,
    pub workspace_authorized: bool,
    pub expected_generation: u64,
    pub current_generation: u64,
    pub link_fresh_and_verified: bool,
    pub target_matches_binding: bool,
}

#[derive(Debug, Clone, Copy)]
struct CallerVerifiedAdmission(TerminalAdmissionContext);

#[derive(Debug, Clone, Copy)]
struct GenerationVerifiedAdmission(TerminalAdmissionContext);

#[derive(Debug, Clone, Copy)]
struct LinkVerifiedAdmission(TerminalAdmissionContext);

#[derive(Debug, Clone, Copy)]
struct TargetVerifiedAdmission {
    current_generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalAdmissionReceipt {
    pub admitted_generation: u64,
}

fn chip_term_verify_caller(
    cold: &TerminalAdmissionColdPolicy,
    hot: TerminalAdmissionContext,
) -> Result<CallerVerifiedAdmission, String> {
    let facts = ontology::V2AuthFacts {
        v2_authenticated: hot.caller_authenticated,
        accounts_session_valid: hot.caller_authenticated,
        scope_authorized: hot.workspace_authorized,
    };
    ontology::authorize_v2_route(cold.route_channel, cold.route_target, &facts)
        .map_err(str::to_owned)?;
    Ok(CallerVerifiedAdmission(hot))
}

fn chip_term_check_generation(
    cold: &TerminalAdmissionColdPolicy,
    CallerVerifiedAdmission(hot): CallerVerifiedAdmission,
) -> Result<GenerationVerifiedAdmission, String> {
    ontology::peer_binding_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(cold.required_binding_population)
        .map_err(str::to_owned)?;
    if hot.current_generation != hot.expected_generation {
        return Err(cold.stale_generation_err.into());
    }
    Ok(GenerationVerifiedAdmission(hot))
}

fn chip_term_check_link(
    cold: &TerminalAdmissionColdPolicy,
    GenerationVerifiedAdmission(hot): GenerationVerifiedAdmission,
) -> Result<LinkVerifiedAdmission, String> {
    if !hot.link_fresh_and_verified {
        return Err(cold.link_unavailable_err.into());
    }
    Ok(LinkVerifiedAdmission(hot))
}

fn chip_term_check_target(
    cold: &TerminalAdmissionColdPolicy,
    LinkVerifiedAdmission(hot): LinkVerifiedAdmission,
) -> Result<TargetVerifiedAdmission, String> {
    if !hot.target_matches_binding {
        return Err(cold.target_mismatch_err.into());
    }
    Ok(TargetVerifiedAdmission {
        current_generation: hot.current_generation,
    })
}

fn chip_term_emit_receipt(
    _cold: &TerminalAdmissionColdPolicy,
    verified: TargetVerifiedAdmission,
) -> Result<TerminalAdmissionReceipt, String> {
    Ok(TerminalAdmissionReceipt {
        admitted_generation: verified.current_generation,
    })
}

#[compile_chips(typed)]
fn terminal_admission_pipeline() -> impl CompositeChip<
    TerminalAdmissionColdPolicy,
    TerminalAdmissionContext,
    TerminalAdmissionReceipt,
> {
    StaticChain::bind_chips(
        "v2.terminal.admission",
        "request",
        "admitted",
        [
            Chip::new("verify_caller_scope", "request", "caller_verified", Effect::Read, chip_term_verify_caller),
            Chip::new("verify_binding_generation", "caller_verified", "generation_checked", Effect::Read, chip_term_check_generation),
            Chip::new("verify_machine_link", "generation_checked", "link_verified", Effect::Read, chip_term_check_link),
            Chip::new("verify_exact_catalog_target", "link_verified", "target_verified", Effect::Read, chip_term_check_target),
            Chip::new("produce_admission_receipt", "target_verified", "admitted", Effect::Pure, chip_term_emit_receipt),
        ],
    )
}

pub fn run_terminal_admission(
    ctx: &TerminalAdmissionContext,
) -> Result<TerminalAdmissionReceipt, String> {
    terminal_admission_pipeline().run(&DEFAULT_TERMINAL_ADMISSION_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 2. Machine Link Connect (`v2.machine.link_connect`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct MachineLinkConnectColdPolicy {
    pub max_links_override: Option<usize>,
    pub unauthorized_err: &'static str,
    pub peer_mismatch_err: &'static str,
}

pub const DEFAULT_MACHINE_LINK_CONNECT_COLD_POLICY: MachineLinkConnectColdPolicy =
    MachineLinkConnectColdPolicy {
        max_links_override: None,
        unauthorized_err: "WORKSPACE_FORBIDDEN",
        peer_mismatch_err: "peer_identity_mismatch",
    };

#[derive(Debug, Clone, Copy)]
pub struct MachineLinkConnectContext {
    pub account_authorized: bool,
    pub peer_identity_verified: bool,
    pub next_account_link_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedLinkConnect(MachineLinkConnectContext);

#[derive(Debug, Clone, Copy)]
struct CapacityCheckedLinkConnect(MachineLinkConnectContext);

#[derive(Debug, Clone, Copy)]
struct HandshakeVerifiedLinkConnect {
    next_account_link_count: usize,
}

fn chip_link_authorize(
    cold: &MachineLinkConnectColdPolicy,
    hot: MachineLinkConnectContext,
) -> Result<AuthorizedLinkConnect, String> {
    if !hot.account_authorized {
        return Err(cold.unauthorized_err.into());
    }
    Ok(AuthorizedLinkConnect(hot))
}

fn chip_link_capacity(
    cold: &MachineLinkConnectColdPolicy,
    AuthorizedLinkConnect(hot): AuthorizedLinkConnect,
) -> Result<CapacityCheckedLinkConnect, String> {
    if let Some(cap) = cold.max_links_override {
        if hot.next_account_link_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::machine_link_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(hot.next_account_link_count)
        .map_err(str::to_owned)?;
    Ok(CapacityCheckedLinkConnect(hot))
}

fn chip_link_handshake(
    cold: &MachineLinkConnectColdPolicy,
    CapacityCheckedLinkConnect(hot): CapacityCheckedLinkConnect,
) -> Result<HandshakeVerifiedLinkConnect, String> {
    if !hot.peer_identity_verified {
        return Err(cold.peer_mismatch_err.into());
    }
    Ok(HandshakeVerifiedLinkConnect {
        next_account_link_count: hot.next_account_link_count,
    })
}

fn chip_link_commit(
    _cold: &MachineLinkConnectColdPolicy,
    verified: HandshakeVerifiedLinkConnect,
) -> Result<usize, String> {
    Ok(verified.next_account_link_count)
}

#[compile_chips(typed)]
fn machine_link_connect_pipeline(
) -> impl CompositeChip<MachineLinkConnectColdPolicy, MachineLinkConnectContext, usize> {
    StaticChain::bind_chips(
        "v2.machine.link_connect",
        "request",
        "connected",
        [
            Chip::new("authorize_machine_caller", "request", "authorized", Effect::Read, chip_link_authorize),
            Chip::new("enforce_account_link_cardinality", "authorized", "capacity_checked", Effect::Read, chip_link_capacity),
            Chip::new("verify_peer_daemon_identity", "capacity_checked", "handshake_verified", Effect::External, chip_link_handshake),
            Chip::new("commit_machine_link", "handshake_verified", "connected", Effect::Write, chip_link_commit),
        ],
    )
}

pub fn run_machine_link_connect(ctx: &MachineLinkConnectContext) -> Result<usize, String> {
    machine_link_connect_pipeline().run(&DEFAULT_MACHINE_LINK_CONNECT_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 3. Delivery Submit (`v2.delivery.submit`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct DeliverySubmitColdPolicy {
    pub max_attempts_override: Option<usize>,
    pub initial_state: ontology::DeliveryReceiptState,
    pub transition_event: ontology::DeliveryReceiptEvent,
}

pub const DEFAULT_DELIVERY_SUBMIT_COLD_POLICY: DeliverySubmitColdPolicy =
    DeliverySubmitColdPolicy {
        max_attempts_override: None,
        initial_state: ontology::DeliveryReceiptState::Accepted,
        transition_event: ontology::DeliveryReceiptEvent::RecordRemoteStored,
    };

#[derive(Debug, Clone, Copy)]
pub struct DeliverySubmitContext {
    pub within_deadline: bool,
    pub next_attempt_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct BoundedDeliverySubmit {
    within_deadline: bool,
}

#[derive(Debug, Clone)]
struct TransitionedDeliverySubmit(ontology::DeliveryReceiptState);

fn chip_delivery_check_attempts(
    cold: &DeliverySubmitColdPolicy,
    hot: DeliverySubmitContext,
) -> Result<BoundedDeliverySubmit, String> {
    if let Some(cap) = cold.max_attempts_override {
        if hot.next_attempt_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::delivery_attempt_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(hot.next_attempt_count)
        .map_err(str::to_owned)?;
    Ok(BoundedDeliverySubmit {
        within_deadline: hot.within_deadline,
    })
}

fn chip_delivery_step_receipt(
    cold: &DeliverySubmitColdPolicy,
    bounded: BoundedDeliverySubmit,
) -> Result<TransitionedDeliverySubmit, String> {
    let next = ontology::delivery_attempt_chip()
        .map_err(str::to_owned)?
        .receipt_transitions
        .transition(
            cold.initial_state.clone(),
            cold.transition_event.clone(),
            &ontology::DeliveryReceiptFacts {
                within_deadline: bounded.within_deadline,
            },
        )
        .map_err(str::to_owned)?;
    Ok(TransitionedDeliverySubmit(next))
}

fn chip_delivery_commit(
    _cold: &DeliverySubmitColdPolicy,
    TransitionedDeliverySubmit(next): TransitionedDeliverySubmit,
) -> Result<ontology::DeliveryReceiptState, String> {
    Ok(next)
}

#[compile_chips(typed)]
fn delivery_submit_pipeline() -> impl CompositeChip<
    DeliverySubmitColdPolicy,
    DeliverySubmitContext,
    ontology::DeliveryReceiptState,
> {
    StaticChain::bind_chips(
        "v2.delivery.submit",
        "request",
        "remote_stored",
        [
            Chip::new("enforce_attempt_cardinality", "request", "attempt_bounded", Effect::Read, chip_delivery_check_attempts),
            Chip::new("transition_receipt_stage", "attempt_bounded", "receipt_transitioned", Effect::Pure, chip_delivery_step_receipt),
            Chip::new("persist_delivery_receipt", "receipt_transitioned", "remote_stored", Effect::Write, chip_delivery_commit),
        ],
    )
}

pub fn run_delivery_submit(
    ctx: &DeliverySubmitContext,
) -> Result<ontology::DeliveryReceiptState, String> {
    delivery_submit_pipeline().run(&DEFAULT_DELIVERY_SUBMIT_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 4. Ticket Write Operation (`v2.tickets.write_operation`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct TicketWriteColdPolicy {
    pub max_goal_ops_override: Option<usize>,
}

pub const DEFAULT_TICKET_WRITE_COLD_POLICY: TicketWriteColdPolicy = TicketWriteColdPolicy {
    max_goal_ops_override: None,
};

#[derive(Debug, Clone)]
pub struct TicketWriteContext {
    pub next_goal_op_count: usize,
    pub event: ontology::TicketOpEvent,
    pub has_attribution_evidence: bool,
    pub is_state_mutation: bool,
    pub initial_state: ontology::TicketOpState,
}

#[derive(Debug, Clone)]
struct BoundedTicketWrite(TicketWriteContext);

#[derive(Debug, Clone)]
struct TransitionedTicketWrite(ontology::TicketOpState);

fn chip_ticket_bound(
    cold: &TicketWriteColdPolicy,
    hot: TicketWriteContext,
) -> Result<BoundedTicketWrite, String> {
    if let Some(cap) = cold.max_goal_ops_override {
        if hot.next_goal_op_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::ticket_operation_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(hot.next_goal_op_count)
        .map_err(str::to_owned)?;
    Ok(BoundedTicketWrite(hot))
}

fn chip_ticket_transition(
    _cold: &TicketWriteColdPolicy,
    BoundedTicketWrite(hot): BoundedTicketWrite,
) -> Result<TransitionedTicketWrite, String> {
    let next = ontology::ticket_operation_chip()
        .map_err(str::to_owned)?
        .transitions
        .transition(
            hot.initial_state,
            hot.event,
            &ontology::TicketOpFacts {
                has_attribution_evidence: hot.has_attribution_evidence,
                is_state_mutation: hot.is_state_mutation,
            },
        )
        .map_err(str::to_owned)?;
    Ok(TransitionedTicketWrite(next))
}

fn chip_ticket_commit(
    _cold: &TicketWriteColdPolicy,
    TransitionedTicketWrite(next): TransitionedTicketWrite,
) -> Result<ontology::TicketOpState, String> {
    Ok(next)
}

#[compile_chips(typed)]
fn ticket_write_pipeline(
) -> impl CompositeChip<TicketWriteColdPolicy, TicketWriteContext, ontology::TicketOpState> {
    StaticChain::bind_chips(
        "v2.tickets.write_operation",
        "request",
        "committed",
        [
            Chip::new("enforce_goal_operation_cardinality", "request", "bounded", Effect::Read, chip_ticket_bound),
            Chip::new("evaluate_ticket_op_transition", "bounded", "transitioned", Effect::Pure, chip_ticket_transition),
            Chip::new("commit_ticket_operation", "transitioned", "committed", Effect::Write, chip_ticket_commit),
        ],
    )
}

pub fn run_ticket_write(ctx: &TicketWriteContext) -> Result<ontology::TicketOpState, String> {
    ticket_write_pipeline().run(&DEFAULT_TICKET_WRITE_COLD_POLICY, ctx.clone())
}

// ---------------------------------------------------------------------------
// 5. Board Top-Five Projection (`v2.board.top_five_projection`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct BoardProjectionColdPolicy {
    pub max_tickets_override: Option<usize>,
    pub forbidden_err: &'static str,
}

pub const DEFAULT_BOARD_PROJECTION_COLD_POLICY: BoardProjectionColdPolicy =
    BoardProjectionColdPolicy {
        max_tickets_override: None,
        forbidden_err: "BOARD_SCOPE_FORBIDDEN",
    };

#[derive(Debug, Clone, Copy)]
pub struct BoardProjectionContext {
    pub scope_authorized: bool,
    pub projected_ticket_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedBoardProjection {
    projected_ticket_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct BoundedBoardProjection {
    projected_ticket_count: usize,
}

fn chip_board_auth(
    cold: &BoardProjectionColdPolicy,
    hot: BoardProjectionContext,
) -> Result<AuthorizedBoardProjection, String> {
    if !hot.scope_authorized {
        return Err(cold.forbidden_err.into());
    }
    Ok(AuthorizedBoardProjection {
        projected_ticket_count: hot.projected_ticket_count,
    })
}

fn chip_board_cardinality(
    cold: &BoardProjectionColdPolicy,
    auth: AuthorizedBoardProjection,
) -> Result<BoundedBoardProjection, String> {
    if let Some(cap) = cold.max_tickets_override {
        if auth.projected_ticket_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::board_projection_relation()
        .map_err(str::to_owned)?
        .check_count(auth.projected_ticket_count)
        .map_err(str::to_owned)?;
    Ok(BoundedBoardProjection {
        projected_ticket_count: auth.projected_ticket_count,
    })
}

fn chip_board_emit(
    _cold: &BoardProjectionColdPolicy,
    bounded: BoundedBoardProjection,
) -> Result<usize, String> {
    Ok(bounded.projected_ticket_count)
}

#[compile_chips(typed)]
fn board_projection_pipeline(
) -> impl CompositeChip<BoardProjectionColdPolicy, BoardProjectionContext, usize> {
    StaticChain::bind_chips(
        "v2.board.top_five_projection",
        "request",
        "projected",
        [
            Chip::new("verify_manager_scope", "request", "authorized", Effect::Read, chip_board_auth),
            Chip::new("enforce_top_five_cardinality", "authorized", "top_five_checked", Effect::Pure, chip_board_cardinality),
            Chip::new("emit_goal_section", "top_five_checked", "projected", Effect::Pure, chip_board_emit),
        ],
    )
}

pub fn run_board_projection(ctx: &BoardProjectionContext) -> Result<usize, String> {
    board_projection_pipeline().run(&DEFAULT_BOARD_PROJECTION_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 6. Accounts Authority (`v2.accounts.authority`) — replaces accounts-authority.graph.json
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountsAuthorityOutcome {
    Confirmed,
    Rejected,
    Failed,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
pub struct AccountsAuthorityColdPolicy {
    pub max_sessions_override: Option<usize>,
    pub invalid_request_err: &'static str,
}

pub const DEFAULT_ACCOUNTS_AUTHORITY_COLD_POLICY: AccountsAuthorityColdPolicy =
    AccountsAuthorityColdPolicy {
        max_sessions_override: None,
        invalid_request_err: "INVALID_REQUEST",
    };

#[derive(Debug, Clone, Copy)]
pub struct AccountsAuthorityContext {
    pub request_well_formed: bool,
    pub session_count: usize,
    pub grant_authorized: bool,
    pub upstream_reachable: bool,
    pub outcome_known: bool,
}

#[derive(Debug, Clone, Copy)]
struct ValidatedAccountsRequest(AccountsAuthorityContext);

#[derive(Debug, Clone, Copy)]
struct BoundedAccountsSession(AccountsAuthorityContext);

fn chip_accounts_validate(
    cold: &AccountsAuthorityColdPolicy,
    hot: AccountsAuthorityContext,
) -> Result<ValidatedAccountsRequest, String> {
    if !hot.request_well_formed {
        return Err(cold.invalid_request_err.into());
    }
    Ok(ValidatedAccountsRequest(hot))
}

fn chip_accounts_session_bound(
    cold: &AccountsAuthorityColdPolicy,
    ValidatedAccountsRequest(hot): ValidatedAccountsRequest,
) -> Result<BoundedAccountsSession, String> {
    if let Some(cap) = cold.max_sessions_override {
        if hot.session_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    check_ontology_relation("Account", "owns", "LoginSession", "downward", hot.session_count)?;
    Ok(BoundedAccountsSession(hot))
}

fn chip_accounts_classify_outcome(
    _cold: &AccountsAuthorityColdPolicy,
    BoundedAccountsSession(hot): BoundedAccountsSession,
) -> Result<AccountsAuthorityOutcome, String> {
    if !hot.grant_authorized {
        Ok(AccountsAuthorityOutcome::Rejected)
    } else if !hot.upstream_reachable {
        Ok(AccountsAuthorityOutcome::Failed)
    } else if !hot.outcome_known {
        Ok(AccountsAuthorityOutcome::Unknown)
    } else {
        Ok(AccountsAuthorityOutcome::Confirmed)
    }
}

#[compile_chips(typed)]
fn accounts_authority_pipeline() -> impl CompositeChip<
    AccountsAuthorityColdPolicy,
    AccountsAuthorityContext,
    AccountsAuthorityOutcome,
> {
    StaticChain::bind_chips(
        "v2.accounts.authority",
        "request",
        "projected_outcome",
        [
            Chip::new("validate_accounts_request", "request", "validated", Effect::Pure, chip_accounts_validate),
            Chip::new("enforce_login_session_cardinality", "validated", "session_bounded", Effect::Read, chip_accounts_session_bound),
            Chip::new("classify_authority_outcome", "session_bounded", "projected_outcome", Effect::Pure, chip_accounts_classify_outcome),
        ],
    )
}

pub fn run_accounts_authority(
    ctx: &AccountsAuthorityContext,
) -> Result<AccountsAuthorityOutcome, String> {
    accounts_authority_pipeline().run(&DEFAULT_ACCOUNTS_AUTHORITY_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 7. Local Group Binding Recovery (`v2.local_group.binding_recovery`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct LocalGroupRecoveryColdPolicy {
    pub stale_revision_err: &'static str,
    pub host_probe_missing_err: &'static str,
}

pub const DEFAULT_LOCAL_GROUP_RECOVERY_COLD_POLICY: LocalGroupRecoveryColdPolicy =
    LocalGroupRecoveryColdPolicy {
        stale_revision_err: "ORGANIZATION_REVISION_STALE",
        host_probe_missing_err: "BINDING_HOST_UNAVAILABLE",
    };

#[derive(Debug, Clone, Copy)]
pub struct LocalGroupRecoveryContext {
    pub expected_revision: u64,
    pub current_revision: u64,
    pub anchor_count: u16,
    pub host_probe_verified: bool,
    pub next_binding_generation: u64,
}

#[derive(Debug, Clone, Copy)]
struct RevisionCheckedRecovery(LocalGroupRecoveryContext);

#[derive(Debug, Clone, Copy)]
struct AnchorCheckedRecovery(LocalGroupRecoveryContext);

fn chip_recovery_check_revision(
    cold: &LocalGroupRecoveryColdPolicy,
    hot: LocalGroupRecoveryContext,
) -> Result<RevisionCheckedRecovery, String> {
    if hot.expected_revision != hot.current_revision {
        return Err(cold.stale_revision_err.into());
    }
    Ok(RevisionCheckedRecovery(hot))
}

fn chip_recovery_check_anchor(
    _cold: &LocalGroupRecoveryColdPolicy,
    RevisionCheckedRecovery(hot): RevisionCheckedRecovery,
) -> Result<AnchorCheckedRecovery, String> {
    check_ontology_relation("Peer", "owns", "SessionAnchor", "downward", usize::from(hot.anchor_count))?;
    Ok(AnchorCheckedRecovery(hot))
}

fn chip_recovery_verify_probe(
    cold: &LocalGroupRecoveryColdPolicy,
    AnchorCheckedRecovery(hot): AnchorCheckedRecovery,
) -> Result<u64, String> {
    if !hot.host_probe_verified {
        return Err(cold.host_probe_missing_err.into());
    }
    Ok(hot.next_binding_generation)
}

#[compile_chips(typed)]
fn local_group_recovery_pipeline(
) -> impl CompositeChip<LocalGroupRecoveryColdPolicy, LocalGroupRecoveryContext, u64> {
    StaticChain::bind_chips(
        "v2.local_group.binding_recovery",
        "request",
        "restored_generation",
        [
            Chip::new("verify_organization_revision", "request", "revision_checked", Effect::Read, chip_recovery_check_revision),
            Chip::new("enforce_session_anchor_cardinality", "revision_checked", "anchor_checked", Effect::Read, chip_recovery_check_anchor),
            Chip::new("verify_host_probe_restore", "anchor_checked", "restored_generation", Effect::External, chip_recovery_verify_probe),
        ],
    )
}

pub fn run_local_group_recovery(ctx: &LocalGroupRecoveryContext) -> Result<u64, String> {
    local_group_recovery_pipeline().run(&DEFAULT_LOCAL_GROUP_RECOVERY_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 8. Machine Terminal Input (`v2.terminal.forward_input`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct TerminalInputColdPolicy {
    pub max_payload_bytes: usize,
    pub empty_input_err: &'static str,
    pub payload_too_large_err: &'static str,
    pub stale_link_err: &'static str,
}

pub const DEFAULT_TERMINAL_INPUT_COLD_POLICY: TerminalInputColdPolicy = TerminalInputColdPolicy {
    max_payload_bytes: 65_536,
    empty_input_err: "INPUT_INVALID",
    payload_too_large_err: "REQUEST_TOO_LARGE",
    stale_link_err: "stale_generation",
};

#[derive(Debug, Clone, Copy)]
pub struct TerminalInputContext {
    pub active_channel_count: usize,
    pub payload_bytes: usize,
    pub admitted_link_generation: u64,
    pub current_link_generation: u64,
}

#[derive(Debug, Clone, Copy)]
struct ChannelBoundedTerminalInput(TerminalInputContext);

#[derive(Debug, Clone, Copy)]
struct RecheckedTerminalInput {
    payload_bytes: usize,
}

fn chip_input_channel_bound(
    _cold: &TerminalInputColdPolicy,
    hot: TerminalInputContext,
) -> Result<ChannelBoundedTerminalInput, String> {
    check_ontology_relation(
        "MachineLink",
        "owns",
        "LogicalChannel",
        "downward",
        hot.active_channel_count,
    )?;
    Ok(ChannelBoundedTerminalInput(hot))
}

fn chip_input_recheck_generation(
    cold: &TerminalInputColdPolicy,
    ChannelBoundedTerminalInput(hot): ChannelBoundedTerminalInput,
) -> Result<RecheckedTerminalInput, String> {
    if hot.admitted_link_generation != hot.current_link_generation {
        return Err(cold.stale_link_err.into());
    }
    Ok(RecheckedTerminalInput {
        payload_bytes: hot.payload_bytes,
    })
}

fn chip_input_validate_bytes(
    cold: &TerminalInputColdPolicy,
    rechecked: RecheckedTerminalInput,
) -> Result<usize, String> {
    if rechecked.payload_bytes == 0 {
        return Err(cold.empty_input_err.into());
    }
    if rechecked.payload_bytes > cold.max_payload_bytes {
        return Err(cold.payload_too_large_err.into());
    }
    Ok(rechecked.payload_bytes)
}

#[compile_chips(typed)]
fn terminal_input_pipeline(
) -> impl CompositeChip<TerminalInputColdPolicy, TerminalInputContext, usize> {
    StaticChain::bind_chips(
        "v2.terminal.forward_input",
        "request",
        "dispatched_bytes",
        [
            Chip::new("enforce_logical_channel_cardinality", "request", "channel_bounded", Effect::Read, chip_input_channel_bound),
            Chip::new("recheck_link_generation", "channel_bounded", "generation_rechecked", Effect::Read, chip_input_recheck_generation),
            Chip::new("validate_terminal_payload_bounds", "generation_rechecked", "dispatched_bytes", Effect::External, chip_input_validate_bytes),
        ],
    )
}

pub fn run_terminal_input(ctx: &TerminalInputContext) -> Result<usize, String> {
    terminal_input_pipeline().run(&DEFAULT_TERMINAL_INPUT_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 9. Workspace Control Plane (`v2.workspace.control_plane`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceControlColdPolicy {
    pub route_channel: &'static str,
    pub route_target: &'static str,
    pub max_groups_override: Option<usize>,
}

pub const DEFAULT_WORKSPACE_CONTROL_COLD_POLICY: WorkspaceControlColdPolicy =
    WorkspaceControlColdPolicy {
        route_channel: "http_v2",
        route_target: "workspace.control_plane",
        max_groups_override: None,
    };

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceControlContext {
    pub v2_authenticated: bool,
    pub accounts_session_valid: bool,
    pub scope_authorized: bool,
    pub group_count: usize,
    pub member_count_in_group: usize,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedWorkspaceControl(WorkspaceControlContext);

#[derive(Debug, Clone, Copy)]
struct GroupCheckedWorkspaceControl {
    member_count_in_group: usize,
}

fn chip_ws_authorize(
    cold: &WorkspaceControlColdPolicy,
    hot: WorkspaceControlContext,
) -> Result<AuthorizedWorkspaceControl, String> {
    ontology::authorize_v2_route(
        cold.route_channel,
        cold.route_target,
        &ontology::V2AuthFacts {
            v2_authenticated: hot.v2_authenticated,
            accounts_session_valid: hot.accounts_session_valid,
            scope_authorized: hot.scope_authorized,
        },
    )
    .map_err(str::to_owned)?;
    Ok(AuthorizedWorkspaceControl(hot))
}

fn chip_ws_group_cardinality(
    cold: &WorkspaceControlColdPolicy,
    AuthorizedWorkspaceControl(hot): AuthorizedWorkspaceControl,
) -> Result<GroupCheckedWorkspaceControl, String> {
    if let Some(cap) = cold.max_groups_override {
        if hot.group_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    check_ontology_relation("Workspace", "owns", "Group", "downward", hot.group_count)?;
    Ok(GroupCheckedWorkspaceControl {
        member_count_in_group: hot.member_count_in_group,
    })
}

fn chip_ws_member_cardinality(
    _cold: &WorkspaceControlColdPolicy,
    checked: GroupCheckedWorkspaceControl,
) -> Result<usize, String> {
    check_ontology_relation(
        "Group",
        "owns",
        "Member",
        "downward",
        checked.member_count_in_group,
    )?;
    Ok(checked.member_count_in_group)
}

#[compile_chips(typed)]
fn workspace_control_plane_pipeline(
) -> impl CompositeChip<WorkspaceControlColdPolicy, WorkspaceControlContext, usize> {
    StaticChain::bind_chips(
        "v2.workspace.control_plane",
        "request",
        "projected_members",
        [
            Chip::new("authorize_workspace_caller", "request", "authorized", Effect::Read, chip_ws_authorize),
            Chip::new("enforce_workspace_group_cardinality", "authorized", "groups_checked", Effect::Read, chip_ws_group_cardinality),
            Chip::new("enforce_group_member_cardinality", "groups_checked", "projected_members", Effect::Pure, chip_ws_member_cardinality),
        ],
    )
}

pub fn run_workspace_control_plane(ctx: &WorkspaceControlContext) -> Result<usize, String> {
    workspace_control_plane_pipeline().run(&DEFAULT_WORKSPACE_CONTROL_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 10. Workspace Member Resolve (`v2.workspace.member_resolve`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceMemberResolveColdPolicy {
    pub forbidden_err: &'static str,
    pub not_found_err: &'static str,
    pub ambiguous_err: &'static str,
}

pub const DEFAULT_WORKSPACE_MEMBER_RESOLVE_COLD_POLICY: WorkspaceMemberResolveColdPolicy =
    WorkspaceMemberResolveColdPolicy {
        forbidden_err: "ROUTE_FORBIDDEN",
        not_found_err: "ROUTE_NOT_FOUND",
        ambiguous_err: "ROUTE_AMBIGUOUS",
    };

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceMemberResolveContext {
    pub scope_granted: bool,
    pub candidate_matches: usize,
    pub resolved_generation: u64,
}

#[derive(Debug, Clone, Copy)]
struct GrantedMemberResolve(WorkspaceMemberResolveContext);

#[derive(Debug, Clone, Copy)]
struct UniqueMemberResolve {
    resolved_generation: u64,
}

fn chip_resolve_grant(
    cold: &WorkspaceMemberResolveColdPolicy,
    hot: WorkspaceMemberResolveContext,
) -> Result<GrantedMemberResolve, String> {
    if !hot.scope_granted {
        return Err(cold.forbidden_err.into());
    }
    Ok(GrantedMemberResolve(hot))
}

fn chip_resolve_uniqueness(
    cold: &WorkspaceMemberResolveColdPolicy,
    GrantedMemberResolve(hot): GrantedMemberResolve,
) -> Result<UniqueMemberResolve, String> {
    if hot.candidate_matches == 0 {
        return Err(cold.not_found_err.into());
    }
    if hot.candidate_matches > 1 {
        return Err(cold.ambiguous_err.into());
    }
    Ok(UniqueMemberResolve {
        resolved_generation: hot.resolved_generation,
    })
}

fn chip_resolve_project(
    _cold: &WorkspaceMemberResolveColdPolicy,
    unique: UniqueMemberResolve,
) -> Result<u64, String> {
    Ok(unique.resolved_generation)
}

#[compile_chips(typed)]
fn workspace_member_resolve_pipeline(
) -> impl CompositeChip<WorkspaceMemberResolveColdPolicy, WorkspaceMemberResolveContext, u64> {
    StaticChain::bind_chips(
        "v2.workspace.member_resolve",
        "request",
        "resolved_generation",
        [
            Chip::new("verify_resolve_grant", "request", "grant_verified", Effect::Read, chip_resolve_grant),
            Chip::new("select_unique_member_match", "grant_verified", "unique_selected", Effect::Pure, chip_resolve_uniqueness),
            Chip::new("emit_resolved_binding_generation", "unique_selected", "resolved_generation", Effect::Pure, chip_resolve_project),
        ],
    )
}

pub fn run_workspace_member_resolve(ctx: &WorkspaceMemberResolveContext) -> Result<u64, String> {
    workspace_member_resolve_pipeline().run(&DEFAULT_WORKSPACE_MEMBER_RESOLVE_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 11. Manager Direct Reports (`v2.organization.manager_direct_reports`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct ManagerReportsColdPolicy {
    pub max_attachments_override: Option<usize>,
    pub unauthorized_err: &'static str,
}

pub const DEFAULT_MANAGER_REPORTS_COLD_POLICY: ManagerReportsColdPolicy = ManagerReportsColdPolicy {
    max_attachments_override: None,
    unauthorized_err: "ORGANIZATION_FORBIDDEN",
};

#[derive(Debug, Clone, Copy)]
pub struct ManagerReportsContext {
    pub read_authorized: bool,
    pub manager_attachment_count: usize,
    pub direct_report_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedManagerReports(ManagerReportsContext);

#[derive(Debug, Clone, Copy)]
struct BoundedManagerReports {
    direct_report_count: usize,
}

fn chip_reports_auth(
    cold: &ManagerReportsColdPolicy,
    hot: ManagerReportsContext,
) -> Result<AuthorizedManagerReports, String> {
    if !hot.read_authorized {
        return Err(cold.unauthorized_err.into());
    }
    Ok(AuthorizedManagerReports(hot))
}

fn chip_reports_attachment_bound(
    cold: &ManagerReportsColdPolicy,
    AuthorizedManagerReports(hot): AuthorizedManagerReports,
) -> Result<BoundedManagerReports, String> {
    if let Some(cap) = cold.max_attachments_override {
        if hot.manager_attachment_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    check_ontology_relation(
        "Group",
        "owns",
        "ManagerAttachment",
        "downward",
        hot.manager_attachment_count,
    )?;
    Ok(BoundedManagerReports {
        direct_report_count: hot.direct_report_count,
    })
}

fn chip_reports_select(
    _cold: &ManagerReportsColdPolicy,
    bounded: BoundedManagerReports,
) -> Result<usize, String> {
    check_ontology_relation(
        "Group",
        "owns",
        "Member",
        "downward",
        bounded.direct_report_count,
    )?;
    Ok(bounded.direct_report_count)
}

#[compile_chips(typed)]
fn manager_direct_reports_pipeline(
) -> impl CompositeChip<ManagerReportsColdPolicy, ManagerReportsContext, usize> {
    StaticChain::bind_chips(
        "v2.organization.manager_direct_reports",
        "request",
        "direct_reports_projected",
        [
            Chip::new("authorize_organization_read", "request", "authorized", Effect::Read, chip_reports_auth),
            Chip::new("enforce_manager_attachment_cardinality", "authorized", "attachments_bounded", Effect::Read, chip_reports_attachment_bound),
            Chip::new("project_direct_reports", "attachments_bounded", "direct_reports_projected", Effect::Pure, chip_reports_select),
        ],
    )
}

pub fn run_manager_direct_reports(ctx: &ManagerReportsContext) -> Result<usize, String> {
    manager_direct_reports_pipeline().run(&DEFAULT_MANAGER_REPORTS_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// 12. Member Manager Assignment (`v2.organization.member_manager_assignment`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct MemberManagerAssignmentColdPolicy {
    pub unauthorized_err: &'static str,
    pub cycle_err: &'static str,
}

pub const DEFAULT_MEMBER_MANAGER_ASSIGNMENT_COLD_POLICY: MemberManagerAssignmentColdPolicy =
    MemberManagerAssignmentColdPolicy {
        unauthorized_err: "ORGANIZATION_FORBIDDEN",
        cycle_err: "CONTROL_INPUT_INVALID",
    };

#[derive(Debug, Clone, Copy)]
pub struct MemberManagerAssignmentContext {
    pub write_authorized: bool,
    pub creates_reporting_cycle: bool,
    pub duty_assignment_count: usize,
    pub next_revision: u64,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedAssignment(MemberManagerAssignmentContext);

#[derive(Debug, Clone, Copy)]
struct AcyclicAssignment {
    duty_assignment_count: usize,
    next_revision: u64,
}

fn chip_assign_auth(
    cold: &MemberManagerAssignmentColdPolicy,
    hot: MemberManagerAssignmentContext,
) -> Result<AuthorizedAssignment, String> {
    if !hot.write_authorized {
        return Err(cold.unauthorized_err.into());
    }
    Ok(AuthorizedAssignment(hot))
}

fn chip_assign_acyclic(
    cold: &MemberManagerAssignmentColdPolicy,
    AuthorizedAssignment(hot): AuthorizedAssignment,
) -> Result<AcyclicAssignment, String> {
    if hot.creates_reporting_cycle {
        return Err(cold.cycle_err.into());
    }
    Ok(AcyclicAssignment {
        duty_assignment_count: hot.duty_assignment_count,
        next_revision: hot.next_revision,
    })
}

fn chip_assign_commit(
    _cold: &MemberManagerAssignmentColdPolicy,
    valid: AcyclicAssignment,
) -> Result<u64, String> {
    check_ontology_relation(
        "Member",
        "owns",
        "MemberDutyAssignment",
        "downward",
        valid.duty_assignment_count,
    )?;
    Ok(valid.next_revision)
}

#[compile_chips(typed)]
fn member_manager_assignment_pipeline(
) -> impl CompositeChip<MemberManagerAssignmentColdPolicy, MemberManagerAssignmentContext, u64> {
    StaticChain::bind_chips(
        "v2.organization.member_manager_assignment",
        "request",
        "committed_revision",
        [
            Chip::new("authorize_organization_write", "request", "authorized", Effect::Read, chip_assign_auth),
            Chip::new("reject_reporting_cycle", "authorized", "acyclic_verified", Effect::Pure, chip_assign_acyclic),
            Chip::new("commit_duty_assignment", "acyclic_verified", "committed_revision", Effect::Write, chip_assign_commit),
        ],
    )
}

pub fn run_member_manager_assignment(
    ctx: &MemberManagerAssignmentContext,
) -> Result<u64, String> {
    member_manager_assignment_pipeline().run(&DEFAULT_MEMBER_MANAGER_ASSIGNMENT_COLD_POLICY, *ctx)
}

// ---------------------------------------------------------------------------
// Memoized Compile-Time Chip Catalog Inspection (`OnceLock`)
// ---------------------------------------------------------------------------

fn compiled_v2_chip_inspections() -> &'static [Inspection] {
    static INSPECTIONS: OnceLock<Vec<Inspection>> = OnceLock::new();
    INSPECTIONS
        .get_or_init(|| {
            vec![
                crate::skeleton::cli_dispatch_pipeline().inspect(),
                terminal_admission_pipeline().inspect(),
                machine_link_connect_pipeline().inspect(),
                delivery_submit_pipeline().inspect(),
                ticket_write_pipeline().inspect(),
                board_projection_pipeline().inspect(),
                accounts_authority_pipeline().inspect(),
                local_group_recovery_pipeline().inspect(),
                terminal_input_pipeline().inspect(),
                workspace_control_plane_pipeline().inspect(),
                workspace_member_resolve_pipeline().inspect(),
                manager_direct_reports_pipeline().inspect(),
                member_manager_assignment_pipeline().inspect(),
            ]
        })
        .as_slice()
}

pub fn inspect_v2_dagpipe() -> Result<Value, String> {
    let m = ontology::model().map_err(str::to_owned)?;
    let _cli_catalog = Catalog::bind(config::COMMANDS, m).map_err(str::to_owned)?;
    let _domain_catalog = Catalog::bind(config::V2_DOMAIN_OPERATIONS, m).map_err(str::to_owned)?;
    let _ = ontology::machine_link_chip().map_err(str::to_owned)?;
    let _ = ontology::peer_binding_chip().map_err(str::to_owned)?;
    let _ = ontology::delivery_attempt_chip().map_err(str::to_owned)?;
    let _ = ontology::ticket_operation_chip().map_err(str::to_owned)?;

    let chip_inspections = compiled_v2_chip_inspections();
    let mut execution = Map::new();
    let mut chip_graphs = Vec::with_capacity(chip_inspections.len());
    for insp in chip_inspections {
        execution.insert(insp.graph.id.clone(), json!(insp.execution));
        chip_graphs.push(json!(insp.graph));
    }

    let objects: Vec<Value> = ontology::OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = ontology::RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();

    Ok(json!({
        "scope": "zterm-v2",
        "objects": objects,
        "relations": relations,
        "catalogOperations": config::V2_DOMAIN_OPERATIONS.len(),
        "fixedChipsExecution": execution,
        "fixedChipsGraphs": chip_graphs,
    }))
}

pub fn inspect_v2_dagpipe_json() -> Result<String, String> {
    serde_json::to_string_pretty(&inspect_v2_dagpipe()?).map_err(|e| e.to_string())
}

pub fn validate_all_v2_contracts() -> Result<String, String> {
    let val = inspect_v2_dagpipe()?;
    Ok(format!(
        "V2 AppSDK 0.1.0019 governance ok: {} objects, {} relations, {} catalog ops, {} compile-time 4-slot CompositeChip chains",
        val["objects"].as_array().map_or(0, Vec::len),
        val["relations"].as_array().map_or(0, Vec::len),
        val["catalogOperations"].as_u64().unwrap_or(0),
        val["fixedChipsGraphs"].as_array().map_or(0, Vec::len),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_ontology_catalog_and_all_13_compile_time_4slot_chips_compile_cleanly() {
        let inspected = inspect_v2_dagpipe().expect("inspect v2 dagpipe");
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 25);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 26);
        assert_eq!(inspected["catalogOperations"].as_u64().unwrap(), 23);
        assert_eq!(inspected["fixedChipsGraphs"].as_array().unwrap().len(), 13);

        assert_eq!(
            run_accounts_authority(&AccountsAuthorityContext {
                request_well_formed: true,
                session_count: 4,
                grant_authorized: true,
                upstream_reachable: true,
                outcome_known: true,
            }),
            Ok(AccountsAuthorityOutcome::Confirmed)
        );
        assert_eq!(
            run_local_group_recovery(&LocalGroupRecoveryContext {
                expected_revision: 7,
                current_revision: 7,
                anchor_count: 1,
                host_probe_verified: true,
                next_binding_generation: 8,
            }),
            Ok(8)
        );
        assert_eq!(
            run_terminal_input(&TerminalInputContext {
                active_channel_count: 4,
                payload_bytes: 128,
                admitted_link_generation: 3,
                current_link_generation: 3,
            }),
            Ok(128)
        );
        assert_eq!(
            run_workspace_control_plane(&WorkspaceControlContext {
                v2_authenticated: true,
                accounts_session_valid: true,
                scope_authorized: true,
                group_count: 3,
                member_count_in_group: 12,
            }),
            Ok(12)
        );
        assert_eq!(
            run_workspace_member_resolve(&WorkspaceMemberResolveContext {
                scope_granted: true,
                candidate_matches: 1,
                resolved_generation: 5,
            }),
            Ok(5)
        );
        assert_eq!(
            run_manager_direct_reports(&ManagerReportsContext {
                read_authorized: true,
                manager_attachment_count: 2,
                direct_report_count: 6,
            }),
            Ok(6)
        );
        assert_eq!(
            run_member_manager_assignment(&MemberManagerAssignmentContext {
                write_authorized: true,
                creates_reporting_cycle: false,
                duty_assignment_count: 1,
                next_revision: 11,
            }),
            Ok(11)
        );
    }

    #[test]
    fn v2_fixed_chips_enforce_pre_write_cardinality_transitions_and_cold_slot_swaps() {
        assert_eq!(
            run_machine_link_connect(&MachineLinkConnectContext {
                account_authorized: true,
                peer_identity_verified: true,
                next_account_link_count: ontology::MAX_ACCOUNT_MACHINE_LINKS,
            }),
            Ok(64)
        );
        assert_eq!(
            run_machine_link_connect(&MachineLinkConnectContext {
                account_authorized: true,
                peer_identity_verified: true,
                next_account_link_count: ontology::MAX_ACCOUNT_MACHINE_LINKS + 1,
            }),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );

        assert_eq!(
            run_board_projection(&BoardProjectionContext {
                scope_authorized: true,
                projected_ticket_count: ontology::MAX_BOARD_TOP_FIVE_TICKETS,
            }),
            Ok(5)
        );
        assert_eq!(
            run_board_projection(&BoardProjectionContext {
                scope_authorized: true,
                projected_ticket_count: ontology::MAX_BOARD_TOP_FIVE_TICKETS + 1,
            }),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );

        assert_eq!(
            run_delivery_submit(&DeliverySubmitContext {
                within_deadline: true,
                next_attempt_count: ontology::MAX_MESSAGE_DELIVERY_ATTEMPTS,
            }),
            Ok(ontology::DeliveryReceiptState::RemoteStored)
        );
        assert_eq!(
            run_delivery_submit(&DeliverySubmitContext {
                within_deadline: false,
                next_attempt_count: 1,
            }),
            Err("DELIVERY_DEADLINE_EXPIRED".to_owned())
        );

        assert_eq!(
            run_ticket_write(&TicketWriteContext {
                next_goal_op_count: 1,
                initial_state: ontology::TicketOpState::Unknown,
                event: ontology::TicketOpEvent::ReconcileManualSuccess,
                has_attribution_evidence: false,
                is_state_mutation: false,
            }),
            Err("TICKET_ATTRIBUTION_EVIDENCE_REQUIRED".to_owned())
        );
        assert_eq!(
            run_ticket_write(&TicketWriteContext {
                next_goal_op_count: 1,
                initial_state: ontology::TicketOpState::Unknown,
                event: ontology::TicketOpEvent::ReconcileManualSuccess,
                has_attribution_evidence: true,
                is_state_mutation: false,
            }),
            Ok(ontology::TicketOpState::Succeeded)
        );

        assert_eq!(
            run_terminal_admission(&TerminalAdmissionContext {
                caller_authenticated: true,
                workspace_authorized: true,
                expected_generation: 2,
                current_generation: 3,
                link_fresh_and_verified: true,
                target_matches_binding: true,
            }),
            Err("BINDING_GENERATION_STALE".to_owned())
        );

        // Hot-port size bound assertions (<= 32 bytes)
        assert!(std::mem::size_of::<TerminalAdmissionContext>() <= 32);
        assert!(std::mem::size_of::<MachineLinkConnectContext>() <= 16);
        assert!(std::mem::size_of::<BoardProjectionContext>() <= 16);
        assert!(std::mem::size_of::<AccountsAuthorityContext>() <= 32);
        assert!(std::mem::size_of::<LocalGroupRecoveryContext>() <= 32);
        assert!(std::mem::size_of::<TerminalInputContext>() <= 32);
        assert!(std::mem::size_of::<WorkspaceControlContext>() <= 32);
        assert!(std::mem::size_of::<WorkspaceMemberResolveContext>() <= 32);
        assert!(std::mem::size_of::<ManagerReportsContext>() <= 32);
        assert!(std::mem::size_of::<MemberManagerAssignmentContext>() <= 32);

        // Cold-Policy swaps flip circuit outcomes without modifying hot inputs
        let strict_board_cold = BoardProjectionColdPolicy {
            max_tickets_override: Some(3),
            ..DEFAULT_BOARD_PROJECTION_COLD_POLICY
        };
        assert_eq!(
            board_projection_pipeline().run(
                &strict_board_cold,
                BoardProjectionContext {
                    scope_authorized: true,
                    projected_ticket_count: 4,
                }
            ),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );

        let tiny_input_cold = TerminalInputColdPolicy {
            max_payload_bytes: 64,
            ..DEFAULT_TERMINAL_INPUT_COLD_POLICY
        };
        assert_eq!(
            terminal_input_pipeline().run(
                &tiny_input_cold,
                TerminalInputContext {
                    active_channel_count: 1,
                    payload_bytes: 128,
                    admitted_link_generation: 1,
                    current_link_generation: 1,
                }
            ),
            Err("REQUEST_TOO_LARGE".to_owned())
        );
    }
}
