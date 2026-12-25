// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
use zterm_chip_wrapper::zterm_chips_typed;
use crate::skeleton::protocol::OutboundFrame;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

use pipeline_runtime::ontology::CompositeChip;

/// Typed cold policy table for the delivery enqueue and receipt circuits.
/// Every discrete limit or default the delivery chips read comes from this
/// table instead of a hot-path literal.
pub(crate) struct DeliveryPolicyTable {
    pub ttl_seconds: i64,
    pub max_inline_preview_bytes: usize,
    pub default_sender_agent_id: &'static str,
    pub default_sender_name: &'static str,
    pub broadcast_target: &'static str,
    pub receipt_non_empty_payload: bool,
}

pub(crate) const DELIVERY_POLICY_TABLE: DeliveryPolicyTable = DeliveryPolicyTable {
    ttl_seconds: 48 * 3600,
    max_inline_preview_bytes: 512 * 1024,
    default_sender_agent_id: "zterm-cli",
    default_sender_name: "zterm CLI",
    broadcast_target: "*",
    receipt_non_empty_payload: true,
};

/// Cold slot of the delivery circuits: the policy table plus the manager handle
/// that owns the queue and blob store.
pub(crate) struct DeliveryColdCtx<'a> {
    pub mgr: &'a DeliveryManager,
    pub policy: &'a DeliveryPolicyTable,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn sanitize_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == '\0' || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file.bin".to_string()
    } else {
        cleaned
    }
}

fn infer_mime_type(file_name: &str, explicit: Option<&str>) -> String {
    if let Some(m) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return m.to_string();
    }
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "txt" | "md" | "log" | "csv" => "text/plain; charset=utf-8",
        "zip" => "application/zip",
        "tar" | "gz" | "tgz" => "application/gzip",
        "apk" => "application/vnd.android.package-archive",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
    .to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceDeliveryReceipt {
    pub preview_status: String,
    pub original_status: String,
    pub delivered_at: Option<String>,
    pub acked_at: Option<String>,
}

