//! Quick-phrase cross-device sync operator (`/v1/quick-phrases`).
//!
//! Wire shape matches `QuickPhraseItem` in
//! `packages/shared/src/operators/clipboard-hub-chips.ts`: `shortcutCode`,
//! `updatedAtMs` and `deleted` (soft-delete tombstone) participate in an LWW
//! merge keyed by `phraseId` + `updatedAtMs`, so any device may push partial or
//! full snapshots and converge idempotently.

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use crate::operators::public_v1::{atomic_write_file, now_ms, PublicV1Runtime};
use crate::skeleton::public_v1_http::unauthorized;

pub const QUICK_PHRASES_FILE_NAME: &str = "quick-phrases.json";
pub const QUICK_PHRASE_TOMBSTONE_RETENTION_MS: u64 = 30 * 24 * 60 * 60 * 1000;
pub const QUICK_PHRASE_MAX_ITEMS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickPhraseRecord {
    pub phrase_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shortcut_code: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted: Option<bool>,
}

fn parse_iso_ms(iso: &str) -> u64 {
    chrono::DateTime::parse_from_rfc3339(iso)
        .map(|parsed| parsed.timestamp_millis().max(0) as u64)
        .unwrap_or(0)
}

/// Backfill `updatedAtMs` for records persisted before the LWW field existed
/// and normalize optional fields without ever dropping a valid `phraseId`.
pub fn normalize_quick_phrase_record(mut record: QuickPhraseRecord) -> QuickPhraseRecord {
    record.phrase_id = record.phrase_id.trim().to_string();
    record.shortcut_code = record
        .shortcut_code
        .map(|code| code.trim().to_string())
        .filter(|code| !code.is_empty());
    record.updated_at_ms = (record.updated_at_ms > 0)
        .then_some(record.updated_at_ms)
        .unwrap_or_else(|| {
            let from_updated = parse_iso_ms(&record.updated_at);
            (from_updated > 0)
                .then_some(from_updated)
                .unwrap_or_else(|| parse_iso_ms(&record.created_at))
        });
    record.deleted = (record.deleted == Some(true)).then_some(true);
    record
}

fn quick_phrase_tie_break(candidate: &QuickPhraseRecord, current: &QuickPhraseRecord) -> Ordering {
    candidate
        .updated_at
        .cmp(&current.updated_at)
        .then_with(|| candidate.title.cmp(&current.title))
        .then_with(|| candidate.content.cmp(&current.content))
}

pub fn quick_phrase_lww_wins(candidate: &QuickPhraseRecord, current: &QuickPhraseRecord) -> bool {
    (candidate.updated_at_ms != current.updated_at_ms)
        .then(|| candidate.updated_at_ms > current.updated_at_ms)
        .unwrap_or_else(|| quick_phrase_tie_break(candidate, current) == Ordering::Greater)
}

/// LWW merge by `phraseId` + `updatedAtMs`; tombstones take part so a stale
/// replica can never resurrect a deleted phrase.
pub fn merge_quick_phrases(
    existing: &[QuickPhraseRecord],
    incoming: Vec<QuickPhraseRecord>,
) -> Vec<QuickPhraseRecord> {
    let mut by_id: BTreeMap<String, QuickPhraseRecord> = existing
        .iter()
        .cloned()
        .map(|record| (record.phrase_id.clone(), record))
        .collect();
    incoming
        .into_iter()
        .map(normalize_quick_phrase_record)
        .filter(|record| !record.phrase_id.is_empty())
        .for_each(|record| {
            by_id
                .entry(record.phrase_id.clone())
                .and_modify(|current| {
                    *current = quick_phrase_lww_wins(&record, current)
                        .then(|| record.clone())
                        .unwrap_or_else(|| current.clone());
                })
                .or_insert(record);
        });
    let mut merged: Vec<QuickPhraseRecord> = by_id.into_values().collect();
    merged.sort_by(|left, right| {
        right
            .updated_at_ms
            .cmp(&left.updated_at_ms)
            .then_with(|| left.phrase_id.cmp(&right.phrase_id))
    });
    merged.truncate(QUICK_PHRASE_MAX_ITEMS);
    merged
}

fn is_expired_tombstone(record: &QuickPhraseRecord, at_ms: u64) -> bool {
    (record.deleted == Some(true))
        .then(|| at_ms.saturating_sub(record.updated_at_ms) > QUICK_PHRASE_TOMBSTONE_RETENTION_MS)
        .unwrap_or(false)
}

pub fn prune_quick_phrase_tombstones(
    records: Vec<QuickPhraseRecord>,
    at_ms: u64,
) -> Vec<QuickPhraseRecord> {
    records
        .into_iter()
        .filter(|record| !is_expired_tombstone(record, at_ms))
        .collect()
}

pub fn visible_quick_phrases(records: &[QuickPhraseRecord]) -> Vec<QuickPhraseRecord> {
    records
        .iter()
        .filter(|record| record.deleted != Some(true))
        .cloned()
        .collect()
}

pub fn quick_phrases_path(rt: &PublicV1Runtime) -> std::path::PathBuf {
    rt.zterm_dir.join(QUICK_PHRASES_FILE_NAME)
}

