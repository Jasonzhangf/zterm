use std::collections::{HashMap, VecDeque};
use std::ffi::{c_void, CString};
use std::sync::{Mutex, OnceLock};

use super::ax_window::{frontmost_focused_window, get_window_bounds, get_window_owner_name};
use super::ffi::{
    kCFBooleanTrue, CFArrayGetCount, CFArrayGetValueAtIndex, CFBooleanGetValue,
    CFDictionaryGetValue, CFNumberGetValue, CFRelease, CFStringCreateWithCString,
    CFStringGetCString, CGPoint, CGRect, CGRectMakeWithDictionaryRepresentation, CGSize,
    CGWindowListCopyWindowInfo, K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW,
};
use crate::{AxActionResult, UiTreeNode, UiTreeSnapshot};

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_CF_NUMBER_SINT32_TYPE: i32 = 3;
const K_AX_VALUE_TYPE_CG_POINT: i32 = 1;
const K_AX_VALUE_TYPE_CG_SIZE: i32 = 2;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRetain(cf: *const c_void) -> *const c_void;
    fn CFGetTypeID(cf: *const c_void) -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFArrayGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFNumberGetTypeID() -> usize;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> *mut c_void;
    fn AXUIElementSetMessagingTimeout(element: *mut c_void, timeout_in_seconds: f32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: *mut c_void,
        attribute: *const c_void,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementCopyActionNames(element: *mut c_void, names: *mut *const c_void) -> i32;
    fn AXUIElementSetAttributeValue(
        element: *mut c_void,
        attribute: *const c_void,
        value: *const c_void,
    ) -> i32;
    fn AXUIElementPerformAction(element: *mut c_void, action: *const c_void) -> i32;
    fn AXValueGetValue(value: *const c_void, the_type: i32, value_ptr: *mut c_void) -> bool;
}

struct RetainedElement(*mut c_void);

unsafe impl Send for RetainedElement {}

impl Drop for RetainedElement {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

struct CachedNode {
    element: RetainedElement,
    bounds: Option<[f64; 4]>,
}

struct SnapshotCache {
    rev: u64,
    nodes: HashMap<String, CachedNode>,
}

static SNAPSHOT_CACHE: OnceLock<Mutex<SnapshotCache>> = OnceLock::new();

fn cache() -> &'static Mutex<SnapshotCache> {
    SNAPSHOT_CACHE.get_or_init(|| {
        Mutex::new(SnapshotCache {
            rev: 0,
            nodes: HashMap::new(),
        })
    })
}

unsafe fn cf_string(s: &str) -> *const c_void {
    let Ok(cstr) = CString::new(s) else {
        return std::ptr::null();
    };
    CFStringCreateWithCString(std::ptr::null(), cstr.as_ptr(), K_CF_STRING_ENCODING_UTF8)
}

unsafe fn cf_string_to_rust(val: *const c_void) -> Option<String> {
    if val.is_null() || CFGetTypeID(val) != CFStringGetTypeID() {
        return None;
    }
    let mut buf = vec![0i8; 2048];
    if CFStringGetCString(val, buf.as_mut_ptr(), buf.len() as isize, K_CF_STRING_ENCODING_UTF8) {
        let cstr = std::ffi::CStr::from_ptr(buf.as_ptr());
        let s = cstr.to_string_lossy().trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(if s.chars().count() > 240 {
                let mut truncated: String = s.chars().take(240).collect();
                truncated.push('…');
                truncated
            } else {
                s
            })
        }
    } else {
        None
    }
}

unsafe fn copy_attr(elem: *mut c_void, name: &str) -> *const c_void {
    let key = cf_string(name);
    if key.is_null() {
        return std::ptr::null();
    }
    let mut out: *const c_void = std::ptr::null();
    let err = AXUIElementCopyAttributeValue(elem, key, &mut out);
    CFRelease(key);
    if err == 0 {
        out
    } else {
        std::ptr::null()
    }
}

