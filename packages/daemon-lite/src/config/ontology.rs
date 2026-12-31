//! Authoritative V1 Daemon Ontology, Relations, Permissions, Protocols, and
//! Stateful Transitions bound once through `pipeline_runtime::ontology::Ontology`
//! and `appsdk-table-engine`.

include!("../../../../rust/crates/zterm-protocol/src/ontology_objects.rs");
include!("generated/ontology_tables.rs");
use pipeline_runtime::ontology::{
    BoundRelation, ObjectRule, Ontology, Ownership, RelationRule, TransitionRule, Transitions,
};
use std::sync::OnceLock;

#[cfg(test)]
pub const MAX_REGISTERED_APP_LEASES: usize = 64;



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


fn cache_chip<T>(
    slot: &'static OnceLock<Result<T, &'static str>>,
    init: impl FnOnce() -> Result<T, &'static str>,
) -> Result<&'static T, &'static str> {
    slot.get_or_init(init).as_ref().map_err(|e| *e)
}

fn bind_population(
    target: &'static str,
) -> Result<(BoundRelation<'static>, Ownership<'static>), &'static str> {
    let m = model()?;
    let rel = m.relation("HostNode", "owns", target)?;
    Ok((
        rel.bind("downward")?,
        Ownership::bind(rel.from, rel.rule, rel.to)?,
    ))
}

pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    cache_chip(&MODEL, || Ontology::load(OBJECTS, RELATIONS))
}

pub struct DeliveryOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, DeliveryState, DeliveryOp, DeliveryTransitionFacts>,
}

pub fn delivery_chip() -> Result<&'static DeliveryOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<DeliveryOntologyChip, &'static str>> = OnceLock::new();
    cache_chip(&CHIP, || {
        let (population, ownership) = bind_population("DeliveryAttachment")?;
        Ok(DeliveryOntologyChip {
            population,
            ownership,
            transitions: model()?.transitions("DeliveryAttachment", DELIVERY_TRANSITIONS)?,
        })
    })
}

pub struct TransferOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
}

pub fn transfer_chip() -> Result<&'static TransferOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<TransferOntologyChip, &'static str>> = OnceLock::new();
    cache_chip(&CHIP, || {
        let (population, ownership) = bind_population("FileTransferJob")?;
        Ok(TransferOntologyChip { population, ownership })
    })
}

pub struct AppLeaseOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, AppLeaseState, AppLeaseOp, AppLeaseFacts>,
}

pub fn app_lease_chip() -> Result<&'static AppLeaseOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<AppLeaseOntologyChip, &'static str>> = OnceLock::new();
    cache_chip(&CHIP, || {
        let (population, ownership) = bind_population("AppLease")?;
        Ok(AppLeaseOntologyChip {
            population,
            ownership,
            transitions: model()?.transitions("AppLease", APP_LEASE_TRANSITIONS)?,
        })
    })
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


pub struct FileHubOntologyChip {
    pub population: BoundRelation<'static>,
    pub ownership: Ownership<'static>,
    pub transitions: Transitions<'static, FileHubState, FileHubOp, FileHubTransitionFacts>,
}

pub fn file_hub_chip() -> Result<&'static FileHubOntologyChip, &'static str> {
    static CHIP: OnceLock<Result<FileHubOntologyChip, &'static str>> = OnceLock::new();
    cache_chip(&CHIP, || {
        let (population, ownership) = bind_population("FileHubItem")?;
        Ok(FileHubOntologyChip {
            population,
            ownership,
            transitions: model()?.transitions("FileHubItem", FILE_HUB_TRANSITIONS)?,
        })
    })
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

pub fn transition_app_lease_expire(current_status: &str) -> Result<&'static str, &'static str> {
    let from = if current_status == "offline" {
        AppLeaseState::Offline
    } else {
        AppLeaseState::Active
    };
    let next = app_lease_chip()?.transitions.transition(
        from,
        AppLeaseOp::Expire,
        &AppLeaseFacts {
            has_valid_identity: true,
            ttl_within_bounds: true,
        },
    )?;
    Ok(match next {
        AppLeaseState::Offline => "offline",
        AppLeaseState::Active => "online",
        AppLeaseState::Unregistered => "unregistered",
    })
}

pub fn transition_inbound_delivery_ready(current_status: &str) -> Result<&'static str, &'static str> {
    let from = match current_status {
        "target_app_offline" => DeliveryState::Queued,
        "delivered" => DeliveryState::Delivered,
        "acknowledged" => DeliveryState::Acknowledged,
        _ => DeliveryState::Queued,
    };
    let next = delivery_chip()?.transitions.transition(
        from,
        DeliveryOp::DeliverAsset,
        &DeliveryTransitionFacts {
            non_empty_payload: true,
        },
    )?;
    Ok(match next {
        DeliveryState::Delivered => "delivered",
        DeliveryState::Queued => "target_app_offline",
        DeliveryState::Acknowledged => "acknowledged",
        DeliveryState::Missing => "missing",
    })
}


