//! DAGpipe Phase 2 compile-time 4-slot `#[compile_chips(typed)]` circuits for
//! Relay account peer routing and daemon connection channel catalog settlement.
//! Zero dynamic JSON-DOM `Runtime::new` / `Registry` interpretation.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub const RELAY_GRAPH_ID: &str = "relay.account_peer_route";
pub const DAEMON_CONNECTION_CATALOG_GRAPH_ID: &str = "daemon.connection_channel_catalog";
pub const PHASE2_GRAPH_VERSION: &str = "0.1";

// ---------------------------------------------------------------------------
// 1. Relay Account Peer Route (`relay.account_peer_route.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct RelayPeerRouteColdPolicy {
    pub anon_account_id: &'static str,
    pub default_device_id: &'static str,
    pub default_platform: &'static str,
    pub excluded_route_token: &'static str,
    pub resume_action: &'static str,
    pub ready_state: &'static str,
    pub validated_state: &'static str,
}

pub const DEFAULT_RELAY_PEER_ROUTE_COLD_POLICY: RelayPeerRouteColdPolicy =
    RelayPeerRouteColdPolicy {
        anon_account_id: "anon",
        default_device_id: "zterm-android-client",
        default_platform: "android",
        excluded_route_token: "auth-failure",
        resume_action: "resume",
        ready_state: "ready",
        validated_state: "validated",
    };

