use zterm_capture_vt::VirtualDisplay;

pub(crate) struct VirtualDisplayLease {
    _display: VirtualDisplay,
    pub(crate) display_id: u32,
    pub(crate) bounds: (f64, f64, f64, f64),
}

#[derive(Default)]
pub(crate) struct VirtualDisplayAdmission(std::sync::Arc<std::sync::Mutex<bool>>);

pub(crate) struct VirtualDisplayReservation(std::sync::Arc<std::sync::Mutex<bool>>);

impl VirtualDisplayAdmission {
    pub(crate) fn reserve(&self) -> Option<VirtualDisplayReservation> {
        let mut active = self.0.lock().ok()?;
        if *active {
            return None;
        }
        *active = true;
        Some(VirtualDisplayReservation(self.0.clone()))
    }
}

impl Drop for VirtualDisplayReservation {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.lock() {
            *active = false;
        }
    }
}

pub(crate) fn valid_virtual_display_size(width: u32, height: u32) -> bool {
    use zterm_core::workspace_display::{display_size, SizePlan};
    display_size(f64::from(width), f64::from(height)) == Ok(SizePlan::Allow)
}

pub(crate) fn parse_virtual_display_id(window_id: &str) -> Option<(u32, u32)> {
    let dims = window_id.strip_prefix("display:virtual:")?;
    let (width, height) = dims.split_once('x')?;
    if height.contains('x') {
        return None;
    }
    let size = (width.parse().ok()?, height.parse().ok()?);
    valid_virtual_display_size(size.0, size.1).then_some(size)
}

pub(crate) fn default_target() -> serde_json::Value {
    serde_json::json!({
        "kind": "display",
        "pid": 0,
        "appBundleId": "com.zterm.virtual-display",
        "windowId": "display:virtual:1280x800",
        "title": "触控扩展屏",
        "frame": { "x": 0.0, "y": 0.0, "width": 1280.0, "height": 800.0 },
        "displayBoundsTopLeftPx": { "x": 0.0, "y": 0.0, "width": 1280.0, "height": 800.0 }
    })
}

pub(crate) fn create(width: u32, height: u32) -> Result<VirtualDisplayLease, &'static str> {
    if !valid_virtual_display_size(width, height) {
        return Err("虚拟显示分辨率无效；宽高必须为 320..4096 的偶数且像素数不超过 8388608。");
    }
    #[cfg(target_os = "macos")]
    {
        let display = VirtualDisplay::create(width, height, 110.0, false, 60)
            .ok_or("macOS 无法创建虚拟扩展屏。")?;
        let id = display.display_id();
        let bounds = zterm_capture_vt::capture_display_bounds(id)
            .ok_or("macOS 已创建虚拟屏，但无法读取其真实显示边界。")?;
        if id == 0 || bounds.2 != f64::from(width) || bounds.3 != f64::from(height) {
            return Err("macOS 虚拟扩展屏返回了无效 displayId 或边界。");
        }
        Ok(VirtualDisplayLease {
            _display: display,
            display_id: id,
            bounds,
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (width, height);
        Err("虚拟扩展屏仅在 macOS Host 可用。")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_display_admission_rows() {
        let cases = [
            (320, 320, true),
            (1280, 800, true),
            (4096, 2048, true),
            (318, 800, false),
            (4098, 800, false),
            (1281, 800, false),
            (4096, 2050, false),
            (0, 800, false),
        ];
        for (width, height, expected) in cases {
            assert_eq!(
                valid_virtual_display_size(width, height),
                expected,
                "{width}x{height}"
            );
        }
    }

    #[test]
    fn virtual_display_ids_are_strict_and_never_alias_physical_ids() {
        let cases = [
            ("display:virtual:1280x800", Some((1280, 800))),
            ("display:virtual:320x320", Some((320, 320))),
            ("display:virtual:321x800", None),
            ("display:virtual:4096x4098", None),
            ("display:virtual:1280", None),
            ("display:3", None),
            ("", None),
        ];
        for (id, expected) in cases {
            assert_eq!(parse_virtual_display_id(id), expected, "{id}");
        }
    }

    #[test]
    fn catalog_virtual_target_is_only_the_on_demand_template() {
        let target = default_target();
        assert_eq!(target["pid"], 0);
        assert_eq!(target["appBundleId"], "com.zterm.virtual-display");
        assert_eq!(target["windowId"], "display:virtual:1280x800");
        assert_eq!(target["title"], "触控扩展屏");
        assert_eq!(target["frame"]["width"], 1280.0);
        assert_eq!(target["frame"]["height"], 800.0);
        assert_eq!(target["displayBoundsTopLeftPx"]["width"], 1280.0);
    }

    #[test]
    fn virtual_display_admission_reserves_a_single_interactive_stream() {
        let admission = VirtualDisplayAdmission::default();
        let first = admission.reserve().expect("first stream is admitted");
        assert!(admission.reserve().is_none());
        drop(first);
        assert!(admission.reserve().is_some());
    }

    #[test]
    fn failed_start_drops_reservation_and_allows_next_attempt() {
        let admission = VirtualDisplayAdmission::default();
        {
            let _attempt = admission
                .reserve()
                .expect("attempt reserves exclusive slot");
            // The attempt exits before stream ownership is committed.
        }
        assert!(admission.reserve().is_some());
    }
}
