
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliSlotCliColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn binding_preflight_and_list_projection_match_cold_tables() {
        let table = vec![
            CliSlotBindingPreflightRow {
                stage: "directory-server".into(),
                exact_server_matched: Some(false),
                outcome: "reject-server-identity-changed".into(),
                error_code: Some("server_identity_changed".into()),
                ..Default::default()
            },
            CliSlotBindingPreflightRow {
                stage: "directory-server".into(),
                exact_server_matched: Some(true),
                outcome: "admit-stage".into(),
                error_code: None,
                ..Default::default()
            },
        ];
        let out = eval(
            &cli_slot_cli_binding_preflight_chips(),
            CliSlotBindingPreflightRequest {
                table,
                input: CliSlotBindingPreflightHotInput {
                    stage: "directory-server".into(),
                    has_complete_identity_strings: true,
                    backend_valid: true,
                    width_mode_valid: true,
                    has_stored_auth: true,
                    auth_matches_binding: true,
                    matching_device_count: 1,
                    daemon_host_matches: false,
                },
            },
        );
        assert_eq!(out.outcome, "reject-server-identity-changed");
        assert_eq!(out.error_code.as_deref(), Some("server_identity_changed"));

        let list_out = eval(
            &cli_slot_cli_list_projection_chips(),
            CliSlotListProjectionRequest {
                table: vec![CliSlotListProjectionRow {
                    has_directory: true,
                    slot_found_in_directory: Some(true),
                    has_daemon: Some(true),
                    daemon_connected: Some(false),
                    slot_row_mode: "directory-device".into(),
                    slot_status_label: Some("offline".into()),
                    daemon_badge: "daemon:offline".into(),
                }],
                input: CliSlotListProjectionHotInput {
                    has_directory: true,
                    slot_found_in_directory: true,
                    has_daemon: true,
                    daemon_connected: false,
                    client_connected: true,
                },
            },
        );
        assert_eq!(list_out.slot_row_mode, "directory-device");
        assert_eq!(list_out.slot_status_label.as_deref(), Some("offline"));
        assert_eq!(list_out.client_badge, "client:online");
    }

    #[test]
    fn sync_scope_and_set_preview_select_table_actions() {
        let sync_out = eval(
            &cli_slot_cli_sync_scope_chips(),
            CliSlotSyncScopeRequest {
                table: vec![CliSlotSyncScopeRow {
                    is_single_arg: true,
                    first_arg_is_all_flag: Some(true),
                    direction: Some("pull".into()),
                    has_zero_synced_count: Some(true),
                    scope_outcome: "all".into(),
                    message_template: "pull-all-empty".into(),
                    ..Default::default()
                }],
                input: CliSlotSyncScopeHotInput {
                    direction: "pull".into(),
                    arg_count: 1,
                    first_arg_is_all_flag: true,
                    parsed_slot_number: None,
                    synced_count: 0,
                },
            },
        );
        assert_eq!(sync_out.scope_outcome, "all");
        assert_eq!(sync_out.message_template, "pull-all-empty");

        let action = eval(
            &cli_slot_cli_set_and_preview_chips(),
            CliSlotSetAndPreviewRequest {
                table: vec![CliSlotSetAndPreviewRow {
                    mode: "preview-snapshot".into(),
                    snapshot_status: Some("unavailable".into()),
                    action: "print-preview-unavailable".into(),
                    ..Default::default()
                }],
                input: CliSlotSetAndPreviewHotInput {
                    mode: "preview-snapshot".into(),
                    has_valid_slot: true,
                    has_option_syntax_error: false,
                    width_mode_supported: true,
                    option_args_length: 0,
                    expected_option_args_length: 0,
                    snapshot_status: Some("unavailable".into()),
                },
            },
        );
        assert_eq!(action, "print-preview-unavailable");
    }

