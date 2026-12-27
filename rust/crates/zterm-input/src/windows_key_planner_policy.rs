// @chip:circuit-pure
//! Pure Windows key planner action decision tables.

use crate::windows_key_injection_policy::WindowsKeyInjectionMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsKeyPlanAction {
    ReleaseAll,
    HardwareDownRecord,
    HardwareDownUnrecorded,
    HardwareUp,
    ModifierDownIfNew,
    ModifierUp,
    EmitUnicodeText,
    ChordDown,
    ChordUpIfHeld,
    VirtualKeyDown,
    VirtualKeyUp,
    Noop,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyPlanFacts {
    pub is_release_all: bool,
    pub mode: WindowsKeyInjectionMode,
    pub has_mapped: bool,
    pub is_down: bool,
    pub has_text: bool,
    pub hardware_cap_reached: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyPlanRule {
    pub is_release_all: bool,
    pub mode: Option<WindowsKeyInjectionMode>,
    pub has_mapped: Option<bool>,
    pub is_down: Option<bool>,
    pub has_text: Option<bool>,
    pub hardware_cap_reached: Option<bool>,
    pub action: WindowsKeyPlanAction,
}

// @table:decisions id=zterm_input.windows_key_plan_rules object=WindowsKeyInjection module=zterm_input
pub const WINDOWS_KEY_PLAN_RULES: &[WindowsKeyPlanRule] = &[
    WindowsKeyPlanRule {
        is_release_all: true,
        mode: None,
        has_mapped: None,
        is_down: None,
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::ReleaseAll,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::HardwareScancode),
        has_mapped: Some(false),
        is_down: None,
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::Noop,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::HardwareScancode),
        has_mapped: Some(true),
        is_down: Some(true),
        has_text: None,
        hardware_cap_reached: Some(false),
        action: WindowsKeyPlanAction::HardwareDownRecord,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::HardwareScancode),
        has_mapped: Some(true),
        is_down: Some(true),
        has_text: None,
        hardware_cap_reached: Some(true),
        action: WindowsKeyPlanAction::HardwareDownUnrecorded,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::HardwareScancode),
        has_mapped: Some(true),
        is_down: Some(false),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::HardwareUp,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::ModifierKey),
        has_mapped: Some(false),
        is_down: None,
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::Noop,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::ModifierKey),
        has_mapped: Some(true),
        is_down: Some(true),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::ModifierDownIfNew,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::ModifierKey),
        has_mapped: Some(true),
        is_down: Some(false),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::ModifierUp,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::UnicodeText),
        has_mapped: None,
        is_down: Some(true),
        has_text: Some(true),
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::EmitUnicodeText,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::UnicodeText),
        has_mapped: None,
        is_down: Some(true),
        has_text: Some(false),
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::Noop,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::UnicodeText),
        has_mapped: None,
        is_down: Some(false),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::Noop,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::ModifiedChord),
        has_mapped: Some(false),
        is_down: None,
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::Noop,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::ModifiedChord),
        has_mapped: Some(true),
        is_down: Some(true),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::ChordDown,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::ModifiedChord),
        has_mapped: Some(true),
        is_down: Some(false),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::ChordUpIfHeld,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::VirtualKeyWithScancode),
        has_mapped: Some(false),
        is_down: None,
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::Noop,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::VirtualKeyWithScancode),
        has_mapped: Some(true),
        is_down: Some(true),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::VirtualKeyDown,
    },
    WindowsKeyPlanRule {
        is_release_all: false,
        mode: Some(WindowsKeyInjectionMode::VirtualKeyWithScancode),
        has_mapped: Some(true),
        is_down: Some(false),
        has_text: None,
        hardware_cap_reached: None,
        action: WindowsKeyPlanAction::VirtualKeyUp,
    },
];

pub fn decide_windows_key_plan_action_with_rules(
    rules: &[WindowsKeyPlanRule],
    facts: WindowsKeyPlanFacts,
) -> WindowsKeyPlanAction {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| {
            row.is_release_all == facts.is_release_all
                && row.mode.is_none_or(|v| v == facts.mode)
                && row.has_mapped.is_none_or(|v| v == facts.has_mapped)
                && row.is_down.is_none_or(|v| v == facts.is_down)
                && row.has_text.is_none_or(|v| v == facts.has_text)
                && row
                    .hardware_cap_reached
                    .is_none_or(|v| v == facts.hardware_cap_reached)
        },
        |row| Ok(row.action),
    )
    .expect("complete disjoint WindowsKeyInjection planner rules")[0]
}

