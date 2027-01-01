// @chip:circuit-pure
//! Pure traversal socket helpers mirroring `packages/shared/src/connection/traversal/socket-helpers.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, lut, mux,
    parse_gate::{ipv4_in_cidr, parse_ipv4_octets},
};
use zterm_v3_l0::decide_flag_priority;

pub const TRAVERSAL_HELPERS_CHIP_ID: &str = "l1.transport_mux.traversal_helpers";

pub const WS_CANDIDATE_TIMEOUT_MS: u64 = 1_800;
pub const TAILSCALE_WS_CANDIDATE_TIMEOUT_MS: u64 = 1_500;
pub const RTC_DIRECT_OPEN_STABILITY_MS: u64 = 150;
pub const RTC_DIRECT_CANDIDATE_TIMEOUT_MS: u64 = 5_000 + RTC_DIRECT_OPEN_STABILITY_MS;
pub const RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS: u64 = 3_000;
pub const RTC_RELAY_CANDIDATE_TIMEOUT_MS: u64 = 8_000;
pub const RTC_DISCONNECTED_GRACE_MS: u64 = 2_500;
pub const RTC_DISCONNECTED_NO_SIGNAL_GRACE_MS: u64 = 1_500;
pub const RECONNECT_BASE_DELAY_MS: u64 = 300;
pub const RECONNECT_MAX_DELAY_MS: u64 = 5_000;

pub const ADVANCE_SYSTEM_CODES: &[&str] = &[
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EPIPE",
];

pub const PROTOCOL_CLOSE_CODES: &[u16] = &[1002, 1003, 1007, 1008, 1010];

pub const ALLOWED_RTC_DIRECT_CANDIDATE_TYPES: &[&str] = &["host", "srflx", "prflx"];

const TAILSCALE_IPV4_NET: [u8; 4] = [100, 64, 0, 0];
const TAILSCALE_IPV4_PREFIX: u8 = 10;

// Facts: [signal_open]
// @table:decisions id=zterm_v3_l1_transport_mux.rtc_disconnected_grace_rows hit=unique
pub const RTC_DISCONNECTED_GRACE_ROWS: &[FlagRow<u64, 1>] = &[
    FlagRow { when: [IS], out: RTC_DISCONNECTED_GRACE_MS },
    FlagRow { when: [NOT], out: RTC_DISCONNECTED_NO_SIGNAL_GRACE_MS },
];

