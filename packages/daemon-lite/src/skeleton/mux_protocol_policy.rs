// @chip:circuit-pure
//! Pure mux protocol route and adaptive-width policy chips for daemon-lite.
//!
//! Zero handwritten `if` / `match`: outer-frame/route classification and
//! adaptive-width/channel-open table decisions evaluate through the shared
//! `pipeline_runtime::operators` base operator library (`logic`, `lut`).

use pipeline_runtime::ontology::CompositeChip;
use pipeline_runtime::operators::{logic, lut, mux};

const MIN_ADAPTIVE_COLS: u64 = 20;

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

fn unique_rule_or_none<'a, R, P>(
    rules: &'a [R],
    predicate: P,
) -> Result<Option<&'a R>, String>
where
    P: Fn(&R) -> bool,
{
    mux::mux_result_lazy(
        lut::lookup_unique(rules, predicate),
        |rule| Ok(Some(rule)),
        |err| {
            mux::mux2_lazy(
                err == "TABLE_NO_MATCH",
                err,
                |_| Ok(None),
                Err,
            )
        },
    )
    .map_err(str::to_string)
}

fn chip_classify_outer_frame<'a>(
    cold: &MuxProtocolPolicyTable,
    raw: MuxRouteInput<'a>,
) -> Result<MuxOuterClassified<'a>, String> {
    let rule = unique_rule_or_none(cold.outer_rules, |r| r.wire_type == raw.outer_type)?;
    Ok(MuxOuterClassified {
        outer_kind: rule.map_or(MuxOuterFrameKind::Unknown, |r| r.kind),
        inner_type: raw.inner_type,
    })
}

fn chip_resolve_inner_route(
    cold: &MuxProtocolPolicyTable,
    classified: MuxOuterClassified<'_>,
) -> Result<MuxResolvedRoute, String> {
    let target_route: Option<MuxResolvedRoute> = mux::mux2_lazy(
        matches!(classified.outer_kind, MuxOuterFrameKind::TargetMessage),
        (),
        |_| -> Result<Option<MuxResolvedRoute>, String> {
            let rule = unique_rule_or_none(cold.target_rules, |r| {
                r.inner_type == classified.inner_type
            })?;
            Ok(Some(rule.map_or(MuxResolvedRoute::Ignore, |r| MuxResolvedRoute::Target {
                kind: r.kind,
                error_code: r.error_code,
                bulk: r.bulk,
            })))
        },
        |_| Ok(None),
    )?;
    let channel_route: Option<MuxResolvedRoute> = mux::mux2_lazy(
        matches!(classified.outer_kind, MuxOuterFrameKind::ChannelMessage),
        (),
        |_| -> Result<Option<MuxResolvedRoute>, String> {
            let rule = unique_rule_or_none(cold.channel_rules, |r| {
                r.inner_type == classified.inner_type
            })?;
            Ok(Some(rule.map_or(MuxResolvedRoute::Ignore, |r| MuxResolvedRoute::Channel(r.kind))))
        },
        |_| Ok(None),
    )?;
    let outer_route = matches!(
        classified.outer_kind,
        MuxOuterFrameKind::Hello
            | MuxOuterFrameKind::Ping
            | MuxOuterFrameKind::ChannelOpen
            | MuxOuterFrameKind::ChannelClose
    )
    .then_some(MuxResolvedRoute::Outer(classified.outer_kind));
    let unknown_route = matches!(classified.outer_kind, MuxOuterFrameKind::Unknown)
        .then_some(MuxResolvedRoute::Ignore);
    target_route
        .or(channel_route)
        .or(outer_route)
        .or(unknown_route)
        .ok_or_else(|| "unknown mux outer frame kind".to_string())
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
    let action = lut::pla_ordered(
        cold.adaptive_width_rules,
        |r| {
            logic::and3(
                lut::cell_eq(r.is_adaptive_mode, facts.is_adaptive_mode),
                lut::cell_eq(r.body_subscribed, facts.body_subscribed),
                lut::cell_eq(r.has_explicit_cols, has_cols),
            )
        },
        |r| Ok(r.action),
    )
    .map_err(str::to_string)?;
    Ok(AdaptiveWidthPlan {
        action,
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
    lut::ordered_rule_decide(
        MUX_CHANNEL_OPEN_PLAN_RULES,
        |r| {
            logic::and3(
                lut::cell_eq(r.has_expected_id, has_expected_id),
                lut::cell_eq(r.expected_found, expected_found),
                lut::cell_eq(r.snapshot_found, snapshot_found),
            )
        },
        |r| Ok(r.outcome),
        ChannelOpenOutcome::RejectSessionNotFound,
    )
    .unwrap_or(ChannelOpenOutcome::RejectSessionNotFound)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_outer_frame_and_missing_route_are_ignored() {
        let resolved = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: "unknown-wire-type",
                    inner_type: "",
                },
            )
            .unwrap();
        assert_eq!(resolved, MuxResolvedRoute::Ignore);
        let missing = route_mux_frame_pipeline()
            .run(
                &DEFAULT_MUX_PROTOCOL_POLICY,
                MuxRouteInput {
                    outer_type: "mux-target-message",
                    inner_type: "missing-message",
                },
            )
            .unwrap();
        assert_eq!(missing, MuxResolvedRoute::Ignore);
    }
}
