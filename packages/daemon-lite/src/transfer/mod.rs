mod helpers;
mod http;
mod ws;

pub use helpers::{
    expand_user_path, options_cors_response, parse_byte_range, FileDownloadQuery,
    RemoteTransferQuery, RemoteTransferStatusQuery, WS_TRANSFER_CHUNK_BYTES,
};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use helpers::*;
use crate::media_bridge::MediaBridge;
use crate::pty::PtyManager;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

pub struct TransferManager {
    uploads_dir: PathBuf,
    partial_dir: PathBuf,
    active_ws_uploads: Mutex<HashMap<String, WsUploadSession>>,
    completed_uploads: Mutex<HashMap<String, CompletedUpload>>,
    completed_order: Mutex<VecDeque<String>>,
    pending_attach: Mutex<HashMap<String, PendingBinaryAttach>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasteDecisionSpecRow {
    pub state: &'static str,
    pub fact: &'static str,
    pub op: &'static str,
}

// @table:decisions object=DaemonPasteImagePolicy module=daemon-transfer
pub const PASTE_IMAGE_DECISION_SPEC: &[PasteDecisionSpecRow] = &[
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "clipboard_only",
        op: "copy_clipboard_only",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "remote_window_missing_target",
        op: "reject_missing_remote_target",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "remote_window_media_unavailable",
        op: "reject_media_unavailable",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "remote_window_ready",
        op: "paste_remote_window",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "terminal_missing_session",
        op: "reject_missing_session",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "terminal_unknown_session",
        op: "reject_unknown_session",
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: "terminal_session_ready",
        op: "paste_terminal_session",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasteImageDecisionFacts {
    pub clipboard_only: bool,
    pub is_remote_window: bool,
    pub has_remote_window_target: bool,
    pub media_available: bool,
    pub has_session_name: bool,
    pub session_exists: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteImageApprovedAction {
    CopyClipboardOnly,
    PasteToRemoteWindow,
    PasteToTerminalSession,
}

pub fn resolve_paste_image_decision(
    facts: PasteImageDecisionFacts,
) -> Result<PasteImageApprovedAction, String> {
    let matched_op = PASTE_IMAGE_DECISION_SPEC
        .iter()
        .find(|row| match row.fact {
            "clipboard_only" => facts.clipboard_only,
            "remote_window_missing_target" => facts.is_remote_window && !facts.has_remote_window_target,
            "remote_window_media_unavailable" => facts.is_remote_window && !facts.media_available,
            "remote_window_ready" => facts.is_remote_window,
            "terminal_missing_session" => !facts.has_session_name,
            "terminal_unknown_session" => !facts.session_exists,
            "terminal_session_ready" => true,
            _ => false,
        })
        .map(|row| row.op)
        .unwrap_or("reject_missing_session");

    match matched_op {
        "copy_clipboard_only" => Ok(PasteImageApprovedAction::CopyClipboardOnly),
        "paste_remote_window" => Ok(PasteImageApprovedAction::PasteToRemoteWindow),
        "paste_terminal_session" => Ok(PasteImageApprovedAction::PasteToTerminalSession),
        "reject_missing_remote_target" => {
            Err("remote-window paste requires both streamId and targetId".to_string())
        }
        "reject_media_unavailable" => {
            Err("media service is unavailable for remote-window paste".to_string())
        }
        "reject_missing_session" => {
            Err("terminal paste requires an explicit target sessionName".to_string())
        }
        "reject_unknown_session" => Err("target terminal session not found".to_string()),
        _ => Err("unsupported paste target".to_string()),
    }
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
        let stream_id = paste_target
            .and_then(|t| t.get("streamId"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        let target_id = paste_target
            .and_then(|t| t.get("targetId"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        let trimmed_session = session_name.map(str::trim).filter(|s| !s.is_empty());
        let session_exists = trimmed_session
            .map(|sess| pty.list_sessions().iter().any(|s| s.name == sess))
            .unwrap_or(false);

        let decision = resolve_paste_image_decision(PasteImageDecisionFacts {
            clipboard_only,
            is_remote_window: target_kind == Some("remote-window"),
            has_remote_window_target: !stream_id.is_empty() && !target_id.is_empty(),
            media_available: media.is_available(),
            has_session_name: trimmed_session.is_some(),
            session_exists,
        })?;

        match decision {
            PasteImageApprovedAction::CopyClipboardOnly => {
                write_image_to_clipboard(file_path, mime_type)?;
                Ok(())
            }
            PasteImageApprovedAction::PasteToRemoteWindow => {
                let bytes = fs::read(file_path)
                    .map_err(|e| format!("failed to read paste image '{}': {e}", file_path.display()))?;
                let paste_shortcut = paste_target
                    .and_then(|t| t.get("pasteShortcut"))
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(if cfg!(target_os = "macos") {
                        "cmd+v"
                    } else {
                        "ctrl+v"
                    });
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
                if !media.forward("daemon-http-paste", &msg, tx) {
                    return Err("failed to forward remote-clipboard-paste to media service".to_string());
                }
                Ok(())
            }
            PasteImageApprovedAction::PasteToTerminalSession => {
                let sess = trimmed_session.ok_or_else(|| {
                    "terminal paste requires an explicit target sessionName".to_string()
                })?;
                write_image_to_clipboard(file_path, mime_type)?;
                let seq = paste_sequence.filter(|s| !s.is_empty()).unwrap_or("\x16");
                pty.write_input(sess, seq.as_bytes()).map_err(|e| {
                    format!("failed to deliver paste input to terminal session '{sess}': {e}")
                })?;
                Ok(())
            }
        }
    }

    fn apply_attach_file_action(
        &self,
        file_path: &Path,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        pty: &Arc<PtyManager>,
    ) -> Result<(), String> {
        let target_kind = paste_target
            .and_then(|t| t.get("kind"))
            .and_then(|v| v.as_str());
        if target_kind == Some("downloads-reveal") {
            reveal_file_in_manager(file_path);
            return Ok(());
        }
        let sess = session_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "attach-file requires an explicit target sessionName".to_string())?;
        let escaped = format!("{} ", shell_escape_path(file_path));
        pty.write_input(sess, escaped.as_bytes())
            .map_err(|e| format!("failed to attach file path to session '{sess}': {e}"))?;
        Ok(())
    }

}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::OutboundFrame;

    #[test]
    fn paste_decision_rejects_incomplete_targets_and_unavailable_media_before_side_effects() {
        assert_eq!(
            resolve_paste_image_decision(PasteImageDecisionFacts {
                clipboard_only: true,
                is_remote_window: false,
                has_remote_window_target: false,
                media_available: false,
                has_session_name: false,
                session_exists: false,
            }),
            Ok(PasteImageApprovedAction::CopyClipboardOnly)
        );
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            clipboard_only: false,
            is_remote_window: true,
            has_remote_window_target: false,
            media_available: true,
            has_session_name: false,
            session_exists: false,
        })
        .unwrap_err()
        .contains("streamId and targetId"));
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            clipboard_only: false,
            is_remote_window: true,
            has_remote_window_target: true,
            media_available: false,
            has_session_name: false,
            session_exists: false,
        })
        .unwrap_err()
        .contains("media service is unavailable"));
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            clipboard_only: false,
            is_remote_window: false,
            has_remote_window_target: false,
            media_available: false,
            has_session_name: false,
            session_exists: false,
        })
        .unwrap_err()
        .contains("explicit target sessionName"));
        assert!(resolve_paste_image_decision(PasteImageDecisionFacts {
            clipboard_only: false,
            is_remote_window: false,
            has_remote_window_target: false,
            media_available: false,
            has_session_name: true,
            session_exists: false,
        })
        .unwrap_err()
        .contains("not found"));
    }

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

    #[tokio::test]
    async fn proof_bearing_ws_resume_rejects_a_same_size_replacement() {
        use sha2::{Digest, Sha256};

        let tmp =
            std::env::temp_dir().join(format!("zterm-transfer-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&tmp);
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(8);
        let path = tmp.join("resume.bin");
        let retained = vec![1; WS_TRANSFER_CHUNK_BYTES];
        let expected_prefix = format!("{:x}", Sha256::digest(&retained));
        let mut original = retained;
        original.extend_from_slice(&[2, 3, 4]);
        fs::write(&path, &original).unwrap();

        let request = |id: &str, start_chunk: u64, proof: Option<&str>| {
            let mut payload = json!({
                "requestId": id,
                "remotePath": path,
                "fileName": "resume.bin",
                "totalBytes": original.len(),
                "startChunkIndex": start_chunk,
            });
            if let Some(proof) = proof {
                payload["prefixSha256"] = json!(proof);
            }
            tm.handle_ws_transfer_message(
                "t1",
                Some("files"),
                Some("main"),
                "file-download-request",
                &payload,
                &pty,
                &media,
                &tx,
            )
        };
        async fn receive(
            rx: &mut mpsc::Receiver<OutboundFrame>,
        ) -> Result<Vec<Value>, tokio::time::error::Elapsed> {
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                let mut frames = Vec::new();
                loop {
                    let frame = rx.recv().await.expect("download response");
                    let envelope: Value = serde_json::from_str(&frame.text).unwrap();
                    let inner = envelope["payload"]["message"].clone();
                    let done = inner["type"] != "file-download-chunk";
                    frames.push(inner);
                    if done {
                        return frames;
                    }
                }
            })
            .await
        }
        request("matching", 1, Some(&expected_prefix));
        let matching = receive(&mut rx).await;
        let replacement = tmp.join("replacement.bin");
        fs::write(&replacement, vec![9; original.len()]).unwrap();
        fs::rename(&replacement, &path).unwrap();
        request("changed", 1, Some(&expected_prefix));
        let changed = receive(&mut rx).await;
        request("legacy-past-end", 3, None);
        let legacy = receive(&mut rx).await;
        request("proof-past-end", 3, Some(&expected_prefix));
        let past_end = receive(&mut rx).await;
        fs::remove_dir_all(tmp).unwrap();

        let changed = changed.expect("changed prefix response");
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0]["type"], "file-download-error");
        assert_eq!(changed[0]["payload"]["requestId"], "changed");
        assert!(changed[0]["payload"]["error"]
            .as_str()
            .unwrap()
            .contains("File changed since download began"));

        let matching = matching.expect("matching prefix response");
        assert_eq!(matching.len(), 2);
        assert_eq!(matching[0]["type"], "file-download-chunk");
        assert_eq!(matching[0]["payload"]["chunkIndex"], 1);
        assert_eq!(
            matching[0]["payload"]["dataBase64"],
            BASE64.encode([2, 3, 4])
        );
        assert_eq!(matching[0]["payload"]["prefixSha256"], expected_prefix);
        assert_eq!(matching[1]["type"], "file-download-complete");
        assert_eq!(matching[1]["payload"]["prefixSha256"], expected_prefix);

        let legacy = legacy.expect("legacy past-end response");
        assert_eq!(legacy.len(), 1);
        assert_eq!(legacy[0]["type"], "file-download-complete");
        assert_eq!(legacy[0]["payload"]["totalBytes"], original.len());
        assert!(legacy[0]["payload"].get("prefixSha256").is_none());

        let past_end = past_end.expect("proof past-end response");
        assert_eq!(past_end.len(), 1);
        assert_eq!(past_end[0]["type"], "file-download-error");
    }
}
