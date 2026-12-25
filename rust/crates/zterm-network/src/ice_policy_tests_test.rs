
    use super::*;

    #[test]
    fn private_and_tailscale_ipv4_reject_malformed_inputs() {
        assert_eq!(parse_private_lan_ipv4("192.168.1.2"), Some([192, 168, 1, 2]));
        assert_eq!(parse_private_lan_ipv4("172.31.255.4"), Some([172, 31, 255, 4]));
        assert_eq!(parse_private_lan_ipv4("10.0.1.9"), Some([10, 0, 1, 9]));
        assert_eq!(parse_private_lan_ipv4("172.32.0.1"), None);
        assert_eq!(parse_private_lan_ipv4("192.168.bad"), None);
        assert!(is_tailscale_cgnat_ip("100.64.1.2"));
        assert!(!is_tailscale_cgnat_ip("100.64.bad"));
        assert!(!is_tailscale_cgnat_ip("100.128.1.2"));
        assert!(is_lan_direct_pair_str(
            "(local) udp host 192.168.99.120:62129 <-> (remote) udp host 192.168.99.214:53624"
        ));
        assert!(!is_lan_direct_pair_str(
            "(local) udp host 192.168.99.120:62129 <-> (remote) udp host 192.168.bad:53624"
        ));
    }

