//! Authoritative V1 Client & Bridge Ontology, Operation Catalog (`Catalog::bind`),
//! Compiled `CompositeChip` (`#[compile_chips(typed)]`) Linear Chains, and `inspect_dagpipe` Introspection.
//! Typed circuits expand to `#[compile_chips(typed)]` + `StaticChain::bind_chips` via `zterm_chip_wrapper` macros.

use pipeline_runtime::catalog::{checked, Catalog, Operation};
use pipeline_runtime::ontology::{
    BoundRelation, Chip, CompositeChip, Effect, ObjectRule, Ontology, Ownership, RelationRule,
    StaticChain,
};
use serde_json::{json, Map, Value};
use std::sync::OnceLock;
use zterm_chip_wrapper::zterm_chips_chain;
use zterm_chip_wrapper::zterm_chips_linear;

pub type BridgeOperation = Operation<String, serde_json::Result<Value>>;

include!("../../../../rust/crates/zterm-protocol/src/ontology_objects.rs");

macro_rules! bridge_op {
    ($cmd:literal, $aliases:expr, $obj:literal, $via:expr, $usage:literal, $fn_path:path) => {
        Operation::new($cmd, $aliases, $obj, $via, $usage, $fn_path)
    };
}

pub const OPERATIONS: &[BridgeOperation] = checked(&[
    bridge_op!(
        "relay.account_peer_route",
        &["runPhase2Relay"],
        "RelayAccount",
        Some(("HostNode", "owns", "downward")),
        "relay.account_peer_route@0.1",
        crate::phase2_core::run_phase2_relay_json
    ),
    bridge_op!(
        "daemon.connection_channel_catalog",
        &["runPhase2DaemonConnection"],
        "TransportMux",
        Some(("HostNode", "owns", "downward")),
        "daemon.connection_channel_catalog@0.1",
        crate::phase2_core::run_phase2_daemon_connection_json
    ),
    bridge_op!(
        "daemon.file_transfer_upload",
        &["runPhase3Upload"],
        "FileTransferJob",
        Some(("HostNode", "owns", "downward")),
        "daemon.file_transfer_upload@0.1",
        crate::phase3_core::run_phase3_upload_json
    ),
    bridge_op!(
        "daemon.attachment_delivery",
        &["runPhase3Attachment"],
        "DeliveryAttachment",
        Some(("HostNode", "owns", "downward")),
        "daemon.attachment_delivery@0.1",
        crate::phase3_core::run_phase3_attachment_json
    ),
    bridge_op!(
        "terminal.remote_screenshot",
        &["runPhase3Screenshot"],
        "RemoteWindowStream",
        Some(("HostNode", "owns", "downward")),
        "terminal.remote_screenshot@0.1",
        crate::phase3_core::run_phase3_screenshot_json
    ),
    bridge_op!(
        "remote.window_stream_overlay",
        &["runPhase4RemoteWindow"],
        "RemoteWindowStream",
        Some(("HostNode", "owns", "downward")),
        "remote.window_stream_overlay@0.1",
        crate::phase4_core::run_phase4_remote_window_json
    ),
    bridge_op!(
        "android.session_shell_lifecycle",
        &["runPhase5ShellLifecycle"],
        "TerminalSession",
        Some(("HostNode", "owns", "downward")),
        "android.session_shell_lifecycle@0.1",
        crate::phase5_core::run_phase5_shell_lifecycle_json
    ),
    bridge_op!(
        "android.session_preview_lattice",
        &["runPhase5PreviewLattice"],
        "TerminalSession",
        Some(("HostNode", "owns", "downward")),
        "android.session_preview_lattice@0.1",
        crate::phase5_core::run_phase5_preview_lattice_json
    ),
    bridge_op!(
        "android.composition_plugin",
        &["runPhase6Composition"],
        "WorkspaceLayout",
        Some(("HostNode", "owns", "downward")),
        "android.composition_plugin@0.1",
        crate::phase6_core::run_phase6_composition_json
    ),
    bridge_op!(
        "android.control_command",
        &["runPhase6Control"],
        "GovernanceRuntime",
        Some(("HostNode", "owns", "downward")),
        "android.control_command@0.1",
        crate::phase6_core::run_phase6_control_json
    ),
    bridge_op!(
        "android.config_export",
        &["runPhase6ConfigExport"],
        "WorkspaceLayout",
        Some(("HostNode", "owns", "downward")),
        "android.config_export@0.1",
        crate::phase6_core::run_phase6_config_export_json
    ),
    bridge_op!(
        "android.config_import",
        &["runPhase6ConfigImport"],
        "WorkspaceLayout",
        Some(("HostNode", "owns", "downward")),
        "android.config_import@0.1",
        crate::phase6_core::run_phase6_config_import_json
    ),
    bridge_op!(
        "release.runtime_promotion",
        &["runPhase7Release"],
        "ReleaseUpdate",
        Some(("HostNode", "owns", "downward")),
        "release.runtime_promotion@0.1",
        crate::phase7_core::run_phase7_release_json
    ),
    bridge_op!(
        "release.update_lifecycle",
        &["runPhase7Update"],
        "ReleaseUpdate",
        Some(("HostNode", "owns", "downward")),
        "release.update_lifecycle@0.1",
        crate::phase7_core::run_phase7_update_json
    ),
    bridge_op!(
        "observability.debug",
        &["runPhase7Debug"],
        "GovernanceRuntime",
        Some(("HostNode", "owns", "downward")),
        "observability.debug@0.1",
        crate::phase7_core::run_phase7_debug_json
    ),
]);

pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}

pub fn catalog(
) -> Result<&'static Catalog<'static, String, serde_json::Result<Value>>, &'static str> {
    static CATALOG: OnceLock<
        Result<Catalog<'static, String, serde_json::Result<Value>>, &'static str>,
    > = OnceLock::new();
    CATALOG
        .get_or_init(|| Catalog::bind(OPERATIONS, model()?))
        .as_ref()
        .map_err(|e| *e)
}

pub struct ClientPopulationBindings {
    pub session_channels: BoundRelation<'static>,
    pub channel_ownership: Ownership<'static>,
    pub remote_overlays: BoundRelation<'static>,
    pub control_executions: BoundRelation<'static>,
}

pub fn population_bindings() -> Result<&'static ClientPopulationBindings, &'static str> {
    static BINDINGS: OnceLock<Result<ClientPopulationBindings, &'static str>> = OnceLock::new();
    BINDINGS
        .get_or_init(|| {
            let m = model()?;
            let ch_rel = m.relation("HostNode", "owns", "TerminalSession")?;
            let rw_rel = m.relation("HostNode", "owns", "RemoteWindowStream")?;
            let ctl_rel = m.relation("HostNode", "owns", "GovernanceRuntime")?;
            Ok(ClientPopulationBindings {
                session_channels: ch_rel.bind("downward")?,
                channel_ownership: Ownership::bind(ch_rel.from, ch_rel.rule, ch_rel.to)?,
                remote_overlays: rw_rel.bind("downward")?,
                control_executions: ctl_rel.bind("downward")?,
            })
        })
        .as_ref()
        .map_err(|e| *e)
}

fn extract_arc(request: &Value, arc_id: &str) -> Value {
    let Some(inputs) = request.get("inputs").and_then(Value::as_object) else {
        return Value::Object(Map::new());
    };
    if let Some(v) = inputs.get(arc_id) {
        return v.clone();
    }
    if let Some(req_arc) = inputs.get("arc.request").and_then(Value::as_object) {
        if let Some(v) = req_arc.get(arc_id) {
            return v.clone();
        }
    }
    Value::Object(Map::new())
}

