//! Pure stream-start admission/budget/stage/source policy tables.

include!("generated/stream_start_policy_tables.rs");
use crate::encoder_pool::{MIN_ENCODER_BITRATE_BPS, RELAY_MAX_BITRATE_BPS};
use crate::stream_start::STREAM_MAX_MISSED_HEARTBEATS;

// Atlas budgets already account for every member and the link cap.

#[derive(Clone, Copy)]
pub(crate) struct StreamBitrateCapRule {
    pub(crate) relay_only: Option<bool>,
    pub(crate) is_smooth: Option<bool>,
    pub(crate) high_fps_or_game: Option<bool>,
    pub(crate) max_bps: u32,
}


pub(crate) fn resolve_stream_max_bitrate_cap(relay_only: bool, is_smooth: bool, high_fps_or_game: bool) -> u32 {
    appsdk_table_engine::find_rule(STREAM_MAX_BITRATE_CAP_RULES, |r| {
        r.relay_only.is_none_or(|v| v == relay_only)
            && r.is_smooth.is_none_or(|v| v == is_smooth)
            && r.high_fps_or_game.is_none_or(|v| v == high_fps_or_game)
    })
    .ok()
    .flatten()
    .map(|r| r.max_bps)
    .unwrap_or(30_000_000)
}

#[derive(Clone, Copy)]
pub(crate) struct StreamCaptureBoxCapRule {
    pub(crate) is_linux: bool,
    pub(crate) wan_or_smooth: Option<bool>,
    pub(crate) explicit_high_res: Option<bool>,
    pub(crate) is_portrait: Option<bool>,
    pub(crate) cap_box: Option<(u32, u32)>,
}

// Explicit >1080p client requests on macOS/Windows are never silently capped; Linux Xvfb/x264 uses bounded caps.
// macOS/Windows never auto-downscale resolution at startup; only final-stage Smooth QoS may step down gradually.

#[derive(Debug, Clone, Copy)]
pub(crate) struct NonLanInitialEncoderStartRule {
    pub(crate) relay_only: bool,
    pub(crate) hint_is_wan: Option<bool>,
    pub(crate) bitrate_cap_bps: Option<u32>,
    pub(crate) fps_cap: Option<u32>,
    pub(crate) is_lan_direct: bool,
}

// (relay_only, hint_is_wan) -> conservative initial encoder params so Relay/WAN never starts at 33 Mbps / 60 fps

