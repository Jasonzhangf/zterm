// @chip:circuit-pure
use pipeline_runtime::operators::{arith, cmp, logic, mux, timer};

pub const LEASE_FENCE_CHIP_ID: &str = "l0.lease_fence";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LeasePolicyTable {
    pub ttl_ms: u64,
    pub heartbeat_timeout_ms: u64,
    pub max_missed_beats: u8,
    pub require_strict_generation: bool,
    pub zero_ttl_expires: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LeaseCheckIn {
    pub now_mono_ms: u64,
    pub granted_at_ms: u64,
    pub last_beat_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub miss_streak: u8,
    pub active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LeaseVerdictOut {
    pub latched_at_ms: Option<u64>,
    pub remaining_ms: u64,
    pub effective_generation: u64,
    pub next_miss_streak: u8,
    pub admitted: bool,
    pub timed_out: bool,
    pub expired: bool,
}

const _: () = assert!(core::mem::size_of::<LeaseCheckIn>() <= 64);
const _: () = assert!(core::mem::size_of::<LeaseVerdictOut>() <= 64);

pub fn eval_lease_fence(policy: &LeasePolicyTable, input: LeaseCheckIn) -> LeaseVerdictOut {
    let gen_ok = mux::mux2(
        policy.require_strict_generation,
        cmp::gt(input.caller_generation, input.active_generation),
        cmp::ge(input.caller_generation, input.active_generation),
    );
    let ttl_window = timer::time_window(
        input.now_mono_ms,
        input.granted_at_ms,
        policy.ttl_ms,
        policy.zero_ttl_expires,
    );
    let ttl_hit = cmp::elapsed_ge(input.now_mono_ms, input.granted_at_ms, policy.ttl_ms);
    let expired = logic::and(
        ttl_window.expired,
        mux::mux2(cmp::eq(policy.ttl_ms, 0), policy.zero_ttl_expires, ttl_hit),
    );
    let (timed_out, next_miss_streak) = timer::heartbeat_timeout_gate(
        input.now_mono_ms,
        input.last_beat_ms,
        policy.heartbeat_timeout_ms,
        input.miss_streak,
        policy.max_missed_beats,
    );
    let admitted = logic::and3(gen_ok, logic::not(expired), logic::not(timed_out));
    let latched_at_ms = arith::latch_u64(
        mux::gate_opt(input.active, input.granted_at_ms),
        input.now_mono_ms,
        admitted,
    );
    let effective_generation = mux::mux2(admitted, input.caller_generation, input.active_generation);
    LeaseVerdictOut {
        latched_at_ms,
        remaining_ms: ttl_window.remaining_ms,
        effective_generation,
        next_miss_streak,
        admitted,
        timed_out,
        expired,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_lease_ttl_and_fencing() {
        let base_in = LeaseCheckIn {
            now_mono_ms: 1_500,
            granted_at_ms: 1_000,
            last_beat_ms: 1_400,
            active_generation: 3,
            caller_generation: 3,
            miss_streak: 0,
            active: true,
        };
        let lenient = LeasePolicyTable {
            ttl_ms: 1_000,
            heartbeat_timeout_ms: 500,
            max_missed_beats: 2,
            require_strict_generation: false,
            zero_ttl_expires: true,
        };
        let strict_gen = LeasePolicyTable {
            require_strict_generation: true,
            ..lenient
        };
        let short_ttl = LeasePolicyTable {
            ttl_ms: 400,
            ..lenient
        };
        let out_ok = eval_lease_fence(&lenient, base_in);
        let out_gen_fail = eval_lease_fence(&strict_gen, base_in);
        let out_ttl_fail = eval_lease_fence(&short_ttl, base_in);

        assert!(out_ok.admitted);
        assert_eq!(out_ok.remaining_ms, 500);
        assert_eq!(out_ok.latched_at_ms, Some(1_000));
        assert!(!out_gen_fail.admitted);
        assert_eq!(out_gen_fail.latched_at_ms, None);
        assert!(out_ttl_fail.expired && !out_ttl_fail.admitted);
    }
}
