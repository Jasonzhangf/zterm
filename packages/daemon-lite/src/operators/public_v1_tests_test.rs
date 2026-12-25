
    use super::*;
    use crate::config::DaemonConfig;
    use tokio::net::TcpListener;

    fn test_cfg(dir: &Path, id: &str, token: &str) -> DaemonConfig {
        DaemonConfig {
            zterm_dir: dir.to_path_buf(),
            config_path: dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 0,
            auth_token: token.to_string(),
            daemon_host_id: id.to_string(),
            device_id: id.to_string(),
            relay: None,
            storage: None,
        }
    }

    #[tokio::test]
    async fn dual_rust_daemon_public_v1_blackbox_e2e() {
        let base_dir = std::env::temp_dir().join(format!("zterm-rs-v1-e2e-{}", uuid::Uuid::new_v4()));
        let dir_a = base_dir.join("a");
        let dir_b = base_dir.join("b");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();

        let listener_a = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_a = listener_a.local_addr().unwrap().port();
        let listener_b = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_b = listener_b.local_addr().unwrap().port();

        let rt_a = PublicV1Runtime::new(&test_cfg(&dir_a, "dev-a", "tok-a"), port_a);
        let rt_b = PublicV1Runtime::new(&test_cfg(&dir_b, "dev-b", "tok-b"), port_b);

        let app_a = v1_router(Arc::clone(&rt_a));
        let app_b = v1_router(Arc::clone(&rt_b));

        let srv_a = tokio::spawn(async move { axum::serve(listener_a, app_a).await.unwrap() });
        let srv_b = tokio::spawn(async move { axum::serve(listener_b, app_b).await.unwrap() });

        // 1. Verify runtime discovery file exists with mode 0600
        assert!(rt_a.runtime_file_path.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&rt_a.runtime_file_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let client = reqwest::Client::new();

        // 2. Unauthorized rejected, authorized health passes
        let unauth = client
            .get(format!("http://127.0.0.1:{port_a}/v1/health"))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let health: Value = client
            .get(format!("http://127.0.0.1:{port_a}/v1/health"))
            .bearer_auth("tok-a")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(health["ok"], true);
        assert_eq!(health["deviceId"], "dev-a");

        // 3. Send to B while humanagent is NOT registered on B -> target_app_offline (durable_queue)
        let queued_res: Value = client
            .post(format!("http://127.0.0.1:{port_a}/v1/messages/send"))
            .bearer_auth("tok-a")
            .json(&json!({
                "targetDeviceId": "dev-b",
                "peerBaseUrl": format!("http://127.0.0.1:{port_b}"),
                "envelope": {
                    "sourceAppId": "humanagent",
                    "targetAppId": "humanagent",
                    "topic": "ticket.create",
                    "contentType": "application/json",
                    "body": { "ticketId": "T-1" },
                    "deliveryMode": "durable_queue",
                    "ttlMs": 60000
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(queued_res["status"], "target_app_offline");
        assert_eq!(queued_res["queued"], true);
        let msg_id_1 = queued_res["messageId"].as_str().unwrap().to_string();

        // 4. Register humanagent on B -> queued message transitions to delivered and is readable via status/ack/consume
        let reg_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/apps/register"))
            .bearer_auth("tok-b")
            .json(&json!({
                "appId": "humanagent",
                "instanceId": "ha-b-1",
                "version": "0.1.0",
                "protocolVersion": 1,
                "capabilities": ["ticket.v1"],
                "leaseTtlMs": 60000
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(reg_b["ok"], true);

        let st_b: Value = client
            .get(format!("http://127.0.0.1:{port_b}/v1/messages/{msg_id_1}/status"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(st_b["message"]["status"], "delivered");
        assert_eq!(st_b["message"]["envelope"]["body"]["ticketId"], "T-1");

        // 5. Ack & consume on B
        let ack_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/messages/{msg_id_1}/ack"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(ack_b["message"]["acked"], true);

        let cons_b: Value = client
            .post(format!("http://127.0.0.1:{port_b}/v1/messages/{msg_id_1}/consume"))
            .bearer_auth("tok-b")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(cons_b["message"]["consumed"], true);

        // 6. Send to unreachable peer with fail_fast -> peer_unreachable, queued=false
        let unreach: Value = client
            .post(format!("http://127.0.0.1:{port_a}/v1/messages/send"))
            .bearer_auth("tok-a")
            .json(&json!({
                "targetDeviceId": "dev-offline",
                "envelope": {
                    "sourceAppId": "humanagent",
                    "targetAppId": "humanagent",
                    "body": "ping",
                    "deliveryMode": "fail_fast"
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(unreach["status"], "peer_unreachable");
        assert_eq!(unreach["queued"], false);

        srv_a.abort();
        srv_b.abort();
        let _ = fs::remove_dir_all(&base_dir);
    }

    #[tokio::test]
    async fn app_lease_ontology_chips_enforce_transitions_ownership_and_population_cap() {
        use crate::config::ontology::{app_lease_chip, AppLeaseOp, MAX_REGISTERED_APP_LEASES};

        let tmp = std::env::temp_dir().join(format!("zterm-app-lease-onto-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let rt = PublicV1Runtime::new(&test_cfg(&tmp, "dev-onto", "tok-onto"), 19999);

        let chip = app_lease_chip().expect("app_lease_chip");
        assert_eq!(
            chip.ownership
                .keys(&json!({ "daemonHostId": "dev-onto", "appId": "humanagent" })),
            Ok(("dev-onto", "humanagent"))
        );

        // Heartbeat on unregistered app must be refused before write
        let missing_hb = rt
            .apply_app_lease(
                AppLeaseOp::Heartbeat,
                "humanagent".into(),
                "inst-1".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .expect_err("unregistered heartbeat must fail");
        assert!(missing_hb.starts_with("NOT_FOUND:"));

        // Empty identity rejected by transition guard
        let empty_id = rt
            .apply_app_lease(
                AppLeaseOp::Register,
                "  ".into(),
                "inst-1".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .expect_err("empty app_id must fail");
        assert!(empty_id.starts_with("INVALID_REQUEST:"));

        // Register up to MAX_REGISTERED_APP_LEASES (64) succeeds
        for i in 0..MAX_REGISTERED_APP_LEASES {
            let (app, ttl) = rt
                .apply_app_lease(
                    AppLeaseOp::Register,
                    format!("app-{i}"),
                    "inst-0".into(),
                    Some("1.0.0".into()),
                    Some(1),
                    None,
                    None,
                    None,
                    Some(30_000),
                )
                .expect("lease within 0..64 population cap");
            assert_eq!(app.status, "online");
            assert_eq!(ttl, 30_000);
        }

        // Re-registering or heartbeating an existing lease at capacity (64) still succeeds
        let (hb_app, _) = rt
            .apply_app_lease(
                AppLeaseOp::Heartbeat,
                "app-0".into(),
                "inst-0".into(),
                None,
                None,
                Some("busy".into()),
                None,
                None,
                None,
            )
            .expect("heartbeat at cap succeeds");
        assert_eq!(hb_app.status, "busy");

        // 65th distinct lease must be rejected by BoundRelation::check_count BEFORE write
        let over_cap = rt
            .apply_app_lease(
                AppLeaseOp::Register,
                "app-overflow".into(),
                "inst-0".into(),
                None,
                None,
                None,
                None,
                None,
                None,
            )
            .expect_err("65th app lease must be rejected by Ontology cardinality");
        assert_eq!(over_cap, "ONTOLOGY_CARDINALITY_MISMATCH");
        assert_eq!(rt.registered_apps_snapshot().len(), MAX_REGISTERED_APP_LEASES);

        let _ = fs::remove_dir_all(&tmp);
    }

