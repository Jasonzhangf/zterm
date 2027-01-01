// @chip:circuit-pure
//! Pure overlay labels, route latency formatting, focus lock projection,
//! bottom dock/keyboard policy tables, and reliable input pipelining chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};

use crate::virtual_controls::{eval_rw_flag_decode, FLAG_BOOL_DECODE};

pub const OVERLAY_HELPERS_CHIP_ID: &str = "l1.remote_window.overlay_helpers";

pub const DEFAULT_INPUT_MAX_PIPELINED_KEYS: usize = 16;
pub const DEFAULT_DOCK_FALLBACK_PC_HEIGHT_PX: u32 = 280;
pub const DEFAULT_SWIPE_SUPPRESS_WINDOW_MS: u64 = 260;

// @table:protocols id=zterm_v3_l1_remote_window.stage_labels direction=wire_in
pub const REMOTE_WINDOW_STAGE_LABELS: &[(&str, &str)] = &[
    ("starting", "正在建立视频流"),
    ("awaiting-first-data", "已完成信令协商，等待视频数据"),
    ("awaiting-first-frame", "正在接收视频数据，等待首帧"),
    ("streaming", "画面已到达"),
    ("error", "视频流启动失败"),
];

// @table:protocols id=zterm_v3_l1_remote_window.resolved_route_labels direction=wire_in
pub const REMOTE_WINDOW_RESOLVED_ROUTE_LABELS: &[(&str, &str)] = &[
    ("lan", "局域网直连"),
    ("tailscale", "Tailscale 线路"),
    ("ipv4", "公网直连"),
    ("ipv6", "公网直连"),
    ("rtc-direct", "P2P 直连"),
    ("rtc-relay", "中继"),
];

// @table:protocols id=zterm_v3_l1_remote_window.input_route_labels direction=wire_in
pub const REMOTE_WINDOW_INPUT_ROUTE_LABELS: &[(&str, &str)] = &[
    ("tmux-input", "tmux"),
    ("iterm2-api", "iTerm2 API"),
    ("os-event", "OS event"),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockedModeKind {
    Unlocked = 0,
    LockedFullscreen = 1,
    LockedFloating = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComposerEnterAction {
    Ignore = 0,
    SubmitDraft = 1,
    SendRemoteEnter = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DockOcclusionMode {
    ZeroLandscapeFloating = 0,
    PcKeyboardMeasuredDominant = 1,
    PcKeyboardFallbackDominant = 2,
    BaseDockOcclusion = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PcKeyDispatchAction {
    SuppressRecentSwipe = 0,
    DropUnreadyChannel = 1,
    DispatchAndClearStickyMods = 2,
    DispatchKeepMods = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickStripOrder {
    UserFirst = 0,
    PrimaryFirst = 1,
}

// Facts: [is_target_locked, is_fullscreen_mode, is_floating_mode]
// @table:decisions id=zterm_v3_l1_remote_window.locked_mode_policy hit=unique
pub const REMOTE_WINDOW_LOCKED_MODE_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, IS, ANY], out: LockedModeKind::LockedFullscreen as u16 },
    FlagRow { when: [IS, NOT, IS], out: LockedModeKind::LockedFloating as u16 },
    FlagRow { when: [IS, NOT, NOT], out: LockedModeKind::Unlocked as u16 },
    FlagRow { when: [NOT, ANY, ANY], out: LockedModeKind::Unlocked as u16 },
];

const LOCKED_MODE_DECODE: &[(u16, LockedModeKind)] = &[
    (LockedModeKind::Unlocked as u16, LockedModeKind::Unlocked),
    (LockedModeKind::LockedFullscreen as u16, LockedModeKind::LockedFullscreen),
    (LockedModeKind::LockedFloating as u16, LockedModeKind::LockedFloating),
];

// Facts: [input_blocked, is_composing, has_non_empty_draft, can_send_direct_enter]
// @table:decisions id=zterm_v3_l1_remote_window.composer_enter_action hit=unique
pub const COMPOSER_ENTER_ACTION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: ComposerEnterAction::Ignore as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: ComposerEnterAction::Ignore as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY], out: ComposerEnterAction::SubmitDraft as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS], out: ComposerEnterAction::SendRemoteEnter as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: ComposerEnterAction::Ignore as u16 },
];

