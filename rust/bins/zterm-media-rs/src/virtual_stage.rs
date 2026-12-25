use crate::virtual_stage_policy::*;
use crate::media_chips::{
    stage_grid_geometry_chips, StageFontTierSpec, StageGridGeometryHotInput,
    DEFAULT_STAGE_GEOMETRY_COLD_POLICY, STAGE_FONT_TIER_TABLE,
};
use pipeline_runtime::ontology::CompositeChip as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

const TOP_MENU_MARGIN: f64 = if cfg!(target_os = "windows") { 0.0 } else { 38.0 };
const TILE_GAP: f64 = 8.0;
const MIN_WINDOW_SIZE: f64 = 120.;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn visible_windows() -> Result<Vec<(i32, u32)>, &'static str> {
    zterm_input::list_visible_app_windows(MIN_WINDOW_SIZE)
        .inspect_err(|reason| tracing::error!(reason, "cannot sample desktop windows"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StageFontTier {
    /// 1.0x standard / smallest font (default 900x1000)
    #[serde(alias = "standard", alias = "std")]
    Small,
    /// 0.8x medium font (default 720x800)
    Medium,
    /// 0.6x large font (default 540x600)
    #[serde(alias = "xlarge", alias = "xl")]
    Large,
}

impl StageFontTier {
    fn spec(self) -> &'static StageFontTierSpec {
        let idx = match self {
            Self::Small => 0,
            Self::Medium => 1,
            Self::Large => 2,
        };
        &STAGE_FONT_TIER_TABLE[idx]
    }
    pub(crate) fn from_str_lossy(raw: &str) -> Option<Self> {
        let needle = raw.trim().to_ascii_lowercase();
        [Self::Small, Self::Medium, Self::Large]
            .into_iter()
            .find(|tier| tier.spec().aliases.contains(&needle.as_str()))
    }
    pub(crate) fn wire_name(self) -> &'static str {
        self.spec().wire_name
    }
    fn default_dims(self) -> StageTierDimensions {
        let s = self.spec();
        StageTierDimensions {
            width: s.default_width,
            height: s.default_height,
        }
    }
}

fn default_atlas_primary_secondary_scaling() -> bool {
    true
}

fn round_even_scaled(base: f64, factor: f64, min: f64, max: f64) -> f64 {
    (((base * factor) / 2.0).round() * 2.0).clamp(min, max)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) struct StageTierDimensions {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "RawStageFontTierConfig")]
pub(crate) struct StageFontTierConfig {
    pub active_tier: StageFontTier,
    pub small: StageTierDimensions,
    pub medium: StageTierDimensions,
    pub large: StageTierDimensions,
    pub atlas_primary_secondary_scaling: bool,
    pub atlas_bandwidth_strategy: crate::workspace_atlas::AtlasBandwidthStrategy,
}

#[derive(Debug, Clone, Deserialize)]
struct RawStageFontTierConfig {
    active_tier: StageFontTier,
    #[serde(default)]
    small: Option<StageTierDimensions>,
    #[serde(default)]
    standard: Option<StageTierDimensions>,
    #[serde(default)]
    medium: Option<StageTierDimensions>,
    #[serde(default)]
    large: Option<StageTierDimensions>,
    #[serde(default)]
    xlarge: Option<StageTierDimensions>,
    #[serde(default = "default_atlas_primary_secondary_scaling")]
    atlas_primary_secondary_scaling: bool,
    #[serde(default)]
    atlas_bandwidth_strategy: Option<crate::workspace_atlas::AtlasBandwidthStrategy>,
}

impl From<RawStageFontTierConfig> for StageFontTierConfig {
    fn from(raw: RawStageFontTierConfig) -> Self {
        let small = raw
            .small
            .or(raw.standard)
            .unwrap_or_else(|| StageFontTier::Small.default_dims());
        let is_legacy = raw.small.is_none() && (raw.standard.is_some() || raw.xlarge.is_some());
        let (medium, large) = if is_legacy {
            (
                raw.medium
                    .or(raw.large)
                    .unwrap_or_else(|| StageFontTier::Medium.default_dims()),
                raw.xlarge
                    .unwrap_or_else(|| StageFontTier::Large.default_dims()),
            )
        } else {
            (
                raw.medium
                    .unwrap_or_else(|| StageFontTier::Medium.default_dims()),
                raw.large
                    .or(raw.xlarge)
                    .unwrap_or_else(|| StageFontTier::Large.default_dims()),
            )
        };
        let atlas_bandwidth_strategy = raw.atlas_bandwidth_strategy.unwrap_or(
            if raw.atlas_primary_secondary_scaling {
                crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryQuarter
            } else {
                crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps
            },
        );
        let spec = crate::workspace_atlas::resolve_atlas_bandwidth_strategy(atlas_bandwidth_strategy);
        Self {
            active_tier: raw.active_tier,
            small,
            medium,
            large,
            atlas_primary_secondary_scaling: spec.packing_mode
                == crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter,
            atlas_bandwidth_strategy,
        }
    }
}

impl Default for StageFontTierConfig {
    fn default() -> Self {
        Self {
            active_tier: StageFontTier::Small,
            small: StageFontTier::Small.default_dims(),
            medium: StageFontTier::Medium.default_dims(),
            large: StageFontTier::Large.default_dims(),
            atlas_primary_secondary_scaling: false,
            atlas_bandwidth_strategy: crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps,
        }
    }
}

impl StageFontTierConfig {
    /// Base 1.0x slot grid dimensions — slot coordinates NEVER change when switching font tier.
    pub(crate) fn base_slot_dimensions(&self) -> StageTierDimensions {
        self.small
    }

