use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{Mutex, OnceLock};
use crate::windows_ime_table::point_in_rect;
use super::ffi::*;

pub fn main_display_bounds() -> Option<(f64, f64, f64, f64)> {
    unsafe {
        let id = CGMainDisplayID();
        if id == 0 {
            return None;
        }
        let rect = CGDisplayBounds(id);
        if rect.size.width >= 320.0 && rect.size.height >= 240.0 {
            Some((rect.origin.x, rect.origin.y, rect.size.width, rect.size.height))
        } else {
            None
        }
    }
}

pub fn get_window_bounds(window_id: u32) -> Option<(f64, f64, f64, f64)> {
    if window_id == 0 {
        return None;
    }
    unsafe {
        let list = CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW, window_id);
        if list.is_null() {
            return None;
        }
        let mut result = None;
        if CFArrayGetCount(list) > 0 {
            let dict = CFArrayGetValueAtIndex(list, 0);
            if !dict.is_null() {
                let key = CFStringCreateWithCString(
                    std::ptr::null(),
                    b"kCGWindowBounds\0".as_ptr() as *const i8,
                    K_CF_STRING_ENCODING_UTF8,
                );
                if !key.is_null() {
                    let bounds_dict = CFDictionaryGetValue(dict, key);
                    if !bounds_dict.is_null() {
                        let mut rect = CGRect::default();
                        if CGRectMakeWithDictionaryRepresentation(bounds_dict, &mut rect)
                            && rect.size.width >= 10.0
                            && rect.size.height >= 10.0
                        {
                            result = Some((
                                rect.origin.x,
                                rect.origin.y,
                                rect.size.width,
                                rect.size.height,
                            ));
                        }
                    }
                    CFRelease(key);
                }
            }
        }
        CFRelease(list);
        result
    }
}

pub fn get_window_owner_name(window_id: u32) -> Option<String> {
    if window_id == 0 {
        return None;
    }
    unsafe {
        let list = CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW, window_id);
        if list.is_null() {
            return None;
        }
        let mut result = None;
        if CFArrayGetCount(list) > 0 {
            let dict = CFArrayGetValueAtIndex(list, 0);
            if !dict.is_null() {
                let key = CFStringCreateWithCString(
                    std::ptr::null(),
                    b"kCGWindowOwnerName\0".as_ptr() as *const i8,
                    K_CF_STRING_ENCODING_UTF8,
                );
                if !key.is_null() {
                    let owner_val = CFDictionaryGetValue(dict, key);
                    if !owner_val.is_null() {
                        let mut buf = [0i8; 256];
                        if CFStringGetCString(owner_val, buf.as_mut_ptr(), buf.len() as isize, K_CF_STRING_ENCODING_UTF8) {
                            let s = std::ffi::CStr::from_ptr(buf.as_ptr())
                                .to_string_lossy()
                                .trim()
                                .to_string();
                            if !s.is_empty() {
                                result = Some(s);
                            }
                        }
                    }
                    CFRelease(key);
                }
            }
        }
        CFRelease(list);
        result
    }
}

/// Enumerates all visible, on-screen normal application windows (layer == 0,
/// at least the caller's minimum size, excluding this daemon process) sorted deterministically by
/// `(pid, window_id)` so the 2-row x N-column desktop stage lays out ALL desktop
/// apps consistently for both full-desktop and single-app streams.
pub fn list_visible_app_windows(min_size: f64) -> Result<Vec<(i32, u32)>, &'static str> {
    const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
    const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
    let self_pid = std::process::id() as i32;
    let (mx, my, mw, mh) = main_display_bounds().ok_or("main display unavailable")?;
    let mut out: Vec<(i32, u32)> = Vec::new();
    let mut seen = std::collections::HashSet::<(i32, u32)>::new();
    unsafe {
        let list = CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
            0,
        );
        if list.is_null() {
            return Err("CGWindowListCopyWindowInfo failed");
        }
        let count = CFArrayGetCount(list);
        let key_layer = cf_str(b"kCGWindowLayer\0");
        let key_pid = cf_str(b"kCGWindowOwnerPID\0");
        let key_num = cf_str(b"kCGWindowNumber\0");
        let key_bounds = cf_str(b"kCGWindowBounds\0");
        for i in 0..count {
            let dict = CFArrayGetValueAtIndex(list, i);
            if dict.is_null() {
                continue;
            }
            let read_i64 = |key: *const c_void| -> Option<i64> {
                let item = CFDictionaryGetValue(dict, key);
                let mut val = 0i64;
                (!item.is_null() && CFNumberGetValue(item, 4, (&mut val as *mut i64).cast()))
                    .then_some(val)
            };
            if read_i64(key_layer) != Some(0) {
                continue;
            }
            let pid = match read_i64(key_pid) {
                Some(p) if p > 0 && (p as i32) != self_pid => p as i32,
                _ => continue,
            };
            let wid = match read_i64(key_num) {
                Some(w) if w > 0 => w as u32,
                _ => continue,
            };
            let bounds_dict = CFDictionaryGetValue(dict, key_bounds);
            if bounds_dict.is_null() {
                continue;
            }
            let mut rect = CGRect::default();
            if !CGRectMakeWithDictionaryRepresentation(bounds_dict, &mut rect)
                || rect.size.width < min_size
                || rect.size.height < min_size
            {
                continue;
            }
            // Strictly exclude windows residing on secondary displays / outside the active
            // transmission display so off-page windows are never captured or stage-managed.
            {
                let cx = rect.origin.x + rect.size.width * 0.5;
                let cy = rect.origin.y + rect.size.height * 0.5;
                if cx < mx || cx >= mx + mw || cy < my || cy >= my + mh {
                    continue;
                }
            }
            if seen.insert((pid, wid)) {
                out.push((pid, wid));
            }
        }
        CFRelease(key_layer);
        CFRelease(key_pid);
        CFRelease(key_num);
        CFRelease(key_bounds);
        CFRelease(list);
    }
    out.sort_unstable();
    Ok(out)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowHitCandidate {
    Skip,
    BlockOverlay,
    Hit(i32, u32),
}

fn is_fullscreen_dock_backdrop(
    owner: Option<&str>,
    rect: (f64, f64, f64, f64),
    display_bounds: Option<(f64, f64, f64, f64)>,
) -> bool {
    owner == Some("Dock")
        && display_bounds.is_some_and(|(_, _, dw, dh)| {
            dw > 0.0 && dh > 0.0 && rect.2 >= dw * 0.9 && rect.3 >= dh * 0.9
        })
}

fn classify_window_at_point_candidate(
    layer: i64,
    alpha: f64,
    owner: Option<&str>,
    pid: i32,
    self_pid: i32,
    wid: u32,
    rect: (f64, f64, f64, f64),
    screen_x: f64,
    screen_y: f64,
    display_bounds: Option<(f64, f64, f64, f64)>,
) -> WindowHitCandidate {
    let valid_base = layer >= 0 && alpha > 0.01 && pid > 0 && pid != self_pid && wid != 0;
    let contains = screen_x >= rect.0
        && screen_x <= rect.0 + rect.2
        && screen_y >= rect.1
        && screen_y <= rect.1 + rect.3;
    let overlay_candidate = (layer > 0)
        .then(|| {
            (!is_fullscreen_dock_backdrop(owner, rect, display_bounds)
                && rect.2 >= 16.0
                && rect.3 >= 16.0)
                .then_some(WindowHitCandidate::BlockOverlay)
                .unwrap_or(WindowHitCandidate::Skip)
        });
    let normal_candidate = (rect.2 >= 40.0 && rect.3 >= 40.0)
        .then_some(WindowHitCandidate::Hit(pid, wid))
        .unwrap_or(WindowHitCandidate::Skip);
    (valid_base && contains)
        .then(|| overlay_candidate.unwrap_or(normal_candidate))
        .unwrap_or(WindowHitCandidate::Skip)
}

