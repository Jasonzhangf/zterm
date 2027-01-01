// @chip:circuit-pure
//! Decoupled `OPEN_TABS` vs `SESSION_GROUPS` projection and coordinate-keyed
//! preview lattice (edge tap shifts focus only, stale cells render `+`, no `scale`)
//! composed on `l0.snapshot_projection` and `l0.flag_decide`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    fold::KeyedDiffEntry,
    identity::AliasRow,
    logic, mux,
};
use zterm_v3_l0::{
    flag_decide::{decide_flag_bus, FlagDecisionPolicy, FlagEvalIn},
    snapshot_projection::{
        canonicalize_entry_key, diff_and_page_entries, ProjectionCursorIn, ProjectionOrderTable,
        ProjectionPageMetaOut,
    },
};

pub const L1_LATTICE_PROJECTION_CHIP_ID: &str = "l1.workspace_projection.lattice_projection";

pub const LATTICE_GLYPH_EMPTY: u8 = 0;
pub const LATTICE_GLYPH_LIVE: u8 = 1;
pub const LATTICE_GLYPH_STALE_PLUS: u8 = 2;

pub const CELL_ACTION_IGNORE: u16 = 0;
pub const CELL_ACTION_OPEN_SESSION: u16 = 1;
pub const CELL_ACTION_SHIFT_FOCUS_ONLY: u16 = 2;
pub const CELL_ACTION_SHOW_STALE_PLUS: u16 = 3;

// @table:protocols id=l1_workspace_projection.open_tab_aliases direction=req_in
pub const DEFAULT_OPEN_TAB_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "tab-active", canonical: "open-tab" },
    AliasRow { alias: "pinned", canonical: "pinned-tab" },
];

// @table:protocols id=l1_workspace_projection.session_group_aliases direction=req_in
pub const DEFAULT_SESSION_GROUP_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "grp", canonical: "group" },
    AliasRow { alias: "host", canonical: "host-group" },
];

// @table:decisions id=l1_workspace_projection.lattice_cell_policy hit=unique
// Wire order: [has_session, stale, edge_tap, focused, reserved...]
pub const DEFAULT_LATTICE_FLAG_ROWS: &[FlagRow<u16, 8>] = &[
    FlagRow { when: [ANY, ANY, IS, ANY, ANY, ANY, ANY, ANY], out: CELL_ACTION_SHIFT_FOCUS_ONLY },
    FlagRow { when: [IS, IS, NOT, ANY, ANY, ANY, ANY, ANY], out: CELL_ACTION_SHOW_STALE_PLUS },
    FlagRow { when: [NOT, ANY, NOT, ANY, ANY, ANY, ANY, ANY], out: CELL_ACTION_IGNORE },
    FlagRow { when: [IS, NOT, NOT, ANY, ANY, ANY, ANY, ANY], out: CELL_ACTION_OPEN_SESSION },
];

#[derive(Debug, Clone, Copy)]
pub struct LatticeProjectionPolicy<'a> {
    pub open_tabs_order: ProjectionOrderTable<'a>,
    pub session_groups_order: ProjectionOrderTable<'a>,
    pub cell_policy: FlagDecisionPolicy<'a, u16, 8>,
    pub grid_cols: u16,
    pub grid_rows: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LatticeCellIn {
    pub col: u16,
    pub row: u16,
    pub focus_col: u16,
    pub focus_row: u16,
    pub has_session: bool,
    pub stale: bool,
    pub edge_tap: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LatticeCellOut {
    pub next_focus_col: u16,
    pub next_focus_row: u16,
    pub action_code: u16,
    pub glyph_mode: u8,
    pub shift_focus_only: bool,
    pub open_session: bool,
}

const _: () = assert!(core::mem::size_of::<LatticeCellIn>() <= 128);
const _: () = assert!(core::mem::size_of::<LatticeCellOut>() <= 128);

pub fn canonicalize_tab_key(
    policy: &LatticeProjectionPolicy<'_>,
    raw: &str,
) -> Result<String, &'static str> {
    canonicalize_entry_key(&policy.open_tabs_order, raw)
}

pub fn canonicalize_group_key(
    policy: &LatticeProjectionPolicy<'_>,
    raw: &str,
) -> Result<String, &'static str> {
    canonicalize_entry_key(&policy.session_groups_order, raw)
}

