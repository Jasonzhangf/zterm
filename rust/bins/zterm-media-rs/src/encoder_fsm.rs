//! Pure zero-IO table-driven FSM operator for hardware VideoToolbox encoder lifecycle,
//! budget admission, ROI focus priority, and zero-subscriber teardown.

use zterm_table_engine::{
    always_true, table_enabled_operations, table_evaluate_transition, EnabledOpRule, StateMatch,
    TransitionRule,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderLifecycleState {
    Idle,
    ActiveFocused,
    ActiveBackgroundRoi,
    Releasing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderOp {
    AttachSubscriber,
    DetachSubscriber,
    SetFocusPriority,
    ReconfigureInPlace,
    ForceRelease,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnabledEncoderOp {
    pub op: EncoderOp,
    pub enabled: bool,
    pub reason: Option<&'static str>,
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
    SubscriberAttached { is_focused: bool },
    SubscriberDetached,
    FocusChanged { is_focused: bool },
    DemandUpdated { bitrate_bps: u32, fps: u32, gop_sec: u32 },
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderTransitionSpecRow {
    pub from: &'static str,
    pub op: &'static str,
    pub guard: &'static str,
    pub to: &'static str,
    pub emit: &'static str,
}

// @table:transitions object=EncoderLifecycle module=encoder_fsm initial=EncoderIdle
pub const ENCODER_TRANSITION_SPEC: &[EncoderTransitionSpecRow] = &[
    EncoderTransitionSpecRow {
        from: "EncoderIdle",
        op: "AttachSubscriber",
        guard: "is_focused",
        to: "ActiveFocused",
        emit: "capture_active",
    },
    EncoderTransitionSpecRow {
        from: "EncoderIdle",
        op: "AttachSubscriber",
        guard: "background_roi",
        to: "ActiveBackgroundRoi",
        emit: "capture_active",
    },
    EncoderTransitionSpecRow {
        from: "ActiveFocused",
        op: "AttachSubscriber",
        guard: "active_attach",
        to: "ActiveFocused",
        emit: "subscriber_joined",
    },
    EncoderTransitionSpecRow {
        from: "ActiveBackgroundRoi",
        op: "AttachSubscriber",
        guard: "focused_subscriber",
        to: "ActiveFocused",
        emit: "roi_promoted",
    },
    EncoderTransitionSpecRow {
        from: "ActiveFocused",
        op: "SetFocusPriority",
        guard: "unfocused",
        to: "ActiveBackgroundRoi",
        emit: "roi_throttled",
    },
    EncoderTransitionSpecRow {
        from: "ActiveBackgroundRoi",
        op: "SetFocusPriority",
        guard: "focused",
        to: "ActiveFocused",
        emit: "roi_promoted",
    },
    EncoderTransitionSpecRow {
        from: "ActiveFocused",
        op: "ReconfigureInPlace",
        guard: "demand_updated",
        to: "ActiveFocused",
        emit: "bitrate_reconfigured",
    },
    EncoderTransitionSpecRow {
        from: "ActiveBackgroundRoi",
        op: "ReconfigureInPlace",
        guard: "demand_updated",
        to: "ActiveBackgroundRoi",
        emit: "bitrate_reconfigured",
    },
    EncoderTransitionSpecRow {
        from: "ActiveFocused",
        op: "DetachSubscriber",
        guard: "last_subscriber",
        to: "EncoderReleasing",
        emit: "stop_capture",
    },
    EncoderTransitionSpecRow {
        from: "ActiveBackgroundRoi",
        op: "DetachSubscriber",
        guard: "last_subscriber",
        to: "EncoderReleasing",
        emit: "stop_capture",
    },
    EncoderTransitionSpecRow {
        from: "EncoderReleasing",
        op: "ForceRelease",
        guard: "release_confirmed",
        to: "EncoderIdle",
        emit: "released",
    },
];

const ACTIVE_STATES: &[EncoderLifecycleState] = &[
    EncoderLifecycleState::ActiveFocused,
    EncoderLifecycleState::ActiveBackgroundRoi,
];

const ATTACHABLE_STATES: &[EncoderLifecycleState] = &[
    EncoderLifecycleState::Idle,
    EncoderLifecycleState::ActiveFocused,
    EncoderLifecycleState::ActiveBackgroundRoi,
];

const NON_IDLE_STATES: &[EncoderLifecycleState] = &[
    EncoderLifecycleState::ActiveFocused,
    EncoderLifecycleState::ActiveBackgroundRoi,
    EncoderLifecycleState::Releasing,
];

fn has_active_subscribers(m: &EncoderMemory, _ctx: &()) -> bool {
    m.subscriber_count > 0
}

fn guard_subscriber_attached(_m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::SubscriberAttached { .. })
}

fn guard_detach_zero(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::SubscriberDetached) && m.subscriber_count == 0
}

fn guard_detach_last(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::SubscriberDetached) && m.subscriber_count == 1
}

fn guard_detach_remaining(m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::SubscriberDetached) && m.subscriber_count > 1
}

