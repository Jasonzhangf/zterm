pub mod qos_fsm;

use bytes::Bytes;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQualityPreference {
    Quality,
    Balanced,
    Smooth,
}

pub struct WebRtcStreamSession {
    pc: Arc<RTCPeerConnection>,
    capture: Mutex<Option<Arc<CaptureVtSession>>>,
    lan_capture: StdMutex<Option<std::sync::Weak<CaptureVtSession>>>,
    slot: Arc<LatestFrameSlot>,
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
            .map(|c| c.max_bitrate_bps())
            .unwrap_or(4_000_000);
        let pacer_bps = Arc::new(AtomicU64::new(compute_stream_pacer_bps(initial_pacer_bps, relay_only, false)));
        let is_connected = Arc::new(AtomicBool::new(false));
        let is_closed = Arc::new(AtomicBool::new(false));
        let video_paused = Arc::new(AtomicBool::new(false));
        let is_lan_direct = Arc::new(AtomicBool::new(false));
        let is_relay_pair = Arc::new(AtomicBool::new(relay_only));
        let registered_lan_sub = Arc::new(AtomicBool::new(false));
        let wan_init_override: Arc<StdMutex<Option<(u32, u32, u32)>>> = Arc::new(StdMutex::new(None));
        let local_lan_prefixes = Arc::new(StdMutex::new(HashSet::new()));
        let mut m = MediaEngine::default();
        m.register_default_codecs()?;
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

