// @chip:circuit-pure
//! Idempotent consumer dedupe, bounded retry ladder, and poison-pill DLQ routing
//! composed on `l0.idempotent_gate` and `l0.rate_ladder`.

use pipeline_runtime::operators::{
    budget::TierRow,
    cmp, logic, mux,
    ring_dedup::MarkerClass,
    timer::{CircuitBreakerState, RetryBackoffRow},
};
use zterm_v3_l0::{
    idempotent_gate::{
        classify_idempotent_marker, eval_idempotent_gate, IdempotentCheckIn, IdempotentGateOut,
        RetryDlqPolicyTable,
    },
    rate_ladder::{step_rate_ladder, LadderBudgetTable, LadderTickIn, LadderTickOut},
};

pub const L1_DLQ_RETRY_CHIP_ID: &str = "l1.agent_delivery.dlq_retry";

pub const DEFAULT_RETRY_LADDER: &[u32] = &[100, 250, 500, 1_000, 2_500];

// @table:decisions id=l1_agent_delivery.retry_backoff hit=ordered
pub const DEFAULT_RETRY_BACKOFF_ROWS: &[RetryBackoffRow<u8>] = &[
    RetryBackoffRow {
        min_attempt: 1,
        max_attempt: Some(2),
        action: RetryPolicyCode::RetryWithDelay as u8,
        base_delay_ms: 250,
        multiplier_num: 2,
        multiplier_den: 1,
        max_delay_ms: 2_000,
    },
    RetryBackoffRow {
        min_attempt: 3,
        max_attempt: Some(4),
        action: RetryPolicyCode::RetryWithDelay as u8,
        base_delay_ms: 1_000,
        multiplier_num: 2,
        multiplier_den: 1,
        max_delay_ms: 10_000,
    },
    RetryBackoffRow {
        min_attempt: 5,
        max_attempt: None,
        action: RetryPolicyCode::QuarantinePoison as u8,
        base_delay_ms: 0,
        multiplier_num: 1,
        multiplier_den: 1,
        max_delay_ms: 0,
    },
];

// @table:decisions id=l1_agent_delivery.retry_tiers hit=ordered
pub const DEFAULT_RETRY_TIER_ROWS: &[TierRow<u8>] = &[
    TierRow { min_metric: 0, max_metric: Some(2), tier: 1 },
    TierRow { min_metric: 3, max_metric: Some(4), tier: 2 },
    TierRow { min_metric: 5, max_metric: None, tier: 3 },
];

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RetryPolicyCode {
    RetryWithDelay = 1,
    QuarantinePoison = 2,
    HoldCircuitOpen = 3,
    SkipDuplicate = 4,
}

#[derive(Debug, Clone, Copy)]
pub struct InboxPolicyTable<'a> {
    pub idempotency: RetryDlqPolicyTable,
    pub backoff_ladder: LadderBudgetTable<'a>,
    pub poison_attempt_limit: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InboxEvalIn {
    pub breaker_state: CircuitBreakerState,
    pub request_key_hash: u64,
    pub last_fired_ms: Option<u64>,
    pub debounce_since_ms: Option<u64>,
    pub now_mono_ms: u64,
    pub ring_cursor: u16,
    pub attempt_count: u8,
    pub last_failed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InboxEvalOut {
    pub gate: IdempotentGateOut,
    pub ladder: LadderTickOut,
    pub policy_code: u8,
    pub poison_quarantined: bool,
}

const _: () = assert!(core::mem::size_of::<InboxEvalIn>() <= 128);
const _: () = assert!(core::mem::size_of::<InboxEvalOut>() <= 128);

pub fn eval_inbox_delivery(
    policy: &InboxPolicyTable<'_>,
    input: InboxEvalIn,
    seen_keys: &[Option<u64>],
) -> Result<InboxEvalOut, &'static str> {
    let gate = eval_idempotent_gate(
        &policy.idempotency,
        IdempotentCheckIn {
            breaker_state: input.breaker_state,
            key_hash: input.request_key_hash,
            now_ms: input.now_mono_ms,
            cursor: input.ring_cursor,
            attempts: input.attempt_count,
            last_failed: input.last_failed,
        },
        seen_keys,
    );
    let ladder = step_rate_ladder(
        &policy.backoff_ladder,
        LadderTickIn {
            last_fired_ms: input.last_fired_ms,
            debounce_since_ms: input.debounce_since_ms,
            now_ms: input.now_mono_ms,
            current_level: DEFAULT_RETRY_LADDER[0],
            metric: u32::from(input.attempt_count),
            attempt: u32::from(input.attempt_count.max(1)),
            pressure_active: input.last_failed,
            recovery_ready: logic::not(input.last_failed),
        },
    )?;
    let poison_quarantined = logic::or(
        gate.move_to_dlq,
        cmp::ge(input.attempt_count, policy.poison_attempt_limit),
    );
    let policy_code = mux::mux2(
        poison_quarantined,
        RetryPolicyCode::QuarantinePoison as u8,
        mux::mux2(
            gate.duplicate,
            RetryPolicyCode::SkipDuplicate as u8,
            mux::mux2(
                logic::not(gate.breaker_allowed),
                RetryPolicyCode::HoldCircuitOpen as u8,
                ladder.retry_action,
            ),
        ),
    );
    Ok(InboxEvalOut {
        gate,
        ladder,
        policy_code,
        poison_quarantined,
    })
}

