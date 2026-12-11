use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_tungstenite::{connect_async, tungstenite::Message};

const MEDIA_MESSAGE_TYPES: &[&str] = &[
    "remote-window-stream-start-v2-request",
    "remote-window-stream-answer-v2",
    "remote-window-stream-ice-candidate",
    "remote-window-stream-quality-request",
    "remote-window-stream-update-focus",
    "remote-window-stream-switch-target",
    "remote-window-stream-stop-request",
    "remote-window-stage-relayout-request",
    "remote-window-stage-font-scale-request",
    "remote-window-close-request",
    "remote-window-shortcuts-get-request",
    "remote-window-shortcuts-sync-request",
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
];

pub fn is_media_message(msg_type: &str) -> bool {
    MEDIA_MESSAGE_TYPES.contains(&msg_type)
}

pub fn is_target_lane_media_reply(msg_type: &str) -> bool {
    matches!(
        msg_type,
        "remote-clipboard-data"
            | "remote-window-shortcuts-state"
            | "virtual-mic-state"
            | "remote-audio-state"
            | "remote-audio-data"
    )
}

pub struct MediaBridge {
    bin_path: PathBuf,
    port: u16,
    ipc_token: String,
    child: Mutex<Option<Child>>,
    /// Dedicated media/signaling/clipboard/audio IPC lane per transport.
    sessions: Mutex<HashMap<String, mpsc::Sender<String>>>,
    /// Separate low-latency priority input IPC lane (`remote-window-input` only)
    /// so gestures and keystrokes never queue behind clipboard PNGs, audio, or video signaling.
    input_sessions: Mutex<HashMap<String, mpsc::Sender<String>>>,
    http_client: reqwest::Client,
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

        let ipc_token = std::env::var("ZTERM_MEDIA_IPC_TOKEN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string().replace('-', ""));

        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_millis(800))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let bridge = Arc::new(Self {
            bin_path,
            port,
            ipc_token,
            child: Mutex::new(None),
            sessions: Mutex::new(HashMap::new()),
            input_sessions: Mutex::new(HashMap::new()),
            http_client,
        });

        if std::env::var("ZTERM_RUST_MEDIA_BRIDGE").ok().as_deref() != Some("0") {
            bridge.ensure_running();
        }
        bridge
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn is_available(&self) -> bool {
        std::env::var("ZTERM_RUST_MEDIA_BRIDGE").ok().as_deref() != Some("0")
            && self.bin_path.exists()
    }

    pub fn ensure_running(&self) {
        if !self.is_available() {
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

        let is_input_lane = message.get("type").and_then(|v| v.as_str()) == Some("remote-window-input");
        let lane_map = if is_input_lane {
            &self.input_sessions
        } else {
            &self.sessions
        };
        let existing = lane_map.lock().unwrap().get(transport_id).cloned();
        if let Some(tx) = existing {
            if tx.try_send(raw.clone()).is_ok() {
                return true;
            }
        }

        self.ensure_running();
        let (tx, mut rx) = mpsc::channel::<String>(if is_input_lane { 256 } else { 128 });
        let _ = tx.try_send(raw);
        lane_map
            .lock()
            .unwrap()
            .insert(transport_id.to_string(), tx);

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
                match connect_async(&ws_url).await {
                    Ok((stream, _)) => {
                        connected = Some(stream);
                        break;
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(120)).await,
                }
            }
            let Some(ws_stream) = connected else {
                let target_map = if is_input_lane { &bridge.input_sessions } else { &bridge.sessions };
                target_map.lock().unwrap().remove(&tid);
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
            let target_map = if is_input_lane { &bridge.input_sessions } else { &bridge.sessions };
            target_map.lock().unwrap().remove(&tid);
        });
        true
    }

    pub fn close_transport(&self, transport_id: &str) {
        self.sessions.lock().unwrap().remove(transport_id);
        self.input_sessions.lock().unwrap().remove(transport_id);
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
                match connect_async(&ws_url).await {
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
