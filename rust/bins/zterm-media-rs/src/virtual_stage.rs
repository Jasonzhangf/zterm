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
    // Always fill the full upper/lower half of the screen height so both rows
    // span top-to-bottom uniformly.
    let slot_h = ((usable_h - TILE_GAP) / 2.0).floor().max(240.0);

    let req_w = width_px.max(320) as f64;
    let req_h = height_px.max(240) as f64;
    let proportional_w = ((req_w / req_h) * slot_h).round();
    let min_w = MIN_UNIFORM_SLOT_W.min(usable_w);
    let slot_w = proportional_w.clamp(min_w, usable_w);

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
        rows: 2,
    }
}

pub(crate) fn compute_slot_rect(layout: DesktopStageLayout, slot_index: usize) -> StageSlotRect {
    // Fill upper/lower 2-row pairs column-by-column:
    // index 0 -> (row 0, col 0), index 1 -> (row 1, col 0),
    // index 2 -> (row 0, col 1), index 3 -> (row 1, col 1), ...
    let row = slot_index % layout.rows;
    let col = (slot_index / layout.rows) % layout.cols_per_row;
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
        if !cfg!(target_os = "macos") {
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

    /// Initializes the 2-row layout on the main physical display if not already active.
    pub(crate) fn ensure_stage(
        &mut self,
        width_px: u32,
        height_px: u32,
    ) -> Option<DesktopStageLayout> {
        if let Some(existing) = self.layout {
            return Some(existing);
        }
        let (mx, my, mw, mh) = zterm_input::main_display_bounds()?;
        let layout = compute_two_row_layout(mx, my, mw, mh, width_px, height_px);
        tracing::info!(
            main_x = layout.main_x,
            main_y = layout.main_y,
            main_w = layout.main_w,
            main_h = layout.main_h,
            slot_w = layout.slot_w,
            slot_h = layout.slot_h,
            cols_per_row = layout.cols_per_row,
            rows = layout.rows,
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
        if let Some(entry) = self.staged_windows.get(&key) {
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
        let layout = compute_two_row_layout(0.0, 0.0, 3840.0, 2160.0, 1504, 1920);
        assert_eq!(layout.rows, 2);
        assert_eq!(layout.slot_w, 960.0);
        assert_eq!(layout.slot_h, 1055.0);
        assert_eq!(layout.cols_per_row, 3);

        let s0 = compute_slot_rect(layout, 0);
        assert_eq!((s0.row, s0.col, s0.x, s0.y), (0, 0, 0.0, 38.0));
        let s1 = compute_slot_rect(layout, 1);
        assert_eq!((s1.row, s1.col, s1.x, s1.y), (1, 0, 0.0, 38.0 + 1055.0 + 8.0));
        let s2 = compute_slot_rect(layout, 2);
        assert_eq!((s2.row, s2.col, s2.x, s2.y), (0, 1, 960.0 + 8.0, 38.0));
        let s3 = compute_slot_rect(layout, 3);
        assert_eq!((s3.row, s3.col, s3.x, s3.y), (1, 1, 960.0 + 8.0, 38.0 + 1055.0 + 8.0));
    }
}
