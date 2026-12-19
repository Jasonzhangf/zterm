use crate::operators::pty::PtyManager;
use pipeline_runtime::ontology::CompositeChip;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_BUFFER_SYNC_BYTES: usize = 48_000;
const MIN_ADAPTIVE_COLS: u64 = 20;

/// Single authoritative reply lane for mux control/channel envelopes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MuxReplyLane {
    Target,
    Channel(String),
}

impl MuxReplyLane {
    pub fn channel_id(&self) -> Option<&str> {
        match self {
            Self::Target => None,
            Self::Channel(id) => Some(id.as_str()),
        }
    }

    pub fn into_channel_id(self) -> Option<String> {
        match self {
            Self::Target => None,
            Self::Channel(id) => Some(id),
        }
    }
}

/// Single authoritative mux envelope unwrapper shared by WS and Relay transports.
pub fn unwrap_mux_envelope(parsed: &Value) -> (MuxReplyLane, Option<&Value>) {
    let outer_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let payload = parsed.get("payload");
    match outer_type {
        "mux-channel-message" => {
            let cid = payload
                .and_then(|p| p.get("channelId"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            (
                MuxReplyLane::Channel(cid),
                payload.and_then(|p| p.get("message")),
            )
        }
        "mux-target-message" => (
            MuxReplyLane::Target,
            payload.and_then(|p| p.get("message")),
        ),
        _ => (MuxReplyLane::Target, None),
    }
}

/// Single authoritative mux envelope wrapper shared by protocol, WS, transfer, and unlock.
pub fn wrap_mux_envelope(channel_id: Option<&str>, message: Value) -> Value {
    match channel_id {
        Some(cid) => json!({
            "type": "mux-channel-message",
            "payload": { "channelId": cid, "message": message }
        }),
        None => json!({
            "type": "mux-target-message",
            "payload": { "message": message }
        }),
    }
}

/// Wrap an envelope directly into an `OutboundFrame`.
pub fn wrap_mux_frame(channel_id: Option<&str>, bulk: bool, message: Value) -> OutboundFrame {
    OutboundFrame::new(bulk, wrap_mux_envelope(channel_id, message).to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxOuterFrameKind {
    Hello,
    Ping,
    TargetMessage,
    ChannelOpen,
    ChannelMessage,
    ChannelClose,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
pub struct MuxOuterFrameRule {
    pub wire_type: &'static str,
    pub kind: MuxOuterFrameKind,
}

// @table:decisions object=MuxProtocolFrame module=daemon_lite
pub const MUX_OUTER_FRAME_RULES: &[MuxOuterFrameRule] = &[
    MuxOuterFrameRule { wire_type: "mux-hello", kind: MuxOuterFrameKind::Hello },
    MuxOuterFrameRule { wire_type: "mux-ping", kind: MuxOuterFrameKind::Ping },
    MuxOuterFrameRule { wire_type: "mux-target-message", kind: MuxOuterFrameKind::TargetMessage },
    MuxOuterFrameRule { wire_type: "mux-channel-open", kind: MuxOuterFrameKind::ChannelOpen },
    MuxOuterFrameRule { wire_type: "mux-channel-message", kind: MuxOuterFrameKind::ChannelMessage },
    MuxOuterFrameRule { wire_type: "mux-channel-close", kind: MuxOuterFrameKind::ChannelClose },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxTargetMessageKind {
    ListSessions,
    TerminalSnapshotRequest,
    TmuxCreateSession,
    TmuxUpdateSessionTtl,
    TmuxRenameSession,
    TmuxKillSession,
}

#[derive(Debug, Clone, Copy)]
pub struct MuxTargetMessageRule {
    pub inner_type: &'static str,
    pub kind: MuxTargetMessageKind,
    pub error_code: &'static str,
    pub bulk: bool,
}

// @table:decisions object=MuxProtocolFrame module=daemon_lite
pub const MUX_TARGET_MESSAGE_RULES: &[MuxTargetMessageRule] = &[
    MuxTargetMessageRule {
        inner_type: "list-sessions",
        kind: MuxTargetMessageKind::ListSessions,
        error_code: "",
        bulk: false,
    },
    MuxTargetMessageRule {
        inner_type: "terminal-snapshot-request",
        kind: MuxTargetMessageKind::TerminalSnapshotRequest,
        error_code: "session_not_found",
        bulk: true,
    },
    MuxTargetMessageRule {
        inner_type: "tmux-create-session",
        kind: MuxTargetMessageKind::TmuxCreateSession,
        error_code: "tmux_create_failed",
        bulk: false,
    },
    MuxTargetMessageRule {
        inner_type: "tmux-update-session-ttl",
        kind: MuxTargetMessageKind::TmuxUpdateSessionTtl,
        error_code: "tmux_ttl_failed",
        bulk: false,
    },
    MuxTargetMessageRule {
        inner_type: "tmux-rename-session",
        kind: MuxTargetMessageKind::TmuxRenameSession,
        error_code: "tmux_rename_failed",
        bulk: false,
    },
    MuxTargetMessageRule {
        inner_type: "tmux-kill-session",
        kind: MuxTargetMessageKind::TmuxKillSession,
        error_code: "tmux_kill_failed",
        bulk: false,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxChannelMessageKind {
    Input,
    Resize,
    BodySubscription,
    BufferHeadRequest,
    BufferSyncRequest,
}

#[derive(Debug, Clone, Copy)]
pub struct MuxChannelMessageRule {
    pub inner_type: &'static str,
    pub kind: MuxChannelMessageKind,
}

// @table:decisions object=MuxProtocolFrame module=daemon_lite
pub const MUX_CHANNEL_MESSAGE_RULES: &[MuxChannelMessageRule] = &[
    MuxChannelMessageRule { inner_type: "input", kind: MuxChannelMessageKind::Input },
    MuxChannelMessageRule { inner_type: "resize", kind: MuxChannelMessageKind::Resize },
    MuxChannelMessageRule { inner_type: "body-subscription", kind: MuxChannelMessageKind::BodySubscription },
    MuxChannelMessageRule { inner_type: "buffer-head-request", kind: MuxChannelMessageKind::BufferHeadRequest },
    MuxChannelMessageRule { inner_type: "buffer-sync-request", kind: MuxChannelMessageKind::BufferSyncRequest },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdaptiveWidthAction {
    Acquire,
    Release,
    Noop,
}

#[derive(Debug, Clone, Copy)]
pub struct MuxAdaptiveWidthRule {
    pub is_adaptive_mode: Option<bool>,
    pub body_subscribed: Option<bool>,
    pub has_explicit_cols: Option<bool>,
    pub action: AdaptiveWidthAction,
}

// @table:decisions object=MuxProtocolFrame module=daemon_lite
pub const MUX_ADAPTIVE_WIDTH_RULES: &[MuxAdaptiveWidthRule] = &[
    MuxAdaptiveWidthRule {
        is_adaptive_mode: Some(true),
        body_subscribed: Some(true),
        has_explicit_cols: Some(true),
        action: AdaptiveWidthAction::Acquire,
    },
    MuxAdaptiveWidthRule {
        is_adaptive_mode: Some(true),
        body_subscribed: Some(true),
        has_explicit_cols: Some(false),
        action: AdaptiveWidthAction::Noop,
    },
    MuxAdaptiveWidthRule {
        is_adaptive_mode: Some(false),
        body_subscribed: None,
        has_explicit_cols: None,
        action: AdaptiveWidthAction::Release,
    },
    MuxAdaptiveWidthRule {
        is_adaptive_mode: Some(true),
        body_subscribed: Some(false),
        has_explicit_cols: None,
        action: AdaptiveWidthAction::Release,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelOpenOutcome {
    RejectIdentityMismatch,
    RejectSessionNotFound,
    OpenSession,
}

#[derive(Debug, Clone, Copy)]
pub struct MuxChannelOpenRule {
    pub has_expected_id: Option<bool>,
    pub expected_found: Option<bool>,
    pub snapshot_found: Option<bool>,
    pub outcome: ChannelOpenOutcome,
}

// @table:decisions object=MuxProtocolFrame module=daemon_lite
pub const MUX_CHANNEL_OPEN_PLAN_RULES: &[MuxChannelOpenRule] = &[
    MuxChannelOpenRule {
        has_expected_id: Some(true),
        expected_found: Some(false),
        snapshot_found: None,
        outcome: ChannelOpenOutcome::RejectIdentityMismatch,
    },
    MuxChannelOpenRule {
        has_expected_id: None,
        expected_found: None,
        snapshot_found: Some(false),
        outcome: ChannelOpenOutcome::RejectSessionNotFound,
    },
    MuxChannelOpenRule {
        has_expected_id: None,
        expected_found: None,
        snapshot_found: Some(true),
        outcome: ChannelOpenOutcome::OpenSession,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct MuxProtocolPolicyTable {
    pub min_adaptive_cols: u64,
    pub adaptive_width_mode: &'static str,
    pub outer_rules: &'static [MuxOuterFrameRule],
    pub target_rules: &'static [MuxTargetMessageRule],
    pub channel_rules: &'static [MuxChannelMessageRule],
    pub adaptive_width_rules: &'static [MuxAdaptiveWidthRule],
}

pub const DEFAULT_MUX_PROTOCOL_POLICY: MuxProtocolPolicyTable = MuxProtocolPolicyTable {
    min_adaptive_cols: MIN_ADAPTIVE_COLS,
    adaptive_width_mode: "adaptive-phone",
    outer_rules: MUX_OUTER_FRAME_RULES,
    target_rules: MUX_TARGET_MESSAGE_RULES,
    channel_rules: MUX_CHANNEL_MESSAGE_RULES,
    adaptive_width_rules: MUX_ADAPTIVE_WIDTH_RULES,
};

#[derive(Debug, Clone, Copy)]
pub struct MuxRouteInput<'a> {
    pub outer_type: &'a str,
    pub inner_type: &'a str,
}

#[derive(Debug, Clone, Copy)]
pub struct MuxOuterClassified<'a> {
    pub outer_kind: MuxOuterFrameKind,
    pub inner_type: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxResolvedRoute {
    Outer(MuxOuterFrameKind),
    Target { kind: MuxTargetMessageKind, error_code: &'static str, bulk: bool },
    Channel(MuxChannelMessageKind),
    Ignore,
}

fn chip_classify_outer_frame<'a>(
    cold: &MuxProtocolPolicyTable,
    raw: MuxRouteInput<'a>,
) -> Result<MuxOuterClassified<'a>, String> {
    let outer_kind = table_engine::find_rule(cold.outer_rules, |r| r.wire_type == raw.outer_type)
        .map_err(str::to_string)?
        .map_or(MuxOuterFrameKind::Unknown, |r| r.kind);
    Ok(MuxOuterClassified {
        outer_kind,
        inner_type: raw.inner_type,
    })
}

fn chip_resolve_inner_route(
    cold: &MuxProtocolPolicyTable,
    classified: MuxOuterClassified<'_>,
) -> Result<MuxResolvedRoute, String> {
    match classified.outer_kind {
        MuxOuterFrameKind::TargetMessage => {
            let route = table_engine::find_rule(cold.target_rules, |r| {
                r.inner_type == classified.inner_type
            })
            .map_err(str::to_string)?
            .map_or(MuxResolvedRoute::Ignore, |r| MuxResolvedRoute::Target {
                kind: r.kind,
                error_code: r.error_code,
                bulk: r.bulk,
            });
            Ok(route)
        }
        MuxOuterFrameKind::ChannelMessage => {
            let route = table_engine::find_rule(cold.channel_rules, |r| {
                r.inner_type == classified.inner_type
            })
            .map_err(str::to_string)?
            .map_or(MuxResolvedRoute::Ignore, |r| MuxResolvedRoute::Channel(r.kind));
            Ok(route)
        }
        MuxOuterFrameKind::Unknown => Ok(MuxResolvedRoute::Ignore),
        other => Ok(MuxResolvedRoute::Outer(other)),
    }
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn route_mux_frame_pipeline<'a>(
) -> impl CompositeChip<MuxProtocolPolicyTable, MuxRouteInput<'a>, MuxResolvedRoute> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.protocol.route_frame",
        "raw_frame",
        "frame_route",
        [
            Chip::new(
                "classify_outer_frame",
                "raw_frame",
                "outer_classified",
                Effect::Pure,
                chip_classify_outer_frame,
            ),
            Chip::new(
                "resolve_inner_route",
                "outer_classified",
                "frame_route",
                Effect::Pure,
                chip_resolve_inner_route,
            ),
        ],
    )
}

pub(crate) fn route_frame_inspection() -> pipeline_runtime::ontology::Inspection {
    route_mux_frame_pipeline().inspect()
}

#[derive(Debug, Clone, Copy)]
pub struct AdaptiveWidthInput<'a> {
    pub width_mode: &'a str,
    pub body_subscribed: bool,
    pub cols: Option<u64>,
}

#[derive(Debug, Clone, Copy)]
pub struct NormalizedAdaptiveWidthFacts {
    pub is_adaptive_mode: bool,
    pub body_subscribed: bool,
    pub explicit_cols: Option<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdaptiveWidthPlan {
    pub action: AdaptiveWidthAction,
    pub cols: Option<u16>,
}

fn chip_normalize_width_facts(
    cold: &MuxProtocolPolicyTable,
    input: AdaptiveWidthInput<'_>,
) -> Result<NormalizedAdaptiveWidthFacts, String> {
    Ok(NormalizedAdaptiveWidthFacts {
        is_adaptive_mode: input.width_mode == cold.adaptive_width_mode,
        body_subscribed: input.body_subscribed,
        explicit_cols: input
            .cols
            .filter(|&c| c >= cold.min_adaptive_cols)
            .map(|c| c as u16),
    })
}

fn chip_decide_adaptive_width(
    cold: &MuxProtocolPolicyTable,
    facts: NormalizedAdaptiveWidthFacts,
) -> Result<AdaptiveWidthPlan, String> {
    let has_cols = facts.explicit_cols.is_some();
    let plan = table_engine::decide(
        cold.adaptive_width_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.is_adaptive_mode.is_none_or(|v| v == facts.is_adaptive_mode)
                && r.body_subscribed.is_none_or(|v| v == facts.body_subscribed)
                && r.has_explicit_cols.is_none_or(|v| v == has_cols)
        },
        |r| Ok(r.action),
    )
    .map_err(str::to_string)?;
    Ok(AdaptiveWidthPlan {
        action: plan[0],
        cols: facts.explicit_cols,
    })
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn adaptive_width_pipeline<'a>(
) -> impl CompositeChip<MuxProtocolPolicyTable, AdaptiveWidthInput<'a>, AdaptiveWidthPlan> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.protocol.adaptive_width_plan",
        "width_facts",
        "width_action",
        [
            Chip::new(
                "normalize_width_facts",
                "width_facts",
                "normalized_width",
                Effect::Pure,
                chip_normalize_width_facts,
            ),
            Chip::new(
                "decide_adaptive_width",
                "normalized_width",
                "width_action",
                Effect::Pure,
                chip_decide_adaptive_width,
            ),
        ],
    )
}

pub(crate) fn adaptive_width_inspection() -> pipeline_runtime::ontology::Inspection {
    adaptive_width_pipeline().inspect()
}

pub fn decide_channel_open_outcome(
    has_expected_id: bool,
    expected_found: bool,
    snapshot_found: bool,
) -> ChannelOpenOutcome {
    table_engine::decide(
        MUX_CHANNEL_OPEN_PLAN_RULES,
        table_engine::Mode::Ordered,
        |r| {
            r.has_expected_id.is_none_or(|v| v == has_expected_id)
                && r.expected_found.is_none_or(|v| v == expected_found)
                && r.snapshot_found.is_none_or(|v| v == snapshot_found)
        },
        |r| Ok(r.outcome),
    )
    .map(|plan| plan[0])
    .unwrap_or(ChannelOpenOutcome::RejectSessionNotFound)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Debug, Clone)]
pub struct OutboundFrame {
    pub bulk: bool,
    pub text: Arc<str>,
}

impl OutboundFrame {
    pub fn new(bulk: bool, text: impl Into<Arc<str>>) -> Self {
        Self {
            bulk,
            text: text.into(),
        }
    }
}

pub struct ChannelAttachment {
    pub channel_id: String,
    pub session_name: String,
    pub body_subscribed: bool,
}

pub struct MuxConnectionState {
    pub daemon_host_id: String,
    pub transport_id: String,
    pub hello_seen: bool,
    pub channels: HashMap<String, ChannelAttachment>,
    pub pty: Arc<PtyManager>,
}

impl MuxConnectionState {
    pub fn new(daemon_host_id: String, pty: Arc<PtyManager>) -> Self {
        Self {
            daemon_host_id,
            transport_id: uuid::Uuid::new_v4().to_string(),
            hello_seen: false,
            channels: HashMap::new(),
            pty,
        }
    }

    pub fn handle_text(&mut self, raw: &str) -> Vec<OutboundFrame> {
        let parsed: Value = match serde_json::from_str(raw) {
            Ok(v) => v,
            Err(_) => return vec![],
        };
        self.handle_value(&parsed)
    }

    pub fn handle_value(&mut self, parsed: &Value) -> Vec<OutboundFrame> {
        let msg_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let payload = parsed.get("payload").unwrap_or(&Value::Null);
        let route = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: msg_type,
                    inner_type: "",
                },
            )
            .unwrap_or(MuxResolvedRoute::Ignore);

        match route {
            MuxResolvedRoute::Outer(MuxOuterFrameKind::Hello) => {
                self.hello_seen = true;
                vec![OutboundFrame::new(
                    false,
                    json!({
                        "type": "mux-ready",
                        "payload": {
                            "version": 1,
                            "daemonHostId": self.daemon_host_id,
                            "capabilities": {
                                "version": 1,
                                "channelEnvelope": true,
                                "targetMessages": true,
                                "boundedBodyScheduler": true,
                                "bulkChannel": { "version": 1, "label": "zterm-bulk" },
                                "reliableInput": { "version": 1 }
                            }
                        }
                    })
                    .to_string(),
                )]
            }
            MuxResolvedRoute::Outer(MuxOuterFrameKind::Ping) => {
                let sent_at = payload.get("sentAt").and_then(|v| v.as_u64()).unwrap_or(0);
                vec![OutboundFrame::new(
                    false,
                    json!({
                        "type": "mux-pong",
                        "payload": { "sentAt": sent_at, "receivedAt": now_ms() }
                    })
                    .to_string(),
                )]
            }
            MuxResolvedRoute::Outer(MuxOuterFrameKind::ChannelOpen) => {
                self.handle_channel_open(payload)
            }
            MuxResolvedRoute::Outer(MuxOuterFrameKind::ChannelClose) => {
                if let Some(cid) = payload.get("channelId").and_then(|v| v.as_str()) {
                    if let Some(att) = self.channels.remove(cid) {
                        let holder = format!("{}:{}", self.transport_id, cid);
                        self.pty.release_adaptive_width(&att.session_name, &holder);
                    }
                }
                vec![]
            }
            _ => match msg_type {
                "mux-target-message" => self.handle_target_message(payload),
                "mux-channel-message" => self.handle_channel_message(payload),
                _ => vec![],
            },
        }
    }

    fn handle_target_message(&self, payload: &Value) -> Vec<OutboundFrame> {
        let request_id = payload.get("requestId").cloned();
        let message = match payload.get("message") {
            Some(m) => m,
            None => return vec![],
        };
        let inner_type = message.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let inner_payload = message.get("payload").unwrap_or(&Value::Null);
        let session_name = |field| {
            inner_payload
                .get(field)
                .and_then(Value::as_str)
                .filter(|name| !name.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Missing {field}"))
        };

        let route = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: "mux-target-message",
                    inner_type,
                },
            )
            .unwrap_or(MuxResolvedRoute::Ignore);

        let MuxResolvedRoute::Target { kind, error_code, bulk } = route else {
            return vec![];
        };

        match kind {
            MuxTargetMessageKind::ListSessions => {
                let catalog = self.pty.list_sessions();
                let names: Vec<String> = catalog.iter().map(|c| c.name.clone()).collect();
                let ts = now_ms();
                let activities: Vec<Value> = names
                    .iter()
                    .map(|n| json!({ "name": n, "lastLiveActivityAt": ts, "stopped": false }))
                    .collect();

                let mut resp_payload = json!({
                    "message": {
                        "type": "sessions",
                        "payload": {
                            "sessions": names,
                            "sessionCatalog": catalog,
                        }
                    }
                });
                if let Some(req_id) = request_id {
                    resp_payload["requestId"] = req_id;
                }
                vec![
                    OutboundFrame::new(
                        bulk,
                        json!({ "type": "mux-target-message", "payload": resp_payload }).to_string(),
                    ),
                    wrap_mux_frame(
                        None,
                        bulk,
                        json!({
                            "type": "session-activity",
                            "payload": { "activities": activities }
                        }),
                    ),
                ]
            }
            MuxTargetMessageKind::TerminalSnapshotRequest => {
                let stable_id = inner_payload
                    .get("stableId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let max_lines = inner_payload
                    .get("maxLines")
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize);

                let session_name = self.pty.find_by_stable_id(stable_id);
                let result_msg = if let Some(name) = session_name {
                    if let Some((sid, snap)) = self.pty.snapshot(&name, max_lines) {
                        json!({
                            "type": "terminal-snapshot-result",
                            "payload": {
                                "status": "available",
                                "backend": "tmux",
                                "stableId": sid,
                                "head": {
                                    "sessionId": name,
                                    "revision": snap.revision,
                                    "latestEndIndex": snap.end_index,
                                    "availableStartIndex": snap.available_start_index,
                                    "availableEndIndex": snap.available_end_index,
                                    "cursorKeysApp": snap.cursor_keys_app,
                                    "cursor": snap.cursor,
                                },
                                "body": {
                                    "revision": snap.revision,
                                    "startIndex": snap.start_index,
                                    "endIndex": snap.end_index,
                                    "availableStartIndex": snap.available_start_index,
                                    "availableEndIndex": snap.available_end_index,
                                    "cols": snap.cols,
                                    "rows": snap.rows,
                                    "cursorKeysApp": snap.cursor_keys_app,
                                    "cursor": snap.cursor,
                                    "lines": snap.lines,
                                }
                            }
                        })
                    } else {
                        json!({
                            "type": "terminal-snapshot-result",
                            "payload": { "status": "unavailable", "reason": "mirror_not_present" }
                        })
                    }
                } else {
                    json!({
                        "type": "terminal-snapshot-result",
                        "payload": { "status": "failed", "code": error_code }
                    })
                };

                let mut resp_payload = json!({ "message": result_msg });
                if let Some(req_id) = request_id {
                    resp_payload["requestId"] = req_id;
                }
                vec![OutboundFrame::new(
                    bulk,
                    json!({ "type": "mux-target-message", "payload": resp_payload }).to_string(),
                )]
            }
            MuxTargetMessageKind::TmuxCreateSession => {
                let cwd = inner_payload.get("cwd").and_then(|v| v.as_str());
                let ttl_ms = inner_payload.get("ttlMs").and_then(|v| v.as_u64());
                let result = session_name("sessionName")
                    .and_then(|name| self.pty.create_session_with_options(name, 80, 24, cwd, ttl_ms));
                self.build_session_mutation_reply(request_id, error_code, result)
            }
            MuxTargetMessageKind::TmuxUpdateSessionTtl => {
                let ttl_ms = inner_payload.get("ttlMs").and_then(|v| v.as_u64());
                let result = session_name("sessionName")
                    .and_then(|name| self.pty.update_session_ttl(name, ttl_ms));
                self.build_session_mutation_reply(request_id, error_code, result)
            }
            MuxTargetMessageKind::TmuxRenameSession => {
                let result = session_name("sessionName").and_then(|name| {
                    self.pty.rename_session(name, session_name("nextSessionName")?)
                });
                self.build_session_mutation_reply(request_id, error_code, result)
            }
            MuxTargetMessageKind::TmuxKillSession => {
                let result = session_name("sessionName").and_then(|name| self.pty.kill_session(name));
                self.build_session_mutation_reply(request_id, error_code, result)
            }
        }
    }

    fn build_session_mutation_reply(
        &self,
        request_id: Option<Value>,
        error_code: &str,
        result: anyhow::Result<()>,
    ) -> Vec<OutboundFrame> {
        let message = match result {
            Ok(()) => {
                let catalog = self.pty.list_sessions();
                let names: Vec<String> = catalog.iter().map(|c| c.name.clone()).collect();
                json!({
                    "type": "sessions",
                    "payload": {
                        "sessions": names,
                        "sessionCatalog": catalog,
                    }
                })
            }
            Err(error) => json!({
                "type": "error",
                "payload": { "message": format!("{error:#}"), "code": error_code }
            }),
        };
        let mut resp_payload = json!({ "message": message });
        if let Some(req_id) = request_id {
            resp_payload["requestId"] = req_id;
        }
        vec![OutboundFrame::new(
            false,
            json!({ "type": "mux-target-message", "payload": resp_payload }).to_string(),
        )]
    }

    fn handle_channel_open(&mut self, payload: &Value) -> Vec<OutboundFrame> {
        let channel_id = match payload.get("channelId").and_then(|v| v.as_str()) {
            Some(c) if !c.is_empty() => c.to_string(),
            _ => return vec![],
        };
        let requested_name = payload
            .get("sessionName")
            .and_then(|v| v.as_str())
            .unwrap_or("main")
            .to_string();
        let expected_id = payload
            .get("expectedSessionIdentity")
            .and_then(|v| v.as_str());
        let existing_only = payload
            .get("existingOnly")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let raw_cols = payload.get("cols").and_then(|v| v.as_u64());
        let rows = payload.get("rows").and_then(|v| v.as_u64()).unwrap_or(24) as u16;
        let width_mode = payload
            .get("widthMode")
            .and_then(|v| v.as_str())
            .unwrap_or("adaptive-phone");
        let body_subscribed = payload
            .get("bodySubscribed")
            .and_then(|v| v.as_bool())
            .unwrap_or(true);
        let width_plan = adaptive_width_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                AdaptiveWidthInput {
                    width_mode,
                    body_subscribed,
                    cols: raw_cols,
                },
            )
            .unwrap_or(AdaptiveWidthPlan {
                action: AdaptiveWidthAction::Noop,
                cols: None,
            });
        let cols = width_plan.cols.unwrap_or(80);

        let expected_found = expected_id.and_then(|exp| self.pty.find_by_stable_id(exp));
        if expected_id.is_some() && expected_found.is_none() {
            debug_assert_eq!(
                decide_channel_open_outcome(true, false, false),
                ChannelOpenOutcome::RejectIdentityMismatch
            );
            return vec![OutboundFrame::new(
                false,
                json!({
                    "type": "mux-channel-closed",
                    "payload": {
                        "channelId": channel_id,
                        "reason": "expectedSessionIdentity not found",
                        "code": "session_identity_mismatch"
                    }
                })
                .to_string(),
            )];
        }
        let target_session = match expected_found {
            Some(found) => found,
            None => {
                if !existing_only {
                    let _ = self.pty.create_session(&requested_name, cols, rows);
                }
                requested_name
            }
        };

        if let AdaptiveWidthAction::Acquire = width_plan.action {
            if let Some(adaptive_cols) = width_plan.cols {
                let holder = format!("{}:{}", self.transport_id, channel_id);
                self.pty.acquire_adaptive_width(&target_session, &holder, adaptive_cols, rows);
            }
        }
        self.pty.watch_session(&target_session);

        let snapshot_pair = self.pty.snapshot(&target_session, None);
        if decide_channel_open_outcome(
            expected_id.is_some(),
            expected_id.is_some(),
            snapshot_pair.is_some(),
        ) != ChannelOpenOutcome::OpenSession
        {
            return vec![OutboundFrame::new(
                false,
                json!({
                    "type": "mux-channel-closed",
                    "payload": {
                        "channelId": channel_id,
                        "reason": "session not found",
                        "code": "mux_channel_open_failed"
                    }
                })
                .to_string(),
            )];
        }
        let (stable_id, snap) = snapshot_pair.unwrap();

        self.channels.insert(
            channel_id.clone(),
            ChannelAttachment {
                channel_id: channel_id.clone(),
                session_name: target_session.clone(),
                body_subscribed,
            },
        );

        let mut out = vec![
            OutboundFrame::new(
                false,
                json!({
                    "type": "mux-channel-opened",
                    "payload": {
                        "channelId": channel_id,
                        "sessionName": target_session,
                        "stableId": stable_id,
                        "capabilities": { "reliableInput": { "version": 1 } }
                    }
                })
                .to_string(),
            ),
            OutboundFrame::new(
                false,
                json!({
                    "type": "mux-channel-message",
                    "payload": {
                        "channelId": channel_id,
                        "message": { "type": "title", "payload": target_session }
                    }
                })
                .to_string(),
            ),
            OutboundFrame::new(
                false,
                json!({
                    "type": "mux-channel-message",
                    "payload": {
                        "channelId": channel_id,
                        "message": {
                            "type": "connected",
                            "payload": {
                                "sessionId": format!("{}:{}", self.transport_id, channel_id),
                                "daemonHostId": self.daemon_host_id,
                                "capabilities": { "reliableInput": { "version": 1 } }
                            }
                        }
                    }
                })
                .to_string(),
            ),
        ];

        if body_subscribed {
            out.extend(self.build_buffer_sync_frames(&channel_id, &snap));
        }
        out
    }

    fn handle_channel_message(&mut self, payload: &Value) -> Vec<OutboundFrame> {
        let channel_id = match payload.get("channelId").and_then(|v| v.as_str()) {
            Some(c) => c.to_string(),
            None => return vec![],
        };
        let session_name = match self.channels.get(&channel_id) {
            Some(att) => att.session_name.clone(),
            None => return vec![],
        };
        let message = match payload.get("message") {
            Some(m) => m,
            None => return vec![],
        };
        let inner_type = message.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let inner_payload = message.get("payload").unwrap_or(&Value::Null);

        let route = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: "mux-channel-message",
                    inner_type,
                },
            )
            .unwrap_or(MuxResolvedRoute::Ignore);
        let MuxResolvedRoute::Channel(kind) = route else {
            return vec![];
        };

        match kind {
            MuxChannelMessageKind::Input => {
                if let Some(raw) = inner_payload.as_str() {
                    let _ = self.pty.write_input(&session_name, raw.as_bytes());
                    return vec![];
                }
                let seq = inner_payload
                    .get("seq")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let data = inner_payload
                    .get("data")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let bytes = data.as_bytes();
                let res = self.pty.write_input(&session_name, bytes);
                if seq.is_empty() {
                    return vec![];
                }
                let ack = match res {
                    Ok(()) => json!({
                        "type": "input-ack",
                        "payload": { "version": 1, "seq": seq, "accepted": true, "bytes": bytes.len() }
                    }),
                    Err(err) => json!({
                        "type": "input-ack",
                        "payload": { "version": 1, "seq": seq, "accepted": false, "bytes": 0, "error": err.to_string() }
                    }),
                };
                vec![wrap_mux_frame(Some(&channel_id), false, ack)]
            }
            MuxChannelMessageKind::Resize => {
                let raw_cols = inner_payload.get("cols").and_then(|v| v.as_u64());
                let rows = inner_payload.get("rows").and_then(|v| v.as_u64()).unwrap_or(24) as u16;
                let width_mode = inner_payload
                    .get("widthMode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("adaptive-phone");
                let holder = format!("{}:{}", self.transport_id, channel_id);
                let plan = adaptive_width_pipeline()
                    .run(
                        &DEFAULT_MUX_PROTOCOL_POLICY,
                        AdaptiveWidthInput {
                            width_mode,
                            body_subscribed: true,
                            cols: raw_cols,
                        },
                    )
                    .unwrap_or(AdaptiveWidthPlan {
                        action: AdaptiveWidthAction::Noop,
                        cols: None,
                    });
                match plan.action {
                    AdaptiveWidthAction::Acquire => {
                        if let Some(cols) = plan.cols {
                            self.pty.acquire_adaptive_width(&session_name, &holder, cols, rows);
                        }
                    }
                    AdaptiveWidthAction::Release => {
                        self.pty.release_adaptive_width(&session_name, &holder);
                    }
                    AdaptiveWidthAction::Noop => {}
                }
                vec![]
            }
            MuxChannelMessageKind::BodySubscription => {
                let subscribed = inner_payload
                    .get("subscribed")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                if let Some(att) = self.channels.get_mut(&channel_id) {
                    att.body_subscribed = subscribed;
                }
                if !subscribed {
                    let holder = format!("{}:{}", self.transport_id, channel_id);
                    self.pty.release_adaptive_width(&session_name, &holder);
                }
                if subscribed {
                    if let Some((_, snap)) = self.pty.snapshot(&session_name, None) {
                        let mut frames = vec![self.build_buffer_head_frame(&channel_id, &session_name, &snap)];
                        frames.extend(self.build_buffer_sync_frames(&channel_id, &snap));
                        return frames;
                    }
                }
                vec![]
            }
            MuxChannelMessageKind::BufferHeadRequest => {
                if let Some((_, snap)) = self.pty.snapshot(&session_name, None) {
                    return vec![self.build_buffer_head_frame(&channel_id, &session_name, &snap)];
                }
                vec![]
            }
            MuxChannelMessageKind::BufferSyncRequest => {
                if let Some((_, snap)) = self.pty.snapshot(&session_name, None) {
                    return self.build_buffer_sync_frames(&channel_id, &snap);
                }
                vec![]
            }
        }
    }

    pub fn build_updates_for_session(&self, session_name: &str) -> Vec<OutboundFrame> {
        let mut out = Vec::new();
        let attached: Vec<_> = self
            .channels
            .values()
            .filter(|c| c.session_name == session_name && c.body_subscribed)
            .collect();
        if attached.is_empty() {
            return out;
        }
        if let Some((_, snap)) = self.pty.snapshot(session_name, None) {
            for att in attached {
                out.extend(self.build_buffer_sync_frames(&att.channel_id, &snap));
            }
        }
        out
    }

    fn build_buffer_head_frame(
        &self,
        channel_id: &str,
        session_name: &str,
        snap: &crate::operators::pty::BufferSnapshot,
    ) -> OutboundFrame {
        OutboundFrame::new(
            false,
            json!({
                "type": "mux-channel-message",
                "payload": {
                    "channelId": channel_id,
                    "message": {
                        "type": "buffer-head",
                        "payload": {
                            "sessionId": session_name,
                            "revision": snap.revision,
                            "latestEndIndex": snap.end_index,
                            "availableStartIndex": snap.available_start_index,
                            "availableEndIndex": snap.available_end_index,
                            "cursorKeysApp": snap.cursor_keys_app,
                            "cursor": snap.cursor,
                        }
                    }
                }
            })
            .to_string(),
        )
    }

    fn build_buffer_sync_frames(
        &self,
        channel_id: &str,
        snap: &crate::operators::pty::BufferSnapshot,
    ) -> Vec<OutboundFrame> {
        let now = now_ms();
        let frame_start = snap.start_index;
        let frame_end = snap.end_index;
        let cid_json = serde_json::to_string(channel_id).unwrap_or_else(|_| "\"\"".to_string());
        let cursor_json = serde_json::to_string(&snap.cursor).unwrap_or_else(|_| "{}".to_string());

        // Pre-serialize each line ONCE so single-frame and multi-chunk paths never re-serialize lines.
        let line_strs: Vec<String> = snap
            .lines
            .iter()
            .map(|line| serde_json::to_string(line).unwrap_or_else(|_| "{}".to_string()))
            .collect();
        let total_lines_bytes: usize = line_strs.iter().map(|s| s.len() + 1).sum();
        let format_chunk = |s: usize, e: usize, chunk_idx: usize, chunk_count: usize, slice: &[String]| -> OutboundFrame {
            let mut buf = String::with_capacity(
                320 + slice.iter().map(|l| l.len() + 1).sum::<usize>(),
            );
            use std::fmt::Write as _;
            let _ = write!(
                buf,
                r#"{{"type":"mux-channel-message","payload":{{"channelId":{cid_json},"message":{{"type":"buffer-sync","payload":{{"revision":{},"startIndex":{s},"endIndex":{e},"frameStartIndex":{frame_start},"frameEndIndex":{frame_end},"frameChunkIndex":{chunk_idx},"frameChunkCount":{chunk_count},"generatedAt":{now},"requestSentAt":{now},"availableStartIndex":{},"availableEndIndex":{},"cols":{},"rows":{},"cursorKeysApp":{},"cursor":{cursor_json},"lines":["#,
                snap.revision,
                snap.available_start_index,
                snap.available_end_index,
                snap.cols,
                snap.rows,
                snap.cursor_keys_app,
            );
            for (idx, line_json) in slice.iter().enumerate() {
                if idx > 0 {
                    buf.push(',');
                }
                buf.push_str(line_json);
            }
            buf.push_str("]}}}}");
            OutboundFrame::new(true, buf)
        };

        let envelope_budget = 512usize;
        if total_lines_bytes + envelope_budget <= MAX_BUFFER_SYNC_BYTES || snap.lines.len() <= 1 {
            return vec![format_chunk(frame_start, frame_end, 0, 1, &line_strs)];
        }

        // Partition contiguous lines into N chunks each staying <= MAX_BUFFER_SYNC_BYTES.
        let max_lines_bytes = MAX_BUFFER_SYNC_BYTES.saturating_sub(envelope_budget).max(1024);
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        let mut start = 0usize;
        let mut acc_bytes = 0usize;
        for (idx, line_json) in line_strs.iter().enumerate() {
            let line_bytes = line_json.len() + 1;
            if idx > start && acc_bytes + line_bytes > max_lines_bytes {
                ranges.push((start, idx));
                start = idx;
                acc_bytes = line_bytes;
            } else {
                acc_bytes += line_bytes;
            }
        }
        if start < line_strs.len() {
            ranges.push((start, line_strs.len()));
        }

        let count = ranges.len();
        ranges
            .into_iter()
            .enumerate()
            .map(|(chunk_idx, (lo, hi))| {
                let s = snap.lines[lo].i;
                let e = snap.lines[hi - 1].i + 1;
                format_chunk(s, e, chunk_idx, count, &line_strs[lo..hi])
            })
            .collect()
    }
}

