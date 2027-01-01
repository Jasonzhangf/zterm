// @chip:circuit-pure
//! Pure policy chips backing account slot client, target mux connection, exec session
//! selection, and desktop gateway wire/command-admission pipelines.
//! Zero I/O, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, lut, mux,
};
use zterm_v3_l0::decide_flag_priority;

pub const CLI_AND_GATEWAY_CHIP_ID: &str = "l1.transport_mux.cli_and_gateway";
pub const JS_MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

fn decide_rows<O: Copy, const N: usize>(
    rules: &[FlagRow<O, N>],
    facts: [bool; N],
) -> Result<O, &'static str> {
    decide_flag_priority(&FlagRowPolicy { rules }, facts)
}

// -----------------------------------------------------------------------------
// 1. Account Slot Server Error, Recovery Action, Response Gate & Relay URL
// -----------------------------------------------------------------------------

// @table:protocols id=zterm_v3_l1_transport_mux.account_slot_server_error_pairs direction=http_in
pub const ACCOUNT_SLOT_SERVER_ERROR_PAIRS: &[(&str, &str)] = &[
    ("invalid_request:400", "invalid_request"),
    ("invalid_slot_config:400", "invalid_slot_config"),
    ("invalid_device_set:400", "invalid_device_set"),
    ("auth_invalid:401", "auth_invalid"),
    ("device_cleanup_rejected:409", "device_cleanup_rejected"),
    ("request_too_large:413", "request_too_large"),
    ("slot_config_unavailable:503", "slot_config_unavailable"),
    ("persistence_failed:503", "persistence_failed"),
];

// @table:protocols id=zterm_v3_l1_transport_mux.account_slot_http_action_by_status direction=http_in
pub const ACCOUNT_SLOT_HTTP_ACTION_BY_STATUS: &[(u16, &str)] = &[
    (401, "请运行 zterm login。"),
    (400, "请检查本地槽位数据后修正。"),
    (409, "请刷新后重试，避免删除仍被引用的设备。"),
    (413, "槽位数据过大，请减少数量或体积后重试。"),
];

pub const ACCOUNT_SLOT_UNCERTAIN_WRITE_ACTION: &str =
    "请先重新读取云端槽位确认当前内容，再决定是否再次推送。";
pub const ACCOUNT_SLOT_FALLBACK_ACTION: &str = "请稍后重试或检查 relay 服务。";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountHttpResponseGateAction {
    ThrowAuthInvalid,
    ThrowCloudSyncUnsupported,
    InspectSlotHttpError,
    ThrowGenericHttpFailure,
    ParseJsonPayload,
}

// Facts: [is_non_slot_auth_status, is_slot_not_found, response_ok, is_slot_stage]
// @table:decisions id=zterm_v3_l1_transport_mux.account_http_response_gate_rules hit=ordered
pub const ACCOUNT_HTTP_RESPONSE_GATE_RULES: &[FlagRow<AccountHttpResponseGateAction, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: AccountHttpResponseGateAction::ThrowAuthInvalid },
    FlagRow { when: [NOT, IS, ANY, ANY], out: AccountHttpResponseGateAction::ThrowCloudSyncUnsupported },
    FlagRow { when: [NOT, NOT, NOT, IS], out: AccountHttpResponseGateAction::InspectSlotHttpError },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: AccountHttpResponseGateAction::ThrowGenericHttpFailure },
    FlagRow { when: [NOT, NOT, IS, ANY], out: AccountHttpResponseGateAction::ParseJsonPayload },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountRelayUrlValidateAction {
    RejectMissingUrl,
    RejectMalformedUrl,
    RejectUnsupportedProtocol,
    RejectQueryOrHash,
    AcceptNormalizedUrl,
}

