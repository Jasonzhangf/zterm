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

const STAGE_ENABLED_OPS: &[EnabledOpRule<StageCapacityState, StageMemory, StageOp, usize>] = &[
    EnabledOpRule {
        op: StageOp::AssignOrFocus,
        allowed: StateMatch::Any,
        guard: |m, _| m.max_capacity >= 1,
        disabled_reason: "stage capacity is zero",
    },
    EnabledOpRule {
        op: StageOp::EvictLru,
        allowed: StateMatch::Exact(StageCapacityState::Full),
        guard: |m, _| m.staged_count() >= m.max_capacity,
        disabled_reason: "free slot available; eviction not required",
    },
    EnabledOpRule {
        op: StageOp::RelayoutByPriority,
        allowed: StateMatch::Any,
        guard: |_, active_window_count| *active_window_count > 0,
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

const STAGE_ASSIGN_TRANSITIONS: &[TransitionRule<
    StageCapacityState,
    StageMemory,
    (i32, u32),
    HashSet<(i32, u32)>,
    StageAssignmentPlan,
>] = &[
    // Already staged -> keep fixed slot and bump LRU sequence
    TransitionRule {
        from: StateMatch::Any,
        guard: |m, key, _| matches!(m.slots.get(key), Some(StageWindowState::Staged(_))),
        apply: |m, key, _| {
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
        },
    },
    // Free slot available -> assign first free slot
    TransitionRule {
        from: StateMatch::OneOf(&[StageCapacityState::Empty, StageCapacityState::HasFreeSlot]),
        guard: |m, _, _| find_free_slot(m).is_some(),
        apply: |m, key, _| {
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
        },
    },
    // Full stage -> evict LRU non-protected staged window into OverflowMinimized
    TransitionRule {
        from: StateMatch::Exact(StageCapacityState::Full),
        guard: |_, _, _| true,
        apply: |m, key, protected| {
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
        },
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
        let mut mem = StageMemory::new(2);
        let none = HashSet::new();

        let a = mem.assign_or_evict((1, 10), &none).unwrap();
        assert_eq!(a, StageAssignmentPlan { assigned_slot: 0, evicted_to_minimize: None });

        let b = mem.assign_or_evict((2, 20), &none).unwrap();
        assert_eq!(b, StageAssignmentPlan { assigned_slot: 1, evicted_to_minimize: None });

        // Touch A so B becomes LRU
        let a2 = mem.assign_or_evict((1, 10), &none).unwrap();
        assert_eq!(a2, StageAssignmentPlan { assigned_slot: 0, evicted_to_minimize: None });

        // Selecting C must evict B (LRU) into OverflowMinimized and take slot 1
        let c = mem.assign_or_evict((3, 30), &none).unwrap();
        assert_eq!(c, StageAssignmentPlan { assigned_slot: 1, evicted_to_minimize: Some((2, 20)) });
        assert_eq!(mem.slots.get(&(2, 20)), Some(&StageWindowState::OverflowMinimized));
        assert_eq!(mem.slots.get(&(3, 30)), Some(&StageWindowState::Staged(1)));
    }
}
