// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI app-messaging error mapping, exit code, file-start continuation and chunk-step circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-app-messaging-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{lut, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliAppMessagingColdPolicy;

pub const DEFAULT_CLI_APP_MESSAGING_COLD_POLICY: CliAppMessagingColdPolicy =
    CliAppMessagingColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI app error code mapping
// ---------------------------------------------------------------------------

const KNOWN_APP_CLI_ERROR_CODES: &[&str] = &[
    "cancelled",
    "invalid_request",
    "file_not_found",
    "file_not_regular",
    "file_too_large",
    "missing_identity",
    "auth_missing",
    "missing_auth_token",
    "unauthorized",
    "peer_ambiguous",
    "peer_not_found",
    "no_direct_endpoint",
    "unreachable",
    "source_changed",
    "result_unknown",
];

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppCliErrorCodeRow {
    pub is_known_cli_code: bool,
    pub normalized_code: String,
    pub app_error_code: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppCliErrorCodeHotInput {
    #[serde(default)]
    pub raw_cli_code: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppCliErrorCodeRequest {
    #[serde(default)]
    pub table: Vec<CliAppCliErrorCodeRow>,
    #[serde(default)]
    pub input: CliAppCliErrorCodeHotInput,
}

#[derive(Debug, Clone)]
struct AppCliErrorCodeFacts {
    table: Vec<CliAppCliErrorCodeRow>,
    is_known_cli_code: bool,
    normalized_code: String,
}

fn classify_app_cli_error_code(
    _: &CliAppMessagingColdPolicy,
    request: CliAppCliErrorCodeRequest,
) -> Result<AppCliErrorCodeFacts, String> {
    let raw = request.input.raw_cli_code;
    let is_known_cli_code = KNOWN_APP_CLI_ERROR_CODES.contains(&raw.as_str());
    let normalized_code = mux::mux2_lazy(is_known_cli_code, (), |_| raw.clone(), |_| "other".to_string());
    Ok(AppCliErrorCodeFacts {
        table: request.table,
        is_known_cli_code,
        normalized_code,
    })
}

fn decide_app_cli_error_code(
    _: &CliAppMessagingColdPolicy,
    facts: AppCliErrorCodeFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_known_cli_code == facts.is_known_cli_code
                && row.normalized_code == facts.normalized_code
        },
        |row| row.app_error_code.clone(),
    )
}

