// @chip:circuit-pure
//! Pure workspace split-tree and quad-layout compaction rules.
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, Tagged},
    logic,
    lut::{self, range_bucket_lut, RangeBucketRow},
    mux,
};
use zterm_v3_l0::flag_decide::{decide_tagged_flags, FlagDecisionPolicy};

pub const L1_WORKSPACE_SPLIT_CHIP_ID: &str = "l1.workspace_projection.workspace_split";
pub const MIN_QUAD_PANES: usize = 2;
pub const QUAD_PANE_COUNT: usize = 4;
pub const MAX_QUAD_PANES: usize = 16;

pub(crate) fn eval_ws_flag_decode<T: Copy, const N: usize>(
    rows: &[FlagRow<u16, N>],
    facts: [bool; N],
    labels: &[(u16, T)],
    fallback: T,
) -> Result<T, &'static str> {
    let policy = FlagDecisionPolicy {
        rows,
        required_mask: 0,
        enforce_mask: false,
        deny_on_empty_mask: false,
    };
    let decided = decide_tagged_flags(
        &policy,
        Tagged {
            value: facts,
            payload: (),
        },
    )
    .map_err(|_| "WS_FLAG_DECIDE_FAILED")?;
    lut::map_key_or(labels, &decided.value, fallback)
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseQuadOp {
    Empty = 0,
    Maximize = 1,
    RetainGrid = 2,
}

// @table:decisions id=l1_workspace_projection.close_quad_buckets hit=unique
pub const DEFAULT_CLOSE_QUAD_BUCKETS: &[RangeBucketRow<u64, u16>] = &[
    RangeBucketRow {
        min_incl: Some(0),
        max_excl: Some(1),
        out: CloseQuadOp::Empty as u16,
    },
    RangeBucketRow {
        min_incl: Some(1),
        max_excl: Some(2),
        out: CloseQuadOp::Maximize as u16,
    },
    RangeBucketRow {
        min_incl: Some(2),
        max_excl: Some((MAX_QUAD_PANES as u64) + 1),
        out: CloseQuadOp::RetainGrid as u16,
    },
];

pub const CLOSE_QUAD_OP_LABELS: &[(u16, CloseQuadOp)] = &[
    (CloseQuadOp::Empty as u16, CloseQuadOp::Empty),
    (CloseQuadOp::Maximize as u16, CloseQuadOp::Maximize),
    (CloseQuadOp::RetainGrid as u16, CloseQuadOp::RetainGrid),
];

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceSplitPolicy<'a> {
    pub close_quad_buckets: &'a [RangeBucketRow<u64, u16>],
    pub max_quad_panes: usize,
}

pub const DEFAULT_WORKSPACE_SPLIT_POLICY: WorkspaceSplitPolicy<'static> = WorkspaceSplitPolicy {
    close_quad_buckets: DEFAULT_CLOSE_QUAD_BUCKETS,
    max_quad_panes: MAX_QUAD_PANES,
};

#[derive(Debug, Clone, PartialEq)]
pub struct SplitPaneDescriptor {
    pub id: String,
    pub tab_count: usize,
    pub size: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct QuadLayoutPlan {
    pub op: CloseQuadOp,
    pub active_pane_id: String,
    pub pane_ids: Vec<String>,
    pub even_size: f64,
    pub retained_draft: bool,
    pub changed: bool,
}

fn compact_occupied(
    panes: &[SplitPaneDescriptor],
    preferred_active_id: &str,
) -> (Vec<String>, String) {
    let occupied: Vec<String> = panes
        .iter()
        .filter(|pane| cmp::gt(pane.tab_count as u64, 0))
        .map(|pane| pane.id.clone())
        .collect();
    let fallback_single = panes
        .iter()
        .find(|pane| pane.id == preferred_active_id)
        .or_else(|| panes.first())
        .map(|pane| pane.id.clone())
        .unwrap_or_default();
    let has_occupied = cmp::gt(occupied.len() as u64, 0);
    let active_in_occupied = occupied.iter().any(|id| id == preferred_active_id);
    let next_active = mux::mux2_owned(
        has_occupied,
        mux::mux2_owned(
            active_in_occupied,
            preferred_active_id.to_owned(),
            occupied.first().cloned().unwrap_or_default(),
        ),
        fallback_single.clone(),
    );
    let next_ids = mux::mux2_owned(has_occupied, occupied, vec![fallback_single]);
    (next_ids, next_active)
}

pub fn set_quad_layout(
    policy: &WorkspaceSplitPolicy<'_>,
    panes: &[SplitPaneDescriptor],
    preferred_active_id: &str,
) -> Result<QuadLayoutPlan, &'static str> {
    let valid_count = logic::and(
        cmp::gt(panes.len() as u64, 0),
        cmp::le(panes.len() as u64, policy.max_quad_panes as u64),
    );
    mux::require(valid_count, "INVALID_QUAD_PANE_COUNT")?;
    let (pane_ids, active_pane_id) = compact_occupied(panes, preferred_active_id);
    let count = pane_ids.len().max(1);
    let unchanged = logic::and(
        cmp::eq(pane_ids.len() as u64, panes.len() as u64),
        active_pane_id == preferred_active_id,
    );
    Ok(QuadLayoutPlan {
        op: mux::mux2(
            cmp::eq(count as u64, 1),
            CloseQuadOp::Maximize,
            CloseQuadOp::RetainGrid,
        ),
        active_pane_id,
        pane_ids,
        even_size: 1.0 / (count as f64),
        retained_draft: false,
        changed: logic::not(unchanged),
    })
}

