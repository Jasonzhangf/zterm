//! Single-writer host audio hub (`HostAudioHub`).
//!
//! Decouples system audio capture from video `CaptureVtSession` encoders:
//! - Maintains at most ONE `HostAudioCaptureSession` per host (48 kHz stereo f32,
//!   excluding zterm's own process).
//! - Lazily starts capture on `0 -> 1` enabled subscriber transition and stops
//!   immediately on `1 -> 0` transition (zero idle CPU / battery overhead).
//! - Encodes ONCE per unique active `AudioOpusProfileKey` (at most 3 encoders:
//!   `LanLowDelay`, `WanFec`, `RelayFec`) and fans out cheap `Bytes` clones to
//!   every ready subscriber (`is_audio_rtp_ready() == true`).
//! - Fail-closed: subscribers whose SDP answer did not accept `m=audio` never
//!   receive packets and never trigger legacy PCM / WebSocket fallbacks.

use crate::host_audio_hub_policy::{
    decide_host_audio_capture_action, decide_host_audio_frame_accepted, HostAudioCaptureAction,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use zterm_capture_vt::{HostAudioCaptureSession, HostAudioF32Callback};
use zterm_network::{resolve_audio_opus_profile_spec_by_key, AudioOpusProfileKey};
use zterm_webrtc::{EncodedOpusPacket, OpusStereoEncoder, WebRtcStreamSession};

#[derive(Clone)]
pub(crate) struct HostAudioSubscriber {
    pub epoch: u64,
    pub enabled: Arc<AtomicBool>,
    pub game_mode: Arc<AtomicBool>,
    pub webrtc: Weak<WebRtcStreamSession>,
}

/// Abstract audio sink trait so unit tests can verify single-encode-per-profile
/// fan-out and Fail-Closed gating without spawning live PeerConnections.
pub(crate) trait AudioRtpSink: Send + Sync {
    fn is_audio_rtp_ready(&self) -> bool;
    fn send_audio_opus_rtp(&self, packet: EncodedOpusPacket) -> bool;
}

impl AudioRtpSink for WebRtcStreamSession {
    fn is_audio_rtp_ready(&self) -> bool {
        WebRtcStreamSession::is_audio_rtp_ready(self)
    }

    fn send_audio_opus_rtp(&self, packet: EncodedOpusPacket) -> bool {
        WebRtcStreamSession::send_audio_opus_rtp(self, packet)
    }
}

pub(crate) struct HostAudioHub {
    subscribers: Arc<Mutex<HashMap<String, HostAudioSubscriber>>>,
    encoders: Arc<Mutex<HashMap<AudioOpusProfileKey, OpusStereoEncoder>>>,
    capture: Mutex<Option<Box<dyn std::any::Any + Send + Sync>>>,
    capture_starter: Arc<dyn Fn(HostAudioF32Callback) -> anyhow::Result<Box<dyn std::any::Any + Send + Sync>> + Send + Sync>,
}

pub(crate) struct HostAudioSubscriptionGuard {
    pub(crate) stream_id: String,
    pub(crate) epoch: u64,
    hub: Weak<HostAudioHub>,
}

impl Drop for HostAudioSubscriptionGuard {
    fn drop(&mut self) {
        let Some(hub) = self.hub.upgrade() else {
            return;
        };
        if let Ok(mut guard) = hub.subscribers.lock() {
            if guard.get(&self.stream_id).is_some_and(|e| e.epoch == self.epoch) {
                guard.remove(&self.stream_id);
            }
        }
        hub.reconcile_capture();
    }
}

impl HostAudioHub {
    pub(crate) fn new() -> Arc<Self> {
        Self::with_starter(Arc::new(|cb| {
            HostAudioCaptureSession::start(cb)
                .map(|s| Box::new(s) as Box<dyn std::any::Any + Send + Sync>)
        }))
    }

    pub(crate) fn with_starter(
        capture_starter: Arc<
            dyn Fn(HostAudioF32Callback) -> anyhow::Result<Box<dyn std::any::Any + Send + Sync>>
                + Send
                + Sync,
        >,
    ) -> Arc<Self> {
        Arc::new(Self {
            subscribers: Arc::new(Mutex::new(HashMap::new())),
            encoders: Arc::new(Mutex::new(HashMap::new())),
            capture: Mutex::new(None),
            capture_starter,
        })
    }

    pub(crate) fn subscribe(
        self: &Arc<Self>,
        stream_id: &str,
        epoch: u64,
        webrtc: &Arc<WebRtcStreamSession>,
        enabled_default: bool,
        game_mode_default: bool,
    ) -> (Arc<AtomicBool>, Arc<AtomicBool>, HostAudioSubscriptionGuard) {
        let enabled = Arc::new(AtomicBool::new(enabled_default));
        let game_mode = Arc::new(AtomicBool::new(game_mode_default));
        if let Ok(mut guard) = self.subscribers.lock() {
            guard.insert(
                stream_id.to_string(),
                HostAudioSubscriber {
                    epoch,
                    enabled: Arc::clone(&enabled),
                    game_mode: Arc::clone(&game_mode),
                    webrtc: Arc::downgrade(webrtc),
                },
            );
        }
        self.reconcile_capture();
        let guard = HostAudioSubscriptionGuard {
            stream_id: stream_id.to_string(),
            epoch,
            hub: Arc::downgrade(self),
        };
        (enabled, game_mode, guard)
    }

    pub(crate) fn enabled_subscriber_count(&self) -> usize {
        self.subscribers
            .lock()
            .map(|guard| {
                guard
                    .values()
                    .filter(|entry| entry.enabled.load(Ordering::Relaxed))
                    .count()
            })
            .unwrap_or(0)
    }

    /// Reconciles the single-writer OS audio capture session with enabled subscriber count.
    /// Starts capture lazily on `0 -> 1` and drops it immediately on `1 -> 0`.
    pub(crate) fn reconcile_capture(&self) {
        let want_capture = self.enabled_subscriber_count() > 0;
        let mut cap_guard = match self.capture.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        match decide_host_audio_capture_action(want_capture, cap_guard.is_some()) {
            HostAudioCaptureAction::StartCapture => {
                let subscribers = Arc::clone(&self.subscribers);
                let encoders = Arc::clone(&self.encoders);
                let cb: HostAudioF32Callback = Arc::new(move |samples: &[f32], sample_rate: u32, channels: u16| {
                    if !decide_host_audio_frame_accepted(samples.len(), sample_rate, channels) {
                        return;
                    }
                    let ready: Vec<(Arc<WebRtcStreamSession>, AudioOpusProfileKey)> = {
                        let Ok(guard) = subscribers.lock() else { return; };
                        guard
                            .values()
                            .filter(|e| e.enabled.load(Ordering::Relaxed))
                            .filter_map(|e| {
                                let session = e.webrtc.upgrade()?;
                                if !session.is_audio_rtp_ready() {
                                    return None;
                                }
                                let key = session.desired_audio_profile_key(e.game_mode.load(Ordering::Relaxed));
                                Some((session, key))
                            })
                            .collect()
                    };
                    if ready.is_empty() {
                        return;
                    }
                    let sinks: Vec<(Arc<dyn AudioRtpSink>, AudioOpusProfileKey)> = ready
                        .into_iter()
                        .map(|(s, k)| (s as Arc<dyn AudioRtpSink>, k))
                        .collect();
                    fanout_stereo_f32_to_sinks(&encoders, samples, &sinks);
                });
                match (self.capture_starter)(cb) {
                    Ok(session) => {
                        *cap_guard = Some(session);
                        tracing::info!(
                            enabled_subs = self.enabled_subscriber_count(),
                            "HostAudioHub started single-writer 48 kHz stereo capture"
                        );
                    }
                    Err(error) => {
                        tracing::warn!(%error, "HostAudioHub failed to start host audio capture");
                    }
                }
            }
            HostAudioCaptureAction::StopCapture => {
                *cap_guard = None;
                if let Ok(mut enc_guard) = self.encoders.lock() {
                    enc_guard.clear();
                }
                tracing::info!("HostAudioHub stopped single-writer host audio capture (0 subscribers)");
            }
            HostAudioCaptureAction::Noop => {}
        }
    }
}

pub(crate) fn fanout_stereo_f32_to_sinks(
    encoders: &Mutex<HashMap<AudioOpusProfileKey, OpusStereoEncoder>>,
    samples: &[f32],
    sinks: &[(Arc<dyn AudioRtpSink>, AudioOpusProfileKey)],
) {
    if samples.is_empty() || sinks.is_empty() {
        return;
    }
    let mut grouped: HashMap<AudioOpusProfileKey, Vec<&Arc<dyn AudioRtpSink>>> = HashMap::new();
    for (sink, key) in sinks {
        if sink.is_audio_rtp_ready() {
            grouped.entry(*key).or_default().push(sink);
        }
    }
    if grouped.is_empty() {
        return;
    }
    let Ok(mut enc_guard) = encoders.lock() else { return; };
    let mut packets = Vec::new();
    for (key, targets) in grouped {
        let encoder = match enc_guard.entry(key) {
            std::collections::hash_map::Entry::Occupied(o) => o.into_mut(),
            std::collections::hash_map::Entry::Vacant(v) => {
                let spec = resolve_audio_opus_profile_spec_by_key(key);
                match OpusStereoEncoder::new(spec) {
                    Ok(enc) => v.insert(enc),
                    Err(error) => {
                        tracing::error!(profile = key.as_str(), %error, "failed to create OpusStereoEncoder");
                        continue;
                    }
                }
            }
        };
        packets.clear();
        encoder.push_interleaved_f32_into(samples, &mut packets);
        for pkt in &packets {
            for target in &targets {
                let _ = target.send_audio_opus_rtp(pkt.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    struct MockSink {
        ready: bool,
        received: Mutex<Vec<EncodedOpusPacket>>,
    }

    impl AudioRtpSink for MockSink {
        fn is_audio_rtp_ready(&self) -> bool {
            self.ready
        }

        fn send_audio_opus_rtp(&self, packet: EncodedOpusPacket) -> bool {
            self.received.lock().unwrap().push(packet);
            true
        }
    }

    #[test]
    fn host_audio_hub_starts_once_and_stops_when_last_subscriber_disables() {
        let starts = Arc::new(AtomicUsize::new(0));
        let drops = Arc::new(AtomicUsize::new(0));

        struct DummyCapture(Arc<AtomicUsize>);
        impl Drop for DummyCapture {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }

        let starts_c = Arc::clone(&starts);
        let drops_c = Arc::clone(&drops);
        let hub = HostAudioHub::with_starter(Arc::new(move |_cb| {
            starts_c.fetch_add(1, Ordering::SeqCst);
            Ok(Box::new(DummyCapture(Arc::clone(&drops_c))))
        }));

        // Start with 0 enabled -> no capture
        hub.reconcile_capture();
        assert_eq!(starts.load(Ordering::SeqCst), 0);
        assert_eq!(drops.load(Ordering::SeqCst), 0);

        let e1 = Arc::new(AtomicBool::new(true));
        let e2 = Arc::new(AtomicBool::new(true));
        hub.subscribers.lock().unwrap().insert(
            "s1".to_string(),
            HostAudioSubscriber {
                epoch: 1,
                enabled: Arc::clone(&e1),
                game_mode: Arc::new(AtomicBool::new(false)),
                webrtc: Weak::new(),
            },
        );
        hub.reconcile_capture();
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert_eq!(drops.load(Ordering::SeqCst), 0);

        // Second subscriber -> still only 1 capture instance
        hub.subscribers.lock().unwrap().insert(
            "s2".to_string(),
            HostAudioSubscriber {
                epoch: 2,
                enabled: Arc::clone(&e2),
                game_mode: Arc::new(AtomicBool::new(false)),
                webrtc: Weak::new(),
            },
        );
        hub.reconcile_capture();
        assert_eq!(starts.load(Ordering::SeqCst), 1);

        // Drop first guard (enabled=true) -> second still active, no stop
        e1.store(false, Ordering::SeqCst);
        hub.reconcile_capture();
        assert_eq!(drops.load(Ordering::SeqCst), 0);

        // Disable second -> stops immediately
        e2.store(false, Ordering::SeqCst);
        hub.reconcile_capture();
        assert_eq!(drops.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn fanout_encodes_once_per_profile_and_fails_closed_for_unnegotiated_sinks() {
        let encoders = Mutex::new(HashMap::new());
        let lan1 = Arc::new(MockSink {
            ready: true,
            received: Mutex::new(Vec::new()),
        });
        let lan2 = Arc::new(MockSink {
            ready: true,
            received: Mutex::new(Vec::new()),
        });
        let wan1 = Arc::new(MockSink {
            ready: true,
            received: Mutex::new(Vec::new()),
        });
        let unnegotiated = Arc::new(MockSink {
            ready: false,
            received: Mutex::new(Vec::new()),
        });

        let sinks: Vec<(Arc<dyn AudioRtpSink>, AudioOpusProfileKey)> = vec![
            (lan1.clone(), AudioOpusProfileKey::LanLowDelay),
            (lan2.clone(), AudioOpusProfileKey::LanLowDelay),
            (wan1.clone(), AudioOpusProfileKey::WanFec),
            (unnegotiated.clone(), AudioOpusProfileKey::LanLowDelay),
        ];

        // 40 ms of 48 kHz stereo = 1920 frames = 3840 floats -> 4x 10 ms LAN packets, 2x 20 ms WAN packets
        let samples = vec![0.25f32; 1920 * 2];
        fanout_stereo_f32_to_sinks(&encoders, &samples, &sinks);

        assert_eq!(encoders.lock().unwrap().len(), 2, "must create exactly 1 encoder per unique profile");
        let l1 = lan1.received.lock().unwrap();
        let l2 = lan2.received.lock().unwrap();
        let w1 = wan1.received.lock().unwrap();
        assert_eq!(l1.len(), 4);
        assert_eq!(l2.len(), 4);
        assert_eq!(w1.len(), 2);
        // Same backing Bytes allocation shared across same-profile subscribers (zero duplicate encode).
        assert_eq!(l1[0].payload.as_ptr(), l2[0].payload.as_ptr());
        assert_eq!(unnegotiated.received.lock().unwrap().len(), 0, "unnegotiated sink must fail closed");
    }
}
