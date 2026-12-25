
    use super::*;

    fn endpoint(path: &str, url: &str) -> RecoveryEndpointCandidate {
        RecoveryEndpointCandidate {
            path: path.to_string(),
            url: url.to_string(),
        }
    }

    #[test]
    fn prepares_timeout_floor_and_clean_base_url() {
        let out = prepare_recovery_preflight(RecoveryPreparePreflightRequest {
            direct_base_url: Some(" http://192.168.1.10:8765/// ".into()),
            direct_fast_ping_timeout_ms: Some(50.0),
            network_kind: None,
        })
        .unwrap();
        assert_eq!(out.direct_base_url, "http://192.168.1.10:8765");
        assert_eq!(out.timeout_ms, 150.0);
        assert_eq!(out.network_kind, "unknown");
    }

    #[test]
    fn filters_private_and_lan_endpoints_on_cellular() {
        let out = filter_recovery_endpoints(RecoveryFilterEndpointsRequest {
            network_kind: "cellular".into(),
            endpoints: vec![
                endpoint("lan", "http://192.168.1.10:8765"),
                endpoint("tailscale", "http://100.77.11.8:8765"),
                endpoint("relay", "wss://relay.example.com/ws/client"),
                endpoint("ipv4", "  "),
            ],
        })
        .unwrap();
        assert_eq!(
            out.endpoints.iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            vec!["tailscale", "relay"]
        );
    }

    #[test]
    fn resolves_direct_relay_and_failed_winners() {
        let direct = resolve_recovery_outcome(RecoveryResolveOutcomeRequest {
            direct_base_url: "http://192.168.1.10:8765".into(),
            direct_result: RecoveryDirectPingInput {
                ok: true,
                rtt_ms: Some(14.0),
                error: None,
            },
            relay_result: None,
            network_kind: "unknown".into(),
            relay_base_url: None,
        })
        .unwrap();
        assert_eq!(direct.winner, "direct-fast-ping");
        assert_eq!(direct.direct_base_url.as_deref(), Some("http://192.168.1.10:8765"));
        assert_eq!(direct.rtt_ms, Some(Some(14.0)));

        let relay = resolve_recovery_outcome(RecoveryResolveOutcomeRequest {
            direct_base_url: "http://192.168.1.10:8765".into(),
            direct_result: RecoveryDirectPingInput {
                ok: false,
                rtt_ms: Some(800.0),
                error: Some("timeout".into()),
            },
            relay_result: Some(RecoveryRelayNegotiationInput {
                reachable: true,
                target_online: true,
                fresh_endpoints: vec![
                    endpoint("lan", "http://192.168.1.10:8765"),
                    endpoint("tailscale", "http://100.77.11.8:8765"),
                    endpoint("relay", "wss://relay.example.com/ws/client"),
                ],
                relay_url: Some("https://relay.example.com".into()),
                error: None,
            }),
            network_kind: "cellular".into(),
            relay_base_url: None,
        })
        .unwrap();
        assert_eq!(relay.winner, "relay-negotiated");
        assert_eq!(
            relay.fresh_endpoints.unwrap().iter().map(|e| e.path.as_str()).collect::<Vec<_>>(),
            vec!["tailscale", "relay"]
        );
        assert_eq!(relay.direct_ping_error, Some(Some("timeout".into())));

        let offline = resolve_recovery_outcome(RecoveryResolveOutcomeRequest {
            direct_base_url: "http://192.168.1.10:8765".into(),
            direct_result: RecoveryDirectPingInput {
                ok: false,
                rtt_ms: Some(50.0),
                error: Some("ECONNREFUSED".into()),
            },
            relay_result: Some(RecoveryRelayNegotiationInput {
                reachable: true,
                target_online: false,
                fresh_endpoints: vec![],
                relay_url: None,
                error: None,
            }),
            network_kind: "unknown".into(),
            relay_base_url: None,
        })
        .unwrap();
        assert_eq!(offline.winner, "failed");
        assert_eq!(offline.reason.as_deref(), Some("target-offline"));
    }

