
    use super::*;

    fn candidate(id: &str, kind: MachinePathKind) -> MachinePathCandidate {
        MachinePathCandidate {
            id: id.to_string(),
            kind,
            label: id.to_string(),
            url: format!("http://{id}"),
        }
    }

    fn failure() -> MultiPathProbeOutcome {
        MultiPathProbeOutcome {
            ok: false,
            rtt_ms: Some(4000.0),
            error: Some("timeout".to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn backs_off_unreachable_paths_with_exponential_cooldown() {
        let lan = create_initial_path_health(candidate("lan", MachinePathKind::Lan));
        assert_eq!(lan.status, MachinePathStatus::Unknown);
        assert_eq!(lan.cooldown_until_ms, None);
        let lan = record_multi_path_probe_result(&lan, &failure(), 1_000);
        assert_eq!(lan.status, MachinePathStatus::Cooldown);
        assert!(!is_path_due_for_probe(&lan, 5_000, false));
        assert!(is_path_due_for_probe(&lan, 11_000, false));
        let lan = record_multi_path_probe_result(&lan, &failure(), 11_000);
        let lan = record_multi_path_probe_result(&lan, &failure(), 31_000);
        assert_eq!(lan.status, MachinePathStatus::Unreachable);
        assert_eq!(lan.cooldown_until_ms, Some(71_000));
    }

    #[test]
    fn prefers_webrtc_and_upgrades_from_relay_after_three_healthy_probes() {
        let relay = record_active_path_telemetry(
            &create_initial_path_health(candidate("relay", MachinePathKind::Relay)),
            &ActivePathTelemetry {
                rtt_ms: Some(90.0),
                bandwidth_bps: Some(5_000_000.0),
                loss_pct: Some(0.5),
            },
            1_000,
        );
        let webrtc = record_multi_path_probe_result(
            &create_initial_path_health(candidate("webrtc", MachinePathKind::WebrtcP2p)),
            &MultiPathProbeOutcome {
                ok: true,
                rtt_ms: Some(22.0),
                bandwidth_bps: Some(22_000_000.0),
                loss_pct: Some(0.0),
                error: None,
            },
            1_000,
        );
        let ts = record_multi_path_probe_result(
            &create_initial_path_health(candidate("ts", MachinePathKind::Tailscale)),
            &MultiPathProbeOutcome {
                ok: true,
                rtt_ms: Some(28.0),
                bandwidth_bps: Some(18_000_000.0),
                loss_pct: Some(0.0),
                error: None,
            },
            1_000,
        );
        let policy = MultiPathSwitchPolicy::DirectPreferred;
        assert!(compute_path_quality_score(&webrtc, policy) > compute_path_quality_score(&ts, policy));
        assert!(compute_path_quality_score(&ts, policy) > compute_path_quality_score(&relay, policy));

        let hold = select_best_healthy_path(&[relay.clone(), webrtc.clone(), ts.clone()], Some("relay"), policy);
        assert!(!hold.should_switch);

        let ok_probe = MultiPathProbeOutcome {
            ok: true,
            rtt_ms: Some(20.0),
            bandwidth_bps: Some(24_000_000.0),
            loss_pct: Some(0.0),
            error: None,
        };
        let webrtc = record_multi_path_probe_result(&webrtc, &ok_probe, 2_000);
        let webrtc = record_multi_path_probe_result(&webrtc, &ok_probe, 3_000);
        let upgrade = select_best_healthy_path(&[relay, webrtc, ts], Some("relay"), policy);
        assert!(upgrade.should_switch);
        assert_eq!(upgrade.recommended_path_id.as_deref(), Some("webrtc"));
    }

    #[test]
    fn rolls_back_and_penalizes_when_new_path_degrades() {
        let ts = record_active_path_telemetry(
            &create_initial_path_health(candidate("ts", MachinePathKind::Tailscale)),
            &ActivePathTelemetry {
                rtt_ms: Some(20.0),
                bandwidth_bps: Some(18_000_000.0),
                loss_pct: Some(0.0),
            },
            1_000,
        );
        let prev_score = compute_path_quality_score(&ts, MultiPathSwitchPolicy::DirectPreferred);
        let guard = create_post_switch_guard(&PostSwitchGuardOptions {
            previous_path_id: "ts".to_string(),
            previous_score: prev_score,
            previous_loss_pct: 0.0,
            new_path_id: "webrtc".to_string(),
            now_ms: 2_000,
        });
        let webrtc = record_active_path_telemetry(
            &create_initial_path_health(candidate("webrtc", MachinePathKind::WebrtcP2p)),
            &ActivePathTelemetry {
                rtt_ms: Some(180.0),
                bandwidth_bps: Some(1_500_000.0),
                loss_pct: Some(12.0),
            },
            3_000,
        );
        let v1 = evaluate_post_switch_health(&guard, &webrtc, MultiPathSwitchPolicy::DirectPreferred);
        let PostSwitchVerdict::Observing { guard } = v1 else {
            panic!("expected observing, got {v1:?}");
        };
        let webrtc = record_active_path_telemetry(
            &webrtc,
            &ActivePathTelemetry {
                rtt_ms: Some(210.0),
                bandwidth_bps: Some(1_200_000.0),
                loss_pct: Some(14.0),
            },
            4_000,
        );
        let v2 = evaluate_post_switch_health(&guard, &webrtc, MultiPathSwitchPolicy::DirectPreferred);
        let PostSwitchVerdict::Rollback { rollback_to_path_id, reason } = v2 else {
            panic!("expected rollback, got {v2:?}");
        };
        assert_eq!(rollback_to_path_id, "ts");
        let penalized = apply_post_switch_rollback_penalty(&webrtc, 4_000, &reason);
        assert_eq!(penalized.status, MachinePathStatus::Cooldown);
        assert!(!is_path_due_for_probe(&penalized, 10_000, false));
    }

