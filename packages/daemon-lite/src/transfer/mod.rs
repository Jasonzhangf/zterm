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
    pub fact: PasteImageFact,
    pub op: Result<PasteImageApprovedAction, &'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteImageFact {
    ClipboardOnly,
    UnsupportedPasteTarget,
    RemoteWindowMissingTarget,
    RemoteWindowMediaUnavailable,
    RemoteWindowReady,
    TerminalMissingSession,
    TerminalUnknownSession,
    TerminalSessionReady,
}

// @table:decisions object=DaemonPasteImagePolicy module=daemon-transfer
pub const PASTE_IMAGE_DECISION_SPEC: &[PasteDecisionSpecRow] = &[
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::ClipboardOnly,
        op: Ok(PasteImageApprovedAction::CopyClipboardOnly),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::UnsupportedPasteTarget,
        op: Err("unsupported pasteTarget kind"),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::RemoteWindowMissingTarget,
        op: Err("remote-window paste requires both streamId and targetId"),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::RemoteWindowMediaUnavailable,
        op: Err("media service is unavailable for remote-window paste"),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::RemoteWindowReady,
        op: Ok(PasteImageApprovedAction::PasteToRemoteWindow),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::TerminalMissingSession,
        op: Err("terminal paste requires an explicit target sessionName"),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::TerminalUnknownSession,
        op: Err("target terminal session not found"),
    },
    PasteDecisionSpecRow {
        state: "validated_upload",
        fact: PasteImageFact::TerminalSessionReady,
        op: Ok(PasteImageApprovedAction::PasteToTerminalSession),
    },
];

pub(crate) const REMOTE_PASTE_RECEIPT_TIMEOUT: std::time::Duration =
    std::time::Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PasteImageDecisionFacts {
    pub clipboard_only: bool,
    pub has_unsupported_target_kind: bool,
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PasteTargetClassification<'a> {
    pub kind: Option<&'a str>,
    pub has_unsupported_target_kind: bool,
    pub is_remote_window: bool,
    pub has_remote_window_target: bool,
    pub stream_id: &'a str,
    pub target_id: &'a str,
    pub paste_shortcut: Option<&'a str>,
}

pub fn classify_paste_target(paste_target: Option<&Value>) -> PasteTargetClassification<'_> {
    let Some(target) = paste_target.filter(|v| !v.is_null()) else {
        return PasteTargetClassification {
            kind: None,
            has_unsupported_target_kind: false,
            is_remote_window: false,
            has_remote_window_target: false,
            stream_id: "",
            target_id: "",
            paste_shortcut: None,
        };
    };
    let kind = target.get("kind").and_then(|v| v.as_str()).map(str::trim);
    let stream_id = target.get("streamId").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
    let target_id = target.get("targetId").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
    let paste_shortcut = target
        .get("pasteShortcut")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let has_window_field = target.get("streamId").is_some()
        || target.get("targetId").is_some()
        || target.get("pasteShortcut").is_some();
    let is_remote_window = kind == Some("remote-window") || (kind.is_none() && has_window_field);
    let has_unsupported_target_kind = match kind {
        None | Some("remote-window") | Some("terminal") => false,
        Some(_) => true,
    };
    PasteTargetClassification {
        kind,
        has_unsupported_target_kind,
        is_remote_window,
        has_remote_window_target: !stream_id.is_empty() && !target_id.is_empty(),
        stream_id,
        target_id,
        paste_shortcut,
    }
}

pub fn resolve_paste_image_decision(
    facts: PasteImageDecisionFacts,
) -> Result<PasteImageApprovedAction, String> {
    resolve_paste_image_with_rules(facts, PASTE_IMAGE_DECISION_SPEC)
}

