
    use super::*;

    #[test]
    fn assigns_primary_display_id_1_and_orders_secondary_monitors() {
        let sorted = assign_display_ids(vec![
            (false, 1920, 0, 2560, 1440),
            (true, 0, 0, 1920, 1080),
            (false, -1280, 0, 1280, 720),
        ]);
        assert_eq!(sorted.len(), 3);
        assert_eq!(sorted[0].id, 1);
        assert!(sorted[0].primary);
        assert_eq!(sorted[0].x, 0);
        assert_eq!(sorted[1].id, 2);
        assert_eq!(sorted[1].x, -1280);
        assert_eq!(sorted[2].id, 3);
        assert_eq!(sorted[2].x, 1920);
    }

    #[test]
    fn flv_annexb_reader_emits_frames_immediately_with_sps_pps_and_strips_filler() {
        fn make_flv_tag(tag_type: u8, payload: &[u8]) -> Vec<u8> {
            let len = payload.len();
            let mut out = Vec::with_capacity(11 + len + 4);
            out.push(tag_type);
            out.push(((len >> 16) & 0xff) as u8);
            out.push(((len >> 8) & 0xff) as u8);
            out.push((len & 0xff) as u8);
            out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(payload);
            let prev = (11 + len) as u32;
            out.extend_from_slice(&prev.to_be_bytes());
            out
        }

        let mut stream = Vec::new();
        stream.extend_from_slice(b"FLV\x01\x01\x00\x00\x00\x09\x00\x00\x00\x00");
        // AVC sequence header with 1 SPS (67 42 00 1f) and 1 PPS (68 ce 38 80).
        let mut seq_payload = vec![0x17, 0x00, 0x00, 0x00, 0x00];
        seq_payload.extend_from_slice(&[0x01, 0x42, 0x00, 0x1f, 0xff, 0xe1]);
        seq_payload.extend_from_slice(&4u16.to_be_bytes());
        seq_payload.extend_from_slice(&[0x67, 0x42, 0x00, 0x1f]);
        seq_payload.push(0x01);
        seq_payload.extend_from_slice(&4u16.to_be_bytes());
        seq_payload.extend_from_slice(&[0x68, 0xce, 0x38, 0x80]);
        stream.extend_from_slice(&make_flv_tag(9, &seq_payload));

        // Keyframe with filler (0x0c) + IDR (0x65 0xaa 0xbb).
        let mut kf_payload = vec![0x17, 0x01, 0x00, 0x00, 0x00];
        kf_payload.extend_from_slice(&2u32.to_be_bytes());
        kf_payload.extend_from_slice(&[0x0c, 0xff]);
        kf_payload.extend_from_slice(&3u32.to_be_bytes());
        kf_payload.extend_from_slice(&[0x65, 0xaa, 0xbb]);
        stream.extend_from_slice(&make_flv_tag(9, &kf_payload));

        // P-frame (0x41 0x11 0x22).
        let mut pf_payload = vec![0x27, 0x01, 0x00, 0x00, 0x00];
        pf_payload.extend_from_slice(&3u32.to_be_bytes());
        pf_payload.extend_from_slice(&[0x41, 0x11, 0x22]);
        stream.extend_from_slice(&make_flv_tag(9, &pf_payload));

        let mut reader = FlvAnnexBFrameReader::new();
        let mut frames = Vec::new();
        // Feed 3 bytes at a time to prove incremental parsing and immediate emission.
        for chunk in stream.chunks(3) {
            reader.push_bytes(chunk, |data, is_kf| frames.push((data, is_kf)));
        }
        assert_eq!(frames.len(), 2);
        assert!(frames[0].1);
        assert!(contains_annexb_nal(&frames[0].0, 7));
        assert!(contains_annexb_nal(&frames[0].0, 8));
        assert!(contains_annexb_nal(&frames[0].0, 5));
        assert!(!contains_annexb_nal(&frames[0].0, 12));
        assert!(!frames[1].1);
        assert_eq!(&frames[1].0[..], &[0, 0, 0, 1, 0x41, 0x11, 0x22]);
        assert!(reader.buf.is_empty());
    }

    #[test]
    fn flv_annexb_reader_resyncs_past_leading_garbage_and_skips_non_video_tags() {
        fn make_flv_tag(tag_type: u8, payload: &[u8]) -> Vec<u8> {
            let len = payload.len();
            let mut out = Vec::with_capacity(11 + len + 4);
            out.push(tag_type);
            out.push(((len >> 16) & 0xff) as u8);
            out.push(((len >> 8) & 0xff) as u8);
            out.push((len & 0xff) as u8);
            out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(payload);
            let prev = (11 + len) as u32;
            out.extend_from_slice(&prev.to_be_bytes());
            out
        }

        let mut stream = vec![0xde, 0xad, 0xbe, 0xef, 0x00];
        stream.extend_from_slice(b"FLV\x01\x01\x00\x00\x00\x09\x00\x00\x00\x00");
        // Audio tag (type 8) should be skipped via BytesMut::advance.
        stream.extend_from_slice(&make_flv_tag(8, &[0xaf, 0x00, 0x12, 0x10]));
        // Standalone P-frame tag (type 9, codec 7).
        let mut pf1 = vec![0x27, 0x01, 0x00, 0x00, 0x00];
        pf1.extend_from_slice(&3u32.to_be_bytes());
        pf1.extend_from_slice(&[0x41, 0x22, 0x33]);
        stream.extend_from_slice(&make_flv_tag(9, &pf1));
        // Second P-frame tag in the same chunk.
        let mut pf2 = vec![0x27, 0x01, 0x00, 0x00, 0x00];
        pf2.extend_from_slice(&2u32.to_be_bytes());
        pf2.extend_from_slice(&[0x41, 0x44]);
        stream.extend_from_slice(&make_flv_tag(9, &pf2));

        let mut reader = FlvAnnexBFrameReader::new();
        let mut frames = Vec::new();
        reader.push_bytes(&stream, |data, is_kf| frames.push((data, is_kf)));
        assert_eq!(frames.len(), 2);
        assert!(!frames[0].1);
        assert_eq!(&frames[0].0[..], &[0, 0, 0, 1, 0x41, 0x22, 0x33]);
        assert!(!frames[1].1);
        assert_eq!(&frames[1].0[..], &[0, 0, 0, 1, 0x41, 0x44]);
        assert!(reader.buf.is_empty());
    }

    #[test]
    fn intentional_restart_flag_and_congestion_cooldown_prevent_thrash() {
        let slot = LatestFrameSlot::new();
        let inner = Arc::new(WindowsCaptureInner {
            cfg: Mutex::new(CaptureConfig {
                width: 1920,
                height: 1080,
                fps: 60,
                bitrate_bps: 12_000_000,
                keyframe_interval_sec: 4,
                game_mode: true,
                ..CaptureConfig::default()
            }),
            ceiling: Mutex::new((12_000_000, 144)),
            canvas_budget: (1920, 1080),
            tiles: Vec::new(),
            slot,
            subscribers: Mutex::new(Vec::new()),
            last_keyframe: Mutex::new(None),
            last_keyframe_at: Mutex::new(None),
            intentional_restart: AtomicBool::new(false),
            sampling_scale_pct: AtomicU32::new(100),
            lan_subscribers: AtomicUsize::new(0),
            encoder_priority_mode: AtomicU8::new(0),
            atlas_primary_window_id: AtomicU32::new(0),
            atlas_strategy_code: AtomicU8::new(0),
            atlas_secondary_fps_divisor: AtomicU32::new(1),
            atlas_allow_dynamic_scale: AtomicBool::new(false),
            applied_bitrate_bps: AtomicU32::new(12_000_000),
            applied_fps: AtomicU32::new(60),
            last_restart_at: Mutex::new(Instant::now()),
            created_at: Instant::now(),
            last_frame_at: Mutex::new(None),
            first_frame_ready: AtomicBool::new(false),
            last_error: Mutex::new(None),
            stop_flag: AtomicBool::new(false),
            wgc_active: AtomicBool::new(false),
            live_force_keyframe: AtomicBool::new(false),
            child: Mutex::new(None),
        });
        let session = CaptureVtSession { inner: Arc::clone(&inner), worker: None, audio_worker: None };
        // Within 8s cooldown, congestion updates do not kill/restart ffmpeg.
        session.apply_congestion_encoding(4_000_000, 30);
        assert!(!inner.intentional_restart.load(Ordering::Acquire));
        assert_eq!(inner.cfg.lock().unwrap().fps, 60);

        // Outside cooldown and with >=35% change, restart is marked intentional so zero-frame exit does not trip software fallback.
        *inner.last_restart_at.lock().unwrap() = Instant::now() - Duration::from_secs(10);
        session.apply_congestion_encoding(6_000_000, 30);
        assert!(inner.intentional_restart.swap(false, Ordering::AcqRel));
        assert_eq!(inner.cfg.lock().unwrap().fps, 30);
        assert_eq!(inner.cfg.lock().unwrap().bitrate_bps, 6_000_000);
        std::mem::forget(session);
    }

    #[test]
    fn minimized_target_uses_placement_rect_when_iconic() {
        let iconic = Rect { left: -32000, top: -32000, right: -31840, bottom: -31970 };
        let normal = Rect { left: 120, top: 80, right: 1120, bottom: 780 };
        assert_eq!(resolve_target_window_rect(true, Some(normal), Some(iconic)), Some(normal));
        let too_small = Rect { left: 0, top: 0, right: 150, bottom: 120 };
        assert_eq!(resolve_target_window_rect(true, Some(too_small), Some(iconic)), None);
        assert_eq!(resolve_target_window_rect(false, Some(normal), Some(Rect { left: 10, top: 10, right: 900, bottom: 700 })), Some(Rect { left: 10, top: 10, right: 900, bottom: 700 }));
    }

    #[test]
    fn scale_windows_output_size_respects_percent_even_pixels_and_floors() {
        assert_eq!(scale_windows_output_size(1920, 1080, 100), (1920, 1080));
        assert_eq!(scale_windows_output_size(1920, 1080, 75), (1440, 810));
        assert_eq!(scale_windows_output_size(1920, 1080, 50), (960, 540));
        assert_eq!(scale_windows_output_size(600, 720, 50), (320, 360));
        assert_eq!(scale_windows_output_size(600, 720, 20), (320, 360));
    }

