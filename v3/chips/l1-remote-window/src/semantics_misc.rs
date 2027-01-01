// @chip:circuit-pure
//! Pure remote-window semantics, receiver stats folding / peer health, and display app-mover
//! policy chips mirroring `packages/shared/src/remote-window/{remote-window-semantics,
//! receiver-engine-chips,display-app-mover}.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use std::collections::BTreeSet;

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};

use crate::virtual_controls::eval_rw_flag_decode;

pub const SEMANTICS_MISC_CHIP_ID: &str = "l1.remote_window.semantics_misc";

pub const REMOTE_WINDOW_REF_4K_PIXELS: u64 = 3840 * 2160;
pub const REMOTE_WINDOW_REF_4K30_SHARP_BPS: u64 = 22_000_000;
pub const RECEIVER_STATS_MIN_RATE_WINDOW_MS: f64 = 200.0;
pub const DESKTOP_DISPLAY_LABEL: &str = "全屏桌面";
pub const VIRTUAL_DISPLAY_BUNDLE_ID: &str = "com.zterm.virtual-display";
pub const VIRTUAL_DISPLAY_WINDOW_PREFIX: &str = "display:virtual:";

pub const DESKTOP_DISPLAY_TARGET_PREFIXES: &[&str] = &["display:", "screen:", "monitor:"];
pub const DESKTOP_DISPLAY_TARGET_INFIX: &str = ":display:";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteWindowQualityPresetKind {
    Balanced = 0,
    Sharp = 1,
    Smooth = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteWindowQualityPresetSpec {
    pub label: &'static str,
    pub target_fps: u32,
    pub min_bitrate_bps: u64,
    pub max_bitrate_bps: u64,
    pub max_capture_width: u32,
    pub max_capture_height: u32,
    pub keyframe_interval_sec: u32,
    pub preferred_codec: &'static str,
}

// @table:protocols id=zterm_v3_l1_remote_window.quality_presets direction=req_in
pub const REMOTE_WINDOW_QUALITY_PRESETS: &[(
    RemoteWindowQualityPresetKind,
    RemoteWindowQualityPresetSpec,
)] = &[
    (
        RemoteWindowQualityPresetKind::Balanced,
        RemoteWindowQualityPresetSpec {
            label: "均衡",
            target_fps: 60,
            min_bitrate_bps: 5_000_000,
            max_bitrate_bps: 16_000_000,
            max_capture_width: 3840,
            max_capture_height: 2160,
            keyframe_interval_sec: 12,
            preferred_codec: "auto",
        },
    ),
    (
        RemoteWindowQualityPresetKind::Sharp,
        RemoteWindowQualityPresetSpec {
            label: "原画",
            target_fps: 60,
            min_bitrate_bps: 8_000_000,
            max_bitrate_bps: 22_000_000,
            max_capture_width: 3840,
            max_capture_height: 2160,
            keyframe_interval_sec: 15,
            preferred_codec: "auto",
        },
    ),
    (
        RemoteWindowQualityPresetKind::Smooth,
        RemoteWindowQualityPresetSpec {
            label: "流畅",
            target_fps: 60,
            min_bitrate_bps: 1_200_000,
            max_bitrate_bps: 4_000_000,
            max_capture_width: 1920,
            max_capture_height: 1080,
            keyframe_interval_sec: 6,
            preferred_codec: "auto",
        },
    ),
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VideoProfileSourceIn {
    pub preset: RemoteWindowQualityPresetKind,
    pub surface_width: f64,
    pub surface_height: f64,
    pub device_pixel_ratio: Option<f64>,
    pub capture_width: Option<f64>,
    pub capture_height: Option<f64>,
    pub resolution_is_native: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VideoProfileSourceOut {
    pub dpr: f64,
    pub has_capture_resolution: bool,
    pub unclamped_width: u32,
    pub unclamped_height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GameModeVideoCapsIn {
    pub default_fps: u32,
    pub max_fps_cap: u32,
    pub max_bitrate_cap_bps: u64,
    pub keyframe_interval_sec: u32,
    pub max_frame_age_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RemoteWindowVideoProfileIn {
    pub preset: RemoteWindowQualityPresetKind,
    pub surface_width: f64,
    pub surface_height: f64,
    pub dpr: f64,
    pub capture_width: Option<f64>,
    pub capture_height: Option<f64>,
    pub resolution_is_native: bool,
    pub resolved_width: u32,
    pub resolved_height: u32,
    pub requested_fps: Option<f64>,
    pub requested_bitrate_bps: Option<f64>,
    pub scaled_bitrate_bps: u64,
    pub requested_keyframe_interval_sec: Option<f64>,
    pub game_mode_caps: Option<GameModeVideoCapsIn>,
    pub normal_max_fps_cap: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RemoteWindowVideoProfileOut {
    pub preference_is_smooth: bool,
    pub max_bitrate_bps: u64,
    pub max_frame_rate_fps: u32,
    pub max_capture_width: u32,
    pub max_capture_height: u32,
    pub max_frame_age_ms: u32,
    pub interaction_active: bool,
    pub overview_max_bitrate_bps: u64,
    pub overview_max_frame_rate_fps: u32,
    pub keyframe_interval_sec: u32,
    pub bitrate_ref_width: u32,
    pub bitrate_ref_height: u32,
    pub game_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ReceiverRawCounters {
    pub bytes_received: Option<f64>,
    pub bytes_sent: Option<f64>,
    pub packets_received: Option<f64>,
    pub packets_lost: Option<f64>,
    pub frames_received: Option<f64>,
    pub frames_decoded: Option<f64>,
    pub frames_dropped: Option<f64>,
    pub freeze_count: Option<f64>,
    pub pli_count: Option<f64>,
    pub jitter_buffer_delay: Option<f64>,
    pub jitter_buffer_emitted_count: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ReceiverStatsBaseline {
    pub sampled_at_ms: f64,
    pub counters: ReceiverRawCounters,
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct ReceiverStatsDeltas {
    pub elapsed_ms: Option<f64>,
    pub received_bitrate_bps: Option<f64>,
    pub sent_bitrate_bps: Option<f64>,
    pub packet_loss_ratio: Option<f64>,
    pub frames_received_delta: Option<f64>,
    pub frames_decoded_delta: Option<f64>,
    pub frames_dropped_delta: Option<f64>,
    pub freeze_delta: Option<f64>,
    pub pli_delta: Option<f64>,
    pub jitter_buffer_delay_ms: Option<f64>,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReceiverPeerHealth {
    Dead = 0,
    Disconnected = 1,
    Healthy = 2,
    Pending = 3,
}

// Facts: [any_dead, any_disconnected, any_connected]
// @table:decisions id=zterm_v3_l1_remote_window.receiver_peer_health hit=unique
pub const RECEIVER_PEER_HEALTH_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: ReceiverPeerHealth::Dead as u16 },
    FlagRow { when: [NOT, IS, ANY], out: ReceiverPeerHealth::Disconnected as u16 },
    FlagRow { when: [NOT, NOT, IS], out: ReceiverPeerHealth::Healthy as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: ReceiverPeerHealth::Pending as u16 },
];

const RECEIVER_PEER_HEALTH_DECODE: &[(u16, ReceiverPeerHealth)] = &[
    (ReceiverPeerHealth::Dead as u16, ReceiverPeerHealth::Dead),
    (ReceiverPeerHealth::Disconnected as u16, ReceiverPeerHealth::Disconnected),
    (ReceiverPeerHealth::Healthy as u16, ReceiverPeerHealth::Healthy),
    (ReceiverPeerHealth::Pending as u16, ReceiverPeerHealth::Pending),
];

// @table:protocols id=zterm_v3_l1_remote_window.receiver_peer_state_class direction=req_in
pub const RECEIVER_PEER_STATE_CLASSES: &[(&str, ReceiverPeerHealth)] = &[
    ("failed", ReceiverPeerHealth::Dead),
    ("closed", ReceiverPeerHealth::Dead),
    ("disconnected", ReceiverPeerHealth::Disconnected),
    ("connected", ReceiverPeerHealth::Healthy),
    ("completed", ReceiverPeerHealth::Healthy),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayAppMoverModeKind {
    Hidden = 0,
    PhysicalDisplay = 1,
    VirtualDisplay = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DisplayAppMoverModeOut {
    pub visible: bool,
    pub mode: DisplayAppMoverModeKind,
    pub default_fullscreen: bool,
    pub button_label: &'static str,
    pub panel_title: &'static str,
    pub item_action_label: &'static str,
}

// Facts: [is_display, is_virtual]
// @table:decisions id=zterm_v3_l1_remote_window.display_app_mover_mode hit=unique
pub const DISPLAY_APP_MOVER_MODE_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, ANY], out: DisplayAppMoverModeKind::Hidden as u16 },
    FlagRow { when: [IS, NOT], out: DisplayAppMoverModeKind::PhysicalDisplay as u16 },
    FlagRow { when: [IS, IS], out: DisplayAppMoverModeKind::VirtualDisplay as u16 },
];

const DISPLAY_APP_MOVER_SPECS: &[(u16, DisplayAppMoverModeOut)] = &[
    (
        DisplayAppMoverModeKind::Hidden as u16,
        DisplayAppMoverModeOut {
            visible: false,
            mode: DisplayAppMoverModeKind::Hidden,
            default_fullscreen: false,
            button_label: "",
            panel_title: "",
            item_action_label: "",
        },
    ),
    (
        DisplayAppMoverModeKind::PhysicalDisplay as u16,
        DisplayAppMoverModeOut {
            visible: true,
            mode: DisplayAppMoverModeKind::PhysicalDisplay,
            default_fullscreen: false,
            button_label: "移入应用",
            panel_title: "将应用移入此显示器",
            item_action_label: "移入",
        },
    ),
    (
        DisplayAppMoverModeKind::VirtualDisplay as u16,
        DisplayAppMoverModeOut {
            visible: true,
            mode: DisplayAppMoverModeKind::VirtualDisplay,
            default_fullscreen: true,
            button_label: "移入全屏",
            panel_title: "将应用移入扩展屏并全屏",
            item_action_label: "移入并全屏",
        },
    ),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MovableHostAppCandidate<'a> {
    pub video_target_kind: &'a str,
    pub pid: i64,
    pub window_id: &'a str,
    pub is_desktop_display: bool,
    pub has_composite_windows: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct SemanticsMiscPolicy<'a> {
    pub quality_presets: &'a [(RemoteWindowQualityPresetKind, RemoteWindowQualityPresetSpec)],
    pub peer_health_rows: &'a [FlagRow<u16, 3>],
    pub peer_state_classes: &'a [(&'a str, ReceiverPeerHealth)],
    pub mover_mode_rows: &'a [FlagRow<u16, 2>],
    pub min_rate_window_ms: f64,
}

pub const DEFAULT_SEMANTICS_MISC_POLICY: SemanticsMiscPolicy<'static> = SemanticsMiscPolicy {
    quality_presets: REMOTE_WINDOW_QUALITY_PRESETS,
    peer_health_rows: RECEIVER_PEER_HEALTH_ROWS,
    peer_state_classes: RECEIVER_PEER_STATE_CLASSES,
    mover_mode_rows: DISPLAY_APP_MOVER_MODE_ROWS,
    min_rate_window_ms: RECEIVER_STATS_MIN_RATE_WINDOW_MS,
};

const _: () = assert!(core::mem::size_of::<VideoProfileSourceIn>() <= 128);
const _: () = assert!(core::mem::size_of::<VideoProfileSourceOut>() <= 128);
const _: () = assert!(core::mem::size_of::<GameModeVideoCapsIn>() <= 128);
const _: () = assert!(core::mem::size_of::<RemoteWindowVideoProfileOut>() <= 128);
const _: () = assert!(core::mem::size_of::<DisplayAppMoverModeOut>() <= 128);

fn finite_opt(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite())
}

fn non_neg_delta_or_none(curr: Option<f64>, prev: Option<f64>) -> Option<f64> {
    curr.zip(prev).and_then(|(c, p)| {
        let valid = logic::and(logic::and(c.is_finite(), p.is_finite()), c >= p);
        mux::mux2(valid, Some(c - p), None)
    })
}

fn non_neg_delta_clamped(curr: Option<f64>, prev: Option<f64>) -> Option<f64> {
    curr.zip(prev).and_then(|(c, p)| {
        let valid = logic::and(c.is_finite(), p.is_finite());
        mux::mux2(valid, Some((c - p).max(0.0)), None)
    })
}

fn bitrate_from_bytes(delta: Option<f64>, elapsed_ms: Option<f64>, min_window_ms: f64) -> Option<f64> {
    delta.zip(elapsed_ms).and_then(|(bytes, ms)| {
        let valid = logic::and(ms >= min_window_ms, bytes >= 0.0);
        mux::mux2(valid, Some((bytes * 8.0 * 1000.0) / ms), None)
    })
}

fn clamp_u32_range(value: f64, lo: f64, hi: f64) -> u32 {
    value.round().max(lo).min(hi) as u32
}

pub fn is_desktop_display_target_id(value: Option<&str>) -> bool {
    let id = value.map(str::trim).unwrap_or("");
    let by_prefix = DESKTOP_DISPLAY_TARGET_PREFIXES
        .iter()
        .any(|prefix| id.starts_with(prefix));
    logic::or(by_prefix, id.contains(DESKTOP_DISPLAY_TARGET_INFIX))
}

pub fn format_bundle_id_tail(bundle_id: &str) -> String {
    let tail = bundle_id.split('.').filter(|s| !s.is_empty()).next_back();
    mux::mux_opt_lazy(
        tail,
        |segment| {
            let mut chars = segment.chars();
            let head = chars.next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
            format!("{head}{}", chars.as_str())
        },
        || bundle_id.to_owned(),
    )
}

pub fn format_remote_window_app_name(
    is_desktop: bool,
    owner_name: Option<&str>,
    app_bundle_id: Option<&str>,
    title: Option<&str>,
    stream_target_id: &str,
) -> String {
    let owner = owner_name.map(str::trim).filter(|s| !s.is_empty());
    let bundle = app_bundle_id.map(str::trim).filter(|s| !s.is_empty());
    let fallback = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(stream_target_id);
    let non_desktop = owner
        .map(str::to_owned)
        .or_else(|| bundle.map(format_bundle_id_tail))
        .unwrap_or_else(|| fallback.to_owned());
    mux::mux2_owned(is_desktop, DESKTOP_DISPLAY_LABEL.to_owned(), non_desktop)
}

pub fn resolve_video_profile_unclamped_source(
    policy: &SemanticsMiscPolicy<'_>,
    input: VideoProfileSourceIn,
) -> Result<VideoProfileSourceOut, &'static str> {
    let spec = lut::lookup_value(policy.quality_presets, &input.preset)?
        .ok_or("UNKNOWN_QUALITY_PRESET")?;
    let dpr = finite_opt(input.device_pixel_ratio)
        .filter(|v| *v > 0.0)
        .map(|v| v.clamp(1.0, 3.0))
        .unwrap_or(1.0);
    let cap_pair = finite_opt(input.capture_width)
        .zip(finite_opt(input.capture_height))
        .filter(|(w, h)| logic::and(*w > 0.0, *h > 0.0));
    let has_capture_resolution = cap_pair.is_some();
    let (unclamped_width, unclamped_height) = mux::mux2(
        input.resolution_is_native,
        (spec.max_capture_width, spec.max_capture_height),
        mux::mux_opt_lazy(
            cap_pair,
            |(w, h)| (clamp_u32_range(w, 320.0, 3840.0), clamp_u32_range(h, 240.0, 2160.0)),
            || (3840, 2160),
        ),
    );
    Ok(VideoProfileSourceOut {
        dpr,
        has_capture_resolution,
        unclamped_width,
        unclamped_height,
    })
}

pub fn finalize_remote_window_video_profile(
    policy: &SemanticsMiscPolicy<'_>,
    input: RemoteWindowVideoProfileIn,
) -> Result<RemoteWindowVideoProfileOut, &'static str> {
    let spec = lut::lookup_value(policy.quality_presets, &input.preset)?
        .ok_or("UNKNOWN_QUALITY_PRESET")?;
    let game_mode = input.game_mode_caps.is_some();
    let max_fps_cap = input
        .game_mode_caps
        .map(|g| g.max_fps_cap)
        .unwrap_or(input.normal_max_fps_cap);
    let default_fps = input
        .game_mode_caps
        .map(|g| g.default_fps)
        .unwrap_or(spec.target_fps);
    let max_frame_rate_fps = finite_opt(input.requested_fps)
        .filter(|v| *v >= 1.0)
        .map(|v| (v.round() as u32).min(max_fps_cap))
        .unwrap_or(default_fps);
    let cap_pair = finite_opt(input.capture_width)
        .zip(finite_opt(input.capture_height))
        .filter(|(w, h)| logic::and(*w > 0.0, *h > 0.0));
    let surface_ref = (
        mux::mux2(
            input.surface_width > 0.0,
            (input.surface_width * input.dpr).round().min(3840.0) as u32,
            input.resolved_width,
        ),
        mux::mux2(
            input.surface_height > 0.0,
            (input.surface_height * input.dpr).round().min(2160.0) as u32,
            input.resolved_height,
        ),
    );
    let (bitrate_ref_width, bitrate_ref_height) = mux::mux2(
        !input.resolution_is_native,
        (input.resolved_width, input.resolved_height),
        cap_pair
            .map(|(w, h)| (w.round().max(0.0) as u32, h.round().max(0.0) as u32))
            .unwrap_or(surface_ref),
    );
    let non_game_cap = mux::mux2(cmp::gt(max_frame_rate_fps as u64, 30), 80_000_000_u64, 30_000_000_u64);
    let max_bps_cap = input
        .game_mode_caps
        .map(|g| g.max_bitrate_cap_bps)
        .unwrap_or(non_game_cap);
    let max_bitrate_bps = finite_opt(input.requested_bitrate_bps)
        .filter(|v| *v >= 500_000.0)
        .map(|v| (v.round() as u64).min(max_bps_cap))
        .unwrap_or(input.scaled_bitrate_bps);
    let default_kf = input
        .game_mode_caps
        .map(|g| g.keyframe_interval_sec)
        .unwrap_or(spec.keyframe_interval_sec);
    let keyframe_interval_sec = finite_opt(input.requested_keyframe_interval_sec)
        .filter(|v| *v >= 1.0)
        .map(|v| (v.round() as u32).min(30))
        .unwrap_or(default_kf);
    let max_frame_age_ms = input.game_mode_caps.map(|g| g.max_frame_age_ms).unwrap_or(120);
    let overview_max_bitrate_bps = ((max_bitrate_bps as f64) * 0.25).round().min(1_500_000.0) as u64;
    Ok(RemoteWindowVideoProfileOut {
        preference_is_smooth: cmp::eq(input.preset, RemoteWindowQualityPresetKind::Smooth),
        max_bitrate_bps,
        max_frame_rate_fps,
        max_capture_width: input.resolved_width,
        max_capture_height: input.resolved_height,
        max_frame_age_ms,
        interaction_active: true,
        overview_max_bitrate_bps,
        overview_max_frame_rate_fps: max_frame_rate_fps.min(6),
        keyframe_interval_sec,
        bitrate_ref_width,
        bitrate_ref_height,
        game_mode,
    })
}

pub fn read_receiver_inbound_counters(raw: ReceiverRawCounters) -> ReceiverRawCounters {
    ReceiverRawCounters {
        bytes_received: finite_opt(raw.bytes_received),
        bytes_sent: None,
        packets_received: finite_opt(raw.packets_received),
        packets_lost: finite_opt(raw.packets_lost),
        frames_received: finite_opt(raw.frames_received),
        frames_decoded: finite_opt(raw.frames_decoded),
        frames_dropped: finite_opt(raw.frames_dropped),
        freeze_count: finite_opt(raw.freeze_count),
        pli_count: finite_opt(raw.pli_count),
        jitter_buffer_delay: finite_opt(raw.jitter_buffer_delay),
        jitter_buffer_emitted_count: finite_opt(raw.jitter_buffer_emitted_count),
    }
}

pub fn fold_receiver_stats_deltas(
    policy: &SemanticsMiscPolicy<'_>,
    previous: Option<&ReceiverStatsBaseline>,
    counters: &ReceiverRawCounters,
    now_ms: f64,
) -> ReceiverStatsDeltas {
    mux::mux_opt_lazy(
        previous,
        |prev| {
            let elapsed_valid = logic::and(now_ms.is_finite(), prev.sampled_at_ms.is_finite());
            let elapsed_ms = mux::mux2(
                elapsed_valid,
                Some((now_ms - prev.sampled_at_ms).max(0.0)),
                None,
            );
            let bytes_rx_delta = non_neg_delta_or_none(counters.bytes_received, prev.counters.bytes_received);
            let bytes_tx_delta = non_neg_delta_or_none(counters.bytes_sent, prev.counters.bytes_sent);
            let packets_rx_delta = non_neg_delta_or_none(counters.packets_received, prev.counters.packets_received);
            let packets_lost_delta = non_neg_delta_or_none(counters.packets_lost, prev.counters.packets_lost);
            let packet_loss_ratio = packets_rx_delta.zip(packets_lost_delta).and_then(|(rx, lost)| {
                let total = rx + lost;
                mux::mux2(total > 0.0, Some(lost / total), None)
            });
            let jb_delay_delta = non_neg_delta_or_none(
                counters.jitter_buffer_delay,
                prev.counters.jitter_buffer_delay,
            );
            let jb_emitted_delta = non_neg_delta_or_none(
                counters.jitter_buffer_emitted_count,
                prev.counters.jitter_buffer_emitted_count,
            );
            let jitter_buffer_delay_ms = jb_delay_delta.zip(jb_emitted_delta).and_then(|(d, n)| {
                mux::mux2(n > 0.0, Some((d / n) * 1000.0), None)
            });
            ReceiverStatsDeltas {
                elapsed_ms,
                received_bitrate_bps: bitrate_from_bytes(bytes_rx_delta, elapsed_ms, policy.min_rate_window_ms),
                sent_bitrate_bps: bitrate_from_bytes(bytes_tx_delta, elapsed_ms, policy.min_rate_window_ms),
                packet_loss_ratio,
                frames_received_delta: non_neg_delta_or_none(counters.frames_received, prev.counters.frames_received),
                frames_decoded_delta: non_neg_delta_or_none(counters.frames_decoded, prev.counters.frames_decoded),
                frames_dropped_delta: non_neg_delta_or_none(counters.frames_dropped, prev.counters.frames_dropped),
                freeze_delta: non_neg_delta_clamped(counters.freeze_count, prev.counters.freeze_count),
                pli_delta: non_neg_delta_clamped(counters.pli_count, prev.counters.pli_count),
                jitter_buffer_delay_ms,
            }
        },
        ReceiverStatsDeltas::default,
    )
}

fn classify_peer_state(
    table: &[(&str, ReceiverPeerHealth)],
    state: Option<&str>,
) -> ReceiverPeerHealth {
    state
        .map(str::trim)
        .and_then(|s| lut::lookup_value(table, &s).ok().flatten())
        .unwrap_or(ReceiverPeerHealth::Pending)
}

pub fn resolve_receiver_peer_health(
    policy: &SemanticsMiscPolicy<'_>,
    connection_state: Option<&str>,
    ice_connection_state: Option<&str>,
) -> Result<ReceiverPeerHealth, &'static str> {
    let conn = classify_peer_state(policy.peer_state_classes, connection_state);
    let ice = classify_peer_state(policy.peer_state_classes, ice_connection_state);
    let facts = [
        logic::or(cmp::eq(conn, ReceiverPeerHealth::Dead), cmp::eq(ice, ReceiverPeerHealth::Dead)),
        logic::or(
            cmp::eq(conn, ReceiverPeerHealth::Disconnected),
            cmp::eq(ice, ReceiverPeerHealth::Disconnected),
        ),
        logic::or(
            cmp::eq(conn, ReceiverPeerHealth::Healthy),
            cmp::eq(ice, ReceiverPeerHealth::Healthy),
        ),
    ];
    eval_rw_flag_decode(
        policy.peer_health_rows,
        facts,
        RECEIVER_PEER_HEALTH_DECODE,
        "RECEIVER_PEER_HEALTH_RULE_ERROR",
        "UNKNOWN_RECEIVER_PEER_HEALTH",
    )
}

