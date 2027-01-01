// @chip:circuit-pure
//! Pure app-update OTA state projection, candidate network priority, route-aware
//! manifest URL resolution, and check result projection composed on `l0.flag_decide`
//! and `l0.path_scope`.
//!
//! Matches `app-update-chips.ts` and `app-update-chips.tables.generated.ts` contracts
//! with zero handwritten branches outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, Tagged, ANY, IS, NOT},
    logic, lut, mux,
    parse_gate::{ipv4_in_cidr, parse_ipv4_octets},
};
use zterm_v3_l0::{
    flag_decide::{decide_tagged_flags, FlagDecisionPolicy},
    path_scope::{extract_endpoint_host, ScopePrefixTable},
};

pub const L1_APP_UPDATE_OTA_STATE_CHIP_ID: &str = "l1.agent_delivery.app_update_ota_state";
pub const L1_APP_UPDATE_CANDIDATE_PRIORITY_CHIP_ID: &str =
    "l1.agent_delivery.app_update_candidate_priority";
pub const L1_APP_UPDATE_ROUTE_MANIFEST_CHIP_ID: &str =
    "l1.agent_delivery.app_update_route_manifest";
pub const L1_APP_UPDATE_CHECK_PROJECTION_CHIP_ID: &str =
    "l1.agent_delivery.app_update_check_projection";

const TAILSCALE_CIDR: [u8; 4] = [100, 64, 0, 0];
const TAILSCALE_PREFIX_LEN: u8 = 10;
const RFC1918_10_NET: [u8; 4] = [10, 0, 0, 0];
const RFC1918_172_NET: [u8; 4] = [172, 16, 0, 0];
const RFC1918_192_NET: [u8; 4] = [192, 168, 0, 0];
const LOOPBACK_HOSTS: &[&str] = &["localhost", "127.0.0.1", "::1"];

// -----------------------------------------------------------------------------
// 1. App Update OTA State Projection
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OtaStateSource {
    ActiveInstalling = 0,
    ActiveChecking = 1,
    IdleAvailableManifest = 2,
    StageMapped = 3,
}

// @table:decisions id=l1_agent_delivery.app_update_ota_state hit=unique
// Wire order: [installing, checking, is_idle_stage_with_available_manifest]
pub const DEFAULT_OTA_STATE_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow {
        when: [IS, ANY, ANY],
        out: OtaStateSource::ActiveInstalling as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY],
        out: OtaStateSource::ActiveChecking as u16,
    },
    FlagRow {
        when: [NOT, NOT, IS],
        out: OtaStateSource::IdleAvailableManifest as u16,
    },
    FlagRow {
        when: [NOT, NOT, NOT],
        out: OtaStateSource::StageMapped as u16,
    },
];

pub const DEFAULT_OTA_STATE_SOURCE_LABELS: &[(u16, &str)] = &[
    (OtaStateSource::ActiveInstalling as u16, "active-installing"),
    (OtaStateSource::ActiveChecking as u16, "active-checking"),
    (
        OtaStateSource::IdleAvailableManifest as u16,
        "idle-available-manifest",
    ),
    (OtaStateSource::StageMapped as u16, "stage-mapped"),
];

pub const DEFAULT_OTA_STATE_FORCED_CODES: &[(u16, Option<&str>)] = &[
    (OtaStateSource::ActiveInstalling as u16, Some("DOWNLOADING")),
    (OtaStateSource::ActiveChecking as u16, Some("CHECKING")),
    (
        OtaStateSource::IdleAvailableManifest as u16,
        Some("UPDATE_AVAILABLE"),
    ),
    (OtaStateSource::StageMapped as u16, None),
];

#[derive(Debug, Clone, Copy)]
pub struct OtaStatePolicy<'a> {
    pub flags: FlagDecisionPolicy<'a, u16, 3>,
    pub source_labels: &'a [(u16, &'a str)],
    pub forced_states: &'a [(u16, Option<&'a str>)],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OtaStateIn<'a> {
    pub stage_ota_state: &'a str,
    pub installing: bool,
    pub checking: bool,
    pub has_available_manifest: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OtaStateOut<'a> {
    pub source_code: u16,
    pub source: &'a str,
    pub ota_state: &'a str,
}

