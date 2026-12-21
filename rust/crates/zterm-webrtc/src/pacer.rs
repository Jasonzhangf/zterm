//! Thin WebRTC `RTPWriter` token-bucket IO shell delegating all pacer policy
//! lookup, rate math, and sleep quantum logic to the standalone `zterm-network` crate.

use pipeline_runtime::ontology::Inspection;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tokio::sync::Mutex;
use webrtc::interceptor::stream_info::StreamInfo;
use webrtc::interceptor::{
    Attributes, Error as InterceptorError, Interceptor, InterceptorBuilder, RTCPReader, RTCPWriter,
    RTPReader, RTPWriter,
};
pub(crate) use zterm_network::pacer_policy::{
    compute_pacer_sleep, compute_stream_pacer_bps, resolve_pacer_policy, PacerPolicy,
};

type InterceptorResult<T> = std::result::Result<T, InterceptorError>;
const DEFAULT_PACER_MAX_MBPS: f64 = 200.0;

pub(crate) fn inspect_pacer_chips() -> Inspection {
    zterm_network::pacer_policy::inspect_pacer_chips()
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
    let max_bps = cached_pacer_max_mbps() * 1_000_000.0;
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
        let policy: PacerPolicy = resolve_pacer_policy(effective_relay, lan_direct);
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
            compute_pacer_sleep(
                bucket.tokens_bytes,
                rate,
                policy.max_sleep_ms,
                policy.min_sleep_ms,
            )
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
    use pipeline_runtime::ontology::CompositeChip;
    use std::time::Duration;
    use zterm_network::pacer_policy::{
        default_pacer_cold_policy, network_pacer_chips, resolve_pacer_plan, PacerColdPolicy,
        PacerHotInput, PacerPolicyRule, PACER_POLICY_RULES,
    };
    use zterm_network::NetworkPathClass;

    #[test]
    fn pacer_policy_row_override_changes_wan_bypass() {
        let hot = PacerHotInput {
            encoder_bitrate_bps: 4_000_000,
            effective_relay: false,
            lan_direct: false,
        };
        let default_plan = network_pacer_chips()
            .run(&default_pacer_cold_policy(), hot)
            .unwrap();
        assert_eq!(default_plan.pacer_bps, 6_000_000);
        assert!(!default_plan.policy.bypass);

        static WAN_BYPASS_RULES: &[PacerPolicyRule] = &[PacerPolicyRule {
            path_class: NetworkPathClass::WanDirect,
            bypass: true,
        }];
        let cold = PacerColdPolicy {
            rules: WAN_BYPASS_RULES,
            ..default_pacer_cold_policy()
        };
        let plan = network_pacer_chips().run(&cold, hot).unwrap();
        assert!(plan.policy.bypass);
    }

    #[test]
    fn pacer_policy_rejects_incomplete_cold_table_instead_of_falling_back() {
        static LAN_ONLY_RULES: &[PacerPolicyRule] = &[PACER_POLICY_RULES[2]];
        let cold = PacerColdPolicy {
            rules: LAN_ONLY_RULES,
            ..default_pacer_cold_policy()
        };
        let hot = PacerHotInput {
            encoder_bitrate_bps: 1_000_000,
            effective_relay: true,
            lan_direct: false,
        };
        assert_eq!(
            network_pacer_chips().run(&cold, hot).unwrap_err(),
            "PACER_POLICY_NO_MATCH"
        );
    }

    #[test]
    fn pacer_plan_matches_every_path_flag_combination() {
        for (relay, lan) in [(false, false), (false, true), (true, false), (true, true)] {
            let plan = resolve_pacer_plan(2_000_000, relay, lan);
            assert_eq!(plan.policy.bypass, !relay && lan);
        }
        assert_eq!(inspect_pacer_chips().graph.id, "net.pacer.policy");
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
        let rate = 500_000.0;
        assert_eq!(compute_pacer_sleep(100.0, rate, 8, 3), Duration::ZERO);
        assert_eq!(compute_pacer_sleep(-1_000.0, rate, 8, 3), Duration::ZERO);
        assert_eq!(compute_pacer_sleep(-2_000.0, rate, 8, 3), Duration::from_millis(4));
        assert_eq!(compute_pacer_sleep(-10_000.0, rate, 8, 3), Duration::from_millis(8));
    }
}
