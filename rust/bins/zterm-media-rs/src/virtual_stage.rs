use std::collections::HashMap;
use std::time::Duration;
use zterm_capture_vt::VirtualDisplay;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct VirtualStageInfo {
    pub display_id: u32,
    pub x: f64,
    pub y: f64,
    pub logical_w: f64,
    pub logical_h: f64,
    pub width_px: u32,
    pub height_px: u32,
    pub ppi: f64,
    pub hi_dpi: bool,
}

#[derive(Debug, Clone, Copy)]
struct StagedWindowOriginal {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// Manages a dedicated macOS CGVirtualDisplay stage for remote-window streaming.
///
/// Lifecycle:
/// 1. Created lazily on the first app-window stream start, sized and scaled
///    to match the primary client's resolution and PPI/HiDPI profile.
/// 2. Secondary client devices reuse the same VirtualDisplay and share its
///    single hardware encoder (1-to-N fan-out).
/// 3. Each streamed app window is moved onto the VirtualDisplay once (recording
///    its original display position & size). Subsequent switches between already-
///    staged apps only raise/focus the target app (~15-50ms, zero SCStream rebuild).
/// 4. When the last virtual-stage subscriber disconnects (or on process shutdown),
///    every staged window is restored to its original display position & size
///    BEFORE the VirtualDisplay is destroyed.
pub(crate) struct VirtualStageManager {
    display: Option<VirtualDisplay>,
    info: Option<VirtualStageInfo>,
    staged_windows: HashMap<(i32, u32), StagedWindowOriginal>,
}

impl VirtualStageManager {
    pub(crate) fn new() -> Self {
        Self {
            display: None,
            info: None,
            staged_windows: HashMap::new(),
        }
    }

    pub(crate) fn is_enabled() -> bool {
        if !cfg!(target_os = "macos") {
            return false;
        }
        std::env::var("ZTERM_VIRTUAL_STAGE")
            .ok()
            .as_deref()
            != Some("0")
    }

    pub(crate) fn current_stage(&self) -> Option<VirtualStageInfo> {
        self.info
    }

    pub(crate) fn staged_window_count(&self) -> usize {
        self.staged_windows.len()
    }

    /// Ensures the VirtualDisplay exists and has valid WindowServer bounds.
    /// If a stage is already active, reuses it (refreshes bounds) so secondary
    /// clients share the primary device's stage without recreating it.
    pub(crate) fn ensure_stage(
        &mut self,
        width_px: u32,
        height_px: u32,
        ppi: f64,
        hi_dpi: bool,
    ) -> Option<VirtualStageInfo> {
        if let (Some(vdisp), Some(mut info)) = (self.display.as_ref(), self.info) {
            if let Some(b) = vdisp.bounds() {
                if b.width >= 320.0 && b.height >= 240.0 {
                    info.x = b.x;
                    info.y = b.y;
                    info.logical_w = b.width;
                    info.logical_h = b.height;
                    self.info = Some(info);
                }
            }
            return Some(info);
        }

        let w = width_px.clamp(640, 3840) & !1;
        let h = height_px.clamp(480, 2160) & !1;
        let vdisp = VirtualDisplay::create(w, h, ppi, hi_dpi, 60)?;
        let display_id = vdisp.display_id();

        // Wait up to 750ms for WindowServer to publish the new virtual display's geometry.
        let mut resolved = None;
        for _ in 0..25 {
            if let Some(b) = vdisp.bounds() {
                if b.width >= 320.0 && b.height >= 240.0 {
                    resolved = Some(b);
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(30));
        }

        let bounds = match resolved {
            Some(b) => b,
            None => {
                tracing::warn!(
                    display_id,
                    width_px = w,
                    height_px = h,
                    "CGVirtualDisplay created but WindowServer did not report valid bounds in time"
                );
                drop(vdisp);
                return None;
            }
        };

        let info = VirtualStageInfo {
            display_id,
            x: bounds.x,
            y: bounds.y,
            logical_w: bounds.width,
            logical_h: bounds.height,
            width_px: w,
            height_px: h,
            ppi,
            hi_dpi,
        };
        tracing::info!(
            display_id = info.display_id,
            x = info.x,
            y = info.y,
            logical_w = info.logical_w,
            logical_h = info.logical_h,
            width_px = info.width_px,
            height_px = info.height_px,
            ppi = info.ppi,
            hi_dpi = info.hi_dpi,
            "created CGVirtualDisplay fixed stage"
        );
        self.display = Some(vdisp);
        self.info = Some(info);
        Some(info)
    }

    /// Moves `(pid, window_id)` onto the VirtualDisplay (recording its original
    /// display bounds if not yet staged) and focuses it. If already staged,
    /// performs an instant focus-only switch.
    pub(crate) fn stage_and_focus_window(&mut self, pid: i32, window_id: u32) -> bool {
        let Some(stage) = self.info else {
            return false;
        };
        if pid <= 0 || window_id == 0 {
            return false;
        }
        let key = (pid, window_id);
        if self.staged_windows.contains_key(&key) {
            let focused = zterm_input::focus_app_window(pid);
            tracing::info!(
                pid,
                window_id,
                display_id = stage.display_id,
                focused,
                "instant virtual-stage focus switch (already staged)"
            );
            return focused;
        }

        if let Some((ox, oy, ow, oh)) = zterm_input::get_window_bounds(window_id) {
            self.staged_windows.insert(
                key,
                StagedWindowOriginal {
                    x: ox,
                    y: oy,
                    w: ow,
                    h: oh,
                },
            );
            tracing::info!(
                pid,
                window_id,
                orig_x = ox,
                orig_y = oy,
                orig_w = ow,
                orig_h = oh,
                stage_x = stage.x,
                stage_y = stage.y,
                stage_w = stage.logical_w,
                stage_h = stage.logical_h,
                "moving app window onto virtual display stage"
            );
        }

        let moved = zterm_input::set_window_bounds(
            pid,
            stage.x,
            stage.y,
            stage.logical_w,
            stage.logical_h,
        );
        let focused = zterm_input::focus_app_window(pid);
        moved || focused
    }

    /// Restores every staged window back to its original physical display
    /// position & size, then destroys the VirtualDisplay.
    pub(crate) fn release_stage(&mut self) {
        let staged = std::mem::take(&mut self.staged_windows);
        let info = self.info.take();
        let display = self.display.take();

        if !staged.is_empty() {
            tracing::info!(
                restored_count = staged.len(),
                display_id = info.map(|i| i.display_id).unwrap_or(0),
                "restoring staged app windows to original positions before destroying virtual display"
            );
            for ((pid, window_id), orig) in staged {
                let ok = zterm_input::set_window_bounds(pid, orig.x, orig.y, orig.w, orig.h);
                tracing::info!(
                    pid,
                    window_id,
                    orig_x = orig.x,
                    orig_y = orig.y,
                    orig_w = orig.w,
                    orig_h = orig.h,
                    ok,
                    "restored staged app window"
                );
            }
            // Give WindowServer a moment to commit AX moves before tearing down the virtual display.
            std::thread::sleep(Duration::from_millis(80));
        }

        if let Some(vdisp) = display {
            tracing::info!(
                display_id = vdisp.display_id(),
                "destroying CGVirtualDisplay fixed stage"
            );
            drop(vdisp);
        }
    }
}

impl Drop for VirtualStageManager {
    fn drop(&mut self) {
        if self.display.is_some() || !self.staged_windows.is_empty() {
            self.release_stage();
        }
    }
}
