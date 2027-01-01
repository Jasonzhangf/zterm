//! Cold-path JSON dispatch handlers for Wave A4 remote-window ops (`47..=50`):
//! `remote_audio`, `atlas_view`, `touch_host_controls`, and `video_quality`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_remote_window::{
    apply_remote_window_video_total_cap, build_drag_swipe_pointer_events,
    build_virtual_pinch_pointer_events, decide_atlas_frame_commit_gate,
    format_remote_audio_stats_summary, is_atlas_slot_quarter_scaled, is_mobile_remote_target,
    is_target_in_atlas_layout, is_touch_screen_host_or_target, is_valid_video_preference,
    migrate_legacy_bitrate_preset, migrate_legacy_multiplier_to_mbps,
    normalize_remote_audio_route_mode, project_atlas_input_point,
    project_tiled_layout_to_canvas_layout, resolve_legacy_multiplier,
    resolve_mobile_stage_aspect_ratio, resolve_near_square_grid, resolve_remote_audio_command,
    resolve_remote_window_video_cap_bps, resolve_touch_fullscreen_chrome_mode,
    resolve_touch_stream_launch_policy, AtlasCommitAction, AtlasCommitReason,
    AtlasFrameCommitGateIn, AtlasNormCropRect, AtlasRectF64, DragSwipeParamsIn,
    RemoteAudioCommand, RemoteAudioCommandIn, RemoteAudioRouteMode, RemoteAudioStatsIn,
    TiledLayoutSlotIn, TiledToCanvasOptions, TouchFullscreenChromeMode, TouchHostControlsPolicy,
    TouchStreamLaunchMode, VideoPreferenceKind, VirtualPinchParamsIn, VirtualPointerEventOut,
    VirtualPointerPhase, DEFAULT_ATLAS_VIEW_POLICY, DEFAULT_REMOTE_AUDIO_POLICY,
    DEFAULT_TOUCH_HOST_CONTROLS_POLICY, DEFAULT_VIDEO_QUALITY_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_REMOTE_AUDIO_EVAL: u32 = 47;
pub const COLD_OP_ATLAS_VIEW_EVAL: u32 = 48;
pub const COLD_OP_TOUCH_HOST_CONTROLS_EVAL: u32 = 49;
pub const COLD_OP_VIDEO_QUALITY_EVAL: u32 = 50;

const WIRE_MOBILE_TARGET_KINDS: &[&str] = &["mobile-display", "android-display"];
const WIRE_MOBILE_COORD_SPACES: &[&str] = &["mobile-display-px", "android-display-px"];
const WIRE_TOUCH_CAPABILITIES: &[&str] = &["touch-host", "android-host"];

const WIRE_TOUCH_HOST_POLICY: TouchHostControlsPolicy<'static> = TouchHostControlsPolicy {
    mobile_target_kinds: WIRE_MOBILE_TARGET_KINDS,
    mobile_coord_spaces: WIRE_MOBILE_COORD_SPACES,
    touch_capabilities: WIRE_TOUCH_CAPABILITIES,
    ..DEFAULT_TOUCH_HOST_CONTROLS_POLICY
};

