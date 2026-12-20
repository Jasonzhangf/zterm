use crate::operators::clipboard_hub::{self, ClipboardHubUpsertBody};
use crate::operators::file_hub::{
    self, FileHubItemQuery, FileHubListQuery, FileHubPullBody, FileHubUploadQuery,
    FILE_HUB_ITEM_TOPIC,
};
use crate::operators::public_v1::{
    now_iso, now_ms, EnvelopeRecord, MessageRecord, PublicV1Runtime, DEFAULT_APP_ID,
};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use futures_util::stream::Stream;
use pipeline_runtime::ontology::CompositeChip;
use serde::Deserialize;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::broadcast;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerDeliverOutcome {
    DeliverNow,
    QueueOffline,
    RejectFailFast,
}

#[derive(Debug, Clone, Copy)]
pub struct PeerDeliverDecisionRule {
    pub app_online: bool,
    pub is_durable_queue: Option<bool>,
    pub outcome: PeerDeliverOutcome,
    pub ok: bool,
    pub status: &'static str,
    pub stage: &'static str,
    pub queued: bool,
    pub persist: bool,
}

// @table:decisions object=PublicV1HttpPolicy module=daemon_lite
pub const PEER_DELIVER_DECISION_RULES: &[PeerDeliverDecisionRule] = &[
    PeerDeliverDecisionRule {
        app_online: true,
        is_durable_queue: None,
        outcome: PeerDeliverOutcome::DeliverNow,
        ok: true,
        status: "delivered",
        stage: "delivered_to_app",
        queued: false,
        persist: true,
    },
    PeerDeliverDecisionRule {
        app_online: false,
        is_durable_queue: Some(true),
        outcome: PeerDeliverOutcome::QueueOffline,
        ok: true,
        status: "target_app_offline",
        stage: "queued_peer_inbox",
        queued: true,
        persist: true,
    },
    PeerDeliverDecisionRule {
        app_online: false,
        is_durable_queue: Some(false),
        outcome: PeerDeliverOutcome::RejectFailFast,
        ok: false,
        status: "target_app_offline",
        stage: "rejected_fail_fast",
        queued: false,
        persist: false,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct SseEventDeliveryRule {
    pub delivered_online: bool,
    pub is_file_hub_topic: Option<bool>,
    pub emit_message: bool,
    pub emit_file_hub_item: bool,
}

// @table:decisions object=PublicV1HttpPolicy module=daemon_lite
pub const SSE_EVENT_DELIVERY_RULES: &[SseEventDeliveryRule] = &[
    SseEventDeliveryRule { delivered_online: false, is_file_hub_topic: None, emit_message: false, emit_file_hub_item: false },
    SseEventDeliveryRule { delivered_online: true, is_file_hub_topic: Some(false), emit_message: true, emit_file_hub_item: false },
    SseEventDeliveryRule { delivered_online: true, is_file_hub_topic: Some(true), emit_message: true, emit_file_hub_item: true },
];

#[derive(Debug, Clone, Copy)]
pub struct PublicV1AppErrorRule {
    pub prefix: Option<&'static str>,
    pub status_code: u16,
    pub code: &'static str,
}

// @table:decisions object=PublicV1HttpPolicy module=daemon_lite
pub const PUBLIC_V1_APP_ERROR_RULES: &[PublicV1AppErrorRule] = &[
    PublicV1AppErrorRule { prefix: Some("NOT_FOUND:"), status_code: 404, code: "not_found" },
    PublicV1AppErrorRule { prefix: Some("INVALID_REQUEST:"), status_code: 400, code: "invalid_request" },
    PublicV1AppErrorRule { prefix: None, status_code: 400, code: "invalid_request" },
];

#[derive(Debug, Clone, Copy)]
pub struct PublicV1HttpPolicyTable {
    pub durable_mode: &'static str,
    pub file_hub_topic: &'static str,
    pub deliver_rules: &'static [PeerDeliverDecisionRule],
    pub sse_rules: &'static [SseEventDeliveryRule],
}

pub const DEFAULT_PUBLIC_V1_HTTP_POLICY: PublicV1HttpPolicyTable = PublicV1HttpPolicyTable {
    durable_mode: "durable_queue",
    file_hub_topic: FILE_HUB_ITEM_TOPIC,
    deliver_rules: PEER_DELIVER_DECISION_RULES,
    sse_rules: SSE_EVENT_DELIVERY_RULES,
};

#[derive(Debug, Clone, Copy)]
pub struct PeerDeliverInput<'a> {
    pub app_online: bool,
    pub delivery_mode: &'a str,
    pub topic: Option<&'a str>,
}

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedPeerDeliverFacts {
    pub app_online: bool,
    pub is_durable_queue: bool,
    pub is_file_hub_topic: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeerDeliverPlan {
    pub outcome: PeerDeliverOutcome,
    pub ok: bool,
    pub status: &'static str,
    pub stage: &'static str,
    pub queued: bool,
    pub persist: bool,
    pub emit_message_sse: bool,
    pub emit_file_hub_sse: bool,
}

fn chip_classify_peer_delivery_facts(
    cold: &PublicV1HttpPolicyTable,
    input: PeerDeliverInput<'_>,
) -> Result<ClassifiedPeerDeliverFacts, String> {
    Ok(ClassifiedPeerDeliverFacts {
        app_online: input.app_online,
        is_durable_queue: input.delivery_mode == cold.durable_mode,
        is_file_hub_topic: input.topic == Some(cold.file_hub_topic),
    })
}

fn chip_decide_peer_delivery_plan(
    cold: &PublicV1HttpPolicyTable,
    facts: ClassifiedPeerDeliverFacts,
) -> Result<PeerDeliverPlan, String> {
    let rule = table_engine::decide(
        cold.deliver_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.app_online == facts.app_online
                && r.is_durable_queue.is_none_or(|v| v == facts.is_durable_queue)
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?[0];
    let delivered_online = rule.outcome == PeerDeliverOutcome::DeliverNow;
    let sse = table_engine::decide(
        cold.sse_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.delivered_online == delivered_online
                && r.is_file_hub_topic.is_none_or(|v| v == facts.is_file_hub_topic)
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?[0];
    Ok(PeerDeliverPlan {
        outcome: rule.outcome,
        ok: rule.ok,
        status: rule.status,
        stage: rule.stage,
        queued: rule.queued,
        persist: rule.persist,
        emit_message_sse: sse.emit_message,
        emit_file_hub_sse: sse.emit_file_hub_item,
    })
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn peer_deliver_pipeline<'a>(
) -> impl CompositeChip<PublicV1HttpPolicyTable, PeerDeliverInput<'a>, PeerDeliverPlan> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.public_v1.peer_deliver",
        "peer_deliver_facts",
        "peer_deliver_plan",
        [
            Chip::new(
                "classify_peer_delivery_facts",
                "peer_deliver_facts",
                "classified_deliver",
                Effect::Pure,
                chip_classify_peer_delivery_facts,
            ),
            Chip::new(
                "decide_peer_delivery_plan",
                "classified_deliver",
                "peer_deliver_plan",
                Effect::Pure,
                chip_decide_peer_delivery_plan,
            ),
        ],
    )
}

pub(crate) fn peer_deliver_inspection() -> pipeline_runtime::ontology::Inspection {
    peer_deliver_pipeline().inspect()
}

pub fn map_app_lease_error(err: &str) -> (StatusCode, &'static str, &str) {
    let rule = table_engine::decide(
        PUBLIC_V1_APP_ERROR_RULES,
        table_engine::Mode::Ordered,
        |r| r.prefix.is_none_or(|p| err.starts_with(p)),
        |r| Ok(*r),
    )
    .map(|p| p[0])
    .unwrap_or(PUBLIC_V1_APP_ERROR_RULES[PUBLIC_V1_APP_ERROR_RULES.len() - 1]);
    let status = StatusCode::from_u16(rule.status_code).unwrap_or(StatusCode::BAD_REQUEST);
    let msg = rule
        .prefix
        .and_then(|p| err.strip_prefix(p))
        .unwrap_or(err);
    (status, rule.code, msg)
}

fn app_lease_error_response(err: &str) -> Response {
    let (status, code, msg) = map_app_lease_error(err);
    (status, Json(json!({ "ok": false, "code": code, "message": msg }))).into_response()
}

fn message_not_found_response() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({ "ok": false, "code": "not_found", "message": "message not found" })),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthLoginBody {
    username: String,
    password: String,
    relay_base_url: Option<String>,
    app_id: Option<String>,
    client_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterAppBody {
    app_id: String,
    instance_id: String,
    version: Option<String>,
    protocol_version: Option<u32>,
    status: Option<String>,
    capabilities: Option<Vec<String>>,
    metadata: Option<Value>,
    lease_ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HeartbeatAppBody {
    app_id: String,
    instance_id: String,
    status: Option<String>,
    metadata: Option<Value>,
    lease_ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendMessageBody {
    target_device_id: String,
    target_daemon_host_id: Option<String>,
    peer_base_url: Option<String>,
    envelope: SendEnvelopeInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendEnvelopeInput {
    source_app_id: Option<String>,
    target_app_id: Option<String>,
    topic: Option<String>,
    content_type: Option<String>,
    body: Value,
    correlation_id: Option<String>,
    delivery_mode: Option<String>,
    ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PeerDeliverBody {
    message_id: String,
    sender_device_id: Option<String>,
    sender_daemon_host_id: Option<String>,
    envelope: EnvelopeRecord,
}

#[derive(Deserialize)]
struct AuthQuery {
    token: Option<String>,
    #[serde(rename = "appId")]
    app_id: Option<String>,
}

pub(crate) fn unauthorized() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "ok": false, "code": "auth_invalid", "message": "unauthorized local token" })),
    )
        .into_response()
}

async fn handle_health(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let (apps_count, logged_in) = {
        let guard = rt.inner.lock().unwrap();
        let active = guard.apps.values().filter(|a| a.app.status != "offline").count();
        (active, guard.auth.logged_in)
    };
    let file_hub_configured = rt.local_storage.is_some()
        || rt.zterm_dir.join("file-hub-config.json").is_file();
    Json(json!({
        "ok": true,
        "protocolVersion": 1,
        "deviceId": rt.device_id,
        "daemonHostId": rt.daemon_host_id,
        "appsCount": apps_count,
        "loggedIn": logged_in,
        "fileHubConfigured": file_hub_configured,
        "capabilities": ["auth.v1", "apps.v1", "directory.v1", "messages.v1", "file-hub.v1"],
        "updatedAt": now_iso(),
    }))
    .into_response()
}

async fn handle_auth_status(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let auth = rt.inner.lock().unwrap().auth.clone();
    Json(json!({
        "ok": true,
        "loggedIn": auth.logged_in,
        "user": auth.user,
        "relayBaseUrl": auth.relay_base_url,
        "relayConnected": auth.relay_connected,
        "expiresAt": auth.expires_at,
    }))
    .into_response()
}

async fn handle_auth_login(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<AuthLoginBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let relay_base = body
        .relay_base_url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| rt.inner.lock().unwrap().auth.relay_base_url.clone());
    let Some(base) = relay_base else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "ok": false, "code": "invalid_request", "message": "relayBaseUrl is required" })),
        )
            .into_response();
    };
    let url = format!("{}/api/auth/login", base.trim_end_matches('/'));
    let resp = match rt
        .http_client
        .post(&url)
        .json(&json!({
            "username": body.username,
            "password": body.password,
            "appId": body.app_id.unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
            "clientName": body.client_name.unwrap_or_else(|| rt.daemon_host_id.clone()),
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "ok": false, "code": "peer_unreachable", "message": e.to_string() })),
            )
                .into_response();
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let parsed: Value = resp.json().await.unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        return (status, Json(parsed)).into_response();
    }

    let access_token = parsed
        .get("accessToken")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let refresh_token = parsed
        .get("refreshToken")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let expires_at = parsed
        .get("expiresAt")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let user = parsed.get("user").cloned();

    rt.update_relay_auth(
        base.clone(),
        access_token,
        refresh_token,
        expires_at.clone(),
        user.clone(),
        true,
    );

    Json(json!({
        "ok": true,
        "loggedIn": true,
        "user": user,
        "relayBaseUrl": base,
        "expiresAt": expires_at,
    }))
    .into_response()
}

