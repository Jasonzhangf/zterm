use std::ffi::c_void;

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub(super) struct CGPoint {
    pub(super) x: f64,
    pub(super) y: f64,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub(super) struct CGSize {
    pub(super) width: f64,
    pub(super) height: f64,
}

pub(super) type CGEventRef = *mut c_void;
pub(super) type CGEventSourceRef = *mut c_void;
pub(super) type CGEventTapLocation = u32;
pub(super) type CGEventType = u32;
pub(super) type CGMouseButton = u32;
pub(super) type CGScrollEventUnit = u32;
pub(super) type CGEventFlags = u64;
pub(super) type CGKeyCode = u16;

pub(super) const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
pub(super) const K_CG_HID_EVENT_TAP: CGEventTapLocation = 0;
pub(super) const K_CG_SESSION_EVENT_TAP: CGEventTapLocation = 1;

pub(super) const K_CG_EVENT_LEFT_MOUSE_DOWN: CGEventType = 1;
pub(super) const K_CG_EVENT_LEFT_MOUSE_UP: CGEventType = 2;
pub(super) const K_CG_EVENT_RIGHT_MOUSE_DOWN: CGEventType = 3;
pub(super) const K_CG_EVENT_RIGHT_MOUSE_UP: CGEventType = 4;
pub(super) const K_CG_EVENT_MOUSE_MOVED: CGEventType = 5;
pub(super) const K_CG_EVENT_LEFT_MOUSE_DRAGGED: CGEventType = 6;
pub(super) const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: CGEventType = 7;
pub(super) const K_CG_EVENT_FLAGS_CHANGED: CGEventType = 12;
pub(super) const K_CG_EVENT_OTHER_MOUSE_DOWN: CGEventType = 25;
pub(super) const K_CG_EVENT_OTHER_MOUSE_UP: CGEventType = 26;
pub(super) const K_CG_EVENT_OTHER_MOUSE_DRAGGED: CGEventType = 27;

pub(super) const K_CG_MOUSE_BUTTON_LEFT: CGMouseButton = 0;
pub(super) const K_CG_MOUSE_BUTTON_RIGHT: CGMouseButton = 1;
pub(super) const K_CG_MOUSE_BUTTON_CENTER: CGMouseButton = 2;

pub(super) const K_CG_SCROLL_EVENT_UNIT_PIXEL: CGScrollEventUnit = 0;
pub(super) const K_CG_SCROLL_EVENT_UNIT_LINE: CGScrollEventUnit = 1;

pub(super) const K_CG_EVENT_FLAG_MASK_SHIFT: CGEventFlags = 0x0002_0000;
pub(super) const K_CG_EVENT_FLAG_MASK_CONTROL: CGEventFlags = 0x0004_0000;
pub(super) const K_CG_EVENT_FLAG_MASK_ALTERNATE: CGEventFlags = 0x0008_0000;
pub(super) const K_CG_EVENT_FLAG_MASK_COMMAND: CGEventFlags = 0x0010_0000;
pub(super) const K_CG_EVENT_SOURCE_USER_DATA: u32 = 42;

pub(super) unsafe fn post_tagged_cg_event(tap: CGEventTapLocation, event: CGEventRef) {
    if !event.is_null() {
        CGEventSetIntegerValueField(event, K_CG_EVENT_SOURCE_USER_DATA, crate::ZTERM_INJECTED_EVENT_TAG);
        CGEventPost(tap, event);
    }
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    pub(super) static kCFBooleanTrue: *const c_void;
    pub(super) static kCFBooleanFalse: *const c_void;
    pub(super) fn CFRelease(cf: *const c_void);
    pub(super) fn CFBooleanGetValue(boolean: *const c_void) -> bool;
    pub(super) fn CFStringCreateWithCString(
        alloc: *const c_void,
        c_str: *const i8,
        encoding: u32,
    ) -> *const c_void;
    pub(super) fn CFStringGetCString(
        the_string: *const c_void,
        buffer: *mut i8,
        buffer_size: isize,
        encoding: u32,
    ) -> bool;
    pub(super) fn CFArrayGetCount(the_array: *const c_void) -> isize;
    pub(super) fn CFArrayGetValueAtIndex(the_array: *const c_void, idx: isize) -> *const c_void;
    pub(super) fn CFDictionaryGetValue(the_dict: *const c_void, key: *const c_void) -> *const c_void;
    pub(super) fn CFNumberGetValue(number: *const c_void, number_type: i32, value: *mut c_void) -> bool;
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub(super) struct CGRect {
    pub(super) origin: CGPoint,
    pub(super) size: CGSize,
}

pub(super) const K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW: u32 = 1 << 3;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub(super) fn CGMainDisplayID() -> u32;
    pub(super) fn CGDisplayBounds(display: u32) -> CGRect;
    pub(super) fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
    pub(super) fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut CGRect) -> bool;
    pub(super) fn CGSessionCopyCurrentDictionary() -> *const c_void;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub(super) fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
    pub(super) fn CGEventSourceSetLocalEventsSuppressionInterval(
        source: CGEventSourceRef,
        seconds: f64,
    );
    pub(super) fn CGAssociateMouseAndMouseCursorPosition(connected: bool) -> i32;
    pub(super) fn CGEventCreateMouseEvent(
        source: CGEventSourceRef,
        mouse_type: CGEventType,
        mouse_cursor_position: CGPoint,
        mouse_button: CGMouseButton,
    ) -> CGEventRef;
    pub(super) fn CGEventCreateScrollWheelEvent2(
        source: CGEventSourceRef,
        units: CGScrollEventUnit,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
        wheel3: i32,
    ) -> CGEventRef;
    pub(super) fn CGEventCreateKeyboardEvent(
        source: CGEventSourceRef,
        virtual_key: CGKeyCode,
        key_down: bool,
    ) -> CGEventRef;
    pub(super) fn CGEventKeyboardSetUnicodeString(
        event: CGEventRef,
        string_length: usize,
        unicode_string: *const u16,
    );
    pub(super) fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
    pub(super) fn CGEventSetFlags(event: CGEventRef, flags: CGEventFlags);
    pub(super) fn CGEventSetType(event: CGEventRef, event_type: CGEventType);
    pub(super) fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    pub(super) fn CGEventPost(tap: CGEventTapLocation, event: CGEventRef);
    pub(super) fn CGWarpMouseCursorPosition(new_cursor_position: CGPoint) -> i32;
}
