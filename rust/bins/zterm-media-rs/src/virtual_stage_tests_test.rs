
    use super::*;

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn old_sample_cannot_end_new_replaced_or_switched_subscription() {
        let old = (1, vec![(11, 22, String::new())]);
        let switched = vec![(11, 23, String::new())];
        assert!(!matches_sample(None, 1, &old.1));
        assert!(!matches_sample(Some(&old), 2, &old.1));
        assert!(!matches_sample(Some(&old), 1, &switched));
        assert!(matches_sample(Some(&old), 1, &old.1));
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn only_the_subscribers_own_target_keeps_its_surface_live() {
        let targets = [(10, 11, String::new()), (10, 12, String::new())];
        assert_eq!(
            requested_surface_lost(&targets[..1], &[(10, 12)]),
            Some(true)
        );
        assert_eq!(
            requested_surface_lost(&targets[1..], &[(10, 12)]),
            Some(false)
        );
        assert_eq!(requested_surface_lost(&targets, &[]), Some(true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires two disposable macOS windows from a dedicated test app"]
    fn visible_selection_and_monitor_preserve_desktop() {
        let pid = std::env::var("ZTERM_QA_PID")
            .unwrap()
            .parse::<i32>()
            .unwrap();
        let ids: Vec<u32> = std::env::var("ZTERM_QA_WINDOWS")
            .unwrap()
            .split(',')
            .map(|s| s.parse().unwrap())
            .collect();
        let (a, b) = (ids[0], ids[1]);
        let windows = [(pid, a, "one".to_string()), (pid, b, "two".to_string())];
        let visible = [(pid, a), (pid, b)];
        let (x, y, w, h) = zterm_input::main_display_bounds().unwrap();
        let layout = compute_stage_layout(x, y, w, h, 300., 300.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let bounds = |id| zterm_input::get_window_bounds(id).unwrap();
        let original = bounds(b);
        let mut conflict = WINDOW_RULES.to_vec();
        conflict.push(WINDOW_RULES[2]);
        assert!(mgr
            .stage_with_rules(
                &windows,
                &windows[..1],
                &[],
                Some((&visible, HashSet::new())),
                &conflict
            )
            .is_none());
        assert!(mgr.app_registry.is_empty());
        let mut changed = WINDOW_RULES.to_vec();
        changed[2].out = StreamPlacement::Observe;
        assert!(mgr
            .stage_with_rules(
                &windows,
                &windows[..1],
                &[],
                Some((&visible, HashSet::new())),
                &changed
            )
            .is_none());
        let shared = mgr
            .select_on_desktop(
                &windows,
                &windows[1..],
                &windows[..1],
                &visible,
                HashSet::from([visible[0]]),
            )
            .unwrap();
        assert_eq!(shared.slots.iter().filter(|s| s.anchor).count(), 2);
        assert_eq!(bounds(b), original);
        mgr.finish_stream_session();
        for i in 0..3 {
            let target = bounds(a);
            let result = mgr
                .select_on_desktop(&windows, &windows[..1], &[], &visible, HashSet::new())
                .unwrap();
            assert_eq!(result.union_rect, target);
            assert_eq!(result.slots.len(), 1);
            mgr.sync_visible_windows(&visible, &visible[..1]);
            assert_eq!(
                mgr.observe_page(&windows, &windows[..1])
                    .unwrap()
                    .union_rect,
                target
            );
            if i == 0 {
                std::fs::write("move-window", b"").unwrap();
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while bounds(a) == target {
                    assert!(std::time::Instant::now() < deadline);
                    std::thread::sleep(std::time::Duration::from_millis(30));
                }
                assert!(mgr.poll_and_sync_bounds().iter().any(|v| v.1 == a));
            }
            let manual = bounds(a);
            mgr.finish_stream_session();
            assert_eq!(bounds(a), manual);
            assert_eq!(bounds(b), original);
        }
        for (action, count) in [("inside", 2), ("outside", 1), ("back", 2)] {
            let previous = bounds(b);
            std::fs::write(action, b"").unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while bounds(b) == previous {
                assert!(std::time::Instant::now() < deadline);
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
            mgr.poll_and_sync_bounds();
            let page = mgr.observe_page(&windows, &windows[..1]).unwrap();
            assert_eq!(page.slots.len(), count);
            assert_eq!(page.slots.iter().filter(|s| s.anchor).count(), 1);
            assert_eq!(page.union_rect, bounds(a));
        }
        assert!(mgr.observe_visible(&visible, HashSet::new()));
        mgr.stage_selected_windows(&windows, &windows[..1]).unwrap();
        std::fs::write("minimize-window", b"").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while zterm_input::get_window_bounds(b).is_some() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        mgr.sync_visible_windows(&visible[..1], &visible[..1]);
        mgr.finish_stream_session();
        assert!(zterm_input::get_window_bounds(b).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires a disposable visible macOS test window"]
    fn restore_geometry_across_dock_transitions() {
        let pid = std::env::var("ZTERM_QA_PID")
            .unwrap()
            .parse::<i32>()
            .unwrap();
        let wid = std::env::var("ZTERM_QA_WID")
            .unwrap()
            .parse::<u32>()
            .unwrap();
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let original = zterm_input::get_window_bounds(wid).unwrap();
        let expect_bounds = |expected| {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while zterm_input::get_window_bounds(wid) != Some(expected) {
                if std::time::Instant::now() >= deadline {
                    panic!(
                        "expected {expected:?}, got {:?}",
                        zterm_input::get_window_bounds(wid)
                    );
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        };
        for from_dock in [true, false] {
            let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
            if from_dock {
                mgr.originally_minimized.insert((pid, wid));
            }
            let slot = compute_slot_rect(layout, 0).unwrap();
            assert!(mgr.place_once((pid, wid), slot));
            let mut assigned = [((pid, wid, String::new()), slot)];
            mgr.settle_assigned_os_bounds(&mut assigned);
            assert_ne!(zterm_input::get_window_bounds(wid).unwrap(), original);
            mgr.finish_stream_session();
            assert_eq!(zterm_input::get_window_bounds(wid).is_none(), from_dock);
            if from_dock {
                assert!(zterm_input::set_window_minimized(pid, wid, false));
            }
            expect_bounds(original);
        }

        // The last placement is cached, but the window was moved independently.
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let name = zterm_input::get_window_owner_name(wid).unwrap();
        mgr.registry.apps.insert(
            name.clone(),
            crate::stage_fsm::Registration {
                slot: 7,
                uses: 1,
                last_use: 1,
            },
        );
        let remembered = compute_slot_rect(layout, 7).unwrap();
        mgr.applied.insert((pid, wid), remembered);
        let captured = mgr.stage_and_focus_window(pid, wid).unwrap_or_else(|| {
            panic!(
                "failed to restore {remembered:?}, registry {:?}, observed {:?}",
                mgr.registry,
                mgr.app_registry[&(pid, wid)]
            );
        });
        assert_eq!(mgr.registry.apps[&name].slot, 7);
        assert_eq!(mgr.registry.apps[&name].uses, 1);
        expect_bounds(original);
        assert_eq!((captured.x, captured.y, captured.w, captured.h), original);
        mgr.finish_stream_session();
        expect_bounds(original);
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires an explicitly selected minimized macOS test window"]
    fn explicit_minimized_window_enters_free_cell_and_returns_to_dock() {
        let pid = std::env::var("ZTERM_QA_PID")
            .unwrap()
            .parse::<i32>()
            .unwrap();
        let wid = std::env::var("ZTERM_QA_WID")
            .unwrap()
            .parse::<u32>()
            .unwrap();
        assert!(zterm_input::get_window_bounds(wid).is_none());
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let slot = mgr
            .stage_and_focus_window(pid, wid)
            .expect("minimized target must become visible");
        assert_eq!((slot.x, slot.y), (0., TOP_MENU_MARGIN));
        assert!(zterm_input::get_window_owner_name(wid)
            .is_some_and(|name| mgr.registry.apps.contains_key(&name)));
        mgr.finish_stream_session();
        assert!(zterm_input::get_window_bounds(wid).is_none());
    }

    #[test]
    fn recover_only_displaced_selection_in_registered_last_cell() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let cell = compute_slot_rect(layout, 7).unwrap();
        let good = (cell.x, cell.y, cell.w, cell.h);
        let drift = (cell.x - 120., cell.y, cell.w, cell.h);
        let selected = [(12, 34, "ChatGPT".to_owned())];
        for (observed, key, expected) in [
            (Some(good), (12, 34), Some(good)),
            (Some(drift), (12, 34), Some(good)),
            (Some(drift), (12, 35), None),
            (Some(drift), (13, 34), None),
            (None, (12, 34), None),
        ] {
            let mut attempts = 0;
            let result = DesktopStageManager::confirm_registered_bounds(
                layout,
                cell,
                key,
                observed,
                &selected,
                |target| {
                    attempts += 1;
                    assert_eq!(target, cell);
                    Some(good)
                },
            );
            assert_eq!(result, expected);
            assert_eq!(
                attempts,
                usize::from(key == (12, 34) && observed == Some(drift))
            );
        }
        assert_eq!(
            DesktopStageManager::confirm_registered_bounds(
                layout,
                cell,
                (12, 34),
                Some(drift),
                &selected,
                |_| Some(drift)
            ),
            None
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn cancel_minimizes_best_effort_without_moving_bounds_or_poisoning_layouts() {
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default())));
        let before = (10.,20.,600.,800.);
        let moved = (90.,90.,900.,900.);
        let key = (-1,0);
        for (readback, dock) in [
            (Some(moved), true),
            (Some(moved), false),
            (Some(before), false),
            (None, false),
        ] {
            let mut pending = WorkspacePlacement::begin(&stage).unwrap();
            {
                let mut m = stage.lock().unwrap();
                m.originally_minimized.insert(key);
                m.desktop_before.insert(key, before);
            }
            let mut dock_called = false;
            let result = pending.rollback_with(|manager, k| {
                manager.restore_with(
                    k,
                    || readback,
                    |_| panic!("rollback must not write desktop bounds"),
                    || { dock_called = true; dock },
                    std::time::Duration::ZERO,
                )
            });
            assert_eq!(result, Ok(()));
            assert_eq!(dock_called, readback.is_some());
            {
                let m = stage.lock().unwrap();
                assert!(m.desktop_before.is_empty() && m.originally_minimized.is_empty());
                assert!(!m.has_failed_restore() && !m.has_pending_workspace());
            }
            assert!(pending.commit().is_ok());
        }
        // Subsequent placement commit succeeds cleanly after a rollback whose minimize returned false.
        let mut next = WorkspacePlacement::begin(&stage).unwrap();
        assert_eq!(next.commit(), Ok(()));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn restore_with_vanished_window_cleans_up_without_poisoning_future_commits() {
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default())));
        let before = (10.,20.,600.,800.);
        let key = (-1, 0);
        let mut pending = WorkspacePlacement::begin(&stage).unwrap();
        {
            let mut m = stage.lock().unwrap();
            m.originally_minimized.insert(key);
            m.desktop_before.insert(key, before);
            m.failed_restores.insert(key);
        }
        let result = pending.rollback_with(|manager, k| {
            manager.restore_with(k, || None, |_| panic!("vanished window must not write"), || panic!("vanished window must not minimize"), std::time::Duration::ZERO)
        });
        assert_eq!(result, Ok(()));
        let m = stage.lock().unwrap();
        assert!(m.desktop_before.is_empty() && m.originally_minimized.is_empty());
        assert!(!m.has_failed_restore() && !m.has_pending_workspace());
    }

    #[test]
    fn pending_stream_owns_rollback_until_confirmed_or_dropped() {
        use crate::workspace_attempt::Attempt;
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout,Default::default())));
        stage.lock().unwrap().registry.sequence = 7;
        let placement = WorkspacePlacement::begin(&stage).unwrap();
        let candidate = Attempt::new("b","start-b",Some(placement));
        stage.lock().unwrap().registry.sequence = 8;
        assert!(candidate.pending());
        assert!(stage.lock().unwrap().has_pending_workspace());
        assert!(WorkspacePlacement::begin(&stage).is_none());
        drop(candidate);
        let manager = stage.lock().unwrap();
        assert!(!manager.has_pending_workspace());
        assert_eq!(manager.registry.sequence,7);
    }

    #[test]
    fn workspace_rollback_preserves_old_registry_and_commits_only_after_confirmation() {
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout,Default::default())));
        stage.lock().unwrap().registry.sequence = 9;
        {
            let _preview = WorkspacePlacement::begin(&stage).unwrap();
            stage.lock().unwrap().registry.sequence = 11;
        }
        assert_eq!(stage.lock().unwrap().registry.sequence,9);
        let mut preview = WorkspacePlacement::begin(&stage).unwrap();
        stage.lock().unwrap().registry.sequence = 12;
        preview.commit().unwrap();
        assert_eq!(stage.lock().unwrap().registry.sequence,12);
    }

    #[test]
    fn transfer_fit_uses_remaining_space_at_fixed_origin() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let cell = compute_slot_rect(layout, layout.max_capacity()-1).unwrap();
        let origin = (cell.x+2., cell.y+1., 400., 500.);
        let (x,y,w,h) = DesktopStageManager::fit_transfer(layout,cell,origin,4.,3.).unwrap();
        assert_eq!((x,y),(origin.0,origin.1));
        assert_eq!(x+w,3840.);
        assert!((h-w*0.75).abs()<=1.);
        assert!(DesktopStageManager::fit_transfer(layout,cell,origin,0.,3.).is_none());
        assert!(DesktopStageManager::fit_transfer(layout,cell,(0.,TOP_MENU_MARGIN,400.,500.),4.,3.).is_none());
    }

    #[test]
    fn settled_window_must_stay_in_its_own_cell() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let first = compute_slot_rect(layout, 0).unwrap();
        assert!(DesktopStageManager::fits_cell(
            layout,
            first,
            (0., TOP_MENU_MARGIN, 900., 999.)
        ));
        assert!(!DesktopStageManager::fits_cell(
            layout,
            first,
            (0., TOP_MENU_MARGIN, 1121., 1000.)
        ));
        assert!(!DesktopStageManager::fits_cell(
            layout,
            compute_slot_rect(layout, 7).unwrap(),
            (2658., 37., 900., 1000.)
        ));
    }

    #[test]
    fn full_saved_table_reuses_absent_owner_before_visible_lru() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let none = HashSet::new();
        for i in 0..8 {
            mgr.assign_or_evict_slot_in_memory(50000 + i, 990000 + i as u32, &none)
                .unwrap();
        }
        mgr.app_registry.remove(&(50005, 990005));
        let (slot, _, _) = mgr
            .assign_or_evict_slot_in_memory(50008, 990008, &none)
            .unwrap();
        assert_eq!(slot, 5);
        assert_eq!(mgr.app_registry[&(50000, 990000)].slot_index, Some(0));
    }

    #[test]
    fn stale_first_slot_does_not_displace_seven_visible_owners() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let mut old = HashMap::from([("app:DevEco".to_owned(), 0), ("app:Closed".to_owned(), 5)]);
        for i in [0, 1, 2, 3, 4, 6, 7] {
            let r = compute_slot_rect(layout, i).unwrap();
            let key = (10000 + i as i32, 990000 + i as u32);
            mgr.register_window_if_missing(key.0, key.1, (r.x, r.y, r.w, r.h));
            let name = format!("Owner{i}");
            mgr.app_registry.get_mut(&key).unwrap().app_name = name.clone();
            old.insert(format!("app:{name}"), i);
        }
        mgr.registry = crate::stage_fsm::StageMemory::from_legacy(old);
        mgr.register_window_if_missing(11000, 991000, (100., 100., 1121., 1000.));
        mgr.app_registry.get_mut(&(11000, 991000)).unwrap().app_name = "DevEco".into();
        for _ in 0..3 {
            assert_eq!(
                mgr.assign_or_evict_slot_in_memory(11000, 991000, &HashSet::new())
                    .unwrap()
                    .0,
                5
            );
            assert_eq!(mgr.registry.apps["Owner0"].slot, 0);
            let placement = mgr.relayout_registry_in_memory();
            assert_eq!(placement.len(), 8);
            for (pid, wid, rect) in placement {
                let first = !mgr.applied.contains_key(&(pid, wid));
                assert_eq!(mgr.claim_placement((pid, wid), rect), first);
                assert!(!mgr.claim_placement((pid, wid), rect));
            }
        }
        mgr.finish_stream_session();
        assert_eq!(mgr.registry.apps["DevEco"].slot, 5);
        assert_eq!(mgr.registry.apps["Owner0"].slot, 0);
    }

    #[test]
    fn manual_layout_is_separate_from_registration_and_only_explicit_reset_forgets_it() {
        let layout = compute_stage_layout(0.0, 0.0, 1920.0, 1080.0, 800.0, 960.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        mgr.desktop_before
            .insert((10, 100), (24.0, 42.0, 880.0, 940.0));
        for _ in 0..2 {
            mgr.assign_or_evict_slot_in_memory(10, 100, &HashSet::new())
                .unwrap();
            mgr.relayout_registry_in_memory();
            assert_eq!(mgr.desktop_before[&(10, 100)], (24.0, 42.0, 880.0, 940.0));
        }
        mgr.reset_manual_positions();
        assert!(mgr.desktop_before.is_empty());
        assert_eq!(mgr.relayout_registry_in_memory().len(), 1);
    }

    #[test]
    fn computes_exact_10_12_layout_for_default_tiers_and_row_major_slots() {
        let cfg = StageFontTierConfig::default();
        assert_eq!(
            cfg.small,
            StageTierDimensions {
                width: 900.0,
                height: 1000.0
            }
        );
        assert_eq!(
            cfg.medium,
            StageTierDimensions {
                width: 720.0,
                height: 800.0
            }
        );
        assert_eq!(
            cfg.large,
            StageTierDimensions {
                width: 540.0,
                height: 600.0
            }
        );
        assert!(!cfg.atlas_primary_secondary_scaling);
        assert_eq!(
            cfg.atlas_bandwidth_strategy,
            crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps
        );

        // Small/standard (900x1000) on 3840x2160 -> 4 cols x 2 rows = 8 capacity
        let layout = compute_stage_layout(
            0.0,
            0.0,
            3840.0,
            2160.0,
            cfg.small.width,
            cfg.small.height,
        );
        assert_eq!((layout.slot_w, layout.slot_h), (900.0, 1000.0));
        assert_eq!(
            (layout.cols_per_row, layout.rows, layout.max_capacity()),
            (4, 2, 8)
        );

        // Switching font tier keeps slot (x, y) fixed and scales only window (w, h)
        let mut mgr = DesktopStageManager::with_test_layout(layout, cfg);
        let s1 = compute_slot_rect(layout, 1).unwrap();
        mgr.config.active_tier = StageFontTier::Small;
        let r_small = mgr.window_rect_for_slot(s1);
        mgr.config.active_tier = StageFontTier::Medium;
        let r_med = mgr.window_rect_for_slot(s1);
        mgr.config.active_tier = StageFontTier::Large;
        let r_large = mgr.window_rect_for_slot(s1);
        assert_eq!((r_small.x, r_small.y, r_small.w, r_small.h), (s1.x, s1.y, 900.0, 1000.0));
        assert_eq!((r_med.x, r_med.y, r_med.w, r_med.h), (s1.x, s1.y, 720.0, 800.0));
        assert_eq!((r_large.x, r_large.y, r_large.w, r_large.h), (s1.x, s1.y, 540.0, 600.0));

        // Legacy JSON config migrates cleanly to Small/Medium/Large with scaling enabled
        let legacy: StageFontTierConfig = serde_json::from_str(
            r#"{"active_tier":"standard","standard":{"width":900,"height":1000},"large":{"width":600,"height":720},"xlarge":{"width":400,"height":480}}"#,
        )
        .expect("legacy config must deserialize");
        assert_eq!(legacy.active_tier, StageFontTier::Small);
        assert_eq!(legacy.small, StageTierDimensions { width: 900.0, height: 1000.0 });
        assert_eq!(legacy.medium, StageTierDimensions { width: 600.0, height: 720.0 });
        assert_eq!(legacy.large, StageTierDimensions { width: 400.0, height: 480.0 });
        assert!(legacy.atlas_primary_secondary_scaling);

        // Row 0 left-to-right, then row 1 left-to-right, no modulo wrap
        let s0 = compute_slot_rect(layout, 0).unwrap();
        let s3 = compute_slot_rect(layout, 3).unwrap();
        let s4 = compute_slot_rect(layout, 4).unwrap();
        assert_eq!((s0.row, s0.col), (0, 0));
        assert_eq!((s3.row, s3.col), (0, 3));
        assert_eq!((s4.row, s4.col), (1, 0));
        assert!(compute_slot_rect(layout, 8).is_none());
    }

    #[test]
    fn evicts_least_recently_used_app_when_full_and_keeps_overflow_unstaged_on_relayout() {
        // 2x1 desktop (capacity = 2)
        let layout = compute_stage_layout(0.0, 0.0, 1700.0, 1020.0, 800.0, 960.0);
        assert_eq!(layout.max_capacity(), 2);

        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // App A -> slot 0, App B -> slot 1
        let (slot_a, _, ev_a) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        let (slot_b, _, ev_b) = mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        assert_eq!((slot_a, ev_a), (0, None));
        assert_eq!((slot_b, ev_b), (1, None));

        // Re-select App A so App B becomes the least recently used (LRU)
        let (slot_a2, _, ev_a2) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        assert_eq!((slot_a2, ev_a2), (0, None));

        // Select App C (unstaged) -> must evict App B (LRU) and take slot 1
        let (slot_c, _, ev_c) = mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();
        assert_eq!((slot_c, ev_c), (1, Some((20, 200))));
        assert_eq!(mgr.app_registry.get(&(20, 200)).unwrap().slot_index, None);

        // A manual layout cannot re-register a victim.
        let placed = mgr.relayout_registry_in_memory();
        assert_eq!(placed.len(), 2);
        assert_eq!(
            (placed[0].0, placed[0].1, placed[0].2.row, placed[0].2.col),
            (10, 100, 0, 0)
        );
        assert_eq!(
            (placed[1].0, placed[1].1, placed[1].2.row, placed[1].2.col),
            (30, 300, 0, 1)
        );
        assert_eq!(mgr.app_registry.get(&(20, 200)).unwrap().slot_index, None);
        mgr.app_registry.remove(&(30, 300));
        assert_eq!(mgr.relayout_registry_in_memory().len(), 1);
        assert_eq!(mgr.app_registry[&(20, 200)].slot_index, None);
    }

    #[test]
    fn historical_position_table_keeps_fixed_slots_without_shuffling() {
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, 900.0, 1000.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // Assign App A -> slot 0, App B -> slot 1, App C -> slot 2
        let (sa, _, _) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        let (sb, _, _) = mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        let (sc, _, _) = mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();
        assert_eq!((sa, sb, sc), (0, 1, 2));

        // Close App A (slot 0 becomes empty). Fixed-slot packing must keep B in slot 1 and C in slot 2!
        mgr.app_registry.remove(&(10, 100));
        let placed = mgr.relayout_registry_in_memory();
        assert_eq!(placed.len(), 2);
        assert_eq!((placed[0].0, placed[0].1, placed[0].2.col), (20, 200, 1));
        assert_eq!((placed[1].0, placed[1].1, placed[1].2.col), (30, 300, 2));

        // When App B leaves and returns while slot 0 is still empty, it returns to its historical slot 1!
        mgr.app_registry.remove(&(20, 200));
        let (sb_return, _, _) = mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        assert_eq!(sb_return, 1);
    }

    #[test]
    fn session_keeps_one_reservation_per_app_even_after_all_windows_close() {
        let layout = compute_stage_layout(0.0, 0.0, 1700.0, 1020.0, 800.0, 960.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();
        for wid in [100, 101, 102] {
            mgr.register_window_if_missing(10, wid, (5.0, 8.0, 400.0, 440.0));
            mgr.app_registry.get_mut(&(10, wid)).unwrap().app_name = "Editor".into();
            let (slot, rect, victim) = mgr.assign_or_evict_slot_in_memory(10, wid, &none).unwrap();
            assert_eq!(
                (slot, rect.x, rect.y, victim),
                (0, 0.0, TOP_MENU_MARGIN, None)
            );
        }
        mgr.app_registry.clear();
        assert_eq!(
            mgr.assign_or_evict_slot_in_memory(20, 201, &none)
                .unwrap()
                .0,
            1
        );
        mgr.register_window_if_missing(30, 301, (0.0, 0.0, 400.0, 440.0));
        mgr.app_registry.get_mut(&(30, 301)).unwrap().app_name = "Editor".into();
        assert_eq!(
            mgr.assign_or_evict_slot_in_memory(30, 301, &none)
                .unwrap()
                .0,
            0
        );
    }

    #[test]
    fn full_desktop_observation_keeps_unregistered_chrome_in_its_live_cell() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let mut visible = Vec::new();
        for i in 0..8 {
            let key = (90000 + i as i32, 990000 + i as u32);
            visible.push(key);
            let cell = compute_slot_rect(layout, i).unwrap();
            mgr.register_window_if_missing(key.0, key.1, (cell.x, cell.y, cell.w, cell.h));
            let name = if i == 2 {
                "Chrome".to_owned()
            } else {
                format!("app{i}")
            };
            mgr.app_registry.get_mut(&key).unwrap().app_name = name.clone();
            let owner = if i == 2 { "closed".to_owned() } else { name };
            mgr.registry.apps.insert(
                owner,
                crate::stage_fsm::Registration {
                    slot: i,
                    last_use: 0,
                    uses: 1,
                },
            );
        }
        let before = mgr.registry.apps.clone();
        let mut conflict = WINDOW_RULES.to_vec();
        conflict.extend_from_slice(WINDOW_RULES);
        let selection = [(visible[0].0, visible[0].1, String::new())];
        assert!(mgr
            .stage_with_rules(
                &selection,
                &selection,
                &[],
                Some((&visible, HashSet::new())),
                &conflict
            )
            .is_none());
        assert_eq!(mgr.registry.apps, before);
        let mut cell_conflict = CELL_RULES.to_vec();
        cell_conflict.push(CELL_RULES[0]);
        assert!(mgr
            .observe_with_rules(&visible, HashSet::from([visible[0]]), &cell_conflict)
            .is_none());
        assert!(mgr.protected.is_empty());
        assert_eq!(mgr.registry.apps, before);
        for target in [0, 7, 1, 7] {
            mgr.sync_visible_windows(&visible, &[visible[target]]);
            assert_eq!(mgr.snapshot_json()["minimizedCount"], 0);
            assert!(mgr.applied.is_empty());
            assert_eq!(mgr.registry.apps["Chrome"].slot, 2);
            assert!(!mgr.registry.apps.contains_key("closed"));
        }
        let left = mgr.app_registry[&visible[1]].current_x;
        let right = mgr.app_registry[&visible[2]].current_x;
        mgr.app_registry.get_mut(&visible[2]).unwrap().current_x = left;
        mgr.app_registry.get_mut(&visible[1]).unwrap().current_x = right;
        mgr.sync_visible_windows(&visible, &[visible[0]]);
        assert_eq!(mgr.registry.apps["Chrome"].slot, 1);
        assert_eq!(mgr.registry.apps["app1"].slot, 2);
        assert!(mgr.applied.is_empty());
    }

    #[test]
    fn switching_and_refreshing_leaves_off_grid_windows_alone() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let visible = [(90001, 990001), (90002, 990002), (90003, 990003)];
        for &key in &visible {
            mgr.register_window_if_missing(key.0, key.1, (43., 71., 1300., 1080.));
        }
        for key in visible {
            mgr.sync_visible_windows(&visible, &[key]);
            assert!(mgr.applied.is_empty());
            assert!(mgr.desktop_before.is_empty());
        }
        mgr.finish_stream_session();
        assert!(mgr.app_registry.is_empty());
    }

    #[test]
    fn closing_and_reopening_app_with_new_pid_wid_restores_exact_fixed_slot() {
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, 900.0, 1000.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // Slot 0 = Chrome, Slot 1 = Antigravity, Slot 2 = ChatGPT
        mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        mgr.register_window_if_missing(20, 200, (0.0, 0.0, 900.0, 1000.0));
        mgr.app_registry.get_mut(&(20, 200)).unwrap().app_name = "Antigravity".to_string();
        mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();

        // User closes Antigravity (pid=20, wid=200 disappears) and reopens it with NEW pid=99, wid=999
        mgr.app_registry.remove(&(20, 200));
        mgr.app_registry.insert(
            (99, 999),
            GlobalAppWindowEntry {
                pid: 99,
                window_id: 999,
                app_name: "Antigravity".to_string(),
                current_x: 0.0,
                current_y: 0.0,
                current_w: 900.0,
                current_h: 1000.0,
                slot_index: None,
                last_used_seq: 0,
            },
        );
        // Must restore Antigravity back to its exact fixed slot 1 (NOT slot 3 at the end!)
        let (restored_slot, _, _) = mgr.assign_or_evict_slot_in_memory(99, 999, &none).unwrap();
        assert_eq!(restored_slot, 1);
    }

    #[test]
    fn detects_self_occlusion_and_rejects_overlapping_or_out_of_bounds_layouts() {
        let layout = compute_stage_layout(0.0, 25.0, 2560.0, 1415.0, 900.0, 1000.0);
        // Adjacent non-overlapping windows fit cleanly
        let clean = vec![
            (layout.main_x, layout.main_y, 900.0, 1000.0),
            (layout.main_x + 908.0, layout.main_y, 900.0, 1000.0),
        ];
        assert!(!DesktopStageManager::has_any_window_overlap(&clean));
        assert!(DesktopStageManager::windows_fit_without_occlusion(
            layout, &clean
        ));

        // Self-occluding windows (e.g. window 1 forced wider than slot_w and overlapping window 2)
        let overlapping = vec![
            (layout.main_x, layout.main_y, 1200.0, 1000.0),
            (layout.main_x + 908.0, layout.main_y, 900.0, 1000.0),
        ];
        assert!(DesktopStageManager::has_any_window_overlap(&overlapping));
        assert!(!DesktopStageManager::windows_fit_without_occlusion(
            layout,
            &overlapping
        ));

        // Out-of-bounds window fails fit check
        let oob = vec![
            (layout.main_x, layout.main_y, 900.0, 1000.0),
            (
                layout.main_x + layout.main_w - 400.0,
                layout.main_y,
                900.0,
                1000.0,
            ),
        ];
        assert!(!DesktopStageManager::windows_fit_without_occlusion(
            layout, &oob
        ));
    }

    #[test]
    fn re_arranges_selected_window_when_size_or_position_drifts_from_registered_slot() {
        let layout = compute_stage_layout(0.0, 25.0, 2560.0, 1415.0, 900.0, 1000.0);
        let mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let slot0 = compute_slot_rect(layout, 0).unwrap();
        let drifted = (slot0.x + 120.0, slot0.y + 40.0, 720.0, 800.0);
        // Without a registered/aligned slot matching current bounds, selection rules require PlaceSelected.
        assert!(!mgr.matches_registered_slot((42, 420), 420));
        let drifted_aligned =
            (drifted.0 - slot0.x).abs() <= 4.0 && (drifted.2 - slot0.w).abs() <= 4.0;
        assert!(!drifted_aligned);
        let rule = FlagRowPolicy { rules: WINDOW_RULES }.decide([true, true]).unwrap();
        assert_eq!(rule, StreamPlacement::PlaceSelected);
        let capture_rule = FlagRowPolicy { rules: WINDOW_RULES }.decide([true, false]).unwrap();
        assert_eq!(capture_rule, StreamPlacement::CaptureHere);
    }

    #[test]
    fn concurrent_candidates_for_same_conn_share_pending_workspace_transaction() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default()),
        ));
        stage.lock().unwrap().registry.sequence = 3;

        let mut first = WorkspacePlacement::begin_for_conn(&stage, 6).expect("first conn=6");
        let mut second = WorkspacePlacement::begin_for_conn(&stage, 6).expect("second conn=6");
        assert!(WorkspacePlacement::begin_for_conn(&stage, 7).is_none());
        assert!(WorkspacePlacement::begin(&stage).is_none());
        assert!(stage.lock().unwrap().has_pending_workspace());
        assert!(stage.lock().unwrap().is_pending_workspace_owned_by(6));

        stage.lock().unwrap().registry.sequence = 9;
        first.commit().expect("first commit");
        assert!(stage.lock().unwrap().has_pending_workspace());
        second.commit().expect("second commit");
        assert!(!stage.lock().unwrap().has_pending_workspace());
        assert_eq!(stage.lock().unwrap().registry.sequence, 9);

        // Rolling back both concurrent candidates restores the base registry only after both exit.
        let p1 = WorkspacePlacement::begin_for_conn(&stage, 6).expect("reopen first");
        let p2 = WorkspacePlacement::begin_for_conn(&stage, 6).expect("reopen second");
        stage.lock().unwrap().registry.sequence = 14;
        drop(p1);
        assert!(stage.lock().unwrap().has_pending_workspace());
        assert_eq!(stage.lock().unwrap().registry.sequence, 14);
        drop(p2);
        assert!(!stage.lock().unwrap().has_pending_workspace());
        assert_eq!(stage.lock().unwrap().registry.sequence, 9);
    }

