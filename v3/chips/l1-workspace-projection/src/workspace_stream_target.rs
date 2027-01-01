// @chip:circuit-pure
//! Pure workspace stream target resolution, virtual display sizing, keyboard inset
//! projection, and compact workspace tab label formatting.
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

use crate::workspace_split::eval_ws_flag_decode;
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
};

pub const L1_WORKSPACE_STREAM_TARGET_CHIP_ID: &str = "l1.workspace_projection.stream_target";
pub const VIRTUAL_DISPLAY_TARGET_PREFIX: &str = "display:virtual:";
pub const VIRTUAL_DISPLAY_TARGET_TITLE: &str = "触控扩展屏";
pub const VIRTUAL_DISPLAY_DIMENSION_MIN: u32 = 320;
pub const VIRTUAL_DISPLAY_DIMENSION_MAX: u32 = 4096;
pub const VIRTUAL_DISPLAY_AREA_MAX: u64 = 8_388_608;
pub const SOFT_KEYBOARD_VV_MIN_DELTA_PX: i32 = 120;

const VIRTUAL_DISPLAY_LABEL_PREFIXES: &[&str] = &[
    "触控扩展屏 · ",
    "虚拟适配屏 · ",
    "触控扩展屏 ",
    "虚拟适配屏 ",
];
const SUBTITLE_SEPARATORS: &[&str] = &[" · ", " — ", " - "];

pub const DISPLAY_SIZE_ERROR_MESSAGES: &[(u16, &str)] = &[
    (1, "虚拟扩展屏宽高必须为偶数且范围为 320–4096"),
    (2, "虚拟扩展屏面积不能超过 8388608 像素"),
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamBindingAction {
    Keep = 0,
    Rebind = 1,
    Missing = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabLabelSource {
    Owner = 0,
    ContentTitle = 1,
    PageTitle = 2,
}

// @table:decisions id=l1_workspace_projection.application_bindings hit=unique
// Wire order: [exact_eq_1, exact_ge_2, exact_off_screen, canonical_available]
pub const DEFAULT_APPLICATION_BINDING_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow {
        when: [IS, NOT, NOT, ANY],
        out: StreamBindingAction::Keep as u16,
    },
    FlagRow {
        when: [IS, NOT, IS, IS],
        out: StreamBindingAction::Rebind as u16,
    },
    FlagRow {
        when: [IS, NOT, IS, NOT],
        out: StreamBindingAction::Keep as u16,
    },
    FlagRow {
        when: [NOT, NOT, ANY, IS],
        out: StreamBindingAction::Rebind as u16,
    },
    FlagRow {
        when: [NOT, NOT, ANY, NOT],
        out: StreamBindingAction::Missing as u16,
    },
    FlagRow {
        when: [ANY, IS, ANY, ANY],
        out: StreamBindingAction::Missing as u16,
    },
];

pub const STREAM_BINDING_LABELS: &[(u16, StreamBindingAction)] = &[
    (StreamBindingAction::Keep as u16, StreamBindingAction::Keep),
    (
        StreamBindingAction::Rebind as u16,
        StreamBindingAction::Rebind,
    ),
    (
        StreamBindingAction::Missing as u16,
        StreamBindingAction::Missing,
    ),
];

// @table:decisions id=l1_workspace_projection.tab_label_rules hit=unique
// Wire order: [is_non_tui, has_owner]
pub const DEFAULT_TAB_LABEL_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow {
        when: [IS, IS],
        out: TabLabelSource::Owner as u16,
    },
    FlagRow {
        when: [IS, NOT],
        out: TabLabelSource::ContentTitle as u16,
    },
    FlagRow {
        when: [NOT, ANY],
        out: TabLabelSource::PageTitle as u16,
    },
];

pub const TAB_LABEL_SOURCE_LABELS: &[(u16, TabLabelSource)] = &[
    (TabLabelSource::Owner as u16, TabLabelSource::Owner),
    (
        TabLabelSource::ContentTitle as u16,
        TabLabelSource::ContentTitle,
    ),
    (TabLabelSource::PageTitle as u16, TabLabelSource::PageTitle),
];

#[derive(Debug, Clone, Copy)]
pub struct StreamTargetPolicy<'a> {
    pub binding_rows: &'a [FlagRow<u16, 4>],
    pub tab_label_rows: &'a [FlagRow<u16, 2>],
    pub min_dim: u32,
    pub max_dim: u32,
    pub max_area: u64,
}

