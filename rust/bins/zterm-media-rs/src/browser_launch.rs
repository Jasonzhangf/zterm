use crate::browser_launch_policy::{decide_remote_app_launch_action, BROWSER_PRIORITY_RULES};
pub use crate::browser_launch_policy::RemoteAppLaunchAction;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub const AUTO_LAUNCH_BROWSER_WINDOW_ID: &str = "browser:auto";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrowserKind {
    EgoLite,
    GoogleChrome,
    Chromium,
    MicrosoftEdge,
}

#[derive(Clone, Copy, Debug)]
pub struct BrowserSpec {
    pub kind: BrowserKind,
    pub app_bundle_id: &'static str,
    pub owner_name: &'static str,
    pub probe_paths: &'static [&'static str],
    pub path_bins: &'static [&'static str],
}

#[cfg(target_os = "macos")]
const BROWSER_SPECS: &[BrowserSpec] = &[
    BrowserSpec {
        kind: BrowserKind::EgoLite,
        app_bundle_id: "com.citrolabs.ego.lite",
        owner_name: "Ego Lite",
        probe_paths: &[
            "/Applications/Ego Lite.app",
            "/Applications/ego-lite.app",
            "$HOME/Applications/Ego Lite.app",
            "$HOME/Applications/ego-lite.app",
        ],
        path_bins: &[],
    },
    BrowserSpec {
        kind: BrowserKind::GoogleChrome,
        app_bundle_id: "com.google.Chrome",
        owner_name: "Google Chrome",
        probe_paths: &[
            "/Applications/Google Chrome.app",
            "$HOME/Applications/Google Chrome.app",
        ],
        path_bins: &[],
    },
    BrowserSpec {
        kind: BrowserKind::Chromium,
        app_bundle_id: "org.chromium.Chromium",
        owner_name: "Chromium",
        probe_paths: &[
            "/Applications/Chromium.app",
            "$HOME/Applications/Chromium.app",
        ],
        path_bins: &[],
    },
    BrowserSpec {
        kind: BrowserKind::MicrosoftEdge,
        app_bundle_id: "com.microsoft.edgemac",
        owner_name: "Microsoft Edge",
        probe_paths: &[
            "/Applications/Microsoft Edge.app",
            "$HOME/Applications/Microsoft Edge.app",
        ],
        path_bins: &[],
    },
];

#[cfg(target_os = "windows")]
const BROWSER_SPECS: &[BrowserSpec] = &[
    BrowserSpec {
        kind: BrowserKind::EgoLite,
        app_bundle_id: "com.citrolabs.ego.lite",
        owner_name: "Ego Lite",
        probe_paths: &[
            "%LOCALAPPDATA%\\Programs\\Ego Lite\\Ego Lite.exe",
            "%LOCALAPPDATA%\\Programs\\ego-lite\\ego-lite.exe",
            "%LOCALAPPDATA%\\Ego Lite\\Ego Lite.exe",
            "%PROGRAMFILES%\\Ego Lite\\Ego Lite.exe",
            "%PROGRAMFILES%\\ego-lite\\ego-lite.exe",
        ],
        path_bins: &["ego-lite.exe", "Ego Lite.exe"],
    },
    BrowserSpec {
        kind: BrowserKind::GoogleChrome,
        app_bundle_id: "com.google.Chrome",
        owner_name: "Google Chrome",
        probe_paths: &[
            "%PROGRAMFILES%\\Google\\Chrome\\Application\\chrome.exe",
            "%PROGRAMFILES(X86)%\\Google\\Chrome\\Application\\chrome.exe",
            "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe",
        ],
        path_bins: &["chrome.exe"],
    },
    BrowserSpec {
        kind: BrowserKind::Chromium,
        app_bundle_id: "org.chromium.Chromium",
        owner_name: "Chromium",
        probe_paths: &[
            "%LOCALAPPDATA%\\Chromium\\Application\\chrome.exe",
            "%PROGRAMFILES%\\Chromium\\Application\\chrome.exe",
        ],
        path_bins: &[],
    },
    BrowserSpec {
        kind: BrowserKind::MicrosoftEdge,
        app_bundle_id: "com.microsoft.Edge",
        owner_name: "Microsoft Edge",
        probe_paths: &[
            "%PROGRAMFILES(X86)%\\Microsoft\\Edge\\Application\\msedge.exe",
            "%PROGRAMFILES%\\Microsoft\\Edge\\Application\\msedge.exe",
            "%LOCALAPPDATA%\\Microsoft\\Edge\\Application\\msedge.exe",
        ],
        path_bins: &["msedge.exe"],
    },
];

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const BROWSER_SPECS: &[BrowserSpec] = &[
    BrowserSpec {
        kind: BrowserKind::EgoLite,
        app_bundle_id: "com.citrolabs.ego.lite",
        owner_name: "Ego Lite",
        probe_paths: &[
            "/usr/bin/ego-lite",
            "/usr/local/bin/ego-lite",
            "$HOME/.local/bin/ego-lite",
            "/opt/ego-lite/ego-lite",
        ],
        path_bins: &["ego-lite"],
    },
    BrowserSpec {
        kind: BrowserKind::GoogleChrome,
        app_bundle_id: "com.google.Chrome",
        owner_name: "Google Chrome",
        probe_paths: &[
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/opt/google/chrome/google-chrome",
        ],
        path_bins: &["google-chrome", "google-chrome-stable"],
    },
    BrowserSpec {
        kind: BrowserKind::Chromium,
        app_bundle_id: "org.chromium.Chromium",
        owner_name: "Chromium",
        probe_paths: &[
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
        ],
        path_bins: &["chromium", "chromium-browser"],
    },
    BrowserSpec {
        kind: BrowserKind::MicrosoftEdge,
        app_bundle_id: "com.microsoft.Edge",
        owner_name: "Microsoft Edge",
        probe_paths: &[
            "/usr/bin/microsoft-edge",
            "/usr/bin/microsoft-edge-stable",
        ],
        path_bins: &["microsoft-edge", "microsoft-edge-stable"],
    },
];

