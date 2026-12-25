
    use super::*;

    #[test]
    fn input_box_focus_strategy_covers_all_states_and_keeps_focused_editable() {
        assert_eq!(
            decide_input_box_focus_action(true, true, true, true),
            InputBoxFocusAction::KeepFocusedEditable
        );
        assert_eq!(
            decide_input_box_focus_action(false, true, true, true),
            InputBoxFocusAction::ClickRememberedEditable
        );
        assert_eq!(
            decide_input_box_focus_action(false, false, true, true),
            InputBoxFocusAction::ClickDiscoveredEditable
        );
        assert_eq!(
            decide_input_box_focus_action(false, false, false, true),
            InputBoxFocusAction::ClickLastWindowPoint
        );
        assert_eq!(
            decide_input_box_focus_action(false, false, false, false),
            InputBoxFocusAction::NoInputPointFound
        );
    }

    #[test]
    fn input_box_focus_strategy_changes_behavior_when_table_is_swapped() {
        let custom_rules = &[
            InputBoxFocusRule {
                already_focused_editable: true,
                has_verified_remembered: None,
                has_discovered_editable: None,
                has_last_window_click: None,
                action: InputBoxFocusAction::ClickRememberedEditable,
            },
            InputBoxFocusRule {
                already_focused_editable: false,
                has_verified_remembered: None,
                has_discovered_editable: None,
                has_last_window_click: None,
                action: InputBoxFocusAction::NoInputPointFound,
            },
        ];
        assert_eq!(
            decide_input_box_focus_action_with_rules(custom_rules, true, false, false, false),
            InputBoxFocusAction::ClickRememberedEditable
        );
        assert_eq!(
            decide_input_box_focus_action_with_rules(custom_rules, false, true, true, true),
            InputBoxFocusAction::NoInputPointFound
        );
    }

    #[test]
    fn editable_candidate_scoring_prefers_bottom_chat_composer_over_top_search_bar() {
        let win = (0.0, 0.0, 1200.0, 800.0);
        let top_search = (200.0, 40.0, 400.0, 30.0);
        let bottom_composer = (300.0, 680.0, 600.0, 80.0);
        let search_score = score_editable_candidate_in_window(top_search, win, "AXSearchField");
        let composer_score = score_editable_candidate_in_window(bottom_composer, win, "AXTextArea");
        let group_composer_score = score_editable_candidate_in_window(bottom_composer, win, "AXGroup");
        assert!(composer_score > search_score);
        assert!(group_composer_score > search_score);
    }

