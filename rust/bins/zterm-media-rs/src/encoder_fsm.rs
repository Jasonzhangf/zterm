// @chip:circuit-pure
//! Pure zero-IO table-driven FSM operator for hardware VideoToolbox encoder lifecycle,
//! budget admission, ROI focus priority, and zero-subscriber teardown.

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

// @table:decisions object=EncoderLifecycle module=encoder_fsm
pub(crate) const ENCODER_TRANSITIONS: &[EncoderTransitionRule] = &[
    EncoderTransitionRule {
        state: is_releasing,
        fact: guard_subscriber_attached,
        op: refuse_attach_while_releasing,
    },
    EncoderTransitionRule {
        state: is_attachable_state,
        fact: attach_focused,
        op: apply_focused,
    },
    EncoderTransitionRule {
        state: is_attachable_state,
        fact: attach_background,
        op: apply_background,
    },
    EncoderTransitionRule {
        state: any_state,
        fact: guard_detach_zero,
        op: refuse_detach_zero,
    },
    EncoderTransitionRule {
        state: any_state,
        fact: guard_detach_last,
        op: apply_detach_last,
    },
    EncoderTransitionRule {
        state: any_state,
        fact: guard_detach_remaining,
        op: apply_detach_remaining,
    },
    EncoderTransitionRule {
        state: is_active_state,
        fact: focus_on,
        op: apply_focused,
    },
    EncoderTransitionRule {
        state: is_active_state,
        fact: focus_off,
        op: apply_background,
    },
    EncoderTransitionRule {
        state: any_state,
        fact: guard_focus_changed_inactive,
        op: refuse_focus_when_inactive,
    },
    EncoderTransitionRule {
        state: any_state,
        fact: guard_release_confirmed,
        op: apply_release_confirmed,
    },
];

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

#[compile_chips(typed)]
pub fn encoder_lifecycle_chips<'a>() -> impl CompositeChip<
    EncoderLifecycleColdPolicy<'a>,
    EncoderTransitionPolicyRequest,
    EncoderLifecycleOutcome,
