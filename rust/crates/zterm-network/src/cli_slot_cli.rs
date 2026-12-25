// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI slot binding preflight, list projection, sync scope and set/preview circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-slot-cli-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{lut, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliSlotCliColdPolicy;

pub const DEFAULT_CLI_SLOT_CLI_COLD_POLICY: CliSlotCliColdPolicy = CliSlotCliColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI slot binding launch preflight
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotBindingPreflightRow {
    pub stage: String,
    #[serde(default)]
    pub binding_shape_valid: Option<bool>,
    #[serde(default)]
    pub has_stored_auth: Option<bool>,
    #[serde(default)]
    pub auth_matches_binding: Option<bool>,
    #[serde(default)]
    pub exact_server_matched: Option<bool>,
    pub outcome: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotBindingPreflightHotInput {
    pub stage: String,
    pub has_complete_identity_strings: bool,
    pub backend_valid: bool,
    pub width_mode_valid: bool,
    pub has_stored_auth: bool,
    pub auth_matches_binding: bool,
    pub matching_device_count: i64,
    pub daemon_host_matches: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotBindingPreflightRequest {
    #[serde(default)]
    pub table: Vec<CliSlotBindingPreflightRow>,
    #[serde(default)]
    pub input: CliSlotBindingPreflightHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotBindingPreflightOutput {
    pub outcome: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct SlotBindingPreflightFacts {
    table: Vec<CliSlotBindingPreflightRow>,
    stage: String,
    binding_shape_valid: bool,
    has_stored_auth: bool,
    auth_matches_binding: bool,
    exact_server_matched: bool,
}

fn classify_slot_binding_preflight(
    _: &CliSlotCliColdPolicy,
    request: CliSlotBindingPreflightRequest,
) -> Result<SlotBindingPreflightFacts, String> {
    let input = request.input;
    Ok(SlotBindingPreflightFacts {
        table: request.table,
        stage: input.stage,
        binding_shape_valid: input.has_complete_identity_strings
            && input.backend_valid
            && input.width_mode_valid,
        has_stored_auth: input.has_stored_auth,
        auth_matches_binding: input.auth_matches_binding,
        exact_server_matched: input.matching_device_count == 1 && input.daemon_host_matches,
    })
}

fn decide_slot_binding_preflight(
    _: &CliSlotCliColdPolicy,
    facts: SlotBindingPreflightFacts,
) -> Result<CliSlotBindingPreflightOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.stage == facts.stage
                && lut::cell_eq(row.binding_shape_valid, facts.binding_shape_valid)
                && lut::cell_eq(row.has_stored_auth, facts.has_stored_auth)
                && lut::cell_eq(row.auth_matches_binding, facts.auth_matches_binding)
                && lut::cell_eq(row.exact_server_matched, facts.exact_server_matched)
        },
        |row| CliSlotBindingPreflightOutput {
            outcome: row.outcome.clone(),
            error_code: row.error_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_slot_cli_binding_preflight_chips,
    CompositeChip< CliSlotCliColdPolicy, CliSlotBindingPreflightRequest, CliSlotBindingPreflightOutput, >,
    StaticChain::bind_chips(
        "cli_slot_cli.binding_preflight",
        "cli_slot_binding_preflight_facts",
        "cli_slot_binding_preflight_plan",
        [
            Chip::new(
                "classify_cli_slot_binding_preflight_facts",
                "cli_slot_binding_preflight_facts",
                "classified_cli_slot_binding_preflight_facts",
                Effect::Pure,
                classify_slot_binding_preflight,
            ),
            Chip::new(
                "decide_cli_slot_binding_preflight",
                "classified_cli_slot_binding_preflight_facts",
                "cli_slot_binding_preflight_plan",
                Effect::Pure,
                decide_slot_binding_preflight,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI slot list and relay device presence projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotListProjectionRow {
    pub has_directory: bool,
    #[serde(default)]
    pub slot_found_in_directory: Option<bool>,
    #[serde(default)]
    pub has_daemon: Option<bool>,
    #[serde(default)]
    pub daemon_connected: Option<bool>,
    pub slot_row_mode: String,
    #[serde(default)]
    pub slot_status_label: Option<String>,
    pub daemon_badge: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotListProjectionHotInput {
    pub has_directory: bool,
    pub slot_found_in_directory: bool,
    pub has_daemon: bool,
    pub daemon_connected: bool,
    pub client_connected: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotListProjectionRequest {
    #[serde(default)]
    pub table: Vec<CliSlotListProjectionRow>,
    #[serde(default)]
    pub input: CliSlotListProjectionHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotListProjectionOutput {
    pub slot_row_mode: String,
    #[serde(default)]
    pub slot_status_label: Option<String>,
    pub daemon_badge: String,
    pub client_badge: String,
}

#[derive(Debug, Clone)]
struct SlotListProjectionFacts {
    table: Vec<CliSlotListProjectionRow>,
    has_directory: bool,
    slot_found_in_directory: bool,
    has_daemon: bool,
    daemon_connected: bool,
    client_connected: bool,
}

fn classify_slot_list_projection(
    _: &CliSlotCliColdPolicy,
    request: CliSlotListProjectionRequest,
) -> Result<SlotListProjectionFacts, String> {
    let input = request.input;
    Ok(SlotListProjectionFacts {
        table: request.table,
        has_directory: input.has_directory,
        slot_found_in_directory: input.slot_found_in_directory,
        has_daemon: input.has_daemon,
        daemon_connected: input.daemon_connected,
        client_connected: input.client_connected,
    })
}

fn decide_slot_list_projection(
    _: &CliSlotCliColdPolicy,
    facts: SlotListProjectionFacts,
) -> Result<CliSlotListProjectionOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_directory == facts.has_directory
                && lut::cell_eq(row.slot_found_in_directory, facts.slot_found_in_directory)
                && lut::cell_eq(row.has_daemon, facts.has_daemon)
                && lut::cell_eq(row.daemon_connected, facts.daemon_connected)
        },
        |row| CliSlotListProjectionOutput {
            slot_row_mode: row.slot_row_mode.clone(),
            slot_status_label: row.slot_status_label.clone(),
            daemon_badge: row.daemon_badge.clone(),
            client_badge: mux::mux2(facts.client_connected, "client:online", "client:offline")
                .to_string(),
        },
    )
}

zterm_chips_typed!(
    pub cli_slot_cli_list_projection_chips,
    CompositeChip< CliSlotCliColdPolicy, CliSlotListProjectionRequest, CliSlotListProjectionOutput, >,
    StaticChain::bind_chips(
        "cli_slot_cli.list_projection",
        "cli_slot_list_projection_facts",
        "cli_slot_list_projection_plan",
        [
            Chip::new(
                "classify_cli_slot_list_projection_facts",
                "cli_slot_list_projection_facts",
                "classified_cli_slot_list_projection_facts",
                Effect::Pure,
                classify_slot_list_projection,
            ),
            Chip::new(
                "decide_cli_slot_list_projection",
                "classified_cli_slot_list_projection_facts",
                "cli_slot_list_projection_plan",
                Effect::Pure,
                decide_slot_list_projection,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI slot sync scope and success message selection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSyncScopeRow {
    pub is_single_arg: bool,
    #[serde(default)]
    pub first_arg_is_all_flag: Option<bool>,
    #[serde(default)]
    pub has_valid_positive_slot: Option<bool>,
    #[serde(default)]
    pub direction: Option<String>,
    #[serde(default)]
    pub has_zero_synced_count: Option<bool>,
    pub scope_outcome: String,
    pub message_template: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSyncScopeHotInput {
    pub direction: String,
    pub arg_count: i64,
    pub first_arg_is_all_flag: bool,
    #[serde(default)]
    pub parsed_slot_number: Option<i64>,
    pub synced_count: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSyncScopeRequest {
    #[serde(default)]
    pub table: Vec<CliSlotSyncScopeRow>,
    #[serde(default)]
    pub input: CliSlotSyncScopeHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSyncScopeOutput {
    pub scope_outcome: String,
    pub message_template: String,
}

#[derive(Debug, Clone)]
struct SlotSyncScopeFacts {
    table: Vec<CliSlotSyncScopeRow>,
    direction: String,
    is_single_arg: bool,
    first_arg_is_all_flag: bool,
    has_valid_positive_slot: bool,
    has_zero_synced_count: bool,
}

fn classify_slot_sync_scope(
    _: &CliSlotCliColdPolicy,
    request: CliSlotSyncScopeRequest,
) -> Result<SlotSyncScopeFacts, String> {
    let input = request.input;
    Ok(SlotSyncScopeFacts {
        table: request.table,
        direction: input.direction,
        is_single_arg: input.arg_count == 1,
        first_arg_is_all_flag: input.first_arg_is_all_flag,
        has_valid_positive_slot: input.parsed_slot_number.is_some_and(|slot| slot >= 1),
        has_zero_synced_count: input.synced_count == 0,
    })
}

fn decide_slot_sync_scope(
    _: &CliSlotCliColdPolicy,
    facts: SlotSyncScopeFacts,
) -> Result<CliSlotSyncScopeOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.is_single_arg == facts.is_single_arg
                && lut::cell_eq(row.first_arg_is_all_flag, facts.first_arg_is_all_flag)
                && lut::cell_eq(row.has_valid_positive_slot, facts.has_valid_positive_slot)
                && lut::cell_eq(row.direction.as_deref(), facts.direction.as_str())
                && lut::cell_eq(row.has_zero_synced_count, facts.has_zero_synced_count)
        },
        |row| CliSlotSyncScopeOutput {
            scope_outcome: row.scope_outcome.clone(),
            message_template: row.message_template.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_slot_cli_sync_scope_chips,
    CompositeChip< CliSlotCliColdPolicy, CliSlotSyncScopeRequest, CliSlotSyncScopeOutput, >,
    StaticChain::bind_chips(
        "cli_slot_cli.sync_scope",
        "cli_slot_sync_scope_facts",
        "cli_slot_sync_scope_plan",
        [
            Chip::new(
                "classify_cli_slot_sync_scope_facts",
                "cli_slot_sync_scope_facts",
                "classified_cli_slot_sync_scope_facts",
                Effect::Pure,
                classify_slot_sync_scope,
            ),
            Chip::new(
                "decide_cli_slot_sync_scope",
                "classified_cli_slot_sync_scope_facts",
                "cli_slot_sync_scope_plan",
                Effect::Pure,
                decide_slot_sync_scope,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI slot set flag validation and snapshot preview render
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSetAndPreviewRow {
    pub mode: String,
    #[serde(default)]
    pub has_valid_slot: Option<bool>,
    #[serde(default)]
    pub has_option_syntax_error: Option<bool>,
    #[serde(default)]
    pub width_mode_supported: Option<bool>,
    #[serde(default)]
    pub option_args_match_expected_length: Option<bool>,
    #[serde(default)]
    pub snapshot_status: Option<String>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSetAndPreviewHotInput {
    pub mode: String,
    pub has_valid_slot: bool,
    pub has_option_syntax_error: bool,
    pub width_mode_supported: bool,
    pub option_args_length: i64,
    pub expected_option_args_length: i64,
    #[serde(default)]
    pub snapshot_status: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSlotSetAndPreviewRequest {
    #[serde(default)]
    pub table: Vec<CliSlotSetAndPreviewRow>,
    #[serde(default)]
    pub input: CliSlotSetAndPreviewHotInput,
}

#[derive(Debug, Clone)]
struct SlotSetAndPreviewFacts {
    table: Vec<CliSlotSetAndPreviewRow>,
    mode: String,
    has_valid_slot: bool,
    has_option_syntax_error: bool,
    width_mode_supported: bool,
    option_args_match_expected_length: bool,
    snapshot_status: String,
}

fn classify_slot_set_and_preview(
    _: &CliSlotCliColdPolicy,
    request: CliSlotSetAndPreviewRequest,
) -> Result<SlotSetAndPreviewFacts, String> {
    let input = request.input;
    Ok(SlotSetAndPreviewFacts {
        table: request.table,
        mode: input.mode,
        has_valid_slot: input.has_valid_slot,
        has_option_syntax_error: input.has_option_syntax_error,
        width_mode_supported: input.width_mode_supported,
        option_args_match_expected_length: input.option_args_length
            == input.expected_option_args_length,
        snapshot_status: input
            .snapshot_status
            .unwrap_or("available".to_string()),
    })
}

fn decide_slot_set_and_preview(
    _: &CliSlotCliColdPolicy,
    facts: SlotSetAndPreviewFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.mode == facts.mode
                && lut::cell_eq(row.has_valid_slot, facts.has_valid_slot)
                && lut::cell_eq(row.has_option_syntax_error, facts.has_option_syntax_error)
                && lut::cell_eq(row.width_mode_supported, facts.width_mode_supported)
                && lut::cell_eq(
                    row.option_args_match_expected_length,
                    facts.option_args_match_expected_length,
                )
                && lut::cell_eq(row.snapshot_status.as_deref(), facts.snapshot_status.as_str())
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_slot_cli_set_and_preview_chips,
    CompositeChip< CliSlotCliColdPolicy, CliSlotSetAndPreviewRequest, String, >,
    StaticChain::bind_chips(
        "cli_slot_cli.set_and_preview",
        "cli_slot_set_and_preview_facts",
        "cli_slot_set_and_preview_action",
        [
            Chip::new(
                "classify_cli_slot_set_and_preview_facts",
                "cli_slot_set_and_preview_facts",
                "classified_cli_slot_set_and_preview_facts",
                Effect::Pure,
                classify_slot_set_and_preview,
            ),
            Chip::new(
                "decide_cli_slot_set_and_preview_action",
                "classified_cli_slot_set_and_preview_facts",
                "cli_slot_set_and_preview_action",
                Effect::Pure,
                decide_slot_set_and_preview,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliSlotCliColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_SLOT_CLI_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn binding_preflight_and_list_projection_match_cold_tables() {
        let table = vec![
            CliSlotBindingPreflightRow {
                stage: "directory-server".into(),
                exact_server_matched: Some(false),
                outcome: "reject-server-identity-changed".into(),
                error_code: Some("server_identity_changed".into()),
                ..Default::default()
            },
            CliSlotBindingPreflightRow {
                stage: "directory-server".into(),
                exact_server_matched: Some(true),
                outcome: "admit-stage".into(),
                error_code: None,
                ..Default::default()
            },
        ];
        let out = eval(
            &cli_slot_cli_binding_preflight_chips(),
            CliSlotBindingPreflightRequest {
                table,
                input: CliSlotBindingPreflightHotInput {
                    stage: "directory-server".into(),
                    has_complete_identity_strings: true,
                    backend_valid: true,
                    width_mode_valid: true,
                    has_stored_auth: true,
                    auth_matches_binding: true,
                    matching_device_count: 1,
                    daemon_host_matches: false,
                },
            },
        );
        assert_eq!(out.outcome, "reject-server-identity-changed");
        assert_eq!(out.error_code.as_deref(), Some("server_identity_changed"));

        let list_out = eval(
            &cli_slot_cli_list_projection_chips(),
            CliSlotListProjectionRequest {
                table: vec![CliSlotListProjectionRow {
                    has_directory: true,
                    slot_found_in_directory: Some(true),
                    has_daemon: Some(true),
                    daemon_connected: Some(false),
                    slot_row_mode: "directory-device".into(),
                    slot_status_label: Some("offline".into()),
                    daemon_badge: "daemon:offline".into(),
                }],
                input: CliSlotListProjectionHotInput {
                    has_directory: true,
                    slot_found_in_directory: true,
                    has_daemon: true,
                    daemon_connected: false,
                    client_connected: true,
                },
            },
        );
        assert_eq!(list_out.slot_row_mode, "directory-device");
        assert_eq!(list_out.slot_status_label.as_deref(), Some("offline"));
        assert_eq!(list_out.client_badge, "client:online");
    }

    #[test]
    fn sync_scope_and_set_preview_select_table_actions() {
        let sync_out = eval(
            &cli_slot_cli_sync_scope_chips(),
            CliSlotSyncScopeRequest {
                table: vec![CliSlotSyncScopeRow {
                    is_single_arg: true,
                    first_arg_is_all_flag: Some(true),
                    direction: Some("pull".into()),
                    has_zero_synced_count: Some(true),
                    scope_outcome: "all".into(),
                    message_template: "pull-all-empty".into(),
                    ..Default::default()
                }],
                input: CliSlotSyncScopeHotInput {
                    direction: "pull".into(),
                    arg_count: 1,
                    first_arg_is_all_flag: true,
                    parsed_slot_number: None,
                    synced_count: 0,
                },
            },
        );
        assert_eq!(sync_out.scope_outcome, "all");
        assert_eq!(sync_out.message_template, "pull-all-empty");

        let action = eval(
            &cli_slot_cli_set_and_preview_chips(),
            CliSlotSetAndPreviewRequest {
                table: vec![CliSlotSetAndPreviewRow {
                    mode: "preview-snapshot".into(),
                    snapshot_status: Some("unavailable".into()),
                    action: "print-preview-unavailable".into(),
                    ..Default::default()
                }],
                input: CliSlotSetAndPreviewHotInput {
                    mode: "preview-snapshot".into(),
                    has_valid_slot: true,
                    has_option_syntax_error: false,
                    width_mode_supported: true,
                    option_args_length: 0,
                    expected_option_args_length: 0,
                    snapshot_status: Some("unavailable".into()),
                },
            },
        );
        assert_eq!(action, "print-preview-unavailable");
    }
}