#[test]
fn window_at_point_skips_fullscreen_dock_backdrop_and_blocks_popup_overlay() {
    let disp = Some((0.0, 0.0, 3840.0, 2160.0));
    assert_eq!(
        classify_window_at_point_candidate(
            20, 1.0, Some("Dock"), 508, 999, 15, (0.0, 0.0, 3840.0, 2160.0), 100.0, 100.0, disp
        ),
        WindowHitCandidate::Skip
    );
    assert_eq!(
        classify_window_at_point_candidate(
            24, 1.0, Some("Window Server"), 175, 999, 4123, (0.0, 0.0, 3840.0, 30.0), 100.0, 15.0, disp
        ),
        WindowHitCandidate::BlockOverlay
    );
    assert_eq!(
        classify_window_at_point_candidate(
            101, 1.0, Some("Google Chrome"), 485, 999, 200, (500.0, 500.0, 240.0, 180.0), 560.0, 540.0, disp
        ),
        WindowHitCandidate::BlockOverlay
    );
    assert_eq!(
        classify_window_at_point_candidate(
            0, 1.0, Some("Google Chrome"), 485, 999, 86, (2442.0, 1046.0, 1182.0, 1000.0), 2776.0, 1283.0, disp
        ),
        WindowHitCandidate::Hit(485, 86)
    );
    assert_eq!(
        classify_window_at_point_candidate(
            101, 0.0, Some("InvisibleOverlay"), 485, 999, 201, (500.0, 500.0, 240.0, 180.0), 560.0, 540.0, disp
        ),
        WindowHitCandidate::Skip
    );
}

pub fn window_at_point(screen_x: f64, screen_y: f64) -> Option<(i32, u32)> {
    if !screen_x.is_finite() || !screen_y.is_finite() {
        return None;
    }
    const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
    const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
    let self_pid = std::process::id() as i32;
    let display_bounds = main_display_bounds();
    let mut found: Option<(i32, u32)> = None;
    unsafe {
        let list = CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS,
            0,
        );
        if list.is_null() {
            return None;
        }
        let count = CFArrayGetCount(list);
        let key_layer = cf_str(b"kCGWindowLayer\0");
        let key_alpha = cf_str(b"kCGWindowAlpha\0");
        let key_owner = cf_str(b"kCGWindowOwnerName\0");
        let key_pid = cf_str(b"kCGWindowOwnerPID\0");
        let key_num = cf_str(b"kCGWindowNumber\0");
        let key_bounds = cf_str(b"kCGWindowBounds\0");
        for i in 0..count {
            let dict = CFArrayGetValueAtIndex(list, i);
            if dict.is_null() {
                continue;
            }
            let read_i64 = |key: *const c_void| -> Option<i64> {
                let item = CFDictionaryGetValue(dict, key);
                let mut val = 0i64;
                (!item.is_null() && CFNumberGetValue(item, 4, (&mut val as *mut i64).cast()))
                    .then_some(val)
            };
            let read_f64 = |key: *const c_void| -> Option<f64> {
                let item = CFDictionaryGetValue(dict, key);
                let mut val = 0f64;
                (!item.is_null() && CFNumberGetValue(item, 6, (&mut val as *mut f64).cast()))
                    .then_some(val)
            };
            let Some(layer) = read_i64(key_layer) else {
                continue;
            };
            let alpha = read_f64(key_alpha).unwrap_or(1.0);
            let Some(pid_i64) = read_i64(key_pid) else {
                continue;
            };
            let Some(wid_i64) = read_i64(key_num) else {
                continue;
            };
            let bounds_dict = CFDictionaryGetValue(dict, key_bounds);
            if bounds_dict.is_null() {
                continue;
            }
            let mut rect = CGRect::default();
            if !CGRectMakeWithDictionaryRepresentation(bounds_dict, &mut rect) {
                continue;
            }
            let mut owner_buf = [0i8; 256];
            let owner_val = CFDictionaryGetValue(dict, key_owner);
            let owner = (!owner_val.is_null()
                && CFStringGetCString(
                    owner_val,
                    owner_buf.as_mut_ptr(),
                    owner_buf.len() as isize,
                    K_CF_STRING_ENCODING_UTF8,
                ))
            .then(|| {
                std::ffi::CStr::from_ptr(owner_buf.as_ptr())
                    .to_string_lossy()
                    .trim()
                    .to_string()
            });
            match classify_window_at_point_candidate(
                layer,
                alpha,
                owner.as_deref(),
                pid_i64 as i32,
                self_pid,
                wid_i64 as u32,
                (rect.origin.x, rect.origin.y, rect.size.width, rect.size.height),
                screen_x,
                screen_y,
                display_bounds,
            ) {
                WindowHitCandidate::Skip => continue,
                WindowHitCandidate::BlockOverlay => {
                    found = None;
                    break;
                }
                WindowHitCandidate::Hit(pid, wid) => {
                    found = Some((pid, wid));
                    break;
                }
            }
        }
        CFRelease(key_layer);
        CFRelease(key_alpha);
        CFRelease(key_owner);
        CFRelease(key_pid);
        CFRelease(key_num);
        CFRelease(key_bounds);
        CFRelease(list);
    }
    found
}

type AxGetWindowFn = unsafe extern "C" fn(*const c_void, *mut u32) -> i32;

fn ax_element_window_id(el: *const c_void) -> Option<u32> {
    if el.is_null() {
        return None;
    }
    static GET_WIN_FN: OnceLock<Option<AxGetWindowFn>> = OnceLock::new();
    let func = *GET_WIN_FN.get_or_init(|| unsafe {
        extern "C" {
            fn dlsym(handle: *mut c_void, symbol: *const i8) -> *mut c_void;
        }
        const RTLD_DEFAULT: *mut c_void = (-2isize) as *mut c_void;
        let ptr = dlsym(RTLD_DEFAULT, b"_AXUIElementGetWindow\0".as_ptr() as *const i8);
        if ptr.is_null() {
            None
        } else {
            Some(std::mem::transmute::<*mut c_void, AxGetWindowFn>(ptr))
        }
    });
    let f = func?;
    let mut wid: u32 = 0;
    let rc = unsafe { f(el, &mut wid) };
    if rc == 0 && wid > 0 {
        Some(wid)
    } else {
        None
    }
}

/// Wait for the exact AX window and its WindowServer surface to finish the Dock transition.
pub fn set_window_minimized(pid: i32, window_id: u32, minimized: bool) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.25);
        let attr_windows = cf_str(b"AXWindows\0");
        let mut windows_ref = std::ptr::null();
        let rc = AXUIElementCopyAttributeValue(app, attr_windows, &mut windows_ref);
        CFRelease(attr_windows);
        if rc != 0 || windows_ref.is_null() {
            CFRelease(app);
            return false;
        }
        let count = CFArrayGetCount(windows_ref);
        let mut chosen: *mut c_void = std::ptr::null_mut();
        if window_id > 0 {
            for i in 0..count {
                let win = CFArrayGetValueAtIndex(windows_ref, i) as *mut c_void;
                if ax_element_window_id(win) == Some(window_id) {
                    chosen = win;
                    break;
                }
            }
        }
        if chosen.is_null() && count > 0 && window_id == 0 {
            chosen = CFArrayGetValueAtIndex(windows_ref, 0) as *mut c_void;
        }
        let mut ok = false;
        if !chosen.is_null() {
            let attr_min = cf_str(b"AXMinimized\0");
            let val = if minimized { kCFBooleanTrue } else { kCFBooleanFalse };
            // A stale enumeration must never give the stage ownership of a
            // window that the user has already minimized.
            let read_state = || {
                let mut value = std::ptr::null();
                if AXUIElementCopyAttributeValue(chosen, attr_min, &mut value) != 0 || value.is_null() {
                    return None;
                }
                let state = CFBooleanGetValue(value);
                CFRelease(value);
                Some(state)
            };
            let before = read_state();
            ok = if before == Some(minimized) {
                true
            } else {
                if before == Some(!minimized) && AXUIElementSetAttributeValue(chosen, attr_min, val) == 0 {
                    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1200);
                    loop {
                        if read_state() == Some(minimized)
                            && (window_id == 0 || get_window_bounds(window_id).is_none() == minimized)
                        { break true; }
                        if std::time::Instant::now() >= deadline { break false; }
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                } else { false }
            };
            CFRelease(attr_min);
        }
        CFRelease(windows_ref);
        CFRelease(app);
        ok
    }
}

pub fn is_window_alive(window_id: u32) -> bool {
    get_window_bounds(window_id).is_some()
}

pub fn ensure_window_capturable(pid: i32, window_id: u32) -> Option<(f64, f64, f64, f64)> {
    if let Some(bounds) = get_window_bounds(window_id) {
        return Some(bounds);
    }
    if pid > 0 && window_id > 0 && set_window_minimized(pid, window_id, false) {
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_millis(20));
            if let Some(bounds) = get_window_bounds(window_id) {
                return Some(bounds);
            }
        }
    }
    None
}

