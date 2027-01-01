// @chip:circuit-pure
//! Top-level page navigation and mutually exclusive shell panel / PiP FSM
//! composed on `l0.fsm_step` and `l0.flag_decide`.

use pipeline_runtime::operators::{
    flag_lut::{FlagRow, ANY, IS, NOT},
    fsm::{EnabledOp, EnabledOpRow, TransitionRow},
    logic, mux,
};
use zterm_v3_l0::{
    flag_decide::{decide_flag_bus, FlagDecisionPolicy, FlagEvalIn, FlagEvalOut},
    fsm_step::{project_enabled_ops, step_fsm_port, FsmPolicyTable, FsmStepIn, FsmStepOut},
};

pub const L1_NAVIGATION_FSM_CHIP_ID: &str = "l1.workspace_projection.navigation_fsm";

pub const PANEL_CLOSE_ALL: u16 = 0;
pub const PANEL_OPEN_HUB: u16 = 1;
pub const PANEL_OPEN_SEARCH: u16 = 2;
pub const PANEL_OPEN_PIP: u16 = 3;
pub const PANEL_OPEN_COMMAND: u16 = 4;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspacePage {
    Sessions = 0,
    RemoteStage = 1,
    Deliveries = 2,
    Settings = 3,
    Atlas = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellPanelState {
    Closed = 0,
    HubDrawer = 1,
    QuickSearch = 2,
    FloatingPip = 3,
    CommandSheet = 4,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavEvent {
    OpenSessions = 0,
    OpenRemoteStage = 1,
    OpenDeliveries = 2,
    OpenSettings = 3,
    OpenAtlas = 4,
    ReturnHome = 5,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavOp {
    ViewSessions = 0,
    ToggleRemoteStage = 1,
    InspectDeliveries = 2,
    OpenAtlasGrid = 3,
}

// @table:transitions id=l1_workspace_projection.nav_transitions initial=0
pub const DEFAULT_NAV_TRANSITIONS: &[TransitionRow<u16, u16, u16>] = &[
    TransitionRow {
        from: WorkspacePage::Sessions as u16,
        on: NavEvent::OpenRemoteStage as u16,
        to: WorkspacePage::RemoteStage as u16,
        action: 11,
    },
    TransitionRow {
        from: WorkspacePage::Sessions as u16,
        on: NavEvent::OpenDeliveries as u16,
        to: WorkspacePage::Deliveries as u16,
        action: 12,
    },
    TransitionRow {
        from: WorkspacePage::Sessions as u16,
        on: NavEvent::OpenSettings as u16,
        to: WorkspacePage::Settings as u16,
        action: 13,
    },
    TransitionRow {
        from: WorkspacePage::Sessions as u16,
        on: NavEvent::OpenAtlas as u16,
        to: WorkspacePage::Atlas as u16,
        action: 14,
    },
    TransitionRow {
        from: WorkspacePage::RemoteStage as u16,
        on: NavEvent::ReturnHome as u16,
        to: WorkspacePage::Sessions as u16,
        action: 10,
    },
    TransitionRow {
        from: WorkspacePage::Deliveries as u16,
        on: NavEvent::ReturnHome as u16,
        to: WorkspacePage::Sessions as u16,
        action: 10,
    },
    TransitionRow {
        from: WorkspacePage::Settings as u16,
        on: NavEvent::ReturnHome as u16,
        to: WorkspacePage::Sessions as u16,
        action: 10,
    },
    TransitionRow {
        from: WorkspacePage::Atlas as u16,
        on: NavEvent::ReturnHome as u16,
        to: WorkspacePage::Sessions as u16,
        action: 10,
    },
    TransitionRow {
        from: WorkspacePage::Atlas as u16,
        on: NavEvent::OpenRemoteStage as u16,
        to: WorkspacePage::RemoteStage as u16,
        action: 11,
    },
];

// Enabled-operations projection paired with `l1_workspace_projection.nav_transitions`
// (typed `EnabledOpRow` table; schema requires `from`/`on`/`to` for transition parser).
pub const DEFAULT_NAV_OPS: &[EnabledOpRow<u16, u16>] = &[
    EnabledOpRow {
        op: NavOp::ViewSessions as u16,
        allowed_states: &[
            WorkspacePage::Sessions as u16,
            WorkspacePage::RemoteStage as u16,
            WorkspacePage::Deliveries as u16,
            WorkspacePage::Settings as u16,
            WorkspacePage::Atlas as u16,
        ],
        disabled_reason: "NAV_UNAVAILABLE",
    },
    EnabledOpRow {
        op: NavOp::ToggleRemoteStage as u16,
        allowed_states: &[WorkspacePage::Sessions as u16, WorkspacePage::Atlas as u16],
        disabled_reason: "REMOTE_STAGE_NAV_LOCKED",
    },
    EnabledOpRow {
        op: NavOp::InspectDeliveries as u16,
        allowed_states: &[WorkspacePage::Sessions as u16],
        disabled_reason: "RETURN_HOME_FOR_DELIVERIES",
    },
    EnabledOpRow {
        op: NavOp::OpenAtlasGrid as u16,
        allowed_states: &[WorkspacePage::Sessions as u16],
        disabled_reason: "RETURN_HOME_FOR_ATLAS",
    },
];

// @table:decisions id=l1_workspace_projection.panel_mutex hit=unique
// Wire order: [want_command, want_search, want_hub, want_pip, pip_permitted, reserved...]
pub const DEFAULT_PANEL_MUTEX_ROWS: &[FlagRow<u16, 8>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: PANEL_OPEN_COMMAND },
    FlagRow { when: [NOT, IS, ANY, ANY, ANY, ANY, ANY, ANY], out: PANEL_OPEN_SEARCH },
    FlagRow { when: [NOT, NOT, IS, ANY, ANY, ANY, ANY, ANY], out: PANEL_OPEN_HUB },
    FlagRow { when: [NOT, NOT, NOT, IS, IS, ANY, ANY, ANY], out: PANEL_OPEN_PIP },
    FlagRow { when: [NOT, NOT, NOT, IS, NOT, ANY, ANY, ANY], out: PANEL_CLOSE_ALL },
    FlagRow { when: [NOT, NOT, NOT, NOT, ANY, ANY, ANY, ANY], out: PANEL_CLOSE_ALL },
];

#[derive(Debug, Clone, Copy)]
pub struct NavigationPolicyTable<'a> {
    pub fsm: FsmPolicyTable<'a, u16, u16, u16, u16>,
    pub panel_gate: FlagDecisionPolicy<'a, u16, 8>,
    pub allow_pip_overlay: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NavStepIn {
    pub current_page: u16,
    pub event_code: u16,
    pub nav_seq: u64,
    pub panel_requests: [bool; 4],
    pub allow_nav: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NavStepOut {
    pub transition: FsmStepOut,
    pub active_panel: u16,
    pub pip_active: bool,
}

const _: () = assert!(core::mem::size_of::<NavStepIn>() <= 128);
const _: () = assert!(core::mem::size_of::<NavStepOut>() <= 128);

pub fn resolve_panel_exclusivity(
    policy: &NavigationPolicyTable<'_>,
    facts: [bool; 8],
    panel_token: u64,
) -> Result<FlagEvalOut, String> {
    decide_flag_bus(
        &policy.panel_gate,
        FlagEvalIn {
            facts,
            context_id: panel_token,
            mask_override: 0,
        },
    )
}

pub fn step_workspace_nav(
    policy: &NavigationPolicyTable<'_>,
    input: NavStepIn,
) -> Result<NavStepOut, &'static str> {
    let transition = step_fsm_port(
        &policy.fsm,
        FsmStepIn {
            current_state: input.current_page,
            event_code: input.event_code,
            seq: input.nav_seq,
            allow_step: input.allow_nav,
        },
    )?;
    let panel_facts = [
        input.panel_requests[0],
        input.panel_requests[1],
        input.panel_requests[2],
        input.panel_requests[3],
        policy.allow_pip_overlay,
        false,
        false,
        false,
    ];
    let panel = resolve_panel_exclusivity(policy, panel_facts, input.nav_seq)
        .map_err(|_| "PANEL_MUTEX_REJECTED")?;
    let active_panel = panel.verdict;
    let pip_active = logic::and(
        policy.allow_pip_overlay,
        mux::mux2(active_panel == PANEL_OPEN_PIP, true, false),
    );
    Ok(NavStepOut {
        transition,
        active_panel,
        pip_active,
    })
}

pub fn project_nav_enabled_ops(
    policy: &NavigationPolicyTable<'_>,
    page_state: u16,
) -> Vec<EnabledOp<u16>> {
    project_enabled_ops(&policy.fsm, &page_state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_policy() -> NavigationPolicyTable<'static> {
        NavigationPolicyTable {
            fsm: FsmPolicyTable {
                transitions: DEFAULT_NAV_TRANSITIONS,
                ops: DEFAULT_NAV_OPS,
                halt_state: u16::MAX,
                block_from_halt: true,
            },
            panel_gate: FlagDecisionPolicy {
                rows: DEFAULT_PANEL_MUTEX_ROWS,
                required_mask: 0,
                enforce_mask: false,
                deny_on_empty_mask: false,
            },
            allow_pip_overlay: true,
        }
    }

    #[test]
    fn navigation_and_mutually_exclusive_panels_converge() {
        let pol = base_policy();
        let out = step_workspace_nav(
            &pol,
            NavStepIn {
                current_page: WorkspacePage::Sessions as u16,
                event_code: NavEvent::OpenAtlas as u16,
                nav_seq: 1,
                panel_requests: [false, true, true, true],
                allow_nav: true,
            },
        )
        .unwrap();
        assert_eq!(out.transition.next_state, WorkspacePage::Atlas as u16);
        assert_eq!(out.active_panel, PANEL_OPEN_SEARCH);
        assert!(!out.pip_active);

        let pip = step_workspace_nav(
            &pol,
            NavStepIn {
                current_page: WorkspacePage::Atlas as u16,
                event_code: NavEvent::OpenRemoteStage as u16,
                nav_seq: 2,
                panel_requests: [false, false, false, true],
                allow_nav: true,
            },
        )
        .unwrap();
        assert_eq!(pip.transition.next_state, WorkspacePage::RemoteStage as u16);
        assert_eq!(pip.active_panel, PANEL_OPEN_PIP);
        assert!(pip.pip_active);

        let ops = project_nav_enabled_ops(&pol, WorkspacePage::RemoteStage as u16);
        assert!(!ops.iter().find(|o| o.op == NavOp::OpenAtlasGrid as u16).unwrap().enabled);
    }

    #[test]
    fn table_swap_mutates_panel_precedence_and_pip_policy() {
        const HUB_FIRST: &[FlagRow<u16, 8>] = &[
            FlagRow { when: [ANY, ANY, IS, ANY, ANY, ANY, ANY, ANY], out: PANEL_OPEN_HUB },
            FlagRow { when: [ANY, ANY, NOT, ANY, ANY, ANY, ANY, ANY], out: PANEL_CLOSE_ALL },
        ];
        let pol_a = base_policy();
        let pol_b = NavigationPolicyTable {
            panel_gate: FlagDecisionPolicy {
                rows: HUB_FIRST,
                ..pol_a.panel_gate
            },
            allow_pip_overlay: false,
            ..pol_a
        };
        let req = NavStepIn {
            current_page: WorkspacePage::Sessions as u16,
            event_code: NavEvent::OpenDeliveries as u16,
            nav_seq: 3,
            panel_requests: [true, true, true, true],
            allow_nav: true,
        };
        assert_eq!(step_workspace_nav(&pol_a, req).unwrap().active_panel, PANEL_OPEN_COMMAND);
        assert_eq!(step_workspace_nav(&pol_b, req).unwrap().active_panel, PANEL_OPEN_HUB);

        let pip_req = NavStepIn {
            panel_requests: [false, false, false, true],
            ..req
        };
        assert!(step_workspace_nav(&pol_a, pip_req).unwrap().pip_active);
        assert!(!step_workspace_nav(&pol_b, pip_req).unwrap().pip_active);
    }
}
