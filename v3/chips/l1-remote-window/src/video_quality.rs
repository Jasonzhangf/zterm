// @chip:circuit-pure
//! Pure remote-window video quality cap, preference validation, legacy preset
//! migration, and multiplier conversion chips mirroring `remote-window-video-quality-chips.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{logic, lut, mux};

pub const VIDEO_QUALITY_CHIP_ID: &str = "l1.remote_window.video_quality";

pub const VIDEO_CAP_MIN_MBPS: f64 = 0.5;
pub const VIDEO_CAP_MAX_MBPS: f64 = 45.0;
pub const SMOOTH_BASE_BITRATE_BPS: u64 = 1_500_000;
pub const QUALITY_BASE_BITRATE_BPS: u64 = 2_000_000;

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoPreferenceKind {
    Smooth = 0,
    Quality = 1,
}

// @table:protocols id=zterm_v3_l1_remote_window.video_preference_names direction=req_in
pub const VIDEO_PREFERENCE_NAMES: &[(&str, VideoPreferenceKind)] = &[
    ("smooth", VideoPreferenceKind::Smooth),
    ("quality", VideoPreferenceKind::Quality),
];

// @table:protocols id=zterm_v3_l1_remote_window.legacy_bitrate_preset_migration direction=req_in
pub const LEGACY_BITRATE_PRESET_MIGRATION: &[(&str, VideoPreferenceKind)] = &[
    ("2mbps", VideoPreferenceKind::Smooth),
    ("5mbps", VideoPreferenceKind::Smooth),
    ("10mbps", VideoPreferenceKind::Quality),
    ("20mbps", VideoPreferenceKind::Quality),
    ("fullscreen", VideoPreferenceKind::Quality),
];

// @table:protocols id=zterm_v3_l1_remote_window.legacy_multiplier_base_bps direction=req_in
pub const LEGACY_MULTIPLIER_BASE_BPS: &[(VideoPreferenceKind, u64)] = &[
    (VideoPreferenceKind::Smooth, SMOOTH_BASE_BITRATE_BPS),
    (VideoPreferenceKind::Quality, QUALITY_BASE_BITRATE_BPS),
];

#[derive(Debug, Clone, Copy)]
pub struct VideoQualityPolicy<'a> {
    pub preference_names: &'a [(&'a str, VideoPreferenceKind)],
    pub legacy_presets: &'a [(&'a str, VideoPreferenceKind)],
    pub base_bps_by_pref: &'a [(VideoPreferenceKind, u64)],
    pub cap_min_mbps: f64,
    pub cap_max_mbps: f64,
}

pub const DEFAULT_VIDEO_QUALITY_POLICY: VideoQualityPolicy<'static> = VideoQualityPolicy {
    preference_names: VIDEO_PREFERENCE_NAMES,
    legacy_presets: LEGACY_BITRATE_PRESET_MIGRATION,
    base_bps_by_pref: LEGACY_MULTIPLIER_BASE_BPS,
    cap_min_mbps: VIDEO_CAP_MIN_MBPS,
    cap_max_mbps: VIDEO_CAP_MAX_MBPS,
};

pub fn apply_remote_window_video_total_cap(
    max_bitrate_bps: f64,
    overview_max_bitrate_bps: f64,
    cap_bps: f64,
) -> (u64, u64) {
    let cap = mux::mux2(cap_bps.is_finite(), cap_bps.floor().max(0.0) as u64, 0);
    let max_b = mux::mux2(max_bitrate_bps.is_finite(), max_bitrate_bps.max(0.0) as u64, 0);
    let over_b = mux::mux2(overview_max_bitrate_bps.is_finite(), overview_max_bitrate_bps.max(0.0) as u64, 0);
    let total = max_b.min(cap);
    let overview = over_b.min(total);
    (total, overview)
}

pub fn is_valid_video_preference(policy: &VideoQualityPolicy<'_>, raw: Option<&str>) -> bool {
    raw.and_then(|s| lut::lookup_value(policy.preference_names, &s).ok().flatten())
        .is_some()
}

pub fn migrate_legacy_bitrate_preset(
    policy: &VideoQualityPolicy<'_>,
    raw: Option<&str>,
) -> Option<VideoPreferenceKind> {
    raw.and_then(|s| lut::lookup_value(policy.legacy_presets, &s).ok().flatten())
}

