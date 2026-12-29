// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
mod chunked;
mod helpers;
mod http;
mod paste_policy;
mod ws;

pub use chunked::ChunkedTransferInitRequest;

pub use helpers::{
    async_stream_reader, expand_user_path, is_safe_path_segment, options_cors_response,
    parse_byte_range, FileDownloadQuery, RemoteTransferQuery, RemoteTransferStatusQuery,
    WS_TRANSFER_CHUNK_BYTES,
};
pub(crate) use ws::{download_admission_inspection, ws_dispatch_inspection};
pub use paste_policy::{
    classify_paste_target, resolve_paste_image_decision, PasteDecisionSpecRow,
    PasteImageApprovedAction, PasteImageDecisionFacts, PasteTargetClassification,
    PASTE_IMAGE_DECISION_SPEC,
};

pub(crate) const REMOTE_PASTE_RECEIPT_TIMEOUT: std::time::Duration =
    std::time::Duration::from_secs(12);

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use helpers::*;
use pipeline_runtime::ontology::CompositeChip;
use crate::operators::media_bridge::MediaBridge;
use crate::operators::pty::PtyManager;
use crate::operators::public_v1::PublicV1Runtime;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::mpsc;
use zterm_chip_wrapper::zterm_chips_stages;

pub struct TransferManager {
    paste_rules: &'static [PasteDecisionSpecRow],
    uploads_dir: PathBuf,
    partial_dir: PathBuf,
    active_ws_uploads: Mutex<HashMap<String, WsUploadSession>>,
    completed_uploads: Mutex<HashMap<String, CompletedUpload>>,
    completed_order: Mutex<VecDeque<String>>,
    pending_attach: Mutex<HashMap<String, PendingBinaryAttach>>,
    chunk_locks: Mutex<HashMap<String, Arc<chunked::TransferChunkLock>>>,
    last_chunk_gc_ms: AtomicU64,
    public_v1: OnceLock<Arc<PublicV1Runtime>>,
}

#[derive(Debug)]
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

struct PastePipelineColdCtx<'a> {
    rules: &'a [PasteDecisionSpecRow],
    pty: &'a Arc<PtyManager>,
    media: &'a Arc<MediaBridge>,
    default_paste_shortcut: &'static str,
    default_terminal_seq: &'static str,
}

#[derive(Clone, Copy)]
struct PasteImageHotRequest<'a> {
    file_path: &'a Path,
    clipboard_only: bool,
    paste_sequence: Option<&'a str>,
    paste_target: Option<&'a Value>,
    session_name: Option<&'a str>,
}

struct ClassifiedPaste<'a> {
    req: PasteImageHotRequest<'a>,
    classified: PasteTargetClassification<'a>,
    trimmed_session: Option<&'a str>,
    facts: PasteImageDecisionFacts,
}

struct DecidedPaste<'a> {
    req: PasteImageHotRequest<'a>,
    classified: PasteTargetClassification<'a>,
    trimmed_session: Option<&'a str>,
    action: PasteImageApprovedAction,
}

fn chip_classify_paste<'a>(
    cold: &PastePipelineColdCtx<'a>,
    req: PasteImageHotRequest<'a>,
) -> Result<ClassifiedPaste<'a>, String> {
    let classified = classify_paste_target(req.paste_target);
    let trimmed_session = req.session_name.map(str::trim).filter(|s| !s.is_empty());
    let session_exists = trimmed_session
        .map(|sess| cold.pty.list_sessions().iter().any(|s| s.name == sess))
        .unwrap_or(false);
    let facts = PasteImageDecisionFacts {
        clipboard_only: req.clipboard_only,
        has_unsupported_target_kind: classified.has_unsupported_target_kind,
        is_remote_window: classified.is_remote_window,
        has_remote_window_target: classified.has_remote_window_target,
        media_available: cold.media.is_available(),
        has_session_name: trimmed_session.is_some(),
        session_exists,
    };
    Ok(ClassifiedPaste {
        req,
        classified,
        trimmed_session,
        facts,
    })
}

