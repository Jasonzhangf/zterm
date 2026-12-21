// @chip:circuit-pure
//! Rust-native connection route FSM (`net.route.transition`), aligned with
//! `packages/shared/src/remote-window/network-route-fsm.ts`:
//! `LAN > Public P2P > Tailscale > Relay`.

use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::operators::{cmp, logic, lut};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NetworkRouteState {
    Idle,
    ProbingDirectFirst,
    ConnectedDirect,
    DegradedObserving,
    FallbackRelay,
    RecoveryProbing,
    PostSwitchVerify,
    ManualLocked,
    FailedExhausted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkRouteUserPolicy {
    Auto,
    DirectOnly,
    LanDirect,
    Tailscale,
    RelayOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkRoutePathKind {
    Lan,
    P2p,
    Tailscale,
    Relay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NetworkRouteEvent {
    UserStart,
    UserStop,
    IceConnectedDirect,
    IceConnectedRelay,
    IceFailed,
    LinkDegraded,
    RecoveryProbeSucceeded,
    PostSwitchPassed,
    PostSwitchFailed,
}

#[derive(Debug, Clone, Copy)]
pub struct RouteCandidateRankRule {
    pub path_kind: NetworkRoutePathKind,
    pub rank: u8,
}

// Lower rank = higher preference: LAN > Public P2P > Tailscale > Relay.
// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const ROUTE_CANDIDATE_RANK_RULES: &[RouteCandidateRankRule] = &[
    RouteCandidateRankRule {
        path_kind: NetworkRoutePathKind::Lan,
        rank: 1,
    },
    RouteCandidateRankRule {
        path_kind: NetworkRoutePathKind::P2p,
        rank: 2,
    },
    RouteCandidateRankRule {
        path_kind: NetworkRoutePathKind::Tailscale,
        rank: 3,
    },
    RouteCandidateRankRule {
        path_kind: NetworkRoutePathKind::Relay,
        rank: 4,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct RouteTransitionRule {
    pub from_state: Option<NetworkRouteState>,
    pub event: NetworkRouteEvent,
    pub user_policy: Option<NetworkRouteUserPolicy>,
    pub relay_available: Option<bool>,
    pub next_state: NetworkRouteState,
    pub ice_transport_relay_only: bool,
    pub rule_id: &'static str,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const NETWORK_ROUTE_TRANSITIONS: &[RouteTransitionRule] = &[
    RouteTransitionRule {
        from_state: None,
        event: NetworkRouteEvent::UserStop,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::Idle,
        ice_transport_relay_only: false,
        rule_id: "route.stop.idle",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::Idle),
        event: NetworkRouteEvent::UserStart,
        user_policy: Some(NetworkRouteUserPolicy::RelayOnly),
        relay_available: None,
        next_state: NetworkRouteState::ManualLocked,
        ice_transport_relay_only: true,
        rule_id: "route.start.manual_relay",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::Idle),
        event: NetworkRouteEvent::UserStart,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::ProbingDirectFirst,
        ice_transport_relay_only: false,
        rule_id: "route.start.probe_direct_first",
    },
    RouteTransitionRule {
        from_state: None,
        event: NetworkRouteEvent::IceConnectedDirect,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::ConnectedDirect,
        ice_transport_relay_only: false,
        rule_id: "route.ice.connected_direct",
    },
    RouteTransitionRule {
        from_state: None,
        event: NetworkRouteEvent::IceConnectedRelay,
        user_policy: Some(NetworkRouteUserPolicy::RelayOnly),
        relay_available: None,
        next_state: NetworkRouteState::ManualLocked,
        ice_transport_relay_only: true,
        rule_id: "route.ice.connected_manual_relay",
    },
    RouteTransitionRule {
        from_state: None,
        event: NetworkRouteEvent::IceConnectedRelay,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::FallbackRelay,
        ice_transport_relay_only: true,
        rule_id: "route.ice.connected_fallback_relay",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::ProbingDirectFirst),
        event: NetworkRouteEvent::IceFailed,
        user_policy: Some(NetworkRouteUserPolicy::Auto),
        relay_available: Some(true),
        next_state: NetworkRouteState::FallbackRelay,
        ice_transport_relay_only: true,
        rule_id: "route.direct_failed.fallback_relay",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::ProbingDirectFirst),
        event: NetworkRouteEvent::IceFailed,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::FailedExhausted,
        ice_transport_relay_only: false,
        rule_id: "route.direct_failed.exhausted",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::ConnectedDirect),
        event: NetworkRouteEvent::LinkDegraded,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::DegradedObserving,
        ice_transport_relay_only: false,
        rule_id: "route.connected.degraded_observing",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::DegradedObserving),
        event: NetworkRouteEvent::IceFailed,
        user_policy: Some(NetworkRouteUserPolicy::Auto),
        relay_available: Some(true),
        next_state: NetworkRouteState::FallbackRelay,
        ice_transport_relay_only: true,
        rule_id: "route.degraded.fallback_relay",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::FallbackRelay),
        event: NetworkRouteEvent::RecoveryProbeSucceeded,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::PostSwitchVerify,
        ice_transport_relay_only: false,
        rule_id: "route.relay.post_switch_verify",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::PostSwitchVerify),
        event: NetworkRouteEvent::PostSwitchPassed,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::ConnectedDirect,
        ice_transport_relay_only: false,
        rule_id: "route.post_switch.commit_direct",
    },
    RouteTransitionRule {
        from_state: Some(NetworkRouteState::PostSwitchVerify),
        event: NetworkRouteEvent::PostSwitchFailed,
        user_policy: None,
        relay_available: None,
        next_state: NetworkRouteState::FallbackRelay,
        ice_transport_relay_only: true,
        rule_id: "route.post_switch.rollback_relay",
    },
];

