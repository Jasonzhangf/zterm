use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(target_os = "macos")]
const MACOS_CATALOG_SWIFT: &str = r#"
import AppKit
import CoreGraphics
import Foundation

func number(_ value: Any?) -> Double? {
    if let number = value as? NSNumber { return number.doubleValue }
    return nil
}

func rectDict(_ rect: CGRect) -> [String: Any] {
    return [
        "x": Int(rect.origin.x.rounded()),
        "y": Int(rect.origin.y.rounded()),
        "width": Int(rect.size.width.rounded()),
        "height": Int(rect.size.height.rounded()),
    ]
}

func activeDisplays() -> [CGDirectDisplayID] {
    var count: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &count)
    guard count > 0 else { return [] }
    var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
    CGGetActiveDisplayList(count, &displays, &count)
    return Array(displays.prefix(Int(count)))
}

func intersectionArea(_ lhs: CGRect, _ rhs: CGRect) -> Double {
    let intersection = lhs.intersection(rhs)
    if intersection.isNull || intersection.isEmpty { return 0 }
    return Double(max(0, intersection.width)) * Double(max(0, intersection.height))
}

func bestDisplay(for frame: CGRect) -> (id: CGDirectDisplayID, bounds: CGRect)? {
    var best: (id: CGDirectDisplayID, bounds: CGRect, area: Double)? = nil
    for displayId in activeDisplays() {
        let bounds = CGDisplayBounds(displayId)
        let area = intersectionArea(frame, bounds)
        guard area > 0 else { continue }
        if best == nil || area > best!.area {
            best = (displayId, bounds, area)
        }
    }
    return best.map { ($0.id, $0.bounds) }
}

let windowInfoList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
var windows: [[String: Any]] = []

if let mainDisplayId = activeDisplays().first {
    let mainBounds = CGDisplayBounds(mainDisplayId)
    windows.append([
        "windowId": "display:\(mainDisplayId)",
        "ownerName": "桌面全屏",
        "appBundleId": "com.zterm.desktop",
        "pid": 0,
        "title": "全屏桌面 (\(Int(mainBounds.width.rounded()))×\(Int(mainBounds.height.rounded())))",
        "frame": rectDict(mainBounds),
        "displayId": String(mainDisplayId),
        "displayBoundsTopLeftPx": rectDict(mainBounds),
    ])
}

for info in windowInfoList {
    guard let layerValue = number(info[kCGWindowLayer as String]), Int(layerValue) == 0 else { continue }
    let alpha = number(info[kCGWindowAlpha as String]) ?? 1
    if alpha <= 0 { continue }
    guard
        let pidNumber = info[kCGWindowOwnerPID as String] as? NSNumber,
        let bounds = info[kCGWindowBounds as String] as? [String: Any],
        let x = number(bounds["X"]),
        let y = number(bounds["Y"]),
        let width = number(bounds["Width"]),
        let height = number(bounds["Height"])
    else { continue }
    if width < 40 || height < 40 { continue }
    let pid = pidNumber.intValue
    let ownerName = info[kCGWindowOwnerName as String] as? String ?? ""
    let rawTitle = info[kCGWindowName as String] as? String ?? ""
    let appBundleId = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier ?? ""
    let windowId = (info[kCGWindowNumber as String] as? NSNumber)?.stringValue ?? ""
    let title = rawTitle.isEmpty ? (ownerName.isEmpty ? appBundleId : ownerName) : rawTitle
    let frameRect = CGRect(x: x, y: y, width: width, height: height)
    var entry: [String: Any] = [
        "windowId": windowId,
        "ownerName": ownerName,
        "appBundleId": appBundleId,
        "pid": pid,
        "title": title,
        "frame": rectDict(frameRect),
    ]
    if let display = bestDisplay(for: frameRect) {
        entry["displayId"] = String(display.id)
        entry["displayBoundsTopLeftPx"] = rectDict(display.bounds)
    }
    windows.append(entry)
}

let data = try JSONSerialization.data(withJSONObject: ["windows": windows], options: [])
FileHandle.standardOutput.write(data)
"#;

pub struct RemoteWindowCatalog {
    cache_dir: PathBuf,
    cached_targets: Mutex<Vec<Value>>,
}

impl RemoteWindowCatalog {
    pub fn new(zterm_dir: &std::path::Path) -> Arc<Self> {
        let catalog = Arc::new(Self {
            cache_dir: zterm_dir.join("cache"),
            cached_targets: Mutex::new(Vec::new()),
        });
        let bg = Arc::clone(&catalog);
        tokio::spawn(async move {
            bg.refresh_once().await;
            let mut interval = tokio::time::interval(Duration::from_secs(5));
            loop {
                interval.tick().await;
                bg.refresh_once().await;
            }
        });
        catalog
    }

