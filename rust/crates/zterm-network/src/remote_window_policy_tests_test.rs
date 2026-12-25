
    use super::*;

    #[test]
    fn capability_gates_follow_ordered_rules() {
        let darwin = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("darwin".into()),
            daemon_version: Some("0.1.6".into()),
            relay_apps: None,
            health_media_available: None,
        })
        .unwrap();
        assert!(darwin.enabled);
        let lite = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("darwin".into()),
            daemon_version: Some("lite-0.1.6".into()),
            relay_apps: None,
            health_media_available: None,
        })
        .unwrap();
        assert!(!lite.enabled);
        let offline = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("darwin".into()),
            daemon_version: Some("0.1.6".into()),
            relay_apps: Some(vec![HostRelayAppInput {
                app_id: Some("zterm-media".into()),
                status: Some("offline".into()),
                capabilities: None,
            }]),
            health_media_available: None,
        })
        .unwrap();
        assert!(!offline.enabled);
        for desktop_platform in ["macos", "macOS arm64", "mac", "mac arm64", "win32", "windows", "Windows x64", "win"] {
            let outcome = resolve_host_stream_capability(HostStreamCapabilityInput {
                platform: Some(desktop_platform.into()),
                daemon_version: Some("0.1.6".into()),
                relay_apps: None,
                health_media_available: None,
            })
            .unwrap();
            assert!(outcome.enabled, "expected desktop platform enabled: {desktop_platform}");
        }
        for non_desktop_platform in ["linux", "ubuntu", "openwrt"] {
            let outcome = resolve_host_stream_capability(HostStreamCapabilityInput {
                platform: Some(non_desktop_platform.into()),
                daemon_version: Some("0.1.6".into()),
                relay_apps: None,
                health_media_available: None,
            })
            .unwrap();
            assert!(!outcome.enabled, "expected non-desktop platform disabled: {non_desktop_platform}");
        }
        let lite_windows = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("Windows x64".into()),
            daemon_version: Some("lite-0.1.6".into()),
            relay_apps: None,
            health_media_available: None,
        })
        .unwrap();
        assert!(!lite_windows.enabled);
    }

    #[test]
    fn catalog_projection_matches_state_machine() {
        let ready = project_host_stream_catalog(StreamCatalogInput {
            available: Some(true),
            loading: None,
            failed: None,
            target_count: Some(2.0),
        })
        .unwrap();
        assert_eq!(ready.state, "ready");
        assert_eq!(ready.available_operations, vec!["readCatalog", "startStream"]);
        let unavailable = project_host_stream_catalog(StreamCatalogInput {
            available: Some(false),
            loading: Some(true),
            failed: None,
            target_count: Some(1.0),
        })
        .unwrap();
        assert_eq!(unavailable.state, "unavailable");
        assert!(unavailable.available_operations.is_empty());
    }

    #[test]
    fn group_order_ranks_by_priority_subscribers_and_id() {
        let outcome = order_supported_groups(GroupPromptOrderRequest {
            groups: vec![
                GroupPromptInput { group_id: "display".into(), kind: "display".into(), suggested: None, subscriber_count: Some(3.0) },
                GroupPromptInput { group_id: "active".into(), kind: "app-group".into(), suggested: None, subscriber_count: Some(1.0) },
                GroupPromptInput { group_id: "suggested".into(), kind: "app-group".into(), suggested: Some(true), subscriber_count: Some(0.0) },
                GroupPromptInput { group_id: "active".into(), kind: "app-group".into(), suggested: None, subscriber_count: Some(1.0) },
            ],
        })
        .unwrap();
        assert_eq!(outcome.indices, vec![1, 2, 0]);
    }

    #[test]
    fn live_sync_advances_focus_and_preserves_on_add() {
        let removed = sync_shared_group_member_selection(GroupMemberSyncRequest {
            current_ids: vec!["a".into(), "b".into(), "c".into()],
            active_id: Some("b".into()),
            incoming_member_ids: vec!["a".into(), "c".into()],
            mode: "live-sync".into(),
        })
        .unwrap();
        assert_eq!(removed.member_ids, vec!["a", "c"]);
        assert_eq!(removed.next_active_id.as_deref(), Some("c"));
        assert_eq!(removed.removed_ids, vec!["b"]);
        assert!(removed.changed);
        let added = sync_shared_group_member_selection(GroupMemberSyncRequest {
            current_ids: vec!["a".into()],
            active_id: Some("a".into()),
            incoming_member_ids: vec!["a".into(), "b".into()],
            mode: "live-sync".into(),
        })
        .unwrap();
        assert_eq!(added.member_ids, vec!["a"]);
        assert_eq!(added.next_active_id.as_deref(), Some("a"));
        assert!(!added.changed);
    }

