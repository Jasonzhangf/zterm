//! `zterm-webrtc`: per-subscriber WebRTC video session for `zterm-media-rs`.
//!
//! Module map (single owner per concern):
//! - `session`        : `WebRtcStreamSession` lifecycle, RTP/RTCP pumps and QoS wiring (IO shell).
//! - `pacer`          : per-session RTP token-bucket pacer + LAN/WAN/relay pacer policy circuit.
//! - `ice`            : ICE candidate classification + Tailscale/LAN priority schedule circuit.
//! - `qos_policy`     : frozen `@table:decisions` VideoQoS cold policy tables.
//! - `qos_chips`      : zero-IO `#[compile_chips(typed)]` QoS circuits (network path L0,
//!                      initial encode cap, adaptive ceiling probe with mode priority gates).
//! - `qos_controller` : single-owner adaptive VBR controller driven by RTCP loss.
//! - `qos_fsm`        : VideoQoS state transition table.
pub mod qos_fsm;

mod h265_payloader;
mod ice;
mod pacer;
mod qos_chips;
mod qos_controller;
mod qos_policy;
mod session;

use bytes::Bytes;
use webrtc::ice::url::{ProtoType, SchemeType, Url};
pub use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use zterm_protocol::{RemoteWindowIceServer, RemoteWindowStreamIceCandidate};

pub use qos_chips::resolve_initial_encode_cap;
pub use session::{
    parse_virtual_mic_pcm_frame, WebRtcStreamSession, VIRTUAL_MIC_FRAME_MAGIC,
};

/// Inspection of every `#[compile_chips(typed)]` circuit owned by this crate (for `@table:chips`
/// registration and ontology inspection in `zterm-media-rs`).
pub fn inspect_webrtc_chips() -> [pipeline_runtime::ontology::Inspection; 4] {
    let [initial_cap, ceiling_probe] = qos_chips::inspect_qos_chips();
    [pacer::inspect_pacer_chips(), ice::inspect_ice_chips(), initial_cap, ceiling_probe]
}

pub fn has_udp_media_turn(servers: &[RemoteWindowIceServer]) -> bool {
    servers.iter().any(|server| {
        server.username.as_deref().is_some_and(|value| !value.is_empty())
            && server.credential.as_deref().is_some_and(|value| !value.is_empty())
            && server.urls.iter().any(|value| {
                Url::parse_url(value).is_ok_and(|url| {
                    url.scheme == SchemeType::Turn && url.proto == ProtoType::Udp
                })
            })
    })
}

#[derive(Debug, Clone)]
pub enum WebRtcEvent {
    IceCandidate(RemoteWindowStreamIceCandidate),
    StateChanged(RTCPeerConnectionState),
    DataChannelInput(Bytes),
    AudioPcm { sample_rate: u32, pcm16le: Vec<u8> },
    VirtualMicPcm { sample_rate: u32, pcm_le: Bytes },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQualityPreference {
    Quality,
    Balanced,
    Smooth,
}
