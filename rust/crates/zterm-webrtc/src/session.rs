//! Per-subscriber WebRTC stream session lifecycle (peer connection, RTP/RTCP pumps, QoS wiring).

use crate::audio_opus::EncodedOpusPacket;
use crate::h265_payloader::{H265RtpPacketizer, DEFAULT_H265_RTP_MTU};
use crate::ice::{
    allow_ipv6_ice, extract_host_private_lan_prefix, is_ipv6_ice_candidate, is_lan_direct_pair_str,
    is_relay_pair_str, prioritize_and_classify_ice_candidate, split_and_prioritize_sdp_candidates,
    summarize_ice_candidate_for_log,
};
use crate::pacer::{compute_stream_pacer_bps, RtpPacerBuilder};
use crate::qos_controller::VideoQosController;
use crate::{VideoQualityPreference, WebRtcEvent};
use zterm_network::{
    classify_network_path, resolve_audio_opus_profile, resolve_initial_encode_cap,
    resolve_pli_recovery_cap_bps, resolve_pli_recovery_plan, resolve_stream_startup_rate,
    resolve_subscriber_qos_apply_mode, should_lock_full_resolution, step_audio_loss_hysteresis,
    AudioOpusProfileKey, PliRecoveryAction, SubscriberQosApplyMode,
    NON_LAN_MAX_REPLAY_IDR_BYTES,
};
use bytes::Bytes;
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex, Notify};
use webrtc::api::interceptor_registry::register_default_interceptors;
use webrtc::api::media_engine::{MediaEngine, MIME_TYPE_H264};
use webrtc::api::setting_engine::SettingEngine;
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_init::RTCDataChannelInit;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::data_channel::data_channel_state::RTCDataChannelState;
use webrtc::data_channel::RTCDataChannel;
use webrtc::ice::network_type::NetworkType;
use webrtc::ice_transport::ice_candidate::RTCIceCandidateInit;
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::interceptor::registry::Registry;
use webrtc::media::Sample;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::policy::ice_transport_policy::RTCIceTransportPolicy;
use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp_transceiver::rtp_codec::{
    RTCRtpCodecCapability, RTCRtpCodecParameters, RTPCodecType,
};
use webrtc::rtp_transceiver::RTCPFeedback;
use webrtc::track::track_local::track_local_static_rtp::TrackLocalStaticRTP;
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;
use webrtc::track::track_local::{TrackLocal, TrackLocalWriter};
use zterm_capture_vt::{CaptureConfig, CaptureVtSession, LatestFrameSlot, VideoCodec};
use zterm_protocol::{RemoteWindowIceServer, RemoteWindowStreamIceCandidate};

const MIME_TYPE_H265: &str = "video/H265";
const MIME_TYPE_OPUS: &str = "audio/opus";
const REMOTE_MEDIA_STREAM_ID: &str = "zterm-remote-window";
const OPUS_SDP_FMTP: &str = "minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1";

fn register_opus_audio_codec(m: &mut MediaEngine) -> anyhow::Result<()> {
    m.register_codec(
        RTCRtpCodecParameters {
            capability: RTCRtpCodecCapability {
                mime_type: MIME_TYPE_OPUS.to_owned(),
                clock_rate: 48_000,
                channels: 2,
                sdp_fmtp_line: OPUS_SDP_FMTP.to_owned(),
                ..Default::default()
            },
            payload_type: 111,
            ..Default::default()
        },
        RTPCodecType::Audio,
    )?;
    Ok(())
}

/// Returns `true` only when the remote SDP answer accepts at least one `m=audio`
/// section with a non-zero port and a receive-capable direction (`sendrecv`/`recvonly`).
pub fn sdp_accepts_remote_audio(answer_sdp: &str) -> bool {
    let mut in_audio = false;
    let mut audio_port_open = false;
    let mut audio_direction_ok = true;
    for raw_line in answer_sdp.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("m=") {
            if in_audio && audio_port_open && audio_direction_ok {
                return true;
            }
            if let Some(after_audio) = rest.strip_prefix("audio ") {
                in_audio = true;
                let port = after_audio
                    .split_whitespace()
                    .next()
                    .and_then(|p| p.parse::<u16>().ok())
                    .unwrap_or(0);
                audio_port_open = port > 0;
                audio_direction_ok = true;
            } else {
                in_audio = false;
            }
        } else if in_audio {
            if line == "a=inactive" || line == "a=sendonly" {
                audio_direction_ok = false;
            }
        }
    }
    in_audio && audio_port_open && audio_direction_ok
}

fn register_h264_video_codecs(m: &mut MediaEngine) -> anyhow::Result<()> {
    let feedback = vec![
        RTCPFeedback { typ: "goog-remb".to_owned(), parameter: "".to_owned() },
        RTCPFeedback { typ: "ccm".to_owned(), parameter: "fir".to_owned() },
        RTCPFeedback { typ: "nack".to_owned(), parameter: "".to_owned() },
        RTCPFeedback { typ: "nack".to_owned(), parameter: "pli".to_owned() },
    ];
    for (payload_type, fmtp) in [
        (102u8, "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f"),
        (127u8, "level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42001f"),
        (125u8, "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"),
        (108u8, "level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f"),
        (123u8, "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032"),
    ] {
        m.register_codec(
            RTCRtpCodecParameters {
                capability: RTCRtpCodecCapability {
                    mime_type: MIME_TYPE_H264.to_owned(),
                    clock_rate: 90000,
                    channels: 0,
                    sdp_fmtp_line: fmtp.to_owned(),
                    rtcp_feedback: feedback.clone(),
                },
                payload_type,
                ..Default::default()
            },
            RTPCodecType::Video,
        )?;
    }
    Ok(())
}

fn register_h265_codec(m: &mut MediaEngine) -> anyhow::Result<()> {
    let feedback = vec![
        RTCPFeedback { typ: "goog-remb".to_owned(), parameter: "".to_owned() },
        RTCPFeedback { typ: "ccm".to_owned(), parameter: "fir".to_owned() },
        RTCPFeedback { typ: "nack".to_owned(), parameter: "".to_owned() },
        RTCPFeedback { typ: "nack".to_owned(), parameter: "pli".to_owned() },
    ];
    m.register_codec(
        RTCRtpCodecParameters {
            capability: RTCRtpCodecCapability {
                mime_type: MIME_TYPE_H265.to_owned(),
                clock_rate: 90000,
                channels: 0,
                sdp_fmtp_line: String::new(),
                rtcp_feedback: feedback,
            },
            payload_type: 118,
            ..Default::default()
        },
        RTPCodecType::Video,
    )?;
    Ok(())
}

#[derive(Clone)]
enum VideoTrackSink {
    H264(Arc<TrackLocalStaticSample>),
    Hevc(Arc<TrackLocalStaticRTP>),
}

/// Dedicated WebRTC DataChannel label reserved for upstream virtual mic (`ZVM1`).
pub const AUDIO_DATA_CHANNEL_LABEL: &str = "zterm-audio";
/// Dedicated unreliable, unordered WebRTC DataChannel label for multi-packet-size diagnostics.
pub const DIAG_PROBE_DATA_CHANNEL_LABEL: &str = "zterm-diag-probe";
/// 4-byte ASCII magic header (`"ZPRB"`) prefixing every binary packet-size probe frame.
pub const DIAG_PROBE_MAGIC: [u8; 4] = *b"ZPRB";
const DIAG_PROBE_MAX_TOTAL_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiagProbeStartRequest {
    pub probe_id: String,
    pub packet_bytes: usize,
    pub target_bps: u64,
    pub duration_ms: u64,
}

fn fnv1a_32(input: &str) -> u32 {
    let mut h: u32 = 2_166_136_261;
    for b in input.as_bytes() {
        h ^= u32::from(*b);
        h = h.wrapping_mul(16_777_619);
    }
    h
}

pub fn build_zprb_probe_frame(probe_hash: u32, seq: u32, sent_us: u64, packet_bytes: usize) -> Bytes {
    let size = packet_bytes.clamp(64, 1400);
    let mut buf = vec![0u8; size];
    buf[0..4].copy_from_slice(&DIAG_PROBE_MAGIC);
    buf[4..8].copy_from_slice(&probe_hash.to_be_bytes());
    buf[8..12].copy_from_slice(&seq.to_be_bytes());
    buf[12..20].copy_from_slice(&sent_us.to_be_bytes());
    Bytes::from(buf)
}

pub fn parse_diag_probe_start(raw: &[u8]) -> Option<DiagProbeStartRequest> {
    let val: serde_json::Value = serde_json::from_slice(raw).ok()?;
    if val.get("type")?.as_str()? != "diag-probe-start" {
        return None;
    }
    let probe_id = val
        .get("probeId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("probe")
        .to_string();
    let packet_bytes = val
        .get("packetBytes")
        .and_then(|v| v.as_u64())
        .unwrap_or(1150)
        .clamp(64, 1400) as usize;
    let target_bps = val
        .get("targetBps")
        .and_then(|v| v.as_u64())
        .unwrap_or(4_000_000)
        .clamp(250_000, 20_000_000);
    let duration_ms = val
        .get("durationMs")
        .and_then(|v| v.as_u64())
        .unwrap_or(1200)
        .clamp(300, 3000);
    Some(DiagProbeStartRequest {
        probe_id,
        packet_bytes,
        target_bps,
        duration_ms,
    })
}

async fn attach_diag_probe_channel(
    pc: &Arc<RTCPeerConnection>,
    is_closed: Arc<AtomicBool>,
    is_relay_pair: Arc<AtomicBool>,
    is_lan_direct: Arc<AtomicBool>,
    relay_only: bool,
    selected_pair_label: Arc<StdMutex<String>>,
) -> anyhow::Result<Arc<RTCDataChannel>> {
    let diag_dc = pc
        .create_data_channel(
            DIAG_PROBE_DATA_CHANNEL_LABEL,
            Some(RTCDataChannelInit {
                ordered: Some(false),
                max_retransmits: Some(0),
                ..Default::default()
            }),
        )
        .await?;
    let weak_dc = Arc::downgrade(&diag_dc);
    let running = Arc::new(AtomicBool::new(false));
    diag_dc.on_message(Box::new(move |msg: DataChannelMessage| {
        if !msg.is_string {
            return Box::pin(async {});
        }
        let Some(req) = parse_diag_probe_start(&msg.data) else {
            return Box::pin(async {});
        };
        if running.swap(true, Ordering::AcqRel) {
            return Box::pin(async {});
        }
        let weak_dc = weak_dc.clone();
        let is_closed = Arc::clone(&is_closed);
        let is_relay_pair = Arc::clone(&is_relay_pair);
        let is_lan_direct = Arc::clone(&is_lan_direct);
        let selected_pair_label = Arc::clone(&selected_pair_label);
        let running_done = Arc::clone(&running);
        tokio::spawn(async move {
            let probe_hash = fnv1a_32(&req.probe_id);
            let bytes_per_sec = (req.target_bps as f64) / 8.0;
            let by_dur = ((bytes_per_sec * (req.duration_ms as f64 / 1000.0)) / (req.packet_bytes as f64))
                .floor()
                .max(1.0) as usize;
            let by_cap = (DIAG_PROBE_MAX_TOTAL_BYTES / req.packet_bytes).max(1);
            let total_frames = by_dur.min(by_cap);
            let interval_us = ((req.packet_bytes as f64 / bytes_per_sec) * 1_000_000.0).max(200.0) as u64;
            let started = Instant::now();
            let mut sent_packets: u64 = 0;
            let mut sent_bytes: u64 = 0;
            for seq in 0..total_frames {
                if is_closed.load(Ordering::Acquire) {
                    break;
                }
                let Some(dc) = weak_dc.upgrade() else {
                    break;
                };
                if dc.ready_state() != RTCDataChannelState::Open {
                    break;
                }
                let target = started + Duration::from_micros(interval_us.saturating_mul(seq as u64));
                let now = Instant::now();
                if target > now {
                    tokio::time::sleep(target - now).await;
                }
                let sent_us = started.elapsed().as_micros() as u64;
                let frame = build_zprb_probe_frame(probe_hash, seq as u32, sent_us, req.packet_bytes);
                if dc.send(&frame).await.is_err() {
                    break;
                }
                sent_packets += 1;
                sent_bytes += frame.len() as u64;
            }
            let elapsed_ms = (started.elapsed().as_secs_f64() * 1000.0 * 10.0).round() / 10.0;
            if let Some(dc) = weak_dc.upgrade() {
                if dc.ready_state() == RTCDataChannelState::Open {
                    let effective_relay = relay_only || is_relay_pair.load(Ordering::Acquire);
                    let lan_direct = is_lan_direct.load(Ordering::Acquire);
                    let path_class = classify_network_path(effective_relay, lan_direct).as_str();
                    let pair = selected_pair_label
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_default();
                    let done_json = serde_json::json!({
                        "type": "diag-probe-done",
                        "probeId": req.probe_id,
                        "packetBytes": req.packet_bytes,
                        "targetBps": req.target_bps,
                        "durationMs": req.duration_ms,
                        "sentPackets": sent_packets,
                        "sentBytes": sent_bytes,
                        "elapsedMs": elapsed_ms,
                        "selectedPair": pair,
                        "pathClass": path_class,
                    });
                    let _ = dc.send_text(done_json.to_string()).await;
                }
            }
            running_done.store(false, Ordering::Release);
        });
        Box::pin(async {})
    }));
    Ok(diag_dc)
}
/// 4-byte ASCII magic header (`"ZVM1"`) prefixing every upstream binary virtual mic frame.
pub const VIRTUAL_MIC_FRAME_MAGIC: [u8; 4] = [0x5A, 0x56, 0x4D, 0x31];
/// Fixed byte size of `[magic: 4][sample_rate_le: 4]`.
pub const AUDIO_FRAME_HEADER_BYTES: usize = 8;
/// Bounded queue depth for non-blocking Opus RTP audio sends (160–320 ms at 10–20 ms frames).
const AUDIO_RTP_QUEUE_CAPACITY: usize = 16;

/// Parses an upstream `"ZVM1"` binary virtual mic frame:
/// `[0x5A, 0x56, 0x4D, 0x31][sample_rate: u32 LE][pcm16le samples...]`.
/// Returns `(sample_rate, frame.slice(8..))` with zero payload copy.
pub fn parse_virtual_mic_pcm_frame(frame: &Bytes) -> Option<(u32, Bytes)> {
    if frame.len() < AUDIO_FRAME_HEADER_BYTES {
        return None;
    }
    if frame[..4] != VIRTUAL_MIC_FRAME_MAGIC {
        return None;
    }
    let sample_rate = u32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]);
    if sample_rate < 8_000 {
        return None;
    }
    let pcm_len = frame.len() - AUDIO_FRAME_HEADER_BYTES;
    if pcm_len % 2 != 0 {
        return None;
    }
    Some((sample_rate, frame.slice(AUDIO_FRAME_HEADER_BYTES..)))
}

