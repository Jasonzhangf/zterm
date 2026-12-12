//! Pure zero-IO table-driven FSM operator for Rust server-side VideoQoS congestion & recovery.
//! Enforces sustained-window degradation (3 moderate samples before trim, 3s cooldown)
//! and never downscales resolution on transient loss.

use zterm_table_engine::{
    always_true, table_enabled_operations, table_evaluate_transition, EnabledOpRule, StateMatch,
    TransitionRule,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQosState {
    Clean,
    ModerateObserving,
    ModerateTrimmed,
    SevereCut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQosOp {
    RampUp,
    TrimModerate,
    CutSevere,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnabledVideoQosOp {
    pub op: VideoQosOp,
    pub enabled: bool,
    pub reason: Option<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosMemory {
    pub state: VideoQosState,
    pub moderate_streak: u8,
    pub clean_streak: u8,
    pub last_change_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosSample {
    pub loss_pct: u8,
    pub jitter_ms: u32,
    pub now_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosPlan {
    pub next_memory: VideoQosMemory,
    pub action: Option<VideoQosOp>,
    pub reason: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosTransitionSpecRow {
    pub from: &'static str,
    pub op: &'static str,
    pub guard: &'static str,
    pub to: &'static str,
    pub emit: &'static str,
}

// @table:transitions object=VideoQos module=qos_fsm initial=QosClean
pub const VIDEO_QOS_TRANSITION_SPEC: &[VideoQosTransitionSpecRow] = &[
    VideoQosTransitionSpecRow {
        from: "QosClean",
        op: "ObserveModerate",
        guard: "loss_3_to_7_pct",
        to: "ModerateObserving",
        emit: "observing-moderate-loss",
    },
    VideoQosTransitionSpecRow {
        from: "ModerateObserving",
        op: "TrimModerate",
        guard: "streak_ge_3_and_cooldown_elapsed",
        to: "ModerateTrimmed",
        emit: "confirmed-moderate-loss",
    },
    VideoQosTransitionSpecRow {
        from: "QosClean",
        op: "CutSevere",
        guard: "loss_ge_8_pct",
        to: "SevereCut",
        emit: "severe-loss-cut",
    },
    VideoQosTransitionSpecRow {
        from: "ModerateObserving",
        op: "CutSevere",
        guard: "loss_ge_8_pct",
        to: "SevereCut",
        emit: "severe-loss-cut",
    },
    VideoQosTransitionSpecRow {
        from: "ModerateTrimmed",
        op: "CutSevere",
        guard: "loss_ge_8_pct",
        to: "SevereCut",
        emit: "severe-loss-cut",
    },
    VideoQosTransitionSpecRow {
        from: "ModerateObserving",
        op: "RampUp",
        guard: "loss_lt_3_and_cooldown_elapsed",
        to: "QosClean",
        emit: "clean-link-ramp",
    },
    VideoQosTransitionSpecRow {
        from: "ModerateTrimmed",
        op: "RampUp",
        guard: "loss_lt_3_and_cooldown_elapsed",
        to: "QosClean",
        emit: "clean-link-ramp",
    },
    VideoQosTransitionSpecRow {
        from: "SevereCut",
        op: "RampUp",
        guard: "loss_lt_3_and_cooldown_elapsed",
        to: "QosClean",
        emit: "clean-link-ramp",
    },
];

pub const QOS_COOLDOWN_MS: u64 = 3_000;
pub const MODERATE_STREAK_THRESHOLD: u8 = 3;

const NON_CLEAN_STATES: &[VideoQosState] = &[
    VideoQosState::ModerateObserving,
    VideoQosState::ModerateTrimmed,
    VideoQosState::SevereCut,
];

fn guard_cooldown_elapsed(m: &VideoQosMemory, now_ms: &u64) -> bool {
    now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
}

fn guard_can_trim_moderate(m: &VideoQosMemory, now_ms: &u64) -> bool {
    now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
        && m.moderate_streak >= MODERATE_STREAK_THRESHOLD
}

const VIDEO_QOS_ENABLED_OPS: &[EnabledOpRule<VideoQosState, VideoQosMemory, VideoQosOp, u64>] = &[
    EnabledOpRule {
        op: VideoQosOp::RampUp,
        allowed: StateMatch::OneOf(NON_CLEAN_STATES),
        guard: guard_cooldown_elapsed,
        disabled_reason: "cooldown active or already Clean",
    },
    EnabledOpRule {
        op: VideoQosOp::TrimModerate,
        allowed: StateMatch::Any,
        guard: guard_can_trim_moderate,
        disabled_reason: "sustained moderate streak < 3 or cooldown active",
    },
    EnabledOpRule {
        op: VideoQosOp::CutSevere,
        allowed: StateMatch::Any,
        guard: always_true,
        disabled_reason: "severe cut disabled",
    },
];

fn guard_severe_loss(_m: &VideoQosMemory, s: &VideoQosSample, _ctx: &()) -> bool {
    s.loss_pct >= 8
}

fn apply_severe_cut(
    _m: &VideoQosMemory,
    s: &VideoQosSample,
    _ctx: &(),
) -> Result<(VideoQosMemory, (Option<VideoQosOp>, &'static str)), &'static str> {
    Ok((
        VideoQosMemory {
            state: VideoQosState::SevereCut,
            moderate_streak: 0,
            clean_streak: 0,
            last_change_ms: s.now_ms,
        },
        (Some(VideoQosOp::CutSevere), "severe-loss-cut"),
    ))
}

fn guard_confirmed_moderate(m: &VideoQosMemory, s: &VideoQosSample, _ctx: &()) -> bool {
    s.loss_pct >= 3
        && m.moderate_streak.saturating_add(1) >= MODERATE_STREAK_THRESHOLD
        && s.now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
}

fn apply_confirmed_moderate(
    _m: &VideoQosMemory,
    s: &VideoQosSample,
    _ctx: &(),
) -> Result<(VideoQosMemory, (Option<VideoQosOp>, &'static str)), &'static str> {
    Ok((
        VideoQosMemory {
            state: VideoQosState::ModerateTrimmed,
            moderate_streak: 0,
            clean_streak: 0,
            last_change_ms: s.now_ms,
        },
        (Some(VideoQosOp::TrimModerate), "confirmed-moderate-loss"),
    ))
}

fn guard_observing_moderate(_m: &VideoQosMemory, s: &VideoQosSample, _ctx: &()) -> bool {
    s.loss_pct >= 3
}

fn apply_observing_moderate(
    m: &VideoQosMemory,
    _s: &VideoQosSample,
    _ctx: &(),
) -> Result<(VideoQosMemory, (Option<VideoQosOp>, &'static str)), &'static str> {
    Ok((
        VideoQosMemory {
            state: VideoQosState::ModerateObserving,
            moderate_streak: m.moderate_streak.saturating_add(1),
            clean_streak: 0,
            last_change_ms: m.last_change_ms,
        },
        (None, "observing-moderate-loss"),
    ))
}

fn guard_clean_ramp(m: &VideoQosMemory, s: &VideoQosSample, _ctx: &()) -> bool {
    s.loss_pct < 3 && s.now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
}

fn apply_clean_ramp(
    m: &VideoQosMemory,
    s: &VideoQosSample,
    _ctx: &(),
) -> Result<(VideoQosMemory, (Option<VideoQosOp>, &'static str)), &'static str> {
    Ok((
        VideoQosMemory {
            state: VideoQosState::Clean,
            moderate_streak: 0,
            clean_streak: m.clean_streak.saturating_add(1),
            last_change_ms: s.now_ms,
        },
        (Some(VideoQosOp::RampUp), "clean-link-ramp"),
    ))
}

fn guard_steady_clean(_m: &VideoQosMemory, s: &VideoQosSample, _ctx: &()) -> bool {
    s.loss_pct < 3
}

fn apply_steady_clean(
    m: &VideoQosMemory,
    _s: &VideoQosSample,
    _ctx: &(),
) -> Result<(VideoQosMemory, (Option<VideoQosOp>, &'static str)), &'static str> {
    Ok((
        VideoQosMemory {
            moderate_streak: 0,
            clean_streak: m.clean_streak.saturating_add(1),
            ..*m
        },
        (None, "steady-clean"),
    ))
}

const VIDEO_QOS_TRANSITIONS: &[TransitionRule<
    VideoQosState,
    VideoQosMemory,
    VideoQosSample,
    (),
    (Option<VideoQosOp>, &'static str),
>] = &[
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_severe_loss,
        apply: apply_severe_cut,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_confirmed_moderate,
        apply: apply_confirmed_moderate,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_observing_moderate,
        apply: apply_observing_moderate,
    },
    TransitionRule {
        from: StateMatch::OneOf(NON_CLEAN_STATES),
        guard: guard_clean_ramp,
        apply: apply_clean_ramp,
    },
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_steady_clean,
        apply: apply_steady_clean,
    },
];

impl VideoQosMemory {
    pub fn initial(now_ms: u64) -> Self {
        Self {
            state: VideoQosState::Clean,
            moderate_streak: 0,
            clean_streak: 0,
            last_change_ms: now_ms,
        }
    }
}

pub fn enabled_qos_operations(memory: VideoQosMemory, now_ms: u64) -> [EnabledVideoQosOp; 3] {
    let ops = table_enabled_operations(VIDEO_QOS_ENABLED_OPS, memory.state, &memory, &now_ms);
    [
        EnabledVideoQosOp {
            op: ops[0].op,
            enabled: ops[0].enabled,
            reason: ops[0].reason,
        },
        EnabledVideoQosOp {
            op: ops[1].op,
            enabled: ops[1].enabled,
            reason: ops[1].reason,
        },
        EnabledVideoQosOp {
            op: ops[2].op,
            enabled: ops[2].enabled,
            reason: ops[2].reason,
        },
    ]
}

pub fn apply_qos_sample(memory: VideoQosMemory, sample: VideoQosSample) -> VideoQosPlan {
    match table_evaluate_transition(
        VIDEO_QOS_TRANSITIONS,
        memory.state,
        &memory,
        &sample,
        &(),
        "unhandled-qos-sample",
    ) {
        Ok((next_memory, (action, reason))) => VideoQosPlan {
            next_memory,
            action,
            reason,
        },
        Err(reason) => VideoQosPlan {
            next_memory: memory,
            action: None,
            reason,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_three_moderate_samples_before_trimming_and_respects_cooldown() {
        assert!(!VIDEO_QOS_TRANSITION_SPEC.is_empty());
        let m0 = VideoQosMemory::initial(0);
        let p1 = apply_qos_sample(m0, VideoQosSample { loss_pct: 5, jitter_ms: 20, now_ms: 4_000 });
        assert_eq!(p1.action, None);
        assert_eq!(p1.next_memory.state, VideoQosState::ModerateObserving);

        let p2 = apply_qos_sample(p1.next_memory, VideoQosSample { loss_pct: 5, jitter_ms: 20, now_ms: 5_000 });
        assert_eq!(p2.action, None);

        let p3 = apply_qos_sample(p2.next_memory, VideoQosSample { loss_pct: 5, jitter_ms: 20, now_ms: 6_000 });
        assert_eq!(p3.action, Some(VideoQosOp::TrimModerate));
        assert_eq!(p3.next_memory.state, VideoQosState::ModerateTrimmed);

        let p4 = apply_qos_sample(p3.next_memory, VideoQosSample { loss_pct: 0, jitter_ms: 10, now_ms: 7_500 });
        assert_eq!(p4.action, None);

        let p5 = apply_qos_sample(p4.next_memory, VideoQosSample { loss_pct: 0, jitter_ms: 10, now_ms: 9_500 });
        assert_eq!(p5.action, Some(VideoQosOp::RampUp));
        assert_eq!(p5.next_memory.state, VideoQosState::Clean);
    }

    #[test]
    fn severe_loss_cuts_immediately() {
        let m0 = VideoQosMemory::initial(1_000);
        let plan = apply_qos_sample(m0, VideoQosSample { loss_pct: 25, jitter_ms: 80, now_ms: 1_500 });
        assert_eq!(plan.action, Some(VideoQosOp::CutSevere));
        assert_eq!(plan.next_memory.state, VideoQosState::SevereCut);
    }
}