unsafe fn read_string_attr(elem: *mut c_void, name: &str) -> Option<String> {
    let val = copy_attr(elem, name);
    if val.is_null() {
        return None;
    }
    let out = if CFGetTypeID(val) == CFStringGetTypeID() {
        cf_string_to_rust(val)
    } else if CFGetTypeID(val) == CFBooleanGetTypeID() {
        Some(if CFBooleanGetValue(val) { "true" } else { "false" }.to_string())
    } else if CFGetTypeID(val) == CFNumberGetTypeID() {
        let mut n: i32 = 0;
        if CFNumberGetValue(val, K_CF_NUMBER_SINT32_TYPE, &mut n as *mut _ as *mut c_void) {
            Some(n.to_string())
        } else {
            None
        }
    } else {
        None
    };
    CFRelease(val);
    out
}

unsafe fn read_bool_attr(elem: *mut c_void, name: &str, default: bool) -> bool {
    let val = copy_attr(elem, name);
    if val.is_null() {
        return default;
    }
    let out = if CFGetTypeID(val) == CFBooleanGetTypeID() {
        CFBooleanGetValue(val)
    } else {
        default
    };
    CFRelease(val);
    out
}

unsafe fn read_bounds(elem: *mut c_void) -> Option<[f64; 4]> {
    let pos_val = copy_attr(elem, "AXPosition");
    let size_val = copy_attr(elem, "AXSize");
    let mut pt = CGPoint::default();
    let mut sz = CGSize::default();
    let ok_pos = !pos_val.is_null() && AXValueGetValue(pos_val, K_AX_VALUE_TYPE_CG_POINT, &mut pt as *mut _ as *mut c_void);
    let ok_sz = !size_val.is_null() && AXValueGetValue(size_val, K_AX_VALUE_TYPE_CG_SIZE, &mut sz as *mut _ as *mut c_void);
    if !pos_val.is_null() {
        CFRelease(pos_val);
    }
    if !size_val.is_null() {
        CFRelease(size_val);
    }
    if ok_pos && ok_sz && sz.width > 0.0 && sz.height > 0.0 {
        Some([pt.x, pt.y, sz.width, sz.height])
    } else {
        None
    }
}

unsafe fn read_actions(elem: *mut c_void) -> Vec<String> {
    let mut names_ref: *const c_void = std::ptr::null();
    if AXUIElementCopyActionNames(elem, &mut names_ref) != 0 || names_ref.is_null() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if CFGetTypeID(names_ref) == CFArrayGetTypeID() {
        let count = CFArrayGetCount(names_ref);
        for i in 0..count {
            let item = CFArrayGetValueAtIndex(names_ref, i);
            if let Some(name) = cf_string_to_rust(item) {
                out.push(name);
            }
        }
    }
    CFRelease(names_ref);
    out
}

unsafe fn owner_pid_for_window(window_id: u32) -> Option<(i32, Option<[f64; 4]>)> {
    let list = CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW, window_id);
    if list.is_null() {
        return None;
    }
    let mut result = None;
    let count = CFArrayGetCount(list);
    if count > 0 {
        let dict = CFArrayGetValueAtIndex(list, 0);
        let pid_key = cf_string("kCGWindowOwnerPID");
        let bounds_key = cf_string("kCGWindowBounds");
        let mut pid: i32 = 0;
        if !pid_key.is_null() {
            let pid_val = CFDictionaryGetValue(dict, pid_key);
            if !pid_val.is_null() {
                CFNumberGetValue(pid_val, K_CF_NUMBER_SINT32_TYPE, &mut pid as *mut _ as *mut c_void);
            }
            CFRelease(pid_key);
        }
        let mut rect_arr = None;
        if !bounds_key.is_null() {
            let b_val = CFDictionaryGetValue(dict, bounds_key);
            let mut r = CGRect::default();
            if !b_val.is_null() && CGRectMakeWithDictionaryRepresentation(b_val, &mut r) {
                rect_arr = Some([r.origin.x, r.origin.y, r.size.width, r.size.height]);
            }
            CFRelease(bounds_key);
        }
        if pid > 0 {
            result = Some((pid, rect_arr));
        }
    }
    CFRelease(list);
    result
}

