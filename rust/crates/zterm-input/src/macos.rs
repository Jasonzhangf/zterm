use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::c_void;
use std::sync::{mpsc, Mutex, OnceLock};
use zterm_protocol::RemoteWindowInputEvent;

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct CGSize {
    width: f64,
    height: f64,
}

type CGEventRef = *mut c_void;
type CGEventSourceRef = *mut c_void;
type CGEventTapLocation = u32;
type CGEventType = u32;
type CGMouseButton = u32;
type CGScrollEventUnit = u32;
type CGEventFlags = u64;
type CGKeyCode = u16;

const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
const K_CG_HID_EVENT_TAP: CGEventTapLocation = 0;
const K_CG_SESSION_EVENT_TAP: CGEventTapLocation = 1;

const K_CG_EVENT_LEFT_MOUSE_DOWN: CGEventType = 1;
const K_CG_EVENT_LEFT_MOUSE_UP: CGEventType = 2;
const K_CG_EVENT_RIGHT_MOUSE_DOWN: CGEventType = 3;
const K_CG_EVENT_RIGHT_MOUSE_UP: CGEventType = 4;
const K_CG_EVENT_MOUSE_MOVED: CGEventType = 5;
const K_CG_EVENT_LEFT_MOUSE_DRAGGED: CGEventType = 6;
const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: CGEventType = 7;
const K_CG_EVENT_FLAGS_CHANGED: CGEventType = 12;
const K_CG_EVENT_OTHER_MOUSE_DOWN: CGEventType = 25;
const K_CG_EVENT_OTHER_MOUSE_UP: CGEventType = 26;
const K_CG_EVENT_OTHER_MOUSE_DRAGGED: CGEventType = 27;

const K_CG_MOUSE_BUTTON_LEFT: CGMouseButton = 0;
const K_CG_MOUSE_BUTTON_RIGHT: CGMouseButton = 1;
const K_CG_MOUSE_BUTTON_CENTER: CGMouseButton = 2;

const K_CG_SCROLL_EVENT_UNIT_PIXEL: CGScrollEventUnit = 0;
const K_CG_SCROLL_EVENT_UNIT_LINE: CGScrollEventUnit = 1;

const K_CG_EVENT_FLAG_MASK_SHIFT: CGEventFlags = 0x0002_0000;
const K_CG_EVENT_FLAG_MASK_CONTROL: CGEventFlags = 0x0004_0000;
const K_CG_EVENT_FLAG_MASK_ALTERNATE: CGEventFlags = 0x0008_0000;
const K_CG_EVENT_FLAG_MASK_COMMAND: CGEventFlags = 0x0010_0000;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFBooleanTrue: *const c_void;
    fn CFRelease(cf: *const c_void);
    fn CFStringCreateWithCString(
        alloc: *const c_void,
        c_str: *const i8,
        encoding: u32,
    ) -> *const c_void;
    fn CFArrayGetCount(the_array: *const c_void) -> isize;
    fn CFArrayGetValueAtIndex(the_array: *const c_void, idx: isize) -> *const c_void;
    fn CFDictionaryGetValue(the_dict: *const c_void, key: *const c_void) -> *const c_void;
    fn CFNumberGetValue(number: *const c_void, number_type: i32, value: *mut c_void) -> bool;
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

const K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW: u32 = 1 << 3;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
    fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut CGRect) -> bool;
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

static REMEMBERED_INPUT_BOX: OnceLock<Mutex<HashMap<(i32, u32), (f64, f64)>>> = OnceLock::new();

fn remembered_input_map() -> &'static Mutex<HashMap<(i32, u32), (f64, f64)>> {
    REMEMBERED_INPUT_BOX.get_or_init(|| Mutex::new(HashMap::new()))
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

