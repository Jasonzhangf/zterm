use crate::{CaptureConfig, EncodedFrame, LatestFrameSlot};
use bytes::Bytes;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct LinuxCaptureInner {
    cfg: Mutex<CaptureConfig>,
    slot: Arc<LatestFrameSlot>,
    subscribers: Mutex<Vec<Arc<LatestFrameSlot>>>,
    last_keyframe: Mutex<Option<EncodedFrame>>,
    last_error: Mutex<Option<String>>,
    stop_flag: AtomicBool,
    child: Mutex<Option<Child>>,
}

pub struct CaptureVtSession {
    inner: Arc<LinuxCaptureInner>,
    worker: Option<std::thread::JoinHandle<()>>,
}

unsafe impl Send for CaptureVtSession {}
unsafe impl Sync for CaptureVtSession {}

fn display_env() -> String {
    std::env::var("DISPLAY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| ":99".to_string())
}

fn resolve_capture_region(cfg: &CaptureConfig) -> (u32, u32, i32, i32) {
    let display = display_env();
    if cfg.target_window_id > 0 {
        let wid = cfg.target_window_id.to_string();
        if let Ok(out) = Command::new("xdotool")
            .env("DISPLAY", &display)
            .args(["getwindowgeometry", "--shell", &wid])
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                let mut x = 0i32;
                let mut y = 0i32;
                let mut w = 0u32;
                let mut h = 0u32;
                for line in text.lines() {
                    if let Some((k, v)) = line.split_once('=') {
                        match k {
                            "X" => x = v.parse().unwrap_or(0),
                            "Y" => y = v.parse().unwrap_or(0),
                            "WIDTH" => w = v.parse().unwrap_or(0),
                            "HEIGHT" => h = v.parse().unwrap_or(0),
                            _ => {}
                        }
                    }
                }
                if w >= 64 && h >= 64 {
                    return ((w / 2) * 2, (h / 2) * 2, x.max(0), y.max(0));
                }
            }
        }
    }
    let w = cfg.width.clamp(320, 1920);
    let h = cfg.height.clamp(240, 1080);
    ((w / 2) * 2, (h / 2) * 2, 0, 0)
}

