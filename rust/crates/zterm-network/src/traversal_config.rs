// @chip:circuit-pure
//! Pure traversal configuration policy (`traversal_config.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/config.ts` and
//! `packages/shared/src/connection/network-target.ts`. URL objects, caching,
//! candidate assembly and platform transport shells remain in TS.

use crate::endpoint_host::{
    extract_url_host, is_loopback_host_value, is_private_lan_ipv4_value,
    parse_endpoint_host_value, EndpointHostColdPolicy, DEFAULT_ENDPOINT_HOST_COLD_POLICY,
};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TraversalPathRule {
    pub path: &'static str,
}

// @table:decisions object=TraversalPathRule module=zterm_network
pub const DEFAULT_TRAVERSAL_PATH_PRIORITY: &[TraversalPathRule] = &[
    TraversalPathRule { path: "lan" },
    TraversalPathRule { path: "rtc-direct" },
    TraversalPathRule { path: "tailscale" },
    TraversalPathRule { path: "rtc-relay" },
    TraversalPathRule { path: "ipv4" },
    TraversalPathRule { path: "ipv6" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TraversalStunHostRule {
    pub url: &'static str,
}

// @table:decisions object=TraversalStunHostRule module=zterm_network
pub const PUBLIC_UDP_HOLE_PUNCH_STUN_HOSTS: &[TraversalStunHostRule] =
    &[TraversalStunHostRule { url: "stun:stun.cloudflare.com:3478" }];

#[derive(Debug, Clone, Copy)]
pub struct TraversalConfigColdPolicy {
    pub default_path_priority: &'static [TraversalPathRule],
    pub public_stun_hosts: &'static [TraversalStunHostRule],
    pub endpoint_host: EndpointHostColdPolicy,
}

pub const DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY: TraversalConfigColdPolicy = TraversalConfigColdPolicy {
    default_path_priority: DEFAULT_TRAVERSAL_PATH_PRIORITY,
    public_stun_hosts: PUBLIC_UDP_HOLE_PUNCH_STUN_HOSTS,
    endpoint_host: DEFAULT_ENDPOINT_HOST_COLD_POLICY,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalPathOrderRequest {
    pub mode: String,
    #[serde(default)]
    pub path_priority: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalPathOrderOutcome {
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalTransportModeRequest {
    #[serde(default)]
    pub target_mode: Option<String>,
    #[serde(default)]
    pub settings_mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalTransportModeOutcome {
    pub mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalDirectPathRequest {
    #[serde(default)]
    pub host: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalDirectPathOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalTailscaleHostRequest {
    #[serde(default)]
    pub host: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalTailscaleHostOutcome {
    pub is_tailscale: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalEndpointDaemonMatchRequest {
    #[serde(default)]
    pub target_relay_host_id: Option<String>,
    #[serde(default)]
    pub target_daemon_host_id: Option<String>,
    #[serde(default)]
    pub endpoint_relay_host_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalEndpointDaemonMatchOutcome {
    pub matches: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalAutoWsCandidateRequest {
    pub path: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalAutoWsCandidateOutcome {
    pub allowed: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalTurnIceRequest {
    #[serde(default)]
    pub relay_turn_url: Option<String>,
    #[serde(default)]
    pub relay_turn_username: Option<String>,
    #[serde(default)]
    pub relay_turn_credential: Option<String>,
    #[serde(default)]
    pub turn_server_url: Option<String>,
    #[serde(default)]
    pub turn_username: Option<String>,
    #[serde(default)]
    pub turn_credential: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalIceServerOutcome {
    pub urls: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalIceServersOutcome {
    pub servers: Vec<TraversalIceServerOutcome>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraversalDirectIceRequest {
    #[serde(default)]
    pub relay_turn_url: Option<String>,
    #[serde(default)]
    pub turn_server_url: Option<String>,
}

// ---------------------------------------------------------------------------
// Pure helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn trimmed(value: Option<&str>) -> &str {
    value.unwrap_or("").trim()
}

fn known_path(cold: &TraversalConfigColdPolicy, path: &str) -> bool {
    lut::lookup_unique(cold.default_path_priority, |rule| rule.path == path).is_ok()
}

fn normalize_path_priority(cold: &TraversalConfigColdPolicy, input: &[String]) -> Vec<String> {
    let mut next: Vec<String> = Vec::new();
    input
        .iter()
        .filter(|path| known_path(cold, path.as_str()))
        .for_each(|path| {
            (!next.contains(path)).then(|| next.push(path.clone()));
        });
    cold.default_path_priority.iter().for_each(|rule| {
        let path = rule.path.to_string();
        (!next.contains(&path)).then(|| next.push(path));
    });
    next
}

fn resolve_path_order_value(cold: &TraversalConfigColdPolicy, request: &TraversalPathOrderRequest) -> Vec<String> {
    let default_paths = || {
        cold.default_path_priority
            .iter()
            .map(|rule| rule.path.to_string())
            .collect::<Vec<String>>()
    };
    cmp::eq(request.mode.as_str(), "auto")
        .then(default_paths)
        .unwrap_or_else(|| normalize_path_priority(cold, request.path_priority.as_deref().unwrap_or(&[])))
}

fn normalize_transport_mode_value(request: &TraversalTransportModeRequest) -> String {
    let target = request.target_mode.as_deref().unwrap_or("");
    let settings = request.settings_mode.as_deref().unwrap_or("");
    let target_valid = logic::or(cmp::eq(target, "websocket"), cmp::eq(target, "webrtc"));
    let settings_valid = logic::or(cmp::eq(settings, "websocket"), cmp::eq(settings, "webrtc"));
    target_valid
        .then(|| target.to_string())
        .or_else(|| settings_valid.then(|| settings.to_string()))
        .unwrap_or_else(|| "auto".to_string())
}

fn parse_ipv4_octets_pub(host: &str) -> Option<[u8; 4]> {
    let parts: Vec<&str> = host.split('.').collect();
    let valid_len = parts.len() == 4;
    let parsed: Option<Vec<u8>> = valid_len
        .then(|| {
            parts
                .iter()
                .map(|part| {
                    logic::and(
                        !part.is_empty(),
                        logic::and(part.len() <= 3, part.bytes().all(|b| b.is_ascii_digit())),
                    )
                    .then(|| part.parse::<u32>().ok())
                    .flatten()
                    .filter(|value| *value <= 255)
                    .map(|value| value as u8)
                })
                .collect()
        })
        .flatten();
    parsed.and_then(|octets| <[u8; 4]>::try_from(octets.as_slice()).ok())
}

fn is_likely_tailscale_value(host: Option<&str>) -> bool {
    let raw = trimmed(host).to_lowercase();
    let tailscale_name = logic::or(raw.ends_with(".ts.net"), raw.contains("tailnet"));
    let tailscale_cgnat = parse_ipv4_octets_pub(&raw)
        .map_or(false, |[a, b, _, _]| logic::and(a == 100, logic::and(b >= 64, b <= 127)));
    logic::and(!raw.is_empty(), logic::or(tailscale_name, tailscale_cgnat))
}

fn is_likely_ipv6_host_value(host: Option<&str>) -> bool {
    let value = trimmed(host);
    let lower = value.to_lowercase();
    let bracketed_raw = logic::and(value.starts_with('['), value.ends_with(']'));
    let has_scheme = lower.contains("://");
    let scheme_host = has_scheme
        .then(|| extract_url_host(value))
        .flatten()
        .map(|parsed| parsed.contains(':'))
        .unwrap_or(false);
    let plain_host = logic::and(!has_scheme, logic::and(value.contains(':'), !value.contains('.')));
    logic::and(
        !value.is_empty(),
        logic::or3(bracketed_raw, scheme_host, plain_host),
    )
}

fn infer_direct_path_value(cold: &TraversalConfigColdPolicy, host: Option<&str>) -> Option<String> {
    let value = trimmed(host);
    let parsed_host = parse_endpoint_host_value(Some(value));
    let tailscale = is_likely_tailscale_value(Some(value));
    let lan = logic::or(
        is_private_lan_ipv4_value(Some(parsed_host.as_str())),
        is_loopback_host_value(&cold.endpoint_host, Some(value)),
    );
    let ipv6 = is_likely_ipv6_host_value(Some(value));
    let result = tailscale
        .then(|| "tailscale".to_string())
        .or_else(|| lan.then(|| "lan".to_string()))
        .or_else(|| ipv6.then(|| "ipv6".to_string()))
        .or_else(|| (!value.is_empty()).then(|| "ipv4".to_string()));
    result
}

fn endpoint_matches_daemon_value(request: &TraversalEndpointDaemonMatchRequest) -> bool {
    let target_relay = trimmed(request.target_relay_host_id.as_deref());
    let target = (!target_relay.is_empty())
        .then(|| target_relay.to_string())
        .unwrap_or_else(|| trimmed(request.target_daemon_host_id.as_deref()).to_string());
    let endpoint = trimmed(request.endpoint_relay_host_id.as_deref());
    logic::or(
        logic::or(target.is_empty(), endpoint.is_empty()),
        cmp::eq(target.as_str(), endpoint),
    )
}

fn allowed_auto_ws_value(cold: &TraversalConfigColdPolicy, request: &TraversalAutoWsCandidateRequest) -> bool {
    let path_allowed = logic::or(cmp::eq(request.path.as_str(), "lan"), cmp::eq(request.path.as_str(), "tailscale"));
    let lower_url = request.url.to_lowercase();
    let has_scheme = lower_url.contains("://");
    let scheme_is_wss = lower_url.starts_with("wss://");
    let host = extract_url_host(&request.url).unwrap_or_default();
    let host_clean = host
        .strip_prefix('[')
        .and_then(|rest| rest.split_once(']'))
        .map(|(inside, _)| inside.to_string())
        .unwrap_or(host);
    let host_allowed = logic::or(
        is_private_lan_ipv4_value(Some(host_clean.as_str())),
        is_loopback_host_value(&cold.endpoint_host, Some(host_clean.as_str())),
    );
    let url_allowed = logic::and(
        has_scheme,
        logic::and(!host_clean.is_empty(), logic::or(scheme_is_wss, host_allowed)),
    );
    logic::or(path_allowed, url_allowed)
}

fn derive_stun_url(turn_url: &str) -> Option<String> {
    let lower = turn_url.to_lowercase();
    let without_scheme = lower
        .starts_with("turns:")
        .then(|| format!("stuns:{}", &turn_url["turns:".len()..]))
        .or_else(|| {
            lower
                .starts_with("turn:")
                .then(|| format!("stun:{}", &turn_url["turn:".len()..]))
        });
    without_scheme
        .map(|value| value.split('?').next().unwrap_or("").to_string())
        .filter(|value| {
            let valid_scheme = logic::or(
                value.to_lowercase().starts_with("stuns:"),
                value.to_lowercase().starts_with("stun:"),
            );
            logic::and(valid_scheme, value != turn_url)
        })
}

fn turn_ice_value(request: &TraversalTurnIceRequest) -> Option<TraversalIceServerOutcome> {
    let relay_url = trimmed(request.relay_turn_url.as_deref());
    let turn_url = (!relay_url.is_empty())
        .then(|| relay_url.to_string())
        .unwrap_or_else(|| trimmed(request.turn_server_url.as_deref()).to_string());
    let relay_user = trimmed(request.relay_turn_username.as_deref());
    let username = (!relay_user.is_empty())
        .then(|| relay_user.to_string())
        .or_else(|| {
            let fallback = trimmed(request.turn_username.as_deref());
            (!fallback.is_empty()).then(|| fallback.to_string())
        });
    let relay_credential = request.relay_turn_credential.as_deref().unwrap_or("");
    let credential = (!relay_credential.is_empty())
        .then(|| relay_credential.to_string())
        .or_else(|| {
            let fallback = request.turn_credential.as_deref().unwrap_or("");
            (!fallback.is_empty()).then(|| fallback.to_string())
        });
    (!turn_url.is_empty()).then(|| TraversalIceServerOutcome {
        urls: turn_url,
        username,
        credential,
    })
}

fn direct_ice_value(cold: &TraversalConfigColdPolicy, request: &TraversalDirectIceRequest) -> Vec<TraversalIceServerOutcome> {
    let relay_url = trimmed(request.relay_turn_url.as_deref());
    let turn_url = (!relay_url.is_empty())
        .then(|| relay_url.to_string())
        .unwrap_or_else(|| trimmed(request.turn_server_url.as_deref()).to_string());
    let derived = derive_stun_url(&turn_url).into_iter().map(|urls| TraversalIceServerOutcome {
        urls,
        username: None,
        credential: None,
    });
    let public = cold.public_stun_hosts.iter().map(|rule| TraversalIceServerOutcome {
        urls: rule.url.to_string(),
        username: None,
        credential: None,
    });
    derived.chain(public).collect()
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct PathOrderFacts(TraversalPathOrderRequest);
fn chip_classify_path_order(_: &TraversalConfigColdPolicy, input: TraversalPathOrderRequest) -> Result<PathOrderFacts, String> { Ok(PathOrderFacts(input)) }
fn chip_decide_path_order(cold: &TraversalConfigColdPolicy, facts: PathOrderFacts) -> Result<TraversalPathOrderOutcome, String> {
    Ok(TraversalPathOrderOutcome { paths: resolve_path_order_value(cold, &facts.0) })
}
#[compile_chips(typed)]
pub fn traversal_config_resolve_path_order_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalPathOrderRequest, TraversalPathOrderOutcome> {
    StaticChain::bind_chips("traversal_config.resolve_path_order", "traversal_path_order_request", "traversal_path_order_outcome", [
        Chip::new("classify_path_order", "traversal_path_order_request", "path_order_facts", Effect::Pure, chip_classify_path_order),
        Chip::new("decide_path_order", "path_order_facts", "traversal_path_order_outcome", Effect::Pure, chip_decide_path_order),
    ])
}

#[derive(Debug, Clone)]
struct TransportModeFacts(TraversalTransportModeRequest);
fn chip_classify_transport_mode(_: &TraversalConfigColdPolicy, input: TraversalTransportModeRequest) -> Result<TransportModeFacts, String> { Ok(TransportModeFacts(input)) }
fn chip_decide_transport_mode(_: &TraversalConfigColdPolicy, facts: TransportModeFacts) -> Result<TraversalTransportModeOutcome, String> {
    Ok(TraversalTransportModeOutcome { mode: normalize_transport_mode_value(&facts.0) })
}
#[compile_chips(typed)]
pub fn traversal_config_normalize_transport_mode_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalTransportModeRequest, TraversalTransportModeOutcome> {
    StaticChain::bind_chips("traversal_config.normalize_transport_mode", "traversal_transport_mode_request", "traversal_transport_mode_outcome", [
        Chip::new("classify_transport_mode", "traversal_transport_mode_request", "transport_mode_facts", Effect::Pure, chip_classify_transport_mode),
        Chip::new("decide_transport_mode", "transport_mode_facts", "traversal_transport_mode_outcome", Effect::Pure, chip_decide_transport_mode),
    ])
}

#[derive(Debug, Clone)]
struct DirectPathFacts(TraversalDirectPathRequest);
fn chip_classify_direct_path(_: &TraversalConfigColdPolicy, input: TraversalDirectPathRequest) -> Result<DirectPathFacts, String> { Ok(DirectPathFacts(input)) }
fn chip_decide_direct_path(cold: &TraversalConfigColdPolicy, facts: DirectPathFacts) -> Result<TraversalDirectPathOutcome, String> {
    Ok(TraversalDirectPathOutcome { path: infer_direct_path_value(cold, facts.0.host.as_deref()) })
}
#[compile_chips(typed)]
pub fn traversal_config_infer_direct_path_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalDirectPathRequest, TraversalDirectPathOutcome> {
    StaticChain::bind_chips("traversal_config.infer_direct_path", "traversal_direct_path_request", "traversal_direct_path_outcome", [
        Chip::new("classify_direct_path", "traversal_direct_path_request", "direct_path_facts", Effect::Pure, chip_classify_direct_path),
        Chip::new("decide_direct_path", "direct_path_facts", "traversal_direct_path_outcome", Effect::Pure, chip_decide_direct_path),
    ])
}

#[derive(Debug, Clone)]
struct TailscaleHostFacts(TraversalTailscaleHostRequest);
fn chip_classify_tailscale_host(_: &TraversalConfigColdPolicy, input: TraversalTailscaleHostRequest) -> Result<TailscaleHostFacts, String> { Ok(TailscaleHostFacts(input)) }
fn chip_decide_tailscale_host(_: &TraversalConfigColdPolicy, facts: TailscaleHostFacts) -> Result<TraversalTailscaleHostOutcome, String> {
    Ok(TraversalTailscaleHostOutcome { is_tailscale: is_likely_tailscale_value(facts.0.host.as_deref()) })
}
#[compile_chips(typed)]
pub fn traversal_config_is_likely_tailscale_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalTailscaleHostRequest, TraversalTailscaleHostOutcome> {
    StaticChain::bind_chips("traversal_config.is_likely_tailscale", "traversal_tailscale_host_request", "traversal_tailscale_host_outcome", [
        Chip::new("classify_tailscale_host", "traversal_tailscale_host_request", "tailscale_host_facts", Effect::Pure, chip_classify_tailscale_host),
        Chip::new("decide_tailscale_host", "tailscale_host_facts", "traversal_tailscale_host_outcome", Effect::Pure, chip_decide_tailscale_host),
    ])
}

#[derive(Debug, Clone)]
struct EndpointDaemonMatchFacts(TraversalEndpointDaemonMatchRequest);
fn chip_classify_endpoint_daemon_match(_: &TraversalConfigColdPolicy, input: TraversalEndpointDaemonMatchRequest) -> Result<EndpointDaemonMatchFacts, String> { Ok(EndpointDaemonMatchFacts(input)) }
fn chip_decide_endpoint_daemon_match(_: &TraversalConfigColdPolicy, facts: EndpointDaemonMatchFacts) -> Result<TraversalEndpointDaemonMatchOutcome, String> {
    Ok(TraversalEndpointDaemonMatchOutcome { matches: endpoint_matches_daemon_value(&facts.0) })
}
#[compile_chips(typed)]
pub fn traversal_config_endpoint_matches_daemon_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalEndpointDaemonMatchRequest, TraversalEndpointDaemonMatchOutcome> {
    StaticChain::bind_chips("traversal_config.endpoint_matches_daemon", "traversal_endpoint_daemon_match_request", "traversal_endpoint_daemon_match_outcome", [
        Chip::new("classify_endpoint_daemon_match", "traversal_endpoint_daemon_match_request", "endpoint_daemon_match_facts", Effect::Pure, chip_classify_endpoint_daemon_match),
        Chip::new("decide_endpoint_daemon_match", "endpoint_daemon_match_facts", "traversal_endpoint_daemon_match_outcome", Effect::Pure, chip_decide_endpoint_daemon_match),
    ])
}

#[derive(Debug, Clone)]
struct AutoWsCandidateFacts(TraversalAutoWsCandidateRequest);
fn chip_classify_auto_ws_candidate(_: &TraversalConfigColdPolicy, input: TraversalAutoWsCandidateRequest) -> Result<AutoWsCandidateFacts, String> { Ok(AutoWsCandidateFacts(input)) }
fn chip_decide_auto_ws_candidate(cold: &TraversalConfigColdPolicy, facts: AutoWsCandidateFacts) -> Result<TraversalAutoWsCandidateOutcome, String> {
    Ok(TraversalAutoWsCandidateOutcome { allowed: allowed_auto_ws_value(cold, &facts.0) })
}
#[compile_chips(typed)]
pub fn traversal_config_allowed_auto_ws_candidate_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalAutoWsCandidateRequest, TraversalAutoWsCandidateOutcome> {
    StaticChain::bind_chips("traversal_config.allowed_auto_ws_candidate", "traversal_auto_ws_candidate_request", "traversal_auto_ws_candidate_outcome", [
        Chip::new("classify_auto_ws_candidate", "traversal_auto_ws_candidate_request", "auto_ws_candidate_facts", Effect::Pure, chip_classify_auto_ws_candidate),
        Chip::new("decide_auto_ws_candidate", "auto_ws_candidate_facts", "traversal_auto_ws_candidate_outcome", Effect::Pure, chip_decide_auto_ws_candidate),
    ])
}

#[derive(Debug, Clone)]
struct TurnIceFacts(TraversalTurnIceRequest);
fn chip_classify_turn_ice(_: &TraversalConfigColdPolicy, input: TraversalTurnIceRequest) -> Result<TurnIceFacts, String> { Ok(TurnIceFacts(input)) }
fn chip_decide_turn_ice(_: &TraversalConfigColdPolicy, facts: TurnIceFacts) -> Result<TraversalIceServersOutcome, String> {
    Ok(TraversalIceServersOutcome { servers: turn_ice_value(&facts.0).into_iter().collect() })
}
#[compile_chips(typed)]
pub fn traversal_config_turn_ice_servers_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalTurnIceRequest, TraversalIceServersOutcome> {
    StaticChain::bind_chips("traversal_config.turn_ice_servers", "traversal_turn_ice_request", "traversal_ice_servers_outcome", [
        Chip::new("classify_turn_ice", "traversal_turn_ice_request", "turn_ice_facts", Effect::Pure, chip_classify_turn_ice),
        Chip::new("decide_turn_ice", "turn_ice_facts", "traversal_ice_servers_outcome", Effect::Pure, chip_decide_turn_ice),
    ])
}

#[derive(Debug, Clone)]
struct DirectIceFacts(TraversalDirectIceRequest);
fn chip_classify_direct_ice(_: &TraversalConfigColdPolicy, input: TraversalDirectIceRequest) -> Result<DirectIceFacts, String> { Ok(DirectIceFacts(input)) }
fn chip_decide_direct_ice(cold: &TraversalConfigColdPolicy, facts: DirectIceFacts) -> Result<TraversalIceServersOutcome, String> {
    Ok(TraversalIceServersOutcome { servers: direct_ice_value(cold, &facts.0) })
}
#[compile_chips(typed)]
pub fn traversal_config_direct_ice_servers_chips() -> impl CompositeChip<TraversalConfigColdPolicy, TraversalDirectIceRequest, TraversalIceServersOutcome> {
    StaticChain::bind_chips("traversal_config.direct_ice_servers", "traversal_direct_ice_request", "traversal_ice_servers_outcome", [
        Chip::new("classify_direct_ice", "traversal_direct_ice_request", "direct_ice_facts", Effect::Pure, chip_classify_direct_ice),
        Chip::new("decide_direct_ice", "direct_ice_facts", "traversal_ice_servers_outcome", Effect::Pure, chip_decide_direct_ice),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_order_auto_and_normalized() {
        let order = traversal_config_resolve_path_order_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalPathOrderRequest { mode: "auto".into(), path_priority: Some(vec!["ipv4".into()]) })
            .unwrap();
        assert_eq!(order.paths, vec!["lan", "rtc-direct", "tailscale", "rtc-relay", "ipv4", "ipv6"]);
        let normalized = traversal_config_resolve_path_order_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalPathOrderRequest { mode: "auto-or-webrtc".into(), path_priority: Some(vec!["ipv6".into(), "bad".into(), "ipv6".into(), "lan".into()]) })
            .unwrap();
        assert_eq!(normalized.paths, vec!["ipv6", "lan", "rtc-direct", "tailscale", "rtc-relay", "ipv4"]);
    }

    #[test]
    fn transport_mode_and_direct_path() {
        let mode = traversal_config_normalize_transport_mode_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTransportModeRequest { target_mode: None, settings_mode: Some("webrtc".into()) })
            .unwrap();
        assert_eq!(mode.mode, "webrtc");
        let path = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("100.66.1.82".into()) })
            .unwrap();
        assert_eq!(path.path.as_deref(), Some("tailscale"));
        let lan = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("192.168.1.5".into()) })
            .unwrap();
        assert_eq!(lan.path.as_deref(), Some("lan"));
        let ipv6 = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("[2001:db8::1]".into()) })
            .unwrap();
        assert_eq!(ipv6.path.as_deref(), Some("ipv6"));
        let none = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("  ".into()) })
            .unwrap();
        assert_eq!(none.path, None);
    }

    #[test]
    fn tailscale_and_daemon_matching() {
        assert!(traversal_config_is_likely_tailscale_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTailscaleHostRequest { host: Some("foo.ts.net".into()) })
            .unwrap().is_tailscale);
        assert!(traversal_config_is_likely_tailscale_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTailscaleHostRequest { host: Some("100.66.1.82".into()) })
            .unwrap().is_tailscale);
        assert!(!traversal_config_is_likely_tailscale_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTailscaleHostRequest { host: Some("100.166.1.82".into()) })
            .unwrap().is_tailscale);
        assert!(traversal_config_endpoint_matches_daemon_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalEndpointDaemonMatchRequest { target_relay_host_id: Some(" daemon-a ".into()), target_daemon_host_id: None, endpoint_relay_host_id: Some("daemon-a".into()) })
            .unwrap().matches);
        assert!(traversal_config_endpoint_matches_daemon_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalEndpointDaemonMatchRequest { target_relay_host_id: None, target_daemon_host_id: None, endpoint_relay_host_id: Some("daemon-b".into()) })
            .unwrap().matches);
        assert!(!traversal_config_endpoint_matches_daemon_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalEndpointDaemonMatchRequest { target_relay_host_id: None, target_daemon_host_id: Some("daemon-a".into()), endpoint_relay_host_id: Some("daemon-b".into()) })
            .unwrap().matches);
    }

    #[test]
    fn auto_ws_and_ice_servers() {
        assert!(traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "lan".into(), url: "ws://public.example:3333".into() })
            .unwrap().allowed);
        assert!(traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "ipv4".into(), url: "wss://public.example/ws".into() })
            .unwrap().allowed);
        assert!(traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "ipv4".into(), url: "ws://192.168.1.2:3333".into() })
            .unwrap().allowed);
        assert!(!traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "ipv4".into(), url: "ws://203.0.113.5:3333".into() })
            .unwrap().allowed);

        let turn = traversal_config_turn_ice_servers_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTurnIceRequest {
                relay_turn_url: Some(" turn:relay.example:3478 ".into()),
                relay_turn_username: Some(" user ".into()),
                relay_turn_credential: Some("secret".into()),
                turn_server_url: None,
                turn_username: None,
                turn_credential: None,
            })
            .unwrap();
        assert_eq!(turn.servers, vec![TraversalIceServerOutcome { urls: "turn:relay.example:3478".into(), username: Some("user".into()), credential: Some("secret".into()) }]);
        let direct = traversal_config_direct_ice_servers_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectIceRequest { relay_turn_url: Some("TURNS:relay.example:5349?transport=udp".into()), turn_server_url: None })
            .unwrap();
        assert_eq!(direct.servers.iter().map(|s| s.urls.as_str()).collect::<Vec<_>>(), vec!["stuns:relay.example:5349", "stun:stun.cloudflare.com:3478"]);
    }
}
