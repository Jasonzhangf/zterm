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
        guard: |m, _| m.subscriber_count > 0,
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
    // Refuse attaching while Releasing (Fail-Closed)
    TransitionRule {
        from: StateMatch::Exact(EncoderLifecycleState::Releasing),
        guard: |_, ev, _| matches!(ev, EncoderEvent::SubscriberAttached { .. }),
        apply: |_, _, _| Err("cannot attach while encoder is releasing"),
    },
    // Attach subscriber from Idle or Active*
    TransitionRule {
        from: StateMatch::OneOf(ATTACHABLE_STATES),
        guard: |_, ev, _| matches!(ev, EncoderEvent::SubscriberAttached { .. }),
        apply: |m, ev, _| {
            let EncoderEvent::SubscriberAttached { is_focused } = *ev else {
                unreachable!()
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
        },
    },
    // Refuse detaching when subscriber_count == 0
    TransitionRule {
        from: StateMatch::Any,
        guard: |m, ev, _| matches!(ev, EncoderEvent::SubscriberDetached) && m.subscriber_count == 0,
        apply: |_, _, _| Err("cannot detach with zero subscribers"),
    },
    // Last subscriber detached -> Releasing + should_stop_capture = true
    TransitionRule {
        from: StateMatch::Any,
        guard: |m, ev, _| matches!(ev, EncoderEvent::SubscriberDetached) && m.subscriber_count == 1,
        apply: |m, _, _| {
            let mut next = *m;
            next.subscriber_count = 0;
            next.state = EncoderLifecycleState::Releasing;
            Ok((next, true))
        },
    },
    // Non-last subscriber detached -> remain active
    TransitionRule {
        from: StateMatch::Any,
        guard: |m, ev, _| matches!(ev, EncoderEvent::SubscriberDetached) && m.subscriber_count > 1,
        apply: |m, _, _| {
            let mut next = *m;
            next.subscriber_count -= 1;
            Ok((next, false))
        },
    },
    // FocusChanged while active
    TransitionRule {
        from: StateMatch::OneOf(ACTIVE_STATES),
        guard: |_, ev, _| matches!(ev, EncoderEvent::FocusChanged { .. }),
        apply: |m, ev, _| {
            let EncoderEvent::FocusChanged { is_focused } = *ev else {
                unreachable!()
            };
            let mut next = *m;
            next.is_focused = is_focused;
            next.state = if is_focused {
                EncoderLifecycleState::ActiveFocused
            } else {
                EncoderLifecycleState::ActiveBackgroundRoi
            };
            Ok((next, false))
        },
    },
    // Refuse FocusChanged when inactive
    TransitionRule {
        from: StateMatch::Any,
        guard: |_, ev, _| matches!(ev, EncoderEvent::FocusChanged { .. }),
        apply: |_, _, _| Err("cannot change ROI focus when encoder is inactive"),
    },
    // DemandUpdated in any state
    TransitionRule {
        from: StateMatch::Any,
        guard: |_, ev, _| matches!(ev, EncoderEvent::DemandUpdated { .. }),
        apply: |m, ev, _| {
            let EncoderEvent::DemandUpdated {
                bitrate_bps,
                fps,
                gop_sec,
            } = *ev
            else {
                unreachable!()
            };
            let mut next = *m;
            next.target_bitrate_bps = bitrate_bps;
            next.target_fps = fps;
            next.target_gop_sec = gop_sec;
            Ok((next, false))
        },
    },
    // ReleaseConfirmed -> Idle
    TransitionRule {
        from: StateMatch::Any,
        guard: |_, ev, _| matches!(ev, EncoderEvent::ReleaseConfirmed),
        apply: |m, _, _| {
            let mut next = *m;
            next.state = EncoderLifecycleState::Idle;
            next.subscriber_count = 0;
            Ok((next, false))
        },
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

        // Attaching while Releasing must be explicitly refused with zero side effects
        assert!(apply_encoder_event(p3.next_memory, EncoderEvent::SubscriberAttached { is_focused: true }).is_err());

        // ReleaseConfirmed returns to Idle
        let p4 = apply_encoder_event(p3.next_memory, EncoderEvent::ReleaseConfirmed).unwrap();
        assert_eq!(p4.next_memory.state, EncoderLifecycleState::Idle);
    }
}
