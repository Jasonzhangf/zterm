// @chip:circuit-pure
//! L2 agent delivery composite circuit: directory endpoint scoping, idempotent
//! inbox/DLQ gating, monotonic-clock causal lease fencing, relay peer ranking,
//! and transactional outbox FSM stepping.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::timer::{CircuitBreakerConfig, CircuitBreakerState};
use zterm_v3_l0::{
    FlagDecisionPolicy, FsmPolicyTable, LadderBudgetTable, ProjectionOrderTable,
    ProtocolNegotiationTable, RetryDlqPolicyTable, RouteCandidateIn, RouteScorePolicyTable,
    ScopePrefixTable,
};
use zterm_v3_l1_agent_delivery::{
    check_directory_endpoint, eval_inbox_delivery, eval_schedule_causal_lease, select_relay_peer,
    step_outbox_delivery, DeliveryState, DirectoryCheckIn, DirectoryRoutePolicy, InboxEvalIn,
    InboxPolicyTable, OutboxPolicyTable, OutboxStepIn, ScheduleCausalIn, ScheduleLeasePolicy,
    DEFAULT_DIRECTORY_ALIASES, DEFAULT_DIRECTORY_PREFIX_ROUTES, DEFAULT_DISPATCH_FLAG_ROWS,
    DEFAULT_OUTBOX_OPS, DEFAULT_OUTBOX_TRANSITIONS, DEFAULT_RETRY_BACKOFF_ROWS,
    DEFAULT_RETRY_LADDER, DEFAULT_RETRY_TIER_ROWS, DEFAULT_ROUTE_COST_BUCKETS,
    DEFAULT_SCHEDULE_LEASE_POLICY,
};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, WIRE_MAGIC};

pub const AGENT_DELIVERY_CIRCUIT_ID: &str = "l2.agent_delivery.outbox_dispatch";

const DEFAULT_DIR_PREFIXES: &[&str] = &["deliveries", "directory", "schedules"];

#[derive(Debug, Clone, Copy)]
pub struct AgentDeliveryCircuitPolicy {
    pub directory: DirectoryRoutePolicy<'static>,
    pub inbox: InboxPolicyTable<'static>,
    pub causal: ScheduleLeasePolicy,
    pub outbox: OutboxPolicyTable<'static>,
}

impl Default for AgentDeliveryCircuitPolicy {
    fn default() -> Self {
        Self {
            directory: DirectoryRoutePolicy {
                scope: ScopePrefixTable {
                    allowed_prefixes: DEFAULT_DIR_PREFIXES,
                    default_duration_unit_ms: 1_000,
                    cidr_network: [100, 64, 0, 0],
                    cidr_prefix_len: 10,
                    empty_prefix_allows_all: false,
                    reject_parent_traversal: true,
                },
                rank: RouteScorePolicyTable {
                    cost_buckets: DEFAULT_ROUTE_COST_BUCKETS,
                    ema_prev_weight: 3,
                    ema_total_weight: 4,
                    max_cost_limit: 500,
                    prefer_highest_weight: false,
                },
                projection: ProjectionOrderTable {
                    aliases: DEFAULT_DIRECTORY_ALIASES,
                    max_page_limit: 64,
                    priority_threshold: 0,
                    dedup_keep_sum: false,
                },
                protocol: ProtocolNegotiationTable {
                    magic: WIRE_MAGIC,
                    routes: DEFAULT_DIRECTORY_PREFIX_ROUTES,
                    required_major: u64::from(PROTOCOL_MAJOR_VERSION),
                    min_minor: 0,
                    min_payload_len: 4,
                },
                required_major: PROTOCOL_MAJOR_VERSION,
            },
            inbox: InboxPolicyTable {
                idempotency: RetryDlqPolicyTable {
                    breaker: CircuitBreakerConfig {
                        failure_threshold: 4,
                        success_threshold: 1,
                        open_timeout_ms: 10_000,
                    },
                    ring_capacity: 64,
                    max_attempts: 5,
                    quarantine_on_duplicate: false,
                    reject_empty_marker: true,
                },
                backoff_ladder: LadderBudgetTable {
                    ladder: DEFAULT_RETRY_LADDER,
                    backoff_rows: DEFAULT_RETRY_BACKOFF_ROWS,
                    tier_rows: DEFAULT_RETRY_TIER_ROWS,
                    cooldown_ms: 500,
                    debounce_hold_ms: 200,
                    down_steps: 1,
                    floor_value: 100,
                    ceiling_value: 2_500,
                },
                poison_attempt_limit: 5,
            },
            causal: ScheduleLeasePolicy {
                lease: DEFAULT_SCHEDULE_LEASE_POLICY,
                min_sequence_step: 1,
                require_monotonic_revision: true,
            },
            outbox: OutboxPolicyTable {
                fsm: FsmPolicyTable {
                    transitions: DEFAULT_OUTBOX_TRANSITIONS,
                    ops: DEFAULT_OUTBOX_OPS,
                    halt_state: DeliveryState::DeadLetter as u16,
                    block_from_halt: true,
                },
                dispatch_gate: FlagDecisionPolicy {
                    rows: DEFAULT_DISPATCH_FLAG_ROWS,
                    required_mask: 0,
                    enforce_mask: false,
                    deny_on_empty_mask: false,
                },
                require_persisted_before_dispatch: true,
            },
        }
    }
}

