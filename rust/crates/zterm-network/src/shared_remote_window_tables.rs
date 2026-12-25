//! Canonical cold tables for shared remote-window policies.
//!
//! All shared window/routing/visibility tables live here; TypeScript is a thin
//! binding over the shared WASM chips and no longer owns or passes these rows.

use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};
use serde::Serialize;

fn decide<O: Copy, const N: usize>(
    rules: &[FlagRow<O, N>],
    facts: [bool; N],
) -> Result<O, String> {
    FlagRowPolicy { rules }.decide(facts)
}

// --- thumbnail canvas projection ---
// Facts: [hasValidSource, hasValidContainer, slotWithinLayout, isAtlas]
// @table:decisions id=zterm_network.thumbnail_projection_skip_rules object=ThumbnailCanvasProjection module=zterm_shared hit=unique
pub const THUMBNAIL_PROJECTION_SKIP_RULES: &[FlagRow<bool, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: true },
    FlagRow { when: [IS, NOT, ANY, ANY], out: true },
    FlagRow { when: [IS, IS, NOT, IS], out: true },
    FlagRow { when: [IS, IS, NOT, NOT], out: false },
    FlagRow { when: [IS, IS, IS, ANY], out: false },
];

pub fn thumbnail_projection_should_skip(facts: [bool; 4]) -> Result<bool, String> {
    decide(THUMBNAIL_PROJECTION_SKIP_RULES, facts)
}

// --- stage side gutter ---
// Facts: [blocked, hasSideRoom]
// @table:decisions id=zterm_network.stage_side_gutter_rails_rules object=ViewportZoomPan module=zterm_shared hit=unique
pub const STAGE_SIDE_GUTTER_RAILS_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [IS, ANY], out: false },
    FlagRow { when: [NOT, NOT], out: false },
    FlagRow { when: [NOT, IS], out: true },
];

pub fn stage_side_gutter_side_rails(facts: [bool; 2]) -> Result<bool, String> {
    decide(STAGE_SIDE_GUTTER_RAILS_RULES, facts)
}

// --- stream visibility ---
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
#[repr(u8)]
pub enum StreamVisibilityMode {
    Active = 0,
    PreviewVisible = 1,
    BackgroundPaused = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamVisibilityPolicyDecision {
    pub delivery_mode: StreamVisibilityMode,
    pub video_paused: bool,
    pub max_frame_rate_cap: Option<u32>,
    pub max_bitrate_cap_bps: Option<u32>,
}

const STREAM_VISIBILITY_ACTIVE_DECISION: StreamVisibilityPolicyDecision = StreamVisibilityPolicyDecision {
    delivery_mode: StreamVisibilityMode::Active,
    video_paused: false,
    max_frame_rate_cap: None,
    max_bitrate_cap_bps: None,
};
const STREAM_VISIBILITY_PREVIEW_DECISION: StreamVisibilityPolicyDecision = StreamVisibilityPolicyDecision {
    delivery_mode: StreamVisibilityMode::PreviewVisible,
    video_paused: false,
    max_frame_rate_cap: Some(8),
    max_bitrate_cap_bps: Some(800_000),
};
const STREAM_VISIBILITY_BACKGROUND_DECISION: StreamVisibilityPolicyDecision = StreamVisibilityPolicyDecision {
    delivery_mode: StreamVisibilityMode::BackgroundPaused,
    video_paused: true,
    max_frame_rate_cap: Some(1),
    max_bitrate_cap_bps: Some(150_000),
};

// Facts: [appForeground, isFocused, isVisibleInPreview, isAtlas]
// @table:decisions id=zterm_network.stream_visibility_rules object=StreamVisibilityPolicy module=zterm_shared hit=unique
pub const STREAM_VISIBILITY_RULES: &[FlagRow<StreamVisibilityPolicyDecision, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: STREAM_VISIBILITY_BACKGROUND_DECISION },
    FlagRow { when: [IS, IS, ANY, ANY], out: STREAM_VISIBILITY_ACTIVE_DECISION },
    FlagRow { when: [IS, NOT, ANY, IS], out: STREAM_VISIBILITY_ACTIVE_DECISION },
    FlagRow { when: [IS, NOT, IS, NOT], out: STREAM_VISIBILITY_PREVIEW_DECISION },
    FlagRow { when: [IS, NOT, NOT, NOT], out: STREAM_VISIBILITY_BACKGROUND_DECISION },
];

