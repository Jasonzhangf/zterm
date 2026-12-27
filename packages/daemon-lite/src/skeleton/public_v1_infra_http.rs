use crate::config::settings::{
    android_host_tier_and_full_fs, is_android_host_mode,
};
use crate::operators::android_shell_file_scope_policy::{
    check_android_file_read_allowed, resolve_android_hub_root,
};
use crate::operators::public_v1::{now_iso, now_ms, PublicV1Runtime};
use crate::operators::quick_phrases::{self, QuickPhraseRecord};
use crate::skeleton::public_v1_http::unauthorized;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;

const DEFAULT_HUB_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
const T2S_PHYSICAL_HUB_ROOT: &str = "/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub";

fn bad_request(code: &str, message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "ok": false, "code": code, "message": message })),
    )
        .into_response()
}

fn internal_error(code: &str, message: impl Into<String>) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "ok": false, "code": code, "message": message.into() })),
    )
        .into_response()
}

fn resolve_hub_root(rt: &PublicV1Runtime) -> PathBuf {
    let fallback = rt.zterm_dir.join("zterm-hub");
    if is_android_host_mode() {
        let (tier, full_fs) = android_host_tier_and_full_fs();
        let shared = std::env::var("ZTERM_ANDROID_FILE_ROOT")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| fallback.display().to_string());
        let sandbox = rt.zterm_dir.display().to_string();
        if let Ok(override_dir) = std::env::var("ZTERM_HUB_DIR") {
            let trimmed = override_dir.trim();
            if !trimmed.is_empty() {
                let gated = resolve_android_hub_root(tier, full_fs, trimmed, &shared, &sandbox);
                return PathBuf::from(gated);
            }
        }
        return PathBuf::from(shared);
    }
    if let Ok(override_dir) = std::env::var("ZTERM_HUB_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Some(home) = dirs::home_dir() {
        let mount_parent = home.join("Mounts").join("t2s-nvme11");
        if mount_parent.is_dir() {
            return mount_parent.join("zterm-hub");
        }
    }
    let t2s_parent = Path::new("/tmp/zfsv3/nvme11/18675515367a/data");
    if t2s_parent.is_dir() {
        return PathBuf::from(T2S_PHYSICAL_HUB_ROOT);
    }
    fallback
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", uuid::Uuid::new_v4()));
    let payload = format!("{}\n", serde_json::to_string_pretty(value).unwrap_or_default());
    fs::write(&tmp, payload)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn read_json_vec<T: for<'de> Deserialize<'de>>(path: &Path) -> Vec<T> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<T>>(&raw).ok())
        .unwrap_or_default()
}

// ---------- /v1/capabilities ----------

async fn handle_capabilities(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let pty_backend = rt
        .pty_manager()
        .map(|p| p.backend_kind().to_string())
        .unwrap_or_else(|| "detached".to_string());
    let hub_root = resolve_hub_root(&rt);
    Json(json!({
        "ok": true,
        "schemaVersion": 1,
        "deviceId": rt.device_id,
        "daemonHostId": rt.daemon_host_id,
        "ptyBackend": pty_backend,
        "ztermDir": rt.zterm_dir,
        "hubRoot": hub_root,
        "capabilities": {
            "auth": ["/v1/auth/status", "/v1/auth/login", "/v1/auth/logout"],
            "apps": ["/v1/apps/register", "/v1/apps/heartbeat", "/v1/apps/:app_id/:instance_id", "/v1/directory"],
            "messages": ["/v1/messages/send", "/v1/messages/stream", "/v1/messages/:id/ack", "/v1/messages/:id/consume", "/v1/messages/:id/status", "/v1/peer/deliver"],
            "terminal": ["/v1/terminal/sessions", "/v1/terminal/sessions/:name/input", "/v1/terminal/exec"],
            "fileHub": ["/v1/hub/items", "/v1/hub/items/:item_id"],
            "clipboard": ["/v1/clipboard", "/v1/clipboard/share"],
            "phrases": ["/v1/phrases", "/v1/phrases/:phrase_id"],
            "quickPhrases": ["/v1/quick-phrases"],
            "deliveries": ["/api/v1/deliveries", "/api/v1/deliveries/:id"]
        }
    }))
    .into_response()
}

