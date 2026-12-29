use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod windows_ime_table;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_keyboard_table;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_key_injection_policy;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_key_planner_policy;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_key_planner;
pub mod input_policy;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_gamepad;
pub mod input_policy_chips;

pub use windows_gamepad::is_virtual_gamepad_available;

static REMEMBERED_INPUT_BOX: OnceLock<Mutex<HashMap<(i32, u32), (f64, f64)>>> = OnceLock::new();
static LAST_CLICKED_WINDOW_POINT: OnceLock<Mutex<HashMap<(i32, u32), (f64, f64)>>> = OnceLock::new();

pub use crate::input_policy::{
    decide_input_box_focus_action, decide_remembered_input_point_choice,
    score_editable_candidate_in_window, InputBoxFocusAction, RememberedInputPointChoice,
};

/// EventSourceUserData tag stamped onto every synthetic CGEvent posted by ZTerm
/// so the local CGEventTap human-activity monitor never confuses Agent input
/// with genuine physical mouse or keyboard activity.
pub const ZTERM_INJECTED_EVENT_TAG: i64 = 0x5A54_524D_4355_0001;

#[derive(Debug, Clone)]
pub struct UiTreeNode {
    pub r#ref: String,
    pub role: String,
    pub subrole: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub value: Option<String>,
    pub enabled: bool,
    pub focused: bool,
    pub actions: Vec<String>,
    pub bounds: Option<[f64; 4]>,
}

#[derive(Debug, Clone)]
pub struct UiTreeSnapshot {
    pub snapshot_rev: u64,
    pub pid: i32,
    pub window_id: u32,
    pub owner_name: Option<String>,
    pub window_title: Option<String>,
    pub window_bounds: Option<[f64; 4]>,
    pub nodes: Vec<UiTreeNode>,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub struct AxActionResult {
    pub ok: bool,
    pub applied_action: String,
    pub fallback_used: bool,
    pub bounds: Option<[f64; 4]>,
    pub error: Option<String>,
}

fn remembered_input_map() -> &'static Mutex<HashMap<(i32, u32), (f64, f64)>> {
    REMEMBERED_INPUT_BOX.get_or_init(|| Mutex::new(HashMap::new()))
}

fn last_clicked_window_map() -> &'static Mutex<HashMap<(i32, u32), (f64, f64)>> {
    LAST_CLICKED_WINDOW_POINT.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn store_remembered_input_point(
    pid: i32,
    window_id: u32,
    sx: f64,
    sy: f64,
    bounds: Option<(f64, f64, f64, f64)>,
) {
    if pid <= 0 || window_id == 0 {
        return;
    }
    if let Some((wx, wy, ww, wh)) = bounds {
        if ww > 10.0 && wh > 10.0 {
            let nx = ((sx - wx) / ww).clamp(0.02, 0.98);
            let ny = ((sy - wy) / wh).clamp(0.02, 0.98);
            if let Ok(mut guard) = remembered_input_map().lock() {
                guard.insert((pid, window_id), (nx, ny));
            }
        }
    }
}

pub(crate) fn store_last_window_click_point(
    pid: i32,
    window_id: u32,
    sx: f64,
    sy: f64,
    bounds: Option<(f64, f64, f64, f64)>,
) {
    if pid <= 0 || window_id == 0 {
        return;
    }
    if let Some((wx, wy, ww, wh)) = bounds {
        if ww > 10.0 && wh > 10.0 && sx >= wx && sx <= wx + ww && sy >= wy && sy <= wy + wh {
            let nx = ((sx - wx) / ww).clamp(0.02, 0.98);
            let ny = ((sy - wy) / wh).clamp(0.02, 0.98);
            if let Ok(mut guard) = last_clicked_window_map().lock() {
                guard.insert((pid, window_id), (nx, ny));
            }
        }
    }
}

pub(crate) fn resolve_verified_remembered_input_point(
    pid: i32,
    window_id: u32,
    bounds: Option<(f64, f64, f64, f64)>,
) -> Option<(f64, f64)> {
    let valid_pid = pid > 0 && window_id != 0;
    let (wx, wy, ww, wh) = valid_pid
        .then_some(bounds)
        .flatten()
        .filter(|&(_, _, ww, wh)| ww > 10.0 && wh > 10.0)?;
    let (nx, ny) = remembered_input_map()
        .lock()
        .ok()
        .and_then(|g| g.get(&(pid, window_id)).copied())?;
    Some((wx + nx * ww, wy + ny * wh))
}

pub(crate) fn resolve_last_window_click_point(
    pid: i32,
    window_id: u32,
    bounds: Option<(f64, f64, f64, f64)>,
) -> Option<(f64, f64)> {
    let valid_pid = pid > 0 && window_id != 0;
    let (wx, wy, ww, wh) = valid_pid
        .then_some(bounds)
        .flatten()
        .filter(|&(_, _, ww, wh)| ww > 10.0 && wh > 10.0)?;
    let (nx, ny) = last_clicked_window_map()
        .lock()
        .ok()
        .and_then(|g| g.get(&(pid, window_id)).copied())?;
    Some((wx + nx * ww, wy + ny * wh))
}

