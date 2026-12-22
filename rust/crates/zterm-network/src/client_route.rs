// @chip:circuit-pure
//! Client-side zero-IO, zero-branch connection route FSM, ICE policy projection,
//! path label classification, candidate ranking, and media stall recovery circuits.
//!
//! Single authoritative source shared by native Rust and the synchronous `wasm32`
//! binding consumed by `@zterm/shared` across Mac, Android, HarmonyOS, Windows, and Web.

use crate::route_fsm::{NetworkRoutePathKind, NetworkRouteState, NetworkRouteUserPolicy};
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux, timer};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const DIRECT_MAX_ATTEMPTS_BEFORE_RELAY: u32 = 2;
pub const RELAY_MAX_ATTEMPTS_BEFORE_EXHAUSTED: u32 = 2;
pub const DEGRADED_STREAK_CONFIRM_THRESHOLD: u32 = 8;
pub const DEGRADED_RTT_FLOOR_MS: f64 = 350.0;
pub const RELAY_RECOVERY_INTERVAL_MS: u64 = 20_000;
pub const RELAY_RECOVERY_FAIL_COOLDOWN_MS: u64 = 60_000;
pub const POST_SWITCH_ROLLBACK_COOLDOWN_MS: u64 = 180_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkRouteFailureCause {
    ControlDrop,
    OfferTimeout,
    IceDirectFailed,
    RelayFailed,
    LinkDegraded,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRouteActivePath {
    pub kind: NetworkRoutePathKind,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_ip: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_ip: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtt_ms: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRoutePathScore {
    pub ewma_rtt_ms: f64,
    pub ewma_loss_pct: f64,
    pub bandwidth_bps: f64,
    pub last_ok_at_ms: u64,
    pub last_fail_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostSwitchGuardState {
    pub previous_path_id: String,
    pub previous_score: f64,
    pub previous_loss_pct: f64,
    pub new_path_id: String,
    pub switched_at_ms: u64,
    pub post_clean_samples: u32,
    pub post_degraded_samples: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRouteMemory {
    pub state: NetworkRouteState,
    pub user_policy: NetworkRouteUserPolicy,
    pub active_path: Option<NetworkRouteActivePath>,
    pub entered_state_at_ms: u64,
    pub attempt_in_phase: u32,
    pub degraded_streak: u32,
    pub last_failure_cause: Option<NetworkRouteFailureCause>,
    #[serde(default)]
    pub path_scores: BTreeMap<String, NetworkRoutePathScore>,
    pub post_switch_guard: Option<PostSwitchGuardState>,
    pub relay_recovery_cooldown_until_ms: u64,
    pub last_transition_reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NetworkRouteOp {
    Start,
    ManualSwitchPolicy,
    AutoFallbackToRelay,
    AutoRecoverToDirect,
    RollbackSwitch,
    Stop,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnabledNetworkRouteOp {
    pub op: NetworkRouteOp,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRouteEvalContext {
    pub now_ms: u64,
    #[serde(default)]
    pub diagnostics_proved_direct_dead: Option<bool>,
    #[serde(default)]
    pub relay_available: Option<bool>,
    #[serde(default)]
    pub host_is_lan: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ClientNetworkRouteEvent {
    UserStart {
        #[serde(default)]
        policy: Option<NetworkRouteUserPolicy>,
    },
    UserStop,
    UserSetPolicy {
        policy: NetworkRouteUserPolicy,
    },
    UserRetry,
    IceConnected {
        path: NetworkRouteActivePath,
    },
    ControlDrop {
        #[serde(default)]
        reason: Option<String>,
    },
    OfferTimeout {
        #[serde(default)]
        reason: Option<String>,
    },
    IceFailed {
        #[serde(default)]
        reason: Option<String>,
    },
    NetworkChanged {
        #[serde(default)]
        reason: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TelemetrySample {
        #[serde(default)]
        rtt_ms: Option<f64>,
        loss_pct: f64,
        bandwidth_bps: f64,
        route_degraded: bool,
        #[serde(default)]
        media_stalled: Option<bool>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IceTransportPolicy {
    All,
    Relay,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRouteTransitionPlan {
    pub from_state: NetworkRouteState,
    pub next_state: NetworkRouteState,
    pub event_type: String,
    pub ice_transport_policy: IceTransportPolicy,
    pub reconnect_control_transport: bool,
    pub restart_stream: bool,
    pub retry_delay_ms: u64,
    pub offer_timeout_ms: u64,
    pub watchdog_timeout_ms: u64,
    pub reason: String,
    pub next_memory: NetworkRouteMemory,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum NetworkRouteTransitionResult {
    Ok { ok: bool, plan: NetworkRouteTransitionPlan },
    Err { ok: bool, reason: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkRouteIcePolicyMode {
    RelayByUserPolicy,
    RelayByAutoFallback,
    AllCandidatesAuto,
    AllCandidatesManualDirect,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientIcePolicyRow {
    pub is_auto_policy: bool,
    #[serde(default)]
    pub is_user_relay_only: Option<bool>,
    #[serde(default)]
    pub is_fallback_relay_state: Option<bool>,
    pub mode: NetworkRouteIcePolicyMode,
    pub ice_transport_policy: IceTransportPolicy,
    pub force_relay_effective_policy: bool,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const CLIENT_ICE_POLICY_RULES: &[ClientIcePolicyRow] = &[
    ClientIcePolicyRow {
        is_auto_policy: false,
        is_user_relay_only: Some(true),
        is_fallback_relay_state: None,
        mode: NetworkRouteIcePolicyMode::RelayByUserPolicy,
        ice_transport_policy: IceTransportPolicy::Relay,
        force_relay_effective_policy: true,
    },
    ClientIcePolicyRow {
        is_auto_policy: false,
        is_user_relay_only: Some(false),
        is_fallback_relay_state: None,
        mode: NetworkRouteIcePolicyMode::AllCandidatesManualDirect,
        ice_transport_policy: IceTransportPolicy::All,
        force_relay_effective_policy: false,
    },
    ClientIcePolicyRow {
        is_auto_policy: true,
        is_user_relay_only: None,
        is_fallback_relay_state: Some(true),
        mode: NetworkRouteIcePolicyMode::RelayByAutoFallback,
        ice_transport_policy: IceTransportPolicy::Relay,
        force_relay_effective_policy: true,
    },
    ClientIcePolicyRow {
        is_auto_policy: true,
        is_user_relay_only: None,
        is_fallback_relay_state: Some(false),
        mode: NetworkRouteIcePolicyMode::AllCandidatesAuto,
        ice_transport_policy: IceTransportPolicy::All,
        force_relay_effective_policy: false,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientIcePolicyInput {
    pub state: NetworkRouteState,
    pub user_policy: NetworkRouteUserPolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientIcePolicyOutput {
    pub mode: NetworkRouteIcePolicyMode,
    pub ice_transport_policy: IceTransportPolicy,
    pub effective_policy: NetworkRouteUserPolicy,
}

#[derive(Debug, Clone, Copy)]
pub struct ClientIcePolicyCold<'a> {
    pub rules: &'a [ClientIcePolicyRow],
}

#[derive(Debug, Clone, Copy)]
pub struct ClientIcePolicyFacts {
    pub user_policy: NetworkRouteUserPolicy,
    pub is_auto_policy: bool,
    pub is_user_relay_only: bool,
    pub is_fallback_relay_state: bool,
}

fn chip_extract_ice_facts(
    _cold: &ClientIcePolicyCold<'_>,
    input: ClientIcePolicyInput,
) -> Result<ClientIcePolicyFacts, String> {
    Ok(ClientIcePolicyFacts {
        user_policy: input.user_policy,
        is_auto_policy: cmp::eq(input.user_policy, NetworkRouteUserPolicy::Auto),
        is_user_relay_only: cmp::eq(input.user_policy, NetworkRouteUserPolicy::RelayOnly),
        is_fallback_relay_state: cmp::eq(input.state, NetworkRouteState::FallbackRelay),
    })
}

fn chip_decide_ice_policy(
    cold: &ClientIcePolicyCold<'_>,
    facts: ClientIcePolicyFacts,
) -> Result<ClientIcePolicyOutput, String> {
    let row = lut::pla_unique(
        cold.rules,
        |r| {
            logic::and3(
                cmp::eq(r.is_auto_policy, facts.is_auto_policy),
                r.is_user_relay_only
                    .is_none_or(|expected| cmp::eq(expected, facts.is_user_relay_only)),
                r.is_fallback_relay_state
                    .is_none_or(|expected| cmp::eq(expected, facts.is_fallback_relay_state)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    Ok(ClientIcePolicyOutput {
        mode: row.mode,
        ice_transport_policy: row.ice_transport_policy,
        effective_policy: mux::mux2(
            row.force_relay_effective_policy,
            NetworkRouteUserPolicy::RelayOnly,
            facts.user_policy,
        ),
    })
}

#[compile_chips(typed)]
pub fn client_ice_policy_chips<'a>()
-> impl CompositeChip<ClientIcePolicyCold<'a>, ClientIcePolicyInput, ClientIcePolicyOutput> {
    StaticChain::bind_chips(
        "net.client_route.ice_policy",
        "client_ice_policy_input",
        "client_ice_policy_output",
        [
            Chip::new(
                "client_extract_ice_facts",
                "client_ice_policy_input",
                "client_ice_policy_facts",
                Effect::Pure,
                chip_extract_ice_facts,
            ),
            Chip::new(
                "client_decide_ice_policy",
                "client_ice_policy_facts",
                "client_ice_policy_output",
                Effect::Pure,
                chip_decide_ice_policy,
            ),
        ],
    )
}

pub fn eval_client_ice_policy(
    input: ClientIcePolicyInput,
    custom_rules: Option<&[ClientIcePolicyRow]>,
) -> Result<ClientIcePolicyOutput, String> {
    let cold = ClientIcePolicyCold {
        rules: custom_rules.unwrap_or(CLIENT_ICE_POLICY_RULES),
    };
    client_ice_policy_chips().run(&cold, input)
}

pub fn derive_client_ice_transport_policy(memory: &NetworkRouteMemory) -> IceTransportPolicy {
    eval_client_ice_policy(
        ClientIcePolicyInput {
            state: memory.state,
            user_policy: memory.user_policy,
        },
        None,
    )
    .map(|o| o.ice_transport_policy)
    .unwrap_or(IceTransportPolicy::All)
}

pub fn derive_client_effective_route_policy(memory: &NetworkRouteMemory) -> NetworkRouteUserPolicy {
    eval_client_ice_policy(
        ClientIcePolicyInput {
            state: memory.state,
            user_policy: memory.user_policy,
        },
        None,
    )
    .map(|o| o.effective_policy)
    .unwrap_or(memory.user_policy)
}

// ---------------------------------------------------------------------------
// 2. Path Label Classification (relay > tailscale > lan > p2p)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientPathClassifyRow {
    pub has_relay_token: bool,
    #[serde(default)]
    pub has_tailscale_token: Option<bool>,
    #[serde(default)]
    pub has_lan_token: Option<bool>,
    pub kind: NetworkRoutePathKind,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const CLIENT_PATH_CLASSIFY_RULES: &[ClientPathClassifyRow] = &[
    ClientPathClassifyRow {
        has_relay_token: true,
        has_tailscale_token: None,
        has_lan_token: None,
        kind: NetworkRoutePathKind::Relay,
    },
    ClientPathClassifyRow {
        has_relay_token: false,
        has_tailscale_token: Some(true),
        has_lan_token: None,
        kind: NetworkRoutePathKind::Tailscale,
    },
    ClientPathClassifyRow {
        has_relay_token: false,
        has_tailscale_token: Some(false),
        has_lan_token: Some(true),
        kind: NetworkRoutePathKind::Lan,
    },
    ClientPathClassifyRow {
        has_relay_token: false,
        has_tailscale_token: Some(false),
        has_lan_token: Some(false),
        kind: NetworkRoutePathKind::P2p,
    },
];

fn contains_ipv4_prefix_range(lower: &str, p0: u8, p1_lo: u8, p1_hi: u8) -> bool {
    let bytes = lower.as_bytes();
    let needle = format!("{p0}.");
    let nbytes = needle.as_bytes();
    bytes
        .windows(nbytes.len())
        .enumerate()
        .any(|(idx, win)| {
            let boundary_ok = mux::mux_opt_lazy(cmp::eq(idx, 0)
                .then_some(true), |value| value, || {
                    bytes
                        .get(idx.saturating_sub(1))
                        .is_some_and(|b| logic::not(b.is_ascii_alphanumeric()))
                });
            let tail = bytes.get(idx.saturating_add(nbytes.len())..).unwrap_or(&[]);
            let dot_pos = tail.iter().position(|&b| cmp::eq(b, b'.'));
            let octet_ok = dot_pos
                .and_then(|pos| {
                    let slice = tail.get(..pos)?;
                    let ok_digits = logic::and(cmp::in_range_incl(pos, 1, 3), slice.iter().all(u8::is_ascii_digit));
                    mux::mux2_lazy(ok_digits, (), |_| Some( std::str::from_utf8(slice).ok().and_then(|s| s.parse::<u8>().ok())), |_| None)
                        .flatten()
                })
                .is_some_and(|oct| cmp::in_range_incl(oct, p1_lo, p1_hi));
            logic::and3(boundary_ok, cmp::eq(win, nbytes), octet_ok)
        })
}

fn contains_lan_ip_prefix(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    let check_prefix = |prefix: &[u8]| {
        bytes.windows(prefix.len()).enumerate().any(|(idx, win)| {
            let boundary_ok = mux::mux_opt_lazy(cmp::eq(idx, 0)
                .then_some(true), |value| value, || {
                    bytes
                        .get(idx.saturating_sub(1))
                        .is_some_and(|b| logic::not(b.is_ascii_alphanumeric()))
                });
            logic::and(boundary_ok, cmp::eq(win, prefix))
        })
    };
    logic::or3(
        check_prefix(b"192.168."),
        check_prefix(b"10."),
        contains_ipv4_prefix_range(lower, 172, 16, 31),
    )
}

#[derive(Debug, Clone, Copy)]
pub struct ClientPathClassifyCold<'a> {
    pub rules: &'a [ClientPathClassifyRow],
}

#[derive(Debug, Clone, Copy)]
pub struct ClientPathTokenFacts {
    pub has_relay_token: bool,
    pub has_tailscale_token: bool,
    pub has_lan_token: bool,
}

fn chip_scan_path_label<'a>(
    _cold: &ClientPathClassifyCold<'_>,
    label: Option<&'a str>,
) -> Result<ClientPathTokenFacts, String> {
    let lower = label.unwrap_or("").to_lowercase();
    Ok(ClientPathTokenFacts {
        has_relay_token: logic::or3(
            lower.contains("relay"),
            lower.contains("turn"),
            lower.contains("中继"),
        ),
        has_tailscale_token: logic::or(
            lower.contains("tailscale"),
            contains_ipv4_prefix_range(&lower, 100, 64, 127),
        ),
        has_lan_token: logic::or3(
            lower.contains("lan"),
            lower.contains("局域网"),
            contains_lan_ip_prefix(&lower),
        ),
    })
}

fn chip_decide_path_kind(
    cold: &ClientPathClassifyCold<'_>,
    facts: ClientPathTokenFacts,
) -> Result<NetworkRoutePathKind, String> {
    lut::pla_unique(
        cold.rules,
        |r| {
            logic::and3(
                cmp::eq(r.has_relay_token, facts.has_relay_token),
                r.has_tailscale_token
                    .is_none_or(|expected| cmp::eq(expected, facts.has_tailscale_token)),
                r.has_lan_token
                    .is_none_or(|expected| cmp::eq(expected, facts.has_lan_token)),
            )
        },
        |r| Ok(r.kind),
    )
    .map_err(str::to_string)
}

#[compile_chips(typed)]
pub fn client_path_classify_chips<'a>()
-> impl CompositeChip<ClientPathClassifyCold<'a>, Option<&'a str>, NetworkRoutePathKind> {
    StaticChain::bind_chips(
        "net.client_route.path_classify",
        "raw_network_path_label",
        "classified_network_path_kind",
        [
            Chip::new(
                "client_scan_path_label",
                "raw_network_path_label",
                "client_path_token_facts",
                Effect::Pure,
                chip_scan_path_label,
            ),
            Chip::new(
                "client_decide_path_kind",
                "client_path_token_facts",
                "classified_network_path_kind",
                Effect::Pure,
                chip_decide_path_kind,
            ),
        ],
    )
}

pub fn classify_client_path_label(
    label: Option<&str>,
    custom_rules: Option<&[ClientPathClassifyRow]>,
) -> Result<NetworkRoutePathKind, String> {
    let cold = ClientPathClassifyCold {
        rules: custom_rules.unwrap_or(CLIENT_PATH_CLASSIFY_RULES),
    };
    client_path_classify_chips().run(&cold, label)
}

// ---------------------------------------------------------------------------
// 3. Enabled Operations Table
// ---------------------------------------------------------------------------

fn state_name(state: NetworkRouteState) -> &'static str {
    [
        "IDLE",
        "PROBING_DIRECT_FIRST",
        "CONNECTED_DIRECT",
        "DEGRADED_OBSERVING",
        "FALLBACK_RELAY",
        "RECOVERY_PROBING",
        "POST_SWITCH_VERIFY",
        "MANUAL_LOCKED",
        "FAILED_EXHAUSTED",
    ][state_idx(state)]
}

fn state_idx(state: NetworkRouteState) -> usize {
    usize::from(cmp::eq(state, NetworkRouteState::ProbingDirectFirst)) * 1
        + usize::from(cmp::eq(state, NetworkRouteState::ConnectedDirect)) * 2
        + usize::from(cmp::eq(state, NetworkRouteState::DegradedObserving)) * 3
        + usize::from(cmp::eq(state, NetworkRouteState::FallbackRelay)) * 4
        + usize::from(cmp::eq(state, NetworkRouteState::RecoveryProbing)) * 5
        + usize::from(cmp::eq(state, NetworkRouteState::PostSwitchVerify)) * 6
        + usize::from(cmp::eq(state, NetworkRouteState::ManualLocked)) * 7
        + usize::from(cmp::eq(state, NetworkRouteState::FailedExhausted)) * 8
}

fn policy_name(policy: NetworkRouteUserPolicy) -> &'static str {
    [
        "auto",
        "direct-only",
        "lan-direct",
        "tailscale",
        "relay-only",
    ][policy_idx(policy)]
}

fn policy_idx(policy: NetworkRouteUserPolicy) -> usize {
    usize::from(cmp::eq(policy, NetworkRouteUserPolicy::DirectOnly)) * 1
        + usize::from(cmp::eq(policy, NetworkRouteUserPolicy::LanDirect)) * 2
        + usize::from(cmp::eq(policy, NetworkRouteUserPolicy::Tailscale)) * 3
        + usize::from(cmp::eq(policy, NetworkRouteUserPolicy::RelayOnly)) * 4
}

fn path_kind_key(kind: NetworkRoutePathKind) -> &'static str {
    ["lan", "p2p", "tailscale", "relay"][path_kind_idx(kind)]
}

fn path_kind_idx(kind: NetworkRoutePathKind) -> usize {
    usize::from(cmp::eq(kind, NetworkRoutePathKind::P2p)) * 1
        + usize::from(cmp::eq(kind, NetworkRoutePathKind::Tailscale)) * 2
        + usize::from(cmp::eq(kind, NetworkRoutePathKind::Relay)) * 3
}

fn event_type_name(event: &ClientNetworkRouteEvent) -> &'static str {
    let flags = [
        matches!(event, ClientNetworkRouteEvent::UserStart { .. }),
        matches!(event, ClientNetworkRouteEvent::UserStop),
        matches!(event, ClientNetworkRouteEvent::UserSetPolicy { .. }),
        matches!(event, ClientNetworkRouteEvent::UserRetry),
        matches!(event, ClientNetworkRouteEvent::IceConnected { .. }),
        matches!(event, ClientNetworkRouteEvent::ControlDrop { .. }),
        matches!(event, ClientNetworkRouteEvent::OfferTimeout { .. }),
        matches!(event, ClientNetworkRouteEvent::IceFailed { .. }),
        matches!(event, ClientNetworkRouteEvent::NetworkChanged { .. }),
        matches!(event, ClientNetworkRouteEvent::TelemetrySample { .. }),
    ];
    let names = [
        "USER_START",
        "USER_STOP",
        "USER_SET_POLICY",
        "USER_RETRY",
        "ICE_CONNECTED",
        "CONTROL_DROP",
        "OFFER_TIMEOUT",
        "ICE_FAILED",
        "NETWORK_CHANGED",
        "TELEMETRY_SAMPLE",
    ];
    flags
        .iter()
        .zip(names.iter())
        .find(|(hit, _)| **hit)
        .map(|(_, name)| *name)
        .unwrap_or("UNKNOWN")
}

pub fn enabled_client_route_operations(
    memory: &NetworkRouteMemory,
    ctx: NetworkRouteEvalContext,
) -> Vec<EnabledNetworkRouteOp> {
    let is_auto = cmp::eq(memory.user_policy, NetworkRouteUserPolicy::Auto);
    let relay_available = cmp::ne(ctx.relay_available, Some(false));
    let diag_dead = cmp::eq(ctx.diagnostics_proved_direct_dead, Some(true));
    let s = memory.state;

    let start_ok = logic::or3(
        cmp::eq(s, NetworkRouteState::Idle),
        cmp::eq(s, NetworkRouteState::FailedExhausted),
        logic::and(
            cmp::eq(s, NetworkRouteState::ManualLocked),
            cmp::is_none(&memory.active_path),
        ),
    );
    let fallback_ok = logic::and3(
        is_auto,
        relay_available,
        logic::or(
            logic::and(
                cmp::eq(s, NetworkRouteState::ProbingDirectFirst),
                cmp::ge(memory.attempt_in_phase, DIRECT_MAX_ATTEMPTS_BEFORE_RELAY),
            ),
            logic::and(
                cmp::eq(s, NetworkRouteState::DegradedObserving),
                cmp::ge(memory.degraded_streak, DEGRADED_STREAK_CONFIRM_THRESHOLD),
            ),
        ),
    );
    let recovery_interval_ok = timer::cooldown_gate(
        ctx.now_ms,
        Some(memory.entered_state_at_ms),
        RELAY_RECOVERY_INTERVAL_MS,
    );
    let recovery_cooldown_ok = cmp::ge(ctx.now_ms, memory.relay_recovery_cooldown_until_ms);
    let recover_ok = logic::and4(
        cmp::eq(s, NetworkRouteState::FallbackRelay),
        is_auto,
        logic::and(recovery_interval_ok, recovery_cooldown_ok),
        logic::not(diag_dead),
    );
    let rollback_ok = logic::and3(
        cmp::eq(s, NetworkRouteState::PostSwitchVerify),
        is_auto,
        cmp::is_some(&memory.post_switch_guard),
    );
    let stop_ok = cmp::ne(s, NetworkRouteState::Idle);

    let fallback_reason = mux::mux2_lazy(
        logic::not(is_auto),
        (),
        |_| "manual policy locked".to_string(),
        |_| {
            mux::mux2_lazy(
                logic::not(relay_available),
                (),
                |_| "relay unavailable".to_string(),
                |_| format!("fallback threshold not met in {}", state_name(s)),
            )
        },
    );
    let recover_reason = mux::mux2_lazy(
        logic::not(is_auto),
        (),
        |_| "manual policy locked".to_string(),
        |_| {
            mux::mux2_lazy(
                cmp::ne(s, NetworkRouteState::FallbackRelay),
                (),
                |_| format!("not in FALLBACK_RELAY ({})", state_name(s)),
                |_| {
                    mux::mux2_lazy(
                        diag_dead,
                        (),
                        |_| "diagnostics proved direct path dead".to_string(),
                        |_| "recovery interval or cooldown active".to_string(),
                    )
                },
            )
        },
    );

    vec![
        EnabledNetworkRouteOp {
            op: NetworkRouteOp::Start,
            enabled: start_ok,
            reason: mux::mux2_lazy(logic::not(start_ok), (), |_| Some( format!("cannot start in state {}", state_name(s))), |_| None),
        },
        EnabledNetworkRouteOp {
            op: NetworkRouteOp::ManualSwitchPolicy,
            enabled: true,
            reason: None,
        },
        EnabledNetworkRouteOp {
            op: NetworkRouteOp::AutoFallbackToRelay,
            enabled: fallback_ok,
            reason: logic::not(fallback_ok).then_some(fallback_reason),
        },
        EnabledNetworkRouteOp {
            op: NetworkRouteOp::AutoRecoverToDirect,
            enabled: recover_ok,
            reason: logic::not(recover_ok).then_some(recover_reason),
        },
        EnabledNetworkRouteOp {
            op: NetworkRouteOp::RollbackSwitch,
            enabled: rollback_ok,
            reason: mux::mux2_lazy(logic::not(rollback_ok), (), |_| Some( format!("rollback only allowed in POST_SWITCH_VERIFY ({})", state_name(s))), |_| None),
        },
        EnabledNetworkRouteOp {
            op: NetworkRouteOp::Stop,
            enabled: stop_ok,
            reason: mux::mux2_lazy(logic::not(stop_ok), (), |_| Some( "already IDLE".to_string()), |_| None),
        },
    ]
}

fn find_enabled_op(ops: &[EnabledNetworkRouteOp], target: NetworkRouteOp) -> (bool, Option<String>) {
    ops.iter()
        .find(|item| cmp::eq(item.op, target))
        .map(|item| (item.enabled, item.reason.clone()))
        .unwrap_or((false, Some("unknown op".to_string())))
}

// ---------------------------------------------------------------------------
// 4. Transition Plan Projection Circuit
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientTransitionOutcomeMode {
    RefusedTransition,
    RelayTransportPlan,
    DirectFirstTransportPlan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransitionPlanRow {
    pub accepted: bool,
    #[serde(default)]
    pub is_relay_transport: Option<bool>,
    pub mode: ClientTransitionOutcomeMode,
    pub default_offer_timeout_ms: u64,
    pub default_watchdog_timeout_ms: u64,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const CLIENT_TRANSITION_PLAN_RULES: &[ClientTransitionPlanRow] = &[
    ClientTransitionPlanRow {
        accepted: false,
        is_relay_transport: None,
        mode: ClientTransitionOutcomeMode::RefusedTransition,
        default_offer_timeout_ms: 0,
        default_watchdog_timeout_ms: 0,
    },
    ClientTransitionPlanRow {
        accepted: true,
        is_relay_transport: Some(true),
        mode: ClientTransitionOutcomeMode::RelayTransportPlan,
        default_offer_timeout_ms: 4_000,
        default_watchdog_timeout_ms: 6_500,
    },
    ClientTransitionPlanRow {
        accepted: true,
        is_relay_transport: Some(false),
        mode: ClientTransitionOutcomeMode::DirectFirstTransportPlan,
        default_offer_timeout_ms: 3_000,
        default_watchdog_timeout_ms: 4_500,
    },
];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransitionAction {
    #[serde(default)]
    pub reconnect_control_transport: Option<bool>,
    #[serde(default)]
    pub restart_stream: Option<bool>,
    #[serde(default)]
    pub retry_delay_ms: Option<u64>,
    #[serde(default)]
    pub offer_timeout_ms: Option<u64>,
    #[serde(default)]
    pub watchdog_timeout_ms: Option<u64>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientTransitionPlanInput {
    pub from_state: NetworkRouteState,
    pub event_type: String,
    pub matched: bool,
    #[serde(default)]
    pub refused_reason: Option<String>,
    pub reduced_memory: NetworkRouteMemory,
    #[serde(default)]
    pub first_action: Option<ClientTransitionAction>,
}

#[derive(Debug, Clone, Copy)]
pub struct ClientTransitionPlanCold<'a> {
    pub plan_rules: &'a [ClientTransitionPlanRow],
    pub ice_rules: &'a [ClientIcePolicyRow],
}

#[derive(Debug, Clone)]
pub struct ClientTransitionPlanFacts {
    pub input: ClientTransitionPlanInput,
    pub accepted: bool,
    pub ice_transport_policy: IceTransportPolicy,
}

fn chip_derive_post_transition_ice(
    cold: &ClientTransitionPlanCold<'_>,
    input: ClientTransitionPlanInput,
) -> Result<ClientTransitionPlanFacts, String> {
    let accepted = logic::and(input.matched, cmp::is_none(&input.refused_reason));
    let ice_transport_policy = mux::mux2_lazy(accepted, (), |_| {
            eval_client_ice_policy(
                ClientIcePolicyInput {
                    state: input.reduced_memory.state,
                    user_policy: input.reduced_memory.user_policy,
                },
                Some(cold.ice_rules),
            )
            .map(|o| o.ice_transport_policy)
            .unwrap_or(IceTransportPolicy::All)
        }, |_| IceTransportPolicy::All);
    Ok(ClientTransitionPlanFacts {
        input,
        accepted,
        ice_transport_policy,
    })
}

fn chip_decide_transition_plan(
    cold: &ClientTransitionPlanCold<'_>,
    facts: ClientTransitionPlanFacts,
) -> Result<NetworkRouteTransitionResult, String> {
    let is_relay = cmp::eq(facts.ice_transport_policy, IceTransportPolicy::Relay);
    let row = lut::pla_unique(
        cold.plan_rules,
        |r| {
            logic::and(
                cmp::eq(r.accepted, facts.accepted),
                r.is_relay_transport
                    .is_none_or(|expected| cmp::eq(expected, is_relay)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;

    let refused = cmp::eq(row.mode, ClientTransitionOutcomeMode::RefusedTransition);
    let default_refusal = format!(
        "event {} refused in state {}",
        facts.input.event_type,
        state_name(facts.input.from_state)
    );
    let action = facts.input.first_action.unwrap_or(ClientTransitionAction {
        reason: format!(
            "{} -> {}",
            state_name(facts.input.from_state),
            state_name(facts.input.reduced_memory.state)
        ),
        ..ClientTransitionAction::default()
    });
    let mut next_memory = facts.input.reduced_memory;
    next_memory.last_transition_reason = Some(action.reason.clone());
    Ok(mux::mux2_lazy(refused, (), |_| NetworkRouteTransitionResult::Err {
            ok: false,
            reason: facts.input.refused_reason.unwrap_or(default_refusal),
        }, |_| NetworkRouteTransitionResult::Ok {
            ok: true,
            plan: NetworkRouteTransitionPlan {
                from_state: facts.input.from_state,
                next_state: next_memory.state,
                event_type: facts.input.event_type,
                ice_transport_policy: facts.ice_transport_policy,
                reconnect_control_transport: action.reconnect_control_transport.unwrap_or(false),
                restart_stream: action.restart_stream.unwrap_or(false),
                retry_delay_ms: action.retry_delay_ms.unwrap_or(0),
                offer_timeout_ms: action.offer_timeout_ms.unwrap_or(row.default_offer_timeout_ms),
                watchdog_timeout_ms: action
                    .watchdog_timeout_ms
                    .unwrap_or(row.default_watchdog_timeout_ms),
                reason: action.reason,
                next_memory,
            },
        }))
}

#[compile_chips(typed)]
pub fn client_transition_plan_chips<'a>()
-> impl CompositeChip<ClientTransitionPlanCold<'a>, ClientTransitionPlanInput, NetworkRouteTransitionResult>
{
    StaticChain::bind_chips(
        "net.client_route.transition",
        "evaluated_fsm_table_outcome",
        "network_route_transition_result",
        [
            Chip::new(
                "client_derive_post_transition_ice",
                "evaluated_fsm_table_outcome",
                "client_transition_plan_facts",
                Effect::Pure,
                chip_derive_post_transition_ice,
            ),
            Chip::new(
                "client_decide_transition_plan",
                "client_transition_plan_facts",
                "network_route_transition_result",
                Effect::Pure,
                chip_decide_transition_plan,
            ),
        ],
    )
}

pub fn project_client_transition_plan(
    input: ClientTransitionPlanInput,
    custom_plan_rules: Option<&[ClientTransitionPlanRow]>,
    custom_ice_rules: Option<&[ClientIcePolicyRow]>,
) -> Result<NetworkRouteTransitionResult, String> {
    let cold = ClientTransitionPlanCold {
        plan_rules: custom_plan_rules.unwrap_or(CLIENT_TRANSITION_PLAN_RULES),
        ice_rules: custom_ice_rules.unwrap_or(CLIENT_ICE_POLICY_RULES),
    };
    client_transition_plan_chips().run(&cold, input)
}

// ---------------------------------------------------------------------------
// 5. Full Ordered Client Route FSM Transition Evaluator (zero-branch)
// ---------------------------------------------------------------------------

fn finite_or(val: Option<f64>, fallback: f64) -> f64 {
    val.filter(|v| v.is_finite()).unwrap_or(fallback)
}

fn update_path_score(
    scores: &BTreeMap<String, NetworkRoutePathScore>,
    kind: NetworkRoutePathKind,
    rtt_ms: Option<f64>,
    loss_pct: Option<f64>,
    bandwidth_bps: Option<f64>,
    ok: bool,
    now_ms: u64,
) -> BTreeMap<String, NetworkRoutePathScore> {
    let key = path_kind_key(kind).to_string();
    let prev = scores.get(&key).copied();
    let rtt = finite_or(rtt_ms, prev.map(|p| p.ewma_rtt_ms).unwrap_or(30.0));
    let loss = finite_or(loss_pct, prev.map(|p| p.ewma_loss_pct).unwrap_or(0.0));
    let bw = finite_or(bandwidth_bps, prev.map(|p| p.bandwidth_bps).unwrap_or(0.0));
    let next = NetworkRoutePathScore {
        ewma_rtt_ms: prev.map(|p| p.ewma_rtt_ms * 0.7 + rtt * 0.3).unwrap_or(rtt),
        ewma_loss_pct: prev
            .map(|p| p.ewma_loss_pct * 0.7 + loss * 0.3)
            .unwrap_or(loss),
        bandwidth_bps: prev
            .map(|p| p.bandwidth_bps * 0.7 + bw * 0.3)
            .unwrap_or(bw),
        last_ok_at_ms: mux::mux2(ok, now_ms, prev.map(|p| p.last_ok_at_ms).unwrap_or(0)),
        last_fail_at_ms: mux::mux2(ok, prev.map(|p| p.last_fail_at_ms).unwrap_or(0), now_ms),
    };
    let mut out = scores.clone();
    out.insert(key, next);
    out
}

fn static_pref_weight(kind: NetworkRoutePathKind) -> f64 {
    [22.0, 18.0, 10.0, 0.0][path_kind_idx(kind)]
}

fn compute_post_switch_live_metrics(
    memory: &NetworkRouteMemory,
    rtt_ms: Option<f64>,
    loss_pct: f64,
    bandwidth_bps: f64,
    route_degraded: bool,
    now_ms: u64,
) -> (BTreeMap<String, NetworkRoutePathScore>, f64, f64) {
    let default_kind = mux::mux2(
        cmp::eq(memory.state, NetworkRouteState::FallbackRelay),
        NetworkRoutePathKind::Relay,
        NetworkRoutePathKind::P2p,
    );
    let active_kind = memory.active_path.as_ref().map(|p| p.kind).unwrap_or(default_kind);
    let next_scores = update_path_score(
        &memory.path_scores,
        active_kind,
        rtt_ms,
        Some(loss_pct),
        Some(bandwidth_bps),
        logic::not(route_degraded),
        now_ms,
    );
    let sample_rtt = rtt_ms.filter(|v| logic::and(v.is_finite(), cmp::ge(*v, 0.0))).map(|v| v.round());
    let sample_bw = bandwidth_bps
        .is_finite()
        .then_some(bandwidth_bps)
        .filter(|v| cmp::gt(*v, 0.0))
        .map(|v| v.round());
    let sample_loss = loss_pct
        .is_finite()
        .then_some(loss_pct)
        .filter(|v| cmp::ge(*v, 0.0))
        .map(|v| (v * 100.0).round() / 100.0);
    let ewma_loss = sample_loss.map(|l| (l * 0.3 * 100.0).round() / 100.0).unwrap_or(0.0);
    let pref_score = static_pref_weight(active_kind);
    let rtt_for_score = sample_rtt.unwrap_or(120.0);
    let rtt_score = (20.0 - rtt_for_score / 12.5).round().clamp(0.0, 20.0);
    let bw_mbps = sample_bw.unwrap_or(6_000_000.0) / 1_000_000.0;
    let bw_score = ((bw_mbps / 25.0) * 35.0).round().clamp(0.0, 35.0);
    let hist_score = 23.0;
    let loss_penalty = (ewma_loss * 4.5).round();
    let score = pref_score + rtt_score + bw_score + hist_score - loss_penalty;
    (next_scores, score, ewma_loss)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PostSwitchVerdictKind {
    Observing,
    Confirmed,
    Rollback,
}

fn eval_post_switch_verdict(
    guard: &PostSwitchGuardState,
    new_score: f64,
    ewma_loss: f64,
) -> (PostSwitchVerdictKind, PostSwitchGuardState) {
    let loss_worse = logic::and(
        cmp::ge(ewma_loss, 5.0),
        cmp::gt(ewma_loss, guard.previous_loss_pct + 2.5),
    );
    let score_worse = cmp::lt(new_score, guard.previous_score - 10.0);
    let worse = logic::or(loss_worse, score_worse);
    let next_degraded = mux::mux2(worse, guard.post_degraded_samples.saturating_add(1), 0);
    let next_clean = mux::mux2(worse, 0, guard.post_clean_samples.saturating_add(1));
    let next_guard = PostSwitchGuardState {
        post_clean_samples: next_clean,
        post_degraded_samples: next_degraded,
        ..guard.clone()
    };
    let verdict = mux::priority_mux(
        [
            (cmp::ge(next_degraded, 2), PostSwitchVerdictKind::Rollback),
            (cmp::ge(next_clean, 3), PostSwitchVerdictKind::Confirmed),
        ],
        PostSwitchVerdictKind::Observing,
    );
    (verdict, next_guard)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClientRouteRuleId {
    StartRefused,
    StartOrRetry,
    StopRefusedIdle,
    StopToIdle,
    SetPolicy,
    IceConnectedManual,
    IceConnectedRecoveryRelay,
    IceConnectedRecoveryDirect,
    IceConnectedAuto,
    ControlDropRefusedIdle,
    ControlDropExhausted,
    ControlDropRetry,
    IceFailedRefusedIdle,
    IceFailedRecoveryFallback,
    IceFailedManualExhausted,
    IceFailedManualRetry,
    IceFailedRelayExhausted,
    IceFailedRelayRetry,
    IceFailedTailscaleImmediate,
    IceFailedAutoFallback,
    IceFailedAutoRetry,
    NetChangedRefusedIdle,
    NetChangedRelayUpgrade,
    NetChangedExhaustedReset,
    NetChangedClearCooldown,
    TelemetryPostSwitchConfirmed,
    TelemetryPostSwitchRollbackRefused,
    TelemetryPostSwitchRollback,
    TelemetryPostSwitchObserving,
    TelemetryRelayRecoverProbe,
    TelemetryRelayKeepAlive,
    TelemetryDirectKeepAlive,
    TelemetryDirectFallback,
    TelemetryDirectDegradedObserving,
    TelemetryDefaultScoreUpdate,
}

#[derive(Debug, Clone, Copy)]
struct ClientRouteTransitionSpec {
    rule_id: ClientRouteRuleId,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
const CLIENT_ROUTE_TRANSITION_RULES: &[ClientRouteTransitionSpec] = &[
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::StartRefused },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::StartOrRetry },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::StopRefusedIdle },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::StopToIdle },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::SetPolicy },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceConnectedManual },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceConnectedRecoveryRelay },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceConnectedRecoveryDirect },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceConnectedAuto },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::ControlDropRefusedIdle },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::ControlDropExhausted },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::ControlDropRetry },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedRefusedIdle },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedRecoveryFallback },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedManualExhausted },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedManualRetry },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedRelayExhausted },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedRelayRetry },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedTailscaleImmediate },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedAutoFallback },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::IceFailedAutoRetry },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::NetChangedRefusedIdle },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::NetChangedRelayUpgrade },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::NetChangedExhaustedReset },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::NetChangedClearCooldown },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryPostSwitchConfirmed },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryPostSwitchRollbackRefused },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryPostSwitchRollback },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryPostSwitchObserving },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryRelayRecoverProbe },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryRelayKeepAlive },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryDirectKeepAlive },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryDirectFallback },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryDirectDegradedObserving },
    ClientRouteTransitionSpec { rule_id: ClientRouteRuleId::TelemetryDefaultScoreUpdate },
];

