//! `zterm-network`: standalone, zero-IO, chip-compiled, table-wired, SHA-256-locked
//! network connection & QoS policy crate.
//!
//! Global reference sample project for AppSDK `pipeline_runtime::operators`:
//! zero dependency on `webrtc`, `tokio`, OS APIs, or UI shells, and zero handwritten
//! `if` / `match` branches in the 11 pure policy circuit modules (`scenario`, `route_fsm`,
//! `ice_policy`, `pacer_policy`, `qos_tables`, `qos_fsm`, `qos_circuit`,
//! `client_route`, `client_abr`, `path_prober`, `relay_directory`).

include!("generated/lib_tables.rs");
mod chip_decide;
pub mod chips_registry;
pub mod client_abr;
pub mod client_route;
pub mod config;
pub mod debug_audit;
pub mod ice_policy;
pub mod app_page_navigation;
pub mod app_update;
pub mod terminal_follow_scroll;
pub mod workspace_ui_shell;
pub mod file_transfer;
pub mod file_transfer_resume;
pub mod last_stream_target;
pub mod pacer_policy;
pub mod path_prober;
pub mod qos_circuit;
pub mod qos_fsm;
pub mod qos_tables;
pub mod network_transport_plane;
pub mod relay_directory;
pub mod file_browser;
pub mod route_auth;
pub mod endpoint_host;
pub mod route_health;
pub mod route_selector;
pub mod bridge_endpoint;
pub mod bridge_settings;
pub mod connection_config_share;
pub mod socket_backends;
pub mod traversal_socket;
pub mod network_diagnostics;
pub mod receiver_engine;
pub mod traversal_config;
pub mod remote_window_policy;
pub mod remote_window_semantics;
pub mod workspace_synced_layout;
pub mod atlas_bandwidth_policy;
pub mod audio_policy;
pub mod shared_remote_window_tables;
pub mod cli_client;
pub mod cli_hub;
pub mod android_traversal_relay;
pub mod android_session_chips;
pub mod android_terminal_chips;
pub mod android_workspace_chips;
pub mod host_chips;
pub mod shared_remote_window_chips;
pub mod mac_chips;
pub mod shared_business_chips;
pub mod hub_policy;
pub mod remote_window_stream;
pub mod stream_recovery;
pub mod viewport_zoom_pan;
pub mod video_render_pipeline;
pub mod client_transport_mux;
pub mod ui_projection;
pub mod route_fsm;
pub mod scenario;
pub mod policy_table;

