use crate::workspace_profile::{canonicalize, MAX_PROFILE_BYTES};
use std::cell::RefCell;

thread_local! {
    static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn workspace_profile_prepare(length: usize) -> *mut u8 {
    if length > MAX_PROFILE_BYTES {
        return std::ptr::null_mut();
    }
    BUFFER.with_borrow_mut(|buffer| {
        *buffer = vec![0; length];
        buffer.as_mut_ptr()
    })
}

/// On failure the output is a UTF-8 error and the length is negative.
#[no_mangle]
pub extern "C" fn workspace_profile_canonicalize() -> i32 {
    BUFFER.with_borrow_mut(|buffer| match canonicalize(buffer) {
        Ok(encoded) => {
            *buffer = encoded;
            buffer.len() as i32
        }
        Err(error) => {
            *buffer = error.into_bytes();
            -(buffer.len() as i32)
        }
    })
}

#[no_mangle]
pub extern "C" fn workspace_profile_output() -> *const u8 {
    BUFFER.with_borrow(|buffer| buffer.as_ptr())
}