unsafe fn resolve_root_window(app: *mut c_void, target_bounds: Option<[f64; 4]>) -> Option<(*mut c_void, Option<String>, Option<[f64; 4]>)> {
    let windows = copy_attr(app, "AXWindows");
    let mut best: Option<(*mut c_void, f64, Option<String>, Option<[f64; 4]>)> = None;
    if !windows.is_null() && CFGetTypeID(windows) == CFArrayGetTypeID() {
        let count = CFArrayGetCount(windows);
        for i in 0..count {
            let win = CFArrayGetValueAtIndex(windows, i) as *mut c_void;
            if win.is_null() {
                continue;
            }
            let b = read_bounds(win);
            let score = match (target_bounds, b) {
                (Some(tb), Some(wb)) => {
                    (tb[0] - wb[0]).abs() + (tb[1] - wb[1]).abs() + (tb[2] - wb[2]).abs() + (tb[3] - wb[3]).abs()
                }
                _ => i as f64 * 10.0,
            };
            if best.as_ref().is_none_or(|(_, best_score, _, _)| score < *best_score) {
                let title = read_string_attr(win, "AXTitle");
                best = Some((win, score, title, b));
            }
        }
        if let Some((win, _, title, b)) = best {
            CFRetain(win);
            CFRelease(windows);
            return Some((win, title, b));
        }
        CFRelease(windows);
    } else if !windows.is_null() {
        CFRelease(windows);
    }

    let focused = copy_attr(app, "AXFocusedWindow") as *mut c_void;
    if !focused.is_null() {
        let title = read_string_attr(focused, "AXTitle");
        let b = read_bounds(focused);
        return Some((focused, title, b));
    }
    None
}

fn is_interesting_node(role: &str, title: &Option<String>, desc: &Option<String>, value: &Option<String>, actions: &[String], depth: usize) -> bool {
    if depth <= 1 {
        return true;
    }
    if !actions.is_empty() {
        return true;
    }
    if title.is_some() || desc.is_some() || value.is_some() {
        return true;
    }
    matches!(
        role,
        "AXButton"
            | "AXTextField"
            | "AXTextArea"
            | "AXSearchField"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXPopUpButton"
            | "AXComboBox"
            | "AXLink"
            | "AXMenuItem"
            | "AXMenuButton"
            | "AXTab"
            | "AXRow"
            | "AXCell"
            | "AXSlider"
            | "AXToolbar"
    )
}

