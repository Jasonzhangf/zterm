// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure remote-window video render pipeline FSM, enabled-op projection and state
//! derivation chips (`video_render_pipeline.*`).
//!
//! Migrated from `packages/shared/src/fsm/video-render-pipeline-fsm.ts`.
//! Zero IO: decode-surface readiness, live focus, overview crop fallback,
//! frozen-frame placeholder and error state transitions evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

include!("generated/video_render_pipeline_tables.rs");
use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

const STATE_IDLE: &str = "IDLE";
const STATE_AWAITING_FIRST_FRAME: &str = "AWAITING_FIRST_FRAME";
const STATE_RENDERING_LIVE_FOCUS: &str = "RENDERING_LIVE_FOCUS";
const STATE_RENDERING_OVERVIEW_CROP: &str = "RENDERING_OVERVIEW_CROP";
const STATE_RENDERING_FROZEN_PLACEHOLDER: &str = "RENDERING_FROZEN_PLACEHOLDER";
const STATE_RENDER_ERROR: &str = "RENDER_ERROR";

const ALL_STATES: &[&str] = &[
    STATE_IDLE,
    STATE_AWAITING_FIRST_FRAME,
    STATE_RENDERING_LIVE_FOCUS,
    STATE_RENDERING_OVERVIEW_CROP,
    STATE_RENDERING_FROZEN_PLACEHOLDER,
    STATE_RENDER_ERROR,
];

const IDLE_STATES: &[&str] = &[STATE_IDLE];
const NON_IDLE_STATES: &[&str] = &[
    STATE_AWAITING_FIRST_FRAME,
    STATE_RENDERING_LIVE_FOCUS,
    STATE_RENDERING_OVERVIEW_CROP,
    STATE_RENDERING_FROZEN_PLACEHOLDER,
    STATE_RENDER_ERROR,
];
const LIVE_FOCUS_OP_STATES: &[&str] = &[
    STATE_RENDERING_LIVE_FOCUS,
    STATE_AWAITING_FIRST_FRAME,
];
const OVERVIEW_OP_STATES: &[&str] = &[STATE_RENDERING_OVERVIEW_CROP];
const FROZEN_OP_STATES: &[&str] = &[STATE_RENDERING_FROZEN_PLACEHOLDER];

const GUARD_NONE: u8 = 0;
const GUARD_HAS_FROZEN: u8 = 1;
const GUARD_ATTACH_HAS_FROZEN: u8 = 2;
const GUARD_ATTACH_NO_FROZEN: u8 = 3;
const GUARD_INVALID_FRAME: u8 = 4;
const GUARD_VALID_FRAME: u8 = 5;
const GUARD_RECONNECT_HAS_FROZEN: u8 = 6;
const GUARD_RECONNECT_NO_FROZEN: u8 = 7;

const REASON_LIVE_FOCUS: u8 = 0;
const REASON_OVERVIEW_CROP: u8 = 1;
const REASON_FROZEN_FRAME: u8 = 2;
const REASON_ALREADY_IDLE: u8 = 3;

const ACTION_ATTACH: u8 = 1;
const ACTION_OVERVIEW: u8 = 2;
const ACTION_DECODE_OK: u8 = 3;
const ACTION_RECONNECT: u8 = 4;
const ACTION_FAIL: u8 = 5;
const ACTION_DETACH: u8 = 6;
const ACTION_REFUSE: u8 = 7;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoRenderPipelineEnabledOpRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub guard: u8,
    pub reason: u8,
}

impl VideoRenderPipelineEnabledOpRule {
    pub const fn new(op: &'static str, allowed_states: &'static [&'static str], guard: u8, reason: u8) -> Self {
        Self { op, allowed_states, guard, reason }
    }
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoRenderPipelineTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub action: u8,
    pub to: &'static str,
    pub refusal: &'static str,
}

impl VideoRenderPipelineTransitionRule {
    pub const fn new(states: &'static [&'static str], op: &'static str, guard: u8, action: u8, to: &'static str, refusal: &'static str) -> Self {
        Self { states, op, guard, action, to, refusal }
    }
}


#[derive(Debug, Clone, Copy)]
pub struct VideoRenderPipelineColdPolicy {
    pub enabled_ops: &'static [VideoRenderPipelineEnabledOpRule],
    pub transitions: &'static [VideoRenderPipelineTransitionRule],
}