struct TransitionFacts {
    is_start_or_retry: bool,
    is_stop: bool,
    is_set_policy: bool,
    is_ice_connected: bool,
    is_control_or_timeout: bool,
    is_ice_failed: bool,
    is_net_changed: bool,
    is_telemetry: bool,
    is_idle: bool,
    is_recovery_probing: bool,
    is_fallback_relay: bool,
    is_failed_exhausted: bool,
    is_post_switch_verify: bool,
    is_direct_or_degraded: bool,
    is_connected_direct: bool,
    is_auto: bool,
    start_enabled: bool,
    rollback_enabled: bool,
    auto_fallback_next_attempt: bool,
    auto_fallback_next_degraded: bool,
    ice_connected_relay: bool,
    control_exhausted: bool,
    manual_exhausted: bool,
    relay_exhausted: bool,
    active_is_tailscale: bool,
    has_post_switch_guard: bool,
    ps_confirmed: bool,
    ps_rollback: bool,
    relay_should_recover: bool,
    direct_keep_alive: bool,
}

fn rule_matches(rule: &ClientRouteTransitionSpec, f: &TransitionFacts) -> bool {
    let flags = [
        logic::and(f.is_start_or_retry, logic::not(f.start_enabled)),
        f.is_start_or_retry,
        logic::and(f.is_stop, f.is_idle),
        f.is_stop,
        f.is_set_policy,
        logic::and(f.is_ice_connected, logic::not(f.is_auto)),
        logic::and3(f.is_ice_connected, f.is_recovery_probing, f.ice_connected_relay),
        logic::and(f.is_ice_connected, f.is_recovery_probing),
        f.is_ice_connected,
        logic::and(f.is_control_or_timeout, f.is_idle),
        logic::and(f.is_control_or_timeout, f.control_exhausted),
        f.is_control_or_timeout,
        logic::and(f.is_ice_failed, f.is_idle),
        logic::and(f.is_ice_failed, f.is_recovery_probing),
        logic::and3(f.is_ice_failed, logic::not(f.is_auto), f.manual_exhausted),
        logic::and(f.is_ice_failed, logic::not(f.is_auto)),
        logic::and3(f.is_ice_failed, f.is_fallback_relay, f.relay_exhausted),
        logic::and(f.is_ice_failed, f.is_fallback_relay),
        logic::and4(f.is_ice_failed, f.is_connected_direct, f.is_auto, f.active_is_tailscale),
        logic::and(f.is_ice_failed, f.auto_fallback_next_attempt),
        f.is_ice_failed,
        logic::and(f.is_net_changed, f.is_idle),
        logic::and3(f.is_net_changed, f.is_fallback_relay, f.is_auto),
        logic::and(f.is_net_changed, f.is_failed_exhausted),
        f.is_net_changed,
        logic::and3(f.is_telemetry, f.is_post_switch_verify, f.ps_confirmed),
        logic::and4(
            f.is_telemetry,
            f.is_post_switch_verify,
            f.ps_rollback,
            logic::not(f.rollback_enabled),
        ),
        logic::and3(f.is_telemetry, f.is_post_switch_verify, f.ps_rollback),
        logic::and3(f.is_telemetry, f.is_post_switch_verify, f.has_post_switch_guard),
        logic::and3(f.is_telemetry, f.is_fallback_relay, f.relay_should_recover),
        logic::and(f.is_telemetry, f.is_fallback_relay),
        logic::and3(f.is_telemetry, f.is_direct_or_degraded, f.direct_keep_alive),
        logic::and4(
            f.is_telemetry,
            f.is_direct_or_degraded,
            f.is_auto,
            f.auto_fallback_next_degraded,
        ),
        logic::and3(f.is_telemetry, f.is_direct_or_degraded, f.is_auto),
        f.is_telemetry,
    ];
    flags[rule.rule_id as usize]
}

