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
mod qos_tests {
    use super::*;
    use crate::ice::*;
    use crate::pacer::*;
    use crate::session::media_request;
    use std::collections::HashSet;
    use zterm_network::qos_tables::*;
    use zterm_network::resolve_initial_encode_cap;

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
        let before = qos.reg.fsm_memory;
        let mut rows = VIDEO_QOS_TRANSITION_SPEC.to_vec();
        let severe = rows.iter_mut().find(|row| row.op == Some(VideoQosOp::CutSevere)).unwrap();
        severe.op = Some(VideoQosOp::TrimModerate);
        severe.to = qos_fsm::VideoQosState::ModerateTrimmed;
        severe.emit = "changed-by-table";
        let duplicate = *severe;
        rows.push(duplicate);
        assert_eq!(
            qos.apply_rtcp(&rows, 25, 5, 2_000_000, 15, now, false),
            Err("TABLE_RULE_AMBIGUOUS".to_string())
        );
        assert_eq!(
            (
                qos.reg.fsm_memory,
                qos.reg.current_bitrate_bps,
                qos.reg.current_fps
            ),
            (before, 4_000_000, 30)
        );
        rows.pop();
        rows.reverse();
        assert_eq!(
            qos.apply_rtcp(&rows, 25, 5, 4_000_000, 30, now, false),
            Ok(Some((3_400_000, 24, "changed-by-table")))
        );
        assert_eq!(
            qos.reg.fsm_memory.state,
            qos_fsm::VideoQosState::ModerateTrimmed
        );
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
        assert_eq!(qos.current_bitrate_bps(), 4_000_000);
    }

    #[test]
    fn severe_loss_trims_modestly_and_clean_link_ramps_back_up() {
        let mut qos = VideoQosController::new(4_000_000, 30);
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(25, 5, 4_000_000, 30, t0);
        assert_eq!(cut, Some((2_600_000, 24, "severe-loss-cut")));
        // On WAN, brief 13s clean window MUST NOT ramp back up (requires >=15s continuous 0% loss).
        assert_eq!(qos.on_rtcp_sample(0, 5, 4_000_000, 30, t0 + Duration::from_secs(5)), None);
        assert_eq!(qos.on_rtcp_sample(0, 5, 4_000_000, 30, t0 + Duration::from_secs(9)), None);
        assert_eq!(qos.on_rtcp_sample(0, 5, 4_000_000, 30, t0 + Duration::from_secs(13)), None);
        // After 4+ clean ticks AND >=15s continuous 0% loss, gentle recovery unlocks (after ceiling hold).
        let mut now = t0 + Duration::from_secs(17);
        let mut ramped = None;
        for _ in 0..30 {
            if let Some(ev) = qos.on_rtcp_sample(0, 5, 4_000_000, 30, now) {
                ramped = Some(ev);
                break;
            }
            now += Duration::from_secs(5);
        }
        // While learned ceiling stays locked for 45s, first clean ramp after 15s steps FPS 24->30 without pushing bitrate above post-cut ceiling.
        assert!(matches!(ramped, Some((bps, fps, "clean-link-ramp")) if bps == 2_600_000 && fps == 30));
    }

    #[test]
    fn clean_link_recovers_all_the_way_to_ceiling_after_multiple_cuts() {
        let ceiling = 18_700_000;
        let mut qos = VideoQosController::new(ceiling, 30);
        let t0 = Instant::now();
        assert_eq!(qos.on_rtcp_sample(36, 1, ceiling, 30, t0), Some((12_155_000, 24, "severe-loss-cut")));
        assert_eq!(
            qos.on_rtcp_sample(36, 1, ceiling, 30, t0 + Duration::from_millis(2_500)),
            Some((7_900_750, 20, "severe-loss-cut"))
        );
        let mut now = t0 + Duration::from_secs(6);
        for _ in 0..600 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling, 30, now);
            now += Duration::from_secs(10);
        }
        assert_eq!(qos.current_bitrate_bps(), ceiling);
        assert_eq!(qos.reg.current_fps, 30);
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
        assert_eq!(qos.reg.current_fps, 144);
        let cut = qos.on_rtcp_sample(25, 4, ceiling_bps, 144, now);
        assert_eq!(cut, Some((24_500_000, 90, "severe-loss-cut")));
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
        assert_eq!(qos.reg.probed_ceiling_bps, 80_000_000);
        assert_eq!(qos.current_sampling_scale_pct(), 100);

        let cut = qos.on_rtcp_sample(30, 5, initial_bps, 120, now);
        assert!(cut.is_some());
        assert!(qos.reg.probed_ceiling_bps <= 80_000_000);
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
    fn multi_window_atlas_caps_fps_at_60_while_still_probing_bitrate_to_80mbps() {
        let mut atlas_qos = VideoQosController::with_path_class_and_preference(
            2_500_000,
            30,
            NetworkPathClass::LanDirect,
            VideoQualityPreference::Balanced,
        );
        atlas_qos.enable_adaptive_ceiling_probe(true);
        atlas_qos.set_atlas_mode(true);
        let mut now = Instant::now();
        for _ in 0..45 {
            let _ = atlas_qos.on_rtcp_sample(0, 10, 2_500_000, 30, now);
            now += Duration::from_secs(4);
        }
        assert_eq!(atlas_qos.current_bitrate_bps(), 80_000_000);
        assert_eq!(atlas_qos.current_fps(), 60);

        let mut wan_atlas_qos = VideoQosController::with_path_class_and_preference(
            2_500_000,
            30,
            NetworkPathClass::WanDirect,
            VideoQualityPreference::Balanced,
        );
        wan_atlas_qos.enable_adaptive_ceiling_probe(true);
        wan_atlas_qos.set_atlas_mode(true);
        let mut now2 = Instant::now();
        for _ in 0..1000 {
            let _ = wan_atlas_qos.on_rtcp_sample(0, 10, 2_500_000, 30, now2);
            now2 += Duration::from_secs(10);
        }
        assert_eq!(wan_atlas_qos.current_bitrate_bps(), 25_000_000);
        assert_eq!(wan_atlas_qos.current_fps(), 60);
    }

    #[test]
    fn wan_discovery_slow_start_ramps_fast_then_latches_on_early_brake() {
        let mut qos = VideoQosController::with_path_class_and_preference(
            2_500_000,
            30,
            NetworkPathClass::WanDirect,
            VideoQualityPreference::Quality,
        );
        qos.enable_adaptive_ceiling_probe(true);
        let t0 = Instant::now();
        let mut now = t0;
        for _ in 0..16 {
            let _ = qos.on_rtcp_sample(0, 8, 25_000_000, 60, now);
            now += Duration::from_secs(1);
        }
        let discovered = qos.current_bitrate_bps();
        assert!(
            discovered >= 6_000_000,
            "expected WAN discovery slow-start to climb rapidly in 15s, got {discovered}"
        );
        // First 1% loss triggers early brake and latches learned ceiling immediately.
        let _ = qos.on_rtcp_sample(3, 12, 25_000_000, 60, now);
        assert!(qos.reg.learned_ceiling().is_some());
        let latched = qos.current_bitrate_bps();
        assert!(latched <= discovered);
    }

    #[test]
    fn vfr_jitter_with_zero_loss_still_probes_bitrate_and_fps_upward() {
        // LAN ignores 80ms VFR jitter (< 250ms gate) and probes all the way to 80 Mbps / 120 fps.
        let mut lan_qos = VideoQosController::with_path_class_and_preference(
            4_000_000,
            30,
            NetworkPathClass::LanDirect,
            VideoQualityPreference::Quality,
        );
        lan_qos.enable_adaptive_ceiling_probe(true);
        let mut now = Instant::now();
        for _ in 0..45 {
            let _ = lan_qos.on_rtcp_sample(0, 80, 4_000_000, 30, now);
            now += Duration::from_secs(4);
        }
        assert_eq!(lan_qos.current_bitrate_bps(), 80_000_000);
        assert_eq!(lan_qos.current_fps(), 120);

        // Non-LAN holds steady under 80ms jitter (>= 25ms gate),
        // invests minute-scale clean probes into bitrate at 30 fps until quality saturation,
        // and only then unlocks 45 -> 60 fps Plus while letting bitrate climb past the old caps.
        for (path_class, expected_min_bps, expected_fps, ticks) in [
            (NetworkPathClass::WanDirect, 12_000_000, 60, 1200),
            (NetworkPathClass::Relay, 8_000_000, 60, 1200),
        ] {
            let mut qos = VideoQosController::with_path_class_and_preference(
                4_000_000,
                30,
                path_class,
                VideoQualityPreference::Quality,
            );
            qos.enable_adaptive_ceiling_probe(true);
            let mut t = Instant::now();
            for _ in 0..10 {
                let _ = qos.on_rtcp_sample(0, 80, 4_000_000, 30, t);
                t += Duration::from_secs(4);
            }
            assert_eq!(qos.current_bitrate_bps(), 4_000_000, "high jitter must hold path={path_class:?}");
            // At 30 fps below saturation (8 Mbps non-4K Quality), FPS stays at 30 while bitrate climbs.
            let mut saw_bitrate_climb_at_30 = false;
            for _ in 0..ticks {
                let _ = qos.on_rtcp_sample(0, 15, 4_000_000, 30, t);
                if qos.current_bitrate_bps() > 4_000_000 && qos.current_bitrate_bps() < 8_000_000 {
                    assert_eq!(qos.current_fps(), 30, "must hold 30fps sweet-spot before quality saturation path={path_class:?}");
                    saw_bitrate_climb_at_30 = true;
                }
                t += Duration::from_secs(5);
            }
            assert!(saw_bitrate_climb_at_30, "expected bitrate climb at 30fps path={path_class:?}");
            assert!(qos.current_bitrate_bps() >= expected_min_bps, "path={path_class:?} bps={}", qos.current_bitrate_bps());
            assert_eq!(qos.current_fps(), expected_fps, "path={path_class:?}");
        }
    }

    #[test]
    fn wan_early_brake_locks_ceiling_on_low_loss_and_moderate_jitter() {
        let mut qos = VideoQosController::with_path_class_and_preference(
            6_000_000,
            30,
            NetworkPathClass::WanDirect,
            VideoQualityPreference::Balanced,
        );
        qos.enable_adaptive_ceiling_probe(true);
        let t0 = Instant::now();
        // 1-2% loss (fraction_lost=5 -> 1%) locks learned ceiling without cutting or ramping.
        assert_eq!(qos.on_rtcp_sample(5, 10, 10_000_000, 30, t0), None);
        assert_eq!(qos.reg.learned_ceiling(), Some(6_000_000));
        // Moderate jitter (60ms in 55..=90ms, 0% loss) refreshes the early brake lock.
        assert_eq!(qos.on_rtcp_sample(0, 60, 10_000_000, 30, t0 + Duration::from_secs(4)), None);
        assert_eq!(qos.reg.learned_ceiling(), Some(6_000_000));
        // Even clean low-jitter right after stays capped at 6 Mbps during the 35s hold window.
        assert_eq!(qos.on_rtcp_sample(0, 10, 10_000_000, 30, t0 + Duration::from_secs(12)), None);
        assert_eq!(qos.current_bitrate_bps(), 6_000_000);
        // Jitter <= 50ms with 0% loss must NOT trigger early brake on a fresh controller.
        let mut clean_qos = VideoQosController::with_path_class_and_preference(
            6_000_000,
            30,
            NetworkPathClass::WanDirect,
            VideoQualityPreference::Balanced,
        );
        clean_qos.enable_adaptive_ceiling_probe(true);
        assert_eq!(clean_qos.on_rtcp_sample(0, 35, 10_000_000, 30, t0), None);
        assert_eq!(clean_qos.reg.learned_ceiling(), None);
    }

    #[test]
    fn wan_congestion_sheds_plus_fps_before_cutting_below_30fps_sweet_spot() {
        let mut qos = VideoQosController::with_path_class_and_preference(
            12_000_000,
            60,
            NetworkPathClass::WanDirect,
            VideoQualityPreference::Balanced,
        );
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(30, 60, 12_000_000, 60, t0);
        assert_eq!(cut, Some((12_000_000, 45, "severe-loss-cut")));
        let cut2 = qos.on_rtcp_sample(30, 60, 12_000_000, 60, t0 + Duration::from_secs(3));
        assert_eq!(cut2, Some((12_000_000, 30, "severe-loss-cut")));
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
        assert_eq!(qos.reg.probed_ceiling_bps, 0, "bitrate ceiling stays unprobed below 60fps");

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
        assert_eq!(srflx.1, 0);
        assert!(srflx.0.contains(" 1960000000 120.229.5.169 "));

        let ts = prioritize_and_classify_ice_candidate(
            "candidate:3 1 udp 2122260223 100.86.84.63 52272 typ host",
            &prefixes,
            false,
        );
        assert_eq!(ts.1, 600);
        assert!(ts.0.contains(" 1850000000 100.86.84.63 "));

        let ts_wan = prioritize_and_classify_ice_candidate(
            "candidate:3 1 udp 2122260223 100.86.84.63 52272 typ host",
            &HashSet::new(),
            false,
        );
        assert_eq!(ts_wan.1, 600);
        assert!(ts_wan.0.contains(" 1850000000 100.86.84.63 "));

        let relay = prioritize_and_classify_ice_candidate(
            "candidate:4 1 udp 41885439 159.75.134.56 3478 typ relay",
            &prefixes,
            false,
        );
        assert_eq!(relay.1, 1500);
        assert!(srflx.1 == 0 && ts.1 == 600 && relay.1 == 1500);

        assert!(is_lan_direct_pair_str("(local) udp host 192.168.99.120:62129 <-> (remote) udp host 192.168.99.214:53624"));
        assert!(!is_lan_direct_pair_str("(local) udp host 100.75.122.121:62127 <-> (remote) udp host 100.86.84.63:52272"));
        assert!(!is_lan_direct_pair_str("(local) udp host 192.168.99.120:62129 <-> (remote) udp relay 159.75.134.56:3478"));
        assert!(is_relay_pair_str("(local) udp host 192.168.0.3:63153 <-> (remote) udp relay 159.75.134.56:49179"));
        assert!(!is_relay_pair_str("(local) udp host 100.66.1.82:50000 <-> (remote) udp host 100.86.84.63:52272"));
    }

    #[test]
    fn non_lan_pacer_respects_qos_cuts_instead_of_blasting_12mbps() {
        let pacer_cfg = zterm_network::active_network_policy().profile.pacer;
        let wan_policy = resolve_pacer_policy(false, false);
        assert!(!wan_policy.bypass);
        assert_eq!(wan_policy.burst_bytes, pacer_cfg.wan_direct_burst_bytes as f64);
        assert_eq!(wan_policy.floor_bps, pacer_cfg.wan_direct_floor_bps);

        let lan_policy = resolve_pacer_policy(false, true);
        assert!(lan_policy.bypass);
        assert_eq!(lan_policy.burst_bytes, pacer_cfg.lan_direct_burst_bytes as f64);
        assert_eq!(lan_policy.cap_bps, pacer_cfg.lan_direct_cap_bps);
        assert_eq!(lan_policy.max_sleep_ms, pacer_cfg.lan_direct_max_sleep_ms);

        let relay_policy = resolve_pacer_policy(true, true);
        assert!(!relay_policy.bypass);
        assert_eq!(relay_policy.burst_bytes, pacer_cfg.relay_burst_bytes as f64);
        assert_eq!(relay_policy.floor_bps, pacer_cfg.relay_floor_bps);
        assert_eq!(relay_policy.cap_bps, pacer_cfg.relay_cap_bps);

        // Dynamic anti-burst pacing: WAN floor 4 Mbps (1.75x, uncapped up to 200 Mbps),
        // Relay floor 650 kbps (1.15x, uncapped up to 200 Mbps).
        assert_eq!(compute_stream_pacer_bps(1_200_000, false, false), 4_000_000);
        assert_eq!(compute_stream_pacer_bps(2_500_000, false, false), 4_375_000);
        assert_eq!(compute_stream_pacer_bps(4_000_000, false, false), 7_000_000);
        assert_eq!(compute_stream_pacer_bps(1_200_000, true, false), 1_380_000);
        assert_eq!(compute_stream_pacer_bps(500_000, true, false), 650_000);
        assert_eq!(compute_stream_pacer_bps(300_000, true, false), 650_000);
        assert_eq!(compute_stream_pacer_bps(3_000_000, true, false), 3_450_000);
        assert!(compute_stream_pacer_bps(20_000_000, false, true) >= 36_000_000);
    }

    #[test]
    fn wan_initial_encode_cap_rules_clamp_non_lan_and_preserve_lan() {
        assert_eq!(
            resolve_initial_encode_cap(true, false, false, false, VideoQualityPreference::Smooth),
            Some((1_000_000, 20, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(true, false, true, false, VideoQualityPreference::Balanced),
            Some((1_500_000, 24, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(true, false, true, false, VideoQualityPreference::Quality),
            Some((1_500_000, 24, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, false, false, VideoQualityPreference::Balanced),
            Some((2_500_000, 30, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, true, false, VideoQualityPreference::Balanced),
            Some((2_500_000, 30, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, true, false, VideoQualityPreference::Quality),
            Some((2_500_000, 30, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, false, false, VideoQualityPreference::Quality),
            Some((2_500_000, 30, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, true, false, VideoQualityPreference::Smooth),
            Some((2_000_000, 30, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, false, false, VideoQualityPreference::Smooth),
            Some((2_000_000, 30, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, true, true, VideoQualityPreference::Smooth),
            Some((2_000_000, 60, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, false, true, VideoQualityPreference::Balanced),
            Some((2_500_000, 60, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, false, true, true, VideoQualityPreference::Quality),
            Some((2_500_000, 60, 100))
        );
        assert_eq!(
            resolve_initial_encode_cap(false, true, true, false, VideoQualityPreference::Quality),
            None
        );
        assert_eq!(
            resolve_initial_encode_cap(false, true, true, true, VideoQualityPreference::Quality),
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
        // Smooth WAN cuts aggressively (65% per severe >=50% tick) all the way down to 500 kbps floor.
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0), Some((5_600_000, 30, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_secs(1)), None);
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(2_500)), Some((1_960_000, 20, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(5_000)), Some((686_000, 10, "severe-loss-cut")));
        assert_eq!(smooth_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(7_500)), Some((500_000, 10, "severe-loss-cut")));
        assert_eq!(smooth_qos.current_bitrate_bps(), 500_000);

        // Balanced WAN preserves full resolution (100%) and lowers FPS + bitrate down to 800 kbps floor.
        let mut bal_qos = VideoQosController::new(16_000_000, 60);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0), Some((5_600_000, 30, "severe-loss-cut")));
        assert_eq!(bal_qos.current_sampling_scale_pct(), 100);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(2_500)), Some((1_960_000, 20, "severe-loss-cut")));
        assert_eq!(bal_qos.current_sampling_scale_pct(), 100);
        assert_eq!(bal_qos.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(5_000)), Some((800_000, 10, "severe-loss-cut")));
        assert_eq!(bal_qos.current_bitrate_bps(), 800_000);
        assert_eq!(bal_qos.current_sampling_scale_pct(), 100);

        // Fullscreen display locks resolution at 100% even in Smooth mode under severe loss.
        let mut fs_smooth = VideoQosController::with_route_and_preference(
            16_000_000,
            60,
            false,
            VideoQualityPreference::Smooth,
        );
        fs_smooth.set_lock_full_resolution(true);
        for i in 0..5 {
            let _ = fs_smooth.on_rtcp_sample(230, 500, 16_000_000, 60, t0 + Duration::from_millis(i * 2_500));
            assert_eq!(fs_smooth.current_sampling_scale_pct(), 100);
        }
        assert_eq!(fs_smooth.current_fps(), 10);
        assert_eq!(fs_smooth.current_bitrate_bps(), 500_000);
    }

    #[test]
    fn degrades_fps_down_to_15_then_sampling_and_quality_down_to_10fps_and_recovers_in_reverse() {
        let ceiling_bps = 4_000_000;
        // Only non-locked Smooth downscales sampling resolution, strictly at the final stage
        // (after BOTH FPS == 10 and bitrate == 500 kbps) in gentle 10% gradient steps.
        let mut qos = VideoQosController::with_route_and_preference(
            ceiling_bps,
            30,
            false,
            VideoQualityPreference::Smooth,
        );
        let mut t = Instant::now();

        let feed_severe = |qos: &mut VideoQosController, t: &mut Instant| {
            let out = qos.on_rtcp_sample(200, 100, ceiling_bps, 30, *t);
            *t += Duration::from_secs(5);
            out
        };

        // Drive FPS and bitrate down to their floors; resolution MUST stay at 100% until BOTH hit floor.
        while qos.current_fps() > 10 || qos.current_bitrate_bps() > VideoQosController::FLOOR_BPS {
            let _ = feed_severe(&mut qos, &mut t);
            assert_eq!(qos.current_sampling_scale_pct(), 100);
        }
        assert_eq!(qos.current_fps(), 10);
        assert_eq!(qos.current_bitrate_bps(), VideoQosController::FLOOR_BPS);
        assert_eq!(qos.current_sampling_scale_pct(), 100);

        // Final stage: gentle 10% gradient downscale 100 -> 90 -> 80 -> 70 -> 60 -> 50.
        for expected in [90, 80, 70, 60, 50] {
            assert!(feed_severe(&mut qos, &mut t).is_some());
            assert_eq!(qos.current_sampling_scale_pct(), expected);
        }
        assert_eq!(feed_severe(&mut qos, &mut t), None);
        assert_eq!(qos.current_sampling_scale_pct(), 50);

        // Recovery reverse order: first clean ramp lifts bitrate off floor (holding 50%),
        // then sampling climbs 50 -> 60 -> 70 -> 80 -> 90 -> 100 one rung per clean ramp,
        // without getting trapped when the stream has a 15fps cap.
        let mut lifted = false;
        for _ in 0..40 {
            if let Some((bps, _, _)) = qos.on_rtcp_sample(0, 5, ceiling_bps, 15, t) {
                if bps > VideoQosController::FLOOR_BPS {
                    assert_eq!(qos.current_sampling_scale_pct(), 50);
                    lifted = true;
                    t += Duration::from_secs(6);
                    break;
                }
            }
            t += Duration::from_secs(6);
        }
        assert!(lifted, "expected first clean ramp after 90s hold to lift bitrate off floor while holding 50%");
        for expected in [60, 70, 80, 90, 100] {
            let mut stepped = false;
            for _ in 0..40 {
                let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 15, t);
                t += Duration::from_secs(6);
                if qos.current_sampling_scale_pct() == expected {
                    stepped = true;
                    break;
                }
            }
            assert!(stepped, "expected gradual step-up to {expected}%, got {}%", qos.current_sampling_scale_pct());
        }
        assert_eq!(qos.current_sampling_scale_pct(), 100);
        // After sampling returns to 100%, the next clean ramps restore FPS up to the 15fps cap.
        for _ in 0..40 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 15, t);
            t += Duration::from_secs(6);
            if qos.current_fps() == 15 {
                break;
            }
        }
        assert_eq!(qos.current_fps(), 15);

        for _ in 0..300 {
            let _ = qos.on_rtcp_sample(0, 5, ceiling_bps, 30, t);
            t += Duration::from_secs(10);
        }
        assert_eq!(qos.current_sampling_scale_pct(), 100);
        assert_eq!(qos.reg.current_fps, 30);
        assert_eq!(qos.current_bitrate_bps(), ceiling_bps);
    }

    #[test]
    fn severe_cut_learns_soft_ceiling_and_relaxes_after_clean_window() {
        let mut qos = VideoQosController::new(10_000_000, 30);
        let t0 = Instant::now();
        let cut = qos.on_rtcp_sample(230, 200, 10_000_000, 30, t0);
        assert_eq!(cut, Some((3_500_000, 20, "severe-loss-cut")));
        assert_eq!(qos.reg.learned_ceiling(), Some(3_500_000));

        // During the 90s WanDirect hold window, ramping is capped at the post-cut learned ceiling (3.5 Mbps).
        let now = t0 + Duration::from_secs(4);
        assert_eq!(qos.on_rtcp_sample(0, 10, 10_000_000, 30, now), None);
        assert!(qos.current_bitrate_bps() <= 3_500_000);

        // Once 90s continuous clean low-jitter elapses on WanDirect, learned ceiling relaxes gently (+5% + 50kbps).
        let mut relaxed = None;
        for step in 0..40_u64 {
            let sec = 4 + step * 5;
            if let Some(ev) = qos.on_rtcp_sample(0, 10, 10_000_000, 30, t0 + Duration::from_secs(sec)) {
                if ev.0 > 3_500_000 {
                    relaxed = Some(ev);
                    break;
                }
            }
        }
        assert!(matches!(relaxed, Some((bps, fps, "clean-link-ramp")) if bps > 3_500_000 && bps <= 4_500_000 && fps >= 20));

        // Relay stays more conservative: holds longer and waits longer between ramps than WanDirect.
        let lan_p = resolve_qos_route_preference_policy(NetworkPathClass::LanDirect, VideoQualityPreference::Balanced);
        let wan_p = resolve_qos_route_preference_policy(NetworkPathClass::WanDirect, VideoQualityPreference::Balanced);
        let relay_p = resolve_qos_route_preference_policy(NetworkPathClass::Relay, VideoQualityPreference::Balanced);
        assert!(lan_p.learned_ceiling_hold_secs < wan_p.learned_ceiling_hold_secs);
        assert!(wan_p.learned_ceiling_hold_secs < relay_p.learned_ceiling_hold_secs);
        assert!(lan_p.post_cut_clean_secs < wan_p.post_cut_clean_secs);
        assert!(wan_p.post_cut_clean_secs < relay_p.post_cut_clean_secs);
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
        // Sustained minute-scale clean low-jitter ticks recover smoothly back to 100% sampling + ceiling.
        let mut t = t0 + Duration::from_secs(6);
        for _ in 0..400 {
            let _ = wan_qos.on_rtcp_sample(0, 10, 3_000_000, 30, t);
            t += Duration::from_secs(10);
        }
        assert_eq!(wan_qos.current_sampling_scale_pct(), 100);
        assert_eq!(wan_qos.current_fps(), 30);
        assert_eq!(wan_qos.current_bitrate_bps(), 3_000_000);
    }

    #[test]
    fn lan_quality_never_downscales_and_wan_leads_unprioritized_shared_encoder() {
        // Verify Mode::Unique exhaustiveness over all 32 boolean tuples.
        for exclusive in [false, true] {
            for is_lan in [false, true] {
                for has_lan in [false, true] {
                    for has_wan in [false, true] {
                        for explicit_lan in [false, true] {
                            let res = appsdk_table_engine::decide(
                                SUBSCRIBER_QOS_APPLY_RULES,
                                appsdk_table_engine::Mode::Unique,
                                |row| {
                                    row.exclusive_encoder.is_none_or(|v| v == exclusive)
                                        && row.is_lan_direct.is_none_or(|v| v == is_lan)
                                        && row.has_lan_subscriber.is_none_or(|v| v == has_lan)
                                        && row.has_wan_subscriber.is_none_or(|v| v == has_wan)
                                        && row.explicit_lan_primary.is_none_or(|v| v == explicit_lan)
                                },
                                |row| Ok(row.mode),
                            );
                            assert!(res.is_ok(), "non-unique rule for ({exclusive}, {is_lan}, {has_lan}, {has_wan}, {explicit_lan})");
                        }
                    }
                }
            }
        }
        // Exclusive encoder always adjusts encoder and pacer.
        assert_eq!(
            resolve_subscriber_qos_apply_mode(true, false, false, false, false),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        // Shared LAN-only (no WAN subscriber) adjusts encoder freely.
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, true, true, false, false),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        // Shared LAN+WAN without explicit LAN primary: LAN yields, WAN controls shared encoder.
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, true, true, true, false),
            SubscriberQosApplyMode::MatchSharedEncoderPacerOnly
        );
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, true, true, false),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        // Shared LAN+WAN with explicit LAN primary: LAN leads, WAN matches pacer only.
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, true, true, true, true),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, true, true, true),
            SubscriberQosApplyMode::MatchSharedEncoderPacerOnly
        );
        // Shared WAN-only adjusts encoder freely.
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, false, true, false),
            SubscriberQosApplyMode::AdjustEncoderAndPacer
        );
        assert_eq!(
            resolve_subscriber_qos_apply_mode(false, false, false, true, true),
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
        // Not at final stage yet (bitrate > floor and fps > floor): resolution stays at 100%.
        assert_eq!(smooth_wan.current_sampling_scale_pct(), 100);

        let mut qos = VideoQosController::new(10_000_000, 30);
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(80, 10, 10_000_000, 30, t0, false),
            Some((5_000_000, 20, "severe-loss-cut"))
        );
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(80, 10, 10_000_000, 30, t0 + Duration::from_millis(400), false),
            None
        );
        assert_eq!(
            qos.on_rtcp_sample_with_overflow(0, 300, 10_000_000, 30, t0 + Duration::from_secs(5), false),
            None
        );
        // Sender queue overflow without RTCP packet loss holds steady (suppresses ramp)
        // instead of triggering a self-inflicted bitrate/FPS cut spiral.
        let mut ov_qos = VideoQosController::new(10_000_000, 30);
        assert_eq!(
            ov_qos.on_rtcp_sample_with_overflow(0, 5, 10_000_000, 30, t0, true),
            None
        );
        assert_eq!(
            ov_qos.on_rtcp_sample_with_overflow(0, 5, 10_000_000, 30, t0 + Duration::from_secs(1), true),
            None
        );
        assert_eq!(
            ov_qos.on_rtcp_sample_with_overflow(0, 5, 10_000_000, 30, t0 + Duration::from_secs(4), true),
            None
        );
        assert_eq!(ov_qos.current_bitrate_bps(), 10_000_000);
        assert_eq!(ov_qos.current_fps(), 30);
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
        assert_eq!(qos.current_sampling_scale_pct(), 100);
        assert_eq!(qos.reg.current_fps, 20);

        // Wait for minute-scale clean stability (WAN requires >=6 ticks and >=30s continuous 0% loss, plus 90s ceiling hold).
        assert_eq!(qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(4)), None);
        assert_eq!(qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(8)), None);
        assert_eq!(qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(12)), None);
        assert_eq!(qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(16)), None);
        let mut ramp = None;
        for step in 1..=25_u64 {
            if let Some(ev) = qos.on_rtcp_sample(0, 15, 1_500_000, 24, t0 + Duration::from_secs(16 + step * 5)) {
                ramp = Some(ev);
                break;
            }
        }
        assert!(matches!(ramp, Some((_, 24, "clean-link-ramp"))));
        assert_eq!(qos.current_sampling_scale_pct(), 100);
    }

    #[test]
    fn non_lan_holds_steady_on_elevated_jitter_and_relaxes_floor_when_truly_clean() {
        let t0 = Instant::now();
        let mut wan = VideoQosController::with_path_class_and_preference(
            1_500_000,
            24,
            NetworkPathClass::WanDirect,
            VideoQualityPreference::Balanced,
        );
        let cut = wan.on_rtcp_sample(25, 10, 4_000_000, 30, t0);
        assert!(cut.is_some());
        let after_cut = wan.current_bitrate_bps();

        // Elevated jitter (60ms >= 25ms WAN gate) MUST hold steady to avoid overshooting into packet loss.
        assert_eq!(wan.on_rtcp_sample(0, 60, 4_000_000, 30, t0 + Duration::from_secs(20)), None);
        assert_eq!(wan.on_rtcp_sample(0, 60, 4_000_000, 30, t0 + Duration::from_secs(24)), None);
        assert_eq!(wan.current_bitrate_bps(), after_cut);

        // Once link stays clean with low jitter (15ms < 25ms) for full 90s hold window, learned ceiling relaxes gently upward.
        let mut progressed = false;
        for step in 1..=40_u64 {
            if let Some((bps, _fps, "clean-link-ramp")) =
                wan.on_rtcp_sample(0, 15, 4_000_000, 30, t0 + Duration::from_secs(24 + step * 5))
            {
                if bps > after_cut {
                    progressed = true;
                    break;
                }
            }
        }
        assert!(progressed, "expected clean low-jitter WAN link to climb above post-cut floor after 90s hold");

        // LAN ignores VFR-style 60ms jitter (< 250ms LAN gate) and ramps immediately.
        let mut lan = VideoQosController::with_path_class_and_preference(
            20_000_000,
            60,
            NetworkPathClass::LanDirect,
            VideoQualityPreference::Balanced,
        );
        let lan_cut = lan.on_rtcp_sample(25, 10, 40_000_000, 60, t0);
        assert!(lan_cut.is_some());
        let lan_ramp = lan.on_rtcp_sample(0, 60, 40_000_000, 60, t0 + Duration::from_secs(5));
        assert!(matches!(lan_ramp, Some((_, _, "clean-link-ramp"))));
    }

    #[test]
    fn recovery_stage_table_covers_full_cartesian_space() {
        for lan_direct in [false, true] {
            for below_full in [false, true] {
                for at_floor in [false, true] {
                    let stage = resolve_qos_recovery_stage(lan_direct, below_full, at_floor);
                    let expected = if lan_direct || !below_full {
                        QosRecoverOp::StepUpFpsAndRampBitrate
                    } else if at_floor {
                        QosRecoverOp::RampBitrateOnly
                    } else {
                        QosRecoverOp::StepUpSamplingAndRampBitrate
                    };
                    assert_eq!(stage.op, expected);
                }
            }
        }
    }

    #[test]
    fn pli_recovery_escalation_table_steps_down_to_compact_idr_after_repeats() {
        // LAN direct: replay cached IDR once, then force normal keyframe (no bitrate crush).
        let lan1 = resolve_pli_recovery_plan(1, true, Some(650_000));
        assert_eq!(lan1.cooldown_ms, 900);
        assert_eq!(lan1.action, PliRecoveryAction::ReplayCachedIdr);

        let lan2 = resolve_pli_recovery_plan(2, true, Some(650_000));
        assert_eq!(lan2.cooldown_ms, 900);
        assert_eq!(lan2.action, PliRecoveryAction::ForceNormalKeyframe);

        // Non-LAN: replay cached IDR on PLI #1 when within the non-LAN replay ceiling (180 KB).
        let wan1_small = resolve_pli_recovery_plan(1, false, Some(150_000));
        assert_eq!(wan1_small.cooldown_ms, 900);
        assert_eq!(wan1_small.action, PliRecoveryAction::ReplayCachedIdr);

        let wan1_large = resolve_pli_recovery_plan(1, false, Some(220_000));
        assert_eq!(wan1_large.cooldown_ms, 1200);
        assert_eq!(
            wan1_large.action,
            PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 75 }
        );

        let wan2 = resolve_pli_recovery_plan(2, false, Some(30_000));
        assert_eq!(wan2.cooldown_ms, 1200);
        assert_eq!(
            wan2.action,
            PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 75 }
        );

        let wan3 = resolve_pli_recovery_plan(3, false, Some(30_000));
        assert_eq!(wan3.cooldown_ms, 2000);
        assert_eq!(
            wan3.action,
            PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 50 }
        );

        let wan4 = resolve_pli_recovery_plan(4, false, Some(30_000));
        assert_eq!(wan4.cooldown_ms, 2500);
        assert_eq!(
            wan4.action,
            PliRecoveryAction::ForceCompactRecoveryKeyframe { bitrate_pct: 30 }
        );
    }

    #[test]
    fn resolution_lock_protects_fullscreen_and_compact_windows() {
        assert!(should_lock_full_resolution(true, 3840 * 2160, false));
        assert!(should_lock_full_resolution(true, 1800 * 1000, true));
        assert!(should_lock_full_resolution(false, 1800 * 1000, true));
        assert!(should_lock_full_resolution(false, 900 * 1000, false));
        assert!(!should_lock_full_resolution(false, 1800 * 1000, false));
        assert!(!should_lock_full_resolution(false, 2560 * 1440, false));
    }

    #[test]
    fn startup_rate_resolution_degrade_and_gradient_tables_are_complete_and_strict() {
        for path_class in [NetworkPathClass::Relay, NetworkPathClass::WanDirect, NetworkPathClass::LanDirect] {
            for pref in [VideoQualityPreference::Smooth, VideoQualityPreference::Balanced, VideoQualityPreference::Quality] {
                for high_fps in [false, true] {
                    let res = appsdk_table_engine::decide(
                        STREAM_STARTUP_RATE_RULES,
                        appsdk_table_engine::Mode::Unique,
                        |row| {
                            row.path_class == path_class
                                && row.preference.is_none_or(|v| v == pref)
                                && row.high_fps.is_none_or(|v| v == high_fps)
                        },
                        |row| Ok((row.bitrate_bps, row.fps)),
                    );
                    assert!(res.is_ok(), "non-unique startup rate rule for ({path_class:?}, {pref:?}, {high_fps})");
                }
            }
        }
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::Relay, VideoQualityPreference::Smooth, false), (1_000_000, 20));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::Relay, VideoQualityPreference::Balanced, false), (1_500_000, 24));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::Relay, VideoQualityPreference::Quality, false), (1_500_000, 24));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::WanDirect, VideoQualityPreference::Smooth, false), (2_000_000, 30));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::WanDirect, VideoQualityPreference::Balanced, false), (2_500_000, 30));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::WanDirect, VideoQualityPreference::Quality, false), (2_500_000, 30));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::WanDirect, VideoQualityPreference::Balanced, true), (2_500_000, 60));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::LanDirect, VideoQualityPreference::Balanced, false), (12_000_000, 60));
        assert_eq!(resolve_stream_startup_rate(NetworkPathClass::LanDirect, VideoQualityPreference::Quality, true), (16_000_000, 60));

        assert_eq!(
            resolve_resolution_degrade_action(true, VideoQualityPreference::Smooth, false, true, true),
            ResolutionDegradeAction::KeepFull100
        );
        assert_eq!(
            resolve_resolution_degrade_action(false, VideoQualityPreference::Smooth, true, true, true),
            ResolutionDegradeAction::KeepFull100
        );
        assert_eq!(
            resolve_resolution_degrade_action(false, VideoQualityPreference::Quality, false, true, true),
            ResolutionDegradeAction::KeepFull100
        );
        assert_eq!(
            resolve_resolution_degrade_action(false, VideoQualityPreference::Balanced, false, true, true),
            ResolutionDegradeAction::KeepFull100
        );
        assert_eq!(
            resolve_resolution_degrade_action(false, VideoQualityPreference::Smooth, false, false, true),
            ResolutionDegradeAction::HoldCurrent
        );
        assert_eq!(
            resolve_resolution_degrade_action(false, VideoQualityPreference::Smooth, false, true, true),
            ResolutionDegradeAction::StepDownOneGradient
        );
        assert_eq!(
            resolve_resolution_degrade_action(false, VideoQualityPreference::Smooth, false, true, false),
            ResolutionDegradeAction::HoldCurrent
        );

        assert_eq!(resolve_sampling_gradient_step(100, SamplingGradientDirection::StepDown, 50), 90);
        assert_eq!(resolve_sampling_gradient_step(90, SamplingGradientDirection::StepDown, 50), 80);
        assert_eq!(resolve_sampling_gradient_step(80, SamplingGradientDirection::StepDown, 50), 70);
        assert_eq!(resolve_sampling_gradient_step(70, SamplingGradientDirection::StepDown, 50), 60);
        assert_eq!(resolve_sampling_gradient_step(60, SamplingGradientDirection::StepDown, 50), 50);
        assert_eq!(resolve_sampling_gradient_step(50, SamplingGradientDirection::StepDown, 50), 50);
        assert_eq!(resolve_sampling_gradient_step(50, SamplingGradientDirection::StepUp, 50), 60);
        assert_eq!(resolve_sampling_gradient_step(60, SamplingGradientDirection::StepUp, 50), 70);
        assert_eq!(resolve_sampling_gradient_step(70, SamplingGradientDirection::StepUp, 50), 80);
        assert_eq!(resolve_sampling_gradient_step(80, SamplingGradientDirection::StepUp, 50), 90);
        assert_eq!(resolve_sampling_gradient_step(90, SamplingGradientDirection::StepUp, 50), 100);
        assert_eq!(resolve_sampling_gradient_step(100, SamplingGradientDirection::StepUp, 50), 100);
    }

    #[test]
    fn extreme_loss_cuts_hard_and_anchors_ceiling_to_post_cut_rate() {
        let now = Instant::now();
        let mut qos = VideoQosController::with_route_and_preference(
            22_000_000,
            30,
            false,
            VideoQualityPreference::Balanced,
        );
        // 84% loss (fraction_lost = 214/255) on 22 Mbps self-inflicted oversending:
        let res = qos
            .on_rtcp_sample(214, 10, 33_000_000, 60, now + Duration::from_secs(4))
            .expect("extreme loss must cut immediately");
        assert!(res.0 <= 7_700_000, "expected >=65% cut from 22M, got {}", res.0);
        // Must NOT poison learned_ceiling_bps with 80% * 22M = 17.6M!
        assert!(
            qos.reg.learned_ceiling().expect("ceiling locked") <= res.0,
            "learned ceiling {:?} exceeded post-cut rate {}",
            qos.reg.learned_ceiling(),
            res.0
        );
    }

    #[test]
    fn wan_and_relay_require_minute_scale_clean_window_and_reset_on_any_loss() {
        let t0 = Instant::now();
        let mut qos = VideoQosController::with_path_class_and_preference(
            1_200_000,
            24,
            NetworkPathClass::Relay,
            VideoQualityPreference::Balanced,
        );
        // Severe cut starts the post-cut clock.
        assert!(qos.on_rtcp_sample(150, 10, 10_000_000, 60, t0).is_some());
        let cut_bps = qos.current_bitrate_bps();
        // Brief 12s clean window (4 clean samples) MUST NOT ramp on Relay (requires 45s continuous 0% loss).
        for step in 1..=4 {
            assert_eq!(
                qos.on_rtcp_sample(0, 5, 10_000_000, 60, t0 + Duration::from_secs(step * 3)),
                None
            );
        }
        // Advance to 40s continuous clean — still below 45s post_cut_clean_secs.
        assert_eq!(
            qos.on_rtcp_sample(0, 5, 10_000_000, 60, t0 + Duration::from_secs(40)),
            None
        );
        // Inject 1% loss at 42s -> resets clean_zero_loss_since to None.
        assert_eq!(
            qos.on_rtcp_sample(3, 5, 10_000_000, 60, t0 + Duration::from_secs(42)),
            None
        );
        // Even at 50s (only 8s since 1% loss), Relay MUST NOT ramp.
        assert_eq!(
            qos.on_rtcp_sample(0, 5, 10_000_000, 60, t0 + Duration::from_secs(50)),
            None
        );
        assert_eq!(qos.current_bitrate_bps(), cut_bps);
        // Feed 8+ clean samples spanning >= 45s continuous clean since 50s -> gentle +5% micro-step.
        let mut ramped = None;
        for step in 1..=10 {
            if let Some(ev) = qos.on_rtcp_sample(0, 5, 10_000_000, 60, t0 + Duration::from_secs(50 + step * 5)) {
                ramped = Some(ev);
                break;
            }
        }
        assert!(ramped.is_some(), "Relay should ramp gently after 45s continuous 0% loss");
        // Verify gentle ceiling lock: still <= post-cut ceiling until 120s continuous 0% loss.
        let (new_bps, new_fps, _) = ramped.unwrap();
        // Either bitrate OR fps stepped (never both in the same non-LAN tick).
        assert!(!(new_bps > cut_bps && new_fps > qos.current_fps()));
    }

    #[test]
    fn wan_learned_ceiling_holds_full_45s_and_relaxes_gently() {
        let t0 = Instant::now();
        let mut qos = VideoQosController::with_route_and_preference(
            4_000_000,
            30,
            false,
            VideoQualityPreference::Balanced,
        );
        let cut = qos.on_rtcp_sample(140, 10, 20_000_000, 60, t0).expect("cut");
        let cap0 = qos.reg.learned_ceiling().expect("locked ceiling");
        assert!(cap0 <= cut.0);
        // Start clean window at t0+1s. At t0+40s (39s clean < 45s WanDirect hold), ceiling must NOT relax.
        assert_eq!(qos.on_rtcp_sample(0, 5, 20_000_000, 60, t0 + Duration::from_secs(1)), None);
        assert_eq!(qos.on_rtcp_sample(0, 5, 20_000_000, 60, t0 + Duration::from_secs(40)), None);
        assert_eq!(qos.reg.learned_ceiling(), Some(cap0));
        // At t0+47s (46s continuous 0% loss >= 45s), ceiling relaxes gently by WanDirect policy (+12% + 250kbps).
        let _ = qos.on_rtcp_sample(0, 5, 20_000_000, 60, t0 + Duration::from_secs(47));
        let cap1 = qos.reg.learned_ceiling().expect("still capped");
        let expected = ((cap0 as u64 * 112) / 100 + 250_000) as u32;
        assert_eq!(cap1, expected);
        // Next relaxation requires another FULL 45s (t0+80s = 33s < 45s -> stays cap1).
        let _ = qos.on_rtcp_sample(0, 5, 20_000_000, 60, t0 + Duration::from_secs(80));
        assert_eq!(qos.reg.learned_ceiling(), Some(cap1));
    }

    #[test]
    fn non_lan_ramp_never_increases_bitrate_and_fps_in_same_tick() {
        let t0 = Instant::now();
        let mut qos = VideoQosController::with_route_and_preference(
            2_000_000,
            24,
            false,
            VideoQualityPreference::Balanced,
        );
        // Feed 6 clean samples spanning 30s -> should bump bitrate ONLY, holding FPS at 24.
        let mut changed = None;
        for step in 0..=6 {
            if let Some(ev) = qos.on_rtcp_sample(0, 5, 10_000_000, 30, t0 + Duration::from_secs(step * 5)) {
                changed = Some(ev);
                break;
            }
        }
        let (bps, fps, _) = changed.expect("expected single-axis ramp after 30s clean");
        assert!(bps > 2_000_000);
        assert_eq!(fps, 24, "FPS must stay unchanged when bitrate ramps on non-LAN");
    }
}
