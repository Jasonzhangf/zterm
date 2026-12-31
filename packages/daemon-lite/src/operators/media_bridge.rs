use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    WebSocketStream,
};

const MEDIA_IPC_WS_MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

fn media_ipc_ws_config() -> WebSocketConfig {
    let mut cfg = WebSocketConfig::default();
    cfg.max_frame_size = Some(MEDIA_IPC_WS_MAX_FRAME_BYTES);
    cfg.max_message_size = Some(MEDIA_IPC_WS_MAX_FRAME_BYTES);
    cfg
}
#[cfg(test)]
type TestDuplexConnector = Arc<dyn Fn() -> Result<tokio::io::DuplexStream, String> + Send + Sync>;

const MEDIA_MESSAGE_TYPES: &[&str] = &[
    "remote-window-stream-start-v2-request",
    "remote-window-stream-answer-v2",
    "remote-window-stream-ice-candidate",
    "remote-window-stream-quality-request",
    "remote-window-stream-update-focus",
    "remote-window-stream-switch-target",
    "remote-window-stream-stop-request",
    "remote-window-stream-heartbeat",
    "remote-window-encoder-priority-request",
    "remote-window-stage-relayout-request",
    "remote-window-stage-font-scale-request",
    "remote-window-atlas-bandwidth-set",
    "remote-window-close-request",
    "remote-window-launch-request",
    "remote-window-shortcuts-get-request",
    "remote-window-shortcuts-sync-request",
    "remote-window-move-app-to-display-request",
    "remote-window-input",
    "remote-clipboard-set",
    "remote-clipboard-get",
    "remote-clipboard-paste",
    "virtual-mic-start",
    "virtual-mic-audio",
    "virtual-mic-stop",
    "virtual-mic-ptt-down",
    "virtual-mic-ptt-up",
    "remote-audio-start",
    "remote-audio-stop",
    "remote-window-host-privacy-set",
    "remote-cu-status-request",
    "remote-cu-config-set",
    "remote-cu-claim-request",
    "remote-cu-heartbeat",
    "remote-cu-handoff-request",
    "remote-cu-release-request",
    "remote-cu-abort-request",
    "remote-cu-screenshot-request",
    "remote-cu-tree-request",
    "remote-cu-act-request",
];

pub fn is_media_message(msg_type: &str) -> bool {
    MEDIA_MESSAGE_TYPES.contains(&msg_type)
}

const TARGET_LANE_MEDIA_REPLY_TYPES: &[&str] = &[
    "remote-clipboard-data",
    "remote-clipboard-paste-result",
    "remote-window-shortcuts-state",
    "remote-window-move-app-to-display-result",
    "remote-window-launch-result",
    "virtual-mic-state",
    "remote-audio-state",
    "remote-window-host-privacy-state",
    "remote-window-atlas-layout",
    "remote-window-atlas-expanding",
    "remote-window-stream-offer-v2",
    "remote-window-stream-started",
    "remote-window-stream-ice-candidate",
    "remote-window-stream-status",
    "remote-window-stream-focus-result",
    "remote-window-stream-switched",
    "remote-window-stream-quality-result",
    "remote-window-stream-heartbeat-ack",
    "remote-window-encoder-priority-result",
    "remote-window-stage-layout-state",
    "remote-window-atlas-bandwidth-state",
    "remote-window-input-ack",
    "remote-window-error",
    "remote-window-close-result",
    "remote-window-browser-user-agent-result",
    "remote-window-targets-response",
    "remote-cu-status-response",
    "remote-cu-config-result",
    "remote-cu-claim-result",
    "remote-cu-heartbeat-ack",
    "remote-cu-handoff-result",
    "remote-cu-release-result",
    "remote-cu-abort-result",
    "remote-cu-screenshot-response",
    "remote-cu-tree-response",
    "remote-cu-act-response",
    "remote-cu-event",
];

pub fn is_target_lane_media_reply(msg_type: &str) -> bool {
    TARGET_LANE_MEDIA_REPLY_TYPES.contains(&msg_type)
}

const HUNG_RESTART_FAILURE_THRESHOLD: u32 = 3;
const HUNG_RESTART_COOLDOWN_MS: u64 = 30_000;

