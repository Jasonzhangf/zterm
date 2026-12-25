// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
use zterm_chip_wrapper::zterm_chips_typed;
use pipeline_runtime::ontology::CompositeChip;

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

// @table:decisions id=daemon_lite.ws_transfer_route_rules object=WsTransferPolicy module=daemon_lite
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


// @table:decisions id=daemon_lite.upload_finalize_mode_rules object=WsTransferPolicy module=daemon_lite
pub const UPLOAD_FINALIZE_MODE_RULES: &[(bool, &'static str)] = &[
    (true, "paste-image"),
    (false, "upload-file"),
];

#[derive(Debug, Clone, Copy)]
pub struct AttachDestModeRule {
    pub target_kind: Option<&'static str>,
    pub mode: &'static str,
}

// @table:decisions id=daemon_lite.attach_dest_mode_rules object=WsTransferPolicy module=daemon_lite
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

// @table:decisions id=daemon_lite.ws_upload_resume_rules object=WsTransferPolicy module=daemon_lite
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

// @table:decisions id=daemon_lite.download_proof_check_rules object=WsTransferPolicy module=daemon_lite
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

// @table:decisions id=daemon_lite.dir_entry_kind_rules object=WsTransferPolicy module=daemon_lite
pub const DIR_ENTRY_KIND_RULES: &[DirEntryKindRule] = &[
    DirEntryKindRule { is_symlink: Some(true), is_dir: None, kind: "symlink" },
    DirEntryKindRule { is_symlink: Some(false), is_dir: Some(true), kind: "directory" },
    DirEntryKindRule { is_symlink: Some(false), is_dir: Some(false), kind: "file" },
];

#[derive(Debug, Clone, Copy)]
pub struct WsTransferPolicyTable {
    pub paste_staging_dir: &'static str,
    pub route_rules: &'static [WsTransferRouteRule],
    pub finalize_mode_rules: &'static [(bool, &'static str)],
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
    let upload_end_mode = {
        let is_staging = classified.target_dir == cold.paste_staging_dir;
        table_engine::decide(
            cold.finalize_mode_rules,
            table_engine::Mode::Unique,
            |r| r.0 == is_staging,
            |r| Ok(r.1),
        )
        .map_err(str::to_string)?[0]
    };
    let paste_mode = "paste-image";
    let attach_mode = resolve_attach_dest_mode(cold, classified.paste_target_kind);
    let dest_mode = pipeline_runtime::operators::mux::mux2(
        classified.op == WsTransferOp::PasteImage || classified.op == WsTransferOp::PasteImageFromUpload,
        paste_mode,
        "",
    );
    let dest_mode = pipeline_runtime::operators::mux::mux2(
        classified.op == WsTransferOp::AttachFileStart,
        attach_mode,
        dest_mode,
    );
    let dest_mode = pipeline_runtime::operators::mux::mux2(
        classified.op == WsTransferOp::FileUploadEnd,
        upload_end_mode,
        dest_mode,
    );
    Ok(WsTransferDispatchPlan {
        op: classified.op,
        bulk_reply: classified.bulk_reply,
        dest_mode,
    })
}

zterm_chips_typed!(
    pub ws_transfer_dispatch_pipeline<'a>,
    CompositeChip<WsTransferPolicyTable, WsTransferDispatchInput<'a>, WsTransferDispatchPlan>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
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
);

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

zterm_chips_typed!(
    pub download_admission_pipeline<'a>,
    CompositeChip<WsTransferPolicyTable, DownloadAdmissionInput<'a>, DownloadAdmissionPlan>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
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
);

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
        |r| r.0 == is_staging,
        |r| Ok(r.1),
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
