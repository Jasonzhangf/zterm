// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure traversal route selection policy (`route_selector.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/route-selector.ts`.
//! Route-health cache lookups, timers, candidate object identity and
//! transport orchestration stay in the TS shell.

use zterm_chip_wrapper::zterm_chips_typed;
use crate::network_diagnostics::{default_measured_route_policy, score_measured_route, MeasuredRouteCandidateInput};
use crate::traversal_config::DEFAULT_TRAVERSAL_PATH_PRIORITY;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy)]
pub struct RouteSelectorColdPolicy {
    pub default_path_priority: &'static [&'static str],
}

pub const DEFAULT_ROUTE_SELECTOR_COLD_POLICY: RouteSelectorColdPolicy = RouteSelectorColdPolicy {
    default_path_priority: DEFAULT_TRAVERSAL_PATH_PRIORITY,
};

// ---------------------------------------------------------------------------
// Requests and outcomes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelectorHealthInput {
    pub status: String,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelectorMeasuredInput {
    #[serde(default)]
    pub measured_goodput_kbps: f64,
    #[serde(default)]
    pub loss_pct: f64,
    #[serde(default)]
    pub rtt_ms: f64,
    #[serde(default)]
    pub probe_age_ms: f64,
    #[serde(default = "default_true_flag")]
    pub reachable: bool,
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelectorCandidateInput {
    #[serde(default)]
    pub id: Option<String>,
    pub path: String,
    pub endpoint: String,
    #[serde(default)]
    pub health: Option<RouteSelectorHealthInput>,
    #[serde(default)]
    pub measured: Option<RouteSelectorMeasuredInput>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelectorRequest {
    #[serde(default)]
    pub candidates: Vec<RouteSelectorCandidateInput>,
    #[serde(default)]
    pub path_priority: Option<Vec<String>>,
    #[serde(default)]
    pub network_kind: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelectorDiagnosticOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub candidate_id: Option<String>,
    pub path: String,
    pub endpoint: String,
    pub selectable: bool,
    pub score: f64,
    pub tier_cost: f64,
    pub health_cost: f64,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSelectorOutcome {
    pub selected_index: Option<usize>,
    pub diagnostics: Vec<RouteSelectorDiagnosticOutcome>,
}

// ---------------------------------------------------------------------------
// Pure helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn known_path(cold: &RouteSelectorColdPolicy, path: &str) -> bool {
    cold.default_path_priority.contains(&path)
}

fn normalize_priority(
    cold: &RouteSelectorColdPolicy,
    input: Option<&Vec<String>>,
) -> Vec<String> {
    let mut next: Vec<String> = Vec::new();
    input
        .map(|paths| paths.as_slice())
        .unwrap_or(&[])
        .iter()
        .filter(|path| known_path(cold, path.as_str()))
        .for_each(|path| {
            mux::mux2_lazy((!next.contains(path)), (), |_| Some( next.push(path.clone())), |_| None);
        });
    cold.default_path_priority.iter().for_each(|path| {
        let path = path.to_string();
        mux::mux2_lazy((!next.contains(&path)), (), |_| Some( next.push(path)), |_| None);
    });
    next
}

fn priority_index(priority: &[String], path: &str) -> Option<usize> {
    priority.iter().position(|item| item == path)
}

fn route_tier_index(priority: &[String], path: &str) -> usize {
    let is_ipv4 = cmp::eq(path, "ipv4");
    let is_ipv6 = cmp::eq(path, "ipv6");
    let alternate = mux::mux2_lazy(is_ipv4, (), |_| Some( "ipv6"), |_| None)
        .or(mux::mux2_lazy(is_ipv6, (), |_| Some( "ipv4"), |_| None));
    let indices = [
        priority_index(priority, path),
        alternate.and_then(|other| priority_index(priority, other)),
    ];
    indices
        .into_iter()
        .flatten()
        .min()
        .unwrap_or(priority.len())
}

fn unknown_health() -> (f64, Vec<String>) {
    (20.0, vec!["health:unknown".to_string()])
}

fn evaluate_health(health: Option<&RouteSelectorHealthInput>) -> (f64, Vec<String>) {
    let status = health.map(|record| record.status.as_str()).unwrap_or("");
    let success = cmp::eq(status, "success");
    let auth_failure = cmp::eq(status, "auth-failure");
    let failure = cmp::eq(status, "failure");
    let known = logic::or(success, logic::or(auth_failure, failure));
    let valid_health = health.filter(|_| known);
    let rtt = valid_health
        .and_then(|record| record.rtt_ms)
        .filter(|value| value.is_finite());
    valid_health.map_or_else(unknown_health, |record| {
        let success_reason = mux::mux2_lazy(success, (), |_| Some( {
                let mut reasons = vec!["health:recent-success".to_string()];
                reasons.extend(rtt.map(|value| vec![format!("rtt:{value}")]).unwrap_or_default());
                reasons
            }), |_| None)
            .unwrap_or_default();
        let rtt_bonus = rtt
            .map(|value| (value / 10.0).floor().max(0.0).min(100.0))
            .unwrap_or(0.0);
        let error_text = record
            .error
            .as_deref()
            .filter(|text| !text.is_empty())
            .unwrap_or("failed");
        let auth_text = record
            .error
            .as_deref()
            .filter(|text| !text.is_empty())
            .unwrap_or("auth failed");
        mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux2_lazy(success, (), |_| Some( (-1000.0 + rtt_bonus, success_reason)), |_| None), |value| Some(value), || {
                mux::mux2_lazy(auth_failure, (), |_| Some( {
                    (
                        900.0,
                        vec![format!("health:auth-failure:{auth_text}")],
                    )
                }), |_| None)
            }), |value| Some(value), || {
                mux::mux2_lazy(failure, (), |_| Some( (500.0, vec![format!("health:failure:{error_text}")])), |_| None)
            })
            .unwrap_or(unknown_health())
    })
}