impl Default for DeviceDeliveryReceipt {
    fn default() -> Self {
        Self {
            preview_status: "pending".to_string(),
            original_status: "pending".to_string(),
            delivered_at: None,
            acked_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryRecord {
    pub attachment_id: String,
    pub client_request_id: Option<String>,
    pub kind: String,
    pub file_name: String,
    pub mime_type: String,
    pub sender_agent_id: String,
    pub sender_name: String,
    pub source_session: Option<String>,
    pub message: Option<String>,
    pub target_device_ids: Vec<String>,
    pub original_size: u64,
    pub preview_size: u64,
    pub original_sha256: String,
    pub preview_sha256: String,
    pub created_at: String,
    pub expires_at: String,
    pub expires_at_unix: i64,
    pub receipts: HashMap<String, DeviceDeliveryReceipt>,
}

impl DeliveryRecord {
    fn matches_device(&self, device_id: &str) -> bool {
        if self.target_device_ids.is_empty() {
            return true;
        }
        let target_norm = device_id.trim().to_ascii_lowercase();
        self.target_device_ids.iter().any(|t| {
            let tn = t.trim().to_ascii_lowercase();
            tn == "*" || tn == "all" || (!target_norm.is_empty() && tn == target_norm)
        })
    }

    fn is_pending_for(&self, device_id: &str) -> bool {
        if !self.matches_device(device_id) {
            return false;
        }
        match self.receipts.get(device_id) {
            Some(r) => r.preview_status != "acknowledged" && r.original_status != "acknowledged",
            None => true,
        }
    }

    fn to_pending_wire_item(&self) -> Value {
        let mut obj = json!({
            "attachmentId": self.attachment_id,
            "kind": "image",
            "senderName": self.sender_name,
            "fileName": self.file_name,
            "mimeType": self.mime_type,
            "previewSize": self.preview_size,
            "originalSize": self.original_size,
            "createdAt": self.created_at,
            "expiresAt": self.expires_at,
        });
        if let Some(ref sess) = self.source_session {
            obj["sourceSession"] = json!(sess);
        }
        if let Some(ref msg) = self.message {
            obj["message"] = json!(msg);
        }
        obj
    }

    fn to_history_wire_item(&self, device_id: &str) -> Value {
        let receipt = self.receipts.get(device_id);
        let preview_status = receipt
            .map(|r| r.preview_status.as_str())
            .unwrap_or("pending");
        let original_status = receipt
            .map(|r| r.original_status.as_str())
            .unwrap_or("pending");
        let mut obj = json!({
            "attachmentId": self.attachment_id,
            "kind": "image",
            "senderName": self.sender_name,
            "fileName": self.file_name,
            "mimeType": self.mime_type,
            "previewSize": self.preview_size,
            "originalSize": self.original_size,
            "createdAt": self.created_at,
            "expiresAt": self.expires_at,
            "previewStatus": preview_status,
            "originalStatus": original_status,
        });
        if let Some(ref sess) = self.source_session {
            obj["sourceSession"] = json!(sess);
        }
        if let Some(ref msg) = self.message {
            obj["message"] = json!(msg);
        }
        obj
    }

    fn summary_json(&self) -> Value {
        let acked_devices: Vec<&String> = self
            .receipts
            .iter()
            .filter(|(_, r)| r.preview_status == "acknowledged" || r.original_status == "acknowledged")
            .map(|(k, _)| k)
            .collect();
        let status = if !acked_devices.is_empty() {
            "delivered"
        } else {
            "queued"
        };
        json!({
            "attachmentId": self.attachment_id,
            "clientRequestId": self.client_request_id,
            "kind": self.kind,
            "fileName": self.file_name,
            "mimeType": self.mime_type,
            "senderAgentId": self.sender_agent_id,
            "senderName": self.sender_name,
            "sourceSession": self.source_session,
            "message": self.message,
            "targetDeviceIds": self.target_device_ids,
            "bytes": self.original_size,
            "sha256": self.original_sha256,
            "status": status,
            "ackedDevices": acked_devices,
            "receipts": self.receipts,
            "createdAt": self.created_at,
            "expiresAt": self.expires_at,
        })
    }
}

#[derive(Debug, Clone)]
pub struct DeliveryPushEvent {
    pub attachment_id: String,
    pub target_device_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueDeliveryRequest {
    pub file_name: Option<String>,
    pub mime_type: Option<String>,
    pub kind: Option<String>,
    pub data_base64: Option<String>,
    pub file_path: Option<String>,
    pub sender_agent_id: Option<String>,
    pub sender_name: Option<String>,
    pub source_session: Option<String>,
    pub client_request_id: Option<String>,
    pub target_device_ids: Option<Vec<String>>,
    pub message: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct PersistedDeliveryStore {
    records: Vec<DeliveryRecord>,
}

pub struct DeliveryManager {
    store_path: PathBuf,
    blobs_dir: PathBuf,
    records: Mutex<Vec<DeliveryRecord>>,
    push_tx: broadcast::Sender<DeliveryPushEvent>,
}

impl DeliveryManager {
    pub fn new(zterm_dir: &Path) -> Arc<Self> {
        let root = zterm_dir.join("deliveries");
        let blobs_dir = root.join("blobs");
        let _ = fs::create_dir_all(&blobs_dir);
        let store_path = root.join("queue.json");
        let initial_records = fs::read_to_string(&store_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<PersistedDeliveryStore>(&raw).ok())
            .map(|s| s.records)
            .unwrap_or_default();
        let (push_tx, _) = broadcast::channel(64);
        let mgr = Arc::new(Self {
            store_path,
            blobs_dir,
            records: Mutex::new(initial_records),
            push_tx,
        });
        mgr.prune_expired();
        mgr
    }

    pub fn subscribe_push(&self) -> broadcast::Receiver<DeliveryPushEvent> {
        self.push_tx.subscribe()
    }

    pub fn is_delivery_message(msg_type: &str) -> bool {
        matches!(
            crate::config::ontology::resolve_ws_route(msg_type),
            Ok(Some(route)) if route.domain == crate::config::ontology::WsRouteDomain::Delivery
        )
    }

    fn persist_locked(&self, records: &[DeliveryRecord]) {
        let payload = PersistedDeliveryStore {
            records: records.to_vec(),
        };
        if let Ok(json_str) = serde_json::to_string_pretty(&payload) {
            let tmp = self.store_path.with_extension("json.tmp");
            if fs::write(&tmp, json_str).is_ok() {
                let _ = fs::rename(&tmp, &self.store_path);
            }
        }
    }

    fn prune_expired(&self) {
        let now_unix = chrono::Utc::now().timestamp();
        let mut guard = self.records.lock().unwrap();
        let before = guard.len();
        let mut expired_ids = Vec::new();
        guard.retain(|rec| {
            if rec.expires_at_unix <= now_unix {
                expired_ids.push(rec.attachment_id.clone());
                false
            } else {
                true
            }
        });
        for id in expired_ids {
            let _ = fs::remove_file(self.blobs_dir.join(format!("{id}.orig")));
            let _ = fs::remove_file(self.blobs_dir.join(format!("{id}.preview")));
        }
        if guard.len() != before {
            self.persist_locked(&guard);
        }
    }

    pub fn enqueue(&self, req: EnqueueDeliveryRequest) -> Result<(DeliveryRecord, usize), String> {
        enqueue_pipeline().run(
            &DeliveryColdCtx {
                mgr: self,
                policy: &DELIVERY_POLICY_TABLE,
            },
            req,
        )
    }

    pub(crate) fn apply_receipt_transition(
        &self,
        attachment_id: &str,
        device_id: &str,
        op: crate::config::ontology::DeliveryOp,
        asset: &str,
    ) -> Result<(), String> {
        receipt_pipeline()
            .run(
                &DeliveryColdCtx {
                    mgr: self,
                    policy: &DELIVERY_POLICY_TABLE,
                },
                DeliveryReceiptRequest {
                    attachment_id: attachment_id.to_string(),
                    device_id: device_id.to_string(),
                    op,
                    asset: asset.to_string(),
                },
            )
            .map(|_| ())
    }

    pub fn build_pending_frame_for_device(&self, device_id: &str) -> Option<OutboundFrame> {
        self.prune_expired();
        let guard = self.records.lock().unwrap();
        let pending: Vec<Value> = guard
            .iter()
            .filter(|r| r.is_pending_for(device_id))
            .map(|r| r.to_pending_wire_item())
            .collect();
        if pending.is_empty() {
            return None;
        }
        Some(OutboundFrame::new(
            false,
            json!({
                "type": "mux-target-message",
                "payload": {
                    "message": {
                        "type": "pending-attachments",
                        "payload": {
                            "schemaVersion": 1,
                            "pending": pending,
                        }
                    }
                }
            })
            .to_string(),
        ))
    }

    pub fn handle_ws_delivery_message(
        &self,
        inner_type: &str,
        payload: &Value,
        registered_device_id: &mut Option<String>,
    ) -> Vec<OutboundFrame> {
        self.prune_expired();
        let wrap = |bulk: bool, msg: Value| OutboundFrame::new(
            bulk,
            json!({
                "type": "mux-target-message",
                "payload": { "message": msg }
            })
            .to_string(),
        );

        match inner_type {
            "pending-attachments-query" => {
                let device_id = payload
                    .get("deviceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default-client")
                    .to_string();
                *registered_device_id = Some(device_id.clone());
                let guard = self.records.lock().unwrap();
                let pending: Vec<Value> = guard
                    .iter()
                    .filter(|r| r.is_pending_for(&device_id))
                    .map(|r| r.to_pending_wire_item())
                    .collect();
                vec![wrap(
                    false,
                    json!({
                        "type": "pending-attachments",
                        "payload": {
                            "schemaVersion": 1,
                            "pending": pending,
                        }
                    }),
                )]
            }

            "attachment-history-query" => {
                let device_id = payload
                    .get("deviceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default-client")
                    .to_string();
                *registered_device_id = Some(device_id.clone());
                let guard = self.records.lock().unwrap();
                let items: Vec<Value> = guard
                    .iter()
                    .filter(|r| r.matches_device(&device_id))
                    .map(|r| r.to_history_wire_item(&device_id))
                    .collect();
                vec![wrap(
                    false,
                    json!({
                        "type": "attachment-history",
                        "payload": {
                            "schemaVersion": 1,
                            "items": items,
                        }
                    }),
                )]
            }

            "attachment-asset-request" => {
                let attachment_id = payload
                    .get("attachmentId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let device_id = payload
                    .get("deviceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default-client");
                let asset = payload
                    .get("asset")
                    .and_then(|v| v.as_str())
                    .unwrap_or("preview");

                let rec = {
                    let guard = self.records.lock().unwrap();
                    guard
                        .iter()
                        .find(|r| r.attachment_id == attachment_id)
                        .cloned()
                };
                let Some(rec) = rec else {
                    return vec![];
                };

                let (blob_path, sha) = if asset == "original" {
                    (
                        self.blobs_dir.join(format!("{}.orig", rec.attachment_id)),
                        rec.original_sha256.clone(),
                    )
                } else {
                    (
                        self.blobs_dir.join(format!("{}.preview", rec.attachment_id)),
                        rec.preview_sha256.clone(),
                    )
                };
                let Ok(bytes) = fs::read(&blob_path) else {
                    return vec![];
                };

                let _ = self.apply_receipt_transition(
                    &rec.attachment_id,
                    device_id,
                    crate::config::ontology::DeliveryOp::DeliverAsset,
                    asset,
                );

                vec![wrap(
                    true,
                    json!({
                        "type": "attachment-asset-data",
                        "payload": {
                            "attachmentId": rec.attachment_id,
                            "deviceId": device_id,
                            "asset": asset,
                            "dataBase64": BASE64.encode(&bytes),
                            "sha256": sha,
                            "mimeType": rec.mime_type,
                        }
                    }),
                )]
            }

            "attachment-receipt" => {
                let attachment_id = payload
                    .get("attachmentId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let device_id = payload
                    .get("deviceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default-client");
                let asset = payload
                    .get("asset")
                    .and_then(|v| v.as_str())
                    .unwrap_or("preview");

                let _ = self.apply_receipt_transition(
                    attachment_id,
                    device_id,
                    crate::config::ontology::DeliveryOp::AckReceipt,
                    asset,
                );
                vec![]
            }

            _ => vec![],
        }
    }

    pub fn handle_http_enqueue(&self, req: EnqueueDeliveryRequest) -> Response {
        match self.enqueue(req) {
            Ok((rec, online_clients)) => (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "attachmentId": rec.attachment_id,
                    "status": "queued",
                    "onlineClients": online_clients,
                    "delivery": rec.summary_json(),
                })),
            )
                .into_response(),
            Err(err) => (
                StatusCode::BAD_REQUEST,
                Json(json!({ "ok": false, "message": err })),
            )
                .into_response(),
        }
    }

    pub fn handle_http_list(&self) -> Response {
        self.prune_expired();
        let guard = self.records.lock().unwrap();
        let items: Vec<Value> = guard.iter().rev().map(|r| r.summary_json()).collect();
        Json(json!({
            "ok": true,
            "count": items.len(),
            "onlineClients": self.push_tx.receiver_count(),
            "deliveries": items,
        }))
        .into_response()
    }

    pub fn handle_http_get(&self, attachment_id: &str) -> Response {
        self.prune_expired();
        let guard = self.records.lock().unwrap();
        if let Some(rec) = guard.iter().find(|r| r.attachment_id == attachment_id) {
            Json(json!({
                "ok": true,
                "onlineClients": self.push_tx.receiver_count(),
                "delivery": rec.summary_json(),
            }))
            .into_response()
        } else {
            (
                StatusCode::NOT_FOUND,
                Json(json!({ "ok": false, "message": "delivery not found" })),
            )
                .into_response()
        }
    }
}


enum LoadedOrCachedDelivery {
    Cached(DeliveryRecord, usize),
    Fresh {
        req: EnqueueDeliveryRequest,
        bytes: Vec<u8>,
        inferred_name: Option<String>,
    },
}

enum AdmittedOrCachedDelivery {
    Cached(DeliveryRecord, usize),
    Admitted {
        req: EnqueueDeliveryRequest,
        bytes: Vec<u8>,
        inferred_name: Option<String>,
    },
}

enum WrittenOrCachedDelivery {
    Cached(DeliveryRecord, usize),
    BlobsWritten {
        record: DeliveryRecord,
        effective_targets: Vec<String>,
    },
}

fn chip_load_delivery_request(
    cold: &DeliveryColdCtx<'_>,
    req: EnqueueDeliveryRequest,
) -> Result<LoadedOrCachedDelivery, String> {
    let mgr = cold.mgr;
    mgr.prune_expired();

    if let Some(ref req_id) = req.client_request_id {
        let trimmed = req_id.trim();
        if !trimmed.is_empty() {
            let guard = mgr.records.lock().unwrap();
            if let Some(existing) = guard
                .iter()
                .find(|r| r.client_request_id.as_deref() == Some(trimmed))
            {
                return Ok(LoadedOrCachedDelivery::Cached(
                    existing.clone(),
                    mgr.push_tx.receiver_count(),
                ));
            }
        }
    }

    let (bytes, inferred_name) = if let Some(ref b64) = req.data_base64 {
        let decoded = BASE64
            .decode(b64.trim())
            .map_err(|e| format!("invalid dataBase64: {e}"))?;
        (decoded, None)
    } else if let Some(ref raw_path) = req.file_path {
        let expanded = crate::operators::transfer::expand_user_path(raw_path);
        let data = fs::read(&expanded)
            .map_err(|e| format!("failed to read file {}: {e}", expanded.display()))?;
        let fname = expanded
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string());
        (data, fname)
    } else {
        return Err("either filePath or dataBase64 is required".to_string());
    };

    Ok(LoadedOrCachedDelivery::Fresh {
        req,
        bytes,
        inferred_name,
    })
}

fn chip_admit_delivery(
    cold: &DeliveryColdCtx<'_>,
    loaded: LoadedOrCachedDelivery,
) -> Result<AdmittedOrCachedDelivery, String> {
    let mgr = cold.mgr;
    let LoadedOrCachedDelivery::Fresh {
        req,
        bytes,
        inferred_name,
    } = loaded
    else {
        let LoadedOrCachedDelivery::Cached(rec, count) = loaded else {
            unreachable!()
        };
        return Ok(AdmittedOrCachedDelivery::Cached(rec, count));
    };
    let chip = crate::config::ontology::delivery_chip().map_err(str::to_string)?;
    chip.transitions
        .transition(
            crate::config::ontology::DeliveryState::Missing,
            crate::config::ontology::DeliveryOp::Enqueue,
            &crate::config::ontology::DeliveryTransitionFacts {
                non_empty_payload: !bytes.is_empty(),
            },
        )
        .map_err(|e| {
            if e == "DELIVERY_EMPTY_PAYLOAD" {
                "cannot deliver an empty (0-byte) file".to_string()
            } else {
                e.to_string()
            }
        })?;
    let active_len = mgr.records.lock().unwrap().len();
    chip.population
        .check_count(active_len + 1)
        .map_err(str::to_string)?;

    Ok(AdmittedOrCachedDelivery::Admitted {
        req,
        bytes,
        inferred_name,
    })
}

fn chip_write_delivery_blobs(
    cold: &DeliveryColdCtx<'_>,
    admitted: AdmittedOrCachedDelivery,
) -> Result<WrittenOrCachedDelivery, String> {
    let mgr = cold.mgr;
    let policy = cold.policy;
    let AdmittedOrCachedDelivery::Admitted {
        req,
        bytes,
        inferred_name,
    } = admitted
    else {
        let AdmittedOrCachedDelivery::Cached(rec, count) = admitted else {
            unreachable!()
        };
        return Ok(WrittenOrCachedDelivery::Cached(rec, count));
    };
    let file_name = sanitize_filename(
        req.file_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(inferred_name.as_deref())
            .unwrap_or("file.bin"),
    );
    let mime_type = infer_mime_type(&file_name, req.mime_type.as_deref());
    let kind = req
        .kind
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            if mime_type.starts_with("image/") {
                "image".to_string()
            } else {
                "file".to_string()
            }
        });

    let attachment_id = format!("att-{}", uuid::Uuid::new_v4());
    let _ = fs::create_dir_all(&mgr.blobs_dir);
    let orig_path = mgr.blobs_dir.join(format!("{attachment_id}.orig"));
    fs::write(&orig_path, &bytes).map_err(|e| format!("failed to store delivery blob: {e}"))?;

    let orig_sha = sha256_hex(&bytes);
    let preview_is_orig =
        bytes.len() <= policy.max_inline_preview_bytes || mime_type.starts_with("image/");
    let preview_bytes: Cow<'_, [u8]> = if preview_is_orig {
        Cow::Borrowed(&bytes)
    } else {
        Cow::Owned(format!("zterm-file-preview:{}:{}:{}", file_name, mime_type, bytes.len()).into_bytes())
    };
    let preview_path = mgr.blobs_dir.join(format!("{attachment_id}.preview"));
    fs::write(&preview_path, preview_bytes.as_ref())
        .map_err(|e| format!("failed to store delivery preview: {e}"))?;
    let preview_sha = if preview_is_orig {
        orig_sha.clone()
    } else {
        sha256_hex(preview_bytes.as_ref())
    };

