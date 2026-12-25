
    use super::*;
    use crate::endpoint_host::parse_rfc1918_ipv4;

    #[test]
    fn ice_ipv4_classifiers_reject_incomplete_addresses() {
        assert!(is_tailscale_ipv4("100.64.1.2"));
        assert!(!is_tailscale_ipv4("100.64.bad"));
        assert!(!is_tailscale_ipv4("100.64.1"));
        assert!(parse_rfc1918_ipv4("192.168.1.2").is_some());
        assert!(parse_rfc1918_ipv4("172.16.0.1").is_some());
        assert!(parse_rfc1918_ipv4("10.0.0.1").is_some());
        assert!(parse_rfc1918_ipv4("192.168.bad").is_none());
        assert!(parse_rfc1918_ipv4("172.16.bad").is_none());
        assert!(parse_rfc1918_ipv4("10.bad").is_none());
    }

    #[test]
    fn ice_path_label_classifies_only_complete_ipv4() {
        let table = json!([
            { "isRelayCandidate": false, "hasIpAddress": true, "ipClass": "tailscale-ipv4", "useFallbackCandidateType": false, "staticLabel": "tailscale" },
            { "isRelayCandidate": false, "hasIpAddress": true, "ipClass": "private-lan", "useFallbackCandidateType": false, "staticLabel": "lan" },
            { "isRelayCandidate": false, "hasIpAddress": true, "ipClass": "public-ipv4", "useFallbackCandidateType": false, "staticLabel": "public" }
        ]);
        let label = |remote_ip: &str| {
            mac_mac_remote_window_ice_path_label_chips()
                .run(
                    &DEFAULT_MAC_COLD_POLICY,
                    MacValueRequest {
                        table: table.clone(),
                        input: json!({
                            "candidateType": "host",
                            "remoteCandidateType": "host",
                            "remoteIp": remote_ip,
                            "localIp": ""
                        }),
                    },
                )
                .unwrap()
        };
        assert_eq!(label("100.64.1.2"), json!("tailscale"));
        assert_eq!(label("192.168.1.2"), json!("lan"));
        assert_eq!(label("100.64.bad"), json!("public"));
        assert_eq!(label("192.168.bad"), json!("public"));
    }