pub(crate) fn resolve_non_lan_initial_encoder_start(relay_only: bool, hint_is_wan: bool) -> (Option<u32>, Option<u32>, bool) {
    appsdk_table_engine::decide(
        NON_LAN_INITIAL_ENCODER_START_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.relay_only == relay_only && row.hint_is_wan.is_none_or(|v| v == hint_is_wan),
        |row| Ok((row.bitrate_cap_bps, row.fps_cap, row.is_lan_direct)),
    )
    .expect("complete NON_LAN_INITIAL_ENCODER_START_RULES")[0]
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum AtlasStagePlacementPolicy {
    PreserveNativeLiveBounds,
    StageOnDesktop,
}

// (workspace, adapt_geometry) -> placement policy
pub(crate) const ATLAS_STAGE_PLACEMENT_POLICY: pipeline_runtime::operators::flag_lut::FlagRowPolicy<'static, AtlasStagePlacementPolicy, 2> =
    pipeline_runtime::operators::flag_lut::FlagRowPolicy { rules: ATLAS_STAGE_PLACEMENT_POLICY_TABLE };

pub(crate) fn resolve_atlas_stage_placement_policy(
    workspace: bool,
    adapt_geometry: bool,
) -> AtlasStagePlacementPolicy {
    ATLAS_STAGE_PLACEMENT_POLICY
        .decide([workspace, adapt_geometry])
        .unwrap_or(AtlasStagePlacementPolicy::StageOnDesktop)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum StageTransitionPendingDecision {
    Allow,
    Reject,
}

// (has_pending, same_conn_owner, candidate) -> decision
pub(crate) const STAGE_TRANSITION_PENDING_POLICY: pipeline_runtime::operators::flag_lut::FlagRowPolicy<'static, StageTransitionPendingDecision, 3> =
    pipeline_runtime::operators::flag_lut::FlagRowPolicy { rules: STAGE_TRANSITION_PENDING_TABLE };

pub(crate) fn decide_stage_transition_pending(
    has_pending: bool,
    same_conn_owner: bool,
    candidate: bool,
) -> StageTransitionPendingDecision {
    STAGE_TRANSITION_PENDING_POLICY
        .decide([has_pending, same_conn_owner, candidate])
        .unwrap_or(StageTransitionPendingDecision::Reject)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StreamHeartbeatAction {
    KeepAlive,
    CloseExpired,
}


pub(crate) fn resolve_stream_heartbeat_action(missed_heartbeats: u32) -> StreamHeartbeatAction {
    let expired = missed_heartbeats >= STREAM_MAX_MISSED_HEARTBEATS;
    appsdk_table_engine::decide(
        STREAM_HEARTBEAT_LIVENESS_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.0 == expired,
        |row| Ok(row.1),
    )
    .expect("complete disjoint STREAM_HEARTBEAT_LIVENESS_RULES")[0]
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum GroupConflictCandidateAction {
    IncludeActiveAndSuggested,
    IncludeActiveOnly,
}

// (has_suggestion, matches_existing_active_group) -> action
pub(crate) const GROUP_CONFLICT_CANDIDATE_POLICY: pipeline_runtime::operators::flag_lut::FlagRowPolicy<'static, GroupConflictCandidateAction, 2> =
    pipeline_runtime::operators::flag_lut::FlagRowPolicy { rules: GROUP_CONFLICT_CANDIDATE_RULES };

pub(crate) fn decide_group_conflict_candidates(
    has_suggestion: bool,
    matches_existing_active_group: bool,
) -> GroupConflictCandidateAction {
    GROUP_CONFLICT_CANDIDATE_POLICY
        .decide([has_suggestion, matches_existing_active_group])
        .expect("complete group conflict candidate table")
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum SharedGroupMutationAction {
    MigrateSiblingsInPlace,
    KeepSeparate,
}

// (is_workspace_atlas, not_candidate, not_overview, has_shared_source_with_siblings, new_key_differs) -> action
pub(crate) const SHARED_GROUP_MUTATION_POLICY: pipeline_runtime::operators::flag_lut::FlagRowPolicy<'static, SharedGroupMutationAction, 5> =
    pipeline_runtime::operators::flag_lut::FlagRowPolicy { rules: SHARED_GROUP_MUTATION_TABLE };

pub(crate) fn decide_shared_group_mutation(
    is_workspace_atlas: bool,
    not_candidate: bool,
    not_overview: bool,
    has_shared_source_with_siblings: bool,
    new_key_differs: bool,
) -> SharedGroupMutationAction {
    SHARED_GROUP_MUTATION_POLICY
        .decide([
            is_workspace_atlas,
            not_candidate,
            not_overview,
            has_shared_source_with_siblings,
            new_key_differs,
        ])
        .expect("complete shared group mutation table")
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum WindowTargetRebindAction {
    KeepExact,
    RebindToLiveOnScreenSibling,
    KeepUnresolved,
}

// (exact_found_on_screen, has_live_on_screen_app_match) -> action
pub(crate) const WINDOW_TARGET_REBIND_POLICY: pipeline_runtime::operators::flag_lut::FlagRowPolicy<'static, WindowTargetRebindAction, 2> =
    pipeline_runtime::operators::flag_lut::FlagRowPolicy { rules: WINDOW_TARGET_REBIND_TABLE };

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AtlasSupersetReuseRule {
    pub(crate) exact_codec: bool,
    pub(crate) target_is_h264: bool,
    pub(crate) allowed: bool,
    pub(crate) priority: u8,
}


pub(crate) fn eval_atlas_superset_reuse(candidate_codec_id: u8, requested_codec_id: u8) -> Option<u8> {
    let exact_codec = candidate_codec_id == requested_codec_id;
    let target_is_h264 = candidate_codec_id == 0;
    ATLAS_SUPERSET_REUSE_RULES
        .iter()
        .find(|r| r.exact_codec == exact_codec && r.target_is_h264 == target_is_h264 && r.allowed)
        .map(|r| r.priority)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StreamStartFailureKind {
    ScreenRecordingPermissionDenied,
    EncoderBudgetExceeded,
    GroupConflict,
    ForeignPendingLayout,
    SourceUnavailable,
    StartFailed,
    TurnUnavailable,
    SubscriptionBudgetExceeded,
    EncoderPolicyError,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct StreamStartFailureRule {
    pub(crate) kind: StreamStartFailureKind,
    pub(crate) is_group_request: Option<bool>,
    pub(crate) has_live_groups: Option<bool>,
    pub(crate) code: &'static str,
    pub(crate) attach_live_groups: bool,
    pub(crate) allow_suggested_group: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct StreamStartFailurePlan {
    pub(crate) code: &'static str,
    pub(crate) attach_live_groups: bool,
    pub(crate) allow_suggested_group: bool,
}

pub(crate) fn resolve_stream_start_failure_plan(
    kind: StreamStartFailureKind,
    is_group_request: bool,
    has_live_groups: bool,
) -> StreamStartFailurePlan {
    appsdk_table_engine::decide(
        STREAM_START_FAILURE_POLICY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.kind == kind
                && row.is_group_request.is_none_or(|v| v == is_group_request)
                && row.has_live_groups.is_none_or(|v| v == has_live_groups)
        },
        |row| {
            Ok(StreamStartFailurePlan {
                code: row.code,
                attach_live_groups: row.attach_live_groups,
                allow_suggested_group: row.allow_suggested_group,
            })
        },
    )
    .expect("complete disjoint STREAM_START_FAILURE_POLICY_RULES")[0]
}

pub(crate) fn is_screen_recording_tcc_error(err_msg: &str) -> bool {
    let lower = err_msg.to_ascii_lowercase();
    lower.contains("declined tcc")
        || lower.contains("screen recording")
        || (lower.contains("not permitted") && lower.contains("capture"))
        || (lower.contains("tcc") && lower.contains("capture"))
}