// A versioned control frame on the per-peer reliable channel. Normal input
// envelopes are JSON and remain untouched.
pub(crate) fn media_request(data: &[u8]) -> Option<bool> {
    match data {
        b"zterm-media-v1:sample" => Some(false),
        b"zterm-media-v1:keyframe" => Some(true),
        _ => None,
    }
}

type SlotSwapCell = (StdMutex<Option<Arc<LatestFrameSlot>>>, std::sync::Condvar);

fn wait_for_swapped_slot_or_close(
    slot_swap: &SlotSwapCell,
    closed: &AtomicBool,
    event_tx: &mpsc::UnboundedSender<WebRtcEvent>,
) -> Option<Arc<LatestFrameSlot>> {
    if closed.load(Ordering::Acquire) {
        return None;
    }
    if let Ok(mut guard) = slot_swap.0.lock() {
        if let Some(swapped) = guard.take() {
            return Some(swapped);
        }
    }
    tracing::warn!("capture frame slot closed before session close; emitting SourceStopped and awaiting replacement slot");
    let _ = event_tx.send(WebRtcEvent::SourceStopped);
    let mut guard = slot_swap.0.lock().ok()?;
    loop {
        if let Some(swapped) = guard.take() {
            return Some(swapped);
        }
        if closed.load(Ordering::Acquire) {
            return None;
        }
        let (next_guard, _) = slot_swap
            .1
            .wait_timeout(guard, Duration::from_millis(250))
            .ok()?;
        guard = next_guard;
    }
}

struct DropOldestAudioQueue {
    cap: usize,
    buf: StdMutex<VecDeque<EncodedOpusPacket>>,
    notify: Notify,
}

impl DropOldestAudioQueue {
    fn new(cap: usize) -> Self {
        Self {
            cap: cap.max(1),
            buf: StdMutex::new(VecDeque::with_capacity(cap.max(1))),
            notify: Notify::new(),
        }
    }

    fn push(&self, packet: EncodedOpusPacket) -> bool {
        let Ok(mut guard) = self.buf.lock() else {
            return false;
        };
        let mut evicted = 0usize;
        while guard.len() >= self.cap {
            guard.pop_front();
            evicted += 1;
        }
        guard.push_back(packet);
        drop(guard);
        if evicted > 0 {
            tracing::trace!(evicted, "audio RTP queue full; evicted oldest opus frame(s)");
        }
        self.notify.notify_one();
        true
    }

    fn pop(&self) -> Option<EncodedOpusPacket> {
        self.buf.lock().ok()?.pop_front()
    }

    fn notified(&self) -> tokio::sync::futures::Notified<'_> {
        self.notify.notified()
    }

    fn close_waiters(&self) {
        self.notify.notify_waiters();
    }
}

pub struct WebRtcStreamSession {
    pc: Arc<RTCPeerConnection>,
    audio_dc: Arc<RTCDataChannel>,
    audio_rtp_queue: Arc<DropOldestAudioQueue>,
    audio_negotiated: Arc<AtomicBool>,
    audio_high_loss: Arc<AtomicBool>,
    capture: Mutex<Option<Arc<CaptureVtSession>>>,
    lan_capture: StdMutex<Option<std::sync::Weak<CaptureVtSession>>>,
    active_cap: Arc<StdMutex<Option<std::sync::Weak<CaptureVtSession>>>>,
    active_slot: Arc<StdMutex<Arc<LatestFrameSlot>>>,
    slot_swap: Arc<SlotSwapCell>,
    wan_init_override: Arc<StdMutex<Option<(u32, u32, u32)>>>,
    sent: Arc<AtomicU64>,
    pacer_bps: Arc<AtomicU64>,
    relay_only: bool,
    is_connected: Arc<AtomicBool>,
    is_closed: Arc<AtomicBool>,
    video_paused: Arc<AtomicBool>,
    is_lan_direct: Arc<AtomicBool>,
    is_relay_pair: Arc<AtomicBool>,
    registered_lan_sub: Arc<AtomicBool>,
    local_lan_prefixes: Arc<StdMutex<HashSet<[u8; 3]>>>,
    pending_candidates: Mutex<Vec<RTCIceCandidateInit>>,
    remote_desc_set: Mutex<bool>,
    heartbeat_tracker: Arc<StdMutex<Option<Arc<AtomicU64>>>>,
}

impl Drop for WebRtcStreamSession {
    fn drop(&mut self) {
        if self.registered_lan_sub.swap(false, Ordering::AcqRel) {
            if let Ok(mut guard) = self.lan_capture.lock() {
                if let Some(cap) = guard.take().and_then(|w| w.upgrade()) {
                    cap.dec_lan_subscribers();
                }
            }
        }
    }
}

