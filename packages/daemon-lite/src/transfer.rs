use crate::media_bridge::MediaBridge;
use crate::protocol::OutboundFrame;
use crate::pty::PtyManager;
use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::mpsc;

pub const WS_TRANSFER_CHUNK_BYTES: usize = 16 * 1024;
const HTTP_STREAM_READ_BYTES: usize = 64 * 1024;
const MAX_COMPLETED_UPLOAD_CACHE: usize = 64;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn sanitize_single_name(raw: &str, fallback: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == '\0' || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn sanitize_id(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .take(120)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        uuid::Uuid::new_v4().to_string()
    } else {
        cleaned
    }
}

pub fn expand_user_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    if trimmed.is_empty() || trimmed == "~" {
        return home;
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home.join(rest);
    }
    PathBuf::from(trimmed)
}

fn shell_escape_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    if s.chars()
        .all(|c| c.is_ascii_alphanumeric() || "/._-@:+".contains(c))
    {
        s.into_owned()
    } else {
        format!("'{}'", s.replace('\'', "'\\''"))
    }
}

fn cors_headers() -> [(&'static str, &'static str); 4] {
    [
        ("access-control-allow-origin", "*"),
        ("access-control-allow-methods", "GET, POST, HEAD, OPTIONS"),
        (
            "access-control-allow-headers",
            "Authorization, Content-Type, Range, X-Upload-Id",
        ),
        (
            "access-control-expose-headers",
            "Content-Length, Content-Range, Accept-Ranges",
        ),
    ]
}

fn apply_cors(mut resp: Response) -> Response {
    let headers = resp.headers_mut();
    for (k, v) in cors_headers() {
        if let Ok(val) = HeaderValue::from_str(v) {
            headers.insert(k, val);
        }
    }
    resp
}

pub fn options_cors_response() -> Response {
    apply_cors(StatusCode::NO_CONTENT.into_response())
}

fn write_image_to_clipboard(path: &Path, mime_type: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let lower_mime = mime_type.to_ascii_lowercase();
        let lower_ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let (target_path, temp_png, apple_class) =
            if lower_mime.contains("png") || lower_ext == "png" {
                (path.to_path_buf(), None, "«class PNGf»")
            } else if lower_mime.contains("jpeg")
                || lower_mime.contains("jpg")
                || lower_ext == "jpg"
                || lower_ext == "jpeg"
            {
                (path.to_path_buf(), None, "JPEG picture")
            } else {
                let converted = path.with_extension("zterm-clip.png");
                let status = Command::new("/usr/bin/sips")
                    .args(["-s", "format", "png"])
                    .arg(path)
                    .arg("--out")
                    .arg(&converted)
                    .output()
                    .map_err(|e| format!("sips failed: {e}"))?;
                if !status.status.success() {
                    return Err(format!(
                        "sips convert failed: {}",
                        String::from_utf8_lossy(&status.stderr)
                    ));
                }
                (converted.clone(), Some(converted), "«class PNGf»")
            };

        let escaped = target_path
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let script = format!("set the clipboard to (read (POSIX file \"{escaped}\") as {apple_class})");
        let out = Command::new("/usr/bin/osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| format!("osascript failed: {e}"))?;
        if let Some(tmp) = temp_png {
            let _ = fs::remove_file(tmp);
        }
        if !out.status.success() {
            return Err(format!(
                "osascript clipboard failed: {}",
                String::from_utf8_lossy(&out.stderr)
            ));
        }
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        let _ = mime_type;
        if let Ok(status) = Command::new("wl-copy")
            .args(["--type", "image/png"])
            .stdin(std::fs::File::open(path).map_err(|e| e.to_string())?)
            .status()
        {
            if status.success() {
                return Ok(());
            }
        }
        let status = Command::new("xclip")
            .args(["-selection", "clipboard", "-t", "image/png", "-i"])
            .arg(path)
            .status()
            .map_err(|e| format!("clipboard helper failed: {e}"))?;
        if !status.success() {
            return Err("xclip returned non-zero status".to_string());
        }
        return Ok(());
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (path, mime_type);
        Ok(())
    }
}

fn reveal_file_in_manager(path: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("/usr/bin/open").arg("-R").arg(path).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(parent) = path.parent() {
            let _ = Command::new("xdg-open").arg(parent).spawn();
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = path;
    }
}

