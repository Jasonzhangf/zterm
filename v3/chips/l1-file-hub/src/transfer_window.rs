// @chip:circuit-pure
use pipeline_runtime::operators::{cmp, logic, mux, range::RangeU32};
use zterm_v3_l0::{
    range_reconcile::{reconcile_ranges, RangeCheckIn, RangePolicyTable},
    sliding_window_flow::{eval_sliding_window_flow, FlowSampleIn, FlowWatermarkTable},
};

pub const TRANSFER_WINDOW_CHIP_ID: &str = "l1.file_hub.transfer_window";

/// Locked to `v3/config/contracts/file-transfer-throughput.json`.
pub const WIRE_CHUNK_BYTES: u32 = 16_384;
pub const UPLOAD_WINDOW_CHUNKS: u32 = 8;
pub const NATIVE_WRITE_BATCH_CHUNKS: u32 = 8;
pub const SEND_HIGH_WATERMARK_BYTES: u64 = 131_072;
pub const SEND_LOW_WATERMARK_BYTES: u64 = 65_536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferWindowPolicy {
    pub flow: FlowWatermarkTable,
    pub range: RangePolicyTable,
    pub wire_chunk_bytes: u32,
    pub write_batch_chunks: u32,
}

pub const DEFAULT_TRANSFER_WINDOW_POLICY: TransferWindowPolicy = TransferWindowPolicy {
    flow: FlowWatermarkTable {
        low_watermark_bytes: SEND_LOW_WATERMARK_BYTES,
        high_watermark_bytes: SEND_HIGH_WATERMARK_BYTES,
        window_capacity_units: UPLOAD_WINDOW_CHUNKS,
        token_rate_per_sec: 128,
        burst_capacity: 64,
    },
    range: RangePolicyTable {
        max_gap_span: UPLOAD_WINDOW_CHUNKS,
        reject_stale_revision: true,
        require_full_coverage: false,
    },
    wire_chunk_bytes: WIRE_CHUNK_BYTES,
    write_batch_chunks: NATIVE_WRITE_BATCH_CHUNKS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferWindowIn {
    pub queued_bytes: u64,
    pub elapsed_ms: u64,
    pub available_tokens: u64,
    pub applied_revision: u64,
    pub incoming_revision: u64,
    pub inflight_chunks: u32,
    pub ack_advance_chunks: u32,
    pub total_chunks: u32,
    pub currently_paused: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransferWindowOut {
    pub next_tokens: u64,
    pub next_inflight_chunks: u32,
    pub window_credits: u32,
    pub cumulative_ack_end: u32,
    pub next_gap_start: u32,
    pub next_gap_end: u32,
    pub flush_batch_ready: bool,
    pub paused: bool,
    pub can_send: bool,
    pub complete: bool,
}

const _: () = assert!(core::mem::size_of::<TransferWindowIn>() <= 128);
const _: () = assert!(core::mem::size_of::<TransferWindowOut>() <= 128);

pub fn step_transfer_window(
    policy: &TransferWindowPolicy,
    input: TransferWindowIn,
    received_chunks: &[RangeU32],
) -> Result<TransferWindowOut, &'static str> {
    let range_plan = reconcile_ranges(
        &policy.range,
        RangeCheckIn {
            applied_revision: input.applied_revision,
            incoming_revision: input.incoming_revision,
            window_start: 0,
            window_end: input.total_chunks,
        },
        received_chunks,
    )?;
    // Out-of-order chunks past the first gap never advance cumulative ACK.
    let cumulative_ack_end = mux::mux2(
        range_plan.complete,
        input.total_chunks,
        mux::mux2(range_plan.has_gap, range_plan.gap_start, 0),
    );
    let flow = eval_sliding_window_flow(
        &policy.flow,
        FlowSampleIn {
            queued_bytes: input.queued_bytes,
            elapsed_ms: input.elapsed_ms,
            available_tokens: input.available_tokens,
            request_cost: 1,
            inflight_units: input.inflight_chunks,
            ack_advance_units: input.ack_advance_chunks,
            currently_paused: input.currently_paused,
        },
    );
    let flush_batch_ready = logic::or(
        range_plan.complete,
        cmp::ge(cumulative_ack_end, policy.write_batch_chunks),
    );
    Ok(TransferWindowOut {
        next_tokens: flow.next_tokens,
        next_inflight_chunks: flow.next_inflight_units,
        window_credits: flow.window_credits,
        cumulative_ack_end,
        next_gap_start: range_plan.gap_start,
        next_gap_end: range_plan.gap_end,
        flush_batch_ready,
        paused: flow.paused,
        can_send: flow.can_send,
        complete: range_plan.complete,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const THROUGHPUT_CONTRACT_JSON: &str =
        include_str!("../../../config/contracts/file-transfer-throughput.json");

    #[test]
    fn constants_match_throughput_contract_json() {
        assert!(THROUGHPUT_CONTRACT_JSON.contains(&format!("\"wire_chunk_bytes\": {WIRE_CHUNK_BYTES}")));
        assert!(THROUGHPUT_CONTRACT_JSON.contains(&format!("\"upload_window_chunks\": {UPLOAD_WINDOW_CHUNKS}")));
        assert!(THROUGHPUT_CONTRACT_JSON.contains(&format!("\"native_write_batch_chunks\": {NATIVE_WRITE_BATCH_CHUNKS}")));
        assert!(THROUGHPUT_CONTRACT_JSON.contains(&format!("\"android_send_high_watermark_bytes\": {SEND_HIGH_WATERMARK_BYTES}")));
        assert!(THROUGHPUT_CONTRACT_JSON.contains(&format!("\"android_send_low_watermark_bytes\": {SEND_LOW_WATERMARK_BYTES}")));
    }

    #[test]
    fn out_of_order_and_duplicate_chunks_do_not_advance_ack_past_gap() {
        let req = TransferWindowIn {
            queued_bytes: 32_768,
            elapsed_ms: 100,
            available_tokens: 16,
            applied_revision: 1,
            incoming_revision: 2,
            inflight_chunks: 4,
            ack_advance_chunks: 1,
            total_chunks: 8,
            currently_paused: false,
        };
        let chunks = [
            RangeU32::new(0, 2),
            RangeU32::new(1, 2),
            RangeU32::new(4, 7),
        ];
        let out = step_transfer_window(&DEFAULT_TRANSFER_WINDOW_POLICY, req, &chunks).unwrap();
        assert_eq!(out.cumulative_ack_end, 2);
        assert_eq!((out.next_gap_start, out.next_gap_end), (2, 4));
        assert!(!out.complete && out.can_send && !out.paused);

        let full = [RangeU32::new(0, 4), RangeU32::new(3, 8)];
        let done = step_transfer_window(&DEFAULT_TRANSFER_WINDOW_POLICY, req, &full).unwrap();
        assert_eq!(done.cumulative_ack_end, 8);
        assert!(done.complete && done.flush_batch_ready);
    }

    #[test]
    fn table_swap_mutates_window_capacity_and_watermark() {
        let req = TransferWindowIn {
            queued_bytes: 98_304,
            elapsed_ms: 100,
            available_tokens: 16,
            applied_revision: 1,
            incoming_revision: 2,
            inflight_chunks: 4,
            ack_advance_chunks: 0,
            total_chunks: 8,
            currently_paused: false,
        };
        let chunks = [RangeU32::new(0, 4)];
        let tight = TransferWindowPolicy {
            flow: FlowWatermarkTable {
                high_watermark_bytes: 80_000,
                window_capacity_units: 4,
                ..DEFAULT_TRANSFER_WINDOW_POLICY.flow
            },
            write_batch_chunks: 4,
            ..DEFAULT_TRANSFER_WINDOW_POLICY
        };
        let def_out = step_transfer_window(&DEFAULT_TRANSFER_WINDOW_POLICY, req, &chunks).unwrap();
        let tight_out = step_transfer_window(&tight, req, &chunks).unwrap();
        assert!(!def_out.paused && def_out.can_send && !def_out.flush_batch_ready);
        assert!(tight_out.paused && !tight_out.can_send && tight_out.flush_batch_ready);
    }
}