fn build_diagnostic(
    _cold: &RouteSelectorColdPolicy,
    priority: &[String],
    candidate: &RouteSelectorCandidateInput,
) -> RouteSelectorDiagnosticOutcome {
    let tier_index = priority_index(priority, candidate.path.as_str());
    let base_path_cost = (route_tier_index(priority, candidate.path.as_str()) as f64) * 100.0;
    let (health_cost, health_reasons) = evaluate_health(candidate.health.as_ref());
    let score = base_path_cost + health_cost;
    let selectable = candidate
        .health
        .as_ref()
        .map_or(true, |record| cmp::eq(record.status.as_str(), "success"));
    let priority_text = tier_index.map(|value| value as i64).unwrap_or(-1);
    let mut reasons = vec![
        format!("path-cost:{base_path_cost}"),
        format!("priority:{priority_text}"),
        format!("health-cost:{health_cost}"),
    ];
    reasons.extend(health_reasons);
    RouteSelectorDiagnosticOutcome {
        candidate_id: candidate.id.clone(),
        path: candidate.path.clone(),
        endpoint: candidate.endpoint.clone(),
        selectable,
        score,
        tier_cost: base_path_cost,
        health_cost,
        reasons,
    }
}

fn select_measured_index(request: &RouteSelectorRequest) -> Option<usize> {
    let multi_candidate = request.candidates.len() > 1;
    let policy = default_measured_route_policy();
    let mut scored: Vec<(usize, crate::network_diagnostics::MeasuredRouteScoredCandidate)> = request
        .candidates
        .iter()
        .enumerate()
        .filter_map(|(index, candidate)| {
            candidate.measured.as_ref().map(|measured| {
                let id = candidate.id.clone().unwrap_or(candidate.endpoint.clone());
                let input = MeasuredRouteCandidateInput {
                    id,
                    path_kind: candidate.path.clone(),
                    measured_goodput_kbps: measured.measured_goodput_kbps,
                    loss_pct: measured.loss_pct,
                    rtt_ms: measured.rtt_ms,
                    probe_age_ms: measured.probe_age_ms,
                    reachable: measured.reachable,
                };
                (index, score_measured_route(&policy, &input))
            })
        })
        .collect();
    scored.sort_by(|left, right| {
        right
            .1
            .score
            .total_cmp(&left.1.score)
            .then_with(|| left.1.rtt_ms.total_cmp(&right.1.rtt_ms))
            .then_with(|| left.1.id.cmp(&right.1.id))
    });
    let best = scored.first().filter(|(_, candidate)| multi_candidate && candidate.reachable);
    best.map(|(index, _)| *index)
}

