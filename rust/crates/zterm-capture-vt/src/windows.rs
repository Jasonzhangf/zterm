use crate::{covers_same_window_set, CaptureConfig, EncodedFrame, LatestFrameSlot, VirtualDisplayBounds};
use bytes::Bytes;
use std::io::{Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[repr(C)]
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct WindowPlacement {
    length: u32,
    flags: u32,
    show_cmd: u32,
    pt_min_position: Point,
    pt_max_position: Point,
    rc_normal_position: Rect,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct BitmapInfoHeader {
    bi_size: u32,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: u32,
    bi_size_image: u32,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: u32,
    bi_clr_important: u32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct BitmapInfo {
    bmi_header: BitmapInfoHeader,
    bmi_colors: [u32; 1],
}

const BI_RGB: u32 = 0;
const DIB_RGB_COLORS: u32 = 0;
const SRCCOPY: u32 = 0x00CC_0020;
const HALFTONE: i32 = 4;
const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct MonitorInfo {
    cb_size: u32,
    rc_monitor: Rect,
    rc_work: Rect,
    dw_flags: u32,
}

#[repr(C)]
#[derive(Default)]
struct UserObjectFlags {
    inherit: i32,
    reserved: i32,
    flags: u32,
}

const GWL_EXSTYLE: i32 = -20;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_APPWINDOW: u32 = 0x0004_0000;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
const DWMWA_CLOAKED: u32 = 14;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const MONITORINFOF_PRIMARY: u32 = 0x0000_0001;

#[link(name = "user32")]
extern "system" {
    fn GetProcessWindowStation() -> isize;
    fn GetUserObjectInformationW(
        object: isize, index: i32, info: *mut UserObjectFlags, size: u32, needed: *mut u32,
    ) -> i32;
    fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
    fn GetWindowPlacement(hwnd: isize, lpwndpl: *mut WindowPlacement) -> i32;
    fn GetSystemMetrics(index: i32) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
    fn IsIconic(hwnd: isize) -> i32;
    fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
    fn GetWindowTextLengthW(hwnd: isize) -> i32;
    fn GetWindowTextW(hwnd: isize, lp_string: *mut u16, n_max_count: i32) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
    fn EnumWindows(lp_enum_func: extern "system" fn(isize, isize) -> i32, lparam: isize) -> i32;
    fn EnumDisplayMonitors(
        hdc: isize,
        lprc_clip: *const Rect,
        lpfn_enum: extern "system" fn(isize, isize, *mut Rect, isize) -> i32,
        dw_data: isize,
    ) -> i32;
    fn GetMonitorInfoW(hmonitor: isize, lpmi: *mut MonitorInfo) -> i32;
    fn GetDC(hwnd: isize) -> isize;
    fn ReleaseDC(hwnd: isize, hdc: isize) -> i32;
    fn PrintWindow(hwnd: isize, hdc_blt: isize, n_flags: u32) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: isize) -> isize;
    fn DeleteDC(hdc: isize) -> i32;
    fn CreateCompatibleBitmap(hdc: isize, cx: i32, cy: i32) -> isize;
    fn CreateDIBSection(
        hdc: isize,
        pbmi: *const BitmapInfo,
        usage: u32,
        ppv_bits: *mut *mut u8,
        h_section: isize,
        offset: u32,
    ) -> isize;
    fn SelectObject(hdc: isize, h: isize) -> isize;
    fn DeleteObject(ho: isize) -> i32;
    fn BitBlt(
        hdc: isize,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: isize,
        x1: i32,
        y1: i32,
        rop: u32,
    ) -> i32;
    fn StretchBlt(
        hdc_dest: isize,
        x_dest: i32,
        y_dest: i32,
        w_dest: i32,
        h_dest: i32,
        hdc_src: isize,
        x_src: i32,
        y_src: i32,
        w_src: i32,
        h_src: i32,
        rop: u32,
    ) -> i32;
    fn SetStretchBltMode(hdc: isize, mode: i32) -> i32;
    fn GdiFlush() -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmGetWindowAttribute(
        hwnd: isize,
        dw_attribute: u32,
        pv_attribute: *mut core::ffi::c_void,
        cb_attribute: u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(desired_access: u32, inherit: i32, pid: u32) -> isize;
    fn QueryFullProcessImageNameW(
        process: isize,
        flags: u32,
        exe_name: *mut u16,
        size: *mut u32,
    ) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *const core::ffi::c_void, dw_co_init: u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(
        rclsid: *const AudioGuid,
        p_unk_outer: *const core::ffi::c_void,
        dw_cls_context: u32,
        riid: *const AudioGuid,
        ppv: *mut *mut core::ffi::c_void,
    ) -> i32;
    fn CoTaskMemFree(pv: *const core::ffi::c_void);
}

#[repr(C)]
#[derive(Clone, Copy)]
struct AudioGuid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct WaveFormatEx {
    w_format_tag: u16,
    n_channels: u16,
    n_samples_per_sec: u32,
    n_avg_bytes_per_sec: u32,
    n_block_align: u16,
    w_bits_per_sample: u16,
    cb_size: u16,
}

fn query_process_exe_basename(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle == 0 {
            return None;
        }
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        let basename = full.rsplit(['\\', '/']).next()?.trim();
        (!basename.is_empty()).then(|| basename.to_string())
    }
}

#[derive(Debug, Clone, PartialEq)]
struct WindowsDisplayDescriptor {
    id: u32,
    primary: bool,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

impl WindowsDisplayDescriptor {
    fn to_bounds_json(&self) -> serde_json::Value {
        serde_json::json!({
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
        })
    }

    fn title(&self) -> String {
        if self.primary {
            format!("主显示器 ({}×{})", self.width, self.height)
        } else {
            format!("显示器 {} ({}×{})", self.id, self.width, self.height)
        }
    }
}

fn assign_display_ids(raw: Vec<(bool, i32, i32, i32, i32)>) -> Vec<WindowsDisplayDescriptor> {
    let mut entries: Vec<(bool, i32, i32, i32, i32)> = raw
        .into_iter()
        .filter(|(_, _, _, w, h)| *w >= 320 && *h >= 240)
        .collect();
    entries.sort_by_key(|(primary, x, y, w, h)| (!*primary, *x, *y, *w, *h));
    let mut next_secondary = 2u32;
    let mut has_primary = false;
    let mut out = Vec::with_capacity(entries.len());
    for (primary, x, y, width, height) in entries {
        let id = if primary && !has_primary {
            has_primary = true;
            1
        } else if !has_primary && out.is_empty() {
            has_primary = true;
            1
        } else {
            let assigned = next_secondary;
            next_secondary += 1;
            assigned
        };
        out.push(WindowsDisplayDescriptor {
            id,
            primary: id == 1,
            x,
            y,
            width,
            height,
        });
    }
    out
}

extern "system" fn enum_display_monitor_cb(
    hmonitor: isize,
    _hdc: isize,
    _rect: *mut Rect,
    lparam: isize,
) -> i32 {
    unsafe {
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(hmonitor, &mut info) != 0 {
            let raw = &mut *(lparam as *mut Vec<(bool, i32, i32, i32, i32)>);
            let w = info.rc_monitor.right - info.rc_monitor.left;
            let h = info.rc_monitor.bottom - info.rc_monitor.top;
            raw.push((
                (info.dw_flags & MONITORINFOF_PRIMARY) != 0,
                info.rc_monitor.left,
                info.rc_monitor.top,
                w,
                h,
            ));
        }
        1
    }
}

fn interactive_station_visible() -> bool {
    // Non-interactive window stations also return synthetic screen metrics.
    const UOI_FLAGS: i32 = 1;
    const WSF_VISIBLE: u32 = 1;
    let mut flags = UserObjectFlags::default();
    let ok = unsafe {
        GetUserObjectInformationW(
            GetProcessWindowStation(),
            UOI_FLAGS,
            &mut flags,
            std::mem::size_of::<UserObjectFlags>() as u32,
            std::ptr::null_mut(),
        )
    };
    ok != 0 && (flags.flags & WSF_VISIBLE) != 0
}

fn enumerate_windows_displays() -> Vec<WindowsDisplayDescriptor> {
    if !interactive_station_visible() {
        return Vec::new();
    }
    let mut raw: Vec<(bool, i32, i32, i32, i32)> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            0,
            std::ptr::null(),
            enum_display_monitor_cb,
            &mut raw as *mut Vec<(bool, i32, i32, i32, i32)> as isize,
        );
    }
    let displays = assign_display_ids(raw);
    if !displays.is_empty() {
        return displays;
    }
    let w = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let h = unsafe { GetSystemMetrics(SM_CYSCREEN) };
    assign_display_ids(vec![(true, 0, 0, w, h)])
}

pub fn list_attached_display_bounds() -> Vec<VirtualDisplayBounds> {
    enumerate_windows_displays()
        .into_iter()
        .map(|d| VirtualDisplayBounds {
            x: f64::from(d.x),
            y: f64::from(d.y),
            width: f64::from(d.width),
            height: f64::from(d.height),
        })
        .collect()
}

unsafe fn visible_window_rect(hwnd: isize) -> Option<Rect> {
    if IsWindow(hwnd) == 0 {
        return None;
    }
    let mut ext = Rect::default();
    if DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS,
        (&mut ext as *mut Rect).cast(),
        std::mem::size_of::<Rect>() as u32,
    ) == 0
        && ext.right > ext.left
        && ext.bottom > ext.top
    {
        return Some(ext);
    }
    let mut rect = Rect::default();
    (GetWindowRect(hwnd, &mut rect) != 0 && rect.right > rect.left && rect.bottom > rect.top)
        .then_some(rect)
}

pub fn capture_display_bounds(display_id: u32) -> Option<(f64, f64, f64, f64)> {
    let displays = enumerate_windows_displays();
    let target = if display_id == 0 {
        displays.iter().find(|d| d.primary).or_else(|| displays.first())
    } else {
        displays.iter().find(|d| d.id == display_id)
    }?;
    Some((
        f64::from(target.x),
        f64::from(target.y),
        f64::from(target.width),
        f64::from(target.height),
    ))
}

pub fn find_display_by_rect(x: i32, y: i32, w: i32, h: i32) -> Option<(u32, VirtualDisplayBounds)> {
    let displays = enumerate_windows_displays();
    let target = displays
        .iter()
        .find(|d| d.x == x && d.y == y && d.width == w && d.height == h)
        .or_else(|| displays.iter().find(|d| d.width == w && d.height == h))?;
    Some((
        target.id,
        VirtualDisplayBounds {
            x: f64::from(target.x),
            y: f64::from(target.y),
            width: f64::from(target.width),
            height: f64::from(target.height),
        },
    ))
}

struct EnumWindowsTargetsCtx<'a> {
    self_pid: u32,
    displays: &'a [WindowsDisplayDescriptor],
    windows: Vec<serde_json::Value>,
}

fn match_display_for_rect<'a>(
    displays: &'a [WindowsDisplayDescriptor],
    rect: &Rect,
) -> Option<&'a WindowsDisplayDescriptor> {
    let cx = rect.left + (rect.right - rect.left) / 2;
    let cy = rect.top + (rect.bottom - rect.top) / 2;
    displays
        .iter()
        .find(|d| cx >= d.x && cx < d.x + d.width && cy >= d.y && cy < d.y + d.height)
        .or_else(|| displays.first())
}

fn resolve_target_window_rect(
    minimized: bool,
    placement_rect: Option<Rect>,
    visible_rect: Option<Rect>,
) -> Option<Rect> {
    let candidate = if minimized {
        placement_rect.or(visible_rect)
    } else {
        visible_rect
    }?;
    let w = candidate.right - candidate.left;
    let h = candidate.bottom - candidate.top;
    (w >= 200 && h >= 160).then_some(candidate)
}

