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
const BOTTOM_MARGIN: f64 = 4.0;
const TILE_GAP: f64 = 8.0;
const MIN_WINDOW_SIZE: f64 = 120.;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn visible_windows() -> Result<Vec<(i32, u32)>, &'static str> {
    zterm_input::list_visible_app_windows(MIN_WINDOW_SIZE)
        .inspect_err(|reason| tracing::error!(reason, "cannot sample desktop windows"))
}

/// Canonical APP window aspect ratio: 10:12 (width / height).
pub(crate) const UNIFIED_CELL_ASPECT: f64 = 10.0 / 12.0;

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

impl MultiStageResult {
    pub(crate) fn to_active_slots(&self) -> Vec<crate::encoder_pool::ActiveStagedSlot> {
        self.slots
            .iter()
            .map(|s| crate::encoder_pool::ActiveStagedSlot {
                anchor: s.anchor,
                pid: s.pid,
                window_id: s.window_id,
                target_id: s.target_id.clone(),
                x: s.slot.x,
                y: s.slot.y,
                w: s.slot.w,
                h: s.slot.h,
            })
            .collect()
    }
    pub(crate) fn to_tiled_layout(&self) -> Option<zterm_protocol::RemoteWindowTiledLayout> {
        (!self.is_whole_frame_fallback).then(|| zterm_protocol::RemoteWindowTiledLayout {
            cols: self.cols,
            rows: self.rows,
            slots: self
                .slots
                .iter()
                .map(|s| zterm_protocol::RemoteWindowTiledSlot {
                    target_id: s.target_id.clone(),
                    pid: s.pid,
                    window_id: s.window_id,
                    nx: s.nx,
                    ny: s.ny,
                    nw: s.nw,
                    nh: s.nh,
                })
                .collect(),
            mask_rects: self
                .mask_rects
                .iter()
                .map(|&(nx, ny, nw, nh)| zterm_protocol::RemoteWindowNormalizedRect { nx, ny, nw, nh })
                .collect(),
        })
    }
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

/// Declarative near-square grid packing selector (Table 2: `MULTI_WINDOW_SQUARE_PACK_TABLE`):
/// Minimizes total bounding-box area and deviation from a 1:1 square so both
/// same-APP multi-window and multi-APP unified atlas rectangles stay as compact as possible.
pub(crate) fn resolve_near_square_grid(
    window_count: usize,
    cell_w: f64,
    cell_h: f64,
) -> (usize, usize) {
    use crate::media_chips::{
        near_square_grid_chips, NearSquareGridHotInput, DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY,
    };
    near_square_grid_chips()
        .run(
            &DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY,
            NearSquareGridHotInput {
                window_count,
                cell_w,
                cell_h,
            },
        )
        .expect("near_square_grid_chips")
}

/// Pure zero-overlap row-major packer: given the target stage layout and each staged
/// window's actual OS-enforced `(w, h)` after resize, packs windows left-to-right,
/// top-to-bottom with `TILE_GAP` spacing so no two windows ever overlap even when an
/// app enforces a minimum size larger than `layout.slot_w / slot_h`.
/// Returns `(placed_rects, overflow_keys)` where any window that cannot fit within
/// usable display bounds without overlapping or clipping is moved to `overflow_keys`.
#[cfg(not(target_os = "windows"))]
fn stage_pack_cold_policy() -> crate::stage_pack_chips::StagePackColdPolicy {
    crate::stage_pack_chips::DEFAULT_STAGE_PACK_COLD_POLICY
}

#[cfg(target_os = "windows")]
fn stage_pack_cold_policy() -> crate::stage_pack_chips::StagePackColdPolicy {
    crate::stage_pack_chips::StagePackColdPolicy {
        rules: crate::stage_pack_chips::WINDOWS_STAGE_PACK_RULES,
    }
}

fn to_stage_pack_layout(layout: DesktopStageLayout) -> crate::stage_pack_chips::StagePackLayoutInput {
    crate::stage_pack_chips::StagePackLayoutInput {
        main_x: layout.main_x,
        main_y: layout.main_y,
        main_w: layout.main_w,
        main_h: layout.main_h,
        slot_w: layout.slot_w,
        slot_h: layout.slot_h,
        cols_per_row: layout.cols_per_row,
        rows: layout.rows,
    }
}

/// Thin shell over `media.stage.pack_row_major`: forwards the stage layout and
/// OS-enforced window sizes to the pure Rust chip circuit and projects the result.
pub(crate) fn pack_non_overlapping_row_major(
    layout: DesktopStageLayout,
    windows: &[(i32, u32, f64, f64)],
) -> (Vec<(i32, u32, StageSlotRect)>, Vec<(i32, u32)>) {
    use crate::stage_pack_chips::{
        stage_row_major_pack_chips, RowMajorPackRequest, StagePackWindowInput,
    };
    let request = RowMajorPackRequest {
        layout: to_stage_pack_layout(layout),
        windows: windows
            .iter()
            .map(|&(pid, window_id, actual_w, actual_h)| StagePackWindowInput {
                pid,
                window_id,
                actual_w,
                actual_h,
            })
            .collect(),
    };
    let outcome = stage_row_major_pack_chips()
        .run(&stage_pack_cold_policy(), request)
        .expect("stage_row_major_pack_chips");
    (
        outcome
            .placed
            .into_iter()
            .map(|placed| {
                (
                    placed.pid,
                    placed.window_id,
                    StageSlotRect {
                        x: placed.rect.x,
                        y: placed.rect.y,
                        w: placed.rect.w,
                        h: placed.rect.h,
                        row: placed.rect.row,
                        col: placed.rect.col,
                    },
                )
            })
            .collect(),
        outcome
            .overflow
            .into_iter()
            .map(|key| (key.pid, key.window_id))
            .collect(),
    )
}

/// Thin shell over `media.stage.pack_fixed_slots`: forwards fixed historical
/// slot indices and actual sizes to the pure Rust chip circuit and projects results.
pub(crate) fn pack_fixed_slots_non_overlapping(
    layout: DesktopStageLayout,
    windows: &[(i32, u32, usize, f64, f64)],
) -> (Vec<(i32, u32, usize, StageSlotRect)>, Vec<(i32, u32)>) {
    use crate::stage_pack_chips::{
        stage_fixed_slot_pack_chips, FixedSlotPackRequest, FixedSlotPackWindowInput,
    };
    let request = FixedSlotPackRequest {
        layout: to_stage_pack_layout(layout),
        windows: windows
            .iter()
            .map(|&(pid, window_id, slot_index, actual_w, actual_h)| FixedSlotPackWindowInput {
                pid,
                window_id,
                slot_index,
                actual_w,
                actual_h,
            })
            .collect(),
    };
    let outcome = stage_fixed_slot_pack_chips()
        .run(&stage_pack_cold_policy(), request)
        .expect("stage_fixed_slot_pack_chips");
    (
        outcome
            .placed
            .into_iter()
            .map(|placed| {
                (
                    placed.pid,
                    placed.window_id,
                    placed.slot_index,
                    StageSlotRect {
                        x: placed.rect.x,
                        y: placed.rect.y,
                        w: placed.rect.w,
                        h: placed.rect.h,
                        row: placed.rect.row,
                        col: placed.rect.col,
                    },
                )
            })
            .collect(),
        outcome
            .overflow
            .into_iter()
            .map(|key| (key.pid, key.window_id))
            .collect(),
    )
}

use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum StreamPlacement {
    Observe,
    CaptureHere,
    PlaceSelected,
}

// (explicit_target, needs_placement) -> placement mode
// @table:decisions object=StreamPlacement module=virtual_stage
const WINDOW_RULES: &[FlagRow<StreamPlacement, 2>] = &[
    FlagRow { when: [NOT, NOT], out: StreamPlacement::Observe },
    FlagRow { when: [NOT, IS], out: StreamPlacement::Observe },
    FlagRow { when: [IS, NOT], out: StreamPlacement::CaptureHere },
    FlagRow { when: [IS, IS], out: StreamPlacement::PlaceSelected },
];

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

#[cfg(any(target_os = "macos", target_os = "windows"))]
// (has_requested, any_visible) -> surface lost
// @table:decisions object=RequestedSurface module=virtual_stage
const SURFACE_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [NOT, NOT], out: false },
    FlagRow { when: [IS, IS], out: false },
    FlagRow { when: [IS, NOT], out: true },
];

