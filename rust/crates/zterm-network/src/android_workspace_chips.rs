// @chip:circuit-pure
//! Android workspace / connections / tmux / file-transfer table decisions.
//!
//! The TS shells keep table constants and IO orchestration; every row decision
//! executes here through `pipeline_runtime::operators::lut` so the remaining
//! Android workspace policies do not branch on tables in TypeScript.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::operators::mux;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::policy_table;

#[derive(Debug, Clone, Copy, Default)]
pub struct AndroidWorkspaceColdPolicy;

pub const DEFAULT_ANDROID_WORKSPACE_COLD_POLICY: AndroidWorkspaceColdPolicy = AndroidWorkspaceColdPolicy;

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct WorkspaceTableRequest {
    #[serde(default)]
    pub table: Value,
    #[serde(default)]
    pub input: Value,
}

fn table_of(f: &Value) -> Vec<Value> {
    f.get("table").and_then(Value::as_array).cloned().unwrap_or_default()
}

fn input_of(f: &Value) -> Value {
    f.get("input").cloned().unwrap_or(Value::Null)
}

fn jb(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn js<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn jf(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn ji(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(Value::as_f64).map(|n| n as i64).unwrap_or(0)
}

fn truthy(v: &Value, key: &str) -> bool {
    v.get(key).map(|item| !item.is_null() && item != &Value::Bool(false)).unwrap_or(false)
}

fn opt_number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn row_matches_exact(row: &Value, facts: &Value) -> bool {
    facts
        .as_object()
        .map(|map| {
            map.iter().all(|(key, value)| {
                row.get(key).map_or(true, |row_value| {
                    row_value.is_null() || row_value == value || row_value.as_str() == Some("*")
                })
            })
        })
        .unwrap_or(true)
}

fn pick_exact_rows(rows: &[Value], facts: &Value, ordered: bool) -> Result<Value, String> {
    let matched = mux::mux2_lazy(ordered, (), |_| lut::lookup_ordered(rows, |row| row_matches_exact(row, facts)), |_| lut::lookup_unique(rows, |row| row_matches_exact(row, facts)));
    matched.cloned().map_err(|err| err.to_string())
}

fn classify_table(_: &AndroidWorkspaceColdPolicy, request: WorkspaceTableRequest) -> Result<Value, String> {
    Ok(json!({ "table": request.table, "input": request.input }))
}

fn decide_exact(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    pick_exact_rows(&table_of(&f), &input_of(&f), false)
}

fn decide_ordered(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    pick_exact_rows(&table_of(&f), &input_of(&f), true)
}

fn decide_fact(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let flags = input_of(&f);
    lut::lookup_ordered(&rows, |row| {
        mux::mux2_lazy(js(row, "fact")
            .len()
            .gt(&0), (), |_| jb(&flags, js(row, "fact")), |_| false)
    })
    .cloned()
    .map_err(|err| err.to_string())
}

fn decide_range(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let input = input_of(&f);
    let facts = input.get("facts").cloned().unwrap_or(Value::Null);
    let value = jf(&input, "value").unwrap_or(0.0);
    let min_field = js(&input, "minField");
    let max_field = js(&input, "maxField");
    lut::lookup_ordered(&rows, |row| {
        let min_ok = opt_number(row, min_field).map_or(true, |bound| value >= bound);
        let max_ok = opt_number(row, max_field).map_or(true, |bound| value <= bound);
        row_matches_exact(row, &facts) && min_ok && max_ok
    })
    .cloned()
    .map_err(|err| err.to_string())
}

fn first_index_of_number(slots: &[Value], slot: i64) -> Option<usize> {
    slots
        .iter()
        .enumerate()
        .find(|(_, value)| value.as_f64().map(|n| n as i64) == Some(slot))
        .map(|(index, _)| index)
}

fn positive_integer_string(value: &str) -> bool {
    let mut chars = value.chars();
    let first = chars.next();
    let rest_ok = chars.all(|ch| ch.is_ascii_digit());
    first.map_or(false, |ch| ch.is_ascii_digit() && ch != '0') && rest_ok
}

fn stream_member_flags(input: &Value) -> Vec<bool> {
    let kind = js(input, "kind");
    let count = ji(input, "count");
    let index = ji(input, "index");
    let slots = input.get("slots").and_then(Value::as_array).cloned().unwrap_or_default();
    let target = input.get("target").cloned().unwrap_or(Value::Null);
    let previous = input.get("previous").and_then(Value::as_array).cloned().unwrap_or_default();
    let mode = js(input, "mode");
    let slot = slots.get(index.max(0) as usize).and_then(Value::as_f64).map(|n| n as i64).unwrap_or(-1);
    let slot_integer = slots.get(index.max(0) as usize).and_then(Value::as_f64).map_or(false, |n| n.fract() == 0.0);
    let slot_unique = first_index_of_number(&slots, slot) == Some(index.max(0) as usize);

    let width = target.get("sourcePixelWidth").and_then(Value::as_f64);
    let height = target.get("sourcePixelHeight").and_then(Value::as_f64);
    let width_missing = width.is_none();
    let height_missing = height.is_none();
    let pixels_ok = (width_missing && height_missing)
        || (width.map_or(false, |n| n > 0.0 && n.fract() == 0.0)
            && height.map_or(false, |n| n > 0.0 && n.fract() == 0.0));

    let video_kind = target.get("videoTarget").and_then(|v| v.get("kind")).and_then(Value::as_str).unwrap_or("");
    let composite = target.get("compositeWindows").and_then(Value::as_array).map_or(0, Vec::len);
    let target_created = target.is_object();

    let pid = target.get("videoTarget").and_then(|v| v.get("pid")).and_then(Value::as_f64);
    let window_id = target
        .get("videoTarget")
        .and_then(|v| v.get("windowId"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let identity_ok = pid.map_or(false, |n| n > 0.0 && n.fract() == 0.0) && positive_integer_string(window_id);

    let target_id = target
        .get("videoTarget")
        .and_then(|v| v.get("windowId"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let duplicate = previous.iter().any(|item| {
        item.get("videoTarget")
            .and_then(|v| v.get("windowId"))
            .and_then(Value::as_str)
            == Some(target_id)
    });

    vec![
        (kind == "stream" || kind == "host-browser") && count >= 2 && count <= 5,
        slots.len() as i64 == count && slot_integer && slot >= 1 && slot <= 5 && slot_unique,
        pixels_ok,
        target_created && video_kind == "app-window" && !jb(input, "targetIsDesktop") && composite == 0,
        target_created && identity_ok,
        target_created && !duplicate,
        mode == "single" || truthy(&target, "workspaceAtlas"),
        mode == "single" || truthy(&target, "workspaceAtlasSlots"),
    ]
}

fn decide_stream_member(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let input = input_of(&f);
    let check_index = ji(&input, "checkIndex");
    let issue = js(&input, "issue");
    let flags = stream_member_flags(&input);
    let passed = flags.get(check_index.max(0) as usize).copied().unwrap_or(false);
    lut::lookup_unique(&rows, |row| js(row, "issue") == issue && jb(row, "accept") == passed)
        .cloned()
        .map_err(|err| err.to_string())
}

fn atlas_present(facts: &Value) -> bool {
    facts.get("atlas").map_or(false, |v| v.is_array())
}

const SUPPORTED_INTERACTIVE_TARGET_KINDS: [&str; 2] = ["app-window", "android-display"];

fn input_supported(facts: &Value) -> bool {
    let target = facts.get("state").and_then(|state| state.get("target")).cloned().unwrap_or(Value::Null);
    let video_kind = target.get("videoTarget").and_then(|v| v.get("kind")).and_then(Value::as_str);
    let input_kind = target.get("inputTarget").and_then(|v| v.get("kind")).and_then(Value::as_str);
    let kind_supported = video_kind
        .map(|kind| SUPPORTED_INTERACTIVE_TARGET_KINDS.contains(&kind))
        .unwrap_or(false)
        && video_kind == input_kind;
    js(&target, "streamMode") == "interactive"
        && kind_supported
        && js(&target, "inputRoute") == "os-event"
        && js(&target, "focusPolicy") == "bring-to-focus"
}

fn workspace_focus_conditions(facts: &Value) -> Value {
    let workspace = jb(facts, "workspace");
    let candidate = jb(facts, "candidate");
    let focused = jb(facts, "focused");
    let blocked = jb(facts, "blocked");
    let session = facts.get("session").and_then(Value::as_str).filter(|s| s.len() > 0);
    let state = facts.get("state").cloned().unwrap_or(Value::Null);
    let focus = facts.get("focus").cloned().unwrap_or(Value::Null);
    let phase = js(&state, "phase");
    let stream_id = js(&state, "streamId");
    let stream_status = js(&state, "streamStatus");
    let stream_started = jb(&state, "streamStarted");
    let stream_handoff = jb(&state, "streamHandoff");
    let target = state.get("target").cloned().unwrap_or(Value::Null);
    let target_stream_id = js(&target, "streamTargetId");
    let focus_phase = js(&focus, "phase");
    let focus_stream_id = js(&focus, "focusStreamId");
    let active_target_id = js(&focus, "activeTargetId");
    let pending_target_id = js(&focus, "pendingTargetId");
    let unresolved = jb(&focus, "unresolvedAcceptance");
    let workspace_slot_id = facts.get("workspaceSlotId").and_then(Value::as_str).unwrap_or("");
    let requested = facts.get("requested").and_then(Value::as_str).unwrap_or("");
    let slot = facts.get("slot").and_then(Value::as_str).unwrap_or("");
    let receipt = focus.get("workspaceReceipt").cloned().unwrap_or(Value::Null);
    let receipt_revision = receipt.get("revision").and_then(Value::as_f64);
    let focus_revision = focus.get("revision").and_then(Value::as_f64);
    let atlas = atlas_present(facts);

    let selected = !candidate && (!workspace || focused);
    let visible = selected && !blocked;
    let receipt_ok = js(&receipt, "slotId") == workspace_slot_id
        && receipt.get("sessionId").and_then(Value::as_str) == session
        && receipt.get("streamId").and_then(Value::as_str) == Some(stream_id);
    let receiver = phase == "targetLocked"
        && session.is_some()
        && stream_id.len() > 0
        && stream_status != "error"
        && (!workspace
            || (stream_started && !stream_handoff && workspace_slot_id.len() > 0 && receipt_ok));
    let live = visible && receiver;
    let atlas_contains = facts
        .get("atlas")
        .and_then(Value::as_array)
        .map(|items| items.iter().any(|item| item.as_str() == Some(requested)))
        .unwrap_or(false);
    let slot_matches = !atlas
        || (requested.len() > 0 && requested == slot && atlas_contains && !requested.is_empty());
    let projected = live && slot_matches;
    let pending = phase == "targetLocked"
        && stream_id == focus_stream_id
        && (mux::mux_opt_lazy(mux::mux2_lazy((focus_phase == "focus-committed"), (), |_| Some( active_target_id.len() > 0 && active_target_id != target_stream_id), |_| None), |value| value, || {
                pending_target_id.len() > 0 && (focus_phase != "error" || unresolved)
            }));
    let confirmed = phase == "targetLocked"
        && (!atlas || requested == target_stream_id)
        && focus_phase == "focus-committed"
        && pending_target_id.len() == 0
        && !unresolved
        && focus_stream_id == stream_id
        && active_target_id == target_stream_id
        && receipt_revision == focus_revision;
    let bound = projected && workspace.then_some(confirmed).unwrap_or(!pending);
    let editable = phase == "targetLocked" && input_supported(facts);

    json!({
        "not-selected": !selected,
        "selected-blocked": selected && blocked,
        "visible-no-receiver": visible && !receiver,
        "live-slot-mismatch": live && !slot_matches,
        "projected-workspace-atlas-unconfirmed": projected && workspace && atlas && !confirmed,
        "projected-workspace-no-atlas-unconfirmed-not-pending": projected && workspace && !atlas && !confirmed && !pending,
        "projected-no-workspace-or-no-atlas-pending": projected && (!workspace || !atlas) && pending,
        "bound-not-editable": bound && !editable,
        "bound-editable": bound && editable,
    })
}

fn decide_state_fact(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let input = input_of(&f);
    let state = js(&input, "state");
    let flags = input.get("facts").cloned().unwrap_or(Value::Null);
    lut::lookup_ordered(&rows, |row| {
        let row_state = js(row, "state");
        (row_state == "any" || row_state == state) && jb(&flags, js(row, "fact"))
    })
    .cloned()
    .map_err(|err| err.to_string())
}

fn decide_state_fact_unique(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let input = input_of(&f);
    let state = js(&input, "state");
    let flags = input.get("facts").cloned().unwrap_or(Value::Null);
    lut::lookup_unique(&rows, |row| {
        let row_state = js(row, "state");
        (row_state == "any" || row_state == state) && jb(&flags, js(row, "fact"))
    })
    .cloned()
    .map_err(|err| err.to_string())
}

fn decide_remote_window_recovery(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let context = request["input"].clone();
    let rules = request["rules"].clone();
    policy_table::pick_rule(&context, &rules).ok_or_else(|| "remote-window-recovery-no-rule".to_string())
}

fn decide_focus(_: &AndroidWorkspaceColdPolicy, f: Value) -> Result<Value, String> {
    let rows = table_of(&f);
    let conditions = workspace_focus_conditions(&input_of(&f));
    lut::lookup_unique(&rows, |row| jb(&conditions, js(row, "condition")))
        .cloned()
        .map_err(|err| err.to_string())
}

#[compile_chips(typed)]
pub fn android_workspace_decide_exact_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.decide_exact.chips", "workspace_decision_request", "workspace_decision_row", [
        Chip::new("android_workspace.exact.classify", "workspace_decision_request", "workspace_classified_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.exact.decide", "workspace_classified_request", "workspace_decision_row", Effect::Pure, decide_exact),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_decide_ordered_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.decide_ordered.chips", "workspace_ordered_request", "workspace_ordered_row", [
        Chip::new("android_workspace.ordered.classify", "workspace_ordered_request", "workspace_classified_ordered_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.ordered.decide", "workspace_classified_ordered_request", "workspace_ordered_row", Effect::Pure, decide_ordered),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_decide_fact_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.decide_fact.chips", "workspace_fact_request", "workspace_fact_row", [
        Chip::new("android_workspace.fact.classify", "workspace_fact_request", "workspace_classified_fact_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.fact.decide", "workspace_classified_fact_request", "workspace_fact_row", Effect::Pure, decide_fact),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_decide_range_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.decide_range.chips", "workspace_range_request", "workspace_range_row", [
        Chip::new("android_workspace.range.classify", "workspace_range_request", "workspace_classified_range_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.range.decide", "workspace_classified_range_request", "workspace_range_row", Effect::Pure, decide_range),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_stream_member_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.stream_member.chips", "workspace_stream_member_request", "workspace_stream_member_plan", [
        Chip::new("android_workspace.stream_member.classify", "workspace_stream_member_request", "workspace_classified_stream_member_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.stream_member.decide", "workspace_classified_stream_member_request", "workspace_stream_member_plan", Effect::Pure, decide_stream_member),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_state_fact_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.state_fact.chips", "workspace_state_fact_request", "workspace_state_fact_row", [
        Chip::new("android_workspace.state_fact.classify", "workspace_state_fact_request", "workspace_classified_state_fact_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.state_fact.decide", "workspace_classified_state_fact_request", "workspace_state_fact_row", Effect::Pure, decide_state_fact),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_state_fact_unique_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.state_fact_unique.chips", "workspace_state_fact_unique_request", "workspace_state_fact_unique_row", [
        Chip::new("android_workspace.state_fact_unique.classify", "workspace_state_fact_unique_request", "workspace_classified_state_fact_unique_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.state_fact_unique.decide", "workspace_classified_state_fact_unique_request", "workspace_state_fact_unique_row", Effect::Pure, decide_state_fact_unique),
    ])
}
#[compile_chips(typed)]
pub fn android_remote_window_recovery_decide_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_recovery.decide.chips", "remote_window_recovery_signal", "remote_window_recovery_decision", [
        Chip::new("android_remote_window_recovery.classify", "remote_window_recovery_signal", "remote_window_recovery_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_recovery.decide", "remote_window_recovery_classified", "remote_window_recovery_decision", Effect::Pure, decide_remote_window_recovery),
    ])
}
#[compile_chips(typed)]
pub fn android_workspace_focus_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, WorkspaceTableRequest, Value> {
    StaticChain::bind_chips("android_workspace.focus.chips", "workspace_focus_request", "workspace_focus_plan", [
        Chip::new("android_workspace.focus.classify", "workspace_focus_request", "workspace_classified_focus_request", Effect::Pure, classify_table),
        Chip::new("android_workspace.focus.decide", "workspace_classified_focus_request", "workspace_focus_plan", Effect::Pure, decide_focus),
    ])
}


