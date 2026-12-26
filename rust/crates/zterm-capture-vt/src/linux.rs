use crate::linux_capture_plan::{
    ffmpeg_devices_supports_x11grab, find_next_start_code, parse_xdpyinfo_geometry,
    parse_xrandr_monitors, resolve_desktop_capture_region, should_respawn_ffmpeg_for_abr,
    LinuxCaptureRegion, LinuxMonitor,
};
use crate::{CaptureConfig, EncodedFrame, LatestFrameSlot, APP_WINDOW_CAPTURE_AVAILABLE};
use bytes::{Buf, BytesMut};
use pipeline_runtime::ontology::CompositeChip;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

struct LinuxCaptureInner {
    cfg: Mutex<CaptureConfig>,
    slot: Arc<LatestFrameSlot>,
    subscribers: Mutex<Vec<Arc<LatestFrameSlot>>>,
    last_keyframe: Mutex<Option<EncodedFrame>>,
    last_error: Mutex<Option<String>>,
    last_respawn: Mutex<Instant>,
    stop_flag: AtomicBool,
    child: Mutex<Option<Child>>,
    lan_subscribers: AtomicUsize,
    encoder_priority_mode: AtomicU8,
    atlas_strategy_code: AtomicU8,
    atlas_secondary_fps_divisor: AtomicU32,
    atlas_allow_dynamic_scale: AtomicBool,
    applied_bitrate_bps: AtomicU32,
    applied_fps: AtomicU32,
    applied_sampling_scale_pct: AtomicU32,
    ceiling_bitrate_bps: AtomicU32,
    ceiling_fps: AtomicU32,
}

pub struct CaptureVtSession {
    inner: Arc<LinuxCaptureInner>,
    worker: Option<std::thread::JoinHandle<()>>,
}

unsafe impl Send for CaptureVtSession {}
unsafe impl Sync for CaptureVtSession {}

static MANAGED_XVFB: OnceLock<Mutex<Option<Child>>> = OnceLock::new();
static X11_FFMPEG_BIN: OnceLock<String> = OnceLock::new();

fn resolve_x11_ffmpeg_bin() -> &'static str {
    X11_FFMPEG_BIN.get_or_init(|| {
        let mut candidates: Vec<String> = Vec::new();
        if let Ok(env_bin) = std::env::var("ZTERM_FFMPEG_BIN") {
            let trimmed = env_bin.trim();
            if !trimmed.is_empty() {
                candidates.push(trimmed.to_string());
            }
        }
        candidates.extend([
            "/usr/bin/ffmpeg".to_string(),
            "ffmpeg".to_string(),
            "/usr/local/bin/ffmpeg".to_string(),
        ]);
        for cand in candidates {
            if let Ok(out) = Command::new(&cand).args(["-hide_banner", "-devices"]).output() {
                let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
                text.push('\n');
                text.push_str(&String::from_utf8_lossy(&out.stderr));
                if ffmpeg_devices_supports_x11grab(&text) {
                    return cand;
                }
            }
        }
        "ffmpeg".to_string()
    })
}

fn command_in_path(bin: &str) -> bool {
    let Some(paths) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&paths).any(|dir| dir.join(bin).is_file())
}

fn is_x11_socket_live_path(path: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(path).is_ok()
}

fn is_x11_socket_live(num: u32) -> bool {
    let sock = format!("/tmp/.X11-unix/X{num}");
    is_x11_socket_live_path(Path::new(&sock))
}

fn resolve_xvfb_bin() -> Option<&'static str> {
    if command_in_path("Xvfb") {
        Some("Xvfb")
    } else if Path::new("/usr/bin/Xvfb").is_file() {
        Some("/usr/bin/Xvfb")
    } else {
        None
    }
}