fn resolve_paste_image_with_rules(
    facts: PasteImageDecisionFacts,
    rules: &[PasteDecisionSpecRow],
) -> Result<PasteImageApprovedAction, String> {
    use PasteImageFact::*;
    let fact = match facts {
        PasteImageDecisionFacts {
            clipboard_only: true,
            ..
        } => ClipboardOnly,
        PasteImageDecisionFacts {
            has_unsupported_target_kind: true,
            ..
        } => UnsupportedPasteTarget,
        PasteImageDecisionFacts {
            is_remote_window: true,
            ..
        } => match (facts.has_remote_window_target, facts.media_available) {
            (false, _) => RemoteWindowMissingTarget,
            (true, false) => RemoteWindowMediaUnavailable,
            (true, true) => RemoteWindowReady,
        },
        PasteImageDecisionFacts {
            is_remote_window: false,
            ..
        } => match (facts.has_session_name, facts.session_exists) {
            (false, _) => TerminalMissingSession,
            (true, false) => TerminalUnknownSession,
            (true, true) => TerminalSessionReady,
        },
    };
    let row = rules
        .iter()
        .find(|row| row.fact == fact)
        .ok_or_else(|| format!("missing paste image decision for {fact:?}"))?;
    row.op.map_err(str::to_owned)
}

pub(crate) enum PreparedPasteImageAction {
    CopyClipboardOnly,
    PasteToRemoteWindow {
        request_id: String,
        msg: Value,
    },
    PasteToTerminalSession {
        session_name: String,
        paste_seq: String,
    },
}

