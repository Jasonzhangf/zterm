//! Compile-time 4-slot `#[compile_chips(typed)]` (`StaticChain::bind_chips`) circuits for
//! `zterm-media-rs`: stream-start candidate preflight, capture-source admission, initial encoder
//! bitrate budget, encoder-pool uplink allocation, near-square multi-window grid packing, and
//! desktop-stage registered cell bounds confirmation.
//!
//! Strictly adheres to AppSDK Chip Spec §2.1, §2.4.1, §3 & §4.1:
//! - Cold Input Slot (`&C`): frozen `@table:decisions` rules & numeric thresholds (zero `()` hollow Cold Slots).
//! - Hot Input Slot (`I`): compact `Copy` value structs (`<= 48` bytes, zero heap clones or JSON DOM).
//! - Intermediate & Output Ports: distinct domain types compiled via `#[compile_chips(typed)]`.

use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use std::ops::RangeInclusive;

// ---------------------------------------------------------------------------
// 1. Stream Candidate & Stage Preflight (`media.stream_start.candidate_preflight`)
// ---------------------------------------------------------------------------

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

// @table:decisions object=StreamCandidatePreflightPolicy module=media_chips
pub const STREAM_CANDIDATE_PREFLIGHT_TABLE: &[CandidatePreflightRule] = &[
    CandidatePreflightRule {
        is_candidate: true,
        candidate_valid: Some(false),
        is_overview: None,
        desktop_stage_enabled: None,
        verdict: CandidatePreflightVerdict::RejectInvalidCandidate(
            "候选布局必须有独立请求和串流标识，且不能替换旧流。",
        ),
    },
    CandidatePreflightRule {
        is_candidate: true,
        candidate_valid: Some(true),
        is_overview: Some(true),
        desktop_stage_enabled: None,
        verdict: CandidatePreflightVerdict::AdmitOverview,
    },
    CandidatePreflightRule {
        is_candidate: true,
        candidate_valid: Some(true),
        is_overview: Some(false),
        desktop_stage_enabled: Some(true),
        verdict: CandidatePreflightVerdict::AdmitInteractive {
            use_stage: true,
            candidate: true,
        },
    },
    CandidatePreflightRule {
        is_candidate: true,
        candidate_valid: Some(true),
        is_overview: Some(false),
        desktop_stage_enabled: Some(false),
        verdict: CandidatePreflightVerdict::AdmitInteractive {
            use_stage: false,
            candidate: true,
        },
    },
    CandidatePreflightRule {
        is_candidate: false,
        candidate_valid: None,
        is_overview: Some(true),
        desktop_stage_enabled: None,
        verdict: CandidatePreflightVerdict::AdmitOverview,
    },
    CandidatePreflightRule {
        is_candidate: false,
        candidate_valid: None,
        is_overview: Some(false),
        desktop_stage_enabled: Some(true),
        verdict: CandidatePreflightVerdict::AdmitInteractive {
            use_stage: true,
            candidate: false,
        },
    },
    CandidatePreflightRule {
        is_candidate: false,
        candidate_valid: None,
        is_overview: Some(false),
        desktop_stage_enabled: Some(false),
        verdict: CandidatePreflightVerdict::AdmitInteractive {
            use_stage: false,
            candidate: false,
        },
    },
];

#[derive(Debug, Clone, Copy)]
pub struct CandidatePreflightColdPolicy {
    pub rules: &'static [CandidatePreflightRule],
}

pub const DEFAULT_CANDIDATE_PREFLIGHT_COLD_POLICY: CandidatePreflightColdPolicy =
    CandidatePreflightColdPolicy {
        rules: STREAM_CANDIDATE_PREFLIGHT_TABLE,
    };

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

