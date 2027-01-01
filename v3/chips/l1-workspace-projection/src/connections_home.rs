// @chip:circuit-pure
//! Pure connections-home helpers and client control-center authorization/admission gates.
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

use crate::workspace_split::eval_ws_flag_decode;
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
    parse_gate::{ipv4_in_cidr, parse_ipv4_octets},
};

pub const L1_CONNECTIONS_HOME_CHIP_ID: &str = "l1.workspace_projection.connections_home";
pub const DEFAULT_BRIDGE_PORT: u16 = 3333;

pub const DEFAULT_STREAM_CATALOG_RETRY_DELAYS_MS: &[u64] = &[350, 600, 1_000, 1_200, 1_500, 1_500];
pub const DEFAULT_TRANSIENT_CATALOG_ERROR_TOKENS: &[&str] = &[
    "socket=missing",
    "channel=closed",
    "requires an open daemon connection",
    "not connected",
    "closed",
    "timeout",
    "timed out",
    "network",
    "econn",
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HomeStreamRecoverySource {
    SuccessfulApp = 0,
    LegacySession = 1,
    LegacyDefault = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamMachineActivationAction {
    SelectAndReload = 0,
    SelectOnly = 1,
    PrepareHost = 2,
    Noop = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamCatalogPostLoadLaunchMode {
    OpenActiveTarget = 0,
    ResumeSaved = 1,
    AutoEnterDefault = 2,
    None = 3,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlAdmissionOp {
    RejectInvalidCommand = 0,
    RejectUnknownCommand = 1,
    DenyDagpipeGate = 2,
    DenyCapability = 3,
    ReturnIdempotent = 4,
    RejectInvalidDeadline = 5,
    AllowExecute = 6,
}

// @table:decisions id=l1_workspace_projection.home_stream_recovery hit=unique
// Wire order: [has_successful_app, has_legacy_session]
pub const DEFAULT_HOME_STREAM_RECOVERY_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow {
        when: [IS, ANY],
        out: HomeStreamRecoverySource::SuccessfulApp as u16,
    },
    FlagRow {
        when: [NOT, IS],
        out: HomeStreamRecoverySource::LegacySession as u16,
    },
    FlagRow {
        when: [NOT, NOT],
        out: HomeStreamRecoverySource::LegacyDefault as u16,
    },
];

pub const HOME_STREAM_RECOVERY_LABELS: &[(u16, HomeStreamRecoverySource)] = &[
    (
        HomeStreamRecoverySource::SuccessfulApp as u16,
        HomeStreamRecoverySource::SuccessfulApp,
    ),
    (
        HomeStreamRecoverySource::LegacySession as u16,
        HomeStreamRecoverySource::LegacySession,
    ),
    (
        HomeStreamRecoverySource::LegacyDefault as u16,
        HomeStreamRecoverySource::LegacyDefault,
    ),
];

// @table:decisions id=l1_workspace_projection.stream_machine_activation hit=unique
// Wire order: [has_session_id, should_reload_catalog, can_prepare_host, fallback_select_unprepared]
pub const DEFAULT_STREAM_ACTIVATION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow {
        when: [IS, IS, ANY, ANY],
        out: StreamMachineActivationAction::SelectAndReload as u16,
    },
    FlagRow {
        when: [IS, NOT, ANY, ANY],
        out: StreamMachineActivationAction::SelectOnly as u16,
    },
    FlagRow {
        when: [NOT, ANY, IS, ANY],
        out: StreamMachineActivationAction::PrepareHost as u16,
    },
    FlagRow {
        when: [NOT, ANY, NOT, IS],
        out: StreamMachineActivationAction::SelectOnly as u16,
    },
    FlagRow {
        when: [NOT, ANY, NOT, NOT],
        out: StreamMachineActivationAction::Noop as u16,
    },
];

pub const STREAM_ACTIVATION_LABELS: &[(u16, StreamMachineActivationAction)] = &[
    (
        StreamMachineActivationAction::SelectAndReload as u16,
        StreamMachineActivationAction::SelectAndReload,
    ),
    (
        StreamMachineActivationAction::SelectOnly as u16,
        StreamMachineActivationAction::SelectOnly,
    ),
    (
        StreamMachineActivationAction::PrepareHost as u16,
        StreamMachineActivationAction::PrepareHost,
    ),
    (
        StreamMachineActivationAction::Noop as u16,
        StreamMachineActivationAction::Noop,
    ),
];

// @table:decisions id=l1_workspace_projection.catalog_post_load_launch hit=unique
// Wire order: [has_pending_active_target, can_resume_saved, can_auto_enter_default]
pub const DEFAULT_CATALOG_LAUNCH_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow {
        when: [IS, ANY, ANY],
        out: StreamCatalogPostLoadLaunchMode::OpenActiveTarget as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY],
        out: StreamCatalogPostLoadLaunchMode::ResumeSaved as u16,
    },
    FlagRow {
        when: [NOT, NOT, IS],
        out: StreamCatalogPostLoadLaunchMode::AutoEnterDefault as u16,
    },
    FlagRow {
        when: [NOT, NOT, NOT],
        out: StreamCatalogPostLoadLaunchMode::None as u16,
    },
];

