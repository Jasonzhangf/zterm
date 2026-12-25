//! Canonical atlas bandwidth strategy policy (`workspace_atlas.*`).
//!
//! Single owner for atlas strategy specs, wire aliases, and axis→strategy
//! resolution. Host media (`zterm-media-rs`) and the shared WASM bridge
//! (`shared_remote_window_chips`) both evaluate these same tables.

use appsdk_table_engine::find_rule;
use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtlasPackingMode {
    UniformNative,
    PrimaryPlusQuarter,
}

impl AtlasPackingMode {
    pub fn as_wire(self) -> &'static str {
        ["uniform-native", "primary-quarter"][(self == Self::PrimaryPlusQuarter) as usize]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[repr(u8)]
pub enum AtlasBandwidthStrategy {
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

// @table:decisions id=zterm_network.atlas_bandwidth_strategy_aliases object=AtlasBandwidthStrategyPolicy module=zterm_network
pub const ATLAS_BANDWIDTH_STRATEGY_ALIASES: &[(&str, AtlasBandwidthStrategy)] = &[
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
    pub fn from_wire(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        let normalized_key = normalized.as_str();
        lut::lookup_value(ATLAS_BANDWIDTH_STRATEGY_ALIASES, &normalized_key)
            .ok()
            .flatten()
    }

    pub fn as_str(self) -> &'static str {
        ATLAS_BANDWIDTH_STRATEGY_NAMES[self as usize]
    }

    pub fn code(self) -> u8 {
        self as u8
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AtlasBandwidthStrategySpec {
    pub strategy: AtlasBandwidthStrategy,
    pub packing_mode: AtlasPackingMode,
    pub secondary_fps_throttle: bool,
    pub secondary_fps_divisor: u32,
    pub allow_dynamic_resolution_scale: bool,
    pub min_dynamic_scale_pct: u32,
}

// @table:decisions id=zterm_network.atlas_bandwidth_strategy_rules object=AtlasBandwidthStrategyPolicy module=zterm_network
pub const ATLAS_BANDWIDTH_STRATEGY_RULES: &[AtlasBandwidthStrategySpec] = &[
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

pub fn resolve_atlas_bandwidth_strategy(
    strategy: AtlasBandwidthStrategy,
) -> AtlasBandwidthStrategySpec {
    find_rule(ATLAS_BANDWIDTH_STRATEGY_RULES, |r| r.strategy == strategy)
        .ok()
        .flatten()
        .copied()
        .unwrap_or(ATLAS_BANDWIDTH_STRATEGY_RULES[0])
}

pub fn normalize_atlas_bandwidth_strategy(
    raw: Option<&str>,
    fallback_scaling: Option<bool>,
) -> AtlasBandwidthStrategy {
    let matched = raw.and_then(AtlasBandwidthStrategy::from_wire);
    let fallback = mux::mux_opt_lazy(fallback_scaling, |enabled| {
        mux::mux2_lazy(enabled, (), |_| AtlasBandwidthStrategy::PrimaryQuarter, |_| AtlasBandwidthStrategy::PrimaryHighFps)
    }, || AtlasBandwidthStrategy::PrimaryHighFps);
    mux::mux_opt_lazy(matched, |value| value, || fallback)
}

pub fn atlas_strategy_axes_for(strategy: AtlasBandwidthStrategy) -> [bool; 3] {
    let spec = resolve_atlas_bandwidth_strategy(strategy);
    [
        spec.packing_mode == AtlasPackingMode::PrimaryPlusQuarter,
        spec.secondary_fps_throttle,
        spec.allow_dynamic_resolution_scale,
    ]
}

// Facts order: [secondaryQuarterScale, secondaryLowFps, dynamicWeakNetScale].
// @table:decisions id=zterm_network.atlas_bandwidth_strategy_axes object=AtlasBandwidthStrategyPolicy module=zterm_network hit=unique
pub const ATLAS_BANDWIDTH_STRATEGY_AXES: &[FlagRow<AtlasBandwidthStrategy, 3>] = &[
    FlagRow { when: [ANY, ANY, IS], out: AtlasBandwidthStrategy::ExtremeDynamicScale },
    FlagRow { when: [IS, IS, NOT], out: AtlasBandwidthStrategy::PrimaryQuarterLowFps },
    FlagRow { when: [IS, NOT, NOT], out: AtlasBandwidthStrategy::PrimaryQuarter },
    FlagRow { when: [NOT, IS, NOT], out: AtlasBandwidthStrategy::PrimaryHighFps },
    FlagRow { when: [NOT, NOT, NOT], out: AtlasBandwidthStrategy::UniformNative },
];

pub fn atlas_strategy_from_axes(axes: [bool; 3]) -> AtlasBandwidthStrategy {
    let policy = FlagRowPolicy { rules: ATLAS_BANDWIDTH_STRATEGY_AXES };
    policy
        .decide(axes)
        .unwrap_or(AtlasBandwidthStrategy::UniformNative)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strategy_specs_and_axes_are_total_and_reversible() {
        for strategy in [
            AtlasBandwidthStrategy::UniformNative,
            AtlasBandwidthStrategy::PrimaryQuarter,
            AtlasBandwidthStrategy::PrimaryHighFps,
            AtlasBandwidthStrategy::PrimaryQuarterLowFps,
            AtlasBandwidthStrategy::ExtremeDynamicScale,
        ] {
            assert_eq!(atlas_strategy_from_axes(atlas_strategy_axes_for(strategy)), strategy);
        }
        assert_eq!(normalize_atlas_bandwidth_strategy(None, None), AtlasBandwidthStrategy::PrimaryHighFps);
        assert_eq!(normalize_atlas_bandwidth_strategy(None, Some(true)), AtlasBandwidthStrategy::PrimaryQuarter);
        assert_eq!(normalize_atlas_bandwidth_strategy(Some("primary_plus_quarter"), None), AtlasBandwidthStrategy::PrimaryQuarter);
        assert_eq!(normalize_atlas_bandwidth_strategy(Some("dynamic-scale"), None), AtlasBandwidthStrategy::ExtremeDynamicScale);
    }

    #[test]
    fn packing_mode_wire_names_match_shared_contract() {
        assert_eq!(AtlasPackingMode::UniformNative.as_wire(), "uniform-native");
        assert_eq!(AtlasPackingMode::PrimaryPlusQuarter.as_wire(), "primary-quarter");
    }
}