// ---------- /v1/terminal/* ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateSessionBody {
    session_name: String,
    cwd: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    ttl_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionInputBody {
    data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecBody {
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
}

async fn handle_terminal_list_sessions(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let Some(pty) = rt.pty_manager() else {
        return internal_error("pty_unavailable", "PTY manager is not attached");
    };
    let sessions = pty.list_sessions();
    Json(json!({
        "ok": true,
        "backend": pty.backend_kind(),
        "sessions": sessions,
    }))
    .into_response()
}

async fn handle_terminal_create_session(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Json(body): Json<CreateSessionBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let Some(pty) = rt.pty_manager() else {
        return internal_error("pty_unavailable", "PTY manager is not attached");
    };
    let name = body.session_name.trim();
    if name.is_empty() {
        return bad_request("invalid_session_name", "sessionName is required");
    }
    let cols = body.cols.unwrap_or(120).max(20);
    let rows = body.rows.unwrap_or(36).max(5);
    if let Err(err) =
        pty.create_session_with_options(name, cols, rows, body.cwd.as_deref(), body.ttl_ms)
    {
        return bad_request("create_session_failed", &err.to_string());
    }
    Json(json!({ "ok": true, "sessionName": name })).into_response()
}

async fn handle_terminal_delete_session(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    AxumPath(name): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let Some(pty) = rt.pty_manager() else {
        return internal_error("pty_unavailable", "PTY manager is not attached");
    };
    if let Err(err) = pty.kill_session(&name) {
        return bad_request("kill_session_failed", &err.to_string());
    }
    Json(json!({ "ok": true, "sessionName": name })).into_response()
}

async fn handle_terminal_session_input(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    AxumPath(name): AxumPath<String>,
    Json(body): Json<SessionInputBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let Some(pty) = rt.pty_manager() else {
        return internal_error("pty_unavailable", "PTY manager is not attached");
    };
    if let Err(err) = pty.write_input(&name, body.data.as_bytes()) {
        return bad_request("write_input_failed", &err.to_string());
    }
    Json(json!({ "ok": true, "sessionName": name, "bytes": body.data.len() })).into_response()
}

async fn handle_terminal_exec(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Json(body): Json<ExecBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let cmd_str = body.command.trim();
    if cmd_str.is_empty() {
        return bad_request("invalid_command", "command is required");
    }
    let timeout_ms = body.timeout_ms.unwrap_or(30_000).clamp(500, 600_000);

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", cmd_str]);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let shell = if Path::new("/bin/sh").exists() {
            "/bin/sh"
        } else if Path::new("/system/bin/sh").exists() {
            "/system/bin/sh"
        } else {
            "/bin/sh"
        };
        let mut c = Command::new(shell);
        c.args(["-lc", cmd_str]);
        c
    };

    if let Some(cwd) = body.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cmd.current_dir(cwd);
    }

    match tokio::time::timeout(Duration::from_millis(timeout_ms), cmd.output()).await {
        Ok(Ok(output)) => Json(json!({
            "ok": output.status.success(),
            "exitCode": output.status.code().unwrap_or(-1),
            "stdout": String::from_utf8_lossy(&output.stdout),
            "stderr": String::from_utf8_lossy(&output.stderr),
            "timedOut": false,
        }))
        .into_response(),
        Ok(Err(err)) => internal_error("exec_spawn_failed", err.to_string()),
        Err(_) => (
            StatusCode::GATEWAY_TIMEOUT,
            Json(json!({
                "ok": false,
                "code": "exec_timeout",
                "exitCode": 124,
                "timedOut": true,
                "message": format!("command timed out after {timeout_ms}ms"),
            })),
        )
            .into_response(),
    }
}

