
    use super::*;
    use serde_json::json;

    fn candidate() -> RouteHealthCandidateInput {
        RouteHealthCandidateInput {
            id: Some("lan-1".into()),
            path: "lan".into(),
            endpoint: "192.168.1.10:8765".into(),
        }
    }

    #[test]
    fn builds_legacy_and_generation_isolated_keys() {
        let legacy = build_route_health_key(RouteHealthBuildKeyRequest {
            scope: RouteHealthScopeInput {
                account_id: Some(" acct ".into()),
                daemon_host_id: None,
                network_generation: None,
            },
            candidate: candidate(),
        })
        .unwrap();
        assert_eq!(legacy.key, "acct::-::lan-1");

        let gen = build_route_health_key(RouteHealthBuildKeyRequest {
            scope: RouteHealthScopeInput {
                account_id: Some("acct".into()),
                daemon_host_id: Some("host".into()),
                network_generation: Some(json!(3.9)),
            },
            candidate: RouteHealthCandidateInput {
                id: None,
                path: "lan".into(),
                endpoint: "10.0.0.2:8765".into(),
            },
        })
        .unwrap();
        assert_eq!(gen.key, "acct::host::lan:10.0.0.2:8765::g3");
    }

    #[test]
    fn applies_failure_ttl_and_scope_matching() {
        let expired = is_route_health_expired(RouteHealthExpiredRequest {
            status: "failure".into(),
            updated_at: 1000.0,
            now_ms: 2001.0,
            ttl_ms: 300_000.0,
        })
        .unwrap();
        assert!(expired.expired);
        let still_valid = is_route_health_expired(RouteHealthExpiredRequest {
            status: "success".into(),
            updated_at: 1000.0,
            now_ms: 2001.0,
            ttl_ms: 300_000.0,
        })
        .unwrap();
        assert!(!still_valid.expired);
        assert!(route_health_matches_scope(RouteHealthMatchesScopeRequest {
            key: "acct::host::id::g1".into(),
            scope: RouteHealthScopeInput {
                account_id: Some(" acct ".into()),
                daemon_host_id: Some("host".into()),
                network_generation: Some(json!(1)),
            },
        })
        .unwrap()
        .matches);
    }

    #[test]
    fn smooths_rtt_and_selects_failure_status() {
        assert_eq!(
            smooth_route_health_rtt(RouteHealthSmoothRttRequest {
                existing_status: Some("success".into()),
                existing_rtt_ms: Some(100.0),
                existing_expired: false,
                rtt_ms: Some(200.0),
            })
            .unwrap()
            .smoothed_rtt,
            Some(130.0)
        );
        assert_eq!(
            smooth_route_health_rtt(RouteHealthSmoothRttRequest {
                existing_status: Some("failure".into()),
                existing_rtt_ms: Some(50.0),
                existing_expired: false,
                rtt_ms: Some(42.6),
            })
            .unwrap()
            .smoothed_rtt,
            Some(42.0)
        );
        assert_eq!(
            smooth_route_health_rtt(RouteHealthSmoothRttRequest {
                existing_status: None,
                existing_rtt_ms: None,
                existing_expired: true,
                rtt_ms: None,
            })
            .unwrap()
            .smoothed_rtt,
            None
        );
        assert_eq!(
            failure_route_health_status(RouteHealthFailureStatusRequest { auth_failure: true })
                .unwrap()
                .status,
            "auth-failure"
        );
        assert_eq!(
            failure_route_health_status(RouteHealthFailureStatusRequest { auth_failure: false })
                .unwrap()
                .status,
            "failure"
        );
    }

