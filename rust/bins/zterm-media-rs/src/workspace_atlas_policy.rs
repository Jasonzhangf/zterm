//! Pure Workspace Atlas grid, packing mode, and bandwidth strategy policy tables.

include!("generated/workspace_atlas_policy_tables.rs");
use appsdk_table_engine::find_rule;
use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};
pub(crate) use zterm_network::atlas_bandwidth_policy::{
    resolve_atlas_bandwidth_strategy, resolve_atlas_packing_mode_for_policy,
    AtlasBandwidthStrategy, AtlasBandwidthStrategySpec, AtlasPackingMode, AtlasPolicyOverride,
    AtlasRouteClass, ATLAS_BANDWIDTH_STRATEGY_RULES, ATLAS_EFFECTIVE_MODE_RULES,
    DEFAULT_SECONDARY_FPS_DIVISOR, MAX_ATLAS_GROUP_MEMBERS, MAX_MULTI_PRIMARY_COUNT,
};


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

pub(crate) fn decide_atlas_packing_mode(
    primary_secondary_scaling_enabled: bool,
    has_divergent_focus: bool,
    has_mobile_subscriber: bool,
    bandwidth_allows_unscaled: bool,
) -> AtlasPackingMode {
    let key = (
        primary_secondary_scaling_enabled,
        has_divergent_focus,
        has_mobile_subscriber,
        bandwidth_allows_unscaled,
    );
    find_rule(ATLAS_PACKING_MODE_RULES, |r| (r.0, r.1, r.2, r.3) == key)
        .ok()
        .flatten()
        .map_or(AtlasPackingMode::UniformNative, |r| r.4)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AtlasFocusPromotionAction {
    Skip,
    UpdateTilesInPlace,
    RebuildCaptureInReconcile,
}

pub(crate) fn decide_atlas_focus_promotion_action(
    mode_is_primary_quarter: bool,
    primaries_changed: bool,
    canvas_matches_capture: bool,
) -> AtlasFocusPromotionAction {
    ATLAS_FOCUS_PROMOTION_POLICY
        .decide([mode_is_primary_quarter, primaries_changed, canvas_matches_capture])
        .unwrap_or(AtlasFocusPromotionAction::Skip)
}