        let session_epoch = Instant::now();
        let last_overflow_ms = Arc::new(AtomicU64::new(0));
        let sent = Arc::new(AtomicU64::new(0));
        if let Some(cap) = shared_capture.as_ref().or(owned_capture.as_ref()) {
            let initial_bps = cap.max_bitrate_bps().max(VideoQosController::FLOOR_BPS);
            let (cap_w_init, cap_h_init) = cap.dimensions();
            let high_res_4k_init = (cap_w_init as u64).saturating_mul(cap_h_init as u64) >= 6_000_000;
            let ceiling_fps_init = cap.max_fps().clamp(5, 144);
            let initial_fps = if relay_only {
                ceiling_fps_init.min(30)
            } else if ceiling_fps_init > 60 {
                60
            } else {
                ceiling_fps_init
            };
            let cap_weak_rtcp = Arc::downgrade(cap);
            let pacer_for_rtcp = Arc::clone(&pacer_bps);
            let wan_init_for_rtcp = Arc::clone(&wan_init_override);
            let slot_for_rtcp = Arc::clone(&slot);
            let overflow_for_rtcp = Arc::clone(&last_overflow_ms);
            let lan_direct_for_rtcp = Arc::clone(&is_lan_direct);
            let relay_pair_for_rtcp = Arc::clone(&is_relay_pair);
            let sent_for_rtcp = Arc::clone(&sent);
            tokio::spawn(async move {
                let mut last_pli = Instant::now() - Duration::from_secs(10);
                let mut consecutive_plis: u32 = 0;
                let mut sent_at_last_pli: u64 = 0;
                let mut qos = VideoQosController::with_route_and_preference(
                    initial_bps,
                    initial_fps,
                    false,
                    preference,
                );
                qos.enable_adaptive_ceiling_probe(true);
                qos.set_high_res_4k(high_res_4k_init);
                pacer_for_rtcp.store(compute_stream_pacer_bps(qos.current_bitrate_bps(), relay_only, false), Ordering::Relaxed);

                while let Ok((packets, _)) = rtp_sender.read_rtcp().await {
                    let Some(cap_for_rtcp) = cap_weak_rtcp.upgrade() else {
                        break;
                    };
                    let lan_direct_now = lan_direct_for_rtcp.load(Ordering::Acquire);
                    let effective_relay = relay_only || relay_pair_for_rtcp.load(Ordering::Acquire);
                    let path_class = NetworkPathClass::from_flags(lan_direct_now, effective_relay);
                    qos.set_path_class(path_class);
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
                        let has_lan_subscriber = cap_for_rtcp.lan_subscriber_count() > 0;
                        let queue_overflow_recent = ov > 0 && now_ms.saturating_sub(ov) < 6_000 && (loss_pct_now > 0 || jitter_ms >= 80);
                        if let Some((next_bps, next_fps, reason)) = qos.on_rtcp_sample_with_overflow(
                            frac,
                            jitter_ms,
                            ceiling_bps,
                            ceiling_fps,
                            Instant::now(),
                            queue_overflow_recent,
                        ) {
                            let next_scale_pct = qos.current_sampling_scale_pct();
                            let severe_congestion = loss_pct_now >= 25;
                            let pacer_target_bps = match resolve_subscriber_qos_apply_mode(
                                shared_subs <= 1,
                                lan_direct_now,
                                has_lan_subscriber,
                                severe_congestion,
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
                            pacer_for_rtcp.store(compute_stream_pacer_bps(pacer_target_bps, effective_relay, lan_direct_now), Ordering::Relaxed);
                            tracing::info!(
                                loss_pct = ((frac as f64 / 255.0) * 100.0) as u32,
                                jitter_ms,
                                bitrate_kbps = next_bps / 1000,
                                fps = next_fps,
                                sampling_scale_pct = next_scale_pct,
                                lan_direct = lan_direct_now,
                                relay_pair = effective_relay,
                                has_lan_subscriber,
                                shared_subs,
                                reason,
                                "VideoQoS adjusted VBR bitrate, FPS, and sampling scale"
                            );
                        } else if loss_pct_now < 3
                            && resolve_subscriber_qos_apply_mode(
                                shared_subs <= 1,
                                lan_direct_now,
                                has_lan_subscriber,
                                false,
                            ) == SubscriberQosApplyMode::AdjustEncoderAndPacer
                        {
                            let (applied_bps, applied_fps, applied_scale) = cap_for_rtcp.applied_encoding();
                            let target_bps = qos.current_bitrate_bps();
                            let target_fps = qos.current_fps();
                            let target_scale = qos.current_sampling_scale_pct();
                            if applied_scale < target_scale
                                || applied_bps.saturating_add(500_000) < target_bps
                                || applied_fps < target_fps
                            {
                                cap_for_rtcp.apply_congestion_encoding_with_scale(
                                    target_bps,
                                    target_fps,
                                    target_scale,
                                );
                                pacer_for_rtcp.store(
                                    compute_stream_pacer_bps(target_bps, effective_relay, lan_direct_now),
                                    Ordering::Relaxed,
                                );
                                tracing::info!(
                                    applied_kbps = applied_bps / 1000,
                                    target_kbps = target_bps / 1000,
                                    applied_scale,
                                    target_scale,
                                    applied_fps,
                                    target_fps,
                                    lan_direct = lan_direct_now,
                                    relay_pair = effective_relay,
                                    "VideoQoS restored drifted encoder state"
                                );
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
                    let plan = resolve_pli_recovery_plan(next_count);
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
                                    "received RTCP PLI/FIR from peer, replaying cached IDR"
                                );
                                cap_for_rtcp.replay_last_keyframe_to(&slot_for_rtcp);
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
                                    let shared_subs = cap_for_rtcp.subscriber_count();
                                    let has_lan_subscriber = cap_for_rtcp.lan_subscriber_count() > 0;
                                    if resolve_subscriber_qos_apply_mode(
                                        shared_subs <= 1,
                                        lan_direct_now,
                                        has_lan_subscriber,
                                        true,
                                    ) == SubscriberQosApplyMode::AdjustEncoderAndPacer
                                    {
                                        qos.apply_wan_initial_cap_with_scale(
                                            recovery_bps,
                                            qos.current_fps(),
                                            qos.current_sampling_scale_pct(),
                                        );
                                        pacer_for_rtcp.store(
                                            compute_stream_pacer_bps(recovery_bps, effective_relay, lan_direct_now),
                                            Ordering::Relaxed,
                                        );
                                    }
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
                        // Emit local srflx/prflx/Tailscale immediately at t=0ms so UDP hole punching
                        // and Tailscale CGNAT race cleanly before delayed relay (1800ms).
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
        let cap_for_state = shared_capture.as_ref().or(owned_capture.as_ref()).map(Arc::downgrade);
        let slot_for_state = Arc::clone(&slot);
        let pc_for_state = Arc::downgrade(&pc);
        let connected_for_state = Arc::clone(&is_connected);
        let lan_direct_for_state = Arc::clone(&is_lan_direct);
        let relay_pair_for_state = Arc::clone(&is_relay_pair);
        let pacer_for_state = Arc::clone(&pacer_bps);
        let wan_init_for_state = Arc::clone(&wan_init_override);
        let reg_lan_for_state = Arc::clone(&registered_lan_sub);
        pc.on_peer_connection_state_change(Box::new(move |s| {
            let tx = state_tx.clone();
            let cap_connected = cap_for_state.clone();
            let slot_connected = Arc::clone(&slot_for_state);
            let pc_weak = pc_for_state.clone();
            let connected_flag = Arc::clone(&connected_for_state);
            let lan_direct_flag = Arc::clone(&lan_direct_for_state);
            let relay_pair_flag = Arc::clone(&relay_pair_for_state);
            let reg_lan_flag = Arc::clone(&reg_lan_for_state);
            let pacer_flag = Arc::clone(&pacer_for_state);
            let wan_init_flag = Arc::clone(&wan_init_for_state);
            Box::pin(async move {
                if s == RTCPeerConnectionState::Connected {
                    connected_flag.store(true, Ordering::Release);
                    let mut lan_direct = false;
                    let mut relay_pair = relay_only;
                    if let Some(pc_ref) = pc_weak.upgrade() {
                        if let Some(pair) = pc_ref.sctp().transport().ice_transport().get_selected_candidate_pair().await {
                            let pair_text = pair.to_string();
                            relay_pair = relay_only || is_relay_pair_str(&pair_text);
                            lan_direct = !relay_pair && is_lan_direct_pair_str(&pair_text);
                            lan_direct_flag.store(lan_direct, Ordering::Release);
                            relay_pair_flag.store(relay_pair, Ordering::Release);
                            tracing::info!(
                                pair = %pair_text,
                                lan_direct,
                                relay_pair,
                                "webrtc connected: selected ICE candidate pair"
                            );
                        }
                    }
                    let effective_relay = relay_only || relay_pair;
                    if let Some(cap) = cap_connected.as_ref().and_then(|w| w.upgrade()) {
                        if lan_direct && !reg_lan_flag.swap(true, Ordering::AcqRel) {
                            cap.inc_lan_subscribers();
                        }
                        let (cap_w, cap_h) = cap.dimensions();
                        let high_res_4k = (cap_w as u64).saturating_mul(cap_h as u64) >= 6_000_000;
                        let ceiling_bps = cap.max_bitrate_bps().max(VideoQosController::FLOOR_BPS);
                        let ceiling_fps = cap.max_fps().clamp(5, 144);
                        if lan_direct {
                            let target_fps = if high_res_4k { ceiling_fps.min(90) } else { ceiling_fps.min(120) };
                            let (applied_bps, applied_fps, applied_scale) = cap.applied_encoding();
                            if applied_scale < 100
                                || applied_bps < ceiling_bps.saturating_mul(85) / 100
                                || applied_fps < target_fps
                            {
                                cap.apply_congestion_encoding_with_scale(ceiling_bps, target_fps, 100);
                                tracing::info!(
                                    applied_kbps = applied_bps / 1000,
                                    restored_kbps = ceiling_bps / 1000,
                                    applied_scale,
                                    restored_fps = target_fps,
                                    "webrtc connected: restored shared encoder full LAN quality"
                                );
                            }
                            pacer_flag.store(compute_stream_pacer_bps(ceiling_bps, effective_relay, true), Ordering::Relaxed);
                        } else if let Some((cap_bps, cap_fps, cap_scale)) =
                            resolve_wan_initial_encode_cap(effective_relay, lan_direct, high_res_4k, ceiling_fps > 60, preference)
                        {
                            let shared_subs = cap.subscriber_count();
                            let has_lan_subscriber = cap.lan_subscriber_count() > 0;
                            match resolve_subscriber_qos_apply_mode(
                                shared_subs <= 1,
                                lan_direct,
                                has_lan_subscriber,
                                false,
                            ) {
                                SubscriberQosApplyMode::AdjustEncoderAndPacer => {
                                    let start_bps = cap.max_bitrate_bps().min(cap_bps).max(VideoQosController::FLOOR_BPS);
                                    let start_fps = cap.max_fps().clamp(5, 144).min(cap_fps);
                                    let (applied_bps, applied_fps, _applied_scale) = cap.applied_encoding();
                                    let should_apply_encoder = cap.supports_live_bitrate_reconfigure()
                                        || applied_bps > start_bps.saturating_mul(130) / 100
                                        || applied_fps > start_fps.saturating_mul(130) / 100;
                                    if should_apply_encoder {
                                        cap.apply_congestion_encoding_with_scale(start_bps, start_fps, cap_scale);
                                    }
                                    pacer_flag.store(compute_stream_pacer_bps(start_bps, effective_relay, lan_direct), Ordering::Relaxed);
                                    if let Ok(mut guard) = wan_init_flag.lock() {
                                        *guard = Some((start_bps, start_fps, cap_scale));
                                    }
                                    tracing::info!(
                                        wan_initial_cap_kbps = start_bps / 1000,
                                        wan_initial_cap_fps = start_fps,
                                        wan_initial_scale_pct = cap_scale,
                                        preference = ?preference,
                                        lan_direct,
                                        relay_only,
                                        relay_pair = effective_relay,
                                        applied_to_encoder = should_apply_encoder,
                                        "webrtc connected: applied non-LAN initial encode cap"
                                    );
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
                                        "webrtc connected: skipped WAN initial cap on shared encoder to prevent pacer starvation"
                                    );
                                }
                            }
                        }
                        if !slot_connected.has_pending_keyframe() {
                            cap.push_cached_keyframe_or_force(&slot_connected);
                            tracing::info!("webrtc connected: delivered cached IDR or forced keyframe");
                        }
                    }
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
            capture: Mutex::new(shared_capture.or(owned_capture)),
            lan_capture: StdMutex::new(lan_cap_weak),
            slot: Arc::clone(&slot),
            sent: Arc::clone(&sent),
            pacer_bps,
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
        });

        // Dedicated blocking frame-pump thread: reads reference-integrity encoded NALUs
        // (never drops an IDR or emits orphaned P-frames) and feeds RTP directly.
        let track_clone = Arc::clone(&video_track);
        let slot_clone = Arc::clone(&slot);
        let cap_for_pump = session.capture.lock().await.as_ref().map(Arc::downgrade);
        let connected_for_pump = Arc::clone(&is_connected);
        let video_paused_for_pump = Arc::clone(&video_paused);
        let overflow_for_pump = Arc::clone(&last_overflow_ms);
        let lan_direct_for_pump = Arc::clone(&is_lan_direct);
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
                while let Some(frame) = slot_clone.take_blocking(|| {
                    overflow_for_pump.store(session_epoch.elapsed().as_millis() as u64 + 1, Ordering::Release);
                    if connected_for_pump.load(Ordering::Acquire)
                        && !video_paused_for_pump.load(Ordering::Acquire)
                        && last_overflow_kf.elapsed() >= Duration::from_millis(5_000)
                    {
                        if let Some(cap) = cap_for_pump.as_ref().and_then(|w| w.upgrade()) {
                            last_overflow_kf = Instant::now();
                            let shared_subs = cap.subscriber_count();
                            let lan_direct_now = lan_direct_for_pump.load(Ordering::Acquire);
                            if shared_subs <= 1 {
                                cap.force_keyframe();
                                tracing::info!(
                                    shared_subs,
                                    lan_direct = lan_direct_now,
                                    "encoded queue overflow: requested immediate recovery keyframe"
                                );
                            } else {
                                tracing::info!(
                                    shared_subs,
                                    lan_direct = lan_direct_now,
                                    "encoded queue overflow on shared multi-subscriber encoder; deferring IDR to RTCP PLI"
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
                    let sample = Sample {
                        data: frame.data,
                        duration: dur,
                        ..Default::default()
                    };
                    match rt_handle.block_on(async {
                        tokio::time::timeout(
                            Duration::from_secs(4),
                            track_clone.write_sample(&sample),
                        )
                        .await
                    }) {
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
                            tracing::warn!(
                                consecutive_write_timeouts,
                                "webrtc write_sample timed out after 4s"
                            );
                            if consecutive_write_timeouts >= 3 {
                                tracing::error!("webrtc write_sample stalled 3 consecutive times; terminating wedged stream");
                                slot_clone.close();
                                let _ = event_tx_for_pump.send(WebRtcEvent::StateChanged(RTCPeerConnectionState::Failed));
                                break;
                            }
                        }
                    }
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
        if let Some(cap) = self.capture.lock().await.as_ref() {
            cap.replay_last_keyframe_to(&self.slot);
        }
    }

    pub fn set_video_paused(&self, paused: bool) -> bool {
        let was_paused = self.video_paused.swap(paused, Ordering::AcqRel);
        was_paused && !paused
    }

    pub fn is_video_paused(&self) -> bool {
        self.video_paused.load(Ordering::Acquire)
    }

    pub fn dropped_frames(&self) -> u64 {
        self.slot.dropped_count()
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

    pub async fn close(&self) {
        self.is_closed.store(true, Ordering::Release);
        if self.registered_lan_sub.swap(false, Ordering::AcqRel) {
            if let Ok(mut guard) = self.lan_capture.lock() {
                if let Some(cap) = guard.take().and_then(|w| w.upgrade()) {
                    cap.dec_lan_subscribers();
                }
            }
        }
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
/// Same-LAN direct streams bypass pacing sleep completely for zero-queue LAN delivery.
const PACER_MAX_BURST_BYTES: f64 = 16_000.0;
const WAN_DIRECT_PACER_MAX_BURST_BYTES: f64 = 32_000.0;
const LAN_DIRECT_PACER_MAX_BURST_BYTES: f64 = 96_000.0;
const DEFAULT_PACER_MAX_MBPS: f64 = 40.0;
const RELAY_PACER_MAX_BPS: u64 = 6_000_000;
const WAN_DIRECT_PACER_MAX_BPS: u64 = 25_000_000;
const RELAY_PACER_FLOOR_BPS: u64 = 650_000;
const WAN_DIRECT_PACER_FLOOR_BPS: u64 = 1_000_000;
const PACER_FLOOR_BPS: u64 = RELAY_PACER_FLOOR_BPS;
const LAN_DIRECT_PACER_FLOOR_BPS: u64 = 16_000_000;
const PACER_MAX_SLEEP_MS: u64 = 15;
const LAN_DIRECT_PACER_MAX_SLEEP_MS: u64 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NetworkPathClass {
    LanDirect,
    WanDirect,
    Relay,
}

impl NetworkPathClass {
    fn from_flags(lan_direct: bool, effective_relay: bool) -> Self {
        if effective_relay {
            Self::Relay
        } else if lan_direct {
            Self::LanDirect
        } else {
            Self::WanDirect
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PacerPolicy {
    bypass: bool,
    burst_bytes: f64,
    multiplier: f64,
    floor_bps: u64,
    cap_bps: u64,
    max_sleep_ms: u64,
}

#[derive(Debug, Clone, Copy)]
struct PacerPolicyRule {
    relay_only: Option<bool>,
    lan_direct: Option<bool>,
    policy: PacerPolicy,
}

// (relay_only, lan_direct) -> RTP pacer policy
// @table:decisions object=VideoQos module=zterm_webrtc
const PACER_POLICY_RULES: &[PacerPolicyRule] = &[
    PacerPolicyRule {
        relay_only: Some(true),
        lan_direct: None,
        policy: PacerPolicy {
            bypass: false,
            burst_bytes: PACER_MAX_BURST_BYTES,
            multiplier: 1.35,
            floor_bps: RELAY_PACER_FLOOR_BPS,
            cap_bps: RELAY_PACER_MAX_BPS,
            max_sleep_ms: PACER_MAX_SLEEP_MS,
        },
    },
    PacerPolicyRule {
        relay_only: Some(false),
        lan_direct: Some(false),
        policy: PacerPolicy {
            bypass: false,
            burst_bytes: WAN_DIRECT_PACER_MAX_BURST_BYTES,
            multiplier: 1.50,
            floor_bps: WAN_DIRECT_PACER_FLOOR_BPS,
            cap_bps: WAN_DIRECT_PACER_MAX_BPS,
            max_sleep_ms: PACER_MAX_SLEEP_MS,
        },
    },
    PacerPolicyRule {
        relay_only: Some(false),
        lan_direct: Some(true),
        policy: PacerPolicy {
            bypass: false,
            burst_bytes: LAN_DIRECT_PACER_MAX_BURST_BYTES,
            multiplier: 2.0,
            floor_bps: LAN_DIRECT_PACER_FLOOR_BPS,
            cap_bps: 140_000_000,
            max_sleep_ms: LAN_DIRECT_PACER_MAX_SLEEP_MS,
        },
    },
];

fn resolve_pacer_policy(relay_only: bool, lan_direct: bool) -> PacerPolicy {
    appsdk_table_engine::decide(
        PACER_POLICY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.relay_only.is_none_or(|v| v == relay_only)
                && row.lan_direct.is_none_or(|v| v == lan_direct)
        },
        |row| Ok(row.policy),
    )
    .map(|plan| plan[0])
    .unwrap_or(PACER_POLICY_RULES[0].policy)
}

fn compute_stream_pacer_bps(encoder_bitrate_bps: u32, relay_only: bool, lan_direct: bool) -> u64 {
    let policy = resolve_pacer_policy(relay_only, lan_direct);
    (((encoder_bitrate_bps as f64) * policy.multiplier) as u64)
        .max(policy.floor_bps)
        .min(policy.cap_bps)
}

#[derive(Debug, Clone, Copy)]
struct WanInitialEncodeCapRule {
    relay_only: bool,
    lan_direct: Option<bool>,
    high_res_4k: Option<bool>,
    high_fps: Option<bool>,
    preference: Option<VideoQualityPreference>,
    cap: Option<(u32, u32, u32)>,
}

// (relay_only, lan_direct, high_res_4k, high_fps, preference) -> safe non-LAN initial (bitrate_bps, fps, sampling_scale_pct)
// @table:decisions object=VideoQos module=zterm_webrtc
const WAN_INITIAL_ENCODE_CAP_RULES: &[WanInitialEncodeCapRule] = &[
    WanInitialEncodeCapRule {
        relay_only: true,
        lan_direct: None,
        high_res_4k: Some(true),
        high_fps: None,
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((1_500_000, 24, 75)),
    },
    WanInitialEncodeCapRule {
        relay_only: true,
        lan_direct: None,
        high_res_4k: Some(false),
        high_fps: None,
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((1_200_000, 24, 75)),
    },
    WanInitialEncodeCapRule {
        relay_only: true,
        lan_direct: None,
        high_res_4k: Some(true),
        high_fps: None,
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((2_500_000, 24, 75)),
    },
    WanInitialEncodeCapRule {
        relay_only: true,
        lan_direct: None,
        high_res_4k: Some(false),
        high_fps: None,
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((2_500_000, 24, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: true,
        lan_direct: None,
        high_res_4k: None,
        high_fps: None,
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((3_500_000, 24, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((4_000_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((8_000_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: None,
        high_fps: Some(true),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((12_000_000, 60, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((2_000_000, 30, 75)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Smooth),
        cap: Some((1_600_000, 30, 75)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((5_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Balanced),
        cap: Some((4_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: Some(true),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((8_000_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(false),
        high_res_4k: Some(false),
        high_fps: Some(false),
        preference: Some(VideoQualityPreference::Quality),
        cap: Some((5_500_000, 30, 100)),
    },
    WanInitialEncodeCapRule {
        relay_only: false,
        lan_direct: Some(true),
        high_res_4k: None,
        high_fps: None,
        preference: None,
        cap: None,
    },
];

fn resolve_wan_initial_encode_cap(
    relay_only: bool,
    lan_direct: bool,
    high_res_4k: bool,
    high_fps: bool,
    preference: VideoQualityPreference,
) -> Option<(u32, u32, u32)> {
    appsdk_table_engine::decide(
        WAN_INITIAL_ENCODE_CAP_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.relay_only == relay_only
                && row.lan_direct.is_none_or(|v| v == lan_direct)
                && row.high_res_4k.is_none_or(|v| v == high_res_4k)
                && row.high_fps.is_none_or(|v| v == high_fps)
                && row.preference.is_none_or(|v| v == preference)
        },
        |row| Ok(row.cap),
    )
    .ok()
    .and_then(|plan| plan[0])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PliRecoveryAction {
    ReplayCachedIdr,
    ForceNormalKeyframe,
    ForceCompactRecoveryKeyframe { bitrate_pct: u32 },
}

#[derive(Debug, Clone, Copy)]
struct PliRecoveryFacts {
    consecutive_plis: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct PliRecoveryPlan {
    cooldown_ms: u64,
    action: PliRecoveryAction,
}

#[derive(Debug, Clone, Copy)]
struct PliRecoveryRule {
    when: fn(&PliRecoveryFacts) -> bool,
    cooldown_ms: u64,
    action: PliRecoveryAction,
}

// consecutive_plis -> cooldown & keyframe recovery action (escalate to compact reflow IDR on repeats)
// @table:decisions object=PliRecoveryPolicy module=zterm_webrtc
const PLI_RECOVERY_ESCALATION_RULES: &[PliRecoveryRule] = &[
    PliRecoveryRule {
        when: |f| f.consecutive_plis <= 1,
        cooldown_ms: 900,
        action: PliRecoveryAction::ReplayCachedIdr,
    },
    PliRecoveryRule {
        when: |f| f.consecutive_plis == 2,
        cooldown_ms: 900,
        action: PliRecoveryAction::ForceNormalKeyframe,
    },
    PliRecoveryRule {
        when: |f| f.consecutive_plis == 3,
        cooldown_ms: 2000,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 50 },
    },
    PliRecoveryRule {
        when: |_| true,
        cooldown_ms: 2500,
        action: PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 30 },
    },
];

fn resolve_pli_recovery_plan(consecutive_plis: u32) -> PliRecoveryPlan {
    let facts = PliRecoveryFacts { consecutive_plis };
    appsdk_table_engine::decide(
        PLI_RECOVERY_ESCALATION_RULES,
        appsdk_table_engine::Mode::Ordered,
        |row| (row.when)(&facts),
        |row| {
            Ok(PliRecoveryPlan {
                cooldown_ms: row.cooldown_ms,
                action: row.action,
            })
        },
    )
    .expect("complete PLI recovery escalation rules")[0]
}

#[derive(Debug, Clone, Copy)]
struct PliRecoveryBitrateCapRule {
    lan_direct: Option<bool>,
    relay_only: Option<bool>,
    cap_bps: Option<u32>,
}

// (lan_direct, relay_only) -> max bitrate cap for compact PLI recovery IDR (None = keyframe only, never crush LAN bitrate)
// @table:decisions object=VideoQos module=zterm_webrtc
const PLI_RECOVERY_BITRATE_CAP_RULES: &[PliRecoveryBitrateCapRule] = &[
    PliRecoveryBitrateCapRule {
        lan_direct: Some(true),
        relay_only: None,
        cap_bps: None,
    },
    PliRecoveryBitrateCapRule {
        lan_direct: Some(false),
        relay_only: Some(true),
        cap_bps: Some(2_500_000),
    },
    PliRecoveryBitrateCapRule {
        lan_direct: Some(false),
        relay_only: Some(false),
        cap_bps: Some(3_500_000),
    },
];

fn resolve_pli_recovery_cap_bps(lan_direct: bool, relay_only: bool) -> Option<u32> {
    appsdk_table_engine::decide(
        PLI_RECOVERY_BITRATE_CAP_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.lan_direct.is_none_or(|v| v == lan_direct)
                && row.relay_only.is_none_or(|v| v == relay_only)
        },
        |row| Ok(row.cap_bps),
    )
    .expect("complete PLI recovery bitrate cap rules")[0]
}

#[derive(Debug, Clone, Copy)]
struct QosAdaptiveCeilingProbePolicy {
    max_probe_bps: u32,
    max_probe_fps: u32,
    max_probe_jitter_ms: u32,
    clean_ticks_required: u8,
    step_num: u64,
    step_add_bps: u64,
    lan_game_floor_bps: u32,
}

#[derive(Debug, Clone, Copy)]
struct QosAdaptiveCeilingProbeRule {
    path_class: NetworkPathClass,
    high_res_4k: Option<bool>,
    policy: QosAdaptiveCeilingProbePolicy,
}

// (path_class, high_res_4k) -> adaptive upward bandwidth & FPS ceiling probing policy ("拓上限")
// @table:decisions object=VideoQos module=zterm_webrtc
const QOS_ADAPTIVE_CEILING_PROBE_RULES: &[QosAdaptiveCeilingProbeRule] = &[
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::LanDirect,
        high_res_4k: Some(false),
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 80_000_000,
            max_probe_fps: 120,
            max_probe_jitter_ms: 200,
            clean_ticks_required: 2,
            step_num: 135,
            step_add_bps: 4_000_000,
            lan_game_floor_bps: 12_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::LanDirect,
        high_res_4k: Some(true),
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 80_000_000,
            max_probe_fps: 90,
            max_probe_jitter_ms: 200,
            clean_ticks_required: 2,
            step_num: 135,
            step_add_bps: 4_000_000,
            lan_game_floor_bps: 12_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::WanDirect,
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 35_000_000,
            max_probe_fps: 90,
            max_probe_jitter_ms: 200,
            clean_ticks_required: 3,
            step_num: 120,
            step_add_bps: 1_500_000,
            lan_game_floor_bps: 2_000_000,
        },
    },
    QosAdaptiveCeilingProbeRule {
        path_class: NetworkPathClass::Relay,
        high_res_4k: None,
        policy: QosAdaptiveCeilingProbePolicy {
            max_probe_bps: 12_000_000,
            max_probe_fps: 60,
            max_probe_jitter_ms: 220,
            clean_ticks_required: 3,
            step_num: 115,
            step_add_bps: 750_000,
            lan_game_floor_bps: 1_000_000,
        },
    },
];

fn resolve_qos_adaptive_ceiling_probe_policy(
    path_class: NetworkPathClass,
    high_res_4k: bool,
) -> QosAdaptiveCeilingProbePolicy {
    appsdk_table_engine::decide(
        QOS_ADAPTIVE_CEILING_PROBE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.path_class == path_class
                && row.high_res_4k.is_none_or(|v| v == high_res_4k)
        },
        |row| Ok(row.policy),
    )
    .expect("complete QOS adaptive ceiling probe rules")[0]
}

#[derive(Debug, Clone, Copy)]
struct QosPreferencePriorityPolicy {
    preserve_full_resolution: bool,
    probe_fps_first: bool,
    congestion_shed_bitrate_before_fps: bool,
    fps_probe_min_bps: u32,
    bps_probe_min_fps: u32,
}

#[derive(Debug, Clone, Copy)]
struct QosPreferencePriorityRule {
    preference: VideoQualityPreference,
    policy: QosPreferencePriorityPolicy,
}

// preference -> ordering priority across resolution / FPS / bitrate during probing & congestion
// @table:decisions object=VideoQosPreferencePolicy module=zterm_webrtc
const QOS_PREFERENCE_PRIORITY_RULES: &[QosPreferencePriorityRule] = &[
    QosPreferencePriorityRule {
        preference: VideoQualityPreference::Quality,
        policy: QosPreferencePriorityPolicy {
            preserve_full_resolution: true,
            probe_fps_first: false,
            congestion_shed_bitrate_before_fps: false,
            fps_probe_min_bps: 4_000_000,
            bps_probe_min_fps: 0,
        },
    },
    QosPreferencePriorityRule {
        preference: VideoQualityPreference::Balanced,
        policy: QosPreferencePriorityPolicy {
            preserve_full_resolution: false,
            probe_fps_first: false,
            congestion_shed_bitrate_before_fps: false,
            fps_probe_min_bps: 2_500_000,
            bps_probe_min_fps: 0,
        },
    },
    QosPreferencePriorityRule {
        preference: VideoQualityPreference::Smooth,
        policy: QosPreferencePriorityPolicy {
            preserve_full_resolution: false,
            probe_fps_first: true,
            congestion_shed_bitrate_before_fps: true,
            fps_probe_min_bps: 0,
            bps_probe_min_fps: 60,
        },
    },
];

fn resolve_qos_preference_priority_policy(
    preference: VideoQualityPreference,
) -> QosPreferencePriorityPolicy {
    appsdk_table_engine::decide(
        QOS_PREFERENCE_PRIORITY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.preference == preference,
        |row| Ok(row.policy),
    )
    .expect("complete QOS preference priority rules")[0]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SubscriberQosApplyMode {
    AdjustEncoderAndPacer,
    MatchSharedEncoderPacerOnly,
}

#[derive(Debug, Clone, Copy)]
struct SubscriberQosApplyRule {
    exclusive_encoder: Option<bool>,
    is_lan_direct: Option<bool>,
    has_lan_subscriber: Option<bool>,
    severe_congestion: Option<bool>,
    mode: SubscriberQosApplyMode,
}

// (exclusive_encoder, is_lan_direct, has_lan_subscriber, severe_congestion) -> whether QoS adjusts capture or matches pacer only
// @table:decisions object=VideoQos module=zterm_webrtc
const SUBSCRIBER_QOS_APPLY_RULES: &[SubscriberQosApplyRule] = &[
    SubscriberQosApplyRule {
        exclusive_encoder: Some(true),
        is_lan_direct: None,
        has_lan_subscriber: None,
        severe_congestion: None,
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(true),
        has_lan_subscriber: None,
        severe_congestion: None,
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(false),
        has_lan_subscriber: Some(true),
        severe_congestion: None,
        mode: SubscriberQosApplyMode::MatchSharedEncoderPacerOnly,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(false),
        has_lan_subscriber: Some(false),
        severe_congestion: Some(true),
        mode: SubscriberQosApplyMode::AdjustEncoderAndPacer,
    },
    SubscriberQosApplyRule {
        exclusive_encoder: Some(false),
        is_lan_direct: Some(false),
        has_lan_subscriber: Some(false),
        severe_congestion: Some(false),
        mode: SubscriberQosApplyMode::MatchSharedEncoderPacerOnly,
    },
];

fn resolve_subscriber_qos_apply_mode(
    exclusive_encoder: bool,
    is_lan_direct: bool,
    has_lan_subscriber: bool,
    severe_congestion: bool,
) -> SubscriberQosApplyMode {
    appsdk_table_engine::decide(
        SUBSCRIBER_QOS_APPLY_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.exclusive_encoder.is_none_or(|v| v == exclusive_encoder)
                && row.is_lan_direct.is_none_or(|v| v == is_lan_direct)
                && row.has_lan_subscriber.is_none_or(|v| v == has_lan_subscriber)
                && row.severe_congestion.is_none_or(|v| v == severe_congestion)
        },
        |row| Ok(row.mode),
    )
    .map(|plan| plan[0])
    .unwrap_or(SubscriberQosApplyMode::MatchSharedEncoderPacerOnly)
}

#[derive(Debug, Clone, Copy)]
struct SevereCutFactorRule {
    min_loss_pct: u8,
    max_loss_pct_excl: u8,
    high_fps: Option<bool>,
    bitrate_num: u64,
    bitrate_den: u64,
    fps_steps: usize,
}

// (loss_pct, high_fps) -> multiplicative cut & FPS step-down
// @table:decisions object=VideoQos module=zterm_webrtc
const SEVERE_CUT_FACTOR_RULES: &[SevereCutFactorRule] = &[
    SevereCutFactorRule {
        min_loss_pct: 50,
        max_loss_pct_excl: u8::MAX,
        high_fps: None,
        bitrate_num: 50,
        bitrate_den: 100,
        fps_steps: 2,
    },
    SevereCutFactorRule {
        min_loss_pct: 25,
        max_loss_pct_excl: 50,
        high_fps: Some(true),
        bitrate_num: 80,
        bitrate_den: 100,
        fps_steps: 2,
    },
    SevereCutFactorRule {
        min_loss_pct: 25,
        max_loss_pct_excl: 50,
        high_fps: Some(false),
        bitrate_num: 65,
        bitrate_den: 100,
        fps_steps: 1,
    },
    SevereCutFactorRule {
        min_loss_pct: 0,
        max_loss_pct_excl: 25,
        high_fps: Some(true),
        bitrate_num: 90,
        bitrate_den: 100,
        fps_steps: 2,
    },
    SevereCutFactorRule {
        min_loss_pct: 0,
        max_loss_pct_excl: 25,
        high_fps: Some(false),
        bitrate_num: 75,
        bitrate_den: 100,
        fps_steps: 1,
    },
];

fn resolve_severe_cut_factor(high_fps: bool, loss_pct: u8) -> SevereCutFactorRule {
    appsdk_table_engine::decide(
        SEVERE_CUT_FACTOR_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            loss_pct >= row.min_loss_pct
                && loss_pct < row.max_loss_pct_excl
                && row.high_fps.is_none_or(|v| v == high_fps)
        },
        |row| Ok(*row),
    )
    .map(|plan| plan[0])
    .unwrap_or(SEVERE_CUT_FACTOR_RULES[0])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QosDegradeSamplingOp {
    Keep100,
    StepDownSampling,
    Hold50,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QosDegradeBitrateOp {
    HoldOnModerateCutOnSevere,
    CutAllToFloor,
}

/// @table:decisions QoS 固定三阶段降级表：Stage 1 优先降至 15fps 保持编码质量与 100% 采样，到 15fps 后降采样率 100->75->50 与编码质量，最终可降至 10fps 下限
#[derive(Clone, Copy)]
struct QosDegradationStageRule {
    fps_above_quality_gate: Option<bool>,
    fps_above_floor: Option<bool>,
    sampling_above_min: Option<bool>,
    step_fps: bool,
    sampling_op: QosDegradeSamplingOp,
    bitrate_op: QosDegradeBitrateOp,
}

const QOS_DEGRADATION_STAGE_RULES: &[QosDegradationStageRule] = &[
    QosDegradationStageRule {
        fps_above_quality_gate: Some(true),
        fps_above_floor: None,
        sampling_above_min: Some(true),
        step_fps: true,
        sampling_op: QosDegradeSamplingOp::Keep100,
        bitrate_op: QosDegradeBitrateOp::HoldOnModerateCutOnSevere,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(true),
        fps_above_floor: None,
        sampling_above_min: Some(false),
        step_fps: true,
        sampling_op: QosDegradeSamplingOp::Hold50,
        bitrate_op: QosDegradeBitrateOp::HoldOnModerateCutOnSevere,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(false),
        fps_above_floor: None,
        sampling_above_min: Some(true),
        step_fps: false,
        sampling_op: QosDegradeSamplingOp::StepDownSampling,
        bitrate_op: QosDegradeBitrateOp::CutAllToFloor,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(false),
        fps_above_floor: Some(true),
        sampling_above_min: Some(false),
        step_fps: true,
        sampling_op: QosDegradeSamplingOp::Hold50,
        bitrate_op: QosDegradeBitrateOp::CutAllToFloor,
    },
    QosDegradationStageRule {
        fps_above_quality_gate: Some(false),
        fps_above_floor: Some(false),
        sampling_above_min: Some(false),
        step_fps: false,
        sampling_op: QosDegradeSamplingOp::Hold50,
        bitrate_op: QosDegradeBitrateOp::CutAllToFloor,
    },
];

fn resolve_qos_degradation_stage(
    fps_above_quality_gate: bool,
    fps_above_floor: bool,
    sampling_above_min: bool,
) -> QosDegradationStageRule {
    appsdk_table_engine::decide(
        QOS_DEGRADATION_STAGE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.fps_above_quality_gate.is_none_or(|v| v == fps_above_quality_gate)
                && row.fps_above_floor.is_none_or(|v| v == fps_above_floor)
                && row.sampling_above_min.is_none_or(|v| v == sampling_above_min)
        },
        |row| Ok(*row),
    )
    .map(|plan| plan[0])
    .unwrap_or(QOS_DEGRADATION_STAGE_RULES[4])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QosRecoverOp {
    RampBitrateOnly,
    StepUpSamplingAndRampBitrate,
    StepUpFpsAndRampBitrate,
}

/// @table:decisions QoS 固定三阶段逆序恢复表：先恢复编码质量，再恢复采样率 50->75->100，最后恢复帧率至上限
#[derive(Clone, Copy)]
struct QosRecoveryStageRule {
    sampling_below_full: bool,
    bitrate_below_quality_gate: bool,
    op: QosRecoverOp,
}

const QOS_RECOVERY_STAGE_RULES: &[QosRecoveryStageRule] = &[
    QosRecoveryStageRule {
        sampling_below_full: true,
        bitrate_below_quality_gate: true,
        op: QosRecoverOp::RampBitrateOnly,
    },
    QosRecoveryStageRule {
        sampling_below_full: true,
        bitrate_below_quality_gate: false,
        op: QosRecoverOp::StepUpSamplingAndRampBitrate,
    },
    QosRecoveryStageRule {
        sampling_below_full: false,
        bitrate_below_quality_gate: true,
        op: QosRecoverOp::StepUpFpsAndRampBitrate,
    },
    QosRecoveryStageRule {
        sampling_below_full: false,
        bitrate_below_quality_gate: false,
        op: QosRecoverOp::StepUpFpsAndRampBitrate,
    },
];

fn resolve_qos_recovery_stage(
    sampling_below_full: bool,
    bitrate_below_quality_gate: bool,
) -> QosRecoveryStageRule {
    appsdk_table_engine::decide(
        QOS_RECOVERY_STAGE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.sampling_below_full == sampling_below_full
                && row.bitrate_below_quality_gate == bitrate_below_quality_gate
        },
        |row| Ok(*row),
    )
    .map(|plan| plan[0])
    .unwrap_or(QOS_RECOVERY_STAGE_RULES[3])
}

#[derive(Debug, Clone, Copy)]
struct QosRoutePreferencePolicy {
    sampling_floor: u32,
    learned_ceiling_hold_secs: u64,
    ramp_num: u64,
    ramp_add_bps: u64,
    post_cut_clean_required: u8,
    ramp_clean_interval: u8,
    min_bitrate_pct_of_ceiling: u64,
    min_bitrate_bps: u32,
}

#[derive(Debug, Clone, Copy)]
struct QosRoutePreferenceRule {
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
    policy: QosRoutePreferencePolicy,
}

// (path_class, preference) -> sampling floor, bitrate floor, recovery rate, and hold policy
// @table:decisions object=VideoQos module=zterm_webrtc
const QOS_ROUTE_PREFERENCE_RULES: &[QosRoutePreferenceRule] = &[
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::LanDirect,
        preference: VideoQualityPreference::Quality,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 4,
            ramp_num: 145,
            ramp_add_bps: 1_500_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 40,
            min_bitrate_bps: 2_000_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::LanDirect,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 4,
            ramp_num: 140,
            ramp_add_bps: 1_200_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 2_000_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::LanDirect,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 6,
            ramp_num: 130,
            ramp_add_bps: 500_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_200_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Quality,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 8,
            ramp_num: 130,
            ramp_add_bps: 450_000,
            post_cut_clean_required: 1,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_200_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 8,
            ramp_num: 130,
            ramp_add_bps: 450_000,
            post_cut_clean_required: 2,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 800_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::WanDirect,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 10,
            ramp_num: 125,
            ramp_add_bps: 300_000,
            post_cut_clean_required: 2,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 500_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::Relay,
        preference: VideoQualityPreference::Quality,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 100,
            learned_ceiling_hold_secs: 14,
            ramp_num: 118,
            ramp_add_bps: 200_000,
            post_cut_clean_required: 2,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 1_000_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::Relay,
        preference: VideoQualityPreference::Balanced,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 14,
            ramp_num: 118,
            ramp_add_bps: 200_000,
            post_cut_clean_required: 2,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 800_000,
        },
    },
    QosRoutePreferenceRule {
        path_class: NetworkPathClass::Relay,
        preference: VideoQualityPreference::Smooth,
        policy: QosRoutePreferencePolicy {
            sampling_floor: 50,
            learned_ceiling_hold_secs: 14,
            ramp_num: 115,
            ramp_add_bps: 150_000,
            post_cut_clean_required: 2,
            ramp_clean_interval: 1,
            min_bitrate_pct_of_ceiling: 0,
            min_bitrate_bps: 500_000,
        },
    },
];

fn resolve_qos_route_preference_policy(
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
) -> QosRoutePreferencePolicy {
    appsdk_table_engine::decide(
        QOS_ROUTE_PREFERENCE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.path_class == path_class && row.preference == preference,
        |row| Ok(row.policy),
    )
    .map(|plan| plan[0])
    .unwrap_or(QOS_ROUTE_PREFERENCE_RULES[4].policy)
}

/// Single-owner adaptive VBR QoS controller aligned with RustDesk `video_qos.rs`:
/// - Uses actual RTCP packet loss (`fraction_lost`) for congestion detection (NOT VFR
///   interarrival jitter, which spikes on ScreenCaptureKit static-screen pauses even on 0%-loss LAN).
/// - Enforces route- and preference-aware degradation & reverse recovery.
struct VideoQosController {
    current_bitrate_bps: u32,
    current_fps: u32,
    sampling_scale_pct: u32,
    epoch: Instant,
    fsm_memory: qos_fsm::VideoQosMemory,
    learned_ceiling_bps: Option<u32>,
    last_severe_cut_at: Option<Instant>,
    path_class: NetworkPathClass,
    preference: VideoQualityPreference,
    post_cut_clean_streak: u8,
    adaptive_ceiling_probe_enabled: bool,
    probed_ceiling_bps: u32,
    probed_ceiling_fps: u32,
    high_res_4k: bool,
    clean_at_ceiling_streak: u8,
}

impl VideoQosController {
    const FLOOR_BPS: u32 = 500_000;
    const CONGESTION_FPS_FLOOR: u32 = 10;
    const QUALITY_RECOVERY_GATE_BPS: u32 = 1_500_000;
    const QUALITY_CUT_FPS_THRESHOLD: u32 = 15;
    const FPS_LADDER: [u32; 13] = [5, 8, 10, 15, 20, 24, 30, 45, 60, 75, 90, 120, 144];
    const SAMPLING_LADDER: [u32; 3] = [50, 75, 100];

    fn new(initial_bitrate_bps: u32, initial_fps: u32) -> Self {
        Self::with_route_and_preference(
            initial_bitrate_bps,
            initial_fps,
            false,
            VideoQualityPreference::Balanced,
        )
    }

    fn with_route_and_preference(
        initial_bitrate_bps: u32,
        initial_fps: u32,
        lan_direct: bool,
        preference: VideoQualityPreference,
    ) -> Self {
        Self::with_path_class_and_preference(
            initial_bitrate_bps,
            initial_fps,
            if lan_direct {
                NetworkPathClass::LanDirect
            } else {
                NetworkPathClass::WanDirect
            },
            preference,
        )
    }

    fn with_path_class_and_preference(
        initial_bitrate_bps: u32,
        initial_fps: u32,
        path_class: NetworkPathClass,
        preference: VideoQualityPreference,
    ) -> Self {
        Self {
            current_bitrate_bps: initial_bitrate_bps.max(Self::FLOOR_BPS),
            current_fps: initial_fps.clamp(Self::FPS_LADDER[0], 144),
            sampling_scale_pct: 100,
            epoch: Instant::now() - Duration::from_secs(10),
            fsm_memory: qos_fsm::VideoQosMemory::initial(0),
            learned_ceiling_bps: None,
            last_severe_cut_at: None,
            path_class,
            preference,
            post_cut_clean_streak: 0,
            adaptive_ceiling_probe_enabled: false,
            probed_ceiling_bps: 0,
            probed_ceiling_fps: 0,
            high_res_4k: false,
            clean_at_ceiling_streak: 0,
        }
    }

    fn enable_adaptive_ceiling_probe(&mut self, enabled: bool) {
        self.adaptive_ceiling_probe_enabled = enabled;
    }

    fn set_high_res_4k(&mut self, high_res_4k: bool) {
        self.high_res_4k = high_res_4k;
    }

    fn set_path_class(&mut self, path_class: NetworkPathClass) {
        self.path_class = path_class;
    }

    fn is_lan_direct(&self) -> bool {
        self.path_class == NetworkPathClass::LanDirect
    }

    fn apply_wan_initial_cap_with_scale(&mut self, cap_bps: u32, cap_fps: u32, scale_pct: u32) {
        self.current_bitrate_bps = self.current_bitrate_bps.min(cap_bps).max(Self::FLOOR_BPS);
        self.current_fps = self.current_fps.min(cap_fps).clamp(Self::FPS_LADDER[0], 144);
        self.sampling_scale_pct = scale_pct.clamp(Self::SAMPLING_LADDER[0], 100);
    }

    fn current_bitrate_bps(&self) -> u32 {
        self.current_bitrate_bps
    }

    fn current_fps(&self) -> u32 {
        self.current_fps
    }

    fn current_sampling_scale_pct(&self) -> u32 {
        self.sampling_scale_pct
    }

    fn step_down_sampling(current: u32) -> u32 {
        Self::SAMPLING_LADDER
            .iter()
            .rev()
            .find(|&&s| s < current)
            .copied()
            .unwrap_or(Self::SAMPLING_LADDER[0])
    }

    fn step_up_sampling(current: u32) -> u32 {
        Self::SAMPLING_LADDER
            .iter()
            .copied()
            .find(|&s| s > current)
            .unwrap_or(100)
    }

    fn step_down_fps(current: u32, steps: usize, floor_fps: u32) -> u32 {
        let mut next = current;
        for _ in 0..steps {
            if let Some(&lower) = Self::FPS_LADDER
                .iter()
                .rev()
                .find(|&&f| f < next && f >= floor_fps)
            {
                next = lower;
            } else {
                break;
            }
        }
        next.max(floor_fps)
    }

    fn step_up_fps(current: u32, ceiling_fps: u32) -> u32 {
        let cap = ceiling_fps.clamp(Self::FPS_LADDER[0], 144);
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

    fn on_rtcp_sample(
        &mut self,
        fraction_lost: u8,
        jitter_ms: u32,
        ceiling_bps: u32,
        ceiling_fps: u32,
        now: Instant,
    ) -> Option<(u32, u32, &'static str)> {
        self.on_rtcp_sample_with_overflow(
            fraction_lost,
            jitter_ms,
            ceiling_bps,
            ceiling_fps,
            now,
            false,
        )
    }

    fn on_rtcp_sample_with_overflow(
        &mut self,
        fraction_lost: u8,
        jitter_ms: u32,
        ceiling_bps: u32,
        ceiling_fps: u32,
        now: Instant,
        queue_overflow_recent: bool,
    ) -> Option<(u32, u32, &'static str)> {
        self.apply_rtcp(
            qos_fsm::VIDEO_QOS_TRANSITION_SPEC,
            fraction_lost,
            jitter_ms,
            ceiling_bps,
            ceiling_fps,
            now,
            queue_overflow_recent,
        )
            .unwrap_or_else(|reason| {
                tracing::error!(reason, "VideoQoS rejected RTCP sample");
                None
            })
    }

    fn keep_100(_cur: u32) -> u32 { 100 }
    fn keep_cur(cur: u32) -> u32 { cur }
    fn set_75(_cur: u32) -> u32 { 75 }
    fn set_50(_cur: u32) -> u32 { 50 }
    fn always_scale_match(_cur: u32, _next_fps: u32, _next_bps: u32, _loss: u8, _sev: bool, _cur_fps: u32) -> bool { true }
    fn balanced_to_75(cur: u32, next_fps: u32, _next_bps: u32, _loss: u8, sev: bool, cur_fps: u32) -> bool {
        (sev && cur > 75 && next_fps <= 15) || (!sev && cur_fps <= 15 && cur > 75)
    }
    fn balanced_to_50(cur: u32, next_fps: u32, next_bps: u32, _loss: u8, sev: bool, cur_fps: u32) -> bool {
        (sev && cur <= 75 && cur > 50 && next_fps <= 15 && next_bps <= 1_200_000)
            || (!sev && cur_fps <= 15 && cur <= 75 && next_bps <= 1_200_000)
    }
    fn balanced_hold(cur: u32, next_fps: u32, next_bps: u32, loss: u8, sev: bool, cur_fps: u32) -> bool {
        !Self::balanced_to_75(cur, next_fps, next_bps, loss, sev, cur_fps)
            && !Self::balanced_to_50(cur, next_fps, next_bps, loss, sev, cur_fps)
    }
    fn smooth_to_75(cur: u32, next_fps: u32, _next_bps: u32, loss: u8, sev: bool, _cur_fps: u32) -> bool {
        cur > 75 && ((sev && loss >= 8) || next_fps <= 24)
    }
    fn smooth_to_50(cur: u32, next_fps: u32, next_bps: u32, loss: u8, sev: bool, cur_fps: u32) -> bool {
        !Self::smooth_to_75(cur, next_fps, next_bps, loss, sev, cur_fps)
            && next_fps <= 20
            && next_bps <= 1_500_000
    }
    fn smooth_hold(cur: u32, next_fps: u32, next_bps: u32, loss: u8, sev: bool, cur_fps: u32) -> bool {
        !Self::smooth_to_75(cur, next_fps, next_bps, loss, sev, cur_fps)
            && !(next_fps <= 20 && next_bps <= 1_500_000)
    }

    fn resolve_target_sampling_scale(
        &self,
        next_fps: u32,
        next_bps: u32,
        loss_pct: u8,
        is_severe: bool,
    ) -> u32 {
        #[derive(Clone, Copy)]
        struct SamplingScaleRule {
            lan_direct: Option<bool>,
            preference: Option<VideoQualityPreference>,
            when: fn(u32, u32, u32, u8, bool, u32) -> bool,
            resolve: fn(u32) -> u32,
        }
        // LAN and WAN Quality (原画) NEVER auto-downscale sampling resolution.
        // @table:decisions object=VideoQos module=zterm_webrtc
        const SAMPLING_SCALE_DECISION_RULES: &[SamplingScaleRule] = &[
            SamplingScaleRule {
                lan_direct: Some(true),
                preference: None,
                when: VideoQosController::always_scale_match,
                resolve: VideoQosController::keep_100,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Quality),
                when: VideoQosController::always_scale_match,
                resolve: VideoQosController::keep_100,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Balanced),
                when: VideoQosController::balanced_to_75,
                resolve: VideoQosController::set_75,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Balanced),
                when: VideoQosController::balanced_to_50,
                resolve: VideoQosController::set_50,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Balanced),
                when: VideoQosController::balanced_hold,
                resolve: VideoQosController::keep_cur,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Smooth),
                when: VideoQosController::smooth_to_75,
                resolve: VideoQosController::set_75,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Smooth),
                when: VideoQosController::smooth_to_50,
                resolve: VideoQosController::set_50,
            },
            SamplingScaleRule {
                lan_direct: Some(false),
                preference: Some(VideoQualityPreference::Smooth),
                when: VideoQosController::smooth_hold,
                resolve: VideoQosController::keep_cur,
            },
        ];

        let cur = self.sampling_scale_pct;
        let cur_fps = self.current_fps;
        let lan_direct = self.is_lan_direct();
        appsdk_table_engine::find_rule(SAMPLING_SCALE_DECISION_RULES, |row| {
            row.lan_direct.is_none_or(|v| v == lan_direct)
                && row.preference.is_none_or(|v| v == self.preference)
                && (row.when)(cur, next_fps, next_bps, loss_pct, is_severe, cur_fps)
        })
        .expect("complete disjoint SAMPLING_SCALE_DECISION_RULES")
        .map_or(cur, |row| (row.resolve)(cur))
    }

    fn apply_rtcp(
        &mut self,
        rows: &[qos_fsm::VideoQosTransitionSpecRow],
        fraction_lost: u8,
        jitter_ms: u32,
        ceiling_bps: u32,
        ceiling_fps: u32,
        now: Instant,
        queue_overflow_recent: bool,
    ) -> Result<Option<(u32, u32, &'static str)>, &'static str> {
        let route_policy = resolve_qos_route_preference_policy(self.path_class, self.preference);
        let pref_priority = resolve_qos_preference_priority_policy(self.preference);
        let ceiling = ceiling_bps.max(Self::FLOOR_BPS);
        let fps_cap = ceiling_fps.clamp(Self::FPS_LADDER[0], 144);
        let loss_pct = ((fraction_lost as u32 * 100) / 255) as u8;
        let probe_policy = resolve_qos_adaptive_ceiling_probe_policy(self.path_class, self.high_res_4k);
        let mut base_ceiling = ceiling.max(self.probed_ceiling_bps);
        let mut base_fps_cap = fps_cap.max(self.probed_ceiling_fps);
        if loss_pct > 0 || queue_overflow_recent {
            self.clean_at_ceiling_streak = 0;
        } else if self.adaptive_ceiling_probe_enabled
            && loss_pct == 0
            && jitter_ms <= probe_policy.max_probe_jitter_ms
            && !queue_overflow_recent
            && self.learned_ceiling_bps.is_none()
            && (self.current_bitrate_bps >= base_ceiling || self.current_fps >= base_fps_cap)
            && (base_ceiling < probe_policy.max_probe_bps || base_fps_cap < probe_policy.max_probe_fps)
        {
            self.clean_at_ceiling_streak = self.clean_at_ceiling_streak.saturating_add(1);
            if self.clean_at_ceiling_streak >= probe_policy.clean_ticks_required {
                self.clean_at_ceiling_streak = 0;
                let bps_fps_gate = pref_priority.bps_probe_min_fps.min(probe_policy.max_probe_fps);
                let can_probe_bps = base_ceiling < probe_policy.max_probe_bps
                    && (!pref_priority.probe_fps_first || base_fps_cap >= bps_fps_gate);
                let can_probe_fps = base_fps_cap < probe_policy.max_probe_fps
                    && (pref_priority.probe_fps_first
                        || base_ceiling >= pref_priority.fps_probe_min_bps
                        || base_ceiling >= probe_policy.max_probe_bps);
                if can_probe_bps {
                    let probed_next = ((base_ceiling as u64 * probe_policy.step_num) / 100)
                        .max((base_ceiling as u64).saturating_add(probe_policy.step_add_bps))
                        .min(probe_policy.max_probe_bps as u64) as u32;
                    if probed_next > base_ceiling {
                        self.probed_ceiling_bps = probed_next;
                        base_ceiling = probed_next;
                    }
                }
                if can_probe_fps {
                    let next_fps_cap = Self::step_up_fps(base_fps_cap, probe_policy.max_probe_fps);
                    if next_fps_cap > base_fps_cap {
                        self.probed_ceiling_fps = next_fps_cap;
                        base_fps_cap = next_fps_cap;
                    }
                }
            }
        }
        let fps_floor = base_fps_cap.min(Self::CONGESTION_FPS_FLOOR);
        let mut floor = if route_policy.min_bitrate_pct_of_ceiling > 0 {
            let min_lan_quality = if base_ceiling >= 12_000_000 { 6_000_000 } else { 2_000_000 };
            ((base_ceiling as u64 * route_policy.min_bitrate_pct_of_ceiling) / 100)
                .max(min_lan_quality)
                .min(base_ceiling as u64) as u32
        } else {
            (route_policy.min_bitrate_bps as u64).min(base_ceiling as u64) as u32
        };
        if self.is_lan_direct() && base_fps_cap > 60 {
            floor = floor.max(probe_policy.lan_game_floor_bps.min(base_ceiling));
        }
        let relaxed_window = match (self.learned_ceiling_bps, self.last_severe_cut_at) {
            (Some(learned), Some(ts))
                if loss_pct == 0
                    && now.saturating_duration_since(ts)
                        >= Duration::from_secs(route_policy.learned_ceiling_hold_secs) =>
            {
                let relaxed = (((learned as u64) * 115) / 100).max(floor as u64) as u32;
                if relaxed >= base_ceiling {
                    Some(None)
                } else {
                    Some(Some(relaxed))
                }
            }
            _ => None,
        };
        let effective_ceiling = match relaxed_window {
            Some(None) => base_ceiling,
            Some(Some(relaxed)) => base_ceiling.min(relaxed),
            None => self
                .learned_ceiling_bps
                .map_or(base_ceiling, |learned| base_ceiling.min(learned.max(floor))),
        };
        let below_ceiling = self.current_bitrate_bps < effective_ceiling
            || self.current_fps < base_fps_cap
            || self.sampling_scale_pct < 100;
        let plan = qos_fsm::evaluate_sample(rows, self.fsm_memory, qos_fsm::VideoQosSample {
            loss_pct,
            jitter_ms,
            now_ms: now.saturating_duration_since(self.epoch).as_millis() as u64,
            below_ceiling,
            queue_overflow_recent,
        })?;
        if self.current_bitrate_bps > base_ceiling {
            self.current_bitrate_bps = base_ceiling;
        }
        if self.current_fps > base_fps_cap {
            self.current_fps = base_fps_cap;
        }
        if let Some(next_cap) = relaxed_window {
            self.learned_ceiling_bps = next_cap;
            let half_hold = Duration::from_secs(route_policy.learned_ceiling_hold_secs / 2);
            self.last_severe_cut_at = next_cap.map(|_| now.checked_sub(half_hold).unwrap_or(now));
        }

        self.fsm_memory = plan.next_memory;

        let Some(action) = plan.action else {
            return Ok(None);
        };
        let (next_bps, next_fps, next_scale_pct) = match action {
            qos_fsm::VideoQosOp::CutSevere => {
                self.post_cut_clean_streak = 0;
                self.clean_at_ceiling_streak = 0;
                let stage = resolve_qos_degradation_stage(
                    self.current_fps > Self::QUALITY_CUT_FPS_THRESHOLD,
                    self.current_fps > fps_floor,
                    self.sampling_scale_pct > route_policy.sampling_floor,
                );
                let pre_cut_bps = self.current_bitrate_bps;
                if self.probed_ceiling_bps > 0 {
                    self.probed_ceiling_bps = self.probed_ceiling_bps.min(pre_cut_bps);
                }
                if self.probed_ceiling_fps > 0 {
                    self.probed_ceiling_fps = self.probed_ceiling_fps.min(self.current_fps);
                }
                let cap = ((pre_cut_bps as u64 * 80) / 100).max(floor as u64) as u32;
                self.learned_ceiling_bps = Some(self.learned_ceiling_bps.map_or(cap, |prev| prev.min(cap)));
                self.last_severe_cut_at = Some(now);
                let factor = resolve_severe_cut_factor(self.current_fps > 60, loss_pct);
                let next_bps = match stage.bitrate_op {
                    QosDegradeBitrateOp::HoldOnModerateCutOnSevere
                    | QosDegradeBitrateOp::CutAllToFloor => {
                        ((self.current_bitrate_bps as u64 * factor.bitrate_num) / factor.bitrate_den)
                            .max(floor as u64) as u32
                    }
                };
                let next_fps = if stage.step_fps {
                    Self::step_down_fps(self.current_fps, factor.fps_steps, fps_floor)
                } else {
                    self.current_fps.max(fps_floor)
                };
                let next_scale = if pref_priority.preserve_full_resolution {
                    100
                } else {
                    self.resolve_target_sampling_scale(next_fps, next_bps, loss_pct, true)
                };
                (next_bps, next_fps, next_scale)
            }
            qos_fsm::VideoQosOp::TrimModerate => {
                self.post_cut_clean_streak = 0;
                if pref_priority.congestion_shed_bitrate_before_fps && self.current_bitrate_bps > floor {
                    let next_bps = ((self.current_bitrate_bps as u64 * 85) / 100)
                        .max(floor as u64) as u32;
                    let next_scale = self.resolve_target_sampling_scale(self.current_fps, next_bps, loss_pct, false);
                    (next_bps, self.current_fps, next_scale)
                } else {
                    let stage = resolve_qos_degradation_stage(
                        self.current_fps > Self::QUALITY_CUT_FPS_THRESHOLD,
                        self.current_fps > fps_floor,
                        self.sampling_scale_pct > route_policy.sampling_floor,
                    );
                    let next_bps = match stage.bitrate_op {
                        QosDegradeBitrateOp::CutAllToFloor => {
                            let keep_pct = if self.current_fps > 60 { 94 } else { 85 };
                            ((self.current_bitrate_bps as u64 * keep_pct) / 100).max(floor as u64) as u32
                        }
                        // Above 15fps on moderate loss: shed FPS first while preserving encoding quality.
                        QosDegradeBitrateOp::HoldOnModerateCutOnSevere => self.current_bitrate_bps,
                    };
                    let next_fps = if stage.step_fps {
                        Self::step_down_fps(self.current_fps, 1, fps_floor)
                    } else {
                        self.current_fps.max(fps_floor)
                    };
                    let next_scale = if pref_priority.preserve_full_resolution {
                        100
                    } else {
                        self.resolve_target_sampling_scale(next_fps, next_bps, loss_pct, false)
                    };
                    (next_bps, next_fps, next_scale)
                }
            }
            qos_fsm::VideoQosOp::RampUp => {
                self.post_cut_clean_streak = self.post_cut_clean_streak.saturating_add(1);
                let required_clean = if self.last_severe_cut_at.is_some() {
                    route_policy.post_cut_clean_required
                } else {
                    route_policy.ramp_clean_interval
                };
                if self.post_cut_clean_streak < required_clean {
                    return Ok(None);
                }
                if !self.is_lan_direct() {
                    self.post_cut_clean_streak = 0;
                }
                let quality_gate = effective_ceiling.min(Self::QUALITY_RECOVERY_GATE_BPS);
                let stage = resolve_qos_recovery_stage(
                    self.sampling_scale_pct < 100,
                    self.current_bitrate_bps < quality_gate,
                );
                let ramped_bps = (((self.current_bitrate_bps as u64 * route_policy.ramp_num) / 100)
                    + route_policy.ramp_add_bps)
                    .min(effective_ceiling as u64) as u32;
                if self.is_lan_direct() {
                    let next_scale = 100;
                    let next_fps = if self.current_fps < base_fps_cap {
                        Self::step_up_fps(self.current_fps, base_fps_cap)
                    } else {
                        base_fps_cap
                    };
                    (ramped_bps, next_fps, next_scale)
                } else if self.preference == VideoQualityPreference::Smooth
                    && self.current_fps < 24.min(base_fps_cap)
                {
                    // WAN Smooth prioritizes fluid frame rate up to 24fps while holding sampling stable.
                    (
                        ramped_bps,
                        Self::step_up_fps(self.current_fps, 24.min(base_fps_cap)),
                        self.sampling_scale_pct,
                    )
                } else {
                    match stage.op {
                        QosRecoverOp::RampBitrateOnly => {
                            (ramped_bps, self.current_fps, self.sampling_scale_pct)
                        }
                        QosRecoverOp::StepUpSamplingAndRampBitrate => (
                            ramped_bps,
                            self.current_fps,
                            Self::step_up_sampling(self.sampling_scale_pct),
                        ),
                        QosRecoverOp::StepUpFpsAndRampBitrate => (
                            ramped_bps,
                            Self::step_up_fps(self.current_fps, base_fps_cap),
                            100,
                        ),
                    }
                }
            }
        };
        if next_bps != self.current_bitrate_bps
            || next_fps != self.current_fps
            || next_scale_pct != self.sampling_scale_pct
        {
            self.current_bitrate_bps = next_bps;
            self.current_fps = next_fps;
            self.sampling_scale_pct = next_scale_pct;
            return Ok(Some((next_bps, next_fps, plan.reason)));
        }
        Ok(None)
    }
}

#[cfg(test)]
mod qos_tests {
    use super::*;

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
        assert_eq!(qos.apply_rtcp(&rows, 25, 5, 2_000_000, 15, now, false), Err("TABLE_RULE_AMBIGUOUS"));
        assert_eq!((qos.fsm_memory, qos.current_bitrate_bps, qos.current_fps), (before, 4_000_000, 30));
        rows.pop();
        rows.reverse();
        assert_eq!(qos.apply_rtcp(&rows, 25, 5, 4_000_000, 30, now, false), Ok(Some((4_000_000, 24, "changed-by-table"))));
        assert_eq!(qos.fsm_memory.state, qos_fsm::VideoQosState::ModerateTrimmed);
    }

    #[test]
    fn moderate_congestion_requires_three_sustained_samples() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        assert_eq!(qos.on_rtcp_sample(10, 10, 4_000_000, 30, t0), None);
        assert_eq!(qos.on_rtcp_sample(10, 10, 4_000_000, 30, t0 + Duration::from_secs(1)), None);
        let res = qos.on_rtcp_sample(10, 10, 4_000_000, 30, t0 + Duration::from_secs(2));
        assert_eq!(res, Some((4_000_000, 24, "confirmed-moderate-loss")));
    }

    #[test]
    fn vfr_static_screen_jitter_spikes_with_zero_loss_never_cut_bitrate() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        assert_eq!(qos.on_rtcp_sample(0, 10, 4_000_000, 30, t0), None);
        assert_eq!(qos.on_rtcp_sample(0, 113, 4_000_000, 30, t0 + Duration::from_secs(1)), None);
        assert_eq!(qos.on_rtcp_sample(0, 120, 4_000_000, 30, t0 + Duration::from_secs(2)), None);
        assert_eq!(qos.current_bitrate_bps(), 4_000_000);
    }

    #[test]
    fn severe_loss_trims_modestly_and_clean_link_ramps_back_up() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(25, 5, 4_000_000, 30, t0);
        assert_eq!(cut, Some((3_000_000, 24, "severe-loss-cut")));
        // On WAN, 1st clean tick observes stability; 2nd clean tick ramps back up.
        assert_eq!(qos.on_rtcp_sample(0, 5, 4_000_000, 30, t0 + Duration::from_secs(5)), None);
        let ramp = qos.on_rtcp_sample(0, 5, 4_000_000, 30, t0 + Duration::from_secs(9));
        assert!(matches!(ramp, Some((bps, fps, "clean-link-ramp")) if bps > 3_000_000 && bps <= 4_000_000 && fps == 30));
    }

    #[test]
    fn clean_link_recovers_all_the_way_to_ceiling_after_multiple_cuts() {
        let ceiling = 18_700_000;
        let mut qos = VideoQosController::new(ceiling, 30);
        let t0 = Instant::now();
        assert_eq!(qos.on_rtcp_sample(36, 1, ceiling, 30, t0), Some((14_025_000, 24, "severe-loss-cut")));
        assert_eq!(
            qos.on_rtcp_sample(36, 1, ceiling, 30, t0 + Duration::from_millis(2_500)),
            Some((10_518_750, 20, "severe-loss-cut"))
        );
        let mut now = t0 + Duration::from_secs(6);
        for _ in 0..90 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling, 30, now);
            now += Duration::from_secs(4);
        }
        assert_eq!(qos.current_bitrate_bps(), ceiling);
        assert_eq!(qos.current_fps, 30);
    }

    #[test]
    fn high_fps_game_mode_sheds_fps_first_and_ramps_to_144_on_clean_link() {
        let ceiling_bps = 35_000_000;
        let mut qos = VideoQosController::with_route_and_preference(
            ceiling_bps,
            60,
            true,
            VideoQualityPreference::Quality,
        );
        let mut now = Instant::now();
        for _ in 0..4 {
            let _ = qos.on_rtcp_sample(0, 2, ceiling_bps, 144, now);
            now += Duration::from_secs(4);
        }
        assert_eq!(qos.current_fps, 144);
        let cut = qos.on_rtcp_sample(25, 4, ceiling_bps, 144, now);
        assert_eq!(cut, Some((31_500_000, 90, "severe-loss-cut")));
        assert_eq!(qos.current_sampling_scale_pct(), 100);
    }

    #[test]
    fn lan_adaptive_ceiling_probe_expands_from_low_start_up_to_80mbps_and_holds_below_loss_limit() {
        let initial_bps = 6_000_000;
        let mut qos = VideoQosController::with_route_and_preference(
            initial_bps,
            120,
            true,
            VideoQualityPreference::Balanced,
        );
        qos.enable_adaptive_ceiling_probe(true);
        let mut now = Instant::now();
        for _ in 0..40 {
            let _ = qos.on_rtcp_sample(0, 2, initial_bps, 120, now);
            now += Duration::from_secs(4);
        }
        assert_eq!(qos.current_bitrate_bps(), 80_000_000);
        assert_eq!(qos.probed_ceiling_bps, 80_000_000);
        assert_eq!(qos.current_sampling_scale_pct(), 100);

        let cut = qos.on_rtcp_sample(30, 5, initial_bps, 120, now);
        assert!(cut.is_some());
        assert!(qos.probed_ceiling_bps <= 80_000_000);
        assert!(qos.current_bitrate_bps() >= 12_000_000);
    }

    #[test]
    fn all_modes_probe_bitrate_and_fps_upward_on_lan_with_preference_ordering() {
        let initial_bps = 6_000_000;
        let initial_fps = 30;
        for (pref, high_res_4k, expected_fps) in [
            (VideoQualityPreference::Quality, false, 120),
            (VideoQualityPreference::Balanced, false, 120),
            (VideoQualityPreference::Smooth, false, 120),
            (VideoQualityPreference::Quality, true, 90),
        ] {
            let mut qos = VideoQosController::with_route_and_preference(initial_bps, initial_fps, true, pref);
            qos.enable_adaptive_ceiling_probe(true);
            qos.set_high_res_4k(high_res_4k);
            let mut now = Instant::now();
            for _ in 0..45 {
                let _ = qos.on_rtcp_sample(0, 2, initial_bps, initial_fps, now);
                now += Duration::from_secs(4);
            }
            assert_eq!(qos.current_bitrate_bps(), 80_000_000, "pref={pref:?}");
            assert_eq!(qos.current_fps(), expected_fps, "pref={pref:?} 4k={high_res_4k}");
        }

        // Below the Quality clarity floor (4 Mbps), Smooth ramps FPS earlier than Quality on identical clean ticks.
        let low_bps = 2_500_000;
        let mut smooth = VideoQosController::with_route_and_preference(low_bps, initial_fps, true, VideoQualityPreference::Smooth);
        let mut quality = VideoQosController::with_route_and_preference(low_bps, initial_fps, true, VideoQualityPreference::Quality);
        smooth.enable_adaptive_ceiling_probe(true);
        quality.enable_adaptive_ceiling_probe(true);
        let mut t = Instant::now();
        for _ in 0..3 {
            let _ = smooth.on_rtcp_sample(0, 2, low_bps, initial_fps, t);
            let _ = quality.on_rtcp_sample(0, 2, low_bps, initial_fps, t);
            t += Duration::from_secs(4);
        }
        assert!(smooth.current_fps() > quality.current_fps(), "smooth={} quality={}", smooth.current_fps(), quality.current_fps());

        // Under moderate loss, Smooth trims bitrate before dropping FPS.
        let mut s_mod = VideoQosController::with_route_and_preference(20_000_000, 60, true, VideoQualityPreference::Smooth);
        let mut t2 = Instant::now();
        for _ in 0..3 {
            let _ = s_mod.on_rtcp_sample(13, 5, 20_000_000, 60, t2);
            t2 += Duration::from_secs(2);
        }
        assert_eq!(s_mod.current_fps(), 60);
        assert!(s_mod.current_bitrate_bps() < 20_000_000);
    }

    #[test]
    fn vfr_jitter_with_zero_loss_still_probes_bitrate_and_fps_upward() {
        for (path_class, expected_bps, expected_fps, ticks) in [
            (NetworkPathClass::LanDirect, 80_000_000, 120, 45),
            (NetworkPathClass::WanDirect, 35_000_000, 90, 50),
            (NetworkPathClass::Relay, 12_000_000, 60, 50),
        ] {
            let mut qos = VideoQosController::with_path_class_and_preference(
                4_000_000,
                30,
                path_class,
                VideoQualityPreference::Quality,
            );
            qos.enable_adaptive_ceiling_probe(true);
            let mut now = Instant::now();
            for _ in 0..ticks {
                let _ = qos.on_rtcp_sample(0, 80, 4_000_000, 30, now);
                now += Duration::from_secs(4);
            }
            assert_eq!(qos.current_bitrate_bps(), expected_bps, "path={path_class:?}");
            assert_eq!(qos.current_fps(), expected_fps, "path={path_class:?}");
        }
    }

    #[test]
    fn quality_and_balanced_app_windows_climb_past_30fps_without_waiting_for_12mbps() {
        for (pref, start_bps) in [
            (VideoQualityPreference::Quality, 4_000_000),
            (VideoQualityPreference::Balanced, 2_500_000),
        ] {
            let mut qos = VideoQosController::with_route_and_preference(start_bps, 30, true, pref);
            qos.enable_adaptive_ceiling_probe(true);
            let mut now = Instant::now();
            let mut saw_above_30_below_12m = false;
            for _ in 0..20 {
                let _ = qos.on_rtcp_sample(0, 50, start_bps, 30, now);
                if qos.current_fps() > 30 && qos.current_bitrate_bps() < 12_000_000 {
                    saw_above_30_below_12m = true;
                }
                now += Duration::from_secs(4);
            }
            assert!(saw_above_30_below_12m, "pref={pref:?} fps={} bps={}", qos.current_fps(), qos.current_bitrate_bps());
            assert!(qos.current_fps() >= 90, "pref={pref:?} fps={}", qos.current_fps());
        }
    }

    #[test]
    fn smooth_probes_fps_to_60_first_then_probes_bitrate_and_fps_together() {
        let start_bps = 2_000_000;
        let mut qos = VideoQosController::with_route_and_preference(start_bps, 30, true, VideoQualityPreference::Smooth);
        qos.enable_adaptive_ceiling_probe(true);
        let mut now = Instant::now();
        // Before reaching 60fps ceiling, Smooth keeps probed bitrate ceiling held while stepping FPS up.
        for _ in 0..4 {
            let _ = qos.on_rtcp_sample(0, 40, start_bps, 30, now);
            now += Duration::from_secs(4);
        }
        assert!(qos.current_fps() >= 45 && qos.current_fps() <= 60, "fps={}", qos.current_fps());
        assert_eq!(qos.probed_ceiling_bps, 0, "bitrate ceiling stays unprobed below 60fps");

        // After reaching 60fps, both bitrate and FPS climb upward together.
        for _ in 0..45 {
            let _ = qos.on_rtcp_sample(0, 40, start_bps, 30, now);
            now += Duration::from_secs(4);
        }
        assert_eq!(qos.current_bitrate_bps(), 80_000_000);
        assert_eq!(qos.current_fps(), 120);
    }

    #[test]
    fn pli_recovery_never_crushes_lan_bitrate_but_caps_wan_and_relay() {
        assert_eq!(resolve_pli_recovery_cap_bps(true, false), None);
        assert_eq!(resolve_pli_recovery_cap_bps(true, true), None);
        assert_eq!(resolve_pli_recovery_cap_bps(false, false), Some(3_500_000));
        assert_eq!(resolve_pli_recovery_cap_bps(false, true), Some(2_500_000));
    }

    #[test]
    fn ranks_same_subnet_lan_first_and_detects_lan_direct_pair() {
        let mut prefixes = HashSet::new();
        prefixes.insert([192, 168, 99]);

        let same = prioritize_and_classify_ice_candidate(
            "candidate:1 1 udp 2122260223 192.168.99.214 53624 typ host",
            &prefixes,
            false,
        );
        assert_eq!(same.1, 0);
        assert!(same.0.contains(" 2130706431 192.168.99.214 "));

        let other_lan = prioritize_and_classify_ice_candidate(
            "candidate:2 1 udp 2122194687 192.168.100.86 50101 typ host",
            &prefixes,
            false,
        );
        assert_eq!(other_lan.1, 50);
        assert!(other_lan.0.contains(" 2050000000 192.168.100.86 "));

        let srflx = prioritize_and_classify_ice_candidate(
            "candidate:5 1 udp 1686052607 120.229.5.169 41234 typ srflx raddr 192.168.100.86 rport 50101",
            &prefixes,
            false,
        );
        assert_eq!(srflx.1, 50);
        assert!(srflx.0.contains(" 1960000000 120.229.5.169 "));

        let ts = prioritize_and_classify_ice_candidate(
            "candidate:3 1 udp 2122260223 100.86.84.63 52272 typ host",
            &prefixes,
            false,
        );
        assert_eq!(ts.1, 0);
        assert!(ts.0.contains(" 1850000000 100.86.84.63 "));

        let ts_wan = prioritize_and_classify_ice_candidate(
            "candidate:3 1 udp 2122260223 100.86.84.63 52272 typ host",
            &HashSet::new(),
            false,
        );
        assert_eq!(ts_wan.1, 0);
        assert!(ts_wan.0.contains(" 1850000000 100.86.84.63 "));

        let relay = prioritize_and_classify_ice_candidate(
            "candidate:4 1 udp 41885439 159.75.134.56 3478 typ relay",
            &prefixes,
            false,
        );
        assert_eq!(relay.1, 900);
        assert!(ts.1 + 500 < relay.1);

        assert!(is_lan_direct_pair_str("(local) udp host 192.168.99.120:62129 <-> (remote) udp host 192.168.99.214:53624"));
        assert!(!is_lan_direct_pair_str("(local) udp host 100.75.122.121:62127 <-> (remote) udp host 100.86.84.63:52272"));
        assert!(!is_lan_direct_pair_str("(local) udp host 192.168.99.120:62129 <-> (remote) udp relay 159.75.134.56:3478"));
        assert!(is_relay_pair_str("(local) udp host 192.168.0.3:63153 <-> (remote) udp relay 159.75.134.56:49179"));
        assert!(!is_relay_pair_str("(local) udp host 100.66.1.82:50000 <-> (remote) udp host 100.86.84.63:52272"));
    }

    #[test]
    fn non_lan_pacer_respects_qos_cuts_instead_of_blasting_12mbps() {
        let wan_policy = resolve_pacer_policy(false, false);
        assert!(!wan_policy.bypass);
        assert_eq!(wan_policy.burst_bytes, WAN_DIRECT_PACER_MAX_BURST_BYTES);
        assert_eq!(wan_policy.floor_bps, WAN_DIRECT_PACER_FLOOR_BPS);

        let lan_policy = resolve_pacer_policy(false, true);
        assert!(!lan_policy.bypass);
        assert_eq!(lan_policy.burst_bytes, 96_000.0);
        assert_eq!(lan_policy.cap_bps, 140_000_000);
        assert_eq!(lan_policy.max_sleep_ms, 3);

        let relay_policy = resolve_pacer_policy(true, true);
        assert!(!relay_policy.bypass);
        assert_eq!(relay_policy.burst_bytes, PACER_MAX_BURST_BYTES);
        assert_eq!(relay_policy.floor_bps, RELAY_PACER_FLOOR_BPS);
        assert_eq!(relay_policy.cap_bps, RELAY_PACER_MAX_BPS);

        // When QoS drops bitrate to 787 kbps on Relay or 1.2 Mbps on Tailscale/5G, pacer MUST drop with it.
        assert!(compute_stream_pacer_bps(1_200_000, false, false) <= 2_000_000);
        assert_eq!(compute_stream_pacer_bps(1_200_000, true, false), 1_620_000);
        assert_eq!(compute_stream_pacer_bps(500_000, true, false), 675_000);
        assert!(compute_stream_pacer_bps(20_000_000, false, true) >= 36_000_000);
    }

    #[test]
    fn wan_initial_encode_cap_rules_clamp_non_lan_and_preserve_lan() {
        assert_eq!(
            resolve_wan_initial_encode_cap(true, false, false, false, VideoQualityPreference::Smooth),
            Some((1_200_000, 24, 75))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(true, false, true, false, VideoQualityPreference::Balanced),
            Some((2_500_000, 24, 75))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(true, false, true, false, VideoQualityPreference::Quality),
            Some((3_500_000, 24, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, false, false, VideoQualityPreference::Balanced),
            Some((4_000_000, 30, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, true, false, VideoQualityPreference::Balanced),
            Some((5_500_000, 30, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, true, false, VideoQualityPreference::Quality),
            Some((8_000_000, 30, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, false, false, VideoQualityPreference::Quality),
            Some((5_500_000, 30, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, true, false, VideoQualityPreference::Smooth),
            Some((2_000_000, 30, 75))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, false, false, VideoQualityPreference::Smooth),
            Some((1_600_000, 30, 75))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, true, true, VideoQualityPreference::Smooth),
            Some((4_000_000, 60, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, false, true, VideoQualityPreference::Balanced),
            Some((8_000_000, 60, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, false, true, true, VideoQualityPreference::Quality),
            Some((12_000_000, 60, 100))
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, true, true, false, VideoQualityPreference::Quality),
            None
        );
        assert_eq!(
            resolve_wan_initial_encode_cap(false, true, true, true, VideoQualityPreference::Quality),
            None
        );
    }

    #[test]
    fn catastrophic_packet_loss_cuts_bitrate_in_half_down_to_floor() {
        let mut smooth_qos = VideoQosController::with_route_and_preference(
            16_000_000,
            60,
            false,
            VideoQualityPreference::Smooth,
        );
        let t0 = Instant::now();
        // Smooth WAN cuts all the way down to 500 kbps floor under sustained 90% loss.
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0), Some((8_000_000, 30, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_secs(1)), None);
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(2_500)), Some((4_000_000, 20, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(5_000)), Some((2_000_000, 10, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(7_500)), Some((1_000_000, 10, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(10_000)), Some((500_000, 10, "severe-loss-cut")));
        assert_eq!(smooth_qos.current_bitrate_bps(), 500_000);

        // Balanced WAN preserves text legibility with an 800 kbps floor and steps FPS to 15 before scaling down.
        let mut bal_qos = VideoQosController::new(16_000_000, 60);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0), Some((8_000_000, 30, "severe-loss-cut")));
        assert_eq!(bal_qos.current_sampling_scale_pct(), 100);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(2_500)), Some((4_000_000, 20, "severe-loss-cut")));
        assert_eq!(bal_qos.current_sampling_scale_pct(), 100);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(5_000)), Some((2_000_000, 10, "severe-loss-cut")));
        assert_eq!(bal_qos.current_sampling_scale_pct(), 75);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(7_500)), Some((1_000_000, 10, "severe-loss-cut")));
        assert_eq!(bal_qos.current_sampling_scale_pct(), 50);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(10_000)), Some((800_000, 10, "severe-loss-cut")));
        assert_eq!(bal_qos.current_bitrate_bps(), 800_000);
    }

    #[test]
    fn degrades_fps_down_to_15_then_sampling_and_quality_down_to_10fps_and_recovers_in_reverse() {
        let ceiling_bps = 4_000_000;
        let mut qos = VideoQosController::new(ceiling_bps, 30);
        let mut t = Instant::now();

        let feed_moderate_trim = |qos: &mut VideoQosController, t: &mut Instant| {
            let mut out = None;
            for _ in 0..3 {
                out = qos.on_rtcp_sample(10, 10, ceiling_bps, 30, *t);
                *t += Duration::from_secs(1);
            }
            out
        };

        // Stage 1: shed FPS down to 15fps while preserving encoding quality and 100% sampling.
        for expected_fps in [24_u32, 20, 15] {
            let step = feed_moderate_trim(&mut qos, &mut t);
            assert_eq!(step, Some((ceiling_bps, expected_fps, "confirmed-moderate-loss")));
            assert_eq!(qos.current_sampling_scale_pct(), 100);
            t += Duration::from_secs(5);
        }

        // Stage 2: at 15fps on WAN Balanced, drops to 75% first, then 50% only once bitrate reaches <= 1.2M.
        assert_eq!(feed_moderate_trim(&mut qos, &mut t), Some((3_400_000, 15, "confirmed-moderate-loss")));
        assert_eq!(qos.current_sampling_scale_pct(), 75);
        t += Duration::from_secs(5);

        for _ in 0..12 {
            let _ = feed_moderate_trim(&mut qos, &mut t);
            t += Duration::from_secs(5);
        }
        assert_eq!(qos.current_fps, 10);
        assert_eq!(qos.current_sampling_scale_pct(), 50);
        assert!(qos.current_bitrate_bps() < VideoQosController::QUALITY_RECOVERY_GATE_BPS);

        // Recovery reverse order: first bitrate >= quality gate at 50% / 10fps, then sampling 50 -> 75 -> 100, then FPS.
        while qos.current_bitrate_bps() < VideoQosController::QUALITY_RECOVERY_GATE_BPS {
            let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 30, t);
            assert_eq!(qos.current_sampling_scale_pct(), 50);
            assert_eq!(qos.current_fps, 10);
            t += Duration::from_secs(4);
        }
        while qos.current_sampling_scale_pct() < 75 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 30, t);
            t += Duration::from_secs(4);
        }
        assert_eq!(qos.current_sampling_scale_pct(), 75);
        assert_eq!(qos.current_fps, 10);
        while qos.current_sampling_scale_pct() < 100 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 30, t);
            t += Duration::from_secs(4);
        }
        assert_eq!(qos.current_sampling_scale_pct(), 100);
        assert_eq!(qos.current_fps, 10);

        for _ in 0..45 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 30, t);
            t += Duration::from_secs(4);
        }
        assert_eq!(qos.current_sampling_scale_pct(), 100);
        assert_eq!(qos.current_fps, 30);
        assert_eq!(qos.current_bitrate_bps(), ceiling_bps);
    }

    #[test]
    fn severe_cut_learns_soft_ceiling_and_relaxes_after_clean_window() {
        let mut qos = VideoQosController::new(10_000_000, 30);
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(230, 200, 10_000_000, 30, t0);
        assert_eq!(cut, Some((5_000_000, 20, "severe-loss-cut")));
        assert_eq!(qos.learned_ceiling_bps, Some(8_000_000));

        // During the 8s WanDirect hold window, ramping is capped at the 80% learned ceiling (8.0 Mbps).
        let now = t0 + Duration::from_secs(4);
        assert_eq!(qos.on_rtcp_sample(0, 10, 10_000_000, 30, now), None);
        assert!(qos.current_bitrate_bps() <= 8_000_000);

        // Once 8s clean elapses on WanDirect, the learned ceiling relaxes by +15% (8.0 -> 9.2 Mbps).
        let mut relaxed = None;
        for sec in [9_u64, 13, 17, 21] {
            if let Some(ev) = qos.on_rtcp_sample(0, 10, 10_000_000, 30, t0 + Duration::from_secs(sec)) {
                if sec == 9 {
                    assert!(qos.learned_ceiling_bps.is_none_or(|c| c <= 9_200_000));
                }
                if ev.0 > 8_000_000 {
                    relaxed = Some(ev);
                    break;
                }
            }
        }
        assert!(matches!(relaxed, Some((bps, fps, "clean-link-ramp")) if bps > 8_000_000 && bps <= 10_000_000 && fps >= 24));

        // Relay stays more conservative: holds for 14s and ramps slower than WanDirect.
        let lan_p = resolve_qos_route_preference_policy(NetworkPathClass::LanDirect, VideoQualityPreference::Balanced);
        let wan_p = resolve_qos_route_preference_policy(NetworkPathClass::WanDirect, VideoQualityPreference::Balanced);
        let relay_p = resolve_qos_route_preference_policy(NetworkPathClass::Relay, VideoQualityPreference::Balanced);
        assert!(lan_p.learned_ceiling_hold_secs < wan_p.learned_ceiling_hold_secs);
        assert!(wan_p.learned_ceiling_hold_secs < relay_p.learned_ceiling_hold_secs);
        assert!(lan_p.ramp_add_bps > wan_p.ramp_add_bps);
        assert!(wan_p.ramp_add_bps > relay_p.ramp_add_bps);
    }

    #[test]
    fn background_8fps_pane_does_not_pingpong_with_qos_and_wan_recovers_within_45s() {
        let mut bg_qos = VideoQosController::with_route_and_preference(
            1_050_000,
            8,
            false,
            VideoQualityPreference::Balanced,
        );
        let mut now = Instant::now();
        for _ in 0..4 {
            assert_eq!(bg_qos.on_rtcp_sample(0, 5, 1_050_000, 8, now), None);
            assert_eq!(bg_qos.current_fps(), 8);
            now += Duration::from_secs(4);
        }

        let mut wan_qos = VideoQosController::with_route_and_preference(
            3_000_000,
            30,
            false,
            VideoQualityPreference::Balanced,
        );
        let t0 = Instant::now();
        let _ = wan_qos.on_rtcp_sample(160, 100, 3_000_000, 30, t0);
        let _ = wan_qos.on_rtcp_sample(160, 100, 3_000_000, 30, t0 + Duration::from_secs(3));
        assert!(wan_qos.current_bitrate_bps() >= 800_000);
        // Clean ticks recover back to 100% sampling + ceiling cleanly within ~54s from double 63%-loss floor.
        let mut t = t0 + Duration::from_secs(6);
        for _ in 0..17 {
            let _ = wan_qos.on_rtcp_sample(0, 10, 3_000_000, 30, t);
            t += Duration::from_secs(3);
        }
        assert_eq!(wan_qos.current_sampling_scale_pct(), 100);
        assert_eq!(wan_qos.current_fps(), 30);
        assert_eq!(wan_qos.current_bitrate_bps(), 3_000_000);
    }

    #[test]
    fn lan_quality_never_downscales_and_wan_subscriber_never_degrades_lan() {
        assert_eq!(
            resolve_subscriber_qos_apply_mode(true, false, false, false),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, true, true, true),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        // Active LAN subscriber protects shared encoder from WAN subscriber congestion!
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, true, true),
            SubscriberQosApplyMode::MatchSharedEncoderPacerOnly
        );
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, false, false),
            SubscriberQosApplyMode::MatchSharedEncoderPacerOnly
        );
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, false, true),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );

        let ceiling = 22_000_000;
        let mut lan_qos = VideoQosController::with_route_and_preference(
            ceiling,
            30,
            true,
            VideoQualityPreference::Quality,
        );
        let t0 = Instant::now();
        for i in 0..5 {
            let _ = lan_qos.on_rtcp_sample(200, 10, ceiling, 30, t0 + Duration::from_secs(i * 3));
        }
        assert_eq!(lan_qos.current_sampling_scale_pct(), 100);
        assert!(lan_qos.current_bitrate_bps() >= (ceiling * 40) / 100);

        for pref in [VideoQualityPreference::Balanced, VideoQualityPreference::Smooth] {
            let mut lan_pref = VideoQosController::with_route_and_preference(
                10_000_000,
                30,
                true,
                pref,
            );
            for i in 0..4 {
                let _ = lan_pref.on_rtcp_sample(200, 10, 10_000_000, 30, t0 + Duration::from_secs(i * 3));
            }
            assert_eq!(lan_pref.current_sampling_scale_pct(), 100, "LAN {pref:?} must never shrink resolution");
        }

        let mut wan_quality = VideoQosController::with_route_and_preference(
            6_500_000,
            30,
            false,
            VideoQualityPreference::Quality,
        );
        for i in 0..4 {
            let _ = wan_quality.on_rtcp_sample(160, 120, 6_500_000, 30, t0 + Duration::from_secs(i * 3));
        }
        assert_eq!(wan_quality.current_sampling_scale_pct(), 100, "WAN Quality (原画) must preserve resolution");

        let mut smooth_wan = VideoQosController::with_route_and_preference(
            4_000_000,
            30,
            false,
            VideoQualityPreference::Smooth,
        );
        let cut = smooth_wan.on_rtcp_sample(30, 10, 4_000_000, 30, t0);
        assert!(cut.is_some());
        assert_eq!(smooth_wan.current_sampling_scale_pct(), 75);

        let mut qos = VideoQosController::new(10_000_000, 30);
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(80, 10, 10_000_000, 30, t0, false),
            Some((6_500_000, 24, "severe-loss-cut"))
        );
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(80, 10, 10_000_000, 30, t0 + Duration::from_millis(400), false),
            None
        );
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(0, 300, 10_000_000, 30, t0 + Duration::from_secs(5), false),
            None
        );
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(0, 5, 10_000_000, 30, t0 + Duration::from_secs(5), true),
            None
        );
    }

    #[test]
    fn wan_smooth_prioritizes_fps_first_and_enforces_calm_ramp_spacing() {
        let mut qos = VideoQosController::with_route_and_preference(
            1_500_000,
            24,
            false,
            VideoQualityPreference::Smooth,
        );
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(30, 15, 1_500_000, 24, t0);
        assert!(cut.is_some());
        assert_eq!(qos.current_sampling_scale_pct(), 75);
        assert_eq!(qos.current_fps, 20);

        // Wait 2 clean samples in WAN Smooth to observe stability without jumping quality back up.
        assert_eq!(qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(4)), None);
        // 2nd clean tick steps FPS up to 24 while keeping sampling stable at 75%.
        let ramp = qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(8));
        assert!(matches!(ramp, Some((_, 24, "clean-link-ramp"))));
        assert_eq!(qos.current_sampling_scale_pct(), 75);
    }

    #[test]
    fn pli_recovery_escalation_table_steps_down_to_compact_idr_after_repeats() {
        let p1 = resolve_pli_recovery_plan(1);
        assert_eq!(p1.cooldown_ms, 900);
        assert_eq!(p1.action, PliRecoveryAction::ReplayCachedIdr);

        let p2 = resolve_pli_recovery_plan(2);
        assert_eq!(p2.cooldown_ms, 900);
        assert_eq!(p2.action, PliRecoveryAction::ForceNormalKeyframe);

        let p3 = resolve_pli_recovery_plan(3);
        assert_eq!(p3.cooldown_ms, 2000);
        assert_eq!(p3.action, PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 50 });

        let p4 = resolve_pli_recovery_plan(4);
        assert_eq!(p4.cooldown_ms, 2500);
        assert_eq!(p4.action, PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 30 });
    }
}