fn chip_decide_paste<'a>(
    cold: &PastePipelineColdCtx<'a>,
    state: ClassifiedPaste<'a>,
) -> Result<DecidedPaste<'a>, String> {
    let action = resolve_paste_image_decision(cold.rules, state.facts)?;
    Ok(DecidedPaste {
        req: state.req,
        classified: state.classified,
        trimmed_session: state.trimmed_session,
        action,
    })
}

const INLINE_PASTE_IMAGE_MAX_BYTES: usize = 8 * 1024 * 1024;

fn build_remote_window_paste_payload(
    file_path: &Path,
    request_id: &str,
    stream_id: &str,
    target_id: &str,
    paste_shortcut: &str,
) -> Result<Value, String> {
    let raw_bytes = std::fs::read(file_path).map_err(|e| {
        format!("failed to read paste image '{}': {e}", file_path.display())
    })?;
    let is_large_raw_png =
        raw_bytes.len() > INLINE_PASTE_IMAGE_MAX_BYTES && raw_bytes.starts_with(&PNG_MAGIC);
    let image_field = pipeline_runtime::operators::mux::mux2_lazy(
        is_large_raw_png,
        (),
        |_| Ok::<(&'static str, Value), String>(("imagePath", Value::String(file_path.to_string_lossy().into_owned()))),
        |_| {
            let png_bytes = read_image_as_png_bytes(file_path)?;
            Ok(("imagePngBase64", Value::String(BASE64.encode(&png_bytes))))
        },
    )?;
    let mut payload = serde_json::Map::new();
    payload.insert("requestId".to_string(), json!(request_id));
    payload.insert("streamId".to_string(), json!(stream_id));
    payload.insert("targetId".to_string(), json!(target_id));
    payload.insert("pasteShortcut".to_string(), json!(paste_shortcut));
    payload.insert(image_field.0.to_string(), image_field.1);
    Ok(json!({
        "type": "remote-clipboard-paste",
        "payload": Value::Object(payload),
    }))
}

fn chip_prepare_paste<'a>(
    cold: &PastePipelineColdCtx<'a>,
    state: DecidedPaste<'a>,
) -> Result<PreparedPasteImageAction, String> {
    let prepared = match state.action {
        PasteImageApprovedAction::CopyClipboardOnly => PreparedPasteImageAction::CopyClipboardOnly,
        PasteImageApprovedAction::PasteToRemoteWindow => {
            let paste_shortcut = state
                .classified
                .paste_shortcut
                .unwrap_or(cold.default_paste_shortcut);
            let request_id = format!("paste-{}", uuid::Uuid::new_v4());
            let msg = build_remote_window_paste_payload(
                state.req.file_path,
                &request_id,
                &state.classified.stream_id,
                &state.classified.target_id,
                paste_shortcut,
            )?;
            PreparedPasteImageAction::PasteToRemoteWindow { request_id, msg }
        }
        PasteImageApprovedAction::PasteToTerminalSession => {
            let sess = state.trimmed_session.ok_or_else(|| {
                "terminal paste requires an explicit target sessionName".to_string()
            })?;
            let seq = state
                .req
                .paste_sequence
                .filter(|s| !s.is_empty())
                .unwrap_or(cold.default_terminal_seq);
            PreparedPasteImageAction::PasteToTerminalSession {
                session_name: sess.to_string(),
                paste_seq: seq.to_string(),
            }
        }
    };
    Ok(prepared)
}

zterm_chips_stages!(
    paste_image_pipeline<'a>, CompositeChip<PastePipelineColdCtx<'a>, PasteImageHotRequest<'a>, PreparedPasteImageAction>,
    pre {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
        },
    chain "daemon.transfer.paste_image", "request", "prepared_action",
    [
        ("classify_request", "request", "classified", Effect::Read, chip_classify_paste),
        ("decide_policy", "classified", "decided", Effect::Pure, chip_decide_paste),
        ("prepare_action", "decided", "prepared_action", Effect::Read, chip_prepare_paste),
    ],
);