fn ensure_managed_xvfb() -> Option<String> {
    if is_x11_socket_live(99) {
        return Some(":99".to_string());
    }
    let xvfb_bin = resolve_xvfb_bin()?;
    let lock = MANAGED_XVFB.get_or_init(|| Mutex::new(None));
    let mut guard = lock.lock().unwrap();
    if let Some(ref mut child) = *guard {
        if let Ok(None) = child.try_wait() {
            if is_x11_socket_live(99) {
                return Some(":99".to_string());
            }
        }
    }
    let stale_sock = Path::new("/tmp/.X11-unix/X99");
    if stale_sock.exists() && !is_x11_socket_live_path(stale_sock) {
        let _ = std::fs::remove_file(stale_sock);
    }
    let stale_lock = Path::new("/tmp/.X99-lock");
    if stale_lock.exists() {
        let _ = std::fs::remove_file(stale_lock);
    }
    let child = Command::new(xvfb_bin)
        .args([":99", "-screen", "0", "1920x1080x24", "-ac", "-nolisten", "tcp"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    *guard = Some(child);
    for _ in 0..20 {
        if is_x11_socket_live(99) {
            return Some(":99".to_string());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    None
}

fn find_existing_live_x11_display() -> Option<String> {
    if let Ok(disp) = std::env::var("DISPLAY") {
        let trimmed = disp.trim();
        if !trimmed.is_empty() {
            if let Some(num_str) = trimmed.strip_prefix(':').and_then(|s| s.split('.').next()) {
                if let Ok(num) = num_str.parse::<u32>() {
                    if is_x11_socket_live(num) {
                        return Some(trimmed.to_string());
                    }
                }
            } else {
                return Some(trimmed.to_string());
            }
        }
    }
    let mut nums: Vec<u32> = Vec::new();
    if let Ok(entries) = std::fs::read_dir("/tmp/.X11-unix") {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let s = name.to_string_lossy();
            if let Some(rest) = s.strip_prefix('X') {
                if let Ok(n) = rest.parse::<u32>() {
                    if is_x11_socket_live(n) {
                        nums.push(n);
                    }
                }
            }
        }
    }
    nums.sort_unstable();
    nums.first().map(|n| format!(":{n}"))
}

pub fn ensure_live_x11_display() -> Option<String> {
    find_existing_live_x11_display().or_else(ensure_managed_xvfb)
}

pub fn try_reclaim_stale_x11_slot(num: u32) -> bool {
    let sock_path = format!("/tmp/.X11-unix/X{num}");
    let sock = Path::new(&sock_path);
    if sock.exists() {
        if is_x11_socket_live_path(sock) {
            return false;
        }
        let _ = std::fs::remove_file(sock);
    }
    let lock_path = format!("/tmp/.X{num}-lock");
    let lock = Path::new(&lock_path);
    if lock.exists() {
        let _ = std::fs::remove_file(lock);
    }
    true
}

fn discover_live_x11_display() -> String {
    ensure_live_x11_display().unwrap_or_else(|| ":99".to_string())
}

fn discover_xauthority() -> Option<String> {
    if let Ok(val) = std::env::var("XAUTHORITY") {
        let trimmed = val.trim();
        if !trimmed.is_empty() && Path::new(trimmed).exists() {
            return Some(trimmed.to_string());
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let candidate = PathBuf::from(home).join(".Xauthority");
        if candidate.exists() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    if let Ok(entries) = std::fs::read_dir("/run/user") {
        for entry in entries.flatten() {
            for rel in ["gdm/Xauthority", ".Xauthority"] {
                let candidate = entry.path().join(rel);
                if candidate.exists() {
                    return Some(candidate.to_string_lossy().into_owned());
                }
            }
        }
    }
    None
}

fn run_x11_cmd(bin: &str, display: &str, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.env("DISPLAY", display);
    if let Some(auth) = discover_xauthority() {
        cmd.env("XAUTHORITY", auth);
    }
    let output = cmd.args(args).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

fn window_geometry(display: &str, id: &str) -> Option<(u32, u32, i32, i32)> {
    let text = run_x11_cmd("xdotool", display, &["getwindowgeometry", "--shell", id])?;
    let field = |key| {
        text.lines().find_map(|line| {
            let (name, value) = line.split_once('=')?;
            (name == key).then_some(value)
        })
    };
    let x: i32 = field("X")?.parse().ok()?;
    let y: i32 = field("Y")?.parse().ok()?;
    let width: u32 = field("WIDTH")?.parse().ok()?;
    let height: u32 = field("HEIGHT")?.parse().ok()?;
    (x >= 0 && y >= 0 && width >= 64 && height >= 64).then_some((width, height, x, y))
}

fn list_display_monitors() -> Vec<LinuxMonitor> {
    let display = discover_live_x11_display();
    if let Some(out) = run_x11_cmd("xrandr", &display, &["--query"]) {
        let mut parsed = parse_xrandr_monitors(&out);
        if !parsed.is_empty() {
            parsed.sort_by_key(|m| !m.primary);
            return parsed;
        }
    }
    if let Some(out) = run_x11_cmd("xdpyinfo", &display, &[]) {
        if let Some((x, y, width, height)) = parse_xdpyinfo_geometry(&out) {
            return vec![LinuxMonitor {
                name: "X11".to_string(),
                x,
                y,
                width,
                height,
                primary: true,
            }];
        }
    }
    if let Some(out) = run_x11_cmd("xdotool", &display, &["getdisplaygeometry"]) {
        let mut parts = out.split_whitespace();
        if let (Some(Ok(w)), Some(Ok(h))) = (
            parts.next().map(|s| s.parse::<f64>()),
            parts.next().map(|s| s.parse::<f64>()),
        ) {
            if w >= 320.0 && h >= 240.0 {
                return vec![LinuxMonitor {
                    name: "X11".to_string(),
                    x: 0.0,
                    y: 0.0,
                    width: w,
                    height: h,
                    primary: true,
                }];
            }
        }
    }
    Vec::new()
}

pub fn capture_display_bounds(display_id: u32) -> Option<(f64, f64, f64, f64)> {
    if let Some((_, bounds)) = crate::virtual_display::lookup_linux_virtual_display(display_id) {
        return Some(bounds);
    }
    let monitors = list_display_monitors();
    if monitors.is_empty() {
        return None;
    }
    let idx = usize::try_from(display_id.saturating_sub(1)).ok()?;
    let monitor = monitors.get(idx).or_else(|| (display_id == 0).then(|| &monitors[0]))?;
    Some((monitor.x, monitor.y, monitor.width, monitor.height))
}

fn resolve_x11_display_for_id(display_id: u32) -> String {
    if let Some((disp, _)) = crate::virtual_display::lookup_linux_virtual_display(display_id) {
        return disp;
    }
    discover_live_x11_display()
}

pub fn list_window_targets_json() -> String {
    let monitors = list_display_monitors();
    if monitors.is_empty() {
        return serde_json::json!({
            "windows": [],
            "error": "LINUX_X11_DISPLAY_UNAVAILABLE",
            "message": "Linux 主机未检测到可用的 X11 显示或 Xvfb。"
        })
        .to_string();
    }
    let multi = monitors.len() > 1;
    let mut windows: Vec<serde_json::Value> = monitors
        .iter()
        .enumerate()
        .map(|(idx, mon)| {
            let display_num = idx + 1;
            let display_bounds = serde_json::json!({
                "x": mon.x,
                "y": mon.y,
                "width": mon.width,
                "height": mon.height,
            });
            let title = if display_num == 1 && !multi {
                format!("主显示器 ({}×{})", mon.width as u32, mon.height as u32)
            } else {
                format!("显示器 {} ({} · {}×{})", display_num, mon.name, mon.width as u32, mon.height as u32)
            };
            serde_json::json!({
                "windowId": format!("display:{display_num}"),
                "ownerName": if display_num == 1 { "桌面全屏".to_string() } else { format!("显示器 {display_num}") },
                "appBundleId": "com.zterm.desktop",
                "pid": 0,
                "title": title,
                "frame": display_bounds,
                "displayId": display_num.to_string(),
                "displayBoundsTopLeftPx": display_bounds,
                "captureSource": "X11",
                "coordinateSpace": "x11-root-px"
            })
        })
        .collect();

    if APP_WINDOW_CAPTURE_AVAILABLE {
        let display = discover_live_x11_display();
        let display_bounds = serde_json::json!({
            "x": monitors[0].x,
            "y": monitors[0].y,
            "width": monitors[0].width,
            "height": monitors[0].height,
        });
        let visible = run_x11_cmd("xdotool", &display, &["search", "--onlyvisible", "--name", "."]).unwrap_or_default();
        let self_pid = std::process::id() as i32;
        windows.extend(visible.lines().take(32).filter_map(|id| {
            let id = id.trim();
            let window_id: u32 = id.parse().ok()?;
            let pid: i32 = run_x11_cmd("xdotool", &display, &["getwindowpid", id])?
                .trim()
                .parse()
                .ok()?;
            if window_id == 0 || pid <= 0 || pid == self_pid {
                return None;
            }
            let title = run_x11_cmd("xdotool", &display, &["getwindowname", id])?;
            let title = title.trim();
            if title.is_empty() {
                return None;
            }
            let (width, height, x, y) = window_geometry(&display, id)?;
            Some(serde_json::json!({
                "windowId": id,
                "ownerName": title,
                "appBundleId": "",
                "pid": pid,
                "title": title,
                "frame": { "x": x, "y": y, "width": width, "height": height },
                "displayId": "1",
                "displayBoundsTopLeftPx": display_bounds,
                "captureSource": "X11",
                "coordinateSpace": "x11-root-px"
            }))
        }));
    }
    serde_json::json!({ "windows": windows }).to_string()
}

fn resolve_capture_region(cfg: &CaptureConfig) -> Option<LinuxCaptureRegion> {
    if cfg.target_window_id > 0 && !APP_WINDOW_CAPTURE_AVAILABLE {
        return None;
    }
    let display_bounds = capture_display_bounds(cfg.target_display_id.max(1))?;
    let crop = if cfg.crop_w > 0.0 && cfg.crop_h > 0.0 {
        Some((cfg.crop_x, cfg.crop_y, cfg.crop_w, cfg.crop_h))
    } else if cfg.target_window_id > 0 {
        let id = cfg.target_window_id.to_string();
        let (width, height, x, y) = window_geometry(&discover_live_x11_display(), &id)?;
        Some((f64::from(x), f64::from(y), f64::from(width), f64::from(height)))
    } else {
        None
    };
    resolve_desktop_capture_region(display_bounds, crop, cfg.width, cfg.height)
}

fn spawn_ffmpeg(cfg: &CaptureConfig, inner: &Arc<LinuxCaptureInner>) -> std::io::Result<(Child, u32, u32)> {
    let display = resolve_x11_display_for_id(cfg.target_display_id);
    let region = resolve_capture_region(cfg).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "X11 capture display geometry is unavailable")
    })?;
    let plan = crate::capture_policy_chips::linux_encoder_plan_chips()
        .run(
            &crate::capture_policy_chips::DEFAULT_LINUX_ENCODER_PLAN_COLD_POLICY,
            crate::capture_policy_chips::LinuxEncoderPlanHotInput {
                cap_w: region.cap_w,
                cap_h: region.cap_h,
                final_w: region.final_w,
                final_h: region.final_h,
                fps: cfg.fps,
                bitrate_bps: cfg.bitrate_bps,
                keyframe_interval_sec: cfg.keyframe_interval_sec,
                shows_cursor: cfg.shows_cursor,
            },
        )
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidInput, err))?;
    let input_spec = format!("{display}+{},{}", region.x, region.y);
    let size_spec = format!("{}x{}", region.cap_w, region.cap_h);
    let fps_str = plan.fps.to_string();
    let gop_str = plan.gop.to_string();
    let rate_str = format!("{}k", plan.kbps);
    let buf_str = format!("{}k", plan.buf_kbps);

    let mut args: Vec<String> = vec![
        "-loglevel".into(), "error".into(),
        "-fflags".into(), "nobuffer".into(),
        "-flags".into(), "low_delay".into(),
        "-probesize".into(), "32".into(),
        "-analyzeduration".into(), "0".into(),
        "-thread_queue_size".into(), "4".into(),
        "-f".into(), "x11grab".into(),
        "-framerate".into(), fps_str,
        "-video_size".into(), size_spec,
        "-draw_mouse".into(), if plan.draw_mouse { "1" } else { "0" }.into(),
        "-i".into(), input_spec,
    ];
    if plan.needs_scale {
        args.push("-vf".into());
        args.push(format!("scale={}:{}", region.final_w, region.final_h));
    }
    args.extend([
        "-threads".into(), "1".into(),
        "-c:v".into(), "libx264".into(),
        "-preset".into(), "ultrafast".into(),
        "-tune".into(), "zerolatency".into(),
        "-profile:v".into(), "baseline".into(),
        "-pix_fmt".into(), "yuv420p".into(),
        "-x264-params".into(), "threads=1:sliced-threads=0:slices=1:repeat-headers=1:rc-lookahead=0:sync-lookahead=0:bframes=0".into(),
        "-g".into(), gop_str.clone(),
        "-keyint_min".into(), gop_str,
        "-b:v".into(), rate_str.clone(),
        "-maxrate".into(), rate_str,
        "-bufsize".into(), buf_str,
        "-flush_packets".into(), "1".into(),
        "-f".into(), "h264".into(),
        "pipe:1".into(),
    ]);

    let mut cmd = Command::new(resolve_x11_ffmpeg_bin());
    cmd.env("DISPLAY", &display);
    if let Some(auth) = discover_xauthority() {
        cmd.env("XAUTHORITY", auth);
    }
    let mut child = cmd
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    if let Some(stderr) = child.stderr.take() {
        let err_inner = Arc::clone(inner);
        std::thread::Builder::new()
            .name("zterm-capture-x11-err".to_string())
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    tracing::warn!(target: "zterm_capture_vt::linux", line = %trimmed, "ffmpeg x11grab stderr");
                    if let Ok(mut guard) = err_inner.last_error.lock() {
                        *guard = Some(trimmed.to_string());
                    }
                }
            })
            .ok();
    }
    if let Ok(mut guard) = inner.last_respawn.lock() {
        *guard = Instant::now();
    }
    Ok((child, region.final_w, region.final_h))
}

