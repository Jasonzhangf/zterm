use bytes::Bytes;
use std::sync::atomic::{AtomicU64, Ordering};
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

#[derive(Debug, Clone)]
pub enum WebRtcEvent {
    IceCandidate(RemoteWindowStreamIceCandidate),
    StateChanged(RTCPeerConnectionState),
    DataChannelInput(Bytes),
    AudioPcm { sample_rate: u32, pcm16le: Vec<u8> },
}

pub struct WebRtcStreamSession {
    pc: Arc<RTCPeerConnection>,
    capture: Mutex<Option<Arc<CaptureVtSession>>>,
    slot: Arc<LatestFrameSlot>,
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
        let mut m = MediaEngine::default();
        m.register_default_codecs()?;
        let mut registry = Registry::new();
        registry = register_default_interceptors(registry, &mut m)?;
        registry.add(Box::new(RtpPacerBuilder::default()));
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
                // so gather_candidates_relay does not warn on unsupported TCP TURN entries.
                let urls: Vec<String> = s
                    .urls
                    .into_iter()
                    .filter(|u| !u.to_ascii_lowercase().contains("transport=tcp"))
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

        if let Some(cap_for_rtcp) = shared_capture.as_ref().or(owned_capture.as_ref()).map(Arc::clone) {
            tokio::spawn(async move {
                let mut last_pli = Instant::now() - Duration::from_secs(10);
                let mut consecutive_plis: u32 = 0;
                let mut current_bitrate_bps: u32 = cap_for_rtcp.max_bitrate_bps().max(1_000_000);
                let mut last_bwe_adjust = Instant::now() - Duration::from_secs(10);
                let mut clean_since = Instant::now();
                update_dynamic_pacer_bps(current_bitrate_bps);

                while let Ok((packets, _)) = rtp_sender.read_rtcp().await {
                    // 1. Adaptive AIMD congestion control from RTCP ReceiverReport fraction_lost.
                    let mut max_fraction_lost: Option<u8> = None;
                    for pkt in &packets {
                        if let Some(rr) = pkt.as_any().downcast_ref::<webrtc::rtcp::receiver_report::ReceiverReport>() {
                            for report in &rr.reports {
                                max_fraction_lost = Some(
                                    max_fraction_lost.map_or(report.fraction_lost, |prev| prev.max(report.fraction_lost)),
                                );
                            }
                        }
                    }
                    if let Some(frac) = max_fraction_lost {
                        let loss_ratio = (frac as f64) / 255.0;
                        let ceiling_bps = cap_for_rtcp.max_bitrate_bps().max(500_000);
                        if current_bitrate_bps > ceiling_bps {
                            current_bitrate_bps = ceiling_bps;
                        }
                        if loss_ratio >= 0.08 && last_bwe_adjust.elapsed() >= Duration::from_millis(1500) {
                            let next_bps = ((current_bitrate_bps as u64 * 65) / 100).max(500_000) as u32;
                            if next_bps != current_bitrate_bps {
                                current_bitrate_bps = next_bps;
                                cap_for_rtcp.apply_congestion_bitrate(current_bitrate_bps);
                                update_dynamic_pacer_bps(current_bitrate_bps);
                                tracing::info!(
                                    loss_pct = (loss_ratio * 100.0) as u32,
                                    bitrate_kbps = current_bitrate_bps / 1000,
                                    "RTCP congestion: severe loss, cutting VBR bitrate"
                                );
                            }
                            last_bwe_adjust = Instant::now();
                            clean_since = Instant::now();
                        } else if loss_ratio >= 0.03 && last_bwe_adjust.elapsed() >= Duration::from_millis(2000) {
                            let next_bps = ((current_bitrate_bps as u64 * 80) / 100).max(500_000) as u32;
                            if next_bps != current_bitrate_bps {
                                current_bitrate_bps = next_bps;
                                cap_for_rtcp.apply_congestion_bitrate(current_bitrate_bps);
                                update_dynamic_pacer_bps(current_bitrate_bps);
                                tracing::info!(
                                    loss_pct = (loss_ratio * 100.0) as u32,
                                    bitrate_kbps = current_bitrate_bps / 1000,
                                    "RTCP congestion: moderate loss, stepping down VBR bitrate"
                                );
                            }
                            last_bwe_adjust = Instant::now();
                            clean_since = Instant::now();
                        } else if loss_ratio >= 0.01 {
                            clean_since = Instant::now();
                        } else if clean_since.elapsed() >= Duration::from_secs(4)
                            && last_bwe_adjust.elapsed() >= Duration::from_millis(2500)
                            && current_bitrate_bps < ceiling_bps
                        {
                            let next_bps = (((current_bitrate_bps as u64 * 112) / 100) + 150_000)
                                .min(ceiling_bps as u64) as u32;
                            if next_bps != current_bitrate_bps {
                                current_bitrate_bps = next_bps;
                                cap_for_rtcp.apply_congestion_bitrate(current_bitrate_bps);
                                update_dynamic_pacer_bps(current_bitrate_bps);
                                tracing::info!(
                                    bitrate_kbps = current_bitrate_bps / 1000,
                                    "RTCP congestion: clean link, ramping up VBR bitrate"
                                );
                            }
                            last_bwe_adjust = Instant::now();
                        }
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
                    if elapsed >= cooldown {
                        last_pli = Instant::now();
                        consecutive_plis = consecutive_plis.saturating_add(1);
                        tracing::info!(
                            consecutive_plis,
                            cooldown_ms = cooldown.as_millis() as u64,
                            "received RTCP PLI/FIR from peer, forcing IDR keyframe"
                        );
                        cap_for_rtcp.force_keyframe();
                    }
                }
            });
        }

        let dc = pc.create_data_channel("zterm-input", None).await?;
        let dc_tx = event_tx.clone();
        dc.on_message(Box::new(move |msg: DataChannelMessage| {
            let tx = dc_tx.clone();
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
                        let _ = tx.send(WebRtcEvent::IceCandidate(RemoteWindowStreamIceCandidate {
                            candidate: json.candidate,
                            sdp_mid: json.sdp_mid,
                            sdp_m_line_index: json.sdp_mline_index,
                            username_fragment: json.username_fragment,
                        }));
                    }
                }
            })
        }));

        let state_tx = event_tx.clone();
        pc.on_peer_connection_state_change(Box::new(move |s| {
            let tx = state_tx.clone();
            Box::pin(async move {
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
            pending_candidates: Mutex::new(Vec::new()),
            remote_desc_set: Mutex::new(false),
        });

        // Dedicated blocking frame-pump thread: reads 1-slot drop-oldest hardware NALUs
        // and feeds RTP directly. Never accumulates stale frames.
        let track_clone = Arc::clone(&video_track);
        let slot_clone = Arc::clone(&slot);
        let rt_handle = tokio::runtime::Handle::current();
        std::thread::Builder::new()
            .name("zterm-webrtc-pump".to_string())
            .spawn(move || {
                let mut last_ts = Instant::now();
                let mut sent_frames: u64 = 0;
                while let Some(frame) = slot_clone.take_blocking() {
                    let now = Instant::now();
                    let dur = now
                        .saturating_duration_since(last_ts)
                        .max(Duration::from_millis(1))
                        .min(Duration::from_secs(5));
                    last_ts = now;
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
        let desc = RTCSessionDescription::answer(answer_sdp.to_string())?;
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
            candidate: cand.candidate,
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
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.update_encoding(bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
        }
    }

    pub async fn force_keyframe(&self) {
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.force_keyframe();
        }
    }

    pub async fn replay_keyframe_and_force(&self) {
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.replay_last_keyframe_to(&self.slot);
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

/// Global host-wide token-bucket RTP pacer shared across ALL concurrent
/// WebRtcStreamSessions. Smooths large keyframe bursts (e.g. 200KB 4K IDR) and
/// interleaves packets when desktop + phone stream simultaneously so they never
/// collide on the host uplink queue and trigger mutual PLI storms.
const PACER_MAX_BURST_BYTES: f64 = 6_000.0;
const DEFAULT_PACER_MAX_MBPS: f64 = 12.0;
const PACER_MAX_SLEEP_MS: u64 = 25;
static DYNAMIC_PACER_BPS: AtomicU64 = AtomicU64::new(0);

fn update_dynamic_pacer_bps(encoder_bitrate_bps: u32) {
    // Allow 1.35x headroom above VBR average bitrate for smooth IDR/motion bursts.
    let target_bps = ((encoder_bitrate_bps as u64) * 135) / 100;
    DYNAMIC_PACER_BPS.store(target_bps.max(1_500_000), Ordering::Relaxed);
}

fn pacer_rate_bytes_per_sec() -> f64 {
    let max_mbps = std::env::var("ZTERM_PACER_MAX_MBPS")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .map(|v| v.clamp(2.0, 200.0))
        .unwrap_or(DEFAULT_PACER_MAX_MBPS);
    let max_bps = max_mbps * 1_000_000.0;
    let dyn_bps = DYNAMIC_PACER_BPS.load(Ordering::Relaxed) as f64;
    let effective_bps = if dyn_bps > 0.0 {
        dyn_bps.clamp(1_500_000.0, max_bps)
    } else {
        max_bps
    };
    effective_bps / 8.0
}

fn global_pacer_bucket() -> &'static Arc<Mutex<PacerBucket>> {
    static BUCKET: std::sync::OnceLock<Arc<Mutex<PacerBucket>>> = std::sync::OnceLock::new();
    BUCKET.get_or_init(|| {
        Arc::new(Mutex::new(PacerBucket {
            tokens_bytes: PACER_MAX_BURST_BYTES,
            last_refill: Instant::now(),
        }))
    })
}

#[derive(Default)]
struct RtpPacerBuilder;

impl InterceptorBuilder for RtpPacerBuilder {
    fn build(&self, _id: &str) -> InterceptorResult<Arc<dyn Interceptor + Send + Sync>> {
        Ok(Arc::new(RtpPacerInterceptor))
    }
}

struct RtpPacerInterceptor;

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
                state: Arc::clone(global_pacer_bucket()),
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
        let rate = pacer_rate_bytes_per_sec();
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
