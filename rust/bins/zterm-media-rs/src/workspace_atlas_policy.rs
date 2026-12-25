//! Pure Workspace Atlas grid, packing mode, and bandwidth strategy policy tables.

use appsdk_table_engine::find_rule;
pub(crate) use zterm_network::atlas_bandwidth_policy::{
    resolve_atlas_bandwidth_strategy, AtlasBandwidthStrategy, AtlasBandwidthStrategySpec,
    AtlasPackingMode, ATLAS_BANDWIDTH_STRATEGY_RULES,
};

// @table:decisions id=workspace_atlas.atlas_grid_rules object=DesktopStage module=workspace_atlas
const ATLAS_GRID_RULES: &[(u8, u8, u32, u32)] = &[
    (1, 4, 2, 2),
    (5, 6, 3, 2),
    (7, 8, 4, 2),
    (9, 9, 3, 3),
];

pub(crate) fn resolve_atlas_grid(max_slot: u8) -> Option<(u32, u32)> {
    find_rule(ATLAS_GRID_RULES, |r| max_slot >= r.0 && max_slot <= r.1)
        .ok()
        .flatten()
        .map(|r| (r.2, r.3))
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
