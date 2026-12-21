//! Pure zero-IO table-driven FSM operator for Rust server-side VideoQoS congestion & recovery.
//! Enforces sustained-window degradation (3 moderate samples before trim, 3s cooldown)
//! and never downscales resolution on transient loss.

use appsdk_table_engine::{authorize, find_rule};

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
    pub below_ceiling: bool,
    pub queue_overflow_recent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosPlan {
    pub next_memory: VideoQosMemory,
    pub action: Option<VideoQosOp>,
    pub reason: &'static str,
}

#[derive(Clone, Copy)]
pub struct VideoQosTransitionSpecRow {
    streak: Streak,
    pub from: VideoQosState,
    pub op: Option<VideoQosOp>,
    pub guard: fn(&VideoQosMemory, VideoQosSample) -> bool,
    pub to: VideoQosState,
    pub emit: &'static str,
}

pub const QOS_COOLDOWN_MS: u64 = 3_000;
pub const SEVERE_CUT_COOLDOWN_MS: u64 = 2_500;
pub const RAMP_MAX_JITTER_MS: u32 = 250;
pub const MODERATE_STREAK_THRESHOLD: u8 = 3;

use VideoQosState::{Clean, ModerateObserving, ModerateTrimmed, SevereCut};

fn cooldown_elapsed(m: &VideoQosMemory, now_ms: u64) -> bool {
    now_ms.saturating_sub(m.last_change_ms) >= QOS_COOLDOWN_MS
}

fn severe_cooldown_elapsed(m: &VideoQosMemory, now_ms: u64) -> bool {
    now_ms.saturating_sub(m.last_change_ms) >= SEVERE_CUT_COOLDOWN_MS
}

fn can_ramp(m: &VideoQosMemory, now_ms: u64) -> bool {
    cooldown_elapsed(m, now_ms)
}

fn can_ramp_sample(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    cooldown_elapsed(m, s.now_ms)
        && (m.state != Clean || s.below_ceiling)
        && s.jitter_ms < RAMP_MAX_JITTER_MS
        && !s.queue_overflow_recent
}

fn can_trim(m: &VideoQosMemory, now_ms: u64) -> bool {
    m.moderate_streak >= MODERATE_STREAK_THRESHOLD && cooldown_elapsed(m, now_ms)
}

fn trim_after_sample(m: &VideoQosMemory, sample: VideoQosSample) -> bool {
    can_trim(
        &VideoQosMemory {
            moderate_streak: m.moderate_streak.saturating_add(1),
            ..*m
        },
        sample.now_ms,
    )
}

const MODERATE: std::ops::Range<u8> = 3..8;

fn severe_loss_ready(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    s.loss_pct >= MODERATE.end && (m.state != SevereCut || severe_cooldown_elapsed(m, s.now_ms))
}
fn severe_loss_cooling(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    s.loss_pct >= MODERATE.end && m.state == SevereCut && !severe_cooldown_elapsed(m, s.now_ms)
}
fn is_moderate_sample(s: VideoQosSample) -> bool {
    MODERATE.contains(&s.loss_pct) || (s.loss_pct < MODERATE.end && s.queue_overflow_recent)
}
fn confirmed_moderate(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    is_moderate_sample(s) && trim_after_sample(m, s)
}
fn observing_moderate(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    is_moderate_sample(s) && !trim_after_sample(m, s)
}
fn clean_ramp(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    s.loss_pct < MODERATE.start && !s.queue_overflow_recent && can_ramp_sample(m, s)
}
fn steady_clean(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    s.loss_pct < MODERATE.start && !s.queue_overflow_recent && !can_ramp_sample(m, s)
}

