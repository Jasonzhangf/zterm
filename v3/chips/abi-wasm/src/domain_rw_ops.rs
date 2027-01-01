//! Cold-path JSON dispatch handlers for Wave A3 remote-window ops (`40..=46`):
//! `host_stream_control`, `webrtc_diagnostics`, `stage_misc`, `overlay_geometry`,
//! bottom docks, overlay helpers, and message pipeline admission.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_remote_window::{
    are_host_stream_controls_equal, can_pipeline_reliable_input, clamp_float_range,
    clamp_fullscreen_viewport, compute_display_pixels, decide_bottom_quick_strip_order,
    decide_bottom_quick_strip_visibility, decide_composer_enter_action,
    decide_dock_occlusion_plan, decide_pc_key_dispatch, derive_scaled_stage_font_tier_config,
    extract_host_stream_control_from_relay_apps, extract_webrtc_stats_snapshot,
    format_remote_window_quality_profile, format_remote_window_route_latency,
    format_remote_window_sender_degraded_suffix, format_remote_window_stage_label,
    format_target_subtitle, is_window_on_active_transmission_page, normalize_gamepad_axis,
    normalize_host_stream_control_descriptor, normalize_stage_font_tier_id,
    resolve_active_webrtc_candidate_pair, resolve_aspect_rect_f64,
    resolve_atlas_strategy_from_axes, resolve_floating_overlay_bounds,
    resolve_fullscreen_manual_upward_lift_allowance_px, resolve_host_stream_control_descriptor,
    resolve_locked_mode, resolve_remote_window_focused_video_style,
    resolve_remote_window_route_label, resolve_settled_display_source_size,
    resolve_split_projection_surface, resolve_webrtc_data_channel_role,
    resolve_webrtc_peer_connection_state_action, validate_virtual_display_dimensions,
    AtlasBandwidthStrategyKind, ClampRectF64, ComposerEnterAction, DockOcclusionMode,
    FullscreenViewportF64, HostStreamControlDescriptor, HostStreamControlField,
    HostStreamControlKind, HostStreamControlOption, HostStreamControlScope,
    HostStreamControlSource, HostStreamControlStatus, HostVirtualDisplayPreset, LockedModeKind,
    PcKeyDispatchAction, QualityProfileIn, QuickStripOrder, RelayMediaAppCandidate,
    SettledDisplaySourceIn, StageFontTierId, StageRectF64, SurfaceSizeF64,
    TransmissionWindowCandidate, WebRtcInputChannelSlot, WebRtcPeerConnectionLifecycleAction,
    WebRtcStatsReportIn, DEFAULT_HOST_STREAM_CONTROL_POLICY, DEFAULT_OVERLAY_GEOMETRY_POLICY,
    DEFAULT_OVERLAY_HELPERS_POLICY, DEFAULT_STAGE_MISC_POLICY, DEFAULT_WEBRTC_DIAGNOSTICS_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_HOST_STREAM_CONTROL_EVAL: u32 = 40;
pub const COLD_OP_WEBRTC_DIAGNOSTICS_EVAL: u32 = 41;
pub const COLD_OP_REMOTE_WINDOW_STAGE_MISC_EVAL: u32 = 42;
pub const COLD_OP_REMOTE_WINDOW_OVERLAY_GEOMETRY_EVAL: u32 = 43;
pub const COLD_OP_REMOTE_WINDOW_BOTTOM_DOCKS_EVAL: u32 = 44;
pub const COLD_OP_REMOTE_WINDOW_OVERLAY_HELPERS_EVAL: u32 = 45;
pub const COLD_OP_REMOTE_WINDOW_MESSAGE_MISC_EVAL: u32 = 46;

