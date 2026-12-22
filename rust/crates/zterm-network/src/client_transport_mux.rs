// @chip:circuit-pure
//! Pure client physical transport + mux channel lifecycle chips
//! (`client_transport_mux.*`).
//!
//! Migrated from `packages/shared/src/fsm/client-transport-mux-fsm.ts`.
//! Zero IO: generation isolation, backpressure gating without reconnect,
//! enabled-op projection and atomic channel open/close evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use std::collections::BTreeMap;

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_DISCONNECTED: &str = "DISCONNECTED";
const STATE_CONNECTING: &str = "CONNECTING";
const STATE_OPEN: &str = "OPEN";
const STATE_BACKPRESSURED: &str = "BACKPRESSURED";
const STATE_CLOSING: &str = "CLOSING";

const CHANNEL_CLOSED: &str = "CLOSED";
const CHANNEL_OPENING: &str = "OPENING";
const CHANNEL_OPEN: &str = "OPEN";

const ALL_STATES: &[&str] = &[
    STATE_DISCONNECTED,
    STATE_CONNECTING,
    STATE_OPEN,
    STATE_BACKPRESSURED,
    STATE_CLOSING,
];
const DISCONNECTED_STATES: &[&str] = &[STATE_DISCONNECTED];
const OPEN_STATES: &[&str] = &[STATE_OPEN];
const CHANNEL_WRITABLE_STATES: &[&str] = &[STATE_OPEN, STATE_BACKPRESSURED];
const DISCONNECTABLE_STATES: &[&str] = &[
    STATE_CONNECTING,
    STATE_OPEN,
    STATE_BACKPRESSURED,
];
const CLOSE_TRANSPORT_STATES: &[&str] = &[
    STATE_CONNECTING,
    STATE_OPEN,
    STATE_BACKPRESSURED,
    STATE_CLOSING,
];

const OP_GUARD_NONE: u8 = 0;
const OP_GUARD_OPEN_CHANNEL: u8 = 1;
const OP_GUARD_SEND_FRAME: u8 = 2;
const OP_GUARD_CLOSE_CHANNEL: u8 = 3;

const OP_REASON_CONNECT: u8 = 0;
const OP_REASON_OPEN_CHANNEL: u8 = 1;
const OP_REASON_SEND_FRAME: u8 = 2;
const OP_REASON_CLOSE_CHANNEL: u8 = 3;
const OP_REASON_DISCONNECT: u8 = 4;

const TGUARD_NONE: u8 = 0;
const TGUARD_STALE_GENERATION: u8 = 1;
const TGUARD_CURRENT_GENERATION: u8 = 2;
const TGUARD_OPEN_START_ALLOWED: u8 = 3;
const TGUARD_OPENING_CHANNEL: u8 = 4;
const TGUARD_CHANNEL_CLOSE_ALLOWED: u8 = 5;

const ACTION_STALE_REFUSE: u8 = 1;
const ACTION_CONNECT: u8 = 2;
const ACTION_TRANSPORT_OPENED: u8 = 3;
const ACTION_BACKPRESSURE_HIGH: u8 = 4;
const ACTION_BACKPRESSURE_CLEARED: u8 = 5;
const ACTION_TRANSPORT_CLOSED: u8 = 6;
const ACTION_CHANNEL_OPEN_START: u8 = 7;
const ACTION_CHANNEL_OPEN_ACK: u8 = 8;
const ACTION_CHANNEL_OPEN_FAILED: u8 = 9;
const ACTION_CHANNEL_CLOSE: u8 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClientTransportMuxEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub guard: u8,
    pub reason: u8,
}