fn cached_pacer_max_mbps() -> f64 {
    static CACHED: OnceLock<f64> = OnceLock::new();
    *CACHED.get_or_init(|| {
        std::env::var("ZTERM_PACER_MAX_MBPS")
            .ok()
            .and_then(|v| v.trim().parse::<f64>().ok())
            .map(|v| v.clamp(8.0, 200.0))
            .unwrap_or(DEFAULT_PACER_MAX_MBPS)
    })
}

fn pacer_rate_bytes_per_sec(stream_pacer_bps: &AtomicU64, floor_bps: u64) -> f64 {
    pacer_rate_bytes_per_sec_with_max(stream_pacer_bps, floor_bps, cached_pacer_max_mbps())
}

fn pacer_rate_bytes_per_sec_with_max(stream_pacer_bps: &AtomicU64, floor_bps: u64, max_mbps: f64) -> f64 {
    let max_bps = max_mbps * 1_000_000.0;
    let floor = (floor_bps as f64).min(max_bps);
    let dyn_bps = stream_pacer_bps.load(Ordering::Relaxed) as f64;
    let effective_bps = if dyn_bps > 0.0 {
        dyn_bps.clamp(floor, max_bps)
    } else {
        max_bps
    };
    effective_bps / 8.0
}

struct RtpPacerBuilder {
    pacer_bps: Arc<AtomicU64>,
    is_lan_direct: Arc<AtomicBool>,
    is_relay_pair: Arc<AtomicBool>,
    relay_only: bool,
}

