// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic, lut, mux,
    parse_gate::PrefixRouteRow,
};
use zterm_v3_l0::{
    check_path_scope, decide_flag_priority, eval_protocol_gate, lookup_protocol_route,
    ProtocolFrameIn, ProtocolGateOut, ProtocolNegotiationTable, ScopeCheckOut, ScopePortIn,
    ScopePrefixTable,
};
use zterm_v3_protocol::{TerminalErrorCode, PROTOCOL_MAJOR_VERSION, WIRE_MAGIC};

pub const MUX_ROUTING_CHIP_ID: &str = "l1.transport_mux.routing";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MuxWireLane {
    Handshake,
    ControlTarget,
    SessionChannel,
    BinaryData,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialDomain {
    RelaySignalToken,
    DaemonAuthToken,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialTargetSurface {
    RelaySignaling,
    DaemonRpc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorDisposition {
    ReconnectTransport,
    CloseChannelOnly,
    KeepTransportAlive,
}

// @table:protocols id=zterm_v3_l1_transport_mux.mux_frame_routes direction=wire_in
pub const MUX_FRAME_ROUTES: &[PrefixRouteRow<u16>] = &[
    PrefixRouteRow { prefix: b"mux-hello", action: 1 },
    PrefixRouteRow { prefix: b"mux-target-", action: 2 },
    PrefixRouteRow { prefix: b"mux-channel-message", action: 3 },
    PrefixRouteRow { prefix: b"mux-channel-open", action: 3 },
    PrefixRouteRow { prefix: b"mux-channel-close", action: 3 },
    PrefixRouteRow { prefix: b"mux-channel-binary", action: 4 },
];

// @table:protocols id=zterm_v3_l1_transport_mux.wire_lane_codes direction=wire
pub const WIRE_LANE_BY_CODE: &[(u16, MuxWireLane)] = &[
    (1, MuxWireLane::Handshake),
    (2, MuxWireLane::ControlTarget),
    (3, MuxWireLane::SessionChannel),
    (4, MuxWireLane::BinaryData),
];

// @table:decisions id=zterm_v3_l1_transport_mux.credential_isolation_rules hit=ordered
pub const CREDENTIAL_ISOLATION_RULES: &[FlagRow<bool, 3>] = &[
    // [is_relay_signal_token, signal_url_from_relay, targets_daemon_rpc]
    FlagRow { when: [IS, IS, NOT], out: true },
    FlagRow { when: [IS, NOT, ANY], out: false },
    FlagRow { when: [IS, ANY, IS], out: false },
    FlagRow { when: [NOT, ANY, IS], out: true },
    FlagRow { when: [NOT, ANY, NOT], out: false },
];

pub const DEFAULT_CREDENTIAL_ISOLATION_POLICY: FlagRowPolicy<'static, bool, 3> =
    FlagRowPolicy { rules: CREDENTIAL_ISOLATION_RULES };

// @table:decisions id=zterm_v3_l1_transport_mux.error_disposition_rules hit=ordered
pub const ERROR_DISPOSITION_RULES: &[FlagRow<ErrorDisposition, 3>] = &[
    // [is_transport_closed, is_channel_closed, open_congestion]
    FlagRow { when: [IS, ANY, ANY], out: ErrorDisposition::ReconnectTransport },
    FlagRow { when: [NOT, IS, ANY], out: ErrorDisposition::CloseChannelOnly },
    FlagRow { when: [NOT, NOT, IS], out: ErrorDisposition::KeepTransportAlive },
    FlagRow { when: [NOT, NOT, NOT], out: ErrorDisposition::KeepTransportAlive },
];

pub const DEFAULT_ERROR_DISPOSITION_POLICY: FlagRowPolicy<'static, ErrorDisposition, 3> =
    FlagRowPolicy { rules: ERROR_DISPOSITION_RULES };

pub const DEFAULT_MUX_PROTOCOL_POLICY: ProtocolNegotiationTable<'static, u16> =
    ProtocolNegotiationTable {
        magic: WIRE_MAGIC,
        routes: MUX_FRAME_ROUTES,
        required_major: PROTOCOL_MAJOR_VERSION as u64,
        min_minor: 0,
        min_payload_len: 9,
    };

pub const DEFAULT_CREDENTIAL_SCOPE_POLICY: ScopePrefixTable<'static> = ScopePrefixTable {
    allowed_prefixes: &["relay", "daemon"],
    default_duration_unit_ms: 1_000,
    cidr_network: [100, 64, 0, 0],
    cidr_prefix_len: 10,
    empty_prefix_allows_all: false,
    reject_parent_traversal: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MuxFrameRouteOut {
    pub gate: ProtocolGateOut,
    pub lane: MuxWireLane,
    pub is_control_plane: bool,
    pub is_data_plane: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportErrorClassIn {
    pub is_transport_closed: bool,
    pub is_channel_closed: bool,
    pub open_congestion: bool,
    pub transport_generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportErrorClassOut {
    pub disposition: ErrorDisposition,
    pub error_code: Option<TerminalErrorCode>,
    pub should_reconnect: bool,
    pub close_channel_only: bool,
    pub transport_stays_open: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CredentialCheckIn<'a> {
    pub domain: CredentialDomain,
    pub target_surface: CredentialTargetSurface,
    pub signal_url_from_relay: bool,
    pub scope_path: &'a str,
    pub endpoint: &'a str,
    pub ttl_token: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CredentialCheckOut {
    pub scope: ScopeCheckOut,
    pub domain_allowed: bool,
    pub admitted: bool,
}

const _: () = assert!(core::mem::size_of::<MuxFrameRouteOut>() <= 128);
const _: () = assert!(core::mem::size_of::<TransportErrorClassIn>() <= 128);
const _: () = assert!(core::mem::size_of::<TransportErrorClassOut>() <= 128);
const _: () = assert!(core::mem::size_of::<CredentialCheckIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<CredentialCheckOut>() <= 128);

pub fn route_mux_wire_frame(
    policy: &ProtocolNegotiationTable<'_, u16>,
    frame: ProtocolFrameIn<'_>,
) -> Result<MuxFrameRouteOut, &'static str> {
    let gate = eval_protocol_gate(policy, frame)?;
    let lane = lut::lookup_value(WIRE_LANE_BY_CODE, &gate.route_code)?
        .ok_or("MUX_LANE_UNKNOWN")?;
    let is_control_plane = logic::or(
        cmp::eq(lane, MuxWireLane::Handshake),
        cmp::eq(lane, MuxWireLane::ControlTarget),
    );
    let is_data_plane = logic::or(
        cmp::eq(lane, MuxWireLane::SessionChannel),
        cmp::eq(lane, MuxWireLane::BinaryData),
    );
    Ok(MuxFrameRouteOut {
        gate,
        lane,
        is_control_plane,
        is_data_plane,
    })
}

pub fn lookup_mux_lane_prefix<'a>(
    policy: &'a ProtocolNegotiationTable<'a, u16>,
    route_code: u16,
) -> Result<&'a PrefixRouteRow<u16>, &'static str> {
    lookup_protocol_route(policy, route_code)
}

pub fn classify_transport_error(
    error_rules: &FlagRowPolicy<'_, ErrorDisposition, 3>,
    input: TransportErrorClassIn,
) -> Result<TransportErrorClassOut, &'static str> {
    let disposition = decide_flag_priority(
        error_rules,
        [input.is_transport_closed, input.is_channel_closed, input.open_congestion],
    )?;

    let error_code = mux::mux2(
        input.is_transport_closed,
        Some(TerminalErrorCode::TransportClosed),
        mux::mux2(
            input.is_channel_closed,
            Some(TerminalErrorCode::TerminalChannelClosed),
            None,
        ),
    );

    // Hard invariant: OPEN congestion never triggers reconnect.
    let should_reconnect = logic::and(
        logic::not(input.open_congestion),
        cmp::eq(disposition, ErrorDisposition::ReconnectTransport),
    );
    let close_channel_only = cmp::eq(disposition, ErrorDisposition::CloseChannelOnly);
    let transport_stays_open = logic::not(should_reconnect);

    Ok(TransportErrorClassOut {
        disposition,
        error_code,
        should_reconnect,
        close_channel_only,
        transport_stays_open,
    })
}

pub fn check_credential_domain_isolation(
    isolation_rules: &FlagRowPolicy<'_, bool, 3>,
    scope_policy: &ScopePrefixTable<'_>,
    input: CredentialCheckIn<'_>,
) -> Result<CredentialCheckOut, &'static str> {
    let domain_allowed = decide_flag_priority(
        isolation_rules,
        [
            cmp::eq(input.domain, CredentialDomain::RelaySignalToken),
            input.signal_url_from_relay,
            cmp::eq(input.target_surface, CredentialTargetSurface::DaemonRpc),
        ],
    )?;
    let scope = check_path_scope(
        scope_policy,
        ScopePortIn {
            path: input.scope_path,
            endpoint: input.endpoint,
            duration_token: input.ttl_token,
        },
    );
    let admitted = logic::and3(domain_allowed, scope.path_allowed, scope.host_valid);
    Ok(CredentialCheckOut {
        scope,
        domain_allowed,
        admitted,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mux_frame_routing_separates_control_and_data_lanes() {
        let ctrl = route_mux_wire_frame(
            &DEFAULT_MUX_PROTOCOL_POLICY,
            ProtocolFrameIn {
                frame: b"ZTV3mux-target-message:ok",
                version_text: "v3.0.0",
                payload_offset: 4,
                payload_len: 21,
            },
        )
        .unwrap();
        assert_eq!(ctrl.lane, MuxWireLane::ControlTarget);
        assert!(ctrl.is_control_plane && !ctrl.is_data_plane);

        let bin = route_mux_wire_frame(
            &DEFAULT_MUX_PROTOCOL_POLICY,
            ProtocolFrameIn {
                frame: b"ZTV3mux-channel-binary:ok",
                version_text: "v3.0.0",
                payload_offset: 4,
                payload_len: 21,
            },
        )
        .unwrap();
        assert_eq!(bin.lane, MuxWireLane::BinaryData);
        assert!(!bin.is_control_plane && bin.is_data_plane);

        let bad_ver = route_mux_wire_frame(
            &DEFAULT_MUX_PROTOCOL_POLICY,
            ProtocolFrameIn {
                frame: b"ZTV3mux-hello:ok",
                version_text: "v2.9.0",
                payload_offset: 4,
                payload_len: 12,
            },
        );
        assert_eq!(bad_ver.unwrap_err(), "PROTOCOL_VERSION_REJECTED");
    }

    #[test]
    fn transport_errors_stay_separate_and_open_congestion_never_reconnects() {
        let loss = classify_transport_error(
            &DEFAULT_ERROR_DISPOSITION_POLICY,
            TransportErrorClassIn {
                is_transport_closed: true,
                is_channel_closed: false,
                open_congestion: false,
                transport_generation: 7,
            },
        )
        .unwrap();
        assert_eq!(loss.error_code, Some(TerminalErrorCode::TransportClosed));
        assert!(loss.should_reconnect && !loss.close_channel_only);

        let chan = classify_transport_error(
            &DEFAULT_ERROR_DISPOSITION_POLICY,
            TransportErrorClassIn {
                is_transport_closed: false,
                is_channel_closed: true,
                open_congestion: false,
                transport_generation: 7,
            },
        )
        .unwrap();
        assert_eq!(chan.error_code, Some(TerminalErrorCode::TerminalChannelClosed));
        assert!(!chan.should_reconnect && chan.close_channel_only && chan.transport_stays_open);

        let congested = classify_transport_error(
            &DEFAULT_ERROR_DISPOSITION_POLICY,
            TransportErrorClassIn {
                is_transport_closed: false,
                is_channel_closed: false,
                open_congestion: true,
                transport_generation: 7,
            },
        )
        .unwrap();
        assert_eq!(congested.disposition, ErrorDisposition::KeepTransportAlive);
        assert!(!congested.should_reconnect && congested.transport_stays_open);

        // Table swap attempting to reconnect on congestion is still blocked by the hard invariant.
        const RECONNECT_ON_CONGESTION: &[FlagRow<ErrorDisposition, 3>] = &[
            FlagRow { when: [ANY, ANY, ANY], out: ErrorDisposition::ReconnectTransport },
        ];
        let swapped = classify_transport_error(
            &FlagRowPolicy { rules: RECONNECT_ON_CONGESTION },
            TransportErrorClassIn {
                is_transport_closed: false,
                is_channel_closed: false,
                open_congestion: true,
                transport_generation: 7,
            },
        )
        .unwrap();
        assert!(!swapped.should_reconnect);
    }

    #[test]
    fn credential_domains_reject_cross_surface_token_reuse() {
        let valid_signal = check_credential_domain_isolation(
            &DEFAULT_CREDENTIAL_ISOLATION_POLICY,
            &DEFAULT_CREDENTIAL_SCOPE_POLICY,
            CredentialCheckIn {
                domain: CredentialDomain::RelaySignalToken,
                target_surface: CredentialTargetSurface::RelaySignaling,
                signal_url_from_relay: true,
                scope_path: "relay/signal",
                endpoint: "100.77.11.8:8443",
                ttl_token: "30",
            },
        )
        .unwrap();
        assert!(valid_signal.admitted && valid_signal.domain_allowed && valid_signal.scope.in_cidr);

        let leaked_to_daemon = check_credential_domain_isolation(
            &DEFAULT_CREDENTIAL_ISOLATION_POLICY,
            &DEFAULT_CREDENTIAL_SCOPE_POLICY,
            CredentialCheckIn {
                domain: CredentialDomain::RelaySignalToken,
                target_surface: CredentialTargetSurface::DaemonRpc,
                signal_url_from_relay: true,
                scope_path: "daemon/rpc",
                endpoint: "100.77.11.8:8443",
                ttl_token: "30",
            },
        )
        .unwrap();
        assert!(!leaked_to_daemon.domain_allowed && !leaked_to_daemon.admitted);

        let unverified_origin = check_credential_domain_isolation(
            &DEFAULT_CREDENTIAL_ISOLATION_POLICY,
            &DEFAULT_CREDENTIAL_SCOPE_POLICY,
            CredentialCheckIn {
                domain: CredentialDomain::RelaySignalToken,
                target_surface: CredentialTargetSurface::RelaySignaling,
                signal_url_from_relay: false,
                scope_path: "relay/signal",
                endpoint: "100.77.11.8:8443",
                ttl_token: "30",
            },
        )
        .unwrap();
        assert!(!unverified_origin.domain_allowed && !unverified_origin.admitted);
    }
}
