//! Authoritative ZTerm V2 Ontology, Relations, Transitions, Permissions, and
//! HTTP Protocols bound through `pipeline_runtime::ontology::Ontology` (0.4.0)
//! and `appsdk-table-engine` (`ae45194cbfd7a55b6878e9078e9730a4e0630902`).

use pipeline_runtime::ontology::{
    BoundRelation, ObjectRule, Ontology, Ownership, RelationRule, TransitionRule, Transitions,
};
use std::sync::OnceLock;

pub const MAX_ACCOUNT_MACHINE_LINKS: usize = 64;
pub const MAX_BOARD_TOP_FIVE_TICKETS: usize = 5;
pub const MAX_MESSAGE_DELIVERY_ATTEMPTS: usize = 16;

// @table:objects module=zterm_v2
pub const OBJECTS: &[ObjectRule] = &[
    ObjectRule::new("V2Daemon", "daemonId", "v2/modules/daemon", "/api/health", "daemon", false),
    ObjectRule::new("Graph", "id", "v2/docs/dagpipe/graphs", "/api/dagpipe", "daemon", false),
    ObjectRule::new("Account", "accountId", "accounts-store", "/api/accounts/session", "accounts", true),
    ObjectRule::new("LoginSession", "sessionTokenHash", "accounts-store", "/api/accounts/login", "accounts", true),
    ObjectRule::new("Machine", "machineId", "accounts-directory", "/api/machines", "accounts", true),
    ObjectRule::new("MachineLink", "linkId", "connections-link-store", "/api/machines/:id/connection", "connections", true),
    ObjectRule::new("LogicalChannel", "channelId", "connections-channel-table", "mux-channel-opened", "connections", true),
    ObjectRule::new("Workspace", "workspaceId", "organization.json", "/api/workspaces", "organization", true),
    ObjectRule::new("Group", "groupId", "organization.json", "/api/workspaces/:id/tree", "organization", true),
    ObjectRule::new("Member", "memberId", "organization.json", "/api/workspaces/:id/tree", "organization", true),
    ObjectRule::new("Peer", "peerId", "organization.json", "/api/workspaces/:id/members/:memberId/runtime", "organization", true),
    ObjectRule::new("ManagerAttachment", "attachmentId", "organization.json", "/api/workspaces/:id/tree", "organization", true),
    ObjectRule::new("MemberDutyAssignment", "assignmentId", "organization.json", "/api/workspaces/:id/tree", "organization", true),
    ObjectRule::new("MemberBinding", "bindingId", "members.json", "/api/workspaces/:id/members/:memberId/binding", "members", true),
    ObjectRule::new("SessionAnchor", "anchorId", "members.json", "/api/workspaces/:id/members/:memberId/restore-binding", "members", true),
    ObjectRule::new("TerminalTarget", "stableId", "v1-mux-catalog", "/api/terminal/stream", "terminal", true),
    ObjectRule::new("AgentHost", "sessionIdentity", "host-adapters-probe", "host-probe", "host_adapters", true),
    ObjectRule::new("Message", "deliveryRef", "v1-receipt-store", "delivery.submit", "delivery", true),
    ObjectRule::new("MessageReceipt", "receiptId", "v1-receipt-store", "delivery.query", "delivery", true),
    ObjectRule::new("DeliveryAttempt", "attemptRef", "v1-receipt-store", "delivery.resume", "delivery", true),
    ObjectRule::new("FileTransfer", "transferRef", "delivery-transfers", "delivery.transfer", "delivery", true),
    ObjectRule::new("Goal", "goalId", "goals.json", "/api/workspaces/:id/goals", "goals", true),
    ObjectRule::new("Ticket", "bindingId", "tickets.sqlite", "/api/workspaces/:id/tickets", "tickets", true),
    ObjectRule::new("TicketOperation", "operationRef", "tickets.sqlite", "/api/workspaces/:id/ticket-operations", "tickets", true),
    ObjectRule::new("BoardView", "boardQueryKey", "board-projection", "/api/workspaces/:id/board", "board", false),
];

