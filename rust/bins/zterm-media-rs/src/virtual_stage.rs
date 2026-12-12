use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

const TOP_MENU_MARGIN: f64 = 38.0;
const BOTTOM_MARGIN: f64 = 4.0;
const TILE_GAP: f64 = 8.0;

/// Canonical APP window aspect ratio: 10:12 (width / height).
pub(crate) const UNIFIED_CELL_ASPECT: f64 = 10.0 / 12.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StageFontTier {
    /// 1:1 (default 400x480, largest text on screen)
    XLarge,
    /// 1.5:1 (default 600x720)
    Large,
    /// 2:1 (default 800x960)
    Standard,
}

impl StageFontTier {
    pub(crate) fn from_str_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "xlarge" | "xl" | "1:1" | "特大" => Some(Self::XLarge),
            "large" | "l" | "1.5:1" | "大" => Some(Self::Large),
            "standard" | "std" | "medium" | "m" | "2:1" | "标准" => Some(Self::Standard),
            _ => None,
        }
    }

    pub(crate) fn wire_name(self) -> &'static str {
        match self {
            Self::XLarge => "xlarge",
            Self::Large => "large",
            Self::Standard => "standard",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) struct StageTierDimensions {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct StageFontTierConfig {
    pub active_tier: StageFontTier,
    pub xlarge: StageTierDimensions,
    pub large: StageTierDimensions,
    pub standard: StageTierDimensions,
}

impl Default for StageFontTierConfig {
    fn default() -> Self {
        Self {
            active_tier: StageFontTier::Standard,
            xlarge: StageTierDimensions { width: 400.0, height: 480.0 },
            large: StageTierDimensions { width: 600.0, height: 720.0 },
            standard: StageTierDimensions { width: 900.0, height: 1000.0 },
        }
    }
}

impl StageFontTierConfig {
    pub(crate) fn active_dimensions(&self) -> StageTierDimensions {
        match self.active_tier {
            StageFontTier::XLarge => self.xlarge,
            StageFontTier::Large => self.large,
            StageFontTier::Standard => self.standard,
        }
    }

    fn clamp_dims(dims: StageTierDimensions, fallback: StageTierDimensions) -> StageTierDimensions {
        let w = if dims.width.is_finite() && dims.width > 0.0 {
            dims.width.clamp(240.0, 2400.0).round()
        } else {
            fallback.width
        };
        let h = if dims.height.is_finite() && dims.height > 0.0 {
            dims.height.clamp(288.0, 2880.0).round()
        } else {
            fallback.height
        };
        StageTierDimensions { width: w, height: h }
    }

    pub(crate) fn normalized(self) -> Self {
        let def = Self::default();
        Self {
            active_tier: self.active_tier,
            xlarge: Self::clamp_dims(self.xlarge, def.xlarge),
            large: Self::clamp_dims(self.large, def.large),
            standard: Self::clamp_dims(self.standard, def.standard),
        }
    }

    fn config_path() -> Option<PathBuf> {
        let home = std::env::var_os("HOME")?;
        Some(PathBuf::from(home).join(".zterm").join("stage-layout-config.json"))
    }

    pub(crate) fn load_persisted() -> Self {
        let Some(path) = Self::config_path() else {
            return Self::default();
        };
        match std::fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str::<Self>(&raw)
                .map(|c| c.normalized())
                .unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub(crate) fn save_persisted(&self) {
        let Some(path) = Self::config_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(path, json);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct DesktopStageLayout {
    pub main_x: f64,
    pub main_y: f64,
    pub main_w: f64,
    pub main_h: f64,
    pub slot_w: f64,
    pub slot_h: f64,
    pub cols_per_row: usize,
    pub rows: usize,
}

impl DesktopStageLayout {
    pub(crate) fn max_capacity(&self) -> usize {
        self.cols_per_row.max(1) * self.rows.max(1)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct StageSlotRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub row: usize,
    pub col: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct StagedMultiSlot {
    pub pid: i32,
    pub window_id: u32,
    pub target_id: String,
    pub slot: StageSlotRect,
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone)]
pub(crate) struct MultiStageResult {
    pub union_rect: (f64, f64, f64, f64),
    pub cols: usize,
    pub rows: usize,
    pub slots: Vec<StagedMultiSlot>,
    pub mask_rects: Vec<(f64, f64, f64, f64)>,
    /// True when windows could not be arranged without self-occlusion or overflow,
    /// instructing stream_start to omit `tiled_layout` and transmit the whole frame.
    pub is_whole_frame_fallback: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct GlobalAppWindowEntry {
    pub pid: i32,
    pub window_id: u32,
    /// Stable application name (e.g. "Antigravity", "ChatGPT", "WeChat") so closing &
    /// reopening an app with a new PID/window_id restores its exact fixed historical slot.
    pub app_name: String,
    pub current_x: f64,
    pub current_y: f64,
    pub current_w: f64,
    pub current_h: f64,
    /// `Some(idx)` when placed into a fixed desktop slot; `None` when desktop is full
    /// (overflow apps are intentionally NOT laid out until selected via LRU eviction).
    pub slot_index: Option<usize>,
    /// Monotonic usage counter (higher = more recently used / higher priority).
    pub last_used_seq: u64,
}

/// Computes the daemon-owned desktop stage grid from the host main display bounds
/// and the configured 10:12 font-tier window dimensions `(desired_w, desired_h)`.
/// If the requested dimensions exceed usable display bounds, scales proportionally
/// while preserving aspect ratio.
pub(crate) fn compute_stage_layout(
    main_x: f64,
    main_y: f64,
    main_w: f64,
    main_h: f64,
    desired_w: f64,
    desired_h: f64,
) -> DesktopStageLayout {
    let usable_w = main_w.max(360.0);
    let usable_h = (main_h - TOP_MENU_MARGIN - BOTTOM_MARGIN).max(320.0);
    let mut slot_w = desired_w.max(240.0);
    let mut slot_h = desired_h.max(288.0);
    if slot_w > usable_w || slot_h > usable_h {
        let scale = (usable_w / slot_w).min(usable_h / slot_h);
        slot_w = (slot_w * scale).floor().max(240.0);
        slot_h = (slot_h * scale).floor().max(288.0);
    }
    let cols_per_row = ((usable_w + TILE_GAP) / (slot_w + TILE_GAP))
        .floor()
        .max(1.0) as usize;
    let rows = ((usable_h + TILE_GAP) / (slot_h + TILE_GAP))
        .floor()
        .max(1.0) as usize;
    DesktopStageLayout {
        main_x,
        main_y,
        main_w,
        main_h,
        slot_w,
        slot_h,
        cols_per_row,
        rows,
    }
}

/// Strict row-major slot coordinates (top-to-bottom, left-to-right; fill row 0
/// completely before row 1). Returns `None` when `slot_index >= max_capacity`
/// — never wraps modulo onto existing slots.
pub(crate) fn compute_slot_rect(
    layout: DesktopStageLayout,
    slot_index: usize,
) -> Option<StageSlotRect> {
    if slot_index >= layout.max_capacity() {
        return None;
    }
    let cols = layout.cols_per_row.max(1);
    let row = slot_index / cols;
    let col = slot_index % cols;
    let x = layout.main_x + (col as f64) * (layout.slot_w + TILE_GAP);
    let y = layout.main_y + TOP_MENU_MARGIN + (row as f64) * (layout.slot_h + TILE_GAP);
    Some(StageSlotRect {
        x,
        y,
        w: layout.slot_w,
        h: layout.slot_h,
        row,
        col,
    })
}

/// Declarative near-square grid packing selector (Table 2: `MULTI_WINDOW_SQUARE_PACK_TABLE`):
/// Minimizes total bounding-box area and deviation from a 1:1 square so both
/// same-APP multi-window and multi-APP unified atlas rectangles stay as compact as possible.
pub(crate) fn resolve_near_square_grid(window_count: usize, cell_w: f64, cell_h: f64) -> (usize, usize) {
    let n = window_count.max(1);
    let safe_w = cell_w.max(1.0);
    let safe_h = cell_h.max(1.0);
    if (safe_w / safe_h - UNIFIED_CELL_ASPECT).abs() < 0.05 {
        match n {
            1 => return (1, 1),
            2 => return (2, 1),
            3 => return (2, 2),
            4 => return (2, 2),
            5 => return (3, 2),
            6 => return (3, 2),
            _ => {}
        }
    }
    let mut best_cols = 1usize;
    let mut best_rows = n;
    let mut best_score = f64::INFINITY;
    for cols in 1..=n {
        let rows = (n + cols - 1) / cols;
        let total_w = (cols as f64) * safe_w;
        let total_h = (rows as f64) * safe_h;
        let area = total_w * total_h;
        let aspect_penalty = 1.0 + 0.35 * (total_w / total_h).ln().abs();
        let score = area * aspect_penalty;
        if score < best_score {
            best_score = score;
            best_cols = cols;
            best_rows = rows;
        }
    }
    (best_cols, best_rows)
}

/// Pure zero-overlap row-major packer: given the target stage layout and each staged
/// window's actual OS-enforced `(w, h)` after resize, packs windows left-to-right,
/// top-to-bottom with `TILE_GAP` spacing so no two windows ever overlap even when an
/// app enforces a minimum size larger than `layout.slot_w / slot_h`.
/// Returns `(placed_rects, overflow_keys)` where any window that cannot fit within
/// usable display bounds without overlapping or clipping is moved to `overflow_keys`.
pub(crate) fn pack_non_overlapping_row_major(
    layout: DesktopStageLayout,
    windows: &[(i32, u32, f64, f64)],
) -> (Vec<(i32, u32, StageSlotRect)>, Vec<(i32, u32)>) {
    let max_x = layout.main_x + layout.main_w;
    let max_y = layout.main_y + layout.main_h - BOTTOM_MARGIN;
    let mut cursor_x = layout.main_x;
    let mut cursor_y = layout.main_y + TOP_MENU_MARGIN;
    let mut row_max_h = layout.slot_h;
    let mut row = 0usize;
    let mut col = 0usize;
    let mut placed = Vec::new();
    let mut overflow = Vec::new();

    for &(pid, wid, actual_w, actual_h) in windows {
        let w = actual_w.max(layout.slot_w);
        let h = actual_h.max(layout.slot_h);
        if col > 0 && cursor_x + w > max_x + 0.5 {
            row += 1;
            col = 0;
            cursor_x = layout.main_x;
            cursor_y += row_max_h + TILE_GAP;
            row_max_h = layout.slot_h;
        }
        if cursor_y + h > max_y + 0.5 || cursor_x + w > max_x + 0.5 {
            overflow.push((pid, wid));
            continue;
        }
        placed.push((
            pid,
            wid,
            StageSlotRect {
                x: cursor_x,
                y: cursor_y,
                w,
                h,
                row,
                col,
            },
        ));
        cursor_x += w + TILE_GAP;
        row_max_h = row_max_h.max(h);
        col += 1;
    }
    (placed, overflow)
}

/// Zero-overlap placement that strictly preserves each window's fixed historical
/// `slot_index` (row, col): anchors every window at `compute_slot_rect(layout, slot_idx)`
/// and only nudges a right/below neighbor when an app's OS-enforced minimum size
/// exceeds `layout.slot_w / slot_h`. Empty earlier slots NEVER pull later slots backward.
pub(crate) fn pack_fixed_slots_non_overlapping(
    layout: DesktopStageLayout,
    windows: &[(i32, u32, usize, f64, f64)],
) -> (Vec<(i32, u32, usize, StageSlotRect)>, Vec<(i32, u32)>) {
    let max_x = layout.main_x + layout.main_w;
    let max_y = layout.main_y + layout.main_h - BOTTOM_MARGIN;
    let mut sorted: Vec<(i32, u32, usize, f64, f64)> = windows.to_vec();
    sorted.sort_by_key(|&(_, _, slot_idx, _, _)| slot_idx);

    let mut row_right_edge: HashMap<usize, f64> = HashMap::new();
    let mut row_bottom_edge: HashMap<usize, f64> = HashMap::new();
    let mut placed = Vec::new();
    let mut overflow = Vec::new();

    for (pid, wid, slot_idx, actual_w, actual_h) in sorted {
        let Some(base) = compute_slot_rect(layout, slot_idx) else {
            overflow.push((pid, wid));
            continue;
        };
        let w = actual_w.max(layout.slot_w);
        let h = actual_h.max(layout.slot_h);
        let prev_row_bottom = if base.row > 0 {
            row_bottom_edge
                .get(&(base.row - 1))
                .map(|b| b + TILE_GAP)
                .unwrap_or(base.y)
        } else {
            base.y
        };
        let y = base.y.max(prev_row_bottom);
        let x = row_right_edge
            .get(&base.row)
            .map(|r| base.x.max(r + TILE_GAP))
            .unwrap_or(base.x);
        if x + w > max_x + 0.5 || y + h > max_y + 0.5 {
            overflow.push((pid, wid));
            continue;
        }
        row_right_edge.insert(base.row, x + w);
        let cur_bottom = row_bottom_edge.get(&base.row).copied().unwrap_or(0.0);
        row_bottom_edge.insert(base.row, cur_bottom.max(y + h));
        placed.push((
            pid,
            wid,
            slot_idx,
            StageSlotRect {
                x,
                y,
                w,
                h,
                row: base.row,
                col: base.col,
            },
        ));
    }
    (placed, overflow)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SameAppPlacementStrategy {
    AdjacentHorizontal,
    AdjacentVertical,
    AdjacentGrid,
    StackedSingleRect,
}

const SAME_APP_PLACEMENT_STRATEGY_TABLE: [SameAppPlacementStrategy; 4] = [
    SameAppPlacementStrategy::AdjacentHorizontal,
    SameAppPlacementStrategy::AdjacentVertical,
    SameAppPlacementStrategy::AdjacentGrid,
    SameAppPlacementStrategy::StackedSingleRect,
];

fn slot_rects_overlap(a: StageSlotRect, b: StageSlotRect) -> bool {
    a.x + 1.5 < b.x + b.w
        && a.x + a.w > b.x + 1.5
        && a.y + 1.5 < b.y + b.h
        && a.y + a.h > b.y + 1.5
}

fn try_build_same_app_strategy(
    strategy: SameAppPlacementStrategy,
    layout: DesktopStageLayout,
    windows: &[(i32, u32, Option<StageSlotRect>, f64, f64)],
    pref_x: f64,
    pref_y: f64,
) -> Option<Vec<(i32, u32, StageSlotRect)>> {
    let n = windows.len();
    if n == 0 {
        return Some(Vec::new());
    }
    let min_x = layout.main_x;
    let min_y = layout.main_y + TOP_MENU_MARGIN;
    let max_x = layout.main_x + layout.main_w;
    let max_y = layout.main_y + layout.main_h - BOTTOM_MARGIN;
    let usable_w = (max_x - min_x).max(240.0);
    let usable_h = (max_y - min_y).max(240.0);

    match strategy {
        SameAppPlacementStrategy::AdjacentHorizontal => {
            let total_w: f64 = windows.iter().map(|w| w.3).sum::<f64>()
                + TILE_GAP * ((n.saturating_sub(1)) as f64);
            let total_h: f64 = windows.iter().map(|w| w.4).fold(0.0_f64, f64::max);
            if total_w > usable_w + 0.5 || total_h > usable_h + 0.5 {
                return None;
            }
            let ax = pref_x.clamp(min_x, (max_x - total_w).max(min_x));
            let ay = pref_y.clamp(min_y, (max_y - total_h).max(min_y));
            let mut cx = ax;
            let mut out = Vec::with_capacity(n);
            for (col, &(pid, wid, _, w, h)) in windows.iter().enumerate() {
                out.push((
                    pid,
                    wid,
                    StageSlotRect {
                        x: cx,
                        y: ay,
                        w,
                        h,
                        row: 0,
                        col,
                    },
                ));
                cx += w + TILE_GAP;
            }
            Some(out)
        }
        SameAppPlacementStrategy::AdjacentVertical => {
            let total_w: f64 = windows.iter().map(|w| w.3).fold(0.0_f64, f64::max);
            let total_h: f64 = windows.iter().map(|w| w.4).sum::<f64>()
                + TILE_GAP * ((n.saturating_sub(1)) as f64);
            if total_w > usable_w + 0.5 || total_h > usable_h + 0.5 {
                return None;
            }
            let ax = pref_x.clamp(min_x, (max_x - total_w).max(min_x));
            let ay = pref_y.clamp(min_y, (max_y - total_h).max(min_y));
            let mut cy = ay;
            let mut out = Vec::with_capacity(n);
            for (row, &(pid, wid, _, w, h)) in windows.iter().enumerate() {
                out.push((
                    pid,
                    wid,
                    StageSlotRect {
                        x: ax,
                        y: cy,
                        w,
                        h,
                        row,
                        col: 0,
                    },
                ));
                cy += h + TILE_GAP;
            }
            Some(out)
        }
        SameAppPlacementStrategy::AdjacentGrid => {
            if n < 3 {
                return None;
            }
            let cols = 2usize;
            let rows = (n + cols - 1) / cols;
            let mut row_widths = vec![0.0_f64; rows];
            let mut row_heights = vec![0.0_f64; rows];
            for (idx, &(_, _, _, w, h)) in windows.iter().enumerate() {
                let r = idx / cols;
                let c = idx % cols;
                if c > 0 {
                    row_widths[r] += TILE_GAP;
                }
                row_widths[r] += w;
                row_heights[r] = row_heights[r].max(h);
            }
            let total_w = row_widths.iter().copied().fold(0.0_f64, f64::max);
            let total_h = row_heights.iter().sum::<f64>()
                + TILE_GAP * ((rows.saturating_sub(1)) as f64);
            if total_w > usable_w + 0.5 || total_h > usable_h + 0.5 {
                return None;
            }
            let ax = pref_x.clamp(min_x, (max_x - total_w).max(min_x));
            let ay = pref_y.clamp(min_y, (max_y - total_h).max(min_y));
            let mut out = Vec::with_capacity(n);
            let mut cy = ay;
            for r in 0..rows {
                let mut cx = ax;
                for c in 0..cols {
                    let idx = r * cols + c;
                    if idx >= n {
                        break;
                    }
                    let (pid, wid, _, w, h) = windows[idx];
                    out.push((
                        pid,
                        wid,
                        StageSlotRect {
                            x: cx,
                            y: cy,
                            w,
                            h,
                            row: r,
                            col: c,
                        },
                    ));
                    cx += w + TILE_GAP;
                }
                cy += row_heights[r] + TILE_GAP;
            }
            Some(out)
        }
        SameAppPlacementStrategy::StackedSingleRect => {
            let stack_w = windows
                .iter()
                .map(|w| w.3.min(usable_w))
                .fold(240.0_f64.min(usable_w), f64::max);
            let stack_h = windows
                .iter()
                .map(|w| w.4.min(usable_h))
                .fold(200.0_f64.min(usable_h), f64::max);
            let ax = pref_x.clamp(min_x, (max_x - stack_w).max(min_x));
            let ay = pref_y.clamp(min_y, (max_y - stack_h).max(min_y));
            let mut out = Vec::with_capacity(n);
            for &(pid, wid, _, w, h) in windows {
                out.push((
                    pid,
                    wid,
                    StageSlotRect {
                        x: ax,
                        y: ay,
                        w: w.min(usable_w),
                        h: h.min(usable_h),
                        row: 0,
                        col: 0,
                    },
                ));
            }
            Some(out)
        }
    }
}

/// Declarative same-application multi-window planner:
/// 1. Static idempotence: if all windows already have recorded static positions within usable
///    display bounds that are adjacent & non-overlapping (or already stacked at the same anchor
///    when non-overlap is impossible), returns `mutated = false` with zero layout churn.
/// 2. Evaluates `SAME_APP_PLACEMENT_STRATEGY_TABLE` in order (`AdjacentHorizontal` ->
///    `AdjacentVertical` -> `AdjacentGrid` -> `StackedSingleRect` maximum single bounding rect).
pub(crate) fn plan_same_app_multi_window_rects(
    layout: DesktopStageLayout,
    windows: &[(i32, u32, Option<StageSlotRect>, f64, f64)],
) -> (SameAppPlacementStrategy, Vec<(i32, u32, StageSlotRect)>, bool) {
    if windows.is_empty() {
        return (SameAppPlacementStrategy::AdjacentHorizontal, Vec::new(), false);
    }
    let min_x = layout.main_x;
    let min_y = layout.main_y + TOP_MENU_MARGIN;
    let max_x = layout.main_x + layout.main_w;
    let max_y = layout.main_y + layout.main_h - BOTTOM_MARGIN;
    let (pref_x, pref_y) = windows[0]
        .2
        .map(|r| (r.x, r.y))
        .unwrap_or((min_x, min_y));

    let all_have_valid_prev = windows.iter().all(|&(_, _, prev_opt, w, h)| {
        prev_opt.is_some_and(|prev| {
            (prev.w - w).abs() <= 4.0
                && (prev.h - h).abs() <= 4.0
                && prev.x >= min_x - 1.5
                && prev.y >= min_y - 1.5
                && prev.x + prev.w <= max_x + 1.5
                && prev.y + prev.h <= max_y + 1.5
        })
    });

    let any_non_overlap_possible = [
        SameAppPlacementStrategy::AdjacentHorizontal,
        SameAppPlacementStrategy::AdjacentVertical,
        SameAppPlacementStrategy::AdjacentGrid,
    ]
    .into_iter()
    .any(|st| try_build_same_app_strategy(st, layout, windows, pref_x, pref_y).is_some());

    if all_have_valid_prev {
        let existing: Vec<(i32, u32, StageSlotRect)> = windows
            .iter()
            .filter_map(|&(p, w, prev, _, _)| prev.map(|r| (p, w, r)))
            .collect();
        let mut has_overlap = false;
        for i in 0..existing.len() {
            for j in (i + 1)..existing.len() {
                if slot_rects_overlap(existing[i].2, existing[j].2) {
                    has_overlap = true;
                    break;
                }
            }
        }
        if !has_overlap {
            let ux0 = existing.iter().map(|e| e.2.x).fold(f64::INFINITY, f64::min);
            let uy0 = existing.iter().map(|e| e.2.y).fold(f64::INFINITY, f64::min);
            let ux1 = existing.iter().map(|e| e.2.x + e.2.w).fold(f64::NEG_INFINITY, f64::max);
            let uy1 = existing.iter().map(|e| e.2.y + e.2.h).fold(f64::NEG_INFINITY, f64::max);
            let sum_w: f64 = existing.iter().map(|e| e.2.w).sum();
            let sum_h: f64 = existing.iter().map(|e| e.2.h).sum();
            let max_adj_span_w = sum_w + (existing.len() as f64) * TILE_GAP + 48.0;
            let max_adj_span_h = sum_h + (existing.len() as f64) * TILE_GAP + 48.0;
            if (ux1 - ux0) <= max_adj_span_w && (uy1 - uy0) <= max_adj_span_h {
                return (SameAppPlacementStrategy::AdjacentHorizontal, existing, false);
            }
        } else if !any_non_overlap_possible {
            let base = existing[0].2;
            let all_stacked_at_anchor = existing
                .iter()
                .all(|e| (e.2.x - base.x).abs() <= 4.0 && (e.2.y - base.y).abs() <= 4.0);
            if all_stacked_at_anchor {
                return (SameAppPlacementStrategy::StackedSingleRect, existing, false);
            }
        }
    }

    for strategy in SAME_APP_PLACEMENT_STRATEGY_TABLE {
        if let Some(planned) = try_build_same_app_strategy(strategy, layout, windows, pref_x, pref_y) {
            let mutated = planned.iter().zip(windows.iter()).any(|(&(_, _, next), &(_, _, prev_opt, _, _))| {
                match prev_opt {
                    Some(prev) => {
                        (prev.x - next.x).abs() > 2.0
                            || (prev.y - next.y).abs() > 2.0
                            || (prev.w - next.w).abs() > 2.0
                            || (prev.h - next.h).abs() > 2.0
                    }
                    None => true,
                }
            });
            return (strategy, planned, mutated);
        }
    }
    (SameAppPlacementStrategy::StackedSingleRect, Vec::new(), false)
}

/// Single global daemon-side owner for APP window coordinates, sizes, usage priority,
/// capacity-bounded row-major placement, LRU eviction, one-click relayout, and
/// continuous bounds monitoring.
///
/// Clients NEVER own or fight over window coordinates — they only consume daemon
/// stage snapshots and send high-level intents (`relayout`, `font-scale`, `select`).
pub(crate) struct DesktopStageManager {
    config: StageFontTierConfig,
    layout: Option<DesktopStageLayout>,
    app_registry: HashMap<(i32, u32), GlobalAppWindowEntry>,
    /// Historical position table (exact window instance `(pid, wid) -> fixed slot`).
    slot_history: HashMap<(i32, u32), usize>,
    /// Historical position table (stable target/app identity -> fixed slot across restarts).
    app_slot_history: HashMap<String, usize>,
    persist_history: bool,
    minimized_windows: HashSet<(i32, u32)>,
    usage_clock: u64,
}

impl DesktopStageManager {
    fn slot_history_path() -> Option<std::path::PathBuf> {
        let home = std::env::var_os("HOME")?;
        Some(std::path::PathBuf::from(home).join(".zterm").join("stage-slot-history.json"))
    }

    fn load_slot_history() -> (HashMap<(i32, u32), usize>, HashMap<String, usize>) {
        let Some(path) = Self::slot_history_path() else {
            return (HashMap::new(), HashMap::new());
        };
        let Ok(raw) = std::fs::read_to_string(path) else {
            return (HashMap::new(), HashMap::new());
        };
        let Ok(map) = serde_json::from_str::<HashMap<String, usize>>(&raw) else {
            return (HashMap::new(), HashMap::new());
        };
        let mut win_out = HashMap::new();
        let mut app_out = HashMap::new();
        for (k, slot) in map {
            if let Some(app_key) = k.strip_prefix("app:") {
                // Skip legacy volatile `app-window:<pid>:<wid>` keys; keep stable app names (e.g. "Antigravity").
                if !app_key.is_empty() && !app_key.starts_with("app-window:") {
                    app_out.insert(app_key.to_string(), slot);
                }
            } else if let Some((pid_s, wid_s)) = k.split_once(':') {
                if let (Ok(pid), Ok(wid)) = (pid_s.parse::<i32>(), wid_s.parse::<u32>()) {
                    win_out.insert((pid, wid), slot);
                }
            }
        }
        (win_out, app_out)
    }

    fn save_slot_history(&self) {
        if !self.persist_history {
            return;
        }
        let Some(path) = Self::slot_history_path() else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let mut map: HashMap<String, usize> = self
            .slot_history
            .iter()
            .map(|(&(pid, wid), &slot)| (format!("{pid}:{wid}"), slot))
            .collect();
        for (app_key, &slot) in &self.app_slot_history {
            map.insert(format!("app:{app_key}"), slot);
        }
        if let Ok(json) = serde_json::to_string_pretty(&map) {
            let _ = std::fs::write(path, json);
        }
    }

    fn resolve_app_name(window_id: u32) -> String {
        #[cfg(target_os = "macos")]
        {
            zterm_input::get_window_owner_name(window_id).unwrap_or_default()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = window_id;
            String::new()
        }
    }

    fn lookup_historical_slot(&self, pid: i32, wid: u32, app_name: Option<&str>) -> Option<usize> {
        let resolved_name = app_name
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| {
                self.app_registry
                    .get(&(pid, wid))
                    .map(|e| e.app_name.clone())
                    .filter(|s| !s.is_empty())
            });
        self.slot_history
            .get(&(pid, wid))
            .copied()
            .or_else(|| {
                resolved_name
                    .as_deref()
                    .and_then(|name| self.app_slot_history.get(name).copied())
            })
    }

    fn remember_slot(&mut self, key: (i32, u32), slot: usize) {
        let app_name = self
            .app_registry
            .get(&key)
            .map(|e| e.app_name.clone())
            .filter(|s| !s.is_empty());
        self.remember_slot_with_target(key, app_name.as_deref(), slot);
    }

    fn remember_slot_with_target(&mut self, key: (i32, u32), app_name: Option<&str>, slot: usize) {
        let mut changed = self.slot_history.insert(key, slot) != Some(slot);
        if let Some(name) = app_name {
            if !name.is_empty()
                && !name.starts_with("app-window:")
                && self.app_slot_history.insert(name.to_string(), slot) != Some(slot)
            {
                changed = true;
            }
        }
        if changed {
            self.save_slot_history();
        }
    }

    pub(crate) fn new() -> Self {
        let (slot_history, app_slot_history) = Self::load_slot_history();
        Self {
            config: StageFontTierConfig::load_persisted(),
            layout: None,
            app_registry: HashMap::new(),
            slot_history,
            app_slot_history,
            persist_history: true,
            minimized_windows: HashSet::new(),
            usage_clock: 0,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_layout(layout: DesktopStageLayout, config: StageFontTierConfig) -> Self {
        Self {
            config: config.normalized(),
            layout: Some(layout),
            app_registry: HashMap::new(),
            slot_history: HashMap::new(),
            app_slot_history: HashMap::new(),
            persist_history: false,
            minimized_windows: HashSet::new(),
            usage_clock: 0,
        }
    }

    pub(crate) fn is_enabled() -> bool {
        if !cfg!(any(target_os = "macos", target_os = "windows")) {
            return false;
        }
        std::env::var("ZTERM_DESKTOP_STAGE")
            .ok()
            .as_deref()
            != Some("0")
    }

    pub(crate) fn current_layout(&self) -> Option<DesktopStageLayout> {
        self.layout
    }

    pub(crate) fn font_tier_config(&self) -> &StageFontTierConfig {
        &self.config
    }

    pub(crate) fn staged_window_count(&self) -> usize {
        self.app_registry
            .values()
            .filter(|e| e.slot_index.is_some())
            .count()
    }

    fn next_usage_seq(&mut self) -> u64 {
        self.usage_clock = self.usage_clock.saturating_add(1);
        self.usage_clock
    }

    /// Initializes or refreshes the stage layout from the host main physical display
    /// and the daemon's active font-tier dimensions.
    pub(crate) fn ensure_stage(&mut self) -> Option<DesktopStageLayout> {
        let (mx, my, mw, mh) = zterm_input::main_display_bounds()?;
        let dims = self.config.active_dimensions();
        let desired = compute_stage_layout(mx, my, mw, mh, dims.width, dims.height);
        if let Some(existing) = self.layout {
            if (existing.main_w - desired.main_w).abs() <= 2.0
                && (existing.main_h - desired.main_h).abs() <= 2.0
                && (existing.slot_w - desired.slot_w).abs() <= 2.0
                && (existing.slot_h - desired.slot_h).abs() <= 2.0
            {
                return Some(existing);
            }
        }
        tracing::info!(
            main_x = desired.main_x,
            main_y = desired.main_y,
            main_w = desired.main_w,
            main_h = desired.main_h,
            slot_w = desired.slot_w,
            slot_h = desired.slot_h,
            cols_per_row = desired.cols_per_row,
            rows = desired.rows,
            max_capacity = desired.max_capacity(),
            active_tier = self.config.active_tier.wire_name(),
            "initialized daemon-owned 10:12 desktop stage"
        );
        self.layout = Some(desired);
        Some(desired)
    }

    /// Updates the daemon-synced font tier & optional custom pixel dimensions,
    /// persists to `~/.zterm/stage-layout-config.json`, recomputes the layout,
    /// and re-applies bounds to all staged windows (returning changed `(pid, wid, x, y, w, h)`).
    pub(crate) fn update_font_tier_config(
        &mut self,
        tier: Option<StageFontTier>,
        xlarge: Option<StageTierDimensions>,
        large: Option<StageTierDimensions>,
        standard: Option<StageTierDimensions>,
    ) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        let mut next = self.config.clone();
        if let Some(t) = tier {
            next.active_tier = t;
        }
        if let Some(d) = xlarge {
            next.xlarge = d;
        }
        if let Some(d) = large {
            next.large = d;
        }
        if let Some(d) = standard {
            next.standard = d;
        }
        self.config = next.normalized();
        self.config.save_persisted();
        self.layout = None;
        if self.ensure_stage().is_none() {
            return Vec::new();
        }
        self.relayout_by_priority()
    }

    fn occupied_slot_set(&self) -> HashSet<usize> {
        self.app_registry
            .values()
            .filter_map(|e| e.slot_index)
            .collect()
    }

    fn apply_bounds_os(pid: i32, window_id: u32, rect: StageSlotRect) {
        #[cfg(target_os = "macos")]
        let _ = zterm_input::set_window_bounds_for_window(pid, window_id, rect.x, rect.y, rect.w, rect.h);
        #[cfg(not(target_os = "macos"))]
        let _ = zterm_input::set_window_bounds(pid, rect.x, rect.y, rect.w, rect.h);
    }

    fn apply_bounds_os_if_needed(pid: i32, window_id: u32, rect: StageSlotRect) -> bool {
        if let Some((ax, ay, aw, ah)) = zterm_input::get_window_bounds(window_id) {
            if (ax - rect.x).abs() <= 4.0
                && (ay - rect.y).abs() <= 4.0
                && (aw - rect.w).abs() <= 4.0
                && (ah - rect.h).abs() <= 4.0
            {
                return false;
            }
        }
        Self::apply_bounds_os(pid, window_id, rect);
        true
    }

    /// Registers `(pid, window_id)` if unknown without laying it out yet.
    fn register_window_if_missing(
        &mut self,
        pid: i32,
        window_id: u32,
        fallback_bounds: (f64, f64, f64, f64),
    ) {
        let key = (pid, window_id);
        if self.app_registry.contains_key(&key) {
            return;
        }
        let (x, y, w, h) = zterm_input::get_window_bounds(window_id).unwrap_or(fallback_bounds);
        let app_name = Self::resolve_app_name(window_id);
        self.app_registry.insert(
            key,
            GlobalAppWindowEntry {
                pid,
                window_id,
                app_name,
                current_x: x,
                current_y: y,
                current_w: w,
                current_h: h,
                slot_index: None,
                last_used_seq: 0,
            },
        );
    }

    /// Pure slot-assignment operator (separated for deterministic unit testing):
    /// - Marks `(pid, window_id)` as most recently used.
    /// - If already staged in a valid slot `< max_capacity`, keeps its recorded static geometry!
    /// - If unstaged: takes lowest free slot (row-major), OR if desktop is full,
    ///   evicts the least-recently-used staged app and takes its fixed slot!
    pub(crate) fn assign_or_evict_slot_in_memory(
        &mut self,
        pid: i32,
        window_id: u32,
        protected: &HashSet<(i32, u32)>,
    ) -> Option<(usize, StageSlotRect, Option<(i32, u32)>)> {
        let layout = self.layout?;
        let max_cap = layout.max_capacity();
        let key = (pid, window_id);
        let seq = self.next_usage_seq();

        if !self.app_registry.contains_key(&key) {
            let app_name = Self::resolve_app_name(window_id);
            self.app_registry.insert(
                key,
                GlobalAppWindowEntry {
                    pid,
                    window_id,
                    app_name,
                    current_x: layout.main_x,
                    current_y: layout.main_y + TOP_MENU_MARGIN,
                    current_w: layout.slot_w,
                    current_h: layout.slot_h,
                    slot_index: None,
                    last_used_seq: seq,
                },
            );
        }

        if let Some(entry) = self.app_registry.get_mut(&key) {
            entry.last_used_seq = seq;
            if let Some(existing_slot) = entry.slot_index {
                if let Some(grid_rect) = compute_slot_rect(layout, existing_slot) {
                    // Preserve recorded static geometry (settled OS min-size, adjacent/stacked
                    // multi-window rect, or user manual adjustment) instead of resetting!
                    let static_rect = if entry.current_w >= 200.0 && entry.current_h >= 160.0 {
                        StageSlotRect {
                            x: entry.current_x,
                            y: entry.current_y,
                            w: entry.current_w,
                            h: entry.current_h,
                            row: grid_rect.row,
                            col: grid_rect.col,
                        }
                    } else {
                        entry.current_x = grid_rect.x;
                        entry.current_y = grid_rect.y;
                        entry.current_w = grid_rect.w;
                        entry.current_h = grid_rect.h;
                        grid_rect
                    };
                    return Some((existing_slot, static_rect, None));
                }
                entry.slot_index = None;
            }
        }

        // Historical position table first (exact `(pid, wid)` OR stable `app_name`):
        // if this window/app has a remembered fixed slot that is still within capacity
        // and currently free, restore it to its exact home slot instead of slot 0 or last slot.
        if let Some(hist_slot) = self.lookup_historical_slot(pid, window_id, None) {
            if hist_slot < max_cap && !self.occupied_slot_set().contains(&hist_slot) {
                let rect = compute_slot_rect(layout, hist_slot)?;
                if let Some(entry) = self.app_registry.get_mut(&key) {
                    entry.slot_index = Some(hist_slot);
                    entry.current_x = rect.x;
                    entry.current_y = rect.y;
                    entry.current_w = rect.w;
                    entry.current_h = rect.h;
                }
                self.remember_slot(key, hist_slot);
                return Some((hist_slot, rect, None));
            }
        }

        // Delegate pure slot assignment & LRU eviction to crate::stage_fsm::StageMemory.
        let mut fsm = crate::stage_fsm::StageMemory::new(max_cap);
        fsm.seq_counter = self.usage_clock;
        for (&k, entry) in &self.app_registry {
            fsm.last_used_seq.insert(k, entry.last_used_seq);
            let st = match entry.slot_index {
                Some(idx) if idx < max_cap => crate::stage_fsm::StageWindowState::Staged(idx),
                _ => crate::stage_fsm::StageWindowState::OverflowMinimized,
            };
            fsm.slots.insert(k, st);
        }
        let mut protected_with_self = protected.clone();
        protected_with_self.insert(key);
        let plan = fsm
            .assign_or_evict(key, &protected_with_self)
            .or_else(|_| fsm.assign_or_evict(key, &HashSet::from([key])))
            .ok()?;
        let assigned_slot = plan.assigned_slot;
        let evicted_key = plan.evicted_to_minimize;
        if let Some(victim_key) = evicted_key {
            if let Some(victim) = self.app_registry.get_mut(&victim_key) {
                victim.slot_index = None;
            }
        }

        let rect = compute_slot_rect(layout, assigned_slot)?;
        if let Some(entry) = self.app_registry.get_mut(&key) {
            entry.slot_index = Some(assigned_slot);
            entry.current_x = rect.x;
            entry.current_y = rect.y;
            entry.current_w = rect.w;
            entry.current_h = rect.h;
        }
        self.remember_slot(key, assigned_slot);
        Some((assigned_slot, rect, evicted_key))
    }

    /// Stages (via fixed slot or LRU eviction) and focuses a single APP window.
    /// Preserves static geometry if the window was already staged.
    pub(crate) fn stage_and_focus_window(
        &mut self,
        pid: i32,
        window_id: u32,
    ) -> Option<StageSlotRect> {
        let layout = self.layout?;
        if pid <= 0 || window_id == 0 {
            return None;
        }
        self.register_window_if_missing(
            pid,
            window_id,
            (layout.main_x + 100.0, layout.main_y + 100.0, layout.slot_w, layout.slot_h),
        );
        let was_already_staged = self
            .app_registry
            .get(&(pid, window_id))
            .and_then(|e| e.slot_index)
            .is_some();
        let protected = HashSet::from([(pid, window_id)]);
        let (_slot_idx, mut rect, evicted) =
            self.assign_or_evict_slot_in_memory(pid, window_id, &protected)?;
        if let Some((ev_pid, ev_wid)) = evicted {
            if self.minimized_windows.insert((ev_pid, ev_wid)) {
                #[cfg(target_os = "macos")]
                let _ = zterm_input::set_window_minimized(ev_pid, ev_wid, true);
            }
        }
        if self.minimized_windows.remove(&(pid, window_id)) {
            #[cfg(target_os = "macos")]
            let _ = zterm_input::set_window_minimized(pid, window_id, false);
        }
        if was_already_staged {
            if let Some((ax, ay, aw, ah)) = zterm_input::get_window_bounds(window_id) {
                if aw >= 200.0 && ah >= 160.0 {
                    rect.x = ax;
                    rect.y = ay;
                    rect.w = aw;
                    rect.h = ah;
                    if let Some(entry) = self.app_registry.get_mut(&(pid, window_id)) {
                        entry.current_x = ax;
                        entry.current_y = ay;
                        entry.current_w = aw;
                        entry.current_h = ah;
                    }
                }
            }
        } else {
            let _ = Self::apply_bounds_os_if_needed(pid, window_id, rect);
        }
        let _ = zterm_input::focus_specific_window(pid, window_id);
        Some(rect)
    }

    /// One-click Relayout (`relayout_by_priority`):
    /// Delegates to `relayout_by_priority_with_pinned` with no pinned windows.
    pub(crate) fn relayout_by_priority(&mut self) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        self.relayout_by_priority_with_pinned(&HashSet::new())
    }



    /// Priority relayout with streaming-window pinning & same-application contiguous grouping:
    /// - Any window in `pinned_streaming` stays locked at its current fixed slot (untouched).
    /// - Non-streaming windows preserve historical slots and group same-PID windows contiguously.
    pub(crate) fn relayout_by_priority_with_pinned(
        &mut self,
        pinned_streaming: &HashSet<(i32, u32)>,
    ) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        let Some(layout) = self.layout else {
            return Vec::new();
        };
        #[cfg(target_os = "macos")]
        let visible = zterm_input::list_visible_app_windows();
        #[cfg(not(target_os = "macos"))]
        let visible: Vec<(i32, u32)> = self.app_registry.keys().copied().collect();

        let visible_set: HashSet<(i32, u32)> = visible.iter().copied().collect();
        if !visible.is_empty() {
            // Prune closed windows from registry while keeping any minimized or streaming windows
            self.app_registry.retain(|k, _| {
                visible_set.contains(k)
                    || self.minimized_windows.contains(k)
                    || pinned_streaming.contains(k)
            });
            for &(pid, wid) in &visible {
                self.register_window_if_missing(
                    pid,
                    wid,
                    (layout.main_x + 100.0, layout.main_y + 100.0, layout.slot_w, layout.slot_h),
                );
            }
        }

        let ordered = self.relayout_registry_in_memory_with_pinned(pinned_streaming);

        // 1. Minimize overflow (unstaged) non-streaming windows so they never overlap the grid.
        let overflow_keys: Vec<(i32, u32)> = self
            .app_registry
            .iter()
            .filter_map(|(&k, e)| {
                if e.slot_index.is_none() && !pinned_streaming.contains(&k) {
                    Some(k)
                } else {
                    None
                }
            })
            .collect();
        for (pid, wid) in overflow_keys {
            if self.minimized_windows.insert((pid, wid)) {
                #[cfg(target_os = "macos")]
                let _ = zterm_input::set_window_minimized(pid, wid, true);
            }
        }

        // 2. Unminimize + apply uniform slot bounds ONLY to non-streaming staged windows.
        for &(pid, wid, rect) in &ordered {
            if pinned_streaming.contains(&(pid, wid)) {
                continue;
            }
            if self.minimized_windows.remove(&(pid, wid)) {
                #[cfg(target_os = "macos")]
                let _ = zterm_input::set_window_minimized(pid, wid, false);
            }
            Self::apply_bounds_os(pid, wid, rect);
        }

        // 3. Readback verification + zero-overlap pass:
        //    Wait briefly for macOS WindowServer / AX to settle, retry any window whose
        //    actual size drifted from uniform slot size, then pack using actual OS-enforced
        //    sizes so even apps with hard minimum widths/heights NEVER overlap neighbors.
        #[cfg(target_os = "macos")]
        let verified_sizes: Vec<(i32, u32, f64, f64)> = {
            std::thread::sleep(std::time::Duration::from_millis(40));
            let mut sizes = Vec::with_capacity(ordered.len());
            for &(pid, wid, rect) in &ordered {
                let mut actual = zterm_input::get_window_bounds(wid)
                    .map(|(_, _, aw, ah)| (aw, ah))
                    .unwrap_or((rect.w, rect.h));
                if (actual.0 - rect.w).abs() > 2.0 || (actual.1 - rect.h).abs() > 2.0 {
                    Self::apply_bounds_os(pid, wid, rect);
                    if let Some((_, _, aw, ah)) = zterm_input::get_window_bounds(wid) {
                        actual = (aw, ah);
                    }
                }
                sizes.push((pid, wid, actual.0, actual.1));
            }
            sizes
        };
        #[cfg(not(target_os = "macos"))]
        let verified_sizes: Vec<(i32, u32, f64, f64)> = ordered
            .iter()
            .map(|&(pid, wid, rect)| (pid, wid, rect.w, rect.h))
            .collect();

        let verified_with_slots: Vec<(i32, u32, usize, f64, f64)> = verified_sizes
            .into_iter()
            .filter_map(|(pid, wid, aw, ah)| {
                let slot_idx = self
                    .app_registry
                    .get(&(pid, wid))
                    .and_then(|e| e.slot_index)?;
                Some((pid, wid, slot_idx, aw, ah))
            })
            .collect();

        let (packed, extra_overflow) = pack_fixed_slots_non_overlapping(layout, &verified_with_slots);
        for (pid, wid) in extra_overflow {
            if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                entry.slot_index = None;
            }
            if self.minimized_windows.insert((pid, wid)) {
                #[cfg(target_os = "macos")]
                let _ = zterm_input::set_window_minimized(pid, wid, true);
            }
        }

        let mut changed = Vec::new();
        for (pid, wid, slot_idx, rect) in packed {
            if pinned_streaming.contains(&(pid, wid)) {
                continue;
            }
            // Only re-apply if the packed non-overlapping coordinates differ from initial slot.
            let initial_rect = ordered
                .iter()
                .find(|&&(opid, owid, _)| opid == pid && owid == wid)
                .map(|&(_, _, r)| r);
            let shifted = initial_rect
                .map(|ir| (ir.x - rect.x).abs() > 1.0 || (ir.y - rect.y).abs() > 1.0)
                .unwrap_or(true);
            if shifted {
                Self::apply_bounds_os(pid, wid, rect);
            }
            if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                entry.slot_index = Some(slot_idx);
                entry.current_x = rect.x;
                entry.current_y = rect.y;
                entry.current_w = rect.w;
                entry.current_h = rect.h;
            }
            self.remember_slot((pid, wid), slot_idx);
            changed.push((pid, wid, rect.x, rect.y, rect.w, rect.h));
        }
        tracing::info!(
            staged = changed.len(),
            total_open = self.app_registry.len(),
            max_capacity = layout.max_capacity(),
            rows = layout.rows,
            cols_per_row = layout.cols_per_row,
            slot_w = layout.slot_w,
            slot_h = layout.slot_h,
            "one-click priority relayout completed"
        );
        changed
    }

    /// Pure in-memory priority relayout with historical slot memory:
    /// 1. Selects the top `max_capacity` open windows by `last_used_seq` desc (overflow stays `None`).
    /// 2. Pass 1: Keeps each selected window in its current or remembered historical slot
    ///    (`slot_history`) whenever that slot `< max_capacity` and unclaimed, preventing
    ///    windows from shuffling positions on every relayout.
    /// 3. Pass 2: Assigns remaining windows (new or conflicting) to free slots row-major.
    /// 4. Returns placed windows ordered by slot index ascending.
    pub(crate) fn relayout_registry_in_memory(&mut self) -> Vec<(i32, u32, StageSlotRect)> {
        self.relayout_registry_in_memory_with_pinned(&HashSet::new())
    }

    /// Pure in-memory priority relayout with:
    /// 0. Pass 0: Pinned streaming windows keep their exact current slot (never moved!).
    /// 1. Pass 1: Non-streaming windows group by `pid` (same application placed contiguously)
    ///    while preserving each window's remembered historical slot whenever free.
    /// 2. Pass 2: Remaining windows fill first free slot row-major.
    pub(crate) fn relayout_registry_in_memory_with_pinned(
        &mut self,
        pinned_streaming: &HashSet<(i32, u32)>,
    ) -> Vec<(i32, u32, StageSlotRect)> {
        let Some(layout) = self.layout else {
            return Vec::new();
        };
        let max_cap = layout.max_capacity();
        let mut keys: Vec<(i32, u32, u64, bool)> = self
            .app_registry
            .iter()
            .map(|(&k, e)| (k.0, k.1, e.last_used_seq, pinned_streaming.contains(&k)))
            .collect();
        // Pinned streaming windows always stay selected first; then higher last_used_seq.
        keys.sort_by(|a, b| {
            b.3.cmp(&a.3)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
                .then_with(|| a.1.cmp(&b.1))
        });

        let mut selected: Vec<(i32, u32)> = Vec::new();
        for (rank, (pid, wid, _, is_pinned)) in keys.into_iter().enumerate() {
            if is_pinned || rank < max_cap {
                selected.push((pid, wid));
            } else if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                // Overflow: unstaged, but preserve `slot_history` so it returns home later if free
                entry.slot_index = None;
            }
        }

        let mut occupied_slots: HashSet<usize> = HashSet::new();
        let mut assigned_by_key: HashMap<(i32, u32), usize> = HashMap::new();

        // Pass 0: Lock all currently streaming windows at their exact fixed slot.
        for &(pid, wid) in &selected {
            if !pinned_streaming.contains(&(pid, wid)) {
                continue;
            }
            let fixed = self
                .app_registry
                .get(&(pid, wid))
                .and_then(|e| e.slot_index)
                .or_else(|| self.lookup_historical_slot(pid, wid, None));
            if let Some(slot) = fixed.filter(|&s| s < max_cap && !occupied_slots.contains(&s)) {
                occupied_slots.insert(slot);
                assigned_by_key.insert((pid, wid), slot);
            }
        }

        // Group remaining non-streaming selected windows by application `pid` (preserving priority order).
        let mut pid_order: Vec<i32> = Vec::new();
        let mut by_pid: HashMap<i32, Vec<(i32, u32)>> = HashMap::new();
        for &(pid, wid) in &selected {
            if assigned_by_key.contains_key(&(pid, wid)) {
                continue;
            }
            if !by_pid.contains_key(&pid) {
                pid_order.push(pid);
            }
            by_pid.entry(pid).or_default().push((pid, wid));
        }

        let mut unplaced: Vec<(i32, u32)> = Vec::new();

        // Pass 1: Place each app group — single windows restore historical slot;
        // multi-window same-application groups are placed contiguously!
        for pid in pid_order {
            let group = by_pid.remove(&pid).unwrap_or_default();
            if group.is_empty() {
                continue;
            }
            // Check if a sibling window of this same `pid` is already pinned in a slot.
            let pinned_sibling_slot: Option<usize> = assigned_by_key
                .iter()
                .filter(|(&(p, _), _)| p == pid)
                .map(|(_, &s)| s)
                .min();

            if group.len() == 1 && pinned_sibling_slot.is_none() {
                let (p, wid) = group[0];
                let preferred = self
                    .app_registry
                    .get(&(p, wid))
                    .and_then(|e| e.slot_index)
                    .or_else(|| self.lookup_historical_slot(p, wid, None));
                if let Some(slot) = preferred.filter(|&s| s < max_cap && !occupied_slots.contains(&s)) {
                    occupied_slots.insert(slot);
                    assigned_by_key.insert((p, wid), slot);
                } else {
                    unplaced.push((p, wid));
                }
                continue;
            }

            // Same-app multi-window (or new sibling of a pinned streaming window):
            // 1a) If every window already has a distinct free historical slot AND they are contiguous, keep them!
            let hist_slots: Vec<Option<usize>> = group
                .iter()
                .map(|&(p, w)| {
                    self.app_registry
                        .get(&(p, w))
                        .and_then(|e| e.slot_index)
                        .or_else(|| self.lookup_historical_slot(p, w, None))
                })
                .collect();
            let all_hist_valid_and_contiguous = if pinned_sibling_slot.is_none()
                && hist_slots.iter().all(|s| s.map(|idx| idx < max_cap && !occupied_slots.contains(&idx)).unwrap_or(false))
            {
                let mut sorted_s: Vec<usize> = hist_slots.iter().filter_map(|&s| s).collect();
                sorted_s.sort_unstable();
                sorted_s.dedup();
                sorted_s.len() == group.len()
                    && sorted_s.windows(2).all(|w| w[1] == w[0] + 1)
            } else {
                false
            };
            if all_hist_valid_and_contiguous {
                for ((p, w), slot_opt) in group.into_iter().zip(hist_slots.into_iter()) {
                    if let Some(s) = slot_opt {
                        occupied_slots.insert(s);
                        assigned_by_key.insert((p, w), s);
                    }
                }
                continue;
            }

            // 1b) Find a contiguous free block of length `group.len()`, preferring immediately
            //     adjacent to `pinned_sibling_slot` or the group's earliest historical slot.
            let desired_anchor = pinned_sibling_slot
                .map(|s| s + 1)
                .or_else(|| hist_slots.iter().filter_map(|&s| s).min())
                .unwrap_or(0);
            let need = group.len();
            let mut best_start: Option<usize> = None;
            let mut best_dist = usize::MAX;
            if need <= max_cap {
                for start in 0..=(max_cap - need) {
                    if (start..(start + need)).all(|s| !occupied_slots.contains(&s)) {
                        let dist = start.abs_diff(desired_anchor);
                        if dist < best_dist {
                            best_dist = dist;
                            best_start = Some(start);
                        }
                    }
                }
            }
            if let Some(start) = best_start {
                for (offset, (p, w)) in group.into_iter().enumerate() {
                    let s = start + offset;
                    occupied_slots.insert(s);
                    assigned_by_key.insert((p, w), s);
                }
            } else {
                // Not enough contiguous free slots: keep any individual free historical slot or defer to Pass 2
                for (p, w) in group {
                    let preferred = self
                        .app_registry
                        .get(&(p, w))
                        .and_then(|e| e.slot_index)
                        .or_else(|| self.lookup_historical_slot(p, w, None));
                    if let Some(slot) = preferred.filter(|&s| s < max_cap && !occupied_slots.contains(&s)) {
                        occupied_slots.insert(slot);
                        assigned_by_key.insert((p, w), slot);
                    } else {
                        unplaced.push((p, w));
                    }
                }
            }
        }

        // Pass 2: assign remaining windows to first free slot row-major
        for (pid, wid) in unplaced {
            if let Some(free_slot) = (0..max_cap).find(|s| !occupied_slots.contains(s)) {
                occupied_slots.insert(free_slot);
                assigned_by_key.insert((pid, wid), free_slot);
            }
        }

        let mut placed_with_slot: Vec<(usize, i32, u32, StageSlotRect)> = Vec::new();
        let mut history_changed = false;
        for (pid, wid) in selected {
            let Some(&slot) = assigned_by_key.get(&(pid, wid)) else {
                continue;
            };
            let Some(rect) = compute_slot_rect(layout, slot) else {
                continue;
            };
            if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                entry.slot_index = Some(slot);
                entry.current_x = rect.x;
                entry.current_y = rect.y;
                entry.current_w = rect.w;
                entry.current_h = rect.h;
            }
            if self.slot_history.insert((pid, wid), slot) != Some(slot) {
                history_changed = true;
            }
            placed_with_slot.push((slot, pid, wid, rect));
        }
        if history_changed {
            self.save_slot_history();
        }
        placed_with_slot.sort_by_key(|&(slot, _, _, _)| slot);
        placed_with_slot
            .into_iter()
            .map(|(_, pid, wid, rect)| (pid, wid, rect))
            .collect()
    }



    /// Continuous monitor operator: polls real OS bounds for every staged window and
    /// updates `app_registry` whenever position or size changes (> 1px).
    /// Returns changed `(pid, window_id, x, y, w, h)` so active encoders update `sourceRect`.
    pub(crate) fn poll_and_sync_bounds(&mut self) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        let staged_keys: Vec<(i32, u32)> = self
            .app_registry
            .iter()
            .filter_map(|(&k, e)| e.slot_index.map(|_| k))
            .collect();
        let mut updates = Vec::new();
        for (pid, wid) in staged_keys {
            if let Some((ax, ay, aw, ah)) = zterm_input::get_window_bounds(wid) {
                if aw < 120.0 || ah < 120.0 {
                    continue;
                }
                if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                    let changed = (entry.current_x - ax).abs() > 1.5
                        || (entry.current_y - ay).abs() > 1.5
                        || (entry.current_w - aw).abs() > 1.5
                        || (entry.current_h - ah).abs() > 1.5;
                    if changed {
                        entry.current_x = ax;
                        entry.current_y = ay;
                        entry.current_w = aw;
                        entry.current_h = ah;
                        updates.push((pid, wid, ax, ay, aw, ah));
                    }
                }
            }
        }
        updates
    }

    /// Pure in-memory planner for minimizing/unminimizing unrelated windows so OS AX
    /// calls run AFTER releasing the `DesktopStageManager` lock.
    pub(crate) fn plan_sync_minimized_noise(
        &mut self,
        keep_visible: &[(i32, u32)],
    ) -> Vec<(i32, u32, bool)> {
        let mut ops = Vec::new();
        if keep_visible.is_empty() {
            for (pid, wid) in self.minimized_windows.drain() {
                ops.push((pid, wid, false));
            }
            return ops;
        }
        let keep_set: HashSet<(i32, u32)> = keep_visible.iter().copied().collect();
        for &(pid, wid) in &keep_set {
            if self.minimized_windows.remove(&(pid, wid)) {
                ops.push((pid, wid, false));
            }
        }
        let staged_keys: Vec<(i32, u32)> = self
            .app_registry
            .iter()
            .filter_map(|(&k, e)| e.slot_index.map(|_| k))
            .collect();
        for (pid, wid) in staged_keys {
            if !keep_set.contains(&(pid, wid)) && self.minimized_windows.insert((pid, wid)) {
                ops.push((pid, wid, true));
            }
        }
        ops
    }

    pub(crate) fn apply_minimized_ops(ops: &[(i32, u32, bool)]) {
        #[cfg(target_os = "macos")]
        for &(pid, wid, minimize) in ops {
            let _ = zterm_input::set_window_minimized(pid, wid, minimize);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = ops;
    }

    /// Stages 1..=N selected APP windows on the daemon's unified 10:12 grid using
    /// fixed-slot preservation + LRU eviction when full, then reads back settled bounds.
    fn settle_assigned_os_bounds(&mut self, assigned: &mut [((i32, u32, String), StageSlotRect)]) {
        let n = assigned.len();
        if n == 0 {
            return;
        }
        let mut last_bounds: Vec<Option<(f64, f64, f64, f64)>> = vec![None; n];
        let mut settled: Vec<Option<(f64, f64, f64, f64)>> = vec![None; n];
        for step in 0..6 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let mut all_stable = true;
            for idx in 0..n {
                let wid = assigned[idx].0.1;
                let target_rect = assigned[idx].1;
                if let Some(cur) = zterm_input::get_window_bounds(wid) {
                    if let Some(prev) = last_bounds[idx] {
                        let stable = (cur.0 - prev.0).abs() <= 1.0
                            && (cur.1 - prev.1).abs() <= 1.0
                            && (cur.2 - prev.2).abs() <= 1.0
                            && (cur.3 - prev.3).abs() <= 1.0;
                        let matches_target = (cur.2 - target_rect.w).abs() <= 8.0
                            && (cur.3 - target_rect.h).abs() <= 8.0;
                        if !(stable && (matches_target || step >= 3)) {
                            all_stable = false;
                        }
                    } else {
                        all_stable = false;
                    }
                    last_bounds[idx] = Some(cur);
                    settled[idx] = Some(cur);
                }
            }
            if all_stable {
                break;
            }
        }
        for (idx, ((pid, wid, _), rect)) in assigned.iter_mut().enumerate() {
            if let Some((ax, ay, aw, ah)) = settled[idx] {
                if aw >= 200.0 && ah >= 160.0 {
                    rect.x = ax;
                    rect.y = ay;
                    rect.w = aw;
                    rect.h = ah;
                    if let Some(entry) = self.app_registry.get_mut(&(*pid, *wid)) {
                        entry.current_x = ax;
                        entry.current_y = ay;
                        entry.current_w = aw;
                        entry.current_h = ah;
                    }
                }
            }
        }
    }

    pub(crate) fn stage_selected_windows(
        &mut self,
        windows: &[(i32, u32, String)],
    ) -> Option<MultiStageResult> {
        let layout = self.layout?;
        let max_cells = layout.max_capacity();
        let valid: Vec<(i32, u32, String)> = windows
            .iter()
            .filter(|(pid, wid, _)| *pid > 0 && *wid > 0)
            .take(max_cells)
            .cloned()
            .collect();
        if valid.is_empty() {
            return None;
        }

        let protected: HashSet<(i32, u32)> = valid.iter().map(|(p, w, _)| (*p, *w)).collect();
        let mut assigned: Vec<((i32, u32, String), StageSlotRect)> = Vec::with_capacity(valid.len());
        let mut was_staged_map: HashMap<(i32, u32), bool> = HashMap::with_capacity(valid.len());
        let mut any_os_bounds_applied = false;
        let mut ordered_valid: Vec<(usize, (i32, u32, String), StageSlotRect)> = Vec::with_capacity(valid.len());
        for (pid, wid, target_id) in &valid {
            self.register_window_if_missing(
                *pid,
                *wid,
                (layout.main_x + 100.0, layout.main_y + 100.0, layout.slot_w, layout.slot_h),
            );
            let was_already_staged = self
                .app_registry
                .get(&(*pid, *wid))
                .and_then(|e| e.slot_index)
                .is_some();
            was_staged_map.insert((*pid, *wid), was_already_staged);
            let (slot_idx, mut rect, evicted) =
                self.assign_or_evict_slot_in_memory(*pid, *wid, &protected)?;
            if let Some((ev_pid, ev_wid)) = evicted {
                tracing::info!(
                    evicted_pid = ev_pid,
                    evicted_wid = ev_wid,
                    new_pid = *pid,
                    new_wid = *wid,
                    "LRU evicted least-recently-used app from desktop stage"
                );
            }
            if self.minimized_windows.remove(&(*pid, *wid)) {
                #[cfg(target_os = "macos")]
                let _ = zterm_input::set_window_minimized(*pid, *wid, false);
            }
            if was_already_staged {
                if let Some((ax, ay, aw, ah)) = zterm_input::get_window_bounds(*wid) {
                    if aw >= 200.0 && ah >= 160.0 {
                        rect.x = ax;
                        rect.y = ay;
                        rect.w = aw;
                        rect.h = ah;
                        if let Some(entry) = self.app_registry.get_mut(&(*pid, *wid)) {
                            entry.current_x = ax;
                            entry.current_y = ay;
                            entry.current_w = aw;
                            entry.current_h = ah;
                        }
                    }
                }
            } else if Self::apply_bounds_os_if_needed(*pid, *wid, rect) {
                any_os_bounds_applied = true;
            }
            ordered_valid.push((slot_idx, (*pid, *wid, target_id.clone()), rect));
        }
        ordered_valid.sort_by_key(|&(slot_idx, _, _)| slot_idx);
        for (_, item, rect) in ordered_valid {
            assigned.push((item, rect));
        }

        if any_os_bounds_applied {
            self.settle_assigned_os_bounds(&mut assigned);
            any_os_bounds_applied = false;
        }

        // Same-application multi-window / popup layout:
        // Place sibling windows adjacently without overlap, or compute their maximum single
        // stacked bounding rectangle when OS minimum sizes prevent non-overlapping placement.
        let first_pid = assigned[0].0.0;
        let is_same_app_multi = assigned.len() >= 2
            && assigned.iter().all(|((p, _, _), _)| *p == first_pid);
        if is_same_app_multi {
            let inputs: Vec<(i32, u32, Option<StageSlotRect>, f64, f64)> = assigned
                .iter()
                .map(|((p, w, _), r)| {
                    let prev = if was_staged_map.get(&(*p, *w)).copied().unwrap_or(false) {
                        Some(*r)
                    } else {
                        None
                    };
                    (*p, *w, prev, r.w, r.h)
                })
                .collect();
            let (_strategy, planned, mutated) = plan_same_app_multi_window_rects(layout, &inputs);
            if mutated && planned.len() == assigned.len() {
                for (idx, &(_, _, next_rect)) in planned.iter().enumerate() {
                    let (pid, wid, _) = (assigned[idx].0.0, assigned[idx].0.1, &assigned[idx].0.2);
                    assigned[idx].1 = next_rect;
                    if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                        entry.current_x = next_rect.x;
                        entry.current_y = next_rect.y;
                        entry.current_w = next_rect.w;
                        entry.current_h = next_rect.h;
                    }
                    if Self::apply_bounds_os_if_needed(pid, wid, next_rect) {
                        any_os_bounds_applied = true;
                    }
                }
            }
        }

        if any_os_bounds_applied {
            self.settle_assigned_os_bounds(&mut assigned);
            // Re-verify once after OS minimum-size clamping so adjacent same-app windows
            // never overlap even if macOS enforced a wider/taller window than requested.
            if is_same_app_multi {
                let recheck: Vec<(i32, u32, Option<StageSlotRect>, f64, f64)> = assigned
                    .iter()
                    .map(|((p, w, _), r)| (*p, *w, Some(*r), r.w, r.h))
                    .collect();
                let (_st2, planned2, mutated2) = plan_same_app_multi_window_rects(layout, &recheck);
                if mutated2 && planned2.len() == assigned.len() {
                    let mut nudged = false;
                    for (idx, &(_, _, next_rect)) in planned2.iter().enumerate() {
                        let (pid, wid) = (assigned[idx].0.0, assigned[idx].0.1);
                        assigned[idx].1 = next_rect;
                        if let Some(entry) = self.app_registry.get_mut(&(pid, wid)) {
                            entry.current_x = next_rect.x;
                            entry.current_y = next_rect.y;
                            entry.current_w = next_rect.w;
                            entry.current_h = next_rect.h;
                        }
                        if Self::apply_bounds_os_if_needed(pid, wid, next_rect) {
                            nudged = true;
                        }
                    }
                    if nudged {
                        self.settle_assigned_os_bounds(&mut assigned);
                    }
                }
            }
        }

        let mut is_whole_frame_fallback = false;
        if assigned.len() >= 2 {
            let rects: Vec<(f64, f64, f64, f64)> = assigned
                .iter()
                .map(|(_, r)| (r.x, r.y, r.w, r.h))
                .collect();
            if !Self::windows_fit_without_occlusion(layout, &rects) {
                if is_same_app_multi {
                    is_whole_frame_fallback = true;
                } else {
                    let actual_sizes: Vec<(i32, u32, usize, f64, f64)> = assigned
                        .iter()
                        .enumerate()
                        .map(|(idx, ((pid, wid, _), r))| (*pid, *wid, idx, r.w, r.h))
                        .collect();
                    let (packed, overflow) = pack_fixed_slots_non_overlapping(layout, &actual_sizes);
                    if overflow.is_empty() && packed.len() == assigned.len() {
                        for (pid, wid, _, new_rect) in &packed {
                            Self::apply_bounds_os(*pid, *wid, *new_rect);
                        }
                        self.settle_assigned_os_bounds(&mut assigned);
                        let final_rects: Vec<(f64, f64, f64, f64)> = assigned
                            .iter()
                            .map(|(_, r)| (r.x, r.y, r.w, r.h))
                            .collect();
                        if !Self::windows_fit_without_occlusion(layout, &final_rects) {
                            is_whole_frame_fallback = true;
                        }
                    } else {
                        is_whole_frame_fallback = true;
                    }
                }
            }
        }
        if is_whole_frame_fallback {
            tracing::warn!(
                window_count = assigned.len(),
                "windows cannot be arranged without self-occlusion; falling back to whole-frame transmission"
            );
        }

        // Raise selected windows by specific CGWindowID (focusing `valid[0]` last so it owns Z-top & focus)
        for (pid, wid, _) in valid.iter().rev() {
            let _ = zterm_input::focus_specific_window(*pid, *wid);
        }

        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for (_, rect) in &assigned {
            min_x = min_x.min(rect.x);
            min_y = min_y.min(rect.y);
            max_x = max_x.max(rect.x + rect.w);
            max_y = max_y.max(rect.y + rect.h);
        }
        let union_w = (max_x - min_x).max(1.0);
        let union_h = (max_y - min_y).max(1.0);

        let staged_slots: Vec<StagedMultiSlot> = assigned
            .iter()
            .map(|((pid, wid, target_id), rect)| StagedMultiSlot {
                pid: *pid,
                window_id: *wid,
                target_id: target_id.clone(),
                slot: *rect,
                nx: (rect.x - min_x) / union_w,
                ny: (rect.y - min_y) / union_h,
                nw: rect.w / union_w,
                nh: rect.h / union_h,
            })
            .collect();

        let cols = assigned.iter().map(|(_, r)| r.col + 1).max().unwrap_or(1);
        let rows = assigned.iter().map(|(_, r)| r.row + 1).max().unwrap_or(1);

        Some(MultiStageResult {
            union_rect: (min_x, min_y, union_w, union_h),
            cols,
            rows,
            slots: staged_slots,
            mask_rects: Vec::new(),
            is_whole_frame_fallback,
        })
    }

    pub(crate) fn has_any_window_overlap(rects: &[(f64, f64, f64, f64)]) -> bool {
        const TOLERANCE: f64 = 2.0;
        for i in 0..rects.len() {
            let (ax, ay, aw, ah) = rects[i];
            for &(bx, by, bw, bh) in &rects[(i + 1)..] {
                if ax + TOLERANCE < bx + bw
                    && bx + TOLERANCE < ax + aw
                    && ay + TOLERANCE < by + bh
                    && by + TOLERANCE < ay + ah
                {
                    return true;
                }
            }
        }
        false
    }

    pub(crate) fn windows_fit_without_occlusion(
        layout: DesktopStageLayout,
        rects: &[(f64, f64, f64, f64)],
    ) -> bool {
        if Self::has_any_window_overlap(rects) {
            return false;
        }
        let max_x = layout.main_x + layout.main_w + 2.0;
        let max_y = layout.main_y + layout.main_h + 2.0;
        rects.iter().all(|&(x, y, w, h)| {
            x >= layout.main_x - 2.0
                && y >= layout.main_y - 2.0
                && x + w <= max_x
                && y + h <= max_y
        })
    }

    pub(crate) fn snapshot_json(&self) -> Value {
        let mut apps: Vec<Value> = self
            .app_registry
            .values()
            .map(|e| {
                json!({
                    "pid": e.pid,
                    "windowId": e.window_id,
                    "x": e.current_x,
                    "y": e.current_y,
                    "width": e.current_w,
                    "height": e.current_h,
                    "slotIndex": e.slot_index,
                    "staged": e.slot_index.is_some(),
                    "lastUsedSeq": e.last_used_seq,
                })
            })
            .collect();
        apps.sort_by(|a, b| {
            let sa = a.get("lastUsedSeq").and_then(|v| v.as_u64()).unwrap_or(0);
            let sb = b.get("lastUsedSeq").and_then(|v| v.as_u64()).unwrap_or(0);
            sb.cmp(&sa)
        });
        json!({
            "activeTier": self.config.active_tier.wire_name(),
            "tiers": {
                "xlarge": { "width": self.config.xlarge.width, "height": self.config.xlarge.height },
                "large": { "width": self.config.large.width, "height": self.config.large.height },
                "standard": { "width": self.config.standard.width, "height": self.config.standard.height },
            },
            "layout": self.layout.map(|l| json!({
                "mainX": l.main_x,
                "mainY": l.main_y,
                "mainW": l.main_w,
                "mainH": l.main_h,
                "slotW": l.slot_w,
                "slotH": l.slot_h,
                "colsPerRow": l.cols_per_row,
                "rows": l.rows,
                "maxCapacity": l.max_capacity(),
            })),
            "apps": apps,
        })
    }

    /// Unminimizes background windows that were minimized for single-app stream isolation,
    /// while strictly preserving the recorded static desktop layout & window bounds.
    pub(crate) fn unminimize_background_noise_only(&mut self) {
        let minimized: Vec<(i32, u32)> = self.minimized_windows.drain().collect();
        for (pid, wid) in minimized {
            #[cfg(target_os = "macos")]
            let _ = zterm_input::set_window_minimized(pid, wid, false);
            #[cfg(not(target_os = "macos"))]
            let _ = (pid, wid);
        }
    }

}

