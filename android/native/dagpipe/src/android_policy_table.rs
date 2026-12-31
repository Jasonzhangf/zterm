//! Single PDP evaluator for Android native declarative policy tables.
//!
//! Replaces the handwritten Java tokenizer/parser/row-matcher in
//! `AndroidPolicyTable.java` with a single Rust engine backed by
//! `appsdk_table_engine::decide(..., Mode::Ordered, ...)`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use appsdk_table_engine::{decide, Mode};
use serde_json::{json, Map, Number, Value};

#[derive(Debug, Clone)]
enum ErrorKind {
    IllegalArgument,
    IllegalState,
}

#[derive(Debug, Clone)]
struct EvalError {
    kind: ErrorKind,
    message: String,
}

impl EvalError {
    fn illegal_arg(message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::IllegalArgument,
            message: message.into(),
        }
    }

    fn illegal_state(message: impl Into<String>) -> Self {
        Self {
            kind: ErrorKind::IllegalState,
            message: message.into(),
        }
    }

    fn to_json(&self) -> Value {
        let kind = match self.kind {
            ErrorKind::IllegalArgument => "illegal_argument",
            ErrorKind::IllegalState => "illegal_state",
        };
        json!({
            "ok": false,
            "errorKind": kind,
            "error": self.message,
        })
    }
}