fn observe_exact_window(pid: i32, window_id: u32) -> Option<bool> {
    unsafe {
        let list = CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW, window_id);
        if list.is_null() {
            return None;
        }
        let mut present = Some(false);
        for index in 0..CFArrayGetCount(list) {
            let window = CFArrayGetValueAtIndex(list, index);
            let read_number = |name: &[u8]| -> Option<i64> {
                let key = cf_str(name);
                let item = CFDictionaryGetValue(window, key);
                CFRelease(key);
                let mut number = 0i64;
                (!item.is_null() && CFNumberGetValue(item, 4, (&mut number as *mut i64).cast()))
                    .then_some(number)
            };
            match (read_number(b"kCGWindowNumber\0"), read_number(b"kCGWindowOwnerPID\0")) {
                (Some(id), Some(owner)) if id == i64::from(window_id) => {
                    present = Some(owner == i64::from(pid));
                    break;
                }
                (Some(_), Some(_)) => {}
                _ => present = None,
            }
        }
        CFRelease(list);
        present
    }
}

/// Close one captured app window via Accessibility and confirm its native identity disappeared.
pub fn close_app_window(pid: i32, window_id: u32) -> Result<Option<bool>, &'static str> {
    match observe_exact_window(pid, window_id) {
        Some(false) => return Err("The captured window is no longer available"),
        None => return Ok(None),
        Some(true) => {}
    }
    let bounds = get_window_bounds(window_id).ok_or("The captured window has no usable bounds")?;
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return Err("The captured app is unavailable");
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.25);
        let attr = cf_str(b"AXWindows\0");
        let mut windows = std::ptr::null();
        let result = AXUIElementCopyAttributeValue(app, attr, &mut windows);
        CFRelease(attr);
        CFRelease(app);
        if result != 0 || windows.is_null() {
            return Err("Accessibility could not inspect the captured app windows");
        }
        let mut matching_windows = (0..CFArrayGetCount(windows))
            .map(|index| CFArrayGetValueAtIndex(windows, index))
            .filter(|window| {
                ax_element_rect((*window).cast_mut()).is_some_and(|rect| {
                    let (x, y, width, height) = rect;
                    (x - bounds.0).abs() <= 1.0 && (y - bounds.1).abs() <= 1.0
                        && (width - bounds.2).abs() <= 1.0 && (height - bounds.3).abs() <= 1.0
                })
            });
        let result = match (matching_windows.next(), matching_windows.next()) {
            (Some(window), None) if observe_exact_window(pid, window_id) == Some(true) => {
                let attr = cf_str(b"AXCloseButton\0");
                let mut button = std::ptr::null();
                let copied = AXUIElementCopyAttributeValue(window.cast_mut(), attr, &mut button);
                CFRelease(attr);
                if copied != 0 || button.is_null() {
                    Err("The captured window has no accessible close button")
                } else {
                    let action = cf_str(b"AXPress\0");
                    let pressed = AXUIElementPerformAction(button.cast_mut(), action);
                    CFRelease(action);
                    CFRelease(button);
                    if pressed == 0 { Ok(()) } else { Err("Accessibility could not close the captured window") }
                }
            }
            _ => Err("Accessibility could not identify a unique captured window"),
        };
        CFRelease(windows);
        result?;
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1200);
    loop {
        match observe_exact_window(pid, window_id) {
            Some(false) => return Ok(Some(true)),
            observed if std::time::Instant::now() >= deadline => return Ok(observed.map(|_| false)),
            _ => std::thread::sleep(std::time::Duration::from_millis(80)),
        }
    }
}

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_AX_VALUE_TYPE_CG_POINT: i32 = 1;
const K_AX_VALUE_TYPE_CG_SIZE: i32 = 2;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRetain(cf: *const c_void) -> *const c_void;
    fn CFStringGetCString(
        the_string: *const c_void,
        buffer: *mut i8,
        buffer_size: isize,
        encoding: u32,
    ) -> bool;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> *mut c_void;
    fn AXUIElementCreateApplication(pid: i32) -> *mut c_void;
    fn AXUIElementSetMessagingTimeout(element: *mut c_void, timeout_in_seconds: f32) -> i32;
    fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: *mut c_void,
        attribute: *const c_void,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementCopyElementAtPosition(
        application: *mut c_void,
        x: f32,
        y: f32,
        element: *mut *mut c_void,
    ) -> i32;
    fn AXUIElementSetAttributeValue(
        element: *mut c_void,
        attribute: *const c_void,
        value: *const c_void,
    ) -> i32;
    fn AXUIElementIsAttributeSettable(
        element: *mut c_void,
        attribute: *const c_void,
        settable: *mut bool,
    ) -> i32;
    fn AXUIElementPerformAction(element: *mut c_void, action: *const c_void) -> i32;
    fn AXValueCreate(the_type: i32, value_ptr: *const c_void) -> *mut c_void;
    fn AXValueGetValue(value: *const c_void, the_type: i32, value_ptr: *mut c_void) -> bool;
}

static AX_MANUAL_ACCESSIBILITY_PIDS: OnceLock<Mutex<std::collections::HashSet<i32>>> =
    OnceLock::new();

unsafe fn ensure_ax_manual_accessibility(app: *mut c_void, pid: i32) {
    if app.is_null() || pid <= 0 {
        return;
    }
    let cache = AX_MANUAL_ACCESSIBILITY_PIDS.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
    if let Ok(guard) = cache.lock() {
        if guard.contains(&pid) {
            return;
        }
    }
    let attr = cf_str(b"AXManualAccessibility\0");
    if !attr.is_null() {
        let _ = AXUIElementSetAttributeValue(app, attr, kCFBooleanTrue);
        CFRelease(attr);
    }
    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 256 {
            guard.clear();
        }
        guard.insert(pid);
    }
}

unsafe fn cf_str(name: &[u8]) -> *const c_void {
    CFStringCreateWithCString(
        std::ptr::null(),
        name.as_ptr() as *const i8,
        K_CF_STRING_ENCODING_UTF8,
    )
}

unsafe fn ax_copy_string_attr(el: *mut c_void, attr_bytes: &[u8]) -> Option<String> {
    if el.is_null() {
        return None;
    }
    let attr = cf_str(attr_bytes);
    if attr.is_null() {
        return None;
    }
    let mut val: *const c_void = std::ptr::null();
    let err = AXUIElementCopyAttributeValue(el, attr, &mut val);
    CFRelease(attr);
    if err != 0 || val.is_null() {
        return None;
    }
    let mut buf = [0i8; 256];
    let ok = CFStringGetCString(val, buf.as_mut_ptr(), buf.len() as isize, K_CF_STRING_ENCODING_UTF8);
    CFRelease(val);
    if !ok {
        return None;
    }
    let cstr = std::ffi::CStr::from_ptr(buf.as_ptr());
    Some(cstr.to_string_lossy().into_owned())
}

unsafe fn ax_bool_attr(el: *mut c_void, attr_bytes: &[u8]) -> Option<bool> {
    if el.is_null() {
        return None;
    }
    let attr = cf_str(attr_bytes);
    if attr.is_null() {
        return None;
    }
    let mut val: *const c_void = std::ptr::null();
    let err = AXUIElementCopyAttributeValue(el, attr, &mut val);
    CFRelease(attr);
    if err == 0 && !val.is_null() {
        let value = if val == kCFBooleanTrue { Some(true) }
            else if val == kCFBooleanFalse { Some(false) }
            else { None };
        CFRelease(val);
        return value;
    }
    None
}

unsafe fn ax_is_attr_settable(el: *mut c_void, attr_bytes: &[u8]) -> bool {
    if el.is_null() {
        return false;
    }
    let attr = cf_str(attr_bytes);
    if attr.is_null() {
        return false;
    }
    let mut settable = false;
    let err = AXUIElementIsAttributeSettable(el, attr, &mut settable);
    CFRelease(attr);
    err == 0 && settable
}

const FOCUSED_EDITOR_FALLBACK_PADDING: (f64, f64) = (24.0, 64.0);

fn point_in_padded_rect(
    px: f64,
    py: f64,
    rect: (f64, f64, f64, f64),
    pad_x: f64,
    pad_y: f64,
) -> bool {
    let (x, y, w, h) = rect;
    px >= x - pad_x && px < x + w + pad_x && py >= y - pad_y && py < y + h + pad_y
}

