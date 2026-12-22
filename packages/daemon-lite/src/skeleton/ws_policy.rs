use crate::operators::delivery::DeliveryManager;
use crate::operators::media_bridge::is_media_message;
use crate::operators::transfer::TransferManager;
use crate::operators::windows_unlock::is_unlock_message;
use pipeline_runtime::ontology::CompositeChip;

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
        [h.strip_prefix("Bearer "), h.strip_prefix("bearer ")]
            .into_iter()
            .flatten()
            .next()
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

pub fn ws_auth_inspection() -> pipeline_runtime::ontology::Inspection {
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
    let candidates = [
        (input.inner_type == "remote-window-targets-request", "remote-window-targets-request"),
        (is_unlock_message(input.inner_type), "unlock"),
        (input.inner_type == "diagnostics-report-upload", "diagnostics-report-upload"),
        (DeliveryManager::is_delivery_message(input.inner_type), "delivery"),
        (TransferManager::is_transfer_message(input.inner_type), "transfer"),
        (is_media_message(input.inner_type), "media"),
    ];
    let match_key = candidates
        .into_iter()
        .find(|(matched, _)| *matched)
        .map_or("mux-core", |(_, key)| key);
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

pub fn ws_dispatch_inbound_inspection() -> pipeline_runtime::ontology::Inspection {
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