impl WebRtcStreamSession {
    pub async fn start_probe_only(
        ice_servers_in: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        let is_connected = Arc::new(AtomicBool::new(false));
        let is_closed = Arc::new(AtomicBool::new(false));
        let video_paused = Arc::new(AtomicBool::new(true));
        let is_lan_direct = Arc::new(AtomicBool::new(false));
        let is_relay_pair = Arc::new(AtomicBool::new(relay_only));
        let registered_lan_sub = Arc::new(AtomicBool::new(false));
        let wan_init_override: Arc<StdMutex<Option<(u32, u32, u32)>>> = Arc::new(StdMutex::new(None));
        let local_lan_prefixes = Arc::new(StdMutex::new(HashSet::new()));
        let selected_pair_label = Arc::new(StdMutex::new(String::new()));
        let m = MediaEngine::default();
        let mut se = SettingEngine::default();
        if !allow_ipv6_ice() {
            se.set_network_types(vec![NetworkType::Udp4]);
        }
        se.set_ice_timeouts(
            Some(Duration::from_secs(12)),
            Some(Duration::from_secs(30)),
            Some(Duration::from_secs(5)),
        );
        let api = APIBuilder::new()
            .with_media_engine(m)
            .with_setting_engine(se)
            .build();
        let ice_servers: Vec<RTCIceServer> = ice_servers_in
            .into_iter()
            .map(|s| RTCIceServer {
                urls: s.urls,
                username: s.username.unwrap_or_default(),
                credential: s.credential.unwrap_or_default(),
                ..Default::default()
            })
            .collect();
        let config = RTCConfiguration {
            ice_servers,
            ice_transport_policy: if relay_only {
                RTCIceTransportPolicy::Relay
            } else {
                RTCIceTransportPolicy::All
            },
            ..Default::default()
        };
        let pc = Arc::new(api.new_peer_connection(config).await?);
        let audio_dc = attach_diag_probe_channel(
            &pc,
            Arc::clone(&is_closed),
            Arc::clone(&is_relay_pair),
            Arc::clone(&is_lan_direct),
            relay_only,
            Arc::clone(&selected_pair_label),
        )
        .await?;
        let audio_rtp_queue = Arc::new(DropOldestAudioQueue::new(1));
        let audio_negotiated = Arc::new(AtomicBool::new(false));
        let audio_high_loss = Arc::new(AtomicBool::new(false));

        let ice_tx = event_tx.clone();
        let prefixes_for_local = Arc::clone(&local_lan_prefixes);
        let connected_for_ice = Arc::clone(&is_connected);
        let closed_for_ice = Arc::clone(&is_closed);
        pc.on_ice_candidate(Box::new(move |c| {
            let tx = ice_tx.clone();
            let prefixes = Arc::clone(&prefixes_for_local);
            let connected = Arc::clone(&connected_for_ice);
            let closed = Arc::clone(&closed_for_ice);
            Box::pin(async move {
                if let Some(candidate) = c {
                    if let Ok(json) = candidate.to_json() {
                        if !allow_ipv6_ice() && is_ipv6_ice_candidate(&json.candidate) {
                            return;
                        }
                        if let Some(prefix) = extract_host_private_lan_prefix(&json.candidate) {
                            if let Ok(mut guard) = prefixes.lock() {
                                guard.insert(prefix);
                            }
                        }
                        let local_prefixes = prefixes.lock().map(|g| g.clone()).unwrap_or_default();
                        let (cand_str, delay_ms) = prioritize_and_classify_ice_candidate(
                            &json.candidate,
                            &local_prefixes,
                            relay_only,
                        );
                        let payload = RemoteWindowStreamIceCandidate {
                            candidate: cand_str,
                            sdp_mid: json.sdp_mid,
                            sdp_m_line_index: json.sdp_mline_index,
                            username_fragment: json.username_fragment,
                        };
                        if delay_ms > 0 {
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                                if connected.load(Ordering::Acquire) || closed.load(Ordering::Acquire) {
                                    return;
                                }
                                let _ = tx.send(WebRtcEvent::IceCandidate(payload));
                            });
                        } else {
                            let _ = tx.send(WebRtcEvent::IceCandidate(payload));
                        }
                    }
                }
            })
        }));

        let state_tx = event_tx.clone();
        let connected_flag = Arc::clone(&is_connected);
        let closed_flag = Arc::clone(&is_closed);
        let lan_direct_flag = Arc::clone(&is_lan_direct);
        let relay_pair_flag = Arc::clone(&is_relay_pair);
        let pair_label_flag = Arc::clone(&selected_pair_label);
        let pc_for_state = Arc::downgrade(&pc);
        pc.on_peer_connection_state_change(Box::new(move |s| {
            let tx = state_tx.clone();
            let connected_flag = Arc::clone(&connected_flag);
            let closed_flag = Arc::clone(&closed_flag);
            let lan_direct_flag = Arc::clone(&lan_direct_flag);
            let relay_pair_flag = Arc::clone(&relay_pair_flag);
            let pair_label_flag = Arc::clone(&pair_label_flag);
            let pc_weak = pc_for_state.clone();
            Box::pin(async move {
                if s == RTCPeerConnectionState::Closed || s == RTCPeerConnectionState::Failed {
                    closed_flag.store(true, Ordering::Release);
                    connected_flag.store(false, Ordering::Release);
                } else if s == RTCPeerConnectionState::Connected {
                    if let Some(pc_ref) = pc_weak.upgrade() {
                        if let Some(pair) = pc_ref.sctp().transport().ice_transport().get_selected_candidate_pair().await {
                            let pair_str = pair.to_string();
                            let lan_direct = is_lan_direct_pair_str(&pair_str);
                            let relay_pair = is_relay_pair_str(&pair_str);
                            lan_direct_flag.store(lan_direct, Ordering::Release);
                            relay_pair_flag.store(relay_pair, Ordering::Release);
                            if let Ok(mut g) = pair_label_flag.lock() {
                                *g = pair_str.clone();
                            }
                            tracing::info!(pair = %pair_str, lan_direct, relay_pair, relay_only, "webrtc probe-only connected");
                        }
                    }
                    connected_flag.store(true, Ordering::Release);
                }
                let _ = tx.send(WebRtcEvent::StateChanged(s));
            })
        }));

        let offer = pc.create_offer(None).await?;
        let offer_sdp = offer.sdp.clone();
        pc.set_local_description(offer).await?;

        let session = Arc::new(Self {
            pc,
            audio_dc,
            audio_rtp_queue,
            audio_negotiated,
            audio_high_loss,
            capture: Mutex::new(None),
            lan_capture: StdMutex::new(None),
            active_cap: Arc::new(StdMutex::new(None)),
            active_slot: Arc::new(StdMutex::new(LatestFrameSlot::new())),
            slot_swap: Arc::new((StdMutex::new(None), std::sync::Condvar::new())),
            wan_init_override,
            sent: Arc::new(AtomicU64::new(0)),
            pacer_bps: Arc::new(AtomicU64::new(0)),
            relay_only,
            is_connected,
            is_closed,
            video_paused,
            is_lan_direct,
            is_relay_pair,
            registered_lan_sub,
            local_lan_prefixes,
            pending_candidates: Mutex::new(Vec::new()),
            remote_desc_set: Mutex::new(false),
            heartbeat_tracker: Arc::new(StdMutex::new(None)),
        });
        Ok((session, offer_sdp))
    }

    pub async fn start_shared(
        shared_capture: Arc<CaptureVtSession>,
        codec: VideoCodec,
        ice_servers: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        Self::start_shared_with_preference(
            shared_capture,
            codec,
            ice_servers,
            relay_only,
            VideoQualityPreference::Balanced,
            event_tx,
        )
        .await
    }

    pub async fn start_shared_with_preference(
        shared_capture: Arc<CaptureVtSession>,
        codec: VideoCodec,
        ice_servers: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        preference: VideoQualityPreference,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        let sub_slot = shared_capture.subscribe();
        Self::start_internal(
            Some(shared_capture),
            None,
            sub_slot,
            codec,
            ice_servers,
            relay_only,
            preference,
            event_tx,
        )
        .await
    }

    pub async fn start(
        capture_cfg: CaptureConfig,
        ice_servers: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        let codec = capture_cfg.codec;
        let (capture, slot) = CaptureVtSession::start(capture_cfg)?;
        Self::start_internal(
            None,
            Some(Arc::new(capture)),
            slot,
            codec,
            ice_servers,
            relay_only,
            VideoQualityPreference::Balanced,
            event_tx,
        )
        .await
    }

    async fn start_internal(
        shared_capture: Option<Arc<CaptureVtSession>>,
        owned_capture: Option<Arc<CaptureVtSession>>,
        slot: Arc<LatestFrameSlot>,
        codec: VideoCodec,
        ice_servers_in: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        preference: VideoQualityPreference,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        #[cfg(target_os = "windows")]
        enable_windows_high_res_timer();

        let initial_pacer_bps = shared_capture
            .as_ref()
            .or(owned_capture.as_ref())
            .map(|c| {
                let ceiling_fps_init = c.max_fps().clamp(5, 144);
                let (startup_bps, _) = resolve_stream_startup_rate(
                    classify_network_path(relay_only, false),
                    preference,
                    ceiling_fps_init > 60,
                );
                c.max_bitrate_bps().min(startup_bps).max(VideoQosController::FLOOR_BPS)
            })
            .unwrap_or(2_500_000);
        let pacer_bps = Arc::new(AtomicU64::new(compute_stream_pacer_bps(initial_pacer_bps, relay_only, false)));
        let is_connected = Arc::new(AtomicBool::new(false));
        let is_closed = Arc::new(AtomicBool::new(false));
        let video_paused = Arc::new(AtomicBool::new(false));
        let is_lan_direct = Arc::new(AtomicBool::new(false));
        let is_relay_pair = Arc::new(AtomicBool::new(relay_only));
        let registered_lan_sub = Arc::new(AtomicBool::new(false));
        let wan_init_override: Arc<StdMutex<Option<(u32, u32, u32)>>> = Arc::new(StdMutex::new(None));
        let local_lan_prefixes = Arc::new(StdMutex::new(HashSet::new()));
        let selected_pair_label = Arc::new(StdMutex::new(String::new()));
        let mut m = MediaEngine::default();
        if codec == VideoCodec::Hevc {
            register_h265_codec(&mut m)?;
        } else {
            register_h264_video_codecs(&mut m)?;
        }
        register_opus_audio_codec(&mut m)?;
        let mut registry = Registry::new();
        registry = register_default_interceptors(registry, &mut m)?;
        registry.add(Box::new(RtpPacerBuilder {
            pacer_bps: Arc::clone(&pacer_bps),
            is_lan_direct: Arc::clone(&is_lan_direct),
            is_relay_pair: Arc::clone(&is_relay_pair),
            relay_only,
        }));
        let mut se = SettingEngine::default();
        if !allow_ipv6_ice() {
            // Prefer UDP-only IPv4 paths (LAN / P2P srflx / Tailscale / TURN) so ICE does not
            // waste pair-check budget on `tcp4 host ...:9` candidates during hole punching.
            se.set_network_types(vec![NetworkType::Udp4]);
        } else {
            se.set_network_types(vec![NetworkType::Udp4, NetworkType::Udp6]);
        }
        let api = APIBuilder::new()
            .with_media_engine(m)
            .with_interceptor_registry(registry)
            .with_setting_engine(se)
            .build();

        let mut ice_servers: Vec<RTCIceServer> = ice_servers_in
            .into_iter()
            .map(|s| {
                // webrtc-ice 0.12 only supports UDP relay URLs; strip `?transport=tcp`
                // and blocked `l.google.com` STUN entries so gathering never stalls 5s per dead STUN.
                let urls: Vec<String> = s
                    .urls
                    .into_iter()
                    .filter(|u| {
                        let lower = u.to_ascii_lowercase();
                        !lower.contains("transport=tcp") && !lower.contains("l.google.com")
                    })
                    .collect();
                RTCIceServer {
                    urls,
                    username: s.username.unwrap_or_default(),
                    credential: s.credential.unwrap_or_default(),
                    ..Default::default()
                }
            })
            .filter(|s| !s.urls.is_empty())
            .collect();
        if !relay_only {
            let mut seen_stun: HashSet<String> = ice_servers
                .iter()
                .flat_map(|s| s.urls.iter())
                .map(|u| u.trim().to_ascii_lowercase())
                .collect();
            for rule in zterm_network::traversal_config::PUBLIC_UDP_HOLE_PUNCH_STUN_HOSTS {
                let key = (*rule).trim().to_ascii_lowercase();
                if seen_stun.insert(key) {
                    ice_servers.push(RTCIceServer {
                        urls: vec![(*rule).to_string()],
                        ..Default::default()
                    });
                }
            }
        }
        if ice_servers.is_empty() {
            ice_servers.push(RTCIceServer {
                urls: vec![
                    "stun:stun.chat.bilibili.com:3478".to_string(),
                    "stun:stun.hitv.com:3478".to_string(),
                ],
                ..Default::default()
            });
        }

        let config = RTCConfiguration {
            ice_servers,
            ice_transport_policy: if relay_only {
                RTCIceTransportPolicy::Relay
            } else {
                RTCIceTransportPolicy::All
            },
            ..Default::default()
        };
        let pc = Arc::new(api.new_peer_connection(config).await?);

        let (video_sink, rtp_sender) = match codec {
            VideoCodec::Hevc => {
                let track = Arc::new(TrackLocalStaticRTP::new(
                    RTCRtpCodecCapability {
                        mime_type: MIME_TYPE_H265.to_owned(),
                        clock_rate: 90000,
                        sdp_fmtp_line: String::new(),
                        ..Default::default()
                    },
                    "video".to_string(),
                    REMOTE_MEDIA_STREAM_ID.to_string(),
                ));
                let sender = pc
                    .add_track(Arc::clone(&track) as Arc<dyn TrackLocal + Send + Sync>)
                    .await?;
                (VideoTrackSink::Hevc(track), sender)
            }
            VideoCodec::H264 => {
                let track = Arc::new(TrackLocalStaticSample::new(
                    RTCRtpCodecCapability {
                        mime_type: MIME_TYPE_H264.to_owned(),
                        ..Default::default()
                    },
                    "video".to_string(),
                    REMOTE_MEDIA_STREAM_ID.to_string(),
                ));
                let sender = pc
                    .add_track(Arc::clone(&track) as Arc<dyn TrackLocal + Send + Sync>)
                    .await?;
                (VideoTrackSink::H264(track), sender)
            }
        };

        let audio_track = Arc::new(TrackLocalStaticSample::new(
            RTCRtpCodecCapability {
                mime_type: MIME_TYPE_OPUS.to_owned(),
                clock_rate: 48_000,
                channels: 2,
                sdp_fmtp_line: OPUS_SDP_FMTP.to_owned(),
                ..Default::default()
            },
            "audio".to_string(),
            REMOTE_MEDIA_STREAM_ID.to_string(),
        ));
        let audio_rtp_sender = pc
            .add_track(Arc::clone(&audio_track) as Arc<dyn TrackLocal + Send + Sync>)
            .await?;
        let audio_negotiated = Arc::new(AtomicBool::new(false));
        let audio_high_loss = Arc::new(AtomicBool::new(false));
        let audio_high_loss_rtcp = Arc::clone(&audio_high_loss);
        let audio_closed_rtcp = Arc::clone(&is_closed);
        tokio::spawn(async move {
            let mut currently_high = false;
            while let Ok((packets, _)) = audio_rtp_sender.read_rtcp().await {
                if audio_closed_rtcp.load(Ordering::Acquire) {
                    break;
                }
                let mut max_lost_pct: Option<u8> = None;
                for pkt in packets {
                    if let Some(rr) = pkt.as_any().downcast_ref::<webrtc::rtcp::receiver_report::ReceiverReport>() {
                        for report in &rr.reports {
                            let pct = ((u16::from(report.fraction_lost) * 100) / 256).min(100) as u8;
                            max_lost_pct = Some(max_lost_pct.map_or(pct, |prev| prev.max(pct)));
                        }
                    }
                }
                if let Some(pct) = max_lost_pct {
                    let next_high = step_audio_loss_hysteresis(currently_high, pct);
                    if next_high != currently_high {
                        currently_high = next_high;
                        audio_high_loss_rtcp.store(next_high, Ordering::Release);
                        tracing::info!(fraction_lost_pct = pct, high_loss = next_high, "audio RTCP loss state updated");
                    }
                }
            }
        });
        let audio_rtp_queue = Arc::new(DropOldestAudioQueue::new(AUDIO_RTP_QUEUE_CAPACITY));
        let audio_queue_for_pump = Arc::clone(&audio_rtp_queue);
        let audio_track_for_pump = Arc::clone(&audio_track);
        let closed_for_audio_rtp = Arc::clone(&is_closed);
        let audio_negotiated_for_pump = Arc::clone(&audio_negotiated);
        tokio::spawn(async move {
            loop {
                if closed_for_audio_rtp.load(Ordering::Acquire) {
                    break;
                }
                while let Some(pkt) = audio_queue_for_pump.pop() {
                    if closed_for_audio_rtp.load(Ordering::Acquire) {
                        return;
                    }
                    if !audio_negotiated_for_pump.load(Ordering::Acquire) {
                        continue;
                    }
                    let sample = Sample {
                        data: pkt.payload,
                        duration: pkt.duration,
                        ..Default::default()
                    };
                    if let Err(error) = audio_track_for_pump.write_sample(&sample).await {
                        tracing::debug!(%error, "audio RTP write_sample failed");
                    }
                }
                if closed_for_audio_rtp.load(Ordering::Acquire) {
                    break;
                }
                audio_queue_for_pump.notified().await;
            }
        });

        let session_epoch = Instant::now();
        let last_overflow_ms = Arc::new(AtomicU64::new(0));
        let sent = Arc::new(AtomicU64::new(0));
        let active_cap = Arc::new(StdMutex::new(
            shared_capture.as_ref().or(owned_capture.as_ref()).map(Arc::downgrade),
        ));
        let active_slot = Arc::new(StdMutex::new(Arc::clone(&slot)));
        let slot_swap: Arc<SlotSwapCell> = Arc::new((StdMutex::new(None), std::sync::Condvar::new()));
        let heartbeat_tracker: Arc<StdMutex<Option<Arc<AtomicU64>>>> = Arc::new(StdMutex::new(None));
        if let Some(cap) = shared_capture.as_ref().or(owned_capture.as_ref()) {
            let (cap_w_init, cap_h_init) = cap.dimensions();
            let high_res_4k_init = (cap_w_init as u64).saturating_mul(cap_h_init as u64) >= 6_000_000;
            let is_atlas_init = cap.is_atlas();
            let ceiling_fps_init = cap.max_fps().clamp(5, 144);
            let (startup_bps, startup_fps) = resolve_stream_startup_rate(
                classify_network_path(relay_only, false),
                preference,
                ceiling_fps_init > 60,
            );
            let initial_bps = cap.max_bitrate_bps().min(startup_bps).max(VideoQosController::FLOOR_BPS);
            let initial_fps = ceiling_fps_init.min(startup_fps).max(10);
            let active_cap_rtcp = Arc::clone(&active_cap);
            let active_slot_rtcp = Arc::clone(&active_slot);
            let pacer_for_rtcp = Arc::clone(&pacer_bps);
            let wan_init_for_rtcp = Arc::clone(&wan_init_override);
            let overflow_for_rtcp = Arc::clone(&last_overflow_ms);
            let lan_direct_for_rtcp = Arc::clone(&is_lan_direct);
            let relay_pair_for_rtcp = Arc::clone(&is_relay_pair);
            let sent_for_rtcp = Arc::clone(&sent);
            let hb_tracker_for_rtcp = Arc::clone(&heartbeat_tracker);
            tokio::spawn(async move {
                let mut last_pli = Instant::now() - Duration::from_secs(10);
                let mut last_severe_idr: Option<Instant> = None;
                let mut consecutive_plis: u32 = 0;
                let mut sent_at_last_pli: u64 = 0;
                let mut scenario_state = zterm_network::ScenarioFsmState::Idle;
                let mut qos = VideoQosController::with_route_and_preference(
                    initial_bps,
                    initial_fps,
                    false,
                    preference,
                );
                qos.enable_adaptive_ceiling_probe(true);
                qos.set_high_res_4k(high_res_4k_init);
                qos.set_atlas_mode(is_atlas_init);
                pacer_for_rtcp.store(compute_stream_pacer_bps(qos.current_bitrate_bps(), relay_only, false), Ordering::Relaxed);

                while let Ok((packets, _)) = rtp_sender.read_rtcp().await {
                    if let Ok(guard) = hb_tracker_for_rtcp.lock() {
                        if let Some(hb) = guard.as_ref() {
                            let ms = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            hb.store(ms, Ordering::Relaxed);
                        }
                    }
                    let Some(cap_for_rtcp) = active_cap_rtcp
                        .lock()
                        .ok()
                        .and_then(|g| g.as_ref().and_then(|w| w.upgrade()))
                    else {
                        break;
                    };
                    let slot_for_rtcp = active_slot_rtcp
                        .lock()
                        .ok()
                        .map(|g| Arc::clone(&*g))
                        .unwrap_or_else(LatestFrameSlot::new);
                    let lan_direct_now = lan_direct_for_rtcp.load(Ordering::Acquire);
                    let effective_relay = relay_only || relay_pair_for_rtcp.load(Ordering::Acquire);
                    let path_class = classify_network_path(effective_relay, lan_direct_now);
                    qos.set_path_class(path_class);
                    let (cap_w, cap_h) = cap_for_rtcp.dimensions();
                    let frame_pixels = (cap_w as u64).saturating_mul(cap_h as u64);
                    let shared_subs_now = cap_for_rtcp.subscriber_count();
                    qos.set_lock_full_resolution(should_lock_full_resolution(
                        cap_for_rtcp.is_fullscreen_display(),
                        frame_pixels,
                        shared_subs_now > 1,
                    ));
                    if let Some((start_bps, start_fps, start_scale)) = wan_init_for_rtcp
                        .lock()
                        .ok()
                        .and_then(|mut g| g.take())
                    {
                        qos.apply_wan_initial_cap_with_scale(start_bps, start_fps, start_scale);
                        pacer_for_rtcp.store(compute_stream_pacer_bps(qos.current_bitrate_bps(), effective_relay, lan_direct_now), Ordering::Relaxed);
                    }
                    // 1. Single-owner VideoQoS controller (RustDesk video_qos.rs model):
                    //    packet-loss congestion detection + sustained confirmation + AIMD + restore guard.
                    let mut sample: Option<(u8, u32)> = None;
                    for pkt in &packets {
                        if let Some(rr) = pkt.as_any().downcast_ref::<webrtc::rtcp::receiver_report::ReceiverReport>() {
                            for report in &rr.reports {
                                let jitter_ms = report.jitter / 90;
                                sample = Some(match sample {
                                    None => (report.fraction_lost, jitter_ms),
                                    Some((prev_loss, prev_jitter)) => (
                                        prev_loss.max(report.fraction_lost),
                                        prev_jitter.max(jitter_ms),
                                    ),
                                });
                            }
                        }
                    }
                    if let Some((frac, jitter_ms)) = sample {
                        let ceiling_bps = cap_for_rtcp.max_bitrate_bps().max(VideoQosController::FLOOR_BPS);
                        let ceiling_fps = cap_for_rtcp.max_fps().clamp(5, 144);
                        let now_ms = session_epoch.elapsed().as_millis() as u64 + 1;
                        let ov = overflow_for_rtcp.load(Ordering::Acquire);
                        let loss_pct_now = ((frac as u32 * 100) / 255) as u8;
                        if loss_pct_now == 0
                            && consecutive_plis > 0
                            && last_pli.elapsed() >= Duration::from_secs(3)
                            && sent_for_rtcp.load(Ordering::Relaxed) > sent_at_last_pli
                        {
                            consecutive_plis = 0;
                        }
                        let shared_subs = cap_for_rtcp.subscriber_count();
                        let lan_subs = cap_for_rtcp.lan_subscriber_count();
                        let has_lan_subscriber = lan_subs > 0;
                        let has_wan_subscriber = shared_subs > lan_subs;
                        let priority_mode = cap_for_rtcp.encoder_priority_mode();
                        let explicit_lan_primary = priority_mode == 1;
                        let effective_has_lan = if priority_mode == 2 { false } else { has_lan_subscriber };
                        let shared_with_other_tier = effective_has_lan && has_wan_subscriber;
                        let scenario_event = if loss_pct_now >= 20 {
                            zterm_network::ScenarioFsmEvent::CongestionDetected
                        } else if scenario_state == zterm_network::ScenarioFsmState::S6DegradedRecovery
                            && loss_pct_now == 0
                        {
                            zterm_network::ScenarioFsmEvent::RecoveredClean
                        } else if scenario_state == zterm_network::ScenarioFsmState::Idle {
                            zterm_network::ScenarioFsmEvent::Connect
                        } else {
                            zterm_network::ScenarioFsmEvent::TopologyChanged
                        };
                        let selected_scenario = zterm_network::transition_scenario_policy(
                            zterm_network::ScenarioTransitionInput {
                                from_state: scenario_state,
                                event: scenario_event,
                                effective_relay,
                                lan_direct: lan_direct_now,
                                shared_with_other_tier,
                                explicit_lan_primary,
                                is_atlas: is_atlas_init,
                            },
                        );
                        scenario_state = selected_scenario.next_state;
                        let sc_dbg = zterm_network::NetworkStreamDebugContext::from_selected(&selected_scenario);
                        qos.set_lock_full_resolution(should_lock_full_resolution(
                            cap_for_rtcp.is_fullscreen_display(),
                            frame_pixels,
                            shared_subs > 1,
                        ));
                        let queue_overflow_recent = zterm_network::resolve_queue_overflow_congestion(
                            path_class,
                            ov > 0 && now_ms.saturating_sub(ov) < 6_000,
                            loss_pct_now,
                            jitter_ms,
                        );
                        if let Some((next_bps, next_fps, reason)) = qos.on_rtcp_sample_with_overflow(
                            frac,
                            jitter_ms,
                            ceiling_bps,
                            ceiling_fps,
                            Instant::now(),
                            queue_overflow_recent,
                        ) {
                            let next_scale_pct = qos.current_sampling_scale_pct();
                            let pacer_target_bps = match resolve_subscriber_qos_apply_mode(
                                shared_subs <= 1,
                                lan_direct_now,
                                effective_has_lan,
                                has_wan_subscriber,
                                explicit_lan_primary,
                            ) {
                                SubscriberQosApplyMode::AdjustEncoderAndPacer => {
                                    cap_for_rtcp.apply_congestion_encoding_with_scale(
                                        next_bps,
                                        next_fps,
                                        next_scale_pct,
                                    );
                                    next_bps
                                }
                                SubscriberQosApplyMode::MatchSharedEncoderPacerOnly => {
                                    ceiling_bps.max(next_bps)
                                }
                            };
                            let applied_bps_now = cap_for_rtcp.applied_encoding().0;
                            pacer_for_rtcp.store(compute_stream_pacer_bps(pacer_target_bps.max(applied_bps_now), effective_relay, lan_direct_now), Ordering::Relaxed);
                            tracing::info!(
                                prev_scenario = sc_dbg.prev_scenario,
                                scenario = sc_dbg.scenario,
                                conflict_op = sc_dbg.conflict_op,
                                matched_rule = sc_dbg.matched_rule,
                                path_class = sc_dbg.path_class,
                                policy_lock = sc_dbg.policy_lock,
                                loss_pct = ((frac as f64 / 255.0) * 100.0) as u32,
                                jitter_ms,
                                bitrate_kbps = next_bps / 1000,
                                fps = next_fps,
                                sampling_scale_pct = next_scale_pct,
                                lan_direct = lan_direct_now,
                                relay_pair = effective_relay,
                                has_lan_subscriber,
                                has_wan_subscriber,
                                explicit_lan_primary,
                                shared_subs,
                                reason,
                                "VideoQoS adjusted VBR bitrate, FPS, and sampling scale"
                            );
                            if reason == "severe-loss-cut"
                                && last_severe_idr.is_none_or(|t| t.elapsed() >= Duration::from_secs(2))
                            {
                                match zterm_network::resolve_severe_loss_recovery_idr_action(
                                    path_class,
                                    loss_pct_now,
                                ) {
                                    zterm_network::SevereLossRecoveryIdrAction::ForceNormalKeyframe => {
                                        cap_for_rtcp.force_keyframe();
                                        last_severe_idr = Some(Instant::now());
                                        tracing::info!(
                                            path_class = sc_dbg.path_class,
                                            loss_pct = loss_pct_now,
                                            bitrate_kbps = next_bps / 1000,
                                            "VideoQoS forced normal recovery IDR after severe-loss-cut"
                                        );
                                    }
                                    zterm_network::SevereLossRecoveryIdrAction::ForceCompactRecoveryKeyframe { cap_bps } => {
                                        let recovery_bps = next_bps.min(cap_bps).max(600_000);
                                        cap_for_rtcp.force_recovery_keyframe(recovery_bps);
                                        last_severe_idr = Some(Instant::now());
                                        tracing::info!(
                                            path_class = sc_dbg.path_class,
                                            loss_pct = loss_pct_now,
                                            recovery_kbps = recovery_bps / 1000,
                                            "VideoQoS forced compact recovery IDR after severe-loss-cut"
                                        );
                                    }
                                    zterm_network::SevereLossRecoveryIdrAction::None => {}
                                }
                            }
                        }
                    }

                    // 2. Table-driven PLI/FIR escalation: replay cached IDR -> normal IDR ->
                    //    compact low-bitrate recovery IDR so large frames never get stuck in a drop spiral.
                    let wants_keyframe = packets.iter().any(|pkt| {
                        pkt.as_any().downcast_ref::<webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication>().is_some()
                            || pkt.as_any().downcast_ref::<webrtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest>().is_some()
                    });
                    if !wants_keyframe {
                        continue;
                    }
                    let elapsed = last_pli.elapsed();
                    let sent_now = sent_for_rtcp.load(Ordering::Relaxed);
                    if elapsed >= Duration::from_secs(6) && sent_now > sent_at_last_pli {
                        consecutive_plis = 0;
                    }
                    let next_count = consecutive_plis.saturating_add(1);
                    let cached_idr_bytes = cap_for_rtcp.last_keyframe_len();
                    let plan = resolve_pli_recovery_plan(next_count, lan_direct_now, cached_idr_bytes);
                    let cooldown = Duration::from_millis(plan.cooldown_ms);
                    if elapsed >= cooldown {
                        last_pli = Instant::now();
                        sent_at_last_pli = sent_now;
                        consecutive_plis = next_count;
                        match plan.action {
                            PliRecoveryAction::ReplayCachedIdr => {
                                tracing::info!(
                                    consecutive_plis,
                                    cooldown_ms = plan.cooldown_ms,
                                    cached_idr_bytes,
                                    "received RTCP PLI/FIR from peer, replaying single cached IDR"
                                );
                                cap_for_rtcp.push_cached_keyframe_or_force(&slot_for_rtcp);
                            }
                            PliRecoveryAction::ForceNormalKeyframe => {
                                tracing::info!(
                                    consecutive_plis,
                                    cooldown_ms = plan.cooldown_ms,
                                    "received RTCP PLI/FIR from peer, forcing fresh keyframe"
                                );
                                cap_for_rtcp.force_keyframe();
                            }
                            PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct } => {
                                if let Some(cap_bps) = resolve_pli_recovery_cap_bps(lan_direct_now, effective_relay) {
                                    let base_bps = qos.current_bitrate_bps().max(VideoQosController::FLOOR_BPS);
                                    let recovery_bps = ((base_bps as u64 * bitrate_pct as u64) / 100)
                                        .clamp(VideoQosController::FLOOR_BPS as u64, cap_bps as u64) as u32;
                                    // Emit a single compact recovery IDR without crushing QoS bitrate or
                                    // RTP pacer; capture_vt restores normal rate after this IDR, and real
                                    // congestion is driven solely by RTCP fraction_lost.
                                    tracing::info!(
                                        consecutive_plis,
                                        cooldown_ms = plan.cooldown_ms,
                                        recovery_kbps = recovery_bps / 1000,
                                        lan_direct = lan_direct_now,
                                        relay_pair = effective_relay,
                                        "received repeated RTCP PLI/FIR, forcing compact reflow recovery IDR"
                                    );
                                    cap_for_rtcp.force_recovery_keyframe(recovery_bps);
                                } else {
                                    tracing::info!(
                                        consecutive_plis,
                                        cooldown_ms = plan.cooldown_ms,
                                        lan_direct = lan_direct_now,
                                        "received repeated RTCP PLI/FIR on LAN direct, forcing keyframe without bitrate crush"
                                    );
                                    cap_for_rtcp.force_keyframe();
                                }
                            }
                        }
                    }
                }
            });
        }

        let dc = pc.create_data_channel("zterm-input", None).await?;
        let progress = Arc::clone(&sent);
        let weak_dc = Arc::downgrade(&dc);
        dc.on_open(Box::new(move || Box::pin(async move {
            if let Some(channel) = weak_dc.upgrade() {
                let message = format!("zterm-media-v1:{}", progress.load(Ordering::Relaxed));
                if let Err(error) = channel.send_text(message).await {
                    tracing::warn!(%error, "cannot advertise media activity");
                }
            }
        })));
        let weak_dc = Arc::downgrade(&dc);
        let progress = Arc::clone(&sent);
        let source = shared_capture.as_ref().or(owned_capture.as_ref()).map(Arc::downgrade);
        let lan_direct_for_dc = Arc::clone(&is_lan_direct);
        let relay_pair_for_dc = Arc::clone(&is_relay_pair);
        let dc_tx = event_tx.clone();
        dc.on_message(Box::new(move |msg: DataChannelMessage| {
            let tx = dc_tx.clone();
            if let Some(keyframe) = media_request(&msg.data) {
                if keyframe {
                    if let Some(capture) = source.as_ref().and_then(|weak| weak.upgrade()) {
                        let lan_direct_now = lan_direct_for_dc.load(Ordering::Acquire);
                        let effective_relay = relay_only || relay_pair_for_dc.load(Ordering::Acquire);
                        if let Some(cap_bps) = resolve_pli_recovery_cap_bps(lan_direct_now, effective_relay) {
                            let compact_bps = capture.applied_encoding().0.min(cap_bps).max(VideoQosController::FLOOR_BPS);
                            capture.force_recovery_keyframe(compact_bps);
                        } else {
                            capture.force_keyframe();
                        }
                    }
                }
                let channel = weak_dc.upgrade();
                let message = format!("zterm-media-v1:{}", progress.load(Ordering::Relaxed));
                return Box::pin(async move {
                    if let Some(channel) = channel {
                        if let Err(error) = channel.send_text(message).await {
                            tracing::warn!(%error, "cannot send media activity");
                        }
                    }
                });
            }
            Box::pin(async move {
                let _ = tx.send(WebRtcEvent::DataChannelInput(msg.data));
            })
        }));

        let fast_dc = pc
            .create_data_channel(
                "zterm-input-fast",
                Some(RTCDataChannelInit {
                    ordered: Some(false),
                    max_retransmits: Some(0),
                    ..Default::default()
                }),
            )
            .await?;
        let fast_dc_tx = event_tx.clone();
        fast_dc.on_message(Box::new(move |msg: DataChannelMessage| {
            let tx = fast_dc_tx.clone();
            Box::pin(async move {
                let _ = tx.send(WebRtcEvent::DataChannelInput(msg.data));
            })
        }));

        let audio_dc = pc
            .create_data_channel(
                AUDIO_DATA_CHANNEL_LABEL,
                Some(RTCDataChannelInit {
                    ordered: Some(false),
                    max_retransmits: Some(0),
                    ..Default::default()
                }),
            )
            .await?;
        let audio_dc_tx = event_tx.clone();
        audio_dc.on_message(Box::new(move |msg: DataChannelMessage| {
            if !msg.is_string {
                if let Some((sample_rate, pcm_le)) = parse_virtual_mic_pcm_frame(&msg.data) {
                    let _ = audio_dc_tx.send(WebRtcEvent::VirtualMicPcm {
                        sample_rate,
                        pcm_le,
                    });
                }
            }
            Box::pin(async {})
        }));

        let _diag_dc = attach_diag_probe_channel(
            &pc,
            Arc::clone(&is_closed),
            Arc::clone(&is_relay_pair),
            Arc::clone(&is_lan_direct),
            relay_only,
            Arc::clone(&selected_pair_label),
        )
        .await?;

        let ice_tx = event_tx.clone();
        let prefixes_for_local = Arc::clone(&local_lan_prefixes);
        let connected_for_ice = Arc::clone(&is_connected);
        let closed_for_ice = Arc::clone(&is_closed);
        pc.on_ice_candidate(Box::new(move |c| {
            let tx = ice_tx.clone();
            let prefixes = Arc::clone(&prefixes_for_local);
            let connected = Arc::clone(&connected_for_ice);
            let closed = Arc::clone(&closed_for_ice);
            Box::pin(async move {
                if let Some(c) = c {
                    if let Ok(json) = c.to_json() {
                        if let Some(prefix) = extract_host_private_lan_prefix(&json.candidate) {
                            if let Ok(mut guard) = prefixes.lock() {
                                guard.insert(prefix);
                            }
                        }
                        let guard_snapshot = prefixes.lock().map(|g| g.clone()).unwrap_or_default();
                        let (candidate, raw_delay_ms) =
                            prioritize_and_classify_ice_candidate(&json.candidate, &guard_snapshot, relay_only);
                        // Emit same-subnet LAN and srflx/prflx immediately at t=0ms so UDP hole
                        // punching races uncontested before delayed Tailscale (600ms) and TURN
                        // relay (1500ms).
                        let (cand_typ, cand_ip) = summarize_ice_candidate_for_log(&candidate);
                        let is_p2p = cand_typ == "srflx" || cand_typ == "prflx";
                        let delay_ms = if is_p2p { 0 } else { raw_delay_ms };
                        tracing::info!(
                            direction = "local",
                            candidate_type = %cand_typ,
                            ip = %cand_ip,
                            delay_ms,
                            relay_only,
                            "webrtc ICE candidate scheduled"
                        );
                        let ice_cand = RemoteWindowStreamIceCandidate {
                            candidate,
                            sdp_mid: json.sdp_mid,
                            sdp_m_line_index: json.sdp_mline_index,
                            username_fragment: json.username_fragment,
                        };
                        if delay_ms > 0 {
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                                if connected.load(Ordering::Acquire) || closed.load(Ordering::Acquire) {
                                    return;
                                }
                                let _ = tx.send(WebRtcEvent::IceCandidate(ice_cand));
                            });
                        } else {
                            let _ = tx.send(WebRtcEvent::IceCandidate(ice_cand));
                        }
                    }
                }
            })
        }));

        let state_tx = event_tx.clone();
        let active_cap_for_state = Arc::clone(&active_cap);
        let active_slot_for_state = Arc::clone(&active_slot);
        let pc_for_state = Arc::downgrade(&pc);
        let connected_for_state = Arc::clone(&is_connected);
        let lan_direct_for_state = Arc::clone(&is_lan_direct);
        let relay_pair_for_state = Arc::clone(&is_relay_pair);
        let pair_label_for_state = Arc::clone(&selected_pair_label);
        let pacer_for_state = Arc::clone(&pacer_bps);
        let wan_init_for_state = Arc::clone(&wan_init_override);
        let reg_lan_for_state = Arc::clone(&registered_lan_sub);
        pc.on_peer_connection_state_change(Box::new(move |s| {
            let tx = state_tx.clone();
            let active_cap_connected = Arc::clone(&active_cap_for_state);
            let active_slot_connected = Arc::clone(&active_slot_for_state);
            let pc_weak = pc_for_state.clone();
            let connected_flag = Arc::clone(&connected_for_state);
            let lan_direct_flag = Arc::clone(&lan_direct_for_state);
            let relay_pair_flag = Arc::clone(&relay_pair_for_state);
            let pair_label_flag_main = Arc::clone(&pair_label_for_state);
            let reg_lan_flag = Arc::clone(&reg_lan_for_state);
            let pacer_flag = Arc::clone(&pacer_for_state);
            let wan_init_flag = Arc::clone(&wan_init_for_state);
            Box::pin(async move {
                if s == RTCPeerConnectionState::Connected {
                    let mut lan_direct = false;
                    let mut relay_pair = relay_only;
                    if let Some(pc_ref) = pc_weak.upgrade() {
                        if let Some(pair) = pc_ref.sctp().transport().ice_transport().get_selected_candidate_pair().await {
                            let pair_text = pair.to_string();
                            relay_pair = relay_only || is_relay_pair_str(&pair_text);
                            lan_direct = !relay_pair && is_lan_direct_pair_str(&pair_text);
                            lan_direct_flag.store(lan_direct, Ordering::Release);
                            relay_pair_flag.store(relay_pair, Ordering::Release);
                            if let Ok(mut g) = pair_label_flag_main.lock() {
                                *g = pair_text.clone();
                            }
                            let policy_lock = zterm_network::active_network_policy().short_sha256();
                            let selected_connect = zterm_network::transition_scenario_policy(
                                zterm_network::ScenarioTransitionInput {
                                    from_state: zterm_network::ScenarioFsmState::Idle,
                                    event: zterm_network::ScenarioFsmEvent::Connect,
                                    effective_relay: relay_pair,
                                    lan_direct,
                                    shared_with_other_tier: false,
                                    explicit_lan_primary: false,
                                    is_atlas: false,
                                },
                            );
                            let sc_dbg = zterm_network::NetworkStreamDebugContext::from_selected(&selected_connect);
                            tracing::info!(
                                prev_scenario = sc_dbg.prev_scenario,
                                scenario = sc_dbg.scenario,
                                conflict_op = sc_dbg.conflict_op,
                                matched_rule = sc_dbg.matched_rule,
                                path_class = sc_dbg.path_class,
                                policy_lock,
                                pair = %pair_text,
                                lan_direct,
                                relay_pair,
                                "webrtc connected: selected ICE candidate pair"
                            );
                        }
                    }
                    let effective_relay = relay_only || relay_pair;
                    let cap_opt = active_cap_connected
                        .lock()
                        .ok()
                        .and_then(|g| g.as_ref().and_then(|w| w.upgrade()));
                    let slot_connected = active_slot_connected
                        .lock()
                        .ok()
                        .map(|g| Arc::clone(&*g));
                    if let (Some(cap), Some(slot_connected)) = (cap_opt, slot_connected) {
                        if lan_direct && !reg_lan_flag.swap(true, Ordering::AcqRel) {
                            cap.inc_lan_subscribers();
                        }
                        let (cap_w, cap_h) = cap.dimensions();
                        let high_res_4k = (cap_w as u64).saturating_mul(cap_h as u64) >= 6_000_000;
                        let ceiling_bps = cap.max_bitrate_bps().max(VideoQosController::FLOOR_BPS);
                        let ceiling_fps = cap.max_fps().clamp(5, 144);
                        let mut applied_wan_initial_cap: Option<u32> = None;
                        let shared_subs = cap.subscriber_count();
                        let lan_subs = cap.lan_subscriber_count();
                        let has_lan_subscriber = lan_subs > 0;
                        let has_wan_subscriber = shared_subs > lan_subs || !lan_direct;
                        let priority_mode = cap.encoder_priority_mode();
                        let explicit_lan_primary = priority_mode == 1;
                        if lan_direct {
                            if !has_wan_subscriber || explicit_lan_primary {
                                cap.set_lan_direct(true);
                                let (lan_start_bps, lan_start_fps) = resolve_stream_startup_rate(
                                    classify_network_path(effective_relay, true),
                                    preference,
                                    ceiling_fps > 60,
                                );
                                let start_bps = ceiling_bps.min(lan_start_bps).max(VideoQosController::FLOOR_BPS);
                                let start_fps = ceiling_fps.min(lan_start_fps).max(10);
                                let (applied_bps, applied_fps, applied_scale) = cap.applied_encoding();
                                if applied_scale < 100
                                    || applied_bps < start_bps
                                    || applied_fps < start_fps
                                {
                                    cap.apply_congestion_encoding_with_scale(start_bps, start_fps, 100);
                                    tracing::info!(
                                        applied_kbps = applied_bps / 1000,
                                        start_kbps = start_bps / 1000,
                                        applied_scale,
                                        start_fps,
                                        "webrtc connected: stepped LAN encoder to table startup rate"
                                    );
                                }
                                if let Ok(mut guard) = wan_init_flag.lock() {
                                    *guard = Some((start_bps, start_fps, 100));
                                }
                                pacer_flag.store(compute_stream_pacer_bps(start_bps, effective_relay, true), Ordering::Relaxed);
                            } else {
                                tracing::info!(
                                    shared_subs,
                                    lan_subs,
                                    "webrtc connected: LAN subscriber yielding to active WAN subscriber on shared encoder"
                                );
                                pacer_flag.store(compute_stream_pacer_bps(ceiling_bps, effective_relay, true), Ordering::Relaxed);
                            }
                        } else if let Some((cap_bps, cap_fps, cap_scale)) =
                            resolve_initial_encode_cap(effective_relay, lan_direct, high_res_4k, ceiling_fps > 60, preference)
                        {
                            let effective_has_lan = if priority_mode == 2 { false } else { has_lan_subscriber };
                            match resolve_subscriber_qos_apply_mode(
                                shared_subs <= 1,
                                lan_direct,
                                effective_has_lan,
                                has_wan_subscriber,
                                explicit_lan_primary,
                            ) {
                                SubscriberQosApplyMode::AdjustEncoderAndPacer => {
                                    let (applied_bps, applied_fps, _applied_scale) = cap.applied_encoding();
                                    let start_bps = cap.max_bitrate_bps().min(cap_bps).max(VideoQosController::FLOOR_BPS);
                                    let start_fps = cap.max_fps().clamp(5, 144).min(cap_fps);
                                    if shared_subs > 1 && applied_bps > start_bps {
                                        let shared_bps = applied_bps.max(cap.max_bitrate_bps()).max(VideoQosController::FLOOR_BPS);
                                        pacer_flag.store(compute_stream_pacer_bps(shared_bps, effective_relay, lan_direct), Ordering::Relaxed);
                                        tracing::info!(
                                            shared_subs,
                                            applied_kbps = applied_bps / 1000,
                                            would_start_kbps = start_bps / 1000,
                                            lan_direct,
                                            relay_only,
                                            relay_pair = effective_relay,
                                            "webrtc connected: preserved active shared encoder rate for joining non-LAN subscriber"
                                        );
                                    } else {
                                        cap.set_lan_direct(false);
                                        let lock_res = should_lock_full_resolution(
                                            cap.is_fullscreen_display(),
                                            (cap_w as u64).saturating_mul(cap_h as u64),
                                            shared_subs > 1,
                                        );
                                        let effective_scale = if lock_res || preference != VideoQualityPreference::Smooth {
                                            100
                                        } else {
                                            cap_scale
                                        };
                                        let should_apply_encoder = cap.supports_live_bitrate_reconfigure()
                                            || applied_bps > start_bps
                                            || applied_fps > start_fps;
                                        if should_apply_encoder {
                                            cap.apply_congestion_encoding_with_scale(start_bps, start_fps, effective_scale);
                                        }
                                        pacer_flag.store(compute_stream_pacer_bps(start_bps, effective_relay, lan_direct), Ordering::Relaxed);
                                        if let Ok(mut guard) = wan_init_flag.lock() {
                                            *guard = Some((start_bps, start_fps, effective_scale));
                                        }
                                        applied_wan_initial_cap = Some(start_bps);
                                        tracing::info!(
                                            wan_initial_cap_kbps = start_bps / 1000,
                                            wan_initial_cap_fps = start_fps,
                                            wan_initial_scale_pct = effective_scale,
                                            preference = ?preference,
                                            lan_direct,
                                            relay_only,
                                            relay_pair = effective_relay,
                                            applied_to_encoder = should_apply_encoder,
                                            "webrtc connected: applied non-LAN initial encode cap"
                                        );
                                    }
                                }
                                SubscriberQosApplyMode::MatchSharedEncoderPacerOnly => {
                                    let shared_bps = cap.max_bitrate_bps().max(VideoQosController::FLOOR_BPS);
                                    pacer_flag.store(compute_stream_pacer_bps(shared_bps, effective_relay, lan_direct), Ordering::Relaxed);
                                    tracing::info!(
                                        shared_subs,
                                        has_lan_subscriber,
                                        shared_encoder_kbps = shared_bps / 1000,
                                        lan_direct,
                                        relay_only,
                                        relay_pair = effective_relay,
                                        "webrtc connected: matched shared encoder pacer (explicit LAN primary)"
                                    );
                                }
                            }
                        }
                        if let Some(start_bps) = applied_wan_initial_cap {
                            // Discard any stale pre-connect high-bitrate IDR (e.g. 184 KB 33 Mbps frame)
                            // before enabling the pump thread, then emit a single compact startup IDR.
                            slot_connected.clear_and_await_keyframe();
                            cap.force_recovery_keyframe(start_bps);
                            tracing::info!(
                                start_kbps = start_bps / 1000,
                                "webrtc connected: cleared pre-connect queue and forced single compact recovery keyframe"
                            );
                        } else if !slot_connected.has_pending_keyframe() {
                            if !lan_direct
                                && cap
                                    .last_keyframe_len()
                                    .is_some_and(|b| b > NON_LAN_MAX_REPLAY_IDR_BYTES)
                            {
                                // Explicit LAN primary: never suppress the initial IDR; request a fresh live IDR instead.
                                cap.force_keyframe();
                                tracing::info!("webrtc connected: forced fresh keyframe for non-LAN subscriber (cached IDR exceeded replay limit)");
                            } else {
                                cap.push_cached_keyframe_or_force(&slot_connected);
                                tracing::info!("webrtc connected: delivered cached IDR or forced keyframe");
                            }
                        }
                    }
                    connected_flag.store(true, Ordering::Release);
                }
                let _ = tx.send(WebRtcEvent::StateChanged(s));
            })
        }));

        let offer = pc.create_offer(None).await?;
        let offer_sdp = offer.sdp.clone();
        pc.set_local_description(offer).await?;

        let lan_cap_weak = shared_capture
            .as_ref()
            .or(owned_capture.as_ref())
            .map(Arc::downgrade);
        let session = Arc::new(Self {
            pc,
            audio_dc,
            audio_rtp_queue,
            audio_negotiated,
            audio_high_loss,
            capture: Mutex::new(shared_capture.or(owned_capture)),
            lan_capture: StdMutex::new(lan_cap_weak),
            active_cap: Arc::clone(&active_cap),
            active_slot: Arc::clone(&active_slot),
            slot_swap: Arc::clone(&slot_swap),
            wan_init_override: Arc::clone(&wan_init_override),
            sent: Arc::clone(&sent),
            pacer_bps: Arc::clone(&pacer_bps),
            relay_only,
            is_connected: Arc::clone(&is_connected),
            is_closed: Arc::clone(&is_closed),
            video_paused: Arc::clone(&video_paused),
            is_lan_direct: Arc::clone(&is_lan_direct),
            is_relay_pair: Arc::clone(&is_relay_pair),
            registered_lan_sub: Arc::clone(&registered_lan_sub),
            local_lan_prefixes,
            pending_candidates: Mutex::new(Vec::new()),
            remote_desc_set: Mutex::new(false),
            heartbeat_tracker,
        });

        // Dedicated blocking frame-pump thread: reads reference-integrity encoded NALUs
        // (never drops an IDR or emits orphaned P-frames) and feeds RTP directly.
        let sink_clone = video_sink.clone();
        let mut h265_packetizer = H265RtpPacketizer::new(DEFAULT_H265_RTP_MTU);
        let mut current_slot = Arc::clone(&slot);
        let active_cap_for_pump = Arc::clone(&active_cap);
        let slot_swap_for_pump = Arc::clone(&slot_swap);
        let connected_for_pump = Arc::clone(&is_connected);
        let closed_for_pump = Arc::clone(&is_closed);
        let video_paused_for_pump = Arc::clone(&video_paused);
        let overflow_for_pump = Arc::clone(&last_overflow_ms);
        let lan_direct_for_pump = Arc::clone(&is_lan_direct);
        let relay_pair_for_pump = Arc::clone(&is_relay_pair);
        let pacer_for_pump = Arc::clone(&pacer_bps);
        let event_tx_for_pump = event_tx.clone();
        let rt_handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name("zterm-webrtc-pump".to_string())
            .spawn(move || {
                let mut last_ts = Instant::now();
                let mut last_pts_us: Option<i64> = None;
                let mut sent_frames: u64 = 0;
                let mut last_overflow_kf = Instant::now() - Duration::from_secs(10);
                let mut consecutive_write_timeouts: u32 = 0;
                'pump: loop {
                while let Some(frame) = current_slot.take_blocking(|| {
                    overflow_for_pump.store(session_epoch.elapsed().as_millis() as u64 + 1, Ordering::Release);
                    if connected_for_pump.load(Ordering::Acquire)
                        && !video_paused_for_pump.load(Ordering::Acquire)
                        && last_overflow_kf.elapsed() >= Duration::from_millis(5_000)
                    {
                        let cap_opt = active_cap_for_pump
                            .lock()
                            .ok()
                            .and_then(|g| g.as_ref().and_then(|w| w.upgrade()));
                        if let Some(cap) = cap_opt {
                            last_overflow_kf = Instant::now();
                            let shared_subs = cap.subscriber_count();
                            let lan_direct_now = lan_direct_for_pump.load(Ordering::Acquire);
                            let effective_relay = relay_only || relay_pair_for_pump.load(Ordering::Acquire);
                            let applied_bps = cap.applied_encoding().0;
                            pacer_for_pump.store(
                                compute_stream_pacer_bps(applied_bps, effective_relay, lan_direct_now),
                                Ordering::Relaxed,
                            );
                            let path_class = classify_network_path(relay_only, lan_direct_now);
                            let policy_lock = zterm_network::active_network_policy().short_sha256();
                            if lan_direct_now || shared_subs > 1 {
                                cap.force_keyframe();
                                tracing::info!(
                                    shared_subs,
                                    lan_direct = lan_direct_now,
                                    path_class = path_class.as_str(),
                                    policy_lock,
                                    applied_kbps = applied_bps / 1000,
                                    "encoded queue overflow: requested normal recovery keyframe without crushing shared encoder"
                                );
                            } else {
                                let recovery_bps = applied_bps.clamp(1_500_000, 4_000_000);
                                cap.force_recovery_keyframe(recovery_bps);
                                tracing::info!(
                                    shared_subs,
                                    lan_direct = lan_direct_now,
                                    path_class = path_class.as_str(),
                                    policy_lock,
                                    recovery_kbps = recovery_bps / 1000,
                                    "encoded queue overflow: requested compact recovery keyframe"
                                );
                            }
                        }
                    }
                }) {
                    if !connected_for_pump.load(Ordering::Acquire)
                        || video_paused_for_pump.load(Ordering::Acquire)
                    {
                        continue;
                    }
                    if frame.is_keyframe || sent_frames % 60 == 0 {
                        if let Some(cap) = active_cap_for_pump
                            .lock()
                            .ok()
                            .and_then(|g| g.as_ref().and_then(|w| w.upgrade()))
                        {
                            let lan_direct_now = lan_direct_for_pump.load(Ordering::Acquire);
                            let effective_relay = relay_only || relay_pair_for_pump.load(Ordering::Acquire);
                            let applied_bps = cap.applied_encoding().0;
                            pacer_for_pump.store(
                                compute_stream_pacer_bps(applied_bps, effective_relay, lan_direct_now),
                                Ordering::Relaxed,
                            );
                        }
                    }
                    let now = Instant::now();
                    let wall_dur = now
                        .saturating_duration_since(last_ts)
                        .max(Duration::from_millis(1))
                        .min(Duration::from_secs(5));
                    last_ts = now;
                    // Use true capture PTS delta so RTP timestamps match the hardware capture
                    // clock instead of pump-thread dequeue timing (prevents 500ms+ jitter buffer
                    // drift on Chromium/Electron receivers).
                    let dur = match last_pts_us {
                        Some(prev) if frame.pts_us > prev => {
                            let delta_us = (frame.pts_us - prev) as u64;
                            Duration::from_micros(delta_us)
                                .max(Duration::from_micros(500))
                                .min(Duration::from_secs(5))
                        }
                        _ => wall_dur,
                    };
                    if frame.pts_us > 0 {
                        last_pts_us = Some(frame.pts_us);
                    }
                    let len = frame.data.len();
                    let kf = frame.is_keyframe;
                    let write_res = rt_handle.block_on(async {
                        tokio::time::timeout(Duration::from_secs(4), async {
                            match &sink_clone {
                                VideoTrackSink::H264(track) => {
                                    let sample = Sample {
                                        data: frame.data,
                                        duration: dur,
                                        ..Default::default()
                                    };
                                    track.write_sample(&sample).await
                                }
                                VideoTrackSink::Hevc(track) => {
                                    let samples_90k = (dur.as_secs_f64() * 90_000.0).round() as u32;
                                    let packets = h265_packetizer.packetize_frame(&frame.data, samples_90k.max(1));
                                    for pkt in packets {
                                        track.write_rtp(&pkt).await?;
                                    }
                                    Ok(())
                                }
                            }
                        })
                        .await
                    });
                    match write_res {
                        Ok(Ok(_)) => {
                            consecutive_write_timeouts = 0;
                            sent_frames += 1;
                            sent.store(sent_frames, Ordering::Relaxed);
                            if sent_frames <= 3 || sent_frames % 120 == 0 {
                                tracing::info!(sent_frames, bytes = len, keyframe = kf, "webrtc write_sample ok");
                            }
                        }
                        Ok(Err(err)) => {
                            consecutive_write_timeouts = 0;
                            tracing::warn!(%err, "webrtc write_sample failed");
                        }
                        Err(_) => {
                            consecutive_write_timeouts = consecutive_write_timeouts.saturating_add(1);
                            match crate::pump_policy::decide_write_sample_timeout(consecutive_write_timeouts) {
                                crate::pump_policy::WriteSampleTimeoutAction::CloseWedgedSubscriber => {
                                    tracing::warn!(
                                        consecutive_write_timeouts,
                                        "webrtc write_sample exceeded timeout threshold; closing wedged subscriber"
                                    );
                                    let _ = event_tx_for_pump.send(WebRtcEvent::WriteSampleTimedOut {
                                        consecutive_timeouts: consecutive_write_timeouts,
                                    });
                                    break 'pump;
                                }
                                crate::pump_policy::WriteSampleTimeoutAction::DropAndWarn => {
                                    if crate::pump_policy::should_log_write_sample_timeout(consecutive_write_timeouts) {
                                        tracing::warn!(
                                            consecutive_write_timeouts,
                                            "webrtc write_sample timed out after 4s; dropping frame without closing channel"
                                        );
                                    }
                                }
                                crate::pump_policy::WriteSampleTimeoutAction::Ok => {}
                            }
                        }
                    }
                }
                if let Some(swapped) = wait_for_swapped_slot_or_close(
                    &slot_swap_for_pump,
                    &closed_for_pump,
                    &event_tx_for_pump,
                ) {
                    current_slot = swapped;
                    last_pts_us = None;
                    consecutive_write_timeouts = 0;
                    continue 'pump;
                }
                break 'pump;
                }
            })?;

        Ok((session, offer_sdp))
    }

    pub async fn set_answer(&self, answer_sdp: &str) -> anyhow::Result<()> {
        let local_prefixes = self.local_lan_prefixes.lock().map(|g| g.clone()).unwrap_or_default();
        let (normalized_sdp, deferred_candidates) =
            split_and_prioritize_sdp_candidates(answer_sdp, &local_prefixes, self.relay_only);
        let deferred_count = deferred_candidates.len();
        if deferred_count > 0 {
            tracing::info!(
                deferred_count,
                relay_only = self.relay_only,
                "webrtc deferred remote SDP ICE candidates"
            );
        }
        let accepted_audio = sdp_accepts_remote_audio(&normalized_sdp);
        let desc = RTCSessionDescription::answer(normalized_sdp)?;
        self.pc.set_remote_description(desc).await?;
        self.audio_negotiated.store(accepted_audio, Ordering::Release);
        tracing::info!(accepted_audio, "webrtc remote SDP answer applied (audio capability gate)");
        *self.remote_desc_set.lock().await = true;
        let pending = {
            let mut guard = self.pending_candidates.lock().await;
            std::mem::take(&mut *guard)
        };
        for cand in pending {
            let _ = self.pc.add_ice_candidate(cand).await;
        }
        for (cand_line, sdp_mid, delay_ms) in deferred_candidates {
            self.spawn_delayed_candidate(
                RTCIceCandidateInit {
                    candidate: cand_line,
                    sdp_mid,
                    sdp_mline_index: None,
                    username_fragment: None,
                },
                delay_ms,
            );
        }
        Ok(())
    }

    fn spawn_delayed_candidate(&self, init: RTCIceCandidateInit, delay_ms: u64) {
        let pc = Arc::clone(&self.pc);
        let connected = Arc::clone(&self.is_connected);
        let closed = Arc::clone(&self.is_closed);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            if connected.load(Ordering::Acquire) || closed.load(Ordering::Acquire) {
                return;
            }
            let _ = pc.add_ice_candidate(init).await;
        });
    }

    pub async fn add_ice_candidate(&self, cand: RemoteWindowStreamIceCandidate) -> anyhow::Result<()> {
        if !allow_ipv6_ice() && is_ipv6_ice_candidate(&cand.candidate) {
            return Ok(());
        }
        let local_prefixes = self.local_lan_prefixes.lock().map(|g| g.clone()).unwrap_or_default();
        let (candidate, delay_ms) =
            prioritize_and_classify_ice_candidate(&cand.candidate, &local_prefixes, self.relay_only);
        let (cand_typ, cand_ip) = summarize_ice_candidate_for_log(&candidate);
        tracing::info!(
            direction = "remote",
            candidate_type = %cand_typ,
            ip = %cand_ip,
            delay_ms,
            relay_only = self.relay_only,
            "webrtc received remote ICE candidate"
        );
        let init = RTCIceCandidateInit {
            candidate,
            sdp_mid: cand.sdp_mid,
            sdp_mline_index: cand.sdp_m_line_index,
            username_fragment: cand.username_fragment,
        };
        if delay_ms > 0 {
            if self.is_connected.load(Ordering::Acquire) || self.is_closed.load(Ordering::Acquire) {
                return Ok(());
            }
            self.spawn_delayed_candidate(init, delay_ms);
            return Ok(());
        }
        if !*self.remote_desc_set.lock().await {
            self.pending_candidates.lock().await.push(init);
            return Ok(());
        }
        self.pc.add_ice_candidate(init).await?;
        Ok(())
    }

    pub async fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        let effective_relay = self.relay_only || self.is_relay_pair.load(Ordering::Acquire);
        let lan_direct = !effective_relay && self.is_lan_direct.load(Ordering::Acquire);
        self.pacer_bps.store(compute_stream_pacer_bps(bitrate_bps, effective_relay, lan_direct), Ordering::Relaxed);
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.update_encoding(bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
        }
    }

    pub async fn update_encoding_with_game_mode(
        &self,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
        game_mode: bool,
    ) {
        let effective_relay = self.relay_only || self.is_relay_pair.load(Ordering::Acquire);
        let lan_direct = !effective_relay && self.is_lan_direct.load(Ordering::Acquire);
        self.pacer_bps.store(compute_stream_pacer_bps(bitrate_bps, effective_relay, lan_direct), Ordering::Relaxed);
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.update_encoding_profile(bitrate_bps, fps, keyframe_interval_sec, shows_cursor, game_mode);
        }
    }

    pub async fn force_keyframe(&self) {
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.force_keyframe();
        }
    }

    pub async fn replay_keyframe_and_force(&self) {
        let slot = self.active_slot.lock().ok().map(|g| Arc::clone(&*g));
        if let (Some(cap), Some(slot)) = (self.capture.lock().await.as_ref(), slot) {
            cap.replay_last_keyframe_to(&slot);
        }
    }

    /// Seamlessly migrates this subscriber from a shared encoder onto an isolated hardware
    /// encoder (e.g. when ICE resolves to Relay/WAN while sharing a high-bitrate LAN encoder).
    pub async fn swap_capture(
        &self,
        new_cap: Arc<CaptureVtSession>,
        new_slot: Arc<LatestFrameSlot>,
        start_bps: u32,
        start_fps: u32,
        start_scale: u32,
    ) {
        let old_cap = self.capture.lock().await.replace(Arc::clone(&new_cap));
        if let Ok(mut guard) = self.active_cap.lock() {
            *guard = Some(Arc::downgrade(&new_cap));
        }
        if self.registered_lan_sub.swap(false, Ordering::AcqRel) {
            if let Ok(mut guard) = self.lan_capture.lock() {
                if let Some(cap) = guard.take().and_then(|w| w.upgrade()) {
                    cap.dec_lan_subscribers();
                }
            }
        }
        if let Ok(mut guard) = self.lan_capture.lock() {
            *guard = Some(Arc::downgrade(&new_cap));
        }
        let old_slot = if let Ok(mut guard) = self.active_slot.lock() {
            Some(std::mem::replace(&mut *guard, Arc::clone(&new_slot)))
        } else {
            None
        };
        if let Ok(mut guard) = self.slot_swap.0.lock() {
            *guard = Some(Arc::clone(&new_slot));
        }
        self.slot_swap.1.notify_all();
        if let Ok(mut guard) = self.wan_init_override.lock() {
            *guard = Some((start_bps, start_fps, start_scale));
        }
        let effective_relay = self.relay_only || self.is_relay_pair.load(Ordering::Acquire);
        self.pacer_bps.store(
            compute_stream_pacer_bps(start_bps, effective_relay, false),
            Ordering::Relaxed,
        );
        if let (Some(prev_cap), Some(prev_slot)) = (old_cap, old_slot) {
            prev_cap.unsubscribe(&prev_slot);
        }
        new_cap.force_recovery_keyframe(start_bps);
    }

    /// Seamlessly migrates a subscriber onto the replacement capture of a shared
    /// group encoder mutated in-place, while preserving each subscriber's own
    /// network tier, pacing cap, and LAN accounting.
    pub async fn swap_shared_group_capture(
        &self,
        new_cap: Arc<CaptureVtSession>,
        new_slot: Arc<LatestFrameSlot>,
    ) {
        let old_cap = self.capture.lock().await.replace(Arc::clone(&new_cap));
        if let Ok(mut guard) = self.active_cap.lock() {
            *guard = Some(Arc::downgrade(&new_cap));
        }
        if self.registered_lan_sub.load(Ordering::Acquire) {
            if let Ok(mut guard) = self.lan_capture.lock() {
                if let Some(prev) = guard.take().and_then(|w| w.upgrade()) {
                    prev.dec_lan_subscribers();
                }
                new_cap.inc_lan_subscribers();
                *guard = Some(Arc::downgrade(&new_cap));
            }
        }
        let old_slot = if let Ok(mut guard) = self.active_slot.lock() {
            Some(std::mem::replace(&mut *guard, Arc::clone(&new_slot)))
        } else {
            None
        };
        if let Ok(mut guard) = self.slot_swap.0.lock() {
            *guard = Some(Arc::clone(&new_slot));
        }
        self.slot_swap.1.notify_all();
        if let (Some(prev_cap), Some(prev_slot)) = (old_cap, old_slot) {
            prev_cap.unsubscribe(&prev_slot);
        }
        new_cap.force_keyframe();
    }

    pub fn set_video_paused(&self, paused: bool) -> bool {
        let was_paused = self.video_paused.swap(paused, Ordering::AcqRel);
        was_paused && !paused
    }

    pub fn is_video_paused(&self) -> bool {
        self.video_paused.load(Ordering::Acquire)
    }

    pub fn dropped_frames(&self) -> u64 {
        self.active_slot
            .lock()
            .ok()
            .map(|s| s.dropped_count())
            .unwrap_or(0)
    }

    pub fn sent_frames(&self) -> u64 {
        self.sent.load(Ordering::Relaxed)
    }

    pub fn is_lan_direct(&self) -> bool {
        self.is_lan_direct.load(Ordering::Acquire)
    }

    pub fn is_relay_pair(&self) -> bool {
        self.relay_only || self.is_relay_pair.load(Ordering::Acquire)
    }

    /// Registers the stream heartbeat atomic timestamp so incoming RTCP reports
    /// keep legacy clients alive across the 135s server heartbeat-only window.
    pub fn set_heartbeat_tracker(&self, tracker: Arc<AtomicU64>) {
        if let Ok(mut guard) = self.heartbeat_tracker.lock() {
            *guard = Some(tracker);
        }
    }

    /// Returns `true` only when the peer connection is connected, open, and
    /// SDP negotiation accepted the Opus `m=audio` track (Fail-Closed otherwise).
    pub fn is_audio_rtp_ready(&self) -> bool {
        !self.is_closed.load(Ordering::Acquire)
            && self.is_connected.load(Ordering::Acquire)
            && self.audio_negotiated.load(Ordering::Acquire)
    }

    pub fn desired_audio_profile_key(&self, game_mode: bool) -> AudioOpusProfileKey {
        let effective_relay = self.relay_only || self.is_relay_pair.load(Ordering::Acquire);
        let lan_direct = self.is_lan_direct.load(Ordering::Acquire);
        let high_loss = self.audio_high_loss.load(Ordering::Acquire);
        let path = classify_network_path(effective_relay, lan_direct);
        resolve_audio_opus_profile(path, game_mode, high_loss).key
    }

    /// Enqueues a pre-encoded stereo Opus packet for RTP delivery without blocking.
    /// Evicts oldest queued frames when full so newest audio always survives.
    pub fn send_audio_opus_rtp(&self, packet: EncodedOpusPacket) -> bool {
        if !self.is_audio_rtp_ready() {
            return false;
        }
        self.audio_rtp_queue.push(packet)
    }

    pub async fn close(&self) {
        self.is_closed.store(true, Ordering::Release);
        self.audio_rtp_queue.close_waiters();
        {
            let _guard = self.slot_swap.0.lock();
            self.slot_swap.1.notify_all();
        }
        if self.registered_lan_sub.swap(false, Ordering::AcqRel) {
            if let Ok(mut guard) = self.lan_capture.lock() {
                if let Some(cap) = guard.take().and_then(|w| w.upgrade()) {
                    cap.dec_lan_subscribers();
                }
            }
        }
        let current_slot = self.active_slot.lock().ok().map(|g| Arc::clone(&*g));
        if let Some(cap) = self.capture.lock().await.take() {
            if let Some(slot) = current_slot {
                cap.unsubscribe(&slot);
            }
        } else if let Some(slot) = current_slot {
            slot.close();
        }
        let _ = self.audio_dc.close().await;
        let _ = self.pc.close().await;
    }
}

