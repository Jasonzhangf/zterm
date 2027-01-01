// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith,
    budget::{select_tier, TierRow},
    logic, mux,
    timer::{cooldown_gate, debounce_latch, retry_backoff_fold, RetryBackoffRow},
};

pub const RATE_LADDER_CHIP_ID: &str = "l0.rate_ladder";

#[derive(Debug, Clone, Copy)]
pub struct LadderBudgetTable<'a> {
    pub ladder: &'a [u32],
    pub backoff_rows: &'a [RetryBackoffRow<u8>],
    pub tier_rows: &'a [TierRow<u8>],
    pub cooldown_ms: u64,
    pub debounce_hold_ms: u64,
    pub down_steps: usize,
    pub floor_value: u32,
    pub ceiling_value: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LadderTickIn {
    pub last_fired_ms: Option<u64>,
    pub debounce_since_ms: Option<u64>,
    pub now_ms: u64,
    pub current_level: u32,
    pub metric: u32,
    pub attempt: u32,
    pub pressure_active: bool,
    pub recovery_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LadderTickOut {
    pub next_debounce_since_ms: Option<u64>,
    pub retry_delay_ms: u64,
    pub next_level: u32,
    pub tier_code: u8,
    pub retry_action: u8,
    pub cooldown_open: bool,
    pub debounced_trigger: bool,
}

const _: () = assert!(core::mem::size_of::<LadderTickIn>() <= 64);
const _: () = assert!(core::mem::size_of::<LadderTickOut>() <= 64);

pub fn step_rate_ladder(
    policy: &LadderBudgetTable<'_>,
    input: LadderTickIn,
) -> Result<LadderTickOut, &'static str> {
    let cooldown_open = cooldown_gate(input.now_ms, input.last_fired_ms, policy.cooldown_ms);
    let (debounced_trigger, next_debounce_since_ms) = debounce_latch(
        input.now_ms,
        input.pressure_active,
        input.debounce_since_ms,
        policy.debounce_hold_ms,
    );
    let down_level = arith::ladder_step_down(
        policy.ladder,
        input.current_level,
        policy.down_steps,
        policy.floor_value,
    );
    let up_level = arith::ladder_step_up(policy.ladder, input.current_level, policy.ceiling_value);
    let should_down = logic::and(debounced_trigger, cooldown_open);
    let should_up = logic::and3(
        logic::not(input.pressure_active),
        input.recovery_ready,
        cooldown_open,
    );
    let raw_next = mux::mux2(
        should_down,
        down_level,
        mux::mux2(should_up, up_level, input.current_level),
    );
    let next_level = arith::clamp_u32(raw_next, policy.floor_value, policy.ceiling_value);
    let tier_code = select_tier(policy.tier_rows, u64::from(input.metric))?;
    let backoff = retry_backoff_fold(policy.backoff_rows, input.attempt)?;
    Ok(LadderTickOut {
        next_debounce_since_ms,
        retry_delay_ms: backoff.delay_ms,
        next_level,
        tier_code,
        retry_action: backoff.action,
        cooldown_open,
        debounced_trigger,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_ladder_backoff_and_tier() {
        const LADDER: &[u32] = &[100, 200, 400, 800];
        const BACKOFF_A: &[RetryBackoffRow<u8>] = &[RetryBackoffRow {
            min_attempt: 1,
            max_attempt: Some(4),
            action: 1,
            base_delay_ms: 100,
            multiplier_num: 2,
            multiplier_den: 1,
            max_delay_ms: 1_000,
        }];
        const BACKOFF_B: &[RetryBackoffRow<u8>] = &[RetryBackoffRow {
            min_attempt: 1,
            max_attempt: Some(4),
            action: 2,
            base_delay_ms: 250,
            multiplier_num: 2,
            multiplier_den: 1,
            max_delay_ms: 1_000,
        }];
        const TIERS_A: &[TierRow<u8>] = &[
            TierRow { min_metric: 0, max_metric: Some(50), tier: 1 },
            TierRow { min_metric: 51, max_metric: None, tier: 2 },
        ];
        const TIERS_B: &[TierRow<u8>] = &[
            TierRow { min_metric: 0, max_metric: Some(100), tier: 9 },
            TierRow { min_metric: 101, max_metric: None, tier: 10 },
        ];
        let pol_a = LadderBudgetTable {
            ladder: LADDER,
            backoff_rows: BACKOFF_A,
            tier_rows: TIERS_A,
            cooldown_ms: 500,
            debounce_hold_ms: 200,
            down_steps: 1,
            floor_value: 100,
            ceiling_value: 800,
        };
        let pol_b = LadderBudgetTable {
            backoff_rows: BACKOFF_B,
            tier_rows: TIERS_B,
            down_steps: 2,
            ..pol_a
        };
        let tick = LadderTickIn {
            last_fired_ms: Some(1_000),
            debounce_since_ms: Some(1_500),
            now_ms: 1_800,
            current_level: 800,
            metric: 40,
            attempt: 2,
            pressure_active: true,
            recovery_ready: false,
        };
        let out_a = step_rate_ladder(&pol_a, tick).unwrap();
        let out_b = step_rate_ladder(&pol_b, tick).unwrap();
        assert_eq!((out_a.next_level, out_a.tier_code, out_a.retry_action, out_a.retry_delay_ms), (400, 1, 1, 200));
        assert_eq!((out_b.next_level, out_b.tier_code, out_b.retry_action, out_b.retry_delay_ms), (200, 9, 2, 500));
    }
}