/// Borrowed durable agent delivery request keeping intermediate wires compact.
#[derive(Debug, Clone, Copy)]
pub struct AgentDeliveryRequest<'a> {
    pub path: &'a str,
    pub endpoint: &'a str,
    pub frame: &'a [u8],
    pub version_text: &'a str,
    pub peers: &'a [RouteCandidateIn],
    pub seen_keys: &'a [Option<u64>],
    pub breaker_state: CircuitBreakerState,
    pub request_key_hash: u64,
    pub now_mono_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub active_revision: u64,
    pub incoming_revision: u64,
    pub current_state: u16,
    pub event_code: u16,
    pub attempt_count: u8,
    pub persisted_on_disk: bool,
    pub has_idempotency_key: bool,
}

#[derive(Debug, Clone, Copy)]
struct DeliveryPipe<'a> {
    req: &'a AgentDeliveryRequest<'a>,
    effective_revision: u64,
    selected_peer_id: Option<u32>,
    path_allowed: bool,
    poison_quarantined: bool,
    lease_accepted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentDeliveryCircuitOut {
    pub effective_revision: u64,
    pub selected_peer_id: Option<u32>,
    pub next_state: u16,
    pub dispatch_verdict: u16,
    pub path_allowed: bool,
    pub poison_quarantined: bool,
    pub lease_accepted: bool,
    pub persisted_verified: bool,
}

const _: () = assert!(core::mem::size_of::<&AgentDeliveryRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<DeliveryPipe<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<AgentDeliveryCircuitOut>() <= 128);

fn ad_check_directory<'a>(
    policy: &AgentDeliveryCircuitPolicy,
    req: &'a AgentDeliveryRequest<'a>,
) -> Result<DeliveryPipe<'a>, String> {
    let dir = check_directory_endpoint(
        &policy.directory,
        DirectoryCheckIn {
            path: req.path,
            endpoint: req.endpoint,
            ttl_token: "30s",
            frame: req.frame,
            version_text: req.version_text,
            payload_offset: 4,
            payload_len: req.frame.len().saturating_sub(4),
        },
    )
    .map_err(String::from)?;
    Ok(DeliveryPipe {
        req,
        effective_revision: req.active_revision,
        selected_peer_id: None,
        path_allowed: dir.scope.path_allowed,
        poison_quarantined: false,
        lease_accepted: false,
    })
}

impl AgentDeliveryRequest<'_> {
    fn inbox_eval_input(&self) -> InboxEvalIn {
        InboxEvalIn {
            breaker_state: self.breaker_state,
            request_key_hash: self.request_key_hash,
            last_fired_ms: None,
            debounce_since_ms: None,
            now_mono_ms: self.now_mono_ms,
            ring_cursor: 0,
            attempt_count: self.attempt_count,
            last_failed: false,
        }
    }

    fn outbox_step_input(&self, revision: u64, allow_transition: bool) -> OutboxStepIn {
        OutboxStepIn {
            current_state: self.current_state,
            event_code: self.event_code,
            revision,
            persisted_on_disk: self.persisted_on_disk,
            has_idempotency_key: self.has_idempotency_key,
            allow_transition,
        }
    }
}

fn ad_gate_inbox_dlq<'a>(
    policy: &AgentDeliveryCircuitPolicy,
    mut pipe: DeliveryPipe<'a>,
) -> Result<DeliveryPipe<'a>, String> {
    let eval_in = pipe.req.inbox_eval_input();
    let eval = eval_inbox_delivery(&policy.inbox, eval_in, pipe.req.seen_keys)
        .map_err(String::from)?;
    pipe.poison_quarantined = pipeline_runtime::operators::logic::or(
        eval.poison_quarantined,
        eval.gate.move_to_dlq,
    );
    Ok(pipe)
}

fn ad_fence_causal_lease<'a>(
    policy: &AgentDeliveryCircuitPolicy,
    mut pipe: DeliveryPipe<'a>,
) -> Result<DeliveryPipe<'a>, String> {
    let lease = eval_schedule_causal_lease(
        &policy.causal,
        ScheduleCausalIn {
            now_mono_ms: pipe.req.now_mono_ms,
            granted_mono_ms: pipe.req.now_mono_ms,
            last_beat_mono_ms: pipe.req.now_mono_ms,
            active_generation: pipe.req.active_generation,
            caller_generation: pipe.req.caller_generation,
            active_revision: pipe.req.active_revision,
            incoming_revision: pipe.req.incoming_revision,
            miss_streak: 0,
            active: true,
        },
    );
    pipe.effective_revision = lease.effective_revision;
    pipe.lease_accepted = lease.accepted;
    Ok(pipe)
}

