// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith, cmp,
    geometry::RectI32,
    logic, mux,
};
use zterm_v3_l0::rect_layout::{compute_rect_layout, LayoutGeometryTable, RectTransformIn};

pub const VIEWPORT_GEOMETRY_CHIP_ID: &str = "l1.remote_window.viewport_geometry";

const NORM_BASIS_POINTS: u32 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportGeometryPolicy {
    pub layout: LayoutGeometryTable,
    pub max_pan_delta_px: i32,
    pub require_fresh_window_bounds: bool,
    pub preserve_outer_padding: bool,
}

pub const DEFAULT_VIEWPORT_GEOMETRY_POLICY: ViewportGeometryPolicy = ViewportGeometryPolicy {
    layout: LayoutGeometryTable {
        max_pixels: 0,
        max_dimension: 4_096,
        min_even_dim: 2,
        grid_cols: 1,
        cell_width: 1,
        cell_height: 1,
        align_even: false,
    },
    max_pan_delta_px: 1_200,
    require_fresh_window_bounds: true,
    preserve_outer_padding: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportTouchIn {
    pub visible_media_rect: RectI32,
    pub live_window_bounds: RectI32,
    pub source_w: u32,
    pub source_h: u32,
    pub touch_x_px: i32,
    pub touch_y_px: i32,
    pub base_pan_y_px: i32,
    pub prev_ime_inset_px: u32,
    pub next_ime_inset_px: u32,
    pub outer_padding_bottom_px: u32,
    pub ime_visible: bool,
    pub live_bounds_fresh: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportTouchOut {
    pub fitted_media_rect: RectI32,
    pub host_x_px: i32,
    pub host_y_px: i32,
    pub norm_x_bp: u32,
    pub norm_y_bp: u32,
    pub stable_padding_bottom_px: u32,
    pub next_pan_y_px: i32,
    pub net_ime_delta_px: i32,
    pub touch_mapped: bool,
}

const _: () = assert!(core::mem::size_of::<ViewportTouchIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ViewportTouchOut>() <= 128);

fn normalize_axis_bp(coord: i32, origin: i32, span: u32) -> u32 {
    let safe_span = arith::max_u32(span, 1);
    let max_rel = i32::try_from(safe_span).unwrap_or(i32::MAX);
    let rel = coord.saturating_sub(origin).clamp(0, max_rel);
    let rel_u64 = u64::try_from(rel).unwrap_or(0);
    let bp = rel_u64
        .saturating_mul(u64::from(NORM_BASIS_POINTS))
        .saturating_div(u64::from(safe_span));
    arith::clamp_u32(u32::try_from(bp).unwrap_or(NORM_BASIS_POINTS), 0, NORM_BASIS_POINTS)
}

pub fn map_viewport_touch(
    policy: &ViewportGeometryPolicy,
    input: ViewportTouchIn,
) -> Result<ViewportTouchOut, &'static str> {
    let bounds_ok = logic::implies(policy.require_fresh_window_bounds, input.live_bounds_fresh);
    mux::require(bounds_ok, "STALE_WINDOW_BOUNDS")?;

    let media_layout = compute_rect_layout(
        &policy.layout,
        RectTransformIn {
            bounds: input.visible_media_rect,
            source_w: input.source_w,
            source_h: input.source_h,
            norm_x_bp: 0,
            norm_y_bp: 0,
            grid_index: 0,
        },
    );
    let fitted = media_layout.fitted_rect;
    let norm_x_bp = normalize_axis_bp(input.touch_x_px, fitted.x, fitted.w);
    let norm_y_bp = normalize_axis_bp(input.touch_y_px, fitted.y, fitted.h);

    let host_layout = compute_rect_layout(
        &policy.layout,
        RectTransformIn {
            bounds: input.live_window_bounds,
            source_w: arith::max_u32(input.live_window_bounds.w, 1),
            source_h: arith::max_u32(input.live_window_bounds.h, 1),
            norm_x_bp,
            norm_y_bp,
            grid_index: 0,
        },
    );

    let raw_delta = i32::try_from(input.next_ime_inset_px)
        .unwrap_or(i32::MAX)
        .saturating_sub(i32::try_from(input.prev_ime_inset_px).unwrap_or(i32::MAX));
    let net_ime_delta_px = raw_delta.clamp(
        policy.max_pan_delta_px.saturating_neg(),
        policy.max_pan_delta_px,
    );
    let next_pan_y_px = input.base_pan_y_px.saturating_add(net_ime_delta_px);
    let stable_padding_bottom_px = mux::mux2(
        policy.preserve_outer_padding,
        input.outer_padding_bottom_px,
        mux::mux2(input.ime_visible, input.next_ime_inset_px, 0),
    );
    let touch_mapped = logic::and(cmp::gt(fitted.w, 0), cmp::gt(fitted.h, 0));

    Ok(ViewportTouchOut {
        fitted_media_rect: fitted,
        host_x_px: host_layout.mapped_x,
        host_y_px: host_layout.mapped_y,
        norm_x_bp,
        norm_y_bp,
        stable_padding_bottom_px,
        next_pan_y_px,
        net_ime_delta_px,
        touch_mapped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_normalized_touch_to_live_bounds_and_preserves_outer_padding() {
        let req = ViewportTouchIn {
            visible_media_rect: RectI32 { x: 0, y: 0, w: 400, h: 200 },
            live_window_bounds: RectI32 { x: 100, y: 50, w: 800, h: 400 },
            source_w: 1600,
            source_h: 800,
            touch_x_px: 200,
            touch_y_px: 100,
            base_pan_y_px: -20,
            prev_ime_inset_px: 120,
            next_ime_inset_px: 320,
            outer_padding_bottom_px: 24,
            ime_visible: true,
            live_bounds_fresh: true,
        };
        let out = map_viewport_touch(&DEFAULT_VIEWPORT_GEOMETRY_POLICY, req).unwrap();
        assert_eq!((out.norm_x_bp, out.norm_y_bp), (5_000, 5_000));
        // `norm_to_rect_px` maps [0, 10_000] onto inclusive pixel indices [origin, origin + span - 1].
        assert_eq!((out.host_x_px, out.host_y_px), (499, 249));
        assert_eq!(out.stable_padding_bottom_px, 24);
        assert_eq!((out.net_ime_delta_px, out.next_pan_y_px), (200, 180));
        assert!(out.touch_mapped);
    }

    #[test]
    fn rejects_stale_window_bounds_and_swaps_policy() {
        let req = ViewportTouchIn {
            visible_media_rect: RectI32 { x: 0, y: 0, w: 400, h: 200 },
            live_window_bounds: RectI32 { x: 0, y: 0, w: 800, h: 400 },
            source_w: 800,
            source_h: 400,
            touch_x_px: 100,
            touch_y_px: 50,
            base_pan_y_px: 0,
            prev_ime_inset_px: 0,
            next_ime_inset_px: 300,
            outer_padding_bottom_px: 16,
            ime_visible: true,
            live_bounds_fresh: false,
        };
        assert_eq!(
            map_viewport_touch(&DEFAULT_VIEWPORT_GEOMETRY_POLICY, req).unwrap_err(),
            "STALE_WINDOW_BOUNDS"
        );

        let alt = ViewportGeometryPolicy {
            max_pan_delta_px: 100,
            require_fresh_window_bounds: false,
            preserve_outer_padding: false,
            ..DEFAULT_VIEWPORT_GEOMETRY_POLICY
        };
        let out = map_viewport_touch(&alt, req).unwrap();
        assert_eq!(out.net_ime_delta_px, 100);
        assert_eq!(out.stable_padding_bottom_px, 300);
    }
}
