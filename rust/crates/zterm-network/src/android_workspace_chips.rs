// @chip:circuit-pure
//! Android workspace / connections / tmux / file-transfer table decisions.
//!
//! The TS shells keep table constants and IO orchestration; every row decision
//! executes here through `pipeline_runtime::operators::lut` so the remaining
//! Android workspace policies do not branch on tables in TypeScript.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::{cmp, lut};
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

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

fn nonempty(v: &Value, key: &str) -> bool {
    js(v, key).len() > 0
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
    let matched = ordered.then(|| lut::lookup_ordered(rows, |row| row_matches_exact(row, facts)))
        .unwrap_or_else(|| lut::lookup_unique(rows, |row| row_matches_exact(row, facts)));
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
        js(row, "fact")
            .len()
            .gt(&0)
            .then(|| jb(&flags, js(row, "fact")))
            .unwrap_or(false)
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

fn input_supported(facts: &Value) -> bool {
    let target = facts.get("state").and_then(|state| state.get("target")).cloned().unwrap_or(Value::Null);
    js(&target, "streamMode") == "interactive"
        && target.get("videoTarget").and_then(|v| v.get("kind")).and_then(Value::as_str) == Some("app-window")
        && target.get("inputTarget").and_then(|v| v.get("kind")).and_then(Value::as_str) == Some("app-window")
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
        && ((focus_phase == "focus-committed")
            .then(|| active_target_id.len() > 0 && active_target_id != target_stream_id)
            .unwrap_or_else(|| {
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

fn recovery_decision(phase: &str, delay_ms: Value, reset_attempt: bool, retry_now: bool) -> Value {
    json!({
        "phase": phase,
        "delayMs": delay_ms,
        "fallbackToSmooth": false,
        "resetAttempt": reset_attempt,
        "retryNow": retry_now,
    })
}

fn decide_remote_window_recovery(_: &AndroidWorkspaceColdPolicy, s: Value) -> Result<Value, String> {
    let locked = jb(&s, "locked");
    let status = js(&s, "streamStatus");
    let has_session = jb(&s, "hasSession");
    let transport_ready = s.get("transportReady").and_then(Value::as_bool);
    let transport_not_false = transport_ready != Some(false);
    let transport_false = transport_ready == Some(false);
    let online = jb(&s, "online");
    let attempt = ji(&s, "attempt").max(0) as usize;
    let signal_type = js(&s, "type");
    let is_sync = signal_type == "sync";
    let delays = [80.0, 250.0, 600.0, 1200.0, 2500.0, 4000.0, 6000.0, 8000.0];
    let delay_ms = delays[attempt.min(delays.len().saturating_sub(1))];
    let backoff = recovery_decision("backoff-scheduled", json!(delay_ms), false, false);
    let outcome = (!locked || status == "streaming")
        .then(|| recovery_decision("idle", Value::Null, true, false))
        .unwrap_or_else(|| (status != "error").then(|| recovery_decision("idle", Value::Null, false, false))
            .unwrap_or_else(|| (!is_sync && has_session && transport_not_false)
                .then(|| recovery_decision("idle", Value::Null, true, true))
                .unwrap_or_else(|| (!is_sync).then(|| recovery_decision("idle", Value::Null, false, false))
                    .unwrap_or_else(|| (!has_session).then(|| recovery_decision("idle", Value::Null, false, false))
                        .unwrap_or_else(|| (is_sync && (transport_false || !online))
                            .then(|| recovery_decision("awaiting-online", Value::Null, false, false))
                            .unwrap_or_else(|| (is_sync && attempt >= 8)
                                .then(|| recovery_decision("exhausted", Value::Null, false, false))
                                .unwrap_or_else(|| backoff.clone())))))));
    Ok(outcome)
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


fn dual_obj(s: &Value) -> serde_json::Map<String, Value> {
    s.as_object().cloned().unwrap_or_default()
}

fn dual_finish(out: serde_json::Map<String, Value>, matched: bool) -> Value {
    json!({ "matched": matched, "next": Value::Object(out) })
}

fn dual_accept(s: &Value, ev: &Value) -> Value {
    let r = ev.get("result").cloned().unwrap_or(Value::Null);
    let target = js(&r, "targetId");
    let stream = js(&r, "streamId");
    let returned_stream = js(&r, "returnedStreamId");
    let returned_target = r.get("returnedTargetId").and_then(Value::as_str);
    let returned_offer = r.get("returnedOfferStreamId").and_then(Value::as_str);
    let explicit = returned_target == Some(target)
        && returned_offer == Some(stream)
        && stream == returned_stream;
    let legacy = !jb(&r, "atlas")
        && jb(&r, "receiverAttached")
        && returned_target.is_none()
        && returned_offer.is_none();
    let valid = !js(&r, "slotId").is_empty()
        && !js(&r, "sessionId").is_empty()
        && !target.is_empty()
        && !stream.is_empty()
        && stream == returned_stream
        && (explicit || legacy);
    let revision = ji(s, "revision") + 1;
    let mut out = dual_obj(s);
    out.insert("phase".into(), json!(valid.then_some("focus-committed").unwrap_or("error")));
    out.insert("revision".into(), json!(revision));
    out.insert("activeTargetId".into(), valid.then(|| json!(target)).unwrap_or(Value::Null));
    out.insert("pendingTargetId".into(), Value::Null);
    out.insert("focusStreamId".into(), valid.then(|| json!(stream)).unwrap_or(Value::Null));
    out.insert("overviewCropTargetId".into(), Value::Null);
    out.insert("error".into(), valid.then_some(Value::Null).unwrap_or_else(|| json!({"code": "workspace-stream-mismatch", "message": "串流确认与工作区目标不一致"})));
    valid.then(|| out.insert("unresolvedAcceptance".into(), json!(false)));
    (!valid).then(|| out.remove("workspaceReceipt"));
    valid
        .then(|| json!({"slotId": js(&r, "slotId"), "sessionId": js(&r, "sessionId"), "streamId": stream, "revision": revision}))
        .map(|v| out.insert("workspaceReceipt".into(), v));
    dual_finish(out, true)
}

fn dual_begin(s: &Value, ev: &Value) -> Value {
    let target = js(ev, "targetId");
    let empty = target.is_empty();
    let mut out = dual_obj(s);
    out.insert("phase".into(), json!(empty.then_some("error").unwrap_or("switch-requested")));
    empty
        .then(|| out.insert("error".into(), json!({"code": "invalid-focus-result", "message": "remote window switch target is empty"})))
        .or_else(|| {
            let revision = ji(s, "revision") + 1;
            out.insert("phase".into(), json!("switch-requested"));
            out.insert("revision".into(), json!(revision));
            let unresolved = js(s, "phase") == "focus-updating" || jb(s, "unresolvedAcceptance");
            out.insert("unresolvedAcceptance".into(), json!(unresolved));
            out.insert("pendingTargetId".into(), json!(target));
            out.insert("overviewCropTargetId".into(), Value::Null);
            out.insert("error".into(), Value::Null);
            None
        });
    dual_finish(out, true)
}

fn dual_show_overview(s: &Value, ev: &Value) -> Value {
    let matches = s.get("pendingTargetId") == Some(&json!(js(ev, "targetId")));
    let mut out = dual_obj(s);
    matches
        .then(|| {
            out.insert("phase".into(), json!("overview-crop-visible"));
            out.insert("overviewCropTargetId".into(), json!(js(ev, "cropTargetId")));
        });
    dual_finish(out, matches)
}

fn dual_mark_updating(s: &Value) -> Value {
    let phase = js(s, "phase");
    let matches = phase == "switch-requested" || phase == "overview-crop-visible";
    let mut out = dual_obj(s);
    matches.then(|| out.insert("phase".into(), json!("focus-updating")));
    dual_finish(out, matches)
}

fn dual_accept_focus(s: &Value, ev: &Value) -> Value {
    let r = ev.get("result").cloned().unwrap_or(Value::Null);
    let stale = r.get("revision") != s.get("revision")
        || r.get("targetId") != s.get("pendingTargetId")
        || r.get("streamId") != s.get("focusStreamId");
    let mut out = dual_obj(s);
    let message = format!(
        "ignored focus-ready revision={} target={} stream={}",
        r.get("revision").map(|v| v.to_string()).unwrap_or_else(|| "undefined".into()),
        r.get("targetId").and_then(Value::as_str).unwrap_or("undefined"),
        r.get("streamId").and_then(Value::as_str).unwrap_or("undefined"),
    );
    stale
        .then(|| out.insert("error".into(), json!({"code": "stale-focus-result", "message": message})))
        .or_else(|| {
            out.insert("phase".into(), json!("focus-ready"));
            out.insert("error".into(), Value::Null);
            None
        });
    dual_finish(out, true)
}

fn dual_commit(s: &Value) -> Value {
    let pending = s.get("pendingTargetId").and_then(Value::as_str).unwrap_or("");
    let matches = js(s, "phase") == "focus-ready" && !pending.is_empty();
    let mut out = dual_obj(s);
    matches.then(|| {
        out.insert("phase".into(), json!("focus-committed"));
        out.insert("activeTargetId".into(), json!(pending));
        let revision = ji(s, "revision");
        out.get("workspaceReceipt").cloned().and_then(|r| r.as_object().cloned()).map(|mut receipt| {
            receipt.insert("revision".into(), json!(revision));
            out.insert("workspaceReceipt".into(), Value::Object(receipt));
        });
        out.insert("unresolvedAcceptance".into(), json!(false));
        out.insert("pendingTargetId".into(), Value::Null);
        out.insert("overviewCropTargetId".into(), Value::Null);
    });
    dual_finish(out, matches)
}

fn dual_fail(s: &Value, ev: &Value) -> Value {
    let mut out = dual_obj(s);
    out.insert("phase".into(), json!("error"));
    out.insert("error".into(), json!({"code": "focus-update-error", "message": js(ev, "message")}));
    dual_finish(out, true)
}

fn dual_reset(s: &Value) -> Value {
    let phase = js(s, "phase");
    let resettable = phase == "switch-requested"
        || phase == "overview-crop-visible"
        || phase == "focus-updating"
        || phase == "focus-ready"
        || phase == "error";
    let matches = resettable && !jb(s, "unresolvedAcceptance");
    let mut out = dual_obj(s);
    matches.then(|| {
        out.insert("phase".into(), json!("focus-committed"));
        out.insert("pendingTargetId".into(), Value::Null);
        out.insert("overviewCropTargetId".into(), Value::Null);
        out.insert("error".into(), Value::Null);
    });
    dual_finish(out, matches)
}

fn decide_dual_stream(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let s = request.get("state").cloned().unwrap_or(Value::Null);
    let ev = request.get("event").cloned().unwrap_or(Value::Null);
    let et = js(&ev, "type");
    let result = (et == "WORKSPACE_STREAM_ACCEPTED")
        .then(|| dual_accept(&s, &ev))
        .or_else(|| (et == "BEGIN_SWITCH").then(|| dual_begin(&s, &ev)))
        .or_else(|| (et == "SHOW_OVERVIEW_CROP").then(|| dual_show_overview(&s, &ev)))
        .or_else(|| (et == "MARK_FOCUS_UPDATING").then(|| dual_mark_updating(&s)))
        .or_else(|| (et == "ACCEPT_FOCUS_READY").then(|| dual_accept_focus(&s, &ev)))
        .or_else(|| (et == "COMMIT_FOCUS_PROJECTION").then(|| dual_commit(&s)))
        .or_else(|| (et == "FAIL_SWITCH").then(|| dual_fail(&s, &ev)))
        .or_else(|| (et == "RESET_SWITCH").then(|| dual_reset(&s)))
        .unwrap_or_else(|| dual_finish(dual_obj(&s), false));
    Ok(result)
}

#[compile_chips(typed)]
pub fn android_remote_window_dual_stream_transition_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_dual_stream.transition.chips", "dual_stream_signal", "dual_stream_next_state", [
        Chip::new("android_remote_window_dual_stream.classify", "dual_stream_signal", "dual_stream_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_dual_stream.decide", "dual_stream_classified", "dual_stream_next_state", Effect::Pure, decide_dual_stream),
    ])
}

fn decide_receiver_media_plan(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let downgraded = jb(&request, "downgraded");
    let exact = cmp::eq(js(&request, "startedPlan"), js(&request, "expectedPlan"));
    let matched = downgraded || exact;
    let rule = downgraded.then_some("serverDowngradedToSingleFocus")
        .or_else(|| exact.then_some("exactMatch"));
    Ok(json!({
        "matched": matched,
        "ruleId": rule,
        "downgraded": downgraded,
    }))
}

#[compile_chips(typed)]
pub fn android_remote_window_receiver_plan_reconcile_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_receiver_plan.reconcile.chips", "receiver_plan_request", "receiver_plan_rule", [
        Chip::new("android_remote_window_receiver_plan.classify", "receiver_plan_request", "receiver_plan_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_receiver_plan.decide", "receiver_plan_classified", "receiver_plan_rule", Effect::Pure, decide_receiver_media_plan),
    ])
}

