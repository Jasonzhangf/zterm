// @chip:circuit-pure
use pipeline_runtime::operators::{
    budget::fit_pixel_budget,
    geometry::{
        align_even_u32, aspect_fit_rect, clamp_rect_inside, grid_pack_cells, norm_to_rect_px,
        RectI32,
    },
    mux,
};

pub const RECT_LAYOUT_CHIP_ID: &str = "l0.rect_layout";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LayoutGeometryTable {
    pub max_pixels: u64,
    pub max_dimension: u32,
    pub min_even_dim: u32,
    pub grid_cols: u32,
    pub cell_width: u32,
    pub cell_height: u32,
    pub align_even: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectTransformIn {
    pub bounds: RectI32,
    pub source_w: u32,
    pub source_h: u32,
    pub norm_x_bp: u32,
    pub norm_y_bp: u32,
    pub grid_index: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RectLayoutOut {
    pub fitted_rect: RectI32,
    pub cell_rect: RectI32,
    pub mapped_x: i32,
    pub mapped_y: i32,
    pub cell_col: u32,
    pub cell_row: u32,
}

const _: () = assert!(core::mem::size_of::<RectTransformIn>() <= 64);
const _: () = assert!(core::mem::size_of::<RectLayoutOut>() <= 64);

pub fn compute_rect_layout(policy: &LayoutGeometryTable, input: RectTransformIn) -> RectLayoutOut {
    let (budget_w, budget_h) = fit_pixel_budget(
        input.source_w,
        input.source_h,
        policy.max_pixels,
        policy.max_dimension,
    );
    let raw_fit = aspect_fit_rect(budget_w, budget_h, input.bounds);
    let aligned_w = mux::mux2(
        policy.align_even,
        align_even_u32(raw_fit.w, policy.min_even_dim),
        raw_fit.w,
    );
    let aligned_h = mux::mux2(
        policy.align_even,
        align_even_u32(raw_fit.h, policy.min_even_dim),
        raw_fit.h,
    );
    let fitted_rect = clamp_rect_inside(
        RectI32 {
            x: raw_fit.x,
            y: raw_fit.y,
            w: aligned_w,
            h: aligned_h,
        },
        input.bounds,
    );
    let (mapped_x, mapped_y) = norm_to_rect_px(input.norm_x_bp, input.norm_y_bp, fitted_rect);
    let cell = grid_pack_cells(
        input.grid_index,
        policy.grid_cols,
        policy.cell_width,
        policy.cell_height,
        input.bounds.x,
        input.bounds.y,
    );
    RectLayoutOut {
        fitted_rect,
        cell_rect: cell.rect,
        mapped_x,
        mapped_y,
        cell_col: cell.col,
        cell_row: cell.row,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_grid_and_even_alignment() {
        let req = RectTransformIn {
            bounds: RectI32 { x: 10, y: 20, w: 641, h: 481 },
            source_w: 1920,
            source_h: 1080,
            norm_x_bp: 5_000,
            norm_y_bp: 10_000,
            grid_index: 5,
        };
        let pol_a = LayoutGeometryTable {
            max_pixels: 0,
            max_dimension: 1280,
            min_even_dim: 2,
            grid_cols: 3,
            cell_width: 100,
            cell_height: 50,
            align_even: false,
        };
        let pol_b = LayoutGeometryTable {
            grid_cols: 2,
            cell_width: 120,
            align_even: true,
            ..pol_a
        };
        let out_a = compute_rect_layout(&pol_a, req);
        let out_b = compute_rect_layout(&pol_b, req);
        assert_eq!((out_a.cell_col, out_a.cell_row, out_a.cell_rect.x), (2, 1, 210));
        assert_eq!((out_b.cell_col, out_b.cell_row, out_b.cell_rect.x), (1, 2, 130));
        assert_eq!(out_a.fitted_rect.w % 2, 1);
        assert_eq!(out_b.fitted_rect.w % 2, 0);
    }
}
