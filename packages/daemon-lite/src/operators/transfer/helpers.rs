use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;

pub const WS_TRANSFER_CHUNK_BYTES: usize = 16 * 1024;
pub(super) const HTTP_STREAM_READ_BYTES: usize = 64 * 1024;
pub(super) const MAX_COMPLETED_UPLOAD_CACHE: usize = 64;
pub(super) const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

pub(super) fn read_image_as_png_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let bytes = fs::read(path).map_err(|e| {
        format!("failed to read paste image '{}': {e}", path.display())
    })?;
    if bytes.starts_with(&PNG_MAGIC) {
        return Ok(bytes);
    }
    #[cfg(target_os = "macos")]
    {
        let converted_path = std::env::temp_dir()
            .join(format!("zterm-paste-{}.png", uuid::Uuid::new_v4()));
        let output = Command::new("/usr/bin/sips")
            .args(["-s", "format", "png"])
            .arg(path)
            .arg("--out")
            .arg(&converted_path)
            .output();
        let result = match output {
            Err(e) => Err(format!(
                "failed to convert paste image '{}' to PNG via sips: {e}",
                path.display()
            )),
            Ok(out) if !out.status.success() => Err(format!(
                "sips PNG conversion failed for '{}': {}",
                path.display(),
                String::from_utf8_lossy(&out.stderr).trim()
            )),
            Ok(_) => fs::read(&converted_path).map_err(|e| {
                format!(
                    "failed to read converted PNG '{}': {e}",
                    converted_path.display()
                )
            }),
        };
        let _ = fs::remove_file(&converted_path);
        let converted = result?;
        if !converted.starts_with(&PNG_MAGIC) {
            return Err(format!(
                "converted image '{}' did not produce valid PNG bytes",
                path.display()
            ));
        }
        Ok(converted)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(format!(
            "remote-window paste requires PNG bytes, and '{}' is not PNG",
            path.display()
        ))
    }
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) fn sanitize_single_name(raw: &str, fallback: &str) -> String {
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

pub(super) fn sanitize_id(raw: &str) -> String {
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

pub(super) fn shell_escape_path(path: &Path) -> String {
    let s = path.to_string_lossy();
    if s.chars()
        .all(|c| c.is_ascii_alphanumeric() || "/._-@:+".contains(c))
    {
        s.into_owned()
    } else {
        format!("'{}'", s.replace('\'', "'\\''"))
    }
}

pub(super) fn cors_headers() -> [(&'static str, &'static str); 4] {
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

pub(super) fn apply_cors(mut resp: Response) -> Response {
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

pub(super) fn write_image_to_clipboard(path: &Path, mime_type: &str) -> Result<(), String> {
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

pub(super) fn reveal_file_in_manager(path: &Path) {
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

pub fn parse_byte_range(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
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
pub(super) struct WsUploadSession {
    pub(super) part_path: PathBuf,
    pub(super) target_dir: String,
    pub(super) file_name: String,
    pub(super) file_size: u64,
    pub(super) chunk_count: usize,
    pub(super) received_chunks: HashSet<usize>,
    pub(super) contiguous_acked: usize,
    pub(super) reveal_in_file_manager: bool,
    pub(super) paste_image: Option<Value>,
}

#[derive(Debug, Clone)]
pub(super) struct CompletedUpload {
    pub(super) file_path: PathBuf,
    pub(super) bytes: u64,
    pub(super) paste_image: Option<Value>,
}

#[derive(Debug, Clone)]
pub(super) struct PendingBinaryAttach {
    pub(super) name: String,
    pub(super) mime_type: String,
    pub(super) byte_length: usize,
    pub(super) paste_target: Option<Value>,
    pub(super) session_name: String,
    pub(super) channel_id: String,
    pub(super) buf: Vec<u8>,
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


pub(super) fn async_stream_reader<R>(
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
