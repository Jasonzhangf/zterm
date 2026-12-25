//! Pure VideoToolbox/Mac capture policy tables and resolvers.
use crate::capture_policy_chips;
use pipeline_runtime::ontology::CompositeChip;

#[derive(Debug, Clone, Copy)]
pub struct VtRateControlRuleRow {
    pub is_lan_direct: bool,
    pub min_bitrate_bps: u32,
    pub max_bitrate_bps: Option<u32>,
    pub game_mode: Option<bool>,
    pub burst_multiplier_pct: u32,
    pub max_qp: u32,
    pub max_burst_bytes: u32,
    pub op: &'static str,
}

// Explicit LAN vs Non-LAN rate-control table (0.25s VideoToolbox DataRateLimits window):
// - LAN (`is_lan_direct: true`): crisp low QP (28..38) and generous 250ms burst headroom.
// - Non-LAN (`is_lan_direct: false`): strict 250ms anti-spike window + max_qp=51 so VideoToolbox
//   never accumulates a 1.0s bit reservoir and dumps 160-208KB single frames onto WAN/Relay links.
// @table:decisions id=zterm-capture-vt.vt_rate_control_rules object=VideoToolboxRateControlPolicy module=zterm-capture-vt
pub const VT_RATE_CONTROL_RULES: &[VtRateControlRuleRow] = &[
    // --- LAN Direct ---
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 30_000_000, max_bitrate_bps: None, game_mode: Some(true), burst_multiplier_pct: 160, max_qp: 28, max_burst_bytes: 4_000_000, op: "vt_rate_lan_ultra_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 30_000_000, max_bitrate_bps: None, game_mode: Some(false), burst_multiplier_pct: 150, max_qp: 28, max_burst_bytes: 4_000_000, op: "vt_rate_lan_ultra_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 15_000_000, max_bitrate_bps: Some(30_000_000), game_mode: Some(true), burst_multiplier_pct: 155, max_qp: 32, max_burst_bytes: 2_000_000, op: "vt_rate_lan_high_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 15_000_000, max_bitrate_bps: Some(30_000_000), game_mode: Some(false), burst_multiplier_pct: 145, max_qp: 32, max_burst_bytes: 2_000_000, op: "vt_rate_lan_high_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(true), burst_multiplier_pct: 150, max_qp: 34, max_burst_bytes: 1_000_000, op: "vt_rate_lan_mid_high_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(false), burst_multiplier_pct: 140, max_qp: 34, max_burst_bytes: 1_000_000, op: "vt_rate_lan_mid_high_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(true), burst_multiplier_pct: 145, max_qp: 36, max_burst_bytes: 550_000, op: "vt_rate_lan_mid_game" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(false), burst_multiplier_pct: 135, max_qp: 36, max_burst_bytes: 550_000, op: "vt_rate_lan_mid_standard" },
    VtRateControlRuleRow { is_lan_direct: true, min_bitrate_bps: 0, max_bitrate_bps: Some(3_500_000), game_mode: None, burst_multiplier_pct: 135, max_qp: 38, max_burst_bytes: 200_000, op: "vt_rate_lan_low" },
    // --- Non-LAN (WAN / Tailscale / Relay) ---
    // 0.25s DataRateLimits window + max_qp=51 prevents reservoir frame spikes on WAN/Relay links.
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 15_000_000, max_bitrate_bps: None, game_mode: Some(true), burst_multiplier_pct: 115, max_qp: 51, max_burst_bytes: 2_500_000, op: "vt_rate_wan_high_game" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 15_000_000, max_bitrate_bps: None, game_mode: Some(false), burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 2_500_000, op: "vt_rate_wan_high_standard" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(true), burst_multiplier_pct: 115, max_qp: 51, max_burst_bytes: 520_000, op: "vt_rate_wan_mid_high_game" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 8_000_000, max_bitrate_bps: Some(15_000_000), game_mode: Some(false), burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 520_000, op: "vt_rate_wan_mid_high_standard" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(true), burst_multiplier_pct: 115, max_qp: 51, max_burst_bytes: 260_000, op: "vt_rate_wan_mid_game" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 3_500_000, max_bitrate_bps: Some(8_000_000), game_mode: Some(false), burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 260_000, op: "vt_rate_wan_mid_standard" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 1_500_000, max_bitrate_bps: Some(3_500_000), game_mode: None, burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 120_000, op: "vt_rate_wan_low" },
    VtRateControlRuleRow { is_lan_direct: false, min_bitrate_bps: 0, max_bitrate_bps: Some(1_500_000), game_mode: None, burst_multiplier_pct: 110, max_qp: 51, max_burst_bytes: 55_000, op: "vt_rate_wan_floor" },
];

