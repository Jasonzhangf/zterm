//! DAGpipe Phase 2 compile-time 4-slot `#[compile_chips(typed)]` circuits for
//! Relay account peer routing, daemon connection catalog, and Android connection policies.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub const RELAY_GRAPH_ID: &str = "relay.account_peer_route";
pub const DAEMON_CONNECTION_CATALOG_GRAPH_ID: &str = "daemon.connection_channel_catalog";
pub const PHASE2_GRAPH_VERSION: &str = "0.1";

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

fn non_empty_or(value: String, fallback: &str) -> String {
    if value.is_empty() {
        fallback.to_string()
    } else {
        value
    }
}

fn chip_login_and_publish_relay_device(
    cold: &RelayPeerRouteColdPolicy,
    hot: RelayPeerRouteHotInput,
) -> Result<PublishedRelayDirectory, String> {
    if hot.account_id.is_empty() && hot.auth_token.is_empty() {
        return Err("relay login requires account credentials".into());
    }
    Ok(PublishedRelayDirectory {
        account_id: non_empty_or(hot.account_id, cold.anon_account_id),
        relay_enabled: hot.relay_enabled,
        device_id: non_empty_or(hot.device_id, cold.default_device_id),
        platform: non_empty_or(hot.platform, cold.default_platform),
        device_routes: hot.device_routes,
        path_priority: hot.path_priority,
    })
}