// Facts: [is_ws, is_tailscale, is_rtc_direct, health_is_failure]
// @table:decisions id=zterm_v3_l1_transport_mux.candidate_timeout_rows hit=ordered
pub const CANDIDATE_TIMEOUT_ROWS: &[FlagRow<u64, 4>] = &[
    FlagRow { when: [IS, IS, ANY, ANY], out: TAILSCALE_WS_CANDIDATE_TIMEOUT_MS },
    FlagRow { when: [IS, NOT, ANY, ANY], out: WS_CANDIDATE_TIMEOUT_MS },
    FlagRow { when: [NOT, ANY, IS, IS], out: RTC_DIRECT_FAILURE_RETRY_TIMEOUT_MS },
    FlagRow { when: [NOT, ANY, IS, NOT], out: RTC_DIRECT_CANDIDATE_TIMEOUT_MS },
    FlagRow { when: [NOT, ANY, NOT, ANY], out: RTC_RELAY_CANDIDATE_TIMEOUT_MS },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraversalCandidateKind {
    Ws,
    Rtc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraversalCandidatePath {
    Lan,
    Ipv4,
    Ipv6,
    Tailscale,
    RtcDirect,
    RtcRelay,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InitialFailureKind {
    System,
    Timeout,
    RtcState,
    WsClose,
    Http,
    Protocol,
    Binding,
    RtcRejection,
    MuxRejection,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureAction {
    Advance,
    Terminate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminateCategory {
    Auth,
    Protocol,
    Binding,
    Service,
    Unknown,
}

// (kind_code, (action, category_opt)) for fixed-outcome failure kinds.
// Dynamic kinds (System, WsClose, Http) are resolved by their dedicated FlagRow tables below.
const INITIAL_FAILURE_ACTION_ROWS: &[(InitialFailureKind, (FailureAction, Option<TerminateCategory>))] = &[
    (InitialFailureKind::Timeout, (FailureAction::Advance, None)),
    (InitialFailureKind::RtcState, (FailureAction::Advance, None)),
    (InitialFailureKind::Protocol, (FailureAction::Terminate, Some(TerminateCategory::Protocol))),
    (InitialFailureKind::Binding, (FailureAction::Terminate, Some(TerminateCategory::Binding))),
    (InitialFailureKind::RtcRejection, (FailureAction::Terminate, Some(TerminateCategory::Service))),
    (InitialFailureKind::MuxRejection, (FailureAction::Terminate, Some(TerminateCategory::Service))),
    (InitialFailureKind::Unknown, (FailureAction::Terminate, Some(TerminateCategory::Unknown))),
];

// Facts: [is_system, is_ws_close, is_http, code_in_advance_set, code_is_4001_or_auth, code_is_protocol, code_present]
// @table:decisions id=zterm_v3_l1_transport_mux.initial_failure_dynamic_rules hit=ordered
pub const INITIAL_FAILURE_DYNAMIC_RULES: &[FlagRow<(FailureAction, Option<TerminateCategory>), 7>] = &[
    FlagRow { when: [IS, NOT, NOT, IS, ANY, ANY, ANY], out: (FailureAction::Advance, None) },
    FlagRow { when: [IS, NOT, NOT, NOT, ANY, ANY, ANY], out: (FailureAction::Terminate, Some(TerminateCategory::Unknown)) },
    FlagRow { when: [NOT, IS, NOT, IS, ANY, ANY, ANY], out: (FailureAction::Advance, None) },
    FlagRow { when: [NOT, IS, NOT, NOT, IS, ANY, ANY], out: (FailureAction::Terminate, Some(TerminateCategory::Auth)) },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT, IS, ANY], out: (FailureAction::Terminate, Some(TerminateCategory::Protocol)) },
    FlagRow { when: [NOT, IS, NOT, NOT, NOT, NOT, ANY], out: (FailureAction::Terminate, Some(TerminateCategory::Unknown)) },
    FlagRow { when: [NOT, NOT, IS, ANY, IS, ANY, ANY], out: (FailureAction::Terminate, Some(TerminateCategory::Auth)) },
    FlagRow { when: [NOT, NOT, IS, ANY, NOT, ANY, NOT], out: (FailureAction::Terminate, Some(TerminateCategory::Unknown)) },
    FlagRow { when: [NOT, NOT, IS, ANY, NOT, ANY, IS], out: (FailureAction::Terminate, Some(TerminateCategory::Service)) },
];

pub const FAILURE_ACTION_NAMES: &[(FailureAction, &str)] = &[
    (FailureAction::Advance, "advance"),
    (FailureAction::Terminate, "terminate"),
];

pub const TERMINATE_CATEGORY_NAMES: &[(TerminateCategory, &str)] = &[
    (TerminateCategory::Auth, "auth"),
    (TerminateCategory::Protocol, "protocol"),
    (TerminateCategory::Binding, "binding"),
    (TerminateCategory::Service, "service"),
    (TerminateCategory::Unknown, "unknown"),
];

#[derive(Debug, Clone, Copy)]
pub struct TraversalHelpersPolicy<'a> {
    pub grace_rows: &'a [FlagRow<u64, 1>],
    pub timeout_rows: &'a [FlagRow<u64, 4>],
    pub dynamic_failure_rules: &'a [FlagRow<(FailureAction, Option<TerminateCategory>), 7>],
    pub reconnect_base_ms: u64,
    pub reconnect_max_ms: u64,
    pub allowed_rtc_direct_types: &'a [&'a str],
}

pub const DEFAULT_TRAVERSAL_HELPERS_POLICY: TraversalHelpersPolicy<'static> =
    TraversalHelpersPolicy {
        grace_rows: RTC_DISCONNECTED_GRACE_ROWS,
        timeout_rows: CANDIDATE_TIMEOUT_ROWS,
        dynamic_failure_rules: INITIAL_FAILURE_DYNAMIC_RULES,
        reconnect_base_ms: RECONNECT_BASE_DELAY_MS,
        reconnect_max_ms: RECONNECT_MAX_DELAY_MS,
        allowed_rtc_direct_types: ALLOWED_RTC_DIRECT_CANDIDATE_TYPES,
    };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InitialFailureIn<'a> {
    pub kind: InitialFailureKind,
    pub code: Option<&'a str>,
    pub numeric_code: Option<u16>,
    pub reason: Option<&'a str>,
    pub timer: Option<&'a str>,
    pub state: Option<&'a str>,
    pub actual_daemon_host_id: Option<&'a str>,
    pub expected_daemon_host_id: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InitialFailureOut {
    pub action: FailureAction,
    pub category: Option<TerminateCategory>,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IceCandidateFilterOut {
    pub is_tailscale: bool,
    pub is_ipv6: bool,
    pub candidate_type: String,
    pub allowed: bool,
}

const _: () = assert!(core::mem::size_of::<InitialFailureIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<InitialFailureOut>() <= 128);
const _: () = assert!(core::mem::size_of::<IceCandidateFilterOut>() <= 128);

pub fn resolve_rtc_disconnected_grace_ms(signal_open: bool) -> Result<u64, &'static str> {
    resolve_rtc_disconnected_grace_ms_with(&DEFAULT_TRAVERSAL_HELPERS_POLICY, signal_open)
}

pub fn resolve_rtc_disconnected_grace_ms_with(
    policy: &TraversalHelpersPolicy<'_>,
    signal_open: bool,
) -> Result<u64, &'static str> {
    decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.grace_rows,
        },
        [signal_open],
    )
}