async fn handle_auth_logout(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let (relay_base, access_token) = {
        let mut guard = rt.inner.lock().unwrap();
        let rb = guard.auth.relay_base_url.clone();
        let at = guard.auth.access_token.take();
        guard.auth.refresh_token = None;
        guard.auth.expires_at = None;
        guard.auth.user = None;
        guard.auth.logged_in = false;
        guard.auth.relay_connected = false;
        (rb, at)
    };
    if let (Some(base), Some(tok)) = (relay_base, access_token) {
        let url = format!("{}/api/auth/logout", base.trim_end_matches('/'));
        let _ = rt.http_client.post(&url).bearer_auth(tok).send().await;
    }
    Json(json!({ "ok": true, "loggedIn": false })).into_response()
}

async fn handle_apps_register(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<RegisterAppBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    match rt.apply_app_lease(
        crate::config::ontology::AppLeaseOp::Register,
        body.app_id,
        body.instance_id,
        body.version,
        body.protocol_version,
        body.status,
        body.capabilities,
        body.metadata,
        body.lease_ttl_ms,
    ) {
        Ok((app, ttl)) => Json(json!({ "ok": true, "app": app, "leaseTtlMs": ttl })).into_response(),
        Err(err) => app_lease_error_response(&err),
    }
}

async fn handle_apps_heartbeat(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<HeartbeatAppBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    match rt.apply_app_lease(
        crate::config::ontology::AppLeaseOp::Heartbeat,
        body.app_id,
        body.instance_id,
        None,
        None,
        body.status,
        None,
        body.metadata,
        body.lease_ttl_ms,
    ) {
        Ok((updated_app, _)) => Json(json!({ "ok": true, "app": updated_app })).into_response(),
        Err(err) => app_lease_error_response(&err),
    }
}