// ---------------------------------------------------------------------------
// Strict 4-Slot Compile-Time `#[compile_chips(typed)]` Circuits (Zero `()` Hollow Cold Slots)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct InputDispatchColdPolicy {
    pub default_chunk_bytes: u64,
    pub default_max_in_flight: usize,
    pub default_backpressure_buffered_bytes: u64,
}

pub const DEFAULT_INPUT_DISPATCH_COLD_POLICY: InputDispatchColdPolicy = InputDispatchColdPolicy {
    default_chunk_bytes: 16 * 1024,
    default_max_in_flight: 8,
    default_backpressure_buffered_bytes: 128 * 1024,
};

#[derive(Debug, Clone)]
pub struct InputDispatchHotInput {
    pub raw_text: String,
    pub override_chunk_bytes: Option<u64>,
    pub override_max_in_flight: Option<usize>,
    pub override_backpressure_threshold: Option<u64>,
    pub buffered_bytes: u64,
    pub transport_ready: bool,
}

#[derive(Debug, Clone)]
pub struct NormalizedInputFacts {
    pub text: String,
    pub chunk_bytes: u64,
    pub max_in_flight: usize,
    pub backpressured: bool,
    pub transport_ready: bool,
}

#[derive(Debug, Clone)]
pub struct PlannedInputBatch {
    pub chunks: Vec<String>,
    pub in_flight_slots: usize,
    pub state: &'static str,
}

#[derive(Debug, Clone)]
pub struct InputDispatchEmission {
    pub sends: Vec<(usize, String)>,
    pub dropped_to_backpressure: bool,
}

fn normalize_text_str(raw: &str) -> String {
    let text = raw.replace("\r\n", "\n");
    let mut output = String::with_capacity(text.len());
    for ch in text.chars() {
        let code = ch as u32;
        if ch == '\n' || ch == '\r' || code == 0x3000 {
            output.push(' ');
            continue;
        }
        if (0xff01..=0xff5e).contains(&code) {
            if let Some(c) = char::from_u32(code - 0xfee0) {
                output.push(c);
                continue;
            }
        }
        output.push(ch);
    }
    output
}