macro_rules! rw_enum {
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

rw_enum!(WireHscScope <-> HostStreamControlScope { Group, Stream, Host });
rw_enum!(WireHscKind <-> HostStreamControlKind { Enum, Toggle });
rw_enum!(WireHscStatus <-> HostStreamControlStatus { HostAuthoritative, AwaitingHostSync });
rw_enum!(WireHscSource <-> HostStreamControlSource { LiveStream, RelayHeartbeat, None });
rw_enum!(WireDcSlot <-> WebRtcInputChannelSlot { ReliableInput, FastInput });
rw_enum!(WirePcAction <-> WebRtcPeerConnectionLifecycleAction { ClearGrace, StartGrace, FailImmediately, Ignore });
rw_enum!(WireFontTier <-> StageFontTierId { Small, Medium, Large });
rw_enum!(WireAtlasStrategy <-> AtlasBandwidthStrategyKind {
    UniformNative, PrimaryQuarter, PrimaryHighFps, PrimaryQuarterLowFps, ExtremeDynamicScale,
});
rw_enum!(WireLockedMode <-> LockedModeKind { Unlocked, LockedFullscreen, LockedFloating });
rw_enum!(WireComposerEnter <-> ComposerEnterAction { Ignore, SubmitDraft, SendRemoteEnter });
rw_enum!(WireDockMode <-> DockOcclusionMode {
    ZeroLandscapeFloating, PcKeyboardMeasuredDominant, PcKeyboardFallbackDominant, BaseDockOcclusion,
});
rw_enum!(WirePcKeyAction <-> PcKeyDispatchAction {
    SuppressRecentSwipe, DropUnreadyChannel, DispatchAndClearStickyMods, DispatchKeepMods,
});
rw_enum!(WireStripOrder <-> QuickStripOrder { UserFirst, PrimaryFirst });

// --- 40: host_stream_control ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireHscOption {
    value: String,
    label: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    disabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireHscField {
    key: String,
    label: String,
    scope: WireHscScope,
    kind: WireHscKind,
    #[serde(default)]
    options: Vec<WireHscOption>,
    #[serde(default)]
    current_value_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireHscPreset {
    label: String,
    width: i64,
    height: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireHscDescriptor {
    schema_version: i64,
    revision: i64,
    digest: String,
    #[serde(default)]
    capabilities: Vec<String>,
    #[serde(default)]
    group_controls: Vec<WireHscField>,
    #[serde(default)]
    stream_controls: Vec<WireHscField>,
    #[serde(default)]
    virtual_display_presets: Vec<WireHscPreset>,
    #[serde(default)]
    active_groups_json: Option<String>,
    #[serde(default)]
    current_state_json: Option<String>,
}

impl From<WireHscDescriptor> for HostStreamControlDescriptor {
    fn from(d: WireHscDescriptor) -> Self {
        let map_field = |f: WireHscField| HostStreamControlField {
            key: f.key,
            label: f.label,
            scope: f.scope.into(),
            kind: f.kind.into(),
            options: f.options.into_iter().map(|o| HostStreamControlOption {
                value: o.value, label: o.label, description: o.description, disabled: o.disabled,
            }).collect(),
            current_value_json: f.current_value_json,
        };
        Self {
            schema_version: d.schema_version,
            revision: d.revision,
            digest: d.digest,
            capabilities: d.capabilities,
            group_controls: d.group_controls.into_iter().map(map_field).collect(),
            stream_controls: d.stream_controls.into_iter().map(map_field).collect(),
            virtual_display_presets: d.virtual_display_presets.into_iter().map(|p| HostVirtualDisplayPreset {
                label: p.label, width: p.width, height: p.height,
            }).collect(),
            active_groups_json: d.active_groups_json,
            current_state_json: d.current_state_json,
        }
    }
}

impl From<HostStreamControlDescriptor> for WireHscDescriptor {
    fn from(d: HostStreamControlDescriptor) -> Self {
        let map_field = |f: HostStreamControlField| WireHscField {
            key: f.key,
            label: f.label,
            scope: f.scope.into(),
            kind: f.kind.into(),
            options: f.options.into_iter().map(|o| WireHscOption {
                value: o.value, label: o.label, description: o.description, disabled: o.disabled,
            }).collect(),
            current_value_json: f.current_value_json,
        };
        Self {
            schema_version: d.schema_version,
            revision: d.revision,
            digest: d.digest,
            capabilities: d.capabilities,
            group_controls: d.group_controls.into_iter().map(map_field).collect(),
            stream_controls: d.stream_controls.into_iter().map(map_field).collect(),
            virtual_display_presets: d.virtual_display_presets.into_iter().map(|p| WireHscPreset {
                label: p.label, width: p.width, height: p.height,
            }).collect(),
            active_groups_json: d.active_groups_json,
            current_state_json: d.current_state_json,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WireRelayApp {
    app_id: String,
    status: String,
    #[serde(default)]
    stream_control: Option<WireHscDescriptor>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum HscReq {
    #[serde(rename_all = "camelCase")]
    Normalize { raw: WireHscDescriptor },
    #[serde(rename_all = "camelCase")]
    ExtractRelay { apps: Vec<WireRelayApp> },
    #[serde(rename_all = "camelCase")]
    Resolve {
        #[serde(default)]
        live_control: Option<WireHscDescriptor>,
        #[serde(default)]
        relay_host_control: Option<WireHscDescriptor>,
    },
    #[serde(rename_all = "camelCase")]
    Equal {
        #[serde(default)]
        a: Option<WireHscDescriptor>,
        #[serde(default)]
        b: Option<WireHscDescriptor>,
    },
}

// --- 41: webrtc_diagnostics ---

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WireStatsReport {
    report_type: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    bytes_received: Option<f64>,
    #[serde(default)]
    bytes_sent: Option<f64>,
    #[serde(default)]
    packets_lost: Option<f64>,
    #[serde(default)]
    packets_received: Option<f64>,
    #[serde(default)]
    freeze_count: Option<f64>,
    #[serde(default)]
    pli_count: Option<f64>,
    #[serde(default)]
    frames_decoded: Option<f64>,
    #[serde(default)]
    frames_dropped: Option<f64>,
    #[serde(default)]
    frames_per_second: Option<f64>,
    #[serde(default)]
    frame_width: Option<f64>,
    #[serde(default)]
    frame_height: Option<f64>,
    #[serde(default)]
    jitter: Option<f64>,
    #[serde(default)]
    jitter_buffer_delay: Option<f64>,
    #[serde(default)]
    jitter_buffer_emitted_count: Option<f64>,
    #[serde(default)]
    concealed_samples: Option<f64>,
    #[serde(default)]
    total_samples_received: Option<f64>,
    #[serde(default)]
    codec_id: Option<String>,
    #[serde(default)]
    mime_type: Option<String>,
    #[serde(default)]
    selected_candidate_pair_id: Option<String>,
    #[serde(default)]
    selected: bool,
    #[serde(default)]
    nominated: bool,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    current_round_trip_time: Option<f64>,
    #[serde(default)]
    available_incoming_bitrate: Option<f64>,
    #[serde(default)]
    local_candidate_id: Option<String>,
    #[serde(default)]
    remote_candidate_id: Option<String>,
    #[serde(default)]
    address: Option<String>,
    #[serde(default)]
    ip: Option<String>,
    #[serde(default)]
    candidate_type: Option<String>,
}

impl From<WireStatsReport> for WebRtcStatsReportIn {
    fn from(r: WireStatsReport) -> Self {
        Self {
            report_type: r.report_type, id: r.id, kind: r.kind,
            bytes_received: r.bytes_received, bytes_sent: r.bytes_sent,
            packets_lost: r.packets_lost, packets_received: r.packets_received,
            freeze_count: r.freeze_count, pli_count: r.pli_count,
            frames_decoded: r.frames_decoded, frames_dropped: r.frames_dropped,
            frames_per_second: r.frames_per_second, frame_width: r.frame_width,
            frame_height: r.frame_height, jitter: r.jitter,
            jitter_buffer_delay: r.jitter_buffer_delay,
            jitter_buffer_emitted_count: r.jitter_buffer_emitted_count,
            concealed_samples: r.concealed_samples, total_samples_received: r.total_samples_received,
            codec_id: r.codec_id, mime_type: r.mime_type,
            selected_candidate_pair_id: r.selected_candidate_pair_id,
            selected: r.selected, nominated: r.nominated, state: r.state,
            current_round_trip_time: r.current_round_trip_time,
            available_incoming_bitrate: r.available_incoming_bitrate,
            local_candidate_id: r.local_candidate_id, remote_candidate_id: r.remote_candidate_id,
            address: r.address, ip: r.ip, candidate_type: r.candidate_type,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum WebRtcDiagReq {
    #[serde(rename_all = "camelCase")]
    DataChannelRole { label: Option<String> },
    #[serde(rename_all = "camelCase")]
    PeerStateAction { connection_state: Option<String> },
    #[serde(rename_all = "camelCase")]
    ExtractStats { reports: Vec<WireStatsReport> },
    #[serde(rename_all = "camelCase")]
    ActiveCandidatePair {
        reports: Vec<WireStatsReport>,
        #[serde(default)]
        explicit_pair_id: Option<String>,
    },
}

// --- 42: stage_misc ---

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireStageRect { x: f64, y: f64, width: f64, height: f64 }

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum StageMiscReq {
    #[serde(rename_all = "camelCase")]
    NormalizeFontTier { raw: Option<String> },
    #[serde(rename_all = "camelCase")]
    DeriveFontTierConfig { base_w: f64, base_h: f64 },
    #[serde(rename_all = "camelCase")]
    WindowOnActivePage {
        width: f64,
        height: f64,
        #[serde(default)]
        x: Option<f64>,
        #[serde(default)]
        y: Option<f64>,
        #[serde(default)]
        display_id: Option<String>,
        #[serde(default)]
        is_on_screen: Option<bool>,
        #[serde(default)]
        active_display_bounds: Option<WireStageRect>,
        #[serde(default)]
        active_display_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ComputeDisplayPixels { screen_w: f64, screen_h: f64, device_pixel_ratio: f64 },
    #[serde(rename_all = "camelCase")]
    ValidateVirtualDisplay { width: f64, height: f64 },
    #[serde(rename_all = "camelCase")]
    NormalizeGamepadAxis {
        #[serde(default)]
        value: Option<f64>,
        #[serde(default)]
        invert_y: bool,
        #[serde(default)]
        deadzone: f64,
    },
    #[serde(rename_all = "camelCase")]
    AtlasStrategy {
        secondary_quarter_scale: bool,
        secondary_low_fps: bool,
        dynamic_weak_net_scale: bool,
    },
}

// --- 43: overlay_geometry ---

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireSurface {
    width: f64,
    height: f64,
    #[serde(default)]
    clip_height: Option<f64>,
}

impl From<WireSurface> for SurfaceSizeF64 {
    fn from(s: WireSurface) -> Self { Self { width: s.width, height: s.height, clip_height: s.clip_height } }
}
impl From<SurfaceSizeF64> for WireSurface {
    fn from(s: SurfaceSizeF64) -> Self { Self { width: s.width, height: s.height, clip_height: s.clip_height } }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireClampRect { left: f64, top: f64, right: f64, bottom: f64 }

impl From<WireClampRect> for ClampRectF64 {
    fn from(r: WireClampRect) -> Self { Self { left: r.left, top: r.top, right: r.right, bottom: r.bottom } }
}

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct WireFullscreenVp { scale: f64, pan_x: f64, pan_y: f64 }

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum OverlayGeomReq {
    #[serde(rename_all = "camelCase")]
    ClampFloat { value: f64, min: f64, max: f64 },
    #[serde(rename_all = "camelCase")]
    SplitProjectionSurface {
        #[serde(default)]
        surface: Option<WireSurface>,
        #[serde(default)]
        source: Option<WireSurface>,
    },
    #[serde(rename_all = "camelCase")]
    FloatingBounds {
        viewport: WireClampRect,
        container: WireClampRect,
        overlay: WireSurface,
        margin: f64,
        top_safe_margin: f64,
    },
    #[serde(rename_all = "camelCase")]
    AspectRect { surface: WireSurface, source: WireSurface, is_fill_mode: bool },
    #[serde(rename_all = "camelCase")]
    UpwardLiftAllowance {
        #[serde(default)]
        surface: Option<WireSurface>,
        width_fit: bool,
        lock_fullscreen_viewport: bool,
    },
    #[serde(rename_all = "camelCase")]
    ClampFullscreenViewport {
        viewport: WireFullscreenVp,
        #[serde(default)]
        surface: Option<WireSurface>,
        #[serde(default)]
        source: Option<WireSurface>,
        is_fill_mode: bool,
        keyboard_pan_allowance_px: f64,
        upward_lift_allowance_px: f64,
    },
    #[serde(rename_all = "camelCase")]
    SettledDisplaySource {
        #[serde(default)]
        target_bounds: Option<WireSurface>,
        #[serde(default)]
        receiver_frame_size: Option<WireSurface>,
        #[serde(default)]
        focused_window_slot: Option<WireSurface>,
        #[serde(default)]
        last_committed_size: Option<WireSurface>,
        has_composite_expectation: bool,
        has_decoded_frame: bool,
    },
    #[serde(rename_all = "camelCase")]
    FocusedVideoStyle {
        canvas_w: f64, canvas_h: f64, slot_ox: f64, slot_oy: f64,
        slot_w: f64, slot_h: f64, content_w: f64, content_h: f64,
        has_overview_stream: bool,
    },
}

// --- 44: bottom_docks ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum BottomDocksReq {
    #[serde(rename_all = "camelCase")]
    ComposerEnter {
        input_blocked: bool,
        is_composing: bool,
        has_non_empty_draft: bool,
        can_send_direct_enter: bool,
    },
    #[serde(rename_all = "camelCase")]
    DockOcclusion {
        landscape_floating: bool,
        base_occlusion_px: u32,
        pc_keyboard_open: bool,
        pc_keyboard_floating: bool,
        pc_measured_height_px: u32,
    },
    #[serde(rename_all = "camelCase")]
    PcKeyDispatch {
        can_send_input: bool,
        elapsed_since_swipe_ms: u64,
        has_sticky_mods: bool,
        pc_combo_mode: bool,
    },
    #[serde(rename_all = "camelCase")]
    QuickStripVisibility {
        suppress_corner_triggers: bool,
        pc_keyboard_open: bool,
        has_open_corner: bool,
        show_input_card: bool,
        has_strip_content: bool,
    },
    #[serde(rename_all = "camelCase")]
    QuickStripOrder { ime_open: bool },
}

// --- 45: overlay_helpers ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum OverlayHelpersReq {
    #[serde(rename_all = "camelCase")]
    StageLabel { status: String },
    #[serde(rename_all = "camelCase")]
    RouteLabel {
        #[serde(default)]
        resolved_path: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TargetSubtitle {
        #[serde(default)]
        tmux_session: Option<String>,
        #[serde(default)]
        tmux_pane_id: Option<String>,
        width: u32,
        height: u32,
        input_route: String,
        input_supported: bool,
    },
    #[serde(rename_all = "camelCase")]
    RouteLatency {
        #[serde(default)]
        route_label: Option<String>,
        #[serde(default)]
        network_rtt_ms: Option<f64>,
        #[serde(default)]
        frame_latency_ms: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    DegradedSuffix { lanes: Vec<String> },
    #[serde(rename_all = "camelCase")]
    QualityProfile {
        #[serde(default)]
        max_bitrate_bps: Option<u64>,
        #[serde(default)]
        max_frame_rate_fps: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    LockedMode {
        phase: String,
        #[serde(default)]
        mode: Option<String>,
    },
}

// --- 46: message_misc ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum MessageMiscReq {
    #[serde(rename_all = "camelCase")]
    CanPipelineReliableInput {
        in_flight_kinds: Vec<String>,
        next_kind: String,
        same_scope: bool,
        #[serde(default)]
        max_pipelined_override: Option<usize>,
    },
}

/// Dispatches Wave A3 remote-window cold opcodes (`40..=46`). Returns `None` if unrecognized.
pub(crate) fn dispatch_remote_window_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_HOST_STREAM_CONTROL_EVAL => Some(run_json(req_bytes, |req: HscReq| match req {
            HscReq::Normalize { raw } => Ok(serde_json::json!({
                "descriptor": normalize_host_stream_control_descriptor(&DEFAULT_HOST_STREAM_CONTROL_POLICY, raw.into()).map(WireHscDescriptor::from),
            })),
            HscReq::ExtractRelay { apps } => {
                let dom_apps: Vec<(String, String, Option<HostStreamControlDescriptor>)> = apps
                    .into_iter()
                    .map(|a| (a.app_id, a.status, a.stream_control.map(Into::into)))
                    .collect();
                let refs: Vec<RelayMediaAppCandidate<'_>> = dom_apps
                    .iter()
                    .map(|(id, st, sc)| RelayMediaAppCandidate { app_id: id, status: st, stream_control: sc.clone() })
                    .collect();
                Ok(serde_json::json!({
                    "descriptor": extract_host_stream_control_from_relay_apps(&DEFAULT_HOST_STREAM_CONTROL_POLICY, &refs).map(WireHscDescriptor::from),
                }))
            }
            HscReq::Resolve { live_control, relay_host_control } => {
                let live = live_control.map(HostStreamControlDescriptor::from);
                let relay = relay_host_control.map(HostStreamControlDescriptor::from);
                let out = resolve_host_stream_control_descriptor(
                    &DEFAULT_HOST_STREAM_CONTROL_POLICY, live.as_ref(), relay.as_ref(),
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "status": WireHscStatus::from(out.status),
                    "source": WireHscSource::from(out.source),
                    "descriptor": out.descriptor.map(WireHscDescriptor::from),
                }))
            }
            HscReq::Equal { a, b } => {
                let da = a.map(HostStreamControlDescriptor::from);
                let db = b.map(HostStreamControlDescriptor::from);
                Ok(serde_json::json!({ "equal": are_host_stream_controls_equal(da.as_ref(), db.as_ref()) }))
            }
        })),
        COLD_OP_WEBRTC_DIAGNOSTICS_EVAL => Some(run_json(req_bytes, |req: WebRtcDiagReq| match req {
            WebRtcDiagReq::DataChannelRole { label } => {
                let role = resolve_webrtc_data_channel_role(&DEFAULT_WEBRTC_DIAGNOSTICS_POLICY, label.as_deref());
                Ok(serde_json::json!({
                    "role": role.map(|r| serde_json::json!({
                        "label": r.label, "slot": WireDcSlot::from(r.slot), "openEventType": r.open_event_type,
                    })),
                }))
            }
            WebRtcDiagReq::PeerStateAction { connection_state } => {
                let action = resolve_webrtc_peer_connection_state_action(&DEFAULT_WEBRTC_DIAGNOSTICS_POLICY, connection_state.as_deref());
                Ok(serde_json::json!({ "action": WirePcAction::from(action) }))
            }
            WebRtcDiagReq::ExtractStats { reports } => {
                let dom: Vec<WebRtcStatsReportIn> = reports.into_iter().map(Into::into).collect();
                let snap = extract_webrtc_stats_snapshot(&dom);
                Ok(serde_json::json!({
                    "bytesRecv": snap.bytes_recv, "bytesSent": snap.bytes_sent,
                    "packetsLost": snap.packets_lost, "packetsRecv": snap.packets_recv,
                    "freezeCount": snap.freeze_count, "pliCount": snap.pli_count,
                    "framesDecoded": snap.frames_decoded, "framesDropped": snap.frames_dropped,
                    "fps": snap.fps, "width": snap.width, "height": snap.height,
                    "audioBytesRecv": snap.audio_bytes_recv, "audioPacketsLost": snap.audio_packets_lost,
                    "audioPacketsRecv": snap.audio_packets_recv, "audioJitterMs": snap.audio_jitter_ms,
                    "audioJitterBufferDelayMs": snap.audio_jitter_buffer_delay_ms,
                    "audioConcealedRatio": snap.audio_concealed_ratio, "audioCodec": snap.audio_codec,
                    "selectedCandidatePairId": snap.selected_candidate_pair_id,
                    "candidatePairCount": snap.candidate_pairs.len(),
                    "candidateCount": snap.candidates.len(),
                }))
            }
            WebRtcDiagReq::ActiveCandidatePair { reports, explicit_pair_id } => {
                let dom: Vec<WebRtcStatsReportIn> = reports.into_iter().map(Into::into).collect();
                let snap = extract_webrtc_stats_snapshot(&dom);
                let pair = resolve_active_webrtc_candidate_pair(&snap, explicit_pair_id.as_deref());
                Ok(serde_json::json!({
                    "pair": pair.map(|p| serde_json::json!({
                        "id": p.id, "selected": p.selected, "nominated": p.nominated, "state": p.state,
                        "currentRoundTripTime": p.current_round_trip_time,
                        "availableIncomingBitrate": p.available_incoming_bitrate,
                        "bytesSent": p.bytes_sent,
                        "localCandidateId": p.local_candidate_id, "remoteCandidateId": p.remote_candidate_id,
                    })),
                }))
            }
        })),
        COLD_OP_REMOTE_WINDOW_STAGE_MISC_EVAL => Some(run_json(req_bytes, |req: StageMiscReq| match req {
            StageMiscReq::NormalizeFontTier { raw } => Ok(serde_json::json!({
                "tier": WireFontTier::from(normalize_stage_font_tier_id(raw.as_deref())),
            })),
            StageMiscReq::DeriveFontTierConfig { base_w, base_h } => {
                let cfg = derive_scaled_stage_font_tier_config(base_w, base_h);
                Ok(serde_json::json!({
                    "small": { "width": cfg.small.width, "height": cfg.small.height },
                    "medium": { "width": cfg.medium.width, "height": cfg.medium.height },
                    "large": { "width": cfg.large.width, "height": cfg.large.height },
                }))
            }
            StageMiscReq::WindowOnActivePage { width, height, x, y, display_id, is_on_screen, active_display_bounds, active_display_id } => {
                let on_page = is_window_on_active_transmission_page(
                    &DEFAULT_STAGE_MISC_POLICY,
                    TransmissionWindowCandidate {
                        width, height, x, y,
                        display_id: display_id.as_deref(), is_on_screen,
                    },
                    active_display_bounds.map(|b| StageRectF64 { x: b.x, y: b.y, width: b.width, height: b.height }),
                    active_display_id.as_deref(),
                );
                Ok(serde_json::json!({ "onActivePage": on_page }))
            }
            StageMiscReq::ComputeDisplayPixels { screen_w, screen_h, device_pixel_ratio } => {
                let dims = compute_display_pixels(screen_w, screen_h, device_pixel_ratio);
                Ok(serde_json::json!({
                    "pixels": dims.map(|(w, h)| serde_json::json!({ "width": w, "height": h })),
                }))
            }
            StageMiscReq::ValidateVirtualDisplay { width, height } => Ok(serde_json::json!({
                "error": validate_virtual_display_dimensions(&DEFAULT_STAGE_MISC_POLICY, width, height),
            })),
            StageMiscReq::NormalizeGamepadAxis { value, invert_y, deadzone } => Ok(serde_json::json!({
                "axis": normalize_gamepad_axis(value, invert_y, deadzone),
            })),
            StageMiscReq::AtlasStrategy { secondary_quarter_scale, secondary_low_fps, dynamic_weak_net_scale } => {
                let strategy = resolve_atlas_strategy_from_axes(
                    &DEFAULT_STAGE_MISC_POLICY, secondary_quarter_scale, secondary_low_fps, dynamic_weak_net_scale,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "strategy": WireAtlasStrategy::from(strategy) }))
            }
        })),
        COLD_OP_REMOTE_WINDOW_OVERLAY_GEOMETRY_EVAL => Some(run_json(req_bytes, |req: OverlayGeomReq| match req {
            OverlayGeomReq::ClampFloat { value, min, max } => Ok(serde_json::json!({
                "value": clamp_float_range(value, min, max),
            })),
            OverlayGeomReq::SplitProjectionSurface { surface, source } => Ok(serde_json::json!({
                "surface": resolve_split_projection_surface(surface.map(Into::into), source.map(Into::into)).map(WireSurface::from),
            })),
            OverlayGeomReq::FloatingBounds { viewport, container, overlay, margin, top_safe_margin } => {
                let b = resolve_floating_overlay_bounds(viewport.into(), container.into(), overlay.into(), margin, top_safe_margin);
                Ok(serde_json::json!({ "minLeft": b.min_left, "maxLeft": b.max_left, "minTop": b.min_top, "maxTop": b.max_top }))
            }
            OverlayGeomReq::AspectRect { surface, source, is_fill_mode } => {
                let r = resolve_aspect_rect_f64(surface.into(), source.into(), is_fill_mode);
                Ok(serde_json::json!({ "left": r.left, "top": r.top, "width": r.width, "height": r.height }))
            }
            OverlayGeomReq::UpwardLiftAllowance { surface, width_fit, lock_fullscreen_viewport } => {
                let px = resolve_fullscreen_manual_upward_lift_allowance_px(
                    &DEFAULT_OVERLAY_GEOMETRY_POLICY, surface.map(Into::into), width_fit, lock_fullscreen_viewport,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "allowancePx": px }))
            }
            OverlayGeomReq::ClampFullscreenViewport { viewport, surface, source, is_fill_mode, keyboard_pan_allowance_px, upward_lift_allowance_px } => {
                let out = clamp_fullscreen_viewport(
                    &DEFAULT_OVERLAY_GEOMETRY_POLICY,
                    FullscreenViewportF64 { scale: viewport.scale, pan_x: viewport.pan_x, pan_y: viewport.pan_y },
                    surface.map(Into::into), source.map(Into::into), is_fill_mode,
                    keyboard_pan_allowance_px, upward_lift_allowance_px,
                );
                Ok(serde_json::json!({ "scale": out.scale, "panX": out.pan_x, "panY": out.pan_y }))
            }
            OverlayGeomReq::SettledDisplaySource { target_bounds, receiver_frame_size, focused_window_slot, last_committed_size, has_composite_expectation, has_decoded_frame } => {
                let out = resolve_settled_display_source_size(
                    &DEFAULT_OVERLAY_GEOMETRY_POLICY,
                    SettledDisplaySourceIn {
                        target_bounds: target_bounds.map(Into::into),
                        receiver_frame_size: receiver_frame_size.map(Into::into),
                        focused_window_slot: focused_window_slot.map(Into::into),
                        last_committed_size: last_committed_size.map(Into::into),
                        has_composite_expectation, has_decoded_frame,
                    },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "size": out.map(WireSurface::from) }))
            }
            OverlayGeomReq::FocusedVideoStyle { canvas_w, canvas_h, slot_ox, slot_oy, slot_w, slot_h, content_w, content_h, has_overview_stream } => {
                let out = resolve_remote_window_focused_video_style(
                    canvas_w, canvas_h, slot_ox, slot_oy, slot_w, slot_h, content_w, content_h, has_overview_stream,
                );
                Ok(serde_json::json!({
                    "rect": out.map(|r| serde_json::json!({ "left": r.left, "top": r.top, "width": r.width, "height": r.height })),
                }))
            }
        })),
        COLD_OP_REMOTE_WINDOW_BOTTOM_DOCKS_EVAL => Some(run_json(req_bytes, |req: BottomDocksReq| match req {
            BottomDocksReq::ComposerEnter { input_blocked, is_composing, has_non_empty_draft, can_send_direct_enter } => {
                let action = decide_composer_enter_action(
                    &DEFAULT_OVERLAY_HELPERS_POLICY, input_blocked, is_composing, has_non_empty_draft, can_send_direct_enter,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireComposerEnter::from(action) }))
            }
            BottomDocksReq::DockOcclusion { landscape_floating, base_occlusion_px, pc_keyboard_open, pc_keyboard_floating, pc_measured_height_px } => {
                let out = decide_dock_occlusion_plan(
                    &DEFAULT_OVERLAY_HELPERS_POLICY, landscape_floating, base_occlusion_px,
                    pc_keyboard_open, pc_keyboard_floating, pc_measured_height_px,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "mode": WireDockMode::from(out.mode), "occlusionPx": out.occlusion_px }))
            }
            BottomDocksReq::PcKeyDispatch { can_send_input, elapsed_since_swipe_ms, has_sticky_mods, pc_combo_mode } => {
                let out = decide_pc_key_dispatch(
                    &DEFAULT_OVERLAY_HELPERS_POLICY, can_send_input, elapsed_since_swipe_ms, has_sticky_mods, pc_combo_mode,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "action": WirePcKeyAction::from(out.action),
                    "shouldDispatch": out.should_dispatch,
                    "resetStickyMods": out.reset_sticky_mods,
                }))
            }
            BottomDocksReq::QuickStripVisibility { suppress_corner_triggers, pc_keyboard_open, has_open_corner, show_input_card, has_strip_content } => {
                let visible = decide_bottom_quick_strip_visibility(
                    &DEFAULT_OVERLAY_HELPERS_POLICY, suppress_corner_triggers, pc_keyboard_open,
                    has_open_corner, show_input_card, has_strip_content,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "visible": visible }))
            }
            BottomDocksReq::QuickStripOrder { ime_open } => Ok(serde_json::json!({
                "order": WireStripOrder::from(decide_bottom_quick_strip_order(ime_open)),
            })),
        })),
        COLD_OP_REMOTE_WINDOW_OVERLAY_HELPERS_EVAL => Some(run_json(req_bytes, |req: OverlayHelpersReq| match req {
            OverlayHelpersReq::StageLabel { status } => Ok(serde_json::json!({
                "label": format_remote_window_stage_label(&status),
            })),
            OverlayHelpersReq::RouteLabel { resolved_path } => Ok(serde_json::json!({
                "label": resolve_remote_window_route_label(resolved_path.as_deref()),
            })),
            OverlayHelpersReq::TargetSubtitle { tmux_session, tmux_pane_id, width, height, input_route, input_supported } => {
                Ok(serde_json::json!({
                    "subtitle": format_target_subtitle(
                        tmux_session.as_deref(), tmux_pane_id.as_deref(), width, height, &input_route, input_supported,
                    ),
                }))
            }
            OverlayHelpersReq::RouteLatency { route_label, network_rtt_ms, frame_latency_ms } => Ok(serde_json::json!({
                "text": format_remote_window_route_latency(route_label.as_deref(), network_rtt_ms, frame_latency_ms),
            })),
            OverlayHelpersReq::DegradedSuffix { lanes } => {
                let refs: Vec<&str> = lanes.iter().map(String::as_str).collect();
                Ok(serde_json::json!({ "suffix": format_remote_window_sender_degraded_suffix(&refs) }))
            }
            OverlayHelpersReq::QualityProfile { max_bitrate_bps, max_frame_rate_fps } => {
                let qp = max_bitrate_bps.zip(max_frame_rate_fps)
                    .map(|(bps, fps)| QualityProfileIn { max_bitrate_bps: bps, max_frame_rate_fps: fps });
                Ok(serde_json::json!({ "text": format_remote_window_quality_profile(qp) }))
            }
            OverlayHelpersReq::LockedMode { phase, mode } => {
                let out = resolve_locked_mode(&DEFAULT_OVERLAY_HELPERS_POLICY, &phase, mode.as_deref())
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "mode": WireLockedMode::from(out) }))
            }
        })),
        COLD_OP_REMOTE_WINDOW_MESSAGE_MISC_EVAL => Some(run_json(req_bytes, |req: MessageMiscReq| match req {
            MessageMiscReq::CanPipelineReliableInput { in_flight_kinds, next_kind, same_scope, max_pipelined_override } => {
                let refs: Vec<&str> = in_flight_kinds.iter().map(String::as_str).collect();
                let allowed = can_pipeline_reliable_input(
                    &DEFAULT_OVERLAY_HELPERS_POLICY, &refs, &next_kind, same_scope, max_pipelined_override,
                );
                Ok(serde_json::json!({ "allowed": allowed }))
            }
        })),
        _ => None,
    }
}
