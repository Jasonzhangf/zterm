// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure WebRTC traversal backend policy (`socket_backends.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/socket-backends-chips.ts`.
//! The TS shell keeps cold-table data/types and delegates every policy decision
//! to these zero-import WASM circuits; WebRTC peers, sockets, timers and DOM
//! wiring stay in the TS backend.

use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct SocketBackendsColdPolicy;

pub const DEFAULT_SOCKET_BACKENDS_COLD_POLICY: SocketBackendsColdPolicy = SocketBackendsColdPolicy;

fn bool_wildcard(expected: Option<bool>, actual: bool) -> bool {
    expected.map_or(true, |value| value == actual)
}

fn string_wildcard(expected: Option<&str>, actual: &str) -> bool {
    expected.map_or(true, |value| value == actual)
}

// ---------------------------------------------------------------------------
// 1. WebRTC readyState projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcReadyStateRow {
    pub is_disposed: bool,
    #[serde(default)]
    pub is_published_and_channel_open: Option<bool>,
    #[serde(default)]
    pub is_channel_closing: Option<bool>,
    #[serde(default)]
    pub is_channel_closed: Option<bool>,
    #[serde(default)]
    pub is_signal_closing: Option<bool>,
    pub ready_state: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcReadyStateHotInput {
    #[serde(default)]
    pub disposed: bool,
    #[serde(default)]
    pub open_published: bool,
    #[serde(default)]
    pub data_channel_ready_state: Option<String>,
    #[serde(default)]
    pub signal_socket_ready_state: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcReadyStateRequest {
    #[serde(default)]
    pub table: Vec<WebRtcReadyStateRow>,
    pub input: WebRtcReadyStateHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcReadyStateOutcome {
    pub ready_state: i64,
}

#[derive(Debug, Clone)]
struct ReadyStateFacts {
    table: Vec<WebRtcReadyStateRow>,
    is_disposed: bool,
    is_published_and_channel_open: bool,
    is_channel_closing: bool,
    is_channel_closed: bool,
    is_signal_closing: bool,
}

fn chip_classify_ready_state(
    _: &SocketBackendsColdPolicy,
    input: WebRtcReadyStateRequest,
) -> Result<ReadyStateFacts, String> {
    let channel_state = input.input.data_channel_ready_state.as_deref().unwrap_or("");
    Ok(ReadyStateFacts {
        table: input.table,
        is_disposed: input.input.disposed,
        is_published_and_channel_open: logic::and(
            input.input.open_published,
            cmp::eq(channel_state, "open"),
        ),
        is_channel_closing: cmp::eq(channel_state, "closing"),
        is_channel_closed: cmp::eq(channel_state, "closed"),
        is_signal_closing: input
            .input
            .signal_socket_ready_state
            .map_or(false, |value| cmp::eq(value, 2)),
    })
}

fn chip_decide_ready_state(
    _: &SocketBackendsColdPolicy,
    facts: ReadyStateFacts,
) -> Result<WebRtcReadyStateOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.is_disposed, facts.is_disposed),
                logic::and(
                    bool_wildcard(row.is_published_and_channel_open, facts.is_published_and_channel_open),
                    logic::and(
                        bool_wildcard(row.is_channel_closing, facts.is_channel_closing),
                        logic::and(
                            bool_wildcard(row.is_channel_closed, facts.is_channel_closed),
                            bool_wildcard(row.is_signal_closing, facts.is_signal_closing),
                        ),
                    ),
                ),
            )
        })
        .ok_or_else(|| "webrtc ready state table has no matching row".to_string())?;
    Ok(WebRtcReadyStateOutcome {
        ready_state: row.ready_state,
    })
}

zterm_chips_chain!(
    pub socket_backends_webrtc_ready_state_chips, CompositeChip< SocketBackendsColdPolicy, WebRtcReadyStateRequest, WebRtcReadyStateOutcome, >,
    chain "socket_backends.webrtc_ready_state", "webrtc_ready_state_request", "webrtc_ready_state_outcome",
    stages [
        ("classify_webrtc_ready_state_facts", "webrtc_ready_state_request", "webrtc_ready_state_facts", chip_classify_ready_state),
        ("decide_webrtc_ready_state_code", "webrtc_ready_state_facts", "webrtc_ready_state_outcome", chip_decide_ready_state),
    ],
);

