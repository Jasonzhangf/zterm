// @chip:circuit-pure
//! Pure policy circuit for runtime hardware-encoder self-healing when
//! `ScreenCaptureKit` stops asynchronously or a VTCompressionSession wedges.

use pipeline_runtime::operators::{cmp, logic, mux};

pub const ENCODER_RECOVERY_WINDOW_MS: u64 = 60_000;
pub const ENCODER_RECOVERY_COOLDOWN_MS: u64 = 1_500;
pub const ENCODER_RECOVERY_MAX_ATTEMPTS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderRecoveryAction {
    Noop,
    DeferCooldown,
    RebuildAndSwapInPlace,
    AbortAndNotifyError,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderRecoveryInput {
    pub has_active_subscribers: bool,
    pub source_stopped: bool,
    pub encoder_wedged: bool,
    pub recovery_in_flight: bool,
    pub attempts_in_window: u32,
    pub ms_since_last_attempt: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncoderRecoveryGuard {
    NoActiveSubscribers,
    RecoveryInFlight,
    EncoderHealthy,
    AttemptsExhausted,
    CooldownActive,
    NeedsRecovery,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EncoderRecoveryRule {
    pub id: &'static str,
    pub guard: EncoderRecoveryGuard,
    pub threshold_u64: u64,
    pub action: EncoderRecoveryAction,
}

// Ordered: first matching row wins.
// @table:decisions object=EncoderRuntimeRecoveryPolicy module=zterm_media_rs::encoder_recovery_policy
pub const ENCODER_RECOVERY_POLICY_RULES: &[EncoderRecoveryRule] = &[
    EncoderRecoveryRule {
        id: "noop-without-subscribers",
        guard: EncoderRecoveryGuard::NoActiveSubscribers,
        threshold_u64: 0,
        action: EncoderRecoveryAction::Noop,
    },
    EncoderRecoveryRule {
        id: "noop-while-in-flight",
        guard: EncoderRecoveryGuard::RecoveryInFlight,
        threshold_u64: 0,
        action: EncoderRecoveryAction::Noop,
    },
    EncoderRecoveryRule {
        id: "noop-when-healthy",
        guard: EncoderRecoveryGuard::EncoderHealthy,
        threshold_u64: 0,
        action: EncoderRecoveryAction::Noop,
    },
    EncoderRecoveryRule {
        id: "abort-after-3-attempts",
        guard: EncoderRecoveryGuard::AttemptsExhausted,
        threshold_u64: ENCODER_RECOVERY_MAX_ATTEMPTS as u64,
        action: EncoderRecoveryAction::AbortAndNotifyError,
    },
    EncoderRecoveryRule {
        id: "defer-within-cooldown",
        guard: EncoderRecoveryGuard::CooldownActive,
        threshold_u64: ENCODER_RECOVERY_COOLDOWN_MS,
        action: EncoderRecoveryAction::DeferCooldown,
    },
    EncoderRecoveryRule {
        id: "rebuild-and-swap-in-place",
        guard: EncoderRecoveryGuard::NeedsRecovery,
        threshold_u64: 0,
        action: EncoderRecoveryAction::RebuildAndSwapInPlace,
    },
];

fn guard_matches(rule: &EncoderRecoveryRule, input: EncoderRecoveryInput) -> bool {
    let unhealthy = logic::or(input.source_stopped, input.encoder_wedged);
    let has_prev_attempt = cmp::ge(input.attempts_in_window, 1u32);
    let is_no_subs = cmp::eq(rule.guard as u8, EncoderRecoveryGuard::NoActiveSubscribers as u8);
    let is_in_flight = cmp::eq(rule.guard as u8, EncoderRecoveryGuard::RecoveryInFlight as u8);
    let is_healthy = cmp::eq(rule.guard as u8, EncoderRecoveryGuard::EncoderHealthy as u8);
    let is_exhausted = cmp::eq(rule.guard as u8, EncoderRecoveryGuard::AttemptsExhausted as u8);
    let is_cooldown = cmp::eq(rule.guard as u8, EncoderRecoveryGuard::CooldownActive as u8);
    let is_needs = cmp::eq(rule.guard as u8, EncoderRecoveryGuard::NeedsRecovery as u8);

    let m_no_subs = logic::and(is_no_subs, !input.has_active_subscribers);
    let m_in_flight = logic::and(is_in_flight, input.recovery_in_flight);
    let m_healthy = logic::and(is_healthy, !unhealthy);
    let m_exhausted = logic::and(
        is_exhausted,
        cmp::ge(input.attempts_in_window as u64, rule.threshold_u64),
    );
    let m_cooldown = logic::and(
        is_cooldown,
        logic::and(has_prev_attempt, cmp::lt(input.ms_since_last_attempt, rule.threshold_u64)),
    );
    let m_needs = logic::and(is_needs, unhealthy);

    logic::or(
        logic::or(logic::or(m_no_subs, m_in_flight), m_healthy),
        logic::or(logic::or(m_exhausted, m_cooldown), m_needs),
    )
}

pub fn decide_encoder_recovery_with_rules(
    input: EncoderRecoveryInput,
    rules: &[EncoderRecoveryRule],
) -> EncoderRecoveryAction {
    rules
        .iter()
        .find(|rule| guard_matches(rule, input))
        .map(|rule| rule.action)
        .unwrap_or(EncoderRecoveryAction::Noop)
}

pub fn decide_encoder_recovery(input: EncoderRecoveryInput) -> EncoderRecoveryAction {
    decide_encoder_recovery_with_rules(input, ENCODER_RECOVERY_POLICY_RULES)
}

pub fn next_attempts_in_window(
    prev_attempts: u32,
    last_attempt_ms: u64,
    now_ms: u64,
    window_ms: u64,
) -> u32 {
    let expired = cmp::ge(now_ms.saturating_sub(last_attempt_ms), window_ms);
    mux::mux2(expired, 0u32, prev_attempts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_input() -> EncoderRecoveryInput {
        EncoderRecoveryInput {
            has_active_subscribers: true,
            source_stopped: true,
            encoder_wedged: false,
            recovery_in_flight: false,
            attempts_in_window: 0,
            ms_since_last_attempt: 10_000,
        }
    }

    #[test]
    fn default_table_covers_all_recovery_decisions() {
        assert_eq!(
            decide_encoder_recovery(EncoderRecoveryInput {
                has_active_subscribers: false,
                ..base_input()
            }),
            EncoderRecoveryAction::Noop
        );
        assert_eq!(
            decide_encoder_recovery(EncoderRecoveryInput {
                recovery_in_flight: true,
                ..base_input()
            }),
            EncoderRecoveryAction::Noop
        );
        assert_eq!(
            decide_encoder_recovery(EncoderRecoveryInput {
                source_stopped: false,
                encoder_wedged: false,
                ..base_input()
            }),
            EncoderRecoveryAction::Noop
        );
        assert_eq!(
            decide_encoder_recovery(EncoderRecoveryInput {
                attempts_in_window: 3,
                ..base_input()
            }),
            EncoderRecoveryAction::AbortAndNotifyError
        );
        assert_eq!(
            decide_encoder_recovery(EncoderRecoveryInput {
                attempts_in_window: 1,
                ms_since_last_attempt: 500,
                ..base_input()
            }),
            EncoderRecoveryAction::DeferCooldown
        );
        assert_eq!(
            decide_encoder_recovery(base_input()),
            EncoderRecoveryAction::RebuildAndSwapInPlace
        );
        assert_eq!(
            decide_encoder_recovery(EncoderRecoveryInput {
                source_stopped: false,
                encoder_wedged: true,
                attempts_in_window: 2,
                ms_since_last_attempt: 2_000,
                ..base_input()
            }),
            EncoderRecoveryAction::RebuildAndSwapInPlace
        );
    }

    #[test]
    fn cold_table_swap_changes_max_attempts_and_cooldown() {
        let custom = &[
            EncoderRecoveryRule {
                id: "custom-abort-at-1",
                guard: EncoderRecoveryGuard::AttemptsExhausted,
                threshold_u64: 1,
                action: EncoderRecoveryAction::AbortAndNotifyError,
            },
            EncoderRecoveryRule {
                id: "custom-cooldown-5000",
                guard: EncoderRecoveryGuard::CooldownActive,
                threshold_u64: 5_000,
                action: EncoderRecoveryAction::DeferCooldown,
            },
            EncoderRecoveryRule {
                id: "custom-rebuild",
                guard: EncoderRecoveryGuard::NeedsRecovery,
                threshold_u64: 0,
                action: EncoderRecoveryAction::RebuildAndSwapInPlace,
            },
        ];
        assert_eq!(
            decide_encoder_recovery_with_rules(
                EncoderRecoveryInput {
                    attempts_in_window: 1,
                    ms_since_last_attempt: 10_000,
                    ..base_input()
                },
                custom
            ),
            EncoderRecoveryAction::AbortAndNotifyError
        );
        assert_eq!(
            next_attempts_in_window(2, 1_000, 62_000, ENCODER_RECOVERY_WINDOW_MS),
            0
        );
        assert_eq!(
            next_attempts_in_window(2, 10_000, 40_000, ENCODER_RECOVERY_WINDOW_MS),
            2
        );
    }
}
