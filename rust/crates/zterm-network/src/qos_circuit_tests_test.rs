
    use super::*;
    use crate::qos_tables::{QosAdaptiveCeilingProbePolicy, QosProbeAxisRule, QosProbeStreakOp};
    use crate::scenario::NetworkPathRule;

    const fn l0_ports_fit() -> bool {
        std::mem::size_of::<crate::ScenarioTransitionInput>() <= 64
            && std::mem::size_of::<PathClassified<crate::ScenarioTransitionInput>>() <= 64
    }
    const _: () = assert!(l0_ports_fit());

    #[test]
    fn network_path_l0_is_complete_and_relay_dominates() {
        assert_eq!(classify_network_path(true, true), NetworkPathClass::Relay);
        assert_eq!(classify_network_path(true, false), NetworkPathClass::Relay);
        assert_eq!(classify_network_path(false, true), NetworkPathClass::LanDirect);
        assert_eq!(classify_network_path(false, false), NetworkPathClass::WanDirect);
    }

    #[test]
    fn network_path_cold_row_override_changes_initial_encode_cap() {
        let hot = InitialEncodeCapHotInput {
            effective_relay: false,
            lan_direct: true,
            high_res_4k: false,
            high_fps: false,
            preference: VideoQualityPreference::Balanced,
        };
        assert_eq!(
            initial_encode_cap_chips()
                .run(&DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY, hot)
                .unwrap(),
            None
        );
        static WAN_ONLY_PATH_RULES: &[NetworkPathRule] = &[
            NetworkPathRule {
                effective_relay: Some(true),
                lan_direct: None,
                class: NetworkPathClass::Relay,
            },
            NetworkPathRule {
                effective_relay: Some(false),
                lan_direct: None,
                class: NetworkPathClass::WanDirect,
            },
        ];
        let cold = InitialEncodeCapColdPolicy {
            path: NetworkPathColdPolicy {
                rules: WAN_ONLY_PATH_RULES,
            },
            ..DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY
        };
        assert_eq!(
            initial_encode_cap_chips().run(&cold, hot).unwrap(),
            Some((2_500_000, 30, 100))
        );
    }

    #[test]
    fn initial_encode_cap_cold_row_override_changes_cap() {
        let hot = InitialEncodeCapHotInput {
            effective_relay: true,
            lan_direct: false,
            high_res_4k: false,
            high_fps: false,
            preference: VideoQualityPreference::Quality,
        };
        assert_eq!(
            resolve_initial_encode_cap(true, false, false, false, VideoQualityPreference::Quality),
            Some((1_500_000, 24, 100))
        );
        static RELAY_QUALITY_OVERRIDE: &[WanInitialEncodeCapRule] = &[WanInitialEncodeCapRule {
            path_class: NetworkPathClass::Relay,
            high_res_4k: None,
            high_fps: None,
            preference: None,
            cap: Some((900_000, 15, 50)),
        }];
        let cold = InitialEncodeCapColdPolicy {
            rules: RELAY_QUALITY_OVERRIDE,
            ..DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY
        };
        assert_eq!(
            initial_encode_cap_chips().run(&cold, hot).unwrap(),
            Some((900_000, 15, 50))
        );
    }

    fn probe_hot(
        preference: VideoQualityPreference,
        base_ceiling_bps: u32,
        base_fps_cap: u32,
        clean_streak: u8,
    ) -> QosProbeHotInput {
        QosProbeHotInput {
            path_class: NetworkPathClass::LanDirect,
            preference,
            high_res_4k: false,
            is_atlas: false,
            probe_enabled: true,
            has_learned_ceiling: false,
            queue_overflow_recent: false,
            loss_pct: 0,
            clean_streak,
            jitter_ms: 5,
            current_bps: base_ceiling_bps,
            current_fps: base_fps_cap,
            base_ceiling_bps,
            base_fps_cap,
            sampling_full: true,
            clean_window_secs: 120,
        }
    }

    #[test]
    fn ceiling_probe_streak_and_mode_priority_follow_default_tables() {
        let chips = qos_ceiling_probe_chips();
        let cold = &DEFAULT_QOS_PROBE_COLD_POLICY;
        let first = chips
            .run(cold, probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 0))
            .unwrap();
        assert_eq!(
            first,
            QosProbeOutcome {
                next_streak: 1,
                probed_ceiling_bps: None,
                probed_ceiling_fps: None
            }
        );
        let smooth = chips
            .run(cold, probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 1))
            .unwrap();
        assert_eq!(
            smooth,
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: None,
                probed_ceiling_fps: Some(45)
            }
        );
        let quality = chips
            .run(cold, probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1))
            .unwrap();
        assert_eq!(
            quality,
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: Some(7_000_000),
                probed_ceiling_fps: None
            }
        );
        let mut lossy = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1);
        lossy.loss_pct = 3;
        assert_eq!(
            chips.run(cold, lossy).unwrap(),
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: None,
                probed_ceiling_fps: None
            }
        );
    }

    #[test]
    fn ceiling_probe_axis_row_override_flips_mode_priority() {
        let hot = probe_hot(VideoQualityPreference::Smooth, 3_000_000, 30, 1);
        static SMOOTH_PROBES_BOTH: &[QosProbeAxisRule] = &[
            QosProbeAxisRule {
                probe_window: Some(false),
                fps_first: None,
                bps_headroom: None,
                fps_headroom: None,
                fps_gate_met: None,
                bps_gate_met: None,
                probe_bps: false,
                probe_fps: false,
            },
            QosProbeAxisRule {
                probe_window: Some(true),
                fps_first: None,
                bps_headroom: None,
                fps_headroom: None,
                fps_gate_met: None,
                bps_gate_met: None,
                probe_bps: true,
                probe_fps: true,
            },
        ];
        let cold = QosProbeColdPolicy {
            axis_rules: SMOOTH_PROBES_BOTH,
            ..DEFAULT_QOS_PROBE_COLD_POLICY
        };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap(),
            QosProbeOutcome {
                next_streak: 0,
                probed_ceiling_bps: Some(7_000_000),
                probed_ceiling_fps: Some(45)
            }
        );
    }

    #[test]
    fn ceiling_probe_streak_row_override_changes_probe_cadence() {
        let hot = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 0);
        static PROBE_EVERY_TICK: &[QosProbeStreakRule] = &[
            QosProbeStreakRule {
                link_clean: Some(false),
                eligible: None,
                streak_reached: None,
                streak_action: QosProbeStreakOp::Reset,
                probe_window: false,
            },
            QosProbeStreakRule {
                link_clean: Some(true),
                eligible: Some(false),
                streak_reached: None,
                streak_action: QosProbeStreakOp::Hold,
                probe_window: false,
            },
            QosProbeStreakRule {
                link_clean: Some(true),
                eligible: Some(true),
                streak_reached: None,
                streak_action: QosProbeStreakOp::ResetAfterProbe,
                probe_window: true,
            },
        ];
        let cold = QosProbeColdPolicy {
            streak_rules: PROBE_EVERY_TICK,
            ..DEFAULT_QOS_PROBE_COLD_POLICY
        };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap().probed_ceiling_bps,
            Some(7_000_000)
        );
        assert_eq!(
            qos_ceiling_probe_chips()
                .run(&DEFAULT_QOS_PROBE_COLD_POLICY, hot)
                .unwrap()
                .probed_ceiling_bps,
            None
        );
    }

    #[test]
    fn ceiling_probe_policy_row_override_changes_probe_ceiling() {
        let hot = probe_hot(VideoQualityPreference::Quality, 3_000_000, 30, 1);
        static TIGHT_LAN_PROBE: &[QosAdaptiveCeilingProbeRule] = &[QosAdaptiveCeilingProbeRule {
            path_class: NetworkPathClass::LanDirect,
            is_atlas: None,
            high_res_4k: None,
            policy: QosAdaptiveCeilingProbePolicy {
                max_probe_bps: 5_000_000,
                max_probe_fps: 60,
                max_probe_jitter_ms: 200,
                clean_ticks_required: 2,
                step_num: 135,
                step_add_bps: 4_000_000,
                lan_game_floor_bps: 12_000_000,
            },
        }];
        let cold = QosProbeColdPolicy {
            probe_rules: TIGHT_LAN_PROBE,
            ..DEFAULT_QOS_PROBE_COLD_POLICY
        };
        assert_eq!(
            qos_ceiling_probe_chips().run(&cold, hot).unwrap().probed_ceiling_bps,
            Some(5_000_000)
        );
    }

    #[test]
    fn qos_chips_inspect_with_expected_ids() {
        let ids: Vec<String> = inspect_qos_chips().iter().map(|i| i.graph.id.clone()).collect();
        assert_eq!(
            ids,
            vec![
                "net.qos.initial_encode_cap",
                "net.qos.ceiling_probe",
                "net.qos.pli_recovery",
                "net.qos.tick",
            ]
        );
    }

