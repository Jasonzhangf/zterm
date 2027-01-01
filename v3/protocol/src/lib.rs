//! zterm v3 pure wire protocol, fail-closed handshake negotiation, and typed terminal errors.
//!
//! Guarantees:
//! - Exact `PROTOCOL_MAJOR_VERSION` (3) and `REX_API_REVISION` (24) match on handshake.
//! - Zero legacy compatibility fields (`#[serde(deny_unknown_fields)]` on wire envelopes).
//! - Strict lane separation: control facts travel on `mux-target-message`; session business traffic
//!   travels on `mux-channel-message` / `mux-channel-binary`.
//! - Typed terminal errors distinguish whole-transport termination (`TRANSPORT_CLOSED`) from peer
//!   channel close (`TERMINAL_CHANNEL_CLOSED`).

use pipeline_runtime::operators::{
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    lut,
    mux::mux2_owned,
    parse_gate::{prefix_route_lut, PrefixRouteRow},
};
use serde::{Deserialize, Serialize};

/// Canonical zterm v3 wire protocol major version (fail-closed on any mismatch).
pub const PROTOCOL_MAJOR_VERSION: u16 = 3;

/// Canonical Rex API revision enforced during v3 capability negotiation.
pub const REX_API_REVISION: u32 = 24;

/// Leading magic bytes identifying binary v3 framed packets.
pub const WIRE_MAGIC: &[u8; 4] = b"ZTV3";

/// Baseline capabilities required for every v3 session.
pub const REQUIRED_V3_CAPABILITIES: &[&str] = &[
    "mux-v3",
    "typed-errors",
    "control-data-split",
];

