// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith,
    fold::{coalesce_by_key, diff_keyed_snapshots, paginate_slice, prioritize_and_take, KeyedDiffEntry},
    identity::{canonical_key, AliasRow},
    mux,
};

pub const SNAPSHOT_PROJECTION_CHIP_ID: &str = "l0.snapshot_projection";

#[derive(Debug, Clone, Copy)]
pub struct ProjectionOrderTable<'a> {
    pub aliases: &'a [AliasRow],
    pub max_page_limit: usize,
    pub priority_threshold: u32,
    pub dedup_keep_sum: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProjectionCursorIn {
    pub offset: usize,
    pub requested_limit: usize,
    pub total_before: usize,
    pub total_after: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProjectionPageMetaOut {
    pub next_offset: Option<usize>,
    pub returned_count: usize,
    pub total_count: usize,
    pub diff_count: usize,
    pub has_more: bool,
}

const _: () = assert!(core::mem::size_of::<ProjectionCursorIn>() <= 64);
const _: () = assert!(core::mem::size_of::<ProjectionPageMetaOut>() <= 64);

pub fn canonicalize_entry_key(
    policy: &ProjectionOrderTable<'_>,
    raw_key: &str,
) -> Result<String, &'static str> {
    canonical_key(raw_key, policy.aliases)
}

fn clamped_page_limit(policy: &ProjectionOrderTable<'_>, cursor: ProjectionCursorIn) -> usize {
    arith::min_u32(
        u32::try_from(cursor.requested_limit).unwrap_or(u32::MAX),
        u32::try_from(policy.max_page_limit).unwrap_or(u32::MAX),
    ) as usize
}

pub fn project_page_meta<T>(
    policy: &ProjectionOrderTable<'_>,
    items: &[T],
    cursor: ProjectionCursorIn,
    diff_count: usize,
) -> ProjectionPageMetaOut {
    let slice = paginate_slice(items, cursor.offset, clamped_page_limit(policy, cursor));
    ProjectionPageMetaOut {
        next_offset: slice.next_offset,
        returned_count: slice.items.len(),
        total_count: slice.total,
        diff_count,
        has_more: slice.has_more,
    }
}

pub fn diff_and_page_entries<'a>(
    policy: &ProjectionOrderTable<'_>,
    before: &[(&'a str, u32)],
    after: &[(&'a str, u32)],
    cursor: ProjectionCursorIn,
) -> Result<(ProjectionPageMetaOut, Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), &'static str> {
    let diffs = diff_keyed_snapshots(before, after);
    let coalesced = coalesce_by_key(
        after.iter().copied(),
        |(k, _)| *k,
        |&(k, prev), (_, next)| {
            let merged = mux::mux2(policy.dedup_keep_sum, prev.saturating_add(next), next);
            (k, merged)
        },
    );
    let ordered = prioritize_and_take(
        coalesced,
        |(_, score)| *score >= policy.priority_threshold,
        usize::MAX,
    );
    let slice = paginate_slice(&ordered, cursor.offset, clamped_page_limit(policy, cursor));
    let meta = ProjectionPageMetaOut {
        next_offset: slice.next_offset,
        returned_count: slice.items.len(),
        total_count: slice.total,
        diff_count: diffs.len(),
        has_more: slice.has_more,
    };
    Ok((meta, slice.items.to_vec(), diffs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_alias_merge_and_page_order() {
        const ALIAS_A: &[AliasRow] = &[AliasRow { alias: "old", canonical: "alpha" }];
        const ALIAS_B: &[AliasRow] = &[AliasRow { alias: "old", canonical: "omega" }];
        let before = [("k1", 1u32)];
        let after = [("k1", 2u32), ("k2", 10u32), ("k1", 5u32), ("k3", 8u32)];
        let cursor = ProjectionCursorIn {
            offset: 0,
            requested_limit: 5,
            total_before: 1,
            total_after: 4,
        };
        let pol_a = ProjectionOrderTable {
            aliases: ALIAS_A,
            max_page_limit: 2,
            priority_threshold: 9,
            dedup_keep_sum: true,
        };
        let pol_b = ProjectionOrderTable {
            aliases: ALIAS_B,
            max_page_limit: 3,
            priority_threshold: 4,
            dedup_keep_sum: false,
        };
        assert_eq!(canonicalize_entry_key(&pol_a, " OLD ").unwrap(), "alpha");
        assert_eq!(canonicalize_entry_key(&pol_b, " OLD ").unwrap(), "omega");

        let (meta_a, page_a, diffs_a) = diff_and_page_entries(&pol_a, &before, &after, cursor).unwrap();
        let (meta_b, page_b, _) = diff_and_page_entries(&pol_b, &before, &after, cursor).unwrap();
        assert_eq!((meta_a.returned_count, meta_a.has_more, diffs_a.len()), (2, true, 3));
        assert_eq!(page_a, vec![("k2", 10), ("k1", 7)]);
        assert_eq!((meta_b.returned_count, meta_b.has_more), (3, false));
        assert_eq!(page_b, vec![("k1", 5), ("k2", 10), ("k3", 8)]);
    }
}