fn ad_choose_relay_peer<'a>(
    policy: &AgentDeliveryCircuitPolicy,
    mut pipe: DeliveryPipe<'a>,
) -> Result<DeliveryPipe<'a>, String> {
    let picked = select_relay_peer(&policy.directory, pipe.req.peers).map_err(String::from)?;
    let allow_peer = pipeline_runtime::operators::logic::and(pipe.path_allowed, picked.found);
    pipe.selected_peer_id = pipeline_runtime::operators::mux::gate_opt(allow_peer, picked.selected_id);
    Ok(pipe)
}

fn ad_step_outbox_fsm<'a>(
    policy: &AgentDeliveryCircuitPolicy,
    pipe: DeliveryPipe<'a>,
) -> Result<AgentDeliveryCircuitOut, String> {
    let req_step = pipe.req.outbox_step_input(pipe.effective_revision, pipe.lease_accepted);
    let outbox = step_outbox_delivery(&policy.outbox, req_step).map_err(String::from)?;
    Ok(AgentDeliveryCircuitOut {
        effective_revision: pipe.effective_revision,
        selected_peer_id: pipe.selected_peer_id,
        next_state: outbox.transition.next_state,
        dispatch_verdict: outbox.dispatch_verdict,
        path_allowed: pipe.path_allowed,
        poison_quarantined: pipe.poison_quarantined,
        lease_accepted: pipe.lease_accepted,
        persisted_verified: outbox.persisted_verified,
    })
}

#[compile_chips(typed)]
pub fn outbox_dispatch_circuit<'a>() -> impl CompositeChip<AgentDeliveryCircuitPolicy, &'a AgentDeliveryRequest<'a>, AgentDeliveryCircuitOut> {
    StaticChain::bind_chips(
        "l2.agent_delivery.outbox_dispatch",
        "AgentDeliveryCircuitIn",
        "AgentDeliveryCircuitOut",
        [
            Chip::new("l0.path_scope", "AgentDeliveryCircuitIn", "AdDirPipe", Effect::Pure, ad_check_directory),
            Chip::new("l0.idempotent_gate", "AdDirPipe", "AdInboxPipe", Effect::Pure, ad_gate_inbox_dlq),
            Chip::new("l0.lease_fence", "AdInboxPipe", "AdLeasePipe", Effect::Pure, ad_fence_causal_lease),
            Chip::new("l0.route_rank", "AdLeasePipe", "AdPeerPipe", Effect::Pure, ad_choose_relay_peer),
            Chip::new("l0.fsm_step", "AdPeerPipe", "AgentDeliveryCircuitOut", Effect::Pure, ad_step_outbox_fsm),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;
    use zterm_v3_l1_agent_delivery::DeliveryEvent;

    #[test]
    fn enforces_persist_before_dispatch_and_selects_peer() {
        let policy = AgentDeliveryCircuitPolicy::default();
        let peers = [
            RouteCandidateIn { prev_cost: Some(80), sample_cost: 80, weight_score: 10, candidate_id: 22, tier_order: 2, enabled: true },
            RouteCandidateIn { prev_cost: Some(20), sample_cost: 20, weight_score: 40, candidate_id: 11, tier_order: 1, enabled: true },
        ];
        let seen = [None; 4];
        let req = AgentDeliveryRequest {
            path: "deliveries/msg-1",
            endpoint: "100.64.0.5:8080",
            frame: b"ZTV3DLV:payload",
            version_text: "v3.0.0",
            peers: &peers,
            seen_keys: &seen,
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            request_key_hash: 99,
            now_mono_ms: 10_000,
            active_generation: 2,
            caller_generation: 3,
            active_revision: 4,
            incoming_revision: 5,
            current_state: DeliveryState::Received as u16,
            event_code: DeliveryEvent::DispatchAck as u16,
            attempt_count: 1,
            persisted_on_disk: true,
            has_idempotency_key: true,
        };
        let circuit = outbox_dispatch_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert!(out.path_allowed && out.lease_accepted && out.persisted_verified);
        assert_eq!(out.selected_peer_id, Some(11));
        assert_eq!(out.next_state, DeliveryState::Delivered as u16);

        let unpersisted = AgentDeliveryRequest { persisted_on_disk: false, ..req };
        let circuit2 = outbox_dispatch_circuit();
        assert_eq!(circuit2.run(&policy, &unpersisted).unwrap_err(), "OUTBOX_PERSIST_REQUIRED");
    }
}
