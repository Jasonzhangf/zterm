// @chip:circuit-pure
use pipeline_runtime::operators::{logic, mux};
use zterm_v3_l0::lease_fence::{eval_lease_fence, LeaseCheckIn, LeasePolicyTable};

pub const INPUT_LEASE_CHIP_ID: &str = "l1.remote_window.input_lease";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputLeasePolicy {
    pub lease: LeasePolicyTable,
    pub reject_stale_bounds: bool,
    pub require_active_target: bool,
}

pub const DEFAULT_INPUT_LEASE_POLICY: InputLeasePolicy = InputLeasePolicy {
    lease: LeasePolicyTable {
        ttl_ms: 5_000,
        heartbeat_timeout_ms: 1_500,
        max_missed_beats: 2,
        require_strict_generation: false,
        zero_ttl_expires: true,
    },
    reject_stale_bounds: true,
    require_active_target: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputTargetLeaseIn {
    pub now_mono_ms: u64,
    pub granted_at_ms: u64,
    pub last_beat_ms: u64,
    pub active_generation: u64,
    pub caller_generation: u64,
    pub target_window_id: u64,
    pub miss_streak: u8,
    pub active: bool,
    pub has_live_bounds: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputTargetLeaseOut {
    pub latched_at_ms: Option<u64>,
    pub remaining_ms: u64,
    pub effective_generation: u64,
    pub target_window_id: u64,
    pub next_miss_streak: u8,
    pub admitted: bool,
    pub timed_out: bool,
    pub expired: bool,
    pub bounds_fresh: bool,
}

const _: () = assert!(core::mem::size_of::<InputTargetLeaseIn>() <= 128);
const _: () = assert!(core::mem::size_of::<InputTargetLeaseOut>() <= 128);

pub fn guard_input_target_lease(
    policy: &InputLeasePolicy,
    input: InputTargetLeaseIn,
) -> InputTargetLeaseOut {
    let verdict = eval_lease_fence(
        &policy.lease,
        LeaseCheckIn {
            now_mono_ms: input.now_mono_ms,
            granted_at_ms: input.granted_at_ms,
            last_beat_ms: input.last_beat_ms,
            active_generation: input.active_generation,
            caller_generation: input.caller_generation,
            miss_streak: input.miss_streak,
            active: input.active,
        },
    );
    let bounds_fresh = logic::implies(policy.reject_stale_bounds, input.has_live_bounds);
    let target_ok = logic::implies(policy.require_active_target, input.active);
    let admitted = logic::and3(verdict.admitted, bounds_fresh, target_ok);
    let effective_generation = mux::mux2(
        admitted,
        verdict.effective_generation,
        input.active_generation,
    );
    InputTargetLeaseOut {
        latched_at_ms: mux::gate_opt(admitted, verdict.latched_at_ms.unwrap_or(input.granted_at_ms)),
        remaining_ms: verdict.remaining_ms,
        effective_generation,
        target_window_id: input.target_window_id,
        next_miss_streak: verdict.next_miss_streak,
        admitted,
        timed_out: verdict.timed_out,
        expired: verdict.expired,
        bounds_fresh,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_generation_or_stale_bounds_blocks_input_target() {
        let base = InputTargetLeaseIn {
            now_mono_ms: 2_000,
            granted_at_ms: 1_000,
            last_beat_ms: 1_800,
            active_generation: 5,
            caller_generation: 5,
            target_window_id: 77,
            miss_streak: 0,
            active: true,
            has_live_bounds: true,
        };
        assert!(guard_input_target_lease(&DEFAULT_INPUT_LEASE_POLICY, base).admitted);

        let stale_gen = guard_input_target_lease(
            &DEFAULT_INPUT_LEASE_POLICY,
            InputTargetLeaseIn {
                caller_generation: 4,
                ..base
            },
        );
        assert!(!stale_gen.admitted);
        assert_eq!(stale_gen.effective_generation, 5);

        let stale_bounds = guard_input_target_lease(
            &DEFAULT_INPUT_LEASE_POLICY,
            InputTargetLeaseIn {
                has_live_bounds: false,
                ..base
            },
        );
        assert!(!stale_bounds.admitted);
        assert!(!stale_bounds.bounds_fresh);
    }

    #[test]
    fn table_swap_changes_strict_generation_and_bounds_policy() {
        let req = InputTargetLeaseIn {
            now_mono_ms: 2_000,
            granted_at_ms: 1_000,
            last_beat_ms: 1_800,
            active_generation: 3,
            caller_generation: 3,
            target_window_id: 12,
            miss_streak: 0,
            active: true,
            has_live_bounds: false,
        };
        let lenient_bounds = InputLeasePolicy {
            reject_stale_bounds: false,
            ..DEFAULT_INPUT_LEASE_POLICY
        };
        let strict_gen = InputLeasePolicy {
            lease: LeasePolicyTable {
                require_strict_generation: true,
                ..DEFAULT_INPUT_LEASE_POLICY.lease
            },
            reject_stale_bounds: false,
            require_active_target: true,
        };
        assert!(guard_input_target_lease(&lenient_bounds, req).admitted);
        assert!(!guard_input_target_lease(&strict_gen, req).admitted);
    }
}
