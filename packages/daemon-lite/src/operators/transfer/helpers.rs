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
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let converted_path = std::env::temp_dir()
            .join(format!("zterm-paste-{}.png", uuid::Uuid::new_v4()));
        let script = concat!(
            "Add-Type -AssemblyName System.Drawing; ",
            "$img = [System.Drawing.Image]::FromFile($env:ZTERM_SRC); ",
            "try { $img.Save($env:ZTERM_DST, [System.Drawing.Imaging.ImageFormat]::Png) } ",
            "finally { $img.Dispose() }"
        );
        let output = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
            .env("ZTERM_SRC", path)
            .env("ZTERM_DST", &converted_path)
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let result = match output {
            Err(e) => Err(format!(
                "failed to convert paste image '{}' to PNG via PowerShell: {e}",
                path.display()
            )),
            Ok(out) if !out.status.success() => Err(format!(
                "PowerShell PNG conversion failed for '{}': {}",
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
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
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

pub fn is_safe_path_segment(name: &str, reject_substring_dotdot: bool) -> bool {
    if name.is_empty() || name.contains('/') || name.contains('\\') {
        return false;
    }
    if reject_substring_dotdot {
        !name.contains("..")
    } else {
        name != ".."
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
        ("access-control-allow-methods", "GET, POST, PUT, HEAD, OPTIONS"),
        (
            "access-control-allow-headers",
            "Authorization, Content-Type, Range, X-Upload-Id, X-Chunk-Sha256, X-File-Sha256",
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
        let _ = mime_type;
        let png_bytes = read_image_as_png_bytes(path)?;
        let temp_png = std::env::temp_dir()
            .join(format!("zterm-clipboard-{}.png", uuid::Uuid::new_v4()));
        fs::write(&temp_png, &png_bytes).map_err(|e| {
            format!(
                "failed to write normalized PNG clipboard file '{}': {e}",
                temp_png.display()
            )
        })?;
        let escaped = temp_png
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let script = format!("set the clipboard to (read (POSIX file \"{escaped}\") as «class PNGf»)");
        let out = Command::new("/usr/bin/osascript")
            .args(["-e", &script])
            .output();
        let _ = fs::remove_file(&temp_png);
        let out = out.map_err(|e| format!("osascript failed: {e}"))?;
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

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = mime_type;
        let script = concat!(
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ",
            "$bytes = [System.IO.File]::ReadAllBytes($env:ZTERM_IMG); ",
            "$ms = New-Object System.IO.MemoryStream(,$bytes); ",
            "$pngMs = $null; $img = $null; ",
            "try { ",
            "  $img = [System.Drawing.Image]::FromStream($ms); ",
            "  $do = New-Object System.Windows.Forms.DataObject; ",
            "  $do.SetImage($img); ",
            "  $pngMs = New-Object System.IO.MemoryStream; ",
            "  $img.Save($pngMs, [System.Drawing.Imaging.ImageFormat]::Png); ",
            "  $pngMs.Position = 0; ",
            "  $do.SetData('PNG', $false, $pngMs); ",
            "  [System.Windows.Forms.Clipboard]::SetDataObject($do, $true); ",
            "} finally { ",
            "  if ($null -ne $img) { $img.Dispose() }; ",
            "  if ($null -ne $pngMs) { $pngMs.Dispose() }; ",
            "  $ms.Dispose(); ",
            "}"
        );
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Sta", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
            .env("ZTERM_IMG", path)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("powershell clipboard failed: {e}"))?;
        if !out.status.success() {
            return Err(format!(
                "powershell clipboard failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        return Ok(());
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        let _ = (path, mime_type);
        Ok(())
    }
}

pub(super) fn reveal_file_in_manager(path: &Path) {
    let _ = reveal_file_in_manager_checked(path);
}

pub(super) fn reveal_file_in_manager_checked(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("failed to reveal '{}': {e}", path.display()))
    }
    #[cfg(target_os = "linux")]
    {
        let target = path.parent().unwrap_or(path);
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("failed to reveal '{}': {e}", path.display()))
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("failed to reveal '{}': {e}", path.display()))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Err(format!("reveal not supported on this platform for '{}'", path.display()))
    }
}

pub(super) fn open_file_with_default_app(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("/usr/bin/open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("failed to open '{}': {e}", path.display()))
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("failed to open '{}': {e}", path.display()))
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler"])
            .arg(path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("failed to open '{}': {e}", path.display()))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Err(format!("open not supported on this platform for '{}'", path.display()))
    }
}

const COMPOUND_ARCHIVE_EXTENSIONS: &[&str] = &[
    ".tar.gz",
    ".tar.bz2",
    ".tar.xz",
    ".tar.zst",
    ".tar.lz",
    ".tar.lzma",
];

fn split_stem_and_ext(file_name: &str) -> (&str, &str) {
    let lower = file_name.to_ascii_lowercase();
    for suffix in COMPOUND_ARCHIVE_EXTENSIONS {
        if lower.ends_with(suffix) && file_name.len() > suffix.len() {
            let split_at = file_name.len() - suffix.len();
            return (&file_name[..split_at], &file_name[split_at..]);
        }
    }
    match file_name.rfind('.') {
        Some(dot) if dot > 0 && dot < file_name.len() - 1 => {
            (&file_name[..dot], &file_name[dot..])
        }
        _ => (file_name, ""),
    }
}

pub(super) fn resolve_collision_free_path(dir: &Path, file_name: &str) -> PathBuf {
    let mut existing_lower = HashSet::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            existing_lower.insert(name);
        }
    }
    if !existing_lower.contains(&file_name.to_lowercase()) && !dir.join(file_name).exists() {
        return dir.join(file_name);
    }
    let (stem, ext) = split_stem_and_ext(file_name);
    let mut n: u64 = 2;
    loop {
        let candidate = format!("{stem} ({n}){ext}");
        let candidate_path = dir.join(&candidate);
        if !existing_lower.contains(&candidate.to_lowercase()) && !candidate_path.exists() {
            return candidate_path;
        }
        n += 1;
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
    pub(super) avoid_overwrite: bool,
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
    pub(super) avoid_overwrite: bool,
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
    #[serde(rename = "avoidOverwrite")]
    pub avoid_overwrite: Option<String>,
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


pub fn async_stream_reader<R>(
    reader: R,
) -> impl futures_util::Stream<Item = Result<axum::body::Bytes, std::io::Error>> + Send + 'static
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let buf = bytes::BytesMut::with_capacity(HTTP_STREAM_READ_BYTES);
    futures_util::stream::unfold(Some((reader, buf)), |state| async move {
        let (mut r, mut buf) = state?;
        if buf.capacity() < HTTP_STREAM_READ_BYTES {
            buf.reserve(HTTP_STREAM_READ_BYTES);
        }
        match r.read_buf(&mut buf).await {
            Ok(0) => None,
            Ok(_) => Some((Ok(buf.split().freeze()), Some((r, buf)))),
            Err(e) => Some((Err(e), None)),
        }
    })
}