async fn handle_apps_delete(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath((app_id, instance_id)): AxumPath<(String, String)>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let key = format!("{}:{}", app_id.trim(), instance_id.trim());
    let removed = rt.inner.lock().unwrap().apps.remove(&key).is_some();
    if removed {
        rt.directory_changed.notify_one();
    }
    Json(json!({ "ok": true, "removed": removed })).into_response()
}

async fn handle_directory(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    match rt.fetch_directory_from_relay(q.app_id.as_deref()).await {
        Ok(body) => Json(body).into_response(),
        Err((status, body)) => (status, Json(body)).into_response(),
    }
}

async fn handle_messages_send(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<SendMessageBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let message_id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    let delivery_mode = body
        .envelope
        .delivery_mode
        .unwrap_or_else(|| "durable_queue".to_string());
    let envelope = EnvelopeRecord {
        source_app_id: body
            .envelope
            .source_app_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
        target_app_id: body
            .envelope
            .target_app_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_APP_ID.to_string()),
        topic: body.envelope.topic,
        content_type: body
            .envelope
            .content_type
            .unwrap_or_else(|| "application/json".to_string()),
        body: body.envelope.body,
        correlation_id: body.envelope.correlation_id,
        delivery_mode: delivery_mode.clone(),
        ttl_ms: body.envelope.ttl_ms,
    };
    let mut record = MessageRecord {
        message_id: message_id.clone(),
        direction: "outbound".to_string(),
        status: "pending".to_string(),
        stage: "sending".to_string(),
        route_kind: None,
        queued: false,
        acked: false,
        consumed: false,
        target_device_id: Some(body.target_device_id),
        target_daemon_host_id: body.target_daemon_host_id,
        sender_device_id: Some(rt.device_id.clone()),
        sender_daemon_host_id: Some(rt.daemon_host_id.clone()),
        envelope,
        created_at_ms: now,
        expires_at_ms: body.envelope.ttl_ms.map(|ttl| now + ttl),
        updated_at: now_iso(),
    };

    let (status, stage, route_kind, queued) = rt
        .deliver_to_peer(&record, body.peer_base_url.as_deref())
        .await;
    record.status = status.clone();
    record.stage = stage.clone();
    record.route_kind = route_kind.clone();
    record.queued = queued;
    record.updated_at = now_iso();

    {
        let mut guard = rt.inner.lock().unwrap();
        guard.messages.insert(message_id.clone(), record.clone());
        rt.persist_state_locked(&guard);
    }

    Json(json!({
        "ok": status == "delivered" || queued,
        "messageId": message_id,
        "status": status,
        "stage": stage,
        "routeKind": route_kind,
        "queued": queued,
    }))
    .into_response()
}

