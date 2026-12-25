// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
use zterm_chip_wrapper::zterm_chips_typed;
use crate::operators::file_hub::FILE_HUB_ITEM_TOPIC;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use pipeline_runtime::ontology::CompositeChip;
use serde_json::json;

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

// @table:decisions id=daemon_lite.peer_deliver_decision_rules object=PublicV1HttpPolicy module=daemon_lite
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

// @table:decisions id=daemon_lite.sse_event_delivery_rules object=PublicV1HttpPolicy module=daemon_lite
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

// @table:decisions id=daemon_lite.public_v1_app_error_rules object=PublicV1HttpPolicy module=daemon_lite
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

zterm_chips_typed!(
    pub peer_deliver_pipeline<'a>,
    CompositeChip<PublicV1HttpPolicyTable, PeerDeliverInput<'a>, PeerDeliverPlan>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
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
);

pub fn peer_deliver_inspection() -> pipeline_runtime::ontology::Inspection {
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

pub(crate) fn app_lease_error_response(err: &str) -> Response {
    let (status, code, msg) = map_app_lease_error(err);
    (status, Json(json!({ "ok": false, "code": code, "message": msg }))).into_response()
}
