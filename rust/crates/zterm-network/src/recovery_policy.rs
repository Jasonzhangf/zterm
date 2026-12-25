// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure connection recovery preflight policy (`recovery.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/recovery-coordinator.ts`.
//! The async fast-ping / Relay negotiation lanes and fetch/abort timers stay in
//! the TS platform shell; timeout floor, endpoint filtering and winner/fallback
//! classification evaluate through `pipeline_runtime::operators` chips.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

use crate::route_auth::endpoint_is_private_lan_or_loopback;

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RecoveryEndpointFilterRule {
    pub id: &'static str,
    pub cellular: Option<bool>,
    pub path_lan: Option<bool>,
    pub private_lan_url: Option<bool>,
    pub nonempty_url: Option<bool>,
    pub keep: bool,
}

// @table:decisions object=RecoveryEndpointFilter module=zterm_network
pub const RECOVERY_ENDPOINT_FILTER_RULES: &[RecoveryEndpointFilterRule] = &[
    RecoveryEndpointFilterRule {
        id: "cellular-lan",
        cellular: Some(true),
        path_lan: Some(true),
        private_lan_url: None,
        nonempty_url: None,
        keep: false,
    },
    RecoveryEndpointFilterRule {
        id: "cellular-private-or-loopback",
        cellular: Some(true),
        path_lan: None,
        private_lan_url: Some(true),
        nonempty_url: None,
        keep: false,
    },
    RecoveryEndpointFilterRule {
        id: "empty-url",
        cellular: None,
        path_lan: None,
        private_lan_url: None,
        nonempty_url: Some(false),
        keep: false,
    },
    RecoveryEndpointFilterRule {
        id: "keep",
        cellular: None,
        path_lan: None,
        private_lan_url: None,
        nonempty_url: Some(true),
        keep: true,
    },
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RecoveryPreflightDefaults {
    pub min_timeout_ms: f64,
    pub default_timeout_ms: f64,
    pub unknown_network_kind: &'static str,
}

pub const RECOVERY_PREFLIGHT_DEFAULTS: RecoveryPreflightDefaults = RecoveryPreflightDefaults {
    min_timeout_ms: 150.0,
    default_timeout_ms: 800.0,
    unknown_network_kind: "unknown",
};

#[derive(Debug, Clone, Copy)]
pub struct RecoveryColdPolicy {
    pub endpoint_rules: &'static [RecoveryEndpointFilterRule],
    pub defaults: RecoveryPreflightDefaults,
}

pub const DEFAULT_RECOVERY_COLD_POLICY: RecoveryColdPolicy = RecoveryColdPolicy {
    endpoint_rules: RECOVERY_ENDPOINT_FILTER_RULES,
    defaults: RECOVERY_PREFLIGHT_DEFAULTS,
};

// ---------------------------------------------------------------------------
// Requests and outcomes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEndpointCandidate {
    pub path: String,
    pub url: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPreparePreflightRequest {
    #[serde(default)]
    pub direct_base_url: Option<String>,
    #[serde(default)]
    pub direct_fast_ping_timeout_ms: Option<f64>,
    #[serde(default)]
    pub network_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPreparePreflightOutcome {
    pub direct_base_url: String,
    pub timeout_ms: f64,
    pub network_kind: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryFilterEndpointsRequest {
    #[serde(default)]
    pub network_kind: String,
    #[serde(default)]
    pub endpoints: Vec<RecoveryEndpointCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryFilterEndpointsOutcome {
    pub endpoints: Vec<RecoveryEndpointCandidate>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDirectPingInput {
    pub ok: bool,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryRelayNegotiationInput {
    pub reachable: bool,
    pub target_online: bool,
    #[serde(default)]
    pub fresh_endpoints: Vec<RecoveryEndpointCandidate>,
    #[serde(default)]
    pub relay_url: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryResolveOutcomeRequest {
    #[serde(default)]
    pub direct_base_url: String,
    pub direct_result: RecoveryDirectPingInput,
    #[serde(default)]
    pub relay_result: Option<RecoveryRelayNegotiationInput>,
    #[serde(default)]
    pub network_kind: String,
    #[serde(default)]
    pub relay_base_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryOutcome {
    pub winner: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direct_base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<Option<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fresh_endpoints: Option<Vec<RecoveryEndpointCandidate>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direct_ping_error: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

// ---------------------------------------------------------------------------
// Pure helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn normalize_base_url(raw: Option<&str>) -> String {
    raw.unwrap_or("").trim().trim_end_matches('/').to_string()
}

fn endpoint_rule_matches(
    rule: &RecoveryEndpointFilterRule,
    cellular: bool,
    path_lan: bool,
    private_lan_url: bool,
    nonempty_url: bool,
) -> bool {
    logic::and4(
        lut::cell_eq(rule.cellular, cellular),
        lut::cell_eq(rule.path_lan, path_lan),
        lut::cell_eq(rule.private_lan_url, private_lan_url),
        lut::cell_eq(rule.nonempty_url, nonempty_url),
    )
}

fn filter_endpoints_value(
    cold: &RecoveryColdPolicy,
    network_kind: &str,
    endpoints: Vec<RecoveryEndpointCandidate>,
) -> Vec<RecoveryEndpointCandidate> {
    let cellular = network_kind == "cellular";
    endpoints
        .into_iter()
        .filter(|endpoint| {
            let path_lan = endpoint.path == "lan";
            let private_lan_url = endpoint_is_private_lan_or_loopback(&endpoint.url);
            let nonempty_url = !endpoint.url.trim().is_empty();
            lut::pla_ordered(
                cold.endpoint_rules,
                |rule| endpoint_rule_matches(rule, cellular, path_lan, private_lan_url, nonempty_url),
                |rule| Ok(*rule),
            )
            .map(|rule| rule.keep)
            .unwrap_or(false)
        })
        .collect()
}

fn nonempty_or(value: Option<&String>, fallback: &str) -> String {
    value
        .filter(|text| !text.is_empty())
        .cloned()
        .unwrap_or(fallback.to_string())
}

fn failed_outcome(reason: &str, detail: String) -> RecoveryOutcome {
    RecoveryOutcome {
        winner: "failed".to_string(),
        direct_base_url: None,
        rtt_ms: None,
        fresh_endpoints: None,
        relay_url: None,
        direct_ping_error: None,
        reason: Some(reason.to_string()),
        detail: Some(detail),
    }
}

fn resolve_outcome_value(
    cold: &RecoveryColdPolicy,
    request: RecoveryResolveOutcomeRequest,
) -> RecoveryOutcome {
    let direct_ok = logic::and(request.direct_result.ok, !request.direct_base_url.is_empty());
    let direct_winner = mux::mux2_lazy(direct_ok, (), |_| Some( RecoveryOutcome {
        winner: "direct-fast-ping".to_string(),
        direct_base_url: Some(request.direct_base_url.clone()),
        rtt_ms: Some(request.direct_result.rtt_ms),
        fresh_endpoints: None,
        relay_url: None,
        direct_ping_error: None,
        reason: None,
        detail: None,
    }), |_| None);
    mux::mux_opt_lazy(direct_winner, |value| value, || {
        request.relay_result.map_or_else(
            || {
                failed_outcome(
                    "no-route",
                    nonempty_or(
                        request.direct_result.error.as_ref(),
                        "直连探测失败且未配置 Relay 协商",
                    ),
                )
            },
            |relay| {
                mux::mux_opt_lazy(mux::mux2_lazy(logic::not(relay.reachable), (), |_| Some( {
                        failed_outcome(
                            "relay-unreachable",
                            nonempty_or(relay.error.as_ref(), "Relay 控制服务器不可达"),
                        )
                    }), |_| None), |value| value, || {
                        mux::mux_opt_lazy(mux::mux2_lazy(logic::not(relay.target_online), (), |_| Some( failed_outcome("target-offline", "目标设备当前在 Relay 上离线".to_string())), |_| None), |value| value, || {
                                let viable = filter_endpoints_value(
                                    cold,
                                    &request.network_kind,
                                    relay.fresh_endpoints.clone(),
                                );
                                let fallback_relay_url = request
                                    .relay_base_url
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|text| !text.is_empty())
                                    .map(str::to_string);
                                RecoveryOutcome {
                                    winner: "relay-negotiated".to_string(),
                                    direct_base_url: None,
                                    rtt_ms: None,
                                    fresh_endpoints: Some(viable),
                                    relay_url: Some(relay.relay_url.or(fallback_relay_url)),
                                    direct_ping_error: Some(request.direct_result.error.clone()),
                                    reason: None,
                                    detail: None,
                                }
                            })
                    })
            },
        )
    })
}

// ---------------------------------------------------------------------------
// Chip 1: prepare_preflight
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct PreparePreflightFacts {
    direct_base_url: String,
    timeout_ms: f64,
    network_kind: String,
}

fn chip_classify_prepare_preflight(
    cold: &RecoveryColdPolicy,
    input: RecoveryPreparePreflightRequest,
) -> Result<PreparePreflightFacts, String> {
    let default_timeout = cold.defaults.default_timeout_ms;
    let requested_timeout = input
        .direct_fast_ping_timeout_ms
        .unwrap_or(default_timeout);
    Ok(PreparePreflightFacts {
        direct_base_url: normalize_base_url(input.direct_base_url.as_deref()),
        timeout_ms: requested_timeout.max(cold.defaults.min_timeout_ms),
        network_kind: input
            .network_kind
            .unwrap_or(cold.defaults.unknown_network_kind.to_string()),
    })
}

fn chip_decide_prepare_preflight(
    _cold: &RecoveryColdPolicy,
    facts: PreparePreflightFacts,
) -> Result<RecoveryPreparePreflightOutcome, String> {
    Ok(RecoveryPreparePreflightOutcome {
        direct_base_url: facts.direct_base_url,
        timeout_ms: facts.timeout_ms,
        network_kind: facts.network_kind,
    })
}

zterm_chips_typed!(
    pub recovery_prepare_preflight_chips,
    CompositeChip<RecoveryColdPolicy, RecoveryPreparePreflightRequest, RecoveryPreparePreflightOutcome>,
    StaticChain::bind_chips(
        "recovery.prepare_preflight",
        "recovery_prepare_preflight_request",
        "recovery_prepare_preflight_outcome",
        [
            Chip::new(
                "classify_prepare_preflight",
                "recovery_prepare_preflight_request",
                "prepare_preflight_facts",
                Effect::Pure,
                chip_classify_prepare_preflight,
            ),
            Chip::new(
                "decide_prepare_preflight",
                "prepare_preflight_facts",
                "recovery_prepare_preflight_outcome",
                Effect::Pure,
                chip_decide_prepare_preflight,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Chip 2: filter_endpoints
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct FilterEndpointsFacts {
    network_kind: String,
    endpoints: Vec<RecoveryEndpointCandidate>,
}

fn chip_classify_filter_endpoints(
    _cold: &RecoveryColdPolicy,
    input: RecoveryFilterEndpointsRequest,
) -> Result<FilterEndpointsFacts, String> {
    Ok(FilterEndpointsFacts {
        network_kind: input.network_kind,
        endpoints: input.endpoints,
    })
}

fn chip_decide_filter_endpoints(
    cold: &RecoveryColdPolicy,
    facts: FilterEndpointsFacts,
) -> Result<RecoveryFilterEndpointsOutcome, String> {
    Ok(RecoveryFilterEndpointsOutcome {
        endpoints: filter_endpoints_value(cold, &facts.network_kind, facts.endpoints),
    })
}

zterm_chips_typed!(
    pub recovery_filter_endpoints_chips,
    CompositeChip<RecoveryColdPolicy, RecoveryFilterEndpointsRequest, RecoveryFilterEndpointsOutcome>,
    StaticChain::bind_chips(
        "recovery.filter_endpoints",
        "recovery_filter_endpoints_request",
        "recovery_filter_endpoints_outcome",
        [
            Chip::new(
                "classify_filter_endpoints",
                "recovery_filter_endpoints_request",
                "filter_endpoints_facts",
                Effect::Pure,
                chip_classify_filter_endpoints,
            ),
            Chip::new(
                "decide_filter_endpoints",
                "filter_endpoints_facts",
                "recovery_filter_endpoints_outcome",
                Effect::Pure,
                chip_decide_filter_endpoints,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Chip 3: resolve_outcome
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ResolveOutcomeFacts(RecoveryResolveOutcomeRequest);

fn chip_classify_resolve_outcome(
    _cold: &RecoveryColdPolicy,
    input: RecoveryResolveOutcomeRequest,
) -> Result<ResolveOutcomeFacts, String> {
    Ok(ResolveOutcomeFacts(input))
}

fn chip_decide_resolve_outcome(
    cold: &RecoveryColdPolicy,
    facts: ResolveOutcomeFacts,
) -> Result<RecoveryOutcome, String> {
    Ok(resolve_outcome_value(cold, facts.0))
}

zterm_chips_typed!(
    pub recovery_resolve_outcome_chips,
    CompositeChip<RecoveryColdPolicy, RecoveryResolveOutcomeRequest, RecoveryOutcome>,
    StaticChain::bind_chips(
        "recovery.resolve_outcome",
        "recovery_resolve_outcome_request",
        "recovery_resolve_outcome",
        [
            Chip::new(
                "classify_resolve_outcome",
                "recovery_resolve_outcome_request",
                "resolve_outcome_facts",
                Effect::Pure,
                chip_classify_resolve_outcome,
            ),
            Chip::new(
                "decide_resolve_outcome",
                "resolve_outcome_facts",
                "recovery_resolve_outcome",
                Effect::Pure,
                chip_decide_resolve_outcome,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Public convenience wrappers
// ---------------------------------------------------------------------------

pub fn prepare_recovery_preflight(
    request: RecoveryPreparePreflightRequest,
) -> Result<RecoveryPreparePreflightOutcome, String> {
    recovery_prepare_preflight_chips().run(&DEFAULT_RECOVERY_COLD_POLICY, request)
}

pub fn filter_recovery_endpoints(
    request: RecoveryFilterEndpointsRequest,
) -> Result<RecoveryFilterEndpointsOutcome, String> {
    recovery_filter_endpoints_chips().run(&DEFAULT_RECOVERY_COLD_POLICY, request)
}

pub fn resolve_recovery_outcome(
    request: RecoveryResolveOutcomeRequest,
) -> Result<RecoveryOutcome, String> {
    recovery_resolve_outcome_chips().run(&DEFAULT_RECOVERY_COLD_POLICY, request)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn endpoint(path: &str, url: &str) -> RecoveryEndpointCandidate {
        RecoveryEndpointCandidate {
            path: path.to_string(),
            url: url.to_string(),
        }
    }

    #[test]
    fn prepares_timeout_floor_and_clean_base_url() {
        let out = prepare_recovery_preflight(RecoveryPreparePreflightRequest {
            direct_base_url: Some(" http://192.168.1.10:8765/// ".into()),
            direct_fast_ping_timeout_ms: Some(50.0),
            network_kind: None,
        })
        .unwrap();
        assert_eq!(out.direct_base_url, "http://192.168.1.10:8765");
        assert_eq!(out.timeout_ms, 150.0);
        assert_eq!(out.network_kind, "unknown");
    }

    #[test]
    fn filters_private_and_lan_endpoints_on_cellular() {
        let out = filter_recovery_endpoints(RecoveryFilterEndpointsRequest {
            network_kind: "cellular".into(),
            endpoints: vec![
                endpoint("lan", "http://192.168.1.10:8765"),
                endpoint("tailscale", "http://100.77.11.8:8765"),
                endpoint("relay", "wss://relay.example.com/ws/client"),
                endpoint("ipv4", "  "),
            ],
        })
        .unwrap();
        assert_eq!(
            out.endpoints.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            vec!["tailscale", "relay"]
        );
    }

    #[test]
    fn resolves_direct_relay_and_failed_winners() {
        let direct = resolve_recovery_outcome(RecoveryResolveOutcomeRequest {
            direct_base_url: "http://192.168.1.10:8765".into(),
            direct_result: RecoveryDirectPingInput {
                ok: true,
                rtt_ms: Some(14.0),
                error: None,
            },
            relay_result: None,
            network_kind: "unknown".into(),
            relay_base_url: None,
        })
        .unwrap();
        assert_eq!(direct.winner, "direct-fast-ping");
        assert_eq!(direct.direct_base_url.as_deref(), Some("http://192.168.1.10:8765"));
        assert_eq!(direct.rtt_ms, Some(Some(14.0)));

        let relay = resolve_recovery_outcome(RecoveryResolveOutcomeRequest {
            direct_base_url: "http://192.168.1.10:8765".into(),
            direct_result: RecoveryDirectPingInput {
                ok: false,
                rtt_ms: Some(800.0),
                error: Some("timeout".into()),
            },
            relay_result: Some(RecoveryRelayNegotiationInput {
                reachable: true,
                target_online: true,
                fresh_endpoints: vec![
                    endpoint("lan", "http://192.168.1.10:8765"),
                    endpoint("tailscale", "http://100.77.11.8:8765"),
                    endpoint("relay", "wss://relay.example.com/ws/client"),
                ],
                relay_url: Some("https://relay.example.com".into()),
                error: None,
            }),
            network_kind: "cellular".into(),
            relay_base_url: None,
        })
        .unwrap();
        assert_eq!(relay.winner, "relay-negotiated");
        assert_eq!(
            relay.fresh_endpoints.unwrap().iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            vec!["tailscale", "relay"]
        );
        assert_eq!(relay.direct_ping_error, Some(Some("timeout".into())));

        let offline = resolve_recovery_outcome(RecoveryResolveOutcomeRequest {
            direct_base_url: "http://192.168.1.10:8765".into(),
            direct_result: RecoveryDirectPingInput {
                ok: false,
                rtt_ms: Some(50.0),
                error: Some("ECONNREFUSED".into()),
            },
            relay_result: Some(RecoveryRelayNegotiationInput {
                reachable: true,
                target_online: false,
                fresh_endpoints: vec![],
                relay_url: None,
                error: None,
            }),
            network_kind: "unknown".into(),
            relay_base_url: None,
        })
        .unwrap();
        assert_eq!(offline.winner, "failed");
        assert_eq!(offline.reason.as_deref(), Some("target-offline"));
    }
}
