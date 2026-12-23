// @chip:circuit-pure
//! Table-driven Scenario FSM & Policy-Selection wired operator (`net.scenario.fsm_select`).
//!
//! Zero handwritten policy branching:
//! 1. L0 `classify_network_path`: `(effective_relay, lan_direct)` -> `NetworkPathClass`
//! 2. L1 `transition_scenario_fsm`: `(from_state, event, path_class, shared_with_lan,
//!    explicit_lan_primary, is_atlas)` -> `(next_state, conflict_op, transition_rule_id)`
//!    via `@table:transitions object=NetworkScenarioPolicy`
//! 3. L1 `select_scenario_policy_bundle`: `next_state` -> `SelectedScenarioPolicy`
//!    via `@table:decisions object=NetworkPolicyProfile` reading parameters from the locked
//!    `NetworkPolicyPayload` cold slot.

use crate::config::{active_network_policy, CompactIdrPlan, NetworkPolicyPayload};
use appsdk_chip_compiler::compile_chips;
use appsdk_table_engine as table_engine;
use pipeline_runtime::operators::{cmp, mux};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------------------------
// L0 network path classification (shared across scenario, pacer, and QoS chips)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[repr(u8)]
pub enum NetworkPathClass {
    LanDirect,
    WanDirect,
    Relay,
}

impl NetworkPathClass {
    pub fn as_str(self) -> &'static str {
        const NAMES: [&str; 3] = ["lan_direct", "wan_direct", "relay"];
        NAMES[self as usize]
    }
}

#[derive(Debug, Clone, Copy)]
pub struct NetworkPathRule {
    pub effective_relay: Option<bool>,
    pub lan_direct: Option<bool>,
    pub class: NetworkPathClass,
}

// (effective_relay, lan_direct) -> network path class (relay dominates; LAN only when direct)
// @table:decisions object=NetworkScenarioPolicy module=zterm_network
pub const NETWORK_PATH_CLASS_RULES: &[NetworkPathRule] = &[
    NetworkPathRule {
        effective_relay: Some(true),
        lan_direct: None,
        class: NetworkPathClass::Relay,
    },
    NetworkPathRule {
        effective_relay: Some(false),
        lan_direct: Some(true),
        class: NetworkPathClass::LanDirect,
    },
    NetworkPathRule {
        effective_relay: Some(false),
        lan_direct: Some(false),
        class: NetworkPathClass::WanDirect,
    },
];

#[derive(Debug, Clone, Copy)]
pub struct NetworkPathColdPolicy {
    pub rules: &'static [NetworkPathRule],
}

pub const DEFAULT_NETWORK_PATH_COLD_POLICY: NetworkPathColdPolicy = NetworkPathColdPolicy {
    rules: NETWORK_PATH_CLASS_RULES,
};

pub trait NetworkPathPolicySource {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy;
}

impl NetworkPathPolicySource for NetworkPathColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        self
    }
}

pub trait NetworkPathFlags {
    fn effective_relay(&self) -> bool;
    fn lan_direct(&self) -> bool;
}

#[derive(Debug, Clone, Copy)]
pub struct PathClassified<I> {
    pub class: NetworkPathClass,
    pub hot: I,
}

