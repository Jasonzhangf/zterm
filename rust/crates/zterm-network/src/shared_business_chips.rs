// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Shared business terminal / preview / host policy decision circuits.
//!
//! Owns the remaining shared business tables and terminal window arithmetic so
//! `packages/shared` keeps only declarative row shapes and thin WASM shells.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, Default)]
pub struct SharedBusinessColdPolicy;

pub const DEFAULT_SHARED_BUSINESS_COLD_POLICY: SharedBusinessColdPolicy = SharedBusinessColdPolicy;

fn jf(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn jb(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn js<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn pick_op(rows: Vec<Value>) -> Result<usize, String> {
    let row = lut::lookup_ordered(&rows, |row| {
        row.get("when").and_then(Value::as_bool).unwrap_or(false)
    })
    .map_err(|err| err.to_string())?;
    Ok(row.get("op").and_then(Value::as_u64).unwrap_or(2) as usize)
}

fn pass_value(_: &SharedBusinessColdPolicy, v: Value) -> Result<Value, String> {
    Ok(v)
}

fn decide_terminal_cache_trim(_: &SharedBusinessColdPolicy, v: Value) -> Result<Value, String> {
    let safe_start = jf(&v, "safeStartIndex").unwrap_or(0.0);
    let safe_end = jf(&v, "safeEndIndex").unwrap_or(0.0);
    let safe_cache = jf(&v, "safeCacheLines").unwrap_or(0.0);
    let preferred_start = jf(&v, "preferredStartIndex").unwrap_or(0.0);
    let preferred_end = jf(&v, "preferredEndIndex").unwrap_or(0.0);
    let has_start = jf(&v, "preferredStartIndex").map(f64::is_finite).unwrap_or(false);
    let has_end = jf(&v, "preferredEndIndex").map(f64::is_finite).unwrap_or(false);
    let candidate_start = safe_start.max(preferred_start.floor().min(safe_start.max(safe_end - safe_cache)));
    let candidate_end = safe_end.min(preferred_end.floor().max(safe_end.min(safe_start + safe_cache)));
    let results = [
        (candidate_start, safe_end.min(candidate_start + safe_cache)),
        (safe_start.max(candidate_end - safe_cache), candidate_end),
        (safe_start.max(safe_end - safe_cache), safe_end),
    ];
    let op = pick_op(vec![
        json!({ "when": has_start, "op": 0 }),
        json!({ "when": !has_start && has_end, "op": 1 }),
        json!({ "when": true, "op": 2 }),
    ])?;
    let bounds = results[op];
    Ok(json!({ "startIndex": bounds.0, "endIndex": bounds.1 }))
}

fn decide_terminal_local_window(_: &SharedBusinessColdPolicy, v: Value) -> Result<Value, String> {
    let current = v.get("current").cloned().unwrap_or(Value::Null);
    let no_current = current.is_null();
    let sparse = v.get("sparseWindow").cloned().unwrap_or(Value::Null);
    let sparse_start = jf(&sparse, "startIndex").unwrap_or(0.0);
    let sparse_end = jf(&sparse, "endIndex").unwrap_or(0.0);
    let safe_head = jf(&v, "safeHead").unwrap_or(0.0);
    let safe_tail = jf(&v, "safeTail").unwrap_or(0.0);
    let safe_cache = jf(&v, "safeCacheLines").unwrap_or(0.0);
    let preserve = jb(&v, "preserveCurrentWindow");
    let cur_start = jf(&current, "startIndex").unwrap_or(0.0);
    let cur_end = jf(&current, "endIndex").unwrap_or(0.0);
    let results = [
        (safe_head.max(sparse_end - safe_cache), sparse_end),
        (cur_start, cur_end),
        (sparse_end - safe_cache, sparse_end),
        (sparse_start, sparse_start + safe_cache),
        (cur_start, cur_end),
    ];
    let op = pick_op(vec![
        json!({ "when": no_current, "op": 0 }),
        json!({ "when": !no_current && preserve, "op": 1 }),
        json!({ "when": !no_current && (sparse_end >= safe_tail || sparse_end > cur_end), "op": 2 }),
        json!({ "when": !no_current && sparse_start < cur_start, "op": 3 }),
        json!({ "when": true, "op": 4 }),
    ])?;
    let bounds = results[op];
    Ok(json!({ "startIndex": bounds.0, "endIndex": bounds.1 }))
}

fn decide_terminal_update_kind(_: &SharedBusinessColdPolicy, v: Value) -> Result<Value, String> {
    let current = v.get("current").cloned().unwrap_or(Value::Null);
    let no_current = current.is_null();
    let next = v.get("next").cloned().unwrap_or(Value::Null);
    let next_start = jf(&next, "startIndex").unwrap_or(0.0);
    let next_end = jf(&next, "endIndex").unwrap_or(0.0);
    let cur_start = jf(&current, "startIndex").unwrap_or(0.0);
    let cur_end = jf(&current, "endIndex").unwrap_or(0.0);
    let rows = vec![
        json!({ "when": no_current, "op": 0, "kind": "replace" }),
        json!({ "when": !no_current && next_start >= cur_end, "op": 3, "kind": "append" }),
        json!({ "when": !no_current && next_end <= cur_start, "op": 2, "kind": "prepend" }),
        json!({ "when": true, "op": 4, "kind": "patch" }),
    ];
    let row = lut::lookup_ordered(&rows, |row| {
        row.get("when").and_then(Value::as_bool).unwrap_or(false)
    })
    .map_err(|err| err.to_string())?;
    Ok(json!(js(row, "kind")))
}

zterm_chips_typed!(
    pub shared_business_terminal_cache_trim_chips,
    CompositeChip<SharedBusinessColdPolicy, Value, Value>,
    StaticChain::bind_chips("shared_business.terminal_cache_trim.chips", "shared_terminal_cache_trim_input", "shared_terminal_cache_trim_output", [
        Chip::new("shared_business.terminal_cache_trim.classify", "shared_terminal_cache_trim_input", "shared_terminal_cache_trim_classified", Effect::Pure, pass_value),
        Chip::new("shared_business.terminal_cache_trim.decide", "shared_terminal_cache_trim_classified", "shared_terminal_cache_trim_output", Effect::Pure, decide_terminal_cache_trim),
    ])
);

zterm_chips_typed!(
    pub shared_business_terminal_local_window_chips,
    CompositeChip<SharedBusinessColdPolicy, Value, Value>,
    StaticChain::bind_chips("shared_business.terminal_local_window.chips", "shared_terminal_local_window_input", "shared_terminal_local_window_output", [
        Chip::new("shared_business.terminal_local_window.classify", "shared_terminal_local_window_input", "shared_terminal_local_window_classified", Effect::Pure, pass_value),
        Chip::new("shared_business.terminal_local_window.decide", "shared_terminal_local_window_classified", "shared_terminal_local_window_output", Effect::Pure, decide_terminal_local_window),
    ])
);

zterm_chips_typed!(
    pub shared_business_terminal_update_kind_chips,
    CompositeChip<SharedBusinessColdPolicy, Value, Value>,
    StaticChain::bind_chips("shared_business.terminal_update_kind.chips", "shared_terminal_update_kind_input", "shared_terminal_update_kind_output", [
        Chip::new("shared_business.terminal_update_kind.classify", "shared_terminal_update_kind_input", "shared_terminal_update_kind_classified", Effect::Pure, pass_value),
        Chip::new("shared_business.terminal_update_kind.decide", "shared_terminal_update_kind_classified", "shared_terminal_update_kind_output", Effect::Pure, decide_terminal_update_kind),
    ])
);
