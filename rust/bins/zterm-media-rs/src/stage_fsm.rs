//! A slot belongs to an application. Closing a window never releases its registration.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Registration {
    pub slot: usize,
    pub last_use: u64,
    pub uses: u64,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct StageMemory {
    pub apps: HashMap<String, Registration>,
    pub sequence: u64,
    #[serde(skip)]
    pub legacy: Option<HashMap<String, usize>>,
}

#[derive(Clone, Copy)]
enum Admission {
    Reuse,
    Vacant,
    Reclaim(ReclaimPolicy),
}

#[derive(Clone, Copy)]
struct ReclaimPolicy {
    eligible: fn(&Registration, usize, bool) -> bool,
    rank: fn(&Registration, bool) -> (bool, u64, u64, usize),
}

const RECLAIM: Admission = Admission::Reclaim(ReclaimPolicy {
    eligible: |row, capacity, protected| row.slot < capacity && !protected,
    rank: |row, visible| (visible, row.last_use, row.uses, row.slot),
});

#[derive(Clone, Copy)]
struct AdmissionRule {
    state: bool, // This app already owns an in-range slot.
    fact: bool,  // At least one slot is vacant.
    op: Admission,
}

// @table:decisions object=StageCapacity module=stage_fsm
const STAGE_ASSIGN_TRANSITIONS: &[AdmissionRule] = &[
    AdmissionRule {
        state: true,
        fact: true,
        op: Admission::Reuse,
    },
    AdmissionRule {
        state: true,
        fact: false,
        op: Admission::Reuse,
    },
    AdmissionRule {
        state: false,
        fact: true,
        op: Admission::Vacant,
    },
    AdmissionRule {
        state: false,
        fact: false,
        op: RECLAIM,
    },
];

impl StageMemory {
    pub fn from_legacy(map: HashMap<String, usize>) -> Self {
        let entries: HashMap<_, _> = map
            .into_iter()
            .filter_map(|(key, slot)| {
                let name = key.strip_prefix("app:")?;
                (!name.is_empty() && !name.starts_with("app-window:"))
                    .then(|| (name.to_owned(), slot))
            })
            .collect();
        let mut memory = Self::default();
        let mut counts = HashMap::new();
        for slot in entries.values() {
            *counts.entry(*slot).or_insert(0) += 1;
        }
        for (name, &slot) in &entries {
            if counts[&slot] != 1 {
                continue;
            }
            memory.apps.insert(
                name.into(),
                Registration {
                    slot,
                    last_use: 0,
                    uses: 0,
                },
            );
        }
        memory.legacy = Some(entries);
        memory
    }

    pub fn assign_or_evict(
        &mut self,
        app: &str,
        capacity: usize,
        protected: &HashSet<String>,
        visible: &HashSet<String>,
    ) -> Option<(usize, Option<String>)> {
        self.assign_with(STAGE_ASSIGN_TRANSITIONS, app, capacity, protected, visible)
            .unwrap_or_else(|reason| {
                tracing::error!(reason, "Stage slot assignment rejected");
                None
            })
    }