fn push_frame(inner: &LinuxCaptureInner, frame: EncodedFrame) {
    if frame.is_keyframe {
        *inner.last_keyframe.lock().unwrap() = Some(frame.clone());
    }
    let subs = inner.subscribers.lock().unwrap();
    if subs.is_empty() {
        inner.slot.push(frame);
    } else {
        for sub in subs.iter() {
            sub.push(frame.clone());
        }
    }
}

fn run_capture_loop(inner: Arc<LinuxCaptureInner>) {
    let started_at = Instant::now();
    while !inner.stop_flag.load(Ordering::Relaxed) {
        let cfg = inner.cfg.lock().unwrap().clone();
        let spawned = spawn_ffmpeg(&cfg, &inner);
        let (mut child, w, h) = match spawned {
            Ok(ok) => ok,
            Err(err) => {
                *inner.last_error.lock().unwrap() = Some(format!("ffmpeg x11grab spawn failed: {err}"));
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
        };
        let mut stdout = child.stdout.take().expect("ffmpeg stdout piped");
        *inner.child.lock().unwrap() = Some(child);

        let mut buf = BytesMut::with_capacity(256 * 1024);
        let mut read_tmp = [0u8; 32 * 1024];
        let mut pending_au = BytesMut::with_capacity(128 * 1024);
        let mut pending_is_kf = false;
        let mut pending_has_vcl = false;

        while !inner.stop_flag.load(Ordering::Relaxed) {
            match stdout.read(&mut read_tmp) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&read_tmp[..n]);
                    loop {
                        let Some((sc_pos, sc_len)) = find_next_start_code(&buf, 0) else {
                            break;
                        };
                        if sc_pos > 0 {
                            buf.advance(sc_pos);
                            continue;
                        }
                        let Some((next_pos, _)) = find_next_start_code(&buf, sc_len) else {
                            break;
                        };
                        let nal_unit = buf.split_to(next_pos).freeze();
                        let nal_type = nal_unit.get(sc_len).map(|b| b & 0x1f).unwrap_or(0);
                        let is_vcl = nal_type == 1 || nal_type == 5;
                        if pending_has_vcl && (nal_type == 7 || nal_type == 9 || is_vcl) && !pending_au.is_empty() {
                            push_frame(
                                &inner,
                                EncodedFrame {
                                    data: pending_au.split().freeze(),
                                    pts_us: started_at.elapsed().as_micros() as i64,
                                    is_keyframe: pending_is_kf,
                                    width: w,
                                    height: h,
                                },
                            );
                            pending_is_kf = false;
                            pending_has_vcl = false;
                        }
                        if nal_type == 5 {
                            pending_is_kf = true;
                        }
                        if is_vcl {
                            pending_has_vcl = true;
                        }
                        if is_vcl && pending_au.is_empty() {
                            push_frame(
                                &inner,
                                EncodedFrame {
                                    data: nal_unit,
                                    pts_us: started_at.elapsed().as_micros() as i64,
                                    is_keyframe: pending_is_kf,
                                    width: w,
                                    height: h,
                                },
                            );
                            pending_is_kf = false;
                            pending_has_vcl = false;
                        } else {
                            pending_au.extend_from_slice(&nal_unit);
                            if is_vcl {
                                push_frame(
                                    &inner,
                                    EncodedFrame {
                                        data: pending_au.split().freeze(),
                                        pts_us: started_at.elapsed().as_micros() as i64,
                                        is_keyframe: pending_is_kf,
                                        width: w,
                                        height: h,
                                    },
                                );
                                pending_is_kf = false;
                                pending_has_vcl = false;
                            }
                        }
                    }
                }
                Err(_) => break,
            }
        }
        if let Some(mut c) = inner.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

