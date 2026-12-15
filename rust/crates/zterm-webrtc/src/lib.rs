pub mod qos_fsm;

use bytes::Bytes;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex};
use webrtc::api::interceptor_registry::register_default_interceptors;
use webrtc::api::media_engine::{MediaEngine, MIME_TYPE_H264, MIME_TYPE_HEVC};
use webrtc::api::setting_engine::SettingEngine;
use webrtc::api::APIBuilder;
use webrtc::data_channel::data_channel_init::RTCDataChannelInit;
use webrtc::data_channel::data_channel_message::DataChannelMessage;
use webrtc::ice::network_type::NetworkType;
use webrtc::ice::url::{ProtoType, SchemeType, Url};
use webrtc::ice_transport::ice_candidate::RTCIceCandidateInit;
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::interceptor::registry::Registry;
use webrtc::interceptor::stream_info::StreamInfo;
use webrtc::interceptor::{
    Attributes, Error as InterceptorError, Interceptor, InterceptorBuilder, RTCPReader, RTCPWriter,
    RTPReader, RTPWriter,
};
type InterceptorResult<T> = std::result::Result<T, InterceptorError>;
use webrtc::media::Sample;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::policy::ice_transport_policy::RTCIceTransportPolicy;
pub use webrtc::peer_connection::peer_connection_state::RTCPeerConnectionState;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtp_transceiver::rtp_codec::RTCRtpCodecCapability;
use webrtc::track::track_local::track_local_static_sample::TrackLocalStaticSample;
use webrtc::track::track_local::TrackLocal;
use zterm_capture_vt::{CaptureConfig, CaptureVtSession, LatestFrameSlot, VideoCodec};
use zterm_protocol::{RemoteWindowIceServer, RemoteWindowStreamIceCandidate};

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
}

// A versioned control frame on the per-peer reliable channel. Normal input
// envelopes are JSON and remain untouched.
fn media_request(data: &[u8]) -> Option<bool> {
    match data {
        b"zterm-media-v1:sample" => Some(false),
        b"zterm-media-v1:keyframe" => Some(true),
        _ => None,
    }
}

pub struct WebRtcStreamSession {
    pc: Arc<RTCPeerConnection>,
    capture: Mutex<Option<Arc<CaptureVtSession>>>,
    slot: Arc<LatestFrameSlot>,
    pacer_bps: Arc<AtomicU64>,
    relay_only: bool,
    pending_candidates: Mutex<Vec<RTCIceCandidateInit>>,
    remote_desc_set: Mutex<bool>,
}

impl WebRtcStreamSession {
    pub async fn start_shared(
        shared_capture: Arc<CaptureVtSession>,
        codec: VideoCodec,
        ice_servers: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        let sub_slot = shared_capture.subscribe();
        Self::start_internal(Some(shared_capture), None, sub_slot, codec, ice_servers, relay_only, event_tx).await
    }

    pub async fn start(
        capture_cfg: CaptureConfig,
        ice_servers: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        let codec = capture_cfg.codec;
        let (capture, slot) = CaptureVtSession::start(capture_cfg)?;
        Self::start_internal(None, Some(Arc::new(capture)), slot, codec, ice_servers, relay_only, event_tx).await
    }