fn guard_focus_changed(_m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::FocusChanged { .. })
}

fn guard_demand_updated(_m: &EncoderMemory, ev: &EncoderEvent, _ctx: &()) -> bool {
    matches!(ev, EncoderEvent::DemandUpdated { .. })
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

fn apply_attach_subscriber(
    m: &EncoderMemory,
    ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    let EncoderEvent::SubscriberAttached { is_focused } = *ev else {
        return Err("expected SubscriberAttached event");
    };
    let mut next = *m;
    next.subscriber_count = m.subscriber_count.saturating_add(1);
    next.is_focused = if m.subscriber_count == 0 {
        is_focused
    } else {
        m.is_focused || is_focused
    };
    next.state = if next.is_focused {
        EncoderLifecycleState::ActiveFocused
    } else {
        EncoderLifecycleState::ActiveBackgroundRoi
    };
    Ok((next, false))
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

fn apply_focus_changed(
    m: &EncoderMemory,
    ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    let EncoderEvent::FocusChanged { is_focused } = *ev else {
        return Err("expected FocusChanged event");
    };
    let mut next = *m;
    next.is_focused = is_focused;
    next.state = if is_focused {
        EncoderLifecycleState::ActiveFocused
    } else {
        EncoderLifecycleState::ActiveBackgroundRoi
    };
    Ok((next, false))
}

fn refuse_focus_when_inactive(
    _m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    Err("cannot change ROI focus when encoder is inactive")
}

fn apply_demand_updated(
    m: &EncoderMemory,
    ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    let EncoderEvent::DemandUpdated {
        bitrate_bps,
        fps,
        gop_sec,
    } = *ev
    else {
        return Err("expected DemandUpdated event");
    };
    let mut next = *m;
    next.target_bitrate_bps = bitrate_bps;
    next.target_fps = fps;
    next.target_gop_sec = gop_sec;
    Ok((next, false))
}

fn apply_release_confirmed(
    m: &EncoderMemory,
    _ev: &EncoderEvent,
    _ctx: &(),
) -> Result<(EncoderMemory, bool), &'static str> {
    let mut next = *m;
    next.state = EncoderLifecycleState::Idle;
    next.subscriber_count = 0;
    Ok((next, false))
}

const ENCODER_ENABLED_OPS: &[EnabledOpRule<EncoderLifecycleState, EncoderMemory, EncoderOp, ()>] = &[
    EnabledOpRule {
        op: EncoderOp::AttachSubscriber,
        allowed: StateMatch::OneOf(ATTACHABLE_STATES),
        guard: always_true,
        disabled_reason: "encoder releasing",
    },
    EnabledOpRule {
        op: EncoderOp::DetachSubscriber,
        allowed: StateMatch::Any,
        guard: has_active_subscribers,
        disabled_reason: "no active subscribers",
    },
    EnabledOpRule {
        op: EncoderOp::SetFocusPriority,
        allowed: StateMatch::OneOf(ACTIVE_STATES),
        guard: always_true,
        disabled_reason: "encoder not active",
    },
    EnabledOpRule {
        op: EncoderOp::ReconfigureInPlace,
        allowed: StateMatch::OneOf(ACTIVE_STATES),
        guard: always_true,
        disabled_reason: "encoder not active",
    },
    EnabledOpRule {
        op: EncoderOp::ForceRelease,
        allowed: StateMatch::OneOf(NON_IDLE_STATES),
        guard: always_true,
        disabled_reason: "already Idle",
    },
];

const ENCODER_TRANSITIONS: &[TransitionRule<
    EncoderLifecycleState,
    EncoderMemory,
    EncoderEvent,
    (),
    bool,
>] = &[
    TransitionRule {
        from: StateMatch::Exact(EncoderLifecycleState::Releasing),
        guard: guard_subscriber_attached,
        apply: refuse_attach_while_releasing,
    },
    TransitionRule {
        from: StateMatch::OneOf(ATTACHABLE_STATES),
        guard: guard_subscriber_attached,
        apply: apply_attach_subscriber,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_detach_zero,
        apply: refuse_detach_zero,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_detach_last,
        apply: apply_detach_last,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_detach_remaining,
        apply: apply_detach_remaining,
    },
    TransitionRule {
        from: StateMatch::OneOf(ACTIVE_STATES),
        guard: guard_focus_changed,
        apply: apply_focus_changed,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_focus_changed,
        apply: refuse_focus_when_inactive,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_demand_updated,
        apply: apply_demand_updated,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_release_confirmed,
        apply: apply_release_confirmed,
    },
];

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

    pub fn enabled_operations(&self) -> [EnabledEncoderOp; 5] {
        let ops = table_enabled_operations(ENCODER_ENABLED_OPS, self.state, self, &());
        [
            EnabledEncoderOp { op: ops[0].op, enabled: ops[0].enabled, reason: ops[0].reason },
            EnabledEncoderOp { op: ops[1].op, enabled: ops[1].enabled, reason: ops[1].reason },
            EnabledEncoderOp { op: ops[2].op, enabled: ops[2].enabled, reason: ops[2].reason },
            EnabledEncoderOp { op: ops[3].op, enabled: ops[3].enabled, reason: ops[3].reason },
            EnabledEncoderOp { op: ops[4].op, enabled: ops[4].enabled, reason: ops[4].reason },
        ]
    }
}