    /// Active window dimensions scaled by font tier (small 1.0x / medium 0.8x / large 0.6x).
    pub(crate) fn active_window_dimensions(&self) -> StageTierDimensions {
        match self.active_tier {
            StageFontTier::Small => self.small,
            StageFontTier::Medium => self.medium,
            StageFontTier::Large => self.large,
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
        StageTierDimensions {
            width: w,
            height: h,
        }
    }

    pub(crate) fn normalized(self) -> Self {
        let def = Self::default();
        let spec = crate::workspace_atlas::resolve_atlas_bandwidth_strategy(
            self.atlas_bandwidth_strategy,
        );
        Self {
            active_tier: self.active_tier,
            small: Self::clamp_dims(self.small, def.small),
            medium: Self::clamp_dims(self.medium, def.medium),
            large: Self::clamp_dims(self.large, def.large),
            atlas_primary_secondary_scaling: spec.packing_mode
                == crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter,
            atlas_bandwidth_strategy: self.atlas_bandwidth_strategy,
        }
    }

    fn config_path() -> Option<PathBuf> {
        let home = std::env::var_os("HOME")?;
        Some(
            PathBuf::from(home)
                .join(".zterm")
                .join("stage-layout-config.json"),
        )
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
    pub anchor: bool,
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
    let cold = crate::media_chips::StageGeometryColdPolicy {
        top_menu_margin: TOP_MENU_MARGIN,
        ..DEFAULT_STAGE_GEOMETRY_COLD_POLICY
    };
    let metrics = stage_grid_geometry_chips()
        .run(
            &cold,
            StageGridGeometryHotInput {
                main_w,
                main_h,
                desired_w,
                desired_h,
            },
        )
        .expect("stage_grid_geometry_chips");
    DesktopStageLayout {
        main_x,
        main_y,
        main_w,
        main_h,
        slot_w: metrics.slot_w,
        slot_h: metrics.slot_h,
        cols_per_row: metrics.cols_per_row,
        rows: metrics.rows,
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

use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) type WindowRequest = (u64, Vec<(i32, u32, String)>);

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn matches_sample(
    sample: Option<&WindowRequest>,
    epoch: u64,
    targets: &[(i32, u32, String)],
) -> bool {
    sample.is_some_and(|(version, windows)| *version == epoch && windows == targets)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn requested_surface_lost(
    requested: &[(i32, u32, String)],
    visible: &[(i32, u32)],
) -> Option<bool> {
    // A sibling or another viewer's window cannot keep this subscription alive.
    let present = requested
        .iter()
        .any(|&(pid, wid, _)| visible.contains(&(pid, wid)));
    FlagRowPolicy { rules: SURFACE_RULES }
        .decide([!requested.is_empty(), present])
        .map_err(|reason| tracing::error!(%reason, "surface availability plan rejected"))
        .ok()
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
    registry: crate::stage_fsm::StageMemory,
    // Each window is captured only once, before the first change in this session.
    desktop_before: HashMap<(i32, u32), (f64, f64, f64, f64)>,
    protected: HashSet<(i32, u32)>,
    persist_history: bool,
    pending_workspace_count: usize,
    pending_workspace_owner_conn: Option<u64>,
    pending_saved_persist_history: Option<bool>,
    pending_base_registry: Option<crate::stage_fsm::StageMemory>,
    pending_base_minimized: Option<HashSet<(i32, u32)>>,
    originally_minimized: HashSet<(i32, u32)>,
    failed_restores: HashSet<(i32, u32)>,
    applied: HashMap<(i32, u32), StageSlotRect>,
}

// Acquired under stage_transition. A pending candidate owns the undo record
// until explicit client commit, cancellation or stream teardown.
pub(crate) struct WorkspacePlacement {
    stage: std::sync::Arc<std::sync::Mutex<DesktopStageManager>>,
    registry: crate::stage_fsm::StageMemory,
    minimized: HashSet<(i32,u32)>,
    persist: bool,
    finished: bool,
}

impl WorkspacePlacement {
    #[cfg(test)]
    pub(crate) fn begin(stage: &std::sync::Arc<std::sync::Mutex<DesktopStageManager>>) -> Option<Self> {
        Self::begin_internal(stage, None)
    }

    pub(crate) fn begin_for_conn(
        stage: &std::sync::Arc<std::sync::Mutex<DesktopStageManager>>,
        conn_id: u64,
    ) -> Option<Self> {
        Self::begin_internal(stage, Some(conn_id))
    }

    fn begin_internal(
        stage: &std::sync::Arc<std::sync::Mutex<DesktopStageManager>>,
        conn_id: Option<u64>,
    ) -> Option<Self> {
        let mut manager = stage.lock().ok()?;
        let has_pending = manager.pending_workspace_count > 0;
        let has_conn = conn_id.is_some();
        let same_conn = conn_id.is_some() && manager.pending_workspace_owner_conn == conn_id;
        let action = FlagRowPolicy { rules: WORKSPACE_PLACEMENT_BEGIN_RULES }
            .decide([has_pending, has_conn, same_conn])
            .ok()?;
        let registry = manager.registry.clone();
        let minimized = manager.originally_minimized.clone();
        let persist = match action {
            WorkspacePlacementBeginAction::Reject => return None,
            WorkspacePlacementBeginAction::StartNew => {
                let saved = std::mem::replace(&mut manager.persist_history, false);
                manager.pending_workspace_count = 1;
                manager.pending_workspace_owner_conn = conn_id;
                manager.pending_saved_persist_history = Some(saved);
                manager.pending_base_registry = Some(registry.clone());
                manager.pending_base_minimized = Some(minimized.clone());
                saved
            }
            WorkspacePlacementBeginAction::JoinSameConn => {
                manager.pending_workspace_count += 1;
                manager.pending_saved_persist_history.unwrap_or(manager.persist_history)
            }
        };
        Some(Self {
            stage: stage.clone(),
            registry,
            minimized,
            persist,
            finished: false,
        })
    }

    pub(crate) fn commit(&mut self) -> Result<(), &'static str> {
        if self.finished { return Ok(()); }
        let mut manager = self.stage.lock().map_err(|_| "stage_unavailable")?;
        manager.failed_restores.clear();
        if manager.pending_workspace_count <= 1 {
            let persist = manager.pending_saved_persist_history.unwrap_or(self.persist);
            let base_apps_changed = manager
                .pending_base_registry
                .as_ref()
                .unwrap_or(&self.registry)
                .apps
                != manager.registry.apps;
            if persist && base_apps_changed {
                manager.persist_slot_history().map_err(|_| "stage_write_failed")?;
            }
            manager.pending_workspace_count = 0;
            manager.pending_workspace_owner_conn = None;
            manager.pending_saved_persist_history = None;
            manager.pending_base_registry = None;
            manager.pending_base_minimized = None;
            manager.persist_history = persist;
        } else {
            manager.pending_workspace_count -= 1;
        }
        self.finished = true;
        Ok(())
    }

    pub(crate) fn rollback(&mut self) -> Result<(), &'static str> {
        self.rollback_with(DesktopStageManager::restore_revealed)
    }

    fn rollback_with(&mut self, mut restore: impl FnMut(&mut DesktopStageManager, (i32,u32)) -> Result<(), &'static str>)
        -> Result<(), &'static str> {
        if self.finished { return Ok(()); }
        let mut manager = self.stage.lock().map_err(|_| "stage_unavailable")?;
        if manager.pending_workspace_count > 1 {
            manager.pending_workspace_count -= 1;
            self.finished = true;
            return Ok(());
        }
        // Visible windows use CaptureHere. Only windows revealed from the Dock
        // can have been moved, and their pre-move geometry belongs to this transaction.
        let base_minimized = manager.pending_base_minimized.as_ref().unwrap_or(&self.minimized);
        let revealed: Vec<_> = manager.originally_minimized.difference(base_minimized).copied().collect();
        let mut result = Ok(());
        for key in revealed {
            result = result.and(restore(&mut manager, key));
        }
        result?;
        manager.registry = manager
            .pending_base_registry
            .take()
            .unwrap_or_else(|| std::mem::take(&mut self.registry));
        manager.relayout_registry_in_memory();
        manager.pending_workspace_count = 0;
        manager.pending_workspace_owner_conn = None;
        manager.pending_base_minimized = None;
        manager.persist_history = manager.pending_saved_persist_history.take().unwrap_or(self.persist);
        self.finished = true;
        Ok(())
    }
}

impl Drop for WorkspacePlacement {
    fn drop(&mut self) {
        if let Err(reason) = self.rollback() {
            tracing::error!(reason, "workspace rollback failed");
            if let Ok(mut manager) = self.stage.lock() {
                if manager.pending_workspace_count > 1 {
                    manager.pending_workspace_count -= 1;
                } else {
                    manager.registry = manager
                        .pending_base_registry
                        .take()
                        .unwrap_or_else(|| std::mem::take(&mut self.registry));
                    manager.relayout_registry_in_memory();
                    manager.pending_workspace_count = 0;
                    manager.pending_workspace_owner_conn = None;
                    manager.pending_base_minimized = None;
                    manager.persist_history = manager.pending_saved_persist_history.take().unwrap_or(self.persist);
                }
            }
        }
    }
}

impl DesktopStageManager {
    pub(crate) fn has_pending_workspace(&self) -> bool { self.pending_workspace_count > 0 }
    pub(crate) fn is_pending_workspace_owned_by(&self, conn_id: u64) -> bool {
        self.pending_workspace_count > 0 && self.pending_workspace_owner_conn == Some(conn_id)
    }
    pub(crate) fn has_failed_restore(&self) -> bool { !self.failed_restores.is_empty() }

    fn restore_revealed(&mut self, key: (i32,u32)) -> Result<(), &'static str> {
        #[cfg(target_os = "macos")]
        {
            let (pid,wid) = key;
            self.restore_with(key, || zterm_input::get_window_bounds(wid),
                |(x,y,w,h)| Self::apply_bounds_os(pid,wid,StageSlotRect {x,y,w,h,row:0,col:0}),
                // set_window_minimized verifies both AXMinimized on this exact window
                // and disappearance of its WindowServer surface before returning true.
                || zterm_input::set_window_minimized(pid,wid,true),
                std::time::Duration::from_millis(300))
        }
        #[cfg(not(target_os = "macos"))]
        { let _ = key; Err("unsupported_dock_restore") }
    }

    #[cfg(target_os = "macos")]
    fn restore_with(
        &mut self,
        key: (i32,u32),
        mut read: impl FnMut() -> Option<(f64,f64,f64,f64)>,
        _write: impl FnOnce((f64,f64,f64,f64)) -> bool,
        minimize: impl FnOnce() -> bool,
        _timeout: std::time::Duration,
    ) -> Result<(), &'static str> {
        if read().is_none() {
            // The window no longer exists in WindowServer; purge stale tracking so it cannot poison future layouts.
            self.desktop_before.remove(&key);
            self.originally_minimized.remove(&key);
            self.failed_restores.remove(&key);
            self.applied.remove(&key);
            self.app_registry.remove(&key);
            return Ok(());
        }
        // Keep virtual-stage window bounds remembered instead of moving windows back to desktop;
        // perform best-effort minimize on rollback without blocking or poisoning future layouts.
        if !minimize() {
            tracing::warn!(?key, "best-effort minimize during rollback returned false");
        }
        self.desktop_before.remove(&key);
        self.originally_minimized.remove(&key);
        self.failed_restores.remove(&key);
        self.applied.remove(&key);
        self.app_registry.remove(&key);
        Ok(())
    }
    fn slot_history_path() -> Option<std::path::PathBuf> {
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
        Some(
            std::path::PathBuf::from(home)
                .join(".zterm")
                .join("stage-slot-history.json"),
        )
    }

