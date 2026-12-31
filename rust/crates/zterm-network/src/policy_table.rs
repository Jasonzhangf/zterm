//! Generic declarative policy/FSM table interpreter.
//!
//! Policy chips should carry decisions in data tables, not hand-written branch code.
//! Tables may be passed as cold data from client shells and are interpreted here through
//! a small expression language plus generic state effects. This module is runtime
//! infrastructure (like `pipeline_runtime::operators::lut`), not a policy owner.

use crate::chip_decide;
use serde_json::{json, Map, Value};

fn get_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut cur = root;
    for part in path.split('.').filter(|p| !p.is_empty()) {
        cur = cur.get(part)?;
    }
    Some(cur)
}

fn set_path(root: &mut Value, path: &str, value: Value) {
    let parts: Vec<&str> = path.split('.').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        *root = value;
        return;
    }
    if !root.is_object() {
        *root = Value::Object(Map::new());
    }
    let mut cur = root;
    for part in &parts[..parts.len() - 1] {
        let obj = cur.as_object_mut().expect("object path");
        let next = obj.entry((*part).to_string()).or_insert_with(|| Value::Object(Map::new()));
        if !next.is_object() {
            *next = Value::Object(Map::new());
        }
        cur = next;
    }
    if let Some(obj) = cur.as_object_mut() {
        obj.insert(parts[parts.len() - 1].to_string(), value);
    }
}

fn delete_path(root: &mut Value, path: &str) {
    let parts: Vec<&str> = path.split('.').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() {
        return;
    }
    let mut cur = root;
    for part in &parts[..parts.len() - 1] {
        match cur.get_mut(*part) {
            Some(next) => cur = next,
            None => return,
        }
    }
    if let Some(obj) = cur.as_object_mut() {
        obj.remove(parts[parts.len() - 1]);
    }
}

fn as_num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_i64().map(|n| n as f64)).or_else(|| v.as_u64().map(|n| n as f64))
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().unwrap_or(0.0) != 0.0,
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn is_empty_value(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => s.is_empty(),
        Value::Array(a) => a.is_empty(),
        Value::Object(o) => o.is_empty(),
        _ => false,
    }
}

fn value_eq(a: &Value, b: &Value) -> bool {
    if a == b {
        return true;
    }
    if let (Some(x), Some(y)) = (as_num(a), as_num(b)) {
        if a.is_number() && b.is_number() {
            return (x - y).abs() <= f64::EPSILON;
        }
    }
    false
}

