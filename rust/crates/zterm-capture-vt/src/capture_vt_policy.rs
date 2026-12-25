//! Pure VideoToolbox/Mac capture policy tables and resolvers.
include!("generated/capture_vt_policy_tables.rs");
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
