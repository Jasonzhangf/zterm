//! V2 Compiled `CompositeChip` (`#[compile_chips(typed)]`) Pipelines and `OnceLock`-Memoized SESE `.graph.json`
//! Compiler Gate powered by `pipeline_runtime` `0.4.0`.

use crate::config::{self, ontology};
use pipeline_runtime::catalog::Catalog;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::{
    compile, parse_graph_json, Cancellation, CompiledGraph, Identity, Operator, OperatorContext,
    Registry, Runtime, ValueType,
};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::sync::OnceLock;

struct V2GraphOperator {
    op_name: &'static str,
    multi_input: bool,
}

impl Operator for V2GraphOperator {
    fn name(&self) -> &'static str {
        self.op_name
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn input_type(&self) -> ValueType {
        if self.multi_input {
            ValueType::Array
        } else {
            ValueType::Object
        }
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, context: &OperatorContext) -> Result<Value, String> {
        if self.multi_input {
            let arr = input
                .as_array()
                .ok_or_else(|| format!("{} expects array input", self.op_name))?;
            let mut merged = Map::new();
            let mut merged_branches = Vec::with_capacity(arr.len());
            for item in arr {
                if let Some(obj) = item.as_object() {
                    for (k, v) in obj {
                        merged.insert(k.clone(), v.clone());
                    }
                }
                merged_branches.push(item.clone());
            }
            merged.insert("operator".to_owned(), json!(self.op_name));
            merged.insert("nodeId".to_owned(), json!(context.node_id));
            merged.insert("branches".to_owned(), Value::Array(merged_branches));
            Ok(Value::Object(merged))
        } else {
            let mut obj = input
                .as_object()
                .cloned()
                .ok_or_else(|| format!("{} expects object input", self.op_name))?;
            obj.insert("lastOperator".to_owned(), json!(self.op_name));
            obj.insert("lastNodeId".to_owned(), json!(context.node_id));
            Ok(Value::Object(obj))
        }
    }
}

const V2_SINGLE_INPUT_OPERATORS: &[&str] = &[
    "accounts.authority.execute",
    "accounts.input.authorize",
    "accounts.input.reject",
    "accounts.machine.reject",
    "accounts.machine.resolve",
    "accounts.outcome.confirm",
    "accounts.outcome.fail",
    "accounts.outcome.reject",
    "accounts.outcome.reject-request",
    "accounts.outcome.unknown",
    "accounts.request.validate",
    "accounts.resource.authorize",
    "accounts.resource.reject",
    "accounts.session.authorize",
    "accounts.session.reject",
    "accounts.session.verify",
    "accounts.verified_actor.resolve",
    "board.manager.read",
    "connections.machine.cancel",
    "connections.machine.catalog.read",
    "connections.machine.execute",
    "connections.machine.fail",
    "connections.machine.link.acquire",
    "connections.machine.unknown",
    "connections.machine.verify",
    "connections.terminal_channel.cancel",
    "connections.terminal_channel.fail",
    "connections.terminal_channel.open",
    "connections.terminal_channel.recheck",
    "daemon.control_plane.authorize",
    "daemon.local_group.dispatch",
    "daemon.local_group.receive",
    "daemon.request.release",
    "daemon.result.publish",
    "daemon.work_tracking.dispatch",
    "daemon.work_tracking.receive",
    "goals.public.readwrite",
    "host_adapters.tmux.observe",
    "host_adapters.tmux.observe_restore",
    "members.binding.authorize",
    "members.binding.commit",
    "members.binding.read",
    "members.binding.recheck",
    "members.binding.resolve",
    "members.restore.authorize",
    "members.restore.recheck",
    "members.runtime.commit",
    "members.runtime.read",
    "organization.access.authorize_read",
    "organization.access.authorize_write",
    "organization.member.resolve",
    "organization.relation.project_result",
    "organization.relation.select_direct_reports",
    "organization.relation.validate",
    "organization.request.extract",
    "organization.store.commit_assignment",
    "organization.structure.commit",
    "organization.workspace.list",
    "organization.workspace.tree",
    "status.member.observe",
    "terminal.frame.accept",
    "terminal.frame.unknown",
    "terminal.input.accept",
    "terminal.input.cancel",
    "terminal.input.fail",
    "terminal.input.submit",
    "terminal.input.unknown",
    "terminal.target.admit",
    "tickets.binding.commit",
    "tickets.public.ticket_rules",
    "tickets.vikunja.request",
];

const V2_MULTI_INPUT_OPERATORS: &[&str] = &[
    "accounts.result.project",
    "daemon.local_group.result",
    "daemon.machine_connection.project",
    "daemon.machine_terminal_input.project",
    "daemon.machine_terminal_open.project",
    "daemon.webui.serialize",
    "daemon.workspace.project",
    "routing.member.resolve",
];

