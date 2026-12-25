// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI mirror bounds, visible demand, head epoch and frame rejection circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-mirror-consumer-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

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

zterm_chips_typed!(
    pub cli_mirror_effective_bounds_chips,
    CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorEffectiveBoundsRequest, String, >,
    StaticChain::bind_chips(
        "cli_mirror.effective_bounds",
        "mirror_bounds_authority_facts",
        "mirror_bounds_source",
        [
            Chip::new(
                "classify_mirror_bounds_authority",
                "mirror_bounds_authority_facts",
                "classified_mirror_bounds_facts",
                Effect::Pure,
                classify_effective_bounds,
            ),
            Chip::new(
                "decide_mirror_bounds_source",
                "classified_mirror_bounds_facts",
                "mirror_bounds_source",
                Effect::Pure,
                decide_effective_bounds,
            ),
        ],
    )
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

zterm_chips_typed!(
    pub cli_mirror_visible_request_chips,
    CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorVisibleRequestRequest, String, >,
    StaticChain::bind_chips(
        "cli_mirror.visible_request_route",
        "mirror_visible_demand_facts",
        "mirror_visible_request_route",
        [
            Chip::new(
                "classify_mirror_visible_demand_facts",
                "mirror_visible_demand_facts",
                "classified_mirror_visible_facts",
                Effect::Pure,
                classify_visible_request,
            ),
            Chip::new(
                "decide_mirror_visible_request_route",
                "classified_mirror_visible_facts",
                "mirror_visible_request_route",
                Effect::Pure,
                decide_visible_request,
            ),
        ],
    )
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

zterm_chips_typed!(
    pub cli_mirror_head_epoch_chips,
    CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorHeadEpochRequest, CliMirrorHeadEpochOutput, >,
    StaticChain::bind_chips(
        "cli_mirror.head_epoch_transition",
        "mirror_head_revision_facts",
        "mirror_head_epoch_transition",
        [
            Chip::new(
                "classify_mirror_head_epoch_boundary",
                "mirror_head_revision_facts",
                "classified_mirror_head_epoch_facts",
                Effect::Pure,
                classify_head_epoch,
            ),
            Chip::new(
                "decide_mirror_head_epoch_transition",
                "classified_mirror_head_epoch_facts",
                "mirror_head_epoch_transition",
                Effect::Pure,
                decide_head_epoch,
            ),
        ],
    )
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

zterm_chips_typed!(
    pub cli_mirror_frame_rejection_chips,
    CompositeChip< CliMirrorConsumerColdPolicy, CliMirrorFrameRejectionRequest, CliMirrorFrameRejectionOutput, >,
    StaticChain::bind_chips(
        "cli_mirror.frame_rejection",
        "mirror_frame_rejection_facts",
        "mirror_frame_rejection_plan",
        [
            Chip::new(
                "classify_mirror_frame_rejection_facts",
                "mirror_frame_rejection_facts",
                "classified_mirror_frame_rejection_facts",
                Effect::Pure,
                classify_frame_rejection,
            ),
            Chip::new(
                "decide_mirror_frame_rejection_plan",
                "classified_mirror_frame_rejection_facts",
                "mirror_frame_rejection_plan",
                Effect::Pure,
                decide_frame_rejection,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn bounds_rows() -> Vec<CliMirrorEffectiveBoundsRow> {
        vec![
            CliMirrorEffectiveBoundsRow { has_head: true, head_not_behind_current_body: Some(true), body_matches_session_epoch: None, source: "use-head-bounds".into() },
            CliMirrorEffectiveBoundsRow { has_head: true, head_not_behind_current_body: Some(false), body_matches_session_epoch: None, source: "use-current-body-bounds".into() },
            CliMirrorEffectiveBoundsRow { has_head: false, head_not_behind_current_body: None, body_matches_session_epoch: Some(true), source: "use-current-body-bounds".into() },
            CliMirrorEffectiveBoundsRow { has_head: false, head_not_behind_current_body: None, body_matches_session_epoch: Some(false), source: "no-bounds-available".into() },
        ]
    }

    #[test]
    fn decides_effective_bounds_matrix() {
        let run = |has_head: bool, head_revision: i64, body_matches: bool, body_revision: i64| {
            cli_mirror_effective_bounds_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorEffectiveBoundsRequest {
                        table: bounds_rows(),
                        input: CliMirrorEffectiveBoundsHotInput {
                            has_head,
                            head_revision,
                            body_matches_session_epoch: body_matches,
                            body_revision,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, 20, true, 15), "use-head-bounds");
        assert_eq!(run(true, 12, true, 15), "use-current-body-bounds");
        assert_eq!(run(true, 12, false, 15), "use-head-bounds");
        assert_eq!(run(false, 0, true, 15), "use-current-body-bounds");
        assert_eq!(run(false, 0, false, 15), "no-bounds-available");
    }

    fn visible_rows() -> Vec<CliMirrorVisibleRequestRow> {
        vec![
            CliMirrorVisibleRequestRow { has_visible_demand: false, has_head: None, needs_tail_refresh: None, route: "noop-no-demand".into() },
            CliMirrorVisibleRequestRow { has_visible_demand: true, has_head: Some(false), needs_tail_refresh: None, route: "request-debounced-head".into() },
            CliMirrorVisibleRequestRow { has_visible_demand: true, has_head: Some(true), needs_tail_refresh: Some(true), route: "request-tail-refresh".into() },
            CliMirrorVisibleRequestRow { has_visible_demand: true, has_head: Some(true), needs_tail_refresh: Some(false), route: "request-reading-gap-repair".into() },
        ]
    }

    #[test]
    fn decides_visible_route_matrix() {
        let run = |demand: bool, has_head: bool, body_matches: bool, pull_tail: bool| {
            cli_mirror_visible_request_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorVisibleRequestRequest {
                        table: visible_rows(),
                        input: CliMirrorVisibleRequestHotInput {
                            has_visible_demand: demand,
                            has_head,
                            body_matches_session_epoch: body_matches,
                            should_pull_follow_tail: pull_tail,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(false, true, true, false), "noop-no-demand");
        assert_eq!(run(true, false, true, false), "request-debounced-head");
        assert_eq!(run(true, true, true, true), "request-tail-refresh");
        assert_eq!(run(true, true, false, false), "request-tail-refresh");
        assert_eq!(run(true, true, true, false), "request-reading-gap-repair");
    }

    fn epoch_rows() -> Vec<CliMirrorHeadEpochRow> {
        vec![
            CliMirrorHeadEpochRow { starts_new_epoch: true, has_positive_ceiling: Some(true), clears_rejected_ceiling: None, action: "reset-epoch-with-ceiling".into() },
            CliMirrorHeadEpochRow { starts_new_epoch: true, has_positive_ceiling: Some(false), clears_rejected_ceiling: None, action: "reset-epoch-without-ceiling".into() },
            CliMirrorHeadEpochRow { starts_new_epoch: false, has_positive_ceiling: None, clears_rejected_ceiling: Some(true), action: "advance-head-and-clear-ceiling".into() },
            CliMirrorHeadEpochRow { starts_new_epoch: false, has_positive_ceiling: None, clears_rejected_ceiling: Some(false), action: "advance-head-keep-epoch".into() },
        ]
    }

    #[test]
    fn decides_head_epoch_matrix() {
        let run = |next_rev: i64, boundary: i64, max_known: i64, ceiling: Option<i64>| {
            cli_mirror_head_epoch_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorHeadEpochRequest {
                        table: epoch_rows(),
                        input: CliMirrorHeadEpochHotInput {
                            next_head_revision: next_rev,
                            reset_boundary_revision: boundary,
                            max_known_revision: max_known,
                            rejected_epoch_revision_ceiling: ceiling,
                        },
                    },
                )
                .unwrap()
        };
        let reset = run(3, 40, 42, None);
        assert_eq!(reset.action, "reset-epoch-with-ceiling");
        assert_eq!(reset.starts_new_epoch, true);
        assert_eq!(reset.next_rejected_ceiling, Some(42));
        let reset_no_ceiling = run(3, 40, 0, None);
        assert_eq!(reset_no_ceiling.action, "reset-epoch-without-ceiling");
        assert_eq!(reset_no_ceiling.next_rejected_ceiling, None);
        let advance_clear = run(50, 40, 42, Some(45));
        assert_eq!(advance_clear.action, "advance-head-and-clear-ceiling");
        assert_eq!(advance_clear.next_rejected_ceiling, None);
        let advance_keep = run(50, 40, 42, Some(60));
        assert_eq!(advance_keep.action, "advance-head-keep-epoch");
        assert_eq!(advance_keep.next_rejected_ceiling, None);
    }

    fn rejection_rows() -> Vec<CliMirrorFrameRejectionRow> {
        vec![
            CliMirrorFrameRejectionRow { is_stale_frame: true, is_older_than_recorded_error: None, has_repair_range: None, already_dispatched_for_target: None, disposition: "keep-pending-only".into(), repair_status: None },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(true), has_repair_range: None, already_dispatched_for_target: None, disposition: "keep-pending-only".into(), repair_status: None },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(false), has_repair_range: Some(false), already_dispatched_for_target: None, disposition: "record-error-unavailable".into(), repair_status: Some("unavailable".into()) },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(false), has_repair_range: Some(true), already_dispatched_for_target: Some(true), disposition: "record-error-already-dispatched".into(), repair_status: Some("dispatched".into()) },
            CliMirrorFrameRejectionRow { is_stale_frame: false, is_older_than_recorded_error: Some(false), has_repair_range: Some(true), already_dispatched_for_target: Some(false), disposition: "record-error-and-dispatch-repair".into(), repair_status: Some("pending".into()) },
        ]
    }

    #[test]
    fn decides_frame_rejection_matrix() {
        let run = |error: &str, current_error: Option<i64>, repair_rev: Option<i64>, head: Option<i64>, has_range: bool, dispatched: Vec<i64>| {
            cli_mirror_frame_rejection_chips()
                .run(
                    &DEFAULT_CLI_MIRROR_CONSUMER_COLD_POLICY,
                    CliMirrorFrameRejectionRequest {
                        table: rejection_rows(),
                        input: CliMirrorFrameRejectionHotInput {
                            rejection_error: error.into(),
                            current_error_revision: current_error,
                            rejection_repair_revision: repair_rev,
                            head_revision: head,
                            has_repair_range: has_range,
                            dispatched_revisions: dispatched,
                        },
                    },
                )
                .unwrap()
        };
        let stale = run("stale-frame", None, Some(25), Some(25), true, vec![]);
        assert_eq!(stale.disposition, "keep-pending-only");
        assert_eq!(stale.target_revision, Some(25));
        assert_eq!(stale.repair_status, None);
        let older = run("non-contiguous-frame", Some(30), Some(25), Some(25), true, vec![]);
        assert_eq!(older.disposition, "keep-pending-only");
        let unavailable = run("non-contiguous-frame", None, Some(25), Some(25), false, vec![]);
        assert_eq!(unavailable.disposition, "record-error-unavailable");
        assert_eq!(unavailable.repair_status.as_deref(), Some("unavailable"));
        let dispatched = run("non-contiguous-frame", None, Some(25), Some(25), true, vec![25]);
        assert_eq!(dispatched.disposition, "record-error-already-dispatched");
        assert_eq!(dispatched.repair_status.as_deref(), Some("dispatched"));
        let pending = run("non-contiguous-frame", None, Some(25), Some(25), true, vec![21, 23]);
        assert_eq!(pending.disposition, "record-error-and-dispatch-repair");
        assert_eq!(pending.target_revision, Some(25));
        assert_eq!(pending.repair_status.as_deref(), Some("pending"));
        let head_fallback = run("non-contiguous-frame", None, None, Some(7), true, vec![]);
        assert_eq!(head_fallback.target_revision, Some(7));
    }
}
