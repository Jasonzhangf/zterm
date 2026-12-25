// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure decoupled network transport plane policy chips
//! (`network_transport_plane.*`).
//!
//! Migrated from `packages/shared/src/fsm/network-transport-plane-fsm.ts`.
//! Zero IO: separates control WebSocket, fast small-packet DataChannel, reliable
//! DataChannel and bulk media policy; derives backpressure/degraded state and
//! active lane through `pipeline_runtime` cold tables and chips exported via
//! `network_wasm`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_DISCONNECTED: &str = "DISCONNECTED";
const STATE_CONTROL_WS_ONLY: &str = "CONTROL_WS_ONLY";
const STATE_FAST_DATACHANNEL_OPEN: &str = "FAST_DATACHANNEL_OPEN";
const STATE_FAST_DATACHANNEL_BACKPRESSURED: &str = "FAST_DATACHANNEL_BACKPRESSURED";
const STATE_DEGRADED_WS_FALLBACK: &str = "DEGRADED_WS_FALLBACK";

const ALL_STATES: &[&str] = &[
    STATE_DISCONNECTED,
    STATE_CONTROL_WS_ONLY,
    STATE_FAST_DATACHANNEL_OPEN,
    STATE_FAST_DATACHANNEL_BACKPRESSURED,
    STATE_DEGRADED_WS_FALLBACK,
];

const FAST_OPEN_STATES: &[&str] = &[STATE_FAST_DATACHANNEL_OPEN];
const BACKPRESSURED_STATES: &[&str] = &[STATE_FAST_DATACHANNEL_BACKPRESSURED];
const RESETTABLE_STATES: &[&str] = &[
    STATE_CONTROL_WS_ONLY,
    STATE_FAST_DATACHANNEL_OPEN,
    STATE_FAST_DATACHANNEL_BACKPRESSURED,
    STATE_DEGRADED_WS_FALLBACK,
];

const GUARD_NONE: u8 = 0;
const GUARD_CONTROL_WS_OPEN: u8 = 1;
const GUARD_CAN_UPGRADE_TO_DC: u8 = 2;

const REASON_FAST_DC_NOT_READY: u8 = 0;
const REASON_CONTROL_WS_CLOSED: u8 = 1;
const REASON_ALREADY_ON_DC: u8 = 2;
const REASON_NOT_BACKPRESSURED: u8 = 3;
const REASON_ALREADY_DISCONNECTED: u8 = 4;

const ACTION_CONTROL_WS_OPENED: u8 = 1;
const ACTION_CONTROL_WS_CLOSED: u8 = 2;
const ACTION_FAST_DC_OPENED: u8 = 3;
const ACTION_RELIABLE_DC_OPENED: u8 = 4;
const ACTION_DC_CLOSED: u8 = 5;
const ACTION_BUFFERED_BYTES_UPDATED: u8 = 6;
const ACTION_RESET: u8 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetworkTransportPlaneEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub guard: u8,
    pub reason: u8,
}

impl NetworkTransportPlaneEnabledOpRule {
    pub const fn new(op: &'static str, allowed_states: &'static [&'static str], guard: u8, reason: u8) -> Self {
        Self { op, allowed_states, guard, reason }
    }
}

// @table:transitions object=NetworkTransportPlaneEnabledOps module=zterm_network
pub const NETWORK_TRANSPORT_PLANE_ENABLED_OPS_RULES: &[NetworkTransportPlaneEnabledOpRule] = &[
    NetworkTransportPlaneEnabledOpRule::new("sendSmallPacketFast", FAST_OPEN_STATES, GUARD_NONE, REASON_FAST_DC_NOT_READY),
    NetworkTransportPlaneEnabledOpRule::new("sendControlWs", ALL_STATES, GUARD_CONTROL_WS_OPEN, REASON_CONTROL_WS_CLOSED),
    NetworkTransportPlaneEnabledOpRule::new("upgradeToDataChannel", ALL_STATES, GUARD_CAN_UPGRADE_TO_DC, REASON_ALREADY_ON_DC),
    NetworkTransportPlaneEnabledOpRule::new("dropCoalescableMove", BACKPRESSURED_STATES, GUARD_NONE, REASON_NOT_BACKPRESSURED),
    NetworkTransportPlaneEnabledOpRule::new("resetPlane", RESETTABLE_STATES, GUARD_NONE, REASON_ALREADY_DISCONNECTED),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetworkTransportPlaneTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub action: u8,
}

impl NetworkTransportPlaneTransitionRule {
    pub const fn new(states: &'static [&'static str], op: &'static str, action: u8) -> Self {
        Self { states, op, action }
    }
}

