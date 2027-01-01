// @chip:circuit-pure
use pipeline_runtime::operators::{
    budget::TierRow,
    cmp,
    flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT},
    logic,
    range::RangeU32,
    timer::{CircuitBreakerConfig, CircuitBreakerState, RetryBackoffRow},
};
use zterm_v3_l0::{
    decide_flag_priority, eval_idempotent_gate, eval_sliding_window_flow, reconcile_ranges,
    step_rate_ladder, FlowGateOut, FlowSampleIn, FlowWatermarkTable, IdempotentCheckIn,
    IdempotentGateOut, LadderBudgetTable, LadderTickIn, LadderTickOut, RangeCheckIn, RangePlanOut,
    RangePolicyTable, RetryDlqPolicyTable,
};

pub const FLOW_RETRY_CHIP_ID: &str = "l1.transport_mux.flow_retry";

pub const TRANSPORT_LOW_WATERMARK_BYTES: u64 = 64 * 1024;
pub const TRANSPORT_HIGH_WATERMARK_BYTES: u64 = 128 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlowAction {
    SendNow,
    PauseSenderOnly,
    WaitWindowCredit,
}

// @table:decisions id=zterm_v3_l1_transport_mux.congestion_action_rules hit=ordered
pub const DEFAULT_CONGESTION_ACTION_RULES: &[FlagRow<FlowAction, 3>] = &[
    // [paused_backpressure, can_send, has_credits]
    FlagRow { when: [IS, ANY, ANY], out: FlowAction::PauseSenderOnly },
    FlagRow { when: [NOT, IS, IS], out: FlowAction::SendNow },
    FlagRow { when: [NOT, ANY, NOT], out: FlowAction::WaitWindowCredit },
    FlagRow { when: [NOT, NOT, IS], out: FlowAction::WaitWindowCredit },
];

pub const DEFAULT_CONGESTION_ACTION_POLICY: FlagRowPolicy<'static, FlowAction, 3> =
    FlagRowPolicy { rules: DEFAULT_CONGESTION_ACTION_RULES };

pub const DEFAULT_FLOW_WATERMARK_POLICY: FlowWatermarkTable = FlowWatermarkTable {
    low_watermark_bytes: TRANSPORT_LOW_WATERMARK_BYTES,
    high_watermark_bytes: TRANSPORT_HIGH_WATERMARK_BYTES,
    window_capacity_units: 8,
    token_rate_per_sec: 200,
    burst_capacity: 32,
};

pub const DEFAULT_CONTROL_RANGE_POLICY: RangePolicyTable = RangePolicyTable {
    max_gap_span: 64,
    reject_stale_revision: true,
    require_full_coverage: false,
};

pub const DEFAULT_RETRY_DLQ_POLICY: RetryDlqPolicyTable = RetryDlqPolicyTable {
    breaker: CircuitBreakerConfig {
        failure_threshold: 5,
        success_threshold: 2,
        open_timeout_ms: 5_000,
    },
    ring_capacity: 64,
    max_attempts: 6,
    quarantine_on_duplicate: false,
    reject_empty_marker: true,
};

// @table:decisions id=zterm_v3_l1_transport_mux.retry_backoff_rows hit=ordered
pub const DEFAULT_RETRY_BACKOFF_ROWS: &[RetryBackoffRow<u8>] = &[
    RetryBackoffRow { min_attempt: 1, max_attempt: Some(3), action: 1, base_delay_ms: 200, multiplier_num: 2, multiplier_den: 1, max_delay_ms: 2_000 },
    RetryBackoffRow { min_attempt: 4, max_attempt: Some(6), action: 2, base_delay_ms: 1_500, multiplier_num: 2, multiplier_den: 1, max_delay_ms: 10_000 },
    RetryBackoffRow { min_attempt: 7, max_attempt: None, action: 3, base_delay_ms: 10_000, multiplier_num: 1, multiplier_den: 1, max_delay_ms: 10_000 },
];

