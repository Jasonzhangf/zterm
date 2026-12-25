
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliDaemonManagementColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn public_manifest_and_payload_compat_select_table_rows() {
        let manifest = eval(
            &cli_daemon_management_public_manifest_chips(),
            CliDaemonPublicManifestRequest {
                table: vec![CliDaemonPublicManifestRow {
                    has_valid_package_identity_and_bins: true,
                    matches_requested_version: Some(false),
                    action: "reject-version-mismatch".into(),
                    error_code: Some("daemon_package_version_mismatch".into()),
                    ..Default::default()
                }],
                input: CliDaemonPublicManifestHotInput {
                    package_name_matches: true,
                    has_version_string: true,
                    has_zterm_daemon_bin: true,
                    has_wterm_bin: true,
                    requested_version: Some("0.9.0".into()),
                    manifest_version: Some("0.8.0".into()),
                    optional_payloads_match_expected_set: true,
                    all_optional_payloads_match_manifest_version: true,
                    runtime_dependency_count: 0,
                },
            },
        );
        assert_eq!(manifest.action, "reject-version-mismatch");

        let compat = eval(
            &cli_daemon_management_payload_compat_chips(),
            CliDaemonPayloadCompatRequest {
                table: vec![CliDaemonPayloadCompatRow {
                    payload_identity_matches: true,
                    has_payload_manifest: Some(true),
                    manifest_schema_and_identity_valid: Some(true),
                    platform_matches: Some(true),
                    node_version_satisfied: Some(true),
                    node_abi_matches: Some(false),
                    action: "reject-node-abi-mismatch".into(),
                    error_code: Some("daemon_node_abi_mismatch".into()),
                    ..Default::default()
                }],
                input: CliDaemonPayloadCompatHotInput {
                    payload_identity_matches: true,
                    has_payload_manifest: true,
                    schema_version: Some(1),
                    manifest_name_matches_payload: true,
                    manifest_version_matches_public: true,
                    manifest_os_matches_host: true,
                    manifest_arch_matches_host: true,
                    node_version_satisfied: true,
                    manifest_node_abi: Some("127".into()),
                    host_node_abi: "131".into(),
                    has_missing_component: false,
                },
            },
        );
        assert_eq!(compat.action, "reject-node-abi-mismatch");
    }

    #[test]
    fn native_probe_and_readonly_preflight_route_by_facts() {
        let probe = eval(
            &cli_daemon_management_native_probe_chips(),
            CliDaemonNativeProbeRequest {
                table: vec![CliDaemonNativeProbeRow {
                    native_modules_loaded: true,
                    is_darwin_platform: Some(true),
                    helper_probe_succeeded: Some(false),
                    is_screen_recording_permission_exit: Some(true),
                    action: "accept-darwin-permission-denied".into(),
                    ..Default::default()
                }],
                input: CliDaemonNativeProbeHotInput {
                    native_modules_loaded: true,
                    platform: "darwin".into(),
                    helper_probe_succeeded: false,
                    helper_exit_code: Some(5),
                    helper_output_mentions_screen_recording: true,
                },
            },
        );
        assert_eq!(probe.action, "accept-darwin-permission-denied");

        let preflight = eval(
            &cli_daemon_management_readonly_preflight_chips(),
            CliDaemonReadOnlyPreflightRequest {
                table: vec![CliDaemonReadOnlyPreflightRow {
                    phase: "migration".into(),
                    has_zterm_home: Some(false),
                    has_legacy_wterm_home: Some(true),
                    has_entry_binary: None,
                    action: "require-legacy-migration".into(),
                    state: Some("legacy_migration_required".into()),
                    error_code: Some("legacy_migration_required".into()),
                }],
                input: CliDaemonReadOnlyPreflightHotInput {
                    phase: "migration".into(),
                    has_zterm_home: false,
                    has_legacy_wterm_home: true,
                    has_entry_binary: false,
                },
            },
        );
        assert_eq!(preflight.action, "require-legacy-migration");
        assert_eq!(preflight.state.as_deref(), Some("legacy_migration_required"));
    }

