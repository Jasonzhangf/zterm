
    use super::*;

    #[test]
    fn changing_the_rule_changes_the_plan_and_duplicate_rules_block_execution() {
        let mut rows = SIZE_RULES.to_vec();
        assert_eq!(display_size(800., 1280.), Ok(SizePlan::Allow));
        rows[3].2 = SizePlan::TooLarge;
        assert_eq!(plan_size(&rows, 800., 1280.), Ok(SizePlan::TooLarge));
        rows.push((true, true, SizePlan::Allow));
        let mut writes = vec![];
        let result = plan_size(&rows, 800., 1280.).map(|plan| writes.push(plan));
        assert_eq!(result, Err("TABLE_RULE_AMBIGUOUS"));
        assert!(writes.is_empty());
    }

    #[test]
    fn allows_4k_and_portrait_phone_resolutions() {
        for (w, h) in [
            (3840., 2160.),
            (900., 1950.),
            (1080., 2340.),
            (1170., 2532.),
            (1440., 2560.),
        ] {
            assert_eq!(display_size(w, h), Ok(SizePlan::Allow), "{w}x{h}");
        }
    }

