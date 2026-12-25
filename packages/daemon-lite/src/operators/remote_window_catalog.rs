include!("generated/remote_window_catalog_tables.rs");
use futures_util::{future::BoxFuture, stream::FuturesOrdered, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

#[cfg(test)]
#[path = "remote_window_catalog_tests_test.rs"]
mod tests;

pub struct RemoteWindowCatalog {
    media_port: u16,
    http_client: reqwest::Client,
    unlock: Option<Arc<crate::operators::windows_unlock::WindowsUnlockManager>>,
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
    pub fn new(media_port: u16) -> Arc<Self> {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .expect("build media catalog HTTP client");
        Arc::new(Self {
            media_port,
            http_client,
            unlock: None,
        })
    }

    pub fn with_unlock(
        media_port: u16,
        unlock: Arc<crate::operators::windows_unlock::WindowsUnlockManager>,
    ) -> Arc<Self> {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .expect("build media catalog HTTP client");
        Arc::new(Self {
            media_port,
            http_client,
            unlock: Some(unlock),
        })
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
            Ok(value) => value,
            Err(e) => {
                eprintln!("media catalog request failed: {e}");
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
    } else if cfg!(target_os = "linux") {
        "X11"
    } else {
        "ScreenCaptureKit"
    };
    let default_coord_space = if cfg!(target_os = "windows") {
        "windows-top-left-px"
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
    let mut video_target = json!({
        "kind": "app-window",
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
        "streamTargetId": format!("app-window:{pid}:{window_id}"),
        "videoTarget": video_target,
        "inputTarget": { "kind": "app-window" },
        "streamMode": "interactive",
        "focusPolicy": "bring-to-focus",
        "inputRoute": "os-event",
        "capture": capture,
    });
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
