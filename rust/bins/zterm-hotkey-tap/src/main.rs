use std::collections::HashSet;
use std::ffi::c_void;
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

type CGEventRef = *mut c_void;
type CGEventTapProxy = *mut c_void;
type CFMachPortRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFRunLoopRef = *mut c_void;
type CFStringRef = *const c_void;
type CGEventMask = u64;
type CGEventFlags = u64;
type CGEventType = u32;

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
    fn CFRelease(cf: *const c_void);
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
static TAP_PORT: Mutex<usize> = Mutex::new(0);
static RUN_LOOP: Mutex<usize> = Mutex::new(0);
static SWALLOWED_DOWN: OnceLock<Mutex<HashSet<i64>>> = OnceLock::new();

fn swallowed_set() -> &'static Mutex<HashSet<i64>> {
    SWALLOWED_DOWN.get_or_init(|| Mutex::new(HashSet::new()))
}

fn map_system_hotkey(vk: i64) -> Option<(&'static str, &'static str, bool)> {
    // Returns (key, code, requires_shift)
    match vk {
        20 => Some(("3", "Digit3", true)),
        21 => Some(("4", "Digit4", true)),
        23 => Some(("5", "Digit5", true)),
        22 => Some(("6", "Digit6", true)),
        49 => Some((" ", "Space", false)),
        48 => Some(("Tab", "Tab", false)),
        _ => None,
    }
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
    let Some((key, code, requires_shift)) = map_system_hotkey(vk) else {
        return event;
    };

    let flags = CGEventGetFlags(event);
    let meta_key = (flags & K_CG_EVENT_FLAG_MASK_COMMAND) != 0;
    let shift_key = (flags & K_CG_EVENT_FLAG_MASK_SHIFT) != 0;
    let ctrl_key = (flags & K_CG_EVENT_FLAG_MASK_CONTROL) != 0;
    let alt_key = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;

    let is_down = event_type == K_CG_EVENT_KEY_DOWN;
    let should_swallow = if is_down {
        meta_key && (!requires_shift || shift_key)
    } else if let Ok(mut set) = swallowed_set().lock() {
        set.remove(&vk)
    } else {
        false
    };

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
