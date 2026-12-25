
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

