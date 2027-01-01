//! Cold-path JSON dispatch handlers for Wave A5 transport & terminal ops (`55..=56`):
//! `diagnostics_and_session_eval` and `session_stores_eval`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_terminal_buffer::{
    are_cursors_equal, are_gap_ranges_equal, can_fulfill_visible_non_gap_repair,
    eval_buffer_commit_decision, eval_session_history_collab_merge,
    eval_session_history_group_admission, eval_session_history_last_opened,
    eval_session_history_remote_prune, is_visible_non_gap_repair_in_flight,
    normalize_repair_window_key, plan_visible_non_gap_repair_eviction,
    step_visible_non_gap_repair_status, SessionHistoryCollabMergeAction,
    SessionHistoryGroupIdSource, SessionHistoryLastOpenedPick, SessionHistoryRemotePruneAction,
    VisibleNonGapRepairOp, VisibleNonGapRepairStatus, DEFAULT_SESSION_STORES_POLICY,
};
use zterm_v3_l1_transport_mux::{
    eval_exact_identity_rejection_message, eval_mux_channel_close_disposition,
    eval_mux_channel_control_status_outcome, eval_reconnect_probe_fallback_action,
    eval_relay_offline_cleanup_flags, eval_relay_static_update_response_plan,
    eval_target_mux_channel_failure_plan, eval_target_socket_failure_route,
    extract_diagnostic_candidate_ip, is_diagnostic_ip_literal, normalize_diagnostic_base_url,
    parse_diagnostic_hostname, MuxChannelCloseAction, MuxChannelControlStatusOutcome,
    ReconnectProbeFallbackAction, TargetMuxChannelFailurePlan, TargetSocketFailureRoute,
    DEFAULT_DIAGNOSTICS_SESSION_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_DIAGNOSTICS_AND_SESSION_EVAL: u32 = 55;
pub const COLD_OP_SESSION_STORES_EVAL: u32 = 56;

macro_rules! w5_io_enum {
    ($wire:ident <-> $domain:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "kebab-case")]
        enum $wire { $($variant),+ }
        impl From<$wire> for $domain {
            fn from(v: $wire) -> Self { match v { $($wire::$variant => $domain::$variant),+ } }
        }
        impl From<$domain> for $wire {
            fn from(v: $domain) -> Self { match v { $($domain::$variant => $wire::$variant),+ } }
        }
    };
}

