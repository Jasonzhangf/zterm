use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=native/capture_vt.swift");
    println!("cargo:rerun-if-changed=native/wake_policy.h");
    println!("cargo:rerun-if-changed=native/virtual_display.m");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let lib_path = out_dir.join("libzterm_capture_vt_native.a");
    let vdisp_obj = out_dir.join("virtual_display.o");
    let vdisp_lib = out_dir.join("libzterm_vdisp_native.a");

    let clang_status = Command::new("clang")
        .args([
            "-fobjc-arc",
            "-O2",
            "-c",
            "native/virtual_display.m",
            "-o",
            vdisp_obj.to_str().unwrap(),
        ])
        .status()
        .expect("failed to invoke clang for virtual_display.m");
    assert!(clang_status.success(), "clang failed to compile virtual_display.m");

    let ar_status = Command::new("ar")
        .args(["rcs", vdisp_lib.to_str().unwrap(), vdisp_obj.to_str().unwrap()])
        .status()
        .expect("failed to invoke ar for libzterm_vdisp_native.a");
    assert!(ar_status.success(), "ar failed to archive libzterm_vdisp_native.a");

    let status = Command::new("swiftc")
        .args([
            "-O",
            "-parse-as-library",
            "-import-objc-header",
            "native/wake_policy.h",
            "-emit-library",
            "-static",
            "-module-name",
            "ZtermCaptureVtNative",
            "-o",
            lib_path.to_str().unwrap(),
            "native/capture_vt.swift",
        ])
        .status()
        .expect("failed to invoke swiftc");
    assert!(status.success(), "swiftc failed to compile capture_vt.swift");

    // Link Swift runtime & Apple frameworks
    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=zterm_capture_vt_native");
    println!("cargo:rustc-link-lib=static=zterm_vdisp_native");
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    if let Ok(output) = Command::new("xcrun").args(["--show-sdk-path"]).output() {
        if output.status.success() {
            let sdk = String::from_utf8_lossy(&output.stdout).trim().to_string();
            println!("cargo:rustc-link-search=native={}/usr/lib/swift", sdk);
        }
    }
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=AudioToolbox");
    println!("cargo:rustc-link-lib=framework=CoreAudio");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=CoreMedia");
    println!("cargo:rustc-link-lib=framework=CoreVideo");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=CoreImage");
    println!("cargo:rustc-link-lib=framework=Metal");
    println!("cargo:rustc-link-lib=framework=IOKit");
    println!("cargo:rustc-link-lib=framework=VideoToolbox");
    println!("cargo:rustc-link-lib=framework=ScreenCaptureKit");
}