pub const DEFAULT_STREAM_TARGET_POLICY: StreamTargetPolicy<'static> = StreamTargetPolicy {
    binding_rows: DEFAULT_APPLICATION_BINDING_ROWS,
    tab_label_rows: DEFAULT_TAB_LABEL_ROWS,
    min_dim: VIRTUAL_DISPLAY_DIMENSION_MIN,
    max_dim: VIRTUAL_DISPLAY_DIMENSION_MAX,
    max_area: VIRTUAL_DISPLAY_AREA_MAX,
};

fn is_known_bundle(bundle: &str) -> bool {
    logic::and(logic::not(bundle.is_empty()), bundle != "unknown-app")
}

pub fn same_application(
    saved_bundle_id: &str,
    current_bundle_id: &str,
    saved_owner: &str,
    current_owner: &str,
    saved_title: &str,
    current_title: &str,
) -> Option<bool> {
    let sb = saved_bundle_id.trim().to_ascii_lowercase();
    let cb = current_bundle_id.trim().to_ascii_lowercase();
    let both_known = logic::and(is_known_bundle(&sb), is_known_bundle(&cb));
    let bundle_mismatch = logic::and(both_known, sb != cb);
    let bundle_match = logic::and(both_known, sb == cb);
    let so = saved_owner.trim().to_ascii_lowercase();
    let co = current_owner.trim().to_ascii_lowercase();
    let owner_known = logic::and(logic::not(so.is_empty()), logic::not(co.is_empty()));
    let owner_match = logic::and(owner_known, so == co);
    let st = saved_title.trim().to_ascii_lowercase();
    let ct = current_title.trim().to_ascii_lowercase();
    let title_known = logic::and(logic::not(st.is_empty()), logic::not(ct.is_empty()));
    let title_match = logic::and(title_known, st == ct);
    let fallback_match = mux::mux2(
        owner_match,
        Some(true),
        mux::mux2(
            logic::and(owner_known, so != co),
            Some(false),
            mux::mux2(title_match, Some(true), None),
        ),
    );
    mux::mux2(
        bundle_mismatch,
        Some(false),
        mux::mux2(bundle_match, Some(true), fallback_match),
    )
}

pub fn release_recycled_window(
    saved_connection_ref: &str,
    selected_connection_ref: &str,
    saved_target_ref: &str,
    selected_target_ref: &str,
    tab_id: &str,
    same_app: Option<bool>,
) -> Option<String> {
    let should_release = logic::and3(
        saved_connection_ref == selected_connection_ref,
        saved_target_ref == selected_target_ref,
        same_app == Some(false),
    );
    mux::mux2_owned(
        should_release,
        Some(format!("app-binding:{tab_id}")),
        None,
    )
}

pub fn resolve_workspace_stream_target(
    policy: &StreamTargetPolicy<'_>,
    exact_count: usize,
    exact_off_screen: bool,
    canonical_available: bool,
) -> Result<StreamBindingAction, &'static str> {
    let exact_eq_1 = cmp::eq(exact_count as u64, 1);
    let exact_ge_2 = cmp::ge(exact_count as u64, 2);
    eval_ws_flag_decode(
        policy.binding_rows,
        [exact_eq_1, exact_ge_2, exact_off_screen, canonical_available],
        STREAM_BINDING_LABELS,
        StreamBindingAction::Missing,
    )
}

pub fn validate_workspace_virtual_display_size(
    policy: &StreamTargetPolicy<'_>,
    width: u32,
    height: u32,
) -> Option<&'static str> {
    let even_ok = logic::and(cmp::eq((width & 1) as u64, 0), cmp::eq((height & 1) as u64, 0));
    let w_ok = logic::and(
        cmp::ge(width as u64, policy.min_dim as u64),
        cmp::le(width as u64, policy.max_dim as u64),
    );
    let h_ok = logic::and(
        cmp::ge(height as u64, policy.min_dim as u64),
        cmp::le(height as u64, policy.max_dim as u64),
    );
    let dim_ok = logic::and3(even_ok, w_ok, h_ok);
    let area = (width as u64).saturating_mul(height as u64);
    let area_ok = cmp::le(area, policy.max_area);
    mux::mux2(
        logic::not(dim_ok),
        Some("虚拟扩展屏宽高必须为偶数且范围为 320–4096"),
        mux::mux2(
            logic::not(area_ok),
            Some("虚拟扩展屏面积不能超过 8388608 像素"),
            None,
        ),
    )
}