const BROWSER_BUNDLE_IDS: &[&str] = &[
    "com.citrolabs.ego.lite",
    "app.ego.lite",
    "com.ego.lite",
    "com.ego.browser",
    "com.google.Chrome",
    "com.google.Chrome.beta",
    "com.google.Chrome.canary",
    "com.google.Chrome.dev",
    "org.chromium.Chromium",
    "com.microsoft.edgemac",
    "com.microsoft.Edge",
    "com.apple.Safari",
    "company.thebrowser.Browser",
    "com.brave.Browser",
    "com.vivaldi.Vivaldi",
    "org.mozilla.firefox",
];

const BROWSER_OWNER_NAMES: &[&str] = &[
    "ego lite",
    "ego-lite",
    "google chrome",
    "chrome",
    "chromium",
    "microsoft edge",
    "msedge",
    "safari",
    "arc",
    "firefox",
    "brave browser",
];

fn expand_probe_path(raw: &str) -> Option<PathBuf> {
    if let Some(rest) = raw.strip_prefix("$HOME/") {
        let home = std::env::var_os("HOME")?;
        return Some(PathBuf::from(home).join(rest));
    }
    if raw.starts_with('%') {
        if let Some(end) = raw[1..].find('%') {
            let var = &raw[1..1 + end];
            let rest = raw[2 + end..].trim_start_matches(['\\', '/']);
            let base = std::env::var_os(var)?;
            return Some(PathBuf::from(base).join(rest));
        }
    }
    Some(PathBuf::from(raw))
}

