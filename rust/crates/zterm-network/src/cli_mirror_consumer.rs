// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI mirror bounds, visible demand, head epoch and frame rejection circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-mirror-consumer-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliMirrorConsumerColdPolicy;

pub const DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY: CliMirrorConsumerColdPolicy =
    CliMirrorConsumerColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI mirror effective bounds
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorEffectiveBoundsRow {
    pub has_head: bool,
    #[serde(default)]
    pub head_not_behind_current_body: Option<bool>,
    #[serde(default)]
    pub body_matches_session_epoch: Option<bool>,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorEffectiveBoundsHotInput {
    pub has_head: bool,
    pub head_revision: i64,
    pub body_matches_session_epoch: bool,
    pub body_revision: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorEffectiveBoundsRequest {
    #[serde(default)]
    pub table: Vec<CliMirrorEffectiveBoundsRow>,
    #[serde(default)]
    pub input: CliMirrorEffectiveBoundsHotInput,
}

#[derive(Debug, Clone)]
struct EffectiveBoundsFacts {
    table: Vec<CliMirrorEffectiveBoundsRow>,
    has_head: bool,
    head_not_behind_current_body: bool,
    body_matches_session_epoch: bool,
}

fn classify_effective_bounds(
    _: &CliMirrorConsumerColdPolicy,
    request: CliMirrorEffectiveBoundsRequest,
) -> Result<EffectiveBoundsFacts, String> {
    let input = request.input;
    let head_not_behind_current_body = input.has_head
        && (!input.body_matches_session_epoch || input.head_revision >= input.body_revision);
    Ok(EffectiveBoundsFacts {
        table: request.table,
        has_head: input.has_head,
        head_not_behind_current_body,
        body_matches_session_epoch: input.body_matches_session_epoch,
    })
}

fn decide_effective_bounds(
    _: &CliMirrorConsumerColdPolicy,
    facts: EffectiveBoundsFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_head == facts.has_head
                && lut::cell_eq(
                    row.head_not_behind_current_body,
                    facts.head_not_behind_current_body,
                )
                && lut::cell_eq(
                    row.body_matches_session_epoch,
                    facts.body_matches_session_epoch,
                )
        },
        |row| row.source.clone(),
    )
}

zterm_chips_chain!(
    pub cli_mirror_effective_bounds_chips, CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorEffectiveBoundsRequest, String, >,
    chain "cli_mirror.effective_bounds", "mirror_bounds_authority_facts", "mirror_bounds_source",
    stages [
        ("classify_mirror_bounds_authority", "mirror_bounds_authority_facts", "classified_mirror_bounds_facts", classify_effective_bounds),
        ("decide_mirror_bounds_source", "classified_mirror_bounds_facts", "mirror_bounds_source", decide_effective_bounds),
    ],
);

// ---------------------------------------------------------------------------
// 2. CLI mirror visible request route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorVisibleRequestRow {
    pub has_visible_demand: bool,
    #[serde(default)]
    pub has_head: Option<bool>,
    #[serde(default)]
    pub needs_tail_refresh: Option<bool>,
    pub route: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorVisibleRequestHotInput {
    pub has_visible_demand: bool,
    pub has_head: bool,
    pub body_matches_session_epoch: bool,
    pub should_pull_follow_tail: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorVisibleRequestRequest {
    #[serde(default)]
    pub table: Vec<CliMirrorVisibleRequestRow>,
    #[serde(default)]
    pub input: CliMirrorVisibleRequestHotInput,
}

#[derive(Debug, Clone)]
struct VisibleRequestFacts {
    table: Vec<CliMirrorVisibleRequestRow>,
    has_visible_demand: bool,
    has_head: bool,
    needs_tail_refresh: bool,
}

fn classify_visible_request(
    _: &CliMirrorConsumerColdPolicy,
    request: CliMirrorVisibleRequestRequest,
) -> Result<VisibleRequestFacts, String> {
    let input = request.input;
    Ok(VisibleRequestFacts {
        table: request.table,
        has_visible_demand: input.has_visible_demand,
        has_head: input.has_head,
        needs_tail_refresh: !input.body_matches_session_epoch || input.should_pull_follow_tail,
    })
}

fn decide_visible_request(
    _: &CliMirrorConsumerColdPolicy,
    facts: VisibleRequestFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_visible_demand == facts.has_visible_demand
                && lut::cell_eq(row.has_head, facts.has_head)
                && lut::cell_eq(row.needs_tail_refresh, facts.needs_tail_refresh)
        },
        |row| row.route.clone(),
    )
}

