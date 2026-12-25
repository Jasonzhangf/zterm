// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure Windows / iOS host admission circuits.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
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

zterm_chips_typed!(
    pub host_windows_workspace_target_admit_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.workspace.target_admit", "request", "admitted_target", [
        Chip::new("validate_host_and_port", "request", "validated_endpoint", Effect::Pure, classify_windows_target),
        Chip::new("normalize_session_name", "validated_endpoint", "admitted_target", Effect::Pure, decide_windows_target),
    ])
);
zterm_chips_typed!(
    pub host_windows_remote_access_client_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.remote_access_client", "arc.request", "arc.windows_remote_access_result", [
        Chip::new("select_and_resolve_profile", "arc.request", "arc.profile_resolved", Effect::Pure, classify_windows_remote),
        Chip::new("classify_transport_and_workspace_fact", "arc.profile_resolved", "arc.windows_remote_access_result", Effect::Pure, decide_windows_remote),
    ])
);
zterm_chips_typed!(
    pub host_ios_native_host_admit_bridges_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios.native_host.admit_bridges", "raw_deps", "verified_deps", [
        Chip::new("verify_core_transport_bridges", "raw_deps", "core_verified", Effect::Pure, classify_ios_core),
        Chip::new("verify_device_capability_bridges", "core_verified", "verified_deps", Effect::Pure, decide_ios_capability),
    ])
);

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

zterm_chips_typed!(
    pub host_ios_bridge_binding_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios_host.bind_adapter", "raw_pair", "verified_pair", [
        Chip::new("verify_webview_bridge", "raw_pair", "bridge_checked", Effect::Pure, classify_ios_bridge_binding),
        Chip::new("verify_host_transport", "bridge_checked", "verified_pair", Effect::Pure, decide_ios_bridge_binding),
    ])
);

fn prepare_windows_profile(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let fallback_id = js(&r.table, "fallbackId");
    let id = sel(js(&r.input, "id").is_empty(), fallback_id, js(&r.input, "id"));
    let raw_name = js(&r.input, "name");
    let name = sel(raw_name.trim().is_empty(), js(&r.table, "defaultName"), raw_name.trim().to_string());
    let host = js(&r.input, "bridgeHost").trim().to_string();
    let port = jf(&r.input, "bridgePort");
    let max_port = jf(&r.table, "maxPort");
    let port_ok = port > 0.0 && port <= max_port;
    let bridge_port = sel(port_ok, port.floor() as i64, jf(&r.table, "defaultPort") as i64);
    let raw_token = js(&r.input, "authToken");
    let auth_token = sel(raw_token.is_empty(), Value::Null, json!(raw_token));
    Ok(json!({
        "id": id,
        "name": name,
        "bridgeHost": host,
        "bridgePort": bridge_port,
        "authToken": auth_token,
        "sessionName": js(&r.input, "sessionName").trim(),
    }))
}
fn finalize_windows_profile(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({
        "id": f["id"],
        "name": f["name"],
        "bridgeHost": f["bridgeHost"],
        "bridgePort": f["bridgePort"],
        "authToken": f["authToken"],
        "sessionName": f["sessionName"],
    }))
}

zterm_chips_typed!(
    pub host_windows_profile_normalize_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.profile.normalize", "profile_request", "normalized_profile", [
        Chip::new("normalize_profile_fields", "profile_request", "profile_fields", Effect::Pure, prepare_windows_profile),
        Chip::new("assemble_normalized_profile", "profile_fields", "normalized_profile", Effect::Pure, finalize_windows_profile),
    ])
);

fn inspect_windows_profile_validation(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let host_blank = js(&r.input, "bridgeHost").trim().is_empty();
    let port = jf(&r.input, "bridgePort");
    let min_port = jf(&r.table, "minPort");
    let max_port = jf(&r.table, "maxPort");
    let port_ok = port.fract() == 0.0 && port >= min_port && port <= max_port;
    let session_blank = js(&r.input, "sessionName").trim().is_empty();
    let code = sel(host_blank, "host", sel(!port_ok, "port", sel(session_blank, "session", "")));
    Ok(json!({"table": r.table, "code": code}))
}
fn decide_windows_profile_validation(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    let code = js(&f, "code");
    let error = sel(code.is_empty(), Value::Null, f["table"]["errors"].get(code.as_str()).cloned().unwrap_or(Value::Null));
    Ok(json!({"ok": code.is_empty(), "error": error}))
}