const _: () = assert!(core::mem::size_of::<OtaStateIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<OtaStateOut<'_>>() <= 128);

pub const fn default_ota_state_policy() -> OtaStatePolicy<'static> {
    OtaStatePolicy {
        flags: FlagDecisionPolicy {
            rows: DEFAULT_OTA_STATE_ROWS,
            required_mask: 0,
            enforce_mask: false,
            deny_on_empty_mask: false,
        },
        source_labels: DEFAULT_OTA_STATE_SOURCE_LABELS,
        forced_states: DEFAULT_OTA_STATE_FORCED_CODES,
    }
}

pub fn ota_state_resolve<'a>(
    policy: &OtaStatePolicy<'a>,
    input: OtaStateIn<'a>,
) -> Result<OtaStateOut<'a>, String> {
    let idle_with_manifest = logic::and(
        cmp::eq(input.stage_ota_state, "IDLE"),
        input.has_available_manifest,
    );
    let decided = decide_tagged_flags(
        &policy.flags,
        Tagged {
            value: [input.installing, input.checking, idle_with_manifest],
            payload: input.stage_ota_state,
        },
    )?;
    let source_code = decided.value;
    let source = lut::map_key_or(policy.source_labels, &source_code, "stage-mapped")
        .map_err(str::to_string)?;
    let forced = lut::lookup_value(policy.forced_states, &source_code)
        .map_err(str::to_string)?
        .flatten();
    let ota_state = forced.unwrap_or(decided.payload);
    Ok(OtaStateOut {
        source_code,
        source,
        ota_state,
    })
}

// -----------------------------------------------------------------------------
// 2. App Update Candidate Priority Policy
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateNetworkClass {
    FallbackUnparsed = 0,
    TailscalePriority = 1,
    LanDirectPriority = 2,
    RelayInjectedPriority = 3,
    PublicRemotePriority = 4,
}

// @table:decisions id=l1_agent_delivery.app_update_candidate_priority hit=unique
// Wire order: [url_valid, is_tailscale_network, is_private_lan_or_loopback, is_relay_injected]
pub const DEFAULT_CANDIDATE_PRIORITY_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow {
        when: [NOT, ANY, ANY, ANY],
        out: CandidateNetworkClass::FallbackUnparsed as u16,
    },
    FlagRow {
        when: [IS, IS, ANY, ANY],
        out: CandidateNetworkClass::TailscalePriority as u16,
    },
    FlagRow {
        when: [IS, NOT, IS, ANY],
        out: CandidateNetworkClass::LanDirectPriority as u16,
    },
    FlagRow {
        when: [IS, NOT, NOT, IS],
        out: CandidateNetworkClass::RelayInjectedPriority as u16,
    },
    FlagRow {
        when: [IS, NOT, NOT, NOT],
        out: CandidateNetworkClass::PublicRemotePriority as u16,
    },
];

pub const DEFAULT_CANDIDATE_CLASS_LABELS: &[(u16, &str)] = &[
    (
        CandidateNetworkClass::FallbackUnparsed as u16,
        "fallback-unparsed",
    ),
    (
        CandidateNetworkClass::TailscalePriority as u16,
        "tailscale-priority",
    ),
    (
        CandidateNetworkClass::LanDirectPriority as u16,
        "lan-direct-priority",
    ),
    (
        CandidateNetworkClass::RelayInjectedPriority as u16,
        "relay-injected-priority",
    ),
    (
        CandidateNetworkClass::PublicRemotePriority as u16,
        "public-remote-priority",
    ),
];

pub const DEFAULT_CANDIDATE_RANK_TABLE: &[(u16, u8)] = &[
    (CandidateNetworkClass::FallbackUnparsed as u16, 3),
    (CandidateNetworkClass::TailscalePriority as u16, 1),
    (CandidateNetworkClass::LanDirectPriority as u16, 0),
    (CandidateNetworkClass::RelayInjectedPriority as u16, 2),
    (CandidateNetworkClass::PublicRemotePriority as u16, 3),
];

pub const DEFAULT_CANDIDATE_SCOPE_POLICY: ScopePrefixTable<'static> = ScopePrefixTable {
    allowed_prefixes: &[],
    default_duration_unit_ms: 1_000,
    cidr_network: TAILSCALE_CIDR,
    cidr_prefix_len: TAILSCALE_PREFIX_LEN,
    empty_prefix_allows_all: true,
    reject_parent_traversal: false,
};

