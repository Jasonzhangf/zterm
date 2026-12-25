//! Thin `Instant` <-> `u64 ms` IO shell around `zterm_network::VideoQosRegister`
//! and the zero-branch `net.qos.tick` gate-level circuit.
use std::time::{Duration, Instant};
use zterm_network::{
    classify_network_path, qos_fsm, tick_video_qos, NetworkPathClass, VideoQosRegister,
    VideoQualityPreference, QOS_FLOOR_BPS,
};

pub(crate) struct VideoQosController {
    reg: VideoQosRegister,
    epoch: Instant,
}

impl VideoQosController {
    pub(crate) const FLOOR_BPS: u32 = QOS_FLOOR_BPS;

    #[cfg(test)]
    fn new(initial_bitrate_bps: u32, initial_fps: u32) -> Self {
        Self::with_route_and_preference(
            initial_bitrate_bps,
            initial_fps,
            false,
            VideoQualityPreference::Balanced,
        )
    }

    pub(crate) fn with_route_and_preference(
        initial_bitrate_bps: u32,
        initial_fps: u32,
        lan_direct: bool,
        preference: VideoQualityPreference,
    ) -> Self {
        Self::with_path_class_and_preference(
            initial_bitrate_bps,
            initial_fps,
            classify_network_path(false, lan_direct),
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
            reg: VideoQosRegister::new(initial_bitrate_bps, initial_fps, path_class, preference),
            epoch: Instant::now() - Duration::from_secs(10),
        }
    }

    pub(crate) fn enable_adaptive_ceiling_probe(&mut self, enabled: bool) {
        self.reg.set_probe_enabled(enabled);
    }

    pub(crate) fn set_high_res_4k(&mut self, high_res_4k: bool) {
        self.reg.set_high_res_4k(high_res_4k);
    }

    pub(crate) fn set_atlas_mode(&mut self, is_atlas: bool) {
        self.reg.set_atlas_mode(is_atlas);
    }

    pub(crate) fn set_lock_full_resolution(&mut self, lock: bool) {
        self.reg.set_lock_full_resolution(lock);
    }

    pub(crate) fn set_path_class(&mut self, path_class: NetworkPathClass) {
        self.reg.path_class = path_class;
    }

    pub(crate) fn is_lan_direct(&self) -> bool {
        self.reg.is_lan_direct()
    }

    pub(crate) fn apply_wan_initial_cap_with_scale(
        &mut self,
        cap_bps: u32,
        cap_fps: u32,
        scale_pct: u32,
    ) {
        self.reg.apply_wan_initial_cap(cap_bps, cap_fps, scale_pct);
    }

    pub(crate) fn current_bitrate_bps(&self) -> u32 {
        self.reg.current_bitrate_bps
    }

    pub(crate) fn current_fps(&self) -> u32 {
        self.reg.current_fps
    }

    pub(crate) fn current_sampling_scale_pct(&self) -> u32 {
        self.reg.sampling_scale_pct
    }

    #[cfg(test)]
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

    pub(crate) fn on_rtcp_sample_with_overflow(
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

    fn apply_rtcp(
        &mut self,
        rows: &[qos_fsm::VideoQosTransitionSpecRow],
        fraction_lost: u8,
        jitter_ms: u32,
        ceiling_bps: u32,
        ceiling_fps: u32,
        now: Instant,
        queue_overflow_recent: bool,
    ) -> Result<Option<(u32, u32, &'static str)>, String> {
        let now_ms = now.saturating_duration_since(self.epoch).as_millis() as u64;
        let out = tick_video_qos(
            rows,
            self.reg,
            fraction_lost,
            jitter_ms,
            ceiling_bps,
            ceiling_fps,
            now_ms,
            queue_overflow_recent,
        )?;
        self.reg = out.next_register;
        Ok(out.delta.map(|d| (d.bitrate_bps, d.fps, d.reason)))
    }
}

#[cfg(test)]
#[path = "qos_controller_qos_tests_test.rs"]
mod qos_tests;
