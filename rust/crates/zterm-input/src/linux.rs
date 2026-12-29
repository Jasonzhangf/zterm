use std::path::PathBuf;
use std::process::Command;
use std::sync::{mpsc, Mutex, OnceLock};
use pipeline_runtime::operators::lut;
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
            .name("zterm-input-linux".to_string())
            .spawn(move || run_input_loop(rx))
            .expect("failed to spawn zterm-input thread");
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

static ACTIVE_X11_DISPLAY_OVERRIDE: OnceLock<Mutex<Option<String>>> = OnceLock::new();

pub fn set_active_x11_display(display: Option<String>) {
    let lock = ACTIVE_X11_DISPLAY_OVERRIDE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = display.map(|d| d.trim().to_string()).filter(|d| !d.is_empty());
    }
}

fn is_x11_socket_live(num: u32) -> bool {
    let sock = format!("/tmp/.X11-unix/X{num}");
    std::os::unix::net::UnixStream::connect(std::path::Path::new(&sock)).is_ok()
}

fn discover_live_x11_display() -> String {
    if let Some(lock) = ACTIVE_X11_DISPLAY_OVERRIDE.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(ref disp) = *guard {
                if let Some(num) = disp.strip_prefix(':').and_then(|s| s.split('.').next()).and_then(|s| s.parse::<u32>().ok()) {
                    if is_x11_socket_live(num) {
                        return disp.clone();
                    }
                }
            }
        }
    }
    if let Ok(disp) = std::env::var("DISPLAY") {
        let trimmed = disp.trim();
        if !trimmed.is_empty() {
            if let Some(num_str) = trimmed.strip_prefix(':').and_then(|s| s.split('.').next()) {
                if let Ok(num) = num_str.parse::<u32>() {
                    if is_x11_socket_live(num) {
                        return trimmed.to_string();
                    }
                }
            } else {
                return trimmed.to_string();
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
    if let Some(n) = nums.first() {
        return format!(":{n}");
    }
    ":99".to_string()
}

fn discover_xauthority() -> Option<String> {
    if let Ok(val) = std::env::var("XAUTHORITY") {
        let trimmed = val.trim();
        if !trimmed.is_empty() && std::path::Path::new(trimmed).exists() {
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

fn xdotool(args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("xdotool");
    cmd.env("DISPLAY", discover_live_x11_display());
    if let Some(auth) = discover_xauthority() {
        cmd.env("XAUTHORITY", auth);
    }
    let out = cmd.args(args).output().ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        None
    }
}

pub fn get_window_bounds(window_id: u32) -> Option<(f64, f64, f64, f64)> {
    if window_id == 0 {
        return None;
    }
    let wid = window_id.to_string();
    let out = xdotool(&["getwindowgeometry", "--shell", &wid])?;
    let mut x = 0.0_f64;
    let mut y = 0.0_f64;
    let mut w = 0.0_f64;
    let mut h = 0.0_f64;
    for line in out.lines() {
        if let Some((k, v)) = line.split_once('=') {
            match k {
                "X" => x = v.trim().parse().unwrap_or(0.0),
                "Y" => y = v.trim().parse().unwrap_or(0.0),
                "WIDTH" => w = v.trim().parse().unwrap_or(0.0),
                "HEIGHT" => h = v.trim().parse().unwrap_or(0.0),
                _ => {}
            }
        }
    }
    (w >= 10.0 && h >= 10.0).then_some((x, y, w, h))
}

pub fn is_window_alive(window_id: u32) -> bool {
    get_window_bounds(window_id).is_some()
}

pub fn ensure_window_capturable(_pid: i32, window_id: u32) -> Option<(f64, f64, f64, f64)> {
    get_window_bounds(window_id)
}

pub fn remember_clicked_input_box(_pid: i32, _window_id: u32, _screen_x: f64, _screen_y: f64) -> bool {
    false
}

pub fn ensure_editable_input_box_focused(_pid: i32, _window_id: u32, _allow_ax_discovery: bool) -> bool {
    false
}

pub fn focus_remembered_input_box(_pid: i32, _window_id: u32) -> bool {
    false
}

pub fn ensure_text_input_focused(pid: i32, window_id: u32) -> bool {
    focus_specific_window(pid, window_id)
}

pub fn focus_specific_window(pid: i32, window_id: u32) -> bool {
    if window_id > 0 {
        let wid_str = window_id.to_string();
        if xdotool(&["windowactivate", &wid_str]).is_some() {
            return true;
        }
    }
    focus_app_window(pid)
}

pub fn focus_app_window(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    let pid_str = pid.to_string();
    xdotool(&["search", "--pid", &pid_str, "windowactivate"]).is_some()
}

pub fn set_window_bounds_for_window(
    pid: i32,
    window_id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return false;
    }
    if window_id == 0 {
        return set_window_bounds(pid, x, y, width, height);
    }
    let wid = window_id.to_string();
    let xi = (x.round() as i32).max(0).to_string();
    let yi = (y.round() as i32).max(0).to_string();
    let w = (width.round() as i32).max(120).to_string();
    let h = (height.round() as i32).max(120).to_string();
    xdotool(&["windowmove", &wid, &xi, &yi, "windowsize", &wid, &w, &h, "windowfocus", &wid]).is_some()
}

pub fn maximize_window_on_bounds(
    pid: i32,
    window_id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    set_window_bounds_for_window(pid, window_id, x, y, width, height)
}

pub fn set_window_minimized(pid: i32, window_id: u32, minimized: bool) -> bool {
    let target_wid = if window_id > 0 {
        Some(window_id.to_string())
    } else if pid > 0 {
        let pid_str = pid.to_string();
        xdotool(&["search", "--pid", &pid_str])
            .and_then(|out| out.lines().map(str::trim).find(|l| !l.is_empty()).map(str::to_string))
    } else {
        None
    };
    let Some(wid) = target_wid else {
        return false;
    };
    if minimized {
        xdotool(&["windowminimize", &wid]).is_some()
    } else {
        xdotool(&["windowmap", &wid, "windowactivate", &wid]).is_some()
    }
}

pub fn set_window_bounds(pid: i32, x: f64, y: f64, width: f64, height: f64) -> bool {
    if pid <= 0 || !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return false;
    }
    let xi = (x.round() as i32).max(0).to_string();
    let yi = (y.round() as i32).max(0).to_string();
    let w = (width.round() as i32).max(120).to_string();
    let h = (height.round() as i32).max(120).to_string();
    let pid_str = pid.to_string();
    let Some(wids) = xdotool(&["search", "--onlyvisible", "--pid", &pid_str]) else {
        return false;
    };
    let Some(wid) = wids.lines().map(str::trim).find(|l| !l.is_empty()) else {
        return false;
    };
    xdotool(&["windowmove", wid, &xi, &yi, "windowsize", wid, &w, &h, "windowfocus", wid]).is_some()
}

pub fn resize_app_window(pid: i32, width: f64, height: f64) -> bool {
    if pid <= 0 || !width.is_finite() || !height.is_finite() {
        return false;
    }
    let w = (width.round() as i32).max(120);
    let h = (height.round() as i32).max(120);
    let pid_str = pid.to_string();
    let Some(wids) = xdotool(&["search", "--onlyvisible", "--pid", &pid_str]) else {
        return false;
    };
    let Some(wid) = wids.lines().map(str::trim).find(|l| !l.is_empty()) else {
        return false;
    };
    let w_str = w.to_string();
    let h_str = h.to_string();
    xdotool(&["windowmove", wid, "0", "0", "windowsize", wid, &w_str, &h_str, "windowfocus", wid]).is_some()
}

fn button_num(button: &str) -> &'static str {
    match button {
        "right" => "3",
        "middle" => "2",
        _ => "1",
    }
}

const LINUX_KEY_NAME_TABLE: &[(&str, &str)] = &[
    ("Enter", "Return"),
    ("Backspace", "BackSpace"),
    ("Escape", "Escape"),
    ("Tab", "Tab"),
    ("Delete", "Delete"),
    ("Home", "Home"),
    ("End", "End"),
    ("PageUp", "Page_Up"),
    ("PageDown", "Page_Down"),
    ("Insert", "Insert"),
    ("ArrowUp", "Up"),
    ("ArrowDown", "Down"),
    ("ArrowLeft", "Left"),
    ("ArrowRight", "Right"),
    (" ", "space"),
    ("Control", "Control_L"),
    ("Alt", "Alt_L"),
    ("Shift", "Shift_L"),
    ("Meta", "Super_L"),
    ("CapsLock", "Caps_Lock"),
    ("F1", "F1"),
    ("F2", "F2"),
    ("F3", "F3"),
    ("F4", "F4"),
    ("F5", "F5"),
    ("F6", "F6"),
    ("F7", "F7"),
    ("F8", "F8"),
    ("F9", "F9"),
    ("F10", "F10"),
    ("F11", "F11"),
    ("F12", "F12"),
];

fn xdotool_key_name(key: &str, code: &str) -> String {
    if let Some(xname) = lut::lookup_value(LINUX_KEY_NAME_TABLE, &key)
        .ok()
        .flatten()
    {
        return xname.to_string();
    }
    if !key.is_empty() && key.chars().count() == 1 {
        return key.to_string();
    }
    if let Some(ch) = code.strip_prefix("Key") {
        if ch.len() == 1 {
            return ch.to_lowercase();
        }
    }
    if let Some(digit) = code.strip_prefix("Digit") {
        if digit.len() == 1 {
            return digit.to_string();
        }
    }
    key.to_string()
}

fn run_input_loop(rx: mpsc::Receiver<InputCommand>) {
    let mut pending: Option<InputCommand> = None;
    loop {
        let cmd = match pending.take() {
            Some(c) => c,
            None => match rx.recv() {
                Ok(c) => c,
                Err(_) => break,
            },
        };
        let mut cmd = cmd;
        if matches!(
            &cmd,
            InputCommand::Inject {
                event: RemoteWindowInputEvent::Pointer { phase, .. }
            } if phase == "move"
        ) {
            while let Ok(next) = rx.try_recv() {
                if matches!(
                    &next,
                    InputCommand::Inject {
                        event: RemoteWindowInputEvent::Pointer { phase, .. }
                    } if phase == "move"
                ) {
                    cmd = next;
                } else {
                    pending = Some(next);
                    break;
                }
            }
        }
        match cmd {
            InputCommand::Shutdown => break,
            InputCommand::ReleaseAll => {
                let _ = xdotool(&["keyup", "Shift_L", "Control_L", "Alt_L", "Super_L"]);
            }
            InputCommand::InjectOrdered { event, done } => {
                inject_linux_event(event);
                done();
            }
            InputCommand::Inject { event } => inject_linux_event(event),
        }
    }
}

fn inject_linux_event(event: RemoteWindowInputEvent) {
    match event {
        RemoteWindowInputEvent::Focus => {}
        RemoteWindowInputEvent::Pointer { phase, button, x, y, .. } => {
            let xs = format!("{}", x.round() as i32);
            let ys = format!("{}", y.round() as i32);
            let btn = button_num(&button);
            if phase == "down" {
                let _ = xdotool(&["mousemove", &xs, &ys, "mousedown", btn]);
            } else if phase == "up" {
                let _ = xdotool(&["mousemove", &xs, &ys, "mouseup", btn]);
            } else {
                let _ = xdotool(&["mousemove", &xs, &ys]);
            }
        }
        RemoteWindowInputEvent::Click { button, x, y, click_count, .. } => {
            let xs = format!("{}", x.round() as i32);
            let ys = format!("{}", y.round() as i32);
            let btn = button_num(&button);
            let count = click_count.unwrap_or(1).max(1).to_string();
            let _ = xdotool(&["mousemove", &xs, &ys, "click", "--repeat", &count, btn]);
        }
        RemoteWindowInputEvent::Scroll { delta_x, delta_y, x, y, .. } => {
            let xs = format!("{}", x.round() as i32);
            let ys = format!("{}", y.round() as i32);
            if delta_y.abs() > 0.1 {
                let btn = if delta_y > 0.0 { "5" } else { "4" };
                let steps = ((delta_y.abs() / 40.0).ceil() as usize).clamp(1, 6).to_string();
                let _ = xdotool(&["mousemove", &xs, &ys, "click", "--repeat", &steps, btn]);
            }
            if delta_x.abs() > 0.1 {
                let btn = if delta_x > 0.0 { "7" } else { "6" };
                let steps = ((delta_x.abs() / 40.0).ceil() as usize).clamp(1, 6).to_string();
                let _ = xdotool(&["mousemove", &xs, &ys, "click", "--repeat", &steps, btn]);
            }
        }
        RemoteWindowInputEvent::Key { phase, key, code, text, shift_key, alt_key, ctrl_key, meta_key, .. } => {
            if phase == "down" {
                if let Some(txt) = text.filter(|t| !t.is_empty() && !ctrl_key.unwrap_or(false) && !meta_key.unwrap_or(false) && !alt_key.unwrap_or(false)) {
                    let _ = xdotool(&["type", "--clearmodifiers", "--delay", "0", &txt]);
                } else {
                    let mut combo: Vec<String> = Vec::new();
                    if ctrl_key.unwrap_or(false) { combo.push("ctrl".to_string()); }
                    if alt_key.unwrap_or(false) { combo.push("alt".to_string()); }
                    if shift_key.unwrap_or(false) { combo.push("shift".to_string()); }
                    if meta_key.unwrap_or(false) { combo.push("super".to_string()); }
                    combo.push(xdotool_key_name(&key, &code));
                    let joined = combo.join("+");
                    let _ = xdotool(&["key", "--clearmodifiers", &joined]);
                }
            }
        }
        RemoteWindowInputEvent::WindowResize { .. }
        | RemoteWindowInputEvent::Gamepad { .. }
        | RemoteWindowInputEvent::AndroidAction { .. } => {}
    }
}

pub fn main_display_bounds() -> Option<(f64, f64, f64, f64)> {
    let out = xdotool(&["getdisplaygeometry"])?;
    let mut parts = out.split_whitespace();
    let w: f64 = parts.next()?.parse().ok()?;
    let h: f64 = parts.next()?.parse().ok()?;
    (w >= 320.0 && h >= 240.0).then_some((0.0, 0.0, w, h))
}