#[derive(Debug, Clone, Copy)]
pub struct CandidatePriorityPolicy<'a> {
    pub flags: FlagDecisionPolicy<'a, u16, 4>,
    pub class_labels: &'a [(u16, &'a str)],
    pub ranks: &'a [(u16, u8)],
    pub scope: ScopePrefixTable<'a>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CandidatePriorityIn<'a> {
    pub manifest_url: &'a str,
    pub manifest_source: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CandidatePriorityOut<'a> {
    pub class_code: u16,
    pub network_class: &'a str,
    pub rank: u8,
}

const _: () = assert!(core::mem::size_of::<CandidatePriorityIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<CandidatePriorityOut<'_>>() <= 128);

pub const fn default_candidate_priority_policy() -> CandidatePriorityPolicy<'static> {
    CandidatePriorityPolicy {
        flags: FlagDecisionPolicy {
            rows: DEFAULT_CANDIDATE_PRIORITY_ROWS,
            required_mask: 0,
            enforce_mask: false,
            deny_on_empty_mask: false,
        },
        class_labels: DEFAULT_CANDIDATE_CLASS_LABELS,
        ranks: DEFAULT_CANDIDATE_RANK_TABLE,
        scope: DEFAULT_CANDIDATE_SCOPE_POLICY,
    }
}

fn classify_manifest_host(
    scope: &ScopePrefixTable<'_>,
    raw_url: &str,
) -> (bool, bool, bool) {
    let trimmed = raw_url.trim();
    let scheme_ok = trimmed
        .split_once("://")
        .map_or(false, |(scheme, rest)| {
            logic::and(logic::not(scheme.is_empty()), logic::not(rest.is_empty()))
        });
    let host_opt = mux::mux2_lazy(
        scheme_ok,
        trimmed,
        |u| extract_endpoint_host(scope, u),
        |_| None,
    );
    mux::mux_opt_lazy(
        host_opt,
        |(raw_host, in_tailscale_cidr)| {
            let unbracketed = raw_host
                .strip_prefix('[')
                .and_then(|inner| inner.strip_suffix(']'))
                .unwrap_or(&raw_host);
            let lower = unbracketed.to_ascii_lowercase();
            let valid_host = logic::and(
                logic::not(lower.is_empty()),
                logic::not(lower.bytes().any(|b| b.is_ascii_whitespace())),
            );
            let ipv4_opt = parse_ipv4_octets(&lower);
            let is_private_lan = mux::mux_opt_lazy(
                ipv4_opt,
                |ip| {
                    logic::or3(
                        ipv4_in_cidr(ip, RFC1918_10_NET, 8),
                        ipv4_in_cidr(ip, RFC1918_172_NET, 12),
                        ipv4_in_cidr(ip, RFC1918_192_NET, 16),
                    )
                },
                || false,
            );
            let is_loopback = LOOPBACK_HOSTS.contains(&lower.as_str());
            let is_tailscale = logic::or(
                logic::or3(
                    in_tailscale_cidr,
                    lower.starts_with("fd7a:115c:a1e0:"),
                    lower.ends_with(".ts.net"),
                ),
                lower.ends_with(".tailnet"),
            );
            (
                valid_host,
                is_tailscale,
                logic::or(is_private_lan, is_loopback),
            )
        },
        || (false, false, false),
    )
}

pub fn candidate_priority<'a>(
    policy: &CandidatePriorityPolicy<'a>,
    input: CandidatePriorityIn<'a>,
) -> Result<CandidatePriorityOut<'a>, String> {
    let (url_valid, is_tailscale, is_private_lan_or_loopback) =
        classify_manifest_host(&policy.scope, input.manifest_url);
    let is_relay_injected = cmp::eq(input.manifest_source, "relay-injected");
    let decided = decide_tagged_flags(
        &policy.flags,
        Tagged {
            value: [
                url_valid,
                is_tailscale,
                is_private_lan_or_loopback,
                is_relay_injected,
            ],
            payload: (),
        },
    )?;
    let class_code = decided.value;
    let network_class =
        lut::map_key_or(policy.class_labels, &class_code, "fallback-unparsed")
            .map_err(str::to_string)?;
    let rank = lut::map_key_or(policy.ranks, &class_code, 3u8).map_err(str::to_string)?;
    Ok(CandidatePriorityOut {
        class_code,
        network_class,
        rank,
    })
}

// -----------------------------------------------------------------------------
// 3. App Update Route-Aware Manifest URL Resolution
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteManifestSource {
    PersistedPinnedUrl = 0,
    ServerConnectedTailscaleUrl = 1,
    PersistedFallbackUrl = 2,
    EmptyNoCandidatesForRoute = 3,
    RtcRelayCandidateUrl = 4,
    ExactEndpointCandidateUrl = 5,
    TailscaleRouteCandidateUrl = 6,
    EmptyUnmatchedRoute = 7,
}

