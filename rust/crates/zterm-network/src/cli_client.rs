// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI client argv, auth bootstrap and exec session selection circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-command-chips.ts`,
//! `cli-auth-bootstrap-chips.ts`, and `cli-exec-session-chips.ts`.
//! Cold tables / policies flow through requests; production code is zero
//! handwritten `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliClientColdPolicy;

pub const DEFAULT_CLI_CLIENT_COLD_POLICY: CliClientColdPolicy = CliClientColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI argv normalize
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliArgvNormalizePolicy {
    pub fallback_subcommand: String,
    pub strip_leading_blank_tokens: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliArgvNormalizeRequest {
    #[serde(default)]
    pub policy: CliArgvNormalizePolicy,
    #[serde(default)]
    pub input: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedCliArgs {
    pub subcommand: String,
    pub rest: Vec<String>,
}

#[derive(Debug, Clone)]
struct ArgvTokensFacts {
    policy: CliArgvNormalizePolicy,
    tokens: Vec<String>,
}

fn strip_empty_tokens(
    _: &CliClientColdPolicy,
    request: CliArgvNormalizeRequest,
) -> Result<ArgvTokensFacts, String> {
    let tokens = request
        .input
        .into_iter()
        .enumerate()
        .filter(|(index, arg)| {
            !request.policy.strip_leading_blank_tokens || *index > 0 || !arg.trim().is_empty()
        })
        .map(|(_, arg)| arg)
        .collect();
    Ok(ArgvTokensFacts {
        policy: request.policy,
        tokens,
    })
}

fn extract_subcommand(
    _: &CliClientColdPolicy,
    facts: ArgvTokensFacts,
) -> Result<NormalizedCliArgs, String> {
    let subcommand = facts
        .tokens
        .first()
        .map(|token| token.trim())
        .filter(|token| !token.is_empty())
        .unwrap_or(facts.policy.fallback_subcommand.as_str())
        .to_string();
    let rest = facts.tokens.get(1..).unwrap_or(&[]).to_vec();
    Ok(NormalizedCliArgs { subcommand, rest })
}

zterm_chips_typed!(
    pub cli_argv_normalize_chips,
    CompositeChip< CliClientColdPolicy, CliArgvNormalizeRequest, NormalizedCliArgs, >,
    StaticChain::bind_chips(
        "cli.argv.normalize",
        "raw_argv",
        "normalized_args",
        [
            Chip::new(
                "strip_empty_tokens",
                "raw_argv",
                "tokens",
                Effect::Pure,
                strip_empty_tokens,
            ),
            Chip::new(
                "extract_subcommand",
                "tokens",
                "normalized_args",
                Effect::Pure,
                extract_subcommand,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI auth bootstrap
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAuthBootstrapRow {
    pub mode: String,
    #[serde(default)]
    pub has_stored_auth: Option<bool>,
    #[serde(default)]
    pub explicit_logout_observed: Option<bool>,
    #[serde(default)]
    pub has_daemon_relay_credentials: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAuthBootstrapInput {
    pub mode: String,
    pub has_stored_auth: bool,
    pub explicit_logout_observed: bool,
    pub has_daemon_relay_credentials: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAuthBootstrapRequest {
    #[serde(default)]
    pub table: Vec<CliAuthBootstrapRow>,
    #[serde(default)]
    pub input: CliAuthBootstrapInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAuthBootstrapOutput {
    pub action: String,
}

#[derive(Debug, Clone)]
struct AuthBootstrapFacts {
    table: Vec<CliAuthBootstrapRow>,
    mode: String,
    has_stored_auth: bool,
    explicit_logout_observed: bool,
    has_daemon_relay_credentials: bool,
}

fn classify_auth_bootstrap(
    _: &CliClientColdPolicy,
    request: CliAuthBootstrapRequest,
) -> Result<AuthBootstrapFacts, String> {
    Ok(AuthBootstrapFacts {
        table: request.table,
        mode: request.input.mode,
        has_stored_auth: request.input.has_stored_auth,
        explicit_logout_observed: request.input.explicit_logout_observed,
        has_daemon_relay_credentials: request.input.has_daemon_relay_credentials,
    })
}

fn decide_auth_bootstrap(
    _: &CliClientColdPolicy,
    facts: AuthBootstrapFacts,
) -> Result<CliAuthBootstrapOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.mode == facts.mode
                && lut::cell_eq(row.has_stored_auth, facts.has_stored_auth)
                && lut::cell_eq(row.explicit_logout_observed, facts.explicit_logout_observed)
                && lut::cell_eq(row.has_daemon_relay_credentials, facts.has_daemon_relay_credentials)
        },
        |row| CliAuthBootstrapOutput {
            action: row.action.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_auth_bootstrap_chips,
    CompositeChip< CliClientColdPolicy, CliAuthBootstrapRequest, CliAuthBootstrapOutput, >,
    StaticChain::bind_chips(
        "cli_auth.bootstrap",
        "cli_auth_bootstrap_facts",
        "cli_auth_bootstrap_plan",
        [
            Chip::new(
                "classify_cli_auth_bootstrap_facts",
                "cli_auth_bootstrap_facts",
                "normalized_cli_auth_bootstrap_facts",
                Effect::Pure,
                classify_auth_bootstrap,
            ),
            Chip::new(
                "decide_cli_auth_bootstrap_action",
                "normalized_cli_auth_bootstrap_facts",
                "cli_auth_bootstrap_plan",
                Effect::Pure,
                decide_auth_bootstrap,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI exec session selection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliExecSessionSelectRow {
    pub target_kind: String,
    #[serde(default)]
    pub explicit_match_bucket: Option<String>,
    #[serde(default)]
    pub has_bound_exact_match: Option<bool>,
    #[serde(default)]
    pub bound_name_match_bucket: Option<String>,
    #[serde(default)]
    pub catalog_bucket: Option<String>,
    #[serde(default)]
    pub has_main_session: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliExecSessionSelectInput {
    pub target_kind: String,
    pub explicit_match_count: u64,
    pub has_bound_exact_match: bool,
    pub bound_name_match_count: u64,
    pub session_count: u64,
    pub has_main_session: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliExecSessionSelectRequest {
    #[serde(default)]
    pub table: Vec<CliExecSessionSelectRow>,
    #[serde(default)]
    pub input: CliExecSessionSelectInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliExecSessionSelectOutput {
    pub action: String,
}

#[derive(Debug, Clone)]
struct ExecSessionFacts {
    table: Vec<CliExecSessionSelectRow>,
    target_kind: String,
    explicit_match_bucket: String,
    has_bound_exact_match: bool,
    bound_name_match_bucket: String,
    catalog_bucket: String,
    has_main_session: bool,
}

fn to_match_bucket(count: u64) -> String {
    (count == 1)
        .then_some("unique")
        .or((count > 1).then_some("multiple"))
        .unwrap_or("none")
        .to_string()
}

fn to_catalog_bucket(count: u64) -> String {
    (count == 0)
        .then_some("empty")
        .or((count == 1).then_some("single"))
        .unwrap_or("multiple")
        .to_string()
}

fn classify_exec_session_select(
    _: &CliClientColdPolicy,
    request: CliExecSessionSelectRequest,
) -> Result<ExecSessionFacts, String> {
    Ok(ExecSessionFacts {
        table: request.table,
        target_kind: request.input.target_kind,
        explicit_match_bucket: to_match_bucket(request.input.explicit_match_count),
        has_bound_exact_match: request.input.has_bound_exact_match,
        bound_name_match_bucket: to_match_bucket(request.input.bound_name_match_count),
        catalog_bucket: to_catalog_bucket(request.input.session_count),
        has_main_session: request.input.has_main_session,
    })
}

fn decide_exec_session_select(
    _: &CliClientColdPolicy,
    facts: ExecSessionFacts,
) -> Result<CliExecSessionSelectOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.target_kind == facts.target_kind
                && lut::cell_eq(row.explicit_match_bucket.as_deref(), facts.explicit_match_bucket.as_str())
                && lut::cell_eq(row.has_bound_exact_match, facts.has_bound_exact_match)
                && lut::cell_eq(row.bound_name_match_bucket.as_deref(), facts.bound_name_match_bucket.as_str())
                && lut::cell_eq(row.catalog_bucket.as_deref(), facts.catalog_bucket.as_str())
                && lut::cell_eq(row.has_main_session, facts.has_main_session)
        },
        |row| CliExecSessionSelectOutput {
            action: row.action.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_exec_session_select_chips,
    CompositeChip< CliClientColdPolicy, CliExecSessionSelectRequest, CliExecSessionSelectOutput, >,
    StaticChain::bind_chips(
        "cli_exec.session_select",
        "cli_exec_session_select_facts",
        "cli_exec_session_select_plan",
        [
            Chip::new(
                "classify_cli_exec_session_select_facts",
                "cli_exec_session_select_facts",
                "classified_cli_exec_session_select_facts",
                Effect::Pure,
                classify_exec_session_select,
            ),
            Chip::new(
                "decide_cli_exec_session_select_action",
                "classified_cli_exec_session_select_facts",
                "cli_exec_session_select_plan",
                Effect::Pure,
                decide_exec_session_select,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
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
}
