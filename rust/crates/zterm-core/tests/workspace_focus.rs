use zterm_core::workspace::{resolve_focus, FocusIntent};

#[test]
fn explicit_selection_requires_a_current_candidate() {
    assert_eq!(resolve_focus(3, Some(2), FocusIntent::Activate), Some(2));
    assert_eq!(resolve_focus(3, Some(3), FocusIntent::Activate), None);
    assert_eq!(resolve_focus(3, None, FocusIntent::Activate), None);
}

#[test]
fn restore_uses_saved_focus_then_first_available_candidate() {
    assert_eq!(resolve_focus(3, Some(1), FocusIntent::Restore), Some(1));
    assert_eq!(resolve_focus(3, Some(4), FocusIntent::Restore), Some(0));
    assert_eq!(resolve_focus(3, None, FocusIntent::Restore), Some(0));
    assert_eq!(resolve_focus(0, None, FocusIntent::Restore), None);
}
