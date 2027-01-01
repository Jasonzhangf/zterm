//! Pure native video capture & encoder boundary executor shell (`zterm-v3-exec-capture-vt`).
//!
//! Wraps hardware/OS capture and encode frame emission while delegating every
//! stream lifecycle transition, codec/keyframe check, ABR bitrate/FPS ladder step,
//! and live window-bounds freshness guard to `zterm_v3_l1_remote_window`.

use pipeline_runtime::operators::geometry::RectI32;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l0::RouteCandidateIn;
use zterm_v3_l1_remote_window::{
    map_viewport_touch, negotiate_stream_codec, pick_stream_path, step_abr_control,
    step_stream_lifecycle, AbrControlPolicy, AbrTickIn, AbrTickOut, CodecFrameIn, CodecGateOut,
    CodecNegotiationPolicy, StreamEvent, StreamLifecycleIn, StreamLifecycleOut,
    StreamLifecyclePolicy, StreamPhase, ViewportGeometryPolicy, ViewportTouchIn,
    DEFAULT_ABR_CONTROL_POLICY, DEFAULT_CODEC_NEGOTIATION_POLICY, DEFAULT_STREAM_LIFECYCLE_POLICY,
    DEFAULT_VIEWPORT_GEOMETRY_POLICY,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum CaptureExecError {
    #[error("capture policy rejected: {0}")]
    Rejected(&'static str),
    #[error("capture target bounds are empty ({w}x{h})")]
    EmptyWindowBounds { w: u32, h: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaptureFramePlan {
    pub codec_id: u16,
    pub payload_len: usize,
    pub target_bitrate_kbps: u32,
    pub target_fps: u16,
    pub window_w: u32,
    pub window_h: u32,
}

/// Dumb PEP capture session shell coordinating encoder adaptation and frame gating.
pub struct CaptureSessionShell {
    abr_policy: AbrControlPolicy<'static>,
    codec_policy: CodecNegotiationPolicy<'static>,
    stream_policy: StreamLifecyclePolicy<'static>,
    geometry_policy: ViewportGeometryPolicy,
    phase: StreamPhase,
    seq: u64,
    stream_token: u64,
    bitrate_kbps: u32,
    target_fps: u16,
    last_fired_ms: Option<u64>,
    debounce_since_ms: Option<u64>,
    prev_rtt_ms: Option<u64>,
}

impl CaptureSessionShell {
    pub fn new(stream_token: u64, initial_bitrate_kbps: u32) -> Self {
        Self {
            abr_policy: DEFAULT_ABR_CONTROL_POLICY,
            codec_policy: DEFAULT_CODEC_NEGOTIATION_POLICY,
            stream_policy: DEFAULT_STREAM_LIFECYCLE_POLICY,
            geometry_policy: DEFAULT_VIEWPORT_GEOMETRY_POLICY,
            phase: StreamPhase::Idle,
            seq: 0,
            stream_token,
            bitrate_kbps: initial_bitrate_kbps,
            target_fps: 30,
            last_fired_ms: None,
            debounce_since_ms: None,
            prev_rtt_ms: None,
        }
    }

    pub fn phase(&self) -> u16 {
        self.phase as u16
    }

    pub fn current_bitrate_kbps(&self) -> u32 {
        self.bitrate_kbps
    }

    pub fn advance_stream(
        &mut self,
        event: StreamEvent,
        slot_facts: [bool; 8],
        allow_step: bool,
    ) -> Result<StreamLifecycleOut, CaptureExecError> {
        let out = step_stream_lifecycle(
            &self.stream_policy,
            StreamLifecycleIn {
                phase: self.phase as u16,
                event: event as u16,
                seq: self.seq,
                slot_facts,
                stream_token: self.stream_token,
                allow_step,
            },
        )
        .map_err(CaptureExecError::Rejected)?;
        self.seq = out.next_seq;
        self.phase = match out.next_phase {
            0 => StreamPhase::Idle,
            1 => StreamPhase::Negotiating,
            2 => StreamPhase::Capturing,
            3 => StreamPhase::Streaming,
            4 => StreamPhase::Degraded,
            5 => StreamPhase::Paused,
            _ => StreamPhase::Closed,
        };
        Ok(out)
    }

    pub fn update_abr_telemetry(
        &mut self,
        now_ms: u64,
        sample_rtt_ms: u64,
        packet_loss_bp: u32,
        attempt: u32,
        pressure_active: bool,
        recovery_ready: bool,
    ) -> Result<AbrTickOut, CaptureExecError> {
        let out = step_abr_control(
            &self.abr_policy,
            AbrTickIn {
                last_fired_ms: self.last_fired_ms,
                debounce_since_ms: self.debounce_since_ms,
                prev_rtt_ms: self.prev_rtt_ms,
                now_ms,
                sample_rtt_ms,
                current_bitrate_kbps: self.bitrate_kbps,
                packet_loss_bp,
                attempt,
                pressure_active,
                recovery_ready,
            },
        )
        .map_err(CaptureExecError::Rejected)?;
        self.bitrate_kbps = out.next_bitrate_kbps;
        self.target_fps = out.target_fps;
        self.debounce_since_ms = out.next_debounce_since_ms;
        self.prev_rtt_ms = Some(out.smoothed_rtt_ms);
        if out.debounced_trigger {
            self.last_fired_ms = Some(now_ms);
        }
        Ok(out)
    }

    pub fn admit_encoded_frame(
        &self,
        header: &[u8],
        version_text: &str,
        keyframe_present: bool,
        live_window_bounds: RectI32,
        live_bounds_fresh: bool,
    ) -> Result<(CodecGateOut, CaptureFramePlan), CaptureExecError> {
        if live_window_bounds.w == 0 || live_window_bounds.h == 0 {
            return Err(CaptureExecError::EmptyWindowBounds {
                w: live_window_bounds.w,
                h: live_window_bounds.h,
            });
        }
        let codec = negotiate_stream_codec(
            &self.codec_policy,
            CodecFrameIn {
                header,
                version_text,
                payload_offset: 4,
                payload_len: header.len().saturating_sub(4),
                keyframe_present,
            },
        )
        .map_err(CaptureExecError::Rejected)?;

        let bounds_check = map_viewport_touch(
            &self.geometry_policy,
            ViewportTouchIn {
                visible_media_rect: live_window_bounds,
                live_window_bounds,
                source_w: live_window_bounds.w,
                source_h: live_window_bounds.h,
                touch_x_px: live_window_bounds.x,
                touch_y_px: live_window_bounds.y,
                base_pan_y_px: 0,
                prev_ime_inset_px: 0,
                next_ime_inset_px: 0,
                outer_padding_bottom_px: 0,
                ime_visible: false,
                live_bounds_fresh,
            },
        )
        .map_err(CaptureExecError::Rejected)?;

        let plan = CaptureFramePlan {
            codec_id: codec.codec_id,
            payload_len: codec.payload_len,
            target_bitrate_kbps: self.bitrate_kbps,
            target_fps: self.target_fps,
            window_w: bounds_check.fitted_media_rect.w,
            window_h: bounds_check.fitted_media_rect.h,
        };
        Ok((codec, plan))
    }

    pub fn select_capture_path(&self, candidates: &[RouteCandidateIn]) -> Result<u32, CaptureExecError> {
        pick_stream_path(&self.abr_policy, candidates)
            .map(|pick| pick.selected_id)
            .map_err(CaptureExecError::Rejected)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_abr_down_under_pressure_and_refuses_stale_window_bounds() {
        let mut cap = CaptureSessionShell::new(11, 4_000);
        let ready = [false, false, true, true, false, false, true, false];
        cap.advance_stream(StreamEvent::Start, ready, true).unwrap();
        cap.advance_stream(StreamEvent::Negotiated, ready, true).unwrap();
        cap.advance_stream(StreamEvent::FirstFrame, ready, true).unwrap();
        assert_eq!(cap.phase(), StreamPhase::Streaming as u16);

        let first_tick = cap
            .update_abr_telemetry(1_000, 20, 300, 1, true, false)
            .unwrap();
        assert!(!first_tick.debounced_trigger);
        let abr = cap
            .update_abr_telemetry(2_500, 60, 300, 1, true, false)
            .unwrap();
        assert_eq!(abr.next_bitrate_kbps, 2_000);
        assert_eq!(abr.target_fps, 30);

        let bounds = RectI32 { x: 40, y: 80, w: 640, h: 360 };
        let stale = cap.admit_encoded_frame(b"ZTV3H264\x00\x01", "v3.0.0", true, bounds, false);
        assert_eq!(stale.unwrap_err(), CaptureExecError::Rejected("STALE_WINDOW_BOUNDS"));

        let no_kf = cap.admit_encoded_frame(b"ZTV3H264\x00\x01", "v3.0.0", false, bounds, true);
        assert_eq!(no_kf.unwrap_err(), CaptureExecError::Rejected("CODEC_KEYFRAME_REQUIRED"));

        let (codec, plan) = cap
            .admit_encoded_frame(b"ZTV3H264\x00\x01", "v3.0.0", true, bounds, true)
            .unwrap();
        assert_eq!(codec.codec_id, 1);
        assert_eq!(plan.target_bitrate_kbps, 2_000);
        assert_eq!((plan.window_w, plan.window_h), (640, 360));
    }
}