fn select_normal_index(
    priority: &[String],
    diagnostics: &[RouteSelectorDiagnosticOutcome],
    request: &RouteSelectorRequest,
) -> Option<usize> {
    let selectable: Vec<usize> = diagnostics
        .iter()
        .enumerate()
        .filter(|(_, diagnostic)| diagnostic.selectable)
        .map(|(index, _)| index)
        .collect();
    let base_pool = mux::mux2_lazy(selectable
        .is_empty(), (), |_| (0..diagnostics.len()).collect::<Vec<usize>>(), |_| selectable);
    let cellular = cmp::eq(request.network_kind.as_deref().unwrap_or(""), "cellular");
    let non_lan: Vec<usize> = mux::mux2_lazy(cellular, (), |_| Some( {
            base_pool
                .iter()
                .copied()
                .filter(|index| !cmp::eq(diagnostics[*index].path.as_str(), "lan"))
                .collect::<Vec<usize>>()
        }), |_| None)
        .unwrap_or_default();
    let selection_pool = mux::mux2_lazy(non_lan
        .is_empty(), (), |_| base_pool, |_| non_lan);
    selection_pool.into_iter().min_by(|left_index, right_index| {
        let left = &diagnostics[*left_index];
        let right = &diagnostics[*right_index];
        left.tier_cost
            .total_cmp(&right.tier_cost)
            .then_with(|| left.health_cost.total_cmp(&right.health_cost))
            .then_with(|| {
                let left_priority = priority_index(priority, left.path.as_str()).map(|v| v as i64).unwrap_or(-1);
                let right_priority = priority_index(priority, right.path.as_str()).map(|v| v as i64).unwrap_or(-1);
                left_priority.cmp(&right_priority)
            })
            .then_with(|| left.endpoint.cmp(&right.endpoint))
    })
}