#[derive(Debug, Clone, Copy)]
pub struct NetworkRouteColdPolicy {
    pub ranks: &'static [RouteCandidateRankRule],
    pub transitions: &'static [RouteTransitionRule],
}

pub const DEFAULT_NETWORK_ROUTE_COLD_POLICY: NetworkRouteColdPolicy = NetworkRouteColdPolicy {
    ranks: ROUTE_CANDIDATE_RANK_RULES,
    transitions: NETWORK_ROUTE_TRANSITIONS,
};

#[derive(Debug, Clone, Copy)]
pub struct NetworkRouteHotInput {
    pub from_state: NetworkRouteState,
    pub event: NetworkRouteEvent,
    pub user_policy: NetworkRouteUserPolicy,
    pub relay_available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetworkRouteDecision {
    pub next_state: NetworkRouteState,
    pub ice_transport_relay_only: bool,
    pub rule_id: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetworkRouteFacts {
    pub from_state: NetworkRouteState,
    pub event: NetworkRouteEvent,
    pub user_policy: NetworkRouteUserPolicy,
    pub relay_available: bool,
}

fn chip_classify_route_transition_request(
    _cold: &NetworkRouteColdPolicy,
    hot: NetworkRouteHotInput,
) -> Result<NetworkRouteFacts, String> {
    Ok(NetworkRouteFacts {
        from_state: hot.from_state,
        event: hot.event,
        user_policy: hot.user_policy,
        relay_available: hot.relay_available,
    })
}

fn chip_evaluate_route_transition(
    cold: &NetworkRouteColdPolicy,
    facts: NetworkRouteFacts,
) -> Result<NetworkRouteDecision, String> {
    let row = lut::pla_ordered(
        cold.transitions,
        |r| {
            logic::and4(
                r.from_state.is_none_or(|s| cmp::eq(s, facts.from_state)),
                cmp::eq(r.event, facts.event),
                r.user_policy.is_none_or(|p| cmp::eq(p, facts.user_policy)),
                r.relay_available
                    .is_none_or(|v| cmp::eq(v, facts.relay_available)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    Ok(NetworkRouteDecision {
        next_state: row.next_state,
        ice_transport_relay_only: row.ice_transport_relay_only,
        rule_id: row.rule_id,
    })
}

#[compile_chips(typed)]
pub fn network_route_chips(
) -> impl CompositeChip<NetworkRouteColdPolicy, NetworkRouteHotInput, NetworkRouteDecision> {
    const { assert!(std::mem::size_of::<NetworkRouteHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<NetworkRouteDecision>() <= 128) };
    StaticChain::bind_chips(
        "net.route.transition",
        "route_transition_request",
        "route_transition_decision",
        [
            Chip::new(
                "classify_route_transition_request",
                "route_transition_request",
                "route_transition_facts",
                Effect::Pure,
                chip_classify_route_transition_request,
            ),
            Chip::new(
                "evaluate_route_transition",
                "route_transition_facts",
                "route_transition_decision",
                Effect::Pure,
                chip_evaluate_route_transition,
            ),
        ],
    )
}

pub fn inspect_route_chips() -> Inspection {
    network_route_chips().inspect()
}

pub fn route_candidate_rank(kind: NetworkRoutePathKind) -> u8 {
    table_engine::find_rule(ROUTE_CANDIDATE_RANK_RULES, |r| r.path_kind == kind)
        .expect("complete ROUTE_CANDIDATE_RANK_RULES")
        .map_or(u8::MAX, |r| r.rank)
}

pub fn evaluate_route_transition(input: NetworkRouteHotInput) -> Result<NetworkRouteDecision, String> {
    network_route_chips().run(&DEFAULT_NETWORK_ROUTE_COLD_POLICY, input)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_ranks_follow_lan_p2p_tailscale_relay_order() {
        assert!(route_candidate_rank(NetworkRoutePathKind::Lan) < route_candidate_rank(NetworkRoutePathKind::P2p));
        assert!(route_candidate_rank(NetworkRoutePathKind::P2p) < route_candidate_rank(NetworkRoutePathKind::Tailscale));
        assert!(route_candidate_rank(NetworkRoutePathKind::Tailscale) < route_candidate_rank(NetworkRoutePathKind::Relay));
    }

    #[test]
    fn route_fsm_transitions_direct_fallback_verify_and_rollback() {
        let start = evaluate_route_transition(NetworkRouteHotInput {
            from_state: NetworkRouteState::Idle,
            event: NetworkRouteEvent::UserStart,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(start.next_state, NetworkRouteState::ProbingDirectFirst);

        let fb = evaluate_route_transition(NetworkRouteHotInput {
            from_state: start.next_state,
            event: NetworkRouteEvent::IceFailed,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(fb.next_state, NetworkRouteState::FallbackRelay);
        assert!(fb.ice_transport_relay_only);

        let verify = evaluate_route_transition(NetworkRouteHotInput {
            from_state: fb.next_state,
            event: NetworkRouteEvent::RecoveryProbeSucceeded,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(verify.next_state, NetworkRouteState::PostSwitchVerify);

        let rollback = evaluate_route_transition(NetworkRouteHotInput {
            from_state: verify.next_state,
            event: NetworkRouteEvent::PostSwitchFailed,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(rollback.next_state, NetworkRouteState::FallbackRelay);

        let commit = evaluate_route_transition(NetworkRouteHotInput {
            from_state: verify.next_state,
            event: NetworkRouteEvent::PostSwitchPassed,
            user_policy: NetworkRouteUserPolicy::Auto,
            relay_available: true,
        })
        .unwrap();
        assert_eq!(commit.next_state, NetworkRouteState::ConnectedDirect);
    }
}