fn spawn_ffmpeg(cfg: &CaptureConfig) -> std::io::Result<(Child, u32, u32)> {
    let display = display_env();
    let (w, h, x, y) = resolve_capture_region(cfg);
    let fps = cfg.fps.clamp(5, 60);
    let gop = (fps * cfg.keyframe_interval_sec.clamp(2, 20)).max(fps);
    let kbps = (cfg.bitrate_bps / 1000).clamp(400, 20_000);
    let input_spec = format!("{display}+{x},{y}");
    let size_spec = format!("{w}x{h}");
    let fps_str = fps.to_string();
    let gop_str = gop.to_string();
    let rate_str = format!("{kbps}k");
    let buf_str = format!("{}k", (kbps / 4).max(200));

    let child = Command::new("ffmpeg")
        .env("DISPLAY", &display)
        .args([
            "-loglevel", "error",
            "-fflags", "nobuffer",
            "-flags", "low_delay",
            "-f", "x11grab",
            "-framerate", &fps_str,
            "-video_size", &size_spec,
            "-draw_mouse", if cfg.shows_cursor { "1" } else { "0" },
            "-i", &input_spec,
            "-c:v", "libx264",
            "-preset", "ultrafast",
            "-tune", "zerolatency",
            "-profile:v", "baseline",
            "-pix_fmt", "yuv420p",
            "-x264-params", "sliced-threads=0:slices=1:repeat-headers=1:rc-lookahead=0:sync-lookahead=0:bframes=0",
            "-g", &gop_str,
            "-keyint_min", &gop_str,
            "-b:v", &rate_str,
            "-maxrate", &rate_str,
            "-bufsize", &buf_str,
            "-flush_packets", "1",
            "-f", "h264",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()?;
    Ok((child, w, h))
}

fn find_next_start_code(buf: &[u8], from: usize) -> Option<(usize, usize)> {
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
        let spawned = spawn_ffmpeg(&cfg);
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

        let mut buf: Vec<u8> = Vec::with_capacity(256 * 1024);
        let mut read_tmp = [0u8; 32 * 1024];
        let mut pending_au: Vec<u8> = Vec::with_capacity(128 * 1024);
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
                            buf.drain(..sc_pos);
                            continue;
                        }
                        let Some((next_pos, _)) = find_next_start_code(&buf, sc_len) else {
                            break;
                        };
                        let nal_unit = &buf[..next_pos];
                        let nal_type = nal_unit.get(sc_len).map(|b| b & 0x1f).unwrap_or(0);
                        let is_vcl = nal_type == 1 || nal_type == 5;
                        if pending_has_vcl && (nal_type == 7 || nal_type == 9 || is_vcl) && !pending_au.is_empty() {
                            push_frame(
                                &inner,
                                EncodedFrame {
                                    data: Bytes::from(std::mem::take(&mut pending_au)),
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
                        pending_au.extend_from_slice(nal_unit);
                        buf.drain(..next_pos);
                        if is_vcl {
                            push_frame(
                                &inner,
                                EncodedFrame {
                                    data: Bytes::from(std::mem::take(&mut pending_au)),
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
        let slot = LatestFrameSlot::new();
        let inner = Arc::new(LinuxCaptureInner {
            cfg: Mutex::new(cfg),
            slot: Arc::clone(&slot),
            subscribers: Mutex::new(Vec::new()),
            last_keyframe: Mutex::new(None),
            last_error: Mutex::new(None),
            stop_flag: AtomicBool::new(false),
            child: Mutex::new(None),
        });
        let worker_inner = Arc::clone(&inner);
        let worker = std::thread::Builder::new()
            .name("zterm-capture-x11".to_string())
            .spawn(move || run_capture_loop(worker_inner))?;
        Ok((Self { inner, worker: Some(worker) }, slot))
    }

    pub fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.bitrate_bps = bitrate_bps;
            cfg.fps = fps;
            cfg.keyframe_interval_sec = keyframe_interval_sec;
            cfg.shows_cursor = shows_cursor;
        }
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    pub fn max_bitrate_bps(&self) -> u32 {
        self.inner.cfg.lock().map(|c| c.bitrate_bps).unwrap_or(8_000_000)
    }

    pub fn max_fps(&self) -> u32 {
        self.inner.cfg.lock().map(|c| c.fps).unwrap_or(30)
    }

    pub fn apply_congestion_bitrate(&self, target_bitrate_bps: u32) {
        let (cur_bps, fps, kf, shows_cursor) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor))
            .unwrap_or((8_000_000, 30, 6, true));
        let clamped = target_bitrate_bps.clamp(400_000, cur_bps.max(400_000));
        if clamped.abs_diff(cur_bps) * 5 >= cur_bps {
            self.update_encoding(clamped, fps, kf, shows_cursor);
        }
    }

    pub fn apply_congestion_encoding(&self, target_bitrate_bps: u32, target_fps: u32) {
        let (cur_bps, cur_fps, kf, shows_cursor) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor))
            .unwrap_or((8_000_000, 30, 6, true));
        let clamped_bps = target_bitrate_bps.clamp(400_000, cur_bps.max(400_000));
        let clamped_fps = target_fps.clamp(5, cur_fps.max(5));
        if clamped_fps != cur_fps || clamped_bps.abs_diff(cur_bps) * 5 >= cur_bps {
            self.update_encoding(clamped_bps, clamped_fps, kf, shows_cursor);
        }
    }

    pub fn force_keyframe(&self) {
        if let Some(kf) = self.inner.last_keyframe.lock().unwrap().clone() {
            let subs = self.inner.subscribers.lock().unwrap();
            for sub in subs.iter() {
                sub.push(kf.clone());
            }
        }
    }

    pub fn refresh_capture_region(&self) {
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    pub fn set_source_rect(&self, _x: f64, _y: f64, _w: f64, _h: f64) {}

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

    pub fn replay_last_keyframe_to(&self, sub: &Arc<LatestFrameSlot>) {
        if let Some(kf) = self.inner.last_keyframe.lock().unwrap().clone() {
            sub.push(kf);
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