pub fn project_open_tabs<'a>(
    policy: &LatticeProjectionPolicy<'_>,
    before: &[(&'a str, u32)],
    after: &[(&'a str, u32)],
    cursor: ProjectionCursorIn,
) -> Result<(ProjectionPageMetaOut, Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), &'static str> {
    diff_and_page_entries(&policy.open_tabs_order, before, after, cursor)
}

pub fn project_session_groups<'a>(
    policy: &LatticeProjectionPolicy<'_>,
    before: &[(&'a str, u32)],
    after: &[(&'a str, u32)],
    cursor: ProjectionCursorIn,
) -> Result<(ProjectionPageMetaOut, Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), &'static str> {
    diff_and_page_entries(&policy.session_groups_order, before, after, cursor)
}

pub fn eval_preview_lattice_cell(
    policy: &LatticeProjectionPolicy<'_>,
    input: LatticeCellIn,
) -> Result<LatticeCellOut, String> {
    let focused = logic::and(
        cmp::eq(input.col, input.focus_col),
        cmp::eq(input.row, input.focus_row),
    );
    let max_col = policy.grid_cols.saturating_sub(1);
    let max_row = policy.grid_rows.saturating_sub(1);
    let clamped_col = mux::mux2(cmp::le(input.col, max_col), input.col, max_col);
    let clamped_row = mux::mux2(cmp::le(input.row, max_row), input.row, max_row);
    let verdict = decide_flag_bus(
        &policy.cell_policy,
        FlagEvalIn {
            facts: [
                input.has_session,
                input.stale,
                input.edge_tap,
                focused,
                false,
                false,
                false,
                false,
            ],
            context_id: u64::from(clamped_row)
                .wrapping_mul(65_536)
                .wrapping_add(u64::from(clamped_col)),
            mask_override: 0,
        },
    )?;
    let action_code = verdict.verdict;
    let shift_focus_only = cmp::eq(action_code, CELL_ACTION_SHIFT_FOCUS_ONLY);
    let open_session = cmp::eq(action_code, CELL_ACTION_OPEN_SESSION);
    let glyph_mode = mux::mux2(
        logic::and(input.has_session, input.stale),
        LATTICE_GLYPH_STALE_PLUS,
        mux::mux2(input.has_session, LATTICE_GLYPH_LIVE, LATTICE_GLYPH_EMPTY),
    );
    let move_focus = logic::or(shift_focus_only, open_session);
    Ok(LatticeCellOut {
        next_focus_col: mux::mux2(move_focus, clamped_col, input.focus_col),
        next_focus_row: mux::mux2(move_focus, clamped_row, input.focus_row),
        action_code,
        glyph_mode,
        shift_focus_only,
        open_session,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_policy() -> LatticeProjectionPolicy<'static> {
        LatticeProjectionPolicy {
            open_tabs_order: ProjectionOrderTable {
                aliases: DEFAULT_OPEN_TAB_ALIASES,
                max_page_limit: 8,
                priority_threshold: 0,
                dedup_keep_sum: false,
            },
            session_groups_order: ProjectionOrderTable {
                aliases: DEFAULT_SESSION_GROUP_ALIASES,
                max_page_limit: 16,
                priority_threshold: 1,
                dedup_keep_sum: true,
            },
            cell_policy: FlagDecisionPolicy {
                rows: DEFAULT_LATTICE_FLAG_ROWS,
                required_mask: 0,
                enforce_mask: false,
                deny_on_empty_mask: false,
            },
            grid_cols: 4,
            grid_rows: 3,
        }
    }

    #[test]
    fn edge_tap_shifts_focus_only_and_stale_renders_plus() {
        let pol = base_policy();
        let edge = eval_preview_lattice_cell(
            &pol,
            LatticeCellIn {
                col: 3,
                row: 1,
                focus_col: 1,
                focus_row: 1,
                has_session: true,
                stale: false,
                edge_tap: true,
            },
        )
        .unwrap();
        assert!(edge.shift_focus_only && !edge.open_session);
        assert_eq!((edge.next_focus_col, edge.next_focus_row), (3, 1));
        assert_eq!(edge.glyph_mode, LATTICE_GLYPH_LIVE);

        let stale = eval_preview_lattice_cell(
            &pol,
            LatticeCellIn {
                col: 2,
                row: 2,
                focus_col: 1,
                focus_row: 1,
                has_session: true,
                stale: true,
                edge_tap: false,
            },
        )
        .unwrap();
        assert_eq!(stale.action_code, CELL_ACTION_SHOW_STALE_PLUS);
        assert_eq!(stale.glyph_mode, LATTICE_GLYPH_STALE_PLUS);
        assert!(!stale.open_session);
    }

    #[test]
    fn open_tabs_and_session_groups_stay_decoupled_under_table_swap() {
        const ALT_TAB_ALIASES: &[AliasRow] = &[AliasRow { alias: "tab-active", canonical: "focused-tab" }];
        let pol_a = base_policy();
        let pol_b = LatticeProjectionPolicy {
            open_tabs_order: ProjectionOrderTable {
                aliases: ALT_TAB_ALIASES,
                max_page_limit: 1,
                ..pol_a.open_tabs_order
            },
            ..pol_a
        };
        assert_eq!(canonicalize_tab_key(&pol_a, "tab-active").unwrap(), "open-tab");
        assert_eq!(canonicalize_tab_key(&pol_b, "tab-active").unwrap(), "focused-tab");
        assert_eq!(canonicalize_group_key(&pol_a, "grp").unwrap(), "group");
        assert_eq!(canonicalize_group_key(&pol_b, "grp").unwrap(), "group");

        let cursor = ProjectionCursorIn {
            offset: 0,
            requested_limit: 10,
            total_before: 1,
            total_after: 3,
        };
        let (tabs_a, _, _) = project_open_tabs(&pol_a, &[("t1", 1)], &[("t1", 2), ("t2", 3)], cursor).unwrap();
        let (tabs_b, _, _) = project_open_tabs(&pol_b, &[("t1", 1)], &[("t1", 2), ("t2", 3)], cursor).unwrap();
        let (grps_a, _, _) = project_session_groups(&pol_a, &[("g1", 1)], &[("g1", 2), ("g2", 3)], cursor).unwrap();
        let (grps_b, _, _) = project_session_groups(&pol_b, &[("g1", 1)], &[("g1", 2), ("g2", 3)], cursor).unwrap();
        assert_eq!((tabs_a.returned_count, tabs_b.returned_count), (2, 1));
        assert_eq!((grps_a.returned_count, grps_b.returned_count), (2, 2));
    }
}
