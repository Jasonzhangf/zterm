//! Pure native virtual microphone lease & audio-frame executor shell (`zterm-v3-exec-virtual-mic`).
//!
//! Guards exclusive virtual-mic PCM routing using monotonic TTL heartbeats and
//! fencing tokens delegated directly to `zterm_v3_l1_remote_window::guard_input_target_lease`.
//! Stale holders or expired leases cannot enqueue PCM frames or mutate active state.

use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l1_remote_window::{
    guard_input_target_lease, InputLeasePolicy, InputTargetLeaseIn, DEFAULT_INPUT_LEASE_POLICY,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum VirtualMicExecError {
    #[error("virtual mic lease rejected (active_gen={active_generation}, expired={expired}, timed_out={timed_out})")]
    LeaseRejected {
        active_generation: u64,
        expired: bool,
        timed_out: bool,
    },
    #[error("audio frame {bytes} exceeds bounded limit {max_bytes}")]
    FrameOversized { bytes: usize, max_bytes: usize },
    #[error("cannot reclaim lease with non-advancing generation {requested} <= {active}")]
    NonAdvancingGeneration { requested: u64, active: u64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioFramePermit {
    pub generation: u64,
    pub stream_window_id: u64,
    pub queued_bytes: usize,
    pub remaining_lease_ms: u64,
}

/// Dumb PEP virtual-mic shell tracking active audio owner generation and frame bounds.
pub struct VirtualMicShell {
    policy: InputLeasePolicy,
    active_generation: u64,
    stream_window_id: u64,
    granted_at_ms: u64,
    last_beat_ms: u64,
    miss_streak: u8,
    active: bool,
    max_frame_bytes: usize,
}

impl VirtualMicShell {
    pub fn new(max_frame_bytes: usize) -> Self {
        Self {
            policy: DEFAULT_INPUT_LEASE_POLICY,
            active_generation: 0,
            stream_window_id: 0,
            granted_at_ms: 0,
            last_beat_ms: 0,
            miss_streak: 0,
            active: false,
            max_frame_bytes,
        }
    }

    pub fn claim_generation(
        &mut self,
        stream_window_id: u64,
        generation: u64,
        now_mono_ms: u64,
    ) -> Result<(), VirtualMicExecError> {
        if generation <= self.active_generation {
            return Err(VirtualMicExecError::NonAdvancingGeneration {
                requested: generation,
                active: self.active_generation,
            });
        }
        self.active_generation = generation;
        self.stream_window_id = stream_window_id;
        self.granted_at_ms = now_mono_ms;
        self.last_beat_ms = now_mono_ms;
        self.miss_streak = 0;
        self.active = true;
        Ok(())
    }

    pub fn heartbeat(&mut self, caller_generation: u64, now_mono_ms: u64) -> Result<u64, VirtualMicExecError> {
        let verdict = guard_input_target_lease(
            &self.policy,
            InputTargetLeaseIn {
                now_mono_ms,
                granted_at_ms: self.granted_at_ms,
                last_beat_ms: self.last_beat_ms,
                active_generation: self.active_generation,
                caller_generation,
                target_window_id: self.stream_window_id,
                miss_streak: self.miss_streak,
                active: self.active,
                has_live_bounds: true,
            },
        );
        if !verdict.admitted {
            return Err(VirtualMicExecError::LeaseRejected {
                active_generation: verdict.effective_generation,
                expired: verdict.expired,
                timed_out: verdict.timed_out,
            });
        }
        self.last_beat_ms = now_mono_ms;
        self.miss_streak = 0;
        Ok(verdict.remaining_ms)
    }

    pub fn release(&mut self, caller_generation: u64) -> bool {
        if caller_generation == self.active_generation && self.active {
            self.active = false;
            true
        } else {
            false
        }
    }

    pub fn submit_audio_frame(
        &self,
        caller_generation: u64,
        now_mono_ms: u64,
        pcm_bytes: &[u8],
    ) -> Result<AudioFramePermit, VirtualMicExecError> {
        if pcm_bytes.len() > self.max_frame_bytes {
            return Err(VirtualMicExecError::FrameOversized {
                bytes: pcm_bytes.len(),
                max_bytes: self.max_frame_bytes,
            });
        }
        let verdict = guard_input_target_lease(
            &self.policy,
            InputTargetLeaseIn {
                now_mono_ms,
                granted_at_ms: self.granted_at_ms,
                last_beat_ms: self.last_beat_ms,
                active_generation: self.active_generation,
                caller_generation,
                target_window_id: self.stream_window_id,
                miss_streak: self.miss_streak,
                active: self.active,
                has_live_bounds: true,
            },
        );
        if !verdict.admitted {
            return Err(VirtualMicExecError::LeaseRejected {
                active_generation: verdict.effective_generation,
                expired: verdict.expired,
                timed_out: verdict.timed_out,
            });
        }
        Ok(AudioFramePermit {
            generation: verdict.effective_generation,
            stream_window_id: self.stream_window_id,
            queued_bytes: pcm_bytes.len(),
            remaining_lease_ms: verdict.remaining_ms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_monotonic_generation_fencing_and_ttl_expiry() {
        let mut mic = VirtualMicShell::new(1_920);
        let pcm = vec![0u8; 640];

        // Unclaimed lease rejects writes.
        assert!(matches!(
            mic.submit_audio_frame(1, 100, &pcm),
            Err(VirtualMicExecError::LeaseRejected { .. })
        ));

        mic.claim_generation(55, 1, 1_000).unwrap();
        let permit = mic.submit_audio_frame(1, 1_200, &pcm).unwrap();
        assert_eq!((permit.generation, permit.queued_bytes), (1, 640));

        // Oversized audio buffer fails closed.
        let oversized = vec![0u8; 2_048];
        assert!(matches!(
            mic.submit_audio_frame(1, 1_300, &oversized),
            Err(VirtualMicExecError::FrameOversized { .. })
        ));

        // Stale holder after claim advance is fenced out.
        mic.claim_generation(56, 2, 1_500).unwrap();
        assert!(matches!(
            mic.submit_audio_frame(1, 1_600, &pcm),
            Err(VirtualMicExecError::LeaseRejected { active_generation: 2, .. })
        ));
        assert!(!mic.release(1));

        // Expired TTL blocks even the current holder until renewed/reclaimed.
        assert!(matches!(
            mic.submit_audio_frame(2, 10_000, &pcm),
            Err(VirtualMicExecError::LeaseRejected { expired: true, .. })
        ));
    }
}