pub fn resolve_active_soft_keyboard_inset_px(
    keyboard_occlusion_px: i32,
    bottom_inset_px: i32,
    bottom_chrome_inset_px: i32,
    platform_keyboard_inset_px: i32,
    visual_viewport_delta_px: i32,
) -> i32 {
    let overlay_effective = keyboard_occlusion_px
        .max(bottom_inset_px.saturating_sub(bottom_chrome_inset_px))
        .max(0);
    let platform_effective = platform_keyboard_inset_px.max(0);
    let vv_effective = mux::mux2(
        cmp::ge(visual_viewport_delta_px.max(0) as u64, SOFT_KEYBOARD_VV_MIN_DELTA_PX as u64),
        visual_viewport_delta_px.max(0),
        0,
    );
    overlay_effective.max(platform_effective).max(vv_effective)
}

pub fn compute_adaptive_virtual_display_size(
    container_width: f64,
    container_height: f64,
    device_pixel_ratio: f64,
    max_long_edge: u32,
) -> (u32, u32) {
    let safe_w = mux::mux2(
        logic::and(container_width.is_finite(), container_width > 0.0),
        container_width,
        412.0,
    );
    let safe_h = mux::mux2(
        logic::and(container_height.is_finite(), container_height > 0.0),
        container_height,
        915.0,
    );
    let dpr = mux::mux2(
        device_pixel_ratio.is_finite(),
        device_pixel_ratio.clamp(1.0, 2.0),
        1.0,
    );
    let raw_w = (safe_w * dpr).round().max(VIRTUAL_DISPLAY_DIMENSION_MIN as f64);
    let raw_h = (safe_h * dpr).round().max(VIRTUAL_DISPLAY_DIMENSION_MIN as f64);
    let max_long = max_long_edge.max(VIRTUAL_DISPLAY_DIMENSION_MIN) as f64;
    let min_long = 360.0_f64;
    let long_side = raw_w.max(raw_h);
    let factor = mux::mux2(
        long_side > max_long,
        max_long / long_side,
        mux::mux2(long_side < min_long, min_long / long_side, 1.0),
    );
    let max_long_u32 = max_long_edge.max(VIRTUAL_DISPLAY_DIMENSION_MIN);
    let scaled_w = ((raw_w * factor).round() as u32)
        .max(VIRTUAL_DISPLAY_DIMENSION_MIN)
        .min(max_long_u32);
    let scaled_h = ((raw_h * factor).round() as u32)
        .max(VIRTUAL_DISPLAY_DIMENSION_MIN)
        .min(max_long_u32);
    (scaled_w & !1u32, scaled_h & !1u32)
}

pub fn resolve_workspace_virtual_display_size(
    policy: &StreamTargetPolicy<'_>,
    is_virtual_target: bool,
    width: u32,
    height: u32,
    adapted_label: Option<&str>,
) -> Option<(String, String, String)> {
    let invalid = validate_workspace_virtual_display_size(policy, width, height).is_some();
    let ok = logic::and(is_virtual_target, logic::not(invalid));
    let window_id = format!("{VIRTUAL_DISPLAY_TARGET_PREFIX}{width}x{height}");
    let stream_target_id = format!("app-window:0:{window_id}");
    let trimmed_adapted = adapted_label.unwrap_or("").trim();
    let title = mux::mux2_owned(
        trimmed_adapted.is_empty(),
        VIRTUAL_DISPLAY_TARGET_TITLE.to_owned(),
        format!("{VIRTUAL_DISPLAY_TARGET_TITLE} · {trimmed_adapted}"),
    );
    mux::mux2_owned(ok, Some((window_id, stream_target_id, title)), None)
}

fn strip_to_app_name(raw: &str) -> String {
    let after_prefix = VIRTUAL_DISPLAY_LABEL_PREFIXES
        .iter()
        .fold(raw.trim().to_owned(), |acc, prefix| {
            let stripped = acc.strip_prefix(prefix).map(|s| s.trim().to_owned());
            stripped.unwrap_or(acc)
        });
    SUBTITLE_SEPARATORS
        .iter()
        .fold(after_prefix, |acc, sep| {
            let head = acc
                .find(sep)
                .filter(|idx| cmp::gt(*idx as u64, 0))
                .map(|idx| acc[..idx].trim().to_owned());
            head.unwrap_or(acc)
        })
}