// Facts: [has_non_empty_string, is_parseable_url, is_http_or_https, has_no_query_or_hash]
// @table:decisions id=zterm_v3_l1_transport_mux.account_relay_url_validate_rules hit=ordered
pub const ACCOUNT_RELAY_URL_VALIDATE_RULES: &[FlagRow<(AccountRelayUrlValidateAction, Option<&'static str>), 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: (AccountRelayUrlValidateAction::RejectMissingUrl, Some("缺少 relay 地址。")) },
    FlagRow { when: [IS, NOT, ANY, ANY], out: (AccountRelayUrlValidateAction::RejectMalformedUrl, Some("relay 地址不是有效 URL。")) },
    FlagRow { when: [IS, IS, NOT, ANY], out: (AccountRelayUrlValidateAction::RejectUnsupportedProtocol, Some("relay 地址只支持 http 或 https。")) },
    FlagRow { when: [IS, IS, IS, NOT], out: (AccountRelayUrlValidateAction::RejectQueryOrHash, Some("relay 地址不能带查询参数或 fragment。")) },
    FlagRow { when: [IS, IS, IS, IS], out: (AccountRelayUrlValidateAction::AcceptNormalizedUrl, None) },
];

// -----------------------------------------------------------------------------
// 2. Attempt Failure Map, Target Response Settle, Mux Ready & Channel Opened
// -----------------------------------------------------------------------------

// @table:protocols id=zterm_v3_l1_transport_mux.attempt_failure_fixed_codes direction=wire
pub const ATTEMPT_FAILURE_FIXED_CODES: &[(&str, &str)] = &[
    ("system", "socket_error"),
    ("rtc-state", "socket_error"),
    ("rtc-rejection", "service_error"),
    ("protocol", "protocol_error"),
    ("binding", "identity_mismatch"),
    ("mux-rejection", "service_error"),
    ("unknown", "unknown_failure"),
];

pub const CATALOG_REQUEST_KINDS: &[&str] = &[
    "list-sessions",
    "create-session",
    "rename-session",
    "kill-session",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetResponseSettlementAction {
    RejectServerError,
    ResolveCatalogSessions,
    RejectSnapshotIdentityMismatch,
    ResolveSnapshotResult,
    RejectProtocolMismatch,
}

// Facts: [is_server_error, is_catalog_sessions, is_snapshot_mismatch, is_valid_snapshot]
// @table:decisions id=zterm_v3_l1_transport_mux.target_response_settle_rules hit=ordered
pub const TARGET_RESPONSE_SETTLE_RULES: &[FlagRow<TargetResponseSettlementAction, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: TargetResponseSettlementAction::RejectServerError },
    FlagRow { when: [NOT, IS, ANY, ANY], out: TargetResponseSettlementAction::ResolveCatalogSessions },
    FlagRow { when: [NOT, NOT, IS, ANY], out: TargetResponseSettlementAction::RejectSnapshotIdentityMismatch },
    FlagRow { when: [NOT, NOT, NOT, IS], out: TargetResponseSettlementAction::ResolveSnapshotResult },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: TargetResponseSettlementAction::RejectProtocolMismatch },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxReadyAdmissionAction {
    FailUnexpectedMuxReady,
    FailDaemonBindingMismatch,
    ConfirmAndCommitReady,
}

// Facts: [is_expected_attempt_state, is_host_identity_matched]
// @table:decisions id=zterm_v3_l1_transport_mux.mux_ready_admission_rules hit=ordered
pub const MUX_READY_ADMISSION_RULES: &[FlagRow<MuxReadyAdmissionAction, 2>] = &[
    FlagRow { when: [NOT, ANY], out: MuxReadyAdmissionAction::FailUnexpectedMuxReady },
    FlagRow { when: [IS, NOT], out: MuxReadyAdmissionAction::FailDaemonBindingMismatch },
    FlagRow { when: [IS, IS], out: MuxReadyAdmissionAction::ConfirmAndCommitReady },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChannelOpenedAdmissionAction {
    CloseUnexpectedChannel,
    RejectIdentityMismatch,
    AdmitOpenedChannel,
}

// Facts: [has_pending_open, identity_matches]
// @table:decisions id=zterm_v3_l1_transport_mux.channel_opened_admission_rules hit=ordered
pub const CHANNEL_OPENED_ADMISSION_RULES: &[FlagRow<ChannelOpenedAdmissionAction, 2>] = &[
    FlagRow { when: [NOT, ANY], out: ChannelOpenedAdmissionAction::CloseUnexpectedChannel },
    FlagRow { when: [IS, NOT], out: ChannelOpenedAdmissionAction::RejectIdentityMismatch },
    FlagRow { when: [IS, IS], out: ChannelOpenedAdmissionAction::AdmitOpenedChannel },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxErrorDispositionAction {
    RejectPendingChannelOpen,
    FailInitialMuxAttempt,
    FailReadyConnection,
}

// Facts: [has_pending_channel_open, is_connection_ready]
// @table:decisions id=zterm_v3_l1_transport_mux.mux_error_disposition_rules hit=ordered
pub const MUX_ERROR_DISPOSITION_RULES: &[FlagRow<MuxErrorDispositionAction, 2>] = &[
    FlagRow { when: [IS, ANY], out: MuxErrorDispositionAction::RejectPendingChannelOpen },
    FlagRow { when: [NOT, NOT], out: MuxErrorDispositionAction::FailInitialMuxAttempt },
    FlagRow { when: [NOT, IS], out: MuxErrorDispositionAction::FailReadyConnection },
];

// -----------------------------------------------------------------------------
// 3. Exec Session Selection Policy
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecTargetKind {
    ExplicitSession,
    BoundSlot,
    DeviceDefault,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecSessionSelectAction {
    UseMatchedExplicit,
    RejectExplicitAmbiguous,
    CreateExplicitSession,
    UseBoundExact,
    RebindBoundByName,
    CreateBoundSession,
    CreateMain,
    UseSingle,
    UseMain,
    RejectMultipleAmbiguous,
}

// Facts: [is_explicit, is_bound, explicit_unique, explicit_multi, has_bound_exact, bound_unique, bound_multi, cat_empty, cat_single, has_main]
// @table:decisions id=zterm_v3_l1_transport_mux.exec_session_select_rules hit=ordered
pub const EXEC_SESSION_SELECT_RULES: &[FlagRow<ExecSessionSelectAction, 10>] = &[
    FlagRow { when: [IS, ANY, IS, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: ExecSessionSelectAction::UseMatchedExplicit },
    FlagRow { when: [IS, ANY, NOT, IS, ANY, ANY, ANY, ANY, ANY, ANY], out: ExecSessionSelectAction::RejectExplicitAmbiguous },
    FlagRow { when: [IS, ANY, NOT, NOT, ANY, ANY, ANY, ANY, ANY, ANY], out: ExecSessionSelectAction::CreateExplicitSession },
    FlagRow { when: [NOT, IS, ANY, ANY, IS, ANY, ANY, ANY, ANY, ANY], out: ExecSessionSelectAction::UseBoundExact },
    FlagRow { when: [NOT, IS, ANY, ANY, NOT, IS, ANY, ANY, ANY, ANY], out: ExecSessionSelectAction::RebindBoundByName },
    FlagRow { when: [NOT, IS, ANY, ANY, NOT, NOT, IS, ANY, ANY, ANY], out: ExecSessionSelectAction::RejectMultipleAmbiguous },
    FlagRow { when: [NOT, IS, ANY, ANY, NOT, NOT, NOT, ANY, ANY, ANY], out: ExecSessionSelectAction::CreateBoundSession },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, ANY, ANY, IS, ANY, ANY], out: ExecSessionSelectAction::CreateMain },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, ANY, ANY, NOT, IS, ANY], out: ExecSessionSelectAction::UseSingle },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, ANY, ANY, NOT, NOT, IS], out: ExecSessionSelectAction::UseMain },
    FlagRow { when: [NOT, NOT, ANY, ANY, ANY, ANY, ANY, NOT, NOT, NOT], out: ExecSessionSelectAction::RejectMultipleAmbiguous },
];

