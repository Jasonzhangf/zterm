mod ax_automator;
mod ax_window;
mod ffi;
mod keymap;

use std::collections::HashSet;
use std::sync::mpsc;
use zterm_protocol::RemoteWindowInputEvent;

use ffi::*;
use keymap::{flags_from_held_keys, is_modifier_keycode, post_modifier_flags_changed};

pub use ax_window::{
    close_app_window, ensure_editable_input_box_focused, ensure_text_input_focused,
    ensure_window_capturable, focus_app_window, focus_remembered_input_box, focus_specific_window,
    frontmost_app_pid, frontmost_focused_window, frontmost_process_path, get_window_bounds,
    get_window_owner_name, is_window_alive, is_window_already_focused, list_visible_app_windows,
    main_display_bounds, process_path_for_pid, remember_clicked_input_box, resize_app_window,
    set_window_bounds, set_window_bounds_for_window, set_window_minimized, window_at_point,
};
pub use ax_automator::{perform_ax_action, snapshot_ui_tree};
pub use keymap::{ascii_char_to_macos_keycode, dom_code_to_macos_keycode};

const VM_HARDWARE_KEYCODE_PATH_MARKERS: &[&str] = &[
    "terminal-mac",
    "terminalmac.app",
    "utm.app",
    "parallels",
    "vmware fusion",
    "virtualbuddy",
    "virtualbox",
    "tart",
];

pub fn is_hardware_keycode_vm_process_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    VM_HARDWARE_KEYCODE_PATH_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

pub fn is_pid_hardware_keycode_vm(pid: i32) -> bool {
    process_path_for_pid(pid).is_some_and(|path| is_hardware_keycode_vm_process_path(&path))
}

fn is_frontmost_hardware_keycode_vm() -> bool {
    frontmost_process_path().is_some_and(|path| is_hardware_keycode_vm_process_path(&path))
}

const K_CG_MOUSE_EVENT_NUMBER: u32 = 0;
const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;
const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

pub fn is_macos_screen_locked() -> bool {
    unsafe {
        let dict = CGSessionCopyCurrentDictionary();
        if dict.is_null() {
            return false;
        }
        let key_cstr = b"CGSSessionScreenIsLocked\0";
        let key_cf = CFStringCreateWithCString(
            std::ptr::null(),
            key_cstr.as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        let locked = if !key_cf.is_null() {
            let val = CFDictionaryGetValue(dict, key_cf);
            CFRelease(key_cf);
            !val.is_null() && (val == kCFBooleanTrue || CFBooleanGetValue(val))
        } else {
            false
        };
        CFRelease(dict);
        locked
    }
}

fn inject_ascii_via_hid_keycodes(
    source: CGEventSourceRef,
    text: &str,
    base_flags: CGEventFlags,
) -> bool {
    let mut mapped: Vec<(CGKeyCode, bool)> = Vec::with_capacity(text.len());
    for ch in text.chars() {
        let Some(pair) = ascii_char_to_macos_keycode(ch) else {
            return false;
        };
        mapped.push(pair);
    }
    for (idx, (vk, needs_shift)) in mapped.into_iter().enumerate() {
        if idx > 0 {
            std::thread::sleep(std::time::Duration::from_micros(4000));
        }
        let mut key_flags = base_flags;
        if needs_shift {
            key_flags |= K_CG_EVENT_FLAG_MASK_SHIFT;
            post_modifier_flags_changed(source, 56, true, key_flags);
        }
        unsafe {
            let ev_down = CGEventCreateKeyboardEvent(source, vk, true);
            if !ev_down.is_null() {
                CGEventSetFlags(ev_down, key_flags);
                post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev_down);
                CFRelease(ev_down);
            }
            let ev_up = CGEventCreateKeyboardEvent(source, vk, false);
            if !ev_up.is_null() {
                CGEventSetFlags(ev_up, key_flags);
                post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev_up);
                CFRelease(ev_up);
            }
        }
        if needs_shift {
            post_modifier_flags_changed(source, 56, false, base_flags);
        }
    }
    std::thread::sleep(std::time::Duration::from_micros(4000));
    true
}

const MIN_CLICK_DWELL: std::time::Duration = std::time::Duration::from_millis(12);

fn should_ignore_stale_unpressed_move(phase: &str, buttons: i32, has_held_buttons: bool) -> bool {
    phase == "move" && buttons == 0 && has_held_buttons
}

fn remaining_click_dwell(
    last_down_at: Option<std::time::Instant>,
    now: std::time::Instant,
    min_dwell: std::time::Duration,
) -> std::time::Duration {
    let Some(down_at) = last_down_at else {
        return std::time::Duration::ZERO;
    };
    let elapsed = now.saturating_duration_since(down_at);
    min_dwell.saturating_sub(elapsed)
}

