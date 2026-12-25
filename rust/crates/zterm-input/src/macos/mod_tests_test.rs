
    use super::*;
    use std::time::Instant;

    #[test]
    fn maps_modifiers_and_keys() {
        assert_eq!(dom_code_to_macos_keycode("ShiftLeft"), Some(56));
        assert_eq!(dom_code_to_macos_keycode("MetaLeft"), Some(55));
        assert_eq!(dom_code_to_macos_keycode("KeyA"), Some(0));
        assert_eq!(dom_code_to_macos_keycode(""), None);
    }

    #[test]
    fn maps_full_printable_ascii_for_lock_screen_hid_injection() {
        for b in 0x20u8..=0x7eu8 {
            let ch = b as char;
            assert!(
                ascii_char_to_macos_keycode(ch).is_some(),
                "missing HID keycode mapping for ASCII char {ch:?} (0x{b:02x})"
            );
        }
        assert_eq!(ascii_char_to_macos_keycode('a'), Some((0, false)));
        assert_eq!(ascii_char_to_macos_keycode('A'), Some((0, true)));
        assert_eq!(ascii_char_to_macos_keycode('!'), Some((18, true)));
        assert_eq!(ascii_char_to_macos_keycode('@'), Some((19, true)));
        assert_eq!(ascii_char_to_macos_keycode('\r'), Some((36, false)));
        assert_eq!(ascii_char_to_macos_keycode('\n'), Some((36, false)));
        assert_eq!(ascii_char_to_macos_keycode('中'), None);
    }

    #[test]
    fn injects_unicode_and_coalesced_moves_under_20ms() {
        let exec = InputExecutor::spawn();
        let t0 = Instant::now();
        for i in 0..100 {
            exec.inject(RemoteWindowInputEvent::Pointer {
                phase: "move".to_string(),
                pointer_id: 1,
                button: "none".to_string(),
                buttons: 0,
                x: 100.0 + i as f64,
                y: 100.0,
                normalized_x: 0.1,
                normalized_y: 0.1,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(false),
                meta_key: Some(false),
            });
        }
        exec.release_all();
        assert!(t0.elapsed().as_millis() < 20);
    }

    #[test]
    fn pointer_click_state_and_modifier_reconciliation_clear_stuck_ctrl() {
        let mut held = HashSet::new();
        let mut auto_mods = HashSet::new();
        held.insert(59u16); // ControlLeft stuck after Ctrl+Cmd+A
        held.insert(55u16); // MetaLeft stuck after Ctrl+Cmd+A
        reconcile_modifiers(
            std::ptr::null_mut(),
            &mut held,
            &mut auto_mods,
            Some(false),
            Some(false),
            Some(false),
            Some(false),
        );
        assert_eq!(flags_from_held_keys(&held), 0);

        let mut tracker = ClickStateTracker::new();
        let (c1, n1) = tracker.on_down(0, 200.0, 300.0);
        assert_eq!(c1, 1);
        let (c2, n2) = tracker.on_down(0, 201.0, 301.0);
        assert_eq!(c2, 2);
        assert!(n2 > n1);
    }

    #[test]
    fn recognizes_vm_process_paths_for_hardware_keycode_injection() {
        assert!(is_hardware_keycode_vm_process_path(
            "/Users/fanzhang/.local/lib/terminal-mac/0.2.0/TerminalMac.app/Contents/MacOS/terminal-mac"
        ));
        assert!(is_hardware_keycode_vm_process_path("/Applications/UTM.app/Contents/MacOS/UTM"));
        assert!(!is_hardware_keycode_vm_process_path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
    }