    pub async fn list_targets(&self, request_id: &str) -> Value {
        let current = self.cached_targets.lock().unwrap().clone();
        let targets = if current.is_empty() {
            self.refresh_once().await;
            self.cached_targets.lock().unwrap().clone()
        } else {
            current
        };
        json!({
            "requestId": request_id,
            "targets": targets,
        })
    }

    async fn refresh_once(&self) {
        let cache_dir = self.cache_dir.clone();
        let res = tokio::task::spawn_blocking(move || scan_targets_blocking(&cache_dir)).await;
        if let Ok(Ok(targets)) = res {
            *self.cached_targets.lock().unwrap() = targets;
        }
    }
}

fn build_manifest_from_window(w: &Value, now: &str) -> Option<Value> {
    let window_id = w.get("windowId")?.as_str()?;
    let pid = w.get("pid").and_then(|v| v.as_i64()).unwrap_or(0);
    let app_bundle_id = w.get("appBundleId").and_then(|v| v.as_str()).unwrap_or("");
    let owner_name = w.get("ownerName").and_then(|v| v.as_str()).unwrap_or("");
    let title = w
        .get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .or_else(|| if !owner_name.is_empty() { Some(owner_name) } else { None })
        .unwrap_or(window_id);
    let frame = w.get("frame")?.clone();
    let mut capture = json!({
        "source": "ScreenCaptureKit",
        "coordinateSpace": "macos-top-left-px",
        "scale": 1,
        "createdAt": now,
    });
    if let Some(did) = w.get("displayId").and_then(|v| v.as_str()) {
        capture["displayId"] = json!(did);
    }
    if let Some(db) = w.get("displayBoundsTopLeftPx") {
        capture["displayBoundsTopLeftPx"] = db.clone();
    }
    let mut video_target = json!({
        "kind": "app-window",
        "appBundleId": app_bundle_id,
        "pid": pid,
        "windowId": window_id,
        "title": title,
        "windowBoundsTopLeftPx": frame,
        "cropRectTopLeftPx": frame,
    });
    if !owner_name.is_empty() {
        video_target["ownerName"] = json!(owner_name);
    }
    Some(json!({
        "streamTargetId": format!("app-window:{pid}:{window_id}"),
        "videoTarget": video_target,
        "inputTarget": { "kind": "app-window" },
        "streamMode": "interactive",
        "focusPolicy": "bring-to-focus",
        "inputRoute": "os-event",
        "capture": capture,
    }))
}

#[cfg(target_os = "macos")]
fn scan_targets_blocking(cache_dir: &std::path::Path) -> anyhow::Result<Vec<Value>> {
    use std::fs;
    use std::process::Command;

    fs::create_dir_all(cache_dir)?;
    let bin_path = cache_dir.join("zterm-macos-window-catalog-v1");
    let src_path = cache_dir.join("zterm-macos-window-catalog-v1.swift");
    if !bin_path.exists() {
        fs::write(&src_path, MACOS_CATALOG_SWIFT)?;
        let compile = Command::new("/usr/bin/swiftc")
            .args([
                "-O",
                src_path.to_str().unwrap_or(""),
                "-o",
                bin_path.to_str().unwrap_or(""),
            ])
            .output()?;
        if !compile.status.success() {
            let out = Command::new("/usr/bin/swift").arg(&src_path).output()?;
            if !out.status.success() {
                anyhow::bail!("swift catalog failed");
            }
            return parse_catalog_json(&out.stdout);
        }
    }
    let out = Command::new(&bin_path).output()?;
    if !out.status.success() {
        anyhow::bail!("compiled catalog failed");
    }
    parse_catalog_json(&out.stdout)
}

#[cfg(not(target_os = "macos"))]
fn scan_targets_blocking(_cache_dir: &std::path::Path) -> anyhow::Result<Vec<Value>> {
    Ok(vec![])
}

#[cfg(target_os = "macos")]
fn parse_catalog_json(stdout: &[u8]) -> anyhow::Result<Vec<Value>> {
    let parsed: Value = serde_json::from_slice(stdout)?;
    let now = chrono::Utc::now().to_rfc3339();
    let mut out = Vec::new();
    if let Some(windows) = parsed.get("windows").and_then(|v| v.as_array()) {
        for w in windows {
            if let Some(m) = build_manifest_from_window(w, &now) {
                out.push(m);
            }
        }
    }
    Ok(out)
}
