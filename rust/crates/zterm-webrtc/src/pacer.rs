//! Per-stream RTP token-bucket pacer and LAN/WAN/relay pacer policy circuit.

use crate::qos_chips::{
    chip_classify_network_path, NetworkPathClass, NetworkPathColdPolicy, NetworkPathFlags,
    NetworkPathPolicySource, PathClassified, DEFAULT_NETWORK_PATH_COLD_POLICY,
};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;
use webrtc::interceptor::stream_info::StreamInfo;
use webrtc::interceptor::{
    Attributes, Error as InterceptorError, Interceptor, InterceptorBuilder, RTCPReader, RTCPWriter,
    RTPReader, RTPWriter,
};
type InterceptorResult<T> = std::result::Result<T, InterceptorError>;

/// Per-stream token-bucket RTP pacer. Each WebRtcStreamSession owns its own
/// isolated bucket and rate ceiling so concurrent streams never starve each other
/// and large Retina IDR keyframes drain smoothly without bursting UDP/TURN queues.
/// Same-LAN direct streams bypass pacing sleep completely for zero-queue LAN delivery.
pub(crate) const PACER_MAX_BURST_BYTES: f64 = 16_000.0;
pub(crate) const WAN_DIRECT_PACER_MAX_BURST_BYTES: f64 = 32_000.0;
pub(crate) const LAN_DIRECT_PACER_MAX_BURST_BYTES: f64 = 96_000.0;
const DEFAULT_PACER_MAX_MBPS: f64 = 200.0;
pub(crate) const RELAY_PACER_MAX_BPS: u64 = 200_000_000;
pub(crate) const WAN_DIRECT_PACER_MAX_BPS: u64 = 200_000_000;
pub(crate) const RELAY_PACER_FLOOR_BPS: u64 = 650_000;
pub(crate) const WAN_DIRECT_PACER_FLOOR_BPS: u64 = 1_000_000;
pub(crate) const LAN_DIRECT_PACER_FLOOR_BPS: u64 = 16_000_000;
const RELAY_PACER_MAX_SLEEP_MS: u64 = 10;
const WAN_DIRECT_PACER_MAX_SLEEP_MS: u64 = 8;
const LAN_DIRECT_PACER_MAX_SLEEP_MS: u64 = 3;
const MIN_PACER_SLEEP_MS: u64 = 3;

