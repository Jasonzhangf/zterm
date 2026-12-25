
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliTerminalSessionColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_TERMINAL_SESSION_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    fn local_table() -> Vec<CliSessionLocalCommandRouteRow> {
        vec![
            CliSessionLocalCommandRouteRow {
                command_key: "close".into(),
                action: "request-normal-cleanup".into(),
                delta: 0,
            },
            CliSessionLocalCommandRouteRow {
                command_key: "page-up".into(),
                action: "scroll-pages".into(),
                delta: -1,
            },
            CliSessionLocalCommandRouteRow {
                command_key: "follow".into(),
                action: "follow-tail".into(),
                delta: 0,
            },
        ]
    }

    #[test]
    fn local_command_routes_known_and_default_follow() {
        let out = eval(
            &cli_terminal_session_local_command_chips(),
            CliSessionLocalCommandRouteRequest {
                table: local_table(),
                input: CliSessionLocalCommandRouteHotInput {
                    command: " page-up ".into(),
                },
            },
        );
        assert_eq!(out.action, "scroll-pages");
        assert_eq!(out.delta, -1);

        let out = eval(
            &cli_terminal_session_local_command_chips(),
            CliSessionLocalCommandRouteRequest {
                table: local_table(),
                input: CliSessionLocalCommandRouteHotInput {
                    command: "bogus".into(),
                },
            },
        );
        assert_eq!(out.action, "follow-tail");
        assert_eq!(out.delta, 0);
    }

    #[test]
    fn connection_event_routes_and_matches_optional_cells() {
        let table = vec![
            CliSessionConnectionEventRow {
                cleanup_started: true,
                event_kind: None,
                eligible_for_current_session: None,
                action: "ignore-event".into(),
            },
            CliSessionConnectionEventRow {
                cleanup_started: false,
                event_kind: Some("channel-message".into()),
                eligible_for_current_session: Some(true),
                action: "forward-mirror-message".into(),
            },
        ];
        let out = eval(
            &cli_terminal_session_connection_event_chips(),
            CliSessionConnectionEventRequest {
                table,
                input: CliSessionConnectionEventHotInput {
                    cleanup_started: false,
                    event_type: "channel-message".into(),
                    matches_binding_session_and_stable_id: false,
                    has_opened_channel_id: true,
                    matches_opened_channel_id: true,
                    is_input_ack_channel_message: false,
                    has_reliable_queue: true,
                },
            },
        );
        assert_eq!(out, "forward-mirror-message");
    }

    #[test]
    fn terminal_exit_synthesizes_messages_and_exit_code() {
        let table = vec![
            CliSessionTerminalExitRow {
                input_failure_kind: "uncertain".into(),
                cleanup_failed: None,
                force_non_zero_exit: true,
                message_source: "uncertain-input-failure".into(),
            },
            CliSessionTerminalExitRow {
                input_failure_kind: "none".into(),
                cleanup_failed: Some(false),
                force_non_zero_exit: false,
                message_source: "terminal-failure-only".into(),
            },
        ];
        let out = eval(
            &cli_terminal_session_exit_synthesis_chips(),
            CliSessionTerminalExitRequest {
                table,
                input: CliSessionTerminalExitHotInput {
                    terminal_exit_code: Some(0),
                    input_failure_kind: Some("uncertain".into()),
                    input_failure_code: Some("input_drain_timeout".into()),
                    cleanup_failed: false,
                    ..Default::default()
                },
            },
        );
        assert_eq!(out.exit_code, 1);
        assert_eq!(
            out.message.as_deref(),
            Some("部分输入可能已被远端接受，结果未确认。已停止后续输入并断开。请检查远端状态后重连。原因：input_drain_timeout")
        );
    }

    #[test]
    fn stage_failure_routes_signal_and_missing_prefix() {
        let table = vec![CliSessionStageFailureRow {
            stage_key: "signal-sigint".into(),
            exit_code: 130,
            cleanup_kind: "signal".into(),
            message_prefix: None,
            include_safe_code: false,
        }];
        let out = eval(
            &cli_terminal_session_stage_failure_chips(),
            CliSessionStageFailureRequest {
                table,
                input: CliSessionStageFailureHotInput {
                    signal: Some("SIGINT".into()),
                    ..Default::default()
                },
            },
        );
        assert_eq!(out.exit_code, 130);
        assert_eq!(out.cleanup_kind, "signal");
        assert!(out.message.is_none());
    }

