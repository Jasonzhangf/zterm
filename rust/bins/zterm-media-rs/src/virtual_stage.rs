use std::collections::HashMap;

const TOP_MENU_MARGIN: f64 = 38.0;
const BOTTOM_MARGIN: f64 = 4.0;
const TILE_GAP: f64 = 8.0;
// Wide enough that Electron/Chromium apps (e.g. Antigravity min 938px, ChatGPT min 913px)
// all honor the exact same uniform width without macOS clamping them to different sizes.
const MIN_UNIFORM_SLOT_W: f64 = 960.0;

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
    pub is_landscape: bool,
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
}

pub(crate) fn compute_multi_grid_plan(
    layout: DesktopStageLayout,
    count: usize,
) -> (usize, usize, Vec<StageSlotRect>, Vec<StageSlotRect>) {
    let max_cols = layout.cols_per_row.max(1);
    let max_cells = max_cols * layout.rows.max(1);
    let clamped = count.clamp(1, max_cells);
    // Row-first placement: fill row 0 left-to-right first; wrap to row 1 only after row 0 is full.
    let cols = clamped.min(max_cols);
    let rows = if clamped <= max_cols { 1 } else { 2 };
    let mut occupied = Vec::with_capacity(clamped);
    let mut empty = Vec::new();
    let total_cells = cols * rows;
    for idx in 0..total_cells {
        let row = idx / cols;
        let col = idx % cols;
        let x = layout.main_x + (col as f64) * (layout.slot_w + TILE_GAP);
        let y = layout.main_y + TOP_MENU_MARGIN + (row as f64) * (layout.slot_h + TILE_GAP);
        let rect = StageSlotRect {
            x,
            y,
            w: layout.slot_w,
            h: layout.slot_h,
            row,
            col,
        };
        if idx < clamped {
            occupied.push(rect);
        } else {
            empty.push(rect);
        }
    }
    (cols, rows, occupied, empty)
}

#[derive(Debug, Clone, Copy)]
struct StagedWindowEntry {
    orig_x: f64,
    orig_y: f64,
    orig_w: f64,
    orig_h: f64,
    slot: StageSlotRect,
}

pub(crate) fn compute_two_row_layout(
    main_x: f64,
    main_y: f64,
    main_w: f64,
    main_h: f64,
    width_px: u32,
    height_px: u32,
) -> DesktopStageLayout {
    let usable_w = main_w.max(360.0);
    let usable_h = (main_h - TOP_MENU_MARGIN - BOTTOM_MARGIN).max(480.0);
    let is_landscape = width_px > height_px;

    if is_landscape {
        // PC / Desktop multi-app stage: 2 rows (height = 32 units = 2 x 16) x N columns
        // with fixed portrait 10:16 cells so each app works well in both Mac panels and portrait phones.
        // Row-first placement ensures <= cols_per_row apps only occupy and capture row 0.
        let slot_h = ((usable_h - TILE_GAP) / 2.0).floor().max(240.0);
        let aspect_10_16 = 10.0 / 16.0;
        let slot_w = (slot_h * aspect_10_16).floor().min(usable_w).max(200.0);
        let cols_per_row = ((usable_w + TILE_GAP) / (slot_w + TILE_GAP))
            .floor()
            .max(1.0) as usize;
        return DesktopStageLayout {
            main_x,
            main_y,
            main_w,
            main_h,
            slot_w,
            slot_h,
            cols_per_row,
            rows: 2,
            is_landscape: true,
        };
    }

    // Mobile / portrait client stage: anchor height first so wider phones/foldables
    // gain extra horizontal width instead of shrinking vertically, while never going
    // narrower than MIN_UNIFORM_SLOT_W.
    let req_w = width_px.max(320) as f64;
    let req_h = height_px.max(240) as f64;
    let phone_aspect = (req_w / req_h).clamp(0.35, 1.0);
    let base_h = (MIN_UNIFORM_SLOT_W / 0.62).round().min(usable_h);
    let slot_w = (base_h * phone_aspect)
        .round()
        .clamp(MIN_UNIFORM_SLOT_W.min(usable_w), usable_w);
    let desired_h = (slot_w / phone_aspect).round().clamp(480.0, usable_h);
    let half_h = ((usable_h - TILE_GAP) / 2.0).floor().max(240.0);
    let (slot_h, rows) = if desired_h <= half_h + 16.0 {
        (half_h, 2)
    } else {
        (desired_h.min(usable_h), 1)
    };

    let cols_per_row = ((usable_w + TILE_GAP) / (slot_w + TILE_GAP))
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
        is_landscape: false,
    }
}

