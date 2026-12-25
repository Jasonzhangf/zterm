
    use super::*;

    #[test]
    fn elastic_playout_expands_on_jitter_loss_and_recovers_after_clean_streak() {
        let req = |cur: u32, streak: u32, jitter: f64, loss: f64, freeze: u32| DynamicPlayoutDelayRequest {
            path_kind: "relay".to_string(),
            is_mobile_client: false,
            game_mode: false,
            current_delay_ms: cur,
            clean_streak_ticks: streak,
            jitter_ms: jitter,
            loss_pct: loss,
            freeze_delta: freeze,
            pli_delta: 0,
            frames_dropped_delta: 0,
        };
        let mild = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(30, 0, 20.0, 0.0, 0))
            .unwrap();
        assert_eq!(mild.next_delay_ms, 65);
        assert_eq!(mild.next_clean_streak_ticks, 0);
        assert_eq!(mild.mode, "expand-mild");

        let heavy = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(65, 2, 0.0, 3.5, 0))
            .unwrap();
        assert_eq!(heavy.next_delay_ms, 105);
        assert_eq!(heavy.mode, "expand-heavy");

        let hold = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(105, 1, 2.0, 0.0, 0))
            .unwrap();
        assert_eq!(hold.next_delay_ms, 105);
        assert_eq!(hold.next_clean_streak_ticks, 2);
        assert_eq!(hold.mode, "hold");

        let recover = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(105, 3, 2.0, 0.0, 0))
            .unwrap();
        assert_eq!(recover.next_delay_ms, 97);
        assert_eq!(recover.next_clean_streak_ticks, 0);
        assert_eq!(recover.mode, "recover-step");
    }

    #[test]
    fn swapping_dynamic_playout_table_changes_behavior_purely_from_data() {
        let custom_rows: &[DynamicPlayoutDelayRule] = &[DynamicPlayoutDelayRule {
            path_kind: "relay",
            is_mobile_client: None,
            game_mode: None,
            base_delay_ms: 40,
            mild_delay_ms: 88,
            heavy_delay_ms: 140,
            max_delay_ms: 160,
            step_down_ms: 12,
            clean_ticks_to_recover: 2,
            mild_jitter_ms: 10.0,
            heavy_jitter_ms: 30.0,
            mild_loss_pct: 1.0,
            heavy_loss_pct: 5.0,
        }];
        let custom = RemoteWindowSemanticsColdPolicy {
            dynamic_playout_delays: custom_rows,
            ..DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY
        };
        let out = dynamic_playout_delay_chips()
            .run(
                &custom,
                DynamicPlayoutDelayRequest {
                    path_kind: "relay".to_string(),
                    is_mobile_client: false,
                    game_mode: false,
                    current_delay_ms: 40,
                    clean_streak_ticks: 0,
                    jitter_ms: 15.0,
                    loss_pct: 0.0,
                    freeze_delta: 0,
                    pli_delta: 0,
                    frames_dropped_delta: 0,
                },
            )
            .unwrap();
        assert_eq!(out.next_delay_ms, 88);
    }