#[derive(Debug, Clone)]
enum Expr {
    Literal(Value),
    Fact(String),
    List(Vec<Expr>),
    Not(Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    And(Box<Expr>, Box<Expr>),
    Eq(Box<Expr>, Box<Expr>),
    Ne(Box<Expr>, Box<Expr>),
    In(Box<Expr>, Box<Expr>),
    Cmp(&'static str, Box<Expr>, Box<Expr>),
}

impl Expr {
    fn parse(source: &str) -> Result<Self, EvalError> {
        let tokens = tokenize(source)?;
        let mut parser = Parser { tokens, index: 0 };
        let expr = parser.parse_or()?;
        parser.expect_end()?;
        Ok(expr)
    }

    fn eval(&self, env: &Map<String, Value>) -> Result<Value, EvalError> {
        match self {
            Expr::Literal(val) => Ok(val.clone()),
            Expr::Fact(name) => env
                .get(name)
                .cloned()
                .ok_or_else(|| EvalError::illegal_state(format!("Unknown policy fact: {name}"))),
            Expr::List(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    out.push(item.eval(env)?);
                }
                Ok(Value::Array(out))
            }
            Expr::Not(inner) => {
                let v = inner.eval(env)?;
                Ok(Value::Bool(!as_bool(&v)?))
            }
            Expr::Or(lhs, rhs) => {
                let l = as_bool(&lhs.eval(env)?)?;
                if l {
                    Ok(Value::Bool(true))
                } else {
                    Ok(Value::Bool(as_bool(&rhs.eval(env)?)?))
                }
            }
            Expr::And(lhs, rhs) => {
                let l = as_bool(&lhs.eval(env)?)?;
                if !l {
                    Ok(Value::Bool(false))
                } else {
                    Ok(Value::Bool(as_bool(&rhs.eval(env)?)?))
                }
            }
            Expr::Eq(lhs, rhs) => {
                let l = lhs.eval(env)?;
                let r = rhs.eval(env)?;
                Ok(Value::Bool(values_equal(&l, &r)))
            }
            Expr::Ne(lhs, rhs) => {
                let l = lhs.eval(env)?;
                let r = rhs.eval(env)?;
                Ok(Value::Bool(!values_equal(&l, &r)))
            }
            Expr::In(lhs, rhs) => {
                let l = lhs.eval(env)?;
                let r = rhs.eval(env)?;
                Ok(Value::Bool(contains(&r, &l)?))
            }
            Expr::Cmp(op, lhs, rhs) => {
                let l = lhs.eval(env)?;
                let r = rhs.eval(env)?;
                Ok(Value::Bool(compare(&l, &r, op)?))
            }
        }
    }

    fn eval_truthy(&self, env: &Map<String, Value>) -> Result<bool, EvalError> {
        let value = self.eval(env)?;
        match value {
            Value::Bool(flag) => Ok(flag),
            other => Err(EvalError::illegal_state(format!(
                "Policy condition must evaluate to boolean: {}",
                format_value(&other)
            ))),
        }
    }
}

#[derive(Debug, Clone)]
enum TokenKind {
    Ident(String),
    Str(String),
    Num(Number),
}

impl TokenKind {
    fn text(&self) -> String {
        match self {
            TokenKind::Ident(s) | TokenKind::Str(s) => s.clone(),
            TokenKind::Num(n) => n.to_string(),
        }
    }
}

fn tokenize(source: &str) -> Result<Vec<TokenKind>, EvalError> {
    let chars: Vec<char> = source.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            let quote = ch;
            let mut buf = String::new();
            i += 1;
            while i < chars.len() && chars[i] != quote {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 1;
                    buf.push(chars[i]);
                } else {
                    buf.push(chars[i]);
                }
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
            tokens.push(TokenKind::Str(buf));
            continue;
        }
        if ch.is_ascii_digit()
            || (ch == '-' && i + 1 < chars.len() && chars[i + 1].is_ascii_digit())
        {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            let text: String = chars[start..i].iter().collect();
            let num = if text.contains('.') {
                let f = text.parse::<f64>().map_err(|_| {
                    EvalError::illegal_arg(format!("invalid policy table spec: bad number {text}"))
                })?;
                Number::from_f64(f).ok_or_else(|| {
                    EvalError::illegal_arg(format!("invalid policy table spec: bad number {text}"))
                })?
            } else {
                let n = text.parse::<i64>().map_err(|_| {
                    EvalError::illegal_arg(format!("invalid policy table spec: bad number {text}"))
                })?;
                Number::from(n)
            };
            tokens.push(TokenKind::Num(num));
            continue;
        }
        if ch.is_alphabetic() || ch == '_' {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let text: String = chars[start..i].iter().collect();
            tokens.push(TokenKind::Ident(text));
            continue;
        }
        if i + 1 < chars.len() {
            let two: String = chars[i..i + 2].iter().collect();
            if matches!(two.as_str(), "&&" | "||" | "==" | "!=" | "<=" | ">=") {
                tokens.push(TokenKind::Ident(two));
                i += 2;
                continue;
            }
        }
        tokens.push(TokenKind::Ident(ch.to_string()));
        i += 1;
    }
    Ok(tokens)
}

struct Parser {
    tokens: Vec<TokenKind>,
    index: usize,
}

