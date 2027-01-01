// @chip:circuit-pure
//! Pure remote-window stage layout, display sizing, virtual display validation,
//! atlas strategy axes, and gamepad axis normalization chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, IS, NOT},
    identity::{canonical_key, AliasRow},
    logic, lut, mux,
};

use crate::virtual_controls::eval_rw_flag_decode;

pub const STAGE_MISC_CHIP_ID: &str = "l1.remote_window.stage_misc";

pub const VIRTUAL_DISPLAY_MIN_DIM: u32 = 320;
pub const VIRTUAL_DISPLAY_MAX_DIM: u32 = 4_096;
pub const VIRTUAL_DISPLAY_MAX_AREA: u64 = 8_388_608;
pub const VIRTUAL_DISPLAY_DEFAULT_WIDTH: u32 = 600;
pub const VIRTUAL_DISPLAY_DEFAULT_HEIGHT: u32 = 800;

pub const STAGE_BASE_WIDTH: i64 = 900;
pub const STAGE_BASE_HEIGHT: i64 = 1_000;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageFontTierId {
    Small = 0,
    Medium = 1,
    Large = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StageTierDimensions {
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StageFontTierConfig {
    pub small: StageTierDimensions,
    pub medium: StageTierDimensions,
    pub large: StageTierDimensions,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StageRectF64 {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TransmissionWindowCandidate<'a> {
    pub width: f64,
    pub height: f64,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub display_id: Option<&'a str>,
    pub is_on_screen: Option<bool>,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AtlasBandwidthStrategyKind {
    UniformNative = 0,
    PrimaryQuarter = 1,
    PrimaryHighFps = 2,
    PrimaryQuarterLowFps = 3,
    ExtremeDynamicScale = 4,
}

// @table:protocols id=zterm_v3_l1_remote_window.stage_font_tier_aliases direction=req_in
pub const STAGE_FONT_TIER_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "s", canonical: "small" },
    AliasRow { alias: "standard", canonical: "small" },
    AliasRow { alias: "std", canonical: "small" },
    AliasRow { alias: "1.0", canonical: "small" },
    AliasRow { alias: "1.0x", canonical: "small" },
    AliasRow { alias: "1.0×", canonical: "small" },
    AliasRow { alias: "小", canonical: "small" },
    AliasRow { alias: "标准", canonical: "small" },
    AliasRow { alias: "m", canonical: "medium" },
    AliasRow { alias: "0.8", canonical: "medium" },
    AliasRow { alias: "0.8x", canonical: "medium" },
    AliasRow { alias: "0.8×", canonical: "medium" },
    AliasRow { alias: "中", canonical: "medium" },
    AliasRow { alias: "l", canonical: "large" },
    AliasRow { alias: "xlarge", canonical: "large" },
    AliasRow { alias: "xl", canonical: "large" },
    AliasRow { alias: "0.6", canonical: "large" },
    AliasRow { alias: "0.6x", canonical: "large" },
    AliasRow { alias: "0.6×", canonical: "large" },
    AliasRow { alias: "大", canonical: "large" },
    AliasRow { alias: "特大", canonical: "large" },
];

const STAGE_FONT_TIER_DECODE: &[(&str, StageFontTierId)] = &[
    ("small", StageFontTierId::Small),
    ("medium", StageFontTierId::Medium),
    ("large", StageFontTierId::Large),
];

// Facts: [secondary_quarter_scale, secondary_low_fps, dynamic_weak_net_scale]
// @table:decisions id=zterm_v3_l1_remote_window.atlas_strategy_axes hit=unique
pub const ATLAS_STRATEGY_AXES_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [NOT, NOT, NOT], out: AtlasBandwidthStrategyKind::UniformNative as u16 },
    FlagRow { when: [IS, NOT, NOT], out: AtlasBandwidthStrategyKind::PrimaryQuarter as u16 },
    FlagRow { when: [NOT, IS, NOT], out: AtlasBandwidthStrategyKind::PrimaryHighFps as u16 },
    FlagRow { when: [IS, IS, NOT], out: AtlasBandwidthStrategyKind::PrimaryQuarterLowFps as u16 },
    FlagRow { when: [NOT, NOT, IS], out: AtlasBandwidthStrategyKind::ExtremeDynamicScale as u16 },
    FlagRow { when: [IS, NOT, IS], out: AtlasBandwidthStrategyKind::ExtremeDynamicScale as u16 },
    FlagRow { when: [NOT, IS, IS], out: AtlasBandwidthStrategyKind::ExtremeDynamicScale as u16 },
    FlagRow { when: [IS, IS, IS], out: AtlasBandwidthStrategyKind::ExtremeDynamicScale as u16 },
];

