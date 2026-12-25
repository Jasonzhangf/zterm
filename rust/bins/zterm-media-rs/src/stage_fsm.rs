// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! A slot belongs to an application. Closing a window never releases its registration.
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};
use pipeline_runtime::operators::mux;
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

impl Admission {
    fn reclaim_policy(self) -> Option<ReclaimPolicy> {
        let Admission::Reclaim(policy) = self else {
            return None;
        };
        Some(policy)
    }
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
                mux::mux2_lazy((!name.is_empty() && !name.starts_with("app-window:")), (), |_| Some( (name.to_owned(), slot)), |_| None)
            })
            .collect();
        let mut memory = Self::default();
        let mut counts = HashMap::new();
        for slot in entries.values() {
            *counts.entry(*slot).or_insert(0) += 1;
        }
        for (name, &slot) in entries.iter().filter(|(_, slot)| counts[*slot] == 1) {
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
        let assigned =
            self.assign_with(STAGE_ASSIGN_TRANSITIONS, app, capacity, protected, visible);
        mux::mux2_lazy(
            assigned.is_ok(),
            assigned,
            |result| result.ok().unwrap_or(None),
            |result| {
                tracing::error!(
                    reason = result.err().unwrap_or_default(),
                    "Stage slot assignment rejected"
                );
                None
            },
        )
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
        let existing_slot = existing
            .filter(|row| row.slot < capacity)
            .map(|row| row.slot);
        let existing_uses = existing.map(|row| row.uses);
        let vacant_slot = (0..capacity).find(|slot| self.apps.values().all(|row| row.slot != *slot));
        let candidates = self
            .apps
            .iter()
            .map(|(name, row)| StageAssignCandidate {
                name: name.clone(),
                registration: row.clone(),
                protected: protected.contains(name),
                visible: visible.contains(name),
            })
            .collect();
        let next_sequence = self.sequence.saturating_add(1);
        let cold = StageAssignmentColdPolicy { rules };
        let outcome = stage_slot_assignment_chips()
            .run(
                &cold,
                StageAssignRequest {
                    capacity,
                    existing_slot,
                    existing_uses,
                    vacant_slot,
                    next_sequence,
                    candidates,
                },
            )
            .map_err(|_| "STAGE_ASSIGN_PIPELINE_ERROR")?;
        let Some(plan) = outcome.result? else {
            return Ok(None);
        };
        let _ = plan.victim.as_ref().map(|key| self.apps.remove(key));
        self.sequence = next_sequence;
        self.apps.insert(app.into(), plan.registration);
        Ok(Some((plan.slot, plan.victim)))
    }
}

#[derive(Clone, Copy)]
pub struct StageAssignmentColdPolicy<'a> {
    pub rules: &'a [AdmissionRule],
}

#[derive(Debug, Clone)]
pub struct StageAssignCandidate {
    pub name: String,
    pub registration: Registration,
    pub protected: bool,
    pub visible: bool,
}

#[derive(Debug, Clone)]
pub struct StageAssignRequest {
    pub capacity: usize,
    pub existing_slot: Option<usize>,
    pub existing_uses: Option<u64>,
    pub vacant_slot: Option<usize>,
    pub next_sequence: u64,
    pub candidates: Vec<StageAssignCandidate>,
}

#[derive(Debug, Clone)]
struct StageAdmissionChoice {
    slot: usize,
    victim: Option<String>,
}

#[derive(Debug, Clone)]
struct StageAdmissionResolved {
    result: Result<Option<StageAdmissionChoice>, &'static str>,
    existing_uses: Option<u64>,
    next_sequence: u64,
}

#[derive(Debug, Clone)]
pub struct StageRegistrationPlan {
    pub slot: usize,
    pub victim: Option<String>,
    pub registration: Registration,
}

#[derive(Debug, Clone)]
pub struct StageAdmissionOutcome {
    pub result: Result<Option<StageRegistrationPlan>, &'static str>,
}

fn chip_resolve_stage_admission<'a>(
    cold: &StageAssignmentColdPolicy<'a>,
    request: StageAssignRequest,
) -> Result<StageAdmissionResolved, String> {
    let result = (|| -> Result<Option<StageAdmissionChoice>, &'static str> {
        let rule = lut::lookup_unique(cold.rules, |row| {
            logic::and(
                row.state == request.existing_slot.is_some(),
                row.fact == request.vacant_slot.is_some(),
            )
        })?;
        let owned_choice = matches!(rule.op, Admission::Reuse)
            .then_some(request.existing_slot)
            .flatten()
            .map(|slot| StageAdmissionChoice {
                slot,
                victim: None,
            });
        let vacant_choice = matches!(rule.op, Admission::Vacant)
            .then_some(request.vacant_slot)
            .flatten()
            .map(|slot| StageAdmissionChoice {
                slot,
                victim: None,
            });
        let reclaim_choice = rule.op.reclaim_policy().and_then(|policy| {
            request
                .candidates
                .iter()
                .filter(|candidate| {
                    (policy.eligible)(&candidate.registration, request.capacity, candidate.protected)
                })
                .min_by_key(|candidate| {
                    (policy.rank)(&candidate.registration, candidate.visible)
                })
                .map(|candidate| StageAdmissionChoice {
                    slot: candidate.registration.slot,
                    victim: Some(candidate.name.clone()),
                })
        });
        Ok(owned_choice.or(vacant_choice).or(reclaim_choice))
    })();
    Ok(StageAdmissionResolved {
        result,
        existing_uses: request.existing_uses,
        next_sequence: request.next_sequence,
    })
}

fn chip_build_stage_registration<'a>(
    _cold: &StageAssignmentColdPolicy<'a>,
    resolved: StageAdmissionResolved,
) -> Result<StageAdmissionOutcome, String> {
    let StageAdmissionResolved {
        result,
        existing_uses,
        next_sequence,
    } = resolved;
    let result = result.map(|choice| {
        choice.map(|choice| {
            let uses = existing_uses.map_or(1, |uses| uses.saturating_add(1));
            StageRegistrationPlan {
                slot: choice.slot,
                victim: choice.victim,
                registration: Registration {
                    slot: choice.slot,
                    uses,
                    last_use: next_sequence,
                },
            }
        })
    });
    Ok(StageAdmissionOutcome { result })
}

zterm_chips_typed!(
    pub stage_slot_assignment_chips<'a>,
    CompositeChip< StageAssignmentColdPolicy<'a>, StageAssignRequest, StageAdmissionOutcome, >,
    StaticChain::bind_chips(
        "media.stage.slot_assignment",
        "stage_assign_request",
        "stage_assignment_outcome",
        [
            Chip::new(
                "resolve_stage_admission",
                "stage_assign_request",
                "stage_admission_resolved",
                Effect::Pure,
                chip_resolve_stage_admission,
            ),
            Chip::new(
                "build_stage_registration",
                "stage_admission_resolved",
                "stage_assignment_outcome",
                Effect::Pure,
                chip_build_stage_registration,
            ),
        ],
    )
);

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