fn select_outcome(cold: &RouteSelectorColdPolicy, request: &RouteSelectorRequest) -> RouteSelectorOutcome {
    let priority = normalize_priority(cold, request.path_priority.as_ref());
    let diagnostics: Vec<RouteSelectorDiagnosticOutcome> = request
        .candidates
        .iter()
        .map(|candidate| build_diagnostic(cold, &priority, candidate))
        .collect();
    let measured_index = select_measured_index(request);
    let normal_index = select_normal_index(&priority, &diagnostics, request);
    let selected_index = mux::mux2(measured_index.is_some(), measured_index, normal_index);
    RouteSelectorOutcome {
        selected_index,
        diagnostics,
    }
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct RouteSelectorFacts(RouteSelectorRequest);

fn chip_classify_route_candidates(
    _: &RouteSelectorColdPolicy,
    input: RouteSelectorRequest,
) -> Result<RouteSelectorFacts, String> {
    Ok(RouteSelectorFacts(input))
}

fn chip_decide_route_selection(
    cold: &RouteSelectorColdPolicy,
    facts: RouteSelectorFacts,
) -> Result<RouteSelectorOutcome, String> {
    Ok(select_outcome(cold, &facts.0))
}

zterm_chips_typed!(
    pub route_selector_select_route_chips,
    CompositeChip<RouteSelectorColdPolicy, RouteSelectorRequest, RouteSelectorOutcome>,
    StaticChain::bind_chips(
        "route_selector.select_route",
        "route_selector_request",
        "route_selector_outcome",
        [
            Chip::new(
                "classify_route_candidates",
                "route_selector_request",
                "route_selector_facts",
                Effect::Pure,
                chip_classify_route_candidates,
            ),
            Chip::new(
                "decide_route_selection",
                "route_selector_facts",
                "route_selector_outcome",
                Effect::Pure,
                chip_decide_route_selection,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(id: &str, path: &str, endpoint: &str, health: Option<RouteSelectorHealthInput>) -> RouteSelectorCandidateInput {
        RouteSelectorCandidateInput {
            id: Some(id.to_string()),
            path: path.to_string(),
            endpoint: endpoint.to_string(),
            health,
            measured: None,
        }
    }

    fn health(status: &str, rtt_ms: Option<f64>, error: Option<&str>) -> RouteSelectorHealthInput {
        RouteSelectorHealthInput {
            status: status.to_string(),
            rtt_ms,
            error: error.map(|text| text.to_string()),
        }
    }

    fn run(request: RouteSelectorRequest) -> RouteSelectorOutcome {
        route_selector_select_route_chips()
            .run(&DEFAULT_ROUTE_SELECTOR_COLD_POLICY, request)
            .expect("route selector chain")
    }

    fn measured_candidate(
        id: &str,
        path: &str,
        endpoint: &str,
        goodput_kbps: f64,
        rtt_ms: f64,
        reachable: bool,
    ) -> RouteSelectorCandidateInput {
        RouteSelectorCandidateInput {
            id: Some(id.to_string()),
            path: path.to_string(),
            endpoint: endpoint.to_string(),
            health: None,
            measured: Some(RouteSelectorMeasuredInput {
                measured_goodput_kbps: goodput_kbps,
                loss_pct: 0.0,
                rtt_ms,
                probe_age_ms: 1000.0,
                reachable,
            }),
        }
    }

    #[test]
    fn defaults_to_lan_then_rtc_direct_then_tailscale_then_relay() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate("relay", "rtc-relay", "relay", None),
                candidate("tailscale", "tailscale", "mac.tailnet.ts.net:3333", None),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
        assert_eq!(outcome.diagnostics[0].path, "rtc-relay");
        assert!(outcome.diagnostics.iter().all(|item| item.selectable));
    }

    #[test]
    fn applies_health_cost_and_expires_failures() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate(
                    "lan",
                    "lan",
                    "192.168.1.20:3333",
                    Some(health("failure", None, Some("LAN endpoint unreachable"))),
                ),
                candidate("tailscale", "tailscale", "mac.tailnet.ts.net:3333", None),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
        let lan = outcome.diagnostics.iter().find(|item| item.candidate_id.as_deref() == Some("lan")).unwrap();
        assert!(!lan.selectable);
        assert_eq!(lan.health_cost, 500.0);
        assert_eq!(lan.score, 500.0);
        assert!(lan.reasons.contains(&"health:failure:LAN endpoint unreachable".to_string()));
    }

    #[test]
    fn scores_success_with_floor_rtt_bonus() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate(
                    "slow",
                    "tailscale",
                    "slow.tailnet.ts.net:3333",
                    Some(health("success", Some(250.0), None)),
                ),
                candidate(
                    "fast",
                    "tailscale",
                    "fast.tailnet.ts.net:3333",
                    Some(health("success", Some(150.0), None)),
                ),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
        assert_eq!(outcome.diagnostics[0].health_cost, -975.0);
        assert_eq!(outcome.diagnostics[1].health_cost, -985.0);
    }

    #[test]
    fn cellular_skips_lan_when_other_routes_exist_and_auth_failures_are_unselectable() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate("lan", "lan", "192.168.1.20:3333", None),
                candidate(
                    "auth",
                    "rtc-direct",
                    "rtc-direct:daemon-a",
                    Some(health("auth-failure", None, None)),
                ),
                candidate("relay", "rtc-relay", "relay", None),
            ],
            path_priority: None,
            network_kind: Some("cellular".to_string()),
        });
        assert_eq!(outcome.selected_index, Some(2));
        let auth = outcome.diagnostics.iter().find(|item| item.candidate_id.as_deref() == Some("auth")).unwrap();
        assert!(!auth.selectable);
        assert_eq!(auth.health_cost, 900.0);
        assert!(auth.reasons.contains(&"health:auth-failure:auth failed".to_string()));
    }

    #[test]
    fn empty_candidates_return_no_selection() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, None);
        assert!(outcome.diagnostics.is_empty());
    }
    #[test]
    fn measured_route_selection_runs_inside_the_policy_decision() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                measured_candidate("lan", "lan", "192.168.1.20:3333", 100.0, 200.0, true),
                measured_candidate(
                    "tailscale",
                    "tailscale",
                    "mac.tailnet.ts.net:3333",
                    20_000.0,
                    20.0,
                    true,
                ),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
    }

    #[test]
    fn measured_unreachable_route_does_not_override_normal_selection() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                measured_candidate("lan", "lan", "192.168.1.20:3333", 100.0, 200.0, true),
                measured_candidate(
                    "tailscale",
                    "tailscale",
                    "mac.tailnet.ts.net:3333",
                    20_000.0,
                    20.0,
                    false,
                ),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(0));
    }

    #[test]
    fn measured_route_is_ignored_for_single_candidate_preserving_shell_contract() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![measured_candidate(
                "tailscale",
                "tailscale",
                "mac.tailnet.ts.net:3333",
                20_000.0,
                20.0,
                true,
            )],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(0));
    }

}
