#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{
    close_app_window, dom_code_to_macos_keycode, ensure_text_input_focused, focus_app_window,
    focus_specific_window, get_window_bounds, get_window_owner_name, list_visible_app_windows,
    main_display_bounds, remember_clicked_input_box, resize_app_window, set_window_bounds,
    set_window_bounds_for_window, set_window_minimized, InputCommand, InputExecutor,
};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::{
    ensure_text_input_focused, focus_app_window, focus_specific_window, get_window_bounds,
    main_display_bounds, remember_clicked_input_box, resize_app_window, set_window_bounds,
    InputCommand, InputExecutor,
};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::{
    ensure_text_input_focused, focus_app_window, focus_specific_window, get_window_bounds,
    main_display_bounds, remember_clicked_input_box, resize_app_window, set_window_bounds,
    InputCommand, InputExecutor,
};
