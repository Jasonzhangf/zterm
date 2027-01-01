// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith, cmp, logic, mux,
    range::{assemble_contiguous, clip_ranges, first_gap, merge_ranges, revision_expired, RangeU32},
};

pub const RANGE_RECONCILE_CHIP_ID: &str = "l0.range_reconcile";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RangePolicyTable {
    pub max_gap_span: u32,
    pub reject_stale_revision: bool,
    pub require_full_coverage: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RangeCheckIn {
    pub applied_revision: u64,
    pub incoming_revision: u64,
    pub window_start: u32,
    pub window_end: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RangePlanOut {
    pub merged_count: u32,
    pub gap_start: u32,
    pub gap_end: u32,
    pub revision_accepted: bool,
    pub complete: bool,
    pub has_gap: bool,
}

const _: () = assert!(core::mem::size_of::<RangeCheckIn>() <= 64);
const _: () = assert!(core::mem::size_of::<RangePlanOut>() <= 64);

pub fn reconcile_ranges(
    policy: &RangePolicyTable,
    input: RangeCheckIn,
    segments: &[RangeU32],
) -> Result<RangePlanOut, &'static str> {
    let stale = revision_expired(input.applied_revision, input.incoming_revision);
    let revision_accepted = logic::implies(policy.reject_stale_revision, logic::not(stale));
    mux::require(revision_accepted, "RANGE_REVISION_STALE")?;

    let window = RangeU32::new(input.window_start, input.window_end);
    let clipped = clip_ranges(segments, window);
    let merged = merge_ranges(&clipped);
    let complete = assemble_contiguous(&merged, window).is_ok();
    let coverage_ok = logic::implies(policy.require_full_coverage, complete);
    mux::require(coverage_ok, "RANGE_COVERAGE_INCOMPLETE")?;

    let gap = first_gap(&merged, window);
    let cap = mux::mux2(cmp::eq(policy.max_gap_span, 0), u32::MAX, policy.max_gap_span);
    let (has_gap, gap_start, gap_end) = mux::mux_opt_lazy(
        gap,
        |g| {
            let span = arith::min_u32(g.end.saturating_sub(g.start), cap);
            (true, g.start, g.start.saturating_add(span))
        },
        || (false, 0, 0),
    );
    let merged_count = u32::try_from(merged.len()).unwrap_or(u32::MAX);
    Ok(RangePlanOut {
        merged_count,
        gap_start,
        gap_end,
        revision_accepted,
        complete,
        has_gap,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_gap_span_and_strictness() {
        let segs = [RangeU32::new(0, 2), RangeU32::new(8, 12)];
        let req = RangeCheckIn {
            applied_revision: 5,
            incoming_revision: 5,
            window_start: 0,
            window_end: 12,
        };
        let lenient = RangePolicyTable {
            max_gap_span: 3,
            reject_stale_revision: false,
            require_full_coverage: false,
        };
        let wider = RangePolicyTable {
            max_gap_span: 10,
            ..lenient
        };
        let strict_rev = RangePolicyTable {
            reject_stale_revision: true,
            ..lenient
        };
        let strict_cov = RangePolicyTable {
            require_full_coverage: true,
            ..lenient
        };

        let out_a = reconcile_ranges(&lenient, req, &segs).unwrap();
        let out_b = reconcile_ranges(&wider, req, &segs).unwrap();
        assert_eq!((out_a.has_gap, out_a.gap_start, out_a.gap_end), (true, 2, 5));
        assert_eq!((out_b.has_gap, out_b.gap_start, out_b.gap_end), (true, 2, 8));
        assert_eq!(
            reconcile_ranges(&strict_rev, req, &segs).unwrap_err(),
            "RANGE_REVISION_STALE"
        );
        assert_eq!(
            reconcile_ranges(&strict_cov, req, &segs).unwrap_err(),
            "RANGE_COVERAGE_INCOMPLETE"
        );
    }
}
