
    use super::*;
    use crate::config::{DaemonConfig, StorageConfig};
    use crate::skeleton::public_v1_http::v1_router;
    use axum::{routing::get, Router};
    use std::sync::Arc;
    use tokio::net::TcpListener;

    fn test_cfg(dir: &Path, id: &str, token: &str, storage: Option<StorageConfig>) -> DaemonConfig {
        DaemonConfig {
            zterm_dir: dir.to_path_buf(),
            config_path: dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 0,
            auth_token: token.to_string(),
            daemon_host_id: id.to_string(),
            device_id: id.to_string(),
            relay: None,
            storage,
        }
    }

    #[test]
    fn decision_tables_and_path_guards() {
        assert_eq!(
            select_file_hub_backend_choice(true, false, false, false, false),
            FileHubBackendChoice::ExplicitMountOverride
        );
        assert_eq!(
            select_file_hub_backend_choice(false, true, false, false, false),
            FileHubBackendChoice::LocalStorageNode
        );
        assert_eq!(
            select_file_hub_backend_choice(false, false, true, false, true),
            FileHubBackendChoice::LocalMount
        );
        assert_eq!(
            select_file_hub_backend_choice(false, false, false, false, true),
            FileHubBackendChoice::RemoteStoragePeer
        );
        assert_eq!(
            select_file_hub_backend_choice(false, false, false, true, true),
            FileHubBackendChoice::Unconfigured
        );

        assert_eq!(
            select_file_hub_upload_mode(true, true, false, false),
            FileHubUploadMode::LocalPathCopy
        );
        assert_eq!(
            select_file_hub_upload_mode(true, false, true, false),
            FileHubUploadMode::InlineBase64
        );
        assert_eq!(
            select_file_hub_upload_mode(true, false, false, false),
            FileHubUploadMode::InvalidMissingPayload
        );
        assert_eq!(
            select_file_hub_upload_mode(false, false, false, true),
            FileHubUploadMode::RawStreamChunked
        );
        assert_eq!(
            select_file_hub_upload_mode(false, false, false, false),
            FileHubUploadMode::RawStreamSingle
        );

        assert!(resolve_safe_rel_path(Path::new("/hub"), "../escape").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "/etc/passwd").is_err());
        assert!(resolve_safe_rel_path(Path::new("/hub"), "share\\bad").is_err());
        assert_eq!(
            resolve_safe_rel_path(Path::new("/hub"), "share/ok.txt").unwrap(),
            PathBuf::from("/hub/share/ok.txt")
        );
        assert_eq!(normalize_share_segment(Some("../bad")), "share");
        assert_eq!(normalize_share_segment(Some("shared")), "shared");
    }

    #[test]
    fn ontology_chip_enforces_transitions_and_ownership() {
        let chip = file_hub_chip().expect("file_hub_chip");
        assert_eq!(
            chip.ownership
                .keys(&json!({ "daemonHostId": "h1", "itemId": "hub-1" })),
            Ok(("h1", "hub-1"))
        );
        assert!(chip
            .transitions
            .transition(
                FileHubState::Missing,
                FileHubOp::Publish,
                &FileHubTransitionFacts {
                    has_file_name: false,
                    has_storage_backend: true,
                },
            )
            .is_err());
        assert!(chip
            .transitions
            .transition(
                FileHubState::Missing,
                FileHubOp::Publish,
                &FileHubTransitionFacts {
                    has_file_name: true,
                    has_storage_backend: false,
                },
            )
            .is_err());
        assert_eq!(
            chip.transitions.transition(
                FileHubState::Missing,
                FileHubOp::Publish,
                &FileHubTransitionFacts {
                    has_file_name: true,
                    has_storage_backend: true,
                },
            ),
            Ok(FileHubState::Active)
        );
        assert_eq!(
            chip.transitions.transition(
                FileHubState::Active,
                FileHubOp::Delete,
                &FileHubTransitionFacts {
                    has_file_name: true,
                    has_storage_backend: true,
                },
            ),
            Ok(FileHubState::Deleted)
        );
    }

    #[tokio::test]
    async fn local_file_hub_v1_http_and_sse_e2e() {
        let base_dir = std::env::temp_dir().join(format!("zterm-fh-e2e-{}", uuid::Uuid::new_v4()));
        let daemon_dir = base_dir.join("daemon");
        let storage_root = base_dir.join("hub-root");
        let src_dir = base_dir.join("src");
        let pull_dir = base_dir.join("pulled");
        std::fs::create_dir_all(&daemon_dir).unwrap();
        std::fs::create_dir_all(storage_root.join("share")).unwrap();
        std::fs::create_dir_all(&src_dir).unwrap();

        let src_file = src_dir.join("from-disk.txt");
        std::fs::write(&src_file, b"hello-from-disk").unwrap();
        std::fs::write(storage_root.join("share").join("preexisting.txt"), b"raw").unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let storage = StorageConfig {
            role: "storage".to_string(),
            storage_kind: "nas".to_string(),
            default_root_path: storage_root.display().to_string(),
            share_subdir: "share".to_string(),
            mount_hint: None,
            label: Some("Test NAS".to_string()),
        };
        let rt = PublicV1Runtime::new(&test_cfg(&daemon_dir, "dev-local", "tok-local", Some(storage)), port);
        let sse_rx_fut = {
            let mut rx = rt.sse_tx.subscribe();
            tokio::spawn(async move {
                let mut seen = Vec::new();
                while seen.len() < 2 {
                    match tokio::time::timeout(Duration::from_secs(3), rx.recv()).await {
                        Ok(Ok(ev)) => {
                            if ev.event_name == "file_hub_item" || ev.event_name == "file_hub_item_removed" {
                                seen.push((ev.event_name, ev.target_app_id));
                            }
                        }
                        _ => break,
                    }
                }
                seen
            })
        };

        let app = v1_router(Arc::clone(&rt));
        let srv = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{port}");

        // 1. Unauthorized rejected
        assert_eq!(
            client.get(format!("{base}/v1/file-hub/items")).send().await.unwrap().status(),
            reqwest::StatusCode::UNAUTHORIZED
        );

        // 2. Health includes file-hub.v1
        let health: Value = client
            .get(format!("{base}/v1/health"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(health["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "file-hub.v1"));

        // 3. Config PUT + GET
        let put_cfg: Value = client
            .put(format!("{base}/v1/file-hub/config"))
            .bearer_auth("tok-local")
            .json(&json!({
                "schemaVersion": 1,
                "defaultStorageDeviceId": "dev-local",
                "defaultStorageRoot": storage_root.display().to_string(),
                "shareDirName": "share",
                "registeredStorageDevices": [{
                    "deviceId": "dev-local",
                    "displayName": "Test NAS",
                    "storageKind": "nas",
                    "defaultRootPath": storage_root.display().to_string(),
                    "shareDirName": "share"
                }]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(put_cfg["ok"], true);

        // 4. Raw streaming upload + collision-safe duplicate
        let up1: Value = client
            .post(format!(
                "{base}/v1/file-hub/items?fileName=report.txt&sourceAppId=humanagent&targetAppId=humanagent&message=first"
            ))
            .bearer_auth("tok-local")
            .body(b"0123456789abcdef".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up1["ok"], true);
        let id1 = up1["item"]["itemId"].as_str().unwrap().to_string();
        assert_eq!(up1["item"]["hubRelPath"], "share/report.txt");

        let up_dup: Value = client
            .post(format!("{base}/v1/file-hub/items?fileName=report.txt&notify=0"))
            .bearer_auth("tok-local")
            .body(b"second".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_ne!(up_dup["item"]["hubRelPath"], "share/report.txt");

        // 5. Chunked upload + conflict guard
        let conflict = client
            .post(format!("{base}/v1/file-hub/items?uploadId=chk1&offset=10&fileName=chunked.bin&notify=0"))
            .bearer_auth("tok-local")
            .body(b"bad".to_vec())
            .send()
            .await
            .unwrap();
        assert_eq!(conflict.status(), reqwest::StatusCode::CONFLICT);

        let c1: Value = client
            .post(format!("{base}/v1/file-hub/items?uploadId=chk1&offset=0&totalBytes=10&isFinal=0&fileName=chunked.bin&notify=0"))
            .bearer_auth("tok-local")
            .body(b"hello".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(c1["complete"], false);
        let c2: Value = client
            .post(format!("{base}/v1/file-hub/items?uploadId=chk1&offset=5&totalBytes=10&isFinal=1&fileName=chunked.bin&notify=0"))
            .bearer_auth("tok-local")
            .body(b"world".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(c2["complete"], true);
        assert_eq!(c2["item"]["bytes"], 10);

        // 6. JSON filePath + JSON base64 uploads
        let up_fp: Value = client
            .post(format!("{base}/v1/file-hub/items"))
            .bearer_auth("tok-local")
            .json(&json!({ "filePath": src_file.display().to_string(), "notify": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up_fp["ok"], true);
        assert_eq!(up_fp["item"]["bytes"], 15);

        let b64 = base64::engine::general_purpose::STANDARD.encode(b"b64-data");
        let up_b64: Value = client
            .post(format!("{base}/v1/file-hub/items"))
            .bearer_auth("tok-local")
            .json(&json!({ "fileName": "inline.bin", "contentBase64": b64, "notify": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up_b64["ok"], true);
        assert_eq!(up_b64["item"]["bytes"], 8);

        // 7. List merges untracked file in share/
        let list: Value = client
            .get(format!("{base}/v1/file-hub/items"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(list["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["itemId"] == "share:preexisting.txt"));

        // 8. Content Range 206 + HEAD
        let head_resp = client
            .head(format!("{base}/v1/file-hub/items/{id1}/content"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap();
        assert_eq!(head_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(head_resp.headers().get("content-length").unwrap(), "16");

        let range_resp = client
            .get(format!("{base}/v1/file-hub/items/{id1}/content"))
            .bearer_auth("tok-local")
            .header("Range", "bytes=0-3")
            .send()
            .await
            .unwrap();
        assert_eq!(range_resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(range_resp.bytes().await.unwrap().as_ref(), b"0123");

        // 9. Pull with SHA-256 verification
        let pull: Value = client
            .post(format!("{base}/v1/file-hub/items/{id1}/pull"))
            .bearer_auth("tok-local")
            .json(&json!({ "outDir": pull_dir.display().to_string(), "verifySha256": true }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(pull["ok"], true);
        assert_eq!(pull["verified"], true);
        assert_eq!(std::fs::read(pull_dir.join("report.txt")).unwrap(), b"0123456789abcdef");

        // 10. Delete removes file + manifest entry + emits SSE
        let del: Value = client
            .delete(format!("{base}/v1/file-hub/items/{id1}"))
            .bearer_auth("tok-local")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(del["ok"], true);
        assert!(!storage_root.join("share").join("report.txt").exists());

        let events = sse_rx_fut.await.unwrap();
        assert!(events.iter().any(|(name, tgt)| name == "file_hub_item" && tgt.as_deref() == Some("humanagent")));
        assert!(events.iter().any(|(name, tgt)| name == "file_hub_item_removed" && tgt.as_deref() == Some("humanagent")));

        srv.abort();
        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[tokio::test]
    async fn dual_daemon_remote_storage_proxy_and_notification_e2e() {
        let base_dir = std::env::temp_dir().join(format!("zterm-fh-dual-{}", uuid::Uuid::new_v4()));
        let dir_a = base_dir.join("a");
        let dir_b = base_dir.join("b");
        let storage_b = base_dir.join("nas-b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        std::fs::create_dir_all(storage_b.join("share")).unwrap();

        let listener_a = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_a = listener_a.local_addr().unwrap().port();
        let listener_b = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port_b = listener_b.local_addr().unwrap().port();
        let relay_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let relay_port = relay_listener.local_addr().unwrap().port();

        let storage_b_cfg = StorageConfig {
            role: "storage".to_string(),
            storage_kind: "nas".to_string(),
            default_root_path: storage_b.display().to_string(),
            share_subdir: "share".to_string(),
            mount_hint: None,
            label: Some("Node B NAS".to_string()),
        };

        let rt_a = PublicV1Runtime::new(&test_cfg(&dir_a, "dev-a", "tok-a", None), port_a);
        let rt_b = PublicV1Runtime::new(&test_cfg(&dir_b, "dev-b", "tok-b", Some(storage_b_cfg)), port_b);

        // Mock Relay serving /api/directory and /api/file-hub/config
        let dir_payload = json!({
            "ok": true,
            "directory": {
                "devices": [{
                    "deviceId": "dev-b",
                    "deviceName": "Node B",
                    "daemon": {
                        "hostId": "dev-b",
                        "presence": { "connected": true },
                        "endpoints": [
                            {
                                "id": "lan:b-dead",
                                "kind": "lan",
                                "host": "127.0.0.1",
                                "port": 1,
                                "authToken": "tok-b"
                            },
                            {
                                "id": "ts:b-live",
                                "kind": "tailscale",
                                "host": "127.0.0.1",
                                "port": port_b,
                                "authToken": "tok-b"
                            }
                        ],
                        "apps": [{
                            "appId": "zterm-storage",
                            "instanceId": "storage-node",
                            "capabilities": ["file-hub-storage"],
                            "metadata": {
                                "storageKind": "nas",
                                "defaultStorageRoot": storage_b.display().to_string(),
                                "shareSubdir": "share",
                                "label": "Node B NAS"
                            }
                        }]
                    }
                }]
            }
        });
        let dir_clone = dir_payload.clone();
        let relay_app = Router::new()
            .route(
                "/api/directory",
                get(move || {
                    let d = dir_clone.clone();
                    async move { Json(d) }
                }),
            )
            .route(
                "/api/file-hub/config",
                get(|| async { Json(json!({ "ok": true, "config": AccountFileHubConfig::default() })) }),
            );
        let srv_relay = tokio::spawn(async move { axum::serve(relay_listener, relay_app).await.unwrap() });
        let rt_a_srv = Arc::clone(&rt_a);
        let srv_a = tokio::spawn(async move { axum::serve(listener_a, v1_router(rt_a_srv)).await.unwrap() });
        // Register humanagent on B and subscribe SSE before upload
        rt_a.update_relay_auth(
            format!("http://127.0.0.1:{relay_port}"),
            "relay-tok".to_string(),
            None,
            None,
            None,
            true,
        );
        let mut b_sse = rt_b.sse_tx.subscribe();
        let rt_b_srv = Arc::clone(&rt_b);
        let srv_b = tokio::spawn(async move { axum::serve(listener_b, v1_router(rt_b_srv)).await.unwrap() });

        let client = reqwest::Client::new();
        let _ = client
            .post(format!("http://127.0.0.1:{port_b}/v1/apps/register"))
            .bearer_auth("tok-b")
            .json(&json!({
                "appId": "humanagent",
                "instanceId": "ha-b",
                "version": "0.1.0",
                "protocolVersion": 1,
                "capabilities": ["file-hub.v1"],
                "leaseTtlMs": 60000
            }))
            .send()
            .await
            .unwrap();

        // A uploads file proxied to B's storage and targets humanagent on dev-b
        let up: Value = client
            .post(format!(
                "http://127.0.0.1:{port_a}/v1/file-hub/items?fileName=cross.txt&sourceAppId=humanagent&targetAppId=humanagent&targetDevices=dev-b"
            ))
            .bearer_auth("tok-a")
            .body(b"cross-machine-payload".to_vec())
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(up["ok"], true);
        let item_id = up["item"]["itemId"].as_str().unwrap().to_string();
        assert!(storage_b.join("share").join("cross.txt").exists());

        // B receives file_hub_item SSE event
        let mut got_notify = false;
        for _ in 0..10 {
            if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_secs(2), b_sse.recv()).await {
                if ev.event_name == "file_hub_item" && ev.target_app_id.as_deref() == Some("humanagent") {
                    got_notify = true;
                    break;
                }
            }
        }
        assert!(got_notify, "target app on B must receive file_hub_item notification");

        // A lists & downloads from B via proxy
        let content = client
            .get(format!("http://127.0.0.1:{port_a}/v1/file-hub/items/{item_id}/content"))
            .bearer_auth("tok-a")
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(content.as_ref(), b"cross-machine-payload");

        let _ = client
            .delete(format!("http://127.0.0.1:{port_a}/v1/file-hub/items/{item_id}"))
            .bearer_auth("tok-a")
            .send()
            .await
            .unwrap();
        assert!(!storage_b.join("share").join("cross.txt").exists());

        srv_a.abort();
        srv_b.abort();
        srv_relay.abort();
        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn ttl_param_uses_appsdk_duration_operator_with_business_semantics() {
        assert_eq!(parse_ttl_ms_param(None, None).unwrap(), Some(DEFAULT_FILE_HUB_TTL_MS));
        assert_eq!(parse_ttl_ms_param(Some("  "), None).unwrap(), Some(DEFAULT_FILE_HUB_TTL_MS));
        assert_eq!(parse_ttl_ms_param(Some("0"), None).unwrap(), None);
        assert_eq!(parse_ttl_ms_param(Some("none"), None).unwrap(), None);
        assert_eq!(parse_ttl_ms_param(Some("NEVER"), None).unwrap(), None);
        assert_eq!(parse_ttl_ms_param(Some("60"), None).unwrap(), Some(60));
        assert_eq!(parse_ttl_ms_param(Some("15s"), None).unwrap(), Some(15_000));
        assert_eq!(parse_ttl_ms_param(Some("30M"), None).unwrap(), Some(1_800_000));
        assert_eq!(parse_ttl_ms_param(Some("48h"), None).unwrap(), Some(172_800_000));
        assert_eq!(parse_ttl_ms_param(Some("7d"), None).unwrap(), Some(604_800_000));
        assert_eq!(parse_ttl_ms_param(Some("250ms"), None).unwrap(), Some(250));
        assert_eq!(parse_ttl_ms_param(Some("ignored"), Some(0)).unwrap(), None);
        assert_eq!(parse_ttl_ms_param(Some("ignored"), Some(1234)).unwrap(), Some(1234));
        assert!(parse_ttl_ms_param(Some("bad"), None).is_err());
        assert!(parse_ttl_ms_param(Some("15x"), None).is_err());
        assert!(parse_ttl_ms_param(Some("18446744073709551615s"), None).is_err());
    }

    #[tokio::test]
    async fn mpsc_byte_stream_preserves_bytes_pointer_identity() {
        let original = bytes::Bytes::from_static(b"zero-copy-file-hub-chunk");
        let expected_ptr = original.as_ptr();
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<bytes::Bytes, std::io::Error>>(2);
        tx.send(Ok(original)).await.expect("send chunk");
        drop(tx);

        let mut stream = MpscByteStream { rx };
        let received = stream
            .next()
            .await
            .expect("stream item")
            .expect("stream ok");
        assert_eq!(received.as_ptr(), expected_ptr);
        assert_eq!(received.as_ref(), b"zero-copy-file-hub-chunk");
        assert!(stream.next().await.is_none());
    }