// @table:transitions object=NetworkTransportPlaneTransitions module=zterm_network
pub const NETWORK_TRANSPORT_PLANE_TRANSITION_RULES: &[NetworkTransportPlaneTransitionRule] = &[
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "CONTROL_WS_OPENED", ACTION_CONTROL_WS_OPENED),
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "CONTROL_WS_CLOSED", ACTION_CONTROL_WS_CLOSED),
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "FAST_DC_OPENED", ACTION_FAST_DC_OPENED),
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "RELIABLE_DC_OPENED", ACTION_RELIABLE_DC_OPENED),
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "DC_CLOSED", ACTION_DC_CLOSED),
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "BUFFERED_BYTES_UPDATED", ACTION_BUFFERED_BYTES_UPDATED),
    NetworkTransportPlaneTransitionRule::new(ALL_STATES, "RESET", ACTION_RESET),
];

#[derive(Debug, Clone, Copy)]
pub struct NetworkTransportPlaneColdPolicy {
    pub enabled_ops: &'static [NetworkTransportPlaneEnabledOpRule],
    pub transitions: &'static [NetworkTransportPlaneTransitionRule],
}

pub const DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY: NetworkTransportPlaneColdPolicy =
    NetworkTransportPlaneColdPolicy {
        enabled_ops: NETWORK_TRANSPORT_PLANE_ENABLED_OPS_RULES,
        transitions: NETWORK_TRANSPORT_PLANE_TRANSITION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneMemory {
    pub state: String,
    pub control_ws_open: bool,
    pub fast_data_channel_open: bool,
    pub reliable_data_channel_open: bool,
    pub buffered_bytes: f64,
    pub high_water_bytes: f64,
    pub entered_state_at_ms: f64,
    pub last_transition_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneEnabledOpsRequest {
    pub memory: NetworkTransportPlaneMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkTransportPlaneEnabledOpsOutcome {
    pub operations: Vec<NetworkTransportPlaneEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub buffered_bytes: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneTransitionRequest {
    pub memory: NetworkTransportPlaneMemory,
    pub event: NetworkTransportPlaneEventInput,
    pub ctx: NetworkTransportPlaneEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NetworkTransportPlaneTransitionFacts {
    pub memory: NetworkTransportPlaneMemory,
    pub event: NetworkTransportPlaneEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkTransportPlaneTransitionOutcome {
    pub memory: NetworkTransportPlaneMemory,
    pub active_lane: String,
}

fn derive_plane_state(memory: &NetworkTransportPlaneMemory) -> String {
    let dc_present = logic::or(
        memory.fast_data_channel_open,
        memory.reliable_data_channel_open,
    );
    let dc_state = mux::mux2(
        logic::not(cmp::lt(memory.buffered_bytes, memory.high_water_bytes)),
        STATE_FAST_DATACHANNEL_BACKPRESSURED,
        STATE_FAST_DATACHANNEL_OPEN,
    );
    let degraded = memory
        .last_transition_reason
        .as_deref()
        .is_some_and(|reason| reason.contains("DataChannel"));
    let ws_state = mux::mux2(
        degraded,
        STATE_DEGRADED_WS_FALLBACK,
        STATE_CONTROL_WS_ONLY,
    );
    let fallback_state = mux::mux2(memory.control_ws_open, ws_state, STATE_DISCONNECTED);
    mux::mux2(dc_present, dc_state, fallback_state).to_string()
}

fn finalize_plane_memory(
    previous: &NetworkTransportPlaneMemory,
    draft: NetworkTransportPlaneMemory,
    now_ms: f64,
) -> NetworkTransportPlaneMemory {
    let next_state = derive_plane_state(&draft);
    let state_changed = cmp::ne(next_state.as_str(), previous.state.as_str());
    let entered_state_at_ms = mux::mux2(state_changed, now_ms, previous.entered_state_at_ms);
    NetworkTransportPlaneMemory {
        state: next_state,
        control_ws_open: draft.control_ws_open,
        fast_data_channel_open: draft.fast_data_channel_open,
        reliable_data_channel_open: draft.reliable_data_channel_open,
        buffered_bytes: draft.buffered_bytes,
        high_water_bytes: draft.high_water_bytes,
        entered_state_at_ms,
        last_transition_reason: draft.last_transition_reason,
    }
}

fn initial_plane_memory(now_ms: f64, high_water_bytes: f64) -> NetworkTransportPlaneMemory {
    NetworkTransportPlaneMemory {
        state: STATE_DISCONNECTED.to_string(),
        control_ws_open: false,
        fast_data_channel_open: false,
        reliable_data_channel_open: false,
        buffered_bytes: 0.0,
        high_water_bytes,
        entered_state_at_ms: now_ms,
        last_transition_reason: None,
    }
}

fn derive_active_lane(memory: &NetworkTransportPlaneMemory) -> String {
    let state_open = cmp::eq(memory.state.as_str(), STATE_FAST_DATACHANNEL_OPEN);
    let fast_ready = logic::and(state_open, memory.fast_data_channel_open);
    let reliable_ready = logic::and(state_open, memory.reliable_data_channel_open);
    let lane = mux::mux2(
        fast_ready,
        "fast-dc",
        mux::mux2(
            reliable_ready,
            "reliable-dc",
            mux::mux2(memory.control_ws_open, "control-ws", "none"),
        ),
    );
    lane.to_string()
}

fn op_guard_ok(kind: u8, memory: &NetworkTransportPlaneMemory) -> bool {
    logic::or(
        kind == GUARD_NONE,
        logic::or(
            logic::and(kind == GUARD_CONTROL_WS_OPEN, memory.control_ws_open),
            logic::and(
                kind == GUARD_CAN_UPGRADE_TO_DC,
                logic::and(memory.control_ws_open, logic::not(memory.fast_data_channel_open)),
            ),
        ),
    )
}

fn reason_for_op(kind: u8, state: &str) -> String {
    mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux2_lazy((kind == REASON_FAST_DC_NOT_READY), (), |_| Some( format!("fast DC not ready ({state})")), |_| None)
        .or(mux::mux2_lazy((kind == REASON_CONTROL_WS_CLOSED), (), |_| Some( "control WS closed".to_string()), |_| None)), |value| Some(value), || {
            mux::mux2_lazy((kind == REASON_ALREADY_ON_DC), (), |_| Some( "already on DC or control WS closed".to_string()), |_| None)
        })
        .or(mux::mux2_lazy((kind == REASON_NOT_BACKPRESSURED), (), |_| Some( "not backpressured".to_string()), |_| None)), |value| Some(value), || {
            mux::mux2_lazy((kind == REASON_ALREADY_DISCONNECTED), (), |_| Some( "already DISCONNECTED".to_string()), |_| None)
        })
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &NetworkTransportPlaneColdPolicy,
    request: NetworkTransportPlaneEnabledOpsRequest,
) -> Result<NetworkTransportPlaneEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &NetworkTransportPlaneColdPolicy,
    request: NetworkTransportPlaneEnabledOpsRequest,
) -> Result<NetworkTransportPlaneEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let allowed = rule.allowed_states.contains(&request.memory.state.as_str());
            let enabled = logic::and(allowed, op_guard_ok(rule.guard, &request.memory));
            NetworkTransportPlaneEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( reason_for_op(rule.reason, &request.memory.state)), |_| None),
            }
        })
        .collect();
    Ok(NetworkTransportPlaneEnabledOpsOutcome { operations })
}

