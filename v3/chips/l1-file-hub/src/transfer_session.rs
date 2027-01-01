// @chip:circuit-pure
//! Pure FileTransferSessionRuntime admission & integrity policies mirroring
//! `file-transfer-session-chips.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};
use crate::quick_transfer::eval_unique_flag_code;

pub const TRANSFER_SESSION_CHIP_ID: &str = "l1.file_hub.transfer_session";

pub const TEXT_PREVIEW_MAX_BYTES: usize = 512 * 1024;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileDownloadStartAdmissionAction {
    RejectDisposed = 0,
    RejectGenerationChanged = 1,
    RejectScopeChanged = 2,
    StartBinaryFastPath = 3,
    StartChunkedWsDownload = 4,
}

// Facts: [disposed, generation_mismatch, scope_mismatch, can_use_binary_fast_path]
// @table:decisions id=zterm_v3_l1_file_hub.download_start_admission hit=unique
pub const FILE_DOWNLOAD_START_ADMISSION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: FileDownloadStartAdmissionAction::RejectDisposed as u16 },
    FlagRow { when: [NOT, IS, ANY, ANY], out: FileDownloadStartAdmissionAction::RejectGenerationChanged as u16 },
    FlagRow { when: [NOT, NOT, IS, ANY], out: FileDownloadStartAdmissionAction::RejectScopeChanged as u16 },
    FlagRow { when: [NOT, NOT, NOT, IS], out: FileDownloadStartAdmissionAction::StartBinaryFastPath as u16 },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: FileDownloadStartAdmissionAction::StartChunkedWsDownload as u16 },
];

const START_ADMISSION_DECODE: &[(u16, FileDownloadStartAdmissionAction)] = &[
    (FileDownloadStartAdmissionAction::RejectDisposed as u16, FileDownloadStartAdmissionAction::RejectDisposed),
    (FileDownloadStartAdmissionAction::RejectGenerationChanged as u16, FileDownloadStartAdmissionAction::RejectGenerationChanged),
    (FileDownloadStartAdmissionAction::RejectScopeChanged as u16, FileDownloadStartAdmissionAction::RejectScopeChanged),
    (FileDownloadStartAdmissionAction::StartBinaryFastPath as u16, FileDownloadStartAdmissionAction::StartBinaryFastPath),
    (FileDownloadStartAdmissionAction::StartChunkedWsDownload as u16, FileDownloadStartAdmissionAction::StartChunkedWsDownload),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FilePreviewChunkAdmissionAction {
    FailInvalidBounds = 0,
    FailConflictingCount = 1,
    FailDecodeError = 2,
    FailExceedsLimit = 3,
    AcceptPreviewChunk = 4,
}

// Facts: [bounds_valid, count_consistent, decode_valid, within_byte_budget]
// @table:decisions id=zterm_v3_l1_file_hub.preview_chunk_admission hit=unique
pub const FILE_PREVIEW_CHUNK_ADMISSION_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: FilePreviewChunkAdmissionAction::FailInvalidBounds as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY], out: FilePreviewChunkAdmissionAction::FailConflictingCount as u16 },
    FlagRow { when: [IS, IS, NOT, ANY], out: FilePreviewChunkAdmissionAction::FailDecodeError as u16 },
    FlagRow { when: [IS, IS, IS, NOT], out: FilePreviewChunkAdmissionAction::FailExceedsLimit as u16 },
    FlagRow { when: [IS, IS, IS, IS], out: FilePreviewChunkAdmissionAction::AcceptPreviewChunk as u16 },
];