fn compute_roi_targets(mem: EncoderMemory) -> (u32, u32, u32) {
    if mem.state == EncoderLifecycleState::ActiveBackgroundRoi {
        let bg_bps = ((mem.target_bitrate_bps as u64 * 35) / 100).max(500_000) as u32;
        let bg_fps = mem.target_fps.min(8).max(1);
        let bg_gop = mem.target_gop_sec.max(15);
        (bg_bps, bg_fps, bg_gop)
    } else {
        (mem.target_bitrate_bps, mem.target_fps, mem.target_gop_sec)
    }
}

pub fn apply_encoder_event(
    memory: EncoderMemory,
    event: EncoderEvent,
) -> Result<EncoderTransitionPlan, &'static str> {
    let (next, should_stop_capture) = table_evaluate_transition(
        ENCODER_TRANSITIONS,
        memory.state,
        &memory,
        &event,
        &(),
        "unhandled encoder transition",
    )?;
    let (effective_bitrate_bps, effective_fps, effective_gop_sec) = compute_roi_targets(next);
    Ok(EncoderTransitionPlan {
        next_memory: next,
        should_stop_capture,
        effective_bitrate_bps,
        effective_fps,
        effective_gop_sec,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scales_background_roi_and_releases_on_last_subscriber_detach() {
        assert!(!ENCODER_TRANSITION_SPEC.is_empty());
        let m0 = EncoderMemory::initial(10_000_000, 30, 12);
        let p1 = apply_encoder_event(m0, EncoderEvent::SubscriberAttached { is_focused: true }).unwrap();
        assert_eq!(p1.next_memory.state, EncoderLifecycleState::ActiveFocused);
        assert_eq!((p1.effective_bitrate_bps, p1.effective_fps, p1.effective_gop_sec), (10_000_000, 30, 12));

        let p2 = apply_encoder_event(p1.next_memory, EncoderEvent::FocusChanged { is_focused: false }).unwrap();
        assert_eq!(p2.next_memory.state, EncoderLifecycleState::ActiveBackgroundRoi);
        assert_eq!(p2.effective_bitrate_bps, 3_500_000);
        assert_eq!(p2.effective_fps, 8);
        assert_eq!(p2.effective_gop_sec, 15);

        let p3 = apply_encoder_event(p2.next_memory, EncoderEvent::SubscriberDetached).unwrap();
        assert_eq!(p3.next_memory.state, EncoderLifecycleState::Releasing);
        assert!(p3.should_stop_capture);

        assert!(apply_encoder_event(p3.next_memory, EncoderEvent::SubscriberAttached { is_focused: true }).is_err());

        let p4 = apply_encoder_event(p3.next_memory, EncoderEvent::ReleaseConfirmed).unwrap();
        assert_eq!(p4.next_memory.state, EncoderLifecycleState::Idle);
    }
}
