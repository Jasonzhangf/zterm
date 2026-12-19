use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=native/clipboard.swift");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let lib_path = out_dir.join("libzterm_clipboard_native.a");

    let status = Command::new("swiftc")
        .args([
            "-O",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-module-name",
            "ZtermClipboardNative",
            "-o",
            lib_path.to_str().unwrap(),
            "native/clipboard.swift",
        ])
        .status()
        .expect("failed to invoke swiftc");
    assert!(status.success(), "swiftc failed to compile clipboard.swift");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=zterm_clipboard_native");
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=ImageIO");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
}