const PREVIEW_CHUNK_DECODE: &[(u16, FilePreviewChunkAdmissionAction)] = &[
    (FilePreviewChunkAdmissionAction::FailInvalidBounds as u16, FilePreviewChunkAdmissionAction::FailInvalidBounds),
    (FilePreviewChunkAdmissionAction::FailConflictingCount as u16, FilePreviewChunkAdmissionAction::FailConflictingCount),
    (FilePreviewChunkAdmissionAction::FailDecodeError as u16, FilePreviewChunkAdmissionAction::FailDecodeError),
    (FilePreviewChunkAdmissionAction::FailExceedsLimit as u16, FilePreviewChunkAdmissionAction::FailExceedsLimit),
    (FilePreviewChunkAdmissionAction::AcceptPreviewChunk as u16, FilePreviewChunkAdmissionAction::AcceptPreviewChunk),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileDownloadChunkAdmissionAction {
    RejectInactive = 0,
    RejectInvalidBounds = 1,
    RejectConflictingCount = 2,
    DedupIdentical = 3,
    RejectConflictingDuplicate = 4,
    RejectDecodeError = 5,
    AcceptDownloadChunk = 6,
}

// Facts: [has_active_assembly, bounds_valid, count_consistent, is_duplicate_chunk, duplicate_matches, decode_valid]
// @table:decisions id=zterm_v3_l1_file_hub.download_chunk_admission hit=unique
pub const FILE_DOWNLOAD_CHUNK_ADMISSION_ROWS: &[FlagRow<u16, 6>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY, ANY, ANY], out: FileDownloadChunkAdmissionAction::RejectInactive as u16 },
    FlagRow { when: [IS, NOT, ANY, ANY, ANY, ANY], out: FileDownloadChunkAdmissionAction::RejectInvalidBounds as u16 },
    FlagRow { when: [IS, IS, NOT, ANY, ANY, ANY], out: FileDownloadChunkAdmissionAction::RejectConflictingCount as u16 },
    FlagRow { when: [IS, IS, IS, IS, IS, ANY], out: FileDownloadChunkAdmissionAction::DedupIdentical as u16 },
    FlagRow { when: [IS, IS, IS, IS, NOT, ANY], out: FileDownloadChunkAdmissionAction::RejectConflictingDuplicate as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY, NOT], out: FileDownloadChunkAdmissionAction::RejectDecodeError as u16 },
    FlagRow { when: [IS, IS, IS, NOT, ANY, IS], out: FileDownloadChunkAdmissionAction::AcceptDownloadChunk as u16 },
];

const DOWNLOAD_CHUNK_DECODE: &[(u16, FileDownloadChunkAdmissionAction)] = &[
    (FileDownloadChunkAdmissionAction::RejectInactive as u16, FileDownloadChunkAdmissionAction::RejectInactive),
    (FileDownloadChunkAdmissionAction::RejectInvalidBounds as u16, FileDownloadChunkAdmissionAction::RejectInvalidBounds),
    (FileDownloadChunkAdmissionAction::RejectConflictingCount as u16, FileDownloadChunkAdmissionAction::RejectConflictingCount),
    (FileDownloadChunkAdmissionAction::DedupIdentical as u16, FileDownloadChunkAdmissionAction::DedupIdentical),
    (FileDownloadChunkAdmissionAction::RejectConflictingDuplicate as u16, FileDownloadChunkAdmissionAction::RejectConflictingDuplicate),
    (FileDownloadChunkAdmissionAction::RejectDecodeError as u16, FileDownloadChunkAdmissionAction::RejectDecodeError),
    (FileDownloadChunkAdmissionAction::AcceptDownloadChunk as u16, FileDownloadChunkAdmissionAction::AcceptDownloadChunk),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileDownloadCompletionOutcome {
    FailMissingChunks = 0,
    FailSourceSizeChanged = 1,
    FailPayloadSizeMismatch = 2,
    IntegrityOk = 3,
}

// Facts: [missing_chunks, source_size_changed, payload_size_mismatch]
// @table:decisions id=zterm_v3_l1_file_hub.download_completion_policy hit=unique
pub const FILE_DOWNLOAD_COMPLETION_POLICY_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, ANY, ANY], out: FileDownloadCompletionOutcome::FailMissingChunks as u16 },
    FlagRow { when: [NOT, IS, ANY], out: FileDownloadCompletionOutcome::FailSourceSizeChanged as u16 },
    FlagRow { when: [NOT, NOT, IS], out: FileDownloadCompletionOutcome::FailPayloadSizeMismatch as u16 },
    FlagRow { when: [NOT, NOT, NOT], out: FileDownloadCompletionOutcome::IntegrityOk as u16 },
];