pub fn resolve_vt_rate_control_plan(
    bitrate_bps: u32,
    is_atlas: bool,
    game_mode: bool,
    is_lan_direct: bool,
) -> (u32, u32) {
    let cold = capture_policy_chips::active_vt_rate_control_cold_policy();
    let plan = capture_policy_chips::vt_rate_control_chips()
        .run(
            &cold,
            capture_policy_chips::VtRateControlHotInput {
                bitrate_bps,
                is_atlas,
                game_mode,
                is_lan_direct,
            },
        )
        .expect("VT_RATE_CONTROL_RULES must cover all bitrate_bps, game_mode, and is_lan_direct combinations");
    (plan.burst_bytes, plan.max_qp)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VtFpsCompensationAction {
    PassThrough,
}

#[derive(Debug, Clone, Copy)]
pub struct VtFpsCompensationRule {
    pub valid_fps: bool,
    pub target_below_ceiling: Option<bool>,
    pub action: VtFpsCompensationAction,
}

// (valid_fps, target_below_ceiling) -> VTCompressionSessionEncodeFrame already receives real PTS/duration,
// so AverageBitRate must NEVER be inflated above the QoS bitrate budget.
// @table:decisions id=zterm-capture-vt.vt_fps_compensation_rules object=VideoToolboxRateControlPolicy module=zterm-capture-vt
pub const VT_FPS_COMPENSATION_RULES: &[VtFpsCompensationRule] = &[
    VtFpsCompensationRule {
        valid_fps: false,
        target_below_ceiling: None,
        action: VtFpsCompensationAction::PassThrough,
    },
    VtFpsCompensationRule {
        valid_fps: true,
        target_below_ceiling: Some(false),
        action: VtFpsCompensationAction::PassThrough,
    },
    VtFpsCompensationRule {
        valid_fps: true,
        target_below_ceiling: Some(true),
        action: VtFpsCompensationAction::PassThrough,
    },
];

/// Resolves VideoToolbox `AverageBitRate` without inflating it above the QoS target budget,
/// because `VTCompressionSessionEncodeFrame` already supplies exact presentation timestamps and durations.
pub fn resolve_vt_effective_average_bitrate_bps(
    bitrate_bps: u32,
    target_fps: u32,
    ceiling_fps: u32,
) -> u32 {
    let valid_fps = target_fps > 0 && ceiling_fps > 0;
    let target_below_ceiling = target_fps < ceiling_fps;
    let action = appsdk_table_engine::decide(
        VT_FPS_COMPENSATION_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.valid_fps == valid_fps
                && row.target_below_ceiling.is_none_or(|v| v == target_below_ceiling)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint VT_FPS_COMPENSATION_RULES")[0];
    let VtFpsCompensationAction::PassThrough = action;
    bitrate_bps
}

#[derive(Debug, Clone, Copy)]
pub struct MacDisplayWakeDecisionSpecRow {
    pub when: fn(&MacDisplayWakeDecisionFacts) -> bool,
    pub op: MacDisplayWakeApprovedAction,
}

// @table:decisions object=MacDisplayCaptureWakePolicy module=zterm-capture-vt
pub const MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC: &[MacDisplayWakeDecisionSpecRow] = &[
    MacDisplayWakeDecisionSpecRow {
        when: |f| !f.needs_window_only && f.display_present_and_awake,
        op: MacDisplayWakeApprovedAction::OpenDisplayFilter,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |f| f.needs_window_only && f.window_present && f.host_display_awake,
        op: MacDisplayWakeApprovedAction::OpenWindowFilter,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |f| f.attempt < f.max_wake_attempts,
        op: MacDisplayWakeApprovedAction::WakeAndRetryShareableContent,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |f| !f.needs_explicit_display && f.window_present,
        op: MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter,
    },
    MacDisplayWakeDecisionSpecRow {
        when: |_| true,
        op: MacDisplayWakeApprovedAction::RejectUnavailableSource,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MacDisplayWakeDecisionFacts {
    pub needs_explicit_display: bool,
    pub has_crop_stage: bool,
    pub needs_window_only: bool,
    pub display_present_and_awake: bool,
    pub window_present: bool,
    pub host_display_awake: bool,
    pub attempt: u32,
    pub max_wake_attempts: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MacDisplayWakeApprovedAction {
    OpenDisplayFilter = 1,
    OpenWindowFilter = 2,
    WakeAndRetryShareableContent = 3,
    OpenHeadlessWindowFilter = 4,
    RejectUnavailableSource = 5,
}

/// Native capture reports one ScreenCaptureKit sample per attempt.

pub fn resolve_mac_display_wake_decision(
    facts: MacDisplayWakeDecisionFacts,
) -> MacDisplayWakeApprovedAction {
    capture_policy_chips::mac_display_wake_chips()
        .run(&capture_policy_chips::DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY, facts)
        .expect("wake policy ends with an unconditional rejection")
}

#[derive(Debug, Clone, Copy)]
pub struct MacWindowCaptureFilterDecisionSpecRow {
    pub when: fn(&MacWindowCaptureFilterFacts) -> bool,
    pub op: MacWindowCaptureFilterMode,
}

// @table:decisions object=MacWindowCaptureFilterPolicy module=zterm-capture-vt
pub const MAC_WINDOW_CAPTURE_FILTER_DECISION_SPEC: &[MacWindowCaptureFilterDecisionSpecRow] = &[
    MacWindowCaptureFilterDecisionSpecRow {
        when: |f| {
            f.window_on_screen
                && f.display_available
                && f.window_within_display
                && f.display_awake
        },
        op: MacWindowCaptureFilterMode::DisplayIncludingWindow,
    },
    MacWindowCaptureFilterDecisionSpecRow {
        when: |_| true,
        op: MacWindowCaptureFilterMode::DesktopIndependentWindow,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MacWindowCaptureFilterFacts {
    pub window_on_screen: bool,
    pub display_available: bool,
    pub window_within_display: bool,
    pub display_awake: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum MacWindowCaptureFilterMode {
    DisplayIncludingWindow = 1,
    DesktopIndependentWindow = 2,
}

/// Resolves whether macOS window capture uses display-including isolation (avoiding
/// desktopIndependentWindow vibrancy flicker) or desktopIndependentWindow fallback.

pub fn resolve_mac_window_capture_filter(
    facts: MacWindowCaptureFilterFacts,
) -> MacWindowCaptureFilterMode {
    capture_policy_chips::mac_window_filter_chips()
        .run(&capture_policy_chips::DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY, facts)
        .expect("window filter policy ends with an unconditional fallback")
}