// @table:decisions object=ClientTransportMuxEnabledOps module=zterm_network
pub const CLIENT_TRANSPORT_MUX_ENABLED_OPS_RULES: &[ClientTransportMuxEnabledOpRule] = &[
    ClientTransportMuxEnabledOpRule { op: "connect", allowed_states: DISCONNECTED_STATES, guard: OP_GUARD_NONE, reason: OP_REASON_CONNECT },
    ClientTransportMuxEnabledOpRule { op: "openChannel", allowed_states: CHANNEL_WRITABLE_STATES, guard: OP_GUARD_OPEN_CHANNEL, reason: OP_REASON_OPEN_CHANNEL },
    ClientTransportMuxEnabledOpRule { op: "sendFrame", allowed_states: OPEN_STATES, guard: OP_GUARD_SEND_FRAME, reason: OP_REASON_SEND_FRAME },
    ClientTransportMuxEnabledOpRule { op: "closeChannel", allowed_states: ALL_STATES, guard: OP_GUARD_CLOSE_CHANNEL, reason: OP_REASON_CLOSE_CHANNEL },
    ClientTransportMuxEnabledOpRule { op: "disconnect", allowed_states: DISCONNECTABLE_STATES, guard: OP_GUARD_NONE, reason: OP_REASON_DISCONNECT },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClientTransportMuxTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub action: u8,
    pub to: &'static str,
}

// @table:decisions object=ClientTransportMuxTransitions module=zterm_network
pub const CLIENT_TRANSPORT_MUX_TRANSITION_RULES: &[ClientTransportMuxTransitionRule] = &[
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "TRANSPORT_OPENED", guard: TGUARD_STALE_GENERATION, action: ACTION_STALE_REFUSE, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "BACKPRESSURE_HIGH", guard: TGUARD_STALE_GENERATION, action: ACTION_STALE_REFUSE, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "BACKPRESSURE_CLEARED", guard: TGUARD_STALE_GENERATION, action: ACTION_STALE_REFUSE, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "TRANSPORT_CLOSED", guard: TGUARD_STALE_GENERATION, action: ACTION_STALE_REFUSE, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "CHANNEL_OPEN_ACK", guard: TGUARD_STALE_GENERATION, action: ACTION_STALE_REFUSE, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "CHANNEL_OPEN_FAILED", guard: TGUARD_STALE_GENERATION, action: ACTION_STALE_REFUSE, to: "" },
    ClientTransportMuxTransitionRule { states: DISCONNECTED_STATES, op: "CONNECT", guard: TGUARD_NONE, action: ACTION_CONNECT, to: STATE_CONNECTING },
    ClientTransportMuxTransitionRule { states: &[STATE_CONNECTING], op: "TRANSPORT_OPENED", guard: TGUARD_CURRENT_GENERATION, action: ACTION_TRANSPORT_OPENED, to: STATE_OPEN },
    ClientTransportMuxTransitionRule { states: &[STATE_OPEN], op: "BACKPRESSURE_HIGH", guard: TGUARD_CURRENT_GENERATION, action: ACTION_BACKPRESSURE_HIGH, to: STATE_BACKPRESSURED },
    ClientTransportMuxTransitionRule { states: &[STATE_BACKPRESSURED], op: "BACKPRESSURE_CLEARED", guard: TGUARD_CURRENT_GENERATION, action: ACTION_BACKPRESSURE_CLEARED, to: STATE_OPEN },
    ClientTransportMuxTransitionRule { states: CLOSE_TRANSPORT_STATES, op: "TRANSPORT_CLOSED", guard: TGUARD_CURRENT_GENERATION, action: ACTION_TRANSPORT_CLOSED, to: STATE_DISCONNECTED },
    ClientTransportMuxTransitionRule { states: CHANNEL_WRITABLE_STATES, op: "CHANNEL_OPEN_START", guard: TGUARD_OPEN_START_ALLOWED, action: ACTION_CHANNEL_OPEN_START, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "CHANNEL_OPEN_ACK", guard: TGUARD_OPENING_CHANNEL, action: ACTION_CHANNEL_OPEN_ACK, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "CHANNEL_OPEN_FAILED", guard: TGUARD_OPENING_CHANNEL, action: ACTION_CHANNEL_OPEN_FAILED, to: "" },
    ClientTransportMuxTransitionRule { states: ALL_STATES, op: "CHANNEL_CLOSE", guard: TGUARD_CHANNEL_CLOSE_ALLOWED, action: ACTION_CHANNEL_CLOSE, to: "" },
];

#[derive(Debug, Clone, Copy)]
pub struct ClientTransportMuxColdPolicy {
    pub enabled_ops: &'static [ClientTransportMuxEnabledOpRule],
    pub transitions: &'static [ClientTransportMuxTransitionRule],
}

