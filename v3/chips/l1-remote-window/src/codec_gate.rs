// @chip:circuit-pure
use pipeline_runtime::operators::{
    logic, lut, mux,
    parse_gate::PrefixRouteRow,
};
use zterm_v3_l0::protocol_gate::{eval_protocol_gate, ProtocolFrameIn, ProtocolNegotiationTable};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, WIRE_MAGIC};

pub const CODEC_GATE_CHIP_ID: &str = "l1.remote_window.codec_gate";

// @table:protocols id=zterm_v3_l1_remote_window.codec_prefix_routes direction=wire_in
pub const CODEC_PREFIX_ROUTES: &[PrefixRouteRow<u16>] = &[
    PrefixRouteRow { prefix: b"H264", action: 1 },
    PrefixRouteRow { prefix: b"H265", action: 2 },
    PrefixRouteRow { prefix: b"AV1\0", action: 3 },
    PrefixRouteRow { prefix: b"VP9\0", action: 4 },
    PrefixRouteRow { prefix: b"RAW\0", action: 5 },
];

// @table:protocols id=zterm_v3_l1_remote_window.codec_keyframe_policy direction=wire_in
pub const CODEC_KEYFRAME_POLICY: &[(u16, bool)] = &[
    (1, true),
    (2, true),
    (3, true),
    (4, true),
    (5, false),
];

#[derive(Debug, Clone, Copy)]
pub struct CodecNegotiationPolicy<'a> {
    pub protocol: ProtocolNegotiationTable<'a, u16>,
    pub keyframe_flags: &'a [(u16, bool)],
    pub enforce_keyframe_gate: bool,
}

pub const DEFAULT_CODEC_NEGOTIATION_POLICY: CodecNegotiationPolicy<'static> =
    CodecNegotiationPolicy {
        protocol: ProtocolNegotiationTable {
            magic: WIRE_MAGIC,
            routes: CODEC_PREFIX_ROUTES,
            required_major: PROTOCOL_MAJOR_VERSION as u64,
            min_minor: 0,
            min_payload_len: 4,
        },
        keyframe_flags: CODEC_KEYFRAME_POLICY,
        enforce_keyframe_gate: true,
    };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CodecFrameIn<'a> {
    pub header: &'a [u8],
    pub version_text: &'a str,
    pub payload_offset: usize,
    pub payload_len: usize,
    pub keyframe_present: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CodecGateOut {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub payload_len: usize,
    pub codec_id: u16,
    pub admitted: bool,
    pub requires_keyframe: bool,
}

const _: () = assert!(core::mem::size_of::<CodecFrameIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<CodecGateOut>() <= 128);

pub fn negotiate_stream_codec(
    policy: &CodecNegotiationPolicy<'_>,
    input: CodecFrameIn<'_>,
) -> Result<CodecGateOut, &'static str> {
    let gate = eval_protocol_gate(
        &policy.protocol,
        ProtocolFrameIn {
            frame: input.header,
            version_text: input.version_text,
            payload_offset: input.payload_offset,
            payload_len: input.payload_len,
        },
    )?;
    let requires_keyframe = lut::lookup_value(policy.keyframe_flags, &gate.route_code)?
        .unwrap_or(true);
    let keyframe_ok = logic::implies(
        logic::and(policy.enforce_keyframe_gate, requires_keyframe),
        input.keyframe_present,
    );
    mux::require(keyframe_ok, "CODEC_KEYFRAME_REQUIRED")?;
    Ok(CodecGateOut {
        major: gate.major,
        minor: gate.minor,
        patch: gate.patch,
        payload_len: gate.slice_len,
        codec_id: gate.route_code,
        admitted: gate.admitted,
        requires_keyframe,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiates_v3_codec_headers_and_enforces_keyframe_table() {
        let frame = CodecFrameIn {
            header: b"ZTV3H264\x00\x01",
            version_text: "v3.0.0",
            payload_offset: 4,
            payload_len: 6,
            keyframe_present: true,
        };
        let out = negotiate_stream_codec(&DEFAULT_CODEC_NEGOTIATION_POLICY, frame).unwrap();
        assert_eq!((out.codec_id, out.major, out.requires_keyframe), (1, 3, true));

        let no_kf = CodecFrameIn {
            keyframe_present: false,
            ..frame
        };
        assert_eq!(
            negotiate_stream_codec(&DEFAULT_CODEC_NEGOTIATION_POLICY, no_kf).unwrap_err(),
            "CODEC_KEYFRAME_REQUIRED"
        );

        let bad_ver = CodecFrameIn {
            version_text: "v2.9.0",
            ..frame
        };
        assert_eq!(
            negotiate_stream_codec(&DEFAULT_CODEC_NEGOTIATION_POLICY, bad_ver).unwrap_err(),
            "PROTOCOL_VERSION_REJECTED"
        );
    }

    #[test]
    fn table_swap_mutates_codec_mapping_and_keyframe_flag() {
        const ALT_ROUTES: &[PrefixRouteRow<u16>] = &[PrefixRouteRow { prefix: b"H264", action: 42 }];
        const ALT_KF: &[(u16, bool)] = &[(42, false)];
        let alt = CodecNegotiationPolicy {
            protocol: ProtocolNegotiationTable {
                routes: ALT_ROUTES,
                ..DEFAULT_CODEC_NEGOTIATION_POLICY.protocol
            },
            keyframe_flags: ALT_KF,
            enforce_keyframe_gate: true,
        };
        let frame = CodecFrameIn {
            header: b"ZTV3H264ok",
            version_text: "v3.0.0",
            payload_offset: 4,
            payload_len: 6,
            keyframe_present: false,
        };
        let out = negotiate_stream_codec(&alt, frame).unwrap();
        assert_eq!((out.codec_id, out.requires_keyframe, out.admitted), (42, false, true));
    }
}
