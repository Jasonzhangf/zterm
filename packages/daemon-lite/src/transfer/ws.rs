use super::helpers::*;
use super::TransferManager;
use crate::media_bridge::MediaBridge;
use crate::protocol::OutboundFrame;
use crate::pty::PtyManager;
use anyhow::{ensure, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::mpsc;

// Admission and dispatch share the wire names of this exhaustive handler set.
#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum TransferRequest {
    FileListRequest,
    FileCreateDirectoryRequest,
    FileUploadStart,
    FileUploadChunk,
    FileUploadEnd,
    FileDownloadRequest,
    PasteImage,
    PasteImageFromUpload,
    AttachFileStart,
}

impl TransferRequest {
    fn parse(name: &str) -> Option<Self> {
        use serde::de::value::{Error, StrDeserializer};
        Self::deserialize(StrDeserializer::<Error>::new(name)).ok()
    }
}

impl TransferManager {
    pub fn is_transfer_message(msg_type: &str) -> bool {
        TransferRequest::parse(msg_type).is_some()
    }

    #[allow(clippy::too_many_arguments)]
    fn dispatch_ws_paste_image(
        &self,
        file_path: &std::path::Path,
        bytes_len: u64,
        upload_request_id: Option<&str>,
        mime_type: &str,
        clipboard_only: bool,
        paste_seq: Option<&str>,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        channel_id: Option<&str>,
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
        async_out_tx: &mpsc::Sender<OutboundFrame>,
    ) -> Vec<OutboundFrame> {
        let wrap_msg = |cid: Option<&str>, msg: Value| -> OutboundFrame {
            let text = if let Some(cid) = cid {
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
            OutboundFrame { bulk: false, text }
        };
        let build_pasted_msg = |req_id: Option<&str>, fp: String, b: u64| -> Value {
            let mut payload = json!({ "filePath": fp, "bytes": b });
            if let Some(rid) = req_id {
                payload["requestId"] = json!(rid);
            }
            json!({ "type": "image-pasted", "payload": payload })
        };
        let prepared = match self.prepare_paste_image_action(
            file_path,
            clipboard_only,
            paste_seq,
            paste_target,
            session_name,
            pty,
            media,
        ) {
            Ok(p) => p,
            Err(err) => {
                return vec![wrap_msg(
                    channel_id,
                    json!({
                        "type": "error",
                        "payload": { "code": "paste_image_failed", "message": err }
                    }),
                )];
            }
        };
        match prepared {
            super::PreparedPasteImageAction::PasteToRemoteWindow { request_id, msg } => {
                let media_clone = Arc::clone(media);
                let out_tx = async_out_tx.clone();
                let cid_owned = channel_id.map(str::to_string);
                let req_owned = upload_request_id.map(str::to_string);
                let fp_owned = file_path.display().to_string();
                tokio::spawn(async move {
                    let reply = match media_clone
                        .request_paste_with_receipt(&msg, &request_id, super::REMOTE_PASTE_RECEIPT_TIMEOUT)
                        .await
                    {
                        Ok(()) => build_pasted_msg(req_owned.as_deref(), fp_owned, bytes_len),
                        Err(err) => json!({
                            "type": "error",
                            "payload": { "code": "paste_image_failed", "message": err }
                        }),
                    };
                    let frame = if let Some(ref cid) = cid_owned {
                        OutboundFrame {
                            bulk: false,
                            text: json!({
                                "type": "mux-channel-message",
                                "payload": { "channelId": cid, "message": reply }
                            })
                            .to_string(),
                        }
                    } else {
                        OutboundFrame {
                            bulk: false,
                            text: json!({
                                "type": "mux-target-message",
                                "payload": { "message": reply }
                            })
                            .to_string(),
                        }
                    };
                    let _ = out_tx.send(frame).await;
                });
                vec![]
            }
            other => match self.execute_sync_paste_image_action(file_path, mime_type, &other, pty) {
                Ok(()) => vec![wrap_msg(
                    channel_id,
                    build_pasted_msg(upload_request_id, file_path.display().to_string(), bytes_len),
                )],
                Err(err) => vec![wrap_msg(
                    channel_id,
                    json!({
                        "type": "error",
                        "payload": { "code": "paste_image_failed", "message": err }
                    }),
                )],
            },
        }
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

        let Some(request) = TransferRequest::parse(inner_type) else {
            return vec![];
        };
        match request {
            TransferRequest::FileListRequest => {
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

            TransferRequest::FileCreateDirectoryRequest => {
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

            TransferRequest::FileUploadStart => {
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
                let reject = |error: &str| vec![wrap(false, json!({
                    "type":"file-upload-error", "payload":{"requestId":request_id,"error":error}
                }))];
                let Some(file_size) = payload.get("fileSize").and_then(Value::as_u64) else {
                    return reject("missing upload size");
                };
                let chunk_count = file_size.div_ceil(WS_TRANSFER_CHUNK_BYTES as u64).max(1) as usize;
                if request_id.is_empty() || payload.get("chunkCount").and_then(Value::as_u64) != Some(chunk_count as u64) {
                    return reject("invalid upload id or chunk count");
                }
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
                let mut uploads = self.active_ws_uploads.lock().unwrap();
                // A sparse file's length proves nothing about which chunks arrived.
                if resume {
                    let Some(previous) = uploads.get_mut(&request_id) else {
                        return reject("upload resume state unavailable");
                    };
                    if previous.target_dir != target_dir || previous.file_name != file_name
                        || previous.file_size != file_size || previous.paste_image != paste_image
                        || !previous.part_path.is_file() {
                        return reject("upload resume mismatch");
                    }
                    previous.last_activity = tokio::time::Instant::now();
                    return vec![wrap(false, json!({
                        "type":"file-upload-progress", "payload":{"requestId":request_id,
                            "chunkIndex":previous.contiguous_acked,"totalChunks":chunk_count}
                    }))];
                }
                let part_path = self.partial_dir.join(format!("ws-{}.part", uuid::Uuid::new_v4()));
                if let Err(err) = fs::File::create_new(&part_path) {
                    return reject(&format!("upload staging failed: {err}"));
                }
                uploads.insert(request_id, WsUploadSession {
                    last_activity: tokio::time::Instant::now(),
                    part_path,
                    target_dir,
                    file_name,
                    file_size,
                    chunk_count,
                    received_chunks: HashSet::new(),
                    contiguous_acked: 0,
                    reveal_in_file_manager,
                    paste_image,
                });
                vec![]
            }

            TransferRequest::FileUploadChunk => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let (Some(index), Some(data_b64)) = (
                    payload.get("chunkIndex").and_then(Value::as_u64),
                    payload.get("dataBase64").and_then(Value::as_str),
                ) else {
                    return vec![wrap(false, json!({"type":"file-upload-error",
                        "payload":{"requestId":request_id,"error":"invalid upload chunk"}}))];
                };
                let chunk_index = index as usize;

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

                let width = WS_TRANSFER_CHUNK_BYTES as u64;
                if index >= sess.chunk_count as u64 || bytes.len() as u64 != (sess.file_size - index * width).min(width) {
                    return vec![wrap(false, json!({"type":"file-upload-error",
                        "payload":{"requestId":request_id,"error":"invalid upload chunk range"}}))];
                }
                let write_offset = index * width;
                let write_res = OpenOptions::new()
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

                sess.last_activity = tokio::time::Instant::now();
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

            TransferRequest::FileUploadEnd => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let sess_opt = self.active_ws_uploads.lock().unwrap().remove(&request_id);
                let Some(mut sess) = sess_opt else {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-upload-error",
                            "payload": { "requestId": request_id, "error": "upload session not found" }
                        }),
                    )];
                };

                if sess.contiguous_acked != sess.chunk_count
                    || fs::metadata(&sess.part_path).map(|m| m.len()).ok() != Some(sess.file_size) {
                    return vec![wrap(false, json!({"type":"file-upload-error",
                        "payload":{"requestId":request_id,"error":"incomplete upload"}}))];
                }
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
                }