pub const DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY: ClientTransportMuxColdPolicy =
    ClientTransportMuxColdPolicy {
        enabled_ops: CLIENT_TRANSPORT_MUX_ENABLED_OPS_RULES,
        transitions: CLIENT_TRANSPORT_MUX_TRANSITION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxMemory {
    pub transport_state: String,
    pub generation: f64,
    pub channels: BTreeMap<String, String>,
    pub entered_state_at_ms: f64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxEvalContext {
    pub now_ms: f64,
    #[serde(default)]
    pub channel_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxEnabledOpsRequest {
    pub memory: ClientTransportMuxMemory,
    pub ctx: ClientTransportMuxEvalContext,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClientTransportMuxEnabledOpsOutcome {
    pub operations: Vec<ClientTransportMuxEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub generation: Option<f64>,
    #[serde(default)]
    pub channel_id: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxTransitionRequest {
    pub memory: ClientTransportMuxMemory,
    pub event: ClientTransportMuxEventInput,
    pub ctx: ClientTransportMuxEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ClientTransportMuxTransitionFacts {
    pub memory: ClientTransportMuxMemory,
    pub event: ClientTransportMuxEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxTransitionPlan {
    pub from_transport_state: String,
    pub next_transport_state: String,
    pub event_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub should_drop_phantom_channel_id: Option<String>,
    pub should_reset_all_channels: bool,
    pub reason: String,
    pub next_memory: ClientTransportMuxMemory,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransportMuxTransitionOutcome {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<ClientTransportMuxTransitionPlan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

fn channel_id_of(event: &ClientTransportMuxEventInput) -> String {
    event.channel_id.clone().unwrap_or_default()
}

fn channel_state<'a>(
    memory: &'a ClientTransportMuxMemory,
    channel_id: Option<&String>,
) -> Option<&'a String> {
    channel_id
        .filter(|id| !id.is_empty())
        .and_then(|id| memory.channels.get(id))
}

fn channel_state_for_context<'a>(
    memory: &'a ClientTransportMuxMemory,
    ctx: &ClientTransportMuxEvalContext,
) -> Option<&'a String> {
    channel_state(memory, ctx.channel_id.as_ref())
}

fn channel_description(memory: &ClientTransportMuxMemory, ctx: &ClientTransportMuxEvalContext) -> String {
    channel_state_for_context(memory, ctx)
        .map(String::as_str)
        .unwrap_or("none")
        .to_string()
}

fn enabled_guard_ok(
    kind: u8,
    memory: &ClientTransportMuxMemory,
    ctx: &ClientTransportMuxEvalContext,
) -> bool {
    let openable = channel_state_for_context(memory, ctx)
        .map_or(true, |state| cmp::eq(state.as_str(), CHANNEL_CLOSED));
    let send_channel = ctx.channel_id.as_deref().unwrap_or("");
    let sendable = logic::or(
        cmp::eq(send_channel, ""),
        memory
            .channels
            .get(send_channel)
            .is_some_and(|state| cmp::eq(state.as_str(), CHANNEL_OPEN)),
    );
    let closeable = ctx
        .channel_id
        .as_ref()
        .is_some_and(|id| !id.is_empty())
        && channel_state(memory, ctx.channel_id.as_ref())
            .is_some_and(|state| cmp::ne(state.as_str(), CHANNEL_CLOSED));
    logic::or(
        kind == OP_GUARD_NONE,
        logic::or(
            logic::and(kind == OP_GUARD_OPEN_CHANNEL, openable),
            logic::or(
                logic::and(kind == OP_GUARD_SEND_FRAME, sendable),
                logic::and(kind == OP_GUARD_CLOSE_CHANNEL, closeable),
            ),
        ),
    )
}

fn enabled_reason(
    kind: u8,
    memory: &ClientTransportMuxMemory,
    ctx: &ClientTransportMuxEvalContext,
) -> String {
    let state = memory.transport_state.as_str();
    let channel = channel_description(memory, ctx);
    let send_reason = mux::mux2_owned(
        cmp::eq(state, STATE_BACKPRESSURED),
        "transport backpressured".to_string(),
        format!("transport={state}, channel={channel}"),
    );
    mux::mux_opt_lazy(mux::mux2_lazy((kind == OP_REASON_CONNECT), (), |_| Some( format!("already in {state}")), |_| None), |value| Some(value), || {
            mux::mux2_lazy((kind == OP_REASON_OPEN_CHANNEL), (), |_| Some( format!("cannot open channel in transport={state}, channel={channel}")), |_| None)
        })
        .or((kind == OP_REASON_SEND_FRAME).then_some(send_reason))
        .or(mux::mux2_lazy((kind == OP_REASON_CLOSE_CHANNEL), (), |_| Some( "channel not open".to_string()), |_| None))
        .or(mux::mux2_lazy((kind == OP_REASON_DISCONNECT), (), |_| Some( format!("already {state}")), |_| None))
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &ClientTransportMuxColdPolicy,
    request: ClientTransportMuxEnabledOpsRequest,
) -> Result<ClientTransportMuxEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &ClientTransportMuxColdPolicy,
    request: ClientTransportMuxEnabledOpsRequest,
) -> Result<ClientTransportMuxEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let state_allowed = rule
                .allowed_states
                .contains(&request.memory.transport_state.as_str());
            let enabled = logic::and(
                state_allowed,
                enabled_guard_ok(rule.guard, &request.memory, &request.ctx),
            );
            ClientTransportMuxEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( enabled_reason(rule.reason, &request.memory, &request.ctx)), |_| None),
            }
        })
        .collect();
    Ok(ClientTransportMuxEnabledOpsOutcome { operations })
}

