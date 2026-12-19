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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsTransferOp {
    FileList,
    FileCreateDir,
    FileUploadStart,
    FileUploadChunk,
    FileUploadEnd,
    PasteImageFromUpload,
    PasteImage,
    AttachFileStart,
    FileDownloadRequest,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
pub struct WsTransferRouteRule {
    pub wire_type: &'static str,
    pub op: WsTransferOp,
    pub bulk_reply: bool,
}

// @table:decisions object=WsTransferPolicy module=daemon_lite
pub const WS_TRANSFER_ROUTE_RULES: &[WsTransferRouteRule] = &[
    WsTransferRouteRule { wire_type: "file-list-request", op: WsTransferOp::FileList, bulk_reply: false },
    WsTransferRouteRule { wire_type: "file-create-directory-request", op: WsTransferOp::FileCreateDir, bulk_reply: false },
    WsTransferRouteRule { wire_type: "file-upload-start", op: WsTransferOp::FileUploadStart, bulk_reply: false },
    WsTransferRouteRule { wire_type: "file-upload-chunk", op: WsTransferOp::FileUploadChunk, bulk_reply: false },
    WsTransferRouteRule { wire_type: "file-upload-end", op: WsTransferOp::FileUploadEnd, bulk_reply: false },
    WsTransferRouteRule { wire_type: "paste-image-from-upload", op: WsTransferOp::PasteImageFromUpload, bulk_reply: false },
    WsTransferRouteRule { wire_type: "paste-image", op: WsTransferOp::PasteImage, bulk_reply: false },
    WsTransferRouteRule { wire_type: "attach-file-start", op: WsTransferOp::AttachFileStart, bulk_reply: false },
    WsTransferRouteRule { wire_type: "file-download-request", op: WsTransferOp::FileDownloadRequest, bulk_reply: true },
];

#[derive(Debug, Clone, Copy)]
pub struct UploadFinalizeModeRule {
    pub is_paste_staging: bool,
    pub mode: &'static str,
}

// @table:decisions object=WsTransferPolicy module=daemon_lite
pub const UPLOAD_FINALIZE_MODE_RULES: &[UploadFinalizeModeRule] = &[
    UploadFinalizeModeRule { is_paste_staging: true, mode: "paste-image" },
    UploadFinalizeModeRule { is_paste_staging: false, mode: "upload-file" },
];

#[derive(Debug, Clone, Copy)]
pub struct AttachDestModeRule {
    pub target_kind: Option<&'static str>,
    pub mode: &'static str,
}

// @table:decisions object=WsTransferPolicy module=daemon_lite
pub const ATTACH_DEST_MODE_RULES: &[AttachDestModeRule] = &[
    AttachDestModeRule { target_kind: Some("downloads-reveal"), mode: "downloads-reveal" },
    AttachDestModeRule { target_kind: None, mode: "attach-file" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadStartAction {
    TruncateAndStart,
    ResumeQuiet,
    ResumeWithProgress,
}

#[derive(Debug, Clone, Copy)]
pub struct WsUploadResumeRule {
    pub resume_or_part_exists: bool,
    pub has_resumed_chunks: bool,
    pub action: UploadStartAction,
}

// @table:decisions object=WsTransferPolicy module=daemon_lite
pub const WS_UPLOAD_RESUME_RULES: &[WsUploadResumeRule] = &[
    WsUploadResumeRule { resume_or_part_exists: false, has_resumed_chunks: false, action: UploadStartAction::TruncateAndStart },
    WsUploadResumeRule { resume_or_part_exists: true, has_resumed_chunks: false, action: UploadStartAction::ResumeQuiet },
    WsUploadResumeRule { resume_or_part_exists: true, has_resumed_chunks: true, action: UploadStartAction::ResumeWithProgress },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DownloadProofAction {
    DirectSeek,
    VerifyPrefixHash,
    RejectInvalidIndex,
    RejectInvalidProof,
    RejectFileChanged,
}

#[derive(Debug, Clone, Copy)]
pub struct DownloadProofCheckRule {
    pub has_proof: Option<bool>,
    pub start_chunk_in_bounds: Option<bool>,
    pub proof_format_valid: Option<bool>,
    pub size_matches_expected: Option<bool>,
    pub action: DownloadProofAction,
    pub error_message: &'static str,
}

// @table:decisions object=WsTransferPolicy module=daemon_lite
pub const DOWNLOAD_PROOF_CHECK_RULES: &[DownloadProofCheckRule] = &[
    DownloadProofCheckRule {
        has_proof: Some(false),
        start_chunk_in_bounds: None,
        proof_format_valid: None,
        size_matches_expected: None,
        action: DownloadProofAction::DirectSeek,
        error_message: "",
    },
    DownloadProofCheckRule {
        has_proof: Some(true),
        start_chunk_in_bounds: Some(false),
        proof_format_valid: None,
        size_matches_expected: None,
        action: DownloadProofAction::RejectInvalidIndex,
        error_message: "Invalid download resume index",
    },
    DownloadProofCheckRule {
        has_proof: Some(true),
        start_chunk_in_bounds: Some(true),
        proof_format_valid: Some(false),
        size_matches_expected: None,
        action: DownloadProofAction::RejectInvalidProof,
        error_message: "Invalid download prefix proof",
    },
    DownloadProofCheckRule {
        has_proof: Some(true),
        start_chunk_in_bounds: Some(true),
        proof_format_valid: Some(true),
        size_matches_expected: Some(false),
        action: DownloadProofAction::RejectFileChanged,
        error_message: "File changed since download began",
    },
    DownloadProofCheckRule {
        has_proof: Some(true),
        start_chunk_in_bounds: Some(true),
        proof_format_valid: Some(true),
        size_matches_expected: Some(true),
        action: DownloadProofAction::VerifyPrefixHash,
        error_message: "",
    },
];

#[derive(Debug, Clone, Copy)]
pub struct DirEntryKindRule {
    pub is_symlink: Option<bool>,
    pub is_dir: Option<bool>,
    pub kind: &'static str,
}

// @table:decisions object=WsTransferPolicy module=daemon_lite
pub const DIR_ENTRY_KIND_RULES: &[DirEntryKindRule] = &[
    DirEntryKindRule { is_symlink: Some(true), is_dir: None, kind: "symlink" },
    DirEntryKindRule { is_symlink: Some(false), is_dir: Some(true), kind: "directory" },
    DirEntryKindRule { is_symlink: Some(false), is_dir: Some(false), kind: "file" },
];

#[derive(Debug, Clone, Copy)]
pub struct WsTransferPolicyTable {
    pub paste_staging_dir: &'static str,
    pub route_rules: &'static [WsTransferRouteRule],
    pub finalize_mode_rules: &'static [UploadFinalizeModeRule],
    pub attach_mode_rules: &'static [AttachDestModeRule],
    pub download_proof_rules: &'static [DownloadProofCheckRule],
}

pub const DEFAULT_WS_TRANSFER_POLICY: WsTransferPolicyTable = WsTransferPolicyTable {
    paste_staging_dir: "zterm-paste-staging",
    route_rules: WS_TRANSFER_ROUTE_RULES,
    finalize_mode_rules: UPLOAD_FINALIZE_MODE_RULES,
    attach_mode_rules: ATTACH_DEST_MODE_RULES,
    download_proof_rules: DOWNLOAD_PROOF_CHECK_RULES,
};

#[derive(Debug, Clone, Copy)]
pub struct WsTransferDispatchInput<'a> {
    pub wire_type: &'a str,
    pub target_dir: &'a str,
    pub paste_target_kind: Option<&'a str>,
}

#[derive(Debug, Clone, Copy)]
pub struct ClassifiedTransferOp<'a> {
    pub op: WsTransferOp,
    pub bulk_reply: bool,
    pub target_dir: &'a str,
    pub paste_target_kind: Option<&'a str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WsTransferDispatchPlan {
    pub op: WsTransferOp,
    pub bulk_reply: bool,
    pub dest_mode: &'static str,
}

fn chip_classify_ws_transfer_op<'a>(
    cold: &WsTransferPolicyTable,
    input: WsTransferDispatchInput<'a>,
) -> Result<ClassifiedTransferOp<'a>, String> {
    let matched = table_engine::find_rule(cold.route_rules, |r| r.wire_type == input.wire_type)
        .map_err(str::to_string)?;
    Ok(ClassifiedTransferOp {
        op: matched.map_or(WsTransferOp::Unknown, |r| r.op),
        bulk_reply: matched.is_some_and(|r| r.bulk_reply),
        target_dir: input.target_dir,
        paste_target_kind: input.paste_target_kind,
    })
}

