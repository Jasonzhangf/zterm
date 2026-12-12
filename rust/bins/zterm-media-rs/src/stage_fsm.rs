//! Pure zero-IO table-driven FSM operator for daemon-owned desktop window stage slot lifecycle.
//! Governs slot assignment, LRU eviction, overflow minimization, and priority relayout
//! without touching macOS Accessibility APIs.

use std::collections::{HashMap, HashSet};
use zterm_table_engine::{
    table_enabled_operations, table_evaluate_transition, EnabledOpRule, StateMatch, TransitionRule,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageWindowState {
    Staged(usize),
    OverflowMinimized,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StageCapacityState {
    Empty,
    HasFreeSlot,
    Full,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageOp {
    AssignOrFocus,
    EvictLru,
    RelayoutByPriority,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnabledStageOp {
    pub op: StageOp,
    pub enabled: bool,
    pub reason: Option<&'static str>,
}

#[derive(Debug, Clone, Default)]
pub struct StageMemory {
    pub max_capacity: usize,
    pub slots: HashMap<(i32, u32), StageWindowState>,
    pub last_used_seq: HashMap<(i32, u32), u64>,
    pub seq_counter: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StageAssignmentPlan {
    pub assigned_slot: usize,
    pub evicted_to_minimize: Option<(i32, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StageTransitionSpecRow {
    pub from: &'static str,
    pub op: &'static str,
    pub guard: &'static str,
    pub to: &'static str,
    pub emit: &'static str,
}

// @table:transitions object=StageCapacity module=stage_fsm initial=StageEmpty
pub const STAGE_TRANSITION_SPEC: &[StageTransitionSpecRow] = &[
    StageTransitionSpecRow {
        from: "StageEmpty",
        op: "AssignOrFocus",
        guard: "capacity_gt_1",
        to: "StageHasFreeSlot",
        emit: "slot_assigned",
    },
    StageTransitionSpecRow {
        from: "StageEmpty",
        op: "AssignOrFocus",
        guard: "capacity_eq_1",
        to: "StageFull",
        emit: "slot_assigned",
    },
    StageTransitionSpecRow {
        from: "StageHasFreeSlot",
        op: "AssignOrFocus",
        guard: "slots_remain",
        to: "StageHasFreeSlot",
        emit: "slot_assigned",
    },
    StageTransitionSpecRow {
        from: "StageHasFreeSlot",
        op: "AssignOrFocus",
        guard: "last_free_slot",
        to: "StageFull",
        emit: "slot_assigned",
    },
    StageTransitionSpecRow {
        from: "StageFull",
        op: "EvictLru",
        guard: "victim_available",
        to: "StageFull",
        emit: "lru_evicted_to_overflow",
    },
    StageTransitionSpecRow {
        from: "StageFull",
        op: "RelayoutByPriority",
        guard: "window_closed_to_partial",
        to: "StageHasFreeSlot",
        emit: "slot_freed",
    },
    StageTransitionSpecRow {
        from: "StageHasFreeSlot",
        op: "RelayoutByPriority",
        guard: "all_windows_closed",
        to: "StageEmpty",
        emit: "stage_cleared",
    },
];

fn guard_has_capacity(m: &StageMemory, _active_count: &usize) -> bool {
    m.max_capacity >= 1
}

fn guard_stage_full(m: &StageMemory, _active_count: &usize) -> bool {
    m.staged_count() >= m.max_capacity
}

fn guard_has_active_windows(_m: &StageMemory, active_window_count: &usize) -> bool {
    *active_window_count > 0
}

const STAGE_ENABLED_OPS: &[EnabledOpRule<StageCapacityState, StageMemory, StageOp, usize>] = &[
    EnabledOpRule {
        op: StageOp::AssignOrFocus,
        allowed: StateMatch::Any,
        guard: guard_has_capacity,
        disabled_reason: "stage capacity is zero",
    },
    EnabledOpRule {
        op: StageOp::EvictLru,
        allowed: StateMatch::Exact(StageCapacityState::Full),
        guard: guard_stage_full,
        disabled_reason: "free slot available; eviction not required",
    },
    EnabledOpRule {
        op: StageOp::RelayoutByPriority,
        allowed: StateMatch::Any,
        guard: guard_has_active_windows,
        disabled_reason: "no open windows to relayout",
    },
];

fn find_free_slot(mem: &StageMemory) -> Option<usize> {
    let used_slots: HashSet<usize> = mem
        .slots
        .values()
        .filter_map(|s| match s {
            StageWindowState::Staged(idx) => Some(*idx),
            StageWindowState::OverflowMinimized => None,
        })
        .collect();
    (0..mem.max_capacity).find(|idx| !used_slots.contains(idx))
}

fn guard_already_staged(
    m: &StageMemory,
    key: &(i32, u32),
    _protected: &HashSet<(i32, u32)>,
) -> bool {
    matches!(m.slots.get(key), Some(StageWindowState::Staged(_)))
}

fn apply_keep_staged_slot(
    m: &StageMemory,
    key: &(i32, u32),
    _protected: &HashSet<(i32, u32)>,
) -> Result<(StageMemory, StageAssignmentPlan), &'static str> {
    let mut next = m.clone();
    next.seq_counter += 1;
    let seq = next.seq_counter;
    next.last_used_seq.insert(*key, seq);
    let Some(StageWindowState::Staged(slot)) = next.slots.get(key).copied() else {
        return Err("window slot disappeared");
    };
    Ok((
        next,
        StageAssignmentPlan {
            assigned_slot: slot,
            evicted_to_minimize: None,
        },
    ))
}

fn guard_free_slot_available(
    m: &StageMemory,
    _key: &(i32, u32),
    _protected: &HashSet<(i32, u32)>,
) -> bool {
    find_free_slot(m).is_some()
}

fn apply_assign_free_slot(
    m: &StageMemory,
    key: &(i32, u32),
    _protected: &HashSet<(i32, u32)>,
) -> Result<(StageMemory, StageAssignmentPlan), &'static str> {
    let mut next = m.clone();
    next.seq_counter += 1;
    let seq = next.seq_counter;
    next.last_used_seq.insert(*key, seq);
    let Some(free_slot) = find_free_slot(&next) else {
        return Err("no free slot available");
    };
    next.slots.insert(*key, StageWindowState::Staged(free_slot));
    Ok((
        next,
        StageAssignmentPlan {
            assigned_slot: free_slot,
            evicted_to_minimize: None,
        },
    ))
}

fn guard_evict_any(
    _m: &StageMemory,
    _key: &(i32, u32),
    _protected: &HashSet<(i32, u32)>,
) -> bool {
    true
}

fn apply_evict_lru_slot(
    m: &StageMemory,
    key: &(i32, u32),
    protected: &HashSet<(i32, u32)>,
) -> Result<(StageMemory, StageAssignmentPlan), &'static str> {
    let mut next = m.clone();
    next.seq_counter += 1;
    let seq = next.seq_counter;
    next.last_used_seq.insert(*key, seq);
    let victim = next
        .slots
        .iter()
        .filter_map(|(k, st)| match st {
            StageWindowState::Staged(idx) if k != key && !protected.contains(k) => {
                Some((*k, *idx, next.last_used_seq.get(k).copied().unwrap_or(0)))
            }
            _ => None,
        })
        .min_by_key(|(_, _, last_seq)| *last_seq);
    let Some((victim_key, freed_slot, _)) = victim else {
        return Err("all staged slots are protected; cannot evict");
    };
    next.slots.insert(victim_key, StageWindowState::OverflowMinimized);
    next.slots.insert(*key, StageWindowState::Staged(freed_slot));
    Ok((
        next,
        StageAssignmentPlan {
            assigned_slot: freed_slot,
            evicted_to_minimize: Some(victim_key),
        },
    ))
}

const NON_FULL_STAGE_STATES: &[StageCapacityState] = &[
    StageCapacityState::Empty,
    StageCapacityState::HasFreeSlot,
];

const STAGE_ASSIGN_TRANSITIONS: &[TransitionRule<
    StageCapacityState,
    StageMemory,
    (i32, u32),
    HashSet<(i32, u32)>,
    StageAssignmentPlan,
>] = &[
    TransitionRule {
        from: StateMatch::Any,
        guard: guard_already_staged,
        apply: apply_keep_staged_slot,
    },
    TransitionRule {
        from: StateMatch::OneOf(NON_FULL_STAGE_STATES),
        guard: guard_free_slot_available,
        apply: apply_assign_free_slot,
    },
    TransitionRule {
        from: StateMatch::Exact(StageCapacityState::Full),
        guard: guard_evict_any,
        apply: apply_evict_lru_slot,
    },
];

impl StageMemory {
    pub fn new(max_capacity: usize) -> Self {
        Self {
            max_capacity: max_capacity.max(1),
            slots: HashMap::new(),
            last_used_seq: HashMap::new(),
            seq_counter: 0,
        }
    }

    fn capacity_state(&self) -> StageCapacityState {
        let count = self.staged_count();
        if count == 0 {
            StageCapacityState::Empty
        } else if count >= self.max_capacity {
            StageCapacityState::Full
        } else {
            StageCapacityState::HasFreeSlot
        }
    }

    pub fn enabled_operations(&self, active_window_count: usize) -> [EnabledStageOp; 3] {
        let ops = table_enabled_operations(
            STAGE_ENABLED_OPS,
            self.capacity_state(),
            self,
            &active_window_count,
        );
        [
            EnabledStageOp { op: ops[0].op, enabled: ops[0].enabled, reason: ops[0].reason },
            EnabledStageOp { op: ops[1].op, enabled: ops[1].enabled, reason: ops[1].reason },
            EnabledStageOp { op: ops[2].op, enabled: ops[2].enabled, reason: ops[2].reason },
        ]
    }

    pub fn staged_count(&self) -> usize {
        self.slots
            .values()
            .filter(|s| matches!(s, StageWindowState::Staged(_)))
            .count()
    }

    /// Pure deterministic table-driven slot assignment or LRU eviction for `(pid, window_id)`.
    pub fn assign_or_evict(
        &mut self,
        key: (i32, u32),
        protected: &HashSet<(i32, u32)>,
    ) -> Result<StageAssignmentPlan, &'static str> {
        let (next, plan) = table_evaluate_transition(
            STAGE_ASSIGN_TRANSITIONS,
            self.capacity_state(),
            self,
            &key,
            protected,
            "stage assignment refused",
        )?;
        *self = next;
        Ok(plan)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assigns_free_slots_then_evicts_least_recently_used_to_overflow() {
        assert!(!STAGE_TRANSITION_SPEC.is_empty());
        let mut mem = StageMemory::new(2);
        let none = HashSet::new();

        let a = mem.assign_or_evict((1, 10), &none).unwrap();
        assert_eq!(a, StageAssignmentPlan { assigned_slot: 0, evicted_to_minimize: None });

        let b = mem.assign_or_evict((2, 20), &none).unwrap();
        assert_eq!(b, StageAssignmentPlan { assigned_slot: 1, evicted_to_minimize: None });

        let a2 = mem.assign_or_evict((1, 10), &none).unwrap();
        assert_eq!(a2, StageAssignmentPlan { assigned_slot: 0, evicted_to_minimize: None });

        let c = mem.assign_or_evict((3, 30), &none).unwrap();
        assert_eq!(c, StageAssignmentPlan { assigned_slot: 1, evicted_to_minimize: Some((2, 20)) });
        assert_eq!(mem.slots.get(&(2, 20)), Some(&StageWindowState::OverflowMinimized));
        assert_eq!(mem.slots.get(&(3, 30)), Some(&StageWindowState::Staged(1)));
    }
}