impl CaptureVtSession {
    pub fn start(cfg: CaptureConfig) -> anyhow::Result<(Self, Arc<LatestFrameSlot>)> {
        let initial_bitrate_bps = cfg.bitrate_bps;
        let initial_fps = cfg.fps;
        let slot = LatestFrameSlot::new();
        let inner = Arc::new(LinuxCaptureInner {
            cfg: Mutex::new(cfg),
            slot: Arc::clone(&slot),
            subscribers: Mutex::new(Vec::new()),
            last_keyframe: Mutex::new(None),
            last_error: Mutex::new(None),
            last_respawn: Mutex::new(Instant::now() - Duration::from_secs(10)),
            stop_flag: AtomicBool::new(false),
            child: Mutex::new(None),
            lan_subscribers: AtomicUsize::new(0),
            encoder_priority_mode: AtomicU8::new(0),
            atlas_strategy_code: AtomicU8::new(0),
            atlas_secondary_fps_divisor: AtomicU32::new(1),
            atlas_allow_dynamic_scale: AtomicBool::new(false),
            applied_bitrate_bps: AtomicU32::new(initial_bitrate_bps),
            applied_fps: AtomicU32::new(initial_fps),
            applied_sampling_scale_pct: AtomicU32::new(100),
            ceiling_bitrate_bps: AtomicU32::new(initial_bitrate_bps),
            ceiling_fps: AtomicU32::new(initial_fps),
        });
        let worker_inner = Arc::clone(&inner);
        let worker = std::thread::Builder::new()
            .name("zterm-capture-x11".to_string())
            .spawn(move || run_capture_loop(worker_inner))?;
        Ok((Self { inner, worker: Some(worker) }, slot))
    }

