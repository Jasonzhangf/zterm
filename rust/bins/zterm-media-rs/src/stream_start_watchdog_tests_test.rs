
    use super::*;

    #[test]
    fn heartbeat_liveness_closes_only_after_three_consecutive_misses() {
        assert!((30..=60).contains(&STREAM_HEARTBEAT_INTERVAL_SECS));
        assert_eq!(STREAM_MAX_MISSED_HEARTBEATS, 3);
        assert_eq!(resolve_stream_heartbeat_action(0), StreamHeartbeatAction::KeepAlive);
        assert_eq!(resolve_stream_heartbeat_action(1), StreamHeartbeatAction::KeepAlive);
        assert_eq!(resolve_stream_heartbeat_action(2), StreamHeartbeatAction::KeepAlive);
        assert_eq!(resolve_stream_heartbeat_action(3), StreamHeartbeatAction::CloseExpired);
        assert_eq!(resolve_stream_heartbeat_action(4), StreamHeartbeatAction::CloseExpired);
    }

    #[test]
    fn group_conflict_candidates_and_shared_group_mutation_tables_cover_all_cases() {
        assert_eq!(
            decide_group_conflict_candidates(true, false),
            GroupConflictCandidateAction::IncludeActiveAndSuggested
        );
        assert_eq!(
            decide_group_conflict_candidates(true, true),
            GroupConflictCandidateAction::IncludeActiveOnly
        );
        assert_eq!(
            decide_group_conflict_candidates(false, false),
            GroupConflictCandidateAction::IncludeActiveOnly
        );

        let active_group = json!({
            "groupId": "app-group:-11:100:0",
            "kind": "app-group",
            "members": [
                { "targetId": "app-window:1:10", "pid": 1, "windowId": "10", "title": "A" },
                { "targetId": "app-window:2:20", "pid": 2, "windowId": "20", "title": "B" },
            ]
        });
        let same_suggestion = vec![
            (2, 20, "app-window:2:20".into(), "B".into()),
            (1, 10, "app-window:1:10".into(), "A".into()),
        ];
        assert_eq!(
            build_conflict_groups_with_suggestion(vec![active_group.clone()], Some(same_suggestion)).len(),
            1
        );
        let diff_suggestion = vec![
            (1, 10, "app-window:1:10".into(), "A".into()),
            (3, 30, "app-window:3:30".into(), "C".into()),
        ];
        let merged = build_conflict_groups_with_suggestion(vec![active_group], Some(diff_suggestion));
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[1]["suggested"], true);
        assert_eq!(merged[1]["kind"], "app-group");

        assert_eq!(
            decide_shared_group_mutation(true, true, true, true, true),
            SharedGroupMutationAction::MigrateSiblingsInPlace
        );
        assert_eq!(
            decide_shared_group_mutation(true, true, true, true, false),
            SharedGroupMutationAction::KeepSeparate
        );
        assert_eq!(
            decide_shared_group_mutation(true, false, true, true, true),
            SharedGroupMutationAction::KeepSeparate
        );
        assert_eq!(
            decide_shared_group_mutation(false, true, true, true, true),
            SharedGroupMutationAction::KeepSeparate
        );
    }

    #[tokio::test]
    async fn clone_atlas_meta_to_key_does_not_self_deadlock() {
        let old_key = EncoderKey {
            target_pid: crate::workspace_atlas::ATLAS_PID,
            target_window_id: 100,
            target_display_id: 0,
            codec_id: 0,
        };
        let new_key = EncoderKey {
            target_window_id: 0x8000_0065,
            ..old_key
        };
        let meta = crate::workspace_atlas::AtlasMeta {
            members: vec![(10, 100, "app-window:10:100".into(), 800, 600)],
            cols: 1,
            rows: 1,
            primary: (10, 100),
            mode: crate::workspace_atlas::AtlasPackingMode::UniformNative,
        };
        let metas = tokio::sync::Mutex::new(std::collections::HashMap::from([(old_key, meta.clone())]));

        let copied = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            clone_atlas_meta_to_key(&metas, old_key, new_key),
        )
        .await
        .expect("clone_atlas_meta_to_key must not deadlock on atlas_metas mutex");
        assert!(copied);

        let guard = metas.lock().await;
        assert!(guard.contains_key(&old_key));
        let cloned = guard.get(&new_key).expect("new_key must receive cloned AtlasMeta");
        assert_eq!(cloned.primary, meta.primary);
        assert_eq!(cloned.mode, meta.mode);
        assert_eq!(cloned.members.len(), 1);
    }

    #[test]
    fn sync_offer_atlas_overwrites_stale_uniform_layout_and_suppresses_joining_broadcast() {
        let stale_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 2,
            slots: vec![zterm_protocol::RemoteWindowTiledSlot {
                pid: 10,
                window_id: 100,
                target_id: "app-window:10:100".into(),
                nx: 0.0,
                ny: 0.0,
                nw: 0.5,
                nh: 0.5,
            }],
            mask_rects: vec![],
        };
        let reconciled_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 1,
            slots: vec![zterm_protocol::RemoteWindowTiledSlot {
                pid: 10,
                window_id: 100,
                target_id: "app-window:10:100".into(),
                nx: 0.0,
                ny: 0.0,
                nw: 0.6,
                nh: 1.0,
            }],
            mask_rects: vec![],
        };
        let (w, h, layout) = sync_offer_atlas_from_active(
            2700,
            2000,
            Some(stale_layout),
            1800,
            1000,
            Some(&reconciled_layout),
        );
        assert_eq!((w, h), (1800, 1000));
        let updated = layout.expect("reconciled layout must be preserved");
        assert_eq!(updated.cols, 2);
        assert_eq!(updated.rows, 1);
        assert_eq!(updated.slots[0].nw, 0.6);

        let (kept_w, kept_h, kept_layout) =
            sync_offer_atlas_from_active(2700, 2000, Some(reconciled_layout), 0, 0, None);
        assert_eq!((kept_w, kept_h), (2700, 2000));
        assert!(kept_layout.is_some());

        assert!(!should_broadcast_atlas_layout_to_stream("stream-join", Some("stream-join")));
        assert!(should_broadcast_atlas_layout_to_stream("stream-peer", Some("stream-join")));
        assert!(should_broadcast_atlas_layout_to_stream("stream-peer", None));
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn fit_capture_resolution_preserves_requested_resolution_for_all_modes_on_desktop_hosts() {
        for is_smooth in [false, true] {
            for relay_only in [false, true] {
                assert_eq!(
                    fit_capture_resolution_for_host(1920, 1080, None, is_smooth, relay_only, false),
                    (1920, 1080)
                );
                assert_eq!(
                    fit_capture_resolution_for_host(2560, 1440, None, is_smooth, relay_only, false),
                    (2560, 1440)
                );
                assert_eq!(
                    fit_capture_resolution_for_host(900, 1000, None, is_smooth, relay_only, false),
                    (900, 1000)
                );
            }
        }
    }

