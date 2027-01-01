// @chip:circuit-pure
//! Pure network diagnostics, session transport failure disposition, reconnect probe
//! fallback, and relay store/server policy chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, mux,
    parse_gate::{extract_url_host, parse_ipv4_octets},
};
use zterm_v3_l0::decide_flag_priority;

pub const DIAGNOSTICS_AND_SESSION_CHIP_ID: &str = "l1.transport_mux.diagnostics_and_session";

// -----------------------------------------------------------------------------
// 1. Network Diagnostics Pure Helpers
// -----------------------------------------------------------------------------

pub fn is_diagnostic_ip_literal(host: &str) -> bool {
    let trimmed = host.trim_matches(|c| logic::or(c == '[', c == ']'));
    logic::or(parse_ipv4_octets(trimmed).is_some(), trimmed.contains(':'))
}

pub fn parse_diagnostic_hostname(raw_url: &str) -> Option<String> {
    let trimmed = raw_url.trim();
    let with_scheme = mux::mux2_owned(
        trimmed.contains("://"),
        trimmed.to_owned(),
        format!("https://{trimmed}"),
    );
    logic::not(trimmed.is_empty())
        .then(|| extract_url_host(&with_scheme))
        .flatten()
        .filter(|h| logic::not(h.is_empty()))
}

pub fn normalize_diagnostic_base_url(raw_url: &str) -> String {
    raw_url.trim().trim_end_matches('/').to_owned()
}

pub fn extract_diagnostic_candidate_ip(cand: &str) -> String {
    cand.trim()
        .split_whitespace()
        .nth(4)
        .unwrap_or("")
        .to_owned()
}