fn chip_decide_candidate_preflight(
    cold: &CandidatePreflightColdPolicy,
    facts: CandidatePreflightFacts,
) -> Result<CandidatePreflightVerdict, String> {
    let row = table_engine::find_rule(cold.rules, |r| {
        r.is_candidate == facts.is_candidate
            && r.candidate_valid.is_none_or(|v| v == facts.candidate_valid)
            && r.is_overview.is_none_or(|v| v == facts.is_overview)
            && r.desktop_stage_enabled
                .is_none_or(|v| v == facts.desktop_stage_enabled)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "CANDIDATE_PREFLIGHT_NO_MATCH".to_string())?;
    Ok(row.verdict)
}

#[compile_chips(typed)]
pub fn candidate_preflight_chips() -> impl CompositeChip<
    CandidatePreflightColdPolicy,
    CandidatePreflightHotInput,
    CandidatePreflightVerdict,
> {
    StaticChain::bind_chips(
        "media.stream_start.candidate_preflight",
        "preflight_input",
        "preflight_verdict",
        [
            Chip::new(
                "classify_candidate_preflight",
                "preflight_input",
                "preflight_facts",
                Effect::Pure,
                chip_classify_candidate_preflight,
            ),
            Chip::new(
                "decide_candidate_preflight",
                "preflight_facts",
                "preflight_verdict",
                Effect::Pure,
                chip_decide_candidate_preflight,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 2. Capture Source Admission (`media.stream_start.capture_source_admit`)
// ---------------------------------------------------------------------------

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

// @table:decisions object=StreamCaptureSourceAdmissionPolicy module=media_chips
pub const STREAM_CAPTURE_SOURCE_ADMISSION_TABLE: &[CaptureSourceAdmissionRule] = &[
    CaptureSourceAdmissionRule {
        kind: CaptureSourceKind::Invalid,
        has_extra_targets: None,
        rejection: Some("来源 ID 无效。请刷新来源列表。"),
    },
    CaptureSourceAdmissionRule {
        kind: CaptureSourceKind::VirtualDisplay,
        has_extra_targets: Some(true),
        rejection: Some("触控扩展屏仅支持单一交互目标，不能同时选择其他窗口。"),
    },
    CaptureSourceAdmissionRule {
        kind: CaptureSourceKind::VirtualDisplay,
        has_extra_targets: Some(false),
        rejection: None,
    },
    CaptureSourceAdmissionRule {
        kind: CaptureSourceKind::PhysicalOrWindow,
        has_extra_targets: None,
        rejection: None,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct CaptureSourceAdmissionColdPolicy {
    pub rules: &'static [CaptureSourceAdmissionRule],
}

pub const DEFAULT_CAPTURE_SOURCE_ADMISSION_COLD_POLICY: CaptureSourceAdmissionColdPolicy =
    CaptureSourceAdmissionColdPolicy {
        rules: STREAM_CAPTURE_SOURCE_ADMISSION_TABLE,
    };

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

fn chip_decide_capture_source(
    cold: &CaptureSourceAdmissionColdPolicy,
    facts: CaptureSourceAdmissionFacts,
) -> Result<Option<&'static str>, String> {
    let row = table_engine::find_rule(cold.rules, |r| {
        r.kind == facts.kind
            && r.has_extra_targets
                .is_none_or(|v| v == facts.has_extra_targets)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "CAPTURE_SOURCE_ADMISSION_NO_MATCH".to_string())?;
    Ok(row.rejection)
}

#[compile_chips(typed)]
pub fn capture_source_admission_chips() -> impl CompositeChip<
    CaptureSourceAdmissionColdPolicy,
    CaptureSourceAdmissionHotInput,
    Option<&'static str>,
> {
    StaticChain::bind_chips(
        "media.stream_start.capture_source_admit",
        "capture_source_input",
        "capture_source_rejection",
        [
            Chip::new(
                "classify_capture_source",
                "capture_source_input",
                "capture_source_facts",
                Effect::Pure,
                chip_classify_capture_source,
            ),
            Chip::new(
                "decide_capture_source",
                "capture_source_facts",
                "capture_source_rejection",
                Effect::Pure,
                chip_decide_capture_source,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 3. Initial Encoder Bitrate Budget (`media.stream_start.initial_budget`)
// ---------------------------------------------------------------------------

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
    let floor = table_engine::find_rule(cold.floors, |r| {
        r.0 == hot.workspace && r.1.contains(&hot.pixels)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "INITIAL_BUDGET_FLOOR_NO_MATCH".to_string())?
    .2;
    Ok(ResolvedFloorBudget {
        floor_bps: floor,
        requested_bps: hot.requested_bps,
        limit_bps: hot.limit_bps,
    })
}

fn chip_clamp_initial_bitrate(
    _cold: &InitialBudgetColdPolicy<'_>,
    resolved: ResolvedFloorBudget,
) -> Result<u32, String> {
    let min_bound = resolved.floor_bps.min(resolved.limit_bps);
    Ok(resolved.requested_bps.clamp(min_bound, resolved.limit_bps))
}

#[compile_chips(typed)]
pub fn initial_budget_chips<'a>(
) -> impl CompositeChip<InitialBudgetColdPolicy<'a>, InitialBudgetHotInput, u32> {
    StaticChain::bind_chips(
        "media.stream_start.initial_budget",
        "budget_request",
        "initial_bitrate_bps",
        [
            Chip::new(
                "lookup_initial_floor",
                "budget_request",
                "resolved_floor",
                Effect::Pure,
                chip_lookup_initial_floor,
            ),
            Chip::new(
                "clamp_initial_bitrate",
                "resolved_floor",
                "initial_bitrate_bps",
                Effect::Pure,
                chip_clamp_initial_bitrate,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 4. Encoder Pool Uplink Scaling (`media.encoder_pool.uplink_scale`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UplinkAllocationMode {
    KeepRequested,
    ScaleProportionalWithFloor,
}

#[derive(Debug, Clone, Copy)]
pub struct UplinkAllocationRule {
    pub exceeds_host_uplink: bool,
    pub mode: UplinkAllocationMode,
}

// @table:decisions object=EncoderUplinkAllocationPolicy module=media_chips
pub const ENCODER_UPLINK_ALLOCATION_TABLE: &[UplinkAllocationRule] = &[
    UplinkAllocationRule {
        exceeds_host_uplink: false,
        mode: UplinkAllocationMode::KeepRequested,
    },
    UplinkAllocationRule {
        exceeds_host_uplink: true,
        mode: UplinkAllocationMode::ScaleProportionalWithFloor,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct EncoderUplinkColdPolicy {
    pub rules: &'static [UplinkAllocationRule],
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
    let row = table_engine::find_rule(cold.rules, |r| r.exceeds_host_uplink == exceeds)
        .map_err(str::to_string)?
        .ok_or_else(|| "UPLINK_ALLOCATION_NO_MATCH".to_string())?;
    Ok(ClassifiedUplinkDemand {
        mode: row.mode,
        demand_bitrate_bps: hot.demand_bitrate_bps,
        total_demanded_bps: hot.total_demanded_bps,
        max_uplink_bps: hot.max_uplink_bps,
    })
}

fn chip_compute_allocated_bitrate(
    cold: &EncoderUplinkColdPolicy,
    classified: ClassifiedUplinkDemand,
) -> Result<u32, String> {
    match classified.mode {
        UplinkAllocationMode::KeepRequested => Ok(classified.demand_bitrate_bps),
        UplinkAllocationMode::ScaleProportionalWithFloor => {
            let scaled = ((classified.demand_bitrate_bps as u64)
                .saturating_mul(classified.max_uplink_bps as u64)
                / classified.total_demanded_bps.max(1)) as u32;
            Ok(scaled
                .max(cold.min_encoder_bitrate_bps)
                .min(classified.demand_bitrate_bps))
        }
    }
}

#[compile_chips(typed)]
pub fn encoder_uplink_scale_chips(
) -> impl CompositeChip<EncoderUplinkColdPolicy, EncoderUplinkHotInput, u32> {
    StaticChain::bind_chips(
        "media.encoder_pool.uplink_scale",
        "uplink_demand",
        "allocated_bitrate_bps",
        [
            Chip::new(
                "classify_uplink_demand",
                "uplink_demand",
                "classified_uplink",
                Effect::Pure,
                chip_classify_uplink_demand,
            ),
            Chip::new(
                "compute_allocated_bitrate",
                "classified_uplink",
                "allocated_bitrate_bps",
                Effect::Pure,
                chip_compute_allocated_bitrate,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 5. Near-Square Multi-Window Grid Packing (`media.virtual_stage.near_square_grid`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct SquarePackRule {
    pub window_count: usize,
    pub cols: usize,
    pub rows: usize,
}

// @table:decisions object=MultiWindowSquarePackPolicy module=media_chips
#[cfg_attr(not(test), allow(dead_code))]
pub const MULTI_WINDOW_SQUARE_PACK_TABLE: &[SquarePackRule] = &[
    SquarePackRule { window_count: 1, cols: 1, rows: 1 },
    SquarePackRule { window_count: 2, cols: 2, rows: 1 },
    SquarePackRule { window_count: 3, cols: 2, rows: 2 },
    SquarePackRule { window_count: 4, cols: 2, rows: 2 },
    SquarePackRule { window_count: 5, cols: 3, rows: 2 },
    SquarePackRule { window_count: 6, cols: 3, rows: 2 },
];

#[derive(Debug, Clone, Copy)]
pub struct NearSquareGridColdPolicy {
    pub rules: &'static [SquarePackRule],
    pub unified_cell_aspect: f64,
    pub aspect_tolerance: f64,
    pub aspect_penalty_weight: f64,
}

#[cfg_attr(not(test), allow(dead_code))]
pub const DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY: NearSquareGridColdPolicy =
    NearSquareGridColdPolicy {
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
    let table_hit = if is_unified {
        table_engine::find_rule(cold.rules, |r| r.window_count == n)
            .map_err(str::to_string)?
            .map(|r| (r.cols, r.rows))
    } else {
        None
    };
    Ok(NormalizedGridQuery {
        n,
        safe_w,
        safe_h,
        table_hit,
    })
}

fn chip_score_fallback_grid(
    cold: &NearSquareGridColdPolicy,
    query: NormalizedGridQuery,
) -> Result<(usize, usize), String> {
    if let Some(grid) = query.table_hit {
        return Ok(grid);
    }
    let mut best_cols = 1usize;
    let mut best_rows = query.n;
    let mut best_score = f64::INFINITY;
    for cols in 1..=query.n {
        let rows = (query.n + cols - 1) / cols;
        let total_w = (cols as f64) * query.safe_w;
        let total_h = (rows as f64) * query.safe_h;
        let area = total_w * total_h;
        let aspect_penalty =
            1.0 + cold.aspect_penalty_weight * (total_w / total_h).ln().abs();
        let score = area * aspect_penalty;
        if score < best_score {
            best_score = score;
            best_cols = cols;
            best_rows = rows;
        }
    }
    Ok((best_cols, best_rows))
}

#[compile_chips(typed)]
pub fn near_square_grid_chips(
) -> impl CompositeChip<NearSquareGridColdPolicy, NearSquareGridHotInput, (usize, usize)> {
    StaticChain::bind_chips(
        "media.virtual_stage.near_square_grid",
        "grid_query",
        "grid_dimensions",
        [
            Chip::new(
                "lookup_canonical_grid",
                "grid_query",
                "normalized_grid_query",
                Effect::Pure,
                chip_lookup_canonical_grid,
            ),
            Chip::new(
                "score_fallback_grid",
                "normalized_grid_query",
                "grid_dimensions",
                Effect::Pure,
                chip_score_fallback_grid,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 6. Registered Cell Bounds Confirmation (`media.virtual_stage.bounds_confirm`)
// ---------------------------------------------------------------------------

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

// @table:decisions object=RegisteredCellBoundsConfirmPolicy module=media_chips
pub const REGISTERED_CELL_BOUNDS_CONFIRM_TABLE: &[RegisteredBoundsConfirmRule] = &[
    RegisteredBoundsConfirmRule {
        fits_cell: true,
        is_selected: true,
        disposition: RegisteredBoundsDisposition::AcceptObserved,
    },
    RegisteredBoundsConfirmRule {
        fits_cell: true,
        is_selected: false,
        disposition: RegisteredBoundsDisposition::AcceptObserved,
    },
    RegisteredBoundsConfirmRule {
        fits_cell: false,
        is_selected: true,
        disposition: RegisteredBoundsDisposition::RestoreOnceAndVerify,
    },
    RegisteredBoundsConfirmRule {
        fits_cell: false,
        is_selected: false,
        disposition: RegisteredBoundsDisposition::RejectPlacement,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct RegisteredBoundsConfirmColdPolicy {
    pub rules: &'static [RegisteredBoundsConfirmRule],
}

pub const DEFAULT_REGISTERED_BOUNDS_CONFIRM_COLD_POLICY: RegisteredBoundsConfirmColdPolicy =
    RegisteredBoundsConfirmColdPolicy {
        rules: REGISTERED_CELL_BOUNDS_CONFIRM_TABLE,
    };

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
    let row = table_engine::find_rule(cold.rules, |r| {
        (r.fits_cell, r.is_selected) == facts
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "REGISTERED_BOUNDS_CONFIRM_NO_MATCH".to_string())?;
    Ok(row.disposition)
}

#[compile_chips(typed)]
pub fn registered_bounds_confirm_chips() -> impl CompositeChip<
    RegisteredBoundsConfirmColdPolicy,
    RegisteredBoundsConfirmHotInput,
    RegisteredBoundsDisposition,
> {
    StaticChain::bind_chips(
        "media.virtual_stage.bounds_confirm",
        "bounds_observation",
        "bounds_disposition",
        [
            Chip::new(
                "normalize_bounds_facts",
                "bounds_observation",
                "bounds_facts",
                Effect::Pure,
                chip_normalize_bounds_facts,
            ),
            Chip::new(
                "decide_bounds_disposition",
                "bounds_facts",
                "bounds_disposition",
                Effect::Pure,
                chip_decide_bounds_disposition,
            ),
        ],
    )
}

pub fn inspect_all_media_chips() -> [Inspection; 6] {
    [
        candidate_preflight_chips().inspect(),
        capture_source_admission_chips().inspect(),
        initial_budget_chips::<'static>().inspect(),
        encoder_uplink_scale_chips().inspect(),
        near_square_grid_chips().inspect(),
        registered_bounds_confirm_chips().inspect(),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_chips_enforce_compact_hot_ports_and_cold_table_swap() {
        assert!(std::mem::size_of::<CandidatePreflightHotInput>() <= 32);
        assert!(std::mem::size_of::<CaptureSourceAdmissionHotInput>() <= 32);
        assert!(std::mem::size_of::<InitialBudgetHotInput>() <= 32);
        assert!(std::mem::size_of::<EncoderUplinkHotInput>() <= 32);
        assert!(std::mem::size_of::<NearSquareGridHotInput>() <= 32);
        assert!(std::mem::size_of::<RegisteredBoundsConfirmHotInput>() <= 16);

        // Cold-Table swap on near_square_grid_chips flips 4-window layout from (2,2) to (4,1)
        let hot_grid = NearSquareGridHotInput {
            window_count: 4,
            cell_w: 900.0,
            cell_h: 1080.0,
        };
        assert_eq!(
            near_square_grid_chips()
                .run(&DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY, hot_grid)
                .unwrap(),
            (2, 2)
        );
        static HORIZONTAL_RIBBON_RULES: &[SquarePackRule] = &[SquarePackRule {
            window_count: 4,
            cols: 4,
            rows: 1,
        }];
        let ribbon_cold = NearSquareGridColdPolicy {
            rules: HORIZONTAL_RIBBON_RULES,
            ..DEFAULT_NEAR_SQUARE_GRID_COLD_POLICY
        };
        assert_eq!(
            near_square_grid_chips().run(&ribbon_cold, hot_grid).unwrap(),
            (4, 1)
        );

        // Cold-Table swap on registered_bounds_confirm_chips flips unselected drift disposition
        let drift_hot = RegisteredBoundsConfirmHotInput {
            fits_cell: false,
            is_selected: false,
        };
        assert_eq!(
            registered_bounds_confirm_chips()
                .run(&DEFAULT_REGISTERED_BOUNDS_CONFIRM_COLD_POLICY, drift_hot)
                .unwrap(),
            RegisteredBoundsDisposition::RejectPlacement
        );
        static STRICT_RESTORE_ALL_RULES: &[RegisteredBoundsConfirmRule] =
            &[RegisteredBoundsConfirmRule {
                fits_cell: false,
                is_selected: false,
                disposition: RegisteredBoundsDisposition::RestoreOnceAndVerify,
            }];
        assert_eq!(
            registered_bounds_confirm_chips()
                .run(
                    &RegisteredBoundsConfirmColdPolicy {
                        rules: STRICT_RESTORE_ALL_RULES
                    },
                    drift_hot
                )
                .unwrap(),
            RegisteredBoundsDisposition::RestoreOnceAndVerify
        );
    }
}