// ---------- /v1/hub/* ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubItem {
    item_id: String,
    file_name: String,
    bytes: u64,
    sha256: String,
    source_device: String,
    target_devices: Vec<String>,
    route: String,
    storage_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    hub_rel_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<String>,
    created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubManifest {
    schema_version: String,
    updated_at: String,
    items: Vec<HubItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubPutBody {
    file_path: Option<String>,
    file_name: Option<String>,
    content_base64: Option<String>,
    target_devices: Option<Vec<String>>,
    message: Option<String>,
    agent: Option<String>,
    ttl_ms: Option<u64>,
}

fn read_pruned_manifest(hub_root: &Path) -> HubManifest {
    let manifest_path = hub_root.join("hub-manifest.json");
    let raw = fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|s| serde_json::from_str::<HubManifest>(&s).ok());
    let now = chrono::Utc::now();
    let items = raw
        .map(|m| {
            m.items
                .into_iter()
                .filter(|item| {
                    item.expires_at
                        .as_deref()
                        .and_then(|ts| chrono::DateTime::parse_from_rfc3339(ts).ok())
                        .map(|exp| exp.with_timezone(&chrono::Utc) > now)
                        .unwrap_or(true)
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    HubManifest {
        schema_version: "zterm-file-hub/v1".to_string(),
        updated_at: now_iso(),
        items,
    }
}

async fn handle_hub_list(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let hub_root = resolve_hub_root(&rt);
    let manifest = read_pruned_manifest(&hub_root);
    Json(json!({
        "ok": true,
        "rootDir": hub_root,
        "manifest": manifest,
    }))
    .into_response()
}

async fn handle_hub_put(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Json(body): Json<HubPutBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let bytes: Vec<u8>;
    let file_name: String;

    if let Some(src) = body.file_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if is_android_host_mode() {
            let (tier, full_fs) = android_host_tier_and_full_fs();
            let sandbox = rt.zterm_dir.display().to_string();
            if let Err(code) = check_android_file_read_allowed(tier, full_fs, src, &sandbox) {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({
                        "ok": false,
                        "code": code,
                        "message": "Android host file scope policy denied access to requested path",
                    })),
                )
                    .into_response();
            }
        }
        let src_path = Path::new(src);
        let Ok(data) = fs::read(src_path) else {
            return bad_request("file_not_readable", &format!("cannot read {src}"));
        };
        file_name = body
            .file_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| src_path.file_name().map(|n| n.to_string_lossy().to_string()))
            .unwrap_or_else(|| "file.bin".to_string());
        bytes = data;
    } else if let Some(b64) = body.content_base64.as_deref() {
        let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(b64) else {
            return bad_request("invalid_base64", "contentBase64 is not valid base64");
        };
        file_name = body
            .file_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("payload.bin")
            .to_string();
        bytes = decoded;
    } else {
        return bad_request("missing_file_source", "filePath or contentBase64 is required");
    }

    let safe_name = Path::new(&file_name)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file.bin".to_string());
    let hub_root = resolve_hub_root(&rt);
    let item_id = format!("hub-{}", &uuid::Uuid::new_v4().to_string()[..12]);
    let rel_path = format!("items/{item_id}/{safe_name}");
    let dest_path = hub_root.join("items").join(&item_id).join(&safe_name);
    if let Some(parent) = dest_path.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            return internal_error("hub_mkdir_failed", err.to_string());
        }
    }
    if let Err(err) = fs::write(&dest_path, &bytes) {
        return internal_error("hub_write_failed", err.to_string());
    }

    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let sha256 = format!("{:x}", hasher.finalize());

    let ttl_ms = body.ttl_ms.unwrap_or(DEFAULT_HUB_TTL_MS);
    let expires_at = if ttl_ms > 0 {
        Some((chrono::Utc::now() + chrono::Duration::milliseconds(ttl_ms as i64)).to_rfc3339())
    } else {
        None
    };

    let item = HubItem {
        item_id: item_id.clone(),
        file_name: safe_name,
        bytes: bytes.len() as u64,
        sha256,
        source_device: rt.device_id.clone(),
        target_devices: body.target_devices.unwrap_or_else(|| vec!["*".to_string()]),
        route: "t2s-shared-hub".to_string(),
        storage_kind: "t2s-hub".to_string(),
        hub_rel_path: Some(rel_path),
        message: body.message,
        agent: body.agent,
        created_at: now_iso(),
        expires_at,
    };

    let mut manifest = read_pruned_manifest(&hub_root);
    manifest.items.retain(|i| i.item_id != item.item_id);
    manifest.items.insert(0, item.clone());
    manifest.updated_at = now_iso();
    if let Err(err) = atomic_write_json(&hub_root.join("hub-manifest.json"), &manifest) {
        return internal_error("hub_manifest_write_failed", err.to_string());
    }

    Json(json!({ "ok": true, "rootDir": hub_root, "item": item })).into_response()
}

