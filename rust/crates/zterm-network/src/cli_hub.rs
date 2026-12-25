// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI File Hub command, TTL, backend admission and option classification circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-hub-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use crate::endpoint_host::{is_tailscale_cgnat_ipv4, parse_rfc1918_ipv4};
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliHubColdPolicy;

pub const DEFAULT_CLI_HUB_COLD_POLICY: CliHubColdPolicy = CliHubColdPolicy;

fn decide_ordered<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::pla_ordered(rows, pred, |row| Ok(map(row))).map_err(|error| error.to_string())
}

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI Hub command dispatch
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubCommandDispatchRow {
    pub scope: String,
    #[serde(default)]
    pub subcommand: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubCommandDispatchInput {
    pub scope: String,
    #[serde(default)]
    pub subcommand: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubCommandDispatchRequest {
    #[serde(default)]
    pub table: Vec<CliHubCommandDispatchRow>,
    #[serde(default)]
    pub input: CliHubCommandDispatchInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubCommandDispatchOutput {
    pub action: String,
}

#[derive(Debug, Clone)]
struct CommandDispatchFacts {
    table: Vec<CliHubCommandDispatchRow>,
    scope: String,
    subcommand: String,
}

fn classify_command_dispatch(
    _: &CliHubColdPolicy,
    request: CliHubCommandDispatchRequest,
) -> Result<CommandDispatchFacts, String> {
    Ok(CommandDispatchFacts {
        table: request.table,
        scope: request.input.scope,
        subcommand: request.input.subcommand.unwrap_or_default().trim().to_string(),
    })
}

fn decide_command_dispatch(
    _: &CliHubColdPolicy,
    facts: CommandDispatchFacts,
) -> Result<CliHubCommandDispatchOutput, String> {
    decide_ordered(
        &facts.table,
        |row| {
            row.scope == facts.scope
                && lut::cell_eq(row.subcommand.as_deref(), facts.subcommand.as_str())
        },
        |row| CliHubCommandDispatchOutput {
            action: row.action.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_hub_command_dispatch_chips,
    CompositeChip< CliHubColdPolicy, CliHubCommandDispatchRequest, CliHubCommandDispatchOutput, >,
    StaticChain::bind_chips(
        "cli_hub.command_dispatch",
        "cli_hub_command_dispatch_facts",
        "cli_hub_command_dispatch_plan",
        [
            Chip::new(
                "classify_cli_hub_command_dispatch",
                "cli_hub_command_dispatch_facts",
                "classified_cli_hub_command_dispatch",
                Effect::Pure,
                classify_command_dispatch,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_cli_hub_command_dispatch",
                "cli_hub_command_dispatch_plan",
                Effect::Pure,
                decide_command_dispatch,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI Hub TTL parse
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubTtlPolicyRow {
    pub token_kind: String,
    pub mode: String,
    pub multiplier_ms: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubTtlParseInput {
    #[serde(default)]
    pub raw: Option<String>,
    #[serde(default)]
    pub default_unit_ms: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubTtlParseRequest {
    #[serde(default)]
    pub table: Vec<CliHubTtlPolicyRow>,
    #[serde(default)]
    pub input: CliHubTtlParseInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubTtlParseOutput {
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttl_ms: Option<f64>,
}

#[derive(Debug, Clone)]
struct TtlParseFacts {
    table: Vec<CliHubTtlPolicyRow>,
    token_kind: String,
    numeric_value: f64,
}

const TTL_UNITS: &[(&str, u64)] = &[
    ("ms", 1),
    ("s", 1_000),
    ("m", 60_000),
    ("h", 3_600_000),
    ("d", 86_400_000),
];

fn parse_ttl_duration(trimmed: &str) -> Option<(String, f64)> {
    let (unit, unit_ms) = TTL_UNITS.iter().find_map(|(unit, unit_ms)| {
        trimmed.strip_suffix(unit).map(|_| (*unit, *unit_ms))
    })?;
    let total_ms = pipeline_runtime::operators::parse_gate::parse_duration_ms(trimmed, 0).ok()?;
    Some((unit.to_string(), total_ms as f64 / unit_ms as f64))
}

fn parse_ttl_bare_duration(trimmed: &str, default_unit_ms: u64) -> Option<(String, f64)> {
    let unit = lut::lookup_key(TTL_UNITS, &default_unit_ms)
        .ok()
        .flatten()
        .copied()?;
    let unit_ms = default_unit_ms;
    let total_ms = pipeline_runtime::operators::parse_gate::parse_duration_ms(
        trimmed,
        default_unit_ms,
    )
    .ok()?;
    Some((unit.to_string(), total_ms as f64 / unit_ms as f64))
}

fn classify_ttl_parse(
    _: &CliHubColdPolicy,
    request: CliHubTtlParseRequest,
) -> Result<TtlParseFacts, String> {
    let trimmed = request.input.raw.unwrap_or_default().trim().to_ascii_lowercase();
    let empty = trimmed.is_empty();
    let unlimited = ["0", "none", "never"].contains(&trimmed.as_str());
    let explicit_duration = parse_ttl_duration(&trimmed);
    let default_unit_ms = request.input.default_unit_ms.unwrap_or(0);
    let duration = mux::mux_opt_lazy(
        explicit_duration,
        |value| Some(value),
        || parse_ttl_bare_duration(&trimmed, default_unit_ms),
    );
    let token_kind = empty
        .then_some("empty".to_string())
        .or(unlimited.then_some("unlimited".to_string()))
        .or(duration.as_ref().map(|(kind, _)| kind.clone()))
        .unwrap_or("invalid".to_string());
    let numeric_value = empty
        .then_some(1.0)
        .or(unlimited.then_some(0.0))
        .or(duration.as_ref().map(|(_, value)| *value))
        .unwrap_or(0.0);
    Ok(TtlParseFacts {
        table: request.table,
        token_kind,
        numeric_value,
    })
}

fn decide_ttl_parse(
    _: &CliHubColdPolicy,
    facts: TtlParseFacts,
) -> Result<CliHubTtlParseOutput, String> {
    decide_unique(
        &facts.table,
        |row| row.token_kind == facts.token_kind,
        |row| {
            let emits_ttl = row.mode == "default" || row.mode == "duration";
            CliHubTtlParseOutput {
                mode: row.mode.clone(),
                ttl_ms: mux::mux2_lazy(emits_ttl, (), |_| Some( facts.numeric_value * row.multiplier_ms), |_| None),
            }
        },
    )
}

zterm_chips_typed!(
    pub cli_hub_ttl_parse_chips,
    CompositeChip< CliHubColdPolicy, CliHubTtlParseRequest, CliHubTtlParseOutput, >,
    StaticChain::bind_chips(
        "cli_hub.ttl_parse",
        "cli_hub_ttl_parse_facts",
        "cli_hub_ttl_parse_plan",
        [
            Chip::new(
                "classify_cli_hub_ttl_token",
                "cli_hub_ttl_parse_facts",
                "classified_cli_hub_ttl_facts",
                Effect::Pure,
                classify_ttl_parse,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_cli_hub_ttl_facts",
                "cli_hub_ttl_parse_plan",
                Effect::Pure,
                decide_ttl_parse,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI Hub storage backend admission
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubBackendAdmissionRow {
    pub use_explicit_override: bool,
    #[serde(default)]
    pub use_accessible_local_mount: Option<bool>,
    #[serde(default)]
    pub is_unconfigured: Option<bool>,
    #[serde(default)]
    pub has_account: Option<bool>,
    #[serde(default)]
    pub server_connected: Option<bool>,
    #[serde(default)]
    pub has_effective_root: Option<bool>,
    pub decision: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubBackendAdmissionInput {
    pub selection: String,
    pub has_explicit_override: bool,
    pub has_accessible_local_mount: bool,
    pub has_requested_device_id: bool,
    pub candidate_has_local_mount_path: bool,
    pub has_target_device_id: bool,
    pub has_account: bool,
    pub server_connected: bool,
    pub has_effective_root: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubBackendAdmissionRequest {
    #[serde(default)]
    pub table: Vec<CliHubBackendAdmissionRow>,
    #[serde(default)]
    pub input: CliHubBackendAdmissionInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubBackendAdmissionOutput {
    pub decision: String,
}

#[derive(Debug, Clone)]
struct BackendAdmissionFacts {
    table: Vec<CliHubBackendAdmissionRow>,
    use_explicit_override: bool,
    use_accessible_local_mount: bool,
    is_unconfigured: bool,
    has_account: bool,
    server_connected: bool,
    has_effective_root: bool,
}

fn classify_backend_admission(
    _: &CliHubColdPolicy,
    request: CliHubBackendAdmissionRequest,
) -> Result<BackendAdmissionFacts, String> {
    let input = request.input;
    Ok(BackendAdmissionFacts {
        table: request.table,
        use_explicit_override: input.selection == "explicit-mount-override"
            && input.has_explicit_override,
        use_accessible_local_mount: input.has_accessible_local_mount
            && (!input.has_requested_device_id || input.candidate_has_local_mount_path),
        is_unconfigured: input.selection == "unconfigured" && !input.has_target_device_id,
        has_account: input.has_account,
        server_connected: input.server_connected,
        has_effective_root: input.has_effective_root,
    })
}

fn decide_backend_admission(
    _: &CliHubColdPolicy,
    facts: BackendAdmissionFacts,
) -> Result<CliHubBackendAdmissionOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.use_explicit_override == facts.use_explicit_override
                && lut::cell_eq(row.use_accessible_local_mount, facts.use_accessible_local_mount)
                && lut::cell_eq(row.is_unconfigured, facts.is_unconfigured)
                && lut::cell_eq(row.has_account, facts.has_account)
                && lut::cell_eq(row.server_connected, facts.server_connected)
                && lut::cell_eq(row.has_effective_root, facts.has_effective_root)
        },
        |row| CliHubBackendAdmissionOutput {
            decision: row.decision.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_hub_backend_admission_chips,
    CompositeChip< CliHubColdPolicy, CliHubBackendAdmissionRequest, CliHubBackendAdmissionOutput, >,
    StaticChain::bind_chips(
        "cli_hub.backend_admission",
        "cli_hub_backend_admission_facts",
        "cli_hub_backend_admission_plan",
        [
            Chip::new(
                "classify_cli_hub_backend_facts",
                "cli_hub_backend_admission_facts",
                "classified_cli_hub_backend_facts",
                Effect::Pure,
                classify_backend_admission,
            ),
            Chip::new(
                "l0.table_decide",
                "classified_cli_hub_backend_facts",
                "cli_hub_backend_admission_plan",
                Effect::Pure,
                decide_backend_admission,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI Hub option and direct path classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubOptionClassifyRow {
    pub domain: String,
    #[serde(default)]
    pub value: Option<String>,
    pub accepted: bool,
    pub normalized: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubOptionClassifyInput {
    pub domain: String,
    #[serde(default)]
    pub raw_value: Option<String>,
    #[serde(default)]
    pub endpoint_hosts: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubOptionClassifyRequest {
    #[serde(default)]
    pub table: Vec<CliHubOptionClassifyRow>,
    #[serde(default)]
    pub input: CliHubOptionClassifyInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliHubOptionClassifyOutput {
    pub accepted: bool,
    pub normalized: String,
}

#[derive(Debug, Clone)]
struct OptionClassifyFacts {
    table: Vec<CliHubOptionClassifyRow>,
    domain: String,
    value: String,
}

fn is_lan_host(host: &str) -> bool {
    parse_rfc1918_ipv4(host).is_some()
}

fn is_tailscale_host(host: &str) -> bool {
    is_tailscale_cgnat_ipv4(host)
}

fn direct_path_from_hosts(hosts: &[String]) -> String {
    let active = hosts.iter().filter(|host| !host.is_empty());
    mux::mux_opt_lazy(active
        .clone()
        .any(|host| is_lan_host(host))
        .then_some("lan".to_string()), |value| Some(value), || {
            active
                .clone()
                .any(|host| is_tailscale_host(host))
                .then_some("tailscale".to_string())
        })
        .unwrap_or("none".to_string())
}

fn classify_option_value(
    _: &CliHubColdPolicy,
    request: CliHubOptionClassifyRequest,
) -> Result<OptionClassifyFacts, String> {
    let input = request.input;
    let hosts = input.endpoint_hosts.unwrap_or_default();
    let value = mux::mux2_lazy((input.domain == "direct-path"), (), |_| direct_path_from_hosts(&hosts), |_| input.raw_value.unwrap_or_default().trim().to_string());
    Ok(OptionClassifyFacts {
        table: request.table,
        domain: input.domain,
        value,
    })
}

fn decide_option_value(
    _: &CliHubColdPolicy,
    facts: OptionClassifyFacts,
) -> Result<CliHubOptionClassifyOutput, String> {
    decide_ordered(
        &facts.table,
        |row| {
            row.domain == facts.domain
                && lut::cell_eq(row.value.as_deref(), facts.value.as_str())
        },
        |row| CliHubOptionClassifyOutput {
            accepted: row.accepted,
            normalized: row.normalized.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_hub_option_classify_chips,
    CompositeChip< CliHubColdPolicy, CliHubOptionClassifyRequest, CliHubOptionClassifyOutput, >,
    StaticChain::bind_chips(
        "cli_hub.option_classify",
        "cli_hub_option_classify_facts",
        "cli_hub_option_classify_plan",
        [
            Chip::new(
                "normalize_cli_hub_option_value",
                "cli_hub_option_classify_facts",
                "normalized_cli_hub_option_value",
                Effect::Pure,
                classify_option_value,
            ),
            Chip::new(
                "l0.table_decide",
                "normalized_cli_hub_option_value",
                "cli_hub_option_classify_plan",
                Effect::Pure,
                decide_option_value,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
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
}