const COMPLETION_DECODE: &[(u16, FileDownloadCompletionOutcome)] = &[
    (FileDownloadCompletionOutcome::FailMissingChunks as u16, FileDownloadCompletionOutcome::FailMissingChunks),
    (FileDownloadCompletionOutcome::FailSourceSizeChanged as u16, FileDownloadCompletionOutcome::FailSourceSizeChanged),
    (FileDownloadCompletionOutcome::FailPayloadSizeMismatch as u16, FileDownloadCompletionOutcome::FailPayloadSizeMismatch),
    (FileDownloadCompletionOutcome::IntegrityOk as u16, FileDownloadCompletionOutcome::IntegrityOk),
];

#[derive(Debug, Clone, Copy)]
pub struct TransferSessionPolicy<'a> {
    pub start_rows: &'a [FlagRow<u16, 4>],
    pub preview_chunk_rows: &'a [FlagRow<u16, 4>],
    pub download_chunk_rows: &'a [FlagRow<u16, 6>],
    pub completion_rows: &'a [FlagRow<u16, 3>],
    pub max_preview_bytes: usize,
}

pub const DEFAULT_TRANSFER_SESSION_POLICY: TransferSessionPolicy<'static> = TransferSessionPolicy {
    start_rows: FILE_DOWNLOAD_START_ADMISSION_ROWS,
    preview_chunk_rows: FILE_PREVIEW_CHUNK_ADMISSION_ROWS,
    download_chunk_rows: FILE_DOWNLOAD_CHUNK_ADMISSION_ROWS,
    completion_rows: FILE_DOWNLOAD_COMPLETION_POLICY_ROWS,
    max_preview_bytes: TEXT_PREVIEW_MAX_BYTES,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadStartAdmissionIn<'a> {
    pub disposed: bool,
    pub probe_generation: Option<u64>,
    pub open_download_generation: u64,
    pub intent_scope_id: &'a str,
    pub session_scope_id: &'a str,
    pub has_resolved_destination: bool,
    pub binary_download_enabled: bool,
    pub has_fetch_binary_file: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadStartAdmissionOut {
    pub action: FileDownloadStartAdmissionAction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PreviewChunkAdmissionIn<'a> {
    pub chunk_index: i64,
    pub total_chunks: i64,
    pub data_base64: &'a str,
    pub expected_chunks: Option<i64>,
    pub previous_chunk_bytes: usize,
    pub current_received_bytes: usize,
    pub max_preview_bytes: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewChunkAdmissionOut {
    pub action: FilePreviewChunkAdmissionAction,
    pub chunk_byte_length: usize,
    pub next_received_bytes: usize,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadChunkAdmissionIn<'a> {
    pub has_active_assembly: bool,
    pub chunk_index: i64,
    pub total_chunks: i64,
    pub data_base64: &'a str,
    pub expected_chunks: Option<i64>,
    pub existing_chunk_data: Option<&'a str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadChunkAdmissionOut {
    pub action: FileDownloadChunkAdmissionAction,
    pub chunk_byte_length: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadCompletionPolicyIn {
    pub expected_chunks: Option<i64>,
    pub has_missing_chunk_slot: bool,
    pub tracked_total_bytes: u64,
    pub tracked_received_bytes: u64,
    pub reported_total_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadCompletionPolicyOut {
    pub outcome: FileDownloadCompletionOutcome,
    pub error_message: Option<String>,
}

const _: () = assert!(core::mem::size_of::<DownloadStartAdmissionIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<DownloadStartAdmissionOut>() <= 128);
const _: () = assert!(core::mem::size_of::<PreviewChunkAdmissionIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<PreviewChunkAdmissionOut>() <= 128);
const _: () = assert!(core::mem::size_of::<DownloadChunkAdmissionIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<DownloadChunkAdmissionOut>() <= 128);
const _: () = assert!(core::mem::size_of::<DownloadCompletionPolicyIn>() <= 128);
const _: () = assert!(core::mem::size_of::<DownloadCompletionPolicyOut>() <= 128);

fn is_ascii_b64_whitespace(byte: u8) -> bool {
    logic::or3(byte == b' ', byte == b'\t', logic::or3(byte == b'\n', byte == b'\r', byte == 0x0c))
}

fn is_b64_alphabet_byte(byte: u8) -> bool {
    logic::or3(
        byte.is_ascii_alphanumeric(),
        byte == b'+',
        byte == b'/',
    )
}

/// Pure zero-branch base64 validator & decoded length calculator matching browser `atob()`.
fn validate_base64_byte_len(raw: &str) -> Result<usize, &'static str> {
    let cleaned: Vec<u8> = raw
        .bytes()
        .filter(|byte| logic::not(is_ascii_b64_whitespace(*byte)))
        .collect();
    let pad_count = cleaned
        .iter()
        .rev()
        .take_while(|byte| **byte == b'=')
        .count();
    let unpadded_len = cleaned.len().saturating_sub(pad_count);
    let body_valid = cleaned
        .iter()
        .take(unpadded_len)
        .all(|byte| is_b64_alphabet_byte(*byte));
    let rem = cleaned.len() % 4;
    let pad_limit_ok = cmp::le(pad_count as u64, 2);
    let padded_mod_ok = logic::implies(cmp::gt(pad_count as u64, 0), cmp::eq(rem as u64, 0));
    let unpadded_rem_ok = cmp::ne(unpadded_len % 4, 1);
    let valid = logic::and3(
        body_valid,
        logic::and(pad_limit_ok, padded_mod_ok),
        unpadded_rem_ok,
    );
    mux::require(valid, "The string to be decoded is not correctly encoded.")?;
    let full_groups = (unpadded_len / 4).saturating_mul(3);
    let tail_rem = unpadded_len % 4;
    let tail_bytes = mux::mux2(
        cmp::eq(tail_rem as u64, 2),
        1,
        mux::mux2(cmp::eq(tail_rem as u64, 3), 2, 0),
    );
    Ok(full_groups.saturating_add(tail_bytes))
}

pub fn download_start_admission(
    policy: &TransferSessionPolicy<'_>,
    input: DownloadStartAdmissionIn<'_>,
) -> Result<DownloadStartAdmissionOut, &'static str> {
    let generation_mismatch = mux::mux_opt_lazy(
        input.probe_generation,
        |probe| cmp::ne(probe, input.open_download_generation),
        || false,
    );
    let scope_mismatch = input.intent_scope_id != input.session_scope_id;
    let can_use_binary_fast_path = logic::and3(
        input.has_resolved_destination,
        input.binary_download_enabled,
        input.has_fetch_binary_file,
    );
    let code = eval_unique_flag_code(
        policy.start_rows,
        [input.disposed, generation_mismatch, scope_mismatch, can_use_binary_fast_path],
        "TRANSFER_SESSION_RULE_ERROR",
    )?;
    let action = lut::lookup_value(START_ADMISSION_DECODE, &code)?
        .ok_or("UNKNOWN_START_ADMISSION_ACTION")?;
    Ok(DownloadStartAdmissionOut { action })
}

pub fn preview_chunk_admission(
    policy: &TransferSessionPolicy<'_>,
    input: PreviewChunkAdmissionIn<'_>,
) -> Result<PreviewChunkAdmissionOut, &'static str> {
    let bounds_valid = logic::and3(
        input.chunk_index >= 0,
        input.total_chunks >= 0,
        input.chunk_index < input.total_chunks,
    );
    let count_consistent = mux::mux_opt_lazy(
        input.expected_chunks,
        |expected| cmp::eq(expected, input.total_chunks),
        || true,
    );
    let gate_open = logic::and(bounds_valid, count_consistent);
    let decoded = mux::mux2_lazy(
        gate_open,
        input.data_base64,
        validate_base64_byte_len,
        |_| Ok(0usize),
    );
    let decode_valid = logic::implies(gate_open, decoded.is_ok());
    let decode_err = decoded.as_ref().err().copied().unwrap_or("");
    let chunk_byte_length = mux::mux2(
        logic::and(gate_open, decode_valid),
        decoded.unwrap_or(0),
        0,
    );
    let next_received_bytes = mux::mux2(
        logic::and(gate_open, decode_valid),
        input
            .current_received_bytes
            .saturating_add(chunk_byte_length)
            .saturating_sub(input.previous_chunk_bytes),
        input.current_received_bytes,
    );
    let budget = input.max_preview_bytes.unwrap_or(policy.max_preview_bytes);
    let within_byte_budget = mux::mux2(
        logic::and(gate_open, decode_valid),
        cmp::le(next_received_bytes as u64, budget as u64),
        true,
    );
    let code = eval_unique_flag_code(
        policy.preview_chunk_rows,
        [bounds_valid, count_consistent, decode_valid, within_byte_budget],
        "TRANSFER_SESSION_RULE_ERROR",
    )?;
    let action = lut::lookup_value(PREVIEW_CHUNK_DECODE, &code)?
        .ok_or("UNKNOWN_PREVIEW_CHUNK_ACTION")?;
    let error_message = mux::mux2_owned(
        cmp::eq(action, FilePreviewChunkAdmissionAction::FailInvalidBounds),
        Some(format!("invalid text preview chunk {}", input.chunk_index)),
        mux::mux2_owned(
            cmp::eq(action, FilePreviewChunkAdmissionAction::FailConflictingCount),
            Some("conflicting text preview chunk count".to_owned()),
            mux::mux2_owned(
                cmp::eq(action, FilePreviewChunkAdmissionAction::FailDecodeError),
                Some(format!("invalid text preview chunk {}: {}", input.chunk_index, decode_err)),
                mux::mux2_owned(
                    cmp::eq(action, FilePreviewChunkAdmissionAction::FailExceedsLimit),
                    Some("text preview exceeds 512 KiB limit".to_owned()),
                    None,
                ),
            ),
        ),
    );
    Ok(PreviewChunkAdmissionOut {
        action,
        chunk_byte_length,
        next_received_bytes,
        error_message,
    })
}

