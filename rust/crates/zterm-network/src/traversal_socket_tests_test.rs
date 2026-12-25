
    use super::*;

    fn batch_table() -> Vec<CandidateBatchPlanRow> {
        vec![
            CandidateBatchPlanRow { has_non_empty_batch: false, bound_initial: true, action: "emit-initial-terminal".into() },
            CandidateBatchPlanRow { has_non_empty_batch: false, bound_initial: false, action: "finish-standard-failure".into() },
            CandidateBatchPlanRow { has_non_empty_batch: true, bound_initial: true, action: "connect-initial-batch".into() },
            CandidateBatchPlanRow { has_non_empty_batch: true, bound_initial: false, action: "connect-standard-batch".into() },
        ]
    }

    #[test]
    fn candidate_batch_matches_ranked_tier_or_standby() {
        let candidates = vec![
            CandidateBatchCandidateInput { id: Some("lan".into()), path: "lan".into(), endpoint: "192.168.1.2:3333".into() },
            CandidateBatchCandidateInput { id: Some("ts".into()), path: "tailscale".into(), endpoint: "mac.ts:3333".into() },
            CandidateBatchCandidateInput { id: Some("relay".into()), path: "rtc-relay".into(), endpoint: "relay".into() },
        ];
        let diagnostics = vec![
            CandidateBatchDiagnosticInput { candidate_id: Some("lan".into()), path: "lan".into(), endpoint: "192.168.1.2:3333".into(), selectable: true, tier_cost: Some(0.0) },
            CandidateBatchDiagnosticInput { candidate_id: Some("ts".into()), path: "tailscale".into(), endpoint: "mac.ts:3333".into(), selectable: true, tier_cost: Some(200.0) },
            CandidateBatchDiagnosticInput { candidate_id: Some("relay".into()), path: "rtc-relay".into(), endpoint: "relay".into(), selectable: true, tier_cost: Some(300.0) },
        ];
        let run = |has_standby| {
            traversal_candidate_batch_plan_chips()
                .run(
                    &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                    CandidateBatchPlanRequest {
                        table: batch_table(),
                        input: CandidateBatchPlanHotInput {
                            selected: Some(CandidateBatchSelectedInput { id: Some("lan".into()), path: "lan".into(), endpoint: "192.168.1.2:3333".into() }),
                            diagnostics: diagnostics.clone(),
                            remaining_candidates: candidates.clone(),
                            has_standby_host_id: has_standby,
                            bound_initial: false,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false).batch_indices, vec![0]);
        assert_eq!(run(false).action, "connect-standard-batch");
        assert_eq!(run(true).batch_indices, vec![0, 1, 2]);
    }

    #[test]
    fn standard_open_close_and_control_gate_table_decisions() {
        let open = traversal_standard_open_route_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                StandardOpenRequest {
                    table: vec![
                        StandardOpenRow { is_attempt_inactive: true, has_race_hello: None, require_open_confirmation: None, has_pending_settle: None, action: "ignore-inactive-open".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(true), require_open_confirmation: None, has_pending_settle: None, action: "send-race-mux-hello".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(false), require_open_confirmation: Some(false), has_pending_settle: None, action: "settle-winner-immediately".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(false), require_open_confirmation: Some(true), has_pending_settle: Some(true), action: "enqueue-opened-fallback".into() },
                        StandardOpenRow { is_attempt_inactive: false, has_race_hello: Some(false), require_open_confirmation: Some(true), has_pending_settle: Some(false), action: "promote-provisional-and-notify".into() },
                    ],
                    input: StandardOpenHotInput { is_advanced: false, closed_by_client: false, has_race_hello: true, require_open_confirmation: false, has_pending_settle: false },
                },
            )
            .unwrap();
        assert_eq!(open.action, "send-race-mux-hello");

        let close = traversal_standard_close_route_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                StandardCloseRequest {
                    table: vec![
                        StandardCloseRow { is_superseded_unsettled: true, is_settled: None, closed_by_client: None, auto_reconnect: None, action: "ignore-superseded-close".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: Some(false), closed_by_client: Some(false), auto_reconnect: None, action: "fail-unsettled-attempt".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: Some(true), closed_by_client: Some(false), auto_reconnect: Some(true), action: "record-disconnect-and-reconnect".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: Some(true), closed_by_client: Some(false), auto_reconnect: Some(false), action: "record-disconnect-and-release".into() },
                        StandardCloseRow { is_superseded_unsettled: false, is_settled: None, closed_by_client: Some(true), auto_reconnect: None, action: "emit-client-closed".into() },
                    ],
                    input: StandardCloseHotInput { is_advanced: true, is_settled: true, closed_by_client: false, auto_reconnect: true },
                },
            )
            .unwrap();
        assert_eq!(close.action, "record-disconnect-and-reconnect");

        let gate = traversal_initial_control_gate_chips()
            .run(
                &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                InitialControlGateRequest {
                    table: vec![
                        InitialControlGateRow { eligible_active_attempt: false, satisfies_open_requirement: None, allowed: false },
                        InitialControlGateRow { eligible_active_attempt: true, satisfies_open_requirement: Some(false), allowed: false },
                        InitialControlGateRow { eligible_active_attempt: true, satisfies_open_requirement: Some(true), allowed: true },
                    ],
                    input: InitialControlGateHotInput { transaction_state: "active".into(), closed_by_client: false, current_attempt_id: Some(2), requested_attempt_id: 2, settled: false, advanced: false, opened: false, require_opened: false },
                },
            )
            .unwrap();
        assert!(gate.allowed);
    }

    #[test]
    fn initial_failure_fallback_promotes_unauth_direct_ws_only_when_rtc_exists() {
        let table = vec![
            InitialFailureFallbackRow { failure_action: "advance".into(), is_auth_termination: None, can_fallback_past_direct_ws_auth: None, action: "advance-to-fallback".into(), record_auth_failure: false },
            InitialFailureFallbackRow { failure_action: "terminate".into(), is_auth_termination: Some(true), can_fallback_past_direct_ws_auth: Some(true), action: "advance-past-unauthenticated-direct-ws".into(), record_auth_failure: true },
            InitialFailureFallbackRow { failure_action: "terminate".into(), is_auth_termination: Some(true), can_fallback_past_direct_ws_auth: Some(false), action: "terminate-initial-transaction".into(), record_auth_failure: true },
            InitialFailureFallbackRow { failure_action: "terminate".into(), is_auth_termination: Some(false), can_fallback_past_direct_ws_auth: None, action: "terminate-initial-transaction".into(), record_auth_failure: false },
        ];
        let run = |has_token, has_rtc| {
            traversal_initial_failure_fallback_chips()
                .run(
                    &DEFAULT_TRAVERSAL_SOCKET_COLD_POLICY,
                    InitialFailureFallbackRequest {
                        table: table.clone(),
                        input: InitialFailureFallbackHotInput {
                            candidate_kind: "ws".into(),
                            candidate_url: "ws://mac:3333".into(),
                            failure_action: "terminate".into(),
                            failure_category: Some("auth".into()),
                            has_rtc_candidate_in_plan: has_rtc,
                            has_non_empty_token_query_param: has_token,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false, true).action, "advance-past-unauthenticated-direct-ws");
        assert!(run(false, true).record_auth_failure);
        assert_eq!(run(true, true).action, "terminate-initial-transaction");
        assert_eq!(run(false, false).action, "terminate-initial-transaction");
    }