fn chip_plan_ws_transfer_mode(
    cold: &WsTransferPolicyTable,
    classified: ClassifiedTransferOp<'_>,
) -> Result<WsTransferDispatchPlan, String> {
    let dest_mode = match classified.op {
        WsTransferOp::FileUploadEnd => {
            let is_staging = classified.target_dir == cold.paste_staging_dir;
            table_engine::decide(
                cold.finalize_mode_rules,
                table_engine::Mode::Unique,
                |r| r.is_paste_staging == is_staging,
                |r| Ok(r.mode),
            )
            .map_err(str::to_string)?[0]
        }
        WsTransferOp::AttachFileStart => resolve_attach_dest_mode(cold, classified.paste_target_kind),
        WsTransferOp::PasteImage | WsTransferOp::PasteImageFromUpload => "paste-image",
        _ => "",
    };
    Ok(WsTransferDispatchPlan {
        op: classified.op,
        bulk_reply: classified.bulk_reply,
        dest_mode,
    })
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn ws_transfer_dispatch_pipeline<'a>(
) -> impl CompositeChip<WsTransferPolicyTable, WsTransferDispatchInput<'a>, WsTransferDispatchPlan> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.transfer.ws_dispatch",
        "transfer_request",
        "transfer_plan",
        [
            Chip::new(
                "classify_ws_transfer_op",
                "transfer_request",
                "classified_op",
                Effect::Pure,
                chip_classify_ws_transfer_op,
            ),
            Chip::new(
                "plan_ws_transfer_mode",
                "classified_op",
                "transfer_plan",
                Effect::Pure,
                chip_plan_ws_transfer_mode,
            ),
        ],
    )
}