fn find_in_path(bin: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(bin);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn resolve_spec_path(spec: &BrowserSpec) -> Option<PathBuf> {
    for raw in spec.probe_paths {
        if let Some(path) = expand_probe_path(raw) {
            if path.exists() {
                return Some(path);
            }
        }
    }
    for bin in spec.path_bins {
        if let Some(path) = find_in_path(bin) {
            return Some(path);
        }
    }
    None
}

pub fn is_browser_catalog_row(row: &Value) -> bool {
    let pid = row.get("pid").and_then(Value::as_i64).unwrap_or(0);
    if pid <= 0 {
        return false;
    }
    if let Some(bundle) = row.get("appBundleId").and_then(Value::as_str) {
        let trimmed = bundle.trim();
        if BROWSER_BUNDLE_IDS.contains(&trimmed) {
            return true;
        }
    }
    if let Some(owner) = row.get("ownerName").and_then(Value::as_str) {
        let lower = owner.trim().to_ascii_lowercase();
        if BROWSER_OWNER_NAMES.contains(&lower.as_str()) {
            return true;
        }
    }
    false
}

pub fn detect_installed_browser() -> Option<(&'static BrowserSpec, PathBuf)> {
    let mut ego_path: Option<PathBuf> = None;
    let mut chrome_path: Option<PathBuf> = None;
    let mut chromium_path: Option<PathBuf> = None;
    let mut edge_path: Option<PathBuf> = None;

    for spec in BROWSER_SPECS {
        let found = resolve_spec_path(spec);
        match spec.kind {
            BrowserKind::EgoLite => ego_path = found,
            BrowserKind::GoogleChrome => chrome_path = found,
            BrowserKind::Chromium => chromium_path = found,
            BrowserKind::MicrosoftEdge => edge_path = found,
        }
    }

    let has_ego = ego_path.is_some();
    let has_chrome = chrome_path.is_some();
    let has_chromium = chromium_path.is_some();
    let has_edge = edge_path.is_some();

    let kind = appsdk_table_engine::find_rule(BROWSER_PRIORITY_RULES, |r| {
        r.0 == has_ego
            && r.1.is_none_or(|b| b == has_chrome)
            && r.2.is_none_or(|b| b == has_chromium)
            && r.3.is_none_or(|b| b == has_edge)
    })
    .ok()
    .flatten()?
    .4;

    let spec = appsdk_table_engine::find_rule(BROWSER_SPECS, |s| s.kind == kind)
        .ok()
        .flatten()?;
    let path = match kind {
        BrowserKind::EgoLite => ego_path?,
        BrowserKind::GoogleChrome => chrome_path?,
        BrowserKind::Chromium => chromium_path?,
        BrowserKind::MicrosoftEdge => edge_path?,
    };
    Some((spec, path))
}

fn find_installed_browser_by_bundle(preferred_bundle_id: Option<&str>) -> Option<(&'static BrowserSpec, PathBuf)> {
    if let Some(bundle) = preferred_bundle_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(Some(spec)) = appsdk_table_engine::find_rule(BROWSER_SPECS, |s| s.app_bundle_id == bundle) {
            if let Some(path) = resolve_spec_path(spec) {
                return Some((spec, path));
            }
        }
    }
    detect_installed_browser()
}

fn synthesize_auto_launch_row(spec: &BrowserSpec) -> Value {
    json!({
        "pid": 0,
        "windowId": AUTO_LAUNCH_BROWSER_WINDOW_ID,
        "appBundleId": spec.app_bundle_id,
        "ownerName": spec.owner_name,
        "title": format!("{}（自动启动）", spec.owner_name),
        "width": 1280,
        "height": 800,
        "frame": { "x": 0.0, "y": 0.0, "width": 1280.0, "height": 800.0 },
        "displayBoundsTopLeftPx": { "x": 0, "y": 0, "width": 1280, "height": 800 },
        "workspaceTransactions": cfg!(any(target_os = "macos", target_os = "windows")),
        "geometryPolicy": "preserve",
        "workspaceAtlas": false,
        "workspaceAtlasSlots": false,
    })
}

pub fn with_auto_launch_browser_target_with(
    mut catalog: Value,
    detected_spec: Option<&'static BrowserSpec>,
) -> Value {
    let Some(spec) = detected_spec else {
        return catalog;
    };
    if let Some(windows) = catalog.get_mut("windows").and_then(Value::as_array_mut) {
        if windows.iter().any(is_browser_catalog_row) {
            return catalog;
        }
        windows.retain(|row| {
            row.get("windowId").and_then(Value::as_str) != Some(AUTO_LAUNCH_BROWSER_WINDOW_ID)
        });
        windows.push(synthesize_auto_launch_row(spec));
    }
    catalog
}

pub fn with_auto_launch_browser_target(catalog: Value) -> Value {
    let spec = detect_installed_browser().map(|(s, _)| s);
    with_auto_launch_browser_target_with(catalog, spec)
}

fn parse_live_browser_window_in_catalog(
    catalog: &Value,
    preferred_bundle_id: Option<&str>,
) -> Option<(i32, u32)> {
    let windows = catalog.get("windows").and_then(Value::as_array)?;
    let extract = |row: &Value| -> Option<(i32, u32)> {
        if !is_browser_catalog_row(row) {
            return None;
        }
        let pid = row.get("pid").and_then(Value::as_i64)? as i32;
        let wid = row
            .get("windowId")
            .and_then(Value::as_str)
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&id| id > 0)?;
        Some((pid, wid))
    };
    if let Some(bundle) = preferred_bundle_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = windows
            .iter()
            .filter(|r| r.get("appBundleId").and_then(Value::as_str) == Some(bundle))
            .find_map(extract)
        {
            return Some(found);
        }
    }
    windows.iter().find_map(extract)
}

fn find_live_browser_window(preferred_bundle_id: Option<&str>) -> Option<(i32, u32)> {
    let raw = zterm_capture_vt::list_window_targets_json();
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    parse_live_browser_window_in_catalog(&parsed, preferred_bundle_id)
}

