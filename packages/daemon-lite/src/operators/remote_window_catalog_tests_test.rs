
    use super::*;

    #[test]
    fn catalog_request_checks_mux_scope_before_queueing_http() {
        let catalog = RemoteWindowCatalog::new(0);
        let mut requests = CatalogRequests::default();
        let grant = (true, true, None);
        for (rules, facts) in [
            (CATALOG_READ, (true, false, None)),
            (CATALOG_READ, (false, true, None)),
            (CATALOG_READ, (true, true, Some(false))),
            (&[][..], grant),
            (&[grant, grant][..], grant),
        ] {
            let error = requests.submit_with(&catalog, "r1", None, rules, facts).unwrap_err();
            assert_eq!(error["payload"]["message"]["payload"]["requestId"], "r1");
            assert!(requests.0.is_empty());
        }
        requests.submit_with(&catalog, "r2", None, CATALOG_READ, grant).unwrap();
        requests.submit_with(&catalog, "r3", Some("a".into()), CATALOG_READ, (true, true, Some(true))).unwrap();
        assert_eq!(requests.0.len(), 2);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn relay_serves_control_while_catalog_is_pending_and_cancels_on_close() {
        use crate::operators::{
            delivery::DeliveryManager, media_bridge::MediaBridge, pty::PtyManager,
            transfer::TransferManager,
        };
        use tokio::{io::AsyncReadExt, sync::mpsc, time::timeout};
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let catalog = RemoteWindowCatalog::new(listener.local_addr().unwrap().port());
        let (tx, rx) = mpsc::channel(8);
        let (output, mut replies) = mpsc::channel(8);
        let peer = tokio::spawn(crate::skeleton::ws::run_relay_mux_peer(
            "fixture".into(),
            "host".into(),
            Arc::new(PtyManager::new().unwrap()),
            MediaBridge::new_for_test_duplex(Arc::new(|| panic!("unexpected media connection"))),
            catalog,
            TransferManager::new(&root),
            DeliveryManager::new(&root),
            rx,
            output,
        ));
        let result = timeout(Duration::from_secs(2), async {
            tx.send(
                json!({"type":"mux-hello","payload":{"version":1,"clientInstanceId":"fixture"}}),
            )
            .await
            .unwrap();
            assert_eq!(replies.recv().await.unwrap().1["type"], "mux-ready");
            tx.send(json!({"type":"mux-target-message","payload":{"message":{
                "type":"remote-window-targets-request","payload":{"requestId":"held"}
            }}}))
            .await
            .unwrap();
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            assert!(socket.read(&mut buf).await.unwrap() > 0);
            tx.send(json!({"type":"mux-ping","payload":{"sentAt":1}}))
                .await
                .unwrap();
            assert_eq!(replies.recv().await.unwrap().1["type"], "mux-pong");
            drop(tx);
            peer.await.unwrap();
            assert!(replies.recv().await.is_none());
            assert_eq!(socket.read(&mut buf).await.unwrap(), 0);
        })
        .await;
        std::fs::remove_dir_all(root).unwrap();
        result.expect("relay control was blocked by the catalog");
    }

    #[test]
    fn manifest_projects_only_declared_geometry_policies() {
        let mut row = json!({"windowId":"12","pid":7,
            "ownerName":"Google Chrome","appBundleId":"com.google.Chrome",
            "frame":{"x":0,"y":0,"width":300,"height":200}});
        let legacy = build_manifest_from_window(&row, "now").unwrap();
        for field in [
            "geometryPolicy",
            "workspaceAtlas",
            "workspaceAtlasSlots",
            "workspaceTransactions",
            "sourcePixelWidth",
            "sourcePixelHeight",
        ] {
            assert!(legacy.get(field).is_none());
        }
        row["sourcePixelWidth"] = json!(600);
        row["sourcePixelHeight"] = json!(400);
        let native = build_manifest_from_window(&row, "now").unwrap();
        assert_eq!(native["sourcePixelWidth"], 600);
        assert_eq!(native["sourcePixelHeight"], 400);
        assert_eq!(native["videoTarget"]["windowBoundsTopLeftPx"]["width"], 300);
        for policy in ["adapt", "preserve"] {
            row["workspaceTransactions"] = json!(true);
            row["workspaceAtlas"] = json!(policy == "adapt");
            row["workspaceAtlasSlots"] = json!(policy == "adapt");
            row["geometryPolicy"] = json!(policy);
            let target = build_manifest_from_window(&row, "now").unwrap();
            assert_eq!(target["workspaceAtlas"] == true, policy == "adapt");
            assert_eq!(target["workspaceAtlasSlots"] == true, policy == "adapt");
            assert_eq!(target["workspaceTransactions"], true);
            assert_eq!(target["geometryPolicy"], policy);
            assert_eq!(target["streamTargetId"], "app-window:7:12");
            assert_eq!(target["videoTarget"]["kind"], "app-window");
            assert_eq!(target["videoTarget"]["appBundleId"], "com.google.Chrome");
            assert_eq!(target["videoTarget"]["ownerName"], "Google Chrome");
        }
    }

    #[tokio::test]
    async fn a_lost_desktop_replaces_the_previous_catalog_with_a_correlated_error() {
        use axum::{routing::get, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let visible = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let initial = Arc::clone(&visible);
        let app = Router::new().route(
            "/api/targets",
            get(move || {
                let online = initial.load(std::sync::atomic::Ordering::Relaxed);
                async move {
                    if online {
                        return Json(json!({"windows": [{"windowId":"12","pid":7,
                        "frame":{"x":0,"y":0,"width":300,"height":200}}]}));
                    }
                    Json(
                        json!({"windows": [], "error": "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE",
                    "message": "Windows 采集进程没有可用的交互桌面"}),
                    )
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let catalog = RemoteWindowCatalog::new(port);
        let first = catalog.list_targets("r0").await;
        assert_eq!(first["type"], "remote-window-targets-response");
        assert_eq!(
            first["payload"]["targets"][0]["videoTarget"]["windowId"],
            "12"
        );
        visible.store(false, std::sync::atomic::Ordering::Relaxed);
        let reply = catalog.list_targets("r1").await;
        server.abort();
        assert_eq!(reply["type"], "remote-window-error");
        assert_eq!(reply["payload"]["requestId"], "r1");
        assert_eq!(
            reply["payload"]["code"],
            "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE"
        );
        assert_eq!(
            reply["payload"]["message"],
            "Windows 采集进程没有可用的交互桌面"
        );
    }

    #[tokio::test]
    async fn forwards_active_groups_into_targets_response() {
        use axum::{routing::get, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app = Router::new().route(
            "/api/targets",
            get(|| async {
                Json(json!({
                    "windows": [{
                        "windowId": "12",
                        "pid": 7,
                        "frame": {"x": 0, "y": 0, "width": 300, "height": 200}
                    }],
                    "activeGroups": [{
                        "groupId": "app-group:-11:1:0",
                        "kind": "app-group",
                        "title": "App 组合 (2 个窗口)",
                        "subscriberCount": 1,
                        "streamIds": ["s1"],
                        "width": 1800,
                        "height": 1000,
                        "fps": 30,
                        "bitrateBps": 8000000,
                        "members": []
                    }]
                }))
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let catalog = RemoteWindowCatalog::new(port);
        let reply = catalog.list_targets("r-groups").await;
        server.abort();
        assert_eq!(reply["type"], "remote-window-targets-response");
        assert_eq!(reply["payload"]["activeGroups"][0]["groupId"], "app-group:-11:1:0");
        assert_eq!(reply["payload"]["activeGroups"][0]["kind"], "app-group");
    }

