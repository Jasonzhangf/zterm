
    use super::*;

    #[test]
    fn normalizes_ports() {
        let run = |port: Option<f64>| {
            bridge_endpoint_normalize_port_chips()
                .run(
                    &DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY,
                    BridgeEndpointNormalizePortRequest { port },
                )
                .unwrap()
                .port
        };
        assert_eq!(run(Some(40807.9)), 40807);
        assert_eq!(run(Some(0.0)), 3333);
        assert_eq!(run(Some(-1.0)), 3333);
        assert_eq!(run(Some(f64::NAN)), 3333);
        assert_eq!(run(None), 3333);
    }

    #[test]
    fn parses_plain_hosts_and_embeds_ports() {
        let run = |host: &str, port: Option<f64>| {
            bridge_endpoint_resolve_plain_chips()
                .run(
                    &DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY,
                    BridgeEndpointResolvePlainRequest {
                        bridge_host: host.to_string(),
                        bridge_port: port,
                    },
                )
                .unwrap()
        };
        let bare = run("  100.127.23.27:40807  ", Some(3333.0));
        assert_eq!(bare.normalized_host, "100.127.23.27");
        assert_eq!(bare.effective_port, 40807);
        assert_eq!(bare.display_endpoint, "100.127.23.27:40807");
        assert_eq!(bare.key, "100.127.23.27:40807");

        let ipv6 = run("[fe80::1]:9999", Some(3333.0));
        assert_eq!(ipv6.normalized_host, "[fe80::1]");
        assert_eq!(ipv6.effective_port, 9999);
        assert_eq!(ipv6.display_endpoint, "[fe80::1]:9999");

        let empty = run("   ", Some(4444.0));
        assert_eq!(empty.normalized_host, "");
        assert_eq!(empty.display_endpoint, ":4444");
        assert_eq!(empty.key, ":4444");
    }