impl Parser {
    fn parse_left_assoc<N, B>(&mut self, op: &str, mut next: N, mut build: B) -> Result<Expr, EvalError>
    where
        N: FnMut(&mut Self) -> Result<Expr, EvalError>,
        B: FnMut(Box<Expr>, Box<Expr>) -> Expr,
    {
        let mut left = next(self)?;
        while self.consume_ident(op) {
            let right = next(self)?;
            left = build(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_or(&mut self) -> Result<Expr, EvalError> {
        self.parse_left_assoc("||", Self::parse_and, Expr::Or)
    }

    fn parse_and(&mut self) -> Result<Expr, EvalError> {
        self.parse_left_assoc("&&", Self::parse_equality, Expr::And)
    }

    fn parse_equality(&mut self) -> Result<Expr, EvalError> {
        let mut left = self.parse_compare()?;
        loop {
            if self.consume_ident("==") {
                let right = self.parse_compare()?;
                left = Expr::Eq(Box::new(left), Box::new(right));
            } else if self.consume_ident("!=") {
                let right = self.parse_compare()?;
                left = Expr::Ne(Box::new(left), Box::new(right));
            } else if self.consume_ident("in") {
                let right = self.parse_compare()?;
                left = Expr::In(Box::new(left), Box::new(right));
            } else {
                return Ok(left);
            }
        }
    }

    fn parse_compare(&mut self) -> Result<Expr, EvalError> {
        let mut left = self.parse_unary()?;
        loop {
            let op = match self.peek_ident() {
                Some("<") => "<",
                Some("<=") => "<=",
                Some(">") => ">",
                Some(">=") => ">=",
                _ => return Ok(left),
            };
            self.index += 1;
            let right = self.parse_unary()?;
            left = Expr::Cmp(op, Box::new(left), Box::new(right));
        }
    }

    fn parse_unary(&mut self) -> Result<Expr, EvalError> {
        if self.consume_ident("!") {
            let inner = self.parse_unary()?;
            return Ok(Expr::Not(Box::new(inner)));
        }
        self.parse_primary()
    }

    fn parse_primary(&mut self) -> Result<Expr, EvalError> {
        let token = self.next_token()?;
        match token {
            TokenKind::Str(s) => Ok(Expr::Literal(Value::String(s))),
            TokenKind::Num(n) => Ok(Expr::Literal(Value::Number(n))),
            TokenKind::Ident(text) => match text.as_str() {
                "true" => Ok(Expr::Literal(Value::Bool(true))),
                "false" => Ok(Expr::Literal(Value::Bool(false))),
                "null" => Ok(Expr::Literal(Value::Null)),
                "(" => {
                    let inner = self.parse_or()?;
                    self.expect_ident(")")?;
                    Ok(inner)
                }
                "[" => {
                    let mut items = Vec::new();
                    if !self.consume_ident("]") {
                        items.push(self.parse_or()?);
                        while self.consume_ident(",") {
                            items.push(self.parse_or()?);
                        }
                        self.expect_ident("]")?;
                    }
                    Ok(Expr::List(items))
                }
                _ => Ok(Expr::Fact(text)),
            },
        }
    }

    fn expect_end(&self) -> Result<(), EvalError> {
        if self.index != self.tokens.len() {
            return Err(EvalError::illegal_arg(format!(
                "Trailing policy tokens: {}",
                self.tokens[self.index].text()
            )));
        }
        Ok(())
    }

    fn peek_ident(&self) -> Option<&str> {
        match self.tokens.get(self.index) {
            Some(TokenKind::Ident(s)) => Some(s.as_str()),
            _ => None,
        }
    }

    fn consume_ident(&mut self, expected: &str) -> bool {
        if self.peek_ident() == Some(expected) {
            self.index += 1;
            true
        } else {
            false
        }
    }

    fn expect_ident(&mut self, expected: &str) -> Result<(), EvalError> {
        if self.consume_ident(expected) {
            Ok(())
        } else {
            Err(EvalError::illegal_arg(format!(
                "Expected '{expected}' in policy expression"
            )))
        }
    }

    fn next_token(&mut self) -> Result<TokenKind, EvalError> {
        let token = self.tokens.get(self.index).cloned().ok_or_else(|| {
            EvalError::illegal_arg("Unexpected end of policy expression")
        })?;
        self.index += 1;
        Ok(token)
    }
}

fn format_value(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn as_bool(value: &Value) -> Result<bool, EvalError> {
    match value {
        Value::Bool(b) => Ok(*b),
        other => Err(EvalError::illegal_state(format!(
            "Policy boolean operand required: {}",
            format_value(other)
        ))),
    }
}

fn values_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => match (a.as_f64(), b.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => a == b,
        },
        _ => left == right,
    }
}

fn contains(collection: &Value, item: &Value) -> Result<bool, EvalError> {
    match collection {
        Value::Array(items) => Ok(items.iter().any(|entry| values_equal(entry, item))),
        Value::String(text) if !item.is_null() => Ok(text.contains(&format_value(item))),
        other => Err(EvalError::illegal_state(format!(
            "Policy 'in' operand must be a list: {}",
            format_value(other)
        ))),
    }
}

fn compare(left: &Value, right: &Value, op: &str) -> Result<bool, EvalError> {
    let (Some(a), Some(b)) = (left.as_f64(), right.as_f64()) else {
        return Err(EvalError::illegal_state(format!(
            "Policy comparison requires numeric operands: {} {op} {}",
            format_value(left),
            format_value(right)
        )));
    };
    Ok(match op {
        "<" => a < b,
        "<=" => a <= b,
        ">" => a > b,
        _ => a >= b,
    })
}

struct CompiledRow {
    when: Expr,
    result: Value,
}

struct CompiledTable {
    derive: Vec<(String, Expr)>,
    rows: Vec<CompiledRow>,
}

struct CompiledSpec {
    tables: HashMap<String, CompiledTable>,
}

fn compile_spec(spec_json: &str) -> Result<CompiledSpec, EvalError> {
    let root: Value = serde_json::from_str(spec_json)
        .map_err(|err| EvalError::illegal_arg(format!("invalid policy table spec: {err}")))?;
    let Some(root_obj) = root.as_object() else {
        return Err(EvalError::illegal_arg(
            "invalid policy table spec: root must be a JSON object",
        ));
    };
    let mut tables = HashMap::with_capacity(root_obj.len());
    for (name, table_val) in root_obj {
        let Some(table_obj) = table_val.as_object() else {
            return Err(EvalError::illegal_arg(format!(
                "invalid policy table spec: table '{name}' must be an object"
            )));
        };
        let mut derive = Vec::new();
        if let Some(derive_val) = table_obj.get("derive") {
            let Some(derive_obj) = derive_val.as_object() else {
                return Err(EvalError::illegal_arg(format!(
                    "invalid policy table spec: derive in '{name}' must be an object"
                )));
            };
            for (fact, expr_val) in derive_obj {
                let Some(expr_src) = expr_val.as_str() else {
                    return Err(EvalError::illegal_arg(format!(
                        "invalid policy table spec: derive expression '{fact}' in '{name}' must be a string"
                    )));
                };
                derive.push((fact.clone(), Expr::parse(expr_src)?));
            }
        }
        let Some(rows_arr) = table_obj.get("rows").and_then(Value::as_array) else {
            return Err(EvalError::illegal_arg(format!(
                "invalid policy table spec: missing rows array in '{name}'"
            )));
        };
        let mut rows = Vec::with_capacity(rows_arr.len());
        for row_val in rows_arr {
            let Some(row_obj) = row_val.as_object() else {
                return Err(EvalError::illegal_arg(format!(
                    "invalid policy table spec: row in '{name}' must be an object"
                )));
            };
            let result = if let Some(v) = row_obj.get("result") {
                v.clone()
            } else if let Some(v) = row_obj.get("action") {
                v.clone()
            } else {
                return Err(EvalError::illegal_arg(format!(
                    "policy row missing result/action: {name}"
                )));
            };
            let Some(when_src) = row_obj.get("when").and_then(Value::as_str) else {
                return Err(EvalError::illegal_arg(format!(
                    "invalid policy table spec: row missing 'when' in '{name}'"
                )));
            };
            rows.push(CompiledRow {
                when: Expr::parse(when_src)?,
                result,
            });
        }
        tables.insert(name.clone(), CompiledTable { derive, rows });
    }
    Ok(CompiledSpec { tables })
}

fn spec_cache() -> &'static Mutex<HashMap<String, Arc<CompiledSpec>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<CompiledSpec>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_or_compile(spec_json: &str) -> Result<Arc<CompiledSpec>, EvalError> {
    if let Ok(guard) = spec_cache().lock() {
        if let Some(cached) = guard.get(spec_json) {
            return Ok(Arc::clone(cached));
        }
    }
    let compiled = Arc::new(compile_spec(spec_json)?);
    if let Ok(mut guard) = spec_cache().lock() {
        guard.insert(spec_json.to_string(), Arc::clone(&compiled));
    }
    Ok(compiled)
}

fn resolve_result(result: &Value, env: &Map<String, Value>) -> Result<Value, EvalError> {
    if let Some(obj) = result.as_object() {
        if let Some(fact_name) = obj.get("fact").and_then(Value::as_str) {
            return env.get(fact_name).cloned().ok_or_else(|| {
                EvalError::illegal_state(format!("Unknown result fact: {fact_name}"))
            });
        }
    }
    Ok(result.clone())
}

fn eval_table(
    spec_json: &str,
    table_name: &str,
    facts_json: &str,
) -> Result<Option<Value>, EvalError> {
    let spec = get_or_compile(spec_json)?;
    let Some(table) = spec.tables.get(table_name) else {
        return Err(EvalError::illegal_arg(format!(
            "Unknown policy table: {table_name}"
        )));
    };
    let facts_val: Value = serde_json::from_str(facts_json)
        .map_err(|err| EvalError::illegal_arg(format!("invalid policy facts JSON: {err}")))?;
    let Some(mut env) = facts_val.as_object().cloned() else {
        return Err(EvalError::illegal_arg(
            "invalid policy facts JSON: must be an object",
        ));
    };

    let mut pending: Vec<usize> = (0..table.derive.len()).collect();
    while !pending.is_empty() {
        let before = pending.len();
        let mut last_missing = String::new();
        let mut next_pending = Vec::new();
        for idx in pending {
            let (name, expr) = &table.derive[idx];
            match expr.eval(&env) {
                Ok(value) => {
                    env.insert(name.clone(), value);
                }
                Err(err) if err.message.starts_with("Unknown policy fact:") => {
                    last_missing = err.message;
                    next_pending.push(idx);
                }
                Err(err) => return Err(err),
            }
        }
        if next_pending.len() == before {
            let msg = if last_missing.is_empty() {
                "Cyclic policy derive facts".to_string()
            } else {
                last_missing
            };
            return Err(EvalError::illegal_state(msg));
        }
        pending = next_pending;
    }

    let eval_error: RefCell<Option<EvalError>> = RefCell::new(None);
    let decision = decide(
        &table.rows,
        Mode::Ordered,
        |row| match row.when.eval_truthy(&env) {
            Ok(matched) => matched,
            Err(err) => {
                *eval_error.borrow_mut() = Some(err);
                true
            }
        },
        |row| Ok(row.result.clone()),
    );
    if let Some(err) = eval_error.into_inner() {
        return Err(err);
    }
    match decision {
        Ok(mut matched) => {
            if let Some(raw_result) = matched.pop() {
                Ok(Some(resolve_result(&raw_result, &env)?))
            } else {
                Ok(None)
            }
        }
        Err(_) => Ok(None),
    }
}

pub fn validate_policy_table_spec_json(spec_json: &str) -> String {
    match get_or_compile(spec_json) {
        Ok(_) => r#"{"ok":true}"#.to_string(),
        Err(err) => err.to_json().to_string(),
    }
}

pub fn evaluate_policy_table_json(spec_json: &str, table_name: &str, facts_json: &str) -> String {
    match eval_table(spec_json, table_name, facts_json) {
        Ok(Some(value)) => json!({
            "ok": true,
            "matched": true,
            "value": value,
        })
        .to_string(),
        Ok(None) => json!({
            "ok": true,
            "matched": false,
        })
        .to_string(),
        Err(err) => err.to_json().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eval_json(spec: &str, table: &str, facts: Value) -> Value {
        let out = evaluate_policy_table_json(spec, table, &facts.to_string());
        serde_json::from_str(&out).expect("valid response json")
    }

    #[test]
    fn derived_facts_resolve_in_dependency_order_and_short_circuit() {
        let spec = r#"{
            "choice": {
                "derive": {
                    "needsB": "!ready || level < 3",
                    "ready": "readyInput",
                    "tier": "level >= 4"
                },
                "rows": [
                    {"when": "ready && !needsB", "result": "FAST"},
                    {"when": "needsB", "result": "SLOW"},
                    {"when": "true", "result": "DEFAULT"}
                ]
            }
        }"#;
        assert_eq!(
            eval_json(spec, "choice", json!({"readyInput": true, "level": 4})),
            json!({"ok": true, "matched": true, "value": "FAST"})
        );
        assert_eq!(
            eval_json(spec, "choice", json!({"readyInput": false, "level": 4})),
            json!({"ok": true, "matched": true, "value": "SLOW"})
        );
    }

    #[test]
    fn swapping_rows_changes_decision_without_changing_engine() {
        let a_first = r#"{"c":{"rows":[{"when":"ok","result":"A"},{"when":"true","result":"B"}]}}"#;
        let b_first = r#"{"c":{"rows":[{"when":"true","result":"B"},{"when":"ok","result":"A"}]}}"#;
        assert_eq!(eval_json(a_first, "c", json!({"ok": true}))["value"], json!("A"));
        assert_eq!(eval_json(b_first, "c", json!({"ok": true}))["value"], json!("B"));
    }

    #[test]
    fn supports_membership_comparison_unary_fact_results_null_arrays_and_negatives() {
        let spec = r#"{
            "list": {
                "rows": [
                    {"when": "code in ['a', 'b'] && count >= -1 && !(flag == false) && 'bc' in text", "result": {"fact": "picked"}},
                    {"when": "code == 'arr'", "result": [1, "x", true]},
                    {"when": "true", "result": null}
                ]
            }
        }"#;
        assert_eq!(
            eval_json(
                spec,
                "list",
                json!({"code": "b", "count": -1, "flag": true, "text": "abcd", "picked": "value"})
            ),
            json!({"ok": true, "matched": true, "value": "value"})
        );
        assert_eq!(
            eval_json(spec, "list", json!({"code": "arr", "count": 0, "flag": false, "text": ""})),
            json!({"ok": true, "matched": true, "value": [1, "x", true]})
        );
        assert_eq!(
            eval_json(spec, "list", json!({"code": "c", "count": 2, "flag": false, "text": ""})),
            json!({"ok": true, "matched": true, "value": null})
        );
    }

