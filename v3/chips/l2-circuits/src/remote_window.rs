// @chip:circuit-pure
//! L2 remote window composite circuit: codec negotiation, stream/slot FSM,
//! ABR bitrate/FPS ladder, and 3-layer viewport touch geometry mapping.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::geometry::RectI32;
use zterm_v3_l1_remote_window::{
    map_viewport_touch, negotiate_stream_codec, step_abr_control, step_stream_lifecycle,
    AbrControlPolicy, AbrTickIn, CodecFrameIn, CodecNegotiationPolicy, StreamLifecycleIn,
    StreamLifecyclePolicy, ViewportGeometryPolicy, ViewportTouchIn, DEFAULT_ABR_CONTROL_POLICY,
    DEFAULT_CODEC_NEGOTIATION_POLICY, DEFAULT_STREAM_LIFECYCLE_POLICY,
    DEFAULT_VIEWPORT_GEOMETRY_POLICY,
};

pub const REMOTE_WINDOW_CIRCUIT_ID: &str = "l2.remote_window.stream_control";

#[derive(Debug, Clone, Copy)]
pub struct RemoteWindowCircuitPolicy {
    pub codec: CodecNegotiationPolicy<'static>,
    pub stream: StreamLifecyclePolicy<'static>,
    pub abr: AbrControlPolicy<'static>,
    pub viewport: ViewportGeometryPolicy,
}

impl Default for RemoteWindowCircuitPolicy {
    fn default() -> Self {
        Self {
            codec: DEFAULT_CODEC_NEGOTIATION_POLICY,
            stream: DEFAULT_STREAM_LIFECYCLE_POLICY,
            abr: DEFAULT_ABR_CONTROL_POLICY,
            viewport: DEFAULT_VIEWPORT_GEOMETRY_POLICY,
        }
    }
}

/// Borrowed remote window control input passed by reference through the circuit.
#[derive(Debug, Clone, Copy)]
pub struct RemoteWindowRequest<'a> {
    pub header: &'a [u8],
    pub version_text: &'a str,
    pub visible_media_rect: RectI32,
    pub live_window_bounds: RectI32,
    pub now_ms: u64,
    pub stream_token: u64,
    pub seq: u64,
    pub current_bitrate_kbps: u32,
    pub packet_loss_bp: u32,
    pub touch_x_px: i32,
    pub touch_y_px: i32,
    pub prev_ime_inset_px: u32,
    pub next_ime_inset_px: u32,
    pub outer_padding_bottom_px: u32,
    pub phase: u16,
    pub event: u16,
    pub keyframe_present: bool,
    pub live_bounds_fresh: bool,
}

#[derive(Debug, Clone, Copy)]
struct RemoteWindowPipe<'a> {
    req: &'a RemoteWindowRequest<'a>,
    codec_id: u16,
    next_phase: u16,
    next_bitrate_kbps: u32,
    target_fps: u16,
    input_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteWindowCircuitOut {
    pub codec_id: u16,
    pub next_phase: u16,
    pub next_bitrate_kbps: u32,
    pub target_fps: u16,
    pub host_x_px: i32,
    pub host_y_px: i32,
    pub stable_padding_bottom_px: u32,
    pub net_ime_delta_px: i32,
    pub input_enabled: bool,
    pub touch_mapped: bool,
}

const _: () = assert!(core::mem::size_of::<&RemoteWindowRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<RemoteWindowPipe<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<RemoteWindowCircuitOut>() <= 128);

fn rw_negotiate_codec<'a>(
    policy: &RemoteWindowCircuitPolicy,
    req: &'a RemoteWindowRequest<'a>,
) -> Result<RemoteWindowPipe<'a>, String> {
    let gate = negotiate_stream_codec(
        &policy.codec,
        CodecFrameIn {
            header: req.header,
            version_text: req.version_text,
            payload_offset: 4,
            payload_len: req.header.len().saturating_sub(4),
            keyframe_present: req.keyframe_present,
        },
    )
    .map_err(String::from)?;
    Ok(RemoteWindowPipe {
        req,
        codec_id: gate.codec_id,
        next_phase: req.phase,
        next_bitrate_kbps: req.current_bitrate_kbps,
        target_fps: 0,
        input_enabled: false,
    })
}

fn rw_transition_stream<'a>(
    policy: &RemoteWindowCircuitPolicy,
    mut pipe: RemoteWindowPipe<'a>,
) -> Result<RemoteWindowPipe<'a>, String> {
    let out = step_stream_lifecycle(
        &policy.stream,
        StreamLifecycleIn {
            phase: pipe.req.phase,
            event: pipe.req.event,
            seq: pipe.req.seq,
            slot_facts: [false, false, true, true, false, false, true, false],
            stream_token: pipe.req.stream_token,
            allow_step: true,
        },
    )
    .map_err(String::from)?;
    pipe.next_phase = out.next_phase;
    pipe.input_enabled = out.input_enabled;
    Ok(pipe)
}