pub(crate) fn compute_slot_rect(layout: DesktopStageLayout, slot_index: usize) -> StageSlotRect {
    // Row-first placement: fill row 0 left-to-right first, then wrap to row 1:
    // index 0 -> (row 0, col 0), index 1 -> (row 0, col 1), index 2 -> (row 0, col 2),
    // index 3 -> (row 1, col 0), ...
    let cols = layout.cols_per_row.max(1);
    let row = (slot_index / cols) % layout.rows.max(1);
    let col = slot_index % cols;
    let x = layout.main_x + (col as f64) * (layout.slot_w + TILE_GAP);
    let y = layout.main_y + TOP_MENU_MARGIN + (row as f64) * (layout.slot_h + TILE_GAP);
    StageSlotRect {
        x,
        y,
        w: layout.slot_w,
        h: layout.slot_h,
        row,
        col,
    }
}

/// Manages a 2-row tiled app stage on the main physical desktop.
///
/// Lifecycle:
/// 1. Uses the existing main display (no CGVirtualDisplay). Full-desktop streams
///    remain full-desktop and are unaffected.
/// 2. Each streamed app window is resized once to the target logical resolution
///    and placed into its own non-overlapping slot in a 2-row grid (recording its
///    original position & size).
/// 3. Switching apps simply updates SCStreamConfiguration.sourceRect to the target
///    app's slot coordinates and focuses the app (~10-20ms, zero SCShareableContent
///    scan, zero updateContentFilter rebuild).
/// 4. When all clients disconnect (or on graceful daemon shutdown), every tiled
///    window is restored to its original position & size.
pub(crate) struct DesktopStageManager {
    layout: Option<DesktopStageLayout>,
    staged_windows: HashMap<(i32, u32), StagedWindowEntry>,
    next_slot_index: usize,
}

