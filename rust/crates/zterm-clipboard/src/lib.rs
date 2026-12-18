#[cfg(target_os = "macos")]
mod platform {
    use base64::Engine as _;
    use std::sync::{mpsc, OnceLock};

    extern "C" {
        fn zterm_clipboard_free(ptr: *mut u8);
        fn zterm_clipboard_change_count() -> i64;
        fn zterm_clipboard_read_text(out_len: *mut usize) -> *mut u8;
        fn zterm_clipboard_write_text(ptr: *const u8, len: usize) -> bool;
        fn zterm_clipboard_read_png(out_len: *mut usize) -> *mut u8;
        fn zterm_clipboard_write_png(ptr: *const u8, len: usize) -> bool;
    }

    type ClipboardJob = Box<dyn FnOnce() + Send>;

    fn clipboard_sender() -> &'static mpsc::Sender<ClipboardJob> {
        static SENDER: OnceLock<mpsc::Sender<ClipboardJob>> = OnceLock::new();
        SENDER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<ClipboardJob>();
            std::thread::Builder::new()
                .name("zterm-clipboard".to_string())
                .spawn(move || {
                    while let Ok(job) = rx.recv() {
                        job();
                    }
                })
                .expect("failed to spawn zterm-clipboard worker thread");
            tx
        })
    }

    /// Serialize AppKit `NSPasteboard.general` access onto one dedicated OS thread so
    /// concurrent tokio blocking workers never race AppKit's non-thread-safe pasteboard cache.
    fn run_on_clipboard_thread<R: Send + 'static>(
        f: impl FnOnce() -> R + Send + 'static,
    ) -> R {
        let (done_tx, done_rx) = mpsc::sync_channel::<R>(1);
        let job: ClipboardJob = Box::new(move || {
            let _ = done_tx.send(f());
        });
        clipboard_sender()
            .send(job)
            .expect("zterm-clipboard worker thread exited unexpectedly");
        done_rx
            .recv()
            .expect("zterm-clipboard worker failed to return result")
    }

    pub fn change_count() -> i64 {
        run_on_clipboard_thread(|| unsafe { zterm_clipboard_change_count() })
    }

    pub fn read_text() -> Option<String> {
        run_on_clipboard_thread(|| {
            let mut len: usize = 0;
            let ptr = unsafe { zterm_clipboard_read_text(&mut len) };
            if ptr.is_null() || len == 0 {
                return None;
            }
            let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
            let text = String::from_utf8_lossy(slice).into_owned();
            unsafe { zterm_clipboard_free(ptr) };
            Some(text)
        })
    }

    pub fn write_text(text: &str) -> bool {
        let bytes = text.as_bytes().to_vec();
        run_on_clipboard_thread(move || unsafe {
            zterm_clipboard_write_text(bytes.as_ptr(), bytes.len())
        })
    }

    pub fn read_png_base64() -> Option<String> {
        run_on_clipboard_thread(|| {
            let mut len: usize = 0;
            let ptr = unsafe { zterm_clipboard_read_png(&mut len) };
            if ptr.is_null() || len == 0 {
                return None;
            }
            let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
            let b64 = base64::engine::general_purpose::STANDARD.encode(slice);
            unsafe { zterm_clipboard_free(ptr) };
            Some(b64)
        })
    }

    pub fn write_png_base64(b64: &str) -> anyhow::Result<bool> {
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64)?;
        Ok(run_on_clipboard_thread(move || unsafe {
            zterm_clipboard_write_png(bytes.as_ptr(), bytes.len())
        }))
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
    use base64::Engine as _;
    use std::sync::Mutex;

    // All tests share the global macOS NSPasteboard.general; serialize whole-test
    // ownership so parallel unit tests cannot clearContents() mid-roundtrip.
    static TEST_PASTEBOARD_GUARD: Mutex<()> = Mutex::new(());

    #[test]
    fn roundtrips_utf8_chinese_text_via_nspasteboard() {
        let _guard = TEST_PASTEBOARD_GUARD.lock().unwrap();
        let before = change_count();
        let sample = "你好世界-Rust剪贴板-123";
        assert!(write_text(sample));
        assert!(change_count() >= before);
        let got = read_text().expect("expected clipboard text");
        assert_eq!(got, sample);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn converts_jpeg_bytes_to_valid_png_on_nspasteboard_and_rejects_invalid_bytes() {
        let _guard = TEST_PASTEBOARD_GUARD.lock().unwrap();
        // Minimal valid 1x1 PNG converted to JPEG via sips for test input.
        const PNG_1X1: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
            0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00,
            0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
            0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
            0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let dir = std::env::temp_dir().join(format!("zterm-clip-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png_path = dir.join("sample.png");
        let jpg_path = dir.join("sample.jpg");
        std::fs::write(&png_path, PNG_1X1).unwrap();
        let status = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "jpeg"])
            .arg(&png_path)
            .arg("--out")
            .arg(&jpg_path)
            .status()
            .unwrap();
        assert!(status.success());
        let jpg_bytes = std::fs::read(&jpg_path).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(jpg_bytes.starts_with(&[0xFF, 0xD8, 0xFF]));

        let jpg_b64 = base64::engine::general_purpose::STANDARD.encode(&jpg_bytes);
        assert!(write_png_base64(&jpg_b64).unwrap());
        let roundtrip_b64 = read_png_base64().expect("clipboard must expose valid PNG data");
        let roundtrip_png = base64::engine::general_purpose::STANDARD
            .decode(roundtrip_b64)
            .unwrap();
        assert!(
            roundtrip_png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
            "read_png_base64 returned non-PNG magic"
        );

        let bad_b64 = base64::engine::general_purpose::STANDARD.encode(b"not-an-image");
        assert!(!write_png_base64(&bad_b64).unwrap());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn serializes_concurrent_readonly_clipboard_calls_across_worker_threads() {
        let _guard = TEST_PASTEBOARD_GUARD.lock().unwrap();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                std::thread::spawn(|| {
                    for _ in 0..20 {
                        let _ = change_count();
                        let _ = read_text();
                        let _ = read_png_base64();
                    }
                })
            })
            .collect();
        for handle in handles {
            handle.join().expect("concurrent clipboard worker panicked");
        }
    }
}