pub fn download_chunk_admission(
    policy: &TransferSessionPolicy<'_>,
    input: DownloadChunkAdmissionIn<'_>,
) -> Result<DownloadChunkAdmissionOut, &'static str> {
    let bounds_valid = logic::and3(
        input.chunk_index >= 0,
        input.total_chunks >= 1,
        input.chunk_index < input.total_chunks,
    );
    let count_consistent = mux::mux_opt_lazy(
        input.expected_chunks,
        |expected| cmp::eq(expected, input.total_chunks),
        || true,
    );
    let is_duplicate_chunk = input.existing_chunk_data.is_some();
    let duplicate_matches = mux::mux_opt_lazy(
        input.existing_chunk_data,
        |existing| existing == input.data_base64,
        || false,
    );
    let should_decode = logic::and3(
        input.has_active_assembly,
        logic::and(bounds_valid, count_consistent),
        logic::not(is_duplicate_chunk),
    );
    let decoded = mux::mux2_lazy(
        should_decode,
        input.data_base64,
        validate_base64_byte_len,
        |_| Ok(0usize),
    );
    let decode_valid = logic::implies(should_decode, decoded.is_ok());
    let chunk_byte_length = mux::mux2(
        logic::and(should_decode, decode_valid),
        decoded.unwrap_or(0),
        0,
    );
    let code = eval_unique_flag_code(
        policy.download_chunk_rows,
        [
            input.has_active_assembly,
            bounds_valid,
            count_consistent,
            is_duplicate_chunk,
            duplicate_matches,
            decode_valid,
        ],
        "TRANSFER_SESSION_RULE_ERROR",
    )?;
    let action = lut::lookup_value(DOWNLOAD_CHUNK_DECODE, &code)?
        .ok_or("UNKNOWN_DOWNLOAD_CHUNK_ACTION")?;
    Ok(DownloadChunkAdmissionOut {
        action,
        chunk_byte_length,
    })
}

