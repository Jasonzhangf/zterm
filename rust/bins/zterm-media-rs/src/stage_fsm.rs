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
    Reclaim,
}

// @table:decisions object=StageCapacity module=stage_fsm
const STAGE_ASSIGN_TRANSITIONS: [Admission; 3] =
    [Admission::Reuse, Admission::Vacant, Admission::Reclaim];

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
        let existing = self.apps.get(app);
        let (slot, victim) = STAGE_ASSIGN_TRANSITIONS
            .iter()
            .find_map(|rule| match rule {
                Admission::Reuse => existing
                    .filter(|row| row.slot < capacity)
                    .map(|row| (row.slot, None)),
                Admission::Vacant => (0..capacity)
                    .find(|slot| self.apps.values().all(|row| row.slot != *slot))
                    .map(|slot| (slot, None)),
                Admission::Reclaim => self
                    .apps
                    .iter()
                    .filter(|(name, row)| row.slot < capacity && !protected.contains(*name))
                    .min_by_key(|(name, row)| {
                        (visible.contains(*name), row.last_use, row.uses, row.slot)
                    })
                    .map(|(name, row)| (row.slot, Some(name.clone()))),
            })?;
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
        Some((slot, victim))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