fn compute_pacer_sleep(tokens_bytes: f64, rate_bytes_per_sec: f64, max_sleep_ms: u64) -> Duration {
    if tokens_bytes >= 0.0 || rate_bytes_per_sec <= 0.0 {
        return Duration::ZERO;
    }
    let deficit_dur = Duration::from_secs_f64((-tokens_bytes) / rate_bytes_per_sec);
    if deficit_dur < Duration::from_millis(MIN_PACER_SLEEP_MS) {
        Duration::ZERO
    } else {
        deficit_dur.min(Duration::from_millis(max_sleep_ms))
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct PacerPolicy {
    pub(crate) bypass: bool,
    pub(crate) burst_bytes: f64,
    pub(crate) multiplier: f64,
    pub(crate) floor_bps: u64,
    pub(crate) cap_bps: u64,
    pub(crate) max_sleep_ms: u64,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct PacerPolicyRule {
    pub(crate) path_class: NetworkPathClass,
    pub(crate) policy: PacerPolicy,
}

// network path class -> RTP pacer policy (LAN direct bypasses pacing; WAN/relay token bucket)
// @table:decisions object=VideoQos module=zterm_webrtc
pub(crate) const PACER_POLICY_RULES: &[PacerPolicyRule] = &[
    PacerPolicyRule {
        path_class: NetworkPathClass::Relay,
        policy: PacerPolicy {
            bypass: false,
            burst_bytes: PACER_MAX_BURST_BYTES,
            multiplier: 1.35,
            floor_bps: RELAY_PACER_FLOOR_BPS,
            cap_bps: RELAY_PACER_MAX_BPS,
            max_sleep_ms: RELAY_PACER_MAX_SLEEP_MS,
        },
    },
    PacerPolicyRule {
        path_class: NetworkPathClass::WanDirect,
        policy: PacerPolicy {
            bypass: false,
            burst_bytes: WAN_DIRECT_PACER_MAX_BURST_BYTES,
            multiplier: 1.50,
            floor_bps: WAN_DIRECT_PACER_FLOOR_BPS,
            cap_bps: WAN_DIRECT_PACER_MAX_BPS,
            max_sleep_ms: WAN_DIRECT_PACER_MAX_SLEEP_MS,
        },
    },
    PacerPolicyRule {
        path_class: NetworkPathClass::LanDirect,
        policy: PacerPolicy {
            bypass: true,
            burst_bytes: LAN_DIRECT_PACER_MAX_BURST_BYTES,
            multiplier: 2.0,
            floor_bps: LAN_DIRECT_PACER_FLOOR_BPS,
            cap_bps: 140_000_000,
            max_sleep_ms: LAN_DIRECT_PACER_MAX_SLEEP_MS,
        },
    },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct PacerColdPolicy {
    pub(crate) path: NetworkPathColdPolicy,
    pub(crate) rules: &'static [PacerPolicyRule],
}

impl NetworkPathPolicySource for PacerColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        &self.path
    }
}

pub(crate) const DEFAULT_PACER_COLD_POLICY: PacerColdPolicy =
    PacerColdPolicy { path: DEFAULT_NETWORK_PATH_COLD_POLICY, rules: PACER_POLICY_RULES };

#[derive(Debug, Clone, Copy)]
pub(crate) struct PacerHotInput {
    pub(crate) encoder_bitrate_bps: u32,
    pub(crate) effective_relay: bool,
    pub(crate) lan_direct: bool,
}

impl NetworkPathFlags for PacerHotInput {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct SelectedPacerPolicy {
    pub(crate) policy: PacerPolicy,
    pub(crate) encoder_bitrate_bps: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct PacerPlan {
    pub(crate) policy: PacerPolicy,
    pub(crate) pacer_bps: u64,
}

fn chip_select_pacer_policy(
    cold: &PacerColdPolicy,
    classified: PathClassified<PacerHotInput>,
) -> Result<SelectedPacerPolicy, String> {
    let row = table_engine::find_rule(cold.rules, |r| r.path_class == classified.class)
        .map_err(str::to_string)?
        .ok_or_else(|| "PACER_POLICY_NO_MATCH".to_string())?;
    Ok(SelectedPacerPolicy { policy: row.policy, encoder_bitrate_bps: classified.hot.encoder_bitrate_bps })
}

fn chip_compute_pacer_bps(_cold: &PacerColdPolicy, selected: SelectedPacerPolicy) -> Result<PacerPlan, String> {
    let policy = selected.policy;
    let pacer_bps = (((selected.encoder_bitrate_bps as f64) * policy.multiplier).round() as u64)
        .max(policy.floor_bps)
        .min(policy.cap_bps);
    Ok(PacerPlan { policy, pacer_bps })
}

#[compile_chips(typed)]
pub(crate) fn pacer_policy_chips() -> impl CompositeChip<PacerColdPolicy, PacerHotInput, PacerPlan> {
    const { assert!(std::mem::size_of::<PacerHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<PathClassified<PacerHotInput>>() <= 128) };
    const { assert!(std::mem::size_of::<SelectedPacerPolicy>() <= 128) };
    const { assert!(std::mem::size_of::<PacerPlan>() <= 128) };
    StaticChain::bind_chips(
        "webrtc.pacer.policy",
        "pacer_request",
        "pacer_plan",
        [
            Chip::new("classify_network_path", "pacer_request", "pacer_path", Effect::Pure, chip_classify_network_path),
            Chip::new("select_pacer_policy", "pacer_path", "pacer_policy", Effect::Pure, chip_select_pacer_policy),
            Chip::new("compute_pacer_bps", "pacer_policy", "pacer_plan", Effect::Pure, chip_compute_pacer_bps),
        ],
    )
}

pub(crate) fn inspect_pacer_chips() -> Inspection {
    pacer_policy_chips().inspect()
}

fn resolve_pacer_plan(encoder_bitrate_bps: u32, effective_relay: bool, lan_direct: bool) -> PacerPlan {
    pacer_policy_chips()
        .run(&DEFAULT_PACER_COLD_POLICY, PacerHotInput { encoder_bitrate_bps, effective_relay, lan_direct })
        .expect("complete PACER_POLICY_RULES")
}

pub(crate) fn resolve_pacer_policy(effective_relay: bool, lan_direct: bool) -> PacerPolicy {
    resolve_pacer_plan(0, effective_relay, lan_direct).policy
}

pub(crate) fn compute_stream_pacer_bps(encoder_bitrate_bps: u32, effective_relay: bool, lan_direct: bool) -> u64 {
    resolve_pacer_plan(encoder_bitrate_bps, effective_relay, lan_direct).pacer_bps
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

pub(crate) struct RtpPacerBuilder {
    pub(crate) pacer_bps: Arc<AtomicU64>,
    pub(crate) is_lan_direct: Arc<AtomicBool>,
    pub(crate) is_relay_pair: Arc<AtomicBool>,
    pub(crate) relay_only: bool,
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
            compute_pacer_sleep(bucket.tokens_bytes, rate, policy.max_sleep_ms)
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        self.inner.write(pkt, attributes).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pacer_policy_row_override_changes_wan_pacer_rate() {
        let hot = PacerHotInput { encoder_bitrate_bps: 4_000_000, effective_relay: false, lan_direct: false };
        let default_plan = pacer_policy_chips().run(&DEFAULT_PACER_COLD_POLICY, hot).unwrap();
        assert_eq!(default_plan.pacer_bps, 6_000_000);
        assert!(!default_plan.policy.bypass);
        // Override: WAN direct gets LAN-style bypass with a 3x multiplier.
        static WAN_BYPASS_RULES: &[PacerPolicyRule] = &[PacerPolicyRule {
            path_class: NetworkPathClass::WanDirect,
            policy: PacerPolicy {
                bypass: true,
                burst_bytes: 64_000.0,
                multiplier: 3.0,
                floor_bps: 1_000_000,
                cap_bps: 50_000_000,
                max_sleep_ms: 3,
            },
        }];
        let cold = PacerColdPolicy { rules: WAN_BYPASS_RULES, ..DEFAULT_PACER_COLD_POLICY };
        let plan = pacer_policy_chips().run(&cold, hot).unwrap();
        assert!(plan.policy.bypass);
        assert_eq!(plan.pacer_bps, 12_000_000);
    }

    #[test]
    fn pacer_policy_rejects_incomplete_cold_table_instead_of_falling_back() {
        static LAN_ONLY_RULES: &[PacerPolicyRule] = &[PACER_POLICY_RULES[2]];
        let cold = PacerColdPolicy { rules: LAN_ONLY_RULES, ..DEFAULT_PACER_COLD_POLICY };
        let hot = PacerHotInput { encoder_bitrate_bps: 1_000_000, effective_relay: true, lan_direct: false };
        assert_eq!(pacer_policy_chips().run(&cold, hot).unwrap_err(), "PACER_POLICY_NO_MATCH");
    }

    #[test]
    fn pacer_plan_matches_every_path_flag_combination() {
        for (relay, lan) in [(false, false), (false, true), (true, false), (true, true)] {
            let plan = resolve_pacer_plan(2_000_000, relay, lan);
            assert_eq!(plan.policy.bypass, !relay && lan);
        }
        assert_eq!(inspect_pacer_chips().graph.id, "webrtc.pacer.policy");
    }

    #[test]
    fn pacer_tracks_low_floors_and_scales_past_old_static_caps() {
        assert_eq!(compute_stream_pacer_bps(500_000, false, false), 1_000_000);
        assert_eq!(compute_stream_pacer_bps(300_000, false, false), 1_000_000);
        assert_eq!(compute_stream_pacer_bps(400_000, true, false), 650_000);
        assert_eq!(compute_stream_pacer_bps(500_000, true, false), 675_000);
        assert_eq!(compute_stream_pacer_bps(60_000_000, false, false), 90_000_000);
        assert_eq!(compute_stream_pacer_bps(60_000_000, true, false), 81_000_000);
    }

    #[test]
    fn pacer_quantum_skips_sub_3ms_sleeps_and_caps_bursts() {
        let rate = 500_000.0; // 4 Mbps in bytes/sec
        assert_eq!(compute_pacer_sleep(100.0, rate, 8), Duration::ZERO);
        // 1,000 byte deficit at 500 KB/s = 2ms (< 3ms quantum) -> no sleep
        assert_eq!(compute_pacer_sleep(-1_000.0, rate, 8), Duration::ZERO);
        // 2,000 byte deficit at 500 KB/s = 4ms -> sleeps 4ms
        assert_eq!(compute_pacer_sleep(-2_000.0, rate, 8), Duration::from_millis(4));
        // 10,000 byte deficit at 500 KB/s = 20ms -> capped to max_sleep_ms (8ms)
        assert_eq!(compute_pacer_sleep(-10_000.0, rate, 8), Duration::from_millis(8));
    }
}
