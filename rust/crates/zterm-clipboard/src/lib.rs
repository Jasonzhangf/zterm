#[cfg(target_os = "macos")]
mod platform {
    use base64::Engine as _;

    extern "C" {
        fn zterm_clipboard_free(ptr: *mut u8);
        fn zterm_clipboard_change_count() -> i64;
        fn zterm_clipboard_read_text(out_len: *mut usize) -> *mut u8;
        fn zterm_clipboard_write_text(ptr: *const u8, len: usize) -> bool;
        fn zterm_clipboard_read_png(out_len: *mut usize) -> *mut u8;
        fn zterm_clipboard_write_png(ptr: *const u8, len: usize) -> bool;
    }

    pub fn change_count() -> i64 {
        unsafe { zterm_clipboard_change_count() }
    }

    pub fn read_text() -> Option<String> {
        let mut len: usize = 0;
        let ptr = unsafe { zterm_clipboard_read_text(&mut len) };
        if ptr.is_null() || len == 0 {
            return None;
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        let text = String::from_utf8_lossy(slice).into_owned();
        unsafe { zterm_clipboard_free(ptr) };
        Some(text)
    }

    pub fn write_text(text: &str) -> bool {
        let bytes = text.as_bytes();
        unsafe { zterm_clipboard_write_text(bytes.as_ptr(), bytes.len()) }
    }

    pub fn read_png_base64() -> Option<String> {
        let mut len: usize = 0;
        let ptr = unsafe { zterm_clipboard_read_png(&mut len) };
        if ptr.is_null() || len == 0 {
            return None;
        }
        let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
        let b64 = base64::engine::general_purpose::STANDARD.encode(slice);
        unsafe { zterm_clipboard_free(ptr) };
        Some(b64)
    }

    pub fn write_png_base64(b64: &str) -> anyhow::Result<bool> {
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64)?;
        Ok(unsafe { zterm_clipboard_write_png(bytes.as_ptr(), bytes.len()) })
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn change_count() -> i64 { 0 }
    pub fn read_text() -> Option<String> { None }
    pub fn write_text(_text: &str) -> bool { false }
    pub fn read_png_base64() -> Option<String> { None }
    pub fn write_png_base64(_b64: &str) -> anyhow::Result<bool> { Ok(false) }
}

pub use platform::{change_count, read_png_base64, read_text, write_png_base64, write_text};

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static TRANSIENT_PASTE_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn begin_transient_paste_window(duration_ms: u64) {
    let until = now_epoch_ms().saturating_add(duration_ms);
    TRANSIENT_PASTE_UNTIL_MS.fetch_max(until, Ordering::SeqCst);
}

pub fn is_transient_paste_active() -> bool {
    now_epoch_ms() < TRANSIENT_PASTE_UNTIL_MS.load(Ordering::SeqCst)
}

pub fn text_signature(text: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in text.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("txt:{}:{:016x}", text.len(), hash)
}

pub fn image_signature(b64: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in b64.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("img:{}:{:016x}", b64.len(), hash)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_utf8_chinese_text_via_nspasteboard() {
        let before = change_count();
        let sample = "你好世界-Rust剪贴板-123";
        assert!(write_text(sample));
        assert!(change_count() >= before);
        let got = read_text().expect("expected clipboard text");
        assert_eq!(got, sample);
    }
}