// @table:decisions id=l1_agent_delivery.app_update_route_manifest hit=unique
// Wire order: [has_pinned_user_url, has_active_route, is_server_connected_with_tailscale,
//              has_candidates, is_rtc_relay_route, has_exact_endpoint_match, is_tailscale_route]
pub const DEFAULT_ROUTE_MANIFEST_ROWS: &[FlagRow<u16, 7>] = &[
    FlagRow {
        when: [IS, ANY, ANY, ANY, ANY, ANY, ANY],
        out: RouteManifestSource::PersistedPinnedUrl as u16,
    },
    FlagRow {
        when: [NOT, NOT, IS, ANY, ANY, ANY, ANY],
        out: RouteManifestSource::ServerConnectedTailscaleUrl as u16,
    },
    FlagRow {
        when: [NOT, NOT, NOT, ANY, ANY, ANY, ANY],
        out: RouteManifestSource::PersistedFallbackUrl as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY, NOT, ANY, ANY, ANY],
        out: RouteManifestSource::EmptyNoCandidatesForRoute as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY, IS, IS, ANY, ANY],
        out: RouteManifestSource::RtcRelayCandidateUrl as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY, IS, NOT, IS, ANY],
        out: RouteManifestSource::ExactEndpointCandidateUrl as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY, IS, NOT, NOT, IS],
        out: RouteManifestSource::TailscaleRouteCandidateUrl as u16,
    },
    FlagRow {
        when: [NOT, IS, ANY, IS, NOT, NOT, NOT],
        out: RouteManifestSource::EmptyUnmatchedRoute as u16,
    },
];

pub const DEFAULT_ROUTE_MANIFEST_LABELS: &[(u16, &str)] = &[
    (
        RouteManifestSource::PersistedPinnedUrl as u16,
        "persisted-pinned-url",
    ),
    (
        RouteManifestSource::ServerConnectedTailscaleUrl as u16,
        "server-connected-tailscale-url",
    ),
    (
        RouteManifestSource::PersistedFallbackUrl as u16,
        "persisted-fallback-url",
    ),
    (
        RouteManifestSource::EmptyNoCandidatesForRoute as u16,
        "empty-no-candidates-for-route",
    ),
    (
        RouteManifestSource::RtcRelayCandidateUrl as u16,
        "rtc-relay-candidate-url",
    ),
    (
        RouteManifestSource::ExactEndpointCandidateUrl as u16,
        "exact-endpoint-candidate-url",
    ),
    (
        RouteManifestSource::TailscaleRouteCandidateUrl as u16,
        "tailscale-route-candidate-url",
    ),
    (
        RouteManifestSource::EmptyUnmatchedRoute as u16,
        "empty-unmatched-route",
    ),
];

#[derive(Debug, Clone, Copy)]
pub struct RouteManifestPolicy<'a> {
    pub flags: FlagDecisionPolicy<'a, u16, 7>,
    pub source_labels: &'a [(u16, &'a str)],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteManifestIn<'a> {
    pub persisted_url: &'a str,
    pub manifest_source: &'a str,
    pub route_resolved_path: &'a str,
    pub tailscale_candidate_url: &'a str,
    pub relay_candidate_url: &'a str,
    pub exact_endpoint_candidate_url: &'a str,
    pub explicitly_selected: bool,
    pub has_active_route: bool,
    pub has_candidates: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteManifestOut<'a> {
    pub source_code: u16,
    pub source: &'a str,
    pub resolved_url: &'a str,
}

const _: () = assert!(core::mem::size_of::<RouteManifestIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<RouteManifestOut<'_>>() <= 128);

pub const fn default_route_manifest_policy() -> RouteManifestPolicy<'static> {
    RouteManifestPolicy {
        flags: FlagDecisionPolicy {
            rows: DEFAULT_ROUTE_MANIFEST_ROWS,
            required_mask: 0,
            enforce_mask: false,
            deny_on_empty_mask: false,
        },
        source_labels: DEFAULT_ROUTE_MANIFEST_LABELS,
    }
}

