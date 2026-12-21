use crate::config::DaemonConfig;
use crate::operators::delivery::{DeliveryManager, EnqueueDeliveryRequest};
use crate::operators::media_bridge::{is_media_message, is_target_lane_media_reply, MediaBridge};
use crate::skeleton::protocol::{
    unwrap_mux_envelope, wrap_mux_envelope, MuxConnectionState, MuxReplyLane, OutboundFrame,
};
use crate::skeleton::relay::RelaySignalPayload;
use crate::operators::pty::PtyManager;
use crate::operators::public_v1::{v1_router, PublicV1Runtime};
use crate::operators::remote_window_catalog::{CatalogRequests, RemoteWindowCatalog};
use crate::operators::windows_unlock::{is_unlock_message, UnlockRequests, WindowsUnlockManager};
use crate::operators::transfer::{
    async_stream_reader, is_safe_path_segment, options_cors_response, parse_byte_range,
    FileDownloadQuery, RemoteTransferQuery, RemoteTransferStatusQuery, TransferManager,
};
use axum::body::Body;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use pipeline_runtime::ontology::CompositeChip;
use serde::Deserialize;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsAuthDecision {
    AllowEmptyPolicy,
    AllowBearer,
    AllowQuery,
    DenyUnauthorized,
}

#[derive(Debug, Clone, Copy)]
pub struct WsAuthDecisionRule {
    pub expected_empty: Option<bool>,
    pub bearer_matches: Option<bool>,
    pub query_matches: Option<bool>,
    pub decision: WsAuthDecision,
}

// @table:decisions object=WsTransportPolicy module=daemon_lite
pub const WS_AUTH_DECISION_RULES: &[WsAuthDecisionRule] = &[
    WsAuthDecisionRule { expected_empty: Some(true), bearer_matches: None, query_matches: None, decision: WsAuthDecision::AllowEmptyPolicy },
    WsAuthDecisionRule { expected_empty: Some(false), bearer_matches: Some(true), query_matches: None, decision: WsAuthDecision::AllowBearer },
    WsAuthDecisionRule { expected_empty: Some(false), bearer_matches: Some(false), query_matches: Some(true), decision: WsAuthDecision::AllowQuery },
    WsAuthDecisionRule { expected_empty: Some(false), bearer_matches: Some(false), query_matches: Some(false), decision: WsAuthDecision::DenyUnauthorized },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsInnerDispatchRoute {
    CatalogTargets,
    Unlock,
    DiagnosticsUpload,
    Delivery,
    Transfer,
    Media,
    MuxCore,
}

#[derive(Debug, Clone, Copy)]
pub struct WsInnerDispatchRule {
    pub match_key: &'static str,
    pub route: WsInnerDispatchRoute,
}

// @table:decisions object=WsTransportPolicy module=daemon_lite
pub const WS_INNER_DISPATCH_RULES: &[WsInnerDispatchRule] = &[
    WsInnerDispatchRule { match_key: "remote-window-targets-request", route: WsInnerDispatchRoute::CatalogTargets },
    WsInnerDispatchRule { match_key: "unlock", route: WsInnerDispatchRoute::Unlock },
    WsInnerDispatchRule { match_key: "diagnostics-report-upload", route: WsInnerDispatchRoute::DiagnosticsUpload },
    WsInnerDispatchRule { match_key: "delivery", route: WsInnerDispatchRoute::Delivery },
    WsInnerDispatchRule { match_key: "transfer", route: WsInnerDispatchRoute::Transfer },
    WsInnerDispatchRule { match_key: "media", route: WsInnerDispatchRoute::Media },
    WsInnerDispatchRule { match_key: "mux-core", route: WsInnerDispatchRoute::MuxCore },
];

#[derive(Debug, Clone, Copy)]
pub struct UpdateContentTypeRule {
    pub extension: Option<&'static str>,
    pub content_type: &'static str,
}

// @table:decisions object=WsTransportPolicy module=daemon_lite
pub const UPDATE_CONTENT_TYPE_RULES: &[UpdateContentTypeRule] = &[
    UpdateContentTypeRule { extension: Some(".json"), content_type: "application/json; charset=utf-8" },
    UpdateContentTypeRule { extension: Some(".apk"), content_type: "application/vnd.android.package-archive" },
    UpdateContentTypeRule { extension: None, content_type: "application/octet-stream" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateFileRangePlan {
    Full200,
    Partial206,
    Unsatisfiable416,
}

#[derive(Debug, Clone, Copy)]
pub struct HttpRangeResponseRule {
    pub has_range_header: bool,
    pub range_parsed: Option<bool>,
    pub plan: UpdateFileRangePlan,
}

// @table:decisions object=WsTransportPolicy module=daemon_lite
pub const HTTP_RANGE_RESPONSE_RULES: &[HttpRangeResponseRule] = &[
    HttpRangeResponseRule { has_range_header: false, range_parsed: None, plan: UpdateFileRangePlan::Full200 },
    HttpRangeResponseRule { has_range_header: true, range_parsed: Some(true), plan: UpdateFileRangePlan::Partial206 },
    HttpRangeResponseRule { has_range_header: true, range_parsed: Some(false), plan: UpdateFileRangePlan::Unsatisfiable416 },
];

#[derive(Debug, Clone, Copy)]
pub struct MediaReplyLaneRule {
    pub is_channel_lane: bool,
    pub is_target_lane_reply: Option<bool>,
    pub emit_on_target: bool,
}

// @table:decisions object=WsTransportPolicy module=daemon_lite
pub const MEDIA_REPLY_LANE_RULES: &[MediaReplyLaneRule] = &[
    MediaReplyLaneRule { is_channel_lane: false, is_target_lane_reply: None, emit_on_target: true },
    MediaReplyLaneRule { is_channel_lane: true, is_target_lane_reply: Some(true), emit_on_target: true },
    MediaReplyLaneRule { is_channel_lane: true, is_target_lane_reply: Some(false), emit_on_target: false },
];

#[derive(Debug, Clone, Copy)]
pub struct WsTransportPolicyTable {
    pub auth_rules: &'static [WsAuthDecisionRule],
    pub dispatch_rules: &'static [WsInnerDispatchRule],
    pub max_diagnostics_reports: usize,
}

pub const DEFAULT_WS_TRANSPORT_POLICY: WsTransportPolicyTable = WsTransportPolicyTable {
    auth_rules: WS_AUTH_DECISION_RULES,
    dispatch_rules: WS_INNER_DISPATCH_RULES,
    max_diagnostics_reports: 20,
};

#[derive(Debug, Clone, Copy)]
pub struct WsAuthInput<'a> {
    pub auth_header: Option<&'a str>,
    pub query_token: Option<&'a str>,
    pub expected_token: &'a str,
}

#[derive(Debug, Clone, Copy)]
pub struct WsAuthFacts {
    pub expected_empty: bool,
    pub bearer_matches: bool,
    pub query_matches: bool,
}

fn chip_extract_token_match_facts(
    _cold: &WsTransportPolicyTable,
    input: WsAuthInput<'_>,
) -> Result<WsAuthFacts, String> {
    let bearer_matches = input.auth_header.is_some_and(|h| {
        h.strip_prefix("Bearer ")
            .or_else(|| h.strip_prefix("bearer "))
            .is_some_and(|t| t.trim() == input.expected_token)
    });
    let query_matches = input.query_token.is_some_and(|t| t == input.expected_token);
    Ok(WsAuthFacts {
        expected_empty: input.expected_token.is_empty(),
        bearer_matches,
        query_matches,
    })
}

fn chip_authorize_ws_request(
    cold: &WsTransportPolicyTable,
    facts: WsAuthFacts,
) -> Result<WsAuthDecision, String> {
    let decision = table_engine::decide(
        cold.auth_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.expected_empty.is_none_or(|v| v == facts.expected_empty)
                && r.bearer_matches.is_none_or(|v| v == facts.bearer_matches)
                && r.query_matches.is_none_or(|v| v == facts.query_matches)
        },
        |r| Ok(r.decision),
    )
    .map_err(str::to_string)?[0];
    Ok(decision)
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn ws_auth_pipeline<'a>(
) -> impl CompositeChip<WsTransportPolicyTable, WsAuthInput<'a>, WsAuthDecision> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.ws.auth_and_route",
        "auth_request",
        "auth_decision",
        [
            Chip::new(
                "extract_token_match_facts",
                "auth_request",
                "token_facts",
                Effect::Pure,
                chip_extract_token_match_facts,
            ),
            Chip::new(
                "authorize_ws_request",
                "token_facts",
                "auth_decision",
                Effect::Pure,
                chip_authorize_ws_request,
            ),
        ],
    )
}