// -----------------------------------------------------------------------------
// 4. Desktop Gateway Command Admission Policy
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopCommandAdmissionKind {
    RejectInvalidCommand,
    RejectInvalidGeneration,
    RejectStaleGeneration,
    RejectUnknownCommand,
    Admit,
}

// Facts: [wire_valid, generation_positive_safe, generation_not_stale, has_executor]
// @table:decisions id=zterm_v3_l1_transport_mux.desktop_command_admission_rules hit=ordered
pub const DESKTOP_COMMAND_ADMISSION_RULES: &[FlagRow<DesktopCommandAdmissionKind, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: DesktopCommandAdmissionKind::RejectInvalidCommand },
    FlagRow { when: [IS, NOT, ANY, ANY], out: DesktopCommandAdmissionKind::RejectInvalidGeneration },
    FlagRow { when: [IS, IS, NOT, ANY], out: DesktopCommandAdmissionKind::RejectStaleGeneration },
    FlagRow { when: [IS, IS, IS, NOT], out: DesktopCommandAdmissionKind::RejectUnknownCommand },
    FlagRow { when: [IS, IS, IS, IS], out: DesktopCommandAdmissionKind::Admit },
];

// -----------------------------------------------------------------------------
// Policy Bundle & Port Structs (all <= 128B)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct CliAndGatewayPolicy<'a> {
    pub slot_error_pairs: &'a [(&'static str, &'static str)],
    pub slot_http_actions: &'a [(u16, &'static str)],
    pub response_gate_rules: &'a [FlagRow<AccountHttpResponseGateAction, 4>],
    pub relay_url_rules: &'a [FlagRow<(AccountRelayUrlValidateAction, Option<&'static str>), 4>],
    pub target_response_rules: &'a [FlagRow<TargetResponseSettlementAction, 4>],
    pub mux_ready_rules: &'a [FlagRow<MuxReadyAdmissionAction, 2>],
    pub channel_opened_rules: &'a [FlagRow<ChannelOpenedAdmissionAction, 2>],
    pub mux_error_rules: &'a [FlagRow<MuxErrorDispositionAction, 2>],
    pub exec_select_rules: &'a [FlagRow<ExecSessionSelectAction, 10>],
    pub gateway_admission_rules: &'a [FlagRow<DesktopCommandAdmissionKind, 4>],
}

