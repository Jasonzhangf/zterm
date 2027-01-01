//! Bounded observability event ring buffer (`GET /v1/debug/events`) with secret redaction.

use std::collections::VecDeque;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;

use crate::store::monotonic_ms;

const MAX_DEBUG_EVENTS: usize = 256;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugEvent {
    pub seq: u64,
    pub mono_ms: u64,
    pub kind: String,
    pub surface: String,
    pub detail: Value,
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("authorization")
        || lower == "contentbase64"
}

fn redact_value(value: Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| {
                    if is_sensitive_key(&k) {
                        (k, Value::String("[REDACTED]".to_owned()))
                    } else {
                        (k, redact_value(v))
                    }
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.into_iter().map(redact_value).collect()),
        other => other,
    }
}

pub struct EventRingBuffer {
    inner: Mutex<(u64, VecDeque<DebugEvent>)>,
}

impl Default for EventRingBuffer {
    fn default() -> Self {
        Self::new()
    }
}

impl EventRingBuffer {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new((0, VecDeque::with_capacity(MAX_DEBUG_EVENTS))),
        }
    }

    pub fn record(&self, kind: &str, surface: &str, detail: Value) {
        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(err) => {
                eprintln!("debug event ring poisoned: {err}");
                return;
            }
        };
        guard.0 = guard.0.saturating_add(1);
        let seq = guard.0;
        if guard.1.len() >= MAX_DEBUG_EVENTS {
            guard.1.pop_front();
        }
        guard.1.push_back(DebugEvent {
            seq,
            mono_ms: monotonic_ms(),
            kind: kind.to_owned(),
            surface: surface.to_owned(),
            detail: redact_value(detail),
        });
    }

    pub fn snapshot(&self, kind_filter: Option<&str>, limit: usize) -> Vec<DebugEvent> {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(err) => {
                eprintln!("debug event ring poisoned: {err}");
                return Vec::new();
            }
        };
        let cap = limit.clamp(1, MAX_DEBUG_EVENTS);
        guard
            .1
            .iter()
            .rev()
            .filter(|ev| kind_filter.map(|f| ev.kind == f).unwrap_or(true))
            .take(cap)
            .cloned()
            .collect()
    }
}