pub(crate) fn ws_dispatch_inspection() -> pipeline_runtime::ontology::Inspection {
    ws_transfer_dispatch_pipeline().inspect()
}

#[derive(Debug, Clone, Copy)]
pub struct DownloadAdmissionInput<'a> {
    pub proof_str: Option<&'a str>,
    pub start_chunk: u64,
    pub total_chunks: u64,
    pub expected_total: Option<u64>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Copy)]
pub struct DownloadProofFacts {
    pub has_proof: bool,
    pub start_chunk_in_bounds: bool,
    pub proof_format_valid: bool,
    pub size_matches_expected: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadAdmissionPlan {
    pub action: DownloadProofAction,
    pub error_message: &'static str,
}

fn chip_validate_download_proof_format(
    _cold: &WsTransferPolicyTable,
    input: DownloadAdmissionInput<'_>,
) -> Result<DownloadProofFacts, String> {
    let has_proof = input.proof_str.is_some();
    let proof_format_valid = input.proof_str.is_some_and(|expected| {
        expected.len() == 64
            && expected
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    });
    let start_chunk_in_bounds = input.start_chunk <= input.total_chunks;
    let size_matches_expected =
        input.start_chunk == 0 || input.expected_total.is_none_or(|b| b == input.total_bytes);
    Ok(DownloadProofFacts {
        has_proof,
        start_chunk_in_bounds,
        proof_format_valid,
        size_matches_expected,
    })
}

fn chip_decide_download_admission(
    cold: &WsTransferPolicyTable,
    facts: DownloadProofFacts,
) -> Result<DownloadAdmissionPlan, String> {
    let rule = table_engine::decide(
        cold.download_proof_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.has_proof.is_none_or(|v| v == facts.has_proof)
                && r.start_chunk_in_bounds.is_none_or(|v| v == facts.start_chunk_in_bounds)
                && r.proof_format_valid.is_none_or(|v| v == facts.proof_format_valid)
                && r.size_matches_expected.is_none_or(|v| v == facts.size_matches_expected)
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?[0];
    Ok(DownloadAdmissionPlan {
        action: rule.action,
        error_message: rule.error_message,
    })
}

#[appsdk_chip_compiler::compile_chips(typed)]
pub fn download_admission_pipeline<'a>(
) -> impl CompositeChip<WsTransferPolicyTable, DownloadAdmissionInput<'a>, DownloadAdmissionPlan> {
    use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    StaticChain::bind_chips(
        "daemon.transfer.download_admission",
        "download_facts",
        "download_plan",
        [
            Chip::new(
                "validate_download_proof_format",
                "download_facts",
                "proof_facts",
                Effect::Pure,
                chip_validate_download_proof_format,
            ),
            Chip::new(
                "decide_download_admission",
                "proof_facts",
                "download_plan",
                Effect::Pure,
                chip_decide_download_admission,
            ),
        ],
    )
}

