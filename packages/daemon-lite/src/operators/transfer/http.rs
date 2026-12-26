use super::helpers::*;
use super::TransferManager;
use crate::operators::media_bridge::MediaBridge;
use crate::operators::pty::PtyManager;
use axum::body::Body;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::StreamExt;
use serde_json::json;
use std::io::SeekFrom;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};

impl TransferManager {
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
        let avoid_overwrite = q
            .avoid_overwrite
            .as_deref()
            .map(|v| {
                let t = v.trim();
                t == "1"
                    || t.eq_ignore_ascii_case("true")
                    || t.eq_ignore_ascii_case("yes")
                    || t.eq_ignore_ascii_case("on")
            })
            .unwrap_or(false);
        let final_path = self.resolve_final_destination_with_collision(
            target_dir,
            name,
            mode,
            avoid_overwrite,
        );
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

        let paste_target = build_http_paste_target(mode, &q);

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
                ).await {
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
                if let Err(err) = self.apply_attach_file_action(
                    &final_path,
                    paste_target.as_ref(),
                    q.session_name.as_deref(),
                    &pty,
                    &media,
                ).await {
                    return apply_cors(
                        (
                            StatusCode::BAD_REQUEST,
                            Json(json!({ "ok": false, "message": err })),
                        )
                            .into_response(),
                    );
                }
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

        let final_path_str = final_path.display().to_string();
        let final_name = final_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| name.to_string());
        apply_cors(
            Json(json!({
                "ok": true,
                "uploadId": upload_id,
                "filePath": final_path_str,
                "path": final_path_str,
                "fileName": final_name,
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

}

pub(crate) fn build_http_paste_target(mode: &str, q: &super::RemoteTransferQuery) -> Option<serde_json::Value> {
    if q.stream_id.is_some() || q.target_id.is_some() || q.paste_shortcut.is_some() {
        Some(json!({
            "kind": "remote-window",
            "streamId": q.stream_id.as_deref().unwrap_or(""),
            "targetId": q.target_id.as_deref().unwrap_or(""),
            "pasteShortcut": q.paste_shortcut.as_deref(),
        }))
    } else if mode == "downloads-reveal" {
        Some(json!({ "kind": "downloads-reveal" }))
    } else {
        None
    }
}
