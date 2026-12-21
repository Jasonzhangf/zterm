//! Authoritative V1 Daemon Ontology, Relations, Permissions, Protocols, and
//! Stateful Transitions bound once through `pipeline_runtime::ontology::Ontology`
//! and `appsdk-table-engine`.

use pipeline_runtime::ontology::{
    BoundRelation, ObjectRule, Ontology, Ownership, RelationRule, TransitionRule, Transitions,
};
use std::sync::OnceLock;

#[cfg(test)]
pub const MAX_REGISTERED_APP_LEASES: usize = 64;

// @table:objects module=daemon_lite
pub const OBJECTS: &[ObjectRule] = &[
    ObjectRule::new(
        "DaemonHost",
        "daemonHostId",
        "~/.zterm/config.json",
        "status,/health",
        "daemon",
        false,
    ),
    ObjectRule::new(
        "RelayBinding",
        "relayHostId",
        "~/.zterm/config.json",
        "/v1/auth/status",
        "relay",
        true,
    ),
    ObjectRule::new(
        "TerminalSession",
        "sessionName",
        "pty/tmux",
        "terminal-sessions-list",
        "pty",
        true,
    ),
    ObjectRule::new(
        "RegisteredAppLease",
        "appId",
        "public_v1::apps",
        "/v1/apps",
        "public_v1",
        true,
    ),
    ObjectRule::new(
        "PeerMessage",
        "messageId",
        "~/.zterm/public-v1-state.json",
        "/v1/messages",
        "public_v1",
        true,
    ),
    ObjectRule::new(
        "FileTransfer",
        "requestId",
        "~/.zterm/uploads",
        "/api/transfers",
        "transfer",
        true,
    ),
    ObjectRule::new(
        "DeliveryAttachment",
        "attachmentId",
        "~/.zterm/deliveries/queue.json",
        "/api/deliveries",
        "delivery",
        true,
    ),
    ObjectRule::new(
        "RemoteWindowStream",
        "streamId",
        "zterm-media-rs",
        "remote-window-targets",
        "media_bridge",
        true,
    ),
    ObjectRule::new("DaemonPasteImagePolicy", "policyId", "operators::transfer::PASTE_IMAGE_DECISION_SPEC", "/api/transfers/paste-image", "daemon-transfer", false),
    ObjectRule::new("CatalogRead", "requestId", "operators::remote_window_catalog::CATALOG_READ", "remote-window-targets-response", "remote_window_catalog", false),
    ObjectRule::new(
        "FileHubItem",
        "itemId",
        "~/.zterm/file-hub-config.json",
        "/v1/file-hub/items",
        "file_hub",
        true,
    ),
    ObjectRule::new(
        "Graph",
        "id",
        "DAGPipe",
        "dagpipe-inspect",
        "dagpipe",
        false,
    ),
    ObjectRule::new(
        "WindowsUnlockPolicy",
        "policyId",
        "operators::windows_unlock::UNLOCK_REQUEST_DECISION_RULES",
        "remote-window-unlock-response",
        "windows_unlock",
        false,
    ),
    ObjectRule::new(
        "MuxProtocolFrame",
        "frameType",
        "skeleton::protocol::MUX_OUTER_FRAME_RULES",
        "mux-channel-message",
        "protocol",
        false,
    ),
    ObjectRule::new(
        "WsTransportPolicy",
        "policyId",
        "skeleton::ws::WS_INNER_DISPATCH_RULES",
        "/ws,/updates/:filename",
        "ws",
        false,
    ),
    ObjectRule::new(
        "WsTransferPolicy",
        "policyId",
        "operators::transfer::ws::WS_TRANSFER_ROUTE_RULES",
        "file-upload-start,file-download-request",
        "transfer_ws",
        false,
    ),
    ObjectRule::new(
        "PublicV1HttpPolicy",
        "policyId",
        "skeleton::public_v1_http::PEER_DELIVER_DECISION_RULES",
        "/v1/peer/deliver",
        "public_v1_http",
        false,
    ),
];

