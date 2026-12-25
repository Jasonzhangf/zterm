
    use super::{map_macos_keycode, should_swallow_modifier_keydown};

    #[test]
    fn swallows_remote_shortcuts_before_appkit_beep_while_preserving_local_exit_and_ime() {
        // Cmd+C, Cmd+Space, Cmd+Tab, Cmd+Shift+V, Ctrl+C, Ctrl+A are swallowed at CGEventTap.
        assert!(should_swallow_modifier_keydown(8, true, false, false, false));
        assert!(should_swallow_modifier_keydown(49, true, false, false, false));
        assert!(should_swallow_modifier_keydown(48, true, false, false, false));
        assert!(should_swallow_modifier_keydown(9, true, false, false, true));
        assert!(should_swallow_modifier_keydown(8, false, true, false, false));
        assert!(should_swallow_modifier_keydown(0, false, true, false, false));

        // Local Cmd+Q, plain Cmd+V (for Chatterfly paste), Cmd+Opt+Esc, Ctrl+Space, plain keys, and Shift-only keys pass through.
        assert!(!should_swallow_modifier_keydown(12, true, false, false, false));
        assert!(!should_swallow_modifier_keydown(9, true, false, false, false));
        assert!(!should_swallow_modifier_keydown(53, true, false, true, false));
        assert!(!should_swallow_modifier_keydown(49, false, true, false, false));
        assert!(!should_swallow_modifier_keydown(0, false, false, false, false));
        assert!(!should_swallow_modifier_keydown(0, false, false, false, true));

        assert_eq!(map_macos_keycode(9), Some(("v", "KeyV")));
        assert_eq!(map_macos_keycode(125), Some(("ArrowDown", "ArrowDown")));
    }

