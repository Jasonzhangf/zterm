use std::sync::mpsc;
use zterm_protocol::RemoteWindowInputEvent;

pub enum InputCommand {
    Inject { event: RemoteWindowInputEvent },
    InjectOrdered { event: RemoteWindowInputEvent, done: Box<dyn FnOnce() + Send> },
    ReleaseAll,
    Shutdown,
}

#[derive(Clone)]
pub struct InputExecutor {
    tx: mpsc::Sender<InputCommand>,
}

impl InputExecutor {
    pub fn spawn() -> Self {
        let (tx, rx) = mpsc::channel::<InputCommand>();
        std::thread::Builder::new()
            .name("zterm-input-win".to_string())
            .spawn(move || run_input_loop(rx))
            .expect("failed to spawn zterm-input-win thread");
        Self { tx }
    }

    pub fn inject(&self, event: RemoteWindowInputEvent) {
        let _ = self.tx.send(InputCommand::Inject { event });
    }

    pub fn inject_ordered(&self, event: RemoteWindowInputEvent, done: impl FnOnce() + Send + 'static) {
        let _ = self.tx.send(InputCommand::InjectOrdered { event, done: Box::new(done) });
    }

    pub fn release_all(&self) {
        let _ = self.tx.send(InputCommand::ReleaseAll);
    }
}

impl Drop for InputExecutor {
    fn drop(&mut self) {
        let _ = self.tx.send(InputCommand::Shutdown);
    }
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MouseInput {
    dx: i32,
    dy: i32,
    mouse_data: u32,
    dw_flags: u32,
    time: u32,
    dw_extra_info: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct KeybdInput {
    w_vk: u16,
    w_scan: u16,
    dw_flags: u32,
    time: u32,
    dw_extra_info: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
union InputUnion {
    mi: MouseInput,
    ki: KeybdInput,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Input {
    input_type: u32,
    u: InputUnion,
}

const INPUT_MOUSE: u32 = 0;
const INPUT_KEYBOARD: u32 = 1;

const MOUSEEVENTF_MOVE: u32 = 0x0001;
const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN: u32 = 0x0020;
const MOUSEEVENTF_MIDDLEUP: u32 = 0x0040;
const MOUSEEVENTF_WHEEL: u32 = 0x0800;
const MOUSEEVENTF_HWHEEL: u32 = 0x1000;
const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;

const KEYEVENTF_EXTENDEDKEY: u32 = 0x0001;
const KEYEVENTF_KEYUP: u32 = 0x0002;
const KEYEVENTF_UNICODE: u32 = 0x0004;
const KEYEVENTF_SCANCODE: u32 = 0x0008;

const SM_CXSCREEN: i32 = 0;
const SM_CYSCREEN: i32 = 1;
const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;
const SPI_GETWORKAREA: u32 = 0x0030;

const GWL_EXSTYLE: i32 = -20;
const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
const WS_EX_APPWINDOW: u32 = 0x0004_0000;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
const DWMWA_CLOAKED: u32 = 14;
const SW_SHOWNOACTIVATE: i32 = 4;
const SW_SHOW: i32 = 5;
const SW_MINIMIZE: i32 = 6;
const SW_RESTORE: i32 = 9;
const SWP_NOSIZE: u32 = 0x0001;
const SWP_NOMOVE: u32 = 0x0002;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_SHOWWINDOW: u32 = 0x0040;
const HWND_TOP: isize = 0;
const WM_CLOSE: u32 = 0x0010;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct GuiThreadInfo {
    cb_size: u32,
    flags: u32,
    hwnd_active: isize,
    hwnd_focus: isize,
    hwnd_capture: isize,
    hwnd_menu_owner: isize,
    hwnd_move_size: isize,
    hwnd_caret: isize,
    rc_caret: Rect,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[repr(C)]
#[derive(Default)]
struct Variant {
    vt: u16,
    w_reserved1: u16,
    w_reserved2: u16,
    w_reserved3: u16,
    data: [u64; 2],
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct MonitorInfo {
    cb_size: u32,
    rc_monitor: Rect,
    rc_work: Rect,
    dw_flags: u32,
}

#[link(name = "user32")]
extern "system" {
    fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
    fn GetSystemMetrics(index: i32) -> i32;
    fn SystemParametersInfoW(ui_action: u32, ui_param: u32, pv_param: *mut Rect, f_win_ini: u32) -> i32;
    fn EnumDisplayMonitors(
        hdc: isize,
        lprc_clip: *const Rect,
        lpfn_enum: extern "system" fn(isize, isize, *mut Rect, isize) -> i32,
        dw_data: isize,
    ) -> i32;
    fn GetMonitorInfoW(hmonitor: isize, lpmi: *mut MonitorInfo) -> i32;
    fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
    fn IsIconic(hwnd: isize) -> i32;
    fn IsZoomed(hwnd: isize) -> i32;
    fn GetWindowLongW(hwnd: isize, index: i32) -> i32;
    fn GetWindowTextLengthW(hwnd: isize) -> i32;
    fn EnumWindows(cb: extern "system" fn(isize, isize) -> i32, lparam: isize) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    fn GetForegroundWindow() -> isize;
    fn GetGUIThreadInfo(id_thread: u32, pgui: *mut GuiThreadInfo) -> i32;
    fn WindowFromPoint(point: Point) -> isize;
    fn GetAncestor(hwnd: isize, ga_flags: u32) -> isize;
    fn GetClassNameW(hwnd: isize, lp_class_name: *mut u16, n_max_count: i32) -> i32;
    fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
    fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
    fn SetForegroundWindow(hwnd: isize) -> i32;
    fn BringWindowToTop(hwnd: isize) -> i32;
    fn AttachThreadInput(id_attach: u32, id_attach_to: u32, f_attach: i32) -> i32;
    fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentThreadId() -> u32;
}

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *const core::ffi::c_void, dw_co_init: u32) -> i32;
    fn CoUninitialize();
    fn CoCreateInstance(
        rclsid: *const Guid,
        p_unk_outer: *const core::ffi::c_void,
        dw_cls_context: u32,
        riid: *const Guid,
        ppv: *mut *mut core::ffi::c_void,
    ) -> i32;
}

#[link(name = "oleaut32")]
extern "system" {
    fn VariantClear(pvarg: *mut Variant) -> i32;
    fn SafeArrayGetDim(psa: *const core::ffi::c_void) -> u32;
    fn SafeArrayGetLBound(psa: *const core::ffi::c_void, n_dim: u32, pl_lbound: *mut i32) -> i32;
    fn SafeArrayGetUBound(psa: *const core::ffi::c_void, n_dim: u32, pl_ubound: *mut i32) -> i32;
    fn SafeArrayAccessData(psa: *const core::ffi::c_void, ppv_data: *mut *const core::ffi::c_void) -> i32;
    fn SafeArrayUnaccessData(psa: *const core::ffi::c_void) -> i32;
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

fn send_inputs(inputs: &[Input]) -> u32 {
    if inputs.is_empty() {
        return 0;
    }
    unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<Input>() as i32,
        )
    }
}

fn to_abs_virtual(x: f64, y: f64) -> (i32, i32) {
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) } as f64;
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) } as f64;
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1) as f64;
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1) as f64;
    let ax = (((x - vx) * 65535.0) / (vw - 1.0).max(1.0)).clamp(0.0, 65535.0) as i32;
    let ay = (((y - vy) * 65535.0) / (vh - 1.0).max(1.0)).clamp(0.0, 65535.0) as i32;
    (ax, ay)
}

