//! Pure Workspace Atlas grid, packing mode, and bandwidth strategy policy tables.

use appsdk_table_engine::find_rule;
use pipeline_runtime::operators::lut;

// @table:decisions id=workspace_atlas.atlas_grid_rules object=DesktopStage module=workspace_atlas
const ATLAS_GRID_RULES: &[(u8, u8, u32, u32)] = &[
    (1, 4, 2, 2),
    (5, 6, 3, 2),
    (7, 8, 4, 2),
    (9, 9, 3, 3),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AtlasPackingMode {
    UniformNative,
    PrimaryPlusQuarter,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
#[repr(u8)]
pub(crate) enum AtlasBandwidthStrategy {
    #[serde(alias = "uniform_native", alias = "uniform")]
    UniformNative = 0,
    #[serde(alias = "primary_quarter", alias = "primary-plus-quarter", alias = "primary_plus_quarter")]
    PrimaryQuarter = 1,
    #[serde(alias = "primary_high_fps", alias = "high-primary-fps")]
    PrimaryHighFps = 2,
    #[serde(alias = "extreme_dynamic_scale", alias = "dynamic-scale")]
    ExtremeDynamicScale = 3,
    #[serde(alias = "primary_quarter_low_fps", alias = "quarter-low-fps")]
    PrimaryQuarterLowFps = 4,
}

impl Default for AtlasBandwidthStrategy {
    fn default() -> Self {
        Self::PrimaryHighFps
    }
}

const ATLAS_BANDWIDTH_STRATEGY_NAMES: &[&str] = &[
    "uniform-native",
    "primary-quarter",
    "primary-high-fps",
    "extreme-dynamic-scale",
    "primary-quarter-low-fps",
];

// @table:decisions id=workspace_atlas.atlas_bandwidth_strategy_aliases object=AtlasBandwidthStrategyPolicy module=workspace_atlas
const ATLAS_BANDWIDTH_STRATEGY_ALIASES: &[(&str, AtlasBandwidthStrategy)] = &[
    ("uniform-native", AtlasBandwidthStrategy::UniformNative),
    ("uniform_native", AtlasBandwidthStrategy::UniformNative),
    ("uniform", AtlasBandwidthStrategy::UniformNative),
    ("primary-quarter", AtlasBandwidthStrategy::PrimaryQuarter),
    ("primary_quarter", AtlasBandwidthStrategy::PrimaryQuarter),
    ("primary-plus-quarter", AtlasBandwidthStrategy::PrimaryQuarter),
    ("primary_plus_quarter", AtlasBandwidthStrategy::PrimaryQuarter),
    ("primary-high-fps", AtlasBandwidthStrategy::PrimaryHighFps),
    ("primary_high_fps", AtlasBandwidthStrategy::PrimaryHighFps),
    ("high-primary-fps", AtlasBandwidthStrategy::PrimaryHighFps),
    ("primary-quarter-low-fps", AtlasBandwidthStrategy::PrimaryQuarterLowFps),
    ("primary_quarter_low_fps", AtlasBandwidthStrategy::PrimaryQuarterLowFps),
    ("quarter-low-fps", AtlasBandwidthStrategy::PrimaryQuarterLowFps),
    ("extreme-dynamic-scale", AtlasBandwidthStrategy::ExtremeDynamicScale),
    ("extreme_dynamic_scale", AtlasBandwidthStrategy::ExtremeDynamicScale),
    ("dynamic-scale", AtlasBandwidthStrategy::ExtremeDynamicScale),
];

impl AtlasBandwidthStrategy {
    pub(crate) fn from_wire(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        let normalized_key = normalized.as_str();
        lut::lookup_value(ATLAS_BANDWIDTH_STRATEGY_ALIASES, &normalized_key)
            .ok()
            .flatten()
    }

    pub(crate) fn as_str(self) -> &'static str {
        ATLAS_BANDWIDTH_STRATEGY_NAMES[self as usize]
    }

    pub(crate) fn code(self) -> u8 {
        self as u8
    }
}

pub(crate) fn resolve_atlas_grid(max_slot: u8) -> Option<(u32, u32)> {
    find_rule(ATLAS_GRID_RULES, |r| max_slot >= r.0 && max_slot <= r.1)
        .ok()
        .flatten()
        .map(|r| (r.2, r.3))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AtlasBandwidthStrategySpec {
    pub strategy: AtlasBandwidthStrategy,
    pub packing_mode: AtlasPackingMode,
    pub secondary_fps_throttle: bool,
    pub secondary_fps_divisor: u32,
    pub allow_dynamic_resolution_scale: bool,
    pub min_dynamic_scale_pct: u32,
}

// @table:decisions id=workspace_atlas.atlas_bandwidth_strategy_rules object=AtlasBandwidthStrategyPolicy module=workspace_atlas
pub(crate) const ATLAS_BANDWIDTH_STRATEGY_RULES: &[AtlasBandwidthStrategySpec] = &[
    AtlasBandwidthStrategySpec {
        strategy: AtlasBandwidthStrategy::UniformNative,
        packing_mode: AtlasPackingMode::UniformNative,
        secondary_fps_throttle: false,
        secondary_fps_divisor: 1,
        allow_dynamic_resolution_scale: false,
        min_dynamic_scale_pct: 100,
    },
    AtlasBandwidthStrategySpec {
        strategy: AtlasBandwidthStrategy::PrimaryQuarter,
        packing_mode: AtlasPackingMode::PrimaryPlusQuarter,
        secondary_fps_throttle: false,
        secondary_fps_divisor: 1,
        allow_dynamic_resolution_scale: false,
        min_dynamic_scale_pct: 100,
    },
    AtlasBandwidthStrategySpec {
        strategy: AtlasBandwidthStrategy::PrimaryHighFps,
        packing_mode: AtlasPackingMode::UniformNative,
        secondary_fps_throttle: true,
        secondary_fps_divisor: 3,
        allow_dynamic_resolution_scale: false,
        min_dynamic_scale_pct: 100,
    },
    AtlasBandwidthStrategySpec {
        strategy: AtlasBandwidthStrategy::PrimaryQuarterLowFps,
        packing_mode: AtlasPackingMode::PrimaryPlusQuarter,
        secondary_fps_throttle: true,
        secondary_fps_divisor: 3,
        allow_dynamic_resolution_scale: false,
        min_dynamic_scale_pct: 100,
    },
    AtlasBandwidthStrategySpec {
        strategy: AtlasBandwidthStrategy::ExtremeDynamicScale,
        packing_mode: AtlasPackingMode::PrimaryPlusQuarter,
        secondary_fps_throttle: true,
        secondary_fps_divisor: 4,
        allow_dynamic_resolution_scale: true,
        min_dynamic_scale_pct: 50,
    },
];

pub(crate) fn resolve_atlas_bandwidth_strategy(
    strategy: AtlasBandwidthStrategy,
) -> AtlasBandwidthStrategySpec {
    appsdk_table_engine::find_rule(ATLAS_BANDWIDTH_STRATEGY_RULES, |r| r.strategy == strategy)
        .ok()
        .flatten()
        .copied()
        .unwrap_or(ATLAS_BANDWIDTH_STRATEGY_RULES[0])
}

pub(crate) fn decide_atlas_packing_mode_for_strategy(
    strategy: AtlasBandwidthStrategy,
    has_divergent_focus: bool,
) -> AtlasPackingMode {
    let spec = resolve_atlas_bandwidth_strategy(strategy);
    decide_atlas_packing_mode(
        spec.packing_mode == AtlasPackingMode::PrimaryPlusQuarter,
        has_divergent_focus,
        false,
        true,
    )
}

// (primary_secondary_scaling_enabled, has_divergent_focus, has_mobile_subscriber, bandwidth_allows_unscaled) -> AtlasPackingMode
// When global primary/secondary scaling is OFF, ALWAYS use UniformNative (all panes full crisp native resolution).
// When active unpaused subscribers focus DIFFERENT windows, never crush one client's
// main window into a 1/4-scale secondary slot; always use UniformNative.
// @table:decisions id=workspace_atlas.atlas_packing_mode_rules object=DesktopStage module=workspace_atlas
const ATLAS_PACKING_MODE_RULES: &[(bool, bool, bool, bool, AtlasPackingMode)] = &[
    // primary_secondary_scaling_enabled = false -> always UniformNative (8 combos)
    (false, false, false, false, AtlasPackingMode::UniformNative),
    (false, false, false, true, AtlasPackingMode::UniformNative),
    (false, false, true, false, AtlasPackingMode::UniformNative),
    (false, false, true, true, AtlasPackingMode::UniformNative),
    (false, true, false, false, AtlasPackingMode::UniformNative),
    (false, true, false, true, AtlasPackingMode::UniformNative),
    (false, true, true, false, AtlasPackingMode::UniformNative),
    (false, true, true, true, AtlasPackingMode::UniformNative),
    // primary_secondary_scaling_enabled = true, has_divergent_focus = true -> always UniformNative (4 combos)
    (true, true, false, false, AtlasPackingMode::UniformNative),
    (true, true, false, true, AtlasPackingMode::UniformNative),
    (true, true, true, false, AtlasPackingMode::UniformNative),
    (true, true, true, true, AtlasPackingMode::UniformNative),
    // primary_secondary_scaling_enabled = true, has_divergent_focus = false -> PrimaryPlusQuarter (4 combos)
    (true, false, false, false, AtlasPackingMode::PrimaryPlusQuarter),
    (true, false, false, true, AtlasPackingMode::PrimaryPlusQuarter),
    (true, false, true, false, AtlasPackingMode::PrimaryPlusQuarter),
    (true, false, true, true, AtlasPackingMode::PrimaryPlusQuarter),
];

pub(crate) fn decide_atlas_packing_mode(
    primary_secondary_scaling_enabled: bool,
    has_divergent_focus: bool,
    has_mobile_subscriber: bool,
    bandwidth_allows_unscaled: bool,
) -> AtlasPackingMode {
    appsdk_table_engine::find_rule(ATLAS_PACKING_MODE_RULES, |r| {
        r.0 == primary_secondary_scaling_enabled
            && r.1 == has_divergent_focus
            && r.2 == has_mobile_subscriber
            && r.3 == bandwidth_allows_unscaled
    })
    .ok()
    .flatten()
    .map(|r| r.4)
    .unwrap_or(AtlasPackingMode::UniformNative)
}
