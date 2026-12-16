//! DAGpipe Phase 3 active gates for file upload, attachment delivery,
//! and remote screenshot runtime validation.
//!
//! Dead dynamic SESE pipelines (`daemon.input_schedule`, `daemon.file_transfer_browse`,
//! `daemon.file_transfer_download`) were physically ablated after full migration to
//! compile-time 4-slot TypeScript `CompositeChip` / policy deciders.

use pipeline_runtime::*;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

const UPLOAD_GRAPH_JSON: &str =
    include_str!("../../../docs/dagpipe/daemon-file-transfer-upload.graph.json");
const ATTACHMENT_GRAPH_JSON: &str =
    include_str!("../../../docs/dagpipe/daemon-attachment-delivery.graph.json");
const SCREENSHOT_GRAPH_JSON: &str =
    include_str!("../../../docs/dagpipe/terminal-remote-screenshot.graph.json");

const FILE_TRANSFER_THROUGHPUT_CONTRACT_JSON: &str =
    include_str!("../../../contracts/file-transfer-throughput.json");

fn file_transfer_threshold(key: &str) -> Result<u64, String> {
    static CONTRACT: OnceLock<Result<Value, String>> = OnceLock::new();
    let contract = CONTRACT
        .get_or_init(|| {
            serde_json::from_str(FILE_TRANSFER_THROUGHPUT_CONTRACT_JSON)
                .map_err(|error| format!("file-transfer-throughput contract parse failed: {error}"))
        })
        .as_ref()
        .map_err(|error| error.clone())?;
    contract
        .get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| format!("file-transfer-throughput contract missing {key}"))
}

fn file_transfer_upload_window_chunks() -> Result<u64, String> {
    file_transfer_threshold("upload_window_chunks")
}

pub const UPLOAD_GRAPH_ID: &str = "daemon.file_transfer_upload";
pub const ATTACHMENT_GRAPH_ID: &str = "daemon.attachment_delivery";
pub const SCREENSHOT_GRAPH_ID: &str = "terminal.remote_screenshot";
pub const PHASE3_GRAPH_VERSION: &str = "0.1";

fn obj(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn inputs(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        other => vec![other],
    }
}

fn get_str<'a>(object: &'a Map<String, Value>, key: &str) -> &'a str {
    object.get(key).and_then(Value::as_str).unwrap_or("")
}

fn get_bool(object: &Map<String, Value>, key: &str) -> bool {
    object.get(key).and_then(Value::as_bool).unwrap_or(false)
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

fn chunk_position(object: &Map<String, Value>) -> Result<(u64, u64), String> {
    let segment_index = parse_uint_field(object, "segmentIndex")?.unwrap_or_default();
    let total_chunks_field = match parse_uint_field(object, "totalChunks")? {
        Some(value) => Some(value),
        None => parse_uint_field(object, "chunkCount")?,
    };
    let total_chunks = match total_chunks_field {
        Some(value) if value > 0 => value,
        Some(_) => return Err("totalChunks must be at least 1".into()),
        None => 1,
    };
    if segment_index >= total_chunks {
        return Err(format!(
            "segmentIndex {segment_index} is out of range for totalChunks {total_chunks}"
        ));
    }
    Ok((segment_index, total_chunks))
}

fn is_valid_attachment_id(value: &str) -> bool {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() < 4 || !bytes[..3].eq_ignore_ascii_case(b"att") || bytes[3] != b'_' {
        return false;
    }
    let hex_part = &trimmed[4..];
    let groups: Vec<&str> = hex_part.split('-').collect();
    let expected_lengths = [8usize, 4, 4, 4, 12];
    if groups.len() != expected_lengths.len() {
        return false;
    }
    groups.iter().enumerate().all(|(index, group)| {
        group.len() == expected_lengths[index] && group.chars().all(|c| c.is_ascii_hexdigit())
    })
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
    fn attachment_prefix_matches_ts_case_insensitive_regex() {
        assert!(is_valid_attachment_id(
            "ATT_12345678-1234-1234-1234-123456789abc"
        ));
    }
}

fn make_registry() -> Registry {
    let mut registry = Registry::default();
    macro_rules! register {
        ($op:expr) => {
            registry.register($op).expect("register operator")
        };
    }
    register!(FileTransferValidateUpload);
    register!(FileTransferUploadSegment);
    register!(FileTransferUploadAck);
    register!(AttachmentValidate);
    register!(AttachmentEnqueue);
    register!(AttachmentDispatch);
    register!(AttachmentPublishReceipt);
    register!(RemoteScreenshotValidate);
    register!(RemoteScreenshotCapture);
    register!(RemoteScreenshotStore);
    crate::sese_core::register_sese_operators(&mut registry);
    registry
}

fn shared_registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(make_registry)
}