    let now = chrono::Utc::now();
    let expires = now + chrono::Duration::seconds(policy.ttl_seconds);
    let target_device_ids: Vec<String> = req
        .target_device_ids
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let effective_targets = if target_device_ids.is_empty() {
        vec![policy.broadcast_target.to_string()]
    } else {
        target_device_ids
    };

    let record = DeliveryRecord {
        attachment_id,
        client_request_id: req
            .client_request_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        kind,
        file_name,
        mime_type,
        sender_agent_id: req
            .sender_agent_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| policy.default_sender_agent_id.to_string()),
        sender_name: req
            .sender_name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| policy.default_sender_name.to_string()),
        source_session: req.source_session.filter(|s| !s.trim().is_empty()),
        message: req.message.filter(|s| !s.trim().is_empty()),
        target_device_ids: effective_targets.clone(),
        original_size: bytes.len() as u64,
        preview_size: preview_bytes.len() as u64,
        original_sha256: orig_sha,
        preview_sha256: preview_sha,
        created_at: now.to_rfc3339(),
        expires_at: expires.to_rfc3339(),
        expires_at_unix: expires.timestamp(),
        receipts: HashMap::new(),
    };

    Ok(WrittenOrCachedDelivery::BlobsWritten {
        record,
        effective_targets,
    })
}

