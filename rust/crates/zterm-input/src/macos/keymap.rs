use std::collections::HashSet;
use super::ffi::*;

pub(super) fn flags_from_held_keys(held_keys: &HashSet<CGKeyCode>) -> CGEventFlags {
    let mut flags: CGEventFlags = 0;
    if held_keys.contains(&56) || held_keys.contains(&60) {
        flags |= K_CG_EVENT_FLAG_MASK_SHIFT;
    }
    if held_keys.contains(&58) || held_keys.contains(&61) {
        flags |= K_CG_EVENT_FLAG_MASK_ALTERNATE;
    }
    if held_keys.contains(&59) || held_keys.contains(&62) {
        flags |= K_CG_EVENT_FLAG_MASK_CONTROL;
    }
    if held_keys.contains(&54) || held_keys.contains(&55) {
        flags |= K_CG_EVENT_FLAG_MASK_COMMAND;
    }
    flags
}

pub(super) fn post_modifier_flags_changed(
    source: CGEventSourceRef,
    vk: CGKeyCode,
    down: bool,
    flags: CGEventFlags,
) {
    unsafe {
        let ev = CGEventCreateKeyboardEvent(source, vk, down);
        if !ev.is_null() {
            CGEventSetType(ev, K_CG_EVENT_FLAGS_CHANGED);
            CGEventSetFlags(ev, flags);
            post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev);
        }
    }
}

pub(super) fn is_modifier_keycode(vk: CGKeyCode) -> bool {
    matches!(vk, 54..=62)
}

pub fn ascii_char_to_macos_keycode(ch: char) -> Option<(CGKeyCode, bool)> {
    let mapped = match ch {
        'a' => (0, false),
        'A' => (0, true),
        's' => (1, false),
        'S' => (1, true),
        'd' => (2, false),
        'D' => (2, true),
        'f' => (3, false),
        'F' => (3, true),
        'h' => (4, false),
        'H' => (4, true),
        'g' => (5, false),
        'G' => (5, true),
        'z' => (6, false),
        'Z' => (6, true),
        'x' => (7, false),
        'X' => (7, true),
        'c' => (8, false),
        'C' => (8, true),
        'v' => (9, false),
        'V' => (9, true),
        'b' => (11, false),
        'B' => (11, true),
        'q' => (12, false),
        'Q' => (12, true),
        'w' => (13, false),
        'W' => (13, true),
        'e' => (14, false),
        'E' => (14, true),
        'r' => (15, false),
        'R' => (15, true),
        'y' => (16, false),
        'Y' => (16, true),
        't' => (17, false),
        'T' => (17, true),
        '1' => (18, false),
        '!' => (18, true),
        '2' => (19, false),
        '@' => (19, true),
        '3' => (20, false),
        '#' => (20, true),
        '4' => (21, false),
        '$' => (21, true),
        '6' => (22, false),
        '^' => (22, true),
        '5' => (23, false),
        '%' => (23, true),
        '=' => (24, false),
        '+' => (24, true),
        '9' => (25, false),
        '(' => (25, true),
        '7' => (26, false),
        '&' => (26, true),
        '-' => (27, false),
        '_' => (27, true),
        '8' => (28, false),
        '*' => (28, true),
        '0' => (29, false),
        ')' => (29, true),
        ']' => (30, false),
        '}' => (30, true),
        'o' => (31, false),
        'O' => (31, true),
        'u' => (32, false),
        'U' => (32, true),
        '[' => (33, false),
        '{' => (33, true),
        'i' => (34, false),
        'I' => (34, true),
        'p' => (35, false),
        'P' => (35, true),
        '\r' | '\n' => (36, false),
        'l' => (37, false),
        'L' => (37, true),
        'j' => (38, false),
        'J' => (38, true),
        '\'' => (39, false),
        '"' => (39, true),
        'k' => (40, false),
        'K' => (40, true),
        ';' => (41, false),
        ':' => (41, true),
        '\\' => (42, false),
        '|' => (42, true),
        ',' => (43, false),
        '<' => (43, true),
        '/' => (44, false),
        '?' => (44, true),
        'n' => (45, false),
        'N' => (45, true),
        'm' => (46, false),
        'M' => (46, true),
        '.' => (47, false),
        '>' => (47, true),
        '\t' => (48, false),
        ' ' => (49, false),
        '`' => (50, false),
        '~' => (50, true),
        '\x08' | '\x7f' => (51, false),
        _ => return None,
    };
    Some(mapped)
}

pub fn dom_code_to_macos_keycode(code: &str) -> Option<CGKeyCode> {
    let vk = match code {
        "KeyA" => 0,
        "KeyS" => 1,
        "KeyD" => 2,
        "KeyF" => 3,
        "KeyH" => 4,
        "KeyG" => 5,
        "KeyZ" => 6,
        "KeyX" => 7,
        "KeyC" => 8,
        "KeyV" => 9,
        "KeyB" => 11,
        "KeyQ" => 12,
        "KeyW" => 13,
        "KeyE" => 14,
        "KeyR" => 15,
        "KeyY" => 16,
        "KeyT" => 17,
        "Digit1" => 18,
        "Digit2" => 19,
        "Digit3" => 20,
        "Digit4" => 21,
        "Digit6" => 22,
        "Digit5" => 23,
        "Equal" => 24,
        "Digit9" => 25,
        "Digit7" => 26,
        "Minus" => 27,
        "Digit8" => 28,
        "Digit0" => 29,
        "BracketRight" => 30,
        "KeyO" => 31,
        "KeyU" => 32,
        "BracketLeft" => 33,
        "KeyI" => 34,
        "KeyP" => 35,
        "Enter" | "NumpadEnter" => 36,
        "KeyL" => 37,
        "KeyJ" => 38,
        "Quote" => 39,
        "KeyK" => 40,
        "Semicolon" => 41,
        "Backslash" => 42,
        "Comma" => 43,
        "Slash" => 44,
        "KeyN" => 45,
        "KeyM" => 46,
        "Period" => 47,
        "Tab" => 48,
        "Space" => 49,
        "Backquote" => 50,
        "Backspace" => 51,
        "Escape" => 53,
        "MetaRight" => 54,
        "MetaLeft" => 55,
        "ShiftLeft" => 56,
        "CapsLock" => 57,
        "AltLeft" => 58,
        "ControlLeft" => 59,
        "ShiftRight" => 60,
        "AltRight" => 61,
        "ControlRight" => 62,
        "F17" => 64,
        "F18" => 79,
        "F19" => 80,
        "F20" => 90,
        "F5" => 96,
        "F6" => 97,
        "F7" => 98,
        "F3" => 99,
        "F8" => 100,
        "F9" => 101,
        "F11" => 103,
        "F13" => 105,
        "F16" => 106,
        "F14" => 107,
        "F10" => 109,
        "F12" => 111,
        "F15" => 113,
        "Help" | "Insert" => 114,
        "Home" => 115,
        "PageUp" => 116,
        "Delete" => 117,
        "F4" => 118,
        "End" => 119,
        "F2" => 120,
        "PageDown" => 121,
        "F1" => 122,
        "ArrowLeft" => 123,
        "ArrowRight" => 124,
        "ArrowDown" => 125,
        "ArrowUp" => 126,
        _ => return None,
    };
    Some(vk)
}
