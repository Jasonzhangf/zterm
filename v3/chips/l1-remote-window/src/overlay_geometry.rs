// @chip:circuit-pure
//! Pure overlay geometry, floating clamp bounds, fullscreen pan/zoom math,
//! geometry latch resolution, and focused composite slot style chips.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
};

use crate::virtual_controls::{eval_rw_flag_decode, FLAG_BOOL_DECODE};

pub const OVERLAY_GEOMETRY_CHIP_ID: &str = "l1.remote_window.overlay_geometry";

pub const FULLSCREEN_MIN_SCALE: f64 = 1.0;
pub const FULLSCREEN_MAX_SCALE: f64 = 4.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfaceSizeF64 {
    pub width: f64,
    pub height: f64,
    pub clip_height: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClampRectF64 {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FloatingBoundsOut {
    pub min_left: f64,
    pub max_left: f64,
    pub min_top: f64,
    pub max_top: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FullscreenViewportF64 {
    pub scale: f64,
    pub pan_x: f64,
    pub pan_y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AspectRectF64 {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FocusedVideoRectF64 {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GeometryLatchSource {
    FocusedSlot = 0,
    HoldLast = 1,
    TargetBounds = 2,
    ReceiverFrame = 3,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SettledDisplaySourceIn {
    pub target_bounds: Option<SurfaceSizeF64>,
    pub receiver_frame_size: Option<SurfaceSizeF64>,
    pub focused_window_slot: Option<SurfaceSizeF64>,
    pub last_committed_size: Option<SurfaceSizeF64>,
    pub has_composite_expectation: bool,
    pub has_decoded_frame: bool,
}

// Facts: [has_surface, width_fit, lock_fullscreen_viewport]
// @table:decisions id=zterm_v3_l1_remote_window.fullscreen_manual_lift hit=unique
pub const FULLSCREEN_MANUAL_LIFT_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: 0 },
    FlagRow { when: [IS, IS, ANY], out: 0 },
    FlagRow { when: [IS, NOT, IS], out: 0 },
    FlagRow { when: [IS, NOT, NOT], out: 1 },
];

// Facts: [has_composite_expectation, has_focused_slot, has_decoded_frame, has_last_committed]
// @table:decisions id=zterm_v3_l1_remote_window.geometry_latch_rules hit=unique
pub const GEOMETRY_LATCH_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow { when: [IS, IS, ANY, ANY], out: GeometryLatchSource::FocusedSlot as u16 },
    FlagRow { when: [IS, NOT, ANY, IS], out: GeometryLatchSource::HoldLast as u16 },
    FlagRow { when: [IS, NOT, ANY, NOT], out: GeometryLatchSource::TargetBounds as u16 },
    FlagRow { when: [NOT, ANY, NOT, IS], out: GeometryLatchSource::HoldLast as u16 },
    FlagRow { when: [NOT, ANY, NOT, NOT], out: GeometryLatchSource::ReceiverFrame as u16 },
    FlagRow { when: [NOT, ANY, IS, ANY], out: GeometryLatchSource::ReceiverFrame as u16 },
];

const LATCH_SOURCE_DECODE: &[(u16, GeometryLatchSource)] = &[
    (GeometryLatchSource::FocusedSlot as u16, GeometryLatchSource::FocusedSlot),
    (GeometryLatchSource::HoldLast as u16, GeometryLatchSource::HoldLast),
    (GeometryLatchSource::TargetBounds as u16, GeometryLatchSource::TargetBounds),
    (GeometryLatchSource::ReceiverFrame as u16, GeometryLatchSource::ReceiverFrame),
];

#[derive(Debug, Clone, Copy)]
pub struct OverlayGeometryPolicy<'a> {
    pub lift_rows: &'a [FlagRow<u16, 3>],
    pub latch_rows: &'a [FlagRow<u16, 4>],
    pub min_scale: f64,
    pub max_scale: f64,
    pub lift_ratio: f64,
    pub min_lift_px: f64,
    pub max_lift_px: f64,
}

pub const DEFAULT_OVERLAY_GEOMETRY_POLICY: OverlayGeometryPolicy<'static> = OverlayGeometryPolicy {
    lift_rows: FULLSCREEN_MANUAL_LIFT_ROWS,
    latch_rows: GEOMETRY_LATCH_ROWS,
    min_scale: FULLSCREEN_MIN_SCALE,
    max_scale: FULLSCREEN_MAX_SCALE,
    lift_ratio: 0.45,
    min_lift_px: 220.0,
    max_lift_px: 420.0,
};

const _: () = assert!(core::mem::size_of::<SurfaceSizeF64>() <= 128);
const _: () = assert!(core::mem::size_of::<FloatingBoundsOut>() <= 128);
const _: () = assert!(core::mem::size_of::<FullscreenViewportF64>() <= 128);
const _: () = assert!(core::mem::size_of::<FocusedVideoRectF64>() <= 128);

fn has_positive_size(size: Option<SurfaceSizeF64>) -> bool {
    size.map(|s| logic::and(s.width > 0.0, s.height > 0.0)).unwrap_or(false)
}

pub fn clamp_float_range(value: f64, min: f64, max: f64) -> f64 {
    value.max(min).min(max)
}

pub fn resolve_split_projection_surface(
    surface: Option<SurfaceSizeF64>,
    source: Option<SurfaceSizeF64>,
) -> Option<SurfaceSizeF64> {
    mux::mux_opt_lazy(
        surface.zip(source.filter(|src| logic::and(src.width > 0.0, src.height > 0.0))),
        |(surf, src)| {
            let fitted_h = surf.width * src.height / src.width;
            Some(mux::mux2(
                fitted_h > surf.height,
                SurfaceSizeF64 { width: surf.width, height: fitted_h, clip_height: Some(surf.height) },
                surf,
            ))
        },
        || surface,
    )
}

pub fn resolve_floating_overlay_bounds(
    viewport: ClampRectF64,
    container: ClampRectF64,
    overlay: SurfaceSizeF64,
    margin: f64,
    top_safe_margin: f64,
) -> FloatingBoundsOut {
    let container_usable = logic::and3(
        logic::and(container.right > container.left, container.bottom > container.top),
        (container.right - container.left) >= overlay.width + margin * 2.0,
        (container.bottom - container.top) >= overlay.height + margin * 2.0,
    );
    let active = mux::mux2(container_usable, container, viewport);
    let min_left = viewport.left.max(active.left) + margin;
    let min_top = (viewport.top + top_safe_margin).max(active.top + margin);
    let max_left = min_left.max(viewport.right.min(active.right) - margin - overlay.width);
    let max_top = min_top.max(viewport.bottom.min(active.bottom) - margin - overlay.height);
    FloatingBoundsOut { min_left, max_left, min_top, max_top }
}

pub fn resolve_aspect_rect_f64(
    surface: SurfaceSizeF64,
    source: SurfaceSizeF64,
    is_fill_mode: bool,
) -> AspectRectF64 {
    let sw = surface.width.max(1.0);
    let sh = surface.height.max(1.0);
    let src_w = source.width.max(1.0);
    let src_h = source.height.max(1.0);
    let scale = mux::mux2(is_fill_mode, (sw / src_w).max(sh / src_h), (sw / src_w).min(sh / src_h));
    let width = src_w * scale;
    let height = src_h * scale;
    AspectRectF64 {
        left: (sw - width) / 2.0,
        top: (sh - height) / 2.0,
        width,
        height,
    }
}

pub fn resolve_fullscreen_manual_upward_lift_allowance_px(
    policy: &OverlayGeometryPolicy<'_>,
    surface: Option<SurfaceSizeF64>,
    width_fit: bool,
    lock_fullscreen_viewport: bool,
) -> Result<u32, &'static str> {
    let has_surface = surface.map(|s| s.height > 0.0).unwrap_or(false);
    let allow = eval_rw_flag_decode(
        policy.lift_rows,
        [has_surface, width_fit, lock_fullscreen_viewport],
        FLAG_BOOL_DECODE,
        "FULLSCREEN_LIFT_RULE_ERROR",
        "UNKNOWN_FULLSCREEN_LIFT",
    )?;
    let raw = surface
        .map(|s| clamp_float_range(s.height * policy.lift_ratio, policy.min_lift_px, policy.max_lift_px).round() as u32)
        .unwrap_or(0);
    Ok(mux::mux2(allow, raw, 0))
}

pub fn clamp_fullscreen_viewport(
    policy: &OverlayGeometryPolicy<'_>,
    viewport: FullscreenViewportF64,
    surface: Option<SurfaceSizeF64>,
    source: Option<SurfaceSizeF64>,
    is_fill_mode: bool,
    keyboard_pan_allowance_px: f64,
    upward_lift_allowance_px: f64,
) -> FullscreenViewportF64 {
    let scale_raw = mux::mux2(viewport.scale.is_finite(), viewport.scale, 1.0);
    let scale = clamp_float_range(scale_raw, policy.min_scale, policy.max_scale);
    mux::mux_opt_lazy(
        surface.zip(source),
        |(surf, src)| {
            let base = resolve_aspect_rect_f64(surf, src, is_fill_mode);
            let vp_w = mux::mux2(keyboard_pan_allowance_px > 0.0, surf.width.max(1.0), base.width);
            let vp_h = mux::mux2(keyboard_pan_allowance_px > 0.0, surf.height.max(1.0), base.height);
            let max_pan_x = ((base.width * scale - vp_w) / 2.0).max(0.0);
            let max_pan_y = ((base.height * scale - vp_h) / 2.0).max(0.0) + keyboard_pan_allowance_px.max(0.0);
            let overflow = surf.height - surf.clip_height.unwrap_or(surf.height);
            let lift = upward_lift_allowance_px.max(0.0);
            FullscreenViewportF64 {
                scale,
                pan_x: clamp_float_range(viewport.pan_x, -max_pan_x, max_pan_x),
                pan_y: clamp_float_range(viewport.pan_y, -max_pan_y - overflow - lift, max_pan_y),
            }
        },
        || FullscreenViewportF64 { scale, pan_x: 0.0, pan_y: 0.0 },
    )
}

pub fn resolve_settled_display_source_size(
    policy: &OverlayGeometryPolicy<'_>,
    input: SettledDisplaySourceIn,
) -> Result<Option<SurfaceSizeF64>, &'static str> {
    let has_focused = has_positive_size(input.focused_window_slot);
    let has_last = has_positive_size(input.last_committed_size);
    let source = eval_rw_flag_decode(
        policy.latch_rows,
        [input.has_composite_expectation, has_focused, input.has_decoded_frame, has_last],
        LATCH_SOURCE_DECODE,
        "GEOMETRY_LATCH_RULE_ERROR",
        "UNKNOWN_GEOMETRY_LATCH_SOURCE",
    )?;
    let from_target = input
        .target_bounds
        .filter(|s| logic::and(s.width > 0.0, s.height > 0.0))
        .or_else(|| mux::gate_opt(logic::not(input.has_composite_expectation), input.receiver_frame_size).flatten());
    let from_receiver = input.receiver_frame_size.or_else(|| input.target_bounds.filter(|s| logic::and(s.width > 0.0, s.height > 0.0)));
    Ok(mux::mux2(
        cmp::eq(source, GeometryLatchSource::FocusedSlot),
        input.focused_window_slot,
        mux::mux2(
            cmp::eq(source, GeometryLatchSource::HoldLast),
            input.last_committed_size,
            mux::mux2(cmp::eq(source, GeometryLatchSource::TargetBounds), from_target, from_receiver),
        ),
    ))
}