fn chip_commit_delivery_queue(
    cold: &DeliveryColdCtx<'_>,
    written: WrittenOrCachedDelivery,
) -> Result<(DeliveryRecord, usize), String> {
    let mgr = cold.mgr;
    let WrittenOrCachedDelivery::BlobsWritten {
        record,
        effective_targets,
    } = written
    else {
        let WrittenOrCachedDelivery::Cached(rec, count) = written else {
            unreachable!()
        };
        return Ok((rec, count));
    };
    let chip = crate::config::ontology::delivery_chip().map_err(str::to_string)?;
    {
        let mut guard = mgr.records.lock().unwrap();
        chip.population
            .check_count(guard.len() + 1)
            .map_err(str::to_string)?;
        guard.push(record.clone());
        mgr.persist_locked(&guard);
    }

    let online_subscribers = mgr.push_tx.receiver_count();
    let _ = mgr.push_tx.send(DeliveryPushEvent {
        attachment_id: record.attachment_id.clone(),
        target_device_ids: effective_targets,
    });
    Ok((record, online_subscribers))
}

zterm_chips_typed!(
    enqueue_pipeline<'a>,
    CompositeChip<DeliveryColdCtx<'a>, EnqueueDeliveryRequest, (DeliveryRecord, usize)>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
    StaticChain::bind_chips(
        "daemon.delivery.enqueue",
        "request",
        "queued_delivery",
        [
            Chip::new(
                "load_request",
                "request",
                "loaded",
                Effect::Read,
                chip_load_delivery_request,
            ),
            Chip::new(
                "admit_and_check_population",
                "loaded",
                "admitted",
                Effect::Pure,
                chip_admit_delivery,
            ),
            Chip::new(
                "write_blobs",
                "admitted",
                "blobs_written",
                Effect::Write,
                chip_write_delivery_blobs,
            ),
            Chip::new(
                "commit_queue",
                "blobs_written",
                "queued_delivery",
                Effect::Write,
                chip_commit_delivery_queue,
            ),
        ],
    )
);

