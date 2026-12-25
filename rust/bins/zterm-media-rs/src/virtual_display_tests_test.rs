
    use super::*;

    #[test]
    fn virtual_display_admission_rows() {
        let cases = [
            (320, 320, true),
            (1280, 800, true),
            (4096, 2048, true),
            (318, 800, false),
            (4098, 800, false),
            (1281, 800, false),
            (4096, 2050, false),
            (0, 800, false),
        ];
        for (width, height, expected) in cases {
            assert_eq!(
                valid_virtual_display_size(width, height),
                expected,
                "{width}x{height}"
            );
        }
    }

    #[test]
    fn virtual_display_ids_are_strict_and_never_alias_physical_ids() {
        let cases = [
            ("display:virtual:1280x800", Some((1280, 800))),
            ("display:virtual:320x320", Some((320, 320))),
            ("display:virtual:321x800", None),
            ("display:virtual:4096x4098", None),
            ("display:virtual:1280", None),
            ("display:3", None),
            ("", None),
        ];
        for (id, expected) in cases {
            assert_eq!(parse_virtual_display_id(id), expected, "{id}");
        }
    }

    #[test]
    fn catalog_virtual_target_is_only_the_on_demand_template() {
        let target = default_target();
        assert_eq!(target["pid"], 0);
        assert_eq!(target["appBundleId"], "com.zterm.virtual-display");
        assert_eq!(target["windowId"], "display:virtual:600x800");
        assert_eq!(target["title"], "触控扩展屏");
        assert_eq!(target["frame"]["width"], 600.0);
        assert_eq!(target["frame"]["height"], 800.0);
        assert_eq!(target["displayBoundsTopLeftPx"]["width"], 600.0);
    }

    #[test]
    fn virtual_display_resize_policy_is_last_writer_wins() {
        let lan_focused_old = (
            600,
            800,
            VirtualDisplaySubscriberRankFacts {
                is_focused: true,
                video_paused: false,
                is_lan_direct: true,
            },
            100,
        );
        let phone_focused_newer = (
            800,
            1000,
            VirtualDisplaySubscriberRankFacts {
                is_focused: true,
                video_paused: false,
                is_lan_direct: false,
            },
            200,
        );
        let unfocused_newest = (
            1080,
            1440,
            VirtualDisplaySubscriberRankFacts {
                is_focused: false,
                video_paused: false,
                is_lan_direct: false,
            },
            300,
        );
        // Newer WAN change immediately overrides older LAN/focused size (last-writer-wins).
        assert_eq!(
            select_virtual_display_target_size(&[phone_focused_newer, lan_focused_old]),
            Some((800, 1000))
        );
        assert_eq!(
            select_virtual_display_target_size(&[lan_focused_old, phone_focused_newer, unfocused_newest]),
            Some((1080, 1440))
        );
    }

    #[test]
    fn virtual_display_restore_only_minimizes_without_scattering_to_main_screen() {
        for has_orig_bounds in [false, true] {
            for was_minimized in [false, true] {
                let action = resolve_virtual_display_restore(has_orig_bounds, was_minimized);
                assert!(!action.restore_orig_bounds);
                assert!(action.minimize_after_restore);
            }
        }
    }

    #[test]
    fn virtual_display_pinned_apps_ledger_pins_dedups_and_unpins_explicitly() {
        let dir = std::env::temp_dir().join(format!(
            "zterm-pinned-apps-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let path = dir.join("virtual-display-pinned-apps.json");

        pin_app_to_virtual_display_at(&path, 101, 2001);
        pin_app_to_virtual_display_at(&path, 102, 2002);
        pin_app_to_virtual_display_at(&path, 103, 2001);
        assert_eq!(
            load_pinned_apps_at(&path),
            vec![
                PinnedVirtualApp { pid: 102, window_id: 2002 },
                PinnedVirtualApp { pid: 103, window_id: 2001 },
            ]
        );

        unpin_app_from_virtual_display_at(&path, 2002);
        assert_eq!(
            load_pinned_apps_at(&path),
            vec![PinnedVirtualApp { pid: 103, window_id: 2001 }]
        );

        unpin_app_from_virtual_display_at(&path, 2001);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_app_to_display_rules_and_rect_math() {
        let v_full = resolve_move_app_to_display(true, true);
        assert!(v_full.fill_display && v_full.track_virtual_restore);
        let v_keep = resolve_move_app_to_display(true, false);
        assert!(!v_keep.fill_display && v_keep.track_virtual_restore);
        let p_full = resolve_move_app_to_display(false, true);
        assert!(p_full.fill_display && !p_full.track_virtual_restore);
        let p_keep = resolve_move_app_to_display(false, false);
        assert!(!p_keep.fill_display && !p_keep.track_virtual_restore);

        assert_eq!(
            compute_move_target_rect((1920.0, 0.0, 1280.0, 800.0), (0.0, 0.0, 900.0, 700.0), true),
            (1920.0, 0.0, 1280.0, 800.0)
        );
        assert_eq!(
            compute_move_target_rect((1920.0, 0.0, 1280.0, 800.0), (0.0, 0.0, 900.0, 700.0), false),
            (2110.0, 50.0, 900.0, 700.0)
        );
        assert_eq!(
            compute_move_target_rect((0.0, 0.0, 1280.0, 800.0), (0.0, 0.0, 2000.0, 1200.0), false),
            (0.0, 0.0, 1280.0, 800.0)
        );
    }

