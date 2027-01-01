// @chip:circuit-pure
use pipeline_runtime::operators::{arith, cmp, logic, mux, ring_dedup, timer};

pub const SLIDING_WINDOW_FLOW_CHIP_ID: &str = "l0.sliding_window_flow";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowWatermarkTable {
    pub low_watermark_bytes: u64,
    pub high_watermark_bytes: u64,
    pub window_capacity_units: u32,
    pub token_rate_per_sec: u64,
    pub burst_capacity: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowSampleIn {
    pub queued_bytes: u64,
    pub elapsed_ms: u64,
    pub available_tokens: u64,
    pub request_cost: u64,
    pub inflight_units: u32,
    pub ack_advance_units: u32,
    pub currently_paused: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowGateOut {
    pub next_tokens: u64,
    pub token_deficit: u64,
    pub next_inflight_units: u32,
    pub window_credits: u32,
    pub paused: bool,
    pub can_send: bool,
}

const _: () = assert!(core::mem::size_of::<FlowSampleIn>() <= 64);
const _: () = assert!(core::mem::size_of::<FlowGateOut>() <= 64);

pub fn eval_sliding_window_flow(policy: &FlowWatermarkTable, input: FlowSampleIn) -> FlowGateOut {
    let paused = ring_dedup::watermark_hysteresis_gate(
        input.currently_paused,
        input.queued_bytes,
        policy.low_watermark_bytes,
        policy.high_watermark_bytes,
    );
    let after_ack = input.inflight_units.saturating_sub(input.ack_advance_units);
    let clamped_inflight = arith::clamp_u32(after_ack, 0, policy.window_capacity_units);
    let window_credits = policy.window_capacity_units.saturating_sub(clamped_inflight);
    let bucket = timer::token_bucket_step(
        input.available_tokens,
        input.elapsed_ms,
        policy.token_rate_per_sec,
        policy.burst_capacity,
        input.request_cost,
    );
    let can_send = logic::and3(
        logic::not(paused),
        cmp::gt(window_credits, 0),
        bucket.allowed,
    );
    let next_inflight_units = mux::mux2(
        can_send,
        arith::clamp_u32(
            clamped_inflight.saturating_add(1),
            0,
            policy.window_capacity_units,
        ),
        clamped_inflight,
    );
    FlowGateOut {
        next_tokens: bucket.next_tokens,
        token_deficit: bucket.deficit,
        next_inflight_units,
        window_credits,
        paused,
        can_send,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_hysteresis_and_window() {
        let sample = FlowSampleIn {
            queued_bytes: 96,
            elapsed_ms: 1_000,
            available_tokens: 4,
            request_cost: 2,
            inflight_units: 4,
            ack_advance_units: 1,
            currently_paused: false,
        };
        let wide = FlowWatermarkTable {
            low_watermark_bytes: 64,
            high_watermark_bytes: 128,
            window_capacity_units: 8,
            token_rate_per_sec: 10,
            burst_capacity: 10,
        };
        let tight_watermark = FlowWatermarkTable {
            high_watermark_bytes: 80,
            ..wide
        };
        let tight_window = FlowWatermarkTable {
            window_capacity_units: 3,
            ..wide
        };
        let out_wide = eval_sliding_window_flow(&wide, sample);
        let out_paused = eval_sliding_window_flow(&tight_watermark, sample);
        let out_full = eval_sliding_window_flow(&tight_window, sample);

        assert!(out_wide.can_send && !out_wide.paused);
        assert_eq!((out_wide.window_credits, out_wide.next_inflight_units), (5, 4));
        assert!(out_paused.paused && !out_paused.can_send);
        assert_eq!((out_full.window_credits, out_full.can_send), (0, false));
    }
}
