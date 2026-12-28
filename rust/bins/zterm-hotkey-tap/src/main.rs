use std::collections::HashSet;
use std::ffi::c_void;
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};
use std::sync::{Mutex, OnceLock};

type CGEventRef = *mut c_void;
type CGEventTapProxy = *mut c_void;
type CFMachPortRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFRunLoopRef = *mut c_void;
type CFStringRef = *const c_void;
type AXUIElementRef = *mut c_void;
type CGEventMask = u64;
type CGEventFlags = u64;
type CGEventType = u32;

const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

const K_CG_SESSION_EVENT_TAP: u32 = 1;
const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;

const K_CG_EVENT_KEY_DOWN: CGEventType = 10;
const K_CG_EVENT_KEY_UP: CGEventType = 11;
const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: CGEventType = 0xFFFF_FFFE;
const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: CGEventType = 0xFFFF_FFFF;

const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;

const K_CG_EVENT_FLAG_MASK_SHIFT: CGEventFlags = 0x0002_0000;
const K_CG_EVENT_FLAG_MASK_CONTROL: CGEventFlags = 0x0004_0000;
const K_CG_EVENT_FLAG_MASK_ALTERNATE: CGEventFlags = 0x0008_0000;
const K_CG_EVENT_FLAG_MASK_COMMAND: CGEventFlags = 0x0010_0000;

type CGEventTapCallBack = unsafe extern "C" fn(
    proxy: CGEventTapProxy,
    event_type: CGEventType,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopCommonModes: CFStringRef;
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopRun();
    fn CFRunLoopStop(rl: CFRunLoopRef);
    fn CFMachPortCreateRunLoopSource(
        allocator: *const c_void,
        port: CFMachPortRef,
        order: isize,
    ) -> CFRunLoopSourceRef;
    fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFStringCreateWithCString(
        alloc: *const c_void,
        c_str: *const i8,
        encoding: u32,
    ) -> CFStringRef;
    fn CFRelease(cf: *const c_void);
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> AXUIElementRef;
    fn AXUIElementCopyAttributeValue(
        element: AXUIElementRef,
        attribute: CFStringRef,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: CGEventMask,
        callback: CGEventTapCallBack,
        user_info: *mut c_void,
    ) -> CFMachPortRef;
    fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    fn CGEventGetFlags(event: CGEventRef) -> CGEventFlags;
    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static TARGET_PID: AtomicI32 = AtomicI32::new(0);
static TAP_PORT: Mutex<usize> = Mutex::new(0);
static RUN_LOOP: Mutex<usize> = Mutex::new(0);
static SWALLOWED_DOWN: OnceLock<Mutex<HashSet<i64>>> = OnceLock::new();

fn should_swallow_for_frontmost(active: bool, target_pid: i32, frontmost_pid: Option<i32>) -> bool {
    active && (target_pid <= 0 || frontmost_pid == Some(target_pid))
}

unsafe fn frontmost_focused_pid() -> Option<i32> {
    let sys = AXUIElementCreateSystemWide();
    (!sys.is_null()).then_some(sys).and_then(|sys| {
        let attr = CFStringCreateWithCString(
            std::ptr::null(),
            b"AXFocusedApplication\0".as_ptr() as *const i8,
            K_CF_STRING_ENCODING_UTF8,
        );
        let mut app_val: *const c_void = std::ptr::null();
        let ok = !attr.is_null()
            && AXUIElementCopyAttributeValue(sys, attr, &mut app_val) == 0
            && !app_val.is_null();
        (!attr.is_null()).then(|| CFRelease(attr));
        CFRelease(sys as *const c_void);
        ok.then_some(app_val).and_then(|val| {
            let mut pid: i32 = 0;
            let got = AXUIElementGetPid(val, &mut pid) == 0 && pid > 0;
            CFRelease(val);
            got.then_some(pid)
        })
    })
}

fn parse_target_pid_arg(args: &[String], env_val: Option<&str>) -> i32 {
    args.windows(2)
        .find(|w| w[0] == "--target-pid")
        .and_then(|w| w[1].parse::<i32>().ok())
        .or_else(|| {
            args.iter()
                .skip(1)
                .find_map(|a| a.strip_prefix("--target-pid=").and_then(|r| r.parse::<i32>().ok()))
        })
        .or_else(|| env_val.and_then(|s| s.trim().parse::<i32>().ok()))
        .map(|v| v.max(0))
        .unwrap_or(0)
}

fn swallowed_set() -> &'static Mutex<HashSet<i64>> {
    SWALLOWED_DOWN.get_or_init(|| Mutex::new(HashSet::new()))
}

