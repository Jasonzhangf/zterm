
    use super::*;

    #[test]
    fn parses_xrandr_multi_monitor_and_t2s_output() {
        let sample = "\
Screen 0: minimum 320 x 200, current 1920 x 1080, maximum 16384 x 16384
DPI-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 0mm x 0mm
   1920x1080    120.00*+
HDMI-1 connected 1280x720+1920+0 (normal left inverted right) 0mm x 0mm
DP-1 disconnected (normal left inverted right x axis y axis)
";
        let mons = parse_xrandr_monitors(sample);
        assert_eq!(mons.len(), 2);
        assert_eq!(mons[0].name, "DPI-1");
        assert!(mons[0].primary);
        assert_eq!((mons[0].width, mons[0].height, mons[0].x, mons[0].y), (1920.0, 1080.0, 0.0, 0.0));
        assert_eq!(mons[1].name, "HDMI-1");
        assert!(!mons[1].primary);
        assert_eq!((mons[1].width, mons[1].height, mons[1].x, mons[1].y), (1280.0, 720.0, 1920.0, 0.0));
    }

    #[test]
    fn parses_xdpyinfo_dimensions() {
        let sample = "\
screen #0:
  dimensions:    1920x1080 pixels (508x285 millimeters)
";
        assert_eq!(parse_xdpyinfo_geometry(sample), Some((0.0, 0.0, 1920.0, 1080.0)));
    }

    #[test]
    fn clamps_desktop_capture_to_real_display_even_when_client_requests_4k() {
        let r = resolve_desktop_capture_region((0.0, 0.0, 1920.0, 1080.0), None, 3840, 2160).unwrap();
        assert_eq!((r.cap_w, r.cap_h, r.final_w, r.final_h), (1920, 1080, 1920, 1080));

        let scaled = resolve_desktop_capture_region((0.0, 0.0, 1920.0, 1080.0), None, 1280, 720).unwrap();
        assert_eq!((scaled.cap_w, scaled.cap_h, scaled.final_w, scaled.final_h), (1920, 1080, 1280, 720));
    }

    #[test]
    fn finds_annex_b_start_codes_and_applies_abr_cooldown() {
        let bytes = [0, 0, 0, 1, 0x67, 0x42, 0, 0, 1, 0x68];
        assert_eq!(find_next_start_code(&bytes, 0), Some((0, 4)));
        assert_eq!(find_next_start_code(&bytes, 4), Some((6, 3)));

        assert!(!should_respawn_ffmpeg_for_abr(8_000_000, 4_000_000, 30, 30, 10_000));
        assert!(!should_respawn_ffmpeg_for_abr(8_000_000, 5_000_000, 30, 30, 16_000));
        assert!(!should_respawn_ffmpeg_for_abr(8_000_000, 8_000_000, 30, 26, 16_000));
        assert!(should_respawn_ffmpeg_for_abr(8_000_000, 4_000_000, 30, 30, 16_000));
        assert!(should_respawn_ffmpeg_for_abr(8_000_000, 8_000_000, 30, 24, 16_000));
    }

    #[test]
    fn detects_x11grab_device_support_explicitly() {
        let with_x11grab = "\
Devices:
 D. = Demuxing supported
 .E = Muxing supported
 --
 D  fbdev           Linux framebuffer
 D  x11grab         X11 screen capture, using XCB
";
        let without_x11grab = "\
Devices:
 D  alsa            ALSA audio output
 D  fbdev           Linux framebuffer
 D  kmsgrab         KMS screen capture
 D  lavfi           Libavfilter virtual input device
 D  oss             OSS (Open Sound System) playback
 D  v4l2            Video4Linux2 device grab
";
        assert!(ffmpeg_devices_supports_x11grab(with_x11grab));
        assert!(!ffmpeg_devices_supports_x11grab(without_x11grab));
    }

