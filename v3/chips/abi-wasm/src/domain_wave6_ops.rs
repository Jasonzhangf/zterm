//! Cold-path JSON dispatch handlers for Wave A6 cross-platform ops (`61..=63`):
//! `cli_policy_eval`, `desktop_gateway_policy_eval`, and `ios_win_policy_eval`.

use serde::{Deserialize, Serialize};
use zterm_v3_l1_transport_mux::{
    eval_account_http_response_gate, eval_account_relay_url_validate,
    eval_account_slot_http_action, eval_account_slot_server_error, eval_attempt_failure_map,
    eval_channel_opened_admission, eval_desktop_command_admission, eval_desktop_command_wire_valid,
    eval_desktop_gateway_error_code, eval_desktop_result_wire_valid, eval_exec_session_select,
    eval_mux_error_disposition, eval_mux_ready_admission, eval_target_response_settle,
    AccountHttpResponseGateAction, AccountRelayUrlValidateAction, ChannelOpenedAdmissionAction,
    DesktopCommandAdmissionKind, ExecSessionSelectAction, ExecTargetKind,
    MuxErrorDispositionAction, MuxReadyAdmissionAction, TargetResponseSettlementAction,
    DEFAULT_CLI_AND_GATEWAY_POLICY,
};
use zterm_v3_l1_workspace_projection::{
    admit_native_bridges, check_host_generation, find_forbidden_control_key,
    is_device_lifecycle_signal, is_host_lifecycle_signal, is_supported_workspace_schema_version,
    project_app_state_change, project_permission_status, resolve_hydrated_pane_ids,
    select_active_tab_id, validate_adapter_subscribe, validate_host_command, validate_host_event,
    validate_host_snapshot, validate_leaf_node, validate_permission_kind,
    validate_permission_state, validate_split_node, validate_terminal_target,
    validate_workspace_tab, AdapterSubscribeVerdict, AppStateSignal, BridgeAdmissionVerdict,
    HostCommandAdmission, HostCommandCheckIn, HostEventAdmission, HostEventCheckIn,
    HostGenerationCheckIn, HostGenerationVerdict, HostSnapshotAdmission, PermissionCheckVerdict,
    WorkspaceTabVerdict, DEFAULT_MOBILE_DESKTOP_HOST_POLICY,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_CLI_POLICY_EVAL: u32 = 61;
pub const COLD_OP_DESKTOP_GATEWAY_POLICY_EVAL: u32 = 62;
pub const COLD_OP_IOS_WIN_POLICY_EVAL: u32 = 63;

macro_rules! w6_enum {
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

w6_enum!(WireRespGate <-> AccountHttpResponseGateAction {
    ThrowAuthInvalid, ThrowCloudSyncUnsupported, InspectSlotHttpError,
    ThrowGenericHttpFailure, ParseJsonPayload,
});
w6_enum!(WireRelayUrlAction <-> AccountRelayUrlValidateAction {
    RejectMissingUrl, RejectMalformedUrl, RejectUnsupportedProtocol,
    RejectQueryOrHash, AcceptNormalizedUrl,
});
w6_enum!(WireTargetSettle <-> TargetResponseSettlementAction {
    RejectServerError, ResolveCatalogSessions, RejectSnapshotIdentityMismatch,
    ResolveSnapshotResult, RejectProtocolMismatch,
});
w6_enum!(WireMuxReady <-> MuxReadyAdmissionAction {
    FailUnexpectedMuxReady, FailDaemonBindingMismatch, ConfirmAndCommitReady,
});
w6_enum!(WireChanOpened <-> ChannelOpenedAdmissionAction {
    CloseUnexpectedChannel, RejectIdentityMismatch, AdmitOpenedChannel,
});
w6_enum!(WireMuxErrDisp <-> MuxErrorDispositionAction {
    RejectPendingChannelOpen, FailInitialMuxAttempt, FailReadyConnection,
});
w6_enum!(WireExecTarget <-> ExecTargetKind { ExplicitSession, BoundSlot, DeviceDefault });
w6_enum!(WireExecSelect <-> ExecSessionSelectAction {
    UseMatchedExplicit, RejectExplicitAmbiguous, CreateExplicitSession,
    UseBoundExact, RebindBoundByName, CreateBoundSession,
    CreateMain, UseSingle, UseMain, RejectMultipleAmbiguous,
});
w6_enum!(WireDesktopAdm <-> DesktopCommandAdmissionKind {
    RejectInvalidCommand, RejectInvalidGeneration, RejectStaleGeneration,
    RejectUnknownCommand, Admit,
});
w6_enum!(WireBridgeVerdict <-> BridgeAdmissionVerdict { Admitted, MissingCore, MissingCapabilities });
w6_enum!(WireAdapterVerdict <-> AdapterSubscribeVerdict { Configured, MissingListeners });
w6_enum!(WireAppState <-> AppStateSignal { Invalid, ForegroundResume, BackgroundEntered, LowBattery });
w6_enum!(WireHostCmdAdm <-> HostCommandAdmission {
    Admitted, EmptyCommandType, UnknownCommand, EmptyCommandId,
    EmptyCorrelationId, MissingParams, ControlFieldRejected, InvalidGeneration,
});
w6_enum!(WireHostEvtAdm <-> HostEventAdmission {
    Admitted, EmptyEventType, MissingPayload, ControlFieldRejected,
    InvalidCorrelationId, InvalidGeneration,
});
w6_enum!(WireHostSnapAdm <-> HostSnapshotAdmission {
    Admitted, InvalidRevision, InvalidData, ControlFieldRejected, InvalidGeneration,
});
w6_enum!(WireHostGen <-> HostGenerationVerdict { Accept, StaleGeneration, IdentityMismatch });
w6_enum!(WirePermVerdict <-> PermissionCheckVerdict { Valid, InvalidKind, InvalidState });
w6_enum!(WireWsTabVerdict <-> WorkspaceTabVerdict { Invalid, ValidEmptyTarget, ValidWithTarget });

// --- 61: cli_policy_eval ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum CliPolicyReq {
    #[serde(rename_all = "camelCase")]
    AccountSlotServerError {
        is_json_content_type: bool,
        is_error_envelope: bool,
        #[serde(default)] raw_server_code: Option<String>,
        http_status: u16,
    },
    #[serde(rename_all = "camelCase")]
    AccountSlotHttpAction {
        stage: String,
        http_status: u16,
        definitive_rejection: bool,
    },
    #[serde(rename_all = "camelCase")]
    AccountHttpResponseGate {
        stage: String,
        http_status: u16,
        response_ok: bool,
    },
    #[serde(rename_all = "camelCase")]
    AccountRelayUrlValidate {
        #[serde(default)] raw_input: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    AttemptFailureMap {
        kind: String,
        #[serde(default)] http_status: Option<u16>,
        #[serde(default)] ws_close_code: Option<u16>,
        #[serde(default)] timeout_stage: Option<String>,
        #[serde(default)] raw_code: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TargetResponseSettle {
        request_kind: String,
        message_type: String,
        #[serde(default)] snapshot_status: Option<String>,
        #[serde(default)] expected_stable_id: Option<String>,
        #[serde(default)] actual_stable_id: Option<String>,
        #[serde(default)] expected_backend: Option<String>,
        #[serde(default)] actual_backend: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    MuxReadyAdmission {
        attempt_id: String,
        #[serde(default)] current_attempt_id: Option<String>,
        ready_committed: bool,
        state: String,
        hello_send_in_flight: bool,
        expected_daemon_host_id: String,
        #[serde(default)] actual_daemon_host_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ChannelOpenedAdmission {
        has_pending_open: bool,
        #[serde(default)] expected_session_name: Option<String>,
        #[serde(default)] expected_stable_id: Option<String>,
        actual_session_name: String,
        #[serde(default)] actual_stable_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    MuxErrorDisposition {
        has_pending_channel_open_for_id: bool,
        state: String,
    },
    #[serde(rename_all = "camelCase")]
    ExecSessionSelect {
        target_kind: WireExecTarget,
        explicit_match_count: u32,
        has_bound_exact_match: bool,
        bound_name_match_count: u32,
        session_count: u32,
        has_main_session: bool,
    },
}

// --- 62: desktop_gateway_policy_eval ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum DesktopGatewayReq {
    #[serde(rename_all = "camelCase")]
    CommandWireValid {
        has_object: bool,
        #[serde(default)] command_type: Option<String>,
        #[serde(default)] command_id: Option<String>,
        #[serde(default)] correlation_id: Option<String>,
        generation_is_number: bool,
    },
    #[serde(rename_all = "camelCase")]
    ResultWireValid {
        has_object: bool,
        has_string_command_id: bool,
        generation_is_safe_nonneg_int: bool,
        has_outcome_object: bool,
        has_bool_ok: bool,
    },
    #[serde(rename_all = "camelCase")]
    CommandAdmission {
        wire_valid: bool,
        command_type: String,
        command_id: String,
        generation: i64,
        generation_is_safe_int: bool,
        current_generation: i64,
        has_executor: bool,
    },
    #[serde(rename_all = "camelCase")]
    GatewayErrorCode {
        is_gateway_error: bool,
        #[serde(default)] gateway_code: Option<String>,
    },
}

