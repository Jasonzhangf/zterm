//! Pure native global hotkey & event-tap executor shell (`zterm-v3-exec-hotkey-tap`).
//!
//! Gates every captured hotkey action before dispatch:
//! - Workspace navigation, mutually exclusive panel overlays, and PiP toggles delegate to
//!   `zterm_v3_l1_workspace_projection::{step_workspace_nav, resolve_panel_exclusivity}`.
//! - Remote control-frame hotkeys delegate to `zterm_v3_l1_transport_mux::route_mux_wire_frame`
//!   and fail closed when a packet does not belong to the control lane.

use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l0::{FlagDecisionPolicy, FsmPolicyTable, ProtocolFrameIn, ProtocolNegotiationTable};
use zterm_v3_l1_transport_mux::{
    route_mux_wire_frame, MuxFrameRouteOut, MuxWireLane, DEFAULT_MUX_PROTOCOL_POLICY,
};
use zterm_v3_l1_workspace_projection::{
    project_nav_enabled_ops, step_workspace_nav, NavEvent, NavStepIn, NavStepOut,
    NavigationPolicyTable, WorkspacePage, DEFAULT_NAV_OPS, DEFAULT_NAV_TRANSITIONS,
    DEFAULT_PANEL_MUTEX_ROWS,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum HotkeyExecError {
    #[error("navigation hotkey rejected: {0}")]
    NavigationRejected(&'static str),
    #[error("control hotkey rejected: {0}")]
    ControlRejected(&'static str),
    #[error("hotkey packet routed to non-control lane ({0:?})")]
    NonControlLane(MuxWireLane),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HotkeyDispatchReceipt {
    pub page_after: u16,
    pub active_panel: u16,
    pub pip_active: bool,
    pub seq: u64,
}

/// Dumb PEP OS hotkey tap shell enforcing workspace projection and mux lane gates.
pub struct HotkeyTapShell {
    nav_policy: NavigationPolicyTable<'static>,
    mux_policy: ProtocolNegotiationTable<'static, u16>,
    current_page: u16,
    nav_seq: u64,
}

impl Default for HotkeyTapShell {
    fn default() -> Self {
        Self::new(WorkspacePage::Sessions, true)
    }
}

impl HotkeyTapShell {
    pub fn new(initial_page: WorkspacePage, allow_pip_overlay: bool) -> Self {
        Self {
            nav_policy: NavigationPolicyTable {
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
                allow_pip_overlay,
            },
            mux_policy: DEFAULT_MUX_PROTOCOL_POLICY,
            current_page: initial_page as u16,
            nav_seq: 0,
        }
    }

    pub fn current_page(&self) -> u16 {
        self.current_page
    }

    pub fn dispatch_workspace_hotkey(
        &mut self,
        event: NavEvent,
        panel_requests: [bool; 4],
        allow_nav: bool,
    ) -> Result<HotkeyDispatchReceipt, HotkeyExecError> {
        let next_seq = self.nav_seq.saturating_add(1);
        let out: NavStepOut = step_workspace_nav(
            &self.nav_policy,
            NavStepIn {
                current_page: self.current_page,
                event_code: event as u16,
                nav_seq: next_seq,
                panel_requests,
                allow_nav,
            },
        )
        .map_err(HotkeyExecError::NavigationRejected)?;

        self.current_page = out.transition.next_state;
        self.nav_seq = out.transition.seq;
        Ok(HotkeyDispatchReceipt {
            page_after: self.current_page,
            active_panel: out.active_panel,
            pip_active: out.pip_active,
            seq: self.nav_seq,
        })
    }

    pub fn enabled_op_count(&self) -> usize {
        project_nav_enabled_ops(&self.nav_policy, self.current_page)
            .into_iter()
            .filter(|op| op.enabled)
            .count()
    }

    pub fn dispatch_control_hotkey(
        &self,
        frame: &[u8],
        version_text: &str,
    ) -> Result<MuxFrameRouteOut, HotkeyExecError> {
        let routed = route_mux_wire_frame(
            &self.mux_policy,
            ProtocolFrameIn {
                frame,
                version_text,
                payload_offset: 4,
                payload_len: frame.len().saturating_sub(4),
            },
        )
        .map_err(HotkeyExecError::ControlRejected)?;

        if !routed.is_control_plane {
            return Err(HotkeyExecError::NonControlLane(routed.lane));
        }
        Ok(routed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zterm_v3_l1_workspace_projection::{PANEL_OPEN_PIP, PANEL_OPEN_SEARCH};

    #[test]
    fn gates_workspace_hotkeys_through_projection_and_control_lane_through_mux() {
        let mut tap = HotkeyTapShell::default();
        let receipt = tap
            .dispatch_workspace_hotkey(NavEvent::OpenAtlas, [false, true, true, false], true)
            .unwrap();
        assert_eq!(receipt.page_after, WorkspacePage::Atlas as u16);
        assert_eq!(receipt.active_panel, PANEL_OPEN_SEARCH);
        assert!(!receipt.pip_active);
        assert!(tap.enabled_op_count() >= 1);

        let pip = tap
            .dispatch_workspace_hotkey(NavEvent::OpenRemoteStage, [false, false, false, true], true)
            .unwrap();
        assert_eq!(pip.active_panel, PANEL_OPEN_PIP);
        assert!(pip.pip_active);

        let ctrl = tap
            .dispatch_control_hotkey(b"ZTV3mux-target-message:toggle", "v3.0.0")
            .unwrap();
        assert_eq!(ctrl.lane, MuxWireLane::ControlTarget);
        assert!(ctrl.is_control_plane);

        let data_rejected = tap.dispatch_control_hotkey(b"ZTV3mux-channel-binary:raw", "v3.0.0");
        assert_eq!(
            data_rejected.unwrap_err(),
            HotkeyExecError::NonControlLane(MuxWireLane::BinaryData)
        );
    }
}