#[derive(Debug, Clone)]
pub struct RelayPeerRouteHotInput {
    pub account_id: String,
    pub auth_token: String,
    pub relay_enabled: bool,
    pub device_id: String,
    pub platform: String,
    pub device_routes: Vec<String>,
    pub path_priority: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct PublishedRelayDirectory {
    pub account_id: String,
    pub relay_enabled: bool,
    pub device_id: String,
    pub platform: String,
    pub device_routes: Vec<String>,
    pub path_priority: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct IssuedRelayPeerLease {
    pub account_id: String,
    pub device_id: String,
    pub platform: String,
    pub device_routes: Vec<String>,
    pub lease_id: String,
    pub target_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayPeerRouteReceipt {
    pub account_id: String,
    pub device_id: String,
    pub platform: String,
    pub device_routes: Vec<String>,
    pub lease_id: String,
    pub target_key: String,
    pub resume_action: &'static str,
    pub ready_state: &'static str,
    pub validated_state: &'static str,
}

fn chip_login_and_publish_relay_device(
    cold: &RelayPeerRouteColdPolicy,
    hot: RelayPeerRouteHotInput,
) -> Result<PublishedRelayDirectory, String> {
    if hot.account_id.is_empty() && hot.auth_token.is_empty() {
        return Err("relay login requires account credentials".into());
    }
    let account_id = if hot.account_id.is_empty() {
        cold.anon_account_id.to_string()
    } else {
        hot.account_id
    };
    let device_id = if hot.device_id.is_empty() {
        cold.default_device_id.to_string()
    } else {
        hot.device_id
    };
    let platform = if hot.platform.is_empty() {
        cold.default_platform.to_string()
    } else {
        hot.platform
    };
    Ok(PublishedRelayDirectory {
        account_id,
        relay_enabled: hot.relay_enabled,
        device_id,
        platform,
        device_routes: hot.device_routes,
        path_priority: hot.path_priority,
    })
}

fn chip_resolve_route_and_issue_lease(
    cold: &RelayPeerRouteColdPolicy,
    dir: PublishedRelayDirectory,
) -> Result<IssuedRelayPeerLease, String> {
    let _ = dir.relay_enabled;
    let selected = dir
        .path_priority
        .iter()
        .filter(|candidate| {
            candidate.as_str() != cold.excluded_route_token && !candidate.is_empty()
        })
        .find(|candidate| dir.device_routes.iter().any(|r| r == *candidate))
        .cloned()
        .ok_or_else(|| "peer lease requires a selected route".to_string())?;
    let lease_id = format!("lease-{}", dir.device_id);
    Ok(IssuedRelayPeerLease {
        account_id: dir.account_id,
        device_id: dir.device_id,
        platform: dir.platform,
        device_routes: dir.device_routes,
        lease_id,
        target_key: selected,
    })
}

fn chip_validate_and_bind_resume_target(
    cold: &RelayPeerRouteColdPolicy,
    issued: IssuedRelayPeerLease,
) -> Result<RelayPeerRouteReceipt, String> {
    Ok(RelayPeerRouteReceipt {
        account_id: issued.account_id,
        device_id: issued.device_id,
        platform: issued.platform,
        device_routes: issued.device_routes,
        lease_id: issued.lease_id,
        target_key: issued.target_key,
        resume_action: cold.resume_action,
        ready_state: cold.ready_state,
        validated_state: cold.validated_state,
    })
}

#[compile_chips(typed)]
pub fn relay_peer_route_chips(
) -> impl CompositeChip<RelayPeerRouteColdPolicy, RelayPeerRouteHotInput, RelayPeerRouteReceipt> {
    StaticChain::bind_chips(
        "relay.account_peer_route.chips",
        "relay_request",
        "relay_resume_receipt",
        [
            Chip::new(
                "login_and_publish_relay_device",
                "relay_request",
                "published_directory",
                Effect::Pure,
                chip_login_and_publish_relay_device,
            ),
            Chip::new(
                "resolve_route_and_issue_lease",
                "published_directory",
                "issued_lease",
                Effect::Pure,
                chip_resolve_route_and_issue_lease,
            ),
            Chip::new(
                "validate_and_bind_resume_target",
                "issued_lease",
                "relay_resume_receipt",
                Effect::Pure,
                chip_validate_and_bind_resume_target,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 2. Daemon Connection Channel Catalog (`daemon.connection_channel_catalog.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct DaemonConnectionColdPolicy {
    pub mux_prefix: &'static str,
    pub physical_subscriber_retained: bool,
    pub zero_subscriber_release: bool,
    pub default_surviving_channel_subscribed: bool,
}

pub const DEFAULT_DAEMON_CONNECTION_COLD_POLICY: DaemonConnectionColdPolicy =
    DaemonConnectionColdPolicy {
        mux_prefix: "mux-",
        physical_subscriber_retained: true,
        zero_subscriber_release: false,
        default_surviving_channel_subscribed: true,
    };

#[derive(Debug, Clone)]
pub struct DaemonConnectionHotInput {
    pub connection_id: String,
    pub mux_enabled: bool,
    pub registered_channel_ids: Vec<String>,
    pub removed_channel_id: Option<String>,
    pub subscription_map_updates: Vec<(String, bool)>,
    pub single_channel_update: Option<(String, bool)>,
}

#[derive(Debug, Clone)]
pub struct NegotiatedMuxRegistry {
    pub connection_id: String,
    pub mux_session_id: String,
    pub registered_channel_ids: Vec<String>,
    pub initial_subscriptions: BTreeMap<String, bool>,
    pub removed_channel_id: Option<String>,
    pub subscription_map_updates: Vec<(String, bool)>,
    pub single_channel_update: Option<(String, bool)>,
}

#[derive(Debug, Clone)]
pub struct ReconciledAndReleasedChannels {
    pub connection_id: String,
    pub mux_session_id: String,
    pub reconciled_by_channel: BTreeMap<String, bool>,
    pub reconciled_body_subscribed: bool,
    pub removed_channel_id: Option<String>,
    pub release_state: &'static str,
    pub surviving_channel_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DaemonConnectionCatalogReceipt {
    pub connection_id: String,
    pub mux_session_id: String,
    pub reconciled_body_subscribed: bool,
    pub removed_channel_id: Option<String>,
    pub release_state: &'static str,
    pub surviving_channel_ids: Vec<String>,
    pub release_by_channel: BTreeMap<String, bool>,
    pub effective_by_channel: BTreeMap<String, bool>,
    pub effective_body_subscribed: bool,
    pub physical_subscriber_retained: bool,
    pub zero_subscriber_release: bool,
}

fn chip_accept_and_negotiate_mux(
    cold: &DaemonConnectionColdPolicy,
    hot: DaemonConnectionHotInput,
) -> Result<NegotiatedMuxRegistry, String> {
    if hot.connection_id.is_empty() {
        return Err("physical connection requires connectionId".into());
    }
    if !hot.mux_enabled {
        return Err("mux negotiation requires muxEnabled".into());
    }
    let mux_session_id = format!("{}{}", cold.mux_prefix, hot.connection_id);
    let mut initial_subscriptions = BTreeMap::new();
    for ch in &hot.registered_channel_ids {
        if !ch.is_empty() {
            initial_subscriptions.insert(ch.clone(), true);
        }
    }
    Ok(NegotiatedMuxRegistry {
        connection_id: hot.connection_id,
        mux_session_id,
        registered_channel_ids: hot.registered_channel_ids,
        initial_subscriptions,
        removed_channel_id: hot.removed_channel_id,
        subscription_map_updates: hot.subscription_map_updates,
        single_channel_update: hot.single_channel_update,
    })
}

fn chip_reconcile_and_unregister_channels(
    _cold: &DaemonConnectionColdPolicy,
    reg: NegotiatedMuxRegistry,
) -> Result<ReconciledAndReleasedChannels, String> {
    let mut reconciled_by_channel = reg.initial_subscriptions;
    for (channel_id, subscribed) in reg.subscription_map_updates {
        if !reconciled_by_channel.contains_key(&channel_id) {
            return Err(format!(
                "channel {channel_id} is not registered on mux session"
            ));
        }
        reconciled_by_channel.insert(channel_id, subscribed);
    }
    if let Some((channel_id, subscribed)) = reg.single_channel_update {
        if !reconciled_by_channel.contains_key(&channel_id) {
            return Err(format!(
                "channel {channel_id} is not registered on mux session"
            ));
        }
        reconciled_by_channel.insert(channel_id, subscribed);
    }
    let reconciled_body_subscribed = reconciled_by_channel.values().any(|&v| v);

    let (removed_channel_id, release_state, surviving_channel_ids) =
        match reg.removed_channel_id.filter(|s| !s.is_empty()) {
            None => (None, "not-requested", reg.registered_channel_ids),
            Some(target_id) => {
                if !reg.registered_channel_ids.iter().any(|ch| ch == &target_id) {
                    return Err(format!(
                        "channel {target_id} is not registered on mux session"
                    ));
                }
                let remaining = reg
                    .registered_channel_ids
                    .into_iter()
                    .filter(|ch| ch != &target_id)
                    .collect::<Vec<_>>();
                (Some(target_id), "released", remaining)
            }
        };

    Ok(ReconciledAndReleasedChannels {
        connection_id: reg.connection_id,
        mux_session_id: reg.mux_session_id,
        reconciled_by_channel,
        reconciled_body_subscribed,
        removed_channel_id,
        release_state,
        surviving_channel_ids,
    })
}

fn chip_settle_physical_subscriber_and_catalog(
    cold: &DaemonConnectionColdPolicy,
    mid: ReconciledAndReleasedChannels,
) -> Result<DaemonConnectionCatalogReceipt, String> {
    let mut release_by_channel = BTreeMap::new();
    let mut effective_by_channel = BTreeMap::new();
    for ch in &mid.surviving_channel_ids {
        if !ch.is_empty() {
            release_by_channel.insert(ch.clone(), true);
            let sub = mid
                .reconciled_by_channel
                .get(ch)
                .copied()
                .unwrap_or(cold.default_surviving_channel_subscribed);
            effective_by_channel.insert(ch.clone(), sub);
        }
    }
    let effective_body_subscribed = effective_by_channel.values().any(|&v| v);

    Ok(DaemonConnectionCatalogReceipt {
        connection_id: mid.connection_id,
        mux_session_id: mid.mux_session_id,
        reconciled_body_subscribed: mid.reconciled_body_subscribed,
        removed_channel_id: mid.removed_channel_id,
        release_state: mid.release_state,
        surviving_channel_ids: mid.surviving_channel_ids,
        release_by_channel,
        effective_by_channel,
        effective_body_subscribed,
        physical_subscriber_retained: cold.physical_subscriber_retained,
        zero_subscriber_release: cold.zero_subscriber_release,
    })
}

#[compile_chips(typed)]
pub fn daemon_connection_catalog_chips() -> impl CompositeChip<
    DaemonConnectionColdPolicy,
    DaemonConnectionHotInput,
    DaemonConnectionCatalogReceipt,
> {
    StaticChain::bind_chips(
        "daemon.connection_channel_catalog.chips",
        "daemon_connection_request",
        "daemon_connection_settlement",
        [
            Chip::new(
                "accept_and_negotiate_mux",
                "daemon_connection_request",
                "negotiated_mux",
                Effect::Pure,
                chip_accept_and_negotiate_mux,
            ),
            Chip::new(
                "reconcile_and_unregister_channels",
                "negotiated_mux",
                "reconciled_channels",
                Effect::Pure,
                chip_reconcile_and_unregister_channels,
            ),
            Chip::new(
                "settle_physical_subscriber_and_catalog",
                "reconciled_channels",
                "daemon_connection_settlement",
                Effect::Pure,
                chip_settle_physical_subscriber_and_catalog,
            ),
        ],
    )
}

pub fn inspect_phase2_chips() -> [Inspection; 4] {
    [
        relay_peer_route_chips().inspect(),
        daemon_connection_catalog_chips().inspect(),
        android_network_retire_chips().inspect(),
        android_send_admission_chips().inspect(),
    ]
}

pub fn compile_phase2_graphs() -> Result<Vec<String>, CompileError> {
    let _ = inspect_phase2_chips();
    Ok(vec![
        format!("{RELAY_GRAPH_ID}@{PHASE2_GRAPH_VERSION}"),
        format!("{DAEMON_CONNECTION_CATALOG_GRAPH_ID}@{PHASE2_GRAPH_VERSION}"),
    ])
}

fn get_obj<'a>(parent: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    parent.get(key).and_then(Value::as_object)
}

pub fn run_phase2_relay_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let creds = get_obj(inputs, "arc.account_credentials").unwrap_or(&empty);
    let settings = get_obj(inputs, "arc.relay_settings").unwrap_or(&empty);
    let caps = get_obj(inputs, "arc.device_capabilities").unwrap_or(&empty);
    let policy = get_obj(inputs, "arc.route_policy").unwrap_or(&empty);

    let device_routes = caps
        .get("routes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let path_priority = policy
        .get("pathPriority")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let hot = RelayPeerRouteHotInput {
        account_id: creds
            .get("accountId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        auth_token: creds
            .get("authToken")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        relay_enabled: settings
            .get("relayEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        device_id: caps
            .get("deviceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        platform: caps
            .get("platform")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        device_routes,
        path_priority,
    };

    Ok(
        match relay_peer_route_chips().run(&DEFAULT_RELAY_PEER_ROUTE_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.account_directory": {
                        "accountId": receipt.account_id,
                        "devices": [{
                            "deviceId": receipt.device_id,
                            "id": receipt.device_id,
                            "connected": true,
                            "platform": receipt.platform,
                            "accountId": receipt.account_id,
                            "published": true,
                            "state": "published",
                            "routes": receipt.device_routes,
                            "capabilities": caps,
                            "role": "client.relay_account.publish_device",
                        }],
                        "state": receipt.ready_state,
                    },
                    "arc.validated_lease": {
                        "leaseId": receipt.lease_id,
                        "targetKey": receipt.target_key,
                        "state": receipt.validated_state,
                    },
                    "arc.resume_plan": {
                        "action": receipt.resume_action,
                        "targetKey": receipt.target_key,
                        "state": receipt.ready_state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

pub fn run_phase2_daemon_connection_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let phys = get_obj(inputs, "arc.physical_connection").unwrap_or(&empty);
    let mux_caps = get_obj(inputs, "arc.mux_capabilities").unwrap_or(&empty);
    let catalog_req = get_obj(inputs, "arc.session_catalog_request").unwrap_or(&empty);
    let removal_req = get_obj(inputs, "arc.channel_removal_request").unwrap_or(&empty);
    let sub_update = get_obj(inputs, "arc.body_subscription_update").unwrap_or(&empty);

    let raw_channels = phys
        .get("channels")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let registered_channel_ids = raw_channels
        .iter()
        .filter_map(|ch| ch.get("channelId").and_then(Value::as_str))
        .map(str::to_string)
        .collect::<Vec<_>>();

    let subscription_map_updates = sub_update
        .get("bodySubscribedByChannel")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| (k.clone(), v.as_bool().unwrap_or(false)))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let single_channel_update = sub_update
        .get("channelId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|ch| {
            let subscribed = sub_update
                .get("subscribed")
                .or_else(|| sub_update.get("bodySubscribed"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            (ch.to_string(), subscribed)
        });

    let hot = DaemonConnectionHotInput {
        connection_id: phys
            .get("connectionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        mux_enabled: mux_caps
            .get("muxEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        registered_channel_ids,
        removed_channel_id: removal_req
            .get("removedChannelId")
            .and_then(Value::as_str)
            .map(str::to_string),
        subscription_map_updates,
        single_channel_update,
    };

    let requested_sessions = catalog_req
        .get("sessionNames")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    Ok(
        match daemon_connection_catalog_chips().run(&DEFAULT_DAEMON_CONNECTION_COLD_POLICY, hot) {
            Ok(receipt) => {
                let remaining_raw_channels = match receipt.removed_channel_id.as_deref() {
                    Some(removed_id) => raw_channels
                        .into_iter()
                        .filter(|ch| {
                            ch.get("channelId").and_then(Value::as_str) != Some(removed_id)
                        })
                        .collect::<Vec<_>>(),
                    None => raw_channels,
                };
                let idle_sessions = requested_sessions
                    .iter()
                    .map(|s| {
                        json!({
                            "sessionId": s.get("sessionId").cloned().unwrap_or(Value::Null),
                            "idle": false,
                        })
                    })
                    .collect::<Vec<_>>();
                let removed_json = receipt
                    .removed_channel_id
                    .map(Value::String)
                    .unwrap_or(Value::Null);
                let release_by_channel_empty = receipt.release_by_channel.is_empty();

                json!({
                    "ok": true,
                    "outputs": {
                        "arc.session_catalog": {
                            "muxSessionId": receipt.mux_session_id,
                            "bodySubscribed": receipt.reconciled_body_subscribed,
                            "sessions": requested_sessions,
                            "state": "ready",
                        },
                        "arc.idle_facts": {
                            "sessions": idle_sessions,
                            "state": "published",
                        },
                        "arc.subscriber_released": {
                            "muxSessionId": receipt.mux_session_id,
                            "removedChannelId": removed_json,
                            "channels": remaining_raw_channels,
                            "bodySubscribed": !release_by_channel_empty,
                            "bodySubscribedByChannel": receipt.release_by_channel,
                            "state": receipt.release_state,
                        },
                        "arc.physical_subscriber_settlement": {
                            "connectionId": receipt.connection_id,
                            "muxSessionId": receipt.mux_session_id,
                            "channels": remaining_raw_channels,
                            "bodySubscribed": receipt.effective_body_subscribed,
                            "bodySubscribedByChannel": receipt.effective_by_channel,
                            "physicalSubscriberRetained": receipt.physical_subscriber_retained,
                            "zeroSubscriberRelease": receipt.zero_subscriber_release,
                            "state": "settled",
                        }
                    }
                })
            }
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidNetworkChangeKind {
    NewNetworkOrVpnChanged,
    DefaultNetworkLost,
    OtherRetire,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidNetworkRetireAction {
    ImmediateReconnectFromBackoff,
    StartOrContinueIdle,
    FailAndImmediateReconnect,
    FailAndParkOffline,
    FailAndScheduleBackoff,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidNetworkRetireRow {
    pub has_generation: bool,
    pub is_new_network: Option<bool>,
    pub in_backoff_state: Option<bool>,
    pub confirmed_offline_lost: Option<bool>,
    pub action: AndroidNetworkRetireAction,
}

#[rustfmt::skip]
// @table:decisions module=phase2_core object=AndroidNetworkRetirePolicy
pub const ANDROID_NETWORK_RETIRE_TABLE: &[AndroidNetworkRetireRow] = &[
    AndroidNetworkRetireRow { has_generation: false, is_new_network: Some(true), in_backoff_state: Some(true), confirmed_offline_lost: None, action: AndroidNetworkRetireAction::ImmediateReconnectFromBackoff },
    AndroidNetworkRetireRow { has_generation: false, is_new_network: Some(true), in_backoff_state: Some(false), confirmed_offline_lost: None, action: AndroidNetworkRetireAction::StartOrContinueIdle },
    AndroidNetworkRetireRow { has_generation: false, is_new_network: Some(false), in_backoff_state: None, confirmed_offline_lost: None, action: AndroidNetworkRetireAction::StartOrContinueIdle },
    AndroidNetworkRetireRow { has_generation: true, is_new_network: Some(true), in_backoff_state: None, confirmed_offline_lost: None, action: AndroidNetworkRetireAction::FailAndImmediateReconnect },
    AndroidNetworkRetireRow { has_generation: true, is_new_network: Some(false), in_backoff_state: None, confirmed_offline_lost: Some(true), action: AndroidNetworkRetireAction::FailAndParkOffline },
    AndroidNetworkRetireRow { has_generation: true, is_new_network: Some(false), in_backoff_state: None, confirmed_offline_lost: Some(false), action: AndroidNetworkRetireAction::FailAndScheduleBackoff },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidNetworkRetireColdPolicy {
    pub rules: &'static [AndroidNetworkRetireRow],
}

pub const DEFAULT_ANDROID_NETWORK_RETIRE_COLD_POLICY: AndroidNetworkRetireColdPolicy =
    AndroidNetworkRetireColdPolicy {
        rules: ANDROID_NETWORK_RETIRE_TABLE,
    };

#[derive(Debug, Clone, Copy)]
pub struct AndroidNetworkRetireHotInput {
    pub kind: AndroidNetworkChangeKind,
    pub has_generation: bool,
    pub in_backoff_state: bool,
    pub has_network_callback: bool,
    pub has_active_default_network: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedAndroidNetworkRetireFacts {
    pub has_generation: bool,
    pub is_new_network: bool,
    pub in_backoff_state: bool,
    pub confirmed_offline_lost: bool,
}

fn chip_classify_android_network_retire(
    _cold: &AndroidNetworkRetireColdPolicy,
    hot: AndroidNetworkRetireHotInput,
) -> Result<ClassifiedAndroidNetworkRetireFacts, String> {
    Ok(ClassifiedAndroidNetworkRetireFacts {
        has_generation: hot.has_generation,
        is_new_network: hot.kind == AndroidNetworkChangeKind::NewNetworkOrVpnChanged,
        in_backoff_state: hot.in_backoff_state,
        confirmed_offline_lost: hot.kind == AndroidNetworkChangeKind::DefaultNetworkLost
            && hot.has_network_callback
            && !hot.has_active_default_network,
    })
}

fn chip_decide_android_network_retire(
    cold: &AndroidNetworkRetireColdPolicy,
    facts: ClassifiedAndroidNetworkRetireFacts,
) -> Result<AndroidNetworkRetireAction, String> {
    let mut matched = None;
    for row in cold.rules {
        if row.has_generation == facts.has_generation
            && row.is_new_network.is_none_or(|v| v == facts.is_new_network)
            && row
                .in_backoff_state
                .is_none_or(|v| v == facts.in_backoff_state)
            && row
                .confirmed_offline_lost
                .is_none_or(|v| v == facts.confirmed_offline_lost)
        {
            if matched.is_some() {
                return Err("AMBIGUOUS_ANDROID_NETWORK_RETIRE_ROW".into());
            }
            matched = Some(row.action);
        }
    }
    matched.ok_or_else(|| "UNMATCHED_ANDROID_NETWORK_RETIRE_ROW".into())
}

#[compile_chips(typed)]
pub fn android_network_retire_chips() -> impl CompositeChip<
    AndroidNetworkRetireColdPolicy,
    AndroidNetworkRetireHotInput,
    AndroidNetworkRetireAction,
> {
    StaticChain::bind_chips(
        "android.connection_service.network_retire.chips",
        "network_retire_facts",
        "network_retire_action",
        [
            Chip::new(
                "classify_android_network_retire",
                "network_retire_facts",
                "classified_network_retire",
                Effect::Pure,
                chip_classify_android_network_retire,
            ),
            Chip::new(
                "decide_android_network_retire",
                "classified_network_retire",
                "network_retire_action",
                Effect::Pure,
                chip_decide_android_network_retire,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidSendAdmissionAction {
    RejectTargetStopped,
    RejectChannelNotOpen,
    HoldUnreadyInput,
    AttemptImmediate,
    BypassParkedBulkOnControl,
    RejectTargetFramePending,
    EnqueueDeferred,
    EnqueuePending,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidSendAdmissionRow {
    pub stopped: bool,
    pub missing_required_channel: Option<bool>,
    pub input_sendable: Option<bool>,
    pub transport_ready: Option<bool>,
    pub is_channel_close: Option<bool>,
    pub queue_idle: Option<bool>,
    pub can_control_bypass_bulk: Option<bool>,
    pub has_safe_channel_id: Option<bool>,
    pub action: AndroidSendAdmissionAction,
}

#[rustfmt::skip]
// @table:decisions module=phase2_core object=AndroidSendAdmissionPolicy
pub const ANDROID_SEND_ADMISSION_TABLE: &[AndroidSendAdmissionRow] = &[
    AndroidSendAdmissionRow { stopped: true, missing_required_channel: None, input_sendable: None, transport_ready: None, is_channel_close: None, queue_idle: None, can_control_bypass_bulk: None, has_safe_channel_id: None, action: AndroidSendAdmissionAction::RejectTargetStopped },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(true), input_sendable: None, transport_ready: None, is_channel_close: None, queue_idle: None, can_control_bypass_bulk: None, has_safe_channel_id: None, action: AndroidSendAdmissionAction::RejectChannelNotOpen },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(false), transport_ready: None, is_channel_close: None, queue_idle: None, can_control_bypass_bulk: None, has_safe_channel_id: None, action: AndroidSendAdmissionAction::HoldUnreadyInput },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(true), is_channel_close: Some(true), queue_idle: None, can_control_bypass_bulk: None, has_safe_channel_id: None, action: AndroidSendAdmissionAction::AttemptImmediate },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(true), is_channel_close: Some(false), queue_idle: Some(true), can_control_bypass_bulk: None, has_safe_channel_id: None, action: AndroidSendAdmissionAction::AttemptImmediate },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(true), is_channel_close: Some(false), queue_idle: Some(false), can_control_bypass_bulk: Some(true), has_safe_channel_id: None, action: AndroidSendAdmissionAction::BypassParkedBulkOnControl },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(true), is_channel_close: Some(false), queue_idle: Some(false), can_control_bypass_bulk: Some(false), has_safe_channel_id: Some(false), action: AndroidSendAdmissionAction::RejectTargetFramePending },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(true), is_channel_close: Some(false), queue_idle: Some(false), can_control_bypass_bulk: Some(false), has_safe_channel_id: Some(true), action: AndroidSendAdmissionAction::EnqueueDeferred },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(false), is_channel_close: None, queue_idle: None, can_control_bypass_bulk: None, has_safe_channel_id: Some(false), action: AndroidSendAdmissionAction::RejectTargetFramePending },
    AndroidSendAdmissionRow { stopped: false, missing_required_channel: Some(false), input_sendable: Some(true), transport_ready: Some(false), is_channel_close: None, queue_idle: None, can_control_bypass_bulk: None, has_safe_channel_id: Some(true), action: AndroidSendAdmissionAction::EnqueuePending },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidSendAdmissionColdPolicy {
    pub rules: &'static [AndroidSendAdmissionRow],
    pub high_water_bytes: u32,
}

pub const DEFAULT_ANDROID_SEND_ADMISSION_COLD_POLICY: AndroidSendAdmissionColdPolicy =
    AndroidSendAdmissionColdPolicy {
        rules: ANDROID_SEND_ADMISSION_TABLE,
        high_water_bytes: 128 * 1024,
    };

#[derive(Debug, Clone, Copy)]
pub struct AndroidSendAdmissionHotInput {
    pub control_lane_buffered_bytes: u32,
    pub flags: u16,
}

pub const SEND_FLAG_STOPPED: u16 = 1 << 0;
pub const SEND_FLAG_REQUIRE_OPENED_CHANNEL: u16 = 1 << 1;
pub const SEND_FLAG_HAS_SAFE_CHANNEL_ID: u16 = 1 << 2;
pub const SEND_FLAG_CHANNEL_DESIRED: u16 = 1 << 3;
pub const SEND_FLAG_CHANNEL_OPENED: u16 = 1 << 4;
pub const SEND_FLAG_INPUT_SENDABLE: u16 = 1 << 5;
pub const SEND_FLAG_HAS_ACTIVE_TRANSPORT: u16 = 1 << 6;
pub const SEND_FLAG_EPOCH_MATCHED_MUX_READY: u16 = 1 << 7;
pub const SEND_FLAG_IS_CHANNEL_CLOSE: u16 = 1 << 8;
pub const SEND_FLAG_QUEUE_IDLE: u16 = 1 << 9;
pub const SEND_FLAG_IS_CONTROL_LANE: u16 = 1 << 10;
pub const SEND_FLAG_BULK_RETRY_OWNED: u16 = 1 << 11;
pub const SEND_FLAG_RTC_CONTROL_LANE_OPEN: u16 = 1 << 12;

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedAndroidSendAdmissionFacts {
    pub stopped: bool,
    pub missing_required_channel: bool,
    pub input_sendable: bool,
    pub transport_ready: bool,
    pub is_channel_close: bool,
    pub queue_idle: bool,
    pub can_control_bypass_bulk: bool,
    pub has_safe_channel_id: bool,
}

fn chip_classify_android_send_admission(
    cold: &AndroidSendAdmissionColdPolicy,
    hot: AndroidSendAdmissionHotInput,
) -> Result<ClassifiedAndroidSendAdmissionFacts, String> {
    let has = |m: u16| (hot.flags & m) != 0;
    let require_open = has(SEND_FLAG_REQUIRE_OPENED_CHANNEL);
    let has_ch = has(SEND_FLAG_HAS_SAFE_CHANNEL_ID);
    Ok(ClassifiedAndroidSendAdmissionFacts {
        stopped: has(SEND_FLAG_STOPPED),
        missing_required_channel: require_open && (!has_ch || !has(SEND_FLAG_CHANNEL_DESIRED)),
        input_sendable: has(SEND_FLAG_INPUT_SENDABLE),
        transport_ready: has(SEND_FLAG_HAS_ACTIVE_TRANSPORT)
            && has(SEND_FLAG_EPOCH_MATCHED_MUX_READY)
            && (!has_ch || !require_open || has(SEND_FLAG_CHANNEL_OPENED)),
        is_channel_close: has(SEND_FLAG_IS_CHANNEL_CLOSE),
        queue_idle: has(SEND_FLAG_QUEUE_IDLE),
        can_control_bypass_bulk: has(SEND_FLAG_IS_CONTROL_LANE)
            && has(SEND_FLAG_BULK_RETRY_OWNED)
            && has(SEND_FLAG_RTC_CONTROL_LANE_OPEN)
            && hot.control_lane_buffered_bytes < cold.high_water_bytes,
        has_safe_channel_id: has_ch,
    })
}

fn chip_decide_android_send_admission(
    cold: &AndroidSendAdmissionColdPolicy,
    facts: ClassifiedAndroidSendAdmissionFacts,
) -> Result<AndroidSendAdmissionAction, String> {
    let mut matched = None;
    for row in cold.rules {
        if row.stopped == facts.stopped
            && row
                .missing_required_channel
                .is_none_or(|v| v == facts.missing_required_channel)
            && row.input_sendable.is_none_or(|v| v == facts.input_sendable)
            && row
                .transport_ready
                .is_none_or(|v| v == facts.transport_ready)
            && row
                .is_channel_close
                .is_none_or(|v| v == facts.is_channel_close)
            && row.queue_idle.is_none_or(|v| v == facts.queue_idle)
            && row
                .can_control_bypass_bulk
                .is_none_or(|v| v == facts.can_control_bypass_bulk)
            && row
                .has_safe_channel_id
                .is_none_or(|v| v == facts.has_safe_channel_id)
        {
            if matched.is_some() {
                return Err("AMBIGUOUS_ANDROID_SEND_ADMISSION_ROW".into());
            }
            matched = Some(row.action);
        }
    }
    matched.ok_or_else(|| "UNMATCHED_ANDROID_SEND_ADMISSION_ROW".into())
}

#[compile_chips(typed)]
pub fn android_send_admission_chips() -> impl CompositeChip<
    AndroidSendAdmissionColdPolicy,
    AndroidSendAdmissionHotInput,
    AndroidSendAdmissionAction,
> {
    StaticChain::bind_chips(
        "android.connection_service.send_admission.chips",
        "send_admission_facts",
        "send_admission_action",
        [
            Chip::new(
                "classify_android_send_admission",
                "send_admission_facts",
                "classified_send_admission",
                Effect::Pure,
                chip_classify_android_send_admission,
            ),
            Chip::new(
                "decide_android_send_admission",
                "classified_send_admission",
                "send_admission_action",
                Effect::Pure,
                chip_decide_android_send_admission,
            ),
        ],
    )
}

#[cfg(test)]
mod chip_tests {
    #[test]
    fn android_connection_service_chips_enforce_hot_32b_and_cold_table_swap() {
        assert!(std::mem::size_of::<AndroidNetworkRetireHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedAndroidNetworkRetireFacts>() <= 32);
        assert!(std::mem::size_of::<AndroidSendAdmissionHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedAndroidSendAdmissionFacts>() <= 32);

        let retire_hot = AndroidNetworkRetireHotInput {
            kind: AndroidNetworkChangeKind::DefaultNetworkLost,
            has_generation: true,
            in_backoff_state: false,
            has_network_callback: true,
            has_active_default_network: false,
        };
        assert_eq!(
            android_network_retire_chips()
                .run(&DEFAULT_ANDROID_NETWORK_RETIRE_COLD_POLICY, retire_hot)
                .unwrap(),
            AndroidNetworkRetireAction::FailAndParkOffline
        );
        #[rustfmt::skip]
        static EAGER_BACKOFF_RETIRE_TABLE: &[AndroidNetworkRetireRow] = &[
            AndroidNetworkRetireRow { has_generation: true, is_new_network: Some(false), in_backoff_state: None, confirmed_offline_lost: Some(true), action: AndroidNetworkRetireAction::FailAndScheduleBackoff },
        ];
        assert_eq!(
            android_network_retire_chips()
                .run(
                    &AndroidNetworkRetireColdPolicy {
                        rules: EAGER_BACKOFF_RETIRE_TABLE,
                    },
                    retire_hot,
                )
                .unwrap(),
            AndroidNetworkRetireAction::FailAndScheduleBackoff
        );

        let send_hot = AndroidSendAdmissionHotInput {
            control_lane_buffered_bytes: 96 * 1024,
            flags: SEND_FLAG_HAS_SAFE_CHANNEL_ID
                | SEND_FLAG_CHANNEL_DESIRED
                | SEND_FLAG_CHANNEL_OPENED
                | SEND_FLAG_INPUT_SENDABLE
                | SEND_FLAG_HAS_ACTIVE_TRANSPORT
                | SEND_FLAG_EPOCH_MATCHED_MUX_READY
                | SEND_FLAG_IS_CONTROL_LANE
                | SEND_FLAG_BULK_RETRY_OWNED
                | SEND_FLAG_RTC_CONTROL_LANE_OPEN,
        };
        assert_eq!(
            android_send_admission_chips()
                .run(&DEFAULT_ANDROID_SEND_ADMISSION_COLD_POLICY, send_hot)
                .unwrap(),
            AndroidSendAdmissionAction::BypassParkedBulkOnControl
        );
        let strict_cold = AndroidSendAdmissionColdPolicy {
            rules: ANDROID_SEND_ADMISSION_TABLE,
            high_water_bytes: 64 * 1024,
        };
        assert_eq!(
            android_send_admission_chips()
                .run(&strict_cold, send_hot)
                .unwrap(),
            AndroidSendAdmissionAction::EnqueueDeferred
        );
    }

    use super::*;

    #[test]
    fn daemon_connection_chips_reconcile_settle_and_flip_under_cold_policy_swap() {
        let hot = DaemonConnectionHotInput {
            connection_id: "conn-1".into(),
            mux_enabled: true,
            registered_channel_ids: vec!["s1".into(), "s2".into()],
            removed_channel_id: Some("s1".into()),
            subscription_map_updates: Vec::new(),
            single_channel_update: Some(("s2".into(), false)),
        };
        let settled = daemon_connection_catalog_chips()
            .run(&DEFAULT_DAEMON_CONNECTION_COLD_POLICY, hot.clone())
            .unwrap();
        assert_eq!(settled.mux_session_id, "mux-conn-1");
        assert_eq!(settled.surviving_channel_ids, vec!["s2"]);
        assert!(!settled.effective_body_subscribed);
        assert!(settled.physical_subscriber_retained);

        // Cold-Slot swap flips mux prefix & zero_subscriber_release without modifying Chip code
        let alt_cold = DaemonConnectionColdPolicy {
            mux_prefix: "alt-mux-",
            physical_subscriber_retained: false,
            zero_subscriber_release: true,
            default_surviving_channel_subscribed: false,
        };
        let alt_settled = daemon_connection_catalog_chips()
            .run(&alt_cold, hot)
            .unwrap();
        assert_eq!(alt_settled.mux_session_id, "alt-mux-conn-1");
        assert!(!alt_settled.physical_subscriber_retained);
        assert!(alt_settled.zero_subscriber_release);
    }
}
