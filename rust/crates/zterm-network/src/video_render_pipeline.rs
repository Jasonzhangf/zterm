// @chip:circuit-pure
//! Pure remote-window video render pipeline FSM, enabled-op projection and state
//! derivation chips (`video_render_pipeline.*`).
//!
//! Migrated from `packages/shared/src/fsm/video-render-pipeline-fsm.ts`.
//! Zero IO: decode-surface readiness, live focus, overview crop fallback,
//! frozen-frame placeholder and error state transitions evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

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

// @table:decisions object=VideoRenderPipelineEnabledOps module=zterm_network
pub const VIDEO_RENDER_PIPELINE_ENABLED_OPS_RULES: &[VideoRenderPipelineEnabledOpRule] = &[
    VideoRenderPipelineEnabledOpRule { op: "paintLiveFocus", allowed_states: LIVE_FOCUS_OP_STATES, guard: GUARD_NONE, reason: REASON_LIVE_FOCUS },
    VideoRenderPipelineEnabledOpRule { op: "paintOverviewCrop", allowed_states: OVERVIEW_OP_STATES, guard: GUARD_NONE, reason: REASON_OVERVIEW_CROP },
    VideoRenderPipelineEnabledOpRule { op: "showFrozenPlaceholder", allowed_states: FROZEN_OP_STATES, guard: GUARD_HAS_FROZEN, reason: REASON_FROZEN_FRAME },
    VideoRenderPipelineEnabledOpRule { op: "clearSurface", allowed_states: NON_IDLE_STATES, guard: GUARD_NONE, reason: REASON_ALREADY_IDLE },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoRenderPipelineTransitionRule {
    pub states: &'static [&'static str],
    pub op: &'static str,
    pub guard: u8,
    pub action: u8,
    pub to: &'static str,
    pub refusal: &'static str,
}

// @table:decisions object=VideoRenderPipelineTransitions module=zterm_network
pub const VIDEO_RENDER_PIPELINE_TRANSITION_RULES: &[VideoRenderPipelineTransitionRule] = &[
    VideoRenderPipelineTransitionRule { states: ALL_STATES, op: "ATTACH_STREAM", guard: GUARD_ATTACH_HAS_FROZEN, action: ACTION_ATTACH, to: STATE_RENDERING_FROZEN_PLACEHOLDER, refusal: "" },
    VideoRenderPipelineTransitionRule { states: ALL_STATES, op: "ATTACH_STREAM", guard: GUARD_ATTACH_NO_FROZEN, action: ACTION_ATTACH, to: STATE_AWAITING_FIRST_FRAME, refusal: "" },
    VideoRenderPipelineTransitionRule { states: NON_IDLE_STATES, op: "ENTER_OVERVIEW_CROP", guard: GUARD_NONE, action: ACTION_OVERVIEW, to: STATE_RENDERING_OVERVIEW_CROP, refusal: "" },
    VideoRenderPipelineTransitionRule { states: IDLE_STATES, op: "ENTER_OVERVIEW_CROP", guard: GUARD_NONE, action: ACTION_REFUSE, to: STATE_IDLE, refusal: "cannot enter overview crop in IDLE" },
    VideoRenderPipelineTransitionRule { states: IDLE_STATES, op: "LIVE_FRAME_DECODED", guard: GUARD_NONE, action: ACTION_REFUSE, to: STATE_IDLE, refusal: "ignore decoded frame in IDLE" },
    VideoRenderPipelineTransitionRule { states: NON_IDLE_STATES, op: "LIVE_FRAME_DECODED", guard: GUARD_INVALID_FRAME, action: ACTION_REFUSE, to: "", refusal: "invalid decoded frame dimensions" },
    VideoRenderPipelineTransitionRule { states: NON_IDLE_STATES, op: "LIVE_FRAME_DECODED", guard: GUARD_VALID_FRAME, action: ACTION_DECODE_OK, to: STATE_RENDERING_LIVE_FOCUS, refusal: "" },
    VideoRenderPipelineTransitionRule { states: IDLE_STATES, op: "STREAM_RECONNECTING", guard: GUARD_NONE, action: ACTION_REFUSE, to: STATE_IDLE, refusal: "already IDLE" },
    VideoRenderPipelineTransitionRule { states: NON_IDLE_STATES, op: "STREAM_RECONNECTING", guard: GUARD_RECONNECT_HAS_FROZEN, action: ACTION_RECONNECT, to: STATE_RENDERING_FROZEN_PLACEHOLDER, refusal: "" },
    VideoRenderPipelineTransitionRule { states: NON_IDLE_STATES, op: "STREAM_RECONNECTING", guard: GUARD_RECONNECT_NO_FROZEN, action: ACTION_RECONNECT, to: STATE_AWAITING_FIRST_FRAME, refusal: "" },
    VideoRenderPipelineTransitionRule { states: ALL_STATES, op: "RENDER_FAILED", guard: GUARD_NONE, action: ACTION_FAIL, to: STATE_RENDER_ERROR, refusal: "" },
    VideoRenderPipelineTransitionRule { states: ALL_STATES, op: "DETACH_STREAM", guard: GUARD_NONE, action: ACTION_DETACH, to: STATE_IDLE, refusal: "" },
];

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