fn decide_dual_stream(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let table = request.get("table").cloned().unwrap_or(json!({}));
    let input = json!({
        "state": request.get("state").cloned().unwrap_or(Value::Null),
        "event": request.get("event").cloned().unwrap_or(Value::Null),
    });
    let out = policy_table::run_transition(&input, &table)
        .map(|(ctx, matched)| json!({"matched": matched, "next": ctx.get("state").cloned().unwrap_or(Value::Null)}))
        .unwrap_or(json!({"matched": false, "next": input.get("state").cloned().unwrap_or(Value::Null)}));
    Ok(out)
}

#[compile_chips(typed)]
pub fn android_remote_window_dual_stream_transition_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_dual_stream.transition.chips", "dual_stream_signal", "dual_stream_next_state", [
        Chip::new("android_remote_window_dual_stream.classify", "dual_stream_signal", "dual_stream_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_dual_stream.decide", "dual_stream_classified", "dual_stream_next_state", Effect::Pure, decide_dual_stream),
    ])
}

fn decide_receiver_media_plan(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let rules = request.get("rules").cloned().unwrap_or(json!([]));
    let input = request.get("input").cloned().unwrap_or(json!({}));
    policy_table::pick_rule(&input, &rules).ok_or_else(|| "UNMATCHED_RECEIVER_MEDIA_PLAN_RULE".to_string())
}

