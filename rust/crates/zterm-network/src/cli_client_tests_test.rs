
    use super::*;

    #[test]
    fn normalizes_argv_and_uses_fallback() {
        let run = |policy: CliArgvNormalizePolicy, argv: Vec<&str>| {
            cli_argv_normalize_chips()
                .run(
                    &DEFAULT_CLI_CLIENT_COLD_POLICY,
                    CliArgvNormalizeRequest {
                        policy,
                        input: argv.into_iter().map(str::to_string).collect(),
                    },
                )
                .unwrap()
        };
        let default_policy = CliArgvNormalizePolicy {
            fallback_subcommand: "help".into(),
            strip_leading_blank_tokens: true,
        };
        let parsed = run(default_policy.clone(), vec!["connect", "--host", "127.0.0.1"]);
        assert_eq!(parsed.subcommand, "connect");
        assert_eq!(parsed.rest, vec!["--host", "127.0.0.1"]);
        let fallback = run(
            CliArgvNormalizePolicy {
                fallback_subcommand: "status".into(),
                strip_leading_blank_tokens: true,
            },
            vec![],
        );
        assert_eq!(fallback.subcommand, "status");
        let blanks = run(default_policy, vec!["  ", "config", ""]);
        assert_eq!(blanks.subcommand, "config");
        assert_eq!(blanks.rest, vec![""]);
    }

    fn auth_rows() -> Vec<CliAuthBootstrapRow> {
        vec![
            CliAuthBootstrapRow { mode: "auto".into(), has_stored_auth: Some(true), explicit_logout_observed: None, has_daemon_relay_credentials: None, action: "use-stored".into() },
            CliAuthBootstrapRow { mode: "auto".into(), has_stored_auth: Some(false), explicit_logout_observed: Some(true), has_daemon_relay_credentials: None, action: "missing-after-logout".into() },
            CliAuthBootstrapRow { mode: "auto".into(), has_stored_auth: Some(false), explicit_logout_observed: Some(false), has_daemon_relay_credentials: Some(true), action: "bootstrap-from-daemon".into() },
            CliAuthBootstrapRow { mode: "auto".into(), has_stored_auth: Some(false), explicit_logout_observed: Some(false), has_daemon_relay_credentials: Some(false), action: "require-login".into() },
            CliAuthBootstrapRow { mode: "from-daemon".into(), has_stored_auth: None, explicit_logout_observed: None, has_daemon_relay_credentials: Some(true), action: "bootstrap-from-daemon".into() },
            CliAuthBootstrapRow { mode: "from-daemon".into(), has_stored_auth: None, explicit_logout_observed: None, has_daemon_relay_credentials: Some(false), action: "reject-missing-daemon-relay".into() },
        ]
    }

    #[test]
    fn decides_auth_bootstrap_matrix() {
        let run = |mode: &str, has_stored_auth: bool, explicit_logout_observed: bool, has_daemon_relay_credentials: bool| {
            cli_auth_bootstrap_chips()
                .run(
                    &DEFAULT_CLI_CLIENT_COLD_POLICY,
                    CliAuthBootstrapRequest {
                        table: auth_rows(),
                        input: CliAuthBootstrapInput {
                            mode: mode.into(),
                            has_stored_auth,
                            explicit_logout_observed,
                            has_daemon_relay_credentials,
                        },
                    },
                )
                .unwrap()
                .action
        };
        assert_eq!(run("auto", true, false, false), "use-stored");
        assert_eq!(run("auto", false, true, false), "missing-after-logout");
        assert_eq!(run("auto", false, false, true), "bootstrap-from-daemon");
        assert_eq!(run("auto", false, false, false), "require-login");
        assert_eq!(run("from-daemon", false, false, true), "bootstrap-from-daemon");
        assert_eq!(run("from-daemon", false, false, false), "reject-missing-daemon-relay");
    }

    fn exec_rows() -> Vec<CliExecSessionSelectRow> {
        let row = |target_kind: &str,
                   explicit_match_bucket: Option<&str>,
                   has_bound_exact_match: Option<bool>,
                   bound_name_match_bucket: Option<&str>,
                   catalog_bucket: Option<&str>,
                   has_main_session: Option<bool>,
                   action: &str| CliExecSessionSelectRow {
            target_kind: target_kind.into(),
            explicit_match_bucket: explicit_match_bucket.map(str::to_string),
            has_bound_exact_match,
            bound_name_match_bucket: bound_name_match_bucket.map(str::to_string),
            catalog_bucket: catalog_bucket.map(str::to_string),
            has_main_session,
            action: action.into(),
        };
        vec![
            row("explicit-session", Some("unique"), None, None, None, None, "use-matched-explicit"),
            row("explicit-session", Some("multiple"), None, None, None, None, "reject-explicit-ambiguous"),
            row("explicit-session", Some("none"), None, None, None, None, "create-explicit-session"),
            row("bound-slot", None, Some(true), None, None, None, "use-bound-exact"),
            row("bound-slot", None, Some(false), Some("unique"), None, None, "rebind-bound-by-name"),
            row("bound-slot", None, Some(false), Some("multiple"), None, None, "reject-multiple-ambiguous"),
            row("bound-slot", None, Some(false), Some("none"), None, None, "create-bound-session"),
            row("device-default", None, None, None, Some("empty"), None, "create-main"),
            row("device-default", None, None, None, Some("single"), None, "use-single"),
            row("device-default", None, None, None, Some("multiple"), Some(true), "use-main"),
            row("device-default", None, None, None, Some("multiple"), Some(false), "reject-multiple-ambiguous"),
        ]
    }

    #[test]
    fn decides_exec_session_selection() {
        let run = |target_kind: &str,
                   explicit_match_count: u64,
                   has_bound_exact_match: bool,
                   bound_name_match_count: u64,
                   session_count: u64,
                   has_main_session: bool| {
            cli_exec_session_select_chips()
                .run(
                    &DEFAULT_CLI_CLIENT_COLD_POLICY,
                    CliExecSessionSelectRequest {
                        table: exec_rows(),
                        input: CliExecSessionSelectInput {
                            target_kind: target_kind.into(),
                            explicit_match_count,
                            has_bound_exact_match,
                            bound_name_match_count,
                            session_count,
                            has_main_session,
                        },
                    },
                )
                .unwrap()
                .action
        };
        assert_eq!(run("explicit-session", 1, false, 0, 2, true), "use-matched-explicit");
        assert_eq!(run("explicit-session", 2, false, 0, 2, false), "reject-explicit-ambiguous");
        assert_eq!(run("explicit-session", 0, false, 0, 1, true), "create-explicit-session");
        assert_eq!(run("bound-slot", 0, true, 1, 2, true), "use-bound-exact");
        assert_eq!(run("bound-slot", 0, false, 1, 1, true), "rebind-bound-by-name");
        assert_eq!(run("bound-slot", 0, false, 2, 2, true), "reject-multiple-ambiguous");
        assert_eq!(run("device-default", 0, false, 0, 0, false), "create-main");
        assert_eq!(run("device-default", 0, false, 0, 1, false), "use-single");
        assert_eq!(run("device-default", 0, false, 0, 2, true), "use-main");
        assert_eq!(run("device-default", 0, false, 0, 2, false), "reject-multiple-ambiguous");
    }