#[test]
fn focused_editor_fallback_padding_covers_composer_card_without_matching_distant_clicks() {
    let antigravity_textarea = (278.0, 1945.0, 593.0, 40.0);
    let (pad_x, pad_y) = FOCUSED_EDITOR_FALLBACK_PADDING;
    assert!(point_in_padded_rect(280.0, 2020.0, antigravity_textarea, pad_x, pad_y));
    assert!(point_in_padded_rect(260.0, 1955.0, antigravity_textarea, pad_x, pad_y));
    assert!(!point_in_padded_rect(253.0, 1955.0, antigravity_textarea, pad_x, pad_y));
    assert!(!point_in_padded_rect(350.0, 1800.0, antigravity_textarea, pad_x, pad_y));
    assert!(!point_in_padded_rect(350.0, 2050.0, antigravity_textarea, pad_x, pad_y));
}

#[test]
fn editor_hit_excludes_adjacent_controls() {
    let rect = (40., 100., 120., 32.);
    assert!(point_in_rect(40., 100., rect));
    assert!(!point_in_rect(39., 108., rect));
    assert!(!point_in_rect(160., 108., rect));
    assert!(!point_in_rect(42., 132., rect));
    for role in ["AXButton", "AXLink", "AXCheckBox", "AXMenuItem", "AXTextField", "AXWindow"] {
        assert!(!can_inherit_editor(role));
    }
    assert!(can_inherit_editor("AXStaticText"));
    assert!(can_inherit_editor("AXGroup"));
}

#[test]
fn editable_hit_requires_explicit_write_support_and_rejects_read_only_elements() {
    let editable_hit = |roles: &'static [&'static str], role: &str, enabled, read_only, editable, value, selected| {
        authorize_editor(roles, role, || (enabled, read_only, editable, value, selected))
    };
    let role = "AXGroup";
    assert!(editable_hit(EDITOR_ROLES, role, None, None, Some(true), false, false));
    assert!(editable_hit(EDITOR_ROLES, role, None, None, None, false, true));
    assert!(editable_hit(EDITOR_ROLES, "AXTextField", Some(true), None, None, true, false));
    for other in ["AXButton", "AXWebArea", "AXStaticText"] {
        assert!(!editable_hit(EDITOR_ROLES, other, Some(true), None, Some(true), true, true));
    }
    assert!(!editable_hit(EDITOR_ROLES, role, None, None, None, false, false));
    assert!(!editable_hit(EDITOR_ROLES, role, Some(false), None, None, true, true));
    assert!(!editable_hit(EDITOR_ROLES, role, None, Some(true), None, true, true));
    assert!(!editable_hit(EDITOR_ROLES, role, None, None, Some(false), true, true));
    const DUP_ROLES: &[&str] = &["AXGroup", "AXGroup"];
    assert!(!editable_hit(DUP_ROLES, role, None, None, Some(true), true, true));
}

use crate::input_policy_chips::{
    can_mac_inherit_editor, is_mac_editor_role, mac_editable_hit_chips,
    mac_focused_fallback_chips, mac_window_focus_chips, pack_fixed_str,
    MacEditableHitColdPolicy, MacEditableHitInput, MacFocusedFallbackInput, MacWindowFocusInput,
    DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY, DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY,
    DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY, MAC_EDITOR_DESCENDANTS,
    MAC_EDITOR_ROLES as EDITOR_ROLES,
};
use pipeline_runtime::ontology::CompositeChip;

fn authorize_editor(
    roles: &'static [&'static str], role: &str,
    attributes: impl Fn() -> (Option<bool>, Option<bool>, Option<bool>, bool, bool),
) -> bool {
    let cold = MacEditableHitColdPolicy {
        editor_roles: roles,
        descendant_roles: MAC_EDITOR_DESCENDANTS,
    };
    // Only query the remote AX process for a recognized editor role.
    if !is_mac_editor_role(&cold, role) {
        return false;
    }
    let (enabled, read_only, editable, value_writable, selected_text_writable) = attributes();
    let (role_buf, role_len) = pack_fixed_str(role);
    mac_editable_hit_chips()
        .run(
            &cold,
            MacEditableHitInput {
                role_buf,
                role_len,
                enabled,
                read_only,
                editable,
                value_writable,
                selected_text_writable,
            },
        )
        .unwrap_or(false)
}

fn can_inherit_editor(role: &str) -> bool {
    can_mac_inherit_editor(&DEFAULT_MAC_EDITABLE_HIT_COLD_POLICY, role)
}

unsafe fn ax_is_editable_input(el: *mut c_void, role: &str) -> bool {
    // Replacing AXSelectedText writes text. Setting AXSelectedTextRange only
    // moves the selection, including in read-only documents.
    authorize_editor(EDITOR_ROLES, role, || (
        ax_bool_attr(el, b"AXEnabled\0"),
        ax_bool_attr(el, b"AXReadOnly\0"),
        ax_bool_attr(el, b"AXEditable\0"),
        ax_is_attr_settable(el, b"AXValue\0"),
        ax_is_attr_settable(el, b"AXSelectedText\0"),
    ))
}

unsafe fn ax_hit_or_parent_editable_rect(
    hit_el: *mut c_void,
    screen_x: f64,
    screen_y: f64,
) -> Option<(f64, f64, f64, f64)> {
    ax_hit_or_parent_editable_rect_padded(hit_el, screen_x, screen_y, 0.0, 0.0)
}

unsafe fn ax_hit_or_parent_editable_rect_padded(
    hit_el: *mut c_void,
    screen_x: f64,
    screen_y: f64,
    pad_x: f64,
    pad_y: f64,
) -> Option<(f64, f64, f64, f64)> {
    let mut cur = hit_el;
    let mut retained_parent: *mut c_void = std::ptr::null_mut();
    let mut result = None;
    // Chromium can nest static text and multiple groups inside a composer.
    const MAX_HIT_DEPTH: usize = 8;
    for depth in 0..MAX_HIT_DEPTH {
        if cur.is_null() {
            break;
        }
        let Some(role) = ax_copy_string_attr(cur, b"AXRole\0") else { break; };
        if ax_is_editable_input(cur, &role) {
            result = ax_element_rect(cur)
                .filter(|rect| point_in_padded_rect(screen_x, screen_y, *rect, pad_x, pad_y));
            break;
        }
        if depth + 1 == MAX_HIT_DEPTH || !can_inherit_editor(&role) {
            break;
        }
        let attr_parent = cf_str(b"AXParent\0");
        let mut parent_val: *const c_void = std::ptr::null();
        let ok = !attr_parent.is_null()
            && AXUIElementCopyAttributeValue(cur, attr_parent, &mut parent_val) == 0
            && !parent_val.is_null();
        if !attr_parent.is_null() {
            CFRelease(attr_parent);
        }
        if !retained_parent.is_null() {
            CFRelease(retained_parent as *const c_void);
            retained_parent = std::ptr::null_mut();
        }
        if !ok {
            break;
        }
        retained_parent = parent_val as *mut c_void;
        cur = retained_parent;
    }
    if !retained_parent.is_null() {
        CFRelease(retained_parent as *const c_void);
    }
    result
}

unsafe fn ax_element_rect(el: *mut c_void) -> Option<(f64, f64, f64, f64)> {
    if el.is_null() {
        return None;
    }
    let attr_pos = cf_str(b"AXPosition\0");
    let attr_size = cf_str(b"AXSize\0");
    let mut pos_val: *const c_void = std::ptr::null();
    let mut size_val: *const c_void = std::ptr::null();
    let ok_pos = !attr_pos.is_null()
        && AXUIElementCopyAttributeValue(el, attr_pos, &mut pos_val) == 0
        && !pos_val.is_null();
    let ok_size = !attr_size.is_null()
        && AXUIElementCopyAttributeValue(el, attr_size, &mut size_val) == 0
        && !size_val.is_null();
    if !attr_pos.is_null() {
        CFRelease(attr_pos);
    }
    if !attr_size.is_null() {
        CFRelease(attr_size);
    }
    let mut pt = CGPoint::default();
    let mut sz = CGSize::default();
    let parsed = ok_pos
        && ok_size
        && AXValueGetValue(pos_val, K_AX_VALUE_TYPE_CG_POINT, &mut pt as *mut CGPoint as *mut c_void)
        && AXValueGetValue(size_val, K_AX_VALUE_TYPE_CG_SIZE, &mut sz as *mut CGSize as *mut c_void);
    if !pos_val.is_null() {
        CFRelease(pos_val);
    }
    if !size_val.is_null() {
        CFRelease(size_val);
    }
    if parsed && sz.width > 4.0 && sz.height > 4.0 {
        Some((pt.x, pt.y, sz.width, sz.height))
    } else {
        None
    }
}

fn store_remembered_input_from_screen_pt(pid: i32, window_id: u32, sx: f64, sy: f64) {
    crate::store_remembered_input_point(pid, window_id, sx, sy, get_window_bounds(window_id));
}

