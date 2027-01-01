// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    fsm::{enabled_ops, transition_reduce, EnabledOp, EnabledOpRow, TransitionOut, TransitionRow},
    logic, mux,
};

pub const FSM_STEP_CHIP_ID: &str = "l0.fsm_step";

#[derive(Debug, Clone, Copy)]
pub struct FsmPolicyTable<'a, S: Copy + PartialEq + 'static, E: Copy + PartialEq, A: Copy, O: Copy + 'static> {
    pub transitions: &'a [TransitionRow<S, E, A>],
    pub ops: &'a [EnabledOpRow<S, O>],
    pub halt_state: S,
    pub block_from_halt: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FsmStepIn {
    pub current_state: u16,
    pub event_code: u16,
    pub seq: u64,
    pub allow_step: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FsmStepOut {
    pub prev_state: u16,
    pub next_state: u16,
    pub action_code: u16,
    pub seq: u64,
    pub applied: bool,
}

const _: () = assert!(core::mem::size_of::<FsmStepIn>() <= 64);
const _: () = assert!(core::mem::size_of::<FsmStepOut>() <= 64);

pub fn step_fsm<'a, S: Copy + PartialEq + 'static, E: Copy + PartialEq, A: Copy, O: Copy + 'static>(
    policy: &FsmPolicyTable<'a, S, E, A, O>,
    state: S,
    event: E,
) -> Result<TransitionOut<S, E, A>, &'static str> {
    let not_halted = logic::implies(policy.block_from_halt, cmp::ne(state, policy.halt_state));
    mux::require(not_halted, "FSM_STATE_HALTED")?;
    transition_reduce(policy.transitions, state, event)
}

pub fn step_fsm_port(
    policy: &FsmPolicyTable<'_, u16, u16, u16, u16>,
    input: FsmStepIn,
) -> Result<FsmStepOut, &'static str> {
    mux::require(input.allow_step, "FSM_STEP_DISABLED")?;
    let outcome = step_fsm(policy, input.current_state, input.event_code)?;
    let changed = cmp::ne(outcome.from, outcome.to);
    Ok(FsmStepOut {
        prev_state: outcome.from,
        next_state: outcome.to,
        action_code: outcome.action,
        seq: mux::mux2(changed, input.seq.saturating_add(1), input.seq),
        applied: true,
    })
}

pub fn project_enabled_ops<S: Copy + PartialEq + 'static, E: Copy + PartialEq, A: Copy, O: Copy + 'static>(
    policy: &FsmPolicyTable<'_, S, E, A, O>,
    state: &S,
) -> Vec<EnabledOp<O>> {
    enabled_ops(policy.ops, state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_fsm_target_and_ops() {
        const TX_A: &[TransitionRow<u16, u16, u16>] = &[TransitionRow {
            from: 0,
            on: 1,
            to: 1,
            action: 100,
        }];
        const TX_B: &[TransitionRow<u16, u16, u16>] = &[TransitionRow {
            from: 0,
            on: 1,
            to: 2,
            action: 200,
        }];
        const OPS_A: &[EnabledOpRow<u16, u16>] = &[EnabledOpRow {
            op: 1,
            allowed_states: &[0],
            disabled_reason: "NOT_READY",
        }];
        const OPS_B: &[EnabledOpRow<u16, u16>] = &[EnabledOpRow {
            op: 1,
            allowed_states: &[1],
            disabled_reason: "LOCKED",
        }];
        let pol_a = FsmPolicyTable {
            transitions: TX_A,
            ops: OPS_A,
            halt_state: 9,
            block_from_halt: true,
        };
        let pol_b = FsmPolicyTable {
            transitions: TX_B,
            ops: OPS_B,
            halt_state: 9,
            block_from_halt: true,
        };
        let req = FsmStepIn {
            current_state: 0,
            event_code: 1,
            seq: 4,
            allow_step: true,
        };
        let out_a = step_fsm_port(&pol_a, req).unwrap();
        let out_b = step_fsm_port(&pol_b, req).unwrap();
        assert_eq!((out_a.next_state, out_a.action_code, out_a.seq), (1, 100, 5));
        assert_eq!((out_b.next_state, out_b.action_code, out_b.seq), (2, 200, 5));
        assert!(project_enabled_ops(&pol_a, &0)[0].enabled);
        assert_eq!(
            project_enabled_ops(&pol_b, &0)[0].disabled_reason,
            Some("LOCKED")
        );

        let halted = step_fsm_port(
            &pol_a,
            FsmStepIn {
                current_state: 9,
                ..req
            },
        );
        assert_eq!(halted.unwrap_err(), "FSM_STATE_HALTED");
    }
}
