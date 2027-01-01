//! Canonical zterm v3 governance tables (`@table:permissions` and `@table:protocols`).
//!
//! Strictly obeys AppSDK Table Standard v1:
//! - Uses ONLY canonical plural `@table:*` kinds (`permissions`, `protocols`; route/HTTP dispatch
//!   tables live under `@table:protocols`, never the deprecated `routes` alias).
//! - Reuses `PrefixRouteRow`, `AliasRow`, and tuple slices `&[(K, V)]` with zero bespoke
//!   2-field KV, single-field, or FSM wrapper structs.

use pipeline_runtime::operators::{
    identity::{canonical_key, AliasRow},
    lut,
    parse_gate::{prefix_route_lut, PrefixRouteRow},
};
pub use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, REQUIRED_V3_CAPABILITIES, REX_API_REVISION};

// -----------------------------------------------------------------------------
// Authorization Matrix (@table:permissions)
// Fixed 5-column tuple: (actor, channel, target, effect, guard)
// -----------------------------------------------------------------------------

// @table:permissions id=zterm_v3_config.permissions
pub const PERMISSIONS: &[(&str, &str, &str, &str, &str)] = &[
    ("client-app", "mux-target", "session.catalog", "allow", "v3_handshake_accepted"),
    ("client-app", "mux-target", "session.manage", "allow", "daemon_auth_token"),
    ("client-app", "mux-target", "remote-window.signal", "allow", "daemon_auth_token"),
    ("client-app", "mux-target", "schedule.manage", "allow", "daemon_auth_token"),
    ("client-app", "mux-channel", "terminal.io", "allow", "channel_opened"),
    ("client-app", "mux-channel", "terminal.resize", "allow", "adaptive_width_lease"),
    ("client-app", "mux-channel", "file.transfer", "allow", "path_within_scope"),
    ("agent-cli", "http-v1", "deliveries.write", "allow", "daemon_auth_token"),
    ("agent-cli", "http-v1", "file-hub.manage", "allow", "daemon_auth_token"),
    ("relay-peer", "relay-signal", "ice.signal", "allow", "relay_signal_token_only"),
    ("relay-peer", "daemon-rpc", "session.manage", "deny", "credential_domain_isolated"),
    ("unverified-client", "mux-target", "*", "deny", "handshake_fail_closed"),
];

// -----------------------------------------------------------------------------
// Wire & HTTP Routing (@table:protocols — canonical home for routes)
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApiRouteTarget {
    Health,
    Status,
    Deliveries,
    FileHub,
    Apps,
    Messages,
    AuthStatus,
}

// @table:protocols id=zterm_v3_config.api_routes direction=http_in
pub const API_PREFIX_ROUTES: &[PrefixRouteRow<ApiRouteTarget>] = &[
    PrefixRouteRow { prefix: b"/v1/health", action: ApiRouteTarget::Health },
    PrefixRouteRow { prefix: b"/v1/status", action: ApiRouteTarget::Status },
    PrefixRouteRow { prefix: b"/api/v1/deliveries", action: ApiRouteTarget::Deliveries },
    PrefixRouteRow { prefix: b"/v1/file-hub", action: ApiRouteTarget::FileHub },
    PrefixRouteRow { prefix: b"/v1/apps", action: ApiRouteTarget::Apps },
    PrefixRouteRow { prefix: b"/v1/messages", action: ApiRouteTarget::Messages },
    PrefixRouteRow { prefix: b"/v1/auth/status", action: ApiRouteTarget::AuthStatus },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxLaneTarget {
    TargetControl,
    SessionChannel,
    BinaryChannel,
}

// @table:protocols id=zterm_v3_config.mux_lane_routes direction=wire_in
pub const MUX_LANE_PREFIX_ROUTES: &[PrefixRouteRow<MuxLaneTarget>] = &[
    PrefixRouteRow { prefix: b"mux-target-", action: MuxLaneTarget::TargetControl },
    PrefixRouteRow { prefix: b"mux-channel-message", action: MuxLaneTarget::SessionChannel },
    PrefixRouteRow { prefix: b"mux-channel-open", action: MuxLaneTarget::SessionChannel },
    PrefixRouteRow { prefix: b"mux-channel-close", action: MuxLaneTarget::SessionChannel },
    PrefixRouteRow { prefix: b"mux-channel-binary", action: MuxLaneTarget::BinaryChannel },
];

// @table:protocols id=zterm_v3_config.transport_tier_aliases direction=req_in
pub const TRANSPORT_TIER_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "local", canonical: "lan" },
    AliasRow { alias: "udp", canonical: "udp-direct" },
    AliasRow { alias: "webrtc-direct", canonical: "rtc-direct" },
    AliasRow { alias: "ts", canonical: "tailscale" },
    AliasRow { alias: "relay", canonical: "rtc-relay" },
    AliasRow { alias: "webrtc-relay", canonical: "rtc-relay" },
];