pub const CATALOG_LAUNCH_LABELS: &[(u16, StreamCatalogPostLoadLaunchMode)] = &[
    (
        StreamCatalogPostLoadLaunchMode::OpenActiveTarget as u16,
        StreamCatalogPostLoadLaunchMode::OpenActiveTarget,
    ),
    (
        StreamCatalogPostLoadLaunchMode::ResumeSaved as u16,
        StreamCatalogPostLoadLaunchMode::ResumeSaved,
    ),
    (
        StreamCatalogPostLoadLaunchMode::AutoEnterDefault as u16,
        StreamCatalogPostLoadLaunchMode::AutoEnterDefault,
    ),
    (
        StreamCatalogPostLoadLaunchMode::None as u16,
        StreamCatalogPostLoadLaunchMode::None,
    ),
];

// @table:decisions id=l1_workspace_projection.control_permission_gate hit=unique
// Wire order: [requires_capability, holds_capability]
pub const DEFAULT_CONTROL_PERMISSION_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [NOT, ANY], out: 1 },
    FlagRow { when: [IS, IS], out: 1 },
    FlagRow { when: [IS, NOT], out: 0 },
];

pub const CONTROL_PERMISSION_LABELS: &[(u16, bool)] = &[(0, false), (1, true)];

// @table:decisions id=l1_workspace_projection.control_command_admission hit=unique
// Wire order: [identity_valid, owner_registered, dagpipe_allowed, capability_allowed, is_duplicate, deadline_valid]
pub const DEFAULT_CONTROL_ADMISSION_ROWS: &[FlagRow<u16, 6>] = &[
    FlagRow {
        when: [NOT, ANY, ANY, ANY, ANY, ANY],
        out: ControlAdmissionOp::RejectInvalidCommand as u16,
    },
    FlagRow {
        when: [IS, NOT, ANY, ANY, ANY, ANY],
        out: ControlAdmissionOp::RejectUnknownCommand as u16,
    },
    FlagRow {
        when: [IS, IS, NOT, ANY, ANY, ANY],
        out: ControlAdmissionOp::DenyDagpipeGate as u16,
    },
    FlagRow {
        when: [IS, IS, IS, NOT, ANY, ANY],
        out: ControlAdmissionOp::DenyCapability as u16,
    },
    FlagRow {
        when: [IS, IS, IS, IS, IS, ANY],
        out: ControlAdmissionOp::ReturnIdempotent as u16,
    },
    FlagRow {
        when: [IS, IS, IS, IS, NOT, NOT],
        out: ControlAdmissionOp::RejectInvalidDeadline as u16,
    },
    FlagRow {
        when: [IS, IS, IS, IS, NOT, IS],
        out: ControlAdmissionOp::AllowExecute as u16,
    },
];