#[cfg(target_os = "windows")]
fn enable_windows_high_res_timer() {
    #[link(name = "winmm")]
    extern "system" {
        fn timeBeginPeriod(u_period: u32) -> u32;
    }
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| unsafe {
        let _ = timeBeginPeriod(1);
    });
}

#[cfg(test)]
mod pause_tests {
    use super::{
        parse_virtual_mic_pcm_frame, sdp_accepts_remote_audio, AtomicBool, AudioOpusProfileKey,
        Bytes, DropOldestAudioQueue, Duration, EncodedOpusPacket, AUDIO_FRAME_HEADER_BYTES,
        AUDIO_RTP_QUEUE_CAPACITY, VIRTUAL_MIC_FRAME_MAGIC,
    };
    use std::sync::atomic::Ordering;

    fn build_vmic_frame(magic: [u8; 4], sample_rate: u32, payload: &[u8]) -> Bytes {
        let mut buf = Vec::with_capacity(AUDIO_FRAME_HEADER_BYTES + payload.len());
        buf.extend_from_slice(&magic);
        buf.extend_from_slice(&sample_rate.to_le_bytes());
        buf.extend_from_slice(payload);
        Bytes::from(buf)
    }

    #[test]
    fn parse_virtual_mic_pcm_frame_round_trips_zero_copy() {
        let pcm: [i16; 3] = [0, 1234, -5678];
        let mut payload = Vec::with_capacity(pcm.len() * 2);
        for s in pcm {
            payload.extend_from_slice(&s.to_le_bytes());
        }
        let frame = build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 16_000, &payload);
        let (rate, slice) = parse_virtual_mic_pcm_frame(&frame).expect("valid ZVM1 frame");
        assert_eq!(rate, 16_000);
        assert_eq!(slice.as_ref(), payload.as_slice());
        // Verify O(1) zero-copy Bytes slice shares the exact backing allocation at offset +8.
        assert_eq!(slice.as_ptr(), unsafe { frame.as_ptr().add(AUDIO_FRAME_HEADER_BYTES) });