extern "system" fn enum_window_target_cb(hwnd: isize, lparam: isize) -> i32 {
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let minimized = IsIconic(hwnd) != 0;
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TOOLWINDOW) != 0 && (ex_style & WS_EX_APPWINDOW) == 0 {
            return 1;
        }
        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        ) == 0
            && cloaked != 0
        {
            return 1;
        }
        let title_len = GetWindowTextLengthW(hwnd);
        if title_len <= 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let ctx = &mut *(lparam as *mut EnumWindowsTargetsCtx<'_>);
        if pid == 0 || pid == ctx.self_pid {
            return 1;
        }
        let placement_rect = if minimized {
            let mut wp = WindowPlacement {
                length: std::mem::size_of::<WindowPlacement>() as u32,
                ..Default::default()
            };
            (GetWindowPlacement(hwnd, &mut wp) != 0).then_some(wp.rc_normal_position)
        } else {
            None
        };
        let Some(rect) = resolve_target_window_rect(
            minimized,
            placement_rect,
            if minimized { None } else { visible_window_rect(hwnd) },
        ) else {
            return 1;
        };
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        let mut buf = vec![0u16; (title_len as usize).min(512) + 1];
        let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if copied <= 0 {
            return 1;
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize]).trim().to_string();
        if title.is_empty() {
            return 1;
        }
        let exe_basename = query_process_exe_basename(pid);
        if crate::windows_identity::is_ignored_windows_window(&title, exe_basename.as_deref()) {
            return 1;
        }
        let (owner_name, app_bundle_id) =
            crate::windows_identity::resolve_windows_app_identity(exe_basename.as_deref(), &title);
        let disp = match_display_for_rect(ctx.displays, &rect);
        let display_id = disp.map(|d| d.id.to_string()).unwrap_or_else(|| "1".to_string());
        let display_bounds = disp
            .map(|d| d.to_bounds_json())
            .unwrap_or_else(|| serde_json::json!({ "x": 0, "y": 0, "width": 1920, "height": 1080 }));
        ctx.windows.push(serde_json::json!({
            "windowId": hwnd.to_string(),
            "ownerName": owner_name,
            "appBundleId": app_bundle_id,
            "pid": pid as i32,
            "title": title,
            "frame": {
                "x": rect.left,
                "y": rect.top,
                "width": w,
                "height": h,
            },
            "sourcePixelWidth": w,
            "sourcePixelHeight": h,
            "displayId": display_id,
            "displayBoundsTopLeftPx": display_bounds,
            "minimized": minimized,
        }));
        1
    }
}

pub fn list_window_targets_json() -> String {
    let displays = enumerate_windows_displays();
    if displays.is_empty() {
        return serde_json::json!({
            "windows": [], "error": "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE",
            "message": "Windows 采集进程没有可用的交互桌面"
        }).to_string();
    }
    let mut initial_targets: Vec<serde_json::Value> = Vec::with_capacity(displays.len() + 16);
    for disp in &displays {
        let bounds = disp.to_bounds_json();
        initial_targets.push(serde_json::json!({
            "windowId": format!("display:{}", disp.id),
            "ownerName": "桌面全屏",
            "appBundleId": "com.zterm.desktop",
            "pid": 0,
            "title": disp.title(),
            "frame": bounds,
            "sourcePixelWidth": disp.width,
            "sourcePixelHeight": disp.height,
            "displayId": disp.id.to_string(),
            "displayBoundsTopLeftPx": bounds,
        }));
    }
    let mut ctx = EnumWindowsTargetsCtx {
        self_pid: std::process::id(),
        displays: &displays,
        windows: initial_targets,
    };
    unsafe {
        EnumWindows(enum_window_target_cb, &mut ctx as *mut EnumWindowsTargetsCtx<'_> as isize);
    }
    serde_json::json!({ "windows": ctx.windows }).to_string()
}

const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;
const SM_CXSCREEN: i32 = 0;
const SM_CYSCREEN: i32 = 1;

struct WindowsCaptureInner {
    cfg: Mutex<CaptureConfig>,
    ceiling: Mutex<(u32, u32)>,
    canvas_budget: (u32, u32),
    tiles: Vec<[u32; 6]>,
    slot: Arc<LatestFrameSlot>,
    subscribers: Mutex<Vec<Arc<LatestFrameSlot>>>,
    last_keyframe: Mutex<Option<EncodedFrame>>,
    last_keyframe_at: Mutex<Option<Instant>>,
    intentional_restart: AtomicBool,
    sampling_scale_pct: AtomicU32,
    lan_subscribers: AtomicUsize,
    applied_bitrate_bps: AtomicU32,
    applied_fps: AtomicU32,
    last_restart_at: Mutex<Instant>,
    created_at: Instant,
    last_frame_at: Mutex<Option<Instant>>,
    first_frame_ready: AtomicBool,
    last_error: Mutex<Option<String>>,
    stop_flag: AtomicBool,
    child: Mutex<Option<Child>>,
}

pub struct CaptureVtSession {
    inner: Arc<WindowsCaptureInner>,
    worker: Option<std::thread::JoinHandle<()>>,
    audio_worker: Option<std::thread::JoinHandle<()>>,
}

unsafe impl Send for CaptureVtSession {}
unsafe impl Sync for CaptureVtSession {}

fn resolve_ffmpeg_binary() -> PathBuf {
    if let Ok(explicit) = std::env::var("ZTERM_FFMPEG_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let candidate = PathBuf::from(profile).join(".zterm").join("bin").join("ffmpeg.exe");
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from("ffmpeg.exe")
}

fn resolve_capture_region(cfg: &CaptureConfig) -> Option<(u32, u32, i32, i32, u32, u32)> {
    let screen_w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(640);
    let screen_h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(480);
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(screen_w);
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(screen_h);

    if cfg.crop_w > 0.0 && cfg.crop_h > 0.0 {
        let x = (cfg.crop_x.round() as i32).clamp(vx, vx + vw - 64);
        let y = (cfg.crop_y.round() as i32).clamp(vy, vy + vh - 64);
        let raw_w = (cfg.crop_w.round() as i32).clamp(64, vw - (x - vx));
        let raw_h = (cfg.crop_h.round() as i32).clamp(64, vh - (y - vy));
        let cap_w = ((raw_w as u32) / 2) * 2;
        let cap_h = ((raw_h as u32) / 2) * 2;
        let out_w = cap_w.min(cfg.width.max(320));
        let out_h = cap_h.min(cfg.height.max(240));
        return Some((cap_w, cap_h, x, y, (out_w / 2) * 2, (out_h / 2) * 2));
    }

    if cfg.target_window_id > 0 {
        let hwnd = cfg.target_window_id as isize;
        if let Some(rect) = unsafe { visible_window_rect(hwnd) } {
            let cap_w = ((rect.right - rect.left).clamp(64, 3840) as u32) & !1;
            let cap_h = ((rect.bottom - rect.top).clamp(64, 2160) as u32) & !1;
            let (out_w, out_h) = fit_capture_size(cap_w, cap_h, cfg.width.max(320), cfg.height.max(240));
            return Some((cap_w, cap_h, rect.left, rect.top, out_w, out_h));
        }
        return None;
    }

    if cfg.target_display_id > 0 {
        let (dx, dy, dw, dh) = capture_display_bounds(cfg.target_display_id)?;
        let cap_w = ((dw as u32) / 2) * 2;
        let cap_h = ((dh as u32) / 2) * 2;
        let scale_w = cfg.width.clamp(320, cap_w);
        let scale_h = cfg.height.clamp(240, cap_h);
        return Some((
            cap_w,
            cap_h,
            dx.round() as i32,
            dy.round() as i32,
            (scale_w / 2) * 2,
            (scale_h / 2) * 2,
        ));
    }

    let cap_w = ((screen_w as u32) / 2) * 2;
    let cap_h = ((screen_h as u32) / 2) * 2;
    let scale_w = cfg.width.clamp(320, cap_w);
    let scale_h = cfg.height.clamp(240, cap_h);
    Some((cap_w, cap_h, 0, 0, (scale_w / 2) * 2, (scale_h / 2) * 2))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsEncoderBackend {
    Nvenc,
    Qsv,
    Amf,
    MediaFoundation,
    Libx264,
}

struct WindowsEncoderProbeSpec {
    backend: WindowsEncoderBackend,
    codec_name: &'static str,
    probe_args: &'static [&'static str],
}

const WINDOWS_ENCODER_PROBE_TABLE: &[WindowsEncoderProbeSpec] = &[
    WindowsEncoderProbeSpec {
        backend: WindowsEncoderBackend::Nvenc,
        codec_name: "h264_nvenc",
        probe_args: &["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ull", "-rc", "cbr", "-zerolatency", "1"],
    },
    WindowsEncoderProbeSpec {
        backend: WindowsEncoderBackend::Qsv,
        codec_name: "h264_qsv",
        probe_args: &[
            "-vf", "format=nv12",
            "-c:v", "h264_qsv",
            "-preset", "fast",
            "-async_depth", "1",
            "-look_ahead", "0",
            "-profile:v", "baseline",
            "-forced_idr", "1",
            "-aud", "1",
        ],
    },
    WindowsEncoderProbeSpec {
        backend: WindowsEncoderBackend::Amf,
        codec_name: "h264_amf",
        probe_args: &["-c:v", "h264_amf", "-usage", "ultralowlatency"],
    },
    WindowsEncoderProbeSpec {
        backend: WindowsEncoderBackend::MediaFoundation,
        codec_name: "h264_mf",
        probe_args: &["-vf", "format=nv12", "-c:v", "h264_mf", "-hw_encoding", "1"],
    },
    WindowsEncoderProbeSpec {
        backend: WindowsEncoderBackend::Libx264,
        codec_name: "libx264",
        probe_args: &["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency"],
    },
];

fn detect_windows_encoder_backend(ffmpeg: &PathBuf) -> WindowsEncoderBackend {
    static DETECTED: OnceLock<WindowsEncoderBackend> = OnceLock::new();
    if let Ok(override_name) = std::env::var("ZTERM_WIN_ENCODER") {
        let lower = override_name.trim().to_ascii_lowercase();
        for spec in WINDOWS_ENCODER_PROBE_TABLE {
            if spec.codec_name == lower {
                return spec.backend;
            }
        }
    }
    *DETECTED.get_or_init(|| {
        for spec in WINDOWS_ENCODER_PROBE_TABLE {
            let mut cmd = Command::new(ffmpeg);
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=128x128:d=0.05",
                "-frames:v",
                "1",
            ]);
            cmd.args(spec.probe_args);
            cmd.args(["-f", "null", "-"]);
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
            if cmd.status().is_ok_and(|st| st.success()) {
                tracing::info!(encoder = spec.codec_name, "selected Windows low-latency H.264 encoder");
                return spec.backend;
            }
        }
        WindowsEncoderBackend::Libx264
    })
}

#[derive(Clone, Copy)]
enum FfmpegInputSpec {
    GdiGrab {
        cap_w: u32,
        cap_h: u32,
        x: i32,
        y: i32,
        shows_cursor: bool,
    },
    DdaGrab {
        output_idx: u32,
        cap_w: u32,
        cap_h: u32,
        crop_rel_x: i32,
        crop_rel_y: i32,
        display_w: u32,
        display_h: u32,
        shows_cursor: bool,
        gpu_zerocopy: bool,
    },
    RawPipeBgra {
        cap_w: u32,
        cap_h: u32,
    },
}

fn resolve_windows_capture_fps(
    backend: WindowsEncoderBackend,
    requested_fps: u32,
    final_w: u32,
    final_h: u32,
) -> u32 {
    let clamped = requested_fps.clamp(5, 144);
    let is_4k_or_larger = u64::from(final_w) * u64::from(final_h) >= 3840 * 2160;
    if !is_4k_or_larger {
        return clamped;
    }
    match backend {
        WindowsEncoderBackend::Nvenc => clamped,
        WindowsEncoderBackend::Qsv
        | WindowsEncoderBackend::Amf
        | WindowsEncoderBackend::MediaFoundation => clamped.min(60),
        WindowsEncoderBackend::Libx264 => clamped.min(30),
    }
}

fn resolve_windows_gop_seconds(keyframe_interval_sec: u32, bitrate_bps: u32, game_mode: bool) -> u32 {
    if game_mode || bitrate_bps < 6_000_000 {
        2
    } else {
        keyframe_interval_sec.clamp(2, 4)
    }
}

