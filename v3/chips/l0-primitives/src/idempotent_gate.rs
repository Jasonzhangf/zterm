// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp, logic, lut, mux,
    ring_dedup::{idempotent_marker_classify, idempotent_seen_check, ring_slot_next, MarkerClass},
    timer::{
        circuit_breaker_step, CircuitBreakerConfig, CircuitBreakerEvent, CircuitBreakerState,
    },
};

pub const IDEMPOTENT_GATE_CHIP_ID: &str = "l0.idempotent_gate";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetryDlqPolicyTable {
    pub breaker: CircuitBreakerConfig,
    pub ring_capacity: u16,
    pub max_attempts: u8,
    pub quarantine_on_duplicate: bool,
    pub reject_empty_marker: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdempotentCheckIn {
    pub breaker_state: CircuitBreakerState,
    pub key_hash: u64,
    pub now_ms: u64,
    pub cursor: u16,
    pub attempts: u8,
    pub last_failed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdempotentGateOut {
    pub next_breaker: CircuitBreakerState,
    pub next_cursor: u16,
    pub accept: bool,
    pub duplicate: bool,
    pub move_to_dlq: bool,
    pub breaker_allowed: bool,
}

const _: () = assert!(core::mem::size_of::<IdempotentCheckIn>() <= 64);
const _: () = assert!(core::mem::size_of::<IdempotentGateOut>() <= 64);

const MARKER_ACCEPT_TABLE: &[(MarkerClass, bool)] = &[
    (MarkerClass::Empty, false),
    (MarkerClass::Echo, false),
    (MarkerClass::Duplicate, false),
    (MarkerClass::New, true),
];

pub fn eval_idempotent_gate(
    policy: &RetryDlqPolicyTable,
    input: IdempotentCheckIn,
    ring: &[Option<u64>],
) -> IdempotentGateOut {
    let duplicate = idempotent_seen_check(ring, &input.key_hash);
    let move_to_dlq = logic::or(
        cmp::ge(input.attempts, policy.max_attempts),
        logic::and(policy.quarantine_on_duplicate, duplicate),
    );
    let ev = mux::mux2(
        move_to_dlq,
        CircuitBreakerEvent::Failure,
        mux::mux2(
            input.last_failed,
            CircuitBreakerEvent::Failure,
            mux::mux2(duplicate, CircuitBreakerEvent::Tick, CircuitBreakerEvent::Success),
        ),
    );
    let cb = circuit_breaker_step(input.breaker_state, policy.breaker, ev, input.now_ms);
    let cap = usize::from(policy.ring_capacity);
    let next_cursor = mux::mux2(
        logic::and(logic::not(duplicate), cb.allowed),
        u16::try_from(ring_slot_next(usize::from(input.cursor), cap)).unwrap_or(0),
        input.cursor,
    );
    let accept = logic::and3(logic::not(duplicate), logic::not(move_to_dlq), cb.allowed);
    IdempotentGateOut {
        next_breaker: cb.state,
        next_cursor,
        accept,
        duplicate,
        move_to_dlq,
        breaker_allowed: cb.allowed,
    }
}

pub fn classify_idempotent_marker(
    policy: &RetryDlqPolicyTable,
    content: &str,
    last_applied: Option<&str>,
    last_synced: Option<&str>,
) -> Result<(MarkerClass, bool), &'static str> {
    let kind = idempotent_marker_classify(content, last_applied, last_synced);
    let base_accept = lut::map_key_or(MARKER_ACCEPT_TABLE, &kind, false)?;
    let is_empty = cmp::eq(kind, MarkerClass::Empty);
    let is_dup = cmp::eq(kind, MarkerClass::Duplicate);
    let allow = logic::or(
        base_accept,
        logic::and(
            is_empty,
            logic::not(policy.reject_empty_marker),
        ),
    );
    let blocked = logic::and(is_dup, policy.quarantine_on_duplicate);
    Ok((kind, logic::and(allow, logic::not(blocked))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::timer::CircuitState;

    #[test]
    fn table_swap_mutates_dlq_and_marker_gate() {
        let base_policy = RetryDlqPolicyTable {
            breaker: CircuitBreakerConfig {
                failure_threshold: 2,
                success_threshold: 1,
                open_timeout_ms: 500,
            },
            ring_capacity: 4,
            max_attempts: 3,
            quarantine_on_duplicate: false,
            reject_empty_marker: true,
        };
        let strict_dlq = RetryDlqPolicyTable {
            max_attempts: 2,
            quarantine_on_duplicate: true,
            reject_empty_marker: false,
            ..base_policy
        };
        let ring = [Some(42u64), None, None, None];
        let req = IdempotentCheckIn {
            breaker_state: CircuitBreakerState {
                phase: CircuitState::Closed,
                failure_streak: 0,
                success_streak: 0,
                opened_at_ms: None,
            },
            key_hash: 42,
            now_ms: 1_000,
            cursor: 1,
            attempts: 2,
            last_failed: false,
        };

        let out_a = eval_idempotent_gate(&base_policy, req, &ring);
        let out_b = eval_idempotent_gate(&strict_dlq, req, &ring);
        assert!(out_a.duplicate && !out_a.move_to_dlq && !out_a.accept);
        assert!(out_b.duplicate && out_b.move_to_dlq && !out_b.accept);

        assert_eq!(
            classify_idempotent_marker(&base_policy, "  ", None, None).unwrap(),
            (MarkerClass::Empty, false)
        );
        assert_eq!(
            classify_idempotent_marker(&strict_dlq, "  ", None, None).unwrap(),
            (MarkerClass::Empty, true)
        );
    }
}
