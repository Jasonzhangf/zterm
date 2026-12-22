//! Pure Windows key injection mode policy table.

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
