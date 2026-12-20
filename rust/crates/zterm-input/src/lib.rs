#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod windows_ime_table;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_keyboard_table;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_gamepad;
pub mod input_policy_chips;

pub use windows_gamepad::is_virtual_gamepad_available;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{
    close_app_window, dom_code_to_macos_keycode, ensure_text_input_focused, focus_app_window,
    focus_specific_window, frontmost_app_pid, frontmost_focused_window, get_window_bounds,
    get_window_owner_name,
    is_hardware_keycode_vm_process_path, is_pid_hardware_keycode_vm, is_window_already_focused,
    list_visible_app_windows,
    main_display_bounds, process_path_for_pid, remember_clicked_input_box, resize_app_window, set_window_bounds,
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

#[cfg(not(target_os = "macos"))]
pub fn is_window_already_focused(_pid: i32, _window_id: u32) -> bool {
    false
}

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::{
    ensure_text_input_focused, focus_app_window, focus_specific_window, get_window_bounds,
    main_display_bounds, remember_clicked_input_box, resize_app_window, set_active_x11_display,
    set_window_bounds, set_window_bounds_for_window, set_window_minimized, InputCommand,
    InputExecutor,
};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::{
    close_app_window, ensure_text_input_focused, focus_app_window, focus_specific_window,
    frontmost_focused_window, get_window_bounds, is_window_minimized, list_visible_app_windows,
    main_display_bounds,
    remember_clicked_input_box, resize_app_window, set_window_bounds, set_window_bounds_for_window,
    set_window_minimized, InputCommand, InputExecutor,
};
