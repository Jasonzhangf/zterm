use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod windows_ime_table;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_keyboard_table;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_gamepad;
pub mod input_policy_chips;

pub use windows_gamepad::is_virtual_gamepad_available;

static REMEMBERED_INPUT_BOX: OnceLock<Mutex<HashMap<(i32, u32), (f64, f64)>>> = OnceLock::new();
static LAST_CLICKED_WINDOW_POINT: OnceLock<Mutex<HashMap<(i32, u32), (f64, f64)>>> = OnceLock::new();

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RememberedInputPointChoice {
    UseVerifiedEditable,
    UseLastWindowClick,
    None,
}

// @table:decisions object=WindowFocus module=zterm_input
pub const REMEMBERED_INPUT_POINT_RULES: &[(bool, Option<bool>, RememberedInputPointChoice)] = &[
    (true, None, RememberedInputPointChoice::UseVerifiedEditable),
    (false, Some(true), RememberedInputPointChoice::UseLastWindowClick),
    (false, Some(false), RememberedInputPointChoice::None),
];

pub fn decide_remembered_input_point_choice(
    has_verified_editable: bool,
    has_last_window_click: bool,
) -> RememberedInputPointChoice {
    appsdk_table_engine::decide(
        REMEMBERED_INPUT_POINT_RULES,
        appsdk_table_engine::Mode::Unique,
        |row| row.0 == has_verified_editable && row.1.is_none_or(|v| v == has_last_window_click),
        |row| Ok(row.2),
    )
    .expect("complete disjoint WindowFocus remembered input point rules")[0]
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
    close_app_window, dom_code_to_macos_keycode, ensure_text_input_focused,
    ensure_window_capturable, focus_app_window, focus_remembered_input_box, focus_specific_window,
    frontmost_app_pid, frontmost_focused_window, get_window_bounds, get_window_owner_name,
    is_hardware_keycode_vm_process_path, is_pid_hardware_keycode_vm, is_window_alive,
    is_window_already_focused, list_visible_app_windows, main_display_bounds,
    process_path_for_pid, remember_clicked_input_box, resize_app_window, set_window_bounds,
    set_window_bounds_for_window, set_window_minimized, window_at_point, InputCommand,
    InputExecutor,
};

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
    ensure_text_input_focused, ensure_window_capturable, focus_app_window,
    focus_remembered_input_box, focus_specific_window, get_window_bounds, is_window_alive,
    main_display_bounds, remember_clicked_input_box, resize_app_window, set_active_x11_display,
    set_window_bounds, set_window_bounds_for_window, set_window_minimized, InputCommand,
    InputExecutor,
};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::{
    close_app_window, ensure_text_input_focused, ensure_window_capturable, focus_app_window,
    focus_remembered_input_box, focus_specific_window, frontmost_focused_window, get_window_bounds,
    is_window_alive, is_window_already_focused, is_window_minimized, list_visible_app_windows,
    main_display_bounds, remember_clicked_input_box, resize_app_window, set_window_bounds,
    set_window_bounds_for_window, set_window_minimized, InputCommand, InputExecutor,
};