// -----------------------------------------------------------------------------
// Handshake Negotiation (Fail-Closed, Zero Legacy Fields)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HandshakeHello {
    pub protocol_major: u16,
    pub rex_api_revision: u32,
    pub client_instance_id: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HandshakeAccept {
    pub protocol_major: u16,
    pub rex_api_revision: u32,
    pub server_host_id: String,
    pub granted_capabilities: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HandshakeRejectCode {
    EmptyClientId,
    VersionMismatch,
    RexRevisionMismatch,
    MissingCapability,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HandshakeReject {
    pub code: HandshakeRejectCode,
    pub expected_major: u16,
    pub actual_major: u16,
    pub expected_rex_revision: u32,
    pub actual_rex_revision: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing_capability: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", content = "payload", rename_all = "kebab-case")]
pub enum HandshakeOutcome {
    Accept(HandshakeAccept),
    Reject(HandshakeReject),
}

// @table:decisions id=zterm_v3_protocol.handshake_decide hit=unique
const HANDSHAKE_DECISION_ROWS: &[FlagRow<Option<HandshakeRejectCode>, 4>] = &[
    // [client_id_non_empty, major_matches, rex_matches, caps_satisfied]
    FlagRow { when: [NOT, ANY, ANY, ANY], out: Some(HandshakeRejectCode::EmptyClientId) },
    FlagRow { when: [IS, NOT, ANY, ANY], out: Some(HandshakeRejectCode::VersionMismatch) },
    FlagRow { when: [IS, IS, NOT, ANY], out: Some(HandshakeRejectCode::RexRevisionMismatch) },
    FlagRow { when: [IS, IS, IS, NOT], out: Some(HandshakeRejectCode::MissingCapability) },
    FlagRow { when: [IS, IS, IS, IS], out: None },
];

const HANDSHAKE_DECISION_POLICY: FlagRowPolicy<'static, Option<HandshakeRejectCode>, 4> =
    FlagRowPolicy { rules: HANDSHAKE_DECISION_ROWS };

// @table:protocols id=zterm_v3_protocol.handshake_reject_messages direction=wire
const HANDSHAKE_REJECT_MESSAGES: &[(HandshakeRejectCode, &str)] = &[
    (HandshakeRejectCode::EmptyClientId, "handshake rejected: clientInstanceId must be non-empty"),
    (HandshakeRejectCode::VersionMismatch, "handshake rejected: protocol major version mismatch"),
    (HandshakeRejectCode::RexRevisionMismatch, "handshake rejected: Rex API revision mismatch"),
    (HandshakeRejectCode::MissingCapability, "handshake rejected: required capability missing or unsupported"),
];

/// Evaluate a v3 `HandshakeHello` strictly via declarative flag/lookup tables.
///
/// Fails closed on empty client identity, non-v3 major version, mismatched Rex API revision,
/// or any missing/unsupported required capability.
pub fn negotiate_handshake(
    hello: &HandshakeHello,
    server_host_id: &str,
    required_capabilities: &[&str],
    supported_capabilities: &[&str],
) -> HandshakeOutcome {
    let client_has = |cap: &str| hello.capabilities.iter().any(|item| item == cap);
    let server_has = |cap: &str| supported_capabilities.iter().any(|item| *item == cap);

    let first_missing = required_capabilities
        .iter()
        .copied()
        .find(|cap| !(client_has(cap) && server_has(cap)))
        .map(str::to_owned);

    let facts = [
        !hello.client_instance_id.trim().is_empty(),
        hello.protocol_major == PROTOCOL_MAJOR_VERSION,
        hello.rex_api_revision == REX_API_REVISION,
        first_missing.is_none(),
    ];

    let decision = HANDSHAKE_DECISION_POLICY
        .decide(facts)
        .unwrap_or(Some(HandshakeRejectCode::VersionMismatch));

    let granted_capabilities: Vec<String> = hello
        .capabilities
        .iter()
        .filter(|cap| server_has(cap.as_str()))
        .cloned()
        .collect();

    let reject_code = decision.unwrap_or(HandshakeRejectCode::VersionMismatch);
    let reject_message = lut::lookup_value(HANDSHAKE_REJECT_MESSAGES, &reject_code)
        .ok()
        .flatten()
        .unwrap_or("handshake rejected")
        .to_owned();

    mux2_owned(
        decision.is_none(),
        HandshakeOutcome::Accept(HandshakeAccept {
            protocol_major: PROTOCOL_MAJOR_VERSION,
            rex_api_revision: REX_API_REVISION,
            server_host_id: server_host_id.to_owned(),
            granted_capabilities,
        }),
        HandshakeOutcome::Reject(HandshakeReject {
            code: reject_code,
            expected_major: PROTOCOL_MAJOR_VERSION,
            actual_major: hello.protocol_major,
            expected_rex_revision: REX_API_REVISION,
            actual_rex_revision: hello.rex_api_revision,
            missing_capability: mux2_owned(
                reject_code == HandshakeRejectCode::MissingCapability,
                first_missing,
                None,
            ),
            message: reject_message,
        }),
    )
}

// -----------------------------------------------------------------------------
// Typed Terminal Errors (Transport Loss vs Channel Close)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TerminalErrorCode {
    TransportClosed,
    TerminalChannelClosed,
}

// @table:protocols id=zterm_v3_protocol.error_codes direction=wire
pub const TERMINAL_ERROR_CODES: &[(TerminalErrorCode, &str)] = &[
    (TerminalErrorCode::TransportClosed, "TRANSPORT_CLOSED"),
    (TerminalErrorCode::TerminalChannelClosed, "TERMINAL_CHANNEL_CLOSED"),
];

impl TerminalErrorCode {
    pub fn as_wire_str(self) -> &'static str {
        lut::lookup_value(TERMINAL_ERROR_CODES, &self)
            .ok()
            .flatten()
            .unwrap_or("TRANSPORT_CLOSED")
    }
}

/// Whole-transport termination fact (`TRANSPORT_CLOSED`). Never downgrade to channel close.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("TRANSPORT_CLOSED (gen={transport_generation}): {reason}")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TransportClosedError {
    pub code: TerminalErrorCode,
    pub transport_generation: u64,
    pub reason: String,
}

impl TransportClosedError {
    pub fn new(transport_generation: u64, reason: impl Into<String>) -> Self {
        Self {
            code: TerminalErrorCode::TransportClosed,
            transport_generation,
            reason: reason.into(),
        }
    }

    pub fn wire_code(&self) -> &'static str {
        self.code.as_wire_str()
    }
}

/// Peer/session channel termination fact (`TERMINAL_CHANNEL_CLOSED`). Keeps transport alive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("TERMINAL_CHANNEL_CLOSED (channel={channel_id}): {reason}")]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminalChannelError {
    pub code: TerminalErrorCode,
    pub channel_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_status: Option<i32>,
    pub reason: String,
}

impl TerminalChannelError {
    pub fn new(
        channel_id: impl Into<String>,
        exit_status: Option<i32>,
        reason: impl Into<String>,
    ) -> Self {
        Self {
            code: TerminalErrorCode::TerminalChannelClosed,
            channel_id: channel_id.into(),
            exit_status,
            reason: reason.into(),
        }
    }

