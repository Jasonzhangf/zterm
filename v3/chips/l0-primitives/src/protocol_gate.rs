// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp, logic, lut, mux,
    parse_gate::{
        bounds_slice_gate, magic_header_check, parse_semver_core, prefix_route_lut, PrefixRouteRow,
    },
};

pub const PROTOCOL_GATE_CHIP_ID: &str = "l0.protocol_gate";

#[derive(Debug, Clone, Copy)]
pub struct ProtocolNegotiationTable<'a, A: Copy> {
    pub magic: &'a [u8],
    pub routes: &'a [PrefixRouteRow<A>],
    pub required_major: u64,
    pub min_minor: u64,
    pub min_payload_len: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtocolFrameIn<'a> {
    pub frame: &'a [u8],
    pub version_text: &'a str,
    pub payload_offset: usize,
    pub payload_len: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProtocolGateOut {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub slice_len: usize,
    pub route_code: u16,
    pub admitted: bool,
}

const _: () = assert!(core::mem::size_of::<ProtocolFrameIn<'_>>() <= 64);
const _: () = assert!(core::mem::size_of::<ProtocolGateOut>() <= 64);

pub fn eval_protocol_gate(
    policy: &ProtocolNegotiationTable<'_, u16>,
    input: ProtocolFrameIn<'_>,
) -> Result<ProtocolGateOut, &'static str> {
    magic_header_check(input.frame, policy.magic)?;
    let (major, minor, patch) = parse_semver_core(input.version_text)?;
    let ver_ok = logic::and(
        cmp::eq(major, policy.required_major),
        cmp::ge(minor, policy.min_minor),
    );
    mux::require(ver_ok, "PROTOCOL_VERSION_REJECTED")?;
    let payload = bounds_slice_gate(input.frame, input.payload_offset, input.payload_len)?;
    let len_ok = cmp::ge(payload.len(), policy.min_payload_len);
    mux::require(len_ok, "PROTOCOL_PAYLOAD_TOO_SHORT")?;
    let route_code = prefix_route_lut(policy.routes, payload)?;
    Ok(ProtocolGateOut {
        major,
        minor,
        patch,
        slice_len: payload.len(),
        route_code,
        admitted: true,
    })
}

pub fn lookup_protocol_route<'a, A: Copy + PartialEq>(
    policy: &ProtocolNegotiationTable<'a, A>,
    target_action: A,
) -> Result<&'a PrefixRouteRow<A>, &'static str> {
    lut::lookup_unique(policy.routes, |row| row.action == target_action)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_magic_version_and_route() {
        const ROUTES_A: &[PrefixRouteRow<u16>] = &[
            PrefixRouteRow { prefix: b"AA:", action: 11 },
            PrefixRouteRow { prefix: b"BB:", action: 22 },
        ];
        const ROUTES_B: &[PrefixRouteRow<u16>] = &[
            PrefixRouteRow { prefix: b"AA:", action: 77 },
            PrefixRouteRow { prefix: b"BB:", action: 88 },
        ];
        let pol_a = ProtocolNegotiationTable {
            magic: b"HDR!",
            routes: ROUTES_A,
            required_major: 3,
            min_minor: 0,
            min_payload_len: 3,
        };
        let pol_b = ProtocolNegotiationTable {
            routes: ROUTES_B,
            ..pol_a
        };
        let strict_ver = ProtocolNegotiationTable {
            required_major: 4,
            ..pol_a
        };
        let frame_in = ProtocolFrameIn {
            frame: b"HDR!AA:ok",
            version_text: "v3.1.0",
            payload_offset: 4,
            payload_len: 5,
        };
        let out_a = eval_protocol_gate(&pol_a, frame_in).unwrap();
        let out_b = eval_protocol_gate(&pol_b, frame_in).unwrap();
        assert_eq!((out_a.route_code, out_a.slice_len, out_a.major), (11, 5, 3));
        assert_eq!(out_b.route_code, 77);
        assert_eq!(
            eval_protocol_gate(&strict_ver, frame_in).unwrap_err(),
            "PROTOCOL_VERSION_REJECTED"
        );
        assert_eq!(lookup_protocol_route(&pol_b, 88).unwrap().prefix, b"BB:");
    }
}