pub fn close_quad_pane(
    policy: &WorkspaceSplitPolicy<'_>,
    panes: &[SplitPaneDescriptor],
    active_pane_id: &str,
    closing_id: &str,
    draft: bool,
) -> Result<QuadLayoutPlan, &'static str> {
    let closed_idx_opt = panes.iter().position(|pane| pane.id == closing_id);
    let closed_idx = closed_idx_opt.unwrap_or(0);
    let found = closed_idx_opt.is_some();
    let remaining: Vec<String> = panes
        .iter()
        .filter(|pane| logic::and(pane.id != closing_id, cmp::gt(pane.tab_count as u64, 0)))
        .map(|pane| pane.id.clone())
        .collect();
    let bucket_code = range_bucket_lut(policy.close_quad_buckets, remaining.len() as u64)?;
    let op = lut::map_key_or(CLOSE_QUAD_OP_LABELS, &bucket_code, CloseQuadOp::RetainGrid)?;
    let active_survives = remaining.iter().any(|id| id == active_pane_id);
    let clamped_idx = closed_idx.min(remaining.len().saturating_sub(1));
    let next_active_non_empty = mux::mux2_owned(
        active_survives,
        active_pane_id.to_owned(),
        remaining
            .get(clamped_idx)
            .cloned()
            .unwrap_or_else(|| closing_id.to_owned()),
    );
    let is_empty = cmp::eq(op as u16, CloseQuadOp::Empty as u16);
    let is_max = cmp::eq(op as u16, CloseQuadOp::Maximize as u16);
    let computed_ids = mux::mux2_owned(is_empty, vec![closing_id.to_owned()], remaining.clone());
    let computed_active = mux::mux2_owned(is_empty, closing_id.to_owned(), next_active_non_empty);
    let computed_even = mux::mux2(
        logic::or(is_empty, is_max),
        1.0,
        1.0 / (computed_ids.len().max(1) as f64),
    );
    let passthrough_ids: Vec<String> = panes.iter().map(|pane| pane.id.clone()).collect();
    Ok(QuadLayoutPlan {
        op: mux::mux2(found, op, CloseQuadOp::RetainGrid),
        active_pane_id: mux::mux2_owned(found, computed_active, active_pane_id.to_owned()),
        pane_ids: mux::mux2_owned(found, computed_ids, passthrough_ids),
        even_size: mux::mux2(found, computed_even, 1.0 / (panes.len().max(1) as f64)),
        retained_draft: logic::and(found, draft),
        changed: found,
    })
}