    pub fn inc_lan_subscribers(&self) -> usize {
        self.inner.lan_subscribers.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn tiles(&self) -> Vec<[u32; 6]> {
        Vec::new()
    }

    pub fn update_atlas_tiles(&self, _new_tiles: &[[u32; 6]]) -> bool {
        false
    }

    pub fn is_fullscreen_display(&self) -> bool {
        self.inner.cfg.lock().unwrap().target_window_id == 0
    }

    pub fn tiles_cover_window_pairs(tiles: &[[u32; 6]], windows: &[(i32, u32)]) -> bool {
        crate::covers_superset_window_pairs(tiles, windows)
    }

    pub fn dec_lan_subscribers(&self) -> usize {
        let mut cur = self.inner.lan_subscribers.load(Ordering::Acquire);
        loop {
            if cur == 0 {
                return 0;
            }
            match self.inner.lan_subscribers.compare_exchange_weak(
                cur,
                cur - 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return cur - 1,
                Err(actual) => cur = actual,
            }
        }
    }

    pub fn lan_subscriber_count(&self) -> usize {
        self.inner.lan_subscribers.load(Ordering::Acquire)
    }

    pub fn set_lan_subscribers(&self, count: usize) {
        self.inner.lan_subscribers.store(count, Ordering::Release);
    }

    pub fn set_encoder_priority_mode(&self, mode: u8) {
        self.inner.encoder_priority_mode.store(mode, Ordering::Release);
    }

    pub fn set_atlas_strategy(&self, strategy_code: u8, secondary_fps_divisor: u32, allow_dynamic_scale: bool) {
        self.inner.atlas_strategy_code.store(strategy_code, Ordering::Release);
        self.inner.atlas_secondary_fps_divisor.store(secondary_fps_divisor.max(1), Ordering::Release);
        self.inner.atlas_allow_dynamic_scale.store(allow_dynamic_scale, Ordering::Release);
    }

    pub fn encoder_priority_mode(&self) -> u8 {
        self.inner.encoder_priority_mode.load(Ordering::Acquire)
    }

    pub fn supports_live_bitrate_reconfigure(&self) -> bool {
        true
    }

    pub fn applied_encoding(&self) -> (u32, u32, u32) {
        (
            self.inner.applied_bitrate_bps.load(Ordering::Acquire),
            self.inner.applied_fps.load(Ordering::Acquire),
            self.inner.applied_sampling_scale_pct.load(Ordering::Acquire),
        )
    }

    pub fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        let cur_bps = self.inner.applied_bitrate_bps.load(Ordering::Acquire);
        let cur_fps = self.inner.applied_fps.load(Ordering::Acquire);
        let live_bps = if cur_bps > 0 { cur_bps.min(bitrate_bps) } else { bitrate_bps };
        let live_fps = if cur_fps > 0 { cur_fps.min(fps) } else { fps };
        let needs_respawn = {
            let mut cfg = self.inner.cfg.lock().unwrap();
            let meta_changed = cfg.keyframe_interval_sec != keyframe_interval_sec
                || cfg.shows_cursor != shows_cursor;
            let rate_lowered = live_bps < cur_bps || live_fps < cur_fps;
            cfg.bitrate_bps = live_bps;
            cfg.fps = live_fps;
            cfg.keyframe_interval_sec = keyframe_interval_sec;
            cfg.shows_cursor = shows_cursor;
            meta_changed || rate_lowered
        };
        self.inner.ceiling_bitrate_bps.store(bitrate_bps, Ordering::Release);
        self.inner.ceiling_fps.store(fps, Ordering::Release);
        self.inner.applied_bitrate_bps.store(live_bps, Ordering::Release);
        self.inner.applied_fps.store(live_fps, Ordering::Release);
        if needs_respawn {
            if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
                let _ = c.kill();
            }
        }
    }

    fn apply_abr_respawn(&self, bitrate_bps: u32, fps: u32) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.bitrate_bps = bitrate_bps;
            cfg.fps = fps;
        }
        self.inner.applied_bitrate_bps.store(bitrate_bps, Ordering::Release);
        self.inner.applied_fps.store(fps, Ordering::Release);
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    pub fn update_encoding_profile(
        &self,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
        game_mode: bool,
    ) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.game_mode = game_mode;
        }
        self.update_encoding(bitrate_bps, fps, keyframe_interval_sec, shows_cursor);
    }

    pub fn max_bitrate_bps(&self) -> u32 {
        self.inner.ceiling_bitrate_bps.load(Ordering::Acquire)
    }

    pub fn max_fps(&self) -> u32 {
        self.inner.ceiling_fps.load(Ordering::Acquire)
    }

    pub fn is_atlas(&self) -> bool {
        false
    }

    pub fn dimensions(&self) -> (u32, u32) {
        let config = self.inner.cfg.lock().unwrap().clone();
        resolve_capture_region(&config)
            .map(|region| (region.final_w, region.final_h))
            .unwrap_or_default()
    }

    pub fn apply_congestion_bitrate(&self, target_bitrate_bps: u32) {
        let ceiling_bps = self.max_bitrate_bps();
        let (cur_bps, fps) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps))
            .unwrap_or((8_000_000, 30));
        let clamped = target_bitrate_bps.clamp(400_000, ceiling_bps.max(400_000));
        let elapsed_ms = self
            .inner
            .last_respawn
            .lock()
            .map(|t| t.elapsed().as_millis())
            .unwrap_or(0);
        if should_respawn_ffmpeg_for_abr(cur_bps, clamped, fps, fps, elapsed_ms) {
            self.apply_abr_respawn(clamped, fps);
        }
    }

    pub fn apply_congestion_encoding(&self, target_bitrate_bps: u32, target_fps: u32) {
        let ceiling_bps = self.max_bitrate_bps();
        let ceiling_fps = self.max_fps();
        let (cur_bps, cur_fps) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps))
            .unwrap_or((8_000_000, 30));
        let clamped_bps = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(80_000_000));
        let clamped_fps = target_fps.clamp(10, ceiling_fps.max(target_fps).min(144));
        let elapsed_ms = self
            .inner
            .last_respawn
            .lock()
            .map(|t| t.elapsed().as_millis())
            .unwrap_or(0);
        if should_respawn_ffmpeg_for_abr(cur_bps, clamped_bps, cur_fps, clamped_fps, elapsed_ms) {
            self.apply_abr_respawn(clamped_bps, clamped_fps);
        }
    }

    pub fn apply_congestion_encoding_with_scale(
        &self,
        target_bitrate_bps: u32,
        target_fps: u32,
        sampling_scale_pct: u32,
    ) {
        self.inner
            .applied_sampling_scale_pct
            .store(sampling_scale_pct.clamp(50, 100), Ordering::Release);
        self.apply_congestion_encoding(target_bitrate_bps, target_fps);
    }

    pub fn force_keyframe(&self) {
        if let Some(kf) = self.inner.last_keyframe.lock().unwrap().clone() {
            let subs = self.inner.subscribers.lock().unwrap();
            for sub in subs.iter() {
                sub.push(kf.clone());
            }
        }
    }

    pub fn set_lan_direct(&self, _is_lan_direct: bool) {}

    pub fn force_recovery_keyframe(&self, recovery_bitrate_bps: u32) {
        self.apply_congestion_bitrate(recovery_bitrate_bps);
        self.force_keyframe();
    }

    pub fn is_encoder_wedged(&self) -> bool {
        false
    }

    pub fn is_source_stopped(&self) -> bool {
        self.inner.stop_flag.load(Ordering::Acquire)
    }

    pub fn start_config(&self) -> CaptureConfig {
        let mut cfg = self.inner.cfg.lock().unwrap().clone();
        let (bitrate_bps, fps, _scale) = self.applied_encoding();
        cfg.bitrate_bps = bitrate_bps;
        cfg.fps = fps;
        cfg
    }

    pub fn refresh_capture_region(&self) {
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    pub fn switch_display(&self, _display_id: u32, _width: u32, _height: u32) {}

    pub fn set_source_rect(&self, x: f64, y: f64, w: f64, h: f64) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.crop_x = x;
            cfg.crop_y = y;
            cfg.crop_w = w;
            cfg.crop_h = h;
        }
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    pub fn switch_target(&self, target_pid: i32, target_window_id: u32) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.target_pid = target_pid;
            cfg.target_window_id = target_window_id;
        }
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    pub fn update_capture_dimensions(&self, _width: u32, _height: u32) -> bool {
        false
    }

    pub fn last_keyframe_len(&self) -> Option<usize> {
        self.inner.last_keyframe.lock().unwrap().as_ref().map(|f| f.data.len())
    }

    pub fn replay_last_keyframe_to(&self, sub: &Arc<LatestFrameSlot>) {
        if let Some(kf) = self.inner.last_keyframe.lock().unwrap().clone() {
            sub.push(kf);
        }
    }

    pub fn push_cached_keyframe_or_force(&self, sub: &Arc<LatestFrameSlot>) {
        let cached = self.inner.last_keyframe.lock().unwrap().clone();
        if let Some(kf) = cached {
            sub.push(kf);
        } else {
            self.force_keyframe();
        }
    }

    pub fn subscribe(&self) -> Arc<LatestFrameSlot> {
        let sub = LatestFrameSlot::new();
        self.inner.subscribers.lock().unwrap().push(Arc::clone(&sub));
        self.replay_last_keyframe_to(&sub);
        sub
    }

    pub fn unsubscribe(&self, sub: &Arc<LatestFrameSlot>) {
        sub.close();
        let mut subs = self.inner.subscribers.lock().unwrap();
        subs.retain(|s| !Arc::ptr_eq(s, sub));
    }

    pub fn subscriber_count(&self) -> usize {
        self.inner.subscribers.lock().unwrap().len()
    }

    pub fn last_error(&self) -> Option<String> {
        self.inner.last_error.lock().unwrap().clone()
    }
}

