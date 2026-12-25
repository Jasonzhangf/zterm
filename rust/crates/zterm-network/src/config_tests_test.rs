
    use super::*;

    #[test]
    fn print_canonical_baseline_sha256_and_verify_lock() {
        let lock_file: NetworkPolicyLockFile =
            serde_json::from_str(BASELINE_LOCK_JSON).expect("valid baseline JSON");
        let computed = compute_payload_sha256(&lock_file.profile);
        assert!(validate_floor_invariants(&lock_file.profile).is_ok());
        assert_eq!(
            lock_file.lock_sha256, computed,
            "policy-baseline.lock.json lock_sha256 mismatch; expected computed={computed}"
        );
    }

    #[test]
    fn floor_invariants_reject_all_known_regressions() {
        let lock_file: NetworkPolicyLockFile = serde_json::from_str(BASELINE_LOCK_JSON).unwrap();

        let mut q4 = lock_file.profile;
        q4.queue.max_queued_frames = 4;
        assert!(validate_floor_invariants(&q4).is_err());

        let mut win1s = lock_file.profile;
        win1s.vt_rate.window_divisor_wan = 1;
        assert!(validate_floor_invariants(&win1s).is_err());

        let mut atlas180k = lock_file.profile;
        atlas180k.vt_rate.min_floor_wan_atlas = 180_000;
        assert!(validate_floor_invariants(&atlas180k).is_err());

        let mut relay1500k = lock_file.profile;
        relay1500k.pacer.relay_floor_bps = 1_500_000;
        assert!(validate_floor_invariants(&relay1500k).is_err());

        let mut ts_too_slow = lock_file.profile;
        ts_too_slow.ice.tailscale_delay_ms = 2000;
        assert!(validate_floor_invariants(&ts_too_slow).is_err());

        let mut p2p_delayed = lock_file.profile;
        p2p_delayed.ice.public_p2p_delay_ms = 100;
        assert!(validate_floor_invariants(&p2p_delayed).is_err());

        let mut ts_after_relay = lock_file.profile;
        ts_after_relay.ice.tailscale_delay_ms = lock_file.profile.ice.relay_delay_ms;
        assert!(validate_floor_invariants(&ts_after_relay).is_err());

        let mut probe20 = lock_file.profile;
        probe20.probe.wan_clean_ticks_required = 20;
        assert!(validate_floor_invariants(&probe20).is_err());
    }

    #[test]
    fn override_rejects_floor_regression_and_accepts_safe_override() {
        let lock_file: NetworkPolicyLockFile = serde_json::from_str(BASELINE_LOCK_JSON).unwrap();
        let dir = std::env::temp_dir().join(format!("zterm-net-cfg-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);

        // 1. Unsafe override without allow_floor_override must fall back to locked baseline.
        let bad_path = dir.join("bad.json");
        let mut bad_profile = lock_file.profile;
        bad_profile.queue.max_queued_frames = 4;
        let bad = NetworkPolicyOverrideFile {
            override_reason: "test regression".to_string(),
            scenario_scope: vec!["S2_WAN_DIRECT_FULLSCREEN".to_string()],
            allow_floor_override: false,
            profile: bad_profile,
        };
        std::fs::write(&bad_path, serde_json::to_string(&bad).unwrap()).unwrap();
        let loaded_bad = load_active_network_policy_from_path(Some(&bad_path));
        assert_eq!(
            loaded_bad.lock_status,
            PolicyLockStatus::OverrideRejectedFallbackToLocked
        );
        assert_eq!(loaded_bad.profile.queue.max_queued_frames, 48);

        // 2. Valid override with reason, scope, and invariants intact must activate.
        let ok_path = dir.join("ok.json");
        let mut ok_profile = lock_file.profile;
        ok_profile.probe.wan_clean_ticks_required = 5;
        let ok = NetworkPolicyOverrideFile {
            override_reason: "controlled faster ramp test".to_string(),
            scenario_scope: vec!["S2_WAN_DIRECT_FULLSCREEN".to_string()],
            allow_floor_override: false,
            profile: ok_profile,
        };
        std::fs::write(&ok_path, serde_json::to_string(&ok).unwrap()).unwrap();
        let loaded_ok = load_active_network_policy_from_path(Some(&ok_path));
        assert_eq!(loaded_ok.lock_status, PolicyLockStatus::OverrideActive);
        assert_eq!(loaded_ok.profile.probe.wan_clean_ticks_required, 5);
        assert_ne!(loaded_ok.active_sha256, loaded_ok.baseline_sha256);

        let _ = std::fs::remove_dir_all(&dir);
    }