// ---------------------------------------------------------------------------
// 2. WebRTC resolved route / TURN promotion
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcResolvedRouteRow {
    pub has_peer_connection: bool,
    #[serde(default)]
    pub has_nominated_pair: Option<bool>,
    #[serde(default)]
    pub uses_turn_candidate: Option<bool>,
    #[serde(default)]
    pub candidate_path_is_relay: Option<bool>,
    pub promote_to_rtc_relay: bool,
    pub relay_transport_update: String,
    pub emit_selected_pair: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcResolvedRouteHotInput {
    #[serde(default)]
    pub has_peer_connection: bool,
    #[serde(default)]
    pub stats_succeeded: bool,
    #[serde(default)]
    pub has_selected_pair: bool,
    #[serde(default)]
    pub local_candidate_type: Option<String>,
    #[serde(default)]
    pub remote_candidate_type: Option<String>,
    #[serde(default)]
    pub candidate_path: String,
    #[serde(default)]
    pub current_resolved_path: String,
    #[serde(default)]
    pub current_resolved_relay_transport: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcResolvedRouteRequest {
    #[serde(default)]
    pub table: Vec<WebRtcResolvedRouteRow>,
    pub input: WebRtcResolvedRouteHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcResolvedRouteOutcome {
    pub next_path: String,
    pub next_relay_transport: Option<String>,
    pub emit_selected_pair: bool,
}

#[derive(Debug, Clone)]
struct ResolvedRouteFacts {
    table: Vec<WebRtcResolvedRouteRow>,
    has_peer_connection: bool,
    has_nominated_pair: bool,
    uses_turn_candidate: bool,
    candidate_path_is_relay: bool,
    current_resolved_path: String,
    current_resolved_relay_transport: Option<String>,
}

fn chip_classify_resolved_route(
    _: &SocketBackendsColdPolicy,
    input: WebRtcResolvedRouteRequest,
) -> Result<ResolvedRouteFacts, String> {
    let local_relay = cmp::eq(
        input.input.local_candidate_type.as_deref().unwrap_or(""),
        "relay",
    );
    let remote_relay = cmp::eq(
        input.input.remote_candidate_type.as_deref().unwrap_or(""),
        "relay",
    );
    let has_nominated_pair = logic::and(
        input.input.has_peer_connection,
        logic::and(input.input.stats_succeeded, input.input.has_selected_pair),
    );
    let candidate_path_is_relay = cmp::eq(input.input.candidate_path.as_str(), "rtc-relay");
    Ok(ResolvedRouteFacts {
        table: input.table,
        has_peer_connection: input.input.has_peer_connection,
        has_nominated_pair,
        uses_turn_candidate: logic::or(local_relay, remote_relay),
        candidate_path_is_relay,
        current_resolved_path: input.input.current_resolved_path,
        current_resolved_relay_transport: input.input.current_resolved_relay_transport,
    })
}

fn chip_decide_resolved_route(
    _: &SocketBackendsColdPolicy,
    facts: ResolvedRouteFacts,
) -> Result<WebRtcResolvedRouteOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.has_peer_connection, facts.has_peer_connection),
                logic::and(
                    bool_wildcard(row.has_nominated_pair, facts.has_nominated_pair),
                    logic::and(
                        bool_wildcard(row.uses_turn_candidate, facts.uses_turn_candidate),
                        bool_wildcard(row.candidate_path_is_relay, facts.candidate_path_is_relay),
                    ),
                ),
            )
        })
        .ok_or_else(|| "webrtc resolved route table has no matching row".to_string())?;
    let next_path = mux::mux2_lazy(row
        .promote_to_rtc_relay, (), |_| "rtc-relay".to_string(), |_| facts.current_resolved_path.clone());
    let next_relay_transport = mux::mux2_lazy(cmp::eq(row.relay_transport_update.as_str(), "preserve"), (), |_| facts.current_resolved_relay_transport.clone(), |_| Some(row.relay_transport_update.clone()));
    Ok(WebRtcResolvedRouteOutcome {
        next_path,
        next_relay_transport,
        emit_selected_pair: row.emit_selected_pair,
    })
}