fn split_utf8_chunks(input: &str, max_chunk_bytes: u64) -> Vec<String> {
    if max_chunk_bytes < 4 || input.is_empty() {
        return Vec::new();
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_bytes: usize = 0;
    let cap = max_chunk_bytes as usize;
    for ch in input.chars() {
        let mut buf = [0; 4];
        let bytes = ch.encode_utf8(&mut buf).len();
        if current_bytes > 0 && current_bytes + bytes > cap {
            chunks.push(current.clone());
            current.clear();
            current_bytes = 0;
        }
        current.push(ch);
        current_bytes += bytes;
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

fn chip_input_normalize(
    cold: &InputDispatchColdPolicy,
    hot: InputDispatchHotInput,
) -> Result<NormalizedInputFacts, String> {
    let chunk_bytes = hot
        .override_chunk_bytes
        .filter(|&v| v > 0)
        .unwrap_or(cold.default_chunk_bytes);
    let max_in_flight = hot
        .override_max_in_flight
        .filter(|&v| v > 0)
        .unwrap_or(cold.default_max_in_flight);
    let threshold = hot
        .override_backpressure_threshold
        .filter(|&v| v > 0)
        .unwrap_or(cold.default_backpressure_buffered_bytes);
    Ok(NormalizedInputFacts {
        text: normalize_text_str(&hot.raw_text),
        chunk_bytes,
        max_in_flight,
        backpressured: hot.buffered_bytes >= threshold,
        transport_ready: hot.transport_ready,
    })
}

fn chip_input_plan(
    _cold: &InputDispatchColdPolicy,
    facts: NormalizedInputFacts,
) -> Result<PlannedInputBatch, String> {
    let chunks = split_utf8_chunks(&facts.text, facts.chunk_bytes);
    let batch_state = if !facts.transport_ready {
        "blocked"
    } else if facts.backpressured {
        "backpressured"
    } else if chunks.is_empty() {
        "idle"
    } else {
        "queued"
    };
    let in_flight_slots = if facts.transport_ready && !facts.backpressured {
        facts.max_in_flight
    } else {
        0
    };
    Ok(PlannedInputBatch {
        chunks,
        in_flight_slots,
        state: batch_state,
    })
}

fn chip_input_emit(
    _cold: &InputDispatchColdPolicy,
    planned: PlannedInputBatch,
) -> Result<InputDispatchEmission, String> {
    let sends = if planned.state == "queued" {
        planned
            .chunks
            .into_iter()
            .take(planned.in_flight_slots.max(1))
            .enumerate()
            .collect()
    } else {
        Vec::new()
    };
    Ok(InputDispatchEmission {
        sends,
        dropped_to_backpressure: planned.state == "backpressured" || planned.state == "blocked",
    })
}

zterm_chips_chain!(
    input_dispatch_chips, CompositeChip<InputDispatchColdPolicy, InputDispatchHotInput, InputDispatchEmission>,
    chain "android.input_dispatch.chips", "committed_text", "mux_channel_send",
    stages [
        ("normalize_input", "committed_text", "normalized_text", chip_input_normalize),
        ("plan_input_batch", "normalized_text", "input_batch", chip_input_plan),
        ("emit_input", "input_batch", "mux_channel_send", chip_input_emit),
    ],
);

#[derive(Debug, Clone, Copy)]
pub struct ControlCommandColdPolicy {
    pub require_capability_allow: bool,
    pub completed_state: &'static str,
}

pub const DEFAULT_CONTROL_COMMAND_COLD_POLICY: ControlCommandColdPolicy =
    ControlCommandColdPolicy {
        require_capability_allow: true,
        completed_state: "completed",
    };

#[derive(Debug, Clone)]
pub struct ControlCommandHotInput {
    pub command_id: String,
    pub allow_control: bool,
}

#[derive(Debug, Clone)]
pub struct AuthenticatedControlCommand {
    pub command_id: String,
    pub allow_control: bool,
}

#[derive(Debug, Clone)]
pub struct GatedControlCommand {
    pub command_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlCommandReceipt {
    pub command_id: String,
    pub state: &'static str,
}

fn chip_control_authenticate(
    _cold: &ControlCommandColdPolicy,
    hot: ControlCommandHotInput,
) -> Result<AuthenticatedControlCommand, String> {
    if hot.command_id.is_empty() {
        return Err("control request requires commandId".into());
    }
    Ok(AuthenticatedControlCommand {
        command_id: hot.command_id,
        allow_control: hot.allow_control,
    })
}

fn chip_control_gate(
    cold: &ControlCommandColdPolicy,
    auth: AuthenticatedControlCommand,
) -> Result<GatedControlCommand, String> {
    if cold.require_capability_allow && !auth.allow_control {
        return Err("control command denied by capability policy".into());
    }
    Ok(GatedControlCommand {
        command_id: auth.command_id,
    })
}

fn chip_control_execute(
    cold: &ControlCommandColdPolicy,
    gated: GatedControlCommand,
) -> Result<ControlCommandReceipt, String> {
    Ok(ControlCommandReceipt {
        command_id: gated.command_id,
        state: cold.completed_state,
    })
}

zterm_chips_chain!(
    control_command_chips, CompositeChip<ControlCommandColdPolicy, ControlCommandHotInput, ControlCommandReceipt>,
    chain "android.control_command.chips", "control_request", "control_result",
    stages [
        ("authenticate_control", "control_request", "authenticated_command", chip_control_authenticate),
        ("gate_capability", "authenticated_command", "gated_command", chip_control_gate),
        ("execute_control", "gated_command", "control_result", chip_control_execute),
    ],
);

pub fn run_control_command_chips(request: &Value) -> Value {
    let command_id = extract_arc(request, "arc.control_request")
        .get("commandId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let allow_control = extract_arc(request, "arc.control_policy")
        .get("allowControl")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match control_command_chips().run(
        &DEFAULT_CONTROL_COMMAND_COLD_POLICY,
        ControlCommandHotInput {
            command_id,
            allow_control,
        },
    ) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.control_result": {
                    "commandId": receipt.command_id,
                    "state": receipt.state,
                },
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ConfigTransferColdPolicy {
    pub missing_id_error: &'static str,
    pub completed_state: &'static str,
}

pub const CONFIG_EXPORT_COLD_POLICY: ConfigTransferColdPolicy = ConfigTransferColdPolicy {
    missing_id_error: "config export requires configId",
    completed_state: "exported",
};

pub const CONFIG_IMPORT_COLD_POLICY: ConfigTransferColdPolicy = ConfigTransferColdPolicy {
    missing_id_error: "config import requires configId",
    completed_state: "imported",
};

#[derive(Debug, Clone)]
pub struct ConfigTransferHotInput {
    pub config_id: String,
}

#[derive(Debug, Clone)]
pub struct ValidatedConfigId(pub String);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigTransferReceipt {
    pub config_id: String,
    pub state: &'static str,
}

fn chip_validate_config_id(
    cold: &ConfigTransferColdPolicy,
    hot: ConfigTransferHotInput,
) -> Result<ValidatedConfigId, String> {
    if hot.config_id.is_empty() {
        return Err(cold.missing_id_error.into());
    }
    Ok(ValidatedConfigId(hot.config_id))
}

fn chip_finish_config_transfer(
    cold: &ConfigTransferColdPolicy,
    validated: ValidatedConfigId,
) -> Result<ConfigTransferReceipt, String> {
    Ok(ConfigTransferReceipt {
        config_id: validated.0,
        state: cold.completed_state,
    })
}

zterm_chips_linear!(
    config_export_chips, CompositeChip<ConfigTransferColdPolicy, ConfigTransferHotInput, ConfigTransferReceipt>,
    "android.config_export.chips", "config_export_request", "export_validation", "exported_config",
    ("validate_export", chip_validate_config_id), ("export_config", chip_finish_config_transfer),
);

pub fn run_config_export_chips(request: &Value) -> Value {
    let config_id = extract_arc(request, "arc.config_export_request")
        .get("configId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    match config_export_chips().run(
        &CONFIG_EXPORT_COLD_POLICY,
        ConfigTransferHotInput { config_id },
    ) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.exported_config": {
                    "configId": receipt.config_id,
                    "exported": true,
                    "state": receipt.state,
                },
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

zterm_chips_linear!(
    config_import_chips, CompositeChip<ConfigTransferColdPolicy, ConfigTransferHotInput, ConfigTransferReceipt>,
    "android.config_import.chips", "config_import_request", "import_validation", "import_result",
    ("validate_import", chip_validate_config_id), ("import_config", chip_finish_config_transfer),
);

pub fn run_config_import_chips(request: &Value) -> Value {
    let config_id = extract_arc(request, "arc.config_import_request")
        .get("configId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    match config_import_chips().run(
        &CONFIG_IMPORT_COLD_POLICY,
        ConfigTransferHotInput { config_id },
    ) {
        Ok(receipt) => json!({
            "ok": true,
            "outputs": {
                "arc.import_result": {
                    "configId": receipt.config_id,
                    "imported": true,
                    "state": receipt.state,
                },
            }
        }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

pub fn inspect_dagpipe_json() -> Result<Value, String> {
    let bound_catalog = catalog().map_err(str::to_string)?;
    let _ = population_bindings().map_err(str::to_string)?;
    let compiled_sese = crate::compile_all_dagpipe_phases_result()?;
    for op in OPERATIONS {
        if bound_catalog.resolve(op.command).is_none() {
            return Err(format!("CATALOG_UNBOUND_OPERATION:{}", op.command));
        }
    }

    let mut chip_inspections = vec![
        input_dispatch_chips().inspect(),
        control_command_chips().inspect(),
        config_export_chips().inspect(),
        config_import_chips().inspect(),
    ];
    chip_inspections.extend(crate::phase2_core::inspect_phase2_chips());
    chip_inspections.extend(crate::phase3_core::inspect_phase3_chips());
    chip_inspections.extend(crate::phase4_core::inspect_phase4_chips());
    chip_inspections.extend(crate::phase5_core::inspect_phase5_chips());
    chip_inspections.extend(crate::phase6_core::inspect_phase6_chips());
    chip_inspections.extend(crate::phase7_core::inspect_phase7_chips());

    let mut execution = Map::new();
    let mut chip_graphs = Vec::with_capacity(chip_inspections.len());
    for item in chip_inspections {
        execution.insert(
            item.graph.id.clone(),
            serde_json::to_value(&item.execution).map_err(|e| e.to_string())?,
        );
        chip_graphs.push(serde_json::to_value(&item.graph).map_err(|e| e.to_string())?);
    }

    let objects: Vec<Value> = OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();

    Ok(json!({
        "ok": true,
        "commands": OPERATIONS,
        "objects": objects,
        "relations": relations,
        "execution": Value::Object(execution),
        "graphs": chip_graphs,
        "seseGraphs": compiled_sese,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ontology_catalog_and_4slot_chips_bind_inspect_and_swap_cold_policy() {
        let inspected = inspect_dagpipe_json().expect("inspect_dagpipe_json");
        assert_eq!(inspected["ok"], true);
        assert_eq!(inspected["commands"].as_array().unwrap().len(), 15);
        assert_eq!(
            inspected["objects"].as_array().unwrap().len(),
            OBJECTS.len()
        );
        assert_eq!(
            inspected["relations"].as_array().unwrap().len(),
            RELATIONS.len()
        );
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 27);
        assert_eq!(inspected["seseGraphs"].as_array().unwrap().len(), 15);

        // Prove Cold-Slot swap flips control_command_chips decision without touching Chip code
        let denied_hot = ControlCommandHotInput {
            command_id: "cmd-7".into(),
            allow_control: false,
        };
        assert!(control_command_chips()
            .run(&DEFAULT_CONTROL_COMMAND_COLD_POLICY, denied_hot.clone())
            .is_err());
        let permissive_cold = ControlCommandColdPolicy {
            require_capability_allow: false,
            completed_state: "bypassed-in-test",
        };
        assert_eq!(
            control_command_chips()
                .run(&permissive_cold, denied_hot)
                .expect("cold policy swap allows"),
            ControlCommandReceipt {
                command_id: "cmd-7".into(),
                state: "bypassed-in-test",
            }
        );

        let bindings = population_bindings().expect("population bindings");
        assert_eq!(
            bindings
                .channel_ownership
                .keys(&json!({ "hostId": "android-1", "sessionKey": "ch-main" })),
            Ok(("android-1", "ch-main"))
        );
        assert!(bindings.session_channels.check_count(256).is_ok());
        assert_eq!(
            bindings.session_channels.check_count(257),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );
        assert!(bindings.remote_overlays.check_count(32).is_ok());
        assert_eq!(
            bindings.remote_overlays.check_count(33),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );
        assert!(bindings.control_executions.check_count(256).is_ok());
        assert_eq!(
            bindings.control_executions.check_count(257),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );

        let bound_cat = catalog().expect("catalog");
        let export_op = bound_cat.resolve("runPhase6ConfigExport").expect("alias");
        let export_res = export_op
            .invoke(
                json!({
                    "inputs": {
                        "arc.config_export_request": { "configId": "cfg-42" }
                    }
                })
                .to_string(),
            )
            .expect("json");
        assert_eq!(export_res["ok"], true);
        assert_eq!(
            export_res["outputs"]["arc.exported_config"]["configId"],
            "cfg-42"
        );
    }
}
