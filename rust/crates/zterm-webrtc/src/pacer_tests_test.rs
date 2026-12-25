
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    use std::time::Duration;
    use zterm_network::pacer_policy::{
        default_pacer_cold_policy, network_pacer_chips, resolve_pacer_plan, PacerColdPolicy,
        PacerHotInput, PACER_POLICY_RULES,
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
        assert_eq!(default_plan.pacer_bps, 7_000_000);
        assert!(!default_plan.policy.bypass);

        static WAN_BYPASS_RULES: &[(NetworkPathClass, bool)] = &[(NetworkPathClass::WanDirect, true)];
        let cold = PacerColdPolicy {
            rules: WAN_BYPASS_RULES,
            ..default_pacer_cold_policy()
        };
        let plan = network_pacer_chips().run(&cold, hot).unwrap();
        assert!(plan.policy.bypass);
    }

    #[test]
    fn pacer_policy_rejects_incomplete_cold_table_instead_of_falling_back() {
        static LAN_ONLY_RULES: &[(NetworkPathClass, bool)] = &[PACER_POLICY_RULES[2]];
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
        assert_eq!(compute_stream_pacer_bps(500_000, false, false), 4_000_000);
        assert_eq!(compute_stream_pacer_bps(300_000, false, false), 4_000_000);
        assert_eq!(compute_stream_pacer_bps(400_000, true, false), 650_000);
        assert_eq!(compute_stream_pacer_bps(500_000, true, false), 650_000);
        assert_eq!(compute_stream_pacer_bps(60_000_000, false, false), 105_000_000);
        assert_eq!(compute_stream_pacer_bps(60_000_000, true, false), 69_000_000);
    }

    #[test]
    fn pacer_quantum_skips_sub_3ms_sleeps_and_caps_bursts() {
        let rate = 500_000.0;
        assert_eq!(compute_pacer_sleep(100.0, rate, 8, 3), Duration::ZERO);
        assert_eq!(compute_pacer_sleep(-1_000.0, rate, 8, 3), Duration::ZERO);
        assert_eq!(compute_pacer_sleep(-2_000.0, rate, 8, 3), Duration::from_millis(4));
        assert_eq!(compute_pacer_sleep(-10_000.0, rate, 8, 3), Duration::from_millis(8));
    }