pub const CONTROL_ADMISSION_LABELS: &[(u16, ControlAdmissionOp)] = &[
    (
        ControlAdmissionOp::RejectInvalidCommand as u16,
        ControlAdmissionOp::RejectInvalidCommand,
    ),
    (
        ControlAdmissionOp::RejectUnknownCommand as u16,
        ControlAdmissionOp::RejectUnknownCommand,
    ),
    (
        ControlAdmissionOp::DenyDagpipeGate as u16,
        ControlAdmissionOp::DenyDagpipeGate,
    ),
    (
        ControlAdmissionOp::DenyCapability as u16,
        ControlAdmissionOp::DenyCapability,
    ),
    (
        ControlAdmissionOp::ReturnIdempotent as u16,
        ControlAdmissionOp::ReturnIdempotent,
    ),
    (
        ControlAdmissionOp::RejectInvalidDeadline as u16,
        ControlAdmissionOp::RejectInvalidDeadline,
    ),
    (
        ControlAdmissionOp::AllowExecute as u16,
        ControlAdmissionOp::AllowExecute,
    ),
];

#[derive(Debug, Clone, Copy)]
pub struct ConnectionsHomePolicy<'a> {
    pub recovery_rows: &'a [FlagRow<u16, 2>],
    pub activation_rows: &'a [FlagRow<u16, 4>],
    pub launch_rows: &'a [FlagRow<u16, 3>],
    pub permission_rows: &'a [FlagRow<u16, 2>],
    pub admission_rows: &'a [FlagRow<u16, 6>],
    pub retry_delays_ms: &'a [u64],
    pub transient_tokens: &'a [&'a str],
}

pub const DEFAULT_CONNECTIONS_HOME_POLICY: ConnectionsHomePolicy<'static> = ConnectionsHomePolicy {
    recovery_rows: DEFAULT_HOME_STREAM_RECOVERY_ROWS,
    activation_rows: DEFAULT_STREAM_ACTIVATION_ROWS,
    launch_rows: DEFAULT_CATALOG_LAUNCH_ROWS,
    permission_rows: DEFAULT_CONTROL_PERMISSION_ROWS,
    admission_rows: DEFAULT_CONTROL_ADMISSION_ROWS,
    retry_delays_ms: DEFAULT_STREAM_CATALOG_RETRY_DELAYS_MS,
    transient_tokens: DEFAULT_TRANSIENT_CATALOG_ERROR_TOKENS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ControlAdmissionIn {
    pub identity_valid: bool,
    pub owner_registered: bool,
    pub dagpipe_allowed: bool,
    pub capability_allowed: bool,
    pub is_duplicate: bool,
    pub deadline_valid: bool,
}

const _: () = assert!(core::mem::size_of::<ControlAdmissionIn>() <= 128);

fn is_ipv4_private(host: &str) -> bool {
    parse_ipv4_octets(host.trim()).map_or(false, |ip| {
        logic::or3(
            ipv4_in_cidr(ip, [10, 0, 0, 0], 8),
            ipv4_in_cidr(ip, [172, 16, 0, 0], 12),
            ipv4_in_cidr(ip, [192, 168, 0, 0], 16),
        )
    })
}

fn is_tailscale_address(raw: &str) -> bool {
    let host_part = raw
        .trim()
        .rsplit_once(':')
        .filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit()))
        .map(|(h, _)| h)
        .unwrap_or(raw.trim());
    let clean = host_part
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host_part)
        .to_ascii_lowercase();
    let in_cgnat = parse_ipv4_octets(&clean)
        .map_or(false, |ip| ipv4_in_cidr(ip, [100, 64, 0, 0], 10));
    logic::or(
        logic::or3(
            in_cgnat,
            clean.starts_with("fd7a:115c:a1e0:"),
            clean.ends_with(".ts.net"),
        ),
        clean.ends_with(".tailnet"),
    )
}

pub fn is_ip_like_server_label(label: &str) -> bool {
    let trimmed = label.trim();
    let without_port = trimmed
        .rsplit_once(':')
        .filter(|(_, port)| logic::and(logic::not(port.is_empty()), port.bytes().all(|b| b.is_ascii_digit())))
        .map(|(h, _)| h)
        .unwrap_or(trimmed);
    let ipv4_like = parse_ipv4_octets(without_port).is_some();
    let v6_body = without_port
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(without_port);
    let ipv6_like = logic::and(
        logic::not(v6_body.is_empty()),
        v6_body.bytes().all(|b| logic::or(b.is_ascii_hexdigit(), b == b':')),
    );
    logic::or3(trimmed.is_empty(), ipv4_like, ipv6_like)
}