fn rw_tune_abr<'a>(
    policy: &RemoteWindowCircuitPolicy,
    mut pipe: RemoteWindowPipe<'a>,
) -> Result<RemoteWindowPipe<'a>, String> {
    let abr = step_abr_control(
        &policy.abr,
        AbrTickIn {
            last_fired_ms: None,
            debounce_since_ms: None,
            prev_rtt_ms: Some(20),
            now_ms: pipe.req.now_ms,
            sample_rtt_ms: 25,
            current_bitrate_kbps: pipe.req.current_bitrate_kbps,
            packet_loss_bp: pipe.req.packet_loss_bp,
            attempt: 1,
            pressure_active: pipe.req.packet_loss_bp >= 200,
            recovery_ready: pipe.req.packet_loss_bp < 100,
        },
    )
    .map_err(String::from)?;
    pipe.next_bitrate_kbps = abr.next_bitrate_kbps;
    pipe.target_fps = abr.target_fps;
    Ok(pipe)
}

impl RemoteWindowRequest<'_> {
    fn touch_input(&self) -> ViewportTouchIn {
        ViewportTouchIn {
            visible_media_rect: self.visible_media_rect,
            live_window_bounds: self.live_window_bounds,
            source_w: self.live_window_bounds.w,
            source_h: self.live_window_bounds.h,
            touch_x_px: self.touch_x_px,
            touch_y_px: self.touch_y_px,
            base_pan_y_px: 0,
            prev_ime_inset_px: self.prev_ime_inset_px,
            next_ime_inset_px: self.next_ime_inset_px,
            outer_padding_bottom_px: self.outer_padding_bottom_px,
            ime_visible: self.next_ime_inset_px > 0,
            live_bounds_fresh: self.live_bounds_fresh,
        }
    }
}

fn rw_project_touch<'a>(
    policy: &RemoteWindowCircuitPolicy,
    pipe: RemoteWindowPipe<'a>,
) -> Result<RemoteWindowCircuitOut, String> {
    let mapped = map_viewport_touch(&policy.viewport, pipe.req.touch_input()).map_err(String::from)?;
    Ok(RemoteWindowCircuitOut {
        codec_id: pipe.codec_id,
        next_phase: pipe.next_phase,
        next_bitrate_kbps: pipe.next_bitrate_kbps,
        target_fps: pipe.target_fps,
        host_x_px: mapped.host_x_px,
        host_y_px: mapped.host_y_px,
        stable_padding_bottom_px: mapped.stable_padding_bottom_px,
        net_ime_delta_px: mapped.net_ime_delta_px,
        input_enabled: pipe.input_enabled,
        touch_mapped: mapped.touch_mapped,
    })
}

#[compile_chips(typed)]
pub fn stream_control_circuit<'a>() -> impl CompositeChip<RemoteWindowCircuitPolicy, &'a RemoteWindowRequest<'a>, RemoteWindowCircuitOut> {
    StaticChain::bind_chips(
        "l2.remote_window.stream_control",
        "RemoteWindowCircuitIn",
        "RemoteWindowCircuitOut",
        [
            Chip::new("l0.protocol_gate", "RemoteWindowCircuitIn", "RwCodecPipe", Effect::Pure, rw_negotiate_codec),
            Chip::new("l0.fsm_step", "RwCodecPipe", "RwStreamPipe", Effect::Pure, rw_transition_stream),
            Chip::new("l0.rate_ladder", "RwStreamPipe", "RwAbrPipe", Effect::Pure, rw_tune_abr),
            Chip::new("l0.rect_layout", "RwAbrPipe", "RemoteWindowCircuitOut", Effect::Pure, rw_project_touch),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use zterm_v3_l1_remote_window::{StreamEvent, StreamPhase};

    #[test]
    fn preserves_padding_and_rejects_stale_bounds() {
        let policy = RemoteWindowCircuitPolicy::default();
        let req = RemoteWindowRequest {
            header: b"ZTV3H264\x00\x01",
            version_text: "v3.0.0",
            visible_media_rect: RectI32 { x: 0, y: 0, w: 640, h: 360 },
            live_window_bounds: RectI32 { x: 100, y: 50, w: 1280, h: 720 },
            now_ms: 5_000,
            stream_token: 7,
            seq: 1,
            current_bitrate_kbps: 2_000,
            packet_loss_bp: 50,
            touch_x_px: 320,
            touch_y_px: 180,
            prev_ime_inset_px: 120,
            next_ime_inset_px: 200,
            outer_padding_bottom_px: 34,
            phase: StreamPhase::Capturing as u16,
            event: StreamEvent::FirstFrame as u16,
            keyframe_present: true,
            live_bounds_fresh: true,
        };
        let circuit = stream_control_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert_eq!(out.codec_id, 1);
        assert_eq!(out.next_phase, StreamPhase::Streaming as u16);
        assert!(out.input_enabled && out.touch_mapped);
        assert_eq!(out.stable_padding_bottom_px, 34);
        assert_eq!(out.net_ime_delta_px, 80);

        let stale = RemoteWindowRequest { live_bounds_fresh: false, ..req };
        let circuit2 = stream_control_circuit();
        assert_eq!(circuit2.run(&policy, &stale).unwrap_err(), "STALE_WINDOW_BOUNDS");
    }
}