pub fn decide_windows_key_plan_action(facts: WindowsKeyPlanFacts) -> WindowsKeyPlanAction {
    decide_windows_key_plan_action_with_rules(WINDOWS_KEY_PLAN_RULES, facts)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsChordEmitStrategy {
    HoldAndEmitKeyDown,
    SynthesizeWrappedChordTap,
}

// @table:decisions id=zterm_input.windows_chord_emit_strategy_rules object=WindowsKeyInjection module=zterm_input
pub const WINDOWS_CHORD_EMIT_STRATEGY_RULES: &[(bool, WindowsChordEmitStrategy)] = &[
    (false, WindowsChordEmitStrategy::HoldAndEmitKeyDown),
    (true, WindowsChordEmitStrategy::SynthesizeWrappedChordTap),
];

fn decide_by_bool_key<T: Copy>(rules: &[(bool, T)], key: bool, label: &'static str) -> T {
    appsdk_table_engine::decide(
        rules,
        appsdk_table_engine::Mode::Unique,
        |row| row.0 == key,
        |row| Ok(row.1),
    )
    .expect(label)[0]
}

pub fn decide_windows_chord_emit_strategy_with_rules(
    rules: &[(bool, WindowsChordEmitStrategy)],
    has_synth_mods: bool,
) -> WindowsChordEmitStrategy {
    decide_by_bool_key(
        rules,
        has_synth_mods,
        "complete disjoint WindowsKeyInjection chord emit strategy rules",
    )
}

pub fn decide_windows_chord_emit_strategy(has_synth_mods: bool) -> WindowsChordEmitStrategy {
    decide_windows_chord_emit_strategy_with_rules(WINDOWS_CHORD_EMIT_STRATEGY_RULES, has_synth_mods)
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsBoolDecisionRule {
    pub first: bool,
    pub second: Option<bool>,
    pub decision: bool,
}

// @table:decisions id=zterm_input.windows_stale_modifier_reconcile_rules object=WindowsKeyInjection module=zterm_input
pub const WINDOWS_STALE_MODIFIER_RECONCILE_RULES: &[(bool, bool)] = &[
    (true, true),
    (false, false),
];

pub fn decide_stale_modifier_reconcile(flag_is_explicit_false: bool) -> bool {
    decide_by_bool_key(
        WINDOWS_STALE_MODIFIER_RECONCILE_RULES,
        flag_is_explicit_false,
        "complete disjoint WindowsKeyInjection stale modifier reconcile rules",
    )
}

// @table:decisions id=zterm_input.windows_synth_modifier_rules object=WindowsKeyInjection module=zterm_input
pub const WINDOWS_SYNTH_MODIFIER_RULES: &[WindowsBoolDecisionRule] = &[
    WindowsBoolDecisionRule {
        first: true,
        second: Some(false),
        decision: true,
    },
    WindowsBoolDecisionRule {
        first: true,
        second: Some(true),
        decision: false,
    },
    WindowsBoolDecisionRule {
        first: false,
        second: None,
        decision: false,
    },
];

pub fn decide_synth_modifier_needed(is_wanted: bool, is_held: bool) -> bool {
    appsdk_table_engine::decide(
        WINDOWS_SYNTH_MODIFIER_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.first == is_wanted && row.second.is_none_or(|v| v == is_held),
        |row| Ok(row.decision),
    )
    .expect("complete disjoint WindowsKeyInjection synth modifier rules")[0]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_plan_rules_cover_all_modes_and_support_table_swap() {
        let base_facts = WindowsKeyPlanFacts {
            is_release_all: false,
            mode: WindowsKeyInjectionMode::HardwareScancode,
            has_mapped: true,
            is_down: true,
            has_text: false,
            hardware_cap_reached: false,
        };
        assert_eq!(
            decide_windows_key_plan_action(base_facts),
            WindowsKeyPlanAction::HardwareDownRecord
        );
        assert_eq!(
            decide_windows_key_plan_action(WindowsKeyPlanFacts {
                hardware_cap_reached: true,
                ..base_facts
            }),
            WindowsKeyPlanAction::HardwareDownUnrecorded
        );
        assert_eq!(
            decide_windows_key_plan_action(WindowsKeyPlanFacts {
                is_release_all: true,
                ..base_facts
            }),
            WindowsKeyPlanAction::ReleaseAll
        );
        assert_eq!(
            decide_windows_key_plan_action(WindowsKeyPlanFacts {
                mode: WindowsKeyInjectionMode::UnicodeText,
                has_mapped: false,
                has_text: true,
                ..base_facts
            }),
            WindowsKeyPlanAction::EmitUnicodeText
        );
        assert_eq!(
            decide_windows_key_plan_action(WindowsKeyPlanFacts {
                mode: WindowsKeyInjectionMode::ModifiedChord,
                is_down: false,
                ..base_facts
            }),
            WindowsKeyPlanAction::ChordUpIfHeld
        );

        let swapped: Vec<WindowsKeyPlanRule> = WINDOWS_KEY_PLAN_RULES
            .iter()
            .copied()
            .map(|row| WindowsKeyPlanRule {
                action: match row.action {
                    WindowsKeyPlanAction::HardwareDownRecord => {
                        WindowsKeyPlanAction::HardwareDownUnrecorded
                    }
                    other => other,
                },
                ..row
            })
            .collect();
        assert_eq!(
            decide_windows_key_plan_action_with_rules(&swapped, base_facts),
            WindowsKeyPlanAction::HardwareDownUnrecorded
        );
    }

    #[test]
    fn chord_emit_strategy_and_bool_tables_support_table_swap() {
        assert_eq!(
            decide_windows_chord_emit_strategy(false),
            WindowsChordEmitStrategy::HoldAndEmitKeyDown
        );
        assert_eq!(
            decide_windows_chord_emit_strategy(true),
            WindowsChordEmitStrategy::SynthesizeWrappedChordTap
        );
        let swapped = [
            (false, WindowsChordEmitStrategy::SynthesizeWrappedChordTap),
            (true, WindowsChordEmitStrategy::HoldAndEmitKeyDown),
        ];
        assert_eq!(
            decide_windows_chord_emit_strategy_with_rules(&swapped, false),
            WindowsChordEmitStrategy::SynthesizeWrappedChordTap
        );
        assert!(decide_stale_modifier_reconcile(true));
        assert!(!decide_stale_modifier_reconcile(false));
        assert!(decide_synth_modifier_needed(true, false));
        assert!(!decide_synth_modifier_needed(true, true));
        assert!(!decide_synth_modifier_needed(false, false));
    }
}
