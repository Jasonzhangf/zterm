use super::helpers::*;
use super::TransferManager;
use axum::body::Body;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};

pub const DEFAULT_CHUNKED_SIZE_BYTES: u64 = 1024 * 1024;
pub const MAX_CHUNKED_SIZE_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_CHUNKED_TRANSFER_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub const MAX_CHUNKED_TOTAL_CHUNKS: u32 = 65_536;
pub const CHUNKED_TRANSFER_PROTOCOL_VERSION: u32 = 2;
pub const CHUNKED_TRANSFER_TTL_MS: u64 = 24 * 60 * 60 * 1000;
const CHUNKED_GC_INTERVAL_MS: u64 = 60_000;
const MAX_MISSING_CHUNKS_IN_PAYLOAD: usize = 256;
const HASH_READ_BUF_BYTES: usize = 64 * 1024;

#[derive(Default)]
pub(super) struct TransferChunkLock {
    io: RwLock<()>,
    meta: Mutex<()>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkedTransferInitRequest {
    pub transfer_id: Option<String>,
    pub file_name: Option<String>,
    pub target_dir: Option<String>,
    pub total_bytes: u64,
    pub chunk_size: Option<u64>,
    pub avoid_overwrite: Option<bool>,
    #[serde(default)]
    pub protocol_version: Option<u32>,
    #[serde(default)]
    pub capabilities: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkedTransferFinalizeRequest {
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkedTransferMeta {
    pub transfer_id: String,
    pub file_name: String,
    pub target_dir: String,
    pub total_bytes: u64,
    pub chunk_size: u64,
    pub total_chunks: u32,
    pub completed_chunks: Vec<u32>,
    #[serde(default)]
    pub avoid_overwrite: bool,
    pub created_at_ms: u64,
    #[serde(default)]
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkedTransferReceipt {
    completed_at_ms: u64,
    expected_sha256: Option<String>,
    response: Value,
}

const CHUNKED_TRANSFER_CAPABILITIES: &[&str] = &[
    "chunked-resumable",
    "bounded-limits",
    "status-missing-truncation",
    "stale-gc",
    "finalize-idempotent",
];

fn json_err(status: StatusCode, error: &str, message: impl Into<String>) -> Response {
    apply_cors(
        (
            status,
            Json(json!({
                "ok": false,
                "error": error,
                "message": message.into(),
            })),
        )
            .into_response(),
    )
}

fn normalize_completed_chunks(raw: &[u32], total_chunks: u32) -> Vec<u32> {
    raw.iter()
        .copied()
        .filter(|&idx| idx < total_chunks)
        .collect::<BTreeSet<u32>>()
        .into_iter()
        .collect()
}

fn expected_chunk_len(total_bytes: u64, chunk_size: u64, index: u32) -> u64 {
    let start = u64::from(index).saturating_mul(chunk_size);
    let end = start.saturating_add(chunk_size).min(total_bytes);
    end.saturating_sub(start)
}

fn compute_total_chunks(total_bytes: u64, chunk_size: u64) -> Result<u32, String> {
    (chunk_size > 0)
        .then_some(())
        .ok_or_else(|| "chunkSize must be greater than zero".to_string())?;
    let count = (total_bytes > 0)
        .then(|| total_bytes.div_ceil(chunk_size))
        .unwrap_or(0);
    let total_chunks =
        u32::try_from(count).map_err(|_| "totalChunks exceeds u32 capacity".to_string())?;
    (total_chunks <= MAX_CHUNKED_TOTAL_CHUNKS)
        .then_some(total_chunks)
        .ok_or_else(|| format!("totalChunks exceeds limit ({MAX_CHUNKED_TOTAL_CHUNKS})"))
}

fn build_status_payload(meta: &ChunkedTransferMeta) -> Value {
    let completed = normalize_completed_chunks(&meta.completed_chunks, meta.total_chunks);
    let completed_set: BTreeSet<u32> = completed.iter().copied().collect();
    let missing_count = meta.total_chunks.saturating_sub(completed.len() as u32);
    let missing: Vec<u32> = (0..meta.total_chunks)
        .filter(|idx| !completed_set.contains(idx))
        .take(MAX_MISSING_CHUNKS_IN_PAYLOAD)
        .collect();
    let missing_truncated = missing_count > missing.len() as u32;
    let received_bytes: u64 = completed
        .iter()
        .map(|&idx| expected_chunk_len(meta.total_bytes, meta.chunk_size, idx))
        .sum();
    let complete = missing_count == 0;
    json!({
        "ok": true,
        "transferId": meta.transfer_id,
        "totalBytes": meta.total_bytes,
        "chunkSize": meta.chunk_size,
        "totalChunks": meta.total_chunks,
        "maxTotalChunks": MAX_CHUNKED_TOTAL_CHUNKS,
        "maxTotalBytes": MAX_CHUNKED_TRANSFER_BYTES.min(meta.chunk_size * u64::from(MAX_CHUNKED_TOTAL_CHUNKS)),
        "completedChunks": completed,
        "missingChunks": missing,
        "missingChunkCount": missing_count,
        "missingChunksTruncated": missing_truncated,
        "receivedBytes": received_bytes,
        "complete": complete,
        "protocolVersion": CHUNKED_TRANSFER_PROTOCOL_VERSION,
        "capabilities": CHUNKED_TRANSFER_CAPABILITIES,
    })
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn hash_read_step(
    step: std::io::Result<usize>,
    buf: &[u8],
    hasher: &mut Sha256,
) -> ControlFlow<Result<(), String>, ()> {
    step.map_err(|e| format!("failed to read staging file for sha256: {e}"))
        .map(|n| {
            (n > 0)
                .then(|| {
                    hasher.update(&buf[..n]);
                    ControlFlow::Continue(())
                })
                .unwrap_or(ControlFlow::Break(Ok(())))
        })
        .unwrap_or_else(|err| ControlFlow::Break(Err(err)))
}

fn file_sha256_checked(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path)
        .map_err(|e| format!("failed to open staging file for sha256: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; HASH_READ_BUF_BYTES];
    let done = std::iter::repeat(()).try_for_each(|()| {
        let step = file.read(&mut buf);
        hash_read_step(step, &buf, &mut hasher)
    });
    done.break_value().unwrap_or(Ok(()))?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn header_trimmed(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
}

fn read_meta_sync(path: &Path) -> Result<Option<ChunkedTransferMeta>, String> {
    path.exists()
        .then(|| {
            let raw = fs::read_to_string(path)
                .map_err(|e| format!("failed to read transfer metadata: {e}"))?;
            serde_json::from_str::<ChunkedTransferMeta>(&raw)
                .map_err(|e| format!("failed to parse transfer metadata: {e}"))
        })
        .transpose()
}

fn write_json_atomic_sync<T: Serialize>(
    path: &Path,
    value: &T,
    label: &str,
    fallback_name: &str,
) -> Result<(), String> {
    let encoded = serde_json::to_vec_pretty(value)
        .map_err(|e| format!("failed to serialize {label}: {e}"))?;
    let parent = path
        .parent()
        .ok_or_else(|| format!("{label} path has no parent directory"))?;
    fs::create_dir_all(parent).map_err(|e| format!("failed to create partial dir: {e}"))?;
    let tmp_name = format!(
        "{}.{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or(fallback_name),
        uuid::Uuid::new_v4()
    );
    let tmp_path = parent.join(tmp_name);
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp_path)
        .and_then(|mut f| {
            f.write_all(&encoded)?;
            f.sync_all()
        })
        .map_err(|e| format!("failed to write temp {label}: {e}"))
        .and_then(|()| fs::rename(&tmp_path, path).map_err(|e| format!("failed to commit {label}: {e}")))
        .inspect_err(|_| {
            let _ = fs::remove_file(&tmp_path);
        })
}

fn write_meta_atomic_sync(path: &Path, meta: &ChunkedTransferMeta) -> Result<(), String> {
    write_json_atomic_sync(path, meta, "transfer metadata", "transfer.meta.json")
}

fn ensure_part_file_sync(part_path: &Path, total_bytes: u64) -> Result<(), String> {
    let parent = part_path
        .parent()
        .ok_or_else(|| "part path has no parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("failed to create partial dir: {e}"))?;
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(part_path)
        .map_err(|e| format!("failed to open staging part file: {e}"))?;
    let cur_len = file
        .metadata()
        .map_err(|e| format!("failed to stat staging part file: {e}"))?
        .len();
    if cur_len > total_bytes {
        file.set_len(0)
            .map_err(|e| format!("failed to reset oversized staging part file: {e}"))?;
    }
    Ok(())
}

fn path_age_ms(path: &Path, now_ms: u64) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let ms = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
    let modified_ms = u64::try_from(ms).ok()?;
    Some(now_ms.saturating_sub(modified_ms))
}

fn cleanup_stale_chunk_files_sync(partial_dir: &Path, now_ms: u64) -> usize {
    let Ok(entries) = fs::read_dir(partial_dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.ends_with(".meta.json") {
            let stale = read_meta_sync(&path)
                .ok()
                .flatten()
                .map(|meta| {
                    now_ms.saturating_sub(meta.created_at_ms.max(meta.updated_at_ms))
                        >= CHUNKED_TRANSFER_TTL_MS
                })
                .unwrap_or_else(|| path_age_ms(&path, now_ms).is_some_and(|age| age >= CHUNKED_TRANSFER_TTL_MS));
            if stale {
                let part_path = path.with_file_name(name.trim_end_matches(".meta.json").to_string() + ".part");
                let _ = fs::remove_file(&path);
                let _ = fs::remove_file(&part_path);
                removed += 1;
            }
        } else if name.ends_with(".part") {
            let meta_path = path.with_file_name(name.trim_end_matches(".part").to_string() + ".meta.json");
            let done_path = path.with_file_name(name.trim_end_matches(".part").to_string() + ".done.json");
            if !meta_path.exists()
                && !done_path.exists()
                && path_age_ms(&path, now_ms).is_some_and(|age| age >= CHUNKED_TRANSFER_TTL_MS)
            {
                let _ = fs::remove_file(&path);
                removed += 1;
            }
        } else if name.ends_with(".done.json") {
            let stale = fs::read_to_string(&path)
                .ok()
                .and_then(|raw| serde_json::from_str::<ChunkedTransferReceipt>(&raw).ok())
                .map(|receipt| now_ms.saturating_sub(receipt.completed_at_ms) >= CHUNKED_TRANSFER_TTL_MS)
                .unwrap_or_else(|| path_age_ms(&path, now_ms).is_some_and(|age| age >= CHUNKED_TRANSFER_TTL_MS));
            if stale {
                let _ = fs::remove_file(&path);
                removed += 1;
            }
        }
    }
    removed
}

fn read_receipt_sync(path: &Path) -> Result<Option<ChunkedTransferReceipt>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("failed to read transfer receipt: {e}"))?;
    serde_json::from_str::<ChunkedTransferReceipt>(&raw)
        .map(Some)
        .map_err(|e| format!("failed to parse transfer receipt: {e}"))
}

fn write_receipt_atomic_sync(path: &Path, receipt: &ChunkedTransferReceipt) -> Result<(), String> {
    write_json_atomic_sync(path, receipt, "transfer receipt", "transfer.done.json")
}

#[cfg(unix)]
fn write_chunk_at_sync(part_path: &Path, offset: u64, bytes: &[u8]) -> Result<(), String> {
    use std::os::unix::fs::FileExt;
    let file = OpenOptions::new()
        .write(true)
        .open(part_path)
        .map_err(|e| format!("failed to open staging part file: {e}"))?;
    file.write_all_at(bytes, offset)
        .map_err(|e| format!("pwrite failed at offset {offset}: {e}"))
}

#[cfg(not(unix))]
fn write_chunk_at_sync(part_path: &Path, offset: u64, bytes: &[u8]) -> Result<(), String> {
    use std::io::{Seek, SeekFrom};
    let mut file = OpenOptions::new()
        .write(true)
        .open(part_path)
        .map_err(|e| format!("failed to open staging part file: {e}"))?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("seek failed at offset {offset}: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("write failed at offset {offset}: {e}"))
}

fn verify_digest_eq(expected: &str, actual: &str, label: &str) -> Result<(), String> {
    expected
        .eq_ignore_ascii_case(actual)
        .then_some(())
        .ok_or_else(|| format!("{label} mismatch: expected {expected}, got {actual}"))
}

fn validate_existing_meta(
    existing: &ChunkedTransferMeta,
    total_bytes: u64,
    chunk_size: u64,
) -> Result<(), String> {
    (existing.total_bytes == total_bytes && existing.chunk_size == chunk_size)
        .then_some(())
        .ok_or_else(|| {
            format!(
                "transferId already exists with different totalBytes/chunkSize ({}/{})",
                existing.total_bytes, existing.chunk_size
            )
        })
}

fn parse_finalize_sha(headers: &HeaderMap, body: &bytes::Bytes) -> Option<String> {
    header_trimmed(headers, "x-file-sha256").or_else(|| {
        (!body.is_empty())
            .then(|| serde_json::from_slice::<ChunkedTransferFinalizeRequest>(body).ok())
            .flatten()
            .and_then(|req| req.sha256)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
    })
}

async fn load_meta_or_err(meta_path: PathBuf) -> Result<ChunkedTransferMeta, Response> {
    let loaded = tokio::task::spawn_blocking(move || read_meta_sync(&meta_path))
        .await
        .map_err(|e| {
            json_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "meta_task_failed",
                format!("meta task failed: {e}"),
            )
        })?
        .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "meta_read_failed", msg))?;
    loaded.ok_or_else(|| json_err(StatusCode::NOT_FOUND, "transfer_not_found", "transfer not found"))
}

async fn move_file_atomic(src: &Path, dst: &Path) -> Result<(), String> {
    let rename_err = tokio::fs::rename(src, dst).await.err();
    let fallback_fut = rename_err.map(|err| async move {
        tokio::fs::copy(src, dst)
            .await
            .map_err(|copy_err| format!("finalize upload failed: {err}; {copy_err}"))?;
        let _ = tokio::fs::remove_file(src).await;
        Ok(())
    });
    futures_util::future::OptionFuture::from(fallback_fut)
        .await
        .unwrap_or(Ok(()))
}

impl TransferManager {
    fn chunk_paths(&self, safe_id: &str) -> (PathBuf, PathBuf) {
        (
            self.partial_dir.join(format!("{safe_id}.part")),
            self.partial_dir.join(format!("{safe_id}.meta.json")),
        )
    }

    fn chunk_receipt_path(&self, safe_id: &str) -> PathBuf {
        self.partial_dir.join(format!("{safe_id}.done.json"))
    }

    fn maybe_gc_chunked_state(&self) {
        let now = now_ms();
        let last = self.last_chunk_gc_ms.load(Ordering::Relaxed);
        if last != 0 && now.saturating_sub(last) < CHUNKED_GC_INTERVAL_MS {
            return;
        }
        if self
            .last_chunk_gc_ms
            .compare_exchange(last, now, Ordering::AcqRel, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        cleanup_stale_chunk_files_sync(&self.partial_dir, now);
        let mut locks = self.chunk_locks.lock().unwrap();
        locks.retain(|safe_id, arc| {
            if Arc::strong_count(arc) > 1 {
                return true;
            }
            let (part_path, meta_path) = self.chunk_paths(safe_id);
            meta_path.exists() || part_path.exists()
        });
    }

    fn acquire_chunk_lock(&self, safe_id: &str) -> Arc<TransferChunkLock> {
        let mut locks = self.chunk_locks.lock().unwrap();
        Arc::clone(
            locks
                .entry(safe_id.to_string())
                .or_insert_with(|| Arc::new(TransferChunkLock::default())),
        )
    }

    pub async fn handle_http_chunked_init(&self, req: ChunkedTransferInitRequest) -> Response {
        self.handle_http_chunked_init_inner(req)
            .await
            .unwrap_or_else(|r| r)
    }

    async fn handle_http_chunked_init_inner(
        &self,
        req: ChunkedTransferInitRequest,
    ) -> Result<Response, Response> {
        let raw_id = req
            .transfer_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("xfer-{}", uuid::Uuid::new_v4()));
        if let Some(version) = req.protocol_version {
            if version != CHUNKED_TRANSFER_PROTOCOL_VERSION {
                return Err(json_err(
                    StatusCode::UPGRADE_REQUIRED,
                    "unsupported_protocol",
                    format!(
                        "unsupported transfer protocol version {version}; expected {CHUNKED_TRANSFER_PROTOCOL_VERSION}"
                    ),
                ));
            }
        }
        if let Some(capabilities) = req.capabilities.as_deref() {
            if !capabilities.iter().any(|cap| cap == "chunked-resumable") {
                return Err(json_err(
                    StatusCode::UPGRADE_REQUIRED,
                    "unsupported_protocol",
                    "client capabilities must include chunked-resumable",
                ));
            }
        }
        if req.total_bytes > MAX_CHUNKED_TRANSFER_BYTES {
            return Err(json_err(
                StatusCode::BAD_REQUEST,
                "transfer_too_large",
                format!(
                    "totalBytes {} exceeds maximum {}",
                    req.total_bytes, MAX_CHUNKED_TRANSFER_BYTES
                ),
            ));
        }
        let safe_id = sanitize_id(&raw_id);
        let file_name =
            sanitize_single_name(req.file_name.as_deref().unwrap_or("upload.bin"), "upload.bin");
        let target_dir = req.target_dir.unwrap_or_default();
        let requested_chunk_size = req
            .chunk_size
            .unwrap_or(DEFAULT_CHUNKED_SIZE_BYTES)
            .clamp(1, MAX_CHUNKED_SIZE_BYTES);
        let total_chunks = compute_total_chunks(req.total_bytes, requested_chunk_size)
            .map_err(|msg| json_err(StatusCode::BAD_REQUEST, "invalid_chunk_config", msg))?;
        self.maybe_gc_chunked_state();

        let lock = self.acquire_chunk_lock(&safe_id);
        let _io_guard = lock.io.write().await;
        let _meta_guard = lock.meta.lock().await;
        let (part_path, meta_path) = self.chunk_paths(&safe_id);
        let receipt_path = self.chunk_receipt_path(&safe_id);
        let avoid_overwrite = req.avoid_overwrite.unwrap_or(false);

        let status = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            if receipt_path.exists() {
                return Err("transferId already completed".to_string());
            }
            let existing = read_meta_sync(&meta_path)?;
            let meta = existing
                .map(|mut m| {
                    validate_existing_meta(&m, req.total_bytes, requested_chunk_size)?;
                    m.completed_chunks =
                        normalize_completed_chunks(&m.completed_chunks, m.total_chunks);
                    if m.updated_at_ms == 0 {
                        m.updated_at_ms = m.created_at_ms;
                    }
                    Ok::<ChunkedTransferMeta, String>(m)
                })
                .transpose()?
                .unwrap_or_else(|| ChunkedTransferMeta {
                    transfer_id: raw_id,
                    file_name,
                    target_dir,
                    total_bytes: req.total_bytes,
                    chunk_size: requested_chunk_size,
                    total_chunks,
                    completed_chunks: Vec::new(),
                    avoid_overwrite,
                    created_at_ms: now_ms(),
                    updated_at_ms: now_ms(),
                });
            ensure_part_file_sync(&part_path, meta.total_bytes)?;
            write_meta_atomic_sync(&meta_path, &meta)?;
            Ok(build_status_payload(&meta))
        })
        .await
        .map_err(|e| {
            json_err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "init_task_failed",
                format!("init task failed: {e}"),
            )
        })?
        .map_err(|msg| json_err(StatusCode::CONFLICT, "init_failed", msg))?;

