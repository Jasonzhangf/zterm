//! Zero-import synchronous `wasm32-unknown-unknown` ABI bridge for `zterm-terminal`.
//!
//! Same tiny C-ABI surface as `network_wasm` (`abi_version`, `alloc`, `dealloc`,
//! `result_ptr`, `result_len`, `eval_json`) with ZERO host imports and no
//! `i64`/`u64` return types.

use pipeline_runtime::ontology::CompositeChip;
use serde::Deserialize;
use std::cell::RefCell;
use std::slice;
use zterm_terminal::frame_assembly::{
    frame_assemble_chips, frame_expire_chips, FrameAssembleRequest, FrameExpireRequest,
};
use zterm_terminal::reliable_input::{
    ack_admission_chips, cli_no_replay_policy_chips, policy_application_chips,
    pump_transport_gate_chips, AckAdmissionRequest, CliNoReplayRequest, PolicyApplicationRequest,
    PumpTransportGateRequest, DEFAULT_RELIABLE_INPUT_COLD_POLICY,
};
use zterm_terminal::terminal_planner::{
    gap_intersect_ranges_chips, gap_merge_ranges_chips, gap_requested_window_chips,
    head_authoritative_end_chips, head_has_local_window_chips, head_inspect_chips,
    foreground_resume_chips, foreground_state_chips, pull_covers_request_chips,
    pull_matches_exact_chips, pull_repair_signature_chips, pull_satisfies_chips,
    repair_visible_ranges_chips, request_reading_missing_chips, request_tail_window_chips,
    sync_should_catch_up_chips, sync_should_pull_chips, AuthoritativeEndRequest,
    ForegroundResumeRequest, ForegroundStateRequest, GapIntersectRequest,
    GapRangesRequest, HeadInspectRequest, LocalWindowRequest, PullCoverRequest,
    PullMatchExactRequest, PullSatisfiesRequest, ReadingMissingRequest, RepairSignatureRequest,
    RequestedWindowRequest, ResolveTailRefreshWindowParams, ShouldCatchUpFollowTailAfterBufferApplyParams,
    ShouldPullFollowBufferParams, VisibleRangeRepairParams, DEFAULT_TERMINAL_COLD_POLICY,
};

thread_local! {
    static LAST_RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn abi_version() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        let _ = Vec::from_raw_parts(ptr, 0, len.max(1));
    }
}

