
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn transfer_canvas_uses_original_budget_across_repeated_rotations() {
        let budget = (1920, 1080);
        assert_eq!(fit_canvas(budget, 390., 844.), (498, 1080));
        assert_eq!(fit_canvas(budget, 1280., 800.), (1728, 1080));
        assert_eq!(fit_canvas(budget, 1920., 1080.), budget);
        assert_eq!(fit_canvas(budget, 0., 0.), budget);
    }

    #[test]
    fn covers_same_window_set_matches_regardless_of_geometry_or_order() {
        let existing = [[10, 100, 0, 0, 600, 800], [20, 200, 600, 0, 600, 800]];
        let reordered_resized = [[20, 200, 0, 0, 500, 700], [10, 100, 500, 0, 500, 700]];
        let different_window = [[10, 100, 0, 0, 600, 800], [20, 201, 600, 0, 600, 800]];
        let subset = [[10, 100, 0, 0, 600, 800]];
        assert!(covers_same_window_set(&existing, &reordered_resized));
        assert!(!covers_same_window_set(&existing, &different_window));
        assert!(!covers_same_window_set(&existing, &subset));
    }

    #[test]
    fn covers_superset_window_set_allows_subsets_and_rejects_missing_members() {
        let existing = [
            [10, 100, 0, 0, 600, 800],
            [20, 200, 600, 0, 600, 800],
            [30, 300, 0, 800, 600, 800],
            [40, 400, 600, 800, 600, 800],
        ];
        assert!(covers_superset_window_set(&existing, &existing));
        assert!(covers_superset_window_set(
            &existing,
            &[[30, 300, 0, 0, 500, 500], [10, 100, 500, 0, 500, 500]]
        ));
        assert!(!covers_superset_window_set(
            &existing,
            &[[10, 100, 0, 0, 600, 800], [99, 999, 600, 0, 600, 800]]
        ));
        assert!(!covers_superset_window_set(&existing, &[]));
        assert!(covers_superset_window_pairs(&existing, &[(10, 100), (40, 400)]));
        assert!(!covers_superset_window_pairs(&existing, &[(10, 100), (50, 500)]));
        assert!(!covers_superset_window_pairs(&existing, &[]));
    }

    #[test]
    fn mac_capture_vt_never_sets_queue_depth_one() {
        let swift = include_str!("../native/capture_vt.swift");
        assert!(
            !swift.contains("cfg.queueDepth = 1"),
            "SCStreamConfiguration.queueDepth = 1 starves the IOSurface pool whenever lastSingleFrame/frames[i] retains a CVPixelBuffer"
        );
    }

    #[test]
    fn mac_display_wake_policy_uses_declared_priority() {
        let facts = MacDisplayWakeDecisionFacts {
            needs_explicit_display: false,
            has_crop_stage: true,
            needs_window_only: false,
            display_present_and_awake: false,
            window_present: true,
            host_display_awake: false,
            attempt: 11,
            max_wake_attempts: 12,
        };
        assert_eq!(resolve_mac_display_wake_decision(facts),
            MacDisplayWakeApprovedAction::WakeAndRetryShareableContent);
        const SWAPPED_WAKE_RULES: &[MacDisplayWakeDecisionSpecRow] = &[
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[0],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[1],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[3],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[2],
            MAC_DISPLAY_CAPTURE_WAKE_DECISION_SPEC[4],
        ];
        assert_eq!(resolve_wake_with(SWAPPED_WAKE_RULES, facts),
            Ok(MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter));
        assert_eq!(resolve_wake_with(&[], facts), Err("TABLE_NO_MATCH".to_string()));
    }

    #[test]
    fn mac_display_wake_policy_wakes_sleeping_display_and_preserves_explicit_display_identity() {
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: true,
                has_crop_stage: false,
                needs_window_only: false,
                display_present_and_awake: true,
                window_present: false,
                host_display_awake: true,
                attempt: 0,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::OpenDisplayFilter
        );
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: true,
                has_crop_stage: false,
                needs_window_only: false,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: false,
                attempt: 3,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::WakeAndRetryShareableContent
        );
        // Explicit display must reject (never substitute another display/window) if absent after wake budget
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: true,
                has_crop_stage: false,
                needs_window_only: false,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: false,
                attempt: 12,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::RejectUnavailableSource
        );
        // Cropped app-window stream falls back to headless window filter only when no physical display exists after wake budget
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: false,
                has_crop_stage: true,
                needs_window_only: false,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: false,
                attempt: 12,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::OpenHeadlessWindowFilter
        );
        assert_eq!(
            resolve_mac_display_wake_decision(MacDisplayWakeDecisionFacts {
                needs_explicit_display: false,
                has_crop_stage: false,
                needs_window_only: true,
                display_present_and_awake: false,
                window_present: true,
                host_display_awake: true,
                attempt: 0,
                max_wake_attempts: 12,
            }),
            MacDisplayWakeApprovedAction::OpenWindowFilter
        );
    }

    #[test]
    fn mac_window_capture_filter_policy_requires_on_screen_contained_awake_display() {
        assert_eq!(
            resolve_mac_window_capture_filter(MacWindowCaptureFilterFacts {
                window_on_screen: true,
                display_available: true,
                window_within_display: true,
                display_awake: true,
            }),
            MacWindowCaptureFilterMode::DisplayIncludingWindow
        );
        assert_eq!(
            zterm_window_capture_filter_mode(true, true, true, true),
            MacWindowCaptureFilterMode::DisplayIncludingWindow
        );
        for (facts, label) in [
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: false,
                    display_available: true,
                    window_within_display: true,
                    display_awake: true,
                },
                "off-screen window",
            ),
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: true,
                    display_available: false,
                    window_within_display: true,
                    display_awake: true,
                },
                "missing display",
            ),
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: true,
                    display_available: true,
                    window_within_display: false,
                    display_awake: true,
                },
                "window spans outside display",
            ),
            (
                MacWindowCaptureFilterFacts {
                    window_on_screen: true,
                    display_available: true,
                    window_within_display: true,
                    display_awake: false,
                },
                "asleep display",
            ),
        ] {
            assert_eq!(
                resolve_mac_window_capture_filter(facts),
                MacWindowCaptureFilterMode::DesktopIndependentWindow,
                "expected fallback for {label}"
            );
        }
    }

    #[test]
    fn remote_activity_wake_cooldown_throttles_bursts() {
        let atom = AtomicU64::new(0);
        assert!(should_emit_throttled_wake(&atom, 10_000, 2000));
        assert!(!should_emit_throttled_wake(&atom, 10_500, 2000));
        assert!(!should_emit_throttled_wake(&atom, 11_999, 2000));
        assert!(should_emit_throttled_wake(&atom, 12_000, 2000));
    }

    #[test]
    fn latest_frame_slot_preserves_idr_and_p_frame_order_without_dropping_idr() {
        let slot = LatestFrameSlot::new();
        slot.push(EncodedFrame {
            data: Bytes::from_static(b"idr"),
            pts_us: 1,
            is_keyframe: true,
            width: 100,
            height: 100,
        });
        slot.push(EncodedFrame {
            data: Bytes::from_static(b"p1"),
            pts_us: 2,
            is_keyframe: false,
            width: 100,
            height: 100,
        });
        assert_eq!(slot.dropped_count(), 0);
        let first = slot.take_blocking(|| unreachable!()).unwrap();
        assert_eq!(first.pts_us, 1);
        assert!(first.is_keyframe);
        let second = slot.take_blocking(|| unreachable!()).unwrap();
        assert_eq!(second.pts_us, 2);
        assert!(!second.is_keyframe);
    }

    #[test]
    #[ignore = "requires interactive macOS Screen Recording permission"]
    fn captures_and_encodes_4k_h264_hardware() {
        let (session, slot) = CaptureVtSession::start(CaptureConfig {
            codec: VideoCodec::H264,
            width: 3840,
            height: 2160,
            fps: 30,
            bitrate_bps: 16_000_000,
            keyframe_interval_sec: 4,
            target_pid: 0,
            target_window_id: 0,
            target_display_id: 0,
            crop_x: 0.0,
            crop_y: 0.0,
            crop_w: 0.0,
            crop_h: 0.0,
            shows_cursor: false,
            game_mode: false,
            audio_enabled: false,
            is_lan_direct: true,
            on_audio: None,
        })
        .unwrap();

        let deadline = Instant::now() + Duration::from_secs(3);
        let mut frames = 0usize;
        let mut keyframes = 0usize;
        let mut total_bytes = 0usize;
        while Instant::now() < deadline && frames < 30 {
            if let Some(f) = slot.take_blocking(|| session.force_keyframe()) {
                frames += 1;
                if f.is_keyframe {
                    keyframes += 1;
                }
                total_bytes += f.data.len();
                assert!(f.data.starts_with(&[0, 0, 0, 1]));
                if frames == 5 {
                    session.update_encoding(8_000_000, 60, 2, true);
                }
            }
        }
        assert!(frames > 0, "expected encoded frames, err={:?}", session.last_error());
        assert!(keyframes >= 1);
        println!("4K H264 VT encoded {frames} frames ({keyframes} keyframes), avg {} KB/frame", total_bytes / frames / 1024);
    }

    fn extract_swift_func_body<'a>(source: &'a str, signature_prefix: &str) -> &'a str {
        let start = source
            .find(signature_prefix)
            .unwrap_or_else(|| panic!("missing Swift function `{signature_prefix}`"));
        let rest = &source[start..];
        let open = rest
            .find('{')
            .unwrap_or_else(|| panic!("missing opening brace for `{signature_prefix}`"));
        let bytes = rest.as_bytes();
        let mut depth = 0i32;
        let mut end = rest.len();
        for (idx, &b) in bytes.iter().enumerate().skip(open) {
            if b == b'{' {
                depth += 1;
            } else if b == b'}' {
                depth -= 1;
                if depth == 0 {
                    end = idx + 1;
                    break;
                }
            }
        }
        &rest[open..end]
    }

    fn assert_no_vt_calls_while_holding_lock(func_name: &str, body: &str) -> Result<(), String> {
        let forbidden = [
            "applyEncoderProperties(",
            "VTSessionSetProperty(",
            "VTCompressionSessionEncodeFrame(",
            "VTCompressionSessionCompleteFrames(",
            "VTCompressionSessionInvalidate(",
        ];
        let mut held = false;
        for (line_no, raw_line) in body.lines().enumerate() {
            let line = raw_line.split("//").next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            if line.contains("lock.lock()") {
                held = true;
                continue;
            }
            if line.contains("lock.unlock()") {
                held = false;
                continue;
            }
            if held {
                for call in forbidden {
                    if line.contains(call) {
                        return Err(format!(
                            "{func_name} line {}: forbidden VideoToolbox call `{call}` while holding NSLock (`{line}`)",
                            line_no + 1
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    #[test]
    fn gate_capture_vt_never_calls_videotoolbox_under_nslock() {
        // Negative self-test: proves the gate catches the 2026-12-03 AB-BA deadlock pattern.
        let buggy_update = r#"{
            lock.lock()
            if let vt = self.session {
                applyEncoderProperties(vt)
            }
            lock.unlock()
        }"#;
        assert!(
            assert_no_vt_calls_while_holding_lock("buggy_update", buggy_update).is_err(),
            "gate must reject VideoToolbox property updates while holding NSLock"
        );

        let swift = include_str!("../native/capture_vt.swift");

        let update_body = extract_swift_func_body(swift, "func update(");
        assert_no_vt_calls_while_holding_lock("update", update_body)
            .expect("capture_vt.swift update() must never call VideoToolbox under self.lock");
        assert!(
            update_body.contains("sampleQueue.async"),
            "capture_vt.swift update() must serialize applyEncoderProperties onto sampleQueue"
        );

        let stop_body = extract_swift_func_body(swift, "func stop()");
        assert_no_vt_calls_while_holding_lock("stop", stop_body)
            .expect("capture_vt.swift stop() must unlock self.lock before completing/invalidating VT");

        let sample_body = extract_swift_func_body(swift, "func stream(_ stream: SCStream, didOutputSampleBuffer");
        assert_no_vt_calls_while_holding_lock("didOutputSampleBuffer", sample_body)
            .expect("capture_vt.swift didOutputSampleBuffer must unlock self.lock before VTCompressionSessionEncodeFrame");
    
