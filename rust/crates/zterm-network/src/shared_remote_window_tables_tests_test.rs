
    use super::*;

    #[test]
    fn boolean_tables_are_unique_and_total() {
        for bits in 0..(1u32 << 4) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0];
            thumbnail_projection_should_skip(f).unwrap();
            resolve_stream_visibility(f).unwrap();
        }
        for bits in 0..(1u32 << 2) {
            let f = [(bits & 1) != 0, (bits & 2) != 0];
            stage_side_gutter_side_rails(f).unwrap();
            resolve_display_app_mover(f).unwrap();
            atlas_focus_uv_crop_enabled(f).unwrap();
            validate_virtual_display_size(f).unwrap();
            source_picker_visible_kinds(f).unwrap();
            source_picker_show_shared_group(f).unwrap();
        }
        for bits in 0..(1u32 << 3) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0];
            resolve_focus_canvas_backend(f).unwrap();
            resolve_source_picker_launcher(f).unwrap();
            resolve_remote_audio_command(f).unwrap();
        }
        for bits in 0..(1u32 << 5) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0, (bits & 16) != 0];
            resolve_app_stream_routing(f).unwrap();
        }
        // Normalized facts: gameMode=off, or gameMode=on with exactly one path kind.
        for kind in 0..6usize {
            let mut f = [false; 6];
            if kind < 5 {
                f[0] = true;
                f[1 + kind] = true;
            }
            resolve_game_mode_profile(f).unwrap();
        }
        resolve_game_mode_capture_policy([true]).unwrap();
        resolve_game_mode_capture_policy([false]).unwrap();
        for bits in 0..(1u32 << 4) {
            let f = [(bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0];
            resolve_virtual_control_tap_action(f).unwrap();
            resolve_virtual_control_drag_mode(f).unwrap();
        }
    }

    #[test]
    fn representative_decisions_match_shared_contract() {
        assert_eq!(resolve_focus_canvas_backend([false, true, true]).unwrap(), FocusCanvasBackend::WebGl2);
        assert_eq!(resolve_focus_canvas_backend([true, true, true]).unwrap(), FocusCanvasBackend::TwoD);
        assert_eq!(resolve_display_app_mover([true, true]).unwrap().mode, "virtual-display");
        assert_eq!(resolve_display_app_mover([true, false]).unwrap().mode, "physical-display");
        assert_eq!(resolve_display_app_mover([false, false]).unwrap().mode, "hidden");
        assert_eq!(resolve_app_stream_routing([false, false, true, false, true]).unwrap(), AppStreamRoutingAction::StandaloneVirtualDisplay);
        assert_eq!(resolve_remote_audio_command([true, true, false]).unwrap(), RemoteAudioCommand::Start);
        assert_eq!(resolve_remote_audio_command([true, false, true]).unwrap(), RemoteAudioCommand::Stop);
        assert_eq!(resolve_remote_audio_command([false, true, true]).unwrap(), RemoteAudioCommand::None);
        assert_eq!(resolve_stream_visibility([true, false, true, false]).unwrap().delivery_mode, StreamVisibilityMode::PreviewVisible);
        assert_eq!(resolve_stream_visibility([true, false, false, true]).unwrap().delivery_mode, StreamVisibilityMode::Active);
        assert_eq!(resolve_game_mode_profile([true, true, false, false, false, false]).unwrap().default_fps, 120);
        assert_eq!(resolve_game_mode_profile([true, false, false, false, true, false]).unwrap().default_fps, 30);
        assert_eq!(resolve_game_mode_profile([false, true, false, false, false, false]).unwrap().default_fps, 60);
        assert!(!resolve_game_mode_profile([false, true, false, false, false, false]).unwrap().force_hardware_keyboard);
        assert!(resolve_game_mode_capture_policy([true]).unwrap().cap_to_target_display);
        assert!(!resolve_game_mode_capture_policy([false]).unwrap().cap_to_target_display);
        assert_eq!(resolve_virtual_control_tap_action([false, true, false, false]).unwrap(), VirtualControlTapAction::KeySequence);
        assert_eq!(resolve_virtual_control_drag_mode([false, false, true, false]).unwrap(), VirtualControlDragMode::WidgetLocal);
        assert!(atlas_focus_uv_crop_enabled([true, false]).unwrap() == false);
        assert!(source_picker_show_shared_group([true, true]).unwrap());
    }