impl Drop for CaptureVtSession {
    fn drop(&mut self) {
        self.inner.stop_flag.store(true, Ordering::Relaxed);
        self.inner.slot.close();
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

pub fn set_privacy_screen_active(_active: bool) {}

pub struct HostAudioCaptureSession;

impl HostAudioCaptureSession {
    pub fn start(_on_audio: crate::HostAudioF32Callback) -> anyhow::Result<Self> {
        anyhow::bail!("HOST_AUDIO_UNSUPPORTED_ON_LINUX")
    }
}

pub fn set_local_audio_muted(muted: bool) {
    let val = if muted { "1" } else { "0" };
    let _ = Command::new("pactl")
        .args(["set-sink-mute", "@DEFAULT_SINK@", val])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(test)]
mod x11_socket_tests {
    use super::*;

    #[test]
    fn rejects_stale_unix_socket_and_accepts_live_listener() {
        let dir = std::env::temp_dir().join(format!("zterm-x11-sock-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let sock_path = dir.join("X100");
        {
            let listener = std::os::unix::net::UnixListener::bind(&sock_path).unwrap();
            assert!(is_x11_socket_live_path(&sock_path));
            drop(listener);
        }
        // Socket file still exists after listener drops, so connect must report stale/false.
        assert!(sock_path.exists());
        assert!(!is_x11_socket_live_path(&sock_path));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
