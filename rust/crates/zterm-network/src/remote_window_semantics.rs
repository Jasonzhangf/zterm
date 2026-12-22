// @chip:circuit-pure
//! Pure remote-window semantics, geometry, bitrate and direct-tier policy (`window.*`).
//!
//! Migrated from `packages/shared/src/remote-window/remote-window-semantics.ts`.
//! Zero IO: WebRTC receiver mutation, game-mode composition and video-profile
//! assembly stay in the TypeScript shell; target classification, grouped targets,
//! default selection, display/aspect/zoom/normalized-point/crop/preview geometry,
//! bitrate budgets, playout delay and ICE direct-tier classification evaluate
//! through `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{arith, cmp, logic, lut};
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashSet;

const REF_4K_PIXELS: f64 = 3840.0 * 2160.0;
const REF_4K30_SHARP_BPS: f64 = 22_000_000.0;

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PixelBudgetPresetSpec {
    pub preset: &'static str,
    pub ratio: f64,
    pub floor_bps: f64,
    pub max_bps30: f64,
    pub max_bps_high_fps: f64,
}

// @table:decisions object=RemoteWindowPixelBudget module=zterm_network
pub const PIXEL_BUDGET_PRESET_TABLE: &[PixelBudgetPresetSpec] = &[
    PixelBudgetPresetSpec {
        preset: "sharp",
        ratio: 1.0,
        floor_bps: 4_000_000.0,
        max_bps30: 30_000_000.0,
        max_bps_high_fps: 80_000_000.0,
    },
    PixelBudgetPresetSpec {
        preset: "balanced",
        ratio: 0.75,
        floor_bps: 3_000_000.0,
        max_bps30: 20_000_000.0,
        max_bps_high_fps: 35_000_000.0,
    },
    PixelBudgetPresetSpec {
        preset: "smooth",
        ratio: 0.22,
        floor_bps: 1_200_000.0,
        max_bps30: 4_000_000.0,
        max_bps_high_fps: 12_000_000.0,
    },
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlayoutDelayRule {
    pub path_kind: &'static str,
    pub preset: &'static str,
    pub delay_sec: f64,
}

// @table:decisions object=RemoteWindowPlayoutDelay module=zterm_network
pub const PLAYOUT_DELAY_RULES: &[PlayoutDelayRule] = &[
    PlayoutDelayRule { path_kind: "lan", preset: "smooth", delay_sec: 0.0 },
    PlayoutDelayRule { path_kind: "lan", preset: "balanced", delay_sec: 0.004 },
    PlayoutDelayRule { path_kind: "lan", preset: "sharp", delay_sec: 0.006 },
    PlayoutDelayRule { path_kind: "lan", preset: "quality", delay_sec: 0.006 },
    PlayoutDelayRule { path_kind: "tailscale", preset: "smooth", delay_sec: 0.02 },
    PlayoutDelayRule { path_kind: "tailscale", preset: "balanced", delay_sec: 0.03 },
    PlayoutDelayRule { path_kind: "tailscale", preset: "sharp", delay_sec: 0.045 },
    PlayoutDelayRule { path_kind: "tailscale", preset: "quality", delay_sec: 0.045 },
    PlayoutDelayRule { path_kind: "p2p", preset: "smooth", delay_sec: 0.02 },
    PlayoutDelayRule { path_kind: "p2p", preset: "balanced", delay_sec: 0.03 },
    PlayoutDelayRule { path_kind: "p2p", preset: "sharp", delay_sec: 0.045 },
    PlayoutDelayRule { path_kind: "p2p", preset: "quality", delay_sec: 0.045 },
    PlayoutDelayRule { path_kind: "relay", preset: "smooth", delay_sec: 0.035 },
    PlayoutDelayRule { path_kind: "relay", preset: "balanced", delay_sec: 0.055 },
    PlayoutDelayRule { path_kind: "relay", preset: "sharp", delay_sec: 0.075 },
    PlayoutDelayRule { path_kind: "relay", preset: "quality", delay_sec: 0.075 },
    PlayoutDelayRule { path_kind: "unknown", preset: "smooth", delay_sec: 0.025 },
    PlayoutDelayRule { path_kind: "unknown", preset: "balanced", delay_sec: 0.05 },
    PlayoutDelayRule { path_kind: "unknown", preset: "sharp", delay_sec: 0.07 },
    PlayoutDelayRule { path_kind: "unknown", preset: "quality", delay_sec: 0.07 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IceDirectTierRule {
    pub tier: &'static str,
    /// 0 host+private+same-prefix, 1 host+private, 2 srflx/prflx, 3 host+tailscale, 4 relay
    pub condition: u8,
    pub delay_ms: i32,
    pub preferred_private_delay_ms: i32,
}

// @table:decisions object=RemoteWindowIceDirectTier module=zterm_network
pub const ICE_DIRECT_TIER_RULES: &[IceDirectTierRule] = &[
    IceDirectTierRule { tier: "same-subnet-lan", condition: 0, delay_ms: 0,    preferred_private_delay_ms: 0 },
    IceDirectTierRule { tier: "other-lan",       condition: 1, delay_ms: 50,   preferred_private_delay_ms: 60 },
    IceDirectTierRule { tier: "srflx",           condition: 2, delay_ms: 0,    preferred_private_delay_ms: 80 },
    IceDirectTierRule { tier: "tailscale",       condition: 3, delay_ms: 600,  preferred_private_delay_ms: 600 },
    IceDirectTierRule { tier: "relay",           condition: 4, delay_ms: 1500, preferred_private_delay_ms: 1500 },
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DynamicPlayoutDelayRule {
    pub path_kind: &'static str,
    pub is_mobile_client: Option<bool>,
    pub game_mode: Option<bool>,
    pub base_delay_ms: u32,
    pub mild_delay_ms: u32,
    pub heavy_delay_ms: u32,
    pub max_delay_ms: u32,
    pub step_down_ms: u32,
    pub clean_ticks_to_recover: u32,
    pub mild_jitter_ms: f64,
    pub heavy_jitter_ms: f64,
    pub mild_loss_pct: f64,
    pub heavy_loss_pct: f64,
}

// Elastic receiver playout buffer table: absorbs bursts/jitter/NACK before cutting bitrate or forcing PLI.
// @table:decisions object=RemoteWindowDynamicPlayoutDelay module=zterm_network
pub const DYNAMIC_PLAYOUT_DELAY_RULES: &[DynamicPlayoutDelayRule] = &[
    // Game mode locks low latency across all paths.
    DynamicPlayoutDelayRule { path_kind: "lan", is_mobile_client: None, game_mode: Some(true), base_delay_ms: 0, mild_delay_ms: 0, heavy_delay_ms: 0, max_delay_ms: 0, step_down_ms: 0, clean_ticks_to_recover: 1, mild_jitter_ms: 999.0, heavy_jitter_ms: 999.0, mild_loss_pct: 100.0, heavy_loss_pct: 100.0 },
    DynamicPlayoutDelayRule { path_kind: "tailscale", is_mobile_client: None, game_mode: Some(true), base_delay_ms: 8, mild_delay_ms: 8, heavy_delay_ms: 8, max_delay_ms: 8, step_down_ms: 0, clean_ticks_to_recover: 1, mild_jitter_ms: 999.0, heavy_jitter_ms: 999.0, mild_loss_pct: 100.0, heavy_loss_pct: 100.0 },
    DynamicPlayoutDelayRule { path_kind: "p2p", is_mobile_client: None, game_mode: Some(true), base_delay_ms: 8, mild_delay_ms: 8, heavy_delay_ms: 8, max_delay_ms: 8, step_down_ms: 0, clean_ticks_to_recover: 1, mild_jitter_ms: 999.0, heavy_jitter_ms: 999.0, mild_loss_pct: 100.0, heavy_loss_pct: 100.0 },
    DynamicPlayoutDelayRule { path_kind: "relay", is_mobile_client: None, game_mode: Some(true), base_delay_ms: 16, mild_delay_ms: 16, heavy_delay_ms: 16, max_delay_ms: 16, step_down_ms: 0, clean_ticks_to_recover: 1, mild_jitter_ms: 999.0, heavy_jitter_ms: 999.0, mild_loss_pct: 100.0, heavy_loss_pct: 100.0 },
    DynamicPlayoutDelayRule { path_kind: "unknown", is_mobile_client: None, game_mode: Some(true), base_delay_ms: 16, mild_delay_ms: 16, heavy_delay_ms: 16, max_delay_ms: 16, step_down_ms: 0, clean_ticks_to_recover: 1, mild_jitter_ms: 999.0, heavy_jitter_ms: 999.0, mild_loss_pct: 100.0, heavy_loss_pct: 100.0 },
    // Standard interactive desktop / mobile elastic buffers.
    DynamicPlayoutDelayRule { path_kind: "lan", is_mobile_client: None, game_mode: Some(false), base_delay_ms: 4, mild_delay_ms: 12, heavy_delay_ms: 24, max_delay_ms: 32, step_down_ms: 4, clean_ticks_to_recover: 2, mild_jitter_ms: 8.0, heavy_jitter_ms: 20.0, mild_loss_pct: 0.5, heavy_loss_pct: 2.0 },
    DynamicPlayoutDelayRule { path_kind: "tailscale", is_mobile_client: Some(false), game_mode: Some(false), base_delay_ms: 20, mild_delay_ms: 55, heavy_delay_ms: 95, max_delay_ms: 110, step_down_ms: 8, clean_ticks_to_recover: 4, mild_jitter_ms: 12.0, heavy_jitter_ms: 35.0, mild_loss_pct: 0.5, heavy_loss_pct: 3.0 },
    DynamicPlayoutDelayRule { path_kind: "p2p", is_mobile_client: Some(false), game_mode: Some(false), base_delay_ms: 20, mild_delay_ms: 55, heavy_delay_ms: 95, max_delay_ms: 110, step_down_ms: 8, clean_ticks_to_recover: 4, mild_jitter_ms: 12.0, heavy_jitter_ms: 35.0, mild_loss_pct: 0.5, heavy_loss_pct: 3.0 },
    DynamicPlayoutDelayRule { path_kind: "tailscale", is_mobile_client: Some(true), game_mode: Some(false), base_delay_ms: 25, mild_delay_ms: 50, heavy_delay_ms: 80, max_delay_ms: 90, step_down_ms: 6, clean_ticks_to_recover: 5, mild_jitter_ms: 15.0, heavy_jitter_ms: 40.0, mild_loss_pct: 0.8, heavy_loss_pct: 3.5 },
    DynamicPlayoutDelayRule { path_kind: "p2p", is_mobile_client: Some(true), game_mode: Some(false), base_delay_ms: 25, mild_delay_ms: 50, heavy_delay_ms: 80, max_delay_ms: 90, step_down_ms: 6, clean_ticks_to_recover: 5, mild_jitter_ms: 15.0, heavy_jitter_ms: 40.0, mild_loss_pct: 0.8, heavy_loss_pct: 3.5 },
    DynamicPlayoutDelayRule { path_kind: "relay", is_mobile_client: Some(false), game_mode: Some(false), base_delay_ms: 30, mild_delay_ms: 65, heavy_delay_ms: 105, max_delay_ms: 120, step_down_ms: 8, clean_ticks_to_recover: 4, mild_jitter_ms: 15.0, heavy_jitter_ms: 40.0, mild_loss_pct: 0.5, heavy_loss_pct: 3.0 },
    DynamicPlayoutDelayRule { path_kind: "unknown", is_mobile_client: Some(false), game_mode: Some(false), base_delay_ms: 30, mild_delay_ms: 65, heavy_delay_ms: 105, max_delay_ms: 120, step_down_ms: 8, clean_ticks_to_recover: 4, mild_jitter_ms: 15.0, heavy_jitter_ms: 40.0, mild_loss_pct: 0.5, heavy_loss_pct: 3.0 },
    DynamicPlayoutDelayRule { path_kind: "relay", is_mobile_client: Some(true), game_mode: Some(false), base_delay_ms: 35, mild_delay_ms: 65, heavy_delay_ms: 95, max_delay_ms: 100, step_down_ms: 6, clean_ticks_to_recover: 5, mild_jitter_ms: 18.0, heavy_jitter_ms: 45.0, mild_loss_pct: 1.0, heavy_loss_pct: 4.0 },
    DynamicPlayoutDelayRule { path_kind: "unknown", is_mobile_client: Some(true), game_mode: Some(false), base_delay_ms: 35, mild_delay_ms: 65, heavy_delay_ms: 95, max_delay_ms: 100, step_down_ms: 6, clean_ticks_to_recover: 5, mild_jitter_ms: 18.0, heavy_jitter_ms: 45.0, mild_loss_pct: 1.0, heavy_loss_pct: 4.0 },
];

#[derive(Debug, Clone, Copy)]
pub struct RemoteWindowSemanticsColdPolicy {
    pub pixel_budgets: &'static [PixelBudgetPresetSpec],
    pub playout_delays: &'static [PlayoutDelayRule],
    pub dynamic_playout_delays: &'static [DynamicPlayoutDelayRule],
    pub ice_tiers: &'static [IceDirectTierRule],
}

pub const DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY: RemoteWindowSemanticsColdPolicy =
    RemoteWindowSemanticsColdPolicy {
        pixel_budgets: PIXEL_BUDGET_PRESET_TABLE,
        playout_delays: PLAYOUT_DELAY_RULES,
        dynamic_playout_delays: DYNAMIC_PLAYOUT_DELAY_RULES,
        ice_tiers: ICE_DIRECT_TIER_RULES,
    };

// ---------------------------------------------------------------------------
// Wire structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsRect {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceSize {
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsVideoTarget {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub app_bundle_id: Option<String>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub pid: Option<f64>,
    #[serde(default)]
    pub window_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub crop_rect_top_left_px: Option<SemanticsRect>,
    #[serde(default)]
    pub window_bounds_top_left_px: Option<SemanticsRect>,
    #[serde(default)]
    pub is_on_screen: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsInputTarget {
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsTarget {
    #[serde(default)]
    pub stream_target_id: String,
    #[serde(default)]
    pub source_pixel_width: Option<f64>,
    #[serde(default)]
    pub source_pixel_height: Option<f64>,
    #[serde(default)]
    pub video_target: SemanticsVideoTarget,
    #[serde(default)]
    pub input_target: Option<SemanticsInputTarget>,
    #[serde(default)]
    pub composite_windows: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetSemanticsRequest {
    pub target: SemanticsTarget,
    #[serde(default)]
    pub group_by_pid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TargetSemanticsOutcome {
    pub is_desktop: bool,
    pub area: f64,
    pub app_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub source_rect: SemanticsRect,
    pub pixel_width: f64,
    pub pixel_height: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsGroupsRequest {
    #[serde(default)]
    pub targets: Vec<SemanticsTarget>,
    #[serde(default)]
    pub group_by_pid: bool,
    #[serde(default)]
    pub sort_by_area: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsGroupOutcome {
    pub group_id: String,
    pub label: String,
    pub app_bundle_id: String,
    pub pid: f64,
    pub title: String,
    pub target_indices: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub composite_target_index: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsGroupsOutcome {
    pub groups: Vec<SemanticsGroupOutcome>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultTargetRequest {
    #[serde(default)]
    pub targets: Vec<SemanticsTarget>,
    #[serde(default)]
    pub remembered_target_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetIndexOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_index: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySourceSizeRequest {
    pub target: SemanticsTarget,
    #[serde(default)]
    pub frame_size: Option<SurfaceSize>,
    #[serde(default)]
    pub focused_window_slot: Option<SurfaceSize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaContentRectRequest {
    #[serde(default)]
    pub surface_left: f64,
    #[serde(default)]
    pub surface_top: f64,
    #[serde(default)]
    pub media_rect: Option<SemanticsRect>,
    #[serde(default)]
    pub intrinsic_width: f64,
    #[serde(default)]
    pub intrinsic_height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaContentRectOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rect: Option<SemanticsRect>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AspectRectRequest {
    pub surface: SurfaceSize,
    pub source: SurfaceSize,
    #[serde(default)]
    pub vertical_align: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoomedContentRectRequest {
    pub surface: SurfaceSize,
    pub source: SurfaceSize,
    pub viewport: ViewportState,
    #[serde(default)]
    pub vertical_align: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ViewportState {
    #[serde(default)]
    pub scale: f64,
    #[serde(default)]
    pub pan_x: f64,
    #[serde(default)]
    pub pan_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoomedContentRectOutcome {
    pub base: SemanticsRect,
    pub content: SemanticsRect,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasPixelSizeRequest {
    pub source_width: f64,
    pub source_height: f64,
    #[serde(default)]
    pub pip_active: bool,
    #[serde(default)]
    pub preserve_source_resolution: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedPointRequest {
    pub surface_rect: SemanticsRect,
    pub content_rect: SemanticsRect,
    pub source_rect: SemanticsRect,
    pub client_x: f64,
    pub client_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedPoint {
    pub x: f64,
    pub y: f64,
    pub normalized_x: f64,
    pub normalized_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedPointOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub point: Option<NormalizedPoint>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiledSlot {
    pub target_id: String,
    #[serde(default)]
    pub pid: f64,
    #[serde(default)]
    pub window_id: i64,
    #[serde(default)]
    pub nx: f64,
    #[serde(default)]
    pub ny: f64,
    #[serde(default)]
    pub nw: f64,
    #[serde(default)]
    pub nh: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTiledTarget {
    #[serde(default)]
    pub pid: Option<f64>,
    #[serde(default)]
    pub window_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TiledViewerCropRequest {
    #[serde(default)]
    pub slots: Option<Vec<TiledSlot>>,
    #[serde(default)]
    pub wanted_target_ids: Vec<String>,
    #[serde(default)]
    pub active_target: Option<ActiveTiledTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedCropRect {
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TiledViewerCropOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crop: Option<NormalizedCropRect>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewTarget {
    #[serde(default)]
    pub stream_target_id: String,
    #[serde(default)]
    pub video_target: PreviewVideoTarget,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PreviewVideoTarget {
    #[serde(default)]
    pub pid: f64,
    #[serde(default)]
    pub window_id: Option<serde_json::Value>,
    #[serde(default)]
    pub owner_name: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub window_bounds_top_left_px: Option<SurfaceSize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSlotsRequest {
    #[serde(default)]
    pub targets: Vec<PreviewTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSlotOutcome {
    pub target_id: String,
    pub pid: f64,
    pub window_id: f64,
    pub nx: f64,
    pub ny: f64,
    pub nw: f64,
    pub nh: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig_width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orig_height: Option<f64>,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewSlotsOutcome {
    pub slots: Vec<PreviewSlotOutcome>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamBitrateRequest {
    pub preset: String,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub height: Option<f64>,
    #[serde(default)]
    pub pixels: Option<f64>,
    #[serde(default)]
    pub fps: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BitrateOutcome {
    pub bitrate_bps: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutDelayRequest {
    pub path_kind: String,
    pub preset: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayoutDelayOutcome {
    pub delay_sec: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicPlayoutDelayRequest {
    pub path_kind: String,
    #[serde(default)]
    pub is_mobile_client: bool,
    #[serde(default)]
    pub game_mode: bool,
    #[serde(default)]
    pub current_delay_ms: u32,
    #[serde(default)]
    pub clean_streak_ticks: u32,
    #[serde(default)]
    pub jitter_ms: f64,
    #[serde(default)]
    pub loss_pct: f64,
    #[serde(default)]
    pub freeze_delta: u32,
    #[serde(default)]
    pub pli_delta: u32,
    #[serde(default)]
    pub frames_dropped_delta: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DynamicPlayoutDelayOutcome {
    pub next_delay_ms: u32,
    pub next_clean_streak_ticks: u32,
    pub mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IceDirectTierRequest {
    pub candidate_str: String,
    #[serde(default)]
    pub preferred_host_ip: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IceDirectTierOutcome {
    pub tier: String,
    pub delay_ms: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip: Option<String>,
}

// ---------------------------------------------------------------------------
// Branchless pure helpers
// ---------------------------------------------------------------------------

fn target_source_rect(target: &SemanticsTarget) -> SemanticsRect {
    target
        .video_target
        .crop_rect_top_left_px
        .clone()
        .or(target.video_target.window_bounds_top_left_px.clone())
        .unwrap_or_default()
}

fn target_area(target: &SemanticsTarget) -> f64 {
    let rect = target_source_rect(target);
    rect.width.max(0.0) * rect.height.max(0.0)
}

fn target_is_desktop(target: &SemanticsTarget) -> bool {
    let kind_desktop = target
        .video_target
        .kind
        .as_deref()
        .map(|kind| kind == "desktop")
        .unwrap_or(false);
    let input_desktop = target
        .input_target
        .as_ref()
        .and_then(|input| input.kind.as_deref())
        .map(|kind| kind == "desktop-display")
        .unwrap_or(false);
    let display_window = target
        .video_target
        .window_id
        .as_deref()
        .map(|id| id.starts_with("display:"))
        .unwrap_or(false);
    let desktop_bundle = target
        .video_target
        .app_bundle_id
        .as_deref()
        .map(|id| id == "com.zterm.desktop")
        .unwrap_or(false);
    logic::or(logic::or(kind_desktop, input_desktop), logic::or(display_window, desktop_bundle))
}

fn resolve_target_app_name(target: &SemanticsTarget) -> String {
    let vt = &target.video_target;
    let owner = vt.owner_name.as_deref().unwrap_or("").trim();
    let is_iterm = vt.kind.as_deref().map(|kind| kind == "iterm2-pane").unwrap_or(false)
        || vt.app_bundle_id.as_deref().map(|id| id == "com.googlecode.iterm2").unwrap_or(false);
    let bundle = vt.app_bundle_id.as_deref().unwrap_or("").trim();
    let bundle_segment = mux::mux2_lazy((!bundle.is_empty() && bundle != "unknown-app"), (), |_| Some( bundle.split('.').last().unwrap_or("").trim().to_string()), |_| None)
        .filter(|segment| !segment.is_empty());
    let title = vt.title.as_deref().unwrap_or("");
    mux::mux2_lazy((!owner.is_empty()), (), |_| Some( owner.to_string()), |_| None)
        .or(mux::mux2_lazy(is_iterm, (), |_| Some( "iTerm2".to_string()), |_| None))
        .or(bundle_segment)
        .or(mux::mux2_lazy((!title.is_empty()), (), |_| Some( title.to_string()), |_| None))
        .or(mux::mux2_lazy((!bundle.is_empty()), (), |_| Some( bundle.to_string()), |_| None))
        .unwrap_or("App".to_string())
}

fn resolve_group_id(target: &SemanticsTarget, group_by_pid: bool) -> Option<String> {
    let vt = &target.video_target;
    let is_app_window = vt.kind.as_deref().map(|kind| kind == "app-window").unwrap_or(false);
    let by_pid = mux::mux2_lazy(group_by_pid, (), |_| Some( {
        let bundle = vt
            .app_bundle_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .unwrap_or("unknown-app");
        let pid = vt.pid.unwrap_or(0.0);
        format!("{bundle}:{pid}")
    }), |_| None);
    let bundle = vt.app_bundle_id.as_deref().unwrap_or("").trim();
    let by_bundle = mux::mux2_lazy((!bundle.is_empty()), (), |_| Some( format!("bundle:{bundle}")), |_| None);
    let owner = vt.owner_name.as_deref().unwrap_or("").trim();
    let by_owner = mux::mux2_lazy((!owner.is_empty()), (), |_| Some( format!("owner:{owner}")), |_| None);
    mux::mux2_lazy(is_app_window, (), |_| Some( by_pid.or(by_bundle).or(by_owner)), |_| None)
        .flatten()
}

fn target_pixel_size(target: &SemanticsTarget) -> SurfaceSize {
    let has_source = logic::and(
        target.source_pixel_width.is_some(),
        target.source_pixel_height.is_some(),
    );
    mux::mux_opt_lazy(mux::mux2_lazy(has_source, (), |_| Some( SurfaceSize {
            width: target.source_pixel_width.unwrap_or(0.0),
            height: target.source_pixel_height.unwrap_or(0.0),
        }), |_| None), |value| value, || {
            let rect = target_source_rect(target);
            SurfaceSize {
                width: rect.width,
                height: rect.height,
            }
        })
}

fn group_label(target: &SemanticsTarget) -> String {
    let vt = &target.video_target;
    let owner = vt.owner_name.as_deref().unwrap_or("").trim();
    let bundle = vt.app_bundle_id.as_deref().unwrap_or("").trim();
    let title = vt.title.as_deref().unwrap_or("");
    mux::mux2_lazy((!owner.is_empty()), (), |_| Some( owner.to_string()), |_| None)
        .or(mux::mux2_lazy((!bundle.is_empty()), (), |_| Some( bundle.to_string()), |_| None))
        .or(mux::mux2_lazy((!title.is_empty()), (), |_| Some( title.to_string()), |_| None))
        .unwrap_or(target.stream_target_id.clone())
}

fn build_groups(request: &SemanticsGroupsRequest) -> SemanticsGroupsOutcome {
    let mut groups: Vec<SemanticsGroupOutcome> = Vec::new();
    for (target_index, target) in request.targets.iter().enumerate() {
        let group_id = resolve_group_id(target, request.group_by_pid);
        let vt = &target.video_target;
        let bundle = vt
            .app_bundle_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .unwrap_or("unknown-app")
            .to_string();
        let pid = vt.pid.unwrap_or(0.0);
        let label = group_label(target);
        let composite = target
            .composite_windows
            .as_ref()
            .map(|windows| windows.len() > 1)
            .unwrap_or(false);
        group_id
            .and_then(|gid| {
                mux::mux_opt_lazy(groups
                    .iter_mut()
                    .find(|group| group.group_id == gid)
                    .map(|existing| {
                        existing.target_indices.push(target_index);
                        existing.composite_target_index = existing
                            .composite_target_index
                            .or(composite.then_some(target_index));
                    }), |value| Some(value), || {
                        groups.push(SemanticsGroupOutcome {
                            group_id: gid,
                            label,
                            app_bundle_id: bundle,
                            pid,
                            title: resolve_target_app_name(target),
                            target_indices: vec![target_index],
                            composite_target_index: composite.then_some(target_index),
                        });
                        Some(())
                    })
            })
            .map(|_| ());
    }
    let sorted_groups = mux::mux2_lazy(request
        .sort_by_area, (), |_| {
            groups
                .iter()
                .cloned()
                .collect::<Vec<_>>()
                .into_iter()
                .map(|mut group| {
                    group.target_indices.sort_by(|left, right| {
                        let left_area = target_area(&request.targets[*left]);
                        let right_area = target_area(&request.targets[*right]);
                        right_area.partial_cmp(&left_area).unwrap_or(Ordering::Equal)
                    });
                    let primary_title = group
                        .target_indices
                        .first()
                        .map(|index| resolve_target_app_name(&request.targets[*index]))
                        .unwrap_or(group.title.clone());
                    group.title = primary_title;
                    group
                })
                .collect::<Vec<_>>()
        }, |_| groups.clone());
    SemanticsGroupsOutcome { groups: sorted_groups }
}

fn resolve_default_target(request: &DefaultTargetRequest) -> Option<usize> {
    let remembered_index = request
        .remembered_target_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .and_then(|id| request.targets.iter().position(|target| target.stream_target_id == id));
    let desktop_index = request
        .targets
        .iter()
        .position(|target| target_is_desktop(target));
    let first_index = (!request.targets.is_empty()).then_some(0usize);
    remembered_index.or(desktop_index).or(first_index)
}

fn display_source_size(request: &DisplaySourceSizeRequest) -> SurfaceSize {
    let focused = request.focused_window_slot.as_ref().filter(|slot| {
        logic::and(slot.width > 0.0, slot.height > 0.0)
    });
    let frame = request.frame_size.as_ref().filter(|size| {
        logic::and(size.width > 0.0, size.height > 0.0)
    });
    mux::mux_opt_lazy(mux::mux_opt_lazy(focused
        .map(|slot| SurfaceSize {
            width: slot.width,
            height: slot.height,
        }), |value| Some(value), || {
            frame.map(|size| SurfaceSize {
                width: size.width,
                height: size.height,
            })
        }), |value| value, || {
            let rect = target_source_rect(&request.target);
            SurfaceSize {
                width: rect.width.round().max(1.0),
                height: rect.height.round().max(1.0),
            }
        })
}

fn media_content_rect(request: &MediaContentRectRequest) -> Option<SemanticsRect> {
    let media = request.media_rect.as_ref();
    let valid_media = media
        .map(|rect| {
            logic::and(
                logic::and(rect.width.is_finite(), rect.height.is_finite()),
                logic::and(rect.width > 0.0, rect.height > 0.0),
            )
        })
        .unwrap_or(false);
    let has_intrinsic = logic::and(
        logic::and(
            request.intrinsic_width.is_finite(),
            request.intrinsic_height.is_finite(),
        ),
        logic::and(request.intrinsic_width > 0.0, request.intrinsic_height > 0.0),
    );
    mux::mux2_lazy(valid_media, (), |_| Some( {
            let rect = media.cloned().unwrap_or_default();
            let box_aspect = rect.width / rect.height;
            let media_aspect = request.intrinsic_width / request.intrinsic_height;
            let use_width = logic::and(has_intrinsic, media_aspect > box_aspect);
            let use_height = logic::and(has_intrinsic, !(media_aspect > box_aspect));
            let painted_width = mux::mux2_lazy(use_height, (), |_| rect.height * media_aspect, |_| rect.width);
            let painted_height = mux::mux2_lazy(use_width, (), |_| rect.width / media_aspect, |_| rect.height);
            let painted_left = mux::mux2_lazy(use_height, (), |_| rect.left_px() + (rect.width - painted_width) / 2.0, |_| rect.left_px());
            let painted_top = mux::mux2_lazy(use_width, (), |_| rect.top_px() + (rect.height - painted_height) / 2.0, |_| rect.top_px());
            SemanticsRect {
                x: painted_left - request.surface_left,
                y: painted_top - request.surface_top,
                width: painted_width,
                height: painted_height,
            }
        }), |_| None)
}

impl SemanticsRect {
    fn left_px(&self) -> f64 {
        self.x
    }

    fn top_px(&self) -> f64 {
        self.y
    }
}

fn aspect_rect(surface: &SurfaceSize, source: &SurfaceSize, vertical_align: Option<&str>) -> SemanticsRect {
    let surface_width = surface.width.max(1.0);
    let surface_height = surface.height.max(1.0);
    let source_width = source.width.max(1.0);
    let source_height = source.height.max(1.0);
    let scale_ratio = (surface_width / source_width).min(surface_height / source_height);
    let base_width = source_width * scale_ratio;
    let base_height = source_height * scale_ratio;
    let top_aligned = vertical_align.map(|align| align == "top").unwrap_or(false);
    SemanticsRect {
        x: (surface_width - base_width) / 2.0,
        y: top_aligned
            .then_some(0.0)
            .unwrap_or((surface_height - base_height) / 2.0),
        width: base_width,
        height: base_height,
    }
}

fn zoomed_content_rect(request: &ZoomedContentRectRequest) -> ZoomedContentRectOutcome {
    let base = aspect_rect(&request.surface, &request.source, request.vertical_align.as_deref());
    let scale = request.viewport.scale.max(1.0);
    let scaled_width = base.width * scale;
    let scaled_height = base.height * scale;
    ZoomedContentRectOutcome {
        base: base.clone(),
        content: SemanticsRect {
            x: base.x - (scaled_width - base.width) / 2.0 + request.viewport.pan_x,
            y: base.y - (scaled_height - base.height) / 2.0 + request.viewport.pan_y,
            width: scaled_width,
            height: scaled_height,
        },
    }
}

fn canvas_pixel_size(request: &CanvasPixelSizeRequest) -> SurfaceSize {
    let safe_width = request.source_width.round().max(1.0);
    let safe_height = request.source_height.round().max(1.0);
    let max_edge = mux::mux_opt_lazy(request
        .pip_active
        .then_some(640.0), |value| value, || {
            mux::mux2_lazy(request
                .preserve_source_resolution, (), |_| safe_width.max(safe_height), |_| 1920.0)
        });
    let source_max_edge = safe_width.max(safe_height);
    let scale_down = mux::mux2_lazy((source_max_edge > max_edge), (), |_| max_edge / source_max_edge, |_| 1.0);
    SurfaceSize {
        width: (safe_width * scale_down).round().max(1.0),
        height: (safe_height * scale_down).round().max(1.0),
    }
}

fn normalized_point(request: &NormalizedPointRequest) -> Option<NormalizedPoint> {
    let valid = [
        request.surface_rect.width,
        request.surface_rect.height,
        request.content_rect.width,
        request.content_rect.height,
        request.source_rect.width,
        request.source_rect.height,
    ]
    .iter()
    .all(|value| *value > 0.0);
    let normalized_x =
        (request.client_x - request.surface_rect.x - request.content_rect.x) / request.content_rect.width.max(1.0);
    let normalized_y =
        (request.client_y - request.surface_rect.y - request.content_rect.y) / request.content_rect.height.max(1.0);
    let in_bounds = logic::and(
        logic::and(normalized_x >= 0.0, normalized_x <= 1.0),
        logic::and(normalized_y >= 0.0, normalized_y <= 1.0),
    );
    mux::mux2_lazy(logic::and(valid, in_bounds), (), |_| Some( NormalizedPoint {
        x: request.source_rect.x + normalized_x * request.source_rect.width,
        y: request.source_rect.y + normalized_y * request.source_rect.height,
        normalized_x,
        normalized_y,
    }), |_| None)
}

fn tiled_viewer_crop(request: &TiledViewerCropRequest) -> Option<NormalizedCropRect> {
    let slots = request
        .slots
        .as_ref()
        .filter(|slots| !slots.is_empty())
        .filter(|_| !request.wanted_target_ids.is_empty());
    let wanted: HashSet<&str> = request.wanted_target_ids.iter().map(String::as_str).collect();
    slots.and_then(|slots| {
        let active = request.active_target.as_ref();
        let matched: Vec<&TiledSlot> = slots
            .iter()
            .filter(|slot| {
                let by_id = wanted.contains(slot.target_id.as_str());
                let by_active = active
                    .and_then(|target| target.pid)
                    .map(|pid| {
                        logic::and(
                            pid == slot.pid,
                            target_window_matches(active, slot),
                        )
                    })
                    .unwrap_or(false);
                logic::or(by_id, by_active)
            })
            .collect();
        mux::mux2_lazy((!matched.is_empty()), (), |_| Some( {
            let min_x = matched.iter().map(|slot| slot.nx).fold(1.0f64, f64::min);
            let min_y = matched.iter().map(|slot| slot.ny).fold(1.0f64, f64::min);
            let max_x = matched
                .iter()
                .map(|slot| slot.nx + slot.nw)
                .fold(0.0f64, f64::max);
            let max_y = matched
                .iter()
                .map(|slot| slot.ny + slot.nh)
                .fold(0.0f64, f64::max);
            let nw = max_x - min_x;
            let nh = max_y - min_y;
            let invalid = logic::or(
                logic::or(nw <= 0.01, nh <= 0.01),
                logic::and(nw >= 0.995, nh >= 0.995),
            );
            (!invalid).then_some(NormalizedCropRect {
                nx: min_x,
                ny: min_y,
                nw,
                nh,
            })
        }), |_| None)?
    })
}

fn target_window_matches(active: Option<&ActiveTiledTarget>, slot: &TiledSlot) -> bool {
    active
        .and_then(|target| target.window_id.as_deref())
        .map(|window_id| window_id == slot.window_id.to_string())
        .unwrap_or(false)
}

fn parse_number_value(value: Option<&serde_json::Value>) -> f64 {
    value
        .and_then(|raw| {
            mux::mux_opt_lazy(raw.as_f64(), |value| Some(value), || {
                raw.as_str()
                    .and_then(|text| text.parse::<f64>().ok())
            })
        })
        .unwrap_or(0.0)
}

fn preview_slots(request: &PreviewSlotsRequest) -> PreviewSlotsOutcome {
    let count = request.targets.len();
    let rows = (count <= 2).then_some(1usize).unwrap_or(2usize);
    let cols = (count <= 2)
        .then_some(count)
        .unwrap_or((count + 1) / 2);
    let safe_cols = cols.max(1);
    let safe_rows = rows.max(1);
    let slots = request
        .targets
        .iter()
        .enumerate()
        .map(|(index, target)| {
            let row = index / safe_cols;
            let col = index % safe_cols;
            let bounds = target.video_target.window_bounds_top_left_px.as_ref();
            let orig_width = bounds
                .filter(|size| logic::and(size.width.is_finite(), size.width > 0.0))
                .map(|size| size.width.round());
            let orig_height = bounds
                .filter(|size| logic::and(size.height.is_finite(), size.height > 0.0))
                .map(|size| size.height.round());
            let owner = target.video_target.owner_name.as_deref().unwrap_or("");
            let title = target.video_target.title.as_deref().unwrap_or("");
            PreviewSlotOutcome {
                target_id: target.stream_target_id.clone(),
                pid: target.video_target.pid,
                window_id: parse_number_value(target.video_target.window_id.as_ref()),
                nx: col as f64 / safe_cols as f64,
                ny: row as f64 / safe_rows as f64,
                nw: 1.0 / safe_cols as f64,
                nh: 1.0 / safe_rows as f64,
                orig_width,
                orig_height,
                title: mux::mux2_lazy((!owner.is_empty()), (), |_| Some( owner.to_string()), |_| None)
                    .or(mux::mux2_lazy((!title.is_empty()), (), |_| Some( title.to_string()), |_| None))
                    .unwrap_or("App".to_string()),
            }
        })
        .collect();
    PreviewSlotsOutcome { slots }
}

fn pixel_budget_bitrate(
    cold: &RemoteWindowSemanticsColdPolicy,
    preset: &str,
    pixels: f64,
    fps: Option<f64>,
) -> f64 {
    let safe_fps = fps
        .filter(|value| value.is_finite())
        .unwrap_or(30.0)
        .clamp(5.0, 144.0);
    let balanced = lut::ordered_rule_decide(
        cold.pixel_budgets,
        |rule| rule.preset == "balanced",
        |rule| Ok(*rule),
        PIXEL_BUDGET_PRESET_TABLE[1],
    )
    .unwrap_or(PIXEL_BUDGET_PRESET_TABLE[1]);
    let spec = lut::ordered_rule_decide(
        cold.pixel_budgets,
        |rule| rule.preset == preset,
        |rule| Ok(*rule),
        balanced,
    )
    .unwrap_or(balanced);
    let max_bps = (safe_fps > 30.0)
        .then_some(spec.max_bps_high_fps)
        .unwrap_or(spec.max_bps30);
    let pixel_rate_ratio = (pixels / REF_4K_PIXELS) * (safe_fps / 30.0);
    let scaled = (REF_4K30_SHARP_BPS * spec.ratio * pixel_rate_ratio).round();
    scaled.max(spec.floor_bps).min(max_bps)
}

fn stream_bitrate(cold: &RemoteWindowSemanticsColdPolicy, request: &StreamBitrateRequest) -> f64 {
    let fps = request.fps;
    let pixel_result = request
        .pixels
        .map(|pixels| pixel_budget_bitrate(cold, &request.preset, pixels, fps));
    let width = request.width.unwrap_or(3840.0);
    let height = request.height.unwrap_or(2160.0);
    let safe_width = width
        .is_finite()
        .then_some(width)
        .unwrap_or(3840.0)
        .clamp(320.0, 3840.0);
    let safe_height = height
        .is_finite()
        .then_some(height)
        .unwrap_or(2160.0)
        .clamp(240.0, 2160.0);
    mux::mux_opt_lazy(pixel_result, |value| value, || {
        pixel_budget_bitrate(cold, &request.preset, safe_width * safe_height, fps)
    })
}

fn playout_delay(cold: &RemoteWindowSemanticsColdPolicy, request: &PlayoutDelayRequest) -> f64 {
    let path = mux::mux2_lazy(cold
        .playout_delays
        .iter()
        .any(|rule| rule.path_kind == request.path_kind), (), |_| request.path_kind.as_str(), |_| "unknown");
    let exact = lut::ordered_rule_decide(
        cold.playout_delays,
        |rule| logic::and(rule.path_kind == path, rule.preset == request.preset),
        |rule| Ok(Some(rule.delay_sec)),
        None,
    )
    .unwrap_or(None);
    mux::mux_opt_lazy(exact, |value| Some(value), || {
            lut::ordered_rule_decide(
                cold.playout_delays,
                |rule| logic::and(rule.path_kind == path, rule.preset == "balanced"),
                |rule| Ok(Some(rule.delay_sec)),
                None,
            )
            .unwrap_or(None)
        })
        .unwrap_or(0.05)
}

fn parse_ipv4(ip: &str) -> Option<[u8; 4]> {
    pipeline_runtime::operators::parse_gate::parse_ipv4_octets(ip)
}

fn is_private_lan_ipv4(ip: &str) -> bool {
    let octets = parse_ipv4(ip);
    let starts_private = logic::or(ip.starts_with("192.168."), ip.starts_with("10."));
    let rfc1918_172 = ip.starts_with("172.")
        && octets
            .map(|value| (16..=31).contains(&value[1]))
            .unwrap_or(false);
    logic::or(starts_private, rfc1918_172)
}

fn is_tailscale_cgnat_ipv4(ip: &str) -> bool {
    ip.starts_with("100.")
        && parse_ipv4(ip)
            .map(|octets| (64..=127).contains(&octets[1]))
            .unwrap_or(false)
}

fn same_ipv4_prefix24(a: &str, b: &str) -> bool {
    let pa: Vec<&str> = a.split('.').collect();
    let pb: Vec<&str> = b.split('.').collect();
    mux::mux2_lazy(logic::and(pa.len() == 4, pb.len() == 4), (), |_| {
        logic::and(
            logic::and(pa[0] == pb[0], pa[1] == pb[1]),
            pa[2] == pb[2],
        )
    }, |_| false)
}

fn ice_condition_matches(
    condition: u8,
    candidate_type: &str,
    is_private: bool,
    is_tailscale: bool,
    same_subnet: bool,
) -> bool {
    let host = candidate_type == "host";
    let srflx = logic::or(candidate_type == "srflx", candidate_type == "prflx");
    logic::or(
        logic::or(
            logic::and(
                condition == 0,
                logic::and(host, logic::and(is_private, same_subnet)),
            ),
            logic::and(condition == 1, logic::and(host, is_private)),
        ),
        logic::or(
            logic::or(
                logic::and(condition == 2, srflx),
                logic::and(condition == 3, logic::and(host, is_tailscale)),
            ),
            logic::and(condition == 4, candidate_type == "relay"),
        ),
    )
}

fn ice_direct_tier(
    cold: &RemoteWindowSemanticsColdPolicy,
    request: &IceDirectTierRequest,
) -> IceDirectTierOutcome {
    let trimmed = request
        .candidate_str
        .trim()
        .strip_prefix("a=")
        .unwrap_or(request.candidate_str.trim());
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    let ip = parts.get(4).unwrap_or(&"").trim().to_string();
    let candidate_type = parts
        .iter()
        .position(|part| *part == "typ")
        .and_then(|index| parts.get(index + 1))
        .unwrap_or(&"")
        .to_lowercase();
    let clean_preferred = request
        .preferred_host_ip
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_string();
    let preferred_private = logic::and(
        !clean_preferred.is_empty(),
        is_private_lan_ipv4(&clean_preferred),
    );
    let is_private = logic::and(!ip.is_empty(), logic::and(!ip.contains(':'), is_private_lan_ipv4(&ip)));
    let is_tailscale = logic::and(
        !ip.is_empty(),
        logic::or(
            is_tailscale_cgnat_ipv4(&ip),
            ip.to_lowercase().starts_with("fd7a:115c:a1e0:"),
        ),
    );
    let same_subnet = logic::and(
        preferred_private,
        logic::and(is_private, same_ipv4_prefix24(&ip, &clean_preferred)),
    );
    let matched = lut::ordered_rule_decide(
        cold.ice_tiers,
        |rule| {
            ice_condition_matches(
                rule.condition,
                &candidate_type,
                is_private,
                is_tailscale,
                same_subnet,
            )
        },
        |rule| Ok(Some(*rule)),
        None,
    )
    .unwrap_or(None);
    matched
        .map(|rule| IceDirectTierOutcome {
            tier: rule.tier.to_string(),
            delay_ms: preferred_private
                .then_some(rule.preferred_private_delay_ms)
                .unwrap_or(rule.delay_ms),
            ip: mux::mux2_lazy((!ip.is_empty()), (), |_| Some( ip.clone()), |_| None),
        })
        .unwrap_or(IceDirectTierOutcome {
            tier: "unknown".to_string(),
            delay_ms: 0,
            ip: mux::mux2_lazy((!ip.is_empty()), (), |_| Some( ip.clone()), |_| None),
        })
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

fn prepare_passthrough<C, R>(_cold: &C, request: R) -> Result<R, String> {
    Ok(request)
}

fn chip_prepare_target_semantics(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: TargetSemanticsRequest,
) -> Result<TargetSemanticsRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_target_semantics(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: TargetSemanticsRequest,
) -> Result<TargetSemanticsOutcome, String> {
    let pixel = target_pixel_size(&request.target);
    Ok(TargetSemanticsOutcome {
        is_desktop: target_is_desktop(&request.target),
        area: target_area(&request.target),
        app_name: resolve_target_app_name(&request.target),
        group_id: resolve_group_id(&request.target, request.group_by_pid),
        source_rect: target_source_rect(&request.target),
        pixel_width: pixel.width,
        pixel_height: pixel.height,
    })
}

#[compile_chips(typed)]
pub fn target_semantics_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    TargetSemanticsRequest,
    TargetSemanticsOutcome,
> {
    StaticChain::bind_chips(
        "window.semantics_target",
        "target_semantics_request",
        "target_semantics_outcome",
        [
            Chip::new(
                "prepare_target_semantics",
                "target_semantics_request",
                "target_semantics_facts",
                Effect::Pure,
                chip_prepare_target_semantics,
            ),
            Chip::new(
                "decide_target_semantics",
                "target_semantics_facts",
                "target_semantics_outcome",
                Effect::Pure,
                chip_decide_target_semantics,
            ),
        ],
    )
}

fn chip_prepare_semantics_groups(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: SemanticsGroupsRequest,
) -> Result<SemanticsGroupsRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_semantics_groups(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: SemanticsGroupsRequest,
) -> Result<SemanticsGroupsOutcome, String> {
    Ok(build_groups(&request))
}

#[compile_chips(typed)]
pub fn semantics_groups_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    SemanticsGroupsRequest,
    SemanticsGroupsOutcome,
> {
    StaticChain::bind_chips(
        "window.semantics_groups",
        "semantics_groups_request",
        "semantics_groups_outcome",
        [
            Chip::new(
                "prepare_semantics_groups",
                "semantics_groups_request",
                "semantics_groups_facts",
                Effect::Pure,
                chip_prepare_semantics_groups,
            ),
            Chip::new(
                "decide_semantics_groups",
                "semantics_groups_facts",
                "semantics_groups_outcome",
                Effect::Pure,
                chip_decide_semantics_groups,
            ),
        ],
    )
}

fn chip_prepare_default_target(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: DefaultTargetRequest,
) -> Result<DefaultTargetRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_default_target(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: DefaultTargetRequest,
) -> Result<TargetIndexOutcome, String> {
    Ok(TargetIndexOutcome {
        target_index: resolve_default_target(&request),
    })
}

#[compile_chips(typed)]
pub fn default_target_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    DefaultTargetRequest,
    TargetIndexOutcome,
> {
    StaticChain::bind_chips(
        "window.semantics_default_target",
        "default_target_request",
        "default_target_outcome",
        [
            Chip::new(
                "prepare_default_target",
                "default_target_request",
                "default_target_facts",
                Effect::Pure,
                chip_prepare_default_target,
            ),
            Chip::new(
                "decide_default_target",
                "default_target_facts",
                "default_target_outcome",
                Effect::Pure,
                chip_decide_default_target,
            ),
        ],
    )
}

fn chip_prepare_display_source_size(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: DisplaySourceSizeRequest,
) -> Result<DisplaySourceSizeRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_display_source_size(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: DisplaySourceSizeRequest,
) -> Result<SurfaceSize, String> {
    Ok(display_source_size(&request))
}

#[compile_chips(typed)]
pub fn display_source_size_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    DisplaySourceSizeRequest,
    SurfaceSize,
> {
    StaticChain::bind_chips(
        "window.display_source_size",
        "display_source_size_request",
        "display_source_size_outcome",
        [
            Chip::new(
                "prepare_display_source_size",
                "display_source_size_request",
                "display_source_size_facts",
                Effect::Pure,
                chip_prepare_display_source_size,
            ),
            Chip::new(
                "decide_display_source_size",
                "display_source_size_facts",
                "display_source_size_outcome",
                Effect::Pure,
                chip_decide_display_source_size,
            ),
        ],
    )
}

fn chip_prepare_media_content_rect(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: MediaContentRectRequest,
) -> Result<MediaContentRectRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_media_content_rect(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: MediaContentRectRequest,
) -> Result<MediaContentRectOutcome, String> {
    Ok(MediaContentRectOutcome {
        rect: media_content_rect(&request),
    })
}

#[compile_chips(typed)]
pub fn media_content_rect_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    MediaContentRectRequest,
    MediaContentRectOutcome,
> {
    StaticChain::bind_chips(
        "window.media_content_rect",
        "media_content_rect_request",
        "media_content_rect_outcome",
        [
            Chip::new(
                "prepare_media_content_rect",
                "media_content_rect_request",
                "media_content_rect_facts",
                Effect::Pure,
                chip_prepare_media_content_rect,
            ),
            Chip::new(
                "decide_media_content_rect",
                "media_content_rect_facts",
                "media_content_rect_outcome",
                Effect::Pure,
                chip_decide_media_content_rect,
            ),
        ],
    )
}

fn chip_prepare_aspect_rect(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: AspectRectRequest,
) -> Result<AspectRectRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_aspect_rect(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: AspectRectRequest,
) -> Result<SemanticsRect, String> {
    Ok(aspect_rect(
        &request.surface,
        &request.source,
        request.vertical_align.as_deref(),
    ))
}

#[compile_chips(typed)]
pub fn aspect_rect_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    AspectRectRequest,
    SemanticsRect,
> {
    StaticChain::bind_chips(
        "window.aspect_rect",
        "aspect_rect_request",
        "aspect_rect_outcome",
        [
            Chip::new(
                "prepare_aspect_rect",
                "aspect_rect_request",
                "aspect_rect_facts",
                Effect::Pure,
                chip_prepare_aspect_rect,
            ),
            Chip::new(
                "decide_aspect_rect",
                "aspect_rect_facts",
                "aspect_rect_outcome",
                Effect::Pure,
                chip_decide_aspect_rect,
            ),
        ],
    )
}

fn chip_prepare_zoomed_content_rect(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: ZoomedContentRectRequest,
) -> Result<ZoomedContentRectRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_zoomed_content_rect(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: ZoomedContentRectRequest,
) -> Result<ZoomedContentRectOutcome, String> {
    Ok(zoomed_content_rect(&request))
}

#[compile_chips(typed)]
pub fn zoomed_content_rect_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    ZoomedContentRectRequest,
    ZoomedContentRectOutcome,
> {
    StaticChain::bind_chips(
        "window.zoomed_content_rect",
        "zoomed_content_rect_request",
        "zoomed_content_rect_outcome",
        [
            Chip::new(
                "prepare_zoomed_content_rect",
                "zoomed_content_rect_request",
                "zoomed_content_rect_facts",
                Effect::Pure,
                chip_prepare_zoomed_content_rect,
            ),
            Chip::new(
                "decide_zoomed_content_rect",
                "zoomed_content_rect_facts",
                "zoomed_content_rect_outcome",
                Effect::Pure,
                chip_decide_zoomed_content_rect,
            ),
        ],
    )
}

fn chip_prepare_canvas_pixel_size(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: CanvasPixelSizeRequest,
) -> Result<CanvasPixelSizeRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_canvas_pixel_size(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: CanvasPixelSizeRequest,
) -> Result<SurfaceSize, String> {
    Ok(canvas_pixel_size(&request))
}

#[compile_chips(typed)]
pub fn canvas_pixel_size_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    CanvasPixelSizeRequest,
    SurfaceSize,
> {
    StaticChain::bind_chips(
        "window.canvas_pixel_size",
        "canvas_pixel_size_request",
        "canvas_pixel_size_outcome",
        [
            Chip::new(
                "prepare_canvas_pixel_size",
                "canvas_pixel_size_request",
                "canvas_pixel_size_facts",
                Effect::Pure,
                chip_prepare_canvas_pixel_size,
            ),
            Chip::new(
                "decide_canvas_pixel_size",
                "canvas_pixel_size_facts",
                "canvas_pixel_size_outcome",
                Effect::Pure,
                chip_decide_canvas_pixel_size,
            ),
        ],
    )
}

fn chip_prepare_normalized_point(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: NormalizedPointRequest,
) -> Result<NormalizedPointRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_normalized_point(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: NormalizedPointRequest,
) -> Result<NormalizedPointOutcome, String> {
    Ok(NormalizedPointOutcome {
        point: normalized_point(&request),
    })
}

#[compile_chips(typed)]
pub fn normalized_point_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    NormalizedPointRequest,
    NormalizedPointOutcome,
> {
    StaticChain::bind_chips(
        "window.normalized_point",
        "normalized_point_request",
        "normalized_point_outcome",
        [
            Chip::new(
                "prepare_normalized_point",
                "normalized_point_request",
                "normalized_point_facts",
                Effect::Pure,
                chip_prepare_normalized_point,
            ),
            Chip::new(
                "decide_normalized_point",
                "normalized_point_facts",
                "normalized_point_outcome",
                Effect::Pure,
                chip_decide_normalized_point,
            ),
        ],
    )
}

fn chip_prepare_tiled_viewer_crop(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: TiledViewerCropRequest,
) -> Result<TiledViewerCropRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_tiled_viewer_crop(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: TiledViewerCropRequest,
) -> Result<TiledViewerCropOutcome, String> {
    Ok(TiledViewerCropOutcome {
        crop: tiled_viewer_crop(&request),
    })
}

#[compile_chips(typed)]
pub fn tiled_viewer_crop_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    TiledViewerCropRequest,
    TiledViewerCropOutcome,
> {
    StaticChain::bind_chips(
        "window.tiled_viewer_crop",
        "tiled_viewer_crop_request",
        "tiled_viewer_crop_outcome",
        [
            Chip::new(
                "prepare_tiled_viewer_crop",
                "tiled_viewer_crop_request",
                "tiled_viewer_crop_facts",
                Effect::Pure,
                chip_prepare_tiled_viewer_crop,
            ),
            Chip::new(
                "decide_tiled_viewer_crop",
                "tiled_viewer_crop_facts",
                "tiled_viewer_crop_outcome",
                Effect::Pure,
                chip_decide_tiled_viewer_crop,
            ),
        ],
    )
}

fn chip_prepare_preview_slots(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: PreviewSlotsRequest,
) -> Result<PreviewSlotsRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_preview_slots(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: PreviewSlotsRequest,
) -> Result<PreviewSlotsOutcome, String> {
    Ok(preview_slots(&request))
}

#[compile_chips(typed)]
pub fn preview_slots_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    PreviewSlotsRequest,
    PreviewSlotsOutcome,
> {
    StaticChain::bind_chips(
        "window.preview_slots",
        "preview_slots_request",
        "preview_slots_outcome",
        [
            Chip::new(
                "prepare_preview_slots",
                "preview_slots_request",
                "preview_slots_facts",
                Effect::Pure,
                chip_prepare_preview_slots,
            ),
            Chip::new(
                "decide_preview_slots",
                "preview_slots_facts",
                "preview_slots_outcome",
                Effect::Pure,
                chip_decide_preview_slots,
            ),
        ],
    )
}

fn chip_prepare_stream_bitrate(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: StreamBitrateRequest,
) -> Result<StreamBitrateRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_stream_bitrate(
    cold: &RemoteWindowSemanticsColdPolicy,
    request: StreamBitrateRequest,
) -> Result<BitrateOutcome, String> {
    Ok(BitrateOutcome {
        bitrate_bps: stream_bitrate(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn stream_bitrate_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    StreamBitrateRequest,
    BitrateOutcome,
> {
    StaticChain::bind_chips(
        "window.stream_bitrate",
        "stream_bitrate_request",
        "stream_bitrate_outcome",
        [
            Chip::new(
                "prepare_stream_bitrate",
                "stream_bitrate_request",
                "stream_bitrate_facts",
                Effect::Pure,
                chip_prepare_stream_bitrate,
            ),
            Chip::new(
                "decide_stream_bitrate",
                "stream_bitrate_facts",
                "stream_bitrate_outcome",
                Effect::Pure,
                chip_decide_stream_bitrate,
            ),
        ],
    )
}

fn chip_prepare_playout_delay(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: PlayoutDelayRequest,
) -> Result<PlayoutDelayRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_playout_delay(
    cold: &RemoteWindowSemanticsColdPolicy,
    request: PlayoutDelayRequest,
) -> Result<PlayoutDelayOutcome, String> {
    Ok(PlayoutDelayOutcome {
        delay_sec: playout_delay(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn playout_delay_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    PlayoutDelayRequest,
    PlayoutDelayOutcome,
> {
    StaticChain::bind_chips(
        "window.playout_delay",
        "playout_delay_request",
        "playout_delay_outcome",
        [
            Chip::new(
                "prepare_playout_delay",
                "playout_delay_request",
                "playout_delay_facts",
                Effect::Pure,
                chip_prepare_playout_delay,
            ),
            Chip::new(
                "decide_playout_delay",
                "playout_delay_facts",
                "playout_delay_outcome",
                Effect::Pure,
                chip_decide_playout_delay,
            ),
        ],
    )
}

fn chip_prepare_ice_direct_tier(
    _cold: &RemoteWindowSemanticsColdPolicy,
    request: IceDirectTierRequest,
) -> Result<IceDirectTierRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_ice_direct_tier(
    cold: &RemoteWindowSemanticsColdPolicy,
    request: IceDirectTierRequest,
) -> Result<IceDirectTierOutcome, String> {
    Ok(ice_direct_tier(cold, &request))
}

#[compile_chips(typed)]
pub fn ice_direct_tier_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    IceDirectTierRequest,
    IceDirectTierOutcome,
> {
    StaticChain::bind_chips(
        "window.ice_direct_tier",
        "ice_direct_tier_request",
        "ice_direct_tier_outcome",
        [
            Chip::new(
                "prepare_ice_direct_tier",
                "ice_direct_tier_request",
                "ice_direct_tier_facts",
                Effect::Pure,
                chip_prepare_ice_direct_tier,
            ),
            Chip::new(
                "decide_ice_direct_tier",
                "ice_direct_tier_facts",
                "ice_direct_tier_outcome",
                Effect::Pure,
                chip_decide_ice_direct_tier,
            ),
        ],
    )
}

#[derive(Debug, Clone, Copy)]
struct DynamicPlayoutFacts {
    rule: DynamicPlayoutDelayRule,
    current_delay_ms: u32,
    clean_streak_ticks: u32,
    is_heavy: bool,
    is_mild: bool,
}

fn chip_prepare_dynamic_playout_delay(
    cold: &RemoteWindowSemanticsColdPolicy,
    request: DynamicPlayoutDelayRequest,
) -> Result<DynamicPlayoutFacts, String> {
    let has_path = cold
        .dynamic_playout_delays
        .iter()
        .any(|row| row.path_kind == request.path_kind);
    let path = mux::mux2(has_path, request.path_kind.as_str(), "unknown");
    let rule = lut::pla_unique(
        cold.dynamic_playout_delays,
        |row| {
            logic::and3(
                row.path_kind == path,
                row.is_mobile_client.is_none_or(|v| cmp::eq(v, request.is_mobile_client)),
                row.game_mode.is_none_or(|v| cmp::eq(v, request.game_mode)),
            )
        },
        |row| Ok(*row),
    )?;
    let jitter = arith::clamp_f64(request.jitter_ms, 0.0, 5000.0);
    let loss = arith::clamp_f64(request.loss_pct, 0.0, 100.0);
    let is_heavy = logic::or3(
        cmp::ge(jitter, rule.heavy_jitter_ms),
        cmp::ge(loss, rule.heavy_loss_pct),
        cmp::gt(request.freeze_delta, 0),
    );
    let is_mild = logic::or3(
        cmp::ge(jitter, rule.mild_jitter_ms),
        cmp::ge(loss, rule.mild_loss_pct),
        cmp::gt(request.pli_delta.saturating_add(request.frames_dropped_delta), 0),
    );
    Ok(DynamicPlayoutFacts {
        rule,
        current_delay_ms: request.current_delay_ms,
        clean_streak_ticks: request.clean_streak_ticks,
        is_heavy,
        is_mild,
    })
}

fn chip_decide_dynamic_playout_delay(
    _cold: &RemoteWindowSemanticsColdPolicy,
    facts: DynamicPlayoutFacts,
) -> Result<DynamicPlayoutDelayOutcome, String> {
    let r = facts.rule;
    let clamped_current = arith::clamp_u32(facts.current_delay_ms, r.base_delay_ms, r.max_delay_ms);
    let expanded_heavy = arith::clamp_u32(
        arith::max_u32(clamped_current, r.heavy_delay_ms),
        r.base_delay_ms,
        r.max_delay_ms,
    );
    let expanded_mild = arith::clamp_u32(
        arith::max_u32(clamped_current, r.mild_delay_ms),
        r.base_delay_ms,
        r.max_delay_ms,
    );
    let is_clean = logic::and(logic::not(facts.is_heavy), logic::not(facts.is_mild));
    let next_streak_raw = facts.clean_streak_ticks.saturating_add(1);
    let can_recover = logic::and(is_clean, cmp::ge(next_streak_raw, r.clean_ticks_to_recover));
    let stepped_down = arith::clamp_u32(
        clamped_current.saturating_sub(r.step_down_ms),
        r.base_delay_ms,
        r.max_delay_ms,
    );
    let clean_next_delay = mux::mux2(can_recover, stepped_down, clamped_current);
    let next_delay_ms = mux::priority_mux(
        [(facts.is_heavy, expanded_heavy), (facts.is_mild, expanded_mild)],
        clean_next_delay,
    );
    let next_clean_streak_ticks = mux::priority_mux(
        [(facts.is_heavy, 0u32), (facts.is_mild, 0u32), (can_recover, 0u32)],
        next_streak_raw,
    );
    let mode = mux::priority_mux(
        [
            (facts.is_heavy, "expand-heavy"),
            (facts.is_mild, "expand-mild"),
            (can_recover, "recover-step"),
        ],
        "hold",
    );
    Ok(DynamicPlayoutDelayOutcome {
        next_delay_ms,
        next_clean_streak_ticks,
        mode: mode.to_string(),
    })
}

#[compile_chips(typed)]
pub fn dynamic_playout_delay_chips() -> impl CompositeChip<
    RemoteWindowSemanticsColdPolicy,
    DynamicPlayoutDelayRequest,
    DynamicPlayoutDelayOutcome,
> {
    StaticChain::bind_chips(
        "window.dynamic_playout_delay",
        "dynamic_playout_request",
        "dynamic_playout_outcome",
        [
            Chip::new(
                "prepare_dynamic_playout_delay",
                "dynamic_playout_request",
                "dynamic_playout_facts",
                Effect::Pure,
                chip_prepare_dynamic_playout_delay,
            ),
            Chip::new(
                "decide_dynamic_playout_delay",
                "dynamic_playout_facts",
                "dynamic_playout_outcome",
                Effect::Pure,
                chip_decide_dynamic_playout_delay,
            ),
        ],
    )
}

#[cfg(test)]
mod dynamic_playout_delay_tests {
    use super::*;

    #[test]
    fn elastic_playout_expands_on_jitter_loss_and_recovers_after_clean_streak() {
        let req = |cur: u32, streak: u32, jitter: f64, loss: f64, freeze: u32| DynamicPlayoutDelayRequest {
            path_kind: "relay".to_string(),
            is_mobile_client: false,
            game_mode: false,
            current_delay_ms: cur,
            clean_streak_ticks: streak,
            jitter_ms: jitter,
            loss_pct: loss,
            freeze_delta: freeze,
            pli_delta: 0,
            frames_dropped_delta: 0,
        };
        let mild = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(30, 0, 20.0, 0.0, 0))
            .unwrap();
        assert_eq!(mild.next_delay_ms, 65);
        assert_eq!(mild.next_clean_streak_ticks, 0);
        assert_eq!(mild.mode, "expand-mild");

        let heavy = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(65, 2, 0.0, 3.5, 0))
            .unwrap();
        assert_eq!(heavy.next_delay_ms, 105);
        assert_eq!(heavy.mode, "expand-heavy");

        let hold = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(105, 1, 2.0, 0.0, 0))
            .unwrap();
        assert_eq!(hold.next_delay_ms, 105);
        assert_eq!(hold.next_clean_streak_ticks, 2);
        assert_eq!(hold.mode, "hold");

        let recover = dynamic_playout_delay_chips()
            .run(&DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY, req(105, 3, 2.0, 0.0, 0))
            .unwrap();
        assert_eq!(recover.next_delay_ms, 97);
        assert_eq!(recover.next_clean_streak_ticks, 0);
        assert_eq!(recover.mode, "recover-step");
    }

    #[test]
    fn swapping_dynamic_playout_table_changes_behavior_purely_from_data() {
        let custom_rows: &[DynamicPlayoutDelayRule] = &[DynamicPlayoutDelayRule {
            path_kind: "relay",
            is_mobile_client: None,
            game_mode: None,
            base_delay_ms: 40,
            mild_delay_ms: 88,
            heavy_delay_ms: 140,
            max_delay_ms: 160,
            step_down_ms: 12,
            clean_ticks_to_recover: 2,
            mild_jitter_ms: 10.0,
            heavy_jitter_ms: 30.0,
            mild_loss_pct: 1.0,
            heavy_loss_pct: 5.0,
        }];
        let custom = RemoteWindowSemanticsColdPolicy {
            dynamic_playout_delays: custom_rows,
            ..DEFAULT_REMOTE_WINDOW_SEMANTICS_COLD_POLICY
        };
        let out = dynamic_playout_delay_chips()
            .run(
                &custom,
                DynamicPlayoutDelayRequest {
                    path_kind: "relay".to_string(),
                    is_mobile_client: false,
                    game_mode: false,
                    current_delay_ms: 40,
                    clean_streak_ticks: 0,
                    jitter_ms: 15.0,
                    loss_pct: 0.0,
                    freeze_delta: 0,
                    pli_delta: 0,
                    frames_dropped_delta: 0,
                },
            )
            .unwrap();
        assert_eq!(out.next_delay_ms, 88);
    }
}