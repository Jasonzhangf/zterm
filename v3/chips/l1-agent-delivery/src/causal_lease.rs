// @chip:circuit-pure
//! Monotonic-clock lease TTL and causal sequence/revision ordering for durable
//! schedules and agent coordination (never compares peer wall-clock timestamps).

use pipeline_runtime::operators::{cmp, logic, mux};
use zterm_v3_l0::lease_fence::{
    eval_lease_fence, LeaseCheckIn, LeasePolicyTable, LeaseVerdictOut,
};

pub const L1_CAUSAL_LEASE_CHIP_ID: &str = "l1.agent_delivery.causal_lease";

pub const DEFAULT_SCHEDULE_LEASE_POLICY: LeasePolicyTable = LeasePolicyTable {
    ttl_ms: 30_000,
    heartbeat_timeout_ms: 10_000,
    max_missed_beats: 3,
    require_strict_generation: true,
    zero_ttl_expires: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScheduleLeasePolicy {
    pub lease: LeasePolicyTable,
    pub min_sequence_step: u64,
    pub require_monotonic_revision: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScheduleCausalIn {
    pub now_mono_ms: u64,
    pub granted_mono_ms: u64,
    pub last_beat_mono_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub active_revision: u64,
    pub incoming_revision: u64,
    pub miss_streak: u8,
    pub active: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScheduleCausalOut {
    pub lease_verdict: LeaseVerdictOut,
    pub effective_revision: u64,
    pub causal_order_ok: bool,
    pub accepted: bool,
}

const _: () = assert!(core::mem::size_of::<ScheduleCausalIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ScheduleCausalOut>() <= 128);

pub fn eval_schedule_causal_lease(
    policy: &ScheduleLeasePolicy,
    input: ScheduleCausalIn,
) -> ScheduleCausalOut {
    let lease_verdict = eval_lease_fence(
        &policy.lease,
        LeaseCheckIn {
            now_mono_ms: input.now_mono_ms,
            granted_at_ms: input.granted_mono_ms,
            last_beat_ms: input.last_beat_mono_ms,
            active_generation: input.active_generation,
            caller_generation: input.caller_generation,
            miss_streak: input.miss_streak,
            active: input.active,
        },
    );
    let expected_min = input.active_revision.saturating_add(policy.min_sequence_step);
    let causal_order_ok = logic::implies(
        policy.require_monotonic_revision,
        cmp::ge(input.incoming_revision, expected_min),
    );
    let accepted = logic::and(lease_verdict.admitted, causal_order_ok);
    let effective_revision = mux::mux2(accepted, input.incoming_revision, input.active_revision);
    ScheduleCausalOut {
        lease_verdict,
        effective_revision,
        causal_order_ok,
        accepted,
    }
}

pub fn recompute_next_fire_ms(
    policy: &ScheduleLeasePolicy,
    last_fire_mono_ms: u64,
    interval_ms: u64,
    now_mono_ms: u64,
) -> u64 {
    let safe_interval = mux::mux2(cmp::eq(interval_ms, 0), policy.lease.ttl_ms, interval_ms);
    let candidate = last_fire_mono_ms.saturating_add(safe_interval);
    mux::mux2(
        cmp::gt(candidate, now_mono_ms),
        candidate,
        now_mono_ms.saturating_add(safe_interval),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monotonic_causal_revision_rejects_stale_and_recomputes_schedule() {
        let pol = ScheduleLeasePolicy {
            lease: DEFAULT_SCHEDULE_LEASE_POLICY,
            min_sequence_step: 1,
            require_monotonic_revision: true,
        };
        let fresh = eval_schedule_causal_lease(
            &pol,
            ScheduleCausalIn {
                now_mono_ms: 10_000,
                granted_mono_ms: 5_000,
                last_beat_mono_ms: 9_000,
                active_generation: 2,
                caller_generation: 3,
                active_revision: 10,
                incoming_revision: 11,
                miss_streak: 0,
                active: true,
            },
        );
        assert!(fresh.accepted && fresh.causal_order_ok);
        assert_eq!(fresh.effective_revision, 11);

        let stale = eval_schedule_causal_lease(
            &pol,
            ScheduleCausalIn {
                now_mono_ms: 10_000,
                granted_mono_ms: 5_000,
                last_beat_mono_ms: 9_000,
                active_generation: 2,
                caller_generation: 3,
                active_revision: 10,
                incoming_revision: 10,
                miss_streak: 0,
                active: true,
            },
        );
        assert!(!stale.accepted && !stale.causal_order_ok);
        assert_eq!(stale.effective_revision, 10);

        assert_eq!(recompute_next_fire_ms(&pol, 1_000, 5_000, 20_000), 25_000);
        assert_eq!(recompute_next_fire_ms(&pol, 22_000, 5_000, 20_000), 27_000);
    }

    #[test]
    fn table_swap_mutates_causal_step_and_strictness() {
        let strict = ScheduleLeasePolicy {
            lease: DEFAULT_SCHEDULE_LEASE_POLICY,
            min_sequence_step: 2,
            require_monotonic_revision: true,
        };
        let relaxed = ScheduleLeasePolicy {
            lease: LeasePolicyTable {
                require_strict_generation: false,
                ..DEFAULT_SCHEDULE_LEASE_POLICY
            },
            min_sequence_step: 1,
            require_monotonic_revision: false,
        };
        let req = ScheduleCausalIn {
            now_mono_ms: 5_000,
            granted_mono_ms: 1_000,
            last_beat_mono_ms: 4_500,
            active_generation: 4,
            caller_generation: 4,
            active_revision: 10,
            incoming_revision: 10,
            miss_streak: 0,
            active: true,
        };
        assert!(!eval_schedule_causal_lease(&strict, req).accepted);
        assert!(eval_schedule_causal_lease(&relaxed, req).accepted);
    }
}