pub fn resolve_stream_visibility(
    facts: [bool; 4],
) -> Result<StreamVisibilityPolicyDecision, String> {
    decide(STREAM_VISIBILITY_RULES, facts)
}

// --- focus canvas backend / atlas uv crop ---
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum FocusCanvasBackend {
    WebGl2 = 0,
    WebGl1 = 1,
    TwoD = 2,
}

impl FocusCanvasBackend {
    pub fn as_str(self) -> &'static str {
        ["webgl2", "webgl1", "2d"][self as usize]
    }
}

// Facts: [contextLost, webgl2Available, webgl1Available]
// @table:decisions id=zterm_network.focus_canvas_backend_rules object=FocusCanvasBackend module=zterm_shared hit=unique
pub const FOCUS_CANVAS_BACKEND_RULES: &[FlagRow<FocusCanvasBackend, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: FocusCanvasBackend::TwoD },
    FlagRow { when: [NOT, IS, ANY], out: FocusCanvasBackend::WebGl2 },
    FlagRow { when: [NOT, NOT, IS], out: FocusCanvasBackend::WebGl1 },
    FlagRow { when: [NOT, NOT, NOT], out: FocusCanvasBackend::TwoD },
];

pub fn resolve_focus_canvas_backend(facts: [bool; 3]) -> Result<FocusCanvasBackend, String> {
    decide(FOCUS_CANVAS_BACKEND_RULES, facts)
}

// Facts: [hasValidVideo, hasValidCrop]
// @table:decisions id=zterm_network.atlas_focus_uv_crop_rules object=AtlasFocusUvCrop module=zterm_shared hit=unique
pub const ATLAS_FOCUS_UV_CROP_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [IS, IS], out: true },
    FlagRow { when: [IS, NOT], out: false },
    FlagRow { when: [NOT, ANY], out: false },
];

pub fn atlas_focus_uv_crop_enabled(facts: [bool; 2]) -> Result<bool, String> {
    decide(ATLAS_FOCUS_UV_CROP_RULES, facts)
}

// --- virtual display size validation ---
pub const VIRTUAL_DISPLAY_SIZE_RANGE_ERROR: &str = "虚拟扩展屏宽高必须为偶数且范围为 320–4096";
pub const VIRTUAL_DISPLAY_SIZE_AREA_ERROR: &str = "虚拟扩展屏面积不能超过 8388608 像素";

// Facts: [evenInRange, withinArea]
// @table:decisions id=zterm_network.virtual_display_size_rules object=VirtualDisplaySizeValidation module=zterm_shared hit=unique
pub const VIRTUAL_DISPLAY_SIZE_RULES: &[FlagRow<Option<&'static str>, 2>] = &[
    FlagRow { when: [NOT, ANY], out: Some(VIRTUAL_DISPLAY_SIZE_RANGE_ERROR) },
    FlagRow { when: [IS, NOT], out: Some(VIRTUAL_DISPLAY_SIZE_AREA_ERROR) },
    FlagRow { when: [IS, IS], out: None },
];

pub fn validate_virtual_display_size(facts: [bool; 2]) -> Result<Option<&'static str>, String> {
    decide(VIRTUAL_DISPLAY_SIZE_RULES, facts)
}

// --- app stream routing ---
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum AppStreamRoutingAction {
    DirectSolo = 0,
    OpenVirtualSizer = 1,
    StandaloneVirtualDisplay = 2,
    DirectSoloApp = 3,
    MergeMultiApp = 4,
}

impl AppStreamRoutingAction {
    pub fn as_str(self) -> &'static str {
        [
            "direct-solo",
            "open-virtual-sizer",
            "standalone-virtual-display",
            "direct-solo-app",
            "merge-multi-app",
        ][self as usize]
    }
}

