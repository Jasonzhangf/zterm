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

pub const QOS_COOLDOWN_MS: u64 = 3_000;
pub const MODERATE_STREAK_THRESHOLD: u8 = 3;

const NON_CLEAN_STATES: &[VideoQosState] = &[
    VideoQosState::ModerateObserving,
    VideoQosState::ModerateTrimmed,
    VideoQosState::SevereCut,
];

const VIDEO_QOS_ENABLED_OPS: &[EnabledOpRule<VideoQosState, VideoQosMemory, VideoQosOp, u64>] = &[
    EnabledOpRule {
        op: VideoQosOp::RampUp,
        allowed: StateMatch::OneOf(NON_CLEAN_STATES),
        guard: |m, now_ms| now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS,
        disabled_reason: "cooldown active or already Clean",
    },
    EnabledOpRule {
        op: VideoQosOp::TrimModerate,
        allowed: StateMatch::Any,
        guard: |m, now_ms| {
            now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
                && m.moderate_streak >= MODERATE_STREAK_THRESHOLD
        },
        disabled_reason: "sustained moderate streak < 3 or cooldown active",
    },
    EnabledOpRule {
        op: VideoQosOp::CutSevere,
        allowed: StateMatch::Any,
        guard: always_true,
        disabled_reason: "severe cut disabled",
    },
];

const VIDEO_QOS_TRANSITIONS: &[TransitionRule<
    VideoQosState,
    VideoQosMemory,
    VideoQosSample,
    (),
    (Option<VideoQosOp>, &'static str),
>] = &[
    // Severe loss (>= 8%) cuts immediately from any state
    TransitionRule {
        from: StateMatch::Any,
        guard: |_, s, _| s.loss_pct >= 8,
        apply: |_, s, _| {
            Ok((
                VideoQosMemory {
                    state: VideoQosState::SevereCut,
                    moderate_streak: 0,
                    clean_streak: 0,
                    last_change_ms: s.now_ms,
                },
                (Some(VideoQosOp::CutSevere), "severe-loss-cut"),
            ))
        },
    },
    // Confirmed moderate loss (3..8% with sustained streak >= 3 and cooldown elapsed)
    TransitionRule {
        from: StateMatch::Any,
        guard: |m, s, _| {
            s.loss_pct >= 3
                && m.moderate_streak.saturating_add(1) >= MODERATE_STREAK_THRESHOLD
                && s.now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
        },
        apply: |_, s, _| {
            Ok((
                VideoQosMemory {
                    state: VideoQosState::ModerateTrimmed,
                    moderate_streak: 0,
                    clean_streak: 0,
                    last_change_ms: s.now_ms,
                },
                (Some(VideoQosOp::TrimModerate), "confirmed-moderate-loss"),
            ))
        },
    },
    // Observing moderate loss (3..8% before threshold or during cooldown)
    TransitionRule {
        from: StateMatch::Any,
        guard: |_, s, _| s.loss_pct >= 3,
        apply: |m, _, _| {
            Ok((
                VideoQosMemory {
                    state: VideoQosState::ModerateObserving,
                    moderate_streak: m.moderate_streak.saturating_add(1),
                    clean_streak: 0,
                    last_change_ms: m.last_change_ms,
                },
                (None, "observing-moderate-loss"),
            ))
        },
    },
    // Clean sample (< 3%) from non-Clean state after cooldown -> RampUp to Clean
    TransitionRule {
        from: StateMatch::OneOf(NON_CLEAN_STATES),
        guard: |m, s, _| {
            s.loss_pct < 3 && s.now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
        },
        apply: |m, s, _| {
            Ok((
                VideoQosMemory {
                    state: VideoQosState::Clean,
                    moderate_streak: 0,
                    clean_streak: m.clean_streak.saturating_add(1),
                    last_change_ms: s.now_ms,
                },
                (Some(VideoQosOp::RampUp), "clean-link-ramp"),
            ))
        },
    },
    // Steady clean or waiting out cooldown
    TransitionRule {
        from: StateMatch::Any,
        guard: |_, s, _| s.loss_pct < 3,
        apply: |m, _, _| {
            Ok((
                VideoQosMemory {
                    moderate_streak: 0,
                    clean_streak: m.clean_streak.saturating_add(1),
                    ..*m
                },
                (None, "steady-clean"),
            ))
        },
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
        let m0 = VideoQosMemory::initial(0);
        let p1 = apply_qos_sample(m0, VideoQosSample { loss_pct: 5, jitter_ms: 20, now_ms: 4_000 });
        assert_eq!(p1.action, None);
        assert_eq!(p1.next_memory.state, VideoQosState::ModerateObserving);

        let p2 = apply_qos_sample(p1.next_memory, VideoQosSample { loss_pct: 5, jitter_ms: 20, now_ms: 5_000 });
        assert_eq!(p2.action, None);

        let p3 = apply_qos_sample(p2.next_memory, VideoQosSample { loss_pct: 5, jitter_ms: 20, now_ms: 6_000 });
        assert_eq!(p3.action, Some(VideoQosOp::TrimModerate));
        assert_eq!(p3.next_memory.state, VideoQosState::ModerateTrimmed);

        // Within 3s cooldown: clean sample does not ramp yet
        let p4 = apply_qos_sample(p3.next_memory, VideoQosSample { loss_pct: 0, jitter_ms: 10, now_ms: 7_500 });
        assert_eq!(p4.action, None);

        // After 3s cooldown: ramps up cleanly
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
