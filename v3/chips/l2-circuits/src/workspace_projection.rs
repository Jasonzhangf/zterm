// @chip:circuit-pure
//! L2 workspace projection composite circuit: panel mutex gating, top-level navigation
//! FSM, single cross-size layout profile resolution, and preview lattice projection.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use zterm_v3_l0::{FlagDecisionPolicy, FsmPolicyTable, ProjectionOrderTable};
use zterm_v3_l1_workspace_projection::{
    eval_preview_lattice_cell, resolve_layout_profile, resolve_panel_exclusivity,
    step_workspace_nav, LatticeCellIn, LatticeProjectionPolicy, LayoutProfilePolicy, NavStepIn,
    NavigationPolicyTable, ProfileResolveIn, DEFAULT_LATTICE_FLAG_ROWS,
    DEFAULT_LAYOUT_PROFILE_POLICY, DEFAULT_NAV_OPS, DEFAULT_NAV_TRANSITIONS,
    DEFAULT_OPEN_TAB_ALIASES, DEFAULT_PANEL_MUTEX_ROWS, DEFAULT_SESSION_GROUP_ALIASES,
};

pub const WORKSPACE_PROJECTION_CIRCUIT_ID: &str = "l2.workspace_projection.shell_frame";

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceProjectionCircuitPolicy {
    pub nav: NavigationPolicyTable<'static>,
    pub layout: LayoutProfilePolicy,
    pub lattice: LatticeProjectionPolicy<'static>,
}

impl Default for WorkspaceProjectionCircuitPolicy {
    fn default() -> Self {
        Self {
            nav: NavigationPolicyTable {
                fsm: FsmPolicyTable {
                    transitions: DEFAULT_NAV_TRANSITIONS,
                    ops: DEFAULT_NAV_OPS,
                    halt_state: 0,
                    block_from_halt: false,
                },
                panel_gate: FlagDecisionPolicy {
                    rows: DEFAULT_PANEL_MUTEX_ROWS,
                    required_mask: 0,
                    enforce_mask: false,
                    deny_on_empty_mask: false,
                },
                allow_pip_overlay: true,
            },
            layout: DEFAULT_LAYOUT_PROFILE_POLICY,
            lattice: LatticeProjectionPolicy {
                open_tabs_order: ProjectionOrderTable {
                    aliases: DEFAULT_OPEN_TAB_ALIASES,
                    max_page_limit: 32,
                    priority_threshold: 0,
                    dedup_keep_sum: false,
                },
                session_groups_order: ProjectionOrderTable {
                    aliases: DEFAULT_SESSION_GROUP_ALIASES,
                    max_page_limit: 32,
                    priority_threshold: 0,
                    dedup_keep_sum: false,
                },
                cell_policy: FlagDecisionPolicy {
                    rows: DEFAULT_LATTICE_FLAG_ROWS,
                    required_mask: 0,
                    enforce_mask: false,
                    deny_on_empty_mask: false,
                },
                grid_cols: 4,
                grid_rows: 4,
            },
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceProjectionRequest {
    pub panel_facts: [bool; 8],
    pub seq: u64,
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub current_page: u16,
    pub nav_event: u16,
    pub col: u16,
    pub row: u16,
    pub focus_col: u16,
    pub focus_row: u16,
    pub has_session: bool,
    pub stale: bool,
    pub edge_tap: bool,
}

#[derive(Debug, Clone, Copy)]
struct WorkspacePipe<'a> {
    req: &'a WorkspaceProjectionRequest,
    active_cols: u32,
    active_panel: u16,
    next_page: u16,
    compact_profile: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkspaceProjectionCircuitOut {
    pub active_cols: u32,
    pub active_panel: u16,
    pub next_page: u16,
    pub next_focus_col: u16,
    pub next_focus_row: u16,
    pub glyph_mode: u8,
    pub compact_profile: bool,
    pub shift_focus_only: bool,
    pub open_session: bool,
}

const _: () = assert!(core::mem::size_of::<&WorkspaceProjectionRequest>() <= 128);
const _: () = assert!(core::mem::size_of::<WorkspacePipe<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<WorkspaceProjectionCircuitOut>() <= 128);

fn ws_resolve_panel<'a>(
    policy: &WorkspaceProjectionCircuitPolicy,
    req: &'a WorkspaceProjectionRequest,
) -> Result<WorkspacePipe<'a>, String> {
    let active_panel = resolve_panel_exclusivity(&policy.nav, req.panel_facts, req.seq)?.verdict;
    Ok(WorkspacePipe {
        req,
        active_cols: 1,
        active_panel,
        next_page: req.current_page,
        compact_profile: true,
    })
}

fn ws_step_navigation<'a>(
    policy: &WorkspaceProjectionCircuitPolicy,
    mut pipe: WorkspacePipe<'a>,
) -> Result<WorkspacePipe<'a>, String> {
    let nav = step_workspace_nav(
        &policy.nav,
        NavStepIn {
            current_page: pipe.req.current_page,
            event_code: pipe.req.nav_event,
            nav_seq: pipe.req.seq,
            panel_requests: [
                pipe.req.panel_facts[0],
                pipe.req.panel_facts[1],
                pipe.req.panel_facts[2],
                pipe.req.panel_facts[3],
            ],
            allow_nav: true,
        },
    )
    .map_err(String::from)?;
    pipe.next_page = nav.transition.next_state;
    Ok(pipe)
}

