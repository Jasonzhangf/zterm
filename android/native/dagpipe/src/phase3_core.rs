//! DAGpipe Phase 3 compile-time 4-slot `#[compile_chips(typed)]` circuits for
//! file upload, attachment delivery, and remote screenshot runtime validation.
//! Zero dynamic JSON-DOM `Runtime::new` / `Registry` interpretation.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

const FILE_TRANSFER_THROUGHPUT_CONTRACT_JSON: &str =
    include_str!("../../../contracts/file-transfer-throughput.json");

pub const UPLOAD_GRAPH_ID: &str = "daemon.file_transfer_upload";
pub const ATTACHMENT_GRAPH_ID: &str = "daemon.attachment_delivery";
pub const SCREENSHOT_GRAPH_ID: &str = "terminal.remote_screenshot";
pub const PHASE3_GRAPH_VERSION: &str = "0.1";

fn file_transfer_upload_window_chunks() -> Result<u64, String> {
    static CONTRACT: OnceLock<Result<u64, String>> = OnceLock::new();
    CONTRACT
        .get_or_init(|| {
            let parsed: Value = serde_json::from_str(FILE_TRANSFER_THROUGHPUT_CONTRACT_JSON)
                .map_err(|error| {
                    format!("file-transfer-throughput contract parse failed: {error}")
                })?;
            parsed
                .get("upload_window_chunks")
                .and_then(Value::as_u64)
                .ok_or_else(|| {
                    "file-transfer-throughput contract missing upload_window_chunks".to_string()
                })
        })
        .clone()
}

fn parse_uint_field(object: &Map<String, Value>, key: &str) -> Result<Option<u64>, String> {
    match object.get(key) {
        None => Ok(None),
        Some(Value::Number(number)) => {
            if let Some(value) = number.as_u64() {
                return Ok(Some(value));
            }
            if let Some(float) = number.as_f64() {
                if float.fract() == 0.0 && float >= 0.0 && float < 2f64.powi(64) {
                    return Ok(Some(float as u64));
                }
            }
            Err(format!("{key} must be a non-negative integer"))
        }
        Some(_) => Err(format!("{key} must be a non-negative integer")),
    }
}

fn is_valid_attachment_id_with_groups(value: &str, expected_lengths: &[usize; 5]) -> bool {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() < 4 || !bytes[..3].eq_ignore_ascii_case(b"att") || bytes[3] != b'_' {
        return false;
    }
    let hex_part = &trimmed[4..];
    let groups: Vec<&str> = hex_part.split('-').collect();
    if groups.len() != expected_lengths.len() {
        return false;
    }
    groups.iter().enumerate().all(|(index, group)| {
        group.len() == expected_lengths[index] && group.chars().all(|c| c.is_ascii_hexdigit())
    })
}

// ---------------------------------------------------------------------------
// 1. File Transfer Upload (`daemon.file_transfer_upload.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct FileTransferUploadColdPolicy {
    pub window_chunks: u64,
    pub complete_state: &'static str,
    pub in_progress_state: &'static str,
}

#[derive(Debug, Clone)]
pub struct FileTransferUploadHotInput {
    pub upload_id: String,
    pub allow_upload: bool,
    pub segment_index: Result<Option<u64>, String>,
    pub total_chunks: Result<Option<u64>, String>,
    pub chunk_count_fallback: Result<Option<u64>, String>,
}

#[derive(Debug, Clone)]
pub struct ValidatedUploadSegment {
    pub upload_id: String,
    pub segment_index: u64,
    pub total_chunks: u64,
}