pub fn route_manifest<'a>(
    policy: &RouteManifestPolicy<'a>,
    input: RouteManifestIn<'a>,
) -> Result<RouteManifestOut<'a>, String> {
    let has_pinned_user_url = logic::and(
        logic::not(input.persisted_url.is_empty()),
        logic::or3(
            cmp::eq(input.manifest_source, "user-saved"),
            cmp::eq(input.manifest_source, "manual-override"),
            input.explicitly_selected,
        ),
    );
    let is_server_connected_with_tailscale = logic::and(
        cmp::eq(input.manifest_source, "server-connected"),
        logic::not(input.tailscale_candidate_url.is_empty()),
    );
    let is_rtc_relay_route = cmp::eq(input.route_resolved_path, "rtc-relay");
    let has_exact_endpoint_match = logic::not(input.exact_endpoint_candidate_url.is_empty());
    let is_tailscale_route = cmp::eq(input.route_resolved_path, "tailscale");

    let decided = decide_tagged_flags(
        &policy.flags,
        Tagged {
            value: [
                has_pinned_user_url,
                input.has_active_route,
                is_server_connected_with_tailscale,
                input.has_candidates,
                is_rtc_relay_route,
                has_exact_endpoint_match,
                is_tailscale_route,
            ],
            payload: input,
        },
    )?;
    let source_code = decided.value;
    let source = lut::map_key_or(policy.source_labels, &source_code, "empty-unmatched-route")
        .map_err(str::to_string)?;
    let url_slots: &[(u16, &str)] = &[
        (
            RouteManifestSource::PersistedPinnedUrl as u16,
            decided.payload.persisted_url,
        ),
        (
            RouteManifestSource::ServerConnectedTailscaleUrl as u16,
            decided.payload.tailscale_candidate_url,
        ),
        (
            RouteManifestSource::PersistedFallbackUrl as u16,
            decided.payload.persisted_url,
        ),
        (RouteManifestSource::EmptyNoCandidatesForRoute as u16, ""),
        (
            RouteManifestSource::RtcRelayCandidateUrl as u16,
            decided.payload.relay_candidate_url,
        ),
        (
            RouteManifestSource::ExactEndpointCandidateUrl as u16,
            decided.payload.exact_endpoint_candidate_url,
        ),
        (
            RouteManifestSource::TailscaleRouteCandidateUrl as u16,
            decided.payload.tailscale_candidate_url,
        ),
        (RouteManifestSource::EmptyUnmatchedRoute as u16, ""),
    ];
    let resolved_url =
        lut::map_key_or(url_slots, &source_code, "").map_err(str::to_string)?;
    Ok(RouteManifestOut {
        source_code,
        source,
        resolved_url,
    })
}

// -----------------------------------------------------------------------------
// 4. App Update Check Result Projection
// -----------------------------------------------------------------------------

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AvailableManifestDisposition {
    ExposeResolvedManifest = 0,
    ClearAvailableManifest = 1,
    RetainPreviousAvailableManifest = 2,
}

// @table:decisions id=l1_agent_delivery.app_update_check_projection hit=unique
// Wire order: [update_available, is_unsuppressed, manual_check]
pub const DEFAULT_CHECK_PROJECTION_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow {
        when: [NOT, ANY, ANY],
        out: AvailableManifestDisposition::ClearAvailableManifest as u16,
    },
    FlagRow {
        when: [IS, IS, ANY],
        out: AvailableManifestDisposition::ExposeResolvedManifest as u16,
    },
    FlagRow {
        when: [IS, NOT, IS],
        out: AvailableManifestDisposition::ClearAvailableManifest as u16,
    },
    FlagRow {
        when: [IS, NOT, NOT],
        out: AvailableManifestDisposition::RetainPreviousAvailableManifest as u16,
    },
];

pub const DEFAULT_CHECK_DISPOSITION_LABELS: &[(u16, &str)] = &[
    (
        AvailableManifestDisposition::ExposeResolvedManifest as u16,
        "expose-resolved-manifest",
    ),
    (
        AvailableManifestDisposition::ClearAvailableManifest as u16,
        "clear-available-manifest",
    ),
    (
        AvailableManifestDisposition::RetainPreviousAvailableManifest as u16,
        "retain-previous-available-manifest",
    ),
];

#[derive(Debug, Clone, Copy)]
pub struct CheckProjectionPolicy<'a> {
    pub flags: FlagDecisionPolicy<'a, u16, 3>,
    pub disposition_labels: &'a [(u16, &'a str)],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckProjectionIn<'a> {
    pub suppressed_reason: &'a str,
    pub manifest_version_code: u32,
    pub runtime_version_code: u32,
    pub rollback_source_version_code: Option<u32>,
    pub manual_check: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CheckProjectionOut<'a> {
    pub disposition_code: u16,
    pub available_disposition: &'a str,
    pub update_available: bool,
    pub expose_rollback_to_previous: bool,
}

