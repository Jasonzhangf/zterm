//! Cold-path JSON dispatch handlers for Wave A5 remote-window, file-hub & config-form ops (`57..=60`):
//! `semantics_misc_eval`, `touch_gestures_eval`, `superhub_drop_eval`, `config_form_eval`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_file_hub::{
    decide_super_hub_drop_route, is_image_drop_file, parse_drop_payload_items, DropPayloadItem,
    DropPayloadItemKind, RawDropItemIn, SuperHubDropRouteChoice, SuperHubDropRouteIn,
    SuperHubDropRouteOutcome, DEFAULT_SUPERHUB_DROP_POLICY,
};
use zterm_v3_l1_remote_window::{
    decide_two_finger_tap_action, finalize_remote_window_video_profile, fold_receiver_stats_deltas,
    format_bundle_id_tail, format_remote_window_app_name, has_coherent_two_finger_motion_intent,
    has_dominant_pinch_differential_motion, is_desktop_display_target_id, is_pinch_intent_pair,
    is_virtual_display_stream_target, list_movable_host_apps, measure_two_finger_span,
    read_receiver_inbound_counters, resolve_attachment_batch_download_action,
    resolve_display_app_mover_mode, resolve_image_viewer_touch_move,
    resolve_image_viewer_touch_start, resolve_pointer_projection_ratio,
    resolve_receiver_peer_health, resolve_touch_pair_pointer_down, resolve_touch_pair_pointer_move,
    resolve_touch_pair_pointer_up, resolve_touch_wheel_delta,
    resolve_video_profile_unclamped_source, AttachmentBatchDownloadAction, DisplayAppMoverModeKind,
    GameModeVideoCapsIn, ImageViewerTouchMode, ImageViewerTouchMoveEffect, ImageViewerTouchSession,
    MovableHostAppCandidate, ReceiverPeerHealth, ReceiverRawCounters, ReceiverStatsBaseline,
    RemoteWindowQualityPresetKind, RemoteWindowVideoProfileIn, TouchPairDownIn,
    TouchPairLocalEffectKind, TouchPairMode, TouchPairMoveIn, TouchPairMoveOut, TouchPairSample,
    TouchPairState, TouchPairUpIn, TouchPoint2D, TouchScrollPhase, TwoFingerTapAction,
    TwoFingerTapFactsIn, VideoProfileSourceIn, DEFAULT_SEMANTICS_MISC_POLICY,
    DEFAULT_TOUCH_GESTURES_POLICY,
};
use zterm_v3_l1_workspace_projection::{
    clamp_config_form_number, filter_visible_section_indices, FormSectionGateIn,
    DEFAULT_CONFIG_FORM_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_SEMANTICS_MISC_EVAL: u32 = 57;
pub const COLD_OP_TOUCH_GESTURES_EVAL: u32 = 58;
pub const COLD_OP_SUPERHUB_DROP_EVAL: u32 = 59;
pub const COLD_OP_CONFIG_FORM_EVAL: u32 = 60;

macro_rules! w5_rw_enum {
    ($wire:ident <-> $domain:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum $wire { $($variant),+ }
        impl From<$wire> for $domain {
            fn from(v: $wire) -> Self { match v { $($wire::$variant => $domain::$variant),+ } }
        }
        impl From<$domain> for $wire {
            fn from(v: $domain) -> Self { match v { $($domain::$variant => $wire::$variant),+ } }
        }
    };
}

w5_rw_enum!(WireQualityPreset <-> RemoteWindowQualityPresetKind { Balanced, Sharp, Smooth });
w5_rw_enum!(WirePeerHealth <-> ReceiverPeerHealth { Dead, Disconnected, Healthy, Pending });
w5_rw_enum!(WireMoverMode <-> DisplayAppMoverModeKind { Hidden, PhysicalDisplay, VirtualDisplay });
w5_rw_enum!(WireTapAction <-> TwoFingerTapAction { None, EmitRightClick });
w5_rw_enum!(WirePairMode <-> TouchPairMode {
    Idle, ActionPending, LocalPan, TwoFingerCandidate, TwoFingerScroll, TwoFingerPan, Pinch,
});
w5_rw_enum!(WirePairEffect <-> TouchPairLocalEffectKind {
    None, LocalPanStart, LocalPanMove, LocalPanEnd,
    TwoFingerScrollStart, TwoFingerScrollMove, TwoFingerScrollEnd,
    PinchMove, PinchEnd,
});
w5_rw_enum!(WireScrollPhase <-> TouchScrollPhase { None, Start, Update });
w5_rw_enum!(WireViewerMode <-> ImageViewerTouchMode { None, Pinch, Pan });
w5_rw_enum!(WireBatchDl <-> AttachmentBatchDownloadAction { SaveReady, FetchOriginal, Skip });
w5_rw_enum!(WireDropChoice <-> SuperHubDropRouteChoice {
    OpenRemote, PastePathRemote, SendHub, DirectRemote, FileHub, Cancel,
});
w5_rw_enum!(WireDropOutcome <-> SuperHubDropRouteOutcome {
    UploadAndOpenRemote, UploadAndPastePath, OpenHubTargetPicker,
    DispatchRemotePaste, StageFileHub, Cancel,
});
w5_rw_enum!(WireDropItemKind <-> DropPayloadItemKind { Text, Image, File });

// --- 57: semantics_misc ---

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireGameCaps {
    default_fps: u32,
    max_fps_cap: u32,
    max_bitrate_cap_bps: u64,
    keyframe_interval_sec: u32,
    max_frame_age_ms: u32,
}

#[derive(Debug, Default, Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireCounters {
    #[serde(default)] bytes_received: Option<f64>,
    #[serde(default)] bytes_sent: Option<f64>,
    #[serde(default)] packets_received: Option<f64>,
    #[serde(default)] packets_lost: Option<f64>,
    #[serde(default)] frames_received: Option<f64>,
    #[serde(default)] frames_decoded: Option<f64>,
    #[serde(default)] frames_dropped: Option<f64>,
    #[serde(default)] freeze_count: Option<f64>,
    #[serde(default)] pli_count: Option<f64>,
    #[serde(default)] jitter_buffer_delay: Option<f64>,
    #[serde(default)] jitter_buffer_emitted_count: Option<f64>,
}

