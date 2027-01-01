// @chip:circuit-pure
//! Pure L1 domain chips for transport multiplexing, control/data lane routing,
//! typed error separation, generation fencing, ICE candidate ranking, credential
//! domain isolation, 128KiB/64KiB backpressure hysteresis, and retry/dedupe gates.
//!
//! Architectural invariants enforced via tables and L0 chips:
//! - After `mux-hello`, only recognized mux wire lanes are admitted.
//! - `TRANSPORT_CLOSED` stays strictly separate from `TERMINAL_CHANNEL_CLOSED`.
//! - OPEN congestion never triggers reconnect.
//! - `signalToken` (valid only when `signalUrlFromRelay` is true) stays strictly
//!   isolated from `authToken`.
//! - ICE ranking obeys `LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay`.

pub mod cli_and_gateway;
pub mod diagnostics_and_session;
pub mod flow_retry;
pub mod foreground_resume;
pub mod ice_route;
pub mod lifecycle_fsm;
pub mod mux_routing;
pub mod tailscale_probe;
pub mod traversal_helpers;

pub use cli_and_gateway::{
    eval_account_http_response_gate, eval_account_relay_url_validate,
    eval_account_slot_http_action, eval_account_slot_server_error, eval_attempt_failure_map,
    eval_channel_opened_admission, eval_desktop_command_admission, eval_desktop_command_wire_valid,
    eval_desktop_gateway_error_code, eval_desktop_result_wire_valid, eval_exec_session_select,
    eval_mux_error_disposition, eval_mux_ready_admission, eval_target_response_settle,
    AccountHttpResponseGateAction, AccountRelayUrlValidateAction, AccountRelayUrlValidateOut,
    AccountSlotServerErrorOut, AttemptFailureMapOut, ChannelOpenedAdmissionAction,
    CliAndGatewayPolicy, DesktopCommandAdmissionKind, DesktopCommandAdmissionOut,
    ExecSessionSelectAction, ExecTargetKind, MuxErrorDispositionAction, MuxReadyAdmissionAction,
    TargetResponseSettlementAction, ACCOUNT_HTTP_RESPONSE_GATE_RULES,
    ACCOUNT_RELAY_URL_VALIDATE_RULES, ACCOUNT_SLOT_FALLBACK_ACTION,
    ACCOUNT_SLOT_HTTP_ACTION_BY_STATUS, ACCOUNT_SLOT_SERVER_ERROR_PAIRS,
    ACCOUNT_SLOT_UNCERTAIN_WRITE_ACTION, ATTEMPT_FAILURE_FIXED_CODES, CATALOG_REQUEST_KINDS,
    CHANNEL_OPENED_ADMISSION_RULES, CLI_AND_GATEWAY_CHIP_ID, DEFAULT_CLI_AND_GATEWAY_POLICY,
    DESKTOP_COMMAND_ADMISSION_RULES, EXEC_SESSION_SELECT_RULES, JS_MAX_SAFE_INTEGER,
    MUX_ERROR_DISPOSITION_RULES, MUX_READY_ADMISSION_RULES, TARGET_RESPONSE_SETTLE_RULES,
};
pub use diagnostics_and_session::{
    eval_exact_identity_rejection_message, eval_mux_channel_close_disposition,
    eval_mux_channel_control_status_outcome, eval_reconnect_probe_fallback_action,
    eval_relay_offline_cleanup_flags, eval_relay_static_update_response_plan,
    eval_target_mux_channel_failure_plan, eval_target_socket_failure_route,
    extract_diagnostic_candidate_ip, is_diagnostic_ip_literal, normalize_diagnostic_base_url,
    parse_diagnostic_hostname, DiagnosticsSessionPolicy, MuxChannelCloseAction,
    MuxChannelClosePlanOut, MuxChannelControlStatusOutcome, MuxControlStatusPlanOut,
    ReconnectProbeFallbackAction, RelayOfflineCleanupFlags, RelayStaticUpdatePlanOut,
    TargetMuxChannelFailurePlan, TargetMuxChannelFailurePlanOut, TargetSocketFailureRoute,
    DEFAULT_DIAGNOSTICS_SESSION_POLICY, DIAGNOSTICS_AND_SESSION_CHIP_ID,
    MUX_CHANNEL_CLOSE_RULES, MUX_CHANNEL_CONTROL_STATUS_RULES, RECONNECT_PROBE_FALLBACK_RULES,
    TARGET_MUX_CHANNEL_FAILURE_RULES, TARGET_SOCKET_FAILURE_RULES,
};
pub use flow_retry::{
    eval_control_frame_dedupe_retry, eval_transport_send_flow, reconcile_control_ack_ranges,
    ControlRetryIn, ControlRetryOut, FlowAction, TransportSendFlowOut,
    DEFAULT_CONGESTION_ACTION_POLICY, DEFAULT_CONGESTION_ACTION_RULES,
    DEFAULT_CONTROL_RANGE_POLICY, DEFAULT_FLOW_WATERMARK_POLICY, DEFAULT_RETRY_BACKOFF_ROWS,
    DEFAULT_RETRY_DLQ_POLICY, DEFAULT_RETRY_LADDER_POLICY, DEFAULT_TRANSPORT_CONGESTION_TIERS,
    FLOW_RETRY_CHIP_ID, TRANSPORT_HIGH_WATERMARK_BYTES, TRANSPORT_LOW_WATERMARK_BYTES,
};
pub use foreground_resume::{
    format_ws_ready_state_label, format_ws_ready_state_label_with, resolve_phase_label,
    resolve_phase_label_with, step_foreground_resume_telemetry,
    step_foreground_resume_telemetry_with, ForegroundResumeEventIn, ForegroundResumeEventKind,
    ForegroundResumePhase, ForegroundResumePolicy, ForegroundResumeSnapshot,
    ForegroundResumeStepOut, DEFAULT_FOREGROUND_RESUME_POLICY, FOREGROUND_RESUME_CHIP_ID,
    FOREGROUND_RESUME_PHASE_LABELS, FOREGROUND_RESUME_PHASE_RULES, WS_READY_STATE_LABELS,
};
pub use ice_route::{
    select_best_ice_route, IceRouteSelectionOut, IceTier, DEFAULT_ICE_COST_BUCKETS,
    DEFAULT_ICE_SCOPE_POLICY, DEFAULT_ICE_SCORE_POLICY, ICE_ROUTE_CHIP_ID, ICE_TIER_BY_ORDER,
};
pub use lifecycle_fsm::{
    step_transport_lifecycle, transport_enabled_ops, TransportAction, TransportEvent,
    TransportLifecycleIn, TransportLifecycleOut, TransportOp, TransportState,
    DEFAULT_TRANSPORT_FSM_POLICY, DEFAULT_TRANSPORT_LEASE_POLICY, LIFECYCLE_FSM_CHIP_ID,
    TRANSPORT_ENABLED_OPS, TRANSPORT_TRANSITIONS,
};
pub use mux_routing::{
    check_credential_domain_isolation, classify_transport_error, lookup_mux_lane_prefix,
    route_mux_wire_frame, CredentialCheckIn, CredentialCheckOut, CredentialDomain,
    CredentialTargetSurface, ErrorDisposition, MuxFrameRouteOut, MuxWireLane,
    TransportErrorClassIn, TransportErrorClassOut, CREDENTIAL_ISOLATION_RULES,
    DEFAULT_CREDENTIAL_ISOLATION_POLICY, DEFAULT_CREDENTIAL_SCOPE_POLICY,
    DEFAULT_ERROR_DISPOSITION_POLICY, DEFAULT_MUX_PROTOCOL_POLICY, ERROR_DISPOSITION_RULES,
    MUX_FRAME_ROUTES, MUX_ROUTING_CHIP_ID, WIRE_LANE_BY_CODE,
};
pub use tailscale_probe::{
    eval_route_commit_preference, eval_tailscale_liveness_verdict, RouteCommitAction,
    RouteCommitPreferenceIn, RouteCommitPreferenceOut, TailscaleLivenessIn, TailscaleLivenessOut,
    TailscaleProbeAction, TailscaleProbePolicy, DEFAULT_TAILSCALE_PROBE_POLICY,
    ROUTE_COMMIT_PREFERENCE_RULES, TAILSCALE_LIVENESS_RULES, TAILSCALE_LIVENESS_TIMEOUT_MS,
    TAILSCALE_PROBE_CHIP_ID, WEBRTC_PRIORITY_HOLD_MS,
};
pub use traversal_helpers::{
    classify_and_describe_initial_failure, classify_and_describe_initial_failure_with,
    compute_traversal_reconnect_delay, compute_traversal_reconnect_delay_with,
    filter_rtc_direct_ice_candidate, filter_rtc_direct_ice_candidate_with,
    resolve_candidate_timeout_ms, resolve_candidate_timeout_ms_with,
    resolve_rtc_disconnected_grace_ms, resolve_rtc_disconnected_grace_ms_with,
    strip_rtc_direct_sdp, strip_rtc_direct_sdp_with, FailureAction, IceCandidateFilterOut,
    InitialFailureIn, InitialFailureKind, InitialFailureOut, TerminateCategory,
    TraversalCandidateKind, TraversalCandidatePath, TraversalHelpersPolicy,
    ADVANCE_SYSTEM_CODES, ALLOWED_RTC_DIRECT_CANDIDATE_TYPES, CANDIDATE_TIMEOUT_ROWS,
    DEFAULT_TRAVERSAL_HELPERS_POLICY, FAILURE_ACTION_NAMES, INITIAL_FAILURE_DYNAMIC_RULES,
    PROTOCOL_CLOSE_CODES, RECONNECT_BASE_DELAY_MS, RECONNECT_MAX_DELAY_MS,
    RTC_DIRECT_CANDIDATE_TIMEOUT_MS, RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS,
    RTC_DIRECT_OPEN_STABILITY_MS, RTC_DISCONNECTED_GRACE_MS,
    RTC_DISCONNECTED_NO_SIGNAL_GRACE_MS, RTC_DISCONNECTED_GRACE_ROWS,
    RTC_RELAY_CANDIDATE_TIMEOUT_MS, TAILSCALE_WS_CANDIDATE_TIMEOUT_MS, TERMINATE_CATEGORY_NAMES,
    TRAVERSAL_HELPERS_CHIP_ID, WS_CANDIDATE_TIMEOUT_MS,
};