#[allow(clippy::too_many_arguments)]
pub fn resolve_remote_window_focused_video_style(
    canvas_w: f64,
    canvas_h: f64,
    slot_ox: f64,
    slot_oy: f64,
    slot_w: f64,
    slot_h: f64,
    content_w: f64,
    content_h: f64,
    has_overview_stream: bool,
) -> Option<FocusedVideoRectF64> {
    let scale = (content_w.max(1.0) / slot_w.max(1.0)).min(content_h.max(1.0) / slot_h.max(1.0));
    mux::gate_opt(
        logic::not(has_overview_stream),
        FocusedVideoRectF64 {
            left: -slot_ox * scale,
            top: -slot_oy * scale,
            width: canvas_w * scale,
            height: canvas_h * scale,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn size(w: f64, h: f64) -> SurfaceSizeF64 {
        SurfaceSizeF64 { width: w, height: h, clip_height: None }
    }

    #[test]
    fn settled_display_source_size_matches_all_five_contract_cases() {
        let p = &DEFAULT_OVERLAY_GEOMETRY_POLICY;
        // 1. Missing focused slot under composite expectation uses target bounds, never raw atlas frame
        assert_eq!(
            resolve_settled_display_source_size(
                p,
                SettledDisplaySourceIn {
                    target_bounds: Some(size(800.0, 1000.0)),
                    receiver_frame_size: Some(size(2560.0, 1440.0)),
                    focused_window_slot: None,
                    last_committed_size: None,
                    has_composite_expectation: true,
                    has_decoded_frame: true,
                },
            ).unwrap(),
            Some(size(800.0, 1000.0))
        );
        // 2. Holds last committed size during reconnect before first decoded frame
        assert_eq!(
            resolve_settled_display_source_size(
                p,
                SettledDisplaySourceIn {
                    target_bounds: Some(size(800.0, 1000.0)),
                    receiver_frame_size: Some(size(1200.0, 900.0)),
                    focused_window_slot: None,
                    last_committed_size: Some(size(812.0, 1020.0)),
                    has_composite_expectation: false,
                    has_decoded_frame: false,
                },
            ).unwrap(),
            Some(size(812.0, 1020.0))
        );
        // 3. Commits focused slot atomically
        assert_eq!(
            resolve_settled_display_source_size(
                p,
                SettledDisplaySourceIn {
                    target_bounds: Some(size(800.0, 1000.0)),
                    receiver_frame_size: Some(size(2560.0, 1440.0)),
                    focused_window_slot: Some(size(960.0, 1200.0)),
                    last_committed_size: Some(size(800.0, 1000.0)),
                    has_composite_expectation: true,
                    has_decoded_frame: true,
                },
            ).unwrap(),
            Some(size(960.0, 1200.0))
        );
        // 4. Target bounds when receiver frame absent
        assert_eq!(
            resolve_settled_display_source_size(
                p,
                SettledDisplaySourceIn {
                    target_bounds: Some(size(800.0, 560.0)),
                    receiver_frame_size: None,
                    focused_window_slot: None,
                    last_committed_size: None,
                    has_composite_expectation: false,
                    has_decoded_frame: false,
                },
            ).unwrap(),
            Some(size(800.0, 560.0))
        );
        // 5. Receiver frame when nothing committed
        assert_eq!(
            resolve_settled_display_source_size(
                p,
                SettledDisplaySourceIn {
                    target_bounds: None,
                    receiver_frame_size: Some(size(640.0, 360.0)),
                    focused_window_slot: None,
                    last_committed_size: None,
                    has_composite_expectation: false,
                    has_decoded_frame: false,
                },
            ).unwrap(),
            Some(size(640.0, 360.0))
        );
    }

    #[test]
    fn split_surface_lift_allowance_and_table_swap() {
        let p = &DEFAULT_OVERLAY_GEOMETRY_POLICY;
        let split = resolve_split_projection_surface(Some(size(400.0, 300.0)), Some(size(400.0, 600.0))).unwrap();
        assert_eq!((split.width, split.height, split.clip_height), (400.0, 600.0, Some(300.0)));
        assert_eq!(resolve_fullscreen_manual_upward_lift_allowance_px(p, Some(size(400.0, 800.0)), false, false).unwrap(), 360);
        assert_eq!(resolve_fullscreen_manual_upward_lift_allowance_px(p, Some(size(400.0, 800.0)), true, false).unwrap(), 0);

        const ALT_LIFT: &[FlagRow<u16, 3>] = &[FlagRow { when: [IS, IS, ANY], out: 1 }];
        let alt = OverlayGeometryPolicy { lift_rows: ALT_LIFT, ..DEFAULT_OVERLAY_GEOMETRY_POLICY };
        assert_eq!(resolve_fullscreen_manual_upward_lift_allowance_px(&alt, Some(size(400.0, 800.0)), true, false).unwrap(), 360);
    }
}