macro_rules! cached_plan_fn {
    ($fn_name:ident, $json_const:ident) => {
        fn $fn_name() -> Result<&'static crate::sese_core::CachedGraphPlan, &'static CompileError> {
            static PLAN: OnceLock<Result<crate::sese_core::CachedGraphPlan, CompileError>> =
                OnceLock::new();
            PLAN.get_or_init(|| crate::sese_core::build_cached_plan($json_const, shared_registry()))
                .as_ref()
        }
    };
}

cached_plan_fn!(upload_plan, UPLOAD_GRAPH_JSON);
cached_plan_fn!(attachment_plan, ATTACHMENT_GRAPH_JSON);
cached_plan_fn!(screenshot_plan, SCREENSHOT_GRAPH_JSON);

pub fn compile_phase3_graphs() -> Result<Vec<String>, CompileError> {
    upload_plan().map_err(Clone::clone)?;
    attachment_plan().map_err(Clone::clone)?;
    screenshot_plan().map_err(Clone::clone)?;
    Ok(vec![
        format!("{UPLOAD_GRAPH_ID}@{PHASE3_GRAPH_VERSION}"),
        format!("{ATTACHMENT_GRAPH_ID}@{PHASE3_GRAPH_VERSION}"),
        format!("{SCREENSHOT_GRAPH_ID}@{PHASE3_GRAPH_VERSION}"),
    ])
}

pub fn run_phase3_upload_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    crate::sese_core::run_cached_plan(upload_plan(), request)
}

pub fn run_phase3_attachment_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    crate::sese_core::run_cached_plan(attachment_plan(), request)
}

pub fn run_phase3_screenshot_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    crate::sese_core::run_cached_plan(screenshot_plan(), request)
}

struct FileTransferValidateUpload;

impl Operator for FileTransferValidateUpload {
    fn name(&self) -> &'static str {
        "daemon.file_transfer.validate_upload"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let values = inputs(input);
        let intent = obj(values.first().cloned().unwrap_or_default());
        let policy = obj(values.get(1).cloned().unwrap_or_default());
        let upload_id = get_str(&intent, "uploadId").to_string();
        if upload_id.is_empty() {
            return Err("upload intent requires uploadId".into());
        }
        if !get_bool(&policy, "allowUpload") {
            return Err("upload denied by transfer policy".into());
        }
        let (segment_index, total_chunks) = chunk_position(&intent)?;
        Ok(json!({
            "uploadId": upload_id,
            "segmentIndex": segment_index,
            "totalChunks": total_chunks,
            "data": intent.get("data").cloned().unwrap_or_else(|| json!("")),
            "state": "validated",
        }))
    }
}

struct FileTransferUploadSegment;

impl Operator for FileTransferUploadSegment {
    fn name(&self) -> &'static str {
        "daemon.file_transfer.upload_segment"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let validation = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "uploadId": get_str(&validation, "uploadId"),
            "segmentIndex": validation.get("segmentIndex").cloned().unwrap_or_else(|| json!(0)),
            "totalChunks": validation.get("totalChunks").cloned().unwrap_or_else(|| json!(1)),
            "acked": true,
            "state": "acked",
        }))
    }
}

struct FileTransferUploadAck;

impl Operator for FileTransferUploadAck {
    fn name(&self) -> &'static str {
        "daemon.file_transfer.upload_ack"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let ack = obj(inputs(input).first().cloned().unwrap_or_default());
        if !get_bool(&ack, "acked") {
            return Err("upload segment was not acked".into());
        }
        let (segment_index, total_chunks) = chunk_position(&ack)?;
        let complete = segment_index + 1 == total_chunks;
        let window_chunks = file_transfer_upload_window_chunks()?;
        Ok(json!({
            "uploadId": get_str(&ack, "uploadId"),
            "segmentIndex": segment_index,
            "totalChunks": total_chunks,
            "windowChunks": window_chunks,
            "complete": complete,
            "state": if complete { "complete" } else { "in-progress" },
        }))
    }
}

