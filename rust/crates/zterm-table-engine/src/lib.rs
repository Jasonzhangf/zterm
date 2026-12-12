//! Zero-IO declarative table-driven FSM engine for Rust crates in zterm.
//!
//! Every stateful domain object declares:
//! 1. `const TRANSITIONS: &[TransitionRule<S, M, E, C, A>]`
//! 2. `const ENABLED_OPS: &[EnabledOpRule<S, M, Op, C>]`
//!
//! Evaluation is strictly Fail-Closed: undeclared `(state, event)` edges or
//! explicit refusal rules return `Err(&'static str)` with zero side effects.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StateMatch<S: 'static> {
    Any,
    Exact(S),
    OneOf(&'static [S]),
}

impl<S: Copy + PartialEq + 'static> StateMatch<S> {
    pub fn matches(&self, current: S) -> bool {
        match self {
            StateMatch::Any => true,
            StateMatch::Exact(s) => *s == current,
            StateMatch::OneOf(list) => list.contains(&current),
        }
    }
}

pub struct TransitionRule<S: 'static, M, E, C, A> {
    pub from: StateMatch<S>,
    pub guard: fn(&M, &E, &C) -> bool,
    pub apply: fn(&M, &E, &C) -> Result<(M, A), &'static str>,
}

pub struct EnabledOpRule<S: 'static, M, Op: Copy, C> {
    pub op: Op,
    pub allowed: StateMatch<S>,
    pub guard: fn(&M, &C) -> bool,
    pub disabled_reason: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EnabledOp<Op> {
    pub op: Op,
    pub enabled: bool,
    pub reason: Option<&'static str>,
}

pub fn always_true<M, C>(_m: &M, _c: &C) -> bool {
    true
}

pub fn table_evaluate_transition<S, M, E, C, A>(
    rules: &[TransitionRule<S, M, E, C, A>],
    current_state: S,
    memory: &M,
    event: &E,
    ctx: &C,
    default_refusal: &'static str,
) -> Result<(M, A), &'static str>
where
    S: Copy + PartialEq + 'static,
{
    for rule in rules {
        if !rule.from.matches(current_state) {
            continue;
        }
        if !(rule.guard)(memory, event, ctx) {
            continue;
        }
        return (rule.apply)(memory, event, ctx);
    }
    Err(default_refusal)
}

pub fn table_enabled_operations<S, M, Op, C>(
    rules: &[EnabledOpRule<S, M, Op, C>],
    current_state: S,
    memory: &M,
    ctx: &C,
) -> Vec<EnabledOp<Op>>
where
    S: Copy + PartialEq + 'static,
    Op: Copy,
{
    rules
        .iter()
        .map(|rule| {
            let enabled = rule.allowed.matches(current_state) && (rule.guard)(memory, ctx);
            EnabledOp {
                op: rule.op,
                enabled,
                reason: if enabled { None } else { Some(rule.disabled_reason) },
            }
        })
        .collect()
}

pub fn is_op_enabled<Op: PartialEq>(ops: &[EnabledOp<Op>], target: Op) -> bool {
    ops.iter().any(|entry| entry.op == target && entry.enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum State {
        Idle,
        Running,
        Locked,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Op {
        Start,
        Stop,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Event {
        Start { force: bool },
        Stop,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    struct Mem {
        state: State,
        runs: u32,
    }

    fn guard_start(_m: &Mem, ev: &Event, _ctx: &()) -> bool {
        matches!(ev, Event::Start { .. })
    }

    fn apply_start(m: &Mem, _ev: &Event, _ctx: &()) -> Result<(Mem, &'static str), &'static str> {
        Ok((
            Mem {
                state: State::Running,
                runs: m.runs + 1,
            },
            "started",
        ))
    }

    fn guard_locked_unforced(_m: &Mem, ev: &Event, _ctx: &()) -> bool {
        matches!(ev, Event::Start { force: false })
    }

    fn apply_locked_refusal(
        _m: &Mem,
        _ev: &Event,
        _ctx: &(),
    ) -> Result<(Mem, &'static str), &'static str> {
        Err("locked without force")
    }

    fn guard_stop(_m: &Mem, ev: &Event, _ctx: &()) -> bool {
        matches!(ev, Event::Stop)
    }

    fn apply_stop(m: &Mem, _ev: &Event, _ctx: &()) -> Result<(Mem, &'static str), &'static str> {
        Ok((
            Mem {
                state: State::Idle,
                runs: m.runs,
            },
            "stopped",
        ))
    }

    const RULES: &[TransitionRule<State, Mem, Event, (), &'static str>] = &[
        TransitionRule {
            from: StateMatch::Exact(State::Idle),
            guard: guard_start,
            apply: apply_start,
        },
        TransitionRule {
            from: StateMatch::Exact(State::Locked),
            guard: guard_locked_unforced,
            apply: apply_locked_refusal,
        },
        TransitionRule {
            from: StateMatch::Exact(State::Running),
            guard: guard_stop,
            apply: apply_stop,
        },
    ];

    const OPS: &[EnabledOpRule<State, Mem, Op, ()>] = &[
        EnabledOpRule {
            op: Op::Start,
            allowed: StateMatch::Exact(State::Idle),
            guard: always_true,
            disabled_reason: "must be Idle",
        },
        EnabledOpRule {
            op: Op::Stop,
            allowed: StateMatch::Exact(State::Running),
            guard: always_true,
            disabled_reason: "must be Running",
        },
    ];

    #[test]
    fn evaluates_valid_transitions_and_fails_closed_on_undeclared_edges() {
        let m0 = Mem {
            state: State::Idle,
            runs: 0,
        };
        let ops0 = table_enabled_operations(OPS, m0.state, &m0, &());
        assert!(is_op_enabled(&ops0, Op::Start));
        assert!(!is_op_enabled(&ops0, Op::Stop));

        // Undeclared Stop in Idle fails closed
        assert_eq!(
            table_evaluate_transition(RULES, m0.state, &m0, &Event::Stop, &(), "undeclared"),
            Err("undeclared")
        );

        let (m1, action) =
            table_evaluate_transition(RULES, m0.state, &m0, &Event::Start { force: false }, &(), "undeclared")
                .unwrap();
        assert_eq!(m1.state, State::Running);
        assert_eq!(m1.runs, 1);
        assert_eq!(action, "started");

        // Explicit refusal row in Locked
        let locked = Mem {
            state: State::Locked,
            runs: 1,
        };
        assert_eq!(
            table_evaluate_transition(
                RULES,
                locked.state,
                &locked,
                &Event::Start { force: false },
                &(),
                "undeclared"
            ),
            Err("locked without force")
        );
    }
}
