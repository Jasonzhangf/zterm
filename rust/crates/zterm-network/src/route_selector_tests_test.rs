
    use super::*;

    fn candidate(id: &str, path: &str, endpoint: &str, health: Option<RouteSelectorHealthInput>) -> RouteSelectorCandidateInput {
        RouteSelectorCandidateInput {
            id: Some(id.to_string()),
            path: path.to_string(),
            endpoint: endpoint.to_string(),
            health,
            measured: None,
        }
    }

    fn health(status: &str, rtt_ms: Option<f64>, error: Option<&str>) -> RouteSelectorHealthInput {
        RouteSelectorHealthInput {
            status: status.to_string(),
            rtt_ms,
            error: error.map(|text| text.to_string()),
        }
    }

    fn run(request: RouteSelectorRequest) -> RouteSelectorOutcome {
        route_selector_select_route_chips()
            .run(&DEFAULT_ROUTE_SELECTOR_COLD_POLICY, request)
            .expect("route selector chain")
    }

    fn measured_candidate(
        id: &str,
        path: &str,
        endpoint: &str,
        goodput_kbps: f64,
        rtt_ms: f64,
        reachable: bool,
    ) -> RouteSelectorCandidateInput {
        RouteSelectorCandidateInput {
            id: Some(id.to_string()),
            path: path.to_string(),
            endpoint: endpoint.to_string(),
            health: None,
            measured: Some(RouteSelectorMeasuredInput {
                measured_goodput_kbps: goodput_kbps,
                loss_pct: 0.0,
                rtt_ms,
                probe_age_ms: 1000.0,
                reachable,
            }),
        }
    }

    #[test]
    fn defaults_to_lan_then_rtc_direct_then_tailscale_then_relay() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate("relay", "rtc-relay", "relay", None),
                candidate("tailscale", "tailscale", "mac.tailnet.ts.net:3333", None),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
        assert_eq!(outcome.diagnostics[0].path, "rtc-relay");
        assert!(outcome.diagnostics.iter().all(|item| item.selectable));
    }

    #[test]
    fn applies_health_cost_and_expires_failures() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate(
                    "lan",
                    "lan",
                    "192.168.1.20:3333",
                    Some(health("failure", None, Some("LAN endpoint unreachable"))),
                ),
                candidate("tailscale", "tailscale", "mac.tailnet.ts.net:3333", None),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
        let lan = outcome.diagnostics.iter().find(|item| item.candidate_id.as_deref() == Some("lan")).unwrap();
        assert!(!lan.selectable);
        assert_eq!(lan.health_cost, 500.0);
        assert_eq!(lan.score, 500.0);
        assert!(lan.reasons.contains(&"health:failure:LAN endpoint unreachable".to_string()));
    }

    #[test]
    fn scores_success_with_floor_rtt_bonus() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate(
                    "slow",
                    "tailscale",
                    "slow.tailnet.ts.net:3333",
                    Some(health("success", Some(250.0), None)),
                ),
                candidate(
                    "fast",
                    "tailscale",
                    "fast.tailnet.ts.net:3333",
                    Some(health("success", Some(150.0), None)),
                ),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
        assert_eq!(outcome.diagnostics[0].health_cost, -975.0);
        assert_eq!(outcome.diagnostics[1].health_cost, -985.0);
    }

    #[test]
    fn cellular_skips_lan_when_other_routes_exist_and_auth_failures_are_unselectable() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                candidate("lan", "lan", "192.168.1.20:3333", None),
                candidate(
                    "auth",
                    "rtc-direct",
                    "rtc-direct:daemon-a",
                    Some(health("auth-failure", None, None)),
                ),
                candidate("relay", "rtc-relay", "relay", None),
            ],
            path_priority: None,
            network_kind: Some("cellular".to_string()),
        });
        assert_eq!(outcome.selected_index, Some(2));
        let auth = outcome.diagnostics.iter().find(|item| item.candidate_id.as_deref() == Some("auth")).unwrap();
        assert!(!auth.selectable);
        assert_eq!(auth.health_cost, 900.0);
        assert!(auth.reasons.contains(&"health:auth-failure:auth failed".to_string()));
    }

    #[test]
    fn empty_candidates_return_no_selection() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, None);
        assert!(outcome.diagnostics.is_empty());
    }
    #[test]
    fn measured_route_selection_runs_inside_the_policy_decision() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                measured_candidate("lan", "lan", "192.168.1.20:3333", 100.0, 200.0, true),
                measured_candidate(
                    "tailscale",
                    "tailscale",
                    "mac.tailnet.ts.net:3333",
                    20_000.0,
                    20.0,
                    true,
                ),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(1));
    }

    #[test]
    fn measured_unreachable_route_does_not_override_normal_selection() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![
                measured_candidate("lan", "lan", "192.168.1.20:3333", 100.0, 200.0, true),
                measured_candidate(
                    "tailscale",
                    "tailscale",
                    "mac.tailnet.ts.net:3333",
                    20_000.0,
                    20.0,
                    false,
                ),
            ],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(0));
    }

    #[test]
    fn measured_route_is_ignored_for_single_candidate_preserving_shell_contract() {
        let outcome = run(RouteSelectorRequest {
            candidates: vec![measured_candidate(
                "tailscale",
                "tailscale",
                "mac.tailnet.ts.net:3333",
                20_000.0,
                20.0,
                true,
            )],
            path_priority: None,
            network_kind: None,
        });
        assert_eq!(outcome.selected_index, Some(0));
    }


