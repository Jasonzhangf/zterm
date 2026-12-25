
    use super::*;

    #[test]
    fn steady_gop_rate_table_covers_all_paths_and_clamps_measured_ceiling() {
        let relay_desk = resolve_steady_gop_rate_policy(NetworkPathClass::Relay, false, false, 0);
        assert_eq!(relay_desk.gop_sec, 10);
        assert_eq!(relay_desk.effective_ceiling_bps, 8_000_000);
        assert_eq!(relay_desk.idr_max_bytes, 75_000);

        let relay_measured = resolve_steady_gop_rate_policy(NetworkPathClass::Relay, false, false, 8_000_000);
        assert_eq!(relay_measured.effective_ceiling_bps, 6_400_000);
        assert_eq!(relay_measured.idr_max_bytes, 64_000);

        let relay_mobile = resolve_steady_gop_rate_policy(NetworkPathClass::Relay, true, false, 0);
        assert_eq!(relay_mobile.gop_sec, 6);
        assert_eq!(relay_mobile.effective_ceiling_bps, 4_000_000);

        let lan_std = resolve_steady_gop_rate_policy(NetworkPathClass::LanDirect, false, false, 0);
        assert_eq!(lan_std.gop_sec, 10);
        assert_eq!(lan_std.effective_ceiling_bps, 80_000_000);
    }

    #[test]
    fn swapping_steady_gop_rate_table_changes_output_purely_from_data() {
        let custom: &[SteadyGopRateRule] = &[SteadyGopRateRule {
            path_class: NetworkPathClass::Relay,
            is_mobile_client: None,
            game_mode: None,
            policy: SteadyGopRatePolicy {
                gop_sec: 12,
                headroom_pct: 70,
                steady_ceiling_bps: 7_000_000,
                idr_budget_window_ms: 50,
                idr_min_bytes: 20_000,
                idr_max_bytes: 60_000,
            },
        }];
        let out = resolve_steady_gop_rate_policy_with(custom, NetworkPathClass::Relay, false, false, 10_000_000);
        assert_eq!(out.gop_sec, 12);
        assert_eq!(out.effective_ceiling_bps, 7_000_000);
        assert_eq!(out.idr_max_bytes, 43_750);
    }

    #[test]
    fn queue_overflow_attribution_distinguishes_local_pacer_spikes_from_network_congestion() {
        // No raw overflow -> never congestion.
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::Relay, false, 10, 120));
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, false, 10, 120));
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, false, 10, 120));

        // Relay stays strict unconditionally.
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::Relay, true, 0, 5));

        // WanDirect ignores local overflow when loss==0 and jitter<50ms.
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, true, 0, 49));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, true, 1, 10));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::WanDirect, true, 0, 50));

        // LanDirect ignores local overflow when loss==0 and jitter<80ms.
        assert!(!resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, true, 0, 79));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, true, 1, 10));
        assert!(resolve_queue_overflow_congestion(NetworkPathClass::LanDirect, true, 0, 80));
    }

    #[test]
    fn wan_discovery_phase_override_applies_only_to_wandirect_discovery() {
        let wan_disc = resolve_qos_ramp_phase_override(NetworkPathClass::WanDirect, true)
            .expect("wan discovery override");
        assert_eq!(wan_disc.ramp_interval_secs, 3);
        assert_eq!(wan_disc.ramp_clean_interval, 2);
        assert_eq!(wan_disc.ramp_num, 145);
        assert_eq!(wan_disc.ramp_add_bps, 1_000_000);

        assert!(resolve_qos_ramp_phase_override(NetworkPathClass::WanDirect, false).is_none());
        assert!(resolve_qos_ramp_phase_override(NetworkPathClass::LanDirect, true).is_none());
        assert!(resolve_qos_ramp_phase_override(NetworkPathClass::Relay, true).is_none());
    }