pub struct MediaBridge {
    zterm_dir: PathBuf,
    bin_path: PathBuf,
    port: u16,
    ipc_token: String,
    child: Mutex<Option<Child>>,
    /// One IPC owner per transport. Input and focus must preserve the stream's
    /// connection identity and wire order, including across retries.
    sessions: Mutex<HashMap<String, mpsc::Sender<String>>>,
    http_client: reqwest::Client,
    external_media_host: bool,
    skip_spawn_for_test: bool,
    #[cfg_attr(not(windows), allow(dead_code))]
    session0_notice_logged: AtomicBool,
    #[cfg(windows)]
    last_session0_revive_ms: AtomicU64,
    consecutive_catalog_failures: AtomicU32,
    last_unhealthy_restart_ms: AtomicU64,
    connect_attempts_override: Option<usize>,
    #[cfg(test)]
    test_duplex_connector: Option<TestDuplexConnector>,
}

pub fn load_or_create_media_ipc_token(zterm_dir: &std::path::Path) -> String {
    if let Ok(token) = std::env::var("ZTERM_MEDIA_IPC_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let token_path = zterm_dir.join("media-ipc.token");
    if let Ok(raw) = std::fs::read_to_string(&token_path) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let generated = uuid::Uuid::new_v4().to_string().replace('-', "");
    let _ = std::fs::create_dir_all(zterm_dir);
    let _ = std::fs::write(&token_path, format!("{generated}\n"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&token_path, std::fs::Permissions::from_mode(0o600));
    }
    generated
}

#[cfg(windows)]
pub fn has_interactive_window_station() -> bool {
    #[repr(C)]
    #[derive(Default)]
    struct UserObjectFlags {
        inherit: i32,
        reserved: i32,
        flags: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetProcessWindowStation() -> isize;
        fn GetUserObjectInformationW(
            object: isize,
            index: i32,
            info: *mut UserObjectFlags,
            size: u32,
            needed: *mut u32,
        ) -> i32;
    }
    const UOI_FLAGS: i32 = 1;
    const WSF_VISIBLE: u32 = 1;
    let mut flags = UserObjectFlags::default();
    let ok = unsafe {
        GetUserObjectInformationW(
            GetProcessWindowStation(),
            UOI_FLAGS,
            &mut flags,
            std::mem::size_of::<UserObjectFlags>() as u32,
            std::ptr::null_mut(),
        )
    };
    ok != 0 && (flags.flags & WSF_VISIBLE) != 0
}

#[cfg(not(windows))]
pub fn has_interactive_window_station() -> bool {
    true
}

impl MediaBridge {
    pub fn new(zterm_dir: &std::path::Path) -> Arc<Self> {
        let bin_name = if cfg!(windows) {
            "zterm-media-rs.exe"
        } else {
            "zterm-media-rs"
        };
        let bin_path = std::env::var("ZTERM_MEDIA_RS_BIN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                std::env::current_exe()
                    .ok()
                    .and_then(|exe| exe.parent().map(|dir| dir.join(bin_name)))
                    .filter(|p| p.exists())
            })
            .unwrap_or_else(|| zterm_dir.join("bin").join(bin_name));

        let port = std::env::var("ZTERM_MEDIA_RS_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(crate::config::DEFAULT_MEDIA_RS_PORT);

        let ipc_token = load_or_create_media_ipc_token(zterm_dir);

        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_millis(800))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let external_media_host = crate::config::settings::env_flag_enabled("ZTERM_EXTERNAL_MEDIA_HOST");

        let bridge = Arc::new(Self {
            zterm_dir: zterm_dir.to_path_buf(),
            bin_path,
            port,
            ipc_token,
            child: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            http_client,
            external_media_host,
            skip_spawn_for_test: false,
            session0_notice_logged: AtomicBool::new(false),
            #[cfg(windows)]
            last_session0_revive_ms: AtomicU64::new(0),
            consecutive_catalog_failures: AtomicU32::new(0),
            last_unhealthy_restart_ms: AtomicU64::new(0),
            connect_attempts_override: None,
            #[cfg(test)]
            test_duplex_connector: None,
        });

        if !external_media_host
            && std::env::var("ZTERM_RUST_MEDIA_BRIDGE").ok().as_deref() != Some("0")
        {
            bridge.ensure_running();
        }
        bridge
    }

    pub fn is_external_media_host(&self) -> bool {
        self.external_media_host
    }

    pub fn zterm_dir(&self) -> &std::path::Path {
        &self.zterm_dir
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn is_available(&self) -> bool {
        if self.skip_spawn_for_test {
            return true;
        }
        if std::env::var("ZTERM_RUST_MEDIA_BRIDGE").ok().as_deref() == Some("0") {
            return false;
        }
        self.external_media_host || self.bin_path.exists()
    }

    pub fn ensure_running(&self) {
        if self.skip_spawn_for_test || self.external_media_host || !self.is_available() {
            return;
        }
        #[cfg(windows)]
        if !has_interactive_window_station() {
            if !self.session0_notice_logged.swap(true, Ordering::Relaxed) {
                println!(
                    "zterm-daemon running in non-interactive Session 0; expecting interactive zterm-media-rs on port {}",
                    self.port
                );
            }
            let addr = std::net::SocketAddr::from(([127, 0, 0, 1], self.port));
            if std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
                return;
            }
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let prev_ms = self.last_session0_revive_ms.load(Ordering::Relaxed);
            if now_ms.saturating_sub(prev_ms) >= 10_000
                && self
                    .last_session0_revive_ms
                    .compare_exchange(prev_ms, now_ms, Ordering::AcqRel, Ordering::Relaxed)
                    .is_ok()
            {
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                let _ = Command::new("schtasks")
                    .args(["/Run", "/TN", "ZTermMediaAgent"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
            }
            return;
        }
        let mut guard = self.child.lock().unwrap();
        if let Some(ref mut c) = *guard {
            if let Ok(None) = c.try_wait() {
                return;
            }
        }
        match Command::new(&self.bin_path)
            .env("ZTERM_MEDIA_RS_PORT", self.port.to_string())
            .env("ZTERM_MEDIA_IPC_TOKEN", &self.ipc_token)
            .stdin(Stdio::null())
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit())
            .spawn()
        {
            Ok(child) => {
                println!(
                    "zterm-media-rs sidecar started (pid={}, port={})",
                    child.id(),
                    self.port
                );
                *guard = Some(child);
            }
            Err(err) => {
                eprintln!("failed to spawn zterm-media-rs ({}): {err}", self.bin_path.display());
            }
        }
    }

    pub async fn fetch_status(&self) -> Option<Value> {
        if !self.is_available() {
            return None;
        }
        let url = format!("http://127.0.0.1:{}/api/status", self.port);
        let resp = self.http_client.get(&url).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.json::<Value>().await.ok()
    }

    pub fn forward(
        self: &Arc<Self>,
        transport_id: &str,
        message: &Value,
        reply_tx: mpsc::Sender<Value>,
    ) -> bool {
        if !self.is_available() {
            return false;
        }
        let raw = match serde_json::to_string(message) {
            Ok(s) => s,
            Err(_) => return false,
        };

        let mut sessions = self.sessions.lock().unwrap();
        if let Some(tx) = sessions.get(transport_id) {
            // A full queue must not create a competing stream owner.
            return tx.try_send(raw).is_ok();
        }

        self.ensure_running();
        let (tx, mut rx) = mpsc::channel::<String>(256);
        let owner = tx.downgrade();
        let _ = tx.try_send(raw);
        sessions.insert(transport_id.to_string(), tx);
        drop(sessions);

        let bridge = Arc::clone(self);
        let tid = transport_id.to_string();
        let ws_url = format!(
            "ws://127.0.0.1:{}/ws?token={}",
            self.port,
            url::form_urlencoded::byte_serialize(self.ipc_token.as_bytes()).collect::<String>()
        );

        tokio::spawn(async move {
            let mut connected = None;
            for _ in 0..8 {
                match connect_async_with_config(&ws_url, Some(media_ipc_ws_config()), false).await {
                    Ok((stream, _)) => {
                        connected = Some(stream);
                        break;
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(120)).await,
                }
            }
            let Some(ws_stream) = connected else {
                bridge.remove_owner(&tid, &owner);
                return;
            };
            let (mut write, mut read) = ws_stream.split();
            loop {
                tokio::select! {
                    outbound = rx.recv() => {
                        let Some(outbound) = outbound else {
                            let _ = write.send(Message::Close(None)).await;
                            break;
                        };
                        if write.send(Message::Text(outbound)).await.is_err() {
                            break;
                        }
                    }
                    incoming = read.next() => {
                        match incoming {
                            Some(Ok(Message::Text(text))) => {
                                if let Ok(val) = serde_json::from_str::<Value>(&text) {
                                    if reply_tx.send(val).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                            _ => {}
                        }
                    }
                }
            }
            bridge.remove_owner(&tid, &owner);
        });
        true
    }

    fn remove_owner(&self, id: &str, owner: &mpsc::WeakSender<String>) {
        let mut sessions = self.sessions.lock().unwrap();
        if owner.upgrade().is_some_and(|tx| sessions.get(id).is_some_and(|live| tx.same_channel(live))) {
            sessions.remove(id);
        }
    }

    pub fn close_transport(&self, transport_id: &str) {
        self.sessions.lock().unwrap().remove(transport_id);
    }

    pub fn send_one_shot(&self, msg: &Value) -> bool {
        if !self.is_available() {
            return false;
        }
        let Ok(raw) = serde_json::to_string(msg) else {
            return false;
        };
        self.ensure_running();
        let ws_url = format!(
            "ws://127.0.0.1:{}/ws?token={}",
            self.port,
            url::form_urlencoded::byte_serialize(self.ipc_token.as_bytes()).collect::<String>()
        );
        tokio::spawn(async move {
            let mut connected = None;
            for _ in 0..8 {
                match connect_async_with_config(&ws_url, Some(media_ipc_ws_config()), false).await {
                    Ok((stream, _)) => {
                        connected = Some(stream);
                        break;
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(120)).await,
                }
            }
            let Some(ws_stream) = connected else {
                return;
            };
            let (mut write, _read) = ws_stream.split();
            let _ = write.send(Message::Text(raw)).await;
            let _ = write.send(Message::Close(None)).await;
        });
        true
    }


    pub async fn request_paste_with_receipt(
        &self,
        msg: &Value,
        request_id: &str,
        timeout_dur: Duration,
    ) -> Result<(), String> {
        if !self.is_available() {
            return Err("media service is unavailable for remote-window paste".to_string());
        }
        let raw = serde_json::to_string(msg)
            .map_err(|e| format!("failed to serialize remote-clipboard-paste payload: {e}"))?;
        self.ensure_running();
        let ws_url = format!(
            "ws://127.0.0.1:{}/ws?token={}",
            self.port,
            url::form_urlencoded::byte_serialize(self.ipc_token.as_bytes()).collect::<String>()
        );
        #[cfg(test)]
        if let Some(ref connector) = self.test_duplex_connector {
            let stream = connector()?;
            let (ws_stream, _) = tokio_tungstenite::client_async(&ws_url, stream)
                .await
                .map_err(|e| format!("failed WebSocket handshake with media service: {e}"))?;
            return Self::exchange_paste_ws_with_receipt(ws_stream, raw, request_id, timeout_dur).await;
        }
        let attempts = self.connect_attempts_override.unwrap_or(8).max(1);
        let mut connected = None;
        let mut last_err = String::new();
        for idx in 0..attempts {
            match connect_async_with_config(&ws_url, Some(media_ipc_ws_config()), false).await {
                Ok((stream, _)) => {
                    connected = Some(stream);
                    break;
                }
                Err(err) => {
                    last_err = err.to_string();
                    if idx + 1 < attempts {
                        tokio::time::sleep(Duration::from_millis(120)).await;
                    }
                }
            }
        }
        let Some(ws_stream) = connected else {
            return Err(format!(
                "failed to connect to media service on port {}: {last_err}",
                self.port
            ));
        };
        Self::exchange_paste_ws_with_receipt(ws_stream, raw, request_id, timeout_dur).await
    }

    async fn exchange_paste_ws_with_receipt<S>(
        ws_stream: WebSocketStream<S>,
        raw: String,
        request_id: &str,
        timeout_dur: Duration,
    ) -> Result<(), String>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let (mut write, mut read) = ws_stream.split();
        write
            .send(Message::Text(raw))
            .await
            .map_err(|e| format!("failed to deliver remote-clipboard-paste to media service: {e}"))?;

        let wait_receipt = async {
            while let Some(frame) = read.next().await {
                match frame {
                    Ok(Message::Text(text)) => {
                        let Ok(val) = serde_json::from_str::<Value>(&text) else {
                            continue;
                        };
                        if val.get("type").and_then(|v| v.as_str()) != Some("remote-clipboard-paste-result") {
                            continue;
                        }
                        let Some(payload) = val.get("payload") else {
                            continue;
                        };
                        if payload.get("requestId").and_then(|v| v.as_str()) != Some(request_id) {
                            continue;
                        }
                        let ok = payload.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        let _ = write.send(Message::Close(None)).await;
                        if ok {
                            if payload.get("queued").and_then(|v| v.as_bool()) == Some(true) {
                                let reason = payload
                                    .get("reason")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("unknown");
                                let message = payload
                                    .get("message")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                eprintln!(
                                    "[media-bridge] remote-clipboard-paste queued for retry: reason={reason} message={message}"
                                );
                            }
                            return Ok(());
                        }
                        let detail = payload
                            .get("message")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("media service paste execution failed");
                        return Err(detail.to_string());
                    }
                    Ok(Message::Close(_)) => {
                        return Err("media service closed connection before confirming paste completion".to_string());
                    }
                    Err(err) => {
                        return Err(format!("media service connection failed before paste confirmation: {err}"));
                    }
                    _ => {}
                }
            }
            Err("media service disconnected before confirming paste completion".to_string())
        };

        tokio::time::timeout(timeout_dur, wait_receipt)
            .await
            .map_err(|_| "timed out waiting for media service paste completion receipt".to_string())?
    }

    pub async fn fetch_stream_control(&self) -> Option<(Vec<String>, Value, String)> {
        let url = format!("http://127.0.0.1:{}/api/status", self.port);
        let resp = self
            .http_client
            .get(&url)
            .timeout(Duration::from_millis(1500))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let body: Value = resp.json().await.ok()?;
        let stream_control = body.get("streamControl")?.clone();
        if !stream_control.is_object() {
            return None;
        }
        let capabilities = stream_control
            .get("capabilities")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let digest = stream_control
            .get("digest")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        Some((capabilities, stream_control, digest))
    }

    pub async fn apply_network_priority(
        &self,
        primary_network: &str,
        updated_at_ms: u64,
    ) -> Result<(), String> {
        let primary = primary_network.trim().to_ascii_lowercase();
        if primary != "lan" && primary != "wan" {
            return Err(format!("invalid primaryNetwork: {primary_network}"));
        }
        let url = format!("http://127.0.0.1:{}/api/network-priority", self.port);
        let resp = self
            .http_client
            .post(&url)
            .header("x-zterm-ipc-token", &self.ipc_token)
            .json(&serde_json::json!({
                "primaryNetwork": primary,
                "updatedAtMs": updated_at_ms,
            }))
            .timeout(Duration::from_millis(2000))
            .send()
            .await
            .map_err(|e| format!("failed to post network priority to media service: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("media service returned HTTP {}", resp.status()));
        }
        Ok(())
    }

    pub fn record_catalog_success(&self) {
        self.consecutive_catalog_failures.store(0, Ordering::Release);
    }

    pub async fn report_catalog_failure_and_recover(&self) -> bool {
        let failures = self
            .consecutive_catalog_failures
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        if failures < HUNG_RESTART_FAILURE_THRESHOLD
            || self.external_media_host
            || self.skip_spawn_for_test
            || !self.is_available()
        {
            return false;
        }
        let health_url = format!("http://127.0.0.1:{}/api/health", self.port);
        if let Ok(resp) = self.http_client.get(&health_url).send().await {
            if resp.status().is_success() {
                self.record_catalog_success();
                return false;
            }
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let prev_ms = self.last_unhealthy_restart_ms.load(Ordering::Acquire);
        if prev_ms != 0 && now_ms.saturating_sub(prev_ms) < HUNG_RESTART_COOLDOWN_MS {
            return false;
        }
        if self
            .last_unhealthy_restart_ms
            .compare_exchange(prev_ms, now_ms, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }
        eprintln!(
            "zterm-media-rs unresponsive on port {} after {} failures; restarting owned sidecar",
            self.port, failures
        );
        if let Ok(mut guard) = self.child.lock() {
            if let Some(ref mut c) = *guard {
                if let Ok(None) = c.try_wait() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
            *guard = None;
        }
        self.record_catalog_success();
        self.ensure_running();
        true
    }

    #[cfg(test)]
    pub fn new_for_test_port(port: u16) -> Arc<Self> {
        Arc::new(Self {
            zterm_dir: PathBuf::new(),
            bin_path: PathBuf::new(),
            port,
            ipc_token: "test-token".to_string(),
            child: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            http_client: reqwest::Client::new(),
            external_media_host: false,
            skip_spawn_for_test: true,
            session0_notice_logged: AtomicBool::new(false),
            #[cfg(windows)]
            last_session0_revive_ms: AtomicU64::new(0),
            consecutive_catalog_failures: AtomicU32::new(0),
            last_unhealthy_restart_ms: AtomicU64::new(0),
            connect_attempts_override: Some(1),
            test_duplex_connector: None,
        })
    }

    #[cfg(test)]
    pub fn new_external_for_test(port: u16, ipc_token: String) -> Arc<Self> {
        Arc::new(Self {
            zterm_dir: PathBuf::new(),
            bin_path: PathBuf::from("/nonexistent/zterm-media-rs"),
            port,
            ipc_token,
            child: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            http_client: reqwest::Client::new(),
            external_media_host: true,
            skip_spawn_for_test: false,
            session0_notice_logged: AtomicBool::new(false),
            #[cfg(windows)]
            last_session0_revive_ms: AtomicU64::new(0),
            consecutive_catalog_failures: AtomicU32::new(0),
            last_unhealthy_restart_ms: AtomicU64::new(0),
            connect_attempts_override: Some(1),
            test_duplex_connector: None,
        })
    }

    #[cfg(test)]
    pub fn new_for_test_duplex(connector: TestDuplexConnector) -> Arc<Self> {
        Arc::new(Self {
            zterm_dir: PathBuf::new(),
            bin_path: PathBuf::new(),
            port: 3334,
            ipc_token: "test-token".to_string(),
            child: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            http_client: reqwest::Client::new(),
            external_media_host: false,
            skip_spawn_for_test: true,
            session0_notice_logged: AtomicBool::new(false),
            #[cfg(windows)]
            last_session0_revive_ms: AtomicU64::new(0),
            consecutive_catalog_failures: AtomicU32::new(0),
            last_unhealthy_restart_ms: AtomicU64::new(0),
            connect_attempts_override: Some(1),
            test_duplex_connector: Some(connector),
        })
    }

    #[cfg(test)]
    pub(crate) fn new_for_hung_test(bin_path: PathBuf, port: u16, timeout: Duration) -> Arc<Self> {
        Arc::new(Self {
            zterm_dir: bin_path.parent().unwrap_or(std::path::Path::new(".")).to_path_buf(),
            bin_path,
            port,
            ipc_token: "hung-test-token".to_string(),
            child: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            http_client: reqwest::Client::builder()
                .timeout(timeout)
                .build()
                .unwrap(),
            external_media_host: false,
            skip_spawn_for_test: false,
            session0_notice_logged: AtomicBool::new(false),
            #[cfg(windows)]
            last_session0_revive_ms: AtomicU64::new(0),
            consecutive_catalog_failures: AtomicU32::new(0),
            last_unhealthy_restart_ms: AtomicU64::new(0),
            connect_attempts_override: Some(1),
            test_duplex_connector: None,
        })
    }

    #[cfg(test)]
    pub(crate) fn child_pid(&self) -> Option<u32> {
        self.child.lock().ok().and_then(|g| g.as_ref().map(Child::id))
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(ref mut c) = *guard {
                let _ = c.kill();
                let _ = c.wait();
            }
            *guard = None;
        }
    }
}

impl Drop for MediaBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[test]
fn load_or_create_media_ipc_token_persists_and_reuses_file() {
    let dir = std::env::temp_dir().join(format!("zterm-media-token-{}", uuid::Uuid::new_v4()));
    let first = load_or_create_media_ipc_token(&dir);
    assert_eq!(first.len(), 32);
    let second = load_or_create_media_ipc_token(&dir);
    assert_eq!(first, second);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn control_and_input_share_the_same_transport_owner_in_order() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut bridge = MediaBridge::new_for_test_duplex(Arc::new(|| unreachable!()));
    Arc::get_mut(&mut bridge).unwrap().port = listener.local_addr().unwrap().port();
    let (tx, _rx) = mpsc::channel(1);
    let messages = [
        "remote-window-stream-start-v2-request",
        "remote-window-stream-update-focus",
        "remote-window-input",
    ];
    for kind in messages {
        assert!(bridge.forward("session", &serde_json::json!({"type":kind}), tx.clone()));
    }
    tokio::time::timeout(Duration::from_secs(3), async {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
        for kind in messages {
            let frame = socket.next().await.unwrap().unwrap();
            let body: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
            assert_eq!(body["type"], kind);
        }
        bridge.close_transport("session");
        assert!(matches!(socket.next().await, Some(Ok(Message::Close(_)))));
    }).await.expect("media transport did not receive ordered input");
}

#[test]
fn heartbeat_and_encoder_priority_messages_route_to_media_bridge() {
    assert!(is_media_message("remote-window-stream-heartbeat"));
    assert!(is_media_message("remote-window-encoder-priority-request"));
}

#[test]
fn remote_window_atlas_and_stream_replies_use_target_lane() {
    let target_replies = [
        "remote-window-atlas-layout",
        "remote-window-atlas-expanding",
        "remote-window-stream-offer-v2",
        "remote-window-stream-started",
        "remote-window-stream-ice-candidate",
        "remote-window-stream-status",
        "remote-window-stream-focus-result",
        "remote-window-stream-switched",
        "remote-window-stream-quality-result",
        "remote-window-stream-heartbeat-ack",
        "remote-window-encoder-priority-result",
        "remote-window-stage-layout-state",
        "remote-window-input-ack",
        "remote-window-error",
        "remote-window-close-result",
        "remote-window-browser-user-agent-result",
        "remote-window-targets-response",
    ];
    for reply_type in target_replies {
        assert!(
            is_target_lane_media_reply(reply_type),
            "{reply_type} must stay on mux-target-message"
        );
    }
    assert!(!is_target_lane_media_reply("remote-window-answer"));
}

#[test]
fn remote_cu_requests_and_replies_route_through_media_bridge_target_lane() {
    let cu_requests = [
        "remote-cu-status-request",
        "remote-cu-config-set",
        "remote-cu-claim-request",
        "remote-cu-heartbeat",
        "remote-cu-handoff-request",
        "remote-cu-release-request",
        "remote-cu-abort-request",
        "remote-cu-screenshot-request",
        "remote-cu-tree-request",
        "remote-cu-act-request",
    ];
    for req in cu_requests {
        assert!(is_media_message(req), "{req} must route to media bridge");
    }
    let cu_replies = [
        "remote-cu-status-response",
        "remote-cu-config-result",
        "remote-cu-claim-result",
        "remote-cu-heartbeat-ack",
        "remote-cu-handoff-result",
        "remote-cu-release-result",
        "remote-cu-abort-result",
        "remote-cu-screenshot-response",
        "remote-cu-tree-response",
        "remote-cu-act-response",
        "remote-cu-event",
    ];
    for rep in cu_replies {
        assert!(
            is_target_lane_media_reply(rep),
            "{rep} must stay on mux-target-message"
        );
    }
}

#[tokio::test]
async fn external_media_host_is_available_without_binary_and_connects_with_token() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let bridge = MediaBridge::new_external_for_test(port, "android-ipc-secret".to_string());
    assert!(bridge.is_external_media_host());
    assert!(bridge.is_available());
    bridge.ensure_running();
    assert!(bridge.child.lock().unwrap().is_none());

    let (tx, _rx) = mpsc::channel(1);
    assert!(bridge.forward(
        "android-session",
        &serde_json::json!({"type": "remote-window-stream-start-v2-request"}),
        tx,
    ));

    let received = tokio::time::timeout(Duration::from_secs(3), async {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut seen_uri = String::new();
        let mut socket = tokio_tungstenite::accept_hdr_async(
            tcp,
            |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
             resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                seen_uri = req.uri().to_string();
                Ok(resp)
            },
        )
        .await
        .unwrap();
        let frame = socket.next().await.unwrap().unwrap();
        let body: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        bridge.close_transport("android-session");
        (seen_uri, body)
    })
    .await
    .expect("external media host must receive forwarded WS frame");

    assert!(received.0.contains("token=android-ipc-secret"));
    assert_eq!(received.1["type"], "remote-window-stream-start-v2-request");
}

#[tokio::test]
async fn request_paste_with_receipt_accepts_frames_over_16mib() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let bridge = MediaBridge::new_external_for_test(port, "large-frame-token".to_string());
    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async_with_config(tcp, Some(media_ipc_ws_config()))
            .await
            .unwrap();
        let msg = ws.next().await.unwrap().unwrap();
        let text = msg.into_text().unwrap();
        assert!(text.len() > 16 * 1024 * 1024);
        let parsed: Value = serde_json::from_str(&text).unwrap();
        let req_id = parsed["payload"]["requestId"].as_str().unwrap();
        let reply = serde_json::json!({
            "type": "remote-clipboard-paste-result",
            "payload": { "requestId": req_id, "ok": true }
        });
        ws.send(Message::Text(reply.to_string())).await.unwrap();
    });
    let large_payload = serde_json::json!({
        "type": "remote-clipboard-paste",
        "payload": {
            "requestId": "req-large-18mib",
            "imagePngBase64": "A".repeat(18 * 1024 * 1024),
        }
    });
    bridge
        .request_paste_with_receipt(&large_payload, "req-large-18mib", Duration::from_secs(10))
        .await
        .expect("18 MiB frame must succeed without broken pipe");
    server.await.unwrap();
}