pub fn format_compact_workspace_tab_label(
    policy: &StreamTargetPolicy<'_>,
    is_non_tui: bool,
    owner_name: &str,
    content_title: &str,
    fallback_title: &str,
) -> Result<String, &'static str> {
    let trimmed_owner = owner_name.trim();
    let has_owner = logic::and(is_non_tui, logic::not(trimmed_owner.is_empty()));
    let source = eval_ws_flag_decode(
        policy.tab_label_rows,
        [is_non_tui, has_owner],
        TAB_LABEL_SOURCE_LABELS,
        TabLabelSource::PageTitle,
    )?;
    let fallback_clean = strip_to_app_name(fallback_title);
    let fallback_final = mux::mux2_owned(
        fallback_clean.is_empty(),
        fallback_title.trim().to_owned(),
        fallback_clean,
    );
    let owner_clean = strip_to_app_name(trimmed_owner);
    let owner_final = mux::mux2_owned(
        owner_clean.is_empty(),
        trimmed_owner.to_owned(),
        owner_clean,
    );
    let title_clean = strip_to_app_name(content_title);
    let title_final = mux::mux2_owned(title_clean.is_empty(), fallback_final.clone(), title_clean);
    let is_owner = cmp::eq(source as u16, TabLabelSource::Owner as u16);
    let is_title = cmp::eq(source as u16, TabLabelSource::ContentTitle as u16);
    Ok(mux::mux2_owned(
        is_owner,
        owner_final,
        mux::mux2_owned(is_title, title_final, fallback_final),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn application_identity_and_recycled_release() {
        assert_eq!(same_application("com.a", "com.b", "A", "A", "t", "t"), Some(false));
        assert_eq!(same_application("com.a", "com.a", "A", "B", "t", "t"), Some(true));
        assert_eq!(same_application("unknown-app", "com.b", "A", "A", "t", "t"), Some(true));
        assert_eq!(
            release_recycled_window("c1", "c1", "t1", "t1", "tab-7", Some(false)),
            Some("app-binding:tab-7".to_owned())
        );
        assert_eq!(release_recycled_window("c1", "c1", "t1", "t1", "tab-7", Some(true)), None);
    }

    #[test]
    fn stream_binding_and_tab_label_support_table_swap() {
        assert_eq!(resolve_workspace_stream_target(&DEFAULT_STREAM_TARGET_POLICY, 1, true, true), Ok(StreamBindingAction::Rebind));
        assert_eq!(resolve_workspace_stream_target(&DEFAULT_STREAM_TARGET_POLICY, 1, true, false), Ok(StreamBindingAction::Keep));
        assert_eq!(resolve_workspace_stream_target(&DEFAULT_STREAM_TARGET_POLICY, 2, false, true), Ok(StreamBindingAction::Missing));

        let label = format_compact_workspace_tab_label(
            &DEFAULT_STREAM_TARGET_POLICY,
            true,
            "",
            "触控扩展屏 · Studio — Main",
            "fallback",
        )
        .unwrap();
        assert_eq!(label, "Studio");

        // Table-swap: prefer PageTitle even when owner exists
        const ALWAYS_PAGE: &[FlagRow<u16, 2>] = &[FlagRow {
            when: [ANY, ANY],
            out: TabLabelSource::PageTitle as u16,
        }];
        let alt_pol = StreamTargetPolicy {
            tab_label_rows: ALWAYS_PAGE,
            ..DEFAULT_STREAM_TARGET_POLICY
        };
        assert_eq!(
            format_compact_workspace_tab_label(&alt_pol, true, "AppOwner", "Title", "Fallback").unwrap(),
            "Fallback"
        );
    }

    #[test]
    fn virtual_display_validation_sizing_and_keyboard_inset() {
        assert_eq!(validate_workspace_virtual_display_size(&DEFAULT_STREAM_TARGET_POLICY, 1280, 720), None);
        assert!(validate_workspace_virtual_display_size(&DEFAULT_STREAM_TARGET_POLICY, 1281, 720).is_some());
        assert!(validate_workspace_virtual_display_size(&DEFAULT_STREAM_TARGET_POLICY, 4096, 4096).is_some());

        let (w, h) = compute_adaptive_virtual_display_size(390.0, 844.0, 2.0, 1280);
        assert_eq!((w % 2, h % 2), (0, 0));
        assert!(h <= 1280 && w >= 320);

        let vd = resolve_workspace_virtual_display_size(&DEFAULT_STREAM_TARGET_POLICY, true, 1280, 720, Some("Docs")).unwrap();
        assert_eq!(vd.1, "app-window:0:display:virtual:1280x720");
        assert!(vd.2.contains("Docs"));

        assert_eq!(resolve_active_soft_keyboard_inset_px(0, 0, 0, 0, 80), 0);
        assert_eq!(resolve_active_soft_keyboard_inset_px(0, 0, 0, 280, 80), 280);
        assert_eq!(resolve_active_soft_keyboard_inset_px(0, 0, 0, 0, 240), 240);
    }
}
