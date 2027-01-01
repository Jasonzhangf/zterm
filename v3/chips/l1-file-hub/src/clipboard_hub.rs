// @chip:circuit-pure
use pipeline_runtime::operators::{
    fold::KeyedDiffEntry,
    identity::AliasRow,
    logic,
    parse_gate::PrefixRouteRow,
    ring_dedup::MarkerClass,
    timer::{CircuitBreakerConfig, CircuitBreakerState},
};
use zterm_v3_l0::{
    idempotent_gate::{
        classify_idempotent_marker, eval_idempotent_gate, IdempotentCheckIn, RetryDlqPolicyTable,
    },
    protocol_gate::{eval_protocol_gate, ProtocolFrameIn, ProtocolNegotiationTable},
    snapshot_projection::{
        canonicalize_entry_key, diff_and_page_entries, ProjectionCursorIn, ProjectionOrderTable,
        ProjectionPageMetaOut,
    },
};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, WIRE_MAGIC};

pub const CLIPBOARD_HUB_CHIP_ID: &str = "l1.file_hub.clipboard_hub";

// @table:protocols id=zterm_v3_l1_file_hub.clipboard_prefix_routes direction=wire_in
pub const CLIPBOARD_PREFIX_ROUTES: &[PrefixRouteRow<u16>] = &[
    PrefixRouteRow { prefix: b"text:", action: 1 },
    PrefixRouteRow { prefix: b"img:", action: 2 },
    PrefixRouteRow { prefix: b"file:", action: 3 },
    PrefixRouteRow { prefix: b"clear:", action: 4 },
];

// @table:protocols id=zterm_v3_l1_file_hub.clipboard_key_aliases direction=req_in
pub const CLIPBOARD_KEY_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "clip-txt", canonical: "text" },
    AliasRow { alias: "clipboard-image", canonical: "img" },
    AliasRow { alias: "file-ref", canonical: "file" },
];

#[derive(Debug, Clone, Copy)]
pub struct ClipboardHubPolicy<'a> {
    pub idempotent: RetryDlqPolicyTable,
    pub projection: ProjectionOrderTable<'a>,
    pub protocol: ProtocolNegotiationTable<'a, u16>,
}

pub const DEFAULT_CLIPBOARD_HUB_POLICY: ClipboardHubPolicy<'static> = ClipboardHubPolicy {
    idempotent: RetryDlqPolicyTable {
        breaker: CircuitBreakerConfig {
            failure_threshold: 3,
            success_threshold: 1,
            open_timeout_ms: 10_000,
        },
        ring_capacity: 64,
        max_attempts: 4,
        quarantine_on_duplicate: false,
        reject_empty_marker: true,
    },
    projection: ProjectionOrderTable {
        aliases: CLIPBOARD_KEY_ALIASES,
        max_page_limit: 32,
        priority_threshold: 1,
        dedup_keep_sum: false,
    },
    protocol: ProtocolNegotiationTable {
        magic: WIRE_MAGIC,
        routes: CLIPBOARD_PREFIX_ROUTES,
        required_major: PROTOCOL_MAJOR_VERSION as u64,
        min_minor: 0,
        min_payload_len: 4,
    },
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClipboardRelayIn<'a> {
    pub breaker_state: CircuitBreakerState,
    pub frame: &'a [u8],
    pub version_text: &'a str,
    pub payload_offset: usize,
    pub payload_len: usize,
    pub key_hash: u64,
    pub now_ms: u64,
    pub cursor: u16,
    pub attempts: u8,
    pub last_failed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClipboardRelayOut {
    pub next_breaker: CircuitBreakerState,
    pub next_cursor: u16,
    pub route_code: u16,
    pub payload_len: usize,
    pub accepted: bool,
    pub duplicate: bool,
    pub move_to_dlq: bool,
    pub protocol_admitted: bool,
}

const _: () = assert!(core::mem::size_of::<ClipboardRelayIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<ClipboardRelayOut>() <= 128);

pub fn evaluate_clipboard_relay(
    policy: &ClipboardHubPolicy<'_>,
    input: ClipboardRelayIn<'_>,
    seen_ring: &[Option<u64>],
) -> Result<ClipboardRelayOut, &'static str> {
    let proto = eval_protocol_gate(
        &policy.protocol,
        ProtocolFrameIn {
            frame: input.frame,
            version_text: input.version_text,
            payload_offset: input.payload_offset,
            payload_len: input.payload_len,
        },
    )?;
    let dedupe = eval_idempotent_gate(
        &policy.idempotent,
        IdempotentCheckIn {
            breaker_state: input.breaker_state,
            key_hash: input.key_hash,
            now_ms: input.now_ms,
            cursor: input.cursor,
            attempts: input.attempts,
            last_failed: input.last_failed,
        },
        seen_ring,
    );
    Ok(ClipboardRelayOut {
        next_breaker: dedupe.next_breaker,
        next_cursor: dedupe.next_cursor,
        route_code: proto.route_code,
        payload_len: proto.slice_len,
        accepted: logic::and(proto.admitted, dedupe.accept),
        duplicate: dedupe.duplicate,
        move_to_dlq: dedupe.move_to_dlq,
        protocol_admitted: proto.admitted,
    })
}