// @table:relations module=daemon_lite
pub const RELATIONS: &[RelationRule] = &[
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "RelayBinding",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "TerminalSession",
        cardinality: "0..256",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "RegisteredAppLease",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "PeerMessage",
        cardinality: "0..128",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "FileTransfer",
        cardinality: "0..64",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransfer",
        relation: "decides_via",
        to: "DaemonPasteImagePolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "DeliveryAttachment",
        cardinality: "0..512",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "RemoteWindowStream",
        cardinality: "0..16",
        direction: "downward",
    },
    RelationRule {
        from: "RemoteWindowStream",
        relation: "authorizes_catalog_via",
        to: "CatalogRead",
        cardinality: "0..8",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "owns",
        to: "FileHubItem",
        cardinality: "0..4096",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "exposes",
        to: "Graph",
        cardinality: "1..*",
        direction: "forward",
    },
    RelationRule {
        from: "RemoteWindowStream",
        relation: "unlocks_via",
        to: "WindowsUnlockPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "routes_via",
        to: "MuxProtocolFrame",
        cardinality: "1..*",
        direction: "downward",
    },
    RelationRule {
        from: "DaemonHost",
        relation: "authorizes_ws_via",
        to: "WsTransportPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "FileTransfer",
        relation: "dispatches_ws_via",
        to: "WsTransferPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
    RelationRule {
        from: "PeerMessage",
        relation: "delivers_http_via",
        to: "PublicV1HttpPolicy",
        cardinality: "1..1",
        direction: "downward",
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeliveryState {
    Missing,
    Queued,
    Delivered,
    Acknowledged,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeliveryOp {
    Enqueue,
    DeliverAsset,
    AckReceipt,
}

pub struct DeliveryTransitionFacts {
    pub non_empty_payload: bool,
}

fn require_non_empty_payload(facts: &DeliveryTransitionFacts) -> Result<(), &'static str> {
    if facts.non_empty_payload {
        Ok(())
    } else {
        Err("DELIVERY_EMPTY_PAYLOAD")
    }
}

fn allow_delivery_step(_facts: &DeliveryTransitionFacts) -> Result<(), &'static str> {
    Ok(())
}

// @table:transitions object=DeliveryAttachment module=daemon_lite initial=Missing
pub const DELIVERY_TRANSITIONS: &[TransitionRule<DeliveryState, DeliveryOp, DeliveryTransitionFacts>] = &[
    TransitionRule {
        from: DeliveryState::Missing,
        op: DeliveryOp::Enqueue,
        to: DeliveryState::Queued,
        guard: require_non_empty_payload,
    },
    TransitionRule {
        from: DeliveryState::Queued,
        op: DeliveryOp::DeliverAsset,
        to: DeliveryState::Delivered,
        guard: allow_delivery_step,
    },
    TransitionRule {
        from: DeliveryState::Delivered,
        op: DeliveryOp::DeliverAsset,
        to: DeliveryState::Delivered,
        guard: allow_delivery_step,
    },
    TransitionRule {
        from: DeliveryState::Acknowledged,
        op: DeliveryOp::DeliverAsset,
        to: DeliveryState::Acknowledged,
        guard: allow_delivery_step,
    },
    TransitionRule {
        from: DeliveryState::Queued,
        op: DeliveryOp::AckReceipt,
        to: DeliveryState::Acknowledged,
        guard: allow_delivery_step,
    },
    TransitionRule {
        from: DeliveryState::Delivered,
        op: DeliveryOp::AckReceipt,
        to: DeliveryState::Acknowledged,
        guard: allow_delivery_step,
    },
    TransitionRule {
        from: DeliveryState::Acknowledged,
        op: DeliveryOp::AckReceipt,
        to: DeliveryState::Acknowledged,
        guard: allow_delivery_step,
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum AppLeaseState {
    Unregistered,
    Active,
    Offline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum AppLeaseOp {
    Register,
    Heartbeat,
    Expire,
    Unregister,
}

pub struct AppLeaseFacts {
    pub has_valid_identity: bool,
    pub ttl_within_bounds: bool,
}

fn valid_lease_grant(facts: &AppLeaseFacts) -> Result<(), &'static str> {
    if !facts.has_valid_identity {
        return Err("APP_LEASE_IDENTITY_REQUIRED");
    }
    if !facts.ttl_within_bounds {
        return Err("APP_LEASE_TTL_OUT_OF_RANGE");
    }
    Ok(())
}

fn allow_lease_lifecycle(_facts: &AppLeaseFacts) -> Result<(), &'static str> {
    Ok(())
}

// @table:transitions object=RegisteredAppLease module=daemon_lite initial=Unregistered
pub const APP_LEASE_TRANSITIONS: &[TransitionRule<AppLeaseState, AppLeaseOp, AppLeaseFacts>] = &[
    TransitionRule {
        from: AppLeaseState::Unregistered,
        op: AppLeaseOp::Register,
        to: AppLeaseState::Active,
        guard: valid_lease_grant,
    },
    TransitionRule {
        from: AppLeaseState::Active,
        op: AppLeaseOp::Register,
        to: AppLeaseState::Active,
        guard: valid_lease_grant,
    },
    TransitionRule {
        from: AppLeaseState::Offline,
        op: AppLeaseOp::Register,
        to: AppLeaseState::Active,
        guard: valid_lease_grant,
    },
    TransitionRule {
        from: AppLeaseState::Active,
        op: AppLeaseOp::Heartbeat,
        to: AppLeaseState::Active,
        guard: valid_lease_grant,
    },
    TransitionRule {
        from: AppLeaseState::Offline,
        op: AppLeaseOp::Heartbeat,
        to: AppLeaseState::Active,
        guard: valid_lease_grant,
    },
    TransitionRule {
        from: AppLeaseState::Active,
        op: AppLeaseOp::Expire,
        to: AppLeaseState::Offline,
        guard: allow_lease_lifecycle,
    },
    TransitionRule {
        from: AppLeaseState::Active,
        op: AppLeaseOp::Unregister,
        to: AppLeaseState::Unregistered,
        guard: allow_lease_lifecycle,
    },
    TransitionRule {
        from: AppLeaseState::Offline,
        op: AppLeaseOp::Unregister,
        to: AppLeaseState::Unregistered,
        guard: allow_lease_lifecycle,
    },
];

pub struct PermissionRule {
    pub actor: &'static str,
    pub channel: &'static str,
    pub target: &'static str,
    pub effect: &'static str,
    pub guard: fn(&AuthFacts) -> bool,
}

pub struct AuthFacts {
    pub token_matches: bool,
}

fn token_verified(facts: &AuthFacts) -> bool {
    facts.token_matches
}

fn cli_local_always(_facts: &AuthFacts) -> bool {
    true
}

// @table:permissions module=daemon_lite
pub const PERMISSIONS: &[PermissionRule] = &[
    PermissionRule {
        actor: "local_operator",
        channel: "cli",
        target: "daemon.control",
        effect: "allow",
        guard: cli_local_always,
    },
    PermissionRule {
        actor: "authenticated_client",
        channel: "http_v1",
        target: "public_v1.api",
        effect: "allow",
        guard: token_verified,
    },
    PermissionRule {
        actor: "authenticated_client",
        channel: "ws_mux",
        target: "mux.session",
        effect: "allow",
        guard: token_verified,
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WsRouteDomain {
    Transfer,
    Delivery,
    Catalog,
}

pub struct WsProtocolRoute {
    pub wire: &'static str,
    pub canonical: &'static str,
    pub domain: WsRouteDomain,
}

// @table:protocols protocol=daemon_ws direction=route module=daemon_lite
pub const WS_PROTOCOL_ROUTES: &[WsProtocolRoute] = &[
    WsProtocolRoute {
        wire: "remote-window-targets-request",
        canonical: "catalog.list_targets",
        domain: WsRouteDomain::Catalog,
    },
    WsProtocolRoute {
        wire: "pending-attachments-query",
        canonical: "delivery.query_pending",
        domain: WsRouteDomain::Delivery,
    },
    WsProtocolRoute {
        wire: "attachment-history-query",
        canonical: "delivery.query_history",
        domain: WsRouteDomain::Delivery,
    },
    WsProtocolRoute {
        wire: "attachment-asset-request",
        canonical: "delivery.fetch_asset",
        domain: WsRouteDomain::Delivery,
    },
    WsProtocolRoute {
        wire: "attachment-receipt",
        canonical: "delivery.ack_receipt",
        domain: WsRouteDomain::Delivery,
    },
    WsProtocolRoute {
        wire: "file-list-request",
        canonical: "transfer.list_files",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "file-create-directory-request",
        canonical: "transfer.mkdir",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "file-upload-start",
        canonical: "transfer.upload_start",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "file-upload-chunk",
        canonical: "transfer.upload_chunk",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "file-upload-end",
        canonical: "transfer.upload_end",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "file-download-request",
        canonical: "transfer.download",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "paste-image",
        canonical: "transfer.paste_image",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "paste-image-from-upload",
        canonical: "transfer.paste_from_upload",
        domain: WsRouteDomain::Transfer,
    },
    WsProtocolRoute {
        wire: "attach-file-start",
        canonical: "transfer.attach_start",
        domain: WsRouteDomain::Transfer,
    },
];

pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}

pub struct DeliveryOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, DeliveryState, DeliveryOp, DeliveryTransitionFacts>,
}

pub fn delivery_chip() -> Result<&'static DeliveryOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<DeliveryOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("DaemonHost", "owns", "DeliveryAttachment")?;
        Ok(DeliveryOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
            transitions: m.transitions("DeliveryAttachment", DELIVERY_TRANSITIONS)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub struct TransferOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
}

pub fn transfer_chip() -> Result<&'static TransferOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<TransferOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("DaemonHost", "owns", "FileTransfer")?;
        Ok(TransferOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub struct AppLeaseOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, AppLeaseState, AppLeaseOp, AppLeaseFacts>,
}

pub fn app_lease_chip() -> Result<&'static AppLeaseOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<AppLeaseOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("DaemonHost", "owns", "RegisteredAppLease")?;
        Ok(AppLeaseOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
            transitions: m.transitions("RegisteredAppLease", APP_LEASE_TRANSITIONS)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum FileHubState {
    Missing,
    Active,
    Deleted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum FileHubOp {
    Publish,
    Delete,
}

pub struct FileHubTransitionFacts {
    pub has_file_name: bool,
    pub has_storage_backend: bool,
}

fn require_valid_file_hub_publish(facts: &FileHubTransitionFacts) -> Result<(), &'static str> {
    if !facts.has_file_name {
        return Err("FILE_HUB_FILENAME_REQUIRED");
    }
    if !facts.has_storage_backend {
        return Err("FILE_HUB_STORAGE_UNCONFIGURED");
    }
    Ok(())
}

fn allow_file_hub_step(_facts: &FileHubTransitionFacts) -> Result<(), &'static str> {
    Ok(())
}

// @table:transitions object=FileHubItem module=daemon_lite initial=Missing
pub const FILE_HUB_TRANSITIONS: &[TransitionRule<FileHubState, FileHubOp, FileHubTransitionFacts>] = &[
    TransitionRule {
        from: FileHubState::Missing,
        op: FileHubOp::Publish,
        to: FileHubState::Active,
        guard: require_valid_file_hub_publish,
    },
    TransitionRule {
        from: FileHubState::Active,
        op: FileHubOp::Publish,
        to: FileHubState::Active,
        guard: require_valid_file_hub_publish,
    },
    TransitionRule {
        from: FileHubState::Active,
        op: FileHubOp::Delete,
        to: FileHubState::Deleted,
        guard: allow_file_hub_step,
    },
];

pub struct FileHubOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, FileHubState, FileHubOp, FileHubTransitionFacts>,
}

pub fn file_hub_chip() -> Result<&'static FileHubOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<FileHubOntologyChip, &'static str>> = OnceLock::new();
    CHIP.get_or_init(|| {
        let m = model()?;
        let rel = m.relation("DaemonHost", "owns", "FileHubItem")?;
        Ok(FileHubOntologyChip {
            population: rel.bind("downward")?,
            ownership: Ownership::bind(rel.from, rel.rule, rel.to)?,
            transitions: m.transitions("FileHubItem", FILE_HUB_TRANSITIONS)?,
        })
    })
    .as_ref()
    .map_err(|e| *e)
}