const ATLAS_STRATEGY_DECODE: &[(u16, AtlasBandwidthStrategyKind)] = &[
    (AtlasBandwidthStrategyKind::UniformNative as u16, AtlasBandwidthStrategyKind::UniformNative),
    (AtlasBandwidthStrategyKind::PrimaryQuarter as u16, AtlasBandwidthStrategyKind::PrimaryQuarter),
    (AtlasBandwidthStrategyKind::PrimaryHighFps as u16, AtlasBandwidthStrategyKind::PrimaryHighFps),
    (AtlasBandwidthStrategyKind::PrimaryQuarterLowFps as u16, AtlasBandwidthStrategyKind::PrimaryQuarterLowFps),
    (AtlasBandwidthStrategyKind::ExtremeDynamicScale as u16, AtlasBandwidthStrategyKind::ExtremeDynamicScale),
];

#[derive(Debug, Clone, Copy)]
pub struct StageMiscPolicy<'a> {
    pub atlas_axes_rows: &'a [FlagRow<u16, 3>],
    pub min_window_width: f64,
    pub min_window_height: f64,
    pub min_virtual_dim: u32,
    pub max_virtual_dim: u32,
    pub max_virtual_area: u64,
}

pub const DEFAULT_STAGE_MISC_POLICY: StageMiscPolicy<'static> = StageMiscPolicy {
    atlas_axes_rows: ATLAS_STRATEGY_AXES_ROWS,
    min_window_width: 200.0,
    min_window_height: 160.0,
    min_virtual_dim: VIRTUAL_DISPLAY_MIN_DIM,
    max_virtual_dim: VIRTUAL_DISPLAY_MAX_DIM,
    max_virtual_area: VIRTUAL_DISPLAY_MAX_AREA,
};