pub struct V2GraphAsset {
    pub rel_path: &'static str,
    pub raw_json: &'static str,
}

pub const V2_GRAPH_ASSETS: &[V2GraphAsset] = &[
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/accounts-authority.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/accounts-authority.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/goals-tickets-board.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/goals-tickets-board.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/local-group-binding-recovery.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/local-group-binding-recovery.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/machine-connection.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/machine-connection.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/machine-terminal-input.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/machine-terminal-input.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/machine-terminal-open.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/machine-terminal-open.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/workspace-control-plane.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/workspace-control-plane.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/docs/dagpipe/graphs/workspace-member-resolve.graph.json",
        raw_json: include_str!("../../../docs/dagpipe/graphs/workspace-member-resolve.graph.json"),
    },
    V2GraphAsset {
        rel_path: "v2/modules/organization/docs/dagpipe/graphs/manager-direct-reports.graph.json",
        raw_json: include_str!(
            "../../../modules/organization/docs/dagpipe/graphs/manager-direct-reports.graph.json"
        ),
    },
    V2GraphAsset {
        rel_path: "v2/modules/organization/docs/dagpipe/graphs/member-manager-assignment.graph.json",
        raw_json: include_str!(
            "../../../modules/organization/docs/dagpipe/graphs/member-manager-assignment.graph.json"
        ),
    },
];

pub struct CompiledV2GraphPlan {
    pub rel_path: &'static str,
    pub id: String,
    pub version: String,
    pub input_arc: String,
    pub output_arc: String,
    pub node_count: usize,
    pub compiled: CompiledGraph,
}

fn build_v2_registry() -> Result<Registry, String> {
    let mut registry = Registry::default();
    for &op_name in V2_SINGLE_INPUT_OPERATORS {
        registry
            .register(V2GraphOperator {
                op_name,
                multi_input: false,
            })
            .map_err(|e| format!("register {op_name}: {e}"))?;
    }
    for &op_name in V2_MULTI_INPUT_OPERATORS {
        registry
            .register(V2GraphOperator {
                op_name,
                multi_input: true,
            })
            .map_err(|e| format!("register {op_name}: {e}"))?;
    }
    Ok(registry)
}

pub fn compiled_v2_graphs() -> Result<&'static [CompiledV2GraphPlan], String> {
    static PLANS: OnceLock<Result<Vec<CompiledV2GraphPlan>, String>> = OnceLock::new();
    PLANS
        .get_or_init(|| {
            let registry = build_v2_registry()?;
            let mut plans = Vec::with_capacity(V2_GRAPH_ASSETS.len());
            for asset in V2_GRAPH_ASSETS {
                let graph = parse_graph_json(asset.raw_json)
                    .map_err(|e| format!("{}: parse failed: {}", asset.rel_path, e.message))?;
                let id = graph.id.clone();
                let version = graph.version.clone();
                let input_arc = graph
                    .inputs
                    .first()
                    .map(|i| i.id.clone())
                    .ok_or_else(|| format!("{}: missing SESE input", asset.rel_path))?;
                let output_arc = graph
                    .outputs
                    .first()
                    .cloned()
                    .ok_or_else(|| format!("{}: missing SESE output", asset.rel_path))?;
                let node_count = graph.nodes.len();
                let empty_events = BTreeSet::new();
                let compiled = compile(graph, &registry, &empty_events)
                    .map_err(|e| format!("{}: compile failed: {}", asset.rel_path, e.message))?;
                plans.push(CompiledV2GraphPlan {
                    rel_path: asset.rel_path,
                    id,
                    version,
                    input_arc,
                    output_arc,
                    node_count,
                    compiled,
                });
            }
            Ok(plans)
        })
        .as_ref()
        .map(|v| v.as_slice())
        .map_err(Clone::clone)
}

pub fn execute_v2_sese_graph(graph_id: &str, payload: Value) -> Result<Value, String> {
    let plan = compiled_v2_graphs()?
        .iter()
        .find(|p| p.id == graph_id)
        .ok_or_else(|| format!("UNKNOWN_V2_GRAPH: {graph_id}"))?;
    let mut inputs = HashMap::with_capacity(1);
    inputs.insert(plan.input_arc.clone(), payload);
    let identity = Identity {
        project_id: "zterm-v2".into(),
        graph_id: plan.compiled.id().into(),
        graph_version: plan.compiled.version().into(),
        execution_id: format!("v2-{graph_id}"),
        attempt_id: "attempt-1".into(),
    };
    let runtime = Runtime::new(BTreeSet::new());
    let result = runtime
        .run(&plan.compiled, identity, inputs, &Cancellation::default())
        .map_err(|f| format!("EXECUTION_FAILED({graph_id}): {}", f.error.message))?;
    result
        .outputs
        .get(&plan.output_arc)
        .map(|arc| arc.payload.clone())
        .ok_or_else(|| format!("MISSING_OUTPUT_ARC({})", plan.output_arc))
}

