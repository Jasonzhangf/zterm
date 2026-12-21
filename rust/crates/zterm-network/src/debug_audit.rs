//! Structured debug audit & `/api/status#networkPolicy` JSON projection.

use crate::config::{active_network_policy, NetworkPolicyPayload, PolicyLockStatus};
use crate::scenario::{canonical_scenarios_metadata, SelectedScenarioPolicy};
use crate::chip_wiring_json;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkPolicyDebugSummary {
    pub policy_version: String,
    pub baseline_commit: String,
    pub lock_status: PolicyLockStatus,
    pub baseline_sha256: String,
    pub active_sha256: String,
    pub override_reason: Option<String>,
    pub scenario_scope: Vec<String>,
    pub rejected_reason: Option<String>,
    pub active_profile: NetworkPolicyPayload,
    pub canonical_scenarios: serde_json::Value,
    pub chip_wiring: serde_json::Value,
}

impl NetworkPolicyDebugSummary {
    pub fn from_active() -> Self {
        let active = active_network_policy();
        Self {
            policy_version: active.policy_version.clone(),
            baseline_commit: active.baseline_commit.clone(),
            lock_status: active.lock_status,
            baseline_sha256: active.baseline_sha256.clone(),
            active_sha256: active.active_sha256.clone(),
            override_reason: active.override_reason.clone(),
            scenario_scope: active.scenario_scope.clone(),
            rejected_reason: active.rejected_reason.clone(),
            active_profile: active.profile,
            canonical_scenarios: canonical_scenarios_metadata(),
            chip_wiring: chip_wiring_json(),
        }
    }
}

pub fn build_status_json() -> serde_json::Value {
    serde_json::to_value(NetworkPolicyDebugSummary::from_active())
        .expect("NetworkPolicyDebugSummary serialization is infallible")
}

#[derive(Debug, Clone, Copy)]
pub struct NetworkStreamDebugContext {
    pub prev_scenario: &'static str,
    pub scenario: &'static str,
    pub path_class: &'static str,
    pub conflict_op: &'static str,
    pub matched_rule: &'static str,
    pub policy_lock: &'static str,
}

impl NetworkStreamDebugContext {
    pub fn from_selected(selected: &SelectedScenarioPolicy) -> Self {
        Self {
            prev_scenario: selected.prev_state.as_str(),
            scenario: selected.next_state.as_str(),
            path_class: selected.path_class.as_str(),
            conflict_op: selected.conflict_op.as_str(),
            matched_rule: selected.rule_id,
            policy_lock: active_network_policy().short_sha256(),
        }
    }
}
