// @chip:circuit-pure
//! L2 File Hub composite circuit: path containment & preview eligibility,
//! 16 KiB x 8-chunk sliding window ACK, clipboard idempotent dedupe, and snapshot diffing.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{range::RangeU32, timer::CircuitBreakerState};
use zterm_v3_l0::ProjectionCursorIn;
use zterm_v3_l1_file_hub::{
    evaluate_clipboard_relay, evaluate_file_path, project_clipboard_snapshot,
    step_transfer_window, ClipboardHubPolicy, ClipboardRelayIn, FilePathCheckIn, FilePathPolicy,
    TransferWindowIn, TransferWindowPolicy, DEFAULT_CLIPBOARD_HUB_POLICY,
    DEFAULT_FILE_PATH_POLICY, DEFAULT_TRANSFER_WINDOW_POLICY,
};

pub const FILE_HUB_CIRCUIT_ID: &str = "l2.file_hub.transfer_relay";

#[derive(Debug, Clone, Copy)]
pub struct FileHubCircuitPolicy {
    pub path: FilePathPolicy<'static>,
    pub window: TransferWindowPolicy,
    pub clipboard: ClipboardHubPolicy<'static>,
}

impl Default for FileHubCircuitPolicy {
    fn default() -> Self {
        Self {
            path: DEFAULT_FILE_PATH_POLICY,
            window: DEFAULT_TRANSFER_WINDOW_POLICY,
            clipboard: DEFAULT_CLIPBOARD_HUB_POLICY,
        }
    }
}

/// Borrowed File & Clipboard Hub request keeping circuit ports compact.
#[derive(Debug, Clone, Copy)]
pub struct FileHubRequest<'a> {
    pub raw_path: &'a str,
    pub received_chunks: &'a [RangeU32],
    pub clipboard_frame: &'a [u8],
    pub version_text: &'a str,
    pub seen_ring: &'a [Option<u64>],
    pub breaker_state: CircuitBreakerState,
    pub file_size_bytes: u64,
    pub queued_bytes: u64,
    pub now_ms: u64,
    pub key_hash: u64,
    pub total_chunks: u32,
    pub inflight_chunks: u32,
    pub is_regular_file: bool,
    pub mime_previewable: bool,
}

#[derive(Debug, Clone, Copy)]
struct FileHubPipe<'a> {
    req: &'a FileHubRequest<'a>,
    cumulative_ack_end: u32,
    window_credits: u32,
    clipboard_route_code: u16,
    path_allowed: bool,
    preview_eligible: bool,
    transfer_complete: bool,
    clipboard_accepted: bool,
    clipboard_duplicate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileHubCircuitOut {
    pub cumulative_ack_end: u32,
    pub window_credits: u32,
    pub clipboard_route_code: u16,
    pub projected_total_items: usize,
    pub path_allowed: bool,
    pub preview_eligible: bool,
    pub transfer_complete: bool,
    pub clipboard_accepted: bool,
    pub clipboard_duplicate: bool,
}

const _: () = assert!(core::mem::size_of::<&FileHubRequest<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<FileHubPipe<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<FileHubCircuitOut>() <= 128);

fn fh_verify_scope<'a>(
    policy: &FileHubCircuitPolicy,
    req: &'a FileHubRequest<'a>,
) -> Result<FileHubPipe<'a>, String> {
    let checked = evaluate_file_path(
        &policy.path,
        FilePathCheckIn {
            raw_path: req.raw_path,
            file_size_bytes: req.file_size_bytes,
            is_regular_file: req.is_regular_file,
            mime_previewable: req.mime_previewable,
            is_symlink: false,
            hidden_entry: false,
            executable_bit: false,
        },
    );
    Ok(FileHubPipe {
        req,
        cumulative_ack_end: 0,
        window_credits: 0,
        clipboard_route_code: 0,
        path_allowed: checked.path_allowed,
        preview_eligible: checked.preview_eligible,
        transfer_complete: false,
        clipboard_accepted: false,
        clipboard_duplicate: false,
    })
}

impl FileHubRequest<'_> {
    fn window_input(&self) -> TransferWindowIn {
        TransferWindowIn {
            queued_bytes: self.queued_bytes,
            elapsed_ms: 50,
            available_tokens: 16,
            applied_revision: 0,
            incoming_revision: 1,
            inflight_chunks: self.inflight_chunks,
            ack_advance_chunks: 0,
            total_chunks: self.total_chunks,
            currently_paused: false,
        }
    }

    fn clipboard_input(&self) -> ClipboardRelayIn<'_> {
        ClipboardRelayIn {
            breaker_state: self.breaker_state,
            frame: self.clipboard_frame,
            version_text: self.version_text,
            payload_offset: 4,
            payload_len: self.clipboard_frame.len().saturating_sub(4),
            key_hash: self.key_hash,
            now_ms: self.now_ms,
            cursor: 0,
            attempts: 0,
            last_failed: false,
        }
    }
}