pub(crate) fn ws_auth_inspection() -> pipeline_runtime::ontology::Inspection {
    ws_auth_pipeline().inspect()
}

#[derive(Debug, Clone, Copy)]
pub struct WsInboundInput<'a> {
    pub inner_type: &'a str,
}

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedInboundKey {
    pub match_key: &'static str,
}

fn chip_classify_mux_inbound(
    _cold: &WsTransportPolicyTable,
    input: WsInboundInput<'_>,
) -> Result<ClassifiedInboundKey, String> {
    let match_key = if input.inner_type == "remote-window-targets-request" {
        "remote-window-targets-request"
    } else if is_unlock_message(input.inner_type) {
        "unlock"
    } else if input.inner_type == "diagnostics-report-upload" {
        "diagnostics-report-upload"
    } else if DeliveryManager::is_delivery_message(input.inner_type) {
        "delivery"
    } else if TransferManager::is_transfer_message(input.inner_type) {
        "transfer"
    } else if is_media_message(input.inner_type) {
        "media"
    } else {
        "mux-core"
    };
    Ok(ClassifiedInboundKey { match_key })
}

fn chip_decide_inbound_route(
    cold: &WsTransportPolicyTable,
    classified: ClassifiedInboundKey,
) -> Result<WsInnerDispatchRoute, String> {
    let rule = table_engine::find_rule(cold.dispatch_rules, |r| {
        r.match_key == classified.match_key
    })
    .map_err(str::to_string)?;
    Ok(rule.map_or(WsInnerDispatchRoute::MuxCore, |r| r.route))
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn ws_dispatch_inbound_pipeline<'a>(
) -> impl CompositeChip<WsTransportPolicyTable, WsInboundInput<'a>, WsInnerDispatchRoute> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.ws.dispatch_inbound",
        "inbound_frame",
        "dispatch_plan",
        [
            Chip::new(
                "classify_mux_inbound",
                "inbound_frame",
                "classified_key",
                Effect::Pure,
                chip_classify_mux_inbound,
            ),
            Chip::new(
                "decide_inbound_route",
                "classified_key",
                "dispatch_plan",
                Effect::Pure,
                chip_decide_inbound_route,
            ),
        ],
    )
}

