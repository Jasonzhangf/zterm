// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
mod helpers;
mod http;
mod paste_policy;
mod ws;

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

use zterm_chip_wrapper::zterm_chips_typed;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use helpers::*;
use pipeline_runtime::ontology::CompositeChip;
use crate::operators::media_bridge::MediaBridge;
use crate::operators::pty::PtyManager;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

pub struct TransferManager {
    paste_rules: &'static [PasteDecisionSpecRow],
    uploads_dir: PathBuf,
    partial_dir: PathBuf,
    active_ws_uploads: Mutex<HashMap<String, WsUploadSession>>,
    completed_uploads: Mutex<HashMap<String, CompletedUpload>>,
    completed_order: Mutex<VecDeque<String>>,
    pending_attach: Mutex<HashMap<String, PendingBinaryAttach>>,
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

fn chip_prepare_paste<'a>(
    cold: &PastePipelineColdCtx<'a>,
    state: DecidedPaste<'a>,
) -> Result<PreparedPasteImageAction, String> {
    let prepared = match state.action {
        PasteImageApprovedAction::CopyClipboardOnly => PreparedPasteImageAction::CopyClipboardOnly,
        PasteImageApprovedAction::PasteToRemoteWindow => {
            let bytes = read_image_as_png_bytes(state.req.file_path)?;
            let paste_shortcut = state
                .classified
                .paste_shortcut
                .unwrap_or(cold.default_paste_shortcut);
            let request_id = format!("paste-{}", uuid::Uuid::new_v4());
            let msg = json!({
                "type": "remote-clipboard-paste",
                "payload": {
                    "requestId": request_id,
                    "streamId": state.classified.stream_id,
                    "targetId": state.classified.target_id,
                    "pasteShortcut": paste_shortcut,
                    "imagePngBase64": BASE64.encode(&bytes),
                }
            });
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

zterm_chips_typed!(
    paste_image_pipeline<'a>,
    CompositeChip<PastePipelineColdCtx<'a>, PasteImageHotRequest<'a>, PreparedPasteImageAction>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
    StaticChain::bind_chips(
        "daemon.transfer.paste_image",
        "request",
        "prepared_action",
        [
            Chip::new(
                "classify_request",
                "request",
                "classified",
                Effect::Read,
                chip_classify_paste,
            ),
            Chip::new(
                "decide_policy",
                "classified",
                "decided",
                Effect::Pure,
                chip_decide_paste,
            ),
            Chip::new(
                "prepare_action",
                "decided",
                "prepared_action",
                Effect::Read,
                chip_prepare_paste,
            ),
        ],
    )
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

zterm_chips_typed!(
    commit_upload_pipeline<'a>,
    CompositeChip<UploadCommitColdCtx<'a>, (String, CompletedUpload), CommittedUploadReceipt>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
    StaticChain::bind_chips(
        "daemon.transfer.commit_upload",
        "candidate",
        "committed",
        [
            Chip::new(
                "enforce_population",
                "candidate",
                "admitted",
                Effect::Read,
                chip_enforce_upload_population,
            ),
            Chip::new(
                "store_completed",
                "admitted",
                "committed",
                Effect::Write,
                chip_store_completed_upload,
            ),
        ],
    )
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
        })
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
#[path = "mod_tests_test.rs"]
mod tests;
