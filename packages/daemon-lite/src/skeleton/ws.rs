use crate::config::DaemonConfig;
use crate::operators::delivery::{DeliveryManager, EnqueueDeliveryRequest};
use crate::operators::media_bridge::{is_media_message, is_target_lane_media_reply, MediaBridge};
use crate::skeleton::protocol::{MuxConnectionState, OutboundFrame};
use crate::skeleton::relay::RelaySignalPayload;
use crate::operators::pty::PtyManager;
use crate::operators::public_v1::{v1_router, PublicV1Runtime};
use crate::operators::remote_window_catalog::{CatalogRequests, RemoteWindowCatalog};
use crate::operators::windows_unlock::{is_unlock_message, UnlockRequests, WindowsUnlockManager};
use crate::operators::transfer::{
    options_cors_response, FileDownloadQuery, RemoteTransferQuery, RemoteTransferStatusQuery,
    TransferManager,
};
use axum::body::Body;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;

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
    if expected_token.is_empty() {
        return true;
    }
    if let Some(auth_header) = headers.get("authorization").and_then(|v| v.to_str().ok()) {
        if let Some(token) = auth_header
            .strip_prefix("Bearer ")
            .or_else(|| auth_header.strip_prefix("bearer "))
        {
            if token.trim() == expected_token {
                return true;
            }
        }
    }
    if let Some(tok) = query_token {
        if tok == expected_token {
            return true;
        }
    }
    false
}

#[derive(Clone)]
enum MediaReplyLane {
    Target,
    Channel(String),
}

