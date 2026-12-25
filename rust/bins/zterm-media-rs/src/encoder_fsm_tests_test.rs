
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static APPLY_CALLS: AtomicUsize = AtomicUsize::new(0);

    fn test_guard(_memory: &EncoderMemory, _event: &EncoderEvent, _ctx: &()) -> bool {
        true
    }

    fn test_apply(
        memory: &EncoderMemory,
        _event: &EncoderEvent,
        _ctx: &(),
    ) -> Result<(EncoderMemory, bool), &'static str> {
        APPLY_CALLS.fetch_add(1, Ordering::SeqCst);
        Ok((*memory, false))
    }

    fn test_rule() -> EncoderTransitionRule {
        EncoderTransitionRule {
            state: any_state,
            fact: test_guard,
            op: test_apply,
        }
    }

    #[test]
    fn a_focused_subscriber_keeps_priority_over_a_new_background_stream() {
        let mut m = EncoderMemory::initial(10_000_000, 30, 6);
        m.subscriber_count = 1;
        m.state = EncoderLifecycleState::ActiveFocused;
        let event = EncoderEvent::SubscriberAttached {
            is_focused: false,
            connection_streams: 2,
            network_constrained: true,
        };
        let plan = apply_encoder_event(m, event).unwrap();
        assert_eq!(plan.next_memory.subscriber_count, 2);
        assert_eq!(plan.next_memory.state, EncoderLifecycleState::ActiveFocused);
    }

    #[test]
    fn unconstrained_network_keeps_full_bitrate_and_fps_for_unfocused_streams() {
        let m = EncoderMemory::initial(16_000_000, 30, 12);
        let healthy = apply_encoder_event(
            m,
            EncoderEvent::SubscriberAttached {
                is_focused: false,
                connection_streams: 3,
                network_constrained: false,
            },
        )
        .unwrap();
        assert_eq!(healthy.next_memory.state, EncoderLifecycleState::ActiveFocused);
        assert_eq!(healthy.effective_bitrate_bps, 16_000_000);
        assert_eq!(healthy.effective_fps, 30);

        let constrained = apply_encoder_event(
            m,
            EncoderEvent::SubscriberAttached {
                is_focused: false,
                connection_streams: 3,
                network_constrained: true,
            },
        )
        .unwrap();
        assert_eq!(
            constrained.next_memory.state,
            EncoderLifecycleState::ActiveBackgroundRoi
        );
        assert_eq!(constrained.effective_bitrate_bps, 5_600_000);
        assert_eq!(constrained.effective_fps, 8);
    }

    #[tokio::test]
    async fn pool_applies_only_unambiguous_roi_plans() {
        use crate::encoder_pool::{plan_demands, publish_demands, EncoderKey, EncodingDemand};
        use std::collections::HashMap;
        use tokio::sync::Mutex;
        let key = |id| EncoderKey {
            target_pid: 0,
            target_window_id: 0,
            target_display_id: id,
            codec_id: 0,
        };
        let full = EncodingDemand {
            bitrate_bps: 10_000_000,
            fps: 30,
            gop: 6,
            shows_cursor: true,
            game_mode: false,
        };
        let background = EncodingDemand {
            bitrate_bps: 3_500_000,
            fps: 8,
            gop: 15,
            ..full
        };
        let streams = [
            (1, key(1), full, true),
            (1, key(2), full, false),
            (2, key(3), full, false),
        ];
        let caps = Mutex::new(HashMap::from([(key(1), 1), (key(2), 2), (key(3), 3)]));
        let applied = Mutex::new(HashMap::new());
        let mut writes = HashMap::new();
        // Healthy LAN (100 Mbps >= 30 Mbps): unfocused stream stays at full bitrate & FPS.
        let healthy = plan_demands(ENCODER_TRANSITIONS, streams.into_iter(), 100_000_000).unwrap();
        assert_eq!(healthy[&key(2)], full);

        // Constrained uplink (25 Mbps < 30 Mbps): background ROI activates for unfocused stream on conn 1.
        let run = |rules: &[EncoderTransitionRule]| plan_demands(rules, streams.into_iter(), 25_000_000);
        publish_demands(
            run(ENCODER_TRANSITIONS),
            100_000_000,
            &applied,
            &caps,
            |id, d| {
                writes.insert(id, d);
            },
        )
        .await
        .unwrap();
        assert_eq!(
            writes,
            HashMap::from([(1, full), (2, background), (3, full)])
        );
        let mut rules = ENCODER_TRANSITIONS.to_vec();
        let event = EncoderEvent::SubscriberAttached {
            is_focused: false,
            connection_streams: 2,
            network_constrained: true,
        };
        let m = EncoderMemory::initial(10_000_000, 30, 6);
        let row = rules
            .iter_mut()
            .find(|r| (r.state)(m.state) && (r.fact)(&m, &event, &()))
            .unwrap();
        row.op = apply_focused;
        let duplicate = *row;
        rules.push(duplicate);
        let before = applied.lock().await.clone();
        assert_eq!(
            publish_demands(run(&rules), 100_000_000, &applied, &caps, |_, _| panic!(
                "conflict wrote to encoder"
            ))
            .await,
            Err("TABLE_RULE_AMBIGUOUS")
        );
        assert_eq!(*applied.lock().await, before);
        rules.pop();
        writes.clear();
        publish_demands(run(&rules), 100_000_000, &applied, &caps, |id, d| {
            writes.insert(id, d);
        })
        .await
        .unwrap();
        assert_eq!(writes, HashMap::from([(2, full)]));
    }

    #[test]
    fn scales_background_roi_and_releases_on_last_subscriber_detach() {
        let m0 = EncoderMemory::initial(10_000_000, 30, 12);
        let p1 = apply_encoder_event(
            m0,
            EncoderEvent::SubscriberAttached {
                is_focused: true,
                connection_streams: 1,
                network_constrained: false,
            },
        )
        .unwrap();
        assert_eq!(p1.next_memory.state, EncoderLifecycleState::ActiveFocused);
        assert_eq!(
            (
                p1.effective_bitrate_bps,
                p1.effective_fps,
                p1.effective_gop_sec
            ),
            (10_000_000, 30, 12)
        );

        let p2 = apply_encoder_event(
            p1.next_memory,
            EncoderEvent::FocusChanged { is_focused: false },
        )
        .unwrap();
        assert_eq!(
            p2.next_memory.state,
            EncoderLifecycleState::ActiveBackgroundRoi
        );
        assert_eq!(p2.effective_bitrate_bps, 3_500_000);
        assert_eq!(p2.effective_fps, 8);
        assert_eq!(p2.effective_gop_sec, 15);

        let p3 = apply_encoder_event(p2.next_memory, EncoderEvent::SubscriberDetached).unwrap();
        assert_eq!(p3.next_memory.state, EncoderLifecycleState::Releasing);
        assert!(p3.should_stop_capture);

        assert!(apply_encoder_event(
            p3.next_memory,
            EncoderEvent::SubscriberAttached {
                is_focused: true,
                connection_streams: 1,
                network_constrained: false,
            }
        )
        .is_err());

        let p4 = apply_encoder_event(p3.next_memory, EncoderEvent::ReleaseConfirmed).unwrap();
        assert_eq!(p4.next_memory.state, EncoderLifecycleState::Idle);
    }

    #[test]
    fn changing_the_selected_table_row_changes_the_transition_result() {
        let memory = EncoderMemory::initial(10_000_000, 30, 12);
        let event = EncoderEvent::SubscriberAttached {
            is_focused: true,
            connection_streams: 1,
            network_constrained: false,
        };
        let mut rules = ENCODER_TRANSITIONS.to_vec();
        let attach = rules
            .iter_mut()
            .find(|rule| (rule.state)(memory.state) && (rule.fact)(&memory, &event, &()))
            .unwrap();
        attach.state = |_| false;

        assert_eq!(
            evaluate_encoder_transition(&rules, &memory, &event),
            Err("unhandled encoder transition")
        );
    }

    #[test]
    fn conflicting_transition_rows_are_rejected_before_any_apply() {
        APPLY_CALLS.store(0, Ordering::SeqCst);
        let memory = EncoderMemory::initial(10_000_000, 30, 12);
        let event = EncoderEvent::SubscriberAttached {
            is_focused: true,
            connection_streams: 1,
            network_constrained: false,
        };
        let rule = test_rule();

        assert_eq!(
            evaluate_encoder_transition(&[rule, rule], &memory, &event),
            Err("TABLE_RULE_AMBIGUOUS")
        );
        assert_eq!(APPLY_CALLS.load(Ordering::SeqCst), 0);
    }


