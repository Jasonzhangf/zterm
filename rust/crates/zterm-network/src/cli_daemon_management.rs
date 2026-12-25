// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI daemon manifest, payload compatibility, native probe and read-only preflight circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-daemon-management-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliDaemonManagementColdPolicy;

pub const DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY: CliDaemonManagementColdPolicy =
    CliDaemonManagementColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI daemon public manifest validation
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPublicManifestRow {
    pub has_valid_package_identity_and_bins: bool,
    #[serde(default)]
    pub matches_requested_version: Option<bool>,
    #[serde(default)]
    pub has_exact_optional_payloads_at_version: Option<bool>,
    #[serde(default)]
    pub has_zero_runtime_dependencies: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPublicManifestHotInput {
    pub package_name_matches: bool,
    pub has_version_string: bool,
    pub has_zterm_daemon_bin: bool,
    pub has_wterm_bin: bool,
    #[serde(default)]
    pub requested_version: Option<String>,
    #[serde(default)]
    pub manifest_version: Option<String>,
    pub optional_payloads_match_expected_set: bool,
    pub all_optional_payloads_match_manifest_version: bool,
    pub runtime_dependency_count: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPublicManifestRequest {
    #[serde(default)]
    pub table: Vec<CliDaemonPublicManifestRow>,
    #[serde(default)]
    pub input: CliDaemonPublicManifestHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPublicManifestOutput {
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct DaemonPublicManifestFacts {
    table: Vec<CliDaemonPublicManifestRow>,
    has_valid_package_identity_and_bins: bool,
    matches_requested_version: bool,
    has_exact_optional_payloads_at_version: bool,
    has_zero_runtime_dependencies: bool,
}

fn classify_daemon_public_manifest_facts(
    _: &CliDaemonManagementColdPolicy,
    request: CliDaemonPublicManifestRequest,
) -> Result<DaemonPublicManifestFacts, String> {
    let input = request.input;
    let has_valid_package_identity_and_bins = input.package_name_matches
        && input.has_version_string
        && input.has_zterm_daemon_bin
        && input.has_wterm_bin;
    let matches_requested_version = input.requested_version.as_deref().map_or(true, |requested| {
        requested.is_empty()
            || requested == "latest"
            || input.manifest_version.as_deref() == Some(requested)
    });
    let has_exact_optional_payloads_at_version = input.optional_payloads_match_expected_set
        && input.all_optional_payloads_match_manifest_version;
    Ok(DaemonPublicManifestFacts {
        table: request.table,
        has_valid_package_identity_and_bins,
        matches_requested_version,
        has_exact_optional_payloads_at_version,
        has_zero_runtime_dependencies: input.runtime_dependency_count == 0,
    })
}

fn decide_daemon_public_manifest_validation(
    _: &CliDaemonManagementColdPolicy,
    facts: DaemonPublicManifestFacts,
) -> Result<CliDaemonPublicManifestOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.has_valid_package_identity_and_bins == facts.has_valid_package_identity_and_bins
                && lut::cell_eq(row.matches_requested_version, facts.matches_requested_version)
                && lut::cell_eq(
                    row.has_exact_optional_payloads_at_version,
                    facts.has_exact_optional_payloads_at_version,
                )
                && lut::cell_eq(
                    row.has_zero_runtime_dependencies,
                    facts.has_zero_runtime_dependencies,
                )
        },
        |row| CliDaemonPublicManifestOutput {
            action: row.action.clone(),
            error_code: row.error_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_daemon_management_public_manifest_chips,
    CompositeChip< CliDaemonManagementColdPolicy, CliDaemonPublicManifestRequest, CliDaemonPublicManifestOutput, >,
    StaticChain::bind_chips(
        "cli_daemon_management.public_manifest_validation",
        "daemon_public_manifest_facts",
        "daemon_public_manifest_plan",
        [
            Chip::new(
                "classify_daemon_public_manifest_facts",
                "daemon_public_manifest_facts",
                "classified_daemon_public_manifest_facts",
                Effect::Pure,
                classify_daemon_public_manifest_facts,
            ),
            Chip::new(
                "decide_daemon_public_manifest_validation",
                "classified_daemon_public_manifest_facts",
                "daemon_public_manifest_plan",
                Effect::Pure,
                decide_daemon_public_manifest_validation,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI daemon payload compatibility
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPayloadCompatRow {
    pub payload_identity_matches: bool,
    #[serde(default)]
    pub has_payload_manifest: Option<bool>,
    #[serde(default)]
    pub manifest_schema_and_identity_valid: Option<bool>,
    #[serde(default)]
    pub platform_matches: Option<bool>,
    #[serde(default)]
    pub node_version_satisfied: Option<bool>,
    #[serde(default)]
    pub node_abi_matches: Option<bool>,
    #[serde(default)]
    pub all_components_present: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPayloadCompatHotInput {
    pub payload_identity_matches: bool,
    pub has_payload_manifest: bool,
    #[serde(default)]
    pub schema_version: Option<i64>,
    pub manifest_name_matches_payload: bool,
    pub manifest_version_matches_public: bool,
    pub manifest_os_matches_host: bool,
    pub manifest_arch_matches_host: bool,
    pub node_version_satisfied: bool,
    #[serde(default)]
    pub manifest_node_abi: Option<String>,
    #[serde(default)]
    pub host_node_abi: String,
    pub has_missing_component: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPayloadCompatRequest {
    #[serde(default)]
    pub table: Vec<CliDaemonPayloadCompatRow>,
    #[serde(default)]
    pub input: CliDaemonPayloadCompatHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonPayloadCompatOutput {
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct DaemonPayloadCompatFacts {
    table: Vec<CliDaemonPayloadCompatRow>,
    payload_identity_matches: bool,
    has_payload_manifest: bool,
    manifest_schema_and_identity_valid: bool,
    platform_matches: bool,
    node_version_satisfied: bool,
    node_abi_matches: bool,
    all_components_present: bool,
}

fn classify_daemon_payload_compat_facts(
    _: &CliDaemonManagementColdPolicy,
    request: CliDaemonPayloadCompatRequest,
) -> Result<DaemonPayloadCompatFacts, String> {
    let input = request.input;
    Ok(DaemonPayloadCompatFacts {
        table: request.table,
        payload_identity_matches: input.payload_identity_matches,
        has_payload_manifest: input.has_payload_manifest,
        manifest_schema_and_identity_valid: input.schema_version == Some(1)
            && input.manifest_name_matches_payload
            && input.manifest_version_matches_public,
        platform_matches: input.manifest_os_matches_host && input.manifest_arch_matches_host,
        node_version_satisfied: input.node_version_satisfied,
        node_abi_matches: input.manifest_node_abi.as_deref()
            == Some(input.host_node_abi.as_str()),
        all_components_present: !input.has_missing_component,
    })
}

fn decide_daemon_payload_compatibility(
    _: &CliDaemonManagementColdPolicy,
    facts: DaemonPayloadCompatFacts,
) -> Result<CliDaemonPayloadCompatOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.payload_identity_matches == facts.payload_identity_matches
                && lut::cell_eq(row.has_payload_manifest, facts.has_payload_manifest)
                && lut::cell_eq(
                    row.manifest_schema_and_identity_valid,
                    facts.manifest_schema_and_identity_valid,
                )
                && lut::cell_eq(row.platform_matches, facts.platform_matches)
                && lut::cell_eq(row.node_version_satisfied, facts.node_version_satisfied)
                && lut::cell_eq(row.node_abi_matches, facts.node_abi_matches)
                && lut::cell_eq(row.all_components_present, facts.all_components_present)
        },
        |row| CliDaemonPayloadCompatOutput {
            action: row.action.clone(),
            error_code: row.error_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_daemon_management_payload_compat_chips,
    CompositeChip< CliDaemonManagementColdPolicy, CliDaemonPayloadCompatRequest, CliDaemonPayloadCompatOutput, >,
    StaticChain::bind_chips(
        "cli_daemon_management.payload_compatibility",
        "daemon_payload_compat_facts",
        "daemon_payload_compat_plan",
        [
            Chip::new(
                "classify_daemon_payload_compat_facts",
                "daemon_payload_compat_facts",
                "classified_daemon_payload_compat_facts",
                Effect::Pure,
                classify_daemon_payload_compat_facts,
            ),
            Chip::new(
                "decide_daemon_payload_compatibility",
                "classified_daemon_payload_compat_facts",
                "daemon_payload_compat_plan",
                Effect::Pure,
                decide_daemon_payload_compatibility,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI daemon native and Darwin helper probe
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonNativeProbeRow {
    pub native_modules_loaded: bool,
    #[serde(default)]
    pub is_darwin_platform: Option<bool>,
    #[serde(default)]
    pub helper_probe_succeeded: Option<bool>,
    #[serde(default)]
    pub is_screen_recording_permission_exit: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonNativeProbeHotInput {
    pub native_modules_loaded: bool,
    #[serde(default)]
    pub platform: String,
    pub helper_probe_succeeded: bool,
    #[serde(default)]
    pub helper_exit_code: Option<i64>,
    pub helper_output_mentions_screen_recording: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonNativeProbeRequest {
    #[serde(default)]
    pub table: Vec<CliDaemonNativeProbeRow>,
    #[serde(default)]
    pub input: CliDaemonNativeProbeHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonNativeProbeOutput {
    pub action: String,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct DaemonNativeProbeFacts {
    table: Vec<CliDaemonNativeProbeRow>,
    native_modules_loaded: bool,
    is_darwin_platform: bool,
    helper_probe_succeeded: bool,
    is_screen_recording_permission_exit: bool,
}

fn classify_daemon_native_probe_facts(
    _: &CliDaemonManagementColdPolicy,
    request: CliDaemonNativeProbeRequest,
) -> Result<DaemonNativeProbeFacts, String> {
    let input = request.input;
    Ok(DaemonNativeProbeFacts {
        table: request.table,
        native_modules_loaded: input.native_modules_loaded,
        is_darwin_platform: input.platform == "darwin",
        helper_probe_succeeded: input.helper_probe_succeeded,
        is_screen_recording_permission_exit: input.helper_exit_code == Some(5)
            && input.helper_output_mentions_screen_recording,
    })
}

fn decide_daemon_native_probe_outcome(
    _: &CliDaemonManagementColdPolicy,
    facts: DaemonNativeProbeFacts,
) -> Result<CliDaemonNativeProbeOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.native_modules_loaded == facts.native_modules_loaded
                && lut::cell_eq(row.is_darwin_platform, facts.is_darwin_platform)
                && lut::cell_eq(row.helper_probe_succeeded, facts.helper_probe_succeeded)
                && lut::cell_eq(
                    row.is_screen_recording_permission_exit,
                    facts.is_screen_recording_permission_exit,
                )
        },
        |row| CliDaemonNativeProbeOutput {
            action: row.action.clone(),
            error_code: row.error_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_daemon_management_native_probe_chips,
    CompositeChip< CliDaemonManagementColdPolicy, CliDaemonNativeProbeRequest, CliDaemonNativeProbeOutput, >,
    StaticChain::bind_chips(
        "cli_daemon_management.darwin_helper_probe",
        "daemon_native_probe_facts",
        "daemon_native_probe_plan",
        [
            Chip::new(
                "classify_daemon_native_probe_facts",
                "daemon_native_probe_facts",
                "classified_daemon_native_probe_facts",
                Effect::Pure,
                classify_daemon_native_probe_facts,
            ),
            Chip::new(
                "decide_daemon_native_probe_outcome",
                "classified_daemon_native_probe_facts",
                "daemon_native_probe_plan",
                Effect::Pure,
                decide_daemon_native_probe_outcome,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI daemon read-only command preflight
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonReadOnlyPreflightRow {
    pub phase: String,
    #[serde(default)]
    pub has_zterm_home: Option<bool>,
    #[serde(default)]
    pub has_legacy_wterm_home: Option<bool>,
    #[serde(default)]
    pub has_entry_binary: Option<bool>,
    pub action: String,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonReadOnlyPreflightHotInput {
    #[serde(default)]
    pub phase: String,
    pub has_zterm_home: bool,
    pub has_legacy_wterm_home: bool,
    pub has_entry_binary: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonReadOnlyPreflightRequest {
    #[serde(default)]
    pub table: Vec<CliDaemonReadOnlyPreflightRow>,
    #[serde(default)]
    pub input: CliDaemonReadOnlyPreflightHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliDaemonReadOnlyPreflightOutput {
    pub action: String,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub error_code: Option<String>,
}

#[derive(Debug, Clone)]
struct DaemonReadOnlyPreflightFacts {
    table: Vec<CliDaemonReadOnlyPreflightRow>,
    phase: String,
    has_zterm_home: bool,
    has_legacy_wterm_home: bool,
    has_entry_binary: bool,
}

fn classify_daemon_readonly_preflight_facts(
    _: &CliDaemonManagementColdPolicy,
    request: CliDaemonReadOnlyPreflightRequest,
) -> Result<DaemonReadOnlyPreflightFacts, String> {
    let input = request.input;
    Ok(DaemonReadOnlyPreflightFacts {
        table: request.table,
        phase: input.phase,
        has_zterm_home: input.has_zterm_home,
        has_legacy_wterm_home: input.has_legacy_wterm_home,
        has_entry_binary: input.has_entry_binary,
    })
}

fn decide_daemon_readonly_preflight_action(
    _: &CliDaemonManagementColdPolicy,
    facts: DaemonReadOnlyPreflightFacts,
) -> Result<CliDaemonReadOnlyPreflightOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.phase == facts.phase
                && lut::cell_eq(row.has_zterm_home, facts.has_zterm_home)
                && lut::cell_eq(row.has_legacy_wterm_home, facts.has_legacy_wterm_home)
                && lut::cell_eq(row.has_entry_binary, facts.has_entry_binary)
        },
        |row| CliDaemonReadOnlyPreflightOutput {
            action: row.action.clone(),
            state: row.state.clone(),
            error_code: row.error_code.clone(),
        },
    )
}

zterm_chips_typed!(
    pub cli_daemon_management_readonly_preflight_chips,
    CompositeChip< CliDaemonManagementColdPolicy, CliDaemonReadOnlyPreflightRequest, CliDaemonReadOnlyPreflightOutput, >,
    StaticChain::bind_chips(
        "cli_daemon_management.readonly_command_preflight",
        "daemon_readonly_preflight_facts",
        "daemon_readonly_preflight_plan",
        [
            Chip::new(
                "classify_daemon_readonly_preflight_facts",
                "daemon_readonly_preflight_facts",
                "classified_daemon_readonly_preflight_facts",
                Effect::Pure,
                classify_daemon_readonly_preflight_facts,
            ),
            Chip::new(
                "decide_daemon_readonly_preflight_action",
                "classified_daemon_readonly_preflight_facts",
                "daemon_readonly_preflight_plan",
                Effect::Pure,
                decide_daemon_readonly_preflight_action,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;

    fn eval<I, O>(chip: &impl CompositeChip<CliDaemonManagementColdPolicy, I, O>, input: I) -> O {
        chip.run(&DEFAULT_CLI_DAEMON_MANAGEMENT_COLD_POLICY, input)
            .unwrap_or_else(|error| panic!("circuit failed: {error}"))
    }

    #[test]
    fn public_manifest_and_payload_compat_select_table_rows() {
        let manifest = eval(
            &cli_daemon_management_public_manifest_chips(),
            CliDaemonPublicManifestRequest {
                table: vec![CliDaemonPublicManifestRow {
                    has_valid_package_identity_and_bins: true,
                    matches_requested_version: Some(false),
                    action: "reject-version-mismatch".into(),
                    error_code: Some("daemon_package_version_mismatch".into()),
                    ..Default::default()
                }],
                input: CliDaemonPublicManifestHotInput {
                    package_name_matches: true,
                    has_version_string: true,
                    has_zterm_daemon_bin: true,
                    has_wterm_bin: true,
                    requested_version: Some("0.9.0".into()),
                    manifest_version: Some("0.8.0".into()),
                    optional_payloads_match_expected_set: true,
                    all_optional_payloads_match_manifest_version: true,
                    runtime_dependency_count: 0,
                },
            },
        );
        assert_eq!(manifest.action, "reject-version-mismatch");

        let compat = eval(
            &cli_daemon_management_payload_compat_chips(),
            CliDaemonPayloadCompatRequest {
                table: vec![CliDaemonPayloadCompatRow {
                    payload_identity_matches: true,
                    has_payload_manifest: Some(true),
                    manifest_schema_and_identity_valid: Some(true),
                    platform_matches: Some(true),
                    node_version_satisfied: Some(true),
                    node_abi_matches: Some(false),
                    action: "reject-node-abi-mismatch".into(),
                    error_code: Some("daemon_node_abi_mismatch".into()),
                    ..Default::default()
                }],
                input: CliDaemonPayloadCompatHotInput {
                    payload_identity_matches: true,
                    has_payload_manifest: true,
                    schema_version: Some(1),
                    manifest_name_matches_payload: true,
                    manifest_version_matches_public: true,
                    manifest_os_matches_host: true,
                    manifest_arch_matches_host: true,
                    node_version_satisfied: true,
                    manifest_node_abi: Some("127".into()),
                    host_node_abi: "131".into(),
                    has_missing_component: false,
                },
            },
        );
        assert_eq!(compat.action, "reject-node-abi-mismatch");
    }

    #[test]
    fn native_probe_and_readonly_preflight_route_by_facts() {
        let probe = eval(
            &cli_daemon_management_native_probe_chips(),
            CliDaemonNativeProbeRequest {
                table: vec![CliDaemonNativeProbeRow {
                    native_modules_loaded: true,
                    is_darwin_platform: Some(true),
                    helper_probe_succeeded: Some(false),
                    is_screen_recording_permission_exit: Some(true),
                    action: "accept-darwin-permission-denied".into(),
                    ..Default::default()
                }],
                input: CliDaemonNativeProbeHotInput {
                    native_modules_loaded: true,
                    platform: "darwin".into(),
                    helper_probe_succeeded: false,
                    helper_exit_code: Some(5),
                    helper_output_mentions_screen_recording: true,
                },
            },
        );
        assert_eq!(probe.action, "accept-darwin-permission-denied");

        let preflight = eval(
            &cli_daemon_management_readonly_preflight_chips(),
            CliDaemonReadOnlyPreflightRequest {
                table: vec![CliDaemonReadOnlyPreflightRow {
                    phase: "migration".into(),
                    has_zterm_home: Some(false),
                    has_legacy_wterm_home: Some(true),
                    has_entry_binary: None,
                    action: "require-legacy-migration".into(),
                    state: Some("legacy_migration_required".into()),
                    error_code: Some("legacy_migration_required".into()),
                }],
                input: CliDaemonReadOnlyPreflightHotInput {
                    phase: "migration".into(),
                    has_zterm_home: false,
                    has_legacy_wterm_home: true,
                    has_entry_binary: false,
                },
            },
        );
        assert_eq!(preflight.action, "require-legacy-migration");
        assert_eq!(preflight.state.as_deref(), Some("legacy_migration_required"));
    }
}
