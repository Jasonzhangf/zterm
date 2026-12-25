// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure traversal route-health cache policy (`route_health.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/route-health-cache.ts`.
//! Storage persistence, clock injection and Map iteration stay in the TS shell.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RouteHealthColdPolicy {
    pub failure_ttl_ms: f64,
    pub smoothed_previous_weight: f64,
    pub smoothed_current_weight: f64,
}

pub const DEFAULT_ROUTE_HEALTH_COLD_POLICY: RouteHealthColdPolicy = RouteHealthColdPolicy {
    failure_ttl_ms: 1_000.0,
    smoothed_previous_weight: 0.7,
    smoothed_current_weight: 0.3,
};

// ---------------------------------------------------------------------------
// Requests and outcomes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthScopeInput {
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub daemon_host_id: Option<String>,
    #[serde(default)]
    pub network_generation: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthCandidateInput {
    #[serde(default)]
    pub id: Option<String>,
    pub path: String,
    pub endpoint: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthBuildKeyRequest {
    #[serde(default)]
    pub scope: RouteHealthScopeInput,
    pub candidate: RouteHealthCandidateInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthKeyOutcome {
    pub key: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthExpiredRequest {
    pub status: String,
    pub updated_at: f64,
    pub now_ms: f64,
    pub ttl_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthExpiredOutcome {
    pub expired: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthMatchesScopeRequest {
    pub key: String,
    #[serde(default)]
    pub scope: RouteHealthScopeInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthMatchesScopeOutcome {
    pub matches: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthSmoothRttRequest {
    #[serde(default)]
    pub existing_status: Option<String>,
    #[serde(default)]
    pub existing_rtt_ms: Option<f64>,
    #[serde(default)]
    pub existing_expired: bool,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthSmoothRttOutcome {
    pub smoothed_rtt: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthFailureStatusRequest {
    #[serde(default)]
    pub auth_failure: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthFailureStatusOutcome {
    pub status: String,
}

// ---------------------------------------------------------------------------
// Pure helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn sanitize_key_part(value: Option<&str>) -> String {
    let trimmed = value.unwrap_or("").trim();
    mux::mux2_lazy((!trimmed.is_empty()), (), |_| trimmed.to_string(), |_| "-".to_string())
}

fn build_key_value(scope: &RouteHealthScopeInput, candidate: &RouteHealthCandidateInput) -> String {
    let account = sanitize_key_part(scope.account_id.as_deref());
    let daemon = sanitize_key_part(scope.daemon_host_id.as_deref());
    let raw_id = candidate.id.as_deref().unwrap_or("");
    let effective_id = mux::mux2_lazy((!raw_id.is_empty()), (), |_| raw_id.to_string(), |_| format!("{}:{}", candidate.path, candidate.endpoint));
    let candidate_part = sanitize_key_part(Some(&effective_id));
    let generation_part = scope
        .network_generation
        .as_ref()
        .map(|value| {
            let number = value.as_f64().unwrap_or(0.0);
            let floored = number.floor().max(0.0) as i64;
            format!("g{floored}")
        });
    let parts = [Some(account), Some(daemon), Some(candidate_part), generation_part];
    parts
        .into_iter()
        .flatten()
        .collect::<Vec<String>>()
        .join("::")
}

fn expired_value(cold: &RouteHealthColdPolicy, request: &RouteHealthExpiredRequest) -> bool {
    let is_failure = cmp::eq(request.status.as_str(), "failure");
    let effective_ttl = mux::mux2_lazy(is_failure, (), |_| request.ttl_ms.min(cold.failure_ttl_ms), |_| request.ttl_ms);
    (request.now_ms - request.updated_at) > effective_ttl
}

fn matches_scope_value(key: &str, scope: &RouteHealthScopeInput) -> bool {
    let expected_account = sanitize_key_part(scope.account_id.as_deref());
    let expected_daemon = sanitize_key_part(scope.daemon_host_id.as_deref());
    let parts: Vec<&str> = key.split("::").collect();
    logic::and(
        parts.first().copied() == Some(expected_account.as_str()),
        parts.get(1).copied() == Some(expected_daemon.as_str()),
    )
}

fn finite_option(value: Option<f64>) -> Option<f64> {
    value.filter(|number| number.is_finite())
}

fn smooth_rtt_value(
    cold: &RouteHealthColdPolicy,
    request: &RouteHealthSmoothRttRequest,
) -> Option<f64> {
    let existing_ok = logic::and(
        cmp::eq(request.existing_status.as_deref().unwrap_or(""), "success"),
        logic::not(request.existing_expired),
    );
    let previous = mux::mux2_lazy(existing_ok, (), |_| Some( finite_option(request.existing_rtt_ms)), |_| None)
        .flatten();
    let current = finite_option(request.rtt_ms);
    current
        .map(|rtt| {
            let blended = previous.map_or(rtt, |prev| {
                prev * cold.smoothed_previous_weight + rtt * cold.smoothed_current_weight
            });
            blended.max(0.0).floor()
        })
        .or(previous)
}

// ---------------------------------------------------------------------------
// Chip 1: build_key
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct BuildKeyFacts {
    scope: RouteHealthScopeInput,
    candidate: RouteHealthCandidateInput,
}

fn chip_classify_build_key(
    _cold: &RouteHealthColdPolicy,
    input: RouteHealthBuildKeyRequest,
) -> Result<BuildKeyFacts, String> {
    Ok(BuildKeyFacts {
        scope: input.scope,
        candidate: input.candidate,
    })
}

fn chip_decide_build_key(
    _cold: &RouteHealthColdPolicy,
    facts: BuildKeyFacts,
) -> Result<RouteHealthKeyOutcome, String> {
    Ok(RouteHealthKeyOutcome {
        key: build_key_value(&facts.scope, &facts.candidate),
    })
}

zterm_chips_typed!(
    pub route_health_build_key_chips,
    CompositeChip<RouteHealthColdPolicy, RouteHealthBuildKeyRequest, RouteHealthKeyOutcome>,
    StaticChain::bind_chips(
        "route_health.build_key",
        "route_health_build_key_request",
        "route_health_key_outcome",
        [
            Chip::new(
                "classify_build_key",
                "route_health_build_key_request",
                "build_key_facts",
                Effect::Pure,
                chip_classify_build_key,
            ),
            Chip::new(
                "decide_build_key",
                "build_key_facts",
                "route_health_key_outcome",
                Effect::Pure,
                chip_decide_build_key,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Chip 2: is_expired
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ExpiredFacts(RouteHealthExpiredRequest);

fn chip_classify_expired(
    _cold: &RouteHealthColdPolicy,
    input: RouteHealthExpiredRequest,
) -> Result<ExpiredFacts, String> {
    Ok(ExpiredFacts(input))
}

fn chip_decide_expired(
    cold: &RouteHealthColdPolicy,
    facts: ExpiredFacts,
) -> Result<RouteHealthExpiredOutcome, String> {
    Ok(RouteHealthExpiredOutcome {
        expired: expired_value(cold, &facts.0),
    })
}

zterm_chips_typed!(
    pub route_health_is_expired_chips,
    CompositeChip<RouteHealthColdPolicy, RouteHealthExpiredRequest, RouteHealthExpiredOutcome>,
    StaticChain::bind_chips(
        "route_health.is_expired",
        "route_health_expired_request",
        "route_health_expired_outcome",
        [
            Chip::new(
                "classify_expired",
                "route_health_expired_request",
                "expired_facts",
                Effect::Pure,
                chip_classify_expired,
            ),
            Chip::new(
                "decide_expired",
                "expired_facts",
                "route_health_expired_outcome",
                Effect::Pure,
                chip_decide_expired,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Chip 3: matches_scope
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct MatchesScopeFacts {
    key: String,
    scope: RouteHealthScopeInput,
}

fn chip_classify_matches_scope(
    _cold: &RouteHealthColdPolicy,
    input: RouteHealthMatchesScopeRequest,
) -> Result<MatchesScopeFacts, String> {
    Ok(MatchesScopeFacts {
        key: input.key,
        scope: input.scope,
    })
}

fn chip_decide_matches_scope(
    _cold: &RouteHealthColdPolicy,
    facts: MatchesScopeFacts,
) -> Result<RouteHealthMatchesScopeOutcome, String> {
    Ok(RouteHealthMatchesScopeOutcome {
        matches: matches_scope_value(&facts.key, &facts.scope),
    })
}

zterm_chips_typed!(
    pub route_health_matches_scope_chips,
    CompositeChip<RouteHealthColdPolicy, RouteHealthMatchesScopeRequest, RouteHealthMatchesScopeOutcome>,
    StaticChain::bind_chips(
        "route_health.matches_scope",
        "route_health_matches_scope_request",
        "route_health_matches_scope_outcome",
        [
            Chip::new(
                "classify_matches_scope",
                "route_health_matches_scope_request",
                "matches_scope_facts",
                Effect::Pure,
                chip_classify_matches_scope,
            ),
            Chip::new(
                "decide_matches_scope",
                "matches_scope_facts",
                "route_health_matches_scope_outcome",
                Effect::Pure,
                chip_decide_matches_scope,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Chip 4: smooth_rtt
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct SmoothRttFacts(RouteHealthSmoothRttRequest);

fn chip_classify_smooth_rtt(
    _cold: &RouteHealthColdPolicy,
    input: RouteHealthSmoothRttRequest,
) -> Result<SmoothRttFacts, String> {
    Ok(SmoothRttFacts(input))
}

fn chip_decide_smooth_rtt(
    cold: &RouteHealthColdPolicy,
    facts: SmoothRttFacts,
) -> Result<RouteHealthSmoothRttOutcome, String> {
    Ok(RouteHealthSmoothRttOutcome {
        smoothed_rtt: smooth_rtt_value(cold, &facts.0),
    })
}

zterm_chips_typed!(
    pub route_health_smooth_rtt_chips,
    CompositeChip<RouteHealthColdPolicy, RouteHealthSmoothRttRequest, RouteHealthSmoothRttOutcome>,
    StaticChain::bind_chips(
        "route_health.smooth_rtt",
        "route_health_smooth_rtt_request",
        "route_health_smooth_rtt_outcome",
        [
            Chip::new(
                "classify_smooth_rtt",
                "route_health_smooth_rtt_request",
                "smooth_rtt_facts",
                Effect::Pure,
                chip_classify_smooth_rtt,
            ),
            Chip::new(
                "decide_smooth_rtt",
                "smooth_rtt_facts",
                "route_health_smooth_rtt_outcome",
                Effect::Pure,
                chip_decide_smooth_rtt,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Chip 5: failure_status
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct FailureStatusFacts {
    auth_failure: bool,
}

fn chip_classify_failure_status(
    _cold: &RouteHealthColdPolicy,
    input: RouteHealthFailureStatusRequest,
) -> Result<FailureStatusFacts, String> {
    Ok(FailureStatusFacts {
        auth_failure: input.auth_failure,
    })
}

fn chip_decide_failure_status(
    _cold: &RouteHealthColdPolicy,
    facts: FailureStatusFacts,
) -> Result<RouteHealthFailureStatusOutcome, String> {
    let status = mux::mux2_lazy(facts
        .auth_failure, (), |_| "auth-failure".to_string(), |_| "failure".to_string());
    Ok(RouteHealthFailureStatusOutcome { status })
}

zterm_chips_typed!(
    pub route_health_failure_status_chips,
    CompositeChip<RouteHealthColdPolicy, RouteHealthFailureStatusRequest, RouteHealthFailureStatusOutcome>,
    StaticChain::bind_chips(
        "route_health.failure_status",
        "route_health_failure_status_request",
        "route_health_failure_status_outcome",
        [
            Chip::new(
                "classify_failure_status",
                "route_health_failure_status_request",
                "failure_status_facts",
                Effect::Pure,
                chip_classify_failure_status,
            ),
            Chip::new(
                "decide_failure_status",
                "failure_status_facts",
                "route_health_failure_status_outcome",
                Effect::Pure,
                chip_decide_failure_status,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// Public convenience wrappers
// ---------------------------------------------------------------------------

pub fn build_route_health_key(
    request: RouteHealthBuildKeyRequest,
) -> Result<RouteHealthKeyOutcome, String> {
    route_health_build_key_chips().run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, request)
}

pub fn is_route_health_expired(
    request: RouteHealthExpiredRequest,
) -> Result<RouteHealthExpiredOutcome, String> {
    route_health_is_expired_chips().run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, request)
}

pub fn route_health_matches_scope(
    request: RouteHealthMatchesScopeRequest,
) -> Result<RouteHealthMatchesScopeOutcome, String> {
    route_health_matches_scope_chips().run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, request)
}

pub fn smooth_route_health_rtt(
    request: RouteHealthSmoothRttRequest,
) -> Result<RouteHealthSmoothRttOutcome, String> {
    route_health_smooth_rtt_chips().run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, request)
}

pub fn failure_route_health_status(
    request: RouteHealthFailureStatusRequest,
) -> Result<RouteHealthFailureStatusOutcome, String> {
    route_health_failure_status_chips().run(&DEFAULT_ROUTE_HEALTH_COLD_POLICY, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn candidate() -> RouteHealthCandidateInput {
        RouteHealthCandidateInput {
            id: Some("lan-1".into()),
            path: "lan".into(),
            endpoint: "192.168.1.10:8765".into(),
        }
    }

    #[test]
    fn builds_legacy_and_generation_isolated_keys() {
        let legacy = build_route_health_key(RouteHealthBuildKeyRequest {
            scope: RouteHealthScopeInput {
                account_id: Some(" acct ".into()),
                daemon_host_id: None,
                network_generation: None,
            },
            candidate: candidate(),
        })
        .unwrap();
        assert_eq!(legacy.key, "acct::-::lan-1");

        let gen = build_route_health_key(RouteHealthBuildKeyRequest {
            scope: RouteHealthScopeInput {
                account_id: Some("acct".into()),
                daemon_host_id: Some("host".into()),
                network_generation: Some(json!(3.9)),
            },
            candidate: RouteHealthCandidateInput {
                id: None,
                path: "lan".into(),
                endpoint: "10.0.0.2:8765".into(),
            },
        })
        .unwrap();
        assert_eq!(gen.key, "acct::host::lan:10.0.0.2:8765::g3");
    }

    #[test]
    fn applies_failure_ttl_and_scope_matching() {
        let expired = is_route_health_expired(RouteHealthExpiredRequest {
            status: "failure".into(),
            updated_at: 1000.0,
            now_ms: 2001.0,
            ttl_ms: 300_000.0,
        })
        .unwrap();
        assert!(expired.expired);
        let still_valid = is_route_health_expired(RouteHealthExpiredRequest {
            status: "success".into(),
            updated_at: 1000.0,
            now_ms: 2001.0,
            ttl_ms: 300_000.0,
        })
        .unwrap();
        assert!(!still_valid.expired);
        assert!(route_health_matches_scope(RouteHealthMatchesScopeRequest {
            key: "acct::host::id::g1".into(),
            scope: RouteHealthScopeInput {
                account_id: Some(" acct ".into()),
                daemon_host_id: Some("host".into()),
                network_generation: Some(json!(1)),
            },
        })
        .unwrap()
        .matches);
    }

    #[test]
    fn smooths_rtt_and_selects_failure_status() {
        assert_eq!(
            smooth_route_health_rtt(RouteHealthSmoothRttRequest {
                existing_status: Some("success".into()),
                existing_rtt_ms: Some(100.0),
                existing_expired: false,
                rtt_ms: Some(200.0),
            })
            .unwrap()
            .smoothed_rtt,
            Some(130.0)
        );
        assert_eq!(
            smooth_route_health_rtt(RouteHealthSmoothRttRequest {
                existing_status: Some("failure".into()),
                existing_rtt_ms: Some(50.0),
                existing_expired: false,
                rtt_ms: Some(42.6),
            })
            .unwrap()
            .smoothed_rtt,
            Some(42.0)
        );
        assert_eq!(
            smooth_route_health_rtt(RouteHealthSmoothRttRequest {
                existing_status: None,
                existing_rtt_ms: None,
                existing_expired: true,
                rtt_ms: None,
            })
            .unwrap()
            .smoothed_rtt,
            None
        );
        assert_eq!(
            failure_route_health_status(RouteHealthFailureStatusRequest { auth_failure: true })
                .unwrap()
                .status,
            "auth-failure"
        );
        assert_eq!(
            failure_route_health_status(RouteHealthFailureStatusRequest { auth_failure: false })
                .unwrap()
                .status,
            "failure"
        );
    }
}
