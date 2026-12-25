
    use super::*;

    #[test]
    fn parses_endpoint_hosts_and_ports() {
        assert_eq!(parse_endpoint_host(Some("wss://192.168.1.25:8765/ws?x=1")).unwrap().host, "192.168.1.25");
        assert_eq!(parse_endpoint_host(Some("MyBox.TailNet.TS.NET:443")).unwrap().host, "mybox.tailnet.ts.net");
        assert_eq!(parse_endpoint_host(Some("[fd7a:115c:a1e0::42]:8765")).unwrap().host, "fd7a:115c:a1e0::42");
        assert_eq!(parse_endpoint_host(Some("   ")).unwrap().host, "");
        assert_eq!(parse_endpoint_host(None).unwrap().host, "");
    }

    #[test]
    fn classifies_private_lan_and_loopback_hosts() {
        assert!(is_private_lan_ipv4_host(Some("192.168.1.2")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("10.0.0.9")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("172.20.1.2")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("127.0.0.1")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("169.254.1.2")).unwrap().is_private_lan);
        assert!(!is_private_lan_ipv4_host(Some("172.32.0.1")).unwrap().is_private_lan);
        assert!(!is_private_lan_ipv4_host(Some("203.0.113.5")).unwrap().is_private_lan);
        assert!(is_loopback_host(Some("localhost")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("foo.localhost")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("localhost:8765")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("127.1.2.3")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("[::1]:8765")).unwrap().is_loopback);
        assert!(!is_loopback_host(Some("127.999.1.1")).unwrap().is_loopback);
        assert!(!is_loopback_host(Some("example.com")).unwrap().is_loopback);
        assert!(!is_private_lan_ipv4_host(Some("192.168.bad")).unwrap().is_private_lan);
        assert!(!is_private_lan_ipv4_host(Some("10.bad")).unwrap().is_private_lan);
        assert!(!is_tailscale_cgnat_ipv4("100.64.bad"));
        assert!(is_tailscale_cgnat_ipv4("100.64.1.2"));
        assert!(!is_tailscale_cgnat_ipv4("100.128.1.2"));
    }

    #[test]
    fn splits_endpoint_hosts_and_validates_ports() {
        let ipv4 = split_endpoint_host_port(Some("192.168.1.2:3333")).unwrap();
        assert!(ipv4.valid);
        assert_eq!(ipv4.host, "192.168.1.2");
        assert_eq!(ipv4.port, Some(3333));
        let ipv6 = split_endpoint_host_port(Some("[fd7a:115c:a1e0::42]:8765")).unwrap();
        assert!(ipv6.valid);
        assert_eq!(ipv6.host, "fd7a:115c:a1e0::42");
        assert_eq!(ipv6.port, Some(8765));
        let bare = split_endpoint_host_port(Some("macstudio.tailnet.ts.net")).unwrap();
        assert!(bare.valid);
        assert_eq!(bare.host, "macstudio.tailnet.ts.net");
        assert_eq!(bare.port, None);
        let bare_ipv6 = split_endpoint_host_port(Some("fd7a:115c:a1e0::42")).unwrap();
        assert!(bare_ipv6.valid);
        assert_eq!(bare_ipv6.host, "fd7a:115c:a1e0::42");
        assert_eq!(bare_ipv6.port, None);
        assert!(!split_endpoint_host_port(Some("host:99999")).unwrap().valid);
        assert!(!split_endpoint_host_port(Some("host:bad")).unwrap().valid);
        assert!(!split_endpoint_host_port(Some("   ")).unwrap().valid);
    }

