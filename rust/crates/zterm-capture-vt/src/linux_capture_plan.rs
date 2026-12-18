#[derive(Debug, Clone, PartialEq)]
pub struct LinuxMonitor {
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub primary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxCaptureRegion {
    pub cap_w: u32,
    pub cap_h: u32,
    pub x: i32,
    pub y: i32,
    pub final_w: u32,
    pub final_h: u32,
}

pub fn parse_xrandr_monitors(output: &str) -> Vec<LinuxMonitor> {
    let mut monitors = Vec::new();
    for line in output.lines() {
        let mut parts = line.split_whitespace();
        let Some(name) = parts.next() else {
            continue;
        };
        if parts.next() != Some("connected") {
            continue;
        }
        let mut primary = false;
        let mut geom_token: Option<&str> = None;
        for token in parts {
            if token == "primary" {
                primary = true;
                continue;
            }
            if token.contains('x') && token.contains('+') {
                geom_token = Some(token);
                break;
            }
        }
        let Some(geom) = geom_token else {
            continue;
        };
        let Some((wh, xy)) = geom.split_once('+') else {
            continue;
        };
        let Some((w_str, h_str)) = wh.split_once('x') else {
            continue;
        };
        let Some((x_str, y_str)) = xy.split_once('+') else {
            continue;
        };
        let (Ok(w), Ok(h), Ok(x), Ok(y)) = (
            w_str.parse::<f64>(),
            h_str.parse::<f64>(),
            x_str.parse::<f64>(),
            y_str.parse::<f64>(),
        ) else {
            continue;
        };
        if w >= 320.0 && h >= 240.0 {
            monitors.push(LinuxMonitor {
                name: name.to_string(),
                x,
                y,
                width: w,
                height: h,
                primary,
            });
        }
    }
    monitors
}

pub fn parse_xdpyinfo_geometry(output: &str) -> Option<(f64, f64, f64, f64)> {
    for line in output.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("dimensions:") else {
            continue;
        };
        let Some(dims) = rest.split_whitespace().next() else {
            continue;
        };
        let Some((w_str, h_str)) = dims.split_once('x') else {
            continue;
        };
        let (Ok(w), Ok(h)) = (w_str.parse::<f64>(), h_str.parse::<f64>()) else {
            continue;
        };
        if w >= 320.0 && h >= 240.0 {
            return Some((0.0, 0.0, w, h));
        }
    }
    None
}

pub fn fit_capture_size(cap_w: u32, cap_h: u32, out_w: u32, out_h: u32) -> (u32, u32) {
    let scale = (f64::from(out_w) / f64::from(cap_w.max(2)))
        .min(f64::from(out_h) / f64::from(cap_h.max(2)))
        .min(1.0);
    let fit = |dimension: u32| ((f64::from(dimension) * scale) as u32 & !1).max(2);
    (fit(cap_w), fit(cap_h))
}

pub fn resolve_desktop_capture_region(
    display_bounds: (f64, f64, f64, f64),
    crop: Option<(f64, f64, f64, f64)>,
    req_width: u32,
    req_height: u32,
) -> Option<LinuxCaptureRegion> {
    let (dx, dy, dw, dh) = display_bounds;
    if dw < 64.0 || dh < 64.0 {
        return None;
    }
    let disp_x = dx.round() as i32;
    let disp_y = dy.round() as i32;
    let disp_w = (dw.round() as u32).max(64) & !1;
    let disp_h = (dh.round() as u32).max(64) & !1;

    let (cap_w, cap_h, x, y) = if let Some((cx, cy, cw, ch)) = crop {
        if cw <= 0.0 || ch <= 0.0 {
            (disp_w, disp_h, disp_x, disp_y)
        } else {
            let rel_x = ((cx.round() as i32).max(disp_x)).min(disp_x + disp_w as i32 - 64);
            let rel_y = ((cy.round() as i32).max(disp_y)).min(disp_y + disp_h as i32 - 64);
            let max_w = ((disp_x + disp_w as i32) - rel_x).max(64) as u32;
            let max_h = ((disp_y + disp_h as i32) - rel_y).max(64) as u32;
            (
                ((cw.round() as u32).max(64).min(max_w)) & !1,
                ((ch.round() as u32).max(64).min(max_h)) & !1,
                rel_x,
                rel_y,
            )
        }
    } else {
        (disp_w, disp_h, disp_x, disp_y)
    };

    let out_w = cap_w.min(req_width.max(320)) & !1;
    let out_h = cap_h.min(req_height.max(240)) & !1;
    let (final_w, final_h) = fit_capture_size(cap_w, cap_h, out_w, out_h);
    Some(LinuxCaptureRegion {
        cap_w,
        cap_h,
        x,
        y,
        final_w,
        final_h,
    })
}

pub fn find_next_start_code(buf: &[u8], from: usize) -> Option<(usize, usize)> {
    let mut i = from;
    while i + 3 < buf.len() {
        if buf[i] == 0 && buf[i + 1] == 0 {
            if buf[i + 2] == 1 {
                return Some((i, 3));
            }
            if i + 4 < buf.len() && buf[i + 2] == 0 && buf[i + 3] == 1 {
                return Some((i, 4));
            }
        }
        i += 1;
    }
    None
}

pub fn ffmpeg_devices_supports_x11grab(output: &str) -> bool {
    output.lines().any(|line| {
        line.split_whitespace()
            .any(|token| token.eq_ignore_ascii_case("x11grab"))
    })
}

// (cooldown_ready, significant_fps_delta, significant_bitrate_delta) -> respawn ffmpeg
// @table:decisions object=HardwareEncoder module=linux_capture_plan
const LINUX_FFMPEG_ABR_RESPAWN_RULES: &[(bool, Option<bool>, Option<bool>, bool)] = &[
    (false, None, None, false),
    (true, Some(true), None, true),
    (true, Some(false), Some(true), true),
    (true, Some(false), Some(false), false),
];

pub fn should_respawn_ffmpeg_for_abr(
    cur_bps: u32,
    next_bps: u32,
    cur_fps: u32,
    next_fps: u32,
    elapsed_ms: u128,
) -> bool {
    let cooldown_ready = elapsed_ms >= 15_000;
    let significant_fps_delta = next_fps.abs_diff(cur_fps) >= 5;
    let significant_bitrate_delta =
        cur_bps > 0 && next_bps.abs_diff(cur_bps) * 100 >= cur_bps * 45;
    appsdk_table_engine::find_rule(LINUX_FFMPEG_ABR_RESPAWN_RULES, |row| {
        row.0 == cooldown_ready
            && row.1.is_none_or(|v| v == significant_fps_delta)
            && row.2.is_none_or(|v| v == significant_bitrate_delta)
    })
    .ok()
    .flatten()
    .map(|row| row.3)
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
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
}