// Facts: [targetDisplay, targetVirtualDisplay, targetHostBrowser, choiceMerge, standaloneReady]
// @table:decisions id=zterm_network.app_stream_routing_rules object=AppStreamRoutingPolicy module=zterm_shared hit=unique
pub const APP_STREAM_ROUTING_RULES: &[FlagRow<AppStreamRoutingAction, 5>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY], out: AppStreamRoutingAction::DirectSolo },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY], out: AppStreamRoutingAction::OpenVirtualSizer },
    FlagRow { when: [NOT, NOT, ANY, IS, ANY], out: AppStreamRoutingAction::MergeMultiApp },
    FlagRow { when: [NOT, NOT, IS, NOT, IS], out: AppStreamRoutingAction::StandaloneVirtualDisplay },
    FlagRow { when: [NOT, NOT, ANY, NOT, NOT], out: AppStreamRoutingAction::DirectSoloApp },
    FlagRow { when: [NOT, NOT, NOT, NOT, IS], out: AppStreamRoutingAction::DirectSoloApp },
];

pub fn resolve_app_stream_routing(facts: [bool; 5]) -> Result<AppStreamRoutingAction, String> {
    decide(APP_STREAM_ROUTING_RULES, facts)
}

// --- display app mover ---
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayAppMoverMode {
    pub visible: bool,
    pub mode: &'static str,
    pub default_fullscreen: bool,
    pub button_label: &'static str,
    pub panel_title: &'static str,
    pub item_action_label: &'static str,
}

// Facts: [isDisplay, isVirtual]
// @table:decisions id=zterm_network.display_app_mover_rules object=RemoteWindowStream module=zterm_shared hit=unique
pub const DISPLAY_APP_MOVER_MODE_RULES: &[FlagRow<DisplayAppMoverMode, 2>] = &[
    FlagRow {
        when: [NOT, ANY],
        out: DisplayAppMoverMode {
            visible: false,
            mode: "hidden",
            default_fullscreen: false,
            button_label: "",
            panel_title: "",
            item_action_label: "",
        },
    },
    FlagRow {
        when: [IS, IS],
        out: DisplayAppMoverMode {
            visible: true,
            mode: "virtual-display",
            default_fullscreen: true,
            button_label: "移入全屏",
            panel_title: "选择 APP 移入虚拟屏并全屏",
            item_action_label: "移入并全屏",
        },
    },
    FlagRow {
        when: [IS, NOT],
        out: DisplayAppMoverMode {
            visible: true,
            mode: "physical-display",
            default_fullscreen: false,
            button_label: "移入应用",
            panel_title: "选择 APP 移到此屏幕",
            item_action_label: "移到此屏",
        },
    },
];

pub fn resolve_display_app_mover(facts: [bool; 2]) -> Result<DisplayAppMoverMode, String> {
    decide(DISPLAY_APP_MOVER_MODE_RULES, facts)
}

// --- source picker ---
// Facts: [supportsStream, hasBrowserCapability]
// @table:decisions id=zterm_network.source_picker_visible_kinds_rules object=SourcePickerPolicy module=zterm_shared hit=unique
pub const SOURCE_PICKER_VISIBLE_KINDS_RULES: &[FlagRow<&'static [&'static str], 2>] = &[
    FlagRow { when: [NOT, ANY], out: &["tui"] },
    FlagRow { when: [IS, NOT], out: &["tui", "stream"] },
    FlagRow { when: [IS, IS], out: &["tui", "stream", "host-browser"] },
];

pub fn source_picker_visible_kinds(facts: [bool; 2]) -> Result<&'static [&'static str], String> {
    decide(SOURCE_PICKER_VISIBLE_KINDS_RULES, facts)
}

// Facts: [supportsStream, groupStatusLiveOrSaved]
// @table:decisions id=zterm_network.source_picker_shared_group_rules object=SourcePickerPolicy module=zterm_shared hit=unique
pub const SOURCE_PICKER_SHARED_GROUP_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [NOT, ANY], out: false },
    FlagRow { when: [IS, NOT], out: false },
    FlagRow { when: [IS, IS], out: true },
];

