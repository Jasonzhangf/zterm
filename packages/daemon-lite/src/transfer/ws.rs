use super::helpers::*;
use super::TransferManager;
use crate::media_bridge::MediaBridge;
use crate::protocol::OutboundFrame;
use crate::pty::PtyManager;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tokio::sync::mpsc;

impl TransferManager {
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

