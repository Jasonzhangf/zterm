
    use super::*;
    use crate::config::StorageConfig;

    #[test]
    fn parses_global_network_policy_update_envelope() {
        let ok = json!({
            "type": "global-network-policy-update",
            "payload": {
                "schemaVersion": 1,
                "primaryNetwork": "WAN",
                "updatedAtMs": 123456789
            }
        });
        assert_eq!(
            parse_global_network_policy_update(&ok),
            Some(("wan".to_string(), 123456789))
        );
        let bad = json!({
            "type": "global-network-policy-update",
            "payload": { "primaryNetwork": "invalid" }
        });
        assert_eq!(parse_global_network_policy_update(&bad), None);
    }

    #[test]
    fn storage_registered_app_emits_zterm_storage_metadata() {
        let base_dir = std::env::temp_dir().join(format!("zterm-daemon-lite-storage-{}", uuid::Uuid::new_v4()));
        let cfg = DaemonConfig {
            zterm_dir: base_dir.clone(),
            config_path: base_dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 3333,
            auth_token: String::new(),
            daemon_host_id: "t2s".to_string(),
            device_id: "t2s".to_string(),
            relay: None,
            storage: Some(StorageConfig {
                role: "storage".to_string(),
                storage_kind: "nas".to_string(),
                default_root_path: "/tmp/zfsv3/nvme11/data/zterm-hub".to_string(),
                share_subdir: "share".to_string(),
                mount_hint: Some("~/Mounts/t2s-nvme11/zterm-hub".to_string()),
                label: Some("T2S NAS".to_string()),
            }),
        };
        let app = build_storage_registered_app(&cfg, "2026-12-18T00:00:00Z").expect("storage app");
        let serialized = serde_json::to_value(&app).expect("serialize");
        assert_eq!(serialized["appId"], "zterm-storage");
        assert_eq!(serialized["capabilities"], json!(["file-hub-storage", "nas-share"]));
        assert_eq!(serialized["metadata"]["role"], "storage");
        assert_eq!(serialized["metadata"]["storageKind"], "nas");
        assert_eq!(serialized["metadata"]["defaultStorageRoot"], "/tmp/zfsv3/nvme11/data/zterm-hub");
        assert_eq!(serialized["metadata"]["shareSubdir"], "share");
    }

    #[test]
    fn relay_raw_json_envelope_matches_value_envelope_and_backoff_table_steps() {
        let raw_msg: Arc<str> = Arc::from(r#"{"type":"mux-pong","payload":{"sentAt":42}}"#);
        let env_raw = format_relay_signal_envelope("peer-\"1\"", RelaySignalPayload::RawJson(raw_msg));
        let parsed_raw: Value = serde_json::from_str(&env_raw).expect("valid raw envelope json");
        let env_val = format_relay_signal_envelope(
            "peer-\"1\"",
            RelaySignalPayload::Value(json!({"type":"mux-pong","payload":{"sentAt":42}})),
        );
        let parsed_val: Value = serde_json::from_str(&env_val).expect("valid value envelope json");
        assert_eq!(parsed_raw, parsed_val);

        assert_eq!(resolve_relay_reconnect_delay_ms(0), 500);
        assert_eq!(resolve_relay_reconnect_delay_ms(1), 1_000);
        assert_eq!(resolve_relay_reconnect_delay_ms(2), 2_000);
        assert_eq!(resolve_relay_reconnect_delay_ms(3), 3_000);
        assert_eq!(resolve_relay_reconnect_delay_ms(10), 3_000);

        assert_eq!(to_ws_url("http://127.0.0.1:9000/", "ws/host").unwrap(), "ws://127.0.0.1:9000/ws/host");
        assert_eq!(to_ws_url("https://relay.example/", "ws/host").unwrap(), "wss://relay.example/ws/host");
        assert_eq!(to_ws_url("ws://relay.example/", "ws/host").unwrap(), "ws://relay.example/ws/host");
    }

    #[test]
    fn media_app_capabilities_advertise_hevc_only_on_macos() {
        let mac_caps = build_media_app_capabilities("macos");
        assert!(mac_caps.contains(&"remote-window-stream".to_string()));
        assert!(mac_caps.contains(&"codec:h264".to_string()));
        assert!(mac_caps.contains(&"codec:hevc".to_string()));
        assert!(mac_caps.contains(&"codec-negotiation:v1".to_string()));

        for other in ["windows", "linux"] {
            let caps = build_media_app_capabilities(other);
            assert!(caps.contains(&"codec:h264".to_string()));
            assert!(caps.contains(&"codec-negotiation:v1".to_string()));
            assert!(!caps.contains(&"codec:hevc".to_string()), "{other} must not advertise codec:hevc");
        }
    }

    #[tokio::test]
    async fn media_bridge_fetch_stream_control_reads_schema_and_detects_digest_change() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let rev = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(1));
        let rev_srv = std::sync::Arc::clone(&rev);
        let server = tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let r = rev_srv.load(std::sync::atomic::Ordering::Relaxed);
                let digest = if r == 1 { "digest-v1" } else { "digest-v2" };
                let body = json!({
                    "ok": true,
                    "streamControl": {
                        "schemaVersion": 1,
                        "revision": r,
                        "digest": digest,
                        "capabilities": ["remote-window-stream", "codec:h264", "host-stream-control:v1"],
                        "groupControls": [],
                        "streamControls": [],
                        "virtualDisplayPresets": []
                    }
                })
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        let bridge = MediaBridge::new_for_test_port(port);
        let (caps1, ctrl1, dig1) = bridge.fetch_stream_control().await.expect("first streamControl");
        assert!(caps1.contains(&"host-stream-control:v1".to_string()));
        assert_eq!(ctrl1["schemaVersion"], 1);
        assert_eq!(dig1, "digest-v1");
        rev.store(2, std::sync::atomic::Ordering::Relaxed);
        let (_, _, dig2) = bridge.fetch_stream_control().await.expect("second streamControl");
        assert_eq!(dig2, "digest-v2");
        assert_ne!(dig1, dig2);
        let _ = server.await;
    }