zterm_chips_typed!(
    pub cli_app_messaging_cli_error_code_chips,
    CompositeChip< CliAppMessagingColdPolicy, CliAppCliErrorCodeRequest, String, >,
    StaticChain::bind_chips(
        "cli_app_messaging.cli_error_code",
        "app_cli_error_code_facts",
        "mapped_app_error_code",
        [
            Chip::new(
                "classify_app_cli_error_code_facts",
                "app_cli_error_code_facts",
                "classified_app_cli_error_code_facts",
                Effect::Pure,
                classify_app_cli_error_code,
            ),
            Chip::new(
                "decide_mapped_app_error_code",
                "classified_app_cli_error_code_facts",
                "mapped_app_error_code",
                Effect::Pure,
                decide_app_cli_error_code,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI app server frame exit code
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFrameExitCodeRow {
    pub frame_category: String,
    pub is_result_unknown_error: bool,
    pub send_status_bucket: String,
    pub exit_code: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFrameExitCodeHotInput {
    #[serde(default)]
    pub frame_type: String,
    #[serde(default)]
    pub error_code: Option<String>,
    #[serde(default)]
    pub send_status: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFrameExitCodeRequest {
    #[serde(default)]
    pub table: Vec<CliAppFrameExitCodeRow>,
    #[serde(default)]
    pub input: CliAppFrameExitCodeHotInput,
}

#[derive(Debug, Clone)]
struct AppFrameExitCodeFacts {
    table: Vec<CliAppFrameExitCodeRow>,
    frame_category: String,
    is_result_unknown_error: bool,
    send_status_bucket: String,
}

fn classify_app_frame_exit_code(
    _: &CliAppMessagingColdPolicy,
    request: CliAppFrameExitCodeRequest,
) -> Result<AppFrameExitCodeFacts, String> {
    let input = request.input;
    let is_app_error = input.frame_type == "app-error";
    let is_send_result = input.frame_type == "app-send-result";
    let frame_category = mux::priority_mux(
        [(is_app_error, "app-error"), (is_send_result, "app-send-result")],
        "other",
    );
    let is_result_unknown_error =
        is_app_error && input.error_code.as_deref() == Some("result_unknown");
    let send_status = input.send_status.as_deref().unwrap_or_default();
    let accepted_status = ["received", "delivered", "consumed", "receiving"]
        .contains(&send_status);
    let send_status_bucket = mux::priority_mux(
        [
            (!is_send_result, "none"),
            (is_send_result && send_status == "resultUnknown", "unknown"),
            (is_send_result && accepted_status, "accepted"),
        ],
        "rejected",
    );
    Ok(AppFrameExitCodeFacts {
        table: request.table,
        frame_category: frame_category.to_string(),
        is_result_unknown_error,
        send_status_bucket: send_status_bucket.to_string(),
    })
}

fn decide_app_frame_exit_code(
    _: &CliAppMessagingColdPolicy,
    facts: AppFrameExitCodeFacts,
) -> Result<i64, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.frame_category == facts.frame_category
                && row.is_result_unknown_error == facts.is_result_unknown_error
                && row.send_status_bucket == facts.send_status_bucket
        },
        |row| row.exit_code,
    )
}

zterm_chips_typed!(
    pub cli_app_messaging_frame_exit_code_chips,
    CompositeChip< CliAppMessagingColdPolicy, CliAppFrameExitCodeRequest, i64, >,
    StaticChain::bind_chips(
        "cli_app_messaging.frame_exit_code",
        "app_frame_exit_code_facts",
        "app_frame_exit_code",
        [
            Chip::new(
                "classify_app_frame_exit_code_facts",
                "app_frame_exit_code_facts",
                "classified_app_frame_exit_code_facts",
                Effect::Pure,
                classify_app_frame_exit_code,
            ),
            Chip::new(
                "decide_app_frame_exit_code",
                "classified_app_frame_exit_code_facts",
                "app_frame_exit_code",
                Effect::Pure,
                decide_app_frame_exit_code,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI app file transfer start continuation
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileStartContinuationRow {
    pub start_frame_kind: String,
    #[serde(default)]
    pub is_receiving_status: Option<bool>,
    #[serde(default)]
    pub is_offset_within_bounds: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileStartContinuationHotInput {
    #[serde(default)]
    pub start_frame_type: String,
    #[serde(default)]
    pub start_status: Option<String>,
    #[serde(default)]
    pub persisted_offset: Option<f64>,
    #[serde(default)]
    pub total_bytes: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileStartContinuationRequest {
    #[serde(default)]
    pub table: Vec<CliAppFileStartContinuationRow>,
    #[serde(default)]
    pub input: CliAppFileStartContinuationHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileStartContinuationOutput {
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
    pub initial_offset: f64,
}

#[derive(Debug, Clone)]
struct AppFileStartContinuationFacts {
    table: Vec<CliAppFileStartContinuationRow>,
    start_frame_kind: String,
    is_receiving_status: bool,
    resolved_offset: f64,
    is_offset_within_bounds: bool,
}

fn classify_app_file_start_continuation(
    _: &CliAppMessagingColdPolicy,
    request: CliAppFileStartContinuationRequest,
) -> Result<AppFileStartContinuationFacts, String> {
    let input = request.input;
    let start_frame_kind = mux::priority_mux(
        [
            (input.start_frame_type == "app-error", "app-error"),
            (input.start_frame_type == "app-send-result", "app-send-result"),
        ],
        "unexpected",
    );
    let resolved_offset = input.persisted_offset.unwrap_or(0.0);
    let is_offset_within_bounds = resolved_offset.fract() == 0.0
        && resolved_offset.is_finite()
        && resolved_offset >= 0.0
        && resolved_offset <= input.total_bytes;
    Ok(AppFileStartContinuationFacts {
        table: request.table,
        start_frame_kind: start_frame_kind.to_string(),
        is_receiving_status: input.start_status.as_deref() == Some("receiving"),
        resolved_offset,
        is_offset_within_bounds,
    })
}

fn decide_app_file_start_continuation(
    _: &CliAppMessagingColdPolicy,
    facts: AppFileStartContinuationFacts,
) -> Result<CliAppFileStartContinuationOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.start_frame_kind == facts.start_frame_kind
                && lut::cell_eq(row.is_receiving_status, facts.is_receiving_status)
                && lut::cell_eq(row.is_offset_within_bounds, facts.is_offset_within_bounds)
        },
        |row| CliAppFileStartContinuationOutput {
            action: row.action.clone(),
            error_code: row.error_code.clone(),
            initial_offset: facts.resolved_offset,
        },
    )
}

zterm_chips_typed!(
    pub cli_app_messaging_file_start_continuation_chips,
    CompositeChip< CliAppMessagingColdPolicy, CliAppFileStartContinuationRequest, CliAppFileStartContinuationOutput, >,
    StaticChain::bind_chips(
        "cli_app_messaging.file_start_continuation",
        "app_file_start_continuation_facts",
        "app_file_start_continuation_plan",
        [
            Chip::new(
                "classify_app_file_start_continuation_facts",
                "app_file_start_continuation_facts",
                "classified_app_file_start_continuation_facts",
                Effect::Pure,
                classify_app_file_start_continuation,
            ),
            Chip::new(
                "decide_app_file_start_continuation",
                "classified_app_file_start_continuation_facts",
                "app_file_start_continuation_plan",
                Effect::Pure,
                decide_app_file_start_continuation,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI app file transfer chunk step
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileChunkStepRow {
    pub phase: String,
    #[serde(default)]
    pub is_chunk_boundary_aligned: Option<bool>,
    #[serde(default)]
    pub bytes_read_matches_expected: Option<bool>,
    #[serde(default)]
    pub response_frame_kind: Option<String>,
    #[serde(default)]
    pub is_result_unknown_status: Option<bool>,
    #[serde(default)]
    pub has_numeric_persisted_offset: Option<bool>,
    #[serde(default)]
    pub persisted_offset_matches_expected: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileChunkStepHotInput {
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub offset: f64,
    #[serde(default)]
    pub chunk_bytes: f64,
    #[serde(default)]
    pub total_bytes: f64,
    #[serde(default)]
    pub expected_length: f64,
    #[serde(default)]
    pub bytes_read: Option<f64>,
    #[serde(default)]
    pub response_frame_type: Option<String>,
    #[serde(default)]
    pub response_status: Option<String>,
    #[serde(default)]
    pub response_persisted_offset: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileChunkStepRequest {
    #[serde(default)]
    pub table: Vec<CliAppFileChunkStepRow>,
    #[serde(default)]
    pub input: CliAppFileChunkStepHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliAppFileChunkStepOutput {
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
    pub next_offset: f64,
}

#[derive(Debug, Clone)]
struct AppFileChunkStepFacts {
    table: Vec<CliAppFileChunkStepRow>,
    phase: String,
    is_chunk_boundary_aligned: bool,
    bytes_read_matches_expected: bool,
    response_frame_kind: String,
    is_result_unknown_status: bool,
    has_numeric_persisted_offset: bool,
    persisted_offset_matches_expected: bool,
    next_offset: f64,
}

fn classify_app_file_chunk_step(
    _: &CliAppMessagingColdPolicy,
    request: CliAppFileChunkStepRequest,
) -> Result<AppFileChunkStepFacts, String> {
    let input = request.input;
    let is_chunk_boundary_aligned =
        input.offset % input.chunk_bytes == 0.0 || input.offset == input.total_bytes;
    let bytes_read_matches_expected = input
        .bytes_read
        .map_or(true, |bytes_read| bytes_read == input.expected_length);
    let response_frame_type = input.response_frame_type.as_deref().unwrap_or_default();
    let response_frame_kind = mux::priority_mux(
        [
            (response_frame_type == "app-error", "app-error"),
            (response_frame_type == "app-send-result", "app-send-result"),
        ],
        "other",
    );
    let has_numeric_persisted_offset = input.response_persisted_offset.is_some();
    let expected_next_offset = input.offset + input.expected_length;
    let persisted_offset_matches_expected = input
        .response_persisted_offset
        .map_or(false, |persisted| persisted == expected_next_offset);
    let next_offset = input
        .response_persisted_offset
        .unwrap_or(expected_next_offset);
    Ok(AppFileChunkStepFacts {
        table: request.table,
        phase: input.phase,
        is_chunk_boundary_aligned,
        bytes_read_matches_expected,
        response_frame_kind: response_frame_kind.to_string(),
        is_result_unknown_status: input.response_status.as_deref() == Some("resultUnknown"),
        has_numeric_persisted_offset,
        persisted_offset_matches_expected,
        next_offset,
    })
}

fn decide_app_file_chunk_step(
    _: &CliAppMessagingColdPolicy,
    facts: AppFileChunkStepFacts,
) -> Result<CliAppFileChunkStepOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.phase == facts.phase
                && lut::cell_eq(row.is_chunk_boundary_aligned, facts.is_chunk_boundary_aligned)
                && lut::cell_eq(
                    row.bytes_read_matches_expected,
                    facts.bytes_read_matches_expected,
                )
                && lut::cell_eq(
                    row.response_frame_kind.as_deref(),
                    facts.response_frame_kind.as_str(),
                )
                && lut::cell_eq(row.is_result_unknown_status, facts.is_result_unknown_status)
                && lut::cell_eq(
                    row.has_numeric_persisted_offset,
                    facts.has_numeric_persisted_offset,
                )
                && lut::cell_eq(
                    row.persisted_offset_matches_expected,
                    facts.persisted_offset_matches_expected,
                )
        },
        |row| CliAppFileChunkStepOutput {
            action: row.action.clone(),
            error_code: row.error_code.clone(),
            next_offset: facts.next_offset,
        },
    )
}

zterm_chips_typed!(
    pub cli_app_messaging_file_chunk_step_chips,
    CompositeChip< CliAppMessagingColdPolicy, CliAppFileChunkStepRequest, CliAppFileChunkStepOutput, >,
    StaticChain::bind_chips(
        "cli_app_messaging.file_chunk_step",
        "app_file_chunk_step_facts",
        "app_file_chunk_step_plan",
        [
            Chip::new(
                "classify_app_file_chunk_step_facts",
                "app_file_chunk_step_facts",
                "classified_app_file_chunk_step_facts",
                Effect::Pure,
                classify_app_file_chunk_step,
            ),
            Chip::new(
                "decide_app_file_chunk_step_action",
                "classified_app_file_chunk_step_facts",
                "app_file_chunk_step_plan",
                Effect::Pure,
                decide_app_file_chunk_step,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliAppMessagingColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_APP_MESSAGING_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn error_code_and_exit_code_map_through_cold_tables() {
        let mapped = eval(
            &cli_app_messaging_cli_error_code_chips(),
            CliAppCliErrorCodeRequest {
                table: vec![CliAppCliErrorCodeRow {
                    is_known_cli_code: true,
                    normalized_code: "peer_not_found".into(),
                    app_error_code: "not_found".into(),
                }],
                input: CliAppCliErrorCodeHotInput {
                    raw_cli_code: "peer_not_found".into(),
                },
            },
        );
        assert_eq!(mapped, "not_found");

        let exit_code = eval(
            &cli_app_messaging_frame_exit_code_chips(),
            CliAppFrameExitCodeRequest {
                table: vec![CliAppFrameExitCodeRow {
                    frame_category: "app-send-result".into(),
                    is_result_unknown_error: false,
                    send_status_bucket: "unknown".into(),
                    exit_code: 3,
                }],
                input: CliAppFrameExitCodeHotInput {
                    frame_type: "app-send-result".into(),
                    send_status: Some("resultUnknown".into()),
                    error_code: None,
                },
            },
        );
        assert_eq!(exit_code, 3);
    }

    #[test]
    fn file_start_and_chunk_step_route_by_facts() {
        let start = eval(
            &cli_app_messaging_file_start_continuation_chips(),
            CliAppFileStartContinuationRequest {
                table: vec![CliAppFileStartContinuationRow {
                    start_frame_kind: "app-send-result".into(),
                    is_receiving_status: Some(false),
                    is_offset_within_bounds: None,
                    action: "passthrough-start-frame".into(),
                    error_code: None,
                }],
                input: CliAppFileStartContinuationHotInput {
                    start_frame_type: "app-send-result".into(),
                    start_status: Some("received".into()),
                    persisted_offset: Some(0.0),
                    total_bytes: 1024.0,
                },
            },
        );
        assert_eq!(start.action, "passthrough-start-frame");
        assert_eq!(start.initial_offset, 0.0);

        let chunk = eval(
            &cli_app_messaging_file_chunk_step_chips(),
            CliAppFileChunkStepRequest {
                table: vec![CliAppFileChunkStepRow {
                    phase: "post-send".into(),
                    response_frame_kind: Some("app-send-result".into()),
                    is_result_unknown_status: Some(true),
                    action: "passthrough-chunk-frame".into(),
                    ..Default::default()
                }],
                input: CliAppFileChunkStepHotInput {
                    phase: "post-send".into(),
                    offset: 0.0,
                    chunk_bytes: 16384.0,
                    total_bytes: 32768.0,
                    expected_length: 16384.0,
                    response_frame_type: Some("app-send-result".into()),
                    response_status: Some("resultUnknown".into()),
                    ..Default::default()
                },
            },
        );
        assert_eq!(chunk.action, "passthrough-chunk-frame");
        assert_eq!(chunk.next_offset, 16384.0);
    }
}