impl Drop for MuxConnectionState {
    fn drop(&mut self) {
        for (cid, att) in self.channels.drain() {
            let holder = format!("{}:{}", self.transport_id, cid);
            self.pty.release_adaptive_width(&att.session_name, &holder);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handles_mux_hello_and_ping_and_list_sessions() {
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let mut mux = MuxConnectionState::new("test-host".to_string(), pty);

        let ready = mux.handle_text(r#"{"type":"mux-hello","payload":{"version":1,"clientInstanceId":"c1"}}"#);
        assert_eq!(ready.len(), 1);
        assert!(ready[0].text.contains("mux-ready"));
        assert!(ready[0].text.contains("test-host"));

        let pong = mux.handle_text(r#"{"type":"mux-ping","payload":{"sentAt":123}}"#);
        assert_eq!(pong.len(), 1);
        assert!(pong[0].text.contains("mux-pong"));

        let sessions = mux.handle_text(r#"{"type":"mux-target-message","payload":{"requestId":"r1","message":{"type":"list-sessions"}}}"#);
        assert_eq!(sessions.len(), 2);
        assert!(sessions[0].text.contains("main"));

        let opened = mux.handle_text(r#"{"type":"mux-channel-open","payload":{"channelId":"c1","sessionName":"main","cols":52,"rows":24,"widthMode":"adaptive-phone","bodySubscribed":true}}"#);
        assert!(opened.iter().any(|f| f.text.contains("mux-channel-opened")));
        let resized = mux.handle_text(r#"{"type":"mux-channel-message","payload":{"channelId":"c1","message":{"type":"resize","payload":{"cols":60,"rows":30,"widthMode":"adaptive-phone"}}}}"#);
        assert!(resized.is_empty());
        let released = mux.handle_text(r#"{"type":"mux-channel-message","payload":{"channelId":"c1","message":{"type":"resize","payload":{"widthMode":"mirror-fixed"}}}}"#);
        assert!(released.is_empty());
        let paused = mux.handle_text(r#"{"type":"mux-channel-message","payload":{"channelId":"c1","message":{"type":"body-subscription","payload":{"subscribed":false}}}}"#);
        assert!(paused.is_empty());
    }

    #[test]
    fn splits_oversized_buffer_sync_into_contiguous_48k_chunks() {
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let mux = MuxConnectionState::new("test-host".to_string(), pty);
        let lines = (0..180usize)
            .map(|idx| crate::operators::pty::CompactIndexedLine {
                i: idx,
                t: "中".repeat(250),
                w: vec![2; 250],
                s: vec![(0, 500, crate::operators::ansi::encode_truecolor(120, 180, 240), 256, 1)],
            })
            .collect();
        let snap = crate::operators::pty::BufferSnapshot {
            revision: 7,
            start_index: 0,
            end_index: 180,
            available_start_index: 0,
            available_end_index: 180,
            cols: 500,
            rows: 40,
            cursor_keys_app: false,
            cursor: crate::operators::pty::CursorState {
                row_index: 39,
                col: 0,
                visible: true,
            },
            lines,
        };
        let frames = mux.build_buffer_sync_frames("c1", &snap);
        assert!(frames.len() > 2, "expected > 2 chunks, got {}", frames.len());
        let mut covered_start = 0usize;
        for (idx, frame) in frames.iter().enumerate() {
            assert!(frame.text.len() <= MAX_BUFFER_SYNC_BYTES + 1024);
            let parsed: Value = serde_json::from_str(&frame.text).unwrap();
            let payload = &parsed["payload"]["message"]["payload"];
            assert_eq!(payload["frameChunkIndex"].as_u64(), Some(idx as u64));
            assert_eq!(payload["frameChunkCount"].as_u64(), Some(frames.len() as u64));
            assert_eq!(payload["startIndex"].as_u64(), Some(covered_start as u64));
            covered_start = payload["endIndex"].as_u64().unwrap() as usize;
        }
        assert_eq!(covered_start, 180);
    }

    #[test]
    fn outbound_frame_clone_shares_arc_and_handle_value_matches_handle_text() {
        let f1 = OutboundFrame::new(false, r#"{"type":"mux-pong"}"#);
        let f2 = f1.clone();
        assert!(Arc::ptr_eq(&f1.text, &f2.text));

        let pty = Arc::new(PtyManager::new().expect("pty"));
        let mut mux_text = MuxConnectionState::new("host-a".to_string(), Arc::clone(&pty));
        let mut mux_val = MuxConnectionState::new("host-a".to_string(), pty);
        let raw = r#"{"type":"mux-hello","payload":{"version":1,"clientInstanceId":"c1"}}"#;
        let parsed: Value = serde_json::from_str(raw).unwrap();
        let r1 = mux_text.handle_text(raw);
        let r2 = mux_val.handle_value(&parsed);
        assert_eq!(r1.len(), r2.len());
        assert_eq!(r1[0].text.as_ref(), r2[0].text.as_ref());
    }

    #[test]
    fn protocol_decision_tables_and_circuits_cover_every_row() {
        let route_insp = route_frame_inspection();
        assert_eq!(route_insp.graph.id, "daemon.protocol.route_frame");
        let width_insp = adaptive_width_inspection();
        assert_eq!(width_insp.graph.id, "daemon.protocol.adaptive_width_plan");

        for row in MUX_OUTER_FRAME_RULES {
            let resolved = route_mux_frame_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    MuxRouteInput {
                        outer_type: row.wire_type,
                        inner_type: "",
                    },
                )
                .unwrap();
            match row.kind {
                MuxOuterFrameKind::TargetMessage | MuxOuterFrameKind::ChannelMessage => {
                    assert_eq!(resolved, MuxResolvedRoute::Ignore);
                }
                other => assert_eq!(resolved, MuxResolvedRoute::Outer(other)),
            }
        }
        for row in MUX_TARGET_MESSAGE_RULES {
            let resolved = route_mux_frame_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    MuxRouteInput {
                        outer_type: "mux-target-message",
                        inner_type: row.inner_type,
                    },
                )
                .unwrap();
            assert_eq!(
                resolved,
                MuxResolvedRoute::Target {
                    kind: row.kind,
                    error_code: row.error_code,
                    bulk: row.bulk,
                }
            );
        }
        for row in MUX_CHANNEL_MESSAGE_RULES {
            let resolved = route_mux_frame_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    MuxRouteInput {
                        outer_type: "mux-channel-message",
                        inner_type: row.inner_type,
                    },
                )
                .unwrap();
            assert_eq!(resolved, MuxResolvedRoute::Channel(row.kind));
        }
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "adaptive-phone",
                        body_subscribed: true,
                        cols: Some(80),
                    }
                )
                .unwrap(),
            AdaptiveWidthPlan { action: AdaptiveWidthAction::Acquire, cols: Some(80) }
        );
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "adaptive-phone",
                        body_subscribed: true,
                        cols: Some(12),
                    }
                )
                .unwrap(),
            AdaptiveWidthPlan { action: AdaptiveWidthAction::Noop, cols: None }
        );
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "mirror-fixed",
                        body_subscribed: true,
                        cols: Some(80),
                    }
                )
                .unwrap()
                .action,
            AdaptiveWidthAction::Release
        );
        assert_eq!(
            adaptive_width_pipeline()
                .run(
                    &DEFAULT_MUX_PROTOCOL_POLICY,
                    AdaptiveWidthInput {
                        width_mode: "adaptive-phone",
                        body_subscribed: false,
                        cols: Some(80),
                    }
                )
                .unwrap()
                .action,
            AdaptiveWidthAction::Release
        );

        assert_eq!(decide_channel_open_outcome(true, false, true), ChannelOpenOutcome::RejectIdentityMismatch);
        assert_eq!(decide_channel_open_outcome(false, false, false), ChannelOpenOutcome::RejectSessionNotFound);
        assert_eq!(decide_channel_open_outcome(false, false, true), ChannelOpenOutcome::OpenSession);

        let wrapped_ch = wrap_mux_envelope(Some("ch-1"), json!({ "type": "ping" }));
        let (lane, inner) = unwrap_mux_envelope(&wrapped_ch);
        assert_eq!(lane, MuxReplyLane::Channel("ch-1".into()));
        assert_eq!(inner.unwrap()["type"], "ping");
        let wrapped_tg = wrap_mux_envelope(None, json!({ "type": "pong" }));
        let (lane, inner) = unwrap_mux_envelope(&wrapped_tg);
        assert_eq!(lane, MuxReplyLane::Target);
        assert_eq!(inner.unwrap()["type"], "pong");
    }
}