pub fn compute_traversal_reconnect_delay(attempt: u32) -> u64 {
    compute_traversal_reconnect_delay_with(&DEFAULT_TRAVERSAL_HELPERS_POLICY, attempt)
}

pub fn compute_traversal_reconnect_delay_with(
    policy: &TraversalHelpersPolicy<'_>,
    attempt: u32,
) -> u64 {
    let capped_exp = attempt.min(62);
    let factor = 1u64 << capped_exp;
    policy
        .reconnect_base_ms
        .saturating_mul(factor)
        .min(policy.reconnect_max_ms)
}

pub fn resolve_candidate_timeout_ms(
    kind: TraversalCandidateKind,
    path: TraversalCandidatePath,
    health_status: Option<&str>,
) -> Result<u64, &'static str> {
    resolve_candidate_timeout_ms_with(&DEFAULT_TRAVERSAL_HELPERS_POLICY, kind, path, health_status)
}

pub fn resolve_candidate_timeout_ms_with(
    policy: &TraversalHelpersPolicy<'_>,
    kind: TraversalCandidateKind,
    path: TraversalCandidatePath,
    health_status: Option<&str>,
) -> Result<u64, &'static str> {
    let is_ws = cmp::eq(kind, TraversalCandidateKind::Ws);
    let is_tailscale = cmp::eq(path, TraversalCandidatePath::Tailscale);
    let is_rtc_direct = cmp::eq(path, TraversalCandidatePath::RtcDirect);
    let health_is_failure = cmp::eq(health_status, Some("failure"));
    decide_flag_priority(
        &FlagRowPolicy {
            rules: policy.timeout_rows,
        },
        [is_ws, is_tailscale, is_rtc_direct, health_is_failure],
    )
}