fn mouse_input(dx: i32, dy: i32, data: u32, flags: u32) -> Input {
    Input {
        input_type: INPUT_MOUSE,
        u: InputUnion {
            mi: MouseInput {
                dx,
                dy,
                mouse_data: data,
                dw_flags: flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    }
}

fn key_input(vk: u16, scan: u16, flags: u32) -> Input {
    Input {
        input_type: INPUT_KEYBOARD,
        u: InputUnion {
            ki: KeybdInput {
                w_vk: vk,
                w_scan: scan,
                dw_flags: flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    }
}

pub fn get_window_bounds(window_id: u32) -> Option<(f64, f64, f64, f64)> {
    if window_id == 0 {
        return None;
    }
    let hwnd = window_id as isize;
    if unsafe { IsWindow(hwnd) == 0 || IsIconic(hwnd) != 0 } {
        return None;
    }
    if let Some(rect) = unsafe { visible_window_rect(hwnd) } {
        let w = (rect.right - rect.left) as f64;
        let h = (rect.bottom - rect.top) as f64;
        if w > 1.0 && h > 1.0 {
            return Some((rect.left as f64, rect.top as f64, w, h));
        }
    }
    None
}

struct FindPidCtx {
    target_pid: u32,
    found_hwnd: isize,
}

extern "system" fn enum_find_pid(hwnd: isize, lparam: isize) -> i32 {
    unsafe {
        let ctx = &mut *(lparam as *mut FindPidCtx);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == ctx.target_pid {
            let mut r = Rect::default();
            if GetWindowRect(hwnd, &mut r) != 0 && (r.right - r.left) >= 100 && (r.bottom - r.top) >= 100 {
                ctx.found_hwnd = hwnd;
                return 0;
            }
        }
        1
    }
}

fn find_main_window_for_pid(pid: u32) -> Option<isize> {
    let mut ctx = FindPidCtx {
        target_pid: pid,
        found_hwnd: 0,
    };
    unsafe { EnumWindows(enum_find_pid, &mut ctx as *mut FindPidCtx as isize) };
    (ctx.found_hwnd != 0).then_some(ctx.found_hwnd)
}

const CLSID_CUI_AUTOMATION: Guid = Guid {
    data1: 0xFF48_DBA4,
    data2: 0x60EF,
    data3: 0x4201,
    data4: [0xAA, 0x87, 0x54, 0x10, 0x3E, 0xEF, 0x59, 0x4E],
};

const IID_IUI_AUTOMATION: Guid = Guid {
    data1: 0x30CB_E57D,
    data2: 0xD9D0,
    data3: 0x452A,
    data4: [0xAB, 0x13, 0x7A, 0xC5, 0xAC, 0x48, 0x25, 0xEE],
};

const UIA_BOUNDING_RECTANGLE_PROPERTY_ID: i32 = 30001;
const UIA_PROCESS_ID_PROPERTY_ID: i32 = 30002;
const UIA_CONTROL_TYPE_PROPERTY_ID: i32 = 30003;
const UIA_IS_KEYBOARD_FOCUSABLE_PROPERTY_ID: i32 = 30009;
const UIA_IS_ENABLED_PROPERTY_ID: i32 = 30010;
const UIA_IS_TEXT_PATTERN_AVAILABLE_PROPERTY_ID: i32 = 30040;
const UIA_IS_VALUE_PATTERN_AVAILABLE_PROPERTY_ID: i32 = 30043;
const UIA_VALUE_IS_READ_ONLY_PROPERTY_ID: i32 = 30046;
const UIA_IS_TEXT_EDIT_PATTERN_AVAILABLE_PROPERTY_ID: i32 = 30129;
const GA_ROOT: u32 = 2;

struct ComPtr(*mut core::ffi::c_void);

impl Drop for ComPtr {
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

struct ComInitGuard {
    should_uninit: bool,
}

impl ComInitGuard {
    fn init_mta() -> Option<Self> {
        let hr = unsafe { CoInitializeEx(core::ptr::null(), 0) };
        if hr >= 0 {
            Some(Self { should_uninit: true })
        } else if hr == 0x8001_0106_u32 as i32 {
            // RPC_E_CHANGED_MODE: COM is already initialized on this thread.
            Some(Self { should_uninit: false })
        } else {
            None
        }
    }
}

impl Drop for ComInitGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

struct VariantGuard(Variant);

impl VariantGuard {
    fn new() -> Self {
        Self(Variant::default())
    }
}

impl Drop for VariantGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = VariantClear(&mut self.0);
        }
    }
}

unsafe fn uia_get_property(el: *mut core::ffi::c_void, property_id: i32) -> Option<VariantGuard> {
    if el.is_null() {
        return None;
    }
    let vtbl = *(el as *const *const *const core::ffi::c_void);
    let get_prop: extern "system" fn(*mut core::ffi::c_void, i32, *mut Variant) -> i32 =
        core::mem::transmute(*vtbl.add(10));
    let mut out = VariantGuard::new();
    let hr = get_prop(el, property_id, &mut out.0);
    (hr >= 0).then_some(out)
}

unsafe fn uia_prop_i32(el: *mut core::ffi::c_void, property_id: i32) -> Option<i32> {
    let v = uia_get_property(el, property_id)?;
    (v.0.vt == 3).then_some(v.0.data[0] as i32)
}

unsafe fn uia_prop_bool(el: *mut core::ffi::c_void, property_id: i32) -> Option<bool> {
    let v = uia_get_property(el, property_id)?;
    (v.0.vt == 11).then_some((v.0.data[0] as i16) != 0)
}

unsafe fn uia_prop_rect(el: *mut core::ffi::c_void, property_id: i32) -> Option<(f64, f64, f64, f64)> {
    let v = uia_get_property(el, property_id)?;
    // VT_ARRAY | VT_R8 = 0x2005
    if v.0.vt != 0x2005 {
        return None;
    }
    let psa = v.0.data[0] as *const core::ffi::c_void;
    if psa.is_null() || SafeArrayGetDim(psa) != 1 {
        return None;
    }
    let (mut lb, mut ub) = (0i32, -1i32);
    if SafeArrayGetLBound(psa, 1, &mut lb) < 0 || SafeArrayGetUBound(psa, 1, &mut ub) < 0 || ub - lb + 1 < 4 {
        return None;
    }
    let mut data_ptr: *const core::ffi::c_void = core::ptr::null();
    if SafeArrayAccessData(psa, &mut data_ptr) < 0 || data_ptr.is_null() {
        return None;
    }
    let floats = core::slice::from_raw_parts(data_ptr as *const f64, 4);
    let rect = (floats[0], floats[1], floats[2], floats[3]);
    let _ = SafeArrayUnaccessData(psa);
    Some(rect)
}

unsafe fn uia_element_matches_target(
    el: *mut core::ffi::c_void,
    pid: i32,
    has_active_caret: bool,
    point_belongs_to_target: bool,
) -> (Option<i32>, bool, Option<(f64, f64, f64, f64)>) {
    let ctrl_type = uia_prop_i32(el, UIA_CONTROL_TYPE_PROPERTY_ID);
    let el_pid = uia_prop_i32(el, UIA_PROCESS_ID_PROPERTY_ID);
    let rect = uia_prop_rect(el, UIA_BOUNDING_RECTANGLE_PROPERTY_ID);
    if pid > 0 && el_pid.is_some_and(|p| p != pid) && !point_belongs_to_target {
        return (ctrl_type, false, rect);
    }
    let Some(control_type_id) = ctrl_type else {
        return (None, false, rect);
    };
    let enabled = uia_prop_bool(el, UIA_IS_ENABLED_PROPERTY_ID).unwrap_or(true);
    let read_only = uia_prop_bool(el, UIA_VALUE_IS_READ_ONLY_PROPERTY_ID).unwrap_or(false);
    let keyboard_focusable = uia_prop_bool(el, UIA_IS_KEYBOARD_FOCUSABLE_PROPERTY_ID).unwrap_or(false);
    let value_available = uia_prop_bool(el, UIA_IS_VALUE_PATTERN_AVAILABLE_PROPERTY_ID).unwrap_or(false);
    let text_available = uia_prop_bool(el, UIA_IS_TEXT_PATTERN_AVAILABLE_PROPERTY_ID).unwrap_or(false);
    let text_edit_available =
        uia_prop_bool(el, UIA_IS_TEXT_EDIT_PATTERN_AVAILABLE_PROPERTY_ID).unwrap_or(false);
    let editable = crate::windows_ime_table::is_windows_uia_editable(
        crate::windows_ime_table::WindowsUiaEditorFacts {
            control_type_id,
            enabled,
            read_only,
            keyboard_focusable,
            value_writable: value_available && !read_only,
            text_pattern_writable: (text_available || text_edit_available) && !read_only,
            text_edit_pattern: text_edit_available && !read_only,
            has_caret: has_active_caret,
        },
    );
    (Some(control_type_id), editable, rect)
}

unsafe fn uia_match_element_or_ancestors(
    start_el: *mut core::ffi::c_void,
    walker: Option<*mut core::ffi::c_void>,
    pid: i32,
    has_active_caret: bool,
    point_belongs_to_target: bool,
    screen_x: f64,
    screen_y: f64,
    pad_x: f64,
    pad_y: f64,
    max_ancestors: usize,
) -> (Option<i32>, bool) {
    let (hit_type, hit_editable, hit_rect) =
        uia_element_matches_target(start_el, pid, has_active_caret, point_belongs_to_target);
    if hit_editable
        && hit_rect.is_none_or(|r| {
            crate::windows_ime_table::point_in_rect_padded(screen_x, screen_y, r, pad_x, pad_y)
        })
    {
        return (hit_type, true);
    }
    let Some(walker_ptr) = walker else {
        return (hit_type, false);
    };
    let walker_vtbl = *(walker_ptr as *const *const *const core::ffi::c_void);
    let get_parent: extern "system" fn(
        *mut core::ffi::c_void,
        *mut core::ffi::c_void,
        *mut *mut core::ffi::c_void,
    ) -> i32 = core::mem::transmute(*walker_vtbl.add(3));
    let mut current_owned: Option<ComPtr> = None;
    let mut current_ptr = start_el;
    for _ in 0..max_ancestors {
        let mut parent_raw: *mut core::ffi::c_void = core::ptr::null_mut();
        if get_parent(walker_ptr, current_ptr, &mut parent_raw) < 0 || parent_raw.is_null() {
            break;
        }
        let parent = ComPtr(parent_raw);
        let (_, editable, rect) =
            uia_element_matches_target(parent.0, pid, has_active_caret, point_belongs_to_target);
        if editable
            && rect.is_none_or(|r| {
                crate::windows_ime_table::point_in_rect_padded(screen_x, screen_y, r, pad_x, pad_y)
            })
        {
            return (hit_type, true);
        }
        current_ptr = parent.0;
        current_owned = Some(parent);
        let _ = &current_owned;
    }
    (hit_type, false)
}

fn point_owned_by_target(pt: Point, eff_pid: i32) -> bool {
    if eff_pid <= 0 {
        return true;
    }
    unsafe {
        let hit_hwnd = WindowFromPoint(pt);
        if hit_hwnd != 0 {
            let mut hit_pid: u32 = 0;
            GetWindowThreadProcessId(hit_hwnd, &mut hit_pid);
            if hit_pid as i32 == eff_pid {
                return true;
            }
            let root = GetAncestor(hit_hwnd, GA_ROOT);
            if root != 0 {
                let mut root_pid: u32 = 0;
                GetWindowThreadProcessId(root, &mut root_pid);
                if root_pid as i32 == eff_pid {
                    return true;
                }
            }
        }
        let fg = GetForegroundWindow();
        if fg != 0 {
            let mut fg_pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut fg_pid);
            if fg_pid as i32 == eff_pid {
                return true;
            }
        }
        false
    }
}

fn foreground_caret_and_focus(target_pid: i32) -> (i32, bool, String) {
    unsafe {
        let fg = GetForegroundWindow();
        if fg == 0 {
            return (0, false, String::new());
        }
        let mut fg_pid: u32 = 0;
        let tid = GetWindowThreadProcessId(fg, &mut fg_pid);
        let eff_pid = if target_pid > 0 { target_pid } else { fg_pid as i32 };
        let mut gti = GuiThreadInfo {
            cb_size: std::mem::size_of::<GuiThreadInfo>() as u32,
            ..Default::default()
        };
        let has_caret = tid != 0
            && GetGUIThreadInfo(tid, &mut gti) != 0
            && gti.hwnd_caret != 0
            && gti.rc_caret.right > gti.rc_caret.left
            && gti.rc_caret.bottom > gti.rc_caret.top;
        let focus_hwnd = if gti.hwnd_focus != 0 { gti.hwnd_focus } else { fg };
        let mut cls_buf = [0u16; 128];
        let cls_len = GetClassNameW(focus_hwnd, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
        let class_name = if cls_len > 0 {
            String::from_utf16_lossy(&cls_buf[..cls_len as usize])
        } else {
            String::new()
        };
        (eff_pid, has_caret, class_name)
    }
}

pub fn remember_clicked_input_box(pid: i32, window_id: u32, screen_x: f64, screen_y: f64) -> bool {
    crate::store_last_window_click_point(pid, window_id, screen_x, screen_y, get_window_bounds(window_id));
    let pt = Point {
        x: screen_x.round() as i32,
        y: screen_y.round() as i32,
    };
    let (eff_pid, has_caret, focus_class) = foreground_caret_and_focus(pid);
    let point_belongs_to_target = point_owned_by_target(pt, eff_pid);
    if let Some(_com) = ComInitGuard::init_mta() {
        unsafe {
            let mut uia_raw: *mut core::ffi::c_void = core::ptr::null_mut();
            let hr = CoCreateInstance(
                &CLSID_CUI_AUTOMATION,
                core::ptr::null(),
                1,
                &IID_IUI_AUTOMATION,
                &mut uia_raw,
            );
            if hr >= 0 && !uia_raw.is_null() {
                let uia = ComPtr(uia_raw);
                let vtbl = *(uia.0 as *const *const *const core::ffi::c_void);
                let elem_from_pt: extern "system" fn(
                    *mut core::ffi::c_void,
                    Point,
                    *mut *mut core::ffi::c_void,
                ) -> i32 = core::mem::transmute(*vtbl.add(7));
                let get_focused: extern "system" fn(
                    *mut core::ffi::c_void,
                    *mut *mut core::ffi::c_void,
                ) -> i32 = core::mem::transmute(*vtbl.add(8));
                let get_control_view_walker: extern "system" fn(
                    *mut core::ffi::c_void,
                    *mut *mut core::ffi::c_void,
                ) -> i32 = core::mem::transmute(*vtbl.add(14));
                let mut walker_raw: *mut core::ffi::c_void = core::ptr::null_mut();
                let walker_guard = (get_control_view_walker(uia.0, &mut walker_raw) >= 0
                    && !walker_raw.is_null())
                .then(|| ComPtr(walker_raw));
                let walker_ptr = walker_guard.as_ref().map(|w| w.0);

                let mut hit_type: Option<i32> = None;
                let mut hit_raw: *mut core::ffi::c_void = core::ptr::null_mut();
                if elem_from_pt(uia.0, pt, &mut hit_raw) >= 0 && !hit_raw.is_null() {
                    let hit = ComPtr(hit_raw);
                    let (ct, editable) = uia_match_element_or_ancestors(
                        hit.0,
                        walker_ptr,
                        eff_pid,
                        has_caret,
                        point_belongs_to_target,
                        screen_x,
                        screen_y,
                        12.0,
                        12.0,
                        4,
                    );
                    hit_type = ct;
                    if editable {
                        crate::store_remembered_input_point(pid, window_id, screen_x, screen_y, get_window_bounds(window_id));
                        return true;
                    }
                }
                if crate::windows_ime_table::allows_windows_focused_fallback(hit_type) {
                    let mut foc_raw: *mut core::ffi::c_void = core::ptr::null_mut();
                    if get_focused(uia.0, &mut foc_raw) >= 0 && !foc_raw.is_null() {
                        let foc = ComPtr(foc_raw);
                        let (_, editable) = uia_match_element_or_ancestors(
                            foc.0,
                            walker_ptr,
                            eff_pid,
                            has_caret,
                            point_belongs_to_target,
                            screen_x,
                            screen_y,
                            32.0,
                            32.0,
                            2,
                        );
                        if editable {
                            crate::store_remembered_input_point(pid, window_id, screen_x, screen_y, get_window_bounds(window_id));
                            return true;
                        }
                    }
                }
                return false;
            }
        }
    }
    // Fallback only if UIA could not initialize on this thread: check Win32 point ownership and active caret/class.
    unsafe {
        let hit_hwnd = WindowFromPoint(pt);
        let mut hit_pid: u32 = 0;
        if hit_hwnd != 0 {
            GetWindowThreadProcessId(hit_hwnd, &mut hit_pid);
        }
        let same_pid = eff_pid == 0 || hit_pid as i32 == eff_pid;
        let ok = crate::windows_ime_table::is_win32_editable_surface(&focus_class, has_caret, same_pid);
        if ok {
            crate::store_remembered_input_point(pid, window_id, screen_x, screen_y, get_window_bounds(window_id));
        }
        ok
    }
}

pub fn frontmost_focused_window() -> Option<(i32, u32)> {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd == 0 {
            return None;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        Some((pid as i32, hwnd as u32))
    }
}

fn post_click_at(x: f64, y: f64) {
    let (ax, ay) = to_abs_virtual(x, y);
    let abs_move = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    send_inputs(&[mouse_input(ax, ay, 0, abs_move | MOUSEEVENTF_LEFTDOWN)]);
    std::thread::sleep(std::time::Duration::from_millis(18));
    send_inputs(&[mouse_input(ax, ay, 0, abs_move | MOUSEEVENTF_LEFTUP)]);
}

pub fn ensure_editable_input_box_focused(pid: i32, window_id: u32, _allow_ax_discovery: bool) -> bool {
    focus_remembered_input_box(pid, window_id)
}

pub fn ensure_text_input_focused(pid: i32, window_id: u32) -> bool {
    focus_specific_window(pid, window_id)
}

/// Clicks the remembered editable input box for `(pid, window_id)` before pasting.
pub fn focus_remembered_input_box(pid: i32, window_id: u32) -> bool {
    if pid <= 0 && window_id == 0 {
        return false;
    }
    let _ = focus_specific_window(pid, window_id);
    if let Some((cx, cy)) = crate::resolve_remembered_input_point(pid, window_id, get_window_bounds(window_id)) {
        post_click_at(cx, cy);
        std::thread::sleep(std::time::Duration::from_millis(20));
        return true;
    }
    false
}

fn is_hwnd_or_pid_foreground(hwnd: isize, expected_pid: i32) -> bool {
    unsafe {
        let fg = GetForegroundWindow();
        if fg == 0 {
            return false;
        }
        if fg == hwnd {
            return true;
        }
        if expected_pid > 0 {
            let mut fg_pid: u32 = 0;
            GetWindowThreadProcessId(fg, &mut fg_pid);
            return fg_pid as i32 == expected_pid;
        }
        false
    }
}

pub fn is_window_already_focused(pid: i32, window_id: u32) -> bool {
    if window_id > 0 {
        return is_hwnd_or_pid_foreground(window_id as isize, pid);
    }
    if pid > 0 {
        return frontmost_focused_window().is_some_and(|(fp, _)| fp == pid);
    }
    false
}

fn activate_hwnd(hwnd: isize, expected_pid: i32) -> bool {
    unsafe {
        if IsWindow(hwnd) == 0 {
            return false;
        }
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        }
        if GetForegroundWindow() == hwnd {
            return true;
        }
        let _ = SetForegroundWindow(hwnd);
        if is_hwnd_or_pid_foreground(hwnd, expected_pid) {
            return true;
        }
        let fg_hwnd = GetForegroundWindow();
        let cur_tid = GetCurrentThreadId();
        let mut fg_pid: u32 = 0;
        let fg_tid = if fg_hwnd != 0 {
            GetWindowThreadProcessId(fg_hwnd, &mut fg_pid)
        } else {
            0
        };
        let mut target_pid_out: u32 = 0;
        let target_tid = GetWindowThreadProcessId(hwnd, &mut target_pid_out);
        let attached_fg = fg_tid != 0 && fg_tid != cur_tid && AttachThreadInput(cur_tid, fg_tid, 1) != 0;
        let attached_target =
            target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid && AttachThreadInput(cur_tid, target_tid, 1) != 0;
        let _ = BringWindowToTop(hwnd);
        let _ = ShowWindow(hwnd, SW_SHOW);
        let _ = SetForegroundWindow(hwnd);
        if attached_target {
            let _ = AttachThreadInput(cur_tid, target_tid, 0);
        }
        if attached_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, 0);
        }
        is_hwnd_or_pid_foreground(hwnd, expected_pid)
    }
}