// -----------------------------------------------------------------------------
// 2. Session Transport Failure Action Plans
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxChannelCloseAction {
    StaleIgnore,
    IdleNoBodyDemand,
    ExactReconnect,
    ExactIdle,
    QueryControlSessions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxChannelControlStatusOutcome {
    StaleIgnore,
    UnavailableReconnect,
    UnavailableNoop,
    CloseMissingSession,
    PresentReconnect,
    PresentNoop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetSocketFailureRoute {
    Stale,
    Anchored,
    IdleRetired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetMuxChannelFailurePlan {
    CleanupPendingOnly,
    NonRetryableFail,
    MarkReconnectingReplay,
}

// Facts: [channel_current, is_no_body_demand, has_expected_identity, should_reconnect_now]
// @table:decisions id=zterm_v3_l1_transport_mux.mux_channel_close_rules hit=ordered
pub const MUX_CHANNEL_CLOSE_RULES: &[FlagRow<MuxChannelCloseAction, 4>] = &[
    FlagRow { when: [NOT, IS, ANY, ANY], out: MuxChannelCloseAction::StaleIgnore },
    FlagRow { when: [NOT, NOT, IS, ANY], out: MuxChannelCloseAction::StaleIgnore },
    FlagRow { when: [IS, IS, ANY, ANY], out: MuxChannelCloseAction::IdleNoBodyDemand },
    FlagRow { when: [IS, NOT, IS, IS], out: MuxChannelCloseAction::ExactReconnect },
    FlagRow { when: [IS, NOT, IS, NOT], out: MuxChannelCloseAction::ExactIdle },
    FlagRow { when: [NOT, NOT, NOT, ANY], out: MuxChannelCloseAction::QueryControlSessions },
    FlagRow { when: [IS, NOT, NOT, ANY], out: MuxChannelCloseAction::QueryControlSessions },
];

// Facts: [channel_current, query_unavailable, session_missing, should_reconnect_now]
// @table:decisions id=zterm_v3_l1_transport_mux.mux_channel_control_status_rules hit=ordered
pub const MUX_CHANNEL_CONTROL_STATUS_RULES: &[FlagRow<MuxChannelControlStatusOutcome, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: MuxChannelControlStatusOutcome::StaleIgnore },
    FlagRow { when: [IS, IS, ANY, IS], out: MuxChannelControlStatusOutcome::UnavailableReconnect },
    FlagRow { when: [IS, IS, ANY, NOT], out: MuxChannelControlStatusOutcome::UnavailableNoop },
    FlagRow { when: [IS, NOT, IS, ANY], out: MuxChannelControlStatusOutcome::CloseMissingSession },
    FlagRow { when: [IS, NOT, NOT, IS], out: MuxChannelControlStatusOutcome::PresentReconnect },
    FlagRow { when: [IS, NOT, NOT, NOT], out: MuxChannelControlStatusOutcome::PresentNoop },
];

// Facts: [exact_socket_match, has_anchor_session]
// @table:decisions id=zterm_v3_l1_transport_mux.target_socket_failure_rules hit=ordered
pub const TARGET_SOCKET_FAILURE_RULES: &[FlagRow<TargetSocketFailureRoute, 2>] = &[
    FlagRow { when: [NOT, ANY], out: TargetSocketFailureRoute::Stale },
    FlagRow { when: [IS, IS], out: TargetSocketFailureRoute::Anchored },
    FlagRow { when: [IS, NOT], out: TargetSocketFailureRoute::IdleRetired },
];

// Facts: [channel_active, retryable]
// @table:decisions id=zterm_v3_l1_transport_mux.target_mux_channel_failure_rules hit=ordered
pub const TARGET_MUX_CHANNEL_FAILURE_RULES: &[FlagRow<TargetMuxChannelFailurePlan, 2>] = &[
    FlagRow { when: [NOT, ANY], out: TargetMuxChannelFailurePlan::CleanupPendingOnly },
    FlagRow { when: [IS, NOT], out: TargetMuxChannelFailurePlan::NonRetryableFail },
    FlagRow { when: [IS, IS], out: TargetMuxChannelFailurePlan::MarkReconnectingReplay },
];

// -----------------------------------------------------------------------------
// 3. Reconnect Probe Fallback & Relay Store/Server Rules
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReconnectProbeFallbackAction {
    QueueWithoutProbe,
    DeleteManualClosed,
    RunProbe,
}

// Facts: [has_candidates, is_manual_closed]
// @table:decisions id=zterm_v3_l1_transport_mux.reconnect_probe_fallback_rules hit=ordered
pub const RECONNECT_PROBE_FALLBACK_RULES: &[FlagRow<ReconnectProbeFallbackAction, 2>] = &[
    FlagRow { when: [NOT, ANY], out: ReconnectProbeFallbackAction::QueueWithoutProbe },
    FlagRow { when: [IS, IS], out: ReconnectProbeFallbackAction::DeleteManualClosed },
    FlagRow { when: [IS, NOT], out: ReconnectProbeFallbackAction::RunProbe },
];

#[derive(Debug, Clone, Copy)]
pub struct DiagnosticsSessionPolicy<'a> {
    pub mux_close_rules: &'a [FlagRow<MuxChannelCloseAction, 4>],
    pub mux_control_status_rules: &'a [FlagRow<MuxChannelControlStatusOutcome, 4>],
    pub socket_failure_rules: &'a [FlagRow<TargetSocketFailureRoute, 2>],
    pub channel_failure_rules: &'a [FlagRow<TargetMuxChannelFailurePlan, 2>],
    pub reconnect_fallback_rules: &'a [FlagRow<ReconnectProbeFallbackAction, 2>],
}

pub const DEFAULT_DIAGNOSTICS_SESSION_POLICY: DiagnosticsSessionPolicy<'static> =
    DiagnosticsSessionPolicy {
        mux_close_rules: MUX_CHANNEL_CLOSE_RULES,
        mux_control_status_rules: MUX_CHANNEL_CONTROL_STATUS_RULES,
        socket_failure_rules: TARGET_SOCKET_FAILURE_RULES,
        channel_failure_rules: TARGET_MUX_CHANNEL_FAILURE_RULES,
        reconnect_fallback_rules: RECONNECT_PROBE_FALLBACK_RULES,
    };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MuxChannelClosePlanOut {
    pub action: MuxChannelCloseAction,
    pub is_idle: bool,
    pub is_exact: bool,
    pub is_query: bool,
    pub trigger_teardown: bool,
    pub mark_idle_before_query: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MuxControlStatusPlanOut {
    pub outcome: MuxChannelControlStatusOutcome,
    pub unavailable: bool,
    pub missing: bool,
    pub present: bool,
    pub should_reconnect: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TargetMuxChannelFailurePlanOut {
    pub plan: TargetMuxChannelFailurePlan,
    pub should_close: bool,
    pub is_non_retryable: bool,
    pub should_replay: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelayOfflineCleanupFlags {
    pub has_owned_rows: bool,
    pub has_stored_connection_flag: bool,
    pub all_rows_have_daemon_host_id: bool,
    pub should_check_physical_socket: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RelayStaticUpdatePlanOut {
    pub content_type: &'static str,
    pub omit_body: bool,
    pub set_wildcard_content_range: bool,
    pub set_partial_content_range: bool,
    pub content_length: u64,
    pub should_end_without_body: bool,
    pub stream_partial: bool,
    pub stream_full: bool,
}

const _: () = assert!(core::mem::size_of::<MuxChannelClosePlanOut>() <= 128);
const _: () = assert!(core::mem::size_of::<MuxControlStatusPlanOut>() <= 128);
const _: () = assert!(core::mem::size_of::<TargetMuxChannelFailurePlanOut>() <= 128);
const _: () = assert!(core::mem::size_of::<RelayOfflineCleanupFlags>() <= 128);
const _: () = assert!(core::mem::size_of::<RelayStaticUpdatePlanOut>() <= 128);

fn eval_four_flag_rule<O: Copy>(rules: &[FlagRow<O, 4>], facts: [bool; 4]) -> Result<O, &'static str> {
    decide_flag_priority(&FlagRowPolicy { rules }, facts)
}

pub fn eval_mux_channel_close_disposition(
    policy: &DiagnosticsSessionPolicy<'_>,
    channel_current: bool,
    is_no_body_demand: bool,
    has_expected_identity: bool,
    should_reconnect_now: bool,
) -> Result<MuxChannelClosePlanOut, &'static str> {
    let action = eval_four_flag_rule(
        policy.mux_close_rules,
        [channel_current, is_no_body_demand, has_expected_identity, should_reconnect_now],
    )?;
    let (is_idle, is_exact, is_query) = (
        cmp::eq(action, MuxChannelCloseAction::IdleNoBodyDemand),
        logic::or(
            cmp::eq(action, MuxChannelCloseAction::ExactReconnect),
            cmp::eq(action, MuxChannelCloseAction::ExactIdle),
        ),
        cmp::eq(action, MuxChannelCloseAction::QueryControlSessions),
    );
    Ok(MuxChannelClosePlanOut {
        action,
        is_idle,
        is_exact,
        is_query,
        trigger_teardown: logic::and(channel_current, cmp::ne(action, MuxChannelCloseAction::StaleIgnore)),
        mark_idle_before_query: is_query,
    })
}

const CONTROL_STATUS_FLAGS: &[(MuxChannelControlStatusOutcome, (bool, bool, bool, bool))] = &[
    (MuxChannelControlStatusOutcome::StaleIgnore, (false, false, false, false)),
    (MuxChannelControlStatusOutcome::UnavailableReconnect, (true, false, false, true)),
    (MuxChannelControlStatusOutcome::UnavailableNoop, (true, false, false, false)),
    (MuxChannelControlStatusOutcome::CloseMissingSession, (false, true, false, false)),
    (MuxChannelControlStatusOutcome::PresentReconnect, (false, false, true, true)),
    (MuxChannelControlStatusOutcome::PresentNoop, (false, false, true, false)),
];

pub fn eval_mux_channel_control_status_outcome(
    policy: &DiagnosticsSessionPolicy<'_>,
    channel_current: bool,
    query_unavailable: bool,
    session_missing: bool,
    should_reconnect_now: bool,
) -> Result<MuxControlStatusPlanOut, &'static str> {
    let outcome = eval_four_flag_rule(
        policy.mux_control_status_rules,
        [channel_current, query_unavailable, session_missing, should_reconnect_now],
    )?;
    let (unavailable, missing, present, should_reconnect) =
        pipeline_runtime::operators::lut::lookup_value(CONTROL_STATUS_FLAGS, &outcome)?
            .ok_or("MUX_CONTROL_STATUS_UNKNOWN")?;
    Ok(MuxControlStatusPlanOut {
        outcome,
        unavailable,
        missing,
        present,
        should_reconnect,
    })
}

pub fn eval_target_socket_failure_route(
    policy: &DiagnosticsSessionPolicy<'_>,
    exact_socket_match: bool,
    has_anchor_session: bool,
) -> Result<TargetSocketFailureRoute, &'static str> {
    decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.socket_failure_rules,
        },
        [exact_socket_match, has_anchor_session],
    )
}