impl InterceptorBuilder for RtpPacerBuilder {
    fn build(&self, _id: &str) -> InterceptorResult<Arc<dyn Interceptor + Send + Sync>> {
        Ok(Arc::new(RtpPacerInterceptor {
            pacer_bps: Arc::clone(&self.pacer_bps),
            is_lan_direct: Arc::clone(&self.is_lan_direct),
            is_relay_pair: Arc::clone(&self.is_relay_pair),
            relay_only: self.relay_only,
        }))
    }
}

struct RtpPacerInterceptor {
    pacer_bps: Arc<AtomicU64>,
    is_lan_direct: Arc<AtomicBool>,
    is_relay_pair: Arc<AtomicBool>,
    relay_only: bool,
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
            let effective_relay = self.relay_only || self.is_relay_pair.load(Ordering::Relaxed);
            let burst_bytes = resolve_pacer_policy(effective_relay, false).burst_bytes;
            Arc::new(PacedRtpWriter {
                inner: writer,
                pacer_bps: Arc::clone(&self.pacer_bps),
                is_lan_direct: Arc::clone(&self.is_lan_direct),
                is_relay_pair: Arc::clone(&self.is_relay_pair),
                relay_only: self.relay_only,
                state: Arc::new(Mutex::new(PacerBucket {
                    tokens_bytes: burst_bytes,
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
    is_lan_direct: Arc<AtomicBool>,
    is_relay_pair: Arc<AtomicBool>,
    relay_only: bool,
    state: Arc<Mutex<PacerBucket>>,
}

#[async_trait::async_trait]
impl RTPWriter for PacedRtpWriter {
    async fn write(
        &self,
        pkt: &webrtc::rtp::packet::Packet,
        attributes: &Attributes,
    ) -> InterceptorResult<usize> {
        let effective_relay = self.relay_only || self.is_relay_pair.load(Ordering::Relaxed);
        let lan_direct = !effective_relay && self.is_lan_direct.load(Ordering::Relaxed);
        let policy = resolve_pacer_policy(effective_relay, lan_direct);
        if policy.bypass {
            return self.inner.write(pkt, attributes).await;
        }
        let pkt_bytes = (pkt.payload.len() + 40) as f64;
        let rate = pacer_rate_bytes_per_sec(&self.pacer_bps, policy.floor_bps);
        let wait = {
            let mut bucket = self.state.lock().await;
            let now = Instant::now();
            let elapsed = now.saturating_duration_since(bucket.last_refill).as_secs_f64();
            bucket.last_refill = now;
            bucket.tokens_bytes =
                (bucket.tokens_bytes + elapsed * rate).min(policy.burst_bytes);
            bucket.tokens_bytes = (bucket.tokens_bytes - pkt_bytes).max(-policy.burst_bytes);
            if bucket.tokens_bytes < 0.0 {
                let deficit_sec = (-bucket.tokens_bytes) / rate;
                Duration::from_secs_f64(deficit_sec).min(Duration::from_millis(policy.max_sleep_ms))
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

fn is_tailscale_cgnat_ip(ip: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    let octets = addr.octets();
    octets[0] == 100 && (64..=127).contains(&octets[1])
}

fn parse_private_lan_ipv4(ip: &str) -> Option<[u8; 4]> {
    let addr = ip.parse::<std::net::Ipv4Addr>().ok()?;
    let o = addr.octets();
    let is_lan = o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168);
    is_lan.then_some(o)
}

fn extract_host_private_lan_prefix(candidate: &str) -> Option<[u8; 3]> {
    let body = candidate.trim().strip_prefix("a=").unwrap_or(candidate.trim());
    let parts: Vec<&str> = body.split_whitespace().collect();
    if parts.len() < 8 || !parts[0].starts_with("candidate:") {
        return None;
    }
    if parts.get(6) != Some(&"typ") || parts.get(7) != Some(&"host") {
        return None;
    }
    let o = parse_private_lan_ipv4(parts[4])?;
    Some([o[0], o[1], o[2]])
}

fn extract_pair_endpoint_ip(side: &str) -> Option<&str> {
    if side.contains(" relay ") {
        return None;
    }
    for token in side.split_whitespace().rev() {
        let clean = token.trim_matches(|c| c == '(' || c == ')' || c == ',');
        if let Some((ip_part, _port)) = clean.rsplit_once(':') {
            if ip_part.parse::<std::net::Ipv4Addr>().is_ok() {
                return Some(ip_part);
            }
        }
    }
    None
}

fn is_relay_pair_str(pair_text: &str) -> bool {
    pair_text.contains(" relay ")
}

fn is_lan_direct_pair_str(pair_text: &str) -> bool {
    let Some((left, right)) = pair_text.split_once("<->") else {
        return false;
    };
    let (Some(lip), Some(rip)) = (extract_pair_endpoint_ip(left), extract_pair_endpoint_ip(right)) else {
        return false;
    };
    parse_private_lan_ipv4(lip).is_some() && parse_private_lan_ipv4(rip).is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum IceCandidateKind {
    SameSubnetLanHost,
    OtherLanHost,
    PublicPeerReflexive,
    TailscaleHost,
    Relay,
    Other,
}

#[derive(Debug, Clone, Copy)]
struct IceCandidateScheduleRule {
    kind: IceCandidateKind,
    relay_only: Option<bool>,
    has_local_lan: Option<bool>,
    override_priority: Option<u64>,
    delay_ms: u64,
}

const SAME_SUBNET_LAN_PRIORITY: u64 = 2_130_706_431;
const OTHER_LAN_PRIORITY: u64 = 2_050_000_000;
const PUBLIC_P2P_PRIORITY: u64 = 1_960_000_000;
const TAILSCALE_HOST_PRIORITY: u64 = 1_850_000_000;

// (kind, relay_only, has_local_lan) -> ICE priority override and stagger delay (ms)
// @table:decisions object=VideoQos module=zterm_webrtc
const ICE_CANDIDATE_SCHEDULE_RULES: &[IceCandidateScheduleRule] = &[
    IceCandidateScheduleRule {
        kind: IceCandidateKind::SameSubnetLanHost,
        relay_only: None,
        has_local_lan: None,
        override_priority: Some(SAME_SUBNET_LAN_PRIORITY),
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::OtherLanHost,
        relay_only: None,
        has_local_lan: Some(true),
        override_priority: Some(OTHER_LAN_PRIORITY),
        delay_ms: 50,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::OtherLanHost,
        relay_only: None,
        has_local_lan: Some(false),
        override_priority: None,
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::PublicPeerReflexive,
        relay_only: Some(true),
        has_local_lan: None,
        override_priority: Some(PUBLIC_P2P_PRIORITY),
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::PublicPeerReflexive,
        relay_only: Some(false),
        has_local_lan: None,
        override_priority: Some(PUBLIC_P2P_PRIORITY),
        delay_ms: 50,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::TailscaleHost,
        relay_only: None,
        has_local_lan: None,
        override_priority: Some(TAILSCALE_HOST_PRIORITY),
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Relay,
        relay_only: Some(true),
        has_local_lan: None,
        override_priority: None,
        delay_ms: 0,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Relay,
        relay_only: Some(false),
        has_local_lan: None,
        override_priority: None,
        delay_ms: 900,
    },
    IceCandidateScheduleRule {
        kind: IceCandidateKind::Other,
        relay_only: None,
        has_local_lan: None,
        override_priority: None,
        delay_ms: 0,
    },
];

fn summarize_ice_candidate_for_log(candidate: &str) -> (String, String) {
    let body = candidate.trim().strip_prefix("a=").unwrap_or(candidate.trim());
    let parts: Vec<&str> = body.split_whitespace().collect();
    let ip = parts.get(4).copied().unwrap_or("unknown").to_string();
    let typ = parts
        .iter()
        .position(|p| *p == "typ")
        .and_then(|idx| parts.get(idx + 1))
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "unknown".to_string());
    (typ, ip)
}

/// Declarative ICE priority + staggered-release classifier:
/// 1. Same-/24 private LAN `typ host` (`2_130_706_431`, 0ms)
/// 2. Other RFC1918 private LAN `typ host` (`2_050_000_000`, 80ms when host has local LAN)
/// 3. Direct public UDP `srflx` / `prflx` (`1_960_000_000`, 80ms on remote unless `relay_only`, 0ms local)
/// 4. Tailscale CGNAT `100.64.0.0/10` `typ host` (`1_850_000_000`, 0ms immediate)
/// 5. `relay` (`1800ms` unless `relay_only`, giving direct P2P & Tailscale 1.8s head start within 2s ICE wait)
fn prioritize_and_classify_ice_candidate(
    candidate: &str,
    local_lan_prefixes: &HashSet<[u8; 3]>,
    relay_only: bool,
) -> (String, u64) {
    let trimmed = candidate.trim();
    let has_attr_prefix = trimmed.starts_with("a=");
    let body = trimmed.strip_prefix("a=").unwrap_or(trimmed);
    let mut parts: Vec<String> = body.split_whitespace().map(|s| s.to_string()).collect();
    if parts.len() < 8 || !parts[0].starts_with("candidate:") {
        return (candidate.to_string(), 0);
    }
    let ip = parts[4].clone();
    let typ = parts
        .iter()
        .position(|p| p == "typ")
        .and_then(|idx| parts.get(idx + 1))
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let kind = if typ == "relay" {
        IceCandidateKind::Relay
    } else if typ == "srflx" || typ == "prflx" {
        IceCandidateKind::PublicPeerReflexive
    } else if typ == "host" {
        if let Some(o) = parse_private_lan_ipv4(&ip) {
            if local_lan_prefixes.contains(&[o[0], o[1], o[2]]) {
                IceCandidateKind::SameSubnetLanHost
            } else {
                IceCandidateKind::OtherLanHost
            }
        } else if is_tailscale_cgnat_ip(&ip) {
            IceCandidateKind::TailscaleHost
        } else {
            IceCandidateKind::Other
        }
    } else {
        IceCandidateKind::Other
    };
    let has_local_lan = !local_lan_prefixes.is_empty();
    let rule = appsdk_table_engine::decide(
        ICE_CANDIDATE_SCHEDULE_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.kind == kind
                && row.relay_only.is_none_or(|v| v == relay_only)
                && row.has_local_lan.is_none_or(|v| v == has_local_lan)
        },
        |row| Ok(*row),
    )
    .map(|plan| plan[0])
    .unwrap_or_else(|_| *ICE_CANDIDATE_SCHEDULE_RULES.last().expect("non-empty ICE schedule"));

    if let Some(new_prio) = rule.override_priority {
        parts[3] = new_prio.to_string();
    }
    let rewritten = if has_attr_prefix {
        format!("a={}", parts.join(" "))
    } else {
        parts.join(" ")
    };
    (rewritten, rule.delay_ms)
}

fn split_and_prioritize_sdp_candidates(
    sdp: &str,
    local_lan_prefixes: &HashSet<[u8; 3]>,
    relay_only: bool,
) -> (String, Vec<(String, Option<String>, u64)>) {
    let mut out = String::with_capacity(sdp.len());
    let mut deferred = Vec::new();
    let mut current_mid: Option<String> = None;
    for line in sdp.split_inclusive('\n') {
        let stripped = line.trim_end_matches(&['\r', '\n'][..]);
        if let Some(mid) = stripped.strip_prefix("a=mid:") {
            current_mid = Some(mid.trim().to_string());
        }
        if stripped.starts_with("a=candidate:") {
            if !allow_ipv6_ice() && is_ipv6_ice_candidate(stripped) {
                continue;
            }
            let ending = &line[stripped.len()..];
            let (rewritten, delay_ms) =
                prioritize_and_classify_ice_candidate(stripped, local_lan_prefixes, relay_only);
            if delay_ms > 0 {
                let raw_cand = rewritten.strip_prefix("a=").unwrap_or(&rewritten).to_string();
                deferred.push((raw_cand, current_mid.clone(), delay_ms));
            } else {
                out.push_str(&rewritten);
                out.push_str(ending);
            }
        } else {
            out.push_str(line);
        }
    }
    (out, deferred)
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

#[cfg(test)]
mod pause_tests {
    use super::AtomicBool;
    use std::sync::atomic::Ordering;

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
}