        Ok(apply_cors((StatusCode::OK, Json(status)).into_response()))
    }

    pub async fn handle_http_chunked_put(
        &self,
        transfer_id: String,
        index: u32,
        headers: HeaderMap,
        body: Body,
    ) -> Response {
        self.handle_http_chunked_put_inner(transfer_id, index, headers, body)
            .await
            .unwrap_or_else(|r| r)
    }

    async fn handle_http_chunked_put_inner(
        &self,
        transfer_id: String,
        index: u32,
        headers: HeaderMap,
        body: Body,
    ) -> Result<Response, Response> {
        let safe_id = sanitize_id(&transfer_id);
        let (part_path, meta_path) = self.chunk_paths(&safe_id);
        let lock = self.acquire_chunk_lock(&safe_id);

        let meta = {
            let _meta_guard = lock.meta.lock().await;
            load_meta_or_err(meta_path.clone()).await?
        };

        (index < meta.total_chunks)
            .then_some(())
            .ok_or_else(|| {
                json_err(
                    StatusCode::BAD_REQUEST,
                    "invalid_chunk_index",
                    format!(
                        "chunk index {index} out of range (totalChunks={})",
                        meta.total_chunks
                    ),
                )
            })?;

        let expected_len = expected_chunk_len(meta.total_bytes, meta.chunk_size, index);
        let max_read = usize::try_from(expected_len.saturating_add(1)).unwrap_or(usize::MAX);
        let bytes = axum::body::to_bytes(body, max_read)
            .await
            .map_err(|e| {
                json_err(
                    StatusCode::BAD_REQUEST,
                    "chunk_body_error",
                    format!("failed to read chunk body: {e}"),
                )
            })?;

        (u64::try_from(bytes.len()).ok() == Some(expected_len))
            .then_some(())
            .ok_or_else(|| {
                json_err(
                    StatusCode::BAD_REQUEST,
                    "chunk_size_mismatch",
                    format!(
                        "chunk {index} size mismatch: received {}, expected {expected_len}",
                        bytes.len()
                    ),
                )
            })?;

        header_trimmed(&headers, "x-chunk-sha256")
            .map(|expected| verify_digest_eq(&expected, &sha256_hex(&bytes), "chunk sha256"))
            .transpose()
            .map_err(|msg| json_err(StatusCode::BAD_REQUEST, "sha256_mismatch", msg))?;

        let offset = u64::from(index).saturating_mul(meta.chunk_size);
        let written_len = bytes.len();
        {
            let _io_guard = lock.io.read().await;
            let part_path = part_path.clone();
            tokio::task::spawn_blocking(move || write_chunk_at_sync(&part_path, offset, &bytes))
                .await
                .map_err(|e| {
                    json_err(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "chunk_write_task_failed",
                        format!("chunk write task failed: {e}"),
                    )
                })?
                .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "chunk_write_failed", msg))?;
        }

        let payload = {
            let _meta_guard = lock.meta.lock().await;
            tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let mut current = read_meta_sync(&meta_path)?
                    .ok_or_else(|| "transfer metadata vanished before commit".to_string())?;
                let mut completed: BTreeSet<u32> =
                    normalize_completed_chunks(&current.completed_chunks, current.total_chunks)
                        .into_iter()
                        .collect();
                completed.insert(index);
                current.completed_chunks = completed.into_iter().collect();
                current.updated_at_ms = now_ms();
                write_meta_atomic_sync(&meta_path, &current)?;
                let mut status = build_status_payload(&current);
                let _ = status.as_object_mut().map(|obj| {
                    obj.insert("index".to_string(), json!(index));
                    obj.insert("bytes".to_string(), json!(written_len));
                });
                Ok(status)
            })
            .await
            .map_err(|e| {
                json_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "chunk_commit_task_failed",
                    format!("chunk commit task failed: {e}"),
                )
            })?
            .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "chunk_commit_failed", msg))?
        };

        Ok(apply_cors(Json(payload).into_response()))
    }

    pub async fn handle_http_chunked_status(&self, transfer_id: String) -> Response {
        self.handle_http_chunked_status_inner(transfer_id)
            .await
            .unwrap_or_else(|r| r)
    }

    async fn handle_http_chunked_status_inner(
        &self,
        transfer_id: String,
    ) -> Result<Response, Response> {
        let safe_id = sanitize_id(&transfer_id);
        self.maybe_gc_chunked_state();
        let (_, meta_path) = self.chunk_paths(&safe_id);
        let meta = load_meta_or_err(meta_path).await?;
        Ok(apply_cors(Json(build_status_payload(&meta)).into_response()))
    }

    pub async fn handle_http_chunked_finalize(
        &self,
        transfer_id: String,
        headers: HeaderMap,
        body: bytes::Bytes,
    ) -> Response {
        self.handle_http_chunked_finalize_inner(transfer_id, headers, body)
            .await
            .unwrap_or_else(|r| r)
    }

    async fn handle_http_chunked_finalize_inner(
        &self,
        transfer_id: String,
        headers: HeaderMap,
        body: bytes::Bytes,
    ) -> Result<Response, Response> {
        let safe_id = sanitize_id(&transfer_id);
        let (part_path, meta_path) = self.chunk_paths(&safe_id);
        let receipt_path = self.chunk_receipt_path(&safe_id);
        let expected_sha = parse_finalize_sha(&headers, &body);
        let lock = self.acquire_chunk_lock(&safe_id);
        let _io_guard = lock.io.write().await;
        let _meta_guard = lock.meta.lock().await;

        if let Some(receipt) = read_receipt_sync(&receipt_path)
            .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "receipt_read_failed", msg))?
        {
            if let (Some(expected), Some(recorded)) =
                (expected_sha.as_deref(), receipt.expected_sha256.as_deref())
            {
                verify_digest_eq(expected, recorded, "file sha256")
                    .map_err(|msg| json_err(StatusCode::BAD_REQUEST, "file_sha256_mismatch", msg))?;
            }
            return Ok(apply_cors(
                (StatusCode::OK, Json(receipt.response)).into_response(),
            ));
        }

        let meta = load_meta_or_err(meta_path.clone()).await?;
        let status_payload = build_status_payload(&meta);
        let is_complete = status_payload
            .get("complete")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        is_complete.then_some(()).ok_or_else(|| {
            apply_cors(
                (
                    StatusCode::CONFLICT,
                    Json(json!({
                        "ok": false,
                        "error": "transfer_incomplete",
                        "message": "cannot finalize transfer before all chunks are complete",
                        "missingChunks": status_payload
                            .get("missingChunks")
                            .cloned()
                            .unwrap_or_else(|| json!([])),
                        "missingChunkCount": status_payload
                            .get("missingChunkCount")
                            .cloned()
                            .unwrap_or_else(|| json!(0)),
                        "missingChunksTruncated": status_payload
                            .get("missingChunksTruncated")
                            .cloned()
                            .unwrap_or_else(|| json!(false)),
                    })),
                )
                    .into_response(),
            )
        })?;

        let actual_len = tokio::fs::metadata(&part_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        (actual_len == meta.total_bytes)
            .then_some(())
            .ok_or_else(|| {
                json_err(
                    StatusCode::CONFLICT,
                    "part_size_mismatch",
                    format!(
                        "staging file size mismatch: found {actual_len}, expected {}",
                        meta.total_bytes
                    ),
                )
            })?;

        let hash_part_path = part_path.clone();
        let actual_sha = tokio::task::spawn_blocking(move || file_sha256_checked(&hash_part_path))
            .await
            .map_err(|e| {
                json_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "file_sha256_task_failed",
                    format!("sha256 task failed: {e}"),
                )
            })?
            .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "file_sha256_failed", msg))?;
        if let Some(expected) = expected_sha.as_deref() {
            verify_digest_eq(expected, &actual_sha, "file sha256")
                .map_err(|msg| json_err(StatusCode::BAD_REQUEST, "file_sha256_mismatch", msg))?;
        }

        let final_path = self.resolve_final_destination_with_collision(
            &meta.target_dir,
            &meta.file_name,
            "upload-file",
            meta.avoid_overwrite,
        );
        move_file_atomic(&part_path, &final_path)
            .await
            .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "finalize_move_failed", msg))?;

        let final_bytes = tokio::fs::metadata(&final_path)
            .await
            .map(|m| m.len())
            .unwrap_or(meta.total_bytes);
        let final_name = final_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| meta.file_name.clone());
        let response_payload = json!({
            "ok": true,
            "complete": true,
            "transferId": meta.transfer_id,
            "path": final_path.display().to_string(),
            "fileName": final_name,
            "bytes": final_bytes,
        });
        let receipt = ChunkedTransferReceipt {
            completed_at_ms: now_ms(),
            expected_sha256: Some(actual_sha),
            response: response_payload.clone(),
        };
        let receipt_write_path = receipt_path.clone();
        tokio::task::spawn_blocking(move || write_receipt_atomic_sync(&receipt_write_path, &receipt))
            .await
            .map_err(|e| {
                json_err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "receipt_task_failed",
                    format!("receipt task failed: {e}"),
                )
            })?
            .map_err(|msg| json_err(StatusCode::INTERNAL_SERVER_ERROR, "receipt_write_failed", msg))?;
        let _ = tokio::fs::remove_file(&meta_path).await;
        let _ = tokio::fs::remove_file(&part_path).await;
        let _ = self.chunk_locks.lock().unwrap().remove(&safe_id);
        Ok(apply_cors(
            (StatusCode::OK, Json(response_payload)).into_response(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::operators::transfer::TransferManager;
    use axum::body::to_bytes;
    use axum::http::HeaderValue;
    use futures_util::future::join_all;

    async fn read_json(resp: Response) -> (StatusCode, Value) {
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
        let val = serde_json::from_slice(&bytes).unwrap();
        (status, val)
    }

    #[tokio::test]
    async fn chunked_out_of_order_concurrent_idempotent_and_byte_identical() {
        let tmp = std::env::temp_dir().join(format!("zterm-chunked-ooo-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let chunk_size: u64 = 1024;
        let payload: Vec<u8> = (0..(chunk_size as usize * 5 + 317))
            .map(|i| ((i * 31 + 17) % 251) as u8)
            .collect();
        let total_bytes = payload.len() as u64;
        let file_sha = sha256_hex(&payload);
        let transfer_id = "ooo-transfer-1";

        let (st, init) = read_json(
            tm.handle_http_chunked_init(ChunkedTransferInitRequest {
                transfer_id: Some(transfer_id.to_string()),
                file_name: Some("assembly.bin".to_string()),
                target_dir: Some(tmp.display().to_string()),
                total_bytes,
                chunk_size: Some(chunk_size),
                avoid_overwrite: Some(false),
                protocol_version: None,
                capabilities: None,
            })
            .await,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(init["totalChunks"], 6);
        assert_eq!(init["completedChunks"], json!([]));
        assert_eq!(init["missingChunks"], json!([0, 1, 2, 3, 4, 5]));

        let order = [5u32, 2, 4, 0, 3, 1];
        let futs = order.into_iter().map(|idx| {
            let tm = Arc::clone(&tm);
            let start = idx as usize * chunk_size as usize;
            let end = (start + chunk_size as usize).min(payload.len());
            let slice = payload[start..end].to_vec();
            let digest = sha256_hex(&slice);
            async move {
                let mut headers = HeaderMap::new();
                headers.insert("x-chunk-sha256", HeaderValue::from_str(&digest).unwrap());
                read_json(
                    tm.handle_http_chunked_put(
                        transfer_id.to_string(),
                        idx,
                        headers,
                        Body::from(slice),
                    )
                    .await,
                )
                .await
            }
        });
        let results = join_all(futs).await;
        for (status, body) in results {
            assert_eq!(status, StatusCode::OK, "chunk put failed: {body}");
            assert_eq!(body["ok"], true);
        }

        let dup_slice = payload[2048..3072].to_vec();
        let mut dup_headers = HeaderMap::new();
        dup_headers.insert(
            "x-chunk-sha256",
            HeaderValue::from_str(&sha256_hex(&dup_slice)).unwrap(),
        );
        let (dup_st, dup_body) = read_json(
            tm.handle_http_chunked_put(
                transfer_id.to_string(),
                2,
                dup_headers,
                Body::from(dup_slice),
            )
            .await,
        )
        .await;
        assert_eq!(dup_st, StatusCode::OK);
        assert_eq!(dup_body["completedChunks"], json!([0, 1, 2, 3, 4, 5]));
        assert_eq!(dup_body["receivedBytes"], total_bytes);

        let (fin_st, fin_body) = read_json(
            tm.handle_http_chunked_finalize(
                transfer_id.to_string(),
                HeaderMap::new(),
                bytes::Bytes::from(json!({ "sha256": file_sha }).to_string()),
            )
            .await,
        )
        .await;
        assert_eq!(fin_st, StatusCode::OK, "finalize failed: {fin_body}");
        assert_eq!(fin_body["complete"], true);
        assert_eq!(fin_body["bytes"], total_bytes);
        let saved = fs::read(tmp.join("assembly.bin")).unwrap();
        assert_eq!(saved, payload);
        assert!(!tm.partial_dir.join(format!("{transfer_id}.meta.json")).exists());
        assert!(!tm.partial_dir.join(format!("{transfer_id}.part")).exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn chunked_resume_across_restart_and_sha_mismatch_rejection() {
        let tmp = std::env::temp_dir().join(format!("zterm-chunked-res-{}", uuid::Uuid::new_v4()));
        let chunk_size: u64 = 512;
        let payload: Vec<u8> = (0..(chunk_size as usize * 4 + 100))
            .map(|i| ((i * 13 + 7) % 256) as u8)
            .collect();
        let total_bytes = payload.len() as u64;
        let transfer_id = "resume-after-crash-1";

        {
            let tm1 = TransferManager::new(&tmp);
            let (st, _) = read_json(
                tm1.handle_http_chunked_init(ChunkedTransferInitRequest {
                    transfer_id: Some(transfer_id.to_string()),
                    file_name: Some("resumed.dat".to_string()),
                    target_dir: Some(tmp.display().to_string()),
                    total_bytes,
                    chunk_size: Some(chunk_size),
                    avoid_overwrite: Some(true),
                protocol_version: None,
                capabilities: None,
                })
                .await,
            )
            .await;
            assert_eq!(st, StatusCode::OK);

            for idx in [0u32, 3u32] {
                let start = idx as usize * chunk_size as usize;
                let end = (start + chunk_size as usize).min(payload.len());
                let (cst, _) = read_json(
                    tm1.handle_http_chunked_put(
                        transfer_id.to_string(),
                        idx,
                        HeaderMap::new(),
                        Body::from(payload[start..end].to_vec()),
                    )
                    .await,
                )
                .await;
                assert_eq!(cst, StatusCode::OK);
            }
        }

        let tm2 = TransferManager::new(&tmp);
        let (st, status) =
            read_json(tm2.handle_http_chunked_status(transfer_id.to_string()).await).await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(status["completedChunks"], json!([0, 3]));
        assert_eq!(status["missingChunks"], json!([1, 2, 4]));
        assert_eq!(status["complete"], false);

        let (ist, init2) = read_json(
            tm2.handle_http_chunked_init(ChunkedTransferInitRequest {
                transfer_id: Some(transfer_id.to_string()),
                file_name: Some("resumed.dat".to_string()),
                target_dir: Some(tmp.display().to_string()),
                total_bytes,
                chunk_size: Some(chunk_size),
                avoid_overwrite: Some(true),
                protocol_version: None,
                capabilities: None,
            })
            .await,
        )
        .await;
        assert_eq!(ist, StatusCode::OK);
        assert_eq!(init2["completedChunks"], json!([0, 3]));
        assert_eq!(init2["missingChunks"], json!([1, 2, 4]));

        let (early_st, early_body) = read_json(
            tm2.handle_http_chunked_finalize(
                transfer_id.to_string(),
                HeaderMap::new(),
                bytes::Bytes::new(),
            )
            .await,
        )
        .await;
        assert_eq!(early_st, StatusCode::CONFLICT);
        assert_eq!(early_body["missingChunks"], json!([1, 2, 4]));

        let bad_slice = payload[512..1024].to_vec();
        let mut bad_headers = HeaderMap::new();
        bad_headers.insert(
            "x-chunk-sha256",
            HeaderValue::from_static(
                "0000000000000000000000000000000000000000000000000000000000000000",
            ),
        );
        let (bad_st, bad_body) = read_json(
            tm2.handle_http_chunked_put(
                transfer_id.to_string(),
                1,
                bad_headers,
                Body::from(bad_slice),
            )
            .await,
        )
        .await;
        assert_eq!(bad_st, StatusCode::BAD_REQUEST);
        assert_eq!(bad_body["error"], "sha256_mismatch");

        let (_, after_bad) =
            read_json(tm2.handle_http_chunked_status(transfer_id.to_string()).await).await;
        assert_eq!(after_bad["missingChunks"], json!([1, 2, 4]));

        for idx in [1u32, 2, 4] {
            let start = idx as usize * chunk_size as usize;
            let end = (start + chunk_size as usize).min(payload.len());
            let (cst, _) = read_json(
                tm2.handle_http_chunked_put(
                    transfer_id.to_string(),
                    idx,
                    HeaderMap::new(),
                    Body::from(payload[start..end].to_vec()),
                )
                .await,
            )
            .await;
            assert_eq!(cst, StatusCode::OK);
        }

        let mut bad_fin_headers = HeaderMap::new();
        bad_fin_headers.insert(
            "x-file-sha256",
            HeaderValue::from_static(
                "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            ),
        );
        let (bad_fin_st, bad_fin_body) = read_json(
            tm2.handle_http_chunked_finalize(
                transfer_id.to_string(),
                bad_fin_headers,
                bytes::Bytes::new(),
            )
            .await,
        )
        .await;
        assert_eq!(bad_fin_st, StatusCode::BAD_REQUEST);
        assert_eq!(bad_fin_body["error"], "file_sha256_mismatch");

        let mut good_fin_headers = HeaderMap::new();
        good_fin_headers.insert(
            "x-file-sha256",
            HeaderValue::from_str(&sha256_hex(&payload)).unwrap(),
        );
        let (fin_st, fin_body) = read_json(
            tm2.handle_http_chunked_finalize(
                transfer_id.to_string(),
                good_fin_headers,
                bytes::Bytes::new(),
            )
            .await,
        )
        .await;
        assert_eq!(fin_st, StatusCode::OK);
        assert_eq!(fin_body["complete"], true);
        let saved = fs::read(tmp.join("resumed.dat")).unwrap();
        assert_eq!(saved, payload);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn chunked_handles_zero_byte_file() {
        let tmp = std::env::temp_dir().join(format!("zterm-chunked-zero-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let (st, init) = read_json(
            tm.handle_http_chunked_init(ChunkedTransferInitRequest {
                transfer_id: Some("zero-1".to_string()),
                file_name: Some("empty.bin".to_string()),
                target_dir: Some(tmp.display().to_string()),
                total_bytes: 0,
                chunk_size: None,
                avoid_overwrite: Some(false),
                protocol_version: None,
                capabilities: None,
            })
            .await,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(init["totalChunks"], 0);
        assert_eq!(init["complete"], true);

        let (fin_st, fin_body) = read_json(
            tm.handle_http_chunked_finalize("zero-1".to_string(), HeaderMap::new(), bytes::Bytes::new())
                .await,
        )
        .await;
        assert_eq!(fin_st, StatusCode::OK);
        assert_eq!(fin_body["bytes"], 0);
        assert_eq!(fs::read(tmp.join("empty.bin")).unwrap(), Vec::<u8>::new());
        let _ = fs::remove_dir_all(&tmp);
    }

    fn init_request(
        transfer_id: &str,
        target_dir: &str,
        total_bytes: u64,
        chunk_size: Option<u64>,
        protocol_version: Option<u32>,
        capabilities: Option<Vec<String>>,
    ) -> ChunkedTransferInitRequest {
        ChunkedTransferInitRequest {
            transfer_id: Some(transfer_id.to_string()),
            file_name: Some("limit.bin".to_string()),
            target_dir: Some(target_dir.to_string()),
            total_bytes,
            chunk_size,
            avoid_overwrite: Some(false),
            protocol_version,
            capabilities,
        }
    }

    #[tokio::test]
    async fn chunked_enforces_limits_protocol_and_does_not_preallocate_part() {
        let tmp = std::env::temp_dir().join(format!("zterm-chunked-limits-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let dir = tmp.display().to_string();

        let gib = 1_u64 << 30;
        let (status, body) = read_json(
            tm.handle_http_chunked_init(init_request(
                "multipath-limit",
                &dir,
                gib,
                Some(16 * 1024),
                Some(2),
                None,
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["totalChunks"], 65_536);
        assert_eq!(body["maxTotalChunks"], 65_536);
        assert_eq!(body["maxTotalBytes"], gib);
        let (status, body) = read_json(
            tm.handle_http_chunked_init(init_request(
                "multipath-over",
                &dir,
                gib + 1,
                Some(16 * 1024),
                Some(2),
                None,
            ))
            .await,
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"], "invalid_chunk_config");

        let (too_big_st, too_big) = read_json(
            tm.handle_http_chunked_init(init_request(
                "too-big",
                &dir,
                MAX_CHUNKED_TRANSFER_BYTES + 1,
                Some(1024),
                Some(CHUNKED_TRANSFER_PROTOCOL_VERSION),
                None,
            ))
            .await,
        )
        .await;
        assert_eq!(too_big_st, StatusCode::BAD_REQUEST);
        assert_eq!(too_big["error"], "transfer_too_large");

        let (too_many_st, too_many) = read_json(
            tm.handle_http_chunked_init(init_request(
                "too-many",
                &dir,
                u64::from(MAX_CHUNKED_TOTAL_CHUNKS) + 1,
                Some(1),
                Some(CHUNKED_TRANSFER_PROTOCOL_VERSION),
                None,
            ))
            .await,
        )
        .await;
        assert_eq!(too_many_st, StatusCode::BAD_REQUEST);
        assert_eq!(too_many["error"], "invalid_chunk_config");

        let (old_proto_st, old_proto) = read_json(
            tm.handle_http_chunked_init(init_request(
                "old-proto",
                &dir,
                4096,
                Some(1024),
                Some(1),
                None,
            ))
            .await,
        )
        .await;
        assert_eq!(old_proto_st, StatusCode::UPGRADE_REQUIRED);
        assert_eq!(old_proto["error"], "unsupported_protocol");

        let (bad_caps_st, bad_caps) = read_json(
            tm.handle_http_chunked_init(init_request(
                "bad-caps",
                &dir,
                4096,
                Some(1024),
                Some(CHUNKED_TRANSFER_PROTOCOL_VERSION),
                Some(vec!["unknown-cap".to_string()]),
            ))
            .await,
        )
        .await;
        assert_eq!(bad_caps_st, StatusCode::UPGRADE_REQUIRED);
        assert_eq!(bad_caps["error"], "unsupported_protocol");

        let (st, init) = read_json(
            tm.handle_http_chunked_init(init_request(
                "no-prealloc",
                &dir,
                4096,
                Some(1024),
                Some(CHUNKED_TRANSFER_PROTOCOL_VERSION),
                Some(vec!["chunked-resumable".to_string()]),
            ))
            .await,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(init["protocolVersion"], CHUNKED_TRANSFER_PROTOCOL_VERSION);
        assert!(init["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|cap| cap == "finalize-idempotent"));
        let part_len = fs::metadata(tm.partial_dir.join("no-prealloc.part"))
            .unwrap()
            .len();
        assert_eq!(part_len, 0);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn chunked_bounds_missing_chunks_and_cleans_stale_files_and_locks() {
        let tmp = std::env::temp_dir().join(format!("zterm-chunked-gc-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let (st, init) = read_json(
            tm.handle_http_chunked_init(init_request(
                "many-missing",
                &tmp.display().to_string(),
                300,
                Some(1),
                Some(CHUNKED_TRANSFER_PROTOCOL_VERSION),
                Some(vec!["chunked-resumable".to_string()]),
            ))
            .await,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert_eq!(init["totalChunks"], 300);
        assert_eq!(init["missingChunkCount"], 300);
        assert_eq!(init["missingChunksTruncated"], true);
        assert_eq!(init["missingChunks"].as_array().unwrap().len(), 256);

        let now = now_ms();
        let stale_meta_path = tm.partial_dir.join("stale.meta.json");
        let stale_part_path = tm.partial_dir.join("stale.part");
        let stale_receipt_path = tm.partial_dir.join("stale.done.json");
        let stale_meta = ChunkedTransferMeta {
            transfer_id: "stale".to_string(),
            file_name: "stale.bin".to_string(),
            target_dir: tmp.display().to_string(),
            total_bytes: 16,
            chunk_size: 16,
            total_chunks: 1,
            completed_chunks: vec![],
            avoid_overwrite: false,
            created_at_ms: now.saturating_sub(CHUNKED_TRANSFER_TTL_MS + 1),
            updated_at_ms: now.saturating_sub(CHUNKED_TRANSFER_TTL_MS + 1),
        };
        write_meta_atomic_sync(&stale_meta_path, &stale_meta).unwrap();
        fs::write(&stale_part_path, b"stale").unwrap();
        write_receipt_atomic_sync(
            &stale_receipt_path,
            &ChunkedTransferReceipt {
                completed_at_ms: now.saturating_sub(CHUNKED_TRANSFER_TTL_MS + 1),
                expected_sha256: None,
                response: json!({ "ok": true }),
            },
        )
        .unwrap();
        let removed = cleanup_stale_chunk_files_sync(&tm.partial_dir, now);
        assert!(removed >= 2);
        assert!(!stale_meta_path.exists());
        assert!(!stale_part_path.exists());
        assert!(!stale_receipt_path.exists());

        {
            let _idle_lock = tm.acquire_chunk_lock("idle-without-files");
        }
        tm.last_chunk_gc_ms.store(0, Ordering::Relaxed);
        tm.maybe_gc_chunked_state();
        assert!(!tm.chunk_locks.lock().unwrap().contains_key("idle-without-files"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn chunked_finalize_is_idempotent_and_rejects_sha_mismatch_on_retry() {
        let tmp = std::env::temp_dir().join(format!("zterm-chunked-idem-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let payload = b"idempotent-finalize".to_vec();
        let sha = sha256_hex(&payload);
        let (st, _) = read_json(
            tm.handle_http_chunked_init(init_request(
                "idem-1",
                &tmp.display().to_string(),
                payload.len() as u64,
                Some(payload.len() as u64),
                Some(CHUNKED_TRANSFER_PROTOCOL_VERSION),
                Some(vec!["chunked-resumable".to_string()]),
            ))
            .await,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let (put_st, _) = read_json(
            tm.handle_http_chunked_put(
                "idem-1".to_string(),
                0,
                HeaderMap::new(),
                Body::from(payload.clone()),
            )
            .await,
        )
        .await;
        assert_eq!(put_st, StatusCode::OK);

        let mut fin_headers = HeaderMap::new();
        fin_headers.insert("x-file-sha256", HeaderValue::from_str(&sha).unwrap());
        let (fin_st, fin_body) = read_json(
            tm.handle_http_chunked_finalize("idem-1".to_string(), fin_headers.clone(), bytes::Bytes::new())
                .await,
        )
        .await;
        assert_eq!(fin_st, StatusCode::OK, "{fin_body}");
        assert_eq!(fin_body["bytes"], payload.len() as u64);
        assert!(!tm.partial_dir.join("idem-1.meta.json").exists());
        assert!(!tm.partial_dir.join("idem-1.part").exists());
        assert!(tm.partial_dir.join("idem-1.done.json").exists());

        let (retry_st, retry_body) = read_json(
            tm.handle_http_chunked_finalize("idem-1".to_string(), fin_headers, bytes::Bytes::new())
                .await,
        )
        .await;
        assert_eq!(retry_st, StatusCode::OK);
        assert_eq!(retry_body, fin_body);
        assert_eq!(fs::read(tmp.join("limit.bin")).unwrap(), payload);

        let mut wrong_headers = HeaderMap::new();
        wrong_headers.insert(
            "x-file-sha256",
            HeaderValue::from_static(
                "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
            ),
        );
        let (wrong_st, wrong_body) = read_json(
            tm.handle_http_chunked_finalize("idem-1".to_string(), wrong_headers, bytes::Bytes::new())
                .await,
        )
        .await;
        assert_eq!(wrong_st, StatusCode::BAD_REQUEST);
        assert_eq!(wrong_body["error"], "file_sha256_mismatch");
        let _ = fs::remove_dir_all(&tmp);
    }
}
