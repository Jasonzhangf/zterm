// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure bridge settings normalization policy (`bridge_settings.*`).
//!
//! Migrated from `packages/shared/src/connection/bridge-settings-chips.ts`.
//! The TS shell keeps cold-table data and delegates all policy decisions to
//! these zero-import WASM circuits; UI/display formatting stays in TS.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct BridgeSettingsColdPolicy;

pub const DEFAULT_BRIDGE_SETTINGS_COLD_POLICY: BridgeSettingsColdPolicy = BridgeSettingsColdPolicy;

fn bool_wildcard(expected: Option<bool>, actual: bool) -> bool {
    expected.map_or(true, |value| value == actual)
}

fn string_wildcard(expected: Option<&str>, actual: &str) -> bool {
    expected.map_or(true, |value| value == actual)
}

fn trimmed(value: Option<&str>) -> String {
    value.unwrap_or("").trim().to_string()
}

fn endpoint_literal_like(name: &str) -> bool {
    let leading_bracket = name.starts_with('[');
    let leading_stripped = name.strip_prefix('[').unwrap_or(name);
    let split = leading_stripped.split_once(']');
    let core = split.map(|(left, _)| left).unwrap_or(leading_stripped);
    let trailing = split.map(|(_, right)| right).unwrap_or("");
    let trailing_bracket = split.is_some();
    let port_ok = mux::mux_opt_lazy(mux::mux2_lazy(trailing.is_empty(), (), |_| Some( true), |_| None), |value| value, || {
        trailing
            .strip_prefix(':')
            .map_or(false, |port| !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()))
    });
    let bracket_ok = cmp::eq(leading_bracket, trailing_bracket);
    let core_ok = !core.is_empty()
        && core
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b':' || byte == b'.');
    logic::and(bracket_ok, logic::and(core_ok, port_ok))
}

fn classify_endpoint_like(name: &str, target_host: &str) -> bool {
    let normalized_name = name.trim().to_lowercase();
    let normalized_host = target_host.trim().to_lowercase();
    let without_prefix = normalized_host.strip_prefix('[').unwrap_or(&normalized_host);
    let without_brackets = without_prefix.strip_suffix(']').unwrap_or(without_prefix);
    logic::or(
        cmp::eq(normalized_name.as_str(), normalized_host.as_str()),
        logic::or(
            cmp::eq(normalized_name.as_str(), without_brackets),
            endpoint_literal_like(&normalized_name),
        ),
    )
}

// ---------------------------------------------------------------------------
// 1. Bridge server name normalization
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerNameNormalizeRow {
    pub has_stable_daemon_name: bool,
    pub has_explicit_name: bool,
    #[serde(default)]
    pub is_explicit_endpoint_like: Option<bool>,
    #[serde(default)]
    pub has_target_host: Option<bool>,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerNameNormalizeInput {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub target_host: String,
    #[serde(default)]
    pub daemon_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerNameNormalizeRequest {
    #[serde(default)]
    pub table: Vec<BridgeServerNameNormalizeRow>,
    pub input: BridgeServerNameNormalizeInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerNameNormalizeOutcome {
    pub source: String,
    pub normalized_name: String,
}

#[derive(Debug, Clone)]
struct BridgeServerNameFacts {
    table: Vec<BridgeServerNameNormalizeRow>,
    explicit_name: String,
    stable_daemon_name: String,
    trimmed_target_host: String,
    has_stable_daemon_name: bool,
    has_explicit_name: bool,
    is_explicit_endpoint_like: bool,
    has_target_host: bool,
}

fn server_name_value(facts: &BridgeServerNameFacts) -> Result<BridgeServerNameNormalizeOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                bool_wildcard(Some(row.has_stable_daemon_name), facts.has_stable_daemon_name),
                logic::and(
                    bool_wildcard(Some(row.has_explicit_name), facts.has_explicit_name),
                    logic::and(
                        bool_wildcard(row.is_explicit_endpoint_like, facts.is_explicit_endpoint_like),
                        bool_wildcard(row.has_target_host, facts.has_target_host),
                    ),
                ),
            )
        })
        .ok_or_else(|| "bridge server name table has no matching row".to_string())?;
    let source = row.source.clone();
    let normalized_name = mux::mux2_lazy(cmp::eq(source.as_str(), "stable-daemon-name"), (), |_| Some( facts.stable_daemon_name.clone()), |_| None)
        .or(mux::mux2_lazy(cmp::eq(source.as_str(), "explicit-name"), (), |_| Some( facts.explicit_name.clone()), |_| None))
        .or(mux::mux2_lazy(cmp::eq(source.as_str(), "target-host"), (), |_| Some( facts.trimmed_target_host.clone()), |_| None))
        .unwrap_or("Server".to_string());
    Ok(BridgeServerNameNormalizeOutcome {
        source,
        normalized_name,
    })
}