zterm_chips_chain!(
    pub cli_mirror_visible_request_chips, CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorVisibleRequestRequest, String, >,
    chain "cli_mirror.visible_request_route", "mirror_visible_demand_facts", "mirror_visible_request_route",
    stages [
        ("classify_mirror_visible_demand_facts", "mirror_visible_demand_facts", "classified_mirror_visible_facts", classify_visible_request),
        ("decide_mirror_visible_request_route", "classified_mirror_visible_facts", "mirror_visible_request_route", decide_visible_request),
    ],
);

// ---------------------------------------------------------------------------
// 3. CLI mirror head epoch transition
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorHeadEpochRow {
    pub starts_new_epoch: bool,
    #[serde(default)]
    pub has_positive_ceiling: Option<bool>,
    #[serde(default)]
    pub clears_rejected_ceiling: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorHeadEpochHotInput {
    pub next_head_revision: i64,
    pub reset_boundary_revision: i64,
    pub max_known_revision: i64,
    #[serde(default)]
    pub rejected_epoch_revision_ceiling: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorHeadEpochRequest {
    #[serde(default)]
    pub table: Vec<CliMirrorHeadEpochRow>,
    #[serde(default)]
    pub input: CliMirrorHeadEpochHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorHeadEpochOutput {
    pub action: String,
    pub starts_new_epoch: bool,
    #[serde(default)]
    pub next_rejected_ceiling: Option<i64>,
}

#[derive(Debug, Clone)]
struct HeadEpochFacts {
    table: Vec<CliMirrorHeadEpochRow>,
    starts_new_epoch: bool,
    has_positive_ceiling: bool,
    clears_rejected_ceiling: bool,
    computed_ceiling: Option<i64>,
}

fn classify_head_epoch(
    _: &CliMirrorConsumerColdPolicy,
    request: CliMirrorHeadEpochRequest,
) -> Result<HeadEpochFacts, String> {
    let input = request.input;
    let starts_new_epoch = input.next_head_revision < input.reset_boundary_revision;
    let has_positive_ceiling = input.max_known_revision > 0;
    let clears_rejected_ceiling = input
        .rejected_epoch_revision_ceiling
        .map(|ceiling| input.next_head_revision > ceiling)
        .unwrap_or(false);
    Ok(HeadEpochFacts {
        table: request.table,
        starts_new_epoch,
        has_positive_ceiling,
        clears_rejected_ceiling,
        computed_ceiling: has_positive_ceiling.then_some(input.max_known_revision),
    })
}

fn decide_head_epoch(
    _: &CliMirrorConsumerColdPolicy,
    facts: HeadEpochFacts,
) -> Result<CliMirrorHeadEpochOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.starts_new_epoch == facts.starts_new_epoch
                && lut::cell_eq(row.has_positive_ceiling, facts.has_positive_ceiling)
                && lut::cell_eq(row.clears_rejected_ceiling, facts.clears_rejected_ceiling)
        },
        |row| CliMirrorHeadEpochOutput {
            action: row.action.clone(),
            starts_new_epoch: facts.starts_new_epoch,
            next_rejected_ceiling: (row.action == "reset-epoch-with-ceiling")
                .then_some(facts.computed_ceiling)
                .flatten(),
        },
    )
}

zterm_chips_chain!(
    pub cli_mirror_head_epoch_chips, CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorHeadEpochRequest, CliMirrorHeadEpochOutput, >,
    chain "cli_mirror.head_epoch_transition", "mirror_head_revision_facts", "mirror_head_epoch_transition",
    stages [
        ("classify_mirror_head_epoch_boundary", "mirror_head_revision_facts", "classified_mirror_head_epoch_facts", classify_head_epoch),
        ("decide_mirror_head_epoch_transition", "classified_mirror_head_epoch_facts", "mirror_head_epoch_transition", decide_head_epoch),
    ],
);