pub fn resolve_preferred_server_name(
    formatted_name: &str,
    matched_device_name: &str,
    daemon_label: &str,
    bridge_host: &str,
) -> String {
    let fmt_trim = formatted_name.trim();
    let dev_trim = matched_device_name.trim();
    let daemon_trim = daemon_label.trim();
    let bridge_trim = bridge_host.trim();
    let use_fmt = logic::and(logic::not(fmt_trim.is_empty()), logic::not(is_ip_like_server_label(fmt_trim)));
    let use_dev = logic::not(dev_trim.is_empty());
    let use_daemon = logic::and(
        logic::not(daemon_trim.is_empty()),
        logic::not(is_ip_like_server_label(daemon_trim)),
    );
    let fallback = mux::mux2_owned(
        logic::not(fmt_trim.is_empty()),
        fmt_trim.to_owned(),
        mux::mux2_owned(
            logic::not(bridge_trim.is_empty()),
            bridge_trim.to_owned(),
            "server".to_owned(),
        ),
    );
    mux::mux2_owned(
        use_fmt,
        fmt_trim.to_owned(),
        mux::mux2_owned(
            use_dev,
            dev_trim.to_owned(),
            mux::mux2_owned(use_daemon, daemon_trim.to_owned(), fallback),
        ),
    )
}

pub fn is_transient_stream_catalog_error(policy: &ConnectionsHomePolicy<'_>, message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    policy
        .transient_tokens
        .iter()
        .any(|token| lower.contains(token))
}

pub fn resolve_stream_catalog_retry_delay_ms(
    policy: &ConnectionsHomePolicy<'_>,
    attempt: i64,
) -> Option<u64> {
    let in_bounds = logic::and(
        attempt >= 0,
        (attempt as usize) < policy.retry_delays_ms.len(),
    );
    mux::mux2_lazy(
        in_bounds,
        attempt.max(0) as usize,
        |idx| policy.retry_delays_ms.get(idx).copied(),
        |_| None,
    )
}

pub fn compute_server_probability_score(
    is_pinned: bool,
    count: u64,
    last_used_at_ms: i64,
    now_ms: i64,
) -> f64 {
    let age_hours = mux::mux2(
        last_used_at_ms > 0,
        ((now_ms.saturating_sub(last_used_at_ms)) as f64 / 3_600_000.0).max(0.0),
        720.0,
    );
    let freq_score = (1.0 + count as f64).ln() * 40.0;
    let recency_score = mux::mux2(last_used_at_ms > 0, 60.0 * (-age_hours / 72.0).exp(), 0.0);
    let pinned_boost = mux::mux2(is_pinned, 1_000_000.0, 0.0);
    pinned_boost + freq_score + recency_score
}

pub fn resolve_home_stream_target(
    policy: &ConnectionsHomePolicy<'_>,
    has_successful_app: bool,
    has_legacy_session: bool,
) -> Result<HomeStreamRecoverySource, &'static str> {
    eval_ws_flag_decode(
        policy.recovery_rows,
        [has_successful_app, has_legacy_session],
        HOME_STREAM_RECOVERY_LABELS,
        HomeStreamRecoverySource::LegacyDefault,
    )
}

pub fn resolve_stream_machine_activation_action(
    policy: &ConnectionsHomePolicy<'_>,
    has_session_id: bool,
    should_reload_catalog: bool,
    can_prepare_host: bool,
    fallback_select_unprepared: bool,
) -> Result<StreamMachineActivationAction, &'static str> {
    eval_ws_flag_decode(
        policy.activation_rows,
        [
            has_session_id,
            should_reload_catalog,
            can_prepare_host,
            fallback_select_unprepared,
        ],
        STREAM_ACTIVATION_LABELS,
        StreamMachineActivationAction::Noop,
    )
}