pub const DEFAULT_CLI_AND_GATEWAY_POLICY: CliAndGatewayPolicy<'static> = CliAndGatewayPolicy {
    slot_error_pairs: ACCOUNT_SLOT_SERVER_ERROR_PAIRS,
    slot_http_actions: ACCOUNT_SLOT_HTTP_ACTION_BY_STATUS,
    response_gate_rules: ACCOUNT_HTTP_RESPONSE_GATE_RULES,
    relay_url_rules: ACCOUNT_RELAY_URL_VALIDATE_RULES,
    target_response_rules: TARGET_RESPONSE_SETTLE_RULES,
    mux_ready_rules: MUX_READY_ADMISSION_RULES,
    channel_opened_rules: CHANNEL_OPENED_ADMISSION_RULES,
    mux_error_rules: MUX_ERROR_DISPOSITION_RULES,
    exec_select_rules: EXEC_SESSION_SELECT_RULES,
    gateway_admission_rules: DESKTOP_COMMAND_ADMISSION_RULES,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccountSlotServerErrorOut {
    pub definitive_rejection: bool,
    pub resolved_code: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountRelayUrlValidateOut {
    pub action: AccountRelayUrlValidateAction,
    pub error_message: Option<&'static str>,
    pub normalized_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttemptFailureMapOut {
    pub code: &'static str,
    pub server_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DesktopCommandAdmissionOut {
    pub kind: DesktopCommandAdmissionKind,
    pub admitted: bool,
    pub advance_generation: bool,
    pub command_id: String,
    pub generation: i64,
    pub error_code: Option<&'static str>,
    pub error_message: Option<String>,
}

const _: () = assert!(core::mem::size_of::<AccountSlotServerErrorOut>() <= 128);
const _: () = assert!(core::mem::size_of::<AccountRelayUrlValidateOut>() <= 128);
const _: () = assert!(core::mem::size_of::<AttemptFailureMapOut>() <= 128);
const _: () = assert!(core::mem::size_of::<DesktopCommandAdmissionOut>() <= 128);

// -----------------------------------------------------------------------------
// Pure Evaluation Functions
// -----------------------------------------------------------------------------

pub fn eval_account_slot_server_error(
    policy: &CliAndGatewayPolicy<'_>,
    is_json_content_type: bool,
    is_error_envelope: bool,
    raw_server_code: Option<&str>,
    http_status: u16,
) -> Result<AccountSlotServerErrorOut, &'static str> {
    let raw_code = raw_server_code.unwrap_or("");
    let eligible = logic::and3(is_json_content_type, is_error_envelope, logic::not(raw_code.is_empty()));
    let candidate = format!("{raw_code}:{http_status}");
    let matched = mux::mux2(
        eligible,
        lut::lookup_value(policy.slot_error_pairs, &candidate.as_str())?,
        None,
    );
    Ok(AccountSlotServerErrorOut {
        definitive_rejection: matched.is_some(),
        resolved_code: matched,
    })
}

pub fn eval_account_slot_http_action(
    policy: &CliAndGatewayPolicy<'_>,
    stage: &str,
    http_status: u16,
    definitive_rejection: bool,
) -> Result<&'static str, &'static str> {
    let uncertain = logic::and(cmp::eq(stage, "slot-write"), logic::not(definitive_rejection));
    let by_status = lut::lookup_value(policy.slot_http_actions, &http_status)?
        .unwrap_or(ACCOUNT_SLOT_FALLBACK_ACTION);
    Ok(mux::mux2(uncertain, ACCOUNT_SLOT_UNCERTAIN_WRITE_ACTION, by_status))
}

pub fn eval_account_http_response_gate(
    policy: &CliAndGatewayPolicy<'_>,
    stage: &str,
    http_status: u16,
    response_ok: bool,
) -> Result<AccountHttpResponseGateAction, &'static str> {
    let is_slot_stage = logic::or(cmp::eq(stage, "slot-read"), cmp::eq(stage, "slot-write"));
    let is_auth_status = logic::or(cmp::eq(http_status, 401), cmp::eq(http_status, 403));
    let is_non_slot_auth = logic::and(logic::not(is_slot_stage), is_auth_status);
    let is_slot_404 = logic::and(is_slot_stage, cmp::eq(http_status, 404));
    decide_rows(
        policy.response_gate_rules,
        [is_non_slot_auth, is_slot_404, response_ok, is_slot_stage],
    )
}

fn parse_relay_url_parts(trimmed: &str) -> Option<(String, bool, bool, String)> {
    let scheme_sep = trimmed.find("://")?;
    let scheme_lower = trimmed[..scheme_sep].to_ascii_lowercase();
    let has_whitespace = trimmed.chars().any(char::is_whitespace);
    let is_http_or_https = logic::or(scheme_lower == "http", scheme_lower == "https");
    let rest = &trimmed[scheme_sep + 3..];
    let hash_pos = rest.find('#');
    let query_pos = rest.find('?');
    let has_no_query_or_hash = logic::and(hash_pos.is_none(), query_pos.is_none());
    let path_end = rest.len();
    let no_qh = &rest[..hash_pos.unwrap_or(path_end).min(query_pos.unwrap_or(path_end))];
    let slash_pos = no_qh.find('/');
    let authority = &no_qh[..slash_pos.unwrap_or(no_qh.len())];
    let path_part = slash_pos.map(|idx| &no_qh[idx..]).unwrap_or("/");
    let normalized_path = mux::mux2_owned(
        path_part.ends_with('/'),
        path_part.to_owned(),
        format!("{path_part}/"),
    );
    let valid_authority = logic::and(logic::not(authority.is_empty()), logic::not(has_whitespace));
    valid_authority.then(|| {
        let normalized_url = format!("{scheme_lower}://{authority}{normalized_path}");
        (scheme_lower, is_http_or_https, has_no_query_or_hash, normalized_url)
    })
}

pub fn eval_account_relay_url_validate(
    policy: &CliAndGatewayPolicy<'_>,
    raw_input: Option<&str>,
) -> Result<AccountRelayUrlValidateOut, &'static str> {
    let trimmed = raw_input.unwrap_or("").trim();
    let has_non_empty = logic::not(trimmed.is_empty());
    let parsed = has_non_empty.then(|| parse_relay_url_parts(trimmed)).flatten();
    let (is_parseable, is_http_https, no_qh, normalized_url) = mux::mux_opt_lazy(
        parsed,
        |(_, hh, nq, norm)| (true, hh, nq, norm),
        || (false, false, false, String::new()),
    );
    let (action, error_message) = decide_rows(
        policy.relay_url_rules,
        [has_non_empty, is_parseable, is_http_https, no_qh],
    )?;
    Ok(AccountRelayUrlValidateOut {
        action,
        error_message,
        normalized_url,
    })
}