pub fn source_picker_show_shared_group(facts: [bool; 2]) -> Result<bool, String> {
    decide(SOURCE_PICKER_SHARED_GROUP_RULES, facts)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostLauncherActions {
    pub show_tui: bool,
    pub show_shared_group: bool,
    pub show_stream: bool,
    pub show_fullscreen: bool,
    pub show_standalone: bool,
    pub show_browser: bool,
}

const LAUNCHER_TUI_ONLY: HostLauncherActions = HostLauncherActions {
    show_tui: true,
    show_shared_group: false,
    show_stream: false,
    show_fullscreen: false,
    show_standalone: false,
    show_browser: false,
};
const LAUNCHER_STREAM_NO_GROUP: HostLauncherActions = HostLauncherActions {
    show_tui: true,
    show_shared_group: false,
    show_stream: true,
    show_fullscreen: true,
    show_standalone: true,
    show_browser: false,
};
const LAUNCHER_STREAM_NO_GROUP_BROWSER: HostLauncherActions = HostLauncherActions {
    show_browser: true,
    ..LAUNCHER_STREAM_NO_GROUP
};
const LAUNCHER_STREAM_GROUP: HostLauncherActions = HostLauncherActions {
    show_tui: true,
    show_shared_group: true,
    show_stream: true,
    show_fullscreen: true,
    show_standalone: true,
    show_browser: false,
};
const LAUNCHER_STREAM_GROUP_BROWSER: HostLauncherActions = HostLauncherActions {
    show_browser: true,
    ..LAUNCHER_STREAM_GROUP
};

// Facts: [supportsStream, hasLiveOrSavedGroup, hasBrowserCapability]
// @table:decisions id=zterm_network.source_picker_launcher_rules object=SourcePickerPolicy module=zterm_shared hit=unique
pub const SOURCE_PICKER_LAUNCHER_RULES: &[FlagRow<HostLauncherActions, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: LAUNCHER_TUI_ONLY },
    FlagRow { when: [IS, NOT, NOT], out: LAUNCHER_STREAM_NO_GROUP },
    FlagRow { when: [IS, NOT, IS], out: LAUNCHER_STREAM_NO_GROUP_BROWSER },
    FlagRow { when: [IS, IS, NOT], out: LAUNCHER_STREAM_GROUP },
    FlagRow { when: [IS, IS, IS], out: LAUNCHER_STREAM_GROUP_BROWSER },
];

pub fn resolve_source_picker_launcher(facts: [bool; 3]) -> Result<HostLauncherActions, String> {
    decide(SOURCE_PICKER_LAUNCHER_RULES, facts)
}

// --- remote audio command ---
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum RemoteAudioCommand {
    None = 0,
    Start = 1,
    Stop = 2,
}

impl RemoteAudioCommand {
    pub fn as_str(self) -> &'static str {
        ["none", "start", "stop"][self as usize]
    }
}

// Facts: [streaming, desiredEnabled, active]
// @table:decisions id=zterm_network.remote_audio_command_rules object=RemoteAudioStreamPolicy module=zterm_shared hit=unique
pub const REMOTE_AUDIO_COMMAND_RULES: &[FlagRow<RemoteAudioCommand, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: RemoteAudioCommand::None },
    FlagRow { when: [IS, IS, NOT], out: RemoteAudioCommand::Start },
    FlagRow { when: [IS, IS, IS], out: RemoteAudioCommand::None },
    FlagRow { when: [IS, NOT, IS], out: RemoteAudioCommand::Stop },
    FlagRow { when: [IS, NOT, NOT], out: RemoteAudioCommand::None },
];

pub fn resolve_remote_audio_command(facts: [bool; 3]) -> Result<RemoteAudioCommand, String> {
    decide(REMOTE_AUDIO_COMMAND_RULES, facts)
}

// --- game mode profile / capture policy ---
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameModePolicyDecision {
    pub playout_delay_sec: f64,
    pub jitter_buffer_target_ms: u32,
    pub default_fps: u32,
    pub max_fps_cap: u32,
    pub max_bitrate_cap_bps: u64,
    pub min_lan_bitrate_bps: u64,
    pub keyframe_interval_sec: u32,
    pub max_frame_age_ms: u32,
    pub force_hardware_keyboard: bool,
}