pub(crate) fn ws_dispatch_inbound_inspection() -> pipeline_runtime::ontology::Inspection {
    ws_dispatch_inbound_pipeline().inspect()
}

pub fn resolve_update_content_type(filename: &str) -> &'static str {
    table_engine::decide(
        UPDATE_CONTENT_TYPE_RULES,
        table_engine::Mode::Ordered,
        |r| r.extension.is_none_or(|ext| filename.ends_with(ext)),
        |r| Ok(r.content_type),
    )
    .map(|p| p[0])
    .unwrap_or("application/octet-stream")
}

pub fn resolve_http_range_plan(has_range_header: bool, range_parsed: bool) -> UpdateFileRangePlan {
    table_engine::decide(
        HTTP_RANGE_RESPONSE_RULES,
        table_engine::Mode::Ordered,
        |r| {
            r.has_range_header == has_range_header
                && r.range_parsed.is_none_or(|v| v == range_parsed)
        },
        |r| Ok(r.plan),
    )
    .map(|p| p[0])
    .unwrap_or(UpdateFileRangePlan::Full200)
}

fn wrap_media_reply(lane: &MuxReplyLane, media_reply: serde_json::Value) -> serde_json::Value {
    let reply_type = media_reply.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let is_channel_lane = matches!(lane, MuxReplyLane::Channel(_));
    let emit_on_target = table_engine::decide(
        MEDIA_REPLY_LANE_RULES,
        table_engine::Mode::Ordered,
        |r| {
            r.is_channel_lane == is_channel_lane
                && r.is_target_lane_reply
                    .is_none_or(|v| v == is_target_lane_media_reply(reply_type))
        },
        |r| Ok(r.emit_on_target),
    )
    .map(|p| p[0])
    .unwrap_or(true);
    let cid = if emit_on_target { None } else { lane.channel_id() };
    wrap_mux_envelope(cid, media_reply)
}

#[derive(Clone)]
struct WsServerState {
    daemon_host_id: String,
    device_id: String,
    auth_token: String,
    port: u16,
    updates_dir: PathBuf,
    diagnostics_dir: PathBuf,
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
}

#[derive(Deserialize)]
struct WsTokenQuery {
    token: Option<String>,
}

fn is_ws_authorized(headers: &HeaderMap, query_token: Option<&str>, expected_token: &str) -> bool {
    let auth_header = headers.get("authorization").and_then(|v| v.to_str().ok());
    matches!(
        ws_auth_pipeline()
            .run(
                &DEFAULT_WS_TRANSPORT_POLICY,
                WsAuthInput {
                    auth_header,
                    query_token,
                    expected_token,
                },
            )
            .unwrap_or(WsAuthDecision::DenyUnauthorized),
        WsAuthDecision::AllowEmptyPolicy | WsAuthDecision::AllowBearer | WsAuthDecision::AllowQuery
    )
}