pub fn eval_attempt_failure_map(
    kind: &str,
    http_status: Option<u16>,
    ws_close_code: Option<u16>,
    timeout_stage: Option<&str>,
    raw_code: Option<&str>,
) -> Result<AttemptFailureMapOut, &'static str> {
    let http_code = mux::mux2(
        logic::or(cmp::eq(http_status, Some(401)), cmp::eq(http_status, Some(403))),
        "auth_failed",
        mux::mux2(http_status.is_none(), "unknown_failure", "service_error"),
    );
    let ws_code = mux::mux2(cmp::eq(ws_close_code, Some(4001)), "auth_failed", "socket_closed");
    let to_code = mux::mux2(cmp::eq(timeout_stage, Some("mux")), "handshake_timeout", "timeout");
    let fixed = lut::lookup_value(ATTEMPT_FAILURE_FIXED_CODES, &kind)?;
    let code = mux::mux2(
        cmp::eq(kind, "http"),
        http_code,
        mux::mux2(
            cmp::eq(kind, "ws-close"),
            ws_code,
            mux::mux2(cmp::eq(kind, "timeout"), to_code, fixed.unwrap_or("unknown_failure")),
        ),
    );
    let keep_server_code = logic::or(cmp::eq(kind, "rtc-rejection"), cmp::eq(kind, "mux-rejection"));
    let server_code = logic::and(keep_server_code, raw_code.is_some())
        .then(|| raw_code.unwrap_or("").to_owned());
    Ok(AttemptFailureMapOut { code, server_code })
}

pub fn eval_target_response_settle(
    policy: &CliAndGatewayPolicy<'_>,
    request_kind: &str,
    message_type: &str,
    snapshot_status: Option<&str>,
    expected_stable_id: Option<&str>,
    actual_stable_id: Option<&str>,
    expected_backend: Option<&str>,
    actual_backend: Option<&str>,
) -> Result<TargetResponseSettlementAction, &'static str> {
    let is_server_error = cmp::eq(message_type, "error");
    let is_catalog_kind = CATALOG_REQUEST_KINDS.iter().any(|k| cmp::eq(*k, request_kind));
    let is_catalog_sessions = logic::and(is_catalog_kind, cmp::eq(message_type, "sessions"));
    let is_snapshot = logic::and(
        cmp::eq(request_kind, "snapshot"),
        cmp::eq(message_type, "terminal-snapshot-result"),
    );
    let is_available = logic::and(is_snapshot, cmp::eq(snapshot_status, Some("available")));
    let id_or_backend_mismatch = logic::or(
        cmp::ne(actual_stable_id, expected_stable_id),
        cmp::ne(actual_backend, expected_backend),
    );
    let is_snapshot_mismatch = logic::and(is_available, id_or_backend_mismatch);
    let is_valid_snapshot = logic::and(is_snapshot, logic::not(is_snapshot_mismatch));
    decide_rows(
        policy.target_response_rules,
        [is_server_error, is_catalog_sessions, is_snapshot_mismatch, is_valid_snapshot],
    )
}

pub fn eval_mux_ready_admission(
    policy: &CliAndGatewayPolicy<'_>,
    attempt_id: &str,
    current_attempt_id: Option<&str>,
    ready_committed: bool,
    state: &str,
    hello_send_in_flight: bool,
    expected_daemon_host_id: &str,
    actual_daemon_host_id: Option<&str>,
) -> Result<MuxReadyAdmissionAction, &'static str> {
    let state_ok = logic::or(
        cmp::eq(state, "awaiting-mux-ready"),
        logic::and(hello_send_in_flight, cmp::eq(state, "mux-hello")),
    );
    let expected_attempt = logic::and3(
        cmp::eq(current_attempt_id, Some(attempt_id)),
        logic::not(ready_committed),
        state_ok,
    );
    let host_ok = logic::or(
        actual_daemon_host_id.is_none(),
        cmp::eq(actual_daemon_host_id, Some(expected_daemon_host_id)),
    );
    decide_rows(policy.mux_ready_rules, [expected_attempt, host_ok])
}

