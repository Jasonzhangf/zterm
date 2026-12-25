// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI connection settlement, mux-ready, channel-opened and mux-error circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-connection-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use crate::chip_decide::unique_decide;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliConnectionColdPolicy;

pub const DEFAULT_CLI_CONNECTION_COLD_POLICY: CliConnectionColdPolicy = CliConnectionColdPolicy;

// ---------------------------------------------------------------------------
// 1. CLI target response settlement
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliTargetResponseDecisionRow {
    pub is_server_error: bool,
    #[serde(default)]
    pub is_catalog_sessions: Option<bool>,
    #[serde(default)]
    pub is_snapshot_identity_mismatch: Option<bool>,
    #[serde(default)]
    pub is_valid_snapshot_result: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliTargetSnapshotPayloadInput {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub stable_id: Option<String>,
    #[serde(default)]
    pub backend: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliTargetServerMessageInput {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub payload: Option<CliTargetSnapshotPayloadInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliTargetResponseInput {
    pub request_kind: String,
    #[serde(default)]
    pub expected_stable_id: Option<String>,
    #[serde(default)]
    pub expected_backend: Option<String>,
    #[serde(default)]
    pub message: CliTargetServerMessageInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliTargetResponseRequest {
    #[serde(default)]
    pub table: Vec<CliTargetResponseDecisionRow>,
    #[serde(default)]
    pub catalog_request_kinds: Vec<String>,
    #[serde(default)]
    pub input: CliTargetResponseInput,
}

#[derive(Debug, Clone)]
struct TargetResponseFacts {
    table: Vec<CliTargetResponseDecisionRow>,
    is_server_error: bool,
    is_catalog_sessions: bool,
    is_snapshot_identity_mismatch: bool,
    is_valid_snapshot_result: bool,
}

fn classify_target_response(
    _: &CliConnectionColdPolicy,
    request: CliTargetResponseRequest,
) -> Result<TargetResponseFacts, String> {
    let input = request.input;
    let message_kind = input.message.kind.as_str();
    let payload = input.message.payload.unwrap_or_default();
    let is_server_error = message_kind == "error";
    let is_catalog_sessions = request
        .catalog_request_kinds
        .iter()
        .any(|kind| kind == &input.request_kind)
        && message_kind == "sessions";
    let is_snapshot_payload =
        input.request_kind == "snapshot" && message_kind == "terminal-snapshot-result";
    let is_available_snapshot = is_snapshot_payload && payload.status.as_deref() == Some("available");
    let is_snapshot_identity_mismatch = is_available_snapshot
        && (payload.stable_id.as_deref() != input.expected_stable_id.as_deref()
            || payload.backend.as_deref() != input.expected_backend.as_deref());
    Ok(TargetResponseFacts {
        table: request.table,
        is_server_error,
        is_catalog_sessions,
        is_snapshot_identity_mismatch,
        is_valid_snapshot_result: is_snapshot_payload && !is_snapshot_identity_mismatch,
    })
}

unique_decide!(
    CliConnectionColdPolicy,
    decide_target_response,
    TargetResponseFacts,
    String,
    |facts, row| {
            row.is_server_error == facts.is_server_error
                && lut::cell_eq(row.is_catalog_sessions, facts.is_catalog_sessions)
                && lut::cell_eq(
                    row.is_snapshot_identity_mismatch,
                    facts.is_snapshot_identity_mismatch,
                )
                && lut::cell_eq(
                    row.is_valid_snapshot_result,
                    facts.is_valid_snapshot_result,
                )
        },
    |facts, row| row.action.clone(),
);


zterm_chips_chain!(
    pub cli_connection_target_response_settle_chips, CompositeChip< CliConnectionColdPolicy, CliTargetResponseRequest, String, >,
    chain "cli_connection.target_response_settle", "cli_target_response_context", "cli_target_response_action",
    stages [
        ("classify_target_response_payload", "cli_target_response_context", "classified_target_response", classify_target_response),
        ("decide_target_response_settlement", "classified_target_response", "cli_target_response_action", decide_target_response),
    ],
);

// ---------------------------------------------------------------------------
// 2. CLI mux ready admission
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMuxReadyAdmissionRow {
    pub is_expected_attempt_state: bool,
    #[serde(default)]
    pub is_host_identity_matched: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMuxReadyAdmissionInput {
    pub attempt_id: i64,
    #[serde(default)]
    pub current_attempt_id: Option<i64>,
    pub ready_committed: bool,
    pub state: String,
    pub hello_send_in_flight: bool,
    pub expected_daemon_host_id: String,
    #[serde(default)]
    pub actual_daemon_host_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMuxReadyAdmissionRequest {
    #[serde(default)]
    pub table: Vec<CliMuxReadyAdmissionRow>,
    #[serde(default)]
    pub input: CliMuxReadyAdmissionInput,
}

#[derive(Debug, Clone)]
struct MuxReadyFacts {
    table: Vec<CliMuxReadyAdmissionRow>,
    is_expected_attempt_state: bool,
    is_host_identity_matched: bool,
}

fn classify_mux_ready(
    _: &CliConnectionColdPolicy,
    request: CliMuxReadyAdmissionRequest,
) -> Result<MuxReadyFacts, String> {
    let input = request.input;
    let is_expected_attempt_state = input.current_attempt_id == Some(input.attempt_id)
        && !input.ready_committed
        && (input.state == "awaiting-mux-ready"
            || (input.hello_send_in_flight && input.state == "mux-hello"));
    let is_host_identity_matched = input.actual_daemon_host_id.is_none()
        || input.actual_daemon_host_id.as_deref() == Some(input.expected_daemon_host_id.as_str());
    Ok(MuxReadyFacts {
        table: request.table,
        is_expected_attempt_state,
        is_host_identity_matched,
    })
}

unique_decide!(
    CliConnectionColdPolicy,
    decide_mux_ready,
    MuxReadyFacts,
    String,
    |facts, row| {
            row.is_expected_attempt_state == facts.is_expected_attempt_state
                && lut::cell_eq(row.is_host_identity_matched, facts.is_host_identity_matched)
        },
    |facts, row| row.action.clone(),
);


zterm_chips_chain!(
    pub cli_connection_mux_ready_admission_chips, CompositeChip< CliConnectionColdPolicy, CliMuxReadyAdmissionRequest, String, >,
    chain "cli_connection.mux_ready_admission", "mux_ready_handshake_context", "mux_ready_admission_action",
    stages [
        ("inspect_mux_ready_handshake_guards", "mux_ready_handshake_context", "mux_ready_guard_facts", classify_mux_ready),
        ("decide_mux_ready_admission", "mux_ready_guard_facts", "mux_ready_admission_action", decide_mux_ready),
    ],
);

// ---------------------------------------------------------------------------
// 3. CLI channel opened admission
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliChannelOpenedAdmissionRow {
    pub has_pending_open: bool,
    #[serde(default)]
    pub identity_matches: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliChannelOpenedAdmissionInput {
    pub has_pending_open: bool,
    #[serde(default)]
    pub expected_session_name: Option<String>,
    #[serde(default)]
    pub expected_stable_id: Option<String>,
    pub actual_session_name: String,
    #[serde(default)]
    pub actual_stable_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliChannelOpenedAdmissionRequest {
    #[serde(default)]
    pub table: Vec<CliChannelOpenedAdmissionRow>,
    #[serde(default)]
    pub input: CliChannelOpenedAdmissionInput,
}

#[derive(Debug, Clone)]
struct ChannelOpenedFacts {
    table: Vec<CliChannelOpenedAdmissionRow>,
    has_pending_open: bool,
    identity_matches: bool,
}

fn classify_channel_opened(
    _: &CliConnectionColdPolicy,
    request: CliChannelOpenedAdmissionRequest,
) -> Result<ChannelOpenedFacts, String> {
    let input = request.input;
    let identity_matches = input.has_pending_open
        && input.actual_stable_id == input.expected_stable_id
        && Some(input.actual_session_name.as_str()) == input.expected_session_name.as_deref();
    Ok(ChannelOpenedFacts {
        table: request.table,
        has_pending_open: input.has_pending_open,
        identity_matches,
    })
}

unique_decide!(
    CliConnectionColdPolicy,
    decide_channel_opened,
    ChannelOpenedFacts,
    String,
    |facts, row| {
            row.has_pending_open == facts.has_pending_open
                && lut::cell_eq(row.identity_matches, facts.identity_matches)
        },
    |facts, row| row.action.clone(),
);


zterm_chips_chain!(
    pub cli_connection_channel_opened_admission_chips, CompositeChip< CliConnectionColdPolicy, CliChannelOpenedAdmissionRequest, String, >,
    chain "cli_connection.channel_opened_admission", "channel_opened_frame_context", "channel_opened_admission_action",
    stages [
        ("verify_opened_channel_identity", "channel_opened_frame_context", "verified_channel_identity", classify_channel_opened),
        ("decide_channel_opened_admission", "verified_channel_identity", "channel_opened_admission_action", decide_channel_opened),
    ],
);

// ---------------------------------------------------------------------------
// 4. CLI mux error disposition
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMuxErrorDispositionRow {
    pub has_pending_channel_open: bool,
    #[serde(default)]
    pub is_connection_ready: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMuxErrorDispositionInput {
    pub has_pending_channel_open_for_id: bool,
    pub state: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMuxErrorDispositionRequest {
    #[serde(default)]
    pub table: Vec<CliMuxErrorDispositionRow>,
    #[serde(default)]
    pub input: CliMuxErrorDispositionInput,
}

#[derive(Debug, Clone)]
struct MuxErrorFacts {
    table: Vec<CliMuxErrorDispositionRow>,
    has_pending_channel_open: bool,
    is_connection_ready: bool,
}

fn classify_mux_error(
    _: &CliConnectionColdPolicy,
    request: CliMuxErrorDispositionRequest,
) -> Result<MuxErrorFacts, String> {
    Ok(MuxErrorFacts {
        table: request.table,
        has_pending_channel_open: request.input.has_pending_channel_open_for_id,
        is_connection_ready: request.input.state == "ready",
    })
}

unique_decide!(
    CliConnectionColdPolicy,
    decide_mux_error,
    MuxErrorFacts,
    String,
    |facts, row| {
            row.has_pending_channel_open == facts.has_pending_channel_open
                && lut::cell_eq(row.is_connection_ready, facts.is_connection_ready)
        },
    |facts, row| row.action.clone(),
);


zterm_chips_chain!(
    pub cli_connection_mux_error_disposition_chips, CompositeChip< CliConnectionColdPolicy, CliMuxErrorDispositionRequest, String, >,
    chain "cli_connection.mux_error_disposition", "mux_error_frame_context", "mux_error_disposition_action",
    stages [
        ("inspect_mux_error_routing_scope", "mux_error_frame_context", "mux_error_routing_facts", classify_mux_error),
        ("decide_mux_error_disposition", "mux_error_routing_facts", "mux_error_disposition_action", decide_mux_error),
    ],
);

#[cfg(test)]
#[path = "cli_connection_tests_test.rs"]
mod tests;
