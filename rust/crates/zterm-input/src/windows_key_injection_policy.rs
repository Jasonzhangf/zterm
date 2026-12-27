//! Pure Windows key injection mode policy table.

/// Pure Windows virtual keyboard hardware scancode mapping (PS/2 Set 1)
/// and key injection mode decision table.

include!("generated/windows_key_injection_policy_tables.rs");
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsKeyInjectionMode {
    HardwareScancode,
    ModifierKey,
    UnicodeText,
    ModifiedChord,
    VirtualKeyWithScancode,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyInjectionFacts {
    pub hardware_keycode: bool,
    pub is_modifier_key: bool,
    pub has_modifier: bool,
    pub has_text: bool,
    pub has_scancode: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyInjectionRule {
    pub hardware_keycode: Option<bool>,
    pub is_modifier_key: Option<bool>,
    pub has_modifier: Option<bool>,
    pub has_text: Option<bool>,
    pub has_scancode: Option<bool>,
    pub mode: WindowsKeyInjectionMode,
}


pub fn decide_windows_key_injection(facts: WindowsKeyInjectionFacts) -> WindowsKeyInjectionMode {
    use pipeline_runtime::ontology::CompositeChip;
    crate::input_policy_chips::windows_key_injection_chips()
        .run(
            &crate::input_policy_chips::DEFAULT_WINDOWS_KEY_INJECTION_COLD_POLICY,
            facts,
        )
        .unwrap_or(WindowsKeyInjectionMode::VirtualKeyWithScancode)
}