pub fn evaluate_client_route_transition(
    memory: &NetworkRouteMemory,
    event: &ClientNetworkRouteEvent,
    ctx: NetworkRouteEvalContext,
) -> Result<NetworkRouteTransitionResult, String> {
    let ops = enabled_client_route_operations(memory, ctx);
    let (start_enabled, start_reason) = find_enabled_op(&ops, NetworkRouteOp::Start);
    let (rollback_enabled, rollback_reason) = find_enabled_op(&ops, NetworkRouteOp::RollbackSwitch);
    let (auto_recover_enabled, _) = find_enabled_op(&ops, NetworkRouteOp::AutoRecoverToDirect);

    let mut probe_attempt_mem = memory.clone();
    probe_attempt_mem.state = NetworkRouteState::ProbingDirectFirst;
    probe_attempt_mem.attempt_in_phase = memory.attempt_in_phase.saturating_add(1);
    let (auto_fallback_next_attempt, _) = find_enabled_op(
        &enabled_client_route_operations(&probe_attempt_mem, ctx),
        NetworkRouteOp::AutoFallbackToRelay,
    );

    let mut probe_degraded_mem = memory.clone();
    probe_degraded_mem.state = NetworkRouteState::DegradedObserving;
    probe_degraded_mem.degraded_streak = memory.degraded_streak.saturating_add(1);
    let (auto_fallback_next_degraded, _) = find_enabled_op(
        &enabled_client_route_operations(&probe_degraded_mem, ctx),
        NetworkRouteOp::AutoFallbackToRelay,
    );

    let (ev_policy, ev_path, ev_reason, ev_tel) = (
        event_policy(event),
        event_path(event),
        event_reason(event),
        event_telemetry(event),
    );
    let tel_metrics = ev_tel
        .map(|(rtt_ms, loss_pct, bw, deg, _)| {
            compute_post_switch_live_metrics(memory, rtt_ms, loss_pct, bw, deg, ctx.now_ms)
        })
        .unwrap_or((memory.path_scores.clone(), 0.0, 0.0));
    let ps_outcome = memory
        .post_switch_guard
        .as_ref()
        .zip(ev_tel)
        .map(|(guard, _)| eval_post_switch_verdict(guard, tel_metrics.1, tel_metrics.2));

    let relay_should_recover = ev_tel
        .map(|(_, loss_pct, bw, deg, stalled)| {
            let is_stalled = logic::and(cmp::eq(stalled, true), cmp::le(bw, 0.0));
            let lan_host = logic::or(
                cmp::eq(ctx.host_is_lan, Some(true)),
                memory.path_scores.contains_key("lan"),
            );
            let degraded_with_prior = logic::and(
                logic::or(cmp::ge(loss_pct, 5.0), deg),
                logic::or(
                    memory.path_scores.contains_key("p2p"),
                    memory.path_scores.contains_key("tailscale"),
                ),
            );
            logic::and(auto_recover_enabled, logic::or3(is_stalled, lan_host, degraded_with_prior))
        })
        .unwrap_or(false);

    let direct_keep_alive = ev_tel
        .map(|(rtt_ms, _, bw, deg, stalled)| {
            let high_rtt = rtt_ms.is_some_and(|r| cmp::ge(r, DEGRADED_RTT_FLOOR_MS));
            logic::and3(
                cmp::eq(memory.user_policy, NetworkRouteUserPolicy::Auto),
                logic::not(stalled),
                logic::or3(cmp::gt(bw, 0.0), logic::not(deg), logic::not(high_rtt)),
            )
        })
        .unwrap_or(false);

    let facts = TransitionFacts {
        is_start_or_retry: logic::or(
            matches!(event, ClientNetworkRouteEvent::UserStart { .. }),
            matches!(event, ClientNetworkRouteEvent::UserRetry),
        ),
        is_stop: matches!(event, ClientNetworkRouteEvent::UserStop),
        is_set_policy: matches!(event, ClientNetworkRouteEvent::UserSetPolicy { .. }),
        is_ice_connected: matches!(event, ClientNetworkRouteEvent::IceConnected { .. }),
        is_control_or_timeout: logic::or(
            matches!(event, ClientNetworkRouteEvent::ControlDrop { .. }),
            matches!(event, ClientNetworkRouteEvent::OfferTimeout { .. }),
        ),
        is_ice_failed: matches!(event, ClientNetworkRouteEvent::IceFailed { .. }),
        is_net_changed: matches!(event, ClientNetworkRouteEvent::NetworkChanged { .. }),
        is_telemetry: matches!(event, ClientNetworkRouteEvent::TelemetrySample { .. }),
        is_idle: cmp::eq(memory.state, NetworkRouteState::Idle),
        is_recovery_probing: cmp::eq(memory.state, NetworkRouteState::RecoveryProbing),
        is_fallback_relay: cmp::eq(memory.state, NetworkRouteState::FallbackRelay),
        is_failed_exhausted: cmp::eq(memory.state, NetworkRouteState::FailedExhausted),
        is_post_switch_verify: cmp::eq(memory.state, NetworkRouteState::PostSwitchVerify),
        is_direct_or_degraded: logic::or(
            cmp::eq(memory.state, NetworkRouteState::ConnectedDirect),
            cmp::eq(memory.state, NetworkRouteState::DegradedObserving),
        ),
        is_connected_direct: cmp::eq(memory.state, NetworkRouteState::ConnectedDirect),
        is_auto: cmp::eq(memory.user_policy, NetworkRouteUserPolicy::Auto),
        start_enabled,
        rollback_enabled,
        auto_fallback_next_attempt,
        auto_fallback_next_degraded,
        ice_connected_relay: ev_path.as_ref().is_some_and(|p| cmp::eq(p.kind, NetworkRoutePathKind::Relay)),
        control_exhausted: cmp::gt(
            memory.attempt_in_phase.saturating_add(1),
            DIRECT_MAX_ATTEMPTS_BEFORE_RELAY.saturating_add(2),
        ),
        manual_exhausted: cmp::ge(memory.attempt_in_phase.saturating_add(1), 3),
        relay_exhausted: cmp::ge(
            memory.attempt_in_phase.saturating_add(1),
            RELAY_MAX_ATTEMPTS_BEFORE_EXHAUSTED,
        ),
        active_is_tailscale: memory
            .active_path
            .as_ref()
            .is_some_and(|p| cmp::eq(p.kind, NetworkRoutePathKind::Tailscale)),
        has_post_switch_guard: cmp::is_some(&memory.post_switch_guard),
        ps_confirmed: ps_outcome
            .as_ref()
            .is_some_and(|(v, _)| cmp::eq(*v, PostSwitchVerdictKind::Confirmed)),
        ps_rollback: ps_outcome
            .as_ref()
            .is_some_and(|(v, _)| cmp::eq(*v, PostSwitchVerdictKind::Rollback)),
        relay_should_recover,
        direct_keep_alive,
    };

    let rule_id = lut::pla_ordered(
        CLIENT_ROUTE_TRANSITION_RULES,
        |r| rule_matches(r, &facts),
        |r| Ok(r.rule_id),
    )
    .map_err(str::to_string)?;

    let (refused_reason, reduced_memory, first_action) = apply_rule_id(
        rule_id,
        memory,
        event,
        ctx,
        start_reason,
        rollback_reason,
        ev_policy,
        ev_path,
        ev_reason,
        ev_tel,
        tel_metrics.0,
        tel_metrics.1,
        ps_outcome.map(|(_, g)| g),
    );

    project_client_transition_plan(
        ClientTransitionPlanInput {
            from_state: memory.state,
            event_type: event_type_name(event).to_string(),
            matched: true,
            refused_reason,
            reduced_memory,
            first_action,
        },
        None,
        None,
    )
}

