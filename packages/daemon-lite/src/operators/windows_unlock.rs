use crate::skeleton::protocol::wrap_mux_envelope;
use futures_util::{future::BoxFuture, stream::FuturesOrdered, StreamExt};
use pipeline_runtime::ontology::CompositeChip;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub use crate::operators::windows_unlock_policy::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct UnlockMeta {
    pub has_saved_credential: bool,
    pub auto_unlock_enabled: bool,
    pub username: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct UnlockStatus {
    #[serde(default)]
    pub supported: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub has_saved_credential: bool,
    #[serde(default)]
    pub auto_unlock_enabled: bool,
    #[serde(default)]
    pub username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lock_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlock_methods_supported: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consecutive_failures: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_attempts_before_circuit_break: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_until_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub circuit_broken: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UnlockRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remember: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_unlock: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clear_saved: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlock_method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern_path: Option<Vec<u8>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wake_screen_only: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UnlockResponse {
    #[serde(default)]
    pub request_id: String,
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub unlocked: bool,
    #[serde(default)]
    pub has_saved_credential: bool,
    #[serde(default)]
    pub auto_unlock_enabled: bool,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lock_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlock_methods_supported: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consecutive_failures: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_attempts_before_circuit_break: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cooldown_until_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub circuit_broken: Option<bool>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProtectedUnlockCredential {
    username: String,
    domain: String,
    password: String,
    auto_unlock: bool,
}

pub fn is_unlock_message(msg_type: &str) -> bool {
    resolve_unlock_message_route(msg_type).is_some()
}

#[derive(Default)]
pub struct UnlockRequests(FuturesOrdered<BoxFuture<'static, Value>>);

impl UnlockRequests {
    pub fn submit(
        &mut self,
        manager: &Arc<WindowsUnlockManager>,
        inner_type: &str,
        inner: &Value,
        channel: Option<String>,
    ) {
        let mgr = Arc::clone(manager);
        let msg_type = inner_type.to_string();
        let payload = inner.get("payload").cloned().unwrap_or(Value::Null);
        let req_id = payload
            .get("requestId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        self.0.push_back(Box::pin(async move {
            let route = resolve_unlock_message_route(&msg_type);
            let reply = match route.map(|r| (r.kind, r.response_type)) {
                Some((UnlockMessageKind::StatusRequest, resp_type)) => {
                    let st = mgr.status().await;
                    let mut payload = serde_json::to_value(&st).unwrap_or_else(|_| json!({}));
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert("requestId".to_string(), json!(req_id));
                    }
                    json!({
                        "type": resp_type,
                        "payload": payload
                    })
                }
                _ => {
                    let resp_type = route
                        .map(|r| r.response_type)
                        .unwrap_or("remote-window-unlock-response");
                    let mut parsed: UnlockRequest = serde_json::from_value(payload).unwrap_or_default();
                    if parsed.request_id.is_none() && !req_id.is_empty() {
                        parsed.request_id = Some(req_id.clone());
                    }
                    let resp = mgr.handle_unlock_request(parsed).await;
                    json!({
                        "type": resp_type,
                        "payload": resp
                    })
                }
            };
            wrap_mux_envelope(channel.as_deref(), reply)
        }));
    }

    pub async fn reply(&mut self) -> Value {
        match self.0.next().await {
            Some(reply) => reply,
            None => std::future::pending().await,
        }
    }
}

pub struct WindowsUnlockManager {
    zterm_dir: PathBuf,
    media_port: u16,
    external_media_host: bool,
    ipc_token: String,
    http_client: reqwest::Client,
    last_auto_attempt: Mutex<Option<Instant>>,
    unlock_in_flight: tokio::sync::Mutex<()>,
}

const UNLOCK_META_FILE: &str = "unlock-meta.json";
const UNLOCK_CRED_FILE: &str = "unlock-credential.dpapi";
const UNLOCK_ONCE_FILE: &str = "unlock-once.dpapi";

impl WindowsUnlockManager {
    pub fn new(zterm_dir: &Path, media_port: u16) -> Arc<Self> {
        let external_media_host = crate::config::settings::env_flag_enabled("ZTERM_EXTERNAL_MEDIA_HOST");
        let ipc_token = if external_media_host {
            crate::operators::media_bridge::load_or_create_media_ipc_token(zterm_dir)
        } else {
            String::new()
        };
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_millis(800))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Arc::new(Self {
            zterm_dir: zterm_dir.to_path_buf(),
            media_port,
            external_media_host,
            ipc_token,
            http_client,
            last_auto_attempt: Mutex::new(None),
            unlock_in_flight: tokio::sync::Mutex::new(()),
        })
    }

    #[cfg(test)]
    pub fn new_external_for_test(zterm_dir: &Path, media_port: u16, ipc_token: String) -> Arc<Self> {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_millis(1500))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Arc::new(Self {
            zterm_dir: zterm_dir.to_path_buf(),
            media_port,
            external_media_host: true,
            ipc_token,
            http_client,
            last_auto_attempt: Mutex::new(None),
            unlock_in_flight: tokio::sync::Mutex::new(()),
        })
    }

    fn meta_path(&self) -> PathBuf {
        self.zterm_dir.join(UNLOCK_META_FILE)
    }

    fn cred_path(&self) -> PathBuf {
        self.zterm_dir.join(UNLOCK_CRED_FILE)
    }

    fn once_path(&self) -> PathBuf {
        self.zterm_dir.join(UNLOCK_ONCE_FILE)
    }

    pub fn read_meta(&self) -> UnlockMeta {
        let mut meta = std::fs::read_to_string(self.meta_path())
            .ok()
            .and_then(|s| serde_json::from_str::<UnlockMeta>(&s).ok())
            .unwrap_or_default();
        if meta.has_saved_credential && !self.cred_path().exists() {
            meta.has_saved_credential = false;
            meta.auto_unlock_enabled = false;
        }
        if meta.username.trim().is_empty() {
            meta.username = current_username();
        }
        meta
    }

    fn write_meta(&self, meta: &UnlockMeta) {
        let _ = std::fs::create_dir_all(&self.zterm_dir);
        if let Ok(raw) = serde_json::to_string_pretty(meta) {
            let _ = std::fs::write(self.meta_path(), raw);
        }
    }

    async fn is_interactive_desktop_ready(&self) -> bool {
        if self.media_port == 0 {
            return false;
        }
        let url = format!("http://127.0.0.1:{}/api/targets", self.media_port);
        let Ok(resp) = self.http_client.get(&url).send().await else {
            return false;
        };
        if !resp.status().is_success() {
            return false;
        }
        let Ok(body) = resp.json::<Value>().await else {
            return false;
        };
        body.get("error").and_then(Value::as_str) != Some("WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE")
    }

    pub async fn status(&self) -> UnlockStatus {
        if self.external_media_host {
            return self.fetch_external_unlock_status().await;
        }
        let meta = self.read_meta();
        let locked = cfg!(windows) && !self.is_interactive_desktop_ready().await;
        UnlockStatus {
            supported: cfg!(windows),
            locked,
            has_saved_credential: meta.has_saved_credential,
            auto_unlock_enabled: meta.auto_unlock_enabled,
            username: meta.username,
            ..Default::default()
        }
    }

    async fn fetch_external_unlock_status(&self) -> UnlockStatus {
        if self.media_port == 0 || self.ipc_token.is_empty() {
            return UnlockStatus::default();
        }
        let url = format!("http://127.0.0.1:{}/api/unlock/status", self.media_port);
        let Ok(resp) = self
            .http_client
            .get(&url)
            .bearer_auth(&self.ipc_token)
            .timeout(Duration::from_millis(1500))
            .send()
            .await
        else {
            return UnlockStatus::default();
        };
        if !resp.status().is_success() {
            return UnlockStatus::default();
        }
        resp.json::<UnlockStatus>().await.unwrap_or_default()
    }

    async fn post_external_unlock_request(&self, req: UnlockRequest) -> UnlockResponse {
        let request_id = req.request_id.clone().unwrap_or_default();
        if self.media_port == 0 || self.ipc_token.is_empty() {
            return UnlockResponse {
                request_id,
                ok: false,
                unlocked: false,
                message: "Android 解锁服务不可用".to_string(),
                ..Default::default()
            };
        }
        let url = format!("http://127.0.0.1:{}/api/unlock", self.media_port);
        // Never log req.password, req.pattern_path, or self.ipc_token.
        let resp = match self
            .http_client
            .post(&url)
            .bearer_auth(&self.ipc_token)
            .json(&req)
            .timeout(Duration::from_secs(5))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => {
                return UnlockResponse {
                    request_id,
                    ok: false,
                    unlocked: false,
                    message: "无法连接 Android 解锁服务".to_string(),
                    ..Default::default()
                };
            }
        };
        let status = resp.status();
        if !status.is_success() {
            return UnlockResponse {
                request_id,
                ok: false,
                unlocked: false,
                message: format!("Android 解锁服务返回 HTTP {}", status.as_u16()),
                ..Default::default()
            };
        }
        let mut parsed = resp.json::<UnlockResponse>().await.unwrap_or_else(|_| {
            UnlockResponse {
                ok: false,
                unlocked: false,
                message: "Android 解锁服务响应格式无效".to_string(),
                ..Default::default()
            }
        });
        if parsed.request_id.is_empty() {
            parsed.request_id = request_id;
        }
        parsed
    }

    pub async fn try_auto_unlock_if_enabled(&self) -> bool {
        let meta = self.read_meta();
        let cred_exists = self.cred_path().exists();
        let cooldown = Duration::from_secs(DEFAULT_UNLOCK_POLICY_TABLE.cooldown_secs);
        let in_cooldown = {
            let mut last = self.last_auto_attempt.lock().unwrap();
            let cooling = last.is_some_and(|prev| prev.elapsed() < cooldown);
            if decide_auto_unlock_attempt(
                cfg!(windows),
                meta.has_saved_credential,
                meta.auto_unlock_enabled,
                cred_exists,
                cooling,
            ) != AutoUnlockDecision::Attempt
            {
                return false;
            }
            *last = Some(Instant::now());
            cooling
        };
        let _ = in_cooldown;
        let _guard = self.unlock_in_flight.lock().await;
        if self.is_interactive_desktop_ready().await {
            return true;
        }
        if !trigger_windows_unlock_flow(self.media_port, &self.zterm_dir) {
            return false;
        }
        self.wait_for_interactive_desktop(Duration::from_secs(
            DEFAULT_UNLOCK_POLICY_TABLE.desktop_wait_secs,
        ))
        .await
    }

    async fn wait_for_interactive_desktop(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if self.is_interactive_desktop_ready().await {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        self.is_interactive_desktop_ready().await
    }

    pub async fn handle_unlock_request(&self, req: UnlockRequest) -> UnlockResponse {
        if self.external_media_host {
            return self.post_external_unlock_request(req).await;
        }
        let request_id = req.request_id.clone().unwrap_or_default();
        let mut meta = self.read_meta();
        let plan = evaluate_unlock_request_pipeline()
            .run(
                &DEFAULT_UNLOCK_POLICY_TABLE,
                UnlockRequestFacts {
                    clear_saved: req.clear_saved == Some(true),
                    is_windows: cfg!(windows),
                    has_password: req.password.is_some(),
                    password_non_empty: req.password.as_deref().is_some_and(|p| !p.is_empty()),
                    has_saved_credential: meta.has_saved_credential,
                    cred_file_exists: self.cred_path().exists(),
                    remember_opt: req.remember,
                    auto_unlock_opt: req.auto_unlock,
                },
            )
            .expect("unlock request policy evaluation");

        let target_user = req
            .username
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&meta.username)
            .to_string();

        match plan.action {
            UnlockRequestAction::ClearSaved => {
                let _ = std::fs::remove_file(self.cred_path());
                let _ = std::fs::remove_file(self.once_path());
                meta.has_saved_credential = false;
                meta.auto_unlock_enabled = false;
                self.write_meta(&meta);
                if configure_windows_autologon(&meta.username, "", None).is_err() && cfg!(windows) {
                    let _ = trigger_windows_unlock_flow(self.media_port, &self.zterm_dir);
                }
                let unlocked = !cfg!(windows) || self.is_interactive_desktop_ready().await;
                return UnlockResponse {
                    request_id,
                    ok: true,
                    unlocked,
                    has_saved_credential: false,
                    auto_unlock_enabled: false,
                    username: meta.username,
                    message: "已清除保存的 Windows 自动解锁凭据".to_string(),
                    ..Default::default()
                };
            }
            UnlockRequestAction::RejectUnsupportedPlatform => {
                return UnlockResponse {
                    request_id,
                    ok: false,
                    unlocked: false,
                    has_saved_credential: meta.has_saved_credential,
                    auto_unlock_enabled: meta.auto_unlock_enabled,
                    username: meta.username,
                    message: "当前主机不是 Windows，不需要远程锁屏解锁".to_string(),
                    ..Default::default()
                };
            }
            UnlockRequestAction::RejectEmptyPassword => {
                return UnlockResponse {
                    request_id,
                    ok: false,
                    unlocked: false,
                    has_saved_credential: meta.has_saved_credential,
                    auto_unlock_enabled: meta.auto_unlock_enabled,
                    username: target_user,
                    message: "Windows 登录密码不能为空".to_string(),
                    ..Default::default()
                };
            }
            UnlockRequestAction::RejectMissingCredential => {
                return UnlockResponse {
                    request_id,
                    ok: false,
                    unlocked: false,
                    has_saved_credential: false,
                    auto_unlock_enabled: false,
                    username: target_user,
                    message: "请先输入 Windows 登录密码".to_string(),
                    ..Default::default()
                };
            }
            UnlockRequestAction::EncryptAndUnlock => {
                let password = req.password.as_deref().unwrap_or("");
                let cred = ProtectedUnlockCredential {
                    username: target_user.clone(),
                    domain: current_domain(),
                    password: password.to_string(),
                    auto_unlock: plan.auto_unlock,
                };
                let target_file = &[self.cred_path(), self.once_path()][usize::from(plan.use_once_file)];
                if let Err(err) = write_dpapi_credential(&self.zterm_dir, target_file, &cred) {
                    return UnlockResponse {
                        request_id,
                        ok: false,
                        unlocked: false,
                        has_saved_credential: meta.has_saved_credential,
                        auto_unlock_enabled: meta.auto_unlock_enabled,
                        username: target_user,
                        message: format!("加密保存 Windows 凭据失败: {err}"),
                        ..Default::default()
                    };
                }
                if plan.remember {
                    meta.has_saved_credential = true;
                    meta.auto_unlock_enabled = plan.auto_unlock;
                    meta.username = target_user.clone();
                    self.write_meta(&meta);
                    let autologon_pw = [None, Some(password)][usize::from(plan.enable_autologon)];
                    if let Err(err) = configure_windows_autologon(&cred.username, &cred.domain, autologon_pw) {
                        eprintln!("failed to update Windows autologon policy: {err}");
                    }
                }
            }
            UnlockRequestAction::UnlockWithSaved => {}
        }

        let _guard = self.unlock_in_flight.lock().await;
        if self.is_interactive_desktop_ready().await {
            let rule = resolve_unlock_outcome_message(
                UnlockOutcomeKind::AlreadyUnlocked,
                meta.has_saved_credential && meta.auto_unlock_enabled,
            );
            return UnlockResponse {
                request_id,
                ok: rule.ok,
                unlocked: rule.unlocked,
                has_saved_credential: meta.has_saved_credential,
                auto_unlock_enabled: meta.auto_unlock_enabled,
                username: meta.username,
                message: rule.message.to_string(),
                ..Default::default()
            };
        }

        if !trigger_windows_unlock_flow(self.media_port, &self.zterm_dir) {
            let rule = resolve_unlock_outcome_message(
                UnlockOutcomeKind::HelperStartFailed,
                meta.auto_unlock_enabled,
            );
            return UnlockResponse {
                request_id,
                ok: rule.ok,
                unlocked: rule.unlocked,
                has_saved_credential: meta.has_saved_credential,
                auto_unlock_enabled: meta.auto_unlock_enabled,
                username: meta.username,
                message: rule.message.to_string(),
                ..Default::default()
            };
        }

        let unlocked = self
            .wait_for_interactive_desktop(Duration::from_secs(
                DEFAULT_UNLOCK_POLICY_TABLE.desktop_wait_secs,
            ))
            .await;
        let outcome = if unlocked {
            UnlockOutcomeKind::UnlockedAfterTrigger
        } else {
            UnlockOutcomeKind::DesktopTimeout
        };
        let rule = resolve_unlock_outcome_message(outcome, meta.auto_unlock_enabled);
        UnlockResponse {
            request_id,
            ok: rule.ok,
            unlocked: rule.unlocked,
            has_saved_credential: meta.has_saved_credential,
            auto_unlock_enabled: meta.auto_unlock_enabled,
            username: meta.username,
            message: rule.message.to_string(),
            ..Default::default()
        }
    }
}