fn nonempty_str(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn positive_num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| *n != 0.0)
}

fn screenshot_base(current: &Value, default_file: &str) -> serde_json::Map<String, Value> {
    let current_obj = current.as_object().cloned().unwrap_or_default();
    let mut out = current_obj;
    out.get("phase").cloned().map(|phase| out.insert("phase".into(), phase));
    current.as_object().is_some().then(|| out).unwrap_or_else(|| {
        let mut m = serde_json::Map::new();
        m.insert("phase".into(), json!("request-sent"));
        m.insert("fileName".into(), json!(default_file));
        m
    })
}

fn screenshot_finish(out: serde_json::Map<String, Value>, matched: bool, current: &Value) -> Value {
    json!({
        "matched": matched,
        "next": matched.then(|| Value::Object(out)).unwrap_or_else(|| current.clone()),
    })
}

fn screenshot_progress(m: &mut serde_json::Map<String, Value>, ev: &Value, default_file: &str) -> Value {
    let progress = ev.get("progress").cloned().unwrap_or(Value::Null);
    let phase = js(&progress, "phase").to_string();
    let fileName = nonempty_str(progress.get("fileName"))
        .or_else(|| nonempty_str(m.get("fileName")))
        .unwrap_or_else(|| default_file.to_string());
    let received = positive_num(progress.get("receivedChunks"))
        .or_else(|| positive_num(m.get("receivedChunks")))
        .unwrap_or(0.0).max(0.0).floor();
    let total_chunks = positive_num(progress.get("totalChunks"))
        .or_else(|| positive_num(m.get("totalChunks")))
        .unwrap_or(0.0).max(0.0).floor();
    let total_bytes = positive_num(progress.get("totalBytes"))
        .or_else(|| positive_num(m.get("totalBytes")))
        .unwrap_or(0.0).max(0.0).floor();
    let preview = m.get("previewDataUrl").cloned().filter(|v| !v.is_null() && v != &json!("")).unwrap_or(Value::Null);
    let raw = m.get("rawDataBase64").cloned().filter(|v| !v.is_null() && v != &json!("")).unwrap_or(Value::Null);
    let mut out = serde_json::Map::new();
    out.insert("phase".into(), json!(phase));
    out.insert("fileName".into(), json!(fileName));
    out.insert("previewDataUrl".into(), preview);
    out.insert("rawDataBase64".into(), raw);
    out.insert("receivedChunks".into(), json!(received));
    out.insert("totalChunks".into(), json!(total_chunks));
    out.insert("totalBytes".into(), json!(total_bytes));
    out.insert("errorMessage".into(), Value::Null);
    Value::Object(out)
}