pub fn authorize_channel(channel: &str, target: &str, token_matches: bool) -> Result<(), &'static str> {
    let facts = AuthFacts { token_matches };
    table_engine::authorize(
        PERMISSIONS,
        |row| row.channel == channel && row.target == target,
        |row| row.effect == "allow",
        "DAEMON_PERMISSION_DENIED",
        |row| {
            (row.guard)(&facts)
                .then_some(())
                .ok_or("DAEMON_AUTH_TOKEN_INVALID")
        },
    )
    .map(|_| ())
}

pub fn resolve_ws_route(wire_type: &str) -> Result<Option<&'static WsProtocolRoute>, &'static str> {
    table_engine::find_rule(WS_PROTOCOL_ROUTES, |r| r.wire == wire_type)
}

/// One authoritative `@table:chips` row per compiled circuit in this crate.
#[allow(dead_code)]
pub struct ChipRegistryRow {
    pub chip_id: &'static str,
    pub tier: &'static str,
    pub cold_policy: &'static str,
    pub in_port: &'static str,
    pub out_port: &'static str,
    pub effect: &'static str,
    pub owner: &'static str,
    pub sealed_ref: &'static str,
}

// @table:chips module=chip_registry
#[allow(dead_code)]
pub const CHIP_REGISTRY: &[ChipRegistryRow] = &[
    ChipRegistryRow {
        chip_id: "daemon.delivery.enqueue",
        tier: "L2",
        cold_policy: "DeliveryColdCtx",
        in_port: "request",
        out_port: "queued_delivery",
        effect: "Write",
        owner: "packages/daemon-lite/src/operators/delivery.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.delivery.receipt",
        tier: "L2",
        cold_policy: "DeliveryColdCtx",
        in_port: "request",
        out_port: "committed",
        effect: "Write",
        owner: "packages/daemon-lite/src/operators/delivery.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.public_v1.file_hub_publish",
        tier: "L2",
        cold_policy: "FileHubPublishPolicy",
        in_port: "publish_request",
        out_port: "manifest_plan",
        effect: "Read",
        owner: "packages/daemon-lite/src/operators/file_hub.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.public_v1.app_lease",
        tier: "L2",
        cold_policy: "AppLeaseColdCtx",
        in_port: "request",
        out_port: "lease_granted",
        effect: "Write",
        owner: "packages/daemon-lite/src/operators/public_v1.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.transfer.paste_image",
        tier: "L2",
        cold_policy: "PastePipelineColdCtx",
        in_port: "request",
        out_port: "prepared_action",
        effect: "Read",
        owner: "packages/daemon-lite/src/operators/transfer/mod.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.transfer.commit_upload",
        tier: "L2",
        cold_policy: "UploadCommitColdCtx",
        in_port: "candidate",
        out_port: "committed",
        effect: "Write",
        owner: "packages/daemon-lite/src/operators/transfer/mod.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.cli.dispatch",
        tier: "L2",
        cold_policy: "DaemonCliColdPolicy",
        in_port: "argv",
        out_port: "outcome",
        effect: "External",
        owner: "packages/daemon-lite/src/skeleton/mod.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.unlock.evaluate_request",
        tier: "L2",
        cold_policy: "UnlockPolicyTable",
        in_port: "request_facts",
        out_port: "unlock_plan",
        effect: "Pure",
        owner: "packages/daemon-lite/src/operators/windows_unlock.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.protocol.route_frame",
        tier: "L2",
        cold_policy: "MuxProtocolPolicyTable",
        in_port: "raw_frame",
        out_port: "frame_route",
        effect: "Pure",
        owner: "packages/daemon-lite/src/skeleton/mux_protocol_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.protocol.adaptive_width_plan",
        tier: "L2",
        cold_policy: "MuxProtocolPolicyTable",
        in_port: "width_facts",
        out_port: "width_action",
        effect: "Pure",
        owner: "packages/daemon-lite/src/skeleton/mux_protocol_policy.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.ws.auth_and_route",
        tier: "L2",
        cold_policy: "WsTransportPolicyTable",
        in_port: "auth_request",
        out_port: "auth_decision",
        effect: "Pure",
        owner: "packages/daemon-lite/src/skeleton/ws.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.ws.dispatch_inbound",
        tier: "L2",
        cold_policy: "WsTransportPolicyTable",
        in_port: "inbound_frame",
        out_port: "dispatch_plan",
        effect: "Pure",
        owner: "packages/daemon-lite/src/skeleton/ws.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.transfer.ws_dispatch",
        tier: "L2",
        cold_policy: "WsTransferPolicyTable",
        in_port: "transfer_request",
        out_port: "transfer_plan",
        effect: "Pure",
        owner: "packages/daemon-lite/src/operators/transfer/ws.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.transfer.download_admission",
        tier: "L2",
        cold_policy: "WsTransferPolicyTable",
        in_port: "download_facts",
        out_port: "download_plan",
        effect: "Pure",
        owner: "packages/daemon-lite/src/operators/transfer/ws.rs",
        sealed_ref: "",
    },
    ChipRegistryRow {
        chip_id: "daemon.public_v1.peer_deliver",
        tier: "L2",
        cold_policy: "PublicV1HttpPolicyTable",
        in_port: "peer_deliver_facts",
        out_port: "peer_deliver_plan",
        effect: "Pure",
        owner: "packages/daemon-lite/src/skeleton/public_v1_http.rs",
        sealed_ref: "",
    },
];
