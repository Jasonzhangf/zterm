//! Compile-time `#[compile_chips(typed)]` (`StaticChain::bind_chips`) circuits for
//! non-Windows `zterm-capture-vt` policies:
//! - VideoToolbox rate control (`capture.vt.rate_control`)
//! - macOS display capture wake (`capture.mac.display_wake`)
//! - macOS window capture filter (`capture.mac.window_filter`)
//! - Atlas bandwidth ROI (`capture.atlas.budget_roi`)
//! - Atlas per-tile quality (`capture.atlas.tile_quality`)
//! - Linux ffmpeg ABR respawn (`capture.linux.abr_respawn`)
//! - Linux X11 encoder parameter clamping/flags (`capture.linux.x11_encoder_plan`)
//! - Virtual display topology selection (`capture.virtual_display.topology`)
//!
//! AppSDK Chip Spec §2.1, §3 & §4.1:
//! - Cold slot (`&C`): typed `XxxColdPolicy` holding frozen `@table:decisions` rows and thresholds.
//! - Hot slot (`I`): compact `Copy` fact structs; every port is size-locked to `<= 128` bytes.
//! - Rules are evaluated only through `appsdk_table_engine::{decide, find_rule}`.
//! - IO stays outside in `lib.rs`, `linux.rs`, and `virtual_display.rs`.

use zterm_chip_wrapper::zterm_chips_typed;
use crate::virtual_display::{
    WindowsDisplayTopologyAction, WindowsDisplayTopologyRule, WINDOWS_DISPLAY_TOPOLOGY_RULES,
};
use crate::{
    MacDisplayWakeApprovedAction, MacDisplayWakeDecisionFacts, MacDisplayWakeDecisionSpecRow,
    MacWindowCaptureFilterDecisionSpecRow, MacWindowCaptureFilterFacts,
    MacWindowCaptureFilterMode, VtRateControlRuleRow, MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC,
    MAC_WINDOW_CAPTURE_FILTER_DECISION_SPEC, VT_RATE_CONTROL_RULES,
};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};

// =============================================================================================
// Circuit 1: VideoToolbox rate control  (select tier -> compute burst/qp)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct VtRateControlColdPolicy {
    pub rules: &'static [VtRateControlRuleRow],
    pub window_divisor_lan: u64,
    pub window_divisor_wan: u64,
    pub min_floor_lan_standard: u64,
    pub min_floor_lan_atlas: u64,
    pub min_floor_wan_standard: u64,
    pub min_floor_wan_atlas: u64,
    pub atlas_multiplier_pct: u64,
    pub atlas_cap_bytes: u64,
}

pub const DEFAULT_VT_RATE_CONTROL_COLD_POLICY: VtRateControlColdPolicy = VtRateControlColdPolicy {
    rules: VT_RATE_CONTROL_RULES,
    window_divisor_lan: 4, // 0.25s averaging window for LAN crispness
    window_divisor_wan: 4, // 0.25s anti-spike window preventing 1.0s reservoir dumps on WAN/Relay
    min_floor_lan_standard: 64_000,
    min_floor_lan_atlas: 96_000,
    min_floor_wan_standard: 32_000,
    min_floor_wan_atlas: 44_000,
    atlas_multiplier_pct: 120,
    atlas_cap_bytes: 1_200_000,
};