const _: () = assert!(core::mem::size_of::<StageFontTierConfig>() <= 128);
const _: () = assert!(core::mem::size_of::<StageRectF64>() <= 128);
const _: () = assert!(core::mem::size_of::<TransmissionWindowCandidate<'_>>() <= 128);

pub fn normalize_stage_font_tier_id(raw: Option<&str>) -> StageFontTierId {
    raw.and_then(|s| {
        let lower = s.trim().to_lowercase();
        let canonical = canonical_key(lower.as_str(), STAGE_FONT_TIER_ALIASES).unwrap_or(lower);
        lut::lookup_value(STAGE_FONT_TIER_DECODE, &canonical.as_str())
            .ok()
            .flatten()
    })
    .unwrap_or(StageFontTierId::Small)
}

fn clamp_i64_dim(value: f64, fallback: i64, min: i64, max: i64) -> i64 {
    let lo = min.min(max);
    let hi = max.max(min);
    mux::mux2(
        value.is_finite(),
        (value.round() as i64).max(lo).min(hi),
        fallback,
    )
}

fn round_even_scaled(base: i64, factor: f64, min: i64, max: i64) -> i64 {
    let lo = min.min(max);
    let hi = max.max(min);
    let scaled = (((base as f64) * factor) / 2.0).round() as i64 * 2;
    scaled.max(lo).min(hi)
}

pub fn derive_scaled_stage_font_tier_config(base_w: f64, base_h: f64) -> StageFontTierConfig {
    let w = clamp_i64_dim(base_w, STAGE_BASE_WIDTH, 240, 2_400);
    let h = clamp_i64_dim(base_h, STAGE_BASE_HEIGHT, 288, 2_880);
    StageFontTierConfig {
        small: StageTierDimensions { width: w, height: h },
        medium: StageTierDimensions {
            width: round_even_scaled(w, 0.8, 240, 2_400),
            height: round_even_scaled(h, 0.8, 288, 2_880),
        },
        large: StageTierDimensions {
            width: round_even_scaled(w, 0.6, 240, 2_400),
            height: round_even_scaled(h, 0.6, 288, 2_880),
        },
    }
}

pub fn is_window_on_active_transmission_page(
    policy: &StageMiscPolicy<'_>,
    candidate: TransmissionWindowCandidate<'_>,
    active_display_bounds: Option<StageRectF64>,
    active_display_id: Option<&str>,
) -> bool {
    let want_disp = active_display_id.map(str::trim).unwrap_or("");
    let cand_disp = candidate.display_id.map(str::trim).unwrap_or("");
    let display_ok = logic::not(logic::and3(
        logic::not(want_disp.is_empty()),
        logic::not(cand_disp.is_empty()),
        want_disp != cand_disp,
    ));
    let visible_ok = logic::and3(
        candidate.is_on_screen != Some(false),
        candidate.width >= policy.min_window_width,
        candidate.height >= policy.min_window_height,
    );
    let center_ok = active_display_bounds
        .filter(|b| logic::and(b.width > 0.0, b.height > 0.0))
        .zip(candidate.x.filter(|x| x.is_finite()))
        .zip(candidate.y.filter(|y| y.is_finite()))
        .map(|((bounds, x), y)| {
            let cx = x + candidate.width * 0.5;
            let cy = y + candidate.height * 0.5;
            logic::and(
                logic::and(cx >= bounds.x, cx <= bounds.x + bounds.width),
                logic::and(cy >= bounds.y, cy <= bounds.y + bounds.height),
            )
        })
        .unwrap_or(true);
    logic::and3(display_ok, visible_ok, center_ok)
}

pub fn compute_display_pixels(screen_w: f64, screen_h: f64, device_pixel_ratio: f64) -> Option<(u32, u32)> {
    let dpr = mux::mux2(
        logic::and(device_pixel_ratio.is_finite(), device_pixel_ratio > 0.0),
        device_pixel_ratio,
        1.0,
    );
    let raw_w = screen_w * dpr;
    let raw_h = screen_h * dpr;
    let valid = logic::and(
        logic::and(raw_w.is_finite(), raw_h.is_finite()),
        logic::and(raw_w > 0.0, raw_h > 0.0),
    );
    mux::gate_opt(valid, (raw_w.round() as u32, raw_h.round() as u32))
}

pub const VIRTUAL_DISPLAY_SIZE_RANGE_ERROR: &str = "虚拟扩展屏宽高必须为偶数且范围为 320–4096";
pub const VIRTUAL_DISPLAY_SIZE_AREA_ERROR: &str = "虚拟扩展屏面积不能超过 8388608 像素";

pub fn validate_virtual_display_dimensions(
    policy: &StageMiscPolicy<'_>,
    width: f64,
    height: f64,
) -> Option<&'static str> {
    let both_finite = logic::and(width.is_finite(), height.is_finite());
    let both_int = logic::and(width.fract() == 0.0, height.fract() == 0.0);
    let w_u = width as u64;
    let h_u = height as u64;
    let both_even = logic::and(cmp::eq(w_u % 2, 0), cmp::eq(h_u % 2, 0));
    let min_ok = logic::and(
        cmp::ge(w_u, u64::from(policy.min_virtual_dim)),
        cmp::ge(h_u, u64::from(policy.min_virtual_dim)),
    );
    let max_ok = logic::and(
        cmp::le(w_u, u64::from(policy.max_virtual_dim)),
        cmp::le(h_u, u64::from(policy.max_virtual_dim)),
    );
    let area_ok = cmp::le(w_u.saturating_mul(h_u), policy.max_virtual_area);
    let dim_ok = logic::and3(both_finite, both_int, logic::and3(both_even, min_ok, max_ok));
    let err = mux::mux2(
        logic::not(dim_ok),
        VIRTUAL_DISPLAY_SIZE_RANGE_ERROR,
        mux::mux2(logic::not(area_ok), VIRTUAL_DISPLAY_SIZE_AREA_ERROR, ""),
    );
    mux::gate_opt(logic::not(err.is_empty()), err)
}

pub fn normalize_gamepad_axis(value: Option<f64>, invert_y: bool, deadzone: f64) -> i16 {
    let v = value.filter(|n| n.is_finite()).unwrap_or(0.0);
    let clamped = v.clamp(-1.0, 1.0);
    let dz = deadzone.clamp(0.0, 0.99);
    let abs_v = clamped.abs();
    let rescaled = ((abs_v - dz) / (1.0 - dz)) * clamped.signum();
    let oriented = mux::mux2(invert_y, -rescaled, rescaled);
    let positive = (oriented * 32_767.0).round().clamp(0.0, 32_767.0) as i16;
    let negative = (oriented * 32_768.0).round().clamp(-32_768.0, 0.0) as i16;
    let scaled = mux::mux2(oriented >= 0.0, positive, negative);
    mux::mux2(abs_v < dz, 0, scaled)
}

