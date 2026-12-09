//! Pure zero-IO FSM operator for daemon-owned desktop window stage slot lifecycle.
//! Governs slot assignment, LRU eviction, overflow minimization, and priority relayout
//! without touching macOS Accessibility APIs.

use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageWindowState {
    Staged(usize),
    OverflowMinimized,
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

impl StageMemory {
    pub fn new(max_capacity: usize) -> Self {
        Self {
            max_capacity: max_capacity.max(1),
            slots: HashMap::new(),
            last_used_seq: HashMap::new(),
            seq_counter: 0,
        }
    }

    pub fn enabled_operations(&self, active_window_count: usize) -> [EnabledStageOp; 3] {
        let can_assign = self.max_capacity >= 1;
        let can_evict = self.staged_count() >= self.max_capacity;
        let can_relayout = active_window_count > 0;
        [
            EnabledStageOp {
                op: StageOp::AssignOrFocus,
                enabled: can_assign,
                reason: if can_assign { None } else { Some("stage capacity is zero") },
            },
            EnabledStageOp {
                op: StageOp::EvictLru,
                enabled: can_evict,
                reason: if can_evict { None } else { Some("free slot available; eviction not required") },
            },
            EnabledStageOp {
                op: StageOp::RelayoutByPriority,
                enabled: can_relayout,
                reason: if can_relayout { None } else { Some("no open windows to relayout") },
            },
        ]
    }

    pub fn staged_count(&self) -> usize {
        self.slots
            .values()
            .filter(|s| matches!(s, StageWindowState::Staged(_)))
            .count()
    }

    /// Pure deterministic slot assignment or LRU eviction for a window key `(pid, window_id)`.
    pub fn assign_or_evict(
        &mut self,
        key: (i32, u32),
        protected: &HashSet<(i32, u32)>,
    ) -> Result<StageAssignmentPlan, &'static str> {
        self.seq_counter += 1;
        let seq = self.seq_counter;
        self.last_used_seq.insert(key, seq);

        if let Some(StageWindowState::Staged(slot)) = self.slots.get(&key).copied() {
            return Ok(StageAssignmentPlan {
                assigned_slot: slot,
                evicted_to_minimize: None,
            });
        }

        let used_slots: HashSet<usize> = self
            .slots
            .values()
            .filter_map(|s| match s {
                StageWindowState::Staged(idx) => Some(*idx),
                StageWindowState::OverflowMinimized => None,
            })
            .collect();

        if let Some(free_slot) = (0..self.max_capacity).find(|idx| !used_slots.contains(idx)) {
            self.slots.insert(key, StageWindowState::Staged(free_slot));
            return Ok(StageAssignmentPlan {
                assigned_slot: free_slot,
                evicted_to_minimize: None,
            });
        }

        let victim = self
            .slots
            .iter()
            .filter_map(|(k, st)| match st {
                StageWindowState::Staged(idx) if *k != key && !protected.contains(k) => {
                    Some((*k, *idx, self.last_used_seq.get(k).copied().unwrap_or(0)))
                }
                _ => None,
            })
            .min_by_key(|(_, _, last_seq)| *last_seq);

        let Some((victim_key, freed_slot, _)) = victim else {
            return Err("all staged slots are protected; cannot evict");
        };

        self.slots.insert(victim_key, StageWindowState::OverflowMinimized);
        self.slots.insert(key, StageWindowState::Staged(freed_slot));
        Ok(StageAssignmentPlan {
            assigned_slot: freed_slot,
            evicted_to_minimize: Some(victim_key),
        })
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
