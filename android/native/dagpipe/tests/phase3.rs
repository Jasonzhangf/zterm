use serde_json::{json, Value};
use zterm_dagpipe::phase3_core::*;

fn run_upload(input: Value) -> Value {
    run_phase3_upload_json(input.to_string()).expect("upload json")
}

fn run_attachment(input: Value) -> Value {
    run_phase3_attachment_json(input.to_string()).expect("attachment json")
}

fn run_screenshot(input: Value) -> Value {
    run_phase3_screenshot_json(input.to_string()).expect("screenshot json")
}

#[test]
fn compiles_phase3_graphs() {
    let graphs = compile_phase3_graphs().expect("phase 3 graphs compile");
    assert_eq!(
        graphs,
        vec![
            "daemon.file_transfer_upload@0.1",
            "daemon.attachment_delivery@0.1",
            "terminal.remote_screenshot@0.1",
        ]
    );
}


#[test]
fn upload_segment_ack_completes_transfer() {
    let result = run_upload(json!({
        "execution_id": "phase3-upload",
        "attempt_id": "1",
        "inputs": {
            "arc.upload_intent": { "uploadId": "up-1", "segmentIndex": 0, "totalChunks": 1, "data": "abc" },
            "arc.transfer_policy": { "allowUpload": true },
        },
    }));
    assert_eq!(result["ok"], true);
    assert_eq!(result["outputs"]["arc.upload_complete"]["complete"], true);
}

#[test]
fn upload_ack_completes_only_on_exact_final_total_chunks() {
    let result = run_upload(json!({
        "execution_id": "phase3-upload-multi-window",
        "attempt_id": "1",
        "inputs": {
            "arc.upload_intent": { "uploadId": "up-mw", "segmentIndex": 11, "totalChunks": 12, "data": "abc" },
            "arc.transfer_policy": { "allowUpload": true },
        },
    }));
    assert_eq!(result["ok"], true);
    assert_eq!(result["outputs"]["arc.upload_complete"]["complete"], true);
}

#[test]
fn upload_ack_stays_in_progress_before_exact_total_chunks() {
    let result = run_upload(json!({
        "execution_id": "phase3-upload-in-progress",
        "attempt_id": "1",
        "inputs": {
            "arc.upload_intent": { "uploadId": "up-2", "segmentIndex": 7, "totalChunks": 12, "data": "abc" },
            "arc.transfer_policy": { "allowUpload": true },
        },
    }));
    assert_eq!(result["ok"], true);
    assert_eq!(result["outputs"]["arc.upload_complete"]["complete"], false);
    assert_eq!(
        result["outputs"]["arc.upload_complete"]["state"],
        "in-progress"
    );
}

#[test]
fn upload_rejects_segment_index_at_or_above_total_chunks() {
    for segment_index in [12, 13] {
        let result = run_upload(json!({
            "execution_id": format!("phase3-upload-overshoot-{segment_index}"),
            "attempt_id": "1",
            "inputs": {
                "arc.upload_intent": {
                    "uploadId": "up-overshoot",
                    "segmentIndex": segment_index,
                    "totalChunks": 12,
                    "data": "abc",
                },
                "arc.transfer_policy": { "allowUpload": true },
            },
        }));
        assert_eq!(result["ok"], false);
        assert!(result["error"]
            .as_str()
            .unwrap()
            .contains("out of range for totalChunks 12"));
    }
}

#[test]
fn upload_rejects_non_integer_or_zero_chunk_fields() {
    for intent in [
        json!({ "uploadId": "up-1", "segmentIndex": -1, "totalChunks": 1, "data": "abc" }),
        json!({ "uploadId": "up-1", "segmentIndex": 1.5, "totalChunks": 1, "data": "abc" }),
        json!({ "uploadId": "up-1", "segmentIndex": "0", "totalChunks": 1, "data": "abc" }),
        json!({ "uploadId": "up-1", "segmentIndex": 0, "totalChunks": -1, "data": "abc" }),
        json!({ "uploadId": "up-1", "segmentIndex": 0, "totalChunks": 0, "data": "abc" }),
        json!({ "uploadId": "up-1", "segmentIndex": 0, "totalChunks": "1", "data": "abc" }),
    ] {
        let result = run_upload(json!({
            "execution_id": "phase3-upload-invalid-chunk-shape",
            "attempt_id": "1",
            "inputs": {
                "arc.upload_intent": intent,
                "arc.transfer_policy": { "allowUpload": true },
            },
        }));
        assert_eq!(result["ok"], false);
        assert!(
            result["error"]
                .as_str()
                .unwrap()
                .contains("must be a non-negative integer")
                || result["error"]
                    .as_str()
                    .unwrap()
                    .contains("totalChunks must be at least 1")
        );
    }
}