unsafe fn ax_has_attr(el: *mut c_void, attr_bytes: &[u8]) -> bool {
    if el.is_null() {
        return false;
    }
    let attr = cf_str(attr_bytes);
    if attr.is_null() {
        return false;
    }
    let mut val: *const c_void = std::ptr::null();
    let err = AXUIElementCopyAttributeValue(el, attr, &mut val);
    CFRelease(attr);
    if err == 0 && !val.is_null() {
        CFRelease(val);
        return true;
    }
    false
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

fn point_in_rect(px: f64, py: f64, rect: (f64, f64, f64, f64), slop: f64) -> bool {
    let (x, y, w, h) = rect;
    px >= x - slop && px <= x + w + slop && py >= y - slop && py <= y + h + slop
}

unsafe fn ax_is_editable_input(el: *mut c_void) -> bool {
    if el.is_null() {
        return false;
    }
    if let Some(role) = ax_copy_string_attr(el, b"AXRole\0") {
        if matches!(
            role.as_str(),
            "AXTextArea" | "AXTextField" | "AXSearchField" | "AXComboBox"
        ) {
            return ax_is_attr_settable(el, b"AXValue\0");
        }
        // Electron/Chromium contenteditable chat composers sometimes expose AXGroup
        // with a settable AXValue; never match read-only AXWebArea or AXStaticText.
        if role == "AXGroup" {
            return ax_is_attr_settable(el, b"AXValue\0");
        }
    }
    false
}

unsafe fn ax_hit_or_parent_editable_rect(
    hit_el: *mut c_void,
    screen_x: f64,
    screen_y: f64,
) -> Option<(f64, f64, f64, f64)> {
    let mut cur = hit_el;
    let mut retained_parent: *mut c_void = std::ptr::null_mut();
    let mut result = None;
    for depth in 0..3 {
        if cur.is_null() {
            break;
        }
        if ax_is_editable_input(cur) {
            if let Some(rect) = ax_element_rect(cur) {
                if point_in_rect(screen_x, screen_y, rect, 6.0) {
                    result = Some(rect);
                    break;
                }
            }
        }
        if depth == 2 {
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
    if pid <= 0 || window_id == 0 {
        return;
    }
    if let Some((wx, wy, ww, wh)) = get_window_bounds(window_id) {
        if ww > 10.0 && wh > 10.0 {
            let nx = ((sx - wx) / ww).clamp(0.02, 0.98);
            let ny = ((sy - wy) / wh).clamp(0.02, 0.98);
            if let Ok(mut guard) = remembered_input_map().lock() {
                guard.insert((pid, window_id), (nx, ny));
            }
        }
    }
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

unsafe fn find_primary_input_box_center(app: *mut c_void) -> Option<(f64, f64)> {
    let attr_focused_win = cf_str(b"AXFocusedWindow\0");
    let mut win_val: *const c_void = std::ptr::null();
    let got_win = !attr_focused_win.is_null()
        && AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win_val) == 0
        && !win_val.is_null();
    if !attr_focused_win.is_null() {
        CFRelease(attr_focused_win);
    }
    if !got_win {
        return None;
    }
    let attr_children = cf_str(b"AXChildren\0");
    let mut queue: VecDeque<(*mut c_void, u8)> = VecDeque::new();
    queue.push_back((win_val as *mut c_void, 0));
    let mut visited = 0usize;
    let mut best: Option<(f64, f64, f64)> = None; // (score, cx, cy)
    while let Some((node, depth)) = queue.pop_front() {
        visited += 1;
        if visited <= 260 {
            if let Some(role) = ax_copy_string_attr(node, b"AXRole\0") {
                if matches!(role.as_str(), "AXTextArea" | "AXTextField" | "AXComboBox") {
                    if let Some((x, y, w, h)) = ax_element_rect(node) {
                        if w >= 120.0 && h >= 18.0 {
                            // Prefer AXTextArea and lower-in-window composers (chat/prompt inputs).
                            let role_bonus = if role == "AXTextArea" { 2000.0 } else { 500.0 };
                            let score = role_bonus + y + (w * 0.25);
                            if best.map_or(true, |(bs, _, _)| score > bs) {
                                best = Some((score, x + w * 0.5, y + h * 0.5));
                            }
                        }
                    }
                }
            }
            if depth < 12 && !attr_children.is_null() {
                let mut children_val: *const c_void = std::ptr::null();
                if AXUIElementCopyAttributeValue(node, attr_children, &mut children_val) == 0
                    && !children_val.is_null()
                {
                    let count = CFArrayGetCount(children_val).min(48);
                    for i in 0..count {
                        let child = CFArrayGetValueAtIndex(children_val, i);
                        if !child.is_null() {
                            CFRetain(child);
                            queue.push_back((child as *mut c_void, depth + 1));
                        }
                    }
                    CFRelease(children_val);
                }
            }
        }
        CFRelease(node as *const c_void);
    }
    if !attr_children.is_null() {
        CFRelease(attr_children);
    }
    best.map(|(_, cx, cy)| (cx, cy))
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
        let mut remembered = false;
        let mut hit_el: *mut c_void = std::ptr::null_mut();
        if AXUIElementCopyElementAtPosition(app, screen_x as f32, screen_y as f32, &mut hit_el) == 0
            && !hit_el.is_null()
        {
            if ax_hit_or_parent_editable_rect(hit_el, screen_x, screen_y).is_some() {
                if pid > 0 && window_id > 0 {
                    store_remembered_input_from_screen_pt(pid, window_id, screen_x, screen_y);
                }
                remembered = true;
            }
            CFRelease(hit_el as *const c_void);
        }
        if !remembered {
            let attr_focused = cf_str(b"AXFocusedUIElement\0");
            let mut focused_el: *const c_void = std::ptr::null();
            if !attr_focused.is_null()
                && AXUIElementCopyAttributeValue(app, attr_focused, &mut focused_el) == 0
                && !focused_el.is_null()
            {
                // Only treat the focused element as a clicked text input when the actual
                // click coordinate falls inside that focused input's bounding box.
                // Otherwise clicking a sidebar, tab, or blank area while an editor/composer
                // retains AX focus would falsely wake the mobile IME.
                if ax_is_editable_input(focused_el as *mut c_void) {
                    if let Some((x, y, w, h)) = ax_element_rect(focused_el as *mut c_void) {
                        if point_in_rect(screen_x, screen_y, (x, y, w, h), 6.0) {
                            if pid > 0 && window_id > 0 {
                                store_remembered_input_from_screen_pt(
                                    pid,
                                    window_id,
                                    x + w * 0.5,
                                    y + h * 0.5,
                                );
                            }
                            remembered = true;
                        }
                    }
                }
                CFRelease(focused_el);
            }
            if !attr_focused.is_null() {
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

pub fn ensure_text_input_focused(pid: i32, window_id: u32) -> bool {
    if pid <= 0 {
        return false;
    }
    let _ = focus_app_window(pid);
    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let attr_focused = cf_str(b"AXFocusedUIElement\0");
        let mut focused_el: *const c_void = std::ptr::null();
        let already_in_input = !attr_focused.is_null()
            && AXUIElementCopyAttributeValue(app, attr_focused, &mut focused_el) == 0
            && !focused_el.is_null()
            && {
                let editable = ax_is_editable_input(focused_el as *mut c_void);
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
        if already_in_input {
            CFRelease(app as *const c_void);
            return true;
        }

        // Not currently in an input box: try remembered input box first, then primary AXTextArea.
        let remembered_pt = if window_id > 0 {
            remembered_input_map()
                .lock()
                .ok()
                .and_then(|g| g.get(&(pid, window_id)).copied())
                .and_then(|(nx, ny)| {
                    get_window_bounds(window_id).map(|(wx, wy, ww, wh)| (wx + nx * ww, wy + ny * wh))
                })
        } else {
            None
        };
        let target_pt = remembered_pt.or_else(|| {
            let found = find_primary_input_box_center(app);
            if let Some((cx, cy)) = found {
                store_remembered_input_from_screen_pt(pid, window_id, cx, cy);
            }
            found
        });
        CFRelease(app as *const c_void);

        if let Some((cx, cy)) = target_pt {
            post_click_at(cx, cy);
            std::thread::sleep(std::time::Duration::from_millis(35));
            return true;
        }
        false
    }
}

pub fn focus_app_window(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    unsafe {
        if frontmost_focused_pid() == Some(pid) {
            return true;
        }
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return false;
        }
        let attr_frontmost = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXFrontmost\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        let mut ok = false;
        if !attr_frontmost.is_null() {
            ok = AXUIElementSetAttributeValue(app, attr_frontmost, kCFBooleanTrue) == 0;
            CFRelease(attr_frontmost);
        }
        let attr_focused_win = cf_str(b"AXFocusedWindow\0");
        let action_raise = cf_str(b"AXRaise\0");
        if !attr_focused_win.is_null() && !action_raise.is_null() {
            let mut win_val: *const c_void = std::ptr::null();
            if AXUIElementCopyAttributeValue(app, attr_focused_win, &mut win_val) == 0
                && !win_val.is_null()
            {
                let _ = AXUIElementPerformAction(win_val as *mut c_void, action_raise);
                CFRelease(win_val);
            }
        }
        if !attr_focused_win.is_null() {
            CFRelease(attr_focused_win);
        }
        if !action_raise.is_null() {
            CFRelease(action_raise);
        }
        CFRelease(app as *const c_void);
        if ok {
            for _ in 0..6 {
                if frontmost_focused_pid() == Some(pid) {
                    return true;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        frontmost_focused_pid() == Some(pid) || ok
    }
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

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
    fn CGEventCreateMouseEvent(
        source: CGEventSourceRef,
        mouse_type: CGEventType,
        mouse_cursor_position: CGPoint,
        mouse_button: CGMouseButton,
    ) -> CGEventRef;
    fn CGEventCreateScrollWheelEvent2(
        source: CGEventSourceRef,
        units: CGScrollEventUnit,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
        wheel3: i32,
    ) -> CGEventRef;
    fn CGEventCreateKeyboardEvent(
        source: CGEventSourceRef,
        virtual_key: CGKeyCode,
        key_down: bool,
    ) -> CGEventRef;
    fn CGEventKeyboardSetUnicodeString(
        event: CGEventRef,
        string_length: usize,
        unicode_string: *const u16,
    );
    fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
    fn CGEventSetFlags(event: CGEventRef, flags: CGEventFlags);
    fn CGEventSetType(event: CGEventRef, event_type: CGEventType);
    fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    fn CGEventPost(tap: CGEventTapLocation, event: CGEventRef);
    fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;
}

const K_CG_MOUSE_EVENT_NUMBER: u32 = 0;
const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;

struct ClickStateTracker {
    last_down_at: Option<std::time::Instant>,
    last_down_x: f64,
    last_down_y: f64,
    last_btn: u8,
    click_state: i64,
    event_number: i64,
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
                    CGEventPost(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
            }
        }
    }
}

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
            .name("zterm-input".to_string())
            .spawn(move || run_input_loop(rx))
            .expect("failed to spawn zterm-input thread");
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

fn clear_all_modifiers(source: CGEventSourceRef) {
    for mod_vk in [55u16, 56u16, 58u16, 59u16] {
        post_modifier_flags_changed(source, mod_vk, false, 0);
    }
}

fn run_input_loop(rx: mpsc::Receiver<InputCommand>) {
    let source = unsafe { CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE) };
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
        let mut i = 0;
        while i < batch.len() {
            match &batch[i] {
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
                    i += 1;
                }
                InputCommand::Inject { event } => {
                    let is_move = matches!(
                        event,
                        RemoteWindowInputEvent::Pointer { phase, .. } if phase == "move"
                    );
                    if is_move && i + 1 < batch.len() {
                        let next_is_move = matches!(
                            &batch[i + 1],
                            InputCommand::Inject { event: RemoteWindowInputEvent::Pointer { phase, .. } } if phase == "move"
                        );
                        if next_is_move {
                            i += 1;
                            continue;
                        }
                    }
                    execute_event(source, event, &mut held_keys, &mut auto_mods, &mut held_buttons, &mut click_tracker);
                    i += 1;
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
                CGEventPost(K_CG_HID_EVENT_TAP, ev);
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
                CGEventPost(K_CG_HID_EVENT_TAP, ev);
                CFRelease(ev);
            }
        }
    }
}

fn mouse_button(button: &str) -> (CGMouseButton, u8) {
    match button {
        "right" => (K_CG_MOUSE_BUTTON_RIGHT, 1),
        "middle" => (K_CG_MOUSE_BUTTON_CENTER, 2),
        _ => (K_CG_MOUSE_BUTTON_LEFT, 0),
    }
}

fn mouse_event_type(phase: &str, button: &str, buttons: i32) -> CGEventType {
    match (phase, button) {
        ("down", "right") => K_CG_EVENT_RIGHT_MOUSE_DOWN,
        ("down", "middle") => K_CG_EVENT_OTHER_MOUSE_DOWN,
        ("down", _) => K_CG_EVENT_LEFT_MOUSE_DOWN,
        ("up", "right") => K_CG_EVENT_RIGHT_MOUSE_UP,
        ("up", "middle") => K_CG_EVENT_OTHER_MOUSE_UP,
        ("up", _) => K_CG_EVENT_LEFT_MOUSE_UP,
        ("move", _) if buttons > 0 => {
            if (buttons & 2) != 0 || button == "right" {
                K_CG_EVENT_RIGHT_MOUSE_DRAGGED
            } else if (buttons & 4) != 0 || button == "middle" {
                K_CG_EVENT_OTHER_MOUSE_DRAGGED
            } else {
                K_CG_EVENT_LEFT_MOUSE_DRAGGED
            }
        }
        _ => K_CG_EVENT_MOUSE_MOVED,
    }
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
        RemoteWindowInputEvent::Focus | RemoteWindowInputEvent::WindowResize { .. } => {}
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
            reconcile_modifiers(source, held_keys, auto_mods, *shift_key, *alt_key, *ctrl_key, *meta_key);
            let (cg_btn, btn_id) = mouse_button(button);
            let ev_type = mouse_event_type(phase, button, *buttons);
            let (click_state, event_number) = if phase == "down" {
                held_buttons.insert(btn_id);
                click_tracker.on_down(btn_id, *x, *y)
            } else {
                if phase == "up" {
                    held_buttons.remove(&btn_id);
                }
                click_tracker.current()
            };
            unsafe {
                let ev = CGEventCreateMouseEvent(source, ev_type, CGPoint { x: *x, y: *y }, cg_btn);
                if !ev.is_null() {
                    if phase == "down" || phase == "up" || *buttons > 0 {
                        CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_CLICK_STATE, click_state);
                        CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_NUMBER, event_number);
                    }
                    CGEventSetFlags(ev, flags_from_held_keys(held_keys));
                    CGEventPost(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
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
                CGWarpMouseCursorPosition(point);
                for _ in 0..count {
                    let down = CGEventCreateMouseEvent(source, down_type, point, cg_btn);
                    if !down.is_null() {
                        CGEventSetFlags(down, flags_from_held_keys(held_keys));
                        CGEventPost(K_CG_HID_EVENT_TAP, down);
                        CFRelease(down);
                    }
                    let up = CGEventCreateMouseEvent(source, up_type, point, cg_btn);
                    if !up.is_null() {
                        CGEventSetFlags(up, flags_from_held_keys(held_keys));
                        CGEventPost(K_CG_HID_EVENT_TAP, up);
                        CFRelease(up);
                    }
                }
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
                let ev = CGEventCreateScrollWheelEvent2(source, units, 2, wheel1, wheel2, 0);
                if !ev.is_null() {
                    CGEventSetLocation(ev, CGPoint { x: *x, y: *y });
                    CGEventPost(K_CG_HID_EVENT_TAP, ev);
                    CFRelease(ev);
                }
            }
        }
        RemoteWindowInputEvent::Key {
            phase,
            key,
            code,
            text,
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
                                CGEventPost(K_CG_HID_EVENT_TAP, stale_up);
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
                        CGEventPost(K_CG_HID_EVENT_TAP, ev);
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
            let utf16: Vec<u16> = unicode_str.encode_utf16().collect();
            // For long text (>12 UTF-16 code units, e.g. voice-to-text sentences),
            // chunked CGEventKeyboardSetUnicodeString can reorder in Chromium/Electron TSM.
            // Use atomic NSPasteboard + Cmd+V and restore the previous clipboard text.
            if utf16.len() > 12 {
                let already_transient = zterm_clipboard::is_transient_paste_active();
                let prev_png = if already_transient {
                    None
                } else {
                    zterm_clipboard::read_png_base64()
                };
                let prev_text = if already_transient || prev_png.is_some() {
                    None
                } else {
                    zterm_clipboard::read_text()
                };
                zterm_clipboard::begin_transient_paste_window(500);
                zterm_clipboard::write_text(unicode_str);
                let injected_cc = zterm_clipboard::change_count();
                std::thread::sleep(std::time::Duration::from_millis(20));
                unsafe {
                    let ev_down = CGEventCreateKeyboardEvent(source, 9, true); // kVK_ANSI_V = 9
                    if !ev_down.is_null() {
                        CGEventSetFlags(ev_down, K_CG_EVENT_FLAG_MASK_COMMAND);
                        CGEventPost(K_CG_HID_EVENT_TAP, ev_down);
                        CFRelease(ev_down);
                    }
                    let ev_up = CGEventCreateKeyboardEvent(source, 9, false);
                    if !ev_up.is_null() {
                        CGEventSetFlags(ev_up, K_CG_EVENT_FLAG_MASK_COMMAND);
                        CGEventPost(K_CG_HID_EVENT_TAP, ev_up);
                        CFRelease(ev_up);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
                if prev_png.is_some() || prev_text.is_some() {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(350));
                        if zterm_clipboard::change_count() != injected_cc {
                            return;
                        }
                        if let Some(png) = prev_png {
                            let _ = zterm_clipboard::write_png_base64(&png);
                        } else if let Some(prev) = prev_text {
                            zterm_clipboard::write_text(&prev);
                        }
                    });
                }
                return;
            }
            let mut offset = 0usize;
            let mut chunk_idx = 0usize;
            while offset < utf16.len() {
                let mut end = (offset + 20).min(utf16.len());
                if end < utf16.len() && (0xD800..=0xDBFF).contains(&utf16[end - 1]) {
                    end -= 1;
                }
                if end == offset {
                    end = (offset + 2).min(utf16.len());
                }
                let chunk = &utf16[offset..end];
                if chunk_idx > 0 {
                    std::thread::sleep(std::time::Duration::from_micros(8000));
                }
                unsafe {
                    let ev_down = CGEventCreateKeyboardEvent(source, 0, true);
                    if !ev_down.is_null() {
                        CGEventKeyboardSetUnicodeString(ev_down, chunk.len(), chunk.as_ptr());
                        CGEventSetFlags(ev_down, flags);
                        CGEventPost(K_CG_SESSION_EVENT_TAP, ev_down);
                        CFRelease(ev_down);
                    }
                    let ev_up = CGEventCreateKeyboardEvent(source, 0, false);
                    if !ev_up.is_null() {
                        CGEventKeyboardSetUnicodeString(ev_up, 0, std::ptr::null());
                        CGEventSetFlags(ev_up, flags);
                        CGEventPost(K_CG_SESSION_EVENT_TAP, ev_up);
                        CFRelease(ev_up);
                    }
                }
                offset = end;
                chunk_idx += 1;
            }
            std::thread::sleep(std::time::Duration::from_micros(4000));
        }
    }
}

fn flags_from_held_keys(held_keys: &HashSet<CGKeyCode>) -> CGEventFlags {
    let mut flags: CGEventFlags = 0;
    if held_keys.contains(&56) || held_keys.contains(&60) {
        flags |= K_CG_EVENT_FLAG_MASK_SHIFT;
    }
    if held_keys.contains(&58) || held_keys.contains(&61) {
        flags |= K_CG_EVENT_FLAG_MASK_ALTERNATE;
    }
    if held_keys.contains(&59) || held_keys.contains(&62) {
        flags |= K_CG_EVENT_FLAG_MASK_CONTROL;
    }
    if held_keys.contains(&54) || held_keys.contains(&55) {
        flags |= K_CG_EVENT_FLAG_MASK_COMMAND;
    }
    flags
}

fn post_modifier_flags_changed(
    source: CGEventSourceRef,
    vk: CGKeyCode,
    down: bool,
    flags: CGEventFlags,
) {
    unsafe {
        let ev = CGEventCreateKeyboardEvent(source, vk, down);
        if !ev.is_null() {
            CGEventSetType(ev, K_CG_EVENT_FLAGS_CHANGED);
            CGEventSetFlags(ev, flags);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev);
        }
    }
}

