// @chip:circuit-pure
//! Pure Windows / iOS host admission circuits.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct HostColdPolicy;

pub const DEFAULT_HOST_COLD_POLICY: HostColdPolicy = HostColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HostValueRequest {
    #[serde(default)]
    pub table: Value,
    #[serde(default)]
    pub input: Value,
}

fn sel<T>(c: bool, a: T, b: T) -> T { c.then_some(a).unwrap_or(b) }
fn js(v: &Value, k: &str) -> String { v.get(k).and_then(Value::as_str).unwrap_or("").to_string() }
fn jf(v: &Value, k: &str) -> f64 { v.get(k).and_then(Value::as_f64).unwrap_or(0.0) }
fn truthy(v: &Value) -> bool {
    !v.is_null()
        && v != &Value::Bool(false)
        && v != &json!(0)
        && !v.as_str().map_or(false, |s| s.is_empty())
}

fn classify_windows_target(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let host = js(&r.input, "host").trim().to_string();
    let port = jf(&r.input, "port");
    let min_port = jf(&r.table, "minPort");
    let max_port = jf(&r.table, "maxPort");
    let host_ok = !host.is_empty();
    host_ok.then_some(()).ok_or_else(|| "WINDOWS_TARGET_HOST_REQUIRED".to_string())?;
    let port_ok = port.fract() == 0.0 && port >= min_port && port <= max_port;
    port_ok.then_some(()).ok_or_else(|| "WINDOWS_TARGET_PORT_INVALID".to_string())?;
    Ok(json!({"table": r.table, "endpoint": format!("{}:{}", host, port as i64), "rawSession": r.input.get("sessionName").cloned().unwrap_or(Value::Null)}))
}
fn decide_windows_target(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    let fallback = js(&f["table"], "defaultSessionName");
    let raw = js(&f, "rawSession").trim().to_string();
    let session_name = (!raw.is_empty()).then_some(raw).unwrap_or(fallback);
    Ok(json!({"endpoint": f["endpoint"], "sessionName": session_name}))
}

fn classify_windows_remote(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let raw_count = jf(&r.input, "activePaneCount").max(0.0);
    let max_panes = jf(&r.table, "maxActivePanes");
    let clamped = raw_count.min(max_panes);
    let cleanup = r.input.get("cleanupRequested").and_then(Value::as_bool).unwrap_or(false);
    let profile_selected = r.input.get("profileSelected").and_then(Value::as_bool).unwrap_or(false);
    let transport_connected = r.input.get("transportConnected").and_then(Value::as_bool).unwrap_or(false);
    let file_browser = r.input.get("fileBrowserRequested").and_then(Value::as_bool).unwrap_or(false);
    let fact = sel(cleanup, "cleanup_requested".to_string(),
        sel(!profile_selected, "profile_missing".to_string(),
            sel(!transport_connected, "transport_disconnected".to_string(),
                sel(file_browser, "connected_with_files".to_string(), "connected_terminal_only".to_string()))));
    Ok(json!({"table": r.table, "fact": fact, "clampedPaneCount": clamped}))
}
fn decide_windows_remote(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    let rows = f["table"].get("rows").and_then(Value::as_array).cloned().unwrap_or_default();
    let fact = js(&f, "fact");
    let pred = |row: &Value| row.get("fact").and_then(Value::as_str) == Some(fact.as_str());
    let row = lut::lookup_unique(&rows, pred).cloned().map_err(|e| e.to_string())?;
    Ok(json!({
        "fact": row["fact"],
        "primaryOperator": row["op"],
        "terminalStatus": row["terminalStatus"],
        "showFileBrowser": row["showFileBrowser"],
        "clampedPaneCount": f["clampedPaneCount"],
    }))
}

fn classify_ios_core(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let bridge = truthy(&r.input["bridge"]);
    let transport = truthy(&r.input["transport"]);
    (bridge && transport).then_some(()).ok_or_else(|| js(&r.table, "coreErrorMessage"))?;
    Ok(json!({"table": r.table, "deps": r.input}))
}
fn decide_ios_capability(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    let deps = &f["deps"];
    let lifecycle = truthy(&deps["lifecycleBridge"]);
    let permissions = truthy(&deps["permissionsBridge"]);
    let ime = truthy(&deps["imeBridge"]);
    (lifecycle && permissions && ime).then_some(()).ok_or_else(|| js(&f["table"], "capabilityErrorMessage"))?;
    Ok(deps.clone())
}

#[compile_chips(typed)]
pub fn host_windows_workspace_target_admit_chips() -> impl CompositeChip<HostColdPolicy, HostValueRequest, Value> {
    StaticChain::bind_chips("windows.workspace.target_admit", "request", "admitted_target", [
        Chip::new("validate_host_and_port", "request", "validated_endpoint", Effect::Pure, classify_windows_target),
        Chip::new("normalize_session_name", "validated_endpoint", "admitted_target", Effect::Pure, decide_windows_target),
    ])
}
#[compile_chips(typed)]
pub fn host_windows_remote_access_client_chips() -> impl CompositeChip<HostColdPolicy, HostValueRequest, Value> {
    StaticChain::bind_chips("windows.remote_access_client", "arc.request", "arc.windows_remote_access_result", [
        Chip::new("select_and_resolve_profile", "arc.request", "arc.profile_resolved", Effect::Pure, classify_windows_remote),
        Chip::new("classify_transport_and_workspace_fact", "arc.profile_resolved", "arc.windows_remote_access_result", Effect::Pure, decide_windows_remote),
    ])
}
#[compile_chips(typed)]
pub fn host_ios_native_host_admit_bridges_chips() -> impl CompositeChip<HostColdPolicy, HostValueRequest, Value> {
    StaticChain::bind_chips("ios.native_host.admit_bridges", "raw_deps", "verified_deps", [
        Chip::new("verify_core_transport_bridges", "raw_deps", "core_verified", Effect::Pure, classify_ios_core),
        Chip::new("verify_device_capability_bridges", "core_verified", "verified_deps", Effect::Pure, decide_ios_capability),
    ])
}

fn classify_ios_bridge_binding(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let is_obj = |v: &Value| v.is_object() || v.is_array();
    is_obj(&r.input["bridge"]).then_some(()).ok_or_else(|| js(&r.table, "missingBridgeMessage"))?;
    Ok(json!({"table": r.table, "pair": r.input}))
}
fn decide_ios_bridge_binding(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    let is_obj = |v: &Value| v.is_object() || v.is_array();
    is_obj(&f["pair"]["transport"]).then_some(()).ok_or_else(|| js(&f["table"], "missingTransportMessage"))?;
    Ok(f["pair"].clone())
}

#[compile_chips(typed)]
pub fn host_ios_bridge_binding_chips() -> impl CompositeChip<HostColdPolicy, HostValueRequest, Value> {
    StaticChain::bind_chips("ios_host.bind_adapter", "raw_pair", "verified_pair", [
        Chip::new("verify_webview_bridge", "raw_pair", "bridge_checked", Effect::Pure, classify_ios_bridge_binding),
        Chip::new("verify_host_transport", "bridge_checked", "verified_pair", Effect::Pure, decide_ios_bridge_binding),
    ])
}