fn display_string(v: &Value) -> String {
    match v {
        Value::Null => "undefined".to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn eval_args(v: &Value, ctx: &Value) -> Vec<Value> {
    v.as_array().map(|arr| arr.iter().map(|item| eval_expr(item, ctx)).collect()).unwrap_or_default()
}

/// Evaluate a declarative policy expression against the current context tree.
pub fn eval_expr(expr: &Value, ctx: &Value) -> Value {
    match expr {
        Value::Array(items) => Value::Array(items.iter().map(|item| eval_expr(item, ctx)).collect()),
        Value::Object(map) => {
            if map.len() == 1 {
                if let Some((key, arg)) = map.iter().next() {
                    if key.starts_with('$') {
                        return eval_op(key, arg, ctx);
                    }
                }
            }
            let mut out = Map::new();
            for (key, value) in map {
                out.insert(key.clone(), eval_expr(value, ctx));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn eval_op(op: &str, arg: &Value, ctx: &Value) -> Value {
    match op {
        "$get" => arg
            .as_str()
            .and_then(|path| get_path(ctx, path))
            .cloned()
            .unwrap_or(Value::Null),
        "$eq" => {
            let args = eval_args(arg, ctx);
            json!(args.get(0).zip(args.get(1)).map(|(a, b)| value_eq(a, b)).unwrap_or(false))
        }
        "$ne" => {
            let args = eval_args(arg, ctx);
            json!(args.get(0).zip(args.get(1)).map(|(a, b)| !value_eq(a, b)).unwrap_or(true))
        }
        "$and" => {
            let args = eval_args(arg, ctx);
            json!(args.iter().all(truthy))
        }
        "$or" => {
            let args = eval_args(arg, ctx);
            json!(args.iter().any(truthy))
        }
        "$not" => json!(!truthy(&eval_expr(arg, ctx))),
        "$if" => {
            let args = arg.as_array().cloned().unwrap_or_default();
            let cond = args.get(0).map(|v| truthy(&eval_expr(v, ctx))).unwrap_or(false);
            args.get(if cond { 1 } else { 2 }).map(|v| eval_expr(v, ctx)).unwrap_or(Value::Null)
        }
        "$gt" | "$gte" | "$lt" | "$lte" => {
            let args = eval_args(arg, ctx);
            let a = args.get(0).and_then(as_num).unwrap_or(0.0);
            let b = args.get(1).and_then(as_num).unwrap_or(0.0);
            json!(match op {
                "$gt" => a > b,
                "$gte" => a >= b,
                "$lt" => a < b,
                _ => a <= b,
            })
        }
        "$add" | "$sub" | "$mul" | "$mod" => {
            let args = eval_args(arg, ctx);
            let a = args.get(0).and_then(as_num).unwrap_or(0.0);
            let b = args.get(1).and_then(as_num).unwrap_or(0.0);
            json!(match op {
                "$add" => a + b,
                "$sub" => a - b,
                "$mul" => a * b,
                _ => a % b,
            })
        }
        "$max" | "$min" => {
            let nums: Vec<f64> = eval_args(arg, ctx).iter().filter_map(as_num).collect();
            let out = if op == "$max" {
                nums.into_iter().fold(f64::NEG_INFINITY, f64::max)
            } else {
                nums.into_iter().fold(f64::INFINITY, f64::min)
            };
            json!(if out.is_finite() { out } else { 0.0 })
        }
        "$floor" => json!(eval_expr(arg, ctx).as_f64().unwrap_or(0.0).floor()),
        "$len" => {
            let v = eval_expr(arg, ctx);
            json!(v.as_array().map(|a| a.len()).or_else(|| v.as_str().map(|s| s.len())).unwrap_or(0))
        }
        "$notEmpty" => json!(!is_empty_value(&eval_expr(arg, ctx))),
        "$firstNonEmptyString" => {
            let args = eval_args(arg, ctx);
            args.into_iter()
                .find_map(|v| v.as_str().filter(|s| !s.is_empty()).map(str::to_string))
                .map(Value::String)
                .unwrap_or(Value::Null)
        }
        "$firstPositiveNumber" => {
            let args = eval_args(arg, ctx);
            args.into_iter()
                .find_map(|v| v.as_f64().filter(|n| *n != 0.0))
                .map(|n| json!(n))
                .unwrap_or(Value::Null)
        }
        "$firstNonNull" => {
            let args = eval_args(arg, ctx);
            args.into_iter().find(|v| !v.is_null()).unwrap_or(Value::Null)
        }
        "$contains" => {
            let args = eval_args(arg, ctx);
            let arr = args.get(0).and_then(Value::as_array).cloned().unwrap_or_default();
            let needle = args.get(1).cloned().unwrap_or(Value::Null);
            json!(arr.iter().any(|item| value_eq(item, &needle)))
        }
        "$containsField" => {
            let args = eval_args(arg, ctx);
            let arr = args.get(0).and_then(Value::as_array).cloned().unwrap_or_default();
            let field = args.get(1).and_then(Value::as_str).unwrap_or("");
            let needle = args.get(2).cloned().unwrap_or(Value::Null);
            json!(arr.iter().any(|item| item.get(field).map(|v| value_eq(v, &needle)).unwrap_or(false)))
        }
        "$mapField" => {
            let args = eval_args(arg, ctx);
            let arr = args.get(0).and_then(Value::as_array).cloned().unwrap_or_default();
            let field = args.get(1).and_then(Value::as_str).unwrap_or("");
            Value::Array(arr.iter().map(|item| item.get(field).cloned().unwrap_or(Value::Null)).collect())
        }
        "$take" => {
            let args = eval_args(arg, ctx);
            let arr = args.get(0).and_then(Value::as_array).cloned().unwrap_or_default();
            let count = args.get(1).and_then(as_num).unwrap_or(0.0).max(0.0) as usize;
            Value::Array(arr.into_iter().take(count).collect())
        }
        "$index" => {
            let args = eval_args(arg, ctx);
            let arr = args.get(0).and_then(Value::as_array);
            let index = args.get(1).and_then(as_num).unwrap_or(0.0);
            arr.filter(|_items| index >= 0.0)
                .and_then(|items| items.get(index as usize))
                .cloned()
                .unwrap_or(Value::Null)
        }
        "$str" => Value::String(eval_expr(arg, ctx).as_str().unwrap_or("").to_string()),
        "$trim" => Value::String(eval_expr(arg, ctx).as_str().unwrap_or("").trim().to_string()),
        "$concat" => {
            let args = eval_args(arg, ctx);
            Value::String(args.iter().map(display_string).collect::<Vec<_>>().join(""))
        }
        _ => Value::Null,
    }
}

fn object_from_expr(expr: Option<&Value>, ctx: &Value) -> Map<String, Value> {
    match expr.map(|v| eval_expr(v, ctx)) {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

fn apply_field_specs(obj: &mut Map<String, Value>, specs: Option<&Value>, ctx: &Value) {
    let Some(items) = specs.and_then(Value::as_array) else { return };
    for spec in items {
        let key = spec.get("key").and_then(Value::as_str).unwrap_or("");
        if key.is_empty() {
            continue;
        }
        let value = spec.get("value").map(|v| eval_expr(v, ctx)).unwrap_or(Value::Null);
        let omit_empty = spec.get("omitIfEmpty").and_then(Value::as_bool).unwrap_or(false);
        if omit_empty && is_empty_value(&value) {
            continue;
        }
        obj.insert(key.to_string(), value);
    }
}

fn apply_effect(root: &mut Value, effect: &Value) {
    let op = effect.get("op").and_then(Value::as_str).unwrap_or("");
    let path = effect.get("path").and_then(Value::as_str).unwrap_or("");
    match op {
        "set" => {
            let value = effect.get("value").map(|v| eval_expr(v, root)).unwrap_or(Value::Null);
            let omit_null_keys = effect.get("omitNullKeys").and_then(Value::as_array).cloned().unwrap_or_default();
            let cleaned = match value {
                Value::Object(mut obj) => {
                    for key in omit_null_keys.iter().filter_map(Value::as_str) {
                        obj.entry(key.to_string()).and_modify(|v| {
                            if v.is_null() {
                                *v = Value::Null;
                            }
                        });
                    }
                    let drop_keys: Vec<String> = omit_null_keys.iter().filter_map(Value::as_str)
                        .filter(|key| obj.get(*key).map(|v| v.is_null()).unwrap_or(false))
                        .map(str::to_string).collect();
                    for key in drop_keys { obj.remove(&key); }
                    Value::Object(obj)
                }
                other => other,
            };
            set_path(root, path, cleaned);
        }
        "merge" => {
            let incoming = object_from_expr(effect.get("value"), root);
            let current = get_path(root, path).cloned().unwrap_or_else(|| json!({}));
            let mut merged = match current {
                Value::Object(map) => map,
                _ => Map::new(),
            };
            for (k, v) in incoming {
                merged.insert(k, v);
            }
            set_path(root, path, Value::Object(merged));
        }
        "delete" => delete_path(root, path),
        "pushUnique" => {
            let value = effect.get("value").map(|v| eval_expr(v, root)).unwrap_or(Value::Null);
            if !is_empty_value(&value) {
                let mut arr = get_path(root, path).and_then(Value::as_array).cloned().unwrap_or_default();
                if !arr.iter().any(|item| value_eq(item, &value)) {
                    arr.push(value);
                }
                set_path(root, path, Value::Array(arr));
            }
        }
        "arrayUpsert" => {
            let key = effect.get("key").and_then(Value::as_str).unwrap_or("");
            let key_value = effect.get("keyValue").map(|v| eval_expr(v, root)).unwrap_or(Value::Null);
            let mut arr = get_path(root, path).and_then(Value::as_array).cloned().unwrap_or_default();
            let found = arr.iter().position(|item| item.get(key).map(|v| value_eq(v, &key_value)).unwrap_or(false));
            match found {
                Some(idx) => {
                    let mut obj = arr[idx].as_object().cloned().unwrap_or_default();
                    let incoming = object_from_expr(effect.get("update"), root);
                    for (k, v) in incoming {
                        obj.insert(k, v);
                    }
                    apply_field_specs(&mut obj, effect.get("updateFields"), root);
                    arr[idx] = Value::Object(obj);
                }
                None => {
                    let mut obj = object_from_expr(effect.get("insert"), root);
                    obj.entry(key.to_string()).or_insert(key_value);
                    apply_field_specs(&mut obj, effect.get("insertFields"), root);
                    arr.push(Value::Object(obj));
                }
            }
            set_path(root, path, Value::Array(arr));
        }
        "arrayUpdateOnly" => {
            let key = effect.get("key").and_then(Value::as_str).unwrap_or("");
            let key_value = effect.get("keyValue").map(|v| eval_expr(v, root)).unwrap_or(Value::Null);
            let mut arr = get_path(root, path).and_then(Value::as_array).cloned().unwrap_or_default();
            let found = arr.iter().position(|item| item.get(key).map(|v| value_eq(v, &key_value)).unwrap_or(false));
            if let Some(idx) = found {
                let mut obj = arr[idx].as_object().cloned().unwrap_or_default();
                let incoming = object_from_expr(effect.get("update"), root);
                for (k, v) in incoming {
                    obj.insert(k, v);
                }
                apply_field_specs(&mut obj, effect.get("updateFields"), root);
                arr[idx] = Value::Object(obj);
            }
            set_path(root, path, Value::Array(arr));
        }
        "arrayToggle" => {
            let value = effect.get("value").map(|v| eval_expr(v, root)).unwrap_or(Value::Null);
            let mut arr = get_path(root, path).and_then(Value::as_array).cloned().unwrap_or_default();
            let existing = arr.iter().position(|item| value_eq(item, &value));
            match existing {
                Some(idx) => { arr.remove(idx); }
                None => { arr.push(value); }
            }
            if let Some(limit) = effect.get("limit").and_then(as_num) {
                arr.truncate(limit.max(0.0) as usize);
            }
            set_path(root, path, Value::Array(arr));
        }
        "when" => {
            let cond = effect.get("cond").map(|v| truthy(&eval_expr(v, root))).unwrap_or(false);
            if cond {
                if let Some(items) = effect.get("then").and_then(Value::as_array) {
                    for nested in items {
                        apply_effect(root, nested);
                    }
                }
            }
        }
        _ => {}
    }
}

fn event_matches(on: &Value, actual: &Value) -> bool {
    let actual_str = actual.as_str();
    match on {
        Value::String(s) => s == "*" || actual_str == Some(s.as_str()),
        Value::Array(items) => items.iter().any(|item| item.as_str().map(|s| s == "*" || Some(s) == actual_str).unwrap_or(false)),
        _ => true,
    }
}

fn state_matches(from: &Value, actual: &Value) -> bool {
    let actual_str = actual.as_str();
    match from {
        Value::String(s) => s == "*" || actual_str == Some(s.as_str()),
        Value::Array(items) => items.iter().any(|item| item.as_str().map(|s| s == "*" || Some(s) == actual_str).unwrap_or(false)),
        _ => true,
    }
}

/// Run the first matching row of a declarative transition table against a cloned context.
/// Returns `Some((mutated_context, row_matched_flag))` or `None` when no row matches.
pub fn run_transition(context: &Value, table: &Value) -> Option<(Value, bool)> {
    let mut ctx = context.clone();
    if let Some(defaults) = table.get("defaults").and_then(Value::as_object) {
        for (path, expr) in defaults {
            let missing = get_path(&ctx, path).map(|v| v.is_null()).unwrap_or(true);
            if missing {
                let value = eval_expr(expr, &ctx);
                set_path(&mut ctx, path, value);
            }
        }
    }
    let event_path = table.get("eventPath").and_then(Value::as_str).unwrap_or("event.type");
    let state_path = table.get("statePath").and_then(Value::as_str).unwrap_or("");
    let rows = table.get("rows").and_then(Value::as_array)?;
    let actual_event = get_path(&ctx, event_path).cloned().unwrap_or(Value::Null);
    let actual_state = if state_path.is_empty() { Value::Null } else { get_path(&ctx, state_path).cloned().unwrap_or(Value::Null) };
    let selected = appsdk_table_engine::decide(
        rows,
        appsdk_table_engine::Mode::Ordered,
        |row| {
            row.get("on").map(|on| event_matches(on, &actual_event)).unwrap_or(true)
                && row.get("from").map(|from| state_matches(from, &actual_state)).unwrap_or(true)
                && row.get("when").map(|when| truthy(&eval_expr(when, &ctx))).unwrap_or(true)
        },
        |row| Ok(row.clone()),
    )
    .ok()
    .and_then(|mut matched_rows| matched_rows.pop())?;
    if let Some(to) = selected.get("to") {
        if !state_path.is_empty() {
            let next_state = eval_expr(to, &ctx);
            set_path(&mut ctx, state_path, next_state);
        }
    }
    if let Some(effects) = selected.get("effects").and_then(Value::as_array) {
        for effect in effects {
            apply_effect(&mut ctx, effect);
        }
    }
    let matched = selected.get("matched").map(|v| truthy(&eval_expr(v, &ctx))).unwrap_or(true);
    Some((ctx, matched))
}

/// Pick the first matching `{ when?, result }` rule and evaluate its result expression.
pub fn pick_rule(context: &Value, rules: &Value) -> Option<Value> {
    let items = rules.as_array()?;
    let selected = appsdk_table_engine::decide(
        items,
        appsdk_table_engine::Mode::Ordered,
        |rule| rule.get("when").map(|w| truthy(&eval_expr(w, context))).unwrap_or(true),
        |rule| Ok(rule.clone()),
    )
    .ok()
    .and_then(|mut matched_rules| matched_rules.pop())?;
    Some(selected.get("result").map(|r| eval_expr(r, context)).unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transition_tables_are_first_match_and_apply_declarative_effects() {
        let table = json!({
            "eventPath": "event.type",
            "statePath": "state.phase",
            "rows": [
                {
                    "on": "SELECT",
                    "from": "idle",
                    "when": { "$notEmpty": { "$get": "event.targetId" } },
                    "effects": [
                        { "op": "set", "path": "state.phase", "value": "selected" },
                        { "op": "set", "path": "state.activeTargetId", "value": { "$get": "event.targetId" } },
                        { "op": "pushUnique", "path": "state.log", "value": { "$get": "event.targetId" } }
                    ]
                },
                { "on": "*", "effects": [{ "op": "merge", "path": "state", "value": { "phase": "error" } }] }
            ]
        });
        let input = json!({ "state": { "phase": "idle", "log": [] }, "event": { "type": "SELECT", "targetId": "a" } });
        let (out, matched) = run_transition(&input, &table).expect("row match");
        assert!(matched);
        assert_eq!(out["state"]["phase"], "selected");
        assert_eq!(out["state"]["activeTargetId"], "a");
        assert_eq!(out["state"]["log"], json!(["a"]));

        let empty_target = json!({ "state": { "phase": "idle" }, "event": { "type": "SELECT", "targetId": "" } });
        let (fallback, _) = run_transition(&empty_target, &table).expect("fallback row");
        assert_eq!(fallback["state"]["phase"], "error");
    }

    #[test]
    fn policy_behavior_changes_with_cold_table_data_not_code() {
        let input = json!({ "event": { "type": "GO" }, "state": { "phase": "idle" } });
        let to_a = json!({ "eventPath": "event.type", "statePath": "state.phase", "rows": [
            { "on": "GO", "effects": [{ "op": "set", "path": "state.phase", "value": "A" }] }
        ]});
        let to_b = json!({ "eventPath": "event.type", "statePath": "state.phase", "rows": [
            { "on": "GO", "effects": [{ "op": "set", "path": "state.phase", "value": "B" }] }
        ]});
        assert_eq!(run_transition(&input, &to_a).unwrap().0["state"]["phase"], "A");
        assert_eq!(run_transition(&input, &to_b).unwrap().0["state"]["phase"], "B");
    }

    #[test]
    fn rules_and_array_effects_are_data_driven() {
        let rules = json!([
            { "when": { "$gt": [{ "$get": "n" }, 2] }, "result": { "kind": "large" } },
            { "result": { "kind": "small" } }
        ]);
        assert_eq!(pick_rule(&json!({ "n": 3 }), &rules).unwrap()["kind"], "large");
        assert_eq!(pick_rule(&json!({ "n": 1 }), &rules).unwrap()["kind"], "small");
        let table = json!([
            { "when": { "$gte": [{ "$get": "n" }, 8] }, "result": "exhausted" },
            { "result": { "$index": [[80, 250, 600], { "$min": [2, { "$get": "n" }] }] } }
        ]);
        assert_eq!(pick_rule(&json!({ "n": 1 }), &table).unwrap(), json!(250));
        assert_eq!(pick_rule(&json!({ "n": 8 }), &table).unwrap(), json!("exhausted"));

        let ctx = json!({ "items": [{ "id": "a", "state": "old" }], "incoming": "b" });
        let table = json!({ "rows": [{ "on": "UPSERT", "effects": [
            { "op": "arrayUpsert", "path": "items", "key": "id", "keyValue": { "$get": "incoming" }, "insert": { "state": "open" } },
            { "op": "arrayUpsert", "path": "items", "key": "id", "keyValue": "a", "update": { "state": "closed" } }
        ]}]});
        let input = json!({ "event": { "type": "UPSERT" }, "items": ctx["items"], "incoming": "b" });
        let (out, _) = run_transition(&input, &table).unwrap();
        assert_eq!(out["items"], json!([
            { "id": "a", "state": "closed" },
            { "id": "b", "state": "open" }
        ]));
    }
}


/// Generic declarative table match used by thin policy shells.
///
/// `spec` carries `{table, input, factExprs, matchFields, outputFields, outputExprs, scalarField}`.
/// Facts derive from `input` through the expression language; each row field that is absent or
/// null is a wildcard; the first dimension is matched only when exactly one row matches.
pub fn eval_table_match(spec: &Value) -> Result<Value, String> {
    let table = spec
        .get("table")
        .and_then(Value::as_array)
        .ok_or_else(|| "generic_table_match: table must be an array".to_string())?;
    let input = spec.get("input").cloned().unwrap_or(Value::Null);
    let input_ctx = json!({ "input": input });
    let mut facts = Map::new();
    if let Some(exprs) = spec.get("factExprs").and_then(Value::as_object) {
        for (key, expr) in exprs {
            facts.insert(key.clone(), eval_expr(expr, &input_ctx));
        }
    }
    if let Some(values) = spec.get("facts").and_then(Value::as_object) {
        for (key, value) in values {
            facts.insert(key.clone(), value.clone());
        }
    }
    let match_fields: Vec<String> = match spec.get("matchFields").and_then(Value::as_array) {
        Some(items) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        None => facts.keys().cloned().collect(),
    };
    let row_matches = |row: &Value| -> bool {
        match_fields.iter().all(|field| {
            let row_value = row.get(field);
            if row_value.is_none() || row_value == Some(&Value::Null) {
                return true;
            }
            let fact = facts.get(field).cloned().unwrap_or(Value::Null);
            value_eq(row_value.unwrap(), &fact)
        })
    };
    let ordered = spec.get("ordered").and_then(Value::as_bool).unwrap_or(false);
    let matched = if ordered {
        chip_decide::lookup_ordered(table, row_matches).map_err(|error| error.to_string())?
    } else {
        chip_decide::lookup_unique(table, row_matches).map_err(|error| error.to_string())?
    };
    let row_ctx = json!({
        "input": input,
        "facts": Value::Object(facts),
        "row": matched,
    });
    if let Some(scalar_field) = spec.get("scalarField").and_then(Value::as_str) {
        return matched
            .get(scalar_field)
            .cloned()
            .ok_or_else(|| format!("generic_table_match: matched row missing scalar field {scalar_field}"));
    }
    let output_fields = spec.get("outputFields").and_then(Value::as_array);
    let output_exprs = spec.get("outputExprs").and_then(Value::as_object);
    if output_fields.is_none() && output_exprs.is_none() {
        return Ok(matched.clone());
    }
    let mut output = Map::new();
    let omit_null = spec.get("omitNullFields").and_then(Value::as_bool).unwrap_or(false);
    if let Some(fields) = output_fields {
        for field in fields.iter().filter_map(Value::as_str) {
            let value = matched.get(field).cloned().unwrap_or(Value::Null);
            if !(omit_null && value.is_null()) {
                output.insert(field.to_string(), value);
            }
        }
    }
    if let Some(exprs) = output_exprs {
        for (key, expr) in exprs {
            let value = eval_expr(expr, &row_ctx);
            if !(omit_null && value.is_null()) {
                output.insert(key.clone(), value);
            }
        }
    }
    Ok(Value::Object(output))
}