pub fn chip_classify_network_path<C: NetworkPathPolicySource, I: NetworkPathFlags>(
    cold: &C,
    hot: I,
) -> Result<PathClassified<I>, String> {
    let (effective_relay, lan_direct) = (hot.effective_relay(), hot.lan_direct());
    let row = table_engine::find_rule(cold.network_path_policy().rules, |r| {
        r.effective_relay.is_none_or(|v| v == effective_relay)
            && r.lan_direct.is_none_or(|v| v == lan_direct)
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "NETWORK_PATH_CLASS_NO_MATCH".to_string())?;
    Ok(PathClassified {
        class: row.class,
        hot,
    })
}

#[derive(Debug, Clone, Copy)]
struct PathFlags {
    effective_relay: bool,
    lan_direct: bool,
}

impl NetworkPathFlags for PathFlags {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

pub fn classify_network_path(effective_relay: bool, lan_direct: bool) -> NetworkPathClass {
    chip_classify_network_path(
        &DEFAULT_NETWORK_PATH_COLD_POLICY,
        PathFlags {
            effective_relay,
            lan_direct,
        },
    )
    .expect("complete NETWORK_PATH_CLASS_RULES")
    .class
}

// ---------------------------------------------------------------------------------------------
// Scenario FSM states, events, conflict ops & policy slot bundle
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[repr(u8)]
pub enum ScenarioFsmState {
    Idle,
    S1LanSingleFullscreen,
    S2WanDirectFullscreen,
    S3WanSharedWithLan,
    S4WanMultiAppAtlas,
    S5RelayMobileAtlas,
    S6DegradedRecovery,
}

impl ScenarioFsmState {
    pub fn as_str(self) -> &'static str {
        const NAMES: [&str; 7] = [
            "IDLE",
            "S1_LAN_SINGLE_FULLSCREEN",
            "S2_WAN_DIRECT_FULLSCREEN",
            "S3_WAN_SHARED_WITH_LAN",
            "S4_WAN_MULTI_APP_ATLAS",
            "S5_RELAY_MOBILE_ATLAS",
            "S6_DEGRADED_RECOVERY",
        ];
        NAMES[self as usize]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[repr(u8)]
pub enum ScenarioFsmEvent {
    Connect,
    TopologyChanged,
    CongestionDetected,
    RecoveredClean,
    Disconnect,
}

impl ScenarioFsmEvent {
    pub fn as_str(self) -> &'static str {
        const NAMES: [&str; 5] = [
            "CONNECT",
            "TOPOLOGY_CHANGED",
            "CONGESTION_DETECTED",
            "RECOVERED_CLEAN",
            "DISCONNECT",
        ];
        NAMES[self as usize]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
#[repr(u8)]
pub enum ScenarioConflictOp {
    None,
    IsolatedEncoder,
    WanLeadsLanYields,
    ExplicitLanPrimaryLeads,
    RelayLeadsConservative,
    DegradeAndRecoverCompact,
    ResetToIdle,
}

impl ScenarioConflictOp {
    pub fn as_str(self) -> &'static str {
        const NAMES: [&str; 7] = [
            "NONE",
            "ISOLATED_ENCODER",
            "WAN_LEADS_LAN_YIELDS",
            "EXPLICIT_LAN_PRIMARY_LEADS",
            "RELAY_LEADS_CONSERVATIVE",
            "DEGRADE_AND_RECOVER_COMPACT",
            "RESET_TO_IDLE",
        ];
        NAMES[self as usize]
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ScenarioTransitionRule {
    pub from_state: Option<ScenarioFsmState>,
    pub event: ScenarioFsmEvent,
    pub path_class: Option<NetworkPathClass>,
    pub shared_with_lan: Option<bool>,
    pub explicit_lan_primary: Option<bool>,
    pub is_atlas: Option<bool>,
    pub next_state: ScenarioFsmState,
    pub conflict_op: ScenarioConflictOp,
    pub rule_id: &'static str,
}

// Declarative FSM transition table governing scenario selection & multi-client conflict arbitration.
// Evaluated via appsdk_table_engine::decide(Mode::Ordered) inside `transition_scenario_fsm`.
// @table:decisions object=NetworkScenarioPolicy module=zterm_network
pub const SCENARIO_FSM_TRANSITIONS: &[ScenarioTransitionRule] = &[
    // Disconnect from any state returns to Idle
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Disconnect,
        path_class: None,
        shared_with_lan: None,
        explicit_lan_primary: None,
        is_atlas: None,
        next_state: ScenarioFsmState::Idle,
        conflict_op: ScenarioConflictOp::ResetToIdle,
        rule_id: "fsm.disconnect.reset_idle",
    },
    // Congestion from any active state transitions into S6DegradedRecovery
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::CongestionDetected,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S6DegradedRecovery,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.congestion.lan_primary_s6",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::CongestionDetected,
        path_class: None,
        shared_with_lan: None,
        explicit_lan_primary: None,
        is_atlas: None,
        next_state: ScenarioFsmState::S6DegradedRecovery,
        conflict_op: ScenarioConflictOp::DegradeAndRecoverCompact,
        rule_id: "fsm.congestion.enter_s6",
    },
    // Relay mobile / atlas path (dominates when effective_relay=true)
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::Relay),
        shared_with_lan: None,
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S5RelayMobileAtlas,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.connect.relay_lan_primary_s5",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::Relay),
        shared_with_lan: None,
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S5RelayMobileAtlas,
        conflict_op: ScenarioConflictOp::RelayLeadsConservative,
        rule_id: "fsm.connect.relay_s5",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::Relay),
        shared_with_lan: None,
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S5RelayMobileAtlas,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.topology.relay_lan_primary_s5",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::Relay),
        shared_with_lan: None,
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S5RelayMobileAtlas,
        conflict_op: ScenarioConflictOp::RelayLeadsConservative,
        rule_id: "fsm.topology.relay_s5",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::RecoveredClean,
        path_class: Some(NetworkPathClass::Relay),
        shared_with_lan: None,
        explicit_lan_primary: None,
        is_atlas: None,
        next_state: ScenarioFsmState::S5RelayMobileAtlas,
        conflict_op: ScenarioConflictOp::RelayLeadsConservative,
        rule_id: "fsm.recover.relay_s5",
    },
    // WAN direct shared with LAN (conflict arbitration: WAN leads unless explicit_lan_primary)
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.connect.wan_shared_lan_primary_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::WanLeadsLanYields,
        rule_id: "fsm.connect.wan_shared_wan_leads_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.topology.wan_shared_lan_primary_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::WanLeadsLanYields,
        rule_id: "fsm.topology.wan_shared_wan_leads_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::RecoveredClean,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.recover.wan_shared_lan_primary_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::RecoveredClean,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::WanLeadsLanYields,
        rule_id: "fsm.recover.wan_shared_wan_leads_s3",
    },
    // WAN multi-app atlas
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: Some(true),
        next_state: ScenarioFsmState::S4WanMultiAppAtlas,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.connect.wan_atlas_s4",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: Some(true),
        next_state: ScenarioFsmState::S4WanMultiAppAtlas,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.topology.wan_atlas_s4",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::RecoveredClean,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: Some(true),
        next_state: ScenarioFsmState::S4WanMultiAppAtlas,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.recover.wan_atlas_s4",
    },
    // WAN direct single fullscreen
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: Some(false),
        next_state: ScenarioFsmState::S2WanDirectFullscreen,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.connect.wan_fullscreen_s2",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: Some(false),
        next_state: ScenarioFsmState::S2WanDirectFullscreen,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.topology.wan_fullscreen_s2",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::RecoveredClean,
        path_class: Some(NetworkPathClass::WanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: Some(false),
        next_state: ScenarioFsmState::S2WanDirectFullscreen,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.recover.wan_fullscreen_s2",
    },
    // LAN direct (shared with WAN yields unless explicit_lan_primary; otherwise S1 isolated)
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S1LanSingleFullscreen,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.connect.lan_shared_primary_s1",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::WanLeadsLanYields,
        rule_id: "fsm.connect.lan_shared_yields_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::Connect,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: None,
        next_state: ScenarioFsmState::S1LanSingleFullscreen,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.connect.lan_single_s1",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(true),
        is_atlas: None,
        next_state: ScenarioFsmState::S1LanSingleFullscreen,
        conflict_op: ScenarioConflictOp::ExplicitLanPrimaryLeads,
        rule_id: "fsm.topology.lan_shared_primary_s1",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(true),
        explicit_lan_primary: Some(false),
        is_atlas: None,
        next_state: ScenarioFsmState::S3WanSharedWithLan,
        conflict_op: ScenarioConflictOp::WanLeadsLanYields,
        rule_id: "fsm.topology.lan_shared_yields_s3",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::TopologyChanged,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: Some(false),
        explicit_lan_primary: None,
        is_atlas: None,
        next_state: ScenarioFsmState::S1LanSingleFullscreen,
        conflict_op: ScenarioConflictOp::IsolatedEncoder,
        rule_id: "fsm.topology.lan_single_s1",
    },
    ScenarioTransitionRule {
        from_state: None,
        event: ScenarioFsmEvent::RecoveredClean,
        path_class: Some(NetworkPathClass::LanDirect),
        shared_with_lan: None,
        explicit_lan_primary: None,
        is_atlas: None,
        next_state: ScenarioFsmState::S1LanSingleFullscreen,
        conflict_op: ScenarioConflictOp::None,
        rule_id: "fsm.recover.lan_s1",
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PolicySlotKind {
    Lan,
    Wan,
    Relay,
}

#[derive(Debug, Clone, Copy)]
pub struct ScenarioPolicyBundleRule {
    pub state: ScenarioFsmState,
    pub policy_slot: PolicySlotKind,
    pub pacer_bypass: bool,
    pub startup_fps: u32,
    pub policy_bundle_id: &'static str,
}

// Maps each ScenarioFsmState to its authoritative policy bundle slot (zero handwritten match).
// @table:decisions object=NetworkPolicyProfile module=zterm_network
pub const SCENARIO_POLICY_BUNDLE_RULES: &[ScenarioPolicyBundleRule] = &[
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::Idle,
        policy_slot: PolicySlotKind::Wan,
        pacer_bypass: false,
        startup_fps: 30,
        policy_bundle_id: "bundle.idle.wan_safe",
    },
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::S1LanSingleFullscreen,
        policy_slot: PolicySlotKind::Lan,
        pacer_bypass: true,
        startup_fps: 60,
        policy_bundle_id: "bundle.s1.lan_low_latency",
    },
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::S2WanDirectFullscreen,
        policy_slot: PolicySlotKind::Wan,
        pacer_bypass: false,
        startup_fps: 30,
        policy_bundle_id: "bundle.s2.wan_direct_short_vt",
    },
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::S3WanSharedWithLan,
        policy_slot: PolicySlotKind::Wan,
        pacer_bypass: false,
        startup_fps: 30,
        policy_bundle_id: "bundle.s3.wan_leads_shared",
    },
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::S4WanMultiAppAtlas,
        policy_slot: PolicySlotKind::Wan,
        pacer_bypass: false,
        startup_fps: 30,
        policy_bundle_id: "bundle.s4.wan_atlas_compact",
    },
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::S5RelayMobileAtlas,
        policy_slot: PolicySlotKind::Relay,
        pacer_bypass: false,
        startup_fps: 24,
        policy_bundle_id: "bundle.s5.relay_conservative",
    },
    ScenarioPolicyBundleRule {
        state: ScenarioFsmState::S6DegradedRecovery,
        policy_slot: PolicySlotKind::Relay,
        pacer_bypass: false,
        startup_fps: 20,
        policy_bundle_id: "bundle.s6.degraded_compact_idr",
    },
];

