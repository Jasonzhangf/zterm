//! DAGpipe Phase 6 operators: `composition_plugin` SESE graph + direct delegation
//! to compile-time 4-slot `#[compile_chips(typed)]` circuits in `ontology.rs` for
//! `control_command`, `config_export`, and `config_import` (dead duplicate dynamic
//! `Control*` and `Config*` Operator structs physically ablated).

use pipeline_runtime::*;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

const COMPOSITION_GRAPH_JSON: &str =
    include_str!("../../../docs/dagpipe/android-composition-plugin.graph.json");

pub const COMPOSITION_GRAPH_ID: &str = "android.composition_plugin";
pub const CONTROL_GRAPH_ID: &str = "android.control_command";
pub const CONFIG_EXPORT_GRAPH_ID: &str = "android.config_export";
pub const CONFIG_IMPORT_GRAPH_ID: &str = "android.config_import";
pub const PHASE6_GRAPH_VERSION: &str = "0.1";

fn obj(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn inputs(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        other => vec![other],
    }
}

fn get_str<'a>(object: &'a Map<String, Value>, key: &str) -> &'a str {
    object.get(key).and_then(Value::as_str).unwrap_or("")
}

fn make_registry() -> Registry {
    let mut registry = Registry::default();
    macro_rules! register {
        ($op:expr) => {
            registry.register($op).expect("register operator")
        };
    }
    register!(CompositionValidatePorts);
    register!(CompositionCompose);
    register!(PluginReadManifest);
    register!(PluginRegisterCapabilities);
    register!(PluginRegisterUISlots);
    register!(PluginActivate);
    crate::sese_core::register_sese_operators(&mut registry);
    registry
}

fn shared_registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(make_registry)
}

fn composition_plan() -> Result<&'static crate::sese_core::CachedGraphPlan, &'static CompileError> {
    static PLAN: OnceLock<Result<crate::sese_core::CachedGraphPlan, CompileError>> =
        OnceLock::new();
    PLAN.get_or_init(|| crate::sese_core::build_cached_plan(COMPOSITION_GRAPH_JSON, shared_registry()))
        .as_ref()
}

pub fn compile_phase6_graphs() -> Result<Vec<String>, CompileError> {
    composition_plan().map_err(Clone::clone)?;
    Ok(vec![
        format!("{COMPOSITION_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
        format!("{CONTROL_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
        format!("{CONFIG_EXPORT_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
        format!("{CONFIG_IMPORT_GRAPH_ID}@{PHASE6_GRAPH_VERSION}"),
    ])
}

pub fn run_phase6_composition_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    crate::sese_core::run_cached_plan(composition_plan(), request)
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

struct CompositionValidatePorts;

impl Operator for CompositionValidatePorts {
    fn name(&self) -> &'static str {
        "client.composition_root.validate_ports"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let request = obj(inputs(input).first().cloned().unwrap_or_default());
        let runtime_id = get_str(&request, "runtimeId").to_string();
        if runtime_id.is_empty() {
            return Err("composition request requires runtimeId".into());
        }
        Ok(json!({
            "runtimeId": runtime_id,
            "ports": request.get("ports").cloned().unwrap_or_else(|| json!([])),
            "state": "validated",
        }))
    }
}

struct CompositionCompose;

impl Operator for CompositionCompose {
    fn name(&self) -> &'static str {
        "client.composition_root.compose"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let validated = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "runtimeId": get_str(&validated, "runtimeId"),
            "state": "composed",
        }))
    }
}

struct PluginReadManifest;

impl Operator for PluginReadManifest {
    fn name(&self) -> &'static str {
        "client.plugin_host.read_manifest"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let values = inputs(input);
        let _runtime = obj(values.first().cloned().unwrap_or_default());
        let manifest = obj(values.get(1).cloned().unwrap_or_default());
        let plugin_id = get_str(&manifest, "pluginId").to_string();
        if plugin_id.is_empty() {
            return Err("plugin manifest requires pluginId".into());
        }
        Ok(json!({
            "pluginId": plugin_id,
            "capabilities": manifest.get("capabilities").cloned().unwrap_or_else(|| json!([])),
            "uiSlots": manifest.get("uiSlots").cloned().unwrap_or_else(|| json!([])),
            "state": "read",
        }))
    }
}

struct PluginRegisterCapabilities;

impl Operator for PluginRegisterCapabilities {
    fn name(&self) -> &'static str {
        "client.plugin_host.register_capabilities"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let manifest = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "pluginId": get_str(&manifest, "pluginId"),
            "capabilities": manifest.get("capabilities").cloned().unwrap_or_else(|| json!([])),
            "uiSlots": manifest.get("uiSlots").cloned().unwrap_or_else(|| json!([])),
            "state": "registered",
        }))
    }
}

struct PluginRegisterUISlots;

impl Operator for PluginRegisterUISlots {
    fn name(&self) -> &'static str {
        "client.plugin_host.register_ui_slots"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let capability = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "pluginId": get_str(&capability, "pluginId"),
            "uiSlots": capability.get("uiSlots").cloned().unwrap_or_else(|| json!([])),
            "state": "registered",
        }))
    }
}

struct PluginActivate;

impl Operator for PluginActivate {
    fn name(&self) -> &'static str {
        "client.plugin_host.activate"
    }

    fn version(&self) -> &'static str {
        "0.1"
    }

    fn output_type(&self) -> ValueType {
        ValueType::Object
    }

    fn execute(&self, input: Value, _context: &OperatorContext) -> Result<Value, String> {
        let slots = obj(inputs(input).first().cloned().unwrap_or_default());
        Ok(json!({
            "pluginId": get_str(&slots, "pluginId"),
            "uiSlots": slots.get("uiSlots").cloned().unwrap_or_else(|| json!([])),
            "state": "active",
        }))
    }
}
