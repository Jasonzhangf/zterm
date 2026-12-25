
    use super::*;

    fn server_rows() -> Vec<CliSlotServerMatchRow> {
        vec![
            CliSlotServerMatchRow { has_exact_id_match: true, has_exact_name_match: None, prefix_match_bucket: None, action: "select-exact-id".into(), error_code: None },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(true), prefix_match_bucket: None, action: "select-exact-name".into(), error_code: None },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(false), prefix_match_bucket: Some("unique".into()), action: "select-unique-prefix".into(), error_code: None },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(false), prefix_match_bucket: Some("multiple".into()), action: "reject-server-ambiguous".into(), error_code: Some("server_ambiguous".into()) },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(false), prefix_match_bucket: Some("none".into()), action: "reject-server-not-found".into(), error_code: Some("server_not_found".into()) },
        ]
    }

    #[test]
    fn decides_server_match_matrix() {
        let run = |id: i64, name: i64, count: i64, first: i64| {
            cli_slots_server_match_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotServerMatchRequest {
                        table: server_rows(),
                        input: CliSlotServerMatchHotInput {
                            exact_id_index: id,
                            exact_name_index: name,
                            prefix_match_count: count,
                            first_prefix_index: first,
                        },
                    },
                )
                .unwrap()
        };
        let exact_id = run(1, 2, 0, -1);
        assert_eq!(exact_id.action, "select-exact-id");
        assert_eq!(exact_id.selected_index, 1);
        let exact_name = run(-1, 2, 0, -1);
        assert_eq!(exact_name.action, "select-exact-name");
        assert_eq!(exact_name.selected_index, 2);
        let unique = run(-1, -1, 1, 3);
        assert_eq!(unique.action, "select-unique-prefix");
        assert_eq!(unique.selected_index, 3);
        let ambiguous = run(-1, -1, 2, 3);
        assert_eq!(ambiguous.action, "reject-server-ambiguous");
        assert_eq!(ambiguous.selected_index, -1);
        assert_eq!(ambiguous.error_code.as_deref(), Some("server_ambiguous"));
        let missing = run(-1, -1, 0, -1);
        assert_eq!(missing.action, "reject-server-not-found");
    }

    fn session_rows() -> Vec<CliSlotSessionMatchRow> {
        vec![
            CliSlotSessionMatchRow { catalog_empty_blocked: true, has_session_query: None, query_match_bucket: None, can_auto_pick_single_device_session: None, action: "reject-no-stable-sessions".into(), error_code: Some("stable_session_unavailable".into()) },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(true), query_match_bucket: Some("unique".into()), can_auto_pick_single_device_session: None, action: "select-query-match".into(), error_code: None },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(true), query_match_bucket: Some("multiple".into()), can_auto_pick_single_device_session: None, action: "reject-session-ambiguous".into(), error_code: Some("session_ambiguous".into()) },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(true), query_match_bucket: Some("none".into()), can_auto_pick_single_device_session: None, action: "reject-session-not-found".into(), error_code: Some("session_not_found".into()) },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(false), query_match_bucket: None, can_auto_pick_single_device_session: Some(true), action: "auto-select-first-session".into(), error_code: None },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(false), query_match_bucket: None, can_auto_pick_single_device_session: Some(false), action: "prompt-session-select".into(), error_code: None },
        ]
    }

    #[test]
    fn decides_session_match_matrix() {
        let run = |enforce: bool, available: i64, query: bool, count: i64, first: i64, device: bool| {
            cli_slots_session_match_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotSessionMatchRequest {
                        table: session_rows(),
                        input: CliSlotSessionMatchHotInput {
                            enforce_non_empty_catalog: enforce,
                            available_session_count: available,
                            has_session_query: query,
                            query_match_count: count,
                            first_matched_index: first,
                            has_device_flag: device,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, 0, false, 0, -1, false).action, "reject-no-stable-sessions");
        let query_match = run(true, 2, true, 1, 4, false);
        assert_eq!(query_match.action, "select-query-match");
        assert_eq!(query_match.selected_index, 4);
        assert_eq!(run(true, 2, true, 2, 4, false).action, "reject-session-ambiguous");
        assert_eq!(run(true, 2, true, 0, -1, false).action, "reject-session-not-found");
        let auto = run(true, 1, false, 0, -1, true);
        assert_eq!(auto.action, "auto-select-first-session");
        assert_eq!(auto.selected_index, 0);
        assert_eq!(run(true, 2, false, 0, -1, true).action, "prompt-session-select");
        assert_eq!(run(true, 1, false, 0, -1, false).action, "prompt-session-select");
    }

    fn preview_rows() -> Vec<CliSlotPreviewVerifyRow> {
        vec![
            CliSlotPreviewVerifyRow { is_failed_status: true, is_session_not_found_failure: Some(true), snapshot_identity_matches: None, action: "fail-preview-session-missing".into(), default_error_code: Some("session_not_found".into()) },
            CliSlotPreviewVerifyRow { is_failed_status: true, is_session_not_found_failure: Some(false), snapshot_identity_matches: None, action: "fail-preview-identity-changed".into(), default_error_code: Some("session_identity_changed".into()) },
            CliSlotPreviewVerifyRow { is_failed_status: false, is_session_not_found_failure: None, snapshot_identity_matches: Some(false), action: "fail-snapshot-identity-mismatch".into(), default_error_code: Some("snapshot_identity_mismatch".into()) },
            CliSlotPreviewVerifyRow { is_failed_status: false, is_session_not_found_failure: None, snapshot_identity_matches: Some(true), action: "render-verified-preview".into(), default_error_code: None },
        ]
    }

    #[test]
    fn decides_preview_verification_matrix() {
        let run = |status: &str, failure: Option<&str>, backend: Option<&str>, stable: Option<&str>| {
            cli_slots_preview_verify_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotPreviewVerifyRequest {
                        table: preview_rows(),
                        input: CliSlotPreviewVerifyHotInput {
                            preview_status: status.into(),
                            failure_code: failure.map(str::to_string),
                            preview_backend: backend.map(str::to_string),
                            expected_backend: "tmux".into(),
                            preview_stable_id: stable.map(str::to_string),
                            expected_stable_id: "stable-1".into(),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run("failed", Some("session_not_found"), None, None).error_code.as_deref(), Some("session_not_found"));
        let changed = run("failed", Some("custom_changed"), None, None);
        assert_eq!(changed.action, "fail-preview-identity-changed");
        assert_eq!(changed.error_code.as_deref(), Some("custom_changed"));
        let changed_default = run("failed", None, None, None);
        assert_eq!(changed_default.error_code.as_deref(), Some("session_identity_changed"));
        assert_eq!(run("available", None, Some("tmux"), Some("stable-2")).action, "fail-snapshot-identity-mismatch");
        assert_eq!(run("available", None, Some("tmux"), Some("stable-1")).action, "render-verified-preview");
    }

    fn mutation_rows() -> Vec<CliSlotMutationOutcomeRow> {
        vec![
            CliSlotMutationOutcomeRow { outcome_kind: "slot_missing".into(), action: "fail-slot-not-found".into(), stage: "rename".into(), error_code: Some("slot_not_found".into()) },
            CliSlotMutationOutcomeRow { outcome_kind: "slot_changed".into(), action: "fail-slot-changed".into(), stage: "save".into(), error_code: Some("slot_changed".into()) },
            CliSlotMutationOutcomeRow { outcome_kind: "committed".into(), action: "return-committed-binding".into(), stage: "save".into(), error_code: None },
        ]
    }

    #[test]
    fn decides_mutation_outcome_matrix() {
        let run = |kind: &str| {
            cli_slots_mutation_outcome_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotMutationOutcomeRequest {
                        table: mutation_rows(),
                        input: CliSlotMutationOutcomeHotInput { store_result_kind: kind.into() },
                    },
                )
                .unwrap()
        };
        assert_eq!(run("slot_missing").action, "fail-slot-not-found");
        assert_eq!(run("slot_changed").action, "fail-slot-changed");
        let committed = run("other");
        assert_eq!(committed.action, "return-committed-binding");
        assert_eq!(committed.error_code, None);
    }