// @table:relations module=zterm_v2
pub const RELATIONS: &[RelationRule] = &[
    RelationRule { from: "V2Daemon", relation: "exposes", to: "Graph", cardinality: "1..*", direction: "forward" },
    RelationRule { from: "V2Daemon", relation: "owns", to: "Account", cardinality: "0..1024", direction: "downward" },
    RelationRule { from: "V2Daemon", relation: "owns", to: "Workspace", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "V2Daemon", relation: "owns", to: "Message", cardinality: "0..4096", direction: "downward" },
    RelationRule { from: "V2Daemon", relation: "owns", to: "FileTransfer", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "Account", relation: "owns", to: "LoginSession", cardinality: "0..32", direction: "downward" },
    RelationRule { from: "Account", relation: "owns", to: "Machine", cardinality: "0..128", direction: "downward" },
    RelationRule { from: "Account", relation: "owns", to: "MachineLink", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "MachineLink", relation: "targets", to: "Machine", cardinality: "1..1", direction: "forward" },
    RelationRule { from: "MachineLink", relation: "owns", to: "LogicalChannel", cardinality: "0..32", direction: "downward" },
    RelationRule { from: "Workspace", relation: "owns", to: "Group", cardinality: "1..256", direction: "downward" },
    RelationRule { from: "Workspace", relation: "owns", to: "Goal", cardinality: "0..512", direction: "downward" },
    RelationRule { from: "Workspace", relation: "owns", to: "BoardView", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "Group", relation: "owns", to: "Member", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "Group", relation: "owns", to: "ManagerAttachment", cardinality: "0..32", direction: "downward" },
    RelationRule { from: "Member", relation: "owns", to: "MemberDutyAssignment", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "Member", relation: "represents", to: "Peer", cardinality: "1..1", direction: "forward" },
    RelationRule { from: "Peer", relation: "owns", to: "MemberBinding", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "Peer", relation: "owns", to: "SessionAnchor", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "MemberBinding", relation: "targets", to: "TerminalTarget", cardinality: "0..1", direction: "forward" },
    RelationRule { from: "MemberBinding", relation: "targets_host", to: "AgentHost", cardinality: "0..1", direction: "forward" },
    RelationRule { from: "Message", relation: "owns", to: "MessageReceipt", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "Message", relation: "owns", to: "DeliveryAttempt", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "Goal", relation: "owns", to: "Ticket", cardinality: "0..512", direction: "downward" },
    RelationRule { from: "Goal", relation: "owns", to: "TicketOperation", cardinality: "0..1024", direction: "downward" },
    RelationRule { from: "BoardView", relation: "projects", to: "Ticket", cardinality: "0..5", direction: "forward" },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum TicketOpState {
    Pending,
    Succeeded,
    Failed,
    Unknown,
    Superseded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum TicketOpEvent {
    ConfirmProviderSuccess,
    RecordDefinitiveRejection,
    RecordAmbiguousOutcome,
    ReconcileManualSuccess,
    SupersedeStateIntent,
}

pub struct TicketOpFacts {
    pub has_attribution_evidence: bool,
    pub is_state_mutation: bool,
}

fn allow_ticket_step(_facts: &TicketOpFacts) -> Result<(), &'static str> {
    Ok(())
}

fn require_attribution_evidence(facts: &TicketOpFacts) -> Result<(), &'static str> {
    if facts.has_attribution_evidence {
        Ok(())
    } else {
        Err("TICKET_ATTRIBUTION_EVIDENCE_REQUIRED")
    }
}

fn require_state_mutation(facts: &TicketOpFacts) -> Result<(), &'static str> {
    if facts.is_state_mutation {
        Ok(())
    } else {
        Err("TICKET_SUPERSEDE_ONLY_FOR_STATE_OPS")
    }
}