zterm_chips_chain!(
    pub socket_backends_webrtc_route_detect_chips, CompositeChip< SocketBackendsColdPolicy, WebRtcResolvedRouteRequest, WebRtcResolvedRouteOutcome, >,
    chain "socket_backends.webrtc_route_detect", "webrtc_route_detect_request", "webrtc_route_detect_outcome",
    stages [
        ("classify_webrtc_route_detect_facts", "webrtc_route_detect_request", "webrtc_route_detect_facts", chip_classify_resolved_route),
        ("decide_webrtc_resolved_route", "webrtc_route_detect_facts", "webrtc_route_detect_outcome", chip_decide_resolved_route),
    ],
);

// ---------------------------------------------------------------------------
// 3. WebRTC peer connection state transition
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcConnectionStateRow {
    pub state_bucket: String,
    pub action: String,
    #[serde(default)]
    pub close_code: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcConnectionStateHotInput {
    #[serde(default)]
    pub connection_state: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcConnectionStateRequest {
    #[serde(default)]
    pub table: Vec<WebRtcConnectionStateRow>,
    pub input: WebRtcConnectionStateHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcConnectionStateOutcome {
    pub action: String,
    pub close_code: Option<i64>,
}

#[derive(Debug, Clone)]
struct ConnectionStateFacts {
    table: Vec<WebRtcConnectionStateRow>,
    state_bucket: String,
}

fn chip_classify_connection_state(
    _: &SocketBackendsColdPolicy,
    input: WebRtcConnectionStateRequest,
) -> Result<ConnectionStateFacts, String> {
    let raw = input.input.connection_state.unwrap_or_default();
    let known = logic::or(
        cmp::eq(raw.as_str(), "failed"),
        logic::or(
            cmp::eq(raw.as_str(), "closed"),
            logic::or(
                cmp::eq(raw.as_str(), "disconnected"),
                cmp::eq(raw.as_str(), "connected"),
            ),
        ),
    );
    let state_bucket = mux::mux2_lazy(known, (), |_| raw, |_| "other".to_string());
    Ok(ConnectionStateFacts {
        table: input.table,
        state_bucket,
    })
}

fn chip_decide_connection_state(
    _: &SocketBackendsColdPolicy,
    facts: ConnectionStateFacts,
) -> Result<WebRtcConnectionStateOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| string_wildcard(Some(row.state_bucket.as_str()), facts.state_bucket.as_str()))
        .ok_or_else(|| "webrtc connection state table has no matching row".to_string())?;
    Ok(WebRtcConnectionStateOutcome {
        action: row.action.clone(),
        close_code: row.close_code,
    })
}

zterm_chips_chain!(
    pub socket_backends_webrtc_connection_state_chips, CompositeChip< SocketBackendsColdPolicy, WebRtcConnectionStateRequest, WebRtcConnectionStateOutcome, >,
    chain "socket_backends.webrtc_connection_state", "webrtc_connection_state_request", "webrtc_connection_state_outcome",
    stages [
        ("classify_webrtc_connection_state_facts", "webrtc_connection_state_request", "webrtc_connection_state_facts", chip_classify_connection_state),
        ("decide_webrtc_connection_state_action", "webrtc_connection_state_facts", "webrtc_connection_state_outcome", chip_decide_connection_state),
    ],
);

// ---------------------------------------------------------------------------
// 4. WebRTC signaling frame / pending ICE queue
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcSignalFrameRow {
    pub frame_kind: String,
    #[serde(default)]
    pub has_peer_connection: Option<bool>,
    #[serde(default)]
    pub is_eligible_ice_candidate: Option<bool>,
    #[serde(default)]
    pub has_remote_description: Option<bool>,
    #[serde(default)]
    pub pending_queue_is_full: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcSignalFrameHotInput {
    #[serde(default)]
    pub message_type: Option<String>,
    #[serde(default)]
    pub has_peer_connection: bool,
    #[serde(default)]
    pub has_candidate_payload: bool,
    #[serde(default)]
    pub candidate_accepted_by_policy: bool,
    #[serde(default)]
    pub has_remote_description: bool,
    #[serde(default)]
    pub pending_ice_count: i64,
    #[serde(default)]
    pub max_pending_ice_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcSignalFrameRequest {
    #[serde(default)]
    pub table: Vec<WebRtcSignalFrameRow>,
    pub input: WebRtcSignalFrameHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcSignalFrameOutcome {
    pub action: String,
}

#[derive(Debug, Clone)]
struct SignalFrameFacts {
    table: Vec<WebRtcSignalFrameRow>,
    frame_kind: String,
    has_peer_connection: bool,
    is_eligible_ice_candidate: bool,
    has_remote_description: bool,
    pending_queue_is_full: bool,
}

fn chip_classify_signal_frame(
    _: &SocketBackendsColdPolicy,
    input: WebRtcSignalFrameRequest,
) -> Result<SignalFrameFacts, String> {
    let raw_type = input.input.message_type.unwrap_or_default();
    let known = logic::or(
        cmp::eq(raw_type.as_str(), "rtc-error"),
        logic::or(
            cmp::eq(raw_type.as_str(), "rtc-answer"),
            cmp::eq(raw_type.as_str(), "rtc-candidate"),
        ),
    );
    let frame_kind = mux::mux2_lazy(known, (), |_| raw_type, |_| "other".to_string());
    let is_eligible_ice_candidate = logic::and(
        input.input.has_peer_connection,
        logic::and(
            input.input.has_candidate_payload,
            input.input.candidate_accepted_by_policy,
        ),
    );
    Ok(SignalFrameFacts {
        table: input.table,
        frame_kind,
        has_peer_connection: input.input.has_peer_connection,
        is_eligible_ice_candidate,
        has_remote_description: input.input.has_remote_description,
        pending_queue_is_full: input.input.pending_ice_count >= input.input.max_pending_ice_count,
    })
}

fn chip_decide_signal_frame(
    _: &SocketBackendsColdPolicy,
    facts: SignalFrameFacts,
) -> Result<WebRtcSignalFrameOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                string_wildcard(Some(row.frame_kind.as_str()), facts.frame_kind.as_str()),
                logic::and(
                    bool_wildcard(row.has_peer_connection, facts.has_peer_connection),
                    logic::and(
                        bool_wildcard(row.is_eligible_ice_candidate, facts.is_eligible_ice_candidate),
                        logic::and(
                            bool_wildcard(row.has_remote_description, facts.has_remote_description),
                            bool_wildcard(row.pending_queue_is_full, facts.pending_queue_is_full),
                        ),
                    ),
                ),
            )
        })
        .ok_or_else(|| "webrtc signal frame table has no matching row".to_string())?;
    Ok(WebRtcSignalFrameOutcome {
        action: row.action.clone(),
    })
}

zterm_chips_chain!(
    pub socket_backends_webrtc_signal_frame_chips, CompositeChip< SocketBackendsColdPolicy, WebRtcSignalFrameRequest, WebRtcSignalFrameOutcome, >,
    chain "socket_backends.webrtc_signal_frame", "webrtc_signal_frame_request", "webrtc_signal_frame_outcome",
    stages [
        ("classify_webrtc_signal_frame_facts", "webrtc_signal_frame_request", "webrtc_signal_frame_facts", chip_classify_signal_frame),
        ("decide_webrtc_signal_frame_action", "webrtc_signal_frame_facts", "webrtc_signal_frame_outcome", chip_decide_signal_frame),
    ],
);

#[cfg(test)]
#[path = "socket_backends_tests_test.rs"]
mod tests;
