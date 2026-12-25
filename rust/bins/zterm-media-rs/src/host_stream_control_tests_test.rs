
    use super::*;

    fn sample_input<'a>(os: &'a str, strategy: &'a str, vdd: bool) -> HostStreamControlInput<'a> {
        HostStreamControlInput {
            os,
            revision: 1,
            atlas_bandwidth_strategy: strategy,
            stage_font_tier: "small",
            virtual_display_available: vdd,
            active_groups: &[],
            active_stream_count: 0,
            active_quality_preset: "balanced",
            active_max_bitrate_bps: 0,
            active_max_fps: 60,
            active_resolution_mode: "native",
            active_codec: "preset",
            active_gop_sec: 0,
            network_priority: None,
            network_priority_updated_at_ms: 0,
            privacy_screen: true,
            mute_local_audio: true,
            privacy_curtain_active: false,
            local_audio_muted: false,
            computer_use: None,
        }
    }

    #[test]
    fn host_stream_control_conditions_codec_and_fps_on_os() {
        let mac = build_host_stream_control_json(&sample_input("macos", "primary-high-fps", true));
        let mac_caps: Vec<&str> = mac["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(mac_caps.contains(&"codec:hevc"));
        assert!(mac_caps.contains(&"host-stream-control:v1"));
        assert!(mac_caps.contains(&"virtual-display"));
        let mac_codecs: Vec<&str> = mac["streamControls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["key"] == "preferredCodec")
            .unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|o| o["value"].as_str())
            .collect();
        assert_eq!(mac_codecs, vec!["preset", "h264", "hevc"]);
        assert!(!mac["virtualDisplayPresets"].as_array().unwrap().is_empty());

        let win = build_host_stream_control_json(&sample_input("windows", "primary-high-fps", false));
        let win_caps: Vec<&str> = win["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(!win_caps.contains(&"codec:hevc"));
        assert!(!win_caps.contains(&"virtual-display"));
        let win_codecs: Vec<&str> = win["streamControls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["key"] == "preferredCodec")
            .unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|o| o["value"].as_str())
            .collect();
        assert_eq!(win_codecs, vec!["preset", "h264"]);
        let win_fps: Vec<&str> = win["streamControls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["key"] == "maxFrameRateFps")
            .unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|o| o["value"].as_str())
            .collect();
        assert_eq!(win_fps, vec!["30", "60"]);
        assert!(win["virtualDisplayPresets"].as_array().unwrap().is_empty());
    }

    #[test]
    fn host_stream_control_digest_tracks_state_changes_deterministically() {
        let a = build_host_stream_control_json(&sample_input("macos", "primary-high-fps", true));
        let b = build_host_stream_control_json(&HostStreamControlInput {
            revision: 99,
            ..sample_input("macos", "primary-high-fps", true)
        });
        let c = build_host_stream_control_json(&sample_input("macos", "primary-quarter", true));
        assert_eq!(a["digest"], b["digest"]);
        assert_ne!(a["digest"], c["digest"]);
    }