pub fn classify_delivery_marker(
    policy: &InboxPolicyTable<'_>,
    marker: &str,
    last_applied: Option<&str>,
    last_synced: Option<&str>,
) -> Result<(MarkerClass, bool), &'static str> {
    classify_idempotent_marker(&policy.idempotency, marker, last_applied, last_synced)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::{CircuitBreakerConfig, CircuitState};

    fn base_policy() -> InboxPolicyTable<'static> {
        InboxPolicyTable {
            idempotency: RetryDlqPolicyTable {
                breaker: CircuitBreakerConfig {
                    failure_threshold: 3,
                    success_threshold: 1,
                    open_timeout_ms: 1_000,
                },
                ring_capacity: 4,
                max_attempts: 5,
                quarantine_on_duplicate: false,
                reject_empty_marker: true,
            },
            backoff_ladder: LadderBudgetTable {
                ladder: DEFAULT_RETRY_LADDER,
                backoff_rows: DEFAULT_RETRY_BACKOFF_ROWS,
                tier_rows: DEFAULT_RETRY_TIER_ROWS,
                cooldown_ms: 200,
                debounce_hold_ms: 100,
                down_steps: 1,
                floor_value: 100,
                ceiling_value: 2_500,
            },
            poison_attempt_limit: 5,
        }
    }

    #[test]
    fn duplicate_is_skipped_and_poison_moves_to_dlq() {
        let pol = base_policy();
        let ring = [Some(123u64), None, None, None];
        let base_in = InboxEvalIn {
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            request_key_hash: 123,
            last_fired_ms: None,
            debounce_since_ms: None,
            now_mono_ms: 5_000,
            ring_cursor: 1,
            attempt_count: 1,
            last_failed: false,
        };
        let dup_out = eval_inbox_delivery(&pol, base_in, &ring).unwrap();
        assert!(dup_out.gate.duplicate);
        assert_eq!(dup_out.policy_code, RetryPolicyCode::SkipDuplicate as u8);
        assert!(!dup_out.poison_quarantined);

        let poison_out = eval_inbox_delivery(
            &pol,
            InboxEvalIn {
                request_key_hash: 999,
                attempt_count: 5,
                last_failed: true,
                ..base_in
            },
            &ring,
        )
        .unwrap();
        assert!(poison_out.poison_quarantined);
        assert_eq!(poison_out.policy_code, RetryPolicyCode::QuarantinePoison as u8);
    }

    #[test]
    fn table_swap_mutates_poison_threshold_and_backoff_delay() {
        const FAST_BACKOFF: &[RetryBackoffRow<u8>] = &[RetryBackoffRow {
            min_attempt: 1,
            max_attempt: None,
            action: RetryPolicyCode::RetryWithDelay as u8,
            base_delay_ms: 50,
            multiplier_num: 1,
            multiplier_den: 1,
            max_delay_ms: 50,
        }];
        let pol_a = base_policy();
        let pol_b = InboxPolicyTable {
            idempotency: RetryDlqPolicyTable {
                max_attempts: 2,
                ..pol_a.idempotency
            },
            backoff_ladder: LadderBudgetTable {
                backoff_rows: FAST_BACKOFF,
                ..pol_a.backoff_ladder
            },
            poison_attempt_limit: 2,
        };
        let ring = [None; 4];
        let req = InboxEvalIn {
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            request_key_hash: 77,
            last_fired_ms: None,
            debounce_since_ms: None,
            now_mono_ms: 2_000,
            ring_cursor: 0,
            attempt_count: 2,
            last_failed: true,
        };
        let out_a = eval_inbox_delivery(&pol_a, req, &ring).unwrap();
        let out_b = eval_inbox_delivery(&pol_b, req, &ring).unwrap();
        assert!(!out_a.poison_quarantined);
        assert_eq!(out_a.ladder.retry_delay_ms, 500);
        assert!(out_b.poison_quarantined);
        assert_eq!(out_b.ladder.retry_delay_ms, 50);
    }
}