> {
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
}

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
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static APPLY_CALLS: AtomicUsize = AtomicUsize::new(0);

    fn test_guard(_memory: &EncoderMemory, _event: &EncoderEvent, _ctx: &()) -> bool {
        true
    }

    fn test_apply(
        memory: &EncoderMemory,
        _event: &EncoderEvent,
        _ctx: &(),
    ) -> Result<(EncoderMemory, bool), &'static str> {
        APPLY_CALLS.fetch_add(1, Ordering::SeqCst);
        Ok((*memory, false))
    }

    fn test_rule() -> EncoderTransitionRule {
        EncoderTransitionRule {
            state: any_state,
            fact: test_guard,
            op: test_apply,
        }
    }

    #[test]
    fn a_focused_subscriber_keeps_priority_over_a_new_background_stream() {
        let mut m = EncoderMemory::initial(10_000_000, 30, 6);
        m.subscriber_count = 1;
        m.state = EncoderLifecycleState::ActiveFocused;
        let event = EncoderEvent::SubscriberAttached {
            is_focused: false,
            connection_streams: 2,
            network_constrained: true,
        };
        let plan = apply_encoder_event(m, event).unwrap();
        assert_eq!(plan.next_memory.subscriber_count, 2);
        assert_eq!(plan.next_memory.state, EncoderLifecycleState::ActiveFocused);
    }

    #[test]
    fn unconstrained_network_keeps_full_bitrate_and_fps_for_unfocused_streams() {
        let m = EncoderMemory::initial(16_000_000, 30, 12);
        let healthy = apply_encoder_event(
            m,
            EncoderEvent::SubscriberAttached {
                is_focused: false,
                connection_streams: 3,
                network_constrained: false,
            },
        )
        .unwrap();
        assert_eq!(healthy.next_memory.state, EncoderLifecycleState::ActiveFocused);
        assert_eq!(healthy.effective_bitrate_bps, 16_000_000);
        assert_eq!(healthy.effective_fps, 30);

        let constrained = apply_encoder_event(
            m,
            EncoderEvent::SubscriberAttached {
                is_focused: false,
                connection_streams: 3,
                network_constrained: true,
            },
        )
        .unwrap();
        assert_eq!(
            constrained.next_memory.state,
            EncoderLifecycleState::ActiveBackgroundRoi
        );
        assert_eq!(constrained.effective_bitrate_bps, 5_600_000);
        assert_eq!(constrained.effective_fps, 8);
    }

    #[tokio::test]
    async fn pool_applies_only_unambiguous_roi_plans() {
        use crate::encoder_pool::{plan_demands, publish_demands, EncoderKey, EncodingDemand};
        use std::collections::HashMap;
        use tokio::sync::Mutex;
        let key = |id| EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: id,
            codec_id: 0,
        };
        let full = EncodingDemand {
            bitrate_bps: 10_000_000,
            fps: 30,
            gop: 6,
            shows_cursor: true,
            game_mode: false,
        };
        let background = EncodingDemand {
            bitrate_bps: 3_500_000,
            fps: 8,
            gop: 15,
            ..full
        };
        let streams = [
            (1, key(1), full, true),
            (1, key(2), full, false),
            (2, key(3), full, false),
        ];
        let caps = Mutex::new(HashMap::from([(key(1), 1), (key(2), 2), (key(3), 3)]));
        let applied = Mutex::new(HashMap::new());
        let mut writes = HashMap::new();
        // Healthy LAN (100 Mbps >= 30 Mbps): unfocused stream stays at full bitrate & FPS.
        let healthy = plan_demands(ENCODER_TRANSITIONS, streams.into_iter(), 100_000_000).unwrap();
        assert_eq!(healthy[&key(2)], full);

        // Constrained uplink (25 Mbps < 30 Mbps): background ROI activates for unfocused stream on conn 1.
        let run = |rules: &[EncoderTransitionRule]| plan_demands(rules, streams.into_iter(), 25_000_000);
        publish_demands(
            run(ENCODER_TRANSITIONS),
            100_000_000,
            &applied,
            &caps,
            |id, d| {
                writes.insert(id, d);
            },
        )
        .await
        .unwrap();
        assert_eq!(
            writes,
            HashMap::from([(1, full), (2, background), (3, full)])
        );
        let mut rules = ENCODER_TRANSITIONS.to_vec();
        let event = EncoderEvent::SubscriberAttached {
            is_focused: false,
            connection_streams: 2,
            network_constrained: true,
        };
        let m = EncoderMemory::initial(10_000_000, 30, 6);
        let row = rules
            .iter_mut()
            .find(|r| (r.state)(m.state) && (r.fact)(&m, &event, &()))
            .unwrap();
        row.op = apply_focused;
        let duplicate = *row;
        rules.push(duplicate);
        let before = applied.lock().await.clone();
        assert_eq!(
            publish_demands(run(&rules), 100_000_000, &applied, &caps, |_, _| panic!(
                "conflict wrote to encoder"
            ))
            .await,
            Err("TABLE_RULE_AMBIGUOUS")
        );
        assert_eq!(*applied.lock().await, before);
        rules.pop();
        writes.clear();
        publish_demands(run(&rules), 100_000_000, &applied, &caps, |id, d| {
            writes.insert(id, d);
        })
        .await
        .unwrap();
        assert_eq!(writes, HashMap::from([(2, full)]));
    }

    #[test]
    fn scales_background_roi_and_releases_on_last_subscriber_detach() {
        let m0 = EncoderMemory::initial(10_000_000, 30, 12);
        let p1 = apply_encoder_event(
            m0,
            EncoderEvent::SubscriberAttached {
                is_focused: true,
                connection_streams: 1,
                network_constrained: false,
            },
        )
        .unwrap();
        assert_eq!(p1.next_memory.state, EncoderLifecycleState::ActiveFocused);
        assert_eq!(
            (
                p1.effective_bitrate_bps,
                p1.effective_fps,
                p1.effective_gop_sec
            ),
            (10_000_000, 30, 12)
        );

        let p2 = apply_encoder_event(
            p1.next_memory,
            EncoderEvent::FocusChanged { is_focused: false },
        )
        .unwrap();
        assert_eq!(
            p2.next_memory.state,
            EncoderLifecycleState::ActiveBackgroundRoi
        );
        assert_eq!(p2.effective_bitrate_bps, 3_500_000);
        assert_eq!(p2.effective_fps, 8);
        assert_eq!(p2.effective_gop_sec, 15);

        let p3 = apply_encoder_event(p2.next_memory, EncoderEvent::SubscriberDetached).unwrap();
        assert_eq!(p3.next_memory.state, EncoderLifecycleState::Releasing);
        assert!(p3.should_stop_capture);

        assert!(apply_encoder_event(
            p3.next_memory,
            EncoderEvent::SubscriberAttached {
                is_focused: true,
                connection_streams: 1,
                network_constrained: false,
            }
        )
        .is_err());

        let p4 = apply_encoder_event(p3.next_memory, EncoderEvent::ReleaseConfirmed).unwrap();
        assert_eq!(p4.next_memory.state, EncoderLifecycleState::Idle);
    }

    #[test]
    fn changing_the_selected_table_row_changes_the_transition_result() {
        let memory = EncoderMemory::initial(10_000_000, 30, 12);
        let event = EncoderEvent::SubscriberAttached {
            is_focused: true,
            connection_streams: 1,
            network_constrained: false,
        };
        let mut rules = ENCODER_TRANSITIONS.to_vec();
        let attach = rules
            .iter_mut()
            .find(|rule| (rule.state)(memory.state) && (rule.fact)(&memory, &event, &()))
            .unwrap();
        attach.state = |_| false;

        assert_eq!(
            evaluate_encoder_transition(&rules, &memory, &event),
            Err("unhandled encoder transition")
        );
    }

    #[test]
    fn conflicting_transition_rows_are_rejected_before_any_apply() {
        APPLY_CALLS.store(0, Ordering::SeqCst);
        let memory = EncoderMemory::initial(10_000_000, 30, 12);
        let event = EncoderEvent::SubscriberAttached {
            is_focused: true,
            connection_streams: 1,
            network_constrained: false,
        };
        let rule = test_rule();

        assert_eq!(
            evaluate_encoder_transition(&[rule, rule], &memory, &event),
            Err("TABLE_RULE_AMBIGUOUS")
        );
        assert_eq!(APPLY_CALLS.load(Ordering::SeqCst), 0);
    }

}