macro_rules! a4_rw_enum {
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

a4_rw_enum!(WireAudioCmd <-> RemoteAudioCommand { None, Start, Stop });
a4_rw_enum!(WireAudioRoute <-> RemoteAudioRouteMode { RemoteMuteHost, Both, HostOnly });
a4_rw_enum!(WireAtlasAction <-> AtlasCommitAction { HoldFrozenFrame, PaintLiveFrame });
a4_rw_enum!(WireAtlasReason <-> AtlasCommitReason {
    VideoOrLayoutDimsMissing,
    AtlasAspectMismatch,
    SwitchOrExpansionPending,
    AwaitingPostLayoutFrame,
    AlignedLiveFrame,
});
a4_rw_enum!(WireLaunchMode <-> TouchStreamLaunchMode { Tab, FloatingWindow });
a4_rw_enum!(WireChromeMode <-> TouchFullscreenChromeMode { None, ImmersiveThreeButton, StandardQuickbar });
a4_rw_enum!(WirePointerPhase <-> VirtualPointerPhase { Down, Move, Up });
a4_rw_enum!(WireVideoPref <-> VideoPreferenceKind { Smooth, Quality });

// --- 47: remote_audio ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireAudioStats {
    #[serde(default)]
    codec: Option<String>,
    #[serde(default)]
    bitrate_kbps: Option<f64>,
    #[serde(default)]
    jitter_buffer_delay_ms: Option<f64>,
    packets_lost: i64,
    packets_received: i64,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum RemoteAudioReq {
    #[serde(rename_all = "camelCase")]
    Command {
        streaming: bool,
        desired_enabled: bool,
        active: bool,
        route_changed: bool,
        needs_initial_stop: bool,
    },
    #[serde(rename_all = "camelCase")]
    NormalizeRouteMode {
        #[serde(default)]
        raw_mode: Option<String>,
        #[serde(default)]
        auto_enabled: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    FormatStats {
        #[serde(default)]
        audio: Option<WireAudioStats>,
    },
}

// --- 48: atlas_view ---

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireSizeF64 { width: f64, height: f64 }

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireCropRect { nx: f64, ny: f64, nw: f64, nh: f64 }

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireAtlasBounds { x: f64, y: f64, w: f64, h: f64 }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireTiledSlot {
    target_id: String,
    pid: i64,
    nx: f64,
    ny: f64,
    nw: f64,
    nh: f64,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum AtlasViewReq {
    #[serde(rename_all = "camelCase")]
    NearSquareGrid { window_count: i64, cell_w: f64, cell_h: f64 },
    #[serde(rename_all = "camelCase")]
    TargetInLayout {
        slot_target_ids: Vec<String>,
        #[serde(default)]
        target_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    SlotQuarterScaled {
        slots: Vec<WireSizeF64>,
        #[serde(default)]
        target: Option<WireSizeF64>,
    },
    #[serde(rename_all = "camelCase")]
    ProjectInputPoint {
        u: f64,
        v: f64,
        #[serde(default)]
        crop: Option<WireCropRect>,
        atlas_bounds: WireAtlasBounds,
    },
    #[serde(rename_all = "camelCase")]
    ProjectTiledToCanvas {
        slots: Vec<WireTiledSlot>,
        #[serde(default)]
        layout_generation: Option<f64>,
        #[serde(default)]
        atlas_bounds_w: Option<f64>,
        #[serde(default)]
        atlas_bounds_h: Option<f64>,
        #[serde(default)]
        focus_target_id: Option<String>,
        #[serde(default)]
        active_pid: Option<i64>,
        #[serde(default)]
        allowed_target_ids: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    CommitGate {
        video_width: f64,
        video_height: f64,
        layout_width: f64,
        layout_height: f64,
        atlas_bounds_known: bool,
        switch_pending: bool,
        awaiting_fresh_frame: bool,
        has_fresh_frame: bool,
        fresh_frame_timed_out: bool,
        #[serde(default)]
        aspect_tolerance: Option<f64>,
    },
}

// --- 49: touch_host_controls ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum TouchHostReq {
    #[serde(rename_all = "camelCase")]
    IsTarget {
        #[serde(default)]
        video_kind: Option<String>,
        #[serde(default)]
        coord_space: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    IsTouchHostOrTarget {
        #[serde(default)]
        host_capabilities: Vec<String>,
        #[serde(default)]
        video_kind: Option<String>,
        #[serde(default)]
        coord_space: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    LaunchPolicy { is_touch_target: bool },
    #[serde(rename_all = "camelCase")]
    FullscreenChromeMode {
        is_mobile_target: bool,
        pip_active: bool,
        immersive_fullscreen: bool,
    },
    #[serde(rename_all = "camelCase")]
    StageAspectRatio {
        #[serde(default)]
        source_pixel_width: Option<f64>,
        #[serde(default)]
        source_pixel_height: Option<f64>,
        #[serde(default)]
        bound_width: Option<f64>,
        #[serde(default)]
        bound_height: Option<f64>,
        #[serde(default)]
        rotation_deg: u16,
    },
    #[serde(rename_all = "camelCase")]
    VirtualPinchEvents {
        center_norm_x: f64,
        center_norm_y: f64,
        start_spread: f64,
        end_spread: f64,
        #[serde(default)]
        steps: Option<i64>,
        #[serde(default)]
        base_pointer_id: Option<i64>,
        #[serde(default)]
        viewport_width: Option<f64>,
        #[serde(default)]
        viewport_height: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    DragSwipeEvents {
        start_norm_x: f64,
        start_norm_y: f64,
        end_norm_x: f64,
        end_norm_y: f64,
        #[serde(default)]
        steps: Option<i64>,
        #[serde(default)]
        pointer_id: Option<i64>,
        #[serde(default)]
        viewport_width: Option<f64>,
        #[serde(default)]
        viewport_height: Option<f64>,
    },
}

fn pointer_event_to_json(ev: VirtualPointerEventOut) -> serde_json::Value {
    serde_json::json!({
        "phase": WirePointerPhase::from(ev.phase),
        "pointerId": ev.pointer_id,
        "button": if ev.button_left { "left" } else { "none" },
        "buttons": ev.buttons,
        "x": ev.x,
        "y": ev.y,
        "normalizedX": ev.normalized_x,
        "normalizedY": ev.normalized_y,
    })
}

// --- 50: video_quality ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum VideoQualityReq {
    #[serde(rename_all = "camelCase")]
    ApplyTotalCap {
        max_bitrate_bps: f64,
        overview_max_bitrate_bps: f64,
        cap_bps: f64,
    },
    #[serde(rename_all = "camelCase")]
    IsValidPreference {
        #[serde(default)]
        raw: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    MigrateLegacyPreset {
        #[serde(default)]
        raw: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ResolveCapBps { mbps: f64 },
    #[serde(rename_all = "camelCase")]
    ResolveLegacyMultiplier { value: f64 },
    #[serde(rename_all = "camelCase")]
    MigrateLegacyMultiplierToMbps {
        preference: WireVideoPref,
        multiplier: u8,
    },
}

/// Dispatches Wave A4 remote-window cold opcodes (`47..=50`). Returns `None` if unrecognized.
pub(crate) fn dispatch_rw_a4_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_REMOTE_AUDIO_EVAL => Some(run_json(req_bytes, |req: RemoteAudioReq| match req {
            RemoteAudioReq::Command { streaming, desired_enabled, active, route_changed, needs_initial_stop } => {
                let cmd = resolve_remote_audio_command(
                    &DEFAULT_REMOTE_AUDIO_POLICY,
                    RemoteAudioCommandIn { streaming, desired_enabled, active, route_changed, needs_initial_stop },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "command": WireAudioCmd::from(cmd) }))
            }
            RemoteAudioReq::NormalizeRouteMode { raw_mode, auto_enabled } => {
                let mode = normalize_remote_audio_route_mode(
                    &DEFAULT_REMOTE_AUDIO_POLICY, raw_mode.as_deref(), auto_enabled,
                );
                Ok(serde_json::json!({ "mode": WireAudioRoute::from(mode) }))
            }
            RemoteAudioReq::FormatStats { audio } => {
                let stats = audio.as_ref().map(|a| RemoteAudioStatsIn {
                    codec: a.codec.as_deref(),
                    bitrate_kbps: a.bitrate_kbps,
                    jitter_buffer_delay_ms: a.jitter_buffer_delay_ms,
                    packets_lost: a.packets_lost,
                    packets_received: a.packets_received,
                });
                Ok(serde_json::json!({ "summary": format_remote_audio_stats_summary(stats.as_ref()) }))
            }
        })),
        COLD_OP_ATLAS_VIEW_EVAL => Some(run_json(req_bytes, |req: AtlasViewReq| match req {
            AtlasViewReq::NearSquareGrid { window_count, cell_w, cell_h } => {
                let (cols, rows) = resolve_near_square_grid(&DEFAULT_ATLAS_VIEW_POLICY, window_count, cell_w, cell_h);
                Ok(serde_json::json!({ "cols": cols, "rows": rows }))
            }
            AtlasViewReq::TargetInLayout { slot_target_ids, target_id } => {
                let refs: Vec<&str> = slot_target_ids.iter().map(String::as_str).collect();
                Ok(serde_json::json!({ "included": is_target_in_atlas_layout(&refs, target_id.as_deref()) }))
            }
            AtlasViewReq::SlotQuarterScaled { slots, target } => {
                let pairs: Vec<(f64, f64)> = slots.into_iter().map(|s| (s.width, s.height)).collect();
                let tgt = target.map(|t| (t.width, t.height));
                Ok(serde_json::json!({ "quarterScaled": is_atlas_slot_quarter_scaled(&pairs, tgt) }))
            }
            AtlasViewReq::ProjectInputPoint { u, v, crop, atlas_bounds } => {
                let out = project_atlas_input_point(
                    u,
                    v,
                    crop.map(|c| AtlasNormCropRect { nx: c.nx, ny: c.ny, nw: c.nw, nh: c.nh }),
                    AtlasRectF64 { x: atlas_bounds.x, y: atlas_bounds.y, w: atlas_bounds.w, h: atlas_bounds.h },
                );
                Ok(serde_json::json!({ "ax": out.ax, "ay": out.ay, "sx": out.sx, "sy": out.sy }))
            }
            AtlasViewReq::ProjectTiledToCanvas {
                slots, layout_generation, atlas_bounds_w, atlas_bounds_h, focus_target_id, active_pid, allowed_target_ids,
            } => {
                let slot_refs: Vec<TiledLayoutSlotIn<'_>> = slots
                    .iter()
                    .map(|s| TiledLayoutSlotIn { target_id: &s.target_id, pid: s.pid, nx: s.nx, ny: s.ny, nw: s.nw, nh: s.nh })
                    .collect();
                let allowed_refs: Vec<&str> = allowed_target_ids.iter().map(String::as_str).collect();
                let layout = project_tiled_layout_to_canvas_layout(
                    &slot_refs,
                    TiledToCanvasOptions {
                        layout_generation, atlas_bounds_w, atlas_bounds_h,
                        focus_target_id: focus_target_id.as_deref(),
                        active_pid,
                        allowed_target_ids: &allowed_refs,
                    },
                ).map(|p| serde_json::json!({
                    "version": p.version,
                    "layoutGeneration": p.layout_generation,
                    "atlasBoundsKnown": p.atlas_bounds_known,
                    "canvasWidth": p.canvas_width,
                    "canvasHeight": p.canvas_height,
                    "focusTargetId": p.focus_target_id,
                    "windows": p.windows.into_iter().map(|w| serde_json::json!({
                        "windowId": w.window_id,
                        "rect": { "x": w.rect.x, "y": w.rect.y, "width": w.rect.width, "height": w.rect.height },
                        "zIndex": w.z_index,
                    })).collect::<Vec<_>>(),
                }));
                Ok(serde_json::json!({ "layout": layout }))
            }
            AtlasViewReq::CommitGate {
                video_width, video_height, layout_width, layout_height,
                atlas_bounds_known, switch_pending, awaiting_fresh_frame,
                has_fresh_frame, fresh_frame_timed_out, aspect_tolerance,
            } => {
                let out = decide_atlas_frame_commit_gate(
                    &DEFAULT_ATLAS_VIEW_POLICY,
                    AtlasFrameCommitGateIn {
                        video_width, video_height, layout_width, layout_height,
                        atlas_bounds_known, switch_pending, awaiting_fresh_frame,
                        has_fresh_frame, fresh_frame_timed_out, aspect_tolerance,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "action": WireAtlasAction::from(out.action),
                    "reason": WireAtlasReason::from(out.reason),
                }))
            }
        })),
        COLD_OP_TOUCH_HOST_CONTROLS_EVAL => Some(run_json(req_bytes, |req: TouchHostReq| match req {
            TouchHostReq::IsTarget { video_kind, coord_space } => Ok(serde_json::json!({
                "isTarget": is_mobile_remote_target(&WIRE_TOUCH_HOST_POLICY, video_kind.as_deref(), coord_space.as_deref()),
            })),
            TouchHostReq::IsTouchHostOrTarget { host_capabilities, video_kind, coord_space } => {
                let refs: Vec<&str> = host_capabilities.iter().map(String::as_str).collect();
                Ok(serde_json::json!({
                    "isTouch": is_touch_screen_host_or_target(&WIRE_TOUCH_HOST_POLICY, &refs, video_kind.as_deref(), coord_space.as_deref()),
                }))
            }
            TouchHostReq::LaunchPolicy { is_touch_target } => {
                let out = resolve_touch_stream_launch_policy(&WIRE_TOUCH_HOST_POLICY, is_touch_target)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "showFloatingOption": out.show_floating_option,
                    "recommendedLaunchMode": WireLaunchMode::from(out.recommended_launch_mode),
                    "defaultAspectRatio": out.default_aspect_ratio,
                }))
            }
            TouchHostReq::FullscreenChromeMode { is_mobile_target, pip_active, immersive_fullscreen } => {
                let mode = resolve_touch_fullscreen_chrome_mode(
                    &WIRE_TOUCH_HOST_POLICY, is_mobile_target, pip_active, immersive_fullscreen,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "mode": WireChromeMode::from(mode) }))
            }
            TouchHostReq::StageAspectRatio { source_pixel_width, source_pixel_height, bound_width, bound_height, rotation_deg } => Ok(serde_json::json!({
                "aspectRatio": resolve_mobile_stage_aspect_ratio(
                    source_pixel_width, source_pixel_height, bound_width, bound_height, rotation_deg,
                ),
            })),
            TouchHostReq::VirtualPinchEvents {
                center_norm_x, center_norm_y, start_spread, end_spread,
                steps, base_pointer_id, viewport_width, viewport_height,
            } => {
                let events = build_virtual_pinch_pointer_events(VirtualPinchParamsIn {
                    center_norm_x, center_norm_y, start_spread, end_spread,
                    steps, base_pointer_id, viewport_width, viewport_height,
                });
                Ok(serde_json::json!({
                    "events": events.into_iter().map(pointer_event_to_json).collect::<Vec<_>>(),
                }))
            }
            TouchHostReq::DragSwipeEvents {
                start_norm_x, start_norm_y, end_norm_x, end_norm_y,
                steps, pointer_id, viewport_width, viewport_height,
            } => {
                let events = build_drag_swipe_pointer_events(DragSwipeParamsIn {
                    start_norm_x, start_norm_y, end_norm_x, end_norm_y,
                    steps, pointer_id, viewport_width, viewport_height,
                });
                Ok(serde_json::json!({
                    "events": events.into_iter().map(pointer_event_to_json).collect::<Vec<_>>(),
                }))
            }
        })),
        COLD_OP_VIDEO_QUALITY_EVAL => Some(run_json(req_bytes, |req: VideoQualityReq| match req {
            VideoQualityReq::ApplyTotalCap { max_bitrate_bps, overview_max_bitrate_bps, cap_bps } => {
                let (max_b, over_b) = apply_remote_window_video_total_cap(max_bitrate_bps, overview_max_bitrate_bps, cap_bps);
                Ok(serde_json::json!({ "maxBitrateBps": max_b, "overviewMaxBitrateBps": over_b }))
            }
            VideoQualityReq::IsValidPreference { raw } => Ok(serde_json::json!({
                "valid": is_valid_video_preference(&DEFAULT_VIDEO_QUALITY_POLICY, raw.as_deref()),
            })),
            VideoQualityReq::MigrateLegacyPreset { raw } => Ok(serde_json::json!({
                "preference": migrate_legacy_bitrate_preset(&DEFAULT_VIDEO_QUALITY_POLICY, raw.as_deref()).map(WireVideoPref::from),
            })),
            VideoQualityReq::ResolveCapBps { mbps } => Ok(serde_json::json!({
                "capBps": resolve_remote_window_video_cap_bps(&DEFAULT_VIDEO_QUALITY_POLICY, mbps),
            })),
            VideoQualityReq::ResolveLegacyMultiplier { value } => Ok(serde_json::json!({
                "multiplier": resolve_legacy_multiplier(value),
            })),
            VideoQualityReq::MigrateLegacyMultiplierToMbps { preference, multiplier } => Ok(serde_json::json!({
                "mbps": migrate_legacy_multiplier_to_mbps(&DEFAULT_VIDEO_QUALITY_POLICY, preference.into(), multiplier),
            })),
        })),
        _ => None,
    }
}
