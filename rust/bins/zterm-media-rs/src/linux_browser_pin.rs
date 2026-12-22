//! OS IO helpers for pinning Chromium windows 1:1 on Linux Xvfb displays
//! and relaunching Chromium after `swap_resolution` replaces the Xvfb screen.

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn pin_linux_browser_window_async(display_id: u32, width: u32, height: u32) {
    let display_env = format!(":{display_id}");
    std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(6);
        while std::time::Instant::now() < deadline {
            let wid = find_x11_browser_window(&display_env);
            if let Some(wid) = wid {
                let ok = std::process::Command::new("xdotool")
                    .env("DISPLAY", &display_env)
                    .args([
                        "windowmove",
                        "--sync",
                        &wid,
                        "0",
                        "0",
                        "windowsize",
                        "--sync",
                        &wid,
                        &width.to_string(),
                        &height.to_string(),
                    ])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false);
                if ok {
                    tracing::info!(
                        disp = display_env.as_str(),
                        wid = wid.as_str(),
                        width,
                        height,
                        "pinned Linux virtual-display browser window 1:1"
                    );
                    return;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        tracing::warn!(
            disp = display_env.as_str(),
            width,
            height,
            "timed out waiting to pin Linux browser window via xdotool"
        );
    });
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn find_x11_browser_window(display: &str) -> Option<String> {
    for args in [
        &["search", "--onlyvisible", "--class", "chrome"][..],
        &["search", "--onlyvisible", "--class", "chromium"][..],
        &["search", "--onlyvisible", "--name", "."][..],
    ] {
        let output = std::process::Command::new("xdotool")
            .env("DISPLAY", display)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        if !output.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        if let Some(last) = text.lines().map(str::trim).filter(|l| !l.is_empty()).last() {
            return Some(last.to_string());
        }
    }
    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn read_linux_browser_ua_profile_index() -> usize {
    let raw = std::env::var("ZTERM_LINUX_BROWSER_UA_PROFILE").ok();
    crate::linux_browser_policy::resolve_ua_profile_index_from_name(raw.as_deref())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[allow(dead_code)]
pub fn read_linux_browser_ua_profile_index() -> usize {
    let raw = std::env::var("ZTERM_LINUX_BROWSER_UA_PROFILE").ok();
    crate::linux_browser_policy::resolve_ua_profile_index_from_name(raw.as_deref())
}

/// Remove stale saved browser window placement from the dedicated vdisp profile
/// before launch so Chromium never re-opens at a previous container's size.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn reset_vdisp_window_placement(home_dir: &str) {
    let prefs_path = std::path::PathBuf::from(home_dir)
        .join(".zterm/browser-profile-vdisp/Default/Preferences");
    let Ok(raw) = std::fs::read_to_string(&prefs_path) else {
        return;
    };
    let Ok(mut doc) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    if let Some(browser) = doc.get_mut("browser").and_then(serde_json::Value::as_object_mut) {
        if browser.remove("window_placement").is_some() {
            if let Ok(next) = serde_json::to_string(&doc) {
                let _ = std::fs::write(&prefs_path, next);
            }
        }
    }
}

/// After `swap_resolution` creates a brand-new Linux Xvfb screen, re-launch
/// Chromium if the caller adapted `AutoLaunchBrowser`.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn relaunch_browser_after_linux_swap(
    is_auto_browser: bool,
    preferred_bundle: Option<String>,
    display_id: u32,
    width: u32,
    height: u32,
) {
    if !is_auto_browser {
        return;
    }
    std::thread::spawn(move || {
        if let Err(err) = crate::browser_launch::launch_browser_on_linux_virtual_display(
            preferred_bundle.as_deref(),
            display_id,
            width,
            height,
        ) {
            tracing::warn!(display_id, width, height, err, "relaunch browser after Xvfb swap failed");
        }
    });
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[allow(dead_code)]
pub fn relaunch_browser_after_linux_swap(
    _is_auto_browser: bool,
    _preferred_bundle: Option<String>,
    _display_id: u32,
    _width: u32,
    _height: u32,
) {
}
