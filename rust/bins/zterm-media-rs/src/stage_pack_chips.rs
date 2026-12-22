// @chip:circuit-pure
//! Pure desktop-stage non-overlapping packing policy (`media.stage.pack_*`).
//!
//! Migrated from `virtual_stage.rs` `pack_non_overlapping_row_major` and
//! `pack_fixed_slots_non_overlapping`. Zero IO and zero branch: geometry bounds,
//! row-major cursor advancement and fixed-slot neighbor nudging evaluate through
//! `pipeline_runtime` chips with cold margin/gap thresholds.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StagePackRule {
    pub top_menu_margin: f64,
    pub bottom_margin: f64,
    pub tile_gap: f64,
}

// @table:decisions object=StagePackGeometryPolicy module=stage_pack_chips
pub const STAGE_PACK_RULES: &[StagePackRule] = &[
    StagePackRule { top_menu_margin: 38.0, bottom_margin: 4.0, tile_gap: 8.0 },
];

#[cfg(target_os = "windows")]
pub const WINDOWS_STAGE_PACK_RULES: &[StagePackRule] = &[
    StagePackRule { top_menu_margin: 0.0, bottom_margin: 4.0, tile_gap: 8.0 },
];

#[derive(Debug, Clone, Copy)]
pub struct StagePackColdPolicy {
    pub rules: &'static [StagePackRule],
}

