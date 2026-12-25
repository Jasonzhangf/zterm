// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI connection settlement, mux-ready, channel-opened and mux-error circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-connection-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliConnectionColdPolicy;

pub const DEFAULT_CLI_CONNECTION_COLD_POLICY: CliConnectionColdPolicy = CliConnectionColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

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

fn decide_target_response(
    _: &CliConnectionColdPolicy,
    facts: TargetResponseFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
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
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_connection_target_response_settle_chips,
    CompositeChip< CliConnectionColdPolicy, CliTargetResponseRequest, String, >,
    StaticChain::bind_chips(
        "cli_connection.target_response_settle",
        "cli_target_response_context",
        "cli_target_response_action",
        [
            Chip::new(
                "classify_target_response_payload",
                "cli_target_response_context",
                "classified_target_response",
                Effect::Pure,
                classify_target_response,
            ),
            Chip::new(
                "decide_target_response_settlement",
                "classified_target_response",
                "cli_target_response_action",
                Effect::Pure,
                decide_target_response,
            ),
        ],
    )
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

fn decide_mux_ready(
    _: &CliConnectionColdPolicy,
    facts: MuxReadyFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_expected_attempt_state == facts.is_expected_attempt_state
                && lut::cell_eq(row.is_host_identity_matched, facts.is_host_identity_matched)
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_connection_mux_ready_admission_chips,
    CompositeChip< CliConnectionColdPolicy, CliMuxReadyAdmissionRequest, String, >,
    StaticChain::bind_chips(
        "cli_connection.mux_ready_admission",
        "mux_ready_handshake_context",
        "mux_ready_admission_action",
        [
            Chip::new(
                "inspect_mux_ready_handshake_guards",
                "mux_ready_handshake_context",
                "mux_ready_guard_facts",
                Effect::Pure,
                classify_mux_ready,
            ),
            Chip::new(
                "decide_mux_ready_admission",
                "mux_ready_guard_facts",
                "mux_ready_admission_action",
                Effect::Pure,
                decide_mux_ready,
            ),
        ],
    )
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

fn decide_channel_opened(
    _: &CliConnectionColdPolicy,
    facts: ChannelOpenedFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_pending_open == facts.has_pending_open
                && lut::cell_eq(row.identity_matches, facts.identity_matches)
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_connection_channel_opened_admission_chips,
    CompositeChip< CliConnectionColdPolicy, CliChannelOpenedAdmissionRequest, String, >,
    StaticChain::bind_chips(
        "cli_connection.channel_opened_admission",
        "channel_opened_frame_context",
        "channel_opened_admission_action",
        [
            Chip::new(
                "verify_opened_channel_identity",
                "channel_opened_frame_context",
                "verified_channel_identity",
                Effect::Pure,
                classify_channel_opened,
            ),
            Chip::new(
                "decide_channel_opened_admission",
                "verified_channel_identity",
                "channel_opened_admission_action",
                Effect::Pure,
                decide_channel_opened,
            ),
        ],
    )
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

fn decide_mux_error(
    _: &CliConnectionColdPolicy,
    facts: MuxErrorFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_pending_channel_open == facts.has_pending_channel_open
                && lut::cell_eq(row.is_connection_ready, facts.is_connection_ready)
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_connection_mux_error_disposition_chips,
    CompositeChip< CliConnectionColdPolicy, CliMuxErrorDispositionRequest, String, >,
    StaticChain::bind_chips(
        "cli_connection.mux_error_disposition",
        "mux_error_frame_context",
        "mux_error_disposition_action",
        [
            Chip::new(
                "inspect_mux_error_routing_scope",
                "mux_error_frame_context",
                "mux_error_routing_facts",
                Effect::Pure,
                classify_mux_error,
            ),
            Chip::new(
                "decide_mux_error_disposition",
                "mux_error_routing_facts",
                "mux_error_disposition_action",
                Effect::Pure,
                decide_mux_error,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn target_rows() -> Vec<CliTargetResponseDecisionRow> {
        vec![
            CliTargetResponseDecisionRow { is_server_error: true, is_catalog_sessions: None, is_snapshot_identity_mismatch: None, is_valid_snapshot_result: None, action: "reject-server-error".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(true), is_snapshot_identity_mismatch: None, is_valid_snapshot_result: None, action: "resolve-catalog-sessions".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(false), is_snapshot_identity_mismatch: Some(true), is_valid_snapshot_result: None, action: "reject-snapshot-identity-mismatch".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(false), is_snapshot_identity_mismatch: Some(false), is_valid_snapshot_result: Some(true), action: "resolve-snapshot-result".into() },
            CliTargetResponseDecisionRow { is_server_error: false, is_catalog_sessions: Some(false), is_snapshot_identity_mismatch: Some(false), is_valid_snapshot_result: Some(false), action: "reject-protocol-mismatch".into() },
        ]
    }

    fn target_input(
        request_kind: &str,
        expected_stable_id: Option<&str>,
        expected_backend: Option<&str>,
        kind: &str,
        status: Option<&str>,
        stable_id: Option<&str>,
        backend: Option<&str>,
    ) -> CliTargetResponseInput {
        CliTargetResponseInput {
            request_kind: request_kind.into(),
            expected_stable_id: expected_stable_id.map(str::to_string),
            expected_backend: expected_backend.map(str::to_string),
            message: CliTargetServerMessageInput {
                kind: kind.into(),
                payload: Some(CliTargetSnapshotPayloadInput {
                    status: status.map(str::to_string),
                    stable_id: stable_id.map(str::to_string),
                    backend: backend.map(str::to_string),
                }),
            },
        }
    }

    #[test]
    fn settles_target_response_matrix() {
        let run = |input: CliTargetResponseInput| {
            cli_connection_target_response_settle_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliTargetResponseRequest {
                        table: target_rows(),
                        catalog_request_kinds: vec![
                            "list-sessions".into(),
                            "create-session".into(),
                            "rename-session".into(),
                            "kill-session".into(),
                        ],
                        input,
                    },
                )
                .unwrap()
        };
        assert_eq!(run(target_input("list-sessions", None, None, "error", None, None, None)), "reject-server-error");
        assert_eq!(run(target_input("list-sessions", None, None, "sessions", None, None, None)), "resolve-catalog-sessions");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "terminal-snapshot-result", Some("available"), Some("tmux:$9"), Some("tmux"))), "reject-snapshot-identity-mismatch");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "terminal-snapshot-result", Some("available"), Some("tmux:$1"), Some("tmux"))), "resolve-snapshot-result");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "terminal-snapshot-result", Some("failed"), None, None)), "resolve-snapshot-result");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "error", None, None, None)), "reject-server-error");
        assert_eq!(run(target_input("snapshot", Some("tmux:$1"), Some("tmux"), "sessions", None, None, None)), "reject-protocol-mismatch");
    }

    fn mux_rows() -> Vec<CliMuxReadyAdmissionRow> {
        vec![
            CliMuxReadyAdmissionRow { is_expected_attempt_state: false, is_host_identity_matched: None, action: "fail-unexpected-mux-ready".into() },
            CliMuxReadyAdmissionRow { is_expected_attempt_state: true, is_host_identity_matched: Some(false), action: "fail-daemon-binding-mismatch".into() },
            CliMuxReadyAdmissionRow { is_expected_attempt_state: true, is_host_identity_matched: Some(true), action: "confirm-and-commit-ready".into() },
        ]
    }

    #[test]
    fn decides_mux_ready_matrix() {
        let run = |attempt_id: i64, current_attempt_id: Option<i64>, ready_committed: bool, state: &str, hello: bool, actual: Option<&str>| {
            cli_connection_mux_ready_admission_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliMuxReadyAdmissionRequest {
                        table: mux_rows(),
                        input: CliMuxReadyAdmissionInput {
                            attempt_id,
                            current_attempt_id,
                            ready_committed,
                            state: state.into(),
                            hello_send_in_flight: hello,
                            expected_daemon_host_id: "host-alpha".into(),
                            actual_daemon_host_id: actual.map(str::to_string),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(2, Some(1), false, "awaiting-mux-ready", false, Some("host-alpha")), "fail-unexpected-mux-ready");
        assert_eq!(run(1, Some(1), true, "awaiting-mux-ready", false, Some("host-alpha")), "fail-unexpected-mux-ready");
        assert_eq!(run(1, Some(1), false, "ready", false, Some("host-alpha")), "fail-unexpected-mux-ready");
        assert_eq!(run(1, Some(1), false, "awaiting-mux-ready", false, Some("host-beta")), "fail-daemon-binding-mismatch");
        assert_eq!(run(1, Some(1), false, "awaiting-mux-ready", false, Some("host-alpha")), "confirm-and-commit-ready");
        assert_eq!(run(1, Some(1), false, "mux-hello", true, None), "confirm-and-commit-ready");
        assert_eq!(run(1, Some(1), false, "mux-hello", false, None), "fail-unexpected-mux-ready");
    }

    fn channel_rows() -> Vec<CliChannelOpenedAdmissionRow> {
        vec![
            CliChannelOpenedAdmissionRow { has_pending_open: false, identity_matches: None, action: "close-unexpected-channel".into() },
            CliChannelOpenedAdmissionRow { has_pending_open: true, identity_matches: Some(false), action: "reject-identity-mismatch".into() },
            CliChannelOpenedAdmissionRow { has_pending_open: true, identity_matches: Some(true), action: "admit-opened-channel".into() },
        ]
    }

    #[test]
    fn decides_channel_opened_matrix() {
        let run = |pending: bool, expected_name: Option<&str>, expected_id: Option<&str>, actual_name: &str, actual_id: Option<&str>| {
            cli_connection_channel_opened_admission_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliChannelOpenedAdmissionRequest {
                        table: channel_rows(),
                        input: CliChannelOpenedAdmissionInput {
                            has_pending_open: pending,
                            expected_session_name: expected_name.map(str::to_string),
                            expected_stable_id: expected_id.map(str::to_string),
                            actual_session_name: actual_name.into(),
                            actual_stable_id: actual_id.map(str::to_string),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false, Some("main"), Some("tmux:$1"), "main", Some("tmux:$1")), "close-unexpected-channel");
        assert_eq!(run(true, Some("main"), Some("tmux:$1"), "other", Some("tmux:$1")), "reject-identity-mismatch");
        assert_eq!(run(true, Some("main"), Some("tmux:$1"), "main", Some("tmux:$2")), "reject-identity-mismatch");
        assert_eq!(run(true, Some("main"), Some("tmux:$1"), "main", Some("tmux:$1")), "admit-opened-channel");
    }

    fn mux_error_rows() -> Vec<CliMuxErrorDispositionRow> {
        vec![
            CliMuxErrorDispositionRow { has_pending_channel_open: true, is_connection_ready: None, action: "reject-pending-channel-open".into() },
            CliMuxErrorDispositionRow { has_pending_channel_open: false, is_connection_ready: Some(false), action: "fail-initial-mux-attempt".into() },
            CliMuxErrorDispositionRow { has_pending_channel_open: false, is_connection_ready: Some(true), action: "fail-ready-connection".into() },
        ]
    }

    #[test]
    fn decides_mux_error_matrix() {
        let run = |pending: bool, state: &str| {
            cli_connection_mux_error_disposition_chips()
                .run(
                    &DEFAULT_CLI_CONNECTION_COLD_POLICY,
                    CliMuxErrorDispositionRequest {
                        table: mux_error_rows(),
                        input: CliMuxErrorDispositionInput {
                            has_pending_channel_open_for_id: pending,
                            state: state.into(),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, "ready"), "reject-pending-channel-open");
        assert_eq!(run(false, "awaiting-mux-ready"), "fail-initial-mux-attempt");
        assert_eq!(run(false, "ready"), "fail-ready-connection");
    }
}