// ---------------------------------------------------------------------------
// 5 Compile-Time 4-Slot `CompositeChip` (`#[compile_chips(typed)]`) Linear Chains for V2 Core Flows
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct TerminalAdmissionColdPolicy {
    pub route_channel: &'static str,
    pub route_target: &'static str,
    pub required_binding_population: usize,
    pub stale_generation_err: &'static str,
    pub link_unavailable_err: &'static str,
    pub target_mismatch_err: &'static str,
}

pub const DEFAULT_TERMINAL_ADMISSION_COLD_POLICY: TerminalAdmissionColdPolicy =
    TerminalAdmissionColdPolicy {
        route_channel: "sse_v2",
        route_target: "terminal.stream_and_input",
        required_binding_population: 1,
        stale_generation_err: "BINDING_GENERATION_STALE",
        link_unavailable_err: "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        target_mismatch_err: "TERMINAL_TARGET_IDENTITY_MISMATCH",
    };

#[derive(Debug, Clone, Copy)]
pub struct TerminalAdmissionContext {
    pub caller_authenticated: bool,
    pub workspace_authorized: bool,
    pub expected_generation: u64,
    pub current_generation: u64,
    pub link_fresh_and_verified: bool,
    pub target_matches_binding: bool,
}

#[derive(Debug, Clone, Copy)]
struct CallerVerifiedAdmission(TerminalAdmissionContext);

#[derive(Debug, Clone, Copy)]
struct GenerationVerifiedAdmission(TerminalAdmissionContext);

#[derive(Debug, Clone, Copy)]
struct LinkVerifiedAdmission(TerminalAdmissionContext);

