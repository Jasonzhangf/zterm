pub const UIA_COMBO_BOX_CONTROL_TYPE_ID: i32 = 50003;
pub const UIA_EDIT_CONTROL_TYPE_ID: i32 = 50004;
pub const UIA_TEXT_CONTROL_TYPE_ID: i32 = 50020;
pub const UIA_CUSTOM_CONTROL_TYPE_ID: i32 = 50025;
pub const UIA_GROUP_CONTROL_TYPE_ID: i32 = 50026;
pub const UIA_DOCUMENT_CONTROL_TYPE_ID: i32 = 50030;
pub const UIA_WINDOW_CONTROL_TYPE_ID: i32 = 50032;
pub const UIA_PANE_CONTROL_TYPE_ID: i32 = 50033;

#[derive(Clone, Copy)]
pub struct WindowsUiaEditorFacts {
    pub control_type_id: i32,
    pub enabled: bool,
    pub read_only: bool,
    pub keyboard_focusable: bool,
    pub value_writable: bool,
    pub has_caret: bool,
}

#[derive(Clone, Copy)]
enum UiaRequirement {
    EnabledAndWritable,
    FocusableCombo,
    DocumentCaretOrValue,
}

// @table:decisions object=WindowsEditableHit module=windows_accessibility
const WINDOWS_UIA_EDITOR_RULES: &[(i32, UiaRequirement)] = &[
    (UIA_EDIT_CONTROL_TYPE_ID, UiaRequirement::EnabledAndWritable),
    (UIA_COMBO_BOX_CONTROL_TYPE_ID, UiaRequirement::FocusableCombo),
    (UIA_DOCUMENT_CONTROL_TYPE_ID, UiaRequirement::DocumentCaretOrValue),
];

pub fn is_windows_uia_editable(facts: WindowsUiaEditorFacts) -> bool {
    appsdk_table_engine::authorize(
        WINDOWS_UIA_EDITOR_RULES,
        |row| row.0 == facts.control_type_id,
        |row| {
            if !facts.enabled || facts.read_only {
                return false;
            }
            match row.1 {
                UiaRequirement::EnabledAndWritable => true,
                UiaRequirement::FocusableCombo => facts.keyboard_focusable,
                UiaRequirement::DocumentCaretOrValue => facts.has_caret || facts.value_writable,
            }
        },
        "windows_uia_not_editable",
        |_| Ok(()),
    )
    .is_ok()
}

// Container/wrapper control types where ElementFromPoint can land on an
// ancestor or leaf label while keyboard focus sits on the underlying editor.
// Explicit interactive non-text controls (Button, MenuItem, Hyperlink, etc.) are
// excluded so clicking them never leaves IME open.
// @table:decisions object=WindowsFocusedFallbackType module=windows_accessibility
const WINDOWS_FOCUSED_FALLBACK_TYPES: &[(i32, bool)] = &[
    (UIA_TEXT_CONTROL_TYPE_ID, true),
    (UIA_CUSTOM_CONTROL_TYPE_ID, true),
    (UIA_GROUP_CONTROL_TYPE_ID, true),
    (UIA_DOCUMENT_CONTROL_TYPE_ID, true),
    (UIA_WINDOW_CONTROL_TYPE_ID, true),
    (UIA_PANE_CONTROL_TYPE_ID, true),
];

pub fn allows_windows_focused_fallback(hit_control_type_id: Option<i32>) -> bool {
    match hit_control_type_id {
        None => true,
        Some(id) => matches!(
            appsdk_table_engine::find_rule(WINDOWS_FOCUSED_FALLBACK_TYPES, |r| r.0 == id && r.1),
            Ok(Some(_))
        ),
    }
}

// Native Win32 editable window class names used when UIA returns no direct hit.
// @table:decisions object=WindowsWin32EditableClass module=windows_accessibility
const WIN32_EDITABLE_CLASS_PREFIXES: &[(&str, bool)] = &[
    ("Edit", true),
    ("RichEdit", true),
    ("RICHEDIT", true),
    ("Scintilla", true),
    ("DirectUIHWND", true),
];

pub fn is_win32_editable_surface(class_name: &str, has_active_caret: bool, same_pid: bool) -> bool {
    if !same_pid {
        return false;
    }
    if has_active_caret {
        return true;
    }
    matches!(
        appsdk_table_engine::find_rule(WIN32_EDITABLE_CLASS_PREFIXES, |row| {
            row.1 && class_name.starts_with(row.0)
        }),
        Ok(Some(_))
    )
}

pub fn point_in_rect(px: f64, py: f64, rect: (f64, f64, f64, f64)) -> bool {
    let (x, y, w, h) = rect;
    w > 0.0 && h > 0.0 && px >= x && px < x + w && py >= y && py < y + h
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_uia_editable_rules_enforce_role_and_writeability() {
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: true,
            keyboard_focusable: true,
            value_writable: false,
            has_caret: true,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_EDIT_CONTROL_TYPE_ID,
            enabled: false,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            has_caret: true,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_COMBO_BOX_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_COMBO_BOX_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: false,
            value_writable: true,
            has_caret: false,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            has_caret: true,
        }));
        assert!(is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: UIA_DOCUMENT_CONTROL_TYPE_ID,
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: false,
            has_caret: false,
        }));
        assert!(!is_windows_uia_editable(WindowsUiaEditorFacts {
            control_type_id: 50000, // UIA_ButtonControlTypeId
            enabled: true,
            read_only: false,
            keyboard_focusable: true,
            value_writable: true,
            has_caret: true,
        }));
    }

    #[test]
    fn windows_focused_fallback_blocks_buttons_and_checks_rect_bounds() {
        assert!(allows_windows_focused_fallback(None));
        assert!(allows_windows_focused_fallback(Some(UIA_PANE_CONTROL_TYPE_ID)));
        assert!(allows_windows_focused_fallback(Some(UIA_GROUP_CONTROL_TYPE_ID)));
        assert!(allows_windows_focused_fallback(Some(UIA_CUSTOM_CONTROL_TYPE_ID)));
        assert!(!allows_windows_focused_fallback(Some(50000))); // Button
        assert!(!allows_windows_focused_fallback(Some(50005))); // Hyperlink
        assert!(!allows_windows_focused_fallback(Some(50011))); // MenuItem

        let rect = (100.0, 200.0, 300.0, 48.0);
        assert!(point_in_rect(150.0, 220.0, rect));
        assert!(!point_in_rect(99.0, 220.0, rect));
        assert!(!point_in_rect(400.0, 220.0, rect));
        assert!(!point_in_rect(150.0, 248.0, rect));

        assert!(is_win32_editable_surface("Edit", false, true));
        assert!(is_win32_editable_surface("RichEditD2DPT", false, true));
        assert!(is_win32_editable_surface("Chrome_WidgetWin_1", true, true));
        assert!(!is_win32_editable_surface("Chrome_WidgetWin_1", false, true));
        assert!(!is_win32_editable_surface("Edit", true, false));
    }
}