const GAME_MODE_MAX_FPS_CAP: u32 = 144;
const GAME_MODE_LAN: GameModePolicyDecision = GameModePolicyDecision {
    playout_delay_sec: 0.0,
    jitter_buffer_target_ms: 0,
    default_fps: 120,
    max_fps_cap: GAME_MODE_MAX_FPS_CAP,
    max_bitrate_cap_bps: 80_000_000,
    min_lan_bitrate_bps: 25_000_000,
    keyframe_interval_sec: 12,
    max_frame_age_ms: 24,
    force_hardware_keyboard: true,
};
const GAME_MODE_TAILSCALE: GameModePolicyDecision = GameModePolicyDecision {
    playout_delay_sec: 0.008,
    jitter_buffer_target_ms: 8,
    default_fps: 60,
    max_fps_cap: GAME_MODE_MAX_FPS_CAP,
    max_bitrate_cap_bps: 35_000_000,
    min_lan_bitrate_bps: 12_000_000,
    keyframe_interval_sec: 12,
    max_frame_age_ms: 28,
    force_hardware_keyboard: true,
};
const GAME_MODE_P2P: GameModePolicyDecision = GameModePolicyDecision {
    playout_delay_sec: 0.008,
    jitter_buffer_target_ms: 8,
    default_fps: 60,
    max_fps_cap: GAME_MODE_MAX_FPS_CAP,
    max_bitrate_cap_bps: 35_000_000,
    min_lan_bitrate_bps: 12_000_000,
    keyframe_interval_sec: 12,
    max_frame_age_ms: 28,
    force_hardware_keyboard: true,
};
const GAME_MODE_RELAY: GameModePolicyDecision = GameModePolicyDecision {
    playout_delay_sec: 0.016,
    jitter_buffer_target_ms: 16,
    default_fps: 30,
    max_fps_cap: GAME_MODE_MAX_FPS_CAP,
    max_bitrate_cap_bps: 20_000_000,
    min_lan_bitrate_bps: 6_000_000,
    keyframe_interval_sec: 12,
    max_frame_age_ms: 36,
    force_hardware_keyboard: true,
};
const GAME_MODE_UNKNOWN: GameModePolicyDecision = GAME_MODE_RELAY;
const GAME_MODE_OFF: GameModePolicyDecision = GameModePolicyDecision {
    playout_delay_sec: 0.03,
    jitter_buffer_target_ms: 30,
    default_fps: 60,
    max_fps_cap: GAME_MODE_MAX_FPS_CAP,
    max_bitrate_cap_bps: 80_000_000,
    min_lan_bitrate_bps: 0,
    keyframe_interval_sec: 12,
    max_frame_age_ms: 120,
    force_hardware_keyboard: false,
};

// Facts: [gameMode, pathLan, pathTailscale, pathP2p, pathRelay, pathUnknown]
// @table:decisions id=zterm_network.game_mode_profile_rules object=GameModeProfilePolicy module=zterm_shared hit=unique
pub const GAME_MODE_PROFILE_RULES: &[FlagRow<GameModePolicyDecision, 6>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY, ANY], out: GAME_MODE_OFF },
    FlagRow { when: [IS, IS, NOT, NOT, NOT, NOT], out: GAME_MODE_LAN },
    FlagRow { when: [IS, NOT, IS, NOT, NOT, NOT], out: GAME_MODE_TAILSCALE },
    FlagRow { when: [IS, NOT, NOT, IS, NOT, NOT], out: GAME_MODE_P2P },
    FlagRow { when: [IS, NOT, NOT, NOT, IS, NOT], out: GAME_MODE_RELAY },
    FlagRow { when: [IS, NOT, NOT, NOT, NOT, IS], out: GAME_MODE_UNKNOWN },
];

