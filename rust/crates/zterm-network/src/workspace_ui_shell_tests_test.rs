
    use super::*;

    fn initial(now_ms: f64) -> WorkspaceUiShellMemory {
        WorkspaceUiShellMemory {
            state: STATE_NONE.to_string(),
            active_panel: STATE_NONE.to_string(),
            previous_panel: STATE_NONE.to_string(),
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: WorkspaceUiShellMemory,
        event: WorkspaceUiShellEventInput,
        now_ms: f64,
    ) -> WorkspaceUiShellTransitionOutcome {
        workspace_ui_shell_transition_chips()
            .run(
                &DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
                WorkspaceUiShellTransitionRequest {
                    memory,
                    event,
                    ctx: WorkspaceUiShellEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str, panel: Option<&str>) -> WorkspaceUiShellEventInput {
        WorkspaceUiShellEventInput {
            event_type: event_type.to_string(),
            panel: panel.map(str::to_string),
        }
    }

    #[test]
    fn enabled_ops_reflect_open_panel_and_pip_locks() {
        let initial_memory = initial(100.0);
        let outcome = workspace_ui_shell_enabled_ops_chips()
            .run(
                &DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
                WorkspaceUiShellEnabledOpsRequest { memory: initial_memory },
            )
            .unwrap();
        let find = |ops: &WorkspaceUiShellEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&outcome, "openPanel").enabled);
        assert_eq!(find(&outcome, "closePanel").reason.as_deref(), Some("no open panel"));
        assert_eq!(find(&outcome, "exitPip").reason.as_deref(), Some("not in PiP"));

        let mut pip = initial(100.0);
        pip.state = STATE_PIP_COMPACT.to_string();
        pip.active_panel = STATE_PIP_COMPACT.to_string();
        let pip_ops = workspace_ui_shell_enabled_ops_chips()
            .run(
                &DEFAULT_WORKSPACE_UI_SHELL_COLD_POLICY,
                WorkspaceUiShellEnabledOpsRequest { memory: pip },
            )
            .unwrap();
        assert_eq!(find(&pip_ops, "openPanel").reason.as_deref(), Some("panels disabled in PiP"));
        assert_eq!(find(&pip_ops, "enterPip").reason.as_deref(), Some("already in PiP"));
        assert!(find(&pip_ops, "exitPip").enabled);
    }

    #[test]
    fn panels_are_mutually_exclusive_and_pip_refuses_panel_intents() {
        let toggled = run(initial(100.0), event("TOGGLE_PANEL", Some("DIAGNOSTICS")), 200.0);
        assert_eq!(toggled.memory.state, "DIAGNOSTICS");
        assert_eq!(toggled.memory.active_panel, "DIAGNOSTICS");
        assert_eq!(toggled.memory.previous_panel, "NONE");

        let toggled_off = run(toggled.memory.clone(), event("TOGGLE_PANEL", Some("DIAGNOSTICS")), 250.0);
        assert_eq!(toggled_off.memory.state, "NONE");
        assert_eq!(toggled_off.memory.active_panel, "NONE");
        assert_eq!(toggled_off.memory.previous_panel, "DIAGNOSTICS");

        let opened = run(toggled.memory.clone(), event("OPEN_PANEL", Some("CONTROL_CENTER")), 300.0);
        assert_eq!(opened.memory.state, "CONTROL_CENTER");
        assert_eq!(opened.memory.active_panel, "CONTROL_CENTER");
        assert_eq!(opened.memory.previous_panel, "DIAGNOSTICS");

        let pip = run(opened.memory.clone(), event("ENTER_PIP", None), 400.0);
        assert_eq!(pip.memory.state, STATE_PIP_COMPACT);
        assert_eq!(pip.memory.active_panel, STATE_PIP_COMPACT);
        assert_eq!(pip.memory.previous_panel, "CONTROL_CENTER");

        let blocked = run(pip.memory.clone(), event("OPEN_PANEL", Some("NETWORK_HUD")), 450.0);
        assert_eq!(blocked.refused_reason.as_deref(), Some("cannot open panel in PiP"));
        assert_eq!(blocked.memory, pip.memory);

        let exited = run(pip.memory.clone(), event("EXIT_PIP", None), 500.0);
        assert_eq!(exited.memory.state, "NONE");
        assert_eq!(exited.memory.active_panel, "NONE");
        assert_eq!(exited.memory.previous_panel, STATE_PIP_COMPACT);
    }

    #[test]
    fn close_panel_and_invalid_pip_intents_refuse_without_mutation() {
        let initial_memory = initial(100.0);
        let refused_close = run(initial_memory.clone(), event("CLOSE_PANEL", None), 200.0);
        assert_eq!(refused_close.refused_reason.as_deref(), Some("no active panel to close"));
        assert_eq!(refused_close.memory, initial_memory);

        let refused_exit = run(initial_memory.clone(), event("EXIT_PIP", None), 300.0);
        assert_eq!(refused_exit.refused_reason.as_deref(), Some("not in PiP"));
        assert_eq!(refused_exit.memory, initial_memory);

        let mut pip = initial(100.0);
        pip.state = STATE_PIP_COMPACT.to_string();
        pip.active_panel = STATE_PIP_COMPACT.to_string();
        let refused_enter = run(pip.clone(), event("ENTER_PIP", None), 400.0);
        assert_eq!(refused_enter.refused_reason.as_deref(), Some("already in PiP"));
        assert_eq!(refused_enter.memory, pip);

        let unknown = run(initial_memory.clone(), event("UNKNOWN_EVENT", None), 500.0);
        assert_eq!(
            unknown.refused_reason.as_deref(),
            Some("event UNKNOWN_EVENT refused in state NONE")
        );
        assert_eq!(unknown.memory, initial_memory);
    }