fn chip_resolve_route_and_issue_lease(
    cold: &RelayPeerRouteColdPolicy,
    dir: PublishedRelayDirectory,
) -> Result<IssuedRelayPeerLease, String> {
    let _ = dir.relay_enabled;
    let target_key = dir
        .path_priority
        .iter()
        .filter(|c| c.as_str() != cold.excluded_route_token && !c.is_empty())
        .find(|c| dir.device_routes.iter().any(|r| r == *c))
        .cloned()
        .ok_or_else(|| "peer lease requires a selected route".to_string())?;
    let lease_id = format!("lease-{}", dir.device_id);
    Ok(IssuedRelayPeerLease {
        account_id: dir.account_id,
        device_id: dir.device_id,
        platform: dir.platform,
        device_routes: dir.device_routes,
        lease_id,
        target_key,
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
    let initial_subscriptions = hot
        .registered_channel_ids
        .iter()
        .filter(|ch| !ch.is_empty())
        .map(|ch| (ch.clone(), true))
        .collect();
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

fn apply_sub_update(map: &mut BTreeMap<String, bool>, ch: String, sub: bool) -> Result<(), String> {
    if !map.contains_key(&ch) {
        return Err(format!("channel {ch} is not registered on mux session"));
    }
    map.insert(ch, sub);
    Ok(())
}

fn chip_reconcile_and_unregister_channels(
    _cold: &DaemonConnectionColdPolicy,
    reg: NegotiatedMuxRegistry,
) -> Result<ReconciledAndReleasedChannels, String> {
    let mut reconciled_by_channel = reg.initial_subscriptions;
    for (ch, sub) in reg.subscription_map_updates {
        apply_sub_update(&mut reconciled_by_channel, ch, sub)?;
    }
    if let Some((ch, sub)) = reg.single_channel_update {
        apply_sub_update(&mut reconciled_by_channel, ch, sub)?;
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
                    .collect();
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
    for ch in mid.surviving_channel_ids.iter().filter(|ch| !ch.is_empty()) {
        release_by_channel.insert(ch.clone(), true);
        let sub = mid
            .reconciled_by_channel
            .get(ch)
            .copied()
            .unwrap_or(cold.default_surviving_channel_subscribed);
        effective_by_channel.insert(ch.clone(), sub);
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

pub fn inspect_phase2_chips() -> [Inspection; 13] {
    [
        relay_peer_route_chips().inspect(),
        daemon_connection_catalog_chips().inspect(),
        android_network_retire_chips().inspect(),
        android_send_admission_chips().inspect(),
        android_send_retry_chips().inspect(),
        android_rtc_flow_drain_chips().inspect(),
        android_foreground_resume_chips().inspect(),
        android_mux_error_disposition_chips().inspect(),
        android_route_bandwidth_rank_chips().inspect(),
        android_route_probe_upgrade_chips().inspect(),
        android_route_fast_path_relay_chips().inspect(),
        android_route_host_resolve_chips().inspect(),
        android_connection_state_transition_chips().inspect(),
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

fn get_str(obj: &Map<String, Value>, key: &str) -> String {
    obj.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn get_bool(obj: &Map<String, Value>, key: &str) -> bool {
    obj.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn get_str_vec(obj: &Map<String, Value>, key: &str) -> Vec<String> {
    obj.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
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
    let hot = RelayPeerRouteHotInput {
        account_id: get_str(creds, "accountId"),
        auth_token: get_str(creds, "authToken"),
        relay_enabled: get_bool(settings, "relayEnabled"),
        device_id: get_str(caps, "deviceId"),
        platform: get_str(caps, "platform"),
        device_routes: get_str_vec(caps, "routes"),
        path_priority: get_str_vec(policy, "pathPriority"),
    };
    Ok(
        match relay_peer_route_chips().run(&DEFAULT_RELAY_PEER_ROUTE_COLD_POLICY, hot) {
            Ok(r) => json!({
                "ok": true,
                "outputs": {
                    "arc.account_directory": {
                        "accountId": r.account_id,
                        "devices": [{
                            "deviceId": r.device_id, "id": r.device_id, "connected": true, "platform": r.platform,
                            "accountId": r.account_id, "published": true, "state": "published", "routes": r.device_routes,
                            "capabilities": caps, "role": "client.relay_account.publish_device",
                        }],
                        "state": r.ready_state,
                    },
                    "arc.validated_lease": { "leaseId": r.lease_id, "targetKey": r.target_key, "state": r.validated_state },
                    "arc.resume_plan": { "action": r.resume_action, "targetKey": r.target_key, "state": r.ready_state }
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
        .collect();
    let subscription_map_updates = sub_update
        .get("bodySubscribedByChannel")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| (k.clone(), v.as_bool().unwrap_or(false)))
                .collect()
        })
        .unwrap_or_default();
    let single_channel_update = sub_update
        .get("channelId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|ch| {
            let sub = sub_update
                .get("subscribed")
                .or_else(|| sub_update.get("bodySubscribed"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            (ch.to_string(), sub)
        });
    let hot = DaemonConnectionHotInput {
        connection_id: get_str(phys, "connectionId"),
        mux_enabled: get_bool(mux_caps, "muxEnabled"),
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
            Ok(r) => {
                let remaining_raw_channels = match r.removed_channel_id.as_deref() {
                    Some(id) => raw_channels
                        .into_iter()
                        .filter(|ch| ch.get("channelId").and_then(Value::as_str) != Some(id))
                        .collect(),
                    None => raw_channels,
                };
                let idle_sessions: Vec<Value> = requested_sessions
                .iter()
                .map(|s| json!({ "sessionId": s.get("sessionId").cloned().unwrap_or(Value::Null), "idle": false }))
                .collect();
                let removed_json = r
                    .removed_channel_id
                    .map(Value::String)
                    .unwrap_or(Value::Null);
                let has_released_subs = !r.release_by_channel.is_empty();
                json!({
                    "ok": true,
                    "outputs": {
                        "arc.session_catalog": {
                            "muxSessionId": r.mux_session_id, "bodySubscribed": r.reconciled_body_subscribed,
                            "sessions": requested_sessions, "state": "ready",
                        },
                        "arc.idle_facts": { "sessions": idle_sessions, "state": "published" },
                        "arc.subscriber_released": {
                            "muxSessionId": r.mux_session_id, "removedChannelId": removed_json,
                            "channels": remaining_raw_channels, "bodySubscribed": has_released_subs,
                            "bodySubscribedByChannel": r.release_by_channel, "state": r.release_state,
                        },
                        "arc.physical_subscriber_settlement": {
                            "connectionId": r.connection_id, "muxSessionId": r.mux_session_id,
                            "channels": remaining_raw_channels, "bodySubscribed": r.effective_body_subscribed,
                            "bodySubscribedByChannel": r.effective_by_channel,
                            "physicalSubscriberRetained": r.physical_subscriber_retained,
                            "zeroSubscriberRelease": r.zero_subscriber_release, "state": "settled",
                        }
                    }
                })
            }
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

fn decide_unique<R: Copy, A: Copy>(
    rules: &[R],
    ambiguous_err: &'static str,
    unmatched_err: &'static str,
    mut matches: impl FnMut(&R) -> Option<A>,
) -> Result<A, String> {
    let mut matched = None;
    for row in rules {
        if let Some(action) = matches(row) {
            if matched.is_some() {
                return Err(ambiguous_err.into());
            }
            matched = Some(action);
        }
    }
    matched.ok_or_else(|| unmatched_err.into())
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
    f: ClassifiedAndroidNetworkRetireFacts,
) -> Result<AndroidNetworkRetireAction, String> {
    decide_unique(
        cold.rules,
        "AMBIGUOUS_ANDROID_NETWORK_RETIRE_ROW",
        "UNMATCHED_ANDROID_NETWORK_RETIRE_ROW",
        |r| {
            (r.has_generation == f.has_generation
                && r.is_new_network.is_none_or(|v| v == f.is_new_network)
                && r.in_backoff_state.is_none_or(|v| v == f.in_backoff_state)
                && r.confirmed_offline_lost
                    .is_none_or(|v| v == f.confirmed_offline_lost))
            .then_some(r.action)
        },
    )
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
    let req_open = has(SEND_FLAG_REQUIRE_OPENED_CHANNEL);
    let has_ch = has(SEND_FLAG_HAS_SAFE_CHANNEL_ID);
    Ok(ClassifiedAndroidSendAdmissionFacts {
        stopped: has(SEND_FLAG_STOPPED),
        missing_required_channel: req_open && (!has_ch || !has(SEND_FLAG_CHANNEL_DESIRED)),
        input_sendable: has(SEND_FLAG_INPUT_SENDABLE),
        transport_ready: has(SEND_FLAG_HAS_ACTIVE_TRANSPORT)
            && has(SEND_FLAG_EPOCH_MATCHED_MUX_READY)
            && (!has_ch || !req_open || has(SEND_FLAG_CHANNEL_OPENED)),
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
    f: ClassifiedAndroidSendAdmissionFacts,
) -> Result<AndroidSendAdmissionAction, String> {
    decide_unique(
        cold.rules,
        "AMBIGUOUS_ANDROID_SEND_ADMISSION_ROW",
        "UNMATCHED_ANDROID_SEND_ADMISSION_ROW",
        |r| {
            (r.stopped == f.stopped
                && r.missing_required_channel
                    .is_none_or(|v| v == f.missing_required_channel)
                && r.input_sendable.is_none_or(|v| v == f.input_sendable)
                && r.transport_ready.is_none_or(|v| v == f.transport_ready)
                && r.is_channel_close.is_none_or(|v| v == f.is_channel_close)
                && r.queue_idle.is_none_or(|v| v == f.queue_idle)
                && r.can_control_bypass_bulk
                    .is_none_or(|v| v == f.can_control_bypass_bulk)
                && r.has_safe_channel_id
                    .is_none_or(|v| v == f.has_safe_channel_id))
            .then_some(r.action)
        },
    )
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidSendRetryPrecheckAction {
    DropDeferredForChannel,
    ParkForReconnectCurrentEpoch,
    ParkForReconnectRetryEpoch,
    HoldUnreadyInput,
    DeferHighWaterCongestion,
    DeferDrainingAboveLowWater,
    SendAndClearDraining,
    SendNow,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidSendRetryRow {
    pub transport_invalid: bool,
    pub drop_deferred: Option<bool>,
    pub park_current_epoch: Option<bool>,
    pub input_sendable: Option<bool>,
    pub high_water_congested: Option<bool>,
    pub draining_hold: Option<bool>,
    pub clear_draining_before_send: Option<bool>,
    pub action: AndroidSendRetryPrecheckAction,
}

#[rustfmt::skip]
// @table:decisions module=phase2_core object=AndroidSendRetryPolicy
pub const ANDROID_SEND_RETRY_TABLE: &[AndroidSendRetryRow] = &[
    AndroidSendRetryRow { transport_invalid: true, drop_deferred: Some(true), park_current_epoch: None, input_sendable: None, high_water_congested: None, draining_hold: None, clear_draining_before_send: None, action: AndroidSendRetryPrecheckAction::DropDeferredForChannel },
    AndroidSendRetryRow { transport_invalid: true, drop_deferred: Some(false), park_current_epoch: Some(true), input_sendable: None, high_water_congested: None, draining_hold: None, clear_draining_before_send: None, action: AndroidSendRetryPrecheckAction::ParkForReconnectCurrentEpoch },
    AndroidSendRetryRow { transport_invalid: true, drop_deferred: Some(false), park_current_epoch: Some(false), input_sendable: None, high_water_congested: None, draining_hold: None, clear_draining_before_send: None, action: AndroidSendRetryPrecheckAction::ParkForReconnectRetryEpoch },
    AndroidSendRetryRow { transport_invalid: false, drop_deferred: None, park_current_epoch: None, input_sendable: Some(false), high_water_congested: None, draining_hold: None, clear_draining_before_send: None, action: AndroidSendRetryPrecheckAction::HoldUnreadyInput },
    AndroidSendRetryRow { transport_invalid: false, drop_deferred: None, park_current_epoch: None, input_sendable: Some(true), high_water_congested: Some(true), draining_hold: None, clear_draining_before_send: None, action: AndroidSendRetryPrecheckAction::DeferHighWaterCongestion },
    AndroidSendRetryRow { transport_invalid: false, drop_deferred: None, park_current_epoch: None, input_sendable: Some(true), high_water_congested: Some(false), draining_hold: Some(true), clear_draining_before_send: None, action: AndroidSendRetryPrecheckAction::DeferDrainingAboveLowWater },
    AndroidSendRetryRow { transport_invalid: false, drop_deferred: None, park_current_epoch: None, input_sendable: Some(true), high_water_congested: Some(false), draining_hold: Some(false), clear_draining_before_send: Some(true), action: AndroidSendRetryPrecheckAction::SendAndClearDraining },
    AndroidSendRetryRow { transport_invalid: false, drop_deferred: None, park_current_epoch: None, input_sendable: Some(true), high_water_congested: Some(false), draining_hold: Some(false), clear_draining_before_send: Some(false), action: AndroidSendRetryPrecheckAction::SendNow },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidSendRetryColdPolicy {
    pub rules: &'static [AndroidSendRetryRow],
    pub high_water_bytes: u32,
    pub low_water_bytes: u32,
}

pub const DEFAULT_ANDROID_SEND_RETRY_COLD_POLICY: AndroidSendRetryColdPolicy =
    AndroidSendRetryColdPolicy {
        rules: ANDROID_SEND_RETRY_TABLE,
        high_water_bytes: 128 * 1024,
        low_water_bytes: 64 * 1024,
    };

#[derive(Debug, Clone, Copy)]
pub struct AndroidSendRetryHotInput {
    pub lane_buffered_bytes: u32,
    pub flags: u16,
}

pub const RETRY_FLAG_TRANSPORT_INVALID: u16 = 1 << 0;
pub const RETRY_FLAG_CHANNEL_RETIRED: u16 = 1 << 1;
pub const RETRY_FLAG_HAD_RETRY_EPOCH: u16 = 1 << 2;
pub const RETRY_FLAG_UNDESIRED_OPENED_CHANNEL: u16 = 1 << 3;
pub const RETRY_FLAG_INPUT_SENDABLE: u16 = 1 << 4;
pub const RETRY_FLAG_RTC_LANE_OPEN: u16 = 1 << 5;
pub const RETRY_FLAG_CONGESTION_DRAINING: u16 = 1 << 6;
pub const RETRY_FLAG_BYPASSING_PARKED_BULK: u16 = 1 << 7;

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedAndroidSendRetryFacts {
    pub transport_invalid: bool,
    pub drop_deferred: bool,
    pub park_current_epoch: bool,
    pub input_sendable: bool,
    pub high_water_congested: bool,
    pub draining_hold: bool,
    pub clear_draining_before_send: bool,
}

fn chip_classify_android_send_retry(
    cold: &AndroidSendRetryColdPolicy,
    hot: AndroidSendRetryHotInput,
) -> Result<ClassifiedAndroidSendRetryFacts, String> {
    let has = |m: u16| (hot.flags & m) != 0;
    let retired = has(RETRY_FLAG_CHANNEL_RETIRED);
    let rtc_open = has(RETRY_FLAG_RTC_LANE_OPEN);
    let draining = rtc_open && has(RETRY_FLAG_CONGESTION_DRAINING);
    let above_low = hot.lane_buffered_bytes > cold.low_water_bytes;
    let bypass = has(RETRY_FLAG_BYPASSING_PARKED_BULK);
    Ok(ClassifiedAndroidSendRetryFacts {
        transport_invalid: has(RETRY_FLAG_TRANSPORT_INVALID) || retired,
        drop_deferred: (retired && has(RETRY_FLAG_HAD_RETRY_EPOCH))
            || has(RETRY_FLAG_UNDESIRED_OPENED_CHANNEL),
        park_current_epoch: retired && !has(RETRY_FLAG_HAD_RETRY_EPOCH),
        input_sendable: has(RETRY_FLAG_INPUT_SENDABLE),
        high_water_congested: rtc_open && hot.lane_buffered_bytes >= cold.high_water_bytes,
        draining_hold: draining && above_low && !bypass,
        clear_draining_before_send: draining && !above_low && !bypass,
    })
}

fn chip_decide_android_send_retry(
    cold: &AndroidSendRetryColdPolicy,
    f: ClassifiedAndroidSendRetryFacts,
) -> Result<AndroidSendRetryPrecheckAction, String> {
    decide_unique(
        cold.rules,
        "AMBIGUOUS_ANDROID_SEND_RETRY_ROW",
        "UNMATCHED_ANDROID_SEND_RETRY_ROW",
        |r| {
            (r.transport_invalid == f.transport_invalid
                && r.drop_deferred.is_none_or(|v| v == f.drop_deferred)
                && r.park_current_epoch
                    .is_none_or(|v| v == f.park_current_epoch)
                && r.input_sendable.is_none_or(|v| v == f.input_sendable)
                && r.high_water_congested
                    .is_none_or(|v| v == f.high_water_congested)
                && r.draining_hold.is_none_or(|v| v == f.draining_hold)
                && r.clear_draining_before_send
                    .is_none_or(|v| v == f.clear_draining_before_send))
            .then_some(r.action)
        },
    )
}

#[compile_chips(typed)]
pub fn android_send_retry_chips() -> impl CompositeChip<
    AndroidSendRetryColdPolicy,
    AndroidSendRetryHotInput,
    AndroidSendRetryPrecheckAction,
> {
    StaticChain::bind_chips(
        "android.connection_service.send_retry.chips",
        "send_retry_facts",
        "send_retry_action",
        [
            Chip::new(
                "classify_android_send_retry",
                "send_retry_facts",
                "classified_send_retry",
                Effect::Pure,
                chip_classify_android_send_retry,
            ),
            Chip::new(
                "decide_android_send_retry",
                "classified_send_retry",
                "send_retry_action",
                Effect::Pure,
                chip_decide_android_send_retry,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidRtcFlowDrainAction {
    UnstallClearDrainAndResume,
    UnstallAndResume,
    UnstallClearDrainHoldRetry,
    UnstallHoldRetry,
    ClearDrainOnly,
    KeepCurrentFlowState,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidRtcFlowDrainRow {
    pub unstall: bool,
    pub clear_drain: bool,
    pub retry_pending: Option<bool>,
    pub action: AndroidRtcFlowDrainAction,
}

#[rustfmt::skip]
// @table:decisions module=phase2_core object=AndroidRtcFlowDrainPolicy
pub const ANDROID_RTC_FLOW_DRAIN_TABLE: &[AndroidRtcFlowDrainRow] = &[
    AndroidRtcFlowDrainRow { unstall: true, clear_drain: true, retry_pending: Some(false), action: AndroidRtcFlowDrainAction::UnstallClearDrainAndResume },
    AndroidRtcFlowDrainRow { unstall: true, clear_drain: false, retry_pending: Some(false), action: AndroidRtcFlowDrainAction::UnstallAndResume },
    AndroidRtcFlowDrainRow { unstall: true, clear_drain: true, retry_pending: Some(true), action: AndroidRtcFlowDrainAction::UnstallClearDrainHoldRetry },
    AndroidRtcFlowDrainRow { unstall: true, clear_drain: false, retry_pending: Some(true), action: AndroidRtcFlowDrainAction::UnstallHoldRetry },
    AndroidRtcFlowDrainRow { unstall: false, clear_drain: true, retry_pending: None, action: AndroidRtcFlowDrainAction::ClearDrainOnly },
    AndroidRtcFlowDrainRow { unstall: false, clear_drain: false, retry_pending: None, action: AndroidRtcFlowDrainAction::KeepCurrentFlowState },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidRtcFlowDrainColdPolicy {
    pub rules: &'static [AndroidRtcFlowDrainRow],
    pub high_water_bytes: u32,
    pub low_water_bytes: u32,
}

pub const DEFAULT_ANDROID_RTC_FLOW_DRAIN_COLD_POLICY: AndroidRtcFlowDrainColdPolicy =
    AndroidRtcFlowDrainColdPolicy {
        rules: ANDROID_RTC_FLOW_DRAIN_TABLE,
        high_water_bytes: 128 * 1024,
        low_water_bytes: 64 * 1024,
    };

#[derive(Debug, Clone, Copy)]
pub struct AndroidRtcFlowDrainHotInput {
    pub stalled_buffered_bytes: i64,
    pub aggregate_buffered_bytes: u32,
    pub owner_lane_buffered_bytes: u32,
    pub flags: u16,
}

pub const FLOW_FLAG_SEND_STALLED: u16 = 1 << 0;
pub const FLOW_FLAG_CONGESTION_DRAINING: u16 = 1 << 1;
pub const FLOW_FLAG_RETRY_PENDING: u16 = 1 << 2;

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedAndroidRtcFlowDrainFacts {
    pub unstall: bool,
    pub clear_drain: bool,
    pub retry_pending: bool,
}

fn chip_classify_android_rtc_flow_drain(
    cold: &AndroidRtcFlowDrainColdPolicy,
    hot: AndroidRtcFlowDrainHotInput,
) -> Result<ClassifiedAndroidRtcFlowDrainFacts, String> {
    let has = |m: u16| (hot.flags & m) != 0;
    Ok(ClassifiedAndroidRtcFlowDrainFacts {
        unstall: has(FLOW_FLAG_SEND_STALLED)
            && hot.aggregate_buffered_bytes < cold.high_water_bytes
            && hot.stalled_buffered_bytes >= 0
            && (hot.aggregate_buffered_bytes as i64) < hot.stalled_buffered_bytes,
        clear_drain: has(FLOW_FLAG_CONGESTION_DRAINING)
            && hot.owner_lane_buffered_bytes <= cold.low_water_bytes,
        retry_pending: has(FLOW_FLAG_RETRY_PENDING),
    })
}

fn chip_decide_android_rtc_flow_drain(
    cold: &AndroidRtcFlowDrainColdPolicy,
    f: ClassifiedAndroidRtcFlowDrainFacts,
) -> Result<AndroidRtcFlowDrainAction, String> {
    decide_unique(
        cold.rules,
        "AMBIGUOUS_ANDROID_RTC_FLOW_DRAIN_ROW",
        "UNMATCHED_ANDROID_RTC_FLOW_DRAIN_ROW",
        |r| {
            (r.unstall == f.unstall
                && r.clear_drain == f.clear_drain
                && r.retry_pending.is_none_or(|v| v == f.retry_pending))
            .then_some(r.action)
        },
    )
}

#[compile_chips(typed)]
pub fn android_rtc_flow_drain_chips() -> impl CompositeChip<
    AndroidRtcFlowDrainColdPolicy,
    AndroidRtcFlowDrainHotInput,
    AndroidRtcFlowDrainAction,
> {
    StaticChain::bind_chips(
        "android.connection_service.rtc_flow_drain.chips",
        "rtc_flow_drain_facts",
        "rtc_flow_drain_action",
        [
            Chip::new(
                "classify_android_rtc_flow_drain",
                "rtc_flow_drain_facts",
                "classified_rtc_flow_drain",
                Effect::Pure,
                chip_classify_android_rtc_flow_drain,
            ),
            Chip::new(
                "decide_android_rtc_flow_drain",
                "classified_rtc_flow_drain",
                "rtc_flow_drain_action",
                Effect::Pure,
                chip_decide_android_rtc_flow_drain,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidForegroundResumeAction {
    WakeBackoffReconnect,
    SendFastLivenessProbe,
    KeepActive,
    Noop,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidForegroundResumeRow {
    pub in_backoff: bool,
    pub is_open: Option<bool>,
    pub probe_pending: Option<bool>,
    pub silence_exceeded: Option<bool>,
    pub action: AndroidForegroundResumeAction,
}

pub const ANDROID_FOREGROUND_RESUME_TABLE: &[AndroidForegroundResumeRow] = &[
    AndroidForegroundResumeRow {
        in_backoff: true,
        is_open: None,
        probe_pending: None,
        silence_exceeded: None,
        action: AndroidForegroundResumeAction::WakeBackoffReconnect,
    },
    AndroidForegroundResumeRow {
        in_backoff: false,
        is_open: Some(true),
        probe_pending: Some(false),
        silence_exceeded: Some(true),
        action: AndroidForegroundResumeAction::SendFastLivenessProbe,
    },
    AndroidForegroundResumeRow {
        in_backoff: false,
        is_open: Some(true),
        probe_pending: Some(false),
        silence_exceeded: Some(false),
        action: AndroidForegroundResumeAction::KeepActive,
    },
    AndroidForegroundResumeRow {
        in_backoff: false,
        is_open: Some(true),
        probe_pending: Some(true),
        silence_exceeded: None,
        action: AndroidForegroundResumeAction::KeepActive,
    },
    AndroidForegroundResumeRow {
        in_backoff: false,
        is_open: Some(false),
        probe_pending: None,
        silence_exceeded: None,
        action: AndroidForegroundResumeAction::Noop,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidForegroundResumeColdPolicy {
    pub rules: &'static [AndroidForegroundResumeRow],
    pub connected_state: AndroidConnectionState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidConnectionState {
    Idle,
    ResolvingTarget,
    Connecting,
    MuxReady,
    ChannelsReady,
    Healthy,
    BackoffReconnect,
    AuthenticationError,
    TerminalError,
}

pub const DEFAULT_ANDROID_FOREGROUND_RESUME_COLD_POLICY: AndroidForegroundResumeColdPolicy =
    AndroidForegroundResumeColdPolicy {
        rules: ANDROID_FOREGROUND_RESUME_TABLE,
        connected_state: AndroidConnectionState::Healthy,
    };

#[derive(Debug, Clone, Copy)]
pub struct AndroidForegroundResumeHotInput {
    pub state: AndroidConnectionState,
    pub in_backoff: bool,
    pub silence_exceeded: bool,
    pub probe_pending: bool,
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedAndroidForegroundResumeFacts {
    in_backoff: bool,
    is_open: bool,
    probe_pending: bool,
    silence_exceeded: bool,
}

fn chip_classify_android_foreground_resume(
    _cold: &AndroidForegroundResumeColdPolicy,
    hot: AndroidForegroundResumeHotInput,
) -> Result<ClassifiedAndroidForegroundResumeFacts, String> {
    let effective_backoff = hot.in_backoff || hot.state == AndroidConnectionState::BackoffReconnect;
    let is_connected = hot.state == AndroidConnectionState::MuxReady
        || hot.state == AndroidConnectionState::ChannelsReady
        || hot.state == AndroidConnectionState::Healthy;
    Ok(ClassifiedAndroidForegroundResumeFacts {
        in_backoff: effective_backoff,
        is_open: !effective_backoff && is_connected,
        probe_pending: hot.probe_pending,
        silence_exceeded: hot.silence_exceeded,
    })
}

fn chip_decide_android_foreground_resume(
    cold: &AndroidForegroundResumeColdPolicy,
    f: ClassifiedAndroidForegroundResumeFacts,
) -> Result<AndroidForegroundResumeAction, String> {
    decide_unique(
        cold.rules,
        "AMBIGUOUS_ANDROID_FOREGROUND_RESUME_ROW",
        "UNMATCHED_ANDROID_FOREGROUND_RESUME_ROW",
        |r| {
            (r.in_backoff == f.in_backoff
                && r.is_open.is_none_or(|v| v == f.is_open)
                && r.probe_pending.is_none_or(|v| v == f.probe_pending)
                && r.silence_exceeded.is_none_or(|v| v == f.silence_exceeded))
            .then_some(r.action)
        },
    )
}

#[compile_chips(typed)]
pub fn android_foreground_resume_chips() -> impl CompositeChip<
    AndroidForegroundResumeColdPolicy,
    AndroidForegroundResumeHotInput,
    AndroidForegroundResumeAction,
> {
    StaticChain::bind_chips(
        "android.connection_service.foreground_resume.chips",
        "foreground_resume_facts",
        "foreground_resume_action",
        [
            Chip::new(
                "classify_android_foreground_resume",
                "foreground_resume_facts",
                "classified_foreground_resume",
                Effect::Pure,
                chip_classify_android_foreground_resume,
            ),
            Chip::new(
                "decide_android_foreground_resume",
                "classified_foreground_resume",
                "foreground_resume_action",
                Effect::Pure,
                chip_decide_android_foreground_resume,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidMuxErrorDisposition {
    TransportVersionFailure,
    AuthFailure,
    PublishServerFrame,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidMuxErrorDispositionRow {
    pub code: &'static str,
    pub disposition: AndroidMuxErrorDisposition,
}

pub const ANDROID_MUX_ERROR_DISPOSITION_TABLE: &[AndroidMuxErrorDispositionRow] = &[
    AndroidMuxErrorDispositionRow {
        code: "mux_version_unsupported",
        disposition: AndroidMuxErrorDisposition::TransportVersionFailure,
    },
    AndroidMuxErrorDispositionRow {
        code: "daemon_multiplex_upgrade_required",
        disposition: AndroidMuxErrorDisposition::TransportVersionFailure,
    },
    AndroidMuxErrorDispositionRow {
        code: "unauthorized",
        disposition: AndroidMuxErrorDisposition::AuthFailure,
    },
    AndroidMuxErrorDispositionRow {
        code: "forbidden",
        disposition: AndroidMuxErrorDisposition::AuthFailure,
    },
    AndroidMuxErrorDispositionRow {
        code: "token_invalid",
        disposition: AndroidMuxErrorDisposition::AuthFailure,
    },
    AndroidMuxErrorDispositionRow {
        code: "auth_failure",
        disposition: AndroidMuxErrorDisposition::AuthFailure,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidMuxErrorColdPolicy {
    pub rules: &'static [AndroidMuxErrorDispositionRow],
    pub default_disposition: AndroidMuxErrorDisposition,
}

pub const DEFAULT_ANDROID_MUX_ERROR_DISPOSITION_COLD_POLICY: AndroidMuxErrorColdPolicy =
    AndroidMuxErrorColdPolicy {
        rules: ANDROID_MUX_ERROR_DISPOSITION_TABLE,
        default_disposition: AndroidMuxErrorDisposition::PublishServerFrame,
    };

#[derive(Debug, Clone)]
pub struct AndroidMuxErrorHotInput {
    pub code: Option<String>,
}

#[derive(Debug, Clone)]
struct ClassifiedAndroidMuxError {
    code: Option<String>,
}

fn chip_classify_android_mux_error(
    _cold: &AndroidMuxErrorColdPolicy,
    hot: AndroidMuxErrorHotInput,
) -> Result<ClassifiedAndroidMuxError, String> {
    Ok(ClassifiedAndroidMuxError { code: hot.code })
}

fn chip_decide_android_mux_error(
    cold: &AndroidMuxErrorColdPolicy,
    f: ClassifiedAndroidMuxError,
) -> Result<AndroidMuxErrorDisposition, String> {
    let code = f.code.as_deref().unwrap_or("");
    let matched = cold
        .rules
        .iter()
        .find(|r| r.code == code)
        .map(|r| r.disposition);
    Ok(matched.unwrap_or(cold.default_disposition))
}

#[compile_chips(typed)]
pub fn android_mux_error_disposition_chips(
) -> impl CompositeChip<AndroidMuxErrorColdPolicy, AndroidMuxErrorHotInput, AndroidMuxErrorDisposition>
{
    StaticChain::bind_chips(
        "android.connection_service.mux_error_disposition.chips",
        "mux_error_facts",
        "mux_error_disposition",
        [
            Chip::new(
                "classify_android_mux_error",
                "mux_error_facts",
                "classified_mux_error",
                Effect::Pure,
                chip_classify_android_mux_error,
            ),
            Chip::new(
                "decide_android_mux_error",
                "classified_mux_error",
                "mux_error_disposition",
                Effect::Pure,
                chip_decide_android_mux_error,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidRouteRankRow {
    pub path: &'static str,
    pub rank: i32,
}

pub const ANDROID_ROUTE_BANDWIDTH_RANK_TABLE: &[AndroidRouteRankRow] = &[
    AndroidRouteRankRow {
        path: "lan",
        rank: 5,
    },
    AndroidRouteRankRow {
        path: "ipv6",
        rank: 4,
    },
    AndroidRouteRankRow {
        path: "ipv4",
        rank: 4,
    },
    AndroidRouteRankRow {
        path: "rtc-direct",
        rank: 3,
    },
    AndroidRouteRankRow {
        path: "tailscale",
        rank: 3,
    },
    AndroidRouteRankRow {
        path: "ws-relay",
        rank: 2,
    },
    AndroidRouteRankRow {
        path: "rtc-relay",
        rank: 1,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidRouteRankColdPolicy {
    pub ranks: &'static [AndroidRouteRankRow],
    pub relay_paths: &'static [&'static str],
    pub path_host_rules: &'static [AndroidPathHostRule],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidRoutePath {
    Lan,
    Tailscale,
    Ipv6,
    Ipv4,
    RtcDirect,
    RtcRelay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidPathHostResolverKind {
    Lan,
    Tailscale,
    Ipv6,
    Ipv4,
    RtcDirect,
    RtcRelay,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidPathHostRule {
    pub path: AndroidRoutePath,
    pub resolver: AndroidPathHostResolverKind,
}

pub const ANDROID_PATH_HOST_RESOLVER_TABLE: &[AndroidPathHostRule] = &[
    AndroidPathHostRule {
        path: AndroidRoutePath::Lan,
        resolver: AndroidPathHostResolverKind::Lan,
    },
    AndroidPathHostRule {
        path: AndroidRoutePath::Tailscale,
        resolver: AndroidPathHostResolverKind::Tailscale,
    },
    AndroidPathHostRule {
        path: AndroidRoutePath::Ipv6,
        resolver: AndroidPathHostResolverKind::Ipv6,
    },
    AndroidPathHostRule {
        path: AndroidRoutePath::Ipv4,
        resolver: AndroidPathHostResolverKind::Ipv4,
    },
    AndroidPathHostRule {
        path: AndroidRoutePath::RtcDirect,
        resolver: AndroidPathHostResolverKind::RtcDirect,
    },
    AndroidPathHostRule {
        path: AndroidRoutePath::RtcRelay,
        resolver: AndroidPathHostResolverKind::RtcRelay,
    },
];

pub const ANDROID_RELAY_PATH_TABLE: &[&str] = &["rtc-relay", "ws-relay"];

pub const DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY: AndroidRouteRankColdPolicy =
    AndroidRouteRankColdPolicy {
        ranks: ANDROID_ROUTE_BANDWIDTH_RANK_TABLE,
        relay_paths: ANDROID_RELAY_PATH_TABLE,
        path_host_rules: ANDROID_PATH_HOST_RESOLVER_TABLE,
    };

#[derive(Debug, Clone)]
pub struct AndroidRouteRankHotInput {
    pub path: Option<String>,
}

fn route_rank(rules: &[AndroidRouteRankRow], path: Option<&str>) -> i32 {
    rules
        .iter()
        .find(|r| Some(r.path) == path)
        .map(|r| r.rank)
        .unwrap_or(0)
}

fn chip_classify_android_route_rank(
    _cold: &AndroidRouteRankColdPolicy,
    hot: AndroidRouteRankHotInput,
) -> Result<Option<String>, String> {
    Ok(hot.path)
}

fn chip_decide_android_route_rank(
    cold: &AndroidRouteRankColdPolicy,
    path: Option<String>,
) -> Result<i32, String> {
    Ok(route_rank(cold.ranks, path.as_deref()))
}

#[compile_chips(typed)]
pub fn android_route_bandwidth_rank_chips(
) -> impl CompositeChip<AndroidRouteRankColdPolicy, AndroidRouteRankHotInput, i32> {
    StaticChain::bind_chips(
        "android.route.bandwidth_rank.chips",
        "route_rank_facts",
        "route_rank_value",
        [
            Chip::new(
                "classify_android_route_path",
                "route_rank_facts",
                "classified_route_path",
                Effect::Pure,
                chip_classify_android_route_rank,
            ),
            Chip::new(
                "decide_android_route_rank",
                "classified_route_path",
                "route_rank_value",
                Effect::Pure,
                chip_decide_android_route_rank,
            ),
        ],
    )
}

#[derive(Debug, Clone)]
pub struct AndroidRouteProbeHotInput {
    pub current_path: Option<String>,
    pub candidate_path: Option<String>,
    pub current_rtt_ms: i64,
    pub has_recent_failure: bool,
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedAndroidRouteProbeFacts {
    candidate_valid: bool,
    current_rank: i32,
    candidate_rank: i32,
    current_fast_path: bool,
    has_recent_failure: bool,
}

fn chip_classify_android_route_probe(
    cold: &AndroidRouteRankColdPolicy,
    hot: AndroidRouteProbeHotInput,
) -> Result<ClassifiedAndroidRouteProbeFacts, String> {
    let same_or_missing = hot.candidate_path.as_deref().is_none()
        || hot.candidate_path.as_deref() == hot.current_path.as_deref();
    let current_rank = route_rank(cold.ranks, hot.current_path.as_deref());
    let candidate_rank = route_rank(cold.ranks, hot.candidate_path.as_deref());
    Ok(ClassifiedAndroidRouteProbeFacts {
        candidate_valid: !same_or_missing,
        current_rank,
        candidate_rank,
        current_fast_path: current_rank >= 5 && hot.current_rtt_ms >= 0 && hot.current_rtt_ms < 80,
        has_recent_failure: hot.has_recent_failure,
    })
}

fn chip_decide_android_route_probe(
    _cold: &AndroidRouteRankColdPolicy,
    f: ClassifiedAndroidRouteProbeFacts,
) -> Result<bool, String> {
    Ok(f.candidate_valid
        && !f.current_fast_path
        && !f.has_recent_failure
        && f.candidate_rank >= f.current_rank)
}

#[compile_chips(typed)]
pub fn android_route_probe_upgrade_chips(
) -> impl CompositeChip<AndroidRouteRankColdPolicy, AndroidRouteProbeHotInput, bool> {
    StaticChain::bind_chips(
        "android.route.probe_upgrade.chips",
        "route_probe_facts",
        "route_probe_allowed",
        [
            Chip::new(
                "classify_android_route_probe",
                "route_probe_facts",
                "classified_route_probe",
                Effect::Pure,
                chip_classify_android_route_probe,
            ),
            Chip::new(
                "decide_android_route_probe",
                "classified_route_probe",
                "route_probe_allowed",
                Effect::Pure,
                chip_decide_android_route_probe,
            ),
        ],
    )
}

#[derive(Debug, Clone)]
pub struct AndroidRouteFastPathRelayHotInput {
    pub has_profile: bool,
    pub network_epoch_matches: bool,
    pub last_good_path: Option<String>,
    pub has_recent_direct_failure: bool,
}

fn chip_classify_android_route_fast_relay(
    cold: &AndroidRouteRankColdPolicy,
    hot: AndroidRouteFastPathRelayHotInput,
) -> Result<(bool, bool), String> {
    let relay_path = hot
        .last_good_path
        .as_deref()
        .map(|p| cold.relay_paths.contains(&p))
        .unwrap_or(false);
    Ok((
        hot.has_profile && hot.network_epoch_matches && relay_path,
        hot.has_recent_direct_failure,
    ))
}

fn chip_decide_android_route_fast_relay(
    _cold: &AndroidRouteRankColdPolicy,
    f: (bool, bool),
) -> Result<bool, String> {
    Ok(f.0 && f.1)
}

#[compile_chips(typed)]
pub fn android_route_fast_path_relay_chips(
) -> impl CompositeChip<AndroidRouteRankColdPolicy, AndroidRouteFastPathRelayHotInput, bool> {
    StaticChain::bind_chips(
        "android.route.fast_path_relay.chips",
        "route_fast_relay_facts",
        "route_fast_relay_allowed",
        [
            Chip::new(
                "classify_android_route_fast_relay",
                "route_fast_relay_facts",
                "classified_fast_relay",
                Effect::Pure,
                chip_classify_android_route_fast_relay,
            ),
            Chip::new(
                "decide_android_route_fast_relay",
                "classified_fast_relay",
                "route_fast_relay_allowed",
                Effect::Pure,
                chip_decide_android_route_fast_relay,
            ),
        ],
    )
}

fn non_empty(value: &str) -> bool {
    !value.trim().is_empty()
}

fn parse_numeric_ipv4(host: &str) -> Option<u32> {
    if !non_empty(host) {
        return None;
    }
    let parts: Vec<&str> = host.trim().split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut acc = 0u32;
    for part in parts {
        if part.is_empty() || part.len() > 3 || !part.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let octet: u32 = part.parse().ok()?;
        if octet > 255 {
            return None;
        }
        acc = (acc << 8) | octet;
    }
    Some(acc)
}

fn is_local_lan_host(host: &str, local_subnets: &[(u32, u32)]) -> bool {
    let Some(remote) = parse_numeric_ipv4(host) else {
        return false;
    };
    if ((remote >> 24) & 0xff) == 127 {
        return true;
    }
    local_subnets
        .iter()
        .any(|(network, mask)| (remote & mask) == *network)
}

fn strip_host_scheme(value: &str) -> &str {
    let without_scheme = match value.find("://") {
        Some(idx) => {
            let prefix = &value[..idx];
            if !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_lowercase()) {
                &value[idx + 3..]
            } else {
                value
            }
        }
        None => value,
    };
    let without_path = without_scheme.split('/').next().unwrap_or(without_scheme);
    without_path.split(':').next().unwrap_or(without_path)
}

fn is_private_or_loopback_ipv4(host: &str) -> bool {
    if !non_empty(host) {
        return false;
    }
    let value = strip_host_scheme(host.trim());
    let parts: Vec<&str> = value.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let Some(first) = parts[0].parse::<i32>().ok() else {
        return false;
    };
    let Some(second) = parts[1].parse::<i32>().ok() else {
        return false;
    };
    first == 10
        || first == 127
        || (first == 192 && second == 168)
        || (first == 172 && (16..=31).contains(&second))
}

fn is_likely_tailscale(host: &str) -> bool {
    if !non_empty(host) {
        return false;
    }
    let trimmed = host.trim();
    if trimmed.ends_with(".ts.net") {
        return true;
    }
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let Some(first) = parts[0].parse::<i32>().ok() else {
        return false;
    };
    let Some(second) = parts[1].parse::<i32>().ok() else {
        return false;
    };
    first == 100 && (64..=127).contains(&second)
}

fn is_likely_ipv6(host: &str) -> bool {
    let trimmed = host.trim();
    trimmed.starts_with('[') || (trimmed.contains(':') && !trimmed.contains("://"))
}

fn resolve_same_subnet_lan_host(
    lan_hosts: &[String],
    lan_host: Option<&str>,
    bridge_host: Option<&str>,
    local_subnets: &[(u32, u32)],
) -> Option<String> {
    if let Some(found) = lan_hosts
        .iter()
        .find(|h| non_empty(h) && is_local_lan_host(h, local_subnets))
    {
        return Some(found.trim().to_string());
    }
    if let Some(host) = lan_host.filter(|h| non_empty(h) && is_local_lan_host(h, local_subnets)) {
        return Some(host.trim().to_string());
    }
    bridge_host
        .filter(|h| non_empty(h) && is_local_lan_host(h, local_subnets))
        .map(|h| h.trim().to_string())
}

#[derive(Debug, Clone)]
pub struct AndroidHostResolveHotInput {
    pub target_present: bool,
    pub path: Option<AndroidRoutePath>,
    pub manual: bool,
    pub lan_hosts: Vec<String>,
    pub lan_host: Option<String>,
    pub tailscale_host: Option<String>,
    pub ipv6_host: Option<String>,
    pub ipv4_host: Option<String>,
    pub bridge_host: Option<String>,
    pub relay_host_id: Option<String>,
    pub local_subnets: Vec<(u32, u32)>,
}

fn chip_inspect_android_host_resolve(
    cold: &AndroidRouteRankColdPolicy,
    hot: AndroidHostResolveHotInput,
) -> Result<AndroidResolvedHostFacts, String> {
    let resolver = hot.path.and_then(|p| {
        cold.path_host_rules
            .iter()
            .find(|r| r.path == p)
            .map(|r| r.resolver)
    });
    let Some(resolver) = resolver.filter(|_| hot.target_present && hot.path.is_some()) else {
        return Ok(AndroidResolvedHostFacts {
            resolver_kind: None,
            host: None,
        });
    };
    let bridge = hot.bridge_host.as_deref().unwrap_or("");
    let resolved = match resolver {
        AndroidPathHostResolverKind::Lan => resolve_same_subnet_lan_host(
            &hot.lan_hosts,
            hot.lan_host.as_deref(),
            hot.bridge_host.as_deref(),
            &hot.local_subnets,
        )
        .or_else(|| {
            let manual_allowed = hot.manual;
            let lan_host = hot
                .lan_host
                .as_deref()
                .filter(|h| non_empty(h))
                .map(str::to_string);
            let first_lan = hot.lan_hosts.first().filter(|h| non_empty(h)).cloned();
            let bridge_allowed =
                (non_empty(bridge) && !is_likely_tailscale(bridge)).then(|| bridge.to_string());
            (manual_allowed)
                .then(|| lan_host.or(first_lan).or(bridge_allowed))
                .flatten()
        }),
        AndroidPathHostResolverKind::Tailscale => hot
            .tailscale_host
            .as_deref()
            .filter(|h| non_empty(h))
            .map(str::to_string)
            .or_else(|| is_likely_tailscale(bridge).then(|| bridge.to_string())),
        AndroidPathHostResolverKind::Ipv6 => hot
            .ipv6_host
            .as_deref()
            .filter(|h| non_empty(h))
            .map(str::to_string)
            .or_else(|| is_likely_ipv6(bridge).then(|| bridge.to_string())),
        AndroidPathHostResolverKind::Ipv4 => hot
            .ipv4_host
            .as_deref()
            .filter(|h| non_empty(h))
            .map(str::to_string)
            .or_else(|| {
                (non_empty(bridge)
                    && !is_likely_tailscale(bridge)
                    && !is_likely_ipv6(bridge)
                    && (hot.manual || !is_private_or_loopback_ipv4(bridge)))
                .then(|| bridge.to_string())
            }),
        AndroidPathHostResolverKind::RtcDirect => None,
        AndroidPathHostResolverKind::RtcRelay => {
            (non_empty(hot.relay_host_id.as_deref().unwrap_or("")) && non_empty(bridge))
                .then(|| bridge.to_string())
        }
    };
    Ok(AndroidResolvedHostFacts {
        resolver_kind: Some(resolver),
        host: resolved,
    })
}

#[derive(Debug, Clone)]
struct AndroidResolvedHostFacts {
    resolver_kind: Option<AndroidPathHostResolverKind>,
    host: Option<String>,
}

fn chip_decide_android_host_resolve_final(
    _cold: &AndroidRouteRankColdPolicy,
    f: AndroidResolvedHostFacts,
) -> Result<Option<String>, String> {
    Ok(f.resolver_kind.and(f.host))
}

#[compile_chips(typed)]
pub fn android_route_host_resolve_chips(
) -> impl CompositeChip<AndroidRouteRankColdPolicy, AndroidHostResolveHotInput, Option<String>> {
    StaticChain::bind_chips(
        "android.route.host_resolve.chips",
        "route_host_request",
        "resolved_host",
        [
            Chip::new(
                "inspect_android_host_resolve",
                "route_host_request",
                "classified_host_resolve",
                Effect::Pure,
                chip_inspect_android_host_resolve,
            ),
            Chip::new(
                "decide_android_host_resolve",
                "classified_host_resolve",
                "resolved_host",
                Effect::Pure,
                chip_decide_android_host_resolve_final,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidConnectionEventType {
    BindTarget,
    SetRoutePolicy,
    ReleaseTarget,
    TransportOpening,
    MuxReady,
    ChannelOpened,
    ChannelClosed,
    HeartbeatPong,
    ServerActivity,
    TransportResolved,
    TransportFlowChanged,
    HeartbeatMissed,
    TransportFailure,
    AuthenticationFailure,
    TerminalFailure,
    ReconnectAttempt,
    BackoffTimerFired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AndroidTransitionGuard {
    Always,
    TargetPresent,
    PolicyPresent,
    OpeningGeneration,
    ActiveGeneration,
    ChannelOpened,
    ChannelClosed,
    HeartbeatBelowThreshold,
}

#[derive(Debug, Clone, Copy)]
pub struct AndroidStateTransitionRow {
    pub from_states: &'static [AndroidConnectionState],
    pub on: AndroidConnectionEventType,
    pub guard: AndroidTransitionGuard,
    pub next_state: Option<AndroidConnectionState>,
    pub retire_generation: bool,
    pub reset_heartbeat: bool,
}

const ANY_STATE: &[AndroidConnectionState] = &[];
const CONNECTED_STATES: &[AndroidConnectionState] = &[
    AndroidConnectionState::MuxReady,
    AndroidConnectionState::ChannelsReady,
    AndroidConnectionState::Healthy,
];
const OPENING_ALLOWED_STATES: &[AndroidConnectionState] = &[
    AndroidConnectionState::ResolvingTarget,
    AndroidConnectionState::BackoffReconnect,
];
const MUX_READY_ALLOWED_STATES: &[AndroidConnectionState] = &[
    AndroidConnectionState::Connecting,
    AndroidConnectionState::MuxReady,
];
const BACKOFF_ONLY: &[AndroidConnectionState] = &[AndroidConnectionState::BackoffReconnect];

pub const ANDROID_CONNECTION_STATE_TRANSITIONS: &[AndroidStateTransitionRow] = &[
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::BindTarget,
        guard: AndroidTransitionGuard::TargetPresent,
        next_state: Some(AndroidConnectionState::ResolvingTarget),
        retire_generation: false,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::SetRoutePolicy,
        guard: AndroidTransitionGuard::PolicyPresent,
        next_state: None,
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::ReleaseTarget,
        guard: AndroidTransitionGuard::Always,
        next_state: Some(AndroidConnectionState::Idle),
        retire_generation: false,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: OPENING_ALLOWED_STATES,
        on: AndroidConnectionEventType::TransportOpening,
        guard: AndroidTransitionGuard::OpeningGeneration,
        next_state: Some(AndroidConnectionState::Connecting),
        retire_generation: false,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: MUX_READY_ALLOWED_STATES,
        on: AndroidConnectionEventType::MuxReady,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: Some(AndroidConnectionState::MuxReady),
        retire_generation: false,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: CONNECTED_STATES,
        on: AndroidConnectionEventType::ChannelOpened,
        guard: AndroidTransitionGuard::ChannelOpened,
        next_state: Some(AndroidConnectionState::ChannelsReady),
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::ChannelClosed,
        guard: AndroidTransitionGuard::ChannelClosed,
        next_state: None,
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: CONNECTED_STATES,
        on: AndroidConnectionEventType::HeartbeatPong,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: Some(AndroidConnectionState::Healthy),
        retire_generation: false,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: CONNECTED_STATES,
        on: AndroidConnectionEventType::ServerActivity,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: None,
        retire_generation: false,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::TransportResolved,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: None,
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::TransportFlowChanged,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: None,
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: CONNECTED_STATES,
        on: AndroidConnectionEventType::HeartbeatMissed,
        guard: AndroidTransitionGuard::HeartbeatBelowThreshold,
        next_state: None,
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: CONNECTED_STATES,
        on: AndroidConnectionEventType::HeartbeatMissed,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: Some(AndroidConnectionState::BackoffReconnect),
        retire_generation: true,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::TransportFailure,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: Some(AndroidConnectionState::BackoffReconnect),
        retire_generation: true,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::AuthenticationFailure,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: Some(AndroidConnectionState::AuthenticationError),
        retire_generation: true,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: ANY_STATE,
        on: AndroidConnectionEventType::TerminalFailure,
        guard: AndroidTransitionGuard::ActiveGeneration,
        next_state: Some(AndroidConnectionState::TerminalError),
        retire_generation: true,
        reset_heartbeat: true,
    },
    AndroidStateTransitionRow {
        from_states: BACKOFF_ONLY,
        on: AndroidConnectionEventType::ReconnectAttempt,
        guard: AndroidTransitionGuard::Always,
        next_state: Some(AndroidConnectionState::ResolvingTarget),
        retire_generation: false,
        reset_heartbeat: false,
    },
    AndroidStateTransitionRow {
        from_states: BACKOFF_ONLY,
        on: AndroidConnectionEventType::BackoffTimerFired,
        guard: AndroidTransitionGuard::Always,
        next_state: Some(AndroidConnectionState::ResolvingTarget),
        retire_generation: false,
        reset_heartbeat: false,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct AndroidStateTransitionColdPolicy {
    pub rules: &'static [AndroidStateTransitionRow],
    pub heartbeat_misses_before_reconnect: i32,
}

pub const DEFAULT_ANDROID_STATE_TRANSITION_COLD_POLICY: AndroidStateTransitionColdPolicy =
    AndroidStateTransitionColdPolicy {
        rules: ANDROID_CONNECTION_STATE_TRANSITIONS,
        heartbeat_misses_before_reconnect: 3,
    };

#[derive(Debug, Clone, Copy)]
pub struct AndroidStateTransitionHotInput {
    pub state: AndroidConnectionState,
    pub event: AndroidConnectionEventType,
    pub has_target: bool,
    pub has_policy: bool,
    pub generation_present: bool,
    pub snapshot_generation_present: bool,
    pub generation_matches: bool,
    pub generation_retired: bool,
    pub channel_id_present: bool,
    pub session_name_present: bool,
    pub heartbeat_misses: i32,
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedAndroidStateTransitionFacts {
    state: AndroidConnectionState,
    active_generation: bool,
    next_state: Option<AndroidConnectionState>,
    retire_generation: bool,
    reset_heartbeat: bool,
    matched: bool,
}

fn chip_classify_android_state_transition(
    cold: &AndroidStateTransitionColdPolicy,
    hot: AndroidStateTransitionHotInput,
) -> Result<ClassifiedAndroidStateTransitionFacts, String> {
    let active_generation = hot.generation_present
        && hot.snapshot_generation_present
        && hot.generation_matches
        && !hot.generation_retired;
    let opening_generation = hot.generation_present && !hot.generation_retired;
    let guard_matches = |guard: AndroidTransitionGuard| match guard {
        AndroidTransitionGuard::Always => true,
        AndroidTransitionGuard::TargetPresent => hot.has_target,
        AndroidTransitionGuard::PolicyPresent => hot.has_policy,
        AndroidTransitionGuard::OpeningGeneration => opening_generation,
        AndroidTransitionGuard::ActiveGeneration => active_generation,
        AndroidTransitionGuard::ChannelOpened => {
            active_generation && hot.channel_id_present && hot.session_name_present
        }
        AndroidTransitionGuard::ChannelClosed => active_generation && hot.channel_id_present,
        AndroidTransitionGuard::HeartbeatBelowThreshold => {
            active_generation && (hot.heartbeat_misses + 1) < cold.heartbeat_misses_before_reconnect
        }
    };
    let matched_row = cold.rules.iter().find(|row| {
        row.on == hot.event
            && (row.from_states.is_empty() || row.from_states.contains(&hot.state))
            && guard_matches(row.guard)
    });
    match matched_row {
        Some(row) => Ok(ClassifiedAndroidStateTransitionFacts {
            state: hot.state,
            active_generation,
            next_state: row.next_state,
            retire_generation: row.retire_generation,
            reset_heartbeat: row.reset_heartbeat,
            matched: true,
        }),
        None => Ok(ClassifiedAndroidStateTransitionFacts {
            state: hot.state,
            active_generation,
            next_state: None,
            retire_generation: false,
            reset_heartbeat: false,
            matched: false,
        }),
    }
}

fn chip_decide_android_state_transition(
    _cold: &AndroidStateTransitionColdPolicy,
    f: ClassifiedAndroidStateTransitionFacts,
) -> Result<AndroidStateTransitionDecision, String> {
    Ok(AndroidStateTransitionDecision {
        matched: f.matched,
        next_state: f.next_state.unwrap_or(f.state),
        state_unchanged: f.next_state.is_none(),
        retire_generation: f.retire_generation,
        reset_heartbeat: f.reset_heartbeat,
        active_generation: f.active_generation,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AndroidStateTransitionDecision {
    pub matched: bool,
    pub next_state: AndroidConnectionState,
    pub state_unchanged: bool,
    pub retire_generation: bool,
    pub reset_heartbeat: bool,
    pub active_generation: bool,
}

#[compile_chips(typed)]
pub fn android_connection_state_transition_chips() -> impl CompositeChip<
    AndroidStateTransitionColdPolicy,
    AndroidStateTransitionHotInput,
    AndroidStateTransitionDecision,
> {
    StaticChain::bind_chips(
        "android.connection_service.state_transition.chips",
        "state_transition_facts",
        "state_transition_decision",
        [
            Chip::new(
                "classify_android_state_transition",
                "state_transition_facts",
                "classified_state_transition",
                Effect::Pure,
                chip_classify_android_state_transition,
            ),
            Chip::new(
                "decide_android_state_transition",
                "classified_state_transition",
                "state_transition_decision",
                Effect::Pure,
                chip_decide_android_state_transition,
            ),
        ],
    )
}

#[cfg(test)]
mod chip_tests {
    use super::*;

    #[test]
    fn android_connection_service_chips_enforce_hot_32b_and_cold_table_swap() {
        assert!(std::mem::size_of::<AndroidNetworkRetireHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedAndroidNetworkRetireFacts>() <= 32);
        assert!(std::mem::size_of::<AndroidSendAdmissionHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedAndroidSendAdmissionFacts>() <= 32);
        assert!(std::mem::size_of::<AndroidSendRetryHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedAndroidSendRetryFacts>() <= 32);
        assert!(std::mem::size_of::<AndroidRtcFlowDrainHotInput>() <= 32);
        assert!(std::mem::size_of::<ClassifiedAndroidRtcFlowDrainFacts>() <= 32);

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
        static EAGER_RETIRE: &[AndroidNetworkRetireRow] = &[AndroidNetworkRetireRow {
            has_generation: true,
            is_new_network: Some(false),
            in_backoff_state: None,
            confirmed_offline_lost: Some(true),
            action: AndroidNetworkRetireAction::FailAndScheduleBackoff,
        }];
        assert_eq!(
            android_network_retire_chips()
                .run(
                    &AndroidNetworkRetireColdPolicy {
                        rules: EAGER_RETIRE
                    },
                    retire_hot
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
        assert_eq!(
            android_send_admission_chips()
                .run(
                    &AndroidSendAdmissionColdPolicy {
                        rules: ANDROID_SEND_ADMISSION_TABLE,
                        high_water_bytes: 64 * 1024
                    },
                    send_hot
                )
                .unwrap(),
            AndroidSendAdmissionAction::EnqueueDeferred
        );

        let retry_hot = AndroidSendRetryHotInput {
            lane_buffered_bytes: 96 * 1024,
            flags: RETRY_FLAG_INPUT_SENDABLE
                | RETRY_FLAG_RTC_LANE_OPEN
                | RETRY_FLAG_CONGESTION_DRAINING,
        };
        assert_eq!(
            android_send_retry_chips()
                .run(&DEFAULT_ANDROID_SEND_RETRY_COLD_POLICY, retry_hot)
                .unwrap(),
            AndroidSendRetryPrecheckAction::DeferDrainingAboveLowWater
        );
        assert_eq!(
            android_send_retry_chips()
                .run(
                    &AndroidSendRetryColdPolicy {
                        rules: ANDROID_SEND_RETRY_TABLE,
                        high_water_bytes: 128 * 1024,
                        low_water_bytes: 112 * 1024
                    },
                    retry_hot
                )
                .unwrap(),
            AndroidSendRetryPrecheckAction::SendAndClearDraining
        );

        let flow_hot = AndroidRtcFlowDrainHotInput {
            stalled_buffered_bytes: 90 * 1024,
            aggregate_buffered_bytes: 48 * 1024,
            owner_lane_buffered_bytes: 48 * 1024,
            flags: FLOW_FLAG_SEND_STALLED | FLOW_FLAG_CONGESTION_DRAINING,
        };
        assert_eq!(
            android_rtc_flow_drain_chips()
                .run(&DEFAULT_ANDROID_RTC_FLOW_DRAIN_COLD_POLICY, flow_hot)
                .unwrap(),
            AndroidRtcFlowDrainAction::UnstallClearDrainAndResume
        );
        assert_eq!(
            android_rtc_flow_drain_chips()
                .run(
                    &AndroidRtcFlowDrainColdPolicy {
                        rules: ANDROID_RTC_FLOW_DRAIN_TABLE,
                        high_water_bytes: 128 * 1024,
                        low_water_bytes: 32 * 1024
                    },
                    flow_hot
                )
                .unwrap(),
            AndroidRtcFlowDrainAction::UnstallAndResume
        );
    }

    #[test]
    fn android_foreground_route_and_state_transition_chips_match_java_policy() {
        let resume = android_foreground_resume_chips()
            .run(
                &DEFAULT_ANDROID_FOREGROUND_RESUME_COLD_POLICY,
                AndroidForegroundResumeHotInput {
                    state: AndroidConnectionState::Healthy,
                    in_backoff: false,
                    silence_exceeded: true,
                    probe_pending: false,
                },
            )
            .unwrap();
        assert_eq!(resume, AndroidForegroundResumeAction::SendFastLivenessProbe);
        let backoff = android_foreground_resume_chips()
            .run(
                &DEFAULT_ANDROID_FOREGROUND_RESUME_COLD_POLICY,
                AndroidForegroundResumeHotInput {
                    state: AndroidConnectionState::Connecting,
                    in_backoff: true,
                    silence_exceeded: false,
                    probe_pending: false,
                },
            )
            .unwrap();
        assert_eq!(backoff, AndroidForegroundResumeAction::WakeBackoffReconnect);

        assert_eq!(
            android_mux_error_disposition_chips()
                .run(
                    &DEFAULT_ANDROID_MUX_ERROR_DISPOSITION_COLD_POLICY,
                    AndroidMuxErrorHotInput {
                        code: Some("unauthorized".into())
                    }
                )
                .unwrap(),
            AndroidMuxErrorDisposition::AuthFailure
        );
        assert_eq!(
            android_mux_error_disposition_chips()
                .run(
                    &DEFAULT_ANDROID_MUX_ERROR_DISPOSITION_COLD_POLICY,
                    AndroidMuxErrorHotInput { code: None }
                )
                .unwrap(),
            AndroidMuxErrorDisposition::PublishServerFrame
        );

        assert_eq!(
            android_route_bandwidth_rank_chips()
                .run(
                    &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                    AndroidRouteRankHotInput {
                        path: Some("lan".into())
                    }
                )
                .unwrap(),
            5
        );
        assert_eq!(
            android_route_bandwidth_rank_chips()
                .run(
                    &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                    AndroidRouteRankHotInput {
                        path: Some("unknown".into())
                    }
                )
                .unwrap(),
            0
        );
        assert!(android_route_probe_upgrade_chips()
            .run(
                &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                AndroidRouteProbeHotInput {
                    current_path: Some("ws-relay".into()),
                    candidate_path: Some("lan".into()),
                    current_rtt_ms: 120,
                    has_recent_failure: false,
                }
            )
            .unwrap());
        assert!(!android_route_probe_upgrade_chips()
            .run(
                &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                AndroidRouteProbeHotInput {
                    current_path: Some("lan".into()),
                    candidate_path: Some("ipv4".into()),
                    current_rtt_ms: 20,
                    has_recent_failure: false,
                }
            )
            .unwrap());
        assert!(android_route_fast_path_relay_chips()
            .run(
                &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                AndroidRouteFastPathRelayHotInput {
                    has_profile: true,
                    network_epoch_matches: true,
                    last_good_path: Some("ws-relay".into()),
                    has_recent_direct_failure: true,
                }
            )
            .unwrap());

        let resolved = android_route_host_resolve_chips()
            .run(
                &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                AndroidHostResolveHotInput {
                    target_present: true,
                    path: Some(AndroidRoutePath::Lan),
                    manual: true,
                    lan_hosts: vec!["192.168.1.9".into()],
                    lan_host: None,
                    tailscale_host: None,
                    ipv6_host: None,
                    ipv4_host: None,
                    bridge_host: Some("10.0.0.2".into()),
                    relay_host_id: None,
                    local_subnets: vec![(0xC0A80100, 0xFFFFFF00)],
                },
            )
            .unwrap();
        assert_eq!(resolved.as_deref(), Some("192.168.1.9"));
        let tailscale = android_route_host_resolve_chips()
            .run(
                &DEFAULT_ANDROID_ROUTE_RANK_COLD_POLICY,
                AndroidHostResolveHotInput {
                    target_present: true,
                    path: Some(AndroidRoutePath::Tailscale),
                    manual: false,
                    lan_hosts: Vec::new(),
                    lan_host: None,
                    tailscale_host: None,
                    ipv6_host: None,
                    ipv4_host: None,
                    bridge_host: Some("machine.ts.net".into()),
                    relay_host_id: None,
                    local_subnets: Vec::new(),
                },
            )
            .unwrap();
        assert_eq!(tailscale.as_deref(), Some("machine.ts.net"));

        let base = AndroidStateTransitionHotInput {
            state: AndroidConnectionState::Healthy,
            event: AndroidConnectionEventType::HeartbeatMissed,
            has_target: true,
            has_policy: true,
            generation_present: true,
            snapshot_generation_present: true,
            generation_matches: true,
            generation_retired: false,
            channel_id_present: true,
            session_name_present: true,
            heartbeat_misses: 0,
        };
        let below = android_connection_state_transition_chips()
            .run(&DEFAULT_ANDROID_STATE_TRANSITION_COLD_POLICY, base)
            .unwrap();
        assert!(
            below.matched
                && below.state_unchanged
                && below.next_state == AndroidConnectionState::Healthy
        );
        let threshold = android_connection_state_transition_chips()
            .run(
                &DEFAULT_ANDROID_STATE_TRANSITION_COLD_POLICY,
                AndroidStateTransitionHotInput {
                    heartbeat_misses: 2,
                    ..base
                },
            )
            .unwrap();
        assert!(
            threshold.matched
                && threshold.retire_generation
                && threshold.next_state == AndroidConnectionState::BackoffReconnect
        );
        let stale = android_connection_state_transition_chips()
            .run(
                &DEFAULT_ANDROID_STATE_TRANSITION_COLD_POLICY,
                AndroidStateTransitionHotInput {
                    event: AndroidConnectionEventType::TransportFailure,
                    generation_matches: false,
                    ..base
                },
            )
            .unwrap();
        assert!(!stale.matched);
        let bind = android_connection_state_transition_chips()
            .run(
                &DEFAULT_ANDROID_STATE_TRANSITION_COLD_POLICY,
                AndroidStateTransitionHotInput {
                    state: AndroidConnectionState::Idle,
                    event: AndroidConnectionEventType::BindTarget,
                    has_target: true,
                    ..base
                },
            )
            .unwrap();
        assert!(
            bind.matched
                && bind.next_state == AndroidConnectionState::ResolvingTarget
                && bind.reset_heartbeat
        );
    }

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