fn event_policy(event: &ClientNetworkRouteEvent) -> Option<NetworkRouteUserPolicy> {
    let start_pol = serde_json::to_value(event)
        .ok()
        .and_then(|v| v.get("policy").cloned())
        .and_then(|p| serde_json::from_value::<NetworkRouteUserPolicy>(p).ok());
    start_pol
}

fn event_path(event: &ClientNetworkRouteEvent) -> Option<NetworkRouteActivePath> {
    serde_json::to_value(event)
        .ok()
        .and_then(|v| v.get("path").cloned())
        .and_then(|p| serde_json::from_value::<NetworkRouteActivePath>(p).ok())
}

fn event_reason(event: &ClientNetworkRouteEvent) -> Option<String> {
    serde_json::to_value(event)
        .ok()
        .and_then(|v| v.get("reason").and_then(|r| r.as_str()).map(str::to_string))
}

fn event_telemetry(event: &ClientNetworkRouteEvent) -> Option<(Option<f64>, f64, f64, bool, bool)> {
    serde_json::to_value(event).ok().and_then(|v| {
        let is_tel = cmp::eq(v.get("type").and_then(|t| t.as_str()), Some("TELEMETRY_SAMPLE"));
        mux::mux2_lazy(is_tel, (), |_| Some( {
            let rtt_ms = v.get("rttMs").and_then(|x| x.as_f64());
            let loss_pct = v.get("lossPct").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let bw = v.get("bandwidthBps").and_then(|x| x.as_f64()).unwrap_or(0.0);
            let deg = v.get("routeDegraded").and_then(|x| x.as_bool()).unwrap_or(false);
            let stalled = v.get("mediaStalled").and_then(|x| x.as_bool()).unwrap_or(false);
            (rtt_ms, loss_pct, bw, deg, stalled)
        }), |_| None)
    })
}