fn ws_resolve_profile<'a>(
    policy: &WorkspaceProjectionCircuitPolicy,
    mut pipe: WorkspacePipe<'a>,
) -> Result<WorkspacePipe<'a>, String> {
    let profile = resolve_layout_profile(
        &policy.layout,
        ProfileResolveIn {
            viewport_w: pipe.req.viewport_w,
            viewport_h: pipe.req.viewport_h,
            pane_source_w: pipe.req.viewport_w,
            pane_source_h: pipe.req.viewport_h,
            pane_index: u32::from(pipe.req.col),
            tap_x_bp: 5_000,
            tap_y_bp: 5_000,
        },
    );
    pipe.active_cols = profile.active_cols;
    pipe.compact_profile = profile.compact_profile;
    Ok(pipe)
}

fn ws_eval_lattice<'a>(
    policy: &WorkspaceProjectionCircuitPolicy,
    pipe: WorkspacePipe<'a>,
) -> Result<WorkspaceProjectionCircuitOut, String> {
    let cell = eval_preview_lattice_cell(
        &policy.lattice,
        LatticeCellIn {
            col: pipe.req.col,
            row: pipe.req.row,
            focus_col: pipe.req.focus_col,
            focus_row: pipe.req.focus_row,
            has_session: pipe.req.has_session,
            stale: pipe.req.stale,
            edge_tap: pipe.req.edge_tap,
        },
    )?;
    Ok(WorkspaceProjectionCircuitOut {
        active_cols: pipe.active_cols,
        active_panel: pipe.active_panel,
        next_page: pipe.next_page,
        next_focus_col: cell.next_focus_col,
        next_focus_row: cell.next_focus_row,
        glyph_mode: cell.glyph_mode,
        compact_profile: pipe.compact_profile,
        shift_focus_only: cell.shift_focus_only,
        open_session: cell.open_session,
    })
}

#[compile_chips(typed)]
pub fn shell_frame_circuit<'a>() -> impl CompositeChip<WorkspaceProjectionCircuitPolicy, &'a WorkspaceProjectionRequest, WorkspaceProjectionCircuitOut> {
    StaticChain::bind_chips(
        "l2.workspace_projection.shell_frame",
        "WorkspaceProjectionCircuitIn",
        "WorkspaceProjectionCircuitOut",
        [
            Chip::new("l0.flag_decide", "WorkspaceProjectionCircuitIn", "WsPanelPipe", Effect::Pure, ws_resolve_panel),
            Chip::new("l0.fsm_step", "WsPanelPipe", "WsNavPipe", Effect::Pure, ws_step_navigation),
            Chip::new("l0.rect_layout", "WsNavPipe", "WsProfilePipe", Effect::Pure, ws_resolve_profile),
            Chip::new("l0.snapshot_projection", "WsProfilePipe", "WorkspaceProjectionCircuitOut", Effect::Pure, ws_eval_lattice),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use zterm_v3_l1_workspace_projection::{
        NavEvent, WorkspacePage, LATTICE_GLYPH_STALE_PLUS, PANEL_OPEN_SEARCH,
    };

    #[test]
    fn projects_compact_shell_panel_and_stale_lattice_cell() {
        let policy = WorkspaceProjectionCircuitPolicy::default();
        let req = WorkspaceProjectionRequest {
            panel_facts: [false, true, true, false, false, false, false, false],
            seq: 1,
            viewport_w: 390,
            viewport_h: 844,
            current_page: WorkspacePage::Sessions as u16,
            nav_event: NavEvent::OpenAtlas as u16,
            col: 2,
            row: 1,
            focus_col: 0,
            focus_row: 0,
            has_session: true,
            stale: true,
            edge_tap: false,
        };
        let circuit = shell_frame_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert_eq!(out.active_panel, PANEL_OPEN_SEARCH);
        assert_eq!(out.next_page, WorkspacePage::Atlas as u16);
        assert!(out.compact_profile);
        assert_eq!(out.glyph_mode, LATTICE_GLYPH_STALE_PLUS);
        assert!(!out.open_session);
    }
}