impl TransferManager {
    pub fn new(zterm_dir: &Path) -> Arc<Self> {
        let uploads_dir = zterm_dir.join("uploads");
        let partial_dir = uploads_dir.join(".partial");
        let _ = fs::create_dir_all(&partial_dir);
        let manager = Arc::new(Self {
            uploads_dir,
            partial_dir,
            active_ws_uploads: Mutex::new(HashMap::new()),
            completed_uploads: Mutex::new(HashMap::new()),
            completed_order: Mutex::new(VecDeque::new()),
            pending_attach: Mutex::new(HashMap::new()),
        });
        // A lost peer may never send End. Keep the retry window independent of
        // unrelated traffic, and do not keep the manager alive for the timer.
        const IDLE_LIMIT: std::time::Duration = std::time::Duration::from_secs(30 * 60);
        let weak = Arc::downgrade(&manager);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                let Some(owner) = weak.upgrade() else { break };
                owner.active_ws_uploads.lock().unwrap()
                    .retain(|_, task| task.last_activity.elapsed() < IDLE_LIMIT);
            }
        });
        manager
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

    pub(crate) fn prepare_paste_image_action(
        &self,
        file_path: &Path,
        clipboard_only: bool,
        paste_sequence: Option<&str>,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
    ) -> Result<PreparedPasteImageAction, String> {
        let classified = classify_paste_target(paste_target);
        let trimmed_session = session_name.map(str::trim).filter(|s| !s.is_empty());
        let session_exists = trimmed_session
            .map(|sess| pty.list_sessions().iter().any(|s| s.name == sess))
            .unwrap_or(false);

        let decision = resolve_paste_image_decision(PasteImageDecisionFacts {
            clipboard_only,
            has_unsupported_target_kind: classified.has_unsupported_target_kind,
            is_remote_window: classified.is_remote_window,
            has_remote_window_target: classified.has_remote_window_target,
            media_available: media.is_available(),
            has_session_name: trimmed_session.is_some(),
            session_exists,
        })?;

        match decision {
            PasteImageApprovedAction::CopyClipboardOnly => {
                Ok(PreparedPasteImageAction::CopyClipboardOnly)
            }
            PasteImageApprovedAction::PasteToRemoteWindow => {
                let bytes = fs::read(file_path).map_err(|e| {
                    format!("failed to read paste image '{}': {e}", file_path.display())
                })?;
                let paste_shortcut = classified.paste_shortcut.unwrap_or(if cfg!(target_os = "macos") {
                    "cmd+v"
                } else {
                    "ctrl+v"
                });
                let request_id = format!("paste-{}", uuid::Uuid::new_v4());
                let msg = json!({
                    "type": "remote-clipboard-paste",
                    "payload": {
                        "requestId": request_id,
                        "streamId": classified.stream_id,
                        "targetId": classified.target_id,
                        "pasteShortcut": paste_shortcut,
                        "imagePngBase64": BASE64.encode(&bytes),
                    }
                });
                Ok(PreparedPasteImageAction::PasteToRemoteWindow { request_id, msg })
            }
            PasteImageApprovedAction::PasteToTerminalSession => {
                let sess = trimmed_session.ok_or_else(|| {
                    "terminal paste requires an explicit target sessionName".to_string()
                })?;
                let seq = paste_sequence.filter(|s| !s.is_empty()).unwrap_or("\x16");
                Ok(PreparedPasteImageAction::PasteToTerminalSession {
                    session_name: sess.to_string(),
                    paste_seq: seq.to_string(),
                })
            }
        }
    }

    pub(crate) fn execute_sync_paste_image_action(
        &self,
        file_path: &Path,
        mime_type: &str,
        action: &PreparedPasteImageAction,
        pty: &Arc<PtyManager>,
    ) -> Result<(), String> {
        match action {
            PreparedPasteImageAction::CopyClipboardOnly => {
                write_image_to_clipboard(file_path, mime_type)?;
                Ok(())
            }
            PreparedPasteImageAction::PasteToTerminalSession {
                session_name,
                paste_seq,
            } => {
                write_image_to_clipboard(file_path, mime_type)?;
                pty.write_input(session_name, paste_seq.as_bytes()).map_err(|e| {
                    format!("failed to deliver paste input to terminal session '{session_name}': {e}")
                })?;
                Ok(())
            }
            PreparedPasteImageAction::PasteToRemoteWindow { .. } => {
                Err("remote-window paste requires async media receipt verification".to_string())
            }
        }
    }

    pub(crate) async fn apply_paste_image_action(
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
        let prepared = self.prepare_paste_image_action(
            file_path,
            clipboard_only,
            paste_sequence,
            paste_target,
            session_name,
            pty,
            media,
        )?;
        match prepared {
            PreparedPasteImageAction::PasteToRemoteWindow { request_id, msg } => {
                media
                    .request_paste_with_receipt(&msg, &request_id, REMOTE_PASTE_RECEIPT_TIMEOUT)
                    .await
            }
            other => self.execute_sync_paste_image_action(file_path, mime_type, &other, pty),
        }
    }

    fn apply_attach_file_action(
        &self,
        file_path: &Path,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        pty: &Arc<PtyManager>,
    ) -> Result<(), String> {
        let classified = classify_paste_target(paste_target);
        if classified.kind == Some("downloads-reveal") {
            reveal_file_in_manager(file_path);
            return Ok(());
        }
        if classified.is_remote_window {
            if !classified.has_remote_window_target {
                return Err(
                    "remote-window attach-file requires both streamId and targetId".to_string(),
                );
            }
            reveal_file_in_manager(file_path);
            return Ok(());
        }
        if classified.has_unsupported_target_kind {
            return Err("unsupported pasteTarget kind for attach-file".to_string());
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
    fn paste_decision_requires_a_binding_for_the_specific_fact() {
        let remote = PasteImageDecisionFacts {
            clipboard_only: false,
            has_unsupported_target_kind: false,
            is_remote_window: true,
            has_remote_window_target: true,
            media_available: true,
            has_session_name: true,
            session_exists: true,
        };
        assert_eq!(
            resolve_paste_image_decision(remote),
            Ok(PasteImageApprovedAction::PasteToRemoteWindow)
        );
        assert_eq!(
            resolve_paste_image_decision(PasteImageDecisionFacts {
                is_remote_window: false,
                ..remote
            }),
            Ok(PasteImageApprovedAction::PasteToTerminalSession)
        );
        let unsupported = PasteImageDecisionFacts {
            has_unsupported_target_kind: true,
            ..remote
        };
        assert_eq!(
            resolve_paste_image_decision(unsupported),
            Err("unsupported pasteTarget kind".into())
        );
        assert_eq!(
            resolve_paste_image_decision(PasteImageDecisionFacts {
                clipboard_only: true,
                ..unsupported
            }),
            Ok(PasteImageApprovedAction::CopyClipboardOnly)
        );
        let incomplete: Vec<_> = PASTE_IMAGE_DECISION_SPEC
            .iter()
            .copied()
            .filter(|row| row.fact != PasteImageFact::RemoteWindowReady)
            .collect();
        assert_eq!(
            resolve_paste_image_with_rules(remote, &incomplete),
            Err("missing paste image decision for RemoteWindowReady".into())
        );
    }

    #[test]
    fn transfer_admission_accepts_only_request_handlers() {
        for request in [
            "file-list-request",
            "file-create-directory-request",
            "file-upload-start",
            "file-upload-chunk",
            "file-upload-end",
            "file-download-request",
            "paste-image",
            "paste-image-from-upload",
            "attach-file-start",
        ] {
            assert!(TransferManager::is_transfer_message(request), "{request}");
        }
        for other in [
            "file-list-response",
            "file-download-chunk",
            "image-pasted",
            "unknown",
            "",
        ] {
            assert!(!TransferManager::is_transfer_message(other), "{other}");
        }
    }

    #[tokio::test]
    async fn target_requests_reach_directory_paste_and_attachment_handlers() {
        struct TempDir(PathBuf);
        impl Drop for TempDir {
            fn drop(&mut self) {
                fs::remove_dir_all(&self.0).expect("remove transfer fixture");
            }
        }
        let tmp =
            TempDir(std::env::temp_dir().join(format!("zterm-route-{}", uuid::Uuid::new_v4())));
        let tm = TransferManager::new(&tmp.0);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| panic!("unexpected media call")));
        let (tx, mut rx) = mpsc::channel(4);
        let send = |kind: &str, payload: Value| {
            tm.handle_ws_transfer_message("t", None, None, kind, &payload, &pty, &media, &tx)
        };
        let reply = |frames: Vec<OutboundFrame>| {
            assert_eq!(frames.len(), 1);
            let envelope: Value = serde_json::from_str(&frames[0].text).unwrap();
            assert_eq!(envelope["type"], "mux-target-message");
            envelope["payload"]["message"].clone()
        };
        let created = reply(send(
            "file-create-directory-request",
            json!({
                "requestId": "mkdir", "path": tmp.0, "name": "child"
            }),
        ));
        assert_eq!(created["type"], "file-create-directory-complete");
        let list = reply(send(
            "file-list-request",
            json!({"requestId": "ls", "path": tmp.0}),
        ));
        assert_eq!(list["type"], "file-list-response");
        assert!(list["payload"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["name"] == "child" && entry["type"] == "directory"));
        let paste = reply(send("paste-image-from-upload", json!({"requestId": "absent"})));
        assert_eq!(paste["payload"]["code"], "paste_image_no_pending");
        assert!(send("attach-file-start", json!({"byteLength": 1})).is_empty());
        let attach = reply(tm.handle_ws_binary_chunk("t", None, b"x", &pty));
        assert_eq!(attach["payload"]["code"], "attach_file_failed");
        assert_eq!(
            attach["payload"]["message"],
            "attach-file requires an explicit target sessionName"
        );
        assert!(send("unknown", json!({})).is_empty());
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn paste_decision_rejects_incomplete_targets_and_unavailable_media_before_side_effects() {
        assert_eq!(
            resolve_paste_image_decision(PasteImageDecisionFacts {
                has_unsupported_target_kind: false,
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
            has_unsupported_target_kind: false,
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
            has_unsupported_target_kind: false,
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
            has_unsupported_target_kind: false,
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
            has_unsupported_target_kind: false,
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
    async fn abandoned_upload_expires_without_publishing_and_activity_extends_resume() {
        let tmp = std::env::temp_dir().join(format!("zterm-idle-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&tmp);
        let (tx, _rx) = mpsc::channel::<OutboundFrame>(64);
        let send = |kind: &str, payload: Value| tm.handle_ws_transfer_message(
            "t", Some("c"), Some("main"), kind, &payload, &pty, &media, &tx,
        );
        tokio::time::pause();
        for id in ["abandoned", "active"] {
            send("file-upload-start", json!({"requestId":id,"fileName":id,"targetDir":tmp,
                "fileSize":1,"chunkCount":1}));
        }
        let path = tm.active_ws_uploads.lock().unwrap()["abandoned"].part_path.clone();
        assert!(path.exists());
        tokio::task::yield_now().await;
        tokio::time::advance(std::time::Duration::from_secs(1200)).await;
        tokio::task::yield_now().await;
        send("file-upload-chunk", json!({"requestId":"active","chunkIndex":0,"dataBase64":"YQ=="}));
        tokio::time::advance(std::time::Duration::from_secs(720)).await;
        tokio::task::yield_now().await;
        let expired = !tm.active_ws_uploads.lock().unwrap().contains_key("abandoned")
            && !path.exists() && !tmp.join("abandoned").exists();
        let done = send("file-upload-end", json!({"requestId":"active"}));
        assert!(done[0].text.contains("file-upload-complete"));
        assert_eq!(fs::read(tmp.join("active")).unwrap(), b"a");
        fs::remove_dir_all(tmp).unwrap();
        assert!(expired);
    }

    #[tokio::test]
    async fn incomplete_uploads_never_publish_or_overwrite_the_destination() {
        let tmp = std::env::temp_dir().join(format!("zterm-incomplete-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new(&tmp);
        let (tx, _rx) = mpsc::channel::<OutboundFrame>(64);
        let send = |kind: &str, payload: Value| tm.handle_ws_transfer_message(
            "t", Some("c"), Some("main"), kind, &payload, &pty, &media, &tx,
        );
        fs::create_dir_all(&tmp).unwrap();
        let target = tmp.join("keep.bin");
        fs::write(&target, b"original").unwrap();
        let start = json!({"requestId":"gap","fileName":"keep.bin","targetDir":tmp,
            "fileSize":WS_TRANSFER_CHUNK_BYTES + 1,"chunkCount":2});
        send("file-upload-start", start.clone());
        send("file-upload-chunk", json!({"requestId":"gap","chunkIndex":1,"dataBase64":"YQ=="}));
        let mut restart = start.clone();
        restart["resume"] = json!(true);
        send("file-upload-start", restart);
        let done = send("file-upload-end", json!({"requestId":"gap"}));
        assert!(done[0].text.contains("file-upload-error"));
        assert_eq!(fs::read(&target).unwrap(), b"original");
        send("file-upload-start", start);
        for i in [0, 2] {
            let reply = send("file-upload-chunk", json!({"requestId":"gap","chunkIndex":i,"dataBase64":"YQ=="}));
            assert!(reply[0].text.contains("file-upload-error"));
        }
        fs::remove_dir_all(tmp).unwrap();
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

    #[tokio::test]
    async fn http_and_ws_partial_remote_window_targets_never_fall_through_to_terminal_session() {
        let tmp = std::env::temp_dir().join(format!("zterm-paste-partial-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| Err("unused".to_string())));
        let img = tmp.join("sample.png");
        fs::write(&img, b"fakepng").unwrap();

        for (stream_id, target_id, shortcut) in [
            (Some("rw-1".to_string()), None, None),
            (None, Some("app-window:1:2".to_string()), None),
            (None, None, Some("cmd+v".to_string())),
        ] {
            let q = RemoteTransferQuery {
                mode: Some("paste-image".to_string()),
                name: Some("sample.png".to_string()),
                mime_type: Some("image/png".to_string()),
                token: None,
                upload_id: Some("u1".to_string()),
                offset: None,
                total_bytes: None,
                is_final: None,
                target_dir: None,
                session_name: Some("main".to_string()),
                paste_sequence: None,
                stream_id,
                target_id,
                paste_shortcut: shortcut,
                reveal_in_file_manager: None,
            };
            let target = http::build_http_paste_target("paste-image", &q);
            let err = tm
                .apply_paste_image_action(
                    &img,
                    "image/png",
                    false,
                    None,
                    target.as_ref(),
                    Some("main"),
                    &pty,
                    &media,
                )
                .await
                .expect_err("partial HTTP remote-window target must reject before terminal fallback");
            assert!(err.contains("streamId and targetId"), "unexpected error: {err}");
        }

        let (tx, _rx) = mpsc::channel::<OutboundFrame>(8);
        let ws_replies = tm.handle_ws_transfer_message(
            "t1",
            Some("ch1"),
            Some("main"),
            "paste-image",
            &json!({
                "name": "sample.png",
                "mimeType": "image/png",
                "dataBase64": BASE64.encode(b"fakepng"),
                "pasteTarget": { "streamId": "rw-only" }
            }),
            &pty,
            &media,
            &tx,
        );
        assert_eq!(ws_replies.len(), 1);
        let env: Value = serde_json::from_str(&ws_replies[0].text).unwrap();
        assert_eq!(env["payload"]["message"]["type"], "error");
        assert_eq!(env["payload"]["message"]["payload"]["code"], "paste_image_failed");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn ws_and_http_remote_window_paste_require_real_media_completion_receipt() {
        use futures_util::{SinkExt, StreamExt};
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio_tungstenite::{accept_async, tungstenite::Message};

        let tmp = std::env::temp_dir().join(format!("zterm-paste-receipt-{}", uuid::Uuid::new_v4()));
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let img = tmp.join("sample.png");
        fs::write(&img, b"fakepng").unwrap();
        let valid_target = json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "app-window:42:100",
            "pasteShortcut": "cmd+v",
        });

        // 1. Media available in precheck, but connection fails after enqueue -> must NOT report pasted
        let dead_media = MediaBridge::new_for_test_duplex(Arc::new(|| {
            Err("failed to connect to media service: connection refused".to_string())
        }));
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(8);
        let immediate = tm.handle_ws_transfer_message(
            "t1",
            Some("ch1"),
            Some("main"),
            "paste-image",
            &json!({
                "name": "sample.png",
                "mimeType": "image/png",
                "dataBase64": BASE64.encode(b"fakepng"),
                "pasteTarget": valid_target,
            }),
            &pty,
            &dead_media,
            &tx,
        );
        assert!(immediate.is_empty());
        let dead_frame = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let dead_json: Value = serde_json::from_str(&dead_frame.text).unwrap();
        assert_eq!(dead_json["payload"]["message"]["type"], "error");

        // 2. Real RFC6455 WebSocket upgrade over duplex: (0) drops without receipt, (1) ok=false, (2) ok=true
        let step = Arc::new(AtomicUsize::new(0));
        let step_clone = Arc::clone(&step);
        let live_media = MediaBridge::new_for_test_duplex(Arc::new(move || {
            let mode_idx = step_clone.fetch_add(1, Ordering::SeqCst);
            let (client_io, server_io) = tokio::io::duplex(65536);
            tokio::spawn(async move {
                let mut ws = accept_async(server_io).await.unwrap();
                let Some(Ok(Message::Text(raw))) = ws.next().await else { return };
                let req: Value = serde_json::from_str(&raw).unwrap();
                assert_eq!(req["payload"]["streamId"], "rw-1");
                assert_eq!(req["payload"]["targetId"], "app-window:42:100");
                let req_id = req["payload"]["requestId"].as_str().unwrap().to_string();
                match mode_idx {
                    0 => {
                        let _ = ws.close(None).await;
                    }
                    1 => {
                        let _ = ws.send(Message::Text(json!({
                            "type": "remote-clipboard-paste-result",
                            "payload": { "requestId": req_id, "ok": false, "message": "clipboard write failed" }
                        }).to_string())).await;
                    }
                    _ => {
                        let _ = ws.send(Message::Text(json!({
                            "type": "remote-clipboard-paste-result",
                            "payload": { "requestId": req_id, "ok": true }
                        }).to_string())).await;
                    }
                }
            });
            Ok(client_io)
        }));

        let drop_err = tm
            .apply_paste_image_action(&img, "image/png", false, None, Some(&valid_target), None, &pty, &live_media)
            .await
            .expect_err("premature disconnect must fail");
        assert!(drop_err.contains("before confirming paste completion"), "got: {drop_err}");

        let exec_err = tm
            .apply_paste_image_action(&img, "image/png", false, None, Some(&valid_target), None, &pty, &live_media)
            .await
            .expect_err("ok=false receipt must fail");
        assert!(exec_err.contains("clipboard write failed"), "got: {exec_err}");

        let _ = tm.handle_ws_transfer_message(
            "t1",
            Some("ch1"),
            None,
            "paste-image",
            &json!({
                "name": "sample.png",
                "mimeType": "image/png",
                "dataBase64": BASE64.encode(b"fakepng"),
                "pasteTarget": valid_target,
            }),
            &pty,
            &live_media,
            &tx,
        );
        let ok_frame = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        let ok_json: Value = serde_json::from_str(&ok_frame.text).unwrap();
        assert_eq!(ok_json["payload"]["message"]["type"], "image-pasted");
        let _ = fs::remove_dir_all(&tmp);
    }
}
