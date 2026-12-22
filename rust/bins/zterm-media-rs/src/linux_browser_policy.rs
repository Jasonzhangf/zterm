// @chip:circuit-pure
//! Pure policy circuit for Linux virtual-display browser 1:1 container sizing,
//! device scale factor selection, and mobile User-Agent profile lookup.

use pipeline_runtime::operators::{arith, cmp, logic, mux};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxBrowserUaProfile {
    pub id: &'static str,
    pub user_agent: &'static str,
}

// @table:decisions object=LinuxBrowserPolicy module=linux_browser_policy
pub const LINUX_BROWSER_UA_PROFILES: &[LinuxBrowserUaProfile] = &[
    LinuxBrowserUaProfile {
        id: "android",
        user_agent: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    },
    LinuxBrowserUaProfile {
        id: "iphone",
        user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxBrowserScaleRule {
    pub min_width_for_2x: u32,
    pub min_logical_w: u32,
    pub min_logical_h: u32,
}

// @table:decisions object=LinuxBrowserPolicy module=linux_browser_policy
pub const LINUX_BROWSER_SCALE_RULES: &[LinuxBrowserScaleRule] = &[
    LinuxBrowserScaleRule {
        min_width_for_2x: 640,
        min_logical_w: 320,
        min_logical_h: 240,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxBrowserDimensionLimits {
    pub min_side: u32,
    pub max_long_side: u32,
    pub default_w: u32,
    pub default_h: u32,
}

// @table:decisions object=LinuxBrowserPolicy module=linux_browser_policy
pub const LINUX_BROWSER_DIMENSION_LIMITS: &[LinuxBrowserDimensionLimits] = &[
    LinuxBrowserDimensionLimits {
        min_side: 320,
        max_long_side: 1280,
        default_w: 720,
        default_h: 1280,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinuxBrowserLaunchPlan {
    pub xvfb_w: u32,
    pub xvfb_h: u32,
    pub scale_factor: u32,
    pub logical_w: u32,
    pub logical_h: u32,
    pub user_agent: &'static str,
}

/// Resolve exact aspect-ratio-preserving even dimensions bounded to
/// `[min_side, max_long_side]` for Linux Xvfb virtual display & 1:1 capture.
pub fn resolve_linux_virtual_display_size_with_limits(
    req_w: u32,
    req_h: u32,
    limits: LinuxBrowserDimensionLimits,
) -> (u32, u32) {
    let raw_w = mux::mux2(cmp::gt(req_w, 0u32), req_w, limits.default_w);
    let raw_h = mux::mux2(cmp::gt(req_h, 0u32), req_h, limits.default_h);
    let long_side = arith::max_u32(raw_w, raw_h);
    let needs_downscale = cmp::gt(long_side, limits.max_long_side);
    let safe_den = arith::max_u32(long_side, 1) as u64;
    let max_long = limits.max_long_side as u64;
    let scaled_w = mux::mux2(
        needs_downscale,
        arith::scale_ratio_u32(raw_w, max_long, safe_den, 0, limits.min_side, limits.max_long_side),
        raw_w,
    );
    let scaled_h = mux::mux2(
        needs_downscale,
        arith::scale_ratio_u32(raw_h, max_long, safe_den, 0, limits.min_side, limits.max_long_side),
        raw_h,
    );
    let clamped_w = arith::clamp_u32(scaled_w, limits.min_side, limits.max_long_side) & !1;
    let clamped_h = arith::clamp_u32(scaled_h, limits.min_side, limits.max_long_side) & !1;
    (clamped_w, clamped_h)
}

pub fn resolve_linux_virtual_display_size(req_w: u32, req_h: u32) -> (u32, u32) {
    resolve_linux_virtual_display_size_with_limits(req_w, req_h, LINUX_BROWSER_DIMENSION_LIMITS[0])
}

/// Resolve Chromium logical `--window-size`, `--force-device-scale-factor`, and mobile UA.
pub fn resolve_linux_browser_launch_plan_with_tables(
    xvfb_w: u32,
    xvfb_h: u32,
    ua_profile_index: usize,
    scale_rule: LinuxBrowserScaleRule,
    profiles: &'static [LinuxBrowserUaProfile],
) -> LinuxBrowserLaunchPlan {
    let (safe_w, safe_h) = resolve_linux_virtual_display_size(xvfb_w, xvfb_h);
    let scale_factor = mux::mux2(cmp::ge(safe_w, scale_rule.min_width_for_2x), 2u32, 1u32);
    let safe_scale = arith::max_u32(scale_factor, 1);
    let logical_w = arith::max_u32(safe_w / safe_scale, scale_rule.min_logical_w) & !1;
    let logical_h = arith::max_u32(safe_h / safe_scale, scale_rule.min_logical_h) & !1;
    let max_idx = profiles.len().saturating_sub(1);
    let clamped_idx = mux::mux2(cmp::ge(ua_profile_index, profiles.len()), 0usize, ua_profile_index);
    let safe_idx = mux::mux2(cmp::gt(profiles.len(), 0usize), clamped_idx.min(max_idx), 0usize);
    let user_agent = profiles[safe_idx].user_agent;
    LinuxBrowserLaunchPlan {
        xvfb_w: safe_w,
        xvfb_h: safe_h,
        scale_factor: safe_scale,
        logical_w,
        logical_h,
        user_agent,
    }
}

pub fn resolve_linux_browser_launch_plan(
    xvfb_w: u32,
    xvfb_h: u32,
    ua_profile_index: usize,
) -> LinuxBrowserLaunchPlan {
    resolve_linux_browser_launch_plan_with_tables(
        xvfb_w,
        xvfb_h,
        ua_profile_index,
        LINUX_BROWSER_SCALE_RULES[0],
        LINUX_BROWSER_UA_PROFILES,
    )
}

/// Map optional profile label (`"iphone"` -> 1, anything else -> 0 Android default).
pub fn resolve_ua_profile_index_from_name(name: Option<&str>) -> usize {
    let is_iphone = name
        .map(str::trim)
        .is_some_and(|s| s.eq_ignore_ascii_case("iphone") || s.eq_ignore_ascii_case("ios"));
    mux::mux2(is_iphone, 1usize, 0usize)
}

/// Choose exact 1:1 capture dimensions when streaming a Linux virtual display,
/// otherwise delegate to the caller's fallback dimensions.
pub fn select_linux_virtual_display_capture_size(
    is_linux: bool,
    requested_virtual_size: Option<(u32, u32)>,
    fallback: (u32, u32),
) -> (u32, u32) {
    let use_virtual = logic::and(is_linux, requested_virtual_size.is_some());
    let (vw, vh) = requested_virtual_size.unwrap_or(fallback);
    let (nw, nh) = resolve_linux_virtual_display_size(vw, vh);
    mux::mux2(use_virtual, (nw, nh), fallback)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_container_aspect_ratio_portrait_and_landscape() {
        // Portrait phone container 412x824 (1:2) stays within 1280 long side.
        let (pw, ph) = resolve_linux_virtual_display_size(412, 824);
        assert_eq!((pw, ph), (412, 824));
        assert_eq!(pw % 2, 0);
        assert_eq!(ph % 2, 0);

        // High-res portrait 824x1560 scales proportionally to 676x1280.
        let (hw, hh) = resolve_linux_virtual_display_size(824, 1560);
        assert_eq!((hw, hh), (676, 1280));
        assert_eq!(hw % 2, 0);
        assert_eq!(hh % 2, 0);
        let src_ratio = 824.0 / 1560.0;
        let dst_ratio = hw as f64 / hh as f64;
        assert!((src_ratio - dst_ratio).abs() < 0.005);

        // Landscape Mac container 1440x900 (16:10) scales proportionally to 1280x800.
        let (lw, lh) = resolve_linux_virtual_display_size(1440, 900);
        assert_eq!((lw, lh), (1280, 800));
        let plan = resolve_linux_browser_launch_plan(lw, lh, 0);
        assert_eq!(plan.scale_factor, 2);
        assert_eq!((plan.logical_w, plan.logical_h), (640, 400));
        assert!(plan.user_agent.contains("Android 14"));
        assert!(plan.user_agent.contains("Mobile"));

        // Portrait 676x1280 and 824x1230 containers render crisp 2x mobile layout.
        let portrait_676 = resolve_linux_browser_launch_plan(676, 1280, 0);
        assert_eq!(portrait_676.scale_factor, 2);
        assert_eq!((portrait_676.logical_w, portrait_676.logical_h), (338, 640));

        let portrait_824 = resolve_linux_browser_launch_plan(824, 1230, 0);
        assert_eq!(portrait_824.scale_factor, 2);
        assert_eq!((portrait_824.logical_w, portrait_824.logical_h), (412, 614));

        // Zero inputs fall back to table defaults.
        assert_eq!(resolve_linux_virtual_display_size(0, 0), (720, 1280));
    }

    #[test]
    fn switches_ua_profile_via_table_index() {
        let android = resolve_linux_browser_launch_plan(720, 1280, resolve_ua_profile_index_from_name(None));
        assert!(android.user_agent.contains("Linux; Android 14"));

        let iphone = resolve_linux_browser_launch_plan(720, 1280, resolve_ua_profile_index_from_name(Some("iphone")));
        assert!(iphone.user_agent.contains("iPhone"));
        assert!(iphone.user_agent.contains("Mobile"));

        let out_of_range = resolve_linux_browser_launch_plan(720, 1280, 99);
        assert_eq!(out_of_range.user_agent, android.user_agent);

        assert_eq!(
            select_linux_virtual_display_capture_size(true, Some((824, 1560)), (718, 1102)),
            (676, 1280)
        );
        assert_eq!(
            select_linux_virtual_display_capture_size(false, Some((824, 1560)), (718, 1102)),
            (718, 1102)
        );
        assert_eq!(
            select_linux_virtual_display_capture_size(true, None, (718, 1102)),
            (718, 1102)
        );
    }
}
