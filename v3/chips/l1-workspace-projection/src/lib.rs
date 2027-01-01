// @chip:circuit-pure
//! L1 pure domain chips for top-level page navigation, mutually exclusive shell panels,
//! single cross-size layout profiles, decoupled `OPEN_TABS` / `SESSION_GROUPS` projection,
//! and coordinate-keyed preview lattice rules.
//!
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

pub mod lattice_projection;
pub mod layout_profile;
pub mod navigation_fsm;

pub use lattice_projection::{
    canonicalize_group_key, canonicalize_tab_key, eval_preview_lattice_cell,
    project_open_tabs, project_session_groups, LatticeCellIn, LatticeCellOut,
    LatticeProjectionPolicy, DEFAULT_LATTICE_FLAG_ROWS, DEFAULT_OPEN_TAB_ALIASES,
    DEFAULT_SESSION_GROUP_ALIASES, L1_LATTICE_PROJECTION_CHIP_ID, LATTICE_GLYPH_EMPTY,
    LATTICE_GLYPH_LIVE, LATTICE_GLYPH_STALE_PLUS,
};
pub use layout_profile::{
    resolve_layout_profile, LayoutProfilePolicy, ProfileResolveIn, ProfileResolveOut,
    DEFAULT_LAYOUT_PROFILE_POLICY, L1_LAYOUT_PROFILE_CHIP_ID,
};
pub use navigation_fsm::{
    project_nav_enabled_ops, resolve_panel_exclusivity, step_workspace_nav, NavEvent, NavOp,
    NavStepIn, NavStepOut, NavigationPolicyTable, ShellPanelState, WorkspacePage,
    DEFAULT_NAV_OPS, DEFAULT_NAV_TRANSITIONS, DEFAULT_PANEL_MUTEX_ROWS, L1_NAVIGATION_FSM_CHIP_ID,
    PANEL_CLOSE_ALL, PANEL_OPEN_COMMAND, PANEL_OPEN_HUB, PANEL_OPEN_PIP, PANEL_OPEN_SEARCH,
};