struct AttachmentValidate;

impl Operator for AttachmentValidate {
    fn name(&self) -> &'static str {
        "daemon.attachment_delivery.validate"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let values = inputs(input);
        let request = obj(values.first().cloned().unwrap_or_default());
        let policy = obj(values.get(1).cloned().unwrap_or_default());
        let attachment_id = get_str(&request, "attachmentId").to_string();
        let target_device_id = get_str(&request, "targetDeviceId").to_string();
        if attachment_id.is_empty() || target_device_id.is_empty() {
            return Err("attachment request requires attachmentId and targetDeviceId".into());
        }
        if !is_valid_attachment_id(&attachment_id) {
            return Err("invalid attachment id".into());
        }
        if !get_bool(&policy, "allowDelivery") {
            return Err("attachment delivery denied by policy".into());
        }
        Ok(json!({
            "attachmentId": attachment_id.trim(),
            "targetDeviceId": target_device_id,
            "state": "validated",
        }))
    }
}

struct AttachmentEnqueue;

impl Operator for AttachmentEnqueue {
    fn name(&self) -> &'static str {
        "daemon.attachment_delivery.enqueue"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let validation = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "attachmentId": get_str(&validation, "attachmentId"),
            "targetDeviceId": get_str(&validation, "targetDeviceId"),
            "enqueued": true,
            "state": "enqueued",
        }))
    }
}

struct AttachmentDispatch;

impl Operator for AttachmentDispatch {
    fn name(&self) -> &'static str {
        "daemon.attachment_delivery.dispatch"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let enqueued = obj(inputs(input).first().cloned().unwrap_or_default());
        if !get_bool(&enqueued, "enqueued") {
            return Err("attachment must be enqueued before dispatch".into());
        }
        Ok(json!({
            "attachmentId": get_str(&enqueued, "attachmentId"),
            "targetDeviceId": get_str(&enqueued, "targetDeviceId"),
            "receiptId": format!("receipt-{}", get_str(&enqueued, "attachmentId")),
            "delivered": true,
            "state": "delivered",
        }))
    }
}

struct AttachmentPublishReceipt;

impl Operator for AttachmentPublishReceipt {
    fn name(&self) -> &'static str {
        "daemon.attachment_delivery.publish_receipt"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let receipt = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "attachmentId": get_str(&receipt, "attachmentId"),
            "receipt": receipt,
            "state": "published",
        }))
    }
}

struct RemoteScreenshotValidate;

impl Operator for RemoteScreenshotValidate {
    fn name(&self) -> &'static str {
        "terminal.remote_screenshot.validate"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let values = inputs(input);
        let request = obj(values.first().cloned().unwrap_or_default());
        let permission = obj(values.get(1).cloned().unwrap_or_default());
        let session_id = get_str(&request, "sessionId").to_string();
        if session_id.is_empty() {
            return Err("screenshot request requires sessionId".into());
        }
        if !get_bool(&permission, "allowScreenshot") {
            return Err("screenshot denied by permission policy".into());
        }
        Ok(json!({
            "sessionId": session_id,
            "bytes": request.get("bytes").cloned().unwrap_or_else(|| json!("")),
            "state": "validated",
        }))
    }
}

struct RemoteScreenshotCapture;

impl Operator for RemoteScreenshotCapture {
    fn name(&self) -> &'static str {
        "terminal.remote_screenshot.capture"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let validation = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "sessionId": get_str(&validation, "sessionId"),
            "bytes": validation.get("bytes").cloned().unwrap_or_else(|| json!("")),
            "state": "captured",
        }))
    }
}

struct RemoteScreenshotStore;

impl Operator for RemoteScreenshotStore {
    fn name(&self) -> &'static str {
        "terminal.remote_screenshot.store"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let captured = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "sessionId": get_str(&captured, "sessionId"),
            "bytes": captured.get("bytes").cloned().unwrap_or_else(|| json!("")),
            "state": "ready",
        }))
    }
}