#[compile_chips(typed)]
pub fn android_remote_window_receiver_plan_reconcile_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_receiver_plan.reconcile.chips", "receiver_plan_request", "receiver_plan_rule", [
        Chip::new("android_remote_window_receiver_plan.classify", "receiver_plan_request", "receiver_plan_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_receiver_plan.decide", "receiver_plan_classified", "receiver_plan_rule", Effect::Pure, decide_receiver_media_plan),
    ])
}

fn decide_remote_screenshot_preview(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let table = request.get("table").cloned().unwrap_or(json!({}));
    let state = request.get("state").cloned().unwrap_or(Value::Null);
    let event = request.get("event").cloned().unwrap_or(Value::Null);
    let default_file = js(&request, "defaultFileName");
    let input = json!({ "state": state, "event": event, "defaultFileName": default_file });
    let out = policy_table::run_transition(&input, &table)
        .map(|(ctx, matched)| json!({
            "matched": matched,
            "next": mux::mux2_lazy(matched, (), |_| ctx.get("state").cloned().unwrap_or(Value::Null), |_| input.get("state").cloned().unwrap_or(Value::Null)),
        }))
        .unwrap_or(json!({"matched": false, "next": input.get("state").cloned().unwrap_or(Value::Null)}));
    Ok(out)
}