zterm_chips_typed!(
    pub host_windows_profile_validate_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.profile.validate", "profile_validate_request", "profile_validation", [
        Chip::new("classify_profile_error", "profile_validate_request", "profile_error_code", Effect::Pure, inspect_windows_profile_validation),
        Chip::new("resolve_profile_error_message", "profile_error_code", "profile_validation", Effect::Pure, decide_windows_profile_validation),
    ])
);

fn inspect_windows_workspace_open(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let tab_count = jf(&r.input, "tabCount");
    let first_target_null = r.input.get("firstTargetNull").and_then(Value::as_bool).unwrap_or(false);
    let replace_empty = tab_count == 1.0 && first_target_null;
    Ok(json!({"replaceEmpty": replace_empty, "tabCount": tab_count, "firstTargetNull": first_target_null}))
}
fn decide_windows_workspace_open(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({"replaceEmpty": f["replaceEmpty"], "append": !f["replaceEmpty"].as_bool().unwrap_or(false)}))
}

zterm_chips_typed!(
    pub host_windows_workspace_open_plan_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.workspace.open_plan", "workspace_open_request", "workspace_open_plan", [
        Chip::new("detect_empty_tab_replacement", "workspace_open_request", "open_replacement_fact", Effect::Pure, inspect_windows_workspace_open),
        Chip::new("commit_open_tab_plan", "open_replacement_fact", "workspace_open_plan", Effect::Pure, decide_windows_workspace_open),
    ])
);

fn inspect_windows_workspace_close(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let pane_tab_count = jf(&r.input, "paneTabCount");
    let closing_active = r.input.get("closingActive").and_then(Value::as_bool).unwrap_or(false);
    let closing_index = jf(&r.input, "closingIndex");
    let remaining_count = jf(&r.input, "remainingCount");
    let close_pane = pane_tab_count <= 1.0;
    let next_index = sel(closing_active && remaining_count > 0.0, closing_index.min(remaining_count - 1.0) as i64, -1);
    Ok(json!({"closePane": close_pane, "nextActiveIndex": next_index}))
}
fn decide_windows_workspace_close(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({"closePane": f["closePane"], "nextActiveIndex": f["nextActiveIndex"]}))
}

zterm_chips_typed!(
    pub host_windows_workspace_close_plan_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.workspace.close_plan", "workspace_close_request", "workspace_close_plan", [
        Chip::new("select_close_transition", "workspace_close_request", "close_transition", Effect::Pure, inspect_windows_workspace_close),
        Chip::new("commit_close_tab_plan", "close_transition", "workspace_close_plan", Effect::Pure, decide_windows_workspace_close),
    ])
);

fn inspect_windows_workspace_move(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let same_pane = r.input.get("samePane").and_then(Value::as_bool).unwrap_or(false);
    let source_found = r.input.get("sourceFound").and_then(Value::as_bool).unwrap_or(false);
    let target_found = r.input.get("targetFound").and_then(Value::as_bool).unwrap_or(false);
    let tab_found = r.input.get("tabFound").and_then(Value::as_bool).unwrap_or(false);
    let tab_has_target = r.input.get("tabHasTarget").and_then(Value::as_bool).unwrap_or(false);
    let remaining_source = jf(&r.input, "remainingSourceCount");
    let target_count = jf(&r.input, "targetTabCount");
    let target_first_empty = r.input.get("targetFirstTabIsEmpty").and_then(Value::as_bool).unwrap_or(false);
    let allowed = !same_pane && source_found && target_found && tab_found && tab_has_target;
    let source_needs_empty = allowed && remaining_source <= 0.0;
    let replace_target_empty = allowed && target_count == 1.0 && target_first_empty;
    Ok(json!({
        "allowed": allowed,
        "sourceNeedsEmpty": source_needs_empty,
        "replaceTargetEmpty": replace_target_empty,
    }))
}
fn decide_windows_workspace_move(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({
        "allowed": f["allowed"],
        "sourceNeedsEmpty": f["sourceNeedsEmpty"],
        "replaceTargetEmpty": f["replaceTargetEmpty"],
    }))
}

