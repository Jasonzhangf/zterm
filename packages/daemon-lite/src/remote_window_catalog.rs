use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct RemoteWindowCatalog {
    media_port: u16,
    http_client: reqwest::Client,
    cached_targets: Mutex<Vec<Value>>,
}

impl RemoteWindowCatalog {
    pub fn new(media_port: u16) -> Arc<Self> {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let catalog = Arc::new(Self {
            media_port,
            http_client,
            cached_targets: Mutex::new(Vec::new()),
        });
        let bg = Arc::clone(&catalog);
        tokio::spawn(async move {
            bg.refresh_once().await;
            let mut interval = tokio::time::interval(Duration::from_secs(5));
            loop {
                interval.tick().await;
                bg.refresh_once().await;
            }
        });
        catalog
    }

    pub async fn list_targets(&self, request_id: &str) -> Value {
        let current = self.cached_targets.lock().unwrap().clone();
        let targets = if current.is_empty() {
            self.refresh_once().await;
            self.cached_targets.lock().unwrap().clone()
        } else {
            current
        };
        json!({
            "requestId": request_id,
            "targets": targets,
        })
    }

    async fn refresh_once(&self) {
        let url = format!("http://127.0.0.1:{}/api/targets", self.media_port);
        let Ok(resp) = self.http_client.get(&url).send().await else {
            return;
        };
        if !resp.status().is_success() {
            return;
        }
        let Ok(parsed) = resp.json::<Value>().await else {
            return;
        };
        let now = chrono::Utc::now().to_rfc3339();
        let mut out = Vec::new();
        if let Some(windows) = parsed.get("windows").and_then(|v| v.as_array()) {
            for w in windows {
                if let Some(m) = build_manifest_from_window(w, &now) {
                    out.push(m);
                }
            }
        }
        *self.cached_targets.lock().unwrap() = out;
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
        .or_else(|| if !owner_name.is_empty() { Some(owner_name) } else { None })
        .unwrap_or(window_id);
    let frame = w.get("frame")?.clone();
    let mut capture = json!({
        "source": w.get("captureSource").and_then(Value::as_str).unwrap_or("ScreenCaptureKit"),
        "coordinateSpace": w.get("coordinateSpace").and_then(Value::as_str).unwrap_or("macos-top-left-px"),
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
    Some(json!({
        "streamTargetId": format!("app-window:{pid}:{window_id}"),
        "videoTarget": video_target,
        "inputTarget": { "kind": "app-window" },
        "streamMode": "interactive",
        "focusPolicy": "bring-to-focus",
        "inputRoute": "os-event",
        "capture": capture,
    }))
}
