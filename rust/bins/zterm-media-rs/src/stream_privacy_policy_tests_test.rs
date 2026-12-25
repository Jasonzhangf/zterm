
    use super::*;

    #[test]
    fn evaluates_all_16_truth_table_rows() {
        for active in [0usize, 1usize, 3usize] {
            for privacy in [false, true] {
                for mute in [false, true] {
                    for physical in [false, true] {
                        let out = decide_stream_privacy_control(active, privacy, mute, physical);
                        let has_stream = active > 0;
                        assert_eq!(out.privacy_curtain_active, has_stream && privacy && physical);
                        assert_eq!(out.local_audio_muted, has_stream && mute);
                    }
                }
            }
        }
    }

    #[test]
    fn table_override_changes_behavior_directly() {
        let mut custom = STREAM_PRIVACY_CONTROL_TABLE;
        custom[0b1111] = StreamPrivacyControlWord {
            privacy_curtain_active: false,
            local_audio_muted: false,
        };
        let out = decide_stream_privacy_control_with_table(1, true, true, true, &custom);
        assert!(!out.privacy_curtain_active);
        assert!(!out.local_audio_muted);
    }

    #[test]
    fn defaults_keep_privacy_mute_and_remote_audio_off_by_default() {
        assert!(DEFAULT_PRIVACY_SCREEN_ENABLED);
        assert!(DEFAULT_MUTE_LOCAL_AUDIO_ENABLED);
        assert!(!DEFAULT_REMOTE_AUDIO_ENABLED);
        assert!(!resolve_default_remote_audio_enabled(None));
        assert!(!resolve_default_remote_audio_enabled(Some(false)));
        assert!(resolve_default_remote_audio_enabled(Some(true)));
        let non_manual = decide_stream_privacy_control(0, true, true, true);
        assert!(!non_manual.privacy_curtain_active);
        assert!(!non_manual.local_audio_muted);
        let manual = decide_stream_privacy_control(1, true, true, true);
        assert!(manual.privacy_curtain_active);
        assert!(manual.local_audio_muted);
    }