unsafe fn post_click_at(x: f64, y: f64) {
    let src = CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE);
    let pt = CGPoint { x, y };
    let down = CGEventCreateMouseEvent(src, K_CG_EVENT_LEFT_MOUSE_DOWN, pt, K_CG_MOUSE_BUTTON_LEFT);
    let up = CGEventCreateMouseEvent(src, K_CG_EVENT_LEFT_MOUSE_UP, pt, K_CG_MOUSE_BUTTON_LEFT);
    if !down.is_null() {
        CGEventPost(K_CG_HID_EVENT_TAP, down);
        CFRelease(down);
    }
    std::thread::sleep(std::time::Duration::from_millis(18));
    if !up.is_null() {
        CGEventPost(K_CG_HID_EVENT_TAP, up);
        CFRelease(up);
    }
    if !src.is_null() {
        CFRelease(src);
    }
}

fn allows_focused_editor_fallback(hit_role: Option<&str>) -> bool {
    let (has_role, role_buf, role_len) = match hit_role {
        Some(role) => {
            let (buf, len) = pack_fixed_str(role);
            (true, buf, len)
        }
        None => (false, [0u8; 32], 0),
    };
    mac_focused_fallback_chips()
        .run(
            &DEFAULT_MAC_FOCUSED_FALLBACK_COLD_POLICY,
            MacFocusedFallbackInput {
                has_role,
                role_buf,
                role_len,
            },
        )
        .unwrap_or(false)
}

#[test]
fn focused_fallback_only_allows_opaque_containers() {
    assert!(allows_focused_editor_fallback(None));
    for allowed in ["AXWindow", "AXWebArea", "AXScrollArea", "AXGroup", "AXUnknown"] {
        assert!(allows_focused_editor_fallback(Some(allowed)), "{allowed}");
    }
    for blocked in ["AXButton", "AXLink", "AXCheckBox", "AXMenuItem", "AXToolbar"] {
        assert!(!allows_focused_editor_fallback(Some(blocked)), "{blocked}");
    }
}

pub fn remember_clicked_input_box(pid: i32, window_id: u32, screen_x: f64, screen_y: f64) -> bool {
    unsafe {
        let effective_pid = if pid > 0 {
            pid
        } else {
            match frontmost_focused_pid() {
                Some(p) => p,
                None => return false,
            }
        };
        let app = AXUIElementCreateApplication(effective_pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.25);
        ensure_ax_manual_accessibility(app, effective_pid);
        let mut remembered = false;
        let mut hit_role: Option<String> = None;
        let mut hit_el: *mut c_void = std::ptr::null_mut();
        if AXUIElementCopyElementAtPosition(app, screen_x as f32, screen_y as f32, &mut hit_el) == 0
            && !hit_el.is_null()
        {
            hit_role = ax_copy_string_attr(hit_el, b"AXRole\0");
            if ax_hit_or_parent_editable_rect(hit_el, screen_x, screen_y).is_some() {
                if pid > 0 && window_id > 0 {
                    store_remembered_input_from_screen_pt(pid, window_id, screen_x, screen_y);
                }
                remembered = true;
            }
            CFRelease(hit_el as *const c_void);
        }
        // Only fall back to AXFocusedUIElement when hit-testing failed or landed on
        // an opaque container wrapper AND the focused element is strictly editable
        // with its bounding rect containing the exact clicked point.
        if !remembered && allows_focused_editor_fallback(hit_role.as_deref()) {
            let attr_focused = cf_str(b"AXFocusedUIElement\0");
            if !attr_focused.is_null() {
                let mut focused_el: *const c_void = std::ptr::null();
                if AXUIElementCopyAttributeValue(app, attr_focused, &mut focused_el) == 0
                    && !focused_el.is_null()
                {
                    if ax_hit_or_parent_editable_rect_padded(
                        focused_el as *mut c_void,
                        screen_x,
                        screen_y,
                        FOCUSED_EDITOR_FALLBACK_PADDING.0,
                        FOCUSED_EDITOR_FALLBACK_PADDING.1,
                    )
                    .is_some()
                    {
                        if pid > 0 && window_id > 0 {
                            store_remembered_input_from_screen_pt(pid, window_id, screen_x, screen_y);
                        }
                        remembered = true;
                    }
                    CFRelease(focused_el);
                }
                CFRelease(attr_focused);
            }
        }
        CFRelease(app as *const c_void);
        remembered
    }
}

unsafe fn frontmost_focused_pid() -> Option<i32> {
    let sys = AXUIElementCreateSystemWide();
    if sys.is_null() {
        return None;
    }
    let attr = cf_str(b"AXFocusedApplication\0");
    let mut app_val: *const c_void = std::ptr::null();
    let ok = !attr.is_null()
        && AXUIElementCopyAttributeValue(sys, attr, &mut app_val) == 0
        && !app_val.is_null();
    if !attr.is_null() {
        CFRelease(attr);
    }
    CFRelease(sys as *const c_void);
    if !ok {
        return None;
    }
    let mut pid: i32 = 0;
    let got_pid = AXUIElementGetPid(app_val, &mut pid) == 0 && pid > 0;
    CFRelease(app_val);
    if got_pid { Some(pid) } else { None }
}

extern "C" {
    fn proc_pidpath(pid: i32, buffer: *mut u8, buffersize: u32) -> i32;
}

pub fn process_path_for_pid(pid: i32) -> Option<String> {
    if pid <= 0 {
        return None;
    }
    let mut buf = [0u8; 4096];
    let len = unsafe { proc_pidpath(pid, buf.as_mut_ptr(), buf.len() as u32) };
    if len <= 0 {
        return None;
    }
    let slice = &buf[..(len as usize).min(buf.len())];
    std::str::from_utf8(slice)
        .ok()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub fn frontmost_app_pid() -> Option<i32> {
    unsafe { frontmost_focused_pid() }
}

pub fn frontmost_focused_window() -> Option<(i32, u32)> {
    unsafe {
        let pid = frontmost_focused_pid()?;
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return Some((pid, 0));
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.05);
        let attr_focused_win = cf_str(b"AXFocusedWindow\0");
        let mut wid = 0u32;
        if !attr_focused_win.is_null() {
            let mut win = std::ptr::null();
            if AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win) == 0 && !win.is_null() {
                wid = ax_element_window_id(win).unwrap_or(0);
                CFRelease(win);
            }
            CFRelease(attr_focused_win);
        }
        CFRelease(app as *const c_void);
        Some((pid, wid))
    }
}

pub fn frontmost_process_path() -> Option<String> {
    let pid = unsafe { frontmost_focused_pid()? };
    process_path_for_pid(pid)
}

pub fn is_window_already_focused(pid: i32, window_id: u32) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe {
        let front = frontmost_focused_pid();
        if front != Some(pid) {
            return false;
        }
        if window_id == 0 {
            return true;
        }
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.05);
        let attr_focused_win = cf_str(b"AXFocusedWindow\0");
        let focused = already_focused(pid, window_id, front, || {
            let mut win = std::ptr::null();
            if attr_focused_win.is_null()
                || AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win) != 0
                || win.is_null()
            {
                return None;
            }
            let id = ax_element_window_id(win);
            CFRelease(win);
            id
        });
        if !attr_focused_win.is_null() {
            CFRelease(attr_focused_win);
        }
        CFRelease(app as *const c_void);
        focused
    }
}

pub fn ensure_text_input_focused(pid: i32, window_id: u32) -> bool {
    if pid <= 0 {
        return false;
    }
    // Fast-path: when the target window is already frontmost, skip extra AX focus IPC
    // so live typing never stalls waiting on Accessibility queries.
    if is_window_already_focused(pid, window_id) {
        return true;
    }
    let _ = focus_specific_window(pid, window_id);
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.05);
        let attr_focused = cf_str(b"AXFocusedUIElement\0");
        let mut focused_el: *const c_void = std::ptr::null();
        let already_in_input = !attr_focused.is_null()
            && AXUIElementCopyAttributeValue(app, attr_focused, &mut focused_el) == 0
            && !focused_el.is_null()
            && {
                let el = focused_el as *mut c_void;
                let editable = ax_copy_string_attr(el, b"AXRole\0")
                    .is_some_and(|role| ax_is_editable_input(el, &role));
                if editable && window_id > 0 {
                    if let Some((x, y, w, h)) = ax_element_rect(focused_el as *mut c_void) {
                        store_remembered_input_from_screen_pt(pid, window_id, x + w * 0.5, y + h * 0.5);
                    }
                }
                CFRelease(focused_el);
                editable
            };
        if !attr_focused.is_null() {
            CFRelease(attr_focused);
        }
        CFRelease(app as *const c_void);
        if already_in_input {
            return true;
        }

        // Only retry the remembered input box coordinate; never run a 260-node AX-tree BFS
        // walk on the live typing path because Electron/Chromium apps can stall it for seconds.
        let target_pt = crate::resolve_remembered_input_point(pid, window_id, get_window_bounds(window_id));

        if let Some((cx, cy)) = target_pt {
            post_click_at(cx, cy);
            std::thread::sleep(std::time::Duration::from_millis(20));
            return true;
        }
        false
    }
}