pub fn focus_specific_window(pid: i32, window_id: u32) -> bool {
    if window_id > 0 {
        let hwnd = window_id as isize;
        if unsafe { IsWindow(hwnd) != 0 } {
            return activate_hwnd(hwnd, pid);
        }
    }
    focus_app_window(pid)
}

pub fn focus_app_window(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    if let Some(hwnd) = find_main_window_for_pid(pid as u32) {
        return activate_hwnd(hwnd, pid);
    }
    false
}

pub fn set_window_bounds(pid: i32, x: f64, y: f64, width: f64, height: f64) -> bool {
    if pid <= 0 || width < 64.0 || height < 64.0 {
        return false;
    }
    let Some(hwnd) = find_main_window_for_pid(pid as u32) else {
        return false;
    };
    unsafe {
        ShowWindow(hwnd, SW_RESTORE);
        SetForegroundWindow(hwnd);
        SetWindowPos(
            hwnd,
            0,
            x.round() as i32,
            y.round() as i32,
            width.round() as i32,
            height.round() as i32,
            SWP_NOZORDER,
        ) != 0
    }
}

pub fn resize_app_window(pid: i32, width: f64, height: f64) -> bool {
    if pid <= 0 || width < 64.0 || height < 64.0 {
        return false;
    }
    let Some(hwnd) = find_main_window_for_pid(pid as u32) else {
        return false;
    };
    unsafe {
        ShowWindow(hwnd, SW_RESTORE);
        SetForegroundWindow(hwnd);
        SetWindowPos(
            hwnd,
            0,
            0,
            0,
            width.round() as i32,
            height.round() as i32,
            SWP_NOMOVE | SWP_NOZORDER,
        ) != 0
    }
}

