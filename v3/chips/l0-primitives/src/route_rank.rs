// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith, cmp, fold, logic,
    lut::{range_bucket_lut, RangeBucketRow},
    mux,
};

pub const ROUTE_RANK_CHIP_ID: &str = "l0.route_rank";

#[derive(Debug, Clone, Copy)]
pub struct RouteScorePolicyTable<'a> {
    pub cost_buckets: &'a [RangeBucketRow<u64, u8>],
    pub ema_prev_weight: u64,
    pub ema_total_weight: u64,
    pub max_cost_limit: u64,
    pub prefer_highest_weight: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteCandidateIn {
    pub prev_cost: Option<u64>,
    pub sample_cost: u64,
    pub weight_score: u64,
    pub candidate_id: u32,
    pub tier_order: u16,
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RoutePickOut {
    pub smoothed_cost: u64,
    pub selected_index: u32,
    pub selected_id: u32,
    pub feasible_count: u32,
    pub cost_bucket: u8,
    pub found: bool,
}

const _: () = assert!(core::mem::size_of::<RouteCandidateIn>() <= 64);
const _: () = assert!(core::mem::size_of::<RoutePickOut>() <= 64);

fn smooth_cost(policy: &RouteScorePolicyTable<'_>, item: &RouteCandidateIn) -> u64 {
    let raw = arith::ema_u64(
        item.prev_cost,
        item.sample_cost,
        policy.ema_prev_weight,
        policy.ema_total_weight,
    );
    arith::clamp_u64(raw, 0, policy.max_cost_limit)
}

pub fn rank_candidate_indices(
    policy: &RouteScorePolicyTable<'_>,
    candidates: &[RouteCandidateIn],
) -> Vec<usize> {
    fold::filter_rank_indices(
        candidates,
        |c| {
            let cost = arith::ema_u64(
                c.prev_cost,
                c.sample_cost,
                policy.ema_prev_weight,
                policy.ema_total_weight,
            );
            logic::and(c.enabled, cmp::le(cost, policy.max_cost_limit))
        },
        |c| {
            let cost = smooth_cost(policy, c);
            let tie_score = mux::mux2(
                policy.prefer_highest_weight,
                u64::MAX.saturating_sub(c.weight_score),
                cost,
            );
            (c.tier_order, tie_score, cost)
        },
    )
}

pub fn pick_best_candidate(
    policy: &RouteScorePolicyTable<'_>,
    candidates: &[RouteCandidateIn],
) -> Result<RoutePickOut, &'static str> {
    let ranked = rank_candidate_indices(policy, candidates);
    let feasible_count = u32::try_from(ranked.len()).unwrap_or(u32::MAX);
    let scored: Vec<(usize, u64, f64, f64)> = ranked
        .iter()
        .map(|idx| {
            let item = &candidates[*idx];
            let cost = smooth_cost(policy, item);
            (*idx, cost, cost as f64, item.weight_score as f64)
        })
        .collect();
    let best = mux::mux2_lazy(
        policy.prefer_highest_weight,
        scored.as_slice(),
        |s| fold::argmax_by(s, |entry| entry.3),
        |s| fold::argmin_by(s, |entry| entry.2),
    );
    let (selected_index, selected_id, smoothed_cost, found) = mux::mux_opt_lazy(
        best,
        |(_, &(orig_idx, cost, _, _))| {
            let orig = &candidates[orig_idx];
            (
                u32::try_from(orig_idx).unwrap_or(u32::MAX),
                orig.candidate_id,
                cost,
                true,
            )
        },
        || (0, 0, 0, false),
    );
    let cost_bucket = mux::mux2_lazy(
        found,
        smoothed_cost,
        |c| range_bucket_lut(policy.cost_buckets, c),
        |_| Ok(0),
    )?;
    Ok(RoutePickOut {
        smoothed_cost,
        selected_index,
        selected_id,
        feasible_count,
        cost_bucket,
        found,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_flips_selected_candidate_and_bucket() {
        const BUCKETS_A: &[RangeBucketRow<u64, u8>] = &[
            RangeBucketRow { min_incl: None, max_excl: Some(50), out: 1 },
            RangeBucketRow { min_incl: Some(50), max_excl: None, out: 2 },
        ];
        const BUCKETS_B: &[RangeBucketRow<u64, u8>] = &[
            RangeBucketRow { min_incl: None, max_excl: Some(150), out: 7 },
            RangeBucketRow { min_incl: Some(150), max_excl: None, out: 8 },
        ];
        let candidates = [
            RouteCandidateIn {
                prev_cost: Some(20),
                sample_cost: 60,
                weight_score: 10,
                candidate_id: 101,
                tier_order: 1,
                enabled: true,
            },
            RouteCandidateIn {
                prev_cost: Some(80),
                sample_cost: 120,
                weight_score: 90,
                candidate_id: 202,
                tier_order: 1,
                enabled: true,
            },
        ];
        let by_cost = RouteScorePolicyTable {
            cost_buckets: BUCKETS_A,
            ema_prev_weight: 1,
            ema_total_weight: 2,
            max_cost_limit: 200,
            prefer_highest_weight: false,
        };
        let by_weight = RouteScorePolicyTable {
            cost_buckets: BUCKETS_B,
            prefer_highest_weight: true,
            ..by_cost
        };
        let out_cost = pick_best_candidate(&by_cost, &candidates).unwrap();
        let out_weight = pick_best_candidate(&by_weight, &candidates).unwrap();
        assert_eq!((out_cost.selected_id, out_cost.smoothed_cost, out_cost.cost_bucket), (101, 40, 1));
        assert_eq!((out_weight.selected_id, out_weight.smoothed_cost, out_weight.cost_bucket), (202, 100, 7));
    }
}