#[compile_chips(typed)]
pub fn video_render_pipeline_enabled_ops_chips() -> impl CompositeChip<
    VideoRenderPipelineColdPolicy,
    VideoRenderPipelineEnabledOpsRequest,
    VideoRenderPipelineEnabledOpsOutcome,
> {
    StaticChain::bind_chips(
        "video_render_pipeline.fsm_enabled_ops",
        "video_render_pipeline_enabled_ops_request",
        "video_render_pipeline_enabled_ops_outcome",
        [
            Chip::new(
                "prepare_video_render_pipeline_enabled_ops",
                "video_render_pipeline_enabled_ops_request",
                "video_render_pipeline_enabled_ops_facts",
                Effect::Pure,
                chip_prepare_enabled_ops,
            ),
            Chip::new(
                "decide_video_render_pipeline_enabled_ops",
                "video_render_pipeline_enabled_ops_facts",
                "video_render_pipeline_enabled_ops_outcome",
                Effect::Pure,
                chip_decide_enabled_ops,
            ),
        ],
    )
}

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

#[compile_chips(typed)]
pub fn video_render_pipeline_transition_chips() -> impl CompositeChip<
    VideoRenderPipelineColdPolicy,
    VideoRenderPipelineTransitionRequest,
    VideoRenderPipelineTransitionOutcome,
> {
    StaticChain::bind_chips(
        "video_render_pipeline.fsm_transition",
        "video_render_pipeline_transition_request",
        "video_render_pipeline_transition_outcome",
        [
            Chip::new(
                "prepare_video_render_pipeline_transition",
                "video_render_pipeline_transition_request",
                "video_render_pipeline_transition_facts",
                Effect::Pure,
                chip_prepare_transition,
            ),
            Chip::new(
                "decide_video_render_pipeline_transition",
                "video_render_pipeline_transition_facts",
                "video_render_pipeline_transition_outcome",
                Effect::Pure,
                chip_decide_transition,
            ),
        ],
    )
}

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

#[compile_chips(typed)]
pub fn video_render_pipeline_derive_state_chips() -> impl CompositeChip<
    VideoRenderPipelineColdPolicy,
    VideoRenderPipelineDeriveStateRequest,
    VideoRenderPipelineDeriveStateOutcome,