unsafe fn find_primary_editable_input_in_window(pid: i32, window_id: u32) -> Option<(f64, f64)> {
    const MAX_NODES: usize = 180;
    const MAX_DEPTH: usize = 14;
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(120);
    let win_bounds = get_window_bounds(window_id)?;
    let (wx, wy, ww, wh) = win_bounds;
    let app = AXUIElementCreateApplication(pid);
    if app.is_null() {
        return None;
    }
    let _ = AXUIElementSetMessagingTimeout(app, 0.06);
    ensure_ax_manual_accessibility(app, pid);

    let attr_windows = cf_str(b"AXWindows\0");
    let attr_focused_win = cf_str(b"AXFocusedWindow\0");
    let attr_main_win = cf_str(b"AXMainWindow\0");
    let attr_children = cf_str(b"AXChildren\0");

    let mut root_win: *mut c_void = std::ptr::null_mut();
    if window_id > 0 && !attr_windows.is_null() {
        let mut windows_ref: *const c_void = std::ptr::null();
        if AXUIElementCopyAttributeValue(app, attr_windows, &mut windows_ref) == 0 && !windows_ref.is_null() {
            let count = CFArrayGetCount(windows_ref);
            for i in 0..count {
                let cand = CFArrayGetValueAtIndex(windows_ref, i) as *mut c_void;
                if ax_element_window_id(cand) == Some(window_id) {
                    CFRetain(cand as *const c_void);
                    root_win = cand;
                    break;
                }
            }
            CFRelease(windows_ref);
        }
    }
    if root_win.is_null() && !attr_focused_win.is_null() {
        let mut win_val: *const c_void = std::ptr::null();
        if AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win_val) == 0 && !win_val.is_null() {
            root_win = win_val as *mut c_void;
        }
    }
    if root_win.is_null() && !attr_main_win.is_null() {
        let mut win_val: *const c_void = std::ptr::null();
        if AXUIElementCopyAttributeValue(app, attr_main_win, &mut win_val) == 0 && !win_val.is_null() {
            root_win = win_val as *mut c_void;
        }
    }

    let mut best: Option<(i64, (f64, f64))> = None;
    if !root_win.is_null() && !attr_children.is_null() {
        let mut queue: std::collections::VecDeque<(*mut c_void, usize)> = std::collections::VecDeque::new();
        queue.push_back((root_win, 0));
        let mut visited = 0usize;
        while let Some((el, depth)) = queue.pop_front() {
            visited += 1;
            let keep_going = visited <= MAX_NODES && std::time::Instant::now() < deadline;
            if keep_going {
                if let Some(role) = ax_copy_string_attr(el, b"AXRole\0") {
                    if ax_is_editable_input(el, &role) {
                        if let Some(rect) = ax_element_rect(el) {
                            let (rx, ry, rw, rh) = rect;
                            let cx = rx + rw * 0.5;
                            let cy = ry + rh * 0.5;
                            let inside = rw >= 40.0
                                && rh >= 16.0
                                && cx >= wx
                                && cx <= wx + ww
                                && cy >= wy
                                && cy <= wy + wh;
                            if inside {
                                let score = crate::score_editable_candidate_in_window(rect, win_bounds, &role);
                                if best.is_none_or(|(prev_score, _)| score > prev_score) {
                                    best = Some((score, (cx, cy)));
                                }
                            }
                        }
                    }
                }
                if depth < MAX_DEPTH {
                    let mut children_val: *const c_void = std::ptr::null();
                    if AXUIElementCopyAttributeValue(el, attr_children, &mut children_val) == 0 && !children_val.is_null() {
                        let count = CFArrayGetCount(children_val);
                        for i in 0..count {
                            let child = CFArrayGetValueAtIndex(children_val, i) as *mut c_void;
                            if !child.is_null() {
                                CFRetain(child as *const c_void);
                                queue.push_back((child, depth + 1));
                            }
                        }
                        CFRelease(children_val);
                    }
                }
            }
            CFRelease(el as *const c_void);
        }
    }

    for value in [attr_children, attr_main_win, attr_focused_win, attr_windows, app as *const c_void] {
        if !value.is_null() {
            CFRelease(value);
        }
    }

    best.map(|(_, (cx, cy))| {
        if window_id > 0 {
            store_remembered_input_from_screen_pt(pid, window_id, cx, cy);
        }
        (cx, cy)
    })
}

/// Ensures an editable input box in `(pid, window_id)` is focused using the
/// declarative `INPUT_BOX_FOCUS_STRATEGY_RULES` table before paste or quick-text injection.
pub fn ensure_editable_input_box_focused(pid: i32, window_id: u32, allow_ax_discovery: bool) -> bool {
    if pid <= 0 {
        return false;
    }
    if !is_window_already_focused(pid, window_id) {
        let _ = focus_specific_window(pid, window_id);
    }
    let already_focused_editable = unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            false
        } else {
            let _ = AXUIElementSetMessagingTimeout(app, 0.05);
            let attr_focused = cf_str(b"AXFocusedUIElement\0");
            let mut focused_el: *const c_void = std::ptr::null();
            let editable = !attr_focused.is_null()
                && AXUIElementCopyAttributeValue(app, attr_focused, &mut focused_el) == 0
                && !focused_el.is_null()
                && {
                    let el = focused_el as *mut c_void;
                    let is_ed = ax_copy_string_attr(el, b"AXRole\0")
                        .is_some_and(|role| ax_is_editable_input(el, &role));
                    if is_ed && window_id > 0 {
                        if let Some((x, y, w, h)) = ax_element_rect(el) {
                            store_remembered_input_from_screen_pt(pid, window_id, x + w * 0.5, y + h * 0.5);
                        }
                    }
                    CFRelease(focused_el);
                    is_ed
                };
            if !attr_focused.is_null() {
                CFRelease(attr_focused);
            }
            CFRelease(app as *const c_void);
            editable
        }
    };
    let bounds = get_window_bounds(window_id);
    let verified_pt = crate::resolve_verified_remembered_input_point(pid, window_id, bounds);
    let discovered_pt = if !already_focused_editable && verified_pt.is_none() && allow_ax_discovery {
        unsafe { find_primary_editable_input_in_window(pid, window_id) }
    } else {
        None
    };
    let last_click_pt = crate::resolve_last_window_click_point(pid, window_id, bounds);
    let action = crate::decide_input_box_focus_action(
        already_focused_editable,
        verified_pt.is_some(),
        discovered_pt.is_some(),
        last_click_pt.is_some(),
    );
    match action {
        crate::InputBoxFocusAction::KeepFocusedEditable => true,
        crate::InputBoxFocusAction::ClickRememberedEditable => {
            let Some((cx, cy)) = verified_pt else { return false; };
            unsafe { post_click_at(cx, cy); }
            std::thread::sleep(std::time::Duration::from_millis(25));
            true
        }
        crate::InputBoxFocusAction::ClickDiscoveredEditable => {
            let Some((cx, cy)) = discovered_pt else { return false; };
            unsafe { post_click_at(cx, cy); }
            std::thread::sleep(std::time::Duration::from_millis(25));
            true
        }
        crate::InputBoxFocusAction::ClickLastWindowPoint => {
            let Some((cx, cy)) = last_click_pt else { return false; };
            unsafe { post_click_at(cx, cy); }
            std::thread::sleep(std::time::Duration::from_millis(25));
            true
        }
        crate::InputBoxFocusAction::NoInputPointFound => false,
    }
}

/// Clicks the remembered or discovered editable input box for `(pid, window_id)` before pasting.
pub fn focus_remembered_input_box(pid: i32, window_id: u32) -> bool {
    ensure_editable_input_box_focused(pid, window_id, true)
}

