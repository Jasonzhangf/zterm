//! DAGpipe Phase 6 compile-time 4-slot `#[compile_chips(typed)]` circuits:
//! `composition_plugin_chips` + delegation to `ontology.rs` 4-slot circuits for
//! `control_command`, `config_export`, and `config_import`.
//! Zero dynamic JSON-DOM `Runtime::new` / `Registry` interpretation.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};

pub const COMPOSITION_GRAPH_ID: &str = "android.composition_plugin";
pub const CONTROL_GRAPH_ID: &str = "android.control_command";
pub const CONFIG_EXPORT_GRAPH_ID: &str = "android.config_export";
pub const CONFIG_IMPORT_GRAPH_ID: &str = "android.config_import";
pub const PHASE6_GRAPH_VERSION: &str = "0.1";

#[derive(Debug, Clone, Copy)]
pub struct CompositionPluginColdPolicy {
    pub active_state: &'static str,
    pub missing_runtime_id_err: &'static str,
    pub missing_plugin_id_err: &'static str,
}

pub const DEFAULT_COMPOSITION_PLUGIN_COLD_POLICY: CompositionPluginColdPolicy =
    CompositionPluginColdPolicy {
        active_state: "active",
        missing_runtime_id_err: "composition request requires runtimeId",
        missing_plugin_id_err: "plugin manifest requires pluginId",
    };

#[derive(Debug, Clone)]
pub struct CompositionPluginHotInput {
    pub runtime_id: String,
    pub plugin_id: String,
    pub ui_slots: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ValidatedCompositionRuntime {
    pub runtime_id: String,
    pub plugin_id: String,
    pub ui_slots: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct RegisteredPluginSlots {
    pub plugin_id: String,
    pub ui_slots: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivatedPluginsReceipt {
    pub plugin_id: String,
    pub ui_slots: Vec<String>,
    pub state: &'static str,
}

fn chip_validate_and_compose_runtime(
    cold: &CompositionPluginColdPolicy,
    hot: CompositionPluginHotInput,
) -> Result<ValidatedCompositionRuntime, String> {
    if hot.runtime_id.is_empty() {
        return Err(cold.missing_runtime_id_err.into());
    }
    Ok(ValidatedCompositionRuntime {
        runtime_id: hot.runtime_id,
        plugin_id: hot.plugin_id,
        ui_slots: hot.ui_slots,
    })
}

fn chip_register_plugin_manifest(
    cold: &CompositionPluginColdPolicy,
    composed: ValidatedCompositionRuntime,
) -> Result<RegisteredPluginSlots, String> {
    let _ = &composed.runtime_id;
    if composed.plugin_id.is_empty() {
        return Err(cold.missing_plugin_id_err.into());
    }
    Ok(RegisteredPluginSlots {
        plugin_id: composed.plugin_id,
        ui_slots: composed.ui_slots,
    })
}

fn chip_activate_plugin_slots(
    cold: &CompositionPluginColdPolicy,
    registered: RegisteredPluginSlots,
) -> Result<ActivatedPluginsReceipt, String> {
    Ok(ActivatedPluginsReceipt {
        plugin_id: registered.plugin_id,
        ui_slots: registered.ui_slots,
        state: cold.active_state,
    })
}

#[compile_chips(typed)]
pub fn composition_plugin_chips() -> impl CompositeChip<
    CompositionPluginColdPolicy,
    CompositionPluginHotInput,
    ActivatedPluginsReceipt,
> {
    StaticChain::bind_chips(
        "android.composition_plugin.chips",
        "composition_request",
        "activated_plugins",
        [
            Chip::new(
                "validate_and_compose_runtime",
                "composition_request",
                "composed_runtime",
                Effect::Pure,
                chip_validate_and_compose_runtime,
            ),
            Chip::new(
                "register_plugin_manifest",
                "composed_runtime",
                "registered_slots",
                Effect::Pure,
                chip_register_plugin_manifest,
            ),
            Chip::new(
                "activate_plugin_slots",
                "registered_slots",
                "activated_plugins",
                Effect::Pure,
                chip_activate_plugin_slots,
            ),
        ],
    )
}

pub fn inspect_phase6_chips() -> [Inspection; 1] {
    [composition_plugin_chips().inspect()]
}

pub fn compile_phase6_graphs() -> Result<Vec<String>, CompileError> {
    let _ = inspect_phase6_chips();
    Ok(vec![
        format!("{COMPOSITION_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
        format!("{CONTROL_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
        format!("{CONFIG_EXPORT_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
        format!("{CONFIG_IMPORT_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
    ])
}

fn get_obj<'a>(parent: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    parent.get(key).and_then(Value::as_object)
}

pub fn run_phase6_composition_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let comp = get_obj(inputs, "arc.composition_request").unwrap_or(&empty);
    let manifest = get_obj(inputs, "arc.plugin_manifest").unwrap_or(&empty);

    let runtime_id = comp
        .get("runtimeId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let plugin_id = manifest
        .get("pluginId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let ui_slots = manifest
        .get("uiSlots")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let hot = CompositionPluginHotInput {
        runtime_id,
        plugin_id,
        ui_slots,
    };
    Ok(
        match composition_plugin_chips().run(&DEFAULT_COMPOSITION_PLUGIN_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.activated_plugins": {
                        "pluginId": receipt.plugin_id,
                        "uiSlots": receipt.ui_slots,
                        "state": receipt.state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

pub fn run_phase6_control_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    Ok(crate::ontology::run_control_command_chips(&request))
}

pub fn run_phase6_config_export_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    Ok(crate::ontology::run_config_export_chips(&request))
}

pub fn run_phase6_config_import_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    Ok(crate::ontology::run_config_import_chips(&request))
}