const _: () = assert!(core::mem::size_of::<CheckProjectionIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<CheckProjectionOut<'_>>() <= 128);

pub const fn default_check_projection_policy() -> CheckProjectionPolicy<'static> {
    CheckProjectionPolicy {
        flags: FlagDecisionPolicy {
            rows: DEFAULT_CHECK_PROJECTION_ROWS,
            required_mask: 0,
            enforce_mask: false,
            deny_on_empty_mask: false,
        },
        disposition_labels: DEFAULT_CHECK_DISPOSITION_LABELS,
    }
}

pub fn check_projection<'a>(
    policy: &CheckProjectionPolicy<'a>,
    input: CheckProjectionIn<'a>,
) -> Result<CheckProjectionOut<'a>, String> {
    let update_available = cmp::gt(input.manifest_version_code, input.runtime_version_code);
    let is_unsuppressed = cmp::eq(input.suppressed_reason, "none");
    let expose_rollback_to_previous = input
        .rollback_source_version_code
        .map_or(false, |v| cmp::eq(v, input.runtime_version_code));
    let decided = decide_tagged_flags(
        &policy.flags,
        Tagged {
            value: [update_available, is_unsuppressed, input.manual_check],
            payload: (update_available, expose_rollback_to_previous),
        },
    )?;
    let disposition_code = decided.value;
    let available_disposition = lut::map_key_or(
        policy.disposition_labels,
        &disposition_code,
        "clear-available-manifest",
    )
    .map_err(str::to_string)?;
    Ok(CheckProjectionOut {
        disposition_code,
        available_disposition,
        update_available: decided.payload.0,
        expose_rollback_to_previous: decided.payload.1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ota_state_resolve_covers_all_rows_and_table_swap() {
        let pol = default_ota_state_policy();
        let idle_avail = ota_state_resolve(
            &pol,
            OtaStateIn {
                stage_ota_state: "IDLE",
                installing: false,
                checking: false,
                has_available_manifest: true,
            },
        )
        .unwrap();
        assert_eq!(idle_avail.source, "idle-available-manifest");
        assert_eq!(idle_avail.ota_state, "UPDATE_AVAILABLE");

        let installing = ota_state_resolve(
            &pol,
            OtaStateIn {
                stage_ota_state: "IDLE",
                installing: true,
                checking: true,
                has_available_manifest: true,
            },
        )
        .unwrap();
        assert_eq!(installing.source, "active-installing");
        assert_eq!(installing.ota_state, "DOWNLOADING");

        let checking = ota_state_resolve(
            &pol,
            OtaStateIn {
                stage_ota_state: "IDLE",
                installing: false,
                checking: true,
                has_available_manifest: false,
            },
        )
        .unwrap();
        assert_eq!(checking.source, "active-checking");
        assert_eq!(checking.ota_state, "CHECKING");

        let stage_mapped = ota_state_resolve(
            &pol,
            OtaStateIn {
                stage_ota_state: "UP_TO_DATE",
                installing: false,
                checking: false,
                has_available_manifest: false,
            },
        )
        .unwrap();
        assert_eq!(stage_mapped.source, "stage-mapped");
        assert_eq!(stage_mapped.ota_state, "UP_TO_DATE");

        // Table-swap: override forced state for idle-available-manifest
        const ALT_FORCED: &[(u16, Option<&str>)] = &[
            (OtaStateSource::ActiveInstalling as u16, Some("DOWNLOADING")),
            (OtaStateSource::ActiveChecking as u16, Some("CHECKING")),
            (OtaStateSource::IdleAvailableManifest as u16, Some("INSTALLING")),
            (OtaStateSource::StageMapped as u16, None),
        ];
        let alt_pol = OtaStatePolicy {
            forced_states: ALT_FORCED,
            ..pol
        };
        let swapped = ota_state_resolve(
            &alt_pol,
            OtaStateIn {
                stage_ota_state: "IDLE",
                installing: false,
                checking: false,
                has_available_manifest: true,
            },
        )
        .unwrap();
        assert_eq!(swapped.ota_state, "INSTALLING");
    }

    #[test]
    fn candidate_priority_classifies_all_network_classes_and_table_swap() {
        let pol = default_candidate_priority_policy();
        let ts = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "http://100.88.12.9:43120/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!((ts.network_class, ts.rank), ("tailscale-priority", 1));

        let ts_ipv6 = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "http://[fd7a:115c:a1e0::9]:3333/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!((ts_ipv6.network_class, ts_ipv6.rank), ("tailscale-priority", 1));

        let ts_dns = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "https://studio.tail123.ts.net/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!((ts_dns.network_class, ts_dns.rank), ("tailscale-priority", 1));

        let lan = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "http://192.168.1.20:43120/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!((lan.network_class, lan.rank), ("lan-direct-priority", 0));

        let lan_172 = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "http://172.16.0.5:3333/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!((lan_172.network_class, lan_172.rank), ("lan-direct-priority", 0));

        let public_172 = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "http://172.32.0.5:3333/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!(
            (public_172.network_class, public_172.rank),
            ("public-remote-priority", 3)
        );

        let loopback = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "http://[::1]:3333/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!(
            (loopback.network_class, loopback.rank),
            ("lan-direct-priority", 0)
        );

        let relay = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "https://relay.example.com:18443/relay/updates/latest.json",
                manifest_source: "relay-injected",
            },
        )
        .unwrap();
        assert_eq!((relay.network_class, relay.rank), ("relay-injected-priority", 2));

        let invalid = candidate_priority(
            &pol,
            CandidatePriorityIn {
                manifest_url: "not-a-valid-url",
                manifest_source: "relay-injected",
            },
        )
        .unwrap();
        assert_eq!((invalid.network_class, invalid.rank), ("fallback-unparsed", 3));

        // Table-swap control proof matching wave12-chipspec-runtimes.test.ts:
        // promote Tailscale rank (0) above LAN (1) via cold table.
        const TS_FIRST_RANKS: &[(u16, u8)] = &[
            (CandidateNetworkClass::FallbackUnparsed as u16, 3),
            (CandidateNetworkClass::TailscalePriority as u16, 0),
            (CandidateNetworkClass::LanDirectPriority as u16, 1),
            (CandidateNetworkClass::RelayInjectedPriority as u16, 2),
            (CandidateNetworkClass::PublicRemotePriority as u16, 3),
        ];
        let ts_first_pol = CandidatePriorityPolicy {
            ranks: TS_FIRST_RANKS,
            ..pol
        };
        let swapped = candidate_priority(
            &ts_first_pol,
            CandidatePriorityIn {
                manifest_url: "http://100.88.12.9:43120/latest.json",
                manifest_source: "server-connected",
            },
        )
        .unwrap();
        assert_eq!((swapped.network_class, swapped.rank), ("tailscale-priority", 0));
    }

    #[test]
    fn route_manifest_covers_all_eight_routes_and_table_swap() {
        let pol = default_route_manifest_policy();
        let base = RouteManifestIn {
            persisted_url: "http://192.168.1.20:43120/latest.json",
            manifest_source: "server-connected",
            route_resolved_path: "rtc-relay",
            tailscale_candidate_url: "http://100.88.12.9:43120/latest.json",
            relay_candidate_url: "https://relay-node.internal:43120/latest.json",
            exact_endpoint_candidate_url: "",
            explicitly_selected: false,
            has_active_route: true,
            has_candidates: true,
        };
        let r_relay = route_manifest(&pol, base).unwrap();
        assert_eq!(r_relay.source, "rtc-relay-candidate-url");
        assert_eq!(r_relay.resolved_url, base.relay_candidate_url);

        let r_pinned = route_manifest(
            &pol,
            RouteManifestIn {
                manifest_source: "user-saved",
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_pinned.source, "persisted-pinned-url");
        assert_eq!(r_pinned.resolved_url, base.persisted_url);

        let r_no_route_ts = route_manifest(
            &pol,
            RouteManifestIn {
                has_active_route: false,
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_no_route_ts.source, "server-connected-tailscale-url");
        assert_eq!(r_no_route_ts.resolved_url, base.tailscale_candidate_url);

        let r_fallback = route_manifest(
            &pol,
            RouteManifestIn {
                has_active_route: false,
                tailscale_candidate_url: "",
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_fallback.source, "persisted-fallback-url");
        assert_eq!(r_fallback.resolved_url, base.persisted_url);

        let r_no_cands = route_manifest(
            &pol,
            RouteManifestIn {
                has_candidates: false,
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_no_cands.source, "empty-no-candidates-for-route");
        assert_eq!(r_no_cands.resolved_url, "");

        let r_exact = route_manifest(
            &pol,
            RouteManifestIn {
                route_resolved_path: "lan",
                exact_endpoint_candidate_url: "http://192.168.1.99:3333/latest.json",
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_exact.source, "exact-endpoint-candidate-url");
        assert_eq!(r_exact.resolved_url, "http://192.168.1.99:3333/latest.json");

        let r_ts = route_manifest(
            &pol,
            RouteManifestIn {
                route_resolved_path: "tailscale",
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_ts.source, "tailscale-route-candidate-url");
        assert_eq!(r_ts.resolved_url, base.tailscale_candidate_url);

        let r_unmatched = route_manifest(
            &pol,
            RouteManifestIn {
                route_resolved_path: "lan",
                ..base
            },
        )
        .unwrap();
        assert_eq!(r_unmatched.source, "empty-unmatched-route");
        assert_eq!(r_unmatched.resolved_url, "");

        // Table-swap: route relay branch to tailscale URL instead
        const ALT_ROWS: &[FlagRow<u16, 7>] = &[FlagRow {
            when: [NOT, IS, ANY, IS, IS, ANY, ANY],
            out: RouteManifestSource::TailscaleRouteCandidateUrl as u16,
        }];
        let alt_pol = RouteManifestPolicy {
            flags: FlagDecisionPolicy {
                rows: ALT_ROWS,
                ..pol.flags
            },
            ..pol
        };
        let swapped = route_manifest(&alt_pol, base).unwrap();
        assert_eq!(swapped.source, "tailscale-route-candidate-url");
        assert_eq!(swapped.resolved_url, base.tailscale_candidate_url);
    }

    #[test]
    fn check_projection_covers_all_dispositions_rollback_and_table_swap() {
        let pol = default_check_projection_policy();
        let suppressed_manual = CheckProjectionIn {
            suppressed_reason: "skipped-version",
            manifest_version_code: 120,
            runtime_version_code: 119,
            rollback_source_version_code: Some(119),
            manual_check: true,
        };
        let out_manual = check_projection(&pol, suppressed_manual).unwrap();
        assert!(out_manual.update_available);
        assert!(out_manual.expose_rollback_to_previous);
        assert_eq!(out_manual.available_disposition, "clear-available-manifest");

        let out_auto = check_projection(
            &pol,
            CheckProjectionIn {
                manual_check: false,
                rollback_source_version_code: None,
                ..suppressed_manual
            },
        )
        .unwrap();
        assert!(!out_auto.expose_rollback_to_previous);
        assert_eq!(
            out_auto.available_disposition,
            "retain-previous-available-manifest"
        );

        let out_unsuppressed = check_projection(
            &pol,
            CheckProjectionIn {
                suppressed_reason: "none",
                ..suppressed_manual
            },
        )
        .unwrap();
        assert_eq!(out_unsuppressed.available_disposition, "expose-resolved-manifest");

        let out_no_update = check_projection(
            &pol,
            CheckProjectionIn {
                manifest_version_code: 119,
                suppressed_reason: "none",
                ..suppressed_manual
            },
        )
        .unwrap();
        assert!(!out_no_update.update_available);
        assert_eq!(out_no_update.available_disposition, "clear-available-manifest");

        // Table-swap matching wave12-chipspec-runtimes.test.ts:
        // manual check overrides suppressed version and exposes manifest.
        const MANUAL_OVERRIDE_ROWS: &[FlagRow<u16, 3>] = &[
            FlagRow {
                when: [NOT, ANY, ANY],
                out: AvailableManifestDisposition::ClearAvailableManifest as u16,
            },
            FlagRow {
                when: [IS, IS, ANY],
                out: AvailableManifestDisposition::ExposeResolvedManifest as u16,
            },
            FlagRow {
                when: [IS, NOT, IS],
                out: AvailableManifestDisposition::ExposeResolvedManifest as u16,
            },
            FlagRow {
                when: [IS, NOT, NOT],
                out: AvailableManifestDisposition::RetainPreviousAvailableManifest as u16,
            },
        ];
        let alt_pol = CheckProjectionPolicy {
            flags: FlagDecisionPolicy {
                rows: MANUAL_OVERRIDE_ROWS,
                ..pol.flags
            },
            ..pol
        };
        assert_eq!(
            check_projection(&alt_pol, suppressed_manual)
                .unwrap()
                .available_disposition,
            "expose-resolved-manifest"
        );
    }
}