// ---------------------------------------------------------------------------
// 2. Bridge server canonicality score
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerCanonicalScoreRow {
    pub has_relay_device_id: bool,
    pub host_id_matches_device_id: bool,
    pub name_matches_device_name: bool,
    pub score: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerCanonicalScoreInput {
    #[serde(default)]
    pub server_name: String,
    #[serde(default)]
    pub relay_host_id: Option<String>,
    #[serde(default)]
    pub relay_device_id: Option<String>,
    #[serde(default)]
    pub relay_device_name: Option<String>,
    #[serde(default)]
    pub existing_score: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerCanonicalScoreRequest {
    #[serde(default)]
    pub table: Vec<BridgeServerCanonicalScoreRow>,
    pub input: BridgeServerCanonicalScoreInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeServerCanonicalScoreOutcome {
    pub score: i64,
    pub should_store_candidate: bool,
}

#[derive(Debug, Clone)]
struct BridgeServerCanonicalFacts {
    table: Vec<BridgeServerCanonicalScoreRow>,
    has_relay_device_id: bool,
    host_id_matches_device_id: bool,
    name_matches_device_name: bool,
    existing_score: Option<i64>,
}

fn canonical_score_value(facts: &BridgeServerCanonicalFacts) -> Result<BridgeServerCanonicalScoreOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.has_relay_device_id, facts.has_relay_device_id),
                logic::and(
                    cmp::eq(row.host_id_matches_device_id, facts.host_id_matches_device_id),
                    cmp::eq(row.name_matches_device_name, facts.name_matches_device_name),
                ),
            )
        })
        .ok_or_else(|| "bridge canonical score table has no matching row".to_string())?;
    let should_store_candidate = facts
        .existing_score
        .map_or(true, |existing| row.score > existing);
    Ok(BridgeServerCanonicalScoreOutcome {
        score: row.score,
        should_store_candidate,
    })
}

// ---------------------------------------------------------------------------
// 3. Bridge drawer filter mode migration
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDrawerFilterModeRow {
    pub is_object_value: bool,
    #[serde(default)]
    pub mode_token: Option<String>,
    pub include_filter: bool,
    pub resolved_mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDrawerFilterModeInput {
    #[serde(default)]
    pub is_object_value: bool,
    #[serde(default)]
    pub raw_mode: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDrawerFilterModeRequest {
    #[serde(default)]
    pub table: Vec<BridgeDrawerFilterModeRow>,
    pub input: BridgeDrawerFilterModeInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDrawerFilterModeOutcome {
    pub include_filter: bool,
    pub resolved_mode: String,
}

#[derive(Debug, Clone)]
struct BridgeDrawerFilterModeFacts {
    table: Vec<BridgeDrawerFilterModeRow>,
    is_object_value: bool,
    mode_token: String,
}

fn drawer_filter_value(facts: &BridgeDrawerFilterModeFacts) -> Result<BridgeDrawerFilterModeOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.is_object_value, facts.is_object_value),
                string_wildcard(row.mode_token.as_deref(), facts.mode_token.as_str()),
            )
        })
        .ok_or_else(|| "bridge drawer filter mode table has no matching row".to_string())?;
    Ok(BridgeDrawerFilterModeOutcome {
        include_filter: row.include_filter,
        resolved_mode: row.resolved_mode.clone(),
    })
}