pub fn snapshot_ui_tree(
    pid_arg: Option<i32>,
    window_id_arg: Option<u32>,
    max_depth: usize,
    max_nodes: usize,
) -> Result<UiTreeSnapshot, String> {
    let depth_limit = max_depth.clamp(1, 12);
    let node_limit = max_nodes.clamp(1, 600);

    let (pid, window_id, target_bounds) = if let Some(wid) = window_id_arg.filter(|&w| w > 0) {
        if let Some((owner_pid, wb)) = unsafe { owner_pid_for_window(wid) } {
            (pid_arg.filter(|&p| p > 0).unwrap_or(owner_pid), wid, wb)
        } else if let Some(p) = pid_arg.filter(|&p| p > 0) {
            (p, wid, get_window_bounds(wid).map(|(x, y, w, h)| [x, y, w, h]))
        } else {
            return Err(format!("window_not_found:{wid}"));
        }
    } else if let Some(p) = pid_arg.filter(|&p| p > 0) {
        (p, 0, None)
    } else if let Some((fp, fw)) = frontmost_focused_window() {
        (fp, fw, get_window_bounds(fw).map(|(x, y, w, h)| [x, y, w, h]))
    } else {
        return Err("no_focused_window".to_string());
    };

    unsafe {
        let app = AXUIElementCreateApplication(pid);
        if app.is_null() {
            return Err("ax_app_create_failed".to_string());
        }
        AXUIElementSetMessagingTimeout(app, 1.5);
        // Best-effort enable internal DOM AX tree for Chromium / Electron apps without stealing focus.
        let manual_key = cf_string("AXManualAccessibility");
        if !manual_key.is_null() {
            let _ = AXUIElementSetAttributeValue(app, manual_key, kCFBooleanTrue);
            CFRelease(manual_key);
        }

        let (root_elem, window_title, window_bounds) = match resolve_root_window(app, target_bounds) {
            Some((win, t, b)) => {
                CFRelease(app);
                (win, t, b.or(target_bounds))
            }
            None => {
                let t = read_string_attr(app, "AXTitle");
                (app, t, target_bounds)
            }
        };

        let mut nodes = Vec::new();
        let mut cached = HashMap::new();
        let mut queue: VecDeque<(RetainedElement, usize)> = VecDeque::new();
        queue.push_back((RetainedElement(root_elem), 0));
        let mut truncated = false;

        while let Some((elem, depth)) = queue.pop_front() {
            if nodes.len() >= node_limit {
                truncated = true;
                break;
            }
            let role = read_string_attr(elem.0, "AXRole").unwrap_or_else(|| "AXUnknown".to_string());
            let subrole = read_string_attr(elem.0, "AXSubrole");
            let title = read_string_attr(elem.0, "AXTitle");
            let description = read_string_attr(elem.0, "AXDescription");
            let is_secure = subrole.as_deref() == Some("AXSecureTextField");
            let value = if is_secure {
                Some("***".to_string())
            } else {
                read_string_attr(elem.0, "AXValue")
            };
            let enabled = read_bool_attr(elem.0, "AXEnabled", true);
            let focused = read_bool_attr(elem.0, "AXFocused", false);
            let bounds = read_bounds(elem.0);
            let actions = read_actions(elem.0);

            if depth < depth_limit {
                let children = copy_attr(elem.0, "AXChildren");
                if !children.is_null() && CFGetTypeID(children) == CFArrayGetTypeID() {
                    let count = CFArrayGetCount(children);
                    for i in 0..count {
                        let child = CFArrayGetValueAtIndex(children, i) as *mut c_void;
                        if !child.is_null() {
                            CFRetain(child);
                            queue.push_back((RetainedElement(child), depth + 1));
                        }
                    }
                }
                if !children.is_null() {
                    CFRelease(children);
                }
            }

            if is_interesting_node(&role, &title, &description, &value, &actions, depth) {
                let r#ref = format!("e{}", nodes.len() + 1);
                CFRetain(elem.0);
                cached.insert(
                    r#ref.clone(),
                    CachedNode {
                        element: RetainedElement(elem.0),
                        bounds,
                    },
                );
                nodes.push(UiTreeNode {
                    r#ref,
                    role,
                    subrole,
                    title,
                    description,
                    value,
                    enabled,
                    focused,
                    actions,
                    bounds,
                });
            }
        }

        let owner_name = if window_id > 0 {
            get_window_owner_name(window_id)
        } else {
            None
        };

        let rev = {
            let mut guard = cache().lock().map_err(|_| "ax_cache_poisoned".to_string())?;
            guard.rev = guard.rev.wrapping_add(1);
            guard.nodes = cached;
            guard.rev
        };

        Ok(UiTreeSnapshot {
            snapshot_rev: rev,
            pid,
            window_id,
            owner_name,
            window_title,
            window_bounds,
            nodes,
            truncated,
        })
    }
}

