
    use super::*;

    fn counters() -> ReceiverRawCounters {
        ReceiverRawCounters {
            bytes_received: None,
            bytes_sent: None,
            packets_received: None,
            packets_lost: None,
            frames_received: None,
            frames_decoded: None,
            frames_dropped: None,
            freeze_count: None,
            pli_count: None,
            jitter_buffer_delay: None,
            jitter_buffer_emitted_count: None,
        }
    }

    #[test]
    fn stats_fold_matches_bitrate_loss_jitter_and_clamps() {
        let previous = ReceiverStatsBaseline {
            sampled_at_ms: 1_000.0,
            counters: ReceiverRawCounters {
                bytes_received: Some(1_000.0),
                packets_received: Some(100.0),
                packets_lost: Some(0.0),
                frames_decoded: Some(50.0),
                jitter_buffer_delay: Some(1.0),
                jitter_buffer_emitted_count: Some(100.0),
                pli_count: Some(2.0),
                ..counters()
            },
        };
        let current = ReceiverRawCounters {
            bytes_received: Some(251_000.0),
            packets_received: Some(190.0),
            packets_lost: Some(10.0),
            frames_decoded: Some(40.0),
            jitter_buffer_delay: Some(3.0),
            jitter_buffer_emitted_count: Some(200.0),
            pli_count: Some(1.0),
            ..counters()
        };
        let deltas = fold_receiver_stats_deltas(Some(&previous), &current, 3_000.0);
        assert_eq!(deltas.received_bitrate_bps, Some(1_000_000.0));
        assert!((deltas.packet_loss_ratio.unwrap() - 0.1).abs() < 1e-9);
        assert!((deltas.jitter_buffer_delay_ms.unwrap() - 20.0).abs() < 1e-9);
        assert_eq!(deltas.frames_decoded_delta, None);
        assert_eq!(deltas.pli_delta, Some(0.0));
        assert_eq!(fold_receiver_stats_deltas(None, &current, 1.0).received_bitrate_bps, None);
    }

    #[test]
    fn peer_lifecycle_transitions_health_to_grace_and_lost() {
        let health = vec![
            ReceiverPeerHealthRow { id: "dead".into(), any_dead: Some(true), any_disconnected: None, any_connected: None, health: "dead".into() },
            ReceiverPeerHealthRow { id: "disconnected".into(), any_dead: Some(false), any_disconnected: Some(true), any_connected: None, health: "disconnected".into() },
            ReceiverPeerHealthRow { id: "healthy".into(), any_dead: Some(false), any_disconnected: Some(false), any_connected: Some(true), health: "healthy".into() },
        ];
        let transitions = vec![
            ReceiverPeerTransitionRow { from: vec!["healthy".into()], on: vec!["PEER_STATE".into()], guard: vec!["disconnected".into()], to: "grace".into(), actions: vec!["arm-grace".into()] },
            ReceiverPeerTransitionRow { from: vec!["grace".into()], on: vec!["GRACE_EXPIRED".into()], guard: vec!["disconnected".into()], to: "lost".into(), actions: vec!["declare-lost".into()] },
        ];
        let first = receiver_peer_lifecycle_chips()
            .run(
                &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                ReceiverPeerLifecycleRequest {
                    health: health.clone(),
                    transitions: transitions.clone(),
                    input: ReceiverPeerLifecycleInput {
                        memory: ReceiverPeerLifecycleMemory { state: "healthy".into() },
                        trigger: "PEER_STATE".into(),
                        connection_state: Some("disconnected".into()),
                        ice_connection_state: Some("connected".into()),
                    },
                },
            )
            .unwrap();
        assert_eq!(first.memory.state, "grace");
        assert_eq!(first.actions, vec!["arm-grace".to_string()]);
        let lost = receiver_peer_lifecycle_chips()
            .run(
                &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                ReceiverPeerLifecycleRequest {
                    health,
                    transitions,
                    input: ReceiverPeerLifecycleInput {
                        memory: ReceiverPeerLifecycleMemory { state: "grace".into() },
                        trigger: "GRACE_EXPIRED".into(),
                        connection_state: Some("disconnected".into()),
                        ice_connection_state: Some("connected".into()),
                    },
                },
            )
            .unwrap();
        assert_eq!(lost.memory.state, "lost");
    }

    fn default_stall_table() -> Vec<ReceiverDecodeStallPolicyRow> {
        vec![
            ReceiverDecodeStallPolicyRow { id: "progress".into(), evidence: "decode-progress".into(), already_escalated: None, min_stalled_ticks: 0, min_stall_duration_ms: 0.0, action: "reset".into(), media_stalled: false },
            ReceiverDecodeStallPolicyRow { id: "idle".into(), evidence: "decode-idle".into(), already_escalated: None, min_stalled_ticks: 0, min_stall_duration_ms: 0.0, action: "reset".into(), media_stalled: false },
            ReceiverDecodeStallPolicyRow { id: "inp-after-esc".into(), evidence: "input-no-frame".into(), already_escalated: Some(true), min_stalled_ticks: 1, min_stall_duration_ms: 0.0, action: "observe".into(), media_stalled: true },
            ReceiverDecodeStallPolicyRow { id: "inp-esc".into(), evidence: "input-no-frame".into(), already_escalated: Some(false), min_stalled_ticks: 5, min_stall_duration_ms: 8_000.0, action: "escalate".into(), media_stalled: true },
            ReceiverDecodeStallPolicyRow { id: "inp-kf".into(), evidence: "input-no-frame".into(), already_escalated: Some(false), min_stalled_ticks: 2, min_stall_duration_ms: 2_500.0, action: "request-keyframe".into(), media_stalled: true },
            ReceiverDecodeStallPolicyRow { id: "inp-obs".into(), evidence: "input-no-frame".into(), already_escalated: Some(false), min_stalled_ticks: 1, min_stall_duration_ms: 0.0, action: "observe".into(), media_stalled: false },
        ]
    }

    #[test]
    fn post_input_no_frame_escalates_and_static_idle_stays_healthy() {
        let table = default_stall_table();
        let chips = receiver_stats_recovery_chips();

        // Initial progress at t=1000
        let s0 = chips
            .run(
                &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                ReceiverStatsRecoveryRequest {
                    table: table.clone(),
                    input: ReceiverStatsTickInput {
                        memory: initial_decode_stall_memory(),
                        previous: Some(ReceiverStatsBaseline {
                            sampled_at_ms: 0.0,
                            counters: ReceiverRawCounters { frames_decoded: Some(1.0), ..counters() },
                        }),
                        counters: ReceiverRawCounters { frames_decoded: Some(5.0), ..counters() },
                        now_ms: 1_000.0,
                        armed: true,
                        track_ended: false,
                        last_input_at_ms: None,
                    },
                },
            )
            .unwrap();
        assert_eq!(s0.action, "reset");
        assert_eq!(s0.memory.last_decode_progress_at_ms, Some(1_000.0));

        // Static idle without input stays healthy
        let idle = chips
            .run(
                &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                ReceiverStatsRecoveryRequest {
                    table: table.clone(),
                    input: ReceiverStatsTickInput {
                        memory: s0.memory.clone(),
                        previous: Some(s0.baseline.clone()),
                        counters: ReceiverRawCounters { frames_decoded: Some(5.0), ..counters() },
                        now_ms: 3_000.0,
                        armed: true,
                        track_ended: false,
                        last_input_at_ms: None,
                    },
                },
            )
            .unwrap();
        assert_eq!(idle.decision_id, "idle");
        assert!(!idle.media_stalled);

        // Input at t=3500 with zero subsequent frames triggers observe -> request-keyframe -> escalate
        let mut mem = idle.memory;
        let mut prev = idle.baseline;
        let mut actions = Vec::new();
        for tick_ms in [5_000.0, 7_000.0, 9_000.0, 11_000.0, 13_000.0] {
            let out = chips
                .run(
                    &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                    ReceiverStatsRecoveryRequest {
                        table: table.clone(),
                        input: ReceiverStatsTickInput {
                            memory: mem,
                            previous: Some(prev),
                            counters: ReceiverRawCounters { frames_decoded: Some(5.0), ..counters() },
                            now_ms: tick_ms,
                            armed: true,
                            track_ended: false,
                            last_input_at_ms: Some(3_500.0),
                        },
                    },
                )
                .unwrap();
            actions.push(out.action);
            mem = out.memory;
            prev = out.baseline;
        }
        assert_eq!(
            actions,
            vec!["observe", "request-keyframe", "request-keyframe", "request-keyframe", "escalate"]
        );

        // Fresh decoded frame clears pending input stall
        let recovered = chips
            .run(
                &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                ReceiverStatsRecoveryRequest {
                    table: table.clone(),
                    input: ReceiverStatsTickInput {
                        memory: mem,
                        previous: Some(prev),
                        counters: ReceiverRawCounters { frames_decoded: Some(6.0), ..counters() },
                        now_ms: 14_000.0,
                        armed: true,
                        track_ended: false,
                        last_input_at_ms: Some(3_500.0),
                    },
                },
            )
            .unwrap();
        assert_eq!(recovered.action, "reset");
        let settled_idle = chips
            .run(
                &DEFAULT_RECEIVER_ENGINE_COLD_POLICY,
                ReceiverStatsRecoveryRequest {
                    table,
                    input: ReceiverStatsTickInput {
                        memory: recovered.memory,
                        previous: Some(recovered.baseline),
                        counters: ReceiverRawCounters { frames_decoded: Some(6.0), ..counters() },
                        now_ms: 16_000.0,
                        armed: true,
                        track_ended: false,
                        last_input_at_ms: Some(3_500.0),
                    },
                },
            )
            .unwrap();
        assert_eq!(settled_idle.decision_id, "idle");
        assert!(!settled_idle.media_stalled);
    }