#[cfg(any(test, not(any(target_os = "macos", target_os = "windows"))))]
fn is_uid_zero_in_proc_status(status: &str) -> bool {
    status.lines().any(|line| {
        if let Some(rest) = line.strip_prefix("Uid:") {
            rest.split_whitespace().take(2).any(|uid| uid == "0")
        } else {
            false
        }
    })
}

#[cfg(any(test, not(any(target_os = "macos", target_os = "windows"))))]
fn build_linux_browser_args(is_root: bool, home_dir: Option<&str>) -> Vec<String> {
    let plan = crate::linux_browser_policy::resolve_linux_browser_launch_plan(
        1280,
        720,
        crate::linux_browser_pin::read_linux_browser_ua_profile_index(),
    );
    let mut args = vec![
        "--new-window".to_string(),
        "--start-maximized".to_string(),
        "--window-position=0,0".to_string(),
        "--window-size=1920,1080".to_string(),
        format!("--user-agent={}", plan.user_agent),
    ];
    if is_root {
        args.push("--no-sandbox".to_string());
        args.push("--test-type".to_string());
        args.push("--disable-dev-shm-usage".to_string());
        let base_home = home_dir
            .map(str::trim)
            .filter(|h| !h.is_empty())
            .unwrap_or("/root");
        args.push(format!("--user-data-dir={base_home}/.zterm/browser-profile"));
    }
    args.push("about:blank".to_string());
    args
}

#[cfg(any(test, not(any(target_os = "macos", target_os = "windows"))))]
pub fn build_linux_virtual_display_browser_args(
    is_root: bool,
    home_dir: Option<&str>,
    width: u32,
    height: u32,
) -> Vec<String> {
    let base_home = home_dir
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .unwrap_or("/root");
    let plan = crate::linux_browser_policy::resolve_linux_browser_launch_plan(
        width,
        height,
        crate::linux_browser_pin::read_linux_browser_ua_profile_index(),
    );
    let mut args = vec![
        "--new-window".to_string(),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-session-crashed-bubble".to_string(),
        "--window-position=0,0".to_string(),
        format!("--window-size={},{}", plan.logical_w, plan.logical_h),
        format!("--force-device-scale-factor={}", plan.scale_factor),
        format!("--user-agent={}", plan.user_agent),
        format!("--user-data-dir={base_home}/.zterm/browser-profile-vdisp"),
    ];
    if is_root {
        args.push("--no-sandbox".to_string());
        args.push("--test-type".to_string());
        args.push("--disable-dev-shm-usage".to_string());
    }
    args.push("about:blank".to_string());
    args
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn launch_browser_on_linux_virtual_display(
    preferred_bundle_id: Option<&str>,
    display_id: u32,
    width: u32,
    height: u32,
) -> Result<(), &'static str> {
    let Some((spec, path)) = find_installed_browser_by_bundle(preferred_bundle_id) else {
        return Err("主机未安装 Chrome 或 Ego Lite 浏览器。");
    };
    let is_root = is_linux_root_process();
    let home_dir = std::env::var("HOME").ok();
    let base_home = home_dir.as_deref().unwrap_or("/root");
    crate::linux_browser_pin::reset_vdisp_window_placement(base_home);
    let (safe_w, safe_h) = crate::linux_browser_policy::resolve_linux_virtual_display_size(width, height);
    let args = build_linux_virtual_display_browser_args(is_root, home_dir.as_deref(), safe_w, safe_h);
    tracing::info!(
        bundle_id = spec.app_bundle_id,
        owner_name = spec.owner_name,
        display_id,
        width = safe_w,
        height = safe_h,
        path = %path.display(),
        "launching browser inside Linux Xvfb phone virtual display"
    );
    Command::new(&path)
        .args(&args)
        .env("DISPLAY", format!(":{display_id}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "在虚拟适配屏启动浏览器失败，请检查浏览器或显示环境。")?;
    crate::linux_browser_pin::pin_linux_browser_window_async(display_id, safe_w, safe_h);
    std::thread::sleep(std::time::Duration::from_millis(500));
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn is_linux_root_process() -> bool {
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        return is_uid_zero_in_proc_status(&status);
    }
    std::env::var("USER").ok().as_deref() == Some("root")
}

fn spawn_browser_process(spec: &BrowserSpec, path: &std::path::Path) -> Result<(), &'static str> {
    #[cfg(target_os = "macos")]
    {
        let _ = spec;
        Command::new("open")
            .arg("-a")
            .arg(path)
            .arg("about:blank")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "自动启动浏览器失败，请检查浏览器权限或安装路径。")?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        let _ = spec;
        Command::new(path)
            .args(["--new-window", "about:blank"])
            .creation_flags(DETACHED_PROCESS)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "自动启动浏览器失败，请检查浏览器安装状态。")?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = spec;
        let display = zterm_capture_vt::ensure_live_x11_display().unwrap_or_else(|| ":99".to_string());
        std::env::set_var("DISPLAY", &display);
        let is_root = is_linux_root_process();
        let home_dir = std::env::var("HOME").ok();
        let args = build_linux_browser_args(is_root, home_dir.as_deref());
        let mut cmd = Command::new(path);
        cmd.args(&args)
            .env("DISPLAY", display.trim())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        cmd.spawn()
            .map_err(|_| "自动启动浏览器失败，请检查浏览器或显示环境。")?;
        return Ok(());
    }
}

