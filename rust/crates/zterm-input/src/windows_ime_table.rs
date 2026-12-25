#[cfg(test)]
pub use crate::input_policy_chips::{
    UIA_COMBO_BOX_CONTROL_TYPE_ID, UIA_CUSTOM_CONTROL_TYPE_ID, UIA_DOCUMENT_CONTROL_TYPE_ID,
    UIA_EDIT_CONTROL_TYPE_ID, UIA_GROUP_CONTROL_TYPE_ID, UIA_IMAGE_CONTROL_TYPE_ID,
    UIA_PANE_CONTROL_TYPE_ID, UIA_TEXT_CONTROL_TYPE_ID,
};
use crate::input_policy_chips::{
    pack_fixed_str, win32_editable_class_chips, windows_focused_fallback_chips,
    windows_pointer_dispatch_chips, windows_uia_editable_chips, PointerButtonKind,
    PointerPhaseKind, Win32EditableHotInput, WindowsFocusedFallbackInput,
    WindowsPointerDispatchInput, WindowsPointerDispatchPlan, WindowsUiaEditorChipInput,
    DEFAULT_WIN32_EDITABLE_COLD_POLICY, DEFAULT_WINDOWS_FOCUSED_FALLBACK_COLD_POLICY,
    DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY, DEFAULT_WINDOWS_UIA_EDITABLE_COLD_POLICY,
};
use pipeline_runtime::ontology::CompositeChip;

#[derive(Clone, Copy)]
pub struct WindowsUiaEditorFacts {
    pub control_type_id: i32,
    pub enabled: bool,
    pub read_only: bool,
    pub keyboard_focusable: bool,
    pub value_writable: bool,
    pub text_pattern_writable: bool,
    pub text_edit_pattern: bool,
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
                text_pattern_writable: facts.text_pattern_writable,
                text_edit_pattern: facts.text_edit_pattern,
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
    point_in_rect_padded(px, py, rect, 0.0, 0.0)
}

pub fn point_in_rect_padded(
    px: f64,
    py: f64,
    rect: (f64, f64, f64, f64),
    pad_x: f64,
    pad_y: f64,
) -> bool {
    let (x, y, w, h) = rect;
    let ex = pad_x.max(0.0);
    let ey = pad_y.max(0.0);
    w > 0.0 && h > 0.0 && px >= x - ex && px < x + w + ex && py >= y - ey && py < y + h + ey
}

/// Pure mouse event step sequence for Windows `SendInput` batching.
/// Always emits an explicit cursor move step before any button down/up step
/// so Electron/WeChat/DirectUI apps observe the target position before click/drag state changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsMouseStep {
    Move,
    Button(u32),
}

pub fn build_windows_mouse_sequence(
    phase: &str,
    button: &str,
    click_count: u32,
) -> Vec<WindowsMouseStep> {
    let Ok(plan) = windows_pointer_dispatch_chips().run(
        &DEFAULT_WINDOWS_POINTER_DISPATCH_COLD_POLICY,
        WindowsPointerDispatchInput {
            phase: PointerPhaseKind::from_str(phase),
            button: PointerButtonKind::from_str(button),
            click_count: click_count.max(1),
        },
    ) else {
        return Vec::new();
    };
    match plan {
        WindowsPointerDispatchPlan::Ignore => Vec::new(),
        WindowsPointerDispatchPlan::MoveOnly => vec![WindowsMouseStep::Move],
        WindowsPointerDispatchPlan::SingleFlag(flag) => {
            vec![WindowsMouseStep::Move, WindowsMouseStep::Button(flag)]
        }
        WindowsPointerDispatchPlan::ClickSequence {
            down_flag,
            up_flag,
            count,
        } => {
            let mut steps = Vec::with_capacity(1 + (count as usize) * 2);
            steps.push(WindowsMouseStep::Move);
            for _ in 0..count {
                steps.push(WindowsMouseStep::Button(down_flag));
                steps.push(WindowsMouseStep::Button(up_flag));
            }
            steps
        }
    }
}

#[cfg(test)]
#[path = "windows_ime_table_tests_test.rs"]
mod tests;