pub fn eval_channel_opened_admission(
    policy: &CliAndGatewayPolicy<'_>,
    has_pending_open: bool,
    expected_session_name: Option<&str>,
    expected_stable_id: Option<&str>,
    actual_session_name: &str,
    actual_stable_id: Option<&str>,
) -> Result<ChannelOpenedAdmissionAction, &'static str> {
    let identity_matches = logic::and3(
        has_pending_open,
        cmp::eq(actual_stable_id, expected_stable_id),
        cmp::eq(Some(actual_session_name), expected_session_name),
    );
    decide_rows(policy.channel_opened_rules, [has_pending_open, identity_matches])
}

pub fn eval_mux_error_disposition(
    policy: &CliAndGatewayPolicy<'_>,
    has_pending_channel_open_for_id: bool,
    state: &str,
) -> Result<MuxErrorDispositionAction, &'static str> {
    decide_rows(
        policy.mux_error_rules,
        [has_pending_channel_open_for_id, cmp::eq(state, "ready")],
    )
}

pub fn eval_exec_session_select(
    policy: &CliAndGatewayPolicy<'_>,
    target_kind: ExecTargetKind,
    explicit_match_count: u32,
    has_bound_exact_match: bool,
    bound_name_match_count: u32,
    session_count: u32,
    has_main_session: bool,
) -> Result<ExecSessionSelectAction, &'static str> {
    decide_rows(
        policy.exec_select_rules,
        [
            cmp::eq(target_kind, ExecTargetKind::ExplicitSession),
            cmp::eq(target_kind, ExecTargetKind::BoundSlot),
            cmp::eq(explicit_match_count, 1),
            cmp::gt(explicit_match_count, 1),
            has_bound_exact_match,
            cmp::eq(bound_name_match_count, 1),
            cmp::gt(bound_name_match_count, 1),
            cmp::eq(session_count, 0),
            cmp::eq(session_count, 1),
            has_main_session,
        ],
    )
}

pub fn eval_desktop_command_wire_valid(
    has_object: bool,
    command_type: Option<&str>,
    command_id: Option<&str>,
    correlation_id: Option<&str>,
    generation_is_number: bool,
) -> bool {
    let nonempty = |s: Option<&str>| s.map(|v| logic::not(v.trim().is_empty())).unwrap_or(false);
    logic::and(
        logic::and3(has_object, nonempty(command_type), nonempty(command_id)),
        logic::and(nonempty(correlation_id), generation_is_number),
    )
}

pub fn eval_desktop_result_wire_valid(
    has_object: bool,
    has_string_command_id: bool,
    generation_is_safe_nonneg_int: bool,
    has_outcome_object: bool,
    has_bool_ok: bool,
) -> bool {
    logic::and(
        logic::and3(has_object, has_string_command_id, generation_is_safe_nonneg_int),
        logic::and(has_outcome_object, has_bool_ok),
    )
}

pub fn eval_desktop_command_admission(
    policy: &CliAndGatewayPolicy<'_>,
    wire_valid: bool,
    command_type: &str,
    command_id: &str,
    generation: i64,
    generation_is_safe_int: bool,
    current_generation: i64,
    has_executor: bool,
) -> Result<DesktopCommandAdmissionOut, &'static str> {
    let gen_ok = logic::and3(
        generation_is_safe_int,
        generation >= 1,
        generation <= JS_MAX_SAFE_INTEGER,
    );
    let not_stale = generation >= current_generation;
    let kind = decide_rows(
        policy.gateway_admission_rules,
        [wire_valid, gen_ok, not_stale, has_executor],
    )?;
    let is_invalid_cmd = cmp::eq(kind, DesktopCommandAdmissionKind::RejectInvalidCommand);
    let is_invalid_gen = cmp::eq(kind, DesktopCommandAdmissionKind::RejectInvalidGeneration);
    let is_stale = cmp::eq(kind, DesktopCommandAdmissionKind::RejectStaleGeneration);
    let is_unknown = cmp::eq(kind, DesktopCommandAdmissionKind::RejectUnknownCommand);
    let admitted = cmp::eq(kind, DesktopCommandAdmissionKind::Admit);
    let advance_generation = logic::or(is_unknown, admitted);
    let error_code = mux::mux2(
        is_invalid_cmd,
        Some("INVALID_COMMAND"),
        mux::mux2(
            is_invalid_gen,
            Some("INVALID_GENERATION"),
            mux::mux2(
                is_stale,
                Some("STALE_GENERATION"),
                mux::mux2(is_unknown, Some("UNKNOWN_COMMAND"), None),
            ),
        ),
    );
    let error_message = mux::mux2_owned(
        is_invalid_cmd,
        Some("commandType, commandId, correlationId, and generation are required".to_owned()),
        mux::mux2_owned(
            is_invalid_gen,
            Some("generation must be a positive integer".to_owned()),
            mux::mux2_owned(
                is_stale,
                Some(format!("stale generation {generation} < current {current_generation}")),
                mux::mux2_owned(
                    is_unknown,
                    Some(format!("unknown command: {command_type}")),
                    None,
                ),
            ),
        ),
    );
    Ok(DesktopCommandAdmissionOut {
        kind,
        admitted,
        advance_generation,
        command_id: mux::mux2_owned(is_invalid_cmd, String::new(), command_id.to_owned()),
        generation: mux::mux2(is_invalid_cmd, 0, generation),
        error_code,
        error_message,
    })
}