pub(crate) fn resolve_remembered_input_point(
    pid: i32,
    window_id: u32,
    bounds: Option<(f64, f64, f64, f64)>,
) -> Option<(f64, f64)> {
    if pid <= 0 || window_id == 0 {
        return None;
    }
    let (wx, wy, ww, wh) = bounds.filter(|&(_, _, ww, wh)| ww > 10.0 && wh > 10.0)?;
    let verified = remembered_input_map()
        .lock()
        .ok()
        .and_then(|g| g.get(&(pid, window_id)).copied());
    let last_click = last_clicked_window_map()
        .lock()
        .ok()
        .and_then(|g| g.get(&(pid, window_id)).copied());
    let (nx, ny) = match decide_remembered_input_point_choice(verified.is_some(), last_click.is_some()) {
        RememberedInputPointChoice::UseVerifiedEditable => verified?,
        RememberedInputPointChoice::UseLastWindowClick => last_click?,
        RememberedInputPointChoice::None => return None,
    };
    Some((wx + nx * ww, wy + ny * wh))
}

#[cfg(test)]
mod remembered_input_tests {
    use super::*;

    #[test]
    fn stores_and_resolves_remembered_input_point_across_window_move() {
        let pid = 999_001;
        let wid = 888_001;
        store_remembered_input_point(pid, wid, 350.0, 500.0, Some((100.0, 100.0, 500.0, 500.0)));
        let resolved = resolve_remembered_input_point(pid, wid, Some((200.0, 300.0, 500.0, 500.0)));
        assert_eq!(resolved, Some((450.0, 700.0)));
    }

    #[test]
    fn remembered_input_point_table_prefers_verified_falls_back_to_last_click_and_rejects_oob() {
        let bounds = Some((100.0, 200.0, 500.0, 400.0));
        let pid = 999_002;
        let wid = 888_002;
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), None);

        // Out-of-bounds click is rejected.
        store_last_window_click_point(pid, wid, 50.0, 50.0, bounds);
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), None);

        // In-bounds Qt/Weixin click acts as fallback when UIA returned false.
        store_last_window_click_point(pid, wid, 350.0, 500.0, bounds);
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), Some((350.0, 500.0)));

        // Verified editable point takes priority over last window click.
        store_remembered_input_point(pid, wid, 200.0, 300.0, bounds);
        assert_eq!(resolve_remembered_input_point(pid, wid, bounds), Some((200.0, 300.0)));

        assert_eq!(
            decide_remembered_input_point_choice(true, true),
            RememberedInputPointChoice::UseVerifiedEditable
        );
        assert_eq!(
            decide_remembered_input_point_choice(false, true),
            RememberedInputPointChoice::UseLastWindowClick
        );
        assert_eq!(
            decide_remembered_input_point_choice(false, false),
            RememberedInputPointChoice::None
        );
    }
}

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{
    close_app_window, dom_code_to_macos_keycode, ensure_editable_input_box_focused,
    ensure_text_input_focused, ensure_window_capturable, focus_app_window,
    focus_remembered_input_box, focus_specific_window, frontmost_app_pid,
    frontmost_focused_window, get_window_bounds, get_window_owner_name, inject_direct_cu_input,
    is_hardware_keycode_vm_process_path, is_pid_hardware_keycode_vm, is_window_alive,
    is_window_already_focused, list_visible_app_windows, main_display_bounds, perform_ax_action,
    process_path_for_pid, remember_clicked_input_box, resize_app_window,
    maximize_window_on_bounds, set_window_bounds,
    set_window_bounds_for_window, set_window_minimized, snapshot_ui_tree, window_at_point,
    InputCommand, InputExecutor,
};

#[cfg(not(target_os = "macos"))]
pub fn snapshot_ui_tree(
    _pid: Option<i32>,
    _window_id: Option<u32>,
    _max_depth: usize,
    _max_nodes: usize,
) -> Result<UiTreeSnapshot, String> {
    Err("macos_only".to_string())
}

#[cfg(not(target_os = "macos"))]
pub fn perform_ax_action(
    _snapshot_rev: u64,
    _ref_id: &str,
    _action: &str,
    _value: Option<&str>,
) -> Result<AxActionResult, String> {
    Err("macos_only".to_string())
}

#[cfg(not(target_os = "macos"))]
pub fn inject_direct_cu_input(
    _event: &zterm_protocol::RemoteWindowInputEvent,
    _screen_x: Option<f64>,
    _screen_y: Option<f64>,
) -> Result<(), String> {
    Err("macos_only".to_string())
}

#[cfg(not(target_os = "macos"))]
pub fn frontmost_app_pid() -> Option<i32> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn frontmost_focused_window() -> Option<(i32, u32)> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn window_at_point(_screen_x: f64, _screen_y: f64) -> Option<(i32, u32)> {
    None
}

#[cfg(not(target_os = "macos"))]
pub fn is_pid_hardware_keycode_vm(_pid: i32) -> bool {
    false
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn is_window_already_focused(_pid: i32, _window_id: u32) -> bool {
    false
}

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::{
    ensure_editable_input_box_focused, ensure_text_input_focused, ensure_window_capturable,
    focus_app_window, focus_remembered_input_box, focus_specific_window, get_window_bounds,
    is_window_alive, main_display_bounds, maximize_window_on_bounds, remember_clicked_input_box, resize_app_window,
    set_active_x11_display, set_window_bounds, set_window_bounds_for_window, set_window_minimized,
    InputCommand, InputExecutor,
};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::{
    close_app_window, ensure_editable_input_box_focused, ensure_text_input_focused,
    ensure_window_capturable, focus_app_window, focus_remembered_input_box, focus_specific_window,
    frontmost_focused_window, get_window_bounds, is_window_alive, is_window_already_focused,
    is_window_minimized, list_visible_app_windows, main_display_bounds, maximize_window_on_bounds, remember_clicked_input_box,
    resize_app_window, set_window_bounds, set_window_bounds_for_window, set_window_minimized,
    InputCommand, InputExecutor,
};
