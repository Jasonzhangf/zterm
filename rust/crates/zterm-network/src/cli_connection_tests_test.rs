
    use super::*;

    fn target_rows() -> Vec<CliTargetResponseDecisionRow> {
        vec![
            CliTargetResponseDecisionRow { is_server_error: true, is_catalog_sessions: None, is_snapshot_identity_mismatch: None, is_valid_snapshot_result: None, action: "reject-server-error".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(true), is_snapshot_identity_mismatch: None, is_valid_snapshot_result: None, action: "resolve-catalog-sessions".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(false), is_snapshot_identity_mismatch: Some(true), is_valid_snapshot_result: None, action: "reject-snapshot-identity-mismatch".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(false), is_snapshot_identity_mismatch: Some(false), is_valid_snapshot_result: Some(true), action: "resolve-snapshot-result".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(false), is_snapshot_identity_mismatch: Some(false), is_valid_snapshot_result: Some(false), action: "reject-protocol-mismatch".into() },
        ]
    }

    fn target_input(
        request_kind: &str,
        expected_stable_id: Option<&str>,
        expected_backend: Option<&str>,
        kind: &str,
        status: Option<&str>,
        stable_id: Option<&str>,
        backend: Option<&str>,
    ) -> CliTargetResponseInput {
        CliTargetResponseInput {
            request_kind: request_kind.into(),
            expected_stable_id: expected_stable_id.map(str::to_string),
            expected_backend: expected_backend.map(str::to_string),
            message: CliTargetServerMessageInput {
                kind: kind.into(),
                payload: Some(CliTargetSnapshotPayloadInput {
                    status: status.map(str::to_string),
                    stable_id: stable_id.map(str::to_string),
                    backend: backend.map(str::to_string),
                }),
            },
        }
    }

    #[test]
    fn settles_target_response_matrix() {
        let run = |input: CliTargetResponseInput| {
            cli_connection_target_response_settle_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliTargetResponseRequest {
                        table: target_rows(),
                        catalog_request_kinds: vec![
                            "list-sessions".into(),
                            "create-session".into(),
                            "rename-session".into(),
                            "kill-session".into(),
                        ],
                        input,
                    },
                )
                .unwrap()
        };
        assert_eq!(run(target_input("list-sessions", None, None, "error", None, None, None)), "reject-server-error");
        assert_eq!(run(target_input("list-sessions", None, None, "sessions", None, None, None)), "resolve-catalog-sessions");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "terminal-snapshot-result", Some("available"), Some("tmux:$9"), Some("tmux"))), "reject-snapshot-identity-mismatch");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "terminal-snapshot-result", Some("available"), Some("tmux:$1"), Some("tmux"))), "resolve-snapshot-result");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "terminal-snapshot-result", Some("failed"), None, None)), "resolve-snapshot-result");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "error", None, None, None)), "reject-server-error");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "sessions", None, None, None)), "reject-protocol-mismatch");
    }

    fn mux_rows() -> Vec<CliMuxReadyAdmissionRow> {
        vec![
            CliMuxReadyAdmissionRow { is_expected_attempt_state: false, is_host_identity_matched: None, action: "fail-unexpected-mux-ready".into() },
            CliMuxReadyAdmissionRow { is_expected_attempt_state: true, is_host_identity_matched: Some(false), action: "fail-daemon-binding-mismatch".into() },
            CliMuxReadyAdmissionRow { is_expected_attempt_state: true, is_host_identity_matched: Some(true), action: "confirm-and-commit-ready".into() },
        ]
    }

    #[test]
    fn decides_mux_ready_matrix() {
        let run = |attempt_id: i64, current_attempt_id: Option<i64>, ready_committed: bool, state: &str, hello: bool, actual: Option<&str>| {
            cli_connection_mux_ready_admission_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliMuxReadyAdmissionRequest {
                        table: mux_rows(),
                        input: CliMuxReadyAdmissionInput {
                            attempt_id,
                            current_attempt_id,
                            ready_committed,
                            state: state.into(),
                            hello_send_in_flight: hello,
                            expected_daemon_host_id: "host-alpha".into(),
                            actual_daemon_host_id: actual.map(str::to_string),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(2, Some(1), false, "awaiting-mux-ready", false, Some("host-alpha")), "fail-unexpected-mux-ready");
        assert_eq!(run(1, Some(1), true, "awaiting-mux-ready", false, Some("host-alpha")), "fail-unexpected-mux-ready");
        assert_eq!(run(1, Some(1), false, "ready", false, Some("host-alpha")), "fail-unexpected-mux-ready");
        assert_eq!(run(1, Some(1), false, "awaiting-mux-ready", false, Some("host-beta")), "fail-daemon-binding-mismatch");
        assert_eq!(run(1, Some(1), false, "awaiting-mux-ready", false, Some("host-alpha")), "confirm-and-commit-ready");
        assert_eq!(run(1, Some(1), false, "mux-hello", true, None), "confirm-and-commit-ready");
        assert_eq!(run(1, Some(1), false, "mux-hello", false, None), "fail-unexpected-mux-ready");
    }

    fn channel_rows() -> Vec<CliChannelOpenedAdmissionRow> {
        vec![
            CliChannelOpenedAdmissionRow { has_pending_open: false, identity_matches: None, action: "close-unexpected-channel".into() },
            CliChannelOpenedAdmissionRow { has_pending_open: true, identity_matches: Some(false), action: "reject-identity-mismatch".into() },
            CliChannelOpenedAdmissionRow { has_pending_open: true, identity_matches: Some(true), action: "admit-opened-channel".into() },
        ]
    }

    #[test]
    fn decides_channel_opened_matrix() {
        let run = |pending: bool, expected_name: Option<&str>, expected_id: Option<&str>, actual_name: &str, actual_id: Option<&str>| {
            cli_connection_channel_opened_admission_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliChannelOpenedAdmissionRequest {
                        table: channel_rows(),
                        input: CliChannelOpenedAdmissionInput {
                            has_pending_open: pending,
                            expected_session_name: expected_name.map(str::to_string),
                            expected_stable_id: expected_id.map(str::to_string),
                            actual_session_name: actual_name.into(),
                            actual_stable_id: actual_id.map(str::to_string),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false, Some("main"), Some("tmux:$1"), "main", Some("tmux:$1")), "close-unexpected-channel");
        assert_eq!(run(true, Some("main"), Some("tmux:$1"), "other", Some("tmux:$1")), "reject-identity-mismatch");
        assert_eq!(run(true, Some("main"), Some("tmux:$1"), "main", Some("tmux:$2")), "reject-identity-mismatch");
        assert_eq!(run(true, Some("main"), Some("tmux:$1"), "main", Some("tmux:$1")), "admit-opened-channel");
    }

    fn mux_error_rows() -> Vec<CliMuxErrorDispositionRow> {
        vec![
            CliMuxErrorDispositionRow { has_pending_channel_open: true, is_connection_ready: None, action: "reject-pending-channel-open".into() },
            CliMuxErrorDispositionRow { has_pending_channel_open: false, is_connection_ready: Some(false), action: "fail-initial-mux-attempt".into() },
            CliMuxErrorDispositionRow { has_pending_channel_open: false, is_connection_ready: Some(true), action: "fail-ready-connection".into() },
        ]
    }

    #[test]
    fn decides_mux_error_matrix() {
        let run = |pending: bool, state: &str| {
            cli_connection_mux_error_disposition_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliMuxErrorDispositionRequest {
                        table: mux_error_rows(),
                        input: CliMuxErrorDispositionInput {
                            has_pending_channel_open_for_id: pending,
                            state: state.into(),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, "ready"), "reject-pending-channel-open");
        assert_eq!(run(false, "awaiting-mux-ready"), "fail-initial-mux-attempt");
        assert_eq!(run(false, "ready"), "fail-ready-connection");
    }