// @table:transitions object=TicketOperation module=zterm_v2 initial=Pending
pub const TICKET_OPERATION_TRANSITIONS: &[TransitionRule<TicketOpState, TicketOpEvent, TicketOpFacts>] = &[
    TransitionRule {
        from: TicketOpState::Pending,
        op: TicketOpEvent::ConfirmProviderSuccess,
        to: TicketOpState::Succeeded,
        guard: allow_ticket_step,
    },
    TransitionRule {
        from: TicketOpState::Pending,
        op: TicketOpEvent::RecordDefinitiveRejection,
        to: TicketOpState::Failed,
        guard: allow_ticket_step,
    },
    TransitionRule {
        from: TicketOpState::Pending,
        op: TicketOpEvent::RecordAmbiguousOutcome,
        to: TicketOpState::Unknown,
        guard: allow_ticket_step,
    },
    TransitionRule {
        from: TicketOpState::Pending,
        op: TicketOpEvent::SupersedeStateIntent,
        to: TicketOpState::Superseded,
        guard: require_state_mutation,
    },
    TransitionRule {
        from: TicketOpState::Unknown,
        op: TicketOpEvent::ReconcileManualSuccess,
        to: TicketOpState::Succeeded,
        guard: require_attribution_evidence,
    },
    TransitionRule {
        from: TicketOpState::Unknown,
        op: TicketOpEvent::SupersedeStateIntent,
        to: TicketOpState::Superseded,
        guard: require_state_mutation,
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeliveryReceiptState {
    Accepted,
    RemoteStored,
    Delivered,
    Consumed,
    Expired,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeliveryReceiptEvent {
    RecordRemoteStored,
    RecordHostDelivered,
    RecordMemberConsumed,
    MarkTimeoutExpired,
    MarkTerminalFailure,
}

pub struct DeliveryReceiptFacts {
    pub within_deadline: bool,
}

fn require_within_deadline(facts: &DeliveryReceiptFacts) -> Result<(), &'static str> {
    if facts.within_deadline {
        Ok(())
    } else {
        Err("DELIVERY_DEADLINE_EXPIRED")
    }
}

fn allow_receipt_terminal(_facts: &DeliveryReceiptFacts) -> Result<(), &'static str> {
    Ok(())
}

// @table:transitions object=MessageReceipt module=zterm_v2 initial=Accepted
pub const DELIVERY_RECEIPT_TRANSITIONS: &[TransitionRule<DeliveryReceiptState, DeliveryReceiptEvent, DeliveryReceiptFacts>] = &[
    TransitionRule {
        from: DeliveryReceiptState::Accepted,
        op: DeliveryReceiptEvent::RecordRemoteStored,
        to: DeliveryReceiptState::RemoteStored,
        guard: require_within_deadline,
    },
    TransitionRule {
        from: DeliveryReceiptState::RemoteStored,
        op: DeliveryReceiptEvent::RecordHostDelivered,
        to: DeliveryReceiptState::Delivered,
        guard: require_within_deadline,
    },
    TransitionRule {
        from: DeliveryReceiptState::Delivered,
        op: DeliveryReceiptEvent::RecordMemberConsumed,
        to: DeliveryReceiptState::Consumed,
        guard: require_within_deadline,
    },
    TransitionRule {
        from: DeliveryReceiptState::Accepted,
        op: DeliveryReceiptEvent::MarkTimeoutExpired,
        to: DeliveryReceiptState::Expired,
        guard: allow_receipt_terminal,
    },
    TransitionRule {
        from: DeliveryReceiptState::RemoteStored,
        op: DeliveryReceiptEvent::MarkTimeoutExpired,
        to: DeliveryReceiptState::Expired,
        guard: allow_receipt_terminal,
    },
    TransitionRule {
        from: DeliveryReceiptState::Accepted,
        op: DeliveryReceiptEvent::MarkTerminalFailure,
        to: DeliveryReceiptState::Failed,
        guard: allow_receipt_terminal,
    },
];

pub struct V2PermissionRule {
    pub actor: &'static str,
    pub channel: &'static str,
    pub target: &'static str,
    pub effect: &'static str,
    pub guard: fn(&V2AuthFacts) -> bool,
}

pub struct V2AuthFacts {
    pub v2_authenticated: bool,
    pub accounts_session_valid: bool,
    pub scope_authorized: bool,
}

fn public_health_always(_facts: &V2AuthFacts) -> bool {
    true
}

fn require_v2_auth(facts: &V2AuthFacts) -> bool {
    facts.v2_authenticated
}

fn require_v2_and_accounts(facts: &V2AuthFacts) -> bool {
    facts.v2_authenticated && facts.accounts_session_valid
}

fn require_scoped_resource_grant(facts: &V2AuthFacts) -> bool {
    facts.v2_authenticated && facts.accounts_session_valid && facts.scope_authorized
}

// @table:permissions module=zterm_v2
pub const V2_PERMISSIONS: &[V2PermissionRule] = &[
    V2PermissionRule {
        actor: "any_caller",
        channel: "http_v2",
        target: "daemon.liveness",
        effect: "allow",
        guard: public_health_always,
    },
    V2PermissionRule {
        actor: "v2_operator",
        channel: "http_v2",
        target: "daemon.dagpipe",
        effect: "allow",
        guard: public_health_always,
    },
    V2PermissionRule {
        actor: "v2_operator",
        channel: "http_v2",
        target: "accounts.session",
        effect: "allow",
        guard: require_v2_auth,
    },
    V2PermissionRule {
        actor: "account_holder",
        channel: "http_v2",
        target: "machines.directory",
        effect: "allow",
        guard: require_v2_and_accounts,
    },
    V2PermissionRule {
        actor: "workspace_member",
        channel: "http_v2",
        target: "workspace.control_plane",
        effect: "allow",
        guard: require_scoped_resource_grant,
    },
    V2PermissionRule {
        actor: "workspace_member",
        channel: "sse_v2",
        target: "terminal.stream_and_input",
        effect: "allow",
        guard: require_scoped_resource_grant,
    },
];

pub struct V2ProtocolRoute {
    pub wire: &'static str,
    pub canonical: &'static str,
    pub target_op: &'static str,
}

// @table:protocols protocol=v2_daemon_http direction=inbound module=zterm_v2
pub const V2_HTTP_PROTOCOLS: &[V2ProtocolRoute] = &[
    V2ProtocolRoute { wire: "GET /api/health", canonical: "daemon.health", target_op: "daemon.health" },
    V2ProtocolRoute { wire: "GET /api/dagpipe", canonical: "daemon.dagpipe_inspect", target_op: "daemon.dagpipe_inspect" },
    V2ProtocolRoute { wire: "POST /api/auth/login", canonical: "daemon.auth.login", target_op: "accounts.verify_session" },
    V2ProtocolRoute { wire: "GET /api/auth/session", canonical: "daemon.auth.session", target_op: "accounts.verify_session" },
    V2ProtocolRoute { wire: "POST /api/auth/logout", canonical: "daemon.auth.logout", target_op: "accounts.verify_session" },
    V2ProtocolRoute { wire: "POST /api/accounts/login", canonical: "accounts.login", target_op: "accounts.login" },
    V2ProtocolRoute { wire: "GET /api/accounts/session", canonical: "accounts.session", target_op: "accounts.verify_session" },
    V2ProtocolRoute { wire: "POST /api/accounts/logout", canonical: "accounts.logout", target_op: "accounts.verify_session" },
    V2ProtocolRoute { wire: "GET /api/machines", canonical: "machines.list", target_op: "accounts.list_machines" },
    V2ProtocolRoute { wire: "POST /api/machines/:id/connect", canonical: "machines.connect", target_op: "connections.connect_machine" },
    V2ProtocolRoute { wire: "GET /api/machines/:id/connection", canonical: "machines.observe", target_op: "connections.connect_machine" },
    V2ProtocolRoute { wire: "POST /api/machines/:id/recover", canonical: "machines.recover", target_op: "connections.connect_machine" },
    V2ProtocolRoute { wire: "POST /api/machines/:id/disconnect", canonical: "machines.disconnect", target_op: "connections.connect_machine" },
    V2ProtocolRoute { wire: "GET /api/machines/:id/sessions", canonical: "machines.sessions", target_op: "connections.open_channel" },
    V2ProtocolRoute { wire: "GET /api/terminal/stream", canonical: "terminal.stream", target_op: "terminal.admit_stream" },
    V2ProtocolRoute { wire: "POST /api/terminal/input", canonical: "terminal.input", target_op: "terminal.forward_input" },
    V2ProtocolRoute { wire: "GET /api/workspaces", canonical: "workspaces.list", target_op: "organization.create_workspace" },
    V2ProtocolRoute { wire: "GET /api/workspaces/:id/tree", canonical: "workspaces.tree", target_op: "organization.create_group" },
    V2ProtocolRoute { wire: "POST /api/workspaces/:id/resolve", canonical: "workspaces.resolve", target_op: "routing.resolve_member" },
    V2ProtocolRoute { wire: "GET /api/workspaces/:id/goals", canonical: "goals.list", target_op: "goals.manage_goal" },
    V2ProtocolRoute { wire: "GET /api/workspaces/:id/tickets", canonical: "tickets.list", target_op: "tickets.mutate_ticket" },
    V2ProtocolRoute { wire: "GET /api/workspaces/:id/board", canonical: "board.query", target_op: "board.query_manager_board" },
];

pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}