const COMPOSER_ENTER_DECODE: &[(u16, ComposerEnterAction)] = &[
    (ComposerEnterAction::Ignore as u16, ComposerEnterAction::Ignore),
    (ComposerEnterAction::SubmitDraft as u16, ComposerEnterAction::SubmitDraft),
    (ComposerEnterAction::SendRemoteEnter as u16, ComposerEnterAction::SendRemoteEnter),
];

// Facts: [pc_keyboard_open, pc_keyboard_floating, has_measured_pc_height, landscape_floating]
// @table:decisions id=zterm_v3_l1_remote_window.dock_occlusion_mode hit=unique
pub const DOCK_OCCLUSION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, IS, ANY, ANY], out: DockOcclusionMode::ZeroLandscapeFloating as u16 },
    FlagRow { when: [IS, NOT, IS, ANY], out: DockOcclusionMode::PcKeyboardMeasuredDominant as u16 },
    FlagRow { when: [IS, NOT, NOT, ANY], out: DockOcclusionMode::PcKeyboardFallbackDominant as u16 },
    FlagRow { when: [NOT, ANY, ANY, IS], out: DockOcclusionMode::ZeroLandscapeFloating as u16 },
    FlagRow { when: [NOT, ANY, ANY, NOT], out: DockOcclusionMode::BaseDockOcclusion as u16 },
];

const DOCK_OCCLUSION_DECODE: &[(u16, DockOcclusionMode)] = &[
    (DockOcclusionMode::ZeroLandscapeFloating as u16, DockOcclusionMode::ZeroLandscapeFloating),
    (DockOcclusionMode::PcKeyboardMeasuredDominant as u16, DockOcclusionMode::PcKeyboardMeasuredDominant),
    (DockOcclusionMode::PcKeyboardFallbackDominant as u16, DockOcclusionMode::PcKeyboardFallbackDominant),
    (DockOcclusionMode::BaseDockOcclusion as u16, DockOcclusionMode::BaseDockOcclusion),
];

// Facts: [suppressed_by_swipe, can_send_input, should_clear_sticky_mods]
// @table:decisions id=zterm_v3_l1_remote_window.pc_key_dispatch hit=unique
pub const PC_KEY_DISPATCH_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: PcKeyDispatchAction::SuppressRecentSwipe as u16 },
    FlagRow { when: [NOT, NOT, ANY], out: PcKeyDispatchAction::DropUnreadyChannel as u16 },
    FlagRow { when: [NOT, IS, IS], out: PcKeyDispatchAction::DispatchAndClearStickyMods as u16 },
    FlagRow { when: [NOT, IS, NOT], out: PcKeyDispatchAction::DispatchKeepMods as u16 },
];

const PC_KEY_DISPATCH_DECODE: &[(u16, PcKeyDispatchAction)] = &[
    (PcKeyDispatchAction::SuppressRecentSwipe as u16, PcKeyDispatchAction::SuppressRecentSwipe),
    (PcKeyDispatchAction::DropUnreadyChannel as u16, PcKeyDispatchAction::DropUnreadyChannel),
    (PcKeyDispatchAction::DispatchAndClearStickyMods as u16, PcKeyDispatchAction::DispatchAndClearStickyMods),
    (PcKeyDispatchAction::DispatchKeepMods as u16, PcKeyDispatchAction::DispatchKeepMods),
];