#[test]
fn upload_denied_when_policy_forbids_upload() {
    let result = run_upload(json!({
        "execution_id": "phase3-upload-deny",
        "attempt_id": "1",
        "inputs": {
            "arc.upload_intent": { "uploadId": "up-1" },
            "arc.transfer_policy": { "allowUpload": false },
        },
    }));
    assert_eq!(result["ok"], false);
}

#[test]
fn attachment_delivery_receipt_is_not_client_consumption() {
    let result = run_attachment(json!({
        "execution_id": "phase3-attachment",
        "attempt_id": "1",
        "inputs": {
            "arc.attachment_delivery_request": { "attachmentId": "att_12345678-1234-1234-1234-123456789abc", "targetDeviceId": "dev-1" },
            "arc.attachment_policy": { "allowDelivery": true },
        },
    }));
    assert_eq!(result["ok"], true);
    let delivery = &result["outputs"]["arc.attachment_delivery_result"];
    assert_eq!(delivery["state"], "published");
    assert_eq!(delivery["receipt"]["state"], "delivered");
}

#[test]
fn attachment_rejects_malformed_id_like_ts_validate_attachment_id() {
    let result = run_attachment(json!({
        "execution_id": "phase3-attachment-invalid-id",
        "attempt_id": "1",
        "inputs": {
            "arc.attachment_delivery_request": { "attachmentId": "att-1", "targetDeviceId": "dev-1" },
            "arc.attachment_policy": { "allowDelivery": true },
        },
    }));
    assert_eq!(result["ok"], false);
}

#[test]
fn attachment_accepts_uppercase_prefix_like_ts_validate_attachment_id() {
    let result = run_attachment(json!({
        "execution_id": "phase3-attachment-uppercase-id",
        "attempt_id": "1",
        "inputs": {
            "arc.attachment_delivery_request": { "attachmentId": "ATT_12345678-1234-1234-1234-123456789abc", "targetDeviceId": "dev-1" },
            "arc.attachment_policy": { "allowDelivery": true },
        },
    }));
    assert_eq!(result["ok"], true);
    assert_eq!(
        result["outputs"]["arc.attachment_delivery_result"]["state"],
        "published"
    );
}

#[test]
fn attachment_denied_when_policy_forbids_delivery() {
    let result = run_attachment(json!({
        "execution_id": "phase3-attachment-deny",
        "attempt_id": "1",
        "inputs": {
            "arc.attachment_delivery_request": {
                "attachmentId": "att_12345678-1234-1234-1234-123456789abc",
                "targetDeviceId": "dev-1",
            },
            "arc.attachment_policy": { "allowDelivery": false },
        },
    }));
    assert_eq!(result["ok"], false);
}

#[test]
fn screenshot_capture_stores_result() {
    let result = run_screenshot(json!({
        "execution_id": "phase3-screenshot",
        "attempt_id": "1",
        "inputs": {
            "arc.screenshot_request": { "sessionId": "sess-1", "bytes": "png-bytes" },
            "arc.screenshot_permission": { "allowScreenshot": true },
        },
    }));
    assert_eq!(result["ok"], true);
    assert_eq!(result["outputs"]["arc.screenshot_result"]["state"], "ready");
    assert_eq!(
        result["outputs"]["arc.screenshot_result"]["bytes"],
        "png-bytes"
    );
}

#[test]
fn screenshot_denied_when_permission_missing() {
    let result = run_screenshot(json!({
        "execution_id": "phase3-screenshot-deny",
        "attempt_id": "1",
        "inputs": {
            "arc.screenshot_request": { "sessionId": "sess-1" },
            "arc.screenshot_permission": { "allowScreenshot": false },
        },
    }));
    assert_eq!(result["ok"], false);
}