pub fn eval_desktop_gateway_error_code(
    is_gateway_error: bool,
    gateway_code: Option<&str>,
) -> String {
    let valid_code = gateway_code.filter(|c| logic::not(c.trim().is_empty()));
    mux::mux2_owned(
        logic::and(is_gateway_error, valid_code.is_some()),
        valid_code.unwrap_or("EXECUTION_ERROR").to_owned(),
        "EXECUTION_ERROR".to_owned(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_client_error_action_gate_and_url_match_ts() {
        let p = &DEFAULT_CLI_AND_GATEWAY_POLICY;
        let err = eval_account_slot_server_error(p, true, true, Some("auth_invalid"), 401).unwrap();
        assert_eq!(err, AccountSlotServerErrorOut { definitive_rejection: true, resolved_code: Some("auth_invalid") });
        let miss = eval_account_slot_server_error(p, true, true, Some("auth_invalid"), 500).unwrap();
        assert!(!miss.definitive_rejection && miss.resolved_code.is_none());

        assert_eq!(eval_account_slot_http_action(p, "slot-write", 503, false).unwrap(), ACCOUNT_SLOT_UNCERTAIN_WRITE_ACTION);
        assert_eq!(eval_account_slot_http_action(p, "slot-read", 401, true).unwrap(), "请运行 zterm login。");

        assert_eq!(eval_account_http_response_gate(p, "login", 401, false).unwrap(), AccountHttpResponseGateAction::ThrowAuthInvalid);
        assert_eq!(eval_account_http_response_gate(p, "slot-read", 404, false).unwrap(), AccountHttpResponseGateAction::ThrowCloudSyncUnsupported);
        assert_eq!(eval_account_http_response_gate(p, "slot-write", 409, false).unwrap(), AccountHttpResponseGateAction::InspectSlotHttpError);
        assert_eq!(eval_account_http_response_gate(p, "login", 500, false).unwrap(), AccountHttpResponseGateAction::ThrowGenericHttpFailure);
        assert_eq!(eval_account_http_response_gate(p, "login", 200, true).unwrap(), AccountHttpResponseGateAction::ParseJsonPayload);

        let ok_url = eval_account_relay_url_validate(p, Some("https://relay.example.com:8443/api")).unwrap();
        assert_eq!(ok_url.action, AccountRelayUrlValidateAction::AcceptNormalizedUrl);
        assert_eq!(ok_url.normalized_url, "https://relay.example.com:8443/api/");
        assert_eq!(eval_account_relay_url_validate(p, Some("  ")).unwrap().action, AccountRelayUrlValidateAction::RejectMissingUrl);
        assert_eq!(eval_account_relay_url_validate(p, Some("ftp://a.example")).unwrap().action, AccountRelayUrlValidateAction::RejectUnsupportedProtocol);
        assert_eq!(eval_account_relay_url_validate(p, Some("https://a.example/?x=1")).unwrap().action, AccountRelayUrlValidateAction::RejectQueryOrHash);
        assert_eq!(eval_account_relay_url_validate(p, Some("not-a-url")).unwrap().action, AccountRelayUrlValidateAction::RejectMalformedUrl);
    }

    #[test]
    fn connection_chips_and_exec_session_select_match_tables() {
        let p = &DEFAULT_CLI_AND_GATEWAY_POLICY;
        assert_eq!(eval_attempt_failure_map("http", Some(403), None, None, None).unwrap().code, "auth_failed");
        assert_eq!(eval_attempt_failure_map("http", None, None, None, None).unwrap().code, "unknown_failure");
        assert_eq!(eval_attempt_failure_map("ws-close", None, Some(4001), None, None).unwrap().code, "auth_failed");
        assert_eq!(eval_attempt_failure_map("timeout", None, None, Some("mux"), None).unwrap().code, "handshake_timeout");
        let rej = eval_attempt_failure_map("mux-rejection", None, None, None, Some("DENIED")).unwrap();
        assert_eq!((rej.code, rej.server_code.as_deref()), ("service_error", Some("DENIED")));

        assert_eq!(
            eval_target_response_settle(p, "snapshot", "terminal-snapshot-result", Some("available"), Some("s1"), Some("s2"), Some("tmux"), Some("tmux")).unwrap(),
            TargetResponseSettlementAction::RejectSnapshotIdentityMismatch
        );
        assert_eq!(
            eval_target_response_settle(p, "list-sessions", "sessions", None, None, None, None, None).unwrap(),
            TargetResponseSettlementAction::ResolveCatalogSessions
        );
        assert_eq!(
            eval_mux_ready_admission(p, "a1", Some("a1"), false, "mux-hello", true, "host-1", None).unwrap(),
            MuxReadyAdmissionAction::ConfirmAndCommitReady
        );
        assert_eq!(
            eval_mux_ready_admission(p, "a1", Some("a1"), false, "awaiting-mux-ready", false, "host-1", Some("host-2")).unwrap(),
            MuxReadyAdmissionAction::FailDaemonBindingMismatch
        );
        assert_eq!(
            eval_channel_opened_admission(p, true, Some("main"), Some("id1"), "main", Some("id1")).unwrap(),
            ChannelOpenedAdmissionAction::AdmitOpenedChannel
        );
        assert_eq!(
            eval_mux_error_disposition(p, false, "ready").unwrap(),
            MuxErrorDispositionAction::FailReadyConnection
        );

        assert_eq!(eval_exec_session_select(p, ExecTargetKind::ExplicitSession, 1, false, 0, 2, true).unwrap(), ExecSessionSelectAction::UseMatchedExplicit);
        assert_eq!(eval_exec_session_select(p, ExecTargetKind::BoundSlot, 0, false, 1, 2, false).unwrap(), ExecSessionSelectAction::RebindBoundByName);
        assert_eq!(eval_exec_session_select(p, ExecTargetKind::DeviceDefault, 0, false, 0, 0, false).unwrap(), ExecSessionSelectAction::CreateMain);
        assert_eq!(eval_exec_session_select(p, ExecTargetKind::DeviceDefault, 0, false, 0, 3, false).unwrap(), ExecSessionSelectAction::RejectMultipleAmbiguous);
    }

    #[test]
    fn desktop_gateway_wire_and_command_admission_match_ts() {
        let p = &DEFAULT_CLI_AND_GATEWAY_POLICY;
        assert!(eval_desktop_command_wire_valid(true, Some("desktop.listSessions"), Some("c1"), Some("r1"), true));
        assert!(!eval_desktop_command_wire_valid(true, Some("  "), Some("c1"), Some("r1"), true));
        assert!(eval_desktop_result_wire_valid(true, true, true, true, true));

        let bad_gen = eval_desktop_command_admission(p, true, "x", "c1", 0, true, 1, true).unwrap();
        assert_eq!((bad_gen.kind, bad_gen.error_code), (DesktopCommandAdmissionKind::RejectInvalidGeneration, Some("INVALID_GENERATION")));
        assert!(!bad_gen.advance_generation);

        let stale = eval_desktop_command_admission(p, true, "x", "c1", 2, true, 5, true).unwrap();
        assert_eq!((stale.kind, stale.error_code), (DesktopCommandAdmissionKind::RejectStaleGeneration, Some("STALE_GENERATION")));
        assert_eq!(stale.error_message.as_deref(), Some("stale generation 2 < current 5"));

        let unknown = eval_desktop_command_admission(p, true, "desktop.nope", "c2", 5, true, 5, false).unwrap();
        assert_eq!((unknown.kind, unknown.advance_generation, unknown.error_code), (DesktopCommandAdmissionKind::RejectUnknownCommand, true, Some("UNKNOWN_COMMAND")));

        let ok = eval_desktop_command_admission(p, true, "desktop.listDir", "c3", 6, true, 5, true).unwrap();
        assert!(ok.admitted && ok.advance_generation && ok.error_code.is_none());

        assert_eq!(eval_desktop_gateway_error_code(true, Some("CUSTOM")), "CUSTOM");
        assert_eq!(eval_desktop_gateway_error_code(false, Some("CUSTOM")), "EXECUTION_ERROR");
    }

    #[test]
    fn table_swap_mutates_exec_and_gateway_policies() {
        const ALT_EXEC: &[FlagRow<ExecSessionSelectAction, 10>] = &[
            FlagRow { when: [ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY, ANY], out: ExecSessionSelectAction::CreateMain },
        ];
        const ALT_GATEWAY: &[FlagRow<DesktopCommandAdmissionKind, 4>] = &[
            FlagRow { when: [ANY, ANY, ANY, ANY], out: DesktopCommandAdmissionKind::RejectUnknownCommand },
        ];
        let alt = CliAndGatewayPolicy {
            exec_select_rules: ALT_EXEC,
            gateway_admission_rules: ALT_GATEWAY,
            ..DEFAULT_CLI_AND_GATEWAY_POLICY
        };
        assert_eq!(
            eval_exec_session_select(&alt, ExecTargetKind::ExplicitSession, 1, false, 0, 1, true).unwrap(),
            ExecSessionSelectAction::CreateMain
        );
        assert_eq!(
            eval_desktop_command_admission(&alt, true, "x", "c1", 10, true, 1, true).unwrap().kind,
            DesktopCommandAdmissionKind::RejectUnknownCommand
        );
    }
}
