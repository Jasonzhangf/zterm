// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure resumable file-transfer policy (`file_transfer_resume.*`).
//!
//! Migrated from `packages/shared/src/files/file-transfer-resume.ts`.
//! Base64 decoding, SHA-256, Map storage, retry sequence and FSM transitions
//! remain in TS; proof acceptance, download chunk gate, completion validation,
//! resume-event selection, progress and parent-path policy live here.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

pub const EMPTY_PREFIX_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileTransferResumeColdPolicy {
    pub empty_prefix_sha256: &'static str,
}

pub const DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY: FileTransferResumeColdPolicy =
    FileTransferResumeColdPolicy {
        empty_prefix_sha256: EMPTY_PREFIX_SHA256,
    };

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptDownloadProofRequest {
    #[serde(default)]
    pub proof: Option<String>,
    pub prefix_sha256: String,
    #[serde(default)]
    pub proof_echoed: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptDownloadProofOutcome {
    pub accepted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proof_echoed: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateDownloadCompleteRequest {
    #[serde(default)]
    pub total_bytes: Option<f64>,
    #[serde(default)]
    pub expected_total_bytes: Option<f64>,
    #[serde(default)]
    pub received_bytes: Option<f64>,
    #[serde(default)]
    pub completed_chunks: Option<f64>,
    #[serde(default)]
    pub total_chunks: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateDownloadCompleteOutcome {
    pub valid: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadChunkGateRequest {
    #[serde(default)]
    pub chunk_index: Option<f64>,
    #[serde(default)]
    pub total_chunks: Option<f64>,
    #[serde(default)]
    pub known_total_chunks: Option<f64>,
    #[serde(default)]
    pub existing_data: Option<String>,
    #[serde(default)]
    pub incoming_data: Option<String>,
    #[serde(default)]
    pub decoded_length: Option<f64>,
    #[serde(default)]
    pub received_bytes: Option<f64>,
    #[serde(default)]
    pub total_bytes: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadChunkGateOutcome {
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectResumeEventRequest {
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectResumeEventOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputeTransferPercentRequest {
    pub status: String,
    pub completed_chunks: f64,
    pub total_chunks: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputeTransferPercentOutcome {
    pub percent: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveParentDirectoryRequest {
    pub dir_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveParentDirectoryOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

fn accept_proof_value(
    cold: &FileTransferResumeColdPolicy,
    request: &AcceptDownloadProofRequest,
) -> AcceptDownloadProofOutcome {
    let echoed = request
        .proof
        .as_deref()
        .map_or(false, |proof| proof == request.prefix_sha256.as_str());
    let reject_prefix = logic::and(
        logic::not(echoed),
        logic::or(
            request.proof.is_some(),
            !cmp::eq(request.prefix_sha256.as_str(), cold.empty_prefix_sha256),
        ),
    );
    let reject_inconsistent = request
        .proof_echoed
        .map_or(false, |prior| prior != echoed);
    let accepted = logic::not(logic::or(reject_prefix, reject_inconsistent));
    AcceptDownloadProofOutcome {
        accepted,
        proof_echoed: accepted.then_some(echoed),
    }
}

fn validate_complete_value(request: &ValidateDownloadCompleteRequest) -> bool {
    let total = request.total_bytes;
    let total_matches = logic::and(total.is_some(), total == request.expected_total_bytes);
    let received_matches = logic::and(total.is_some(), total == request.received_bytes);
    let completed_matches = logic::and(
        request.completed_chunks.is_some(),
        request.completed_chunks.unwrap_or(0.0) == request.total_chunks.unwrap_or(0.0),
    );
    logic::and(total_matches, logic::and(received_matches, completed_matches))
}

fn safe_integer(value: f64) -> bool {
    logic::and(
        logic::and(value.is_finite(), value.fract() == 0.0),
        value.abs() <= 9_007_199_254_740_991.0,
    )
}

fn chunk_index_valid(request: &DownloadChunkGateRequest) -> bool {
    let chunk = request.chunk_index;
    let total = request.total_chunks;
    let safe_pair = logic::and(
        chunk.map_or(false, safe_integer),
        total.map_or(false, safe_integer),
    );
    let range_ok = logic::and(
        logic::and(chunk.is_some(), total.is_some()),
        logic::and(
            chunk.unwrap_or(-1.0) >= 0.0,
            chunk.unwrap_or(-1.0) < total.unwrap_or(0.0),
        ),
    );
    let known_ok = request
        .known_total_chunks
        .map_or(true, |known| total == Some(known));
    logic::and(safe_pair, logic::and(range_ok, known_ok))
}

fn download_chunk_gate_value(request: &DownloadChunkGateRequest) -> DownloadChunkGateOutcome {
    let index_ok = chunk_index_valid(request);
    let reject_index = DownloadChunkGateOutcome {
        action: "reject".to_string(),
        message: Some("下载分块序号或总数无效。".to_string()),
    };
    let reject_conflict = DownloadChunkGateOutcome {
        action: "reject".to_string(),
        message: Some("下载分块内容冲突。".to_string()),
    };
    let ignore_duplicate = DownloadChunkGateOutcome {
        action: "ignore".to_string(),
        message: None,
    };
    let reject_data = DownloadChunkGateOutcome {
        action: "reject".to_string(),
        message: Some("下载分块内容无效。".to_string()),
    };
    let reject_too_large = DownloadChunkGateOutcome {
        action: "reject".to_string(),
        message: Some("下载数据超过预期长度。".to_string()),
    };
    let accept = DownloadChunkGateOutcome {
        action: "accept".to_string(),
        message: None,
    };
    let duplicate_same = request
        .existing_data
        .as_deref()
        .map_or(false, |existing| existing == request.incoming_data.as_deref().unwrap_or("\u{0}"));
    let duplicate_outcome = mux::mux2_lazy(duplicate_same, (), |_| ignore_duplicate.clone(), |_| reject_conflict.clone());
    let existing_outcome = mux::mux2_lazy(request
        .existing_data
        .is_some(), (), |_| Some( duplicate_outcome), |_| None);
    let data_ok = logic::and(
        request.incoming_data.is_some(),
        request.decoded_length.is_some(),
    );
    let size_ok = request.decoded_length.map_or(false, |decoded| {
        let received = request.received_bytes.unwrap_or(0.0);
        let total = request.total_bytes.unwrap_or(0.0);
        logic::and(
            request.received_bytes.is_some(),
            logic::and(request.total_bytes.is_some(), received + decoded <= total),
        )
    });
    let fresh_outcome = mux::mux2_lazy(data_ok, (), |_| mux::mux2_lazy(size_ok, (), |_| accept.clone(), |_| reject_too_large.clone()), |_| reject_data.clone());
    let valid_outcome = existing_outcome
        .unwrap_or(fresh_outcome.clone());
    mux::mux2_lazy(index_ok, (), |_| valid_outcome, |_| reject_index.clone())
}

fn select_resume_event_value(state: &str) -> Option<String> {
    mux::mux2_lazy(cmp::eq(state, "PAUSED"), (), |_| Some( "RESUME".to_string()), |_| None)
        .or(mux::mux2_lazy(cmp::eq(state, "ERROR"), (), |_| Some( "RETRY".to_string()), |_| None))
}

fn compute_percent_value(request: &ComputeTransferPercentRequest) -> f64 {
    let done = cmp::eq(request.status.as_str(), "done").then_some(100.0);
    let non_positive = (request.total_chunks <= 0.0).then_some(0.0);
    let computed = ((request.completed_chunks / request.total_chunks) * 100.0 + 0.5)
        .floor()
        .min(99.0);
    done.or(non_positive).unwrap_or(computed)
}

fn resolve_parent_directory_value(dir_path: &str) -> Option<String> {
    let trimmed = dir_path.trim_end_matches('/');
    let parent = trimmed
        .rsplit_once('/')
        .map(|(head, _)| {
            mux::mux2_lazy((!head.is_empty()), (), |_| head.to_string(), |_| "/".to_string())
        })
        .unwrap_or("/".to_string());
    (!trimmed.is_empty()).then_some(parent)
}

#[derive(Debug, Clone)]
struct AcceptProofFacts(AcceptDownloadProofRequest);
fn chip_classify_accept_proof(_: &FileTransferResumeColdPolicy, input: AcceptDownloadProofRequest) -> Result<AcceptProofFacts, String> { Ok(AcceptProofFacts(input)) }
fn chip_decide_accept_proof(cold: &FileTransferResumeColdPolicy, facts: AcceptProofFacts) -> Result<AcceptDownloadProofOutcome, String> {
    Ok(accept_proof_value(cold, &facts.0))
}
zterm_chips_typed!(
    pub file_transfer_resume_accept_proof_chips,
    CompositeChip<FileTransferResumeColdPolicy, AcceptDownloadProofRequest, AcceptDownloadProofOutcome>,
    StaticChain::bind_chips("file_transfer_resume.accept_proof", "accept_download_proof_request", "accept_download_proof_outcome", [
        Chip::new("classify_accept_proof", "accept_download_proof_request", "accept_proof_facts", Effect::Pure, chip_classify_accept_proof),
        Chip::new("decide_accept_proof", "accept_proof_facts", "accept_download_proof_outcome", Effect::Pure, chip_decide_accept_proof),
    ])
);

#[derive(Debug, Clone)]
struct ValidateCompleteFacts(ValidateDownloadCompleteRequest);
fn chip_classify_validate_complete(_: &FileTransferResumeColdPolicy, input: ValidateDownloadCompleteRequest) -> Result<ValidateCompleteFacts, String> { Ok(ValidateCompleteFacts(input)) }
fn chip_decide_validate_complete(_: &FileTransferResumeColdPolicy, facts: ValidateCompleteFacts) -> Result<ValidateDownloadCompleteOutcome, String> {
    Ok(ValidateDownloadCompleteOutcome { valid: validate_complete_value(&facts.0) })
}
zterm_chips_typed!(
    pub file_transfer_resume_validate_complete_chips,
    CompositeChip<FileTransferResumeColdPolicy, ValidateDownloadCompleteRequest, ValidateDownloadCompleteOutcome>,
    StaticChain::bind_chips("file_transfer_resume.validate_complete", "validate_download_complete_request", "validate_download_complete_outcome", [
        Chip::new("classify_validate_complete", "validate_download_complete_request", "validate_complete_facts", Effect::Pure, chip_classify_validate_complete),
        Chip::new("decide_validate_complete", "validate_complete_facts", "validate_download_complete_outcome", Effect::Pure, chip_decide_validate_complete),
    ])
);

#[derive(Debug, Clone)]
struct DownloadChunkGateFacts(DownloadChunkGateRequest);
fn chip_classify_download_chunk_gate(_: &FileTransferResumeColdPolicy, input: DownloadChunkGateRequest) -> Result<DownloadChunkGateFacts, String> { Ok(DownloadChunkGateFacts(input)) }
fn chip_decide_download_chunk_gate(_: &FileTransferResumeColdPolicy, facts: DownloadChunkGateFacts) -> Result<DownloadChunkGateOutcome, String> {
    Ok(download_chunk_gate_value(&facts.0))
}
zterm_chips_typed!(
    pub file_transfer_resume_download_chunk_gate_chips,
    CompositeChip<FileTransferResumeColdPolicy, DownloadChunkGateRequest, DownloadChunkGateOutcome>,
    StaticChain::bind_chips("file_transfer_resume.download_chunk_gate", "download_chunk_gate_request", "download_chunk_gate_outcome", [
        Chip::new("classify_download_chunk_gate", "download_chunk_gate_request", "download_chunk_gate_facts", Effect::Pure, chip_classify_download_chunk_gate),
        Chip::new("decide_download_chunk_gate", "download_chunk_gate_facts", "download_chunk_gate_outcome", Effect::Pure, chip_decide_download_chunk_gate),
    ])
);

#[derive(Debug, Clone)]
struct SelectResumeEventFacts(SelectResumeEventRequest);
fn chip_classify_select_resume_event(_: &FileTransferResumeColdPolicy, input: SelectResumeEventRequest) -> Result<SelectResumeEventFacts, String> { Ok(SelectResumeEventFacts(input)) }
fn chip_decide_select_resume_event(_: &FileTransferResumeColdPolicy, facts: SelectResumeEventFacts) -> Result<SelectResumeEventOutcome, String> {
    Ok(SelectResumeEventOutcome { event: select_resume_event_value(&facts.0.state) })
}
zterm_chips_typed!(
    pub file_transfer_resume_select_resume_event_chips,
    CompositeChip<FileTransferResumeColdPolicy, SelectResumeEventRequest, SelectResumeEventOutcome>,
    StaticChain::bind_chips("file_transfer_resume.select_resume_event", "select_resume_event_request", "select_resume_event_outcome", [
        Chip::new("classify_select_resume_event", "select_resume_event_request", "select_resume_event_facts", Effect::Pure, chip_classify_select_resume_event),
        Chip::new("decide_select_resume_event", "select_resume_event_facts", "select_resume_event_outcome", Effect::Pure, chip_decide_select_resume_event),
    ])
);

#[derive(Debug, Clone)]
struct ComputePercentFacts(ComputeTransferPercentRequest);
fn chip_classify_compute_percent(_: &FileTransferResumeColdPolicy, input: ComputeTransferPercentRequest) -> Result<ComputePercentFacts, String> { Ok(ComputePercentFacts(input)) }
fn chip_decide_compute_percent(_: &FileTransferResumeColdPolicy, facts: ComputePercentFacts) -> Result<ComputeTransferPercentOutcome, String> {
    Ok(ComputeTransferPercentOutcome { percent: compute_percent_value(&facts.0) })
}
zterm_chips_typed!(
    pub file_transfer_resume_compute_percent_chips,
    CompositeChip<FileTransferResumeColdPolicy, ComputeTransferPercentRequest, ComputeTransferPercentOutcome>,
    StaticChain::bind_chips("file_transfer_resume.compute_percent", "compute_transfer_percent_request", "compute_transfer_percent_outcome", [
        Chip::new("classify_compute_percent", "compute_transfer_percent_request", "compute_percent_facts", Effect::Pure, chip_classify_compute_percent),
        Chip::new("decide_compute_percent", "compute_percent_facts", "compute_transfer_percent_outcome", Effect::Pure, chip_decide_compute_percent),
    ])
);

#[derive(Debug, Clone)]
struct ResolveParentDirectoryFacts(ResolveParentDirectoryRequest);
fn chip_classify_resolve_parent_directory(_: &FileTransferResumeColdPolicy, input: ResolveParentDirectoryRequest) -> Result<ResolveParentDirectoryFacts, String> { Ok(ResolveParentDirectoryFacts(input)) }
fn chip_decide_resolve_parent_directory(_: &FileTransferResumeColdPolicy, facts: ResolveParentDirectoryFacts) -> Result<ResolveParentDirectoryOutcome, String> {
    Ok(ResolveParentDirectoryOutcome { path: resolve_parent_directory_value(&facts.0.dir_path) })
}
zterm_chips_typed!(
    pub file_transfer_resume_resolve_parent_directory_chips,
    CompositeChip<FileTransferResumeColdPolicy, ResolveParentDirectoryRequest, ResolveParentDirectoryOutcome>,
    StaticChain::bind_chips("file_transfer_resume.resolve_parent_directory", "resolve_parent_directory_request", "resolve_parent_directory_outcome", [
        Chip::new("classify_resolve_parent_directory", "resolve_parent_directory_request", "resolve_parent_directory_facts", Effect::Pure, chip_classify_resolve_parent_directory),
        Chip::new("decide_resolve_parent_directory", "resolve_parent_directory_facts", "resolve_parent_directory_outcome", Effect::Pure, chip_decide_resolve_parent_directory),
    ])
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proof_acceptance_preserves_empty_prefix_semantics() {
        let cold = &DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY;
        let exact = file_transfer_resume_accept_proof_chips()
            .run(cold, AcceptDownloadProofRequest { proof: Some("abc".into()), prefix_sha256: "abc".into(), proof_echoed: None })
            .unwrap();
        assert_eq!(exact, AcceptDownloadProofOutcome { accepted: true, proof_echoed: Some(true) });
        let empty = file_transfer_resume_accept_proof_chips()
            .run(cold, AcceptDownloadProofRequest { proof: None, prefix_sha256: EMPTY_PREFIX_SHA256.into(), proof_echoed: None })
            .unwrap();
        assert_eq!(empty, AcceptDownloadProofOutcome { accepted: true, proof_echoed: Some(false) });
        let mismatch = file_transfer_resume_accept_proof_chips()
            .run(cold, AcceptDownloadProofRequest { proof: Some("abc".into()), prefix_sha256: "def".into(), proof_echoed: Some(false) })
            .unwrap();
        assert!(!mismatch.accepted);
    }

    #[test]
    fn chunk_gate_and_completion_validation() {
        let cold = &DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY;
        let bad_idx = file_transfer_resume_download_chunk_gate_chips()
            .run(cold, DownloadChunkGateRequest { chunk_index: Some(-1.0), total_chunks: Some(2.0), known_total_chunks: None, existing_data: None, incoming_data: Some("YQ==".into()), decoded_length: Some(1.0), received_bytes: Some(0.0), total_bytes: Some(10.0) })
            .unwrap();
        assert_eq!(bad_idx.action, "reject");
        assert_eq!(bad_idx.message.as_deref(), Some("下载分块序号或总数无效。"));
        let duplicate = file_transfer_resume_download_chunk_gate_chips()
            .run(cold, DownloadChunkGateRequest { chunk_index: Some(0.0), total_chunks: Some(2.0), known_total_chunks: Some(2.0), existing_data: Some("YQ==".into()), incoming_data: Some("YQ==".into()), decoded_length: Some(1.0), received_bytes: Some(1.0), total_bytes: Some(10.0) })
            .unwrap();
        assert_eq!(duplicate.action, "ignore");
        let accept = file_transfer_resume_download_chunk_gate_chips()
            .run(cold, DownloadChunkGateRequest { chunk_index: Some(0.0), total_chunks: Some(2.0), known_total_chunks: Some(2.0), existing_data: None, incoming_data: Some("YQ==".into()), decoded_length: Some(1.0), received_bytes: Some(0.0), total_bytes: Some(10.0) })
            .unwrap();
        assert_eq!(accept.action, "accept");
        let complete = file_transfer_resume_validate_complete_chips()
            .run(cold, ValidateDownloadCompleteRequest { total_bytes: Some(10.0), expected_total_bytes: Some(10.0), received_bytes: Some(10.0), completed_chunks: Some(2.0), total_chunks: Some(2.0) })
            .unwrap();
        assert!(complete.valid);
    }

    #[test]
    fn resume_event_progress_and_parent_directory() {
        let cold = &DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY;
        assert_eq!(file_transfer_resume_select_resume_event_chips().run(cold, SelectResumeEventRequest { state: "PAUSED".into() }).unwrap().event.as_deref(), Some("RESUME"));
        assert_eq!(file_transfer_resume_select_resume_event_chips().run(cold, SelectResumeEventRequest { state: "ERROR".into() }).unwrap().event.as_deref(), Some("RETRY"));
        assert_eq!(file_transfer_resume_select_resume_event_chips().run(cold, SelectResumeEventRequest { state: "TRANSFERRING".into() }).unwrap().event, None);
        assert_eq!(file_transfer_resume_compute_percent_chips().run(cold, ComputeTransferPercentRequest { status: "transferring".into(), completed_chunks: 3.0, total_chunks: 4.0 }).unwrap().percent, 75.0);
        assert_eq!(file_transfer_resume_compute_percent_chips().run(cold, ComputeTransferPercentRequest { status: "done".into(), completed_chunks: 1.0, total_chunks: 4.0 }).unwrap().percent, 100.0);
        assert_eq!(file_transfer_resume_resolve_parent_directory_chips().run(cold, ResolveParentDirectoryRequest { dir_path: "/Users/fanzhang/Downloads".into() }).unwrap().path.as_deref(), Some("/Users/fanzhang"));
        assert_eq!(file_transfer_resume_resolve_parent_directory_chips().run(cold, ResolveParentDirectoryRequest { dir_path: "/Users".into() }).unwrap().path.as_deref(), Some("/"));
        assert_eq!(file_transfer_resume_resolve_parent_directory_chips().run(cold, ResolveParentDirectoryRequest { dir_path: "/".into() }).unwrap().path, None);
    }
}