fn map_macos_keycode(vk: i64) -> Option<(&'static str, &'static str)> {
    Some(match vk {
        0 => ("a", "KeyA"),
        1 => ("s", "KeyS"),
        2 => ("d", "KeyD"),
        3 => ("f", "KeyF"),
        4 => ("h", "KeyH"),
        5 => ("g", "KeyG"),
        6 => ("z", "KeyZ"),
        7 => ("x", "KeyX"),
        8 => ("c", "KeyC"),
        9 => ("v", "KeyV"),
        11 => ("b", "KeyB"),
        12 => ("q", "KeyQ"),
        13 => ("w", "KeyW"),
        14 => ("e", "KeyE"),
        15 => ("r", "KeyR"),
        16 => ("y", "KeyY"),
        17 => ("t", "KeyT"),
        18 => ("1", "Digit1"),
        19 => ("2", "Digit2"),
        20 => ("3", "Digit3"),
        21 => ("4", "Digit4"),
        22 => ("6", "Digit6"),
        23 => ("5", "Digit5"),
        24 => ("=", "Equal"),
        25 => ("9", "Digit9"),
        26 => ("7", "Digit7"),
        27 => ("-", "Minus"),
        28 => ("8", "Digit8"),
        29 => ("0", "Digit0"),
        30 => ("]", "BracketRight"),
        31 => ("o", "KeyO"),
        32 => ("u", "KeyU"),
        33 => ("[", "BracketLeft"),
        34 => ("i", "KeyI"),
        35 => ("p", "KeyP"),
        36 => ("Enter", "Enter"),
        37 => ("l", "KeyL"),
        38 => ("j", "KeyJ"),
        39 => ("'", "Quote"),
        40 => ("k", "KeyK"),
        41 => (";", "Semicolon"),
        42 => ("\\", "Backslash"),
        43 => (",", "Comma"),
        44 => ("/", "Slash"),
        45 => ("n", "KeyN"),
        46 => ("m", "KeyM"),
        47 => (".", "Period"),
        48 => ("Tab", "Tab"),
        49 => (" ", "Space"),
        50 => ("`", "Backquote"),
        51 => ("Backspace", "Backspace"),
        53 => ("Escape", "Escape"),
        96 => ("F5", "F5"),
        97 => ("F6", "F6"),
        98 => ("F7", "F7"),
        99 => ("F3", "F3"),
        100 => ("F8", "F8"),
        101 => ("F9", "F9"),
        103 => ("F11", "F11"),
        109 => ("F10", "F10"),
        111 => ("F12", "F12"),
        115 => ("Home", "Home"),
        116 => ("PageUp", "PageUp"),
        117 => ("Delete", "Delete"),
        118 => ("F4", "F4"),
        119 => ("End", "End"),
        120 => ("F2", "F2"),
        121 => ("PageDown", "PageDown"),
        122 => ("F1", "F1"),
        123 => ("ArrowLeft", "ArrowLeft"),
        124 => ("ArrowRight", "ArrowRight"),
        125 => ("ArrowDown", "ArrowDown"),
        126 => ("ArrowUp", "ArrowUp"),
        _ => return None,
    })
}

fn should_swallow_modifier_keydown(vk: i64, meta: bool, ctrl: bool, alt: bool, shift: bool) -> bool {
    if !meta && !ctrl {
        return false;
    }
    // Preserve local macOS Cmd+Q (Quit), Cmd+Opt+Esc (Force Quit), Ctrl+Space (input source switch),
    // and plain Cmd+V (paste) so Chatterfly's synthetic Cmd+V reaches Electron directly.
    if meta && !ctrl && !alt && !shift && vk == 12 {
        return false;
    }
    if meta && !ctrl && !alt && !shift && vk == 9 {
        return false;
    }
    if meta && alt && vk == 53 {
        return false;
    }
    if !meta && ctrl && !alt && !shift && vk == 49 {
        return false;
    }
    true
}