#[compile_chips(typed)]
pub fn client_transport_mux_enabled_ops_chips() -> impl CompositeChip<
    ClientTransportMuxColdPolicy,
    ClientTransportMuxEnabledOpsRequest,
    ClientTransportMuxEnabledOpsOutcome,
> {
    StaticChain::bind_chips(
        "client_transport_mux.fsm_enabled_ops",
        "client_transport_mux_enabled_ops_request",
        "client_transport_mux_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_client_transport_mux_enabled_ops",
                "client_transport_mux_enabled_ops_request",
                "client_transport_mux_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_client_transport_mux_enabled_ops",
                "client_transport_mux_enabled_ops_facts",
                "client_transport_mux_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
}

fn chip_prepare_transition(
    _cold: &ClientTransportMuxColdPolicy,
    request: ClientTransportMuxTransitionRequest,
) -> Result<ClientTransportMuxTransitionFacts, String> {
    Ok(ClientTransportMuxTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn stale_generation(memory: &ClientTransportMuxMemory, event: &ClientTransportMuxEventInput) -> bool {
    event
        .generation
        .is_some_and(|generation| cmp::ne(generation, memory.generation))
}

fn current_generation(
    memory: &ClientTransportMuxMemory,
    event: &ClientTransportMuxEventInput,
) -> bool {
    event
        .generation
        .is_some_and(|generation| cmp::eq(generation, memory.generation))
}

fn opening_channel(
    memory: &ClientTransportMuxMemory,
    event: &ClientTransportMuxEventInput,
) -> bool {
    logic::and3(
        current_generation(memory, event),
        event.channel_id.is_some(),
        event
            .channel_id
            .as_ref()
            .and_then(|id| memory.channels.get(id))
            .is_some_and(|state| cmp::eq(state.as_str(), CHANNEL_OPENING)),
    )
}

fn transition_guard_ok(
    kind: u8,
    memory: &ClientTransportMuxMemory,
    event: &ClientTransportMuxEventInput,
) -> bool {
    let channel_id = channel_id_of(event);
    let open_start_allowed = memory
        .channels
        .get(&channel_id)
        .map_or(true, |state| cmp::eq(state.as_str(), CHANNEL_CLOSED));
    let channel_close_allowed = memory
        .channels
        .get(&channel_id)
        .is_some_and(|state| cmp::ne(state.as_str(), CHANNEL_CLOSED));
    logic::or(
        kind == TGUARD_NONE,
        logic::or(
            logic::and(kind == TGUARD_STALE_GENERATION, stale_generation(memory, event)),
            logic::or(
                logic::and(kind == TGUARD_CURRENT_GENERATION, current_generation(memory, event)),
                logic::or(
                    logic::and(kind == TGUARD_OPEN_START_ALLOWED, open_start_allowed),
                    logic::or(
                        logic::and(kind == TGUARD_OPENING_CHANNEL, opening_channel(memory, event)),
                        logic::and(kind == TGUARD_CHANNEL_CLOSE_ALLOWED, channel_close_allowed),
                    ),
                ),
            ),
        ),
    )
}

fn set_channel_state(
    memory: &ClientTransportMuxMemory,
    channel_id: &str,
    state: &str,
) -> ClientTransportMuxMemory {
    let mut next = memory.clone();
    next.channels.insert(channel_id.to_string(), state.to_string());
    next
}

fn remove_channel(
    memory: &ClientTransportMuxMemory,
    channel_id: &str,
) -> ClientTransportMuxMemory {
    let mut next = memory.clone();
    next.channels.remove(channel_id);
    next
}

fn generation_label(generation: Option<f64>) -> String {
    generation
        .map(|value| format!("{value}"))
        .unwrap_or("?".to_string())
}

fn reduce_transition(
    rule: &ClientTransportMuxTransitionRule,
    facts: &ClientTransportMuxTransitionFacts,
) -> ClientTransportMuxTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let event_type = event.event_type.as_str();
    let now_ms = facts.now_ms;
    let channel_id = channel_id_of(event);
    let mut next = memory.clone();
    let mut reason = String::new();
    let mut should_reset_all_channels = false;
    let mut should_drop_phantom_channel_id: Option<String> = None;
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_CONNECT), (), |_| Some( {
        next.transport_state = rule.to.to_string();
        next.generation = memory.generation + 1.0;
        next.channels.clear();
        next.entered_state_at_ms = now_ms;
        next.last_error = None;
        reason = "发起新一轮物理连接".to_string();
        should_reset_all_channels = true;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_TRANSPORT_OPENED), (), |_| Some( {
        next.transport_state = rule.to.to_string();
        next.entered_state_at_ms = now_ms;
        next.last_error = None;
        reason = "物理传输已建立".to_string();
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_BACKPRESSURE_HIGH), (), |_| Some( {
        next.transport_state = rule.to.to_string();
        next.entered_state_at_ms = now_ms;
        reason = "发送队列触及高水位，进入背压暂停下发（不重连）".to_string();
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_BACKPRESSURE_CLEARED), (), |_| Some( {
        next.transport_state = rule.to.to_string();
        next.entered_state_at_ms = now_ms;
        reason = "发送队列回落低水位，恢复发送".to_string();
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_TRANSPORT_CLOSED), (), |_| Some( {
        next.transport_state = rule.to.to_string();
        next.channels.clear();
        next.entered_state_at_ms = now_ms;
        next.last_error = event.reason.clone();
        reason = event
            .reason
            .clone()
            .filter(|text| !text.is_empty())
            .unwrap_or("物理传输已关闭，清空全部 mux channel".to_string());
        should_reset_all_channels = true;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CHANNEL_OPEN_START), (), |_| Some( {
        next = set_channel_state(memory, &channel_id, CHANNEL_OPENING);
        reason = format!("打开 mux channel {channel_id}");
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CHANNEL_OPEN_ACK), (), |_| Some( {
        next = set_channel_state(memory, &channel_id, CHANNEL_OPEN);
        reason = format!("mux channel {channel_id} 已就绪");
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CHANNEL_OPEN_FAILED), (), |_| Some( {
        next = remove_channel(memory, &channel_id);
        next.last_error = event.reason.clone();
        reason = format!(
            "mux channel {channel_id} 打开失败，原子清除注册表：{}",
            event.reason.clone().unwrap_or_default()
        );
        should_drop_phantom_channel_id =
            mux::mux2_lazy(logic::not(channel_id.is_empty()), (), |_| Some( channel_id.clone()), |_| None);
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CHANNEL_CLOSE), (), |_| Some( {
        next = remove_channel(memory, &channel_id);
        reason = format!("关闭 mux channel {channel_id}");
    }), |_| None);

    let stale = is_action(ACTION_STALE_REFUSE);
    let ok = logic::not(stale);
    let plan = mux::mux2_lazy(ok, (), |_| Some( ClientTransportMuxTransitionPlan {
        from_transport_state: memory.transport_state.clone(),
        next_transport_state: next.transport_state.clone(),
        event_type: event_type.to_string(),
        should_drop_phantom_channel_id,
        should_reset_all_channels,
        reason,
        next_memory: next,
    }), |_| None);
    ClientTransportMuxTransitionOutcome {
        ok,
        plan,
        reason: mux::mux2_lazy(stale, (), |_| Some( {
            format!(
                "stale generation {} ignored (active generation {})",
                generation_label(event.generation),
                memory.generation
            )
        }), |_| None),
    }
}

fn chip_decide_transition(
    cold: &ClientTransportMuxColdPolicy,
    facts: ClientTransportMuxTransitionFacts,
) -> Result<ClientTransportMuxTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.transport_state.as_str();
    let matched = lut::pla_unique(
        cold.transitions,
        |rule| {
            logic::and3(
                rule.states.contains(&state),
                rule.op == event_type,
                transition_guard_ok(rule.guard, &facts.memory, &facts.event),
            )
        },
        |rule| Ok(*rule),
    );
    let outcome = mux::mux_result_lazy(
        matched,
        |rule| Ok(reduce_transition(&rule, &facts)),
        |err| {
            mux::mux2_owned(
                err == "TABLE_NO_MATCH",
                Ok(ClientTransportMuxTransitionOutcome {
                    ok: false,
                    plan: None,
                    reason: Some(format!(
                        "{} invalid in {}",
                        facts.event.event_type, facts.memory.transport_state
                    )),
                }),
                Err(err),
            )
        },
    )
    .map_err(str::to_string)?;
    Ok(outcome)
}

#[compile_chips(typed)]
pub fn client_transport_mux_transition_chips() -> impl CompositeChip<
    ClientTransportMuxColdPolicy,
    ClientTransportMuxTransitionRequest,
    ClientTransportMuxTransitionOutcome,
> {
    StaticChain::bind_chips(
        "client_transport_mux.fsm_transition",
        "client_transport_mux_transition_request",
        "client_transport_mux_transition_outcome",
        [
            Chip::new(
                "prepare_client_transport_mux_transition",
                "client_transport_mux_transition_request",
                "client_transport_mux_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_client_transport_mux_transition",
                "client_transport_mux_transition_facts",
                "client_transport_mux_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(now_ms: f64) -> ClientTransportMuxMemory {
        ClientTransportMuxMemory {
            transport_state: STATE_DISCONNECTED.to_string(),
            generation: 0.0,
            channels: BTreeMap::new(),
            entered_state_at_ms: now_ms,
            last_error: None,
        }
    }

    fn event(event_type: &str) -> ClientTransportMuxEventInput {
        ClientTransportMuxEventInput {
            event_type: event_type.to_string(),
            generation: None,
            channel_id: None,
            reason: None,
        }
    }

    fn ctx(now_ms: f64, channel_id: Option<&str>) -> ClientTransportMuxEvalContext {
        ClientTransportMuxEvalContext {
            now_ms,
            channel_id: channel_id.map(str::to_string),
        }
    }

    fn run(
        memory: ClientTransportMuxMemory,
        event: ClientTransportMuxEventInput,
        ctx: ClientTransportMuxEvalContext,
    ) -> ClientTransportMuxTransitionOutcome {
        client_transport_mux_transition_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxTransitionRequest {
                    memory,
                    event,
                    ctx,
                },
            )
            .unwrap()
    }

    #[test]
    fn enabled_ops_gate_connect_open_send_close_and_disconnect() {
        let memory = initial(100.0);
        let ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: memory.clone(),
                    ctx: ctx(110.0, Some("ch-1")),
                },
            )
            .unwrap();
        let find = |entries: &ClientTransportMuxEnabledOpsOutcome, op: &str| {
            entries.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&ops, "connect").enabled);
        assert_eq!(find(&ops, "disconnect").reason.as_deref(), Some("already DISCONNECTED"));
        assert_eq!(find(&ops, "closeChannel").reason.as_deref(), Some("channel not open"));

        let mut open = memory;
        open.transport_state = STATE_OPEN.to_string();
        open.generation = 1.0;
        open.channels.insert("ch-1".to_string(), CHANNEL_OPEN.to_string());
        let open_ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: open.clone(),
                    ctx: ctx(120.0, Some("ch-1")),
                },
            )
            .unwrap();
        assert!(find(&open_ops, "sendFrame").enabled);
        assert!(find(&open_ops, "closeChannel").enabled);
        assert_eq!(
            find(&open_ops, "openChannel").reason.as_deref(),
            Some("cannot open channel in transport=OPEN, channel=OPEN")
        );

        open.transport_state = STATE_BACKPRESSURED.to_string();
        let pressured_ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: open.clone(),
                    ctx: ctx(130.0, Some("ch-1")),
                },
            )
            .unwrap();
        assert_eq!(
            find(&pressured_ops, "sendFrame").reason.as_deref(),
            Some("transport backpressured")
        );
        let new_channel_ops = client_transport_mux_enabled_ops_chips()
            .run(
                &DEFAULT_CLIENT_TRANSPORT_MUX_COLD_POLICY,
                ClientTransportMuxEnabledOpsRequest {
                    memory: open,
                    ctx: ctx(135.0, Some("ch-2")),
                },
            )
            .unwrap();
        assert!(find(&new_channel_ops, "openChannel").enabled);
    }

    #[test]
    fn enforces_generation_isolation_backpressure_and_atomic_channel_cleanup() {
        let connected = run(initial(100.0), event("CONNECT"), ctx(200.0, None));
        assert!(connected.ok);
        let plan = connected.plan.unwrap();
        assert_eq!(plan.next_transport_state, STATE_CONNECTING);
        assert!(plan.should_reset_all_channels);
        assert_eq!(plan.next_memory.generation, 1.0);

        let mut opened_event = event("TRANSPORT_OPENED");
        opened_event.generation = Some(1.0);
        let opened = run(plan.next_memory, opened_event.clone(), ctx(250.0, None));
        assert!(opened.ok);
        assert_eq!(opened.plan.as_ref().unwrap().next_transport_state, STATE_OPEN);

        let mut stale_event = event("TRANSPORT_CLOSED");
        stale_event.generation = Some(0.0);
        stale_event.reason = Some("old socket".to_string());
        let stale = run(opened.plan.unwrap().next_memory.clone(), stale_event, ctx(260.0, None));
        assert!(!stale.ok);
        assert_eq!(
            stale.reason.as_deref(),
            Some("stale generation 0 ignored (active generation 1)")
        );

        let mut start_event = event("CHANNEL_OPEN_START");
        start_event.channel_id = Some("ch-1".to_string());
        let started = run(
            run(initial(100.0), event("CONNECT"), ctx(200.0, None)).plan.unwrap().next_memory,
            {
                let mut open_event = event("TRANSPORT_OPENED");
                open_event.generation = Some(1.0);
                open_event
            },
            ctx(250.0, None),
        );
        let started_memory = started.plan.unwrap().next_memory;
        let opening = run(started_memory, start_event, ctx(300.0, Some("ch-1")));
        assert_eq!(
            opening.plan.as_ref().unwrap().next_memory.channels.get("ch-1").map(String::as_str),
            Some(CHANNEL_OPENING)
        );
        let mut fail_event = event("CHANNEL_OPEN_FAILED");
        fail_event.generation = Some(1.0);
        fail_event.channel_id = Some("ch-1".to_string());
        fail_event.reason = Some("target missing".to_string());
        let failed = run(opening.plan.unwrap().next_memory, fail_event, ctx(320.0, Some("ch-1")));
        let failed_plan = failed.plan.unwrap();
        assert_eq!(failed_plan.should_drop_phantom_channel_id.as_deref(), Some("ch-1"));
        assert!(!failed_plan.next_memory.channels.contains_key("ch-1"));
        assert_eq!(failed_plan.next_memory.last_error.as_deref(), Some("target missing"));
    }
}