pub fn classify_clipboard_marker(
    policy: &ClipboardHubPolicy<'_>,
    content: &str,
    last_applied: Option<&str>,
    last_synced: Option<&str>,
) -> Result<(MarkerClass, bool), &'static str> {
    classify_idempotent_marker(&policy.idempotent, content, last_applied, last_synced)
}

pub fn canonicalize_clipboard_alias(
    policy: &ClipboardHubPolicy<'_>,
    raw_kind: &str,
) -> Result<String, &'static str> {
    canonicalize_entry_key(&policy.projection, raw_kind)
}

pub fn project_clipboard_snapshot<'a>(
    policy: &ClipboardHubPolicy<'_>,
    before: &[(&'a str, u32)],
    after: &[(&'a str, u32)],
    cursor: ProjectionCursorIn,
) -> Result<(ProjectionPageMetaOut, Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), &'static str> {
    diff_and_page_entries(&policy.projection, before, after, cursor)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;

    fn closed_breaker() -> CircuitBreakerState {
        CircuitBreakerState {
            phase: CircuitState::Closed,
            failure_streak: 0,
            success_streak: 0,
            opened_at_ms: None,
        }
    }

    #[test]
    fn deduplicates_clipboard_relay_and_projects_aliases() {
        let seen = [Some(123u64), None, None, None];
        let fresh = ClipboardRelayIn {
            breaker_state: closed_breaker(),
            frame: b"ZTV3text:hello",
            version_text: "v3.0.0",
            payload_offset: 4,
            payload_len: 10,
            key_hash: 456,
            now_ms: 1_000,
            cursor: 1,
            attempts: 0,
            last_failed: false,
        };
        let out_fresh = evaluate_clipboard_relay(&DEFAULT_CLIPBOARD_HUB_POLICY, fresh, &seen).unwrap();
        assert!(out_fresh.accepted && !out_fresh.duplicate && out_fresh.protocol_admitted);
        assert_eq!(out_fresh.route_code, 1);

        let dup = ClipboardRelayIn {
            key_hash: 123,
            ..fresh
        };
        let out_dup = evaluate_clipboard_relay(&DEFAULT_CLIPBOARD_HUB_POLICY, dup, &seen).unwrap();
        assert!(!out_dup.accepted && out_dup.duplicate);

        assert_eq!(
            canonicalize_clipboard_alias(&DEFAULT_CLIPBOARD_HUB_POLICY, " CLIP-TXT ").unwrap(),
            "text"
        );
        let (meta, page, diffs) = project_clipboard_snapshot(
            &DEFAULT_CLIPBOARD_HUB_POLICY,
            &[("item-1", 1)],
            &[("item-1", 2), ("item-2", 5)],
            ProjectionCursorIn {
                offset: 0,
                requested_limit: 10,
                total_before: 1,
                total_after: 2,
            },
        )
        .unwrap();
        assert_eq!((meta.returned_count, page.len(), diffs.len()), (2, 2, 2));
    }

    #[test]
    fn table_swap_mutates_route_code_and_dlq_policy() {
        const ALT_ROUTES: &[PrefixRouteRow<u16>] = &[PrefixRouteRow { prefix: b"text:", action: 99 }];
        let alt = ClipboardHubPolicy {
            idempotent: RetryDlqPolicyTable {
                max_attempts: 1,
                quarantine_on_duplicate: true,
                reject_empty_marker: false,
                ..DEFAULT_CLIPBOARD_HUB_POLICY.idempotent
            },
            protocol: ProtocolNegotiationTable {
                routes: ALT_ROUTES,
                ..DEFAULT_CLIPBOARD_HUB_POLICY.protocol
            },
            ..DEFAULT_CLIPBOARD_HUB_POLICY
        };
        let req = ClipboardRelayIn {
            breaker_state: closed_breaker(),
            frame: b"ZTV3text:hi",
            version_text: "v3.0.0",
            payload_offset: 4,
            payload_len: 7,
            key_hash: 777,
            now_ms: 2_000,
            cursor: 0,
            attempts: 1,
            last_failed: false,
        };
        let out = evaluate_clipboard_relay(&alt, req, &[None]).unwrap();
        assert_eq!(out.route_code, 99);
        assert!(out.move_to_dlq && !out.accepted);
        assert_eq!(
            classify_clipboard_marker(&alt, "  ", None, None).unwrap(),
            (MarkerClass::Empty, true)
        );
    }
}
