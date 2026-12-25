
    use super::*;

    #[test]
    fn duplicate_lut_keys_fail_closed_in_input_circuits() {
        const DUP_FALLBACK_TYPES: &[i32] = &[UIA_PANE_CONTROL_TYPE_ID, UIA_PANE_CONTROL_TYPE_ID];
        let dup_cold = WindowsFocusedFallbackColdPolicy { rules: DUP_FALLBACK_TYPES };
        let err = windows_focused_fallback_chips()
            .run(
                &dup_cold,
                WindowsFocusedFallbackInput { hit_control_type_id: Some(UIA_PANE_CONTROL_TYPE_ID) },
            )
            .unwrap_err();
        assert_eq!(err, "TABLE_RULE_AMBIGUOUS");

        const DUP_ROLES: &[&str] = &["AXTextArea", "AXTextArea"];
        let dup_mac = MacEditableHitColdPolicy { editor_roles: DUP_ROLES, descendant_roles: MAC_EDITOR_DESCENDANTS };
        let (role_buf, role_len) = pack_fixed_str("AXTextArea");
        let err = mac_editable_hit_chips()
            .run(
                &dup_mac,
                MacEditableHitInput {
                    role_buf,
                    role_len,
                    enabled: Some(true),
                    read_only: Some(false),
                    editable: Some(true),
                    value_writable: true,
                    selected_text_writable: false,
                },
            )
            .unwrap_err();
        assert_eq!(err, "TABLE_RULE_AMBIGUOUS");
    }

    #[test]
    fn windows_key_injection_circuit_covers_all_6_rows() {
        let cases = [
            ((true, false, false, true), WindowsKeyInjectionMode::HardwareScancode),
            ((true, true, true, true), WindowsKeyInjectionMode::HardwareScancode),
            ((true, false, true, false), WindowsKeyInjectionMode::UnicodeText),
            ((true, false, false, false), WindowsKeyInjectionMode::VirtualKeyWithScancode),
            ((false, false, true, false), WindowsKeyInjectionMode::UnicodeText),
            ((false, true, true, true), WindowsKeyInjectionMode::ModifiedChord),
            ((false, false, false, false), WindowsKeyInjectionMode::VirtualKeyWithScancode),
        ];
        for ((hw, m, txt, sc), expected) in cases {
            assert_eq!(
                windows_key_injection_chips()
                    .run(
                        &DEFAULT_WINDOWS_KEY_INJECTION_COLD_POLICY,
                        WindowsKeyInjectionFacts {
                            hardware_keycode: hw,
                            has_modifier: m,
                            has_text: txt,
                            has_scancode: sc,
                        },
                    )
                    .unwrap(),
                expected
            );
        }
    }

    #[test]
    fn windows_uia_fallback_and_win32_circuits_enforce_tables() {
        assert!(windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: true,
                    text_pattern_writable: false,
                    text_edit_pattern: false,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(!windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: 50000,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: true,
                    text_pattern_writable: true,
                    text_edit_pattern: true,
                    has_caret: true,
                },
            )
            .unwrap());
        assert!(windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: false,
                    text_pattern_writable: true,
                    text_edit_pattern: false,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_CUSTOM_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: false,
                    text_pattern_writable: false,
                    text_edit_pattern: true,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(!windows_uia_editable_chips()
            .run(
                &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
                WindowsUiaEditorChipInput {
                    control_type_id: UIA_CUSTOM_CONTROL_TYPE_ID,
                    enabled: true,
                    read_only: false,
                    keyboard_focusable: true,
                    value_writable: false,
                    text_pattern_writable: false,
                    text_edit_pattern: false,
                    has_caret: false,
                },
            )
            .unwrap());
        assert!(windows_focused_fallback_chips()
            .run(
                &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
                WindowsFocusedFallbackInput {
                    hit_control_type_id: None,
                },
            )
            .unwrap());
        assert!(windows_focused_fallback_chips()
            .run(
                &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
                WindowsFocusedFallbackInput {
                    hit_control_type_id: Some(UIA_PANE_CONTROL_TYPE_ID),
                },
            )
            .unwrap());
        assert!(!windows_focused_fallback_chips()
            .run(
                &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
                WindowsFocusedFallbackInput {
                    hit_control_type_id: Some(50000),
                },
            )
            .unwrap());

        let (class_buf, class_len) = pack_fixed_str("RichEditD2DPT");
        assert!(win32_editable_class_chips()
            .run(
                &DEFAULT_WIN32_EDITABLE_COLD_POLICY,
                Win32EditableHotInput {
                    class_buf,
                    class_len,
                    has_active_caret: false,
                    same_pid: true,
                },
            )
            .unwrap());
        assert!(!win32_editable_class_chips()
            .run(
                &DEFAULT_WIN32_EDITABLE_COLD_POLICY,
                Win32EditableHotInput {
                    class_buf,
                    class_len,
                    has_active_caret: true,
                    same_pid: false,
                },
            )
            .unwrap());
    }

    #[test]
    fn windows_pointer_dispatch_circuit_covers_all_phases_and_clamps_clicks() {
        assert_eq!(
            windows_pointer_dispatch_chips()
                .run(
                    &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
                    WindowsPointerDispatchInput {
                        phase: PointerPhaseKind::Down,
                        button: PointerButtonKind::Right,
                        click_count: 1,
                    },
                )
                .unwrap(),
            WindowsPointerDispatchPlan::SingleFlag(WIN_MOUSEEVENTF_RIGHTDOWN)
        );
        assert_eq!(
            windows_pointer_dispatch_chips()
                .run(
                    &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
                    WindowsPointerDispatchInput {
                        phase: PointerPhaseKind::Click,
                        button: PointerButtonKind::Middle,
                        click_count: 9,
                    },
                )
                .unwrap(),
            WindowsPointerDispatchPlan::ClickSequence {
                down_flag: WIN_MOUSEEVENTF_MIDDLEDOWN,
                up_flag: WIN_MOUSEEVENTF_MIDDLEUP,
                count: 3,
            }
        );
        assert_eq!(
            windows_pointer_dispatch_chips()
                .run(
                    &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
                    WindowsPointerDispatchInput {
                        phase: PointerPhaseKind::Move,
                        button: PointerButtonKind::Left,
                        click_count: 1,
                    },
                )
                .unwrap(),
            WindowsPointerDispatchPlan::MoveOnly
        );
    }

    #[test]
    fn mac_editable_fallback_and_focus_circuits_enforce_tables() {
        let (role_buf, role_len) = pack_fixed_str("AXTextArea");
        assert!(mac_editable_hit_chips()
            .run(
                &DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY,
                MacEditableHitInput {
                    role_buf,
                    role_len,
                    enabled: Some(true),
                    read_only: Some(false),
                    editable: None,
                    value_writable: true,
                    selected_text_writable: false,
                },
            )
            .unwrap());
        assert!(!mac_editable_hit_chips()
            .run(
                &DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY,
                MacEditableHitInput {
                    role_buf,
                    role_len,
                    enabled: Some(true),
                    read_only: Some(true),
                    editable: Some(true),
                    value_writable: true,
                    selected_text_writable: true,
                },
            )
            .unwrap());

        let (btn_buf, btn_len) = pack_fixed_str("AXButton");
        assert!(!mac_focused_fallback_chips()
            .run(
                &DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY,
                MacFocusedFallbackInput {
                    has_role: true,
                    role_buf: btn_buf,
                    role_len: btn_len,
                },
            )
            .unwrap());
        assert!(mac_focused_fallback_chips()
            .run(
                &DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY,
                MacFocusedFallbackInput {
                    has_role: false,
                    role_buf: [0; 32],
                    role_len: 0,
                },
            )
            .unwrap());

        assert!(mac_window_focus_chips()
            .run(
                &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
                MacWindowFocusInput {
                    same_app: true,
                    has_window_id: true,
                    window_matches: true,
                },
            )
            .unwrap());
        assert!(!mac_window_focus_chips()
            .run(
                &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
                MacWindowFocusInput {
                    same_app: true,
                    has_window_id: true,
                    window_matches: false,
                },
            )
            .unwrap());
        assert!(mac_window_focus_chips()
            .run(
                &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
                MacWindowFocusInput {
                    same_app: true,
                    has_window_id: false,
                    window_matches: false,
                },
            )
            .unwrap());
    }

    #[test]
    fn mac_text_and_pointer_dispatch_circuits_cover_all_branches() {
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: true,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 4,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::HidKeycodes
        );
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: false,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 13,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::PasteboardCmdV
        );
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: false,
                        screen_locked: true,
                        hardware_keycode: true,
                        frontmost_vm: true,
                        utf16_len: 2,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::PasteboardCmdV
        );
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: false,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 5,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::DirectUnicode
        );
        // Custom cold threshold override
        let tighter = MacTextDispatchColdPolicy {
            max_direct_utf16_len: 4,
            ..DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY
        };
        assert_eq!(
            mac_text_dispatch_chips()
                .run(
                    &tighter,
                    MacTextDispatchInput {
                        is_ascii: true,
                        screen_locked: false,
                        hardware_keycode: false,
                        frontmost_vm: false,
                        utf16_len: 5,
                    },
                )
                .unwrap(),
            MacTextInjectionMode::PasteboardCmdV
        );

        assert_eq!(
            mac_pointer_event_chips()
                .run(
                    &DEFAULT_MAC_POINTER_EVENT_COLD_POLICY,
                    MacPointerEventInput {
                        phase: PointerPhaseKind::Move,
                        button: PointerButtonKind::Left,
                        buttons: 2,
                    },
                )
                .unwrap(),
            MacPointerEventPlan {
                cg_button: 0,
                btn_id: 0,
                cg_event_type: CG_EVENT_RIGHT_MOUSE_DRAGGED,
            }
        );
        assert_eq!(
            mac_pointer_event_chips()
                .run(
                    &DEFAULT_MAC_POINTER_EVENT_COLD_POLICY,
                    MacPointerEventInput {
                        phase: PointerPhaseKind::Down,
                        button: PointerButtonKind::Middle,
                        buttons: 4,
                    },
                )
                .unwrap(),
            MacPointerEventPlan {
                cg_button: 2,
                btn_id: 2,
                cg_event_type: CG_EVENT_OTHER_MOUSE_DOWN,
            }
        );
    }

    #[test]
    fn window_readiness_circuit_covers_all_16_combinations() {
        for window_exists in [false, true] {
            for is_minimized in [false, true] {
                for allow_restore in [false, true] {
                    for offscreen_clipped in [false, true] {
                        let expected = match (window_exists, is_minimized, allow_restore, offscreen_clipped) {
                            (false, _, _, _) => WindowReadinessAction::RejectClosed,
                            (true, true, true, _) => WindowReadinessAction::RestoreNoActivateAndClamp,
                            (true, true, false, _) => WindowReadinessAction::AliveMinimized,
                            (true, false, true, true) => WindowReadinessAction::ClampOnscreenNoActivate,
                            (true, false, _, _) => WindowReadinessAction::Ready,
                        };
                        let actual = window_readiness_chips()
                            .run(
                                &DEFAULT_WINDOW_READINESS_COLD_POLICY,
                                WindowReadinessFacts {
                                    window_exists,
                                    is_minimized,
                                    allow_restore,
                                    offscreen_clipped,
                                },
                            )
                            .expect("unique disjoint window readiness rule");
                        assert_eq!(
                            actual, expected,
                            "mismatch for ({window_exists}, {is_minimized}, {allow_restore}, {offscreen_clipped})"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn compute_clamped_window_origin_restores_offscreen_wechat_and_keeps_onscreen_windows() {
        // Exact WeChat repro on jason-hw-desktop: only 8px horizontally visible on 3840x2160 monitor.
        let primary = [(0.0, 0.0, 3840.0, 2120.0)];
        assert_eq!(
            compute_clamped_window_origin(3832.0, -8.0, 816.0, 960.0, &primary),
            Some((3024.0, 0.0))
        );
        // Already onscreen window must not move.
        assert_eq!(
            compute_clamped_window_origin(100.0, 100.0, 816.0, 960.0, &primary),
            None
        );
        // Window cleanly positioned on a secondary display must not move.
        let dual = [(0.0, 0.0, 3840.0, 2120.0), (3840.0, 0.0, 1920.0, 1080.0)];
        assert_eq!(
            compute_clamped_window_origin(3840.0, 0.0, 1920.0, 1080.0, &dual),
            None
        );
        // Oversized window larger than the monitor clamps to the monitor origin.
        assert_eq!(
            compute_clamped_window_origin(-2000.0, -1500.0, 4200.0, 2600.0, &primary),
            Some((0.0, 0.0))
        );
    }

