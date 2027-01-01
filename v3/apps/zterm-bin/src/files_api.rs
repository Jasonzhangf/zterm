//! File Browser, 16 KiB x 8-chunk Transfer Window, Paste Image, and Clipboard Hub.
//!
//! All path containment, sliding window ACK, and clipboard deduplication decisions
//! delegate strictly to `zterm-v3-l1-file-hub`.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use pipeline_runtime::operators::range::RangeU32;
use pipeline_runtime::operators::timer::{CircuitBreakerState, CircuitState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use zterm_v3_exec_source_backend::TmuxExecutor;
use zterm_v3_l1_file_hub::{
    evaluate_clipboard_relay, resolve_contained_path, step_transfer_window, ClipboardRelayIn,
    TransferWindowIn, DEFAULT_CLIPBOARD_HUB_POLICY, DEFAULT_FILE_PATH_POLICY,
    DEFAULT_TRANSFER_WINDOW_POLICY, UPLOAD_WINDOW_CHUNKS, WIRE_CHUNK_BYTES,
};

use crate::observability::EventRingBuffer;
use crate::store::{
    atomic_write_json, base64_decode, base64_encode, fnv1a_64, monotonic_ms, read_json_or_default,
};

const MAX_CLIPBOARD_ENTRIES: usize = 64;
const MAX_DOWNLOAD_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UploadStartRequest {
    path: String,
    total_chunks: u32,
    total_bytes: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UploadChunkRequest {
    upload_id: String,
    chunk_index: u32,
    content_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct UploadFinishRequest {
    upload_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PasteImageRequest {
    session_name: String,
    filename: String,
    content_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClipboardPostRequest {
    marker: String,
    text: String,
}

struct ActiveUpload {
    normalized_path: String,
    total_chunks: u32,
    total_bytes: u64,
    revision: u64,
    chunks: BTreeMap<u32, Vec<u8>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardEntry {
    pub marker: String,
    pub text: String,
    pub key_hash: u64,
    pub mono_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ClipboardDiskState {
    cursor: u16,
    entries: Vec<ClipboardEntry>,
}

pub struct FilesAndClipboardStore {
    files_root: PathBuf,
    paste_staging: PathBuf,
    clipboard_path: PathBuf,
    uploads: Mutex<(u64, BTreeMap<String, ActiveUpload>)>,
    clipboard: Mutex<ClipboardDiskState>,
}

impl FilesAndClipboardStore {
    pub fn open(state_dir: &Path) -> Result<Self, String> {
        let files_root = state_dir.join("files-root");
        let paste_staging = state_dir.join("paste-staging");
        fs::create_dir_all(files_root.join("uploads"))
            .map_err(|err| format!("create uploads dir failed: {err}"))?;
        fs::create_dir_all(&paste_staging)
            .map_err(|err| format!("create paste-staging dir failed: {err}"))?;
        let clipboard_path = state_dir.join("clipboard.json");
        let clipboard: ClipboardDiskState = read_json_or_default(&clipboard_path)?;
        Ok(Self {
            files_root,
            paste_staging,
            clipboard_path,
            uploads: Mutex::new((0, BTreeMap::new())),
            clipboard: Mutex::new(clipboard),
        })
    }

    fn resolve_under_root(&self, raw_path: &str) -> Result<(String, PathBuf), String> {
        let norm = resolve_contained_path(&DEFAULT_FILE_PATH_POLICY, raw_path)
            .map_err(|err| err.to_owned())?;
        Ok((norm.clone(), self.files_root.join(norm)))
    }

    pub fn list_dir(&self, raw_path: &str) -> (u16, &'static str, Value) {
        let effective = if raw_path.trim().is_empty() { "uploads" } else { raw_path.trim() };
        let (norm, full) = match self.resolve_under_root(effective) {
            Ok(pair) => pair,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "PATH_SCOPE_DENIED", "message": err }),
                );
            }
        };
        if !full.exists() {
            return (200, "OK", json!({ "ok": true, "path": norm, "entries": [] }));
        }
        let rd = match fs::read_dir(&full) {
            Ok(iter) => iter,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "READ_DIR_FAILED", "message": err.to_string() }),
                );
            }
        };
        let mut entries = Vec::new();
        for item in rd.flatten() {
            let meta = item.metadata();
            let name = item.file_name().to_string_lossy().into_owned();
            let (is_dir, size_bytes) = meta
                .map(|m| (m.is_dir(), m.len()))
                .unwrap_or((false, 0));
            entries.push(json!({
                "name": name,
                "path": format!("{norm}/{name}"),
                "isDir": is_dir,
                "sizeBytes": size_bytes,
            }));
        }
        entries.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        (200, "OK", json!({ "ok": true, "path": norm, "entries": entries }))
    }

    pub fn upload_start(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: UploadStartRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_UPLOAD_START", "message": err.to_string() }),
                );
            }
        };
        let (norm, _) = match self.resolve_under_root(&req.path) {
            Ok(pair) => pair,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "PATH_SCOPE_DENIED", "message": err }),
                );
            }
        };
        if req.total_chunks == 0 || req.total_bytes > MAX_DOWNLOAD_BYTES {
            return (
                400,
                "Bad Request",
                json!({ "error": "INVALID_UPLOAD_BOUNDS", "message": "totalChunks must be >= 1 and totalBytes <= 2 MiB" }),
            );
        }
        let mut guard = match self.uploads.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "UPLOADS_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        guard.0 = guard.0.saturating_add(1);
        let upload_id = format!("upl-{}", guard.0);
        guard.1.insert(
            upload_id.clone(),
            ActiveUpload {
                normalized_path: norm.clone(),
                total_chunks: req.total_chunks,
                total_bytes: req.total_bytes,
                revision: 0,
                chunks: BTreeMap::new(),
            },
        );
        events.record(
            "file.upload_start",
            "files",
            json!({ "uploadId": upload_id, "path": norm, "totalChunks": req.total_chunks, "totalBytes": req.total_bytes }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "uploadId": upload_id,
                "path": norm,
                "wireChunkBytes": WIRE_CHUNK_BYTES,
                "windowChunks": UPLOAD_WINDOW_CHUNKS,
            }),
        )
    }

    pub fn upload_chunk(&self, body: &[u8]) -> (u16, &'static str, Value) {
        let req: UploadChunkRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_UPLOAD_CHUNK", "message": err.to_string() }),
                );
            }
        };
        let bytes = match base64_decode(&req.content_base64) {
            Ok(b) => b,
            Err(err) => {
                return (400, "Bad Request", json!({ "error": "INVALID_BASE64", "message": err }));
            }
        };
        if bytes.len() > WIRE_CHUNK_BYTES as usize {
            return (
                400,
                "Bad Request",
                json!({
                    "error": "CHUNK_TOO_LARGE",
                    "message": format!("chunk size {} exceeds WIRE_CHUNK_BYTES ({WIRE_CHUNK_BYTES})", bytes.len()),
                }),
            );
        }
        let mut guard = match self.uploads.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "UPLOADS_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let Some(upload) = guard.1.get_mut(&req.upload_id) else {
            return (404, "Not Found", json!({ "error": "UPLOAD_NOT_FOUND", "uploadId": req.upload_id }));
        };
        if req.chunk_index >= upload.total_chunks {
            return (
                400,
                "Bad Request",
                json!({ "error": "CHUNK_INDEX_OUT_OF_RANGE", "chunkIndex": req.chunk_index }),
            );
        }
        let duplicate = upload.chunks.contains_key(&req.chunk_index);
        if !duplicate {
            upload.chunks.insert(req.chunk_index, bytes);
        }
        let prev_rev = upload.revision;
        upload.revision = upload.revision.saturating_add(1);
        let ranges: Vec<RangeU32> = upload
            .chunks
            .keys()
            .map(|idx| RangeU32::new(*idx, idx.saturating_add(1)))
            .collect();
        let win = match step_transfer_window(
            &DEFAULT_TRANSFER_WINDOW_POLICY,
            TransferWindowIn {
                queued_bytes: 0,
                elapsed_ms: 0,
                available_tokens: 16,
                applied_revision: prev_rev,
                incoming_revision: upload.revision,
                inflight_chunks: 1,
                ack_advance_chunks: u32::from(!duplicate),
                total_chunks: upload.total_chunks,
                currently_paused: false,
            },
            &ranges,
        ) {
            Ok(w) => w,
            Err(err) => {
                return (500, "Internal Server Error", json!({ "error": "WINDOW_POLICY_ERROR", "message": err }));
            }
        };
        (
            200,
            "OK",
            json!({
                "ok": true,
                "uploadId": req.upload_id,
                "chunkIndex": req.chunk_index,
                "duplicate": duplicate,
                "receivedChunks": upload.chunks.len(),
                "totalChunks": upload.total_chunks,
                "cumulativeAckEnd": win.cumulative_ack_end,
                "nextGapStart": win.next_gap_start,
                "nextGapEnd": win.next_gap_end,
                "windowCredits": win.window_credits,
                "complete": win.complete,
            }),
        )
    }

    pub fn upload_finish(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: UploadFinishRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_UPLOAD_FINISH", "message": err.to_string() }),
                );
            }
        };
        let upload = {
            let mut guard = match self.uploads.lock() {
                Ok(g) => g,
                Err(err) => {
                    return (
                        500,
                        "Internal Server Error",
                        json!({ "error": "UPLOADS_LOCK_POISONED", "message": err.to_string() }),
                    );
                }
            };
            guard.1.remove(&req.upload_id)
        };
        let Some(upload) = upload else {
            return (404, "Not Found", json!({ "error": "UPLOAD_NOT_FOUND", "uploadId": req.upload_id }));
        };
        if upload.chunks.len() as u32 != upload.total_chunks {
            return (
                409,
                "Conflict",
                json!({
                    "error": "UPLOAD_INCOMPLETE",
                    "receivedChunks": upload.chunks.len(),
                    "expectedChunks": upload.total_chunks,
                }),
            );
        }
        let mut combined = Vec::with_capacity(upload.total_bytes as usize);
        for idx in 0..upload.total_chunks {
            let Some(chunk) = upload.chunks.get(&idx) else {
                return (
                    409,
                    "Conflict",
                    json!({ "error": "UPLOAD_GAP", "missingChunk": idx }),
                );
            };
            combined.extend_from_slice(chunk);
        }
        if combined.len() as u64 != upload.total_bytes {
            return (
                409,
                "Conflict",
                json!({
                    "error": "UPLOAD_SIZE_MISMATCH",
                    "actualBytes": combined.len(),
                    "expectedBytes": upload.total_bytes,
                }),
            );
        }
        let final_path = self.files_root.join(&upload.normalized_path);
        if let Some(parent) = final_path.parent() {
            if let Err(err) = fs::create_dir_all(parent) {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "MKDIR_FAILED", "message": err.to_string() }),
                );
            }
        }
        let tmp_path = final_path.with_extension("uploading.tmp");
        let write_res = (|| -> Result<(), String> {
            let mut file = File::create(&tmp_path).map_err(|e| e.to_string())?;
            file.write_all(&combined).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
            Ok(())
        })();
        if let Err(err) = write_res {
            if let Err(rm_err) = fs::remove_file(&tmp_path) {
                eprintln!("tmp cleanup note: {rm_err}");
            }
            return (500, "Internal Server Error", json!({ "error": "WRITE_FAILED", "message": err }));
        }
        if let Err(err) = fs::rename(&tmp_path, &final_path) {
            return (500, "Internal Server Error", json!({ "error": "RENAME_FAILED", "message": err.to_string() }));
        }
        let disk_len = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
        if disk_len != upload.total_bytes {
            return (
                500,
                "Internal Server Error",
                json!({ "error": "STAT_SIZE_MISMATCH", "diskBytes": disk_len, "expectedBytes": upload.total_bytes }),
            );
        }
        events.record(
            "file.upload_finish",
            "files",
            json!({ "uploadId": req.upload_id, "path": upload.normalized_path, "sizeBytes": disk_len, "chunks": upload.total_chunks }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "path": upload.normalized_path,
                "chunkCount": upload.total_chunks,
                "sizeBytes": disk_len,
                "statVerified": true,
            }),
        )
    }

    pub fn download(&self, raw_path: &str) -> (u16, &'static str, Value) {
        let (norm, full) = match self.resolve_under_root(raw_path) {
            Ok(pair) => pair,
            Err(err) => {
                return (400, "Bad Request", json!({ "error": "PATH_SCOPE_DENIED", "message": err }));
            }
        };
        let meta = match fs::metadata(&full) {
            Ok(m) if m.is_file() => m,
            Ok(_) => {
                return (400, "Bad Request", json!({ "error": "NOT_A_FILE", "path": norm }));
            }
            Err(err) => {
                return (404, "Not Found", json!({ "error": "FILE_NOT_FOUND", "message": err.to_string() }));
            }
        };
        if meta.len() > MAX_DOWNLOAD_BYTES {
            return (
                413,
                "Payload Too Large",
                json!({ "error": "FILE_TOO_LARGE", "sizeBytes": meta.len(), "maxBytes": MAX_DOWNLOAD_BYTES }),
            );
        }
        match fs::read(&full) {
            Ok(bytes) => (
                200,
                "OK",
                json!({
                    "ok": true,
                    "path": norm,
                    "sizeBytes": bytes.len(),
                    "contentBase64": base64_encode(&bytes),
                }),
            ),
            Err(err) => (
                500,
                "Internal Server Error",
                json!({ "error": "READ_FAILED", "message": err.to_string() }),
            ),
        }
    }

    pub fn record_clipboard(
        &self,
        marker: &str,
        text: &str,
        events: &EventRingBuffer,
    ) -> Result<(bool, ClipboardEntry), String> {
        let trimmed_marker = marker.trim();
        if trimmed_marker.is_empty() {
            return Err("marker must be non-empty".to_owned());
        }
        let key_hash = fnv1a_64(trimmed_marker);
        let now_ms = monotonic_ms();
        let frame_str = format!("ZTV3text:{trimmed_marker}");
        let mut guard = self
            .clipboard
            .lock()
            .map_err(|err| format!("clipboard lock poisoned: {err}"))?;
        let mut seen_ring = vec![None; MAX_CLIPBOARD_ENTRIES];
        for (idx, item) in guard.entries.iter().take(MAX_CLIPBOARD_ENTRIES).enumerate() {
            seen_ring[idx] = Some(item.key_hash);
        }
        let eval = evaluate_clipboard_relay(
            &DEFAULT_CLIPBOARD_HUB_POLICY,
            ClipboardRelayIn {
                breaker_state: CircuitBreakerState {
                    phase: CircuitState::Closed,
                    failure_streak: 0,
                    success_streak: 0,
                    opened_at_ms: None,
                },
                frame: frame_str.as_bytes(),
                version_text: "v3.0.0",
                payload_offset: 4,
                payload_len: frame_str.len().saturating_sub(4),
                key_hash,
                now_ms,
                cursor: guard.cursor,
                attempts: 1,
                last_failed: false,
            },
            &seen_ring,
        )
        .map_err(|err| err.to_owned())?;

        if eval.duplicate {
            if let Some(existing) = guard.entries.iter().find(|e| e.marker == trimmed_marker).cloned() {
                return Ok((true, existing));
            }
        }
        let entry = ClipboardEntry {
            marker: trimmed_marker.to_owned(),
            text: text.to_owned(),
            key_hash,
            mono_ms: now_ms,
        };
        guard.cursor = eval.next_cursor;
        if guard.entries.len() >= MAX_CLIPBOARD_ENTRIES {
            guard.entries.remove(0);
        }
        guard.entries.push(entry.clone());
        atomic_write_json(&self.clipboard_path, &*guard)?;
        events.record("clipboard.relay", "clipboard", json!({ "marker": trimmed_marker, "duplicate": false }));
        Ok((false, entry))
    }

    pub fn list_clipboard(&self) -> (u16, &'static str, Value) {
        crate::store::json_locked_list(&self.clipboard, "CLIPBOARD_LOCK_POISONED", |guard| {
            json!({
                "ok": true,
                "cursor": guard.cursor,
                "maxEntries": MAX_CLIPBOARD_ENTRIES,
                "count": guard.entries.len(),
                "entries": guard.entries,
            })
        })
    }

    pub fn post_clipboard(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: ClipboardPostRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_CLIPBOARD_REQUEST", "message": err.to_string() }),
                );
            }
        };
        match self.record_clipboard(&req.marker, &req.text, events) {
            Ok((duplicate, entry)) => (
                200,
                "OK",
                json!({ "ok": true, "duplicate": duplicate, "entry": entry }),
            ),
            Err(err) => (
                400,
                "Bad Request",
                json!({ "error": "CLIPBOARD_REJECTED", "message": err }),
            ),
        }
    }

    pub fn paste_image(
        &self,
        tmux: &TmuxExecutor,
        body: &[u8],
        events: &EventRingBuffer,
    ) -> (u16, &'static str, Value) {
        let req: PasteImageRequest = match serde_json::from_slice(body) {
            Ok(v) => v,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_PASTE_IMAGE_REQUEST", "message": err.to_string() }),
                );
            }
        };
        let safe_name = Path::new(&req.filename)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty() && !s.contains(".."))
            .unwrap_or("");
        if safe_name.is_empty() {
            return (
                400,
                "Bad Request",
                json!({ "error": "INVALID_FILENAME", "message": "filename must be a safe basename" }),
            );
        }
        let bytes = match base64_decode(&req.content_base64) {
            Ok(b) if !b.is_empty() => b,
            Ok(_) => {
                return (400, "Bad Request", json!({ "error": "EMPTY_IMAGE", "message": "decoded image is empty" }));
            }
            Err(err) => {
                return (400, "Bad Request", json!({ "error": "INVALID_BASE64", "message": err }));
            }
        };
        let staged = self.paste_staging.join(safe_name);
        let tmp = self.paste_staging.join(format!(".{safe_name}.tmp"));
        let res = (|| -> Result<(), String> {
            let mut file = File::create(&tmp).map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
            fs::rename(&tmp, &staged).map_err(|e| e.to_string())
        })();
        if let Err(err) = res {
            return (500, "Internal Server Error", json!({ "error": "STAGE_IMAGE_FAILED", "message": err }));
        }
        let marker = format!("img:{safe_name}");
        if let Err(err) = self.record_clipboard(&marker, &staged.to_string_lossy(), events) {
            return (500, "Internal Server Error", json!({ "error": "CLIPBOARD_RECORD_FAILED", "message": err }));
        }
        let key_sent = match tmux.send_key(&req.session_name, "C-v") {
            Ok(k) => k,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "PASTE_KEY_FAILED", "message": err.to_string() }),
                );
            }
        };
        events.record(
            "file.paste_image",
            "files",
            json!({ "session": req.session_name, "filename": safe_name, "bytes": bytes.len(), "key": key_sent }),
        );
        (
            200,
            "OK",
            json!({
                "ok": true,
                "stagedPath": staged.to_string_lossy(),
                "clipboardMarker": marker,
                "keySent": key_sent,
                "sizeBytes": bytes.len(),
            }),
        )
    }
}