zterm_chips_typed!(
    pub network_transport_plane_enabled_ops_chips,
    CompositeChip< NetworkTransportPlaneColdPolicy, NetworkTransportPlaneEnabledOpsRequest, NetworkTransportPlaneEnabledOpsOutcome, >,
    StaticChain::bind_chips(
        "network_transport_plane.fsm_enabled_ops",
        "network_transport_plane_enabled_ops_request",
        "network_transport_plane_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_network_transport_plane_enabled_ops",
                "network_transport_plane_enabled_ops_request",
                "network_transport_plane_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_network_transport_plane_enabled_ops",
                "network_transport_plane_enabled_ops_facts",
                "network_transport_plane_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
);

fn chip_prepare_transition(
    _cold: &NetworkTransportPlaneColdPolicy,
    request: NetworkTransportPlaneTransitionRequest,
) -> Result<NetworkTransportPlaneTransitionFacts, String> {
    Ok(NetworkTransportPlaneTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn reduce_transition(
    rule: &NetworkTransportPlaneTransitionRule,
    facts: &NetworkTransportPlaneTransitionFacts,
) -> NetworkTransportPlaneTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let now_ms = facts.now_ms;
    let mut next = memory.clone();
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_CONTROL_WS_OPENED), (), |_| Some( {
        next.control_ws_open = true;
        next.last_transition_reason = Some("控制面 WebSocket 已连接".to_string());
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_CONTROL_WS_CLOSED), (), |_| Some( {
        next.control_ws_open = false;
        next.last_transition_reason = Some("控制面 WebSocket 断开".to_string());
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_FAST_DC_OPENED), (), |_| Some( {
        next.fast_data_channel_open = true;
        next.buffered_bytes = 0.0;
        next.last_transition_reason = Some("低延迟小包 DataChannel 已就绪".to_string());
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_RELIABLE_DC_OPENED), (), |_| Some( {
        next.reliable_data_channel_open = true;
        next.last_transition_reason = Some("可靠输入 DataChannel 已就绪".to_string());
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_DC_CLOSED), (), |_| Some( {
        next.fast_data_channel_open = false;
        next.reliable_data_channel_open = false;
        next.buffered_bytes = 0.0;
        next.last_transition_reason = Some("DataChannel 已关闭，退回控制面 WS".to_string());
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_BUFFERED_BYTES_UPDATED), (), |_| Some( {
        let rounded = event
            .buffered_bytes
            .unwrap_or(memory.buffered_bytes)
            .round();
        let bytes = mux::mux2(cmp::lt(rounded, 0.0), 0.0, rounded);
        let at_or_above_high_water = logic::not(cmp::lt(bytes, memory.high_water_bytes));
        next.buffered_bytes = bytes;
        next.last_transition_reason = Some(
            mux::mux2(
                at_or_above_high_water,
                "小包通道触及 16KiB 背压水位",
                "小包通道背压解除",
            )
            .to_string(),
        );
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_RESET), (), |_| Some( {
        next = initial_plane_memory(now_ms, memory.high_water_bytes);
    }), |_| None);

    let reset = is_action(ACTION_RESET);
    let finalized = finalize_plane_memory(memory, next.clone(), now_ms);
    let memory_out = mux::mux2_owned(reset, next, finalized);
    let active_lane = derive_active_lane(&memory_out);
    NetworkTransportPlaneTransitionOutcome {
        memory: memory_out,
        active_lane,
    }
}

fn chip_decide_transition(
    cold: &NetworkTransportPlaneColdPolicy,
    facts: NetworkTransportPlaneTransitionFacts,
) -> Result<NetworkTransportPlaneTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.state.as_str();
    let matched = lut::lookup_unique(cold.transitions, |rule| {
        logic::and(rule.states.contains(&state), rule.op == event_type)
    });
    let outcome = mux::mux_result_lazy(matched
        .map(|rule| reduce_transition(rule, &facts)), |value| value, |_err| {
            let active_lane = derive_active_lane(&facts.memory);
            NetworkTransportPlaneTransitionOutcome {
                memory: facts.memory.clone(),
                active_lane,
            }
        });
    Ok(outcome)
}

zterm_chips_typed!(
    pub network_transport_plane_transition_chips,
    CompositeChip< NetworkTransportPlaneColdPolicy, NetworkTransportPlaneTransitionRequest, NetworkTransportPlaneTransitionOutcome, >,
    StaticChain::bind_chips(
        "network_transport_plane.fsm_transition",
        "network_transport_plane_transition_request",
        "network_transport_plane_transition_outcome",
        [
            Chip::new(
                "prepare_network_transport_plane_transition",
                "network_transport_plane_transition_request",
                "network_transport_plane_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_network_transport_plane_transition",
                "network_transport_plane_transition_facts",
                "network_transport_plane_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    const HIGH_WATER: f64 = 16_384.0;

    fn initial(now_ms: f64) -> NetworkTransportPlaneMemory {
        initial_plane_memory(now_ms, HIGH_WATER)
    }

    fn run(
        memory: NetworkTransportPlaneMemory,
        event: NetworkTransportPlaneEventInput,
        now_ms: f64,
    ) -> NetworkTransportPlaneTransitionOutcome {
        network_transport_plane_transition_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneTransitionRequest {
                    memory,
                    event,
                    ctx: NetworkTransportPlaneEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str, buffered_bytes: Option<f64>) -> NetworkTransportPlaneEventInput {
        NetworkTransportPlaneEventInput {
            event_type: event_type.to_string(),
            buffered_bytes,
        }
    }

    #[test]
    fn enabled_ops_track_control_ws_dc_and_backpressure() {
        let initial_memory = initial(100.0);
        let outcome = network_transport_plane_enabled_ops_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneEnabledOpsRequest { memory: initial_memory },
            )
            .unwrap();
        let find = |ops: &NetworkTransportPlaneEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert_eq!(
            find(&outcome, "sendSmallPacketFast").reason.as_deref(),
            Some("fast DC not ready (DISCONNECTED)")
        );
        assert_eq!(
            find(&outcome, "sendControlWs").reason.as_deref(),
            Some("control WS closed")
        );
        assert_eq!(find(&outcome, "resetPlane").reason.as_deref(), Some("already DISCONNECTED"));

        let mut open = initial(100.0);
        open.state = STATE_FAST_DATACHANNEL_OPEN.to_string();
        open.control_ws_open = true;
        open.fast_data_channel_open = true;
        let open_ops = network_transport_plane_enabled_ops_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneEnabledOpsRequest { memory: open },
            )
            .unwrap();
        assert!(find(&open_ops, "sendSmallPacketFast").enabled);
        assert!(find(&open_ops, "sendControlWs").enabled);
        assert_eq!(
            find(&open_ops, "upgradeToDataChannel").reason.as_deref(),
            Some("already on DC or control WS closed")
        );
    }

    #[test]
    fn derives_open_backpressured_degraded_and_reset_plane_states() {
        let ws = run(initial(100.0), event("CONTROL_WS_OPENED", None), 200.0);
        assert_eq!(ws.memory.state, STATE_CONTROL_WS_ONLY);
        assert_eq!(ws.active_lane, "control-ws");
        assert_eq!(ws.memory.entered_state_at_ms, 200.0);

        let fast = run(ws.memory.clone(), event("FAST_DC_OPENED", None), 300.0);
        assert_eq!(fast.memory.state, STATE_FAST_DATACHANNEL_OPEN);
        assert_eq!(fast.memory.buffered_bytes, 0.0);
        assert_eq!(fast.active_lane, "fast-dc");

        let pressured = run(
            fast.memory.clone(),
            event("BUFFERED_BYTES_UPDATED", Some(16_384.0)),
            400.0,
        );
        assert_eq!(pressured.memory.state, STATE_FAST_DATACHANNEL_BACKPRESSURED);
        assert_eq!(
            pressured.memory.last_transition_reason.as_deref(),
            Some("小包通道触及 16KiB 背压水位")
        );
        assert_eq!(pressured.active_lane, "control-ws");

        let cleared = run(
            pressured.memory.clone(),
            event("BUFFERED_BYTES_UPDATED", Some(-50.0)),
            500.0,
        );
        assert_eq!(cleared.memory.state, STATE_FAST_DATACHANNEL_OPEN);
        assert_eq!(cleared.memory.buffered_bytes, 0.0);
        assert_eq!(
            cleared.memory.last_transition_reason.as_deref(),
            Some("小包通道背压解除")
        );

        let closed_dc = run(cleared.memory.clone(), event("DC_CLOSED", None), 600.0);
        assert_eq!(closed_dc.memory.state, STATE_DEGRADED_WS_FALLBACK);
        assert_eq!(closed_dc.active_lane, "control-ws");
        assert_eq!(closed_dc.memory.fast_data_channel_open, false);

        let reset = run(closed_dc.memory.clone(), event("RESET", None), 700.0);
        assert_eq!(reset.memory.state, STATE_DISCONNECTED);
        assert_eq!(reset.memory.high_water_bytes, HIGH_WATER);
        assert_eq!(reset.memory.entered_state_at_ms, 700.0);
        assert_eq!(reset.memory.last_transition_reason, None);
        assert_eq!(reset.active_lane, "none");
    }

    #[test]
    fn reliable_dc_projects_reliable_lane_and_unknown_event_preserves_memory() {
        let ws = run(initial(100.0), event("CONTROL_WS_OPENED", None), 200.0);
        let reliable = run(ws.memory.clone(), event("RELIABLE_DC_OPENED", None), 300.0);
        assert_eq!(reliable.memory.state, STATE_FAST_DATACHANNEL_OPEN);
        assert_eq!(reliable.active_lane, "reliable-dc");

        let mut reliable_only = reliable.memory.clone();
        reliable_only.fast_data_channel_open = false;
        reliable_only.state = STATE_FAST_DATACHANNEL_OPEN.to_string();
        let ensured = network_transport_plane_transition_chips()
            .run(
                &DEFAULT_NETWORK_TRANSPORT_PLANE_COLD_POLICY,
                NetworkTransportPlaneTransitionRequest {
                    memory: reliable_only.clone(),
                    event: event("BUFFERED_BYTES_UPDATED", Some(1.0)),
                    ctx: NetworkTransportPlaneEvalContext { now_ms: 400.0 },
                },
            )
            .unwrap();
        assert_eq!(ensured.active_lane, "reliable-dc");

        let unknown = run(ws.memory.clone(), event("UNKNOWN_PLANE_EVENT", None), 500.0);
        assert_eq!(unknown.memory, ws.memory);
        assert_eq!(unknown.active_lane, "control-ws");
    }
}
