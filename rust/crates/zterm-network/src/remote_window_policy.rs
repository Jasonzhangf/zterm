// @chip:circuit-pure
//! Pure remote-window capability and shared-group policy (`window.*`).
//!
//! Migrated from `packages/shared/src/remote-window/stream-capability.ts` and
//! `packages/shared/src/workspace/group-sync.ts`. Zero IO: Storage/JSON history
//! persistence and display formatting stay in the TypeScript shell; host
//! capability, catalog projection, group prompt ordering, member diffing and
//! live group-sync selection all evaluate through `pipeline_runtime` cold tables
//! and chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::logic;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashSet;

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostCapabilityRule {
    pub id: &'static str,
    /// Facts order: [healthDenied, healthAvailable, relayUnavailable, relayOnline, legacyDesktop, noMediaEvidence]
    pub when: [Option<bool>; 6],
    pub enabled: bool,
}

// @table:decisions object=HostStreamCapability module=zterm_network
pub const HOST_STREAM_CAPABILITY_RULES: &[HostCapabilityRule] = &[
    HostCapabilityRule {
        id: "healthDenied",
        when: [Some(true), None, None, None, None, None],
        enabled: false,
    },
    HostCapabilityRule {
        id: "healthAvailable",
        when: [None, Some(true), None, None, None, None],
        enabled: true,
    },
    HostCapabilityRule {
        id: "relayUnavailable",
        when: [None, None, Some(true), None, None, None],
        enabled: false,
    },
    HostCapabilityRule {
        id: "relayOnline",
        when: [None, None, None, Some(true), None, None],
        enabled: true,
    },
    HostCapabilityRule {
        id: "legacyDesktop",
        when: [None, None, None, None, Some(true), None],
        enabled: true,
    },
    HostCapabilityRule {
        id: "noMediaEvidence",
        when: [None, None, None, None, None, Some(true)],
        enabled: false,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostStreamCatalogTransitionRule {
    pub from: &'static str,
    pub op: &'static str,
    pub to: &'static str,
}

// @table:decisions object=HostStreamCatalog module=zterm_network
pub const HOST_STREAM_CATALOG_TRANSITIONS: &[HostStreamCatalogTransitionRule] = &[
    HostStreamCatalogTransitionRule { from: "discoverable", op: "mediaUnavailable", to: "unavailable" },
    HostStreamCatalogTransitionRule { from: "discoverable", op: "catalogPending", to: "checking" },
    HostStreamCatalogTransitionRule { from: "discoverable", op: "catalogFailed", to: "failed" },
    HostStreamCatalogTransitionRule { from: "discoverable", op: "catalogEmpty", to: "empty" },
    HostStreamCatalogTransitionRule { from: "discoverable", op: "targetsObserved", to: "ready" },
    HostStreamCatalogTransitionRule { from: "discoverable", op: "catalogUnrequested", to: "discoverable" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostStreamCatalogOperationRule {
    pub op: &'static str,
    pub allowed_states: &'static [&'static str],
    pub disabled_reason: &'static str,
}

// @table:decisions object=HostStreamCatalogOperation module=zterm_network
pub const HOST_STREAM_CATALOG_OPERATIONS: &[HostStreamCatalogOperationRule] = &[
    HostStreamCatalogOperationRule {
        op: "readCatalog",
        allowed_states: &["discoverable", "failed", "empty", "ready"],
        disabled_reason: "catalog_unavailable_or_loading",
    },
    HostStreamCatalogOperationRule {
        op: "startStream",
        allowed_states: &["ready"],
        disabled_reason: "current_catalog_has_no_selectable_targets",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GroupPriorityRule {
    pub kind: &'static str,
    pub suggested: bool,
    pub rank: u32,
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_network
pub const GROUP_PRIORITY_RULES: &[GroupPriorityRule] = &[
    GroupPriorityRule { kind: "app-group", suggested: false, rank: 0 },
    GroupPriorityRule { kind: "app-group", suggested: true, rank: 1 },
    GroupPriorityRule { kind: "standalone-app", suggested: false, rank: 2 },
    GroupPriorityRule { kind: "display", suggested: false, rank: 3 },
    GroupPriorityRule { kind: "standalone-app", suggested: true, rank: 4 },
    GroupPriorityRule { kind: "display", suggested: true, rank: 5 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GroupSyncRule {
    pub mode: &'static str,
    pub replace_with_incoming: bool,
    pub drop_removed: bool,
    pub preserve_existing_on_add: bool,
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_network
pub const GROUP_SYNC_RULES: &[GroupSyncRule] = &[
    GroupSyncRule {
        mode: "accept-supported-group",
        replace_with_incoming: true,
        drop_removed: true,
        preserve_existing_on_add: false,
    },
    GroupSyncRule {
        mode: "live-sync",
        replace_with_incoming: false,
        drop_removed: true,
        preserve_existing_on_add: true,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct RemoteWindowPolicyColdPolicy {
    pub host_capability_rules: &'static [HostCapabilityRule],
    pub catalog_transitions: &'static [HostStreamCatalogTransitionRule],
    pub catalog_operations: &'static [HostStreamCatalogOperationRule],
    pub group_priority_rules: &'static [GroupPriorityRule],
    pub group_sync_rules: &'static [GroupSyncRule],
}

pub const DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY: RemoteWindowPolicyColdPolicy =
    RemoteWindowPolicyColdPolicy {
        host_capability_rules: HOST_STREAM_CAPABILITY_RULES,
        catalog_transitions: HOST_STREAM_CATALOG_TRANSITIONS,
        catalog_operations: HOST_STREAM_CATALOG_OPERATIONS,
        group_priority_rules: GROUP_PRIORITY_RULES,
        group_sync_rules: GROUP_SYNC_RULES,
    };

// ---------------------------------------------------------------------------
// Host stream capability
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRelayAppInput {
    #[serde(default)]
    pub app_id: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub capabilities: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStreamCapabilityInput {
    #[serde(default)]
    pub platform: Option<String>,
    #[serde(default)]
    pub daemon_version: Option<String>,
    #[serde(default)]
    pub relay_apps: Option<Vec<HostRelayAppInput>>,
    #[serde(default)]
    pub health_media_available: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStreamCapabilityFacts {
    pub health_denied: bool,
    pub health_available: bool,
    pub relay_unavailable: bool,
    pub relay_online: bool,
    pub legacy_desktop: bool,
    pub no_media_evidence: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostStreamCapabilityOutcome {
    pub enabled: bool,
}

fn chip_classify_host_capability(
    _cold: &RemoteWindowPolicyColdPolicy,
    input: HostStreamCapabilityInput,
) -> Result<HostStreamCapabilityFacts, String> {
    let apps = input.relay_apps.unwrap_or_default();
    let media_app = apps.into_iter().find(|app| {
        logic::or(
            app.app_id.as_deref() == Some("zterm-media"),
            app.capabilities
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .any(|capability| capability == "remote-window-stream"),
        )
    });
    let status = media_app.as_ref().and_then(|app| app.status.as_deref());
    let platform = input.platform.unwrap_or_default().trim().to_lowercase();
    let version = input.daemon_version.unwrap_or_default().trim().to_lowercase();
    Ok(HostStreamCapabilityFacts {
        health_denied: input.health_media_available == Some(false),
        health_available: input.health_media_available == Some(true),
        relay_unavailable: logic::and(media_app.is_some(), status != Some("online")),
        relay_online: status == Some("online"),
        legacy_desktop: logic::and(
            !version.starts_with("lite-"),
            logic::any(&[
                platform.starts_with("darwin"),
                platform.starts_with("macos"),
                platform == "mac",
                platform.starts_with("mac "),
                platform.starts_with("win32"),
                platform.starts_with("windows"),
                platform == "win",
            ]),
        ),
        no_media_evidence: true,
    })
}

fn chip_decide_host_capability(
    cold: &RemoteWindowPolicyColdPolicy,
    facts: HostStreamCapabilityFacts,
) -> Result<HostStreamCapabilityOutcome, String> {
    let fact_vector = [
        facts.health_denied,
        facts.health_available,
        facts.relay_unavailable,
        facts.relay_online,
        facts.legacy_desktop,
        facts.no_media_evidence,
    ];
    let enabled = cold
        .host_capability_rules
        .iter()
        .find(|rule| {
            rule.when
                .iter()
                .zip(fact_vector.iter())
                .all(|(expected, actual)| expected.map_or(true, |want| want == *actual))
        })
        .map(|rule| rule.enabled)
        .unwrap_or(false);
    Ok(HostStreamCapabilityOutcome { enabled })
}

#[compile_chips(typed)]
pub fn host_stream_capability_chips(
) -> impl CompositeChip<RemoteWindowPolicyColdPolicy, HostStreamCapabilityInput, HostStreamCapabilityOutcome> {
    StaticChain::bind_chips(
        "window.stream_capability",
        "host_capability_input",
        "host_capability_outcome",
        [
            Chip::new(
                "classify_host_capability",
                "host_capability_input",
                "host_capability_facts",
                Effect::Pure,
                chip_classify_host_capability,
            ),
            Chip::new(
                "decide_host_capability",
                "host_capability_facts",
                "host_capability_outcome",
                Effect::Pure,
                chip_decide_host_capability,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Stream catalog projection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamCatalogInput {
    #[serde(default)]
    pub available: Option<bool>,
    #[serde(default)]
    pub loading: Option<bool>,
    #[serde(default)]
    pub failed: Option<bool>,
    #[serde(default)]
    pub target_count: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamCatalogFacts {
    pub media_unavailable: bool,
    pub catalog_pending: bool,
    pub catalog_failed: bool,
    pub catalog_empty: bool,
    pub targets_observed: bool,
    pub catalog_unrequested: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamCatalogOutcome {
    pub state: String,
    pub available_operations: Vec<String>,
}

fn chip_classify_stream_catalog(
    _cold: &RemoteWindowPolicyColdPolicy,
    input: StreamCatalogInput,
) -> Result<StreamCatalogFacts, String> {
    Ok(StreamCatalogFacts {
        media_unavailable: input.available != Some(true),
        catalog_pending: input.loading == Some(true),
        catalog_failed: input.failed == Some(true),
        catalog_empty: input.target_count == Some(0.0),
        targets_observed: input.target_count.unwrap_or(0.0) > 0.0,
        catalog_unrequested: input.target_count.is_none(),
    })
}

fn chip_decide_stream_catalog(
    cold: &RemoteWindowPolicyColdPolicy,
    facts: StreamCatalogFacts,
) -> Result<StreamCatalogOutcome, String> {
    let fact_rows = [
        ("mediaUnavailable", facts.media_unavailable),
        ("catalogPending", facts.catalog_pending),
        ("catalogFailed", facts.catalog_failed),
        ("catalogEmpty", facts.catalog_empty),
        ("targetsObserved", facts.targets_observed),
        ("catalogUnrequested", facts.catalog_unrequested),
    ];
    let state = cold
        .catalog_transitions
        .iter()
        .find(|rule| {
            logic::and(
                rule.from == "discoverable",
                fact_rows
                    .iter()
                    .find(|(name, _)| *name == rule.op)
                    .map_or(false, |(_, value)| *value),
            )
        })
        .map(|rule| rule.to.to_string())
        .unwrap_or("discoverable".to_string());
    let available_operations = cold
        .catalog_operations
        .iter()
        .filter(|rule| rule.allowed_states.contains(&state.as_str()))
        .map(|rule| rule.op.to_string())
        .collect();
    Ok(StreamCatalogOutcome { state, available_operations })
}

#[compile_chips(typed)]
pub fn host_stream_catalog_chips(
) -> impl CompositeChip<RemoteWindowPolicyColdPolicy, StreamCatalogInput, StreamCatalogOutcome> {
    StaticChain::bind_chips(
        "window.stream_catalog",
        "stream_catalog_input",
        "stream_catalog_outcome",
        [
            Chip::new(
                "classify_stream_catalog",
                "stream_catalog_input",
                "stream_catalog_facts",
                Effect::Pure,
                chip_classify_stream_catalog,
            ),
            Chip::new(
                "decide_stream_catalog",
                "stream_catalog_facts",
                "stream_catalog_outcome",
                Effect::Pure,
                chip_decide_stream_catalog,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Group prompt ordering
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPromptInput {
    pub group_id: String,
    pub kind: String,
    #[serde(default)]
    pub suggested: Option<bool>,
    #[serde(default)]
    pub subscriber_count: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GroupPromptOrderRequest {
    pub groups: Vec<GroupPromptInput>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroupPromptCandidate {
    pub index: usize,
    pub group_id: String,
    pub rank: u32,
    pub subscriber_count: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GroupPromptCandidates {
    pub candidates: Vec<GroupPromptCandidate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupPromptOrderOutcome {
    pub indices: Vec<usize>,
}

fn chip_classify_group_prompt_candidates(
    cold: &RemoteWindowPolicyColdPolicy,
    request: GroupPromptOrderRequest,
) -> Result<GroupPromptCandidates, String> {
    let mut seen: Vec<String> = Vec::new();
    let mut candidates: Vec<GroupPromptCandidate> = Vec::new();
    for (index, group) in request.groups.into_iter().enumerate() {
        let is_new = logic::and(!group.group_id.is_empty(), !seen.contains(&group.group_id));
        let _ = mux::mux2_lazy(is_new, (), |_| Some( {
            let suggested = group.suggested.unwrap_or(false);
            let rank = cold
                .group_priority_rules
                .iter()
                .find(|rule| logic::and(rule.kind == group.kind, rule.suggested == suggested))
                .map(|rule| rule.rank)
                .unwrap_or(0);
            seen.push(group.group_id.clone());
            candidates.push(GroupPromptCandidate {
                index,
                group_id: group.group_id.clone(),
                rank,
                subscriber_count: group.subscriber_count.unwrap_or(0.0),
            });
        }), |_| None);
    }
    Ok(GroupPromptCandidates { candidates })
}

fn chip_order_group_prompt_candidates(
    _cold: &RemoteWindowPolicyColdPolicy,
    classified: GroupPromptCandidates,
) -> Result<GroupPromptOrderOutcome, String> {
    let mut candidates = classified.candidates;
    candidates.sort_by(|a, b| {
        a.rank
            .cmp(&b.rank)
            .then_with(|| {
                b.subscriber_count
                    .partial_cmp(&a.subscriber_count)
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| a.group_id.cmp(&b.group_id))
    });
    Ok(GroupPromptOrderOutcome {
        indices: candidates.into_iter().map(|candidate| candidate.index).collect(),
    })
}

#[compile_chips(typed)]
pub fn group_prompt_order_chips(
) -> impl CompositeChip<RemoteWindowPolicyColdPolicy, GroupPromptOrderRequest, GroupPromptOrderOutcome> {
    StaticChain::bind_chips(
        "window.group_prompt_order",
        "group_prompt_request",
        "group_prompt_order",
        [
            Chip::new(
                "classify_group_prompt_candidates",
                "group_prompt_request",
                "group_prompt_candidates",
                Effect::Pure,
                chip_classify_group_prompt_candidates,
            ),
            Chip::new(
                "order_group_prompt_candidates",
                "group_prompt_candidates",
                "group_prompt_order",
                Effect::Pure,
                chip_order_group_prompt_candidates,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Group member change detection
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMembersChangedRequest {
    pub current_target_ids: Vec<String>,
    pub next_target_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupMemberSets {
    pub current_set: Vec<String>,
    pub next_set: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupMembersChangedOutcome {
    pub changed: bool,
}

fn clean_target_ids(ids: Vec<String>) -> Vec<String> {
    ids.into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect()
}

fn chip_classify_group_member_sets(
    _cold: &RemoteWindowPolicyColdPolicy,
    request: GroupMembersChangedRequest,
) -> Result<GroupMemberSets, String> {
    Ok(GroupMemberSets {
        current_set: clean_target_ids(request.current_target_ids),
        next_set: clean_target_ids(request.next_target_ids),
    })
}

fn chip_decide_group_members_changed(
    _cold: &RemoteWindowPolicyColdPolicy,
    sets: GroupMemberSets,
) -> Result<GroupMembersChangedOutcome, String> {
    let current_unique: HashSet<&str> = sets.current_set.iter().map(String::as_str).collect();
    let next_unique: HashSet<&str> = sets.next_set.iter().map(String::as_str).collect();
    let changed = logic::or(
        current_unique.len() != next_unique.len(),
        next_unique.iter().any(|id| !current_unique.contains(id)),
    );
    Ok(GroupMembersChangedOutcome { changed })
}

#[compile_chips(typed)]
pub fn group_members_changed_chips(
) -> impl CompositeChip<RemoteWindowPolicyColdPolicy, GroupMembersChangedRequest, GroupMembersChangedOutcome> {
    StaticChain::bind_chips(
        "window.group_members_changed",
        "group_members_changed_request",
        "group_members_changed_outcome",
        [
            Chip::new(
                "classify_group_member_sets",
                "group_members_changed_request",
                "group_member_sets",
                Effect::Pure,
                chip_classify_group_member_sets,
            ),
            Chip::new(
                "decide_group_members_changed",
                "group_member_sets",
                "group_members_changed_outcome",
                Effect::Pure,
                chip_decide_group_members_changed,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Shared group member selection sync
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberSyncRequest {
    pub current_ids: Vec<String>,
    #[serde(default)]
    pub active_id: Option<String>,
    pub incoming_member_ids: Vec<String>,
    pub mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupMemberSyncFacts {
    pub clean_current: Vec<String>,
    pub clean_incoming: Vec<String>,
    pub active_id: Option<String>,
    pub replace_with_incoming: bool,
    pub drop_removed: bool,
    pub accept_changed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberSyncOutcome {
    pub member_ids: Vec<String>,
    pub next_active_id: Option<String>,
    pub removed_ids: Vec<String>,
    pub changed: bool,
}

fn chip_classify_group_member_sync(
    cold: &RemoteWindowPolicyColdPolicy,
    request: GroupMemberSyncRequest,
) -> Result<GroupMemberSyncFacts, String> {
    let rule = cold
        .group_sync_rules
        .iter()
        .find(|rule| rule.mode == request.mode)
        .ok_or_else(|| format!("unknown shared group sync mode: {}", request.mode))?;
    let clean_current = clean_target_ids(request.current_ids);
    let clean_incoming = clean_target_ids(request.incoming_member_ids);
    let accept_changed = logic::or(
        clean_current.len() != clean_incoming.len(),
        clean_current
            .iter()
            .zip(clean_incoming.iter())
            .any(|(current, incoming)| current != incoming),
    );
    Ok(GroupMemberSyncFacts {
        clean_current,
        clean_incoming,
        active_id: request.active_id,
        replace_with_incoming: rule.replace_with_incoming,
        drop_removed: rule.drop_removed,
        accept_changed,
    })
}

fn chip_decide_group_member_sync(
    _cold: &RemoteWindowPolicyColdPolicy,
    facts: GroupMemberSyncFacts,
) -> Result<GroupMemberSyncOutcome, String> {
    let incoming_set: HashSet<&str> = facts.clean_incoming.iter().map(String::as_str).collect();
    let removed_from_current: Vec<String> = facts
        .clean_current
        .iter()
        .filter(|id| !incoming_set.contains(id.as_str()))
        .cloned()
        .collect();

    let accept_next = facts
        .active_id
        .as_ref()
        .filter(|active| incoming_set.contains(active.as_str()))
        .cloned()
        .or(facts.clean_incoming.first().cloned());
    let accept_plan = GroupMemberSyncOutcome {
        member_ids: facts.clean_incoming.clone(),
        next_active_id: accept_next,
        removed_ids: removed_from_current.clone(),
        changed: facts.accept_changed,
    };

    let live_removed = mux::mux2_lazy(facts
        .drop_removed, (), |_| Some( removed_from_current.clone()), |_| None)
        .unwrap_or_default();
    let surviving: Vec<String> = facts
        .clean_current
        .iter()
        .filter(|id| incoming_set.contains(id.as_str()))
        .cloned()
        .collect();
    let live_members = mux::mux2_lazy(facts
        .drop_removed, (), |_| surviving, |_| facts.clean_current.clone());

    let active_removed = facts
        .active_id
        .as_ref()
        .filter(|active| live_removed.contains(active));
    let next_surviving = mux::mux_opt_lazy(active_removed
        .map(|active| {
            let old_index = facts
                .clean_current
                .iter()
                .position(|id| id == active)
                .unwrap_or(facts.clean_current.len());
            facts
                .clean_current
                .iter()
                .skip(old_index + 1)
                .find(|id| incoming_set.contains(id.as_str()))
                .cloned()
                .or(live_members.first().cloned())
        }), |value| value, || {
            let needs_fallback = logic::or(
                facts.active_id.is_none(),
                logic::and(
                    facts.drop_removed,
                    !facts
                        .active_id
                        .as_ref()
                        .map(|active| incoming_set.contains(active.as_str()))
                        .unwrap_or(false),
                ),
            );
            mux::mux2_lazy(needs_fallback, (), |_| live_members.first().cloned(), |_| facts.active_id.clone())
        });
    let live_plan = GroupMemberSyncOutcome {
        member_ids: live_members,
        next_active_id: next_surviving,
        removed_ids: live_removed.clone(),
        changed: !live_removed.is_empty(),
    };

    Ok(mux::mux2_lazy(facts
        .replace_with_incoming, (), |_| accept_plan.clone(), |_| live_plan))
}

#[compile_chips(typed)]
pub fn group_member_sync_chips(
) -> impl CompositeChip<RemoteWindowPolicyColdPolicy, GroupMemberSyncRequest, GroupMemberSyncOutcome> {
    StaticChain::bind_chips(
        "window.group_member_sync",
        "group_member_sync_request",
        "group_member_sync_outcome",
        [
            Chip::new(
                "classify_group_member_sync",
                "group_member_sync_request",
                "group_member_sync_facts",
                Effect::Pure,
                chip_classify_group_member_sync,
            ),
            Chip::new(
                "decide_group_member_sync",
                "group_member_sync_facts",
                "group_member_sync_outcome",
                Effect::Pure,
                chip_decide_group_member_sync,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Public convenience wrappers (used by wasm dispatch and tests)
// ---------------------------------------------------------------------------

pub fn resolve_host_stream_capability(
    input: HostStreamCapabilityInput,
) -> Result<HostStreamCapabilityOutcome, String> {
    host_stream_capability_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, input)
}

pub fn project_host_stream_catalog(input: StreamCatalogInput) -> Result<StreamCatalogOutcome, String> {
    host_stream_catalog_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, input)
}

pub fn order_supported_groups(
    request: GroupPromptOrderRequest,
) -> Result<GroupPromptOrderOutcome, String> {
    group_prompt_order_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, request)
}

pub fn have_group_members_changed(
    request: GroupMembersChangedRequest,
) -> Result<GroupMembersChangedOutcome, String> {
    group_members_changed_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, request)
}

pub fn sync_shared_group_member_selection(
    request: GroupMemberSyncRequest,
) -> Result<GroupMemberSyncOutcome, String> {
    group_member_sync_chips().run(&DEFAULT_REMOTE_WINDOW_POLICY_COLD_POLICY, request)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capability_gates_follow_ordered_rules() {
        let darwin = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("darwin".into()),
            daemon_version: Some("0.1.6".into()),
            relay_apps: None,
            health_media_available: None,
        })
        .unwrap();
        assert!(darwin.enabled);
        let lite = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("darwin".into()),
            daemon_version: Some("lite-0.1.6".into()),
            relay_apps: None,
            health_media_available: None,
        })
        .unwrap();
        assert!(!lite.enabled);
        let offline = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("darwin".into()),
            daemon_version: Some("0.1.6".into()),
            relay_apps: Some(vec![HostRelayAppInput {
                app_id: Some("zterm-media".into()),
                status: Some("offline".into()),
                capabilities: None,
            }]),
            health_media_available: None,
        })
        .unwrap();
        assert!(!offline.enabled);
        for desktop_platform in ["macos", "macOS arm64", "mac", "mac arm64", "win32", "windows", "Windows x64", "win"] {
            let outcome = resolve_host_stream_capability(HostStreamCapabilityInput {
                platform: Some(desktop_platform.into()),
                daemon_version: Some("0.1.6".into()),
                relay_apps: None,
                health_media_available: None,
            })
            .unwrap();
            assert!(outcome.enabled, "expected desktop platform enabled: {desktop_platform}");
        }
        for non_desktop_platform in ["linux", "ubuntu", "openwrt"] {
            let outcome = resolve_host_stream_capability(HostStreamCapabilityInput {
                platform: Some(non_desktop_platform.into()),
                daemon_version: Some("0.1.6".into()),
                relay_apps: None,
                health_media_available: None,
            })
            .unwrap();
            assert!(!outcome.enabled, "expected non-desktop platform disabled: {non_desktop_platform}");
        }
        let lite_windows = resolve_host_stream_capability(HostStreamCapabilityInput {
            platform: Some("Windows x64".into()),
            daemon_version: Some("lite-0.1.6".into()),
            relay_apps: None,
            health_media_available: None,
        })
        .unwrap();
        assert!(!lite_windows.enabled);
    }

    #[test]
    fn catalog_projection_matches_state_machine() {
        let ready = project_host_stream_catalog(StreamCatalogInput {
            available: Some(true),
            loading: None,
            failed: None,
            target_count: Some(2.0),
        })
        .unwrap();
        assert_eq!(ready.state, "ready");
        assert_eq!(ready.available_operations, vec!["readCatalog", "startStream"]);
        let unavailable = project_host_stream_catalog(StreamCatalogInput {
            available: Some(false),
            loading: Some(true),
            failed: None,
            target_count: Some(1.0),
        })
        .unwrap();
        assert_eq!(unavailable.state, "unavailable");
        assert!(unavailable.available_operations.is_empty());
    }

    #[test]
    fn group_order_ranks_by_priority_subscribers_and_id() {
        let outcome = order_supported_groups(GroupPromptOrderRequest {
            groups: vec![
                GroupPromptInput { group_id: "display".into(), kind: "display".into(), suggested: None, subscriber_count: Some(3.0) },
                GroupPromptInput { group_id: "active".into(), kind: "app-group".into(), suggested: None, subscriber_count: Some(1.0) },
                GroupPromptInput { group_id: "suggested".into(), kind: "app-group".into(), suggested: Some(true), subscriber_count: Some(0.0) },
                GroupPromptInput { group_id: "active".into(), kind: "app-group".into(), suggested: None, subscriber_count: Some(1.0) },
            ],
        })
        .unwrap();
        assert_eq!(outcome.indices, vec![1, 2, 0]);
    }

    #[test]
    fn live_sync_advances_focus_and_preserves_on_add() {
        let removed = sync_shared_group_member_selection(GroupMemberSyncRequest {
            current_ids: vec!["a".into(), "b".into(), "c".into()],
            active_id: Some("b".into()),
            incoming_member_ids: vec!["a".into(), "c".into()],
            mode: "live-sync".into(),
        })
        .unwrap();
        assert_eq!(removed.member_ids, vec!["a", "c"]);
        assert_eq!(removed.next_active_id.as_deref(), Some("c"));
        assert_eq!(removed.removed_ids, vec!["b"]);
        assert!(removed.changed);
        let added = sync_shared_group_member_selection(GroupMemberSyncRequest {
            current_ids: vec!["a".into()],
            active_id: Some("a".into()),
            incoming_member_ids: vec!["a".into(), "b".into()],
            mode: "live-sync".into(),
        })
        .unwrap();
        assert_eq!(added.member_ids, vec!["a"]);
        assert_eq!(added.next_active_id.as_deref(), Some("a"));
        assert!(!added.changed);
    }
}