#[tokio::test]
async fn report_catalog_failure_respects_threshold_success_reset_and_cooldown() {
    let dir = std::env::temp_dir().join(format!("zterm-media-recover-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let fake_bin = dir.join("fake-media");
    std::fs::write(&fake_bin, "#!/bin/sh\nsleep 30\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&fake_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let closed_port = listener.local_addr().unwrap().port();
    drop(listener);
    let bridge = Arc::new(MediaBridge {
        zterm_dir: dir.clone(),
        bin_path: fake_bin,
        port: closed_port,
        ipc_token: "recover-token".to_string(),
        child: Mutex::new(None),
        sessions: Mutex::new(HashMap::new()),
        http_client: reqwest::Client::builder()
            .timeout(Duration::from_millis(200))
            .build()
            .unwrap(),
        external_media_host: false,
        skip_spawn_for_test: false,
        session0_notice_logged: AtomicBool::new(false),
        #[cfg(windows)]
        last_session0_revive_ms: AtomicU64::new(0),
        consecutive_catalog_failures: AtomicU32::new(0),
        last_unhealthy_restart_ms: AtomicU64::new(0),
        connect_attempts_override: Some(1),
        test_duplex_connector: None,
    });
    assert!(!bridge.report_catalog_failure_and_recover().await);
    assert!(!bridge.report_catalog_failure_and_recover().await);
    bridge.record_catalog_success();
    assert!(!bridge.report_catalog_failure_and_recover().await);
    assert!(!bridge.report_catalog_failure_and_recover().await);
    assert!(bridge.report_catalog_failure_and_recover().await);
    // Cooldown prevents thrashing on immediate subsequent failures.
    assert!(!bridge.report_catalog_failure_and_recover().await);
    assert!(!bridge.report_catalog_failure_and_recover().await);
    assert!(!bridge.report_catalog_failure_and_recover().await);
    bridge.shutdown();
    let _ = std::fs::remove_dir_all(&dir);
}