fn parse_byte_range(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
    let spec = header_val.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start: u64 = start_s.parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_s.is_empty() {
        total_len - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

#[derive(Debug, Clone)]
struct WsUploadSession {
    part_path: PathBuf,
    target_dir: String,
    file_name: String,
    file_size: u64,
    chunk_count: usize,
    received_chunks: HashSet<usize>,
    contiguous_acked: usize,
    reveal_in_file_manager: bool,
    paste_image: Option<Value>,
}

#[derive(Debug, Clone)]
struct CompletedUpload {
    file_path: PathBuf,
    bytes: u64,
    paste_image: Option<Value>,
}

#[derive(Debug, Clone)]
struct PendingBinaryAttach {
    name: String,
    mime_type: String,
    byte_length: usize,
    paste_target: Option<Value>,
    session_name: String,
    channel_id: String,
    buf: Vec<u8>,
}

#[derive(Deserialize)]
pub struct RemoteTransferQuery {
    pub mode: Option<String>,
    pub name: Option<String>,
    #[serde(rename = "mimeType")]
    pub mime_type: Option<String>,
    pub token: Option<String>,
    #[serde(rename = "uploadId")]
    pub upload_id: Option<String>,
    pub offset: Option<u64>,
    #[serde(rename = "totalBytes")]
    pub total_bytes: Option<u64>,
    #[serde(rename = "final")]
    pub is_final: Option<String>,
    #[serde(rename = "targetDir")]
    pub target_dir: Option<String>,
    #[serde(rename = "sessionName")]
    pub session_name: Option<String>,
    #[serde(rename = "pasteSequence")]
    pub paste_sequence: Option<String>,
    #[serde(rename = "streamId")]
    pub stream_id: Option<String>,
    #[serde(rename = "targetId")]
    pub target_id: Option<String>,
    #[serde(rename = "pasteShortcut")]
    pub paste_shortcut: Option<String>,
    #[serde(rename = "revealInFileManager")]
    pub reveal_in_file_manager: Option<String>,
}

#[derive(Deserialize)]
pub struct RemoteTransferStatusQuery {
    #[serde(rename = "uploadId")]
    pub upload_id: Option<String>,
    pub token: Option<String>,
}

#[derive(Deserialize)]
pub struct FileDownloadQuery {
    pub path: Option<String>,
    pub token: Option<String>,
}

pub struct TransferManager {
    uploads_dir: PathBuf,
    partial_dir: PathBuf,
    active_ws_uploads: Mutex<HashMap<String, WsUploadSession>>,
    completed_uploads: Mutex<HashMap<String, CompletedUpload>>,
    completed_order: Mutex<VecDeque<String>>,
    pending_attach: Mutex<HashMap<String, PendingBinaryAttach>>,
}

impl TransferManager {
    pub fn new(zterm_dir: &Path) -> Arc<Self> {
        let uploads_dir = zterm_dir.join("uploads");
        let partial_dir = uploads_dir.join(".partial");
        let _ = fs::create_dir_all(&partial_dir);
        Arc::new(Self {
            uploads_dir,
            partial_dir,
            active_ws_uploads: Mutex::new(HashMap::new()),
            completed_uploads: Mutex::new(HashMap::new()),
            completed_order: Mutex::new(VecDeque::new()),
            pending_attach: Mutex::new(HashMap::new()),
        })
    }

    pub fn is_transfer_message(msg_type: &str) -> bool {
        matches!(
            msg_type,
            "file-list-request"
                | "file-create-directory-request"
                | "file-upload-start"
                | "file-upload-chunk"
                | "file-upload-end"
                | "file-download-request"
                | "paste-image"
                | "paste-image-from-upload"
                | "attach-file-start"
        )
    }

    fn record_completed_upload(&self, request_id: String, completed: CompletedUpload) {
        let mut map = self.completed_uploads.lock().unwrap();
        let mut order = self.completed_order.lock().unwrap();
        map.insert(request_id.clone(), completed);
        order.push_back(request_id);
        while order.len() > MAX_COMPLETED_UPLOAD_CACHE {
            if let Some(old_id) = order.pop_front() {
                map.remove(&old_id);
            }
        }
    }

    fn resolve_final_destination(&self, target_dir: &str, file_name: &str, mode: &str) -> PathBuf {
        let safe_name = sanitize_single_name(file_name, "upload.bin");
        if mode == "downloads-reveal" {
            let downloads = dirs::download_dir()
                .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
                .unwrap_or_else(|| self.uploads_dir.clone());
            let _ = fs::create_dir_all(&downloads);
            return downloads.join(safe_name);
        }
        if target_dir.trim() == "zterm-paste-staging" || target_dir.trim().is_empty() {
            let _ = fs::create_dir_all(&self.uploads_dir);
            return self.uploads_dir.join(format!("{}-{safe_name}", now_ms()));
        }
        let dir = expand_user_path(target_dir);
        let _ = fs::create_dir_all(&dir);
        dir.join(safe_name)
    }

    fn apply_paste_image_action(
        &self,
        file_path: &Path,
        mime_type: &str,
        clipboard_only: bool,
        paste_sequence: Option<&str>,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
    ) -> Result<(), String> {
        let target_kind = paste_target
            .and_then(|t| t.get("kind"))
            .and_then(|v| v.as_str());

        if target_kind == Some("remote-window") && !clipboard_only {
            let stream_id = paste_target
                .and_then(|t| t.get("streamId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let target_id = paste_target
                .and_then(|t| t.get("targetId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let paste_shortcut = paste_target
                .and_then(|t| t.get("pasteShortcut"))
                .and_then(|v| v.as_str())
                .unwrap_or(if cfg!(target_os = "macos") {
                    "cmd+v"
                } else {
                    "ctrl+v"
                });

            write_image_to_clipboard(file_path, mime_type)?;
            if !stream_id.is_empty() && !target_id.is_empty() && media.is_available() {
                if let Ok(bytes) = fs::read(file_path) {
                    let (tx, _rx) = mpsc::channel::<Value>(4);
                    let msg = json!({
                        "type": "remote-clipboard-paste",
                        "payload": {
                            "streamId": stream_id,
                            "targetId": target_id,
                            "pasteShortcut": paste_shortcut,
                            "imagePngBase64": BASE64.encode(&bytes),
                        }
                    });
                    let _ = media.forward("daemon-http-paste", &msg, tx);
                }
            }
            return Ok(());
        }

        write_image_to_clipboard(file_path, mime_type)?;

        if !clipboard_only {
            let seq = paste_sequence.filter(|s| !s.is_empty()).unwrap_or("\x16");
            if let Some(sess) = session_name.filter(|s| !s.trim().is_empty()) {
                let _ = pty.write_input(sess, seq.as_bytes());
            } else if let Some(first) = pty.list_sessions().first() {
                let _ = pty.write_input(&first.name, seq.as_bytes());
            }
        }
        Ok(())
    }

    fn apply_attach_file_action(
        &self,
        file_path: &Path,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        pty: &Arc<PtyManager>,
    ) {
        let target_kind = paste_target
            .and_then(|t| t.get("kind"))
            .and_then(|v| v.as_str());
        if target_kind == Some("downloads-reveal") {
            reveal_file_in_manager(file_path);
            return;
        }
        let escaped = format!("{} ", shell_escape_path(file_path));
        if let Some(sess) = session_name.filter(|s| !s.trim().is_empty()) {
            let _ = pty.write_input(sess, escaped.as_bytes());
        } else if let Some(first) = pty.list_sessions().first() {
            let _ = pty.write_input(&first.name, escaped.as_bytes());
        }
    }

    pub async fn handle_http_upload_status(&self, q: RemoteTransferStatusQuery) -> Response {
        let Some(upload_id) = q.upload_id.as_deref().filter(|s| !s.trim().is_empty()) else {
            return apply_cors(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "ok": false, "message": "uploadId is required" })),
                )
                    .into_response(),
            );
        };
        let safe_id = sanitize_id(upload_id);
        let part_path = self.partial_dir.join(format!("{safe_id}.part"));
        let (exists, received_bytes) = match tokio::fs::metadata(&part_path).await {
            Ok(meta) => (true, meta.len()),
            Err(_) => (false, 0),
        };
        apply_cors(
            Json(json!({
                "ok": true,
                "uploadId": upload_id,
                "exists": exists,
                "receivedBytes": received_bytes,
                "complete": false,
            }))
            .into_response(),
        )
    }

    pub async fn handle_http_remote_transfer(
        &self,
        headers: HeaderMap,
        q: RemoteTransferQuery,
        body: Body,
        pty: Arc<PtyManager>,
        media: Arc<MediaBridge>,
    ) -> Response {
        let mode = q.mode.as_deref().unwrap_or("paste-image");
        let name = q.name.as_deref().unwrap_or(if mode == "attach-file" {
            "attachment"
        } else {
            "upload.png"
        });
        let mime_type = q
            .mime_type
            .as_deref()
            .unwrap_or("application/octet-stream");

        let upload_id = q
            .upload_id
            .clone()
            .or_else(|| {
                headers
                    .get("x-upload-id")
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| format!("http-{}", uuid::Uuid::new_v4()));
        let safe_id = sanitize_id(&upload_id);
        let _ = tokio::fs::create_dir_all(&self.partial_dir).await;
        let part_path = self.partial_dir.join(format!("{safe_id}.part"));

        let is_chunked = q.offset.is_some();
        let offset = q.offset.unwrap_or(0);

        let current_len = tokio::fs::metadata(&part_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);

        if is_chunked && offset > current_len {
            return apply_cors(
                (
                    StatusCode::CONFLICT,
                    Json(json!({
                        "ok": false,
                        "message": "upload offset ahead of persisted bytes",
                        "uploadId": upload_id,
                        "receivedBytes": current_len,
                    })),
                )
                    .into_response(),
            );
        }

        let mut file = match tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(!is_chunked)
            .open(&part_path)
            .await
        {
            Ok(f) => f,
            Err(err) => {
                return apply_cors(
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "ok": false, "message": format!("open staging file failed: {err}") })),
                    )
                        .into_response(),
                );
            }
        };

        if is_chunked {
            if let Err(err) = file.seek(SeekFrom::Start(offset)).await {
                return apply_cors(
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "ok": false, "message": format!("seek failed: {err}") })),
                    )
                        .into_response(),
                );
            }
        }

        let mut written: u64 = 0;
        let mut stream = body.into_data_stream();
        while let Some(chunk_res) = stream.next().await {
            match chunk_res {
                Ok(bytes) => {
                    if !bytes.is_empty() {
                        if let Err(err) = file.write_all(&bytes).await {
                            return apply_cors(
                                (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    Json(json!({ "ok": false, "message": format!("write failed: {err}") })),
                                )
                                    .into_response(),
                            );
                        }
                        written += bytes.len() as u64;
                    }
                }
                Err(err) => {
                    let _ = file.flush().await;
                    return apply_cors(
                        (
                            StatusCode::BAD_REQUEST,
                            Json(json!({
                                "ok": false,
                                "message": format!("stream interrupted: {err}"),
                                "uploadId": upload_id,
                                "receivedBytes": current_len.max(offset + written),
                            })),
                        )
                            .into_response(),
                    );
                }
            }
        }

        if let Err(err) = file.flush().await {
            return apply_cors(
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "ok": false, "message": format!("flush failed: {err}") })),
                )
                    .into_response(),
            );
        }

        let new_len = if is_chunked {
            current_len.max(offset + written)
        } else {
            written
        };

        let explicit_final = q.is_final.as_deref().map(|v| v == "1" || v.eq_ignore_ascii_case("true"));
        let is_complete = match explicit_final {
            Some(flag) => flag,
            None => match q.total_bytes {
                Some(total) if is_chunked => new_len >= total,
                _ => true,
            },
        };

        if !is_complete {
            return apply_cors(
                Json(json!({
                    "ok": true,
                    "uploadId": upload_id,
                    "receivedBytes": new_len,
                    "complete": false,
                }))
                .into_response(),
            );
        }

        if let Some(total) = q.total_bytes {
            if new_len > total {
                let _ = file.set_len(total).await;
            }
        }
        drop(file);

        let target_dir = q.target_dir.as_deref().unwrap_or("");
        let final_path = self.resolve_final_destination(target_dir, name, mode);
        if let Err(err) = tokio::fs::rename(&part_path, &final_path).await {
            // Cross-device fallback (copy + remove)
            if let Err(copy_err) = tokio::fs::copy(&part_path, &final_path).await {
                return apply_cors(
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "ok": false, "message": format!("finalize upload failed: {err}; {copy_err}") })),
                    )
                        .into_response(),
                );
            }
            let _ = tokio::fs::remove_file(&part_path).await;
        }

        let final_bytes = tokio::fs::metadata(&final_path)
            .await
            .map(|m| m.len())
            .unwrap_or(new_len);

        let paste_target = if let (Some(stream_id), Some(target_id)) =
            (q.stream_id.as_deref(), q.target_id.as_deref())
        {
            Some(json!({
                "kind": "remote-window",
                "streamId": stream_id,
                "targetId": target_id,
                "pasteShortcut": q.paste_shortcut.as_deref(),
            }))
        } else if mode == "downloads-reveal" {
            Some(json!({ "kind": "downloads-reveal" }))
        } else {
            None
        };

        match mode {
            "paste-image" | "clipboard-image" => {
                let clipboard_only = mode == "clipboard-image";
                if let Err(err) = self.apply_paste_image_action(
                    &final_path,
                    mime_type,
                    clipboard_only,
                    q.paste_sequence.as_deref(),
                    paste_target.as_ref(),
                    q.session_name.as_deref(),
                    &pty,
                    &media,
                ) {
                    return apply_cors(
                        (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "ok": false, "message": err })),
                        )
                            .into_response(),
                    );
                }
            }
            "attach-file" | "downloads-reveal" => {
                self.apply_attach_file_action(
                    &final_path,
                    paste_target.as_ref(),
                    q.session_name.as_deref(),
                    &pty,
                );
            }
            "upload-file" => {
                if q.reveal_in_file_manager
                    .as_deref()
                    .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                    .unwrap_or(false)
                {
                    reveal_file_in_manager(&final_path);
                }
            }
            _ => {}
        }

        apply_cors(
            Json(json!({
                "ok": true,
                "uploadId": upload_id,
                "filePath": final_path.display().to_string(),
                "bytes": final_bytes,
                "receivedBytes": final_bytes,
                "complete": true,
            }))
            .into_response(),
        )
    }

    pub async fn handle_http_file_download(
        &self,
        headers: HeaderMap,
        q: FileDownloadQuery,
        head_only: bool,
    ) -> Response {
        let Some(raw_path) = q.path.as_deref().filter(|s| !s.trim().is_empty()) else {
            return apply_cors((StatusCode::BAD_REQUEST, "path is required").into_response());
        };
        let path = expand_user_path(raw_path);
        let meta = match tokio::fs::metadata(&path).await {
            Ok(m) if m.is_file() => m,
            Ok(_) => {
                return apply_cors((StatusCode::BAD_REQUEST, "path is not a file").into_response());
            }
            Err(_) => {
                return apply_cors((StatusCode::NOT_FOUND, "file not found").into_response());
            }
        };
        let total_len = meta.len();

        let range = headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| parse_byte_range(s, total_len));

        let (status, start, len, content_range) = if let Some((s, e)) = range {
            let l = e - s + 1;
            (
                StatusCode::PARTIAL_CONTENT,
                s,
                l,
                Some(format!("bytes {s}-{e}/{total_len}")),
            )
        } else {
            (StatusCode::OK, 0, total_len, None)
        };

        let mut builder = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, len.to_string());
        if let Some(cr) = content_range {
            builder = builder.header(header::CONTENT_RANGE, cr);
        }

        if head_only {
            return apply_cors(builder.body(Body::empty()).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()));
        }

        let mut file = match tokio::fs::File::open(&path).await {
            Ok(f) => f,
            Err(_) => return apply_cors((StatusCode::NOT_FOUND, "open failed").into_response()),
        };
        if start > 0 {
            if let Err(err) = file.seek(SeekFrom::Start(start)).await {
                return apply_cors(
                    (StatusCode::INTERNAL_SERVER_ERROR, format!("seek failed: {err}")).into_response(),
                );
            }
        }

        let limited = file.take(len);
        let stream = async_stream_reader(limited);
        let body = Body::from_stream(stream);
        apply_cors(
            builder
                .body(body)
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        )
    }

    pub fn handle_ws_transfer_message(
        self: &Arc<Self>,
        transport_id: &str,
        channel_id: Option<&str>,
        session_name: Option<&str>,
        inner_type: &str,
        payload: &Value,
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
        async_out_tx: &mpsc::Sender<OutboundFrame>,
    ) -> Vec<OutboundFrame> {
        let wrap = |bulk: bool, msg: Value| -> OutboundFrame {
            let text = if let Some(cid) = channel_id {
                json!({
                    "type": "mux-channel-message",
                    "payload": { "channelId": cid, "message": msg }
                })
                .to_string()
            } else {
                json!({
                    "type": "mux-target-message",
                    "payload": { "message": msg }
                })
                .to_string()
            };
            OutboundFrame { bulk, text }
        };

        match inner_type {
            "file-list-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let raw_path = payload.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let show_hidden = payload
                    .get("showHidden")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let dir = expand_user_path(raw_path);
                match fs::read_dir(&dir) {
                    Ok(read_dir) => {
                        let mut entries: Vec<Value> = Vec::new();
                        for entry_res in read_dir.flatten() {
                            let name = entry_res.file_name().to_string_lossy().into_owned();
                            if !show_hidden && name.starts_with('.') {
                                continue;
                            }
                            let meta = entry_res.metadata().ok();
                            let file_type = entry_res.file_type().ok();
                            let kind = if file_type.as_ref().map(|t| t.is_symlink()).unwrap_or(false) {
                                "symlink"
                            } else if meta.as_ref().map(|m| m.is_dir()).unwrap_or(false) {
                                "directory"
                            } else {
                                "file"
                            };
                            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                            let modified = meta
                                .as_ref()
                                .and_then(|m| m.modified().ok())
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_millis() as u64)
                                .unwrap_or(0);
                            entries.push(json!({
                                "name": name,
                                "type": kind,
                                "size": size,
                                "modified": modified,
                            }));
                        }
                        entries.sort_by(|a, b| {
                            let a_dir = a.get("type").and_then(|v| v.as_str()) == Some("directory");
                            let b_dir = b.get("type").and_then(|v| v.as_str()) == Some("directory");
                            b_dir.cmp(&a_dir).then_with(|| {
                                let an = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                                let bn = b.get("name").and_then(|v| v.as_str()).unwrap_or("");
                                an.cmp(bn)
                            })
                        });
                        let canonical = fs::canonicalize(&dir).unwrap_or(dir);
                        let parent_path = canonical.parent().map(|p| p.display().to_string());
                        vec![wrap(
                            false,
                            json!({
                                "type": "file-list-response",
                                "payload": {
                                    "requestId": request_id,
                                    "path": canonical.display().to_string(),
                                    "parentPath": parent_path,
                                    "entries": entries,
                                }
                            }),
                        )]
                    }
                    Err(err) => vec![wrap(
                        false,
                        json!({
                            "type": "file-list-error",
                            "payload": {
                                "requestId": request_id,
                                "error": err.to_string(),
                            }
                        }),
                    )],
                }
            }

            "file-create-directory-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let parent = payload.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.is_empty() || name.contains('/') || name.contains('\\') || name == ".." {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-create-directory-error",
                            "payload": { "requestId": request_id, "error": "invalid directory name" }
                        }),
                    )];
                }
                let target = expand_user_path(parent).join(name);
                match fs::create_dir_all(&target) {
                    Ok(()) => vec![wrap(
                        false,
                        json!({
                            "type": "file-create-directory-complete",
                            "payload": {
                                "requestId": request_id,
                                "path": target.display().to_string(),
                                "name": name,
                            }
                        }),
                    )],
                    Err(err) => vec![wrap(
                        false,
                        json!({
                            "type": "file-create-directory-error",
                            "payload": { "requestId": request_id, "error": err.to_string() }
                        }),
                    )],
                }
            }

            "file-upload-start" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let target_dir = payload
                    .get("targetDir")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let file_name = payload
                    .get("fileName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("upload.bin")
                    .to_string();
                let file_size = payload.get("fileSize").and_then(|v| v.as_u64()).unwrap_or(0);
                let chunk_count = payload
                    .get("chunkCount")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(1)
                    .max(1) as usize;
                let resume = payload
                    .get("resume")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let reveal_in_file_manager = payload
                    .get("revealInFileManager")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let paste_image = payload.get("pasteImage").cloned();

                let _ = fs::create_dir_all(&self.partial_dir);
                let part_path = self
                    .partial_dir
                    .join(format!("{}.part", sanitize_id(&request_id)));

                let mut resumed_chunks = 0usize;
                let mut received_chunks = HashSet::new();
                if resume || part_path.exists() {
                    if let Ok(meta) = fs::metadata(&part_path) {
                        let existing_bytes = meta.len();
                        let full_chunks = (existing_bytes as usize) / WS_TRANSFER_CHUNK_BYTES;
                        resumed_chunks = full_chunks.min(chunk_count);
                        for idx in 0..resumed_chunks {
                            received_chunks.insert(idx);
                        }
                    }
                } else {
                    let _ = fs::write(&part_path, &[]);
                }

                let session = WsUploadSession {
                    part_path,
                    target_dir,
                    file_name,
                    file_size,
                    chunk_count,
                    received_chunks,
                    contiguous_acked: resumed_chunks,
                    reveal_in_file_manager,
                    paste_image,
                };
                self.active_ws_uploads
                    .lock()
                    .unwrap()
                    .insert(request_id.clone(), session);

                if resumed_chunks > 0 {
                    vec![wrap(
                        false,
                        json!({
                            "type": "file-upload-progress",
                            "payload": {
                                "requestId": request_id,
                                "chunkIndex": resumed_chunks,
                                "totalChunks": chunk_count,
                            }
                        }),
                    )]
                } else {
                    vec![]
                }
            }

            "file-upload-chunk" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let chunk_index = payload
                    .get("chunkIndex")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize;
                let data_b64 = payload
                    .get("dataBase64")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");

                let bytes = match BASE64.decode(data_b64) {
                    Ok(b) => b,
                    Err(err) => {
                        return vec![wrap(
                            false,
                            json!({
                                "type": "file-upload-error",
                                "payload": { "requestId": request_id, "error": format!("invalid base64 chunk: {err}") }
                            }),
                        )];
                    }
                };

                let mut guard = self.active_ws_uploads.lock().unwrap();
                let Some(sess) = guard.get_mut(request_id) else {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-upload-error",
                            "payload": { "requestId": request_id, "error": "upload session not found" }
                        }),
                    )];
                };

                let write_offset = (chunk_index as u64) * (WS_TRANSFER_CHUNK_BYTES as u64);
                let write_res = OpenOptions::new()
                    .create(true)
                    .write(true)
                    .open(&sess.part_path)
                    .and_then(|mut f| {
                        f.seek(SeekFrom::Start(write_offset))?;
                        f.write_all(&bytes)
                    });
                if let Err(err) = write_res {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-upload-error",
                            "payload": { "requestId": request_id, "error": format!("chunk write failed: {err}") }
                        }),
                    )];
                }

                sess.received_chunks.insert(chunk_index);
                while sess.received_chunks.contains(&sess.contiguous_acked) {
                    sess.contiguous_acked += 1;
                }
                let acked = sess.contiguous_acked;
                let total_chunks = sess.chunk_count;
                vec![wrap(
                    false,
                    json!({
                        "type": "file-upload-progress",
                        "payload": {
                            "requestId": request_id,
                            "chunkIndex": acked,
                            "totalChunks": total_chunks,
                        }
                    }),
                )]
            }

            "file-upload-end" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let sess_opt = self.active_ws_uploads.lock().unwrap().remove(&request_id);
                let Some(sess) = sess_opt else {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-upload-error",
                            "payload": { "requestId": request_id, "error": "upload session not found" }
                        }),
                    )];
                };

                let effective_name = sess
                    .paste_image
                    .as_ref()
                    .and_then(|p| p.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(&sess.file_name);
                let mode = if sess.target_dir == "zterm-paste-staging" {
                    "paste-image"
                } else {
                    "upload-file"
                };
                let final_path = self.resolve_final_destination(&sess.target_dir, effective_name, mode);
                if sess.file_size > 0 {
                    if let Ok(f) = OpenOptions::new().write(true).open(&sess.part_path) {
                        let _ = f.set_len(sess.file_size);
                    }
                }
                if let Err(err) = fs::rename(&sess.part_path, &final_path) {
                    if let Err(copy_err) = fs::copy(&sess.part_path, &final_path) {
                        return vec![wrap(
                            false,
                            json!({
                                "type": "file-upload-error",
                                "payload": { "requestId": request_id, "error": format!("finalize failed: {err}; {copy_err}") }
                            }),
                        )];
                    }
                    let _ = fs::remove_file(&sess.part_path);
                }

                let bytes = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(sess.file_size);
                if sess.reveal_in_file_manager {
                    reveal_file_in_manager(&final_path);
                }

                self.record_completed_upload(
                    request_id.clone(),
                    CompletedUpload {
                        file_path: final_path.clone(),
                        bytes,
                        paste_image: sess.paste_image,
                    },
                );

                vec![wrap(
                    false,
                    json!({
                        "type": "file-upload-complete",
                        "payload": {
                            "requestId": request_id,
                            "filePath": final_path.display().to_string(),
                            "bytes": bytes,
                        }
                    }),
                )]
            }

            "paste-image-from-upload" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let completed = self
                    .completed_uploads
                    .lock()
                    .unwrap()
                    .get(request_id)
                    .cloned();
                let Some(comp) = completed else {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "error",
                            "payload": {
                                "code": "paste_image_no_pending",
                                "message": "uploaded image not found for requestId",
                            }
                        }),
                    )];
                };
                let mime_type = comp
                    .paste_image
                    .as_ref()
                    .and_then(|p| p.get("mimeType"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("image/png");
                let clipboard_only = comp
                    .paste_image
                    .as_ref()
                    .and_then(|p| p.get("clipboardOnly"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let paste_seq = comp
                    .paste_image
                    .as_ref()
                    .and_then(|p| p.get("pasteSequence"))
                    .and_then(|v| v.as_str());
                let paste_target = comp.paste_image.as_ref().and_then(|p| p.get("pasteTarget"));

                match self.apply_paste_image_action(
                    &comp.file_path,
                    mime_type,
                    clipboard_only,
                    paste_seq,
                    paste_target,
                    session_name,
                    pty,
                    media,
                ) {
                    Ok(()) => vec![wrap(
                        false,
                        json!({
                            "type": "image-pasted",
                            "payload": {
                                "requestId": request_id,
                                "filePath": comp.file_path.display().to_string(),
                                "bytes": comp.bytes,
                            }
                        }),
                    )],
                    Err(err) => vec![wrap(
                        false,
                        json!({
                            "type": "error",
                            "payload": {
                                "code": "paste_image_failed",
                                "message": err,
                            }
                        }),
                    )],
                }
            }

            "paste-image" => {
                let name = payload
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("upload.png");
                let mime_type = payload
                    .get("mimeType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("image/png");
                let data_b64 = payload
                    .get("dataBase64")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let clipboard_only = payload
                    .get("clipboardOnly")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let paste_seq = payload.get("pasteSequence").and_then(|v| v.as_str());
                let paste_target = payload.get("pasteTarget");

                let bytes = match BASE64.decode(data_b64) {
                    Ok(b) => b,
                    Err(err) => {
                        return vec![wrap(
                            false,
                            json!({
                                "type": "error",
                                "payload": {
                                    "code": "paste_image_failed",
                                    "message": format!("invalid base64 image: {err}"),
                                }
                            }),
                        )];
                    }
                };
                let final_path = self.resolve_final_destination("", name, "paste-image");
                if let Err(err) = fs::write(&final_path, &bytes) {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "error",
                            "payload": {
                                "code": "paste_image_failed",
                                "message": format!("write image failed: {err}"),
                            }
                        }),
                    )];
                }
                match self.apply_paste_image_action(
                    &final_path,
                    mime_type,
                    clipboard_only,
                    paste_seq,
                    paste_target,
                    session_name,
                    pty,
                    media,
                ) {
                    Ok(()) => vec![wrap(
                        false,
                        json!({
                            "type": "image-pasted",
                            "payload": {
                                "filePath": final_path.display().to_string(),
                                "bytes": bytes.len(),
                            }
                        }),
                    )],
                    Err(err) => vec![wrap(
                        false,
                        json!({
                            "type": "error",
                            "payload": {
                                "code": "paste_image_failed",
                                "message": err,
                            }
                        }),
                    )],
                }
            }

            "attach-file-start" => {
                let name = payload
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("attachment")
                    .to_string();
                let mime_type = payload
                    .get("mimeType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("application/octet-stream")
                    .to_string();
                let byte_length = payload
                    .get("byteLength")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize;
                let paste_target = payload.get("pasteTarget").cloned();
                let key = format!("{}:{}", transport_id, channel_id.unwrap_or("target"));

                if byte_length == 0 {
                    let mode = if paste_target
                        .as_ref()
                        .and_then(|t| t.get("kind"))
                        .and_then(|v| v.as_str())
                        == Some("downloads-reveal")
                    {
                        "downloads-reveal"
                    } else {
                        "attach-file"
                    };
                    let final_path = self.resolve_final_destination("", &name, mode);
                    let _ = fs::write(&final_path, &[]);
                    self.apply_attach_file_action(&final_path, paste_target.as_ref(), session_name, pty);
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-attached",
                            "payload": { "filePath": final_path.display().to_string(), "bytes": 0 }
                        }),
                    )];
                }

                self.pending_attach.lock().unwrap().insert(
                    key,
                    PendingBinaryAttach {
                        name,
                        mime_type,
                        byte_length,
                        paste_target,
                        session_name: session_name.unwrap_or("").to_string(),
                        channel_id: channel_id.unwrap_or("").to_string(),
                        buf: Vec::with_capacity(byte_length.min(4 * 1024 * 1024)),
                    },
                );
                vec![]
            }

            "file-download-request" => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let remote_path = payload
                    .get("remotePath")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let file_name = payload
                    .get("fileName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("download.bin")
                    .to_string();
                let start_chunk = payload
                    .get("startChunkIndex")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize;

                let path = expand_user_path(&remote_path);
                let out_tx = async_out_tx.clone();
                let cid_owned = channel_id.map(|s| s.to_string());

                tokio::spawn(async move {
                    let wrap_async = |bulk: bool, msg: Value| -> OutboundFrame {
                        let text = if let Some(ref cid) = cid_owned {
                            json!({
                                "type": "mux-channel-message",
                                "payload": { "channelId": cid, "message": msg }
                            })
                            .to_string()
                        } else {
                            json!({
                                "type": "mux-target-message",
                                "payload": { "message": msg }
                            })
                            .to_string()
                        };
                        OutboundFrame { bulk, text }
                    };

                    let mut file = match fs::File::open(&path) {
                        Ok(f) => f,
                        Err(err) => {
                            let _ = out_tx
                                .send(wrap_async(
                                    false,
                                    json!({
                                        "type": "file-download-error",
                                        "payload": { "requestId": request_id, "error": err.to_string() }
                                    }),
                                ))
                                .await;
                            return;
                        }
                    };
                    let total_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
                    let total_chunks = if total_bytes == 0 {
                        0
                    } else {
                        ((total_bytes as usize) + WS_TRANSFER_CHUNK_BYTES - 1) / WS_TRANSFER_CHUNK_BYTES
                    };

                    let start_offset = (start_chunk as u64) * (WS_TRANSFER_CHUNK_BYTES as u64);
                    if start_offset > 0 && start_offset < total_bytes {
                        if let Err(err) = file.seek(SeekFrom::Start(start_offset)) {
                            let _ = out_tx
                                .send(wrap_async(
                                    false,
                                    json!({
                                        "type": "file-download-error",
                                        "payload": { "requestId": request_id, "error": err.to_string() }
                                    }),
                                ))
                                .await;
                            return;
                        }
                    }

                    let mut buf = vec![0u8; WS_TRANSFER_CHUNK_BYTES];
                    let mut chunk_index = start_chunk;
                    while chunk_index < total_chunks {
                        let n = match file.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => n,
                            Err(err) => {
                                let _ = out_tx
                                    .send(wrap_async(
                                        false,
                                        json!({
                                            "type": "file-download-error",
                                            "payload": { "requestId": request_id, "error": err.to_string() }
                                        }),
                                    ))
                                    .await;
                                return;
                            }
                        };
                        let frame = wrap_async(
                            true,
                            json!({
                                "type": "file-download-chunk",
                                "payload": {
                                    "requestId": request_id,
                                    "chunkIndex": chunk_index,
                                    "totalChunks": total_chunks,
                                    "fileName": file_name,
                                    "dataBase64": BASE64.encode(&buf[..n]),
                                }
                            }),
                        );
                        if out_tx.send(frame).await.is_err() {
                            return;
                        }
                        chunk_index += 1;
                    }

                    let _ = out_tx
                        .send(wrap_async(
                            true,
                            json!({
                                "type": "file-download-complete",
                                "payload": {
                                    "requestId": request_id,
                                    "fileName": file_name,
                                    "totalBytes": total_bytes,
                                }
                            }),
                        ))
                        .await;
                });

                vec![]
            }

            _ => vec![],
        }
    }

    pub fn handle_ws_binary_chunk(
        &self,
        transport_id: &str,
        channel_id: Option<&str>,
        bytes: &[u8],
        pty: &Arc<PtyManager>,
    ) -> Vec<OutboundFrame> {
        let key = format!("{}:{}", transport_id, channel_id.unwrap_or("target"));
        let completed = {
            let mut guard = self.pending_attach.lock().unwrap();
            let Some(pending) = guard.get_mut(&key) else {
                return vec![];
            };
            pending.buf.extend_from_slice(bytes);
            if pending.buf.len() >= pending.byte_length {
                guard.remove(&key)
            } else {
                None
            }
        };

        let Some(done) = completed else {
            return vec![];
        };

        let mode = if done
            .paste_target
            .as_ref()
            .and_then(|t| t.get("kind"))
            .and_then(|v| v.as_str())
            == Some("downloads-reveal")
        {
            "downloads-reveal"
        } else {
            "attach-file"
        };
        let _ = &done.mime_type;
        let final_path = self.resolve_final_destination("", &done.name, mode);
        let write_len = done.byte_length.min(done.buf.len());
        let msg = match fs::write(&final_path, &done.buf[..write_len]) {
            Ok(()) => {
                let sess = if done.session_name.is_empty() {
                    None
                } else {
                    Some(done.session_name.as_str())
                };
                self.apply_attach_file_action(&final_path, done.paste_target.as_ref(), sess, pty);
                json!({
                    "type": "file-attached",
                    "payload": {
                        "filePath": final_path.display().to_string(),
                        "bytes": write_len,
                    }
                })
            }
            Err(err) => json!({
                "type": "error",
                "payload": {
                    "code": "attach_file_failed",
                    "message": err.to_string(),
                }
            }),
        };

        let text = if !done.channel_id.is_empty() {
            json!({
                "type": "mux-channel-message",
                "payload": { "channelId": done.channel_id, "message": msg }
            })
            .to_string()
        } else {
            json!({
                "type": "mux-target-message",
                "payload": { "message": msg }
            })
            .to_string()
        };
        vec![OutboundFrame { bulk: false, text }]
    }
}