        // Header-only (empty PCM payload) is valid per length >= 8 contract.
        let empty = build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 48_000, &[]);
        let (empty_rate, empty_slice) = parse_virtual_mic_pcm_frame(&empty).expect("empty ZVM1 frame");
        assert_eq!(empty_rate, 48_000);
        assert!(empty_slice.is_empty());
    }

    #[test]
    fn parse_virtual_mic_pcm_frame_rejects_invalid_inputs() {
        assert!(parse_virtual_mic_pcm_frame(&build_vmic_frame(*b"ZAU1", 16_000, &[0, 0])).is_none());
        assert!(parse_virtual_mic_pcm_frame(&Bytes::from_static(b"ZVM1\x80\x3e\x00")).is_none());
        assert!(parse_virtual_mic_pcm_frame(&build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 16_000, &[1, 2, 3])).is_none());
        assert!(parse_virtual_mic_pcm_frame(&build_vmic_frame(VIRTUAL_MIC_FRAME_MAGIC, 7_999, &[0, 0])).is_none());
    }

    #[test]
    fn sdp_accepts_remote_audio_fails_closed_on_rejected_or_inactive() {
        let accepted_recvonly = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=recvonly\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\n";
        assert!(sdp_accepts_remote_audio(accepted_recvonly));
        let accepted_sendrecv = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendrecv\r\n";
        assert!(sdp_accepts_remote_audio(accepted_sendrecv));
        let rejected_port_zero = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\nm=audio 0 UDP/TLS/RTP/SAVPF 111\r\n";
        assert!(!sdp_accepts_remote_audio(rejected_port_zero));
        let inactive = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=inactive\r\n";
        assert!(!sdp_accepts_remote_audio(inactive));
        let sendonly_peer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly\r\n";
        assert!(!sdp_accepts_remote_audio(sendonly_peer));
        let no_audio = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=recvonly\r\n";
        assert!(!sdp_accepts_remote_audio(no_audio));
    }

    #[test]
    fn drop_oldest_audio_queue_evicts_stale_head_and_keeps_newest_frames() {
        let queue = DropOldestAudioQueue::new(AUDIO_RTP_QUEUE_CAPACITY);
        for i in 0u8..20 {
            assert!(queue.push(EncodedOpusPacket {
                payload: Bytes::from(vec![i]),
                duration: Duration::from_millis(10),
                profile_key: AudioOpusProfileKey::LanLowDelay,
            }));
        }
        let mut drained = Vec::new();
        while let Some(pkt) = queue.pop() {
            drained.push(pkt.payload[0]);
        }
        let expected: Vec<u8> = (4..20).collect();
        assert_eq!(drained, expected);
    }

    #[test]
    fn video_paused_toggle_reports_resume_edge_only_once() {
        let flag = AtomicBool::new(false);
        let set = |paused: bool| flag.swap(paused, Ordering::AcqRel) && !paused;
        assert!(!set(false));
        assert!(!set(true));
        assert!(!set(true));
        assert!(set(false));
        assert!(!set(false));
    }

    #[tokio::test]
    async fn pump_thread_timeout_inside_async_block_on_does_not_panic_for_missing_reactor() {
        let rt_handle = tokio::runtime::Handle::current();
        let joined = std::thread::Builder::new()
            .name("test-pump-timeout".to_string())
            .spawn(move || {
                let res = rt_handle.block_on(async {
                    tokio::time::timeout(
                        std::time::Duration::from_millis(50),
                        async { 42u32 },
                    )
                    .await
                });
                assert_eq!(res.unwrap(), 42);
            })
            .expect("spawn thread")
            .join();
        assert!(joined.is_ok());
    }

    #[tokio::test]
    async fn h265_media_engine_negotiates_offer_and_accepts_chromium_answer() {
        use super::*;
        for answer_fmtp in ["profile-id=1;tier-flag=0;level-id=93;tx-mode=SRST", ""] {
            let mut offer_m = MediaEngine::default();
            offer_m.register_default_codecs().unwrap();
            register_h265_codec(&mut offer_m).unwrap();
            let offer_api = APIBuilder::new().with_media_engine(offer_m).build();
            let offer_pc = offer_api
                .new_peer_connection(RTCConfiguration::default())
                .await
                .unwrap();
            let track = Arc::new(TrackLocalStaticRTP::new(
                RTCRtpCodecCapability {
                    mime_type: MIME_TYPE_H265.to_owned(),
                    clock_rate: 90000,
                    sdp_fmtp_line: String::new(),
                    ..Default::default()
                },
                "video".to_string(),
                "zterm-remote-window".to_string(),
            ));
            offer_pc
                .add_track(track as Arc<dyn TrackLocal + Send + Sync>)
                .await
                .unwrap();
            let offer = offer_pc.create_offer(None).await.unwrap();
            assert!(
                offer.sdp.contains("a=rtpmap:118 H265/90000"),
                "expected H265/90000 in offer SDP:\n{}",
                offer.sdp
            );
            offer_pc.set_local_description(offer.clone()).await.unwrap();

            let mut answer_m = MediaEngine::default();
            answer_m
                .register_codec(
                    RTCRtpCodecParameters {
                        capability: RTCRtpCodecCapability {
                            mime_type: MIME_TYPE_H265.to_owned(),
                            clock_rate: 90000,
                            channels: 0,
                            sdp_fmtp_line: answer_fmtp.to_owned(),
                            rtcp_feedback: vec![
                                RTCPFeedback { typ: "nack".to_owned(), parameter: "".to_owned() },
                                RTCPFeedback { typ: "nack".to_owned(), parameter: "pli".to_owned() },
                            ],
                        },
                        payload_type: 118,
                        ..Default::default()
                    },
                    RTPCodecType::Video,
                )
                .unwrap();
            let answer_api = APIBuilder::new().with_media_engine(answer_m).build();
            let answer_pc = answer_api
                .new_peer_connection(RTCConfiguration::default())
                .await
                .unwrap();
            answer_pc.set_remote_description(offer.clone()).await.unwrap();
            let answer = answer_pc.create_answer(None).await.unwrap();
            assert!(
                answer.sdp.contains("H265/90000"),
                "expected H265/90000 in answer SDP (fmtp={answer_fmtp:?}):\n{}\nOFFER:\n{}",
                answer.sdp,
                offer.sdp
            );
            offer_pc.set_remote_description(answer).await.unwrap();

            let _ = offer_pc.close().await;
            let _ = answer_pc.close().await;
        }
    }

    #[tokio::test]
    async fn h264_media_engine_never_advertises_h265_in_offer() {
        use super::*;
        let mut offer_m = MediaEngine::default();
        register_h264_video_codecs(&mut offer_m).unwrap();
        let offer_api = APIBuilder::new().with_media_engine(offer_m).build();
        let offer_pc = offer_api
            .new_peer_connection(RTCConfiguration::default())
            .await
            .unwrap();
        let track = Arc::new(TrackLocalStaticSample::new(
            RTCRtpCodecCapability {
                mime_type: MIME_TYPE_H264.to_owned(),
                ..Default::default()
            },
            "video".to_string(),
            "zterm-remote-window".to_string(),
        ));
        offer_pc
            .add_track(track as Arc<dyn TrackLocal + Send + Sync>)
            .await
            .unwrap();
        let offer = offer_pc.create_offer(None).await.unwrap();
        assert!(
            offer.sdp.contains("H264/90000"),
            "expected H264/90000 in offer SDP:\n{}",
            offer.sdp
        );
        assert!(
            !offer.sdp.contains("H265/90000") && !offer.sdp.contains("HEVC/90000"),
            "H.264 offer must NEVER advertise H265/HEVC:\n{}",
            offer.sdp
        );
        let _ = offer_pc.close().await;
    }

    #[test]
    fn diag_probe_frame_and_start_parser_clamp_bounds() {
        let req = super::parse_diag_probe_start(
            br#"{"type":"diag-probe-start","probeId":"p1","packetBytes":99999,"targetBps":999999999,"durationMs":50}"#,
        )
        .expect("valid probe start");
        assert_eq!(req.probe_id, "p1");
        assert_eq!(req.packet_bytes, 1400);
        assert_eq!(req.target_bps, 20_000_000);
        assert_eq!(req.duration_ms, 300);

        let frame = super::build_zprb_probe_frame(0xdead_beef, 42, 123456, 768);
        assert_eq!(frame.len(), 768);
        assert_eq!(&frame[0..4], b"ZPRB");
        assert_eq!(u32::from_be_bytes([frame[4], frame[5], frame[6], frame[7]]), 0xdead_beef);
        assert_eq!(u32::from_be_bytes([frame[8], frame[9], frame[10], frame[11]]), 42);
        assert_eq!(
            u64::from_be_bytes([frame[12], frame[13], frame[14], frame[15], frame[16], frame[17], frame[18], frame[19]]),
            123456
        );
        assert!(super::parse_diag_probe_start(br#"{"type":"other"}"#).is_none());
    }

    #[test]
    fn pump_emits_source_stopped_and_resumes_after_async_slot_swap() {
        let slot_swap = super::Arc::new((
            super::StdMutex::new(None),
            std::sync::Condvar::new(),
        ));
        let closed = super::Arc::new(AtomicBool::new(false));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let swap_bg = super::Arc::clone(&slot_swap);
        let closed_bg = super::Arc::clone(&closed);
        let waiter = std::thread::spawn(move || {
            super::wait_for_swapped_slot_or_close(&swap_bg, &closed_bg, &tx)
        });

        let ev = rx.blocking_recv().expect("expected SourceStopped event");
        assert!(matches!(ev, crate::WebRtcEvent::SourceStopped));

        let replacement = zterm_capture_vt::LatestFrameSlot::new();
        {
            let mut guard = slot_swap.0.lock().unwrap();
            *guard = Some(super::Arc::clone(&replacement));
        }
        slot_swap.1.notify_all();

        let received = waiter.join().unwrap().expect("expected replacement slot");
        assert!(super::Arc::ptr_eq(&received, &replacement));
    }

    #[test]
    fn pump_wait_exits_cleanly_when_session_closes() {
        let slot_swap = super::Arc::new((
            super::StdMutex::new(None),
            std::sync::Condvar::new(),
        ));
        let closed = super::Arc::new(AtomicBool::new(false));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let swap_bg = super::Arc::clone(&slot_swap);
        let closed_bg = super::Arc::clone(&closed);
        let waiter = std::thread::spawn(move || {
            super::wait_for_swapped_slot_or_close(&swap_bg, &closed_bg, &tx)
        });

        let ev = rx.blocking_recv().expect("expected SourceStopped event");
        assert!(matches!(ev, crate::WebRtcEvent::SourceStopped));

        closed.store(true, std::sync::atomic::Ordering::Release);
        {
            let _guard = slot_swap.0.lock().unwrap();
            slot_swap.1.notify_all();
        }
        assert!(waiter.join().unwrap().is_none());
    }

    #[test]
    fn pump_returns_pending_slot_without_emitting_source_stopped() {
        let replacement = zterm_capture_vt::LatestFrameSlot::new();
        let slot_swap = (
            super::StdMutex::new(Some(super::Arc::clone(&replacement))),
            std::sync::Condvar::new(),
        );
        let closed = AtomicBool::new(false);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();

        let received = super::wait_for_swapped_slot_or_close(&slot_swap, &closed, &tx)
            .expect("expected pre-queued swap slot");
        assert!(super::Arc::ptr_eq(&received, &replacement));
        assert!(rx.try_recv().is_err());
    }
}
