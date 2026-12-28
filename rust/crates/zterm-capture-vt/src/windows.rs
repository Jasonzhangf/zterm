use crate::windows_capture_chips::{
    parse_windows_encoder_override, windows_capture_input_chips, windows_capture_recovery_chips,
    windows_display_input_chips, windows_encoder_select_chips, windows_ffmpeg_args_chips,
    FfmpegInputKind, FfmpegInputSpec, WindowsCaptureFallbackState, WindowsCaptureInputHotInput,
    WindowsCaptureRecoveryHotInput, WindowsDdaDisplay, WindowsDisplayInputHotInput,
    WindowsEncoderPlan, WindowsEncoderSelectHotInput, WindowsFfmpegArgsHotInput,
    DEFAULT_WINDOWS_CAPTURE_INPUT_COLD_POLICY, DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY,
    DEFAULT_WINDOWS_DISPLAY_INPUT_COLD_POLICY, DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY,
    DEFAULT_WINDOWS_FFMPEG_ARGS_COLD_POLICY,
};
use crate::windows_capture_policy::{WindowsCaptureInputKind, WindowsEncoderBackend};
use crate::{
    covers_same_window_set, covers_superset_window_pairs, covers_superset_window_set,
    CaptureConfig, EncodedFrame, LatestFrameSlot, VirtualDisplayBounds,
};
use pipeline_runtime::ontology::CompositeChip;
use bytes::{Buf, Bytes, BytesMut};
use std::io::{Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU8, AtomicUsize, Ordering};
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
#[derive(Clone, Copy)]
struct MonitorInfoExW {
    cb_size: u32,
    rc_monitor: Rect,
    rc_work: Rect,
    dw_flags: u32,
    sz_device: [u16; 32],
}

impl Default for MonitorInfoExW {
    fn default() -> Self {
        Self {
            cb_size: std::mem::size_of::<Self>() as u32,
            rc_monitor: Rect::default(),
            rc_work: Rect::default(),
            dw_flags: 0,
            sz_device: [0; 32],
        }
    }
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

extern "system" fn enum_display_monitor_ex_cb(
    hmonitor: isize,
    _hdc: isize,
    _rect: *mut Rect,
    lparam: isize,
) -> i32 {
    unsafe {
        let mut info = MonitorInfoExW::default();
        if GetMonitorInfoW(hmonitor, (&mut info as *mut MonitorInfoExW).cast()) != 0 {
            let len = info
                .sz_device
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(info.sz_device.len());
            let name = String::from_utf16_lossy(&info.sz_device[..len]);
            let w = info.rc_monitor.right - info.rc_monitor.left;
            let h = info.rc_monitor.bottom - info.rc_monitor.top;
            let out = &mut *(lparam as *mut Vec<(String, i32, i32, i32, i32)>);
            out.push((name, info.rc_monitor.left, info.rc_monitor.top, w, h));
        }
        1
    }
}

pub fn find_display_by_device_name(device_name: &str) -> Option<(u32, VirtualDisplayBounds)> {
    if !interactive_station_visible() {
        return None;
    }
    let needle = device_name.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return None;
    }
    let mut named: Vec<(String, i32, i32, i32, i32)> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            0,
            std::ptr::null(),
            enum_display_monitor_ex_cb,
            &mut named as *mut Vec<(String, i32, i32, i32, i32)> as isize,
        );
    }
    let (_, x, y, w, h) = named
        .into_iter()
        .find(|(name, _, _, _, _)| name.trim().to_ascii_lowercase() == needle)?;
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
    reset_fallback: AtomicBool,
    sampling_scale_pct: AtomicU32,
    lan_subscribers: AtomicUsize,
    encoder_priority_mode: AtomicU8,
    atlas_primary_window_id: AtomicU32,
    atlas_strategy_code: AtomicU8,
    atlas_secondary_fps_divisor: AtomicU32,
    atlas_allow_dynamic_scale: AtomicBool,
    applied_bitrate_bps: AtomicU32,
    applied_fps: AtomicU32,
    live_width: AtomicU32,
    live_height: AtomicU32,
    last_restart_at: Mutex<Instant>,
    created_at: Instant,
    last_frame_at: Mutex<Option<Instant>>,
    first_frame_ready: AtomicBool,
    last_error: Mutex<Option<String>>,
    stop_flag: AtomicBool,
    wgc_active: AtomicBool,
    live_force_keyframe: AtomicBool,
    child: Mutex<Option<Child>>,
}

pub struct CaptureVtSession {
    inner: Arc<WindowsCaptureInner>,
    worker: Option<std::thread::JoinHandle<()>>,
}

pub struct HostAudioCaptureSession {
    stop_flag: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}

unsafe impl Send for HostAudioCaptureSession {}
unsafe impl Sync for HostAudioCaptureSession {}

impl HostAudioCaptureSession {
    pub fn start(on_audio: crate::HostAudioF32Callback) -> anyhow::Result<Self> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let worker_stop = Arc::clone(&stop_flag);
        let worker = std::thread::Builder::new()
            .name("zterm-wasapi-host-audio".to_string())
            .spawn(move || run_wasapi_loopback(worker_stop, on_audio))?;
        Ok(Self {
            stop_flag,
            worker: Some(worker),
        })
    }
}