    fn load_slot_history() -> crate::stage_fsm::StageMemory {
        let Some(path) = Self::slot_history_path() else {
            return Default::default();
        };
        let raw = match std::fs::read(&path) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Default::default(),
            Err(e) => {
                tracing::error!(%e, "cannot read stage registrations");
                return Default::default();
            }
        };
        serde_json::from_slice(&raw)
            .or_else(|_| {
                serde_json::from_slice(&raw).map(crate::stage_fsm::StageMemory::from_legacy)
            })
            .unwrap_or_else(|e| {
                tracing::error!(%e, "invalid stage registrations");
                Default::default()
            })
    }

    fn save_slot_history(&self) {
        if !self.persist_history {
            return;
        }
        if let Err(e) = self.persist_slot_history() {
            tracing::error!(%e, "cannot persist stage registrations");
        }
    }

    fn persist_slot_history(&self) -> std::io::Result<()> {
        let path = Self::slot_history_path().ok_or_else(|| std::io::Error::other("missing home for stage registrations"))?;
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let save = || -> std::io::Result<()> {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&tmp, serde_json::to_vec(&self.registry)?)?;
            std::fs::rename(&tmp, &path)
        };
        save()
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

    fn app_key(entry: &GlobalAppWindowEntry) -> String {
        if entry.app_name.is_empty() {
            format!("pid:{}", entry.pid)
        } else {
            entry.app_name.clone()
        }
    }

    pub(crate) fn reset_manual_positions(&mut self) {
        self.desktop_before.retain(|key,_| self.failed_restores.contains(key));
        self.originally_minimized.retain(|key| self.failed_restores.contains(key));
    }

    pub(crate) fn new() -> Self {
        Self {
            config: StageFontTierConfig::load_persisted(),
            layout: None,
            app_registry: HashMap::new(),
            registry: Self::load_slot_history(),
            desktop_before: HashMap::new(),
            protected: HashSet::new(),
            persist_history: true,
            pending_workspace_count: 0,
            pending_workspace_owner_conn: None,
            pending_saved_persist_history: None,
            pending_base_registry: None,
            pending_base_minimized: None,
            failed_restores: HashSet::new(),
            originally_minimized: HashSet::new(),
            applied: HashMap::new(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_test_layout(
        layout: DesktopStageLayout,
        config: StageFontTierConfig,
    ) -> Self {
        Self {
            config: config.normalized(),
            layout: Some(layout),
            app_registry: HashMap::new(),
            registry: Default::default(),
            desktop_before: HashMap::new(),
            protected: HashSet::new(),
            persist_history: false,
            pending_workspace_count: 0,
            pending_workspace_owner_conn: None,
            pending_saved_persist_history: None,
            pending_base_registry: None,
            pending_base_minimized: None,
            failed_restores: HashSet::new(),
            originally_minimized: HashSet::new(),
            applied: HashMap::new(),
        }
    }

    pub(crate) fn is_enabled() -> bool {
        if !cfg!(any(target_os = "macos", target_os = "windows")) {
            return false;
        }
        std::env::var("ZTERM_DESKTOP_STAGE").ok().as_deref() != Some("0")
    }

    pub(crate) fn font_tier_config(&self) -> &StageFontTierConfig {
        &self.config
    }

    pub(crate) fn staged_window_count(&self) -> usize {
        self.app_registry
            .iter()
            .filter(|(key, e)| e.slot_index.is_some() || self.protected.contains(*key))
            .count()
    }

    /// Initializes or refreshes the stage layout from the host main physical display
    /// and the daemon's base (1.0x small) slot dimensions so slot coordinates remain fixed
    /// across font-tier switches.
    pub(crate) fn ensure_stage(&mut self) -> Option<DesktopStageLayout> {
        let (mx, my, mw, mh) = zterm_input::main_display_bounds()?;
        let dims = self.config.base_slot_dimensions();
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
            atlas_primary_secondary_scaling = self.config.atlas_primary_secondary_scaling,
            "initialized daemon-owned 10:12 desktop stage"
        );
        self.layout = Some(desired);
        Some(desired)
    }

    /// Computes the window target rect inside a fixed slot cell: slot origin `(x, y)` never
    /// moves, while window `(w, h)` scales with the active font tier (`1.0x / 0.8x / 0.6x`).
    pub(crate) fn window_rect_for_slot(&self, slot_rect: StageSlotRect) -> StageSlotRect {
        let active = self.config.active_window_dimensions();
        StageSlotRect {
            w: active.width.min(slot_rect.w).max(MIN_WINDOW_SIZE),
            h: active.height.min(slot_rect.h).max(MIN_WINDOW_SIZE),
            ..slot_rect
        }
    }

    /// Updates the daemon-synced font tier, optional custom pixel dimensions, and optional
    /// global primary/secondary atlas scaling policy, persists to `~/.zterm/stage-layout-config.json`,
    /// preserves slot coordinates unless `small` (1.0x base) changed, and re-applies scaled window
    /// bounds in-place (returning changed `(pid, wid, x, y, w, h)`).
    pub(crate) fn update_font_tier_config(
        &mut self,
        tier: Option<StageFontTier>,
        small: Option<StageTierDimensions>,
        medium: Option<StageTierDimensions>,
        large: Option<StageTierDimensions>,
        atlas_primary_secondary_scaling: Option<bool>,
        atlas_bandwidth_strategy: Option<crate::workspace_atlas::AtlasBandwidthStrategy>,
    ) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        let prev_small = self.config.small;
        let prev_tier = self.config.active_tier;
        let mut next = self.config.clone();
        if let Some(t) = tier {
            next.active_tier = t;
        }
        if let Some(d) = small {
            next.small = d;
            if medium.is_none() {
                next.medium = StageTierDimensions {
                    width: round_even_scaled(d.width, 0.8, 240.0, 2400.0),
                    height: round_even_scaled(d.height, 0.8, 288.0, 2880.0),
                };
            }
            if large.is_none() {
                next.large = StageTierDimensions {
                    width: round_even_scaled(d.width, 0.6, 240.0, 2400.0),
                    height: round_even_scaled(d.height, 0.6, 288.0, 2880.0),
                };
            }
        }
        if let Some(d) = medium {
            next.medium = d;
        }
        if let Some(d) = large {
            next.large = d;
        }
        if let Some(strategy) = atlas_bandwidth_strategy {
            let spec = crate::workspace_atlas::resolve_atlas_bandwidth_strategy(strategy);
            next.atlas_bandwidth_strategy = strategy;
            next.atlas_primary_secondary_scaling = spec.packing_mode
                == crate::workspace_atlas::AtlasPackingMode::PrimaryPlusQuarter;
        } else if let Some(scaling) = atlas_primary_secondary_scaling {
            next.atlas_primary_secondary_scaling = scaling;
            next.atlas_bandwidth_strategy = if scaling {
                crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryQuarter
            } else {
                crate::workspace_atlas::AtlasBandwidthStrategy::UniformNative
            };
        }
        self.config = next.normalized();
        self.config.save_persisted();
        let geometry_changed = self.config.small != prev_small
            || self.config.active_tier != prev_tier
            || medium.is_some()
            || large.is_some();
        if !geometry_changed && self.layout.is_some() {
            return Vec::new();
        }
        if self.config.small != prev_small || self.layout.is_none() {
            self.layout = None;
            if self.ensure_stage().is_none() {
                return Vec::new();
            }
        }
        self.relayout_by_priority()
    }

    fn apply_bounds_os(pid: i32, window_id: u32, rect: StageSlotRect) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        return zterm_input::set_window_bounds_for_window(
            pid, window_id, rect.x, rect.y, rect.w, rect.h,
        );
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            let _ = window_id;
            zterm_input::set_window_bounds(pid, rect.x, rect.y, rect.w, rect.h)
        }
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
        Self::apply_bounds_os(pid, window_id, rect)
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

    // Infer ownership only once, before the first write of the new registration table.
    fn migrate_visible(&mut self, layout: DesktopStageLayout) {
        let Some(legacy) = self.registry.legacy.take() else {
            return;
        };
        let mut anchors = Vec::new();
        for entry in self.app_registry.values() {
            let name = Self::app_key(entry);
            let Some(old) = legacy.get(&name) else {
                continue;
            };
            for i in 0..layout.max_capacity() {
                let r = compute_slot_rect(layout, i).unwrap();
                if (entry.current_x - r.x).abs() <= 4. && (entry.current_y - r.y).abs() <= 4. {
                    anchors.push((i != *old, i, name));
                    break;
                }
            }
        }
        anchors.sort();
        // Legacy names without a window are preferences, not active owners.
        // Never let them force eviction of an actual on-grid window.
        if !anchors.is_empty() {
            self.registry.apps.retain(|name, _| {
                self.app_registry
                    .values()
                    .any(|e| Self::app_key(e) == *name)
            });
        }
        let mut taken = HashSet::new();
        let mut anchored = HashSet::new();
        for (_, slot, name) in anchors {
            if taken.contains(&slot) || !anchored.insert(name.clone()) {
                continue;
            }
            taken.insert(slot);
            self.registry.apps.retain(|_, r| r.slot != slot);
            self.registry.apps.insert(
                name,
                crate::stage_fsm::Registration {
                    slot,
                    uses: 0,
                    last_use: 0,
                },
            );
        }
    }

    pub(crate) fn assign_or_evict_slot_in_memory(
        &mut self,
        pid: i32,
        window_id: u32,
        protected: &HashSet<(i32, u32)>,
    ) -> Option<(usize, StageSlotRect, Option<(i32, u32)>)> {
        let layout = self.layout?;
        let key = (pid, window_id);
        self.register_window_if_missing(
            pid,
            window_id,
            (layout.main_x, layout.main_y, layout.slot_w, layout.slot_h),
        );
        let app = Self::app_key(&self.app_registry[&key]);
        self.migrate_visible(layout);
        let reserved = protected
            .iter()
            .chain(&self.protected)
            .filter_map(|k| self.app_registry.get(k).map(Self::app_key))
            .collect();
        let visible = self
            .app_registry
            .iter()
            .map(|(_, e)| Self::app_key(e))
            .collect();
        let (slot, removed) =
            self.registry
                .assign_or_evict(&app, layout.max_capacity(), &reserved, &visible)?;
        let rect = compute_slot_rect(layout, slot)?;
        let mut victim = None;
        for (&k, entry) in &mut self.app_registry {
            let name = Self::app_key(entry);
            if removed.as_ref() == Some(&name) {
                entry.slot_index = None;
                victim = Some(k);
            } else if name == app {
                entry.slot_index = Some(slot);
                entry.last_used_seq = self.registry.sequence;
            }
        }
        Some((slot, rect, victim))
    }

    #[cfg(test)]
    fn stage_and_focus_window(&mut self, pid: i32, wid: u32) -> Option<StageSlotRect> {
        let target = [(pid, wid, String::new())];
        self.stage_selected_windows(&target, &target)?
            .slots
            .first()
            .map(|s| s.slot)
    }

    fn relayout_registry_in_memory(&mut self) -> Vec<(i32, u32, StageSlotRect)> {
        let Some(layout) = self.layout else {
            return Vec::new();
        };
        let mut placed = Vec::new();
        for entry in self.app_registry.values_mut() {
            let row = self.registry.apps.get(&Self::app_key(entry));
            entry.slot_index = row.map(|r| r.slot).filter(|&s| s < layout.max_capacity());
            if let Some(slot) = entry.slot_index {
                let rect = compute_slot_rect(layout, slot).expect("registered slot in grid");
                entry.last_used_seq = row.unwrap().last_use;
                placed.push((entry.pid, entry.window_id, rect));
            }
        }
        placed.sort_by_key(|(p, w, r)| (r.row, r.col, *p, *w));
        placed
    }

    pub(crate) fn relayout_by_priority(&mut self) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        // Only an explicit layout command can allocate the whole visible desktop.
        let mut visible: Vec<_> = self.app_registry.keys().copied().collect();
        visible.sort();
        let mut reserved = self.protected.clone();
        for &key in &visible {
            if self
                .registry
                .apps
                .contains_key(&Self::app_key(&self.app_registry[&key]))
            {
                reserved.insert(key);
            }
        }
        for key in visible {
            if !self
                .registry
                .apps
                .contains_key(&Self::app_key(&self.app_registry[&key]))
                && self
                    .assign_or_evict_slot_in_memory(key.0, key.1, &reserved)
                    .is_some()
            {
                reserved.insert(key);
            }
        }
        self.save_slot_history();
        self.applied.clear();
        self.reset_manual_positions();
        let mut updates = Vec::new();
        for (pid, wid, rect) in self.relayout_registry_in_memory() {
            let scaled = self.window_rect_for_slot(rect);
            Self::apply_bounds_os_if_needed(pid, wid, scaled);
            if let Some((x, y, w, h)) = zterm_input::get_window_bounds(wid) {
                updates.push((pid, wid, x, y, w, h));
            }
        }
        updates
    }

    /// Continuous monitor operator: polls real OS bounds for every staged window and
    /// updates `app_registry` whenever position or size changes (> 1px).
    /// Returns changed `(pid, window_id, x, y, w, h)` so active encoders update `sourceRect`.
    pub(crate) fn poll_and_sync_bounds(&mut self) -> Vec<(i32, u32, f64, f64, f64, f64)> {
        let mut updates = Vec::new();
        for (&(pid, wid), entry) in &mut self.app_registry {
            if let Some((ax, ay, aw, ah)) = zterm_input::get_window_bounds(wid) {
                if aw < MIN_WINDOW_SIZE || ah < MIN_WINDOW_SIZE {
                    continue;
                }
                {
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

    pub(crate) fn sync_visible_windows(
        &mut self,
        visible: &[(i32, u32)],
        active: &[(i32, u32)],
    ) -> bool {
        if active.is_empty() || visible.is_empty() || self.layout.is_none() {
            return true;
        }
        self.observe_visible(visible, active.iter().copied().collect())
    }

    pub(crate) fn observe_visible(
        &mut self,
        visible: &[(i32, u32)],
        protected: HashSet<(i32, u32)>,
    ) -> bool {
        self.observe_with_rules(visible, protected, CELL_RULES)
            .is_some()
    }

    fn observe_with_rules(
        &mut self,
        visible: &[(i32, u32)],
        protected: HashSet<(i32, u32)>,
        rules: &[FlagRow<bool, 2>],
    ) -> Option<()> {
        // Resolve the complete boolean domain before touching window or slot state.
        let policy = FlagRowPolicy { rules };
        let mut claims = [[false; 2]; 2];
        for registered in [false, true] {
            for taken in [false, true] {
                claims[registered as usize][taken as usize] = policy
                    .decide([registered, taken])
                    .map_err(|reason| tracing::error!(%reason, "live cell plan rejected"))
                    .ok()?;
            }
        }
        self.protected = protected;
        let present: HashSet<_> = visible.iter().copied().collect();
        self.applied
            .retain(|k, _| present.contains(k) || self.protected.contains(k));
        self.app_registry
            .retain(|k, _| present.contains(k) || self.protected.contains(k));
        for &(pid, wid) in visible {
            self.register_window_if_missing(pid, wid, (0.0, 0.0, 0.0, 0.0));
        }
        if let Some(layout) = self.layout {
            self.migrate_visible(layout);
            self.sync_live_cells(layout, &present, claims);
        }
        Some(())
    }

    // Read the complete desktop before changing ownership. A swap must not
    // erase the second owner's history while the first owner is being updated.
    fn sync_live_cells(
        &mut self,
        layout: DesktopStageLayout,
        present: &HashSet<(i32, u32)>,
        claims: [[bool; 2]; 2],
    ) {
        let mut anchors = Vec::new();
        for key in present {
            let entry = &self.app_registry[key];
            let bounds = (
                entry.current_x,
                entry.current_y,
                entry.current_w,
                entry.current_h,
            );
            if let Some(slot) = (0..layout.max_capacity()).find(|&slot| {
                compute_slot_rect(layout, slot)
                    .is_some_and(|cell| Self::fits_cell(layout, cell, bounds))
            }) {
                let name = Self::app_key(entry);
                let retained = self
                    .registry
                    .apps
                    .get(&name)
                    .is_some_and(|r| r.slot == slot);
                anchors.push((!retained, slot, name));
            }
        }
        anchors.sort();
        let mut occupied = HashSet::new();
        let mut owners = HashMap::new();
        for (_, slot, name) in anchors {
            let taken = occupied.contains(&slot);
            let registered = owners.contains_key(&name);
            if claims[registered as usize][taken as usize] {
                occupied.insert(slot);
                owners.insert(name, slot);
            }
        }
        let previous = self.registry.apps.clone();
        self.registry
            .apps
            .retain(|_, row| !occupied.contains(&row.slot));
        for (name, slot) in owners {
            let mut row = previous
                .get(&name)
                .cloned()
                .unwrap_or(crate::stage_fsm::Registration {
                    slot,
                    last_use: 0,
                    uses: 0,
                });
            row.slot = slot;
            self.registry.apps.insert(name, row);
        }
        self.relayout_registry_in_memory();
        if self.registry.apps != previous {
            self.save_slot_history();
        }
    }

    fn place_once(&mut self, key: (i32, u32), rect: StageSlotRect) -> bool {
        if !self.claim_placement(key, rect) {
            return false;
        }
        let previous = zterm_input::get_window_bounds(key.1);
        if Self::apply_bounds_os_if_needed(key.0, key.1, rect) {
            if let Some(bounds) = previous {
                self.desktop_before.entry(key).or_insert(bounds);
            }
            return true;
        }
        false
    }

    fn claim_placement(&mut self, key: (i32, u32), rect: StageSlotRect) -> bool {
        self.applied.insert(key, rect) != Some(rect)
    }

    fn cell_limits(layout: DesktopStageLayout, cell: StageSlotRect) -> (f64, f64) {
        let right = if cell.col + 1 == layout.cols_per_row {
            layout.main_x + layout.main_w
        } else {
            cell.x + cell.w + TILE_GAP / 2.
        };
        let bottom = if cell.row + 1 == layout.rows {
            layout.main_y + layout.main_h
        } else {
            cell.y + cell.h + TILE_GAP / 2.
        };
        (right, bottom)
    }

    fn fit_transfer(
        layout: DesktopStageLayout, cell: StageSlotRect,
        current: (f64, f64, f64, f64), width: f64, height: f64,
    ) -> Option<(f64, f64, f64, f64)> {
        let (x, y, _, _) = current;
        let (right, bottom) = Self::cell_limits(layout, cell);
        if !Self::fits_cell(layout, cell, current) || width <= 0. || height <= 0. {
            return None;
        }
        let scale = ((right - x) / width).min((bottom - y) / height);
        let rect = (x, y, (width * scale).floor(), (height * scale).floor());
        Self::fits_cell(layout, cell, rect).then_some(rect)
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn resize_registered(
        &self, key: (i32, u32), width: f64, height: f64,
    ) -> Option<(f64, f64, f64, f64)> {
        let layout = self.layout?;
        let entry = self.app_registry.get(&key)?;
        if entry.app_name.is_empty() {
            return None;
        }
        let registration = self.registry.apps.get(&Self::app_key(entry))?;
        let cell = compute_slot_rect(layout, registration.slot)?;
        let before = zterm_input::get_window_bounds(key.1)?;
        let (x, y, w, h) = Self::fit_transfer(layout, cell, before, width, height)?;
        if before == (x, y, w, h) {
            return Some(before);
        }
        if !zterm_input::set_window_bounds_for_window(key.0, key.1, x, y, w, h) {
            return None;
        }
        let actual = zterm_input::get_window_bounds(key.1)?;
        if !Self::fits_cell(layout, cell, actual) || actual.0 != x || actual.1 != y
            || (actual.2 - w).abs() > 1. || (actual.3 - h).abs() > 1. {
            if actual != before {
                zterm_input::set_window_bounds_for_window(key.0, key.1, x, y, before.2, before.3);
            }
            return None;
        }
        Some(actual)
    }

    fn fits_cell(
        layout: DesktopStageLayout,
        cell: StageSlotRect,
        actual: (f64, f64, f64, f64),
    ) -> bool {
        let (x, y, w, h) = actual;
        let (right, bottom) = Self::cell_limits(layout, cell);
        (x - cell.x).abs() <= 4.
            && (y - cell.y).abs() <= 4.
            && w >= MIN_WINDOW_SIZE
            && h >= MIN_WINDOW_SIZE
            && x + w <= right
            && y + h <= bottom
    }

    fn is_requested(key: (i32, u32), requested: &[(i32, u32, String)]) -> bool {
        requested.iter().any(|&(pid, wid, _)| (pid, wid) == key)
    }

    fn confirm_registered_bounds(
        layout: DesktopStageLayout,
        cell: StageSlotRect,
        key: (i32, u32),
        observed: Option<(f64, f64, f64, f64)>,
        requested: &[(i32, u32, String)],
        restore: impl FnOnce(StageSlotRect) -> Option<(f64, f64, f64, f64)>,
    ) -> Option<(f64, f64, f64, f64)> {
        use crate::media_chips::{
            registered_bounds_confirm_chips, RegisteredBoundsConfirmHotInput,
            RegisteredBoundsDisposition, DEFAULT_REGISTERED_BOUNDS_CONFIRM_COLD_POLICY,
        };
        let fits_cell = Self::fits_cell(layout, cell, observed?);
        let is_selected = Self::is_requested(key, requested);
        match registered_bounds_confirm_chips()
            .run(
                &DEFAULT_REGISTERED_BOUNDS_CONFIRM_COLD_POLICY,
                RegisteredBoundsConfirmHotInput {
                    fits_cell,
                    is_selected,
                },
            )
            .ok()?
        {
            RegisteredBoundsDisposition::AcceptObserved => observed,
            RegisteredBoundsDisposition::RestoreOnceAndVerify => {
                restore(cell).filter(|bounds| Self::fits_cell(layout, cell, *bounds))
            }
            RegisteredBoundsDisposition::RejectPlacement => None,
        }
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
                let wid = assigned[idx].0 .1;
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

    pub(crate) fn select_on_desktop(
        &mut self,
        windows: &[(i32, u32, String)],
        requested: &[(i32, u32, String)],
        shared_anchors: &[(i32, u32, String)],
        visible: &[(i32, u32)],
        protected: HashSet<(i32, u32)>,
    ) -> Option<MultiStageResult> {
        self.stage_with_rules(
            windows,
            requested,
            shared_anchors,
            Some((visible, protected)),
            WINDOW_RULES,
        )
    }

    #[cfg(test)]
    fn stage_selected_windows(
        &mut self,
        windows: &[(i32, u32, String)],
        requested: &[(i32, u32, String)],
    ) -> Option<MultiStageResult> {
        self.stage_with_rules(windows, requested, &[], None, WINDOW_RULES)
    }

    pub(crate) fn observe_page(
        &mut self,
        windows: &[(i32, u32, String)],
        existing: &[(i32, u32, String)],
    ) -> Option<MultiStageResult> {
        self.stage_with_rules(windows, &[], existing, None, WINDOW_RULES)
    }

    fn matches_registered_slot(&self, key: (i32, u32), wid: u32) -> bool {
        let Some(layout) = self.layout else {
            return false;
        };
        let Some((ax, ay, aw, ah)) = zterm_input::get_window_bounds(wid) else {
            return false;
        };
        let Some(entry) = self.app_registry.get(&key) else {
            return false;
        };
        let Some(reg) = self.registry.apps.get(&Self::app_key(entry)) else {
            return false;
        };
        let Some(cell) = compute_slot_rect(layout, reg.slot) else {
            return false;
        };
        (ax - cell.x).abs() <= 4.0
            && (ay - cell.y).abs() <= 4.0
            && (aw - cell.w).abs() <= 4.0
            && (ah - cell.h).abs() <= 4.0
    }

    fn stage_with_rules(
        &mut self,
        windows: &[(i32, u32, String)],
        requested: &[(i32, u32, String)],
        existing: &[(i32, u32, String)],
        desktop: Option<(&[(i32, u32)], HashSet<(i32, u32)>)>,
        rules: &[FlagRow<StreamPlacement, 2>],
    ) -> Option<MultiStageResult> {
        self.layout?;
        let active_protected: HashSet<(i32, u32)> = desktop
            .as_ref()
            .map(|(_, p)| p.clone())
            .unwrap_or_default();
        let valid: Vec<_> = windows
            .iter()
            .filter(|(p, w, _)| *p > 0 && *w != 0)
            .cloned()
            .collect();
        let mut minimized_requested: HashSet<(i32, u32)> = HashSet::new();
        let plans = valid
            .iter()
            .map(|(p, w, _)| {
                let key = (*p, *w);
                let selected = Self::is_requested(key, requested);
                let is_minimized = selected && zterm_input::get_window_bounds(*w).is_none();
                if is_minimized {
                    minimized_requested.insert(key);
                }
                let place = selected && !self.matches_registered_slot(key, *w);
                FlagRowPolicy { rules }
                    .decide([selected, place])
                    .map(|op| (key, op))
            })
            .collect::<Result<HashMap<_, _>, _>>()
            .map_err(|reason| tracing::error!(%reason, "window plan rejected"))
            .ok()?;
        if requested
            .iter()
            .any(|(p, w, _)| !plans.contains_key(&(*p, *w)))
        {
            return None;
        }
        if let Some((visible, protected)) = desktop {
            self.observe_with_rules(visible, protected, CELL_RULES)?;
        }
        #[cfg(not(target_os = "macos"))]
        {
            self.execute_stage(&valid, requested, existing, &plans, &active_protected)
        }
        #[cfg(target_os = "macos")]
        {
            let mut revealed = HashSet::new();
            let result = (|| {
                // Only explicit selections may wake a Dock window. A minimized
                // surface has no CG owner or bounds until the animation finishes.
                for &(pid, wid, _) in requested {
                    if !minimized_requested.contains(&(pid, wid)) {
                        continue;
                    }
                    if !zterm_input::set_window_minimized(pid, wid, false) {
                        if zterm_input::get_window_bounds(wid).is_some() {
                            tracing::warn!(
                                pid,
                                wid,
                                "set_window_minimized returned false but live window bounds exist; continuing"
                            );
                        } else {
                            tracing::warn!(pid, wid, "selected window did not leave Dock");
                            return None;
                        }
                    }
                    let mut settled_before = zterm_input::get_window_bounds(wid);
                    for _ in 0..15 {
                        if settled_before.is_some() {
                            break;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(20));
                        settled_before = zterm_input::get_window_bounds(wid);
                    }
                    let key = (pid, wid);
                    revealed.insert(key);
                    let before = settled_before?;
                    self.desktop_before.entry(key).or_insert(before);
                    self.applied.remove(&key);
                    self.app_registry.remove(&key);
                    zterm_input::get_window_owner_name(wid)?;
                }
                self.execute_stage(&valid, requested, existing, &plans, &active_protected)
            })();
            if result.is_some() {
                self.originally_minimized.extend(revealed);
            } else {
                for &key in &revealed {
                    if let Err(reason) = self.restore_revealed(key) {
                        tracing::warn!(?key, reason, "could not restore revealed window");
                    }
                }
            }
            result
        }
    }

    fn execute_stage(
        &mut self,
        valid: &[(i32, u32, String)],
        requested: &[(i32, u32, String)],
        existing: &[(i32, u32, String)],
        plans: &HashMap<(i32, u32), StreamPlacement>,
        active_protected: &HashSet<(i32, u32)>,
    ) -> Option<MultiStageResult> {
        let layout = self.layout?;
        let first = requested.first().or_else(|| valid.first())?;
        let (first_pid, first_wid, _) = first;
        for &(p, w, _) in valid {
            self.register_window_if_missing(p, w, (0., 0., 0., 0.));
        }
        let protected: HashSet<(i32, u32)> = active_protected
            .iter()
            .copied()
            .chain(requested.iter().map(|&(p, w, _)| (p, w)))
            .collect();
        let mut selected = HashSet::new();
        let before = self.registry.clone();
        let mut assigned = Vec::new();
        let mut moved = false;
        for (pid, wid, tid) in valid {
            let key = (*pid, *wid);
            let name = Self::app_key(&self.app_registry[&key]);
            let mode = plans[&key];
            let rect = match mode {
                StreamPlacement::PlaceSelected => {
                    let Some((_, rect, _)) =
                        self.assign_or_evict_slot_in_memory(*pid, *wid, &protected)
                    else {
                        self.registry = before;
                        self.relayout_registry_in_memory();
                        return None;
                    };
                    rect
                }
                StreamPlacement::CaptureHere | StreamPlacement::Observe => {
                    let Some((x, y, w, h)) = zterm_input::get_window_bounds(*wid) else {
                        if mode == StreamPlacement::Observe {
                            continue;
                        }
                        return None;
                    };
                    if w < MIN_WINDOW_SIZE
                        || h < MIN_WINDOW_SIZE
                        || x < layout.main_x
                        || y < layout.main_y
                        || x + w > layout.main_x + layout.main_w
                        || y + h > layout.main_y + layout.main_h
                    {
                        if mode == StreamPlacement::Observe {
                            continue;
                        }
                        return None;
                    }
                    let cell = self
                        .registry
                        .apps
                        .get(&name)
                        .and_then(|r| compute_slot_rect(layout, r.slot));
                    let (row, col) = cell.map(|c| (c.row, c.col)).unwrap_or((0, 0));
                    StageSlotRect {
                        x,
                        y,
                        w,
                        h,
                        row,
                        col,
                    }
                }
            };
            assigned.push(((*pid, *wid, tid.clone()), rect));
        }
        if assigned.is_empty() {
            return None;
        }
        for ((pid, wid, _), rect) in &assigned {
            if plans[&(*pid, *wid)] == StreamPlacement::PlaceSelected {
                self.applied.remove(&(*pid, *wid));
                moved |= self.place_once((*pid, *wid), *rect);
            }
        }
        if moved {
            self.settle_assigned_os_bounds(&mut assigned);
        }
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        for ((pid, wid, _), actual) in &mut assigned {
            if plans[&(*pid, *wid)] != StreamPlacement::PlaceSelected {
                continue;
            }
            let cell = compute_slot_rect(layout, actual.row * layout.cols_per_row + actual.col)?;
            let bounds = Self::confirm_registered_bounds(
                layout,
                cell,
                (*pid, *wid),
                zterm_input::get_window_bounds(*wid),
                requested,
                |target| {
                    let key = (*pid, *wid);
                    tracing::info!(
                        pid,
                        wid,
                        ?target,
                        "restoring displaced window to registered cell"
                    );
                    // Invalidate only this cached placement. Keep the original
                    // desktop snapshot and the existing slot registration.
                    self.applied.remove(&key);
                    self.place_once(key, target);
                    self.settle_assigned_os_bounds(&mut [((*pid, *wid, String::new()), target)]);
                    zterm_input::get_window_bounds(*wid)
                },
            );
            if let Some(bounds) = bounds {
                (actual.x, actual.y, actual.w, actual.h) = bounds;
            } else {
                {
                    tracing::warn!(
                        pid,
                        wid,
                        "window outside registered cell, cancelling placement"
                    );
                    self.registry = before;
                    self.relayout_registry_in_memory();
                }
                return None;
            }
        }
        // A sibling may participate in input routing, never enlarge a page.
        let anchors: Vec<_> = assigned
            .iter()
            .filter_map(|((p, w, _), rect)| {
                (plans[&(*p, *w)] != StreamPlacement::Observe
                    || Self::is_requested((*p, *w), existing))
                .then_some((*p, *rect))
            })
            .collect();
        assigned.retain(|((p, _, _), r)| {
            anchors.iter().any(|(pid, a)| {
                p == pid
                    && r.x >= a.x
                    && r.y >= a.y
                    && r.x + r.w <= a.x + a.w
                    && r.y + r.h <= a.y + a.h
            })
        });
        if assigned.is_empty() {
            return None;
        }
        for ((p, w, _), _) in &assigned {
            selected.insert(Self::app_key(&self.app_registry[&(*p, *w)]));
        }
        // Stacked windows share one capture surface. Only raise the requested window.
        let is_whole_frame_fallback = selected.len() < assigned.len();
        if plans
            .get(&(*first_pid, *first_wid))
            .is_some_and(|op| *op != StreamPlacement::Observe)
        {
            if self.registry.apps != before.apps {
                self.save_slot_history();
            }
            if !self.has_pending_workspace()
                && crate::ontology::decide_host_os_focus(
                    crate::ontology::HostOsFocusTrigger::StagePlacement,
                ) == crate::ontology::HostOsFocusDecision::FocusInteractedWindow
            {
                let _ = zterm_input::focus_specific_window(*first_pid, *first_wid);
            }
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
                anchor: plans[&(*pid, *wid)] != StreamPlacement::Observe
                    || Self::is_requested((*pid, *wid), existing),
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
            x >= layout.main_x - 2.0 && y >= layout.main_y - 2.0 && x + w <= max_x && y + h <= max_y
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
            "atlasPrimarySecondaryScaling": self.config.atlas_primary_secondary_scaling,
            "atlasBandwidthStrategy": self.config.atlas_bandwidth_strategy.as_str(),
            "tiers": {
                "small": { "width": self.config.small.width, "height": self.config.small.height },
                "medium": { "width": self.config.medium.width, "height": self.config.medium.height },
                "large": { "width": self.config.large.width, "height": self.config.large.height },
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
            "registeredSlots": self.registry.apps.values().map(|r| r.slot).collect::<Vec<_>>(),
            "savedWindowCount": self.desktop_before.len(),
            "minimizedCount": 0,
        })
    }

    pub(crate) fn finish_stream_session(&mut self) {
        #[cfg(target_os = "macos")]
        for key in self.originally_minimized.clone() {
            if let Err(reason) = self.restore_revealed(key) {
                tracing::warn!(?key, reason, "retaining incomplete Dock restoration");
            }
        }
        let visible: Vec<_> = self.desktop_before.keys().copied()
            .filter(|key| !self.failed_restores.contains(key)).collect();
        for (pid,wid) in visible {
            let Some((x,y,w,h)) = self.desktop_before.remove(&(pid,wid)) else { continue };
            if zterm_input::get_window_bounds(wid).is_some() {
                Self::apply_bounds_os_if_needed(
                    pid,
                    wid,
                    StageSlotRect {
                        x,
                        y,
                        w,
                        h,
                        row: 0,
                        col: 0,
                    },
                );
            }
        }
        self.app_registry.clear();
        self.applied.clear();
        self.protected.clear();
    }
}

impl Drop for DesktopStageManager {
    fn drop(&mut self) {
        self.finish_stream_session();
    }
}

#[cfg(test)]
#[path = "virtual_stage_tests_test.rs"]
mod tests;