pub fn eval_target_mux_channel_failure_plan(
    policy: &DiagnosticsSessionPolicy<'_>,
    channel_active: bool,
    retryable: bool,
) -> Result<TargetMuxChannelFailurePlanOut, &'static str> {
    let plan = decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.channel_failure_rules,
        },
        [channel_active, retryable],
    )?;
    let should_close = cmp::ne(plan, TargetMuxChannelFailurePlan::CleanupPendingOnly);
    let is_non_retryable = logic::and(
        should_close,
        cmp::eq(plan, TargetMuxChannelFailurePlan::NonRetryableFail),
    );
    let should_replay = logic::and(should_close, logic::not(is_non_retryable));
    Ok(TargetMuxChannelFailurePlanOut {
        plan,
        should_close,
        is_non_retryable,
        should_replay,
    })
}

pub fn eval_exact_identity_rejection_message(
    invalid_intent_message: Option<&str>,
    reply_session_identity: Option<&str>,
) -> String {
    mux::mux_opt_lazy(
        invalid_intent_message,
        str::to_owned,
        || {
            let has_reply = reply_session_identity
                .map(|s| logic::not(s.is_empty()))
                .unwrap_or(false);
            mux::mux2(
                has_reply,
                "terminal mux exact session identity mismatch",
                "terminal mux exact session identity missing",
            )
            .to_owned()
        },
    )
}