impl Drop for DesktopStageManager {
    fn drop(&mut self) {
        self.unminimize_background_noise_only();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_app_multi_window_places_adjacently_and_stays_static_idempotent_on_repeat() {
        let layout = compute_stage_layout(0.0, 0.0, 1920.0, 1080.0, 800.0, 960.0);
        let (strategy, placed, mutated) = plan_same_app_multi_window_rects(
            layout,
            &[
                (42, 1001, None, 800.0, 900.0),
                (42, 1002, None, 600.0, 700.0),
            ],
        );
        assert_eq!(strategy, SameAppPlacementStrategy::AdjacentHorizontal);
        assert!(mutated);
        assert_eq!(placed.len(), 2);
        assert!(!slot_rects_overlap(placed[0].2, placed[1].2));
        assert_eq!(placed[1].2.x, placed[0].2.x + 800.0 + TILE_GAP);

        // Second pass with recorded static rects MUST be idempotent (`mutated == false`)
        let (_, placed2, mutated2) = plan_same_app_multi_window_rects(
            layout,
            &[
                (42, 1001, Some(placed[0].2), 800.0, 900.0),
                (42, 1002, Some(placed[1].2), 600.0, 700.0),
            ],
        );
        assert!(!mutated2);
        assert_eq!(placed2[0].2, placed[0].2);
        assert_eq!(placed2[1].2, placed[1].2);
    }

    #[test]
    fn same_app_multi_window_computes_stacked_max_single_rect_when_non_overlap_impossible() {
        let layout = compute_stage_layout(0.0, 0.0, 1440.0, 900.0, 800.0, 820.0);
        // Two windows (1100x760 and 900x680) cannot fit side-by-side (2008 > 1440) or vertically (1448 > 858)
        let (strategy, placed, mutated) = plan_same_app_multi_window_rects(
            layout,
            &[
                (77, 2001, None, 1100.0, 760.0),
                (77, 2002, None, 900.0, 680.0),
            ],
        );
        assert_eq!(strategy, SameAppPlacementStrategy::StackedSingleRect);
        assert!(mutated);
        assert_eq!(placed.len(), 2);
        assert_eq!(placed[0].2.x, placed[1].2.x);
        assert_eq!(placed[0].2.y, placed[1].2.y);
        let union_w = placed.iter().map(|p| p.2.w).fold(0.0_f64, f64::max);
        let union_h = placed.iter().map(|p| p.2.h).fold(0.0_f64, f64::max);
        assert_eq!((union_w, union_h), (1100.0, 760.0));

        // Re-running with recorded stacked rects must NOT mutate again
        let (st2, _, mutated2) = plan_same_app_multi_window_rects(
            layout,
            &[
                (77, 2001, Some(placed[0].2), 1100.0, 760.0),
                (77, 2002, Some(placed[1].2), 900.0, 680.0),
            ],
        );
        assert_eq!(st2, SameAppPlacementStrategy::StackedSingleRect);
        assert!(!mutated2);
    }

    #[test]
    fn already_staged_window_preserves_recorded_static_bounds_without_resetting_to_raw_grid() {
        let layout = compute_stage_layout(0.0, 0.0, 1920.0, 1080.0, 800.0, 960.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();
        let (slot, _, _) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        assert_eq!(slot, 0);
        // Simulate settled OS bounds or user static adjustment (e.g. 880x940 at x=24, y=42)
        if let Some(entry) = mgr.app_registry.get_mut(&(10, 100)) {
            entry.current_x = 24.0;
            entry.current_y = 42.0;
            entry.current_w = 880.0;
            entry.current_h = 940.0;
        }
        let (_, static_rect, _) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        assert_eq!((static_rect.x, static_rect.y, static_rect.w, static_rect.h), (24.0, 42.0, 880.0, 940.0));
    }

    #[test]
    fn computes_exact_10_12_layout_for_default_tiers_and_row_major_slots() {
        let cfg = StageFontTierConfig::default();
        assert_eq!(cfg.xlarge, StageTierDimensions { width: 400.0, height: 480.0 });
        assert_eq!(cfg.large, StageTierDimensions { width: 600.0, height: 720.0 });
        assert_eq!(cfg.standard, StageTierDimensions { width: 900.0, height: 1000.0 });

        // Standard (900x1000) on 3840x2160 -> 4 cols x 2 rows = 8 capacity
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, cfg.standard.width, cfg.standard.height);
        assert_eq!((layout.slot_w, layout.slot_h), (900.0, 1000.0));
        assert_eq!((layout.cols_per_row, layout.rows, layout.max_capacity()), (4, 2, 8));

        // Row 0 left-to-right, then row 1 left-to-right, no modulo wrap
        let s0 = compute_slot_rect(layout, 0).unwrap();
        let s3 = compute_slot_rect(layout, 3).unwrap();
        let s4 = compute_slot_rect(layout, 4).unwrap();
        assert_eq!((s0.row, s0.col), (0, 0));
        assert_eq!((s3.row, s3.col), (0, 3));
        assert_eq!((s4.row, s4.col), (1, 0));
        assert!(compute_slot_rect(layout, 8).is_none());
    }

    #[test]
    fn evicts_least_recently_used_app_when_full_and_keeps_overflow_unstaged_on_relayout() {
        // 2x1 desktop (capacity = 2)
        let layout = compute_stage_layout(0.0, 0.0, 1700.0, 1020.0, 800.0, 960.0);
        assert_eq!(layout.max_capacity(), 2);

        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // App A -> slot 0, App B -> slot 1
        let (slot_a, _, ev_a) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        let (slot_b, _, ev_b) = mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        assert_eq!((slot_a, ev_a), (0, None));
        assert_eq!((slot_b, ev_b), (1, None));

        // Re-select App A so App B becomes the least recently used (LRU)
        let (slot_a2, _, ev_a2) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        assert_eq!((slot_a2, ev_a2), (0, None));

        // Select App C (unstaged) -> must evict App B (LRU) and take slot 1
        let (slot_c, _, ev_c) = mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();
        assert_eq!((slot_c, ev_c), (1, Some((20, 200))));
        assert_eq!(mgr.app_registry.get(&(20, 200)).unwrap().slot_index, None);

        // One-click relayout with historical slot memory:
        // App A stays in its original slot 0, App C stays in its original slot 1 (no shuffling!),
        // and App B remains unstaged (None) while preserving its remembered slot 1 in slot_history.
        let placed = mgr.relayout_registry_in_memory();
        assert_eq!(placed.len(), 2);
        assert_eq!((placed[0].0, placed[0].1, placed[0].2.row, placed[0].2.col), (10, 100, 0, 0));
        assert_eq!((placed[1].0, placed[1].1, placed[1].2.row, placed[1].2.col), (30, 300, 0, 1));
        assert_eq!(mgr.app_registry.get(&(20, 200)).unwrap().slot_index, None);
        assert_eq!(mgr.slot_history.get(&(20, 200)).copied(), Some(1));

        // If App C closes and App B returns, relayout puts App B back into its historical slot 1
        mgr.app_registry.remove(&(30, 300));
        let placed2 = mgr.relayout_registry_in_memory();
        assert_eq!(placed2.len(), 2);
        assert_eq!((placed2[0].0, placed2[0].1, placed2[0].2.col), (10, 100, 0));
        assert_eq!((placed2[1].0, placed2[1].1, placed2[1].2.col), (20, 200, 1));
    }

    #[test]
    fn packs_non_overlapping_row_major_even_when_app_enforces_larger_min_size() {
        let layout = compute_stage_layout(0.0, 0.0, 1700.0, 2100.0, 800.0, 960.0);
        // App 1 enforces 860x980 min size (> 800x960); App 2 is 800x960; App 3 is 800x960
        let (placed, overflow) = pack_non_overlapping_row_major(
            layout,
            &[(1, 101, 860.0, 980.0), (2, 102, 800.0, 960.0), (3, 103, 800.0, 960.0)],
        );
        assert!(overflow.is_empty());
        assert_eq!(placed.len(), 3);
        // App 2 must start strictly after App 1's actual width + TILE_GAP (860 + 8 = 868), zero overlap!
        assert_eq!(placed[0].2.x, 0.0);
        assert_eq!(placed[1].2.x, 868.0);
        assert!(placed[1].2.x >= placed[0].2.x + placed[0].2.w + TILE_GAP - 0.1);
        // App 3 wraps to row 1 strictly below row 0's max height (38 + 980 + 8 = 1026), zero overlap!
        assert_eq!(placed[2].2.row, 1);
        assert_eq!(placed[2].2.y, TOP_MENU_MARGIN + 980.0 + TILE_GAP);
    }

    #[test]
    fn near_square_grid_table_packs_multi_window_compactly() {
        assert_eq!(resolve_near_square_grid(1, 900.0, 1080.0), (1, 1));
        assert_eq!(resolve_near_square_grid(2, 900.0, 1080.0), (2, 1));
        assert_eq!(resolve_near_square_grid(3, 900.0, 1080.0), (2, 2));
        assert_eq!(resolve_near_square_grid(4, 900.0, 1080.0), (2, 2));
        assert_eq!(resolve_near_square_grid(5, 900.0, 1080.0), (3, 2));
        assert_eq!(resolve_near_square_grid(6, 900.0, 1080.0), (3, 2));
    }

    #[test]
    fn historical_position_table_keeps_fixed_slots_without_shuffling() {
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, 900.0, 1000.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // Assign App A -> slot 0, App B -> slot 1, App C -> slot 2
        let (sa, _, _) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        let (sb, _, _) = mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        let (sc, _, _) = mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();
        assert_eq!((sa, sb, sc), (0, 1, 2));

        // Close App A (slot 0 becomes empty). Fixed-slot packing must keep B in slot 1 and C in slot 2!
        mgr.app_registry.remove(&(10, 100));
        let placed = mgr.relayout_registry_in_memory();
        assert_eq!(placed.len(), 2);
        assert_eq!((placed[0].0, placed[0].1, placed[0].2.col), (20, 200, 1));
        assert_eq!((placed[1].0, placed[1].1, placed[1].2.col), (30, 300, 2));

        let (fixed_packed, overflow) = pack_fixed_slots_non_overlapping(
            layout,
            &[(20, 200, 1, 900.0, 1000.0), (30, 300, 2, 900.0, 1000.0)],
        );
        assert!(overflow.is_empty());
        assert_eq!(fixed_packed[0].2, 1);
        assert_eq!(fixed_packed[0].3.col, 1);
        assert_eq!(fixed_packed[1].2, 2);
        assert_eq!(fixed_packed[1].3.col, 2);

        // When App B leaves and returns while slot 0 is still empty, it returns to its historical slot 1!
        mgr.app_registry.remove(&(20, 200));
        let (sb_return, _, _) = mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        assert_eq!(sb_return, 1);
    }

    #[test]
    fn same_app_windows_pack_contiguously_and_streaming_windows_stay_pinned_on_new_window() {
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, 900.0, 1000.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // Streaming window (App X, pid=10, wid=100) is pinned at slot 0.
        let (sx, _, _) = mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        assert_eq!(sx, 0);
        // Non-streaming App Y (pid=20) opens 2 windows (wid=201, wid=202).
        mgr.register_window_if_missing(20, 201, (0.0, 0.0, 900.0, 1000.0));
        mgr.register_window_if_missing(20, 202, (0.0, 0.0, 900.0, 1000.0));

        let pinned = HashSet::from([(10, 100)]);
        let placed = mgr.relayout_registry_in_memory_with_pinned(&pinned);
        assert_eq!(placed.len(), 3);
        // Streaming App X MUST remain untouched at slot 0.
        assert_eq!((placed[0].0, placed[0].1, placed[0].2.col), (10, 100, 0));
        // Same-application App Y's 2 windows MUST be placed contiguously at slots 1 & 2.
        assert_eq!((placed[1].0, placed[1].2.col), (20, 1));
        assert_eq!((placed[2].0, placed[2].2.col), (20, 2));
    }

    #[test]
    fn closing_and_reopening_app_with_new_pid_wid_restores_exact_fixed_slot() {
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, 900.0, 1000.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // Slot 0 = Chrome, Slot 1 = Antigravity, Slot 2 = ChatGPT
        mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();
        mgr.app_registry.get_mut(&(20, 200)).unwrap().app_name = "Antigravity".to_string();
        mgr.remember_slot((20, 200), 1);

        // User closes Antigravity (pid=20, wid=200 disappears) and reopens it with NEW pid=99, wid=999
        mgr.app_registry.remove(&(20, 200));
        mgr.app_registry.insert(
            (99, 999),
            GlobalAppWindowEntry {
                pid: 99,
                window_id: 999,
                app_name: "Antigravity".to_string(),
                current_x: 0.0,
                current_y: 0.0,
                current_w: 900.0,
                current_h: 1000.0,
                slot_index: None,
                last_used_seq: 0,
            },
        );
        // Must restore Antigravity back to its exact fixed slot 1 (NOT slot 3 at the end!)
        let (restored_slot, _, _) = mgr.assign_or_evict_slot_in_memory(99, 999, &none).unwrap();
        assert_eq!(restored_slot, 1);
    }

    #[test]
    fn detects_self_occlusion_and_rejects_overlapping_or_out_of_bounds_layouts() {
        let layout = compute_stage_layout(0.0, 25.0, 2560.0, 1415.0, 900.0, 1000.0);
        // Adjacent non-overlapping windows fit cleanly
        let clean = vec![
            (layout.main_x, layout.main_y, 900.0, 1000.0),
            (layout.main_x + 908.0, layout.main_y, 900.0, 1000.0),
        ];
        assert!(!DesktopStageManager::has_any_window_overlap(&clean));
        assert!(DesktopStageManager::windows_fit_without_occlusion(layout, &clean));

        // Self-occluding windows (e.g. window 1 forced wider than slot_w and overlapping window 2)
        let overlapping = vec![
            (layout.main_x, layout.main_y, 1200.0, 1000.0),
            (layout.main_x + 908.0, layout.main_y, 900.0, 1000.0),
        ];
        assert!(DesktopStageManager::has_any_window_overlap(&overlapping));
        assert!(!DesktopStageManager::windows_fit_without_occlusion(layout, &overlapping));

        // Out-of-bounds window fails fit check
        let oob = vec![
            (layout.main_x, layout.main_y, 900.0, 1000.0),
            (layout.main_x + layout.main_w - 400.0, layout.main_y, 900.0, 1000.0),
        ];
        assert!(!DesktopStageManager::windows_fit_without_occlusion(layout, &oob));
    }
}
