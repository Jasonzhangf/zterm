// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Rust-native connection route FSM (`net.route.transition`), aligned with
//! `packages/shared/src/remote-window/network-route-fsm.ts`:
//! `LAN > Public P2P > Tailscale > Relay`.

include!("generated/route_fsm_tables.rs");
use zterm_chip_wrapper::zterm_chips_chain;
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

zterm_chips_chain!(
    pub network_route_chips, CompositeChip<NetworkRouteColdPolicy, NetworkRouteHotInput, NetworkRouteDecision>,
    pre {
const { assert!(std::mem::size_of::<NetworkRouteHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<NetworkRouteDecision>() <= 128) };
    },
    chain "net.route.transition", "route_transition_request", "route_transition_decision",
    stages [
        ("classify_route_transition_request", "route_transition_request", "route_transition_facts", chip_classify_route_transition_request),
        ("evaluate_route_transition", "route_transition_facts", "route_transition_decision", chip_evaluate_route_transition),
    ],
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
#[path = "route_fsm_tests_test.rs"]
mod tests;
