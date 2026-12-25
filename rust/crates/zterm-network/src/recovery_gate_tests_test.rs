
    use super::*;

    fn reconnect_specs() -> Vec<TransitionSpecRow> {
        vec![
            TransitionSpecRow { from: vec!["connected".into()], on: vec!["transport-lost".into()], to: Some("reconnecting".into()), reduce: Some("reset".into()), refuse: None },
            TransitionSpecRow { from: vec!["reconnecting".into()], on: vec!["reconnect-failed".into()], to: Some("reconnecting".into()), reduce: Some("increment".into()), refuse: None },
            TransitionSpecRow { from: vec!["reconnecting".into()], on: vec!["transport-restored".into()], to: Some("connected".into()), reduce: Some("reset".into()), refuse: None },
            TransitionSpecRow { from: vec!["connected".into()], on: vec!["reconnect-failed".into(), "transport-restored".into()], to: None, reduce: None, refuse: Some("no reconnect in progress".into()) },
            TransitionSpecRow { from: vec!["reconnecting".into()], on: vec!["transport-lost".into()], to: None, reduce: None, refuse: Some("reconnect already in progress".into()) },
        ]
    }

    fn reconnect_backoff() -> Vec<BackoffRow> {
        vec![
            BackoffRow { min_attempt: 0, max_attempt: Some(5), action: "retry".into(), base_delay_ms: 500.0, multiplier: 2.0, max_delay_ms: 15_000.0 },
            BackoffRow { min_attempt: 6, max_attempt: None, action: "give-up".into(), base_delay_ms: 0.0, multiplier: 1.0, max_delay_ms: 0.0 },
        ]
    }

    fn keyframe_specs() -> Vec<TransitionSpecRow> {
        vec![
            TransitionSpecRow { from: vec!["streaming".into()], on: vec!["frame-gap".into()], to: Some("awaiting-keyframe".into()), reduce: Some("reset".into()), refuse: None },
            TransitionSpecRow { from: vec!["awaiting-keyframe".into()], on: vec!["recovery-timeout".into()], to: Some("awaiting-keyframe".into()), reduce: Some("increment".into()), refuse: None },
            TransitionSpecRow { from: vec!["awaiting-keyframe".into()], on: vec!["keyframe-received".into()], to: Some("streaming".into()), reduce: Some("reset".into()), refuse: None },
            TransitionSpecRow { from: vec!["streaming".into()], on: vec!["recovery-timeout".into(), "keyframe-received".into()], to: None, reduce: None, refuse: Some("no keyframe recovery in progress".into()) },
            TransitionSpecRow { from: vec!["awaiting-keyframe".into()], on: vec!["frame-gap".into()], to: None, reduce: None, refuse: Some("keyframe recovery already in progress".into()) },
        ]
    }

    #[test]
    fn reconnect_gate_walks_backoff_and_reports_refusals() {
        let run = |memory: RecoveryMemory, event_type: &str| -> ReconnectGateOutcome {
            recovery_reconnect_gate_chips()
                .run(
                    &DEFAULT_RECOVERY_GATE_COLD_POLICY,
                    ReconnectGateRequest {
                        transition_specs: reconnect_specs(),
                        backoff: reconnect_backoff(),
                        input: RecoveryHotInput {
                            memory,
                            event: RecoveryEvent { event_type: event_type.into() },
                        },
                    },
                )
                .unwrap()
        };
        let first = run(RecoveryMemory { state: "reconnecting".into(), attempt: 0 }, "reconnect-failed");
        assert!(first.matched);
        assert_eq!(first.action, "retry");
        assert_eq!(first.delay_ms, 1_000);
        assert_eq!(first.memory.attempt, 1);
        let refused = run(RecoveryMemory { state: "connected".into(), attempt: 0 }, "transport-restored");
        assert!(!refused.matched);
        assert_eq!(refused.refused_reason.as_deref(), Some("no reconnect in progress"));
    }

    #[test]
    fn keyframe_recovery_requests_then_escalates_or_refuses() {
        let run = |memory: RecoveryMemory, event_type: &str| -> KeyframeRecoveryOutcome {
            recovery_keyframe_chips()
                .run(
                    &DEFAULT_RECOVERY_GATE_COLD_POLICY,
                    KeyframeRecoveryRequest {
                        transition_specs: keyframe_specs(),
                        backoff: vec![
                            BackoffRow { min_attempt: 0, max_attempt: Some(2), action: "retry".into(), base_delay_ms: 250.0, multiplier: 2.0, max_delay_ms: 2_000.0 },
                            BackoffRow { min_attempt: 3, max_attempt: None, action: "give-up".into(), base_delay_ms: 0.0, multiplier: 1.0, max_delay_ms: 0.0 },
                        ],
                        commands: vec![
                            KeyframeCommandRow { state: None, action: "give-up".into(), command: "reconnect-stream".into() },
                            KeyframeCommandRow { state: Some("awaiting-keyframe".into()), action: "retry".into(), command: "request-keyframe".into() },
                            KeyframeCommandRow { state: Some("streaming".into()), action: "retry".into(), command: "none".into() },
                        ],
                        input: RecoveryHotInput {
                            memory,
                            event: RecoveryEvent { event_type: event_type.into() },
                        },
                    },
                )
                .unwrap()
        };
        let gap = run(RecoveryMemory { state: "streaming".into(), attempt: 0 }, "frame-gap");
        assert_eq!(gap.command, "request-keyframe");
        assert_eq!(gap.delay_ms, 250);
        let escalated = run(RecoveryMemory { state: "awaiting-keyframe".into(), attempt: 2 }, "recovery-timeout");
        assert_eq!(escalated.command, "reconnect-stream");
        let refused = run(RecoveryMemory { state: "streaming".into(), attempt: 0 }, "keyframe-received");
        assert_eq!(refused.refused_reason.as_deref(), Some("no keyframe recovery in progress"));
        assert_eq!(refused.command, "none");
    }

