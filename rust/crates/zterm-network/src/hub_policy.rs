// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure File Hub / Clipboard Hub policy (`hub.*`).
//!
//! Migrated from `packages/shared/src/operators/file-hub-chips.ts` and
//! `packages/shared/src/operators/clipboard-hub-chips.ts`.
//! Zero IO: manifest pruning/upsert, clipboard storage/hash/sort and config
//! parsing stay in the TypeScript shell; route selection, storage selection,
//! clipboard filtering and idempotent sync classification evaluate through
//! `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{lut, ring_dedup};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileHubBestRouteRule {
    pub preference: Option<&'static str>,
    pub target_scope: Option<&'static str>,
    pub t2s_available: Option<bool>,
    pub direct_path: Option<&'static str>,
    pub route: &'static str,
    pub label: &'static str,
    pub uses_t2s_hub: bool,
}

// @table:decisions object=FileHubBestRoutePolicy module=zterm_network
pub const FILE_HUB_BEST_ROUTE_RULES: &[FileHubBestRouteRule] = &[
    FileHubBestRouteRule { preference: Some("hub"), target_scope: None, t2s_available: Some(true), direct_path: None, route: "t2s-shared-hub", label: "共享存储中转 (Hub share)", uses_t2s_hub: true },
    FileHubBestRouteRule { preference: Some("t2s"), target_scope: None, t2s_available: Some(true), direct_path: None, route: "t2s-shared-hub", label: "共享存储中转 (Hub share)", uses_t2s_hub: true },
    FileHubBestRouteRule { preference: Some("direct"), target_scope: None, t2s_available: None, direct_path: Some("lan"), route: "direct-lan-p2p", label: "LAN 直传", uses_t2s_hub: false },
    FileHubBestRouteRule { preference: Some("direct"), target_scope: None, t2s_available: None, direct_path: Some("tailscale"), route: "direct-tailscale-p2p", label: "Tailscale 直传", uses_t2s_hub: false },
    FileHubBestRouteRule { preference: Some("direct"), target_scope: None, t2s_available: None, direct_path: None, route: "direct-relay-fallback", label: "Relay 兜底", uses_t2s_hub: false },
    FileHubBestRouteRule { preference: Some("auto"), target_scope: Some("single-online"), t2s_available: None, direct_path: Some("lan"), route: "direct-lan-p2p", label: "LAN 直传", uses_t2s_hub: false },
    FileHubBestRouteRule { preference: Some("auto"), target_scope: Some("multi-or-offline"), t2s_available: Some(true), direct_path: None, route: "t2s-shared-hub", label: "共享存储中转 (Hub share)", uses_t2s_hub: true },
    FileHubBestRouteRule { preference: Some("auto"), target_scope: Some("single-online"), t2s_available: None, direct_path: Some("tailscale"), route: "direct-tailscale-p2p", label: "Tailscale 直传", uses_t2s_hub: false },
    FileHubBestRouteRule { preference: Some("auto"), target_scope: None, t2s_available: Some(true), direct_path: None, route: "t2s-shared-hub", label: "共享存储中转 (Hub share)", uses_t2s_hub: true },
    FileHubBestRouteRule { preference: None, target_scope: None, t2s_available: Some(false), direct_path: Some("tailscale"), route: "direct-tailscale-p2p", label: "Tailscale 直传", uses_t2s_hub: false },
    FileHubBestRouteRule { preference: None, target_scope: None, t2s_available: None, direct_path: None, route: "direct-relay-fallback", label: "Relay 兜底", uses_t2s_hub: false },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileHubStorageSelectionRule {
    pub has_explicit_mount_override: Option<bool>,
    pub has_account_default_device: Option<bool>,
    pub has_registered_storage_device: Option<bool>,
    pub has_local_mount_hint: Option<bool>,
    pub selection: &'static str,
}

// @table:decisions object=FileHubStorageSelectionPolicy module=zterm_network
pub const FILE_HUB_STORAGE_SELECTION_RULES: &[FileHubStorageSelectionRule] = &[
    FileHubStorageSelectionRule { has_explicit_mount_override: Some(true), has_account_default_device: None, has_registered_storage_device: None, has_local_mount_hint: None, selection: "explicit-mount-override" },
    FileHubStorageSelectionRule { has_explicit_mount_override: Some(false), has_account_default_device: Some(true), has_registered_storage_device: None, has_local_mount_hint: None, selection: "configured-storage-device" },
    FileHubStorageSelectionRule { has_explicit_mount_override: Some(false), has_account_default_device: Some(false), has_registered_storage_device: Some(true), has_local_mount_hint: None, selection: "first-registered-storage-device" },
    FileHubStorageSelectionRule { has_explicit_mount_override: Some(false), has_account_default_device: Some(false), has_registered_storage_device: Some(false), has_local_mount_hint: Some(true), selection: "local-mount-hint" },
    FileHubStorageSelectionRule { has_explicit_mount_override: None, has_account_default_device: None, has_registered_storage_device: None, has_local_mount_hint: None, selection: "unconfigured" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClipboardFilterRule {
    pub filter_mode: &'static str,
    pub entry_kind: Option<&'static str>,
    pub include: bool,
}

// @table:decisions object=ClipboardHubFilterPolicy module=zterm_network
pub const CLIPBOARD_FILTER_RULES: &[ClipboardFilterRule] = &[
    ClipboardFilterRule { filter_mode: "mixed-chronological", entry_kind: None, include: true },
    ClipboardFilterRule { filter_mode: "text-only", entry_kind: Some("text"), include: true },
    ClipboardFilterRule { filter_mode: "text-only", entry_kind: Some("image"), include: false },
    ClipboardFilterRule { filter_mode: "images-only", entry_kind: Some("image"), include: true },
    ClipboardFilterRule { filter_mode: "images-only", entry_kind: Some("text"), include: false },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClipboardIdempotentSyncRule {
    pub has_content: bool,
    pub matches_hub_echo: Option<bool>,
    pub matches_last_synced: Option<bool>,
    pub action: &'static str,
}

// @table:decisions object=ClipboardIdempotentSyncPolicy module=zterm_network
pub const CLIPBOARD_IDEMPOTENT_SYNC_RULES: &[ClipboardIdempotentSyncRule] = &[
    ClipboardIdempotentSyncRule { has_content: false, matches_hub_echo: None, matches_last_synced: None, action: "ignore-empty" },
    ClipboardIdempotentSyncRule { has_content: true, matches_hub_echo: Some(true), matches_last_synced: None, action: "ignore-hub-echo" },
    ClipboardIdempotentSyncRule { has_content: true, matches_hub_echo: Some(false), matches_last_synced: Some(true), action: "ignore-duplicate" },
    ClipboardIdempotentSyncRule { has_content: true, matches_hub_echo: Some(false), matches_last_synced: Some(false), action: "publish-to-hub" },
];

#[derive(Debug, Clone, Copy)]
pub struct HubPolicyColdPolicy {
    pub best_routes: &'static [FileHubBestRouteRule],
    pub storage_selections: &'static [FileHubStorageSelectionRule],
    pub clipboard_filters: &'static [ClipboardFilterRule],
    pub clipboard_idempotent_syncs: &'static [ClipboardIdempotentSyncRule],
}

pub const DEFAULT_HUB_COLD_POLICY: HubPolicyColdPolicy = HubPolicyColdPolicy {
    best_routes: FILE_HUB_BEST_ROUTE_RULES,
    storage_selections: FILE_HUB_STORAGE_SELECTION_RULES,
    clipboard_filters: CLIPBOARD_FILTER_RULES,
    clipboard_idempotent_syncs: CLIPBOARD_IDEMPOTENT_SYNC_RULES,
};

// ---------------------------------------------------------------------------
// Wire structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct BestRouteRequest {
    pub preference: Option<String>,
    #[serde(rename = "targetScope")]
    pub target_scope: Option<String>,
    #[serde(rename = "t2sAvailable")]
    pub t2s_available: bool,
    #[serde(rename = "directPath")]
    pub direct_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct BestRouteOutcome {
    pub route: String,
    pub label: String,
    #[serde(rename = "usesT2sHub")]
    pub uses_t2s_hub: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct StorageSelectionRequest {
    #[serde(rename = "hasExplicitMountOverride")]
    pub has_explicit_mount_override: bool,
    #[serde(rename = "hasAccountDefaultDevice")]
    pub has_account_default_device: bool,
    #[serde(rename = "hasRegisteredStorageDevice")]
    pub has_registered_storage_device: bool,
    #[serde(rename = "hasLocalMountHint")]
    pub has_local_mount_hint: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct StorageSelectionOutcome {
    pub selection: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct ClipboardFilterRequest {
    #[serde(rename = "filterMode")]
    pub filter_mode: String,
    #[serde(rename = "entryKind")]
    pub entry_kind: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct ClipboardFilterOutcome {
    pub include: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct ClipboardIdempotentSyncRequest {
    #[serde(rename = "contentHash")]
    pub content_hash: String,
    #[serde(rename = "lastAppliedFromHubHash")]
    pub last_applied_from_hub_hash: Option<String>,
    #[serde(rename = "lastSyncedHash")]
    pub last_synced_hash: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct ClipboardIdempotentSyncOutcome {
    pub action: String,
}

// ---------------------------------------------------------------------------
// Pure policy evaluation
// ---------------------------------------------------------------------------

fn option_matches(rule: Option<&str>, value: Option<&str>) -> bool {
    rule.map(|expected| value == Some(expected)).unwrap_or(true)
}

fn bool_matches(rule: Option<bool>, value: bool) -> bool {
    rule.map(|expected| expected == value).unwrap_or(true)
}

fn route_label(route: &str) -> (&'static str, bool) {
    lut::ordered_rule_decide(
        DEFAULT_HUB_COLD_POLICY.best_routes,
        |rule| rule.route == route,
        |rule| Ok((rule.label, rule.uses_t2s_hub)),
        ("Relay 兜底", false),
    )
    .unwrap_or(("Relay 兜底", false))
}

fn best_route(cold: &HubPolicyColdPolicy, request: &BestRouteRequest) -> BestRouteOutcome {
    let route = lut::ordered_rule_decide(
        cold.best_routes,
        |rule| {
            option_matches(rule.preference, request.preference.as_deref())
                && option_matches(rule.target_scope, request.target_scope.as_deref())
                && bool_matches(rule.t2s_available, request.t2s_available)
                && option_matches(rule.direct_path, request.direct_path.as_deref())
        },
        |rule| Ok(rule.route),
        "direct-relay-fallback",
    )
    .unwrap_or("direct-relay-fallback");
    let (label, uses_t2s_hub) = route_label(route);
    BestRouteOutcome {
        route: route.to_string(),
        label: label.to_string(),
        uses_t2s_hub,
    }
}

fn storage_selection(
    cold: &HubPolicyColdPolicy,
    request: &StorageSelectionRequest,
) -> StorageSelectionOutcome {
    let selection = lut::ordered_rule_decide(
        cold.storage_selections,
        |rule| {
            bool_matches(
                rule.has_explicit_mount_override,
                request.has_explicit_mount_override,
            ) && bool_matches(
                rule.has_account_default_device,
                request.has_account_default_device,
            ) && bool_matches(
                rule.has_registered_storage_device,
                request.has_registered_storage_device,
            ) && bool_matches(rule.has_local_mount_hint, request.has_local_mount_hint)
        },
        |rule| Ok(rule.selection),
        "unconfigured",
    )
    .unwrap_or("unconfigured");
    StorageSelectionOutcome {
        selection: selection.to_string(),
    }
}

fn clipboard_filter(
    cold: &HubPolicyColdPolicy,
    request: &ClipboardFilterRequest,
) -> ClipboardFilterOutcome {
    let include = lut::ordered_rule_decide(
        cold.clipboard_filters,
        |rule| {
            rule.filter_mode == request.filter_mode
                && option_matches(rule.entry_kind, Some(request.entry_kind.as_str()))
        },
        |rule| Ok(rule.include),
        false,
    )
    .unwrap_or(false);
    ClipboardFilterOutcome { include }
}

fn clipboard_idempotent_sync(
    cold: &HubPolicyColdPolicy,
    request: &ClipboardIdempotentSyncRequest,
) -> ClipboardIdempotentSyncOutcome {
    let marker = ring_dedup::idempotent_marker_classify(
        &request.content_hash,
        request.last_applied_from_hub_hash.as_deref(),
        request.last_synced_hash.as_deref(),
    );
    let has_content = marker != ring_dedup::MarkerClass::Empty;
    let matches_hub_echo = marker == ring_dedup::MarkerClass::Echo;
    let matches_last_synced = marker == ring_dedup::MarkerClass::Duplicate;
    let action = lut::ordered_rule_decide(
        cold.clipboard_idempotent_syncs,
        |rule| {
            rule.has_content == has_content
                && bool_matches(rule.matches_hub_echo, matches_hub_echo)
                && bool_matches(rule.matches_last_synced, matches_last_synced)
        },
        |rule| Ok(rule.action),
        "publish-to-hub",
    )
    .unwrap_or("publish-to-hub");
    ClipboardIdempotentSyncOutcome {
        action: action.to_string(),
    }
}

fn prepare_passthrough<R>(_cold: &HubPolicyColdPolicy, request: R) -> Result<R, String> {
    Ok(request)
}

zterm_chips_typed!(
    pub hub_best_route_chips,
    CompositeChip<HubPolicyColdPolicy, BestRouteRequest, BestRouteOutcome>,
    StaticChain::bind_chips(
        "hub.best_route",
        "best_route_request",
        "best_route_outcome",
        [
            Chip::new(
                "prepare_best_route",
                "best_route_request",
                "best_route_facts",
                Effect::Pure,
                prepare_passthrough::<BestRouteRequest>,
            ),
            Chip::new(
                "decide_best_route",
                "best_route_facts",
                "best_route_outcome",
                Effect::Pure,
                chip_decide_best_route,
            ),
        ],
    )
);

fn chip_decide_best_route(
    cold: &HubPolicyColdPolicy,
    request: BestRouteRequest,
) -> Result<BestRouteOutcome, String> {
    Ok(best_route(cold, &request))
}

zterm_chips_typed!(
    pub hub_storage_selection_chips,
    CompositeChip<HubPolicyColdPolicy, StorageSelectionRequest, StorageSelectionOutcome>,
    StaticChain::bind_chips(
        "hub.storage_selection",
        "storage_selection_request",
        "storage_selection_outcome",
        [
            Chip::new(
                "prepare_storage_selection",
                "storage_selection_request",
                "storage_selection_facts",
                Effect::Pure,
                prepare_passthrough::<StorageSelectionRequest>,
            ),
            Chip::new(
                "decide_storage_selection",
                "storage_selection_facts",
                "storage_selection_outcome",
                Effect::Pure,
                chip_decide_storage_selection,
            ),
        ],
    )
);

fn chip_decide_storage_selection(
    cold: &HubPolicyColdPolicy,
    request: StorageSelectionRequest,
) -> Result<StorageSelectionOutcome, String> {
    Ok(storage_selection(cold, &request))
}

zterm_chips_typed!(
    pub hub_clipboard_filter_chips,
    CompositeChip<HubPolicyColdPolicy, ClipboardFilterRequest, ClipboardFilterOutcome>,
    StaticChain::bind_chips(
        "hub.clipboard_filter",
        "clipboard_filter_request",
        "clipboard_filter_outcome",
        [
            Chip::new(
                "prepare_clipboard_filter",
                "clipboard_filter_request",
                "clipboard_filter_facts",
                Effect::Pure,
                prepare_passthrough::<ClipboardFilterRequest>,
            ),
            Chip::new(
                "decide_clipboard_filter",
                "clipboard_filter_facts",
                "clipboard_filter_outcome",
                Effect::Pure,
                chip_decide_clipboard_filter,
            ),
        ],
    )
);

fn chip_decide_clipboard_filter(
    cold: &HubPolicyColdPolicy,
    request: ClipboardFilterRequest,
) -> Result<ClipboardFilterOutcome, String> {
    Ok(clipboard_filter(cold, &request))
}

zterm_chips_typed!(
    pub hub_clipboard_idempotent_sync_chips,
    CompositeChip<HubPolicyColdPolicy, ClipboardIdempotentSyncRequest, ClipboardIdempotentSyncOutcome>,
    StaticChain::bind_chips(
        "hub.clipboard_idempotent_sync",
        "clipboard_idempotent_sync_request",
        "clipboard_idempotent_sync_outcome",
        [
            Chip::new(
                "prepare_clipboard_idempotent_sync",
                "clipboard_idempotent_sync_request",
                "clipboard_idempotent_sync_facts",
                Effect::Pure,
                prepare_passthrough::<ClipboardIdempotentSyncRequest>,
            ),
            Chip::new(
                "decide_clipboard_idempotent_sync",
                "clipboard_idempotent_sync_facts",
                "clipboard_idempotent_sync_outcome",
                Effect::Pure,
                chip_decide_clipboard_idempotent_sync,
            ),
        ],
    )
);

fn chip_decide_clipboard_idempotent_sync(
    cold: &HubPolicyColdPolicy,
    request: ClipboardIdempotentSyncRequest,
) -> Result<ClipboardIdempotentSyncOutcome, String> {
    Ok(clipboard_idempotent_sync(cold, &request))
}
