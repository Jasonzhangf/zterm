// @chip:circuit-pure
//! Single cross-size layout profile resolver: phone-sized pane grid packing
//! and safe-area clamping built on `l0.rect_layout` (zero `scale` transforms).

use pipeline_runtime::operators::{
    cmp,
    geometry::{clamp_rect_inside, RectI32},
    mux,
};
use zterm_v3_l0::rect_layout::{
    compute_rect_layout, LayoutGeometryTable, RectLayoutOut, RectTransformIn,
};

pub const L1_LAYOUT_PROFILE_CHIP_ID: &str = "l1.workspace_projection.layout_profile";

pub const DEFAULT_LAYOUT_PROFILE_POLICY: LayoutProfilePolicy = LayoutProfilePolicy {
    geometry: LayoutGeometryTable {
        max_pixels: 0,
        max_dimension: 2_560,
        min_even_dim: 2,
        grid_cols: 1,
        cell_width: 320,
        cell_height: 220,
        align_even: true,
    },
    safe_top: 24,
    safe_right: 12,
    safe_bottom: 16,
    safe_left: 12,
    compact_width_cutoff: 720,
    compact_cols: 1,
    wide_cols: 3,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LayoutProfilePolicy {
    pub geometry: LayoutGeometryTable,
    pub safe_top: i32,
    pub safe_right: i32,
    pub safe_bottom: i32,
    pub safe_left: i32,
    pub compact_width_cutoff: u32,
    pub compact_cols: u32,
    pub wide_cols: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProfileResolveIn {
    pub viewport_w: u32,
    pub viewport_h: u32,
    pub pane_source_w: u32,
    pub pane_source_h: u32,
    pub pane_index: u32,
    pub tap_x_bp: u32,
    pub tap_y_bp: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProfileResolveOut {
    pub safe_bounds: RectI32,
    pub layout: RectLayoutOut,
    pub active_cols: u32,
    pub compact_profile: bool,
}

const _: () = assert!(core::mem::size_of::<ProfileResolveIn>() <= 128);
const _: () = assert!(core::mem::size_of::<ProfileResolveOut>() <= 128);

pub fn resolve_layout_profile(
    policy: &LayoutProfilePolicy,
    input: ProfileResolveIn,
) -> ProfileResolveOut {
    let full = RectI32 {
        x: 0,
        y: 0,
        w: input.viewport_w,
        h: input.viewport_h,
    };
    let inset_x = u32::try_from(policy.safe_left.max(0))
        .unwrap_or(0)
        .saturating_add(u32::try_from(policy.safe_right.max(0)).unwrap_or(0));
    let inset_y = u32::try_from(policy.safe_top.max(0))
        .unwrap_or(0)
        .saturating_add(u32::try_from(policy.safe_bottom.max(0)).unwrap_or(0));
    let raw_safe = RectI32 {
        x: policy.safe_left.max(0),
        y: policy.safe_top.max(0),
        w: input.viewport_w.saturating_sub(inset_x),
        h: input.viewport_h.saturating_sub(inset_y),
    };
    let safe_bounds = clamp_rect_inside(raw_safe, full);
    let compact_profile = cmp::le(safe_bounds.w, policy.compact_width_cutoff);
    let active_cols = mux::mux2(compact_profile, policy.compact_cols, policy.wide_cols);
    let chosen_geometry = LayoutGeometryTable {
        grid_cols: active_cols,
        ..policy.geometry
    };
    let layout = compute_rect_layout(
        &chosen_geometry,
        RectTransformIn {
            bounds: safe_bounds,
            source_w: input.pane_source_w,
            source_h: input.pane_source_h,
            norm_x_bp: input.tap_x_bp,
            norm_y_bp: input.tap_y_bp,
            grid_index: input.pane_index,
        },
    );
    ProfileResolveOut {
        safe_bounds,
        layout,
        active_cols,
        compact_profile,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_and_wide_profiles_clamp_safe_area_and_pack_panes() {
        let narrow = resolve_layout_profile(
            &DEFAULT_LAYOUT_PROFILE_POLICY,
            ProfileResolveIn {
                viewport_w: 390,
                viewport_h: 844,
                pane_source_w: 390,
                pane_source_h: 720,
                pane_index: 2,
                tap_x_bp: 5_000,
                tap_y_bp: 5_000,
            },
        );
        assert!(narrow.compact_profile);
        assert_eq!(narrow.active_cols, 1);
        assert_eq!(narrow.safe_bounds, RectI32 { x: 12, y: 24, w: 366, h: 804 });
        assert_eq!((narrow.layout.cell_col, narrow.layout.cell_row), (0, 2));

        let wide = resolve_layout_profile(
            &DEFAULT_LAYOUT_PROFILE_POLICY,
            ProfileResolveIn {
                viewport_w: 1_280,
                viewport_h: 800,
                pane_source_w: 1_280,
                pane_source_h: 720,
                pane_index: 4,
                tap_x_bp: 5_000,
                tap_y_bp: 5_000,
            },
        );
        assert!(!wide.compact_profile);
        assert_eq!(wide.active_cols, 3);
        assert_eq!((wide.layout.cell_col, wide.layout.cell_row), (1, 1));
    }

    #[test]
    fn table_swap_mutates_safe_area_and_cutoff() {
        let alt = LayoutProfilePolicy {
            safe_top: 0,
            safe_bottom: 0,
            safe_left: 0,
            safe_right: 0,
            compact_width_cutoff: 1_400,
            compact_cols: 2,
            ..DEFAULT_LAYOUT_PROFILE_POLICY
        };
        let req = ProfileResolveIn {
            viewport_w: 1_280,
            viewport_h: 800,
            pane_source_w: 640,
            pane_source_h: 400,
            pane_index: 3,
            tap_x_bp: 2_500,
            tap_y_bp: 2_500,
        };
        let out_a = resolve_layout_profile(&DEFAULT_LAYOUT_PROFILE_POLICY, req);
        let out_b = resolve_layout_profile(&alt, req);
        assert!(!out_a.compact_profile && out_a.active_cols == 3);
        assert!(out_b.compact_profile && out_b.active_cols == 2);
        assert_eq!(out_b.safe_bounds, RectI32 { x: 0, y: 0, w: 1_280, h: 800 });
    }
}