fn already_focused(pid: i32, window_id: u32, front: Option<i32>, read_window: impl FnOnce() -> Option<u32>) -> bool {
    let same_app = front == Some(pid);
    let has_window_id = window_id != 0;
    let window_matches = same_app && has_window_id && read_window() == Some(window_id);
    mac_window_focus_chips()
        .run(
            &DEFAULT_MAC_WINDOW_FOCUS_COLD_POLICY,
            MacWindowFocusInput {
                same_app,
                has_window_id,
                window_matches,
            },
        )
        .unwrap_or(false)
}

#[test]
fn skip_raise_requires_the_exact_front_window() {
    assert!(already_focused(7, 23, Some(7), || Some(23)));
    assert!(!already_focused(7, 23, Some(7), || Some(24)));
    assert!(!already_focused(7, 23, Some(7), || None));
    assert!(!already_focused(7, 23, Some(9), || panic!("background AX query")));
    assert!(already_focused(7, 0, Some(7), || panic!("app-only AX query")));
}

fn activate_running_app(pid: i32) {
    #[link(name = "AppKit", kind = "framework")]
    #[link(name = "objc", kind = "dylib")]
    extern "C" {
        fn objc_getClass(name: *const std::ffi::c_char) -> *const c_void;
        fn sel_registerName(name: *const std::ffi::c_char) -> *const c_void;
        fn objc_msgSend();
        fn objc_autoreleasePoolPush() -> *mut c_void;
        fn objc_autoreleasePoolPop(pool: *mut c_void);
    }
    struct AutoreleasePoolGuard(*mut c_void);
    impl Drop for AutoreleasePoolGuard {
        fn drop(&mut self) {
            unsafe {
                objc_autoreleasePoolPop(self.0);
            }
        }
    }
    if pid <= 0 {
        return;
    }
    unsafe {
        let _pool = AutoreleasePoolGuard(objc_autoreleasePoolPush());
        let cls = objc_getClass(b"NSRunningApplication\0".as_ptr().cast());
        if cls.is_null() {
            return;
        }
        let sel_lookup = sel_registerName(b"runningApplicationWithProcessIdentifier:\0".as_ptr().cast());
        let sel_activate = sel_registerName(b"activateWithOptions:\0".as_ptr().cast());
        let msg_lookup: unsafe extern "C" fn(*const c_void, *const c_void, i32) -> *const c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        let app_obj = msg_lookup(cls, sel_lookup, pid);
        if app_obj.is_null() {
            return;
        }
        // NSApplicationActivateIgnoringOtherApps = 1 << 1 = 2
        let msg_activate: unsafe extern "C" fn(*const c_void, *const c_void, usize) -> bool =
            std::mem::transmute(objc_msgSend as *const c_void);
        let _ = msg_activate(app_obj, sel_activate, 2);
    }
}

pub fn focus_specific_window(pid: i32, window_id: u32) -> bool {
    if pid <= 0 {
        return false;
    }
    activate_running_app(pid);
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.25);
        let attr_focused_win = cf_str(b"AXFocusedWindow\0");
        let attr_main_win = cf_str(b"AXMainWindow\0");
        // Reasserting AXMain/AXFocused can disturb an editor's active text field.
        let confirmed = |sole_window: bool| already_focused(pid, window_id, frontmost_focused_pid(), || {
            let mut win = std::ptr::null();
            if !attr_focused_win.is_null()
                && AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win) == 0
                && !win.is_null()
            {
                let id = ax_element_window_id(win);
                CFRelease(win);
                if id.is_some() {
                    return id;
                }
            }
            if !attr_main_win.is_null()
                && AXUIElementCopyAttributeValue(app, attr_main_win, &mut win) == 0
                && !win.is_null()
            {
                let id = ax_element_window_id(win);
                CFRelease(win);
                if id.is_some() {
                    return id;
                }
            }
            sole_window.then_some(window_id)
        });
        if confirmed(false) {
            if !attr_focused_win.is_null() { CFRelease(attr_focused_win); }
            if !attr_main_win.is_null() { CFRelease(attr_main_win); }
            CFRelease(app as *const c_void);
            return true;
        }
        let attr_windows = cf_str(b"AXWindows\0");
        let attr_main = cf_str(b"AXMain\0");
        let attr_focused = cf_str(b"AXFocused\0");
        let action_raise = cf_str(b"AXRaise\0");

        let mut windows_ref: *const c_void = std::ptr::null();
        let mut target_win: *mut c_void = std::ptr::null_mut();
        let mut window_count: isize = 0;
        if window_id > 0
            && !attr_windows.is_null()
            && AXUIElementCopyAttributeValue(app, attr_windows, &mut windows_ref) == 0
            && !windows_ref.is_null()
        {
            window_count = CFArrayGetCount(windows_ref);
            for i in 0..window_count {
                let cand = CFArrayGetValueAtIndex(windows_ref, i) as *mut c_void;
                if ax_element_window_id(cand) == Some(window_id) {
                    target_win = cand;
                    break;
                }
            }
        }
        let sole_window = window_count == 1 && !target_win.is_null();

        if window_id > 0 && target_win.is_null() {
            for value in [windows_ref, attr_windows, attr_focused_win, attr_main_win, attr_main, attr_focused, action_raise, app as *const c_void] {
                if !value.is_null() { CFRelease(value); }
            }
            return false;
        }
        let attr_frontmost = cf_str(b"AXFrontmost\0");
        let mut ok = false;
        if !attr_frontmost.is_null() {
            ok = AXUIElementSetAttributeValue(app, attr_frontmost, kCFBooleanTrue) == 0;
        }
        if !target_win.is_null() {
            if !attr_main.is_null() {
                let _ = AXUIElementSetAttributeValue(target_win, attr_main, kCFBooleanTrue);
            }
            if !attr_focused.is_null() {
                let _ = AXUIElementSetAttributeValue(target_win, attr_focused, kCFBooleanTrue);
            }
            if !action_raise.is_null() {
                let _ = AXUIElementPerformAction(target_win, action_raise);
            }
            ok = true;
        } else if !attr_focused_win.is_null() && !action_raise.is_null() {
            let mut win_val: *const c_void = std::ptr::null();
            if AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win_val) == 0
                && !win_val.is_null()
            {
                let _ = AXUIElementPerformAction(win_val as *mut c_void, action_raise);
                CFRelease(win_val);
            }
        }

        // AXRaise can return before the front window actually changes. A
        // sibling window has the same PID and must never receive this grant.
        let mut ready = confirmed(sole_window);
        if ok && !ready {
            for iter in 0..16 {
                if iter == 4 {
                    if !attr_frontmost.is_null() {
                        let _ = AXUIElementSetAttributeValue(app, attr_frontmost, kCFBooleanTrue);
                    }
                    if !target_win.is_null() && !action_raise.is_null() {
                        let _ = AXUIElementPerformAction(target_win, action_raise);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
                ready = confirmed(sole_window);
                if ready { break; }
            }
        }
        if !attr_frontmost.is_null() {
            CFRelease(attr_frontmost);
        }
        if !windows_ref.is_null() {
            CFRelease(windows_ref);
        }
        if !attr_windows.is_null() {
            CFRelease(attr_windows);
        }
        if !attr_focused_win.is_null() {
            CFRelease(attr_focused_win);
        }
        if !attr_main_win.is_null() {
            CFRelease(attr_main_win);
        }
        if !attr_main.is_null() {
            CFRelease(attr_main);
        }
        if !attr_focused.is_null() {
            CFRelease(attr_focused);
        }
        if !action_raise.is_null() {
            CFRelease(action_raise);
        }
        CFRelease(app as *const c_void);
        ready
    }
}

pub fn focus_app_window(pid: i32) -> bool {
    focus_specific_window(pid, 0)
}

