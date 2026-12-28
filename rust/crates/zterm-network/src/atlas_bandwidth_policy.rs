//! Canonical atlas bandwidth strategy policy (`workspace_atlas.*`).
//!
//! Single owner for atlas strategy specs, wire aliases, and axis→strategy
//! resolution. Host media (`zterm-media-rs`) and the shared WASM bridge
//! (`shared_remote_window_chips`) both evaluate these same tables.

include!("generated/atlas_bandwidth_policy_tables.rs");
use appsdk_table_engine::find_rule;
use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

pub const MAX_MULTI_PRIMARY_COUNT: usize = 3;
pub const MAX_ATLAS_GROUP_MEMBERS: usize = 9;
pub const DEFAULT_SECONDARY_FPS_DIVISOR: u32 = 3;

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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
#[repr(u8)]
pub enum AtlasPolicyOverride {
    #[default]
    Auto = 0,
    #[serde(alias = "uniform_native", alias = "uniform")]
    UniformNative = 1,
    #[serde(
        alias = "multi_primary_quarter",
        alias = "primary-quarter",
        alias = "primary_quarter",
        alias = "primary-plus-quarter",
        alias = "primary_plus_quarter"
    )]
    MultiPrimaryQuarter = 2,
}

const ATLAS_POLICY_OVERRIDE_NAMES: &[&str] = &[
    "auto",
    "uniform-native",
    "multi-primary-quarter",
];

impl AtlasPolicyOverride {
    pub fn from_wire(raw: &str) -> Option<Self> {
        let normalized = raw.trim().to_ascii_lowercase();
        let normalized_key = normalized.as_str();
        lut::lookup_value(ATLAS_POLICY_OVERRIDE_ALIASES, &normalized_key)
            .ok()
            .flatten()
    }

    pub fn as_wire(self) -> &'static str {
        ATLAS_POLICY_OVERRIDE_NAMES[self as usize]
    }

    /// Monotonic lattice for merging concurrent subscribers' explicit overrides:
    /// `Auto < MultiPrimaryQuarter < UniformNative` (crispness always wins conflicts).
    pub fn merge_subscriber_override(self, other: Self) -> Self {
        let rank_table = [0u8, 2u8, 1u8];
        let pick_other = rank_table[other as usize] > rank_table[self as usize];
        mux::mux2(pick_other, other, self)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[repr(u8)]
pub enum AtlasRouteClass {
    LanDirect = 0,
    WanRelay = 1,
}

impl AtlasRouteClass {
    pub fn as_wire(self) -> &'static str {
        ["lan-direct", "wan-relay"][self as usize]
    }

    pub fn from_is_lan_direct(is_lan_direct: bool) -> Self {
        mux::mux2(is_lan_direct, Self::LanDirect, Self::WanRelay)
    }
}

/// Single PDP resolution for effective Atlas packing mode from policy override,
/// subscriber route class, and active unpaused primary target union count.
pub fn resolve_atlas_packing_mode_for_policy(
    policy_override: AtlasPolicyOverride,
    route_class: AtlasRouteClass,
    primary_union_count: usize,
) -> AtlasPackingMode {
    let within_limit = primary_union_count <= MAX_MULTI_PRIMARY_COUNT;
    find_rule(ATLAS_EFFECTIVE_MODE_RULES, |r| {
        r.0 == policy_override && r.1 == route_class && r.2 == within_limit
    })
    .ok()
    .flatten()
    .map(|r| r.3)
    .unwrap_or(AtlasPackingMode::UniformNative)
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

    #[test]
    fn policy_override_and_lan_wan_auto_resolution_follow_table() {
        assert_eq!(AtlasPolicyOverride::from_wire("auto"), Some(AtlasPolicyOverride::Auto));
        assert_eq!(AtlasPolicyOverride::from_wire("uniform-native"), Some(AtlasPolicyOverride::UniformNative));
        assert_eq!(AtlasPolicyOverride::from_wire("multi-primary-quarter"), Some(AtlasPolicyOverride::MultiPrimaryQuarter));
        assert_eq!(AtlasPolicyOverride::from_wire("primary-quarter"), Some(AtlasPolicyOverride::MultiPrimaryQuarter));
        assert_eq!(AtlasPolicyOverride::from_wire("bogus"), None);

        // LAN direct under auto stays crisp UniformNative even for 1..=3 or >3 primaries.
        for count in [1usize, 2, 3, 4] {
            assert_eq!(
                resolve_atlas_packing_mode_for_policy(AtlasPolicyOverride::Auto, AtlasRouteClass::LanDirect, count),
                AtlasPackingMode::UniformNative
            );
        }

        // WAN/Relay under auto uses PrimaryPlusQuarter for 1..=3 primaries, falls back to UniformNative at >3.
        for count in [1usize, 2, 3] {
            assert_eq!(
                resolve_atlas_packing_mode_for_policy(AtlasPolicyOverride::Auto, AtlasRouteClass::WanRelay, count),
                AtlasPackingMode::PrimaryPlusQuarter
            );
        }
        assert_eq!(
            resolve_atlas_packing_mode_for_policy(AtlasPolicyOverride::Auto, AtlasRouteClass::WanRelay, 4),
            AtlasPackingMode::UniformNative
        );

        // Explicit uniform-native always forces UniformNative.
        for route in [AtlasRouteClass::LanDirect, AtlasRouteClass::WanRelay] {
            for count in [1usize, 2, 3, 4] {
                assert_eq!(
                    resolve_atlas_packing_mode_for_policy(AtlasPolicyOverride::UniformNative, route, count),
                    AtlasPackingMode::UniformNative
                );
            }
        }

        // Explicit multi-primary-quarter enables PrimaryPlusQuarter on both LAN and WAN when <= 3, else UniformNative.
        for route in [AtlasRouteClass::LanDirect, AtlasRouteClass::WanRelay] {
            for count in [1usize, 2, 3] {
                assert_eq!(
                    resolve_atlas_packing_mode_for_policy(AtlasPolicyOverride::MultiPrimaryQuarter, route, count),
                    AtlasPackingMode::PrimaryPlusQuarter
                );
            }
            assert_eq!(
                resolve_atlas_packing_mode_for_policy(AtlasPolicyOverride::MultiPrimaryQuarter, route, 4),
                AtlasPackingMode::UniformNative
            );
        }

        // Merge lattice preserves crispness: Auto < MultiPrimaryQuarter < UniformNative.
        assert_eq!(
            AtlasPolicyOverride::Auto.merge_subscriber_override(AtlasPolicyOverride::MultiPrimaryQuarter),
            AtlasPolicyOverride::MultiPrimaryQuarter
        );
        assert_eq!(
            AtlasPolicyOverride::MultiPrimaryQuarter.merge_subscriber_override(AtlasPolicyOverride::UniformNative),
            AtlasPolicyOverride::UniformNative
        );
        assert_eq!(
            AtlasPolicyOverride::UniformNative.merge_subscriber_override(AtlasPolicyOverride::MultiPrimaryQuarter),
            AtlasPolicyOverride::UniformNative
        );
    }
}