fn screenshot_transfer_complete(m: &mut serde_json::Map<String, Value>, ev: &Value) -> Value {
    let capture = ev.get("capture").cloned().unwrap_or(Value::Null);
    m.insert("phase".into(), json!("transfer-complete"));
    m.insert("fileName".into(), json!(js(&capture, "fileName")));
    m.insert("totalBytes".into(), capture.get("totalBytes").cloned().unwrap_or(Value::Null));
    Value::Object(m.clone())
}

fn screenshot_complete_capture(ev: &Value) -> Value {
    let capture = ev.get("capture").cloned().unwrap_or(Value::Null);
    let mut out = serde_json::Map::new();
    out.insert("phase".into(), json!("preview-ready"));
    out.insert("fileName".into(), json!(js(&capture, "fileName")));
    out.insert("previewDataUrl".into(), json!(js(ev, "previewUrl")));
    out.insert("rawDataBase64".into(), capture.get("dataBase64").cloned().unwrap_or(Value::Null));
    out.insert("totalBytes".into(), capture.get("totalBytes").cloned().unwrap_or(Value::Null));
    out.insert("errorMessage".into(), Value::Null);
    Value::Object(out)
}

fn screenshot_fail(m: &serde_json::Map<String, Value>, ev: &Value, default_file: &str) -> Value {
    let fileName = nonempty_str(m.get("fileName")).unwrap_or_else(|| default_file.to_string());
    let mut out = serde_json::Map::new();
    out.insert("phase".into(), json!("failed"));
    out.insert("fileName".into(), json!(fileName));
    out.insert("previewDataUrl".into(), Value::Null);
    out.insert("rawDataBase64".into(), Value::Null);
    m.get("receivedChunks").cloned().filter(|v| !v.is_null()).map(|v| out.insert("receivedChunks".into(), v));
    m.get("totalChunks").cloned().filter(|v| !v.is_null()).map(|v| out.insert("totalChunks".into(), v));
    m.get("totalBytes").cloned().filter(|v| !v.is_null()).map(|v| out.insert("totalBytes".into(), v));
    out.insert("errorMessage".into(), json!(js(ev, "errorMessage")));
    Value::Object(out)
}

