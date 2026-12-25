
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