use VideoQosTransitionSpecRow as Row;
#[derive(Clone, Copy)]
enum Streak {
    Reset,
    Moderate,
    Clean,
}
type Effect = (Option<VideoQosOp>, &'static str, Streak);
const CUT: Effect = (
    Some(VideoQosOp::CutSevere),
    "severe-loss-cut",
    Streak::Reset,
);
const SEVERE_HOLD: Effect = (None, "severe-loss-cooldown", Streak::Reset);
const TRIM: Effect = (
    Some(VideoQosOp::TrimModerate),
    "confirmed-moderate-loss",
    Streak::Reset,
);
const OBSERVE: Effect = (None, "observing-moderate-loss", Streak::Moderate);
const RAMP: Effect = (Some(VideoQosOp::RampUp), "clean-link-ramp", Streak::Clean);
const STEADY: Effect = (None, "steady-clean", Streak::Clean);

impl Row {
    const fn new(
        from: VideoQosState,
        effect: Effect,
        guard: fn(&VideoQosMemory, VideoQosSample) -> bool,
        to: VideoQosState,
    ) -> Self {
        Self {
            from,
            op: effect.0,
            guard,
            to,
            emit: effect.1,
            streak: effect.2,
        }
    }
}

// @table:transitions object=VideoQos module=qos_fsm initial=Clean
pub const VIDEO_QOS_TRANSITION_SPEC: &[VideoQosTransitionSpecRow] = &[
    Row::new(Clean, CUT, severe_loss_ready, SevereCut),
    Row::new(Clean, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(Clean, OBSERVE, observing_moderate, ModerateObserving),
    Row::new(Clean, RAMP, clean_ramp, Clean),
    Row::new(Clean, STEADY, steady_clean, Clean),
    Row::new(ModerateObserving, CUT, severe_loss_ready, SevereCut),
    Row::new(ModerateObserving, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(
        ModerateObserving,
        OBSERVE,
        observing_moderate,
        ModerateObserving,
    ),
    Row::new(ModerateObserving, RAMP, clean_ramp, Clean),
    Row::new(ModerateObserving, STEADY, steady_clean, ModerateObserving),
    Row::new(ModerateTrimmed, CUT, severe_loss_ready, SevereCut),
    Row::new(ModerateTrimmed, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(
        ModerateTrimmed,
        OBSERVE,
        observing_moderate,
        ModerateObserving,
    ),
    Row::new(ModerateTrimmed, RAMP, clean_ramp, Clean),
    Row::new(ModerateTrimmed, STEADY, steady_clean, ModerateTrimmed),
    Row::new(SevereCut, CUT, severe_loss_ready, SevereCut),
    Row::new(SevereCut, SEVERE_HOLD, severe_loss_cooling, SevereCut),
    Row::new(SevereCut, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(SevereCut, OBSERVE, observing_moderate, ModerateObserving),
    Row::new(SevereCut, RAMP, clean_ramp, Clean),
    Row::new(SevereCut, STEADY, steady_clean, SevereCut),
];

struct Permission {
    op: VideoQosOp,
    allowed: fn(&VideoQosMemory, u64) -> bool,
    denied: &'static str,
}

const PERMISSIONS: [Permission; 3] = [
    Permission {
        op: VideoQosOp::RampUp,
        allowed: can_ramp,
        denied: "cooldown active or already Clean",
    },
    Permission {
        op: VideoQosOp::TrimModerate,
        allowed: can_trim,
        denied: "sustained moderate streak < 3 or cooldown active",
    },
    Permission {
        op: VideoQosOp::CutSevere,
        allowed: |m, now_ms| m.state != SevereCut || severe_cooldown_elapsed(m, now_ms),
        denied: "severe cut cooldown active",
    },
];

impl VideoQosMemory {
    pub fn initial(now_ms: u64) -> Self {
        Self {
            state: Clean,
            moderate_streak: 0,
            clean_streak: 0,
            last_change_ms: now_ms,
        }
    }
}

pub fn enabled_qos_operations(memory: VideoQosMemory, now_ms: u64) -> [EnabledVideoQosOp; 3] {
    PERMISSIONS.each_ref().map(|permission| {
        let reason = authorize(
            &PERMISSIONS,
            |row| row.op == permission.op,
            |row| (row.allowed)(&memory, now_ms),
            permission.denied,
            |_| Ok(()),
        )
        .err();
        EnabledVideoQosOp {
            op: permission.op,
            enabled: reason.is_none(),
            reason,
        }
    })
}

pub(crate) fn evaluate_sample(
    rows: &[VideoQosTransitionSpecRow],
    memory: VideoQosMemory,
    sample: VideoQosSample,
) -> Result<VideoQosPlan, &'static str> {
    let row = find_rule(rows, |r| {
        r.from == memory.state && (r.guard)(&memory, sample)
    })?
    .ok_or("unhandled-qos-sample")?;
    let mut next = VideoQosMemory {
        state: row.to,
        moderate_streak: 0,
        clean_streak: 0,
        last_change_ms: memory.last_change_ms,
    };
    if row.op.is_some() {
        next.last_change_ms = sample.now_ms;
    }
    match row.streak {
        Streak::Moderate => next.moderate_streak = memory.moderate_streak.saturating_add(1),
        Streak::Clean => next.clean_streak = memory.clean_streak.saturating_add(1),
        Streak::Reset => {}
    }
    Ok(VideoQosPlan {
        next_memory: next,
        action: row.op,
        reason: row.emit,
    })
}

pub fn apply_qos_sample(memory: VideoQosMemory, sample: VideoQosSample) -> VideoQosPlan {
    evaluate_sample(VIDEO_QOS_TRANSITION_SPEC, memory, sample).unwrap_or_else(|reason| {
        VideoQosPlan {
            next_memory: memory,
            action: None,
            reason,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_three_moderate_samples_before_trimming_and_respects_cooldown() {
        assert!(!VIDEO_QOS_TRANSITION_SPEC.is_empty());
        let m0 = VideoQosMemory::initial(0);
        let p1 = apply_qos_sample(
            m0,
            VideoQosSample {
                loss_pct: 5,
                jitter_ms: 20,
                now_ms: 4_000,
                below_ceiling: false,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(p1.action, None);
        assert_eq!(p1.next_memory.state, VideoQosState::ModerateObserving);

        let p2 = apply_qos_sample(
            p1.next_memory,
            VideoQosSample {
                loss_pct: 5,
                jitter_ms: 20,
                now_ms: 5_000,
                below_ceiling: false,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(p2.action, None);

        let p3 = apply_qos_sample(
            p2.next_memory,
            VideoQosSample {
                loss_pct: 5,
                jitter_ms: 20,
                now_ms: 6_000,
                below_ceiling: false,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(p3.action, Some(VideoQosOp::TrimModerate));
        assert_eq!(p3.next_memory.state, VideoQosState::ModerateTrimmed);

        let p4 = apply_qos_sample(
            p3.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 10,
                now_ms: 7_500,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(p4.action, None);

        let p5 = apply_qos_sample(
            p4.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 10,
                now_ms: 9_500,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(p5.action, Some(VideoQosOp::RampUp));
        assert_eq!(p5.next_memory.state, VideoQosState::Clean);
    }

    #[test]
    fn clean_state_continues_ramping_until_below_ceiling_clears() {
        let mut mem = VideoQosMemory::initial(0);
        let cut = apply_qos_sample(
            mem,
            VideoQosSample {
                loss_pct: 25,
                jitter_ms: 80,
                now_ms: 1_000,
                below_ceiling: false,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(cut.action, Some(VideoQosOp::CutSevere));
        assert_eq!(cut.next_memory.state, VideoQosState::SevereCut);

        let first_ramp = apply_qos_sample(
            cut.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 5,
                now_ms: 4_100,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(first_ramp.action, Some(VideoQosOp::RampUp));
        assert_eq!(first_ramp.next_memory.state, VideoQosState::Clean);
        mem = first_ramp.next_memory;

        let second_ramp = apply_qos_sample(
            mem,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 5,
                now_ms: 7_200,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(second_ramp.action, Some(VideoQosOp::RampUp));
        assert_eq!(second_ramp.next_memory.state, VideoQosState::Clean);

        let at_ceiling = apply_qos_sample(
            second_ramp.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 5,
                now_ms: 10_500,
                below_ceiling: false,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(at_ceiling.action, None);
    }

    #[test]
    fn severe_loss_cuts_immediately() {
        let m0 = VideoQosMemory::initial(1_000);
        let plan = apply_qos_sample(
            m0,
            VideoQosSample {
                loss_pct: 25,
                jitter_ms: 80,
                now_ms: 1_500,
                below_ceiling: false,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(plan.action, Some(VideoQosOp::CutSevere));
        assert_eq!(plan.next_memory.state, VideoQosState::SevereCut);
    }

    #[test]
    fn severe_cut_enforces_cooldown_on_subsecond_burst_and_allows_cut_after_cooldown() {
        let m0 = VideoQosMemory::initial(0);
        let cut1 = apply_qos_sample(
            m0,
            VideoQosSample {
                loss_pct: 30,
                jitter_ms: 40,
                now_ms: 1_000,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(cut1.action, Some(VideoQosOp::CutSevere));

        let cooling = apply_qos_sample(
            cut1.next_memory,
            VideoQosSample {
                loss_pct: 35,
                jitter_ms: 40,
                now_ms: 1_500,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(cooling.action, None);
        assert_eq!(cooling.reason, "severe-loss-cooldown");
        assert_eq!(cooling.next_memory.state, VideoQosState::SevereCut);

        let cut2 = apply_qos_sample(
            cooling.next_memory,
            VideoQosSample {
                loss_pct: 35,
                jitter_ms: 40,
                now_ms: 3_500,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(cut2.action, Some(VideoQosOp::CutSevere));
    }

    #[test]
    fn high_jitter_or_recent_queue_overflow_suppresses_ramp_without_cutting() {
        let m0 = VideoQosMemory::initial(0);
        let cut = apply_qos_sample(
            m0,
            VideoQosSample {
                loss_pct: 20,
                jitter_ms: 20,
                now_ms: 1_000,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(cut.action, Some(VideoQosOp::CutSevere));

        let high_jitter = apply_qos_sample(
            cut.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: RAMP_MAX_JITTER_MS,
                now_ms: 5_000,
                below_ceiling: true,
                queue_overflow_recent: false,
            },
        );
        assert_eq!(high_jitter.action, None);
        assert_eq!(high_jitter.reason, "steady-clean");

        let recent_overflow = apply_qos_sample(
            cut.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 10,
                now_ms: 5_000,
                below_ceiling: true,
                queue_overflow_recent: true,
            },
        );
        assert_eq!(recent_overflow.action, None);
        assert_eq!(recent_overflow.reason, "observing-moderate-loss");
        assert_eq!(recent_overflow.next_memory.state, VideoQosState::ModerateObserving);

        let ov2 = apply_qos_sample(
            recent_overflow.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 10,
                now_ms: 5_500,
                below_ceiling: true,
                queue_overflow_recent: true,
            },
        );
        let ov3 = apply_qos_sample(
            ov2.next_memory,
            VideoQosSample {
                loss_pct: 0,
                jitter_ms: 10,
                now_ms: 6_000,
                below_ceiling: true,
                queue_overflow_recent: true,
            },
        );
        assert_eq!(ov3.action, Some(VideoQosOp::TrimModerate));
        assert_eq!(ov3.next_memory.state, VideoQosState::ModerateTrimmed);
    }
}