fn configure_event_source(source: CGEventSourceRef) {
    if !source.is_null() {
        unsafe {
            CGEventSourceSetLocalEventsSuppressionInterval(source, 0.0);
        }
    }
}

struct ClickStateTracker {
    last_down_at: Option<std::time::Instant>,
    last_down_x: f64,
    last_down_y: f64,
    last_btn: u8,
    click_state: i64,
    event_number: i64,
    last_cursor_pos: Option<(f64, f64)>,
    last_down_posted_at: Option<std::time::Instant>,
}

impl ClickStateTracker {
    fn new() -> Self {
        Self {
            last_down_at: None,
            last_down_x: 0.0,
            last_down_y: 0.0,
            last_btn: 0,
            click_state: 1,
            event_number: 1,
            last_cursor_pos: None,
            last_down_posted_at: None,
        }
    }

    fn on_down(&mut self, btn: u8, x: f64, y: f64) -> (i64, i64) {
        let now = std::time::Instant::now();
        let is_multi = self.last_down_at.is_some_and(|prev| {
            prev.elapsed() <= std::time::Duration::from_millis(500)
                && self.last_btn == btn
                && (x - self.last_down_x).abs() <= 5.0
                && (y - self.last_down_y).abs() <= 5.0
        });
        self.click_state = if is_multi { (self.click_state + 1).min(3) } else { 1 };
        self.event_number = self.event_number.wrapping_add(1).max(1);
        self.last_down_at = Some(now);
        self.last_down_x = x;
        self.last_down_y = y;
        self.last_btn = btn;
        (self.click_state, self.event_number)
    }

    fn current(&self) -> (i64, i64) {
        (self.click_state.max(1), self.event_number.max(1))
    }
}

fn reconcile_modifiers(
    source: CGEventSourceRef,
    held_keys: &mut HashSet<CGKeyCode>,
    auto_mods: &mut HashSet<CGKeyCode>,
    shift_key: Option<bool>,
    alt_key: Option<bool>,
    ctrl_key: Option<bool>,
    meta_key: Option<bool>,
) {
    let mut released_meta = false;
    for (client_held, vks, is_meta) in [
        (shift_key, [56u16, 60u16], false),
        (alt_key, [58u16, 61u16], false),
        (ctrl_key, [59u16, 62u16], false),
        (meta_key, [54u16, 55u16], true),
    ] {
        if client_held == Some(false) {
            for m_vk in vks {
                let removed = held_keys.remove(&m_vk);
                auto_mods.remove(&m_vk);
                if removed {
                    if is_meta {
                        released_meta = true;
                    }
                    let mod_flags = flags_from_held_keys(held_keys);
                    post_modifier_flags_changed(source, m_vk, false, mod_flags);
                }
            }
        }
    }
    if released_meta
        || (shift_key == Some(false)
            && alt_key == Some(false)
            && ctrl_key == Some(false)
            && meta_key == Some(false))
    {
        let stuck_non_mods: Vec<CGKeyCode> = held_keys
            .iter()
            .copied()
            .filter(|vk| !is_modifier_keycode(*vk))
            .collect();
        for vk in stuck_non_mods {
            held_keys.remove(&vk);
            unsafe {
                let ev = CGEventCreateKeyboardEvent(source, vk, false);
                if !ev.is_null() {
                    CGEventSetFlags(ev, flags_from_held_keys(held_keys));
                    post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
            }
        }
    }
}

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
            .name("zterm-input".to_string())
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

fn clear_all_modifiers(source: CGEventSourceRef) {
    for mod_vk in [55u16, 56u16, 58u16, 59u16] {
        post_modifier_flags_changed(source, mod_vk, false, 0);
    }
}

fn clear_held_modifiers(
    source: CGEventSourceRef,
    held_keys: &mut HashSet<CGKeyCode>,
    auto_mods: &mut HashSet<CGKeyCode>,
) {
    for m_vk in [54u16, 55u16, 56u16, 58u16, 59u16, 60u16, 61u16, 62u16] {
        held_keys.remove(&m_vk);
        auto_mods.remove(&m_vk);
    }
    if !source.is_null() {
        clear_all_modifiers(source);
    }
}

fn run_input_loop(rx: mpsc::Receiver<InputCommand>) {
    let source = unsafe { CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE) };
    configure_event_source(source);
    let mut held_keys: HashSet<CGKeyCode> = HashSet::new();
    let mut auto_mods: HashSet<CGKeyCode> = HashSet::new();
    let mut held_buttons: HashSet<u8> = HashSet::new();
    let mut click_tracker = ClickStateTracker::new();
    clear_all_modifiers(source);

    while let Ok(first) = rx.recv() {
        let mut batch = vec![first];
        while let Ok(next) = rx.try_recv() {
            batch.push(next);
        }

        // Coalesce consecutive Pointer { phase: "move" } events to the newest sample
        let mut commands = batch.into_iter().peekable();
        while let Some(command) = commands.next() {
            match command {
                InputCommand::Shutdown => {
                    release_held(source, &mut held_keys, &mut held_buttons);
                    if !source.is_null() {
                        unsafe { CFRelease(source) };
                    }
                    return;
                }
                InputCommand::ReleaseAll => {
                    auto_mods.clear();
                    release_held(source, &mut held_keys, &mut held_buttons);
                }
                InputCommand::InjectOrdered { event, done } => {
                    execute_event(source, &event, &mut held_keys, &mut auto_mods, &mut held_buttons, &mut click_tracker);
                    done();
                }
                InputCommand::Inject { event } => {
                    let is_move = matches!(
                        &event,
                        RemoteWindowInputEvent::Pointer { phase, .. } if phase == "move"
                    );
                    if is_move {
                        let next_is_move = matches!(
                            commands.peek(),
                            Some(InputCommand::Inject { event: RemoteWindowInputEvent::Pointer { phase, .. } }) if phase == "move"
                        );
                        if next_is_move {
                            continue;
                        }
                    }
                    execute_event(source, &event, &mut held_keys, &mut auto_mods, &mut held_buttons, &mut click_tracker);
                }
            }
        }
    }

    release_held(source, &mut held_keys, &mut held_buttons);
    if !source.is_null() {
        unsafe { CFRelease(source) };
    }
}