pub fn resolve_atlas_strategy_from_axes(
    policy: &StageMiscPolicy<'_>,
    secondary_quarter_scale: bool,
    secondary_low_fps: bool,
    dynamic_weak_net_scale: bool,
) -> Result<AtlasBandwidthStrategyKind, &'static str> {
    eval_rw_flag_decode(
        policy.atlas_axes_rows,
        [secondary_quarter_scale, secondary_low_fps, dynamic_weak_net_scale],
        ATLAS_STRATEGY_DECODE,
        "ATLAS_STRATEGY_AXES_ERROR",
        "UNKNOWN_ATLAS_STRATEGY",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transmission_page_display_pixels_and_gamepad_axis() {
        let p = &DEFAULT_STAGE_MISC_POLICY;
        let bounds = StageRectF64 { x: 0.0, y: 0.0, width: 1440.0, height: 900.0 };
        assert!(is_window_on_active_transmission_page(
            p,
            TransmissionWindowCandidate { width: 800.0, height: 600.0, x: Some(100.0), y: Some(100.0), display_id: Some("d1"), is_on_screen: Some(true) },
            Some(bounds),
            Some("d1"),
        ));
        assert!(!is_window_on_active_transmission_page(
            p,
            TransmissionWindowCandidate { width: 800.0, height: 600.0, x: Some(100.0), y: Some(100.0), display_id: Some("d2"), is_on_screen: Some(true) },
            Some(bounds),
            Some("d1"),
        ));
        assert_eq!(compute_display_pixels(1280.0, 800.0, 2.0), Some((2560, 1600)));
        assert_eq!(compute_display_pixels(0.0, 800.0, 2.0), None);
        assert_eq!(normalize_gamepad_axis(Some(0.05), false, 0.08), 0);
        assert_eq!(normalize_gamepad_axis(Some(-1.0), true, 0.08), 32_767);
        assert_eq!(normalize_gamepad_axis(Some(1.0), true, 0.08), -32_768);
        assert!(validate_virtual_display_dimensions(p, 600.0, 800.0).is_none());
        assert!(validate_virtual_display_dimensions(p, 1920.0, 1080.0).is_none());
        assert!(validate_virtual_display_dimensions(p, 3840.0, 2160.0).is_none());
        assert!(validate_virtual_display_dimensions(p, 100.0, 800.0).unwrap().contains("320–4096"));
        assert!(validate_virtual_display_dimensions(p, 333.0, 800.0).unwrap().contains("320–4096"));
        assert!(validate_virtual_display_dimensions(p, 4096.0, 2050.0).unwrap().contains("8388608"));
    }

    #[test]
    fn font_tiers_and_atlas_strategy_table_swap() {
        assert_eq!(normalize_stage_font_tier_id(Some("0.8×")), StageFontTierId::Medium);
        assert_eq!(normalize_stage_font_tier_id(Some("大")), StageFontTierId::Large);
        let cfg = derive_scaled_stage_font_tier_config(900.0, 1000.0);
        assert_eq!((cfg.medium.width, cfg.medium.height), (720, 800));
        assert_eq!((cfg.large.width, cfg.large.height), (540, 600));
        assert_eq!(
            resolve_atlas_strategy_from_axes(&DEFAULT_STAGE_MISC_POLICY, false, true, false).unwrap(),
            AtlasBandwidthStrategyKind::PrimaryHighFps
        );

        const ALT_AXES: &[FlagRow<u16, 3>] = &[
            FlagRow { when: [NOT, IS, NOT], out: AtlasBandwidthStrategyKind::UniformNative as u16 },
        ];
        let alt = StageMiscPolicy { atlas_axes_rows: ALT_AXES, ..DEFAULT_STAGE_MISC_POLICY };
        assert_eq!(
            resolve_atlas_strategy_from_axes(&alt, false, true, false).unwrap(),
            AtlasBandwidthStrategyKind::UniformNative
        );
    }
}
