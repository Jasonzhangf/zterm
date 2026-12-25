
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_auth_failures_from_codes_and_reason_tokens() {
        assert!(is_bridge_auth_failure(None, Some(json!(4001))).unwrap().is_auth_failure);
        assert!(is_bridge_auth_failure(None, Some(json!("4003"))).unwrap().is_auth_failure);
        assert!(is_bridge_auth_failure(Some("Unauthorized handshake".into()), None).unwrap().is_auth_failure);
        assert!(is_bridge_auth_failure(Some("403 Forbidden".into()), None).unwrap().is_auth_failure);
        assert!(!is_bridge_auth_failure(Some("network timeout".into()), Some(json!(1006))).unwrap().is_auth_failure);
        assert!(!is_bridge_auth_failure(Some("connect ECONNREFUSED 127.0.0.1:14001".into()), Some(json!(1006))).unwrap().is_auth_failure);
        assert_eq!(normalize_bridge_close_code(Some(json!(4001))).unwrap().code, Some(4001.0));
        assert_eq!(normalize_bridge_close_code(Some(json!("4003"))).unwrap().code, Some(4003.0));
        assert_eq!(normalize_bridge_close_code(Some(json!(1.5))).unwrap().code, None);
    }

    #[test]
    fn extracts_ipv4_hostnames_and_ipv6_hosts() {
        assert_eq!(
            extract_normalized_endpoint_host(Some("wss://192.168.1.25:8765/ws?x=1".into()), false)
                .unwrap()
                .host,
            "192.168.1.25"
        );
        assert_eq!(
            extract_normalized_endpoint_host(Some("[fd7a:115c:a1e0::42]:8765".into()), false)
                .unwrap()
                .host,
            "fd7a:115c:a1e0::42"
        );
        assert_eq!(
            extract_normalized_endpoint_host(Some("fd7a:115c:a1e0::42".into()), false)
                .unwrap()
                .host,
            "fd7a:115c:a1e0::42"
        );
        assert_eq!(
            extract_normalized_endpoint_host(Some("MyBox.TailNet.TS.NET:443".into()), true)
                .unwrap()
                .host,
            "mybox.tailnet.ts.net"
        );
        assert_eq!(extract_normalized_endpoint_host(Some("   ".into()), false).unwrap().host, "");
    }

    #[test]
    fn classifies_tailscale_lan_loopback_and_direct_route() {
        assert!(classify_route_auth_host(Some("100.64.0.1:8765".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("100.127.255.1".into())).unwrap().is_tailscale);
        assert!(!classify_route_auth_host(Some("100.63.255.1".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("fd7a:115c:a1e0::9".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("studio.tail123.ts.net".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("macstudio.tailnet".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("192.168.0.3:8765".into())).unwrap().is_private_lan);
        assert!(classify_route_auth_host(Some("10.0.1.9".into())).unwrap().is_private_lan);
        assert!(classify_route_auth_host(Some("172.31.255.4".into())).unwrap().is_private_lan);
        assert!(!classify_route_auth_host(Some("172.32.0.1".into())).unwrap().is_private_lan);
        assert!(!classify_route_auth_host(Some("100.64.bad".into())).unwrap().is_tailscale);
        assert!(!classify_route_auth_host(Some("192.168.bad".into())).unwrap().is_private_lan);
        assert!(!classify_route_auth_host(Some("172.16.bad".into())).unwrap().is_private_lan);
        assert!(classify_route_auth_host(Some("localhost:8765".into())).unwrap().is_loopback);
        assert!(classify_route_auth_host(Some("127.0.0.1:8080".into())).unwrap().is_loopback);
        assert!(classify_route_auth_host(Some("[::1]:8765".into())).unwrap().is_loopback);
        let tailscale = classify_direct_route(Some("100.90.12.3".into())).unwrap();
        assert_eq!(tailscale.route_kind, "tailscale");
        assert_eq!(tailscale.traversal_path, "tailscale");
        let lan = classify_direct_route(Some("192.168.31.8".into())).unwrap();
        assert_eq!(lan.route_kind, "lan");
        assert_eq!(lan.traversal_path, "lan");
        let public = classify_direct_route(Some("203.0.113.10".into())).unwrap();
        assert_eq!(public.route_kind, "public");
        assert_eq!(public.traversal_path, "ipv4");
        assert_eq!(classify_direct_route(Some("localhost".into())).unwrap().route_kind, "public");
    }