#[compile_chips(typed)]
pub fn android_remote_window_screenshot_preview_transition_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_screenshot_preview.transition.chips", "screenshot_signal", "screenshot_next_state", [
        Chip::new("android_remote_window_screenshot_preview.classify", "screenshot_signal", "screenshot_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_screenshot_preview.decide", "screenshot_classified", "screenshot_next_state", Effect::Pure, decide_remote_screenshot_preview),
    ])
}

fn decide_connection_service_transition(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let table = request.get("table").cloned().unwrap_or(json!({}));
    let memory = request.get("memory").cloned().unwrap_or(Value::Null);
    let event = request.get("event").cloned().unwrap_or(Value::Null);
    let ctx = request.get("ctx").cloned().unwrap_or(Value::Null);
    let input = json!({ "memory": memory, "event": event, "ctx": ctx });
    let out = policy_table::run_transition(&input, &table)
        .map(|(next, matched)| json!({
            "matched": matched,
            "next": mux::mux2_lazy(matched, (), |_| next.get("memory").cloned().unwrap_or(Value::Null), |_| input.get("memory").cloned().unwrap_or(Value::Null)),
        }))
        .unwrap_or(json!({"matched": false, "next": input.get("memory").cloned().unwrap_or(Value::Null)}));
    Ok(out)
}