w5_io_enum!(WireMuxClose <-> MuxChannelCloseAction {
    StaleIgnore, IdleNoBodyDemand, ExactReconnect, ExactIdle, QueryControlSessions,
});
w5_io_enum!(WireMuxStatus <-> MuxChannelControlStatusOutcome {
    StaleIgnore, UnavailableReconnect, UnavailableNoop, CloseMissingSession, PresentReconnect, PresentNoop,
});
w5_io_enum!(WireSocketRoute <-> TargetSocketFailureRoute { Stale, Anchored, IdleRetired });
w5_io_enum!(WireChannelPlan <-> TargetMuxChannelFailurePlan {
    CleanupPendingOnly, NonRetryableFail, MarkReconnectingReplay,
});
w5_io_enum!(WireProbeFallback <-> ReconnectProbeFallbackAction {
    QueueWithoutProbe, DeleteManualClosed, RunProbe,
});
w5_io_enum!(WireRepairStatus <-> VisibleNonGapRepairStatus {
    Pending, Dispatched, Fulfilled, Superseded,
});
w5_io_enum!(WireRepairOp <-> VisibleNonGapRepairOp {
    RecordDispatch, MarkPending, MarkFulfilled, Supersede,
});
w5_io_enum!(WireCollabMerge <-> SessionHistoryCollabMergeAction {
    ClearAuthoritativeEmpty, EmitMergedCollab, OmitEmptyCollab,
});
w5_io_enum!(WireGroupIdSrc <-> SessionHistoryGroupIdSource {
    None, ComputedServerKey, PreserveCandidateId,
});
w5_io_enum!(WireLastOpened <-> SessionHistoryLastOpenedPick { Primary, Fallback, None });
w5_io_enum!(WireRemotePrune <-> SessionHistoryRemotePruneAction {
    KeepUnmatchedGroup, DropEmptyRemoteGroup, KeepSyncedGroup, RewritePrunedGroup,
    SkipTailCreate, CreateCatalogGroup,
});

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum DiagSessionReq {
    #[serde(rename_all = "camelCase")]
    IsIpLiteral { host: String },
    #[serde(rename_all = "camelCase")]
    ParseHostname { raw_url: String },
    #[serde(rename_all = "camelCase")]
    NormalizeBaseUrl { raw_url: String },
    #[serde(rename_all = "camelCase")]
    ExtractCandidateIp { candidate: String },
    #[serde(rename_all = "camelCase")]
    MuxChannelClose {
        channel_current: bool,
        is_no_body_demand: bool,
        has_expected_identity: bool,
        should_reconnect_now: bool,
    },
    #[serde(rename_all = "camelCase")]
    MuxChannelControlStatus {
        channel_current: bool,
        query_unavailable: bool,
        session_missing: bool,
        should_reconnect_now: bool,
    },
    #[serde(rename_all = "camelCase")]
    TargetSocketFailureRoute {
        exact_socket_match: bool,
        has_anchor_session: bool,
    },
    #[serde(rename_all = "camelCase")]
    TargetMuxChannelFailurePlan {
        channel_active: bool,
        retryable: bool,
    },
    #[serde(rename_all = "camelCase")]
    ExactIdentityRejectionMessage {
        #[serde(default)]
        invalid_intent_message: Option<String>,
        #[serde(default)]
        reply_session_identity: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ReconnectProbeFallback {
        candidate_count: usize,
        is_manual_closed: bool,
    },
    #[serde(rename_all = "camelCase")]
    RelayOfflineCleanupFlags {
        owned_row_count: usize,
        has_stored_connection_flag: bool,
        all_rows_have_daemon_host_id: bool,
    },
    #[serde(rename_all = "camelCase")]
    RelayStaticUpdatePlan {
        is_range_416: bool,
        is_partial_206: bool,
        omit_body: bool,
        range_start: u64,
        range_end: u64,
        total_size: u64,
        is_apk_path: bool,
    },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum SessionStoresReq {
    #[serde(rename_all = "camelCase")]
    RepairStep { status: WireRepairStatus, repair_op: WireRepairOp },
    #[serde(rename_all = "camelCase")]
    RepairInFlight {
        has_entry: bool,
        status: WireRepairStatus,
        last_dispatch_at_ms: i64,
        now_ms: i64,
        stale_ms: i64,
    },
    #[serde(rename_all = "camelCase")]
    RepairCanFulfill { status: WireRepairStatus },
    #[serde(rename_all = "camelCase")]
    RepairNormalizeWindow {
        request_start_index: i64,
        request_end_index: i64,
        tail_end_index: i64,
        target_revision: i64,
    },
    #[serde(rename_all = "camelCase")]
    RepairEvictionPlan {
        is_terminal: Vec<bool>,
        requested_at_ms: Vec<u64>,
        max_entries: usize,
    },
    #[serde(rename_all = "camelCase")]
    BufferCommitDecision {
        skip_equal_check: bool,
        has_previous: bool,
        buffers_equal: bool,
        previous_revision: u64,
    },
    #[serde(rename_all = "camelCase")]
    GapRangesEqual {
        left: Vec<(i64, i64)>,
        right: Vec<(i64, i64)>,
    },
    #[serde(rename_all = "camelCase")]
    CursorsEqual {
        #[serde(default)]
        left: Option<(i64, i64, bool)>,
        #[serde(default)]
        right: Option<(i64, i64, bool)>,
    },
    #[serde(rename_all = "camelCase")]
    HistoryCollabMerge {
        is_explicitly_cleared: bool,
        has_canonical_collab_map: bool,
        merged_entry_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    HistoryGroupAdmission {
        bridge_host: String,
        #[serde(default)]
        raw_daemon_host_id: Option<String>,
        #[serde(default)]
        canonical_daemon_host_id: Option<String>,
        #[serde(default)]
        candidate_id: Option<String>,
        computed_server_group_key: String,
        session_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    HistoryLastOpened {
        #[serde(default)]
        primary_name: Option<String>,
        primary_in_list: bool,
        primary_is_missing: bool,
        #[serde(default)]
        fallback_name: Option<String>,
        fallback_in_list: bool,
        fallback_is_missing: bool,
    },
    #[serde(rename_all = "camelCase")]
    HistoryRemotePrune {
        is_unmatched_tail: bool,
        owner_matches: bool,
        remote_session_count: usize,
        projection_unchanged: bool,
        matched_any_group: bool,
        has_authoritative_catalog: bool,
    },
}

/// Dispatches Wave A5 transport & terminal cold opcodes (`55..=56`).
pub(crate) fn dispatch_wave5_io_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_DIAGNOSTICS_AND_SESSION_EVAL => Some(run_json(req_bytes, |req: DiagSessionReq| match req {
            DiagSessionReq::IsIpLiteral { host } => Ok(serde_json::json!({
                "isIpLiteral": is_diagnostic_ip_literal(&host),
            })),
            DiagSessionReq::ParseHostname { raw_url } => Ok(serde_json::json!({
                "hostname": parse_diagnostic_hostname(&raw_url),
            })),
            DiagSessionReq::NormalizeBaseUrl { raw_url } => Ok(serde_json::json!({
                "url": normalize_diagnostic_base_url(&raw_url),
            })),
            DiagSessionReq::ExtractCandidateIp { candidate } => Ok(serde_json::json!({
                "ip": extract_diagnostic_candidate_ip(&candidate),
            })),
            DiagSessionReq::MuxChannelClose { channel_current, is_no_body_demand, has_expected_identity, should_reconnect_now } => {
                let out = eval_mux_channel_close_disposition(
                    &DEFAULT_DIAGNOSTICS_SESSION_POLICY, channel_current, is_no_body_demand,
                    has_expected_identity, should_reconnect_now,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "action": WireMuxClose::from(out.action),
                    "isIdle": out.is_idle,
                    "isExact": out.is_exact,
                    "isQuery": out.is_query,
                    "triggerTeardown": out.trigger_teardown,
                    "markIdleBeforeQuery": out.mark_idle_before_query,
                }))
            }
            DiagSessionReq::MuxChannelControlStatus { channel_current, query_unavailable, session_missing, should_reconnect_now } => {
                let out = eval_mux_channel_control_status_outcome(
                    &DEFAULT_DIAGNOSTICS_SESSION_POLICY, channel_current, query_unavailable,
                    session_missing, should_reconnect_now,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "outcome": WireMuxStatus::from(out.outcome),
                    "unavailable": out.unavailable,
                    "missing": out.missing,
                    "present": out.present,
                    "shouldReconnect": out.should_reconnect,
                }))
            }
            DiagSessionReq::TargetSocketFailureRoute { exact_socket_match, has_anchor_session } => {
                let route = eval_target_socket_failure_route(
                    &DEFAULT_DIAGNOSTICS_SESSION_POLICY, exact_socket_match, has_anchor_session,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "route": WireSocketRoute::from(route) }))
            }
            DiagSessionReq::TargetMuxChannelFailurePlan { channel_active, retryable } => {
                let out = eval_target_mux_channel_failure_plan(
                    &DEFAULT_DIAGNOSTICS_SESSION_POLICY, channel_active, retryable,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "plan": WireChannelPlan::from(out.plan),
                    "shouldClose": out.should_close,
                    "isNonRetryable": out.is_non_retryable,
                    "shouldReplay": out.should_replay,
                }))
            }
            DiagSessionReq::ExactIdentityRejectionMessage { invalid_intent_message, reply_session_identity } => Ok(serde_json::json!({
                "message": eval_exact_identity_rejection_message(invalid_intent_message.as_deref(), reply_session_identity.as_deref()),
            })),
            DiagSessionReq::ReconnectProbeFallback { candidate_count, is_manual_closed } => {
                let action = eval_reconnect_probe_fallback_action(
                    &DEFAULT_DIAGNOSTICS_SESSION_POLICY, candidate_count, is_manual_closed,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireProbeFallback::from(action) }))
            }
            DiagSessionReq::RelayOfflineCleanupFlags { owned_row_count, has_stored_connection_flag, all_rows_have_daemon_host_id } => {
                let out = eval_relay_offline_cleanup_flags(owned_row_count, has_stored_connection_flag, all_rows_have_daemon_host_id);
                Ok(serde_json::json!({
                    "hasOwnedRows": out.has_owned_rows,
                    "hasStoredConnectionFlag": out.has_stored_connection_flag,
                    "allRowsHaveDaemonHostId": out.all_rows_have_daemon_host_id,
                    "shouldCheckPhysicalSocket": out.should_check_physical_socket,
                }))
            }
            DiagSessionReq::RelayStaticUpdatePlan { is_range_416, is_partial_206, omit_body, range_start, range_end, total_size, is_apk_path } => {
                let out = eval_relay_static_update_response_plan(
                    is_range_416, is_partial_206, omit_body, range_start, range_end, total_size, is_apk_path,
                );
                Ok(serde_json::json!({
                    "contentType": out.content_type,
                    "omitBody": out.omit_body,
                    "setWildcardContentRange": out.set_wildcard_content_range,
                    "setPartialContentRange": out.set_partial_content_range,
                    "contentLength": out.content_length,
                    "shouldEndWithoutBody": out.should_end_without_body,
                    "streamPartial": out.stream_partial,
                    "streamFull": out.stream_full,
                }))
            }
        })),
        COLD_OP_SESSION_STORES_EVAL => Some(run_json(req_bytes, |req: SessionStoresReq| match req {
            SessionStoresReq::RepairStep { status, repair_op } => {
                let next = step_visible_non_gap_repair_status(&DEFAULT_SESSION_STORES_POLICY, status.into(), repair_op.into())
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "status": WireRepairStatus::from(next) }))
            }
            SessionStoresReq::RepairInFlight { has_entry, status, last_dispatch_at_ms, now_ms, stale_ms } => {
                let in_flight = is_visible_non_gap_repair_in_flight(
                    &DEFAULT_SESSION_STORES_POLICY, has_entry, status.into(), last_dispatch_at_ms, now_ms, stale_ms,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "inFlight": in_flight }))
            }
            SessionStoresReq::RepairCanFulfill { status } => {
                let can_fulfill = can_fulfill_visible_non_gap_repair(&DEFAULT_SESSION_STORES_POLICY, status.into())
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "canFulfill": can_fulfill }))
            }
            SessionStoresReq::RepairNormalizeWindow { request_start_index, request_end_index, tail_end_index, target_revision } => {
                let w = normalize_repair_window_key(request_start_index, request_end_index, tail_end_index, target_revision);
                Ok(serde_json::json!({
                    "requestStartIndex": w.request_start_index,
                    "requestEndIndex": w.request_end_index,
                    "tailEndIndex": w.tail_end_index,
                    "targetRevision": w.target_revision,
                }))
            }
            SessionStoresReq::RepairEvictionPlan { is_terminal, requested_at_ms, max_entries } => Ok(serde_json::json!({
                "evictIndices": plan_visible_non_gap_repair_eviction(&is_terminal, &requested_at_ms, max_entries),
            })),
            SessionStoresReq::BufferCommitDecision { skip_equal_check, has_previous, buffers_equal, previous_revision } => {
                let out = eval_buffer_commit_decision(skip_equal_check, has_previous, buffers_equal, previous_revision);
                Ok(serde_json::json!({ "shouldCommit": out.should_commit, "nextRevision": out.next_revision }))
            }
            SessionStoresReq::GapRangesEqual { left, right } => Ok(serde_json::json!({
                "equal": are_gap_ranges_equal(&left, &right),
            })),
            SessionStoresReq::CursorsEqual { left, right } => Ok(serde_json::json!({
                "equal": are_cursors_equal(left, right),
            })),
            SessionStoresReq::HistoryCollabMerge { is_explicitly_cleared, has_canonical_collab_map, merged_entry_count } => {
                let action = eval_session_history_collab_merge(
                    &DEFAULT_SESSION_STORES_POLICY, is_explicitly_cleared, has_canonical_collab_map, merged_entry_count,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireCollabMerge::from(action) }))
            }
            SessionStoresReq::HistoryGroupAdmission { bridge_host, raw_daemon_host_id, canonical_daemon_host_id, candidate_id, computed_server_group_key, session_count } => {
                let out = eval_session_history_group_admission(
                    &DEFAULT_SESSION_STORES_POLICY, &bridge_host, raw_daemon_host_id.as_deref(),
                    canonical_daemon_host_id.as_deref(), candidate_id.as_deref(),
                    &computed_server_group_key, session_count,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "admit": out.admit,
                    "idSource": WireGroupIdSrc::from(out.id_source),
                    "resolvedGroupId": out.resolved_group_id,
                }))
            }
            SessionStoresReq::HistoryLastOpened { primary_name, primary_in_list, primary_is_missing, fallback_name, fallback_in_list, fallback_is_missing } => {
                let out = eval_session_history_last_opened(
                    &DEFAULT_SESSION_STORES_POLICY, primary_name.as_deref(), primary_in_list,
                    primary_is_missing, fallback_name.as_deref(), fallback_in_list, fallback_is_missing,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "pick": WireLastOpened::from(out.pick),
                    "lastOpenedSessionName": out.last_opened_session_name,
                }))
            }
            SessionStoresReq::HistoryRemotePrune { is_unmatched_tail, owner_matches, remote_session_count, projection_unchanged, matched_any_group, has_authoritative_catalog } => {
                let out = eval_session_history_remote_prune(
                    &DEFAULT_SESSION_STORES_POLICY, is_unmatched_tail, owner_matches,
                    remote_session_count, projection_unchanged, matched_any_group, has_authoritative_catalog,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "action": WireRemotePrune::from(out.action),
                    "marksChanged": out.marks_changed,
                }))
            }
        })),
        _ => None,
    }
}
