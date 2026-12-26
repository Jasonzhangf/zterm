//! `zterm-webrtc`: thin WebRTC IO shell over the standalone `zterm-network` crate.
//!
//! Module map (single owner per concern):
//! - `session`        : `WebRtcStreamSession` lifecycle, RTP/RTCP pumps and QoS wiring (IO shell).
//! - `pacer`          : per-session RTP token-bucket IO shell delegating policy to `zterm-network`.
//! - `ice`            : ICE candidate helper re-exports from `zterm-network`.
//! - `qos_controller` : thin `Instant` <-> `u64 ms` shell delegating all decisions to `net.qos.tick`.
//! - `qos_fsm`        : re-export of `zterm_network::qos_fsm`.
pub mod audio_opus;
pub mod pump_policy;
pub mod qos_fsm;

mod h265_payloader;
mod ice;
mod pacer;
mod qos_controller;
mod session;

use bytes::Bytes;
use webrtc::ice::url::{ProtoType, SchemeType, Url};
pub use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use zterm_protocol::{RemoteWindowIceServer, RemoteWindowStreamIceCandidate};

pub use audio_opus::{EncodedOpusPacket, OpusStereoEncoder};
pub use session::{
    build_zprb_probe_frame, parse_diag_probe_start, parse_virtual_mic_pcm_frame,
    sdp_accepts_remote_audio, DiagProbeStartRequest, WebRtcStreamSession,
    DIAG_PROBE_DATA_CHANNEL_LABEL, VIRTUAL_MIC_FRAME_MAGIC,
};
pub use zterm_network::{resolve_initial_encode_cap, VideoQualityPreference};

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
    VirtualMicPcm { sample_rate: u32, pcm_le: Bytes },
    SourceStopped,
    WriteSampleTimedOut { consecutive_timeouts: u32 },
}