unsafe extern "C" fn tap_callback(
    _proxy: CGEventTapProxy,
    event_type: CGEventType,
    event: CGEventRef,
    _user_info: *mut c_void,
) -> CGEventRef {
    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
    {
        if let Ok(port) = TAP_PORT.lock() {
            if *port != 0 {
                CGEventTapEnable(*port as CFMachPortRef, true);
            }
        }
        return event;
    }

    if !ACTIVE.load(Ordering::Relaxed) {
        return event;
    }

    if event_type != K_CG_EVENT_KEY_DOWN && event_type != K_CG_EVENT_KEY_UP {
        return event;
    }

    let vk = CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE);
    let Some((key, code)) = map_macos_keycode(vk) else {
        return event;
    };

    let flags = CGEventGetFlags(event);
    let meta_key = (flags & K_CG_EVENT_FLAG_MASK_COMMAND) != 0;
    let shift_key = (flags & K_CG_EVENT_FLAG_MASK_SHIFT) != 0;
    let ctrl_key = (flags & K_CG_EVENT_FLAG_MASK_CONTROL) != 0;
    let alt_key = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;

    let is_down = event_type == K_CG_EVENT_KEY_DOWN;
    let should_swallow = is_down
        .then(|| {
            should_swallow_modifier_keydown(vk, meta_key, ctrl_key, alt_key, shift_key)
                && (should_swallow_for_frontmost(
                    true,
                    TARGET_PID.load(Ordering::Relaxed),
                    frontmost_focused_pid(),
                ) || {
                    swallowed_set().lock().ok().map(|mut set| set.clear());
                    false
                })
        })
        .unwrap_or_else(|| swallowed_set().lock().ok().is_some_and(|mut set| set.remove(&vk)));

    if !should_swallow {
        return event;
    }

    if is_down {
        if let Ok(mut set) = swallowed_set().lock() {
            set.insert(vk);
        }
    }

    let phase = if is_down { "down" } else { "up" };
    let line = format!(
        "{{\"type\":\"key\",\"phase\":\"{}\",\"key\":\"{}\",\"code\":\"{}\",\"metaKey\":{},\"ctrlKey\":{},\"altKey\":{},\"shiftKey\":{}}}\n",
        phase, key, code, meta_key, ctrl_key, alt_key, shift_key
    );
    let mut out = io::stdout().lock();
    let _ = out.write_all(line.as_bytes());
    let _ = out.flush();

    std::ptr::null_mut()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let target_pid = parse_target_pid_arg(&args, std::env::var("ZTERM_TARGET_PID").ok().as_deref());
    TARGET_PID.store(target_pid, Ordering::Relaxed);

    let mask: CGEventMask = (1 << K_CG_EVENT_KEY_DOWN) | (1 << K_CG_EVENT_KEY_UP);
    let tap = unsafe {
        CGEventTapCreate(
            K_CG_SESSION_EVENT_TAP,
            K_CG_HEAD_INSERT_EVENT_TAP,
            K_CG_EVENT_TAP_OPTION_DEFAULT,
            mask,
            tap_callback,
            std::ptr::null_mut(),
        )
    };

    if tap.is_null() {
        println!("{{\"type\":\"status\",\"ok\":false,\"reason\":\"tap_unavailable\"}}");
        let _ = io::stdout().flush();
        return;
    }

    unsafe {
        let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
        if source.is_null() {
            CFRelease(tap);
            println!("{{\"type\":\"status\",\"ok\":false,\"reason\":\"source_unavailable\"}}");
            let _ = io::stdout().flush();
            return;
        }
        let rl = CFRunLoopGetCurrent();
        if let Ok(mut guard) = TAP_PORT.lock() {
            *guard = tap as usize;
        }
        if let Ok(mut guard) = RUN_LOOP.lock() {
            *guard = rl as usize;
        }
        CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, true);
        CFRelease(source);

        println!("{{\"type\":\"status\",\"ok\":true}}");
        let _ = io::stdout().flush();

        std::thread::spawn(|| {
            let stdin = io::stdin();
            for line in stdin.lock().lines() {
                match line {
                    Ok(cmd) => match cmd.trim() {
                        "enable" => ACTIVE.store(true, Ordering::Relaxed),
                        "disable" => {
                            ACTIVE.store(false, Ordering::Relaxed);
                            if let Ok(mut set) = swallowed_set().lock() {
                                set.clear();
                            }
                        }
                        cmd if cmd.starts_with("target-pid ") => {
                            cmd["target-pid ".len()..]
                                .trim()
                                .parse::<i32>()
                                .ok()
                                .map(|pid| TARGET_PID.store(pid.max(0), Ordering::Relaxed));
                        }
                        "quit" => break,
                        _ => {}
                    },
                    Err(_) => break,
                }
            }
            ACTIVE.store(false, Ordering::Relaxed);
            if let Ok(rl_guard) = RUN_LOOP.lock() {
                if *rl_guard != 0 {
                    CFRunLoopStop(*rl_guard as CFRunLoopRef);
                }
            }
        });

        CFRunLoopRun();
        if let Ok(mut guard) = TAP_PORT.lock() {
            *guard = 0;
        }
        if let Ok(mut guard) = RUN_LOOP.lock() {
            *guard = 0;
        }
        CFRelease(tap);
    }
}