pub fn resolve_game_mode_profile(facts: [bool; 6]) -> Result<GameModePolicyDecision, String> {
    decide(GAME_MODE_PROFILE_RULES, facts)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameModeCapturePolicy {
    pub cap_to_target_display: bool,
    pub allow_zoom_amplification: bool,
    pub lock_fullscreen_viewport: bool,
}

// Facts: [gameMode]
// @table:decisions id=zterm_network.game_mode_capture_policy_rules object=GameModeProfilePolicy module=zterm_shared hit=unique
pub const GAME_MODE_CAPTURE_POLICY_RULES: &[FlagRow<GameModeCapturePolicy, 1>] = &[
    FlagRow {
        when: [IS],
        out: GameModeCapturePolicy {
            cap_to_target_display: true,
            allow_zoom_amplification: false,
            lock_fullscreen_viewport: true,
        },
    },
    FlagRow {
        when: [NOT],
        out: GameModeCapturePolicy {
            cap_to_target_display: false,
            allow_zoom_amplification: true,
            lock_fullscreen_viewport: false,
        },
    },
];

pub fn resolve_game_mode_capture_policy(facts: [bool; 1]) -> Result<GameModeCapturePolicy, String> {
    decide(GAME_MODE_CAPTURE_POLICY_RULES, facts)
}

// Standard gamepad button index -> XUSB bit mask. Plain constant mapping (not a policy table).
pub const STANDARD_GAMEPAD_TO_XUSB_BUTTON_MAP: &[(usize, i64)] = &[
    (0, 0x1000),
    (1, 0x2000),
    (2, 0x4000),
    (3, 0x8000),
    (4, 0x0100),
    (5, 0x0200),
    (8, 0x0020),
    (9, 0x0010),
    (10, 0x0040),
    (11, 0x0080),
    (12, 0x0001),
    (13, 0x0002),
    (14, 0x0004),
    (15, 0x0008),
    (16, 0x0400),
];

// --- virtual control tap / drag ---
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum VirtualControlTapAction {
    LatchedModifier = 0,
    KeySequence = 1,
    TextSequence = 2,
    SingleKey = 3,
    None = 4,
}

impl VirtualControlTapAction {
    pub fn as_str(self) -> &'static str {
        ["latched-modifier", "key-sequence", "text-sequence", "single-key", "none"][self as usize]
    }
}

// Facts (mutually exclusive, normalized in classifier):
// [isLatchedModifier, hasKeySequence, hasTextSequence, isSingleKey]
// @table:decisions id=zterm_network.virtual_control_tap_action_rules object=VirtualControlTapAction module=zterm_shared hit=unique
pub const VIRTUAL_CONTROL_TAP_ACTION_RULES: &[FlagRow<VirtualControlTapAction, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: VirtualControlTapAction::LatchedModifier },
    FlagRow { when: [NOT, IS, ANY, ANY], out: VirtualControlTapAction::KeySequence },
    FlagRow { when: [NOT, NOT, IS, ANY], out: VirtualControlTapAction::TextSequence },
    FlagRow { when: [NOT, NOT, NOT, IS], out: VirtualControlTapAction::SingleKey },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: VirtualControlTapAction::None },
];

pub fn resolve_virtual_control_tap_action(facts: [bool; 4]) -> Result<VirtualControlTapAction, String> {
    decide(VIRTUAL_CONTROL_TAP_ACTION_RULES, facts)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum VirtualControlDragMode {
    ImmediateDrag = 0,
    WidgetLocal = 1,
    LongPressDrag = 2,
}

impl VirtualControlDragMode {
    pub fn as_str(self) -> &'static str {
        ["immediate-drag", "widget-local", "long-press-drag"][self as usize]
    }
}

// Facts (mutually exclusive, normalized in classifier):
// [editing, collapsedVirtualMouse, expandedMouseWheel, expandedMouseBody]
// @table:decisions id=zterm_network.virtual_control_drag_mode_rules object=VirtualControlDragPolicy module=zterm_shared hit=unique
pub const VIRTUAL_CONTROL_DRAG_MODE_RULES: &[FlagRow<VirtualControlDragMode, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: VirtualControlDragMode::ImmediateDrag },
    FlagRow { when: [NOT, IS, ANY, ANY], out: VirtualControlDragMode::ImmediateDrag },
    FlagRow { when: [NOT, NOT, IS, ANY], out: VirtualControlDragMode::WidgetLocal },
    FlagRow { when: [NOT, NOT, NOT, IS], out: VirtualControlDragMode::ImmediateDrag },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: VirtualControlDragMode::LongPressDrag },
];

