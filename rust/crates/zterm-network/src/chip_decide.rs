// Shared declaration helpers for pure chip decision adapters.
use pipeline_runtime::operators::lut;
use serde_json::{Map, Value};

pub(crate) fn table_of(f: &Value) -> Vec<Value> {
    f.get("table").and_then(Value::as_array).cloned().unwrap_or_default()
}
pub(crate) fn rules_of(f: &Value) -> Vec<Value> {
    f.get("rules").and_then(Value::as_array).cloned().unwrap_or_default()
}
pub(crate) fn pick_row(table: &[Value], pred: impl Fn(&Value) -> bool) -> Result<Value, String> {
    lut::lookup_unique(table, pred).cloned().map_err(|e| e.to_string())
}
pub(crate) fn out(row: &Value, keys: &[&str]) -> Value {
    let mut m = Map::new();
    for k in keys {
        m.insert((*k).to_string(), row.get(*k).cloned().unwrap_or(Value::Null));
    }
    Value::Object(m)
}
pub(crate) fn facts_value(f: &Value, keys: &[&str]) -> Value { out(f, keys) }
pub(crate) fn pick_facts(table: &[Value], facts: &Value) -> Result<Value, String> {
    let entries: Vec<(String, Value)> = facts
        .as_object()
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default();
    pick_row(table, |row| {
        entries.iter().all(|(k, v)| row.get(k).map_or(true, |rv| rv == v))
    })
}
pub(crate) fn pick_bool_pairs(table: &[Value], f: &Value, pairs: &[(&str, &str)]) -> Result<Value, String> {
    pick_row(table, |row| {
        pairs.iter().all(|(row_key, fact_key)| {
            let want = f.get(*fact_key).and_then(Value::as_bool).unwrap_or(false);
            row.get(*row_key).and_then(Value::as_bool).map_or(true, |v| v == want)
        })
    })
}

macro_rules! decide_fact_row {
    ($policy:ty, $name:ident, $table:ident, [$($key:literal),* $(,)?], |$row:ident, $f:ident| $body:expr) => {
        fn $name(_: &$policy, $f: Value) -> Result<Value, String> {
            let $row = $crate::chip_decide::pick_facts(
                &$crate::chip_decide::$table(&$f),
                &$crate::chip_decide::facts_value(&$f, &[$($key),*]),
            )?;
            $body
        }
    };
}
macro_rules! decide_bool_row {
    ($policy:ty, $name:ident, [$(($row_key:literal, $fact_key:literal)),* $(,)?], |$row:ident, $f:ident| $body:expr) => {
        fn $name(_: &$policy, $f: Value) -> Result<Value, String> {
            let $row = $crate::chip_decide::pick_bool_pairs(
                &$crate::chip_decide::table_of(&$f),
                &$f,
                &[$(($row_key, $fact_key)),*],
            )?;
            $body
        }
    };
}
pub(crate) use decide_bool_row;
pub(crate) use decide_fact_row;