pub fn resize_app_window(pid: i32, width: f64, height: f64) -> bool {
    if pid <= 0 || !width.is_finite() || !height.is_finite() || width < 120.0 || height < 120.0 {
        return false;
    }
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.25);
        // Activate target application first so AXFocusedWindow / AXSize operate on the selected app.
        let attr_frontmost = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXFrontmost\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        if !attr_frontmost.is_null() {
            let _ = AXUIElementSetAttributeValue(app, attr_frontmost, kCFBooleanTrue);
            CFRelease(attr_frontmost);
        }
        let action_raise = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXRaise\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        let attr_focused = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXFocusedWindow\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        let attr_windows = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXWindows\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        let attr_size = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXSize\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );

        let mut target_win: *const c_void = std::ptr::null();
        let mut focused_val: *const c_void = std::ptr::null();
        if !attr_focused.is_null()
            && AXUIElementCopyAttributeValue(app, attr_focused, &mut focused_val) == 0
            && !focused_val.is_null()
        {
            target_win = focused_val;
        } else if !attr_windows.is_null() {
            let mut windows_val: *const c_void = std::ptr::null();
            if AXUIElementCopyAttributeValue(app, attr_windows, &mut windows_val) == 0
                && !windows_val.is_null()
            {
                if CFArrayGetCount(windows_val) > 0 {
                    target_win = CFArrayGetValueAtIndex(windows_val, 0);
                }
                if !target_win.is_null() {
                    // Retain via focused_val-free path: use directly before releasing windows_val
                    if !action_raise.is_null() {
                        let _ = AXUIElementPerformAction(target_win as *mut c_void, action_raise);
                    }
                    let size = CGSize { width, height };
                    let ax_size = AXValueCreate(K_AX_VALUE_TYPE_CG_SIZE, &size as *const CGSize as *const c_void);
                    let ok = if !ax_size.is_null() && !attr_size.is_null() {
                        let res = AXUIElementSetAttributeValue(target_win as *mut c_void, attr_size, ax_size) == 0;
                        CFRelease(ax_size);
                        res
                    } else {
                        false
                    };
                    CFRelease(windows_val);
                    if !action_raise.is_null() { CFRelease(action_raise); }
                    if !attr_focused.is_null() { CFRelease(attr_focused); }
                    if !attr_windows.is_null() { CFRelease(attr_windows); }
                    if !attr_size.is_null() { CFRelease(attr_size); }
                    CFRelease(app);
                    return ok;
                }
                CFRelease(windows_val);
            }
        }

        let ok = if !target_win.is_null() && !attr_size.is_null() {
            if !action_raise.is_null() {
                let _ = AXUIElementPerformAction(target_win as *mut c_void, action_raise);
            }
            let size = CGSize { width, height };
            let ax_size = AXValueCreate(K_AX_VALUE_TYPE_CG_SIZE, &size as *const CGSize as *const c_void);
            let res = if !ax_size.is_null() {
                let r = AXUIElementSetAttributeValue(target_win as *mut c_void, attr_size, ax_size) == 0;
                CFRelease(ax_size);
                r
            } else {
                false
            };
            CFRelease(target_win);
            res
        } else {
            false
        };

        if !action_raise.is_null() { CFRelease(action_raise); }
        if !attr_focused.is_null() { CFRelease(attr_focused); }
        if !attr_windows.is_null() { CFRelease(attr_windows); }
        if !attr_size.is_null() { CFRelease(attr_size); }
        CFRelease(app);
        ok
    }
}

/// Move and resize the target application's primary/focused window to `(x, y, width, height)`
/// in global display coordinates (e.g., onto a Virtual Display stage) and raise it.
pub fn set_window_bounds(pid: i32, x: f64, y: f64, width: f64, height: f64) -> bool {
    set_window_bounds_for_window(pid, 0, x, y, width, height)
}

pub fn set_window_bounds_for_window(
    pid: i32,
    window_id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    if pid <= 0
        || !x.is_finite()
        || !y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || width < 120.0
        || height < 120.0
    {
        return false;
    }
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let _ = AXUIElementSetMessagingTimeout(app, 0.25);
        let attr_focused = cf_str(b"AXFocusedWindow\0");
        let attr_windows = cf_str(b"AXWindows\0");
        let attr_pos = cf_str(b"AXPosition\0");
        let attr_size = cf_str(b"AXSize\0");

        let mut target_win: *const c_void = std::ptr::null();
        let mut owned_val: *const c_void = std::ptr::null();
        let mut windows_val: *const c_void = std::ptr::null();

        // When window_id is known, match the exact AXWindow by CGWindowID first (`_AXUIElementGetWindow`)
        // so stacked siblings with identical bounds are never confused.
        if window_id > 0
            && !attr_windows.is_null()
            && AXUIElementCopyAttributeValue(app, attr_windows, &mut windows_val) == 0
            && !windows_val.is_null()
        {
            let count = CFArrayGetCount(windows_val);
            for idx in 0..count {
                let cand = CFArrayGetValueAtIndex(windows_val, idx);
                if !cand.is_null() && ax_element_window_id(cand) == Some(window_id) {
                    target_win = cand;
                    break;
                }
            }
        }

        if window_id == 0 && target_win.is_null()
            && !attr_focused.is_null()
            && AXUIElementCopyAttributeValue(app, attr_focused, &mut owned_val) == 0
            && !owned_val.is_null()
        {
            target_win = owned_val;
        } else if window_id == 0 && target_win.is_null() {
            if windows_val.is_null() && !attr_windows.is_null() {
                let _ = AXUIElementCopyAttributeValue(app, attr_windows, &mut windows_val);
            }
            if !windows_val.is_null() && CFArrayGetCount(windows_val) > 0 {
                target_win = CFArrayGetValueAtIndex(windows_val, 0);
            }
        }

        let mut ok = false;
        if !target_win.is_null() {
            let pt = CGPoint { x, y };
            let sz = CGSize { width, height };
            let ax_pos = AXValueCreate(K_AX_VALUE_TYPE_CG_POINT, &pt as *const CGPoint as *const c_void);
            let ax_size = AXValueCreate(K_AX_VALUE_TYPE_CG_SIZE, &sz as *const CGSize as *const c_void);
            let mut moved = false;
            let mut resized = false;
            // Move window to target origin FIRST so macOS does not clamp AXSize against the
            // right/bottom display edge when resizing from an old near-edge position.
            if !ax_pos.is_null() && !attr_pos.is_null() {
                moved = AXUIElementSetAttributeValue(target_win as *mut c_void, attr_pos, ax_pos) == 0;
            }
            // AppKit can cancel an animated move when AXSize arrives at the old
            // origin. Wait only while the exact window is still moving into place.
            if moved && window_id != 0 {
                let deadline = std::time::Instant::now() + std::time::Duration::from_millis(400);
                while let Some((left, top, _, _)) = get_window_bounds(window_id) {
                    if ((left - x).abs() <= 1.0 && (top - y).abs() <= 1.0)
                        || std::time::Instant::now() >= deadline
                    {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(16));
                }
            }
            if !ax_size.is_null() && !attr_size.is_null() {
                resized = AXUIElementSetAttributeValue(target_win as *mut c_void, attr_size, ax_size) == 0;
            }
            // Re-pin top-left origin if AppKit/Electron anchored resize to bottom-left.
            if resized && moved && window_id != 0 && !ax_pos.is_null() && !attr_pos.is_null() {
                if let Some((left, top, _, _)) = get_window_bounds(window_id) {
                    if (left - x).abs() > 1.0 || (top - y).abs() > 1.0 {
                        let _ = AXUIElementSetAttributeValue(target_win as *mut c_void, attr_pos, ax_pos);
                    }
                }
            }
            if !ax_pos.is_null() { CFRelease(ax_pos); }
            if !ax_size.is_null() { CFRelease(ax_size); }
            ok = moved || resized;
        }

        if !owned_val.is_null() { CFRelease(owned_val); }
        if !windows_val.is_null() { CFRelease(windows_val); }
        if !attr_focused.is_null() { CFRelease(attr_focused); }
        if !attr_windows.is_null() { CFRelease(attr_windows); }
        if !attr_pos.is_null() { CFRelease(attr_pos); }
        if !attr_size.is_null() { CFRelease(attr_size); }
        CFRelease(app);
        ok
    }
}

pub fn maximize_window_on_bounds(
    pid: i32,
    window_id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> bool {
    let moved = set_window_bounds_for_window(pid, window_id, x, y, width, height);
    if moved && window_id > 0 {
        std::thread::sleep(std::time::Duration::from_millis(40));
        if let Some((left, top, cur_w, cur_h)) = get_window_bounds(window_id) {
            let needs_retry = (left - x).abs() > 8.0
                || (top - y).abs() > 8.0
                || (cur_w - width).abs() > 8.0
                || (cur_h - height).abs() > 8.0;
            if needs_retry {
                return set_window_bounds_for_window(pid, window_id, x, y, width, height);
            }
        }
    }
    moved
}

#[cfg(test)]
mod autorelease_pool_red_tests {
    #[test]
    fn activate_running_app_wraps_objc_calls_in_autorelease_pool() {
        let src = include_str!("ax_window.rs");
        let marker = "fn activate_running_app(pid: i32)";
        let start = src.find(marker).expect("activate_running_app must exist");
        let slice = &src[start..src.len().min(start + 1200)];
        assert!(slice.contains("objc_autoreleasePoolPush"));
        assert!(slice.contains("objc_autoreleasePoolPop"));
        assert!(slice.contains("impl Drop for AutoreleasePoolGuard"));
    }
}
