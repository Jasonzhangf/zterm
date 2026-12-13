#![cfg(target_os = "macos")]

use std::process::Command;

#[test]
fn clipboard_ffi_releases_images_on_a_long_lived_thread() {
    let binary = std::env::temp_dir().join(format!("zterm-clipboard-test-{}", std::process::id()));
    let build = Command::new("swiftc")
        .args(["-O", "native/clipboard.swift", "tests/main.swift", "-o"])
        .arg(&binary)
        .status()
        .expect("compile private pasteboard consumer");
    assert!(build.success());
    let result = Command::new(&binary).status();
    std::fs::remove_file(binary).expect("remove clipboard test executable");
    assert!(result.expect("run private pasteboard consumer").success());
}
