include!("generated/remote_window_catalog_tables.rs");
use futures_util::{future::BoxFuture, stream::FuturesOrdered, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

#[cfg(test)]
mod tests {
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
        use crate::skeleton::relay::RelaySignalPayload;
        use tokio::{io::AsyncReadExt, sync::mpsc, time::timeout};
        fn signal_json(payload: RelaySignalPayload) -> Value {
            match payload {
                RelaySignalPayload::Value(value) => value,
                RelaySignalPayload::RawJson(raw) => {
                    serde_json::from_str(&raw).expect("relay signal raw json must parse")
                }
            }
        }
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
            assert_eq!(signal_json(replies.recv().await.unwrap().1)["type"], "mux-ready");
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
            assert_eq!(signal_json(replies.recv().await.unwrap().1)["type"], "mux-pong");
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

    #[test]
    fn manifest_preserves_android_display_fields_and_keeps_desktop_defaults() {
        let android_row = json!({
            "kind": "android-display",
            "windowId": "display-0",
            "pid": 0,
            "title": "Android Screen",
            "captureSource": "AndroidMediaProjection",
            "coordinateSpace": "android-display-px",
            "displayRotationDeg": 90,
            "secureSurfaceBlocked": true,
            "frame": { "x": 0, "y": 0, "width": 1080, "height": 2400 }
        });
        let manifest = build_manifest_from_window(&android_row, "now").unwrap();
        assert_eq!(manifest["streamTargetId"], "android-display:0:display-0");
        assert_eq!(manifest["videoTarget"]["kind"], "android-display");
        assert_eq!(manifest["inputTarget"]["kind"], "android-display");
        assert_eq!(manifest["capture"]["source"], "AndroidMediaProjection");
        assert_eq!(manifest["capture"]["coordinateSpace"], "android-display-px");
        assert_eq!(manifest["displayRotationDeg"], 90);
        assert_eq!(manifest["secureSurfaceBlocked"], true);

        let root_row = json!({
            "videoTargetKind": "android-display",
            "streamTargetId": "android-display:primary",
            "windowId": "0",
            "pid": 1,
            "captureSource": "AndroidSurfaceControl",
            "coordinateSpace": "android-display-px",
            "displayRotationDeg": 180,
            "secureSurfaceBlocked": false,
            "frame": { "x": 0, "y": 0, "width": 1080, "height": 2400 }
        });
        let root_manifest = build_manifest_from_window(&root_row, "now").unwrap();
        assert_eq!(root_manifest["streamTargetId"], "android-display:primary");
        assert_eq!(root_manifest["capture"]["source"], "AndroidSurfaceControl");
        assert_eq!(root_manifest["displayRotationDeg"], 180);
        assert_eq!(root_manifest["secureSurfaceBlocked"], false);

        let desktop_row = json!({
            "windowId": "12",
            "pid": 7,
            "frame": { "x": 0, "y": 0, "width": 300, "height": 200 }
        });
        let desktop_manifest = build_manifest_from_window(&desktop_row, "now").unwrap();
        assert_eq!(desktop_manifest["videoTarget"]["kind"], "app-window");
        assert_eq!(desktop_manifest["inputTarget"]["kind"], "app-window");
        assert!(desktop_manifest.get("displayRotationDeg").is_none());
        assert!(desktop_manifest.get("secureSurfaceBlocked").is_none());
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

    #[tokio::test]
    async fn recovers_hung_sidecar_after_repeated_catalog_timeouts() {
        let dir = std::env::temp_dir().join(format!("zterm-catalog-hung-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake_bin = dir.join("fake-media-rs");
        std::fs::write(&fake_bin, "#!/bin/sh\nsleep 30\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fake_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let hung_server = tokio::spawn(async move {
            loop {
                if let Ok((sock, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let _held = sock;
                        tokio::time::sleep(Duration::from_secs(30)).await;
                    });
                }
            }
        });
        let bridge = crate::operators::media_bridge::MediaBridge::new_for_hung_test(
            fake_bin,
            port,
            Duration::from_millis(120),
        );
        bridge.ensure_running();
        let initial_pid = bridge.child_pid().expect("initial sidecar pid");
        let catalog = Arc::new(RemoteWindowCatalog {
            media_port: port,
            http_client: reqwest::Client::builder()
                .timeout(Duration::from_millis(150))
                .build()
                .unwrap(),
            unlock: None,
            media_bridge: Some(Arc::clone(&bridge)),
        });

        // Failures #1 and #2 must NOT kill the running child process.
        assert_eq!(catalog.list_targets("r1").await["type"], "remote-window-error");
        assert_eq!(bridge.child_pid(), Some(initial_pid));
        assert_eq!(catalog.list_targets("r2").await["type"], "remote-window-error");
        assert_eq!(bridge.child_pid(), Some(initial_pid));

        // Failure #3 probes /api/health, finds it hung, kills initial_pid, and respawns.
        assert_eq!(catalog.list_targets("r3").await["type"], "remote-window-error");
        let replaced_pid = bridge.child_pid().expect("replaced sidecar pid");
        assert_ne!(replaced_pid, initial_pid);

        // Cooldown prevents restart thrashing on immediate subsequent timeouts.
        assert_eq!(catalog.list_targets("r4").await["type"], "remote-window-error");
        assert_eq!(bridge.child_pid(), Some(replaced_pid));

        hung_server.abort();
        bridge.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

pub struct RemoteWindowCatalog {
    media_port: u16,
    http_client: reqwest::Client,
    unlock: Option<Arc<crate::operators::windows_unlock::WindowsUnlockManager>>,
    media_bridge: Option<Arc<crate::operators::media_bridge::MediaBridge>>,
}

// One queue per physical connection. Closing the connection drops all HTTP
// futures, including those still waiting for the media process.
#[derive(Default)]
pub struct CatalogRequests(FuturesOrdered<BoxFuture<'static, Value>>);

// Admitted transport identity, completed mux hello and (on the channel
// lane only) membership in this connection's current channel map.
type CatalogScope = (bool, bool, Option<bool>);

impl CatalogRequests {
    pub fn submit(
        &mut self,
        mux: &crate::skeleton::protocol::MuxConnectionState,
        catalog: &Arc<RemoteWindowCatalog>,
        request_id: &str,
        channel: Option<String>,
    ) -> Result<(), Value> {
        let facts = (
            !mux.transport_id.is_empty(),
            mux.hello_seen,
            channel.as_ref().map(|id| mux.channels.contains_key(id)),
        );
        self.submit_with(catalog, request_id, channel, CATALOG_READ, facts)
    }

    fn submit_with(
        &mut self,
        catalog: &Arc<RemoteWindowCatalog>,
        request_id: &str,
        channel: Option<String>,
        rules: &[CatalogScope],
        facts: CatalogScope,
    ) -> Result<(), Value> {
        let wrap = move |message: Value| match channel {
            Some(id) => {
                json!({"type":"mux-channel-message","payload":{"channelId":id,"message":message}})
            }
            None => json!({"type":"mux-target-message","payload":{"message":message}}),
        };
        if let Err(code) = table_engine::authorize(
            rules, |row| *row == facts, |_| true, "catalog_scope_denied", |_| Ok(()),
        ) {
            return Err(wrap(json!({"type":"remote-window-error","payload":{
                "requestId":request_id,"code":code,"message":"当前会话未获准读取主机窗口目录。"
            }})));
        }
        if self.0.len() >= 8 {
            return Err(wrap(json!({"type":"remote-window-error","payload":{
                "requestId":request_id,"code":"remote_window_catalog_busy","message":"主机窗口列表请求过多"
            }})));
        }
        let catalog = Arc::clone(catalog);
        let id = request_id.to_owned();
        self.0.push_back(Box::pin(
            async move { wrap(catalog.list_targets(&id).await) },
        ));
        Ok(())
    }

    pub async fn reply(&mut self) -> Value {
        match self.0.next().await {
            Some(reply) => reply,
            None => std::future::pending().await,
        }
    }
}

impl RemoteWindowCatalog {
    fn build(
        media_port: u16,
        unlock: Option<Arc<crate::operators::windows_unlock::WindowsUnlockManager>>,
        media_bridge: Option<Arc<crate::operators::media_bridge::MediaBridge>>,
    ) -> Arc<Self> {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .expect("build media catalog HTTP client");
        Arc::new(Self {
            media_port,
            http_client,
            unlock,
            media_bridge,
        })
    }

    pub fn new(media_port: u16) -> Arc<Self> {
        Self::build(media_port, None, None)
    }

    pub fn with_unlock(
        media_port: u16,
        unlock: Arc<crate::operators::windows_unlock::WindowsUnlockManager>,
    ) -> Arc<Self> {
        Self::build(media_port, Some(unlock), None)
    }

    pub fn with_unlock_and_media(
        media_port: u16,
        unlock: Arc<crate::operators::windows_unlock::WindowsUnlockManager>,
        media_bridge: Arc<crate::operators::media_bridge::MediaBridge>,
    ) -> Arc<Self> {
        Self::build(media_port, Some(unlock), Some(media_bridge))
    }

    async fn list_targets(&self, request_id: &str) -> Value {
        // The media process owns the snapshot and its lifetime.
        let error = |code: &str, message: &str| {
            json!({
                "type": "remote-window-error",
                "payload": {"requestId": request_id, "code": code, "message": message}
            })
        };
        let locked_desktop_error = |message: &str, st: Option<crate::operators::windows_unlock::UnlockStatus>| {
            let mut payload = json!({
                "requestId": request_id,
                "code": "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE",
                "message": message,
                "unlockSupported": cfg!(windows),
            });
            if let Some(st) = st {
                payload["hasSavedCredential"] = json!(st.has_saved_credential);
                payload["autoUnlockEnabled"] = json!(st.auto_unlock_enabled);
                payload["username"] = json!(st.username);
            }
            json!({
                "type": "remote-window-error",
                "payload": payload,
            })
        };
        let mut parsed_res = self.read_catalog().await;
        let is_locked_payload = |v: &Value| {
            v.get("error").and_then(Value::as_str) == Some("WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE")
        };
        let needs_unlock = match &parsed_res {
            Err(_) => cfg!(windows) && !crate::operators::media_bridge::has_interactive_window_station(),
            Ok(v) => is_locked_payload(v),
        };
        if needs_unlock {
            if let Some(ref unlock) = self.unlock {
                if unlock.try_auto_unlock_if_enabled().await {
                    parsed_res = self.read_catalog().await;
                }
            }
        }
        let parsed = match parsed_res {
            Ok(value) => {
                if let Some(ref media_bridge) = self.media_bridge {
                    media_bridge.record_catalog_success();
                }
                value
            }
            Err(e) => {
                eprintln!("media catalog request failed: {e}");
                if let Some(ref media_bridge) = self.media_bridge {
                    if media_bridge.report_catalog_failure_and_recover().await {
                        tokio::time::sleep(Duration::from_millis(300)).await;
                        if let Ok(recovered) = self.read_catalog().await {
                            media_bridge.record_catalog_success();
                            return self.build_targets_response(request_id, recovered, &error, &locked_desktop_error).await;
                        }
                    }
                }
                if cfg!(windows) && !crate::operators::media_bridge::has_interactive_window_station() {
                    let st = if let Some(ref unlock) = self.unlock {
                        Some(unlock.status().await)
                    } else {
                        None
                    };
                    return locked_desktop_error("Windows 当前已锁屏或未登录交互桌面", st);
                }
                return error(
                    "remote_window_catalog_unavailable",
                    "无法读取主机的串流窗口列表",
                );
            }
        };
        self.build_targets_response(request_id, parsed, &error, &locked_desktop_error).await
    }

    async fn build_targets_response(
        &self,
        request_id: &str,
        parsed: Value,
        error: &impl Fn(&str, &str) -> Value,
        locked_desktop_error: &impl Fn(&str, Option<crate::operators::windows_unlock::UnlockStatus>) -> Value,
    ) -> Value {
        if let Some(code) = parsed.get("error").and_then(Value::as_str) {
            let msg = parsed
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or(code);
            if code == "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE" && self.unlock.is_some() {
                let st = self.unlock.as_ref().unwrap().status().await;
                return locked_desktop_error(msg, Some(st));
            }
            return error(code, msg);
        }
        let Some(windows) = parsed.get("windows").and_then(Value::as_array) else {
            return error(
                "remote_window_catalog_invalid",
                "主机返回的串流窗口列表格式错误",
            );
        };
        let now = chrono::Utc::now().to_rfc3339();
        let targets: Vec<_> = windows
            .iter()
            .filter_map(|w| build_manifest_from_window(w, &now))
            .collect();
        let active_groups = parsed
            .get("activeGroups")
            .cloned()
            .unwrap_or_else(|| json!([]));
        json!({
            "type": "remote-window-targets-response",
            "payload": {"requestId": request_id, "targets": targets, "activeGroups": active_groups}
        })
    }

    async fn read_catalog(&self) -> reqwest::Result<Value> {
        let url = format!("http://127.0.0.1:{}/api/targets", self.media_port);
        self.http_client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await
    }
}

fn build_manifest_from_window(w: &Value, now: &str) -> Option<Value> {
    let window_id = w.get("windowId")?.as_str()?;
    let pid = w.get("pid").and_then(|v| v.as_i64()).unwrap_or(0);
    let app_bundle_id = w.get("appBundleId").and_then(|v| v.as_str()).unwrap_or("");
    let owner_name = w.get("ownerName").and_then(|v| v.as_str()).unwrap_or("");
    let title = w
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            if !owner_name.is_empty() {
                Some(owner_name)
            } else {
                None
            }
        })
        .unwrap_or(window_id);
    let frame = w.get("frame")?.clone();
    let default_source = if cfg!(target_os = "windows") {
        "PrintWindow"
    } else if cfg!(target_os = "android") {
        "AndroidMediaProjection"
    } else if cfg!(target_os = "linux") {
        "X11"
    } else {
        "ScreenCaptureKit"
    };
    let default_coord_space = if cfg!(target_os = "windows") {
        "windows-top-left-px"
    } else if cfg!(target_os = "android") {
        "android-display-px"
    } else if cfg!(target_os = "linux") {
        "x11-root-px"
    } else {
        "macos-top-left-px"
    };
    let mut capture = json!({
        "source": w.get("captureSource").and_then(Value::as_str).unwrap_or(default_source),
        "coordinateSpace": w.get("coordinateSpace").and_then(Value::as_str).unwrap_or(default_coord_space),
        "scale": 1,
        "createdAt": now,
    });
    if let Some(did) = w.get("displayId").and_then(|v| v.as_str()) {
        capture["displayId"] = json!(did);
    }
    if let Some(db) = w.get("displayBoundsTopLeftPx") {
        capture["displayBoundsTopLeftPx"] = db.clone();
    }
    let target_kind = w
        .get("videoTargetKind")
        .or_else(|| w.get("kind"))
        .and_then(Value::as_str)
        .filter(|k| *k == "android-display" || *k == "app-window")
        .unwrap_or("app-window");
    let stream_target_id = w
        .get("streamTargetId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{target_kind}:{pid}:{window_id}"));
    let mut video_target = json!({
        "kind": target_kind,
        "appBundleId": app_bundle_id,
        "pid": pid,
        "windowId": window_id,
        "title": title,
        "windowBoundsTopLeftPx": frame,
        "cropRectTopLeftPx": frame,
    });
    if !owner_name.is_empty() {
        video_target["ownerName"] = json!(owner_name);
    }
    if let Some(is_on_screen) = w.get("isOnScreen").and_then(Value::as_bool) {
        video_target["isOnScreen"] = json!(is_on_screen);
    }
    let mut manifest = json!({
        "streamTargetId": stream_target_id,
        "videoTarget": video_target,
        "inputTarget": { "kind": target_kind },
        "streamMode": "interactive",
        "focusPolicy": "bring-to-focus",
        "inputRoute": "os-event",
        "capture": capture,
    });
    if let Some(rot) = w
        .get("displayRotationDeg")
        .and_then(Value::as_u64)
        .filter(|d| matches!(d, 0 | 90 | 180 | 270))
    {
        manifest["displayRotationDeg"] = json!(rot);
    }
    if let Some(blocked) = w.get("secureSurfaceBlocked").and_then(Value::as_bool) {
        manifest["secureSurfaceBlocked"] = json!(blocked);
    }
    if let Some(policy @ ("adapt" | "preserve")) = w.get("geometryPolicy").and_then(Value::as_str) {
        manifest["geometryPolicy"] = json!(policy);
    }
    if w["workspaceAtlas"] == true {
        manifest["workspaceAtlas"] = json!(true);
    }
    if let (Some(width), Some(height)) = (w["sourcePixelWidth"].as_u64(), w["sourcePixelHeight"].as_u64()) {
        manifest["sourcePixelWidth"] = json!(width);
        manifest["sourcePixelHeight"] = json!(height);
    }
    if w["workspaceAtlasSlots"] == true {
        manifest["workspaceAtlasSlots"] = json!(true);
    }
    if w["workspaceTransactions"] == true {
        manifest["workspaceTransactions"] = json!(true);
    }
    Some(manifest)
}