pub(crate) fn download_admission_inspection() -> pipeline_runtime::ontology::Inspection {
    download_admission_pipeline().inspect()
}

pub fn resolve_attach_dest_mode(
    policy: &WsTransferPolicyTable,
    target_kind: Option<&str>,
) -> &'static str {
    table_engine::decide(
        policy.attach_mode_rules,
        table_engine::Mode::Ordered,
        |r| r.target_kind.is_none_or(|k| Some(k) == target_kind),
        |r| Ok(r.mode),
    )
    .map(|p| p[0])
    .unwrap_or("attach-file")
}

pub fn resolve_upload_finalize_mode(target_dir: &str) -> &'static str {
    let is_staging = target_dir == DEFAULT_WS_TRANSFER_POLICY.paste_staging_dir;
    table_engine::decide(
        UPLOAD_FINALIZE_MODE_RULES,
        table_engine::Mode::Unique,
        |r| r.is_paste_staging == is_staging,
        |r| Ok(r.mode),
    )
    .map(|p| p[0])
    .unwrap_or("upload-file")
}

pub fn resolve_upload_start_action(
    resume_or_part_exists: bool,
    has_resumed_chunks: bool,
) -> UploadStartAction {
    table_engine::decide(
        WS_UPLOAD_RESUME_RULES,
        table_engine::Mode::Unique,
        |r| {
            r.resume_or_part_exists == resume_or_part_exists
                && r.has_resumed_chunks == has_resumed_chunks
        },
        |r| Ok(r.action),
    )
    .map(|p| p[0])
    .unwrap_or(UploadStartAction::TruncateAndStart)
}

pub fn classify_dir_entry_kind(is_symlink: bool, is_dir: bool) -> &'static str {
    table_engine::decide(
        DIR_ENTRY_KIND_RULES,
        table_engine::Mode::Ordered,
        |r| {
            r.is_symlink.is_none_or(|v| v == is_symlink)
                && r.is_dir.is_none_or(|v| v == is_dir)
        },
        |r| Ok(r.kind),
    )
    .map(|p| p[0])
    .unwrap_or("file")
}

impl TransferManager {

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
                let paste_target = payload.get("pasteTarget").cloned();
                let key = format!("{}:{}", transport_id, channel_id.unwrap_or("target"));

                if byte_length == 0 {
                    let mode = dispatch_plan.dest_mode;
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

            WsTransferOp::Unknown => vec![],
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

        let mode = resolve_attach_dest_mode(
            &DEFAULT_WS_TRANSFER_POLICY,
            done.paste_target
                .as_ref()
                .and_then(|t| t.get("kind"))
                .and_then(|v| v.as_str()),
        );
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

        let cid = (!done.channel_id.is_empty()).then_some(done.channel_id.as_str());
        vec![wrap_mux_frame(cid, false, msg)]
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
}