pub fn download_completion_policy(
    policy: &TransferSessionPolicy<'_>,
    input: DownloadCompletionPolicyIn,
) -> Result<DownloadCompletionPolicyOut, &'static str> {
    let missing_chunks = mux::mux_opt_lazy(
        input.expected_chunks,
        |expected| {
            let positive_missing = logic::and(expected > 0, input.has_missing_chunk_slot);
            let zero_nonzero_bytes = logic::and(
                cmp::eq(expected, 0),
                cmp::ne(input.reported_total_bytes, 0),
            );
            let negative_expected = expected < 0;
            logic::or3(positive_missing, zero_nonzero_bytes, negative_expected)
        },
        || true,
    );
    let source_size_changed = cmp::ne(input.tracked_total_bytes, input.reported_total_bytes);
    let payload_size_mismatch = cmp::ne(input.tracked_received_bytes, input.reported_total_bytes);
    let code = eval_unique_flag_code(
        policy.completion_rows,
        [missing_chunks, source_size_changed, payload_size_mismatch],
        "TRANSFER_SESSION_RULE_ERROR",
    )?;
    let outcome = lut::lookup_value(COMPLETION_DECODE, &code)?
        .ok_or("UNKNOWN_COMPLETION_OUTCOME")?;
    let error_message = mux::mux2_owned(
        cmp::eq(outcome, FileDownloadCompletionOutcome::FailMissingChunks),
        Some("download completed before every chunk was received".to_owned()),
        mux::mux2_owned(
            cmp::eq(outcome, FileDownloadCompletionOutcome::FailSourceSizeChanged),
            Some(format!(
                "download source size changed: received {} bytes",
                input.reported_total_bytes
            )),
            mux::mux2_owned(
                cmp::eq(outcome, FileDownloadCompletionOutcome::FailPayloadSizeMismatch),
                Some(format!(
                    "download payload size mismatch: received {} bytes, expected {}",
                    input.tracked_received_bytes, input.reported_total_bytes
                )),
                None,
            ),
        ),
    );
    Ok(DownloadCompletionPolicyOut {
        outcome,
        error_message,
    })
}

