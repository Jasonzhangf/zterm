use std::collections::HashSet;

use pipeline_runtime::operators::lut;

use crate::windows_key_injection_policy::{
    decide_windows_key_injection, WindowsKeyInjectionFacts,
};
use crate::windows_key_planner_policy::{
    decide_stale_modifier_reconcile, decide_synth_modifier_needed,
    decide_windows_chord_emit_strategy, decide_windows_key_plan_action, WindowsChordEmitStrategy,
    WindowsKeyPlanAction, WindowsKeyPlanFacts,
};
use crate::windows_keyboard_table::{
    dom_code_to_windows_scancode, is_windows_modifier_vk, windows_modifier_group_for_vk,
    WindowsModifierGroup,
};

const WINDOWS_MODIFIER_GROUP_DEFAULTS: &[(WindowsModifierGroup, (u16, u16, bool))] = &[
    (WindowsModifierGroup::Ctrl, (0xA2, 0x1D, false)),
    (WindowsModifierGroup::Alt, (0xA4, 0x38, false)),
    (WindowsModifierGroup::Meta, (0x5B, 0x5B, true)),
    (WindowsModifierGroup::Shift, (0xA0, 0x2A, false)),
];

const WINDOWS_RELEASE_ALL_SAFETY_MODIFIERS: &[(u16, u16, bool)] = &[
    (0x10, 0x2A, false),
    (0x11, 0x1D, false),
    (0x12, 0x38, false),
    (0x5B, 0x5B, true),
    (0x5C, 0x5C, true),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WindowsKeyAction {
    ScancodeKey {
        scan: u16,
        extended: bool,
        key_up: bool,
    },
    VirtualKey {
        vk: u16,
        scan: u16,
        extended: bool,
        key_up: bool,
    },
    UnicodeText(String),
    SleepMs(u64),
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsKeyEventInput<'a> {
    pub phase: &'a str,
    pub key: &'a str,
    pub code: &'a str,
    pub text: Option<&'a str>,
    pub hardware_keycode: Option<bool>,
    pub shift_key: Option<bool>,
    pub alt_key: Option<bool>,
    pub ctrl_key: Option<bool>,
    pub meta_key: Option<bool>,
}

#[derive(Debug, Default)]
pub struct WindowsKeyInjectionState {
    pub held_hardware_keys: HashSet<(u16, u16, bool)>,
    pub held_modifiers: HashSet<(u16, u16, bool)>,
    pub held_chord_keys: HashSet<(u16, u16, bool)>,
}

impl WindowsKeyInjectionState {
    fn group_is_held(&self, group: WindowsModifierGroup) -> bool {
        self.held_modifiers
            .iter()
            .any(|(vk, _, _)| windows_modifier_group_for_vk(*vk) == Some(group))
    }

    fn reconcile_stale_modifiers(
        &mut self,
        ctrl_key: Option<bool>,
        alt_key: Option<bool>,
        meta_key: Option<bool>,
        shift_key: Option<bool>,
        out: &mut Vec<WindowsKeyAction>,
    ) {
        let flags = [
            (WindowsModifierGroup::Ctrl, ctrl_key),
            (WindowsModifierGroup::Alt, alt_key),
            (WindowsModifierGroup::Meta, meta_key),
            (WindowsModifierGroup::Shift, shift_key),
        ];
        let stale: Vec<(u16, u16, bool)> = flags
            .into_iter()
            .filter(|(_, flag_opt)| decide_stale_modifier_reconcile(*flag_opt == Some(false)))
            .flat_map(|(group, _)| {
                self.held_modifiers
                    .iter()
                    .copied()
                    .filter(move |(vk, _, _)| windows_modifier_group_for_vk(*vk) == Some(group))
            })
            .collect();
        stale.into_iter().for_each(|entry| {
            self.held_modifiers.remove(&entry);
            out.push(WindowsKeyAction::VirtualKey {
                vk: entry.0,
                scan: entry.1,
                extended: entry.2,
                key_up: true,
            });
        });
    }

    pub fn release_all_actions(&mut self) -> Vec<WindowsKeyAction> {
        let mut actions = Vec::new();
        for (_vk, scan, extended) in self.held_hardware_keys.drain() {
            actions.push(WindowsKeyAction::ScancodeKey {
                scan,
                extended,
                key_up: true,
            });
        }
        for (vk, scan, extended) in self.held_chord_keys.drain() {
            actions.push(WindowsKeyAction::VirtualKey {
                vk,
                scan,
                extended,
                key_up: true,
            });
        }
        let mut released_vks = HashSet::new();
        for (vk, scan, extended) in self.held_modifiers.drain() {
            released_vks.insert(vk);
            actions.push(WindowsKeyAction::VirtualKey {
                vk,
                scan,
                extended,
                key_up: true,
            });
        }
        for &(vk, scan, extended) in WINDOWS_RELEASE_ALL_SAFETY_MODIFIERS {
            let group_already_released = windows_modifier_group_for_vk(vk).is_some_and(|g| {
                released_vks
                    .iter()
                    .any(|rv| windows_modifier_group_for_vk(*rv) == Some(g))
            });
            if !released_vks.contains(&vk) && !group_already_released {
                actions.push(WindowsKeyAction::VirtualKey {
                    vk,
                    scan,
                    extended,
                    key_up: true,
                });
            }
        }
        actions
    }

    pub fn plan_key_event(&mut self, input: WindowsKeyEventInput<'_>) -> Vec<WindowsKeyAction> {
        let is_down = input.phase != "up";
        let has_mod = input.ctrl_key.unwrap_or(false)
            || input.alt_key.unwrap_or(false)
            || input.meta_key.unwrap_or(false);
        let has_text = input.text.is_some_and(|s| !s.is_empty());
        let mapped = dom_code_to_windows_scancode(input.code, input.key);
        let is_modifier_key = mapped.is_some_and(|(vk, _, _)| is_windows_modifier_vk(vk));
        let mode = decide_windows_key_injection(WindowsKeyInjectionFacts {
            hardware_keycode: input.hardware_keycode.unwrap_or(false),
            is_modifier_key,
            has_modifier: has_mod,
            has_text,
            has_scancode: mapped.is_some(),
        });
        let plan_action = decide_windows_key_plan_action(WindowsKeyPlanFacts {
            is_release_all: input.code == "ReleaseAll",
            mode,
            has_mapped: mapped.is_some(),
            is_down,
            has_text,
            hardware_cap_reached: self.held_hardware_keys.len() >= 32,
        });
        let mut actions = Vec::new();
        match plan_action {
            WindowsKeyPlanAction::ReleaseAll => return self.release_all_actions(),
            WindowsKeyPlanAction::HardwareDownRecord => {
                if let Some((vk, scan, extended)) = mapped {
                    self.held_hardware_keys.insert((vk, scan, extended));
                    actions.push(WindowsKeyAction::ScancodeKey {
                        scan,
                        extended,
                        key_up: false,
                    });
                }
            }
            WindowsKeyPlanAction::HardwareDownUnrecorded => {
                if let Some((_, scan, extended)) = mapped {
                    actions.push(WindowsKeyAction::ScancodeKey {
                        scan,
                        extended,
                        key_up: false,
                    });
                }
            }
            WindowsKeyPlanAction::HardwareUp => {
                if let Some((vk, scan, extended)) = mapped {
                    self.held_hardware_keys.remove(&(vk, scan, extended));
                    actions.push(WindowsKeyAction::ScancodeKey {
                        scan,
                        extended,
                        key_up: true,
                    });
                }
            }
            WindowsKeyPlanAction::ModifierDownIfNew => {
                if let Some((vk, scan, extended)) = mapped {
                    if self.held_modifiers.insert((vk, scan, extended)) {
                        actions.push(WindowsKeyAction::VirtualKey {
                            vk,
                            scan,
                            extended,
                            key_up: false,
                        });
                    }
                }
            }
            WindowsKeyPlanAction::ModifierUp => {
                if let Some((vk, scan, extended)) = mapped {
                    self.held_modifiers.remove(&(vk, scan, extended));
                    actions.push(WindowsKeyAction::VirtualKey {
                        vk,
                        scan,
                        extended,
                        key_up: true,
                    });
                }
            }
            WindowsKeyPlanAction::EmitUnicodeText => {
                if let Some(txt) = input.text.filter(|s| !s.is_empty()) {
                    actions.push(WindowsKeyAction::UnicodeText(txt.to_string()));
                }
            }
            WindowsKeyPlanAction::ChordDown => {
                if let Some((vk, scan, extended)) = mapped {
                    self.reconcile_stale_modifiers(
                        input.ctrl_key,
                        input.alt_key,
                        input.meta_key,
                        input.shift_key,
                        &mut actions,
                    );
                    let wanted = [
                        (WindowsModifierGroup::Ctrl, input.ctrl_key.unwrap_or(false)),
                        (WindowsModifierGroup::Alt, input.alt_key.unwrap_or(false)),
                        (WindowsModifierGroup::Meta, input.meta_key.unwrap_or(false)),
                        (WindowsModifierGroup::Shift, input.shift_key.unwrap_or(false)),
                    ];
                    let synth_mods: Vec<(u16, u16, bool)> = wanted
                        .into_iter()
                        .filter(|(group, is_wanted)| {
                            decide_synth_modifier_needed(*is_wanted, self.group_is_held(*group))
                        })
                        .filter_map(|(group, _)| {
                            lut::lookup_value(WINDOWS_MODIFIER_GROUP_DEFAULTS, &group)
                                .ok()
                                .flatten()
                        })
                        .collect();
                    match decide_windows_chord_emit_strategy(!synth_mods.is_empty()) {
                        WindowsChordEmitStrategy::HoldAndEmitKeyDown => {
                            self.held_chord_keys.insert((vk, scan, extended));
                            actions.push(WindowsKeyAction::VirtualKey {
                                vk,
                                scan,
                                extended,
                                key_up: false,
                            });
                        }
                        WindowsChordEmitStrategy::SynthesizeWrappedChordTap => {
                            actions.extend(synth_mods.iter().copied().map(|(mvk, mscan, mext)| {
                                WindowsKeyAction::VirtualKey {
                                    vk: mvk,
                                    scan: mscan,
                                    extended: mext,
                                    key_up: false,
                                }
                            }));
                            actions.push(WindowsKeyAction::SleepMs(15));
                            actions.push(WindowsKeyAction::VirtualKey {
                                vk,
                                scan,
                                extended,
                                key_up: false,
                            });
                            actions.push(WindowsKeyAction::SleepMs(25));
                            actions.push(WindowsKeyAction::VirtualKey {
                                vk,
                                scan,
                                extended,
                                key_up: true,
                            });
                            actions.push(WindowsKeyAction::SleepMs(15));
                            actions.extend(synth_mods.iter().rev().copied().map(
                                |(mvk, mscan, mext)| WindowsKeyAction::VirtualKey {
                                    vk: mvk,
                                    scan: mscan,
                                    extended: mext,
                                    key_up: true,
                                },
                            ));
                        }
                    }
                }
            }
            WindowsKeyPlanAction::ChordUpIfHeld => {
                if let Some((vk, scan, extended)) = mapped {
                    if self.held_chord_keys.remove(&(vk, scan, extended)) {
                        actions.push(WindowsKeyAction::VirtualKey {
                            vk,
                            scan,
                            extended,
                            key_up: true,
                        });
                    }
                }
            }
            WindowsKeyPlanAction::VirtualKeyDown => {
                if let Some((vk, scan, extended)) = mapped {
                    self.reconcile_stale_modifiers(
                        input.ctrl_key,
                        input.alt_key,
                        input.meta_key,
                        input.shift_key,
                        &mut actions,
                    );
                    actions.push(WindowsKeyAction::VirtualKey {
                        vk,
                        scan,
                        extended,
                        key_up: false,
                    });
                }
            }
            WindowsKeyPlanAction::VirtualKeyUp => {
                if let Some((vk, scan, extended)) = mapped {
                    actions.push(WindowsKeyAction::VirtualKey {
                        vk,
                        scan,
                        extended,
                        key_up: true,
                    });
                }
            }
            WindowsKeyPlanAction::Noop => {}
        }
        actions
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bare_meta_down_repeat_up_never_self_taps_win_key() {
        let mut state = WindowsKeyInjectionState::default();
        let down = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "Meta",
            code: "MetaLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(false),
            meta_key: Some(true),
        });
        assert_eq!(
            down,
            vec![WindowsKeyAction::VirtualKey {
                vk: 0x5B,
                scan: 0x5B,
                extended: true,
                key_up: false,
            }]
        );
        let repeat = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "Meta",
            code: "MetaLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(false),
            meta_key: Some(true),
        });
        assert!(repeat.is_empty());
        let up = state.plan_key_event(WindowsKeyEventInput {
            phase: "up",
            key: "Meta",
            code: "MetaLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(false),
            meta_key: Some(false),
        });
        assert_eq!(
            up,
            vec![WindowsKeyAction::VirtualKey {
                vk: 0x5B,
                scan: 0x5B,
                extended: true,
                key_up: true,
            }]
        );
        assert!(state.held_modifiers.is_empty());
    }

    #[test]
    fn held_modifier_chord_and_alt_tab_multi_tap_preserve_modifiers() {
        let mut state = WindowsKeyInjectionState::default();
        assert_eq!(
            state.plan_key_event(WindowsKeyEventInput {
                phase: "down",
                key: "Control",
                code: "ControlLeft",
                text: None,
                hardware_keycode: None,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(true),
                meta_key: Some(false),
            }),
            vec![WindowsKeyAction::VirtualKey {
                vk: 0xA2,
                scan: 0x1D,
                extended: false,
                key_up: false,
            }]
        );
        assert_eq!(
            state.plan_key_event(WindowsKeyEventInput {
                phase: "down",
                key: "c",
                code: "KeyC",
                text: None,
                hardware_keycode: None,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(true),
                meta_key: Some(false),
            }),
            vec![WindowsKeyAction::VirtualKey {
                vk: b'C' as u16,
                scan: 0x2E,
                extended: false,
                key_up: false,
            }]
        );
        assert_eq!(
            state.plan_key_event(WindowsKeyEventInput {
                phase: "up",
                key: "c",
                code: "KeyC",
                text: None,
                hardware_keycode: None,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(true),
                meta_key: Some(false),
            }),
            vec![WindowsKeyAction::VirtualKey {
                vk: b'C' as u16,
                scan: 0x2E,
                extended: false,
                key_up: true,
            }]
        );
        assert_eq!(state.held_modifiers.len(), 1);
        assert_eq!(
            state.plan_key_event(WindowsKeyEventInput {
                phase: "up",
                key: "Control",
                code: "ControlLeft",
                text: None,
                hardware_keycode: None,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(false),
                meta_key: Some(false),
            }),
            vec![WindowsKeyAction::VirtualKey {
                vk: 0xA2,
                scan: 0x1D,
                extended: false,
                key_up: true,
            }]
        );

        let _ = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "Alt",
            code: "AltLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(true),
            ctrl_key: Some(false),
            meta_key: Some(false),
        });
        for _ in 0..2 {
            assert_eq!(
                state.plan_key_event(WindowsKeyEventInput {
                    phase: "down",
                    key: "Tab",
                    code: "Tab",
                    text: None,
                    hardware_keycode: None,
                    shift_key: Some(false),
                    alt_key: Some(true),
                    ctrl_key: Some(false),
                    meta_key: Some(false),
                }),
                vec![WindowsKeyAction::VirtualKey {
                    vk: 0x09,
                    scan: 0x0F,
                    extended: false,
                    key_up: false,
                }]
            );
            assert_eq!(
                state.plan_key_event(WindowsKeyEventInput {
                    phase: "up",
                    key: "Tab",
                    code: "Tab",
                    text: None,
                    hardware_keycode: None,
                    shift_key: Some(false),
                    alt_key: Some(true),
                    ctrl_key: Some(false),
                    meta_key: Some(false),
                }),
                vec![WindowsKeyAction::VirtualKey {
                    vk: 0x09,
                    scan: 0x0F,
                    extended: false,
                    key_up: true,
                }]
            );
        }
        assert!(state.held_modifiers.contains(&(0xA4, 0x38, false)));
    }

    #[test]
    fn one_shot_chord_and_mixed_held_shift_synthesize_only_missing_modifiers() {
        let mut state = WindowsKeyInjectionState::default();
        let ctrl_c = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "c",
            code: "KeyC",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(true),
            meta_key: Some(false),
        });
        assert_eq!(
            ctrl_c,
            vec![
                WindowsKeyAction::VirtualKey { vk: 0xA2, scan: 0x1D, extended: false, key_up: false },
                WindowsKeyAction::SleepMs(15),
                WindowsKeyAction::VirtualKey { vk: b'C' as u16, scan: 0x2E, extended: false, key_up: false },
                WindowsKeyAction::SleepMs(25),
                WindowsKeyAction::VirtualKey { vk: b'C' as u16, scan: 0x2E, extended: false, key_up: true },
                WindowsKeyAction::SleepMs(15),
                WindowsKeyAction::VirtualKey { vk: 0xA2, scan: 0x1D, extended: false, key_up: true },
            ]
        );
        assert!(state
            .plan_key_event(WindowsKeyEventInput {
                phase: "up",
                key: "c",
                code: "KeyC",
                text: None,
                hardware_keycode: None,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(true),
                meta_key: Some(false),
            })
            .is_empty());

        let _ = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "Shift",
            code: "ShiftLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(true),
            alt_key: Some(false),
            ctrl_key: Some(false),
            meta_key: Some(false),
        });
        let chord = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "z",
            code: "KeyZ",
            text: None,
            hardware_keycode: None,
            shift_key: Some(true),
            alt_key: Some(false),
            ctrl_key: Some(true),
            meta_key: Some(false),
        });
        assert_eq!(
            chord,
            vec![
                WindowsKeyAction::VirtualKey { vk: 0xA2, scan: 0x1D, extended: false, key_up: false },
                WindowsKeyAction::SleepMs(15),
                WindowsKeyAction::VirtualKey { vk: b'Z' as u16, scan: 0x2C, extended: false, key_up: false },
                WindowsKeyAction::SleepMs(25),
                WindowsKeyAction::VirtualKey { vk: b'Z' as u16, scan: 0x2C, extended: false, key_up: true },
                WindowsKeyAction::SleepMs(15),
                WindowsKeyAction::VirtualKey { vk: 0xA2, scan: 0x1D, extended: false, key_up: true },
            ]
        );
        assert!(state.held_modifiers.contains(&(0xA0, 0x2A, false)));
    }

    #[test]
    fn reconciles_stale_modifiers_handles_release_all_and_hardware_keycode() {
        let mut state = WindowsKeyInjectionState::default();
        let _ = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "Control",
            code: "ControlLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(true),
            meta_key: Some(false),
        });
        let reconciled = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "a",
            code: "KeyA",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(false),
            meta_key: Some(false),
        });
        assert_eq!(
            reconciled,
            vec![
                WindowsKeyAction::VirtualKey { vk: 0xA2, scan: 0x1D, extended: false, key_up: true },
                WindowsKeyAction::VirtualKey { vk: b'A' as u16, scan: 0x1E, extended: false, key_up: false },
            ]
        );
        assert!(state.held_modifiers.is_empty());

        assert_eq!(
            state.plan_key_event(WindowsKeyEventInput {
                phase: "down",
                key: "w",
                code: "KeyW",
                text: None,
                hardware_keycode: Some(true),
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(false),
                meta_key: Some(false),
            }),
            vec![WindowsKeyAction::ScancodeKey {
                scan: 0x11,
                extended: false,
                key_up: false,
            }]
        );
        let _ = state.plan_key_event(WindowsKeyEventInput {
            phase: "down",
            key: "Meta",
            code: "MetaLeft",
            text: None,
            hardware_keycode: None,
            shift_key: Some(false),
            alt_key: Some(false),
            ctrl_key: Some(false),
            meta_key: Some(true),
        });
        let released = state.plan_key_event(WindowsKeyEventInput {
            phase: "up",
            key: "ReleaseAll",
            code: "ReleaseAll",
            text: None,
            hardware_keycode: None,
            shift_key: None,
            alt_key: None,
            ctrl_key: None,
            meta_key: None,
        });
        assert!(released.contains(&WindowsKeyAction::ScancodeKey {
            scan: 0x11,
            extended: false,
            key_up: true,
        }));
        assert_eq!(
            released
                .iter()
                .filter(|a| matches!(a, WindowsKeyAction::VirtualKey { vk: 0x5B, key_up: true, .. }))
                .count(),
            1
        );
        assert!(state.held_hardware_keys.is_empty());
        assert!(state.held_modifiers.is_empty());
        assert!(state.held_chord_keys.is_empty());
    }
}
