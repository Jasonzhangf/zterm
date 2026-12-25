
    use super::*;

    #[test]
    fn windows_initial_fps_table_caps_game_mode_by_resolution() {
        assert_eq!(decide_windows_initial_fps(true, false, 144), 120);
        assert_eq!(decide_windows_initial_fps(true, false, 90), 90);
        assert_eq!(decide_windows_initial_fps(true, true, 144), 60);
        assert_eq!(decide_windows_initial_fps(false, true, 144), 144);
    }

    #[test]
    fn windows_ffmpeg_reconfigure_policy_suppresses_cooldown_and_minor_steps() {
        let decide = |cooldown_elapsed, scale_changed, severe_drop, large_recovery| {
            decide_windows_ffmpeg_reconfigure(WindowsFfmpegReconfigureFacts {
                cooldown_elapsed,
                scale_changed,
                severe_drop,
                large_recovery,
            })
        };
        assert_eq!(decide(false, true, true, true), WindowsFfmpegReconfigureDecision::KeepRunning);
        assert_eq!(decide(true, false, false, false), WindowsFfmpegReconfigureDecision::KeepRunning);
        assert_eq!(decide(true, true, false, false), WindowsFfmpegReconfigureDecision::RestartFfmpeg);
        assert_eq!(decide(true, false, true, false), WindowsFfmpegReconfigureDecision::RestartFfmpeg);
        assert_eq!(decide(true, false, false, true), WindowsFfmpegReconfigureDecision::RestartFfmpeg);
    }

    #[test]
    fn windows_encoder_profile_table_has_unique_backends_and_codec_names() {
        for (i, a) in WINDOWS_ENCODER_PROFILE_TABLE.iter().enumerate() {
            for b in &WINDOWS_ENCODER_PROFILE_TABLE[i + 1..] {
                assert_ne!(a.backend, b.backend);
                assert_ne!(a.codec_name, b.codec_name);
            }
            assert!(a.probe_args.windows(2).any(|w| w == ["-c:v", a.codec_name]));
        }
        // h264_mf must require hardware encoding so CPU software MFT is never selected silently.
        let mf = WINDOWS_ENCODER_PROFILE_TABLE
            .iter()
            .find(|p| p.backend == WindowsEncoderBackend::MediaFoundation)
            .expect("mf profile present");
        assert!(mf.probe_args.windows(2).any(|w| w == ["-hw_encoding", "1"]));
    }