fn release_held(
    source: CGEventSourceRef,
    held_keys: &mut HashSet<CGKeyCode>,
    held_buttons: &mut HashSet<u8>,
) {
    for key_code in held_keys.drain() {
        unsafe {
            let ev = CGEventCreateKeyboardEvent(source, key_code, false);
            if !ev.is_null() {
                if is_modifier_keycode(key_code) {
                    CGEventSetType(ev, K_CG_EVENT_FLAGS_CHANGED);
                }
                CGEventSetFlags(ev, 0);
                post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
                CFRelease(ev);
            }
        }
    }
    for btn in held_buttons.drain() {
        let (ev_type, cg_btn) = match btn {
            1 => (K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_MOUSE_BUTTON_RIGHT),
            2 => (K_CG_EVENT_OTHER_MOUSE_UP, K_CG_MOUSE_BUTTON_CENTER),
            _ => (K_CG_EVENT_LEFT_MOUSE_UP, K_CG_MOUSE_BUTTON_LEFT),
        };
        unsafe {
            let ev = CGEventCreateMouseEvent(source, ev_type, CGPoint { x: 0.0, y: 0.0 }, cg_btn);
            if !ev.is_null() {
                post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
                CFRelease(ev);
            }
        }
    }
}

use crate::input_policy_chips::{
    mac_pointer_event_chips, mac_text_dispatch_chips, MacPointerEventInput, MacTextDispatchInput,
    MacTextInjectionMode, PointerButtonKind, PointerPhaseKind,
    DEFAULT_MAC_POINTER_EVENT_COLD_POLICY, DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
};
use pipeline_runtime::ontology::CompositeChip;

fn mouse_button(button: &str) -> (CGMouseButton, u8) {
    let plan = mac_pointer_event_chips()
        .run(
            &DEFAULT_MAC_POINTER_EVENT_COLD_POLICY,
            MacPointerEventInput {
                phase: PointerPhaseKind::Other,
                button: PointerButtonKind::from_str(button),
                buttons: 0,
            },
        )
        .expect("MAC_POINTER_EVENT_RULES must cover all buttons");
    (plan.cg_button, plan.btn_id)
}

fn mouse_event_type(phase: &str, button: &str, buttons: i32) -> CGEventType {
    mac_pointer_event_chips()
        .run(
            &DEFAULT_MAC_POINTER_EVENT_COLD_POLICY,
            MacPointerEventInput {
                phase: PointerPhaseKind::from_str(phase),
                button: PointerButtonKind::from_str(button),
                buttons,
            },
        )
        .expect("MAC_POINTER_EVENT_RULES must cover all phases and buttons")
        .cg_event_type
}

