//! `zterm-network`: standalone, zero-IO, chip-compiled, table-wired, SHA-256-locked
//! network connection & QoS policy crate.
//!
//! Global reference sample project for AppSDK `pipeline_runtime::ontology::operators`:
//! zero dependency on `webrtc`, `tokio`, OS APIs, or UI shells, and zero handwritten
//! `if` / `match` branches in the 7 pure policy circuit modules (`scenario`, `route_fsm`,
//! `ice_policy`, `pacer_policy`, `qos_tables`, `qos_fsm`, `qos_circuit`).

pub mod config;
pub mod debug_audit;
pub mod ice_policy;
pub mod pacer_policy;
pub mod qos_circuit;
pub mod qos_fsm;
pub mod qos_tables;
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
pub use qos_circuit::{
    default_qos_tick_cold, initial_encode_cap_chips, inspect_qos_chips, is_lan_direct_flags,
    pli_recovery_chips, qos_ceiling_probe_chips, qos_tick_chips, resolve_initial_encode_cap,
    run_pli_recovery_circuit, step_up_fps_on_ladder, tick_video_qos, InitialEncodeCap,
    InitialEncodeCapColdPolicy, InitialEncodeCapHotInput, PliRecoveryColdPolicy,
    PliRecoveryHotInput, QosProbeColdPolicy, QosProbeHotInput, QosProbeOutcome, QosTickColdPolicy,
    QosTickDelta, QosTickOutput, VideoQosRegister, DEFAULT_INITIAL_ENCODE_CAP_COLD_POLICY,
    DEFAULT_PLI_RECOVERY_COLD_POLICY, DEFAULT_QOS_PROBE_COLD_POLICY, QOS_CONGESTION_FPS_FLOOR,
    QOS_FLOOR_BPS, QOS_QUALITY_CUT_FPS_THRESHOLD,
};
pub use qos_tables::{
    apply_locked_probe_config, resolve_pli_recovery_cap_bps, resolve_pli_recovery_plan,
    resolve_qos_adaptive_ceiling_probe_policy, resolve_qos_degradation_stage,
    resolve_qos_preference_priority_policy, resolve_qos_recovery_stage,
    resolve_qos_route_preference_policy, resolve_resolution_degrade_action,
    resolve_sampling_gradient_step, resolve_severe_cut_factor, resolve_stream_startup_rate,
    resolve_subscriber_qos_apply_mode, resolve_wan_early_brake_action, resolve_wan_fps_plus_gate,
    should_lock_full_resolution, PliRecoveryAction, PliRecoveryPlan,
    QosAdaptiveCeilingProbePolicy, QosAdaptiveCeilingProbeRule, QosDegradeBitrateOp,
    QosDegradationStageRule, QosPreferencePriorityPolicy, QosPreferencePriorityRule,
    QosProbeAxisRule, QosProbeStreakOp, QosProbeStreakRule, QosRecoverOp, QosRecoveryStageRule,
    QosRoutePreferencePolicy, QosRoutePreferenceRule, ResolutionDegradeAction,
    SamplingGradientDirection, SevereCutFactorRule, SubscriberQosApplyMode, VideoQualityPreference,
    WanEarlyBrakeAction, WanInitialEncodeCapRule, COMPACT_WINDOW_LOCK_MAX_PIXELS,
    NON_LAN_MAX_REPLAY_IDR_BYTES, QOS_ADAPTIVE_CEILING_PROBE_RULES, QOS_FPS_LADDER,
    QOS_PREFERENCE_PRIORITY_RULES, QOS_PROBE_AXIS_RULES, QOS_PROBE_STREAK_RULES,
    QOS_SAMPLING_LADDER, WAN_INITIAL_ENCODE_CAP_RULES,
};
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
    NetworkChipWiringEdge {
        from_chip: "classify_network_path",
        to_chip: "decide_initial_encode_cap",
        port: "initial_cap_path",
        circuit_id: "net.qos.initial_encode_cap",
    },
    NetworkChipWiringEdge {
        from_chip: "classify_probe_facts",
        to_chip: "decide_probe_streak",
        port: "probe_facts",
        circuit_id: "net.qos.ceiling_probe",
    },
    NetworkChipWiringEdge {
        from_chip: "decide_probe_streak",
        to_chip: "decide_probe_axes",
        port: "probe_streak",
        circuit_id: "net.qos.ceiling_probe",
    },
    NetworkChipWiringEdge {
        from_chip: "decide_probe_axes",
        to_chip: "compute_probed_ceiling",
        port: "probe_axes",
        circuit_id: "net.qos.ceiling_probe",
    },
    NetworkChipWiringEdge {
        from_chip: "sense_pli_signals",
        to_chip: "decide_pli_recovery_plan",
        port: "pli_recovery_sensed",
        circuit_id: "net.qos.pli_recovery",
    },
    NetworkChipWiringEdge {
        from_chip: "qos_sense_signals",
        to_chip: "qos_probe_ceiling",
        port: "qos_sensed",
        circuit_id: "net.qos.tick",
    },
    NetworkChipWiringEdge {
        from_chip: "qos_probe_ceiling",
        to_chip: "qos_bounds_and_relax",
        port: "qos_probed",
        circuit_id: "net.qos.tick",
    },
    NetworkChipWiringEdge {
        from_chip: "qos_bounds_and_relax",
        to_chip: "qos_fsm_step",
        port: "qos_bounded",
        circuit_id: "net.qos.tick",
    },
    NetworkChipWiringEdge {
        from_chip: "qos_fsm_step",
        to_chip: "qos_compute_action",
        port: "qos_fsm_out",
        circuit_id: "net.qos.tick",
    },
    NetworkChipWiringEdge {
        from_chip: "qos_compute_action",
        to_chip: "qos_commit_register",
        port: "qos_action_out",
        circuit_id: "net.qos.tick",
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

pub fn inspect_network_chips() -> [pipeline_runtime::ontology::Inspection; 8] {
    let [initial_cap, ceiling_probe, pli_recovery, qos_tick] = qos_circuit::inspect_qos_chips();
    [
        scenario::inspect_scenario_fsm_chips(),
        route_fsm::inspect_route_chips(),
        ice_policy::inspect_ice_chips(),
        pacer_policy::inspect_pacer_chips(),
        initial_cap,
        ceiling_probe,
        pli_recovery,
        qos_tick,
    ]
}

#[cfg(test)]
mod zero_branch_tests {
    fn strip_comments_and_strings(src: &str) -> String {
        let bytes = src.as_bytes();
        let mut out = String::with_capacity(src.len());
        let mut i = 0;
        while i < bytes.len() {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
                i += 2;
                continue;
            }
            if bytes[i] == b'"' {
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        i += 1;
                        break;
                    }
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
                continue;
            }
            if bytes[i] == b'\'' && i + 2 < bytes.len() && (bytes[i + 2] == b'\'' || bytes[i + 1] == b'\\') {
                i += if bytes[i + 1] == b'\\' { 4 } else { 3 };
                continue;
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }

    fn strip_cfg_test(src: &str) -> &str {
        src.split("#[cfg(test)]").next().unwrap_or(src)
    }

    #[test]
    fn pure_policy_circuits_have_zero_handwritten_if_or_match_and_use_global_operators() {
        let files = [
            ("scenario.rs", include_str!("scenario.rs")),
            ("route_fsm.rs", include_str!("route_fsm.rs")),
            ("ice_policy.rs", include_str!("ice_policy.rs")),
            ("pacer_policy.rs", include_str!("pacer_policy.rs")),
            ("qos_tables.rs", include_str!("qos_tables.rs")),
            ("qos_fsm.rs", include_str!("qos_fsm.rs")),
            ("qos_circuit.rs", include_str!("qos_circuit.rs")),
        ];
        for (name, raw) in files {
            let prod = strip_cfg_test(raw);
            assert!(
                prod.contains("pipeline_runtime::ontology::operators"),
                "{name} must import pipeline_runtime::ontology::operators"
            );
            let code = strip_comments_and_strings(prod);
            for (line_no, line) in code.lines().enumerate() {
                let bytes = line.as_bytes();
                for kw in ["if", "match"] {
                    let kbytes = kw.as_bytes();
                    let mut start = 0;
                    while let Some(pos) = line[start..].find(kw) {
                        let idx = start + pos;
                        let end = idx + kbytes.len();
                        let prev_ok = idx == 0
                            || !(bytes[idx - 1].is_ascii_alphanumeric() || bytes[idx - 1] == b'_');
                        let next_ok = end < bytes.len() && bytes[end].is_ascii_whitespace();
                        assert!(
                            !(prev_ok && next_ok),
                            "forbidden handwritten `{kw}` branch in {name}:{}: {}",
                            line_no + 1,
                            line.trim()
                        );
                        start = end;
                    }
                }
            }
        }
    }
}
