// @chip:circuit-pure
//! Cross-platform host unlock policy tables (no filesystem or process IO).
//!
//! Generalizes `windows_unlock_policy` to cover Windows and Android host tiers,
//! lock states (`unlocked | locked-afu | locked-bfu | screen-off`), unlock
//! methods (`pin | password | pattern | swipe`), cooldown, and failure circuit
//! breaker semantics.

use pipeline_runtime::operators::{logic, lut};
use serde::{Deserialize, Serialize};

pub const DEFAULT_MAX_UNLOCK_ATTEMPTS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HostLockState {
    Unlocked,
    LockedAfu,
    LockedBfu,
    ScreenOff,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HostUnlockMethod {
    Pin,
    Password,
    Pattern,
    Swipe,
}

impl HostUnlockMethod {
    pub fn parse(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase();
        let rows = [
            ("pin", HostUnlockMethod::Pin),
            ("password", HostUnlockMethod::Password),
            ("pattern", HostUnlockMethod::Pattern),
            ("swipe", HostUnlockMethod::Swipe),
        ];
        lut::map_key_or(&rows, &key.as_str(), HostUnlockMethod::Password)
            .ok()
            .filter(|_| rows.iter().any(|(k, _)| *k == key.as_str()))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HostUnlockPlatform {
    Windows,
    AndroidStandard,
    AndroidShizukuAdb,
    AndroidRoot,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HostUnlockDecision {
    Attempt,
    AlreadyUnlocked,
    DenyCircuitBroken,
    DenyCooldown,
    DenyUnsupported,
    DenyBfu,
    DenyMissingCredential,
}

#[derive(Debug, Clone, Copy)]
pub struct HostUnlockMethodRule {
    pub platform: HostUnlockPlatform,
    pub method: HostUnlockMethod,
    pub supported: bool,
    pub requires_credential: bool,
}

// @table:decisions id=daemon_lite.host_unlock_method_rules object=HostUnlockPolicy module=daemon_lite
pub const HOST_UNLOCK_METHOD_RULES: &[HostUnlockMethodRule] = &[
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::Windows,
        method: HostUnlockMethod::Password,
        supported: true,
        requires_credential: true,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidRoot,
        method: HostUnlockMethod::Pin,
        supported: true,
        requires_credential: true,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidRoot,
        method: HostUnlockMethod::Password,
        supported: true,
        requires_credential: true,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidRoot,
        method: HostUnlockMethod::Pattern,
        supported: true,
        requires_credential: true,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidRoot,
        method: HostUnlockMethod::Swipe,
        supported: true,
        requires_credential: false,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidShizukuAdb,
        method: HostUnlockMethod::Pin,
        supported: true,
        requires_credential: true,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidShizukuAdb,
        method: HostUnlockMethod::Password,
        supported: true,
        requires_credential: true,
    },
    HostUnlockMethodRule {
        platform: HostUnlockPlatform::AndroidShizukuAdb,
        method: HostUnlockMethod::Swipe,
        supported: true,
        requires_credential: false,
    },
];

// @table:decisions id=daemon_lite.host_unlock_wake_rules object=HostUnlockPolicy module=daemon_lite
pub const HOST_UNLOCK_WAKE_RULES: &[(HostUnlockPlatform, bool)] = &[
    (HostUnlockPlatform::Windows, true),
    (HostUnlockPlatform::AndroidStandard, true),
    (HostUnlockPlatform::AndroidShizukuAdb, true),
    (HostUnlockPlatform::AndroidRoot, true),
    (HostUnlockPlatform::Other, false),
];

#[derive(Debug, Clone, Copy)]
pub struct HostUnlockDecisionRule {
    pub lock_state: Option<HostLockState>,
    pub circuit_broken_effective: Option<bool>,
    pub in_cooldown: Option<bool>,
    pub wake_screen_only: Option<bool>,
    pub wake_supported: Option<bool>,
    pub method_supported: Option<bool>,
    pub credential_available: Option<bool>,
    pub decision: HostUnlockDecision,
}

// @table:decisions id=daemon_lite.host_unlock_decision_rules object=HostUnlockPolicy module=daemon_lite
pub const HOST_UNLOCK_DECISION_RULES: &[HostUnlockDecisionRule] = &[
    HostUnlockDecisionRule {
        lock_state: Some(HostLockState::Unlocked),
        circuit_broken_effective: None,
        in_cooldown: None,
        wake_screen_only: None,
        wake_supported: None,
        method_supported: None,
        credential_available: None,
        decision: HostUnlockDecision::AlreadyUnlocked,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(true),
        in_cooldown: None,
        wake_screen_only: None,
        wake_supported: None,
        method_supported: None,
        credential_available: None,
        decision: HostUnlockDecision::DenyCircuitBroken,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(false),
        in_cooldown: Some(true),
        wake_screen_only: None,
        wake_supported: None,
        method_supported: None,
        credential_available: None,
        decision: HostUnlockDecision::DenyCooldown,
    },
    HostUnlockDecisionRule {
        lock_state: Some(HostLockState::LockedBfu),
        circuit_broken_effective: Some(false),
        in_cooldown: Some(false),
        wake_screen_only: None,
        wake_supported: None,
        method_supported: None,
        credential_available: None,
        decision: HostUnlockDecision::DenyBfu,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(false),
        in_cooldown: Some(false),
        wake_screen_only: Some(true),
        wake_supported: Some(true),
        method_supported: None,
        credential_available: None,
        decision: HostUnlockDecision::Attempt,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(false),
        in_cooldown: Some(false),
        wake_screen_only: Some(true),
        wake_supported: Some(false),
        method_supported: None,
        credential_available: None,
        decision: HostUnlockDecision::DenyUnsupported,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(false),
        in_cooldown: Some(false),
        wake_screen_only: Some(false),
        wake_supported: None,
        method_supported: Some(false),
        credential_available: None,
        decision: HostUnlockDecision::DenyUnsupported,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(false),
        in_cooldown: Some(false),
        wake_screen_only: Some(false),
        wake_supported: None,
        method_supported: Some(true),
        credential_available: Some(false),
        decision: HostUnlockDecision::DenyMissingCredential,
    },
    HostUnlockDecisionRule {
        lock_state: None,
        circuit_broken_effective: Some(false),
        in_cooldown: Some(false),
        wake_screen_only: Some(false),
        wake_supported: None,
        method_supported: Some(true),
        credential_available: Some(true),
        decision: HostUnlockDecision::Attempt,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct HostUnlockPolicyTable {
    pub method_rules: &'static [HostUnlockMethodRule],
    pub wake_rules: &'static [(HostUnlockPlatform, bool)],
    pub decision_rules: &'static [HostUnlockDecisionRule],
    pub default_max_attempts: u32,
}

pub const DEFAULT_HOST_UNLOCK_POLICY_TABLE: HostUnlockPolicyTable = HostUnlockPolicyTable {
    method_rules: HOST_UNLOCK_METHOD_RULES,
    wake_rules: HOST_UNLOCK_WAKE_RULES,
    decision_rules: HOST_UNLOCK_DECISION_RULES,
    default_max_attempts: DEFAULT_MAX_UNLOCK_ATTEMPTS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostUnlockFacts {
    pub platform: HostUnlockPlatform,
    pub lock_state: HostLockState,
    pub unlock_method: HostUnlockMethod,
    pub has_saved_credential: bool,
    pub has_inline_credential: bool,
    pub wake_screen_only: bool,
    pub consecutive_failures: u32,
    pub max_attempts: u32,
    pub circuit_broken: bool,
    pub in_cooldown: bool,
}

pub fn decide_host_unlock_with_table(
    table: &HostUnlockPolicyTable,
    facts: HostUnlockFacts,
) -> HostUnlockDecision {
    let method_row = table_engine::find_rule(table.method_rules, |r| {
        logic::and(r.platform == facts.platform, r.method == facts.unlock_method)
    })
    .ok()
    .flatten();
    let method_supported = method_row.is_some_and(|r| r.supported);
    let requires_credential = method_row.is_some_and(|r| r.requires_credential);
    let credential_available = logic::or(
        !requires_credential,
        logic::or(facts.has_inline_credential, facts.has_saved_credential),
    );
    let wake_supported = table_engine::find_rule(table.wake_rules, |(p, _)| *p == facts.platform)
        .ok()
        .flatten()
        .is_some_and(|(_, supported)| *supported);
    let effective_max = [facts.max_attempts, table.default_max_attempts]
        [usize::from(facts.max_attempts == 0)];
    let threshold_hit = logic::and(effective_max > 0, facts.consecutive_failures >= effective_max);
    let circuit_broken_effective = logic::or(facts.circuit_broken, threshold_hit);

    table_engine::decide(
        table.decision_rules,
        table_engine::Mode::Ordered,
        |r| {
            r.lock_state.is_none_or(|s| s == facts.lock_state)
                && r.circuit_broken_effective
                    .is_none_or(|v| v == circuit_broken_effective)
                && r.in_cooldown.is_none_or(|v| v == facts.in_cooldown)
                && r.wake_screen_only
                    .is_none_or(|v| v == facts.wake_screen_only)
                && r.wake_supported.is_none_or(|v| v == wake_supported)
                && r.method_supported.is_none_or(|v| v == method_supported)
                && r.credential_available
                    .is_none_or(|v| v == credential_available)
        },
        |r| Ok(r.decision),
    )
    .ok()
    .and_then(|plan| plan.into_iter().next())
    .unwrap_or(HostUnlockDecision::DenyUnsupported)
}

pub fn decide_host_unlock(facts: HostUnlockFacts) -> HostUnlockDecision {
    decide_host_unlock_with_table(&DEFAULT_HOST_UNLOCK_POLICY_TABLE, facts)
}

/// Update `(consecutive_failures, circuit_broken)` after an unlock attempt.
pub fn next_unlock_failure_state(
    consecutive_failures: u32,
    max_attempts: u32,
    succeeded: bool,
) -> (u32, bool) {
    let next_failures = [consecutive_failures.saturating_add(1), 0][usize::from(succeeded)];
    let tripped = logic::all(&[!succeeded, max_attempts > 0, next_failures >= max_attempts]);
    (next_failures, tripped)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_facts() -> HostUnlockFacts {
        HostUnlockFacts {
            platform: HostUnlockPlatform::AndroidRoot,
            lock_state: HostLockState::LockedAfu,
            unlock_method: HostUnlockMethod::Pin,
            has_saved_credential: false,
            has_inline_credential: true,
            wake_screen_only: false,
            consecutive_failures: 0,
            max_attempts: 3,
            circuit_broken: false,
            in_cooldown: false,
        }
    }

    #[test]
    fn enforces_lock_state_circuit_breaker_cooldown_and_platform_methods() {
        assert_eq!(decide_host_unlock(base_facts()), HostUnlockDecision::Attempt);

        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                lock_state: HostLockState::Unlocked,
                ..base_facts()
            }),
            HostUnlockDecision::AlreadyUnlocked
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                lock_state: HostLockState::LockedBfu,
                ..base_facts()
            }),
            HostUnlockDecision::DenyBfu
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                consecutive_failures: 3,
                ..base_facts()
            }),
            HostUnlockDecision::DenyCircuitBroken
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                circuit_broken: true,
                consecutive_failures: 0,
                ..base_facts()
            }),
            HostUnlockDecision::DenyCircuitBroken
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                in_cooldown: true,
                ..base_facts()
            }),
            HostUnlockDecision::DenyCooldown
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                platform: HostUnlockPlatform::AndroidStandard,
                unlock_method: HostUnlockMethod::Pin,
                ..base_facts()
            }),
            HostUnlockDecision::DenyUnsupported
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                platform: HostUnlockPlatform::AndroidStandard,
                lock_state: HostLockState::ScreenOff,
                wake_screen_only: true,
                ..base_facts()
            }),
            HostUnlockDecision::Attempt
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                unlock_method: HostUnlockMethod::Swipe,
                has_inline_credential: false,
                has_saved_credential: false,
                ..base_facts()
            }),
            HostUnlockDecision::Attempt
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                unlock_method: HostUnlockMethod::Pattern,
                has_inline_credential: false,
                has_saved_credential: false,
                ..base_facts()
            }),
            HostUnlockDecision::DenyMissingCredential
        );
        assert_eq!(
            decide_host_unlock(HostUnlockFacts {
                platform: HostUnlockPlatform::AndroidShizukuAdb,
                unlock_method: HostUnlockMethod::Pattern,
                ..base_facts()
            }),
            HostUnlockDecision::DenyUnsupported
        );
        assert_eq!(next_unlock_failure_state(0, 3, false), (1, false));
        assert_eq!(next_unlock_failure_state(2, 3, false), (3, true));
        assert_eq!(next_unlock_failure_state(2, 3, true), (0, false));
    }

    #[test]
    fn table_swap_flips_bfu_and_pattern_support_decisions() {
        const SWAPPED_METHODS: &[HostUnlockMethodRule] = &[HostUnlockMethodRule {
            platform: HostUnlockPlatform::AndroidShizukuAdb,
            method: HostUnlockMethod::Pattern,
            supported: true,
            requires_credential: true,
        }];
        const SWAPPED_DECISIONS: &[HostUnlockDecisionRule] = &[HostUnlockDecisionRule {
            lock_state: Some(HostLockState::LockedBfu),
            circuit_broken_effective: Some(false),
            in_cooldown: Some(false),
            wake_screen_only: None,
            wake_supported: None,
            method_supported: None,
            credential_available: None,
            decision: HostUnlockDecision::Attempt,
        }];
        let swapped = HostUnlockPolicyTable {
            method_rules: SWAPPED_METHODS,
            wake_rules: HOST_UNLOCK_WAKE_RULES,
            decision_rules: SWAPPED_DECISIONS,
            default_max_attempts: 2,
        };
        let bfu_facts = HostUnlockFacts {
            platform: HostUnlockPlatform::AndroidShizukuAdb,
            lock_state: HostLockState::LockedBfu,
            unlock_method: HostUnlockMethod::Pattern,
            ..base_facts()
        };
        assert_eq!(decide_host_unlock(bfu_facts), HostUnlockDecision::DenyBfu);
        assert_eq!(
            decide_host_unlock_with_table(&swapped, bfu_facts),
            HostUnlockDecision::Attempt
        );
    }
}