// --- 63: ios_win_policy_eval ---

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum IosWinReq {
    #[serde(rename_all = "camelCase")]
    AdmitNativeBridges {
        has_bridge: bool,
        has_transport: bool,
        has_lifecycle: bool,
        has_permissions: bool,
        has_ime: bool,
    },
    #[serde(rename_all = "camelCase")]
    ValidateAdapterSubscribe {
        has_on_message: bool,
        has_off_message: bool,
    },
    #[serde(rename_all = "camelCase")]
    IsHostLifecycleSignal { value: String },
    #[serde(rename_all = "camelCase")]
    IsDeviceLifecycleSignal { value: String },
    #[serde(rename_all = "camelCase")]
    ProjectAppStateChange {
        has_state: bool,
        is_active: bool,
        #[serde(default)] battery_level: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    FindForbiddenControlKey { key: String },
    #[serde(rename_all = "camelCase")]
    ValidateHostCommand {
        command_type: String,
        command_id: String,
        correlation_id: String,
        has_params: bool,
        has_control_key: bool,
        generation: i64,
    },
    #[serde(rename_all = "camelCase")]
    ValidateHostEvent {
        event_type: String,
        has_payload: bool,
        has_control_key: bool,
        correlation_id_valid: bool,
        generation: i64,
    },
    #[serde(rename_all = "camelCase")]
    ValidateHostSnapshot {
        revision: i64,
        has_object_data: bool,
        has_control_key: bool,
        generation: i64,
    },
    #[serde(rename_all = "camelCase")]
    CheckHostGeneration {
        current_generation: i64,
        expected_generation: i64,
        incoming_generation: i64,
        command_id_matches: bool,
        require_exact_match: bool,
    },
    #[serde(rename_all = "camelCase")]
    ValidatePermissionKind { kind: String },
    #[serde(rename_all = "camelCase")]
    ValidatePermissionState { state: String },
    #[serde(rename_all = "camelCase")]
    ProjectPermissionStatus { kind: String, state: String },
    #[serde(rename_all = "camelCase")]
    IsSupportedSchemaVersion { version: u64 },
    #[serde(rename_all = "camelCase")]
    ValidateTerminalTarget {
        bridge_host: String,
        bridge_port: f64,
        session_name: String,
    },
    #[serde(rename_all = "camelCase")]
    ValidateWorkspaceTab {
        tab_id: String,
        has_title: bool,
        has_target: bool,
        target_valid: bool,
    },
    #[serde(rename_all = "camelCase")]
    ValidateSplitNode {
        direction: String,
        ratio: f64,
        has_first: bool,
        has_second: bool,
    },
    #[serde(rename_all = "camelCase")]
    ValidateLeafNode {
        pane_id: String,
        tab_count: usize,
        all_tabs_valid: bool,
    },
    #[serde(rename_all = "camelCase")]
    SelectActiveTabId { tab_ids: Vec<String>, requested: String },
    #[serde(rename_all = "camelCase")]
    ResolveHydratedPaneIds {
        leaf_ids: Vec<String>,
        requested_active: String,
        requested_zoomed: String,
    },
}

/// Dispatches Wave A6 cross-platform cold opcodes (`61..=63`).
pub(crate) fn dispatch_wave6_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_CLI_POLICY_EVAL => Some(run_json(req_bytes, |req: CliPolicyReq| match req {
            CliPolicyReq::AccountSlotServerError { is_json_content_type, is_error_envelope, raw_server_code, http_status } => {
                let out = eval_account_slot_server_error(
                    &DEFAULT_CLI_AND_GATEWAY_POLICY, is_json_content_type, is_error_envelope,
                    raw_server_code.as_deref(), http_status,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "definitiveRejection": out.definitive_rejection,
                    "resolvedCode": out.resolved_code,
                }))
            }
            CliPolicyReq::AccountSlotHttpAction { stage, http_status, definitive_rejection } => {
                let action = eval_account_slot_http_action(&DEFAULT_CLI_AND_GATEWAY_POLICY, &stage, http_status, definitive_rejection)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": action }))
            }
            CliPolicyReq::AccountHttpResponseGate { stage, http_status, response_ok } => {
                let action = eval_account_http_response_gate(&DEFAULT_CLI_AND_GATEWAY_POLICY, &stage, http_status, response_ok)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireRespGate::from(action) }))
            }
            CliPolicyReq::AccountRelayUrlValidate { raw_input } => {
                let out = eval_account_relay_url_validate(&DEFAULT_CLI_AND_GATEWAY_POLICY, raw_input.as_deref())
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "action": WireRelayUrlAction::from(out.action),
                    "errorMessage": out.error_message,
                    "normalizedUrl": out.normalized_url,
                }))
            }
            CliPolicyReq::AttemptFailureMap { kind, http_status, ws_close_code, timeout_stage, raw_code } => {
                let out = eval_attempt_failure_map(&kind, http_status, ws_close_code, timeout_stage.as_deref(), raw_code.as_deref())
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "code": out.code, "serverCode": out.server_code }))
            }
            CliPolicyReq::TargetResponseSettle { request_kind, message_type, snapshot_status, expected_stable_id, actual_stable_id, expected_backend, actual_backend } => {
                let action = eval_target_response_settle(
                    &DEFAULT_CLI_AND_GATEWAY_POLICY, &request_kind, &message_type, snapshot_status.as_deref(),
                    expected_stable_id.as_deref(), actual_stable_id.as_deref(),
                    expected_backend.as_deref(), actual_backend.as_deref(),
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireTargetSettle::from(action) }))
            }
            CliPolicyReq::MuxReadyAdmission { attempt_id, current_attempt_id, ready_committed, state, hello_send_in_flight, expected_daemon_host_id, actual_daemon_host_id } => {
                let action = eval_mux_ready_admission(
                    &DEFAULT_CLI_AND_GATEWAY_POLICY, &attempt_id, current_attempt_id.as_deref(),
                    ready_committed, &state, hello_send_in_flight, &expected_daemon_host_id,
                    actual_daemon_host_id.as_deref(),
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireMuxReady::from(action) }))
            }
            CliPolicyReq::ChannelOpenedAdmission { has_pending_open, expected_session_name, expected_stable_id, actual_session_name, actual_stable_id } => {
                let action = eval_channel_opened_admission(
                    &DEFAULT_CLI_AND_GATEWAY_POLICY, has_pending_open, expected_session_name.as_deref(),
                    expected_stable_id.as_deref(), &actual_session_name, actual_stable_id.as_deref(),
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireChanOpened::from(action) }))
            }
            CliPolicyReq::MuxErrorDisposition { has_pending_channel_open_for_id, state } => {
                let action = eval_mux_error_disposition(&DEFAULT_CLI_AND_GATEWAY_POLICY, has_pending_channel_open_for_id, &state)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireMuxErrDisp::from(action) }))
            }
            CliPolicyReq::ExecSessionSelect { target_kind, explicit_match_count, has_bound_exact_match, bound_name_match_count, session_count, has_main_session } => {
                let action = eval_exec_session_select(
                    &DEFAULT_CLI_AND_GATEWAY_POLICY, target_kind.into(), explicit_match_count,
                    has_bound_exact_match, bound_name_match_count, session_count, has_main_session,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "action": WireExecSelect::from(action) }))
            }
        })),
        COLD_OP_DESKTOP_GATEWAY_POLICY_EVAL => Some(run_json(req_bytes, |req: DesktopGatewayReq| match req {
            DesktopGatewayReq::CommandWireValid { has_object, command_type, command_id, correlation_id, generation_is_number } => Ok(serde_json::json!({
                "valid": eval_desktop_command_wire_valid(
                    has_object, command_type.as_deref(), command_id.as_deref(), correlation_id.as_deref(), generation_is_number,
                ),
            })),
            DesktopGatewayReq::ResultWireValid { has_object, has_string_command_id, generation_is_safe_nonneg_int, has_outcome_object, has_bool_ok } => Ok(serde_json::json!({
                "valid": eval_desktop_result_wire_valid(
                    has_object, has_string_command_id, generation_is_safe_nonneg_int, has_outcome_object, has_bool_ok,
                ),
            })),
            DesktopGatewayReq::CommandAdmission { wire_valid, command_type, command_id, generation, generation_is_safe_int, current_generation, has_executor } => {
                let out = eval_desktop_command_admission(
                    &DEFAULT_CLI_AND_GATEWAY_POLICY, wire_valid, &command_type, &command_id,
                    generation, generation_is_safe_int, current_generation, has_executor,
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({
                    "kind": WireDesktopAdm::from(out.kind),
                    "admitted": out.admitted,
                    "advanceGeneration": out.advance_generation,
                    "commandId": out.command_id,
                    "generation": out.generation,
                    "errorCode": out.error_code,
                    "errorMessage": out.error_message,
                }))
            }
            DesktopGatewayReq::GatewayErrorCode { is_gateway_error, gateway_code } => Ok(serde_json::json!({
                "code": eval_desktop_gateway_error_code(is_gateway_error, gateway_code.as_deref()),
            })),
        })),
        COLD_OP_IOS_WIN_POLICY_EVAL => Some(run_json(req_bytes, |req: IosWinReq| match req {
            IosWinReq::AdmitNativeBridges { has_bridge, has_transport, has_lifecycle, has_permissions, has_ime } => {
                let v = admit_native_bridges(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, has_bridge, has_transport, has_lifecycle, has_permissions, has_ime)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WireBridgeVerdict::from(v) }))
            }
            IosWinReq::ValidateAdapterSubscribe { has_on_message, has_off_message } => Ok(serde_json::json!({
                "verdict": WireAdapterVerdict::from(validate_adapter_subscribe(has_on_message, has_off_message)),
            })),
            IosWinReq::IsHostLifecycleSignal { value } => Ok(serde_json::json!({
                "isSignal": is_host_lifecycle_signal(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &value),
            })),
            IosWinReq::IsDeviceLifecycleSignal { value } => Ok(serde_json::json!({
                "isSignal": is_device_lifecycle_signal(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &value),
            })),
            IosWinReq::ProjectAppStateChange { has_state, is_active, battery_level } => {
                let sig = project_app_state_change(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, has_state, is_active, battery_level)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "signal": WireAppState::from(sig) }))
            }
            IosWinReq::FindForbiddenControlKey { key } => Ok(serde_json::json!({
                "forbiddenKey": find_forbidden_control_key(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &key),
            })),
            IosWinReq::ValidateHostCommand { command_type, command_id, correlation_id, has_params, has_control_key, generation } => {
                let v = validate_host_command(
                    &DEFAULT_MOBILE_DESKTOP_HOST_POLICY,
                    HostCommandCheckIn { command_type: &command_type, command_id: &command_id, correlation_id: &correlation_id, has_params, has_control_key, generation },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WireHostCmdAdm::from(v) }))
            }
            IosWinReq::ValidateHostEvent { event_type, has_payload, has_control_key, correlation_id_valid, generation } => {
                let v = validate_host_event(
                    &DEFAULT_MOBILE_DESKTOP_HOST_POLICY,
                    HostEventCheckIn { event_type: &event_type, has_payload, has_control_key, correlation_id_valid, generation },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WireHostEvtAdm::from(v) }))
            }
            IosWinReq::ValidateHostSnapshot { revision, has_object_data, has_control_key, generation } => {
                let v = validate_host_snapshot(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, revision, has_object_data, has_control_key, generation)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WireHostSnapAdm::from(v) }))
            }
            IosWinReq::CheckHostGeneration { current_generation, expected_generation, incoming_generation, command_id_matches, require_exact_match } => {
                let v = check_host_generation(
                    &DEFAULT_MOBILE_DESKTOP_HOST_POLICY,
                    HostGenerationCheckIn { current_generation, expected_generation, incoming_generation, command_id_matches, require_exact_match },
                ).map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WireHostGen::from(v) }))
            }
            IosWinReq::ValidatePermissionKind { kind } => Ok(serde_json::json!({
                "valid": validate_permission_kind(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &kind),
            })),
            IosWinReq::ValidatePermissionState { state } => Ok(serde_json::json!({
                "valid": validate_permission_state(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &state),
            })),
            IosWinReq::ProjectPermissionStatus { kind, state } => {
                let v = project_permission_status(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &kind, &state)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WirePermVerdict::from(v) }))
            }
            IosWinReq::IsSupportedSchemaVersion { version } => Ok(serde_json::json!({
                "supported": is_supported_workspace_schema_version(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, version),
            })),
            IosWinReq::ValidateTerminalTarget { bridge_host, bridge_port, session_name } => {
                let target = validate_terminal_target(&bridge_host, bridge_port, &session_name)
                    .map(|(h, p, s)| serde_json::json!({ "bridgeHost": h, "bridgePort": p, "sessionName": s }));
                Ok(serde_json::json!({ "target": target }))
            }
            IosWinReq::ValidateWorkspaceTab { tab_id, has_title, has_target, target_valid } => {
                let v = validate_workspace_tab(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &tab_id, has_title, has_target, target_valid)
                    .map_err(|_| ERR_BAD_INPUT)?;
                Ok(serde_json::json!({ "verdict": WireWsTabVerdict::from(v) }))
            }
            IosWinReq::ValidateSplitNode { direction, ratio, has_first, has_second } => {
                let node = validate_split_node(&DEFAULT_MOBILE_DESKTOP_HOST_POLICY, &direction, ratio, has_first, has_second)
                    .map(|(d, r)| serde_json::json!({ "direction": d, "ratio": r }));
                Ok(serde_json::json!({ "node": node }))
            }
            IosWinReq::ValidateLeafNode { pane_id, tab_count, all_tabs_valid } => Ok(serde_json::json!({
                "valid": validate_leaf_node(&pane_id, tab_count, all_tabs_valid),
            })),
            IosWinReq::SelectActiveTabId { tab_ids, requested } => {
                let refs: Vec<&str> = tab_ids.iter().map(String::as_str).collect();
                Ok(serde_json::json!({ "tabId": select_active_tab_id(&refs, &requested) }))
            }
            IosWinReq::ResolveHydratedPaneIds { leaf_ids, requested_active, requested_zoomed } => {
                let refs: Vec<&str> = leaf_ids.iter().map(String::as_str).collect();
                let (active, zoomed) = resolve_hydrated_pane_ids(&refs, &requested_active, &requested_zoomed);
                Ok(serde_json::json!({ "activePaneId": active, "zoomedPaneId": zoomed }))
            }
        })),
        _ => None,
    }
}