    fn assign_with(
        &mut self,
        rules: &[AdmissionRule],
        app: &str,
        capacity: usize,
        protected: &HashSet<String>,
        visible: &HashSet<String>,
    ) -> Result<Option<(usize, Option<String>)>, &'static str> {
        let existing = self.apps.get(app);
        let owned = existing.filter(|row| row.slot < capacity);
        let vacant = (0..capacity).find(|slot| self.apps.values().all(|row| row.slot != *slot));
        let rule = appsdk_table_engine::find_rule(rules, |row| {
            row.state == owned.is_some() && row.fact == vacant.is_some()
        })?
        .ok_or("TABLE_NO_MATCH")?;
        let assignment = match rule.op {
            Admission::Reuse => owned.map(|row| (row.slot, None)),
            Admission::Vacant => vacant.map(|slot| (slot, None)),
            Admission::Reclaim(policy) => self
                .apps
                .iter()
                .filter(|(name, row)| (policy.eligible)(row, capacity, protected.contains(*name)))
                .min_by_key(|(name, row)| (policy.rank)(row, visible.contains(*name)))
                .map(|(name, row)| (row.slot, Some(name.clone()))),
        };
        let Some((slot, victim)) = assignment else {
            return Ok(None);
        };
        let uses = existing.map_or(1, |r| r.uses.saturating_add(1));
        if let Some(key) = &victim {
            self.apps.remove(key);
        }
        self.sequence = self.sequence.saturating_add(1);
        self.apps.insert(
            app.into(),
            Registration {
                slot,
                uses,
                last_use: self.sequence,
            },
        );
        Ok(Some((slot, victim)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admission_conflict_or_rejection_does_not_touch_registrations() {
        let empty = HashSet::new();
        let mut memory = StageMemory::default();
        memory.assign_or_evict("A", 2, &empty, &empty).unwrap();
        let before = serde_json::to_value(&memory).unwrap();
        let mut rules = STAGE_ASSIGN_TRANSITIONS.to_vec();
        rules.push(AdmissionRule {
            state: false,
            fact: true,
            op: RECLAIM,
        });
        assert_eq!(
            memory.assign_with(&rules, "B", 2, &empty, &empty),
            Err("TABLE_RULE_AMBIGUOUS")
        );
        assert_eq!(serde_json::to_value(&memory).unwrap(), before);
        rules.pop();
        rules.reverse();
        let mut changed = rules.clone();
        changed.iter_mut().find(|r| !r.state && r.fact).unwrap().op = RECLAIM;
        let mut alternative = memory.clone();
        assert_eq!(
            alternative.assign_with(&changed, "B", 2, &empty, &empty),
            Ok(Some((0, Some("A".into()))))
        );
        assert_eq!(
            memory.assign_with(&rules, "B", 2, &empty, &empty),
            Ok(Some((1, None)))
        );
    }

    #[test]
    fn full_stage_uses_the_selected_victim_policy_before_writing() {
        let mut m = StageMemory::default();
        let empty = HashSet::new();
        for app in ["A", "B", "C"] {
            m.assign_or_evict(app, 3, &empty, &empty).unwrap();
        }
        let protected = HashSet::from(["A".into()]);
        let visible = HashSet::from(["B".into()]);
        let before = serde_json::to_value(&m).unwrap();
        let all = m.apps.keys().cloned().collect();
        assert_eq!(m.assign_or_evict("D", 3, &all, &visible), None);
        assert_eq!(serde_json::to_value(&m).unwrap(), before);
        let mut rules = STAGE_ASSIGN_TRANSITIONS.to_vec();
        let full = rules.iter_mut().find(|r| !r.state && !r.fact).unwrap();
        let Admission::Reclaim(policy) = &mut full.op else {
            panic!("expected reclaim")
        };
        policy.rank = |row, visible| (!visible, row.last_use, row.uses, row.slot);
        let duplicate = *full;
        let mut alternate = m.clone();
        assert_eq!(
            alternate.assign_with(&rules, "D", 3, &protected, &visible),
            Ok(Some((1, Some("B".into()))))
        );
        assert_eq!(alternate.apps["D"].slot, 1);
        rules.push(duplicate);
        assert_eq!(
            m.assign_with(&rules, "D", 3, &protected, &visible),
            Err("TABLE_RULE_AMBIGUOUS")
        );
        assert_eq!(serde_json::to_value(&m).unwrap(), before);
        assert_eq!(
            m.assign_or_evict("D", 3, &protected, &visible),
            Some((2, Some("C".into())))
        );
        assert_eq!(m.apps["D"].slot, 2);
    }

    #[test]
    fn registration_survives_restart_and_only_reclaims_unprotected_lru_when_full() {
        let mut m = StageMemory::default();
        let none = HashSet::new();
        assert_eq!(m.assign_or_evict("A", 2, &none, &none), Some((0, None)));
        assert_eq!(m.assign_or_evict("B", 2, &none, &none), Some((1, None)));
        assert_eq!(m.assign_or_evict("A", 2, &none, &none), Some((0, None)));
        let mut m: StageMemory = serde_json::from_str(&serde_json::to_string(&m).unwrap()).unwrap();
        assert_eq!(m.apps["A"].uses, 2);
        assert!(m
            .assign_or_evict("C", 2, &HashSet::from(["A".into(), "B".into()]), &none)
            .is_none());
        assert_eq!(
            m.assign_or_evict("C", 2, &none, &none),
            Some((1, Some("B".into())))
        );
        assert!(!m.apps.contains_key("B"));
        assert_eq!(
            m.assign_or_evict("D", 2, &HashSet::from(["A".into()]), &none),
            Some((1, Some("C".into())))
        );
        assert_eq!(m.apps["A"].slot, 0);
    }
}
