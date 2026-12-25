
    use super::*;

    #[test]
    fn standard_message_and_standby_gate_table_decisions() {
        let message = traversal_standard_message_route_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                StandardMessageRouteRequest {
                    table: vec![
                        StandardMessageRouteRow { is_inactive: true, awaiting_race_ready: None, is_valid_mux_ready_for_standby: None, blocked_by_open_confirmation: None, action: "ignore".into() },
                        StandardMessageRouteRow { is_inactive: false, awaiting_race_ready: Some(true), is_valid_mux_ready_for_standby: Some(false), blocked_by_open_confirmation: None, action: "fail-invalid-race-ready".into() },
                        StandardMessageRouteRow { is_inactive: false, awaiting_race_ready: Some(true), is_valid_mux_ready_for_standby: Some(true), blocked_by_open_confirmation: None, action: "promote-race-winner-and-forward".into() },
                        StandardMessageRouteRow { is_inactive: false, awaiting_race_ready: Some(false), is_valid_mux_ready_for_standby: None, blocked_by_open_confirmation: Some(true), action: "ignore".into() },
                        StandardMessageRouteRow { is_inactive: false, awaiting_race_ready: Some(false), is_valid_mux_ready_for_standby: None, blocked_by_open_confirmation: Some(false), action: "forward".into() },
                    ],
                    input: StandardMessageRouteHotInput { is_advanced: false, is_settled: false, closed_by_client: false, has_race_hello: true, is_valid_mux_ready_for_standby: true, require_open_confirmation: true, is_provisional_attempt: false },
                },
            )
            .unwrap();
        assert_eq!(message.action, "promote-race-winner-and-forward");

        let standby = traversal_standby_control_gate_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                StandbyControlGateRequest {
                    table: vec![
                        StandbyControlGateRow { op: "race-mux-hello".into(), has_standby_host_id: true, has_pending_settle: Some(true), is_stage_open: None, closed_by_client: None, has_standby_routes: None, allowed: true },
                        StandbyControlGateRow { op: "probe-standby-paths".into(), has_standby_host_id: true, has_pending_settle: None, is_stage_open: Some(true), closed_by_client: None, has_standby_routes: None, allowed: true },
                    ],
                    input: StandbyControlGateHotInput { op: "probe-standby-paths".into(), has_standby_host_id: true, has_pending_settle: false, is_stage_open: true, closed_by_client: false, has_standby_routes: false },
                },
            )
            .unwrap();
        assert!(standby.allowed);
    }

    #[test]
    fn race_fallback_and_initial_event_route_generation_guards() {
        let race = traversal_race_fallback_gate_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                RaceFallbackGateRequest {
                    table: vec![
                        RaceFallbackGateRow { phase: "flush-batch".into(), eligible: false, action: "skip".into() },
                        RaceFallbackGateRow { phase: "flush-batch".into(), eligible: true, action: "send-race-hello".into() },
                        RaceFallbackGateRow { phase: "confirm-timeout-fail".into(), eligible: true, action: "fail-timed-out-provisional".into() },
                    ],
                    input: RaceFallbackGateHotInput { phase: "flush-batch".into(), has_race_hello: true, winner_settled: false, closed_by_client: false, has_attempt: true, attempt_settled: false, attempt_advanced: false },
                },
            )
            .unwrap();
        assert_eq!(race.action, "send-race-hello");

        let event = traversal_initial_event_route_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                InitialEventRouteRequest {
                    table: vec![
                        InitialEventRouteRow { event_kind: "onpath".into(), is_committed: None, is_blocked: Some(false), has_current: None, is_current: Some(true), action: "record-and-apply-path".into() },
                        InitialEventRouteRow { event_kind: "onpath".into(), is_committed: None, is_blocked: Some(false), has_current: None, is_current: Some(false), action: "record-path".into() },
                    ],
                    input: InitialEventRouteHotInput { event_kind: "onpath".into(), transaction_state: "active".into(), closed_by_client: false, has_current: true, is_current: true, settled: false, advanced: false, invalidated: false },
                },
            )
            .unwrap();
        assert_eq!(event.action, "record-and-apply-path");
    }