                let bytes = sess.file_size;
                if sess.reveal_in_file_manager {
                    reveal_file_in_manager(&final_path);
                }

                self.record_completed_upload(
                    request_id.clone(),
                    CompletedUpload {
                        file_path: final_path.clone(),
                        bytes,
                        paste_image: sess.paste_image.take(),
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

            TransferRequest::PasteImageFromUpload => {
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

                self.dispatch_ws_paste_image(
                    &comp.file_path,
                    comp.bytes,
                    Some(request_id),
                    mime_type,
                    clipboard_only,
                    paste_seq,
                    paste_target,
                    session_name,
                    channel_id,
                    pty,
                    media,
                    async_out_tx,
                )
            }

            TransferRequest::PasteImage => {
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
                self.dispatch_ws_paste_image(
                    &final_path,
                    bytes.len() as u64,
                    None,
                    mime_type,
                    clipboard_only,
                    paste_seq,
                    paste_target,
                    session_name,
                    channel_id,
                    pty,
                    media,
                    async_out_tx,
                )
            }

            TransferRequest::AttachFileStart => {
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
                    if let Err(err) = fs::write(&final_path, &[]) {
                        return vec![wrap(
                            false,
                            json!({
                                "type": "error",
                                "payload": { "code": "attach_file_failed", "message": err.to_string() }
                            }),
                        )];
                    }
                    return match self.apply_attach_file_action(&final_path, paste_target.as_ref(), session_name, pty) {
                        Ok(()) => vec![wrap(
                            false,
                            json!({
                                "type": "file-attached",
                                "payload": { "filePath": final_path.display().to_string(), "bytes": 0 }
                            }),
                        )],
                        Err(err) => vec![wrap(
                            false,
                            json!({
                                "type": "error",
                                "payload": { "code": "attach_file_failed", "message": err }
                            }),
                        )],
                    };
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

            TransferRequest::FileDownloadRequest => {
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
                    .unwrap_or(0);
                let expected_total = payload.get("totalBytes").and_then(Value::as_u64);
                let requested_proof = payload.get("prefixSha256").cloned();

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

                    let transfer = async {
                        let mut file = tokio::fs::File::open(&path).await?;
                        let original = file.metadata().await?;
                        let total_bytes = original.len();
                        let chunk_size = WS_TRANSFER_CHUNK_BYTES as u64;
                        let total_chunks = total_bytes.div_ceil(chunk_size);
                        if requested_proof.is_some() {
                            ensure!(start_chunk <= total_chunks, "Invalid download resume index");
                        }
                        let start_chunk = start_chunk.min(total_chunks);
                        let offset = start_chunk.saturating_mul(chunk_size).min(total_bytes);
                        let mut buffer = vec![0u8; WS_TRANSFER_CHUNK_BYTES];
                        if let Some(proof) = &requested_proof {
                            let expected = proof.as_str().unwrap_or_default();
                            ensure!(
                                expected.len() == 64
                                    && expected.bytes().all(|byte| byte.is_ascii_digit()
                                        || (b'a'..=b'f').contains(&byte)),
                                "Invalid download prefix proof"
                            );
                            ensure!(
                                start_chunk == 0
                                    || expected_total.is_none_or(|bytes| bytes == total_bytes),
                                "File changed since download began"
                            );
                            let mut hash = Sha256::new();
                            let mut remaining_prefix = offset;
                            while remaining_prefix > 0 {
                                let count = remaining_prefix.min(chunk_size) as usize;
                                file.read_exact(&mut buffer[..count]).await?;
                                hash.update(&buffer[..count]);
                                remaining_prefix -= count as u64;
                            }
                            ensure!(
                                format!("{:x}", hash.finalize()) == expected,
                                "File changed since download began"
                            );
                            let current = file.metadata().await?;
                            ensure!(
                                current.len() == total_bytes
                                    && current.modified().ok() == original.modified().ok(),
                                "File changed since download began"
                            );
                        } else {
                            file.seek(SeekFrom::Start(offset)).await?;
                        }

                        let response = |kind: &str, mut payload: Value| {
                            if let Some(proof) = &requested_proof {
                                payload["prefixSha256"] = proof.clone();
                            }
                            wrap_async(true, json!({ "type": kind, "payload": payload }))
                        };
                        let mut remaining = total_bytes - offset;
                        for chunk_index in start_chunk..total_chunks {
                            let count = remaining.min(chunk_size) as usize;
                            file.read_exact(&mut buffer[..count]).await?;
                            remaining -= count as u64;
                            let frame = response(
                                "file-download-chunk",
                                json!({
                                    "requestId": request_id,
                                    "chunkIndex": chunk_index,
                                    "totalChunks": total_chunks,
                                    "fileName": file_name,
                                    "dataBase64": BASE64.encode(&buffer[..count]),
                                }),
                            );
                            if out_tx.send(frame).await.is_err() {
                                return Ok(());
                            }
                        }
                        let current = file.metadata().await?;
                        ensure!(
                            current.len() == total_bytes
                                && current.modified().ok() == original.modified().ok(),
                            "File changed during download"
                        );
                        let _ = out_tx
                            .send(response(
                                "file-download-complete",
                                json!({
                                    "requestId": request_id,
                                    "fileName": file_name,
                                    "totalBytes": total_bytes,
                                }),
                            ))
                            .await;
                        Ok(())
                    };
                    let transfer: Result<()> = tokio::select! {
                        biased;
                        _ = out_tx.closed() => return,
                        result = transfer => result,
                    };
                    if let Err(error) = transfer {
                        let _ = out_tx.send(wrap_async(false, json!({
                            "type": "file-download-error",
                            "payload": { "requestId": request_id, "error": error.to_string() }
                        }))).await;
                    }
                });

                vec![]
            }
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
                match self.apply_attach_file_action(&final_path, done.paste_target.as_ref(), sess, pty) {
                    Ok(()) => json!({
                        "type": "file-attached",
                        "payload": {
                            "filePath": final_path.display().to_string(),
                            "bytes": write_len,
                        }
                    }),
                    Err(err) => json!({
                        "type": "error",
                        "payload": {
                            "code": "attach_file_failed",
                            "message": err,
                        }
                    }),
                }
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