fn describe_initial_failure(input: InitialFailureIn<'_>) -> String {
    let code_opt = input.code.filter(|s| logic::not(s.is_empty()));
    let num_text = input
        .numeric_code
        .map(|n| n.to_string())
        .unwrap_or_else(|| "unknown".to_owned());
    let reason_nonempty = input.reason.filter(|s| logic::not(s.is_empty()));
    let static_desc = [
        (
            InitialFailureKind::System,
            mux::mux_opt_lazy(
                code_opt,
                |c| format!("system {c}"),
                || "system error".to_owned(),
            ),
        ),
        (
            InitialFailureKind::Timeout,
            format!("{} timeout", input.timer.unwrap_or("")),
        ),
        (
            InitialFailureKind::RtcState,
            format!("RTC {}", input.state.unwrap_or("")),
        ),
        (
            InitialFailureKind::WsClose,
            mux::mux_opt_lazy(
                reason_nonempty,
                str::to_owned,
                || format!("websocket close {num_text}"),
            ),
        ),
        (InitialFailureKind::Http, format!("HTTP {num_text}")),
        (
            InitialFailureKind::Protocol,
            format!("protocol {}", input.code.unwrap_or("")),
        ),
        (
            InitialFailureKind::Binding,
            format!(
                "daemon identity {} does not match {}",
                input.actual_daemon_host_id.unwrap_or(""),
                input.expected_daemon_host_id.unwrap_or("")
            ),
        ),
        (
            InitialFailureKind::RtcRejection,
            mux::mux_opt_lazy(
                input.numeric_code,
                |n| format!("RTC control rejection {n}"),
                || mux::mux_opt_lazy(
                    code_opt,
                    |c| format!("RTC control rejection {c}"),
                    || "RTC control rejection".to_owned(),
                ),
            ),
        ),
        (
            InitialFailureKind::MuxRejection,
            mux::mux_opt_lazy(
                code_opt,
                |c| format!("mux rejection {c}"),
                || "mux rejection".to_owned(),
            ),
        ),
        (
            InitialFailureKind::Unknown,
            "unknown initial attempt failure".to_owned(),
        ),
    ];
    static_desc
        .into_iter()
        .find(|(k, _)| cmp::eq(*k, input.kind))
        .map(|(_, d)| d)
        .unwrap_or_else(|| "unknown initial attempt failure".to_owned())
}

pub fn classify_and_describe_initial_failure(
    input: InitialFailureIn<'_>,
) -> Result<InitialFailureOut, &'static str> {
    classify_and_describe_initial_failure_with(&DEFAULT_TRAVERSAL_HELPERS_POLICY, input)
}

pub fn classify_and_describe_initial_failure_with(
    policy: &TraversalHelpersPolicy<'_>,
    input: InitialFailureIn<'_>,
) -> Result<InitialFailureOut, &'static str> {
    let is_system = cmp::eq(input.kind, InitialFailureKind::System);
    let is_ws_close = cmp::eq(input.kind, InitialFailureKind::WsClose);
    let is_http = cmp::eq(input.kind, InitialFailureKind::Http);
    let is_dynamic = logic::or3(is_system, is_ws_close, is_http);

    let system_advance = mux::mux_opt_lazy(
        input.code,
        |c| ADVANCE_SYSTEM_CODES.iter().any(|item| cmp::eq(*item, c)),
        || false,
    );
    let ws_advance = cmp::eq(input.numeric_code, Some(1006));
    let ws_auth = cmp::eq(input.numeric_code, Some(4001));
    let ws_protocol = mux::mux_opt_lazy(
        input.numeric_code,
        |n| PROTOCOL_CLOSE_CODES.iter().any(|item| cmp::eq(*item, n)),
        || false,
    );
    let http_auth = logic::or(
        cmp::eq(input.numeric_code, Some(401)),
        cmp::eq(input.numeric_code, Some(403)),
    );
    let code_in_advance = mux::mux2(is_system, system_advance, ws_advance);
    let code_is_auth = mux::mux2(is_ws_close, ws_auth, http_auth);
    let code_present = input.numeric_code.is_some();

    let (action, category) = mux::mux2_lazy(
        is_dynamic,
        (),
        |_| {
            decide_flag_priority(
                &FlagRowPolicy {
                    rules: policy.dynamic_failure_rules,
                },
                [
                    is_system,
                    is_ws_close,
                    is_http,
                    code_in_advance,
                    code_is_auth,
                    ws_protocol,
                    code_present,
                ],
            )
        },
        |_| {
            lut::lookup_value(INITIAL_FAILURE_ACTION_ROWS, &input.kind)?
                .ok_or("INITIAL_FAILURE_KIND_UNKNOWN")
        },
    )?;

    Ok(InitialFailureOut {
        action,
        category,
        description: describe_initial_failure(input),
    })
}

fn parse_candidate_parts(candidate: &str) -> Vec<&str> {
    candidate.split(' ').collect()
}

