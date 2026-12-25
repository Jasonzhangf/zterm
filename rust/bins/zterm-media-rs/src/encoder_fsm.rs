// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure zero-IO table-driven FSM operator for hardware VideoToolbox encoder lifecycle,
//! budget admission, ROI focus priority, and zero-subscriber teardown.

include!("generated/encoder_fsm_tables.rs");
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderLifecycleState {
    Idle,
    ActiveFocused,
    ActiveBackgroundRoi,
    Releasing,
}


#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderMemory {
    pub state: EncoderLifecycleState,
    pub subscriber_count: usize,
    pub is_focused: bool,
    pub target_bitrate_bps: u32,
    pub target_fps: u32,
    pub target_gop_sec: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderEvent {
    SubscriberAttached {
        is_focused: bool,
        connection_streams: usize,
        network_constrained: bool,
    },
    SubscriberDetached,
    #[cfg_attr(not(test), allow(dead_code))]
    FocusChanged {
        is_focused: bool,
    },
    ReleaseConfirmed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderTransitionPlan {
    pub next_memory: EncoderMemory,
    pub should_stop_capture: bool,
    pub effective_bitrate_bps: u32,
    pub effective_fps: u32,
    pub effective_gop_sec: u32,
}

const ACTIVE_STATES: &[EncoderLifecycleState] = &[
    EncoderLifecycleState::ActiveFocused,
    EncoderLifecycleState::ActiveBackgroundRoi,
];

const ATTACHABLE_STATES: &[EncoderLifecycleState] = &[
    EncoderLifecycleState::Idle,
    EncoderLifecycleState::ActiveFocused,
    EncoderLifecycleState::ActiveBackgroundRoi,
];

#[derive(Clone, Copy)]
pub(crate) struct EncoderTransitionRule {
    state: fn(EncoderLifecycleState) -> bool,
    fact: fn(&EncoderMemory, &EncoderEvent, &()) -> bool,
    op: fn(&EncoderMemory, &EncoderEvent, &()) -> Result<(EncoderMemory, bool), &'static str>,
}

impl EncoderTransitionRule {
    pub(crate) const fn new(state: fn(EncoderLifecycleState) -> bool, fact: fn(&EncoderMemory, &EncoderEvent, &()) -> bool, op: fn(&EncoderMemory, &EncoderEvent, &()) -> Result<(EncoderMemory, bool), &'static str>) -> Self {
        Self { state, fact, op }
    }
}

fn is_active_state(state: EncoderLifecycleState) -> bool {
    ACTIVE_STATES.contains(&state)
}
fn is_attachable_state(state: EncoderLifecycleState) -> bool {
    ATTACHABLE_STATES.contains(&state)
}
fn is_releasing(state: EncoderLifecycleState) -> bool {
    state == EncoderLifecycleState::Releasing
}
fn any_state(_: EncoderLifecycleState) -> bool {
    true
}

fn guard_subscriber_attached(_m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::SubscriberAttached { .. })
}

fn guard_detach_zero(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    logic::and(matches!(ev, EncoderEvent::SubscriberDetached), m.subscriber_count == 0)
}

fn guard_detach_last(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    logic::and(matches!(ev, EncoderEvent::SubscriberDetached), m.subscriber_count == 1)
}

fn guard_detach_remaining(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    logic::and(matches!(ev, EncoderEvent::SubscriberDetached), m.subscriber_count > 1)
}

fn focus_on(_: &EncoderMemory, ev: &EncoderEvent, _: &()) -> bool {
    matches!(ev, EncoderEvent::FocusChanged { is_focused: true })
}
fn focus_off(_: &EncoderMemory, ev: &EncoderEvent, _: &()) -> bool {
    matches!(ev, EncoderEvent::FocusChanged { is_focused: false })
}

fn guard_focus_changed_inactive(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    logic::and(matches!(ev, EncoderEvent::FocusChanged { .. }), !is_active_state(m.state))
}


fn guard_release_confirmed(_m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::ReleaseConfirmed)
}

fn refuse_attach_while_releasing(
    _m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Err("cannot attach while encoder is releasing")
}

fn attach_background(m: &EncoderMemory, ev: &EncoderEvent, _: &()) -> bool {
    logic::and(
        matches!(
            ev,
            EncoderEvent::SubscriberAttached {
                is_focused: false,
                connection_streams: 2..,
                network_constrained: true,
            }
        ),
        logic::or(m.subscriber_count == 0, !m.is_focused),
    )
}

fn attach_focused(m: &EncoderMemory, ev: &EncoderEvent, ctx: &()) -> bool {
    logic::and(
        guard_subscriber_attached(m, ev, ctx),
        !attach_background(m, ev, ctx),
    )
}

fn apply_focused(
    m: &EncoderMemory,
    ev: &EncoderEvent,
    _: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Ok((
        EncoderMemory {
            subscriber_count: m.subscriber_count.saturating_add(usize::from(matches!(
                ev,
                EncoderEvent::SubscriberAttached { .. }
            ))),
            state: EncoderLifecycleState::ActiveFocused,
            is_focused: true,
            ..*m
        },
        false,
    ))
}

fn refuse_detach_zero(
    _m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Err("cannot detach with zero subscribers")
}

fn apply_detach_last(
    m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    let mut next = *m;
    next.subscriber_count = 0;
    next.state = EncoderLifecycleState::Releasing;
    Ok((next, true))
}

fn apply_detach_remaining(
    m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    let mut next = *m;
    next.subscriber_count -= 1;
    Ok((next, false))
}