#[no_mangle]
pub extern "C" fn result_ptr() -> *const u8 {
    LAST_RESULT.with(|cell| cell.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn result_len() -> usize {
    LAST_RESULT.with(|cell| cell.borrow().len())
}

fn store_result(bytes: Vec<u8>) {
    LAST_RESULT.with(|cell| {
        *cell.borrow_mut() = bytes;
    });
}

fn parse<T: for<'de> Deserialize<'de>>(raw: &[u8]) -> Result<T, String> {
    serde_json::from_slice(raw).map_err(|e| format!("invalid request JSON: {e}"))
}

fn to_json<T: serde::Serialize>(val: &T) -> Result<Vec<u8>, String> {
    serde_json::to_vec(val).map_err(|e| format!("serialize failed: {e}"))
}

fn dispatch(op: &str, req: &[u8]) -> Result<Vec<u8>, String> {
    let cold = &DEFAULT_TERMINAL_COLD_POLICY;
    match op {
        "terminal_gap_merge" => {
            let input: GapRangesRequest = parse(req)?;
            let out = gap_merge_ranges_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_gap_intersect" => {
            let input: GapIntersectRequest = parse(req)?;
            let out = gap_intersect_ranges_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_gap_requested_window" => {
            let input: RequestedWindowRequest = parse(req)?;
            let out = gap_requested_window_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_sync_should_pull" => {
            let input: ShouldPullFollowBufferParams = parse(req)?;
            let out = sync_should_pull_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_sync_should_catch_up" => {
            let input: ShouldCatchUpFollowTailAfterBufferApplyParams = parse(req)?;
            let out = sync_should_catch_up_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_repair_visible_ranges" => {
            let input: VisibleRangeRepairParams = parse(req)?;
            let out = repair_visible_ranges_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_request_tail_window" => {
            let input: ResolveTailRefreshWindowParams = parse(req)?;
            let out = request_tail_window_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_request_reading_missing" => {
            let input: ReadingMissingRequest = parse(req)?;
            let out = request_reading_missing_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_pull_repair_signature" => {
            let input: RepairSignatureRequest = parse(req)?;
            let out = pull_repair_signature_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_pull_satisfies" => {
            let input: PullSatisfiesRequest = parse(req)?;
            let out = pull_satisfies_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_pull_covers_request" => {
            let input: PullCoverRequest = parse(req)?;
            let out = pull_covers_request_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_pull_matches_exact" => {
            let input: PullMatchExactRequest = parse(req)?;
            let out = pull_matches_exact_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_head_inspect" => {
            let input: HeadInspectRequest = parse(req)?;
            let out = head_inspect_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_head_authoritative_end" => {
            let input: AuthoritativeEndRequest = parse(req)?;
            let out = head_authoritative_end_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_head_has_local_window" => {
            let input: LocalWindowRequest = parse(req)?;
            let out = head_has_local_window_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_foreground_resume" => {
            let input: ForegroundResumeRequest = parse(req)?;
            let out = foreground_resume_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_foreground_state" => {
            let input: ForegroundStateRequest = parse(req)?;
            let out = foreground_state_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_frame_assemble" => {
            let input: FrameAssembleRequest = parse(req)?;
            let out = frame_assemble_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_frame_expire" => {
            let input: FrameExpireRequest = parse(req)?;
            let out = frame_expire_chips().run(cold, input)?;
            to_json(&out)
        }
        "terminal_reliable_input_cli_no_replay" => {
            let input: CliNoReplayRequest = parse(req)?;
            let out = cli_no_replay_policy_chips().run(&DEFAULT_RELIABLE_INPUT_COLD_POLICY, input)?;
            to_json(&out)
        }
        "terminal_reliable_input_policy_application" => {
            let input: PolicyApplicationRequest = parse(req)?;
            let out = policy_application_chips().run(&DEFAULT_RELIABLE_INPUT_COLD_POLICY, input)?;
            to_json(&out)
        }
        "terminal_reliable_input_pump_transport_gate" => {
            let input: PumpTransportGateRequest = parse(req)?;
            let out = pump_transport_gate_chips().run(&DEFAULT_RELIABLE_INPUT_COLD_POLICY, input)?;
            to_json(&out)
        }
        "terminal_reliable_input_ack_admission" => {
            let input: AckAdmissionRequest = parse(req)?;
            let out = ack_admission_chips().run(&DEFAULT_RELIABLE_INPUT_COLD_POLICY, input)?;
            to_json(&out)
        }
        other => Err(format!("unknown zterm-terminal wasm op: {other}")),
    }
}

#[no_mangle]
pub unsafe extern "C" fn eval_json(
    op_ptr: *const u8,
    op_len: usize,
    req_ptr: *const u8,
    req_len: usize,
) -> i32 {
    let op_bytes = if op_ptr.is_null() || op_len == 0 {
        &[]
    } else {
        slice::from_raw_parts(op_ptr, op_len)
    };
    let req_bytes = if req_ptr.is_null() || req_len == 0 {
        &[]
    } else {
        slice::from_raw_parts(req_ptr, req_len)
    };
    let Ok(op) = std::str::from_utf8(op_bytes) else {
        store_result(b"invalid utf-8 op".to_vec());
        return -1;
    };
    match dispatch(op, req_bytes) {
        Ok(bytes) => {
            store_result(bytes);
            0
        }
        Err(msg) => {
            store_result(msg.into_bytes());
            -1
        }
    }
}

#[allow(dead_code)]
fn main() {}