// ---------------------------------------------------------------------------
// 4. CLI mirror frame rejection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorFrameRejectionRow {
    pub is_stale_frame: bool,
    #[serde(default)]
    pub is_older_than_recorded_error: Option<bool>,
    #[serde(default)]
    pub has_repair_range: Option<bool>,
    #[serde(default)]
    pub already_dispatched_for_target: Option<bool>,
    pub disposition: String,
    #[serde(default)]
    pub repair_status: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorFrameRejectionHotInput {
    pub rejection_error: String,
    #[serde(default)]
    pub current_error_revision: Option<i64>,
    #[serde(default)]
    pub rejection_repair_revision: Option<i64>,
    #[serde(default)]
    pub head_revision: Option<i64>,
    pub has_repair_range: bool,
    #[serde(default)]
    pub dispatched_revisions: Vec<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorFrameRejectionRequest {
    #[serde(default)]
    pub table: Vec<CliMirrorFrameRejectionRow>,
    #[serde(default)]
    pub input: CliMirrorFrameRejectionHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliMirrorFrameRejectionOutput {
    pub disposition: String,
    #[serde(default)]
    pub target_revision: Option<i64>,
    #[serde(default)]
    pub repair_status: Option<String>,
}

#[derive(Debug, Clone)]
struct FrameRejectionFacts {
    table: Vec<CliMirrorFrameRejectionRow>,
    is_stale_frame: bool,
    is_older_than_recorded_error: bool,
    target_revision: Option<i64>,
    has_repair_range: bool,
    already_dispatched_for_target: bool,
}

fn classify_frame_rejection(
    _: &CliMirrorConsumerColdPolicy,
    request: CliMirrorFrameRejectionRequest,
) -> Result<FrameRejectionFacts, String> {
    let input = request.input;
    let target_revision = input
        .rejection_repair_revision
        .or(input.head_revision.filter(|revision| *revision > 0));
    let is_older_than_recorded_error = input.current_error_revision.is_some()
        && input.rejection_repair_revision.is_some()
        && input.rejection_repair_revision < input.current_error_revision;
    let already_dispatched_for_target = target_revision
        .map(|target| input.dispatched_revisions.contains(&target))
        .unwrap_or(false);
    Ok(FrameRejectionFacts {
        table: request.table,
        is_stale_frame: input.rejection_error == "stale-frame",
        is_older_than_recorded_error,
        target_revision,
        has_repair_range: input.has_repair_range,
        already_dispatched_for_target,
    })
}

fn decide_frame_rejection(
    _: &CliMirrorConsumerColdPolicy,
    facts: FrameRejectionFacts,
) -> Result<CliMirrorFrameRejectionOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_stale_frame == facts.is_stale_frame
                && lut::cell_eq(
                    row.is_older_than_recorded_error,
                    facts.is_older_than_recorded_error,
                )
                && lut::cell_eq(row.has_repair_range, facts.has_repair_range)
                && lut::cell_eq(
                    row.already_dispatched_for_target,
                    facts.already_dispatched_for_target,
                )
        },
        |row| CliMirrorFrameRejectionOutput {
            disposition: row.disposition.clone(),
            target_revision: facts.target_revision,
            repair_status: row.repair_status.clone(),
        },
    )
}

zterm_chips_chain!(
    pub cli_mirror_frame_rejection_chips, CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorFrameRejectionRequest, CliMirrorFrameRejectionOutput, >,
    chain "cli_mirror.frame_rejection", "mirror_frame_rejection_facts", "mirror_frame_rejection_plan",
    stages [
        ("classify_mirror_frame_rejection_facts", "mirror_frame_rejection_facts", "classified_mirror_frame_rejection_facts", classify_frame_rejection),
        ("decide_mirror_frame_rejection_plan", "classified_mirror_frame_rejection_facts", "mirror_frame_rejection_plan", decide_frame_rejection),
    ],
);

#[cfg(test)]
#[path = "cli_mirror_consumer_tests_test.rs"]
mod tests;
