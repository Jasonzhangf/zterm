// @chip:circuit-pure
//! Pure terminal buffer policy circuits (`terminal.*`), migrated from
//! `packages/shared/src/terminal/{gap-utils,buffer-sync-planner,gap-repair-planner,
//! buffer-sync-request-planner,pull-state-planner,buffer-head-state,foreground-resume}.ts`.
//!
//! Zero IO: DOM, timers, session objects and wire envelopes stay in the TypeScript
//! shells; all deterministic range math, pull-state matching, head bounds and
//! foreground resume decisions evaluate through `pipeline_runtime::operators`
//! tables and chips exported via `terminal_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::flag_lut::{FlagRow, FlagRowPolicy, ANY, IS, NOT};
use pipeline_runtime::operators::mux;
use pipeline_runtime::operators::{logic, lut, range};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;

// ---------------------------------------------------------------------------
// Cold tables (@table:decisions)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AvailableEndSource {
    HeadAvailableEnd = 0,
    HeadLatestEnd = 1,
    BufferEnd = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AvailableEndSourceRule {
    pub id: &'static str,
    pub source: AvailableEndSource,
}

// @table:decisions object=TerminalAvailableEndSourceRule module=zterm_terminal
pub const AVAILABLE_END_SOURCE_RULES: &[AvailableEndSourceRule] = &[
    AvailableEndSourceRule { id: "headAvailableEnd", source: AvailableEndSource::HeadAvailableEnd },
    AvailableEndSourceRule { id: "headLatestEnd", source: AvailableEndSource::HeadLatestEnd },
    AvailableEndSourceRule { id: "bufferEnd", source: AvailableEndSource::BufferEnd },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthoritativeEndSource {
    HeadAvailableEnd = 0,
    HeadLatestEnd = 1,
    DaemonHead = 2,
    BufferTailEnd = 3,
    BufferEnd = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthoritativeEndSourceRule {
    pub id: &'static str,
    pub source: AuthoritativeEndSource,
}

// @table:decisions object=TerminalAuthoritativeEndSourceRule module=zterm_terminal
pub const AUTHORITATIVE_END_SOURCE_RULES: &[AuthoritativeEndSourceRule] = &[
    AuthoritativeEndSourceRule { id: "headAvailableEnd", source: AuthoritativeEndSource::HeadAvailableEnd },
    AuthoritativeEndSourceRule { id: "headLatestEnd", source: AuthoritativeEndSource::HeadLatestEnd },
    AuthoritativeEndSourceRule { id: "daemonHead", source: AuthoritativeEndSource::DaemonHead },
    AuthoritativeEndSourceRule { id: "bufferTailEnd", source: AuthoritativeEndSource::BufferTailEnd },
    AuthoritativeEndSourceRule { id: "bufferEnd", source: AuthoritativeEndSource::BufferEnd },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundResumeOutcome {
    NoSessions = 0,
    Debounced = 1,
    NoActiveSession = 2,
    NotHidden = 3,
    Allow = 4,
}

// @table:decisions object=ForegroundResumeRule module=zterm_terminal
pub const FOREGROUND_RESUME_RULES: &[FlagRow<ForegroundResumeOutcome, 4>] = &[
    FlagRow { when: [NOT, ANY, ANY, ANY], out: ForegroundResumeOutcome::NoSessions },
    FlagRow { when: [IS, IS, ANY, ANY], out: ForegroundResumeOutcome::Debounced },
    FlagRow { when: [IS, NOT, NOT, ANY], out: ForegroundResumeOutcome::NoActiveSession },
    FlagRow { when: [IS, NOT, IS, NOT], out: ForegroundResumeOutcome::NotHidden },
    FlagRow { when: [IS, NOT, IS, IS], out: ForegroundResumeOutcome::Allow },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TailRefreshBranch {
    Override = 0,
    FullCache = 1,
    IncrementalBehind = 2,
    VisibleSameEnd = 3,
    DefaultIncremental = 4,
}

// @table:decisions object=TailRefreshBranchRule module=zterm_terminal
pub const TAIL_REFRESH_BRANCH_RULES: &[FlagRow<TailRefreshBranch, 4>] = &[
    FlagRow { when: [IS, ANY, ANY, ANY], out: TailRefreshBranch::Override },
    FlagRow { when: [NOT, IS, ANY, ANY], out: TailRefreshBranch::FullCache },
    FlagRow { when: [NOT, NOT, IS, ANY], out: TailRefreshBranch::IncrementalBehind },
    FlagRow { when: [NOT, NOT, NOT, IS], out: TailRefreshBranch::VisibleSameEnd },
    FlagRow { when: [NOT, NOT, NOT, NOT], out: TailRefreshBranch::DefaultIncremental },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundStateAction {
    Create = 0,
    Hidden = 1,
    Visible = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ForegroundStateActionRule {
    pub token: &'static str,
    pub action: ForegroundStateAction,
}

// @table:decisions object=ForegroundStateActionRule module=zterm_terminal
pub const FOREGROUND_STATE_ACTION_RULES: &[ForegroundStateActionRule] = &[
    ForegroundStateActionRule { token: "create", action: ForegroundStateAction::Create },
    ForegroundStateActionRule { token: "hidden", action: ForegroundStateAction::Hidden },
    ForegroundStateActionRule { token: "visible", action: ForegroundStateAction::Visible },
];

#[derive(Debug, Clone, Copy)]
pub struct TerminalColdPolicy {
    pub available_end_sources: &'static [AvailableEndSourceRule],
    pub authoritative_end_sources: &'static [AuthoritativeEndSourceRule],
    pub foreground_resume_rules: &'static [FlagRow<ForegroundResumeOutcome, 4>],
    pub tail_refresh_branches: &'static [FlagRow<TailRefreshBranch, 4>],
    pub foreground_state_rules: &'static [ForegroundStateActionRule],
}

pub const DEFAULT_TERMINAL_COLD_POLICY: TerminalColdPolicy = TerminalColdPolicy {
    available_end_sources: AVAILABLE_END_SOURCE_RULES,
    authoritative_end_sources: AUTHORITATIVE_END_SOURCE_RULES,
    foreground_resume_rules: FOREGROUND_RESUME_RULES,
    tail_refresh_branches: TAIL_REFRESH_BRANCH_RULES,
    foreground_state_rules: FOREGROUND_STATE_ACTION_RULES,
};

// ---------------------------------------------------------------------------
// Types & numeric helpers (JS semantics)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TerminalGapRange {
    #[serde(default)]
    pub start_index: f64,
    #[serde(default)]
    pub end_index: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedWindow {
    #[serde(default)]
    pub request_start_index: f64,
    #[serde(default)]
    pub request_end_index: f64,
}

fn truthy_number(value: Option<f64>, fallback: f64) -> f64 {
    value
        .filter(|v| *v != 0.0 && !v.is_nan())
        .unwrap_or(fallback)
}

fn floor_nonneg_truthy(value: Option<f64>) -> f64 {
    truthy_number(value, 0.0).floor().max(0.0)
}

fn floor_nonneg_raw(value: f64) -> f64 {
    value.floor().max(0.0)
}

fn normalize_gap_range(raw: &TerminalGapRange) -> TerminalGapRange {
    TerminalGapRange {
        start_index: floor_nonneg_truthy(Some(raw.start_index)),
        end_index: floor_nonneg_truthy(Some(raw.end_index)),
    }
}

fn sort_gap_ranges(ranges: Vec<TerminalGapRange>) -> Vec<TerminalGapRange> {
    let mut sorted = ranges;
    sorted.sort_by(|left, right| {
        left.start_index
            .partial_cmp(&right.start_index)
            .unwrap_or(Ordering::Equal)
    });
    sorted
}

fn to_range_u32(start_index: f64, end_index: f64) -> range::RangeU32 {
    range::RangeU32::new(
        start_index.max(0.0) as u32,
        end_index.max(0.0) as u32,
    )
}

fn from_range_u32(value: range::RangeU32) -> TerminalGapRange {
    TerminalGapRange {
        start_index: value.start as f64,
        end_index: value.end as f64,
    }
}

fn fold_merge_gap_ranges(sorted: Vec<TerminalGapRange>) -> Vec<TerminalGapRange> {
    let ranges: Vec<range::RangeU32> = sorted
        .iter()
        .map(|range| to_range_u32(range.start_index, range.end_index))
        .collect();
    range::merge_ranges(&ranges)
        .into_iter()
        .map(from_range_u32)
        .collect()
}

fn merge_gap_ranges_js(ranges: Vec<TerminalGapRange>) -> Vec<TerminalGapRange> {
    let passthrough = ranges.len() <= 1;
    mux::mux_opt_lazy(mux::mux2_lazy(passthrough, (), |_| Some( ranges.clone()), |_| None), |value| value, || {
            let normalized = ranges
                .into_iter()
                .map(|range| normalize_gap_range(&range))
                .filter(|range| range.end_index > range.start_index)
                .collect();
            fold_merge_gap_ranges(sort_gap_ranges(normalized))
        })
}

fn collect_intersecting_gap_ranges_pure(
    gaps: &[TerminalGapRange],
    start_index: f64,
    end_index: f64,
) -> Vec<TerminalGapRange> {
    let ranges: Vec<range::RangeU32> = gaps
        .iter()
        .map(|gap| to_range_u32(gap.start_index, gap.end_index))
        .collect();
    range::clip_ranges(&ranges, to_range_u32(start_index, end_index))
        .into_iter()
        .map(from_range_u32)
        .collect()
}

fn resolve_requested_window_values(
    end_index: Option<f64>,
    viewport_rows: Option<f64>,
    cache_lines: Option<f64>,
    min_start_index: Option<f64>,
) -> ResolvedWindow {
    let safe_viewport_rows = 1.0_f64.max(truthy_number(viewport_rows, 1.0).floor());
    let safe_end_index = floor_nonneg_truthy(end_index);
    let safe_min_start_index = floor_nonneg_truthy(min_start_index);
    let safe_cache_lines = safe_viewport_rows.max(truthy_number(cache_lines, safe_viewport_rows).floor());
    let request_end_index = safe_min_start_index.max(safe_end_index);
    let request_start_index = safe_min_start_index.max(request_end_index - safe_cache_lines);
    ResolvedWindow {
        request_start_index,
        request_end_index,
    }
}

// ---------------------------------------------------------------------------
// 1. Gap utils
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GapRangesRequest {
    #[serde(default)]
    pub ranges: Vec<TerminalGapRange>,
}

#[derive(Debug, Clone)]
pub struct GapMergeFacts {
    original: Vec<TerminalGapRange>,
    normalized: Vec<TerminalGapRange>,
}

#[compile_chips(typed)]
pub fn gap_merge_ranges_chips(
) -> impl CompositeChip<TerminalColdPolicy, GapRangesRequest, Vec<TerminalGapRange>> {
    StaticChain::bind_chips(
        "terminal.gap.merge_ranges",
        "terminal_gap_ranges_request",
        "terminal_gap_ranges_merged",
        [
            Chip::new(
                "terminal.prepare_gap_ranges",
                "terminal_gap_ranges_request",
                "terminal_gap_ranges_normalized",
                Effect::Pure,
                chip_prepare_gap_ranges,
            ),
            Chip::new(
                "terminal.merge_sorted_gap_ranges",
                "terminal_gap_ranges_normalized",
                "terminal_gap_ranges_merged",
                Effect::Pure,
                chip_merge_sorted_gap_ranges,
            ),
        ],
    )
}

fn chip_prepare_gap_ranges(
    _cold: &TerminalColdPolicy,
    request: GapRangesRequest,
) -> Result<GapMergeFacts, String> {
    let normalized = sort_gap_ranges(
        request
            .ranges
            .iter()
            .map(normalize_gap_range)
            .filter(|range| range.end_index > range.start_index)
            .collect(),
    );
    Ok(GapMergeFacts {
        original: request.ranges,
        normalized,
    })
}

fn chip_merge_sorted_gap_ranges(
    _cold: &TerminalColdPolicy,
    facts: GapMergeFacts,
) -> Result<Vec<TerminalGapRange>, String> {
    let GapMergeFacts { original, normalized } = facts;
    let passthrough = original.len() <= 1;
    Ok(mux::mux2_lazy(passthrough, (), |_| original.clone(), |_| fold_merge_gap_ranges(normalized)))
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GapIntersectRequest {
    #[serde(default)]
    pub gap_ranges: Vec<TerminalGapRange>,
    #[serde(default)]
    pub start_index: f64,
    #[serde(default)]
    pub end_index: f64,
}

#[derive(Debug, Clone)]
pub struct GapIntersectFacts {
    active: bool,
    clipped: Vec<TerminalGapRange>,
}

#[compile_chips(typed)]
pub fn gap_intersect_ranges_chips(
) -> impl CompositeChip<TerminalColdPolicy, GapIntersectRequest, Vec<TerminalGapRange>> {
    StaticChain::bind_chips(
        "terminal.gap.intersect_ranges",
        "terminal_gap_intersect_request",
        "terminal_gap_intersect_result",
        [
            Chip::new(
                "terminal.clip_intersecting_ranges",
                "terminal_gap_intersect_request",
                "terminal_gap_intersect_clipped",
                Effect::Pure,
                chip_clip_intersecting_ranges,
            ),
            Chip::new(
                "terminal.filter_intersecting_ranges",
                "terminal_gap_intersect_clipped",
                "terminal_gap_intersect_result",
                Effect::Pure,
                chip_filter_intersecting_ranges,
            ),
        ],
    )
}

fn chip_clip_intersecting_ranges(
    _cold: &TerminalColdPolicy,
    request: GapIntersectRequest,
) -> Result<GapIntersectFacts, String> {
    let clipped = request
        .gap_ranges
        .iter()
        .map(|range| TerminalGapRange {
            start_index: request.start_index.max(range.start_index),
            end_index: request.end_index.min(range.end_index),
        })
        .collect();
    Ok(GapIntersectFacts {
        active: request.end_index > request.start_index,
        clipped,
    })
}

fn chip_filter_intersecting_ranges(
    _cold: &TerminalColdPolicy,
    facts: GapIntersectFacts,
) -> Result<Vec<TerminalGapRange>, String> {
    Ok(mux::mux2_lazy(facts
        .active, (), |_| Some( {
            facts
                .clipped
                .into_iter()
                .filter(|range| range.end_index > range.start_index)
                .collect()
        }), |_| None)
        .unwrap_or_default())
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RequestedWindowRequest {
    #[serde(default)]
    pub end_index: Option<f64>,
    #[serde(default)]
    pub viewport_rows: Option<f64>,
    #[serde(default)]
    pub cache_lines: Option<f64>,
    #[serde(default)]
    pub min_start_index: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct RequestedWindowFacts {
    end_index: Option<f64>,
    viewport_rows: Option<f64>,
    cache_lines: Option<f64>,
    min_start_index: Option<f64>,
}

#[compile_chips(typed)]
pub fn gap_requested_window_chips(
) -> impl CompositeChip<TerminalColdPolicy, RequestedWindowRequest, ResolvedWindow> {
    StaticChain::bind_chips(
        "terminal.gap.requested_window",
        "terminal_gap_window_request",
        "terminal_resolved_window",
        [
            Chip::new(
                "terminal.normalize_window_inputs",
                "terminal_gap_window_request",
                "terminal_gap_window_facts",
                Effect::Pure,
                chip_normalize_window_inputs,
            ),
            Chip::new(
                "terminal.compute_requested_window",
                "terminal_gap_window_facts",
                "terminal_resolved_window",
                Effect::Pure,
                chip_compute_requested_window,
            ),
        ],
    )
}

fn chip_normalize_window_inputs(
    _cold: &TerminalColdPolicy,
    request: RequestedWindowRequest,
) -> Result<RequestedWindowFacts, String> {
    Ok(RequestedWindowFacts {
        end_index: request.end_index,
        viewport_rows: request.viewport_rows,
        cache_lines: request.cache_lines,
        min_start_index: request.min_start_index,
    })
}

fn chip_compute_requested_window(
    _cold: &TerminalColdPolicy,
    facts: RequestedWindowFacts,
) -> Result<ResolvedWindow, String> {
    Ok(resolve_requested_window_values(
        facts.end_index,
        facts.viewport_rows,
        facts.cache_lines,
        facts.min_start_index,
    ))
}

// ---------------------------------------------------------------------------
// 2. Buffer sync planner
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShouldPullFollowBufferParams {
    #[serde(default)]
    pub local_has_window: bool,
    #[serde(default)]
    pub distance_to_head: f64,
    #[serde(default)]
    pub cache_lines: f64,
    #[serde(default)]
    pub local_end_index: f64,
    #[serde(default)]
    pub desired_end_index: f64,
    #[serde(default)]
    pub daemon_revision: f64,
    #[serde(default)]
    pub local_revision: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct PullFollowFacts {
    no_window: bool,
    beyond_cache: bool,
    behind_desired: bool,
    same_end_revision_advanced: bool,
}

#[compile_chips(typed)]
pub fn sync_should_pull_chips(
) -> impl CompositeChip<TerminalColdPolicy, ShouldPullFollowBufferParams, bool> {
    StaticChain::bind_chips(
        "terminal.sync.should_pull",
        "terminal_pull_decision_request",
        "terminal_pull_decision",
        [
            Chip::new(
                "terminal.derive_pull_follow_facts",
                "terminal_pull_decision_request",
                "terminal_pull_follow_facts",
                Effect::Pure,
                chip_derive_pull_follow_facts,
            ),
            Chip::new(
                "terminal.decide_should_pull_follow",
                "terminal_pull_follow_facts",
                "terminal_pull_decision",
                Effect::Pure,
                chip_decide_should_pull_follow,
            ),
        ],
    )
}

fn chip_derive_pull_follow_facts(
    _cold: &TerminalColdPolicy,
    params: ShouldPullFollowBufferParams,
) -> Result<PullFollowFacts, String> {
    Ok(PullFollowFacts {
        no_window: !params.local_has_window,
        beyond_cache: params.distance_to_head > params.cache_lines,
        behind_desired: params.local_end_index < params.desired_end_index,
        same_end_revision_advanced: logic::all(&[
            params.local_has_window,
            params.distance_to_head == 0.0,
            params.daemon_revision > params.local_revision,
        ]),
    })
}

fn chip_decide_should_pull_follow(
    _cold: &TerminalColdPolicy,
    facts: PullFollowFacts,
) -> Result<bool, String> {
    Ok(logic::any(&[
        facts.no_window,
        facts.beyond_cache,
        facts.behind_desired,
        facts.same_end_revision_advanced,
    ]))
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShouldCatchUpFollowTailAfterBufferApplyParams {
    #[serde(default)]
    pub local_has_window: bool,
    #[serde(default)]
    pub distance_to_head: f64,
    #[serde(default)]
    pub cache_lines: f64,
    #[serde(default)]
    pub local_end_index: f64,
    #[serde(default)]
    pub desired_end_index: f64,
    #[serde(default)]
    pub daemon_revision: f64,
    #[serde(default)]
    pub local_revision: f64,
    #[serde(default)]
    pub force_same_end_refresh: Option<bool>,
}

#[derive(Debug, Clone, Copy)]
pub struct CatchUpFacts {
    no_window: bool,
    beyond_cache: bool,
    behind_desired: bool,
    same_end_revision_advanced: bool,
    forced_same_end_refresh: bool,
}

#[compile_chips(typed)]
pub fn sync_should_catch_up_chips(
) -> impl CompositeChip<TerminalColdPolicy, ShouldCatchUpFollowTailAfterBufferApplyParams, bool> {
    StaticChain::bind_chips(
        "terminal.sync.should_catch_up",
        "terminal_catch_up_request",
        "terminal_catch_up_decision",
        [
            Chip::new(
                "terminal.derive_catch_up_facts",
                "terminal_catch_up_request",
                "terminal_catch_up_facts",
                Effect::Pure,
                chip_derive_catch_up_facts,
            ),
            Chip::new(
                "terminal.decide_should_catch_up",
                "terminal_catch_up_facts",
                "terminal_catch_up_decision",
                Effect::Pure,
                chip_decide_should_catch_up,
            ),
        ],
    )
}

fn chip_derive_catch_up_facts(
    _cold: &TerminalColdPolicy,
    params: ShouldCatchUpFollowTailAfterBufferApplyParams,
) -> Result<CatchUpFacts, String> {
    let revision_advanced = logic::any(&[params.daemon_revision > params.local_revision]);
    Ok(CatchUpFacts {
        no_window: !params.local_has_window,
        beyond_cache: params.distance_to_head > params.cache_lines,
        behind_desired: params.local_end_index < params.desired_end_index,
        same_end_revision_advanced: logic::all(&[
            params.local_has_window,
            params.distance_to_head == 0.0,
            revision_advanced,
        ]),
        forced_same_end_refresh: logic::all(&[
            params.force_same_end_refresh.unwrap_or(false),
            revision_advanced,
        ]),
    })
}

fn chip_decide_should_catch_up(
    _cold: &TerminalColdPolicy,
    facts: CatchUpFacts,
) -> Result<bool, String> {
    Ok(logic::any(&[
        facts.no_window,
        facts.beyond_cache,
        facts.behind_desired,
        facts.same_end_revision_advanced,
        facts.forced_same_end_refresh,
    ]))
}

// ---------------------------------------------------------------------------
// 3. Gap repair planner
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VisibleRangeRepairParams {
    #[serde(default)]
    pub visible_start_index: f64,
    #[serde(default)]
    pub visible_end_index: f64,
    #[serde(default)]
    pub local_start_index: f64,
    #[serde(default)]
    pub local_end_index: f64,
    #[serde(default)]
    pub local_gap_ranges: Option<Vec<TerminalGapRange>>,
}

#[derive(Debug, Clone)]
pub struct VisibleRepairFacts {
    missing: Vec<TerminalGapRange>,
}

#[compile_chips(typed)]
pub fn repair_visible_ranges_chips(
) -> impl CompositeChip<TerminalColdPolicy, VisibleRangeRepairParams, Vec<TerminalGapRange>> {
    StaticChain::bind_chips(
        "terminal.repair.visible_ranges",
        "terminal_visible_repair_request",
        "terminal_visible_repair_ranges",
        [
            Chip::new(
                "terminal.collect_visible_repair_ranges",
                "terminal_visible_repair_request",
                "terminal_visible_repair_facts",
                Effect::Pure,
                chip_collect_visible_repair_ranges,
            ),
            Chip::new(
                "terminal.merge_visible_repair_ranges",
                "terminal_visible_repair_facts",
                "terminal_visible_repair_ranges",
                Effect::Pure,
                chip_merge_visible_repair_ranges,
            ),
        ],
    )
}

fn chip_collect_visible_repair_ranges(
    _cold: &TerminalColdPolicy,
    params: VisibleRangeRepairParams,
) -> Result<VisibleRepairFacts, String> {
    let active = params.visible_end_index > params.visible_start_index;
    let local_gaps = params.local_gap_ranges.unwrap_or_default();
    let missing = mux::mux2_lazy(active, (), |_| Some( {
            let mut ranges: Vec<TerminalGapRange> = Vec::new();
            let before = mux::mux2_lazy((params.local_start_index > params.visible_start_index), (), |_| Some( {
                TerminalGapRange {
                    start_index: params.visible_start_index,
                    end_index: params.local_start_index.min(params.visible_end_index),
                }
            }), |_| None);
            before.map(|range| ranges.push(range));
            ranges.extend(collect_intersecting_gap_ranges_pure(
                &local_gaps,
                params.visible_start_index,
                params.visible_end_index,
            ));
            let after = mux::mux2_lazy((params.local_end_index < params.visible_end_index), (), |_| Some( {
                TerminalGapRange {
                    start_index: params.local_end_index.max(params.visible_start_index),
                    end_index: params.visible_end_index,
                }
            }), |_| None);
            after.map(|range| ranges.push(range));
            ranges
        }), |_| None)
        .unwrap_or_default();
    Ok(VisibleRepairFacts { missing })
}

fn chip_merge_visible_repair_ranges(
    _cold: &TerminalColdPolicy,
    facts: VisibleRepairFacts,
) -> Result<Vec<TerminalGapRange>, String> {
    Ok(merge_gap_ranges_js(facts.missing))
}

// ---------------------------------------------------------------------------
// 4. Buffer sync request planner
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WindowOverride {
    #[serde(default)]
    pub request_start_index: Option<f64>,
    #[serde(default)]
    pub request_end_index: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResolveTailRefreshWindowParams {
    #[serde(default)]
    pub authoritative_head_start_index: f64,
    #[serde(default)]
    pub viewport_end_index: f64,
    #[serde(default)]
    pub viewport_rows: f64,
    #[serde(default)]
    pub cache_lines: f64,
    #[serde(default)]
    pub local_has_window: bool,
    #[serde(default)]
    pub distance_to_head: f64,
    #[serde(default)]
    pub same_end_revision_advanced: bool,
    #[serde(default)]
    pub same_end_window_has_local_gaps: bool,
    #[serde(default)]
    pub invalid_local_window: bool,
    #[serde(default)]
    pub force_same_end_refresh: Option<bool>,
    #[serde(default)]
    pub same_end_refresh_mode: Option<String>,
    #[serde(default)]
    pub request_window_override: Option<WindowOverride>,
}

#[derive(Debug, Clone)]
pub struct TailRefreshFacts {
    override_window: Option<ResolvedWindow>,
    full_window: ResolvedWindow,
    behind_window: ResolvedWindow,
    visible_window: ResolvedWindow,
    default_window: ResolvedWindow,
    facts: [bool; 4],
}

#[compile_chips(typed)]
pub fn request_tail_window_chips(
) -> impl CompositeChip<TerminalColdPolicy, ResolveTailRefreshWindowParams, ResolvedWindow> {
    StaticChain::bind_chips(
        "terminal.request.tail_window",
        "terminal_tail_window_request",
        "terminal_tail_window",
        [
            Chip::new(
                "terminal.build_tail_refresh_candidates",
                "terminal_tail_window_request",
                "terminal_tail_refresh_facts",
                Effect::Pure,
                chip_build_tail_refresh_candidates,
            ),
            Chip::new(
                "terminal.select_tail_refresh_window",
                "terminal_tail_refresh_facts",
                "terminal_tail_window",
                Effect::Pure,
                chip_select_tail_refresh_window,
            ),
        ],
    )
}

fn chip_build_tail_refresh_candidates(
    _cold: &TerminalColdPolicy,
    params: ResolveTailRefreshWindowParams,
) -> Result<TailRefreshFacts, String> {
    let auth_start = params.authoritative_head_start_index;
    let override_window = params.request_window_override.map(|window| ResolvedWindow {
        request_start_index: auth_start.max(floor_nonneg_truthy(window.request_start_index)),
        request_end_index: auth_start.max(floor_nonneg_truthy(window.request_end_index)),
    });
    let full_window = resolve_requested_window_values(
        Some(params.viewport_end_index),
        Some(params.viewport_rows),
        Some(params.cache_lines),
        Some(auth_start),
    );
    let behind_window = ResolvedWindow {
        request_start_index: auth_start.max(params.viewport_end_index - params.distance_to_head),
        request_end_index: params.viewport_end_index,
    };
    let visible_window = ResolvedWindow {
        request_start_index: auth_start.max(params.viewport_end_index - params.viewport_rows),
        request_end_index: params.viewport_end_index,
    };
    let default_window = ResolvedWindow {
        request_start_index: auth_start.max(params.viewport_end_index - params.cache_lines),
        request_end_index: params.viewport_end_index,
    };
    let needs_full = logic::any(&[
        !params.local_has_window,
        params.invalid_local_window,
        params.distance_to_head > params.cache_lines,
    ]);
    Ok(TailRefreshFacts {
        override_window,
        full_window,
        behind_window,
        visible_window,
        default_window,
        facts: [
            override_window.is_some(),
            needs_full,
            params.distance_to_head > 0.0,
            params.same_end_revision_advanced,
        ],
    })
}

fn chip_select_tail_refresh_window(
    cold: &TerminalColdPolicy,
    facts: TailRefreshFacts,
) -> Result<ResolvedWindow, String> {
    let policy = FlagRowPolicy {
        rules: cold.tail_refresh_branches,
    };
    let branch = policy.decide(facts.facts)?;
    let windows = [
        facts.override_window.unwrap_or(facts.default_window),
        facts.full_window,
        facts.behind_window,
        facts.visible_window,
        facts.default_window,
    ];
    Ok(windows[branch as usize])
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReadingMissingRequest {
    #[serde(default)]
    pub visible_start_index: f64,
    #[serde(default)]
    pub visible_end_index: f64,
    #[serde(default)]
    pub local_start_index: f64,
    #[serde(default)]
    pub local_end_index: f64,
    #[serde(default)]
    pub local_gap_ranges: Option<Vec<TerminalGapRange>>,
}

#[derive(Debug, Clone)]
pub struct ReadingMissingParts {
    before: Vec<TerminalGapRange>,
    inner: Vec<TerminalGapRange>,
    after: Vec<TerminalGapRange>,
}

#[compile_chips(typed)]
pub fn request_reading_missing_chips(
) -> impl CompositeChip<TerminalColdPolicy, ReadingMissingRequest, Vec<TerminalGapRange>> {
    StaticChain::bind_chips(
        "terminal.request.reading_missing",
        "terminal_reading_missing_request",
        "terminal_reading_missing_ranges",
        [
            Chip::new(
                "terminal.collect_reading_missing_parts",
                "terminal_reading_missing_request",
                "terminal_reading_missing_parts",
                Effect::Pure,
                chip_collect_reading_missing_parts,
            ),
            Chip::new(
                "terminal.concat_reading_missing_ranges",
                "terminal_reading_missing_parts",
                "terminal_reading_missing_ranges",
                Effect::Pure,
                chip_concat_reading_missing_ranges,
            ),
        ],
    )
}

fn chip_collect_reading_missing_parts(
    _cold: &TerminalColdPolicy,
    params: ReadingMissingRequest,
) -> Result<ReadingMissingParts, String> {
    let active = params.visible_end_index > params.visible_start_index;
    let local_gaps = params.local_gap_ranges.unwrap_or_default();
    let before = mux::mux2_lazy(active, (), |_| Some( {
            mux::mux2_lazy((params.local_start_index > params.visible_start_index), (), |_| Some( TerminalGapRange {
                start_index: params.visible_start_index,
                end_index: params.local_start_index.min(params.visible_end_index),
            }), |_| None)
        }), |_| None)
        .flatten()
        .into_iter()
        .collect();
    let inner = mux::mux2_lazy(active, (), |_| Some( {
            collect_intersecting_gap_ranges_pure(
                &local_gaps,
                params.visible_start_index,
                params.visible_end_index,
            )
        }), |_| None)
        .unwrap_or_default();
    let after = mux::mux2_lazy(active, (), |_| Some( {
            mux::mux2_lazy((params.local_end_index < params.visible_end_index), (), |_| Some( TerminalGapRange {
                start_index: params.local_end_index.max(params.visible_start_index),
                end_index: params.visible_end_index,
            }), |_| None)
        }), |_| None)
        .flatten()
        .into_iter()
        .collect();
    Ok(ReadingMissingParts {
        before,
        inner,
        after,
    })
}

fn chip_concat_reading_missing_ranges(
    _cold: &TerminalColdPolicy,
    parts: ReadingMissingParts,
) -> Result<Vec<TerminalGapRange>, String> {
    Ok(parts
        .before
        .into_iter()
        .chain(parts.inner)
        .chain(parts.after)
        .collect())
}

// ---------------------------------------------------------------------------
// 5. Pull state planner
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepairSignatureInputRange {
    #[serde(default)]
    pub start_index: Option<f64>,
    #[serde(default)]
    pub end_index: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepairSignatureRequest {
    #[serde(default)]
    pub missing_ranges: Option<Vec<RepairSignatureInputRange>>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignatureRange {
    pub start_index: i64,
    pub end_index: i64,
}

#[derive(Debug, Clone)]
pub struct RepairSignatureFacts {
    ranges: Vec<SignatureRange>,
}

#[compile_chips(typed)]
pub fn pull_repair_signature_chips(
) -> impl CompositeChip<TerminalColdPolicy, RepairSignatureRequest, String> {
    StaticChain::bind_chips(
        "terminal.pull.repair_signature",
        "terminal_repair_signature_request",
        "terminal_repair_signature",
        [
            Chip::new(
                "terminal.normalize_repair_signature_ranges",
                "terminal_repair_signature_request",
                "terminal_repair_signature_facts",
                Effect::Pure,
                chip_normalize_repair_signature_ranges,
            ),
            Chip::new(
                "terminal.serialize_repair_signature",
                "terminal_repair_signature_facts",
                "terminal_repair_signature",
                Effect::Pure,
                chip_serialize_repair_signature,
            ),
        ],
    )
}

fn chip_normalize_repair_signature_ranges(
    _cold: &TerminalColdPolicy,
    request: RepairSignatureRequest,
) -> Result<RepairSignatureFacts, String> {
    let ranges = request
        .missing_ranges
        .unwrap_or_default()
        .into_iter()
        .map(|range| SignatureRange {
            start_index: floor_nonneg_raw(range.start_index.unwrap_or(0.0)) as i64,
            end_index: floor_nonneg_raw(range.end_index.unwrap_or(0.0)) as i64,
        })
        .collect();
    Ok(RepairSignatureFacts { ranges })
}

fn chip_serialize_repair_signature(
    _cold: &TerminalColdPolicy,
    facts: RepairSignatureFacts,
) -> Result<String, String> {
    let serialized = serde_json::to_string(&facts.ranges).map_err(|e| e.to_string())?;
    let empty = facts.ranges.is_empty();
    Ok(mux::mux2_owned(empty, String::new(), serialized))
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PullStateInput {
    #[serde(default)]
    pub purpose: String,
    #[serde(default)]
    pub target_head_revision: f64,
    #[serde(default)]
    pub target_start_index: f64,
    #[serde(default)]
    pub target_end_index: f64,
    #[serde(default)]
    pub request_known_revision: f64,
    #[serde(default)]
    pub request_local_start_index: f64,
    #[serde(default)]
    pub request_local_end_index: f64,
    #[serde(default)]
    pub repair_signature: Option<Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BufferSyncPayloadInput {
    #[serde(default)]
    pub revision: Option<f64>,
    #[serde(default)]
    pub start_index: Option<f64>,
    #[serde(default)]
    pub end_index: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BufferSyncRequestInput {
    #[serde(default)]
    pub known_revision: Option<f64>,
    #[serde(default)]
    pub local_start_index: Option<f64>,
    #[serde(default)]
    pub local_end_index: Option<f64>,
    #[serde(default)]
    pub request_start_index: Option<f64>,
    #[serde(default)]
    pub request_end_index: Option<f64>,
    #[serde(default)]
    pub target_head_revision: Option<f64>,
    #[serde(default)]
    pub repair_signature: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullSatisfiesRequest {
    #[serde(default)]
    pub pull_state: PullStateInput,
    #[serde(default)]
    pub payload: BufferSyncPayloadInput,
}

#[derive(Debug, Clone)]
pub struct SatisfyFacts {
    pull_state: PullStateInput,
    payload_revision: f64,
    payload_start_index: f64,
    payload_end_index: f64,
}

#[compile_chips(typed)]
pub fn pull_satisfies_chips(
) -> impl CompositeChip<TerminalColdPolicy, PullSatisfiesRequest, bool> {
    StaticChain::bind_chips(
        "terminal.pull.satisfies",
        "terminal_satisfy_request",
        "terminal_satisfy_result",
        [
            Chip::new(
                "terminal.normalize_satisfy_payload",
                "terminal_satisfy_request",
                "terminal_satisfy_facts",
                Effect::Pure,
                chip_normalize_satisfy_payload,
            ),
            Chip::new(
                "terminal.decide_satisfies_pull_state",
                "terminal_satisfy_facts",
                "terminal_satisfy_result",
                Effect::Pure,
                chip_decide_satisfies_pull_state,
            ),
        ],
    )
}

fn chip_normalize_satisfy_payload(
    _cold: &TerminalColdPolicy,
    request: PullSatisfiesRequest,
) -> Result<SatisfyFacts, String> {
    let payload_revision = floor_nonneg_truthy(request.payload.revision);
    let payload_start_index = floor_nonneg_truthy(request.payload.start_index);
    let payload_end_index =
        payload_start_index.max(floor_nonneg_truthy(request.payload.end_index));
    Ok(SatisfyFacts {
        pull_state: request.pull_state,
        payload_revision,
        payload_start_index,
        payload_end_index,
    })
}

fn chip_decide_satisfies_pull_state(
    _cold: &TerminalColdPolicy,
    facts: SatisfyFacts,
) -> Result<bool, String> {
    let pull = &facts.pull_state;
    let reading_covers = logic::all(&[
        facts.payload_revision >= pull.request_known_revision,
        facts.payload_start_index <= pull.target_start_index,
        facts.payload_end_index >= pull.target_end_index,
    ]);
    let is_reading = pull.purpose == "reading-repair";
    let settles_existing = logic::all(&[
        pull.request_local_end_index >= pull.target_end_index,
        pull.request_local_start_index <= pull.target_start_index,
        pull.request_known_revision < pull.target_head_revision,
        facts.payload_revision >= pull.target_head_revision,
        facts.payload_end_index >= pull.target_end_index,
    ]);
    let tail_covers = logic::all(&[
        facts.payload_revision >= pull.target_head_revision,
        facts.payload_start_index <= pull.target_start_index,
        facts.payload_end_index >= pull.target_end_index,
    ]);
    let tail_result = logic::all(&[!is_reading, logic::any(&[settles_existing, tail_covers])]);
    Ok(logic::any(&[logic::all(&[is_reading, reading_covers]), tail_result]))
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PullCoverRequest {
    #[serde(default)]
    pub pull_state: PullStateInput,
    #[serde(default)]
    pub request: BufferSyncRequestInput,
}

#[derive(Debug, Clone)]
pub struct NormalizedRequestSnapshot {
    known_revision: f64,
    local_start_index: f64,
    local_end_index: f64,
    request_start_index: f64,
    request_end_index: f64,
    target_head_revision: f64,
    repair_signature: String,
}

#[derive(Debug, Clone)]
pub struct PullCoverFacts {
    pull_state: PullStateInput,
    snapshot: NormalizedRequestSnapshot,
}

#[compile_chips(typed)]
pub fn pull_covers_request_chips(
) -> impl CompositeChip<TerminalColdPolicy, PullCoverRequest, bool> {
    StaticChain::bind_chips(
        "terminal.pull.covers_request",
        "terminal_pull_cover_request",
        "terminal_pull_cover_result",
        [
            Chip::new(
                "terminal.normalize_pull_cover_request",
                "terminal_pull_cover_request",
                "terminal_pull_cover_facts",
                Effect::Pure,
                chip_normalize_pull_cover_request,
            ),
            Chip::new(
                "terminal.decide_pull_state_covers_request",
                "terminal_pull_cover_facts",
                "terminal_pull_cover_result",
                Effect::Pure,
                chip_decide_pull_state_covers_request,
            ),
        ],
    )
}

fn string_or_empty(value: &Option<Value>) -> String {
    value
        .as_ref()
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn chip_normalize_pull_cover_request(
    _cold: &TerminalColdPolicy,
    request: PullCoverRequest,
) -> Result<PullCoverFacts, String> {
    let snapshot = NormalizedRequestSnapshot {
        known_revision: floor_nonneg_truthy(request.request.known_revision),
        local_start_index: floor_nonneg_truthy(request.request.local_start_index),
        local_end_index: floor_nonneg_truthy(request.request.local_end_index),
        request_start_index: floor_nonneg_truthy(request.request.request_start_index),
        request_end_index: floor_nonneg_truthy(request.request.request_end_index),
        target_head_revision: floor_nonneg_truthy(request.request.target_head_revision),
        repair_signature: string_or_empty(&request.request.repair_signature),
    };
    Ok(PullCoverFacts {
        pull_state: request.pull_state,
        snapshot,
    })
}

fn chip_decide_pull_state_covers_request(
    _cold: &TerminalColdPolicy,
    facts: PullCoverFacts,
) -> Result<bool, String> {
    let pull = &facts.pull_state;
    let request = &facts.snapshot;
    let same_local_snapshot = logic::all(&[
        pull.request_known_revision == request.known_revision,
        pull.request_local_start_index == request.local_start_index,
        pull.request_local_end_index == request.local_end_index,
    ]);
    let range_cover = logic::all(&[
        pull.target_start_index <= request.request_start_index,
        pull.target_end_index >= request.request_end_index,
    ]);
    let purpose_or_head = logic::any(&[
        pull.purpose != "tail-refresh",
        pull.target_head_revision == request.target_head_revision,
        range_cover,
    ]);
    let pull_signature = string_or_empty(&pull.repair_signature);
    let request_signature = request.repair_signature.as_str();
    let signature_match = logic::any(&[pull_signature == request_signature]);
    Ok(logic::all(&[
        same_local_snapshot,
        purpose_or_head,
        signature_match,
        range_cover,
    ]))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullMatchExactRequest {
    #[serde(default)]
    pub pull_state: PullStateInput,
    #[serde(default)]
    pub request: BufferSyncRequestInput,
    #[serde(default)]
    pub target_head_revision: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct PullExactFacts {
    pull_state: PullStateInput,
    request: BufferSyncRequestInput,
    target_head_revision: Option<f64>,
}

#[compile_chips(typed)]
pub fn pull_matches_exact_chips(
) -> impl CompositeChip<TerminalColdPolicy, PullMatchExactRequest, bool> {
    StaticChain::bind_chips(
        "terminal.pull.matches_exact",
        "terminal_pull_exact_request",
        "terminal_pull_exact_result",
        [
            Chip::new(
                "terminal.normalize_pull_exact_request",
                "terminal_pull_exact_request",
                "terminal_pull_exact_facts",
                Effect::Pure,
                chip_normalize_pull_exact_request,
            ),
            Chip::new(
                "terminal.decide_pull_state_matches_exact",
                "terminal_pull_exact_facts",
                "terminal_pull_exact_result",
                Effect::Pure,
                chip_decide_pull_state_matches_exact,
            ),
        ],
    )
}

fn chip_normalize_pull_exact_request(
    _cold: &TerminalColdPolicy,
    request: PullMatchExactRequest,
) -> Result<PullExactFacts, String> {
    Ok(PullExactFacts {
        pull_state: request.pull_state,
        request: request.request,
        target_head_revision: request.target_head_revision,
    })
}

fn chip_decide_pull_state_matches_exact(
    _cold: &TerminalColdPolicy,
    facts: PullExactFacts,
) -> Result<bool, String> {
    let pull = &facts.pull_state;
    let request = &facts.request;
    let norm_known = floor_nonneg_truthy(request.known_revision);
    let norm_local_start = floor_nonneg_truthy(request.local_start_index);
    let norm_local_end = floor_nonneg_truthy(request.local_end_index);
    let norm_req_start = floor_nonneg_truthy(request.request_start_index);
    let norm_req_end = floor_nonneg_truthy(request.request_end_index);
    let head_match = facts
        .target_head_revision
        .map_or(true, |head| pull.target_head_revision == floor_nonneg_truthy(Some(head)));
    let pull_signature = string_or_empty(&pull.repair_signature);
    let request_signature = string_or_empty(&request.repair_signature);
    Ok(logic::all(&[
        pull.request_known_revision == norm_known,
        pull.request_local_start_index == norm_local_start,
        pull.request_local_end_index == norm_local_end,
        pull.target_start_index == norm_req_start,
        pull.target_end_index == norm_req_end,
        pull_signature == request_signature,
        head_match,
    ]))
}

// ---------------------------------------------------------------------------
// 6. Buffer head state
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HeadStateInput {
    #[serde(default)]
    pub revision: Option<f64>,
    #[serde(default)]
    pub latest_end_index: Option<f64>,
    #[serde(default)]
    pub available_start_index: Option<f64>,
    #[serde(default)]
    pub available_end_index: Option<f64>,
    #[serde(default)]
    pub seen_at: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BufferBoundsInput {
    #[serde(default)]
    pub start_index: Option<f64>,
    #[serde(default)]
    pub end_index: Option<f64>,
    #[serde(default)]
    pub revision: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HeadInspectRequest {
    #[serde(default)]
    pub head: Option<HeadStateInput>,
    #[serde(default)]
    pub buffer: BufferBoundsInput,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadInspectOutcome {
    pub available_start_index: Option<f64>,
    pub available_end_index: Option<f64>,
    pub impossible: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct HeadBoundsFacts {
    available_start_index: Option<f64>,
    available_end_index: Option<f64>,
    buffer_start_index: Option<f64>,
}

#[compile_chips(typed)]
pub fn head_inspect_chips(
) -> impl CompositeChip<TerminalColdPolicy, HeadInspectRequest, HeadInspectOutcome> {
    StaticChain::bind_chips(
        "terminal.head.inspect",
        "terminal_head_inspect_request",
        "terminal_head_inspect_result",
        [
            Chip::new(
                "terminal.resolve_head_inspect_bounds",
                "terminal_head_inspect_request",
                "terminal_head_bounds_facts",
                Effect::Pure,
                chip_resolve_head_inspect_bounds,
            ),
            Chip::new(
                "terminal.evaluate_head_impossible_window",
                "terminal_head_bounds_facts",
                "terminal_head_inspect_result",
                Effect::Pure,
                chip_evaluate_head_impossible_window,
            ),
        ],
    )
}

fn read_available_end_candidate(
    source: AvailableEndSource,
    head: &HeadStateInput,
    buffer: &BufferBoundsInput,
) -> Option<f64> {
    let candidates = [
        head.available_end_index.filter(|v| v.is_finite()),
        head.latest_end_index.filter(|v| *v > 0.0),
        buffer.end_index.filter(|v| v.is_finite()),
    ];
    candidates[source as usize]
}

fn chip_resolve_head_inspect_bounds(
    cold: &TerminalColdPolicy,
    request: HeadInspectRequest,
) -> Result<HeadBoundsFacts, String> {
    let available_start_index = request
        .head
        .as_ref()
        .and_then(|head| head.available_start_index)
        .filter(|v| v.is_finite())
        .map(floor_nonneg_raw);
    let available_end_index = request
        .head
        .as_ref()
        .and_then(|head| {
            cold.available_end_sources
                .iter()
                .find_map(|rule| read_available_end_candidate(rule.source, head, &request.buffer))
        })
        .map(floor_nonneg_raw);
    Ok(HeadBoundsFacts {
        available_start_index,
        available_end_index,
        buffer_start_index: request.buffer.start_index,
    })
}

fn chip_evaluate_head_impossible_window(
    _cold: &TerminalColdPolicy,
    facts: HeadBoundsFacts,
) -> Result<HeadInspectOutcome, String> {
    let impossible = facts
        .buffer_start_index
        .zip(facts.available_end_index)
        .is_some_and(|(start, end)| start > end);
    Ok(HeadInspectOutcome {
        available_start_index: facts.available_start_index,
        available_end_index: facts.available_end_index,
        impossible,
    })
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AuthoritativeEndRequest {
    #[serde(default)]
    pub head_available_end_index: Option<f64>,
    #[serde(default)]
    pub head_latest_end_index: Option<f64>,
    #[serde(default)]
    pub daemon_head_revision: Option<f64>,
    #[serde(default)]
    pub daemon_head_end_index: Option<f64>,
    #[serde(default)]
    pub buffer_tail_end_index: Option<f64>,
    #[serde(default)]
    pub buffer_end_index: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct AuthoritativeEndCandidates {
    head_available_end: Option<f64>,
    head_latest_end: Option<f64>,
    daemon_head: Option<f64>,
    buffer_tail_end: Option<f64>,
    buffer_end: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct AuthoritativeEndValue(pub Option<f64>);

impl Serialize for AuthoritativeEndValue {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        self.0.serialize(serializer)
    }
}

#[compile_chips(typed)]
pub fn head_authoritative_end_chips(
) -> impl CompositeChip<TerminalColdPolicy, AuthoritativeEndRequest, AuthoritativeEndValue> {
    StaticChain::bind_chips(
        "terminal.head.authoritative_end",
        "terminal_authoritative_end_request",
        "terminal_authoritative_end_result",
        [
            Chip::new(
                "terminal.prepare_authoritative_end_inputs",
                "terminal_authoritative_end_request",
                "terminal_authoritative_end_facts",
                Effect::Pure,
                chip_prepare_authoritative_end_inputs,
            ),
            Chip::new(
                "terminal.select_authoritative_end",
                "terminal_authoritative_end_facts",
                "terminal_authoritative_end_result",
                Effect::Pure,
                chip_select_authoritative_end,
            ),
        ],
    )
}

fn chip_prepare_authoritative_end_inputs(
    _cold: &TerminalColdPolicy,
    request: AuthoritativeEndRequest,
) -> Result<AuthoritativeEndCandidates, String> {
    let daemon_head_active = logic::any(&[
        request.daemon_head_revision.unwrap_or(0.0) > 0.0,
        request.daemon_head_end_index.unwrap_or(0.0) > 0.0,
    ]);
    Ok(AuthoritativeEndCandidates {
        head_available_end: request
            .head_available_end_index
            .filter(|v| v.is_finite())
            .map(floor_nonneg_raw),
        head_latest_end: request
            .head_latest_end_index
            .filter(|v| *v > 0.0)
            .map(floor_nonneg_raw),
        daemon_head: mux::mux2_lazy(daemon_head_active, (), |_| Some( floor_nonneg_raw(request.daemon_head_end_index.unwrap_or(0.0))), |_| None),
        buffer_tail_end: request
            .buffer_tail_end_index
            .filter(|v| *v > 0.0)
            .map(floor_nonneg_raw),
        buffer_end: request
            .buffer_end_index
            .filter(|v| *v > 0.0)
            .map(floor_nonneg_raw),
    })
}

fn chip_select_authoritative_end(
    cold: &TerminalColdPolicy,
    candidates: AuthoritativeEndCandidates,
) -> Result<AuthoritativeEndValue, String> {
    let ordered = [
        candidates.head_available_end,
        candidates.head_latest_end,
        candidates.daemon_head,
        candidates.buffer_tail_end,
        candidates.buffer_end,
    ];
    let selected = cold
        .authoritative_end_sources
        .iter()
        .find_map(|rule| ordered[rule.source as usize]);
    Ok(AuthoritativeEndValue(selected))
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalWindowRequest {
    #[serde(default)]
    pub start_index: Option<f64>,
    #[serde(default)]
    pub end_index: Option<f64>,
    #[serde(default)]
    pub revision: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct LocalWindowFacts {
    start_index: Option<f64>,
    end_index: Option<f64>,
    revision: Option<f64>,
}

#[compile_chips(typed)]
pub fn head_has_local_window_chips(
) -> impl CompositeChip<TerminalColdPolicy, LocalWindowRequest, bool> {
    StaticChain::bind_chips(
        "terminal.head.has_local_window",
        "terminal_local_window_request",
        "terminal_local_window_result",
        [
            Chip::new(
                "terminal.prepare_local_window_values",
                "terminal_local_window_request",
                "terminal_local_window_facts",
                Effect::Pure,
                chip_prepare_local_window_values,
            ),
            Chip::new(
                "terminal.decide_has_local_window",
                "terminal_local_window_facts",
                "terminal_local_window_result",
                Effect::Pure,
                chip_decide_has_local_window,
            ),
        ],
    )
}

fn chip_prepare_local_window_values(
    _cold: &TerminalColdPolicy,
    request: LocalWindowRequest,
) -> Result<LocalWindowFacts, String> {
    Ok(LocalWindowFacts {
        start_index: request.start_index,
        end_index: request.end_index,
        revision: request.revision,
    })
}

fn chip_decide_has_local_window(
    _cold: &TerminalColdPolicy,
    facts: LocalWindowFacts,
) -> Result<bool, String> {
    let has_window = facts
        .start_index
        .zip(facts.end_index)
        .map_or(false, |(start, end)| {
            logic::all(&[
                floor_nonneg_raw(end) > floor_nonneg_raw(start),
                facts.revision.map_or(false, |revision| floor_nonneg_raw(revision) > 0.0),
            ])
        });
    Ok(has_window)
}

// ---------------------------------------------------------------------------
// 7. Foreground resume
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundResumeRequest {
    #[serde(default)]
    pub now: f64,
    #[serde(default)]
    pub last_resume_at: f64,
    #[serde(default)]
    pub debounce_ms: Option<f64>,
    #[serde(default)]
    pub was_hidden: bool,
    #[serde(default)]
    pub has_sessions: bool,
    #[serde(default)]
    pub has_active_session: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct ForegroundResumeFacts {
    facts: [bool; 4],
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundResumeDecision {
    pub should_resume: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_reason: Option<&'static str>,
}

#[compile_chips(typed)]
pub fn foreground_resume_chips(
) -> impl CompositeChip<TerminalColdPolicy, ForegroundResumeRequest, ForegroundResumeDecision> {
    StaticChain::bind_chips(
        "terminal.foreground.resume",
        "terminal_foreground_resume_request",
        "terminal_foreground_resume_decision",
        [
            Chip::new(
                "terminal.derive_foreground_resume_facts",
                "terminal_foreground_resume_request",
                "terminal_foreground_resume_facts",
                Effect::Pure,
                chip_derive_foreground_resume_facts,
            ),
            Chip::new(
                "terminal.decide_foreground_resume",
                "terminal_foreground_resume_facts",
                "terminal_foreground_resume_decision",
                Effect::Pure,
                chip_decide_foreground_resume,
            ),
        ],
    )
}

fn chip_derive_foreground_resume_facts(
    _cold: &TerminalColdPolicy,
    request: ForegroundResumeRequest,
) -> Result<ForegroundResumeFacts, String> {
    let debounced = request
        .debounce_ms
        .map_or(false, |debounce| request.now - request.last_resume_at < debounce);
    Ok(ForegroundResumeFacts {
        facts: [
            request.has_sessions,
            debounced,
            request.has_active_session,
            request.was_hidden,
        ],
    })
}

fn chip_decide_foreground_resume(
    cold: &TerminalColdPolicy,
    facts: ForegroundResumeFacts,
) -> Result<ForegroundResumeDecision, String> {
    let policy = FlagRowPolicy {
        rules: cold.foreground_resume_rules,
    };
    let outcome = policy.decide(facts.facts)?;
    let should = [false, false, false, false, true][outcome as usize];
    let reasons: [Option<&'static str>; 5] = [
        Some("no-sessions"),
        Some("debounced"),
        Some("no-active-session"),
        Some("not-hidden"),
        None,
    ];
    Ok(ForegroundResumeDecision {
        should_resume: should,
        skip_reason: reasons[outcome as usize],
    })
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundResumeState {
    #[serde(default)]
    pub was_hidden: bool,
    #[serde(default)]
    pub last_resume_at: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundStateRequest {
    #[serde(default)]
    pub prev: Option<ForegroundResumeState>,
    #[serde(default)]
    pub mark: String,
}

#[derive(Debug, Clone, Copy)]
pub struct ForegroundStateFacts {
    prev: Option<ForegroundResumeState>,
    action: ForegroundStateAction,
}

#[compile_chips(typed)]
pub fn foreground_state_chips(
) -> impl CompositeChip<TerminalColdPolicy, ForegroundStateRequest, ForegroundResumeState> {
    StaticChain::bind_chips(
        "terminal.foreground.state",
        "terminal_foreground_state_request",
        "terminal_foreground_state_result",
        [
            Chip::new(
                "terminal.resolve_foreground_state_action",
                "terminal_foreground_state_request",
                "terminal_foreground_state_facts",
                Effect::Pure,
                chip_resolve_foreground_state_action,
            ),
            Chip::new(
                "terminal.apply_foreground_state_action",
                "terminal_foreground_state_facts",
                "terminal_foreground_state_result",
                Effect::Pure,
                chip_apply_foreground_state_action,
            ),
        ],
    )
}

fn chip_resolve_foreground_state_action(
    cold: &TerminalColdPolicy,
    request: ForegroundStateRequest,
) -> Result<ForegroundStateFacts, String> {
    let token = request.mark.as_str();
    let action = lut::lookup_unique(cold.foreground_state_rules, |rule| rule.token == token)
        .map(|rule| rule.action)
        .map_err(str::to_string)?;
    Ok(ForegroundStateFacts {
        prev: request.prev,
        action,
    })
}

fn chip_apply_foreground_state_action(
    _cold: &TerminalColdPolicy,
    facts: ForegroundStateFacts,
) -> Result<ForegroundResumeState, String> {
    let base = facts.prev.unwrap_or(ForegroundResumeState {
        was_hidden: false,
        last_resume_at: 0.0,
    });
    let states = [
        ForegroundResumeState {
            was_hidden: false,
            last_resume_at: 0.0,
        },
        ForegroundResumeState {
            was_hidden: true,
            last_resume_at: base.last_resume_at,
        },
        ForegroundResumeState {
            was_hidden: false,
            last_resume_at: base.last_resume_at,
        },
    ];
    Ok(states[facts.action as usize])
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<TerminalColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_TERMINAL_COLD_POLICY, input)
            .unwrap_or_else(|e| panic!("circuit failed: {e}"))
    }

    #[test]
    fn merge_gap_ranges_merges_overlap_and_preserves_single_passthrough() {
        let merged = eval(
            &gap_merge_ranges_chips(),
            GapRangesRequest {
                ranges: vec![
                    TerminalGapRange { start_index: 10.0, end_index: 15.0 },
                    TerminalGapRange { start_index: 12.0, end_index: 18.0 },
                    TerminalGapRange { start_index: 30.0, end_index: 35.0 },
                ],
            },
        );
        assert_eq!(
            merged,
            vec![
                TerminalGapRange { start_index: 10.0, end_index: 18.0 },
                TerminalGapRange { start_index: 30.0, end_index: 35.0 },
            ]
        );
        let single = eval(
            &gap_merge_ranges_chips(),
            GapRangesRequest {
                ranges: vec![TerminalGapRange { start_index: 7.5, end_index: 9.5 }],
            },
        );
        assert_eq!(single, vec![TerminalGapRange { start_index: 7.5, end_index: 9.5 }]);
    }

    #[test]
    fn tail_refresh_window_selects_visible_window_for_same_end_refresh() {
        let window = eval(
            &request_tail_window_chips(),
            ResolveTailRefreshWindowParams {
                authoritative_head_start_index: 0.0,
                viewport_end_index: 100.0,
                viewport_rows: 24.0,
                cache_lines: 120.0,
                local_has_window: true,
                distance_to_head: 0.0,
                same_end_revision_advanced: true,
                same_end_window_has_local_gaps: false,
                invalid_local_window: false,
                force_same_end_refresh: Some(true),
                same_end_refresh_mode: None,
                request_window_override: None,
            },
        );
        assert_eq!(window, ResolvedWindow { request_start_index: 76.0, request_end_index: 100.0 });
    }

    #[test]
    fn repair_signature_formats_integer_ranges() {
        let signature = eval(
            &pull_repair_signature_chips(),
            RepairSignatureRequest {
                missing_ranges: Some(vec![
                    RepairSignatureInputRange { start_index: Some(10.9), end_index: Some(20.1) },
                ]),
            },
        );
        assert_eq!(signature, "[{\"startIndex\":10,\"endIndex\":20}]");
        let empty = eval(
            &pull_repair_signature_chips(),
            RepairSignatureRequest { missing_ranges: None },
        );
        assert_eq!(empty, "");
    }

    #[test]
    fn foreground_resume_flag_table_orders_skip_reasons() {
        let debounced = eval(
            &foreground_resume_chips(),
            ForegroundResumeRequest {
                now: 500.0,
                last_resume_at: 400.0,
                debounce_ms: Some(800.0),
                was_hidden: true,
                has_sessions: true,
                has_active_session: true,
            },
        );
        assert_eq!(
            debounced,
            ForegroundResumeDecision {
                should_resume: false,
                skip_reason: Some("debounced"),
            }
        );
        let allowed = eval(
            &foreground_resume_chips(),
            ForegroundResumeRequest {
                now: 1000.0,
                last_resume_at: 100.0,
                debounce_ms: Some(800.0),
                was_hidden: true,
                has_sessions: true,
                has_active_session: true,
            },
        );
        assert_eq!(
            allowed,
            ForegroundResumeDecision {
                should_resume: true,
                skip_reason: None,
            }
        );
    }

    #[test]
    fn head_inspect_and_authoritative_end_prefer_head_bounds() {
        let outcome = eval(
            &head_inspect_chips(),
            HeadInspectRequest {
                head: Some(HeadStateInput {
                    revision: Some(10.0),
                    latest_end_index: Some(200.0),
                    available_start_index: Some(4.0),
                    available_end_index: Some(500.0),
                    seen_at: Some(1.0),
                }),
                buffer: BufferBoundsInput {
                    start_index: Some(0.0),
                    end_index: Some(100.0),
                    revision: Some(1.0),
                },
            },
        );
        assert_eq!(
            outcome,
            HeadInspectOutcome {
                available_start_index: Some(4.0),
                available_end_index: Some(500.0),
                impossible: false,
            }
        );
        let authoritative = eval(
            &head_authoritative_end_chips(),
            AuthoritativeEndRequest {
                head_available_end_index: None,
                head_latest_end_index: Some(200.0),
                daemon_head_revision: Some(3.0),
                daemon_head_end_index: Some(250.0),
                buffer_tail_end_index: Some(150.0),
                buffer_end_index: Some(100.0),
            },
        );
        assert_eq!(authoritative.0, Some(200.0));
    }
}