fn decide_remote_screenshot_preview(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let current = request.get("state").cloned().unwrap_or(Value::Null);
    let ev = request.get("event").cloned().unwrap_or(Value::Null);
    let default_file = js(&request, "defaultFileName").to_string();
    let et = js(&ev, "type");
    let base = screenshot_base(&current, &default_file);
    let phase = js(&Value::Object(base.clone()), "phase").to_string();
    let progress = (et == "PROGRESS").then(|| {
        let mut m = base.clone();
        let next = screenshot_progress(&mut m, &ev, &default_file);
        screenshot_finish(next.as_object().cloned().unwrap_or_default(), true, &current)
    });
    let transfer = (et == "TRANSFER_COMPLETE").then(|| {
        let mut m = base.clone();
        let next = screenshot_transfer_complete(&mut m, &ev);
        screenshot_finish(next.as_object().cloned().unwrap_or_default(), true, &current)
    });
    let complete = (et == "COMPLETE_CAPTURE").then(|| {
        let next = screenshot_complete_capture(&ev);
        screenshot_finish(next.as_object().cloned().unwrap_or_default(), true, &current)
    });
    let fail = (et == "FAIL_CAPTURE").then(|| {
        let next = screenshot_fail(&base, &ev, &default_file);
        screenshot_finish(next.as_object().cloned().unwrap_or_default(), true, &current)
    });
    let begin_save = (et == "BEGIN_SAVE" && phase == "preview-ready").then(|| {
        let mut m = base.clone();
        m.insert("phase".into(), json!("saving"));
        screenshot_finish(m, true, &current)
    });
    let restore = (et == "RESTORE_PREVIEW_READY" && phase == "saving").then(|| {
        let mut m = base.clone();
        m.insert("phase".into(), json!("preview-ready"));
        screenshot_finish(m, true, &current)
    });
    Ok(progress.or(transfer).or(complete).or(fail).or(begin_save).or(restore).unwrap_or_else(|| screenshot_finish(serde_json::Map::new(), false, &current)))
}

