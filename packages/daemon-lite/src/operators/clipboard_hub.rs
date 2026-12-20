use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::operators::public_v1::{now_ms, PublicV1Runtime};

pub const MAX_CLIPBOARD_HUB_ITEMS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHubItem {
    pub entry_id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_png_base64: Option<String>,
    pub content_hash: String,
    pub source_device: String,
    pub created_at: String,
    pub updated_at_ms: u64,
    pub shared: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardHubUpsertBody {
    pub entry_id: Option<String>,
    pub kind: Option<String>,
    pub text: Option<String>,
    pub image_png_base64: Option<String>,
    pub content_hash: Option<String>,
    pub source_device: Option<String>,
}

pub fn compute_clipboard_content_hash(
    kind: &str,
    text: Option<&str>,
    image_png_base64: Option<&str>,
) -> String {
    let payload = if kind == "image" {
        image_png_base64.unwrap_or("")
    } else {
        text.unwrap_or("")
    };
    if payload.is_empty() {
        return String::new();
    }
    let mut hasher = Sha256::new();
    hasher.update(kind.as_bytes());
    hasher.update(b":");
    hasher.update(payload.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().take(12).map(|b| format!("{b:02x}")).collect();
    format!("{kind}:{}:{hex}", payload.len())
}

pub fn upsert_clipboard_hub_item(
    items: &mut Vec<ClipboardHubItem>,
    incoming: ClipboardHubItem,
    max_items: usize,
) -> (ClipboardHubItem, bool) {
    let mut deduped = false;
    items.retain(|existing| {
        let same_id = existing.entry_id == incoming.entry_id;
        let same_hash = !incoming.content_hash.is_empty()
            && existing.content_hash == incoming.content_hash;
        let same_body = existing.kind == incoming.kind
            && if incoming.kind == "image" {
                existing.image_png_base64 == incoming.image_png_base64
            } else {
                existing.text == incoming.text
            };
        if same_id || same_hash || same_body {
            deduped = true;
            false
        } else {
            true
        }
    });
    items.insert(0, incoming.clone());
    if items.len() > max_items {
        items.truncate(max_items);
    }
    (incoming, deduped)
}

pub async fn handle_items_list(rt: &PublicV1Runtime) -> Response {
    let items = rt.clipboard_hub_items.read().await.clone();
    let latest = items.first().cloned();
    let updated_at_ms = latest.as_ref().map(|item| item.updated_at_ms).unwrap_or(0);
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "items": items,
            "latest": latest,
            "updatedAtMs": updated_at_ms,
        })),
    )
        .into_response()
}

pub async fn handle_items_upsert(
    rt: &PublicV1Runtime,
    body: ClipboardHubUpsertBody,
) -> Response {
    let kind = body
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|k| *k == "text" || *k == "image")
        .unwrap_or_else(|| {
            if body
                .image_png_base64
                .as_deref()
                .is_some_and(|v| !v.trim().is_empty())
            {
                "image"
            } else {
                "text"
            }
        })
        .to_string();

    let text = if kind == "text" {
        body.text.filter(|v| !v.is_empty())
    } else {
        None
    };
    let image_png_base64 = if kind == "image" {
        body.image_png_base64.filter(|v| !v.trim().is_empty())
    } else {
        None
    };

    if text.is_none() && image_png_base64.is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "code": "empty_clipboard_payload",
                "message": "text or imagePngBase64 is required",
            })),
        )
            .into_response();
    }

    let content_hash = body
        .content_hash
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            compute_clipboard_content_hash(
                &kind,
                text.as_deref(),
                image_png_base64.as_deref(),
            )
        });
    let now = now_ms();
    let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let source_device = body
        .source_device
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(rt.daemon_host_id.as_str())
        .to_string();
    let entry_id = body
        .entry_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("clip-{}", uuid::Uuid::new_v4()));

    let incoming = ClipboardHubItem {
        entry_id,
        kind,
        text,
        image_png_base64,
        content_hash,
        source_device,
        created_at,
        updated_at_ms: now,
        shared: true,
    };

    let (item, deduped, snapshot) = {
        let mut guard = rt.clipboard_hub_items.write().await;
        let (saved, deduped) = upsert_clipboard_hub_item(&mut guard, incoming, MAX_CLIPBOARD_HUB_ITEMS);
        (saved, deduped, guard.clone())
    };

    let event_payload: Value = json!({
        "item": item,
        "deduped": deduped,
        "updatedAtMs": item.updated_at_ms,
    });
    rt.emit_sse(None, "clipboard_hub_item", event_payload);

    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "item": item,
            "items": snapshot,
            "deduped": deduped,
        })),
    )
        .into_response()
}

pub async fn handle_item_delete(rt: &PublicV1Runtime, entry_id: &str) -> Response {
    let snapshot = {
        let mut guard = rt.clipboard_hub_items.write().await;
        guard.retain(|item| item.entry_id != entry_id);
        guard.clone()
    };
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "items": snapshot,
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_identical_entries_and_caps_ring_buffer() {
        let mut items = Vec::new();
        let first = ClipboardHubItem {
            entry_id: "c1".to_string(),
            kind: "text".to_string(),
            text: Some("hello".to_string()),
            image_png_base64: None,
            content_hash: "text:5:abc".to_string(),
            source_device: "mac".to_string(),
            created_at: "2026-12-20T00:00:00Z".to_string(),
            updated_at_ms: 1000,
            shared: true,
        };
        let (_, d1) = upsert_clipboard_hub_item(&mut items, first, 2);
        assert!(!d1);
        assert_eq!(items.len(), 1);

        let duplicate = ClipboardHubItem {
            entry_id: "c2".to_string(),
            kind: "text".to_string(),
            text: Some("hello".to_string()),
            image_png_base64: None,
            content_hash: "text:5:abc".to_string(),
            source_device: "phone".to_string(),
            created_at: "2026-12-20T00:00:01Z".to_string(),
            updated_at_ms: 2000,
            shared: true,
        };
        let (saved, d2) = upsert_clipboard_hub_item(&mut items, duplicate, 2);
        assert!(d2);
        assert_eq!(items.len(), 1);
        assert_eq!(saved.entry_id, "c2");

        let img = ClipboardHubItem {
            entry_id: "c3".to_string(),
            kind: "image".to_string(),
            text: None,
            image_png_base64: Some("iVBORw0KGgo=".to_string()),
            content_hash: "image:12:def".to_string(),
            source_device: "win".to_string(),
            created_at: "2026-12-20T00:00:02Z".to_string(),
            updated_at_ms: 3000,
            shared: true,
        };
        upsert_clipboard_hub_item(&mut items, img, 2);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].entry_id, "c3");
    }
}