// (registered, taken) -> claim live cell
// @table:decisions object=LiveCell module=virtual_stage
const CELL_RULES: &[FlagRow<bool, 2>] = &[
    FlagRow { when: [NOT, NOT], out: true },
    FlagRow { when: [NOT, IS], out: false },
    FlagRow { when: [IS, NOT], out: false },
    FlagRow { when: [IS, IS], out: false },
];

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

#[derive(Clone, Copy, PartialEq, Eq)]
enum WorkspacePlacementBeginAction {
    StartNew,
    JoinSameConn,
    Reject,
}

// (has_pending, has_conn, same_conn_owner) -> begin action
// @table:decisions object=DesktopStage module=virtual_stage
const WORKSPACE_PLACEMENT_BEGIN_RULES: &[FlagRow<WorkspacePlacementBeginAction, 3>] = &[
    FlagRow { when: [NOT, ANY, ANY], out: WorkspacePlacementBeginAction::StartNew },
    FlagRow { when: [IS, IS, IS], out: WorkspacePlacementBeginAction::JoinSameConn },
    FlagRow { when: [IS, IS, NOT], out: WorkspacePlacementBeginAction::Reject },
    FlagRow { when: [IS, NOT, ANY], out: WorkspacePlacementBeginAction::Reject },
];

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

    pub(crate) fn current_layout(&self) -> Option<DesktopStageLayout> {
        self.layout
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
mod tests {
    use super::*;

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn old_sample_cannot_end_new_replaced_or_switched_subscription() {
        let old = (1, vec![(11, 22, String::new())]);
        let switched = vec![(11, 23, String::new())];
        assert!(!matches_sample(None, 1, &old.1));
        assert!(!matches_sample(Some(&old), 2, &old.1));
        assert!(!matches_sample(Some(&old), 1, &switched));
        assert!(matches_sample(Some(&old), 1, &old.1));
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn only_the_subscribers_own_target_keeps_its_surface_live() {
        let targets = [(10, 11, String::new()), (10, 12, String::new())];
        assert_eq!(
            requested_surface_lost(&targets[..1], &[(10, 12)]),
            Some(true)
        );
        assert_eq!(
            requested_surface_lost(&targets[1..], &[(10, 12)]),
            Some(false)
        );
        assert_eq!(requested_surface_lost(&targets, &[]), Some(true));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires two disposable macOS windows from a dedicated test app"]
    fn visible_selection_and_monitor_preserve_desktop() {
        let pid = std::env::var("ZTERM_QA_PID")
            .unwrap()
            .parse::<i32>()
            .unwrap();
        let ids: Vec<u32> = std::env::var("ZTERM_QA_WINDOWS")
            .unwrap()
            .split(',')
            .map(|s| s.parse().unwrap())
            .collect();
        let (a, b) = (ids[0], ids[1]);
        let windows = [(pid, a, "one".to_string()), (pid, b, "two".to_string())];
        let visible = [(pid, a), (pid, b)];
        let (x, y, w, h) = zterm_input::main_display_bounds().unwrap();
        let layout = compute_stage_layout(x, y, w, h, 300., 300.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let bounds = |id| zterm_input::get_window_bounds(id).unwrap();
        let original = bounds(b);
        let mut conflict = WINDOW_RULES.to_vec();
        conflict.push(WINDOW_RULES[2]);
        assert!(mgr
            .stage_with_rules(
                &windows,
                &windows[..1],
                &[],
                Some((&visible, HashSet::new())),
                &conflict
            )
            .is_none());
        assert!(mgr.app_registry.is_empty());
        let mut changed = WINDOW_RULES.to_vec();
        changed[2].out = StreamPlacement::Observe;
        assert!(mgr
            .stage_with_rules(
                &windows,
                &windows[..1],
                &[],
                Some((&visible, HashSet::new())),
                &changed
            )
            .is_none());
        let shared = mgr
            .select_on_desktop(
                &windows,
                &windows[1..],
                &windows[..1],
                &visible,
                HashSet::from([visible[0]]),
            )
            .unwrap();
        assert_eq!(shared.slots.iter().filter(|s| s.anchor).count(), 2);
        assert_eq!(bounds(b), original);
        mgr.finish_stream_session();
        for i in 0..3 {
            let target = bounds(a);
            let result = mgr
                .select_on_desktop(&windows, &windows[..1], &[], &visible, HashSet::new())
                .unwrap();
            assert_eq!(result.union_rect, target);
            assert_eq!(result.slots.len(), 1);
            mgr.sync_visible_windows(&visible, &visible[..1]);
            assert_eq!(
                mgr.observe_page(&windows, &windows[..1])
                    .unwrap()
                    .union_rect,
                target
            );
            if i == 0 {
                std::fs::write("move-window", b"").unwrap();
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while bounds(a) == target {
                    assert!(std::time::Instant::now() < deadline);
                    std::thread::sleep(std::time::Duration::from_millis(30));
                }
                assert!(mgr.poll_and_sync_bounds().iter().any(|v| v.1 == a));
            }
            let manual = bounds(a);
            mgr.finish_stream_session();
            assert_eq!(bounds(a), manual);
            assert_eq!(bounds(b), original);
        }
        for (action, count) in [("inside", 2), ("outside", 1), ("back", 2)] {
            let previous = bounds(b);
            std::fs::write(action, b"").unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while bounds(b) == previous {
                assert!(std::time::Instant::now() < deadline);
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
            mgr.poll_and_sync_bounds();
            let page = mgr.observe_page(&windows, &windows[..1]).unwrap();
            assert_eq!(page.slots.len(), count);
            assert_eq!(page.slots.iter().filter(|s| s.anchor).count(), 1);
            assert_eq!(page.union_rect, bounds(a));
        }
        assert!(mgr.observe_visible(&visible, HashSet::new()));
        mgr.stage_selected_windows(&windows, &windows[..1]).unwrap();
        std::fs::write("minimize-window", b"").unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while zterm_input::get_window_bounds(b).is_some() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        mgr.sync_visible_windows(&visible[..1], &visible[..1]);
        mgr.finish_stream_session();
        assert!(zterm_input::get_window_bounds(b).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires a disposable visible macOS test window"]
    fn restore_geometry_across_dock_transitions() {
        let pid = std::env::var("ZTERM_QA_PID")
            .unwrap()
            .parse::<i32>()
            .unwrap();
        let wid = std::env::var("ZTERM_QA_WID")
            .unwrap()
            .parse::<u32>()
            .unwrap();
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let original = zterm_input::get_window_bounds(wid).unwrap();
        let expect_bounds = |expected| {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while zterm_input::get_window_bounds(wid) != Some(expected) {
                if std::time::Instant::now() >= deadline {
                    panic!(
                        "expected {expected:?}, got {:?}",
                        zterm_input::get_window_bounds(wid)
                    );
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        };
        for from_dock in [true, false] {
            let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
            if from_dock {
                mgr.originally_minimized.insert((pid, wid));
            }
            let slot = compute_slot_rect(layout, 0).unwrap();
            assert!(mgr.place_once((pid, wid), slot));
            let mut assigned = [((pid, wid, String::new()), slot)];
            mgr.settle_assigned_os_bounds(&mut assigned);
            assert_ne!(zterm_input::get_window_bounds(wid).unwrap(), original);
            mgr.finish_stream_session();
            assert_eq!(zterm_input::get_window_bounds(wid).is_none(), from_dock);
            if from_dock {
                assert!(zterm_input::set_window_minimized(pid, wid, false));
            }
            expect_bounds(original);
        }

        // The last placement is cached, but the window was moved independently.
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let name = zterm_input::get_window_owner_name(wid).unwrap();
        mgr.registry.apps.insert(
            name.clone(),
            crate::stage_fsm::Registration {
                slot: 7,
                uses: 1,
                last_use: 1,
            },
        );
        let remembered = compute_slot_rect(layout, 7).unwrap();
        mgr.applied.insert((pid, wid), remembered);
        let captured = mgr.stage_and_focus_window(pid, wid).unwrap_or_else(|| {
            panic!(
                "failed to restore {remembered:?}, registry {:?}, observed {:?}",
                mgr.registry,
                mgr.app_registry[&(pid, wid)]
            );
        });
        assert_eq!(mgr.registry.apps[&name].slot, 7);
        assert_eq!(mgr.registry.apps[&name].uses, 1);
        expect_bounds(original);
        assert_eq!((captured.x, captured.y, captured.w, captured.h), original);
        mgr.finish_stream_session();
        expect_bounds(original);
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires an explicitly selected minimized macOS test window"]
    fn explicit_minimized_window_enters_free_cell_and_returns_to_dock() {
        let pid = std::env::var("ZTERM_QA_PID")
            .unwrap()
            .parse::<i32>()
            .unwrap();
        let wid = std::env::var("ZTERM_QA_WID")
            .unwrap()
            .parse::<u32>()
            .unwrap();
        assert!(zterm_input::get_window_bounds(wid).is_none());
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let slot = mgr
            .stage_and_focus_window(pid, wid)
            .expect("minimized target must become visible");
        assert_eq!((slot.x, slot.y), (0., TOP_MENU_MARGIN));
        assert!(zterm_input::get_window_owner_name(wid)
            .is_some_and(|name| mgr.registry.apps.contains_key(&name)));
        mgr.finish_stream_session();
        assert!(zterm_input::get_window_bounds(wid).is_none());
    }

    #[test]
    fn recover_only_displaced_selection_in_registered_last_cell() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let cell = compute_slot_rect(layout, 7).unwrap();
        let good = (cell.x, cell.y, cell.w, cell.h);
        let drift = (cell.x - 120., cell.y, cell.w, cell.h);
        let selected = [(12, 34, "ChatGPT".to_owned())];
        for (observed, key, expected) in [
            (Some(good), (12, 34), Some(good)),
            (Some(drift), (12, 34), Some(good)),
            (Some(drift), (12, 35), None),
            (Some(drift), (13, 34), None),
            (None, (12, 34), None),
        ] {
            let mut attempts = 0;
            let result = DesktopStageManager::confirm_registered_bounds(
                layout,
                cell,
                key,
                observed,
                &selected,
                |target| {
                    attempts += 1;
                    assert_eq!(target, cell);
                    Some(good)
                },
            );
            assert_eq!(result, expected);
            assert_eq!(
                attempts,
                usize::from(key == (12, 34) && observed == Some(drift))
            );
        }
        assert_eq!(
            DesktopStageManager::confirm_registered_bounds(
                layout,
                cell,
                (12, 34),
                Some(drift),
                &selected,
                |_| Some(drift)
            ),
            None
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn cancel_minimizes_best_effort_without_moving_bounds_or_poisoning_layouts() {
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default())));
        let before = (10.,20.,600.,800.);
        let moved = (90.,90.,900.,900.);
        let key = (-1,0);
        for (readback, dock) in [
            (Some(moved), true),
            (Some(moved), false),
            (Some(before), false),
            (None, false),
        ] {
            let mut pending = WorkspacePlacement::begin(&stage).unwrap();
            {
                let mut m = stage.lock().unwrap();
                m.originally_minimized.insert(key);
                m.desktop_before.insert(key, before);
            }
            let mut dock_called = false;
            let result = pending.rollback_with(|manager, k| {
                manager.restore_with(
                    k,
                    || readback,
                    |_| panic!("rollback must not write desktop bounds"),
                    || { dock_called = true; dock },
                    std::time::Duration::ZERO,
                )
            });
            assert_eq!(result, Ok(()));
            assert_eq!(dock_called, readback.is_some());
            {
                let m = stage.lock().unwrap();
                assert!(m.desktop_before.is_empty() && m.originally_minimized.is_empty());
                assert!(!m.has_failed_restore() && !m.has_pending_workspace());
            }
            assert!(pending.commit().is_ok());
        }
        // Subsequent placement commit succeeds cleanly after a rollback whose minimize returned false.
        let mut next = WorkspacePlacement::begin(&stage).unwrap();
        assert_eq!(next.commit(), Ok(()));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn restore_with_vanished_window_cleans_up_without_poisoning_future_commits() {
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default())));
        let before = (10.,20.,600.,800.);
        let key = (-1, 0);
        let mut pending = WorkspacePlacement::begin(&stage).unwrap();
        {
            let mut m = stage.lock().unwrap();
            m.originally_minimized.insert(key);
            m.desktop_before.insert(key, before);
            m.failed_restores.insert(key);
        }
        let result = pending.rollback_with(|manager, k| {
            manager.restore_with(k, || None, |_| panic!("vanished window must not write"), || panic!("vanished window must not minimize"), std::time::Duration::ZERO)
        });
        assert_eq!(result, Ok(()));
        let m = stage.lock().unwrap();
        assert!(m.desktop_before.is_empty() && m.originally_minimized.is_empty());
        assert!(!m.has_failed_restore() && !m.has_pending_workspace());
    }

    #[test]
    fn pending_stream_owns_rollback_until_confirmed_or_dropped() {
        use crate::workspace_attempt::Attempt;
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout,Default::default())));
        stage.lock().unwrap().registry.sequence = 7;
        let placement = WorkspacePlacement::begin(&stage).unwrap();
        let candidate = Attempt::new("b","start-b",Some(placement));
        stage.lock().unwrap().registry.sequence = 8;
        assert!(candidate.pending());
        assert!(stage.lock().unwrap().has_pending_workspace());
        assert!(WorkspacePlacement::begin(&stage).is_none());
        drop(candidate);
        let manager = stage.lock().unwrap();
        assert!(!manager.has_pending_workspace());
        assert_eq!(manager.registry.sequence,7);
    }

    #[test]
    fn workspace_rollback_preserves_old_registry_and_commits_only_after_confirmation() {
        let layout = compute_stage_layout(0.,0.,3840.,2160.,900.,1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout,Default::default())));
        stage.lock().unwrap().registry.sequence = 9;
        {
            let _preview = WorkspacePlacement::begin(&stage).unwrap();
            stage.lock().unwrap().registry.sequence = 11;
        }
        assert_eq!(stage.lock().unwrap().registry.sequence,9);
        let mut preview = WorkspacePlacement::begin(&stage).unwrap();
        stage.lock().unwrap().registry.sequence = 12;
        preview.commit().unwrap();
        assert_eq!(stage.lock().unwrap().registry.sequence,12);
    }

    #[test]
    fn transfer_fit_uses_remaining_space_at_fixed_origin() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let cell = compute_slot_rect(layout, layout.max_capacity()-1).unwrap();
        let origin = (cell.x+2., cell.y+1., 400., 500.);
        let (x,y,w,h) = DesktopStageManager::fit_transfer(layout,cell,origin,4.,3.).unwrap();
        assert_eq!((x,y),(origin.0,origin.1));
        assert_eq!(x+w,3840.);
        assert!((h-w*0.75).abs()<=1.);
        assert!(DesktopStageManager::fit_transfer(layout,cell,origin,0.,3.).is_none());
        assert!(DesktopStageManager::fit_transfer(layout,cell,(0.,TOP_MENU_MARGIN,400.,500.),4.,3.).is_none());
    }

    #[test]
    fn settled_window_must_stay_in_its_own_cell() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let first = compute_slot_rect(layout, 0).unwrap();
        assert!(DesktopStageManager::fits_cell(
            layout,
            first,
            (0., TOP_MENU_MARGIN, 900., 999.)
        ));
        assert!(!DesktopStageManager::fits_cell(
            layout,
            first,
            (0., TOP_MENU_MARGIN, 1121., 1000.)
        ));
        assert!(!DesktopStageManager::fits_cell(
            layout,
            compute_slot_rect(layout, 7).unwrap(),
            (2658., 37., 900., 1000.)
        ));
    }

    #[test]
    fn full_saved_table_reuses_absent_owner_before_visible_lru() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let none = HashSet::new();
        for i in 0..8 {
            mgr.assign_or_evict_slot_in_memory(50000 + i, 990000 + i as u32, &none)
                .unwrap();
        }
        mgr.app_registry.remove(&(50005, 990005));
        let (slot, _, _) = mgr
            .assign_or_evict_slot_in_memory(50008, 990008, &none)
            .unwrap();
        assert_eq!(slot, 5);
        assert_eq!(mgr.app_registry[&(50000, 990000)].slot_index, Some(0));
    }

    #[test]
    fn stale_first_slot_does_not_displace_seven_visible_owners() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let mut old = HashMap::from([("app:DevEco".to_owned(), 0), ("app:Closed".to_owned(), 5)]);
        for i in [0, 1, 2, 3, 4, 6, 7] {
            let r = compute_slot_rect(layout, i).unwrap();
            let key = (10000 + i as i32, 990000 + i as u32);
            mgr.register_window_if_missing(key.0, key.1, (r.x, r.y, r.w, r.h));
            let name = format!("Owner{i}");
            mgr.app_registry.get_mut(&key).unwrap().app_name = name.clone();
            old.insert(format!("app:{name}"), i);
        }
        mgr.registry = crate::stage_fsm::StageMemory::from_legacy(old);
        mgr.register_window_if_missing(11000, 991000, (100., 100., 1121., 1000.));
        mgr.app_registry.get_mut(&(11000, 991000)).unwrap().app_name = "DevEco".into();
        for _ in 0..3 {
            assert_eq!(
                mgr.assign_or_evict_slot_in_memory(11000, 991000, &HashSet::new())
                    .unwrap()
                    .0,
                5
            );
            assert_eq!(mgr.registry.apps["Owner0"].slot, 0);
            let placement = mgr.relayout_registry_in_memory();
            assert_eq!(placement.len(), 8);
            for (pid, wid, rect) in placement {
                let first = !mgr.applied.contains_key(&(pid, wid));
                assert_eq!(mgr.claim_placement((pid, wid), rect), first);
                assert!(!mgr.claim_placement((pid, wid), rect));
            }
        }
        mgr.finish_stream_session();
        assert_eq!(mgr.registry.apps["DevEco"].slot, 5);
        assert_eq!(mgr.registry.apps["Owner0"].slot, 0);
    }

    #[test]
    fn manual_layout_is_separate_from_registration_and_only_explicit_reset_forgets_it() {
        let layout = compute_stage_layout(0.0, 0.0, 1920.0, 1080.0, 800.0, 960.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        mgr.desktop_before
            .insert((10, 100), (24.0, 42.0, 880.0, 940.0));
        for _ in 0..2 {
            mgr.assign_or_evict_slot_in_memory(10, 100, &HashSet::new())
                .unwrap();
            mgr.relayout_registry_in_memory();
            assert_eq!(mgr.desktop_before[&(10, 100)], (24.0, 42.0, 880.0, 940.0));
        }
        mgr.reset_manual_positions();
        assert!(mgr.desktop_before.is_empty());
        assert_eq!(mgr.relayout_registry_in_memory().len(), 1);
    }

    #[test]
    fn computes_exact_10_12_layout_for_default_tiers_and_row_major_slots() {
        let cfg = StageFontTierConfig::default();
        assert_eq!(
            cfg.small,
            StageTierDimensions {
                width: 900.0,
                height: 1000.0
            }
        );
        assert_eq!(
            cfg.medium,
            StageTierDimensions {
                width: 720.0,
                height: 800.0
            }
        );
        assert_eq!(
            cfg.large,
            StageTierDimensions {
                width: 540.0,
                height: 600.0
            }
        );
        assert!(!cfg.atlas_primary_secondary_scaling);
        assert_eq!(
            cfg.atlas_bandwidth_strategy,
            crate::workspace_atlas::AtlasBandwidthStrategy::PrimaryHighFps
        );

        // Small/standard (900x1000) on 3840x2160 -> 4 cols x 2 rows = 8 capacity
        let layout = compute_stage_layout(
            0.0,
            0.0,
            3840.0,
            2160.0,
            cfg.small.width,
            cfg.small.height,
        );
        assert_eq!((layout.slot_w, layout.slot_h), (900.0, 1000.0));
        assert_eq!(
            (layout.cols_per_row, layout.rows, layout.max_capacity()),
            (4, 2, 8)
        );

        // Switching font tier keeps slot (x, y) fixed and scales only window (w, h)
        let mut mgr = DesktopStageManager::with_test_layout(layout, cfg);
        let s1 = compute_slot_rect(layout, 1).unwrap();
        mgr.config.active_tier = StageFontTier::Small;
        let r_small = mgr.window_rect_for_slot(s1);
        mgr.config.active_tier = StageFontTier::Medium;
        let r_med = mgr.window_rect_for_slot(s1);
        mgr.config.active_tier = StageFontTier::Large;
        let r_large = mgr.window_rect_for_slot(s1);
        assert_eq!((r_small.x, r_small.y, r_small.w, r_small.h), (s1.x, s1.y, 900.0, 1000.0));
        assert_eq!((r_med.x, r_med.y, r_med.w, r_med.h), (s1.x, s1.y, 720.0, 800.0));
        assert_eq!((r_large.x, r_large.y, r_large.w, r_large.h), (s1.x, s1.y, 540.0, 600.0));

        // Legacy JSON config migrates cleanly to Small/Medium/Large with scaling enabled
        let legacy: StageFontTierConfig = serde_json::from_str(
            r#"{"active_tier":"standard","standard":{"width":900,"height":1000},"large":{"width":600,"height":720},"xlarge":{"width":400,"height":480}}"#,
        )
        .expect("legacy config must deserialize");
        assert_eq!(legacy.active_tier, StageFontTier::Small);
        assert_eq!(legacy.small, StageTierDimensions { width: 900.0, height: 1000.0 });
        assert_eq!(legacy.medium, StageTierDimensions { width: 600.0, height: 720.0 });
        assert_eq!(legacy.large, StageTierDimensions { width: 400.0, height: 480.0 });
        assert!(legacy.atlas_primary_secondary_scaling);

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

        // A manual layout cannot re-register a victim.
        let placed = mgr.relayout_registry_in_memory();
        assert_eq!(placed.len(), 2);
        assert_eq!(
            (placed[0].0, placed[0].1, placed[0].2.row, placed[0].2.col),
            (10, 100, 0, 0)
        );
        assert_eq!(
            (placed[1].0, placed[1].1, placed[1].2.row, placed[1].2.col),
            (30, 300, 0, 1)
        );
        assert_eq!(mgr.app_registry.get(&(20, 200)).unwrap().slot_index, None);
        mgr.app_registry.remove(&(30, 300));
        assert_eq!(mgr.relayout_registry_in_memory().len(), 1);
        assert_eq!(mgr.app_registry[&(20, 200)].slot_index, None);
    }

    #[test]
    fn packs_non_overlapping_row_major_even_when_app_enforces_larger_min_size() {
        let layout = compute_stage_layout(0.0, 0.0, 1700.0, 2100.0, 800.0, 960.0);
        // App 1 enforces 860x980 min size (> 800x960); App 2 is 800x960; App 3 is 800x960
        let (placed, overflow) = pack_non_overlapping_row_major(
            layout,
            &[
                (1, 101, 860.0, 980.0),
                (2, 102, 800.0, 960.0),
                (3, 103, 800.0, 960.0),
            ],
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
    fn session_keeps_one_reservation_per_app_even_after_all_windows_close() {
        let layout = compute_stage_layout(0.0, 0.0, 1700.0, 1020.0, 800.0, 960.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();
        for wid in [100, 101, 102] {
            mgr.register_window_if_missing(10, wid, (5.0, 8.0, 400.0, 440.0));
            mgr.app_registry.get_mut(&(10, wid)).unwrap().app_name = "Editor".into();
            let (slot, rect, victim) = mgr.assign_or_evict_slot_in_memory(10, wid, &none).unwrap();
            assert_eq!(
                (slot, rect.x, rect.y, victim),
                (0, 0.0, TOP_MENU_MARGIN, None)
            );
        }
        mgr.app_registry.clear();
        assert_eq!(
            mgr.assign_or_evict_slot_in_memory(20, 201, &none)
                .unwrap()
                .0,
            1
        );
        mgr.register_window_if_missing(30, 301, (0.0, 0.0, 400.0, 440.0));
        mgr.app_registry.get_mut(&(30, 301)).unwrap().app_name = "Editor".into();
        assert_eq!(
            mgr.assign_or_evict_slot_in_memory(30, 301, &none)
                .unwrap()
                .0,
            0
        );
    }

    #[test]
    fn full_desktop_observation_keeps_unregistered_chrome_in_its_live_cell() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let mut visible = Vec::new();
        for i in 0..8 {
            let key = (90000 + i as i32, 990000 + i as u32);
            visible.push(key);
            let cell = compute_slot_rect(layout, i).unwrap();
            mgr.register_window_if_missing(key.0, key.1, (cell.x, cell.y, cell.w, cell.h));
            let name = if i == 2 {
                "Chrome".to_owned()
            } else {
                format!("app{i}")
            };
            mgr.app_registry.get_mut(&key).unwrap().app_name = name.clone();
            let owner = if i == 2 { "closed".to_owned() } else { name };
            mgr.registry.apps.insert(
                owner,
                crate::stage_fsm::Registration {
                    slot: i,
                    last_use: 0,
                    uses: 1,
                },
            );
        }
        let before = mgr.registry.apps.clone();
        let mut conflict = WINDOW_RULES.to_vec();
        conflict.extend_from_slice(WINDOW_RULES);
        let selection = [(visible[0].0, visible[0].1, String::new())];
        assert!(mgr
            .stage_with_rules(
                &selection,
                &selection,
                &[],
                Some((&visible, HashSet::new())),
                &conflict
            )
            .is_none());
        assert_eq!(mgr.registry.apps, before);
        let mut cell_conflict = CELL_RULES.to_vec();
        cell_conflict.push(CELL_RULES[0]);
        assert!(mgr
            .observe_with_rules(&visible, HashSet::from([visible[0]]), &cell_conflict)
            .is_none());
        assert!(mgr.protected.is_empty());
        assert_eq!(mgr.registry.apps, before);
        for target in [0, 7, 1, 7] {
            mgr.sync_visible_windows(&visible, &[visible[target]]);
            assert_eq!(mgr.snapshot_json()["minimizedCount"], 0);
            assert!(mgr.applied.is_empty());
            assert_eq!(mgr.registry.apps["Chrome"].slot, 2);
            assert!(!mgr.registry.apps.contains_key("closed"));
        }
        let left = mgr.app_registry[&visible[1]].current_x;
        let right = mgr.app_registry[&visible[2]].current_x;
        mgr.app_registry.get_mut(&visible[2]).unwrap().current_x = left;
        mgr.app_registry.get_mut(&visible[1]).unwrap().current_x = right;
        mgr.sync_visible_windows(&visible, &[visible[0]]);
        assert_eq!(mgr.registry.apps["Chrome"].slot, 1);
        assert_eq!(mgr.registry.apps["app1"].slot, 2);
        assert!(mgr.applied.is_empty());
    }

    #[test]
    fn switching_and_refreshing_leaves_off_grid_windows_alone() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let mut mgr = DesktopStageManager::with_test_layout(layout, Default::default());
        let visible = [(90001, 990001), (90002, 990002), (90003, 990003)];
        for &key in &visible {
            mgr.register_window_if_missing(key.0, key.1, (43., 71., 1300., 1080.));
        }
        for key in visible {
            mgr.sync_visible_windows(&visible, &[key]);
            assert!(mgr.applied.is_empty());
            assert!(mgr.desktop_before.is_empty());
        }
        mgr.finish_stream_session();
        assert!(mgr.app_registry.is_empty());
    }

    #[test]
    fn closing_and_reopening_app_with_new_pid_wid_restores_exact_fixed_slot() {
        let layout = compute_stage_layout(0.0, 0.0, 3840.0, 2160.0, 900.0, 1000.0);
        let mut mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let none = HashSet::new();

        // Slot 0 = Chrome, Slot 1 = Antigravity, Slot 2 = ChatGPT
        mgr.assign_or_evict_slot_in_memory(10, 100, &none).unwrap();
        mgr.register_window_if_missing(20, 200, (0.0, 0.0, 900.0, 1000.0));
        mgr.app_registry.get_mut(&(20, 200)).unwrap().app_name = "Antigravity".to_string();
        mgr.assign_or_evict_slot_in_memory(20, 200, &none).unwrap();
        mgr.assign_or_evict_slot_in_memory(30, 300, &none).unwrap();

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
        assert!(DesktopStageManager::windows_fit_without_occlusion(
            layout, &clean
        ));

        // Self-occluding windows (e.g. window 1 forced wider than slot_w and overlapping window 2)
        let overlapping = vec![
            (layout.main_x, layout.main_y, 1200.0, 1000.0),
            (layout.main_x + 908.0, layout.main_y, 900.0, 1000.0),
        ];
        assert!(DesktopStageManager::has_any_window_overlap(&overlapping));
        assert!(!DesktopStageManager::windows_fit_without_occlusion(
            layout,
            &overlapping
        ));

        // Out-of-bounds window fails fit check
        let oob = vec![
            (layout.main_x, layout.main_y, 900.0, 1000.0),
            (
                layout.main_x + layout.main_w - 400.0,
                layout.main_y,
                900.0,
                1000.0,
            ),
        ];
        assert!(!DesktopStageManager::windows_fit_without_occlusion(
            layout, &oob
        ));
    }

    #[test]
    fn re_arranges_selected_window_when_size_or_position_drifts_from_registered_slot() {
        let layout = compute_stage_layout(0.0, 25.0, 2560.0, 1415.0, 900.0, 1000.0);
        let mgr = DesktopStageManager::with_test_layout(layout, StageFontTierConfig::default());
        let slot0 = compute_slot_rect(layout, 0).unwrap();
        let drifted = (slot0.x + 120.0, slot0.y + 40.0, 720.0, 800.0);
        // Without a registered/aligned slot matching current bounds, selection rules require PlaceSelected.
        assert!(!mgr.matches_registered_slot((42, 420), 420));
        let drifted_aligned =
            (drifted.0 - slot0.x).abs() <= 4.0 && (drifted.2 - slot0.w).abs() <= 4.0;
        assert!(!drifted_aligned);
        let rule = FlagRowPolicy { rules: WINDOW_RULES }.decide([true, true]).unwrap();
        assert_eq!(rule, StreamPlacement::PlaceSelected);
        let capture_rule = FlagRowPolicy { rules: WINDOW_RULES }.decide([true, false]).unwrap();
        assert_eq!(capture_rule, StreamPlacement::CaptureHere);
    }

    #[test]
    fn concurrent_candidates_for_same_conn_share_pending_workspace_transaction() {
        let layout = compute_stage_layout(0., 0., 3840., 2160., 900., 1000.);
        let stage = std::sync::Arc::new(std::sync::Mutex::new(
            DesktopStageManager::with_test_layout(layout, Default::default()),
        ));
        stage.lock().unwrap().registry.sequence = 3;

        let mut first = WorkspacePlacement::begin_for_conn(&stage, 6).expect("first conn=6");
        let mut second = WorkspacePlacement::begin_for_conn(&stage, 6).expect("second conn=6");
        assert!(WorkspacePlacement::begin_for_conn(&stage, 7).is_none());
        assert!(WorkspacePlacement::begin(&stage).is_none());
        assert!(stage.lock().unwrap().has_pending_workspace());
        assert!(stage.lock().unwrap().is_pending_workspace_owned_by(6));

        stage.lock().unwrap().registry.sequence = 9;
        first.commit().expect("first commit");
        assert!(stage.lock().unwrap().has_pending_workspace());
        second.commit().expect("second commit");
        assert!(!stage.lock().unwrap().has_pending_workspace());
        assert_eq!(stage.lock().unwrap().registry.sequence, 9);

        // Rolling back both concurrent candidates restores the base registry only after both exit.
        let p1 = WorkspacePlacement::begin_for_conn(&stage, 6).expect("reopen first");
        let p2 = WorkspacePlacement::begin_for_conn(&stage, 6).expect("reopen second");
        stage.lock().unwrap().registry.sequence = 14;
        drop(p1);
        assert!(stage.lock().unwrap().has_pending_workspace());
        assert_eq!(stage.lock().unwrap().registry.sequence, 14);
        drop(p2);
        assert!(!stage.lock().unwrap().has_pending_workspace());
        assert_eq!(stage.lock().unwrap().registry.sequence, 9);
    }
}