    pub fn wire_code(&self) -> &'static str {
        self.code.as_wire_str()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[serde(tag = "kind", content = "detail", rename_all = "kebab-case")]
pub enum TerminalError {
    #[error(transparent)]
    TransportClosed(TransportClosedError),
    #[error(transparent)]
    ChannelClosed(TerminalChannelError),
}

impl TerminalError {
    pub fn is_transport_loss(&self) -> bool {
        matches!(self, Self::TransportClosed(_))
    }

    pub fn code(&self) -> TerminalErrorCode {
        mux2_owned(
            self.is_transport_loss(),
            TerminalErrorCode::TransportClosed,
            TerminalErrorCode::TerminalChannelClosed,
        )
    }

    pub fn wire_code(&self) -> &'static str {
        self.code().as_wire_str()
    }
}

// -----------------------------------------------------------------------------
// Pure v3 Wire Frames (Strict Control / Data Plane Separation)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TerminalBackend {
    Tmux,
    Herdr,
    Rex,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WidthMode {
    MirrorFixed,
    AdaptivePhone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MuxBinaryStreamKind {
    TerminalBytes,
    FileChunk,
    MediaPacket,
    AudioPacket,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MuxChannelBinaryFrame {
    pub channel_id: String,
    pub stream_kind: MuxBinaryStreamKind,
    pub sequence: u64,
    pub payload: Vec<u8>,
}

/// Control-plane and target-scoped messages carried exclusively inside `mux-target-message`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "kebab-case", deny_unknown_fields)]
pub enum MuxTargetMessage {
    ListSessions { backend: TerminalBackend },
    SessionsCatalog { session_keys: Vec<String> },
    SessionCreate { session_key: String, cwd: Option<String>, idempotency_key: String },
    SessionRemoved { session_key: String },
    TerminalSnapshotRequest { request_id: String, session_key: String, backend: TerminalBackend },
    TerminalSnapshotResult { request_id: String, session_key: String, text: String },
    RemoteWindowTargetsRequest { request_id: String },
    RemoteWindowTargetsResponse { request_id: String, targets: Vec<serde_json::Value> },
    ScheduleState { revision: u64, jobs: Vec<serde_json::Value> },
    ScheduleEvent { revision: u64, job_id: String, status: String },
    ScheduleError { job_id: String, code: String, message: String },
    StreamSignaling { stream_id: String, signal_kind: String, body: serde_json::Value },
    HostOperation { op: String, body: serde_json::Value },
}

/// Session-bound business traffic carried exclusively inside `mux-channel-message`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "kebab-case", deny_unknown_fields)]
pub enum MuxChannelMessage {
    Input { data: String },
    ReliableInput { sequence: u64, idempotency_key: String, data: String },
    InputAck { ack_sequence: u64 },
    Resize { cols: u16, rows: u16, width_mode: WidthMode },
    BodySubscription { subscribed: bool, cols: u16, rows: u16, width_mode: WidthMode },
    BufferHeadRequest,
    BufferHead { revision: u64, total_lines: u32, cols: u16, rows: u16 },
    BufferSyncRequest { revision: u64, start_index: u32, end_index: u32 },
    BufferSyncChunk {
        revision: u64,
        frame_chunk_index: u32,
        frame_chunk_count: u32,
        frame_start_index: u32,
        frame_end_index: u32,
        lines: Vec<String>,
    },
    SessionActivity { revision: u64, active: bool },
}

/// Client-to-server wire frame on a v3 mux transport (no raw non-mux bridge messages allowed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "kebab-case", deny_unknown_fields)]
pub enum TerminalMuxClientFrame {
    MuxHello(HandshakeHello),
    MuxPing { sent_mono_ms: u64 },
    MuxChannelOpen {
        channel_id: String,
        session_key: String,
        backend: TerminalBackend,
        cols: u16,
        rows: u16,
        width_mode: WidthMode,
        body_subscribed: bool,
    },
    MuxChannelClose { channel_id: String },
    MuxTargetMessage {
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        message: MuxTargetMessage,
    },
    MuxChannelMessage {
        channel_id: String,
        message: MuxChannelMessage,
    },
    MuxChannelBinary(MuxChannelBinaryFrame),
}

/// Server-to-client wire frame on a v3 mux transport (no raw non-mux bridge messages allowed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "kebab-case", deny_unknown_fields)]
pub enum TerminalMuxServerFrame {
    MuxAccept(HandshakeAccept),
    MuxReject(HandshakeReject),
    MuxPong { sent_mono_ms: u64, server_mono_ms: u64 },
    MuxChannelOpened { channel_id: String, stable_id: String },
    MuxChannelClosed { channel_id: String, error: TerminalChannelError },
    MuxTargetMessage {
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        message: MuxTargetMessage,
    },
    MuxChannelMessage {
        channel_id: String,
        message: MuxChannelMessage,
    },
    MuxChannelBinary(MuxChannelBinaryFrame),
    MuxTransportError(TransportClosedError),
}

// -----------------------------------------------------------------------------
// Binary Prefix Framing Dispatch Table
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireFrameLane {
    BinaryV3,
    JsonMuxFrame,
}

// @table:protocols id=zterm_v3_protocol.frame_prefix_routes direction=req_in
pub const WIRE_FRAME_PREFIX_ROUTES: &[PrefixRouteRow<WireFrameLane>] = &[
    PrefixRouteRow { prefix: WIRE_MAGIC, action: WireFrameLane::BinaryV3 },
    PrefixRouteRow { prefix: b"{", action: WireFrameLane::JsonMuxFrame },
];

/// Route raw transport bytes into `BinaryV3` or `JsonMuxFrame` via `parse_gate::prefix_route_lut`.
pub fn classify_wire_frame_prefix(frame: &[u8]) -> Result<WireFrameLane, &'static str> {
    prefix_route_lut(WIRE_FRAME_PREFIX_ROUTES, frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_hello() -> HandshakeHello {
        HandshakeHello {
            protocol_major: PROTOCOL_MAJOR_VERSION,
            rex_api_revision: REX_API_REVISION,
            client_instance_id: "client-abc".to_owned(),
            capabilities: REQUIRED_V3_CAPABILITIES.iter().map(|s| (*s).to_owned()).collect(),
        }
    }

    #[test]
    fn handshake_accepts_exact_v3_and_capabilities() {
        let out = negotiate_handshake(
            &valid_hello(),
            "host-1",
            REQUIRED_V3_CAPABILITIES,
            REQUIRED_V3_CAPABILITIES,
        );
        match out {
            HandshakeOutcome::Accept(acc) => {
                assert_eq!(acc.protocol_major, 3);
                assert_eq!(acc.rex_api_revision, 24);
                assert_eq!(acc.server_host_id, "host-1");
                assert_eq!(acc.granted_capabilities.len(), REQUIRED_V3_CAPABILITIES.len());
            }
            other => panic!("expected Accept, got {other:?}"),
        }
    }

    #[test]
    fn handshake_rejects_version_mismatch_fail_closed() {
        for bad_major in [1u16, 2, 4] {
            let mut hello = valid_hello();
            hello.protocol_major = bad_major;
            let out = negotiate_handshake(
                &hello,
                "host-1",
                REQUIRED_V3_CAPABILITIES,
                REQUIRED_V3_CAPABILITIES,
            );
            match out {
                HandshakeOutcome::Reject(rej) => {
                    assert_eq!(rej.code, HandshakeRejectCode::VersionMismatch);
                    assert_eq!(rej.expected_major, 3);
                    assert_eq!(rej.actual_major, bad_major);
                }
                other => panic!("expected Reject for major {bad_major}, got {other:?}"),
            }
        }
    }

    #[test]
    fn handshake_rejects_rex_revision_mismatch() {
        let mut hello = valid_hello();
        hello.rex_api_revision = 23;
        let out = negotiate_handshake(
            &hello,
            "host-1",
            REQUIRED_V3_CAPABILITIES,
            REQUIRED_V3_CAPABILITIES,
        );
        match out {
            HandshakeOutcome::Reject(rej) => {
                assert_eq!(rej.code, HandshakeRejectCode::RexRevisionMismatch);
                assert_eq!(rej.expected_rex_revision, 24);
                assert_eq!(rej.actual_rex_revision, 23);
            }
            other => panic!("expected RexRevisionMismatch, got {other:?}"),
        }
    }

    #[test]
    fn handshake_rejects_missing_or_unsupported_capability() {
        let mut hello = valid_hello();
        hello.capabilities.retain(|c| c != "typed-errors");
        let out = negotiate_handshake(
            &hello,
            "host-1",
            REQUIRED_V3_CAPABILITIES,
            REQUIRED_V3_CAPABILITIES,
        );
        match out {
            HandshakeOutcome::Reject(rej) => {
                assert_eq!(rej.code, HandshakeRejectCode::MissingCapability);
                assert_eq!(rej.missing_capability.as_deref(), Some("typed-errors"));
            }
            other => panic!("expected MissingCapability, got {other:?}"),
        }

        let out_srv = negotiate_handshake(
            &valid_hello(),
            "host-1",
            REQUIRED_V3_CAPABILITIES,
            &["mux-v3", "typed-errors"],
        );
        match out_srv {
            HandshakeOutcome::Reject(rej) => {
                assert_eq!(rej.code, HandshakeRejectCode::MissingCapability);
                assert_eq!(rej.missing_capability.as_deref(), Some("control-data-split"));
            }
            other => panic!("expected MissingCapability from server, got {other:?}"),
        }
    }

    #[test]
    fn handshake_rejects_empty_client_id() {
        let mut hello = valid_hello();
        hello.client_instance_id = "   ".to_owned();
        let out = negotiate_handshake(
            &hello,
            "host-1",
            REQUIRED_V3_CAPABILITIES,
            REQUIRED_V3_CAPABILITIES,
        );
        assert!(matches!(
            out,
            HandshakeOutcome::Reject(HandshakeReject {
                code: HandshakeRejectCode::EmptyClientId,
                ..
            })
        ));
    }

    #[test]
    fn handshake_rejects_legacy_unknown_fields() {
        let legacy_json = r#"{
            "protocolMajor": 3,
            "rexApiRevision": 24,
            "clientInstanceId": "c1",
            "capabilities": ["mux-v3", "typed-errors", "control-data-split"],
            "sessionTransportToken": "legacy-token"
        }"#;
        assert!(serde_json::from_str::<HandshakeHello>(legacy_json).is_err());
    }

    #[test]
    fn wire_frames_separate_target_control_from_channel_business() {
        let target = TerminalMuxServerFrame::MuxTargetMessage {
            request_id: Some("req-1".to_owned()),
            message: MuxTargetMessage::SessionsCatalog {
                session_keys: vec!["main".to_owned()],
            },
        };
        let target_json = serde_json::to_value(&target).expect("serialize target frame");
        assert_eq!(target_json["type"], "mux-target-message");

        let channel = TerminalMuxServerFrame::MuxChannelMessage {
            channel_id: "ch-1".to_owned(),
            message: MuxChannelMessage::InputAck { ack_sequence: 7 },
        };
        let channel_json = serde_json::to_value(&channel).expect("serialize channel frame");
        assert_eq!(channel_json["type"], "mux-channel-message");

        let binary = TerminalMuxServerFrame::MuxChannelBinary(MuxChannelBinaryFrame {
            channel_id: "ch-1".to_owned(),
            stream_kind: MuxBinaryStreamKind::FileChunk,
            sequence: 3,
            payload: vec![1, 2, 3],
        });
        let binary_json = serde_json::to_value(&binary).expect("serialize binary frame");
        assert_eq!(binary_json["type"], "mux-channel-binary");

        let raw_legacy = r#"{"type":"buffer-head","payload":{"revision":1}}"#;
        assert!(serde_json::from_str::<TerminalMuxServerFrame>(raw_legacy).is_err());
    }

    #[test]
    fn typed_terminal_errors_separate_transport_loss_from_channel_close() {
        let transport_err = TerminalError::TransportClosed(TransportClosedError::new(
            42,
            "ice failed",
        ));
        let channel_err = TerminalError::ChannelClosed(TerminalChannelError::new(
            "ch-9",
            Some(0),
            "pane exited",
        ));

        assert!(transport_err.is_transport_loss());
        assert_eq!(transport_err.code(), TerminalErrorCode::TransportClosed);
        assert_eq!(transport_err.wire_code(), "TRANSPORT_CLOSED");

        assert!(!channel_err.is_transport_loss());
        assert_eq!(channel_err.code(), TerminalErrorCode::TerminalChannelClosed);
        assert_eq!(channel_err.wire_code(), "TERMINAL_CHANNEL_CLOSED");

        let transport_json = serde_json::to_value(&transport_err).expect("serialize transport err");
        let channel_json = serde_json::to_value(&channel_err).expect("serialize channel err");
        assert_eq!(transport_json["kind"], "transport-closed");
        assert_eq!(channel_json["kind"], "channel-closed");
    }

    #[test]
    fn prefix_route_classifies_binary_v3_and_json() {
        assert_eq!(classify_wire_frame_prefix(b"ZTV3\x00\x01"), Ok(WireFrameLane::BinaryV3));
        assert_eq!(classify_wire_frame_prefix(b"{\"type\":\"mux-ping\"}"), Ok(WireFrameLane::JsonMuxFrame));
        assert!(classify_wire_frame_prefix(b"LEGACY").is_err());
    }
}
