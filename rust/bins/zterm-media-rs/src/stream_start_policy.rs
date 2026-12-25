//! Pure stream-start admission/budget/stage/source policy tables.

use crate::encoder_pool::{MIN_ENCODER_BITRATE_BPS, RELAY_MAX_BITRATE_BPS};
use crate::stream_start::STREAM_MAX_MISSED_HEARTBEATS;

// Atlas budgets already account for every member and the link cap.
// @table:decisions id=stream_start.initial_encoder_budget_floors object=InitialEncoderBudget module=stream_start
pub(crate) const INITIAL_ENCODER_BUDGET_FLOORS: &[(bool, std::ops::RangeInclusive<u64>, u32)] = &[
    (true, 0..=u64::MAX, MIN_ENCODER_BITRATE_BPS),
    (false, 0..=999_999, MIN_ENCODER_BITRATE_BPS),
    (false, 1_000_000..=1_999_999, 1_500_000),
    (false, 2_000_000..=u64::MAX, 2_500_000),
];

#[derive(Clone, Copy)]
pub(crate) struct StreamBitrateCapRule {
    pub(crate) relay_only: Option<bool>,
    pub(crate) is_smooth: Option<bool>,
    pub(crate) high_fps_or_game: Option<bool>,
    pub(crate) max_bps: u32,
}

// @table:decisions id=stream_start.stream_max_bitrate_cap_rules object=InitialEncoderBudget module=stream_start
pub(crate) const STREAM_MAX_BITRATE_CAP_RULES: &[StreamBitrateCapRule] = &[
    StreamBitrateCapRule { relay_only: Some(true), is_smooth: Some(true), high_fps_or_game: None, max_bps: RELAY_MAX_BITRATE_BPS },
    StreamBitrateCapRule { relay_only: Some(true), is_smooth: Some(false), high_fps_or_game: None, max_bps: RELAY_MAX_BITRATE_BPS },
    StreamBitrateCapRule { relay_only: Some(false), is_smooth: Some(true), high_fps_or_game: Some(true), max_bps: 150_000_000 },
    StreamBitrateCapRule { relay_only: Some(false), is_smooth: Some(true), high_fps_or_game: Some(false), max_bps: 150_000_000 },
    StreamBitrateCapRule { relay_only: Some(false), is_smooth: Some(false), high_fps_or_game: Some(true), max_bps: 150_000_000 },
    StreamBitrateCapRule { relay_only: Some(false), is_smooth: Some(false), high_fps_or_game: Some(false), max_bps: 150_000_000 },
];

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
// @table:decisions id=stream_start.stream_capture_box_cap_rules object=InitialEncoderBudget module=stream_start
pub(crate) const STREAM_CAPTURE_BOX_CAP_RULES: &[StreamCaptureBoxCapRule] = &[
    StreamCaptureBoxCapRule { is_linux: true, wan_or_smooth: Some(true), explicit_high_res: None, is_portrait: Some(true), cap_box: Some((720, 1280)) },
    StreamCaptureBoxCapRule { is_linux: true, wan_or_smooth: Some(true), explicit_high_res: None, is_portrait: Some(false), cap_box: Some((1280, 720)) },
    StreamCaptureBoxCapRule { is_linux: true, wan_or_smooth: Some(false), explicit_high_res: None, is_portrait: Some(true), cap_box: Some((800, 1440)) },
    StreamCaptureBoxCapRule { is_linux: true, wan_or_smooth: Some(false), explicit_high_res: None, is_portrait: Some(false), cap_box: Some((1440, 900)) },
    StreamCaptureBoxCapRule { is_linux: false, wan_or_smooth: None, explicit_high_res: None, is_portrait: None, cap_box: None },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct NonLanInitialEncoderStartRule {
    pub(crate) relay_only: bool,
    pub(crate) hint_is_wan: Option<bool>,
    pub(crate) bitrate_cap_bps: Option<u32>,
    pub(crate) fps_cap: Option<u32>,
    pub(crate) is_lan_direct: bool,
}

// (relay_only, hint_is_wan) -> conservative initial encoder params so Relay/WAN never starts at 33 Mbps / 60 fps
// @table:decisions id=stream_start.non_lan_initial_encoder_start_rules object=InitialEncoderBudget module=stream_start
pub(crate) const NON_LAN_INITIAL_ENCODER_START_RULES: &[NonLanInitialEncoderStartRule] = &[
    NonLanInitialEncoderStartRule {
        relay_only: true,
        hint_is_wan: None,
        bitrate_cap_bps: Some(1_500_000),
        fps_cap: Some(24),
        is_lan_direct: false,
    },
    NonLanInitialEncoderStartRule {
        relay_only: false,
        hint_is_wan: Some(true),
        bitrate_cap_bps: Some(4_000_000),
        fps_cap: Some(30),
        is_lan_direct: false,
    },
    NonLanInitialEncoderStartRule {
        relay_only: false,
        hint_is_wan: Some(false),
        bitrate_cap_bps: Some(4_000_000),
        fps_cap: Some(30),
        is_lan_direct: false,
    },
];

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
// @table:decisions id=stream_start.atlas_stage_placement_policy_table object=DesktopStage module=stream_start
pub(crate) const ATLAS_STAGE_PLACEMENT_POLICY_TABLE: &[pipeline_runtime::operators::flag_lut::FlagRow<AtlasStagePlacementPolicy, 2>] = &[
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT], out: AtlasStagePlacementPolicy::PreserveNativeLiveBounds },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS], out: AtlasStagePlacementPolicy::StageOnDesktop },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY], out: AtlasStagePlacementPolicy::StageOnDesktop },
];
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
// @table:decisions id=stream_start.stage_transition_pending_table object=DesktopStage module=stream_start
pub(crate) const STAGE_TRANSITION_PENDING_TABLE: &[pipeline_runtime::operators::flag_lut::FlagRow<StageTransitionPendingDecision, 3>] = &[
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY], out: StageTransitionPendingDecision::Allow },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS], out: StageTransitionPendingDecision::Allow },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT], out: StageTransitionPendingDecision::Reject },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY], out: StageTransitionPendingDecision::Reject },
];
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

