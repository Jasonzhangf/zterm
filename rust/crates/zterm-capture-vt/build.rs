use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=native/capture_vt.swift");
    println!("cargo:rerun-if-changed=native/service_permissions.swift");
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let lib_path = out_dir.join("libzterm_capture_vt_native.a");

    let deployment_target = env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "15.0".to_owned());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        Ok("x86_64") => "x86_64",
        target => panic!("unsupported Swift macOS target architecture: {target:?}"),
    };
    let status = Command::new("swiftc")
        .args([
            "-target",
            &format!("{arch}-apple-macosx{deployment_target}"),
            "-O",
            "-parse-as-library",
            "-emit-library",
            "-static",
            "-module-name",
            "ZtermCaptureVtNative",
            "-o",
            lib_path.to_str().unwrap(),
            "native/capture_vt.swift",
            "native/service_permissions.swift",
        ])
        .status()
        .expect("failed to invoke swiftc");
    assert!(status.success(), "swiftc failed to compile capture_vt.swift");

    // Link Swift runtime & Apple frameworks
    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=zterm_capture_vt_native");
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    if let Ok(output) = Command::new("xcrun").args(["--show-sdk-path"]).output() {
        if output.status.success() {
            let sdk = String::from_utf8_lossy(&output.stdout).trim().to_string();
            println!("cargo:rustc-link-search=native={}/usr/lib/swift", sdk);
        }
    }
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=CoreMedia");
    println!("cargo:rustc-link-lib=framework=CoreVideo");
    println!("cargo:rustc-link-lib=framework=CoreGraphics");
    println!("cargo:rustc-link-lib=framework=VideoToolbox");
    println!("cargo:rustc-link-lib=framework=ScreenCaptureKit");
}