pub fn ensure_and_discover_browser_window(
    preferred_bundle_id: Option<&str>,
) -> Result<Option<(i32, u32)>, &'static str> {
    if zterm_capture_vt::APP_WINDOW_CAPTURE_AVAILABLE {
        if let Some(found) = find_live_browser_window(preferred_bundle_id) {
            return Ok(Some(found));
        }
    }
    let Some((spec, path)) = find_installed_browser_by_bundle(preferred_bundle_id) else {
        return Err("主机未安装 Chrome 或 Ego Lite 浏览器。");
    };
    tracing::info!(
        bundle_id = spec.app_bundle_id,
        owner_name = spec.owner_name,
        path = %path.display(),
        "auto-launching host browser for remote stream"
    );
    spawn_browser_process(spec, &path)?;
    if !zterm_capture_vt::APP_WINDOW_CAPTURE_AVAILABLE {
        std::thread::sleep(std::time::Duration::from_millis(600));
        return Ok(None);
    }
    for _ in 0..24 {
        std::thread::sleep(std::time::Duration::from_millis(250));
        if let Some(found) = find_live_browser_window(Some(spec.app_bundle_id)) {
            return Ok(Some(found));
        }
    }
    Err("浏览器已启动，但未检测到可见窗口，请重试。")
}

pub fn is_safe_launch_identifier(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return false;
    }
    !trimmed.chars().any(|ch| ch.is_control() || ch == '/' || ch == '\\' || ch == '\0')
        && !trimmed.starts_with('-')
}

pub fn launch_remote_window_target(
    kind: &str,
    app_name: Option<&str>,
    app_bundle_id: Option<&str>,
    new_window: bool,
) -> (&'static str, Option<String>) {
    let action = decide_remote_app_launch_action(kind, app_bundle_id, app_name);
    match action {
        RemoteAppLaunchAction::RejectInvalid => (
            "failed",
            Some("无效的应用或浏览器启动参数".to_string()),
        ),
        RemoteAppLaunchAction::LaunchBrowser => {
            let preferred = app_bundle_id.map(str::trim).filter(|s| is_safe_launch_identifier(s));
            let Some((spec, path)) = find_installed_browser_by_bundle(preferred) else {
                return ("failed", Some("主机未安装 Chrome 或 Ego Lite 浏览器。".to_string()));
            };
            #[cfg(target_os = "macos")]
            {
                let mut cmd = Command::new("open");
                if new_window {
                    cmd.arg("-n");
                }
                cmd.arg("-a")
                    .arg(&path)
                    .arg("about:blank")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                return match cmd.spawn() {
                    Ok(_) => ("launched", None),
                    Err(err) => ("failed", Some(format!("启动 {} 失败: {err}", spec.owner_name))),
                };
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = new_window;
                return match spawn_browser_process(spec, &path) {
                    Ok(()) => ("launched", None),
                    Err(err) => ("failed", Some(err.to_string())),
                };
            }
        }
        RemoteAppLaunchAction::LaunchAppByBundle | RemoteAppLaunchAction::LaunchAppByName => {
            #[cfg(target_os = "macos")]
            {
                let mut cmd = Command::new("open");
                if action == RemoteAppLaunchAction::LaunchAppByBundle {
                    cmd.arg("-b").arg(app_bundle_id.unwrap_or("").trim());
                } else {
                    cmd.arg("-a").arg(app_name.unwrap_or("").trim());
                }
                cmd.stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                match cmd.spawn() {
                    Ok(_) => ("launched", None),
                    Err(err) => ("failed", Some(format!("启动应用失败: {err}"))),
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (new_window, app_name, app_bundle_id);
                ("unsupported", Some("当前平台暂不支持按名称远程启动桌面应用".to_string()))
            }
        }
    }
}

#[cfg(test)]
#[path = "browser_launch_tests_test.rs"]
mod tests;
