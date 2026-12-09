//! Pure zero-IO FSM operator for Rust server-side VideoQoS congestion & recovery control.
//! Enforces sustained-window degradation (3 moderate samples before trim, 3s cooldown)
//! and never downscales resolution on transient loss.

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
    let cooldown_ok = now_ms.saturating_sub(memory.last_change_ms) >= QOS_COOLDOWN_MS;
    let ramp_ok = cooldown_ok && memory.state != VideoQosState::Clean;
    let moderate_ok = cooldown_ok && memory.moderate_streak >= MODERATE_STREAK_THRESHOLD;
    let severe_ok = true;

    [
        EnabledVideoQosOp {
            op: VideoQosOp::RampUp,
            enabled: ramp_ok,
            reason: if ramp_ok { None } else { Some("cooldown active or already Clean") },
        },
        EnabledVideoQosOp {
            op: VideoQosOp::TrimModerate,
            enabled: moderate_ok,
            reason: if moderate_ok { None } else { Some("sustained moderate streak < 3 or cooldown active") },
        },
        EnabledVideoQosOp {
            op: VideoQosOp::CutSevere,
            enabled: severe_ok,
            reason: None,
        },
    ]
}

pub fn apply_qos_sample(memory: VideoQosMemory, sample: VideoQosSample) -> VideoQosPlan {
    if sample.loss_pct >= 12 {
        return VideoQosPlan {
            next_memory: VideoQosMemory {
                state: VideoQosState::SevereCut,
                moderate_streak: 0,
                clean_streak: 0,
                last_change_ms: sample.now_ms,
            },
            action: Some(VideoQosOp::CutSevere),
            reason: "severe-loss-cut",
        };
    }

    if sample.loss_pct >= 3 || sample.jitter_ms >= 60 {
        let next_streak = memory.moderate_streak.saturating_add(1);
        let probe_mem = VideoQosMemory {
            state: VideoQosState::ModerateObserving,
            moderate_streak: next_streak,
            clean_streak: 0,
            last_change_ms: memory.last_change_ms,
        };
        let ops = enabled_qos_operations(probe_mem, sample.now_ms);
        if ops[1].enabled {
            return VideoQosPlan {
                next_memory: VideoQosMemory {
                    state: VideoQosState::ModerateTrimmed,
                    moderate_streak: 0,
                    clean_streak: 0,
                    last_change_ms: sample.now_ms,
                },
                action: Some(VideoQosOp::TrimModerate),
                reason: "sustained-moderate-trim",
            };
        }
        return VideoQosPlan {
            next_memory: probe_mem,
            action: None,
            reason: "observing-moderate-loss",
        };
    }

    let ops = enabled_qos_operations(memory, sample.now_ms);
    if ops[0].enabled {
        return VideoQosPlan {
            next_memory: VideoQosMemory {
                state: VideoQosState::Clean,
                moderate_streak: 0,
                clean_streak: memory.clean_streak.saturating_add(1),
                last_change_ms: sample.now_ms,
            },
            action: Some(VideoQosOp::RampUp),
            reason: "clean-link-ramp",
        };
    }

    VideoQosPlan {
        next_memory: VideoQosMemory {
            moderate_streak: 0,
            clean_streak: memory.clean_streak.saturating_add(1),
            ..memory
        },
        action: None,
        reason: "steady-clean",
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
