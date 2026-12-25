// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI slot server/session match, preview verification and CAS outcome circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-slots-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{lut, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliSlotsColdPolicy;

pub const DEFAULT_CLI_SLOTS_COLD_POLICY: CliSlotsColdPolicy = CliSlotsColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

fn prefix_bucket(count: i64) -> String {
    (count == 1)
        .then_some("unique")
        .or((count > 1).then_some("multiple"))
        .unwrap_or("none")
        .to_string()
}

// ---------------------------------------------------------------------------
// 1. CLI slot server match
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotServerMatchRow {
    pub has_exact_id_match: bool,
    #[serde(default)]
    pub has_exact_name_match: Option<bool>,
    #[serde(default)]
    pub prefix_match_bucket: Option<String>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotServerMatchHotInput {
    pub exact_id_index: i64,
    pub exact_name_index: i64,
    pub prefix_match_count: i64,
    pub first_prefix_index: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotServerMatchRequest {
    #[serde(default)]
    pub table: Vec<CliSlotServerMatchRow>,
    #[serde(default)]
    pub input: CliSlotServerMatchHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotServerMatchOutput {
    pub action: String,
    pub selected_index: i64,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct SlotServerFacts {
    table: Vec<CliSlotServerMatchRow>,
    exact_id_index: i64,
    exact_name_index: i64,
    first_prefix_index: i64,
    has_exact_id_match: bool,
    has_exact_name_match: bool,
    prefix_match_bucket: String,
}

fn classify_slot_server(
    _: &CliSlotsColdPolicy,
    request: CliSlotServerMatchRequest,
) -> Result<SlotServerFacts, String> {
    let input = request.input;
    Ok(SlotServerFacts {
        table: request.table,
        exact_id_index: input.exact_id_index,
        exact_name_index: input.exact_name_index,
        first_prefix_index: input.first_prefix_index,
        has_exact_id_match: input.exact_id_index >= 0,
        has_exact_name_match: input.exact_name_index >= 0,
        prefix_match_bucket: prefix_bucket(input.prefix_match_count),
    })
}

fn decide_slot_server(
    _: &CliSlotsColdPolicy,
    facts: SlotServerFacts,
) -> Result<CliSlotServerMatchOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_exact_id_match == facts.has_exact_id_match
                && lut::cell_eq(row.has_exact_name_match, facts.has_exact_name_match)
                && lut::cell_eq(row.prefix_match_bucket.as_deref(), facts.prefix_match_bucket.as_str())
        },
        |row| {
            let selected_index = mux::priority_mux(
                [
                    (row.action == "select-exact-id", facts.exact_id_index),
                    (row.action == "select-exact-name", facts.exact_name_index),
                    (row.action == "select-unique-prefix", facts.first_prefix_index),
                ],
                -1,
            );
            CliSlotServerMatchOutput {
                action: row.action.clone(),
                selected_index,
                error_code: row.error_code.clone(),
            }
        },
    )
}

zterm_chips_typed!(
    pub cli_slots_server_match_chips,
    CompositeChip< CliSlotsColdPolicy, CliSlotServerMatchRequest, CliSlotServerMatchOutput, >,
    StaticChain::bind_chips(
        "cli_slots.server_match",
        "slot_server_match_facts",
        "slot_server_match_plan",
        [
            Chip::new(
                "classify_slot_server_match_facts",
                "slot_server_match_facts",
                "classified_slot_server_match_facts",
                Effect::Pure,
                classify_slot_server,
            ),
            Chip::new(
                "decide_slot_server_match_action",
                "classified_slot_server_match_facts",
                "slot_server_match_plan",
                Effect::Pure,
                decide_slot_server,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI slot session match
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSessionMatchRow {
    pub catalog_empty_blocked: bool,
    #[serde(default)]
    pub has_session_query: Option<bool>,
    #[serde(default)]
    pub query_match_bucket: Option<String>,
    #[serde(default)]
    pub can_auto_pick_single_device_session: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSessionMatchHotInput {
    pub enforce_non_empty_catalog: bool,
    pub available_session_count: i64,
    pub has_session_query: bool,
    pub query_match_count: i64,
    pub first_matched_index: i64,
    pub has_device_flag: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSessionMatchRequest {
    #[serde(default)]
    pub table: Vec<CliSlotSessionMatchRow>,
    #[serde(default)]
    pub input: CliSlotSessionMatchHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSessionMatchOutput {
    pub action: String,
    pub selected_index: i64,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct SlotSessionFacts {
    table: Vec<CliSlotSessionMatchRow>,
    catalog_empty_blocked: bool,
    has_session_query: bool,
    query_match_bucket: String,
    can_auto_pick_single_device_session: bool,
    first_matched_index: i64,
}

fn classify_slot_session(
    _: &CliSlotsColdPolicy,
    request: CliSlotSessionMatchRequest,
) -> Result<SlotSessionFacts, String> {
    let input = request.input;
    Ok(SlotSessionFacts {
        table: request.table,
        catalog_empty_blocked: input.enforce_non_empty_catalog && input.available_session_count == 0,
        has_session_query: input.has_session_query,
        query_match_bucket: prefix_bucket(input.query_match_count),
        can_auto_pick_single_device_session: !input.has_session_query
            && input.has_device_flag
            && input.available_session_count == 1,
        first_matched_index: input.first_matched_index,
    })
}

fn decide_slot_session(
    _: &CliSlotsColdPolicy,
    facts: SlotSessionFacts,
) -> Result<CliSlotSessionMatchOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.catalog_empty_blocked == facts.catalog_empty_blocked
                && lut::cell_eq(row.has_session_query, facts.has_session_query)
                && lut::cell_eq(row.query_match_bucket.as_deref(), facts.query_match_bucket.as_str())
                && lut::cell_eq(
                    row.can_auto_pick_single_device_session,
                    facts.can_auto_pick_single_device_session,
                )
        },
        |row| {
            let selected_index = mux::priority_mux(
                [
                    (row.action == "select-query-match", facts.first_matched_index),
                    (row.action == "auto-select-first-session", 0),
                ],
                -1,
            );
            CliSlotSessionMatchOutput {
                action: row.action.clone(),
                selected_index,
                error_code: row.error_code.clone(),
            }
        },
    )
}

zterm_chips_typed!(
    pub cli_slots_session_match_chips,
    CompositeChip< CliSlotsColdPolicy, CliSlotSessionMatchRequest, CliSlotSessionMatchOutput, >,
    StaticChain::bind_chips(
        "cli_slots.session_match",
        "slot_session_match_facts",
        "slot_session_match_plan",
        [
            Chip::new(
                "classify_slot_session_match_facts",
                "slot_session_match_facts",
                "classified_slot_session_match_facts",
                Effect::Pure,
                classify_slot_session,
            ),
            Chip::new(
                "decide_slot_session_match_action",
                "classified_slot_session_match_facts",
                "slot_session_match_plan",
                Effect::Pure,
                decide_slot_session,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI slot preview verification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotPreviewVerifyRow {
    pub is_failed_status: bool,
    #[serde(default)]
    pub is_session_not_found_failure: Option<bool>,
    #[serde(default)]
    pub snapshot_identity_matches: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub default_error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotPreviewVerifyHotInput {
    pub preview_status: String,
    #[serde(default)]
    pub failure_code: Option<String>,
    #[serde(default)]
    pub preview_backend: Option<String>,
    pub expected_backend: String,
    #[serde(default)]
    pub preview_stable_id: Option<String>,
    pub expected_stable_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotPreviewVerifyRequest {
    #[serde(default)]
    pub table: Vec<CliSlotPreviewVerifyRow>,
    #[serde(default)]
    pub input: CliSlotPreviewVerifyHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotPreviewVerifyOutput {
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct SlotPreviewFacts {
    table: Vec<CliSlotPreviewVerifyRow>,
    is_failed_status: bool,
    is_session_not_found_failure: bool,
    snapshot_identity_matches: bool,
    failure_code: Option<String>,
}

fn classify_slot_preview(
    _: &CliSlotsColdPolicy,
    request: CliSlotPreviewVerifyRequest,
) -> Result<SlotPreviewFacts, String> {
    let input = request.input;
    let is_available = input.preview_status == "available";
    let snapshot_identity_matches = !is_available
        || (input.preview_backend.as_deref() == Some(input.expected_backend.as_str())
            && input.preview_stable_id.as_deref() == Some(input.expected_stable_id.as_str()));
    Ok(SlotPreviewFacts {
        table: request.table,
        is_failed_status: input.preview_status == "failed",
        is_session_not_found_failure: input.failure_code.as_deref() == Some("session_not_found"),
        snapshot_identity_matches,
        failure_code: input.failure_code,
    })
}

fn decide_slot_preview(
    _: &CliSlotsColdPolicy,
    facts: SlotPreviewFacts,
) -> Result<CliSlotPreviewVerifyOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_failed_status == facts.is_failed_status
                && lut::cell_eq(row.is_session_not_found_failure, facts.is_session_not_found_failure)
                && lut::cell_eq(row.snapshot_identity_matches, facts.snapshot_identity_matches)
        },
        |row| {
            let has_failure_code = facts.failure_code.as_deref().is_some_and(|code| !code.is_empty());
            let error_code = mux::mux2_lazy((row.action == "fail-preview-identity-changed" && has_failure_code), (), |_| Some( facts.failure_code.clone()), |_| None)
                .flatten()
                .or(row.default_error_code.clone());
            CliSlotPreviewVerifyOutput {
                action: row.action.clone(),
                error_code,
            }
        },
    )
}

zterm_chips_typed!(
    pub cli_slots_preview_verify_chips,
    CompositeChip< CliSlotsColdPolicy, CliSlotPreviewVerifyRequest, CliSlotPreviewVerifyOutput, >,
    StaticChain::bind_chips(
        "cli_slots.preview_verification",
        "slot_preview_verify_facts",
        "slot_preview_verify_plan",
        [
            Chip::new(
                "classify_slot_preview_verify_facts",
                "slot_preview_verify_facts",
                "classified_slot_preview_verify_facts",
                Effect::Pure,
                classify_slot_preview,
            ),
            Chip::new(
                "decide_slot_preview_verification",
                "classified_slot_preview_verify_facts",
                "slot_preview_verify_plan",
                Effect::Pure,
                decide_slot_preview,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI slot CAS mutation outcome
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotMutationOutcomeRow {
    pub outcome_kind: String,
    pub action: String,
    pub stage: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotMutationOutcomeHotInput {
    pub store_result_kind: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotMutationOutcomeRequest {
    #[serde(default)]
    pub table: Vec<CliSlotMutationOutcomeRow>,
    #[serde(default)]
    pub input: CliSlotMutationOutcomeHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotMutationOutcomeOutput {
    pub action: String,
    pub stage: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct SlotMutationFacts {
    table: Vec<CliSlotMutationOutcomeRow>,
    outcome_kind: String,
}

fn classify_slot_mutation(
    _: &CliSlotsColdPolicy,
    request: CliSlotMutationOutcomeRequest,
) -> Result<SlotMutationFacts, String> {
    let outcome_kind = (request.input.store_result_kind == "slot_missing")
        .then_some("slot_missing")
        .or((request.input.store_result_kind == "slot_changed").then_some("slot_changed"))
        .unwrap_or("committed")
        .to_string();
    Ok(SlotMutationFacts {
        table: request.table,
        outcome_kind,
    })
}

fn decide_slot_mutation(
    _: &CliSlotsColdPolicy,
    facts: SlotMutationFacts,
) -> Result<CliSlotMutationOutcomeOutput, String> {
    decide_unique(
        &facts.table,
        |row| row.outcome_kind == facts.outcome_kind,
        |row| CliSlotMutationOutcomeOutput {
            action: row.action.clone(),
            stage: row.stage.clone(),
            error_code: row.error_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_slots_mutation_outcome_chips,
    CompositeChip< CliSlotsColdPolicy, CliSlotMutationOutcomeRequest, CliSlotMutationOutcomeOutput, >,
    StaticChain::bind_chips(
        "cli_slots.mutation_outcome",
        "slot_mutation_outcome_facts",
        "slot_mutation_outcome_plan",
        [
            Chip::new(
                "classify_slot_mutation_outcome_facts",
                "slot_mutation_outcome_facts",
                "classified_slot_mutation_outcome_facts",
                Effect::Pure,
                classify_slot_mutation,
            ),
            Chip::new(
                "decide_slot_mutation_outcome",
                "classified_slot_mutation_outcome_facts",
                "slot_mutation_outcome_plan",
                Effect::Pure,
                decide_slot_mutation,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn server_rows() -> Vec<CliSlotServerMatchRow> {
        vec![
            CliSlotServerMatchRow { has_exact_id_match: true, has_exact_name_match: None, prefix_match_bucket: None, action: "select-exact-id".into(), error_code: None },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(true), prefix_match_bucket: None, action: "select-exact-name".into(), error_code: None },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(false), prefix_match_bucket: Some("unique".into()), action: "select-unique-prefix".into(), error_code: None },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(false), prefix_match_bucket: Some("multiple".into()), action: "reject-server-ambiguous".into(), error_code: Some("server_ambiguous".into()) },
            CliSlotServerMatchRow { has_exact_id_match: false, has_exact_name_match: Some(false), prefix_match_bucket: Some("none".into()), action: "reject-server-not-found".into(), error_code: Some("server_not_found".into()) },
        ]
    }

    #[test]
    fn decides_server_match_matrix() {
        let run = |id: i64, name: i64, count: i64, first: i64| {
            cli_slots_server_match_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotServerMatchRequest {
                        table: server_rows(),
                        input: CliSlotServerMatchHotInput {
                            exact_id_index: id,
                            exact_name_index: name,
                            prefix_match_count: count,
                            first_prefix_index: first,
                        },
                    },
                )
                .unwrap()
        };
        let exact_id = run(1, 2, 0, -1);
        assert_eq!(exact_id.action, "select-exact-id");
        assert_eq!(exact_id.selected_index, 1);
        let exact_name = run(-1, 2, 0, -1);
        assert_eq!(exact_name.action, "select-exact-name");
        assert_eq!(exact_name.selected_index, 2);
        let unique = run(-1, -1, 1, 3);
        assert_eq!(unique.action, "select-unique-prefix");
        assert_eq!(unique.selected_index, 3);
        let ambiguous = run(-1, -1, 2, 3);
        assert_eq!(ambiguous.action, "reject-server-ambiguous");
        assert_eq!(ambiguous.selected_index, -1);
        assert_eq!(ambiguous.error_code.as_deref(), Some("server_ambiguous"));
        let missing = run(-1, -1, 0, -1);
        assert_eq!(missing.action, "reject-server-not-found");
    }

    fn session_rows() -> Vec<CliSlotSessionMatchRow> {
        vec![
            CliSlotSessionMatchRow { catalog_empty_blocked: true, has_session_query: None, query_match_bucket: None, can_auto_pick_single_device_session: None, action: "reject-no-stable-sessions".into(), error_code: Some("stable_session_unavailable".into()) },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(true), query_match_bucket: Some("unique".into()), can_auto_pick_single_device_session: None, action: "select-query-match".into(), error_code: None },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(true), query_match_bucket: Some("multiple".into()), can_auto_pick_single_device_session: None, action: "reject-session-ambiguous".into(), error_code: Some("session_ambiguous".into()) },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(true), query_match_bucket: Some("none".into()), can_auto_pick_single_device_session: None, action: "reject-session-not-found".into(), error_code: Some("session_not_found".into()) },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(false), query_match_bucket: None, can_auto_pick_single_device_session: Some(true), action: "auto-select-first-session".into(), error_code: None },
            CliSlotSessionMatchRow { catalog_empty_blocked: false, has_session_query: Some(false), query_match_bucket: None, can_auto_pick_single_device_session: Some(false), action: "prompt-session-select".into(), error_code: None },
        ]
    }

    #[test]
    fn decides_session_match_matrix() {
        let run = |enforce: bool, available: i64, query: bool, count: i64, first: i64, device: bool| {
            cli_slots_session_match_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotSessionMatchRequest {
                        table: session_rows(),
                        input: CliSlotSessionMatchHotInput {
                            enforce_non_empty_catalog: enforce,
                            available_session_count: available,
                            has_session_query: query,
                            query_match_count: count,
                            first_matched_index: first,
                            has_device_flag: device,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, 0, false, 0, -1, false).action, "reject-no-stable-sessions");
        let query_match = run(true, 2, true, 1, 4, false);
        assert_eq!(query_match.action, "select-query-match");
        assert_eq!(query_match.selected_index, 4);
        assert_eq!(run(true, 2, true, 2, 4, false).action, "reject-session-ambiguous");
        assert_eq!(run(true, 2, true, 0, -1, false).action, "reject-session-not-found");
        let auto = run(true, 1, false, 0, -1, true);
        assert_eq!(auto.action, "auto-select-first-session");
        assert_eq!(auto.selected_index, 0);
        assert_eq!(run(true, 2, false, 0, -1, true).action, "prompt-session-select");
        assert_eq!(run(true, 1, false, 0, -1, false).action, "prompt-session-select");
    }

    fn preview_rows() -> Vec<CliSlotPreviewVerifyRow> {
        vec![
            CliSlotPreviewVerifyRow { is_failed_status: true, is_session_not_found_failure: Some(true), snapshot_identity_matches: None, action: "fail-preview-session-missing".into(), default_error_code: Some("session_not_found".into()) },
            CliSlotPreviewVerifyRow { is_failed_status: true, is_session_not_found_failure: Some(false), snapshot_identity_matches: None, action: "fail-preview-identity-changed".into(), default_error_code: Some("session_identity_changed".into()) },
            CliSlotPreviewVerifyRow { is_failed_status: false, is_session_not_found_failure: None, snapshot_identity_matches: Some(false), action: "fail-snapshot-identity-mismatch".into(), default_error_code: Some("snapshot_identity_mismatch".into()) },
            CliSlotPreviewVerifyRow { is_failed_status: false, is_session_not_found_failure: None, snapshot_identity_matches: Some(true), action: "render-verified-preview".into(), default_error_code: None },
        ]
    }

    #[test]
    fn decides_preview_verification_matrix() {
        let run = |status: &str, failure: Option<&str>, backend: Option<&str>, stable: Option<&str>| {
            cli_slots_preview_verify_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotPreviewVerifyRequest {
                        table: preview_rows(),
                        input: CliSlotPreviewVerifyHotInput {
                            preview_status: status.into(),
                            failure_code: failure.map(str::to_string),
                            preview_backend: backend.map(str::to_string),
                            expected_backend: "tmux".into(),
                            preview_stable_id: stable.map(str::to_string),
                            expected_stable_id: "stable-1".into(),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run("failed", Some("session_not_found"), None, None).error_code.as_deref(), Some("session_not_found"));
        let changed = run("failed", Some("custom_changed"), None, None);
        assert_eq!(changed.action, "fail-preview-identity-changed");
        assert_eq!(changed.error_code.as_deref(), Some("custom_changed"));
        let changed_default = run("failed", None, None, None);
        assert_eq!(changed_default.error_code.as_deref(), Some("session_identity_changed"));
        assert_eq!(run("available", None, Some("tmux"), Some("stable-2")).action, "fail-snapshot-identity-mismatch");
        assert_eq!(run("available", None, Some("tmux"), Some("stable-1")).action, "render-verified-preview");
    }

    fn mutation_rows() -> Vec<CliSlotMutationOutcomeRow> {
        vec![
            CliSlotMutationOutcomeRow { outcome_kind: "slot_missing".into(), action: "fail-slot-not-found".into(), stage: "rename".into(), error_code: Some("slot_not_found".into()) },
            CliSlotMutationOutcomeRow { outcome_kind: "slot_changed".into(), action: "fail-slot-changed".into(), stage: "save".into(), error_code: Some("slot_changed".into()) },
            CliSlotMutationOutcomeRow { outcome_kind: "committed".into(), action: "return-committed-binding".into(), stage: "save".into(), error_code: None },
        ]
    }

    #[test]
    fn decides_mutation_outcome_matrix() {
        let run = |kind: &str| {
            cli_slots_mutation_outcome_chips()
                .run(
                    &DEFAULT_CLI_SLOTS_COLD_POLICY,
                    CliSlotMutationOutcomeRequest {
                        table: mutation_rows(),
                        input: CliSlotMutationOutcomeHotInput { store_result_kind: kind.into() },
                    },
                )
                .unwrap()
        };
        assert_eq!(run("slot_missing").action, "fail-slot-not-found");
        assert_eq!(run("slot_changed").action, "fail-slot-changed");
        let committed = run("other");
        assert_eq!(committed.action, "return-committed-binding");
        assert_eq!(committed.error_code, None);
    }
}
