/// Pure Windows virtual keyboard hardware scancode mapping (PS/2 Set 1)
/// and key injection mode decision table.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsKeyInjectionMode {
    HardwareScancode,
    UnicodeText,
    ModifiedChord,
    VirtualKeyWithScancode,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyInjectionFacts {
    pub hardware_keycode: bool,
    pub has_modifier: bool,
    pub has_text: bool,
    pub has_scancode: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyInjectionRule {
    pub hardware_keycode: Option<bool>,
    pub has_modifier: Option<bool>,
    pub has_text: Option<bool>,
    pub has_scancode: Option<bool>,
    pub mode: WindowsKeyInjectionMode,
}

// @table:decisions object=WindowsKeyInjection module=zterm_input
pub const WINDOWS_KEY_INJECTION_RULES: &[WindowsKeyInjectionRule] = &[
    WindowsKeyInjectionRule {
        hardware_keycode: Some(true),
        has_modifier: None,
        has_text: None,
        has_scancode: Some(true),
        mode: WindowsKeyInjectionMode::HardwareScancode,
    },
    WindowsKeyInjectionRule {
        hardware_keycode: Some(true),
        has_modifier: None,
        has_text: Some(true),
        has_scancode: Some(false),
        mode: WindowsKeyInjectionMode::UnicodeText,
    },
    WindowsKeyInjectionRule {
        hardware_keycode: Some(true),
        has_modifier: None,
        has_text: Some(false),
        has_scancode: Some(false),
        mode: WindowsKeyInjectionMode::VirtualKeyWithScancode,
    },
    WindowsKeyInjectionRule {
        hardware_keycode: Some(false),
        has_modifier: Some(false),
        has_text: Some(true),
        has_scancode: None,
        mode: WindowsKeyInjectionMode::UnicodeText,
    },
    WindowsKeyInjectionRule {
        hardware_keycode: Some(false),
        has_modifier: Some(true),
        has_text: None,
        has_scancode: None,
        mode: WindowsKeyInjectionMode::ModifiedChord,
    },
    WindowsKeyInjectionRule {
        hardware_keycode: Some(false),
        has_modifier: Some(false),
        has_text: Some(false),
        has_scancode: None,
        mode: WindowsKeyInjectionMode::VirtualKeyWithScancode,
    },
];

pub fn decide_windows_key_injection(facts: WindowsKeyInjectionFacts) -> WindowsKeyInjectionMode {
    use pipeline_runtime::ontology::CompositeChip;
    crate::input_policy_chips::windows_key_injection_chips()
        .run(
            &crate::input_policy_chips::DEFAULT_WINDOWS_KEY_INJECTION_COLD_POLICY,
            facts,
        )
        .unwrap_or(WindowsKeyInjectionMode::VirtualKeyWithScancode)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsScancodeSpec {
    pub code: &'static str,
    pub vk: u16,
    pub scan: u16,
    pub extended: bool,
}

// PS/2 Set 1 hardware scancodes paired with Win32 VK codes for DirectInput / RawInput / game compatibility.
pub const WINDOWS_DOM_CODE_SCANCODES: &[WindowsScancodeSpec] = &[
    // Row 1: Numbers & symbols
    WindowsScancodeSpec { code: "Escape", vk: 0x1B, scan: 0x01, extended: false },
    WindowsScancodeSpec { code: "Digit1", vk: 0x31, scan: 0x02, extended: false },
    WindowsScancodeSpec { code: "Digit2", vk: 0x32, scan: 0x03, extended: false },
    WindowsScancodeSpec { code: "Digit3", vk: 0x33, scan: 0x04, extended: false },
    WindowsScancodeSpec { code: "Digit4", vk: 0x34, scan: 0x05, extended: false },
    WindowsScancodeSpec { code: "Digit5", vk: 0x35, scan: 0x06, extended: false },
    WindowsScancodeSpec { code: "Digit6", vk: 0x36, scan: 0x07, extended: false },
    WindowsScancodeSpec { code: "Digit7", vk: 0x37, scan: 0x08, extended: false },
    WindowsScancodeSpec { code: "Digit8", vk: 0x38, scan: 0x09, extended: false },
    WindowsScancodeSpec { code: "Digit9", vk: 0x39, scan: 0x0A, extended: false },
    WindowsScancodeSpec { code: "Digit0", vk: 0x30, scan: 0x0B, extended: false },
    WindowsScancodeSpec { code: "Minus", vk: 0xBD, scan: 0x0C, extended: false },
    WindowsScancodeSpec { code: "Equal", vk: 0xBB, scan: 0x0D, extended: false },
    WindowsScancodeSpec { code: "Backspace", vk: 0x08, scan: 0x0E, extended: false },
    WindowsScancodeSpec { code: "Tab", vk: 0x09, scan: 0x0F, extended: false },
    // Row 2: QWERTY
    WindowsScancodeSpec { code: "KeyQ", vk: b'Q' as u16, scan: 0x10, extended: false },
    WindowsScancodeSpec { code: "KeyW", vk: b'W' as u16, scan: 0x11, extended: false },
    WindowsScancodeSpec { code: "KeyE", vk: b'E' as u16, scan: 0x12, extended: false },
    WindowsScancodeSpec { code: "KeyR", vk: b'R' as u16, scan: 0x13, extended: false },
    WindowsScancodeSpec { code: "KeyT", vk: b'T' as u16, scan: 0x14, extended: false },
    WindowsScancodeSpec { code: "KeyY", vk: b'Y' as u16, scan: 0x15, extended: false },
    WindowsScancodeSpec { code: "KeyU", vk: b'U' as u16, scan: 0x16, extended: false },
    WindowsScancodeSpec { code: "KeyI", vk: b'I' as u16, scan: 0x17, extended: false },
    WindowsScancodeSpec { code: "KeyO", vk: b'O' as u16, scan: 0x18, extended: false },
    WindowsScancodeSpec { code: "KeyP", vk: b'P' as u16, scan: 0x19, extended: false },
    WindowsScancodeSpec { code: "BracketLeft", vk: 0xDB, scan: 0x1A, extended: false },
    WindowsScancodeSpec { code: "BracketRight", vk: 0xDD, scan: 0x1B, extended: false },
    WindowsScancodeSpec { code: "Enter", vk: 0x0D, scan: 0x1C, extended: false },
    WindowsScancodeSpec { code: "ControlLeft", vk: 0xA2, scan: 0x1D, extended: false },
    // Row 3: ASDF
    WindowsScancodeSpec { code: "KeyA", vk: b'A' as u16, scan: 0x1E, extended: false },
    WindowsScancodeSpec { code: "KeyS", vk: b'S' as u16, scan: 0x1F, extended: false },
    WindowsScancodeSpec { code: "KeyD", vk: b'D' as u16, scan: 0x20, extended: false },
    WindowsScancodeSpec { code: "KeyF", vk: b'F' as u16, scan: 0x21, extended: false },
    WindowsScancodeSpec { code: "KeyG", vk: b'G' as u16, scan: 0x22, extended: false },
    WindowsScancodeSpec { code: "KeyH", vk: b'H' as u16, scan: 0x23, extended: false },
    WindowsScancodeSpec { code: "KeyJ", vk: b'J' as u16, scan: 0x24, extended: false },
    WindowsScancodeSpec { code: "KeyK", vk: b'K' as u16, scan: 0x25, extended: false },
    WindowsScancodeSpec { code: "KeyL", vk: b'L' as u16, scan: 0x26, extended: false },
    WindowsScancodeSpec { code: "Semicolon", vk: 0xBA, scan: 0x27, extended: false },
    WindowsScancodeSpec { code: "Quote", vk: 0xDE, scan: 0x28, extended: false },
    WindowsScancodeSpec { code: "Backquote", vk: 0xC0, scan: 0x29, extended: false },
    WindowsScancodeSpec { code: "ShiftLeft", vk: 0xA0, scan: 0x2A, extended: false },
    WindowsScancodeSpec { code: "Backslash", vk: 0xDC, scan: 0x2B, extended: false },
    // Row 4: ZXCV
    WindowsScancodeSpec { code: "KeyZ", vk: b'Z' as u16, scan: 0x2C, extended: false },
    WindowsScancodeSpec { code: "KeyX", vk: b'X' as u16, scan: 0x2D, extended: false },
    WindowsScancodeSpec { code: "KeyC", vk: b'C' as u16, scan: 0x2E, extended: false },
    WindowsScancodeSpec { code: "KeyV", vk: b'V' as u16, scan: 0x2F, extended: false },
    WindowsScancodeSpec { code: "KeyB", vk: b'B' as u16, scan: 0x30, extended: false },
    WindowsScancodeSpec { code: "KeyN", vk: b'N' as u16, scan: 0x31, extended: false },
    WindowsScancodeSpec { code: "KeyM", vk: b'M' as u16, scan: 0x32, extended: false },
    WindowsScancodeSpec { code: "Comma", vk: 0xBC, scan: 0x33, extended: false },
    WindowsScancodeSpec { code: "Period", vk: 0xBE, scan: 0x34, extended: false },
    WindowsScancodeSpec { code: "Slash", vk: 0xBF, scan: 0x35, extended: false },
    WindowsScancodeSpec { code: "ShiftRight", vk: 0xA1, scan: 0x36, extended: false },
    WindowsScancodeSpec { code: "NumpadMultiply", vk: 0x6A, scan: 0x37, extended: false },
    WindowsScancodeSpec { code: "AltLeft", vk: 0xA4, scan: 0x38, extended: false },
    WindowsScancodeSpec { code: "Space", vk: 0x20, scan: 0x39, extended: false },
    WindowsScancodeSpec { code: "CapsLock", vk: 0x14, scan: 0x3A, extended: false },
    // Function keys
    WindowsScancodeSpec { code: "F1", vk: 0x70, scan: 0x3B, extended: false },
    WindowsScancodeSpec { code: "F2", vk: 0x71, scan: 0x3C, extended: false },
    WindowsScancodeSpec { code: "F3", vk: 0x72, scan: 0x3D, extended: false },
    WindowsScancodeSpec { code: "F4", vk: 0x73, scan: 0x3E, extended: false },
    WindowsScancodeSpec { code: "F5", vk: 0x74, scan: 0x3F, extended: false },
    WindowsScancodeSpec { code: "F6", vk: 0x75, scan: 0x40, extended: false },
    WindowsScancodeSpec { code: "F7", vk: 0x76, scan: 0x41, extended: false },
    WindowsScancodeSpec { code: "F8", vk: 0x77, scan: 0x42, extended: false },
    WindowsScancodeSpec { code: "F9", vk: 0x78, scan: 0x43, extended: false },
    WindowsScancodeSpec { code: "F10", vk: 0x79, scan: 0x44, extended: false },
    WindowsScancodeSpec { code: "NumLock", vk: 0x90, scan: 0x45, extended: false },
    WindowsScancodeSpec { code: "ScrollLock", vk: 0x91, scan: 0x46, extended: false },
    WindowsScancodeSpec { code: "Numpad7", vk: 0x67, scan: 0x47, extended: false },
    WindowsScancodeSpec { code: "Numpad8", vk: 0x68, scan: 0x48, extended: false },
    WindowsScancodeSpec { code: "Numpad9", vk: 0x69, scan: 0x49, extended: false },
    WindowsScancodeSpec { code: "NumpadSubtract", vk: 0x6D, scan: 0x4A, extended: false },
    WindowsScancodeSpec { code: "Numpad4", vk: 0x64, scan: 0x4B, extended: false },
    WindowsScancodeSpec { code: "Numpad5", vk: 0x65, scan: 0x4C, extended: false },
    WindowsScancodeSpec { code: "Numpad6", vk: 0x66, scan: 0x4D, extended: false },
    WindowsScancodeSpec { code: "NumpadAdd", vk: 0x6B, scan: 0x4E, extended: false },
    WindowsScancodeSpec { code: "Numpad1", vk: 0x61, scan: 0x4F, extended: false },
    WindowsScancodeSpec { code: "Numpad2", vk: 0x62, scan: 0x50, extended: false },
    WindowsScancodeSpec { code: "Numpad3", vk: 0x63, scan: 0x51, extended: false },
    WindowsScancodeSpec { code: "Numpad0", vk: 0x60, scan: 0x52, extended: false },
    WindowsScancodeSpec { code: "NumpadDecimal", vk: 0x6E, scan: 0x53, extended: false },
    WindowsScancodeSpec { code: "F11", vk: 0x7A, scan: 0x57, extended: false },
    WindowsScancodeSpec { code: "F12", vk: 0x7B, scan: 0x58, extended: false },
    // Extended keys (E0 prefix)
    WindowsScancodeSpec { code: "NumpadEnter", vk: 0x0D, scan: 0x1C, extended: true },
    WindowsScancodeSpec { code: "ControlRight", vk: 0xA3, scan: 0x1D, extended: true },
    WindowsScancodeSpec { code: "NumpadDivide", vk: 0x6F, scan: 0x35, extended: true },
    WindowsScancodeSpec { code: "PrintScreen", vk: 0x2C, scan: 0x37, extended: true },
    WindowsScancodeSpec { code: "AltRight", vk: 0xA5, scan: 0x38, extended: true },
    WindowsScancodeSpec { code: "Home", vk: 0x24, scan: 0x47, extended: true },
    WindowsScancodeSpec { code: "ArrowUp", vk: 0x26, scan: 0x48, extended: true },
    WindowsScancodeSpec { code: "PageUp", vk: 0x21, scan: 0x49, extended: true },
    WindowsScancodeSpec { code: "ArrowLeft", vk: 0x25, scan: 0x4B, extended: true },
    WindowsScancodeSpec { code: "ArrowRight", vk: 0x27, scan: 0x4D, extended: true },
    WindowsScancodeSpec { code: "End", vk: 0x23, scan: 0x4F, extended: true },
    WindowsScancodeSpec { code: "ArrowDown", vk: 0x28, scan: 0x50, extended: true },
    WindowsScancodeSpec { code: "PageDown", vk: 0x22, scan: 0x51, extended: true },
    WindowsScancodeSpec { code: "Insert", vk: 0x2D, scan: 0x52, extended: true },
    WindowsScancodeSpec { code: "Delete", vk: 0x2E, scan: 0x53, extended: true },
    WindowsScancodeSpec { code: "MetaLeft", vk: 0x5B, scan: 0x5B, extended: true },
    WindowsScancodeSpec { code: "MetaRight", vk: 0x5C, scan: 0x5C, extended: true },
    WindowsScancodeSpec { code: "ContextMenu", vk: 0x5D, scan: 0x5D, extended: true },
];

pub fn dom_code_to_windows_scancode(code: &str, key: &str) -> Option<(u16, u16, bool)> {
    if let Some(found) = WINDOWS_DOM_CODE_SCANCODES.iter().find(|entry| entry.code == code) {
        return Some((found.vk, found.scan, found.extended));
    }
    let fallback_code = match key {
        "Enter" => "Enter",
        "Tab" => "Tab",
        "Backspace" => "Backspace",
        "Delete" => "Delete",
        "Escape" => "Escape",
        "ArrowLeft" => "ArrowLeft",
        "ArrowUp" => "ArrowUp",
        "ArrowRight" => "ArrowRight",
        "ArrowDown" => "ArrowDown",
        " " => "Space",
        "Shift" => "ShiftLeft",
        "Control" => "ControlLeft",
        "Alt" => "AltLeft",
        "Meta" => "MetaLeft",
        k if k.len() == 1 => {
            let b = k.as_bytes()[0];
            if b.is_ascii_alphabetic() {
                let upper = b.to_ascii_uppercase();
                let target = format!("Key{}", upper as char);
                return WINDOWS_DOM_CODE_SCANCODES
                    .iter()
                    .find(|entry| entry.code == target)
                    .map(|entry| (entry.vk, entry.scan, entry.extended));
            }
            if b.is_ascii_digit() {
                let target = format!("Digit{}", b as char);
                return WINDOWS_DOM_CODE_SCANCODES
                    .iter()
                    .find(|entry| entry.code == target)
                    .map(|entry| (entry.vk, entry.scan, entry.extended));
            }
            return None;
        }
        _ => return None,
    };
    WINDOWS_DOM_CODE_SCANCODES
        .iter()
        .find(|entry| entry.code == fallback_code)
        .map(|entry| (entry.vk, entry.scan, entry.extended))
}

#[cfg(test)]
mod tests {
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
}