fn run_input_loop(rx: mpsc::Receiver<InputCommand>) {
    let mut gamepad = crate::windows_gamepad::VigemGamepadManager::new();
    let mut held_hardware_keys: std::collections::HashSet<(u16, u16, bool)> = std::collections::HashSet::new();
    while let Ok(cmd) = rx.recv() {
        match cmd {
            InputCommand::Shutdown => {
                release_all_inputs(&mut gamepad, &mut held_hardware_keys);
                break;
            }
            InputCommand::ReleaseAll => {
                release_all_inputs(&mut gamepad, &mut held_hardware_keys);
            }
            InputCommand::InjectOrdered { event, done } => {
                inject_event(event, &mut gamepad, &mut held_hardware_keys);
                done();
            }
            InputCommand::Inject { event } => {
                inject_event(event, &mut gamepad, &mut held_hardware_keys);
            }
        }
    }
}

fn release_all_inputs(
    gamepad: &mut crate::windows_gamepad::VigemGamepadManager,
    held_hardware_keys: &mut std::collections::HashSet<(u16, u16, bool)>,
) {
    let mut releases: Vec<Input> = held_hardware_keys
        .drain()
        .map(|(_vk, scan, ext)| {
            let ext_flag = if ext { KEYEVENTF_EXTENDEDKEY } else { 0 };
            key_input(0, scan, KEYEVENTF_SCANCODE | KEYEVENTF_KEYUP | ext_flag)
        })
        .collect();
    releases.extend([
        key_input(0x10, 0x2A, KEYEVENTF_KEYUP),
        key_input(0x11, 0x1D, KEYEVENTF_KEYUP),
        key_input(0x12, 0x38, KEYEVENTF_KEYUP),
        key_input(0x5B, 0x5B, KEYEVENTF_KEYUP | KEYEVENTF_EXTENDEDKEY),
    ]);
    send_inputs(&releases);
    gamepad.release_all();
}

