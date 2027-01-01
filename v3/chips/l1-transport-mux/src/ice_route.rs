// @chip:circuit-pure
use pipeline_runtime::operators::{lut, lut::RangeBucketRow, mux};
use zterm_v3_l0::{
    extract_endpoint_host, pick_best_candidate, rank_candidate_indices, RouteCandidateIn,
    RoutePickOut, RouteScorePolicyTable, ScopePrefixTable,
};

pub const ICE_ROUTE_CHIP_ID: &str = "l1.transport_mux.ice_route";

/// Canonical ICE multi-path traversal hierarchy:
/// `LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IceTier {
    Lan,
    UdpDirect,
    RtcDirect,
    Tailscale,
    RtcRelay,
}

// @table:protocols id=zterm_v3_l1_transport_mux.ice_tier_order direction=net_route
pub const ICE_TIER_BY_ORDER: &[(u16, IceTier)] = &[
    (1, IceTier::Lan),
    (2, IceTier::UdpDirect),
    (3, IceTier::RtcDirect),
    (4, IceTier::Tailscale),
    (5, IceTier::RtcRelay),
];

// @table:decisions id=zterm_v3_l1_transport_mux.ice_cost_buckets hit=ordered
pub const DEFAULT_ICE_COST_BUCKETS: &[RangeBucketRow<u64, u8>] = &[
    RangeBucketRow { min_incl: None, max_excl: Some(25), out: 1 },
    RangeBucketRow { min_incl: Some(25), max_excl: Some(80), out: 2 },
    RangeBucketRow { min_incl: Some(80), max_excl: Some(200), out: 3 },
    RangeBucketRow { min_incl: Some(200), max_excl: None, out: 4 },
];

pub const DEFAULT_ICE_SCORE_POLICY: RouteScorePolicyTable<'static> = RouteScorePolicyTable {
    cost_buckets: DEFAULT_ICE_COST_BUCKETS,
    ema_prev_weight: 3,
    ema_total_weight: 4,
    max_cost_limit: 2_000,
    prefer_highest_weight: false,
};

pub const DEFAULT_ICE_SCOPE_POLICY: ScopePrefixTable<'static> = ScopePrefixTable {
    allowed_prefixes: &["ice"],
    default_duration_unit_ms: 1_000,
    cidr_network: [100, 64, 0, 0],
    cidr_prefix_len: 10,
    empty_prefix_allows_all: false,
    reject_parent_traversal: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IceRouteSelectionOut {
    pub pick: RoutePickOut,
    pub selected_tier: Option<IceTier>,
    pub endpoint_is_cidr: bool,
    pub endpoint_valid: bool,
}

const _: () = assert!(core::mem::size_of::<IceRouteSelectionOut>() <= 128);

pub fn select_best_ice_route(
    score_policy: &RouteScorePolicyTable<'_>,
    scope_policy: &ScopePrefixTable<'_>,
    endpoint_url: &str,
    candidates: &[RouteCandidateIn],
) -> Result<IceRouteSelectionOut, &'static str> {
    let ranked = rank_candidate_indices(score_policy, candidates);
    let pick = pick_best_candidate(score_policy, candidates)?;

    let first_idx = ranked.first().copied();
    let best_tier_order = mux::mux_opt_lazy(
        first_idx,
        |idx| Some(candidates[idx].tier_order),
        || None,
    );
    let selected_tier = mux::mux_opt_lazy(
        best_tier_order,
        |order| lut::lookup_value(ICE_TIER_BY_ORDER, &order).ok().flatten(),
        || None,
    );

    let host_info = extract_endpoint_host(scope_policy, endpoint_url);
    let (endpoint_valid, endpoint_is_cidr) = mux::mux_opt_lazy(
        host_info,
        |(_, cidr)| (true, cidr),
        || (false, false),
    );

    Ok(IceRouteSelectionOut {
        pick,
        selected_tier,
        endpoint_is_cidr,
        endpoint_valid,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_candidates() -> [RouteCandidateIn; 5] {
        [
            RouteCandidateIn { prev_cost: Some(150), sample_cost: 150, weight_score: 10, candidate_id: 50, tier_order: 5, enabled: true },
            RouteCandidateIn { prev_cost: Some(90), sample_cost: 90, weight_score: 20, candidate_id: 40, tier_order: 4, enabled: true },
            RouteCandidateIn { prev_cost: Some(60), sample_cost: 60, weight_score: 30, candidate_id: 30, tier_order: 3, enabled: true },
            RouteCandidateIn { prev_cost: Some(30), sample_cost: 30, weight_score: 40, candidate_id: 20, tier_order: 2, enabled: true },
            RouteCandidateIn { prev_cost: Some(10), sample_cost: 10, weight_score: 50, candidate_id: 10, tier_order: 1, enabled: true },
        ]
    }

    #[test]
    fn ice_ranking_follows_canonical_lan_to_relay_hierarchy() {
        let mut cands = sample_candidates();
        let best = select_best_ice_route(
            &DEFAULT_ICE_SCORE_POLICY,
            &DEFAULT_ICE_SCOPE_POLICY,
            "wss://100.77.11.8:8443/signal",
            &cands,
        )
        .unwrap();
        assert_eq!(best.selected_tier, Some(IceTier::Lan));
        assert_eq!(best.pick.selected_id, 10);
        assert!(best.endpoint_valid && best.endpoint_is_cidr);

        cands[4].enabled = false;
        let next = select_best_ice_route(
            &DEFAULT_ICE_SCORE_POLICY,
            &DEFAULT_ICE_SCOPE_POLICY,
            "wss://100.77.11.8:8443/signal",
            &cands,
        )
        .unwrap();
        assert_eq!(next.selected_tier, Some(IceTier::UdpDirect));
    }

    #[test]
    fn table_swap_changes_cost_bucket_and_ema_smoothing() {
        const ALT_BUCKETS: &[RangeBucketRow<u64, u8>] = &[
            RangeBucketRow { min_incl: None, max_excl: Some(100), out: 9 },
            RangeBucketRow { min_incl: Some(100), max_excl: None, out: 10 },
        ];
        let alt_policy = RouteScorePolicyTable {
            cost_buckets: ALT_BUCKETS,
            ema_prev_weight: 0,
            ema_total_weight: 1,
            max_cost_limit: 500,
            prefer_highest_weight: false,
        };
        let cands = [RouteCandidateIn {
            prev_cost: Some(200),
            sample_cost: 20,
            weight_score: 10,
            candidate_id: 99,
            tier_order: 2,
            enabled: true,
        }];
        let out_default = select_best_ice_route(
            &DEFAULT_ICE_SCORE_POLICY,
            &DEFAULT_ICE_SCOPE_POLICY,
            "https://10.0.0.1:443",
            &cands,
        )
        .unwrap();
        let out_alt = select_best_ice_route(
            &alt_policy,
            &DEFAULT_ICE_SCOPE_POLICY,
            "https://10.0.0.1:443",
            &cands,
        )
        .unwrap();
        assert_eq!((out_default.pick.smoothed_cost, out_default.pick.cost_bucket), (155, 3));
        assert_eq!((out_alt.pick.smoothed_cost, out_alt.pick.cost_bucket), (20, 9));
        assert!(!out_default.endpoint_is_cidr);
    }
}