pub fn resolve_stream_catalog_post_load_launch_mode(
    policy: &ConnectionsHomePolicy<'_>,
    can_connect: bool,
    has_pending_resume: bool,
    has_auto_enter: bool,
    has_pending_active_target: bool,
) -> Result<StreamCatalogPostLoadLaunchMode, &'static str> {
    eval_ws_flag_decode(
        policy.launch_rows,
        [
            has_pending_active_target,
            logic::and(can_connect, has_pending_resume),
            logic::and(can_connect, has_auto_enter),
        ],
        CATALOG_LAUNCH_LABELS,
        StreamCatalogPostLoadLaunchMode::None,
    )
}

pub fn resolve_active_stream_target<'a>(
    target_ids: &'a [&'a str],
    requested_id: &str,
) -> Option<&'a str> {
    let trimmed = requested_id.trim();
    let matches: Vec<&'a str> = target_ids
        .iter()
        .copied()
        .filter(|id| logic::and(logic::not(trimmed.is_empty()), *id == requested_id))
        .collect();
    mux::mux2(
        cmp::eq(matches.len() as u64, 1),
        matches.first().copied(),
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn get_host_endpoint(
    port: u16,
    bridge_host: &str,
    tailscale_host: &str,
    public_ipv4_host: &str,
    relay_host_id: &str,
    has_relay_rtc_candidate: bool,
    active_connected_endpoint: &str,
    probed_host: &str,
) -> String {
    let effective_port = mux::mux2(cmp::eq(port as u64, 0), DEFAULT_BRIDGE_PORT, port);
    let b_trim = bridge_host.trim();
    let t_trim = tailscale_host.trim();
    let p_trim = public_ipv4_host.trim();
    let p_is_public = logic::and(logic::not(p_trim.is_empty()), logic::not(is_ipv4_private(p_trim)));
    let relay_trim = relay_host_id.trim();
    let active_trim = active_connected_endpoint.trim();
    let probed_trim = probed_host.trim();
    let is_lan_bridge = logic::and(logic::not(b_trim.is_empty()), is_ipv4_private(b_trim));
    let relay_label = mux::mux2_owned(
        relay_trim.is_empty(),
        "Relay 自动线路".to_owned(),
        format!("Relay · {relay_trim}"),
    );
    let fallback_host = mux::mux2(
        logic::not(b_trim.is_empty()),
        b_trim,
        mux::mux2(
            logic::not(t_trim.is_empty()),
            t_trim,
            mux::mux2(
                p_is_public,
                p_trim,
                mux::mux2(logic::not(relay_trim.is_empty()), relay_trim, "server"),
            ),
        ),
    );
    mux::mux2_owned(
        logic::not(active_trim.is_empty()),
        active_trim.to_owned(),
        mux::mux2_owned(
            logic::not(probed_trim.is_empty()),
            format!("{probed_trim}:{effective_port}"),
            mux::mux2_owned(
                logic::and(is_lan_bridge, logic::not(t_trim.is_empty())),
                format!("{t_trim}:{effective_port}"),
                mux::mux2_owned(
                    logic::and(is_lan_bridge, p_is_public),
                    format!("{p_trim}:{effective_port}"),
                    mux::mux2_owned(
                        logic::and(is_lan_bridge, has_relay_rtc_candidate),
                        relay_label,
                        format!("{fallback_host}:{effective_port}"),
                    ),
                ),
            ),
        ),
    )
}

pub fn get_host_badge(
    has_relay_rtc_candidate: bool,
    tags_lower: &str,
    endpoint: &str,
) -> &'static str {
    let ts_badge = logic::or(tags_lower.contains("tailscale"), is_tailscale_address(endpoint));
    mux::mux2(
        has_relay_rtc_candidate,
        "自动线路",
        mux::mux2(
            ts_badge,
            "Tailscale 线路",
            mux::mux2(tags_lower.contains("bridge-server"), "服务器预设", "直连"),
        ),
    )
}

pub fn get_server_mark(label: &str) -> String {
    label
        .trim()
        .chars()
        .next()
        .map(|ch| ch.to_uppercase().collect::<String>())
        .unwrap_or_else(|| ">".to_owned())
}