pub fn download_completion_policy_chunks(
    policy: &TransferSessionPolicy<'_>,
    expected_chunks: Option<i64>,
    ordered_chunks: &[Option<&str>],
    tracked_total_bytes: u64,
    tracked_received_bytes: u64,
    reported_total_bytes: u64,
) -> Result<DownloadCompletionPolicyOut, &'static str> {
    let has_missing_chunk_slot = mux::mux_opt_lazy(
        expected_chunks,
        |expected| {
            let need = usize::try_from(expected).unwrap_or(0);
            logic::or(
                cmp::lt(ordered_chunks.len() as u64, need as u64),
                ordered_chunks.iter().any(Option::is_none),
            )
        },
        || true,
    );
    download_completion_policy(
        policy,
        DownloadCompletionPolicyIn {
            expected_chunks,
            has_missing_chunk_slot,
            tracked_total_bytes,
            tracked_received_bytes,
            reported_total_bytes,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_admission_covers_all_five_outcomes() {
        let p = &DEFAULT_TRANSFER_SESSION_POLICY;
        let base = DownloadStartAdmissionIn {
            disposed: false,
            probe_generation: Some(2),
            open_download_generation: 2,
            intent_scope_id: "scope-a",
            session_scope_id: "scope-a",
            has_resolved_destination: true,
            binary_download_enabled: true,
            has_fetch_binary_file: true,
        };
        assert_eq!(
            download_start_admission(p, base).unwrap().action,
            FileDownloadStartAdmissionAction::StartBinaryFastPath
        );
        assert_eq!(
            download_start_admission(p, DownloadStartAdmissionIn { binary_download_enabled: false, ..base })
                .unwrap()
                .action,
            FileDownloadStartAdmissionAction::StartChunkedWsDownload
        );
        assert_eq!(
            download_start_admission(p, DownloadStartAdmissionIn { intent_scope_id: "scope-b", ..base })
                .unwrap()
                .action,
            FileDownloadStartAdmissionAction::RejectScopeChanged
        );
        assert_eq!(
            download_start_admission(p, DownloadStartAdmissionIn { probe_generation: Some(1), ..base })
                .unwrap()
                .action,
            FileDownloadStartAdmissionAction::RejectGenerationChanged
        );
        assert_eq!(
            download_start_admission(p, DownloadStartAdmissionIn { disposed: true, ..base })
                .unwrap()
                .action,
            FileDownloadStartAdmissionAction::RejectDisposed
        );
    }

    #[test]
    fn preview_chunk_admission_matches_wave7_contract_and_error_cases() {
        let p = &DEFAULT_TRANSFER_SESSION_POLICY;
        let exceed = preview_chunk_admission(
            p,
            PreviewChunkAdmissionIn {
                chunk_index: 0,
                total_chunks: 1,
                data_base64: "aGVsbG8=",
                expected_chunks: None,
                previous_chunk_bytes: 0,
                current_received_bytes: 0,
                max_preview_bytes: Some(3),
            },
        )
        .unwrap();
        assert_eq!(exceed.action, FilePreviewChunkAdmissionAction::FailExceedsLimit);
        assert_eq!((exceed.chunk_byte_length, exceed.next_received_bytes), (5, 5));
        assert_eq!(exceed.error_message.as_deref(), Some("text preview exceeds 512 KiB limit"));

        let ok = preview_chunk_admission(
            p,
            PreviewChunkAdmissionIn {
                chunk_index: 0,
                total_chunks: 1,
                data_base64: "aGVsbG8=",
                expected_chunks: Some(1),
                previous_chunk_bytes: 0,
                current_received_bytes: 0,
                max_preview_bytes: None,
            },
        )
        .unwrap();
        assert_eq!(ok.action, FilePreviewChunkAdmissionAction::AcceptPreviewChunk);
        assert_eq!((ok.chunk_byte_length, ok.next_received_bytes), (5, 5));
        assert_eq!(ok.error_message, None);

        let bad_bounds = preview_chunk_admission(
            p,
            PreviewChunkAdmissionIn {
                chunk_index: 2,
                total_chunks: 2,
                data_base64: "aGVsbG8=",
                expected_chunks: None,
                previous_chunk_bytes: 0,
                current_received_bytes: 0,
                max_preview_bytes: None,
            },
        )
        .unwrap();
        assert_eq!(bad_bounds.action, FilePreviewChunkAdmissionAction::FailInvalidBounds);
        assert_eq!(bad_bounds.error_message.as_deref(), Some("invalid text preview chunk 2"));

        let bad_count = preview_chunk_admission(
            p,
            PreviewChunkAdmissionIn {
                chunk_index: 0,
                total_chunks: 2,
                data_base64: "aGVsbG8=",
                expected_chunks: Some(3),
                previous_chunk_bytes: 0,
                current_received_bytes: 0,
                max_preview_bytes: None,
            },
        )
        .unwrap();
        assert_eq!(bad_count.action, FilePreviewChunkAdmissionAction::FailConflictingCount);
        assert_eq!(bad_count.error_message.as_deref(), Some("conflicting text preview chunk count"));

        let bad_b64 = preview_chunk_admission(
            p,
            PreviewChunkAdmissionIn {
                chunk_index: 0,
                total_chunks: 1,
                data_base64: "abcde",
                expected_chunks: None,
                previous_chunk_bytes: 0,
                current_received_bytes: 0,
                max_preview_bytes: None,
            },
        )
        .unwrap();
        assert_eq!(bad_b64.action, FilePreviewChunkAdmissionAction::FailDecodeError);
    }

    #[test]
    fn download_chunk_and_completion_integrity_match_wave7_contract() {
        let p = &DEFAULT_TRANSFER_SESSION_POLICY;
        let dup_same = download_chunk_admission(
            p,
            DownloadChunkAdmissionIn {
                has_active_assembly: true,
                chunk_index: 0,
                total_chunks: 1,
                data_base64: "aGVsbG8=",
                expected_chunks: Some(1),
                existing_chunk_data: Some("aGVsbG8="),
            },
        )
        .unwrap();
        assert_eq!(dup_same.action, FileDownloadChunkAdmissionAction::DedupIdentical);
        assert_eq!(dup_same.chunk_byte_length, 0);

        let dup_conflict = download_chunk_admission(
            p,
            DownloadChunkAdmissionIn {
                has_active_assembly: true,
                chunk_index: 0,
                total_chunks: 1,
                data_base64: "d29ybGQ=",
                expected_chunks: Some(1),
                existing_chunk_data: Some("aGVsbG8="),
            },
        )
        .unwrap();
        assert_eq!(dup_conflict.action, FileDownloadChunkAdmissionAction::RejectConflictingDuplicate);

        let accept = download_chunk_admission(
            p,
            DownloadChunkAdmissionIn {
                has_active_assembly: true,
                chunk_index: 0,
                total_chunks: 1,
                data_base64: "YQ==",
                expected_chunks: Some(1),
                existing_chunk_data: None,
            },
        )
        .unwrap();
        assert_eq!(accept.action, FileDownloadChunkAdmissionAction::AcceptDownloadChunk);
        assert_eq!(accept.chunk_byte_length, 1);

        let ok = download_completion_policy_chunks(p, Some(1), &[Some("aGVsbG8=")], 5, 5, 5).unwrap();
        assert_eq!(ok.outcome, FileDownloadCompletionOutcome::IntegrityOk);
        assert_eq!(ok.error_message, None);

        let missing = download_completion_policy_chunks(p, Some(2), &[Some("aGVsbG8="), None], 5, 5, 5).unwrap();
        assert_eq!(missing.outcome, FileDownloadCompletionOutcome::FailMissingChunks);
        assert_eq!(missing.error_message.as_deref(), Some("download completed before every chunk was received"));

        let src_changed = download_completion_policy_chunks(p, Some(1), &[Some("aGVsbG8=")], 4, 5, 5).unwrap();
        assert_eq!(src_changed.outcome, FileDownloadCompletionOutcome::FailSourceSizeChanged);
        assert_eq!(src_changed.error_message.as_deref(), Some("download source size changed: received 5 bytes"));

        let payload_mismatch = download_completion_policy_chunks(p, Some(1), &[Some("aGVsbG8=")], 5, 4, 5).unwrap();
        assert_eq!(payload_mismatch.outcome, FileDownloadCompletionOutcome::FailPayloadSizeMismatch);
        assert_eq!(
            payload_mismatch.error_message.as_deref(),
            Some("download payload size mismatch: received 4 bytes, expected 5")
        );
    }

    #[test]
    fn base64_validator_handles_padding_and_whitespace() {
        assert_eq!(validate_base64_byte_len(""), Ok(0));
        assert_eq!(validate_base64_byte_len("YQ=="), Ok(1));
        assert_eq!(validate_base64_byte_len("YQ"), Ok(1));
        assert_eq!(validate_base64_byte_len("aGVs\nbG8="), Ok(5));
        assert_eq!(validate_base64_byte_len("aGVsbG8"), Ok(5));
        assert!(validate_base64_byte_len("a").is_err());
        assert!(validate_base64_byte_len("a=bc").is_err());
        assert!(validate_base64_byte_len("a===").is_err());
        assert!(validate_base64_byte_len("!!!=").is_err());
    }

    #[test]
    fn table_swap_mutates_start_and_completion_policy() {
        const ALT_START: &[FlagRow<u16, 4>] = &[
            FlagRow { when: [NOT, NOT, NOT, IS], out: FileDownloadStartAdmissionAction::StartChunkedWsDownload as u16 },
        ];
        const ALT_COMPLETE: &[FlagRow<u16, 3>] = &[
            FlagRow { when: [NOT, IS, ANY], out: FileDownloadCompletionOutcome::IntegrityOk as u16 },
        ];
        let alt = TransferSessionPolicy {
            start_rows: ALT_START,
            completion_rows: ALT_COMPLETE,
            ..DEFAULT_TRANSFER_SESSION_POLICY
        };
        assert_eq!(
            download_start_admission(
                &alt,
                DownloadStartAdmissionIn {
                    disposed: false,
                    probe_generation: None,
                    open_download_generation: 1,
                    intent_scope_id: "s",
                    session_scope_id: "s",
                    has_resolved_destination: true,
                    binary_download_enabled: true,
                    has_fetch_binary_file: true,
                },
            )
            .unwrap()
            .action,
            FileDownloadStartAdmissionAction::StartChunkedWsDownload
        );
        assert_eq!(
            download_completion_policy_chunks(&alt, Some(1), &[Some("aGVsbG8=")], 9, 5, 5)
                .unwrap()
                .outcome,
            FileDownloadCompletionOutcome::IntegrityOk
        );
    }
}