pub fn perform_ax_action(
    snapshot_rev: u64,
    ref_id: &str,
    action: &str,
    value: Option<&str>,
) -> Result<AxActionResult, String> {
    let (elem_ptr, bounds) = {
        let guard = cache().lock().map_err(|_| "ax_cache_poisoned".to_string())?;
        if snapshot_rev != 0 && guard.rev != snapshot_rev {
            return Err(format!("snapshot_stale:expected={},actual={}", snapshot_rev, guard.rev));
        }
        let node = guard
            .nodes
            .get(ref_id)
            .ok_or_else(|| format!("ref_not_found:{ref_id}"))?;
        unsafe { CFRetain(node.element.0) };
        (node.element.0, node.bounds)
    };
    let _guard = RetainedElement(elem_ptr);

    let normalized = action.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "press" | "click" => {
            let err = unsafe {
                let key = cf_string("AXPress");
                let r = AXUIElementPerformAction(elem_ptr, key);
                CFRelease(key);
                r
            };
            if err == 0 {
                return Ok(AxActionResult {
                    ok: true,
                    applied_action: "AXPress".to_string(),
                    fallback_used: false,
                    bounds,
                    error: None,
                });
            }
            if let Some([x, y, w, h]) = bounds {
                let cx = x + w * 0.5;
                let cy = y + h * 0.5;
                crate::inject_direct_cu_input(
                    &zterm_protocol::RemoteWindowInputEvent::Click {
                        pointer_id: 1,
                        button: "left".to_string(),
                        x: cx,
                        y: cy,
                        normalized_x: 0.5,
                        normalized_y: 0.5,
                        click_count: Some(1),
                        move_cursor: Some(true),
                    },
                    Some(cx),
                    Some(cy),
                )?;
                return Ok(AxActionResult {
                    ok: true,
                    applied_action: "CGEventClick".to_string(),
                    fallback_used: true,
                    bounds,
                    error: None,
                });
            }
            Ok(AxActionResult {
                ok: false,
                applied_action: "AXPress".to_string(),
                fallback_used: false,
                bounds,
                error: Some(format!("ax_press_failed:{err}")),
            })
        }
        "confirm" => {
            let err = unsafe {
                let key = cf_string("AXConfirm");
                let r = AXUIElementPerformAction(elem_ptr, key);
                CFRelease(key);
                r
            };
            Ok(AxActionResult {
                ok: err == 0,
                applied_action: "AXConfirm".to_string(),
                fallback_used: false,
                bounds,
                error: (err != 0).then(|| format!("ax_confirm_failed:{err}")),
            })
        }
        "show-menu" | "show_menu" => {
            let err = unsafe {
                let key = cf_string("AXShowMenu");
                let r = AXUIElementPerformAction(elem_ptr, key);
                CFRelease(key);
                r
            };
            Ok(AxActionResult {
                ok: err == 0,
                applied_action: "AXShowMenu".to_string(),
                fallback_used: false,
                bounds,
                error: (err != 0).then(|| format!("ax_show_menu_failed:{err}")),
            })
        }
        "raise" => {
            let err = unsafe {
                let key = cf_string("AXRaise");
                let r = AXUIElementPerformAction(elem_ptr, key);
                CFRelease(key);
                r
            };
            Ok(AxActionResult {
                ok: err == 0,
                applied_action: "AXRaise".to_string(),
                fallback_used: false,
                bounds,
                error: (err != 0).then(|| format!("ax_raise_failed:{err}")),
            })
        }
        "focus" => {
            let err = unsafe {
                let key = cf_string("AXFocused");
                let r = AXUIElementSetAttributeValue(elem_ptr, key, kCFBooleanTrue);
                CFRelease(key);
                r
            };
            Ok(AxActionResult {
                ok: err == 0,
                applied_action: "AXFocused".to_string(),
                fallback_used: false,
                bounds,
                error: (err != 0).then(|| format!("ax_focus_failed:{err}")),
            })
        }
        "set-value" | "set_value" => {
            let text = value.ok_or_else(|| "missing_value".to_string())?;
            let err = unsafe {
                let key = cf_string("AXValue");
                let val = cf_string(text);
                if val.is_null() {
                    CFRelease(key);
                    return Err("invalid_utf8_value".to_string());
                }
                let r = AXUIElementSetAttributeValue(elem_ptr, key, val);
                CFRelease(val);
                CFRelease(key);
                r
            };
            Ok(AxActionResult {
                ok: err == 0,
                applied_action: "AXSetValue".to_string(),
                fallback_used: false,
                bounds,
                error: (err != 0).then(|| format!("ax_set_value_failed:{err}")),
            })
        }
        other => Err(format!("unsupported_ax_action:{other}")),
    }
}