// @table:decisions id=zterm_v3_l1_transport_mux.congestion_tiers hit=ordered
pub const DEFAULT_TRANSPORT_CONGESTION_TIERS: &[TierRow<u8>] = &[
    TierRow { min_metric: 0, max_metric: Some(65_535), tier: 0 },
    TierRow { min_metric: 65_536, max_metric: Some(131_071), tier: 1 },
    TierRow { min_metric: 131_072, max_metric: None, tier: 2 },
];

const RETRY_RATE_LADDER: &[u32] = &[100, 250, 500, 1_000, 2_000];

pub const DEFAULT_RETRY_LADDER_POLICY: LadderBudgetTable<'static> = LadderBudgetTable {
    ladder: RETRY_RATE_LADDER,
    backoff_rows: DEFAULT_RETRY_BACKOFF_ROWS,
    tier_rows: DEFAULT_TRANSPORT_CONGESTION_TIERS,
    cooldown_ms: 500,
    debounce_hold_ms: 250,
    down_steps: 1,
    floor_value: 100,
    ceiling_value: 2_000,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TransportSendFlowOut {
    pub gate: FlowGateOut,
    pub action: FlowAction,
    pub triggers_reconnect: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ControlRetryIn {
    pub breaker_state: CircuitBreakerState,
    pub last_fired_ms: Option<u64>,
    pub debounce_since_ms: Option<u64>,
    pub key_hash: u64,
    pub now_ms: u64,
    pub current_level: u32,
    pub metric: u32,
    pub attempt: u32,
    pub cursor: u16,
    pub attempts: u8,
    pub last_failed: bool,
    pub pressure_active: bool,
    pub recovery_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ControlRetryOut {
    pub idempotent: IdempotentGateOut,
    pub ladder: LadderTickOut,
    pub should_retry: bool,
    pub drop_poison: bool,
}

const _: () = assert!(core::mem::size_of::<TransportSendFlowOut>() <= 128);
const _: () = assert!(core::mem::size_of::<ControlRetryIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ControlRetryOut>() <= 128);

pub fn eval_transport_send_flow(
    flow_policy: &FlowWatermarkTable,
    action_rules: &FlagRowPolicy<'_, FlowAction, 3>,
    sample: FlowSampleIn,
) -> Result<TransportSendFlowOut, &'static str> {
    let gate = eval_sliding_window_flow(flow_policy, sample);
    let action = decide_flag_priority(
        action_rules,
        [gate.paused, gate.can_send, cmp::gt(gate.window_credits, 0)],
    )?;
    // Hard invariant: send-flow watermark congestion NEVER triggers reconnect.
    Ok(TransportSendFlowOut {
        gate,
        action,
        triggers_reconnect: false,
    })
}

pub fn eval_control_frame_dedupe_retry(
    idemp_policy: &RetryDlqPolicyTable,
    ladder_policy: &LadderBudgetTable<'_>,
    input: ControlRetryIn,
    seen_ring: &[Option<u64>],
) -> Result<ControlRetryOut, &'static str> {
    let idempotent = eval_idempotent_gate(
        idemp_policy,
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
    let ladder = step_rate_ladder(
        ladder_policy,
        LadderTickIn {
            last_fired_ms: input.last_fired_ms,
            debounce_since_ms: input.debounce_since_ms,
            now_ms: input.now_ms,
            current_level: input.current_level,
            metric: input.metric,
            attempt: input.attempt,
            pressure_active: input.pressure_active,
            recovery_ready: input.recovery_ready,
        },
    )?;
    let drop_poison = idempotent.move_to_dlq;
    let should_retry = logic::and3(
        logic::not(idempotent.duplicate),
        logic::not(drop_poison),
        idempotent.breaker_allowed,
    );
    Ok(ControlRetryOut {
        idempotent,
        ladder,
        should_retry,
        drop_poison,
    })
}

pub fn reconcile_control_ack_ranges(
    range_policy: &RangePolicyTable,
    input: RangeCheckIn,
    acked_segments: &[RangeU32],
) -> Result<RangePlanOut, &'static str> {
    reconcile_ranges(range_policy, input, acked_segments)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;

    #[test]
    fn watermark_hysteresis_pauses_at_128kib_and_resumes_below_64kib() {
        let high = eval_transport_send_flow(
            &DEFAULT_FLOW_WATERMARK_POLICY,
            &DEFAULT_CONGESTION_ACTION_POLICY,
            FlowSampleIn {
                queued_bytes: TRANSPORT_HIGH_WATERMARK_BYTES,
                elapsed_ms: 100,
                available_tokens: 10,
                request_cost: 1,
                inflight_units: 1,
                ack_advance_units: 0,
                currently_paused: false,
            },
        )
        .unwrap();
        assert_eq!(high.action, FlowAction::PauseSenderOnly);
        assert!(high.gate.paused && !high.triggers_reconnect);

        let mid_still_paused = eval_transport_send_flow(
            &DEFAULT_FLOW_WATERMARK_POLICY,
            &DEFAULT_CONGESTION_ACTION_POLICY,
            FlowSampleIn {
                queued_bytes: 96 * 1024,
                elapsed_ms: 100,
                available_tokens: 10,
                request_cost: 1,
                inflight_units: 1,
                ack_advance_units: 0,
                currently_paused: true,
            },
        )
        .unwrap();
        assert!(mid_still_paused.gate.paused && !mid_still_paused.triggers_reconnect);

        let low_resumed = eval_transport_send_flow(
            &DEFAULT_FLOW_WATERMARK_POLICY,
            &DEFAULT_CONGESTION_ACTION_POLICY,
            FlowSampleIn {
                queued_bytes: TRANSPORT_LOW_WATERMARK_BYTES - 1,
                elapsed_ms: 100,
                available_tokens: 10,
                request_cost: 1,
                inflight_units: 1,
                ack_advance_units: 0,
                currently_paused: true,
            },
        )
        .unwrap();
        assert_eq!(low_resumed.action, FlowAction::SendNow);
        assert!(!low_resumed.gate.paused && !low_resumed.triggers_reconnect);
    }

    #[test]
    fn dedupe_retry_ladder_and_ack_ranges_respond_to_table_swap() {
        let ring = [Some(111u64), None, None, None];
        let req = ControlRetryIn {
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            last_fired_ms: Some(1_000),
            debounce_since_ms: Some(1_500),
            key_hash: 222,
            now_ms: 2_000,
            current_level: 1_000,
            metric: 80_000,
            attempt: 2,
            cursor: 1,
            attempts: 2,
            last_failed: true,
            pressure_active: true,
            recovery_ready: false,
        };
        let out_default = eval_control_frame_dedupe_retry(
            &DEFAULT_RETRY_DLQ_POLICY,
            &DEFAULT_RETRY_LADDER_POLICY,
            req,
            &ring,
        )
        .unwrap();
        assert!(out_default.should_retry && !out_default.drop_poison);
        assert_eq!((out_default.ladder.tier_code, out_default.ladder.next_level), (1, 500));

        let strict_dlq = RetryDlqPolicyTable {
            max_attempts: 2,
            ..DEFAULT_RETRY_DLQ_POLICY
        };
        let out_dlq = eval_control_frame_dedupe_retry(
            &strict_dlq,
            &DEFAULT_RETRY_LADDER_POLICY,
            req,
            &ring,
        )
        .unwrap();
        assert!(out_dlq.drop_poison && !out_dlq.should_retry);

        let ack_gap = reconcile_control_ack_ranges(
            &DEFAULT_CONTROL_RANGE_POLICY,
            RangeCheckIn { applied_revision: 1, incoming_revision: 2, window_start: 0, window_end: 10 },
            &[RangeU32::new(0, 4), RangeU32::new(6, 10)],
        )
        .unwrap();
        assert_eq!((ack_gap.has_gap, ack_gap.gap_start, ack_gap.gap_end), (true, 4, 6));
    }
}