impl DesktopStageManager {
    pub(crate) fn new() -> Self {
        Self {
            layout: None,
            staged_windows: HashMap::new(),
            next_slot_index: 0,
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

    pub(crate) fn staged_window_count(&self) -> usize {
        self.staged_windows.len()
    }

    /// Initializes or updates the stage layout on the main physical display.
    /// Recomputes whenever orientation class or desired aspect ratio changes.
    pub(crate) fn ensure_stage(
        &mut self,
        width_px: u32,
        height_px: u32,
    ) -> Option<DesktopStageLayout> {
        let (mx, my, mw, mh) = zterm_input::main_display_bounds()?;
        let desired = compute_two_row_layout(mx, my, mw, mh, width_px, height_px);
        if let Some(existing) = self.layout {
            if existing.is_landscape == desired.is_landscape
                && (existing.slot_w - desired.slot_w).abs() <= 24.0
                && (existing.slot_h - desired.slot_h).abs() <= 24.0
            {
                return Some(existing);
            }
        }
        let layout = desired;
        tracing::info!(
            main_x = layout.main_x,
            main_y = layout.main_y,
            main_w = layout.main_w,
            main_h = layout.main_h,
            slot_w = layout.slot_w,
            slot_h = layout.slot_h,
            cols_per_row = layout.cols_per_row,
            rows = layout.rows,
            is_landscape = layout.is_landscape,
            "initialized main-desktop 2-row tiled stage"
        );
        self.layout = Some(layout);
        Some(layout)
    }

    /// Places `(pid, window_id)` into its 2-row tiled slot (recording original bounds
    /// on first entry) and focuses it. If already staged, only focuses it and returns
    /// its existing slot rect immediately.
    pub(crate) fn stage_and_focus_window(
        &mut self,
        pid: i32,
        window_id: u32,
    ) -> Option<StageSlotRect> {
        let layout = self.layout?;
        if pid <= 0 || window_id == 0 {
            return None;
        }
        let key = (pid, window_id);
        if let Some(entry) = self.staged_windows.get_mut(&key) {
            let dims_match = (entry.slot.w - layout.slot_w).abs() <= 2.0
                && (entry.slot.h - layout.slot_h).abs() <= 2.0;
            if dims_match {
                let slot = entry.slot;
                let focused = zterm_input::focus_app_window(pid);
                tracing::info!(
                    pid,
                    window_id,
                    row = slot.row,
                    col = slot.col,
                    slot_x = slot.x,
                    slot_y = slot.y,
                    slot_w = slot.w,
                    slot_h = slot.h,
                    focused,
                    "instant desktop-stage crop switch (already tiled)"
                );
                return Some(slot);
            }
            // Active layout changed (e.g. PC 16:10 <-> phone portrait): re-tile into current layout dimensions.
            let slot_idx = entry.slot.row * layout.cols_per_row.max(1) + entry.slot.col;
            let new_slot = compute_slot_rect(layout, slot_idx);
            entry.slot = new_slot;
            let _ = zterm_input::set_window_bounds(pid, new_slot.x, new_slot.y, new_slot.w, new_slot.h);
            let _ = zterm_input::focus_app_window(pid);
            tracing::info!(
                pid,
                window_id,
                row = new_slot.row,
                col = new_slot.col,
                slot_x = new_slot.x,
                slot_y = new_slot.y,
                slot_w = new_slot.w,
                slot_h = new_slot.h,
                "re-tiled staged app window after layout change"
            );
            return Some(new_slot);
        }

        let (orig_x, orig_y, orig_w, orig_h) = zterm_input::get_window_bounds(window_id)
            .unwrap_or((layout.main_x + 100.0, layout.main_y + 100.0, layout.slot_w, layout.slot_h));

        let slot = compute_slot_rect(layout, self.next_slot_index);
        self.next_slot_index += 1;

        tracing::info!(
            pid,
            window_id,
            orig_x,
            orig_y,
            orig_w,
            orig_h,
            row = slot.row,
            col = slot.col,
            slot_x = slot.x,
            slot_y = slot.y,
            slot_w = slot.w,
            slot_h = slot.h,
            "tiling app window onto main-desktop 2-row stage"
        );

        let _ = zterm_input::set_window_bounds(pid, slot.x, slot.y, slot.w, slot.h);
        let _ = zterm_input::focus_app_window(pid);

        self.staged_windows.insert(
            key,
            StagedWindowEntry {
                orig_x,
                orig_y,
                orig_w,
                orig_h,
                slot,
            },
        );
        Some(slot)
    }

    /// Places a single app window at full usable desktop bounds (e.g. Rex / Tmux
    /// when user marked the app as fullscreen-preferred), still recording original
    /// bounds so `release_stage` restores it on disconnect.
    pub(crate) fn stage_fullscreen_window(
        &mut self,
        pid: i32,
        window_id: u32,
    ) -> Option<StageSlotRect> {
        let layout = self.layout?;
        if pid <= 0 || window_id == 0 {
            return None;
        }
        let usable_h = (layout.main_h - TOP_MENU_MARGIN - BOTTOM_MARGIN).max(480.0);
        let h_16_9 = (layout.main_w * 9.0 / 16.0).floor().min(usable_h);
        let full_slot = StageSlotRect {
            x: layout.main_x,
            y: layout.main_y + TOP_MENU_MARGIN,
            w: layout.main_w,
            h: h_16_9.max(480.0),
            row: 0,
            col: 0,
        };
        let key = (pid, window_id);
        if !self.staged_windows.contains_key(&key) {
            let (orig_x, orig_y, orig_w, orig_h) = zterm_input::get_window_bounds(window_id)
                .unwrap_or((layout.main_x + 100.0, layout.main_y + 100.0, layout.slot_w, layout.slot_h));
            self.staged_windows.insert(
                key,
                StagedWindowEntry {
                    orig_x,
                    orig_y,
                    orig_w,
                    orig_h,
                    slot: full_slot,
                },
            );
        } else if let Some(entry) = self.staged_windows.get_mut(&key) {
            entry.slot = full_slot;
        }
        let _ = zterm_input::set_window_bounds(pid, full_slot.x, full_slot.y, full_slot.w, full_slot.h);
        let _ = zterm_input::focus_app_window(pid);
        tracing::info!(
            pid,
            window_id,
            x = full_slot.x,
            y = full_slot.y,
            w = full_slot.w,
            h = full_slot.h,
            "staged app window in fullscreen mode"
        );
        Some(full_slot)
    }

    /// Tiles 1..=6 selected app windows row-first (fill row 0 left-to-right first,
    /// then wrap to row 1) and returns their union capture rect, per-app normalized
    /// slots, and any empty cell mask rects to render black on clients.
    pub(crate) fn stage_multiple_windows(
        &mut self,
        windows: &[(i32, u32, String)],
    ) -> Option<MultiStageResult> {
        let layout = self.layout?;
        let max_cells = layout.cols_per_row.max(1) * layout.rows.max(1);
        let valid: Vec<(i32, u32, String)> = windows
            .iter()
            .filter(|(pid, wid, _)| *pid > 0 && *wid > 0)
            .take(max_cells)
            .cloned()
            .collect();
        if valid.is_empty() {
            return None;
        }
        let (cols, rows, occupied_slots, empty_slots) = compute_multi_grid_plan(layout, valid.len());
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for rect in occupied_slots.iter().chain(empty_slots.iter()) {
            min_x = min_x.min(rect.x);
            min_y = min_y.min(rect.y);
            max_x = max_x.max(rect.x + rect.w);
            max_y = max_y.max(rect.y + rect.h);
        }
        let mut union_w = (max_x - min_x).max(1.0);
        let mut union_h = (max_y - min_y).max(1.0);

        let mut staged_slots = Vec::with_capacity(valid.len());
        for ((pid, window_id, target_id), slot) in valid.iter().zip(occupied_slots.iter()) {
            let key = (*pid, *window_id);
            if !self.staged_windows.contains_key(&key) {
                let (orig_x, orig_y, orig_w, orig_h) = zterm_input::get_window_bounds(*window_id)
                    .unwrap_or((layout.main_x + 100.0, layout.main_y + 100.0, layout.slot_w, layout.slot_h));
                self.staged_windows.insert(
                    key,
                    StagedWindowEntry {
                        orig_x,
                        orig_y,
                        orig_w,
                        orig_h,
                        slot: *slot,
                    },
                );
            } else if let Some(entry) = self.staged_windows.get_mut(&key) {
                entry.slot = *slot;
            }
            #[cfg(target_os = "macos")]
            let _ = zterm_input::set_window_bounds_for_window(*pid, *window_id, slot.x, slot.y, slot.w, slot.h);
            #[cfg(not(target_os = "macos"))]
            let _ = zterm_input::set_window_bounds(*pid, slot.x, slot.y, slot.w, slot.h);
            staged_slots.push(StagedMultiSlot {
                pid: *pid,
                window_id: *window_id,
                target_id: target_id.clone(),
                slot: *slot,
                nx: (slot.x - min_x) / union_w,
                ny: (slot.y - min_y) / union_h,
                nw: slot.w / union_w,
                nh: slot.h / union_h,
            });
        }
        // Raise all selected windows (focusing the first one last so it owns keyboard focus).
        for (pid, _, _) in valid.iter().rev() {
            let _ = zterm_input::focus_app_window(*pid);
        }
        // For single-app staging, wait for Electron/macOS window resize to settle
        // (up to 360ms, 60ms poll) and read back actual bounds so we capture the
        // complete settled window (never mid-resize cropped right edge or wallpaper).
        if valid.len() == 1 {
            let (pid, window_id, _) = valid[0];
            let mut last_bounds: Option<(f64, f64, f64, f64)> = None;
            let mut settled: Option<(f64, f64, f64, f64)> = None;
            for step in 0..6 {
                std::thread::sleep(std::time::Duration::from_millis(60));
                if let Some(cur) = zterm_input::get_window_bounds(window_id) {
                    if let Some(prev) = last_bounds {
                        let stable = (cur.0 - prev.0).abs() <= 1.0
                            && (cur.1 - prev.1).abs() <= 1.0
                            && (cur.2 - prev.2).abs() <= 1.0
                            && (cur.3 - prev.3).abs() <= 1.0;
                        let matches_target = (cur.2 - union_w).abs() <= 8.0
                            && (cur.3 - union_h).abs() <= 8.0;
                        if stable && (matches_target || step >= 3) {
                            settled = Some(cur);
                            break;
                        }
                    }
                    last_bounds = Some(cur);
                    settled = Some(cur);
                }
            }
            if let Some((ax, ay, aw, ah)) = settled {
                if aw >= 200.0 && ah >= 200.0 {
                    min_x = ax;
                    min_y = ay;
                    union_w = aw;
                    union_h = ah;
                    if let Some(first) = staged_slots.first_mut() {
                        first.slot.x = ax;
                        first.slot.y = ay;
                        first.slot.w = aw;
                        first.slot.h = ah;
                        first.nx = 0.0;
                        first.ny = 0.0;
                        first.nw = 1.0;
                        first.nh = 1.0;
                    }
                    if let Some(entry) = self.staged_windows.get_mut(&(pid, window_id)) {
                        entry.slot.x = ax;
                        entry.slot.y = ay;
                        entry.slot.w = aw;
                        entry.slot.h = ah;
                    }
                }
            }
        }
        let mask_rects = empty_slots
            .iter()
            .map(|r| ((r.x - min_x) / union_w, (r.y - min_y) / union_h, r.w / union_w, r.h / union_h))
            .collect();
        tracing::info!(
            selected_count = valid.len(),
            cols,
            rows,
            union_x = min_x,
            union_y = min_y,
            union_w,
            union_h,
            "tiled multiple app windows onto main-desktop stage"
        );
        Some(MultiStageResult {
            union_rect: (min_x, min_y, union_w, union_h),
            cols,
            rows,
            slots: staged_slots,
            mask_rects,
        })
    }

    /// Updates a single staged app window's size inside the desktop stage (used when
    /// a mobile/desktop single-app client explicitly requests `window-resize`).
    pub(crate) fn resize_staged_window(
        &mut self,
        pid: i32,
        window_id: u32,
        req_w: f64,
        req_h: f64,
    ) -> Option<StageSlotRect> {
        let layout = self.layout?;
        if pid <= 0 || window_id == 0 {
            return None;
        }
        let usable_w = layout.main_w.max(360.0);
        let usable_h = (layout.main_h - TOP_MENU_MARGIN - BOTTOM_MARGIN).max(320.0);
        let new_w = req_w.clamp(360.0, usable_w).round();
        let new_h = req_h.clamp(320.0, usable_h).round();
        let key = (pid, window_id);
        let entry = self.staged_windows.get_mut(&key)?;
        let max_x = (layout.main_x + usable_w - new_w).max(layout.main_x);
        let max_y = (layout.main_y + TOP_MENU_MARGIN + usable_h - new_h).max(layout.main_y + TOP_MENU_MARGIN);
        let new_x = entry.slot.x.clamp(layout.main_x, max_x);
        let new_y = entry.slot.y.clamp(layout.main_y + TOP_MENU_MARGIN, max_y);
        entry.slot.x = new_x;
        entry.slot.y = new_y;
        entry.slot.w = new_w;
        entry.slot.h = new_h;
        #[cfg(target_os = "macos")]
        let _ = zterm_input::set_window_bounds_for_window(pid, window_id, new_x, new_y, new_w, new_h);
        #[cfg(not(target_os = "macos"))]
        let _ = zterm_input::set_window_bounds(pid, new_x, new_y, new_w, new_h);
        Some(entry.slot)
    }

    /// Restores every tiled window back to its original position & size.
    pub(crate) fn release_stage(&mut self) {
        let staged = std::mem::take(&mut self.staged_windows);
        self.layout = None;
        self.next_slot_index = 0;

        if staged.is_empty() {
            return;
        }
        tracing::info!(
            restored_count = staged.len(),
            "restoring tiled app windows to original desktop positions"
        );
        for ((pid, window_id), entry) in staged {
            let ok = zterm_input::set_window_bounds(
                pid,
                entry.orig_x,
                entry.orig_y,
                entry.orig_w,
                entry.orig_h,
            );
            tracing::info!(
                pid,
                window_id,
                orig_x = entry.orig_x,
                orig_y = entry.orig_y,
                orig_w = entry.orig_w,
                orig_h = entry.orig_h,
                ok,
                "restored tiled app window"
            );
        }
    }
}

impl Drop for DesktopStageManager {
    fn drop(&mut self) {
        if !self.staged_windows.is_empty() {
            self.release_stage();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_two_row_grid_slots_on_4k_desktop() {
        // Wider portrait/foldable phone (1500x1600) keeps full height baseline and gains
        // proportional horizontal width instead of shrinking vertically.
        let layout = compute_two_row_layout(0.0, 0.0, 3840.0, 2160.0, 1500, 1600);
        assert_eq!(layout.rows, 1);
        assert!(layout.slot_w > 1200.0);
        assert!(layout.slot_h >= 1500.0);
        assert_eq!(layout.cols_per_row, 2);

        // Landscape desktop uses 2-row 10:16 grid
        let desk = compute_two_row_layout(0.0, 0.0, 3840.0, 2160.0, 1920, 1080);
        assert_eq!(desk.rows, 2);
        assert_eq!(desk.slot_h, 1055.0);
        let s0 = compute_slot_rect(desk, 0);
        assert_eq!((s0.row, s0.col, s0.x, s0.y), (0, 0, 0.0, 38.0));
        let s1 = compute_slot_rect(desk, 1);
        assert_eq!((s1.row, s1.col, s1.x, s1.y), (0, 1, desk.slot_w + 8.0, 38.0));
    }

    #[test]
    fn computes_contiguous_multi_app_grid_plans_with_black_masks() {
        let layout = DesktopStageLayout {
            main_x: 0.0,
            main_y: 0.0,
            main_w: 3840.0,
            main_h: 2160.0,
            slot_w: 960.0,
            slot_h: 1055.0,
            cols_per_row: 3,
            rows: 2,
            is_landscape: false,
        };
        // 2 apps -> row 0 side-by-side 2x1, 0 empty cells
        let (c2, r2, occ2, emp2) = compute_multi_grid_plan(layout, 2);
        assert_eq!((c2, r2, occ2.len(), emp2.len()), (2, 1, 2, 0));
        assert_eq!((occ2[0].row, occ2[0].col), (0, 0));
        assert_eq!((occ2[1].row, occ2[1].col), (0, 1));
        // 3 apps -> row 0 full 3x1, 0 empty cells
        let (c3, r3, occ3, emp3) = compute_multi_grid_plan(layout, 3);
        assert_eq!((c3, r3, occ3.len(), emp3.len()), (3, 1, 3, 0));
        assert_eq!((occ3[2].row, occ3[2].col), (0, 2));
        // 4 apps -> wraps to row 1 col 0 (3x2 grid, 2 empty cells at (1,1) and (1,2) masked black)
        let (c4, r4, occ4, emp4) = compute_multi_grid_plan(layout, 4);
        assert_eq!((c4, r4, occ4.len(), emp4.len()), (3, 2, 4, 2));
        assert_eq!((occ4[3].row, occ4[3].col), (1, 0));
        assert_eq!((emp4[0].row, emp4[0].col), (1, 1));
        assert_eq!((emp4[1].row, emp4[1].col), (1, 2));
    }

    #[test]
    fn computes_desktop_10_16_two_row_n_col_grid() {
        let layout = compute_two_row_layout(0.0, 0.0, 3840.0, 2160.0, 1920, 1080);
        assert!(layout.is_landscape);
        assert_eq!(layout.rows, 2);
        assert_eq!(layout.slot_h, 1055.0);
        assert_eq!(layout.slot_w, 659.0); // floor(1055 * 10/16) = 659 (exact 10:16 portrait)
        assert_eq!(layout.cols_per_row, 5); // 5 cols fit across 3840px -> 2 rows x 5 cols

        // 2 apps -> row 0 only (rows=1, only upper half cropped & encoded)
        let (c2, r2, occ2, emp2) = compute_multi_grid_plan(layout, 2);
        assert_eq!((c2, r2, occ2.len(), emp2.len()), (2, 1, 2, 0));
        assert_eq!((occ2[0].row, occ2[0].col, occ2[0].x, occ2[0].y), (0, 0, 0.0, 38.0));
        assert_eq!((occ2[1].row, occ2[1].col, occ2[1].x, occ2[1].y), (0, 1, 667.0, 38.0));

        // 5 apps -> row 0 full (5x1)
        let (c5, r5, occ5, emp5) = compute_multi_grid_plan(layout, 5);
        assert_eq!((c5, r5, occ5.len(), emp5.len()), (5, 1, 5, 0));
        assert_eq!((occ5[4].row, occ5[4].col), (0, 4));

        // 6 apps -> wraps to row 1 col 0 (5x2, 4 empty cells masked)
        let (c6, r6, occ6, emp6) = compute_multi_grid_plan(layout, 6);
        assert_eq!((c6, r6, occ6.len(), emp6.len()), (5, 2, 6, 4));
        assert_eq!((occ6[5].row, occ6[5].col, occ6[5].x, occ6[5].y), (1, 0, 0.0, 1101.0));
    }

    #[test]
    fn aligns_portrait_phone_slot_height_to_phone_aspect_ratio() {
        let layout = compute_two_row_layout(0.0, 0.0, 3840.0, 2160.0, 1080, 2000);
        assert!(!layout.is_landscape);
        assert_eq!(layout.slot_w, 960.0);
        // 960 / (1080/2000) = 1778px tall so Electron apps match the phone's exact portrait aspect ratio
        assert_eq!(layout.slot_h, 1778.0);
        assert_eq!(layout.rows, 1);
        assert_eq!(layout.cols_per_row, 3);
    }
}