pub fn load_quick_phrases_from_path(path: &Path) -> Vec<QuickPhraseRecord> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<QuickPhraseRecord>>(&raw).ok())
        .map(|records| {
            records
                .into_iter()
                .map(normalize_quick_phrase_record)
                .filter(|record| !record.phrase_id.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub fn load_quick_phrases(rt: &PublicV1Runtime) -> Vec<QuickPhraseRecord> {
    load_quick_phrases_from_path(&quick_phrases_path(rt))
}

fn save_quick_phrases(path: &Path, records: &[QuickPhraseRecord]) -> std::io::Result<()> {
    let payload = serde_json::to_string_pretty(records).unwrap_or_else(|_| "[]".to_string());
    atomic_write_file(path, &format!("{payload}\n"), true)
}

fn extract_incoming_phrases(body: &Value) -> Result<Vec<QuickPhraseRecord>, String> {
    let list = body.get("phrases").cloned().unwrap_or_else(|| body.clone());
    serde_json::from_value::<Vec<QuickPhraseRecord>>(list)
        .map_err(|err| format!("phrases payload is invalid: {err}"))
}

fn bad_request(code: &str, message: String) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "ok": false, "code": code, "message": message })),
    )
        .into_response()
}

fn put_quick_phrases(rt: &PublicV1Runtime, body: &Value) -> Response {
    let path = quick_phrases_path(rt);
    extract_incoming_phrases(body)
        .and_then(|incoming| {
            let merged = prune_quick_phrase_tombstones(
                merge_quick_phrases(&load_quick_phrases_from_path(&path), incoming),
                now_ms(),
            );
            save_quick_phrases(&path, &merged)
                .map(|_| merged)
                .map_err(|err| format!("quick phrases write failed: {err}"))
        })
        .map(|merged| {
            rt.emit_sse(
                None,
                "quick_phrases_updated",
                json!({ "phrases": merged, "updatedAtMs": now_ms() }),
            );
            Json(json!({ "ok": true, "phrases": merged })).into_response()
        })
        .unwrap_or_else(|message| bad_request("invalid_quick_phrases", message))
}

pub async fn handle_quick_phrases_get(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
) -> Response {
    rt.is_local_authorized(&headers, None)
        .then(|| {
            let phrases = load_quick_phrases(&rt);
            Json(json!({ "ok": true, "phrases": phrases })).into_response()
        })
        .unwrap_or_else(unauthorized)
}

pub async fn handle_quick_phrases_put(
    State(rt): State<Arc<PublicV1Runtime>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    rt.is_local_authorized(&headers, None)
        .then(|| put_quick_phrases(&rt, &body))
        .unwrap_or_else(unauthorized)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(phrase_id: &str, title: &str, updated_at_ms: u64) -> QuickPhraseRecord {
        QuickPhraseRecord {
            phrase_id: phrase_id.to_string(),
            title: title.to_string(),
            content: format!("content-{title}"),
            shortcut_code: None,
            created_at: "2026-12-17T00:00:00.000Z".to_string(),
            updated_at: format!("2026-12-17T00:00:{:02}.000Z", (updated_at_ms / 1000) % 60),
            updated_at_ms,
            deleted: None,
        }
    }

    #[test]
    fn lww_merge_is_idempotent_and_tombstone_safe() {
        let base = record("p1", "旧", 1000);
        let newer = record("p1", "新", 2000);
        let tombstone = QuickPhraseRecord {
            deleted: Some(true),
            updated_at_ms: 3000,
            ..record("p1", "旧", 3000)
        };

        let merged = merge_quick_phrases(&[base.clone()], vec![newer.clone()]);
        assert_eq!(merged, vec![newer.clone()]);
        assert_eq!(merge_quick_phrases(&merged, vec![newer.clone()]), merged);
        assert_eq!(merge_quick_phrases(&[newer.clone()], vec![base.clone()]), merged);

        let deleted = merge_quick_phrases(&[newer.clone()], vec![tombstone.clone()]);
        assert!(visible_quick_phrases(&deleted).is_empty());
        let stale_resurrect = merge_quick_phrases(&deleted, vec![newer.clone()]);
        assert!(visible_quick_phrases(&stale_resurrect).is_empty());
    }

    #[test]
    fn legacy_records_without_updated_at_ms_are_backfilled_from_iso() {
        let legacy: QuickPhraseRecord = serde_json::from_value(json!({
            "phraseId": "legacy-1",
            "title": "旧记录",
            "content": "hello",
            "createdAt": "2026-12-17T00:00:00.000Z",
            "updatedAt": "2026-12-17T00:01:00.000Z"
        }))
        .expect("legacy record");
        let normalized = normalize_quick_phrase_record(legacy);
        assert_eq!(normalized.updated_at_ms, 1_797_465_660_000);
        assert_eq!(normalized.shortcut_code, None);
        assert_eq!(normalized.deleted, None);
    }

    #[test]
    fn tombstones_expire_after_retention_window() {
        let tombstone = QuickPhraseRecord {
            deleted: Some(true),
            updated_at_ms: 10,
            ..record("gone", "已删除", 10)
        };
        let kept = prune_quick_phrase_tombstones(vec![tombstone.clone()], 10 + QUICK_PHRASE_TOMBSTONE_RETENTION_MS);
        assert_eq!(kept.len(), 1);
        let pruned = prune_quick_phrase_tombstones(vec![tombstone], 10 + QUICK_PHRASE_TOMBSTONE_RETENTION_MS + 1);
        assert!(pruned.is_empty());
    }
}