async fn handle_hub_delete(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    AxumPath(item_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let hub_root = resolve_hub_root(&rt);
    let mut manifest = read_pruned_manifest(&hub_root);
    let before = manifest.items.len();
    manifest.items.retain(|i| i.item_id != item_id);
    if manifest.items.len() == before {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "code": "not_found", "message": "hub item not found" })),
        )
            .into_response();
    }
    let _ = fs::remove_dir_all(hub_root.join("items").join(&item_id));
    manifest.updated_at = now_iso();
    if let Err(err) = atomic_write_json(&hub_root.join("hub-manifest.json"), &manifest) {
        return internal_error("hub_manifest_write_failed", err.to_string());
    }
    Json(json!({ "ok": true, "removedId": item_id })).into_response()
}

// ---------- /v1/clipboard & /v1/phrases ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardItem {
    entry_id: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_png_base64: Option<String>,
    source_device: String,
    created_at: String,
    updated_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    shared: Option<bool>,
}

#[derive(Deserialize)]
struct ClipboardQuery {
    scope: Option<String>,
    filter: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareClipboardBody {
    kind: String,
    text: Option<String>,
    image_png_base64: Option<String>,
    source_device: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavePhraseBody {
    phrase_id: Option<String>,
    title: String,
    content: String,
    shortcut_code: Option<String>,
}

async fn handle_clipboard_list(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Query(q): Query<ClipboardQuery>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let scope = q.scope.as_deref().unwrap_or("local");
    let filter = q.filter.as_deref().unwrap_or("mixed-chronological");
    let path = if scope == "shared" {
        resolve_hub_root(&rt).join("shared-clipboard.json")
    } else {
        rt.zterm_dir.join("clipboard-history.json")
    };
    let mut items = read_json_vec::<ClipboardItem>(&path);
    items.retain(|item| match filter {
        "text-only" => item.kind == "text",
        "images-only" => item.kind == "image",
        _ => true,
    });
    items.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    Json(json!({ "ok": true, "scope": scope, "filter": filter, "items": items })).into_response()
}

async fn handle_clipboard_share(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Json(body): Json<ShareClipboardBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    if body.kind != "text" && body.kind != "image" {
        return bad_request("invalid_kind", "kind must be 'text' or 'image'");
    }
    let now = now_ms();
    let item = ClipboardItem {
        entry_id: format!("clip-{}", &uuid::Uuid::new_v4().to_string()[..12]),
        kind: body.kind.clone(),
        text: body.text,
        image_png_base64: body.image_png_base64,
        source_device: body.source_device.unwrap_or_else(|| rt.device_id.clone()),
        created_at: now_iso(),
        updated_at_ms: now,
        shared: Some(true),
    };
    let path = resolve_hub_root(&rt).join("shared-clipboard.json");
    let mut items = read_json_vec::<ClipboardItem>(&path);
    items.retain(|existing| {
        if existing.kind != item.kind {
            return true;
        }
        if item.kind == "text" {
            existing.text != item.text
        } else {
            existing.image_png_base64 != item.image_png_base64
        }
    });
    items.insert(0, item.clone());
    items.truncate(100);
    if let Err(err) = atomic_write_json(&path, &items) {
        return internal_error("clipboard_share_write_failed", err.to_string());
    }
    Json(json!({ "ok": true, "item": item, "items": items })).into_response()
}

async fn handle_phrases_list(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let phrases = quick_phrases::visible_quick_phrases(&quick_phrases::load_quick_phrases(&rt));
    Json(json!({ "ok": true, "phrases": phrases })).into_response()
}

async fn handle_phrases_save(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Json(body): Json<SavePhraseBody>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    if body.content.trim().is_empty() {
        return bad_request("invalid_phrase", "content is required");
    }
    let path = quick_phrases::quick_phrases_path(&rt);
    let mut phrases = quick_phrases::load_quick_phrases_from_path(&path);
    let now = now_iso();
    let phrase_id = body
        .phrase_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("phrase-{}", &uuid::Uuid::new_v4().to_string()[..12]));
    let existing = phrases.iter().find(|p| p.phrase_id == phrase_id);
    let created_at = existing
        .map(|p| p.created_at.clone())
        .unwrap_or_else(|| now.clone());
    let previous_ms = existing.map(|p| p.updated_at_ms).unwrap_or(0);
    let updated_at_ms = std::cmp::max(now_ms(), previous_ms + 1);
    let shortcut_code = body
        .shortcut_code
        .map(|code| code.trim().to_string())
        .filter(|code| !code.is_empty());
    phrases.retain(|p| p.phrase_id != phrase_id);
    let saved = QuickPhraseRecord {
        phrase_id,
        title: if body.title.trim().is_empty() {
            "未命名短语".to_string()
        } else {
            body.title.trim().to_string()
        },
        content: body.content,
        shortcut_code,
        created_at,
        updated_at: now,
        updated_at_ms,
        deleted: None,
    };
    phrases.insert(0, saved.clone());
    if let Err(err) = atomic_write_json(&path, &phrases) {
        return internal_error("phrases_write_failed", err.to_string());
    }
    let visible = quick_phrases::visible_quick_phrases(&phrases);
    Json(json!({ "ok": true, "phrase": saved, "phrases": visible })).into_response()
}

async fn handle_phrases_delete(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    AxumPath(phrase_id): AxumPath<String>,
) -> Response {
    if !rt.is_local_authorized(&headers, None) {
        return unauthorized();
    }
    let path = quick_phrases::quick_phrases_path(&rt);
    let phrases = quick_phrases::load_quick_phrases_from_path(&path);
    let now = now_iso();
    let now_u64 = now_ms();
    let tombstoned: Vec<QuickPhraseRecord> = phrases
        .into_iter()
        .map(|mut phrase| {
            let hit = phrase.phrase_id == phrase_id;
            phrase.deleted = hit.then_some(true).or(phrase.deleted);
            phrase.updated_at = hit.then(|| now.clone()).unwrap_or(phrase.updated_at);
            phrase.updated_at_ms = hit
                .then(|| std::cmp::max(now_u64, phrase.updated_at_ms + 1))
                .unwrap_or(phrase.updated_at_ms);
            phrase
        })
        .collect();
    if let Err(err) = atomic_write_json(&path, &tombstoned) {
        return internal_error("phrases_write_failed", err.to_string());
    }
    let visible = quick_phrases::visible_quick_phrases(&tombstoned);
    Json(json!({ "ok": true, "removedId": phrase_id, "phrases": visible })).into_response()
}

pub fn v1_infra_router(rt: Arc<PublicV1Runtime>) -> Router<Arc<PublicV1Runtime>> {
    Router::new()
        .route("/v1/capabilities", get(handle_capabilities))
        .route(
            "/v1/terminal/sessions",
            get(handle_terminal_list_sessions).post(handle_terminal_create_session),
        )
        .route(
            "/v1/terminal/sessions/:name",
            delete(handle_terminal_delete_session),
        )
        .route(
            "/v1/terminal/sessions/:name/input",
            post(handle_terminal_session_input),
        )
        .route("/v1/terminal/exec", post(handle_terminal_exec))
        .route(
            "/v1/hub/items",
            get(handle_hub_list).post(handle_hub_put),
        )
        .route("/v1/hub/items/:item_id", delete(handle_hub_delete))
        .route("/v1/clipboard", get(handle_clipboard_list))
        .route("/v1/clipboard/share", post(handle_clipboard_share))
        .route(
            "/v1/phrases",
            get(handle_phrases_list).post(handle_phrases_save),
        )
        .route("/v1/phrases/:phrase_id", delete(handle_phrases_delete))
        .with_state(rt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::DaemonConfig;
    use crate::skeleton::public_v1_http::v1_router;
    use tokio::net::TcpListener;

    fn test_cfg(dir: &Path, device_id: &str, token: &str, port: u16) -> DaemonConfig {
        DaemonConfig {
            host: "127.0.0.1".to_string(),
            port,
            auth_token: token.to_string(),
            daemon_host_id: device_id.to_string(),
            device_id: device_id.to_string(),
            zterm_dir: dir.to_path_buf(),
            config_path: dir.join("config.json"),
            relay: None,
            storage: None,
        }
    }

    #[tokio::test]
    async fn capabilities_hub_clipboard_phrases_and_exec_work_end_to_end() {
        let tmp = std::env::temp_dir().join(format!("zterm-infra-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let hub_dir = tmp.join("hub");
        std::env::set_var("ZTERM_HUB_DIR", &hub_dir);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let rt = PublicV1Runtime::new(&test_cfg(&tmp, "dev-infra", "tok-infra", port), port);
        let app = v1_router(Arc::clone(&rt));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{port}");

        // 1. Capabilities
        let caps: Value = client
            .get(format!("{base}/v1/capabilities"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(caps["ok"], true);
        assert!(caps["capabilities"]["fileHub"].is_array());

        // 2. Hub put -> list -> delete
        let put_res: Value = client
            .post(format!("{base}/v1/hub/items"))
            .bearer_auth("tok-infra")
            .json(&json!({
                "fileName": "hello.txt",
                "contentBase64": base64::engine::general_purpose::STANDARD.encode(b"hello-infra"),
                "message": "from test"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(put_res["ok"], true);
        let item_id = put_res["item"]["itemId"].as_str().unwrap().to_string();

        let list_res: Value = client
            .get(format!("{base}/v1/hub/items"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(list_res["manifest"]["items"].as_array().unwrap().len(), 1);

        let del_res: Value = client
            .delete(format!("{base}/v1/hub/items/{item_id}"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(del_res["ok"], true);

        // 3. Clipboard share & filter
        let _ = client
            .post(format!("{base}/v1/clipboard/share"))
            .bearer_auth("tok-infra")
            .json(&json!({ "kind": "text", "text": "git status" }))
            .send()
            .await
            .unwrap();
        let _ = client
            .post(format!("{base}/v1/clipboard/share"))
            .bearer_auth("tok-infra")
            .json(&json!({ "kind": "image", "imagePngBase64": "iVBORw0KGgo=" }))
            .send()
            .await
            .unwrap();
        let text_only: Value = client
            .get(format!("{base}/v1/clipboard?scope=shared&filter=text-only"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(text_only["items"].as_array().unwrap().len(), 1);
        assert_eq!(text_only["items"][0]["kind"], "text");

        // 4. Quick phrases CRUD
        let saved: Value = client
            .post(format!("{base}/v1/phrases"))
            .bearer_auth("tok-infra")
            .json(&json!({ "title": "Git 状态", "content": "git status -sb" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let phrase_id = saved["phrase"]["phraseId"].as_str().unwrap().to_string();
        let phrases: Value = client
            .get(format!("{base}/v1/phrases"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(phrases["phrases"].as_array().unwrap().len(), 1);
        let _ = client
            .delete(format!("{base}/v1/phrases/{phrase_id}"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap();

        // 5. Terminal exec
        let exec_res: Value = client
            .post(format!("{base}/v1/terminal/exec"))
            .bearer_auth("tok-infra")
            .json(&json!({ "command": "echo infra-ok" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(exec_res["ok"], true);
        assert!(exec_res["stdout"].as_str().unwrap().contains("infra-ok"));

        server.abort();
        std::env::remove_var("ZTERM_HUB_DIR");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn quick_phrases_lww_sync_end_to_end() {
        let tmp = std::env::temp_dir().join(format!("zterm-quick-phrases-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let rt = PublicV1Runtime::new(&test_cfg(&tmp, "dev-qp", "tok-qp", port), port);
        let app = v1_router(Arc::clone(&rt));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{port}");
        let anchor_ms = now_ms();

        // 1. Empty list before any write.
        let empty: Value = client
            .get(format!("{base}/v1/quick-phrases"))
            .bearer_auth("tok-qp")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(empty["ok"], true);
        assert!(empty["phrases"].as_array().unwrap().is_empty());

        // 2. PUT a bare array (full/partial push from a peer node).
        let first: Value = client
            .put(format!("{base}/v1/quick-phrases"))
            .bearer_auth("tok-qp")
            .json(&json!([
                {
                    "phraseId": "phrase-a",
                    "title": "Git 状态",
                    "content": "git status -sb",
                    "shortcutCode": "gs",
                    "createdAt": "2026-12-27T00:00:00.000Z",
                    "updatedAt": "2026-12-27T00:00:01.000Z",
                    "updatedAtMs": anchor_ms + 1000
                }
            ]))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(first["ok"], true);
        assert_eq!(first["phrases"].as_array().unwrap().len(), 1);
        assert_eq!(first["phrases"][0]["shortcutCode"], "gs");

        // 3. Stale LWW push must not overwrite the newer local record.
        let stale: Value = client
            .put(format!("{base}/v1/quick-phrases"))
            .bearer_auth("tok-qp")
            .json(&json!({ "phrases": [{
                "phraseId": "phrase-a",
                "title": "旧标题",
                "content": "old",
                "createdAt": "2026-12-27T00:00:00.000Z",
                "updatedAt": "2026-12-27T00:00:00.500Z",
                "updatedAtMs": anchor_ms + 500
            }] }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(stale["phrases"][0]["title"], "Git 状态");
        assert_eq!(stale["phrases"][0]["content"], "git status -sb");

        // 4. Newer tombstone deletes the phrase for visible readers while
        //    staying in the sync payload for other replicas.
        let deleted: Value = client
            .put(format!("{base}/v1/quick-phrases"))
            .bearer_auth("tok-qp")
            .json(&json!({ "phrases": [{
                "phraseId": "phrase-a",
                "title": "Git 状态",
                "content": "git status -sb",
                "createdAt": "2026-12-27T00:00:00.000Z",
                "updatedAt": "2026-12-27T00:00:05.000Z",
                "updatedAtMs": anchor_ms + 5000,
                "deleted": true
            }] }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(deleted["phrases"][0]["deleted"], true);
        let visible_legacy: Value = client
            .get(format!("{base}/v1/phrases"))
            .bearer_auth("tok-qp")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(visible_legacy["phrases"].as_array().unwrap().is_empty());

        // 5. Legacy /v1/phrases save writes the enriched record shape and
        //    DELETE leaves a tombstone instead of dropping it.
        let saved: Value = client
            .post(format!("{base}/v1/phrases"))
            .bearer_auth("tok-qp")
            .json(&json!({ "title": "批准", "content": "批准", "shortcutCode": "ok" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(saved["phrase"]["shortcutCode"], "ok");
        assert!(saved["phrase"]["updatedAtMs"].as_u64().unwrap() > 0);
        let saved_id = saved["phrase"]["phraseId"].as_str().unwrap().to_string();
        let _ = client
            .delete(format!("{base}/v1/phrases/{saved_id}"))
            .bearer_auth("tok-qp")
            .send()
            .await
            .unwrap();
        let after_delete: Value = client
            .get(format!("{base}/v1/quick-phrases"))
            .bearer_auth("tok-qp")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let tombstone = after_delete["phrases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["phraseId"] == saved_id.as_str())
            .expect("tombstone record stays in sync payload");
        assert_eq!(tombstone["deleted"], true);

        // 6. Auth is required on both verbs.
        let unauthorized_get = client.get(format!("{base}/v1/quick-phrases")).send().await.unwrap();
        assert_eq!(unauthorized_get.status().as_u16(), 401);

        server.abort();
        let _ = fs::remove_dir_all(&tmp);
    }
}
