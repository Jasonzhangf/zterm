
    use super::*;

    #[test]
    fn parses_stun_xor_mapped_ipv4_response() {
        let txn_id = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        // XOR port 45678 ^ 0x2112, IP 38.76.197.22 ^ [0x21, 0x12, 0xA4, 0x42]
        let xport = (45678u16 ^ 0x2112).to_be_bytes();
        let xip = [38 ^ 0x21, 76 ^ 0x12, 197 ^ 0xA4, 22 ^ 0x42];
        let mut pkt = vec![
            0x01, 0x01, 0x00, 12, // Binding Success Response, len 12
            0x21, 0x12, 0xA4, 0x42, // Magic Cookie
        ];
        pkt.extend_from_slice(&txn_id);
        pkt.extend_from_slice(&[0x00, 0x20, 0x00, 0x08, 0x00, 0x01]); // XOR-MAPPED-ADDRESS, len 8, IPv4
        pkt.extend_from_slice(&xport);
        pkt.extend_from_slice(&xip);

        assert_eq!(
            parse_stun_xor_mapped_ipv4(&pkt, &txn_id),
            Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::new(38, 76, 197, 22)), 45678))
        );
    }

    #[test]
    fn rejects_mismatched_stun_txn_id() {
        let txn_id = [1u8; 12];
        let mut pkt = vec![0x01, 0x01, 0x00, 0x00, 0x21, 0x12, 0xA4, 0x42];
        pkt.extend_from_slice(&[2u8; 12]);
        assert_eq!(parse_stun_xor_mapped_ipv4(&pkt, &txn_id), None);
    }

    #[test]
    fn parses_wrtc_relay_candidate() {
        let s = "candidate:1255221804 1 udp 41885439 159.75.134.56 49219 typ relay raddr 0.0.0.0 rport 0 generation 0 ufrag JrUT network-id 1 network-cost 50";
        let res = Candidate::from_sdp_string(s);
        println!("PARSED: {res:?}");
        assert!(res.is_ok(), "failed: {res:?}");
    }

    #[tokio::test]
    async fn abort_tasks_on_drop_releases_udp_socket_without_packets() {
        let sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.expect("bind udp"));
        let weak = Arc::downgrade(&sock);
        {
            let task_sock = Arc::clone(&sock);
            let handle = tokio::spawn(async move {
                let mut buf = [0u8; 64];
                let _ = task_sock.recv_from(&mut buf).await;
            });
            let _guard = AbortTasksOnDrop(vec![handle]);
            tokio::task::yield_now().await;
        }
        drop(sock);
        for _ in 0..20 {
            if weak.strong_count() == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(weak.strong_count(), 0, "UDP recv task must release socket on drop");
    }

    #[tokio::test]
    async fn udp_recv_task_forwards_bytes_packets_over_loopback() {
        let recv_sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.expect("bind recv"));
        let local_addr = recv_sock.local_addr().expect("recv local addr");
        let send_sock = UdpSocket::bind("127.0.0.1:0").await.expect("bind send");
        let sender_addr = send_sock.local_addr().expect("send local addr");

        let (pkt_tx, mut pkt_rx) = mpsc::channel::<(SocketAddr, SocketAddr, Bytes)>(8);
        let _guard = AbortTasksOnDrop(vec![spawn_udp_recv_task(local_addr, recv_sock, pkt_tx)]);

        let payload1 = b"stun-probe-bytes";
        let payload2 = vec![0xABu8; 1400];
        send_sock.send_to(payload1, local_addr).await.expect("send 1");
        let (dst1, src1, pkt1) = tokio::time::timeout(Duration::from_secs(2), pkt_rx.recv())
            .await
            .expect("recv 1 timeout")
            .expect("recv 1 closed");
        assert_eq!(dst1, local_addr);
        assert_eq!(src1, sender_addr);
        assert_eq!(pkt1.as_ref(), payload1);
        drop(pkt1);

        send_sock.send_to(&payload2, local_addr).await.expect("send 2");
        let (dst2, src2, pkt2) = tokio::time::timeout(Duration::from_secs(2), pkt_rx.recv())
            .await
            .expect("recv 2 timeout")
            .expect("recv 2 closed");
        assert_eq!(dst2, local_addr);
        assert_eq!(src2, sender_addr);
        assert_eq!(pkt2.as_ref(), payload2.as_slice());
    }