// ---------------------------------------------------------------------------
// 4. Bridge default server id resolution
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDefaultServerResolveRow {
    pub has_raw_default_id: bool,
    #[serde(default)]
    pub has_matching_alias_id: Option<bool>,
    #[serde(default)]
    pub has_matching_direct_id: Option<bool>,
    #[serde(default)]
    pub has_unique_legacy_endpoint_match: Option<bool>,
    #[serde(default)]
    pub has_matching_active_endpoint_id: Option<bool>,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDefaultServerResolveInput {
    #[serde(default)]
    pub raw_default_server_id: Option<String>,
    #[serde(default)]
    pub alias_server_id: Option<String>,
    #[serde(default)]
    pub alias_present_in_merged: bool,
    #[serde(default)]
    pub direct_present_in_merged: bool,
    #[serde(default)]
    pub legacy_endpoint_match_count: i64,
    #[serde(default)]
    pub first_legacy_matched_server_id: Option<String>,
    #[serde(default)]
    pub active_endpoint_server_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDefaultServerResolveRequest {
    #[serde(default)]
    pub table: Vec<BridgeDefaultServerResolveRow>,
    pub input: BridgeDefaultServerResolveInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDefaultServerResolveOutcome {
    pub source: String,
    pub default_server_id: Option<String>,
}

#[derive(Debug, Clone)]
struct BridgeDefaultServerResolveFacts {
    table: Vec<BridgeDefaultServerResolveRow>,
    raw_default_id: String,
    alias_server_id: String,
    unique_legacy_server_id: String,
    active_endpoint_server_id: String,
    has_raw_default_id: bool,
    has_matching_alias_id: bool,
    has_matching_direct_id: bool,
    has_unique_legacy_endpoint_match: bool,
    has_matching_active_endpoint_id: bool,
}

fn nonempty_option(value: &str) -> Option<String> {
    mux::mux2_lazy((!value.is_empty()), (), |_| Some( value.to_string()), |_| None)
}

fn default_server_value(
    facts: &BridgeDefaultServerResolveFacts,
) -> Result<BridgeDefaultServerResolveOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                bool_wildcard(Some(row.has_raw_default_id), facts.has_raw_default_id),
                logic::and(
                    bool_wildcard(row.has_matching_alias_id, facts.has_matching_alias_id),
                    logic::and(
                        bool_wildcard(row.has_matching_direct_id, facts.has_matching_direct_id),
                        logic::and(
                            bool_wildcard(
                                row.has_unique_legacy_endpoint_match,
                                facts.has_unique_legacy_endpoint_match,
                            ),
                            bool_wildcard(
                                row.has_matching_active_endpoint_id,
                                facts.has_matching_active_endpoint_id,
                            ),
                        ),
                    ),
                ),
            )
        })
        .ok_or_else(|| "bridge default server table has no matching row".to_string())?;
    let source = row.source.clone();
    let default_server_id = mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux_opt_lazy(mux::mux2_lazy(cmp::eq(source.as_str(), "canonical-alias"), (), |_| Some( nonempty_option(facts.alias_server_id.as_str())), |_| None), |value| Some(value), || {
            mux::mux2_lazy(cmp::eq(source.as_str(), "direct-id"), (), |_| Some( nonempty_option(facts.raw_default_id.as_str())), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy(cmp::eq(source.as_str(), "unique-legacy-endpoint"), (), |_| Some( nonempty_option(facts.unique_legacy_server_id.as_str())), |_| None)
        }), |value| Some(value), || {
            mux::mux2_lazy(cmp::eq(source.as_str(), "active-target-endpoint"), (), |_| Some( nonempty_option(facts.active_endpoint_server_id.as_str())), |_| None)
        })
        .flatten();
    Ok(BridgeDefaultServerResolveOutcome {
        source,
        default_server_id,
    })
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ServerNameNormalizeFacts(BridgeServerNameFacts);

