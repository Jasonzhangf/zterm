#[cfg(test)]
pub use crate::input_policy_chips::{
    UIA_COMBO_BOX_CONTROL_TYPE_ID, UIA_CUSTOM_CONTROL_TYPE_ID, UIA_DOCUMENT_CONTROL_TYPE_ID,
    UIA_EDIT_CONTROL_TYPE_ID, UIA_GROUP_CONTROL_TYPE_ID, UIA_PANE_CONTROL_TYPE_ID,
};
use crate::input_policy_chips::{
    pack_fixed_str, win32_editable_class_chips, windows_focused_fallback_chips,
    windows_uia_editable_chips, Win32EditableHotInput, WindowsFocusedFallbackInput,
    WindowsUiaEditorChipInput, DEFAULT_WIN32_EDITABLE_COLD_POLICY,
    DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY, DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
};
use pipeline_runtime::ontology::CompositeChip;

#[derive(Clone, Copy)]
pub struct WindowsUiaEditorFacts {
    pub control_type_id: i32,
    pub enabled: bool,
    pub read_only: bool,
    pub keyboard_focusable: bool,
    pub value_writable: bool,
    pub has_caret: bool,
}

pub fn is_windows_uia_editable(facts: WindowsUiaEditorFacts) -> bool {
    windows_uia_editable_chips()
        .run(
            &DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
            WindowsUiaEditorChipInput {
                control_type_id: facts.control_type_id,
                enabled: facts.enabled,
                read_only: facts.read_only,
                keyboard_focusable: facts.keyboard_focusable,
                value_writable: facts.value_writable,
                has_caret: facts.has_caret,
            },
        )
        .unwrap_or(false)
}

pub fn allows_windows_focused_fallback(hit_control_type_id: Option<i32>) -> bool {
    windows_focused_fallback_chips()
        .run(
            &DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
            WindowsFocusedFallbackInput {
                hit_control_type_id,
            },
        )
        .unwrap_or(false)
}

pub fn is_win32_editable_surface(class_name: &str, has_active_caret: bool, same_pid: bool) -> bool {
    let (class_buf, class_len) = pack_fixed_str(class_name);
    win32_editable_class_chips()
        .run(
            &DEFAULT_WIN32_EDITABLE_COLD_POLICY,
            Win32EditableHotInput {
                class_buf,
                class_len,
                has_active_caret,
                same_pid,
            },
        )
        .unwrap_or(false)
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