fn inject_event(
    event: RemoteWindowInputEvent,
    gamepad: &mut crate::windows_gamepad::VigemGamepadManager,
    held_hardware_keys: &mut std::collections::HashSet<(u16, u16, bool)>,
) {
    match event {
        RemoteWindowInputEvent::Pointer { phase, x, y, button, .. } => {
            let (ax, ay) = to_abs_virtual(x, y);
            let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            let steps = crate::windows_ime_table::build_windows_mouse_sequence(&phase, &button, 1);
            if !steps.is_empty() {
                let batch: Vec<Input> = steps
                    .into_iter()
                    .map(|step| match step {
                        crate::windows_ime_table::WindowsMouseStep::Move => {
                            mouse_input(ax, ay, 0, move_flags)
                        }
                        crate::windows_ime_table::WindowsMouseStep::Button(flag) => {
                            mouse_input(0, 0, 0, flag)
                        }
                    })
                    .collect();
                send_inputs(&batch);
            }
        }
        RemoteWindowInputEvent::Click { x, y, button, click_count, .. } => {
            let (ax, ay) = to_abs_virtual(x, y);
            let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            let steps = crate::windows_ime_table::build_windows_mouse_sequence(
                "click",
                &button,
                u32::from(click_count.unwrap_or(1)),
            );
            if !steps.is_empty() {
                let batch: Vec<Input> = steps
                    .into_iter()
                    .map(|step| match step {
                        crate::windows_ime_table::WindowsMouseStep::Move => {
                            mouse_input(ax, ay, 0, move_flags)
                        }
                        crate::windows_ime_table::WindowsMouseStep::Button(flag) => {
                            mouse_input(0, 0, 0, flag)
                        }
                    })
                    .collect();
                send_inputs(&batch);
            }
        }
        RemoteWindowInputEvent::Scroll { unit, x, y, delta_x, delta_y, .. } => {
            let (ax, ay) = to_abs_virtual(x, y);
            let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            let mut batch = vec![mouse_input(ax, ay, 0, move_flags)];
            let wheel = crate::windows_ime_table::compute_windows_wheel_delta(&unit, delta_y, true);
            if wheel != 0 {
                batch.push(mouse_input(0, 0, wheel as u32, MOUSEEVENTF_WHEEL));
            }
            let hwheel = crate::windows_ime_table::compute_windows_wheel_delta(&unit, delta_x, false);
            if hwheel != 0 {
                batch.push(mouse_input(0, 0, hwheel as u32, MOUSEEVENTF_HWHEEL));
            }
            send_inputs(&batch);
        }
        RemoteWindowInputEvent::Key {
            phase,
            key,
            code,
            text,
            hardware_keycode,
            shift_key,
            alt_key,
            ctrl_key,
            meta_key,
            ..
        } => {
            let is_down = phase != "up";
            let has_mod = ctrl_key.unwrap_or(false) || alt_key.unwrap_or(false) || meta_key.unwrap_or(false);
            let mapped = crate::windows_keyboard_table::dom_code_to_windows_scancode(&code, &key);
            let mode = crate::windows_keyboard_table::decide_windows_key_injection(
                crate::windows_keyboard_table::WindowsKeyInjectionFacts {
                    hardware_keycode: hardware_keycode.unwrap_or(false),
                    has_modifier: has_mod,
                    has_text: text.as_deref().is_some_and(|s| !s.is_empty()),
                    has_scancode: mapped.is_some(),
                },
            );
            match mode {
                crate::windows_keyboard_table::WindowsKeyInjectionMode::HardwareScancode => {
                    if let Some((vk, scan, ext)) = mapped {
                        let ext_flag = if ext { KEYEVENTF_EXTENDEDKEY } else { 0 };
                        let flags = if is_down {
                            if held_hardware_keys.len() < 32 {
                                held_hardware_keys.insert((vk, scan, ext));
                            }
                            KEYEVENTF_SCANCODE | ext_flag
                        } else {
                            held_hardware_keys.remove(&(vk, scan, ext));
                            KEYEVENTF_SCANCODE | KEYEVENTF_KEYUP | ext_flag
                        };
                        send_inputs(&[key_input(0, scan, flags)]);
                    }
                }
                crate::windows_keyboard_table::WindowsKeyInjectionMode::UnicodeText => {
                    if is_down {
                        if let Some(txt) = text.as_deref().filter(|s| !s.is_empty()) {
                            let mut batch = Vec::new();
                            for u in txt.encode_utf16() {
                                batch.push(key_input(0, u, KEYEVENTF_UNICODE));
                                batch.push(key_input(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                            }
                            send_inputs(&batch);
                        }
                    }
                }
                crate::windows_keyboard_table::WindowsKeyInjectionMode::ModifiedChord => {
                    if is_down {
                        if let Some((vk, scan, ext)) = mapped {
                            let ext_flag = if ext { KEYEVENTF_EXTENDEDKEY } else { 0 };
                            let mut mod_downs = Vec::new();
                            let mut mod_ups = Vec::new();
                            if ctrl_key.unwrap_or(false) {
                                mod_downs.push(key_input(0xA2, 0x1D, 0));
                                mod_ups.push(key_input(0xA2, 0x1D, KEYEVENTF_KEYUP));
                            }
                            if alt_key.unwrap_or(false) {
                                mod_downs.push(key_input(0xA4, 0x38, 0));
                                mod_ups.push(key_input(0xA4, 0x38, KEYEVENTF_KEYUP));
                            }
                            if meta_key.unwrap_or(false) {
                                mod_downs.push(key_input(0x5B, 0x5B, KEYEVENTF_EXTENDEDKEY));
                                mod_ups.push(key_input(0x5B, 0x5B, KEYEVENTF_KEYUP | KEYEVENTF_EXTENDEDKEY));
                            }
                            if shift_key.unwrap_or(false) {
                                mod_downs.push(key_input(0xA0, 0x2A, 0));
                                mod_ups.push(key_input(0xA0, 0x2A, KEYEVENTF_KEYUP));
                            }
                            mod_ups.reverse();
                            let _ = send_inputs(&mod_downs);
                            std::thread::sleep(std::time::Duration::from_millis(15));
                            let _ = send_inputs(&[key_input(vk, scan, ext_flag)]);
                            std::thread::sleep(std::time::Duration::from_millis(25));
                            let _ = send_inputs(&[key_input(vk, scan, KEYEVENTF_KEYUP | ext_flag)]);
                            std::thread::sleep(std::time::Duration::from_millis(15));
                            let _ = send_inputs(&mod_ups);
                        }
                    }
                }
                crate::windows_keyboard_table::WindowsKeyInjectionMode::VirtualKeyWithScancode => {
                    if let Some((vk, scan, ext)) = mapped {
                        let ext_flag = if ext { KEYEVENTF_EXTENDEDKEY } else { 0 };
                        let flags = if is_down { ext_flag } else { KEYEVENTF_KEYUP | ext_flag };
                        let _ = send_inputs(&[key_input(vk, scan, flags)]);
                    }
                }
            }
        }
        RemoteWindowInputEvent::Gamepad {
            pad_index,
            connected,
            buttons,
            left_trigger,
            right_trigger,
            thumb_lx,
            thumb_ly,
            thumb_rx,
            thumb_ry,
        } => {
            gamepad.submit_report(
                pad_index,
                connected,
                crate::windows_gamepad::XusbReport {
                    w_buttons: buttons,
                    b_left_trigger: left_trigger,
                    b_right_trigger: right_trigger,
                    s_thumb_lx: thumb_lx,
                    s_thumb_ly: thumb_ly,
                    s_thumb_rx: thumb_rx,
                    s_thumb_ry: thumb_ry,
                },
            );
        }
        RemoteWindowInputEvent::Focus
        | RemoteWindowInputEvent::WindowResize { .. }
        | RemoteWindowInputEvent::AndroidAction { .. } => {}
    }
}

unsafe fn compute_adjusted_window_pos(
    hwnd: isize,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> (i32, i32, i32, i32) {
    let mut target_x = x.round() as i32;
    let mut target_y = y.round() as i32;
    let mut target_w = width.round() as i32;
    let mut target_h = height.round() as i32;
    let mut win_rect = Rect::default();
    if GetWindowRect(hwnd, &mut win_rect) != 0 {
        if let Some(ext_rect) = visible_window_rect(hwnd) {
            let left_inset = ext_rect.left - win_rect.left;
            let top_inset = ext_rect.top - win_rect.top;
            let right_inset = win_rect.right - ext_rect.right;
            let bottom_inset = win_rect.bottom - ext_rect.bottom;
            if (0..=48).contains(&left_inset)
                && (0..=48).contains(&top_inset)
                && (0..=48).contains(&right_inset)
                && (0..=48).contains(&bottom_inset)
            {
                target_x -= left_inset;
                target_y -= top_inset;
                target_w += left_inset + right_inset;
                target_h += top_inset + bottom_inset;
            }
        }
    }
    (target_x, target_y, target_w, target_h)
}

pub fn set_window_bounds_for_window(
    pid: i32,
    window_id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    if window_id == 0 || width < 64.0 || height < 64.0 {
        return set_window_bounds(pid, x, y, width, height);
    }
    let hwnd = window_id as isize;
    if unsafe { IsWindow(hwnd) == 0 } {
        return false;
    }
    if pid > 0 {
        let mut owner_pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut owner_pid) };
        if owner_pid != pid as u32 {
            return false;
        }
    }
    unsafe {
        if IsIconic(hwnd) != 0 || IsZoomed(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
            for _ in 0..25 {
                std::thread::sleep(std::time::Duration::from_millis(10));
                if IsIconic(hwnd) == 0 && IsZoomed(hwnd) == 0 {
                    break;
                }
            }
        }
        let (target_x, target_y, target_w, target_h) =
            compute_adjusted_window_pos(hwnd, x, y, width, height);
        let moved = SetWindowPos(
            hwnd,
            HWND_TOP,
            target_x,
            target_y,
            target_w,
            target_h,
            SWP_SHOWWINDOW,
        ) != 0;
        if !moved {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
        if let Some(ext) = visible_window_rect(hwnd) {
            let want_x = x.round() as i32;
            let want_y = y.round() as i32;
            let want_w = width.round() as i32;
            let want_h = height.round() as i32;
            let off_by_dpi = (ext.left - want_x).abs() > 8
                || (ext.top - want_y).abs() > 8
                || ((ext.right - ext.left) - want_w).abs() > 8
                || ((ext.bottom - ext.top) - want_h).abs() > 8;
            if off_by_dpi {
                let (rx, ry, rw, rh) = compute_adjusted_window_pos(hwnd, x, y, width, height);
                let _ = SetWindowPos(hwnd, HWND_TOP, rx, ry, rw, rh, SWP_SHOWWINDOW);
            }
        }
        true
    }
}

pub fn set_window_minimized(pid: i32, window_id: u32, minimized: bool) -> bool {
    let hwnd = if window_id > 0 {
        window_id as isize
    } else if pid > 0 {
        match find_main_window_for_pid(pid as u32) {
            Some(hwnd) => hwnd,
            None => return false,
        }
    } else {
        return false;
    };
    if unsafe { IsWindow(hwnd) == 0 } {
        return false;
    }
    unsafe {
        ShowWindow(hwnd, if minimized { SW_MINIMIZE } else { SW_RESTORE });
    }
    true
}

pub fn is_window_minimized(window_id: u32) -> bool {
    if window_id == 0 {
        return false;
    }
    let hwnd = window_id as isize;
    unsafe { IsWindow(hwnd) != 0 && IsIconic(hwnd) != 0 }
}

pub fn is_window_alive(window_id: u32) -> bool {
    if window_id == 0 {
        return false;
    }
    unsafe { IsWindow(window_id as isize) != 0 }
}

extern "system" fn enum_monitor_work_area_cb(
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
            let w = info.rc_work.right - info.rc_work.left;
            let h = info.rc_work.bottom - info.rc_work.top;
            if w >= 320 && h >= 240 {
                let out = &mut *(lparam as *mut Vec<(f64, f64, f64, f64)>);
                out.push((
                    info.rc_work.left as f64,
                    info.rc_work.top as f64,
                    w as f64,
                    h as f64,
                ));
            }
        }
        1
    }
}