#[derive(Debug, Clone, Copy)]
pub struct ScenarioFsmColdPolicy {
    pub path: NetworkPathColdPolicy,
    pub transitions: &'static [ScenarioTransitionRule],
    pub bundles: &'static [ScenarioPolicyBundleRule],
    pub profile: NetworkPolicyPayload,
}

impl NetworkPathPolicySource for ScenarioFsmColdPolicy {
    fn network_path_policy(&self) -> &NetworkPathColdPolicy {
        &self.path
    }
}

pub fn default_scenario_fsm_cold_policy() -> ScenarioFsmColdPolicy {
    ScenarioFsmColdPolicy {
        path: DEFAULT_NETWORK_PATH_COLD_POLICY,
        transitions: SCENARIO_FSM_TRANSITIONS,
        bundles: SCENARIO_POLICY_BUNDLE_RULES,
        profile: active_network_policy().profile,
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ScenarioTransitionInput {
    pub from_state: ScenarioFsmState,
    pub event: ScenarioFsmEvent,
    pub effective_relay: bool,
    pub lan_direct: bool,
    pub shared_with_other_tier: bool,
    pub explicit_lan_primary: bool,
    pub is_atlas: bool,
}

impl NetworkPathFlags for ScenarioTransitionInput {
    fn effective_relay(&self) -> bool {
        self.effective_relay
    }
    fn lan_direct(&self) -> bool {
        self.lan_direct
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ScenarioTransitioned {
    pub prev_state: ScenarioFsmState,
    pub next_state: ScenarioFsmState,
    pub path_class: NetworkPathClass,
    pub conflict_op: ScenarioConflictOp,
    pub rule_id: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SelectedScenarioPolicy {
    pub prev_state: ScenarioFsmState,
    pub next_state: ScenarioFsmState,
    pub path_class: NetworkPathClass,
    pub conflict_op: ScenarioConflictOp,
    pub rule_id: &'static str,
    pub policy_bundle_id: &'static str,
    pub pacer_bypass: bool,
    pub pacer_floor_bps: u64,
    pub vt_window_ms: u32,
    pub compact_idr_plan: CompactIdrPlan,
    pub probe_clean_ticks_required: u8,
    pub startup_fps: u32,
    pub min_queue_frames: usize,
}

fn chip_transition_scenario_fsm(
    cold: &ScenarioFsmColdPolicy,
    classified: PathClassified<ScenarioTransitionInput>,
) -> Result<ScenarioTransitioned, String> {
    let hot = classified.hot;
    let plan = table_engine::decide(
        cold.transitions,
        table_engine::Mode::Ordered,
        |r| {
            r.from_state.is_none_or(|s| s == hot.from_state)
                && r.event == hot.event
                && r.path_class.is_none_or(|p| p == classified.class)
                && r.shared_with_lan.is_none_or(|v| v == hot.shared_with_other_tier)
                && r.explicit_lan_primary
                    .is_none_or(|v| v == hot.explicit_lan_primary)
                && r.is_atlas.is_none_or(|v| v == hot.is_atlas)
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let row = plan
        .first()
        .ok_or_else(|| "SCENARIO_FSM_NO_MATCH".to_string())?;
    Ok(ScenarioTransitioned {
        prev_state: hot.from_state,
        next_state: row.next_state,
        path_class: classified.class,
        conflict_op: row.conflict_op,
        rule_id: row.rule_id,
    })
}

fn chip_select_scenario_policy_bundle(
    cold: &ScenarioFsmColdPolicy,
    tr: ScenarioTransitioned,
) -> Result<SelectedScenarioPolicy, String> {
    let bundle = table_engine::decide(
        cold.bundles,
        table_engine::Mode::Unique,
        |r| r.state == tr.next_state,
        |r| Ok(*r),
    )
    .map_err(str::to_string)?[0];
    let p = cold.profile;
    let is_lan = cmp::eq(bundle.policy_slot, PolicySlotKind::Lan);
    let is_wan = cmp::eq(bundle.policy_slot, PolicySlotKind::Wan);
    let (pacer_floor_bps, is_lan_vt, probe_clean_ticks_required, compact_req_bps) =
        mux::priority_mux(
            [
                (
                    is_lan,
                    (
                        p.pacer.lan_direct_floor_bps,
                        true,
                        p.probe.lan_clean_ticks_required,
                        p.startup.lan_default_bps,
                    ),
                ),
                (
                    is_wan,
                    (
                        p.pacer.wan_direct_floor_bps,
                        false,
                        p.probe.wan_clean_ticks_required,
                        p.startup.wan_default_bps,
                    ),
                ),
            ],
            (
                p.pacer.relay_floor_bps,
                false,
                p.probe.relay_clean_ticks_required,
                p.startup.relay_default_bps,
            ),
        );
    Ok(SelectedScenarioPolicy {
        prev_state: tr.prev_state,
        next_state: tr.next_state,
        path_class: tr.path_class,
        conflict_op: tr.conflict_op,
        rule_id: tr.rule_id,
        policy_bundle_id: bundle.policy_bundle_id,
        pacer_bypass: bundle.pacer_bypass,
        pacer_floor_bps,
        vt_window_ms: p.vt_rate.window_ms(is_lan_vt),
        compact_idr_plan: p.vt_rate.compute_compact_idr_plan(compact_req_bps),
        probe_clean_ticks_required,
        startup_fps: bundle.startup_fps,
        min_queue_frames: p.queue.max_queued_frames,
    })
}

#[compile_chips(typed)]
pub fn network_scenario_fsm_chips() -> impl CompositeChip<
    ScenarioFsmColdPolicy,
    ScenarioTransitionInput,
    SelectedScenarioPolicy,
> {
    const { assert!(std::mem::size_of::<ScenarioTransitionInput>() <= 128) };
    const { assert!(std::mem::size_of::<PathClassified<ScenarioTransitionInput>>() <= 128) };
    const { assert!(std::mem::size_of::<ScenarioTransitioned>() <= 128) };
    const { assert!(std::mem::size_of::<SelectedScenarioPolicy>() <= 128) };
    StaticChain::bind_chips(
        "net.scenario.fsm_select",
        "scenario_transition_request",
        "selected_scenario_policy",
        [
            Chip::new(
                "classify_network_path",
                "scenario_transition_request",
                "scenario_path_classified",
                Effect::Pure,
                chip_classify_network_path,
            ),
            Chip::new(
                "transition_scenario_fsm",
                "scenario_path_classified",
                "scenario_transitioned",
                Effect::Pure,
                chip_transition_scenario_fsm,
            ),
            Chip::new(
                "select_scenario_policy_bundle",
                "scenario_transitioned",
                "selected_scenario_policy",
                Effect::Pure,
                chip_select_scenario_policy_bundle,
            ),
        ],
    )
}

pub fn inspect_scenario_fsm_chips() -> Inspection {
    network_scenario_fsm_chips().inspect()
}

/// Primary runtime entry point: advances the per-session Scenario FSM and returns the
/// table-selected policy bundle. Zero handwritten policy branching in callers.
pub fn transition_scenario_policy(input: ScenarioTransitionInput) -> SelectedScenarioPolicy {
    let cold = default_scenario_fsm_cold_policy();
    network_scenario_fsm_chips()
        .run(&cold, input)
        .expect("complete SCENARIO_FSM_TRANSITIONS and SCENARIO_POLICY_BUNDLE_RULES")
}

pub fn canonical_scenarios_metadata() -> serde_json::Value {
    serde_json::json!([
        { "id": "S1_LAN_SINGLE_FULLSCREEN", "desc": "Same-subnet RFC1918 LAN direct, single fullscreen or unshared stream" },
        { "id": "S2_WAN_DIRECT_FULLSCREEN", "desc": "Direct public P2P or Tailscale Direct, single fullscreen stream" },
        { "id": "S3_WAN_SHARED_WITH_LAN", "desc": "Shared encoder with concurrent LAN and WAN subscribers (WAN leads unless explicit_lan_primary)" },
        { "id": "S4_WAN_MULTI_APP_ATLAS", "desc": "WAN direct multi-app composite atlas stream" },
        { "id": "S5_RELAY_MOBILE_ATLAS", "desc": "TURN Relay or mobile peer-relay atlas stream (conservative floor & compact IDR)" },
        { "id": "S6_DEGRADED_RECOVERY", "desc": "Active congestion/loss recovery state before clean-link return" }
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scenario_fsm_covers_all_six_scenarios_and_conflict_arbitration() {
        // S1: LAN direct single
        let s1 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: false,
            lan_direct: true,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s1.next_state, ScenarioFsmState::S1LanSingleFullscreen);
        assert!(s1.pacer_bypass);
        assert_eq!(s1.min_queue_frames, 48);

        // S2: WAN direct fullscreen
        let s2 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s2.next_state, ScenarioFsmState::S2WanDirectFullscreen);
        assert_eq!(s2.vt_window_ms, 250);
        assert_eq!(s2.compact_idr_plan.window_ms, 200);
        assert_eq!(s2.probe_clean_ticks_required, 4);

        // S3: Shared LAN + WAN -> WAN leads by default
        let s3 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::S1LanSingleFullscreen,
            event: ScenarioFsmEvent::TopologyChanged,
            effective_relay: false,
            lan_direct: true,
            shared_with_other_tier: true,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s3.next_state, ScenarioFsmState::S3WanSharedWithLan);
        assert_eq!(s3.conflict_op, ScenarioConflictOp::WanLeadsLanYields);

        // S3 with explicit LAN primary -> LAN leads
        let s3_lan = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::S3WanSharedWithLan,
            event: ScenarioFsmEvent::TopologyChanged,
            effective_relay: false,
            lan_direct: true,
            shared_with_other_tier: true,
            explicit_lan_primary: true,
            is_atlas: false,
        });
        assert_eq!(s3_lan.next_state, ScenarioFsmState::S1LanSingleFullscreen);
        assert_eq!(s3_lan.conflict_op, ScenarioConflictOp::ExplicitLanPrimaryLeads);

        // S4: WAN multi-app atlas
        let s4 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: true,
        });
        assert_eq!(s4.next_state, ScenarioFsmState::S4WanMultiAppAtlas);

        // S5: Relay mobile atlas
        let s5 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::Idle,
            event: ScenarioFsmEvent::Connect,
            effective_relay: true,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: true,
        });
        assert_eq!(s5.next_state, ScenarioFsmState::S5RelayMobileAtlas);
        assert_eq!(s5.pacer_floor_bps, 650_000);
        assert_eq!(s5.probe_clean_ticks_required, 10);

        // S6: Congestion -> recovery -> clean return
        let s6 = transition_scenario_policy(ScenarioTransitionInput {
            from_state: ScenarioFsmState::S2WanDirectFullscreen,
            event: ScenarioFsmEvent::CongestionDetected,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(s6.next_state, ScenarioFsmState::S6DegradedRecovery);

        let recovered = transition_scenario_policy(ScenarioTransitionInput {
            from_state: s6.next_state,
            event: ScenarioFsmEvent::RecoveredClean,
            effective_relay: false,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: false,
        });
        assert_eq!(recovered.next_state, ScenarioFsmState::S2WanDirectFullscreen);

        // Disconnect returns to Idle
        let idle = transition_scenario_policy(ScenarioTransitionInput {
            from_state: s5.next_state,
            event: ScenarioFsmEvent::Disconnect,
            effective_relay: true,
            lan_direct: false,
            shared_with_other_tier: false,
            explicit_lan_primary: false,
            is_atlas: true,
        });
        assert_eq!(idle.next_state, ScenarioFsmState::Idle);
    }
}