pub(crate) fn paste_image_inspection() -> pipeline_runtime::ontology::Inspection {
    paste_image_pipeline::<'static>().inspect()
}

struct AdmittedUploadCommit {
    request_id: String,
    completed: CompletedUpload,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CommittedUploadReceipt {
    pub request_id: String,
    pub retained_count: usize,
}

/// Typed cold policy table for the upload commit circuit.
pub(crate) struct UploadCommitPolicyTable {
    pub max_completed_cache: usize,
}

pub(crate) const UPLOAD_COMMIT_POLICY_TABLE: UploadCommitPolicyTable = UploadCommitPolicyTable {
    max_completed_cache: MAX_COMPLETED_UPLOAD_CACHE,
};

/// Cold slot of the upload commit circuit: the policy table plus the manager
/// handle that owns the completed-upload cache.
pub(crate) struct UploadCommitColdCtx<'a> {
    pub mgr: &'a TransferManager,
    pub policy: &'a UploadCommitPolicyTable,
}

fn chip_enforce_upload_population(
    cold: &UploadCommitColdCtx<'_>,
    candidate: (String, CompletedUpload),
) -> Result<AdmittedUploadCommit, String> {
    let mgr = cold.mgr;
    let (request_id, completed) = candidate;
    let chip = crate::config::ontology::transfer_chip().map_err(str::to_string)?;
    let mut map = mgr.completed_uploads.lock().unwrap();
    let mut order = mgr.completed_order.lock().unwrap();
    let already_present = map.contains_key(&request_id);
    while order.len() + usize::from(!already_present) > cold.policy.max_completed_cache {
        if let Some(old_id) = order.pop_front() {
            map.remove(&old_id);
        } else {
            break;
        }
    }
    let next_count = map.len() + usize::from(!already_present);
    chip.population
        .check_count(next_count)
        .map_err(str::to_string)?;
    Ok(AdmittedUploadCommit {
        request_id,
        completed,
    })
}

fn chip_store_completed_upload(
    cold: &UploadCommitColdCtx<'_>,
    admitted: AdmittedUploadCommit,
) -> Result<CommittedUploadReceipt, String> {
    let mgr = cold.mgr;
    let AdmittedUploadCommit {
        request_id,
        completed,
    } = admitted;
    let mut map = mgr.completed_uploads.lock().unwrap();
    let mut order = mgr.completed_order.lock().unwrap();
    if !map.contains_key(&request_id) {
        order.push_back(request_id.clone());
    }
    map.insert(request_id.clone(), completed);
    Ok(CommittedUploadReceipt {
        request_id,
        retained_count: map.len(),
    })
}

zterm_chips_stages!(
    commit_upload_pipeline<'a>, CompositeChip<UploadCommitColdCtx<'a>, (String, CompletedUpload), CommittedUploadReceipt>,
    pre {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
        },
    chain "daemon.transfer.commit_upload", "candidate", "committed",
    [
        ("enforce_population", "candidate", "admitted", Effect::Read, chip_enforce_upload_population),
        ("store_completed", "admitted", "committed", Effect::Write, chip_store_completed_upload),
    ],
);

pub(crate) fn commit_upload_inspection() -> pipeline_runtime::ontology::Inspection {
    commit_upload_pipeline().inspect()
}

impl TransferManager {
    pub fn new(zterm_dir: &Path) -> Arc<Self> {
        let uploads_dir = zterm_dir.join("uploads");
        let partial_dir = uploads_dir.join(".partial");
        let _ = fs::create_dir_all(&partial_dir);
        Arc::new(Self {
            paste_rules: PASTE_IMAGE_DECISION_SPEC,
            uploads_dir,
            partial_dir,
            active_ws_uploads: Mutex::new(HashMap::new()),
            completed_uploads: Mutex::new(HashMap::new()),
            completed_order: Mutex::new(VecDeque::new()),
            pending_attach: Mutex::new(HashMap::new()),
            chunk_locks: Mutex::new(HashMap::new()),
            last_chunk_gc_ms: AtomicU64::new(0),
            public_v1: OnceLock::new(),
        })
    }