fn execute_event(
    source: CGEventSourceRef,
    event: &RemoteWindowInputEvent,
    held_keys: &mut HashSet<CGKeyCode>,
    auto_mods: &mut HashSet<CGKeyCode>,
    held_buttons: &mut HashSet<u8>,
    click_tracker: &mut ClickStateTracker,
) {
    match event {
        RemoteWindowInputEvent::Focus
        | RemoteWindowInputEvent::WindowResize { .. }
        | RemoteWindowInputEvent::Gamepad { .. }
        | RemoteWindowInputEvent::AndroidAction { .. } => {}
        RemoteWindowInputEvent::Pointer {
            phase,
            button,
            buttons,
            x,
            y,
            shift_key,
            alt_key,
            ctrl_key,
            meta_key,
            ..
        } => {
            if should_ignore_stale_unpressed_move(phase, *buttons, !held_buttons.is_empty()) {
                return;
            }
            reconcile_modifiers(source, held_keys, auto_mods, *shift_key, *alt_key, *ctrl_key, *meta_key);
            let (cg_btn, btn_id) = mouse_button(button);
            let ev_type = mouse_event_type(phase, button, *buttons);
            let (click_state, event_number) = if phase == "down" {
                held_buttons.insert(btn_id);
                click_tracker.on_down(btn_id, *x, *y)
            } else {
                if phase == "up" {
                    let wait = remaining_click_dwell(
                        click_tracker.last_down_posted_at,
                        std::time::Instant::now(),
                        MIN_CLICK_DWELL,
                    );
                    if !wait.is_zero() {
                        std::thread::sleep(wait);
                    }
                    click_tracker.last_down_posted_at = None;
                    held_buttons.remove(&btn_id);
                }
                click_tracker.current()
            };
            unsafe {
                if ((phase == "move" && *buttons == 0) || phase == "down")
                    && x.is_finite()
                    && y.is_finite()
                {
                    let pt = CGPoint { x: *x, y: *y };
                    CGWarpMouseCursorPosition(pt);
                    CGAssociateMouseAndMouseCursorPosition(true);
                    if phase == "down" {
                        let needs_hover_move = click_tracker
                            .last_cursor_pos
                            .is_none_or(|(lx, ly)| (lx - *x).abs() > 1.0 || (ly - *y).abs() > 1.0);
                        if needs_hover_move {
                            let move_ev = CGEventCreateMouseEvent(
                                source,
                                K_CG_EVENT_MOUSE_MOVED,
                                pt,
                                K_CG_MOUSE_BUTTON_LEFT,
                            );
                            if !move_ev.is_null() {
                                CGEventSetFlags(move_ev, flags_from_held_keys(held_keys));
                                post_tagged_cg_event(K_CG_HID_EVENT_TAP, move_ev);
                                CFRelease(move_ev);
                            }
                            std::thread::sleep(std::time::Duration::from_millis(2));
                        }
                    }
                }
                let ev = CGEventCreateMouseEvent(source, ev_type, CGPoint { x: *x, y: *y }, cg_btn);
                if !ev.is_null() {
                    if phase == "down" || phase == "up" || *buttons > 0 {
                        CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_CLICK_STATE, click_state);
                        CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_NUMBER, event_number);
                    }
                    CGEventSetFlags(ev, flags_from_held_keys(held_keys));
                    post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
            }
            if phase == "down" {
                click_tracker.last_down_posted_at = Some(std::time::Instant::now());
            }
            if x.is_finite() && y.is_finite() {
                click_tracker.last_cursor_pos = Some((*x, *y));
            }
        }
        RemoteWindowInputEvent::Click {
            button,
            x,
            y,
            click_count,
            ..
        } => {
            let (cg_btn, _) = mouse_button(button);
            let down_type = mouse_event_type("down", button, 1);
            let up_type = mouse_event_type("up", button, 0);
            let point = CGPoint { x: *x, y: *y };
            let count = click_count.unwrap_or(1).clamp(1, 3);
            unsafe {
                if x.is_finite() && y.is_finite() {
                    CGWarpMouseCursorPosition(point);
                    CGAssociateMouseAndMouseCursorPosition(true);
                }
                for idx in 0..count {
                    let click_state = (idx + 1) as i64;
                    let down = CGEventCreateMouseEvent(source, down_type, point, cg_btn);
                    if !down.is_null() {
                        CGEventSetIntegerValueField(down, K_CG_MOUSE_EVENT_CLICK_STATE, click_state);
                        CGEventSetFlags(down, flags_from_held_keys(held_keys));
                        post_tagged_cg_event(K_CG_HID_EVENT_TAP, down);
                        CFRelease(down);
                    }
                    std::thread::sleep(MIN_CLICK_DWELL);
                    let up = CGEventCreateMouseEvent(source, up_type, point, cg_btn);
                    if !up.is_null() {
                        CGEventSetIntegerValueField(up, K_CG_MOUSE_EVENT_CLICK_STATE, click_state);
                        CGEventSetFlags(up, flags_from_held_keys(held_keys));
                        post_tagged_cg_event(K_CG_HID_EVENT_TAP, up);
                        CFRelease(up);
                    }
                }
            }
            if x.is_finite() && y.is_finite() {
                click_tracker.last_cursor_pos = Some((*x, *y));
            }
        }
        RemoteWindowInputEvent::Scroll {
            unit,
            delta_x,
            delta_y,
            x,
            y,
            ..
        } => {
            let units = if unit == "pixel" {
                K_CG_SCROLL_EVENT_UNIT_PIXEL
            } else {
                K_CG_SCROLL_EVENT_UNIT_LINE
            };
            let wheel1 = (-delta_y).round().clamp(-32767.0, 32767.0) as i32;
            let wheel2 = (-delta_x).round().clamp(-32767.0, 32767.0) as i32;
            unsafe {
                if x.is_finite() && y.is_finite() {
                    CGWarpMouseCursorPosition(CGPoint { x: *x, y: *y });
                    CGAssociateMouseAndMouseCursorPosition(true);
                }
                let ev = CGEventCreateScrollWheelEvent2(source, units, 2, wheel1, wheel2, 0);
                if !ev.is_null() {
                    CGEventSetLocation(ev, CGPoint { x: *x, y: *y });
                    post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
            }
            if x.is_finite() && y.is_finite() {
                click_tracker.last_cursor_pos = Some((*x, *y));
            }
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
            if code == "ReleaseAll" {
                auto_mods.clear();
                release_held(source, held_keys, held_buttons);
                clear_all_modifiers(source);
                return;
            }
            let down = phase == "down";
            let mut flags: CGEventFlags = 0;
            if shift_key.unwrap_or(false) {
                flags |= K_CG_EVENT_FLAG_MASK_SHIFT;
            }
            if alt_key.unwrap_or(false) {
                flags |= K_CG_EVENT_FLAG_MASK_ALTERNATE;
            }
            if ctrl_key.unwrap_or(false) {
                flags |= K_CG_EVENT_FLAG_MASK_CONTROL;
            }
            if meta_key.unwrap_or(false) {
                flags |= K_CG_EVENT_FLAG_MASK_COMMAND;
            }

            if let Some(vk) = dom_code_to_macos_keycode(code) {
                if is_modifier_keycode(vk) {
                    if down {
                        held_keys.insert(vk);
                    } else {
                        held_keys.remove(&vk);
                        auto_mods.remove(&vk);
                    }
                    let mod_flags = flags_from_held_keys(held_keys);
                    post_modifier_flags_changed(source, vk, down, mod_flags);
                    return;
                }

                // Reconcile any modifier key that the client reports as no longer held
                for (client_held, vks) in [
                    (*shift_key, [56u16, 60u16]),
                    (*alt_key, [58u16, 61u16]),
                    (*ctrl_key, [59u16, 62u16]),
                    (*meta_key, [54u16, 55u16]),
                ] {
                    if client_held == Some(false) {
                        for m_vk in vks {
                            if held_keys.remove(&m_vk) {
                                auto_mods.remove(&m_vk);
                                let mod_flags = flags_from_held_keys(held_keys);
                                post_modifier_flags_changed(source, m_vk, false, mod_flags);
                            }
                        }
                    }
                }

                flags |= flags_from_held_keys(held_keys);

                if down {
                    // If this non-modifier key was left logically held (e.g. macOS swallowed keyUp under Cmd),
                    // release it cleanly before posting a fresh keyDown so global hotkeys re-trigger reliably.
                    if held_keys.contains(&vk) {
                        unsafe {
                            let stale_up = CGEventCreateKeyboardEvent(source, vk, false);
                            if !stale_up.is_null() {
                                CGEventSetFlags(stale_up, 0);
                                post_tagged_cg_event(K_CG_HID_EVENT_TAP, stale_up);
                                CFRelease(stale_up);
                            }
                        }
                    }
                    held_keys.insert(vk);
                    // Synthesize modifier flagsChanged down if caller sent flags directly (e.g. sendKeyTap)
                    let mut synth_flags = flags_from_held_keys(held_keys);
                    for (mask, mod_vk) in [
                        (K_CG_EVENT_FLAG_MASK_COMMAND, 55u16),
                        (K_CG_EVENT_FLAG_MASK_SHIFT, 56u16),
                        (K_CG_EVENT_FLAG_MASK_ALTERNATE, 58u16),
                        (K_CG_EVENT_FLAG_MASK_CONTROL, 59u16),
                    ] {
                        if (flags & mask) != 0 && (synth_flags & mask) == 0 {
                            held_keys.insert(mod_vk);
                            auto_mods.insert(mod_vk);
                            synth_flags |= mask;
                            post_modifier_flags_changed(source, mod_vk, true, synth_flags);
                        }
                    }
                } else {
                    held_keys.remove(&vk);
                }

                unsafe {
                    let ev = CGEventCreateKeyboardEvent(source, vk, down);
                    if !ev.is_null() {
                        CGEventSetFlags(ev, flags);
                        post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev);
                        CFRelease(ev);
                    }
                }

                if !down && !auto_mods.is_empty() {
                    let to_release: Vec<CGKeyCode> = auto_mods.drain().collect();
                    for mod_vk in to_release {
                        held_keys.remove(&mod_vk);
                        let mod_flags = flags_from_held_keys(held_keys);
                        post_modifier_flags_changed(source, mod_vk, false, mod_flags);
                    }
                }

                if vk == 51 && !down {
                    std::thread::sleep(std::time::Duration::from_micros(4000));
                }
                return;
            }

            // Unicode text injection (IME composition, Voice Dictation, clipboard text)
            let unicode_str = text.as_deref().unwrap_or(key.as_str());
            if unicode_str.is_empty() || !down {
                return;
            }
            if flags == 0 {
                clear_held_modifiers(source, held_keys, auto_mods);
            }
            // On macOS Lock Screen (`CGSSessionScreenIsLocked == true`), or when targeting a
            // VM / explicit hardware-keycode client mode (`VZUSBKeyboardConfiguration`, e.g.
            // `TerminalMac`), inject ASCII characters directly as hardware-equivalent
            // `K_CG_HID_EVENT_TAP` virtual keystrokes instead of vk=0 Unicode or host Cmd+V.
            let is_ascii = unicode_str.is_ascii();
            let utf16: Vec<u16> = unicode_str.encode_utf16().collect();
            let hw_keycode = hardware_keycode.unwrap_or(false);
            let mode = mac_text_dispatch_chips()
                .run(
                    &DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY,
                    MacTextDispatchInput {
                        is_ascii,
                        screen_locked: is_ascii && is_macos_screen_locked(),
                        hardware_keycode: hw_keycode,
                        frontmost_vm: is_ascii && !hw_keycode && is_frontmost_hardware_keycode_vm(),
                        utf16_len: utf16.len(),
                    },
                )
                .unwrap_or(MacTextInjectionMode::PasteboardCmdV);
            if mode == MacTextInjectionMode::HidKeycodes
                && inject_ascii_via_hid_keycodes(source, unicode_str, flags | flags_from_held_keys(held_keys))
            {
                return;
            }
            // For long text (>12 UTF-16 code units) OR any non-ASCII text (Chinese/CJK/emoji/full-width punctuation),
            // CGEventKeyboardSetUnicodeString with vk=0 is dropped or reordered by Chromium/Electron TSM and macOS IMEs.
            // Use atomic NSPasteboard + Cmd+V and restore the previous clipboard contents.
            let use_pasteboard = mode == MacTextInjectionMode::PasteboardCmdV
                || (mode == MacTextInjectionMode::HidKeycodes
                    && utf16.len() > DEFAULT_MAC_TEXT_DISPATCH_COLD_POLICY.max_direct_utf16_len);
            if use_pasteboard {
                clear_held_modifiers(source, held_keys, auto_mods);
                let already_transient = zterm_clipboard::is_transient_paste_active();
                // Never call read_png_base64() synchronously on the hot typing path;
                // large image clipboard reads can stall typing for seconds.
                let prev_text = if already_transient {
                    None
                } else {
                    zterm_clipboard::read_text().filter(|s| s.len() <= 64 * 1024)
                };
                zterm_clipboard::begin_transient_paste_window(400);
                zterm_clipboard::write_text(unicode_str);
                let injected_cc = zterm_clipboard::change_count();
                std::thread::sleep(std::time::Duration::from_millis(6));
                post_modifier_flags_changed(source, 55, true, K_CG_EVENT_FLAG_MASK_COMMAND);
                unsafe {
                    let ev_down = CGEventCreateKeyboardEvent(source, 9, true); // kVK_ANSI_V = 9
                    if !ev_down.is_null() {
                        CGEventSetFlags(ev_down, K_CG_EVENT_FLAG_MASK_COMMAND);
                        post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev_down);
                        CFRelease(ev_down);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                    let ev_up = CGEventCreateKeyboardEvent(source, 9, false);
                    if !ev_up.is_null() {
                        CGEventSetFlags(ev_up, K_CG_EVENT_FLAG_MASK_COMMAND);
                        post_tagged_cg_event(K_CG_HID_EVENT_TAP, ev_up);
                        CFRelease(ev_up);
                    }
                }
                post_modifier_flags_changed(source, 55, false, 0);
                std::thread::sleep(std::time::Duration::from_millis(12));
                if let Some(prev) = prev_text {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(350));
                        if zterm_clipboard::change_count() != injected_cc {
                            return;
                        }
                        zterm_clipboard::write_text(&prev);
                    });
                }
                return;
            }
            for (idx, &unit) in utf16.iter().enumerate() {
                if idx > 0 {
                    std::thread::sleep(std::time::Duration::from_micros(4000));
                }
                let vk = char::from_u32(unit as u32)
                    .and_then(ascii_char_to_macos_keycode)
                    .map(|(k, _)| k)
                    .unwrap_or(0);
                unsafe {
                    let ev_down = CGEventCreateKeyboardEvent(source, vk, true);
                    if !ev_down.is_null() {
                        CGEventKeyboardSetUnicodeString(ev_down, 1, &unit as *const u16);
                        CGEventSetFlags(ev_down, flags);
                        post_tagged_cg_event(K_CG_SESSION_EVENT_TAP, ev_down);
                        CFRelease(ev_down);
                    }
                    let ev_up = CGEventCreateKeyboardEvent(source, vk, false);
                    if !ev_up.is_null() {
                        CGEventSetFlags(ev_up, flags);
                        post_tagged_cg_event(K_CG_SESSION_EVENT_TAP, ev_up);
                        CFRelease(ev_up);
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_micros(4000));
        }
    }
}