zterm_chips_typed!(
    pub host_windows_workspace_move_plan_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("windows.workspace.move_plan", "workspace_move_request", "workspace_move_plan", [
        Chip::new("evaluate_move_admission", "workspace_move_request", "move_admission", Effect::Pure, inspect_windows_workspace_move),
        Chip::new("commit_move_tab_plan", "move_admission", "workspace_move_plan", Effect::Pure, decide_windows_workspace_move),
    ])
);

fn prepare_ios_lifecycle_signal(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let value = r.input.get("value").cloned().unwrap_or(Value::Null);
    let valid = value.as_str().map_or(false, |s| {
        r.table["signals"].as_array().map_or(false, |signals| signals.iter().any(|item| item.as_str() == Some(s)))
    });
    Ok(json!({"table": r.table, "valid": valid}))
}
fn finalize_ios_lifecycle_signal(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({"valid": f["valid"]}))
}

zterm_chips_typed!(
    pub ios_host_lifecycle_signal_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios.host.lifecycle_signal", "ios_lifecycle_request", "ios_lifecycle_validation", [
        Chip::new("validate_ios_lifecycle_signal", "ios_lifecycle_request", "ios_lifecycle_fact", Effect::Pure, prepare_ios_lifecycle_signal),
        Chip::new("resolve_ios_lifecycle_validation", "ios_lifecycle_fact", "ios_lifecycle_validation", Effect::Pure, finalize_ios_lifecycle_signal),
    ])
);

fn classify_ios_app_state(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let has_state = r.input.get("hasState").and_then(Value::as_bool).unwrap_or(false);
    let is_active = r.input.get("isActive").and_then(Value::as_bool).unwrap_or(false);
    let battery_present = r.input.get("batteryLevelPresent").and_then(Value::as_bool).unwrap_or(false);
    let battery = jf(&r.input, "batteryLevel");
    let threshold = jf(&r.table, "lowBatteryThreshold");
    let inactive = !has_state || !is_active;
    let low = has_state && is_active && battery_present && battery < threshold;
    let signal = sel(
        inactive,
        js(&r.table, "backgroundSignal"),
        sel(low, js(&r.table, "lowBatterySignal"), js(&r.table, "foregroundSignal")),
    );
    Ok(json!({"invalid": !has_state, "signal": signal}))
}
fn decide_ios_app_state(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({"invalid": f["invalid"], "signal": f["signal"]}))
}

zterm_chips_typed!(
    pub ios_device_app_state_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios.device.app_state", "ios_app_state_request", "ios_app_state_projection", [
        Chip::new("classify_ios_app_state", "ios_app_state_request", "ios_app_state_fact", Effect::Pure, classify_ios_app_state),
        Chip::new("resolve_ios_app_state_signal", "ios_app_state_fact", "ios_app_state_projection", Effect::Pure, decide_ios_app_state),
    ])
);

fn classify_ios_ime_context(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let is_showing = r.input.get("isShowing").and_then(Value::as_bool).unwrap_or(false);
    let raw_height = jf(&r.input, "keyboardHeight");
    let valid_height = raw_height.fract() == 0.0 && raw_height >= 0.0 && raw_height <= 9_007_199_254_740_991.0;
    let raw_mode = js(&r.input, "inputMode");
    let default_mode = js(&r.table, "defaultMode");
    let mapped_mode = r.table["modes"].get(raw_mode.as_str()).and_then(Value::as_str).map(str::to_string).unwrap_or(default_mode);
    Ok(json!({
        "invalid": !valid_height,
        "visibility": sel(is_showing, "visible", "hidden"),
        "keyboardHeight": raw_height as i64,
        "inputMode": mapped_mode,
    }))
}
fn decide_ios_ime_context(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({
        "invalid": f["invalid"],
        "visibility": f["visibility"],
        "keyboardHeight": f["keyboardHeight"],
        "inputMode": f["inputMode"],
    }))
}

