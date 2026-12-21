//! `zterm-network`: standalone, zero-IO, chip-compiled, table-wired, SHA-256-locked
//! network connection & streaming policy crate.
//!
//! No dependency on `webrtc`, `tokio`, OS APIs, or UI shells. Every discrete policy
//! decision and scenario transition runs through `appsdk-table-engine` inside
//! `#[compile_chips(typed)]` + `StaticChain::bind_chips`.

pub mod config;
pub mod debug_audit;
pub mod ice_policy;
pub mod pacer_policy;
pub mod route_fsm;
pub mod scenario;

pub use config::{
    active_network_policy, compute_payload_sha256, load_active_network_policy_from_path,
    load_locked_baseline, validate_floor_invariants, ActiveNetworkPolicy, CompactIdrPlan,
    IcePolicyConfig, NetworkPolicyError, NetworkPolicyLockFile, NetworkPolicyOverrideFile,
    NetworkPolicyPayload, PacerPolicyConfig, PolicyLockStatus, ProbePolicyConfig,
    QueuePolicyConfig, StartupPolicyConfig, VtRatePolicyConfig,
};
pub use debug_audit::{build_status_json, NetworkPolicyDebugSummary, NetworkStreamDebugContext};
pub use scenario::{
    chip_classify_network_path, classify_network_path, inspect_scenario_fsm_chips,
    network_scenario_fsm_chips, transition_scenario_policy, NetworkPathClass,
    NetworkPathColdPolicy, NetworkPathFlags, NetworkPathPolicySource, NetworkPathRule,
    PathClassified, ScenarioConflictOp, ScenarioFsmEvent, ScenarioFsmState,
    ScenarioTransitionInput, SelectedScenarioPolicy, DEFAULT_NETWORK_PATH_COLD_POLICY,
    NETWORK_PATH_CLASS_RULES,
};

#[derive(Debug, Clone, Copy)]
pub struct NetworkChipWiringEdge {
    pub from_chip: &'static str,
    pub to_chip: &'static str,
    pub port: &'static str,
    pub circuit_id: &'static str,
}

// Declarative chip-to-chip wiring table across the entire zterm-network policy graph.
// @table:decisions object=NetworkPolicyProfile module=zterm_network
pub const NETWORK_CHIP_WIRING_TABLE: &[NetworkChipWiringEdge] = &[
    NetworkChipWiringEdge {
        from_chip: "classify_network_path",
        to_chip: "transition_scenario_fsm",
        port: "scenario_path_classified",
        circuit_id: "net.scenario.fsm_select",
    },
    NetworkChipWiringEdge {
        from_chip: "transition_scenario_fsm",
        to_chip: "select_scenario_policy_bundle",
        port: "scenario_transitioned",
        circuit_id: "net.scenario.fsm_select",
    },
    NetworkChipWiringEdge {
        from_chip: "classify_network_path",
        to_chip: "select_pacer_policy",
        port: "pacer_path",
        circuit_id: "net.pacer.policy",
    },
    NetworkChipWiringEdge {
        from_chip: "select_pacer_policy",
        to_chip: "compute_pacer_bps",
        port: "pacer_policy",
        circuit_id: "net.pacer.policy",
    },
    NetworkChipWiringEdge {
        from_chip: "classify_ice_candidate",
        to_chip: "schedule_ice_candidate",
        port: "ice_candidate_kind",
        circuit_id: "net.ice.schedule",
    },
    NetworkChipWiringEdge {
        from_chip: "route_transition_request",
        to_chip: "evaluate_route_transition",
        port: "route_transition_decision",
        circuit_id: "net.route.transition",
    },
];

pub fn chip_wiring_json() -> serde_json::Value {
    let edges: Vec<serde_json::Value> = NETWORK_CHIP_WIRING_TABLE
        .iter()
        .map(|edge| {
            serde_json::json!({
                "fromChip": edge.from_chip,
                "toChip": edge.to_chip,
                "port": edge.port,
                "circuitId": edge.circuit_id,
            })
        })
        .collect();
    serde_json::Value::Array(edges)
}

pub fn inspect_network_chips() -> [pipeline_runtime::ontology::Inspection; 4] {
    [
        scenario::inspect_scenario_fsm_chips(),
        route_fsm::inspect_route_chips(),
        ice_policy::inspect_ice_chips(),
        pacer_policy::inspect_pacer_chips(),
    ]
}
