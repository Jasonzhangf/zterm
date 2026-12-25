
    use super::*;

    fn base() -> StreamIntentRecoveryFacts {
        StreamIntentRecoveryFacts {
            op: "reselect-same-app".to_string(),
            host_reachable: true,
            layout_partial_missing: false,
            connection_state: "valid".to_string(),
            recovery_state: "idle".to_string(),
            stream_health: "healthy".to_string(),
            window_match: "exact".to_string(),
        }
    }

    #[test]
    fn selects_canonical_action_and_preserves_intent() {
        let healthy = stream_recovery_chips()
            .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, base())
            .unwrap();
        assert_eq!(healthy.id, "focus-healthy-existing-stream");
        assert!(healthy.preserve_persisted_intent);

        let mut failed = base();
        failed.op = "retry".to_string();
        failed.recovery_state = "failed".to_string();
        let decision = stream_recovery_chips()
            .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, failed)
            .unwrap();
        assert_eq!(decision.action, "clear-failed-recovery-and-retry");

        let mut deleted = base();
        deleted.op = "delete-layout".to_string();
        let decision = stream_recovery_chips()
            .run(&DEFAULT_STREAM_RECOVERY_COLD_POLICY, deleted)
            .unwrap();
        assert!(!decision.preserve_persisted_intent);
        assert_eq!(decision.action, "delete-persisted-layout");
    }

