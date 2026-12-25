
    use super::*;

    #[test]
    fn maps_game_scancodes_and_extended_keys() {
        assert_eq!(dom_code_to_windows_scancode("KeyW", "w"), Some((b'W' as u16, 0x11, false)));
        assert_eq!(dom_code_to_windows_scancode("KeyA", "a"), Some((b'A' as u16, 0x1E, false)));
        assert_eq!(dom_code_to_windows_scancode("KeyS", "s"), Some((b'S' as u16, 0x1F, false)));
        assert_eq!(dom_code_to_windows_scancode("KeyD", "d"), Some((b'D' as u16, 0x20, false)));
        assert_eq!(dom_code_to_windows_scancode("Space", " "), Some((0x20, 0x39, false)));
        assert_eq!(dom_code_to_windows_scancode("ArrowUp", "ArrowUp"), Some((0x26, 0x48, true)));
        assert_eq!(dom_code_to_windows_scancode("ControlRight", "Control"), Some((0xA3, 0x1D, true)));
        assert_eq!(dom_code_to_windows_scancode("", "w"), Some((b'W' as u16, 0x11, false)));
        assert_eq!(dom_code_to_windows_scancode("", "W"), Some((b'W' as u16, 0x11, false)));
        assert_eq!(dom_code_to_windows_scancode("", "5"), Some(b'5' as u16).map(|vk| (vk, 0x06, false)));
        assert_eq!(dom_code_to_windows_scancode("", "!"), None);
        assert_eq!(dom_code_to_windows_scancode("", "Unknown"), None);
    }

    #[test]
    fn key_injection_policy_covers_all_modes_uniquely() {
        assert_eq!(
            decide_windows_key_injection(WindowsKeyInjectionFacts {
                hardware_keycode: true,
                has_modifier: false,
                has_text: true,
                has_scancode: true,
            }),
            WindowsKeyInjectionMode::HardwareScancode
        );
        assert_eq!(
            decide_windows_key_injection(WindowsKeyInjectionFacts {
                hardware_keycode: false,
                has_modifier: false,
                has_text: true,
                has_scancode: true,
            }),
            WindowsKeyInjectionMode::UnicodeText
        );
        assert_eq!(
            decide_windows_key_injection(WindowsKeyInjectionFacts {
                hardware_keycode: false,
                has_modifier: true,
                has_text: false,
                has_scancode: true,
            }),
            WindowsKeyInjectionMode::ModifiedChord
        );
        assert_eq!(
            decide_windows_key_injection(WindowsKeyInjectionFacts {
                hardware_keycode: false,
                has_modifier: false,
                has_text: false,
                has_scancode: true,
            }),
            WindowsKeyInjectionMode::VirtualKeyWithScancode
        );
    }