fn build_ffmpeg_args_with_input(
    backend: WindowsEncoderBackend,
    cfg: &CaptureConfig,
    input: FfmpegInputSpec,
    final_w: u32,
    final_h: u32,
) -> Vec<String> {
    let fps = resolve_windows_capture_fps(backend, cfg.fps, final_w, final_h);
    let gop_sec = resolve_windows_gop_seconds(cfg.keyframe_interval_sec, cfg.bitrate_bps, cfg.game_mode);
    let gop = (fps * gop_sec).max(fps * 2);
    let kbps = (cfg.bitrate_bps / 1000).clamp(400, 80_000);
    let fps_str = fps.to_string();
    let gop_str = gop.to_string();
    let rate_str = format!("{kbps}k");
    // Tighten VBV window in game mode to ~2 frames (clamped 800–4000 kbit) so
    // rapid scene changes avoid bursts while keeping crisp motion quality at high bitrate.
    let frame_kbit = (kbps / fps.max(30)).max(1);
    let buf_kbps = if cfg.game_mode {
        (frame_kbit * 2).clamp(800, 4000)
    } else {
        (kbps / 4).max(800)
    };
    let buf_str = format!("{buf_kbps}k");

    let (cap_w, cap_h) = match input {
        FfmpegInputSpec::GdiGrab { cap_w, cap_h, .. }
        | FfmpegInputSpec::DdaGrab { cap_w, cap_h, .. }
        | FfmpegInputSpec::RawPipeBgra { cap_w, cap_h } => (cap_w, cap_h),
    };
    let is_dda_gpu_zerocopy = matches!(input, FfmpegInputSpec::DdaGrab { gpu_zerocopy: true, .. });

    let mut args: Vec<String> = vec![
        "-loglevel".into(), "error".into(),
        "-probesize".into(), "32".into(),
        "-analyzeduration".into(), "0".into(),
        "-fflags".into(), "+nobuffer+discardcorrupt".into(),
        "-flags".into(), "low_delay".into(),
        "-sws_flags".into(), "fast_bilinear".into(),
    ];

    let needs_scale = (final_w, final_h) != (cap_w, cap_h);
    let needs_nv12 = matches!(backend, WindowsEncoderBackend::Qsv | WindowsEncoderBackend::MediaFoundation);

    match input {
        FfmpegInputSpec::GdiGrab { cap_w, cap_h, x, y, shows_cursor } => {
            args.extend([
                "-rtbufsize".into(), if cfg.game_mode { "2M" } else { "4M" }.into(),
                "-f".into(), "gdigrab".into(),
                "-framerate".into(), fps_str,
                "-draw_mouse".into(), if shows_cursor { "1" } else { "0" }.into(),
                "-offset_x".into(), x.to_string(),
                "-offset_y".into(), y.to_string(),
                "-video_size".into(), format!("{cap_w}x{cap_h}"),
                "-i".into(), "desktop".into(),
            ]);
            let mut vf_parts: Vec<String> = Vec::new();
            if needs_scale {
                vf_parts.push(format!("scale={final_w}:{final_h}"));
            }
            if needs_nv12 {
                vf_parts.push("format=nv12".to_string());
            }
            if !vf_parts.is_empty() {
                args.push("-vf".into());
                args.push(vf_parts.join(","));
            }
        }
        FfmpegInputSpec::DdaGrab {
            output_idx,
            cap_w,
            cap_h,
            crop_rel_x,
            crop_rel_y,
            display_w,
            display_h,
            shows_cursor,
            gpu_zerocopy,
        } => {
            let mut chain = format!(
                "ddagrab=output_idx={output_idx}:framerate={fps_str}:draw_mouse={}:allow_fallback=1",
                if shows_cursor { 1 } else { 0 }
            );
            if gpu_zerocopy {
                chain.push_str(&format!(",scale_d3d11=width={final_w}:height={final_h}:format=nv12"));
            } else {
                chain.push_str(",hwdownload,format=bgra");
                if cap_w < display_w || cap_h < display_h || crop_rel_x != 0 || crop_rel_y != 0 {
                    let cx = crop_rel_x.max(0);
                    let cy = crop_rel_y.max(0);
                    chain.push_str(&format!(",crop={cap_w}:{cap_h}:{cx}:{cy}"));
                }
                if needs_scale {
                    chain.push_str(&format!(",scale={final_w}:{final_h}"));
                }
                if needs_nv12 {
                    chain.push_str(",format=nv12");
                }
            }
            args.extend(["-filter_complex".into(), chain]);
        }
        FfmpegInputSpec::RawPipeBgra { cap_w, cap_h } => {
            args.extend([
                "-f".into(), "rawvideo".into(),
                "-pix_fmt".into(), "bgra".into(),
                "-video_size".into(), format!("{cap_w}x{cap_h}"),
                "-framerate".into(), fps_str,
                "-i".into(), "pipe:0".into(),
            ]);
            let mut vf_parts: Vec<String> = Vec::new();
            if needs_scale {
                vf_parts.push(format!("scale={final_w}:{final_h}"));
            }
            if needs_nv12 {
                vf_parts.push("format=nv12".to_string());
            }
            if !vf_parts.is_empty() {
                args.push("-vf".into());
                args.push(vf_parts.join(","));
            }
        }
    }

    match backend {
        WindowsEncoderBackend::Nvenc => {
            let preset = crate::windows_capture_policy::decide_windows_nvenc_preset(cfg.game_mode, fps);
            args.extend([
                "-c:v".into(), "h264_nvenc".into(),
                "-preset".into(), preset.into(),
                "-tune".into(), "ull".into(),
                "-profile:v".into(), "high".into(),
                "-rc".into(), "cbr".into(),
                "-multipass".into(), "qres".into(),
                "-strict_gop".into(), "1".into(),
                "-ldkfs".into(), "1".into(),
                "-zerolatency".into(), "1".into(),
                "-bf".into(), "0".into(),
                "-no-scenecut".into(), "1".into(),
                "-rc-lookahead".into(), "0".into(),
                "-spatial-aq".into(), "1".into(),
                "-aq-strength".into(), "8".into(),
                "-temporal-aq".into(), "0".into(),
                "-forced-idr".into(), "1".into(),
            ]);
            if !is_dda_gpu_zerocopy {
                args.extend(["-pix_fmt".into(), "yuv420p".into()]);
            }
            args.extend([
                "-g".into(), gop_str,
                "-b:v".into(), rate_str.clone(),
                "-maxrate".into(), rate_str,
                "-bufsize".into(), buf_str,
                "-delay".into(), "0".into(),
            ]);
        }
        WindowsEncoderBackend::Qsv => {
            args.extend([
                "-c:v".into(), "h264_qsv".into(),
                "-preset".into(), "veryfast".into(),
                "-async_depth".into(), "1".into(),
                "-extbrc".into(), "0".into(),
                "-bf".into(), "0".into(),
                "-look_ahead".into(), "0".into(),
                "-profile:v".into(), if cfg.game_mode { "high" } else { "baseline" }.into(),
                "-forced_idr".into(), "1".into(),
                "-idr_interval".into(), "0".into(),
                "-aud".into(), "1".into(),
            ]);
            if cfg.game_mode {
                let fps_u64 = u64::from(fps.max(30));
                let max_p_bytes = ((u64::from(cfg.bitrate_bps) / (8 * fps_u64)) * 2).clamp(24_000, 140_000);
                let max_i_bytes = ((u64::from(cfg.bitrate_bps) / (8 * fps_u64)) * 3).clamp(48_000, 200_000);
                args.extend([
                    "-mbbrc".into(), "1".into(),
                    "-max_frame_size_p".into(), max_p_bytes.to_string(),
                    "-max_frame_size_i".into(), max_i_bytes.to_string(),
                ]);
            }
            args.extend([
                "-g".into(), gop_str,
                "-b:v".into(), rate_str.clone(),
                "-maxrate".into(), rate_str,
                "-bufsize".into(), buf_str,
            ]);
        }
        WindowsEncoderBackend::Amf => {
            args.extend([
                "-c:v".into(), "h264_amf".into(),
                "-usage".into(), "ultralowlatency".into(),
                "-quality".into(), "speed".into(),
                "-profile:v".into(), "high".into(),
                "-vbaq".into(), "1".into(),
                "-rc".into(), "cbr".into(),
                "-enforce_hrd".into(), "1".into(),
                "-filler_data".into(), "0".into(),
                "-bf".into(), "0".into(),
                "-pix_fmt".into(), "yuv420p".into(),
                "-g".into(), gop_str,
                "-b:v".into(), rate_str.clone(),
                "-maxrate".into(), rate_str,
                "-bufsize".into(), buf_str,
            ]);
        }
        WindowsEncoderBackend::MediaFoundation => {
            args.extend([
                "-c:v".into(), "h264_mf".into(),
                "-hw_encoding".into(), "1".into(),
                "-rate_control".into(), "cbr".into(),
                "-scenario".into(), "display_remoting".into(),
                "-quality".into(), "70".into(),
                "-g".into(), gop_str,
                "-b:v".into(), rate_str.clone(),
                "-maxrate".into(), rate_str,
                "-bufsize".into(), buf_str,
            ]);
        }
        WindowsEncoderBackend::Libx264 => {
            let extra_game = if cfg.game_mode { ":aq-mode=2:aq-strength=1.0:ratetol=0.1" } else { "" };
            let cbr_params = format!(
                "sliced-threads=0:slices=1:repeat-headers=1:rc-lookahead=0:sync-lookahead=0:bframes=0:scenecut=0:vbv-maxrate={kbps}:vbv-bufsize={buf_kbps}{extra_game}",
            );
            args.extend([
                "-c:v".into(), "libx264".into(),
                "-preset".into(), if cfg.game_mode { "superfast" } else { "ultrafast" }.into(),
                "-tune".into(), "zerolatency".into(),
                "-profile:v".into(), if cfg.game_mode { "high" } else { "baseline" }.into(),
                "-threads".into(), "4".into(),
                "-pix_fmt".into(), "yuv420p".into(),
                "-x264-params".into(), cbr_params,
                "-g".into(), gop_str.clone(),
                "-keyint_min".into(), gop_str,
                "-b:v".into(), rate_str.clone(),
                "-maxrate".into(), rate_str,
                "-bufsize".into(), buf_str,
            ]);
        }
    }

    args.extend([
        "-avioflags".into(), "direct".into(),
        "-flush_packets".into(), "1".into(),
        "-max_delay".into(), "0".into(),
        "-flvflags".into(), "no_duration_filesize".into(),
        "-f".into(), "flv".into(),
        "pipe:1".into(),
    ]);
    args
}

#[cfg(test)]
fn build_ffmpeg_args(
    backend: WindowsEncoderBackend,
    cfg: &CaptureConfig,
    cap_w: u32,
    cap_h: u32,
    x: i32,
    y: i32,
    final_w: u32,
    final_h: u32,
) -> Vec<String> {
    build_ffmpeg_args_with_input(
        backend,
        cfg,
        FfmpegInputSpec::GdiGrab {
            cap_w,
            cap_h,
            x,
            y,
            shows_cursor: cfg.shows_cursor,
        },
        final_w,
        final_h,
    )
}

fn resolve_ddagrab_input(
    cfg: &CaptureConfig,
    backend: WindowsEncoderBackend,
    force_cpu_download: bool,
    cap_w: u32,
    cap_h: u32,
    x: i32,
    y: i32,
) -> Option<FfmpegInputSpec> {
    let displays = enumerate_windows_displays();
    let idx = if cfg.target_display_id > 0 {
        displays.iter().position(|d| d.id == cfg.target_display_id)?
    } else {
        displays
            .iter()
            .position(|d| x >= d.x && x < d.x + d.width && y >= d.y && y < d.y + d.height)
            .or_else(|| displays.iter().position(|d| d.primary))?
    };
    let disp = &displays[idx];
    let disp_w = (disp.width.max(2) as u32) & !1;
    let disp_h = (disp.height.max(2) as u32) & !1;
    let rel_x = (x - disp.x).clamp(0, disp.width.saturating_sub(2));
    let rel_y = (y - disp.y).clamp(0, disp.height.saturating_sub(2));
    let bounded_w = cap_w.min(disp_w);
    let bounded_h = cap_h.min(disp_h);
    let needs_crop = bounded_w < disp_w || bounded_h < disp_h || rel_x != 0 || rel_y != 0;
    let gpu_zerocopy = crate::windows_capture_policy::decide_windows_dda_pipeline(
        crate::windows_capture_policy::WindowsDdaPipelineFacts {
            is_nvenc: matches!(backend, WindowsEncoderBackend::Nvenc),
            needs_crop,
            dda_gpu_zerocopy_failed: force_cpu_download,
        },
    ) == crate::windows_capture_policy::WindowsDdaPipelineMode::GpuZeroCopyD3d11;
    Some(FfmpegInputSpec::DdaGrab {
        output_idx: idx as u32,
        cap_w: bounded_w,
        cap_h: bounded_h,
        crop_rel_x: rel_x,
        crop_rel_y: rel_y,
        display_w: disp_w,
        display_h: disp_h,
        shows_cursor: cfg.shows_cursor,
        gpu_zerocopy,
    })
}