pub fn resolve_remote_window_video_cap_bps(policy: &VideoQualityPolicy<'_>, mbps: f64) -> Option<u64> {
    let valid = logic::and3(
        mbps.is_finite(),
        mbps >= policy.cap_min_mbps,
        mbps <= policy.cap_max_mbps,
    );
    mux::gate_opt(valid, (mbps * 1_000_000.0).round() as u64)
}

pub fn resolve_legacy_multiplier(value: f64) -> Option<u8> {
    let matched = logic::or3(value == 1.0, value == 2.0, value == 4.0);
    mux::gate_opt(matched, value as u8)
}

pub fn migrate_legacy_multiplier_to_mbps(
    policy: &VideoQualityPolicy<'_>,
    preference: VideoPreferenceKind,
    multiplier: u8,
) -> f64 {
    let base_bps = lut::lookup_value(policy.base_bps_by_pref, &preference)
        .ok()
        .flatten()
        .unwrap_or(QUALITY_BASE_BITRATE_BPS);
    ((base_bps.saturating_mul(u64::from(multiplier))) as f64) / 1_000_000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_quality_caps_validation_and_migration() {
        let p = &DEFAULT_VIDEO_QUALITY_POLICY;
        assert_eq!(apply_remote_window_video_total_cap(8_000_000.0, 2_000_000.0, 4_000_000.0), (4_000_000, 2_000_000));
        assert_eq!(apply_remote_window_video_total_cap(8_000_000.0, 5_000_000.0, 3_000_000.0), (3_000_000, 3_000_000));
        assert!(is_valid_video_preference(p, Some("smooth")));
        assert!(is_valid_video_preference(p, Some("quality")));
        assert!(!is_valid_video_preference(p, Some("balanced")));

        assert_eq!(migrate_legacy_bitrate_preset(p, Some("2mbps")), Some(VideoPreferenceKind::Smooth));
        assert_eq!(migrate_legacy_bitrate_preset(p, Some("fullscreen")), Some(VideoPreferenceKind::Quality));
        assert_eq!(migrate_legacy_bitrate_preset(p, Some("unknown")), None);

        assert_eq!(resolve_remote_window_video_cap_bps(p, 0.5), Some(500_000));
        assert_eq!(resolve_remote_window_video_cap_bps(p, 45.0), Some(45_000_000));
        assert_eq!(resolve_remote_window_video_cap_bps(p, 0.2), None);
        assert_eq!(resolve_remote_window_video_cap_bps(p, 50.0), None);

        assert_eq!(resolve_legacy_multiplier(1.0), Some(1));
        assert_eq!(resolve_legacy_multiplier(2.0), Some(2));
        assert_eq!(resolve_legacy_multiplier(4.0), Some(4));
        assert_eq!(resolve_legacy_multiplier(3.0), None);

        assert!((migrate_legacy_multiplier_to_mbps(p, VideoPreferenceKind::Smooth, 2) - 3.0).abs() < 1e-6);
        assert!((migrate_legacy_multiplier_to_mbps(p, VideoPreferenceKind::Quality, 4) - 8.0).abs() < 1e-6);
    }

    #[test]
    fn table_swap_mutates_legacy_migration_and_bounds() {
        const ALT_PRESETS: &[(&str, VideoPreferenceKind)] = &[("2mbps", VideoPreferenceKind::Quality)];
        const ALT_BASES: &[(VideoPreferenceKind, u64)] = &[(VideoPreferenceKind::Smooth, 3_000_000)];
        let alt = VideoQualityPolicy {
            legacy_presets: ALT_PRESETS,
            base_bps_by_pref: ALT_BASES,
            cap_max_mbps: 10.0,
            ..DEFAULT_VIDEO_QUALITY_POLICY
        };
        assert_eq!(migrate_legacy_bitrate_preset(&alt, Some("2mbps")), Some(VideoPreferenceKind::Quality));
        assert_eq!(resolve_remote_window_video_cap_bps(&alt, 12.0), None);
        assert!((migrate_legacy_multiplier_to_mbps(&alt, VideoPreferenceKind::Smooth, 2) - 6.0).abs() < 1e-6);
    }
}
