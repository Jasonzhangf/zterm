//! Pure zero-IO FSM operator for hardware VideoToolbox encoder lifecycle,
//! budget admission, ROI focus priority, and zero-subscriber teardown.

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
        let active = matches!(
            self.state,
            EncoderLifecycleState::ActiveFocused | EncoderLifecycleState::ActiveBackgroundRoi
        );
        [
            EnabledEncoderOp {
                op: EncoderOp::AttachSubscriber,
                enabled: self.state != EncoderLifecycleState::Releasing,
                reason: if self.state == EncoderLifecycleState::Releasing {
                    Some("encoder releasing")
                } else {
                    None
                },
            },
            EnabledEncoderOp {
                op: EncoderOp::DetachSubscriber,
                enabled: self.subscriber_count > 0,
                reason: if self.subscriber_count == 0 {
                    Some("no active subscribers")
                } else {
                    None
                },
            },
            EnabledEncoderOp {
                op: EncoderOp::SetFocusPriority,
                enabled: active,
                reason: if active { None } else { Some("encoder not active") },
            },
            EnabledEncoderOp {
                op: EncoderOp::ReconfigureInPlace,
                enabled: active,
                reason: if active { None } else { Some("encoder not active") },
            },
            EnabledEncoderOp {
                op: EncoderOp::ForceRelease,
                enabled: self.state != EncoderLifecycleState::Idle,
                reason: if self.state == EncoderLifecycleState::Idle {
                    Some("already Idle")
                } else {
                    None
                },
            },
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
    let mut next = memory;
    let mut should_stop_capture = false;

    match event {
        EncoderEvent::SubscriberAttached { is_focused } => {
            if memory.state == EncoderLifecycleState::Releasing {
                return Err("cannot attach while encoder is releasing");
            }
            next.subscriber_count = memory.subscriber_count.saturating_add(1);
            next.is_focused = if memory.subscriber_count == 0 {
                is_focused
            } else {
                memory.is_focused || is_focused
            };
            next.state = if next.is_focused {
                EncoderLifecycleState::ActiveFocused
            } else {
                EncoderLifecycleState::ActiveBackgroundRoi
            };
        }
        EncoderEvent::SubscriberDetached => {
            if memory.subscriber_count == 0 {
                return Err("cannot detach with zero subscribers");
            }
            next.subscriber_count -= 1;
            if next.subscriber_count == 0 {
                next.state = EncoderLifecycleState::Releasing;
                should_stop_capture = true;
            }
        }
        EncoderEvent::FocusChanged { is_focused } => {
            if !matches!(
                memory.state,
                EncoderLifecycleState::ActiveFocused | EncoderLifecycleState::ActiveBackgroundRoi
            ) {
                return Err("cannot change ROI focus when encoder is inactive");
            }
            next.is_focused = is_focused;
            next.state = if is_focused {
                EncoderLifecycleState::ActiveFocused
            } else {
                EncoderLifecycleState::ActiveBackgroundRoi
            };
        }
        EncoderEvent::DemandUpdated { bitrate_bps, fps, gop_sec } => {
            next.target_bitrate_bps = bitrate_bps;
            next.target_fps = fps;
            next.target_gop_sec = gop_sec;
        }
        EncoderEvent::ReleaseConfirmed => {
            next.state = EncoderLifecycleState::Idle;
            next.subscriber_count = 0;
        }
    }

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

        // Attaching while Releasing must be explicitly refused
        assert!(apply_encoder_event(p3.next_memory, EncoderEvent::SubscriberAttached { is_focused: true }).is_err());
    }
}