#[compile_chips(typed)]
pub fn android_remote_window_screenshot_preview_transition_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_remote_window_screenshot_preview.transition.chips", "screenshot_signal", "screenshot_next_state", [
        Chip::new("android_remote_window_screenshot_preview.classify", "screenshot_signal", "screenshot_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_remote_window_screenshot_preview.decide", "screenshot_classified", "screenshot_next_state", Effect::Pure, decide_remote_screenshot_preview),
    ])
}

fn conn_retired(memory: &Value) -> Vec<String> {
    memory.get("retiredGenerations").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

fn conn_snapshot(memory: &Value) -> serde_json::Map<String, Value> {
    memory.get("snapshot").and_then(Value::as_object).cloned().unwrap_or_default()
}

fn conn_obj(memory: &Value) -> serde_json::Map<String, Value> {
    memory.as_object().cloned().unwrap_or_default()
}

fn conn_out(mut mem: serde_json::Map<String, Value>, snapshot: serde_json::Map<String, Value>, retired: Vec<String>, misses: i64) -> serde_json::Map<String, Value> {
    mem.insert("snapshot".into(), Value::Object(snapshot));
    mem.insert("retiredGenerations".into(), json!(retired));
    mem.insert("consecutiveHeartbeatMisses".into(), json!(misses));
    mem
}

fn conn_reset_snapshot(state: &str, target: Value, route: Value, next_retry: Value, last_activity: Value, error: Value) -> serde_json::Map<String, Value> {
    let mut snap = serde_json::Map::new();
    snap.insert("state".into(), json!(state));
    snap.insert("generation".into(), Value::Null);
    snap.insert("target".into(), target);
    snap.insert("route".into(), route);
    snap.insert("channels".into(), json!([]));
    snap.insert("lastHeartbeatAt".into(), Value::Null);
    snap.insert("lastActivityAt".into(), last_activity);
    snap.insert("nextRetryAt".into(), next_retry);
    snap.insert("error".into(), error);
    snap.insert("muxReadyPayload".into(), Value::Null);
    snap
}

fn conn_keep_or_null(snap: &serde_json::Map<String, Value>, key: &str) -> Value {
    snap.get(key).cloned().filter(|v| !v.is_null()).unwrap_or(Value::Null)
}

fn conn_active_generation(snap: &serde_json::Map<String, Value>, retired: &[String], event: &Value) -> bool {
    let generation = js(event, "generation");
    !generation.is_empty()
        && snap.get("generation").and_then(Value::as_str) == Some(generation)
        && !retired.iter().any(|g| g.as_str() == generation)
}

fn conn_result(prev: &Value, memory: serde_json::Map<String, Value>, matched: bool) -> Value {
    json!({"matched": matched, "next": matched.then(|| Value::Object(memory)).unwrap_or_else(|| prev.clone())})
}

fn conn_with_retired(mut retired: Vec<String>, generation: &str) -> Vec<String> {
    (!generation.is_empty() && !retired.iter().any(|g| g == generation)).then(|| retired.push(generation.to_string()));
    retired
}

fn decide_connection_service_transition(_: &AndroidWorkspaceColdPolicy, request: Value) -> Result<Value, String> {
    let memory = request.get("memory").cloned().unwrap_or(Value::Null);
    let event = request.get("event").cloned().unwrap_or(Value::Null);
    let ctx = request.get("ctx").cloned().unwrap_or(Value::Null);
    let now = jf(&ctx, "now").unwrap_or(0.0);
    let threshold = ji(&ctx, "heartbeatMissesBeforeReconnect");
    let et = js(&event, "type");
    let state = js(&memory, "state").to_string();
    let snap = conn_snapshot(&memory);
    let retired = conn_retired(&memory);
    let misses = ji(&memory, "consecutiveHeartbeatMisses");
    let active = conn_active_generation(&snap, &retired, &event);
    let connected = state == "mux-ready" || state == "channels-ready" || state == "healthy";
    let current_generation = snap.get("generation").and_then(Value::as_str).unwrap_or("").to_string();

    let bind = (et == "bind-target").then(|| {
        let ev_target = event.get("target").cloned().unwrap_or(Value::Null);
        let same = snap.get("target").and_then(|t| t.get("targetKey")).and_then(Value::as_str) == Some(js(&ev_target, "targetKey"))
            && snap.get("target").map_or(false, |t| !t.is_null())
            && state != "idle";
        let next = same.then(|| conn_obj(&memory)).unwrap_or_else(|| {
            let mut next_snap = conn_snapshot(&memory);
            for key in ["state","generation","target","channels","lastHeartbeatAt","lastActivityAt","nextRetryAt","error","muxReadyPayload","resolvedPath","resolvedRelayTransport","resolvedEndpoint","selectedIcePair","transportFlow"] {
                next_snap.remove(key);
            }
            let mut m = serde_json::Map::new();
            m.insert("state".into(), json!("resolving-target"));
            let full = json!({
                "state": "resolving-target", "generation": null, "target": ev_target, "route": snap.get("route").cloned().unwrap_or(Value::Null),
                "channels": [], "lastHeartbeatAt": null, "lastActivityAt": null, "nextRetryAt": null, "error": null,
                "muxReadyPayload": null, "resolvedPath": null, "resolvedRelayTransport": null, "resolvedEndpoint": null,
                "selectedIcePair": null, "transportFlow": null,
            });
            let full_obj = full.as_object().cloned().unwrap_or_default();
            conn_out(m, full_obj, vec![], 0)
        });
        conn_result(&memory, next, true)
    });

    let route = (et == "set-route-policy").then(|| {
        let policy = event.get("policy").cloned().unwrap_or(Value::Null);
        let same = snap.get("route").cloned().unwrap_or(Value::Null) == policy;
        let has_generation = !current_generation.is_empty() && state != "idle";
        same.then(|| conn_result(&memory, conn_obj(&memory), true)).or_else(|| {
            has_generation.then(|| {
                let mut m = serde_json::Map::new();
                m.insert("state".into(), json!("resolving-target"));
                let mut next_snap = snap.clone();
                next_snap.insert("route".into(), policy.clone());
                next_snap.insert("state".into(), json!("resolving-target"));
                next_snap.insert("generation".into(), Value::Null);
                next_snap.insert("channels".into(), json!([]));
                next_snap.insert("lastHeartbeatAt".into(), Value::Null);
                next_snap.insert("lastActivityAt".into(), Value::Null);
                next_snap.insert("nextRetryAt".into(), Value::Null);
                next_snap.insert("error".into(), Value::Null);
                next_snap.insert("transportFlow".into(), Value::Null);
                conn_result(&memory, conn_out(m, next_snap, conn_with_retired(retired.clone(), &current_generation), 0), true)
            }).or_else(|| {
                let mut next_snap = snap.clone();
                next_snap.insert("route".into(), policy.clone());
                Some(conn_result(&memory, conn_out(conn_obj(&memory), next_snap, retired.clone(), misses), true))
            })
        }).unwrap()
    });

    let release = (et == "release-target").then(|| {
        let route = conn_keep_or_null(&snap, "route");
        let next_snap = conn_reset_snapshot("idle", Value::Null, route, Value::Null, Value::Null, Value::Null);
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("idle"));
        conn_result(&memory, conn_out(m, next_snap, vec![], 0), true)
    });

    let opening = (et == "transport-opening" && (state == "resolving-target" || state == "backoff-reconnect") && !retired.iter().any(|g| g.as_str() == js(&event, "generation"))).then(|| {
        let generation = js(&event, "generation");
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("connecting"));
        next_snap.insert("generation".into(), json!(generation));
        next_snap.insert("error".into(), Value::Null);
        next_snap.insert("nextRetryAt".into(), Value::Null);
        next_snap.insert("transportFlow".into(), Value::Null);
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("connecting"));
        conn_result(&memory, conn_out(m, next_snap, retired.clone(), 0), true)
    });

    let mux = (et == "mux-ready" && (state == "connecting" || state == "mux-ready") && active).then(|| {
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("mux-ready"));
        next_snap.insert("error".into(), Value::Null);
        next_snap.insert("muxReadyPayload".into(), event.get("muxReadyPayload").cloned().unwrap_or(json!({})));
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("mux-ready"));
        conn_result(&memory, conn_out(m, next_snap, retired.clone(), 0), true)
    });

    let channel_open = (et == "channel-opened" && connected && active).then(|| {
        let channel_id = js(&event, "channelId");
        let session_name = js(&event, "sessionName");
        let stable_id = js(&event, "stableId");
        let channels = snap.get("channels").and_then(Value::as_array).cloned().unwrap_or_default();
        let has = channels.iter().any(|c| js(c, "channelId") == channel_id);
        let next_channels: Vec<Value> = has.then(|| channels.iter().map(|c| {
            (js(c, "channelId") == channel_id).then(|| {
                let mut updated = c.as_object().cloned().unwrap_or_default();
                (!session_name.is_empty()).then(|| updated.insert("sessionName".into(), json!(session_name)));
                (!stable_id.is_empty()).then(|| updated.insert("stableId".into(), json!(stable_id)));
                Value::Object(updated)
            }).unwrap_or_else(|| c.clone())
        }).collect()).unwrap_or_else(|| {
            let mut items = channels;
            let mut entry = serde_json::Map::new();
            entry.insert("channelId".into(), json!(channel_id));
            entry.insert("state".into(), json!("open"));
            (!session_name.is_empty()).then(|| entry.insert("sessionName".into(), json!(session_name)));
            (!stable_id.is_empty()).then(|| entry.insert("stableId".into(), json!(stable_id)));
            items.push(Value::Object(entry));
            items
        });
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("channels-ready"));
        next_snap.insert("channels".into(), Value::Array(next_channels));
        next_snap.insert("lastActivityAt".into(), json!(now));
        next_snap.insert("error".into(), Value::Null);
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("channels-ready"));
        conn_result(&memory, conn_out(m, next_snap, retired.clone(), misses), true)
    });

    let channel_close = (et == "channel-closed" && active).then(|| {
        let channel_id = js(&event, "channelId");
        let channels = snap.get("channels").and_then(Value::as_array).cloned().unwrap_or_default();
        let next_channels: Vec<Value> = channels.iter().map(|c| {
            (js(c, "channelId") == channel_id).then(|| {
                let mut updated = c.as_object().cloned().unwrap_or_default();
                updated.insert("state".into(), json!("closed"));
                Value::Object(updated)
            }).unwrap_or_else(|| c.clone())
        }).collect();
        let mut next_snap = snap.clone();
        next_snap.insert("channels".into(), Value::Array(next_channels));
        next_snap.insert("lastActivityAt".into(), json!(now));
        conn_result(&memory, conn_out(conn_obj(&memory), next_snap, retired.clone(), misses), true)
    });

    let pong = (et == "heartbeat-pong" && connected && active).then(|| {
        let at = event.get("at").cloned().unwrap_or(Value::Null);
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("healthy"));
        next_snap.insert("lastHeartbeatAt".into(), at.clone());
        next_snap.insert("lastActivityAt".into(), at);
        next_snap.insert("error".into(), Value::Null);
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("healthy"));
        conn_result(&memory, conn_out(m, next_snap, retired.clone(), 0), true)
    });

    let activity = (et == "server-activity" && active).then(|| {
        let mut next_snap = snap.clone();
        next_snap.insert("lastActivityAt".into(), event.get("at").cloned().unwrap_or(Value::Null));
        next_snap.insert("error".into(), Value::Null);
        conn_result(&memory, conn_out(conn_obj(&memory), next_snap, retired.clone(), 0), true)
    });

    let missed = (et == "heartbeat-missed" && connected && active).then(|| {
        let below = (misses + 1) < threshold;
        below.then(|| conn_result(&memory, conn_out(conn_obj(&memory), snap.clone(), retired.clone(), misses + 1), true))
            .unwrap_or_else(|| {
                let generation = js(&event, "generation");
                let next_snap = conn_reset_snapshot(
                    "backoff-reconnect",
                    conn_keep_or_null(&snap, "target"),
                    conn_keep_or_null(&snap, "route"),
                    json!(now + 1000.0),
                    json!(now),
                    json!({"code": "heartbeat-timeout", "message": "mux heartbeat budget exhausted"}),
                );
                let mut m = serde_json::Map::new();
                m.insert("state".into(), json!("backoff-reconnect"));
                conn_result(&memory, conn_out(m, next_snap, conn_with_retired(retired.clone(), &generation), 0), true)
            })
    });

    let transport_fail = (et == "transport-failure" && active).then(|| {
        let generation = js(&event, "generation");
        let next_snap = conn_reset_snapshot(
            "backoff-reconnect",
            conn_keep_or_null(&snap, "target"),
            conn_keep_or_null(&snap, "route"),
            json!(now + 1000.0),
            json!(now),
            json!({"code": "transport", "message": js(&event, "message")}),
        );
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("backoff-reconnect"));
        conn_result(&memory, conn_out(m, next_snap, conn_with_retired(retired.clone(), &generation), 0), true)
    });

    let auth_fail = (et == "authentication-failure" && active).then(|| {
        let generation = js(&event, "generation");
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("authentication-error"));
        next_snap.insert("generation".into(), Value::Null);
        next_snap.insert("nextRetryAt".into(), Value::Null);
        next_snap.insert("error".into(), json!({"code": "authentication", "message": js(&event, "message")}));
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("authentication-error"));
        conn_result(&memory, conn_out(m, next_snap, conn_with_retired(retired.clone(), &generation), misses), true)
    });

    let terminal_fail = (et == "terminal-failure" && active).then(|| {
        let generation = js(&event, "generation");
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("terminal-error"));
        next_snap.insert("generation".into(), Value::Null);
        next_snap.insert("nextRetryAt".into(), Value::Null);
        next_snap.insert("error".into(), json!({"code": "terminal", "message": js(&event, "message")}));
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("terminal-error"));
        conn_result(&memory, conn_out(m, next_snap, conn_with_retired(retired.clone(), &generation), misses), true)
    });

    let reconnect = (et == "reconnect-attempt" && state == "backoff-reconnect" && active).then(|| {
        let mut next_snap = snap.clone();
        next_snap.insert("state".into(), json!("resolving-target"));
        next_snap.insert("nextRetryAt".into(), Value::Null);
        next_snap.insert("error".into(), Value::Null);
        let mut m = serde_json::Map::new();
        m.insert("state".into(), json!("resolving-target"));
        conn_result(&memory, conn_out(m, next_snap, retired.clone(), misses), true)
    });

    Ok(bind.or(route).or(release).or(opening).or(mux).or(channel_open).or(channel_close).or(pong)
        .or(activity).or(missed).or(transport_fail).or(auth_fail).or(terminal_fail).or(reconnect)
        .unwrap_or_else(|| conn_result(&memory, conn_obj(&memory), false)))
}

#[compile_chips(typed)]
pub fn android_connection_service_transition_chips() -> impl CompositeChip<AndroidWorkspaceColdPolicy, Value, Value> {
    StaticChain::bind_chips("android_connection_service.transition.chips", "connection_service_signal", "connection_service_next", [
        Chip::new("android_connection_service.classify", "connection_service_signal", "connection_service_classified", Effect::Pure, |_: &AndroidWorkspaceColdPolicy, s: Value| Ok(s)),
        Chip::new("android_connection_service.decide", "connection_service_classified", "connection_service_next", Effect::Pure, decide_connection_service_transition),
    ])
}