pub fn eval_reconnect_probe_fallback_action(
    policy: &DiagnosticsSessionPolicy<'_>,
    candidate_count: usize,
    is_manual_closed: bool,
) -> Result<ReconnectProbeFallbackAction, &'static str> {
    decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.reconnect_fallback_rules,
        },
        [cmp::gt(candidate_count as u64, 0), is_manual_closed],
    )
}

pub fn eval_relay_offline_cleanup_flags(
    owned_row_count: usize,
    has_stored_connection_flag: bool,
    all_rows_have_daemon_host_id: bool,
) -> RelayOfflineCleanupFlags {
    let has_owned_rows = cmp::gt(owned_row_count as u64, 0);
    let should_check_physical_socket = logic::and3(
        has_owned_rows,
        logic::not(has_stored_connection_flag),
        all_rows_have_daemon_host_id,
    );
    RelayOfflineCleanupFlags {
        has_owned_rows,
        has_stored_connection_flag,
        all_rows_have_daemon_host_id,
        should_check_physical_socket,
    }
}

pub fn eval_relay_static_update_response_plan(
    is_range_416: bool,
    is_partial_206: bool,
    omit_body: bool,
    range_start: u64,
    range_end: u64,
    total_size: u64,
    is_apk_path: bool,
) -> RelayStaticUpdatePlanOut {
    let content_type = mux::mux2(
        is_apk_path,
        "application/vnd.android.package-archive",
        "application/octet-stream",
    );
    let content_length = mux::mux2(
        is_partial_206,
        range_end.saturating_sub(range_start).saturating_add(1),
        total_size,
    );
    let should_end_without_body = logic::or(is_range_416, omit_body);
    let stream_partial = logic::and(logic::not(should_end_without_body), is_partial_206);
    let stream_full = logic::and(
        logic::not(should_end_without_body),
        logic::not(is_partial_206),
    );
    RelayStaticUpdatePlanOut {
        content_type,
        omit_body,
        set_wildcard_content_range: is_range_416,
        set_partial_content_range: is_partial_206,
        content_length,
        should_end_without_body,
        stream_partial,
        stream_full,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn network_diagnostics_pure_helpers_match_ts() {
        assert!(is_diagnostic_ip_literal("100.77.11.8"));
        assert!(is_diagnostic_ip_literal("[2001:db8::1]"));
        assert!(is_diagnostic_ip_literal("::1"));
        assert!(!is_diagnostic_ip_literal("relay.codewhisper.cc"));

        assert_eq!(
            parse_diagnostic_hostname("https://relay.example.com:8443/v1").as_deref(),
            Some("relay.example.com")
        );
        assert_eq!(
            parse_diagnostic_hostname("100.77.11.8:3333").as_deref(),
            Some("100.77.11.8")
        );
        assert_eq!(parse_diagnostic_hostname("   "), None);
        assert_eq!(
            normalize_diagnostic_base_url("  https://a.example/// "),
            "https://a.example"
        );
        assert_eq!(
            extract_diagnostic_candidate_ip("candidate:1 1 udp 2122 192.168.1.9 5000 typ host"),
            "192.168.1.9"
        );
        assert_eq!(extract_diagnostic_candidate_ip("short"), "");
    }

    #[test]
    fn session_failure_and_control_status_plans_match_tables() {
        let p = &DEFAULT_DIAGNOSTICS_SESSION_POLICY;
        let close = eval_mux_channel_close_disposition(p, true, false, true, true).unwrap();
        assert_eq!(close.action, MuxChannelCloseAction::ExactReconnect);
        assert!(close.is_exact && close.trigger_teardown && !close.is_query);

        let stale = eval_mux_channel_close_disposition(p, false, true, false, false).unwrap();
        assert_eq!(stale.action, MuxChannelCloseAction::StaleIgnore);
        assert!(!stale.trigger_teardown);

        let status = eval_mux_channel_control_status_outcome(p, true, false, false, true).unwrap();
        assert_eq!(status.outcome, MuxChannelControlStatusOutcome::PresentReconnect);
        assert!(status.present && status.should_reconnect);

        assert_eq!(
            eval_target_socket_failure_route(p, true, false).unwrap(),
            TargetSocketFailureRoute::IdleRetired
        );
        let ch_plan = eval_target_mux_channel_failure_plan(p, true, true).unwrap();
        assert!(ch_plan.should_close && ch_plan.should_replay && !ch_plan.is_non_retryable);

        assert_eq!(
            eval_exact_identity_rejection_message(None, Some("other")),
            "terminal mux exact session identity mismatch"
        );
        assert_eq!(
            eval_exact_identity_rejection_message(None, None),
            "terminal mux exact session identity missing"
        );
        assert_eq!(
            eval_exact_identity_rejection_message(Some("bad intent"), Some("other")),
            "bad intent"
        );
    }

    #[test]
    fn reconnect_fallback_and_relay_helpers_work() {
        let p = &DEFAULT_DIAGNOSTICS_SESSION_POLICY;
        assert_eq!(
            eval_reconnect_probe_fallback_action(p, 0, false).unwrap(),
            ReconnectProbeFallbackAction::QueueWithoutProbe
        );
        assert_eq!(
            eval_reconnect_probe_fallback_action(p, 2, true).unwrap(),
            ReconnectProbeFallbackAction::DeleteManualClosed
        );
        assert_eq!(
            eval_reconnect_probe_fallback_action(p, 2, false).unwrap(),
            ReconnectProbeFallbackAction::RunProbe
        );

        let cleanup = eval_relay_offline_cleanup_flags(2, false, true);
        assert!(cleanup.should_check_physical_socket);
        let cleanup_online = eval_relay_offline_cleanup_flags(2, true, true);
        assert!(!cleanup_online.should_check_physical_socket);

        let partial = eval_relay_static_update_response_plan(false, true, false, 10, 19, 100, true);
        assert_eq!(partial.content_length, 10);
        assert!(partial.stream_partial && !partial.stream_full);
        assert!(partial.content_type.contains("package-archive"));
    }

    #[test]
    fn table_swap_mutates_session_failure_policy() {
        const ALT_CLOSE: &[FlagRow<MuxChannelCloseAction, 4>] = &[
            FlagRow { when: [ANY, ANY, ANY, ANY], out: MuxChannelCloseAction::StaleIgnore },
        ];
        const ALT_FALLBACK: &[FlagRow<ReconnectProbeFallbackAction, 2>] = &[
            FlagRow { when: [ANY, ANY], out: ReconnectProbeFallbackAction::DeleteManualClosed },
        ];
        let alt = DiagnosticsSessionPolicy {
            mux_close_rules: ALT_CLOSE,
            reconnect_fallback_rules: ALT_FALLBACK,
            ..DEFAULT_DIAGNOSTICS_SESSION_POLICY
        };
        assert_eq!(
            eval_mux_channel_close_disposition(&alt, true, false, true, true)
                .unwrap()
                .action,
            MuxChannelCloseAction::StaleIgnore
        );
        assert_eq!(
            eval_reconnect_probe_fallback_action(&alt, 3, false).unwrap(),
            ReconnectProbeFallbackAction::DeleteManualClosed
        );
    }
}