impl Drop for HostAudioCaptureSession {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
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

fn capture_policy_error(stage: &'static str, err: String) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, format!("{stage}: {err}"))
}

/// One-frame startup probe of each encoder profile in table order; cached per process.
fn probe_windows_encoder(ffmpeg: &PathBuf) -> Option<WindowsEncoderBackend> {
    static PROBED: OnceLock<Option<WindowsEncoderBackend>> = OnceLock::new();
    *PROBED.get_or_init(|| {
        DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY.profiles.iter().find_map(|spec| {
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
            cmd.status().is_ok_and(|st| st.success()).then(|| {
                tracing::info!(encoder = spec.codec_name, "selected Windows low-latency H.264 encoder");
                spec.backend
            })
        })
    })
}

/// Facts (env override, probe hit, forced software) -> `capture.windows.encoder_select` circuit.
fn select_windows_encoder(ffmpeg: &PathBuf, force_software: bool) -> std::io::Result<WindowsEncoderPlan> {
    let cold = &DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY;
    let override_backend = match std::env::var("ZTERM_WIN_ENCODER") {
        Ok(name) => parse_windows_encoder_override(cold.profiles, &name)
            .map_err(|e| capture_policy_error("WINDOWS_ENCODER_OVERRIDE", e))?,
        Err(_) => None,
    };
    windows_encoder_select_chips()
        .run(
            cold,
            WindowsEncoderSelectHotInput {
                force_software,
                override_backend,
                probe_hit: probe_windows_encoder(ffmpeg),
            },
        )
        .map_err(|e| capture_policy_error("WINDOWS_ENCODER_SELECT", e))
}

/// ddagrab `output_idx` lookup for the capture origin (explicit display id, else containing
/// monitor, else primary).
fn locate_dda_display(target_display_id: u32, x: i32, y: i32) -> Option<WindowsDdaDisplay> {
    let displays = enumerate_windows_displays();
    let idx = if target_display_id > 0 {
        displays.iter().position(|d| d.id == target_display_id)?
    } else {
        displays
            .iter()
            .position(|d| x >= d.x && x < d.x + d.width && y >= d.y && y < d.y + d.height)
            .or_else(|| displays.iter().position(|d| d.primary))?
    };
    let d = &displays[idx];
    Some(WindowsDdaDisplay { output_idx: idx as u32, x: d.x, y: d.y, width: d.width, height: d.height })
}

fn build_ffmpeg_args(
    cfg: &CaptureConfig,
    backend: WindowsEncoderBackend,
    input: FfmpegInputSpec,
    final_w: u32,
    final_h: u32,
) -> std::io::Result<Vec<String>> {
    windows_ffmpeg_args_chips()
        .run(
            &DEFAULT_WINDOWS_FFMPEG_ARGS_COLD_POLICY,
            WindowsFfmpegArgsHotInput {
                backend,
                input,
                final_w,
                final_h,
                fps: cfg.fps,
                bitrate_bps: cfg.bitrate_bps,
                keyframe_interval_sec: cfg.keyframe_interval_sec,
                game_mode: cfg.game_mode,
            },
        )
        .map_err(|e| capture_policy_error("WINDOWS_FFMPEG_ARGS", e))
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

fn scale_atlas_tiles(
    tiles: &[[u32; 6]],
    canvas_w: u32,
    canvas_h: u32,
    out_w: u32,
    out_h: u32,
) -> Vec<[u32; 6]> {
    if canvas_w == 0 || canvas_h == 0 || (canvas_w == out_w && canvas_h == out_h) {
        return tiles.to_vec();
    }
    let sx = f64::from(out_w) / f64::from(canvas_w);
    let sy = f64::from(out_h) / f64::from(canvas_h);
    tiles
        .iter()
        .map(|&[pid, wid, dx, dy, dw, dh]| {
            let x = ((f64::from(dx) * sx).round() as u32) & !1;
            let y = ((f64::from(dy) * sy).round() as u32) & !1;
            let w = ((f64::from(dw) * sx).round() as u32)
                .max(2)
                .min(out_w.saturating_sub(x).max(2))
                & !1;
            let h = ((f64::from(dh) * sy).round() as u32)
                .max(2)
                .min(out_h.saturating_sub(y).max(2))
                & !1;
            [pid, wid, x, y, w.max(2), h.max(2)]
        })
        .collect()
}

fn spawn_ffmpeg(
    cfg: &CaptureConfig,
    budget: (u32, u32),
    tiles: &[[u32; 6]],
    scale_pct: u32,
    fallback: WindowsCaptureFallbackState,
    route: WindowsCaptureInputKind,
) -> std::io::Result<(Child, u32, u32, WindowsEncoderBackend, (u32, u32), Vec<[u32; 6]>, bool, bool)> {
    let ffmpeg = resolve_ffmpeg_binary();
    let encoder = select_windows_encoder(&ffmpeg, fallback.force_software)?;
    let backend = encoder.backend;
    let (input, final_w, final_h, feed_canvas, feed_tiles) = match route {
        WindowsCaptureInputKind::RawPipeAtlas | WindowsCaptureInputKind::WgcD3d11Atlas => {
            let cap_w = (budget.0 & !1).max(2);
            let cap_h = (budget.1 & !1).max(2);
            let (base_w, base_h) = fit_capture_size(cap_w, cap_h, cfg.width.max(320), cfg.height.max(240));
            let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
            (FfmpegInputSpec::raw_pipe_bgra(cap_w, cap_h), final_w, final_h, (cap_w, cap_h), tiles.to_vec())
        }
        WindowsCaptureInputKind::RawPipeWindow | WindowsCaptureInputKind::WgcD3d11Window => {
            let Some((cap_w, cap_h, _, _, base_w, base_h)) = resolve_capture_region(cfg) else {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "WINDOWS_TARGET_WINDOW_UNAVAILABLE",
                ));
            };
            let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
            let single_tile = vec![[cfg.target_pid as u32, cfg.target_window_id, 0, 0, cap_w, cap_h]];
            (FfmpegInputSpec::raw_pipe_bgra(cap_w, cap_h), final_w, final_h, (cap_w, cap_h), single_tile)
        }
        WindowsCaptureInputKind::DdaGrab | WindowsCaptureInputKind::GdiGrab => {
            let Some((cap_w, cap_h, x, y, out_w, out_h)) = resolve_capture_region(cfg) else {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "WINDOWS_TARGET_DISPLAY_UNAVAILABLE",
                ));
            };
            let (base_w, base_h) = fit_capture_size(cap_w, cap_h, out_w, out_h);
            let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
            let input = windows_display_input_chips()
                .run(
                    &DEFAULT_WINDOWS_DISPLAY_INPUT_COLD_POLICY,
                    WindowsDisplayInputHotInput {
                        dda_requested: route == WindowsCaptureInputKind::DdaGrab,
                        encoder_d3d11_zerocopy: encoder.profile.d3d11_zerocopy,
                        gpu_zerocopy_failed: fallback.force_cpu_download,
                        shows_cursor: cfg.shows_cursor,
                        cap_w,
                        cap_h,
                        x,
                        y,
                        display: locate_dda_display(cfg.target_display_id, x, y),
                    },
                )
                .map_err(|e| capture_policy_error("WINDOWS_DISPLAY_INPUT", e))?;
            (input, final_w, final_h, (cap_w, cap_h), Vec::new())
        }
    };
    let args = build_ffmpeg_args(cfg, backend, input, final_w, final_h)?;
    let raw_pipe = FfmpegInputKind::RawPipeBgra == input.kind;
    let mut cmd = Command::new(&ffmpeg);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let child = cmd
        .args(&args)
        .stdin(if raw_pipe { Stdio::piped() } else { Stdio::inherit() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let used_dda = FfmpegInputKind::DdaGrab == input.kind;
    let used_dda_gpu_zerocopy = used_dda && input.gpu_zerocopy;
    Ok((child, final_w, final_h, backend, feed_canvas, feed_tiles, used_dda, used_dda_gpu_zerocopy))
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
    buf: BytesMut,
    header_parsed: bool,
    nal_len_size: usize,
    cached_sps_pps: Vec<u8>,
}

impl FlvAnnexBFrameReader {
    fn new() -> Self {
        Self {
            buf: BytesMut::with_capacity(256 * 1024),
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
                        self.buf.advance(pos);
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
                self.buf.advance(skip);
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
                            on_frame(annexb, is_kf);
                        }
                    }
                }
            }
            self.buf.advance(total_len);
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
    ) -> Option<(Bytes, bool)> {
        let len_size = nal_len_size.clamp(1, 4);
        let mut pos = 0usize;
        let mut out = BytesMut::with_capacity(data.len() + cached_sps_pps.len() + 16);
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
            let mut combined = BytesMut::with_capacity(cached_sps_pps.len() + out.len());
            combined.extend_from_slice(cached_sps_pps);
            combined.extend_from_slice(&out);
            return Some((combined.freeze(), is_keyframe));
        }
        Some((out.freeze(), is_keyframe))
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
    let mut frame_counter: u64 = 0;
    let frame_period = Duration::from_micros(1_000_000 / u64::from(fps.clamp(5, 120)));
    {
        let slice = unsafe { std::slice::from_raw_parts_mut(bits_ptr, byte_len) };
        for px in slice.chunks_exact_mut(4) {
            px[0] = 0x1e;
            px[1] = 0x1a;
            px[2] = 0x17;
            px[3] = 0xff;
        }
    }

    while !inner.stop_flag.load(Ordering::Relaxed) {
        let tick_start = Instant::now();
        let divisor = u64::from(inner.atlas_secondary_fps_divisor.load(Ordering::Acquire).max(1));
        let primary_wid = inner.atlas_primary_window_id.load(Ordering::Acquire);
        let update_secondary = divisor <= 1 || frame_counter % divisor == 0;
        frame_counter = frame_counter.wrapping_add(1);
        for &[_, wid, dx, dy, dw, dh] in &tiles {
            if !update_secondary && primary_wid != 0 && wid != primary_wid {
                continue;
            }
            let hwnd = wid as isize;
            let mut win_rect = Rect::default();
            if unsafe {
                IsWindow(hwnd) == 0 || IsIconic(hwnd) != 0 || GetWindowRect(hwnd, &mut win_rect) == 0
            } {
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
    let mut fallback = WindowsCaptureFallbackState::default();
    let budget = inner.canvas_budget;
    let tiles = inner.tiles.clone();
    while !inner.stop_flag.load(Ordering::Relaxed) {
        if inner.reset_fallback.swap(false, Ordering::AcqRel) {
            fallback.force_gdi = false;
            fallback.force_cpu_download = false;
        }
        let cfg = inner.cfg.lock().unwrap().clone();
        let scale_pct = inner.sampling_scale_pct.load(Ordering::Relaxed);
        let route = match windows_capture_input_chips().run(
            &DEFAULT_WINDOWS_CAPTURE_INPUT_COLD_POLICY,
            WindowsCaptureInputHotInput {
                has_tiles: !tiles.is_empty(),
                has_target_window: cfg.target_window_id > 0,
                game_mode: cfg.game_mode,
                fps: cfg.fps,
                wgc_failed: fallback.wgc_failed,
                dda_failed: fallback.force_gdi,
            },
        ) {
            Ok(r) => r,
            Err(err) => {
                *inner.last_error.lock().unwrap() = Some(format!("WINDOWS_CAPTURE_INPUT: {err}"));
                break;
            }
        };

        if matches!(
            route,
            WindowsCaptureInputKind::WgcD3d11Atlas | WindowsCaptureInputKind::WgcD3d11Window
        ) {
            let wgc_layout = if route == WindowsCaptureInputKind::WgcD3d11Atlas {
                let cap_w = (budget.0 & !1).max(2);
                let cap_h = (budget.1 & !1).max(2);
                let (base_w, base_h) =
                    fit_capture_size(cap_w, cap_h, cfg.width.max(320), cfg.height.max(240));
                let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
                let scaled_tiles = scale_atlas_tiles(&tiles, cap_w, cap_h, final_w, final_h);
                Some((final_w, final_h, scaled_tiles))
            } else {
                resolve_capture_region(&cfg).map(|(_, _, _, _, base_w, base_h)| {
                    let (final_w, final_h) = scale_windows_output_size(base_w, base_h, scale_pct);
                    let single_tile = vec![[
                        cfg.target_pid as u32,
                        cfg.target_window_id,
                        0,
                        0,
                        final_w,
                        final_h,
                    ]];
                    (final_w, final_h, single_tile)
                })
            };
            let Some((final_w, final_h, wgc_tiles)) = wgc_layout else {
                fallback.wgc_failed = true;
                tracing::warn!(?route, "WGC target geometry unavailable; falling back to raw pipe");
                continue;
            };

            inner.wgc_active.store(true, Ordering::Release);
            inner.intentional_restart.store(false, Ordering::Release);
            inner.live_width.store(final_w, Ordering::Release);
            inner.live_height.store(final_h, Ordering::Release);
            let outcome = crate::windows_wgc_nv12::run_wgc_d3d11_session(
                crate::windows_wgc_nv12::WgcSessionParams {
                    out_w: final_w,
                    out_h: final_h,
                    fps: cfg.fps,
                    bitrate_bps: cfg.bitrate_bps,
                    keyframe_interval_sec: cfg.keyframe_interval_sec,
                    shows_cursor: cfg.shows_cursor,
                    game_mode: cfg.game_mode,
                    tiles: &wgc_tiles,
                    stop_flag: &inner.stop_flag,
                    restart_flag: &inner.intentional_restart,
                    live_bitrate_bps: &inner.applied_bitrate_bps,
                    live_force_keyframe: &inner.live_force_keyframe,
                },
                |frame| push_frame(&inner, frame),
            );
            inner.wgc_active.store(false, Ordering::Release);
            let _ = inner.intentional_restart.swap(false, Ordering::AcqRel);
            match outcome {
                crate::windows_wgc_nv12::WgcSessionOutcome::Completed { emitted_frames } => {
                    tracing::debug!(?route, emitted_frames, "WGC D3D11 NV12 session completed");
                }
                crate::windows_wgc_nv12::WgcSessionOutcome::FallbackRequired { reason } => {
                    tracing::warn!(?route, %reason, "WGC D3D11 NV12 unavailable; falling back to raw pipe");
                    fallback.wgc_failed = true;
                }
            }
            continue;
        }

        let spawned = spawn_ffmpeg(&cfg, budget, &tiles, scale_pct, fallback, route);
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
        inner.live_width.store(w, Ordering::Release);
        inner.live_height.store(h, Ordering::Release);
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

        let dda_watchdog_handle = if used_dda && !fallback.force_gdi {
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
            match windows_capture_recovery_chips().run(
                &DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY,
                WindowsCaptureRecoveryHotInput {
                    intentional_restart: was_intentional,
                    emitted_any_frame: emitted_frames > 0,
                    used_dda,
                    used_dda_gpu_zerocopy,
                    backend,
                    fallback,
                },
            ) {
                Ok(recovery) => {
                    if let Some(msg) = recovery.warn {
                        tracing::warn!(?backend, "{msg}");
                    }
                    fallback = recovery.next;
                }
                Err(err) => {
                    tracing::error!(?backend, %err, "WINDOWS_CAPTURE_RECOVERY_POLICY_ERROR");
                }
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
const IID_IAUDIO_ENDPOINT_VOLUME: AudioGuid = AudioGuid {
    data1: 0x5CDF_2C82,
    data2: 0x841E,
    data3: 0x4546,
    data4: [0x97, 0x22, 0x0C, 0xF7, 0x40, 0x78, 0x22, 0x9A],
};
const IID_IUNKNOWN: AudioGuid = AudioGuid {
    data1: 0x0000_0000,
    data2: 0x0000,
    data3: 0x0000,
    data4: [0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46],
};
const IID_IAGILE_OBJECT: AudioGuid = AudioGuid {
    data1: 0x94EA_2B94,
    data2: 0xE9CC,
    data3: 0x49E0,
    data4: [0xC0, 0xFF, 0xEE, 0x64, 0xCA, 0x8F, 0x5B, 0x90],
};
const IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER: AudioGuid = AudioGuid {
    data1: 0x41D9_49AB,
    data2: 0x9862,
    data3: 0x444A,
    data4: [0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB],
};

#[inline]
fn audio_guid_eq(a: &AudioGuid, b: &AudioGuid) -> bool {
    a.data1 == b.data1 && a.data2 == b.data2 && a.data3 == b.data3 && a.data4 == b.data4
}

#[repr(C)]
struct AudioClientProcessLoopbackParams {
    target_process_id: u32,
    process_loopback_mode: u32,
}

#[repr(C)]
struct AudioClientActivationParams {
    activation_type: u32,
    process_loopback_params: AudioClientProcessLoopbackParams,
}

#[repr(C)]
struct BlobPropVariant {
    vt: u16,
    reserved1: u16,
    reserved2: u16,
    reserved3: u16,
    cb_size: u32,
    _pad: u32,
    p_blob_data: *mut u8,
}

#[repr(C)]
struct ActivateHandlerVtbl {
    query_interface: extern "system" fn(
        *mut ActivateHandlerObj,
        *const AudioGuid,
        *mut *mut core::ffi::c_void,
    ) -> i32,
    add_ref: extern "system" fn(*mut ActivateHandlerObj) -> u32,
    release: extern "system" fn(*mut ActivateHandlerObj) -> u32,
    activate_completed: extern "system" fn(*mut ActivateHandlerObj, *mut core::ffi::c_void) -> i32,
}

#[repr(C)]
struct ActivateHandlerObj {
    vtbl: *const ActivateHandlerVtbl,
    refs: AtomicU32,
    event: std::sync::atomic::AtomicIsize,
}

extern "system" fn activate_handler_qi(
    this: *mut ActivateHandlerObj,
    riid: *const AudioGuid,
    ppv: *mut *mut core::ffi::c_void,
) -> i32 {
    unsafe {
        if ppv.is_null() {
            return 0x8000_4003_u32 as i32; // E_POINTER
        }
        *ppv = core::ptr::null_mut();
        if riid.is_null() {
            return 0x8000_4002_u32 as i32; // E_NOINTERFACE
        }
        let g = &*riid;
        if audio_guid_eq(g, &IID_IUNKNOWN)
            || audio_guid_eq(g, &IID_IAGILE_OBJECT)
            || audio_guid_eq(g, &IID_IACTIVATE_AUDIO_INTERFACE_COMPLETION_HANDLER)
        {
            *ppv = this as *mut core::ffi::c_void;
            (*this).refs.fetch_add(1, Ordering::Relaxed);
            return 0;
        }
        0x8000_4002_u32 as i32
    }
}

extern "system" fn activate_handler_add_ref(this: *mut ActivateHandlerObj) -> u32 {
    unsafe { (*this).refs.fetch_add(1, Ordering::Relaxed) + 1 }
}

extern "system" fn activate_handler_release(this: *mut ActivateHandlerObj) -> u32 {
    unsafe {
        let prev = (*this).refs.fetch_sub(1, Ordering::AcqRel);
        if prev == 1 {
            let _ = Box::from_raw(this);
            return 0;
        }
        prev.saturating_sub(1)
    }
}

extern "system" fn activate_handler_completed(
    this: *mut ActivateHandlerObj,
    _op: *mut core::ffi::c_void,
) -> i32 {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetEvent(h_event: isize) -> i32;
    }
    unsafe {
        let ev = (*this).event.load(Ordering::Acquire);
        if ev != 0 {
            let _ = SetEvent(ev);
        }
    }
    0
}

static ACTIVATE_HANDLER_VTBL: ActivateHandlerVtbl = ActivateHandlerVtbl {
    query_interface: activate_handler_qi,
    add_ref: activate_handler_add_ref,
    release: activate_handler_release,
    activate_completed: activate_handler_completed,
};

unsafe fn try_open_process_loopback_client() -> Option<(WasapiComPtr, WaveFormatEx)> {
    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryA(name: *const u8) -> isize;
        fn GetProcAddress(module: isize, proc_name: *const u8) -> *const core::ffi::c_void;
        fn CreateEventW(
            attrs: *const core::ffi::c_void,
            manual_reset: i32,
            initial_state: i32,
            name: *const u16,
        ) -> isize;
        fn WaitForSingleObject(handle: isize, ms: u32) -> u32;
        fn GetCurrentProcessId() -> u32;
    }
    type ActivateAsyncFn = extern "system" fn(
        *const u16,
        *const AudioGuid,
        *mut BlobPropVariant,
        *mut core::ffi::c_void,
        *mut *mut core::ffi::c_void,
    ) -> i32;

    let mmdev = LoadLibraryA(b"mmdevapi.dll\0".as_ptr());
    if mmdev == 0 {
        return None;
    }
    let sym = GetProcAddress(mmdev, b"ActivateAudioInterfaceAsync\0".as_ptr());
    if sym.is_null() {
        return None;
    }
    let activate_async: ActivateAsyncFn = core::mem::transmute(sym);
    let event = CreateEventW(core::ptr::null(), 1, 0, core::ptr::null());
    if event == 0 {
        return None;
    }
    let handler = Box::into_raw(Box::new(ActivateHandlerObj {
        vtbl: &ACTIVATE_HANDLER_VTBL,
        refs: AtomicU32::new(1),
        event: std::sync::atomic::AtomicIsize::new(event),
    }));
    let mut params = AudioClientActivationParams {
        activation_type: 1, // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
        process_loopback_params: AudioClientProcessLoopbackParams {
            target_process_id: GetCurrentProcessId(),
            process_loopback_mode: 1, // PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
        },
    };
    let mut pv = BlobPropVariant {
        vt: 65, // VT_BLOB
        reserved1: 0,
        reserved2: 0,
        reserved3: 0,
        cb_size: core::mem::size_of::<AudioClientActivationParams>() as u32,
        _pad: 0,
        p_blob_data: (&mut params as *mut AudioClientActivationParams).cast::<u8>(),
    };
    // "VAD\\Process_Loopback" UTF-16 null-terminated
    let dev_path: Vec<u16> = "VAD\\Process_Loopback".encode_utf16().chain(Some(0)).collect();
    let mut async_op_raw: *mut core::ffi::c_void = core::ptr::null_mut();
    let hr = activate_async(
        dev_path.as_ptr(),
        &IID_IAUDIO_CLIENT,
        &mut pv,
        handler as *mut core::ffi::c_void,
        &mut async_op_raw,
    );
    if hr < 0 || async_op_raw.is_null() {
        activate_handler_release(handler);
        CloseHandle(event);
        tracing::warn!(hr, "ActivateAudioInterfaceAsync(Process_Loopback) failed; falling back to device loopback");
        return None;
    }
    let async_op = WasapiComPtr(async_op_raw);
    let wait_res = WaitForSingleObject(event, 2000);
    // Clear event handle atomically before closing so late completion cannot signal closed handle.
    (*handler).event.store(0, Ordering::Release);
    CloseHandle(event);
    activate_handler_release(handler);
    if wait_res != 0 {
        tracing::warn!(wait_res, "Process_Loopback activation timed out; falling back to device loopback");
        return None;
    }
    let op_vtbl = *(async_op.0 as *const *const *const core::ffi::c_void);
    let get_activate_result: extern "system" fn(
        *mut core::ffi::c_void,
        *mut i32,
        *mut *mut core::ffi::c_void,
    ) -> i32 = core::mem::transmute(*op_vtbl.add(3));
    let mut activate_hr: i32 = -1;
    let mut client_raw: *mut core::ffi::c_void = core::ptr::null_mut();
    if get_activate_result(async_op.0, &mut activate_hr, &mut client_raw) < 0
        || activate_hr < 0
        || client_raw.is_null()
    {
        tracing::warn!(activate_hr, "Process_Loopback GetActivateResult failed; falling back to device loopback");
        return None;
    }
    let wfx = WaveFormatEx {
        w_format_tag: 3, // WAVE_FORMAT_IEEE_FLOAT
        n_channels: 2,
        n_samples_per_sec: 48_000,
        n_avg_bytes_per_sec: 48_000 * 2 * 4,
        n_block_align: 8,
        w_bits_per_sample: 32,
        cb_size: 0,
    };
    Some((WasapiComPtr(client_raw), wfx))
}

struct LocalAudioMuteState {
    muted_by_us: bool,
    saved_mute: i32,
}

static WINDOWS_LOCAL_AUDIO_MUTE_STATE: OnceLock<Mutex<LocalAudioMuteState>> = OnceLock::new();

pub fn set_local_audio_muted(muted: bool) {
    let lock = WINDOWS_LOCAL_AUDIO_MUTE_STATE.get_or_init(|| {
        Mutex::new(LocalAudioMuteState {
            muted_by_us: false,
            saved_mute: 0,
        })
    });
    let Ok(mut state) = lock.lock() else {
        return;
    };
    let Some(_com) = WasapiComInit::init() else {
        return;
    };
    unsafe {
        let mut enum_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if CoCreateInstance(
            &CLSID_MM_DEVICE_ENUMERATOR,
            core::ptr::null(),
            0x17,
            &IID_IMM_DEVICE_ENUMERATOR,
            &mut enum_raw,
        ) < 0
            || enum_raw.is_null()
        {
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
        let mut vol_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if activate(
            device.0,
            &IID_IAUDIO_ENDPOINT_VOLUME,
            0x17,
            core::ptr::null(),
            &mut vol_raw,
        ) < 0
            || vol_raw.is_null()
        {
            return;
        }
        let endpoint_vol = WasapiComPtr(vol_raw);
        let vtbl = *(endpoint_vol.0 as *const *const *const core::ffi::c_void);
        // IAudioEndpointVolume vtable: SetMute = 14, GetMute = 15.
        let set_mute: extern "system" fn(
            *mut core::ffi::c_void,
            i32,
            *const AudioGuid,
        ) -> i32 = core::mem::transmute(*vtbl.add(14));
        let get_mute: extern "system" fn(*mut core::ffi::c_void, *mut i32) -> i32 =
            core::mem::transmute(*vtbl.add(15));
        if muted {
            if !state.muted_by_us {
                let mut prev: i32 = 0;
                let _ = get_mute(endpoint_vol.0, &mut prev);
                state.saved_mute = prev;
                state.muted_by_us = true;
            }
            let hr = set_mute(endpoint_vol.0, 1, core::ptr::null());
            tracing::info!(hr, prev_mute = state.saved_mute, "Windows local audio endpoint muted");
        } else {
            let target = if state.muted_by_us { state.saved_mute } else { 0 };
            let hr = set_mute(endpoint_vol.0, target, core::ptr::null());
            state.muted_by_us = false;
            tracing::info!(hr, restored_mute = target, "Windows local audio endpoint restored");
        }
    }
}

struct PrivacyWindowHandle {
    thread_id: u32,
}

static WINDOWS_PRIVACY_WINDOW: OnceLock<Mutex<Option<PrivacyWindowHandle>>> = OnceLock::new();

pub fn set_privacy_screen_active(active: bool) {
    #[link(name = "user32")]
    extern "system" {
        fn PostThreadMessageW(id_thread: u32, msg: u32, wparam: usize, lparam: isize) -> i32;
    }
    const WM_APP_SHOW: u32 = 0x8000 + 1;
    const WM_APP_HIDE: u32 = 0x8000 + 2;

    let slot = WINDOWS_PRIVACY_WINDOW.get_or_init(|| Mutex::new(None));
    let Ok(mut guard) = slot.lock() else {
        return;
    };
    if guard.is_none() {
        if !active {
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel::<u32>();
        std::thread::Builder::new()
            .name("zterm-privacy-curtain".into())
            .spawn(move || run_windows_privacy_curtain_thread(tx))
            .ok();
        if let Ok(tid) = rx.recv_timeout(Duration::from_secs(2)) {
            if tid != 0 {
                *guard = Some(PrivacyWindowHandle { thread_id: tid });
            }
        }
    }
    if let Some(handle) = guard.as_ref() {
        let msg = if active { WM_APP_SHOW } else { WM_APP_HIDE };
        unsafe {
            let _ = PostThreadMessageW(handle.thread_id, msg, 0, 0);
        }
    }
}

fn run_windows_privacy_curtain_thread(ready_tx: std::sync::mpsc::Sender<u32>) {
    #[repr(C)]
    struct WndClassW {
        style: u32,
        lpfn_wnd_proc: extern "system" fn(isize, u32, usize, isize) -> isize,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: isize,
        h_icon: isize,
        h_cursor: isize,
        hbr_background: isize,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Msg {
        hwnd: isize,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        pt: Point,
    }
    #[link(name = "user32")]
    extern "system" {
        fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn RegisterClassW(wc: *const WndClassW) -> u16;
        fn CreateWindowExW(
            ex_style: u32,
            class_name: *const u16,
            window_name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            w: i32,
            h: i32,
            parent: isize,
            menu: isize,
            instance: isize,
            param: *mut core::ffi::c_void,
        ) -> isize;
        fn SetLayeredWindowAttributes(hwnd: isize, cr_key: u32, alpha: u8, flags: u32) -> i32;
        fn SetWindowDisplayAffinity(hwnd: isize, affinity: u32) -> i32;
        fn SetWindowPos(hwnd: isize, insert_after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
        fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
        fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn PeekMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32, remove: u32) -> i32;
    }
    #[link(name = "gdi32")]
    extern "system" {
        fn GetStockObject(obj: i32) -> isize;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> isize;
        fn GetCurrentThreadId() -> u32;
    }
    extern "system" fn wnd_proc(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize {
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    const WS_POPUP: u32 = 0x8000_0000;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const WS_EX_TOPMOST: u32 = 0x0000_0008;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
    const LWA_ALPHA: u32 = 0x0000_0002;
    const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;
    const BLACK_BRUSH: i32 = 4;
    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;
    const SW_HIDE: i32 = 0;
    const SW_SHOWNOACTIVATE: i32 = 4;
    const HWND_TOPMOST: isize = -1;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const WM_APP_SHOW: u32 = 0x8000 + 1;
    const WM_APP_HIDE: u32 = 0x8000 + 2;

    unsafe {
        let mut msg = Msg::default();
        // Force creation of the thread message queue before sending thread_id.
        let _ = PeekMessageW(&mut msg, 0, 0, 0, 0);
        let hinst = GetModuleHandleW(core::ptr::null());
        let class_name: Vec<u16> = "ZTermPrivacyCurtain".encode_utf16().chain(Some(0)).collect();
        let wc = WndClassW {
            style: 0,
            lpfn_wnd_proc: wnd_proc,
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance: hinst,
            h_icon: 0,
            h_cursor: 0,
            hbr_background: GetStockObject(BLACK_BRUSH),
            lpsz_menu_name: core::ptr::null(),
            lpsz_class_name: class_name.as_ptr(),
        };
        let _ = RegisterClassW(&wc);
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(640);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(480);
        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            class_name.as_ptr(),
            class_name.as_ptr(),
            WS_POPUP,
            vx,
            vy,
            vw,
            vh,
            0,
            0,
            hinst,
            core::ptr::null_mut(),
        );
        if hwnd == 0 {
            let _ = ready_tx.send(0);
            return;
        }
        let _ = SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
        let affinity_ok = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
        tracing::info!(hwnd, affinity_ok, vx, vy, vw, vh, "Windows privacy curtain initialized");
        let _ = ready_tx.send(GetCurrentThreadId());

        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            if msg.message == WM_APP_SHOW {
                let cx = GetSystemMetrics(SM_XVIRTUALSCREEN);
                let cy = GetSystemMetrics(SM_YVIRTUALSCREEN);
                let cw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(640);
                let ch = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(480);
                let _ = SetWindowPos(hwnd, HWND_TOPMOST, cx, cy, cw, ch, SWP_NOACTIVATE);
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            } else if msg.message == WM_APP_HIDE {
                let _ = ShowWindow(hwnd, SW_HIDE);
            } else {
                let _ = TranslateMessage(&msg);
                let _ = DispatchMessageW(&msg);
            }
        }
    }
}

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

const TARGET_AUDIO_RATE_HZ: u32 = 48_000;
const AUDCLNT_STREAMFLAGS_LOOPBACK: u32 = 0x0002_0000;
const AUDCLNT_STREAMFLAGS_EVENTCALLBACK: u32 = 0x0004_0000;
const AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY: u32 = 0x0800_0000;
const AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM: u32 = 0x8000_0000;

/// Simple single-pole low-pass filter per channel for anti-aliased fallback resampling.
struct StereoLpf {
    alpha: f32,
    y_l: f32,
    y_r: f32,
}

impl StereoLpf {
    fn new(src_rate: u32, target_rate: u32) -> Self {
        if src_rate <= target_rate {
            return Self { alpha: 1.0, y_l: 0.0, y_r: 0.0 };
        }
        let cutoff = (target_rate as f32) * 0.45;
        let rc = 1.0 / (core::f32::consts::TAU * cutoff);
        let dt = 1.0 / (src_rate as f32);
        let alpha = (dt / (rc + dt)).clamp(0.01, 1.0);
        Self { alpha, y_l: 0.0, y_r: 0.0 }
    }

    #[inline]
    fn filter(&mut self, l: f32, r: f32) -> (f32, f32) {
        self.y_l += self.alpha * (l - self.y_l);
        self.y_r += self.alpha * (r - self.y_r);
        (self.y_l, self.y_r)
    }
}

fn convert_to_48k_stereo_f32(
    data: *const u8,
    frames: usize,
    channels: usize,
    src_rate: u32,
    is_float32: bool,
    bits_per_sample: u16,
    lpf: &mut StereoLpf,
    scratch: &mut Vec<f32>,
    out: &mut Vec<f32>,
) {
    out.clear();
    if frames == 0 || channels == 0 || src_rate == 0 {
        return;
    }
    // Fast zero-resample path: native 48 kHz stereo IEEE Float32.
    if src_rate == TARGET_AUDIO_RATE_HZ && channels == 2 && is_float32 && bits_per_sample == 32 {
        let slice = unsafe { core::slice::from_raw_parts(data as *const f32, frames * 2) };
        out.extend_from_slice(slice);
        for s in out.iter_mut() {
            if !s.is_finite() {
                *s = 0.0;
            } else if *s < -1.0 {
                *s = -1.0;
            } else if *s > 1.0 {
                *s = 1.0;
            }
        }
        return;
    }
    let read_lr = |idx: usize| -> (f32, f32) {
        if is_float32 && bits_per_sample == 32 {
            let ptr = unsafe { core::slice::from_raw_parts(data as *const f32, frames * channels) };
            let l = ptr[idx * channels];
            let r = if channels >= 2 { ptr[idx * channels + 1] } else { l };
            (
                if l.is_finite() { l.clamp(-1.0, 1.0) } else { 0.0 },
                if r.is_finite() { r.clamp(-1.0, 1.0) } else { 0.0 },
            )
        } else if bits_per_sample == 16 {
            let ptr = unsafe { core::slice::from_raw_parts(data as *const i16, frames * channels) };
            let l = f32::from(ptr[idx * channels]) / 32768.0;
            let r = if channels >= 2 { f32::from(ptr[idx * channels + 1]) / 32768.0 } else { l };
            (l.clamp(-1.0, 1.0), r.clamp(-1.0, 1.0))
        } else {
            (0.0, 0.0)
        }
    };
    if src_rate == TARGET_AUDIO_RATE_HZ {
        out.reserve(frames * 2);
        for i in 0..frames {
            let (l, r) = read_lr(i);
            out.push(l);
            out.push(r);
        }
        return;
    }
    // Anti-aliased fallback resampling for non-48 kHz device loopback.
    scratch.clear();
    scratch.reserve(frames * 2);
    for i in 0..frames {
        let (l, r) = read_lr(i);
        let (fl, fr) = lpf.filter(l, r);
        scratch.push(fl);
        scratch.push(fr);
    }
    let out_frames = ((frames as u64 * u64::from(TARGET_AUDIO_RATE_HZ)) / u64::from(src_rate)).max(1) as usize;
    out.reserve(out_frames * 2);
    let step = f64::from(src_rate) / f64::from(TARGET_AUDIO_RATE_HZ);
    for o in 0..out_frames {
        let src_pos = (o as f64) * step;
        let idx0 = (src_pos.floor() as usize).min(frames - 1);
        let idx1 = (idx0 + 1).min(frames - 1);
        let frac = (src_pos - idx0 as f64) as f32;
        let l = scratch[idx0 * 2] * (1.0 - frac) + scratch[idx1 * 2] * frac;
        let r = scratch[idx0 * 2 + 1] * (1.0 - frac) + scratch[idx1 * 2 + 1] * frac;
        out.push(l.clamp(-1.0, 1.0));
        out.push(r.clamp(-1.0, 1.0));
    }
}

fn run_wasapi_loopback(stop_flag: Arc<AtomicBool>, on_audio: crate::HostAudioF32Callback) {
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateEventW(
            attrs: *const core::ffi::c_void,
            manual_reset: i32,
            initial_state: i32,
            name: *const u16,
        ) -> isize;
        fn WaitForSingleObject(handle: isize, ms: u32) -> u32;
    }

    let Some(_com) = WasapiComInit::init() else {
        tracing::warn!("WASAPI loopback CoInitializeEx failed; host audio disabled");
        return;
    };
    unsafe {
        let process_loopback = try_open_process_loopback_client();
        let (client, wfx, is_float32, base_flags) = if let Some((pl_client, pl_wfx)) = process_loopback {
            (
                pl_client,
                pl_wfx,
                true,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                    | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            )
        } else {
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
                tracing::warn!("WASAPI IMMDeviceEnumerator unavailable; host audio disabled");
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
            let get_mix_format: extern "system" fn(
                *mut core::ffi::c_void,
                *mut *mut WaveFormatEx,
            ) -> i32 = core::mem::transmute(*client_vtbl.add(8));
            let mut mix_fmt: *mut WaveFormatEx = core::ptr::null_mut();
            if get_mix_format(client.0, &mut mix_fmt) < 0 || mix_fmt.is_null() {
                tracing::warn!("WASAPI GetMixFormat failed");
                return;
            }
            let wfx = *mix_fmt;
            let is_float32 = if wfx.w_format_tag == 3 {
                true
            } else if wfx.w_format_tag == 0xFFFE && wfx.cb_size >= 22 {
                let sub_data1 = *((mix_fmt as *const u8).add(24) as *const u32);
                sub_data1 == 3
            } else {
                false
            };
            CoTaskMemFree(mix_fmt as *const core::ffi::c_void);
            (client, wfx, is_float32, AUDCLNT_STREAMFLAGS_LOOPBACK)
        };
        let is_process_loopback = (base_flags & AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM) != 0;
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
        let start_client: extern "system" fn(*mut core::ffi::c_void) -> i32 =
            core::mem::transmute(*client_vtbl.add(10));
        let stop_client: extern "system" fn(*mut core::ffi::c_void) -> i32 =
            core::mem::transmute(*client_vtbl.add(11));
        let set_event_handle: extern "system" fn(*mut core::ffi::c_void, isize) -> i32 =
            core::mem::transmute(*client_vtbl.add(13));
        let get_service: extern "system" fn(
            *mut core::ffi::c_void,
            *const AudioGuid,
            *mut *mut core::ffi::c_void,
        ) -> i32 = core::mem::transmute(*client_vtbl.add(14));

        // 20 ms shared loopback buffer (200_000 100ns units). Prefer event-driven capture;
        // fall back cleanly to 5 ms sleep if driver rejects EVENTCALLBACK.
        let mut event_handle: isize = 0;
        let mut use_event_driven = false;
        let ev = CreateEventW(core::ptr::null(), 0, 0, core::ptr::null());
        if ev != 0 {
            let hr_ev = initialize(
                client.0,
                0,
                base_flags | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                200_000,
                0,
                &wfx,
                core::ptr::null(),
            );
            if hr_ev >= 0 && set_event_handle(client.0, ev) >= 0 {
                event_handle = ev;
                use_event_driven = true;
            } else {
                CloseHandle(ev);
                let init_hr = initialize(
                    client.0,
                    0,
                    base_flags,
                    200_000,
                    0,
                    &wfx,
                    core::ptr::null(),
                );
                if init_hr < 0 {
                    tracing::warn!(init_hr, is_process_loopback, "WASAPI Initialize loopback failed");
                    return;
                }
            }
        } else {
            let init_hr = initialize(
                client.0,
                0,
                base_flags,
                200_000,
                0,
                &wfx,
                core::ptr::null(),
            );
            if init_hr < 0 {
                tracing::warn!(init_hr, is_process_loopback, "WASAPI Initialize loopback failed");
                return;
            }
        }

        let mut cap_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if get_service(client.0, &IID_IAUDIO_CAPTURE_CLIENT, &mut cap_raw) < 0 || cap_raw.is_null() {
            if event_handle != 0 {
                CloseHandle(event_handle);
            }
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
            if event_handle != 0 {
                CloseHandle(event_handle);
            }
            tracing::warn!("WASAPI Start failed");
            return;
        }
        tracing::info!(
            channels = wfx.n_channels,
            sample_rate = wfx.n_samples_per_sec,
            bits = wfx.w_bits_per_sample,
            is_float32,
            is_process_loopback,
            use_event_driven,
            "WASAPI host audio capture started (48 kHz stereo f32)"
        );
        let mut lpf = StereoLpf::new(wfx.n_samples_per_sec, TARGET_AUDIO_RATE_HZ);
        let mut resample_scratch: Vec<f32> = Vec::with_capacity(2048);
        let mut stereo_out: Vec<f32> = Vec::with_capacity(2048);
        const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;
        while !stop_flag.load(Ordering::Acquire) {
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
                if num_frames > 0 {
                    if (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data_ptr.is_null() {
                        // Emit explicit zeroed stereo frames so Opus maintains continuous clock cadence.
                        let out_frames = if wfx.n_samples_per_sec == TARGET_AUDIO_RATE_HZ {
                            num_frames as usize
                        } else {
                            ((u64::from(num_frames) * u64::from(TARGET_AUDIO_RATE_HZ))
                                / u64::from(wfx.n_samples_per_sec.max(1)))
                            .max(1) as usize
                        };
                        stereo_out.clear();
                        stereo_out.resize(out_frames * 2, 0.0);
                        on_audio(&stereo_out, TARGET_AUDIO_RATE_HZ, 2);
                    } else {
                        convert_to_48k_stereo_f32(
                            data_ptr,
                            num_frames as usize,
                            wfx.n_channels as usize,
                            wfx.n_samples_per_sec,
                            is_float32,
                            wfx.w_bits_per_sample,
                            &mut lpf,
                            &mut resample_scratch,
                            &mut stereo_out,
                        );
                        if !stereo_out.is_empty() {
                            on_audio(&stereo_out, TARGET_AUDIO_RATE_HZ, 2);
                        }
                    }
                }
                let _ = release_buffer(capture.0, num_frames);
            }
            if use_event_driven {
                WaitForSingleObject(event_handle, 20);
            } else {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        let _ = stop_client(client.0);
        if event_handle != 0 {
            CloseHandle(event_handle);
        }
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
            reset_fallback: AtomicBool::new(false),
            sampling_scale_pct: AtomicU32::new(100),
            lan_subscribers: AtomicUsize::new(0),
            encoder_priority_mode: AtomicU8::new(0),
            atlas_primary_window_id: AtomicU32::new(0),
            atlas_strategy_code: AtomicU8::new(0),
            atlas_secondary_fps_divisor: AtomicU32::new(1),
            atlas_allow_dynamic_scale: AtomicBool::new(false),
            applied_bitrate_bps: AtomicU32::new(initial_bitrate_bps),
            applied_fps: AtomicU32::new(initial_fps),
            live_width: AtomicU32::new(0),
            live_height: AtomicU32::new(0),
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
        let worker_inner = Arc::clone(&inner);
        let worker = std::thread::Builder::new()
            .name("zterm-capture-win".to_string())
            .spawn(move || run_capture_loop(worker_inner))?;
        Ok((Self { inner, worker: Some(worker) }, slot))
    }

    pub fn source_slot(&self) -> std::sync::Weak<LatestFrameSlot> {
        Arc::downgrade(&self.inner.slot)
    }

    pub fn matches_tiles(&self, tiles: &[[u32; 6]]) -> bool {
        self.inner.tiles == tiles
    }

    pub fn tiles(&self) -> Vec<[u32; 6]> {
        self.inner.tiles.clone()
    }

    pub fn covers_same_windows(&self, tiles: &[[u32; 6]]) -> bool {
        covers_same_window_set(&self.inner.tiles, tiles)
    }

    pub fn covers_all_windows(&self, tiles: &[[u32; 6]]) -> bool {
        covers_superset_window_set(&self.inner.tiles, tiles)
    }

    pub fn covers_window_pairs(&self, windows: &[(i32, u32)]) -> bool {
        covers_superset_window_pairs(&self.inner.tiles, windows)
    }

    pub fn tiles_cover_window_pairs(tiles: &[[u32; 6]], windows: &[(i32, u32)]) -> bool {
        covers_superset_window_pairs(tiles, windows)
    }

    pub fn set_atlas_primary(&self, window_id: u32, _exclusive: bool, _path_constrained: bool) -> bool {
        self.inner.atlas_primary_window_id.store(window_id, Ordering::Release);
        true
    }

    pub fn set_atlas_strategy(&self, strategy_code: u8, secondary_fps_divisor: u32, allow_dynamic_scale: bool) {
        self.inner.atlas_strategy_code.store(strategy_code, Ordering::Release);
        self.inner.atlas_secondary_fps_divisor.store(secondary_fps_divisor.max(1), Ordering::Release);
        self.inner.atlas_allow_dynamic_scale.store(allow_dynamic_scale, Ordering::Release);
    }

    pub fn update_atlas_tiles(&self, _new_tiles: &[[u32; 6]]) -> bool {
        false
    }

    pub fn is_fullscreen_display(&self) -> bool {
        self.inner.tiles.is_empty()
            && self.inner.cfg.lock().ok().is_some_and(|c| c.target_window_id == 0)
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
        *self.inner.last_keyframe.lock().unwrap() = None;
        *self.inner.last_keyframe_at.lock().unwrap() = None;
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

    pub fn set_encoder_priority_mode(&self, mode: u8) {
        self.inner.encoder_priority_mode.store(mode, Ordering::Release);
    }

    pub fn encoder_priority_mode(&self) -> u8 {
        self.inner.encoder_priority_mode.load(Ordering::Acquire)
    }

    pub fn switch_display(&self, display_id: u32, width: u32, height: u32) {
        {
            let mut cfg = self.inner.cfg.lock().unwrap();
            cfg.target_display_id = display_id;
            cfg.width = width.max(320);
            cfg.height = height.max(240);
        }
        self.inner.live_width.store(0, Ordering::Release);
        self.inner.live_height.store(0, Ordering::Release);
        self.inner.reset_fallback.store(true, Ordering::Release);
        self.request_ffmpeg_restart();
    }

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

    pub fn is_atlas(&self) -> bool {
        self.inner.tiles.len() > 1
    }

    pub fn dimensions(&self) -> (u32, u32) {
        let live_w = self.inner.live_width.load(Ordering::Acquire);
        let live_h = self.inner.live_height.load(Ordering::Acquire);
        (live_w > 0 && live_h > 0)
            .then_some((live_w, live_h))
            .unwrap_or_else(|| {
                let cfg = self.inner.cfg.lock().unwrap();
                (!self.inner.tiles.is_empty())
                    .then(|| {
                        fit_capture_size(
                            self.inner.canvas_budget.0,
                            self.inner.canvas_budget.1,
                            cfg.width.max(320),
                            cfg.height.max(240),
                        )
                    })
                    .or_else(|| {
                        resolve_capture_region(&cfg)
                            .map(|(cap_w, cap_h, _, _, out_w, out_h)| fit_capture_size(cap_w, cap_h, out_w, out_h))
                    })
                    .unwrap_or((0, 0))
            })
    }

    pub fn apply_congestion_bitrate(&self, target_bitrate_bps: u32) {
        if self.inner.last_restart_at.lock().unwrap().elapsed() < Duration::from_secs(8) {
            return;
        }
        let ceiling_bps = self.max_bitrate_bps().max(400_000);
        let (cur_bps, fps, kf, shows_cursor, cur_w, cur_h) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor, c.width, c.height))
            .unwrap_or((8_000_000, 30, 4, true, 1920, 1080));
        let area_max_bps = [20_000_000u32, 12_000_000u32][(u64::from(cur_w) * u64::from(cur_h) <= 1_000_000) as usize];
        let clamped = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(area_max_bps));
        if clamped.abs_diff(cur_bps) * 100 >= cur_bps.max(1) * 35 {
            self.apply_runtime_encoding(clamped, fps, kf, shows_cursor, None);
        }
    }

    pub fn apply_congestion_encoding(&self, target_bitrate_bps: u32, target_fps: u32) {
        if self.inner.last_restart_at.lock().unwrap().elapsed() < Duration::from_secs(8) {
            return;
        }
        let (ceiling_bps, ceiling_fps) = *self.inner.ceiling.lock().unwrap();
        let (cur_bps, cur_fps, kf, shows_cursor, cur_w, cur_h) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor, c.width, c.height))
            .unwrap_or((8_000_000, 30, 4, true, 1920, 1080));
        let area_max_bps = [20_000_000u32, 12_000_000u32][(u64::from(cur_w) * u64::from(cur_h) <= 1_000_000) as usize];
        let clamped_bps = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(area_max_bps));
        let clamped_fps = target_fps.clamp(10, ceiling_fps.max(target_fps).min(60));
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
        let (cur_bps, cur_fps, kf, shows_cursor, _game_mode, cur_w, cur_h) = self
            .inner
            .cfg
            .lock()
            .map(|c| (c.bitrate_bps, c.fps, c.keyframe_interval_sec, c.shows_cursor, c.game_mode, c.width, c.height))
            .unwrap_or((8_000_000, 30, 4, true, false, 1920, 1080));
        let cooldown = Duration::from_secs(8);
        let cooldown_elapsed = self.inner.last_restart_at.lock().unwrap().elapsed() >= cooldown;
        let area_max_bps = [20_000_000u32, 12_000_000u32][(u64::from(cur_w) * u64::from(cur_h) <= 1_000_000) as usize];
        let clamped_bps = target_bitrate_bps.clamp(400_000, ceiling_bps.max(target_bitrate_bps).min(area_max_bps));
        let clamped_fps = target_fps.clamp(10, ceiling_fps.max(target_fps).min(60));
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

    pub fn set_lan_direct(&self, _is_lan_direct: bool) {}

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
        if self.inner.wgc_active.load(Ordering::Acquire) {
            self.inner.live_force_keyframe.store(true, Ordering::Release);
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
            reset_fallback: AtomicBool::new(false),
            sampling_scale_pct: AtomicU32::new(100),
            lan_subscribers: AtomicUsize::new(0),
            encoder_priority_mode: AtomicU8::new(0),
            atlas_primary_window_id: AtomicU32::new(0),
            atlas_strategy_code: AtomicU8::new(0),
            atlas_secondary_fps_divisor: AtomicU32::new(1),
            atlas_allow_dynamic_scale: AtomicBool::new(false),
            applied_bitrate_bps: AtomicU32::new(12_000_000),
            applied_fps: AtomicU32::new(60),
            live_width: AtomicU32::new(0),
            live_height: AtomicU32::new(0),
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
        let session = CaptureVtSession { inner: Arc::clone(&inner), worker: None };
        // Within 8s cooldown, congestion updates do not kill/restart ffmpeg.
        session.apply_congestion_encoding(4_000_000, 30);
        assert!(!inner.intentional_restart.load(Ordering::Acquire));
        assert_eq!(inner.cfg.lock().unwrap().fps, 60);

        // Live encoded dimensions override stale requested cfg dimensions.
        inner.live_width.store(1080, Ordering::Release);
        inner.live_height.store(1440, Ordering::Release);
        assert_eq!(session.dimensions(), (1080, 1440));
        session.switch_display(2, 3840, 2160);
        assert_eq!(inner.live_width.load(Ordering::Acquire), 0);
        assert_eq!(inner.live_height.load(Ordering::Acquire), 0);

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
}
