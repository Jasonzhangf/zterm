// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Rust-native connection route FSM (`net.route.transition`), aligned with
//! `packages/shared/src/remote-window/network-route-fsm.ts`:
//! `LAN > Public P2P > Tailscale > Relay`.

use zterm_chip_wrapper::zterm_chips_typed;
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
}// Lower rank = higher preference: LAN > Public P2P > Tailscale > Relay.
// @table:decisions id=zterm_network.route_candidate_rank_rules object=NetworkRoutePolicy module=zterm_network
pub const ROUTE_CANDIDATE_RANK_RULES: &[(NetworkRoutePathKind, u8)] = &[
    (NetworkRoutePathKind::Lan, 1),
    (NetworkRoutePathKind::P2p, 2),
    (NetworkRoutePathKind::Tailscale, 3),
    (NetworkRoutePathKind::Relay, 4),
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

impl RouteTransitionRule {
    pub const fn new(from_state: Option<NetworkRouteState>, event: NetworkRouteEvent, user_policy: Option<NetworkRouteUserPolicy>, relay_available: Option<bool>, next_state: NetworkRouteState, ice_transport_relay_only: bool, rule_id: &'static str) -> Self {
        Self { from_state, event, user_policy, relay_available, next_state, ice_transport_relay_only, rule_id }
    }
}

// @table:transitions id=zterm_network.network_route_transitions object=NetworkRoutePolicy module=zterm_network
pub const NETWORK_ROUTE_TRANSITIONS: &[RouteTransitionRule] = &[
    RouteTransitionRule::new(None, NetworkRouteEvent::UserStop, None, None, NetworkRouteState::Idle, false, "route.stop.idle"),
    RouteTransitionRule::new(Some(NetworkRouteState::Idle), NetworkRouteEvent::UserStart, Some(NetworkRouteUserPolicy::RelayOnly), None, NetworkRouteState::ManualLocked, true, "route.start.manual_relay"),
    RouteTransitionRule::new(Some(NetworkRouteState::Idle), NetworkRouteEvent::UserStart, None, None, NetworkRouteState::ProbingDirectFirst, false, "route.start.probe_direct_first"),
    RouteTransitionRule::new(None, NetworkRouteEvent::IceConnectedDirect, None, None, NetworkRouteState::ConnectedDirect, false, "route.ice.connected_direct"),
    RouteTransitionRule::new(None, NetworkRouteEvent::IceConnectedRelay, Some(NetworkRouteUserPolicy::RelayOnly), None, NetworkRouteState::ManualLocked, true, "route.ice.connected_manual_relay"),
    RouteTransitionRule::new(None, NetworkRouteEvent::IceConnectedRelay, None, None, NetworkRouteState::FallbackRelay, true, "route.ice.connected_fallback_relay"),
    RouteTransitionRule::new(Some(NetworkRouteState::ProbingDirectFirst), NetworkRouteEvent::IceFailed, Some(NetworkRouteUserPolicy::Auto), Some(true), NetworkRouteState::FallbackRelay, true, "route.direct_failed.fallback_relay"),
    RouteTransitionRule::new(Some(NetworkRouteState::ProbingDirectFirst), NetworkRouteEvent::IceFailed, None, None, NetworkRouteState::FailedExhausted, false, "route.direct_failed.exhausted"),
    RouteTransitionRule::new(Some(NetworkRouteState::ConnectedDirect), NetworkRouteEvent::LinkDegraded, None, None, NetworkRouteState::DegradedObserving, false, "route.connected.degraded_observing"),
    RouteTransitionRule::new(Some(NetworkRouteState::DegradedObserving), NetworkRouteEvent::IceFailed, Some(NetworkRouteUserPolicy::Auto), Some(true), NetworkRouteState::FallbackRelay, true, "route.degraded.fallback_relay"),
    RouteTransitionRule::new(Some(NetworkRouteState::FallbackRelay), NetworkRouteEvent::RecoveryProbeSucceeded, None, None, NetworkRouteState::PostSwitchVerify, false, "route.relay.post_switch_verify"),
    RouteTransitionRule::new(Some(NetworkRouteState::PostSwitchVerify), NetworkRouteEvent::PostSwitchPassed, None, None, NetworkRouteState::ConnectedDirect, false, "route.post_switch.commit_direct"),
    RouteTransitionRule::new(Some(NetworkRouteState::PostSwitchVerify), NetworkRouteEvent::PostSwitchFailed, None, None, NetworkRouteState::FallbackRelay, true, "route.post_switch.rollback_relay"),
];

#[derive(Debug, Clone, Copy)]
pub struct NetworkRouteColdPolicy {
    pub ranks: &'static [(NetworkRoutePathKind, u8)],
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

zterm_chips_typed!(
    pub network_route_chips,
    CompositeChip<NetworkRouteColdPolicy, NetworkRouteHotInput, NetworkRouteDecision>,
    pre {
const { assert!(std::mem::size_of::<NetworkRouteHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<NetworkRouteDecision>() <= 128) };
    },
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
);

pub fn inspect_route_chips() -> Inspection {
    network_route_chips().inspect()
}

pub fn route_candidate_rank(kind: NetworkRoutePathKind) -> u8 {
    table_engine::find_rule(ROUTE_CANDIDATE_RANK_RULES, |r| r.0 == kind)
        .expect("complete ROUTE_CANDIDATE_RANK_RULES")
        .map_or(u8::MAX, |r| r.1)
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