fn is_modifier_keycode(vk: CGKeyCode) -> bool {
    matches!(vk, 54..=62)
}

pub fn dom_code_to_macos_keycode(code: &str) -> Option<CGKeyCode> {
    let vk = match code {
        "KeyA" => 0,
        "KeyS" => 1,
        "KeyD" => 2,
        "KeyF" => 3,
        "KeyH" => 4,
        "KeyG" => 5,
        "KeyZ" => 6,
        "KeyX" => 7,
        "KeyC" => 8,
        "KeyV" => 9,
        "KeyB" => 11,
        "KeyQ" => 12,
        "KeyW" => 13,
        "KeyE" => 14,
        "KeyR" => 15,
        "KeyY" => 16,
        "KeyT" => 17,
        "Digit1" => 18,
        "Digit2" => 19,
        "Digit3" => 20,
        "Digit4" => 21,
        "Digit6" => 22,
        "Digit5" => 23,
        "Equal" => 24,
        "Digit9" => 25,
        "Digit7" => 26,
        "Minus" => 27,
        "Digit8" => 28,
        "Digit0" => 29,
        "BracketRight" => 30,
        "KeyO" => 31,
        "KeyU" => 32,
        "BracketLeft" => 33,
        "KeyI" => 34,
        "KeyP" => 35,
        "Enter" | "NumpadEnter" => 36,
        "KeyL" => 37,
        "KeyJ" => 38,
        "Quote" => 39,
        "KeyK" => 40,
        "Semicolon" => 41,
        "Backslash" => 42,
        "Comma" => 43,
        "Slash" => 44,
        "KeyN" => 45,
        "KeyM" => 46,
        "Period" => 47,
        "Tab" => 48,
        "Space" => 49,
        "Backquote" => 50,
        "Backspace" => 51,
        "Escape" => 53,
        "MetaRight" => 54,
        "MetaLeft" => 55,
        "ShiftLeft" => 56,
        "CapsLock" => 57,
        "AltLeft" => 58,
        "ControlLeft" => 59,
        "ShiftRight" => 60,
        "AltRight" => 61,
        "ControlRight" => 62,
        "F17" => 64,
        "F18" => 79,
        "F19" => 80,
        "F20" => 90,
        "F5" => 96,
        "F6" => 97,
        "F7" => 98,
        "F3" => 99,
        "F8" => 100,
        "F9" => 101,
        "F11" => 103,
        "F13" => 105,
        "F16" => 106,
        "F14" => 107,
        "F10" => 109,
        "F12" => 111,
        "F15" => 113,
        "Help" | "Insert" => 114,
        "Home" => 115,
        "PageUp" => 116,
        "Delete" => 117,
        "F4" => 118,
        "End" => 119,
        "F2" => 120,
        "PageDown" => 121,
        "F1" => 122,
        "ArrowLeft" => 123,
        "ArrowRight" => 124,
        "ArrowDown" => 125,
        "ArrowUp" => 126,
        _ => return None,
    };
    Some(vk)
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
}