pub fn authorize_control_capability(
    policy: &ConnectionsHomePolicy<'_>,
    required_capability: &str,
    capabilities: &[&str],
) -> Result<bool, &'static str> {
    let requires_cap = logic::not(required_capability.is_empty());
    let holds_cap = capabilities.contains(&required_capability);
    eval_ws_flag_decode(
        policy.permission_rows,
        [requires_cap, holds_cap],
        CONTROL_PERMISSION_LABELS,
        false,
    )
}

pub fn decide_control_admission(
    policy: &ConnectionsHomePolicy<'_>,
    input: ControlAdmissionIn,
) -> Result<ControlAdmissionOp, &'static str> {
    eval_ws_flag_decode(
        policy.admission_rows,
        [
            input.identity_valid,
            input.owner_registered,
            input.dagpipe_allowed,
            input.capability_allowed,
            input.is_duplicate,
            input.deadline_valid,
        ],
        CONTROL_ADMISSION_LABELS,
        ControlAdmissionOp::RejectInvalidCommand,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ip_labels_names_endpoints_and_badges() {
        assert!(is_ip_like_server_label(""));
        assert!(is_ip_like_server_label("192.168.0.3:3333"));
        assert!(is_ip_like_server_label("[::1]:3333"));
        assert!(!is_ip_like_server_label("studio-node"));

        assert_eq!(
            resolve_preferred_server_name("192.168.0.3", "Studio Box", "host-a", "192.168.0.3"),
            "Studio Box"
        );
        assert_eq!(
            get_host_endpoint(3333, "192.168.0.3", "100.66.1.82", "", "host-a", true, "", ""),
            "100.66.1.82:3333"
        );
        assert_eq!(get_host_badge(true, "", "192.168.0.3:3333"), "自动线路");
        assert_eq!(get_host_badge(false, "", "100.66.1.82:3333"), "Tailscale 线路");
        assert_eq!(get_server_mark("alpha"), "A");
        assert_eq!(get_server_mark("  "), ">");
    }

    #[test]
    fn retry_score_target_and_control_admission_plus_table_swap() {
        let pol = &DEFAULT_CONNECTIONS_HOME_POLICY;
        assert!(is_transient_stream_catalog_error(pol, "Socket=Missing"));
        assert!(!is_transient_stream_catalog_error(pol, "permission denied"));
        assert_eq!(resolve_stream_catalog_retry_delay_ms(pol, 0), Some(350));
        assert_eq!(resolve_stream_catalog_retry_delay_ms(pol, 99), None);
        assert!((compute_server_probability_score(true, 0, 0, 1000) - 1_000_000.0).abs() < 1e-9);
        assert!(compute_server_probability_score(true, 1, 1000, 1000) > 1_000_000.0);
        assert_eq!(resolve_active_stream_target(&["a", "b"], "a"), Some("a"));
        assert_eq!(resolve_active_stream_target(&["a", "a"], "a"), None);

        assert_eq!(
            resolve_home_stream_target(pol, false, true),
            Ok(HomeStreamRecoverySource::LegacySession)
        );
        assert_eq!(
            resolve_stream_machine_activation_action(pol, true, true, false, false),
            Ok(StreamMachineActivationAction::SelectAndReload)
        );
        assert_eq!(
            resolve_stream_catalog_post_load_launch_mode(pol, true, false, true, false),
            Ok(StreamCatalogPostLoadLaunchMode::AutoEnterDefault)
        );
        assert_eq!(authorize_control_capability(pol, "cap.x", &["cap.y"]), Ok(false));
        assert_eq!(
            decide_control_admission(
                pol,
                ControlAdmissionIn {
                    identity_valid: true,
                    owner_registered: true,
                    dagpipe_allowed: true,
                    capability_allowed: true,
                    is_duplicate: false,
                    deadline_valid: true,
                },
            ),
            Ok(ControlAdmissionOp::AllowExecute)
        );

        // Table-swap: deny missing capability even when no cap required
        const DENY_ALL: &[FlagRow<u16, 2>] = &[FlagRow { when: [ANY, ANY], out: 0 }];
        let strict_pol = ConnectionsHomePolicy {
            permission_rows: DENY_ALL,
            ..*pol
        };
        assert_eq!(authorize_control_capability(&strict_pol, "", &[]), Ok(false));
    }
}