#[compile_chips(typed)]
pub fn android_connection_service_transition_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_connection_service.transition.chips", "connection_service_signal", "connection_service_next", [
        Chip::new("android_connection_service.classify", "connection_service_signal", "connection_service_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_connection_service.decide", "connection_service_classified", "connection_service_next", Effect::Pure, decide_connection_service_transition),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn android_display_facts(workspace: bool, stream_mode: &str, input_kind: &str) -> Value {
        json!({
            "workspace": workspace,
            "workspaceSlotId": "page/group",
            "candidate": false,
            "focused": true,
            "blocked": false,
            "session": "host",
            "state": {
                "phase": "targetLocked",
                "streamId": "stream-1",
                "streamStatus": "streaming",
                "streamStarted": true,
                "streamHandoff": false,
                "target": {
                    "streamTargetId": "android-display:0:display:0",
                    "streamMode": stream_mode,
                    "inputRoute": "os-event",
                    "focusPolicy": "bring-to-focus",
                    "videoTarget": { "kind": "android-display" },
                    "inputTarget": { "kind": input_kind },
                },
            },
            "focus": {
                "phase": "focus-committed",
                "revision": 3,
                "focusStreamId": "stream-1",
                "activeTargetId": "android-display:0:display:0",
                "pendingTargetId": "",
                "unresolvedAcceptance": false,
                "workspaceReceipt": {
                    "slotId": "page/group",
                    "sessionId": "host",
                    "streamId": "stream-1",
                    "revision": 3,
                },
            },
        })
    }

    #[test]
    fn android_display_is_editable_in_standalone_and_focused_workspace() {
        let standalone = workspace_focus_conditions(&android_display_facts(false, "interactive", "android-display"));
        assert_eq!(standalone["bound-editable"], json!(true));
        assert_eq!(standalone["bound-not-editable"], json!(false));

        let workspace = workspace_focus_conditions(&android_display_facts(true, "interactive", "android-display"));
        assert_eq!(workspace["bound-editable"], json!(true));
        assert_eq!(workspace["bound-not-editable"], json!(false));

        let non_interactive = workspace_focus_conditions(&android_display_facts(false, "view-only", "android-display"));
        assert_eq!(non_interactive["bound-editable"], json!(false));
        assert_eq!(non_interactive["bound-not-editable"], json!(true));

        let mismatched_kind = workspace_focus_conditions(&android_display_facts(false, "interactive", "app-window"));
        assert_eq!(mismatched_kind["bound-editable"], json!(false));
        assert_eq!(mismatched_kind["bound-not-editable"], json!(true));
    }
}