#[derive(Debug, Clone, Copy)]
struct TargetVerifiedAdmission {
    current_generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalAdmissionReceipt {
    pub admitted_generation: u64,
}

fn chip_term_verify_caller(
    cold: &TerminalAdmissionColdPolicy,
    hot: TerminalAdmissionContext,
) -> Result<CallerVerifiedAdmission, String> {
    let facts = ontology::V2AuthFacts {
        v2_authenticated: hot.caller_authenticated,
        accounts_session_valid: hot.caller_authenticated,
        scope_authorized: hot.workspace_authorized,
    };
    ontology::authorize_v2_route(cold.route_channel, cold.route_target, &facts)
        .map_err(str::to_owned)?;
    Ok(CallerVerifiedAdmission(hot))
}

fn chip_term_check_generation(
    cold: &TerminalAdmissionColdPolicy,
    CallerVerifiedAdmission(hot): CallerVerifiedAdmission,
) -> Result<GenerationVerifiedAdmission, String> {
    let chip = ontology::peer_binding_chip().map_err(str::to_owned)?;
    chip.population
        .check_count(cold.required_binding_population)
        .map_err(str::to_owned)?;
    if hot.current_generation != hot.expected_generation {
        return Err(cold.stale_generation_err.into());
    }
    Ok(GenerationVerifiedAdmission(hot))
}

fn chip_term_check_link(
    cold: &TerminalAdmissionColdPolicy,
    GenerationVerifiedAdmission(hot): GenerationVerifiedAdmission,
) -> Result<LinkVerifiedAdmission, String> {
    if !hot.link_fresh_and_verified {
        return Err(cold.link_unavailable_err.into());
    }
    Ok(LinkVerifiedAdmission(hot))
}

fn chip_term_check_target(
    cold: &TerminalAdmissionColdPolicy,
    LinkVerifiedAdmission(hot): LinkVerifiedAdmission,
) -> Result<TargetVerifiedAdmission, String> {
    if !hot.target_matches_binding {
        return Err(cold.target_mismatch_err.into());
    }
    Ok(TargetVerifiedAdmission {
        current_generation: hot.current_generation,
    })
}

fn chip_term_emit_receipt(
    _cold: &TerminalAdmissionColdPolicy,
    verified: TargetVerifiedAdmission,
) -> Result<TerminalAdmissionReceipt, String> {
    Ok(TerminalAdmissionReceipt {
        admitted_generation: verified.current_generation,
    })
}

#[compile_chips(typed)]
fn terminal_admission_pipeline() -> impl CompositeChip<
    TerminalAdmissionColdPolicy,
    TerminalAdmissionContext,
    TerminalAdmissionReceipt,
> {
    StaticChain::bind_chips(
        "v2.terminal.admission",
        "request",
        "admitted",
        [
            Chip::new(
                "verify_caller_scope",
                "request",
                "caller_verified",
                Effect::Read,
                chip_term_verify_caller,
            ),
            Chip::new(
                "verify_binding_generation",
                "caller_verified",
                "generation_checked",
                Effect::Read,
                chip_term_check_generation,
            ),
            Chip::new(
                "verify_machine_link",
                "generation_checked",
                "link_verified",
                Effect::Read,
                chip_term_check_link,
            ),
            Chip::new(
                "verify_exact_catalog_target",
                "link_verified",
                "target_verified",
                Effect::Read,
                chip_term_check_target,
            ),
            Chip::new(
                "produce_admission_receipt",
                "target_verified",
                "admitted",
                Effect::Pure,
                chip_term_emit_receipt,
            ),
        ],
    )
}

pub fn run_terminal_admission(
    ctx: &TerminalAdmissionContext,
) -> Result<TerminalAdmissionReceipt, String> {
    terminal_admission_pipeline().run(&DEFAULT_TERMINAL_ADMISSION_COLD_POLICY, *ctx)
}

#[derive(Debug, Clone, Copy)]
pub struct MachineLinkConnectColdPolicy {
    pub max_links_override: Option<usize>,
    pub unauthorized_err: &'static str,
    pub peer_mismatch_err: &'static str,
}

pub const DEFAULT_MACHINE_LINK_CONNECT_COLD_POLICY: MachineLinkConnectColdPolicy =
    MachineLinkConnectColdPolicy {
        max_links_override: None,
        unauthorized_err: "WORKSPACE_FORBIDDEN",
        peer_mismatch_err: "peer_identity_mismatch",
    };

#[derive(Debug, Clone, Copy)]
pub struct MachineLinkConnectContext {
    pub account_authorized: bool,
    pub peer_identity_verified: bool,
    pub next_account_link_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedLinkConnect(MachineLinkConnectContext);

#[derive(Debug, Clone, Copy)]
struct CapacityCheckedLinkConnect(MachineLinkConnectContext);

#[derive(Debug, Clone, Copy)]
struct HandshakeVerifiedLinkConnect {
    next_account_link_count: usize,
}

fn chip_link_authorize(
    cold: &MachineLinkConnectColdPolicy,
    hot: MachineLinkConnectContext,
) -> Result<AuthorizedLinkConnect, String> {
    if !hot.account_authorized {
        return Err(cold.unauthorized_err.into());
    }
    Ok(AuthorizedLinkConnect(hot))
}

fn chip_link_capacity(
    cold: &MachineLinkConnectColdPolicy,
    AuthorizedLinkConnect(hot): AuthorizedLinkConnect,
) -> Result<CapacityCheckedLinkConnect, String> {
    if let Some(cap) = cold.max_links_override {
        if hot.next_account_link_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::machine_link_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(hot.next_account_link_count)
        .map_err(str::to_owned)?;
    Ok(CapacityCheckedLinkConnect(hot))
}

fn chip_link_handshake(
    cold: &MachineLinkConnectColdPolicy,
    CapacityCheckedLinkConnect(hot): CapacityCheckedLinkConnect,
) -> Result<HandshakeVerifiedLinkConnect, String> {
    if !hot.peer_identity_verified {
        return Err(cold.peer_mismatch_err.into());
    }
    Ok(HandshakeVerifiedLinkConnect {
        next_account_link_count: hot.next_account_link_count,
    })
}

fn chip_link_commit(
    _cold: &MachineLinkConnectColdPolicy,
    verified: HandshakeVerifiedLinkConnect,
) -> Result<usize, String> {
    Ok(verified.next_account_link_count)
}

#[compile_chips(typed)]
fn machine_link_connect_pipeline(
) -> impl CompositeChip<MachineLinkConnectColdPolicy, MachineLinkConnectContext, usize> {
    StaticChain::bind_chips(
        "v2.machine.link_connect",
        "request",
        "connected",
        [
            Chip::new(
                "authorize_machine_caller",
                "request",
                "authorized",
                Effect::Read,
                chip_link_authorize,
            ),
            Chip::new(
                "enforce_account_link_cardinality",
                "authorized",
                "capacity_checked",
                Effect::Read,
                chip_link_capacity,
            ),
            Chip::new(
                "verify_peer_daemon_identity",
                "capacity_checked",
                "handshake_verified",
                Effect::External,
                chip_link_handshake,
            ),
            Chip::new(
                "commit_machine_link",
                "handshake_verified",
                "connected",
                Effect::Write,
                chip_link_commit,
            ),
        ],
    )
}

pub fn run_machine_link_connect(ctx: &MachineLinkConnectContext) -> Result<usize, String> {
    machine_link_connect_pipeline().run(&DEFAULT_MACHINE_LINK_CONNECT_COLD_POLICY, *ctx)
}

#[derive(Debug, Clone)]
pub struct DeliverySubmitColdPolicy {
    pub max_attempts_override: Option<usize>,
    pub initial_state: ontology::DeliveryReceiptState,
    pub transition_event: ontology::DeliveryReceiptEvent,
}

pub const DEFAULT_DELIVERY_SUBMIT_COLD_POLICY: DeliverySubmitColdPolicy =
    DeliverySubmitColdPolicy {
        max_attempts_override: None,
        initial_state: ontology::DeliveryReceiptState::Accepted,
        transition_event: ontology::DeliveryReceiptEvent::RecordRemoteStored,
    };

#[derive(Debug, Clone, Copy)]
pub struct DeliverySubmitContext {
    pub within_deadline: bool,
    pub next_attempt_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct BoundedDeliverySubmit {
    within_deadline: bool,
}

#[derive(Debug, Clone)]
struct TransitionedDeliverySubmit(ontology::DeliveryReceiptState);

fn chip_delivery_check_attempts(
    cold: &DeliverySubmitColdPolicy,
    hot: DeliverySubmitContext,
) -> Result<BoundedDeliverySubmit, String> {
    if let Some(cap) = cold.max_attempts_override {
        if hot.next_attempt_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::delivery_attempt_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(hot.next_attempt_count)
        .map_err(str::to_owned)?;
    Ok(BoundedDeliverySubmit {
        within_deadline: hot.within_deadline,
    })
}

fn chip_delivery_step_receipt(
    cold: &DeliverySubmitColdPolicy,
    bounded: BoundedDeliverySubmit,
) -> Result<TransitionedDeliverySubmit, String> {
    let next = ontology::delivery_attempt_chip()
        .map_err(str::to_owned)?
        .receipt_transitions
        .transition(
            cold.initial_state.clone(),
            cold.transition_event.clone(),
            &ontology::DeliveryReceiptFacts {
                within_deadline: bounded.within_deadline,
            },
        )
        .map_err(str::to_owned)?;
    Ok(TransitionedDeliverySubmit(next))
}

fn chip_delivery_commit(
    _cold: &DeliverySubmitColdPolicy,
    TransitionedDeliverySubmit(next): TransitionedDeliverySubmit,
) -> Result<ontology::DeliveryReceiptState, String> {
    Ok(next)
}

#[compile_chips(typed)]
fn delivery_submit_pipeline() -> impl CompositeChip<
    DeliverySubmitColdPolicy,
    DeliverySubmitContext,
    ontology::DeliveryReceiptState,
> {
    StaticChain::bind_chips(
        "v2.delivery.submit",
        "request",
        "remote_stored",
        [
            Chip::new(
                "enforce_attempt_cardinality",
                "request",
                "attempt_bounded",
                Effect::Read,
                chip_delivery_check_attempts,
            ),
            Chip::new(
                "transition_receipt_stage",
                "attempt_bounded",
                "receipt_transitioned",
                Effect::Pure,
                chip_delivery_step_receipt,
            ),
            Chip::new(
                "persist_delivery_receipt",
                "receipt_transitioned",
                "remote_stored",
                Effect::Write,
                chip_delivery_commit,
            ),
        ],
    )
}

pub fn run_delivery_submit(
    ctx: &DeliverySubmitContext,
) -> Result<ontology::DeliveryReceiptState, String> {
    delivery_submit_pipeline().run(&DEFAULT_DELIVERY_SUBMIT_COLD_POLICY, *ctx)
}

#[derive(Debug, Clone, Copy)]
pub struct TicketWriteColdPolicy {
    pub max_goal_ops_override: Option<usize>,
}

pub const DEFAULT_TICKET_WRITE_COLD_POLICY: TicketWriteColdPolicy = TicketWriteColdPolicy {
    max_goal_ops_override: None,
};

#[derive(Debug, Clone)]
pub struct TicketWriteContext {
    pub next_goal_op_count: usize,
    pub event: ontology::TicketOpEvent,
    pub has_attribution_evidence: bool,
    pub is_state_mutation: bool,
    pub initial_state: ontology::TicketOpState,
}

#[derive(Debug, Clone)]
struct BoundedTicketWrite(TicketWriteContext);

#[derive(Debug, Clone)]
struct TransitionedTicketWrite(ontology::TicketOpState);

fn chip_ticket_bound(
    cold: &TicketWriteColdPolicy,
    hot: TicketWriteContext,
) -> Result<BoundedTicketWrite, String> {
    if let Some(cap) = cold.max_goal_ops_override {
        if hot.next_goal_op_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::ticket_operation_chip()
        .map_err(str::to_owned)?
        .population
        .check_count(hot.next_goal_op_count)
        .map_err(str::to_owned)?;
    Ok(BoundedTicketWrite(hot))
}

fn chip_ticket_transition(
    _cold: &TicketWriteColdPolicy,
    BoundedTicketWrite(hot): BoundedTicketWrite,
) -> Result<TransitionedTicketWrite, String> {
    let next = ontology::ticket_operation_chip()
        .map_err(str::to_owned)?
        .transitions
        .transition(
            hot.initial_state,
            hot.event,
            &ontology::TicketOpFacts {
                has_attribution_evidence: hot.has_attribution_evidence,
                is_state_mutation: hot.is_state_mutation,
            },
        )
        .map_err(str::to_owned)?;
    Ok(TransitionedTicketWrite(next))
}

fn chip_ticket_commit(
    _cold: &TicketWriteColdPolicy,
    TransitionedTicketWrite(next): TransitionedTicketWrite,
) -> Result<ontology::TicketOpState, String> {
    Ok(next)
}

#[compile_chips(typed)]
fn ticket_write_pipeline(
) -> impl CompositeChip<TicketWriteColdPolicy, TicketWriteContext, ontology::TicketOpState> {
    StaticChain::bind_chips(
        "v2.tickets.write_operation",
        "request",
        "committed",
        [
            Chip::new(
                "enforce_goal_operation_cardinality",
                "request",
                "bounded",
                Effect::Read,
                chip_ticket_bound,
            ),
            Chip::new(
                "evaluate_ticket_op_transition",
                "bounded",
                "transitioned",
                Effect::Pure,
                chip_ticket_transition,
            ),
            Chip::new(
                "commit_ticket_operation",
                "transitioned",
                "committed",
                Effect::Write,
                chip_ticket_commit,
            ),
        ],
    )
}

pub fn run_ticket_write(ctx: &TicketWriteContext) -> Result<ontology::TicketOpState, String> {
    ticket_write_pipeline().run(&DEFAULT_TICKET_WRITE_COLD_POLICY, ctx.clone())
}

#[derive(Debug, Clone, Copy)]
pub struct BoardProjectionColdPolicy {
    pub max_tickets_override: Option<usize>,
    pub forbidden_err: &'static str,
}

pub const DEFAULT_BOARD_PROJECTION_COLD_POLICY: BoardProjectionColdPolicy =
    BoardProjectionColdPolicy {
        max_tickets_override: None,
        forbidden_err: "BOARD_SCOPE_FORBIDDEN",
    };

#[derive(Debug, Clone, Copy)]
pub struct BoardProjectionContext {
    pub scope_authorized: bool,
    pub projected_ticket_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct AuthorizedBoardProjection {
    projected_ticket_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct BoundedBoardProjection {
    projected_ticket_count: usize,
}

fn chip_board_auth(
    cold: &BoardProjectionColdPolicy,
    hot: BoardProjectionContext,
) -> Result<AuthorizedBoardProjection, String> {
    if !hot.scope_authorized {
        return Err(cold.forbidden_err.into());
    }
    Ok(AuthorizedBoardProjection {
        projected_ticket_count: hot.projected_ticket_count,
    })
}

fn chip_board_cardinality(
    cold: &BoardProjectionColdPolicy,
    auth: AuthorizedBoardProjection,
) -> Result<BoundedBoardProjection, String> {
    if let Some(cap) = cold.max_tickets_override {
        if auth.projected_ticket_count > cap {
            return Err("ONTOLOGY_CARDINALITY_MISMATCH".into());
        }
    }
    ontology::board_projection_relation()
        .map_err(str::to_owned)?
        .check_count(auth.projected_ticket_count)
        .map_err(str::to_owned)?;
    Ok(BoundedBoardProjection {
        projected_ticket_count: auth.projected_ticket_count,
    })
}

fn chip_board_emit(
    _cold: &BoardProjectionColdPolicy,
    bounded: BoundedBoardProjection,
) -> Result<usize, String> {
    Ok(bounded.projected_ticket_count)
}

#[compile_chips(typed)]
fn board_projection_pipeline(
) -> impl CompositeChip<BoardProjectionColdPolicy, BoardProjectionContext, usize> {
    StaticChain::bind_chips(
        "v2.board.top_five_projection",
        "request",
        "projected",
        [
            Chip::new(
                "verify_manager_scope",
                "request",
                "authorized",
                Effect::Read,
                chip_board_auth,
            ),
            Chip::new(
                "enforce_top_five_cardinality",
                "authorized",
                "top_five_checked",
                Effect::Pure,
                chip_board_cardinality,
            ),
            Chip::new(
                "emit_goal_section",
                "top_five_checked",
                "projected",
                Effect::Pure,
                chip_board_emit,
            ),
        ],
    )
}

pub fn run_board_projection(ctx: &BoardProjectionContext) -> Result<usize, String> {
    board_projection_pipeline().run(&DEFAULT_BOARD_PROJECTION_COLD_POLICY, *ctx)
}

pub fn inspect_v2_dagpipe() -> Result<Value, String> {
    let m = ontology::model().map_err(str::to_owned)?;
    let _cli_catalog = Catalog::bind(config::COMMANDS, m).map_err(str::to_owned)?;
    let _domain_catalog = Catalog::bind(config::V2_DOMAIN_OPERATIONS, m).map_err(str::to_owned)?;
    let _ = ontology::machine_link_chip().map_err(str::to_owned)?;
    let _ = ontology::peer_binding_chip().map_err(str::to_owned)?;
    let _ = ontology::delivery_attempt_chip().map_err(str::to_owned)?;
    let _ = ontology::ticket_operation_chip().map_err(str::to_owned)?;

    let sese_graphs: Vec<Value> = compiled_v2_graphs()?
        .iter()
        .map(|g| {
            json!({
                "id": g.id,
                "version": g.version,
                "path": g.rel_path,
                "inputArc": g.input_arc,
                "outputArc": g.output_arc,
                "nodeCount": g.node_count,
            })
        })
        .collect();

    let chip_inspections = [
        crate::skeleton::cli_dispatch_pipeline().inspect(),
        terminal_admission_pipeline().inspect(),
        machine_link_connect_pipeline().inspect(),
        delivery_submit_pipeline().inspect(),
        ticket_write_pipeline().inspect(),
        board_projection_pipeline().inspect(),
    ];

    let mut execution = Map::new();
    let mut chip_graphs = Vec::with_capacity(chip_inspections.len());
    for insp in chip_inspections {
        execution.insert(insp.graph.id.clone(), json!(insp.execution));
        chip_graphs.push(json!(insp.graph));
    }

    let objects: Vec<Value> = ontology::OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = ontology::RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();

    Ok(json!({
        "scope": "zterm-v2",
        "objects": objects,
        "relations": relations,
        "catalogOperations": config::V2_DOMAIN_OPERATIONS.len(),
        "compiledSeseGraphs": sese_graphs,
        "fixedChipsExecution": execution,
        "fixedChipsGraphs": chip_graphs,
    }))
}

pub fn inspect_v2_dagpipe_json() -> Result<String, String> {
    serde_json::to_string_pretty(&inspect_v2_dagpipe()?).map_err(|e| e.to_string())
}

pub fn validate_all_v2_contracts() -> Result<String, String> {
    let val = inspect_v2_dagpipe()?;
    Ok(format!(
        "V2 AppSDK 0.1.0019 governance ok: {} objects, {} relations, {} catalog ops, {} compiled SESE graphs, {} CompositeChip chains",
        val["objects"].as_array().map_or(0, Vec::len),
        val["relations"].as_array().map_or(0, Vec::len),
        val["catalogOperations"].as_u64().unwrap_or(0),
        val["compiledSeseGraphs"].as_array().map_or(0, Vec::len),
        val["fixedChipsGraphs"].as_array().map_or(0, Vec::len),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_ontology_catalog_and_all_10_sese_graphs_compile_cleanly() {
        let inspected = inspect_v2_dagpipe().expect("inspect v2 dagpipe");
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 25);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 26);
        assert_eq!(inspected["catalogOperations"].as_u64().unwrap(), 23);
        assert_eq!(inspected["compiledSeseGraphs"].as_array().unwrap().len(), 10);
        assert_eq!(inspected["fixedChipsGraphs"].as_array().unwrap().len(), 6);

        // Execute SESE graphs end-to-end through compiled plans
        let resolved = execute_v2_sese_graph(
            "workspace.member_resolve",
            json!({ "workspaceId": "ws-1", "memberId": "mbr-1" }),
        )
        .expect("execute workspace.member_resolve");
        assert_eq!(resolved["operator"], "routing.member.resolve");

        let reports_out = execute_v2_sese_graph(
            "organization.manager_direct_reports",
            json!({ "workspaceId": "ws-1", "managerId": "mbr-mgr" }),
        )
        .expect("execute organization.manager_direct_reports");
        assert_eq!(reports_out["lastOperator"], "organization.relation.project_result");

        let assign_out = execute_v2_sese_graph(
            "organization.member_manager_assignment",
            json!({ "workspaceId": "ws-1", "memberId": "mbr-1", "managerId": "mbr-mgr" }),
        )
        .expect("execute organization.member_manager_assignment");
        assert_eq!(assign_out["lastOperator"], "organization.store.commit_assignment");
    }

    #[test]
    fn v2_fixed_chips_enforce_pre_write_cardinality_and_transitions() {
        // 1. Machine link cap (0..64)
        assert_eq!(
            run_machine_link_connect(&MachineLinkConnectContext {
                account_authorized: true,
                peer_identity_verified: true,
                next_account_link_count: ontology::MAX_ACCOUNT_MACHINE_LINKS,
            }),
            Ok(64)
        );
        assert_eq!(
            run_machine_link_connect(&MachineLinkConnectContext {
                account_authorized: true,
                peer_identity_verified: true,
                next_account_link_count: ontology::MAX_ACCOUNT_MACHINE_LINKS + 1,
            }),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );

        // 2. Board top-five cap (0..5)
        assert_eq!(
            run_board_projection(&BoardProjectionContext {
                scope_authorized: true,
                projected_ticket_count: ontology::MAX_BOARD_TOP_FIVE_TICKETS,
            }),
            Ok(5)
        );
        assert_eq!(
            run_board_projection(&BoardProjectionContext {
                scope_authorized: true,
                projected_ticket_count: ontology::MAX_BOARD_TOP_FIVE_TICKETS + 1,
            }),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );

        // 3. Delivery attempt cap (0..16) and deadline transition guard
        assert_eq!(
            run_delivery_submit(&DeliverySubmitContext {
                within_deadline: true,
                next_attempt_count: ontology::MAX_MESSAGE_DELIVERY_ATTEMPTS,
            }),
            Ok(ontology::DeliveryReceiptState::RemoteStored)
        );
        assert_eq!(
            run_delivery_submit(&DeliverySubmitContext {
                within_deadline: true,
                next_attempt_count: ontology::MAX_MESSAGE_DELIVERY_ATTEMPTS + 1,
            }),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );
        assert_eq!(
            run_delivery_submit(&DeliverySubmitContext {
                within_deadline: false,
                next_attempt_count: 1,
            }),
            Err("DELIVERY_DEADLINE_EXPIRED".to_owned())
        );

        // 4. Ticket operation reconcile requires explicit attribution evidence
        assert_eq!(
            run_ticket_write(&TicketWriteContext {
                next_goal_op_count: 1,
                initial_state: ontology::TicketOpState::Unknown,
                event: ontology::TicketOpEvent::ReconcileManualSuccess,
                has_attribution_evidence: false,
                is_state_mutation: false,
            }),
            Err("TICKET_ATTRIBUTION_EVIDENCE_REQUIRED".to_owned())
        );
        assert_eq!(
            run_ticket_write(&TicketWriteContext {
                next_goal_op_count: 1,
                initial_state: ontology::TicketOpState::Unknown,
                event: ontology::TicketOpEvent::ReconcileManualSuccess,
                has_attribution_evidence: true,
                is_state_mutation: false,
            }),
            Ok(ontology::TicketOpState::Succeeded)
        );

        // 5. Terminal admission CompositeChip<5>
        assert_eq!(
            run_terminal_admission(&TerminalAdmissionContext {
                caller_authenticated: true,
                workspace_authorized: true,
                expected_generation: 3,
                current_generation: 3,
                link_fresh_and_verified: true,
                target_matches_binding: true,
            }),
            Ok(TerminalAdmissionReceipt {
                admitted_generation: 3
            })
        );
        assert_eq!(
            run_terminal_admission(&TerminalAdmissionContext {
                caller_authenticated: true,
                workspace_authorized: true,
                expected_generation: 2,
                current_generation: 3,
                link_fresh_and_verified: true,
                target_matches_binding: true,
            }),
            Err("BINDING_GENERATION_STALE".to_owned())
        );

        // 6. Cold-Policy swap flips board & machine-link cardinality without modifying chip logic
        assert!(std::mem::size_of::<TerminalAdmissionContext>() <= 32);
        assert!(std::mem::size_of::<MachineLinkConnectContext>() <= 16);
        assert!(std::mem::size_of::<BoardProjectionContext>() <= 16);
        let strict_board_cold = BoardProjectionColdPolicy {
            max_tickets_override: Some(3),
            ..DEFAULT_BOARD_PROJECTION_COLD_POLICY
        };
        assert_eq!(
            board_projection_pipeline().run(
                &strict_board_cold,
                BoardProjectionContext {
                    scope_authorized: true,
                    projected_ticket_count: 4,
                }
            ),
            Err("ONTOLOGY_CARDINALITY_MISMATCH".to_owned())
        );
    }
}
