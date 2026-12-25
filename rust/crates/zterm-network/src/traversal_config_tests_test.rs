
    use super::*;

    #[test]
    fn path_order_auto_and_normalized() {
        let order = traversal_config_resolve_path_order_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalPathOrderRequest { mode: "auto".into(), path_priority: Some(vec!["ipv4".into()]) })
            .unwrap();
        assert_eq!(order.paths, vec!["lan", "rtc-direct", "tailscale", "rtc-relay", "ipv4", "ipv6"]);
        let normalized = traversal_config_resolve_path_order_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalPathOrderRequest { mode: "auto-or-webrtc".into(), path_priority: Some(vec!["ipv6".into(), "bad".into(), "ipv6".into(), "lan".into()]) })
            .unwrap();
        assert_eq!(normalized.paths, vec!["ipv6", "lan", "rtc-direct", "tailscale", "rtc-relay", "ipv4"]);
    }

    #[test]
    fn transport_mode_and_direct_path() {
        let mode = traversal_config_normalize_transport_mode_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTransportModeRequest { target_mode: None, settings_mode: Some("webrtc".into()) })
            .unwrap();
        assert_eq!(mode.mode, "webrtc");
        let path = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("100.66.1.82".into()) })
            .unwrap();
        assert_eq!(path.path.as_deref(), Some("tailscale"));
        let lan = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("192.168.1.5".into()) })
            .unwrap();
        assert_eq!(lan.path.as_deref(), Some("lan"));
        let ipv6 = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("[2001:db8::1]".into()) })
            .unwrap();
        assert_eq!(ipv6.path.as_deref(), Some("ipv6"));
        let none = traversal_config_infer_direct_path_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectPathRequest { host: Some("  ".into()) })
            .unwrap();
        assert_eq!(none.path, None);
    }

    #[test]
    fn tailscale_and_daemon_matching() {
        assert!(traversal_config_is_likely_tailscale_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTailscaleHostRequest { host: Some("foo.ts.net".into()) })
            .unwrap().is_tailscale);
        assert!(traversal_config_is_likely_tailscale_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTailscaleHostRequest { host: Some("100.66.1.82".into()) })
            .unwrap().is_tailscale);
        assert!(!traversal_config_is_likely_tailscale_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTailscaleHostRequest { host: Some("100.166.1.82".into()) })
            .unwrap().is_tailscale);
        assert!(traversal_config_endpoint_matches_daemon_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalEndpointDaemonMatchRequest { target_relay_host_id: Some(" daemon-a ".into()), target_daemon_host_id: None, endpoint_relay_host_id: Some("daemon-a".into()) })
            .unwrap().matches);
        assert!(traversal_config_endpoint_matches_daemon_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalEndpointDaemonMatchRequest { target_relay_host_id: None, target_daemon_host_id: None, endpoint_relay_host_id: Some("daemon-b".into()) })
            .unwrap().matches);
        assert!(!traversal_config_endpoint_matches_daemon_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalEndpointDaemonMatchRequest { target_relay_host_id: None, target_daemon_host_id: Some("daemon-a".into()), endpoint_relay_host_id: Some("daemon-b".into()) })
            .unwrap().matches);
    }

    #[test]
    fn auto_ws_and_ice_servers() {
        assert!(traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "lan".into(), url: "ws://public.example:3333".into() })
            .unwrap().allowed);
        assert!(traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "ipv4".into(), url: "wss://public.example/ws".into() })
            .unwrap().allowed);
        assert!(traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "ipv4".into(), url: "ws://192.168.1.2:3333".into() })
            .unwrap().allowed);
        assert!(!traversal_config_allowed_auto_ws_candidate_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalAutoWsCandidateRequest { path: "ipv4".into(), url: "ws://203.0.113.5:3333".into() })
            .unwrap().allowed);

        let turn = traversal_config_turn_ice_servers_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalTurnIceRequest {
                relay_turn_url: Some(" turn:relay.example:3478 ".into()),
                relay_turn_username: Some(" user ".into()),
                relay_turn_credential: Some("secret".into()),
                turn_server_url: None,
                turn_username: None,
                turn_credential: None,
            })
            .unwrap();
        assert_eq!(turn.servers, vec![TraversalIceServerOutcome { urls: "turn:relay.example:3478".into(), username: Some("user".into()), credential: Some("secret".into()) }]);
        let direct = traversal_config_direct_ice_servers_chips()
            .run(&DEFAULT_TRAVERSAL_CONFIG_COLD_POLICY, TraversalDirectIceRequest { relay_turn_url: Some("TURNS:relay.example:5349?transport=udp".into()), turn_server_url: None })
            .unwrap();
        assert_eq!(direct.servers.iter().map(|s| s.urls.as_str()).collect::<Vec<_>>(), vec!["stuns:relay.example:5349", "stun:stun.chat.bilibili.com:3478", "stun:stun.hitv.com:3478"]);
    }