async fn handle_peer_deliver(
    State(rt): State<Arc<PublicV1Runtime>>,
    Json(body): Json<PeerDeliverBody>,
) -> Response {
    let target_app_id = if body.envelope.target_app_id.trim().is_empty() {
        DEFAULT_APP_ID.to_string()
    } else {
        body.envelope.target_app_id.trim().to_string()
    };
    let now = now_ms();
    let app_online = {
        let guard = rt.inner.lock().unwrap();
        guard.apps.values().any(|entry| {
            entry.app.app_id == target_app_id
                && entry.app.status != "offline"
                && entry.expires_at_ms > now
        })
    };

    let plan = peer_deliver_pipeline()
        .run(
            &DEFAULT_PUBLIC_V1_HTTP_POLICY,
            PeerDeliverInput {
                app_online,
                delivery_mode: &body.envelope.delivery_mode,
                topic: body.envelope.topic.as_deref(),
            },
        )
        .expect("peer deliver decision plan");

    if !plan.persist {
        return Json(json!({
            "ok": plan.ok,
            "messageId": body.message_id,
            "status": plan.status,
            "stage": plan.stage,
            "queued": plan.queued,
        }))
        .into_response();
    }

    let record = MessageRecord {
        message_id: body.message_id.clone(),
        direction: "inbound".to_string(),
        status: plan.status.to_string(),
        stage: plan.stage.to_string(),
        route_kind: Some("peer-http".to_string()),
        queued: plan.queued,
        acked: false,
        consumed: false,
        target_device_id: Some(rt.device_id.clone()),
        target_daemon_host_id: Some(rt.daemon_host_id.clone()),
        sender_device_id: body.sender_device_id,
        sender_daemon_host_id: body.sender_daemon_host_id,
        envelope: body.envelope,
        created_at_ms: now,
        expires_at_ms: None,
        updated_at: now_iso(),
    };

    {
        let mut guard = rt.inner.lock().unwrap();
        guard.messages.insert(body.message_id.clone(), record.clone());
        rt.persist_state_locked(&guard);
    }

    if plan.emit_message_sse {
        rt.emit_sse(
            Some(target_app_id.clone()),
            "message",
            serde_json::to_value(&record).unwrap_or_default(),
        );
    }
    if plan.emit_file_hub_sse {
        rt.emit_sse(
            Some(target_app_id),
            "file_hub_item",
            record.envelope.body.clone(),
        );
    }

    Json(json!({
        "ok": plan.ok,
        "messageId": body.message_id,
        "status": plan.status,
        "stage": plan.stage,
        "queued": plan.queued,
    }))
    .into_response()
}