pub fn inject_direct_cu_input(
    event: &RemoteWindowInputEvent,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
) -> Result<(), String> {
    let adjusted = match (event, screen_x, screen_y) {
        (
            RemoteWindowInputEvent::Pointer {
                phase,
                pointer_id,
                button,
                buttons,
                x,
                y,
                normalized_x,
                normalized_y,
                shift_key,
                alt_key,
                ctrl_key,
                meta_key,
            },
            sx,
            sy,
        ) => RemoteWindowInputEvent::Pointer {
            phase: phase.clone(),
            pointer_id: *pointer_id,
            button: button.clone(),
            buttons: *buttons,
            x: sx.unwrap_or(*x),
            y: sy.unwrap_or(*y),
            normalized_x: *normalized_x,
            normalized_y: *normalized_y,
            shift_key: *shift_key,
            alt_key: *alt_key,
            ctrl_key: *ctrl_key,
            meta_key: *meta_key,
        },
        (
            RemoteWindowInputEvent::Click {
                pointer_id,
                button,
                x,
                y,
                normalized_x,
                normalized_y,
                click_count,
                move_cursor,
            },
            sx,
            sy,
        ) => RemoteWindowInputEvent::Click {
            pointer_id: *pointer_id,
            button: button.clone(),
            x: sx.unwrap_or(*x),
            y: sy.unwrap_or(*y),
            normalized_x: *normalized_x,
            normalized_y: *normalized_y,
            click_count: *click_count,
            move_cursor: *move_cursor,
        },
        (
            RemoteWindowInputEvent::Scroll {
                phase,
                gesture_id,
                unit,
                delta_x,
                delta_y,
                x,
                y,
                normalized_x,
                normalized_y,
                move_cursor,
            },
            sx,
            sy,
        ) => RemoteWindowInputEvent::Scroll {
            phase: phase.clone(),
            gesture_id: gesture_id.clone(),
            unit: unit.clone(),
            delta_x: *delta_x,
            delta_y: *delta_y,
            x: sx.unwrap_or(*x),
            y: sy.unwrap_or(*y),
            normalized_x: *normalized_x,
            normalized_y: *normalized_y,
            move_cursor: *move_cursor,
        },
        _ => event.clone(),
    };
    let source = unsafe { CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE) };
    if source.is_null() {
        return Err("cg_event_source_create_failed".to_string());
    }
    configure_event_source(source);
    let mut held_keys: HashSet<CGKeyCode> = HashSet::new();
    let mut auto_mods: HashSet<CGKeyCode> = HashSet::new();
    let mut held_buttons: HashSet<u8> = HashSet::new();
    let mut click_tracker = ClickStateTracker::new();
    execute_event(
        source,
        &adjusted,
        &mut held_keys,
        &mut auto_mods,
        &mut held_buttons,
        &mut click_tracker,
    );
    release_held(source, &mut held_keys, &mut held_buttons);
    unsafe { CFRelease(source) };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn maps_modifiers_and_keys() {
        assert_eq!(dom_code_to_macos_keycode("ShiftLeft"), Some(56));
        assert_eq!(dom_code_to_macos_keycode("MetaLeft"), Some(55));
        assert_eq!(dom_code_to_macos_keycode("KeyA"), Some(0));
        assert_eq!(dom_code_to_macos_keycode(""), None);
    }

    #[test]
    fn maps_full_printable_ascii_for_lock_screen_hid_injection() {
        for b in 0x20u8..=0x7eu8 {
            let ch = b as char;
            assert!(
                ascii_char_to_macos_keycode(ch).is_some(),
                "missing HID keycode mapping for ASCII char {ch:?} (0x{b:02x})"
            );
        }
        assert_eq!(ascii_char_to_macos_keycode('a'), Some((0, false)));
        assert_eq!(ascii_char_to_macos_keycode('A'), Some((0, true)));
        assert_eq!(ascii_char_to_macos_keycode('!'), Some((18, true)));
        assert_eq!(ascii_char_to_macos_keycode('@'), Some((19, true)));
        assert_eq!(ascii_char_to_macos_keycode('\r'), Some((36, false)));
        assert_eq!(ascii_char_to_macos_keycode('\n'), Some((36, false)));
        assert_eq!(ascii_char_to_macos_keycode('中'), None);
    }

    #[test]
    fn injects_unicode_and_coalesced_moves_under_20ms() {
        let exec = InputExecutor::spawn();
        let t0 = Instant::now();
        for i in 0..100 {
            exec.inject(RemoteWindowInputEvent::Pointer {
                phase: "move".to_string(),
                pointer_id: 1,
                button: "none".to_string(),
                buttons: 0,
                x: 100.0 + i as f64,
                y: 100.0,
                normalized_x: 0.1,
                normalized_y: 0.1,
                shift_key: Some(false),
                alt_key: Some(false),
                ctrl_key: Some(false),
                meta_key: Some(false),
            });
        }
        exec.release_all();
        assert!(t0.elapsed().as_millis() < 20);
    }

    #[test]
    fn pointer_click_state_and_modifier_reconciliation_clear_stuck_ctrl() {
        let mut held = HashSet::new();
        let mut auto_mods = HashSet::new();
        held.insert(59u16); // ControlLeft stuck after Ctrl+Cmd+A
        held.insert(55u16); // MetaLeft stuck after Ctrl+Cmd+A
        reconcile_modifiers(
            std::ptr::null_mut(),
            &mut held,
            &mut auto_mods,
            Some(false),
            Some(false),
            Some(false),
            Some(false),
        );
        assert_eq!(flags_from_held_keys(&held), 0);

        let mut tracker = ClickStateTracker::new();
        let (c1, n1) = tracker.on_down(0, 200.0, 300.0);
        assert_eq!(c1, 1);
        let (c2, n2) = tracker.on_down(0, 201.0, 301.0);
        assert_eq!(c2, 2);
        assert!(n2 > n1);
    }

    #[test]
    fn recognizes_vm_process_paths_for_hardware_keycode_injection() {
        assert!(is_hardware_keycode_vm_process_path(
            "/Users/fanzhang/.local/lib/terminal-mac/0.2.0/TerminalMac.app/Contents/MacOS/terminal-mac"
        ));
        assert!(is_hardware_keycode_vm_process_path("/Applications/UTM.app/Contents/MacOS/UTM"));
        assert!(!is_hardware_keycode_vm_process_path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"));
    }

    #[test]
    fn ignores_stale_unpressed_moves_while_button_held_and_computes_min_click_dwell() {
        assert!(should_ignore_stale_unpressed_move("move", 0, true));
        assert!(!should_ignore_stale_unpressed_move("move", 0, false));
        assert!(!should_ignore_stale_unpressed_move("move", 1, true));
        assert!(!should_ignore_stale_unpressed_move("down", 0, true));
        assert!(!should_ignore_stale_unpressed_move("up", 0, true));

        let t0 = Instant::now();
        let min_dwell = std::time::Duration::from_millis(12);
        assert_eq!(remaining_click_dwell(None, t0, min_dwell), std::time::Duration::ZERO);
        assert_eq!(
            remaining_click_dwell(Some(t0), t0 + std::time::Duration::from_millis(3), min_dwell),
            std::time::Duration::from_millis(9)
        );
        assert_eq!(
            remaining_click_dwell(Some(t0), t0 + std::time::Duration::from_millis(12), min_dwell),
            std::time::Duration::ZERO
        );
        assert_eq!(
            remaining_click_dwell(Some(t0), t0 + std::time::Duration::from_millis(25), min_dwell),
            std::time::Duration::ZERO
        );
    }
}