    async fn start_internal(
        shared_capture: Option<Arc<CaptureVtSession>>,
        owned_capture: Option<Arc<CaptureVtSession>>,
        slot: Arc<LatestFrameSlot>,
        codec: VideoCodec,
        ice_servers_in: Vec<RemoteWindowIceServer>,
        relay_only: bool,
        event_tx: mpsc::UnboundedSender<WebRtcEvent>,
    ) -> anyhow::Result<(Arc<Self>, String)> {
        let initial_pacer_bps = shared_capture
            .as_ref()
            .or(owned_capture.as_ref())
            .map(|c| c.max_bitrate_bps())
            .unwrap_or(4_000_000);
        let pacer_bps = Arc::new(AtomicU64::new(compute_stream_pacer_bps(initial_pacer_bps, relay_only)));
        let is_connected = Arc::new(AtomicBool::new(false));
        let mut m = MediaEngine::default();
        m.register_default_codecs()?;
        let mut registry = Registry::new();
        registry = register_default_interceptors(registry, &mut m)?;
        registry.add(Box::new(RtpPacerBuilder {
            pacer_bps: Arc::clone(&pacer_bps),
        }));
        let mut se = SettingEngine::default();
        if !allow_ipv6_ice() {
            // Prefer stable IPv4 paths (LAN / Tailscale / IPv4 srflx / IPv4 TURN) and avoid
            // high-loss/flapping IPv6 candidate pairs unless explicitly opted in.
            se.set_network_types(vec![NetworkType::Udp4, NetworkType::Tcp4]);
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
        if ice_servers.is_empty() {
            ice_servers.push(RTCIceServer {
                urls: vec!["stun:stun.cloudflare.com:3478".to_string()],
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

        let mime = match codec {
            VideoCodec::Hevc => MIME_TYPE_HEVC.to_owned(),
            VideoCodec::H264 => MIME_TYPE_H264.to_owned(),
        };
        let video_track = Arc::new(TrackLocalStaticSample::new(
            RTCRtpCodecCapability {
                mime_type: mime,
                ..Default::default()
            },
            "video".to_string(),
            "zterm-remote-window".to_string(),
        ));
        let rtp_sender = pc
            .add_track(Arc::clone(&video_track) as Arc<dyn TrackLocal + Send + Sync>)
            .await?;

        let recovery = Arc::new(RecoveryGate::default());
        let cap = shared_capture.as_ref().or(owned_capture.as_ref()).ok_or_else(|| anyhow::anyhow!("missing capture"))?;
        let feedback = Arc::new(std::sync::Mutex::new(VideoQosController::new(
            initial_pacer_bps, cap.max_fps(),
        )));
        let pump_pacer = Arc::clone(&pacer_bps);
        {
            let cap_for_rtcp = Arc::clone(cap);
            let slot_for_rtcp = Arc::clone(&slot);
            let pacer_for_rtcp = Arc::clone(&pacer_bps);
            let feedback = Arc::clone(&feedback);
            let recovery = Arc::clone(&recovery);
            tokio::spawn(async move {
                let mut last_pli = Instant::now() - Duration::from_secs(10);
                let mut consecutive_plis: u32 = 0;

                while let Ok((packets, _)) = rtp_sender.read_rtcp().await {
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
                    if sample.is_some() {
                        feedback.lock().unwrap().adjust(sample, &cap_for_rtcp, &pacer_for_rtcp, relay_only);
                    }

                    // 2. Faster PLI/FIR recovery (900ms initial cooldown instead of 2500ms).
                    let wants_keyframe = packets.iter().any(|pkt| {
                        pkt.as_any().downcast_ref::<webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication>().is_some()
                            || pkt.as_any().downcast_ref::<webrtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest>().is_some()
                    });
                    if !wants_keyframe {
                        continue;
                    }
                    let elapsed = last_pli.elapsed();
                    if elapsed >= Duration::from_secs(6) {
                        consecutive_plis = 0;
                    }
                    let cooldown = if consecutive_plis >= 2 {
                        Duration::from_millis(2500)
                    } else {
                        Duration::from_millis(900)
                    };
                    if elapsed >= cooldown && recovery.claim(Instant::now()).is_ok() {
                        last_pli = Instant::now();
                        consecutive_plis = consecutive_plis.saturating_add(1);
                        tracing::info!(consecutive_plis, "RTCP PLI/FIR requesting one fresh keyframe");
                        request_recovery(&cap_for_rtcp, &slot_for_rtcp, &tokio::runtime::Handle::current());
                    }
                }
            });
        }

        let dc = pc.create_data_channel("zterm-input", None).await?;
        let sent = Arc::new(AtomicU64::new(0));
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
        let dc_tx = event_tx.clone();
        let dc_recovery = Arc::clone(&recovery);
        let dc_slot = Arc::clone(&slot);
        dc.on_message(Box::new(move |msg: DataChannelMessage| {
            let tx = dc_tx.clone();
            if let Some(keyframe) = media_request(&msg.data) {
                if keyframe && dc_recovery.claim(Instant::now()).is_ok() {
                    if let Some(capture) = source.as_ref().and_then(|weak| weak.upgrade()) {
                        request_recovery(&capture, &dc_slot, &tokio::runtime::Handle::current());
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

        let ice_tx = event_tx.clone();
        pc.on_ice_candidate(Box::new(move |c| {
            let tx = ice_tx.clone();
            Box::pin(async move {
                if let Some(c) = c {
                    if let Ok(json) = c.to_json() {
                        let candidate = deprioritize_tailscale_host_candidate(&json.candidate);
                        let _ = tx.send(WebRtcEvent::IceCandidate(RemoteWindowStreamIceCandidate {
                            candidate,
                            sdp_mid: json.sdp_mid,
                            sdp_m_line_index: json.sdp_mline_index,
                            username_fragment: json.username_fragment,
                        }));
                    }
                }
            })
        }));

        let state_tx = event_tx.clone();
        let cap_for_state = shared_capture.as_ref().or(owned_capture.as_ref()).map(Arc::clone);
        let pc_for_state = Arc::downgrade(&pc);
        let connected_for_state = Arc::clone(&is_connected);
        let state_slot = Arc::clone(&slot);
        pc.on_peer_connection_state_change(Box::new(move |s| {
            let tx = state_tx.clone();
            let cap_connected = cap_for_state.clone();
            let state_slot = Arc::clone(&state_slot);
            let pc_weak = pc_for_state.clone();
            let connected_flag = Arc::clone(&connected_for_state);
            Box::pin(async move {
                if s == RTCPeerConnectionState::Connected {
                    connected_flag.store(true, Ordering::Release);
                    if let Some(cap) = cap_connected {
                        request_recovery(&cap, &state_slot, &tokio::runtime::Handle::current());
                    }
                    if let Some(pc_ref) = pc_weak.upgrade() {
                        if let Some(pair) = pc_ref.sctp().transport().ice_transport().get_selected_candidate_pair().await {
                            tracing::info!(
                                pair = %pair,
                                "webrtc connected: selected ICE candidate pair"
                            );
                        }
                    }
                }
                let _ = tx.send(WebRtcEvent::StateChanged(s));
            })
        }));

        let offer = pc.create_offer(None).await?;
        let offer_sdp = offer.sdp.clone();
        pc.set_local_description(offer).await?;

        let session = Arc::new(Self {
            pc,
            capture: Mutex::new(shared_capture.or(owned_capture)),
            slot: Arc::clone(&slot),
            pacer_bps,
            relay_only,
            pending_candidates: Mutex::new(Vec::new()),
            remote_desc_set: Mutex::new(false),
        });

        // Dedicated blocking frame-pump thread: reads reference-integrity encoded NALUs
        // (never drops an IDR or emits orphaned P-frames) and feeds RTP directly.
        let track_clone = Arc::clone(&video_track);
        let slot_clone = Arc::clone(&slot);
        let cap_for_pump = session.capture.lock().await.as_ref().map(Arc::clone);
        let connected_for_pump = Arc::clone(&is_connected);
        let rt_handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name("zterm-webrtc-pump".to_string())
            .spawn(move || {
                let mut last_ts = Instant::now();
                let mut last_pts_us: Option<i64> = None;
                let mut sent_frames: u64 = 0;
                while let Some(frame) = slot_clone.take_with_recovery(|| {
                    let now = Instant::now();
                    if let Err(wait) = recovery.claim(now) {
                        return wait;
                    }
                    if let Some(cap) = &cap_for_pump {
                        feedback.lock().unwrap().adjust(None, cap, &pump_pacer, relay_only);
                        if slot_clone.awaiting_keyframe() {
                            request_recovery(cap, &slot_clone, &rt_handle);
                        }
                    }
                    RecoveryGate::INTERVAL
                }) {
                    if !connected_for_pump.load(Ordering::Acquire) {
                        continue;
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
                                .max(Duration::from_millis(1))
                                .min(Duration::from_secs(5))
                        }
                        _ => wall_dur,
                    };
                    if frame.pts_us > 0 {
                        last_pts_us = Some(frame.pts_us);
                    }
                    let len = frame.data.len();
                    let kf = frame.is_keyframe;
                    let sample = Sample {
                        data: frame.data,
                        duration: dur,
                        ..Default::default()
                    };
                    match rt_handle.block_on(track_clone.write_sample(&sample)) {
                        Ok(_) => {
                            sent_frames += 1;
                            sent.store(sent_frames, Ordering::Relaxed);
                            if sent_frames <= 3 || sent_frames % 120 == 0 {
                                tracing::info!(sent_frames, bytes = len, keyframe = kf, "webrtc write_sample ok");
                            }
                        }
                        Err(err) => {
                            tracing::warn!(%err, "webrtc write_sample failed");
                        }
                    }
                }
            })?;

        Ok((session, offer_sdp))
    }

    pub async fn set_answer(&self, answer_sdp: &str) -> anyhow::Result<()> {
        let normalized_sdp = deprioritize_tailscale_in_sdp(answer_sdp);
        let desc = RTCSessionDescription::answer(normalized_sdp)?;
        self.pc.set_remote_description(desc).await?;
        *self.remote_desc_set.lock().await = true;
        let pending = {
            let mut guard = self.pending_candidates.lock().await;
            std::mem::take(&mut *guard)
        };
        for cand in pending {
            let _ = self.pc.add_ice_candidate(cand).await;
        }
        Ok(())
    }

    pub async fn add_ice_candidate(&self, cand: RemoteWindowStreamIceCandidate) -> anyhow::Result<()> {
        if !allow_ipv6_ice() && is_ipv6_ice_candidate(&cand.candidate) {
            return Ok(());
        }
        let init = RTCIceCandidateInit {
            candidate: deprioritize_tailscale_host_candidate(&cand.candidate),
            sdp_mid: cand.sdp_mid,
            sdp_mline_index: cand.sdp_m_line_index,
            username_fragment: cand.username_fragment,
        };
        if !*self.remote_desc_set.lock().await {
            self.pending_candidates.lock().await.push(init);
            return Ok(());
        }
        self.pc.add_ice_candidate(init).await?;
        Ok(())
    }

    pub async fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        self.pacer_bps.store(compute_stream_pacer_bps(bitrate_bps, self.relay_only), Ordering::Relaxed);
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.update_encoding(bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
            cap.force_keyframe();
        }
    }

    pub async fn force_keyframe(&self) {
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.force_keyframe();
        }
    }

    pub fn dropped_frames(&self) -> u64 {
        self.slot.dropped_count()
    }

    pub async fn close(&self) {
        if let Some(cap) = self.capture.lock().await.take() {
            cap.unsubscribe(&self.slot);
        } else {
            self.slot.close();
        }
        let _ = self.pc.close().await;
    }
}

/// Per-stream token-bucket RTP pacer. Each WebRtcStreamSession owns its own
/// isolated bucket and rate ceiling so concurrent streams never starve each other
/// and large Retina IDR keyframes drain smoothly without bursting UDP/TURN queues.
const PACER_MAX_BURST_BYTES: f64 = 16_000.0;
const DEFAULT_PACER_MAX_MBPS: f64 = 40.0;
const RELAY_PACER_MAX_BPS: u64 = 6_000_000;
const PACER_FLOOR_BPS: u64 = 1_500_000;
const DIRECT_PACER_FLOOR_BPS: u64 = 2_500_000;
const PACER_MAX_SLEEP_MS: u64 = 15;

fn compute_stream_pacer_bps(encoder_bitrate_bps: u32, relay_only: bool) -> u64 {
    if relay_only {
        // Conservative Relay TURN pacing (1.35x, floor 1.5 Mbps, cap 6 Mbps) to avoid TURN burst drops.
        (((encoder_bitrate_bps as f64) * 1.35) as u64)
            .max(PACER_FLOOR_BPS)
            .min(RELAY_PACER_MAX_BPS)
    } else {
        // Direct LAN/Tailscale/P2P pacing (1.8x, floor 2.5 Mbps) so 200KB 4K IDRs drain in <50ms
        // without backing up the capture queue.
        (((encoder_bitrate_bps as f64) * 1.8) as u64).max(DIRECT_PACER_FLOOR_BPS)
    }
}

fn request_recovery(cap: &Arc<CaptureVtSession>, slot: &Arc<LatestFrameSlot>, rt: &tokio::runtime::Handle) {
    let serial = slot.keyframe_serial();
    cap.force_keyframe();
    let (capture, target) = (Arc::downgrade(cap), Arc::downgrade(slot));
    rt.spawn(async move {
        // Static SCWindows may not produce another sample. Only the requesting
        // subscriber needs a replay, and only if no fresh keyframe arrived.
        tokio::time::sleep(Duration::from_millis(400)).await;
        if let (Some(cap), Some(slot)) = (capture.upgrade(), target.upgrade()) {
            #[cfg(target_os = "macos")]
            cap.replay_if_still(&slot, serial);
            #[cfg(not(target_os = "macos"))]
            if slot.keyframe_serial() == serial { cap.replay_last_keyframe_to(&slot); }
        }
    });
}

#[derive(Default)]
struct RecoveryGate(std::sync::Mutex<Option<Instant>>);

impl RecoveryGate {
    const INTERVAL: Duration = Duration::from_millis(2500);
    fn claim(&self, now: Instant) -> Result<(), Duration> {
        let mut last = self.0.lock().unwrap();
        if let Some(t) = *last {
            let delay = Self::INTERVAL.saturating_sub(now.saturating_duration_since(t));
            if !delay.is_zero() { return Err(delay); }
        }
        *last = Some(now);
        Ok(())
    }
}

/// Single-owner adaptive VBR QoS controller aligned with RustDesk `video_qos.rs`:
/// - Uses actual RTCP packet loss (`fraction_lost`) for congestion detection (NOT VFR
///   interarrival jitter, which spikes on ScreenCaptureKit static-screen pauses even on 0%-loss LAN).
/// - Requires sustained moderate loss before reducing bitrate.
/// - Applies immediate multiplicative decrease on severe packet loss (>= 8%).
/// - Guards bitrate restoration against rapid re-congestion oscillation.
struct VideoQosController {
    current_bitrate_bps: u32,
    current_fps: u32,
    epoch: Instant,
    fsm_memory: qos_fsm::VideoQosMemory,
}

impl VideoQosController {
    const FLOOR_BPS: u32 = 1_200_000;
    const FPS_LADDER: [u32; 8] = [5, 8, 10, 15, 20, 24, 30, 60];

    fn new(initial_bitrate_bps: u32, initial_fps: u32) -> Self {
        Self {
            current_bitrate_bps: initial_bitrate_bps.max(Self::FLOOR_BPS),
            current_fps: initial_fps.clamp(Self::FPS_LADDER[0], 60),
            epoch: Instant::now() - Duration::from_secs(10),
            fsm_memory: qos_fsm::VideoQosMemory::initial(0),
        }
    }

    fn adjust(&mut self, sample: Option<(u8, u32)>, cap: &CaptureVtSession, pacer: &AtomicU64, relay: bool) {
        let subscribers = cap.subscriber_count();
        // Local queue pressure must not slow down an already backlogged shared
        // subscriber's pacer or change the hardware rate for other viewers.
        if sample.is_none() && subscribers > 1 { return; }
        if let Some((bps, fps, reason)) = self.on_feedback(sample, cap.max_bitrate_bps(), cap.max_fps(), Instant::now()) {
            if subscribers <= 1 {
                cap.apply_congestion_encoding(bps, fps);
            }
            pacer.store(compute_stream_pacer_bps(bps, relay), Ordering::Relaxed);
            tracing::info!(bps, fps, reason, subscribers, ?sample, "VideoQoS adjusted VBR bitrate and FPS");
        }
    }

    fn step_down_fps(current: u32, steps: usize) -> u32 {
        let mut next = current;
        for _ in 0..steps {
            if let Some(&lower) = Self::FPS_LADDER.iter().rev().find(|&&f| f < next) {
                next = lower;
            } else {
                break;
            }
        }
        next.max(Self::FPS_LADDER[0])
    }

    fn step_up_fps(current: u32, ceiling_fps: u32) -> u32 {
        let cap = ceiling_fps.clamp(Self::FPS_LADDER[0], 60);
        if current >= cap {
            return cap;
        }
        Self::FPS_LADDER
            .iter()
            .copied()
            .find(|&f| f > current)
            .map(|f| f.min(cap))
            .unwrap_or(cap)
    }

    #[cfg(test)]
    fn on_rtcp_sample(&mut self, loss: u8, jitter: u32, bps: u32, fps: u32, now: Instant) -> Option<(u32,u32,&'static str)> {
        self.on_feedback(Some((loss, jitter)), bps, fps, now)
    }

    fn on_feedback(
        &mut self,
        sample: Option<(u8, u32)>,
        ceiling_bps: u32,
        ceiling_fps: u32,
        now: Instant,
    ) -> Option<(u32, u32, &'static str)> {
        self.apply_feedback(qos_fsm::VIDEO_QOS_TRANSITION_SPEC, sample, ceiling_bps, ceiling_fps, now)
            .unwrap_or_else(|reason| {
                tracing::error!(reason, "VideoQoS rejected feedback");
                None
            })
    }

    fn apply_feedback(
        &mut self,
        rows: &[qos_fsm::VideoQosTransitionSpecRow],
        sample: Option<(u8, u32)>,
        ceiling_bps: u32,
        ceiling_fps: u32,
        now: Instant,
    ) -> Result<Option<(u32, u32, &'static str)>, &'static str> {
        let (fraction_lost, jitter_ms) = sample.unwrap_or_default();
        let plan = qos_fsm::evaluate_sample(rows, self.fsm_memory, qos_fsm::VideoQosSample {
            loss_pct: ((fraction_lost as u32 * 100) / 255) as u8,
            jitter_ms,
            now_ms: now.saturating_duration_since(self.epoch).as_millis() as u64,
        }, sample.is_none())?;
        let floor = Self::FLOOR_BPS.min(ceiling_bps.max(500_000));
        let ceiling = ceiling_bps.max(floor);
        let fps_cap = ceiling_fps.clamp(Self::FPS_LADDER[0], 60);
        if self.current_bitrate_bps > ceiling {
            self.current_bitrate_bps = ceiling;
        }
        if self.current_fps > fps_cap {
            self.current_fps = fps_cap;
        }

        self.fsm_memory = plan.next_memory;

        let Some(action) = plan.action else { return Ok(None) };
        let (next_bps, next_fps) = match action {
            qos_fsm::VideoQosOp::CutSevere => (
                ((self.current_bitrate_bps as u64 * 75) / 100).max(floor as u64) as u32,
                Self::step_down_fps(self.current_fps, 1),
            ),
            qos_fsm::VideoQosOp::TrimModerate => (
                ((self.current_bitrate_bps as u64 * 85) / 100).max(floor as u64) as u32,
                Self::step_down_fps(self.current_fps, 1),
            ),
            qos_fsm::VideoQosOp::RampUp => (
                (((self.current_bitrate_bps as u64 * 112) / 100) + 150_000).min(ceiling as u64) as u32,
                Self::step_up_fps(self.current_fps, fps_cap),
            ),
        };
        if next_bps != self.current_bitrate_bps || next_fps != self.current_fps {
            self.current_bitrate_bps = next_bps;
            self.current_fps = next_fps;
            return Ok(Some((next_bps, next_fps, plan.reason)));
        }
        Ok(None)
    }
}

#[cfg(test)]
mod qos_tests {
    use super::*;

    #[test]
    fn queue_pressure_cuts_without_loss_and_coalesces_recovery() {
        let mut qos = VideoQosController::new(8_000_000, 30);
        let now = Instant::now();
        assert_eq!(qos.on_feedback(None, 8_000_000, 30, now),
            Some((6_000_000, 24, "queue-pressure-cut")));
        assert_eq!(qos.on_feedback(None, 8_000_000, 30, now + Duration::from_secs(1)), None);
        assert_eq!(qos.on_feedback(Some((0, 0)), 8_000_000, 30, now + Duration::from_secs(2)), None);
        let gate = RecoveryGate::default();
        assert!(gate.claim(now).is_ok());
        assert!(gate.claim(now + Duration::from_millis(810)).is_err());
        assert!(gate.claim(now + Duration::from_secs(3)).is_ok());
    }

    #[test]
    fn media_commands_are_distinct_from_remote_input() {
        assert_eq!(media_request(b"zterm-media-v1:sample"), Some(false));
        assert_eq!(media_request(b"zterm-media-v1:keyframe"), Some(true));
        assert_eq!(media_request(br#"{"text":"zterm-media-v1:keyframe"}"#), None);
        assert_eq!(media_request(b"zterm-media-v1:unknown"), None);
    }

    #[test]
    fn rtcp_uses_the_supplied_table_before_mutating_any_controller_state() {
        use qos_fsm::{VideoQosOp, VIDEO_QOS_TRANSITION_SPEC};
        let mut qos = VideoQosController::new(4_000_000, 30);
        let now = Instant::now();
        let before = qos.fsm_memory;
        let mut rows = VIDEO_QOS_TRANSITION_SPEC.to_vec();
        let severe = rows.iter_mut().find(|row| row.op == Some(VideoQosOp::CutSevere)).unwrap();
        severe.op = Some(VideoQosOp::TrimModerate);
        severe.to = qos_fsm::VideoQosState::ModerateTrimmed;
        severe.emit = "changed-by-table";
        let duplicate = *severe;
        rows.push(duplicate);
        assert_eq!(qos.apply_feedback(&rows, Some((25, 5)), 2_000_000, 15, now), Err("TABLE_RULE_AMBIGUOUS"));
        assert_eq!((qos.fsm_memory, qos.current_bitrate_bps, qos.current_fps), (before, 4_000_000, 30));
        rows.pop();
        rows.reverse();
        assert_eq!(qos.apply_feedback(&rows, Some((25, 5)), 4_000_000, 30, now), Ok(Some((3_400_000, 24, "changed-by-table"))));
        assert_eq!(qos.fsm_memory.state, qos_fsm::VideoQosState::ModerateTrimmed);
    }

    #[test]
    fn moderate_congestion_requires_three_sustained_samples() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        assert_eq!(qos.on_rtcp_sample(10, 10, 4_000_000, 30, t0), None);
        assert_eq!(qos.on_rtcp_sample(10, 10, 4_000_000, 30, t0 + Duration::from_secs(1)), None);
        let res = qos.on_rtcp_sample(10, 10, 4_000_000, 30, t0 + Duration::from_secs(2));
        assert_eq!(res, Some((3_400_000, 24, "confirmed-moderate-loss")));
    }

    #[test]
    fn vfr_static_screen_jitter_spikes_with_zero_loss_never_cut_bitrate() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        assert_eq!(qos.on_rtcp_sample(0, 10, 4_000_000, 30, t0), None);
        assert_eq!(qos.on_rtcp_sample(0, 113, 4_000_000, 30, t0 + Duration::from_secs(1)), None);
        assert_eq!(qos.on_rtcp_sample(0, 120, 4_000_000, 30, t0 + Duration::from_secs(2)), None);
        assert_eq!(qos.current_bitrate_bps, 4_000_000);
    }

    #[test]
    fn severe_loss_trims_modestly_and_clean_link_ramps_back_up() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(25, 5, 4_000_000, 30, t0);
        assert_eq!(cut, Some((3_000_000, 24, "severe-loss-cut")));
        let ramp = qos.on_rtcp_sample(0, 5, 4_000_000, 30, t0 + Duration::from_secs(5));
        assert!(matches!(ramp, Some((bps, fps, "clean-link-ramp")) if bps > 3_000_000 && bps <= 4_000_000 && fps == 30));
    }
}

fn pacer_rate_bytes_per_sec(stream_pacer_bps: &AtomicU64) -> f64 {
    let max_mbps = std::env::var("ZTERM_PACER_MAX_MBPS")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .map(|v| v.clamp(8.0, 200.0))
        .unwrap_or(DEFAULT_PACER_MAX_MBPS);
    let max_bps = max_mbps * 1_000_000.0;
    let dyn_bps = stream_pacer_bps.load(Ordering::Relaxed) as f64;
    let effective_bps = if dyn_bps > 0.0 {
        dyn_bps.clamp(PACER_FLOOR_BPS as f64, max_bps)
    } else {
        max_bps
    };
    effective_bps / 8.0
}

struct RtpPacerBuilder {
    pacer_bps: Arc<AtomicU64>,
}

impl InterceptorBuilder for RtpPacerBuilder {
    fn build(&self, _id: &str) -> InterceptorResult<Arc<dyn Interceptor + Send + Sync>> {
        Ok(Arc::new(RtpPacerInterceptor {
            pacer_bps: Arc::clone(&self.pacer_bps),
        }))
    }
}

struct RtpPacerInterceptor {
    pacer_bps: Arc<AtomicU64>,
}

#[async_trait::async_trait]
impl Interceptor for RtpPacerInterceptor {
    async fn bind_rtcp_reader(
        &self,
        reader: Arc<dyn RTCPReader + Send + Sync>,
    ) -> Arc<dyn RTCPReader + Send + Sync> {
        reader
    }

    async fn bind_rtcp_writer(
        &self,
        writer: Arc<dyn RTCPWriter + Send + Sync>,
    ) -> Arc<dyn RTCPWriter + Send + Sync> {
        writer
    }

    async fn bind_local_stream(
        &self,
        info: &StreamInfo,
        writer: Arc<dyn RTPWriter + Send + Sync>,
    ) -> Arc<dyn RTPWriter + Send + Sync> {
        if info.mime_type.to_lowercase().starts_with("video/") {
            Arc::new(PacedRtpWriter {
                inner: writer,
                pacer_bps: Arc::clone(&self.pacer_bps),
                state: Arc::new(Mutex::new(PacerBucket {
                    tokens_bytes: PACER_MAX_BURST_BYTES,
                    last_refill: Instant::now(),
                })),
            })
        } else {
            writer
        }
    }

    async fn unbind_local_stream(&self, _info: &StreamInfo) {}

    async fn bind_remote_stream(
        &self,
        _info: &StreamInfo,
        reader: Arc<dyn RTPReader + Send + Sync>,
    ) -> Arc<dyn RTPReader + Send + Sync> {
        reader
    }

    async fn unbind_remote_stream(&self, _info: &StreamInfo) {}

    async fn close(&self) -> InterceptorResult<()> {
        Ok(())
    }
}

struct PacerBucket {
    tokens_bytes: f64,
    last_refill: Instant,
}

struct PacedRtpWriter {
    inner: Arc<dyn RTPWriter + Send + Sync>,
    pacer_bps: Arc<AtomicU64>,
    state: Arc<Mutex<PacerBucket>>,
}

#[async_trait::async_trait]
impl RTPWriter for PacedRtpWriter {
    async fn write(
        &self,
        pkt: &webrtc::rtp::packet::Packet,
        attributes: &Attributes,
    ) -> InterceptorResult<usize> {
        let pkt_bytes = (pkt.payload.len() + 40) as f64;
        let rate = pacer_rate_bytes_per_sec(&self.pacer_bps);
        let wait = {
            let mut bucket = self.state.lock().await;
            let now = Instant::now();
            let elapsed = now.saturating_duration_since(bucket.last_refill).as_secs_f64();
            bucket.last_refill = now;
            bucket.tokens_bytes =
                (bucket.tokens_bytes + elapsed * rate).min(PACER_MAX_BURST_BYTES);
            bucket.tokens_bytes -= pkt_bytes;
            if bucket.tokens_bytes < 0.0 {
                let deficit_sec = (-bucket.tokens_bytes) / rate;
                Duration::from_secs_f64(deficit_sec).min(Duration::from_millis(PACER_MAX_SLEEP_MS))
            } else {
                Duration::ZERO
            }
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        self.inner.write(pkt, attributes).await
    }
}

fn is_tailscale_cgnat_ip(ip: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let octets = addr.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

/// Lower Tailscale CGNAT (100.64.0.0/10) `typ host` ICE candidate priority below
/// RFC1918 LAN (`2122xxxxxx`) while keeping it above `srflx` (`1685xxxxxx`) and
/// `relay` (`41xxxxxx`). On a shared LAN, WebRTC controlling ICE always nominates
/// Gigabit LAN over Tailscale WireGuard TUN; away from LAN, Tailscale still wins.
fn deprioritize_tailscale_host_candidate(candidate: &str) -> String {
    const TAILSCALE_HOST_PRIORITY: u64 = 1_900_000_000;
    let trimmed = candidate.trim();
    let has_attr_prefix = trimmed.starts_with("a=");
    let body = trimmed.strip_prefix("a=").unwrap_or(trimmed);
    let mut parts: Vec<&str> = body.split_whitespace().collect();
    if parts.len() < 8 || !parts[0].starts_with("candidate:") {
        return candidate.to_string();
    }
    let ip = parts[4];
    let is_host = parts.get(6) == Some(&"typ") && parts.get(7) == Some(&"host");
    if !is_host || !is_tailscale_cgnat_ip(ip) {
        return candidate.to_string();
    }
    let Ok(prio) = parts[3].parse::<u64>() else {
        return candidate.to_string();
    };
    if prio <= TAILSCALE_HOST_PRIORITY {
        return candidate.to_string();
    }
    let prio_str = TAILSCALE_HOST_PRIORITY.to_string();
    parts[3] = &prio_str;
    if has_attr_prefix {
        format!("a={}", parts.join(" "))
    } else {
        parts.join(" ")
    }
}

fn deprioritize_tailscale_in_sdp(sdp: &str) -> String {
    let mut out = String::with_capacity(sdp.len());
    for line in sdp.split_inclusive('\n') {
        let stripped = line.trim_end_matches(&['\r', '\n'][..]);
        if stripped.starts_with("a=candidate:") {
            let ending = &line[stripped.len()..];
            out.push_str(&deprioritize_tailscale_host_candidate(stripped));
            out.push_str(ending);
        } else {
            out.push_str(line);
        }
    }
    out
}

fn allow_ipv6_ice() -> bool {
    std::env::var("ZTERM_WEBRTC_ALLOW_IPV6").ok().as_deref() == Some("1")
}

fn is_ipv6_ice_candidate(candidate: &str) -> bool {
    // SDP candidate format:
    // "candidate:<foundation> <component> <proto> <priority> <ip> <port> typ <type> ..."
    let mut parts = candidate.split_whitespace();
    let _foundation = parts.next();
    let _component = parts.next();
    let _proto = parts.next();
    let _priority = parts.next();
    if let Some(ip) = parts.next() {
        return ip.contains(':');
    }
    false
}