pub const DEFAULT_STAGE_PACK_COLD_POLICY: StagePackColdPolicy =
    StagePackColdPolicy { rules: STAGE_PACK_RULES };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StageWindowKey {
    pub pid: i32,
    pub window_id: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StagePackLayoutInput {
    pub main_x: f64,
    pub main_y: f64,
    pub main_w: f64,
    pub main_h: f64,
    pub slot_w: f64,
    pub slot_h: f64,
    pub cols_per_row: usize,
    pub rows: usize,
}

impl StagePackLayoutInput {
    pub fn max_capacity(&self) -> usize {
        self.cols_per_row.max(1) * self.rows.max(1)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StagePackWindowInput {
    pub pid: i32,
    pub window_id: u32,
    pub actual_w: f64,
    pub actual_h: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RowMajorPackRequest {
    pub layout: StagePackLayoutInput,
    pub windows: Vec<StagePackWindowInput>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NormalizedStageWindow {
    pub pid: i32,
    pub window_id: u32,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RowMajorPackFacts {
    pub layout: StagePackLayoutInput,
    pub windows: Vec<NormalizedStageWindow>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StagePackRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub row: usize,
    pub col: usize,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlacedStageWindow {
    pub pid: i32,
    pub window_id: u32,
    pub rect: StagePackRect,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RowMajorPackOutcome {
    pub placed: Vec<PlacedStageWindow>,
    pub overflow: Vec<StageWindowKey>,
}

fn normalize_windows(
    windows: Vec<StagePackWindowInput>,
    slot_w: f64,
    slot_h: f64,
) -> Vec<NormalizedStageWindow> {
    windows
        .into_iter()
        .map(|window| NormalizedStageWindow {
            pid: window.pid,
            window_id: window.window_id,
            w: window.actual_w.max(slot_w),
            h: window.actual_h.max(slot_h),
        })
        .collect()
}

fn chip_prepare_row_major_pack(
    _cold: &StagePackColdPolicy,
    request: RowMajorPackRequest,
) -> Result<RowMajorPackFacts, String> {
    let layout = request.layout;
    Ok(RowMajorPackFacts {
        layout,
        windows: normalize_windows(request.windows, layout.slot_w, layout.slot_h),
    })
}

fn chip_pack_row_major(
    cold: &StagePackColdPolicy,
    facts: RowMajorPackFacts,
) -> Result<RowMajorPackOutcome, String> {
    let rule = *cold.rules.first().ok_or("STAGE_PACK_RULES_EMPTY")?;
    let layout = facts.layout;
    let max_x = layout.main_x + layout.main_w;
    let max_y = layout.main_y + layout.main_h - rule.bottom_margin;
    let mut cursor_x = layout.main_x;
    let mut cursor_y = layout.main_y + rule.top_menu_margin;
    let mut row_max_h = layout.slot_h;
    let mut row: usize = 0;
    let mut col: usize = 0;
    let mut placed = Vec::new();
    let mut overflow = Vec::new();

    for window in facts.windows {
        let needs_wrap = (col > 0).then_some(cursor_x + window.w > max_x + 0.5).unwrap_or(false);
        let _ = mux::mux2_lazy(needs_wrap, (), |_| Some( {
            row += 1;
            col = 0;
            cursor_x = layout.main_x;
            cursor_y += row_max_h + rule.tile_gap;
            row_max_h = layout.slot_h;
        }), |_| None);
        let overflows = (cursor_y + window.h > max_y + 0.5) || (cursor_x + window.w > max_x + 0.5);
        let rect = mux::mux2_lazy((!overflows), (), |_| Some( StagePackRect {
            x: cursor_x,
            y: cursor_y,
            w: window.w,
            h: window.h,
            row,
            col,
        }), |_| None);
        let is_placed = rect.is_some();
        let _ = rect.map(|placed_rect| {
            placed.push(PlacedStageWindow {
                pid: window.pid,
                window_id: window.window_id,
                rect: placed_rect,
            });
            cursor_x += window.w + rule.tile_gap;
            row_max_h = row_max_h.max(window.h);
            col += 1;
        });
        let _ = mux::mux2_lazy((!is_placed), (), |_| Some( {
            overflow.push(StageWindowKey {
                pid: window.pid,
                window_id: window.window_id,
            });
        }), |_| None);
    }
    Ok(RowMajorPackOutcome { placed, overflow })
}

#[compile_chips(typed)]
pub fn stage_row_major_pack_chips() -> impl CompositeChip<
    StagePackColdPolicy,
    RowMajorPackRequest,
    RowMajorPackOutcome,
> {
    StaticChain::bind_chips(
        "media.stage.pack_row_major",
        "row_major_pack_request",
        "row_major_pack_outcome",
        [
            Chip::new(
                "prepare_row_major_pack",
                "row_major_pack_request",
                "row_major_pack_facts",
                Effect::Pure,
                chip_prepare_row_major_pack,
            ),
            Chip::new(
                "pack_row_major",
                "row_major_pack_facts",
                "row_major_pack_outcome",
                Effect::Pure,
                chip_pack_row_major,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FixedSlotPackWindowInput {
    pub pid: i32,
    pub window_id: u32,
    pub slot_index: usize,
    pub actual_w: f64,
    pub actual_h: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FixedSlotPackRequest {
    pub layout: StagePackLayoutInput,
    pub windows: Vec<FixedSlotPackWindowInput>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PreparedFixedSlotWindow {
    pub pid: i32,
    pub window_id: u32,
    pub slot_index: usize,
    pub w: f64,
    pub h: f64,
    pub base: Option<StagePackRect>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FixedSlotPackFacts {
    pub layout: StagePackLayoutInput,
    pub windows: Vec<PreparedFixedSlotWindow>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlacedFixedSlotWindow {
    pub pid: i32,
    pub window_id: u32,
    pub slot_index: usize,
    pub rect: StagePackRect,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FixedSlotPackOutcome {
    pub placed: Vec<PlacedFixedSlotWindow>,
    pub overflow: Vec<StageWindowKey>,
}

fn slot_base_rect(
    rule: StagePackRule,
    layout: StagePackLayoutInput,
    slot_index: usize,
) -> Option<StagePackRect> {
    let capacity = layout.max_capacity();
    let cols = layout.cols_per_row.max(1);
    let row = slot_index / cols;
    let col = slot_index % cols;
    mux::mux2_lazy((slot_index < capacity), (), |_| Some( StagePackRect {
        x: layout.main_x + (col as f64) * (layout.slot_w + rule.tile_gap),
        y: layout.main_y
            + rule.top_menu_margin
            + (row as f64) * (layout.slot_h + rule.tile_gap),
        w: layout.slot_w,
        h: layout.slot_h,
        row,
        col,
    }), |_| None)
}

fn chip_prepare_fixed_slot_pack(
    cold: &StagePackColdPolicy,
    request: FixedSlotPackRequest,
) -> Result<FixedSlotPackFacts, String> {
    let rule = *cold.rules.first().ok_or("STAGE_PACK_RULES_EMPTY")?;
    let layout = request.layout;
    let mut sorted = request.windows;
    sorted.sort_by_key(|window| window.slot_index);
    let windows = sorted
        .into_iter()
        .map(|window| PreparedFixedSlotWindow {
            pid: window.pid,
            window_id: window.window_id,
            slot_index: window.slot_index,
            w: window.actual_w.max(layout.slot_w),
            h: window.actual_h.max(layout.slot_h),
            base: slot_base_rect(rule, layout, window.slot_index),
        })
        .collect();
    Ok(FixedSlotPackFacts { layout, windows })
}

fn chip_pack_fixed_slots(
    cold: &StagePackColdPolicy,
    facts: FixedSlotPackFacts,
) -> Result<FixedSlotPackOutcome, String> {
    let rule = *cold.rules.first().ok_or("STAGE_PACK_RULES_EMPTY")?;
    let layout = facts.layout;
    let max_x = layout.main_x + layout.main_w;
    let max_y = layout.main_y + layout.main_h - rule.bottom_margin;
    let mut row_right_edge: HashMap<usize, f64> = HashMap::new();
    let mut row_bottom_edge: HashMap<usize, f64> = HashMap::new();
    let mut placed = Vec::new();
    let mut overflow = Vec::new();

    for window in facts.windows {
        let rect = window.base.and_then(|base| {
            let prev_row_bottom = mux::mux2_lazy((base.row > 0), (), |_| {
                    row_bottom_edge
                        .get(&(base.row - 1))
                        .map(|bottom| bottom + rule.tile_gap)
                        .unwrap_or(base.y)
                }, |_| base.y);
            let y = base.y.max(prev_row_bottom);
            let x = row_right_edge
                .get(&base.row)
                .map(|right| base.x.max(right + rule.tile_gap))
                .unwrap_or(base.x);
            let fits = !(x + window.w > max_x + 0.5 || y + window.h > max_y + 0.5);
            mux::mux2_lazy(fits, (), |_| Some( StagePackRect {
                x,
                y,
                w: window.w,
                h: window.h,
                row: base.row,
                col: base.col,
            }), |_| None)
        });
        let is_placed = rect.is_some();
        let _ = rect.map(|placed_rect| {
            row_right_edge.insert(placed_rect.row, placed_rect.x + placed_rect.w);
            let current_bottom = row_bottom_edge
                .get(&placed_rect.row)
                .copied()
                .unwrap_or(0.0);
            row_bottom_edge.insert(
                placed_rect.row,
                current_bottom.max(placed_rect.y + placed_rect.h),
            );
            placed.push(PlacedFixedSlotWindow {
                pid: window.pid,
                window_id: window.window_id,
                slot_index: window.slot_index,
                rect: placed_rect,
            });
        });
        let _ = mux::mux2_lazy((!is_placed), (), |_| Some( {
            overflow.push(StageWindowKey {
                pid: window.pid,
                window_id: window.window_id,
            });
        }), |_| None);
    }
    Ok(FixedSlotPackOutcome { placed, overflow })
}

#[compile_chips(typed)]
pub fn stage_fixed_slot_pack_chips() -> impl CompositeChip<
    StagePackColdPolicy,
    FixedSlotPackRequest,
    FixedSlotPackOutcome,
> {
    StaticChain::bind_chips(
        "media.stage.pack_fixed_slots",
        "fixed_slot_pack_request",
        "fixed_slot_pack_outcome",
        [
            Chip::new(
                "prepare_fixed_slot_pack",
                "fixed_slot_pack_request",
                "fixed_slot_pack_facts",
                Effect::Pure,
                chip_prepare_fixed_slot_pack,
            ),
            Chip::new(
                "pack_fixed_slots",
                "fixed_slot_pack_facts",
                "fixed_slot_pack_outcome",
                Effect::Pure,
                chip_pack_fixed_slots,
            ),
        ],
    )
}