fn scale_windows_output_size(w: u32, h: u32, scale_pct: u32) -> (u32, u32) {
    let pct = scale_pct.clamp(50, 100);
    if pct >= 100 || w < 64 || h < 64 {
        return ((w & !1).max(2), (h & !1).max(2));
    }
    let scaled_w = ((w as u64 * u64::from(pct)) / 100) as u32;
    let scaled_h = ((h as u64 * u64::from(pct)) / 100) as u32;
    let out_w = (scaled_w & !1).clamp(320.min(w & !1), (w & !1).max(2));
    let out_h = (scaled_h & !1).clamp(240.min(h & !1), (h & !1).max(2));
    ((out_w & !1).max(2), (out_h & !1).max(2))
}

fn spawn_ffmpeg(
    cfg: &CaptureConfig,
    budget: (u32, u32),
    tiles: &[[u32; 6]],
    scale_pct: u32,
    force_software: bool,
    force_gdi: bool,
    force_cpu_download: bool,
) -> std::io::Result<(Child, u32, u32, WindowsEncoderBackend, (u32, u32), Vec<[u32; 6]>, bool, bool)> {
    let ffmpeg = resolve_ffmpeg_binary();
    let backend = if force_software {
        WindowsEncoderBackend::Libx264
    } else {
        detect_windows_encoder_backend(&ffmpeg)
    };
    let input_kind = crate::windows_capture_policy::decide_windows_capture_input(
        crate::windows_capture_policy::WindowsCaptureInputFacts {
            has_tiles: !tiles.is_empty(),
            has_target_window: cfg.target_window_id > 0,
            high_fps_or_game: cfg.game_mode || cfg.fps > 60,
            dda_failed: force_gdi,
        },
    );
    if !tiles.is_empty() {
        let cap_w = (budget.0 & !1).max(2);
        let cap_h = (budget.1 & !1).max(2);
        let (base_w, base_h) = fit_capture_size(cap_w, cap_h, cfg.width.max(320), cfg.height.max(240));
        let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
        let args = build_ffmpeg_args_with_input(
            backend,
            cfg,
            FfmpegInputSpec::RawPipeBgra { cap_w, cap_h },
            final_w,
            final_h,
        );
        let mut cmd = Command::new(&ffmpeg);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let child = cmd
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        return Ok((child, final_w, final_h, backend, (cap_w, cap_h), tiles.to_vec(), false, false));
    }
    if cfg.target_window_id > 0 {
        let Some((cap_w, cap_h, _, _, base_w, base_h)) = resolve_capture_region(cfg) else {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "WINDOWS_TARGET_WINDOW_UNAVAILABLE",
            ));
        };
        let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
        let single_tile = vec![[cfg.target_pid as u32, cfg.target_window_id, 0, 0, cap_w, cap_h]];
        let args = build_ffmpeg_args_with_input(
            backend,
            cfg,
            FfmpegInputSpec::RawPipeBgra { cap_w, cap_h },
            final_w,
            final_h,
        );
        let mut cmd = Command::new(&ffmpeg);
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        let child = cmd
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        return Ok((child, final_w, final_h, backend, (cap_w, cap_h), single_tile, false, false));
    }
    let Some((cap_w, cap_h, x, y, out_w, out_h)) = resolve_capture_region(cfg) else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "WINDOWS_TARGET_DISPLAY_UNAVAILABLE",
        ));
    };
    let (base_w, base_h) = fit_capture_size(cap_w, cap_h, out_w, out_h);
    let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
    let dda_input = if input_kind == crate::windows_capture_policy::WindowsCaptureInputKind::DdaGrab {
        resolve_ddagrab_input(cfg, backend, force_cpu_download, cap_w, cap_h, x, y)
    } else {
        None
    };
    let used_dda = dda_input.is_some();
    let used_dda_gpu_zerocopy = matches!(dda_input, Some(FfmpegInputSpec::DdaGrab { gpu_zerocopy: true, .. }));
    let input_spec = dda_input.unwrap_or(FfmpegInputSpec::GdiGrab {
        cap_w,
        cap_h,
        x,
        y,
        shows_cursor: cfg.shows_cursor,
    });
    let args = build_ffmpeg_args_with_input(backend, cfg, input_spec, final_w, final_h);
    let mut cmd = Command::new(&ffmpeg);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = cmd
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    Ok((child, final_w, final_h, backend, (cap_w, cap_h), Vec::new(), used_dda, used_dda_gpu_zerocopy))
}

