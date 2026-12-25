
    use super::*;

    fn initial(now_ms: f64) -> TerminalFollowScrollMemory {
        TerminalFollowScrollMemory {
            state: STATE_FOLLOWING_BOTTOM.to_string(),
            render_bottom_index: 0.0,
            total_lines: 0.0,
            entered_state_at_ms: now_ms,
        }
    }

    fn run(
        memory: TerminalFollowScrollMemory,
        event: TerminalFollowScrollEventInput,
        now_ms: f64,
    ) -> TerminalFollowScrollTransitionOutcome {
        terminal_follow_scroll_transition_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollTransitionRequest {
                    memory,
                    event,
                    ctx: TerminalFollowScrollEvalContext { now_ms },
                },
            )
            .unwrap()
    }

    fn event(
        event_type: &str,
        render_bottom_index: Option<f64>,
        total_lines: Option<f64>,
        at_bottom: Option<bool>,
    ) -> TerminalFollowScrollEventInput {
        TerminalFollowScrollEventInput {
            event_type: event_type.to_string(),
            render_bottom_index,
            total_lines,
            at_bottom,
        }
    }

    #[test]
    fn enabled_ops_follow_reading_and_settle_guards() {
        let initial_memory = initial(100.0);
        let outcome = terminal_follow_scroll_enabled_ops_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollEnabledOpsRequest { memory: initial_memory },
            )
            .unwrap();
        let find = |ops: &TerminalFollowScrollEnabledOpsOutcome, op: &str| {
            ops.operations.iter().find(|entry| entry.op == op).unwrap().clone()
        };
        assert!(find(&outcome, "autoFollowOutput").enabled);
        assert_eq!(
            find(&outcome, "scrollToBottom").reason.as_deref(),
            Some("already following or settling (FOLLOWING_BOTTOM)")
        );

        let mut reading = initial(100.0);
        reading.state = STATE_USER_READING.to_string();
        let reading_ops = terminal_follow_scroll_enabled_ops_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollEnabledOpsRequest { memory: reading },
            )
            .unwrap();
        assert!(find(&reading_ops, "scrollToBottom").enabled);
        assert_eq!(
            find(&reading_ops, "autoFollowOutput").reason.as_deref(),
            Some("auto-follow paused in USER_READING")
        );

        let mut settling = initial(100.0);
        settling.state = STATE_LAYOUT_SETTLING.to_string();
        let settling_ops = terminal_follow_scroll_enabled_ops_chips()
            .run(
                &DEFAULT_TERMINAL_FOLLOW_SCROLL_COLD_POLICY,
                TerminalFollowScrollEnabledOpsRequest { memory: settling },
            )
            .unwrap();
        assert_eq!(
            find(&settling_ops, "enterReading").reason.as_deref(),
            Some("scroll locked in LAYOUT_SETTLING")
        );
        assert_eq!(
            find(&settling_ops, "beginLayoutSettle").reason.as_deref(),
            Some("already settling")
        );
    }

    #[test]
    fn reading_output_does_not_yank_viewport_and_user_can_return_to_bottom() {
        let followed = run(initial(100.0), event("OUTPUT_APPENDED", None, Some(100.0), None), 200.0);
        assert_eq!(followed.memory.render_bottom_index, 100.0);
        assert_eq!(followed.memory.total_lines, 100.0);

        let reading = run(
            followed.memory.clone(),
            event("USER_SCROLL_UP", Some(60.0), Some(100.0), None),
            300.0,
        );
        assert_eq!(reading.memory.state, STATE_USER_READING);
        assert_eq!(reading.memory.render_bottom_index, 60.0);
        assert_eq!(reading.memory.entered_state_at_ms, 300.0);

        let output = run(
            reading.memory.clone(),
            event("OUTPUT_APPENDED", None, Some(120.0), None),
            400.0,
        );
        assert_eq!(output.memory.state, STATE_USER_READING);
        assert_eq!(output.memory.render_bottom_index, 60.0);
        assert_eq!(output.memory.total_lines, 120.0);
        assert_eq!(output.memory.entered_state_at_ms, 300.0);

        let bottom = run(
            output.memory.clone(),
            event("USER_SCROLL_TO_BOTTOM", None, Some(120.0), None),
            500.0,
        );
        assert_eq!(bottom.memory.state, STATE_FOLLOWING_BOTTOM);
        assert_eq!(bottom.memory.render_bottom_index, 120.0);
        assert_eq!(bottom.memory.entered_state_at_ms, 500.0);
    }

    #[test]
    fn programmatic_and_layout_settles_resolve_follow_or_reading_by_at_bottom() {
        let started = run(initial(100.0), event("PROGRAMMATIC_SCROLL_START", None, None, None), 200.0);
        assert_eq!(started.memory.state, STATE_PROGRAMMATIC_SCROLLING);
        assert_eq!(started.memory.render_bottom_index, 0.0);

        let ended_at_bottom = run(
            started.memory.clone(),
            event("PROGRAMMATIC_SCROLL_END", Some(50.0), Some(50.0), Some(true)),
            300.0,
        );
        assert_eq!(ended_at_bottom.memory.state, STATE_FOLLOWING_BOTTOM);
        assert_eq!(ended_at_bottom.memory.render_bottom_index, 50.0);

        let settling = run(
            ended_at_bottom.memory.clone(),
            event("LAYOUT_SETTLE_START", None, None, None),
            350.0,
        );
        assert_eq!(settling.memory.state, STATE_LAYOUT_SETTLING);

        let ended_reading = run(
            settling.memory.clone(),
            event("LAYOUT_SETTLE_END", Some(42.0), Some(60.0), Some(false)),
            400.0,
        );
        assert_eq!(ended_reading.memory.state, STATE_USER_READING);
        assert_eq!(ended_reading.memory.render_bottom_index, 42.0);
        assert_eq!(ended_reading.memory.total_lines, 60.0);

        let unknown = run(
            ended_reading.memory.clone(),
            event("UNKNOWN_SCROLL_EVENT", None, None, None),
            450.0,
        );
        assert_eq!(
            unknown.refused_reason.as_deref(),
            Some("event UNKNOWN_SCROLL_EVENT refused in state USER_READING")
        );
        assert_eq!(unknown.memory, ended_reading.memory);
    }