    pub fn attach_public_v1(&self, rt: Arc<PublicV1Runtime>) {
        let _ = self.public_v1.set(rt);
    }

    pub fn is_transfer_message(msg_type: &str) -> bool {
        matches!(
            crate::config::ontology::resolve_ws_route(msg_type),
            Ok(Some(route)) if route.domain == crate::config::ontology::WsRouteDomain::Transfer
        )
    }

    fn record_completed_upload(&self, request_id: String, completed: CompletedUpload) {
        let _ = commit_upload_pipeline().run(
            &UploadCommitColdCtx {
                mgr: self,
                policy: &UPLOAD_COMMIT_POLICY_TABLE,
            },
            (request_id, completed),
        );
    }

    fn resolve_final_destination(&self, target_dir: &str, file_name: &str, mode: &str) -> PathBuf {
        self.resolve_final_destination_with_collision(target_dir, file_name, mode, false)
    }

    fn resolve_final_destination_with_collision(
        &self,
        target_dir: &str,
        file_name: &str,
        mode: &str,
        avoid_overwrite: bool,
    ) -> PathBuf {
        let safe_name = sanitize_single_name(file_name, "upload.bin");
        let (dir, candidate_name) = if mode == "downloads-reveal" {
            let downloads = dirs::download_dir()
                .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
                .unwrap_or_else(|| self.uploads_dir.clone());
            (downloads, safe_name)
        } else if target_dir.trim() == "zterm-paste-staging" || target_dir.trim().is_empty() {
            (self.uploads_dir.clone(), format!("{}-{safe_name}", now_ms()))
        } else {
            (expand_user_path(target_dir), safe_name)
        };
        let _ = fs::create_dir_all(&dir);
        if avoid_overwrite {
            resolve_collision_free_path(&dir, &candidate_name)
        } else {
            dir.join(candidate_name)
        }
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
        let cold = PastePipelineColdCtx {
            rules: self.paste_rules,
            pty,
            media,
            default_paste_shortcut: if cfg!(target_os = "macos") {
                "cmd+v"
            } else {
                "ctrl+v"
            },
            default_terminal_seq: "\x16",
        };
        let hot = PasteImageHotRequest {
            file_path,
            clipboard_only,
            paste_sequence,
            paste_target,
            session_name,
        };
        paste_image_pipeline().run(&cold, hot)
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

    pub(crate) async fn apply_attach_file_action(
        &self,
        file_path: &Path,
        paste_target: Option<&Value>,
        session_name: Option<&str>,
        pty: &Arc<PtyManager>,
        media: &Arc<MediaBridge>,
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
            let stream_id = classified.stream_id;
            let target_id = classified.target_id;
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
            return media
                .request_paste_with_receipt(&msg, &request_id, REMOTE_PASTE_RECEIPT_TIMEOUT)
                .await;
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
    use crate::skeleton::protocol::OutboundFrame;

    const PARTIAL: PasteDecisionSpecRow = PASTE_IMAGE_DECISION_SPEC[2];
    const REJECT_AS_MISSING_SESSION: PasteDecisionSpecRow = PasteDecisionSpecRow {
        op: "reject_missing_session",
        ..PARTIAL
    };
    const CONFLICT_POLICY: &[PasteDecisionSpecRow] = &[
        REJECT_AS_MISSING_SESSION,
        PasteDecisionSpecRow { op: "paste_remote_window", ..PARTIAL },
    ];

    #[tokio::test]
    async fn ws_paste_policy_changes_replies_and_rejects_conflicts_before_dispatch() {
        let tmp = std::env::temp_dir().join(format!("zterm-paste-policy-{}", uuid::Uuid::new_v4()));
        let mut tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().unwrap());
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| panic!("unexpected paste")));
        let (tx, mut rx) = mpsc::channel::<OutboundFrame>(8);
        let request = json!({
            "dataBase64": BASE64.encode(b"fakepng"),
            "pasteTarget": { "kind": "remote-window", "streamId": "rw" }
        });
        let mut send = |rules: &'static [PasteDecisionSpecRow]| -> Value {
            Arc::get_mut(&mut tm).unwrap().paste_rules = rules;
            let replies = tm.handle_ws_transfer_message(
                "t1", None, None, "paste-image", &request, &pty, &media, &tx,
            );
            let env: Value = serde_json::from_str(&replies[0].text).unwrap();
            env["payload"]["message"]["payload"].clone()
        };
        let default_reply = send(PASTE_IMAGE_DECISION_SPEC);
        let changed_reply = send(&[REJECT_AS_MISSING_SESSION]);
        let conflict = send(CONFLICT_POLICY);
        let missing = send(&[]);
        fs::remove_dir_all(tmp).unwrap();
        assert_eq!(default_reply["message"], "remote-window paste requires both streamId and targetId");
        assert_eq!(changed_reply["message"], "terminal paste requires an explicit target sessionName");
        assert_ne!(changed_reply["message"], default_reply["message"]);
        assert_eq!(conflict["code"], "paste_image_failed");
        assert_eq!(conflict["message"], "TABLE_RULE_AMBIGUOUS");
        assert_eq!(missing["message"], "TABLE_NO_MATCH");
        assert!(matches!(rx.try_recv(), Err(mpsc::error::TryRecvError::Empty)));
    }

    #[test]
    fn paste_decision_rejects_incomplete_targets_and_unavailable_media_before_side_effects() {
        let resolve_paste_image_decision = |facts| super::resolve_paste_image_decision(PASTE_IMAGE_DECISION_SPEC, facts);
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
                avoid_overwrite: None,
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

    const TEST_PNG_1X1: &[u8] = &[
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
        0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00,
        0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
        0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    #[cfg(target_os = "macos")]
    #[test]
    fn remote_window_paste_converts_jpeg_to_png_passes_png_through_and_rejects_invalid() {
        let tmp = std::env::temp_dir().join(format!("zterm-paste-png-conv-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().expect("pty"));
        let media = MediaBridge::new_for_test_duplex(Arc::new(|| Err("unused".to_string())));

        let png_path = tmp.join("native.png");
        fs::write(&png_path, TEST_PNG_1X1).unwrap();
        let jpg_path = tmp.join("photo.jpg");
        let status = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "jpeg"])
            .arg(&png_path)
            .arg("--out")
            .arg(&jpg_path)
            .status()
            .unwrap();
        assert!(status.success());

        let valid_target = json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "app-window:42:100",
            "pasteShortcut": "cmd+v",
        });

        let prepared_png = tm
            .prepare_paste_image_action(&png_path, false, None, Some(&valid_target), None, &pty, &media)
            .expect("valid PNG must pass through");
        match prepared_png {
            PreparedPasteImageAction::PasteToRemoteWindow { msg, .. } => {
                let decoded = BASE64
                    .decode(msg["payload"]["imagePngBase64"].as_str().unwrap())
                    .unwrap();
                assert_eq!(decoded, TEST_PNG_1X1);
            }
            other => panic!("unexpected prepared action: {other:?}"),
        }

        let prepared_jpg = tm
            .prepare_paste_image_action(&jpg_path, false, None, Some(&valid_target), None, &pty, &media)
            .expect("JPEG must convert to valid PNG");
        match prepared_jpg {
            PreparedPasteImageAction::PasteToRemoteWindow { msg, .. } => {
                let decoded = BASE64
                    .decode(msg["payload"]["imagePngBase64"].as_str().unwrap())
                    .unwrap();
                assert!(decoded.starts_with(&PNG_MAGIC), "decoded bytes must have PNG signature");
            }
            other => panic!("unexpected prepared action: {other:?}"),
        }

        let invalid_path = tmp.join("corrupt.jpg");
        fs::write(&invalid_path, b"not-a-real-image").unwrap();
        let err = tm
            .prepare_paste_image_action(&invalid_path, false, None, Some(&valid_target), None, &pty, &media)
            .expect_err("invalid bytes must fail explicitly");
        assert!(
            err.contains("PNG") || err.contains("sips"),
            "unexpected invalid image error: {err}"
        );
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
        fs::write(&img, TEST_PNG_1X1).unwrap();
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
                "dataBase64": BASE64.encode(TEST_PNG_1X1),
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
                "dataBase64": BASE64.encode(TEST_PNG_1X1),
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

    #[tokio::test]
    async fn remote_window_attach_file_pastes_escaped_path_via_media_bridge() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::{accept_async, tungstenite::Message};
        let tmp = std::env::temp_dir().join(format!("zterm-attach-path-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let file = tmp.join("hello world.txt");
        fs::write(&file, b"hi").unwrap();
        let tm = TransferManager::new(&tmp);
        let pty = Arc::new(PtyManager::new().unwrap());
        let received_text = Arc::new(Mutex::new(None::<String>));
        let received_text_clone = Arc::clone(&received_text);
        let media = MediaBridge::new_for_test_duplex(Arc::new(move || {
            let received = Arc::clone(&received_text_clone);
            let (client_io, server_io) = tokio::io::duplex(65536);
            tokio::spawn(async move {
                let mut ws = accept_async(server_io).await.unwrap();
                let Some(Ok(Message::Text(raw))) = ws.next().await else { return };
                let req: Value = serde_json::from_str(&raw).unwrap();
                assert_eq!(req["type"], "remote-clipboard-paste");
                assert_eq!(req["payload"]["streamId"], "rw-1");
                assert_eq!(req["payload"]["targetId"], "app-window:1:2");
                *received.lock().unwrap() = req["payload"]["text"].as_str().map(str::to_string);
                let req_id = req["payload"]["requestId"].as_str().unwrap().to_string();
                let _ = ws.send(Message::Text(json!({
                    "type": "remote-clipboard-paste-result",
                    "payload": { "requestId": req_id, "ok": true }
                }).to_string())).await;
            });
            Ok(client_io)
        }));
        let target = json!({
            "kind": "remote-window",
            "streamId": "rw-1",
            "targetId": "app-window:1:2",
        });
        tm.apply_attach_file_action(&file, Some(&target), None, &pty, &media)
            .await
            .expect("attach-file remote-window path paste must succeed");
        let pasted = received_text.lock().unwrap().clone().expect("must send text");
        assert!(pasted.contains("hello world.txt"), "got: {pasted}");
        assert!(pasted.ends_with(' '), "got: {pasted}");
        assert!(pasted.starts_with('\''), "spaces must be shell-escaped, got: {pasted}");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn normalizes_jpeg_stored_as_bin_ignoring_png_mime_hint() {
        let tmp = std::env::temp_dir().join(format!("zterm-bin-jpg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let src_png = tmp.join("src.png");
        let bin_jpg = tmp.join("paste-image-123.bin");
        fs::write(&src_png, TEST_PNG_1X1).unwrap();
        let sips = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "jpeg"])
            .arg(&src_png)
            .arg("--out")
            .arg(&bin_jpg)
            .status()
            .unwrap();
        assert!(sips.success());
        let raw_bin = fs::read(&bin_jpg).unwrap();
        assert!(raw_bin.starts_with(&[0xFF, 0xD8, 0xFF]));

        let normalized = read_image_as_png_bytes(&bin_jpg).unwrap();
        assert!(normalized.starts_with(&PNG_MAGIC));
        let _ = fs::remove_dir_all(&tmp);
    }
}
