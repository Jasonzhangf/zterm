
    use super::*;

    #[test]
    fn vt_rate_control_circuit_respects_tiers_atlas_and_cold_overrides() {
        let lan_mid = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 10_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: true,
                },
            )
            .unwrap();
        assert_eq!(lan_mid.max_qp, 34);
        assert_eq!(lan_mid.burst_bytes, 437_500);

        let wan_mid = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 10_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_mid.max_qp, 51);
        assert!(wan_mid.burst_bytes < lan_mid.burst_bytes);

        let atlas_game = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 40_000_000,
                    is_atlas: true,
                    game_mode: true,
                    is_lan_direct: true,
                },
            )
            .unwrap();
        assert_eq!(atlas_game.max_qp, 28);
        assert_eq!(atlas_game.burst_bytes, 1_200_000);

        let wan_4m = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 4_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_4m.max_qp, 51);
        assert!(wan_4m.burst_bytes <= 140_000);

        let wan_1200k = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 1_200_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_1200k.max_qp, 51);
        assert!(wan_1200k.burst_bytes <= 45_000);

        let relay_atlas_500k = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 500_000,
                    is_atlas: true,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(relay_atlas_500k.max_qp, 51);
        assert!(relay_atlas_500k.burst_bytes <= 48_000);

        let wan_floor = vt_rate_control_chips()
            .run(
                &DEFAULT_VT_RATE_CONTROL_COLD_POLICY,
                VtRateControlHotInput {
                    bitrate_bps: 200_000,
                    is_atlas: true,
                    game_mode: false,
                    is_lan_direct: false,
                },
            )
            .unwrap();
        assert_eq!(wan_floor.max_qp, 51);
        assert_eq!(wan_floor.burst_bytes, 44_000);

        // Cold override: tighten atlas floor and cap
        let custom = VtRateControlColdPolicy {
            min_floor_wan_atlas: 52_000,
            atlas_cap_bytes: 400_000,
            ..DEFAULT_VT_RATE_CONTROL_COLD_POLICY
        };
        assert_eq!(
            vt_rate_control_chips()
                .run(
                    &custom,
                    VtRateControlHotInput {
                        bitrate_bps: 200_000,
                        is_atlas: true,
                        game_mode: false,
                        is_lan_direct: false,
                    },
                )
                .unwrap()
                .burst_bytes,
            52_000
        );
        assert_eq!(
            vt_rate_control_chips()
                .run(
                    &custom,
                    VtRateControlHotInput {
                        bitrate_bps: 40_000_000,
                        is_atlas: true,
                        game_mode: true,
                        is_lan_direct: true,
                    },
                )
                .unwrap()
                .burst_bytes,
            400_000
        );
        // Empty rules fail closed
        let empty = VtRateControlColdPolicy {
            rules: &[],
            ..DEFAULT_VT_RATE_CONTROL_COLD_POLICY
        };
        assert!(vt_rate_control_chips()
            .run(
                &empty,
                VtRateControlHotInput {
                    bitrate_bps: 10_000_000,
                    is_atlas: false,
                    game_mode: false,
                    is_lan_direct: true,
                },
            )
            .is_err());
    }

    #[test]
    fn mac_display_wake_circuit_covers_priority_and_cold_default() {
        let base = MacDisplayWakeDecisionFacts {
            needs_explicit_display: false,
            has_crop_stage: false,
            needs_window_only: false,
            display_present_and_awake: false,
            window_present: true,
            host_display_awake: false,
            attempt: 2,
            max_wake_attempts: 0, // filled from cold default
        };
        assert_eq!(
            mac_display_wake_chips()
                .run(&DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY, base)
                .unwrap(),
            MacDisplayWakeApprovedAction::WakeAndRetryShareableContent
        );
        let exhausted = MacDisplayWakeColdPolicy {
            default_max_wake_attempts: 2,
            ..DEFAULT_MAC_DISPLAY_WAKE_COLD_POLICY
        };
        assert_eq!(
            mac_display_wake_chips().run(&exhausted, base).unwrap(),
            MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter
        );
        let empty = MacDisplayWakeColdPolicy {
            rules: &[],
            default_max_wake_attempts: 12,
        };
        assert_eq!(
            mac_display_wake_chips().run(&empty, base).unwrap_err(),
            "TABLE_NO_MATCH"
        );
    }

    #[test]
    fn mac_window_filter_circuit_evaluates_all_guards() {
        let ok_facts = MacWindowCaptureFilterFacts {
            window_on_screen: true,
            display_available: true,
            window_within_display: true,
            display_awake: true,
        };
        assert_eq!(
            mac_window_filter_chips()
                .run(&DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY, ok_facts)
                .unwrap(),
            MacWindowCaptureFilterMode::DisplayIncludingWindow
        );
        let asleep = MacWindowCaptureFilterFacts {
            display_awake: false,
            ..ok_facts
        };
        assert_eq!(
            mac_window_filter_chips()
                .run(&DEFAULT_MAC_WINDOW_FILTER_COLD_POLICY, asleep)
                .unwrap(),
            MacWindowCaptureFilterMode::DesktopIndependentWindow
        );
    }

    #[test]
    fn atlas_budget_roi_circuit_enforces_exclusivity_and_thresholds() {
        assert_eq!(
            atlas_budget_roi_chips()
                .run(
                    &DEFAULT_ATLAS_BUDGET_COLD_POLICY,
                    AtlasBudgetHotInput {
                        window: 21,
                        exclusive: true,
                        effective_bps: 3_000_000,
                        ceiling_bps: 3_000_000,
                        fps: 24,
                        path_constrained: false,
                        force_roi_secondary_fps: false,
                    },
                )
                .unwrap(),
            AtlasBudgetDecision {
                window: 21,
                roi_enabled: true,
            }
        );
        assert_eq!(
            atlas_budget_roi_chips()
                .run(
                    &DEFAULT_ATLAS_BUDGET_COLD_POLICY,
                    AtlasBudgetHotInput {
                        window: 21,
                        exclusive: false,
                        effective_bps: 3_000_000,
                        ceiling_bps: 3_000_000,
                        fps: 24,
                        path_constrained: true,
                        force_roi_secondary_fps: false,
                    },
                )
                .unwrap(),
            AtlasBudgetDecision {
                window: 21,
                roi_enabled: false,
            }
        );
        // Custom cold threshold override
        let relaxed = AtlasBudgetColdPolicy {
            low_bps_threshold: 1_000_000,
            ..DEFAULT_ATLAS_BUDGET_COLD_POLICY
        };
        assert!(!atlas_budget_roi_chips()
            .run(
                &relaxed,
                AtlasBudgetHotInput {
                    window: 21,
                    exclusive: true,
                    effective_bps: 3_000_000,
                    ceiling_bps: 3_000_000,
                    fps: 24,
                    path_constrained: false,
                    force_roi_secondary_fps: false,
                },
            )
            .unwrap()
            .roi_enabled);
    }

    #[test]
    fn atlas_quality_circuit_throttles_only_unfocused_tiles_on_weak_path() {
        let focused = atlas_quality_chips()
            .run(
                &DEFAULT_ATLAS_QUALITY_COLD_POLICY,
                AtlasQualityHotInput {
                    tile_window_id: 11,
                    focus_window_id: 11,
                    weak_network: true,
                },
            )
            .unwrap();
        assert_eq!(focused, AtlasQualityPlan { fps_ceiling: u32::MAX, preview_divisor: 1 });

        let background = atlas_quality_chips()
            .run(
                &DEFAULT_ATLAS_QUALITY_COLD_POLICY,
                AtlasQualityHotInput {
                    tile_window_id: 12,
                    focus_window_id: 11,
                    weak_network: true,
                },
            )
            .unwrap();
        assert_eq!(background, AtlasQualityPlan { fps_ceiling: 2, preview_divisor: 1 });

        let lan_bg = atlas_quality_chips()
            .run(
                &DEFAULT_ATLAS_QUALITY_COLD_POLICY,
                AtlasQualityHotInput {
                    tile_window_id: 12,
                    focus_window_id: 11,
                    weak_network: false,
                },
            )
            .unwrap();
        assert_eq!(lan_bg, AtlasQualityPlan { fps_ceiling: 15, preview_divisor: 1 });

        const DUP: &[AtlasQualityRule] = &[(false, false, [u32::MAX, 1]), (false, false, [3, 1])];
        let dup_cold = AtlasQualityColdPolicy { rules: DUP };
        assert_eq!(
            atlas_quality_chips()
                .run(
                    &dup_cold,
                    AtlasQualityHotInput {
                        tile_window_id: 12,
                        focus_window_id: 11,
                        weak_network: false,
                    },
                )
                .unwrap_err(),
            "TABLE_RULE_AMBIGUOUS"
        );
    }

    #[test]
    fn linux_abr_respawn_and_encoder_plan_circuits_work() {
        assert!(!linux_abr_respawn_chips()
            .run(
                &DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY,
                LinuxAbrRespawnHotInput {
                    cur_bps: 8_000_000,
                    next_bps: 4_000_000,
                    cur_fps: 30,
                    next_fps: 30,
                    elapsed_ms: 10_000,
                },
            )
            .unwrap()
            .should_respawn);
        assert!(linux_abr_respawn_chips()
            .run(
                &DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY,
                LinuxAbrRespawnHotInput {
                    cur_bps: 8_000_000,
                    next_bps: 4_000_000,
                    cur_fps: 30,
                    next_fps: 30,
                    elapsed_ms: 16_000,
                },
            )
            .unwrap()
            .should_respawn);
        assert!(linux_abr_respawn_chips()
            .run(
                &DEFAULT_LINUX_ABR_RESPAWN_COLD_POLICY,
                LinuxAbrRespawnHotInput {
                    cur_bps: 8_000_000,
                    next_bps: 8_000_000,
                    cur_fps: 30,
                    next_fps: 24,
                    elapsed_ms: 16_000,
                },
            )
            .unwrap()
            .should_respawn);

        let plan = linux_encoder_plan_chips()
            .run(
                &DEFAULT_LINUX_ENCODER_PLAN_COLD_POLICY,
                LinuxEncoderPlanHotInput {
                    cap_w: 1920,
                    cap_h: 1080,
                    final_w: 1280,
                    final_h: 720,
                    fps: 120,
                    bitrate_bps: 50_000_000,
                    keyframe_interval_sec: 5,
                    shows_cursor: true,
                },
            )
            .unwrap();
        assert_eq!(
            plan,
            LinuxEncoderPlanDecision {
                fps: 60,
                gop: 120,
                kbps: 20_000,
                buf_kbps: 3_333,
                needs_scale: true,
                draw_mouse: true,
            }
        );

        let zero_div = LinuxEncoderPlanColdPolicy {
            buf_divisor: 0,
            ..DEFAULT_LINUX_ENCODER_PLAN_COLD_POLICY
        };
        assert_eq!(
            linux_encoder_plan_chips()
                .run(
                    &zero_div,
                    LinuxEncoderPlanHotInput {
                        cap_w: 1280,
                        cap_h: 720,
                        final_w: 1280,
                        final_h: 720,
                        fps: 30,
                        bitrate_bps: 4_000_000,
                        keyframe_interval_sec: 1,
                        shows_cursor: false,
                    },
                )
                .unwrap_err(),
            "LINUX_ENCODER_BUF_DIVISOR_ZERO"
        );
    }

    #[test]
    fn virtual_display_topology_circuit_covers_all_6_rows() {
        let cases = [
            ((true, false, true, true), WindowsDisplayTopologyAction::KeepCurrentPrimary4k),
            ((false, false, true, true), WindowsDisplayTopologyAction::SwitchPhysicalTo4k),
            ((false, false, false, true), WindowsDisplayTopologyAction::PromoteVddPrimary4k),
            ((false, true, false, true), WindowsDisplayTopologyAction::PromoteVddPrimary4k),
            ((false, false, false, false), WindowsDisplayTopologyAction::KeepAsIs),
            ((false, true, false, false), WindowsDisplayTopologyAction::KeepAsIs),
        ];
        for ((p4k, pvdd, psup, vdd), expected) in cases {
            assert_eq!(
                virtual_display_topology_chips()
                    .run(
                        &DEFAULT_VIRTUAL_DISPLAY_TOPOLOGY_COLD_POLICY,
                        VirtualDisplayTopologyHotInput {
                            primary_is_4k: p4k,
                            primary_is_vdd: pvdd,
                            primary_supports_4k: psup,
                            vdd_available: vdd,
                        },
                    )
                    .unwrap(),
                expected
            );
        }
    }

