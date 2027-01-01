//! Pure native media streaming pipeline executor shell (`zterm-v3-exec-media-rs`).
//!
//! # Safety & Verification Redlines
//! - **Dedicated small-window capture only**: capture pipelines MUST bind to a single
//!   dedicated small test/target window with explicit non-empty bounds. Fullscreen capture
//!   and high-entropy snow load generators are strictly forbidden.
//! - **Distinct physical host enforcement**: remote streaming MUST NEVER self-connect.
//!   The client host identity and target daemon host identity must belong to two distinct
//!   physical devices verified prior to connecting.
//! - **Live window bounds at frame time**: host coordinates are always restored from live
//!   window bounds (`live_bounds_fresh == true`), never from stale cached
//!   `windowBoundsTopLeftPx`.
//! - **Deterministic resource cleanup**: callers must tear down window, encoder, socket,
//!   and temp artifacts on normal, error, and timeout exits without disturbing production
//!   host daemons.
//!
//! Every codec, lifecycle FSM, ABR ladder, path ranking, and viewport geometry decision
//! delegates directly to `zterm_v3_l2::run_remote_window_circuit` and
//! `zterm_v3_l1_remote_window`.

use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l0::RouteCandidateIn;
use zterm_v3_l1_remote_window::{pick_stream_path, AbrControlPolicy, DEFAULT_ABR_CONTROL_POLICY};
use zterm_v3_l2::{
    run_remote_window_circuit, RemoteWindowCircuitOut, RemoteWindowCircuitPolicy,
    RemoteWindowRequest,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum MediaExecError {
    #[error("self-connect forbidden: local and peer host identities are identical ('{host_id}')")]
    SelfConnectForbidden { host_id: String },
    #[error("dedicated target window label must be non-empty")]
    EmptyWindowLabel,
    #[error("remote window circuit rejected: {0}")]
    CircuitRejected(String),
    #[error("stream path selection rejected: {0}")]
    PathRejected(&'static str),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaptureTargetDescriptor {
    pub local_host_id: String,
    pub peer_host_id: String,
    pub window_label: String,
    pub small_window_only: bool,
}

/// Dumb PEP shell driving the L2 remote-window composite circuit under strict
/// dedicated-window and distinct-physical-host guards.
pub struct MediaPipelineShell {
    target: CaptureTargetDescriptor,
    circuit_policy: RemoteWindowCircuitPolicy,
    abr_policy: AbrControlPolicy<'static>,
}

impl MediaPipelineShell {
    pub fn try_new(
        local_host_id: impl Into<String>,
        peer_host_id: impl Into<String>,
        window_label: impl Into<String>,
    ) -> Result<Self, MediaExecError> {
        let local_host_id = local_host_id.into();
        let peer_host_id = peer_host_id.into();
        let window_label = window_label.into();

        if local_host_id == peer_host_id {
            return Err(MediaExecError::SelfConnectForbidden {
                host_id: local_host_id,
            });
        }
        if window_label.trim().is_empty() {
            return Err(MediaExecError::EmptyWindowLabel);
        }

        Ok(Self {
            target: CaptureTargetDescriptor {
                local_host_id,
                peer_host_id,
                window_label,
                small_window_only: true,
            },
            circuit_policy: RemoteWindowCircuitPolicy::default(),
            abr_policy: DEFAULT_ABR_CONTROL_POLICY,
        })
    }

    pub fn describe_capture_target(&self) -> &CaptureTargetDescriptor {
        &self.target
    }

    pub fn step_media_control(
        &self,
        request: &RemoteWindowRequest<'_>,
    ) -> Result<RemoteWindowCircuitOut, MediaExecError> {
        run_remote_window_circuit(&self.circuit_policy, request)
            .map_err(MediaExecError::CircuitRejected)
    }

    pub fn rank_stream_path(
        &self,
        candidates: &[RouteCandidateIn],
    ) -> Result<u32, MediaExecError> {
        pick_stream_path(&self.abr_policy, candidates)
            .map(|pick| pick.selected_id)
            .map_err(MediaExecError::PathRejected)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::geometry::RectI32;
    use zterm_v3_l1_remote_window::{StreamEvent, StreamPhase};

    #[test]
    fn rejects_self_connection_and_blank_window_label() {
        assert!(matches!(
            MediaPipelineShell::try_new("studio-a", "studio-a", "win-test-1"),
            Err(MediaExecError::SelfConnectForbidden { .. })
        ));
        assert!(matches!(
            MediaPipelineShell::try_new("phone-b", "studio-a", "   "),
            Err(MediaExecError::EmptyWindowLabel)
        ));
    }

    #[test]
    fn drives_l2_circuit_and_rejects_stale_window_bounds() {
        let shell = MediaPipelineShell::try_new("phone-b", "studio-a", "dedicated-test-win").unwrap();
        assert!(shell.describe_capture_target().small_window_only);

        let req = RemoteWindowRequest {
            header: b"ZTV3H264\x00\x01",
            version_text: "v3.0.0",
            visible_media_rect: RectI32 { x: 0, y: 0, w: 480, h: 270 },
            live_window_bounds: RectI32 { x: 120, y: 60, w: 960, h: 540 },
            now_ms: 4_000,
            stream_token: 3,
            seq: 1,
            current_bitrate_kbps: 4_000,
            packet_loss_bp: 300,
            touch_x_px: 240,
            touch_y_px: 135,
            prev_ime_inset_px: 0,
            next_ime_inset_px: 0,
            outer_padding_bottom_px: 16,
            phase: StreamPhase::Capturing as u16,
            event: StreamEvent::FirstFrame as u16,
            keyframe_present: true,
            live_bounds_fresh: true,
        };
        let out = shell.step_media_control(&req).unwrap();
        assert_eq!(out.codec_id, 1);
        assert_eq!(out.next_phase, StreamPhase::Streaming as u16);
        assert!(out.touch_mapped && out.input_enabled);

        let stale = RemoteWindowRequest {
            live_bounds_fresh: false,
            ..req
        };
        assert_eq!(
            shell.step_media_control(&stale).unwrap_err(),
            MediaExecError::CircuitRejected("STALE_WINDOW_BOUNDS".to_owned())
        );
    }
}