> {
    StaticChain::bind_chips(
        "video_render_pipeline.derive_state",
        "video_render_pipeline_derive_state_request",
        "video_render_pipeline_derive_state_outcome",
        [
            Chip::new(
                "prepare_video_render_pipeline_derive_state",
                "video_render_pipeline_derive_state_request",
                "video_render_pipeline_derive_state_facts",
                Effect::Pure,
                chip_prepare_derive_state,
            ),
            Chip::new(
                "decide_video_render_pipeline_derive_state",
                "video_render_pipeline_derive_state_facts",
                "video_render_pipeline_derive_state_outcome",
                Effect::Pure,
                chip_decide_derive_state,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn initial(now_ms: f64) -> VideoRenderPipelineMemory {
        initial_video_render_pipeline_memory(now_ms)
    }

    fn event(event_type: &str) -> VideoRenderPipelineEventInput {
        VideoRenderPipelineEventInput {
            event_type: event_type.to_string(),
            has_frozen_frame: None,
            width: None,
            height: None,
            presented_frames: None,
            message: None,
        }
    }

    fn run(
        memory: VideoRenderPipelineMemory,
        event: VideoRenderPipelineEventInput,
        now_ms: f64,
    ) -> VideoRenderPipelineTransitionOutcome {
        video_render_pipeline_transition_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineTransitionRequest {
                    memory,
                    event,
                    ctx: VideoRenderPipelineEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    #[test]
    fn enabled_ops_project_live_focus_overview_frozen_and_clear_surface() {
        let idle = initial(100.0);
        let ops = video_render_pipeline_enabled_ops_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineEnabledOpsRequest { memory: idle },
            )
            .unwrap();
        let find = |entries: &VideoRenderPipelineEnabledOpsOutcome, op: &str| {
            entries.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert_eq!(
            find(&ops, "paintLiveFocus").reason.as_deref(),
            Some("live focus inactive in IDLE")
        );
        assert_eq!(
            find(&ops, "clearSurface").reason.as_deref(),
            Some("already IDLE")
        );

        let mut frozen = initial(100.0);
        frozen.state = STATE_RENDERING_FROZEN_PLACEHOLDER.to_string();
        frozen.has_frozen_frame = false;
        let frozen_ops = video_render_pipeline_enabled_ops_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineEnabledOpsRequest { memory: frozen.clone() },
            )
            .unwrap();
        assert_eq!(
            find(&frozen_ops, "showFrozenPlaceholder").reason.as_deref(),
            Some("frozen frame unavailable in RENDERING_FROZEN_PLACEHOLDER")
        );
        assert!(find(&frozen_ops, "clearSurface").enabled);

        frozen.has_frozen_frame = true;
        let frozen_ready = video_render_pipeline_enabled_ops_chips()
            .run(
                &DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY,
                VideoRenderPipelineEnabledOpsRequest { memory: frozen },
            )
            .unwrap();
        assert!(find(&frozen_ready, "showFrozenPlaceholder").enabled);
    }

    #[test]
    fn transitions_cover_attach_decode_reconnect_fail_and_detach() {
        let idle = initial(100.0);
        let mut attach = event("ATTACH_STREAM");
        attach.has_frozen_frame = Some(false);
        let awaiting = run(idle.clone(), attach.clone(), 200.0);
        assert_eq!(awaiting.memory.state, STATE_AWAITING_FIRST_FRAME);
        assert_eq!(awaiting.memory.entered_state_at_ms, 200.0);
        assert_eq!(awaiting.refused_reason, None);

        let mut invalid = event("LIVE_FRAME_DECODED");
        invalid.width = Some(0.0);
        invalid.height = Some(20.0);
        invalid.presented_frames = Some(1.0);
        let refused = run(awaiting.memory.clone(), invalid, 300.0);
        assert_eq!(
            refused.refused_reason.as_deref(),
            Some("invalid decoded frame dimensions")
        );
        assert_eq!(refused.memory, awaiting.memory);

        let mut valid = event("LIVE_FRAME_DECODED");
        valid.width = Some(1504.0);
        valid.height = Some(1670.0);
        valid.presented_frames = Some(1.0);
        let live = run(awaiting.memory.clone(), valid, 310.0);
        assert_eq!(live.memory.state, STATE_RENDERING_LIVE_FOCUS);
        assert_eq!(live.memory.decoded_width, 1504.0);
        assert_eq!(live.memory.decoded_height, 1670.0);
        assert!(live.memory.has_frozen_frame);
        assert_eq!(live.memory.entered_state_at_ms, 310.0);

        let mut valid_again = event("LIVE_FRAME_DECODED");
        valid_again.width = Some(100.0);
        valid_again.height = Some(100.0);
        valid_again.presented_frames = Some(2.0);
        let live_same_state = run(live.memory.clone(), valid_again, 400.0);
        assert_eq!(live_same_state.memory.state, STATE_RENDERING_LIVE_FOCUS);
        assert_eq!(live_same_state.memory.entered_state_at_ms, 310.0);

        let reconnecting = run(live.memory.clone(), event("STREAM_RECONNECTING"), 500.0);
        assert_eq!(reconnecting.memory.state, STATE_RENDERING_FROZEN_PLACEHOLDER);
        assert_eq!(reconnecting.memory.entered_state_at_ms, 500.0);

        let mut failed = event("RENDER_FAILED");
        failed.message = Some("decode failure".to_string());
        let error = run(reconnecting.memory.clone(), failed, 600.0);
        assert_eq!(error.memory.state, STATE_RENDER_ERROR);
        assert_eq!(error.memory.last_error.as_deref(), Some("decode failure"));

        let mut attach_frozen = event("ATTACH_STREAM");
        attach_frozen.has_frozen_frame = Some(true);
        let reattached = run(error.memory.clone(), attach_frozen, 650.0);
        assert_eq!(reattached.memory.state, STATE_RENDERING_FROZEN_PLACEHOLDER);
        assert_eq!(reattached.memory.last_error, None);

        let detached = run(reattached.memory.clone(), event("DETACH_STREAM"), 700.0);
        assert_eq!(detached.memory.state, STATE_IDLE);
        assert_eq!(detached.memory.decoded_width, 0.0);
        assert!(!detached.memory.has_frozen_frame);
        assert_eq!(detached.memory.entered_state_at_ms, 700.0);
    }

    #[test]
    fn refuses_enter_overview_and_reconnect_from_idle() {
        let idle = initial(100.0);
        let overview = run(idle.clone(), event("ENTER_OVERVIEW_CROP"), 200.0);
        assert_eq!(
            overview.refused_reason.as_deref(),
            Some("cannot enter overview crop in IDLE")
        );
        assert_eq!(overview.memory, idle);
        let reconnect = run(idle.clone(), event("STREAM_RECONNECTING"), 300.0);
        assert_eq!(reconnect.refused_reason.as_deref(), Some("already IDLE"));
        assert_eq!(reconnect.memory, idle);
    }

    #[test]
    fn derive_state_matches_ts_priority_order() {
        let derive = |request: VideoRenderPipelineDeriveStateRequest| {
            video_render_pipeline_derive_state_chips()
                .run(&DEFAULT_VIDEO_RENDER_PIPELINE_COLD_POLICY, request)
                .unwrap()
                .state
        };
        let base = |status: &str| VideoRenderPipelineDeriveStateRequest {
            stream_started: true,
            receiver_attached: true,
            stream_status: status.to_string(),
            overview_crop_visible: false,
            has_decoded_frame: false,
            frozen_frame_available: false,
        };
        assert_eq!(derive(base("error")), STATE_RENDER_ERROR);
        let mut with_frozen = base("error");
        with_frozen.frozen_frame_available = true;
        assert_eq!(derive(with_frozen), STATE_RENDERING_FROZEN_PLACEHOLDER);
        let mut not_started = base("connected");
        not_started.stream_started = false;
        assert_eq!(derive(not_started.clone()), STATE_IDLE);
        not_started.frozen_frame_available = true;
        assert_eq!(derive(not_started), STATE_RENDERING_FROZEN_PLACEHOLDER);
        let mut overview = base("connected");
        overview.overview_crop_visible = true;
        assert_eq!(derive(overview), STATE_RENDERING_OVERVIEW_CROP);
        let mut decoded = base("connected");
        decoded.has_decoded_frame = true;
        assert_eq!(derive(decoded), STATE_RENDERING_LIVE_FOCUS);
        assert_eq!(derive(base("connected")), STATE_AWAITING_FIRST_FRAME);
        let mut detached = base("connected");
        detached.receiver_attached = false;
        assert_eq!(derive(detached), STATE_IDLE);
    }
}