zterm_chips_typed!(
    pub ios_ime_project_context_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios.ime.project_context", "ios_ime_request", "ios_ime_context", [
        Chip::new("classify_ios_ime_context", "ios_ime_request", "ios_ime_context_fact", Effect::Pure, classify_ios_ime_context),
        Chip::new("resolve_ios_ime_context", "ios_ime_context_fact", "ios_ime_context", Effect::Pure, decide_ios_ime_context),
    ])
);

fn classify_ios_permission(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let field = js(&r.input, "field");
    let value = r.input.get("value").cloned().unwrap_or(Value::Null);
    let allowed = sel(field == "kind", r.table["kinds"].clone(), r.table["states"].clone());
    let valid = value.as_str().map_or(false, |s| {
        allowed.as_array().map_or(false, |items| items.iter().any(|item| item.as_str() == Some(s)))
    });
    Ok(json!({"valid": valid, "value": value}))
}
fn decide_ios_permission(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    Ok(json!({"valid": f["valid"], "value": f["value"]}))
}

zterm_chips_typed!(
    pub ios_permissions_validate_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios.permissions.validate", "ios_permission_request", "ios_permission_validation", [
        Chip::new("classify_ios_permission", "ios_permission_request", "ios_permission_fact", Effect::Pure, classify_ios_permission),
        Chip::new("resolve_ios_permission_validation", "ios_permission_fact", "ios_permission_validation", Effect::Pure, decide_ios_permission),
    ])
);

fn scan_ios_control_payload(_: &HostColdPolicy, r: HostValueRequest) -> Result<Value, String> {
    let keys: Vec<&str> = r.table["controlKeys"].as_array().map_or(Vec::new(), |items| {
        items.iter().filter_map(Value::as_str).collect()
    });
    let mut offending: Option<String> = None;
    let mut offending_path: Option<String> = None;
    let mut stack: Vec<(String, &Value)> = vec![(String::new(), &r.input["payload"])];
    while let Some((base, v)) = stack.pop() {
        let hit = v.as_object().and_then(|obj| {
            obj.keys().find(|k| keys.contains(&k.as_str())).cloned()
        });
        let hit_path = hit.as_ref().map(|_| base.clone());
        let unseen = offending.is_none();
        offending = offending.or(hit.filter(|_| unseen));
        offending_path = offending_path.or(hit_path.filter(|_| unseen));
        let mut children: Vec<(String, &Value)> = mux::mux_opt_lazy(v
            .as_object()
            .map(|obj| {
                obj.iter()
                    .map(|(k, child)| {
                        let path = sel(base.is_empty(), k.clone(), format!("{base}.{k}"));
                        (path, child)
                    })
                    .collect()
            }), |value| value, || {
                v.as_array()
                    .map(|items| {
                        items
                            .iter()
                            .enumerate()
                            .map(|(idx, child)| (format!("{base}[{idx}]"), child))
                            .collect()
                    })
                    .unwrap_or_default()
            });
        stack.append(&mut children);
    }
    Ok(json!({"table": r.table, "offendingKey": offending, "offendingPath": offending_path}))
}
fn decide_ios_control_payload(_: &HostColdPolicy, f: Value) -> Result<Value, String> {
    let key = f["offendingKey"].clone();
    Ok(json!({"ok": key.is_null(), "offendingKey": key, "offendingPath": f["offendingPath"]}))
}

zterm_chips_typed!(
    pub ios_host_control_payload_chips,
    CompositeChip<HostColdPolicy, HostValueRequest, Value>,
    StaticChain::bind_chips("ios.host.control_payload", "ios_control_payload_request", "ios_control_payload_validation", [
        Chip::new("scan_ios_control_payload", "ios_control_payload_request", "ios_control_payload_fact", Effect::Pure, scan_ios_control_payload),
        Chip::new("resolve_ios_control_payload", "ios_control_payload_fact", "ios_control_payload_validation", Effect::Pure, decide_ios_control_payload),
    ])
);