struct ChannelSseStream {
    rx: tokio::sync::mpsc::Receiver<Event>,
}

impl Stream for ChannelSseStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(Some(ev)) => Poll::Ready(Some(Ok(ev))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

async fn handle_messages_stream(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let app_id = q
        .app_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_APP_ID.to_string());

    let mut broadcast_rx = rt.sse_tx.subscribe();
    let (tx, rx) = tokio::sync::mpsc::channel::<Event>(256);

    let initial_events = {
        let mut list = Vec::new();
        list.push(
            Event::default()
                .event("ready")
                .data(json!({ "appId": app_id, "deviceId": rt.device_id }).to_string()),
        );
        let guard = rt.inner.lock().unwrap();
        let mut unconsumed: Vec<&MessageRecord> = guard
            .messages
            .values()
            .filter(|m| {
                m.direction == "inbound"
                    && m.envelope.target_app_id == app_id
                    && !m.consumed
            })
            .collect();
        unconsumed.sort_by_key(|m| m.created_at_ms);
        for msg in unconsumed {
            list.push(
                Event::default()
                    .event("message")
                    .data(serde_json::to_value(msg).unwrap_or_default().to_string()),
            );
        }
        list
    };

    tokio::spawn(async move {
        for ev in initial_events {
            if tx.send(ev).await.is_err() {
                return;
            }
        }
        loop {
            match broadcast_rx.recv().await {
                Ok(item) => {
                    let matches = match &item.target_app_id {
                        None => true,
                        Some(target) => target == &app_id,
                    };
                    if matches {
                        let ev = Event::default()
                            .event(item.event_name)
                            .data(item.data.to_string());
                        if tx.send(ev).await.is_err() {
                            return;
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    });

    Sse::new(ChannelSseStream { rx })
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response()
}

async fn handle_message_ack(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(message_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let mut guard = rt.inner.lock().unwrap();
    let Some(msg) = guard.messages.get_mut(&message_id) else {
        return message_not_found_response();
    };
    msg.acked = true;
    msg.updated_at = now_iso();
    let snapshot = msg.clone();
    rt.persist_state_locked(&guard);
    Json(json!({ "ok": true, "message": snapshot })).into_response()
}

async fn handle_message_consume(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(message_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let mut guard = rt.inner.lock().unwrap();
    let Some(msg) = guard.messages.get_mut(&message_id) else {
        return message_not_found_response();
    };
    msg.acked = true;
    msg.consumed = true;
    msg.updated_at = now_iso();
    let snapshot = msg.clone();
    rt.persist_state_locked(&guard);
    Json(json!({ "ok": true, "message": snapshot })).into_response()
}

async fn handle_message_status(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(message_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    let guard = rt.inner.lock().unwrap();
    let Some(msg) = guard.messages.get(&message_id) else {
        return message_not_found_response();
    };
    Json(json!({ "ok": true, "message": msg })).into_response()
}

#[derive(Deserialize)]
struct FileHubConfigQuery {
    token: Option<String>,
    device: Option<String>,
}

async fn handle_file_hub_config_get(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubConfigQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_config_get(&rt, q.device.as_deref()).await
}

async fn handle_file_hub_config_put(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<Value>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_config_put(&rt, body).await
}

async fn handle_file_hub_items_list(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubListQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_items_list(&rt, q).await
}

async fn handle_file_hub_items_upload(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubUploadQuery>,
    body: Body,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_items_upload(&rt, headers, q, body).await
}

async fn handle_file_hub_item_get(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubItemQuery>,
    AxumPath(item_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_item_get(&rt, &item_id, q).await
}

async fn handle_file_hub_item_delete(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubItemQuery>,
    AxumPath(item_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_item_delete(&rt, &item_id, q).await
}

async fn handle_file_hub_item_content_get(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubItemQuery>,
    AxumPath(item_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_item_content(&rt, headers, &item_id, q, false).await
}

async fn handle_file_hub_item_content_head(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<FileHubItemQuery>,
    AxumPath(item_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_item_content(&rt, headers, &item_id, q, true).await
}

async fn handle_file_hub_item_pull(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(item_id): AxumPath<String>,
    body: Option<Json<FileHubPullBody>>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    file_hub::handle_item_pull(&rt, &item_id, body.map(|b| b.0).unwrap_or_default()).await
}

async fn handle_clipboard_hub_items_list(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    clipboard_hub::handle_items_list(&rt).await
}

async fn handle_clipboard_hub_items_upsert(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    Json(body): Json<ClipboardHubUpsertBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    clipboard_hub::handle_items_upsert(&rt, body).await
}

async fn handle_clipboard_hub_item_delete(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<AuthQuery>,
    AxumPath(entry_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, q.token.as_deref()) {
        return unauthorized();
    }
    clipboard_hub::handle_item_delete(&rt, &entry_id).await
}

pub fn v1_router(rt: Arc<PublicV1Runtime>) -> Router {
    Router::new()
        .route("/v1/health", get(handle_health))
        .route("/v1/auth/status", get(handle_auth_status))
        .route("/v1/auth/login", post(handle_auth_login))
        .route("/v1/auth/logout", post(handle_auth_logout))
        .route("/v1/apps/register", post(handle_apps_register))
        .route("/v1/apps/heartbeat", post(handle_apps_heartbeat))
        .route("/v1/apps/:app_id/:instance_id", delete(handle_apps_delete))
        .route("/v1/directory", get(handle_directory))
        .route("/v1/messages/send", post(handle_messages_send))
        .route("/v1/messages/stream", get(handle_messages_stream))
        .route("/v1/messages/:message_id/ack", post(handle_message_ack))
        .route("/v1/messages/:message_id/consume", post(handle_message_consume))
        .route("/v1/messages/:message_id/status", get(handle_message_status))
        .route("/v1/peer/deliver", post(handle_peer_deliver))
        .route(
            "/v1/file-hub/config",
            get(handle_file_hub_config_get).put(handle_file_hub_config_put),
        )
        .route(
            "/v1/file-hub/items",
            get(handle_file_hub_items_list)
                .post(handle_file_hub_items_upload)
                .layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/v1/file-hub/items/:item_id",
            get(handle_file_hub_item_get).delete(handle_file_hub_item_delete),
        )
        .route(
            "/v1/file-hub/items/:item_id/content",
            get(handle_file_hub_item_content_get).head(handle_file_hub_item_content_head),
        )
        .route("/v1/file-hub/items/:item_id/pull", post(handle_file_hub_item_pull))
        .route(
            "/v1/clipboard-hub/items",
            get(handle_clipboard_hub_items_list)
                .post(handle_clipboard_hub_items_upsert)
                .layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/v1/clipboard-hub/items/:entry_id",
            axum::routing::delete(handle_clipboard_hub_item_delete),
        )
        .merge(crate::skeleton::public_v1_infra_http::v1_infra_router(Arc::clone(&rt)))
        .with_state(rt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_v1_http_decision_tables_and_circuit_cover_every_row() {
        assert_eq!(peer_deliver_inspection().graph.id, "daemon.public_v1.peer_deliver");

        for row in PEER_DELIVER_DECISION_RULES {
            let plan = peer_deliver_pipeline()
                .run(
                    &DEFAULT_PUBLIC_V1_HTTP_POLICY,
                    PeerDeliverInput {
                        app_online: row.app_online,
                        delivery_mode: if row.is_durable_queue == Some(true) { "durable_queue" } else { "best_effort" },
                        topic: Some(FILE_HUB_ITEM_TOPIC),
                    },
                )
                .unwrap();
            assert_eq!(plan.outcome, row.outcome);
            assert_eq!(plan.ok, row.ok);
            assert_eq!(plan.status, row.status);
            assert_eq!(plan.stage, row.stage);
            assert_eq!(plan.queued, row.queued);
            assert_eq!(plan.persist, row.persist);
            assert_eq!(plan.emit_message_sse, row.outcome == PeerDeliverOutcome::DeliverNow);
            assert_eq!(plan.emit_file_hub_sse, row.outcome == PeerDeliverOutcome::DeliverNow);
        }

        let no_topic = peer_deliver_pipeline()
            .run(
                &DEFAULT_PUBLIC_V1_HTTP_POLICY,
                PeerDeliverInput {
                    app_online: true,
                    delivery_mode: "durable_queue",
                    topic: Some("other"),
                },
            )
            .unwrap();
        assert!(no_topic.emit_message_sse);
        assert!(!no_topic.emit_file_hub_sse);

        assert_eq!(map_app_lease_error("NOT_FOUND:missing"), (StatusCode::NOT_FOUND, "not_found", "missing"));
        assert_eq!(map_app_lease_error("INVALID_REQUEST:bad"), (StatusCode::BAD_REQUEST, "invalid_request", "bad"));
        assert_eq!(map_app_lease_error("other"), (StatusCode::BAD_REQUEST, "invalid_request", "other"));
    }
}
