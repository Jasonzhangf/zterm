// @chip:circuit-pure
//! Pure remote-window stream lifecycle FSM (`window.stream_*`).
//!
//! Migrated from `packages/shared/src/fsm/remote-window-stream-fsm.ts`.
//! Zero IO: enabled-operation projection, guarded transition evaluation, memory
//! reduction and legacy phase mapping evaluate through `pipeline_runtime` cold
//! tables and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{logic, lut};
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

const NON_STOPPING_STATES: &[&str] = &[
    "IDLE",
    "LOADING_TARGETS",
    "CONNECTING",
    "AWAITING_FIRST_FRAME",
    "STREAMING",
    "SWITCHING_TARGET",
    "OCCUPIED",
    "ERROR",
];

const ACTIVE_STOPPABLE_STATES: &[&str] = &[
    "LOADING_TARGETS",
    "CONNECTING",
    "AWAITING_FIRST_FRAME",
    "STREAMING",
    "SWITCHING_TARGET",
    "OCCUPIED",
    "ERROR",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub requires_target: bool,
    pub requires_unoccupied: bool,
    pub reason_code: u8,
}

// @table:decisions object=RemoteWindowStreamEnabledOps module=zterm_network
pub const STREAM_ENABLED_OP_RULES: &[StreamEnabledOpRule] = &[
    StreamEnabledOpRule { op: "loadTargets", allowed_states: NON_STOPPING_STATES, requires_target: false, requires_unoccupied: false, reason_code: 0 },
    StreamEnabledOpRule { op: "startStream", allowed_states: &["IDLE", "LOADING_TARGETS", "ERROR"], requires_target: true, requires_unoccupied: false, reason_code: 1 },
    StreamEnabledOpRule { op: "switchTarget", allowed_states: &["STREAMING", "AWAITING_FIRST_FRAME", "CONNECTING", "OCCUPIED"], requires_target: true, requires_unoccupied: false, reason_code: 2 },
    StreamEnabledOpRule { op: "takeover", allowed_states: &["OCCUPIED"], requires_target: true, requires_unoccupied: false, reason_code: 3 },
    StreamEnabledOpRule { op: "stopStream", allowed_states: ACTIVE_STOPPABLE_STATES, requires_target: false, requires_unoccupied: false, reason_code: 4 },
    StreamEnabledOpRule { op: "confirmCleanup", allowed_states: &["STOPPING", "CLEANUP_PENDING"], requires_target: false, requires_unoccupied: false, reason_code: 5 },
    StreamEnabledOpRule { op: "retry", allowed_states: &["CONNECTING", "AWAITING_FIRST_FRAME", "SWITCHING_TARGET", "STOPPING", "CLEANUP_PENDING", "ERROR"], requires_target: true, requires_unoccupied: true, reason_code: 6 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub to: &'static str,
    pub emit: u8,
}

// Guard codes: 0 '-', 1 hasTarget, 2 ordinary_and_hasTarget, 3 takeover_and_hasTarget,
// 4 hasTarget_and_unoccupied, 5 awaitCleanup, 6 immediate.
// Emit codes: 0 catalog_loading, 1 catalog_ready, 2 takeover_requested, 3 offer_sent,
// 4 target_switching, 5 rtc_negotiated, 6 video_live, 7 occupied_notice, 8 stream_failed,
// 9 stop_resources, 10 cleanup_resources, 11 retry_offer.
// @table:decisions object=RemoteWindowStreamTransitions module=zterm_network
pub const STREAM_TRANSITION_RULES: &[StreamTransitionRule] = &[
    StreamTransitionRule { states: NON_STOPPING_STATES, op: "LOAD_TARGETS", guard: 0, to: "LOADING_TARGETS", emit: 0 },
    StreamTransitionRule { states: &["LOADING_TARGETS"], op: "TARGETS_LOADED", guard: 0, to: "IDLE", emit: 1 },
    StreamTransitionRule { states: &["OCCUPIED"], op: "START_STREAM", guard: 3, to: "CONNECTING", emit: 2 },
    StreamTransitionRule { states: &["IDLE", "LOADING_TARGETS", "ERROR"], op: "START_STREAM", guard: 2, to: "CONNECTING", emit: 3 },
    StreamTransitionRule { states: &["STREAMING", "AWAITING_FIRST_FRAME", "CONNECTING", "OCCUPIED"], op: "SWITCH_TARGET", guard: 1, to: "SWITCHING_TARGET", emit: 4 },
    StreamTransitionRule { states: &["CONNECTING", "SWITCHING_TARGET"], op: "OFFER_ACCEPTED", guard: 0, to: "AWAITING_FIRST_FRAME", emit: 5 },
    StreamTransitionRule { states: &["CONNECTING", "AWAITING_FIRST_FRAME", "SWITCHING_TARGET"], op: "FIRST_FRAME_RENDERED", guard: 0, to: "STREAMING", emit: 6 },
    StreamTransitionRule { states: &["LOADING_TARGETS", "CONNECTING", "AWAITING_FIRST_FRAME", "STREAMING", "SWITCHING_TARGET", "OCCUPIED", "ERROR"], op: "STREAM_OCCUPIED", guard: 0, to: "OCCUPIED", emit: 7 },
    StreamTransitionRule { states: &["LOADING_TARGETS", "CONNECTING", "AWAITING_FIRST_FRAME", "STREAMING", "SWITCHING_TARGET", "OCCUPIED", "ERROR"], op: "STREAM_ERROR", guard: 0, to: "ERROR", emit: 8 },
    StreamTransitionRule { states: ACTIVE_STOPPABLE_STATES, op: "STOP_REQUESTED", guard: 5, to: "CLEANUP_PENDING", emit: 9 },
    StreamTransitionRule { states: ACTIVE_STOPPABLE_STATES, op: "STOP_REQUESTED", guard: 6, to: "IDLE", emit: 9 },
    StreamTransitionRule { states: &["STOPPING", "CLEANUP_PENDING"], op: "CLEANUP_CONFIRMED", guard: 0, to: "IDLE", emit: 10 },
    StreamTransitionRule { states: &["STOPPING", "CLEANUP_PENDING"], op: "CLEANUP_TIMEOUT", guard: 0, to: "IDLE", emit: 10 },
    StreamTransitionRule { states: &["CONNECTING", "AWAITING_FIRST_FRAME", "SWITCHING_TARGET", "STOPPING", "CLEANUP_PENDING", "ERROR"], op: "RETRY", guard: 4, to: "CONNECTING", emit: 11 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LegacyPhaseRule {
    pub state: &'static str,
    pub phase: &'static str,
}

// @table:decisions object=RemoteWindowStreamLegacyPhase module=zterm_network
pub const LEGACY_PHASE_RULES: &[LegacyPhaseRule] = &[
    LegacyPhaseRule { state: "IDLE", phase: "idle" },
    LegacyPhaseRule { state: "LOADING_TARGETS", phase: "loading-targets" },
    LegacyPhaseRule { state: "CONNECTING", phase: "connecting" },
    LegacyPhaseRule { state: "AWAITING_FIRST_FRAME", phase: "connecting" },
    LegacyPhaseRule { state: "SWITCHING_TARGET", phase: "connecting" },
    LegacyPhaseRule { state: "STREAMING", phase: "streaming" },
    LegacyPhaseRule { state: "STOPPING", phase: "stopping" },
    LegacyPhaseRule { state: "CLEANUP_PENDING", phase: "cleanup-pending" },
    LegacyPhaseRule { state: "OCCUPIED", phase: "error" },
    LegacyPhaseRule { state: "ERROR", phase: "error" },
];

#[derive(Debug, Clone, Copy)]
pub struct RemoteWindowStreamColdPolicy {
    pub enabled_ops: &'static [StreamEnabledOpRule],
    pub transitions: &'static [StreamTransitionRule],
    pub legacy_phases: &'static [LegacyPhaseRule],
}

pub const DEFAULT_REMOTE_WINDOW_STREAM_COLD_POLICY: RemoteWindowStreamColdPolicy =
    RemoteWindowStreamColdPolicy {
        enabled_ops: STREAM_ENABLED_OP_RULES,
        transitions: STREAM_TRANSITION_RULES,
        legacy_phases: LEGACY_PHASE_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamMemory {
    pub state: String,
    pub active_target_id: Option<String>,
    pub stream_id: Option<String>,
    pub entered_state_at_ms: f64,
    pub occupied_by_other: bool,
    pub error_message: Option<String>,
    pub last_transition_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamEnabledOpsRequest {
    pub memory: StreamMemory,
    pub has_target: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StreamEnabledOpsOutcome {
    pub operations: Vec<StreamEnabledOpOutcome>,
}

fn reason_for_op(code: u8, memory: &StreamMemory, has_target: bool) -> String {
    let load_targets = format!("cleanup in progress ({})", memory.state);
    let start_no_target = "no target selected".to_string();
    let start_state = format!("cannot start in {}", memory.state);
    let switch_reason = format!("cannot switch target in {}", memory.state);
    let takeover_reason = format!("not occupied ({})", memory.state);
    let stop_reason = format!("cannot stop in {}", memory.state);
    let cleanup_reason = format!("not awaiting cleanup ({})", memory.state);
    let occupied_reason = "stream occupied by another device; requires explicit takeover".to_string();
    let retry_reason = format!("cannot retry in {}", memory.state);
    (code == 0)
        .then_some(load_targets)
        .or(mux::mux2_lazy((code == 1), (), |_| Some( (!has_target).then_some(start_no_target).unwrap_or(start_state)), |_| None))
        .or((code == 2).then_some(switch_reason))
        .or((code == 3).then_some(takeover_reason))
        .or((code == 4).then_some(stop_reason))
        .or((code == 5).then_some(cleanup_reason))
        .or(mux::mux2_lazy((code == 6), (), |_| Some( memory.occupied_by_other.then_some(occupied_reason).unwrap_or(retry_reason)), |_| None))
        .unwrap_or_default()
}

fn chip_decide_enabled_ops(
    cold: &RemoteWindowStreamColdPolicy,
    request: StreamEnabledOpsRequest,
) -> Result<StreamEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let state_allowed = rule.allowed_states.contains(&request.memory.state.as_str());
            let target_ok = logic::or(!rule.requires_target, request.has_target);
            let unoccupied_ok = logic::or(!rule.requires_unoccupied, !request.memory.occupied_by_other);
            let enabled = state_allowed && target_ok && unoccupied_ok;
            StreamEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy((!enabled), (), |_| Some( reason_for_op(rule.reason_code, &request.memory, request.has_target)), |_| None),
            }
        })
        .collect();
    Ok(StreamEnabledOpsOutcome { operations })
}

fn chip_prepare_enabled_ops(
    _cold: &RemoteWindowStreamColdPolicy,
    request: StreamEnabledOpsRequest,
) -> Result<StreamEnabledOpsRequest, String> {
    Ok(request)
}

#[compile_chips(typed)]
pub fn stream_enabled_ops_chips() -> impl CompositeChip<
    RemoteWindowStreamColdPolicy,
    StreamEnabledOpsRequest,
    StreamEnabledOpsOutcome,
> {
    StaticChain::bind_chips(
        "window.stream_fsm_enabled_ops",
        "stream_enabled_ops_request",
        "stream_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_stream_enabled_ops",
                "stream_enabled_ops_request",
                "stream_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_stream_enabled_ops",
                "stream_enabled_ops_facts",
                "stream_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub target_id: Option<String>,
    #[serde(default)]
    pub stream_id: Option<String>,
    #[serde(default)]
    pub takeover: Option<bool>,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub await_cleanup: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamTransitionRequest {
    pub memory: StreamMemory,
    pub event: StreamEventInput,
    pub ctx: StreamTransitionContext,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamTransitionContext {
    pub now_ms: f64,
    pub has_target: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StreamTransitionFacts {
    pub memory: StreamMemory,
    pub event: StreamEventInput,
    pub now_ms: f64,
    pub has_target: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamTransitionOutcome {
    pub ok: bool,
    pub refusal_reason: Option<String>,
    pub next_memory: Option<StreamMemory>,
    pub reason: String,
    pub should_finalize_resources: bool,
}

fn chip_prepare_stream_transition(
    _cold: &RemoteWindowStreamColdPolicy,
    request: StreamTransitionRequest,
) -> Result<StreamTransitionFacts, String> {
    Ok(StreamTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
        has_target: request.ctx.has_target,
    })
}

fn chip_decide_stream_transition(
    cold: &RemoteWindowStreamColdPolicy,
    facts: StreamTransitionFacts,
) -> Result<StreamTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let takeover = facts.event.takeover.unwrap_or(false);
    let await_cleanup = facts.event.await_cleanup.unwrap_or(false);
    let matching = cold.transitions.iter().find(|rule| {
        let state_ok = rule.states.contains(&facts.memory.state.as_str());
        let op_ok = rule.op == event_type;
        let guard_ok = (rule.guard == 0)
            || (rule.guard == 1 && facts.has_target)
            || (rule.guard == 2 && event_type == "START_STREAM" && !takeover && facts.has_target)
            || (rule.guard == 3 && event_type == "START_STREAM" && takeover && facts.has_target)
            || (rule.guard == 4 && facts.has_target && !facts.memory.occupied_by_other)
            || (rule.guard == 5 && event_type == "STOP_REQUESTED" && await_cleanup)
            || (rule.guard == 6 && event_type == "STOP_REQUESTED" && !await_cleanup);
        state_ok && op_ok && guard_ok
    });
    let refusal_reason = format!("{event_type} invalid in {}", facts.memory.state);
    let outcome = matching.map(|rule| {
        let to = rule.to.to_string();
        let start_target = facts.event.target_id.clone();
        let start_stream = facts.event.stream_id.clone();
        let stop_reason = mux::mux2_lazy(await_cleanup, (), |_| "等待远端确认释放串流资源".to_string(), |_| "立即停止串流并回收资源".to_string());
        let cleanup_reason = mux::mux2_lazy((event_type == "CLEANUP_CONFIRMED"), (), |_| "远端已确认释放资源".to_string(), |_| "清理确认超时，强制收口回 IDLE".to_string());
        let failure_message = facts
            .event
            .message
            .clone()
            .unwrap_or("stream error".to_string());
        let reason = mux::mux2_lazy((rule.emit == 0), (), |_| Some( "加载可串流窗口列表".to_string()), |_| None);
        let reason = reason.or(mux::mux2_lazy((rule.emit == 1), (), |_| Some( "窗口列表加载完成".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 2), (), |_| Some( "强制接管并重建串流".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 3), (), |_| Some( "开始建立远程窗口串流".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 4), (), |_| Some( "切换远程窗口目标".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 5), (), |_| Some( "信令协商完成，等待首帧视频".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 6), (), |_| Some( "首帧已渲染，进入稳定串流".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 7), (), |_| Some( "目标被其他设备占用，停止自动重试并等待用户决定是否接管".to_string()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 8), (), |_| Some( failure_message.clone()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 9), (), |_| Some( stop_reason.clone()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 10), (), |_| Some( cleanup_reason.clone()), |_| None));
        let reason = reason.or(mux::mux2_lazy((rule.emit == 11), (), |_| Some( "从错误态重新建立串流".to_string()), |_| None)).unwrap_or_default();
        let mut next = facts.memory.clone();
        next.state = to.clone();
        next.entered_state_at_ms = facts.now_ms;
        let is_start = logic::or(rule.emit == 2, rule.emit == 3);
        let _ = mux::mux2_lazy(is_start, (), |_| Some( {
            next.active_target_id = start_target.clone();
            next.stream_id = start_stream.clone();
        }), |_| None);
        let _ = mux::mux2_lazy((rule.emit == 4), (), |_| Some( {
            next.active_target_id = start_target.clone();
            next.stream_id = start_stream.clone();
        }), |_| None);
        let _ = mux::mux2_lazy((rule.emit == 11), (), |_| Some( {
            next.active_target_id = start_target.clone();
            next.stream_id = start_stream.clone();
        }), |_| None);
        let _ = mux::mux2_lazy(logic::or(logic::or(rule.emit == 2, logic::or(rule.emit == 3, logic::or(rule.emit == 4, rule.emit == 6))), logic::or(rule.emit == 11, logic::or(rule.emit == 8, logic::or(rule.emit == 9, rule.emit == 10)))), (), |_| Some( next.occupied_by_other = false), |_| None)
            .or(mux::mux2_lazy((rule.emit == 7), (), |_| Some( next.occupied_by_other = true), |_| None));
        let _ = mux::mux2_lazy(logic::or(rule.emit == 7, rule.emit == 8), (), |_| Some( next.stream_id = None), |_| None);
        let _ = mux::mux2_lazy((rule.emit == 9), (), |_| Some( {
                next.stream_id = mux::mux2_lazy((to != "IDLE"), (), |_| Some( next.stream_id.clone()), |_| None).flatten();
            }), |_| None);
        let _ = mux::mux2_lazy((rule.emit == 10), (), |_| Some( next.stream_id = None), |_| None);
        let _ = mux::mux2_lazy(logic::or(logic::or(rule.emit == 2, logic::or(rule.emit == 3, rule.emit == 4)), logic::or(rule.emit == 6, rule.emit == 11)), (), |_| Some( next.error_message = None), |_| None);
        let _ = mux::mux2_lazy(logic::or(logic::or(rule.emit == 0, rule.emit == 2), logic::or(logic::or(rule.emit == 3, rule.emit == 9), rule.emit == 10)), (), |_| Some( next.error_message = None), |_| None);
        let _ = mux::mux2_lazy((rule.emit == 7), (), |_| Some( {
            next.error_message = Some(
                facts
                    .event
                    .message
                    .clone()
                    .filter(|message| !message.is_empty())
                    .unwrap_or("当前窗口正在被其他设备串流".to_string()),
            );
        }), |_| None);
        let _ = mux::mux2_lazy((rule.emit == 8), (), |_| Some( next.error_message = Some(failure_message.clone())), |_| None);
        next.last_transition_reason = Some(reason.clone());
        StreamTransitionOutcome {
            ok: true,
            refusal_reason: None,
            next_memory: Some(next),
            reason,
            should_finalize_resources: logic::or(rule.emit == 7, logic::or(rule.emit == 8, logic::or(rule.emit == 9, rule.emit == 10))),
        }
    });
    Ok(outcome.unwrap_or(StreamTransitionOutcome {
        ok: false,
        refusal_reason: Some(refusal_reason),
        next_memory: None,
        reason: String::new(),
        should_finalize_resources: false,
    }))
}

#[compile_chips(typed)]
pub fn stream_transition_chips() -> impl CompositeChip<
    RemoteWindowStreamColdPolicy,
    StreamTransitionRequest,
    StreamTransitionOutcome,
> {
    StaticChain::bind_chips(
        "window.stream_fsm_transition",
        "stream_transition_request",
        "stream_transition_outcome",
        [
            Chip::new(
                "prepare_stream_transition",
                "stream_transition_request",
                "stream_transition_facts",
                Effect::Pure,
                chip_prepare_stream_transition,
            ),
            Chip::new(
                "decide_stream_transition",
                "stream_transition_facts",
                "stream_transition_outcome",
                Effect::Pure,
                chip_decide_stream_transition,
            ),
        ],
    )
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyPhaseRequest {
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegacyPhaseOutcome {
    pub phase: String,
}

fn chip_prepare_legacy_phase(
    _cold: &RemoteWindowStreamColdPolicy,
    request: LegacyPhaseRequest,
) -> Result<String, String> {
    Ok(request.state)
}

fn chip_decide_legacy_phase(
    cold: &RemoteWindowStreamColdPolicy,
    state: String,
) -> Result<LegacyPhaseOutcome, String> {
    let phase = lut::ordered_rule_decide(
        cold.legacy_phases,
        |rule| rule.state == state,
        |rule| Ok(rule.phase.to_string()),
        "error".to_string(),
    )
    .unwrap_or("error".to_string());
    Ok(LegacyPhaseOutcome { phase })
}

#[compile_chips(typed)]
pub fn stream_legacy_phase_chips() -> impl CompositeChip<
    RemoteWindowStreamColdPolicy,
    LegacyPhaseRequest,
    LegacyPhaseOutcome,
> {
    StaticChain::bind_chips(
        "window.stream_legacy_phase",
        "legacy_phase_request",
        "legacy_phase_outcome",
        [
            Chip::new(
                "prepare_legacy_phase",
                "legacy_phase_request",
                "legacy_phase_state",
                Effect::Pure,
                chip_prepare_legacy_phase,
            ),
            Chip::new(
                "decide_legacy_phase",
                "legacy_phase_state",
                "legacy_phase_outcome",
                Effect::Pure,
                chip_decide_legacy_phase,
            ),
        ],
    )
}