fn extract_typ_offset(parts: &[&str], offset: isize) -> String {
    let typ_idx = parts.iter().position(|p| cmp::eq(*p, "typ"));
    mux::mux_opt_lazy(
        typ_idx,
        |idx| {
            let valid_anchor = cmp::gt(idx as u64, 0);
            let target_idx = (idx as isize).saturating_add(offset);
            let in_bounds = logic::and(valid_anchor, target_idx >= 0);
            mux::mux2_owned(
                in_bounds,
                parts
                    .get(target_idx as usize)
                    .copied()
                    .unwrap_or("")
                    .to_owned(),
                String::new(),
            )
        },
        String::new,
    )
}

fn is_tailscale_host_token(token: &str) -> bool {
    let trimmed = token.trim().trim_matches(|c| logic::or(c == '[', c == ']'));
    let lower = trimmed.to_ascii_lowercase();
    let in_cgnat = mux::mux_opt_lazy(
        parse_ipv4_octets(trimmed),
        |ip| ipv4_in_cidr(ip, TAILSCALE_IPV4_NET, TAILSCALE_IPV4_PREFIX),
        || false,
    );
    let in_ts_ipv6 = lower.starts_with("fd7a:115c:a1e0:");
    let is_ts_net = lower.ends_with(".ts.net");
    logic::or3(in_cgnat, in_ts_ipv6, is_ts_net)
}

fn contains_tailscale_ipv4_text(lower: &str) -> bool {
    lower
        .split(|c: char| logic::not(logic::or(c.is_ascii_alphanumeric(), c == '.')))
        .any(is_tailscale_host_token)
}

pub fn filter_rtc_direct_ice_candidate(candidate: &str, address: &str) -> IceCandidateFilterOut {
    filter_rtc_direct_ice_candidate_with(&DEFAULT_TRAVERSAL_HELPERS_POLICY, candidate, address)
}

pub fn filter_rtc_direct_ice_candidate_with(
    policy: &TraversalHelpersPolicy<'_>,
    candidate: &str,
    address: &str,
) -> IceCandidateFilterOut {
    let parts = parse_candidate_parts(candidate);
    let trimmed_addr = address.trim();
    let parsed_addr = mux::mux2_owned(
        logic::not(trimmed_addr.is_empty()),
        trimmed_addr.to_owned(),
        extract_typ_offset(&parts, -2),
    );
    let candidate_type = extract_typ_offset(&parts, 1);
    let raw_for_ts = mux::mux2(logic::not(candidate.is_empty()), candidate, address);
    let lower_raw = raw_for_ts.to_ascii_lowercase();
    let is_tailscale = logic::or3(
        lower_raw.contains("fd7a:115c:a1e0:"),
        contains_tailscale_ipv4_text(&lower_raw),
        is_tailscale_host_token(&parsed_addr),
    );

    let ws_parts: Vec<&str> = candidate.trim().split_whitespace().collect();
    let candidate_addr_col_ipv6 = ws_parts
        .get(4)
        .copied()
        .map(|col| col.contains(':'))
        .unwrap_or(false);
    let is_ipv6 = logic::or(address.contains(':'), candidate_addr_col_ipv6);

    let type_allowed = logic::or(
        candidate_type.is_empty(),
        policy
            .allowed_rtc_direct_types
            .iter()
            .any(|t| cmp::eq(*t, candidate_type.as_str())),
    );
    let allowed = logic::and3(logic::not(is_tailscale), logic::not(is_ipv6), type_allowed);

    IceCandidateFilterOut {
        is_tailscale,
        is_ipv6,
        candidate_type,
        allowed,
    }
}

pub fn strip_rtc_direct_sdp(sdp: &str) -> String {
    strip_rtc_direct_sdp_with(&DEFAULT_TRAVERSAL_HELPERS_POLICY, sdp)
}

