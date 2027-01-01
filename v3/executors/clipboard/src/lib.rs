//! Pure native clipboard hub relay executor shell (`zterm-v3-exec-clipboard`).
//!
//! Manages the bounded deduplication ring cursor and breaker state while delegating
//! relay protocol validation, idempotent deduplication, DLQ flagging, marker
//! classification, alias canonicalization, and snapshot diffing to `zterm_v3_l1_file_hub`.

use pipeline_runtime::operators::{
    fold::KeyedDiffEntry,
    ring_dedup::MarkerClass,
    timer::{CircuitBreakerState, CircuitState},
};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l0::ProjectionCursorIn;
use zterm_v3_l1_file_hub::{
    canonicalize_clipboard_alias, classify_clipboard_marker, evaluate_clipboard_relay,
    project_clipboard_snapshot, ClipboardHubPolicy, ClipboardRelayIn, ClipboardRelayOut,
    DEFAULT_CLIPBOARD_HUB_POLICY,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ClipboardExecError {
    #[error("clipboard hub rejected: {0}")]
    Rejected(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClipboardIngestReceipt {
    pub route_code: u16,
    pub payload_len: usize,
    pub accepted: bool,
    pub duplicate: bool,
    pub move_to_dlq: bool,
}

/// Dumb PEP OS clipboard relay shell delegating dedupe and routing to `l1-file-hub`.
pub struct ClipboardRelayShell {
    policy: ClipboardHubPolicy<'static>,
    seen_ring: Vec<Option<u64>>,
    cursor: u16,
    breaker_state: CircuitBreakerState,
    last_applied: Option<String>,
    last_synced: Option<String>,
}

impl ClipboardRelayShell {
    pub fn new(ring_slots: usize) -> Self {
        Self {
            policy: DEFAULT_CLIPBOARD_HUB_POLICY,
            seen_ring: vec![None; ring_slots.max(1)],
            cursor: 0,
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            last_applied: None,
            last_synced: None,
        }
    }

    pub fn ingest_relay_frame(
        &mut self,
        frame: &[u8],
        version_text: &str,
        key_hash: u64,
        now_ms: u64,
        attempts: u8,
        last_failed: bool,
    ) -> Result<ClipboardIngestReceipt, ClipboardExecError> {
        let out: ClipboardRelayOut = evaluate_clipboard_relay(
            &self.policy,
            ClipboardRelayIn {
                breaker_state: self.breaker_state,
                frame,
                version_text,
                payload_offset: 4,
                payload_len: frame.len().saturating_sub(4),
                key_hash,
                now_ms,
                cursor: self.cursor,
                attempts,
                last_failed,
            },
            &self.seen_ring,
        )
        .map_err(ClipboardExecError::Rejected)?;

        self.breaker_state = out.next_breaker;
        if out.accepted {
            let slot = (self.cursor as usize) % self.seen_ring.len();
            self.seen_ring[slot] = Some(key_hash);
            self.cursor = out.next_cursor;
        }

        Ok(ClipboardIngestReceipt {
            route_code: out.route_code,
            payload_len: out.payload_len,
            accepted: out.accepted,
            duplicate: out.duplicate,
            move_to_dlq: out.move_to_dlq,
        })
    }

    pub fn classify_local_paste(
        &mut self,
        content: &str,
    ) -> Result<(MarkerClass, bool), ClipboardExecError> {
        let res = classify_clipboard_marker(
            &self.policy,
            content,
            self.last_applied.as_deref(),
            self.last_synced.as_deref(),
        )
        .map_err(ClipboardExecError::Rejected)?;
        if res.0 == MarkerClass::New {
            self.last_applied = Some(content.to_owned());
            self.last_synced = Some(content.to_owned());
        }
        Ok(res)
    }

    pub fn normalize_kind(&self, raw_kind: &str) -> Result<String, ClipboardExecError> {
        canonicalize_clipboard_alias(&self.policy, raw_kind).map_err(ClipboardExecError::Rejected)
    }

    pub fn diff_entries<'a>(
        &self,
        before: &[(&'a str, u32)],
        after: &[(&'a str, u32)],
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), ClipboardExecError> {
        let (_meta, page, diff) = project_clipboard_snapshot(
            &self.policy,
            before,
            after,
            ProjectionCursorIn {
                offset,
                requested_limit: limit,
                total_before: before.len(),
                total_after: after.len(),
            },
        )
        .map_err(ClipboardExecError::Rejected)?;
        Ok((page, diff))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_repeated_relay_frames_and_canonicalizes_aliases() {
        let mut clip = ClipboardRelayShell::new(8);

        let first = clip
            .ingest_relay_frame(b"ZTV3text:hello", "v3.0.0", 0xBEEF, 1_000, 0, false)
            .unwrap();
        assert!(first.accepted && !first.duplicate && !first.move_to_dlq);
        assert_eq!(first.route_code, 1);

        let second = clip
            .ingest_relay_frame(b"ZTV3text:hello", "v3.0.0", 0xBEEF, 1_100, 0, false)
            .unwrap();
        assert!(!second.accepted && second.duplicate);

        assert_eq!(clip.normalize_kind("clip-txt").unwrap(), "text");
        assert_eq!(clip.normalize_kind("clipboard-image").unwrap(), "img");

        let (m1, accept1) = clip.classify_local_paste("alpha").unwrap();
        assert_eq!((m1, accept1), (MarkerClass::New, true));
        let (m2, accept2) = clip.classify_local_paste("alpha").unwrap();
        assert_eq!(m2, MarkerClass::Echo);
        assert!(!accept2);
    }
}