pub struct MachineLinkOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
}

pub fn machine_link_chip() -> Result<&'static MachineLinkOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<MachineLinkOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("Account", "owns", "MachineLink")?;
        Ok(MachineLinkOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub struct PeerBindingOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
}

pub fn peer_binding_chip() -> Result<&'static PeerBindingOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<PeerBindingOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("Peer", "owns", "MemberBinding")?;
        Ok(PeerBindingOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub struct DeliveryAttemptOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub receipt_transitions:
        Transitions<'static, DeliveryReceiptState, DeliveryReceiptEvent, DeliveryReceiptFacts>,
}

pub fn delivery_attempt_chip() -> Result<&'static DeliveryAttemptOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<DeliveryAttemptOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("Message", "owns", "DeliveryAttempt")?;
        Ok(DeliveryAttemptOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
            receipt_transitions: m.transitions("MessageReceipt", DELIVERY_RECEIPT_TRANSITIONS)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub struct TicketOperationOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, TicketOpState, TicketOpEvent, TicketOpFacts>,
}

pub fn ticket_operation_chip() -> Result<&'static TicketOperationOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<TicketOperationOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("Goal", "owns", "TicketOperation")?;
        Ok(TicketOperationOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
            transitions: m.transitions("TicketOperation", TICKET_OPERATION_TRANSITIONS)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub fn board_projection_relation() -> Result<BoundRelation<'static>, &'static str> {
    let m = model()?;
    m.relation("BoardView", "projects", "Ticket")?.bind("forward")
}

pub fn authorize_v2_route(
    channel: &str,
    target: &str,
    facts: &V2AuthFacts,
) -> Result<(), &'static str> {
    table_engine::authorize(
        V2_PERMISSIONS,
        |row| row.channel == channel && row.target == target,
        |row| row.effect == "allow",
        "V2_PERMISSION_DENIED",
        |row| {
            if (row.guard)(facts) {
                Ok(())
            } else {
                Err("V2_PERMISSION_GUARD_REJECTED")
            }
        },
    )
    .map(|_| ())
}