fn current_username() -> String {
    if let Ok(explicit) = std::env::var("ZTERM_UNLOCK_USERNAME") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "Administrator".to_string())
}

fn current_domain() -> String {
    std::env::var("USERDOMAIN")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_default()
}

#[cfg(not(windows))]
fn write_dpapi_credential(
    _zterm_dir: &Path,
    _path: &Path,
    _cred: &ProtectedUnlockCredential,
) -> Result<(), String> {
    Err("DPAPI credential encryption is only supported on Windows".into())
}

#[cfg(not(windows))]
fn configure_windows_autologon(
    _username: &str,
    _domain: &str,
    _password: Option<&str>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
fn trigger_windows_unlock_flow(_media_port: u16, _zterm_dir: &Path) -> bool {
    false
}

#[cfg(not(windows))]
pub fn run_unlock_host_session_as_system(_zterm_dir: &Path) -> Result<(), String> {
    Err("Windows remote unlock is only supported on Windows".into())
}

#[cfg(not(windows))]
pub fn run_unlock_winlogon_worker(_zterm_dir: &Path) -> Result<(), String> {
    Err("Windows remote unlock is only supported on Windows".into())
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct KeybdInput {
        w_vk: u16,
        w_scan: u16,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MouseInput {
        dx: i32,
        dy: i32,
        mouse_data: u32,
        dw_flags: u32,
        time: u32,
        dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    union InputUnion {
        mi: MouseInput,
        ki: KeybdInput,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Input {
        input_type: u32,
        u: InputUnion,
    }

    #[repr(C)]
    #[derive(Default)]
    struct StartupInfoW {
        cb: u32,
        lp_reserved: *mut u16,
        lp_desktop: *mut u16,
        lp_title: *mut u16,
        dw_x: u32,
        dw_y: u32,
        dw_x_size: u32,
        dw_y_size: u32,
        dw_x_count_chars: u32,
        dw_y_count_chars: u32,
        dw_fill_attribute: u32,
        dw_flags: u32,
        w_show_window: u16,
        cb_reserved2: u16,
        lp_reserved2: *mut u8,
        h_std_input: isize,
        h_std_output: isize,
        h_std_error: isize,
    }

    #[repr(C)]
    #[derive(Default)]
    struct ProcessInformation {
        h_process: isize,
        h_thread: isize,
        dw_process_id: u32,
        dw_thread_id: u32,
    }

    #[repr(C)]
    struct LsaUnicodeString {
        length: u16,
        maximum_length: u16,
        buffer: *mut u16,
    }

    #[repr(C)]
    #[derive(Default)]
    struct LsaObjectAttributes {
        length: u32,
        root_directory: isize,
        object_name: *mut c_void,
        attributes: u32,
        security_descriptor: *mut c_void,
        security_quality_of_service: *mut c_void,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;
    const CRYPTPROTECT_LOCAL_MACHINE: u32 = 0x4;
    const KEYEVENTF_KEYUP: u32 = 0x0002;
    const KEYEVENTF_UNICODE: u32 = 0x0004;
    const INPUT_MOUSE: u32 = 0;
    const INPUT_KEYBOARD: u32 = 1;
    const MOUSEEVENTF_MOVE: u32 = 0x0001;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
    const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const TOKEN_ALL_ACCESS: u32 = 0x000F_01FF;
    const SECURITY_IMPERSONATION: i32 = 2;
    const TOKEN_PRIMARY: i32 = 1;
    const TOKEN_SESSION_ID: i32 = 12;
    const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const INFINITE: u32 = 0xFFFF_FFFF;
    const HKEY_LOCAL_MACHINE: isize = -2147483646; // 0x80000002u32 as i32
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;
    const REG_DWORD: u32 = 4;
    const POLICY_CREATE_SECRET: u32 = 0x0000_0020;
    const POLICY_SET_DEFAULT_QUOTA_LIMITS: u32 = 0;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            data_descr: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt_struct: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            data_descr: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt_struct: *mut c_void,
            flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(mem: *mut c_void) -> *mut c_void;
        fn GetCurrentProcess() -> isize;
        fn WTSGetActiveConsoleSessionId() -> u32;
        fn CloseHandle(handle: isize) -> i32;
        fn WaitForSingleObject(handle: isize, milliseconds: u32) -> u32;
        fn LoadLibraryA(name: *const std::ffi::c_char) -> isize;
        fn GetProcAddress(module: isize, proc_name: *const std::ffi::c_char) -> isize;
        fn SetThreadExecutionState(es_flags: u32) -> u32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(process_handle: isize, desired_access: u32, token_handle: *mut isize) -> i32;
        fn DuplicateTokenEx(
            existing_token: isize,
            desired_access: u32,
            token_attributes: *mut c_void,
            impersonation_level: i32,
            token_type: i32,
            new_token: *mut isize,
        ) -> i32;
        fn SetTokenInformation(
            token_handle: isize,
            token_info_class: i32,
            token_info: *const c_void,
            token_info_len: u32,
        ) -> i32;
        fn CreateProcessAsUserW(
            token: isize,
            app_name: *const u16,
            command_line: *mut u16,
            proc_attrs: *mut c_void,
            thread_attrs: *mut c_void,
            inherit_handles: i32,
            creation_flags: u32,
            environment: *mut c_void,
            current_dir: *const u16,
            startup_info: *mut StartupInfoW,
            process_info: *mut ProcessInformation,
        ) -> i32;
        fn RegCreateKeyExW(
            hkey: isize,
            sub_key: *const u16,
            reserved: u32,
            class: *const u16,
            options: u32,
            sam_desired: u32,
            security_attributes: *mut c_void,
            result: *mut isize,
            disposition: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: u32,
            reg_type: u32,
            data: *const u8,
            cb_data: u32,
        ) -> i32;
        fn RegDeleteValueW(hkey: isize, value_name: *const u16) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
        fn LsaOpenPolicy(
            system_name: *const LsaUnicodeString,
            object_attributes: *mut LsaObjectAttributes,
            desired_access: u32,
            policy_handle: *mut isize,
        ) -> i32;
        fn LsaStorePrivateData(
            policy_handle: isize,
            key_name: *const LsaUnicodeString,
            private_data: *const LsaUnicodeString,
        ) -> i32;
        fn LsaClose(object_handle: isize) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn dpapi_entropy(zterm_dir: &Path) -> Vec<u8> {
        format!("zterm-unlock:{}", zterm_dir.display()).into_bytes()
    }

    pub fn write_dpapi_credential(
        zterm_dir: &Path,
        path: &Path,
        cred: &ProtectedUnlockCredential,
    ) -> Result<(), String> {
        let _ = std::fs::create_dir_all(zterm_dir);
        let mut plain = serde_json::to_vec(cred).map_err(|e| e.to_string())?;
        let mut entropy = dpapi_entropy(zterm_dir);
        let in_blob = DataBlob {
            cb_data: plain.len() as u32,
            pb_data: plain.as_mut_ptr(),
        };
        let entropy_blob = DataBlob {
            cb_data: entropy.len() as u32,
            pb_data: entropy.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                std::ptr::null(),
                &entropy_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN | CRYPTPROTECT_LOCAL_MACHINE,
                &mut out_blob,
            )
        };
        plain.fill(0);
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("CryptProtectData failed".into());
        }
        let protected = unsafe {
            std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec()
        };
        unsafe { LocalFree(out_blob.pb_data.cast()) };
        std::fs::write(path, protected).map_err(|e| e.to_string())
    }

    fn read_dpapi_credential(zterm_dir: &Path, path: &Path) -> Result<ProtectedUnlockCredential, String> {
        let mut cipher = std::fs::read(path).map_err(|e| e.to_string())?;
        let mut entropy = dpapi_entropy(zterm_dir);
        let in_blob = DataBlob {
            cb_data: cipher.len() as u32,
            pb_data: cipher.as_mut_ptr(),
        };
        let entropy_blob = DataBlob {
            cb_data: entropy.len() as u32,
            pb_data: entropy.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: std::ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                std::ptr::null_mut(),
                &entropy_blob,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("CryptUnprotectData failed".into());
        }
        let plain = unsafe {
            std::slice::from_raw_parts_mut(out_blob.pb_data, out_blob.cb_data as usize)
        };
        let parsed = serde_json::from_slice::<ProtectedUnlockCredential>(plain)
            .map_err(|e| e.to_string());
        plain.fill(0);
        unsafe { LocalFree(out_blob.pb_data.cast()) };
        parsed
    }

    fn set_reg_sz(hkey: isize, name: &str, value: &str) {
        let wname = to_wide_null(name);
        let wval = to_wide_null(value);
        let bytes = unsafe {
            std::slice::from_raw_parts(wval.as_ptr().cast::<u8>(), wval.len() * 2)
        };
        unsafe {
            RegSetValueExW(hkey, wname.as_ptr(), 0, REG_SZ, bytes.as_ptr(), bytes.len() as u32);
        }
    }

    fn set_reg_dword(subkey: &str, name: &str, value: u32) {
        let wsub = to_wide_null(subkey);
        let mut hkey: isize = 0;
        if unsafe {
            RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                wsub.as_ptr(),
                0,
                std::ptr::null(),
                0,
                KEY_SET_VALUE,
                std::ptr::null_mut(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        } == 0
        {
            let wname = to_wide_null(name);
            let bytes = value.to_le_bytes();
            unsafe {
                RegSetValueExW(hkey, wname.as_ptr(), 0, REG_DWORD, bytes.as_ptr(), 4);
                RegCloseKey(hkey);
            }
        }
    }

    pub fn configure_windows_autologon(
        username: &str,
        domain: &str,
        password: Option<&str>,
    ) -> Result<(), String> {
        let wsub = to_wide_null("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon");
        let mut hkey: isize = 0;
        let rc = unsafe {
            RegCreateKeyExW(
                HKEY_LOCAL_MACHINE,
                wsub.as_ptr(),
                0,
                std::ptr::null(),
                0,
                KEY_SET_VALUE,
                std::ptr::null_mut(),
                &mut hkey,
                std::ptr::null_mut(),
            )
        };
        if rc != 0 {
            return Err(format!("RegCreateKeyExW Winlogon failed: {rc}"));
        }
        // Always delete any plaintext DefaultPassword registry value.
        let pw_reg = to_wide_null("DefaultPassword");
        unsafe { RegDeleteValueW(hkey, pw_reg.as_ptr()) };

        match password {
            Some(_) => {
                set_reg_sz(hkey, "AutoAdminLogon", "1");
                set_reg_sz(hkey, "DefaultUserName", username);
                if !domain.is_empty() {
                    set_reg_sz(hkey, "DefaultDomainName", domain);
                }
            }
            None => {
                set_reg_sz(hkey, "AutoAdminLogon", "0");
            }
        }
        unsafe { RegCloseKey(hkey) };

        let mut attrs = LsaObjectAttributes {
            length: std::mem::size_of::<LsaObjectAttributes>() as u32,
            ..Default::default()
        };
        let mut policy: isize = 0;
        let st = unsafe {
            LsaOpenPolicy(
                std::ptr::null(),
                &mut attrs,
                POLICY_CREATE_SECRET | POLICY_SET_DEFAULT_QUOTA_LIMITS,
                &mut policy,
            )
        };
        if st != 0 {
            return Err(format!("LsaOpenPolicy failed: 0x{st:x}"));
        }
        let mut key_u16: Vec<u16> = "DefaultPassword".encode_utf16().collect();
        let key_lsa = LsaUnicodeString {
            length: (key_u16.len() * 2) as u16,
            maximum_length: (key_u16.len() * 2) as u16,
            buffer: key_u16.as_mut_ptr(),
        };
        let status = match password {
            Some(pw) => {
                let mut pw_u16: Vec<u16> = pw.encode_utf16().collect();
                let pw_lsa = LsaUnicodeString {
                    length: (pw_u16.len() * 2) as u16,
                    maximum_length: (pw_u16.len() * 2) as u16,
                    buffer: pw_u16.as_mut_ptr(),
                };
                let res = unsafe { LsaStorePrivateData(policy, &key_lsa, &pw_lsa) };
                pw_u16.fill(0);
                res
            }
            None => unsafe { LsaStorePrivateData(policy, &key_lsa, std::ptr::null()) },
        };
        unsafe { LsaClose(policy) };
        if status != 0 {
            return Err(format!("LsaStorePrivateData failed: 0x{status:x}"));
        }
        Ok(())
    }

    pub fn start_windows_media_agent() -> bool {
        Command::new("schtasks")
            .args(["/Run", "/TN", "ZTermMediaAgent"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .is_ok_and(|o| o.status.success())
    }

    pub fn trigger_windows_unlock_flow(_media_port: u16, zterm_dir: &Path) -> bool {
        // Always ensure interactive media agent starts immediately in case the desktop is already unlocked.
        let media_started = start_windows_media_agent();
        if let Ok(out) = Command::new("schtasks")
            .args(["/Run", "/TN", "ZTermUnlockHelper"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            if out.status.success() {
                return true;
            }
        }
        // When daemon runs directly in Session 0 as SYSTEM before logon, spawn the Winlogon worker directly.
        if !crate::operators::media_bridge::has_interactive_window_station()
            && run_unlock_host_session_as_system(zterm_dir).is_ok()
        {
            return true;
        }
        media_started || start_windows_media_agent()
    }

    pub fn run_unlock_host_session_as_system(zterm_dir: &Path) -> Result<(), String> {
        let session_id = unsafe { WTSGetActiveConsoleSessionId() };
        if session_id == 0xFFFF_FFFF {
            return Err("No active Windows console session".into());
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut current_token: isize = 0;
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut current_token) } == 0 {
            return Err("OpenProcessToken failed".into());
        }
        let mut dup_token: isize = 0;
        let dup_ok = unsafe {
            DuplicateTokenEx(
                current_token,
                TOKEN_ALL_ACCESS,
                std::ptr::null_mut(),
                SECURITY_IMPERSONATION,
                TOKEN_PRIMARY,
                &mut dup_token,
            )
        };
        unsafe { CloseHandle(current_token) };
        if dup_ok == 0 || dup_token == 0 {
            return Err("DuplicateTokenEx failed".into());
        }
        let set_ok = unsafe {
            SetTokenInformation(
                dup_token,
                TOKEN_SESSION_ID,
                (&session_id as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            )
        };
        if set_ok == 0 {
            unsafe { CloseHandle(dup_token) };
            return Err("SetTokenInformation(TokenSessionId) failed".into());
        }

        let mut desktop = to_wide_null("winsta0\\Winlogon");
        let cmd_str = format!("\"{}\" --unlock-winlogon-worker \"{}\"", exe.display(), zterm_dir.display());
        let mut cmd_line = to_wide_null(&cmd_str);
        let mut si = StartupInfoW {
            cb: std::mem::size_of::<StartupInfoW>() as u32,
            lp_desktop: desktop.as_mut_ptr(),
            ..Default::default()
        };
        let mut pi = ProcessInformation::default();
        let created = unsafe {
            CreateProcessAsUserW(
                dup_token,
                std::ptr::null(),
                cmd_line.as_mut_ptr(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
                CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                std::ptr::null_mut(),
                std::ptr::null(),
                &mut si,
                &mut pi,
            )
        };
        unsafe { CloseHandle(dup_token) };
        if created == 0 {
            return Err("CreateProcessAsUserW on winsta0\\Winlogon failed".into());
        }
        unsafe {
            WaitForSingleObject(pi.h_process, INFINITE);
            CloseHandle(pi.h_thread);
            CloseHandle(pi.h_process);
        }
        let _ = start_windows_media_agent();
        Ok(())
    }

    fn key_input(vk: u16, scan: u16, flags: u32) -> Input {
        Input {
            input_type: INPUT_KEYBOARD,
            u: InputUnion {
                ki: KeybdInput {
                    w_vk: vk,
                    w_scan: scan,
                    dw_flags: flags,
                    time: 0,
                    dw_extra_info: 0,
                },
            },
        }
    }

    pub fn run_unlock_winlogon_worker(zterm_dir: &Path) -> Result<(), String> {
        let once_path = zterm_dir.join(UNLOCK_ONCE_FILE);
        let cred_path = zterm_dir.join(UNLOCK_CRED_FILE);
        if !once_path.exists() && !cred_path.exists() {
            let _ = configure_windows_autologon("", "", None);
            return Ok(());
        }
        let cred = if once_path.exists() {
            let loaded = read_dpapi_credential(zterm_dir, &once_path);
            let _ = std::fs::remove_file(&once_path);
            loaded?
        } else {
            read_dpapi_credential(zterm_dir, &cred_path)?
        };
        let _ = configure_windows_autologon(
            &cred.username,
            &cred.domain,
            if cred.auto_unlock {
                Some(cred.password.as_str())
            } else {
                None
            },
        );

        set_reg_dword(
            "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Policies\\System",
            "SoftwareSASGeneration",
            3,
        );
        unsafe {
            let _ = SetThreadExecutionState(ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED | ES_CONTINUOUS);
            let wake_mouse = Input {
                input_type: INPUT_MOUSE,
                u: InputUnion {
                    mi: MouseInput {
                        dx: 1,
                        dy: 0,
                        mouse_data: 0,
                        dw_flags: MOUSEEVENTF_MOVE,
                        time: 0,
                        dw_extra_info: 0,
                    },
                },
            };
            SendInput(1, &wake_mouse, std::mem::size_of::<Input>() as i32);
            let sas = LoadLibraryA(b"sas.dll\0".as_ptr().cast());
            if sas != 0 {
                let proc_addr = GetProcAddress(sas, b"SendSAS\0".as_ptr().cast());
                if proc_addr != 0 {
                    let send_sas: extern "system" fn(i32) = std::mem::transmute(proc_addr);
                    send_sas(0);
                }
            }
        }
        std::thread::sleep(Duration::from_millis(800));
        // Dismiss lock screen curtain with Space in case SAS left the date curtain up, then wait briefly.
        let dismiss = [key_input(0x20, 0, 0), key_input(0x20, 0, KEYEVENTF_KEYUP)];
        unsafe {
            SendInput(dismiss.len() as u32, dismiss.as_ptr(), std::mem::size_of::<Input>() as i32);
        }
        std::thread::sleep(Duration::from_millis(500));

        let mut inputs = Vec::with_capacity(cred.password.len() * 2 + 2);
        for unit in cred.password.encode_utf16() {
            inputs.push(key_input(0, unit, KEYEVENTF_UNICODE));
            inputs.push(key_input(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        }
        // VK_RETURN
        inputs.push(key_input(0x0D, 0, 0));
        inputs.push(key_input(0x0D, 0, KEYEVENTF_KEYUP));
        let sent = unsafe {
            SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<Input>() as i32)
        };
        if sent == 0 {
            let _ = start_windows_media_agent();
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(1500));
        let _ = start_windows_media_agent();
        Ok(())
    }
}

#[cfg(windows)]
use win_impl::{configure_windows_autologon, trigger_windows_unlock_flow, write_dpapi_credential};
#[cfg(windows)]
pub use win_impl::{run_unlock_host_session_as_system, run_unlock_winlogon_worker};

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn unlock_manager_rejects_empty_request_and_clears_metadata() {
        let dir = std::env::temp_dir().join(format!("zterm-unlock-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mgr = WindowsUnlockManager::new(&dir, 0);

        let st = mgr.status().await;
        assert_eq!(st.supported, cfg!(windows));
        assert!(!st.has_saved_credential);
        assert!(!st.auto_unlock_enabled);

        let res = mgr.handle_unlock_request(UnlockRequest::default()).await;
        assert!(!res.ok);
        if cfg!(windows) {
            assert!(res.message.contains("密码"));
        }

        mgr.write_meta(&UnlockMeta {
            has_saved_credential: true,
            auto_unlock_enabled: true,
            username: "huawei".into(),
        });
        std::fs::write(dir.join(UNLOCK_CRED_FILE), b"dummy").unwrap();
        let st2 = mgr.status().await;
        assert!(st2.has_saved_credential);
        assert!(st2.auto_unlock_enabled);

        let cleared = mgr
            .handle_unlock_request(UnlockRequest {
                clear_saved: Some(true),
                ..Default::default()
            })
            .await;
        assert!(cleared.ok);
        assert!(!cleared.has_saved_credential);
        assert!(!dir.join(UNLOCK_CRED_FILE).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unlock_decision_tables_and_circuit_cover_every_row() {
        let insp = evaluate_unlock_request_inspection();
        assert_eq!(insp.graph.id, "daemon.unlock.evaluate_request");

        for row in UNLOCK_MESSAGE_ROUTE_RULES {
            assert!(is_unlock_message(row.wire_type));
            assert_eq!(resolve_unlock_message_route(row.wire_type).unwrap().kind, row.kind);
        }
        assert!(!is_unlock_message("other-message"));

        for row in UNLOCK_AUTO_ATTEMPT_RULES {
            let actual = decide_auto_unlock_attempt(
                row.is_windows.unwrap_or(true),
                row.has_saved_credential.unwrap_or(true),
                row.auto_unlock_enabled.unwrap_or(true),
                row.cred_file_exists.unwrap_or(true),
                row.in_cooldown.unwrap_or(false),
            );
            assert_eq!(actual, row.decision);
        }

        for row in UNLOCK_OUTCOME_MESSAGE_RULES {
            let resolved = resolve_unlock_outcome_message(
                row.outcome,
                row.auto_unlock_enabled.unwrap_or(false),
            );
            assert_eq!(resolved.ok, row.ok);
            assert_eq!(resolved.unlocked, row.unlocked);
            assert_eq!(resolved.message, row.message);
        }

        for row in UNLOCK_REQUEST_DECISION_RULES {
            let plan = evaluate_unlock_request_pipeline()
                .run(
                    &DEFAULT_UNLOCK_POLICY_TABLE,
                    UnlockRequestFacts {
                        clear_saved: row.clear_saved.unwrap_or(false),
                        is_windows: row.is_windows.unwrap_or(true),
                        has_password: row.has_password.unwrap_or(false),
                        password_non_empty: row.password_non_empty.unwrap_or(false),
                        has_saved_credential: row.has_saved_credential.unwrap_or(false),
                        cred_file_exists: row.cred_file_exists.unwrap_or(false),
                        remember_opt: Some(true),
                        auto_unlock_opt: Some(true),
                    },
                )
                .unwrap();
            assert_eq!(plan.action, row.action);
            assert_eq!(plan.persist_mode, CredentialPersistMode::PersistentWithAutologon);
        }

        let once = evaluate_unlock_request_pipeline()
            .run(
                &DEFAULT_UNLOCK_POLICY_TABLE,
                UnlockRequestFacts {
                    clear_saved: false,
                    is_windows: true,
                    has_password: true,
                    password_non_empty: true,
                    has_saved_credential: false,
                    cred_file_exists: false,
                    remember_opt: Some(false),
                    auto_unlock_opt: Some(true),
                },
            )
            .unwrap();
        assert_eq!(once.persist_mode, CredentialPersistMode::OnceOnly);
        assert!(!once.auto_unlock);

        let manual = evaluate_unlock_request_pipeline()
            .run(
                &DEFAULT_UNLOCK_POLICY_TABLE,
                UnlockRequestFacts {
                    clear_saved: false,
                    is_windows: true,
                    has_password: true,
                    password_non_empty: true,
                    has_saved_credential: false,
                    cred_file_exists: false,
                    remember_opt: Some(true),
                    auto_unlock_opt: Some(false),
                },
            )
            .unwrap();
        assert_eq!(manual.persist_mode, CredentialPersistMode::PersistentManual);
    }

    #[tokio::test]
    async fn external_android_unlock_delegates_with_bearer_passes_extended_fields_and_fails_closed() {
        use axum::{http::HeaderMap, http::StatusCode, routing::{get, post}, Json, Router};
        let dir = std::env::temp_dir().join(format!("zterm-android-unlock-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let captured = Arc::new(Mutex::new(None::<Value>));
        let captured_srv = Arc::clone(&captured);
        let expected_auth = "Bearer secret-ipc-token".to_string();
        let auth_get = expected_auth.clone();
        let auth_post = expected_auth.clone();

        let app = Router::new()
            .route(
                "/api/unlock/status",
                get(move |headers: HeaderMap| {
                    let expected = auth_get.clone();
                    async move {
                        let got = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
                        if got != expected {
                            return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "unauthorized" })));
                        }
                        (
                            StatusCode::OK,
                            Json(json!({
                                "supported": true,
                                "locked": true,
                                "hasSavedCredential": false,
                                "autoUnlockEnabled": false,
                                "username": "android",
                                "lockState": "locked-afu",
                                "unlockMethodsSupported": ["pin", "password", "pattern", "swipe"],
                                "consecutiveFailures": 1,
                                "maxAttemptsBeforeCircuitBreak": 3,
                                "cooldownUntilMs": 999999,
                                "circuitBroken": false
                            })),
                        )
                    }
                }),
            )
            .route(
                "/api/unlock",
                post(move |headers: HeaderMap, Json(body): Json<Value>| {
                    let expected = auth_post.clone();
                    let cap = Arc::clone(&captured_srv);
                    async move {
                        let got = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
                        if got != expected {
                            return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "unauthorized" })));
                        }
                        *cap.lock().unwrap() = Some(body);
                        (
                            StatusCode::OK,
                            Json(json!({
                                "requestId": "u-1",
                                "ok": true,
                                "unlocked": true,
                                "hasSavedCredential": false,
                                "autoUnlockEnabled": false,
                                "username": "android",
                                "message": "unlocked",
                                "lockState": "unlocked",
                                "consecutiveFailures": 0,
                                "maxAttemptsBeforeCircuitBreak": 3,
                                "circuitBroken": false
                            })),
                        )
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let mgr = WindowsUnlockManager::new_external_for_test(&dir, port, "secret-ipc-token".to_string());
        let st = mgr.status().await;
        assert!(st.supported);
        assert!(st.locked);
        assert_eq!(st.lock_state.as_deref(), Some("locked-afu"));
        assert_eq!(
            st.unlock_methods_supported,
            Some(vec!["pin".into(), "password".into(), "pattern".into(), "swipe".into()])
        );
        assert_eq!(st.consecutive_failures, Some(1));
        assert_eq!(st.max_attempts_before_circuit_break, Some(3));
        assert_eq!(st.cooldown_until_ms, Some(999999));
        assert_eq!(st.circuit_broken, Some(false));

        let resp = mgr
            .handle_unlock_request(UnlockRequest {
                request_id: Some("u-1".to_string()),
                unlock_method: Some("pattern".to_string()),
                pattern_path: Some(vec![0, 1, 2, 5, 8]),
                wake_screen_only: Some(false),
                remember: Some(false),
                ..Default::default()
            })
            .await;
        assert!(resp.ok);
        assert!(resp.unlocked);
        assert_eq!(resp.lock_state.as_deref(), Some("unlocked"));
        assert_eq!(resp.consecutive_failures, Some(0));

        let sent = captured.lock().unwrap().clone().expect("captured body");
        assert_eq!(sent["unlockMethod"], "pattern");
        assert_eq!(sent["patternPath"], json!([0, 1, 2, 5, 8]));
        assert_eq!(sent["wakeScreenOnly"], false);

        // Wrong token must fail closed cleanly without leaking token
        let unauth_mgr = WindowsUnlockManager::new_external_for_test(&dir, port, "wrong-token".to_string());
        let unauth_resp = unauth_mgr
            .handle_unlock_request(UnlockRequest {
                request_id: Some("u-401".to_string()),
                password: Some("my-super-secret-pin".to_string()),
                ..Default::default()
            })
            .await;
        assert!(!unauth_resp.ok);
        assert!(!unauth_resp.unlocked);
        assert!(unauth_resp.message.contains("401"));
        assert!(!unauth_resp.message.contains("my-super-secret-pin"));
        assert!(!unauth_resp.message.contains("wrong-token"));

        server.abort();

        // Unreachable port must fail closed cleanly without leaking secrets
        let dead_mgr = WindowsUnlockManager::new_external_for_test(&dir, port, "secret-ipc-token".to_string());
        let dead_st = dead_mgr.status().await;
        assert!(!dead_st.supported);
        let dead_resp = dead_mgr
            .handle_unlock_request(UnlockRequest {
                request_id: Some("u-dead".to_string()),
                password: Some("my-super-secret-pin".to_string()),
                ..Default::default()
            })
            .await;
        assert!(!dead_resp.ok);
        assert!(!dead_resp.unlocked);
        assert!(!dead_resp.message.contains("my-super-secret-pin"));
        assert!(!dead_resp.message.contains("secret-ipc-token"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