pub const DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY: VideoRenderPipelineColdPolicy =
    VideoRenderPipelineColdPolicy {
        enabled_ops: VIDEO_RENDER_PIPELINE_ENABLED_OPS_RULES,
        transitions: VIDEO_RENDER_PIPELINE_TRANSITION_RULES,
    };

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineMemory {
    pub state: String,
    pub decoded_width: f64,
    pub decoded_height: f64,
    pub presented_frames: f64,
    pub has_frozen_frame: bool,
    pub entered_state_at_ms: f64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineEnabledOpsRequest {
    pub memory: VideoRenderPipelineMemory,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineEnabledOpOutcome {
    pub op: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoRenderPipelineEnabledOpsOutcome {
    pub operations: Vec<VideoRenderPipelineEnabledOpOutcome>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineEventInput {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub has_frozen_frame: Option<bool>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub height: Option<f64>,
    #[serde(default)]
    pub presented_frames: Option<f64>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineEvalContext {
    pub now_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineTransitionRequest {
    pub memory: VideoRenderPipelineMemory,
    pub event: VideoRenderPipelineEventInput,
    pub ctx: VideoRenderPipelineEvalContext,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VideoRenderPipelineTransitionFacts {
    pub memory: VideoRenderPipelineMemory,
    pub event: VideoRenderPipelineEventInput,
    pub now_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineTransitionOutcome {
    pub memory: VideoRenderPipelineMemory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused_reason: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineDeriveStateRequest {
    pub stream_started: bool,
    pub receiver_attached: bool,
    pub stream_status: String,
    pub overview_crop_visible: bool,
    pub has_decoded_frame: bool,
    pub frozen_frame_available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRenderPipelineDeriveStateOutcome {
    pub state: String,
}

fn initial_video_render_pipeline_memory(now_ms: f64) -> VideoRenderPipelineMemory {
    VideoRenderPipelineMemory {
        state: STATE_IDLE.to_string(),
        decoded_width: 0.0,
        decoded_height: 0.0,
        presented_frames: 0.0,
        has_frozen_frame: false,
        entered_state_at_ms: now_ms,
        last_error: None,
    }
}

fn enabled_guard_ok(kind: u8, memory: &VideoRenderPipelineMemory) -> bool {
    logic::or(
        kind == GUARD_NONE,
        logic::and(kind == GUARD_HAS_FROZEN, memory.has_frozen_frame),
    )
}

fn enabled_reason(kind: u8, state: &str) -> String {
    mux::mux2_lazy((kind == REASON_LIVE_FOCUS), (), |_| Some( format!("live focus inactive in {state}")), |_| None)
        .or(mux::mux2_lazy((kind == REASON_OVERVIEW_CROP), (), |_| Some( format!("overview crop inactive in {state}")), |_| None))
        .or(mux::mux2_lazy((kind == REASON_FROZEN_FRAME), (), |_| Some( format!("frozen frame unavailable in {state}")), |_| None))
        .or(mux::mux2_lazy((kind == REASON_ALREADY_IDLE), (), |_| Some( "already IDLE".to_string()), |_| None))
        .unwrap_or_default()
}

fn chip_prepare_enabled_ops(
    _cold: &VideoRenderPipelineColdPolicy,
    request: VideoRenderPipelineEnabledOpsRequest,
) -> Result<VideoRenderPipelineEnabledOpsRequest, String> {
    Ok(request)
}

fn chip_decide_enabled_ops(
    cold: &VideoRenderPipelineColdPolicy,
    request: VideoRenderPipelineEnabledOpsRequest,
) -> Result<VideoRenderPipelineEnabledOpsOutcome, String> {
    let operations = cold
        .enabled_ops
        .iter()
        .map(|rule| {
            let allowed = rule.allowed_states.contains(&request.memory.state.as_str());
            let enabled = logic::and(allowed, enabled_guard_ok(rule.guard, &request.memory));
            VideoRenderPipelineEnabledOpOutcome {
                op: rule.op.to_string(),
                enabled,
                reason: mux::mux2_lazy(logic::not(enabled), (), |_| Some( enabled_reason(rule.reason, &request.memory.state)), |_| None),
            }
        })
        .collect();
    Ok(VideoRenderPipelineEnabledOpsOutcome { operations })
}

zterm_chips_chain!(
    pub video_render_pipeline_enabled_ops_chips, CompositeChip< VideoRenderPipelineColdPolicy, VideoRenderPipelineEnabledOpsRequest, VideoRenderPipelineEnabledOpsOutcome, >,
    chain "video_render_pipeline.fsm_enabled_ops", "video_render_pipeline_enabled_ops_request", "video_render_pipeline_enabled_ops_outcome",
    stages [
        ("prepare_video_render_pipeline_enabled_ops", "video_render_pipeline_enabled_ops_request", "video_render_pipeline_enabled_ops_facts", chip_prepare_enabled_ops),
        ("decide_video_render_pipeline_enabled_ops", "video_render_pipeline_enabled_ops_facts", "video_render_pipeline_enabled_ops_outcome", chip_decide_enabled_ops),
    ],
);

fn chip_prepare_transition(
    _cold: &VideoRenderPipelineColdPolicy,
    request: VideoRenderPipelineTransitionRequest,
) -> Result<VideoRenderPipelineTransitionFacts, String> {
    Ok(VideoRenderPipelineTransitionFacts {
        memory: request.memory,
        event: request.event,
        now_ms: request.ctx.now_ms,
    })
}

fn invalid_frame(event: &VideoRenderPipelineEventInput) -> bool {
    logic::or(
        cmp::le(event.width.unwrap_or(0.0), 0.0),
        cmp::le(event.height.unwrap_or(0.0), 0.0),
    )
}

fn transition_guard_ok(
    kind: u8,
    memory: &VideoRenderPipelineMemory,
    event: &VideoRenderPipelineEventInput,
) -> bool {
    let has_event_frozen = event.has_frozen_frame.unwrap_or(false);
    let invalid = invalid_frame(event);
    logic::or(
        kind == GUARD_NONE,
        logic::or(
            logic::and(kind == GUARD_ATTACH_HAS_FROZEN, has_event_frozen),
            logic::or(
                logic::and(kind == GUARD_ATTACH_NO_FROZEN, logic::not(has_event_frozen)),
                logic::or(
                    logic::and(kind == GUARD_INVALID_FRAME, invalid),
                    logic::or(
                        logic::and(kind == GUARD_VALID_FRAME, logic::not(invalid)),
                        logic::or(
                            logic::and(kind == GUARD_RECONNECT_HAS_FROZEN, memory.has_frozen_frame),
                            logic::and(
                                kind == GUARD_RECONNECT_NO_FROZEN,
                                logic::not(memory.has_frozen_frame),
                            ),
                        ),
                    ),
                ),
            ),
        ),
    )
}

fn reduce_transition(
    rule: &VideoRenderPipelineTransitionRule,
    facts: &VideoRenderPipelineTransitionFacts,
) -> VideoRenderPipelineTransitionOutcome {
    let memory = &facts.memory;
    let event = &facts.event;
    let now_ms = facts.now_ms;
    let mut next = memory.clone();
    let is_action = |action: u8| rule.action == action;

    let _ = mux::mux2_lazy(is_action(ACTION_ATTACH), (), |_| Some( {
        next.state = rule.to.to_string();
        next.has_frozen_frame = event.has_frozen_frame.unwrap_or(false);
        next.entered_state_at_ms = now_ms;
        next.last_error = None;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_OVERVIEW), (), |_| Some( {
        next.state = rule.to.to_string();
        next.entered_state_at_ms = now_ms;
        next.last_error = None;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_DECODE_OK), (), |_| Some( {
        let target = rule.to.to_string();
        let state_changed = cmp::ne(memory.state.as_str(), target.as_str());
        next.state = target;
        next.decoded_width = event.width.unwrap_or(0.0);
        next.decoded_height = event.height.unwrap_or(0.0);
        next.presented_frames = event.presented_frames.unwrap_or(0.0);
        next.has_frozen_frame = true;
        next.entered_state_at_ms = mux::mux2(state_changed, now_ms, memory.entered_state_at_ms);
        next.last_error = None;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_RECONNECT), (), |_| Some( {
        next.state = rule.to.to_string();
        next.entered_state_at_ms = now_ms;
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_FAIL), (), |_| Some( {
        next.state = rule.to.to_string();
        next.entered_state_at_ms = now_ms;
        next.last_error = event
            .message
            .clone()
            .or(memory.last_error.clone());
    }), |_| None);
    let _ = mux::mux2_lazy(is_action(ACTION_DETACH), (), |_| Some( {
        next = initial_video_render_pipeline_memory(now_ms);
    }), |_| None);

    let refused = is_action(ACTION_REFUSE);
    VideoRenderPipelineTransitionOutcome {
        memory: mux::mux2_owned(refused, memory.clone(), next),
        refused_reason: mux::mux2_lazy(refused, (), |_| Some( rule.refusal.to_string()), |_| None),
    }
}

fn chip_decide_transition(
    cold: &VideoRenderPipelineColdPolicy,
    facts: VideoRenderPipelineTransitionFacts,
) -> Result<VideoRenderPipelineTransitionOutcome, String> {
    let event_type = facts.event.event_type.as_str();
    let state = facts.memory.state.as_str();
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
                Ok(VideoRenderPipelineTransitionOutcome {
                    memory: facts.memory.clone(),
                    refused_reason: Some(format!(
                        "event {} refused in state {}",
                        facts.event.event_type, facts.memory.state
                    )),
                }),
                Err(err),
            )
        },
    )
    .map_err(str::to_string)?;
    Ok(outcome)
}

zterm_chips_chain!(
    pub video_render_pipeline_transition_chips, CompositeChip< VideoRenderPipelineColdPolicy, VideoRenderPipelineTransitionRequest, VideoRenderPipelineTransitionOutcome, >,
    chain "video_render_pipeline.fsm_transition", "video_render_pipeline_transition_request", "video_render_pipeline_transition_outcome",
    stages [
        ("prepare_video_render_pipeline_transition", "video_render_pipeline_transition_request", "video_render_pipeline_transition_facts", chip_prepare_transition),
        ("decide_video_render_pipeline_transition", "video_render_pipeline_transition_facts", "video_render_pipeline_transition_outcome", chip_decide_transition),
    ],
);

fn derive_render_state(request: &VideoRenderPipelineDeriveStateRequest) -> String {
    let frozen = request.frozen_frame_available;
    let stream_error = cmp::eq(request.stream_status.as_str(), "error");
    let error_state = logic::and(stream_error, logic::not(frozen));
    let idle_state = logic::and(logic::not(request.stream_started), logic::not(frozen));
    let awaiting_state = logic::and(request.stream_started, request.receiver_attached);
    mux::mux2(
        error_state,
        STATE_RENDER_ERROR,
        mux::mux2(
            idle_state,
            STATE_IDLE,
            mux::mux2(
                request.overview_crop_visible,
                STATE_RENDERING_OVERVIEW_CROP,
                mux::mux2(
                    request.has_decoded_frame,
                    STATE_RENDERING_LIVE_FOCUS,
                    mux::mux2(
                        frozen,
                        STATE_RENDERING_FROZEN_PLACEHOLDER,
                        mux::mux2(awaiting_state, STATE_AWAITING_FIRST_FRAME, STATE_IDLE),
                    ),
                ),
            ),
        ),
    )
    .to_string()
}

fn chip_prepare_derive_state(
    _cold: &VideoRenderPipelineColdPolicy,
    request: VideoRenderPipelineDeriveStateRequest,
) -> Result<VideoRenderPipelineDeriveStateRequest, String> {
    Ok(request)
}

fn chip_decide_derive_state(
    _cold: &VideoRenderPipelineColdPolicy,
    request: VideoRenderPipelineDeriveStateRequest,
) -> Result<VideoRenderPipelineDeriveStateOutcome, String> {
    Ok(VideoRenderPipelineDeriveStateOutcome {
        state: derive_render_state(&request),
    })
}

zterm_chips_chain!(
    pub video_render_pipeline_derive_state_chips, CompositeChip< VideoRenderPipelineColdPolicy, VideoRenderPipelineDeriveStateRequest, VideoRenderPipelineDeriveStateOutcome, >,
    chain "video_render_pipeline.derive_state", "video_render_pipeline_derive_state_request", "video_render_pipeline_derive_state_outcome",
    stages [
        ("prepare_video_render_pipeline_derive_state", "video_render_pipeline_derive_state_request", "video_render_pipeline_derive_state_facts", chip_prepare_derive_state),
        ("decide_video_render_pipeline_derive_state", "video_render_pipeline_derive_state_facts", "video_render_pipeline_derive_state_outcome", chip_decide_derive_state),
    ],
);

#[cfg(test)]
#[path = "video_render_pipeline_tests_test.rs"]
mod tests;