pub(crate) fn enqueue_inspection() -> pipeline_runtime::ontology::Inspection {
    enqueue_pipeline().inspect()
}

pub(crate) struct DeliveryReceiptRequest {
    attachment_id: String,
    device_id: String,
    op: crate::config::ontology::DeliveryOp,
    asset: String,
}

enum LoadedReceiptTarget {
    Missing,
    Found {
        req: DeliveryReceiptRequest,
        current: crate::config::ontology::DeliveryState,
    },
}

enum ApprovedReceiptTarget {
    Missing,
    Approved(DeliveryReceiptRequest),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeliveryReceiptOutcome {
    MissingAttachment,
    Committed,
}

fn chip_load_receipt_state(
    cold: &DeliveryColdCtx<'_>,
    req: DeliveryReceiptRequest,
) -> Result<LoadedReceiptTarget, String> {
    let mgr = cold.mgr;
    let guard = mgr.records.lock().unwrap();
    let Some(entry) = guard.iter().find(|r| r.attachment_id == req.attachment_id) else {
        return Ok(LoadedReceiptTarget::Missing);
    };
    let current = match entry.receipts.get(&req.device_id) {
        None => crate::config::ontology::DeliveryState::Queued,
        Some(r) if r.original_status == "acknowledged" || r.preview_status == "acknowledged" => {
            crate::config::ontology::DeliveryState::Acknowledged
        }
        Some(r) if r.delivered_at.is_some() => crate::config::ontology::DeliveryState::Delivered,
        Some(_) => crate::config::ontology::DeliveryState::Queued,
    };
    Ok(LoadedReceiptTarget::Found { req, current })
}

fn chip_decide_receipt_transition(
    cold: &DeliveryColdCtx<'_>,
    loaded: LoadedReceiptTarget,
) -> Result<ApprovedReceiptTarget, String> {
    let LoadedReceiptTarget::Found { req, current } = loaded else {
        return Ok(ApprovedReceiptTarget::Missing);
    };
    let chip = crate::config::ontology::delivery_chip().map_err(str::to_string)?;
    let _next = chip
        .transitions
        .transition(
            current,
            req.op,
            &crate::config::ontology::DeliveryTransitionFacts {
                non_empty_payload: cold.policy.receipt_non_empty_payload,
            },
        )
        .map_err(str::to_string)?;
    Ok(ApprovedReceiptTarget::Approved(req))
}

fn chip_commit_receipt(
    cold: &DeliveryColdCtx<'_>,
    approved: ApprovedReceiptTarget,
) -> Result<DeliveryReceiptOutcome, String> {
    let mgr = cold.mgr;
    let ApprovedReceiptTarget::Approved(req) = approved else {
        return Ok(DeliveryReceiptOutcome::MissingAttachment);
    };
    let mut guard = mgr.records.lock().unwrap();
    if let Some(entry) = guard
        .iter_mut()
        .find(|r| r.attachment_id == req.attachment_id)
    {
        let receipt = entry.receipts.entry(req.device_id).or_default();
        match req.op {
            crate::config::ontology::DeliveryOp::DeliverAsset => {
                receipt.delivered_at = Some(chrono::Utc::now().to_rfc3339());
            }
            crate::config::ontology::DeliveryOp::AckReceipt => {
                if req.asset == "original" {
                    receipt.original_status = "acknowledged".to_string();
                } else {
                    receipt.preview_status = "acknowledged".to_string();
                }
                receipt.acked_at = Some(chrono::Utc::now().to_rfc3339());
            }
            crate::config::ontology::DeliveryOp::Enqueue => {}
        }
        mgr.persist_locked(&guard);
        Ok(DeliveryReceiptOutcome::Committed)
    } else {
        Ok(DeliveryReceiptOutcome::MissingAttachment)
    }
}

zterm_chips_typed!(
    receipt_pipeline<'a>,
    CompositeChip<DeliveryColdCtx<'a>, DeliveryReceiptRequest, DeliveryReceiptOutcome>,
    pre {
use pipeline_runtime::ontology::{Chip, Effect, StaticChain};
    },
    StaticChain::bind_chips(
        "daemon.delivery.receipt",
        "request",
        "committed",
        [
            Chip::new(
                "load_state",
                "request",
                "loaded",
                Effect::Read,
                chip_load_receipt_state,
            ),
            Chip::new(
                "decide_transition",
                "loaded",
                "approved",
                Effect::Pure,
                chip_decide_receipt_transition,
            ),
            Chip::new(
                "commit_receipt",
                "approved",
                "committed",
                Effect::Write,
                chip_commit_receipt,
            ),
        ],
    )
);

pub(crate) fn receipt_inspection() -> pipeline_runtime::ontology::Inspection {
    receipt_pipeline().inspect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_queue_persists_across_restart_and_drains_on_online_query() {
        let tmp = std::env::temp_dir().join(format!("zterm-delivery-test-{}", uuid::Uuid::new_v4()));
        let sample_file = tmp.join("report.pdf");
        fs::create_dir_all(&tmp).unwrap();
        fs::write(&sample_file, b"%PDF-1.4 hello multi-device delivery").unwrap();

        let mgr1 = DeliveryManager::new(&tmp);
        let (rec, _) = mgr1
            .enqueue(EnqueueDeliveryRequest {
                file_name: None,
                mime_type: None,
                kind: None,
                data_base64: None,
                file_path: Some(sample_file.display().to_string()),
                sender_agent_id: Some("agent-1".to_string()),
                sender_name: Some("Antigravity".to_string()),
                source_session: Some("main".to_string()),
                client_request_id: Some("req-idempotent-1".to_string()),
                target_device_ids: Some(vec!["phone-a".to_string(), "macbook-b".to_string()]),
                message: Some("Build report attached".to_string()),
            })
            .expect("enqueue");

        // Idempotent retry returns the exact same attachmentId
        let (rec_dup, _) = mgr1
            .enqueue(EnqueueDeliveryRequest {
                file_name: None,
                mime_type: None,
                kind: None,
                data_base64: None,
                file_path: Some(sample_file.display().to_string()),
                sender_agent_id: None,
                sender_name: None,
                source_session: None,
                client_request_id: Some("req-idempotent-1".to_string()),
                target_device_ids: Some(vec!["phone-a".to_string()]),
                message: None,
            })
            .expect("idempotent");
        assert_eq!(rec.attachment_id, rec_dup.attachment_id);

        // Simulate daemon restart by loading a fresh DeliveryManager from disk
        drop(mgr1);
        let mgr2 = DeliveryManager::new(&tmp);

        // Phone-a comes online and queries pending attachments
        let mut reg_dev = None;
        let replies = mgr2.handle_ws_delivery_message(
            "pending-attachments-query",
            &json!({ "deviceId": "phone-a" }),
            &mut reg_dev,
        );
        assert_eq!(replies.len(), 1);
        assert!(replies[0].text.contains(&rec.attachment_id));
        assert!(replies[0].text.contains("report.pdf"));

        // Phone-a fetches original asset
        let asset_replies = mgr2.handle_ws_delivery_message(
            "attachment-asset-request",
            &json!({ "attachmentId": rec.attachment_id, "deviceId": "phone-a", "asset": "original" }),
            &mut reg_dev,
        );
        assert_eq!(asset_replies.len(), 1);
        assert!(asset_replies[0].text.contains("attachment-asset-data"));

        // Phone-a sends receipt -> no longer pending for phone-a, still pending for macbook-b!
        let _ = mgr2.handle_ws_delivery_message(
            "attachment-receipt",
            &json!({ "attachmentId": rec.attachment_id, "deviceId": "phone-a", "asset": "original", "sha256": rec.original_sha256 }),
            &mut reg_dev,
        );
        assert!(mgr2.build_pending_frame_for_device("phone-a").is_none());
        assert!(mgr2.build_pending_frame_for_device("macbook-b").is_some());

        let _ = fs::remove_dir_all(&tmp);
    }
}