fn fh_advance_window<'a>(
    policy: &FileHubCircuitPolicy,
    mut pipe: FileHubPipe<'a>,
) -> Result<FileHubPipe<'a>, String> {
    let win = step_transfer_window(&policy.window, pipe.req.window_input(), pipe.req.received_chunks)
        .map_err(String::from)?;
    pipe.cumulative_ack_end = win.cumulative_ack_end;
    pipe.window_credits = win.window_credits;
    pipe.transfer_complete = pipeline_runtime::operators::logic::and(pipe.path_allowed, win.complete);
    Ok(pipe)
}

fn fh_relay_clipboard<'a>(
    policy: &FileHubCircuitPolicy,
    mut pipe: FileHubPipe<'a>,
) -> Result<FileHubPipe<'a>, String> {
    let relay = evaluate_clipboard_relay(&policy.clipboard, pipe.req.clipboard_input(), pipe.req.seen_ring)
        .map_err(String::from)?;
    pipe.clipboard_route_code = relay.route_code;
    pipe.clipboard_duplicate = relay.duplicate;
    pipe.clipboard_accepted = relay.accepted;
    Ok(pipe)
}

fn fh_project_snapshot<'a>(
    policy: &FileHubCircuitPolicy,
    pipe: FileHubPipe<'a>,
) -> Result<FileHubCircuitOut, String> {
    let before = &[("text", 1u32)];
    let after = &[("text", u32::from(pipe.clipboard_accepted))];
    let (meta, _page, _diff) = project_clipboard_snapshot(
        &policy.clipboard,
        before,
        after,
        ProjectionCursorIn {
            offset: 0,
            requested_limit: 8,
            total_before: before.len(),
            total_after: after.len(),
        },
    )
    .map_err(String::from)?;
    Ok(FileHubCircuitOut {
        cumulative_ack_end: pipe.cumulative_ack_end,
        window_credits: pipe.window_credits,
        clipboard_route_code: pipe.clipboard_route_code,
        projected_total_items: meta.total_count,
        path_allowed: pipe.path_allowed,
        preview_eligible: pipe.preview_eligible,
        transfer_complete: pipe.transfer_complete,
        clipboard_accepted: pipe.clipboard_accepted,
        clipboard_duplicate: pipe.clipboard_duplicate,
    })
}

#[compile_chips(typed)]
pub fn transfer_relay_circuit<'a>() -> impl CompositeChip<FileHubCircuitPolicy, &'a FileHubRequest<'a>, FileHubCircuitOut> {
    StaticChain::bind_chips(
        "l2.file_hub.transfer_relay",
        "FileHubCircuitIn",
        "FileHubCircuitOut",
        [
            Chip::new("l0.path_scope", "FileHubCircuitIn", "FhScopePipe", Effect::Pure, fh_verify_scope),
            Chip::new("l0.sliding_window_flow", "FhScopePipe", "FhWinPipe", Effect::Pure, fh_advance_window),
            Chip::new("l0.idempotent_gate", "FhWinPipe", "FhClipPipe", Effect::Pure, fh_relay_clipboard),
            Chip::new("l0.snapshot_projection", "FhClipPipe", "FileHubCircuitOut", Effect::Pure, fh_project_snapshot),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;

    #[test]
    fn enforces_path_scope_gap_ack_and_clipboard_dedupe() {
        let policy = FileHubCircuitPolicy::default();
        let chunks = [RangeU32::new(0, 2), RangeU32::new(4, 6)];
        let seen = [Some(77u64), None, None, None];
        let req = FileHubRequest {
            raw_path: "uploads/report.txt",
            received_chunks: &chunks,
            clipboard_frame: b"ZTV3text:ok",
            version_text: "v3.0.0",
            seen_ring: &seen,
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            file_size_bytes: 1_024,
            queued_bytes: 0,
            now_ms: 1_000,
            key_hash: 77,
            total_chunks: 8,
            inflight_chunks: 2,
            is_regular_file: true,
            mime_previewable: true,
        };
        let circuit = transfer_relay_circuit();
        let out = circuit.run(&policy, &req).unwrap();
        assert!(out.path_allowed && out.preview_eligible);
        assert_eq!(out.cumulative_ack_end, 2);
        assert!(!out.transfer_complete);
        assert!(out.clipboard_duplicate && !out.clipboard_accepted);
    }
}