#[derive(Debug, Clone)]
pub struct AckedUploadSegment {
    pub upload_id: String,
    pub segment_index: u64,
    pub total_chunks: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UploadCompletionReceipt {
    pub upload_id: String,
    pub segment_index: u64,
    pub total_chunks: u64,
    pub window_chunks: u64,
    pub complete: bool,
    pub state: &'static str,
}

fn chip_validate_upload_intent(
    _cold: &FileTransferUploadColdPolicy,
    hot: FileTransferUploadHotInput,
) -> Result<ValidatedUploadSegment, String> {
    if hot.upload_id.is_empty() {
        return Err("upload intent requires uploadId".into());
    }
    if !hot.allow_upload {
        return Err("upload denied by transfer policy".into());
    }
    let segment_index = hot.segment_index?.unwrap_or_default();
    let total_chunks_opt = match hot.total_chunks? {
        Some(v) => Some(v),
        None => hot.chunk_count_fallback?,
    };
    let total_chunks = match total_chunks_opt {
        Some(v) if v > 0 => v,
        Some(_) => return Err("totalChunks must be at least 1".into()),
        None => 1,
    };
    if segment_index >= total_chunks {
        return Err(format!(
            "segmentIndex {segment_index} is out of range for totalChunks {total_chunks}"
        ));
    }
    Ok(ValidatedUploadSegment {
        upload_id: hot.upload_id,
        segment_index,
        total_chunks,
    })
}

fn chip_ack_upload_segment(
    _cold: &FileTransferUploadColdPolicy,
    validated: ValidatedUploadSegment,
) -> Result<AckedUploadSegment, String> {
    Ok(AckedUploadSegment {
        upload_id: validated.upload_id,
        segment_index: validated.segment_index,
        total_chunks: validated.total_chunks,
    })
}

fn chip_settle_upload_completion(
    cold: &FileTransferUploadColdPolicy,
    acked: AckedUploadSegment,
) -> Result<UploadCompletionReceipt, String> {
    let complete = acked.segment_index + 1 == acked.total_chunks;
    Ok(UploadCompletionReceipt {
        upload_id: acked.upload_id,
        segment_index: acked.segment_index,
        total_chunks: acked.total_chunks,
        window_chunks: cold.window_chunks,
        complete,
        state: if complete {
            cold.complete_state
        } else {
            cold.in_progress_state
        },
    })
}

#[compile_chips(typed)]
pub fn file_transfer_upload_chips() -> impl CompositeChip<
    FileTransferUploadColdPolicy,
    FileTransferUploadHotInput,
    UploadCompletionReceipt,
> {
    StaticChain::bind_chips(
        "daemon.file_transfer_upload.chips",
        "upload_intent",
        "upload_complete",
        [
            Chip::new(
                "validate_upload_intent",
                "upload_intent",
                "validated_segment",
                Effect::Pure,
                chip_validate_upload_intent,
            ),
            Chip::new(
                "ack_upload_segment",
                "validated_segment",
                "acked_segment",
                Effect::Pure,
                chip_ack_upload_segment,
            ),
            Chip::new(
                "settle_upload_completion",
                "acked_segment",
                "upload_complete",
                Effect::Pure,
                chip_settle_upload_completion,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 2. Attachment Delivery (`daemon.attachment_delivery.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct AttachmentDeliveryColdPolicy {
    pub uuid_group_lengths: [usize; 5],
    pub delivered_state: &'static str,
    pub published_state: &'static str,
}

pub const DEFAULT_ATTACHMENT_DELIVERY_COLD_POLICY: AttachmentDeliveryColdPolicy =
    AttachmentDeliveryColdPolicy {
        uuid_group_lengths: [8, 4, 4, 4, 12],
        delivered_state: "delivered",
        published_state: "published",
    };

#[derive(Debug, Clone)]
pub struct AttachmentDeliveryHotInput {
    pub attachment_id: String,
    pub target_device_id: String,
    pub allow_delivery: bool,
}

#[derive(Debug, Clone)]
pub struct ValidatedAttachmentDelivery {
    pub attachment_id: String,
    pub target_device_id: String,
}

#[derive(Debug, Clone)]
pub struct DispatchedAttachmentDelivery {
    pub attachment_id: String,
    pub target_device_id: String,
    pub receipt_id: String,
    pub delivered_state: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublishedAttachmentReceipt {
    pub attachment_id: String,
    pub target_device_id: String,
    pub receipt_id: String,
    pub delivered_state: &'static str,
    pub published_state: &'static str,
}

fn chip_validate_attachment_request(
    cold: &AttachmentDeliveryColdPolicy,
    hot: AttachmentDeliveryHotInput,
) -> Result<ValidatedAttachmentDelivery, String> {
    if hot.attachment_id.is_empty() || hot.target_device_id.is_empty() {
        return Err("attachment request requires attachmentId and targetDeviceId".into());
    }
    if !is_valid_attachment_id_with_groups(&hot.attachment_id, &cold.uuid_group_lengths) {
        return Err("invalid attachment id".into());
    }
    if !hot.allow_delivery {
        return Err("attachment delivery denied by policy".into());
    }
    Ok(ValidatedAttachmentDelivery {
        attachment_id: hot.attachment_id.trim().to_string(),
        target_device_id: hot.target_device_id,
    })
}

fn chip_enqueue_and_dispatch_attachment(
    cold: &AttachmentDeliveryColdPolicy,
    validated: ValidatedAttachmentDelivery,
) -> Result<DispatchedAttachmentDelivery, String> {
    let receipt_id = format!("receipt-{}", validated.attachment_id);
    Ok(DispatchedAttachmentDelivery {
        attachment_id: validated.attachment_id,
        target_device_id: validated.target_device_id,
        receipt_id,
        delivered_state: cold.delivered_state,
    })
}

fn chip_publish_attachment_receipt(
    cold: &AttachmentDeliveryColdPolicy,
    dispatched: DispatchedAttachmentDelivery,
) -> Result<PublishedAttachmentReceipt, String> {
    Ok(PublishedAttachmentReceipt {
        attachment_id: dispatched.attachment_id,
        target_device_id: dispatched.target_device_id,
        receipt_id: dispatched.receipt_id,
        delivered_state: dispatched.delivered_state,
        published_state: cold.published_state,
    })
}

#[compile_chips(typed)]
pub fn attachment_delivery_chips() -> impl CompositeChip<
    AttachmentDeliveryColdPolicy,
    AttachmentDeliveryHotInput,
    PublishedAttachmentReceipt,
> {
    StaticChain::bind_chips(
        "daemon.attachment_delivery.chips",
        "attachment_request",
        "attachment_published",
        [
            Chip::new(
                "validate_attachment_request",
                "attachment_request",
                "validated_attachment",
                Effect::Pure,
                chip_validate_attachment_request,
            ),
            Chip::new(
                "enqueue_and_dispatch_attachment",
                "validated_attachment",
                "dispatched_attachment",
                Effect::Pure,
                chip_enqueue_and_dispatch_attachment,
            ),
            Chip::new(
                "publish_attachment_receipt",
                "dispatched_attachment",
                "attachment_published",
                Effect::Pure,
                chip_publish_attachment_receipt,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 3. Remote Screenshot (`terminal.remote_screenshot.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct RemoteScreenshotColdPolicy {
    pub ready_state: &'static str,
    pub missing_session_err: &'static str,
    pub denied_err: &'static str,
}

pub const DEFAULT_REMOTE_SCREENSHOT_COLD_POLICY: RemoteScreenshotColdPolicy =
    RemoteScreenshotColdPolicy {
        ready_state: "ready",
        missing_session_err: "screenshot request requires sessionId",
        denied_err: "screenshot denied by permission policy",
    };

#[derive(Debug, Clone)]
pub struct RemoteScreenshotHotInput {
    pub session_id: String,
    pub allow_screenshot: bool,
}

#[derive(Debug, Clone)]
pub struct ValidatedScreenshotRequest {
    pub session_id: String,
}

#[derive(Debug, Clone)]
pub struct CapturedScreenshotFrame {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredScreenshotReceipt {
    pub session_id: String,
    pub state: &'static str,
}

fn chip_validate_screenshot_permission(
    cold: &RemoteScreenshotColdPolicy,
    hot: RemoteScreenshotHotInput,
) -> Result<ValidatedScreenshotRequest, String> {
    if hot.session_id.is_empty() {
        return Err(cold.missing_session_err.into());
    }
    if !hot.allow_screenshot {
        return Err(cold.denied_err.into());
    }
    Ok(ValidatedScreenshotRequest {
        session_id: hot.session_id,
    })
}

fn chip_capture_screenshot_frame(
    _cold: &RemoteScreenshotColdPolicy,
    validated: ValidatedScreenshotRequest,
) -> Result<CapturedScreenshotFrame, String> {
    Ok(CapturedScreenshotFrame {
        session_id: validated.session_id,
    })
}

fn chip_store_screenshot_frame(
    cold: &RemoteScreenshotColdPolicy,
    captured: CapturedScreenshotFrame,
) -> Result<StoredScreenshotReceipt, String> {
    Ok(StoredScreenshotReceipt {
        session_id: captured.session_id,
        state: cold.ready_state,
    })
}

#[compile_chips(typed)]
pub fn remote_screenshot_chips() -> impl CompositeChip<
    RemoteScreenshotColdPolicy,
    RemoteScreenshotHotInput,
    StoredScreenshotReceipt,
> {
    StaticChain::bind_chips(
        "terminal.remote_screenshot.chips",
        "screenshot_request",
        "screenshot_result",
        [
            Chip::new(
                "validate_screenshot_permission",
                "screenshot_request",
                "validated_screenshot",
                Effect::Pure,
                chip_validate_screenshot_permission,
            ),
            Chip::new(
                "capture_screenshot_frame",
                "validated_screenshot",
                "captured_screenshot",
                Effect::Pure,
                chip_capture_screenshot_frame,
            ),
            Chip::new(
                "store_screenshot_frame",
                "captured_screenshot",
                "screenshot_result",
                Effect::Pure,
                chip_store_screenshot_frame,
            ),
        ],
    )
}

pub fn inspect_phase3_chips() -> [Inspection; 3] {
    [
        file_transfer_upload_chips().inspect(),
        attachment_delivery_chips().inspect(),
        remote_screenshot_chips().inspect(),
    ]
}

pub fn compile_phase3_graphs() -> Result<Vec<String>, CompileError> {
    let _ = inspect_phase3_chips();
    Ok(vec![
        format!("{UPLOAD_GRAPH_ID}@{PHASE3_GRAPH_VERSION}"),
        format!("{ATTACHMENT_GRAPH_ID}@{PHASE3_GRAPH_VERSION}"),
        format!("{SCREENSHOT_GRAPH_ID}@{PHASE3_GRAPH_VERSION}"),
    ])
}

fn get_obj<'a>(parent: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    parent.get(key).and_then(Value::as_object)
}

pub fn run_phase3_upload_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let window_chunks = match file_transfer_upload_window_chunks() {
        Ok(v) => v,
        Err(error) => return Ok(json!({ "ok": false, "error": error })),
    };
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let intent = get_obj(inputs, "arc.upload_intent").unwrap_or(&empty);
    let policy = get_obj(inputs, "arc.transfer_policy").unwrap_or(&empty);

    let cold = FileTransferUploadColdPolicy {
        window_chunks,
        complete_state: "complete",
        in_progress_state: "in-progress",
    };
    let hot = FileTransferUploadHotInput {
        upload_id: intent
            .get("uploadId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        allow_upload: policy
            .get("allowUpload")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        segment_index: parse_uint_field(intent, "segmentIndex"),
        total_chunks: parse_uint_field(intent, "totalChunks"),
        chunk_count_fallback: parse_uint_field(intent, "chunkCount"),
    };

    Ok(match file_transfer_upload_chips().run(&cold, hot) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.upload_complete": {
                    "uploadId": receipt.upload_id,
                    "segmentIndex": receipt.segment_index,
                    "totalChunks": receipt.total_chunks,
                    "windowChunks": receipt.window_chunks,
                    "complete": receipt.complete,
                    "state": receipt.state,
                }
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    })
}

pub fn run_phase3_attachment_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let req = get_obj(inputs, "arc.attachment_delivery_request").unwrap_or(&empty);
    let policy = get_obj(inputs, "arc.attachment_policy").unwrap_or(&empty);

    let hot = AttachmentDeliveryHotInput {
        attachment_id: req
            .get("attachmentId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        target_device_id: req
            .get("targetDeviceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        allow_delivery: policy
            .get("allowDelivery")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };

    Ok(
        match attachment_delivery_chips().run(&DEFAULT_ATTACHMENT_DELIVERY_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.attachment_delivery_result": {
                        "attachmentId": receipt.attachment_id,
                        "receipt": {
                            "attachmentId": receipt.attachment_id,
                            "targetDeviceId": receipt.target_device_id,
                            "receiptId": receipt.receipt_id,
                            "delivered": true,
                            "state": receipt.delivered_state,
                        },
                        "state": receipt.published_state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

pub fn run_phase3_screenshot_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let req = get_obj(inputs, "arc.screenshot_request").unwrap_or(&empty);
    let perm = get_obj(inputs, "arc.screenshot_permission").unwrap_or(&empty);
    let raw_bytes = req.get("bytes").cloned().unwrap_or_else(|| json!(""));

    let hot = RemoteScreenshotHotInput {
        session_id: req
            .get("sessionId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        allow_screenshot: perm
            .get("allowScreenshot")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };

    Ok(
        match remote_screenshot_chips().run(&DEFAULT_REMOTE_SCREENSHOT_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.screenshot_result": {
                        "sessionId": receipt.session_id,
                        "bytes": raw_bytes,
                        "state": receipt.state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_transfer_thresholds_lock_to_ts_contract() {
        let contract: Value = serde_json::from_str(FILE_TRANSFER_THROUGHPUT_CONTRACT_JSON).unwrap();
        assert_eq!(
            file_transfer_upload_window_chunks().unwrap(),
            contract["upload_window_chunks"].as_u64().unwrap()
        );
    }

    #[test]
    fn attachment_prefix_matches_ts_case_insensitive_regex_and_cold_swap_flips() {
        assert!(is_valid_attachment_id_with_groups(
            "ATT_12345678-1234-1234-1234-123456789abc",
            &DEFAULT_ATTACHMENT_DELIVERY_COLD_POLICY.uuid_group_lengths,
        ));
        let custom_cold = AttachmentDeliveryColdPolicy {
            published_state: "custom-published",
            ..DEFAULT_ATTACHMENT_DELIVERY_COLD_POLICY
        };
        let out = attachment_delivery_chips()
            .run(
                &custom_cold,
                AttachmentDeliveryHotInput {
                    attachment_id: "ATT_12345678-1234-1234-1234-123456789abc".into(),
                    target_device_id: "dev-1".into(),
                    allow_delivery: true,
                },
            )
            .unwrap();
        assert_eq!(out.published_state, "custom-published");
    }
}