fn enumerate_monitor_work_areas() -> Vec<(f64, f64, f64, f64)> {
    let mut areas = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            0,
            std::ptr::null(),
            enum_monitor_work_area_cb,
            &mut areas as *mut Vec<(f64, f64, f64, f64)> as isize,
        );
    }
    if areas.is_empty() {
        if let Some(primary) = main_display_bounds() {
            areas.push(primary);
        }
    }
    areas
}

fn clamp_hwnd_onscreen_no_activate(hwnd: isize, work_areas: &[(f64, f64, f64, f64)]) {
    unsafe {
        let Some(rect) = visible_window_rect(hwnd) else {
            return;
        };
        let ww = (rect.right - rect.left) as f64;
        let wh = (rect.bottom - rect.top) as f64;
        let Some((nx, ny)) = crate::input_policy_chips::compute_clamped_window_origin(
            rect.left as f64,
            rect.top as f64,
            ww,
            wh,
            work_areas,
        ) else {
            return;
        };
        let (adj_x, adj_y, _, _) = compute_adjusted_window_pos(hwnd, nx, ny, ww, wh);
        let _ = SetWindowPos(
            hwnd,
            0,
            adj_x,
            adj_y,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

pub fn ensure_window_capturable(pid: i32, window_id: u32) -> Option<(f64, f64, f64, f64)> {
    use crate::input_policy_chips::{
        window_readiness_chips, WindowReadinessAction, WindowReadinessFacts,
        DEFAULT_WINDOW_READINESS_COLD_POLICY,
    };
    use pipeline_runtime::ontology::CompositeChip as _;

    if window_id == 0 {
        return None;
    }
    let hwnd = window_id as isize;
    let window_exists = unsafe { IsWindow(hwnd) != 0 };
    if window_exists && pid > 0 {
        let mut owner_pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut owner_pid) };
        if owner_pid != pid as u32 {
            return None;
        }
    }
    let is_minimized = window_exists && unsafe { IsIconic(hwnd) != 0 };
    let work_areas = if window_exists {
        enumerate_monitor_work_areas()
    } else {
        Vec::new()
    };
    let offscreen_clipped = if window_exists && !is_minimized {
        unsafe { visible_window_rect(hwnd) }.is_some_and(|rect| {
            crate::input_policy_chips::compute_clamped_window_origin(
                rect.left as f64,
                rect.top as f64,
                (rect.right - rect.left) as f64,
                (rect.bottom - rect.top) as f64,
                &work_areas,
            )
            .is_some()
        })
    } else {
        false
    };
    let action = window_readiness_chips()
        .run(
            &DEFAULT_WINDOW_READINESS_COLD_POLICY,
            WindowReadinessFacts {
                window_exists,
                is_minimized,
                allow_restore: true,
                offscreen_clipped,
            },
        )
        .ok()?;
    match action {
        WindowReadinessAction::RejectClosed | WindowReadinessAction::AliveMinimized => None,
        WindowReadinessAction::RestoreNoActivateAndClamp => {
            unsafe {
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                for _ in 0..10 {
                    std::thread::sleep(std::time::Duration::from_millis(25));
                    if IsIconic(hwnd) == 0 {
                        break;
                    }
                }
                if IsIconic(hwnd) != 0 {
                    let prev_fg = GetForegroundWindow();
                    ShowWindow(hwnd, SW_RESTORE);
                    for _ in 0..10 {
                        std::thread::sleep(std::time::Duration::from_millis(25));
                        if IsIconic(hwnd) == 0 {
                            break;
                        }
                    }
                    if prev_fg != 0 && prev_fg != hwnd && GetForegroundWindow() == hwnd {
                        let _ = SetForegroundWindow(prev_fg);
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
            clamp_hwnd_onscreen_no_activate(hwnd, &work_areas);
            get_window_bounds(window_id)
        }
        WindowReadinessAction::ClampOnscreenNoActivate => {
            clamp_hwnd_onscreen_no_activate(hwnd, &work_areas);
            get_window_bounds(window_id)
        }
        WindowReadinessAction::Ready => get_window_bounds(window_id),
    }
}

struct VisibleWindowsCtx {
    self_pid: u32,
    min_size: i32,
    windows: Vec<(i32, u32)>,
}

extern "system" fn enum_visible_windows_cb(hwnd: isize, lparam: isize) -> i32 {
    unsafe {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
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
        if GetWindowTextLengthW(hwnd) <= 0 {
            return 1;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let ctx = &mut *(lparam as *mut VisibleWindowsCtx);
        if pid == 0 || pid == ctx.self_pid {
            return 1;
        }
        let Some(rect) = visible_window_rect(hwnd) else {
            return 1;
        };
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w < ctx.min_size || h < ctx.min_size {
            return 1;
        }
        if let Ok(wid) = u32::try_from(hwnd) {
            ctx.windows.push((pid as i32, wid));
        }
        1
    }
}

pub fn list_visible_app_windows(min_size: f64) -> Result<Vec<(i32, u32)>, &'static str> {
    let mut ctx = VisibleWindowsCtx {
        self_pid: std::process::id(),
        min_size: min_size.round().max(64.0) as i32,
        windows: Vec::new(),
    };
    unsafe {
        EnumWindows(enum_visible_windows_cb, &mut ctx as *mut VisibleWindowsCtx as isize);
    }
    Ok(ctx.windows)
}

pub fn main_display_bounds() -> Option<(f64, f64, f64, f64)> {
    let mut work = Rect::default();
    if unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut work, 0) != 0 } {
        let w = work.right - work.left;
        let h = work.bottom - work.top;
        if w >= 320 && h >= 240 {
            return Some((work.left as f64, work.top as f64, w as f64, h as f64));
        }
    }
    let w = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let h = unsafe { GetSystemMetrics(SM_CYSCREEN) };
    (w >= 320 && h >= 240).then_some((0.0, 0.0, w as f64, h as f64))
}

pub fn close_app_window(pid: i32, window_id: u32) -> Result<Option<bool>, &'static str> {
    if pid <= 0 || window_id == 0 {
        return Err("Invalid window identity");
    }
    let hwnd = window_id as isize;
    if unsafe { IsWindow(hwnd) == 0 } {
        return Ok(Some(true));
    }
    let mut owner_pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut owner_pid) };
    if owner_pid != pid as u32 {
        return Err("Window process mismatch");
    }
    if unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) == 0 } {
        return Err("Failed to post WM_CLOSE");
    }
    for _ in 0..8 {
        std::thread::sleep(std::time::Duration::from_millis(50));
        if unsafe { IsWindow(hwnd) == 0 } {
            return Ok(Some(true));
        }
    }
    Ok(Some(unsafe { IsWindow(hwnd) == 0 }))
}