// @table:decisions object=StreamSubscription module=zterm_media_rs
pub(crate) const STREAM_HEARTBEAT_LIVENESS_RULES: &[(bool, StreamHeartbeatAction)] = &[
    (false, StreamHeartbeatAction::KeepAlive),
    (true, StreamHeartbeatAction::CloseExpired),
];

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
// @table:decisions id=stream_start.group_conflict_candidate_rules object=DesktopStage module=stream_start
pub(crate) const GROUP_CONFLICT_CANDIDATE_RULES: &[pipeline_runtime::operators::flag_lut::FlagRow<GroupConflictCandidateAction, 2>] = &[
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT], out: GroupConflictCandidateAction::IncludeActiveAndSuggested },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS], out: GroupConflictCandidateAction::IncludeActiveOnly },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY], out: GroupConflictCandidateAction::IncludeActiveOnly },
];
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
// @table:decisions id=stream_start.shared_group_mutation_table object=HardwareEncoder module=stream_start
pub(crate) const SHARED_GROUP_MUTATION_TABLE: &[pipeline_runtime::operators::flag_lut::FlagRow<SharedGroupMutationAction, 5>] = &[
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS], out: SharedGroupMutationAction::MigrateSiblingsInPlace },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY], out: SharedGroupMutationAction::KeepSeparate },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY], out: SharedGroupMutationAction::KeepSeparate },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY, pipeline_runtime::operators::flag_lut::ANY], out: SharedGroupMutationAction::KeepSeparate },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::ANY], out: SharedGroupMutationAction::KeepSeparate },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::NOT], out: SharedGroupMutationAction::KeepSeparate },
];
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
// @table:decisions id=stream_start.window_target_rebind_table object=DesktopStage module=stream_start
pub(crate) const WINDOW_TARGET_REBIND_TABLE: &[pipeline_runtime::operators::flag_lut::FlagRow<WindowTargetRebindAction, 2>] = &[
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::IS, pipeline_runtime::operators::flag_lut::ANY], out: WindowTargetRebindAction::KeepExact },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::IS], out: WindowTargetRebindAction::RebindToLiveOnScreenSibling },
    pipeline_runtime::operators::flag_lut::FlagRow { when: [pipeline_runtime::operators::flag_lut::NOT, pipeline_runtime::operators::flag_lut::NOT], out: WindowTargetRebindAction::KeepUnresolved },
];
pub(crate) const WINDOW_TARGET_REBIND_POLICY: pipeline_runtime::operators::flag_lut::FlagRowPolicy<'static, WindowTargetRebindAction, 2> =
    pipeline_runtime::operators::flag_lut::FlagRowPolicy { rules: WINDOW_TARGET_REBIND_TABLE };

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct AtlasSupersetReuseRule {
    pub(crate) exact_codec: bool,
    pub(crate) target_is_h264: bool,
    pub(crate) allowed: bool,
    pub(crate) priority: u8,
}

// @table:decisions id=stream_start.atlas_superset_reuse_rules object=HardwareEncoder module=stream_start
pub(crate) const ATLAS_SUPERSET_REUSE_RULES: &[AtlasSupersetReuseRule] = &[
    AtlasSupersetReuseRule { exact_codec: true,  target_is_h264: true,  allowed: true,  priority: 0 },
    AtlasSupersetReuseRule { exact_codec: true,  target_is_h264: false, allowed: true,  priority: 0 },
    AtlasSupersetReuseRule { exact_codec: false, target_is_h264: true,  allowed: true,  priority: 1 },
    AtlasSupersetReuseRule { exact_codec: false, target_is_h264: false, allowed: false, priority: u8::MAX },
];

pub(crate) fn eval_atlas_superset_reuse(candidate_codec_id: u8, requested_codec_id: u8) -> Option<u8> {
    let exact_codec = candidate_codec_id == requested_codec_id;
    let target_is_h264 = candidate_codec_id == 0;
    ATLAS_SUPERSET_REUSE_RULES
        .iter()
        .find(|r| r.exact_codec == exact_codec && r.target_is_h264 == target_is_h264 && r.allowed)
        .map(|r| r.priority)
}
