//! Compile-time 4-slot `#[compile_chips(typed)]` (`StaticChain::bind_chips`) circuits for
//! `zterm-media-rs`: stream-start candidate preflight, capture-source admission, initial encoder
//! bitrate budget, encoder-pool uplink allocation, near-square multi-window grid packing,
//! desktop-stage registered cell bounds confirmation, desktop-stage grid geometry, stream
//! switch-target arbitration, and remote-clipboard paste target routing.
//!
//! Strictly adheres to AppSDK Chip Spec §2.1, §2.4.1, §3 & §4.1:
//! - Cold Input Slot (`&C`): frozen `@table:decisions` rules & numeric thresholds (zero `()` hollow Cold Slots).
//! - Hot Input Slot (`I`): compact `Copy` value structs (`<= 32` bytes, zero heap clones or JSON DOM).
//! - Intermediate & Output Ports: distinct domain types compiled via `#[compile_chips(typed)]`.
include!("generated/media_chips_tables.rs");
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use std::ops::RangeInclusive;
macro_rules! media_decide {
    ($policy:ty, $name:ident, $facts_ty:ty, $out_ty:ty, $err:literal, |$cold:ident, $pfacts:ident, $prow:ident| $pred:expr, |$ofacts:ident, $orow:ident| $out:expr $(,)?) => {
        fn $name($cold: &$policy, $pfacts: $facts_ty) -> Result<$out_ty, String> {
            let $orow = table_engine::find_rule($cold.rules, |$prow| $pred)
                .map_err(str::to_string)?
                .ok_or_else(|| $err.to_string())?;
            $out
        }
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidatePreflightVerdict {
    AdmitInteractive { use_stage: bool, candidate: bool },
    AdmitOverview,
    RejectInvalidCandidate(&'static str),
}
#[derive(Debug, Clone, Copy)]
pub struct CandidatePreflightRule {
    pub is_candidate: bool,
    pub candidate_valid: Option<bool>,
    pub is_overview: Option<bool>,
    pub desktop_stage_enabled: Option<bool>,
    pub verdict: CandidatePreflightVerdict,
}
#[derive(Debug, Clone, Copy)]
pub struct CandidatePreflightColdPolicy {
    pub rules: &'static [CandidatePreflightRule],
}
pub const DEFAULT_CANDIDATE_PREFLIGHT_COLD_POLICY: CandidatePreflightColdPolicy =
    CandidatePreflightColdPolicy { rules: STREAM_CANDIDATE_PREFLIGHT_TABLE };
#[derive(Debug, Clone, Copy)]
pub struct CandidatePreflightHotInput {
    pub is_overview: bool,
    pub desktop_stage_enabled: bool,
    pub has_attempt: bool,
    pub attempt_matches_stream_id: bool,
    pub stream_id_non_empty: bool,
    pub request_id_non_empty: bool,
    pub has_evict_stream_id: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct CandidatePreflightFacts {
    pub is_candidate: bool,
    pub candidate_valid: bool,
    pub is_overview: bool,
    pub desktop_stage_enabled: bool,
}
fn chip_classify_candidate_preflight(
    _cold: &CandidatePreflightColdPolicy,
    hot: CandidatePreflightHotInput,
) -> Result<CandidatePreflightFacts, String> {
    let candidate_valid = hot.attempt_matches_stream_id
        && hot.stream_id_non_empty
        && hot.request_id_non_empty
        && !hot.has_evict_stream_id;
    Ok(CandidatePreflightFacts {
        is_candidate: hot.has_attempt,
        candidate_valid,
        is_overview: hot.is_overview,
        desktop_stage_enabled: hot.desktop_stage_enabled,
    })
}
media_decide!(
    CandidatePreflightColdPolicy,
    chip_decide_candidate_preflight,
    CandidatePreflightFacts,
    CandidatePreflightVerdict,
    "CANDIDATE_PREFLIGHT_NO_MATCH",
    |cold, facts, r| {
        r.is_candidate == facts.is_candidate
            && r.candidate_valid.is_none_or(|v| v == facts.candidate_valid)
            && r.is_overview.is_none_or(|v| v == facts.is_overview)
            && r.desktop_stage_enabled.is_none_or(|v| v == facts.desktop_stage_enabled)
    },
    |facts, row| Ok(row.verdict),
);

zterm_chips_typed!(
    pub candidate_preflight_chips,
    CompositeChip< CandidatePreflightColdPolicy, CandidatePreflightHotInput, CandidatePreflightVerdict, >,
    StaticChain::bind_chips(
        "media.stream_start.candidate_preflight",
        "preflight_input",
        "preflight_verdict",
        [
            Chip::new("classify_candidate_preflight", "preflight_input", "preflight_facts", Effect::Pure, chip_classify_candidate_preflight),
            Chip::new("decide_candidate_preflight", "preflight_facts", "preflight_verdict", Effect::Pure, chip_decide_candidate_preflight),
        ],
    )
);
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureSourceKind {
    Invalid,
    VirtualDisplay,
    PhysicalOrWindow,
}
#[derive(Debug, Clone, Copy)]
pub struct CaptureSourceAdmissionRule {
    pub kind: CaptureSourceKind,
    pub has_extra_targets: Option<bool>,
    pub rejection: Option<&'static str>,
}
#[derive(Debug, Clone, Copy)]
pub struct CaptureSourceAdmissionColdPolicy {
    pub rules: &'static [CaptureSourceAdmissionRule],
}
pub const DEFAULT_CAPTURE_SOURCE_ADMISSION_COLD_POLICY: CaptureSourceAdmissionColdPolicy =
    CaptureSourceAdmissionColdPolicy { rules: STREAM_CAPTURE_SOURCE_ADMISSION_TABLE };
#[derive(Debug, Clone, Copy)]
pub struct CaptureSourceAdmissionHotInput {
    pub kind: CaptureSourceKind,
    pub selected_target_count: usize,
}
#[derive(Debug, Clone, Copy)]
pub struct CaptureSourceAdmissionFacts {
    pub kind: CaptureSourceKind,
    pub has_extra_targets: bool,
}
fn chip_classify_capture_source(
    _cold: &CaptureSourceAdmissionColdPolicy,
    hot: CaptureSourceAdmissionHotInput,
) -> Result<CaptureSourceAdmissionFacts, String> {
    Ok(CaptureSourceAdmissionFacts {
        kind: hot.kind,
        has_extra_targets: hot.selected_target_count != 0,
    })
}
media_decide!(
    CaptureSourceAdmissionColdPolicy,
    chip_decide_capture_source,
    CaptureSourceAdmissionFacts,
    Option<&'static str>,
    "CAPTURE_SOURCE_ADMISSION_NO_MATCH",
    |cold, facts, r| {
        r.kind == facts.kind && r.has_extra_targets.is_none_or(|v| v == facts.has_extra_targets)
    },
    |facts, row| Ok(row.rejection),
);

zterm_chips_typed!(
    pub capture_source_admission_chips,
    CompositeChip< CaptureSourceAdmissionColdPolicy, CaptureSourceAdmissionHotInput, Option<&'static str>, >,
    StaticChain::bind_chips(
        "media.stream_start.capture_source_admit",
        "capture_source_input",
        "capture_source_rejection",
        [
            Chip::new("classify_capture_source", "capture_source_input", "capture_source_facts", Effect::Pure, chip_classify_capture_source),
            Chip::new("decide_capture_source", "capture_source_facts", "capture_source_rejection", Effect::Pure, chip_decide_capture_source),
        ],
    )
);
pub type InitialBudgetFloorRow = (bool, RangeInclusive<u64>, u32);
#[derive(Debug, Clone, Copy)]
pub struct InitialBudgetColdPolicy<'a> {
    pub floors: &'a [InitialBudgetFloorRow],
}
#[derive(Debug, Clone, Copy)]
pub struct InitialBudgetHotInput {
    pub workspace: bool,
    pub pixels: u64,
    pub requested_bps: u32,
    pub limit_bps: u32,
}
#[derive(Debug, Clone, Copy)]
pub struct ResolvedFloorBudget {
    pub floor_bps: u32,
    pub requested_bps: u32,
    pub limit_bps: u32,
}
fn chip_lookup_initial_floor(
    cold: &InitialBudgetColdPolicy<'_>,
    hot: InitialBudgetHotInput,
) -> Result<ResolvedFloorBudget, String> {
    let floor = table_engine::find_rule(cold.floors, |r| r.0 == hot.workspace && r.1.contains(&hot.pixels))
        .map_err(str::to_string)?
        .ok_or_else(|| "INITIAL_BUDGET_FLOOR_NO_MATCH".to_string())?
        .2;
    Ok(ResolvedFloorBudget { floor_bps: floor, requested_bps: hot.requested_bps, limit_bps: hot.limit_bps })
}
fn chip_clamp_initial_bitrate(
    _cold: &InitialBudgetColdPolicy<'_>,
    resolved: ResolvedFloorBudget,
) -> Result<u32, String> {
    Ok(resolved.requested_bps.clamp(resolved.floor_bps.min(resolved.limit_bps), resolved.limit_bps))
}
zterm_chips_typed!(
    pub initial_budget_chips<'a>,
    CompositeChip<InitialBudgetColdPolicy<'a>, InitialBudgetHotInput, u32>,
    StaticChain::bind_chips(
        "media.stream_start.initial_budget",
        "budget_request",
        "initial_bitrate_bps",
        [
            Chip::new("lookup_initial_floor", "budget_request", "resolved_floor", Effect::Pure, chip_lookup_initial_floor),
            Chip::new("clamp_initial_bitrate", "resolved_floor", "initial_bitrate_bps", Effect::Pure, chip_clamp_initial_bitrate),
        ],
    )
);
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UplinkAllocationMode {
    KeepRequested,
    ScaleProportionalWithFloor,
}

#[derive(Debug, Clone, Copy)]
pub struct EncoderUplinkColdPolicy {
    pub rules: &'static [(bool, UplinkAllocationMode)],
    pub min_encoder_bitrate_bps: u32,
}
#[derive(Debug, Clone, Copy)]
pub struct EncoderUplinkHotInput {
    pub demand_bitrate_bps: u32,
    pub total_demanded_bps: u64,
    pub max_uplink_bps: u32,
}
#[derive(Debug, Clone, Copy)]
pub struct ClassifiedUplinkDemand {
    pub mode: UplinkAllocationMode,
    pub demand_bitrate_bps: u32,
    pub total_demanded_bps: u64,
    pub max_uplink_bps: u32,
}
fn chip_classify_uplink_demand(
    cold: &EncoderUplinkColdPolicy,
    hot: EncoderUplinkHotInput,
) -> Result<ClassifiedUplinkDemand, String> {
    let exceeds = hot.total_demanded_bps > hot.max_uplink_bps as u64;
    let row = table_engine::find_rule(cold.rules, |r| r.0 == exceeds)
        .map_err(str::to_string)?
        .ok_or_else(|| "UPLINK_ALLOCATION_NO_MATCH".to_string())?;
    Ok(ClassifiedUplinkDemand {
        mode: row.1,
        demand_bitrate_bps: hot.demand_bitrate_bps,
        total_demanded_bps: hot.total_demanded_bps,
        max_uplink_bps: hot.max_uplink_bps,
    })
}
fn chip_compute_allocated_bitrate(
    cold: &EncoderUplinkColdPolicy,
    classified: ClassifiedUplinkDemand,
) -> Result<u32, String> {
    let scaled = ((classified.demand_bitrate_bps as u64)
        .saturating_mul(classified.max_uplink_bps as u64)
        / classified.total_demanded_bps.max(1)) as u32;
    let scaled = scaled.max(cold.min_encoder_bitrate_bps).min(classified.demand_bitrate_bps);
    let keep = classified.demand_bitrate_bps;
    let scale = classified.mode == UplinkAllocationMode::ScaleProportionalWithFloor;
    Ok([keep, scaled][scale as usize])
}
zterm_chips_typed!(
    pub encoder_uplink_scale_chips,
    CompositeChip<EncoderUplinkColdPolicy, EncoderUplinkHotInput, u32>,
    StaticChain::bind_chips(
        "media.encoder_pool.uplink_scale",
        "uplink_demand",
        "allocated_bitrate_bps",
        [
            Chip::new("classify_uplink_demand", "uplink_demand", "classified_uplink", Effect::Pure, chip_classify_uplink_demand),
            Chip::new("compute_allocated_bitrate", "classified_uplink", "allocated_bitrate_bps", Effect::Pure, chip_compute_allocated_bitrate),
        ],
    )
);
#[derive(Debug, Clone, Copy)]
pub struct SquarePackRule {
    pub window_count: usize,
    pub cols: usize,
    pub rows: usize,
}
#[derive(Debug, Clone, Copy)]
pub struct NearSquareGridColdPolicy {
    pub rules: &'static [SquarePackRule],
    pub unified_cell_aspect: f64,
    pub aspect_tolerance: f64,
    pub aspect_penalty_weight: f64,
}
#[cfg_attr(not(test), allow(dead_code))]
pub const DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY: NearSquareGridColdPolicy = NearSquareGridColdPolicy {
    rules: MULTI_WINDOW_SQUARE_PACK_TABLE,
    unified_cell_aspect: 10.0 / 12.0,
    aspect_tolerance: 0.05,
    aspect_penalty_weight: 0.35,
};
#[derive(Debug, Clone, Copy)]
pub struct NearSquareGridHotInput {
    pub window_count: usize,
    pub cell_w: f64,
    pub cell_h: f64,
}
#[derive(Debug, Clone, Copy)]
pub struct NormalizedGridQuery {
    pub n: usize,
    pub safe_w: f64,
    pub safe_h: f64,
    pub table_hit: Option<(usize, usize)>,
}
fn chip_lookup_canonical_grid(
    cold: &NearSquareGridColdPolicy,
    hot: NearSquareGridHotInput,
) -> Result<NormalizedGridQuery, String> {
    let n = hot.window_count.max(1);
    let safe_w = hot.cell_w.max(1.0);
    let safe_h = hot.cell_h.max(1.0);
    let is_unified = (safe_w / safe_h - cold.unified_cell_aspect).abs() < cold.aspect_tolerance;
    let table_hit = table_engine::find_rule(cold.rules, |r| is_unified && r.window_count == n)
        .map_err(str::to_string)?
        .map(|r| (r.cols, r.rows));
    Ok(NormalizedGridQuery { n, safe_w, safe_h, table_hit })
}
fn chip_score_fallback_grid(
    cold: &NearSquareGridColdPolicy,
    query: NormalizedGridQuery,
) -> Result<(usize, usize), String> {
    let fallback = (1..=query.n)
        .map(|cols| {
            let rows = (query.n + cols - 1) / cols;
            let (total_w, total_h) = ((cols as f64) * query.safe_w, (rows as f64) * query.safe_h);
            let score = total_w * total_h * (1.0 + cold.aspect_penalty_weight * (total_w / total_h).ln().abs());
            (score, cols, rows)
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, cols, rows)| (cols, rows))
        .unwrap_or((1, query.n));
    Ok(query.table_hit.unwrap_or(fallback))
}
zterm_chips_typed!(
    pub near_square_grid_chips,
    CompositeChip<NearSquareGridColdPolicy, NearSquareGridHotInput, (usize, usize)>,
    StaticChain::bind_chips(
        "media.virtual_stage.near_square_grid",
        "grid_query",
        "grid_dimensions",
        [
            Chip::new("lookup_canonical_grid", "grid_query", "normalized_grid_query", Effect::Pure, chip_lookup_canonical_grid),
            Chip::new("score_fallback_grid", "normalized_grid_query", "grid_dimensions", Effect::Pure, chip_score_fallback_grid),
        ],
    )
);
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegisteredBoundsDisposition {
    AcceptObserved,
    RestoreOnceAndVerify,
    RejectPlacement,
}
#[derive(Debug, Clone, Copy)]
pub struct RegisteredBoundsConfirmRule {
    pub fits_cell: bool,
    pub is_selected: bool,
    pub disposition: RegisteredBoundsDisposition,
}
#[derive(Debug, Clone, Copy)]
pub struct RegisteredBoundsConfirmColdPolicy {
    pub rules: &'static [RegisteredBoundsConfirmRule],
}
pub const DEFAULT_REGISTERED_BOUNDS_CONFIRM_COLD_POLICY: RegisteredBoundsConfirmColdPolicy =
    RegisteredBoundsConfirmColdPolicy { rules: REGISTERED_CELL_BOUNDS_CONFIRM_TABLE };
#[derive(Debug, Clone, Copy)]
pub struct RegisteredBoundsConfirmHotInput {
    pub fits_cell: bool,
    pub is_selected: bool,
}
fn chip_normalize_bounds_facts(
    _cold: &RegisteredBoundsConfirmColdPolicy,
    hot: RegisteredBoundsConfirmHotInput,
) -> Result<(bool, bool), String> {
    Ok((hot.fits_cell, hot.is_selected))
}
fn chip_decide_bounds_disposition(
    cold: &RegisteredBoundsConfirmColdPolicy,
    facts: (bool, bool),
) -> Result<RegisteredBoundsDisposition, String> {
    let row = table_engine::find_rule(cold.rules, |r| (r.fits_cell, r.is_selected) == facts)
        .map_err(str::to_string)?
        .ok_or_else(|| "REGISTERED_BOUNDS_CONFIRM_NO_MATCH".to_string())?;
    Ok(row.disposition)
}
zterm_chips_typed!(
    pub registered_bounds_confirm_chips,
    CompositeChip< RegisteredBoundsConfirmColdPolicy, RegisteredBoundsConfirmHotInput, RegisteredBoundsDisposition, >,
    StaticChain::bind_chips(
        "media.virtual_stage.bounds_confirm",
        "bounds_observation",
        "bounds_disposition",
        [
            Chip::new("normalize_bounds_facts", "bounds_observation", "bounds_facts", Effect::Pure, chip_normalize_bounds_facts),
            Chip::new("decide_bounds_disposition", "bounds_facts", "bounds_disposition", Effect::Pure, chip_decide_bounds_disposition),
        ],
    )
);
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StageFontTierSpec {
    pub wire_name: &'static str,
    pub aliases: &'static [&'static str],
    pub default_width: f64,
    pub default_height: f64,
}
#[derive(Debug, Clone, Copy)]
pub struct StageGeometryColdPolicy {
    pub tiers: &'static [StageFontTierSpec],
    pub top_menu_margin: f64,
    pub bottom_margin: f64,
    pub tile_gap: f64,
    pub min_window_size: f64,
    pub min_usable_w: f64,
    pub min_usable_h: f64,
    pub min_slot_w: f64,
    pub max_slot_w: f64,
    pub min_slot_h: f64,
    pub max_slot_h: f64,
    pub bounds_match_eps: f64,
    pub layout_drift_eps: f64,
    pub poll_drift_eps: f64,
    pub settle_min_w: f64,
    pub settle_min_h: f64,
}
pub const DEFAULT_STAGE_GEOMETRY_COLD_POLICY: StageGeometryColdPolicy = StageGeometryColdPolicy {
    tiers: STAGE_FONT_TIER_TABLE,
    top_menu_margin: 38.0,
    bottom_margin: 4.0,
    tile_gap: 8.0,
    min_window_size: 120.0,
    min_usable_w: 360.0,
    min_usable_h: 320.0,
    min_slot_w: 240.0,
    max_slot_w: 2400.0,
    min_slot_h: 288.0,
    max_slot_h: 2880.0,
    bounds_match_eps: 4.0,
    layout_drift_eps: 2.0,
    poll_drift_eps: 1.5,
    settle_min_w: 200.0,
    settle_min_h: 160.0,
};
#[derive(Debug, Clone, Copy)]
pub struct StageGridGeometryHotInput {
    pub main_w: f64,
    pub main_h: f64,
    pub desired_w: f64,
    pub desired_h: f64,
}
#[derive(Debug, Clone, Copy)]
pub struct UsableStageCanvas {
    pub usable_w: f64,
    pub usable_h: f64,
    pub desired_w: f64,
    pub desired_h: f64,
}
#[derive(Debug, Clone, Copy)]
pub struct ScaledStageSlot {
    pub usable_w: f64,
    pub usable_h: f64,
    pub slot_w: f64,
    pub slot_h: f64,
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StageGridMetrics {
    pub slot_w: f64,
    pub slot_h: f64,
    pub cols_per_row: usize,
    pub rows: usize,
}
fn chip_compute_usable_stage_canvas(
    cold: &StageGeometryColdPolicy,
    hot: StageGridGeometryHotInput,
) -> Result<UsableStageCanvas, String> {
    let _ = cold.tiers.first().ok_or("STAGE_FONT_TIER_TABLE_EMPTY")?;
    Ok(UsableStageCanvas {
        usable_w: hot.main_w.max(cold.min_usable_w),
        usable_h: (hot.main_h - cold.top_menu_margin - cold.bottom_margin).max(cold.min_usable_h),
        desired_w: hot.desired_w,
        desired_h: hot.desired_h,
    })
}
fn chip_scale_stage_slot_dimensions(
    cold: &StageGeometryColdPolicy,
    canvas: UsableStageCanvas,
) -> Result<ScaledStageSlot, String> {
    let (mut slot_w, mut slot_h) = (canvas.desired_w.max(cold.min_slot_w), canvas.desired_h.max(cold.min_slot_h));
    let exceeds = slot_w > canvas.usable_w || slot_h > canvas.usable_h;
    let scale = (canvas.usable_w / slot_w.max(f64::EPSILON)).min(canvas.usable_h / slot_h.max(f64::EPSILON));
    let scaled_slot = (
        (slot_w * scale).floor().max(cold.min_slot_w),
        (slot_h * scale).floor().max(cold.min_slot_h),
    );
    (slot_w, slot_h) = [(slot_w, slot_h), scaled_slot][exceeds as usize];
    Ok(ScaledStageSlot { usable_w: canvas.usable_w, usable_h: canvas.usable_h, slot_w, slot_h })
}
fn chip_pack_stage_grid_counts(
    cold: &StageGeometryColdPolicy,
    scaled: ScaledStageSlot,
) -> Result<StageGridMetrics, String> {
    let cols_per_row = ((scaled.usable_w + cold.tile_gap) / (scaled.slot_w + cold.tile_gap)).floor().max(1.0) as usize;
    let rows = ((scaled.usable_h + cold.tile_gap) / (scaled.slot_h + cold.tile_gap)).floor().max(1.0) as usize;
    Ok(StageGridMetrics { slot_w: scaled.slot_w, slot_h: scaled.slot_h, cols_per_row, rows })
}
zterm_chips_typed!(
    pub stage_grid_geometry_chips,
    CompositeChip< StageGeometryColdPolicy, StageGridGeometryHotInput, StageGridMetrics, >,
    StaticChain::bind_chips(
        "media.virtual_stage.grid_geometry",
        "stage_bounds",
        "stage_grid_metrics",
        [
            Chip::new("compute_usable_stage_canvas", "stage_bounds", "usable_canvas", Effect::Pure, chip_compute_usable_stage_canvas),
            Chip::new("scale_stage_slot_dimensions", "usable_canvas", "scaled_slot", Effect::Pure, chip_scale_stage_slot_dimensions),
            Chip::new("pack_stage_grid_counts", "scaled_slot", "stage_grid_metrics", Effect::Pure, chip_pack_stage_grid_counts),
        ],
    )
);
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SwitchTargetPlan {
    Reject(&'static str),
    RoiFocusExisting,
    DesktopStageSourceRect,
    FullDesktopSourceRect,
    DirectWindowFilterSwitch,
}
#[derive(Debug, Clone, Copy)]
pub struct SwitchTargetRule {
    pub pending_workspace: Option<bool>,
    pub missing_window_capture: Option<bool>,
    pub display_boundary: Option<bool>,
    pub can_roi_focus: Option<bool>,
    pub old_is_workspace_or_attempt: Option<bool>,
    pub can_stage_rect: Option<bool>,
    pub is_full_desktop_target: Option<bool>,
    pub plan: SwitchTargetPlan,
}
#[derive(Debug, Clone, Copy)]
pub struct SwitchTargetColdPolicy {
    pub rules: &'static [SwitchTargetRule],
}
pub const DEFAULT_SWITCH_TARGET_COLD_POLICY: SwitchTargetColdPolicy =
    SwitchTargetColdPolicy { rules: STREAM_SWITCH_TARGET_TABLE };
#[derive(Debug, Clone, Copy)]
pub struct SwitchTargetHotInput {
    pub is_update_focus: bool,
    pub already_in_capture: bool,
    pub pending_workspace: bool,
    pub window_capture_available: bool,
    pub target_has_window_id: bool,
    pub has_valid_window_target: bool,
    pub is_full_desktop_target: bool,
    pub old_is_display: bool,
    pub new_is_display: bool,
    pub old_is_workspace_or_attempt: bool,
    pub desktop_stage_enabled: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct SwitchTargetFacts {
    pub pending_workspace: bool,
    pub missing_window_capture: bool,
    pub display_boundary: bool,
    pub can_roi_focus: bool,
    pub old_is_workspace_or_attempt: bool,
    pub can_stage_rect: bool,
    pub is_full_desktop_target: bool,
}
fn chip_classify_switch_target(
    _cold: &SwitchTargetColdPolicy,
    hot: SwitchTargetHotInput,
) -> Result<SwitchTargetFacts, String> {
    Ok(SwitchTargetFacts {
        pending_workspace: hot.pending_workspace,
        missing_window_capture: !hot.window_capture_available && hot.target_has_window_id,
        display_boundary: hot.old_is_display || hot.new_is_display,
        can_roi_focus: hot.already_in_capture && hot.is_update_focus && hot.has_valid_window_target,
        old_is_workspace_or_attempt: hot.old_is_workspace_or_attempt,
        can_stage_rect: hot.desktop_stage_enabled && hot.has_valid_window_target,
        is_full_desktop_target: hot.is_full_desktop_target,
    })
}
media_decide!(
    SwitchTargetColdPolicy,
    chip_decide_switch_target_plan,
    SwitchTargetFacts,
    SwitchTargetPlan,
    "SWITCH_TARGET_PLAN_NO_MATCH",
    |cold, facts, r| {
        r.pending_workspace.is_none_or(|v| v == facts.pending_workspace)
            && r.missing_window_capture.is_none_or(|v| v == facts.missing_window_capture)
            && r.display_boundary.is_none_or(|v| v == facts.display_boundary)
            && r.can_roi_focus.is_none_or(|v| v == facts.can_roi_focus)
            && r.old_is_workspace_or_attempt.is_none_or(|v| v == facts.old_is_workspace_or_attempt)
            && r.can_stage_rect.is_none_or(|v| v == facts.can_stage_rect)
            && r.is_full_desktop_target.is_none_or(|v| v == facts.is_full_desktop_target)
    },
    |facts, row| Ok(row.plan),
);

zterm_chips_typed!(
    pub stream_switch_target_chips,
    CompositeChip<SwitchTargetColdPolicy, SwitchTargetHotInput, SwitchTargetPlan>,
    StaticChain::bind_chips(
        "media.switch_target.arbitrate",
        "switch_request",
        "switch_plan",
        [
            Chip::new("classify_switch_target", "switch_request", "switch_facts", Effect::Pure, chip_classify_switch_target),
            Chip::new("decide_switch_target_plan", "switch_facts", "switch_plan", Effect::Pure, chip_decide_switch_target_plan),
        ],
    )
);
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteRouteAction {
    DesktopOrFocus = 0,
    UseActiveWindow = 1,
    UseParsedWindowVerified = 2,
    RejectTargetNotInStream = 3,
    RejectStreamNotActive = 4,
    RejectDesktopTargetNotActive = 5,
    RejectTargetNotActive = 6,
}
#[derive(Debug, Clone, Copy)]
pub struct ClipboardPasteTargetRule {
    pub has_stream_id: bool,
    pub stream_found: bool,
    pub has_target_id: Option<bool>,
    pub target_is_desktop: Option<bool>,
    pub desktop_eligible: Option<bool>,
    pub has_active_window: Option<bool>,
    pub has_parsed_window: Option<bool>,
    pub action: PasteRouteAction,
}

pub const DESKTOP_OR_DISPLAY_TARGET_PREFIXES: &[&str] = &[
    "desktop:",
    "display:",
    "app-window:0:display:",
];
pub fn is_desktop_or_display_target_id(target_id: &str) -> bool {
    let trimmed = target_id.trim();
    DESKTOP_OR_DISPLAY_TARGET_PREFIXES.iter().any(|prefix| trimmed.starts_with(*prefix))
}
#[derive(Debug, Clone, Copy)]
pub struct ClipboardPasteColdPolicy {
    pub rules: &'static [ClipboardPasteTargetRule],
}
pub const DEFAULT_CLIPBOARD_PASTE_COLD_POLICY: ClipboardPasteColdPolicy =
    ClipboardPasteColdPolicy { rules: CLIPBOARD_PASTE_TARGET_TABLE };
#[derive(Debug, Clone, Copy)]
pub struct ClipboardPasteHotInput {
    pub active_candidate: (i32, u32),
    pub parsed_candidate: (i32, u32),
    pub has_stream_id: bool,
    pub stream_found: bool,
    pub has_target_id: bool,
    pub target_is_desktop: bool,
    pub desktop_eligible: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct ClassifiedPasteFacts {
    pub active_candidate: (i32, u32),
    pub parsed_candidate: (i32, u32),
    pub has_stream_id: bool,
    pub stream_found: bool,
    pub has_target_id: bool,
    pub target_is_desktop: bool,
    pub desktop_eligible: bool,
    pub has_active_window: bool,
    pub has_parsed_window: bool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasteRouteOutcome {
    DesktopOrCurrentFocus,
    AppWindow { pid: i32, window_id: u32, verify_os_window: bool },
    Rejected(PasteRouteAction),
}
fn chip_classify_clipboard_paste_facts(
    _cold: &ClipboardPasteColdPolicy,
    hot: ClipboardPasteHotInput,
) -> Result<ClassifiedPasteFacts, String> {
    Ok(ClassifiedPasteFacts {
        active_candidate: hot.active_candidate,
        parsed_candidate: hot.parsed_candidate,
        has_stream_id: hot.has_stream_id,
        stream_found: hot.has_stream_id && hot.stream_found,
        has_target_id: hot.has_target_id,
        target_is_desktop: hot.has_target_id && hot.target_is_desktop,
        desktop_eligible: hot.desktop_eligible,
        has_active_window: hot.active_candidate.0 > 0,
        has_parsed_window: hot.has_target_id && hot.parsed_candidate.0 > 0,
    })
}
fn chip_decide_clipboard_paste_route(
    cold: &ClipboardPasteColdPolicy,
    facts: ClassifiedPasteFacts,
) -> Result<PasteRouteOutcome, String> {
    let row = table_engine::find_rule(cold.rules, |r| {
        r.has_stream_id == facts.has_stream_id
            && r.stream_found == facts.stream_found
            && r.has_target_id.is_none_or(|v| v == facts.has_target_id)
            && r.target_is_desktop.is_none_or(|v| v == facts.target_is_desktop)
            && r.desktop_eligible.is_none_or(|v| v == facts.desktop_eligible)
            && r.has_active_window.is_none_or(|v| v == facts.has_active_window)
            && r.has_parsed_window.is_none_or(|v| v == facts.has_parsed_window)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "CLIPBOARD_PASTE_TARGET_NO_MATCH".to_string())?;
    let outcomes = [
        PasteRouteOutcome::DesktopOrCurrentFocus,
        PasteRouteOutcome::AppWindow {
            pid: facts.active_candidate.0,
            window_id: facts.active_candidate.1,
            verify_os_window: false,
        },
        PasteRouteOutcome::AppWindow {
            pid: facts.parsed_candidate.0,
            window_id: facts.parsed_candidate.1,
            verify_os_window: true,
        },
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectTargetNotInStream),
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectStreamNotActive),
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectDesktopTargetNotActive),
        PasteRouteOutcome::Rejected(PasteRouteAction::RejectTargetNotActive),
    ];
    Ok(outcomes[row.action as usize])
}
zterm_chips_typed!(
    pub clipboard_paste_target_chips,
    CompositeChip< ClipboardPasteColdPolicy, ClipboardPasteHotInput, PasteRouteOutcome, >,
    StaticChain::bind_chips(
        "media.clipboard.paste_route",
        "paste_query",
        "paste_outcome",
        [
            Chip::new("classify_clipboard_paste_facts", "paste_query", "paste_facts", Effect::Pure, chip_classify_clipboard_paste_facts),
            Chip::new("decide_clipboard_paste_route", "paste_facts", "paste_outcome", Effect::Pure, chip_decide_clipboard_paste_route),
        ],
    )
);
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaptureResolutionLockMode {
    DownscaleRelaySmoothCap,
    KeepClampedRequest,
}
#[derive(Debug, Clone, Copy)]
pub struct StreamCaptureProfileRule {
    pub relay_only: bool,
    pub is_smooth: bool,
    pub exceeds_relay_cap: Option<bool>,
    pub resolution_mode: CaptureResolutionLockMode,
    pub cap_non_smooth_relay_fps: bool,
    pub use_relay_bitrate_cap: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct StreamCaptureProfileColdPolicy {
    pub rules: &'static [StreamCaptureProfileRule],
    pub min_width: u32,
    pub max_width: u32,
    pub min_height: u32,
    pub max_height: u32,
    pub relay_smooth_max_width: u32,
    pub relay_smooth_max_height: u32,
    pub relay_non_smooth_max_fps: u32,
    pub default_max_fps: u32,
    pub max_gop_sec: u32,
    pub relay_max_bitrate_bps: u32,
    pub direct_max_bitrate_bps: u32,
}
pub const DEFAULT_STREAM_CAPTURE_PROFILE_COLD_POLICY: StreamCaptureProfileColdPolicy = StreamCaptureProfileColdPolicy {
    rules: STREAM_CAPTURE_PROFILE_TABLE,
    min_width: 320, max_width: 3840, min_height: 240, max_height: 2160,
    relay_smooth_max_width: 1920, relay_smooth_max_height: 1080,
    relay_non_smooth_max_fps: 15, default_max_fps: 60, max_gop_sec: 30,
    relay_max_bitrate_bps: crate::encoder_pool::RELAY_MAX_BITRATE_BPS,
    direct_max_bitrate_bps: 30_000_000,
};
#[derive(Debug, Clone, Copy)]
pub struct StreamCaptureProfileHotInput {
    pub raw_width: u32,
    pub raw_height: u32,
    pub requested_fps: u32,
    pub requested_gop: u32,
    pub relay_only: bool,
    pub is_smooth: bool,
    pub cursor_visible: bool,
}
#[derive(Debug, Clone, Copy)]
pub struct ClassifiedCaptureProfileFacts {
    pub clamped_w: u32,
    pub clamped_h: u32,
    pub requested_fps: u32,
    pub requested_gop: u32,
    pub relay_only: bool,
    pub is_smooth: bool,
    pub exceeds_relay_cap: bool,
    pub cursor_visible: bool,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamCaptureProfilePlan {
    pub capture_width: u32,
    pub capture_height: u32,
    pub max_allowed_bps: u32,
    pub initial_fps: u32,
    pub clamped_gop: u32,
    pub shows_cursor: bool,
}
fn chip_classify_capture_profile(cold: &StreamCaptureProfileColdPolicy, hot: StreamCaptureProfileHotInput) -> Result<ClassifiedCaptureProfileFacts, String> {
    let clamped_w = hot.raw_width.clamp(cold.min_width, cold.max_width);
    let clamped_h = hot.raw_height.clamp(cold.min_height, cold.max_height);
    Ok(ClassifiedCaptureProfileFacts {
        clamped_w, clamped_h, requested_fps: hot.requested_fps, requested_gop: hot.requested_gop,
        relay_only: hot.relay_only, is_smooth: hot.is_smooth,
        exceeds_relay_cap: clamped_w > cold.relay_smooth_max_width || clamped_h > cold.relay_smooth_max_height,
        cursor_visible: hot.cursor_visible,
    })
}
fn chip_decide_capture_profile(cold: &StreamCaptureProfileColdPolicy, f: ClassifiedCaptureProfileFacts) -> Result<StreamCaptureProfilePlan, String> {
    let row = table_engine::find_rule(cold.rules, |r| {
        r.relay_only == f.relay_only && r.is_smooth == f.is_smooth && r.exceeds_relay_cap.is_none_or(|v| v == f.exceeds_relay_cap)
    }).map_err(str::to_string)?.ok_or_else(|| "STREAM_CAPTURE_PROFILE_NO_MATCH".to_string())?;
    let scale = (cold.relay_smooth_max_width as f64 / f.clamped_w as f64)
        .min(cold.relay_smooth_max_height as f64 / f.clamped_h as f64);
    let downscale = (
        (((f.clamped_w as f64 * scale).round() as u32).clamp(cold.min_width, cold.relay_smooth_max_width)) & !1,
        (((f.clamped_h as f64 * scale).round() as u32).clamp(cold.min_height, cold.relay_smooth_max_height)) & !1,
    );
    let keep = (f.clamped_w, f.clamped_h);
    let (capture_width, capture_height) = [
        keep,
        downscale,
    ][(row.resolution_mode == CaptureResolutionLockMode::DownscaleRelaySmoothCap) as usize];
    let fps_cap = [cold.default_max_fps, cold.relay_non_smooth_max_fps][row.cap_non_smooth_relay_fps as usize];
    let max_allowed_bps = [cold.direct_max_bitrate_bps, cold.relay_max_bitrate_bps][row.use_relay_bitrate_cap as usize];
    Ok(StreamCaptureProfilePlan {
        capture_width, capture_height,
        max_allowed_bps,
        initial_fps: f.requested_fps.clamp(1, fps_cap.max(1)),
        clamped_gop: f.requested_gop.clamp(1, cold.max_gop_sec.max(1)),
        shows_cursor: f.cursor_visible,
    })
}
zterm_chips_typed!(
    pub stream_capture_profile_chips,
    CompositeChip<StreamCaptureProfileColdPolicy, StreamCaptureProfileHotInput, StreamCaptureProfilePlan>,
    StaticChain::bind_chips("media.stream_start.capture_profile", "profile_request", "profile_plan", [
        Chip::new("classify_capture_profile", "profile_request", "profile_facts", Effect::Pure, chip_classify_capture_profile),
        Chip::new("decide_capture_profile", "profile_facts", "profile_plan", Effect::Pure, chip_decide_capture_profile),
    ])
);
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClipboardReadEchoDisposition {
    SuppressUnchanged,
    ForceEmitText,
    EmitSignatureUnchanged,
    EmitFullPayload,
    NoClipboardPayload,
}
#[derive(Debug, Clone, Copy)]
pub struct ClipboardReadEchoRule {
    pub is_transient_paste: bool,
    pub explicit_text: Option<bool>,
    pub same_written_change_count: Option<bool>,
    pub has_payload: Option<bool>,
    pub sig_matches_known: Option<bool>,
    pub disposition: ClipboardReadEchoDisposition,
}
#[derive(Debug, Clone, Copy)]
pub struct ClipboardReadEchoColdPolicy { pub rules: &'static [ClipboardReadEchoRule] }
pub const DEFAULT_CLIPBOARD_READ_ECHO_COLD_POLICY: ClipboardReadEchoColdPolicy = ClipboardReadEchoColdPolicy { rules: CLIPBOARD_READ_ECHO_TABLE };
#[derive(Debug, Clone, Copy)]
pub struct ClipboardReadEchoHotInput {
    pub is_transient_paste: bool,
    pub explicit_text: bool,
    pub same_written_change_count: bool,
    pub has_payload: bool,
    pub sig_matches_known: bool,
}
fn chip_normalize_clipboard_echo(_c: &ClipboardReadEchoColdPolicy, hot: ClipboardReadEchoHotInput) -> Result<ClipboardReadEchoHotInput, String> { Ok(hot) }
media_decide!(
    ClipboardReadEchoColdPolicy,
    chip_decide_clipboard_echo,
    ClipboardReadEchoHotInput,
    ClipboardReadEchoDisposition,
    "CLIPBOARD_READ_ECHO_NO_MATCH",
    |cold, f, r| {
        r.is_transient_paste == f.is_transient_paste
            && r.explicit_text.is_none_or(|v| v == f.explicit_text)
            && r.same_written_change_count.is_none_or(|v| v == f.same_written_change_count)
            && r.has_payload.is_none_or(|v| v == f.has_payload)
            && r.sig_matches_known.is_none_or(|v| v == f.sig_matches_known)
    },
    |f, row| Ok(row.disposition),
);
zterm_chips_typed!(
    pub clipboard_read_echo_chips,
    CompositeChip<ClipboardReadEchoColdPolicy, ClipboardReadEchoHotInput, ClipboardReadEchoDisposition>,
    StaticChain::bind_chips("media.clipboard.read_echo", "clipboard_read_facts", "clipboard_read_disposition", [
        Chip::new("normalize_clipboard_echo", "clipboard_read_facts", "normalized_clipboard_echo", Effect::Pure, chip_normalize_clipboard_echo),
        Chip::new("decide_clipboard_echo", "normalized_clipboard_echo", "clipboard_read_disposition", Effect::Pure, chip_decide_clipboard_echo),
    ])
);
// ---------------------------------------------------------------------------------------------
// Wave 1: encoder-pool demand aggregation + focus/network cohort arbitration, and stream-start
// mode/stage admission. Every circuit wires the shared L0 operators from
// `pipeline_runtime::operators::{flag_lut, fold}` (`decide_flag_row`, `fold_lanes`)
// between domain classify/project steps.
// ---------------------------------------------------------------------------------------------
use crate::encoder_pool::{EncoderQualityLane, EncodingDemand, SubscriberNetworkTier};
use pipeline_runtime::operators::flag_lut::{
    decide_flag_row, FlagRow, FlagRowPolicy, FlagRowTable, Tagged, ANY, IS, NOT,
};
use pipeline_runtime::operators::fold::{
    fold_lanes, LaneFold, LaneFoldRule, LaneFoldTable, Lanes,
};

/// Demand lanes: `[bitrate_bps, fps, gop, shows_cursor, game_mode]`.
impl Lanes<5> for EncodingDemand {
    fn lanes(&self) -> [u32; 5] {
        [self.bitrate_bps, self.fps, self.gop, self.shows_cursor as u32, self.game_mode as u32]
    }
}
// Multi-subscriber shared encoder: never downgrade a peer (max quality, shortest GOP, any cursor).
#[derive(Debug, Clone, Copy)]
pub(crate) struct DemandAggregateColdPolicy {
    pub rules: &'static [LaneFoldRule],
}
pub(crate) const DEFAULT_DEMAND_AGGREGATE_COLD_POLICY: DemandAggregateColdPolicy =
    DemandAggregateColdPolicy { rules: ENCODER_DEMAND_AGGREGATION_TABLE };
impl LaneFoldTable<5> for DemandAggregateColdPolicy {
    fn lane_fold_rows(&self) -> &[LaneFoldRule] {
        self.rules
    }
}
fn chip_project_aggregated_demand(
    _cold: &DemandAggregateColdPolicy,
    lanes: Option<[u32; 5]>,
) -> Result<Option<EncodingDemand>, String> {
    Ok(lanes.map(|l| EncodingDemand {
        bitrate_bps: l[0],
        fps: l[1],
        gop: l[2],
        shows_cursor: l[3] != 0,
        game_mode: l[4] != 0,
    }))
}
zterm_chips_typed!(
    pub(crate) demand_aggregate_chips<'a>,
    CompositeChip<DemandAggregateColdPolicy, &'a [EncodingDemand], Option<EncodingDemand>>,
    pre {
const { assert!(std::mem::size_of::<&'static [EncodingDemand]>() <= 128) };
    const { assert!(std::mem::size_of::<Option<[u32; 5]>>() <= 64) };
    const { assert!(std::mem::size_of::<Option<EncodingDemand>>() <= 128) };
    },
    StaticChain::bind_chips(
        "media.encoder_pool.demand_aggregate",
        "subscriber_demands",
        "aggregated_demand",
        [
            Chip::new("fold_demand_lanes", "subscriber_demands", "demand_lanes", Effect::Pure, fold_lanes::<DemandAggregateColdPolicy, EncodingDemand, 5>),
            Chip::new("project_aggregated_demand", "demand_lanes", "aggregated_demand", Effect::Pure, chip_project_aggregated_demand),
        ],
    )
);

/// Per-subscriber cohort tally lanes: `[raw_lan, any_lan, active_lan, active_constrained]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CohortTally {
    pub lanes: [u32; 4],
}
impl Lanes<4> for CohortTally {
    fn lanes(&self) -> [u32; 4] {
        self.lanes
    }
}
const TALLY_RAW_LAN: usize = 0;
const TALLY_ANY_LAN: usize = 1;
const TALLY_ACTIVE_LAN: usize = 2;
const TALLY_ACTIVE_CONSTRAINED: usize = 3;
// (video_paused, lan_direct, smooth_lane, focused) -> tally increments
pub(crate) type SubscriberTallyColdPolicy = FlagRowPolicy<'static, CohortTally, 4>;
pub(crate) const DEFAULT_SUBSCRIBER_TALLY_COLD_POLICY: SubscriberTallyColdPolicy =
    FlagRowPolicy { rules: SHARED_ENCODER_COHORT_TALLY_TABLE };
#[derive(Debug, Clone, Copy)]
pub(crate) struct SubscriberTallyHotInput {
    pub video_paused: bool,
    pub is_focused: bool,
    pub network_tier: SubscriberNetworkTier,
    pub quality_lane: EncoderQualityLane,
}
fn chip_classify_subscriber_tally(
    _cold: &SubscriberTallyColdPolicy,
    hot: SubscriberTallyHotInput,
) -> Result<Tagged<[bool; 4], ()>, String> {
    Ok(Tagged {
        value: [
            hot.video_paused,
            hot.network_tier == SubscriberNetworkTier::LanDirect,
            hot.quality_lane == EncoderQualityLane::Smooth,
            hot.is_focused,
        ],
        payload: (),
    })
}
zterm_chips_typed!(
    pub(crate) subscriber_tally_chips,
    CompositeChip<SubscriberTallyColdPolicy, SubscriberTallyHotInput, Tagged<CohortTally, ()>>,
    pre {
const { assert!(std::mem::size_of::<SubscriberTallyHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 4], ()>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<CohortTally, ()>>() <= 64) };
    },
    StaticChain::bind_chips(
        "media.encoder_pool.subscriber_tally",
        "subscriber_profile",
        "cohort_tally",
        [
            Chip::new("classify_subscriber_tally", "subscriber_profile", "tally_facts", Effect::Pure, chip_classify_subscriber_tally),
            Chip::new("decide_cohort_tally", "tally_facts", "cohort_tally", Effect::Pure, decide_flag_row::<SubscriberTallyColdPolicy, (), 4>),
        ],
    )
);

/// Winning cohort of one shared encoder: which subscribers feed its demand, which tally lane
/// protects LAN quality, and whether the encoder path is network-constrained.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CohortPlan {
    pub lan_filter: Option<bool>,
    pub focus_filter: Option<bool>,
    pub protect_lane: Option<usize>,
    pub path_constrained: bool,
}
// (has_active_lan, has_active_constrained, has_any_lan) -> winning subscriber cohort
pub(crate) const COHORT_TALLY_FOLD_TABLE: &[LaneFoldRule] = &[
    LaneFoldRule { lane: 0, fold: LaneFold::Sum },
    LaneFoldRule { lane: 1, fold: LaneFold::Sum },
    LaneFoldRule { lane: 2, fold: LaneFold::Sum },
    LaneFoldRule { lane: 3, fold: LaneFold::Sum },
];
#[derive(Debug, Clone, Copy)]
pub(crate) struct FocusCohortColdPolicy {
    pub tally_folds: &'static [LaneFoldRule],
    pub rules: &'static [FlagRow<CohortPlan, 3>],
}
pub(crate) const DEFAULT_FOCUS_COHORT_COLD_POLICY: FocusCohortColdPolicy = FocusCohortColdPolicy {
    tally_folds: COHORT_TALLY_FOLD_TABLE,
    rules: SHARED_ENCODER_FOCUS_COHORT_TABLE,
};
impl LaneFoldTable<4> for FocusCohortColdPolicy {
    fn lane_fold_rows(&self) -> &[LaneFoldRule] {
        self.tally_folds
    }
}
impl FlagRowTable<3> for FocusCohortColdPolicy {
    type Out = CohortPlan;
    fn flag_rows(&self) -> &[FlagRow<CohortPlan, 3>] {
        self.rules
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CohortVerdict {
    pub lan_filter: Option<bool>,
    pub focus_filter: Option<bool>,
    pub lan_protect_count: usize,
    pub path_constrained: bool,
}
fn chip_classify_cohort_facts(
    _cold: &FocusCohortColdPolicy,
    totals: Option<[u32; 4]>,
) -> Result<Tagged<[bool; 3], [u32; 4]>, String> {
    let totals = totals.ok_or_else(|| "FOCUS_COHORT_EMPTY_ENCODER".to_string())?;
    Ok(Tagged {
        value: [totals[TALLY_ACTIVE_LAN] > 0, totals[TALLY_ACTIVE_CONSTRAINED] > 0, totals[TALLY_ANY_LAN] > 0],
        payload: totals,
    })
}
fn chip_project_cohort_verdict(
    _cold: &FocusCohortColdPolicy,
    decided: Tagged<CohortPlan, [u32; 4]>,
) -> Result<CohortVerdict, String> {
    let (plan, totals) = (decided.value, decided.payload);
    let protected = plan.protect_lane.map_or(0, |lane| totals[lane]);
    Ok(CohortVerdict {
        lan_filter: plan.lan_filter,
        focus_filter: plan.focus_filter,
        lan_protect_count: protected.max(totals[TALLY_RAW_LAN]) as usize,
        path_constrained: plan.path_constrained,
    })
}
zterm_chips_typed!(
    pub(crate) focus_cohort_chips<'a>,
    CompositeChip<FocusCohortColdPolicy, &'a [CohortTally], CohortVerdict>,
    pre {
const { assert!(std::mem::size_of::<&'static [CohortTally]>() <= 128) };
    const { assert!(std::mem::size_of::<Option<[u32; 4]>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 3], [u32; 4]>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<CohortPlan, [u32; 4]>>() <= 64) };
    const { assert!(std::mem::size_of::<CohortVerdict>() <= 128) };
    },
    StaticChain::bind_chips(
        "media.encoder_pool.focus_cohort",
        "encoder_tallies",
        "cohort_verdict",
        [
            Chip::new("fold_cohort_tallies", "encoder_tallies", "cohort_totals", Effect::Pure, fold_lanes::<FocusCohortColdPolicy, CohortTally, 4>),
            Chip::new("classify_cohort_facts", "cohort_totals", "cohort_facts", Effect::Pure, chip_classify_cohort_facts),
            Chip::new("decide_focus_cohort", "cohort_facts", "cohort_plan", Effect::Pure, decide_flag_row::<FocusCohortColdPolicy, [u32; 4], 3>),
            Chip::new("project_cohort_verdict", "cohort_plan", "cohort_verdict", Effect::Pure, chip_project_cohort_verdict),
        ],
    )
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DemandShape {
    Keep,
    PausedFloor,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SubscriberDemandPlan {
    pub include: bool,
    pub shape: DemandShape,
}
// (video_paused, matches_cohort_lan_filter, matches_cohort_focus_filter) -> encoder demand share
#[derive(Debug, Clone, Copy)]
pub(crate) struct SubscriberDemandColdPolicy {
    pub rules: &'static [FlagRow<SubscriberDemandPlan, 3>],
    pub paused_bitrate_bps: u32,
    pub paused_fps: u32,
    pub paused_min_gop_sec: u32,
}
pub(crate) const DEFAULT_SUBSCRIBER_DEMAND_COLD_POLICY: SubscriberDemandColdPolicy = SubscriberDemandColdPolicy {
    rules: SHARED_ENCODER_SUBSCRIBER_DEMAND_TABLE,
    paused_bitrate_bps: crate::encoder_pool::MIN_ENCODER_BITRATE_BPS,
    paused_fps: 1,
    paused_min_gop_sec: 10,
};
impl FlagRowTable<3> for SubscriberDemandColdPolicy {
    type Out = SubscriberDemandPlan;
    fn flag_rows(&self) -> &[FlagRow<SubscriberDemandPlan, 3>] {
        self.rules
    }
}
#[derive(Debug, Clone, Copy)]
pub(crate) struct SubscriberDemandHotInput {
    pub demand: EncodingDemand,
    pub lan_filter: Option<bool>,
    pub focus_filter: Option<bool>,
    pub video_paused: bool,
    pub is_focused: bool,
    pub network_tier: SubscriberNetworkTier,
    pub quality_lane: EncoderQualityLane,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct EffectiveSubscriberDemand {
    pub demand: EncodingDemand,
    pub is_focused: bool,
    pub sub_constrained: bool,
}
fn chip_classify_subscriber_demand(
    _cold: &SubscriberDemandColdPolicy,
    hot: SubscriberDemandHotInput,
) -> Result<Tagged<[bool; 3], EffectiveSubscriberDemand>, String> {
    let smooth = hot.quality_lane == EncoderQualityLane::Smooth;
    let is_lan = hot.network_tier == SubscriberNetworkTier::LanDirect && !smooth;
    Ok(Tagged {
        value: [
            hot.video_paused,
            hot.lan_filter.is_none_or(|v| v == is_lan),
            hot.focus_filter.is_none_or(|v| v == hot.is_focused),
        ],
        payload: EffectiveSubscriberDemand {
            demand: hot.demand,
            is_focused: hot.is_focused,
            sub_constrained: hot.network_tier == SubscriberNetworkTier::Relay || smooth,
        },
    })
}
fn chip_project_subscriber_demand(
    cold: &SubscriberDemandColdPolicy,
    decided: Tagged<SubscriberDemandPlan, EffectiveSubscriberDemand>,
) -> Result<Option<EffectiveSubscriberDemand>, String> {
    let (plan, carry) = (decided.value, decided.payload);
    let paused = EffectiveSubscriberDemand {
        demand: EncodingDemand {
            bitrate_bps: cold.paused_bitrate_bps,
            fps: cold.paused_fps,
            gop: carry.demand.gop.max(cold.paused_min_gop_sec),
            shows_cursor: false,
            game_mode: false,
        },
        is_focused: false,
        sub_constrained: carry.sub_constrained,
    };
    let keep = carry;
    let projected = [paused, keep][(plan.shape == DemandShape::Keep) as usize];
    Ok([None, Some(projected)][plan.include as usize])
}
zterm_chips_typed!(
    pub(crate) subscriber_demand_chips,
    CompositeChip<SubscriberDemandColdPolicy, SubscriberDemandHotInput, Option<EffectiveSubscriberDemand>>,
    pre {
const { assert!(std::mem::size_of::<SubscriberDemandHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 3], EffectiveSubscriberDemand>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<SubscriberDemandPlan, EffectiveSubscriberDemand>>() <= 64) };
    const { assert!(std::mem::size_of::<Option<EffectiveSubscriberDemand>>() <= 128) };
    },
    StaticChain::bind_chips(
        "media.encoder_pool.subscriber_demand",
        "subscriber_request",
        "effective_demand",
        [
            Chip::new("classify_subscriber_demand", "subscriber_request", "demand_facts", Effect::Pure, chip_classify_subscriber_demand),
            Chip::new("decide_subscriber_demand", "demand_facts", "demand_plan", Effect::Pure, decide_flag_row::<SubscriberDemandColdPolicy, EffectiveSubscriberDemand, 3>),
            Chip::new("project_subscriber_demand", "demand_plan", "effective_demand", Effect::Pure, chip_project_subscriber_demand),
        ],
    )
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FocusClaimPlan {
    pub claim_subscriber_focus: bool,
    pub focus_host_window: bool,
}
// (candidate, overview, has_other_focused_slot, host_focus_enabled, has_window_target) -> focus claim
pub(crate) type FocusClaimColdPolicy = FlagRowPolicy<'static, FocusClaimPlan, 5>;
pub(crate) const DEFAULT_FOCUS_CLAIM_COLD_POLICY: FocusClaimColdPolicy =
    FlagRowPolicy { rules: STREAM_START_FOCUS_CLAIM_TABLE };
#[derive(Debug, Clone, Copy)]
pub(crate) struct FocusClaimHotInput {
    pub candidate: bool,
    pub overview: bool,
    pub has_other_focused_slot: bool,
    pub host_focus_enabled: bool,
    pub target_pid: i32,
    pub target_window_id: u32,
}
fn chip_classify_focus_claim(
    _cold: &FocusClaimColdPolicy,
    hot: FocusClaimHotInput,
) -> Result<Tagged<[bool; 5], ()>, String> {
    Ok(Tagged {
        value: [
            hot.candidate,
            hot.overview,
            hot.has_other_focused_slot,
            hot.host_focus_enabled,
            hot.target_pid > 0 && hot.target_window_id > 0,
        ],
        payload: (),
    })
}
zterm_chips_typed!(
    pub(crate) focus_claim_chips,
    CompositeChip<FocusClaimColdPolicy, FocusClaimHotInput, Tagged<FocusClaimPlan, ()>>,
    pre {
const { assert!(std::mem::size_of::<FocusClaimHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 5], ()>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<FocusClaimPlan, ()>>() <= 64) };
    },
    StaticChain::bind_chips(
        "media.stream_start.focus_claim",
        "focus_request",
        "focus_plan",
        [
            Chip::new("classify_focus_claim", "focus_request", "focus_facts", Effect::Pure, chip_classify_focus_claim),
            Chip::new("decide_focus_claim", "focus_facts", "focus_plan", Effect::Pure, decide_flag_row::<FocusClaimColdPolicy, (), 5>),
        ],
    )
);

use crate::stream_start::{CaptureSource, VirtualAdaptedTarget};
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct VirtualAdmissionPlan {
    pub allow: bool,
    pub adapted: bool,
    pub rejection: &'static str,
}

impl VirtualAdmissionPlan {
    pub(crate) const fn allow_non_virtual() -> Self {
        Self { allow: true, adapted: false, rejection: "" }
    }

    pub(crate) const fn allow_pure_virtual_display() -> Self {
        Self { allow: true, adapted: false, rejection: "" }
    }

    pub(crate) const fn allow_adapted_single_app() -> Self {
        Self { allow: true, adapted: true, rejection: "" }
    }

    pub(crate) const fn reject(message: &'static str) -> Self {
        Self { allow: false, adapted: false, rejection: message }
    }
}
// (source_valid, source_is_virtual_display, no_selected_targets, single_adaptable_app) -> plan
pub(crate) type VirtualAdmissionColdPolicy = FlagRowPolicy<'static, VirtualAdmissionPlan, 4>;
pub(crate) const DEFAULT_VIRTUAL_ADMISSION_COLD_POLICY: VirtualAdmissionColdPolicy =
    FlagRowPolicy { rules: VIRTUAL_DISPLAY_ADMISSION_TABLE };
#[derive(Debug, Clone, Copy)]
pub(crate) struct VirtualAdmissionHotInput {
    pub source: Option<CaptureSource>,
    pub selected_count: usize,
    pub first_selected: Option<CaptureSource>,
}
pub(crate) type VirtualAdmissionOutcome = Result<Option<VirtualAdaptedTarget>, &'static str>;
fn chip_classify_virtual_admission(
    _cold: &VirtualAdmissionColdPolicy,
    hot: VirtualAdmissionHotInput,
) -> Result<Tagged<[bool; 4], Option<VirtualAdaptedTarget>>, String> {
    let single = hot
        .first_selected
        .filter(|_| hot.selected_count == 1)
        .and_then(VirtualAdaptedTarget::from_source);
    Ok(Tagged {
        value: [
            hot.source.is_some(),
            hot.source.is_some_and(|s| matches!(s, CaptureSource::VirtualDisplay(..))),
            hot.selected_count == 0,
            single.is_some(),
        ],
        payload: single,
    })
}
fn chip_project_virtual_admission(
    _cold: &VirtualAdmissionColdPolicy,
    decided: Tagged<VirtualAdmissionPlan, Option<VirtualAdaptedTarget>>,
) -> Result<VirtualAdmissionOutcome, String> {
    let plan = decided.value;
    let allowed: VirtualAdmissionOutcome = Ok([None, decided.payload][plan.adapted as usize]);
    let selected: VirtualAdmissionOutcome = [Err(plan.rejection), allowed][plan.allow as usize].clone();
    Ok(selected)
}
zterm_chips_typed!(
    pub(crate) virtual_admission_chips,
    CompositeChip<VirtualAdmissionColdPolicy, VirtualAdmissionHotInput, VirtualAdmissionOutcome>,
    pre {
const { assert!(std::mem::size_of::<VirtualAdmissionHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 4], Option<VirtualAdaptedTarget>>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<VirtualAdmissionPlan, Option<VirtualAdaptedTarget>>>() <= 64) };
    const { assert!(std::mem::size_of::<VirtualAdmissionOutcome>() <= 128) };
    },
    StaticChain::bind_chips(
        "media.stream_start.virtual_admission",
        "virtual_admission_request",
        "virtual_admission_outcome",
        [
            Chip::new("classify_virtual_admission", "virtual_admission_request", "virtual_admission_facts", Effect::Pure, chip_classify_virtual_admission),
            Chip::new("decide_virtual_admission", "virtual_admission_facts", "virtual_admission_plan", Effect::Pure, decide_flag_row::<VirtualAdmissionColdPolicy, Option<VirtualAdaptedTarget>, 4>),
            Chip::new("project_virtual_admission", "virtual_admission_plan", "virtual_admission_outcome", Effect::Pure, chip_project_virtual_admission),
        ],
    )
);

// (group_start, same_conn, slot_differs, stream_differs, active_overview, active_has_atlas,
//  active_display_capture, active_single_request, active_has_focused_window, member_overlap) -> subsume
pub(crate) type StandaloneSubsumeColdPolicy = FlagRowPolicy<'static, bool, 10>;
pub(crate) const DEFAULT_STANDALONE_SUBSUME_COLD_POLICY: StandaloneSubsumeColdPolicy =
    FlagRowPolicy { rules: STANDALONE_STREAM_SUBSUMPTION_TABLE };
#[derive(Debug, Clone, Copy)]
pub(crate) struct StandaloneSubsumeHotInput {
    pub is_group_start: bool,
    pub same_conn: bool,
    pub slot_differs: bool,
    pub stream_differs: bool,
    pub active_overview: bool,
    pub active_has_atlas: bool,
    pub active_display_id: u32,
    pub active_requested_count: usize,
    pub active_focused_window_id: u32,
    pub member_overlap: bool,
}
fn chip_classify_standalone_subsume(
    _cold: &StandaloneSubsumeColdPolicy,
    hot: StandaloneSubsumeHotInput,
) -> Result<Tagged<[bool; 10], ()>, String> {
    Ok(Tagged {
        value: [
            hot.is_group_start,
            hot.same_conn,
            hot.slot_differs,
            hot.stream_differs,
            hot.active_overview,
            hot.active_has_atlas,
            hot.active_display_id != 0,
            hot.active_requested_count == 1,
            hot.active_focused_window_id > 0,
            hot.member_overlap,
        ],
        payload: (),
    })
}
zterm_chips_typed!(
    pub(crate) standalone_subsume_chips,
    CompositeChip<StandaloneSubsumeColdPolicy, StandaloneSubsumeHotInput, Tagged<bool, ()>>,
    pre {
const { assert!(std::mem::size_of::<StandaloneSubsumeHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 10], ()>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<bool, ()>>() <= 64) };
    },
    StaticChain::bind_chips(
        "media.stream_start.standalone_subsume",
        "subsume_request",
        "subsume_verdict",
        [
            Chip::new("classify_standalone_subsume", "subsume_request", "subsume_facts", Effect::Pure, chip_classify_standalone_subsume),
            Chip::new("decide_standalone_subsume", "subsume_facts", "subsume_verdict", Effect::Pure, decide_flag_row::<StandaloneSubsumeColdPolicy, (), 10>),
        ],
    )
);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum StageFallbackAction {
    UseStaged,
    CaptureAtlasLiveBounds,
    CaptureDirectWindowLiveBounds,
    RejectUnavailable,
}
// (stage_ok, has_live_bounds, has_atlas_plan, has_window_target, window_capture_available) -> action
pub(crate) type StageFallbackColdPolicy = FlagRowPolicy<'static, StageFallbackAction, 5>;
pub(crate) const DEFAULT_STAGE_FALLBACK_COLD_POLICY: StageFallbackColdPolicy =
    FlagRowPolicy { rules: STAGE_PLACEMENT_FALLBACK_TABLE };
#[derive(Debug, Clone, Copy)]
pub(crate) struct StageFallbackHotInput {
    pub stage_ok: bool,
    pub has_live_bounds: bool,
    pub has_atlas_plan: bool,
    pub target_pid: i32,
    pub target_window_id: u32,
    pub window_capture_available: bool,
}
fn chip_classify_stage_fallback(
    _cold: &StageFallbackColdPolicy,
    hot: StageFallbackHotInput,
) -> Result<Tagged<[bool; 5], ()>, String> {
    Ok(Tagged {
        value: [
            hot.stage_ok,
            hot.has_live_bounds,
            hot.has_atlas_plan,
            hot.target_pid > 0 && hot.target_window_id > 0,
            hot.window_capture_available,
        ],
        payload: (),
    })
}
zterm_chips_typed!(
    pub(crate) stage_fallback_chips,
    CompositeChip<StageFallbackColdPolicy, StageFallbackHotInput, Tagged<StageFallbackAction, ()>>,
    pre {
const { assert!(std::mem::size_of::<StageFallbackHotInput>() <= 128) };
    const { assert!(std::mem::size_of::<Tagged<[bool; 5], ()>>() <= 64) };
    const { assert!(std::mem::size_of::<Tagged<StageFallbackAction, ()>>() <= 64) };
    },
    StaticChain::bind_chips(
        "media.stream_start.stage_fallback",
        "fallback_request",
        "fallback_action",
        [
            Chip::new("classify_stage_fallback", "fallback_request", "fallback_facts", Effect::Pure, chip_classify_stage_fallback),
            Chip::new("decide_stage_fallback", "fallback_facts", "fallback_action", Effect::Pure, decide_flag_row::<StageFallbackColdPolicy, (), 5>),
        ],
    )
);

/// Wave 1 circuits, kept apart from `inspect_all_media_chips()` until the ontology graph
/// count is folded in by the ontology owner.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn inspect_wave1_media_chips() -> [Inspection; 8] {
    [
        demand_aggregate_chips::<'static>().inspect(),
        subscriber_tally_chips().inspect(),
        focus_cohort_chips::<'static>().inspect(),
        subscriber_demand_chips().inspect(),
        focus_claim_chips().inspect(),
        virtual_admission_chips().inspect(),
        standalone_subsume_chips().inspect(),
        stage_fallback_chips().inspect(),
    ]
}
pub fn inspect_all_media_chips() -> [Inspection; 11] {
    [
        candidate_preflight_chips().inspect(),
        capture_source_admission_chips().inspect(),
        initial_budget_chips::<'static>().inspect(),
        encoder_uplink_scale_chips().inspect(),
        near_square_grid_chips().inspect(),
        registered_bounds_confirm_chips().inspect(),
        stage_grid_geometry_chips().inspect(),
        stream_switch_target_chips().inspect(),
        clipboard_paste_target_chips().inspect(),
        stream_capture_profile_chips().inspect(),
        clipboard_read_echo_chips().inspect(),
    ]
}
// ---------------------------------------------------------------------------
// Client-Initiated Video Codec Negotiation Policy
// H.265/HEVC MUST be explicitly initiated by the client; legacy clients (e.g.
// HarmonyOS before LAN upgrade) always stay on H.264, and shared-encoder codec
// conflicts downgrade the group back to H.264 instead of refusing the joiner.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExistingGroupCodec {
    None,
    H264,
    Hevc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodecNegotiationAction {
    StartFreshH264,
    StartFreshHevc,
    ReuseExistingH264,
    ReuseExistingHevc,
    FallbackSharedGroupToH264,
}

#[derive(Debug, Clone, Copy)]
pub struct CodecNegotiationRule {
    pub existing: ExistingGroupCodec,
    pub host_supports_hevc: Option<bool>,
    pub client_initiated_hevc: Option<bool>,
    pub client_supports_hevc: Option<bool>,
    pub action: CodecNegotiationAction,
}


#[derive(Debug, Clone, Copy)]
pub struct CodecNegotiationColdPolicy {
    pub rules: &'static [CodecNegotiationRule],
}

pub const DEFAULT_CODEC_NEGOTIATION_COLD_POLICY: CodecNegotiationColdPolicy =
    CodecNegotiationColdPolicy { rules: CODEC_NEGOTIATION_TABLE };

#[derive(Debug, Clone, Copy)]
pub struct CodecNegotiationHotInput {
    pub host_supports_hevc: bool,
    pub client_initiated_hevc: bool,
    pub client_supports_hevc: bool,
    pub existing_group_codec: ExistingGroupCodec,
}

#[derive(Debug, Clone, Copy)]
pub struct CodecNegotiationFacts {
    pub existing: ExistingGroupCodec,
    pub host_supports_hevc: bool,
    pub client_initiated_hevc: bool,
    pub client_supports_hevc: bool,
}

fn chip_classify_codec_negotiation(
    _cold: &CodecNegotiationColdPolicy,
    hot: CodecNegotiationHotInput,
) -> Result<CodecNegotiationFacts, String> {
    Ok(CodecNegotiationFacts {
        existing: hot.existing_group_codec,
        host_supports_hevc: hot.host_supports_hevc,
        client_initiated_hevc: hot.client_initiated_hevc,
        client_supports_hevc: hot.client_supports_hevc || hot.client_initiated_hevc,
    })
}

media_decide!(
    CodecNegotiationColdPolicy,
    chip_decide_codec_negotiation,
    CodecNegotiationFacts,
    CodecNegotiationAction,
    "CODEC_NEGOTIATION_NO_MATCH",
    |cold, facts, r| {
        r.existing == facts.existing
            && r.host_supports_hevc.is_none_or(|v| v == facts.host_supports_hevc)
            && r.client_initiated_hevc.is_none_or(|v| v == facts.client_initiated_hevc)
            && r.client_supports_hevc.is_none_or(|v| v == facts.client_supports_hevc)
    },
    |facts, row| Ok(row.action),
);


zterm_chips_typed!(
    pub codec_negotiation_chips,
    CompositeChip< CodecNegotiationColdPolicy, CodecNegotiationHotInput, CodecNegotiationAction, >,
    StaticChain::bind_chips(
        "media.stream_start.codec_negotiation",
        "codec_negotiation_hot",
        "codec_negotiation_action",
        [
            Chip::new("classify_codec_negotiation", "codec_negotiation_hot", "codec_negotiation_facts", Effect::Pure, chip_classify_codec_negotiation),
            Chip::new("decide_codec_negotiation", "codec_negotiation_facts", "codec_negotiation_action", Effect::Pure, chip_decide_codec_negotiation),
        ],
    )
);

/// Pure helper classifying legacy and capability-declaring client video profiles.
/// Clients that omit `supported_codecs` and do not explicitly request `hevc`/`h265`
/// (e.g. HarmonyOS prior to LAN upgrade) ALWAYS classify as `(false, false)`.
pub fn classify_client_codec_capabilities(
    preferred_codec: Option<&str>,
    supported_codecs: Option<&[String]>,
) -> (bool, bool) {
    let is_hevc_token = |raw: &str| {
        matches!(raw.trim().to_ascii_lowercase().as_str(), "hevc" | "h265")
    };
    let client_initiated_hevc = preferred_codec.is_some_and(is_hevc_token);
    let client_supports_hevc = client_initiated_hevc
        || supported_codecs.is_some_and(|list| list.iter().any(|c| is_hevc_token(c)));
    (client_initiated_hevc, client_supports_hevc)
}

#[cfg(test)]
#[path = "media_chips_tests_test.rs"]
mod tests;