enum MuxInboundOutcome {
    Handled,
    SendValue(serde_json::Value),
    SendFrames(Vec<OutboundFrame>),
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_mux_inbound(
    parsed: &serde_json::Value,
    peer_tag: &str,
    mux: &mut MuxConnectionState,
    pty: &Arc<PtyManager>,
    media: &Arc<MediaBridge>,
    catalog: &Arc<RemoteWindowCatalog>,
    catalogs: &mut CatalogRequests,
    unlock_manager: &Arc<WindowsUnlockManager>,
    unlock_requests: &mut UnlockRequests,
    transfer: &Arc<TransferManager>,
    transfer_tx: &tokio::sync::mpsc::Sender<OutboundFrame>,
    delivery: &Arc<DeliveryManager>,
    media_tx: &tokio::sync::mpsc::Sender<serde_json::Value>,
    media_lane: &mut MuxReplyLane,
    last_channel_id: &mut Option<String>,
    client_device_id: &mut Option<String>,
) -> MuxInboundOutcome {
    let (lane, inner_opt) = unwrap_mux_envelope(parsed);
    if let Some(inner) = inner_opt {
        let inner_type = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let route = ws_dispatch_inbound_pipeline()
            .run(&DEFAULT_WS_TRANSPORT_POLICY, WsInboundInput { inner_type })
            .unwrap_or(WsInnerDispatchRoute::MuxCore);
        match route {
            WsInnerDispatchRoute::CatalogTargets => {
                let req_id = inner
                    .get("payload")
                    .and_then(|p| p.get("requestId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                return match catalogs.submit(mux, catalog, req_id, lane.into_channel_id()) {
                    Ok(()) => MuxInboundOutcome::Handled,
                    Err(wrapped) => MuxInboundOutcome::SendValue(wrapped),
                };
            }
            WsInnerDispatchRoute::Unlock => {
                unlock_requests.submit(unlock_manager, inner_type, inner, lane.into_channel_id());
                return MuxInboundOutcome::Handled;
            }
            WsInnerDispatchRoute::DiagnosticsUpload => {
                let req_id = inner
                    .get("payload")
                    .and_then(|p| p.get("requestId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let report_body = inner
                    .get("payload")
                    .and_then(|p| p.get("report"))
                    .cloned()
                    .unwrap_or(serde_json::Value::Null);
                let diag_dir = dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".zterm")
                    .join("diagnostics");
                let save_res = save_diagnostics_report_to_dir(
                    &diag_dir,
                    &mux.daemon_host_id,
                    peer_tag,
                    report_body,
                )
                .await;
                let resp_msg = match save_res {
                    Ok((id, saved_at)) => json!({
                        "type": "diagnostics-report-upload-result",
                        "payload": { "requestId": req_id, "ok": true, "id": id, "savedAt": saved_at }
                    }),
                    Err(err) => json!({
                        "type": "diagnostics-report-upload-result",
                        "payload": { "requestId": req_id, "ok": false, "error": err }
                    }),
                };
                return MuxInboundOutcome::SendValue(wrap_mux_envelope(lane.channel_id(), resp_msg));
            }
            WsInnerDispatchRoute::Delivery => {
                let inner_payload = inner.get("payload").cloned().unwrap_or(serde_json::Value::Null);
                let replies = delivery.handle_ws_delivery_message(
                    inner_type,
                    &inner_payload,
                    client_device_id,
                );
                return MuxInboundOutcome::SendFrames(replies);
            }
            WsInnerDispatchRoute::Transfer => {
                let ch_id = match &lane {
                    MuxReplyLane::Channel(cid) => {
                        *last_channel_id = Some(cid.clone());
                        Some(cid.as_str())
                    }
                    MuxReplyLane::Target => None,
                };
                let sess_name = ch_id
                    .and_then(|cid| mux.channels.get(cid))
                    .map(|att| att.session_name.as_str());
                let inner_payload = inner.get("payload").cloned().unwrap_or(serde_json::Value::Null);
                let replies = transfer.handle_ws_transfer_message(
                    &mux.transport_id,
                    ch_id,
                    sess_name,
                    inner_type,
                    &inner_payload,
                    pty,
                    media,
                    transfer_tx,
                );
                return MuxInboundOutcome::SendFrames(replies);
            }
            WsInnerDispatchRoute::Media => {
                *media_lane = lane;
                if media.forward(&mux.transport_id, inner, media_tx.clone()) {
                    return MuxInboundOutcome::Handled;
                }
            }
            WsInnerDispatchRoute::MuxCore => {}
        }
    }
    MuxInboundOutcome::SendFrames(mux.handle_value(parsed))
}

/// Shared single-owner mux transport loop used by both direct WebSocket (`ws.rs`)
/// and lightweight Relay WebSocket fallback (`relay.rs`, aligned with RustDesk `hbbr`).
pub(crate) async fn run_relay_mux_peer(
    peer_id: String,
    daemon_host_id: String,
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
    mut inbound_rx: tokio::sync::mpsc::Receiver<serde_json::Value>,
    signal_out_tx: tokio::sync::mpsc::Sender<(String, RelaySignalPayload)>,
) {
    let mut mux = MuxConnectionState::new(daemon_host_id, Arc::clone(&pty));
    let mut pty_rx = pty.subscribe();
    let (media_tx, mut media_rx) = tokio::sync::mpsc::channel::<serde_json::Value>(128);
    let (transfer_tx, mut transfer_rx) = tokio::sync::mpsc::channel::<OutboundFrame>(256);
    let mut delivery_push_rx = delivery.subscribe_push();
    let mut media_lane = MuxReplyLane::Target;
    let mut last_channel_id: Option<String> = None;
    let mut client_device_id: Option<String> = None;

    let mut catalogs = CatalogRequests::default();
    let unlock_manager = WindowsUnlockManager::new(media.zterm_dir(), media.port());
    let mut unlock_requests = UnlockRequests::default();
    let send_text = |text: Arc<str>, tx: &tokio::sync::mpsc::Sender<(String, RelaySignalPayload)>, pid: &str| {
        tx.try_send((pid.to_string(), RelaySignalPayload::RawJson(text))).is_ok()
    };

    loop {
        tokio::select! {
            wrapped = catalogs.reply() => {
                if signal_out_tx.send((peer_id.clone(), RelaySignalPayload::Value(wrapped))).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            wrapped = unlock_requests.reply() => {
                if signal_out_tx.send((peer_id.clone(), RelaySignalPayload::Value(wrapped))).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            incoming = inbound_rx.recv() => {
                let Some(parsed) = incoming else {
                    media.close_transport(&mux.transport_id);
                    return;
                };
                match dispatch_mux_inbound(
                    &parsed,
                    &peer_id,
                    &mut mux,
                    &pty,
                    &media,
                    &catalog,
                    &mut catalogs,
                    &unlock_manager,
                    &mut unlock_requests,
                    &transfer,
                    &transfer_tx,
                    &delivery,
                    &media_tx,
                    &mut media_lane,
                    &mut last_channel_id,
                    &mut client_device_id,
                )
                .await
                {
                    MuxInboundOutcome::Handled => {}
                    MuxInboundOutcome::SendValue(wrapped) => {
                        if signal_out_tx.send((peer_id.clone(), RelaySignalPayload::Value(wrapped))).await.is_err() {
                            media.close_transport(&mux.transport_id);
                            return;
                        }
                    }
                    MuxInboundOutcome::SendFrames(frames) => {
                        for frame in frames {
                            if !send_text(frame.text, &signal_out_tx, &peer_id) {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                    }
                }
            }
            Ok(_) = delivery_push_rx.recv() => {
                if let Some(ref dev_id) = client_device_id {
                    if let Some(frame) = delivery.build_pending_frame_for_device(dev_id) {
                        if !send_text(frame.text, &signal_out_tx, &peer_id) {
                            media.close_transport(&mux.transport_id);
                            return;
                        }
                    }
                }
            }
            Some(transfer_frame) = transfer_rx.recv() => {
                if !send_text(transfer_frame.text, &signal_out_tx, &peer_id) {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            Some(media_reply) = media_rx.recv() => {
                let wrapped = wrap_media_reply(&media_lane, media_reply);
                if signal_out_tx.send((peer_id.clone(), RelaySignalPayload::Value(wrapped))).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            evt = pty_rx.recv() => {
                if let Ok(update) = evt {
                    if !mux.channels.is_empty() {
                        let frames = mux.build_updates_for_session(&update.session_name);
                        for frame in frames {
                            if !send_text(frame.text, &signal_out_tx, &peer_id) {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                    }
                }
            }
        }
    }
}

async fn handle_ws_socket(
    socket: WebSocket,
    daemon_host_id: String,
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
) {
    let (mut write, mut read) = socket.split();
    let mut catalogs = CatalogRequests::default();
    let unlock_manager = WindowsUnlockManager::new(media.zterm_dir(), media.port());
    let mut unlock_requests = UnlockRequests::default();
    let mut mux = MuxConnectionState::new(daemon_host_id, Arc::clone(&pty));
    let mut pty_rx = pty.subscribe();
    let (media_tx, mut media_rx) = tokio::sync::mpsc::channel::<serde_json::Value>(128);
    let (transfer_tx, mut transfer_rx) = tokio::sync::mpsc::channel::<OutboundFrame>(256);
    let mut delivery_push_rx = delivery.subscribe_push();
    let mut media_lane = MuxReplyLane::Target;
    let mut last_channel_id: Option<String> = None;
    let mut client_device_id: Option<String> = None;

    loop {
        tokio::select! {
            wrapped = catalogs.reply() => {
                if write.send(AxumWsMessage::Text(wrapped.to_string())).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            wrapped = unlock_requests.reply() => {
                if write.send(AxumWsMessage::Text(wrapped.to_string())).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            incoming = read.next() => {
                match incoming {
                    Some(Ok(AxumWsMessage::Text(text))) => {
                        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&text) {
                            let peer_tag = mux.transport_id.clone();
                            match dispatch_mux_inbound(
                                &parsed,
                                &peer_tag,
                                &mut mux,
                                &pty,
                                &media,
                                &catalog,
                                &mut catalogs,
                                &unlock_manager,
                                &mut unlock_requests,
                                &transfer,
                                &transfer_tx,
                                &delivery,
                                &media_tx,
                                &mut media_lane,
                                &mut last_channel_id,
                                &mut client_device_id,
                            )
                            .await
                            {
                                MuxInboundOutcome::Handled => {}
                                MuxInboundOutcome::SendValue(wrapped) => {
                                    if write.send(AxumWsMessage::Text(wrapped.to_string())).await.is_err() {
                                        media.close_transport(&mux.transport_id);
                                        return;
                                    }
                                }
                                MuxInboundOutcome::SendFrames(frames) => {
                                    for frame in frames {
                                        if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                            media.close_transport(&mux.transport_id);
                                            return;
                                        }
                                    }
                                }
                            }
                            continue;
                        }
                        let replies = mux.handle_text(&text);
                        for frame in replies {
                            if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                    }
                    Some(Ok(AxumWsMessage::Binary(bin))) => {
                        let replies = transfer.handle_ws_binary_chunk(
                            &mux.transport_id,
                            last_channel_id.as_deref(),
                            &bin,
                            &pty,
                        );
                        for frame in replies {
                            if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                    }
                    Some(Ok(AxumWsMessage::Ping(data))) => {
                        if write.send(AxumWsMessage::Pong(data)).await.is_err() {
                            media.close_transport(&mux.transport_id);
                            return;
                        }
                    }
                    Some(Ok(AxumWsMessage::Close(_))) | Some(Err(_)) | None => {
                        media.close_transport(&mux.transport_id);
                        return;
                    }
                    _ => {}
                }
            }
            Ok(_) = delivery_push_rx.recv() => {
                if let Some(ref dev_id) = client_device_id {
                    if let Some(frame) = delivery.build_pending_frame_for_device(dev_id) {
                        if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                            media.close_transport(&mux.transport_id);
                            return;
                        }
                    }
                }
            }
            Some(transfer_frame) = transfer_rx.recv() => {
                if write.send(AxumWsMessage::Text(transfer_frame.text.as_ref().to_string())).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            Some(media_reply) = media_rx.recv() => {
                let wrapped = wrap_media_reply(&media_lane, media_reply);
                if write.send(AxumWsMessage::Text(wrapped.to_string())).await.is_err() {
                    media.close_transport(&mux.transport_id);
                    return;
                }
            }
            evt = pty_rx.recv() => {
                if let Ok(update) = evt {
                    if !mux.channels.is_empty() {
                        let frames = mux.build_updates_for_session(&update.session_name);
                        for frame in frames {
                            if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                    }
                }
            }
        }
    }
}

async fn handle_root_or_ws(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<WsTokenQuery>,
    ws: Option<WebSocketUpgrade>,
) -> Response {
    if let Some(upgrade) = ws {
        if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
            return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
        }
        let host_id = state.daemon_host_id.clone();
        let pty = Arc::clone(&state.pty);
        let media = Arc::clone(&state.media);
        let catalog = Arc::clone(&state.catalog);
        let transfer = Arc::clone(&state.transfer);
        let delivery = Arc::clone(&state.delivery);
        return upgrade.on_upgrade(move |socket| handle_ws_socket(socket, host_id, pty, media, catalog, transfer, delivery));
    }

    Json(json!({
        "ok": true,
        "service": "zterm-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "daemonHostId": state.daemon_host_id,
        "deviceId": state.device_id,
    }))
    .into_response()
}

async fn handle_health(State(state): State<WsServerState>) -> Response {
    let media_status = state.media.fetch_status().await;
    #[cfg(windows)]
    let media_available = media_status.as_ref()
        .and_then(|status| status.get("interactiveDisplayAvailable"))
        .and_then(serde_json::Value::as_bool) == Some(true);
    #[cfg(not(windows))]
    let media_available = state.media.is_available();
    let active_encoders = media_status
        .as_ref()
        .and_then(|s| s.get("activeEncoders"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let active_streams_count = media_status
        .as_ref()
        .and_then(|s| s.get("activeStreamsCount"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let total_outbound_mbps = media_status
        .as_ref()
        .and_then(|s| s.get("totalOutboundMbps"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let max_uplink_mbps = media_status
        .as_ref()
        .and_then(|s| s.get("maxUplinkMbps"))
        .and_then(|v| v.as_f64())
        .unwrap_or(24.0);
    let active_streams = media_status
        .as_ref()
        .and_then(|s| s.get("activeStreams"))
        .cloned()
        .unwrap_or_else(|| json!([]));

    let body = Json(json!({
        "ok": true,
        "service": "zterm-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "pid": std::process::id(),
        "wsUrl": format!("ws://127.0.0.1:{}", state.port),
        "updatesUrl": format!("http://127.0.0.1:{}/updates/latest.json", state.port),
        "updatesDir": state.updates_dir.display().to_string(),
        "daemonHostId": state.daemon_host_id,
        "deviceId": state.device_id,
        "mediaAvailable": media_available,
        "mediaLoad": {
            "onlineClients": active_streams_count,
            "activeEncoders": active_encoders,
            "activeStreamsCount": active_streams_count,
            "totalOutboundMbps": total_outbound_mbps,
            "maxUplinkMbps": max_uplink_mbps,
            "activeStreams": active_streams,
        },
    }));
    ([(header::ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost")], body).into_response()
}

async fn handle_updates_file(
    State(state): State<WsServerState>,
    AxumPath(filename): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    serve_update_file(&state.updates_dir, &filename, &headers).await
}

async fn serve_update_file(
    updates_dir: &std::path::Path,
    filename: &str,
    headers: &HeaderMap,
) -> Response {
    if !is_safe_path_segment(filename, true) {
        return (StatusCode::BAD_REQUEST, "invalid filename").into_response();
    }
    let path = updates_dir.join(filename);
    let content_type = resolve_update_content_type(filename);
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return (StatusCode::NOT_FOUND, "update file not found").into_response();
    };
    let Ok(meta) = file.metadata().await else {
        return (StatusCode::NOT_FOUND, "update file not found").into_response();
    };
    if !meta.is_file() {
        return (StatusCode::NOT_FOUND, "update file not found").into_response();
    }
    let total_len = meta.len();
    let range_val = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let parsed_range = range_val.and_then(|rv| parse_byte_range(rv, total_len));
    match resolve_http_range_plan(range_val.is_some(), parsed_range.is_some()) {
        UpdateFileRangePlan::Partial206 => {
            let (start, end) = parsed_range.unwrap();
            if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                return (StatusCode::INTERNAL_SERVER_ERROR, "failed to seek update file")
                    .into_response();
            }
            let content_len = end - start + 1;
            let content_range = format!("bytes {start}-{end}/{total_len}");
            let stream = async_stream_reader(file.take(content_len));
            (
                StatusCode::PARTIAL_CONTENT,
                [
                    (header::CONTENT_TYPE, content_type.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                    (header::CONTENT_RANGE, content_range),
                    (header::CONTENT_LENGTH, content_len.to_string()),
                ],
                Body::from_stream(stream),
            )
                .into_response()
        }
        UpdateFileRangePlan::Unsatisfiable416 => (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{total_len}"))],
        )
            .into_response(),
        UpdateFileRangePlan::Full200 => {
            let stream = async_stream_reader(file);
            (
                [
                    (header::CONTENT_TYPE, content_type.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                    (header::CONTENT_LENGTH, total_len.to_string()),
                ],
                Body::from_stream(stream),
            )
                .into_response()
        }
    }
}

async fn handle_cors_options() -> Response {
    options_cors_response()
}

async fn handle_remote_transfer_status(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<RemoteTransferStatusQuery>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state.transfer.handle_http_upload_status(q).await
}

async fn handle_remote_transfer_post(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<RemoteTransferQuery>,
    body: Body,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state
        .transfer
        .handle_http_remote_transfer(
            headers,
            q,
            body,
            Arc::clone(&state.pty),
            Arc::clone(&state.media),
        )
        .await
}

async fn handle_files_download_get(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<FileDownloadQuery>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state
        .transfer
        .handle_http_file_download(headers, q, false)
        .await
}

async fn handle_files_download_head(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<FileDownloadQuery>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state
        .transfer
        .handle_http_file_download(headers, q, true)
        .await
}

async fn handle_deliveries_enqueue(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<WsTokenQuery>,
    Json(body): Json<EnqueueDeliveryRequest>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state.delivery.handle_http_enqueue(body)
}

async fn handle_deliveries_list(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<WsTokenQuery>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state.delivery.handle_http_list()
}

async fn handle_deliveries_get(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<WsTokenQuery>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (StatusCode::UNAUTHORIZED, "Unauthorized").into_response();
    }
    state.delivery.handle_http_get(&id)
}

async fn save_diagnostics_report_to_dir(
    diagnostics_dir: &PathBuf,
    daemon_host_id: &str,
    device_id: &str,
    body: serde_json::Value,
) -> Result<(String, String), String> {
    if !body.is_object() {
        return Err("diagnostics payload must be a JSON object".to_string());
    }
    tokio::fs::create_dir_all(diagnostics_dir)
        .await
        .map_err(|e| format!("failed to prepare diagnostics dir: {e}"))?;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let report_id = format!("diag-{now_ms}");
    let saved_at = now_ms.to_string();
    let envelope = json!({
        "id": report_id,
        "savedAtMs": now_ms,
        "daemonHostId": daemon_host_id,
        "deviceId": device_id,
        "report": body,
    });
    let file_path = diagnostics_dir.join(format!("{report_id}.json"));
    let serialized = serde_json::to_vec_pretty(&envelope)
        .map_err(|e| format!("serialize diagnostics failed: {e}"))?;
    tokio::fs::write(&file_path, serialized)
        .await
        .map_err(|e| format!("write diagnostics failed: {e}"))?;
    if let Ok(mut rd) = tokio::fs::read_dir(diagnostics_dir).await {
        let mut names: Vec<String> = Vec::new();
        while let Ok(Some(entry)) = rd.next_entry().await {
            if let Ok(name) = entry.file_name().into_string() {
                if name.starts_with("diag-") && name.ends_with(".json") {
                    names.push(name);
                }
            }
        }
        names.sort();
        if names.len() > DEFAULT_WS_TRANSPORT_POLICY.max_diagnostics_reports {
            for old in &names[..names.len() - DEFAULT_WS_TRANSPORT_POLICY.max_diagnostics_reports] {
                let _ = tokio::fs::remove_file(diagnostics_dir.join(old)).await;
            }
        }
    }
    Ok((report_id, saved_at))
}

async fn handle_diagnostics_report_post(
    State(state): State<WsServerState>,
    headers: HeaderMap,
    Query(q): Query<WsTokenQuery>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    if !is_ws_authorized(&headers, q.token.as_deref(), &state.auth_token) {
        return (
            StatusCode::UNAUTHORIZED,
            [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            Json(json!({ "ok": false, "error": "Unauthorized" })),
        )
            .into_response();
    }
    if !body.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            Json(json!({ "ok": false, "error": "diagnostics payload must be a JSON object" })),
        )
            .into_response();
    }
    match save_diagnostics_report_to_dir(
        &state.diagnostics_dir,
        &state.daemon_host_id,
        &state.device_id,
        body,
    )
    .await
    {
        Ok((report_id, saved_at)) => (
            StatusCode::OK,
            [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            Json(json!({
                "ok": true,
                "id": report_id,
                "savedAt": saved_at,
                "daemonHostId": state.daemon_host_id,
                "deviceId": state.device_id,
            })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

pub fn build_daemon_router(
    cfg: &DaemonConfig,
    pty: Arc<PtyManager>,
    public_v1: Arc<PublicV1Runtime>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
) -> Router {
    let state = WsServerState {
        daemon_host_id: cfg.daemon_host_id.clone(),
        device_id: cfg.device_id.clone(),
        auth_token: cfg.auth_token.clone(),
        port: cfg.port,
        updates_dir: cfg.zterm_dir.join("updates"),
        diagnostics_dir: cfg.zterm_dir.join("diagnostics"),
        pty,
        media,
        catalog,
        transfer,
        delivery,
    };

    Router::new()
        .route("/", get(handle_root_or_ws))
        .route("/ws", get(handle_root_or_ws))
        .route("/health", get(handle_health))
        .route("/updates/:filename", get(handle_updates_file))
        .route(
            "/api/v1/deliveries",
            post(handle_deliveries_enqueue)
                .get(handle_deliveries_list)
                .options(handle_cors_options)
                .layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route(
            "/api/v1/deliveries/:id",
            get(handle_deliveries_get).options(handle_cors_options),
        )
        .route(
            "/api/v1/attachments/images",
            post(handle_deliveries_enqueue)
                .options(handle_cors_options)
                .layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route(
            "/api/v1/remote-transfer",
            post(handle_remote_transfer_post)
                .options(handle_cors_options)
                .layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/api/v1/remote-transfer/status",
            get(handle_remote_transfer_status).options(handle_cors_options),
        )
        .route(
            "/api/v1/files/download",
            get(handle_files_download_get)
                .head(handle_files_download_head)
                .options(handle_cors_options),
        )
        .route(
            "/api/v1/diagnostics/report",
            post(handle_diagnostics_report_post)
                .options(handle_cors_options)
                .layer(DefaultBodyLimit::max(2 * 1024 * 1024)),
        )
        .with_state(state)
        .merge(v1_router(public_v1))
}

pub async fn run_ws_server(
    cfg: DaemonConfig,
    pty: Arc<PtyManager>,
    public_v1: Arc<PublicV1Runtime>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
) {
    let bind_addr = format!("{}:{}", cfg.host, cfg.port);
    let listener = match TcpListener::bind(&bind_addr).await {
        Ok(l) => {
            println!("http/ws mux + public v1 server listening on {bind_addr}");
            l
        }
        Err(err) => {
            eprintln!("failed to bind http/ws server on {bind_addr}: {err}");
            return;
        }
    };

    let app = build_daemon_router(&cfg, pty, public_v1, media, catalog, transfer, delivery);
    if let Err(err) = axum::serve(listener, app).await {
        eprintln!("http/ws server error: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ws_transport_decision_tables_and_circuits_cover_every_row() {
        assert_eq!(ws_auth_inspection().graph.id, "daemon.ws.auth_and_route");
        assert_eq!(ws_dispatch_inbound_inspection().graph.id, "daemon.ws.dispatch_inbound");

        for row in WS_AUTH_DECISION_RULES {
            let expected_token = if row.expected_empty == Some(true) { "" } else { "secret" };
            let auth_header = if row.bearer_matches == Some(true) { Some("Bearer secret") } else { None };
            let query_token = if row.query_matches == Some(true) { Some("secret") } else { None };
            let decision = ws_auth_pipeline()
                .run(
                    &DEFAULT_WS_TRANSPORT_POLICY,
                    WsAuthInput { auth_header, query_token, expected_token },
                )
                .unwrap();
            assert_eq!(decision, row.decision);
        }

        let cases = [
            ("remote-window-targets-request", WsInnerDispatchRoute::CatalogTargets),
            ("remote-window-unlock-status-request", WsInnerDispatchRoute::Unlock),
            ("remote-window-unlock-request", WsInnerDispatchRoute::Unlock),
            ("diagnostics-report-upload", WsInnerDispatchRoute::DiagnosticsUpload),
            ("pending-attachments-query", WsInnerDispatchRoute::Delivery),
            ("file-upload-start", WsInnerDispatchRoute::Transfer),
            ("unknown-custom", WsInnerDispatchRoute::MuxCore),
        ];
        for (inner_type, expected) in cases {
            let actual = ws_dispatch_inbound_pipeline()
                .run(&DEFAULT_WS_TRANSPORT_POLICY, WsInboundInput { inner_type })
                .unwrap();
            assert_eq!(actual, expected, "unexpected route for {inner_type}");
        }

        assert_eq!(resolve_update_content_type("latest.json"), "application/json; charset=utf-8");
        assert_eq!(resolve_update_content_type("app.apk"), "application/vnd.android.package-archive");
        assert_eq!(resolve_update_content_type("blob.bin"), "application/octet-stream");

        for row in HTTP_RANGE_RESPONSE_RULES {
            assert_eq!(resolve_http_range_plan(row.has_range_header, row.range_parsed.unwrap_or(false)), row.plan);
        }

        let target_wrapped = wrap_media_reply(&MuxReplyLane::Target, json!({ "type": "remote-window-answer" }));
        assert_eq!(target_wrapped["type"], "mux-target-message");
        let ch_wrapped = wrap_media_reply(&MuxReplyLane::Channel("c1".into()), json!({ "type": "remote-window-answer" }));
        assert_eq!(ch_wrapped["type"], "mux-channel-message");
        assert_eq!(ch_wrapped["payload"]["channelId"], "c1");
        let atlas_wrapped = wrap_media_reply(
            &MuxReplyLane::Channel("c1".into()),
            json!({ "type": "remote-window-atlas-layout", "payload": { "streamId": "s1" } }),
        );
        assert_eq!(atlas_wrapped["type"], "mux-target-message");
    }

    #[tokio::test]
    async fn handle_updates_file_streams_200_206_and_416() {
        let dir = std::env::temp_dir().join(format!("zterm-ws-updates-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.expect("mkdir");
        // Larger than HTTP_STREAM_READ_BYTES (64 KiB) to exercise multi-chunk streaming.
        let mut payload = Vec::with_capacity(150_000);
        for i in 0..150_000usize {
            payload.push((i % 251) as u8);
        }
        let file_path = dir.join("release.apk");
        tokio::fs::write(&file_path, &payload).await.expect("write fixture");

        // 200 Full stream
        let resp_200 = serve_update_file(&dir, "release.apk", &HeaderMap::new()).await;
        assert_eq!(resp_200.status(), StatusCode::OK);
        assert_eq!(
            resp_200.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("application/vnd.android.package-archive")
        );
        assert_eq!(
            resp_200.headers().get(header::ACCEPT_RANGES).and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp_200.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some(payload.len().to_string()).as_deref()
        );
        let body_200 = axum::body::to_bytes(resp_200.into_body(), usize::MAX)
            .await
            .expect("collect 200 body");
        assert_eq!(body_200.as_ref(), payload.as_slice());

        // 206 Partial stream across chunk boundary
        let mut range_headers = HeaderMap::new();
        range_headers.insert(header::RANGE, "bytes=1000-70000".parse().unwrap());
        let resp_206 = serve_update_file(&dir, "release.apk", &range_headers).await;
        assert_eq!(resp_206.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            resp_206.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("application/vnd.android.package-archive")
        );
        assert_eq!(
            resp_206.headers().get(header::ACCEPT_RANGES).and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        assert_eq!(
            resp_206.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some(format!("bytes 1000-70000/{}", payload.len())).as_deref()
        );
        assert_eq!(
            resp_206.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()),
            Some("69001")
        );
        let body_206 = axum::body::to_bytes(resp_206.into_body(), usize::MAX)
            .await
            .expect("collect 206 body");
        assert_eq!(body_206.as_ref(), &payload[1000..=70000]);

        // 416 Unsatisfiable range
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(header::RANGE, format!("bytes={}-", payload.len() + 10).parse().unwrap());
        let resp_416 = serve_update_file(&dir, "release.apk", &bad_headers).await;
        assert_eq!(resp_416.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(
            resp_416.headers().get(header::CONTENT_RANGE).and_then(|v| v.to_str().ok()),
            Some(format!("bytes */{}", payload.len())).as_deref()
        );

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
