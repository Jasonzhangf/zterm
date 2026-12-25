// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI account-client slot error, HTTP routing and relay URL decision circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-account-client-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`. WHATWG URL parsing
//! and normalization stay in the TS host shell (same boundary as bridge endpoint).

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{lut, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliAccountClientColdPolicy;

pub const DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY: CliAccountClientColdPolicy =
    CliAccountClientColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI account slot server error envelope and HTTP status match
// ---------------------------------------------------------------------------

const KNOWN_SLOT_SERVER_ERROR_PAIRS: &[&str] = &[
    "invalid_request:400",
    "invalid_slot_config:400",
    "invalid_device_set:400",
    "auth_invalid:401",
    "device_cleanup_rejected:409",
    "request_too_large:413",
    "slot_config_unavailable:503",
    "persistence_failed:503",
];

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotServerErrorRow {
    pub envelope_eligible: bool,
    #[serde(default)]
    pub matched_pair_key: Option<String>,
    pub definitive_rejection: bool,
    #[serde(default)]
    pub resolved_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotServerErrorHotInput {
    pub is_json_content_type: bool,
    pub is_error_envelope: bool,
    #[serde(default)]
    pub raw_server_code: Option<String>,
    pub http_status: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotServerErrorRequest {
    #[serde(default)]
    pub table: Vec<CliAccountSlotServerErrorRow>,
    #[serde(default)]
    pub input: CliAccountSlotServerErrorHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotServerErrorOutput {
    pub definitive_rejection: bool,
    #[serde(default)]
    pub resolved_code: Option<String>,
}

#[derive(Debug, Clone)]
struct AccountSlotServerErrorFacts {
    table: Vec<CliAccountSlotServerErrorRow>,
    envelope_eligible: bool,
    matched_pair_key: String,
}

fn classify_account_slot_server_error(
    _: &CliAccountClientColdPolicy,
    request: CliAccountSlotServerErrorRequest,
) -> Result<AccountSlotServerErrorFacts, String> {
    let input = request.input;
    let raw_code = input.raw_server_code.unwrap_or_default();
    let envelope_eligible =
        input.is_json_content_type && input.is_error_envelope && !raw_code.is_empty();
    let candidate = mux::mux2_lazy(envelope_eligible, (), |_| Some( format!("{}:{}", raw_code, input.http_status)), |_| None)
        .unwrap_or_default();
    let matched_pair_key = mux::mux2_lazy(KNOWN_SLOT_SERVER_ERROR_PAIRS
        .contains(&candidate.as_str()), (), |_| candidate.clone(), |_| "unmatched".to_string());
    Ok(AccountSlotServerErrorFacts {
        table: request.table,
        envelope_eligible,
        matched_pair_key,
    })
}

fn decide_account_slot_server_error(
    _: &CliAccountClientColdPolicy,
    facts: AccountSlotServerErrorFacts,
) -> Result<CliAccountSlotServerErrorOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.envelope_eligible == facts.envelope_eligible
                && lut::cell_eq(row.matched_pair_key.as_deref(), facts.matched_pair_key.as_str())
        },
        |row| CliAccountSlotServerErrorOutput {
            definitive_rejection: row.definitive_rejection,
            resolved_code: row.resolved_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_account_client_slot_server_error_chips,
    CompositeChip< CliAccountClientColdPolicy, CliAccountSlotServerErrorRequest, CliAccountSlotServerErrorOutput, >,
    StaticChain::bind_chips(
        "cli_account_client.slot_server_error",
        "account_slot_server_error_facts",
        "account_slot_server_error_plan",
        [
            Chip::new(
                "classify_account_slot_server_error_facts",
                "account_slot_server_error_facts",
                "classified_account_slot_server_error_facts",
                Effect::Pure,
                classify_account_slot_server_error,
            ),
            Chip::new(
                "decide_account_slot_server_error",
                "classified_account_slot_server_error_facts",
                "account_slot_server_error_plan",
                Effect::Pure,
                decide_account_slot_server_error,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI account slot HTTP recovery action
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotHttpActionRow {
    pub is_uncertain_slot_write: bool,
    #[serde(default)]
    pub status_bucket: Option<String>,
    pub action_text: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotHttpActionHotInput {
    pub stage: String,
    pub http_status: i64,
    pub definitive_rejection: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountSlotHttpActionRequest {
    #[serde(default)]
    pub table: Vec<CliAccountSlotHttpActionRow>,
    #[serde(default)]
    pub input: CliAccountSlotHttpActionHotInput,
}

#[derive(Debug, Clone)]
struct AccountSlotHttpActionFacts {
    table: Vec<CliAccountSlotHttpActionRow>,
    is_uncertain_slot_write: bool,
    status_bucket: String,
}

fn classify_account_slot_http_action(
    _: &CliAccountClientColdPolicy,
    request: CliAccountSlotHttpActionRequest,
) -> Result<AccountSlotHttpActionFacts, String> {
    let input = request.input;
    let status_bucket = mux::priority_mux(
        [
            (input.http_status == 401, "401"),
            (input.http_status == 400, "400"),
            (input.http_status == 409, "409"),
            (input.http_status == 413, "413"),
        ],
        "503_or_other",
    );
    Ok(AccountSlotHttpActionFacts {
        table: request.table,
        is_uncertain_slot_write: input.stage == "slot-write" && !input.definitive_rejection,
        status_bucket: status_bucket.to_string(),
    })
}

fn decide_account_slot_http_action(
    _: &CliAccountClientColdPolicy,
    facts: AccountSlotHttpActionFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_uncertain_slot_write == facts.is_uncertain_slot_write
                && lut::cell_eq(row.status_bucket.as_deref(), facts.status_bucket.as_str())
        },
        |row| row.action_text.clone(),
    )
}

zterm_chips_typed!(
    pub cli_account_client_slot_http_action_chips,
    CompositeChip< CliAccountClientColdPolicy, CliAccountSlotHttpActionRequest, String, >,
    StaticChain::bind_chips(
        "cli_account_client.slot_http_action",
        "account_slot_http_action_facts",
        "account_slot_http_action_text",
        [
            Chip::new(
                "classify_account_slot_http_action_facts",
                "account_slot_http_action_facts",
                "classified_account_slot_http_action_facts",
                Effect::Pure,
                classify_account_slot_http_action,
            ),
            Chip::new(
                "decide_account_slot_http_action_text",
                "classified_account_slot_http_action_facts",
                "account_slot_http_action_text",
                Effect::Pure,
                decide_account_slot_http_action,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI account HTTP response routing gate
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountHttpResponseGateRow {
    pub is_non_slot_auth_status: bool,
    #[serde(default)]
    pub is_slot_not_found_status: Option<bool>,
    #[serde(default)]
    pub response_ok: Option<bool>,
    #[serde(default)]
    pub is_slot_stage: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountHttpResponseGateHotInput {
    pub stage: String,
    pub http_status: i64,
    pub response_ok: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountHttpResponseGateRequest {
    #[serde(default)]
    pub table: Vec<CliAccountHttpResponseGateRow>,
    #[serde(default)]
    pub input: CliAccountHttpResponseGateHotInput,
}

#[derive(Debug, Clone)]
struct AccountHttpResponseGateFacts {
    table: Vec<CliAccountHttpResponseGateRow>,
    is_non_slot_auth_status: bool,
    is_slot_not_found_status: bool,
    response_ok: bool,
    is_slot_stage: bool,
}

fn classify_account_http_response_gate(
    _: &CliAccountClientColdPolicy,
    request: CliAccountHttpResponseGateRequest,
) -> Result<AccountHttpResponseGateFacts, String> {
    let input = request.input;
    let is_slot_stage = input.stage == "slot-read" || input.stage == "slot-write";
    Ok(AccountHttpResponseGateFacts {
        table: request.table,
        is_slot_stage,
        is_non_slot_auth_status: !is_slot_stage
            && (input.http_status == 401 || input.http_status == 403),
        is_slot_not_found_status: is_slot_stage && input.http_status == 404,
        response_ok: input.response_ok,
    })
}

fn decide_account_http_response_gate(
    _: &CliAccountClientColdPolicy,
    facts: AccountHttpResponseGateFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_non_slot_auth_status == facts.is_non_slot_auth_status
                && lut::cell_eq(row.is_slot_not_found_status, facts.is_slot_not_found_status)
                && lut::cell_eq(row.response_ok, facts.response_ok)
                && lut::cell_eq(row.is_slot_stage, facts.is_slot_stage)
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_account_client_http_response_gate_chips,
    CompositeChip< CliAccountClientColdPolicy, CliAccountHttpResponseGateRequest, String, >,
    StaticChain::bind_chips(
        "cli_account_client.http_response_gate",
        "account_http_response_gate_facts",
        "account_http_response_gate_action",
        [
            Chip::new(
                "classify_account_http_response_gate_facts",
                "account_http_response_gate_facts",
                "classified_account_http_response_gate_facts",
                Effect::Pure,
                classify_account_http_response_gate,
            ),
            Chip::new(
                "decide_account_http_response_gate_action",
                "classified_account_http_response_gate_facts",
                "account_http_response_gate_action",
                Effect::Pure,
                decide_account_http_response_gate,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI account relay base URL validation policy
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountRelayUrlValidateRow {
    pub has_non_empty_string: bool,
    #[serde(default)]
    pub is_parseable_url: Option<bool>,
    #[serde(default)]
    pub is_http_or_https_protocol: Option<bool>,
    #[serde(default)]
    pub has_no_query_or_hash: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountRelayUrlValidateHotInput {
    pub has_non_empty_string: bool,
    pub is_parseable_url: bool,
    pub is_http_or_https_protocol: bool,
    pub has_no_query_or_hash: bool,
    #[serde(default)]
    pub normalized_url: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountRelayUrlValidateRequest {
    #[serde(default)]
    pub table: Vec<CliAccountRelayUrlValidateRow>,
    #[serde(default)]
    pub input: CliAccountRelayUrlValidateHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAccountRelayUrlValidateOutput {
    pub action: String,
    #[serde(default)]
    pub error_message: Option<String>,
    pub normalized_url: String,
}

#[derive(Debug, Clone)]
struct AccountRelayUrlFacts {
    table: Vec<CliAccountRelayUrlValidateRow>,
    has_non_empty_string: bool,
    is_parseable_url: bool,
    is_http_or_https_protocol: bool,
    has_no_query_or_hash: bool,
    normalized_url: String,
}

fn classify_account_relay_url_facts(
    _: &CliAccountClientColdPolicy,
    request: CliAccountRelayUrlValidateRequest,
) -> Result<AccountRelayUrlFacts, String> {
    let input = request.input;
    Ok(AccountRelayUrlFacts {
        table: request.table,
        has_non_empty_string: input.has_non_empty_string,
        is_parseable_url: input.is_parseable_url,
        is_http_or_https_protocol: input.is_http_or_https_protocol,
        has_no_query_or_hash: input.has_no_query_or_hash,
        normalized_url: input.normalized_url,
    })
}

fn decide_account_relay_url_validation(
    _: &CliAccountClientColdPolicy,
    facts: AccountRelayUrlFacts,
) -> Result<CliAccountRelayUrlValidateOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_non_empty_string == facts.has_non_empty_string
                && lut::cell_eq(row.is_parseable_url, facts.is_parseable_url)
                && lut::cell_eq(row.is_http_or_https_protocol, facts.is_http_or_https_protocol)
                && lut::cell_eq(row.has_no_query_or_hash, facts.has_no_query_or_hash)
        },
        |row| CliAccountRelayUrlValidateOutput {
            action: row.action.clone(),
            error_message: row.error_message.clone(),
            normalized_url: facts.normalized_url.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_account_client_relay_url_validate_chips,
    CompositeChip< CliAccountClientColdPolicy, CliAccountRelayUrlValidateRequest, CliAccountRelayUrlValidateOutput, >,
    StaticChain::bind_chips(
        "cli_account_client.relay_url_validate",
        "account_relay_url_facts",
        "account_relay_url_plan",
        [
            Chip::new(
                "classify_account_relay_url_facts",
                "account_relay_url_facts",
                "classified_account_relay_url_facts",
                Effect::Pure,
                classify_account_relay_url_facts,
            ),
            Chip::new(
                "decide_account_relay_url_validation",
                "classified_account_relay_url_facts",
                "account_relay_url_plan",
                Effect::Pure,
                decide_account_relay_url_validation,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliAccountClientColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_ACCOUNT_CLIENT_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn slot_server_error_and_http_action_match_cold_tables() {
        let server = eval(
            &cli_account_client_slot_server_error_chips(),
            CliAccountSlotServerErrorRequest {
                table: vec![
                    CliAccountSlotServerErrorRow {
                        envelope_eligible: true,
                        matched_pair_key: Some("device_cleanup_rejected:409".into()),
                        definitive_rejection: true,
                        resolved_code: Some("device_cleanup_rejected".into()),
                    },
                    CliAccountSlotServerErrorRow {
                        envelope_eligible: true,
                        matched_pair_key: Some("unmatched".into()),
                        definitive_rejection: false,
                        resolved_code: None,
                    },
                ],
                input: CliAccountSlotServerErrorHotInput {
                    is_json_content_type: true,
                    is_error_envelope: true,
                    raw_server_code: Some("device_cleanup_rejected".into()),
                    http_status: 409,
                },
            },
        );
        assert!(server.definitive_rejection);
        assert_eq!(server.resolved_code.as_deref(), Some("device_cleanup_rejected"));

        let action = eval(
            &cli_account_client_slot_http_action_chips(),
            CliAccountSlotHttpActionRequest {
                table: vec![CliAccountSlotHttpActionRow {
                    is_uncertain_slot_write: true,
                    status_bucket: None,
                    action_text: "retry pull".into(),
                }],
                input: CliAccountSlotHttpActionHotInput {
                    stage: "slot-write".into(),
                    http_status: 503,
                    definitive_rejection: false,
                },
            },
        );
        assert_eq!(action, "retry pull");
    }

    #[test]
    fn response_gate_and_relay_url_validation_route_by_table() {
        let action = eval(
            &cli_account_client_http_response_gate_chips(),
            CliAccountHttpResponseGateRequest {
                table: vec![CliAccountHttpResponseGateRow {
                    is_non_slot_auth_status: false,
                    is_slot_not_found_status: Some(true),
                    action: "throw-cloud-sync-unsupported".into(),
                    ..Default::default()
                }],
                input: CliAccountHttpResponseGateHotInput {
                    stage: "slot-read".into(),
                    http_status: 404,
                    response_ok: false,
                },
            },
        );
        assert_eq!(action, "throw-cloud-sync-unsupported");

        let url_out = eval(
            &cli_account_client_relay_url_validate_chips(),
            CliAccountRelayUrlValidateRequest {
                table: vec![CliAccountRelayUrlValidateRow {
                    has_non_empty_string: true,
                    is_parseable_url: Some(false),
                    action: "reject-malformed-url".into(),
                    error_message: Some("bad url".into()),
                    ..Default::default()
                }],
                input: CliAccountRelayUrlValidateHotInput {
                    has_non_empty_string: true,
                    is_parseable_url: false,
                    is_http_or_https_protocol: false,
                    has_no_query_or_hash: false,
                    normalized_url: String::new(),
                },
            },
        );
        assert_eq!(url_out.action, "reject-malformed-url");
        assert_eq!(url_out.error_message.as_deref(), Some("bad url"));
    }
}