pub fn resolve_virtual_control_drag_mode(facts: [bool; 4]) -> Result<VirtualControlDragMode, String> {
    decide(VIRTUAL_CONTROL_DRAG_MODE_RULES, facts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boolean_tables_are_unique_and_total() {
        for bits in 0..(1u32 << 4) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0];
            thumbnail_projection_should_skip(f).unwrap();
            resolve_stream_visibility(f).unwrap();
        }
        for bits in 0..(1u32 << 2) {
            let f = [(bits & 1) != 0, (bits & 2) != 0];
            stage_side_gutter_side_rails(f).unwrap();
            resolve_display_app_mover(f).unwrap();
            atlas_focus_uv_crop_enabled(f).unwrap();
            validate_virtual_display_size(f).unwrap();
            source_picker_visible_kinds(f).unwrap();
            source_picker_show_shared_group(f).unwrap();
        }
        for bits in 0..(1u32 << 3) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0];
            resolve_focus_canvas_backend(f).unwrap();
            resolve_source_picker_launcher(f).unwrap();
            resolve_remote_audio_command(f).unwrap();
        }
        for bits in 0..(1u32 << 5) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0, (bits & 16) != 0];
            resolve_app_stream_routing(f).unwrap();
        }
        // Normalized facts: gameMode=off, or gameMode=on with exactly one path kind.
        for kind in 0..6usize {
            let mut f = [false; 6];
            if kind < 5 {
                f[0] = true;
                f[1 + kind] = true;
            }
            resolve_game_mode_profile(f).unwrap();
        }
        resolve_game_mode_capture_policy([true]).unwrap();
        resolve_game_mode_capture_policy([false]).unwrap();
        for bits in 0..(1u32 << 4) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0];
            resolve_virtual_control_tap_action(f).unwrap();
            resolve_virtual_control_drag_mode(f).unwrap();
        }
    }

    #[test]
    fn representative_decisions_match_shared_contract() {
        assert_eq!(resolve_focus_canvas_backend([false, true, true]).unwrap(), FocusCanvasBackend::WebGl2);
        assert_eq!(resolve_focus_canvas_backend([true, true, true]).unwrap(), FocusCanvasBackend::TwoD);
        assert_eq!(resolve_display_app_mover([true, true]).unwrap().mode, "virtual-display");
        assert_eq!(resolve_display_app_mover([true, false]).unwrap().mode, "physical-display");
        assert_eq!(resolve_display_app_mover([false, false]).unwrap().mode, "hidden");
        assert_eq!(resolve_app_stream_routing([false, false, true, false, true]).unwrap(), AppStreamRoutingAction::StandaloneVirtualDisplay);
        assert_eq!(resolve_remote_audio_command([true, true, false]).unwrap(), RemoteAudioCommand::Start);
        assert_eq!(resolve_remote_audio_command([true, false, true]).unwrap(), RemoteAudioCommand::Stop);
        assert_eq!(resolve_remote_audio_command([false, true, true]).unwrap(), RemoteAudioCommand::None);
        assert_eq!(resolve_stream_visibility([true, false, true, false]).unwrap().delivery_mode, StreamVisibilityMode::PreviewVisible);
        assert_eq!(resolve_stream_visibility([true, false, false, true]).unwrap().delivery_mode, StreamVisibilityMode::Active);
        assert_eq!(resolve_game_mode_profile([true, true, false, false, false, false]).unwrap().default_fps, 120);
        assert_eq!(resolve_game_mode_profile([true, false, false, false, true, false]).unwrap().default_fps, 30);
        assert_eq!(resolve_game_mode_profile([false, true, false, false, false, false]).unwrap().default_fps, 60);
        assert!(!resolve_game_mode_profile([false, true, false, false, false, false]).unwrap().force_hardware_keyboard);
        assert!(resolve_game_mode_capture_policy([true]).unwrap().cap_to_target_display);
        assert!(!resolve_game_mode_capture_policy([false]).unwrap().cap_to_target_display);
        assert_eq!(resolve_virtual_control_tap_action([false, true, false, false]).unwrap(), VirtualControlTapAction::KeySequence);
        assert_eq!(resolve_virtual_control_drag_mode([false, false, true, false]).unwrap(), VirtualControlDragMode::WidgetLocal);
    }
}