#[cfg(not(target_arch = "wasm32"))]
pub use config::{
    active_network_policy, compute_payload_sha256, load_active_network_policy_from_path,
    load_locked_baseline, validate_floor_invariants, ActiveNetworkPolicy, CompactIdrPlan,
    IcePolicyConfig, NetworkPolicyError, NetworkPolicyLockFile, NetworkPolicyOverrideFile,
    NetworkPolicyPayload, PacerPolicyConfig, PolicyLockStatus, ProbePolicyConfig,
    QueuePolicyConfig, StartupPolicyConfig, VtRatePolicyConfig,
};
#[cfg(target_arch = "wasm32")]
pub use config::{
    active_network_policy, compute_payload_sha256, load_locked_baseline,
    validate_floor_invariants, ActiveNetworkPolicy, CompactIdrPlan, IcePolicyConfig,
    NetworkPolicyError, NetworkPolicyLockFile, NetworkPolicyOverrideFile, NetworkPolicyPayload,
    PacerPolicyConfig, PolicyLockStatus, ProbePolicyConfig, QueuePolicyConfig, StartupPolicyConfig,
    VtRatePolicyConfig,
};
pub use audio_policy::{
    inspect_audio_opus_profile_chips, inspect_audio_route_mode_chips,
    network_audio_opus_profile_chips, network_audio_route_mode_chips,
    resolve_audio_opus_profile, resolve_audio_opus_profile_spec_by_key,
    resolve_audio_opus_profile_with_table, resolve_audio_route_mode_decision,
    resolve_audio_route_mode_decision_with_table, step_audio_loss_hysteresis,
    step_audio_loss_hysteresis_with_table, AudioLossHysteresisRule, AudioOpusApplication,
    AudioOpusProfileColdPolicy, AudioOpusProfileHotInput, AudioOpusProfileKey,
    AudioOpusProfileRule, AudioOpusProfileSpec, AudioRouteCommandKind, AudioRouteMode,
    AudioRouteModeColdPolicy, AudioRouteModeDecision, AudioRouteModeHotInput, AudioRouteModeRule,
    AUDIO_LOSS_HYSTERESIS_RULES, AUDIO_OPUS_CHANNELS, AUDIO_OPUS_PROFILE_RULES,
    AUDIO_OPUS_SAMPLE_RATE_HZ, AUDIO_PROFILE_LAN_LOW_DELAY, AUDIO_PROFILE_RELAY_FEC,
    AUDIO_PROFILE_WAN_FEC, AUDIO_ROUTE_MODE_RULES,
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
    resolve_qos_preference_priority_policy, resolve_qos_ramp_phase_override,
    resolve_qos_recovery_stage, resolve_qos_route_preference_policy,
    resolve_queue_overflow_congestion, resolve_resolution_degrade_action,
    resolve_sampling_gradient_step, resolve_severe_cut_factor,
    resolve_severe_loss_recovery_idr_action, resolve_steady_gop_rate_policy,
    resolve_steady_gop_rate_policy_with, resolve_stream_startup_rate,
    resolve_subscriber_qos_apply_mode, resolve_wan_early_brake_action, resolve_wan_fps_plus_gate,
    should_lock_full_resolution, PliRecoveryAction, PliRecoveryPlan,
    QosAdaptiveCeilingProbePolicy, QosAdaptiveCeilingProbeRule, QosDegradeBitrateOp,
    QosDegradationStageRule, QosPreferencePriorityPolicy,
    QosProbeAxisRule, QosProbeStreakOp, QosProbeStreakRule, QosRampPhasePolicy, QosRampPhaseRule,
    QosRecoverOp, QosRecoveryStageRule, QosRoutePreferencePolicy, QosRoutePreferenceRule,
    QueueOverflowAttributionRule, ResolutionDegradeAction, ResolvedSteadyGopRate,
    SamplingGradientDirection, SevereCutFactorRule, SevereLossRecoveryIdrAction,
    SevereLossRecoveryIdrRule, SteadyGopRatePolicy, SteadyGopRateRule,
    SubscriberQosApplyMode, VideoQualityPreference, WanEarlyBrakeAction, WanInitialEncodeCapRule,
    COMPACT_WINDOW_LOCK_MAX_PIXELS, NON_LAN_MAX_REPLAY_IDR_BYTES,
    QOS_ADAPTIVE_CEILING_PROBE_RULES, QOS_FPS_LADDER, QOS_PREFERENCE_PRIORITY_RULES,
    QOS_PROBE_AXIS_RULES, QOS_PROBE_STREAK_RULES, QOS_RAMP_PHASE_RULES, QOS_SAMPLING_LADDER,
    QUEUE_OVERFLOW_ATTRIBUTION_RULES, SEVERE_LOSS_RECOVERY_IDR_RULES,
    STREAM_STEADY_GOP_RATE_RULES, WAN_INITIAL_ENCODE_CAP_RULES,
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
            ("client_route.rs", include_str!("client_route.rs")),
            ("client_abr.rs", include_str!("client_abr.rs")),
            ("path_prober.rs", include_str!("path_prober.rs")),
            ("relay_directory.rs", include_str!("relay_directory.rs")),
            ("file_browser.rs", include_str!("file_browser.rs")),
            ("route_auth.rs", include_str!("route_auth.rs")),
            ("endpoint_host.rs", include_str!("endpoint_host.rs")),
            ("route_health.rs", include_str!("route_health.rs")),
            ("route_selector.rs", include_str!("route_selector.rs")),
            ("bridge_settings.rs", include_str!("bridge_settings.rs")),
            ("bridge_endpoint.rs", include_str!("bridge_endpoint.rs")),
            ("connection_config_share.rs", include_str!("connection_config_share.rs")),
            ("socket_backends.rs", include_str!("socket_backends.rs")),
            ("traversal_socket.rs", include_str!("traversal_socket.rs")),
            ("network_diagnostics.rs", include_str!("network_diagnostics.rs")),
            ("receiver_engine.rs", include_str!("receiver_engine.rs")),
            ("audio_policy.rs", include_str!("audio_policy.rs")),
        ];
        for (name, raw) in files {
            assert!(
                raw.starts_with("// @chip:circuit-pure"),
                "{name} must start with // @chip:circuit-pure"
            );
            let prod = strip_cfg_test(raw);
            assert!(
                prod.contains("pipeline_runtime::operators"),
                "{name} must import pipeline_runtime::operators"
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