impl From<WireCounters> for ReceiverRawCounters {
    fn from(c: WireCounters) -> Self {
        Self {
            bytes_received: c.bytes_received, bytes_sent: c.bytes_sent,
            packets_received: c.packets_received, packets_lost: c.packets_lost,
            frames_received: c.frames_received, frames_decoded: c.frames_decoded,
            frames_dropped: c.frames_dropped, freeze_count: c.freeze_count,
            pli_count: c.pli_count, jitter_buffer_delay: c.jitter_buffer_delay,
            jitter_buffer_emitted_count: c.jitter_buffer_emitted_count,
        }
    }
}

impl From<ReceiverRawCounters> for WireCounters {
    fn from(c: ReceiverRawCounters) -> Self {
        Self {
            bytes_received: c.bytes_received, bytes_sent: c.bytes_sent,
            packets_received: c.packets_received, packets_lost: c.packets_lost,
            frames_received: c.frames_received, frames_decoded: c.frames_decoded,
            frames_dropped: c.frames_dropped, freeze_count: c.freeze_count,
            pli_count: c.pli_count, jitter_buffer_delay: c.jitter_buffer_delay,
            jitter_buffer_emitted_count: c.jitter_buffer_emitted_count,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireStatsBaseline { sampled_at_ms: f64, counters: WireCounters }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireMovableApp {
    video_target_kind: String,
    pid: i64,
    window_id: String,
    is_desktop_display: bool,
    has_composite_windows: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum SemanticsMiscReq {
    #[serde(rename_all = "camelCase")]
    IsDesktopDisplayTarget { #[serde(default)] value: Option<String> },
    #[serde(rename_all = "camelCase")]
    FormatBundleIdTail { bundle_id: String },
    #[serde(rename_all = "camelCase")]
    FormatAppName {
        is_desktop: bool,
        #[serde(default)] owner_name: Option<String>,
        #[serde(default)] app_bundle_id: Option<String>,
        #[serde(default)] title: Option<String>,
        stream_target_id: String,
    },
    #[serde(rename_all = "camelCase")]
    VideoProfileSource {
        preset: WireQualityPreset,
        surface_width: f64,
        surface_height: f64,
        #[serde(default)] device_pixel_ratio: Option<f64>,
        #[serde(default)] capture_width: Option<f64>,
        #[serde(default)] capture_height: Option<f64>,
        resolution_is_native: bool,
    },
    #[serde(rename_all = "camelCase")]
    FinalizeVideoProfile {
        preset: WireQualityPreset,
        surface_width: f64,
        surface_height: f64,
        dpr: f64,
        #[serde(default)] capture_width: Option<f64>,
        #[serde(default)] capture_height: Option<f64>,
        resolution_is_native: bool,
        resolved_width: u32,
        resolved_height: u32,
        #[serde(default)] requested_fps: Option<f64>,
        #[serde(default)] requested_bitrate_bps: Option<f64>,
        scaled_bitrate_bps: u64,
        #[serde(default)] requested_keyframe_interval_sec: Option<f64>,
        #[serde(default)] game_mode_caps: Option<WireGameCaps>,
        normal_max_fps_cap: u32,
    },
    #[serde(rename_all = "camelCase")]
    ReadReceiverCounters { raw: WireCounters },
    #[serde(rename_all = "camelCase")]
    FoldReceiverDeltas {
        #[serde(default)] previous: Option<WireStatsBaseline>,
        counters: WireCounters,
        now_ms: f64,
    },
    #[serde(rename_all = "camelCase")]
    ReceiverPeerHealth {
        #[serde(default)] connection_state: Option<String>,
        #[serde(default)] ice_connection_state: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    IsVirtualDisplayTarget {
        #[serde(default)] app_bundle_id: Option<String>,
        #[serde(default)] window_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DisplayAppMoverMode { is_display: bool, is_virtual: bool },
    #[serde(rename_all = "camelCase")]
    ListMovableHostApps { candidates: Vec<WireMovableApp> },
}

// --- 58: touch_gestures ---

#[derive(Deserialize, Serialize, Clone, Copy)]
struct WirePoint { x: f64, y: f64 }
impl From<WirePoint> for TouchPoint2D {
    fn from(p: WirePoint) -> Self { Self { x: p.x, y: p.y } }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireSample { pointer_id: i32, is_touch: bool, x: f64, y: f64 }
impl From<WireSample> for TouchPairSample {
    fn from(s: WireSample) -> Self { Self { pointer_id: s.pointer_id, is_touch: s.is_touch, x: s.x, y: s.y } }
}

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WirePairState {
    mode: WirePairMode,
    first_pointer_id: i32,
    second_pointer_id: i32,
    first_start_x: f64,
    first_start_y: f64,
    second_start_x: f64,
    second_start_y: f64,
    start_distance: f64,
    start_mid_x: f64,
    start_mid_y: f64,
    last_mid_x: f64,
    last_mid_y: f64,
    last_scale_ratio: f64,
    started_at_ms: f64,
    move_count: u32,
    upgraded_from_local_pan: bool,
    committed: bool,
}

impl From<WirePairState> for TouchPairState {
    fn from(s: WirePairState) -> Self {
        Self {
            mode: s.mode.into(),
            first_pointer_id: s.first_pointer_id, second_pointer_id: s.second_pointer_id,
            first_start_x: s.first_start_x, first_start_y: s.first_start_y,
            second_start_x: s.second_start_x, second_start_y: s.second_start_y,
            start_distance: s.start_distance, start_mid_x: s.start_mid_x, start_mid_y: s.start_mid_y,
            last_mid_x: s.last_mid_x, last_mid_y: s.last_mid_y, last_scale_ratio: s.last_scale_ratio,
            started_at_ms: s.started_at_ms, move_count: s.move_count,
            upgraded_from_local_pan: s.upgraded_from_local_pan, committed: s.committed,
        }
    }
}

impl From<TouchPairState> for WirePairState {
    fn from(s: TouchPairState) -> Self {
        Self {
            mode: s.mode.into(),
            first_pointer_id: s.first_pointer_id, second_pointer_id: s.second_pointer_id,
            first_start_x: s.first_start_x, first_start_y: s.first_start_y,
            second_start_x: s.second_start_x, second_start_y: s.second_start_y,
            start_distance: s.start_distance, start_mid_x: s.start_mid_x, start_mid_y: s.start_mid_y,
            last_mid_x: s.last_mid_x, last_mid_y: s.last_mid_y, last_scale_ratio: s.last_scale_ratio,
            started_at_ms: s.started_at_ms, move_count: s.move_count,
            upgraded_from_local_pan: s.upgraded_from_local_pan, committed: s.committed,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WireMoveOut {
    next_state: WirePairState,
    consumed: bool,
    effect_kind: WirePairEffect,
    effect_pointer_id: i32,
    delta_x: f64,
    delta_y: f64,
    scale_ratio: f64,
    anchor_x: f64,
    anchor_y: f64,
    commit: bool,
    scroll_phase: WireScrollPhase,
    scroll_mid_x: f64,
    scroll_mid_y: f64,
}

impl From<TouchPairMoveOut> for WireMoveOut {
    fn from(out: TouchPairMoveOut) -> Self {
        Self {
            next_state: out.next_state.into(),
            consumed: out.consumed,
            effect_kind: out.effect_kind.into(),
            effect_pointer_id: out.effect_pointer_id,
            delta_x: out.delta_x,
            delta_y: out.delta_y,
            scale_ratio: out.scale_ratio,
            anchor_x: out.anchor_x,
            anchor_y: out.anchor_y,
            commit: out.commit,
            scroll_phase: out.scroll_phase.into(),
            scroll_mid_x: out.scroll_mid_x,
            scroll_mid_y: out.scroll_mid_y,
        }
    }
}

fn move_out_resp(out: TouchPairMoveOut) -> serde_json::Value {
    serde_json::json!({ "moveOut": WireMoveOut::from(out) })
}

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireViewerSession {
    mode: WireViewerMode,
    start_dist: f64,
    start_scale: f64,
    start_x: f64,
    start_y: f64,
    start_pan_x: f64,
    start_pan_y: f64,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum TouchGesturesReq {
    #[serde(rename_all = "camelCase")]
    MeasureSpan { t0: WirePoint, t1: WirePoint },
    #[serde(rename_all = "camelCase")]
    ProjectionRatio { start: WirePoint, current: WirePoint, axis_start: WirePoint, axis_end: WirePoint },
    #[serde(rename_all = "camelCase")]
    IsPinchIntent { first_start: WirePoint, first_current: WirePoint, second_start: WirePoint, second_current: WirePoint, scale_ratio: f64 },
    #[serde(rename_all = "camelCase")]
    CoherentMotionIntent { first_start: WirePoint, first_current: WirePoint, second_start: WirePoint, second_current: WirePoint },
    #[serde(rename_all = "camelCase")]
    DominantPinchDiff { start_mid: WirePoint, current_mid: WirePoint, start_distance: f64, current_distance: f64 },
    #[serde(rename_all = "camelCase")]
    WheelDelta { source_delta: f64, surface_size_px: f64, visible_size_px: f64, scroll_fraction: f64, inverted: bool },
    #[serde(rename_all = "camelCase")]
    TwoFingerTap { is_candidate_mode: bool, upgraded_from_local_pan: bool, right_click_enabled: bool, within_duration: bool, within_drift: bool },
    #[serde(rename_all = "camelCase")]
    PairDown { first: WireSample, second: WireSample, time_ms: f64, pinch_enabled: bool, scroll_enabled: bool, skip_observe: bool },
    #[serde(rename_all = "camelCase")]
    PairMove {
        state: WirePairState, first: WireSample, second: WireSample, time_ms: f64,
        surface_width: f64, surface_height: f64, source_width: f64, source_height: f64,
        scroll_fraction: f64, invert_direction: bool, pinch_enabled: bool, scroll_enabled: bool, pan_enabled: bool,
    },
    #[serde(rename_all = "camelCase")]
    PairUp {
        state: WirePairState, first: WireSample, second: WireSample,
        #[serde(default)] remaining: Option<WireSample>,
        time_ms: f64, remaining_local_pan: bool, right_click_enabled: bool,
    },
    #[serde(rename_all = "camelCase")]
    ImageViewerStart { touches: Vec<WirePoint>, scale: f64, pan_x: f64, pan_y: f64, allow_single_finger_pan: bool },
    #[serde(rename_all = "camelCase")]
    ImageViewerMove { #[serde(default)] session: Option<WireViewerSession>, touches: Vec<WirePoint>, can_pan: bool },
    #[serde(rename_all = "camelCase")]
    BatchDownloadAction { has_original_url: bool, can_fetch: bool },
}

// --- 59: superhub_drop ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireRawDropItem {
    kind: String,
    #[serde(default)] text: Option<String>,
    #[serde(default)] id: Option<String>,
    #[serde(default)] url: Option<String>,
    #[serde(default)] name: Option<String>,
    #[serde(default)] mime_type: Option<String>,
    #[serde(default)] size: Option<f64>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum SuperHubDropReq {
    #[serde(rename_all = "camelCase")]
    Route { has_active_remote_window: bool, choice: WireDropChoice },
    #[serde(rename_all = "camelCase")]
    ParseItems { items: Vec<WireRawDropItem> },
    #[serde(rename_all = "camelCase")]
    IsImageFile { mime_type: String, file_name: String },
}

// --- 60: config_form ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireSectionGate { category: String, has_guard: bool, guard_passed: bool }

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum ConfigFormReq {
    #[serde(rename_all = "camelCase")]
    ClampNumber {
        raw_input: String,
        fallback: i64,
        min: i64,
        #[serde(default)] max: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    VisibleSectionIndices {
        active_category: String,
        group_category: String,
        sections: Vec<WireSectionGate>,
    },
}

/// Dispatches Wave A5 remote-window, file-hub & config-form cold opcodes (`57..=60`).
pub(crate) fn dispatch_wave5_rw_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_SEMANTICS_MISC_EVAL => Some(run_json(req_bytes, |req: SemanticsMiscReq| match req {
            SemanticsMiscReq::IsDesktopDisplayTarget { value } => Ok(serde_json::json!({
                "isDesktop": is_desktop_display_target_id(value.as_deref()),
            })),
            SemanticsMiscReq::FormatBundleIdTail { bundle_id } => Ok(serde_json::json!({
                "name": format_bundle_id_tail(&bundle_id),
            })),
            SemanticsMiscReq::FormatAppName { is_desktop, owner_name, app_bundle_id, title, stream_target_id } => Ok(serde_json::json!({
                "name": format_remote_window_app_name(is_desktop, owner_name.as_deref(), app_bundle_id.as_deref(), title.as_deref(), &stream_target_id),
            })),
            SemanticsMiscReq::VideoProfileSource { preset, surface_width, surface_height, device_pixel_ratio, capture_width, capture_height, resolution_is_native } => {
                let out = resolve_video_profile_unclamped_source(
                    &DEFAULT_SEMANTICS_MISC_POLICY,
                    VideoProfileSourceIn {
                        preset: preset.into(), surface_width, surface_height,
                        device_pixel_ratio, capture_width, capture_height, resolution_is_native,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "dpr": out.dpr,
                    "hasCaptureResolution": out.has_capture_resolution,
                    "unclampedWidth": out.unclamped_width,
                    "unclampedHeight": out.unclamped_height,
                }))
            }
            SemanticsMiscReq::FinalizeVideoProfile {
                preset, surface_width, surface_height, dpr, capture_width, capture_height,
                resolution_is_native, resolved_width, resolved_height, requested_fps,
                requested_bitrate_bps, scaled_bitrate_bps, requested_keyframe_interval_sec,
                game_mode_caps, normal_max_fps_cap,
            } => {
                let out = finalize_remote_window_video_profile(
                    &DEFAULT_SEMANTICS_MISC_POLICY,
                    RemoteWindowVideoProfileIn {
                        preset: preset.into(), surface_width, surface_height, dpr, capture_width, capture_height,
                        resolution_is_native, resolved_width, resolved_height, requested_fps,
                        requested_bitrate_bps, scaled_bitrate_bps, requested_keyframe_interval_sec,
                        game_mode_caps: game_mode_caps.map(|g| GameModeVideoCapsIn {
                            default_fps: g.default_fps, max_fps_cap: g.max_fps_cap,
                            max_bitrate_cap_bps: g.max_bitrate_cap_bps,
                            keyframe_interval_sec: g.keyframe_interval_sec, max_frame_age_ms: g.max_frame_age_ms,
                        }),
                        normal_max_fps_cap,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "preferenceIsSmooth": out.preference_is_smooth,
                    "maxBitrateBps": out.max_bitrate_bps,
                    "maxFrameRateFps": out.max_frame_rate_fps,
                    "maxCaptureWidth": out.max_capture_width,
                    "maxCaptureHeight": out.max_capture_height,
                    "maxFrameAgeMs": out.max_frame_age_ms,
                    "interactionActive": out.interaction_active,
                    "overviewMaxBitrateBps": out.overview_max_bitrate_bps,
                    "overviewMaxFrameRateFps": out.overview_max_frame_rate_fps,
                    "keyframeIntervalSec": out.keyframe_interval_sec,
                    "bitrateRefWidth": out.bitrate_ref_width,
                    "bitrateRefHeight": out.bitrate_ref_height,
                    "gameMode": out.game_mode,
                }))
            }
            SemanticsMiscReq::ReadReceiverCounters { raw } => Ok(serde_json::json!({
                "counters": WireCounters::from(read_receiver_inbound_counters(raw.into())),
            })),
            SemanticsMiscReq::FoldReceiverDeltas { previous, counters, now_ms } => {
                let prev = previous.map(|p| ReceiverStatsBaseline { sampled_at_ms: p.sampled_at_ms, counters: p.counters.into() });
                let curr: ReceiverRawCounters = counters.into();
                let d = fold_receiver_stats_deltas(&DEFAULT_SEMANTICS_MISC_POLICY, prev.as_ref(), &curr, now_ms);
                Ok(serde_json::json!({
                    "deltas": {
                        "elapsedMs": d.elapsed_ms,
                        "receivedBitrateBps": d.received_bitrate_bps,
                        "sentBitrateBps": d.sent_bitrate_bps,
                        "packetLossRatio": d.packet_loss_ratio,
                        "framesReceivedDelta": d.frames_received_delta,
                        "framesDecodedDelta": d.frames_decoded_delta,
                        "framesDroppedDelta": d.frames_dropped_delta,
                        "freezeDelta": d.freeze_delta,
                        "pliDelta": d.pli_delta,
                        "jitterBufferDelayMs": d.jitter_buffer_delay_ms,
                    },
                }))
            }
            SemanticsMiscReq::ReceiverPeerHealth { connection_state, ice_connection_state } => {
                let h = resolve_receiver_peer_health(&DEFAULT_SEMANTICS_MISC_POLICY, connection_state.as_deref(), ice_connection_state.as_deref())
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "health": WirePeerHealth::from(h) }))
            }
            SemanticsMiscReq::IsVirtualDisplayTarget { app_bundle_id, window_id } => Ok(serde_json::json!({
                "isVirtual": is_virtual_display_stream_target(app_bundle_id.as_deref(), window_id.as_deref()),
            })),
            SemanticsMiscReq::DisplayAppMoverMode { is_display, is_virtual } => {
                let out = resolve_display_app_mover_mode(&DEFAULT_SEMANTICS_MISC_POLICY, is_display, is_virtual)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "visible": out.visible,
                    "mode": WireMoverMode::from(out.mode),
                    "defaultFullscreen": out.default_fullscreen,
                    "buttonLabel": out.button_label,
                    "panelTitle": out.panel_title,
                    "itemActionLabel": out.item_action_label,
                }))
            }
            SemanticsMiscReq::ListMovableHostApps { candidates } => {
                let refs: Vec<MovableHostAppCandidate<'_>> = candidates
                    .iter()
                    .map(|c| MovableHostAppCandidate {
                        video_target_kind: &c.video_target_kind, pid: c.pid, window_id: &c.window_id,
                        is_desktop_display: c.is_desktop_display, has_composite_windows: c.has_composite_windows,
                    })
                    .collect();
                Ok(serde_json::json!({ "indices": list_movable_host_apps(&refs) }))
            }
        })),
        COLD_OP_TOUCH_GESTURES_EVAL => Some(run_json(req_bytes, |req: TouchGesturesReq| match req {
            TouchGesturesReq::MeasureSpan { t0, t1 } => Ok(serde_json::json!({
                "span": measure_two_finger_span(t0.into(), t1.into()),
            })),
            TouchGesturesReq::ProjectionRatio { start, current, axis_start, axis_end } => Ok(serde_json::json!({
                "ratio": resolve_pointer_projection_ratio(start.into(), current.into(), axis_start.into(), axis_end.into()),
            })),
            TouchGesturesReq::IsPinchIntent { first_start, first_current, second_start, second_current, scale_ratio } => Ok(serde_json::json!({
                "pinchIntent": is_pinch_intent_pair(first_start.into(), first_current.into(), second_start.into(), second_current.into(), scale_ratio),
            })),
            TouchGesturesReq::CoherentMotionIntent { first_start, first_current, second_start, second_current } => Ok(serde_json::json!({
                "coherent": has_coherent_two_finger_motion_intent(first_start.into(), first_current.into(), second_start.into(), second_current.into()),
            })),
            TouchGesturesReq::DominantPinchDiff { start_mid, current_mid, start_distance, current_distance } => Ok(serde_json::json!({
                "dominant": has_dominant_pinch_differential_motion(start_mid.into(), current_mid.into(), start_distance, current_distance),
            })),
            TouchGesturesReq::WheelDelta { source_delta, surface_size_px, visible_size_px, scroll_fraction, inverted } => Ok(serde_json::json!({
                "delta": resolve_touch_wheel_delta(source_delta, surface_size_px, visible_size_px, scroll_fraction, inverted),
            })),
            TouchGesturesReq::TwoFingerTap { is_candidate_mode, upgraded_from_local_pan, right_click_enabled, within_duration, within_drift } => {
                let action = decide_two_finger_tap_action(
                    &DEFAULT_TOUCH_GESTURES_POLICY,
                    TwoFingerTapFactsIn { is_candidate_mode, upgraded_from_local_pan, right_click_enabled, within_duration, within_drift },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireTapAction::from(action) }))
            }
            TouchGesturesReq::PairDown { first, second, time_ms, pinch_enabled, scroll_enabled, skip_observe } => {
                let out = resolve_touch_pair_pointer_down(
                    &DEFAULT_TOUCH_GESTURES_POLICY,
                    TouchPairDownIn { first: first.into(), second: second.into(), time_ms, pinch_enabled, scroll_enabled, skip_observe },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(move_out_resp(out))
            }
            TouchGesturesReq::PairMove {
                state, first, second, time_ms, surface_width, surface_height,
                source_width, source_height, scroll_fraction, invert_direction,
                pinch_enabled, scroll_enabled, pan_enabled,
            } => {
                let out = resolve_touch_pair_pointer_move(
                    &DEFAULT_TOUCH_GESTURES_POLICY,
                    TouchPairMoveIn {
                        state: state.into(), first: first.into(), second: second.into(), time_ms,
                        surface_width, surface_height, source_width, source_height,
                        scroll_fraction, invert_direction, pinch_enabled, scroll_enabled, pan_enabled,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(move_out_resp(out))
            }
            TouchGesturesReq::PairUp { state, first, second, remaining, time_ms, remaining_local_pan, right_click_enabled } => {
                let out = resolve_touch_pair_pointer_up(
                    &DEFAULT_TOUCH_GESTURES_POLICY,
                    TouchPairUpIn {
                        state: state.into(), first: first.into(), second: second.into(),
                        remaining: remaining.map(Into::into), time_ms, remaining_local_pan, right_click_enabled,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "upOut": {
                        "nextState": WirePairState::from(out.next_state),
                        "consumed": out.consumed,
                        "effectKind": WirePairEffect::from(out.effect_kind),
                        "effectPointerId": out.effect_pointer_id,
                        "scaleRatio": out.scale_ratio,
                        "emitRightClick": out.emit_right_click,
                        "tapMidX": out.tap_mid_x,
                        "tapMidY": out.tap_mid_y,
                    },
                }))
            }
            TouchGesturesReq::ImageViewerStart { touches, scale, pan_x, pan_y, allow_single_finger_pan } => {
                let pts: Vec<TouchPoint2D> = touches.into_iter().map(Into::into).collect();
                let sess = resolve_image_viewer_touch_start(
                    &DEFAULT_TOUCH_GESTURES_POLICY, &pts, scale, pan_x, pan_y, allow_single_finger_pan,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "session": sess.map(|s| WireViewerSession {
                        mode: s.mode.into(), start_dist: s.start_dist, start_scale: s.start_scale,
                        start_x: s.start_x, start_y: s.start_y, start_pan_x: s.start_pan_x, start_pan_y: s.start_pan_y,
                    }),
                }))
            }
            TouchGesturesReq::ImageViewerMove { session, touches, can_pan } => {
                let sess = session.map(|s| ImageViewerTouchSession {
                    mode: s.mode.into(), start_dist: s.start_dist, start_scale: s.start_scale,
                    start_x: s.start_x, start_y: s.start_y, start_pan_x: s.start_pan_x, start_pan_y: s.start_pan_y,
                });
                let pts: Vec<TouchPoint2D> = touches.into_iter().map(Into::into).collect();
                let effect = resolve_image_viewer_touch_move(&DEFAULT_TOUCH_GESTURES_POLICY, sess, &pts, can_pan)
                    .map_err(|_| ERR_BAD_INPUT)?;
                let json = match effect {
                    ImageViewerTouchMoveEffect::None => serde_json::json!({ "kind": "none" }),
                    ImageViewerTouchMoveEffect::Zoom { raw_scale } => serde_json::json!({ "kind": "zoom", "rawScale": raw_scale }),
                    ImageViewerTouchMoveEffect::Pan { next_pan_x, next_pan_y, scale } => serde_json::json!({
                        "kind": "pan", "nextPanX": next_pan_x, "nextPanY": next_pan_y, "scale": scale,
                    }),
                };
                Ok(serde_json::json!({ "effect": json }))
            }
            TouchGesturesReq::BatchDownloadAction { has_original_url, can_fetch } => {
                let action = resolve_attachment_batch_download_action(&DEFAULT_TOUCH_GESTURES_POLICY, has_original_url, can_fetch)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireBatchDl::from(action) }))
            }
        })),
        COLD_OP_SUPERHUB_DROP_EVAL => Some(run_json(req_bytes, |req: SuperHubDropReq| match req {
            SuperHubDropReq::Route { has_active_remote_window, choice } => {
                let out = decide_super_hub_drop_route(
                    &DEFAULT_SUPERHUB_DROP_POLICY,
                    SuperHubDropRouteIn { has_active_remote_window, choice: choice.into() },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "outcome": WireDropOutcome::from(out.outcome) }))
            }
            SuperHubDropReq::ParseItems { items } => {
                let raw: Vec<RawDropItemIn<'_>> = items
                    .iter()
                    .map(|i| RawDropItemIn {
                        kind: &i.kind, text: i.text.as_deref(), id: i.id.as_deref(),
                        url: i.url.as_deref(), name: i.name.as_deref(),
                        mime_type: i.mime_type.as_deref(), size: i.size,
                    })
                    .collect();
                let parsed: Vec<serde_json::Value> = parse_drop_payload_items(&DEFAULT_SUPERHUB_DROP_POLICY, &raw)
                    .into_iter()
                    .map(|item| match item {
                        DropPayloadItem::Text { text } => serde_json::json!({ "kind": "text", "text": text }),
                        DropPayloadItem::Media { kind, id, url, name, mime_type, size } => serde_json::json!({
                            "kind": WireDropItemKind::from(kind), "id": id, "url": url,
                            "name": name, "mimeType": mime_type, "size": size,
                        }),
                    })
                    .collect();
                Ok(serde_json::json!({ "items": parsed }))
            }
            SuperHubDropReq::IsImageFile { mime_type, file_name } => Ok(serde_json::json!({
                "isImage": is_image_drop_file(&DEFAULT_SUPERHUB_DROP_POLICY, &mime_type, &file_name),
            })),
        })),
        COLD_OP_CONFIG_FORM_EVAL => Some(run_json(req_bytes, |req: ConfigFormReq| match req {
            ConfigFormReq::ClampNumber { raw_input, fallback, min, max } => Ok(serde_json::json!({
                "value": clamp_config_form_number(&DEFAULT_CONFIG_FORM_POLICY, &raw_input, fallback, min, max),
            })),
            ConfigFormReq::VisibleSectionIndices { active_category, group_category, sections } => {
                let refs: Vec<FormSectionGateIn<'_>> = sections
                    .iter()
                    .map(|s| FormSectionGateIn { category: &s.category, has_guard: s.has_guard, guard_passed: s.guard_passed })
                    .collect();
                let indices = filter_visible_section_indices(&DEFAULT_CONFIG_FORM_POLICY, &active_category, &group_category, &refs)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "indices": indices }))
            }
        })),
        _ => None,
    }
}