// Facts: [suppress_corner_triggers, pc_keyboard_open, has_open_corner, show_input_card, has_strip_content]
// @table:decisions id=zterm_v3_l1_remote_window.quick_strip_visibility hit=unique
pub const QUICK_STRIP_VISIBILITY_ROWS: &[FlagRow<u16, 5>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, IS, ANY, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, IS, ANY], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, NOT, NOT], out: 0 },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS], out: 1 },
];

#[derive(Debug, Clone, Copy)]
pub struct OverlayHelpersPolicy<'a> {
    pub locked_mode_rows: &'a [FlagRow<u16, 3>],
    pub composer_enter_rows: &'a [FlagRow<u16, 4>],
    pub dock_occlusion_rows: &'a [FlagRow<u16, 4>],
    pub pc_key_dispatch_rows: &'a [FlagRow<u16, 3>],
    pub strip_visibility_rows: &'a [FlagRow<u16, 5>],
    pub fallback_pc_height_px: u32,
    pub swipe_suppress_window_ms: u64,
    pub max_pipelined_keys: usize,
}

pub const DEFAULT_OVERLAY_HELPERS_POLICY: OverlayHelpersPolicy<'static> = OverlayHelpersPolicy {
    locked_mode_rows: REMOTE_WINDOW_LOCKED_MODE_ROWS,
    composer_enter_rows: COMPOSER_ENTER_ACTION_ROWS,
    dock_occlusion_rows: DOCK_OCCLUSION_ROWS,
    pc_key_dispatch_rows: PC_KEY_DISPATCH_ROWS,
    strip_visibility_rows: QUICK_STRIP_VISIBILITY_ROWS,
    fallback_pc_height_px: DEFAULT_DOCK_FALLBACK_PC_HEIGHT_PX,
    swipe_suppress_window_ms: DEFAULT_SWIPE_SUPPRESS_WINDOW_MS,
    max_pipelined_keys: DEFAULT_INPUT_MAX_PIPELINED_KEYS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DockOcclusionOut {
    pub mode: DockOcclusionMode,
    pub occlusion_px: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PcKeyDispatchOut {
    pub action: PcKeyDispatchAction,
    pub should_dispatch: bool,
    pub reset_sticky_mods: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QualityProfileIn {
    pub max_bitrate_bps: u64,
    pub max_frame_rate_fps: u32,
}

const _: () = assert!(core::mem::size_of::<DockOcclusionOut>() <= 128);
const _: () = assert!(core::mem::size_of::<PcKeyDispatchOut>() <= 128);
const _: () = assert!(core::mem::size_of::<QualityProfileIn>() <= 128);

pub fn format_remote_window_stage_label(status: &str) -> &'static str {
    lut::lookup_value(REMOTE_WINDOW_STAGE_LABELS, &status)
        .ok()
        .flatten()
        .unwrap_or("等待视频流")
}

pub fn resolve_remote_window_route_label(resolved_path: Option<&str>) -> Option<&'static str> {
    resolved_path
        .filter(|s| logic::not(s.is_empty()))
        .and_then(|s| lut::lookup_value(REMOTE_WINDOW_RESOLVED_ROUTE_LABELS, &s).ok().flatten())
}

pub fn format_target_subtitle(
    tmux_session: Option<&str>,
    tmux_pane_id: Option<&str>,
    width: u32,
    height: u32,
    input_route: &str,
    input_supported: bool,
) -> String {
    let tmux = tmux_session
        .filter(|s| logic::not(s.is_empty()))
        .map(|sess| {
            let pane = tmux_pane_id.filter(|p| logic::not(p.is_empty())).unwrap_or("");
            mux::mux2_owned(
                pane.is_empty(),
                format!("tmux {sess}"),
                format!("tmux {sess} {pane}"),
            )
        })
        .unwrap_or_default();
    let route_label = lut::lookup_value(REMOTE_WINDOW_INPUT_ROUTE_LABELS, &input_route)
        .ok()
        .flatten()
        .unwrap_or(input_route);
    let mode = mux::mux2(input_supported, "可操作", "只读");
    let size = format!("{width}x{height}");
    [tmux.as_str(), size.as_str(), route_label, mode]
        .iter()
        .copied()
        .filter(|part| logic::not(part.is_empty()))
        .collect::<Vec<&str>>()
        .join(" · ")
}

