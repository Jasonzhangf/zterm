
    use super::*;

    #[test]
    fn key_input_box_focus_table_routes_paste_and_quick_text_to_ax_discovery() {
        assert_eq!(
            decide_key_input_box_focus(true, true, true, false),
            KeyInputBoxFocusAction::WindowFocusOnly
        );
        assert_eq!(
            decide_key_input_box_focus(false, true, false, false),
            KeyInputBoxFocusAction::EnsureInputBoxWithAxDiscovery
        );
        assert_eq!(
            decide_key_input_box_focus(false, false, true, false),
            KeyInputBoxFocusAction::EnsureInputBoxWithAxDiscovery
        );
        assert_eq!(
            decide_key_input_box_focus(false, false, false, true),
            KeyInputBoxFocusAction::EnsureInputBoxFast
        );
        assert_eq!(
            decide_key_input_box_focus(false, false, false, false),
            KeyInputBoxFocusAction::WindowFocusOnly
        );
    }

    #[test]
    fn key_input_box_focus_changes_behavior_when_table_is_swapped() {
        let custom_rules = &[
            KeyInputBoxFocusRule {
                is_hardware_vm: true,
                is_paste_shortcut: None,
                is_multi_char_text: None,
                is_single_char_text: None,
                action: KeyInputBoxFocusAction::EnsureInputBoxFast,
            },
            KeyInputBoxFocusRule {
                is_hardware_vm: false,
                is_paste_shortcut: None,
                is_multi_char_text: None,
                is_single_char_text: None,
                action: KeyInputBoxFocusAction::WindowFocusOnly,
            },
        ];
        assert_eq!(
            decide_key_input_box_focus_with_rules(custom_rules, true, false, false, false),
            KeyInputBoxFocusAction::EnsureInputBoxFast
        );
        assert_eq!(
            decide_key_input_box_focus_with_rules(custom_rules, false, true, true, false),
            KeyInputBoxFocusAction::WindowFocusOnly
        );
    }