/// Builds the active VideoToolbox cold policy from the SHA-256-locked `zterm-network` profile.
pub fn active_vt_rate_control_cold_policy() -> VtRateControlColdPolicy {
    let vt = zterm_network::active_network_policy().profile.vt_rate;
    VtRateControlColdPolicy {
        rules: VT_RATE_CONTROL_RULES,
        window_divisor_lan: vt.window_divisor_lan,
        window_divisor_wan: vt.window_divisor_wan,
        min_floor_lan_standard: vt.min_floor_lan_standard,
        min_floor_lan_atlas: vt.min_floor_lan_atlas,
        min_floor_wan_standard: vt.min_floor_wan_standard,
        min_floor_wan_atlas: vt.min_floor_wan_atlas,
        atlas_multiplier_pct: vt.atlas_multiplier_pct,
        atlas_cap_bytes: vt.atlas_cap_bytes,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct VtRateControlHotInput {
    pub bitrate_bps: u32,
    pub is_atlas: bool,
    pub game_mode: bool,
    pub is_lan_direct: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct VtRateControlTierMatch {
    pub bitrate_bps: u32,
    pub is_atlas: bool,
    pub is_lan_direct: bool,
    pub burst_multiplier_pct: u32,
    pub max_qp: u32,
    pub max_burst_bytes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VtRateControlPlan {
    pub burst_bytes: u32,
    pub max_qp: u32,
}

fn chip_select_vt_rate_tier(
    cold: &VtRateControlColdPolicy,
    hot: VtRateControlHotInput,
) -> Result<VtRateControlTierMatch, String> {
    let row = table_engine::decide(
        cold.rules,
        table_engine::Mode::Unique,
        |r| {
            r.is_lan_direct == hot.is_lan_direct
                && hot.bitrate_bps >= r.min_bitrate_bps
                && r.max_bitrate_bps.is_none_or(|max_bps| hot.bitrate_bps < max_bps)
                && r.game_mode.is_none_or(|gm| gm == hot.game_mode)
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?[0];
    Ok(VtRateControlTierMatch {
        bitrate_bps: hot.bitrate_bps,
        is_atlas: hot.is_atlas,
        is_lan_direct: hot.is_lan_direct,
        burst_multiplier_pct: row.burst_multiplier_pct,
        max_qp: row.max_qp,
        max_burst_bytes: row.max_burst_bytes,
    })
}

fn chip_compute_vt_rate_window(
    cold: &VtRateControlColdPolicy,
    tier: VtRateControlTierMatch,
) -> Result<VtRateControlPlan, String> {
    let min_floor = [
        cold.min_floor_wan_standard,
        cold.min_floor_wan_atlas,
        cold.min_floor_lan_standard,
        cold.min_floor_lan_atlas,
    ][(tier.is_lan_direct as usize) * 2 + tier.is_atlas as usize];
    let base_cap = tier.max_burst_bytes as u64;
    let atlas_cap = (base_cap * cold.atlas_multiplier_pct / 100).min(cold.atlas_cap_bytes);
    let cap_bytes = [base_cap, atlas_cap][tier.is_atlas as usize];
    let divisor = [cold.window_divisor_wan, cold.window_divisor_lan][tier.is_lan_direct as usize].max(1);
    let base_window_bytes =
        (tier.bitrate_bps as u64) * (tier.burst_multiplier_pct as u64) / 100 / 8 / divisor;
    let atlas_window_bytes = base_window_bytes * cold.atlas_multiplier_pct / 100;
    let raw_window_bytes = [base_window_bytes, atlas_window_bytes][tier.is_atlas as usize];
    let burst_bytes = raw_window_bytes.clamp(min_floor.min(cap_bytes), cap_bytes) as u32;
    Ok(VtRateControlPlan {
        burst_bytes,
        max_qp: tier.max_qp,
    })
}

zterm_chips_typed!(
    pub vt_rate_control_chips,
    CompositeChip<
    VtRateControlColdPolicy,
    VtRateControlHotInput,
    VtRateControlPlan,
>,
    pre {
const { assert!(std::mem::size_of::<VtRateControlHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<VtRateControlTierMatch>() <= 128); }
    const { assert!(std::mem::size_of::<VtRateControlPlan>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.vt.rate_control",
        "vt_rate_request",
        "vt_rate_plan",
        [
            Chip::new(
                "select_vt_rate_tier",
                "vt_rate_request",
                "vt_rate_tier",
                Effect::Pure,
                chip_select_vt_rate_tier,
            ),
            Chip::new(
                "compute_vt_rate_window",
                "vt_rate_tier",
                "vt_rate_plan",
                Effect::Pure,
                chip_compute_vt_rate_window,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 2: macOS display capture wake  (normalize -> decide wake action)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct MacDisplayWakeColdPolicy {
    pub rules: &'static [MacDisplayWakeDecisionSpecRow],
    pub default_max_wake_attempts: u32,
}

pub const DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY: MacDisplayWakeColdPolicy =
    MacDisplayWakeColdPolicy {
        rules: MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC,
        default_max_wake_attempts: 12,
    };

fn chip_normalize_mac_wake_facts(
    cold: &MacDisplayWakeColdPolicy,
    mut facts: MacDisplayWakeDecisionFacts,
) -> Result<MacDisplayWakeDecisionFacts, String> {
    facts.max_wake_attempts = [
        cold.default_max_wake_attempts,
        facts.max_wake_attempts,
    ][(facts.max_wake_attempts != 0) as usize];
    Ok(facts)
}

fn chip_decide_mac_display_wake(
    cold: &MacDisplayWakeColdPolicy,
    facts: MacDisplayWakeDecisionFacts,
) -> Result<MacDisplayWakeApprovedAction, String> {
    table_engine::decide(
        cold.rules,
        table_engine::Mode::Ordered,
        |row| (row.when)(&facts),
        |row| Ok(row.op),
    )
    .map(|plan| plan[0])
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub mac_display_wake_chips,
    CompositeChip<
    MacDisplayWakeColdPolicy,
    MacDisplayWakeDecisionFacts,
    MacDisplayWakeApprovedAction,
>,
    pre {
const { assert!(std::mem::size_of::<MacDisplayWakeDecisionFacts>() <= 128); }
    const { assert!(std::mem::size_of::<MacDisplayWakeApprovedAction>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.mac.display_wake",
        "mac_wake_facts",
        "mac_wake_action",
        [
            Chip::new(
                "normalize_mac_wake_facts",
                "mac_wake_facts",
                "mac_wake_normalized",
                Effect::Pure,
                chip_normalize_mac_wake_facts,
            ),
            Chip::new(
                "decide_mac_display_wake",
                "mac_wake_normalized",
                "mac_wake_action",
                Effect::Pure,
                chip_decide_mac_display_wake,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 3: macOS window capture filter  (classify -> decide filter mode)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct MacWindowFilterColdPolicy {
    pub rules: &'static [MacWindowCaptureFilterDecisionSpecRow],
}

pub const DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY: MacWindowFilterColdPolicy =
    MacWindowFilterColdPolicy {
        rules: MAC_WINDOW_CAPTURE_FILTER_DECISION_SPEC,
    };

#[derive(Debug, Clone, Copy)]
pub struct MacWindowFilterEvaluated {
    pub facts: MacWindowCaptureFilterFacts,
    pub display_isolation_eligible: bool,
}

fn chip_classify_mac_window_filter(
    _cold: &MacWindowFilterColdPolicy,
    facts: MacWindowCaptureFilterFacts,
) -> Result<MacWindowFilterEvaluated, String> {
    let display_isolation_eligible = facts.window_on_screen
        && facts.display_available
        && facts.window_within_display
        && facts.display_awake;
    Ok(MacWindowFilterEvaluated {
        facts,
        display_isolation_eligible,
    })
}

fn chip_decide_mac_window_filter(
    cold: &MacWindowFilterColdPolicy,
    evaluated: MacWindowFilterEvaluated,
) -> Result<MacWindowCaptureFilterMode, String> {
    table_engine::decide(
        cold.rules,
        table_engine::Mode::Ordered,
        |row| (row.when)(&evaluated.facts),
        |row| Ok(row.op),
    )
    .map(|plan| plan[0])
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub mac_window_filter_chips,
    CompositeChip<
    MacWindowFilterColdPolicy,
    MacWindowCaptureFilterFacts,
    MacWindowCaptureFilterMode,
>,
    pre {
const { assert!(std::mem::size_of::<MacWindowCaptureFilterFacts>() <= 128); }
    const { assert!(std::mem::size_of::<MacWindowFilterEvaluated>() <= 128); }
    const { assert!(std::mem::size_of::<MacWindowCaptureFilterMode>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.mac.window_filter",
        "mac_window_filter_facts",
        "mac_window_filter_mode",
        [
            Chip::new(
                "classify_mac_window_filter",
                "mac_window_filter_facts",
                "mac_window_filter_evaluated",
                Effect::Pure,
                chip_classify_mac_window_filter,
            ),
            Chip::new(
                "decide_mac_window_filter",
                "mac_window_filter_evaluated",
                "mac_window_filter_mode",
                Effect::Pure,
                chip_decide_mac_window_filter,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 4: Atlas bandwidth ROI  (classify pressure -> decide ROI)
// =============================================================================================

// Only an exclusive subscriber can decide which region may lose detail.
// @table:decisions object=AtlasBudget module=zterm-capture-vt
pub const ATLAS_ROI_RULES: &[(bool, bool, bool)] = &[
    (false, false, false),
    (false, true, false),
    (true, false, false),
    (true, true, true),
];

#[derive(Debug, Clone, Copy)]
pub struct AtlasBudgetColdPolicy {
    pub rules: &'static [(bool, bool, bool)],
    pub low_bps_threshold: u32,
    pub low_fps_threshold: u32,
    pub ratio_num: u64,
    pub ratio_den: u64,
}

pub const DEFAULT_ATLAS_BUDGET_COLD_POLICY: AtlasBudgetColdPolicy = AtlasBudgetColdPolicy {
    rules: ATLAS_ROI_RULES,
    low_bps_threshold: 5_000_000,
    low_fps_threshold: 24,
    ratio_num: 4,
    ratio_den: 3,
};

#[derive(Debug, Clone, Copy)]
pub struct AtlasBudgetHotInput {
    pub window: u32,
    pub exclusive: bool,
    pub effective_bps: u32,
    pub ceiling_bps: u32,
    pub fps: u32,
    pub path_constrained: bool,
    pub force_roi_secondary_fps: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct AtlasBudgetFacts {
    pub window: u32,
    pub exclusive: bool,
    pub constrained: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtlasBudgetDecision {
    pub window: u32,
    pub roi_enabled: bool,
}

fn chip_classify_atlas_pressure(
    cold: &AtlasBudgetColdPolicy,
    hot: AtlasBudgetHotInput,
) -> Result<AtlasBudgetFacts, String> {
    let rate_constrained = (hot.effective_bps < cold.low_bps_threshold
        && hot.fps <= cold.low_fps_threshold)
        || u64::from(hot.effective_bps) * cold.ratio_num
            <= u64::from(hot.ceiling_bps) * cold.ratio_den;
    Ok(AtlasBudgetFacts {
        window: hot.window,
        exclusive: hot.exclusive,
        constrained: rate_constrained || hot.path_constrained || hot.force_roi_secondary_fps,
    })
}

fn chip_decide_atlas_roi(
    cold: &AtlasBudgetColdPolicy,
    facts: AtlasBudgetFacts,
) -> Result<AtlasBudgetDecision, String> {
    let row = table_engine::find_rule(cold.rules, |r| (r.0, r.1) == (facts.exclusive, facts.constrained))
        .map_err(str::to_string)?
        .ok_or_else(|| "ATLAS_BUDGET_RULE_MISSING".to_string())?;
    Ok(AtlasBudgetDecision {
        window: facts.window,
        roi_enabled: row.2,
    })
}

zterm_chips_typed!(
    pub atlas_budget_roi_chips,
    CompositeChip<
    AtlasBudgetColdPolicy,
    AtlasBudgetHotInput,
    AtlasBudgetDecision,
>,
    pre {
const { assert!(std::mem::size_of::<AtlasBudgetHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<AtlasBudgetFacts>() <= 128); }
    const { assert!(std::mem::size_of::<AtlasBudgetDecision>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.atlas.budget_roi",
        "atlas_budget_input",
        "atlas_budget_decision",
        [
            Chip::new(
                "classify_atlas_pressure",
                "atlas_budget_input",
                "atlas_budget_facts",
                Effect::Pure,
                chip_classify_atlas_pressure,
            ),
            Chip::new(
                "decide_atlas_roi",
                "atlas_budget_facts",
                "atlas_budget_decision",
                Effect::Pure,
                chip_decide_atlas_roi,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 5: Atlas per-tile quality  (classify focus -> decide fps/divisor)
// =============================================================================================

// Weak path, focused member -> [capture FPS ceiling, preview divisor].
// Secondary small preview panes stay smooth on LAN (15 fps full-res) and lightweight on WAN (2 fps, 2x downscale)
// while the focused primary pane always runs at full FPS and full resolution (ROI).
pub type AtlasQualityRule = (bool, bool, [u32; 2]);
// @table:decisions object=AtlasQuality module=zterm-capture-vt
pub const ATLAS_QUALITY_RULES: &[AtlasQualityRule] = &[
    (false, false, [15, 1]),
    (false, true, [u32::MAX, 1]),
    (true, false, [2, 1]),
    (true, true, [u32::MAX, 1]),
];

#[derive(Debug, Clone, Copy)]
pub struct AtlasQualityColdPolicy {
    pub rules: &'static [AtlasQualityRule],
}

pub const DEFAULT_ATLAS_QUALITY_COLD_POLICY: AtlasQualityColdPolicy = AtlasQualityColdPolicy {
    rules: ATLAS_QUALITY_RULES,
};

#[derive(Debug, Clone, Copy)]
pub struct AtlasQualityHotInput {
    pub tile_window_id: u32,
    pub focus_window_id: u32,
    pub weak_network: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct AtlasQualityFacts {
    pub weak_network: bool,
    pub is_focused: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AtlasQualityPlan {
    pub fps_ceiling: u32,
    pub preview_divisor: u32,
}

fn chip_classify_atlas_tile_focus(
    _cold: &AtlasQualityColdPolicy,
    hot: AtlasQualityHotInput,
) -> Result<AtlasQualityFacts, String> {
    Ok(AtlasQualityFacts {
        weak_network: hot.weak_network,
        is_focused: hot.tile_window_id == hot.focus_window_id,
    })
}

fn chip_decide_atlas_tile_quality(
    cold: &AtlasQualityColdPolicy,
    facts: AtlasQualityFacts,
) -> Result<AtlasQualityPlan, String> {
    let row = table_engine::find_rule(cold.rules, |row| {
        (row.0, row.1) == (facts.weak_network, facts.is_focused)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "atlas_quality_missing".to_string())?;
    Ok(AtlasQualityPlan {
        fps_ceiling: row.2[0],
        preview_divisor: row.2[1],
    })
}

zterm_chips_typed!(
    pub atlas_quality_chips,
    CompositeChip<
    AtlasQualityColdPolicy,
    AtlasQualityHotInput,
    AtlasQualityPlan,
>,
    pre {
const { assert!(std::mem::size_of::<AtlasQualityHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<AtlasQualityFacts>() <= 128); }
    const { assert!(std::mem::size_of::<AtlasQualityPlan>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.atlas.tile_quality",
        "atlas_tile_request",
        "atlas_tile_quality",
        [
            Chip::new(
                "classify_atlas_tile_focus",
                "atlas_tile_request",
                "atlas_tile_facts",
                Effect::Pure,
                chip_classify_atlas_tile_focus,
            ),
            Chip::new(
                "decide_atlas_tile_quality",
                "atlas_tile_facts",
                "atlas_tile_quality",
                Effect::Pure,
                chip_decide_atlas_tile_quality,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 6: Linux ffmpeg ABR respawn  (classify delta -> decide respawn)
// =============================================================================================

// (cooldown_ready, significant_fps_delta, significant_bitrate_delta) -> respawn ffmpeg
// @table:decisions object=HardwareEncoder module=linux_capture_plan
pub const LINUX_FFMPEG_ABR_RESPAWN_RULES: &[(bool, Option<bool>, Option<bool>, bool)] = &[
    (false, None, None, false),
    (true, Some(true), None, true),
    (true, Some(false), Some(true), true),
    (true, Some(false), Some(false), false),
];

#[derive(Debug, Clone, Copy)]
pub struct LinuxAbrRespawnColdPolicy {
    pub rules: &'static [(bool, Option<bool>, Option<bool>, bool)],
    pub cooldown_ms: u128,
    pub min_fps_delta: u32,
    pub min_bitrate_delta_pct: u32,
}

pub const DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY: LinuxAbrRespawnColdPolicy =
    LinuxAbrRespawnColdPolicy {
        rules: LINUX_FFMPEG_ABR_RESPAWN_RULES,
        cooldown_ms: 15_000,
        min_fps_delta: 5,
        min_bitrate_delta_pct: 45,
    };

#[derive(Debug, Clone, Copy)]
pub struct LinuxAbrRespawnHotInput {
    pub cur_bps: u32,
    pub next_bps: u32,
    pub cur_fps: u32,
    pub next_fps: u32,
    pub elapsed_ms: u128,
}

#[derive(Debug, Clone, Copy)]
pub struct LinuxAbrRespawnFacts {
    pub cooldown_ready: bool,
    pub significant_fps_delta: bool,
    pub significant_bitrate_delta: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxAbrRespawnDecision {
    pub should_respawn: bool,
}

fn chip_classify_linux_abr_delta(
    cold: &LinuxAbrRespawnColdPolicy,
    hot: LinuxAbrRespawnHotInput,
) -> Result<LinuxAbrRespawnFacts, String> {
    let cooldown_ready = hot.elapsed_ms >= cold.cooldown_ms;
    let significant_fps_delta = hot.next_fps.abs_diff(hot.cur_fps) >= cold.min_fps_delta;
    let significant_bitrate_delta = hot.cur_bps > 0
        && u64::from(hot.next_bps.abs_diff(hot.cur_bps)) * 100
            >= u64::from(hot.cur_bps) * u64::from(cold.min_bitrate_delta_pct);
    Ok(LinuxAbrRespawnFacts {
        cooldown_ready,
        significant_fps_delta,
        significant_bitrate_delta,
    })
}

fn chip_decide_linux_abr_respawn(
    cold: &LinuxAbrRespawnColdPolicy,
    facts: LinuxAbrRespawnFacts,
) -> Result<LinuxAbrRespawnDecision, String> {
    let should_respawn = table_engine::find_rule(cold.rules, |row| {
        row.0 == facts.cooldown_ready
            && row.1.is_none_or(|v| v == facts.significant_fps_delta)
            && row.2.is_none_or(|v| v == facts.significant_bitrate_delta)
    })
    .map_err(str::to_string)?
    .map(|row| row.3)
    .unwrap_or(false);
    Ok(LinuxAbrRespawnDecision { should_respawn })
}

zterm_chips_typed!(
    pub linux_abr_respawn_chips,
    CompositeChip<
    LinuxAbrRespawnColdPolicy,
    LinuxAbrRespawnHotInput,
    LinuxAbrRespawnDecision,
>,
    pre {
const { assert!(std::mem::size_of::<LinuxAbrRespawnHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<LinuxAbrRespawnFacts>() <= 128); }
    const { assert!(std::mem::size_of::<LinuxAbrRespawnDecision>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.linux.abr_respawn",
        "linux_abr_input",
        "linux_abr_decision",
        [
            Chip::new(
                "classify_linux_abr_delta",
                "linux_abr_input",
                "linux_abr_facts",
                Effect::Pure,
                chip_classify_linux_abr_delta,
            ),
            Chip::new(
                "decide_linux_abr_respawn",
                "linux_abr_facts",
                "linux_abr_decision",
                Effect::Pure,
                chip_decide_linux_abr_respawn,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 7: Linux X11 encoder parameter plan  (clamp -> derive flags/gop/bufsize)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct LinuxEncoderPlanColdPolicy {
    pub min_fps: u32,
    pub max_fps: u32,
    pub min_kbps: u32,
    pub max_kbps: u32,
    pub min_keyframe_sec: u32,
    pub max_keyframe_sec: u32,
    pub min_gop: u32,
    pub buf_divisor: u32,
    pub min_buf_kbps: u32,
}

pub const DEFAULT_LINUX_ENCODER_PLAN_COLD_POLICY: LinuxEncoderPlanColdPolicy =
    LinuxEncoderPlanColdPolicy {
        min_fps: 5,
        max_fps: 60,
        min_kbps: 400,
        max_kbps: 20_000,
        min_keyframe_sec: 1,
        max_keyframe_sec: 2,
        min_gop: 30,
        buf_divisor: 6,
        min_buf_kbps: 120,
    };

#[derive(Debug, Clone, Copy)]
pub struct LinuxEncoderPlanHotInput {
    pub cap_w: u32,
    pub cap_h: u32,
    pub final_w: u32,
    pub final_h: u32,
    pub fps: u32,
    pub bitrate_bps: u32,
    pub keyframe_interval_sec: u32,
    pub shows_cursor: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct LinuxEncoderClampedParams {
    pub fps: u32,
    pub kbps: u32,
    pub keyframe_sec: u32,
    pub needs_scale: bool,
    pub shows_cursor: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxEncoderPlanDecision {
    pub fps: u32,
    pub gop: u32,
    pub kbps: u32,
    pub buf_kbps: u32,
    pub needs_scale: bool,
    pub draw_mouse: bool,
}

fn chip_clamp_linux_encoder_params(
    cold: &LinuxEncoderPlanColdPolicy,
    hot: LinuxEncoderPlanHotInput,
) -> Result<LinuxEncoderClampedParams, String> {
    [Ok(()), Err("LINUX_ENCODER_BUF_DIVISOR_ZERO".to_string())][(cold.buf_divisor == 0) as usize].as_ref().map_err(Clone::clone)?;
    Ok(LinuxEncoderClampedParams {
        fps: hot.fps.clamp(cold.min_fps, cold.max_fps),
        kbps: (hot.bitrate_bps / 1000).clamp(cold.min_kbps, cold.max_kbps),
        keyframe_sec: hot
            .keyframe_interval_sec
            .clamp(cold.min_keyframe_sec, cold.max_keyframe_sec),
        needs_scale: (hot.final_w, hot.final_h) != (hot.cap_w, hot.cap_h),
        shows_cursor: hot.shows_cursor,
    })
}

fn chip_derive_linux_encoder_flags(
    cold: &LinuxEncoderPlanColdPolicy,
    clamped: LinuxEncoderClampedParams,
) -> Result<LinuxEncoderPlanDecision, String> {
    let gop = (clamped.fps * clamped.keyframe_sec).max(cold.min_gop);
    let buf_kbps = (clamped.kbps / cold.buf_divisor).max(cold.min_buf_kbps);
    Ok(LinuxEncoderPlanDecision {
        fps: clamped.fps,
        gop,
        kbps: clamped.kbps,
        buf_kbps,
        needs_scale: clamped.needs_scale,
        draw_mouse: clamped.shows_cursor,
    })
}

zterm_chips_typed!(
    pub linux_encoder_plan_chips,
    CompositeChip<
    LinuxEncoderPlanColdPolicy,
    LinuxEncoderPlanHotInput,
    LinuxEncoderPlanDecision,
>,
    pre {
const { assert!(std::mem::size_of::<LinuxEncoderPlanHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<LinuxEncoderClampedParams>() <= 128); }
    const { assert!(std::mem::size_of::<LinuxEncoderPlanDecision>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.linux.x11_encoder_plan",
        "linux_encoder_input",
        "linux_encoder_plan",
        [
            Chip::new(
                "clamp_linux_encoder_params",
                "linux_encoder_input",
                "linux_encoder_clamped",
                Effect::Pure,
                chip_clamp_linux_encoder_params,
            ),
            Chip::new(
                "derive_linux_encoder_flags",
                "linux_encoder_clamped",
                "linux_encoder_plan",
                Effect::Pure,
                chip_derive_linux_encoder_flags,
            ),
        ],
    )
);

// =============================================================================================
// Circuit 8: Virtual display topology  (classify -> decide action)
// =============================================================================================

#[derive(Debug, Clone, Copy)]
pub struct VirtualDisplayTopologyColdPolicy {
    pub rules: &'static [WindowsDisplayTopologyRule],
}

pub const DEFAULT_VIRTUAL_DISPLAY_TOPOLOGY_COLD_POLICY: VirtualDisplayTopologyColdPolicy =
    VirtualDisplayTopologyColdPolicy {
        rules: WINDOWS_DISPLAY_TOPOLOGY_RULES,
    };

#[derive(Debug, Clone, Copy)]
pub struct VirtualDisplayTopologyHotInput {
    pub primary_is_4k: bool,
    pub primary_is_vdd: bool,
    pub primary_supports_4k: bool,
    pub vdd_available: bool,
}

fn chip_classify_vdd_topology(
    _cold: &VirtualDisplayTopologyColdPolicy,
    hot: VirtualDisplayTopologyHotInput,
) -> Result<VirtualDisplayTopologyHotInput, String> {
    Ok(hot)
}

fn chip_decide_vdd_topology(
    cold: &VirtualDisplayTopologyColdPolicy,
    facts: VirtualDisplayTopologyHotInput,
) -> Result<WindowsDisplayTopologyAction, String> {
    table_engine::decide(
        cold.rules,
        table_engine::Mode::Unique,
        |row| {
            row.primary_is_4k == facts.primary_is_4k
                && row.primary_is_vdd.is_none_or(|v| v == facts.primary_is_vdd)
                && row
                    .primary_supports_4k
                    .is_none_or(|v| v == facts.primary_supports_4k)
                && row.vdd_available.is_none_or(|v| v == facts.vdd_available)
        },
        |row| Ok(row.action),
    )
    .map(|plan| plan[0])
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub virtual_display_topology_chips,
    CompositeChip<
    VirtualDisplayTopologyColdPolicy,
    VirtualDisplayTopologyHotInput,
    WindowsDisplayTopologyAction,
>,
    pre {
const { assert!(std::mem::size_of::<VirtualDisplayTopologyHotInput>() <= 128); }
    const { assert!(std::mem::size_of::<WindowsDisplayTopologyAction>() <= 128); }
    },
    StaticChain::bind_chips(
        "capture.virtual_display.topology",
        "vdd_topology_input",
        "vdd_topology_action",
        [
            Chip::new(
                "classify_vdd_topology",
                "vdd_topology_input",
                "vdd_topology_facts",
                Effect::Pure,
                chip_classify_vdd_topology,
            ),
            Chip::new(
                "decide_vdd_topology",
                "vdd_topology_facts",
                "vdd_topology_action",
                Effect::Pure,
                chip_decide_vdd_topology,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vt_rate_control_circuit_respects_tiers_atlas_and_cold_overrides() {
        let lan_mid = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 10_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: true,
                },
            )
            .unwrap();
        assert_eq!(lan_mid.max_qp, 34);
        assert_eq!(lan_mid.burst_bytes, 437_500);

        let wan_mid = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 10_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_mid.max_qp, 51);
        assert!(wan_mid.burst_bytes < lan_mid.burst_bytes);

        let atlas_game = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 40_000_000,
                    is_atlas: true,
                    game_mode: true,
                    is_lan_direct: true,
                },
            )
            .unwrap();
        assert_eq!(atlas_game.max_qp, 28);
        assert_eq!(atlas_game.burst_bytes, 1_200_000);

        let wan_4m = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 4_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_4m.max_qp, 51);
        assert!(wan_4m.burst_bytes <= 140_000);

        let wan_1200k = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 1_200_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_1200k.max_qp, 51);
        assert!(wan_1200k.burst_bytes <= 45_000);

        let relay_atlas_500k = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 500_000,
                    is_atlas: true,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(relay_atlas_500k.max_qp, 51);
        assert!(relay_atlas_500k.burst_bytes <= 48_000);

        let wan_floor = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 200_000,
                    is_atlas: true,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_floor.max_qp, 51);
        assert_eq!(wan_floor.burst_bytes, 44_000);

        // Cold override: tighten atlas floor and cap
        let custom = VtRateControlColdPolicy {
            min_floor_wan_atlas: 52_000,
            atlas_cap_bytes: 400_000,
            ..DEFAULT_VT_RATE_CONTROL_COLD_POLICY
        };
        assert_eq!(
            vt_rate_control_chips()
                .run(
                    &custom,
                    VtRateControlHotInput {
                        bitrate_bps: 200_000,
                        is_atlas: true,
                        game_mode: false,
                        is_lan_direct: false,
                    },
                )
                .unwrap()
                .burst_bytes,
            52_000
        );
        assert_eq!(
            vt_rate_control_chips()
                .run(
                    &custom,
                    VtRateControlHotInput {
                        bitrate_bps: 40_000_000,
                        is_atlas: true,
                        game_mode: true,
                        is_lan_direct: true,
                    },
                )
                .unwrap()
                .burst_bytes,
            400_000
        );
        // Empty rules fail closed
        let empty = VtRateControlColdPolicy {
            rules: &[],
            ..DEFAULT_VT_RATE_CONTROL_COLD_POLICY
        };
        assert!(vt_rate_control_chips()
            .run(
                &empty,
                VtRateControlHotInput {
                    bitrate_bps: 10_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: true,
                },
            )
            .is_err());
    }

    #[test]
    fn mac_display_wake_circuit_covers_priority_and_cold_default() {
        let base = MacDisplayWakeDecisionFacts {
            needs_explicit_display: false,
            has_crop_stage: false,
            needs_window_only: false,
            display_present_and_awake: false,
            window_present: true,
            host_display_awake: false,
            attempt: 2,
            max_wake_attempts: 0, // filled from cold default
        };
        assert_eq!(
            mac_display_wake_chips()
                .run(&DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY, base)
                .unwrap(),
            MacDisplayWakeApprovedAction::WakeAndRetryShareableContent
        );
        let exhausted = MacDisplayWakeColdPolicy {
            default_max_wake_attempts: 2,
            ..DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY
        };
        assert_eq!(
            mac_display_wake_chips().run(&exhausted, base).unwrap(),
            MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter
        );
        let empty = MacDisplayWakeColdPolicy {
            rules: &[],
            default_max_wake_attempts: 12,
        };
        assert_eq!(
            mac_display_wake_chips().run(&empty, base).unwrap_err(),
            "TABLE_NO_MATCH"
        );
    }

    #[test]
    fn mac_window_filter_circuit_evaluates_all_guards() {
        let ok_facts = MacWindowCaptureFilterFacts {
            window_on_screen: true,
            display_available: true,
            window_within_display: true,
            display_awake: true,
        };
        assert_eq!(
            mac_window_filter_chips()
                .run(&DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY, ok_facts)
                .unwrap(),
            MacWindowCaptureFilterMode::DisplayIncludingWindow
        );
        let asleep = MacWindowCaptureFilterFacts {
            display_awake: false,
            ..ok_facts
        };
        assert_eq!(
            mac_window_filter_chips()
                .run(&DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY, asleep)
                .unwrap(),
            MacWindowCaptureFilterMode::DesktopIndependentWindow
        );
    }

    #[test]
    fn atlas_budget_roi_circuit_enforces_exclusivity_and_thresholds() {
        assert_eq!(
            atlas_budget_roi_chips()
                .run(
                    &DEFAULT_ATLAS_BUDGET_COLD_POLICY,
                    AtlasBudgetHotInput {
                        window: 21,
                        exclusive: true,
                        effective_bps: 3_000_000,
                        ceiling_bps: 3_000_000,
                        fps: 24,
                        path_constrained: false,
                        force_roi_secondary_fps: false,
                    },
                )
                .unwrap(),
            AtlasBudgetDecision {
                window: 21,
                roi_enabled: true,
            }
        );
        assert_eq!(
            atlas_budget_roi_chips()
                .run(
                    &DEFAULT_ATLAS_BUDGET_COLD_POLICY,
                    AtlasBudgetHotInput {
                        window: 21,
                        exclusive: false,
                        effective_bps: 3_000_000,
                        ceiling_bps: 3_000_000,
                        fps: 24,
                        path_constrained: true,
                        force_roi_secondary_fps: false,
                    },
                )
                .unwrap(),
            AtlasBudgetDecision {
                window: 21,
                roi_enabled: false,
            }
        );
        // Custom cold threshold override
        let relaxed = AtlasBudgetColdPolicy {
            low_bps_threshold: 1_000_000,
            ..DEFAULT_ATLAS_BUDGET_COLD_POLICY
        };
        assert!(!atlas_budget_roi_chips()
            .run(
                &relaxed,
                AtlasBudgetHotInput {
                    window: 21,
                    exclusive: true,
                    effective_bps: 3_000_000,
                    ceiling_bps: 3_000_000,
                    fps: 24,
                    path_constrained: false,
                    force_roi_secondary_fps: false,
                },
            )
            .unwrap()
            .roi_enabled);
    }

    #[test]
    fn atlas_quality_circuit_throttles_only_unfocused_tiles_on_weak_path() {
        let focused = atlas_quality_chips()
            .run(
                &DEFAULT_ATLAS_QUALITY_COLD_POLICY,
                AtlasQualityHotInput {
                    tile_window_id: 11,
                    focus_window_id: 11,
                    weak_network: true,
                },
            )
            .unwrap();
        assert_eq!(focused, AtlasQualityPlan { fps_ceiling: u32::MAX, preview_divisor: 1 });

        let background = atlas_quality_chips()
            .run(
                &DEFAULT_ATLAS_QUALITY_COLD_POLICY,
                AtlasQualityHotInput {
                    tile_window_id: 12,
                    focus_window_id: 11,
                    weak_network: true,
                },
            )
            .unwrap();
        assert_eq!(background, AtlasQualityPlan { fps_ceiling: 2, preview_divisor: 1 });

        let lan_bg = atlas_quality_chips()
            .run(
                &DEFAULT_ATLAS_QUALITY_COLD_POLICY,
                AtlasQualityHotInput {
                    tile_window_id: 12,
                    focus_window_id: 11,
                    weak_network: false,
                },
            )
            .unwrap();
        assert_eq!(lan_bg, AtlasQualityPlan { fps_ceiling: 15, preview_divisor: 1 });

        const DUP: &[AtlasQualityRule] = &[(false, false, [u32::MAX, 1]), (false, false, [3, 1])];
        let dup_cold = AtlasQualityColdPolicy { rules: DUP };
        assert_eq!(
            atlas_quality_chips()
                .run(
                    &dup_cold,
                    AtlasQualityHotInput {
                        tile_window_id: 12,
                        focus_window_id: 11,
                        weak_network: false,
                    },
                )
                .unwrap_err(),
            "TABLE_RULE_AMBIGUOUS"
        );
    }

    #[test]
    fn linux_abr_respawn_and_encoder_plan_circuits_work() {
        assert!(!linux_abr_respawn_chips()
            .run(
                &DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY,
                LinuxAbrRespawnHotInput {
                    cur_bps: 8_000_000,
                    next_bps: 4_000_000,
                    cur_fps: 30,
                    next_fps: 30,
                    elapsed_ms: 10_000,
                },
            )
            .unwrap()
            .should_respawn);
        assert!(linux_abr_respawn_chips()
            .run(
                &DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY,
                LinuxAbrRespawnHotInput {
                    cur_bps: 8_000_000,
                    next_bps: 4_000_000,
                    cur_fps: 30,
                    next_fps: 30,
                    elapsed_ms: 16_000,
                },
            )
            .unwrap()
            .should_respawn);
        assert!(linux_abr_respawn_chips()
            .run(
                &DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY,
                LinuxAbrRespawnHotInput {
                    cur_bps: 8_000_000,
                    next_bps: 8_000_000,
                    cur_fps: 30,
                    next_fps: 24,
                    elapsed_ms: 16_000,
                },
            )
            .unwrap()
            .should_respawn);

        let plan = linux_encoder_plan_chips()
            .run(
                &DEFAULT_LINUX_ENCODER_PLAN_COLD_POLICY,
                LinuxEncoderPlanHotInput {
                    cap_w: 1920,
                    cap_h: 1080,
                    final_w: 1280,
                    final_h: 720,
                    fps: 120,
                    bitrate_bps: 50_000_000,
                    keyframe_interval_sec: 5,
                    shows_cursor: true,
                },
            )
            .unwrap();
        assert_eq!(
            plan,
            LinuxEncoderPlanDecision {
                fps: 60,
                gop: 120,
                kbps: 20_000,
                buf_kbps: 3_333,
                needs_scale: true,
                draw_mouse: true,
            }
        );

        let zero_div = LinuxEncoderPlanColdPolicy {
            buf_divisor: 0,
            ..DEFAULT_LINUX_ENCODER_PLAN_COLD_POLICY
        };
        assert_eq!(
            linux_encoder_plan_chips()
                .run(
                    &zero_div,
                    LinuxEncoderPlanHotInput {
                        cap_w: 1280,
                        cap_h: 720,
                        final_w: 1280,
                        final_h: 720,
                        fps: 30,
                        bitrate_bps: 4_000_000,
                        keyframe_interval_sec: 1,
                        shows_cursor: false,
                    },
                )
                .unwrap_err(),
            "LINUX_ENCODER_BUF_DIVISOR_ZERO"
        );
    }

    #[test]
    fn virtual_display_topology_circuit_covers_all_6_rows() {
        let cases = [
            ((true, false, true, true), WindowsDisplayTopologyAction::KeepCurrentPrimary4k),
            ((false, false, true, true), WindowsDisplayTopologyAction::SwitchPhysicalTo4k),
            ((false, false, false, true), WindowsDisplayTopologyAction::PromoteVddPrimary4k),
            ((false, true, false, true), WindowsDisplayTopologyAction::PromoteVddPrimary4k),
            ((false, false, false, false), WindowsDisplayTopologyAction::KeepAsIs),
            ((false, true, false, false), WindowsDisplayTopologyAction::KeepAsIs),
        ];
        for ((p4k, pvdd, psup, vdd), expected) in cases {
            assert_eq!(
                virtual_display_topology_chips()
                    .run(
                        &DEFAULT_VIRTUAL_DISPLAY_TOPOLOGY_COLD_POLICY,
                        VirtualDisplayTopologyHotInput {
                            primary_is_4k: p4k,
                            primary_is_vdd: pvdd,
                            primary_supports_4k: psup,
                            vdd_available: vdd,
                        },
                    )
                    .unwrap(),
                expected
            );
        }
    }
}