pub fn is_virtual_display_stream_target(
    app_bundle_id: Option<&str>,
    window_id: Option<&str>,
) -> bool {
    let by_bundle = cmp::eq(app_bundle_id, Some(VIRTUAL_DISPLAY_BUNDLE_ID));
    let by_prefix = window_id
        .map(|w| w.starts_with(VIRTUAL_DISPLAY_WINDOW_PREFIX))
        .unwrap_or(false);
    logic::or(by_bundle, by_prefix)
}

pub fn resolve_display_app_mover_mode(
    policy: &SemanticsMiscPolicy<'_>,
    is_display: bool,
    is_virtual: bool,
) -> Result<DisplayAppMoverModeOut, &'static str> {
    eval_rw_flag_decode(
        policy.mover_mode_rows,
        [is_display, is_virtual],
        DISPLAY_APP_MOVER_SPECS,
        "DISPLAY_APP_MOVER_RULE_ERROR",
        "UNKNOWN_DISPLAY_APP_MOVER_MODE",
    )
}

pub fn list_movable_host_apps(candidates: &[MovableHostAppCandidate<'_>]) -> Vec<usize> {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    candidates
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let eligible = logic::and(
                logic::and(cmp::eq(item.video_target_kind, "app-window"), item.pid > 0),
                logic::and(!item.is_desktop_display, !item.has_composite_windows),
            );
            let inserted = mux::mux2_lazy(
                eligible,
                (&mut seen, format!("{}:{}", item.pid, item.window_id)),
                |(set, key)| set.insert(key),
                |_| false,
            );
            mux::mux2(inserted, Some(idx), None)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_id_and_app_name_formatting() {
        assert!(is_desktop_display_target_id(Some("display:8")));
        assert!(is_desktop_display_target_id(Some("  screen:1 ")));
        assert!(is_desktop_display_target_id(Some("host:display:virtual:1")));
        assert!(!is_desktop_display_target_id(Some("app-window:100:200")));
        assert_eq!(format_bundle_id_tail("com.google.antigravity"), "Antigravity");
        assert_eq!(
            format_remote_window_app_name(true, Some("X"), Some("a.b"), Some("T"), "id"),
            "全屏桌面"
        );
        assert_eq!(
            format_remote_window_app_name(false, None, Some("com.example.editor"), None, "id"),
            "Editor"
        );
    }

    #[test]
    fn video_profile_source_and_finalize_math() {
        let src = resolve_video_profile_unclamped_source(
            &DEFAULT_SEMANTICS_MISC_POLICY,
            VideoProfileSourceIn {
                preset: RemoteWindowQualityPresetKind::Balanced,
                surface_width: 1280.0,
                surface_height: 720.0,
                device_pixel_ratio: Some(4.0),
                capture_width: None,
                capture_height: None,
                resolution_is_native: true,
            },
        )
        .unwrap();
        assert_eq!(src.dpr, 3.0);
        assert_eq!((src.unclamped_width, src.unclamped_height), (3840, 2160));

        let profile = finalize_remote_window_video_profile(
            &DEFAULT_SEMANTICS_MISC_POLICY,
            RemoteWindowVideoProfileIn {
                preset: RemoteWindowQualityPresetKind::Smooth,
                surface_width: 1000.0,
                surface_height: 500.0,
                dpr: 2.0,
                capture_width: None,
                capture_height: None,
                resolution_is_native: true,
                resolved_width: 1920,
                resolved_height: 1080,
                requested_fps: Some(200.0),
                requested_bitrate_bps: None,
                scaled_bitrate_bps: 4_000_000,
                requested_keyframe_interval_sec: None,
                game_mode_caps: Some(GameModeVideoCapsIn {
                    default_fps: 120,
                    max_fps_cap: 144,
                    max_bitrate_cap_bps: 80_000_000,
                    keyframe_interval_sec: 4,
                    max_frame_age_ms: 33,
                }),
                normal_max_fps_cap: 60,
            },
        )
        .unwrap();
        assert!(profile.preference_is_smooth);
        assert_eq!(profile.max_frame_rate_fps, 144);
        assert_eq!(profile.overview_max_bitrate_bps, 1_000_000);
        assert_eq!(profile.overview_max_frame_rate_fps, 6);
        assert_eq!(profile.max_frame_age_ms, 33);
        assert!(profile.game_mode);
    }

    #[test]
    fn receiver_stats_folding_matches_reset_and_rate_rules() {
        let cleaned = read_receiver_inbound_counters(ReceiverRawCounters {
            frames_decoded: Some(4.0),
            bytes_received: Some(f64::NAN),
            bytes_sent: Some(99.0),
            ..ReceiverRawCounters::default()
        });
        assert_eq!(cleaned.frames_decoded, Some(4.0));
        assert_eq!(cleaned.bytes_received, None);
        assert_eq!(cleaned.bytes_sent, None);

        let prev = ReceiverStatsBaseline {
            sampled_at_ms: 1_000.0,
            counters: ReceiverRawCounters {
                bytes_received: Some(1_000.0),
                packets_received: Some(100.0),
                packets_lost: Some(0.0),
                frames_decoded: Some(50.0),
                jitter_buffer_delay: Some(1.0),
                jitter_buffer_emitted_count: Some(100.0),
                pli_count: Some(2.0),
                ..ReceiverRawCounters::default()
            },
        };
        let curr = ReceiverRawCounters {
            bytes_received: Some(251_000.0),
            packets_received: Some(190.0),
            packets_lost: Some(10.0),
            frames_decoded: Some(40.0),
            jitter_buffer_delay: Some(3.0),
            jitter_buffer_emitted_count: Some(200.0),
            pli_count: Some(1.0),
            ..ReceiverRawCounters::default()
        };
        let d = fold_receiver_stats_deltas(&DEFAULT_SEMANTICS_MISC_POLICY, Some(&prev), &curr, 3_000.0);
        assert_eq!(d.received_bitrate_bps, Some(1_000_000.0));
        assert!((d.packet_loss_ratio.unwrap() - 0.1).abs() < 1e-9);
        assert!((d.jitter_buffer_delay_ms.unwrap() - 20.0).abs() < 1e-9);
        assert_eq!(d.frames_decoded_delta, None);
        assert_eq!(d.pli_delta, Some(0.0));

        // Guarded under 200ms window
        let burst = fold_receiver_stats_deltas(&DEFAULT_SEMANTICS_MISC_POLICY, Some(&prev), &curr, 1_100.0);
        assert_eq!(burst.received_bitrate_bps, None);
    }

    #[test]
    fn peer_health_table_swap_mutation() {
        assert_eq!(
            resolve_receiver_peer_health(&DEFAULT_SEMANTICS_MISC_POLICY, Some("connected"), Some("failed")).unwrap(),
            ReceiverPeerHealth::Dead
        );
        assert_eq!(
            resolve_receiver_peer_health(&DEFAULT_SEMANTICS_MISC_POLICY, Some("new"), Some("connecting")).unwrap(),
            ReceiverPeerHealth::Pending
        );
        // Table-swap: override [IS, ANY, ANY] to return Pending
        const SWAPPED: &[FlagRow<u16, 3>] = &[
            FlagRow { when: [IS, ANY, ANY], out: ReceiverPeerHealth::Pending as u16 },
            FlagRow { when: [NOT, IS, ANY], out: ReceiverPeerHealth::Disconnected as u16 },
            FlagRow { when: [NOT, NOT, IS], out: ReceiverPeerHealth::Healthy as u16 },
            FlagRow { when: [NOT, NOT, NOT], out: ReceiverPeerHealth::Pending as u16 },
        ];
        let mut pol = DEFAULT_SEMANTICS_MISC_POLICY;
        pol.peer_health_rows = SWAPPED;
        assert_eq!(
            resolve_receiver_peer_health(&pol, Some("failed"), Some("connected")).unwrap(),
            ReceiverPeerHealth::Pending
        );
    }

    #[test]
    fn display_app_mover_modes_and_filtering() {
        assert!(is_virtual_display_stream_target(Some("com.zterm.virtual-display"), Some("x")));
        assert!(is_virtual_display_stream_target(Some("com.zterm.other"), Some("display:virtual:1")));
        assert!(!is_virtual_display_stream_target(Some("com.zterm.desktop"), Some("display:8")));

        let hidden = resolve_display_app_mover_mode(&DEFAULT_SEMANTICS_MISC_POLICY, false, false).unwrap();
        assert!(!hidden.visible);
        assert_eq!(hidden.mode, DisplayAppMoverModeKind::Hidden);

        let phys = resolve_display_app_mover_mode(&DEFAULT_SEMANTICS_MISC_POLICY, true, false).unwrap();
        assert_eq!(phys.button_label, "移入应用");
        assert!(!phys.default_fullscreen);

        let virt = resolve_display_app_mover_mode(&DEFAULT_SEMANTICS_MISC_POLICY, true, true).unwrap();
        assert_eq!(virt.button_label, "移入全屏");
        assert_eq!(virt.item_action_label, "移入并全屏");
        assert!(virt.default_fullscreen);

        let kept = list_movable_host_apps(&[
            MovableHostAppCandidate {
                video_target_kind: "app-window",
                pid: 0,
                window_id: "display:8",
                is_desktop_display: true,
                has_composite_windows: false,
            },
            MovableHostAppCandidate {
                video_target_kind: "app-window",
                pid: 100,
                window_id: "200",
                is_desktop_display: false,
                has_composite_windows: false,
            },
            MovableHostAppCandidate {
                video_target_kind: "app-window",
                pid: 100,
                window_id: "200",
                is_desktop_display: false,
                has_composite_windows: false,
            },
            MovableHostAppCandidate {
                video_target_kind: "app-window",
                pid: 100,
                window_id: "300",
                is_desktop_display: false,
                has_composite_windows: true,
            },
            MovableHostAppCandidate {
                video_target_kind: "app-window",
                pid: 466,
                window_id: "71",
                is_desktop_display: false,
                has_composite_windows: false,
            },
        ]);
        assert_eq!(kept, vec![1, 4]);
    }
}
