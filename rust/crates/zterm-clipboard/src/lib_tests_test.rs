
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

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn roundtrips_png_1x1_on_host_clipboard() {
        let _guard = TEST_PASTEBOARD_GUARD.lock().unwrap();
        const PNG_1X1: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
            0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00,
            0x0C, 0x49, 0x44, 0x41, 0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
            0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
            0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let b64 = base64::engine::general_purpose::STANDARD.encode(PNG_1X1);
        assert!(write_png_base64(&b64).expect("write_png_base64 must succeed"));
        let got_b64 = read_png_base64().expect("read_png_base64 must return PNG");
        let got = base64::engine::general_purpose::STANDARD
            .decode(got_b64)
            .expect("valid base64");
        assert!(got.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    }