fn chip_classify_server_name(
    _: &BridgeSettingsColdPolicy,
    input: BridgeServerNameNormalizeRequest,
) -> Result<ServerNameNormalizeFacts, String> {
    let explicit_name = input.input.name.trim().to_string();
    let stable_daemon_name = trimmed(input.input.daemon_name.as_deref());
    let trimmed_target_host = input.input.target_host.trim().to_string();
    let has_explicit_name = !explicit_name.is_empty();
    let has_stable_daemon_name = !stable_daemon_name.is_empty();
    let is_explicit_endpoint_like = logic::and(
        has_explicit_name,
        classify_endpoint_like(&explicit_name, &trimmed_target_host),
    );
    let has_target_host = !trimmed_target_host.is_empty();
    Ok(ServerNameNormalizeFacts(BridgeServerNameFacts {
        table: input.table,
        explicit_name,
        stable_daemon_name,
        trimmed_target_host,
        has_stable_daemon_name,
        has_explicit_name,
        is_explicit_endpoint_like,
        has_target_host,
    }))
}

fn chip_decide_server_name(
    _: &BridgeSettingsColdPolicy,
    facts: ServerNameNormalizeFacts,
) -> Result<BridgeServerNameNormalizeOutcome, String> {
    server_name_value(&facts.0)
}

zterm_chips_typed!(
    pub bridge_settings_server_name_normalize_chips,
    CompositeChip< BridgeSettingsColdPolicy, BridgeServerNameNormalizeRequest, BridgeServerNameNormalizeOutcome, >,
    StaticChain::bind_chips(
        "bridge_settings.server_name_normalize",
        "bridge_server_name_normalize_request",
        "bridge_server_name_normalize_outcome",
        [
            Chip::new(
                "classify_bridge_server_name_facts",
                "bridge_server_name_normalize_request",
                "bridge_server_name_facts",
                Effect::Pure,
                chip_classify_server_name,
            ),
            Chip::new(
                "decide_bridge_server_name_source",
                "bridge_server_name_facts",
                "bridge_server_name_normalize_outcome",
                Effect::Pure,
                chip_decide_server_name,
            ),
        ],
    )
);

#[derive(Debug, Clone)]
struct ServerCanonicalFacts(BridgeServerCanonicalFacts);

fn chip_classify_canonical_score(
    _: &BridgeSettingsColdPolicy,
    input: BridgeServerCanonicalScoreRequest,
) -> Result<ServerCanonicalFacts, String> {
    let relay_device_id = trimmed(input.input.relay_device_id.as_deref());
    let relay_host_id = trimmed(input.input.relay_host_id.as_deref());
    let stable_name = trimmed(input.input.relay_device_name.as_deref());
    let has_relay_device_id = !relay_device_id.is_empty();
    let host_id_matches_device_id = logic::and(
        has_relay_device_id,
        cmp::eq(relay_host_id.as_str(), relay_device_id.as_str()),
    );
    let name_matches_device_name = logic::and(
        !stable_name.is_empty(),
        cmp::eq(input.input.server_name.trim(), stable_name.as_str()),
    );
    Ok(ServerCanonicalFacts(BridgeServerCanonicalFacts {
        table: input.table,
        has_relay_device_id,
        host_id_matches_device_id,
        name_matches_device_name,
        existing_score: input.input.existing_score,
    }))
}

fn chip_decide_canonical_score(
    _: &BridgeSettingsColdPolicy,
    facts: ServerCanonicalFacts,
) -> Result<BridgeServerCanonicalScoreOutcome, String> {
    canonical_score_value(&facts.0)
}

zterm_chips_typed!(
    pub bridge_settings_server_canonical_score_chips,
    CompositeChip< BridgeSettingsColdPolicy, BridgeServerCanonicalScoreRequest, BridgeServerCanonicalScoreOutcome, >,
    StaticChain::bind_chips(
        "bridge_settings.server_canonical_score",
        "bridge_server_canonical_score_request",
        "bridge_server_canonical_score_outcome",
        [
            Chip::new(
                "classify_bridge_server_canonical_facts",
                "bridge_server_canonical_score_request",
                "bridge_server_canonical_facts",
                Effect::Pure,
                chip_classify_canonical_score,
            ),
            Chip::new(
                "decide_bridge_server_canonical_score",
                "bridge_server_canonical_facts",
                "bridge_server_canonical_score_outcome",
                Effect::Pure,
                chip_decide_canonical_score,
            ),
        ],
    )
);

