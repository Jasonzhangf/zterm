
    use super::*;

    #[test]
    fn windows_uia_editable_rules_enforce_role_and_writeability() {
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: true,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: true,
            text_edit_pattern: true,
            has_caret: true,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
            enabled: false,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: true,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_COMBO_BOX_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_COMBO_BOX_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: false,
            value_writable: true,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: true,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: true,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: true,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: true,
            text_edit_pattern: true,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: false,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_CUSTOM_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: false,
            text_edit_pattern: true,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_CUSTOM_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            text_pattern_writable: true,
            text_edit_pattern: false,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: 50000, // UIA_ButtonControlTypeId
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            text_pattern_writable: true,
            text_edit_pattern: true,
            has_caret: true,
        }));
    }

    #[test]
    fn windows_focused_fallback_blocks_buttons_and_checks_rect_bounds() {
        assert!(allows_windows_focused_fallback(None));
        assert!(allows_windows_focused_fallback(Some(UIA_PANE_CONTROL_TYPE_ID)));
        assert!(allows_windows_focused_fallback(Some(UIA_GROUP_CONTROL_TYPE_ID)));
        assert!(allows_windows_focused_fallback(Some(UIA_CUSTOM_CONTROL_TYPE_ID)));
        assert!(allows_windows_focused_fallback(Some(UIA_TEXT_CONTROL_TYPE_ID)));
        assert!(allows_windows_focused_fallback(Some(UIA_IMAGE_CONTROL_TYPE_ID)));
        assert!(!allows_windows_focused_fallback(Some(50000))); // Button
        assert!(!allows_windows_focused_fallback(Some(50005))); // Hyperlink
        assert!(!allows_windows_focused_fallback(Some(50011))); // MenuItem

        let rect = (100.0, 200.0, 300.0, 48.0);
        assert!(point_in_rect(150.0, 220.0, rect));
        assert!(!point_in_rect(99.0, 220.0, rect));
        assert!(!point_in_rect(400.0, 220.0, rect));
        assert!(!point_in_rect(150.0, 248.0, rect));
        assert!(point_in_rect_padded(70.0, 170.0, rect, 32.0, 32.0));
        assert!(point_in_rect_padded(430.0, 278.0, rect, 32.0, 32.0));
        assert!(!point_in_rect_padded(67.0, 220.0, rect, 32.0, 32.0));
        assert!(!point_in_rect_padded(150.0, 281.0, rect, 32.0, 32.0));

        assert!(is_win32_editable_surface("Edit", false, true));
        assert!(is_win32_editable_surface("RichEditD2DPT", false, true));
        assert!(is_win32_editable_surface("Chrome_WidgetWin_1", true, true));
        assert!(!is_win32_editable_surface("Chrome_WidgetWin_1", false, true));
        assert!(!is_win32_editable_surface("Edit", true, false));
    }

    #[test]
    fn windows_mouse_sequence_splits_move_before_button_transitions() {
        assert_eq!(
            build_windows_mouse_sequence("move", "left", 1),
            vec![WindowsMouseStep::Move]
        );
        assert_eq!(
            build_windows_mouse_sequence("down", "left", 1),
            vec![WindowsMouseStep::Move, WindowsMouseStep::Button(0x0002)]
        );
        assert_eq!(
            build_windows_mouse_sequence("up", "left", 1),
            vec![WindowsMouseStep::Move, WindowsMouseStep::Button(0x0004)]
        );
        assert_eq!(
            build_windows_mouse_sequence("click", "right", 1),
            vec![
                WindowsMouseStep::Move,
                WindowsMouseStep::Button(0x0008),
                WindowsMouseStep::Button(0x0010),
            ]
        );
        assert_eq!(
            build_windows_mouse_sequence("click", "left", 2),
            vec![
                WindowsMouseStep::Move,
                WindowsMouseStep::Button(0x0002),
                WindowsMouseStep::Button(0x0004),
                WindowsMouseStep::Button(0x0002),
                WindowsMouseStep::Button(0x0004),
            ]
        );
    }

