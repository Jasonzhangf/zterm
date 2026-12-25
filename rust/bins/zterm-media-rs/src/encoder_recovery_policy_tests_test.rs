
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