#[derive(Debug, Clone)]
struct DrawerFilterFacts(BridgeDrawerFilterModeFacts);

fn chip_classify_drawer_filter(
    _: &BridgeSettingsColdPolicy,
    input: BridgeDrawerFilterModeRequest,
) -> Result<DrawerFilterFacts, String> {
    let raw_mode = input.input.raw_mode.unwrap_or_default();
    let known = logic::or(
        cmp::eq(raw_mode.as_str(), "only-master"),
        logic::or(
            cmp::eq(raw_mode.as_str(), "hide-worker"),
            logic::or(
                cmp::eq(raw_mode.as_str(), "hide-subagent"),
                cmp::eq(raw_mode.as_str(), "all"),
            ),
        ),
    );
    let mode_token = mux::mux2_lazy(known, (), |_| raw_mode, |_| "unknown".to_string());
    Ok(DrawerFilterFacts(BridgeDrawerFilterModeFacts {
        table: input.table,
        is_object_value: input.input.is_object_value,
        mode_token,
    }))
}

fn chip_decide_drawer_filter(
    _: &BridgeSettingsColdPolicy,
    facts: DrawerFilterFacts,
) -> Result<BridgeDrawerFilterModeOutcome, String> {
    drawer_filter_value(&facts.0)
}

zterm_chips_typed!(
    pub bridge_settings_drawer_filter_mode_chips,
    CompositeChip< BridgeSettingsColdPolicy, BridgeDrawerFilterModeRequest, BridgeDrawerFilterModeOutcome, >,
    StaticChain::bind_chips(
        "bridge_settings.drawer_filter_mode",
        "bridge_drawer_filter_mode_request",
        "bridge_drawer_filter_mode_outcome",
        [
            Chip::new(
                "classify_bridge_drawer_filter_mode_facts",
                "bridge_drawer_filter_mode_request",
                "bridge_drawer_filter_mode_facts",
                Effect::Pure,
                chip_classify_drawer_filter,
            ),
            Chip::new(
                "decide_bridge_drawer_filter_mode",
                "bridge_drawer_filter_mode_facts",
                "bridge_drawer_filter_mode_outcome",
                Effect::Pure,
                chip_decide_drawer_filter,
            ),
        ],
    )
);

#[derive(Debug, Clone)]
struct DefaultServerFacts(BridgeDefaultServerResolveFacts);

fn chip_classify_default_server(
    _: &BridgeSettingsColdPolicy,
    input: BridgeDefaultServerResolveRequest,
) -> Result<DefaultServerFacts, String> {
    let raw_default_id = trimmed(input.input.raw_default_server_id.as_deref());
    let alias_server_id = trimmed(input.input.alias_server_id.as_deref());
    let unique_legacy_server_id = mux::mux2_lazy(cmp::eq(input.input.legacy_endpoint_match_count, 1), (), |_| Some( trimmed(input.input.first_legacy_matched_server_id.as_deref())), |_| None)
        .unwrap_or_default();
    let active_endpoint_server_id = trimmed(input.input.active_endpoint_server_id.as_deref());
    let has_raw_default_id = !raw_default_id.is_empty();
    Ok(DefaultServerFacts(BridgeDefaultServerResolveFacts {
        table: input.table,
        has_matching_alias_id: logic::and(
            has_raw_default_id,
            logic::and(
                !alias_server_id.is_empty(),
                input.input.alias_present_in_merged,
            ),
        ),
        has_matching_direct_id: logic::and(has_raw_default_id, input.input.direct_present_in_merged),
        has_unique_legacy_endpoint_match: logic::and(
            has_raw_default_id,
            !unique_legacy_server_id.is_empty(),
        ),
        has_matching_active_endpoint_id: !active_endpoint_server_id.is_empty(),
        has_raw_default_id,
        raw_default_id,
        alias_server_id,
        unique_legacy_server_id,
        active_endpoint_server_id,
    }))
}

