
    use super::*;

    fn initial(now_ms: f64) -> AppPageNavMemory {
        AppPageNavMemory {
            state: STATE_CONNECTIONS.to_string(),
            active_tui_session_id: None,
            active_stream_session_id: None,
            editing_host_id: None,
            previous_state: STATE_CONNECTIONS.to_string(),
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: AppPageNavMemory,
        event: AppPageNavEventInput,
        now_ms: f64,
    ) -> AppPageNavTransitionOutcome {
        app_page_nav_transition_chips()
            .run(
                &DEFAULT_APP_PAGE_NAV_COLD_POLICY,
                AppPageNavTransitionRequest {
                    memory,
                    event,
                    ctx: AppPageNavEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(event_type: &str) -> AppPageNavEventInput {
        AppPageNavEventInput {
            event_type: event_type.to_string(),
            session_id: None,
            stream_session_id: None,
            host_id: None,
            explicit_user_intent: None,
        }
    }

    #[test]
    fn enabled_ops_match_allowed_states_and_reasons() {
        let home = initial(100.0);
        let outcome = app_page_nav_enabled_ops_chips()
            .run(
                &DEFAULT_APP_PAGE_NAV_COLD_POLICY,
                AppPageNavEnabledOpsRequest { memory: home.clone() },
            )
            .unwrap();
        let find = |ops: &AppPageNavEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&outcome, "openStream").enabled);
        assert_eq!(find(&outcome, "closeStream").reason.as_deref(), Some("not in STREAM"));
        assert_eq!(find(&outcome, "backToHome").reason.as_deref(), Some("already on CONNECTIONS"));

        let mut stream = home;
        stream.state = STATE_STREAM.to_string();
        let stream_ops = app_page_nav_enabled_ops_chips()
            .run(
                &DEFAULT_APP_PAGE_NAV_COLD_POLICY,
                AppPageNavEnabledOpsRequest { memory: stream },
            )
            .unwrap();
        assert_eq!(
            find(&stream_ops, "openTuiSession").reason.as_deref(),
            Some("cannot open TUI directly from STREAM")
        );
        assert_eq!(
            find(&stream_ops, "openHostProps").reason.as_deref(),
            Some("host editor only opens from CONNECTIONS (STREAM)")
        );
        assert!(find(&stream_ops, "closeStream").enabled);
        assert!(find(&stream_ops, "switchToTui").enabled);
    }

    #[test]
    fn stream_launch_never_hijacks_tui_and_switch_requires_explicit_intent() {
        let mut open = event("OPEN_STREAM");
        open.stream_session_id = Some("stream-ctrl-1".to_string());
        let streamed = run(initial(100.0), open, 200.0);
        assert_eq!(streamed.refused_reason, None);
        assert_eq!(streamed.memory.state, STATE_STREAM);
        assert_eq!(streamed.memory.active_stream_session_id.as_deref(), Some("stream-ctrl-1"));
        assert_eq!(streamed.memory.active_tui_session_id, None);
        assert_eq!(streamed.memory.previous_state, STATE_CONNECTIONS);
        assert_eq!(streamed.memory.entered_state_at_ms, 200.0);

        let mut implicit = event("SWITCH_TO_TUI");
        implicit.session_id = Some("tui-1".to_string());
        implicit.explicit_user_intent = Some(false);
        let refused = run(streamed.memory.clone(), implicit, 300.0);
        assert_eq!(
            refused.refused_reason.as_deref(),
            Some("implicit switch from STREAM to TUI is forbidden")
        );
        assert_eq!(refused.memory, streamed.memory);

        let closed = run(streamed.memory.clone(), event("CLOSE_STREAM"), 400.0);
        assert_eq!(closed.memory.state, STATE_CONNECTIONS);
        assert_eq!(closed.memory.active_stream_session_id, None);
        assert_eq!(closed.memory.active_tui_session_id, None);

        let mut explicit = event("SWITCH_TO_TUI");
        explicit.session_id = Some("tui-1".to_string());
        explicit.explicit_user_intent = Some(true);
        let switched = run(streamed.memory.clone(), explicit, 500.0);
        assert_eq!(switched.memory.state, STATE_TERMINAL);
        assert_eq!(switched.memory.active_tui_session_id.as_deref(), Some("tui-1"));
        assert_eq!(switched.memory.active_stream_session_id, None);
        assert_eq!(switched.memory.previous_state, STATE_STREAM);
    }

    #[test]
    fn empty_ids_are_refused_and_back_home_preserves_expected_session_fields() {
        let open = event("OPEN_TUI_SESSION");
        let refused = run(initial(100.0), open, 200.0);
        assert_eq!(
            refused.refused_reason.as_deref(),
            Some("event OPEN_TUI_SESSION refused in state CONNECTIONS")
        );
        assert_eq!(refused.memory, initial(100.0));

        let mut terminal = initial(100.0);
        terminal.state = STATE_TERMINAL.to_string();
        terminal.active_tui_session_id = Some("tui-1".to_string());
        terminal.editing_host_id = Some("host-1".to_string());
        let home = run(terminal.clone(), event("BACK_TO_HOME"), 300.0);
        assert_eq!(home.memory.state, STATE_CONNECTIONS);
        assert_eq!(home.memory.active_tui_session_id.as_deref(), Some("tui-1"));
        assert_eq!(home.memory.editing_host_id, None);
        assert_eq!(home.memory.previous_state, STATE_TERMINAL);

        let mut stream = initial(100.0);
        stream.state = STATE_STREAM.to_string();
        stream.active_stream_session_id = Some("stream-1".to_string());
        stream.editing_host_id = Some("host-1".to_string());
        let home_from_stream = run(stream, event("BACK_TO_HOME"), 400.0);
        assert_eq!(home_from_stream.memory.state, STATE_CONNECTIONS);
        assert_eq!(home_from_stream.memory.active_stream_session_id, None);
        assert_eq!(home_from_stream.memory.editing_host_id, None);
    }

