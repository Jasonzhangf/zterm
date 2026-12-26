use super::helpers::*;
use super::TransferManager;
use crate::operators::media_bridge::MediaBridge;
use crate::skeleton::protocol::{wrap_mux_frame, OutboundFrame};
use crate::operators::pty::PtyManager;
use anyhow::{ensure, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use pipeline_runtime::ontology::CompositeChip;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Seek, SeekFrom, Write};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::mpsc;

#[path = "ws_policy.rs"]
mod ws_policy;
pub use ws_policy::*;

fn classify_file_open_target(
    target: &std::path::Path,
) -> Result<(std::path::PathBuf, RemoteFileOpenDispositionRule), String> {
    let canonical = fs::canonicalize(target)
        .map_err(|_| format!("file not found: {}", target.display()))?;
    let raw_rule = resolve_remote_file_open_disposition(target);
    let canonical_rule = resolve_remote_file_open_disposition(&canonical);
    let rule = if raw_rule.disposition == RemoteFileOpenDisposition::RevealInManager {
        raw_rule
    } else {
        canonical_rule
    };
    Ok((canonical, rule))
}

impl TransferManager {

    #[allow(clippy::too_many_arguments)]
    fn dispatch_ws_attach_file(
        &self,
        file_path: &std::path::Path,
        bytes_len: usize,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        channel_id: Option<&str>,
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
        async_out_tx: &mpsc::Sender<OutboundFrame>,
    ) -> Vec<OutboundFrame> {
        let wrap = |msg: Value| wrap_mux_frame(channel_id, false, msg);
        let fp_owned = file_path.display().to_string();
        let fn_owned = file_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let classified = super::classify_paste_target(paste_target);
        if classified.is_remote_window {
            if !classified.has_remote_window_target {
                return vec![wrap(json!({
                    "type": "error",
                    "payload": {
                        "code": "attach_file_failed",
                        "message": "remote-window attach-file requires both streamId and targetId",
                    }
                }))];
            }
            let stream_id = classified.stream_id.to_string();
            let target_id = classified.target_id.to_string();
            let request_id = format!("attach-path-{}", uuid::Uuid::new_v4());
            let escaped = format!("{} ", shell_escape_path(file_path));
            let msg = json!({
                "type": "remote-clipboard-paste",
                "payload": {
                    "requestId": request_id,
                    "streamId": stream_id,
                    "targetId": target_id,
                    "text": escaped,
                }
            });
            let media_clone = Arc::clone(media);
            let out_tx = async_out_tx.clone();
            let cid_owned = channel_id.map(str::to_string);
            let fn_clone = fn_owned.clone();
            tokio::spawn(async move {
                let reply = match media_clone
                    .request_paste_with_receipt(&msg, &request_id, super::REMOTE_PASTE_RECEIPT_TIMEOUT)
                    .await
                {
                    Ok(()) => json!({
                        "type": "file-attached",
                        "payload": { "filePath": fp_owned, "path": fp_owned, "fileName": fn_clone, "name": fn_clone, "bytes": bytes_len }
                    }),
                    Err(err) => json!({
                        "type": "error",
                        "payload": { "code": "attach_file_failed", "message": err }
                    }),
                };
                let _ = out_tx.send(wrap_mux_frame(cid_owned.as_deref(), false, reply)).await;
            });
            return vec![];
        }
        if classified.kind == Some("downloads-reveal") {
            reveal_file_in_manager(file_path);
            return vec![wrap(json!({
                "type": "file-attached",
                "payload": { "filePath": fp_owned, "path": fp_owned, "fileName": fn_owned, "name": fn_owned, "bytes": bytes_len }
            }))];
        }
        if classified.has_unsupported_target_kind {
            return vec![wrap(json!({
                "type": "error",
                "payload": { "code": "attach_file_failed", "message": "unsupported pasteTarget kind for attach-file" }
            }))];
        }
        let Some(sess) = session_name.map(str::trim).filter(|s| !s.is_empty()) else {
            return vec![wrap(json!({
                "type": "error",
                "payload": { "code": "attach_file_failed", "message": "attach-file requires an explicit target sessionName" }
            }))];
        };
        let escaped = format!("{} ", shell_escape_path(file_path));
        match pty.write_input(sess, escaped.as_bytes()) {
            Ok(()) => vec![wrap(json!({
                "type": "file-attached",
                "payload": { "filePath": fp_owned, "path": fp_owned, "fileName": fn_owned, "name": fn_owned, "bytes": bytes_len }
            }))],
            Err(err) => vec![wrap(json!({
                "type": "error",
                "payload": { "code": "attach_file_failed", "message": format!("failed to attach file path to session '{sess}': {err}") }
            }))],
        }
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
        let wrap_msg = |cid: Option<&str>, msg: Value| wrap_mux_frame(cid, false, msg);
        let build_pasted_msg = |req_id: Option<&str>, fp: String, b: u64| -> Value {
            let mut payload = json!({ "filePath": fp, "bytes": b });
            if let Some(rid) = req_id {
                payload["requestId"] = json!(rid);
            }
            json!({ "type": "image-pasted", "payload": payload })
        };
        let build_paste_error_msg = |req_id: Option<&str>, code: &str, err: String| -> Value {
            let mut payload = json!({ "code": code, "message": err });
            if let Some(rid) = req_id.filter(|v| !v.is_empty()) {
                payload["requestId"] = json!(rid);
            }
            json!({ "type": "error", "payload": payload })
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
                    build_paste_error_msg(upload_request_id, "paste_image_failed", err),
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
                        Err(err) => {
                            let mut payload = json!({ "code": "paste_image_failed", "message": err });
                            if let Some(rid) = req_owned.as_deref().filter(|v| !v.is_empty()) {
                                payload["requestId"] = json!(rid);
                            }
                            json!({ "type": "error", "payload": payload })
                        }
                    };
                    let frame = wrap_mux_frame(cid_owned.as_deref(), false, reply);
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
                    build_paste_error_msg(upload_request_id, "paste_image_failed", err),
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
        let wrap = |bulk: bool, msg: Value| wrap_mux_frame(channel_id, bulk, msg);
        let dispatch_plan = ws_transfer_dispatch_pipeline()
            .run(
                &DEFAULT_WS_TRANSFER_POLICY,
                WsTransferDispatchInput {
                    wire_type: inner_type,
                    target_dir: "",
                    paste_target_kind: payload
                        .get("pasteTarget")
                        .and_then(|t| t.get("kind"))
                        .and_then(|v| v.as_str()),
                },
            )
            .unwrap_or(WsTransferDispatchPlan {
                op: WsTransferOp::Unknown,
                bulk_reply: false,
                dest_mode: "",
            });

        match dispatch_plan.op {
            WsTransferOp::FileList => {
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
                            let kind = classify_dir_entry_kind(
                                file_type.as_ref().is_some_and(|t| t.is_symlink()),
                                meta.as_ref().is_some_and(|m| m.is_dir()),
                            );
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

            WsTransferOp::FileCreateDir => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let parent = payload.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if !is_safe_path_segment(name, false) {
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

            WsTransferOp::FileUploadStart => {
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
                let avoid_overwrite = payload
                    .get("avoidOverwrite")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                    && !resume;
                let paste_image = payload.get("pasteImage").cloned();

                let _ = fs::create_dir_all(&self.partial_dir);
                let part_path = self
                    .partial_dir
                    .join(format!("{}.part", sanitize_id(&request_id)));

                let resume_or_exists = resume || part_path.exists();
                let mut resumed_chunks = 0usize;
                let mut received_chunks = HashSet::new();
                if resume_or_exists {
                    if let Ok(meta) = fs::metadata(&part_path) {
                        let existing_bytes = meta.len();
                        let full_chunks = (existing_bytes as usize) / WS_TRANSFER_CHUNK_BYTES;
                        resumed_chunks = full_chunks.min(chunk_count);
                        for idx in 0..resumed_chunks {
                            received_chunks.insert(idx);
                        }
                    }
                }
                let start_action = resolve_upload_start_action(resume_or_exists, resumed_chunks > 0);
                if start_action == UploadStartAction::TruncateAndStart {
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
                    avoid_overwrite,
                    paste_image,
                };
                self.active_ws_uploads
                    .lock()
                    .unwrap()
                    .insert(request_id.clone(), session);

                if start_action == UploadStartAction::ResumeWithProgress {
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

            WsTransferOp::FileUploadChunk => {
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

            WsTransferOp::FileUploadEnd => {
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
                let mode = resolve_upload_finalize_mode(&sess.target_dir);
                let final_path = self.resolve_final_destination_with_collision(
                    &sess.target_dir,
                    effective_name,
                    mode,
                    sess.avoid_overwrite,
                );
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

                let final_path_str = final_path.display().to_string();
                let final_name = final_path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| sess.file_name.clone());
                vec![wrap(
                    false,
                    json!({
                        "type": "file-upload-complete",
                        "payload": {
                            "requestId": request_id,
                            "filePath": final_path_str,
                            "path": final_path_str,
                            "fileName": final_name,
                            "bytes": bytes,
                        }
                    }),
                )]
            }

            WsTransferOp::PasteImageFromUpload => {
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
                    let mut err_payload = json!({
                        "code": "paste_image_no_pending",
                        "message": "uploaded image not found for requestId",
                    });
                    if !request_id.is_empty() {
                        err_payload["requestId"] = json!(request_id);
                    }
                    return vec![wrap(
                        false,
                        json!({
                            "type": "error",
                            "payload": err_payload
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

            WsTransferOp::PasteImage => {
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

            WsTransferOp::AttachFileStart => {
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
                let avoid_overwrite = payload
                    .get("avoidOverwrite")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let paste_target = payload.get("pasteTarget").cloned();
                let key = format!("{}:{}", transport_id, channel_id.unwrap_or("target"));

                if byte_length == 0 {
                    let mode = dispatch_plan.dest_mode;
                    let final_path = self.resolve_final_destination_with_collision(
                        "",
                        &name,
                        mode,
                        avoid_overwrite,
                    );
                    if let Err(err) = fs::write(&final_path, &[]) {
                        return vec![wrap(
                            false,
                            json!({
                                "type": "error",
                                "payload": { "code": "attach_file_failed", "message": err.to_string() }
                            }),
                        )];
                    }
                    return self.dispatch_ws_attach_file(
                        &final_path,
                        0,
                        paste_target.as_ref(),
                        session_name,
                        channel_id,
                        pty,
                        media,
                        async_out_tx,
                    );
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
                        avoid_overwrite,
                        buf: Vec::with_capacity(byte_length.min(4 * 1024 * 1024)),
                    },
                );
                vec![]
            }

            WsTransferOp::FileDownloadRequest => {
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
                    let wrap_async = |bulk: bool, msg: Value| {
                        wrap_mux_frame(cid_owned.as_deref(), bulk, msg)
                    };

                    let transfer = async {
                        let mut file = tokio::fs::File::open(&path).await?;
                        let original = file.metadata().await?;
                        let total_bytes = original.len();
                        let chunk_size = WS_TRANSFER_CHUNK_BYTES as u64;
                        let total_chunks = total_bytes.div_ceil(chunk_size);
                        let proof_str = requested_proof.as_ref().map(|p| p.as_str().unwrap_or_default());
                        let admission = download_admission_pipeline()
                            .run(
                                &DEFAULT_WS_TRANSFER_POLICY,
                                DownloadAdmissionInput {
                                    proof_str,
                                    start_chunk,
                                    total_chunks,
                                    expected_total,
                                    total_bytes,
                                },
                            )
                            .map_err(|e| anyhow::anyhow!(e))?;
                        let start_chunk = start_chunk.min(total_chunks);
                        let offset = start_chunk.saturating_mul(chunk_size).min(total_bytes);
                        let mut buffer = vec![0u8; WS_TRANSFER_CHUNK_BYTES];
                        match admission.action {
                            DownloadProofAction::RejectInvalidIndex
                            | DownloadProofAction::RejectInvalidProof
                            | DownloadProofAction::RejectFileChanged => {
                                anyhow::bail!("{}", admission.error_message);
                            }
                            DownloadProofAction::VerifyPrefixHash => {
                                let expected = proof_str.unwrap_or_default();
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
                            }
                            DownloadProofAction::DirectSeek => {
                                file.seek(SeekFrom::Start(offset)).await?;
                            }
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

            WsTransferOp::FileOpen => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let raw_path = payload.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
                if raw_path.is_empty() {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-open-response",
                            "payload": { "requestId": request_id, "ok": false, "error": "path is required" }
                        }),
                    )];
                }
                let target = expand_user_path(raw_path);
                let (canonical, rule) = match classify_file_open_target(&target) {
                    Ok(res) => res,
                    Err(err) => {
                        return vec![wrap(
                            false,
                            json!({
                                "type": "file-open-response",
                                "payload": {
                                    "requestId": request_id,
                                    "ok": false,
                                    "path": target.display().to_string(),
                                    "error": err,
                                }
                            }),
                        )];
                    }
                };
                let result = match rule.disposition {
                    RemoteFileOpenDisposition::RevealInManager => {
                        reveal_file_in_manager_checked(&canonical)
                    }
                    RemoteFileOpenDisposition::OpenDefaultApp => {
                        open_file_with_default_app(&canonical)
                    }
                };
                match result {
                    Ok(()) => vec![wrap(
                        false,
                        json!({
                            "type": "file-open-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": true,
                                "mode": rule.mode,
                                "path": canonical.display().to_string(),
                            }
                        }),
                    )],
                    Err(err) => vec![wrap(
                        false,
                        json!({
                            "type": "file-open-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "mode": rule.mode,
                                "path": canonical.display().to_string(),
                                "error": err,
                            }
                        }),
                    )],
                }
            }

            WsTransferOp::FileHubPushRemote => {
                let request_id = payload
                    .get("requestId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let raw_path = payload.get("path").and_then(|v| v.as_str()).unwrap_or("").trim();
                if raw_path.is_empty() {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-hub-push-remote-response",
                            "payload": { "requestId": request_id, "ok": false, "error": "path is required" }
                        }),
                    )];
                }
                let target = expand_user_path(raw_path);
                let meta_ok = fs::metadata(&target).map(|m| m.is_file()).unwrap_or(false);
                if !meta_ok {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-hub-push-remote-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "error": format!("file not found or not a regular file: {}", target.display()),
                            }
                        }),
                    )];
                }
                let Some(rt) = self.public_v1.get().cloned() else {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-hub-push-remote-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "error": "file hub runtime unavailable",
                            }
                        }),
                    )];
                };
                let parsed_targets: Vec<String> = payload
                    .get("targets")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let target_devices = if parsed_targets.is_empty() {
                    vec!["all".to_string()]
                } else {
                    parsed_targets
                };
                let device = payload
                    .get("device")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let source_device = payload
                    .get("sourceDevice")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let message = payload
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);

                let out_tx = async_out_tx.clone();
                let cid_owned = channel_id.map(str::to_string);
                tokio::spawn(async move {
                    let req = crate::operators::file_hub::RemotePushRequest {
                        file_path: target,
                        target_devices,
                        device,
                        source_device,
                        message,
                    };
                    let reply = match crate::operators::file_hub::push_local_file_to_hub(&rt, req).await {
                        Ok(item) => json!({
                            "type": "file-hub-push-remote-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": true,
                                "item": item,
                            }
                        }),
                        Err(err) => json!({
                            "type": "file-hub-push-remote-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "error": err,
                            }
                        }),
                    };
                    let _ = out_tx.send(wrap_mux_frame(cid_owned.as_deref(), false, reply)).await;
                });
                vec![]
            }

            WsTransferOp::FileHubDelete => {
                let request_id = payload
                    .get("requestId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let item_id = payload
                    .get("itemId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("")
                    .to_string();
                if item_id.is_empty() {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-hub-delete-response",
                            "payload": { "requestId": request_id, "ok": false, "error": "itemId is required" }
                        }),
                    )];
                }
                let Some(rt) = self.public_v1.get().cloned() else {
                    return vec![wrap(
                        false,
                        json!({
                            "type": "file-hub-delete-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "error": "file hub runtime unavailable",
                            }
                        }),
                    )];
                };
                let device = payload
                    .get("device")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let out_tx = async_out_tx.clone();
                let cid_owned = channel_id.map(str::to_string);
                tokio::spawn(async move {
                    let reply = match crate::operators::file_hub::delete_hub_item_for_ws(
                        &rt,
                        &item_id,
                        device.as_deref(),
                    )
                    .await
                    {
                        Ok((removed_id, file_name)) => json!({
                            "type": "file-hub-delete-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": true,
                                "removedId": removed_id,
                                "fileName": file_name,
                            }
                        }),
                        Err(err) => json!({
                            "type": "file-hub-delete-response",
                            "payload": {
                                "requestId": request_id,
                                "ok": false,
                                "error": err,
                            }
                        }),
                    };
                    let _ = out_tx.send(wrap_mux_frame(cid_owned.as_deref(), false, reply)).await;
                });
                vec![]
            }

            WsTransferOp::Unknown => vec![],
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn handle_ws_binary_chunk(
        &self,
        transport_id: &str,
        channel_id: Option<&str>,
        bytes: &[u8],
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
        async_out_tx: &mpsc::Sender<OutboundFrame>,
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

        let mode = resolve_attach_dest_mode(
            &DEFAULT_WS_TRANSFER_POLICY,
            done.paste_target
                .as_ref()
                .and_then(|t| t.get("kind"))
                .and_then(|v| v.as_str()),
        );
        let _ = &done.mime_type;
        let final_path = self.resolve_final_destination_with_collision(
            "",
            &done.name,
            mode,
            done.avoid_overwrite,
        );
        let write_len = done.byte_length.min(done.buf.len());
        let cid = (!done.channel_id.is_empty()).then_some(done.channel_id.as_str());
        match fs::write(&final_path, &done.buf[..write_len]) {
            Ok(()) => {
                let sess = if done.session_name.is_empty() {
                    None
                } else {
                    Some(done.session_name.as_str())
                };
                self.dispatch_ws_attach_file(
                    &final_path,
                    write_len,
                    done.paste_target.as_ref(),
                    sess,
                    cid,
                    pty,
                    media,
                    async_out_tx,
                )
            }
            Err(err) => vec![wrap_mux_frame(
                cid,
                false,
                json!({
                    "type": "error",
                    "payload": {
                        "code": "attach_file_failed",
                        "message": err.to_string(),
                    }
                }),
            )],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ws_transfer_decision_tables_and_circuits_cover_every_row() {
        assert_eq!(ws_dispatch_inspection().graph.id, "daemon.transfer.ws_dispatch");
        assert_eq!(download_admission_inspection().graph.id, "daemon.transfer.download_admission");

        for row in WS_TRANSFER_ROUTE_RULES {
            let plan = ws_transfer_dispatch_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    WsTransferDispatchInput {
                        wire_type: row.wire_type,
                        target_dir: "zterm-paste-staging",
                        paste_target_kind: Some("downloads-reveal"),
                    },
                )
                .unwrap();
            assert_eq!(plan.op, row.op);
            assert_eq!(plan.bulk_reply, row.bulk_reply);
        }
        assert_eq!(resolve_upload_finalize_mode("zterm-paste-staging"), "paste-image");
        assert_eq!(resolve_upload_finalize_mode("/tmp/uploads"), "upload-file");
        assert_eq!(resolve_attach_dest_mode(&DEFAULT_WS_TRANSFER_POLICY, Some("downloads-reveal")), "downloads-reveal");
        assert_eq!(resolve_attach_dest_mode(&DEFAULT_WS_TRANSFER_POLICY, Some("other")), "attach-file");
        assert_eq!(resolve_attach_dest_mode(&DEFAULT_WS_TRANSFER_POLICY, None), "attach-file");

        for row in WS_UPLOAD_RESUME_RULES {
            assert_eq!(resolve_upload_start_action(row.resume_or_part_exists, row.has_resumed_chunks), row.action);
        }
        for row in DIR_ENTRY_KIND_RULES {
            assert_eq!(
                classify_dir_entry_kind(row.is_symlink.unwrap_or(false), row.is_dir.unwrap_or(false)),
                row.kind
            );
        }

        let valid_hex = "0123456789abcdef".repeat(4);
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: None, start_chunk: 5, total_chunks: 10, expected_total: None, total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::DirectSeek
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some(&valid_hex), start_chunk: 11, total_chunks: 10, expected_total: Some(100), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::RejectInvalidIndex
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some("bad"), start_chunk: 1, total_chunks: 10, expected_total: Some(100), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::RejectInvalidProof
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some(&valid_hex), start_chunk: 1, total_chunks: 10, expected_total: Some(99), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::RejectFileChanged
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some(&valid_hex), start_chunk: 1, total_chunks: 10, expected_total: Some(100), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::VerifyPrefixHash
        );
        assert!(!is_safe_path_segment("", false));
        assert!(!is_safe_path_segment("a/b", false));
        assert!(!is_safe_path_segment("..", false));
        assert!(is_safe_path_segment("a..b", false));
        assert!(!is_safe_path_segment("a..b", true));
        assert!(is_safe_path_segment("ok.apk", true));
    }

    #[test]
    fn remote_file_open_disposition_matches_all_executable_extensions() {
        let expected = [
            "sh", "command", "bash", "zsh", "csh", "fish",
            "exe", "bat", "cmd", "com", "ps1", "vbs", "msi",
            "dmg", "pkg", "app", "apk", "hap", "deb", "rpm",
            "run", "appimage", "jar", "scr", "pif",
        ];
        assert_eq!(REMOTE_FILE_EXECUTABLE_EXTENSIONS, &expected);
        for ext in expected {
            let p_lower = std::path::PathBuf::from(format!("file.{ext}"));
            let p_upper = std::path::PathBuf::from(format!("FILE.{}", ext.to_ascii_uppercase()));
            assert_eq!(
                resolve_remote_file_open_disposition(&p_lower).disposition,
                RemoteFileOpenDisposition::RevealInManager
            );
            assert_eq!(resolve_remote_file_open_disposition(&p_lower).mode, "revealed");
            assert_eq!(
                resolve_remote_file_open_disposition(&p_upper).disposition,
                RemoteFileOpenDisposition::RevealInManager
            );
        }
        for safe in ["report.pdf", "photo.PNG", "README", ".bashrc", "archive.tar.gz"] {
            let p = std::path::PathBuf::from(safe);
            assert_eq!(
                resolve_remote_file_open_disposition(&p).disposition,
                RemoteFileOpenDisposition::OpenDefaultApp
            );
            assert_eq!(resolve_remote_file_open_disposition(&p).mode, "opened");
        }
    }

    #[test]
    fn collision_free_path_handles_case_extensionless_dot_and_compound_names() {
        let tmp = std::env::temp_dir().join(format!("zterm-collision-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("report.pdf"), b"a").unwrap();
        fs::write(tmp.join("report (2).pdf"), b"b").unwrap();
        assert_eq!(
            resolve_collision_free_path(&tmp, "report.pdf").file_name().unwrap(),
            "report (3).pdf"
        );
        assert_eq!(
            resolve_collision_free_path(&tmp, "REPORT.PDF").file_name().unwrap(),
            "REPORT (3).PDF"
        );
        fs::write(tmp.join("README"), b"c").unwrap();
        assert_eq!(
            resolve_collision_free_path(&tmp, "README").file_name().unwrap(),
            "README (2)"
        );
        fs::write(tmp.join(".env"), b"d").unwrap();
        assert_eq!(
            resolve_collision_free_path(&tmp, ".env").file_name().unwrap(),
            ".env (2)"
        );
        fs::write(tmp.join("archive.tar.gz"), b"e").unwrap();
        assert_eq!(
            resolve_collision_free_path(&tmp, "archive.tar.gz").file_name().unwrap(),
            "archive (2).tar.gz"
        );
        assert_eq!(
            resolve_collision_free_path(&tmp, "fresh.txt").file_name().unwrap(),
            "fresh.txt"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn ws_upload_avoid_overwrite_and_file_open_and_push_remote_contracts() {
        let tmp = std::env::temp_dir().join(format!("zterm-quick-hub-test-{}", uuid::Uuid::new_v4()));
        let zterm_dir = tmp.join("zterm");
        let target_dir = tmp.join("target");
        let hub_root = tmp.join("hub");
        fs::create_dir_all(&zterm_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();
        fs::create_dir_all(&hub_root).unwrap();

        let tm = TransferManager::new(&zterm_dir);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&zterm_dir);
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(16);

        // Pre-create report.pdf so avoidOverwrite allocates report (2).pdf
        fs::write(target_dir.join("report.pdf"), b"existing").unwrap();
        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-start",
            &json!({
                "requestId": "up-no-clobber",
                "targetDir": target_dir.display().to_string(),
                "fileName": "report.pdf",
                "fileSize": 3,
                "chunkCount": 1,
                "avoidOverwrite": true,
            }),
            &pty,
            &media,
            &tx,
        );
        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-chunk",
            &json!({
                "requestId": "up-no-clobber",
                "chunkIndex": 0,
                "dataBase64": BASE64.encode(b"new"),
            }),
            &pty,
            &media,
            &tx,
        );
        let done = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-upload-end",
            &json!({ "requestId": "up-no-clobber" }),
            &pty,
            &media,
            &tx,
        );
        let env: Value = serde_json::from_str(&done[0].text).unwrap();
        let payload = &env["payload"]["message"]["payload"];
        assert_eq!(env["payload"]["message"]["type"], "file-upload-complete");
        assert_eq!(payload["fileName"], "report (2).pdf");
        assert_eq!(payload["path"], payload["filePath"]);
        assert_eq!(fs::read(target_dir.join("report.pdf")).unwrap(), b"existing");
        assert_eq!(fs::read(target_dir.join("report (2).pdf")).unwrap(), b"new");

        // file-open-request returns explicit error when file is missing
        let missing = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-open-request",
            &json!({ "requestId": "open-miss", "path": target_dir.join("nope.pdf").display().to_string() }),
            &pty,
            &media,
            &tx,
        );
        let open_env: Value = serde_json::from_str(&missing[0].text).unwrap();
        assert_eq!(open_env["payload"]["message"]["type"], "file-open-response");
        assert_eq!(open_env["payload"]["message"]["payload"]["ok"], false);

        // file-hub-push-remote-request without attached runtime fails cleanly
        let no_rt = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-hub-push-remote-request",
            &json!({
                "requestId": "push-no-rt",
                "path": target_dir.join("report.pdf").display().to_string(),
            }),
            &pty,
            &media,
            &tx,
        );
        let no_rt_env: Value = serde_json::from_str(&no_rt[0].text).unwrap();
        assert_eq!(no_rt_env["payload"]["message"]["type"], "file-hub-push-remote-response");
        assert_eq!(no_rt_env["payload"]["message"]["payload"]["ok"], false);

        // Attach PublicV1Runtime configured with local mount hub and push directly
        let cfg = crate::config::DaemonConfig {
            zterm_dir: zterm_dir.clone(),
            config_path: zterm_dir.join("config.json"),
            host: "127.0.0.1".to_string(),
            port: 0,
            auth_token: "tok".to_string(),
            daemon_host_id: "host-a".to_string(),
            device_id: "dev-a".to_string(),
            relay: None,
            storage: None,
        };
        let rt = crate::operators::public_v1::PublicV1Runtime::new(&cfg, 0);
        let hub_cfg = json!({
            "localMountRoot": hub_root.display().to_string(),
        });
        assert!(crate::operators::file_hub::save_config(&rt, hub_cfg).await.is_ok());
        tm.attach_public_v1(rt);

        let immediate = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-hub-push-remote-request",
            &json!({
                "requestId": "push-1",
                "path": target_dir.join("report.pdf").display().to_string(),
                "targets": ["mac-mini"],
                "sourceDevice": "remote-linux-1",
                "message": "direct push",
            }),
            &pty,
            &media,
            &tx,
        );
        assert!(immediate.is_empty());
        let frame = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await
            .expect("timeout")
            .expect("frame");
        let push_env: Value = serde_json::from_str(&frame.text).unwrap();
        assert_eq!(push_env["payload"]["message"]["type"], "file-hub-push-remote-response");
        let push_payload = &push_env["payload"]["message"]["payload"];
        assert_eq!(push_payload["requestId"], "push-1");
        assert_eq!(push_payload["ok"], true);
        let item = &push_payload["item"];
        assert_eq!(item["fileName"], "report.pdf");
        assert_eq!(item["sourceDevice"], "remote-linux-1");
        assert_eq!(item["targetDevices"], json!(["mac-mini"]));
        assert_eq!(item["message"], "direct push");
        let rel = item["hubRelPath"].as_str().unwrap();
        assert_eq!(fs::read(hub_root.join(rel)).unwrap(), b"existing");

        // Verify ontology & TransferManager classify all new ops as transfer messages
        assert!(TransferManager::is_transfer_message("file-open-request"));
        assert!(TransferManager::is_transfer_message("file-hub-push-remote-request"));
        assert!(TransferManager::is_transfer_message("file-hub-delete-request"));

        // Delete the pushed manifest item via WS and confirm disk file + manifest entry removed
        let pushed_id = item["itemId"].as_str().unwrap().to_string();
        assert!(hub_root.join(rel).exists());
        let del_imm = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-hub-delete-request",
            &json!({ "requestId": "del-1", "itemId": pushed_id }),
            &pty,
            &media,
            &tx,
        );
        assert!(del_imm.is_empty());
        let del_frame = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await
            .expect("timeout")
            .expect("frame");
        let del_env: Value = serde_json::from_str(&del_frame.text).unwrap();
        assert_eq!(del_env["payload"]["message"]["type"], "file-hub-delete-response");
        assert_eq!(del_env["payload"]["message"]["payload"]["ok"], true);
        assert!(!hub_root.join(rel).exists());

        // Delete a raw share:* file directly from disk via WS
        let raw_share_file = hub_root.join("share").join("loose.txt");
        fs::create_dir_all(raw_share_file.parent().unwrap()).unwrap();
        fs::write(&raw_share_file, b"loose").unwrap();
        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("c1"),
            Some("main"),
            "file-hub-delete-request",
            &json!({ "requestId": "del-2", "itemId": "share:loose.txt" }),
            &pty,
            &media,
            &tx,
        );
        let del2_frame = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await
            .expect("timeout")
            .expect("frame");
        let del2_env: Value = serde_json::from_str(&del2_frame.text).unwrap();
        assert_eq!(del2_env["payload"]["message"]["type"], "file-hub-delete-response");
        assert_eq!(del2_env["payload"]["message"]["payload"]["ok"], true);
        assert!(!raw_share_file.exists());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_upload_avoid_overwrite_renames_and_echoes_final_path() {
        let tmp = std::env::temp_dir().join(format!("zterm-http-collision-{}", uuid::Uuid::new_v4()));
        let zterm_dir = tmp.join("zterm");
        let target_dir = tmp.join("target");
        fs::create_dir_all(&zterm_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();
        fs::write(target_dir.join("report.pdf"), b"existing").unwrap();

        let tm = TransferManager::new(&zterm_dir);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&zterm_dir);
        let resp = tm
            .handle_http_remote_transfer(
                axum::http::HeaderMap::new(),
                RemoteTransferQuery {
                    mode: Some("upload-file".to_string()),
                    name: Some("report.pdf".to_string()),
                    mime_type: None,
                    token: None,
                    upload_id: None,
                    offset: None,
                    total_bytes: None,
                    is_final: None,
                    target_dir: Some(target_dir.display().to_string()),
                    session_name: None,
                    paste_sequence: None,
                    stream_id: None,
                    target_id: None,
                    paste_shortcut: None,
                    reveal_in_file_manager: None,
                    avoid_overwrite: Some("1".to_string()),
                },
                axum::body::Body::from("fresh-bytes"),
                pty,
                media,
            )
            .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["fileName"], "report (2).pdf");
        assert_eq!(body["path"], body["filePath"]);
        assert_eq!(fs::read(target_dir.join("report.pdf")).unwrap(), b"existing");
        assert_eq!(fs::read(target_dir.join("report (2).pdf")).unwrap(), b"fresh-bytes");

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_to_executable_resolves_to_reveal_disposition() {
        let tmp = std::env::temp_dir().join(format!("zterm-symlink-open-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let real_sh = tmp.join("evil.sh");
        let link_pdf = tmp.join("report.pdf");
        fs::write(&real_sh, b"#!/bin/sh\necho hi\n").unwrap();
        std::os::unix::fs::symlink(&real_sh, &link_pdf).unwrap();

        let (canonical, effective) = classify_file_open_target(&link_pdf).expect("classify symlink");
        assert_eq!(canonical, fs::canonicalize(&real_sh).unwrap());
        assert_eq!(effective.disposition, RemoteFileOpenDisposition::RevealInManager);
        assert_eq!(effective.mode, "revealed");

        let _ = fs::remove_dir_all(&tmp);
    }
}