pub fn reconcile_workspace_split_tree(
    policy: &WorkspaceSplitPolicy<'_>,
    panes: &[SplitPaneDescriptor],
    active_pane_id: &str,
    has_quad_layout: bool,
) -> Result<QuadLayoutPlan, &'static str> {
    mux::require(cmp::gt(panes.len() as u64, 0), "EMPTY_WORKSPACE_TREE")?;
    let pane_ids: Vec<String> = panes.iter().map(|pane| pane.id.clone()).collect();
    let active_exists = pane_ids.iter().any(|id| id == active_pane_id);
    let resolved_active = mux::mux2_owned(
        active_exists,
        active_pane_id.to_owned(),
        pane_ids.first().cloned().unwrap_or_default(),
    );
    mux::mux2_lazy(
        has_quad_layout,
        panes,
        |ps| set_quad_layout(policy, ps, active_pane_id),
        |ps| {
            Ok(QuadLayoutPlan {
                op: mux::mux2(
                    cmp::eq(ps.len() as u64, 1),
                    CloseQuadOp::Maximize,
                    CloseQuadOp::RetainGrid,
                ),
                active_pane_id: resolved_active,
                pane_ids,
                even_size: 1.0 / (ps.len().max(1) as f64),
                retained_draft: false,
                changed: logic::not(active_exists),
            })
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pane(id: &str, tabs: usize) -> SplitPaneDescriptor {
        SplitPaneDescriptor {
            id: id.to_owned(),
            tab_count: tabs,
            size: 1.0,
        }
    }

    #[test]
    fn quad_layout_compacts_occupied_and_rejects_empty_or_overflow() {
        let panes = vec![pane("p1", 1), pane("p2", 0), pane("p3", 2)];
        let plan = set_quad_layout(&DEFAULT_WORKSPACE_SPLIT_POLICY, &panes, "p2").unwrap();
        assert_eq!(plan.pane_ids, vec!["p1", "p3"]);
        assert_eq!(plan.active_pane_id, "p1");
        assert!((plan.even_size - 0.5).abs() < 1e-9);
        assert!(set_quad_layout(&DEFAULT_WORKSPACE_SPLIT_POLICY, &[], "p1").is_err());

        let too_many: Vec<SplitPaneDescriptor> =
            (0..17).map(|i| pane(&format!("p{i}"), 1)).collect();
        assert_eq!(
            set_quad_layout(&DEFAULT_WORKSPACE_SPLIT_POLICY, &too_many, "p0").unwrap_err(),
            "INVALID_QUAD_PANE_COUNT"
        );
    }

    #[test]
    fn close_quad_pane_handles_empty_maximize_retain_and_table_swap() {
        let one = vec![pane("p1", 1)];
        let empty = close_quad_pane(&DEFAULT_WORKSPACE_SPLIT_POLICY, &one, "p1", "p1", false).unwrap();
        assert_eq!((empty.op, empty.pane_ids.as_slice()), (CloseQuadOp::Empty, &["p1".to_owned()][..]));

        let two = vec![pane("p1", 1), pane("p2", 1)];
        let max = close_quad_pane(&DEFAULT_WORKSPACE_SPLIT_POLICY, &two, "p1", "p1", true).unwrap();
        assert_eq!((max.op, max.active_pane_id.as_str(), max.retained_draft), (CloseQuadOp::Maximize, "p2", true));

        let three = vec![pane("p1", 1), pane("p2", 1), pane("p3", 1)];
        let keep = close_quad_pane(&DEFAULT_WORKSPACE_SPLIT_POLICY, &three, "p2", "p2", false).unwrap();
        assert_eq!((keep.op, keep.active_pane_id.as_str()), (CloseQuadOp::RetainGrid, "p3"));

        // Table-swap: force remaining==1 to report RetainGrid instead of Maximize
        const ALT_BUCKETS: &[RangeBucketRow<u64, u16>] = &[
            RangeBucketRow { min_incl: Some(0), max_excl: Some(1), out: CloseQuadOp::Empty as u16 },
            RangeBucketRow { min_incl: Some(1), max_excl: Some(17), out: CloseQuadOp::RetainGrid as u16 },
        ];
        let alt_pol = WorkspaceSplitPolicy {
            close_quad_buckets: ALT_BUCKETS,
            max_quad_panes: MAX_QUAD_PANES,
        };
        assert_eq!(close_quad_pane(&alt_pol, &two, "p1", "p1", false).unwrap().op, CloseQuadOp::RetainGrid);
    }

    #[test]
    fn reconcile_rejects_empty_and_delegates_quad() {
        assert_eq!(
            reconcile_workspace_split_tree(&DEFAULT_WORKSPACE_SPLIT_POLICY, &[], "p1", false).unwrap_err(),
            "EMPTY_WORKSPACE_TREE"
        );
        let panes = vec![pane("a", 1), pane("b", 0)];
        let quad = reconcile_workspace_split_tree(&DEFAULT_WORKSPACE_SPLIT_POLICY, &panes, "b", true).unwrap();
        assert_eq!(quad.pane_ids, vec!["a"]);
        let tree = reconcile_workspace_split_tree(&DEFAULT_WORKSPACE_SPLIT_POLICY, &panes, "missing", false).unwrap();
        assert_eq!((tree.pane_ids.len(), tree.active_pane_id.as_str()), (2, "a"));
    }
}