fn async_stream_reader<R>(
    reader: R,
) -> impl futures_util::Stream<Item = Result<axum::body::Bytes, std::io::Error>> + Send + 'static
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    futures_util::stream::unfold(reader, |mut r| async move {
        let mut buf = vec![0u8; HTTP_STREAM_READ_BYTES];
        match r.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok(axum::body::Bytes::from(buf)), r))
            }
            Err(e) => Some((Err(e), r)),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_byte_ranges_correctly() {
        assert_eq!(parse_byte_range("bytes=0-9", 100), Some((0, 9)));
        assert_eq!(parse_byte_range("bytes=50-", 100), Some((50, 99)));
        assert_eq!(parse_byte_range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(parse_byte_range("bytes=100-110", 100), None);
    }

    #[tokio::test]
    async fn resumable_ws_upload_and_download_work() {
        let tmp = std::env::temp_dir().join(format!("zterm-transfer-test-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&tmp);
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(64);

        let payload_bytes: Vec<u8> = (0..(WS_TRANSFER_CHUNK_BYTES * 2 + 123))
            .map(|i| (i % 251) as u8)
            .collect();
        let req_id = "test-resume-req-1";

        // Start upload and send chunk 0
        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-start",
            &json!({
                "requestId": req_id,
                "targetDir": tmp.display().to_string(),
                "fileName": "resumed.bin",
                "fileSize": payload_bytes.len(),
                "chunkCount": 3,
            }),
            &pty,
            &media,
            &tx,
        );
        let p0 = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": req_id,
                "chunkIndex": 0,
                "dataBase64": BASE64.encode(&payload_bytes[..WS_TRANSFER_CHUNK_BYTES]),
            }),
            &pty,
            &media,
            &tx,
        );
        assert!(p0[0].text.contains("\"chunkIndex\":1"));

        // Simulate reconnect with resume: true
        let resumed = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-start",
            &json!({
                "requestId": req_id,
                "targetDir": tmp.display().to_string(),
                "fileName": "resumed.bin",
                "fileSize": payload_bytes.len(),
                "chunkCount": 3,
                "resume": true,
            }),
            &pty,
            &media,
            &tx,
        );
        assert!(resumed[0].text.contains("\"chunkIndex\":1"));

        // Send remaining chunks 1 and 2
        let _ = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": req_id,
                "chunkIndex": 1,
                "dataBase64": BASE64.encode(&payload_bytes[WS_TRANSFER_CHUNK_BYTES..WS_TRANSFER_CHUNK_BYTES * 2]),
            }),
            &pty,
            &media,
            &tx,
        );
        let _ = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": req_id,
                "chunkIndex": 2,
                "dataBase64": BASE64.encode(&payload_bytes[WS_TRANSFER_CHUNK_BYTES * 2..]),
            }),
            &pty,
            &media,
            &tx,
        );
        let done = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-upload-end",
            &json!({ "requestId": req_id }),
            &pty,
            &media,
            &tx,
        );
        assert!(done[0].text.contains("file-upload-complete"));

        let saved = fs::read(tmp.join("resumed.bin")).expect("saved file");
        assert_eq!(saved, payload_bytes);

        // Resumable WS download starting at chunk 1
        let _ = tm.handle_ws_transfer_message(
            "t2",
            Some("c2"),
            Some("main"),
            "file-download-request",
            &json!({
                "requestId": "dl-1",
                "remotePath": tmp.join("resumed.bin").display().to_string(),
                "fileName": "resumed.bin",
                "totalBytes": payload_bytes.len(),
                "startChunkIndex": 1,
            }),
            &pty,
            &media,
            &tx,
        );
        let mut received = Vec::new();
        while let Some(frame) = rx.recv().await {
            let v: Value = serde_json::from_str(&frame.text).unwrap();
            let inner = &v["payload"]["message"];
            if inner["type"] == "file-download-chunk" {
                let b64 = inner["payload"]["dataBase64"].as_str().unwrap();
                received.extend_from_slice(&BASE64.decode(b64).unwrap());
            } else if inner["type"] == "file-download-complete" {
                break;
            }
        }
        assert_eq!(received, payload_bytes[WS_TRANSFER_CHUNK_BYTES..]);
        let _ = fs::remove_dir_all(&tmp);
    }
}
