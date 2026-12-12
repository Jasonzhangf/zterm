use std::sync::mpsc;
use zterm_protocol::RemoteWindowInputEvent;

pub enum InputCommand {
    Inject { event: RemoteWindowInputEvent },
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

const KEYEVENTF_KEYUP: u32 = 0x0002;
const KEYEVENTF_UNICODE: u32 = 0x0004;

const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;

const SW_RESTORE: i32 = 9;
const SWP_NOMOVE: u32 = 0x0002;
const SWP_NOZORDER: u32 = 0x0004;
const WM_CLOSE: u32 = 0x0010;

#[link(name = "user32")]
extern "system" {
    fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
    fn GetSystemMetrics(index: i32) -> i32;
    fn GetWindowRect(hwnd: isize, rect: *mut Rect) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
    fn EnumWindows(cb: extern "system" fn(isize, isize) -> i32, lparam: isize) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
    fn SetForegroundWindow(hwnd: isize) -> i32;
    fn SetWindowPos(hwnd: isize, after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
}

fn send_inputs(inputs: &[Input]) {
    if inputs.is_empty() {
        return;
    }
    unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<Input>() as i32,
        );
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
    let mut rect = Rect::default();
    if unsafe { IsWindow(hwnd) != 0 && GetWindowRect(hwnd, &mut rect) != 0 } {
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

pub fn remember_clicked_input_box(_pid: i32, _window_id: u32, _screen_x: f64, _screen_y: f64) -> bool {
    false
}

pub fn ensure_text_input_focused(pid: i32, window_id: u32) -> bool {
    focus_specific_window(pid, window_id)
}

pub fn focus_specific_window(pid: i32, window_id: u32) -> bool {
    if window_id > 0 {
        let hwnd = window_id as isize;
        if unsafe { IsWindow(hwnd) != 0 } {
            unsafe {
                ShowWindow(hwnd, SW_RESTORE);
                SetForegroundWindow(hwnd);
            }
            return true;
        }
    }
    focus_app_window(pid)
}

pub fn focus_app_window(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    if let Some(hwnd) = find_main_window_for_pid(pid as u32) {
        unsafe {
            SetForegroundWindow(hwnd);
        }
        return true;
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

fn dom_code_to_vk(code: &str, key: &str) -> Option<u16> {
    if code.starts_with("Key") && code.len() == 4 {
        let c = code.as_bytes()[3];
        if c.is_ascii_uppercase() {
            return Some(c as u16);
        }
    }
    if code.starts_with("Digit") && code.len() == 6 {
        let c = code.as_bytes()[5];
        if c.is_ascii_digit() {
            return Some(c as u16);
        }
    }
    match code {
        "Enter" | "NumpadEnter" => Some(0x0D),
        "Tab" => Some(0x09),
        "Space" => Some(0x20),
        "Backspace" => Some(0x08),
        "Delete" => Some(0x2E),
        "Escape" => Some(0x1B),
        "ArrowLeft" => Some(0x25),
        "ArrowUp" => Some(0x26),
        "ArrowRight" => Some(0x27),
        "ArrowDown" => Some(0x28),
        "Home" => Some(0x24),
        "End" => Some(0x23),
        "PageUp" => Some(0x21),
        "PageDown" => Some(0x22),
        "ShiftLeft" | "ShiftRight" => Some(0x10),
        "ControlLeft" | "ControlRight" => Some(0x11),
        "AltLeft" | "AltRight" => Some(0x12),
        "MetaLeft" | "MetaRight" => Some(0x5B),
        _ => match key {
            "Enter" => Some(0x0D),
            "Tab" => Some(0x09),
            "Backspace" => Some(0x08),
            "Delete" => Some(0x2E),
            "Escape" => Some(0x1B),
            "ArrowLeft" => Some(0x25),
            "ArrowUp" => Some(0x26),
            "ArrowRight" => Some(0x27),
            "ArrowDown" => Some(0x28),
            _ => None,
        },
    }
}

fn run_input_loop(rx: mpsc::Receiver<InputCommand>) {
    while let Ok(cmd) = rx.recv() {
        match cmd {
            InputCommand::Shutdown => break,
            InputCommand::ReleaseAll => {
                send_inputs(&[
                    key_input(0x10, 0, KEYEVENTF_KEYUP),
                    key_input(0x11, 0, KEYEVENTF_KEYUP),
                    key_input(0x12, 0, KEYEVENTF_KEYUP),
                    key_input(0x5B, 0, KEYEVENTF_KEYUP),
                ]);
            }
            InputCommand::Inject { event } => inject_event(event),
        }
    }
}

fn inject_event(event: RemoteWindowInputEvent) {
    match event {
        RemoteWindowInputEvent::Pointer { phase, x, y, button, .. } => {
            let (ax, ay) = to_abs_virtual(x, y);
            let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            let btn = button.as_str();
            match phase.as_str() {
                "move" => send_inputs(&[mouse_input(ax, ay, 0, move_flags)]),
                "down" => {
                    let df = match btn {
                        "right" => MOUSEEVENTF_RIGHTDOWN,
                        "middle" => MOUSEEVENTF_MIDDLEDOWN,
                        _ => MOUSEEVENTF_LEFTDOWN,
                    };
                    send_inputs(&[mouse_input(ax, ay, 0, move_flags | df)]);
                }
                "up" => {
                    let uf = match btn {
                        "right" => MOUSEEVENTF_RIGHTUP,
                        "middle" => MOUSEEVENTF_MIDDLEUP,
                        _ => MOUSEEVENTF_LEFTUP,
                    };
                    send_inputs(&[mouse_input(ax, ay, 0, move_flags | uf)]);
                }
                _ => {}
            }
        }
        RemoteWindowInputEvent::Click { x, y, button, click_count, .. } => {
            let (ax, ay) = to_abs_virtual(x, y);
            let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            let (df, uf) = match button.as_str() {
                "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            };
            let count = click_count.unwrap_or(1).clamp(1, 3);
            let mut batch = Vec::with_capacity((count as usize) * 2);
            for _ in 0..count {
                batch.push(mouse_input(ax, ay, 0, move_flags | df));
                batch.push(mouse_input(ax, ay, 0, move_flags | uf));
            }
            send_inputs(&batch);
        }
        RemoteWindowInputEvent::Scroll { x, y, delta_x, delta_y, .. } => {
            let (ax, ay) = to_abs_virtual(x, y);
            let move_flags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
            let mut batch = vec![mouse_input(ax, ay, 0, move_flags)];
            if delta_y.abs() > 0.01 {
                let wheel = ((-delta_y).round() as i32).clamp(-1200, 1200) as u32;
                batch.push(mouse_input(0, 0, wheel, MOUSEEVENTF_WHEEL));
            }
            if delta_x.abs() > 0.01 {
                let hwheel = (delta_x.round() as i32).clamp(-1200, 1200) as u32;
                batch.push(mouse_input(0, 0, hwheel, MOUSEEVENTF_HWHEEL));
            }
            send_inputs(&batch);
        }
        RemoteWindowInputEvent::Key { phase, key, code, text, shift_key, alt_key, ctrl_key, meta_key, .. } => {
            let is_down = phase != "up";
            let has_mod = ctrl_key.unwrap_or(false) || alt_key.unwrap_or(false) || meta_key.unwrap_or(false);
            if !has_mod {
                if let Some(txt) = text.as_deref().filter(|s| !s.is_empty()) {
                    if is_down {
                        let mut batch = Vec::new();
                        for u in txt.encode_utf16() {
                            batch.push(key_input(0, u, KEYEVENTF_UNICODE));
                            batch.push(key_input(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                        }
                        send_inputs(&batch);
                    }
                    return;
                }
            }
            if let Some(vk) = dom_code_to_vk(&code, &key) {
                let mut batch = Vec::new();
                if is_down {
                    if ctrl_key.unwrap_or(false) { batch.push(key_input(0x11, 0, 0)); }
                    if alt_key.unwrap_or(false) { batch.push(key_input(0x12, 0, 0)); }
                    if meta_key.unwrap_or(false) { batch.push(key_input(0x5B, 0, 0)); }
                    if shift_key.unwrap_or(false) { batch.push(key_input(0x10, 0, 0)); }
                    batch.push(key_input(vk, 0, 0));
                    if has_mod {
                        batch.push(key_input(vk, 0, KEYEVENTF_KEYUP));
                        if shift_key.unwrap_or(false) { batch.push(key_input(0x10, 0, KEYEVENTF_KEYUP)); }
                        if meta_key.unwrap_or(false) { batch.push(key_input(0x5B, 0, KEYEVENTF_KEYUP)); }
                        if alt_key.unwrap_or(false) { batch.push(key_input(0x12, 0, KEYEVENTF_KEYUP)); }
                        if ctrl_key.unwrap_or(false) { batch.push(key_input(0x11, 0, KEYEVENTF_KEYUP)); }
                    }
                } else if !has_mod {
                    batch.push(key_input(vk, 0, KEYEVENTF_KEYUP));
                }
                send_inputs(&batch);
            }
        }
        RemoteWindowInputEvent::Focus | RemoteWindowInputEvent::WindowResize { .. } => {}
    }
}

pub fn main_display_bounds() -> Option<(f64, f64, f64, f64)> {
    None
}