pub fn strip_rtc_direct_sdp_with(policy: &TraversalHelpersPolicy<'_>, sdp: &str) -> String {
    sdp.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .filter(|line| {
            let is_cand = line.starts_with("a=candidate:");
            let cand_body = line.strip_prefix("a=").unwrap_or(line);
            logic::or(
                logic::not(is_cand),
                filter_rtc_direct_ice_candidate_with(policy, cand_body, "").allowed,
            )
        })
        .collect::<Vec<_>>()
        .join("\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grace_and_reconnect_backoff_match_socket_helpers() {
        assert_eq!(resolve_rtc_disconnected_grace_ms(true).unwrap(), 2_500);
        assert_eq!(resolve_rtc_disconnected_grace_ms(false).unwrap(), 1_500);
        assert_eq!(compute_traversal_reconnect_delay(0), 300);
        assert_eq!(compute_traversal_reconnect_delay(1), 600);
        assert_eq!(compute_traversal_reconnect_delay(2), 1_200);
        assert_eq!(compute_traversal_reconnect_delay(4), 4_800);
        assert_eq!(compute_traversal_reconnect_delay(5), 5_000);
        assert_eq!(compute_traversal_reconnect_delay(99), 5_000);
    }

    #[test]
    fn candidate_timeout_table_matches_wave_a2_contract() {
        assert_eq!(
            resolve_candidate_timeout_ms(TraversalCandidateKind::Ws, TraversalCandidatePath::Tailscale, None).unwrap(),
            1_500
        );
        assert_eq!(
            resolve_candidate_timeout_ms(TraversalCandidateKind::Ws, TraversalCandidatePath::Lan, None).unwrap(),
            1_800
        );
        assert_eq!(
            resolve_candidate_timeout_ms(TraversalCandidateKind::Rtc, TraversalCandidatePath::RtcDirect, Some("failure")).unwrap(),
            3_000
        );
        assert_eq!(
            resolve_candidate_timeout_ms(TraversalCandidateKind::Rtc, TraversalCandidatePath::RtcDirect, Some("ok")).unwrap(),
            5_150
        );
        assert_eq!(
            resolve_candidate_timeout_ms(TraversalCandidateKind::Rtc, TraversalCandidatePath::RtcRelay, None).unwrap(),
            8_000
        );
    }

    #[test]
    fn initial_failure_classification_matches_all_spec_rows() {
        let base = InitialFailureIn {
            kind: InitialFailureKind::Unknown,
            code: None,
            numeric_code: None,
            reason: None,
            timer: None,
            state: None,
            actual_daemon_host_id: None,
            expected_daemon_host_id: None,
        };
        let sys_adv = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::System,
            code: Some("ECONNREFUSED"),
            ..base
        })
        .unwrap();
        assert_eq!((sys_adv.action, sys_adv.category, sys_adv.description.as_str()), (FailureAction::Advance, None, "system ECONNREFUSED"));

        let sys_term = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::System,
            code: Some("EACCES"),
            ..base
        })
        .unwrap();
        assert_eq!((sys_term.action, sys_term.category), (FailureAction::Terminate, Some(TerminateCategory::Unknown)));

        let timeout = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::Timeout,
            timer: Some("connect"),
            ..base
        })
        .unwrap();
        assert_eq!((timeout.action, timeout.description.as_str()), (FailureAction::Advance, "connect timeout"));

        let rtc_state = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::RtcState,
            state: Some("failed"),
            ..base
        })
        .unwrap();
        assert_eq!((rtc_state.action, rtc_state.description.as_str()), (FailureAction::Advance, "RTC failed"));

        let ws_1006 = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::WsClose,
            numeric_code: Some(1006),
            ..base
        })
        .unwrap();
        assert_eq!((ws_1006.action, ws_1006.description.as_str()), (FailureAction::Advance, "websocket close 1006"));

        let ws_4001 = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::WsClose,
            numeric_code: Some(4001),
            reason: Some("bad token"),
            ..base
        })
        .unwrap();
        assert_eq!((ws_4001.action, ws_4001.category, ws_4001.description.as_str()), (FailureAction::Terminate, Some(TerminateCategory::Auth), "bad token"));

        let ws_1002 = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::WsClose,
            numeric_code: Some(1002),
            ..base
        })
        .unwrap();
        assert_eq!((ws_1002.action, ws_1002.category), (FailureAction::Terminate, Some(TerminateCategory::Protocol)));

        let http_403 = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::Http,
            numeric_code: Some(403),
            ..base
        })
        .unwrap();
        assert_eq!((http_403.action, http_403.category, http_403.description.as_str()), (FailureAction::Terminate, Some(TerminateCategory::Auth), "HTTP 403"));

        let http_500 = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::Http,
            numeric_code: Some(500),
            ..base
        })
        .unwrap();
        assert_eq!((http_500.action, http_500.category), (FailureAction::Terminate, Some(TerminateCategory::Service)));

        let http_none = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::Http,
            ..base
        })
        .unwrap();
        assert_eq!((http_none.action, http_none.category, http_none.description.as_str()), (FailureAction::Terminate, Some(TerminateCategory::Unknown), "HTTP unknown"));

        let bind = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::Binding,
            actual_daemon_host_id: Some("h2"),
            expected_daemon_host_id: Some("h1"),
            ..base
        })
        .unwrap();
        assert_eq!((bind.action, bind.category, bind.description.as_str()), (FailureAction::Terminate, Some(TerminateCategory::Binding), "daemon identity h2 does not match h1"));

        let rtc_rej = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::RtcRejection,
            numeric_code: Some(429),
            ..base
        })
        .unwrap();
        assert_eq!((rtc_rej.action, rtc_rej.category, rtc_rej.description.as_str()), (FailureAction::Terminate, Some(TerminateCategory::Service), "RTC control rejection 429"));

        let mux_rej = classify_and_describe_initial_failure(InitialFailureIn {
            kind: InitialFailureKind::MuxRejection,
            code: Some("VERSION_MISMATCH"),
            ..base
        })
        .unwrap();
        assert_eq!((mux_rej.action, mux_rej.category, mux_rej.description.as_str()), (FailureAction::Terminate, Some(TerminateCategory::Service), "mux rejection VERSION_MISMATCH"));
    }

    #[test]
    fn filter_and_strip_rtc_direct_ice_candidates() {
        let sdp = [
            "v=0",
            "a=candidate:1 1 udp 2122260223 192.168.1.10 50000 typ host",
            "a=candidate:2 1 udp 2122260223 100.77.11.8 50001 typ host",
            "a=candidate:3 1 udp 2122260223 fd7a:115c:a1e0::1 50002 typ host",
            "a=candidate:4 1 udp 2122260223 2001:db8::1 50003 typ srflx",
            "a=candidate:5 1 udp 16777215 1.2.3.4 50004 typ relay",
            "a=candidate:6 1 udp 1686052607 203.0.113.5 50005 typ srflx",
            "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
        ]
        .join("\n");

        let stripped = strip_rtc_direct_sdp(&sdp);
        let lines: Vec<&str> = stripped.split("\r\n").collect();
        assert_eq!(lines.len(), 4);
        assert!(lines[1].contains("192.168.1.10"));
        assert!(lines[2].contains("203.0.113.5"));

        let ts = filter_rtc_direct_ice_candidate("candidate:1 1 udp 1 100.64.0.1 5000 typ host", "");
        assert!(ts.is_tailscale && !ts.allowed);

        let v6 = filter_rtc_direct_ice_candidate("candidate:1 1 udp 1 2001:db8::2 5000 typ host", "");
        assert!(v6.is_ipv6 && !v6.allowed);

        let relay = filter_rtc_direct_ice_candidate("candidate:1 1 udp 1 1.2.3.4 5000 typ relay", "");
        assert_eq!(relay.candidate_type, "relay");
        assert!(!relay.allowed);
    }

    #[test]
    fn table_swap_mutates_grace_and_timeout() {
        const ALT_GRACE: &[FlagRow<u64, 1>] = &[
            FlagRow { when: [IS], out: 9_999 },
            FlagRow { when: [NOT], out: 1_111 },
        ];
        const ALT_TIMEOUT: &[FlagRow<u64, 4>] = &[
            FlagRow { when: [ANY, ANY, ANY, ANY], out: 4_321 },
        ];
        let alt = TraversalHelpersPolicy {
            grace_rows: ALT_GRACE,
            timeout_rows: ALT_TIMEOUT,
            ..DEFAULT_TRAVERSAL_HELPERS_POLICY
        };
        assert_eq!(resolve_rtc_disconnected_grace_ms_with(&alt, true).unwrap(), 9_999);
        assert_eq!(
            resolve_candidate_timeout_ms_with(&alt, TraversalCandidateKind::Ws, TraversalCandidatePath::Tailscale, None).unwrap(),
            4_321
        );
    }
}
