// @chip:circuit-pure
//! Pure workspace synced-layout policy (`workspace.*`).
//!
//! Migrated from `packages/shared/src/workspace/synced-layout.ts`.
//! Zero IO: Relay client HTTP, draft parsing/validation, SHA-256 hashing,
//! Storage persistence and async chip orchestration stay in the TypeScript shell;
//! atlas grid, host resolution, desktop arrangement, phone pool selection,
//! sync status, upload/download decisions and adaptive stage selection evaluate
//! through `pipeline_runtime` cold tables and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{identity, logic, lut};
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const PHONE_MAX_ACTIVE_STREAM_POOL: u32 = 4;
const HOST_MAX_ATLAS_SLOTS: u32 = 5;

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkspaceAtlasGridRule {
    pub min_slot: u32,
    pub max_slot: u32,
    pub cols: u32,
    pub rows: u32,
}

// @table:decisions object=WorkspaceAtlasGridPolicy module=zterm_network
pub const WORKSPACE_ATLAS_GRID_RULES: &[WorkspaceAtlasGridRule] = &[
    WorkspaceAtlasGridRule { min_slot: 1, max_slot: 4, cols: 2, rows: 2 },
    WorkspaceAtlasGridRule { min_slot: 5, max_slot: 5, cols: 3, rows: 2 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostResolutionPriorityRule {
    pub rank: u32,
    pub field: &'static str,
}

// @table:decisions object=HostResolutionPriorityPolicy module=zterm_network
pub const HOST_RESOLUTION_PRIORITY_RULES: &[HostResolutionPriorityRule] = &[
    HostResolutionPriorityRule { rank: 1, field: "daemonHostId" },
    HostResolutionPriorityRule { rank: 2, field: "deviceId" },
    HostResolutionPriorityRule { rank: 3, field: "hostname" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DesktopArrangementRule {
    pub preference: &'static str,
    pub min_count: u32,
    pub max_count: u32,
    pub arrangement: &'static str,
    pub geometry: &'static str,
}

// @table:decisions object=DesktopArrangementPolicy module=zterm_network
pub const DESKTOP_ARRANGEMENT_RULES: &[DesktopArrangementRule] = &[
    DesktopArrangementRule { preference: "tabs", min_count: 1, max_count: 16, arrangement: "tabs", geometry: "fixed-1x1" },
    DesktopArrangementRule { preference: "columns", min_count: 1, max_count: 16, arrangement: "columns", geometry: "single-row" },
    DesktopArrangementRule { preference: "auto", min_count: 1, max_count: 1, arrangement: "grid", geometry: "square-grid" },
    DesktopArrangementRule { preference: "auto", min_count: 2, max_count: 3, arrangement: "columns", geometry: "single-row" },
    DesktopArrangementRule { preference: "auto", min_count: 4, max_count: 16, arrangement: "grid", geometry: "square-grid" },
    DesktopArrangementRule { preference: "grid", min_count: 1, max_count: 16, arrangement: "grid", geometry: "square-grid" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SyncStatusRule {
    pub has_binding: Option<bool>,
    pub has_cloud: Option<bool>,
    pub local_changed: Option<bool>,
    pub cloud_changed: Option<bool>,
    pub same_content: Option<bool>,
    pub status: &'static str,
}

// @table:decisions object=SyncedLayoutSyncStatusPolicy module=zterm_network
pub const SYNCED_LAYOUT_STATUS_RULES: &[SyncStatusRule] = &[
    SyncStatusRule { has_binding: Some(false), has_cloud: Some(false), local_changed: None, cloud_changed: None, same_content: None, status: "local-only" },
    SyncStatusRule { has_binding: Some(true), has_cloud: Some(false), local_changed: None, cloud_changed: None, same_content: None, status: "cloud-deleted" },
    SyncStatusRule { has_binding: Some(false), has_cloud: Some(true), local_changed: None, cloud_changed: None, same_content: Some(true), status: "synced" },
    SyncStatusRule { has_binding: Some(false), has_cloud: Some(true), local_changed: None, cloud_changed: None, same_content: Some(false), status: "diverged" },
    SyncStatusRule { has_binding: Some(true), has_cloud: Some(true), local_changed: Some(false), cloud_changed: Some(false), same_content: None, status: "synced" },
    SyncStatusRule { has_binding: Some(true), has_cloud: Some(true), local_changed: Some(true), cloud_changed: Some(false), same_content: None, status: "ahead-local" },
    SyncStatusRule { has_binding: Some(true), has_cloud: Some(true), local_changed: Some(false), cloud_changed: Some(true), same_content: None, status: "behind-cloud" },
    SyncStatusRule { has_binding: Some(true), has_cloud: Some(true), local_changed: Some(true), cloud_changed: Some(true), same_content: Some(true), status: "synced" },
    SyncStatusRule { has_binding: Some(true), has_cloud: Some(true), local_changed: Some(true), cloud_changed: Some(true), same_content: Some(false), status: "diverged" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UploadDecisionRule {
    pub has_binding: Option<bool>,
    pub cloud_exists_by_id: Option<bool>,
    pub cloud_exists_by_name: Option<bool>,
    pub needs_conflict_confirm: Option<bool>,
    pub force_overwrite: Option<bool>,
    pub action: &'static str,
}

// @table:decisions object=SyncedLayoutUploadPolicy module=zterm_network
pub const SYNCED_LAYOUT_UPLOAD_RULES: &[UploadDecisionRule] = &[
    UploadDecisionRule { has_binding: Some(true), cloud_exists_by_id: Some(true), cloud_exists_by_name: None, needs_conflict_confirm: Some(false), force_overwrite: None, action: "update-cloud" },
    UploadDecisionRule { has_binding: Some(true), cloud_exists_by_id: Some(true), cloud_exists_by_name: None, needs_conflict_confirm: Some(true), force_overwrite: Some(true), action: "update-cloud" },
    UploadDecisionRule { has_binding: Some(true), cloud_exists_by_id: Some(true), cloud_exists_by_name: None, needs_conflict_confirm: Some(true), force_overwrite: Some(false), action: "confirm-overwrite-cloud" },
    UploadDecisionRule { has_binding: Some(true), cloud_exists_by_id: Some(false), cloud_exists_by_name: Some(false), needs_conflict_confirm: None, force_overwrite: Some(true), action: "create-cloud" },
    UploadDecisionRule { has_binding: Some(true), cloud_exists_by_id: Some(false), cloud_exists_by_name: Some(false), needs_conflict_confirm: None, force_overwrite: Some(false), action: "confirm-recreate-deleted-cloud" },
    UploadDecisionRule { has_binding: None, cloud_exists_by_id: Some(false), cloud_exists_by_name: Some(true), needs_conflict_confirm: None, force_overwrite: Some(true), action: "update-cloud-by-name" },
    UploadDecisionRule { has_binding: None, cloud_exists_by_id: Some(false), cloud_exists_by_name: Some(true), needs_conflict_confirm: None, force_overwrite: Some(false), action: "confirm-replace-same-name" },
    UploadDecisionRule { has_binding: Some(false), cloud_exists_by_id: None, cloud_exists_by_name: Some(false), needs_conflict_confirm: None, force_overwrite: None, action: "create-cloud" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadDecisionRule {
    pub has_local_match: bool,
    pub local_dirty: Option<bool>,
    pub force_overwrite: Option<bool>,
    pub action: &'static str,
}

// @table:decisions object=SyncedLayoutDownloadPolicy module=zterm_network
pub const SYNCED_LAYOUT_DOWNLOAD_RULES: &[DownloadDecisionRule] = &[
    DownloadDecisionRule { has_local_match: false, local_dirty: None, force_overwrite: None, action: "create-local" },
    DownloadDecisionRule { has_local_match: true, local_dirty: Some(false), force_overwrite: None, action: "overwrite-local" },
    DownloadDecisionRule { has_local_match: true, local_dirty: Some(true), force_overwrite: Some(true), action: "overwrite-local" },
    DownloadDecisionRule { has_local_match: true, local_dirty: Some(true), force_overwrite: Some(false), action: "confirm-overwrite-local" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdaptiveStageLayoutRule {
    pub width_class: &'static str,
    pub landscape: Option<bool>,
    pub tiled_eligible: bool,
    pub platform: &'static str,
    pub mode: &'static str,
}

// @table:decisions object=AdaptiveStageLayoutPolicy module=zterm_network
pub const ADAPTIVE_STAGE_LAYOUT_RULES: &[AdaptiveStageLayoutRule] = &[
    AdaptiveStageLayoutRule { width_class: "desktop", landscape: None, tiled_eligible: true, platform: "desktop", mode: "preserve" },
    AdaptiveStageLayoutRule { width_class: "desktop", landscape: None, tiled_eligible: false, platform: "desktop", mode: "preserve" },
    AdaptiveStageLayoutRule { width_class: "tablet", landscape: None, tiled_eligible: true, platform: "tablet", mode: "preserve" },
    AdaptiveStageLayoutRule { width_class: "tablet", landscape: None, tiled_eligible: false, platform: "tablet", mode: "preserve" },
    AdaptiveStageLayoutRule { width_class: "phone", landscape: Some(true), tiled_eligible: true, platform: "phone", mode: "preserve" },
    AdaptiveStageLayoutRule { width_class: "phone", landscape: Some(false), tiled_eligible: true, platform: "phone", mode: "preserve" },
    AdaptiveStageLayoutRule { width_class: "phone", landscape: None, tiled_eligible: false, platform: "phone", mode: "preserve" },
];

#[derive(Debug, Clone, Copy)]
pub struct SyncedLayoutColdPolicy {
    pub atlas_grids: &'static [WorkspaceAtlasGridRule],
    pub host_priority: &'static [HostResolutionPriorityRule],
    pub desktop_arrangements: &'static [DesktopArrangementRule],
    pub sync_statuses: &'static [SyncStatusRule],
    pub upload_actions: &'static [UploadDecisionRule],
    pub download_actions: &'static [DownloadDecisionRule],
    pub adaptive_stages: &'static [AdaptiveStageLayoutRule],
}

pub const DEFAULT_SYNCED_LAYOUT_COLD_POLICY: SyncedLayoutColdPolicy = SyncedLayoutColdPolicy {
    atlas_grids: WORKSPACE_ATLAS_GRID_RULES,
    host_priority: HOST_RESOLUTION_PRIORITY_RULES,
    desktop_arrangements: DESKTOP_ARRANGEMENT_RULES,
    sync_statuses: SYNCED_LAYOUT_STATUS_RULES,
    upload_actions: SYNCED_LAYOUT_UPLOAD_RULES,
    download_actions: SYNCED_LAYOUT_DOWNLOAD_RULES,
    adaptive_stages: ADAPTIVE_STAGE_LAYOUT_RULES,
};

// ---------------------------------------------------------------------------
// Wire structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HostRef {
    #[serde(default)]
    pub daemon_host_id: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub hostname: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtlasGridRequest {
    pub max_slot: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtlasGridOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cols: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostResolveRequest {
    #[serde(default)]
    pub host_ref: HostRef,
    #[serde(default)]
    pub local_hosts: Vec<HostRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostResolveOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_index: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopArrangementRequest {
    pub item_count: f64,
    pub preference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopArrangementOutcome {
    pub arrangement: String,
    pub rows: u32,
    pub cols: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhonePoolRequest {
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub focused_id: String,
    #[serde(default)]
    pub max_active: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhonePoolOutcome {
    pub selected_indices: Vec<usize>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalLayoutBinding {
    #[serde(default)]
    pub last_synced_version: u64,
    #[serde(default)]
    pub last_synced_hash: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudLayoutSnapshot {
    #[serde(default)]
    pub version: u64,
    #[serde(default)]
    pub content_hash: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusRequest {
    pub local_hash: String,
    #[serde(default)]
    pub binding: Option<LocalLayoutBinding>,
    #[serde(default)]
    pub cloud: Option<CloudLayoutSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusOutcome {
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadActionRequest {
    pub has_binding: bool,
    pub cloud_exists_by_id: bool,
    pub cloud_exists_by_name: bool,
    pub status: String,
    pub force_overwrite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadActionOutcome {
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadActionRequest {
    pub has_local_match: bool,
    pub local_dirty: bool,
    pub force_overwrite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadActionOutcome {
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveStageRequest {
    #[serde(default)]
    pub viewport_width: f64,
    #[serde(default)]
    pub viewport_height: f64,
    #[serde(default)]
    pub pane_count: usize,
    #[serde(default)]
    pub saved_quad_layout: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveStageOutcome {
    pub platform: String,
    pub width_class: String,
    pub landscape: bool,
    pub tiled_eligible: bool,
    pub mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quad_layout: Option<String>,
    pub use_saved_split_tree: bool,
    pub tiled_from_quad: bool,
}

// ---------------------------------------------------------------------------
// Branchless pure helpers
// ---------------------------------------------------------------------------

fn atlas_grid(cold: &SyncedLayoutColdPolicy, request: &AtlasGridRequest) -> Option<(u32, u32)> {
    let value = request.max_slot;
    let valid_integer = logic::and(
        logic::and(value.is_finite(), value.fract() == 0.0),
        logic::and(value >= 1.0, value <= HOST_MAX_ATLAS_SLOTS as f64),
    );
    let slot = value as u32;
    mux::mux2_lazy(valid_integer, (), |_| Some( {
            lut::ordered_rule_decide(
                cold.atlas_grids,
                |rule| logic::and(slot >= rule.min_slot, slot <= rule.max_slot),
                |rule| Ok(Some((rule.cols, rule.rows))),
                None,
            )
            .unwrap_or(None)
        }), |_| None)
        .flatten()
}

fn trim_opt(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn normalize_host_ref(host: &HostRef) -> HostRef {
    HostRef {
        daemon_host_id: trim_opt(&host.daemon_host_id),
        device_id: trim_opt(&host.device_id),
        hostname: trim_opt(&host.hostname),
        display_name: trim_opt(&host.display_name),
    }
}

fn host_field_matches(field: &str, ref_value: &Option<String>, host: &HostRef) -> bool {
    let daemon_match = mux::mux2_lazy(logic::and(field == "daemonHostId", ref_value.is_some()), (), |_| {
        host.daemon_host_id
            .as_deref()
            .map(|value| !value.is_empty() && ref_value.as_deref() == Some(value))
            .unwrap_or(false)
    }, |_| false);
    let device_match = mux::mux2_lazy(logic::and(field == "deviceId", ref_value.is_some()), (), |_| {
        host.device_id
            .as_deref()
            .map(|value| !value.is_empty() && ref_value.as_deref() == Some(value))
            .unwrap_or(false)
    }, |_| false);
    let hostname_match = mux::mux2_lazy(logic::and(field == "hostname", ref_value.is_some()), (), |_| {
        let target = ref_value.as_deref().unwrap_or("").trim().to_lowercase();
        host.hostname
            .as_deref()
            .map(|value| !value.is_empty() && identity::key_eq(value, &target))
            .unwrap_or(false)
    }, |_| false);
    logic::or(logic::or(daemon_match, device_match), hostname_match)
}

fn host_resolve(cold: &SyncedLayoutColdPolicy, request: &HostResolveRequest) -> Option<usize> {
    let normalized = normalize_host_ref(&request.host_ref);
    let mut rules = cold.host_priority.to_vec();
    rules.sort_by_key(|rule| rule.rank);
    rules
        .into_iter()
        .find_map(|rule| {
            let field_value = mux::mux2_lazy((rule.field == "daemonHostId"), (), |_| Some( normalized.daemon_host_id.clone()), |_| None)
                .or(mux::mux2_lazy((rule.field == "deviceId"), (), |_| Some( normalized.device_id.clone()), |_| None))
                .or(mux::mux2_lazy((rule.field == "hostname"), (), |_| Some( normalized.hostname.clone()), |_| None))
                .flatten();
            request
                .local_hosts
                .iter()
                .position(|host| host_field_matches(rule.field, &field_value, host))
        })
}

fn desktop_arrangement(
    cold: &SyncedLayoutColdPolicy,
    request: &DesktopArrangementRequest,
) -> DesktopArrangementOutcome {
    let raw = request.item_count.trunc();
    let count = raw.clamp(1.0, 16.0) as u32;
    let matched = lut::ordered_rule_decide(
        cold.desktop_arrangements,
        |candidate| {
            logic::and(
                candidate.preference == request.preference,
                logic::and(count >= candidate.min_count, count <= candidate.max_count),
            )
        },
        |candidate| Ok(*candidate),
        DESKTOP_ARRANGEMENT_RULES[5],
    )
    .unwrap_or(DESKTOP_ARRANGEMENT_RULES[5]);
    let fixed = matched.geometry == "fixed-1x1";
    let single_row = matched.geometry == "single-row";
    let square = matched.geometry == "square-grid";
    let cols = fixed
        .then_some(1u32)
        .or(single_row.then_some(count))
        .or(mux::mux2_lazy(square, (), |_| Some( ((count as f64).sqrt().ceil()) as u32), |_| None))
        .unwrap_or(1);
    let rows = fixed
        .then_some(1u32)
        .or(single_row.then_some(1u32))
        .or(mux::mux2_lazy(square, (), |_| Some( count.div_ceil(cols)), |_| None))
        .unwrap_or(1);
    DesktopArrangementOutcome {
        arrangement: matched.arrangement.to_string(),
        rows,
        cols,
    }
}

fn phone_pool(request: &PhonePoolRequest) -> Vec<usize> {
    let count = request.ids.len();
    let max_active = request.max_active.unwrap_or(PHONE_MAX_ACTIVE_STREAM_POOL) as usize;
    let empty_or_zero = logic::or(count == 0, max_active == 0);
    let all_fit = logic::and(!empty_or_zero, count <= max_active);
    let focus_index = request
        .ids
        .iter()
        .position(|id| *id == request.focused_id)
        .unwrap_or(0);
    let mut chosen: HashSet<usize> = HashSet::new();
    let mut compact: Vec<usize> = Vec::new();
    mux::mux2_lazy((!empty_or_zero), (), |_| Some( {
        chosen.insert(focus_index);
        for offset in 1..count {
            let right = focus_index + offset;
            let left = focus_index.saturating_sub(offset);
            mux::mux2_lazy(logic::and(chosen.len() < max_active, right < count), (), |_| Some( {
                chosen.insert(right);
            }), |_| None);
            mux::mux2_lazy(logic::and(chosen.len() < max_active, focus_index >= offset), (), |_| Some( {
                chosen.insert(left);
            }), |_| None);
        }
        compact = (0..count)
            .filter(|index| chosen.contains(index))
            .collect::<Vec<_>>();
    }), |_| None);
    mux::mux2_lazy(all_fit, (), |_| (0..count).collect::<Vec<_>>(), |_| compact)
}

fn wildcard_matches(rule: Option<bool>, value: bool) -> bool {
    rule.map(|expected| expected == value).unwrap_or(true)
}

fn sync_status(cold: &SyncedLayoutColdPolicy, request: &SyncStatusRequest) -> String {
    let has_binding = request.binding.is_some();
    let has_cloud = request.cloud.is_some();
    let local_changed = request
        .binding
        .as_ref()
        .map(|binding| request.local_hash != binding.last_synced_hash)
        .unwrap_or(false);
    let cloud_changed = request
        .binding
        .as_ref()
        .zip(request.cloud.as_ref())
        .map(|(binding, cloud)| {
            logic::or(
                cloud.version != binding.last_synced_version,
                cloud.content_hash != binding.last_synced_hash,
            )
        })
        .unwrap_or(false);
    let same_content = request
        .cloud
        .as_ref()
        .map(|cloud| request.local_hash == cloud.content_hash)
        .unwrap_or(false);
    lut::ordered_rule_decide(
        cold.sync_statuses,
        |rule| {
            logic::and(
                logic::and(
                    wildcard_matches(rule.has_binding, has_binding),
                    wildcard_matches(rule.has_cloud, has_cloud),
                ),
                logic::and(
                    logic::and(
                        wildcard_matches(rule.local_changed, local_changed),
                        wildcard_matches(rule.cloud_changed, cloud_changed),
                    ),
                    wildcard_matches(rule.same_content, same_content),
                ),
            )
        },
        |rule| Ok(rule.status.to_string()),
        "local-only".to_string(),
    )
    .unwrap_or("local-only".to_string())
}

fn upload_action(cold: &SyncedLayoutColdPolicy, request: &UploadActionRequest) -> String {
    let needs_conflict = logic::or(
        request.status == "behind-cloud",
        request.status == "diverged",
    );
    lut::ordered_rule_decide(
        cold.upload_actions,
        |rule| {
            logic::and(
                logic::and(
                    logic::and(
                        wildcard_matches(rule.has_binding, request.has_binding),
                        wildcard_matches(rule.cloud_exists_by_id, request.cloud_exists_by_id),
                    ),
                    logic::and(
                        wildcard_matches(rule.cloud_exists_by_name, request.cloud_exists_by_name),
                        wildcard_matches(rule.needs_conflict_confirm, needs_conflict),
                    ),
                ),
                wildcard_matches(rule.force_overwrite, request.force_overwrite),
            )
        },
        |rule| Ok(rule.action.to_string()),
        "create-cloud".to_string(),
    )
    .unwrap_or("create-cloud".to_string())
}

fn download_action(cold: &SyncedLayoutColdPolicy, request: &DownloadActionRequest) -> String {
    lut::ordered_rule_decide(
        cold.download_actions,
        |rule| {
            logic::and(
                rule.has_local_match == request.has_local_match,
                logic::and(
                    wildcard_matches(rule.local_dirty, request.local_dirty),
                    wildcard_matches(rule.force_overwrite, request.force_overwrite),
                ),
            )
        },
        |rule| Ok(rule.action.to_string()),
        "create-local".to_string(),
    )
    .unwrap_or("create-local".to_string())
}

fn adaptive_stage(
    cold: &SyncedLayoutColdPolicy,
    request: &AdaptiveStageRequest,
) -> AdaptiveStageOutcome {
    let safe_width = logic::and(
        request.viewport_width.is_finite(),
        request.viewport_width > 0.0,
    )
    .then_some(request.viewport_width)
    .unwrap_or(390.0);
    let safe_height = logic::and(
        request.viewport_height.is_finite(),
        request.viewport_height > 0.0,
    )
    .then_some(request.viewport_height)
    .unwrap_or(844.0);
    let landscape = safe_width > safe_height;
    let desktop = safe_width >= 1024.0;
    let tablet = logic::and(
        !desktop,
        logic::or(
            safe_width >= 768.0,
            logic::and(safe_width >= 600.0, safe_height >= 420.0),
        ),
    );
    let width_class = mux::mux2_lazy(desktop, (), |_| Some( "desktop"), |_| None)
        .or(mux::mux2_lazy(tablet, (), |_| Some( "tablet"), |_| None))
        .unwrap_or("phone");
    let saved_quad = request
        .saved_quad_layout
        .as_deref()
        .filter(|layout| logic::or(*layout == "left", *layout == "bottom"));
    let has_quad = saved_quad.is_some();
    let tiled_eligible = logic::and(has_quad, request.pane_count >= 2);
    let matched = lut::ordered_rule_decide(
        cold.adaptive_stages,
        |candidate| {
            logic::and(
                logic::and(
                    candidate.width_class == width_class,
                    candidate.landscape.map(|value| value == landscape).unwrap_or(true),
                ),
                candidate.tiled_eligible == tiled_eligible,
            )
        },
        |candidate| Ok(*candidate),
        ADAPTIVE_STAGE_LAYOUT_RULES[6],
    )
    .unwrap_or(ADAPTIVE_STAGE_LAYOUT_RULES[6]);
    let is_tiled = matched.mode == "tiled-grid";
    let is_quad_left = matched.mode == "quad-left";
    let is_quad_bottom = matched.mode == "quad-bottom";
    let quad_layout = mux::mux2_lazy(is_tiled, (), |_| Some( None), |_| None)
        .or(mux::mux2_lazy(is_quad_left, (), |_| Some( Some("left".to_string())), |_| None))
        .or(mux::mux2_lazy(is_quad_bottom, (), |_| Some( Some("bottom".to_string())), |_| None))
        .unwrap_or(saved_quad.map(str::to_string));
    let use_saved_split_tree = matched.mode == "preserve" && saved_quad.is_none();
    AdaptiveStageOutcome {
        platform: matched.platform.to_string(),
        width_class: width_class.to_string(),
        landscape,
        tiled_eligible,
        mode: matched.mode.to_string(),
        quad_layout,
        use_saved_split_tree,
        tiled_from_quad: is_tiled,
    }
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

fn prepare_passthrough<C, R>(_cold: &C, request: R) -> Result<R, String> {
    Ok(request)
}

fn chip_prepare_atlas_grid(
    _cold: &SyncedLayoutColdPolicy,
    request: AtlasGridRequest,
) -> Result<AtlasGridRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_atlas_grid(
    cold: &SyncedLayoutColdPolicy,
    request: AtlasGridRequest,
) -> Result<AtlasGridOutcome, String> {
    let grid = atlas_grid(cold, &request);
    Ok(AtlasGridOutcome {
        cols: grid.map(|(cols, _)| cols),
        rows: grid.map(|(_, rows)| rows),
    })
}

#[compile_chips(typed)]
pub fn workspace_atlas_grid_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    AtlasGridRequest,
    AtlasGridOutcome,
> {
    StaticChain::bind_chips(
        "workspace.atlas_grid",
        "atlas_grid_request",
        "atlas_grid_outcome",
        [
            Chip::new(
                "prepare_atlas_grid",
                "atlas_grid_request",
                "atlas_grid_facts",
                Effect::Pure,
                chip_prepare_atlas_grid,
            ),
            Chip::new(
                "decide_atlas_grid",
                "atlas_grid_facts",
                "atlas_grid_outcome",
                Effect::Pure,
                chip_decide_atlas_grid,
            ),
        ],
    )
}

fn chip_prepare_host_resolve(
    _cold: &SyncedLayoutColdPolicy,
    request: HostResolveRequest,
) -> Result<HostResolveRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_host_resolve(
    cold: &SyncedLayoutColdPolicy,
    request: HostResolveRequest,
) -> Result<HostResolveOutcome, String> {
    Ok(HostResolveOutcome {
        host_index: host_resolve(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn workspace_host_resolve_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    HostResolveRequest,
    HostResolveOutcome,
> {
    StaticChain::bind_chips(
        "workspace.host_resolve",
        "host_resolve_request",
        "host_resolve_outcome",
        [
            Chip::new(
                "prepare_host_resolve",
                "host_resolve_request",
                "host_resolve_facts",
                Effect::Pure,
                chip_prepare_host_resolve,
            ),
            Chip::new(
                "decide_host_resolve",
                "host_resolve_facts",
                "host_resolve_outcome",
                Effect::Pure,
                chip_decide_host_resolve,
            ),
        ],
    )
}

fn chip_prepare_desktop_arrangement(
    _cold: &SyncedLayoutColdPolicy,
    request: DesktopArrangementRequest,
) -> Result<DesktopArrangementRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_desktop_arrangement(
    cold: &SyncedLayoutColdPolicy,
    request: DesktopArrangementRequest,
) -> Result<DesktopArrangementOutcome, String> {
    Ok(desktop_arrangement(cold, &request))
}

#[compile_chips(typed)]
pub fn workspace_desktop_arrangement_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    DesktopArrangementRequest,
    DesktopArrangementOutcome,
> {
    StaticChain::bind_chips(
        "workspace.desktop_arrangement",
        "desktop_arrangement_request",
        "desktop_arrangement_outcome",
        [
            Chip::new(
                "prepare_desktop_arrangement",
                "desktop_arrangement_request",
                "desktop_arrangement_facts",
                Effect::Pure,
                chip_prepare_desktop_arrangement,
            ),
            Chip::new(
                "decide_desktop_arrangement",
                "desktop_arrangement_facts",
                "desktop_arrangement_outcome",
                Effect::Pure,
                chip_decide_desktop_arrangement,
            ),
        ],
    )
}

fn chip_prepare_phone_pool(
    _cold: &SyncedLayoutColdPolicy,
    request: PhonePoolRequest,
) -> Result<PhonePoolRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_phone_pool(
    _cold: &SyncedLayoutColdPolicy,
    request: PhonePoolRequest,
) -> Result<PhonePoolOutcome, String> {
    Ok(PhonePoolOutcome {
        selected_indices: phone_pool(&request),
    })
}

#[compile_chips(typed)]
pub fn workspace_phone_pool_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    PhonePoolRequest,
    PhonePoolOutcome,
> {
    StaticChain::bind_chips(
        "workspace.phone_window_pool",
        "phone_pool_request",
        "phone_pool_outcome",
        [
            Chip::new(
                "prepare_phone_pool",
                "phone_pool_request",
                "phone_pool_facts",
                Effect::Pure,
                chip_prepare_phone_pool,
            ),
            Chip::new(
                "decide_phone_pool",
                "phone_pool_facts",
                "phone_pool_outcome",
                Effect::Pure,
                chip_decide_phone_pool,
            ),
        ],
    )
}

fn chip_prepare_sync_status(
    _cold: &SyncedLayoutColdPolicy,
    request: SyncStatusRequest,
) -> Result<SyncStatusRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_sync_status(
    cold: &SyncedLayoutColdPolicy,
    request: SyncStatusRequest,
) -> Result<SyncStatusOutcome, String> {
    Ok(SyncStatusOutcome {
        status: sync_status(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn workspace_sync_status_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    SyncStatusRequest,
    SyncStatusOutcome,
> {
    StaticChain::bind_chips(
        "workspace.sync_status",
        "sync_status_request",
        "sync_status_outcome",
        [
            Chip::new(
                "prepare_sync_status",
                "sync_status_request",
                "sync_status_facts",
                Effect::Pure,
                chip_prepare_sync_status,
            ),
            Chip::new(
                "decide_sync_status",
                "sync_status_facts",
                "sync_status_outcome",
                Effect::Pure,
                chip_decide_sync_status,
            ),
        ],
    )
}

fn chip_prepare_upload_action(
    _cold: &SyncedLayoutColdPolicy,
    request: UploadActionRequest,
) -> Result<UploadActionRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_upload_action(
    cold: &SyncedLayoutColdPolicy,
    request: UploadActionRequest,
) -> Result<UploadActionOutcome, String> {
    Ok(UploadActionOutcome {
        action: upload_action(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn workspace_upload_action_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    UploadActionRequest,
    UploadActionOutcome,
> {
    StaticChain::bind_chips(
        "workspace.upload_action",
        "upload_action_request",
        "upload_action_outcome",
        [
            Chip::new(
                "prepare_upload_action",
                "upload_action_request",
                "upload_action_facts",
                Effect::Pure,
                chip_prepare_upload_action,
            ),
            Chip::new(
                "decide_upload_action",
                "upload_action_facts",
                "upload_action_outcome",
                Effect::Pure,
                chip_decide_upload_action,
            ),
        ],
    )
}

fn chip_prepare_download_action(
    _cold: &SyncedLayoutColdPolicy,
    request: DownloadActionRequest,
) -> Result<DownloadActionRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_download_action(
    cold: &SyncedLayoutColdPolicy,
    request: DownloadActionRequest,
) -> Result<DownloadActionOutcome, String> {
    Ok(DownloadActionOutcome {
        action: download_action(cold, &request),
    })
}

#[compile_chips(typed)]
pub fn workspace_download_action_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    DownloadActionRequest,
    DownloadActionOutcome,
> {
    StaticChain::bind_chips(
        "workspace.download_action",
        "download_action_request",
        "download_action_outcome",
        [
            Chip::new(
                "prepare_download_action",
                "download_action_request",
                "download_action_facts",
                Effect::Pure,
                chip_prepare_download_action,
            ),
            Chip::new(
                "decide_download_action",
                "download_action_facts",
                "download_action_outcome",
                Effect::Pure,
                chip_decide_download_action,
            ),
        ],
    )
}

fn chip_prepare_adaptive_stage(
    _cold: &SyncedLayoutColdPolicy,
    request: AdaptiveStageRequest,
) -> Result<AdaptiveStageRequest, String> {
    prepare_passthrough(_cold, request)
}

fn chip_decide_adaptive_stage(
    cold: &SyncedLayoutColdPolicy,
    request: AdaptiveStageRequest,
) -> Result<AdaptiveStageOutcome, String> {
    Ok(adaptive_stage(cold, &request))
}

#[compile_chips(typed)]
pub fn workspace_adaptive_stage_chips() -> impl CompositeChip<
    SyncedLayoutColdPolicy,
    AdaptiveStageRequest,
    AdaptiveStageOutcome,
> {
    StaticChain::bind_chips(
        "workspace.adaptive_stage",
        "adaptive_stage_request",
        "adaptive_stage_outcome",
        [
            Chip::new(
                "prepare_adaptive_stage",
                "adaptive_stage_request",
                "adaptive_stage_facts",
                Effect::Pure,
                chip_prepare_adaptive_stage,
            ),
            Chip::new(
                "decide_adaptive_stage",
                "adaptive_stage_facts",
                "adaptive_stage_outcome",
                Effect::Pure,
                chip_decide_adaptive_stage,
            ),
        ],
    )
}