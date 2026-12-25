
    use super::*;

    #[test]
    fn scenario_fsm_covers_all_six_scenarios_and_conflict_arbitration() {
        // S1: LAN direct single
        let s1 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: false,
            lan_direct: true,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s1.next_state, ScenarioFsmState::S1LanSingleFullscreen);
        assert!(s1.pacer_bypass);
        assert_eq!(s1.min_queue_frames, 48);

        // S2: WAN direct fullscreen
        let s2 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s2.next_state, ScenarioFsmState::S2WanDirectFullscreen);
        assert_eq!(s2.vt_window_ms, 250);
        assert_eq!(s2.compact_idr_plan.window_ms, 200);
        assert_eq!(s2.probe_clean_ticks_required, 4);

        // S3: Shared LAN + WAN -> WAN leads by default
        let s3 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::S1LanSingleFullscreen,
            event: ScenarioFsmEvent::TopologyChanged,
            effective_relay: false,
            lan_direct: true,
            shared_with_other_tier: true,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s3.next_state, ScenarioFsmState::S3WanSharedWithLan);
        assert_eq!(s3.conflict_op, ScenarioConflictOp::WanLeadsLanYields);

        // S3 with explicit LAN primary -> LAN leads
        let s3_lan = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::S3WanSharedWithLan,
            event: ScenarioFsmEvent::TopologyChanged,
            effective_relay: false,
            lan_direct: true,
            shared_with_other_tier: true,
            explicit_lan_primary: true,
            is_atlas: false,
        });
        assert_eq!(s3_lan.next_state, ScenarioFsmState::S1LanSingleFullscreen);
        assert_eq!(s3_lan.conflict_op, ScenarioConflictOp::ExplicitLanPrimaryLeads);

        // S4: WAN multi-app atlas
        let s4 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: true,
        });
        assert_eq!(s4.next_state, ScenarioFsmState::S4WanMultiAppAtlas);

        // S5: Relay mobile atlas
        let s5 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: true,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: true,
        });
        assert_eq!(s5.next_state, ScenarioFsmState::S5RelayMobileAtlas);
        assert_eq!(s5.pacer_floor_bps, 650_000);
        assert_eq!(s5.probe_clean_ticks_required, 10);

        // S6: Congestion -> recovery -> clean return
        let s6 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::S2WanDirectFullscreen,
            event: ScenarioFsmEvent::CongestionDetected,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s6.next_state, ScenarioFsmState::S6DegradedRecovery);

        let recovered = transition_scenario_policy(ScenarioTransitionInput {
            from_state: s6.next_state,
            event: ScenarioFsmEvent::RecoveredClean,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(recovered.next_state, ScenarioFsmState::S2WanDirectFullscreen);

        // Disconnect returns to Idle
        let idle = transition_scenario_policy(ScenarioTransitionInput {
            from_state: s5.next_state,
            event: ScenarioFsmEvent::Disconnect,
            effective_relay: true,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: true,
        });
        assert_eq!(idle.next_state, ScenarioFsmState::Idle);
    }