fn fit_capture_size(cap_w: u32, cap_h: u32, out_w: u32, out_h: u32) -> (u32, u32) {
    let scale = (f64::from(out_w) / f64::from(cap_w))
        .min(f64::from(out_h) / f64::from(cap_h))
        .min(1.0);
    let fit = |dimension| ((f64::from(dimension) * scale) as u32 & !1).max(2);
    (fit(cap_w), fit(cap_h))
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

fn push_frame(inner: &WindowsCaptureInner, frame: EncodedFrame) {
    inner.first_frame_ready.store(true, Ordering::Release);
    if let Ok(mut ts) = inner.last_frame_at.lock() {
        *ts = Some(Instant::now());
    }
    if frame.is_keyframe {
        *inner.last_keyframe.lock().unwrap() = Some(frame.clone());
        *inner.last_keyframe_at.lock().unwrap() = Some(Instant::now());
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

/// Zero-wait exact-length FLV/AVC pipe reader that converts length-prefixed
/// H.264 tags directly into Annex-B access units the instant each tag completes.
struct FlvAnnexBFrameReader {
    buf: Vec<u8>,
    header_parsed: bool,
    nal_len_size: usize,
    cached_sps_pps: Vec<u8>,
}

impl FlvAnnexBFrameReader {
    fn new() -> Self {
        Self {
            buf: Vec::with_capacity(256 * 1024),
            header_parsed: false,
            nal_len_size: 4,
            cached_sps_pps: Vec::new(),
        }
    }

    fn push_bytes(&mut self, data: &[u8], mut on_frame: impl FnMut(Bytes, bool)) {
        self.buf.extend_from_slice(data);
        loop {
            if !self.header_parsed {
                // 9-byte FLV header + 4-byte PreviousTagSize0.
                if self.buf.len() < 13 {
                    return;
                }
                if &self.buf[..3] != b"FLV" {
                    // Resync defensively if garbage precedes the FLV header.
                    if let Some(pos) = self.buf.windows(3).position(|w| w == b"FLV") {
                        self.buf.drain(..pos);
                        continue;
                    }
                    self.buf.clear();
                    return;
                }
                let data_offset = u32::from_be_bytes([
                    self.buf[5],
                    self.buf[6],
                    self.buf[7],
                    self.buf[8],
                ]) as usize;
                let skip = data_offset.saturating_add(4);
                if self.buf.len() < skip {
                    return;
                }
                self.buf.drain(..skip);
                self.header_parsed = true;
            }
            // 11-byte tag header + payload + 4-byte PreviousTagSize.
            if self.buf.len() < 11 {
                return;
            }
            let tag_type = self.buf[0];
            let data_size = ((self.buf[1] as usize) << 16)
                | ((self.buf[2] as usize) << 8)
                | (self.buf[3] as usize);
            let total_len = 11usize.saturating_add(data_size).saturating_add(4);
            if self.buf.len() < total_len {
                return;
            }
            if tag_type == 9 && data_size >= 5 {
                let payload = &self.buf[11..11 + data_size];
                let frame_type = (payload[0] >> 4) & 0x0f;
                let codec_id = payload[0] & 0x0f;
                let avc_packet_type = payload[1];
                if codec_id == 7 {
                    if avc_packet_type == 0 {
                        Self::parse_avc_decoder_config(
                            &mut self.nal_len_size,
                            &mut self.cached_sps_pps,
                            &payload[5..],
                        );
                    } else if avc_packet_type == 1 {
                        if let Some((annexb, is_kf)) = Self::parse_avc_nalus(
                            self.nal_len_size,
                            &mut self.cached_sps_pps,
                            &payload[5..],
                            frame_type == 1,
                        ) {
                            on_frame(Bytes::from(annexb), is_kf);
                        }
                    }
                }
            }
            self.buf.drain(..total_len);
        }
    }

    fn parse_avc_decoder_config(nal_len_size: &mut usize, cached_sps_pps: &mut Vec<u8>, record: &[u8]) {
        // AVCDecoderConfigurationRecord: min 7 bytes.
        if record.len() < 7 {
            return;
        }
        *nal_len_size = ((record[4] & 0x03) as usize) + 1;
        let num_sps = (record[5] & 0x1f) as usize;
        let mut pos = 6usize;
        let mut out = Vec::new();
        for _ in 0..num_sps {
            if pos + 2 > record.len() {
                return;
            }
            let len = u16::from_be_bytes([record[pos], record[pos + 1]]) as usize;
            pos += 2;
            if pos + len > record.len() {
                return;
            }
            if len > 0 {
                out.extend_from_slice(&[0, 0, 0, 1]);
                out.extend_from_slice(&record[pos..pos + len]);
            }
            pos += len;
        }
        if pos >= record.len() {
            return;
        }
        let num_pps = record[pos] as usize;
        pos += 1;
        for _ in 0..num_pps {
            if pos + 2 > record.len() {
                return;
            }
            let len = u16::from_be_bytes([record[pos], record[pos + 1]]) as usize;
            pos += 2;
            if pos + len > record.len() {
                return;
            }
            if len > 0 {
                out.extend_from_slice(&[0, 0, 0, 1]);
                out.extend_from_slice(&record[pos..pos + len]);
            }
            pos += len;
        }
        if !out.is_empty() {
            *cached_sps_pps = out;
        }
    }

    fn parse_avc_nalus(
        nal_len_size: usize,
        cached_sps_pps: &mut Vec<u8>,
        data: &[u8],
        tag_is_keyframe: bool,
    ) -> Option<(Vec<u8>, bool)> {
        let len_size = nal_len_size.clamp(1, 4);
        let mut pos = 0usize;
        let mut out = Vec::with_capacity(data.len() + cached_sps_pps.len() + 16);
        let mut has_idr = false;
        let mut has_sps = false;
        let mut has_vcl = false;
        let mut seen_sps_pps = Vec::new();
        while pos + len_size <= data.len() {
            let mut nal_len = 0usize;
            for b in &data[pos..pos + len_size] {
                nal_len = (nal_len << 8) | (*b as usize);
            }
            pos += len_size;
            if nal_len == 0 || pos + nal_len > data.len() {
                break;
            }
            let nal = &data[pos..pos + nal_len];
            pos += nal_len;
            let nal_type = nal[0] & 0x1f;
            // Strip H.264 Filler Data (NAL type 12).
            if nal_type == 12 {
                continue;
            }
            if nal_type == 7 {
                has_sps = true;
                seen_sps_pps.clear();
                seen_sps_pps.extend_from_slice(&[0, 0, 0, 1]);
                seen_sps_pps.extend_from_slice(nal);
            } else if nal_type == 8 && !seen_sps_pps.is_empty() {
                seen_sps_pps.extend_from_slice(&[0, 0, 0, 1]);
                seen_sps_pps.extend_from_slice(nal);
            } else if nal_type == 5 {
                has_idr = true;
                has_vcl = true;
            } else if nal_type == 1 {
                has_vcl = true;
            }
            out.extend_from_slice(&[0, 0, 0, 1]);
            out.extend_from_slice(nal);
        }
        if !seen_sps_pps.is_empty() {
            *cached_sps_pps = seen_sps_pps;
        }
        if !has_vcl || out.is_empty() {
            return None;
        }
        let is_keyframe = tag_is_keyframe || has_idr;
        if is_keyframe && !has_sps && !cached_sps_pps.is_empty() {
            let mut combined = Vec::with_capacity(cached_sps_pps.len() + out.len());
            combined.extend_from_slice(cached_sps_pps);
            combined.extend_from_slice(&out);
            out = combined;
        }
        Some((out, is_keyframe))
    }
}

fn contains_annexb_nal(au: &[u8], target_type: u8) -> bool {
    let mut pos = 0usize;
    while let Some((sc, sc_len)) = find_next_start_code(au, pos) {
        if let Some(&hdr) = au.get(sc + sc_len) {
            if (hdr & 0x1f) == target_type {
                return true;
            }
        }
        pos = sc + sc_len;
    }
    false
}

fn feed_atlas_frames(
    mut stdin: std::process::ChildStdin,
    inner: Arc<WindowsCaptureInner>,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
    tiles: Vec<[u32; 6]>,
) {
    let w = (canvas_w & !1).max(2) as i32;
    let h = (canvas_h & !1).max(2) as i32;
    let byte_len = (w as usize) * (h as usize) * 4;
    let screen_dc = unsafe { GetDC(0) };
    let atlas_dc = unsafe { CreateCompatibleDC(screen_dc) };
    let tile_dc = unsafe { CreateCompatibleDC(screen_dc) };
    let bmi = BitmapInfo {
        bmi_header: BitmapInfoHeader {
            bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
            bi_width: w,
            bi_height: -h,
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: BI_RGB,
            ..Default::default()
        },
        bmi_colors: [0],
    };
    let mut bits_ptr: *mut u8 = std::ptr::null_mut();
    let atlas_bmp = unsafe { CreateDIBSection(screen_dc, &bmi, DIB_RGB_COLORS, &mut bits_ptr, 0, 0) };
    if atlas_dc == 0 || tile_dc == 0 || atlas_bmp == 0 || bits_ptr.is_null() {
        unsafe {
            if atlas_bmp != 0 { DeleteObject(atlas_bmp); }
            if atlas_dc != 0 { DeleteDC(atlas_dc); }
            if tile_dc != 0 { DeleteDC(tile_dc); }
            if screen_dc != 0 { ReleaseDC(0, screen_dc); }
        }
        return;
    }
    let old_atlas_obj = unsafe { SelectObject(atlas_dc, atlas_bmp) };
    unsafe { SetStretchBltMode(atlas_dc, HALFTONE) };

    let mut scratch_bmp: isize = 0;
    let mut scratch_w: i32 = 0;
    let mut scratch_h: i32 = 0;
    let frame_period = Duration::from_micros(1_000_000 / u64::from(fps.clamp(5, 120)));

    while !inner.stop_flag.load(Ordering::Relaxed) {
        let tick_start = Instant::now();
        let slice = unsafe { std::slice::from_raw_parts_mut(bits_ptr, byte_len) };
        for px in slice.chunks_exact_mut(4) {
            px[0] = 0x1e;
            px[1] = 0x1a;
            px[2] = 0x17;
            px[3] = 0xff;
        }
        for &[_, wid, dx, dy, dw, dh] in &tiles {
            let hwnd = wid as isize;
            let mut win_rect = Rect::default();
            if unsafe { IsWindow(hwnd) == 0 || GetWindowRect(hwnd, &mut win_rect) == 0 } {
                continue;
            }
            let raw_w = (win_rect.right - win_rect.left).max(1);
            let raw_h = (win_rect.bottom - win_rect.top).max(1);
            if raw_w > scratch_w || raw_h > scratch_h || scratch_bmp == 0 {
                let new_w = raw_w.max(scratch_w);
                let new_h = raw_h.max(scratch_h);
                let next_bmp = unsafe { CreateCompatibleBitmap(screen_dc, new_w, new_h) };
                if next_bmp != 0 {
                    unsafe {
                        SelectObject(tile_dc, next_bmp);
                        if scratch_bmp != 0 {
                            DeleteObject(scratch_bmp);
                        }
                    }
                    scratch_bmp = next_bmp;
                    scratch_w = new_w;
                    scratch_h = new_h;
                }
            }
            if scratch_bmp == 0 {
                continue;
            }
            let captured = unsafe {
                PrintWindow(hwnd, tile_dc, PW_RENDERFULLCONTENT) != 0
                    || PrintWindow(hwnd, tile_dc, 0) != 0
                    || BitBlt(tile_dc, 0, 0, raw_w, raw_h, screen_dc, win_rect.left, win_rect.top, SRCCOPY) != 0
            };
            if !captured {
                continue;
            }
            let ext_rect = unsafe { visible_window_rect(hwnd) }.unwrap_or(win_rect);
            let src_x = (ext_rect.left - win_rect.left).clamp(0, (raw_w - 1).max(0));
            let src_y = (ext_rect.top - win_rect.top).clamp(0, (raw_h - 1).max(0));
            let sw = (ext_rect.right - ext_rect.left).clamp(1, (raw_w - src_x).max(1));
            let sh = (ext_rect.bottom - ext_rect.top).clamp(1, (raw_h - src_y).max(1));
            let dest_x = dx as i32;
            let dest_y = dy as i32;
            let dest_w = (dw as i32).max(1);
            let dest_h = (dh as i32).max(1);
            unsafe {
                if sw == dest_w && sh == dest_h {
                    let _ = BitBlt(atlas_dc, dest_x, dest_y, dest_w, dest_h, tile_dc, src_x, src_y, SRCCOPY);
                } else {
                    let _ = StretchBlt(atlas_dc, dest_x, dest_y, dest_w, dest_h, tile_dc, src_x, src_y, sw, sh, SRCCOPY);
                }
            }
        }
        unsafe { GdiFlush() };
        let frame_bytes = unsafe { std::slice::from_raw_parts(bits_ptr as *const u8, byte_len) };
        if stdin.write_all(frame_bytes).is_err() {
            break;
        }
        let elapsed = tick_start.elapsed();
        if elapsed < frame_period {
            std::thread::sleep(frame_period - elapsed);
        }
    }

    unsafe {
        SelectObject(atlas_dc, old_atlas_obj);
        if scratch_bmp != 0 {
            DeleteObject(scratch_bmp);
        }
        DeleteObject(atlas_bmp);
        DeleteDC(tile_dc);
        DeleteDC(atlas_dc);
        ReleaseDC(0, screen_dc);
    }
}

fn run_capture_loop(inner: Arc<WindowsCaptureInner>) {
    let started_at = Instant::now();
    let mut force_software_fallback = false;
    let mut force_gdi_fallback = false;
    let mut force_cpu_download_fallback = false;
    let budget = inner.canvas_budget;
    let tiles = inner.tiles.clone();
    while !inner.stop_flag.load(Ordering::Relaxed) {
        let cfg = inner.cfg.lock().unwrap().clone();
        let scale_pct = inner.sampling_scale_pct.load(Ordering::Relaxed);
        let spawned = spawn_ffmpeg(
            &cfg,
            budget,
            &tiles,
            scale_pct,
            force_software_fallback,
            force_gdi_fallback,
            force_cpu_download_fallback,
        );
        let (mut child, w, h, backend, feed_canvas, feed_tiles, used_dda, used_dda_gpu_zerocopy) = match spawned {
            Ok(ok) => ok,
            Err(err) => {
                *inner.last_error.lock().unwrap() = Some(format!("ffmpeg capture spawn failed: {err}"));
                if err.kind() == std::io::ErrorKind::NotFound {
                    break;
                }
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
        };
        let mut stdout = child.stdout.take().expect("ffmpeg stdout piped");
        let stderr_opt = child.stderr.take();
        let stdin_opt = child.stdin.take();
        let child_emitted = Arc::new(AtomicBool::new(false));
        let child_exited = Arc::new(AtomicBool::new(false));
        *inner.child.lock().unwrap() = Some(child);

        let stderr_handle = stderr_opt.map(|stderr| {
            std::thread::Builder::new()
                .name("zterm-ffmpeg-stderr-win".to_string())
                .spawn(move || {
                    use std::io::BufRead;
                    let reader = std::io::BufReader::new(stderr);
                    let mut logged_bytes = 0usize;
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if trimmed.is_empty() || logged_bytes >= 4096 {
                            continue;
                        }
                        logged_bytes = logged_bytes.saturating_add(trimmed.len());
                        tracing::warn!(?backend, ffmpeg_stderr = %trimmed, "Windows ffmpeg stderr");
                    }
                })
                .ok()
        }).flatten();

        let dda_watchdog_handle = if used_dda && !force_gdi_fallback {
            let wd_inner = Arc::clone(&inner);
            let wd_emitted = Arc::clone(&child_emitted);
            let wd_exited = Arc::clone(&child_exited);
            std::thread::Builder::new()
                .name("zterm-dda-watchdog-win".to_string())
                .spawn(move || {
                    for _ in 0..25 {
                        if wd_emitted.load(Ordering::Acquire)
                            || wd_exited.load(Ordering::Acquire)
                            || wd_inner.stop_flag.load(Ordering::Acquire)
                            || wd_inner.intentional_restart.load(Ordering::Acquire)
                        {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    if !wd_emitted.load(Ordering::Acquire)
                        && !wd_exited.load(Ordering::Acquire)
                        && !wd_inner.stop_flag.load(Ordering::Acquire)
                        && !wd_inner.intentional_restart.load(Ordering::Acquire)
                    {
                        tracing::warn!(
                            ?backend,
                            "ddagrab produced 0 frames within 2500ms; killing ffmpeg to fall back to gdigrab"
                        );
                        if let Some(c) = wd_inner.child.lock().unwrap().as_mut() {
                            let _ = c.kill();
                        }
                    }
                })
                .ok()
        } else {
            None
        };

        let feeder_handle = stdin_opt.map(|stdin| {
            let feeder_inner = Arc::clone(&inner);
            let fps = cfg.fps;
            std::thread::Builder::new()
                .name("zterm-atlas-win-feed".to_string())
                .spawn(move || feed_atlas_frames(stdin, feeder_inner, feed_canvas.0, feed_canvas.1, fps, feed_tiles))
                .ok()
        }).flatten();

        let mut read_tmp = [0u8; 64 * 1024];
        let mut flv_reader = FlvAnnexBFrameReader::new();
        let mut emitted_frames = 0u64;

        while !inner.stop_flag.load(Ordering::Relaxed) {
            match stdout.read(&mut read_tmp) {
                Ok(0) => break,
                Ok(n) => {
                    flv_reader.push_bytes(&read_tmp[..n], |payload, is_keyframe| {
                        push_frame(
                            &inner,
                            EncodedFrame {
                                data: payload,
                                pts_us: started_at.elapsed().as_micros() as i64,
                                is_keyframe,
                                width: w,
                                height: h,
                            },
                        );
                        emitted_frames += 1;
                        if emitted_frames == 1 {
                            child_emitted.store(true, Ordering::Release);
                        }
                    });
                }
                Err(_) => break,
            }
        }
        child_exited.store(true, Ordering::Release);
        if let Some(mut c) = inner.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        if let Some(h) = feeder_handle {
            let _ = h.join();
        }
        if let Some(h) = dda_watchdog_handle {
            let _ = h.join();
        }
        if let Some(h) = stderr_handle {
            let _ = h.join();
        }
        let was_intentional = inner.intentional_restart.swap(false, Ordering::AcqRel);
        if !inner.stop_flag.load(Ordering::Relaxed) {
            match crate::windows_capture_policy::decide_windows_capture_failure(
                crate::windows_capture_policy::WindowsCaptureFailureFacts {
                    intentional_restart: was_intentional,
                    emitted_any_frame: emitted_frames > 0,
                    used_dda,
                    used_dda_gpu_zerocopy,
                    already_forced_cpu_download: force_cpu_download_fallback,
                    already_forced_gdi: force_gdi_fallback,
                    is_software_encoder: matches!(backend, WindowsEncoderBackend::Libx264),
                },
            ) {
                crate::windows_capture_policy::WindowsCaptureFailureDecision::FallbackToCpuDownload => {
                    tracing::warn!(?backend, "ddagrab zero-copy scale_d3d11 exited without emitting frames; falling back to hwdownload");
                    force_cpu_download_fallback = true;
                }
                crate::windows_capture_policy::WindowsCaptureFailureDecision::FallbackToGdiGrab => {
                    tracing::warn!(?backend, "ddagrab exited without emitting frames; falling back to gdigrab");
                    force_gdi_fallback = true;
                }
                crate::windows_capture_policy::WindowsCaptureFailureDecision::FallbackToSoftwareEncoder => {
                    tracing::warn!(?backend, "hardware encoder exited without emitting frames; falling back to libx264");
                    force_software_fallback = true;
                }
                crate::windows_capture_policy::WindowsCaptureFailureDecision::NoFallback => {}
            }
        }
    }
}

const CLSID_MM_DEVICE_ENUMERATOR: AudioGuid = AudioGuid {
    data1: 0xBCDE_0395,
    data2: 0xE52F,
    data3: 0x467C,
    data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
};
const IID_IMM_DEVICE_ENUMERATOR: AudioGuid = AudioGuid {
    data1: 0xA956_64D2,
    data2: 0x9614,
    data3: 0x4F35,
    data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
};
const IID_IAUDIO_CLIENT: AudioGuid = AudioGuid {
    data1: 0x1CB9_AD4C,
    data2: 0xDBFA,
    data3: 0x4C32,
    data4: [0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2],
};
const IID_IAUDIO_CAPTURE_CLIENT: AudioGuid = AudioGuid {
    data1: 0xC8AD_BD64,
    data2: 0xE71E,
    data3: 0x48A0,
    data4: [0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17],
};

struct WasapiComPtr(*mut core::ffi::c_void);

impl Drop for WasapiComPtr {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let vtbl = *(self.0 as *const *const *const core::ffi::c_void);
                let release: extern "system" fn(*mut core::ffi::c_void) -> u32 =
                    core::mem::transmute(*vtbl.add(2));
                release(self.0);
            }
        }
    }
}

struct WasapiComInit {
    uninit: bool,
}

impl WasapiComInit {
    fn init() -> Option<Self> {
        let hr = unsafe { CoInitializeEx(core::ptr::null(), 0) };
        if hr >= 0 {
            Some(Self { uninit: true })
        } else if hr == 0x8001_0106_u32 as i32 {
            Some(Self { uninit: false })
        } else {
            None
        }
    }
}

impl Drop for WasapiComInit {
    fn drop(&mut self) {
        if self.uninit {
            unsafe { CoUninitialize() };
        }
    }
}

fn downmix_resample_to_24k_mono(
    data: *const u8,
    frames: usize,
    channels: usize,
    src_rate: u32,
    is_float32: bool,
    bits_per_sample: u16,
    out: &mut Vec<i16>,
) {
    out.clear();
    if frames == 0 || channels == 0 || src_rate == 0 {
        return;
    }
    let mono_sample = |idx: usize| -> f32 {
        let mut sum = 0.0f32;
        if is_float32 && bits_per_sample == 32 {
            let ptr = unsafe { core::slice::from_raw_parts(data as *const f32, frames * channels) };
            for ch in 0..channels {
                sum += ptr[idx * channels + ch];
            }
        } else if bits_per_sample == 16 {
            let ptr = unsafe { core::slice::from_raw_parts(data as *const i16, frames * channels) };
            for ch in 0..channels {
                sum += f32::from(ptr[idx * channels + ch]) / 32768.0;
            }
        }
        (sum / channels as f32).clamp(-1.0, 1.0)
    };
    const TARGET_RATE: u32 = 24_000;
    if src_rate == TARGET_RATE {
        out.reserve(frames);
        for i in 0..frames {
            out.push((mono_sample(i) * 32767.0).round() as i16);
        }
        return;
    }
    let out_len = ((frames as u64 * u64::from(TARGET_RATE)) / u64::from(src_rate)).max(1) as usize;
    out.reserve(out_len);
    let step = f64::from(src_rate) / f64::from(TARGET_RATE);
    for o in 0..out_len {
        let src_pos = (o as f64) * step;
        let idx0 = (src_pos.floor() as usize).min(frames - 1);
        let idx1 = (idx0 + 1).min(frames - 1);
        let frac = (src_pos - idx0 as f64) as f32;
        let s = mono_sample(idx0) * (1.0 - frac) + mono_sample(idx1) * frac;
        out.push((s * 32767.0).round() as i16);
    }
}

fn run_wasapi_loopback(inner: Arc<WindowsCaptureInner>, on_audio: crate::AudioPcmCallback) {
    let Some(_com) = WasapiComInit::init() else {
        tracing::warn!("WASAPI loopback CoInitializeEx failed; continuing video without audio");
        return;
    };
    unsafe {
        let mut enum_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if CoCreateInstance(
            &CLSID_MM_DEVICE_ENUMERATOR,
            core::ptr::null(),
            0x17, // CLSCTX_ALL
            &IID_IMM_DEVICE_ENUMERATOR,
            &mut enum_raw,
        ) < 0
            || enum_raw.is_null()
        {
            tracing::warn!("WASAPI IMMDeviceEnumerator unavailable; continuing video without audio");
            return;
        }
        let enumerator = WasapiComPtr(enum_raw);
        let enum_vtbl = *(enumerator.0 as *const *const *const core::ffi::c_void);
        let get_default_endpoint: extern "system" fn(
            *mut core::ffi::c_void,
            u32,
            u32,
            *mut *mut core::ffi::c_void,
        ) -> i32 = core::mem::transmute(*enum_vtbl.add(4));
        let mut dev_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if get_default_endpoint(enumerator.0, 0, 1, &mut dev_raw) < 0 || dev_raw.is_null() {
            tracing::warn!("WASAPI default render audio endpoint unavailable");
            return;
        }
        let device = WasapiComPtr(dev_raw);
        let dev_vtbl = *(device.0 as *const *const *const core::ffi::c_void);
        let activate: extern "system" fn(
            *mut core::ffi::c_void,
            *const AudioGuid,
            u32,
            *const core::ffi::c_void,
            *mut *mut core::ffi::c_void,
        ) -> i32 = core::mem::transmute(*dev_vtbl.add(3));
        let mut client_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if activate(device.0, &IID_IAUDIO_CLIENT, 0x17, core::ptr::null(), &mut client_raw) < 0
            || client_raw.is_null()
        {
            tracing::warn!("WASAPI IAudioClient activation failed");
            return;
        }
        let client = WasapiComPtr(client_raw);
        let client_vtbl = *(client.0 as *const *const *const core::ffi::c_void);
        let initialize: extern "system" fn(
            *mut core::ffi::c_void,
            u32,
            u32,
            i64,
            i64,
            *const WaveFormatEx,
            *const AudioGuid,
        ) -> i32 = core::mem::transmute(*client_vtbl.add(3));
        let get_mix_format: extern "system" fn(
            *mut core::ffi::c_void,
            *mut *mut WaveFormatEx,
        ) -> i32 = core::mem::transmute(*client_vtbl.add(8));
        let start_client: extern "system" fn(*mut core::ffi::c_void) -> i32 =
            core::mem::transmute(*client_vtbl.add(10));
        let stop_client: extern "system" fn(*mut core::ffi::c_void) -> i32 =
            core::mem::transmute(*client_vtbl.add(11));
        let get_service: extern "system" fn(
            *mut core::ffi::c_void,
            *const AudioGuid,
            *mut *mut core::ffi::c_void,
        ) -> i32 = core::mem::transmute(*client_vtbl.add(14));

        let mut mix_fmt: *mut WaveFormatEx = core::ptr::null_mut();
        if get_mix_format(client.0, &mut mix_fmt) < 0 || mix_fmt.is_null() {
            tracing::warn!("WASAPI GetMixFormat failed");
            return;
        }
        let wfx = *mix_fmt;
        let is_float32 = if wfx.w_format_tag == 3 {
            true
        } else if wfx.w_format_tag == 0xFFFE && wfx.cb_size >= 22 {
            // SubFormat GUID offset in WAVEFORMATEXTENSIBLE is +24 bytes from start (+20..24 data1)
            let sub_data1 = *((mix_fmt as *const u8).add(24) as *const u32);
            sub_data1 == 3
        } else {
            false
        };
        // Initialize 100ms shared loopback buffer (1_000_000 100ns units).
        const AUDCLNT_STREAMFLAGS_LOOPBACK: u32 = 0x0002_0000;
        let init_hr = initialize(
            client.0,
            0,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            1_000_000,
            0,
            mix_fmt,
            core::ptr::null(),
        );
        CoTaskMemFree(mix_fmt as *const core::ffi::c_void);
        if init_hr < 0 {
            tracing::warn!(init_hr, "WASAPI Initialize loopback failed");
            return;
        }
        let mut cap_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if get_service(client.0, &IID_IAUDIO_CAPTURE_CLIENT, &mut cap_raw) < 0 || cap_raw.is_null() {
            tracing::warn!("WASAPI GetService IAudioCaptureClient failed");
            return;
        }
        let capture = WasapiComPtr(cap_raw);
        let cap_vtbl = *(capture.0 as *const *const *const core::ffi::c_void);
        let get_buffer: extern "system" fn(
            *mut core::ffi::c_void,
            *mut *mut u8,
            *mut u32,
            *mut u32,
            *mut u64,
            *mut u64,
        ) -> i32 = core::mem::transmute(*cap_vtbl.add(3));
        let release_buffer: extern "system" fn(*mut core::ffi::c_void, u32) -> i32 =
            core::mem::transmute(*cap_vtbl.add(4));
        let get_next_packet_size: extern "system" fn(*mut core::ffi::c_void, *mut u32) -> i32 =
            core::mem::transmute(*cap_vtbl.add(5));

        if start_client(client.0) < 0 {
            tracing::warn!("WASAPI Start failed");
            return;
        }
        tracing::info!(
            channels = wfx.n_channels,
            sample_rate = wfx.n_samples_per_sec,
            bits = wfx.w_bits_per_sample,
            is_float32,
            "WASAPI loopback audio capture started"
        );
        let mut pcm_out: Vec<i16> = Vec::with_capacity(1024);
        const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;
        while !inner.stop_flag.load(Ordering::Relaxed) {
            let mut packet_frames: u32 = 0;
            while get_next_packet_size(capture.0, &mut packet_frames) >= 0 && packet_frames > 0 {
                let mut data_ptr: *mut u8 = core::ptr::null_mut();
                let mut num_frames: u32 = 0;
                let mut flags: u32 = 0;
                if get_buffer(
                    capture.0,
                    &mut data_ptr,
                    &mut num_frames,
                    &mut flags,
                    core::ptr::null_mut(),
                    core::ptr::null_mut(),
                ) < 0
                {
                    break;
                }
                if (flags & AUDCLNT_BUFFERFLAGS_SILENT) == 0 && !data_ptr.is_null() && num_frames > 0 {
                    downmix_resample_to_24k_mono(
                        data_ptr,
                        num_frames as usize,
                        wfx.n_channels as usize,
                        wfx.n_samples_per_sec,
                        is_float32,
                        wfx.w_bits_per_sample,
                        &mut pcm_out,
                    );
                    if !pcm_out.is_empty() && pcm_out.iter().any(|&s| s != 0) {
                        on_audio(&pcm_out, 24_000);
                    }
                }
                let _ = release_buffer(capture.0, num_frames);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = stop_client(client.0);
    }
}

impl CaptureVtSession {
    pub fn start(cfg: CaptureConfig) -> anyhow::Result<(Self, Arc<LatestFrameSlot>)> {
        let budget = (cfg.width, cfg.height);
        Self::start_with_tiles(cfg, budget, &[])
    }

    pub fn start_with_tiles(
        cfg: CaptureConfig,
        budget: (u32, u32),
        tiles: &[[u32; 6]],
    ) -> anyhow::Result<(Self, Arc<LatestFrameSlot>)> {
        if tiles.is_empty() && cfg.target_window_id > 0 {
            anyhow::ensure!(
                unsafe { visible_window_rect(cfg.target_window_id as isize).is_some() },
                "WINDOWS_TARGET_WINDOW_UNAVAILABLE"
            );
        } else if tiles.is_empty() {
            anyhow::ensure!(
                capture_display_bounds(cfg.target_display_id).is_some(),
                "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE"
            );
        } else {
            anyhow::ensure!(
                interactive_station_visible(),
                "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE"
            );
        }
        let ceiling_bps = cfg.bitrate_bps.max(400_000);
        let ceiling_fps = cfg.fps.clamp(5, 144);
        let mut initial_cfg = cfg;
        let is_4k_or_larger = u64::from(initial_cfg.width) * u64::from(initial_cfg.height) >= 3840 * 2160;
        initial_cfg.fps = crate::windows_capture_policy::decide_windows_initial_fps(
            initial_cfg.game_mode,
            is_4k_or_larger,
            ceiling_fps,
        );
        let initial_bitrate_bps = initial_cfg.bitrate_bps;
        let initial_fps = initial_cfg.fps;
        let slot = LatestFrameSlot::new();
        let inner = Arc::new(WindowsCaptureInner {
            cfg: Mutex::new(initial_cfg),
            ceiling: Mutex::new((ceiling_bps, ceiling_fps)),
            canvas_budget: ((budget.0 & !1).max(2), (budget.1 & !1).max(2)),
            tiles: tiles.to_vec(),
            slot: Arc::clone(&slot),
            subscribers: Mutex::new(Vec::new()),
            last_keyframe: Mutex::new(None),
            last_keyframe_at: Mutex::new(None),
            intentional_restart: AtomicBool::new(false),
            sampling_scale_pct: AtomicU32::new(100),
            lan_subscribers: AtomicUsize::new(0),
            applied_bitrate_bps: AtomicU32::new(initial_bitrate_bps),
            applied_fps: AtomicU32::new(initial_fps),
            last_restart_at: Mutex::new(Instant::now()),
            created_at: Instant::now(),
            last_frame_at: Mutex::new(None),
            first_frame_ready: AtomicBool::new(false),
            last_error: Mutex::new(None),
            stop_flag: AtomicBool::new(false),
            child: Mutex::new(None),
        });
        let on_audio_cb = inner.cfg.lock().ok().and_then(|c| c.on_audio.clone());
        let audio_worker = on_audio_cb.and_then(|cb| {
            let audio_inner = Arc::clone(&inner);
            std::thread::Builder::new()
                .name("zterm-audio-win".to_string())
                .spawn(move || run_wasapi_loopback(audio_inner, cb))
                .ok()
        });
        let worker_inner = Arc::clone(&inner);
        let worker = std::thread::Builder::new()
            .name("zterm-capture-win".to_string())
            .spawn(move || run_capture_loop(worker_inner))?;
        Ok((Self { inner, worker: Some(worker), audio_worker }, slot))
    }

    pub fn source_slot(&self) -> std::sync::Weak<LatestFrameSlot> {
        Arc::downgrade(&self.inner.slot)
    }

    pub fn matches_tiles(&self, tiles: &[[u32; 6]]) -> bool {
        self.inner.tiles == tiles
    }

    pub fn tiles(&self) -> &[[u32; 6]] {
        &self.inner.tiles
    }

    pub fn covers_same_windows(&self, tiles: &[[u32; 6]]) -> bool {
        covers_same_window_set(&self.inner.tiles, tiles)
    }

    pub fn set_atlas_primary(&self, _window_id: u32, _exclusive: bool, _path_constrained: bool) -> bool {
        true
    }

    pub fn wait_for_startup(&self, timeout_milliseconds: u32) -> anyhow::Result<()> {
        let deadline = Instant::now() + Duration::from_millis(u64::from(timeout_milliseconds));
        while Instant::now() < deadline {
            if self.inner.first_frame_ready.load(Ordering::Acquire) {
                return Ok(());
            }
            if let Some(err) = self.last_error() {
                anyhow::bail!(err);
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        if let Some(err) = self.last_error() {
            anyhow::bail!(err);
        }
        Ok(())
    }

    pub fn update_encoding(&self, bitrate_bps: u32, fps: u32, keyframe_interval_sec: u32, shows_cursor: bool) {
        let ceiling_bps = bitrate_bps.max(400_000);
        let ceiling_fps = fps.clamp(5, 144);
        *self.inner.ceiling.lock().unwrap() = (ceiling_bps, ceiling_fps);
        self.apply_runtime_encoding(ceiling_bps, ceiling_fps, keyframe_interval_sec, shows_cursor, None);
    }

    pub fn update_encoding_profile(
        &self,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
        game_mode: bool,
    ) {
        let ceiling_bps = bitrate_bps.max(400_000);
        let ceiling_fps = fps.clamp(5, 144);
        *self.inner.ceiling.lock().unwrap() = (ceiling_bps, ceiling_fps);
        let is_4k_or_larger =
            u64::from(self.inner.canvas_budget.0) * u64::from(self.inner.canvas_budget.1) >= 3840 * 2160;
        let initial_fps = crate::windows_capture_policy::decide_windows_initial_fps(
            game_mode,
            is_4k_or_larger,
            ceiling_fps,
        );
        let needs_restart = {
            let cfg = self.inner.cfg.lock().unwrap();
            cfg.game_mode != game_mode
                || cfg.shows_cursor != shows_cursor
                || cfg.keyframe_interval_sec != keyframe_interval_sec
                || cfg.bitrate_bps.abs_diff(ceiling_bps) * 100 >= cfg.bitrate_bps.max(1) * 30
                || cfg.fps.abs_diff(initial_fps) * 100 >= cfg.fps.max(1) * 30
        };
        if needs_restart {
            self.apply_runtime_encoding(ceiling_bps, initial_fps, keyframe_interval_sec, shows_cursor, Some(game_mode));
        }
    }

    fn request_ffmpeg_restart(&self) {
        self.inner.intentional_restart.store(true, Ordering::Release);
        *self.inner.last_restart_at.lock().unwrap() = Instant::now();
        if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    fn apply_runtime_encoding(
        &self,
        bitrate_bps: u32,
        fps: u32,
        keyframe_interval_sec: u32,
        shows_cursor: bool,
        game_mode: Option<bool>,
    ) {
        let clamped_fps = fps.clamp(5, 144);
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.bitrate_bps = bitrate_bps;
            cfg.fps = clamped_fps;
            cfg.keyframe_interval_sec = keyframe_interval_sec;
            cfg.shows_cursor = shows_cursor;
            if let Some(gm) = game_mode {
                cfg.game_mode = gm;
            }
        }
        self.inner.applied_bitrate_bps.store(bitrate_bps, Ordering::Release);
        self.inner.applied_fps.store(clamped_fps, Ordering::Release);
        self.request_ffmpeg_restart();
    }

    pub fn inc_lan_subscribers(&self) -> usize {
        self.inner.lan_subscribers.fetch_add(1, Ordering::AcqRel) + 1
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

    pub fn switch_display(&self, _display_id: u32, _width: u32, _height: u32) {}

    pub fn supports_live_bitrate_reconfigure(&self) -> bool {
        false
    }

    pub fn applied_encoding(&self) -> (u32, u32, u32) {
        (
            self.inner.applied_bitrate_bps.load(Ordering::Acquire),
            self.inner.applied_fps.load(Ordering::Acquire),
            self.inner.sampling_scale_pct.load(Ordering::Acquire),
        )
    }

    pub fn max_bitrate_bps(&self) -> u32 {
        self.inner.ceiling.lock().map(|c| c.0).unwrap_or(8_000_000)
    }

    pub fn max_fps(&self) -> u32 {
        self.inner.ceiling.lock().map(|c| c.1).unwrap_or(30)
    }

    pub fn dimensions(&self) -> (u32, u32) {
        let cfg = self.inner.cfg.lock().unwrap();
        if !self.inner.tiles.is_empty() {
            return fit_capture_size(
                self.inner.canvas_budget.0,
                self.inner.canvas_budget.1,
                cfg.width.max(320),
                cfg.height.max(240),
            );
        }
        let Some((cap_w, cap_h, _, _, out_w, out_h)) = resolve_capture_region(&cfg) else {
            return (0, 0);
        };
        fit_capture_size(cap_w, cap_h, out_w, out_h)
    }

    pub fn apply_congestion_bitrate(&self, target_bitrate_bps: u32) {
        if self.inner.last_restart_at.lock().unwrap().elapsed() < Duration::from_secs(8) {
            return;
        }
        let ceiling_bps = self.max_bitrate_bps().max(400_000);
        let (cur_bps, fps, kf, shows_cursor) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor))
            .unwrap_or((8_000_000, 30, 4, true));
        let clamped = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(80_000_000));
        if clamped.abs_diff(cur_bps) * 100 >= cur_bps.max(1) * 35 {
            self.apply_runtime_encoding(clamped, fps, kf, shows_cursor, None);
        }
    }

    pub fn apply_congestion_encoding(&self, target_bitrate_bps: u32, target_fps: u32) {
        if self.inner.last_restart_at.lock().unwrap().elapsed() < Duration::from_secs(8) {
            return;
        }
        let (ceiling_bps, ceiling_fps) = *self.inner.ceiling.lock().unwrap();
        let (cur_bps, cur_fps, kf, shows_cursor) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor))
            .unwrap_or((8_000_000, 30, 4, true));
        let clamped_bps = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(80_000_000));
        let clamped_fps = target_fps.clamp(10, ceiling_fps.max(target_fps).min(144));
        let significant_bps = clamped_bps.abs_diff(cur_bps) * 100 >= cur_bps.max(1) * 35;
        let significant_fps = clamped_fps.abs_diff(cur_fps) * 100 >= cur_fps.max(1) * 35;
        if significant_bps || significant_fps {
            self.apply_runtime_encoding(clamped_bps, clamped_fps, kf, shows_cursor, None);
        }
    }

    pub fn apply_congestion_encoding_with_scale(
        &self,
        target_bitrate_bps: u32,
        target_fps: u32,
        sampling_scale_pct: u32,
    ) {
        let next_scale = sampling_scale_pct.clamp(50, 100);
        let prev_scale = self.inner.sampling_scale_pct.load(Ordering::Acquire);
        let scale_changed = next_scale != prev_scale;
        let (ceiling_bps, ceiling_fps) = *self.inner.ceiling.lock().unwrap();
        let (cur_bps, cur_fps, kf, shows_cursor, _game_mode) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor, c.game_mode))
            .unwrap_or((8_000_000, 30, 4, true, false));
        let cooldown = Duration::from_secs(8);
        let cooldown_elapsed = self.inner.last_restart_at.lock().unwrap().elapsed() >= cooldown;
        let clamped_bps = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(80_000_000));
        let clamped_fps = target_fps.clamp(10, ceiling_fps.max(target_fps).min(144));
        let severe_drop = (clamped_bps < cur_bps && (cur_bps - clamped_bps) * 100 >= cur_bps.max(1) * 45)
            || (clamped_fps < cur_fps && (cur_fps - clamped_fps) * 100 >= cur_fps.max(1) * 45);
        let large_recovery = (clamped_bps > cur_bps && (clamped_bps - cur_bps) * 100 >= cur_bps.max(1) * 35)
            || (clamped_fps > cur_fps && (clamped_fps - cur_fps) * 100 >= cur_fps.max(1) * 25);
        let decision = crate::windows_capture_policy::decide_windows_ffmpeg_reconfigure(
            crate::windows_capture_policy::WindowsFfmpegReconfigureFacts {
                cooldown_elapsed,
                scale_changed,
                severe_drop,
                large_recovery,
            },
        );
        if decision == crate::windows_capture_policy::WindowsFfmpegReconfigureDecision::RestartFfmpeg {
            self.inner.sampling_scale_pct.store(next_scale, Ordering::Release);
            self.apply_runtime_encoding(clamped_bps, clamped_fps, kf, shows_cursor, None);
        }
    }

    pub fn force_recovery_keyframe(&self, recovery_bitrate_bps: u32) {
        self.apply_congestion_bitrate(recovery_bitrate_bps);
        self.force_keyframe();
    }

    pub fn is_encoder_wedged(&self) -> bool {
        if self.inner.stop_flag.load(Ordering::Acquire) {
            return true;
        }
        if !self.inner.first_frame_ready.load(Ordering::Acquire) {
            return self.inner.created_at.elapsed() >= Duration::from_secs(6);
        }
        if self.subscriber_count() > 0 {
            if let Ok(ts) = self.inner.last_frame_at.lock() {
                if let Some(at) = *ts {
                    return at.elapsed() >= Duration::from_secs(8);
                }
            }
        }
        false
    }

    pub fn force_keyframe(&self) {
        let fresh_kf = self
            .inner
            .last_keyframe_at
            .lock()
            .unwrap()
            .is_some_and(|at| at.elapsed() < Duration::from_secs(1));
        if fresh_kf {
            if let Some(kf) = self.inner.last_keyframe.lock().unwrap().clone() {
                let subs = self.inner.subscribers.lock().unwrap();
                for sub in subs.iter() {
                    sub.push(kf.clone());
                }
            }
            return;
        }
        let needs_restart = self
            .inner
            .last_keyframe_at
            .lock()
            .unwrap()
            .is_none_or(|at| at.elapsed() >= Duration::from_secs(2))
            && self.inner.last_restart_at.lock().unwrap().elapsed() >= Duration::from_secs(4);
        if needs_restart {
            self.request_ffmpeg_restart();
        }
    }

    pub fn set_audio_capture_enabled(&self, _enabled: bool) {}

    pub fn refresh_capture_region(&self) {
        self.request_ffmpeg_restart();
    }

    pub fn set_source_rect(&self, x: f64, y: f64, w: f64, h: f64) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.crop_x = x;
            cfg.crop_y = y;
            cfg.crop_w = w;
            cfg.crop_h = h;
        }
        self.request_ffmpeg_restart();
    }

    pub fn switch_target(&self, target_pid: i32, target_window_id: u32) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.target_pid = target_pid;
            cfg.target_window_id = target_window_id;
        }
        self.request_ffmpeg_restart();
    }

    pub fn update_capture_dimensions(&self, _width: u32, _height: u32) -> bool {
        false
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
        if let Some(handle) = self.audio_worker.take() {
            let _ = handle.join();
        }
    }
}

