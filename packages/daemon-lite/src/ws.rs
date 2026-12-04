use crate::config::DaemonConfig;
use crate::media_bridge::{is_media_message, is_target_lane_media_reply, MediaBridge};
use crate::protocol::MuxConnectionState;
use crate::pty::PtyManager;
use crate::public_v1::{v1_router, PublicV1Runtime};
use crate::remote_window_catalog::RemoteWindowCatalog;
use axum::extract::ws::{Message as AxumWsMessage, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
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
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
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
    Raw,
    Target,
    Channel(String),
}

async fn handle_ws_socket(
    socket: WebSocket,
    daemon_host_id: String,
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
) {
    let (mut write, mut read) = socket.split();
    let mut mux = MuxConnectionState::new(daemon_host_id, Arc::clone(&pty));
    let mut pty_rx = pty.subscribe();
    let (media_tx, mut media_rx) = tokio::sync::mpsc::channel::<serde_json::Value>(128);
    let mut media_lane = MediaReplyLane::Target;

    loop {
        tokio::select! {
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
                                (MediaReplyLane::Raw, Some(&parsed))
                            };

                            if let Some(inner) = inner_opt {
                                let inner_type = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if inner_type == "remote-window-targets-request" {
                                    let req_id = inner
                                        .get("payload")
                                        .and_then(|p| p.get("requestId"))
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    let resp_payload = catalog.list_targets(req_id).await;
                                    let resp_msg = json!({
                                        "type": "remote-window-targets-response",
                                        "payload": resp_payload,
                                    });
                                    let wrapped = match &lane {
                                        MediaReplyLane::Raw => resp_msg,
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
                                if is_media_message(inner_type) {
                                    media_lane = lane;
                                    if media.forward(&mux.transport_id, inner, media_tx.clone()) {
                                        continue;
                                    }
                                }
                            }
                        }
                        let replies = mux.handle_text(&text);
                        for frame in replies {
                            if write.send(AxumWsMessage::Text(frame.text)).await.is_err() {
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
            Some(media_reply) = media_rx.recv() => {
                let reply_type = media_reply.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let wrapped = match &media_lane {
                    MediaReplyLane::Raw => media_reply,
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
                            let text_to_send = if mux.legacy_direct {
                                serde_json::from_str::<serde_json::Value>(&frame.text)
                                    .ok()
                                    .and_then(|v| v.get("payload").and_then(|p| p.get("message")).map(|m| m.to_string()))
                                    .unwrap_or(frame.text)
                            } else {
                                frame.text
                            };
                            if write.send(AxumWsMessage::Text(text_to_send)).await.is_err() {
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
        return upgrade.on_upgrade(move |socket| handle_ws_socket(socket, host_id, pty, media, catalog));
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

    Json(json!({
        "ok": true,
        "service": "zterm-daemon",
        "version": env!("CARGO_PKG_VERSION"),
        "pid": std::process::id(),
        "wsUrl": format!("ws://127.0.0.1:{}", state.port),
        "updatesUrl": format!("http://127.0.0.1:{}/updates/latest.json", state.port),
        "updatesDir": state.updates_dir.display().to_string(),
        "daemonHostId": state.daemon_host_id,
        "deviceId": state.device_id,
        "mediaLoad": {
            "onlineClients": active_streams_count,
            "activeEncoders": active_encoders,
            "activeStreamsCount": active_streams_count,
            "totalOutboundMbps": total_outbound_mbps,
            "maxUplinkMbps": max_uplink_mbps,
            "activeStreams": active_streams,
        },
    }))
    .into_response()
}

async fn handle_updates_file(
    State(state): State<WsServerState>,
    AxumPath(filename): AxumPath<String>,
) -> Response {
    if filename.is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
    {
        return (StatusCode::BAD_REQUEST, "invalid filename").into_response();
    }
    let path = state.updates_dir.join(&filename);
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let content_type = if filename.ends_with(".json") {
                "application/json; charset=utf-8"
            } else if filename.ends_with(".apk") {
                "application/vnd.android.package-archive"
            } else {
                "application/octet-stream"
            };
            ([(header::CONTENT_TYPE, content_type)], bytes).into_response()
        }
        Err(_) => (StatusCode::NOT_FOUND, "update file not found").into_response(),
    }
}

pub fn build_daemon_router(
    cfg: &DaemonConfig,
    pty: Arc<PtyManager>,
    public_v1: Arc<PublicV1Runtime>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
) -> Router {
    let state = WsServerState {
        daemon_host_id: cfg.daemon_host_id.clone(),
        device_id: cfg.device_id.clone(),
        auth_token: cfg.auth_token.clone(),
        port: cfg.port,
        updates_dir: cfg.zterm_dir.join("updates"),
        pty,
        media,
        catalog,
    };

    Router::new()
        .route("/", get(handle_root_or_ws))
        .route("/ws", get(handle_root_or_ws))
        .route("/health", get(handle_health))
        .route("/updates/:filename", get(handle_updates_file))
        .with_state(state)
        .merge(v1_router(public_v1))
}

pub async fn run_ws_server(
    cfg: DaemonConfig,
    pty: Arc<PtyManager>,
    public_v1: Arc<PublicV1Runtime>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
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

    let app = build_daemon_router(&cfg, pty, public_v1, media, catalog);
    if let Err(err) = axum::serve(listener, app).await {
        eprintln!("http/ws server error: {err}");
    }
}