    #[test]
    fn unmatched_missing_fact_cyclic_derive_and_invalid_spec_fail_closed() {
        let only = r#"{"only":{"rows":[{"when":"ok","result":true}]}}"#;
        assert_eq!(
            eval_json(only, "only", json!({"ok": false})),
            json!({"ok": true, "matched": false})
        );
        let missing = eval_json(only, "only", json!({"other": true}));
        assert_eq!(missing["ok"], json!(false));
        assert_eq!(missing["errorKind"], json!("illegal_state"));
        assert!(missing["error"].as_str().unwrap().contains("Unknown policy fact"));

        let cyclic = r#"{"c":{"derive":{"a":"b","b":"a"},"rows":[{"when":"true","result":1}]}}"#;
        let cyc_res = eval_json(cyclic, "c", json!({}));
        assert_eq!(cyc_res["ok"], json!(false));
        assert_eq!(cyc_res["errorKind"], json!("illegal_state"));

        let missing_res = r#"{"m":{"rows":[{"when":"true"}]}}"#;
        let bad_val: Value = serde_json::from_str(&validate_policy_table_spec_json(missing_res)).unwrap();
        assert_eq!(bad_val["ok"], json!(false));
        assert_eq!(bad_val["errorKind"], json!("illegal_argument"));
        assert!(bad_val["error"].as_str().unwrap().contains("policy row missing result/action"));
    }
}