#[test]
#[ignore = "run in a non-interactive Windows service session"]
fn noninteractive_station_has_no_capture_target() {
    let targets: serde_json::Value = serde_json::from_str(&list_window_targets_json()).unwrap();
    assert_eq!(targets["windows"], serde_json::json!([]));
    assert_eq!(targets["error"], "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE");
    let error = CaptureVtSession::start(CaptureConfig::default())
        .err()
        .expect("a non-interactive station cannot start a desktop encoder");
    assert_eq!(error.to_string(), "WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE");
}

#[cfg(test)]
mod tests {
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
    fn qsv_args_include_low_latency_flags_and_half_second_vbv() {
        let cfg = CaptureConfig {
            width: 1920,
            height: 1080,
            fps: 60,
            bitrate_bps: 12_000_000,
            keyframe_interval_sec: 4,
            ..CaptureConfig::default()
        };
        let args = build_ffmpeg_args(
            WindowsEncoderBackend::Qsv,
            &cfg,
            1920,
            1080,
            1920,
            0,
            1920,
            1080,
        );
        assert!(args.windows(2).any(|w| w == ["-c:v", "h264_qsv"]));
        assert!(args.windows(2).any(|w| w == ["-preset", "veryfast"]));
        assert!(args.windows(2).any(|w| w == ["-extbrc", "0"]));
        assert!(args.windows(2).any(|w| w == ["-sws_flags", "fast_bilinear"]));
        assert!(args.windows(2).any(|w| w == ["-profile:v", "baseline"]));
        assert!(args.windows(2).any(|w| w == ["-forced_idr", "1"]));
        assert!(args.windows(2).any(|w| w == ["-aud", "1"]));
        assert!(args.windows(2).any(|w| w == ["-async_depth", "1"]));
        assert!(args.windows(2).any(|w| w == ["-offset_x", "1920"]));
        assert!(args.windows(2).any(|w| w == ["-rtbufsize", "4M"]));
        assert!(args.windows(2).any(|w| w == ["-maxrate", "12000k"]));
        assert!(args.windows(2).any(|w| w == ["-bufsize", "3000k"]));
        assert!(args.windows(2).any(|w| w == ["-g", "240"]));
    }

