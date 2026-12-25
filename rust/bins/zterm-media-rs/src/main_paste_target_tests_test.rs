
    use super::*;
    #[test]
    fn host_paste_shortcut_forces_ctrl_v_on_non_macos() {
        assert!(decide_host_paste_use_ctrl(false, false));
        assert!(decide_host_paste_use_ctrl(false, true));
        assert!(decide_host_paste_use_ctrl(true, true));
        assert!(!decide_host_paste_use_ctrl(true, false));
    }
    #[test]
    fn direct_capture_and_desktop_stage_switch_tables() {
        // Windows direct single-window stream: staged_slots is empty, encoder_key matches (pid, wid).
        assert!(decide_target_already_in_capture(false, false, true));
        assert!(decide_target_already_in_capture(true, false, true));
        // Staged/atlas stream requires both requested_windows and staged_slots match.
        assert!(decide_target_already_in_capture(true, true, false));
        assert!(!decide_target_already_in_capture(true, false, false));
        assert!(!decide_target_already_in_capture(false, true, false));
        assert!(!decide_target_already_in_capture(false, false, false));
        // DesktopStageManager sourceRect hot-switch is disabled for Windows single-window streams.
        assert!(!decide_desktop_stage_switch_eligible(true, true, true));
        assert!(decide_desktop_stage_switch_eligible(true, false, true));
        assert!(!decide_desktop_stage_switch_eligible(false, false, true));
        assert!(!decide_desktop_stage_switch_eligible(true, false, false));
    }
    #[test]
    fn rejects_inactive_stream_and_mismatched_target() {
        let streams = vec![PasteStreamSnapshot {
            stream_id: "rw-1".to_string(),
            target_id: "app-window:42:100".to_string(),
            focused_pid: 42,
            focused_window_id: 100,
            encoder_target_pid: 42,
            encoder_target_window_id: 100,
            staged_slots: vec![("app-window:42:100".to_string(), 42, 100)],
        }];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(Some("rw-1"), Some("app-window:42:100"), &streams),
            Ok(ResolvedMediaPasteTarget::AppWindow { pid: 42, window_id: 100, verify_os_window: false })
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(Some("rw-1"), None, &streams),
            Ok(ResolvedMediaPasteTarget::AppWindow { pid: 42, window_id: 100, verify_os_window: false })
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(Some("rw-stale"), Some("app-window:55:202"), &streams),
            Ok(ResolvedMediaPasteTarget::AppWindow { pid: 55, window_id: 202, verify_os_window: true })
        );
        assert!(resolve_media_paste_target_from_snapshots(Some("rw-stale"), Some("desktop:main"), &streams).is_err());
        assert!(resolve_media_paste_target_from_snapshots(Some("rw-stale"), Some("app-window:0:display:virtual:800x1000"), &streams).is_err());
        assert!(resolve_media_paste_target_from_snapshots(Some("rw-1"), Some("unknown-slot"), &streams).is_err());

        let vdisp_streams = vec![PasteStreamSnapshot {
            stream_id: "rw-vdisp".to_string(),
            target_id: "app-window:0:display:virtual:800x1000".to_string(),
            focused_pid: 0,
            focused_window_id: 0,
            encoder_target_pid: 0,
            encoder_target_window_id: 0,
            staged_slots: vec![],
        }];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-vdisp"),
                Some("app-window:0:display:virtual:800x1000"),
                &vdisp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                None,
                Some("app-window:0:display:virtual:800x1000"),
                &vdisp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-old"),
                Some("app-window:0:display:virtual:800x1000"),
                &vdisp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );

        let disp_streams = vec![PasteStreamSnapshot {
            stream_id: "rw-disp".to_string(),
            target_id: "app-window:0:display:1".to_string(),
            focused_pid: 0,
            focused_window_id: 0,
            encoder_target_pid: 0,
            encoder_target_window_id: 0,
            staged_slots: vec![],
        }];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-disp"),
                Some("app-window:0:display:1"),
                &disp_streams,
            ),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );

        let focused_vdisp_streams = vec![PasteStreamSnapshot {
            stream_id: "rw-vdisp-focused".to_string(),
            target_id: "app-window:0:display:virtual:800x1000".to_string(),
            focused_pid: 57776,
            focused_window_id: 1836840,
            encoder_target_pid: 0,
            encoder_target_window_id: 0,
            staged_slots: vec![],
        }];
        let expected_app = Ok(ResolvedMediaPasteTarget::AppWindow {
            pid: 57776,
            window_id: 1836840,
            verify_os_window: false,
        });
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-vdisp-focused"),
                Some("app-window:0:display:virtual:800x1000"),
                &focused_vdisp_streams,
            ),
            expected_app
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                None,
                Some("app-window:0:display:virtual:800x1000"),
                &focused_vdisp_streams,
            ),
            expected_app
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-old"),
                Some("app-window:0:display:virtual:800x1000"),
                &focused_vdisp_streams,
            ),
            expected_app
        );
    }

    #[test]
    fn untargeted_paste_keeps_current_os_focus_instead_of_hijacking_phone_stream() {
        let streams = vec![
            PasteStreamSnapshot {
                stream_id: "rw-phone".to_string(),
                target_id: "app-window:4064:9617".to_string(),
                focused_pid: 4064,
                focused_window_id: 9617,
                encoder_target_pid: 4064,
                encoder_target_window_id: 9617,
                staged_slots: vec![("app-window:4064:9617".to_string(), 4064, 9617)],
            },
            PasteStreamSnapshot {
                stream_id: "rw-mac-desktop".to_string(),
                target_id: "app-window:0:display:4".to_string(),
                focused_pid: 0,
                focused_window_id: 0,
                encoder_target_pid: 0,
                encoder_target_window_id: 0,
                staged_slots: vec![],
            },
        ];
        assert_eq!(
            resolve_media_paste_target_from_snapshots(None, None, &streams),
            Ok(ResolvedMediaPasteTarget::DesktopOrCurrentFocus)
        );
        assert_eq!(
            resolve_media_paste_target_from_snapshots(
                Some("rw-phone"),
                Some("app-window:4064:9617"),
                &streams,
            ),
            Ok(ResolvedMediaPasteTarget::AppWindow {
                pid: 4064,
                window_id: 9617,
                verify_os_window: false,
            })
        );
    }

    #[test]
    fn encoder_group_kind_table_covers_all_variants() {
        assert_eq!(classify_encoder_group_kind(true, false), "display");
        assert_eq!(classify_encoder_group_kind(true, true), "display");
        assert_eq!(classify_encoder_group_kind(false, true), "app-group");
        assert_eq!(classify_encoder_group_kind(false, false), "standalone-app");
    }

    #[test]
    fn quality_keyframe_trigger_snaps_on_resume_or_preview_promotion() {
        assert_eq!(
            resolve_quality_keyframe_op(true, 150_000, 1, 8_000_000, 60, false),
            QualityKeyframeOp::ForceKeyframe
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 800_000, 8, 8_000_000, 60, false),
            QualityKeyframeOp::ForceKeyframe
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 8_000_000, 60, 800_000, 8, false),
            QualityKeyframeOp::KeepGop
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 8_000_000, 60, 8_000_000, 60, false),
            QualityKeyframeOp::KeepGop
        );
        assert_eq!(
            resolve_quality_keyframe_op(false, 150_000, 1, 800_000, 8, true),
            QualityKeyframeOp::KeepGop
        );
    }