fn apply_background(
    m: &EncoderMemory,
    ev: &EncoderEvent,
    _: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Ok((
        EncoderMemory {
            subscriber_count: m.subscriber_count.saturating_add(usize::from(matches!(
                ev,
                EncoderEvent::SubscriberAttached { .. }
            ))),
            state: EncoderLifecycleState::ActiveBackgroundRoi,
            is_focused: false,
            ..*m
        },
        false,
    ))
}

fn refuse_focus_when_inactive(
    _m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Err("cannot change ROI focus when encoder is inactive")
}


fn apply_release_confirmed(
    m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Ok((
        EncoderMemory {
            state: EncoderLifecycleState::Idle,
            subscriber_count: 0,
            ..*m
        },
        false,
    ))
}


fn evaluate_encoder_transition(
    rules: &[EncoderTransitionRule],
    memory: &EncoderMemory,
    event: &EncoderEvent,
) -> Result<(EncoderMemory, bool), &'static str> {
    let rule = lut::lookup_unique(rules, |rule| {
        logic::and((rule.state)(memory.state), (rule.fact)(memory, event, &()))
    })
    .map_err(|err| {
        (err == "TABLE_NO_MATCH")
            .then_some("unhandled encoder transition")
            .unwrap_or(err)
    })?;
    (rule.op)(memory, event, &())
}

impl EncoderMemory {
    pub fn initial(bitrate_bps: u32, fps: u32, gop_sec: u32) -> Self {
        Self {
            state: EncoderLifecycleState::Idle,
            subscriber_count: 0,
            is_focused: true,
            target_bitrate_bps: bitrate_bps,
            target_fps: fps,
            target_gop_sec: gop_sec,
        }
    }
}

fn compute_roi_targets(mem: EncoderMemory) -> (u32, u32, u32) {
    let bg_bps = ((mem.target_bitrate_bps as u64 * 35) / 100).max(500_000) as u32;
    let bg_fps = mem.target_fps.min(8).max(1);
    let bg_gop = mem.target_gop_sec.max(15);
    (mem.state == EncoderLifecycleState::ActiveBackgroundRoi)
        .then_some((bg_bps, bg_fps, bg_gop))
        .unwrap_or((mem.target_bitrate_bps, mem.target_fps, mem.target_gop_sec))
}

#[derive(Clone, Copy)]
pub struct EncoderLifecycleColdPolicy<'a> {
    pub rules: &'a [EncoderTransitionRule],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderTransitionPolicyRequest {
    pub memory: EncoderMemory,
    pub event: EncoderEvent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct EncoderTransitionApplied {
    next_memory: EncoderMemory,
    should_stop_capture: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct EncoderLifecycleResolved {
    result: Result<EncoderTransitionApplied, &'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderLifecycleOutcome {
    pub result: Result<EncoderTransitionPlan, &'static str>,
}

fn chip_resolve_encoder_transition<'a>(
    cold: &EncoderLifecycleColdPolicy<'a>,
    request: EncoderTransitionPolicyRequest,
) -> Result<EncoderLifecycleResolved, String> {
    let result = evaluate_encoder_transition(cold.rules, &request.memory, &request.event).map(
        |(next_memory, should_stop_capture)| EncoderTransitionApplied {
            next_memory,
            should_stop_capture,
        },
    );
    Ok(EncoderLifecycleResolved { result })
}

fn chip_finalize_encoder_transition(
    _cold: &EncoderLifecycleColdPolicy<'_>,
    resolved: EncoderLifecycleResolved,
) -> Result<EncoderLifecycleOutcome, String> {
    let result = resolved.result.map(|applied| {
        let (effective_bitrate_bps, effective_fps, effective_gop_sec) =
            compute_roi_targets(applied.next_memory);
        EncoderTransitionPlan {
            next_memory: applied.next_memory,
            should_stop_capture: applied.should_stop_capture,
            effective_bitrate_bps,
            effective_fps,
            effective_gop_sec,
        }
    });
    Ok(EncoderLifecycleOutcome { result })
}

zterm_chips_typed!(
    pub encoder_lifecycle_chips<'a>,
    CompositeChip< EncoderLifecycleColdPolicy<'a>, EncoderTransitionPolicyRequest, EncoderLifecycleOutcome, >,
    StaticChain::bind_chips(
        "media.encoder.lifecycle",
        "encoder_transition_request",
        "encoder_transition_plan",
        [
            Chip::new(
                "resolve_encoder_transition",
                "encoder_transition_request",
                "encoder_transition_resolved",
                Effect::Pure,
                chip_resolve_encoder_transition,
            ),
            Chip::new(
                "finalize_encoder_transition",
                "encoder_transition_resolved",
                "encoder_transition_plan",
                Effect::Pure,
                chip_finalize_encoder_transition,
            ),
        ],
    )
);

pub fn apply_encoder_event(
    memory: EncoderMemory,
    event: EncoderEvent,
) -> Result<EncoderTransitionPlan, &'static str> {
    apply_with(ENCODER_TRANSITIONS, memory, event)
}

pub(crate) fn apply_with(
    rules: &[EncoderTransitionRule],
    memory: EncoderMemory,
    event: EncoderEvent,
) -> Result<EncoderTransitionPlan, &'static str> {
    let cold = EncoderLifecycleColdPolicy { rules };
    let outcome = encoder_lifecycle_chips()
        .run(
            &cold,
            EncoderTransitionPolicyRequest { memory, event },
        )
        .map_err(|_| "ENCODER_LIFECYCLE_PIPELINE_ERROR")?;
    outcome.result
}

#[cfg(test)]
#[path = "encoder_fsm_tests_test.rs"]
mod tests;