    #[test]
    fn raw_pipe_atlas_args_include_rawvideo_bgra_and_qsv() {
        let cfg = CaptureConfig {
            width: 1200,
            height: 1400,
            fps: 30,
            bitrate_bps: 6_000_000,
            keyframe_interval_sec: 5,
            ..CaptureConfig::default()
        };
        let args = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::Qsv,
            &cfg,
            FfmpegInputSpec::RawPipeBgra {
                cap_w: 1800,
                cap_h: 2000,
            },
            1200,
            1334,
        );
        assert!(args.windows(2).any(|w| w == ["-f", "rawvideo"]));
        assert!(args.windows(2).any(|w| w == ["-pix_fmt", "bgra"]));
        assert!(args.windows(2).any(|w| w == ["-i", "pipe:0"]));
        assert!(args.windows(2).any(|w| w == ["-c:v", "h264_qsv"]));
        assert!(args.windows(2).any(|w| w == ["-bufsize", "1500k"]));
    }

    #[test]
    fn game_mode_144fps_ddagrab_nvenc_and_qsv_args_use_smooth_cbr_and_bounded_gop() {
        let cfg = CaptureConfig {
            width: 1920,
            height: 1080,
            fps: 144,
            bitrate_bps: 36_000_000,
            keyframe_interval_sec: 12,
            game_mode: true,
            ..CaptureConfig::default()
        };
        let args = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::Qsv,
            &cfg,
            FfmpegInputSpec::DdaGrab {
                output_idx: 0,
                cap_w: 1920,
                cap_h: 1080,
                crop_rel_x: 0,
                crop_rel_y: 0,
                display_w: 1920,
                display_h: 1080,
                shows_cursor: true,
                gpu_zerocopy: false,
            },
            1920,
            1080,
        );
        assert!(args.windows(2).any(|w| w[0] == "-filter_complex" && w[1].contains("ddagrab=output_idx=0:framerate=144") && w[1].contains("allow_fallback=1")));
        assert!(args.windows(2).any(|w| w == ["-preset", "veryfast"]));
        assert!(args.windows(2).any(|w| w == ["-profile:v", "high"]));
        assert!(args.windows(2).any(|w| w == ["-mbbrc", "1"]));
        assert!(args.windows(2).any(|w| w[0] == "-max_frame_size_p"));
        assert!(args.windows(2).any(|w| w[0] == "-max_frame_size_i"));
        assert!(args.windows(2).any(|w| w == ["-b:v", "36000k"]));
        assert!(args.windows(2).any(|w| w == ["-maxrate", "36000k"]));
        assert!(args.windows(2).any(|w| w == ["-bufsize", "800k"]));
        assert!(args.windows(2).any(|w| w == ["-g", "288"]));
        assert!(args.windows(2).any(|w| w == ["-f", "flv"]));

        let nvenc = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::Nvenc,
            &cfg,
            FfmpegInputSpec::DdaGrab {
                output_idx: 0,
                cap_w: 1920,
                cap_h: 1080,
                crop_rel_x: 0,
                crop_rel_y: 0,
                display_w: 1920,
                display_h: 1080,
                shows_cursor: true,
                gpu_zerocopy: true,
            },
            1920,
            1080,
        );
        assert!(nvenc.windows(2).any(|w| w[0] == "-filter_complex" && w[1].contains("scale_d3d11=width=1920:height=1080:format=nv12")));
        assert!(!nvenc.iter().any(|w| w == "-pix_fmt"));
        assert!(nvenc.windows(2).any(|w| w == ["-c:v", "h264_nvenc"]));
        assert!(nvenc.windows(2).any(|w| w == ["-preset", "p3"]));
        assert!(nvenc.windows(2).any(|w| w == ["-profile:v", "high"]));
        assert!(nvenc.windows(2).any(|w| w == ["-rc", "cbr"]));
        assert!(nvenc.windows(2).any(|w| w == ["-multipass", "qres"]));
        assert!(nvenc.windows(2).any(|w| w == ["-strict_gop", "1"]));
        assert!(nvenc.windows(2).any(|w| w == ["-ldkfs", "1"]));
        assert!(nvenc.windows(2).any(|w| w == ["-spatial-aq", "1"]));
        assert!(nvenc.windows(2).any(|w| w == ["-aq-strength", "8"]));
        assert!(!nvenc.iter().any(|w| w == "-cbr"));
        assert!(nvenc.windows(2).any(|w| w == ["-no-scenecut", "1"]));
        assert!(nvenc.windows(2).any(|w| w == ["-maxrate", "36000k"]));
        assert!(nvenc.windows(2).any(|w| w == ["-bufsize", "800k"]));
        assert!(nvenc.windows(2).any(|w| w == ["-flvflags", "no_duration_filesize"]));

        // 4K caps QSV/x264 hwdownload FPS to avoid memory-bandwidth stalls while keeping NVENC uncapped.
        let qsv_4k = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::Qsv,
            &cfg,
            FfmpegInputSpec::DdaGrab {
                output_idx: 0,
                cap_w: 3840,
                cap_h: 2160,
                crop_rel_x: 0,
                crop_rel_y: 0,
                display_w: 3840,
                display_h: 2160,
                shows_cursor: true,
                gpu_zerocopy: false,
            },
            3840,
            2160,
        );
        assert!(qsv_4k.windows(2).any(|w| w[0] == "-filter_complex" && w[1].contains("framerate=60")));

        let x264_4k = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::Libx264,
            &cfg,
            FfmpegInputSpec::GdiGrab {
                cap_w: 3840,
                cap_h: 2160,
                x: 0,
                y: 0,
                shows_cursor: true,
            },
            3840,
            2160,
        );
        assert!(x264_4k.windows(2).any(|w| w == ["-framerate", "30"]));
        assert!(x264_4k.windows(2).any(|w| w == ["-preset", "superfast"]));
        assert!(x264_4k.windows(2).any(|w| w == ["-profile:v", "high"]));
        assert!(x264_4k.windows(2).any(|w| w[0] == "-x264-params" && w[1].contains("aq-mode=2") && !w[1].contains("intra-refresh=1")));

        // h264_mf must require hardware encoding so CPU software MFT is never selected silently.
        let mf_probe = WINDOWS_ENCODER_PROBE_TABLE
            .iter()
            .find(|s| s.backend == WindowsEncoderBackend::MediaFoundation)
            .expect("mf probe present");
        assert!(mf_probe.probe_args.windows(2).any(|w| w == ["-hw_encoding", "1"]));
        let mf_args = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::MediaFoundation,
            &cfg,
            FfmpegInputSpec::GdiGrab {
                cap_w: 1920,
                cap_h: 1080,
                x: 0,
                y: 0,
                shows_cursor: true,
            },
            1920,
            1080,
        );
        assert!(mf_args.windows(2).any(|w| w == ["-hw_encoding", "1"]));
        assert!(mf_args.windows(2).any(|w| w == ["-quality", "70"]));
        assert!(mf_args.windows(2).any(|w| w == ["-maxrate", "36000k"]));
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
            applied_bitrate_bps: AtomicU32::new(12_000_000),
            applied_fps: AtomicU32::new(60),
            last_restart_at: Mutex::new(Instant::now()),
            created_at: Instant::now(),
            last_frame_at: Mutex::new(None),
            first_frame_ready: AtomicBool::new(false),
            last_error: Mutex::new(None),
            stop_flag: AtomicBool::new(false),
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
    fn libx264_args_omit_nal_hrd_cbr_filler_and_keep_repeat_headers() {
        let cfg = CaptureConfig {
            width: 1920,
            height: 1080,
            fps: 30,
            bitrate_bps: 4_000_000,
            keyframe_interval_sec: 2,
            ..CaptureConfig::default()
        };
        let args = build_ffmpeg_args_with_input(
            WindowsEncoderBackend::Libx264,
            &cfg,
            FfmpegInputSpec::RawPipeBgra {
                cap_w: 1920,
                cap_h: 1080,
            },
            1920,
            1080,
        );
        let x264_params = args
            .windows(2)
            .find(|w| w[0] == "-x264-params")
            .map(|w| w[1].as_str())
            .expect("x264 params present");
        assert!(!x264_params.contains("nal-hrd=cbr"));
        assert!(x264_params.contains("repeat-headers=1"));
        assert!(x264_params.contains("bframes=0"));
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
}