impl MediaReplyLane {
    fn channel(self) -> Option<String> {
        match self {
            Self::Target => None,
            Self::Channel(id) => Some(id),
        }
    }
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
    let mut media_lane = MediaReplyLane::Target;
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
                let outer_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let (lane, inner_opt) = if outer_type == "mux-channel-message" {
                    let cid = parsed
                        .get("payload")
                        .and_then(|p| p.get("channelId"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    (
                        MediaReplyLane::Channel(cid),
                        parsed.get("payload").and_then(|p| p.get("message")),
                    )
                } else if outer_type == "mux-target-message" {
                    (
                        MediaReplyLane::Target,
                        parsed.get("payload").and_then(|p| p.get("message")),
                    )
                } else {
                    (MediaReplyLane::Target, None)
                };

                if let Some(inner) = inner_opt {
                    let inner_type = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if inner_type == "remote-window-targets-request" {
                        let req_id = inner
                            .get("payload")
                            .and_then(|p| p.get("requestId"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        let Err(wrapped) = catalogs.submit(&mux, &catalog, req_id, lane.channel()) else { continue };
                        if signal_out_tx.send((peer_id.clone(), RelaySignalPayload::Value(wrapped))).await.is_err() {
                            media.close_transport(&mux.transport_id);
                            return;
                        }
                        continue;
                    }
                    if is_unlock_message(inner_type) {
                        unlock_requests.submit(&unlock_manager, inner_type, inner, lane.channel());
                        continue;
                    }
                    if inner_type == "diagnostics-report-upload" {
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
                            &peer_id,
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
                        let wrapped = match &lane {
                            MediaReplyLane::Target => json!({
                                "type": "mux-target-message",
                                "payload": { "message": resp_msg }
                            }),
                            MediaReplyLane::Channel(cid) => json!({
                                "type": "mux-channel-message",
                                "payload": { "channelId": cid, "message": resp_msg }
                            }),
                        };
                        if signal_out_tx.send((peer_id.clone(), RelaySignalPayload::Value(wrapped))).await.is_err() {
                            media.close_transport(&mux.transport_id);
                            return;
                        }
                        continue;
                    }
                    if DeliveryManager::is_delivery_message(inner_type) {
                        let inner_payload = inner.get("payload").cloned().unwrap_or(serde_json::Value::Null);
                        let replies = delivery.handle_ws_delivery_message(
                            inner_type,
                            &inner_payload,
                            &mut client_device_id,
                        );
                        for frame in replies {
                            if !send_text(frame.text, &signal_out_tx, &peer_id) {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                        continue;
                    }
                    if TransferManager::is_transfer_message(inner_type) {
                        let ch_id = match &lane {
                            MediaReplyLane::Channel(cid) => Some(cid.as_str()),
                            MediaReplyLane::Target => None,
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
                            &pty,
                            &media,
                            &transfer_tx,
                        );
                        for frame in replies {
                            if !send_text(frame.text, &signal_out_tx, &peer_id) {
                                media.close_transport(&mux.transport_id);
                                return;
                            }
                        }
                        continue;
                    }
                    if is_media_message(inner_type) {
                        media_lane = lane;
                        if media.forward(&mux.transport_id, inner, media_tx.clone()) {
                            continue;
                        }
                    }
                }
                let replies = mux.handle_value(&parsed);
                for frame in replies {
                    if !send_text(frame.text, &signal_out_tx, &peer_id) {
                        media.close_transport(&mux.transport_id);
                        return;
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
                let reply_type = media_reply.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let wrapped = match &media_lane {
                    MediaReplyLane::Target => json!({
                        "type": "mux-target-message",
                        "payload": { "message": media_reply }
                    }),
                    MediaReplyLane::Channel(cid) => {
                        if is_target_lane_media_reply(reply_type) {
                            json!({
                                "type": "mux-target-message",
                                "payload": { "message": media_reply }
                            })
                        } else {
                            json!({
                                "type": "mux-channel-message",
                                "payload": { "channelId": cid, "message": media_reply }
                            })
                        }
                    }
                };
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
    let mut media_lane = MediaReplyLane::Target;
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
                            let outer_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
                            let (lane, inner_opt) = if outer_type == "mux-channel-message" {
                                let cid = parsed
                                    .get("payload")
                                    .and_then(|p| p.get("channelId"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                (
                                    MediaReplyLane::Channel(cid),
                                    parsed.get("payload").and_then(|p| p.get("message")),
                                )
                            } else if outer_type == "mux-target-message" {
                                (
                                    MediaReplyLane::Target,
                                    parsed.get("payload").and_then(|p| p.get("message")),
                                )
                            } else {
                                (MediaReplyLane::Target, None)
                            };

                            if let Some(inner) = inner_opt {
                                let inner_type = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if inner_type == "remote-window-targets-request" {
                                    let req_id = inner
                                        .get("payload")
                                        .and_then(|p| p.get("requestId"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    let Err(wrapped) = catalogs.submit(&mux, &catalog, req_id, lane.channel()) else { continue };
                                    if write.send(AxumWsMessage::Text(wrapped.to_string())).await.is_err() {
                                        media.close_transport(&mux.transport_id);
                                        return;
                                    }
                                    continue;
                                }
                                if is_unlock_message(inner_type) {
                                    unlock_requests.submit(&unlock_manager, inner_type, inner, lane.channel());
                                    continue;
                                }
                                if inner_type == "diagnostics-report-upload" {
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
                                        &mux.transport_id,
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
                                    let wrapped = match &lane {
                                        MediaReplyLane::Target => json!({
                                            "type": "mux-target-message",
                                            "payload": { "message": resp_msg }
                                        }),
                                        MediaReplyLane::Channel(cid) => json!({
                                            "type": "mux-channel-message",
                                            "payload": { "channelId": cid, "message": resp_msg }
                                        }),
                                    };
                                    if write.send(AxumWsMessage::Text(wrapped.to_string())).await.is_err() {
                                        media.close_transport(&mux.transport_id);
                                        return;
                                    }
                                    continue;
                                }
                                if DeliveryManager::is_delivery_message(inner_type) {
                                    let inner_payload = inner.get("payload").cloned().unwrap_or(serde_json::Value::Null);
                                    let replies = delivery.handle_ws_delivery_message(
                                        inner_type,
                                        &inner_payload,
                                        &mut client_device_id,
                                    );
                                    for frame in replies {
                                        if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                            media.close_transport(&mux.transport_id);
                                            return;
                                        }
                                    }
                                    continue;
                                }
                                if TransferManager::is_transfer_message(inner_type) {
                                    let ch_id = match &lane {
                                        MediaReplyLane::Channel(cid) => {
                                            last_channel_id = Some(cid.clone());
                                            Some(cid.as_str())
                                        }
                                        MediaReplyLane::Target => None,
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
                                        &pty,
                                        &media,
                                        &transfer_tx,
                                    );
                                    for frame in replies {
                                        if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                            media.close_transport(&mux.transport_id);
                                            return;
                                        }
                                    }
                                    continue;
                                }
                                if is_media_message(inner_type) {
                                    media_lane = lane;
                                    if media.forward(&mux.transport_id, inner, media_tx.clone()) {
                                        continue;
                                    }
                                }
                            }
                            let replies = mux.handle_value(&parsed);
                            for frame in replies {
                                if write.send(AxumWsMessage::Text(frame.text.as_ref().to_string())).await.is_err() {
                                    media.close_transport(&mux.transport_id);
                                    return;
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
                let reply_type = media_reply.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let wrapped = match &media_lane {
                    MediaReplyLane::Target => json!({
                        "type": "mux-target-message",
                        "payload": { "message": media_reply }
                    }),
                    MediaReplyLane::Channel(cid) => {
                        if is_target_lane_media_reply(reply_type) {
                            json!({
                                "type": "mux-target-message",
                                "payload": { "message": media_reply }
                            })
                        } else {
                            json!({
                                "type": "mux-channel-message",
                                "payload": { "channelId": cid, "message": media_reply }
                            })
                        }
                    }
                };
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
    if filename.is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
    {
        return (StatusCode::BAD_REQUEST, "invalid filename").into_response();
    }
    let path = state.updates_dir.join(&filename);
    let content_type = if filename.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if filename.ends_with(".apk") {
        "application/vnd.android.package-archive"
    } else {
        "application/octet-stream"
    };
    let Ok(bytes) = tokio::fs::read(&path).await else {
        return (StatusCode::NOT_FOUND, "update file not found").into_response();
    };
    let total_len = bytes.len() as u64;
    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = crate::operators::transfer::parse_byte_range(range_val, total_len) {
            let slice = bytes[start as usize..=end as usize].to_vec();
            let content_range = format!("bytes {start}-{end}/{total_len}");
            return (
                StatusCode::PARTIAL_CONTENT,
                [
                    (header::CONTENT_TYPE, content_type.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                    (header::CONTENT_RANGE, content_range),
                    (header::CONTENT_LENGTH, slice.len().to_string()),
                ],
                slice,
            )
                .into_response();
        }
        return (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{total_len}"))],
        )
            .into_response();
    }
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::ACCEPT_RANGES, "bytes"),
        ],
        bytes,
    )
        .into_response()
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
        if names.len() > 20 {
            for old in &names[..names.len() - 20] {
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
    if let Err(err) = tokio::fs::create_dir_all(&state.diagnostics_dir).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            Json(json!({ "ok": false, "error": format!("failed to prepare diagnostics dir: {err}") })),
        )
            .into_response();
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let report_id = format!("diag-{now_ms}");
    let saved_at = now_ms.to_string();
    let envelope = json!({
        "id": report_id,
        "savedAtMs": now_ms,
        "daemonHostId": state.daemon_host_id,
        "deviceId": state.device_id,
        "report": body,
    });
    let file_path = state.diagnostics_dir.join(format!("{report_id}.json"));
    let serialized = match serde_json::to_vec_pretty(&envelope) {
        Ok(bytes) => bytes,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
                Json(json!({ "ok": false, "error": format!("serialize diagnostics failed: {err}") })),
            )
                .into_response();
        }
    };
    if let Err(err) = tokio::fs::write(&file_path, serialized).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            Json(json!({ "ok": false, "error": format!("write diagnostics failed: {err}") })),
        )
            .into_response();
    }
    // Keep only the latest 20 client diagnostic reports so disk usage stays bounded.
    if let Ok(mut rd) = tokio::fs::read_dir(&state.diagnostics_dir).await {
        let mut names: Vec<String> = Vec::new();
        while let Ok(Some(entry)) = rd.next_entry().await {
            if let Ok(name) = entry.file_name().into_string() {
                if name.starts_with("diag-") && name.ends_with(".json") {
                    names.push(name);
                }
            }
        }
        names.sort();
        if names.len() > 20 {
            for old in &names[..names.len() - 20] {
                let _ = tokio::fs::remove_file(state.diagnostics_dir.join(old)).await;
            }
        }
    }
    (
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
        .into_response()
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