#[cfg(test)]
mod tests {
    use super::{map_macos_keycode, should_swallow_modifier_keydown};

    #[test]
    fn swallows_remote_shortcuts_before_appkit_beep_while_preserving_local_exit_and_ime() {
        // Cmd+C, Cmd+Space, Cmd+Tab, Cmd+Shift+V, Ctrl+C, Ctrl+A are swallowed at CGEventTap.
        assert!(should_swallow_modifier_keydown(8, true, false, false, false));
        assert!(should_swallow_modifier_keydown(49, true, false, false, false));
        assert!(should_swallow_modifier_keydown(48, true, false, false, false));
        assert!(should_swallow_modifier_keydown(9, true, false, false, true));
        assert!(should_swallow_modifier_keydown(8, false, true, false, false));
        assert!(should_swallow_modifier_keydown(0, false, true, false, false));

        // Local Cmd+Q, plain Cmd+V (for Chatterfly paste), Cmd+Opt+Esc, Ctrl+Space, plain keys, and Shift-only keys pass through.
        assert!(!should_swallow_modifier_keydown(12, true, false, false, false));
        assert!(!should_swallow_modifier_keydown(9, true, false, false, false));
        assert!(!should_swallow_modifier_keydown(53, true, false, true, false));
        assert!(!should_swallow_modifier_keydown(49, false, true, false, false));
        assert!(!should_swallow_modifier_keydown(0, false, false, false, false));
        assert!(!should_swallow_modifier_keydown(0, false, false, false, true));

        assert_eq!(map_macos_keycode(9), Some(("v", "KeyV")));
        assert_eq!(map_macos_keycode(125), Some(("ArrowDown", "ArrowDown")));
    }

    #[test]
    fn only_swallows_shortcuts_when_active_and_target_pid_is_frontmost() {
        use super::{parse_target_pid_arg, should_swallow_for_frontmost};
        assert!(!should_swallow_for_frontmost(false, 1234, Some(1234)));
        assert!(should_swallow_for_frontmost(true, 1234, Some(1234)));
        assert!(!should_swallow_for_frontmost(true, 1234, Some(5678)));
        // Fail-closed when AX frontmost lookup returns None.
        assert!(!should_swallow_for_frontmost(true, 1234, None));
        // Legacy compatibility when no target pid is configured.
        assert!(should_swallow_for_frontmost(true, 0, None));

        assert_eq!(
            parse_target_pid_arg(&["bin".into(), "--target-pid".into(), "4321".into()], None),
            4321
        );
        assert_eq!(
            parse_target_pid_arg(&["bin".into(), "--target-pid=9876".into()], None),
            9876
        );
        assert_eq!(parse_target_pid_arg(&["bin".into()], Some("2468")), 2468);
        assert_eq!(parse_target_pid_arg(&["bin".into()], None), 0);
    }
}