pub fn format_remote_window_route_latency(
    route_label: Option<&str>,
    network_rtt_ms: Option<f64>,
    frame_latency_ms: Option<f64>,
) -> Option<String> {
    let label = route_label.map(str::trim).unwrap_or("");
    let rtt = network_rtt_ms.filter(|v| v.is_finite()).map(|v| v.round() as i64);
    let frame = frame_latency_ms.filter(|v| v.is_finite()).map(|v| v.round() as i64);
    let route_part = mux::mux2_owned(
        logic::not(label.is_empty()),
        rtt.map(|ms| format!("{label} · {ms} ms")).or_else(|| Some(label.to_owned())),
        rtt.map(|ms| format!("网络 {ms} ms")),
    );
    let frame_part = frame.map(|ms| format!("帧延迟 {ms} ms"));
    let parts: Vec<String> = [route_part, frame_part].into_iter().flatten().collect();
    mux::gate_opt(logic::not(parts.is_empty()), parts.join(" · "))
}

pub fn format_remote_window_sender_degraded_suffix(lanes: &[&str]) -> String {
    mux::mux2_owned(
        lanes.is_empty(),
        String::new(),
        format!(" · 码率未生效：{}", lanes.join("、")),
    )
}

pub fn format_remote_window_quality_profile(profile: Option<QualityProfileIn>) -> String {
    mux::mux_opt_lazy(
        profile,
        |p| format!("{} Mbps / {} FPS", (p.max_bitrate_bps as f64) / 1_000_000.0, p.max_frame_rate_fps),
        || "尚未确认".to_owned(),
    )
}

pub fn resolve_locked_mode(
    policy: &OverlayHelpersPolicy<'_>,
    phase: &str,
    mode: Option<&str>,
) -> Result<LockedModeKind, &'static str> {
    eval_rw_flag_decode(
        policy.locked_mode_rows,
        [phase == "targetLocked", mode == Some("fullscreen"), mode == Some("floating")],
        LOCKED_MODE_DECODE,
        "LOCKED_MODE_RULE_ERROR",
        "UNKNOWN_LOCKED_MODE",
    )
}

pub fn decide_composer_enter_action(
    policy: &OverlayHelpersPolicy<'_>,
    input_blocked: bool,
    is_composing: bool,
    has_non_empty_draft: bool,
    can_send_direct_enter: bool,
) -> Result<ComposerEnterAction, &'static str> {
    eval_rw_flag_decode(
        policy.composer_enter_rows,
        [input_blocked, is_composing, has_non_empty_draft, can_send_direct_enter],
        COMPOSER_ENTER_DECODE,
        "COMPOSER_ENTER_RULE_ERROR",
        "UNKNOWN_COMPOSER_ENTER_ACTION",
    )
}

pub fn decide_dock_occlusion_plan(
    policy: &OverlayHelpersPolicy<'_>,
    landscape_floating: bool,
    base_occlusion_px: u32,
    pc_keyboard_open: bool,
    pc_keyboard_floating: bool,
    pc_measured_height_px: u32,
) -> Result<DockOcclusionOut, &'static str> {
    let has_measured = cmp::gt(pc_measured_height_px, 0);
    let mode = eval_rw_flag_decode(
        policy.dock_occlusion_rows,
        [pc_keyboard_open, pc_keyboard_floating, has_measured, landscape_floating],
        DOCK_OCCLUSION_DECODE,
        "DOCK_OCCLUSION_RULE_ERROR",
        "UNKNOWN_DOCK_OCCLUSION_MODE",
    )?;
    let occlusion_px = mux::mux2(
        cmp::eq(mode, DockOcclusionMode::ZeroLandscapeFloating),
        0,
        mux::mux2(
            cmp::eq(mode, DockOcclusionMode::PcKeyboardMeasuredDominant),
            pc_measured_height_px,
            mux::mux2(
                cmp::eq(mode, DockOcclusionMode::PcKeyboardFallbackDominant),
                policy.fallback_pc_height_px,
                base_occlusion_px,
            ),
        ),
    );
    Ok(DockOcclusionOut { mode, occlusion_px })
}

