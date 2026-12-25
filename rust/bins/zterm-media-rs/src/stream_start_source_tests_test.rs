
    use super::*;
    use crate::virtual_display::valid_virtual_display_size;

    #[test]
    fn atlas_budget_is_not_raised_to_a_single_window_pixel_floor() {
        assert_eq!(initial_bitrate(true, 1920 * 1080, 1_000_000, 30_000_000), 1_000_000);
        assert_eq!(initial_bitrate(false, 1920 * 1080, 1_000_000, 30_000_000), 2_500_000);
        assert_eq!(initial_bitrate(true, 900 * 1000, 12_000_000, 30_000_000), 12_000_000);
    }

    #[test]
    fn stream_start_focus_table_preserves_other_focused_slot() {
        assert!(plan_stream_start_focus(false, false, false, 10, 20).claim_subscriber_focus);
        // Host OS focus policy is PreserveCurrentOsFocus for StreamStart.
        assert!(!plan_stream_start_focus(false, false, false, 10, 20).focus_host_window);
        assert!(!plan_stream_start_focus(false, false, false, 0, 20).focus_host_window);
        assert!(!plan_stream_start_focus(false, false, true, 10, 20).claim_subscriber_focus);
        assert!(!plan_stream_start_focus(false, true, false, 10, 20).claim_subscriber_focus);
        assert!(!plan_stream_start_focus(true, false, false, 10, 20).claim_subscriber_focus);
    }

    #[test]
    fn stage_placement_fallback_never_blocks_live_windows_on_grid_fit() {
        use crate::media_chips::StageFallbackHotInput;
        let fallback = |stage_ok, has_live_bounds, has_atlas_plan, target_pid, target_window_id, window_capture_available| {
            resolve_stage_placement_fallback(StageFallbackHotInput {
                stage_ok,
                has_live_bounds,
                has_atlas_plan,
                target_pid,
                target_window_id,
                window_capture_available,
            })
        };
        assert_eq!(fallback(true, false, false, 0, 0, false), StageFallbackAction::UseStaged);
        assert_eq!(fallback(false, true, true, 10, 20, false), StageFallbackAction::CaptureAtlasLiveBounds);
        assert_eq!(fallback(false, true, false, 10, 20, true), StageFallbackAction::CaptureDirectWindowLiveBounds);
        assert_eq!(fallback(false, true, false, 10, 20, false), StageFallbackAction::RejectUnavailable);
        assert_eq!(fallback(false, true, false, 0, 0, true), StageFallbackAction::RejectUnavailable);
        assert_eq!(fallback(false, false, true, 10, 20, true), StageFallbackAction::RejectUnavailable);
    }

    #[test]
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn same_pid_workspace_does_not_open_a_popup_page_or_change_key_on_focus() {
        let window = |w| (7, w, format!("app-window:7:{w}"));
        let catalog = crate::with_virtual_display_target(json!({"windows":
            (11..=13).map(|w| json!({"pid":7,"windowId":w.to_string(),"appBundleId":"test.app"})).collect::<Vec<_>>()
        }));
        let key = |a,b,numbers: [u8;2]| {
            let targets = [window(a),window(b)];
            let plan = crate::workspace_atlas::prepare(&catalog,&targets[0],&targets,&numbers).unwrap();
            stage_page_key(&targets,Some(&plan))
        };
        let page = key(11,12,[1,4]);
        assert_eq!(page.0, crate::workspace_atlas::ATLAS_PID);
        assert_ne!(page.1 & 0x8000_0000, 0);
        assert_eq!(page, key(12,11,[4,1]));
        assert_ne!(page, key(11,13,[1,4]));
        assert_eq!(page, key(11,12,[1,2]));
        assert_eq!(page, key(12,11,[1,4]));
        assert_eq!(stage_page_key(&[window(11), window(12)], None), (STAGE_ATLAS_PID, 7));
    }

    #[test]
    fn resolves_catalog_sources_without_aliasing_displays_and_windows() {
        let cases = [
            (0, "", Some(CaptureSource::Desktop)),
            (0, "1", Some(CaptureSource::Desktop)),
            (0, "display:2", Some(CaptureSource::Display(2))),
            (0, "display:3", Some(CaptureSource::Display(3))),
            (0, "display:virtual:1280x800", Some(CaptureSource::VirtualDisplay(1280, 800))),
            (0, "browser:auto", Some(CaptureSource::AutoLaunchBrowser)),
            (81, "2", Some(CaptureSource::Window { pid: 81, id: 2 })),
            (0, "display:0", None),
            (0, "display:expired", None),
            (81, "display:2", None),
            (81, "browser:auto", None),
            (0, "display:virtual:321x800", None),
            (0, "display:virtual:4096x2050", None),
            (81, "", None),
        ];
        for (pid, id, expected) in cases {
            let target = RemoteWindowVideoTarget {
                pid,
                window_id: id.to_string(),
                app_bundle_id: if id.starts_with("display:virtual:") { Some("com.zterm.virtual-display".into()) } else { None },
                ..Default::default()
            };
            assert_eq!(capture_source(&target), expected, "pid={pid}, id={id}");
        }
        let mismatched = RemoteWindowVideoTarget { window_id: "display:virtual:1280x800".into(), ..Default::default() };
        assert_eq!(capture_source(&mismatched), None);
    }

    #[test]
    fn virtual_display_admission_allows_pure_and_single_adapted_app_only() {
        use zterm_protocol::RemoteWindowStreamTargetManifest;
        let v_src = Some(CaptureSource::VirtualDisplay(900, 1950));
        let app_manifest = RemoteWindowStreamTargetManifest {
            stream_target_id: "app-window:21652:2753030".into(),
            video_target: RemoteWindowVideoTarget {
                pid: 21652,
                window_id: "2753030".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let disp_manifest = RemoteWindowStreamTargetManifest {
            stream_target_id: "app-window:0:display:1".into(),
            video_target: RemoteWindowVideoTarget {
                pid: 0,
                window_id: "display:1".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        let auto_browser_manifest = RemoteWindowStreamTargetManifest {
            stream_target_id: "app-window:0:browser:auto".into(),
            video_target: RemoteWindowVideoTarget {
                pid: 0,
                window_id: "browser:auto".into(),
                app_bundle_id: Some("com.citrolabs.ego.lite".into()),
                ..Default::default()
            },
            ..Default::default()
        };
        assert_eq!(virtual_stream_admission(v_src, &[]), Ok(None));
        assert_eq!(
            virtual_stream_admission(v_src, std::slice::from_ref(&app_manifest)),
            Ok(Some(VirtualAdaptedTarget::Window { pid: 21652, id: 2753030 }))
        );
        assert_eq!(
            virtual_stream_admission(v_src, std::slice::from_ref(&auto_browser_manifest)),
            Ok(Some(VirtualAdaptedTarget::AutoLaunchBrowser))
        );
        assert!(virtual_stream_admission(v_src, std::slice::from_ref(&disp_manifest)).is_err());
        assert!(virtual_stream_admission(v_src, &[app_manifest.clone(), app_manifest]).is_err());
        assert_eq!(virtual_stream_admission(Some(CaptureSource::Display(2)), &[disp_manifest.clone(), disp_manifest]), Ok(None));
        assert!(valid_virtual_display_size(1280, 800));
    }

    #[test]
    fn project_existing_atlas_layout_uses_encoder_dimensions_and_preserves_target_ids() {
        let existing_tiles = [[10, 100, 0, 0, 1045, 1002], [20, 200, 1045, 0, 900, 800]];
        let requested_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 2,
            slots: vec![
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "custom-target-a".to_string(),
                    pid: 10,
                    window_id: 100,
                    nx: 0.0,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 0.5,
                },
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "custom-target-b".to_string(),
                    pid: 20,
                    window_id: 200,
                    nx: 0.5,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 0.5,
                },
            ],
            mask_rects: vec![],
        };
        let projected = project_existing_atlas_layout(
            (2090, 2004),
            &existing_tiles,
            Some(&requested_layout),
        )
        .expect("layout");
        assert_eq!(projected.slots.len(), 2);
        assert_eq!(projected.slots[0].target_id, "custom-target-a");
        assert!((projected.slots[0].nx - 0.0).abs() < 1e-9);
        assert!((projected.slots[0].nw - 0.5).abs() < 1e-9);
        assert!((projected.slots[0].nh - 0.5).abs() < 1e-9);
        assert_eq!(projected.slots[1].target_id, "custom-target-b");
        assert!((projected.slots[1].nx - 0.5).abs() < 1e-9);
        assert!((projected.slots[1].nw - (900.0 / 2090.0)).abs() < 1e-9);
    }

    #[test]
    fn concurrent_same_conn_candidate_collision_and_stage_transition_rules() {
        assert_eq!(slot_base_key("6:book/atlas/candidate/3m1itr"), "6:book/atlas");
        assert_eq!(slot_base_key("6:book/pane-5/candidate/iflh7p"), "6:book/pane-5");
        assert_eq!(
            decide_stage_transition_pending(false, false, true),
            StageTransitionPendingDecision::Allow
        );
        assert_eq!(
            decide_stage_transition_pending(true, true, true),
            StageTransitionPendingDecision::Allow
        );
        assert_eq!(
            decide_stage_transition_pending(true, true, false),
            StageTransitionPendingDecision::Reject
        );
        assert_eq!(
            decide_stage_transition_pending(true, false, true),
            StageTransitionPendingDecision::Reject
        );
    }

    #[test]
    fn atlas_placement_and_standalone_subsumption_tables_cover_all_cases() {
        assert_eq!(
            resolve_atlas_stage_placement_policy(true, false),
            AtlasStagePlacementPolicy::PreserveNativeLiveBounds
        );
        assert_eq!(
            resolve_atlas_stage_placement_policy(true, true),
            AtlasStagePlacementPolicy::StageOnDesktop
        );
        assert_eq!(
            resolve_atlas_stage_placement_policy(false, false),
            AtlasStagePlacementPolicy::StageOnDesktop
        );
        assert_eq!(
            resolve_atlas_stage_placement_policy(false, true),
            AtlasStagePlacementPolicy::StageOnDesktop
        );

        use crate::media_chips::StandaloneSubsumeHotInput;
        let base = StandaloneSubsumeHotInput {
            is_group_start: true,
            same_conn: true,
            slot_differs: true,
            stream_differs: true,
            active_overview: false,
            active_has_atlas: false,
            active_display_id: 0,
            active_requested_count: 1,
            active_focused_window_id: 42,
            member_overlap: true,
        };
        assert!(should_subsume_standalone_stream(base));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { is_group_start: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { same_conn: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { slot_differs: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { stream_differs: false, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_overview: true, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_has_atlas: true, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_display_id: 2, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_requested_count: 2, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { active_focused_window_id: 0, ..base }));
        assert!(!should_subsume_standalone_stream(StandaloneSubsumeHotInput { member_overlap: false, ..base }));
    }

    #[test]
    fn rebind_request_windows_rebinds_offscreen_and_stale_apps_without_collisions() {
        let catalog = json!({
            "windows": [
                {
                    "pid": 443,
                    "windowId": "51",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Profiles",
                    "isOnScreen": false
                },
                {
                    "pid": 443,
                    "windowId": "40",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Default (tmux)",
                    "isOnScreen": true
                },
                {
                    "pid": 1234,
                    "windowId": "77",
                    "appBundleId": "com.google.antigravity",
                    "ownerName": "Antigravity",
                    "title": "workspace",
                    "isOnScreen": true
                },
                {
                    "pid": 1234,
                    "windowId": "78",
                    "appBundleId": "com.google.antigravity",
                    "ownerName": "Antigravity",
                    "title": "secondary",
                    "isOnScreen": true
                }
            ]
        });

        let make_manifest = |pid: i32, wid: &str, bundle: &str, owner: &str, title: &str| {
            zterm_protocol::RemoteWindowStreamTargetManifest {
                stream_target_id: format!("app-window:{pid}:{wid}"),
                video_target: RemoteWindowVideoTarget {
                    kind: "app-window".into(),
                    pid,
                    window_id: wid.into(),
                    app_bundle_id: Some(bundle.into()),
                    owner_name: Some(owner.into()),
                    title: title.into(),
                    ..Default::default()
                },
                ..Default::default()
            }
        };

        let make_req = |target: zterm_protocol::RemoteWindowStreamTargetManifest,
                        selected_targets: Vec<zterm_protocol::RemoteWindowStreamTargetManifest>| {
            RemoteWindowStreamStartRequestV2Payload {
                request_id: "req-1".into(),
                stream_id: "stream-1".into(),
                client_instance_id: None,
                takeover: None,
                purpose: None,
                media_plan: "single-focus".into(),
                media_plan_version: 2,
                target,
                selected_targets,
                fullscreen_app: None,
                ice_servers: Vec::new(),
                ice_transport_policy: None,
                evict_stream_id: None,
                join_group_id: None,
                audio_enabled: None,
                manual_connect: None,
                network_path_hint: None,
                network_priority_preference: None,
                probe_only: None,
                video_profile: zterm_protocol::RemoteWindowVideoProfile {
                    preferred_codec: None,
                    supported_codecs: None,
                    preference: "balanced".into(),
                    max_capture_width: 1920,
                    max_capture_height: 1080,
                    max_frame_age_ms: 200,
                    interaction_active: true,
                    overview_max_bitrate_bps: 1_000_000,
                    overview_max_frame_rate_fps: 10,
                    max_frame_rate_fps: 30,
                    max_bitrate_bps: 4_000_000,
                    keyframe_interval_sec: None,
                    cursor_mode: None,
                    game_mode: None,
                    video_paused: None,
                    user_initiated: None,
                },
            }
        };

        let mut req = make_req(
            make_manifest(443, "51", "com.googlecode.iterm2", "iTerm2", "Profiles"),
            vec![
                make_manifest(443, "51", "com.googlecode.iterm2", "iTerm2", "Profiles"),
                make_manifest(999, "888", "com.google.antigravity", "Antigravity", "old"),
                make_manifest(999, "889", "com.google.antigravity", "Antigravity", "old-2"),
            ],
        );

        rebind_request_windows_from_catalog(&catalog, &mut req);

        // Off-screen iTerm2 Profiles (wid=51) rebound to live on-screen wid=40 in both target & selected_targets.
        assert_eq!(req.target.video_target.pid, 443);
        assert_eq!(req.target.video_target.window_id, "40");
        assert_eq!(req.selected_targets[0].stream_target_id, "app-window:443:40");
        // Two stale Antigravity windows bind to two distinct live sibling windows without colliding.
        assert_eq!(req.selected_targets[1].stream_target_id, "app-window:1234:77");
        assert_eq!(req.selected_targets[2].stream_target_id, "app-window:1234:78");

        // Live exact on-screen window stays untouched.
        let mut live_req = make_req(
            make_manifest(1234, "78", "com.google.antigravity", "Antigravity", "secondary"),
            Vec::new(),
        );
        rebind_request_windows_from_catalog(&catalog, &mut live_req);
        assert_eq!(live_req.target.stream_target_id, "app-window:1234:78");

        // Off-screen wid=51 with missing bundle and alias owner "iTerm" rebinds to live wid=40 and updates bounds.
        let alias_catalog = json!({
            "windows": [
                {
                    "pid": 443,
                    "windowId": "51",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Profiles",
                    "isOnScreen": false,
                    "frame": { "x": 908, "y": 38, "width": 900, "height": 1000 }
                },
                {
                    "pid": 443,
                    "windowId": "40",
                    "appBundleId": "com.googlecode.iterm2",
                    "ownerName": "iTerm2",
                    "title": "Default (rccv3) — ~",
                    "isOnScreen": true,
                    "frame": { "x": 1816, "y": 38, "width": 900, "height": 1000 }
                },
                {
                    "pid": 5200,
                    "windowId": "91",
                    "appBundleId": "com.google.antigravity",
                    "ownerName": "Antigravity",
                    "title": "workspace",
                    "isOnScreen": true,
                    "frame": { "x": 10, "y": 20, "width": 1200, "height": 800 }
                },
                {
                    "pid": 6200,
                    "windowId": "92",
                    "appBundleId": "com.google.gemini",
                    "ownerName": "Gemini",
                    "title": "Daily Brief",
                    "isOnScreen": true,
                    "frame": { "x": 30, "y": 40, "width": 1000, "height": 900 }
                }
            ]
        });
        let make_missing_bundle = |pid: i32, wid: &str, owner: &str, title: &str| {
            let mut m = make_manifest(pid, wid, "", owner, title);
            m.video_target.app_bundle_id = None;
            m
        };
        let mut iterm_alias_req = make_req(
            make_missing_bundle(443, "51", "iTerm", "Profiles"),
            Vec::new(),
        );
        rebind_request_windows_from_catalog(&alias_catalog, &mut iterm_alias_req);
        assert_eq!(iterm_alias_req.target.stream_target_id, "app-window:443:40");
        assert_eq!(iterm_alias_req.target.video_target.window_bounds_top_left_px.x, 1816.0);
        assert_eq!(iterm_alias_req.target.video_target.window_bounds_top_left_px.width, 900.0);

        // Cross-PID alias rebind ("Anti Gravity" -> "Antigravity", "Gemini Desktop" -> "Gemini").
        let mut cross_pid_req = make_req(
            make_missing_bundle(111, "11", "Anti Gravity", "old"),
            vec![
                make_missing_bundle(111, "11", "Anti Gravity", "old"),
                make_missing_bundle(222, "22", "Gemini Desktop", "old-gemini"),
            ],
        );
        rebind_request_windows_from_catalog(&alias_catalog, &mut cross_pid_req);
        assert_eq!(cross_pid_req.target.stream_target_id, "app-window:5200:91");
        assert_eq!(cross_pid_req.selected_targets[0].stream_target_id, "app-window:5200:91");
        assert_eq!(cross_pid_req.selected_targets[1].stream_target_id, "app-window:6200:92");
    }

    #[test]
    fn superset_atlas_lookup_and_subset_projection_share_smallest_live_encoder() {
        let atlas_pid = crate::workspace_atlas::ATLAS_PID;
        let k_four = EncoderKey { target_pid: atlas_pid, target_window_id: 0x8000_0004, target_display_id: 0, codec_id: 0 };
        let k_two_exact = EncoderKey { target_pid: atlas_pid, target_window_id: 0x8000_0002, target_display_id: 0, codec_id: 0 };
        let k_wedged = EncoderKey { target_pid: atlas_pid, target_window_id: 0x8000_0001, target_display_id: 0, codec_id: 0 };
        let tiles_four = [
            [10, 100, 0, 0, 1000, 1000],
            [20, 200, 1000, 0, 1000, 1000],
            [30, 300, 0, 1000, 1000, 1000],
            [40, 400, 1000, 1000, 1000, 1000],
        ];
        let tiles_two = [
            [10, 100, 0, 0, 1000, 1000],
            [30, 300, 1000, 0, 1000, 1000],
        ];

        // Prefers exact smaller live encoder over larger superset, skipping wedged/zero-sub/wrong-codec.
        let picked_exact = find_reusable_superset_atlas_key(
            &[
                (k_four, &tiles_four[..], true, false),
                (k_wedged, &tiles_two[..], true, true),
                (k_two_exact, &tiles_two[..], true, false),
            ],
            0,
            &[(10, 100), (30, 300)],
        );
        assert_eq!(picked_exact, Some(k_two_exact));

        // When exact encoder absent, shares the active 4-window superset encoder.
        let picked_superset = find_reusable_superset_atlas_key(
            &[
                (k_four, &tiles_four[..], true, false),
                (k_two_exact, &tiles_two[..], false, false),
            ],
            0,
            &[(10, 100), (30, 300)],
        );
        assert_eq!(picked_superset, Some(k_four));

        // Wrong codec: H.264 superset is reusable for HEVC requester (fallback priority 1).
        assert_eq!(
            find_reusable_superset_atlas_key(&[(k_four, &tiles_four[..], true, false)], 1, &[(10, 100), (30, 300)]),
            Some(k_four)
        );
        // Wrong codec: HEVC superset is NOT reusable for H.264 requester.
        let k_four_hevc = EncoderKey { codec_id: 1, ..k_four };
        assert_eq!(
            find_reusable_superset_atlas_key(&[(k_four_hevc, &tiles_four[..], true, false)], 0, &[(10, 100), (30, 300)]),
            None
        );
        // Prefers exact HEVC match over H.264 fallback when both exist.
        assert_eq!(
            find_reusable_superset_atlas_key(
                &[
                    (k_four, &tiles_four[..], true, false),
                    (k_four_hevc, &tiles_four[..], true, false),
                ],
                1,
                &[(10, 100), (30, 300)],
            ),
            Some(k_four_hevc)
        );

        assert_eq!(parse_active_group_id("app-group:-11:3650797821:0"), Some((-11, 3650797821, 0)));
        assert_eq!(parse_active_group_id("standalone-app:123:456:0"), Some((123, 456, 0)));
        assert_eq!(parse_active_group_id("display:0:0:1"), Some((0, 0, 1)));
        assert_eq!(parse_active_group_id("unknown:1:2:0"), None);
        assert_eq!(parse_active_group_id("app-group:-11:abc:0"), None);
        assert_eq!(parse_active_group_id("app-group:-11:1:0:extra"), None);

        // Subset layout projection filters [A, B, C, D] down to requested [A, C] with exact canvas coordinates.
        let req_layout = zterm_protocol::RemoteWindowTiledLayout {
            cols: 2,
            rows: 1,
            slots: vec![
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "app-window:10:100".into(),
                    pid: 10,
                    window_id: 100,
                    nx: 0.0,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 1.0,
                },
                zterm_protocol::RemoteWindowTiledSlot {
                    target_id: "app-window:30:300".into(),
                    pid: 30,
                    window_id: 300,
                    nx: 0.5,
                    ny: 0.0,
                    nw: 0.5,
                    nh: 1.0,
                },
            ],
            mask_rects: vec![],
        };
        let projected = project_existing_atlas_layout((2000, 2000), &tiles_four, Some(&req_layout)).expect("subset layout");
        assert_eq!(projected.slots.len(), 2);
        assert_eq!(projected.slots[0].target_id, "app-window:10:100");
        assert!((projected.slots[0].nx - 0.0).abs() < 1e-9);
        assert!((projected.slots[0].ny - 0.0).abs() < 1e-9);
        assert_eq!(projected.slots[1].target_id, "app-window:30:300");
        assert!((projected.slots[1].nx - 0.0).abs() < 1e-9);
        assert!((projected.slots[1].ny - 0.5).abs() < 1e-9);
        assert!((projected.slots[1].nw - 0.5).abs() < 1e-9);
        assert!((projected.slots[1].nh - 0.5).abs() < 1e-9);
    }

