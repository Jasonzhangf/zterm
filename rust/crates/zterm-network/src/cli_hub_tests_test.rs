
    use super::*;

    fn dispatch_table() -> Vec<CliHubCommandDispatchRow> {
        vec![
            CliHubCommandDispatchRow { scope: "root".into(), subcommand: Some("".into()), action: "help".into() },
            CliHubCommandDispatchRow { scope: "root".into(), subcommand: Some("ls".into()), action: "list".into() },
            CliHubCommandDispatchRow { scope: "root".into(), subcommand: None, action: "unknown".into() },
        ]
    }

    #[test]
    fn dispatches_and_classifies_options() {
        let run = |subcommand: Option<&str>| {
            cli_hub_command_dispatch_chips()
                .run(
                    &DEFAULT_CLI_HUB_COLD_POLICY,
                    CliHubCommandDispatchRequest {
                        table: dispatch_table(),
                        input: CliHubCommandDispatchInput {
                            scope: "root".into(),
                            subcommand: subcommand.map(str::to_string),
                        },
                    },
                )
                .unwrap()
                .action
        };
        assert_eq!(run(Some(" ls ")), "list");
        assert_eq!(run(Some("bogus")), "unknown");
        assert_eq!(run(None), "help");

        let hosts = vec!["100.77.11.8".to_string(), "192.168.0.13".to_string()];
        let classified = cli_hub_option_classify_chips()
            .run(
                &DEFAULT_CLI_HUB_COLD_POLICY,
                CliHubOptionClassifyRequest {
                    table: vec![
                        CliHubOptionClassifyRow { domain: "direct-path".into(), value: Some("lan".into()), accepted: true, normalized: "lan".into() },
                        CliHubOptionClassifyRow { domain: "direct-path".into(), value: Some("tailscale".into()), accepted: true, normalized: "tailscale".into() },
                        CliHubOptionClassifyRow { domain: "direct-path".into(), value: Some("none".into()), accepted: true, normalized: "none".into() },
                    ],
                    input: CliHubOptionClassifyInput {
                        domain: "direct-path".into(),
                        raw_value: None,
                        endpoint_hosts: Some(hosts),
                    },
                },
            )
            .unwrap();
        assert_eq!(classified.normalized, "lan");
        let malformed = cli_hub_option_classify_chips()
            .run(
                &DEFAULT_CLI_HUB_COLD_POLICY,
                CliHubOptionClassifyRequest {
                    table: vec![
                        CliHubOptionClassifyRow { domain: "direct-path".into(), value: Some("lan".into()), accepted: true, normalized: "lan".into() },
                        CliHubOptionClassifyRow { domain: "direct-path".into(), value: Some("tailscale".into()), accepted: true, normalized: "tailscale".into() },
                        CliHubOptionClassifyRow { domain: "direct-path".into(), value: Some("none".into()), accepted: true, normalized: "none".into() },
                    ],
                    input: CliHubOptionClassifyInput {
                        domain: "direct-path".into(),
                        raw_value: None,
                        endpoint_hosts: Some(vec!["100.1.2.3".into(), "192.168.bad".into()]),
                    },
                },
            )
            .unwrap();
        assert_eq!(malformed.normalized, "none");
    }

    #[test]
    fn parses_ttl_and_admits_backend() {
        let ttl_table = vec![
            CliHubTtlPolicyRow { token_kind: "empty".into(), mode: "default".into(), multiplier_ms: 86_400_000.0 },
            CliHubTtlPolicyRow { token_kind: "unlimited".into(), mode: "unlimited".into(), multiplier_ms: 0.0 },
            CliHubTtlPolicyRow { token_kind: "ms".into(), mode: "duration".into(), multiplier_ms: 1.0 },
            CliHubTtlPolicyRow { token_kind: "s".into(), mode: "duration".into(), multiplier_ms: 1_000.0 },
            CliHubTtlPolicyRow { token_kind: "m".into(), mode: "duration".into(), multiplier_ms: 60_000.0 },
            CliHubTtlPolicyRow { token_kind: "invalid".into(), mode: "invalid".into(), multiplier_ms: 0.0 },
        ];
        let parse = |raw: Option<&str>, default_unit_ms: Option<u64>| {
            cli_hub_ttl_parse_chips()
                .run(
                    &DEFAULT_CLI_HUB_COLD_POLICY,
                    CliHubTtlParseRequest {
                        table: ttl_table.clone(),
                        input: CliHubTtlParseInput {
                            raw: raw.map(str::to_string),
                            default_unit_ms,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(parse(Some("15s"), None).ttl_ms, Some(15_000.0));
        assert_eq!(parse(Some("600ms"), None).ttl_ms, Some(600.0));
        assert_eq!(parse(Some("30"), Some(60_000)).ttl_ms, Some(1_800_000.0));
        assert_eq!(parse(Some("250"), Some(1)).ttl_ms, Some(250.0));
        assert_eq!(parse(Some("30"), None).mode, "invalid");
        assert_eq!(parse(Some(" NONE "), None).mode, "unlimited");
        assert_eq!(parse(Some("bad"), None).mode, "invalid");

        let admitted = cli_hub_backend_admission_chips()
            .run(
                &DEFAULT_CLI_HUB_COLD_POLICY,
                CliHubBackendAdmissionRequest {
                    table: vec![
                        CliHubBackendAdmissionRow {
                            use_explicit_override: false,
                            use_accessible_local_mount: None,
                            is_unconfigured: None,
                            has_account: Some(false),
                            server_connected: None,
                            has_effective_root: None,
                            decision: "reject-unauthenticated".into(),
                        },
                        CliHubBackendAdmissionRow {
                            use_explicit_override: false,
                            use_accessible_local_mount: None,
                            is_unconfigured: None,
                            has_account: Some(true),
                            server_connected: Some(true),
                            has_effective_root: Some(true),
                            decision: "remote-t2s".into(),
                        },
                    ],
                    input: CliHubBackendAdmissionInput {
                        selection: "account-default".into(),
                        has_explicit_override: false,
                        has_accessible_local_mount: false,
                        has_requested_device_id: false,
                        candidate_has_local_mount_path: false,
                        has_target_device_id: true,
                        has_account: false,
                        server_connected: true,
                        has_effective_root: true,
                    },
                },
            )
            .unwrap();
        assert_eq!(admitted.decision, "reject-unauthenticated");
    }