pub fn decide_pc_key_dispatch(
    policy: &OverlayHelpersPolicy<'_>,
    can_send_input: bool,
    elapsed_since_swipe_ms: u64,
    has_sticky_mods: bool,
    pc_combo_mode: bool,
) -> Result<PcKeyDispatchOut, &'static str> {
    let suppressed = cmp::lt(elapsed_since_swipe_ms, policy.swipe_suppress_window_ms);
    let should_clear = logic::and(has_sticky_mods, logic::not(pc_combo_mode));
    let action = eval_rw_flag_decode(
        policy.pc_key_dispatch_rows,
        [suppressed, can_send_input, should_clear],
        PC_KEY_DISPATCH_DECODE,
        "PC_KEY_DISPATCH_RULE_ERROR",
        "UNKNOWN_PC_KEY_DISPATCH_ACTION",
    )?;
    let should_dispatch = logic::or(
        cmp::eq(action, PcKeyDispatchAction::DispatchAndClearStickyMods),
        cmp::eq(action, PcKeyDispatchAction::DispatchKeepMods),
    );
    let reset_sticky_mods = cmp::eq(action, PcKeyDispatchAction::DispatchAndClearStickyMods);
    Ok(PcKeyDispatchOut { action, should_dispatch, reset_sticky_mods })
}

pub fn decide_bottom_quick_strip_visibility(
    policy: &OverlayHelpersPolicy<'_>,
    suppress_corner_triggers: bool,
    pc_keyboard_open: bool,
    has_open_corner: bool,
    show_input_card: bool,
    has_strip_content: bool,
) -> Result<bool, &'static str> {
    eval_rw_flag_decode(
        policy.strip_visibility_rows,
        [suppress_corner_triggers, pc_keyboard_open, has_open_corner, show_input_card, has_strip_content],
        FLAG_BOOL_DECODE,
        "STRIP_VISIBILITY_RULE_ERROR",
        "UNKNOWN_STRIP_VISIBILITY",
    )
}

pub fn decide_bottom_quick_strip_order(ime_open: bool) -> QuickStripOrder {
    mux::mux2(ime_open, QuickStripOrder::UserFirst, QuickStripOrder::PrimaryFirst)
}

fn is_pipelinable_typing_kind(kind: &str) -> bool {
    logic::or(kind == "key", kind == "text")
}