#[allow(clippy::too_many_arguments)]
fn apply_rule_id(
    rule_id: ClientRouteRuleId,
    m: &NetworkRouteMemory,
    event: &ClientNetworkRouteEvent,
    ctx: NetworkRouteEvalContext,
    start_reason: Option<String>,
    rollback_reason: Option<String>,
    ev_policy: Option<NetworkRouteUserPolicy>,
    ev_path: Option<NetworkRouteActivePath>,
    ev_reason: Option<String>,
    ev_tel: Option<(Option<f64>, f64, f64, bool, bool)>,
    tel_scores: BTreeMap<String, NetworkRoutePathScore>,
    live_score: f64,
    next_ps_guard: Option<PostSwitchGuardState>,
) -> (Option<String>, NetworkRouteMemory, Option<ClientTransitionAction>) {
    let handlers: [fn(
        &NetworkRouteMemory,
        &ClientNetworkRouteEvent,
        NetworkRouteEvalContext,
        Option<String>,
        Option<String>,
        Option<NetworkRouteUserPolicy>,
        Option<NetworkRouteActivePath>,
        Option<String>,
        Option<(Option<f64>, f64, f64, bool, bool)>,
        BTreeMap<String, NetworkRoutePathScore>,
        f64,
        Option<PostSwitchGuardState>,
    ) -> (Option<String>, NetworkRouteMemory, Option<ClientTransitionAction>); 35] = [
        // 0: StartRefused
        |m, _, _, start_r, _, _, _, _, _, _, _, _| {
            (Some(start_r.unwrap_or("start disabled".to_string())), m.clone(), None)
        },
        // 1: StartOrRetry
        |m, _, ctx, _, _, ev_pol, _, _, _, _, _, _| {
            let pol = ev_pol.unwrap_or(m.user_policy);
            let next_state = mux::mux2(
                cmp::eq(pol, NetworkRouteUserPolicy::Auto),
                NetworkRouteState::ProbingDirectFirst,
                NetworkRouteState::ManualLocked,
            );
            let next = NetworkRouteMemory {
                state: next_state,
                user_policy: pol,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                last_failure_cause: None,
                post_switch_guard: None,
                ..m.clone()
            };
            let reason = mux::mux2_lazy(
                cmp::eq(next_state, NetworkRouteState::ManualLocked),
                (),
                |_| format!("手动锁定通道 {} 启动建链", policy_name(pol)),
                |_| "自动模式优先局域网/直连建链（icePolicy=all）".to_string(),
            );
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    reason,
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 2: StopRefusedIdle
        |m, _, _, _, _, _, _, _, _, _, _, _| (Some("already IDLE".to_string()), m.clone(), None),
        // 3: StopToIdle
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::Idle,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "用户主动停止串流".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 4: SetPolicy
        |m, _, ctx, _, _, ev_pol, _, _, _, _, _, _| {
            let pol = ev_pol.unwrap_or(m.user_policy);
            let next_state = mux::mux2(
                cmp::eq(m.state, NetworkRouteState::Idle),
                NetworkRouteState::Idle,
                mux::mux2(
                    cmp::eq(pol, NetworkRouteUserPolicy::Auto),
                    NetworkRouteState::ProbingDirectFirst,
                    NetworkRouteState::ManualLocked,
                ),
            );
            let next = NetworkRouteMemory {
                state: next_state,
                user_policy: pol,
                active_path: mux::mux2(cmp::eq(next_state, NetworkRouteState::Idle), true, false)
                    .then_some(None)
                    .unwrap_or(m.active_path.clone()),
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                post_switch_guard: None,
                relay_recovery_cooldown_until_ms: 0,
                ..m.clone()
            };
            let reason = mux::mux2_lazy(
                cmp::eq(pol, NetworkRouteUserPolicy::Auto),
                (),
                |_| "切换为自动选路（优先局域网/直连）".to_string(),
                |_| format!("手动切换为 {}", policy_name(pol)),
            );
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(cmp::ne(next_state, NetworkRouteState::Idle)),
                    reason,
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 5: IceConnectedManual
        |m, _, ctx, _, _, _, ev_path, _, _, _, _, _| {
            let p = ev_path.unwrap();
            let scores = update_path_score(&m.path_scores, p.kind, p.rtt_ms, None, None, true, ctx.now_ms);
            let label = p.label.clone();
            let next = NetworkRouteMemory {
                state: NetworkRouteState::ManualLocked,
                active_path: Some(p),
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: format!("手动模式已连通：{label}"),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 6: IceConnectedRecoveryRelay
        |m, _, ctx, _, _, _, ev_path, _, _, _, _, _| {
            let p = ev_path.unwrap();
            let scores = update_path_score(&m.path_scores, p.kind, p.rtt_ms, None, None, true, ctx.now_ms);
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: Some(p),
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                path_scores: scores,
                post_switch_guard: None,
                relay_recovery_cooldown_until_ms: ctx
                    .now_ms
                    .saturating_add(RELAY_RECOVERY_FAIL_COOLDOWN_MS),
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "回切试探仍落回 Relay，60s 后再试探直连".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 7: IceConnectedRecoveryDirect
        |m, _, ctx, _, _, _, ev_path, _, _, _, _, _| {
            let p = ev_path.unwrap();
            let scores = update_path_score(&m.path_scores, p.kind, p.rtt_ms, None, None, true, ctx.now_ms);
            let label = p.label.clone();
            let next = NetworkRouteMemory {
                state: NetworkRouteState::PostSwitchVerify,
                active_path: Some(p),
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: format!("已回切至 {label}，进入切后质量验证"),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 8: IceConnectedAuto
        |m, _, ctx, _, _, _, ev_path, _, _, _, _, _| {
            let p = ev_path.unwrap();
            let is_relay = cmp::eq(p.kind, NetworkRoutePathKind::Relay);
            let scores = update_path_score(&m.path_scores, p.kind, p.rtt_ms, None, None, true, ctx.now_ms);
            let label = p.label.clone();
            let next_state = mux::mux2(
                is_relay,
                NetworkRouteState::FallbackRelay,
                NetworkRouteState::ConnectedDirect,
            );
            let next = NetworkRouteMemory {
                state: next_state,
                active_path: Some(p),
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                last_failure_cause: None,
                path_scores: scores,
                ..m.clone()
            };
            let reason = mux::mux2_lazy(
                is_relay,
                (),
                |_| format!("已通过 Relay 连通（30s 后将自动试探直连回切）：{label}"),
                |_| format!("已建立直连通道：{label}"),
            );
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason,
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 9: ControlDropRefusedIdle
        |m, _, _, _, _, _, _, _, _, _, _, _| {
            (Some("ignore control drop in IDLE".to_string()), m.clone(), None)
        },
        // 10: ControlDropExhausted
        |m, ev, ctx, _, _, _, _, ev_r, _, _, _, _| {
            let cause = mux::mux2(
                matches!(ev, ClientNetworkRouteEvent::ControlDrop { .. }),
                NetworkRouteFailureCause::ControlDrop,
                NetworkRouteFailureCause::OfferTimeout,
            );
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FailedExhausted,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                last_failure_cause: Some(cause),
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: ev_r.unwrap_or("控制面重连多次无响应".to_string()),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 11: ControlDropRetry
        |m, ev, ctx, _, _, _, _, _, _, _, _, _| {
            let cause = mux::mux2(
                matches!(ev, ClientNetworkRouteEvent::ControlDrop { .. }),
                NetworkRouteFailureCause::ControlDrop,
                NetworkRouteFailureCause::OfferTimeout,
            );
            let next_state = mux::mux2(
                cmp::eq(m.user_policy, NetworkRouteUserPolicy::Auto),
                NetworkRouteState::ProbingDirectFirst,
                NetworkRouteState::ManualLocked,
            );
            let attempt = m.attempt_in_phase.saturating_add(1);
            let next = NetworkRouteMemory {
                state: next_state,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: attempt,
                degraded_streak: 0,
                last_failure_cause: Some(cause),
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reconnect_control_transport: Some(true),
                    restart_stream: Some(true),
                    retry_delay_ms: Some(150),
                    reason: format!("控制面中断/daemon 重启（第 {attempt} 次），重建传输并保持局域网/直连优先"),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 12: IceFailedRefusedIdle
        |m, _, _, _, _, _, _, _, _, _, _, _| {
            (Some("ignore ICE_FAILED in IDLE".to_string()), m.clone(), None)
        },
        // 13: IceFailedRecoveryFallback
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                last_failure_cause: Some(NetworkRouteFailureCause::IceDirectFailed),
                post_switch_guard: None,
                relay_recovery_cooldown_until_ms: ctx
                    .now_ms
                    .saturating_add(RELAY_RECOVERY_FAIL_COOLDOWN_MS),
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    retry_delay_ms: Some(120),
                    reason: "直连回切试探失败，退回 Relay 并冷却 60s".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 14: IceFailedManualExhausted
        |m, _, ctx, _, _, _, _, ev_r, _, _, _, _| {
            let cause = mux::mux2(
                cmp::eq(m.user_policy, NetworkRouteUserPolicy::RelayOnly),
                NetworkRouteFailureCause::RelayFailed,
                NetworkRouteFailureCause::IceDirectFailed,
            );
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FailedExhausted,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                last_failure_cause: Some(cause),
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: mux::mux_opt_lazy(ev_r, |value| value, || {
                        format!("手动锁定模式 {} 建链失败", policy_name(m.user_policy))
                    }),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 15: IceFailedManualRetry
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let cause = mux::mux2(
                cmp::eq(m.user_policy, NetworkRouteUserPolicy::RelayOnly),
                NetworkRouteFailureCause::RelayFailed,
                NetworkRouteFailureCause::IceDirectFailed,
            );
            let attempt = m.attempt_in_phase.saturating_add(1);
            let next = NetworkRouteMemory {
                state: NetworkRouteState::ManualLocked,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: attempt,
                last_failure_cause: Some(cause),
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reconnect_control_transport: Some(cmp::ge(attempt, 1)),
                    restart_stream: Some(true),
                    retry_delay_ms: Some(120),
                    reason: format!("手动模式 {} 重试 #{attempt}", policy_name(m.user_policy)),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 16: IceFailedRelayExhausted
        |m, _, ctx, _, _, _, _, ev_r, _, _, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FailedExhausted,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                last_failure_cause: Some(NetworkRouteFailureCause::RelayFailed),
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: ev_r.unwrap_or("已穷尽直连与 Relay 中继路径".to_string()),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 17: IceFailedRelayRetry
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let attempt = m.attempt_in_phase.saturating_add(1);
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: attempt,
                last_failure_cause: Some(NetworkRouteFailureCause::RelayFailed),
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reconnect_control_transport: Some(true),
                    restart_stream: Some(true),
                    retry_delay_ms: Some(200),
                    reason: format!("Relay 中继重连 #{attempt}"),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 18: IceFailedTailscaleImmediate
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                last_failure_cause: Some(NetworkRouteFailureCause::IceDirectFailed),
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    retry_delay_ms: Some(120),
                    reason: "Tailscale 媒体链路中断，立即切换 Relay 中继（20s 后自动试探回切）".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 19: IceFailedAutoFallback
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                last_failure_cause: Some(NetworkRouteFailureCause::IceDirectFailed),
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    retry_delay_ms: Some(120),
                    reason: format!(
                        "直连路径连续 {DIRECT_MAX_ATTEMPTS_BEFORE_RELAY} 次失败，降级为兜底 Relay（20s 后自动试探回切）"
                    ),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 20: IceFailedAutoRetry
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let attempt = m.attempt_in_phase.saturating_add(1);
            let next = NetworkRouteMemory {
                state: NetworkRouteState::ProbingDirectFirst,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: attempt,
                degraded_streak: 0,
                last_failure_cause: Some(NetworkRouteFailureCause::IceDirectFailed),
                post_switch_guard: None,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reconnect_control_transport: Some(cmp::eq(attempt, 1)),
                    restart_stream: Some(true),
                    retry_delay_ms: Some(120),
                    watchdog_timeout_ms: Some(mux::mux2(cmp::ge(attempt, 2), 6_500, 4_500)),
                    reason: format!("直连/自动路径第 {attempt} 次重试（继续保留局域网与直连候选）"),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 21: NetChangedRefusedIdle
        |m, _, _, _, _, _, _, _, _, _, _, _| {
            (Some("ignore network change in IDLE".to_string()), m.clone(), None)
        },
        // 22: NetChangedRelayUpgrade
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::RecoveryProbing,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                relay_recovery_cooldown_until_ms: 0,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    retry_delay_ms: Some(100),
                    reason: "网络切换，立即试探直连/局域网回切".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 23: NetChangedExhaustedReset
        |m, _, ctx, _, _, _, _, _, _, _, _, _| {
            let next_state = mux::mux2(
                cmp::eq(m.user_policy, NetworkRouteUserPolicy::Auto),
                NetworkRouteState::ProbingDirectFirst,
                NetworkRouteState::ManualLocked,
            );
            let next = NetworkRouteMemory {
                state: next_state,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                relay_recovery_cooldown_until_ms: 0,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reconnect_control_transport: Some(true),
                    restart_stream: Some(true),
                    retry_delay_ms: Some(100),
                    reason: "网络切换，立即重置并重连".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 24: NetChangedClearCooldown
        |m, _, _, _, _, _, _, _, _, _, _, _| {
            let next = NetworkRouteMemory {
                relay_recovery_cooldown_until_ms: 0,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "网络变化已记录，清除回切冷却".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 25: TelemetryPostSwitchConfirmed
        |m, _, ctx, _, _, _, _, _, _, scores, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::ConnectedDirect,
                entered_state_at_ms: ctx.now_ms,
                post_switch_guard: None,
                degraded_streak: 0,
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "切后质量验证通过，稳定运行在直连通道".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 26: TelemetryPostSwitchRollbackRefused
        |m, _, _, _, rb_r, _, _, _, _, _, _, _| {
            (Some(rb_r.unwrap_or("rollback disabled".to_string())), m.clone(), None)
        },
        // 27: TelemetryPostSwitchRollback
        |m, _, ctx, _, _, _, _, _, _, scores, _, _| {
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                post_switch_guard: None,
                path_scores: scores,
                relay_recovery_cooldown_until_ms: ctx
                    .now_ms
                    .saturating_add(POST_SWITCH_ROLLBACK_COOLDOWN_MS),
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    reason: "回切直连后质量更差，自动回滚至 Relay 并冷却 180s".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 28: TelemetryPostSwitchObserving
        |m, _, _, _, _, _, _, _, _, scores, _, next_guard| {
            let next = NetworkRouteMemory {
                post_switch_guard: next_guard.or(m.post_switch_guard.clone()),
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "切后质量观察中".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 29: TelemetryRelayRecoverProbe
        |m, _, ctx, _, _, _, _, _, ev_tel, scores, live_score, _| {
            let (_, loss_pct, bw, _, stalled) = ev_tel.unwrap_or((None, 0.0, 0.0, false, false));
            let next = NetworkRouteMemory {
                state: NetworkRouteState::RecoveryProbing,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                path_scores: scores,
                post_switch_guard: Some(PostSwitchGuardState {
                    previous_path_id: "relay-only".to_string(),
                    previous_score: live_score,
                    previous_loss_pct: loss_pct,
                    new_path_id: "direct".to_string(),
                    switched_at_ms: ctx.now_ms,
                    post_clean_samples: 0,
                    post_degraded_samples: 0,
                }),
                ..m.clone()
            };
            let reason = mux::mux2_lazy(
                cmp::eq(ctx.host_is_lan, Some(true)),
                (),
                |_| "局域网主机停留在 Relay，尝试回切局域网直连".to_string(),
                |_| {
                    mux::mux2_lazy(
                        logic::and(stalled, cmp::le(bw, 0.0)),
                        (),
                        |_| "Relay 媒体停流且已满冷却，尝试回切直连保活".to_string(),
                        |_| "Relay 链路丢包/劣化，尝试回切更优直连路径".to_string(),
                    )
                },
            );
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    reason,
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 30: TelemetryRelayKeepAlive
        |m, _, _, _, _, _, _, _, _, scores, _, _| {
            let next = NetworkRouteMemory {
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "Relay 保活出流中，保持当前链路不主动断流".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 31: TelemetryDirectKeepAlive
        |m, _, _, _, _, _, _, _, ev_tel, scores, _, _| {
            let (_, _, bw, deg, _) = ev_tel.unwrap_or((None, 0.0, 0.0, false, false));
            let next = NetworkRouteMemory {
                state: NetworkRouteState::ConnectedDirect,
                degraded_streak: 0,
                path_scores: scores,
                ..m.clone()
            };
            let reason = mux::mux2_lazy(
                logic::and(deg, cmp::gt(bw, 0.0)),
                (),
                |_| "直连高延迟但仍在出流，保活优先不断流（交由 QoS 降码率保流畅）".to_string(),
                |_| "直连链路健康".to_string(),
            );
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason,
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 32: TelemetryDirectFallback
        |m, _, ctx, _, _, _, _, _, ev_tel, scores, _, _| {
            let (rtt_ms, _, _, _, _) = ev_tel.unwrap_or((None, 0.0, 0.0, false, false));
            let next = NetworkRouteMemory {
                state: NetworkRouteState::FallbackRelay,
                active_path: None,
                entered_state_at_ms: ctx.now_ms,
                attempt_in_phase: 0,
                degraded_streak: 0,
                last_failure_cause: Some(NetworkRouteFailureCause::LinkDegraded),
                post_switch_guard: None,
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    restart_stream: Some(true),
                    reason: format!(
                        "直连持续劣化（{DEGRADED_STREAK_CONFIRM_THRESHOLD} 个样本，RTT {}ms），降级至 Relay",
                        rtt_ms.unwrap_or(0.0).round() as i64
                    ),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 33: TelemetryDirectDegradedObserving
        |m, _, _, _, _, _, _, _, _, scores, _, _| {
            let streak = m.degraded_streak.saturating_add(1);
            let next = NetworkRouteMemory {
                state: NetworkRouteState::DegradedObserving,
                degraded_streak: streak,
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: format!("直连劣化观察中（{streak}/{DEGRADED_STREAK_CONFIRM_THRESHOLD}）"),
                    ..ClientTransitionAction::default()
                }),
            )
        },
        // 34: TelemetryDefaultScoreUpdate
        |m, _, _, _, _, _, _, _, _, scores, _, _| {
            let next = NetworkRouteMemory {
                path_scores: scores,
                ..m.clone()
            };
            (
                None,
                next,
                Some(ClientTransitionAction {
                    reason: "更新链路遥测记忆".to_string(),
                    ..ClientTransitionAction::default()
                }),
            )
        },
    ];

    handlers[rule_id as usize](
        m,
        event,
        ctx,
        start_reason,
        rollback_reason,
        ev_policy,
        ev_path,
        ev_reason,
        ev_tel,
        tel_scores,
        live_score,
        next_ps_guard,
    )
}

// ---------------------------------------------------------------------------
// 6. Candidate Selection & Traversal Ranking Circuits
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CandidateSelectionMode {
    NoAvailableCandidates,
    SingleAvailableCandidate,
    EwmaRankedMultiCandidate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCandidateSelectionRow {
    pub has_available: bool,
    #[serde(default)]
    pub has_multiple_available: Option<bool>,
    pub mode: CandidateSelectionMode,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const CLIENT_CANDIDATE_SELECTION_RULES: &[ClientCandidateSelectionRow] = &[
    ClientCandidateSelectionRow {
        has_available: false,
        has_multiple_available: None,
        mode: CandidateSelectionMode::NoAvailableCandidates,
    },
    ClientCandidateSelectionRow {
        has_available: true,
        has_multiple_available: Some(false),
        mode: CandidateSelectionMode::SingleAvailableCandidate,
    },
    ClientCandidateSelectionRow {
        has_available: true,
        has_multiple_available: Some(true),
        mode: CandidateSelectionMode::EwmaRankedMultiCandidate,
    },
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCandidateSelectionConfig {
    pub table: Vec<ClientCandidateSelectionRow>,
    pub path_priority: BTreeMap<String, f64>,
    pub default_rtt_ms: f64,
    pub rtt_penalty_divisor: f64,
    pub max_rtt_penalty: f64,
    pub loss_penalty_multiplier: f64,
    pub max_loss_penalty: f64,
}

impl Default for ClientCandidateSelectionConfig {
    fn default() -> Self {
        let mut prio = BTreeMap::new();
        prio.insert("lan".to_string(), 100.0);
        prio.insert("p2p".to_string(), 80.0);
        prio.insert("tailscale".to_string(), 60.0);
        prio.insert("relay".to_string(), 10.0);
        Self {
            table: CLIENT_CANDIDATE_SELECTION_RULES.to_vec(),
            path_priority: prio,
            default_rtt_ms: 30.0,
            rtt_penalty_divisor: 20.0,
            max_rtt_penalty: 40.0,
            loss_penalty_multiplier: 2.0,
            max_loss_penalty: 40.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteCandidateInput {
    pub id: String,
    pub kind: NetworkRoutePathKind,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub loss_pct: Option<f64>,
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateSelectionRequest {
    #[serde(default)]
    pub path_scores: BTreeMap<String, NetworkRoutePathScore>,
    pub candidates: Vec<RouteCandidateInput>,
    #[serde(default)]
    pub config: Option<ClientCandidateSelectionConfig>,
}

pub fn select_best_client_route_candidate(
    req: &CandidateSelectionRequest,
) -> Result<Option<RouteCandidateInput>, String> {
    let owned_default = ClientCandidateSelectionConfig::default();
    let cfg = req.config.as_ref().unwrap_or(&owned_default);
    let available: Vec<&RouteCandidateInput> =
        req.candidates.iter().filter(|c| c.available).collect();
    let has_avail = logic::not(available.is_empty());
    let has_multi = cmp::gt(available.len(), 1);
    let mode = lut::pla_unique(
        &cfg.table,
        |r| {
            logic::and(
                cmp::eq(r.has_available, has_avail),
                r.has_multiple_available
                    .is_none_or(|expected| cmp::eq(expected, has_multi)),
            )
        },
        |r| Ok(r.mode),
    )
    .map_err(str::to_string)?;

    let scored_best = available
        .iter()
        .copied()
        .fold((f64::NEG_INFINITY, None::<&RouteCandidateInput>), |(best_s, best_c), cand| {
            let key = path_kind_key(cand.kind);
            let hist = req.path_scores.get(key).copied();
            let rtt = cand
                .rtt_ms
                .or(hist.map(|h| h.ewma_rtt_ms))
                .unwrap_or(cfg.default_rtt_ms);
            let loss = cand
                .loss_pct
                .or(hist.map(|h| h.ewma_loss_pct))
                .unwrap_or(0.0);
            let base = cfg.path_priority.get(key).copied().unwrap_or(0.0);
            let rtt_pen = (rtt / cfg.rtt_penalty_divisor.max(1e-6)).min(cfg.max_rtt_penalty);
            let loss_pen = (loss * cfg.loss_penalty_multiplier).min(cfg.max_loss_penalty);
            let score = base - rtt_pen - loss_pen;
            let better = cmp::gt(score, best_s);
            (mux::mux2(better, score, best_s), mux::mux2(better, Some(cand), best_c))
        })
        .1
        .cloned();

    let single = available.first().copied().cloned();
    Ok(mux::mux2_lazy(
        cmp::eq(mode, CandidateSelectionMode::NoAvailableCandidates),
        (),
        |_| None,
        |_| {
            mux::mux2_lazy(
                cmp::eq(mode, CandidateSelectionMode::SingleAvailableCandidate),
                single,
                |s| s,
                |_| scored_best,
            )
        },
    ))
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ClientCandidateSelectionCold;

pub const DEFAULT_CLIENT_CANDIDATE_SELECTION_COLD: ClientCandidateSelectionCold =
    ClientCandidateSelectionCold;

#[derive(Debug, Clone)]
struct ClientCandidateSelectionFacts {
    request: CandidateSelectionRequest,
    has_available: bool,
    has_multiple_available: bool,
}

fn chip_filter_available_client_candidates(
    _: &ClientCandidateSelectionCold,
    request: CandidateSelectionRequest,
) -> Result<ClientCandidateSelectionFacts, String> {
    let available_count = request.candidates.iter().filter(|candidate| candidate.available).count();
    Ok(ClientCandidateSelectionFacts {
        request,
        has_available: logic::not(cmp::eq(available_count, 0)),
        has_multiple_available: cmp::gt(available_count, 1),
    })
}

fn chip_select_best_scored_client_candidate(
    _: &ClientCandidateSelectionCold,
    facts: ClientCandidateSelectionFacts,
) -> Result<Option<RouteCandidateInput>, String> {
    select_best_client_route_candidate(&facts.request)
}

#[compile_chips(typed)]
pub fn client_candidate_selection_chips() -> impl CompositeChip<
    ClientCandidateSelectionCold,
    CandidateSelectionRequest,
    Option<RouteCandidateInput>,
> {
    StaticChain::bind_chips(
        "net.client_route.candidate_selection",
        "route_candidate_pool_context",
        "selected_best_route_candidate",
        [
            Chip::new(
                "client_filter_available_candidates",
                "route_candidate_pool_context",
                "available_route_candidates",
                Effect::Pure,
                chip_filter_available_client_candidates,
            ),
            Chip::new(
                "client_select_best_scored_candidate",
                "available_route_candidates",
                "selected_best_route_candidate",
                Effect::Pure,
                chip_select_best_scored_client_candidate,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RouteProbeReachability {
    Reachable,
    Unknown,
    Unreachable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TraversalCandidatePathKey {
    Lan,
    RtcDirect,
    Tailscale,
    Ipv6,
    Ipv4,
    RtcRelay,
}

#[derive(Debug, Clone, Copy)]
pub struct TraversalReachabilityRankRow {
    pub reachability: RouteProbeReachability,
    pub rank: u8,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const TRAVERSAL_REACHABILITY_RANK_RULES: &[TraversalReachabilityRankRow] = &[
    TraversalReachabilityRankRow { reachability: RouteProbeReachability::Reachable, rank: 0 },
    TraversalReachabilityRankRow { reachability: RouteProbeReachability::Unknown, rank: 1 },
    TraversalReachabilityRankRow { reachability: RouteProbeReachability::Unreachable, rank: 2 },
];

#[derive(Debug, Clone, Copy)]
pub struct TraversalPathRankRow {
    pub path: TraversalCandidatePathKey,
    pub rank: u8,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const TRAVERSAL_PATH_RANK_RULES: &[TraversalPathRankRow] = &[
    TraversalPathRankRow { path: TraversalCandidatePathKey::Lan, rank: 1 },
    TraversalPathRankRow { path: TraversalCandidatePathKey::RtcDirect, rank: 2 },
    TraversalPathRankRow { path: TraversalCandidatePathKey::Tailscale, rank: 3 },
    TraversalPathRankRow { path: TraversalCandidatePathKey::Ipv6, rank: 4 },
    TraversalPathRankRow { path: TraversalCandidatePathKey::Ipv4, rank: 5 },
    TraversalPathRankRow { path: TraversalCandidatePathKey::RtcRelay, rank: 6 },
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankableTraversalCandidate {
    pub path: TraversalCandidatePathKey,
    #[serde(default)]
    pub reachability: Option<RouteProbeReachability>,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
}

pub fn rank_client_traversal_indices(candidates: &[RankableTraversalCandidate]) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..candidates.len()).collect();
    indices.sort_by(|&ia, &ib| {
        let a = &candidates[ia];
        let b = &candidates[ib];
        let reach_a = lut::pla_unique(
            TRAVERSAL_REACHABILITY_RANK_RULES,
            |r| cmp::eq(r.reachability, a.reachability.unwrap_or(RouteProbeReachability::Unknown)),
            |r| Ok(r.rank),
        )
        .unwrap_or(1);
        let reach_b = lut::pla_unique(
            TRAVERSAL_REACHABILITY_RANK_RULES,
            |r| cmp::eq(r.reachability, b.reachability.unwrap_or(RouteProbeReachability::Unknown)),
            |r| Ok(r.rank),
        )
        .unwrap_or(1);
        let prio_a = lut::pla_unique(
            TRAVERSAL_PATH_RANK_RULES,
            |r| cmp::eq(r.path, a.path),
            |r| Ok(r.rank),
        )
        .unwrap_or(99);
        let prio_b = lut::pla_unique(
            TRAVERSAL_PATH_RANK_RULES,
            |r| cmp::eq(r.path, b.path),
            |r| Ok(r.rank),
        )
        .unwrap_or(99);
        let rtt_a = a.rtt_ms.filter(|v| v.is_finite()).unwrap_or(f64::INFINITY);
        let rtt_b = b.rtt_ms.filter(|v| v.is_finite()).unwrap_or(f64::INFINITY);
        reach_a
            .cmp(&reach_b)
            .then_with(|| prio_a.cmp(&prio_b))
            .then_with(|| rtt_a.total_cmp(&rtt_b))
    });
    indices
}

// ---------------------------------------------------------------------------
// 7. Media Stall Recovery Circuit
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MediaStallRecoveryAction {
    ResetStall,
    StaticVfrHealthy,
    Observe,
    RequestLowBitrateKeyframe,
    ReconnectTakeover,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaStallRecoveryInput {
    pub frames_decoded_delta: u32,
    pub pli_delta: u32,
    pub freeze_delta: u32,
    pub stalled_ticks: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaStallRecoveryDecision {
    pub action: MediaStallRecoveryAction,
    pub next_stalled_ticks: u32,
    pub media_stalled: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct MediaStallRecoveryRule {
    pub has_decoded_frame: Option<bool>,
    pub has_pli_or_freeze: Option<bool>,
    pub min_next_ticks: u32,
    pub action: MediaStallRecoveryAction,
}

// @table:decisions object=NetworkRoutePolicy module=zterm_network
pub const CLIENT_MEDIA_STALL_RECOVERY_RULES: &[MediaStallRecoveryRule] = &[
    MediaStallRecoveryRule {
        has_decoded_frame: Some(true),
        has_pli_or_freeze: None,
        min_next_ticks: 0,
        action: MediaStallRecoveryAction::ResetStall,
    },
    MediaStallRecoveryRule {
        has_decoded_frame: Some(false),
        has_pli_or_freeze: Some(false),
        min_next_ticks: 0,
        action: MediaStallRecoveryAction::StaticVfrHealthy,
    },
    MediaStallRecoveryRule {
        has_decoded_frame: Some(false),
        has_pli_or_freeze: Some(true),
        min_next_ticks: 4,
        action: MediaStallRecoveryAction::ReconnectTakeover,
    },
    MediaStallRecoveryRule {
        has_decoded_frame: Some(false),
        has_pli_or_freeze: Some(true),
        min_next_ticks: 2,
        action: MediaStallRecoveryAction::RequestLowBitrateKeyframe,
    },
    MediaStallRecoveryRule {
        has_decoded_frame: None,
        has_pli_or_freeze: None,
        min_next_ticks: 0,
        action: MediaStallRecoveryAction::Observe,
    },
];

pub fn evaluate_client_media_stall_recovery(
    input: MediaStallRecoveryInput,
) -> Result<MediaStallRecoveryDecision, String> {
    let has_decoded = cmp::gt(input.frames_decoded_delta, 0);
    let has_stall_sig = logic::or(cmp::gt(input.pli_delta, 0), cmp::gt(input.freeze_delta, 0));
    let next_inc = input.stalled_ticks.saturating_add(1);
    let action = lut::pla_ordered(
        CLIENT_MEDIA_STALL_RECOVERY_RULES,
        |r| {
            logic::and3(
                r.has_decoded_frame.is_none_or(|e| cmp::eq(e, has_decoded)),
                r.has_pli_or_freeze.is_none_or(|e| cmp::eq(e, has_stall_sig)),
                cmp::ge(next_inc, r.min_next_ticks),
            )
        },
        |r| Ok(r.action),
    )
    .map_err(str::to_string)?;
    let resets = logic::or(
        cmp::eq(action, MediaStallRecoveryAction::ResetStall),
        cmp::eq(action, MediaStallRecoveryAction::StaticVfrHealthy),
    );
    let next_stalled_ticks = mux::mux2(resets, 0, next_inc);
    Ok(MediaStallRecoveryDecision {
        action,
        next_stalled_ticks,
        media_stalled: logic::and(logic::not(resets), cmp::ge(next_stalled_ticks, 2)),
    })
}