// @table:protocols id=zterm_v3_config.ice_route_priority direction=net_route
pub const ICE_ROUTE_PRIORITY: &[(&str, u8)] = &[
    ("lan", 1),
    ("udp-direct", 2),
    ("rtc-direct", 3),
    ("tailscale", 4),
    ("rtc-relay", 5),
];

// @table:protocols id=zterm_v3_config.credential_domains direction=auth
pub const CREDENTIAL_DOMAINS: &[(&str, &str)] = &[
    ("relay.signal_token", "signal_url_from_relay"),
    ("daemon.auth_token", "daemon_rpc"),
];

pub fn resolve_api_route(path: &str) -> Result<ApiRouteTarget, &'static str> {
    prefix_route_lut(API_PREFIX_ROUTES, path.as_bytes())
}

pub fn resolve_transport_tier_priority(raw_tier: &str) -> Result<Option<u8>, &'static str> {
    let canonical = canonical_key(raw_tier, TRANSPORT_TIER_ALIASES)?;
    lut::lookup_value(ICE_ROUTE_PRIORITY, &canonical.as_str())
}

pub fn resolve_credential_domain(token_kind: &str) -> Result<Option<&'static str>, &'static str> {
    lut::lookup_value(CREDENTIAL_DOMAINS, &token_kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mux_lane_prefix_routes_are_disjoint_and_unique() {
        assert_eq!(prefix_route_lut(MUX_LANE_PREFIX_ROUTES, b"mux-target-message"), Ok(MuxLaneTarget::TargetControl));
        assert_eq!(prefix_route_lut(MUX_LANE_PREFIX_ROUTES, b"mux-channel-message"), Ok(MuxLaneTarget::SessionChannel));
        assert_eq!(prefix_route_lut(MUX_LANE_PREFIX_ROUTES, b"mux-channel-binary"), Ok(MuxLaneTarget::BinaryChannel));
        assert!(prefix_route_lut(MUX_LANE_PREFIX_ROUTES, b"legacy-raw-frame").is_err());
    }

    #[test]
    fn api_prefix_routes_dispatch_canonically() {
        assert_eq!(resolve_api_route("/v1/health"), Ok(ApiRouteTarget::Health));
        assert_eq!(resolve_api_route("/api/v1/deliveries/item-1"), Ok(ApiRouteTarget::Deliveries));
        assert_eq!(resolve_api_route("/v1/file-hub/items"), Ok(ApiRouteTarget::FileHub));
        assert!(resolve_api_route("/legacy/unknown").is_err());
    }

    #[test]
    fn ice_route_priority_follows_exact_canonical_order() {
        let lan = resolve_transport_tier_priority("local").unwrap();
        let udp = resolve_transport_tier_priority("udp").unwrap();
        let rtc_direct = resolve_transport_tier_priority("webrtc-direct").unwrap();
        let ts = resolve_transport_tier_priority("ts").unwrap();
        let relay = resolve_transport_tier_priority("relay").unwrap();
        assert_eq!((lan, udp, rtc_direct, ts, relay), (Some(1), Some(2), Some(3), Some(4), Some(5)));
    }

    #[test]
    fn governance_binds_v3_protocol_version_ssot() {
        assert_eq!(PROTOCOL_MAJOR_VERSION, 3);
        assert_eq!(REX_API_REVISION, 24);
        assert!(REQUIRED_V3_CAPABILITIES.contains(&"control-data-split"));
    }

    #[test]
    fn credential_domains_stay_strictly_isolated() {
        let signal = resolve_credential_domain("relay.signal_token").unwrap();
        let daemon = resolve_credential_domain("daemon.auth_token").unwrap();
        assert_eq!(signal, Some("signal_url_from_relay"));
        assert_eq!(daemon, Some("daemon_rpc"));
        assert_ne!(signal, daemon);
    }
}