fn chip_decide_default_server(
    _: &BridgeSettingsColdPolicy,
    facts: DefaultServerFacts,
) -> Result<BridgeDefaultServerResolveOutcome, String> {
    default_server_value(&facts.0)
}

zterm_chips_typed!(
    pub bridge_settings_default_server_resolve_chips,
    CompositeChip< BridgeSettingsColdPolicy, BridgeDefaultServerResolveRequest, BridgeDefaultServerResolveOutcome, >,
    StaticChain::bind_chips(
        "bridge_settings.default_server_resolve",
        "bridge_default_server_resolve_request",
        "bridge_default_server_resolve_outcome",
        [
            Chip::new(
                "classify_bridge_default_server_resolve_facts",
                "bridge_default_server_resolve_request",
                "bridge_default_server_resolve_facts",
                Effect::Pure,
                chip_classify_default_server,
            ),
            Chip::new(
                "decide_bridge_default_server_id",
                "bridge_default_server_resolve_facts",
                "bridge_default_server_resolve_outcome",
                Effect::Pure,
                chip_decide_default_server,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn name_table() -> Vec<BridgeServerNameNormalizeRow> {
        vec![
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: true,
                has_explicit_name: false,
                is_explicit_endpoint_like: None,
                has_target_host: None,
                source: "stable-daemon-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: true,
                has_explicit_name: true,
                is_explicit_endpoint_like: Some(true),
                has_target_host: None,
                source: "stable-daemon-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: true,
                has_explicit_name: true,
                is_explicit_endpoint_like: Some(false),
                has_target_host: None,
                source: "explicit-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: false,
                has_explicit_name: true,
                is_explicit_endpoint_like: None,
                has_target_host: None,
                source: "explicit-name".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: false,
                has_explicit_name: false,
                is_explicit_endpoint_like: Some(false),
                has_target_host: Some(true),
                source: "target-host".to_string(),
            },
            BridgeServerNameNormalizeRow {
                has_stable_daemon_name: false,
                has_explicit_name: false,
                is_explicit_endpoint_like: Some(false),
                has_target_host: Some(false),
                source: "fallback-server".to_string(),
            },
        ]
    }

    fn score_table() -> Vec<BridgeServerCanonicalScoreRow> {
        vec![
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: true, name_matches_device_name: true, score: 4 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: true, name_matches_device_name: false, score: 3 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: false, name_matches_device_name: true, score: 2 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: true, host_id_matches_device_id: false, name_matches_device_name: false, score: 1 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: false, host_id_matches_device_id: false, name_matches_device_name: true, score: 1 },
            BridgeServerCanonicalScoreRow { has_relay_device_id: false, host_id_matches_device_id: false, name_matches_device_name: false, score: 0 },
        ]
    }

    fn drawer_table() -> Vec<BridgeDrawerFilterModeRow> {
        vec![
            BridgeDrawerFilterModeRow { is_object_value: false, mode_token: None, include_filter: false, resolved_mode: "all".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("only-master".to_string()), include_filter: true, resolved_mode: "only-master".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("hide-worker".to_string()), include_filter: true, resolved_mode: "hide-worker".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("hide-subagent".to_string()), include_filter: true, resolved_mode: "hide-worker".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("all".to_string()), include_filter: true, resolved_mode: "all".to_string() },
            BridgeDrawerFilterModeRow { is_object_value: true, mode_token: Some("unknown".to_string()), include_filter: true, resolved_mode: "all".to_string() },
        ]
    }

    fn default_table() -> Vec<BridgeDefaultServerResolveRow> {
        vec![
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(true), has_matching_direct_id: None, has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: None, source: "canonical-alias".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(true), has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: None, source: "direct-id".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(false), has_unique_legacy_endpoint_match: Some(true), has_matching_active_endpoint_id: None, source: "unique-legacy-endpoint".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(false), has_unique_legacy_endpoint_match: Some(false), has_matching_active_endpoint_id: Some(true), source: "active-target-endpoint".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: true, has_matching_alias_id: Some(false), has_matching_direct_id: Some(false), has_unique_legacy_endpoint_match: Some(false), has_matching_active_endpoint_id: Some(false), source: "none".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: false, has_matching_alias_id: None, has_matching_direct_id: None, has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: Some(true), source: "active-target-endpoint".to_string() },
            BridgeDefaultServerResolveRow { has_raw_default_id: false, has_matching_alias_id: None, has_matching_direct_id: None, has_unique_legacy_endpoint_match: None, has_matching_active_endpoint_id: Some(false), source: "none".to_string() },
        ]
    }

    #[test]
    fn server_name_prefers_stable_daemon_name_and_honors_table_swap() {
        let run = |table| bridge_settings_server_name_normalize_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeServerNameNormalizeRequest {
                table,
                input: BridgeServerNameNormalizeInput {
                    name: "100.64.0.12:8765".to_string(),
                    target_host: "100.64.0.12".to_string(),
                    daemon_name: Some("MacStudio-Main".to_string()),
                },
            },
        ).unwrap();
        assert_eq!(run(name_table()).normalized_name, "MacStudio-Main");
        let mut swapped = name_table();
        swapped[1].source = "explicit-name".to_string();
        assert_eq!(run(swapped).normalized_name, "100.64.0.12:8765");
    }

    #[test]
    fn canonical_score_handles_existing_score_and_table_swap() {
        let run = |table| bridge_settings_server_canonical_score_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeServerCanonicalScoreRequest {
                table,
                input: BridgeServerCanonicalScoreInput {
                    server_name: "Studio-Box".to_string(),
                    relay_host_id: Some("host-legacy".to_string()),
                    relay_device_id: Some("dev-1".to_string()),
                    relay_device_name: Some("Studio-Box".to_string()),
                    existing_score: Some(3),
                },
            },
        ).unwrap();
        assert_eq!(run(score_table()), BridgeServerCanonicalScoreOutcome { score: 2, should_store_candidate: false });
        let mut swapped = score_table();
        swapped[2].score = 5;
        assert_eq!(run(swapped), BridgeServerCanonicalScoreOutcome { score: 5, should_store_candidate: true });
    }

    #[test]
    fn drawer_filter_migrates_legacy_mode_and_honors_table_swap() {
        let run = |table| bridge_settings_drawer_filter_mode_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeDrawerFilterModeRequest {
                table,
                input: BridgeDrawerFilterModeInput { is_object_value: true, raw_mode: Some("hide-subagent".to_string()) },
            },
        ).unwrap();
        assert_eq!(run(drawer_table()).resolved_mode, "hide-worker");
        let mut swapped = drawer_table();
        swapped[3].resolved_mode = "only-master".to_string();
        assert_eq!(run(swapped).resolved_mode, "only-master");
    }

    #[test]
    fn default_server_resolution_prefers_alias_and_honors_table_swap() {
        let run = |table| bridge_settings_default_server_resolve_chips().run(
            &DEFAULT_BRIDGE_SETTINGS_COLD_POLICY,
            BridgeDefaultServerResolveRequest {
                table,
                input: BridgeDefaultServerResolveInput {
                    raw_default_server_id: Some("10.0.0.8:8765".to_string()),
                    alias_server_id: None,
                    alias_present_in_merged: false,
                    direct_present_in_merged: false,
                    legacy_endpoint_match_count: 1,
                    first_legacy_matched_server_id: Some("10.0.0.8:8765::daemon:host-8".to_string()),
                    active_endpoint_server_id: Some("100.64.0.1:8765::daemon:host-ts".to_string()),
                },
            },
        ).unwrap();
        let outcome = run(default_table());
        assert_eq!(outcome.source, "unique-legacy-endpoint");
        assert_eq!(outcome.default_server_id.as_deref(), Some("10.0.0.8:8765::daemon:host-8"));
        let mut swapped = default_table();
        swapped[2].source = "active-target-endpoint".to_string();
        let swapped_outcome = run(swapped);
        assert_eq!(swapped_outcome.source, "active-target-endpoint");
        assert_eq!(swapped_outcome.default_server_id.as_deref(), Some("100.64.0.1:8765::daemon:host-ts"));
    }
}