pub fn can_pipeline_reliable_input(
    policy: &OverlayHelpersPolicy<'_>,
    in_flight_kinds: &[&str],
    next_kind: &str,
    same_scope: bool,
    max_pipelined_override: Option<usize>,
) -> bool {
    let limit = max_pipelined_override.unwrap_or(policy.max_pipelined_keys);
    logic::and3(
        logic::and(logic::not(in_flight_kinds.is_empty()), cmp::lt(in_flight_kinds.len() as u64, limit as u64)),
        logic::and(same_scope, is_pipelinable_typing_kind(next_kind)),
        in_flight_kinds.iter().all(|kind| is_pipelinable_typing_kind(kind)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_labels_latency_degraded_suffix_and_quality_profile() {
        assert_eq!(format_remote_window_stage_label("awaiting-first-frame"), "正在接收视频数据，等待首帧");
        assert_eq!(format_remote_window_stage_label("unknown"), "等待视频流");
        assert_eq!(resolve_remote_window_route_label(Some("rtc-direct")), Some("P2P 直连"));
        assert_eq!(resolve_remote_window_route_label(Some("other")), None);
        assert_eq!(
            format_target_subtitle(Some("dev"), Some("%1"), 1280, 720, "os-event", true),
            "tmux dev %1 · 1280x720 · OS event · 可操作"
        );
        assert_eq!(
            format_remote_window_route_latency(Some("局域网直连"), Some(11.6), Some(24.2)),
            Some("局域网直连 · 12 ms · 帧延迟 24 ms".to_owned())
        );
        assert_eq!(format_remote_window_route_latency(None, None, None), None);
        assert_eq!(format_remote_window_sender_degraded_suffix(&["focus", "overview"]), " · 码率未生效：focus、overview");
        assert_eq!(format_remote_window_quality_profile(None), "尚未确认");
        assert_eq!(
            format_remote_window_quality_profile(Some(QualityProfileIn { max_bitrate_bps: 8_000_000, max_frame_rate_fps: 60 })),
            "8 Mbps / 60 FPS"
        );
    }

    #[test]
    fn dock_occlusion_dispatch_pipeline_and_table_swap() {
        let p = &DEFAULT_OVERLAY_HELPERS_POLICY;
        assert_eq!(resolve_locked_mode(p, "targetLocked", Some("fullscreen")).unwrap(), LockedModeKind::LockedFullscreen);
        assert_eq!(resolve_locked_mode(p, "idle", Some("fullscreen")).unwrap(), LockedModeKind::Unlocked);
        assert_eq!(decide_composer_enter_action(p, false, false, true, true).unwrap(), ComposerEnterAction::SubmitDraft);
        assert_eq!(decide_composer_enter_action(p, false, false, false, true).unwrap(), ComposerEnterAction::SendRemoteEnter);
        assert_eq!(
            decide_dock_occlusion_plan(p, false, 48, true, false, 310).unwrap(),
            DockOcclusionOut { mode: DockOcclusionMode::PcKeyboardMeasuredDominant, occlusion_px: 310 }
        );
        assert_eq!(
            decide_pc_key_dispatch(p, true, 500, true, false).unwrap(),
            PcKeyDispatchOut { action: PcKeyDispatchAction::DispatchAndClearStickyMods, should_dispatch: true, reset_sticky_mods: true }
        );
        assert!(decide_bottom_quick_strip_visibility(p, false, false, false, false, true).unwrap());
        assert_eq!(decide_bottom_quick_strip_order(true), QuickStripOrder::UserFirst);
        assert!(can_pipeline_reliable_input(p, &["key", "key"], "key", true, None));
        assert!(can_pipeline_reliable_input(p, &["text"], "text", true, None));
        assert!(can_pipeline_reliable_input(p, &["key", "text"], "text", true, None));
        assert!(can_pipeline_reliable_input(p, &["text"], "key", true, None));
        assert!(!can_pipeline_reliable_input(p, &["text"], "click", true, None));
        assert!(!can_pipeline_reliable_input(p, &["click"], "text", true, None));
        assert!(!can_pipeline_reliable_input(p, &["text"], "text", false, None));
        assert!(!can_pipeline_reliable_input(p, &["key", "click"], "key", true, None));
        assert!(!can_pipeline_reliable_input(p, &["key", "key"], "key", true, Some(2)));

        const ALT_LOCK: &[FlagRow<u16, 3>] = &[FlagRow { when: [IS, IS, ANY], out: LockedModeKind::Unlocked as u16 }];
        let alt = OverlayHelpersPolicy { locked_mode_rows: ALT_LOCK, ..DEFAULT_OVERLAY_HELPERS_POLICY };
        assert_eq!(resolve_locked_mode(&alt, "targetLocked", Some("fullscreen")).unwrap(), LockedModeKind::Unlocked);
    }
}
