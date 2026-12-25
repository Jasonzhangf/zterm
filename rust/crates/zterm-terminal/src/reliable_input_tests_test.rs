
    use super::*;

    fn cli_table() -> Vec<CliNoReplayRow> {
        vec![
            CliNoReplayRow { event_kind: "ack".into(), ack_accepted: Some(true), decision_kind: "accept".into(), failure_stage: None },
            CliNoReplayRow { event_kind: "ack".into(), ack_accepted: Some(false), decision_kind: "stop-uncertain".into(), failure_stage: Some("nack".into()) },
            CliNoReplayRow { event_kind: "timeout".into(), ack_accepted: None, decision_kind: "stop-uncertain".into(), failure_stage: Some("timeout".into()) },
        ]
    }

    #[test]
    fn cli_no_replay_matches_ack_and_timeout_rows() {
        let run = |event_kind: &str, ack_accepted: bool| {
            cli_no_replay_policy_chips()
                .run(
                    &DEFAULT_RELIABLE_INPUT_COLD_POLICY,
                    CliNoReplayRequest {
                        table: cli_table(),
                        input: CliNoReplayInput {
                            event_kind: event_kind.into(),
                            ack_accepted,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run("ack", true).decision_kind, "accept");
        let refused = run("ack", false);
        assert_eq!(refused.decision_kind, "stop-uncertain");
        assert_eq!(refused.failure_stage.as_deref(), Some("nack"));
        assert_eq!(run("timeout", true).failure_stage.as_deref(), Some("timeout"));
    }

    #[test]
    fn ack_admission_and_pump_gate_classify_facts() {
        let ack = ack_admission_chips()
            .run(
                &DEFAULT_RELIABLE_INPUT_COLD_POLICY,
                AckAdmissionRequest {
                    table: vec![
                        AckAdmissionRow { has_string_seq: true, sent_item_found: Some(true), context_matched: Some(true), protocol_envelope_valid: Some(true), accepted_bytes_mismatch: Some(true), ack_action: "apply-bytes-mismatch".into(), fixed_reason: Some("bytes-mismatch".into()) },
                    ],
                    input: AckAdmissionInput {
                        has_string_seq: true,
                        sent_item_found: true,
                        context_matched: true,
                        payload_version_is_v1: true,
                        payload_accepted_is_boolean: true,
                        payload_bytes_is_non_negative_safe_int: true,
                        payload_accepted: true,
                        payload_bytes: 3.0,
                        sent_item_bytes: 2.0,
                    },
                },
            )
            .unwrap();
        assert_eq!(ack.ack_action, "apply-bytes-mismatch");
        let gate = pump_transport_gate_chips()
            .run(
                &DEFAULT_RELIABLE_INPUT_COLD_POLICY,
                PumpTransportGateRequest {
                    table: vec![PumpTransportGateRow {
                        queue_closed: false,
                        has_active_items: Some(true),
                        transport_closed: Some(false),
                        transport_ready_and_available: Some(true),
                        transport_backpressured: Some(true),
                        entry_action: "check-generation-then-gate".into(),
                        post_gen_action: "wait-backpressure".into(),
                    }],
                    input: PumpTransportGateInput {
                        queue_closed: false,
                        active_item_count: 2.0,
                        transport_closed: false,
                        transport_available: true,
                        transport_ready: true,
                        transport_backpressured: true,
                    },
                },
            )
            .unwrap();
        assert_eq!(gate.post_gen_action, "wait-backpressure");
    }

