//! Bounded, idempotent persistent sink for mobile failure telemetry forwarded via Relay.

use anyhow::{Context, Result};
use chrono::Utc;
use serde_json::{Map, Value};
use std::collections::{HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const CLIENT_TELEMETRY_LOG_FILE: &str = "client-telemetry.jsonl";
pub const CLIENT_TELEMETRY_MAX_LINES: usize = 500;
pub const CLIENT_TELEMETRY_RETAIN_LINES: usize = 400;
pub const CLIENT_TELEMETRY_MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_DEDUPE_IDS: usize = 1000;

const SECRET_KEYS: &[&str] = &[
    "token",
    "authtoken",
    "accesstoken",
    "signaltoken",
    "refreshtoken",
    "password",
    "credential",
    "authorization",
];

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ClientTelemetryIngestResult {
    pub ack_event_ids: Vec<String>,
    pub newly_written: usize,
}

#[derive(Debug, Default)]
struct DedupeState {
    order: VecDeque<String>,
    set: HashSet<String>,
}

impl DedupeState {
    fn insert(&mut self, id: String) -> bool {
        if self.set.contains(&id) {
            return false;
        }
        self.set.insert(id.clone());
        self.order.push_back(id);
        while self.order.len() > MAX_DEDUPE_IDS {
            if let Some(oldest) = self.order.pop_front() {
                self.set.remove(&oldest);
            }
        }
        true
    }
}

pub struct ClientTelemetryStore {
    log_path: PathBuf,
    dedupe: Mutex<DedupeState>,
}

fn scrub_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut clean = Map::new();
            for (k, v) in map {
                let lower = k.to_ascii_lowercase();
                if SECRET_KEYS.iter().any(|secret| *secret == lower) {
                    continue;
                }
                clean.insert(k.clone(), scrub_value(v));
            }
            Value::Object(clean)
        }
        Value::Array(items) => Value::Array(items.iter().map(scrub_value).collect()),
        other => other.clone(),
    }
}

fn extract_event_id(event: &Value) -> Option<String> {
    event
        .get("eventId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn atomic_write_lines(path: &Path, lines: &[String]) -> Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .with_context(|| format!("create telemetry dir {}", parent.display()))?;
        }
    }
    let tmp_name = format!(
        "{}.tmp.{}.{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(CLIENT_TELEMETRY_LOG_FILE),
        std::process::id(),
        uuid::Uuid::new_v4()
    );
    let tmp_path = path.with_file_name(tmp_name);
    let mut content = lines.join("\n");
    if !content.is_empty() {
        content.push('\n');
    }
    fs::write(&tmp_path, content.as_bytes())
        .with_context(|| format!("write temp telemetry log {}", tmp_path.display()))?;
    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err)
            .with_context(|| format!("rename telemetry log to {}", path.display()));
    }
    Ok(())
}

impl ClientTelemetryStore {
    pub fn new(zterm_dir: &Path) -> Self {
        let log_path = zterm_dir.join("logs").join(CLIENT_TELEMETRY_LOG_FILE);
        let mut dedupe = DedupeState::default();
        if let Ok(existing) = fs::read_to_string(&log_path) {
            let lines: Vec<&str> = existing.lines().collect();
            let start = lines.len().saturating_sub(MAX_DEDUPE_IDS);
            for line in &lines[start..] {
                if let Ok(val) = serde_json::from_str::<Value>(line) {
                    if let Some(id) = extract_event_id(&val) {
                        dedupe.insert(id);
                    }
                }
            }
        }
        Self {
            log_path,
            dedupe: Mutex::new(dedupe),
        }
    }

    pub fn log_path(&self) -> &Path {
        &self.log_path
    }

    pub fn ingest_batch(&self, events: &[Value]) -> Result<ClientTelemetryIngestResult> {
        let mut ack_event_ids = Vec::new();
        let mut lines_to_append = Vec::new();
        let received_at = Utc::now().to_rfc3339();

        {
            let mut dedupe = self.dedupe.lock().unwrap_or_else(|p| p.into_inner());
            for event in events {
                let Some(event_id) = extract_event_id(event) else {
                    continue;
                };
                // Always ACK valid eventIds (including duplicates) so Relay stops redelivering.
                ack_event_ids.push(event_id.clone());
                if !dedupe.insert(event_id.clone()) {
                    continue;
                }
                let scrubbed = scrub_value(event);
                let mut record = match scrubbed {
                    Value::Object(map) => map,
                    _ => continue,
                };
                record.insert(
                    "receivedByHostAt".to_string(),
                    Value::String(received_at.clone()),
                );
                let device = record
                    .get("deviceId")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let platform = record
                    .get("platform")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let trigger = record
                    .get("trigger")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let target = record
                    .get("targetHostId")
                    .and_then(Value::as_str)
                    .unwrap_or("*");
                let reason = record
                    .get("reason")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                println!(
                    "[client-telemetry] eventId={event_id} device={device} platform={platform} trigger={trigger} target={target} reason={reason}"
                );
                let line = serde_json::to_string(&Value::Object(record))
                    .context("serialize client telemetry line")?;
                lines_to_append.push(line);
            }
        }

        let newly_written = lines_to_append.len();
        if newly_written > 0 {
            if let Some(parent) = self.log_path.parent() {
                if !parent.as_os_str().is_empty() {
                    fs::create_dir_all(parent)
                        .with_context(|| format!("create telemetry dir {}", parent.display()))?;
                }
            }
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.log_path)
                .with_context(|| format!("open telemetry log {}", self.log_path.display()))?;
            for line in &lines_to_append {
                writeln!(file, "{line}")
                    .with_context(|| format!("append telemetry log {}", self.log_path.display()))?;
            }
            file.flush().ok();
            self.maybe_compact()?;
        }

        Ok(ClientTelemetryIngestResult {
            ack_event_ids,
            newly_written,
        })
    }

    fn maybe_compact(&self) -> Result<()> {
        let meta = match fs::metadata(&self.log_path) {
            Ok(m) => m,
            Err(_) => return Ok(()),
        };
        let raw = fs::read_to_string(&self.log_path).unwrap_or_default();
        let line_count = raw.lines().count();
        if line_count <= CLIENT_TELEMETRY_MAX_LINES && meta.len() <= CLIENT_TELEMETRY_MAX_BYTES {
            return Ok(());
        }
        let lines: Vec<String> = raw.lines().map(ToString::to_string).collect();
        let start = lines.len().saturating_sub(CLIENT_TELEMETRY_RETAIN_LINES);
        atomic_write_lines(&self.log_path, &lines[start..])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn deduplicates_across_restarts_and_scrubs_secret_keys() {
        let dir = std::env::temp_dir().join(format!("zterm-telemetry-rs-{}", uuid::Uuid::new_v4()));
        let store = ClientTelemetryStore::new(&dir);
        let res1 = store
            .ingest_batch(&[
                json!({
                    "eventId": "evt-1",
                    "deviceId": "phone-1",
                    "platform": "android",
                    "trigger": "connect-timeout",
                    "reason": "timeout",
                    "authToken": "secret-auth",
                    "extra": {
                        "targetKey": "mac-studio:3333",
                        "token": "secret-nested",
                        "password": "secret-password"
                    }
                }),
                json!({
                    "eventId": "evt-1",
                    "deviceId": "phone-1",
                    "trigger": "connect-timeout",
                    "reason": "duplicate"
                }),
            ])
            .expect("ingest 1");
        assert_eq!(res1.newly_written, 1);
        assert_eq!(res1.ack_event_ids, vec!["evt-1", "evt-1"]);

        let content = fs::read_to_string(store.log_path()).expect("read jsonl");
        assert!(!content.contains("secret-auth"));
        assert!(!content.contains("secret-nested"));
        assert!(!content.contains("secret-password"));
        assert!(content.contains("mac-studio:3333"));

        let reloaded = ClientTelemetryStore::new(&dir);
        let res2 = reloaded
            .ingest_batch(&[json!({
                "eventId": "evt-1",
                "deviceId": "phone-1",
                "trigger": "connect-timeout",
                "reason": "redelivery"
            })])
            .expect("ingest 2");
        assert_eq!(res2.newly_written, 0);
        assert_eq!(res2.ack_event_ids, vec!["evt-1"]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn compacts_log_when_line_count_exceeds_limit() {
        let dir = std::env::temp_dir().join(format!("zterm-telemetry-compact-{}", uuid::Uuid::new_v4()));
        let store = ClientTelemetryStore::new(&dir);
        let events: Vec<Value> = (0..520)
            .map(|i| {
                json!({
                    "eventId": format!("evt-{i}"),
                    "deviceId": "phone-1",
                    "platform": "harmony",
                    "trigger": "stream-stall",
                    "reason": format!("stall-{i}")
                })
            })
            .collect();
        let res = store.ingest_batch(&events).expect("ingest bulk");
        assert_eq!(res.newly_written, 520);

        let lines: Vec<String> = fs::read_to_string(store.log_path())
            .expect("read compacted")
            .lines()
            .map(ToString::to_string)
            .collect();
        assert_eq!(lines.len(), CLIENT_TELEMETRY_RETAIN_LINES);
        let first: Value = serde_json::from_str(&lines[0]).expect("parse first");
        let last: Value = serde_json::from_str(lines.last().unwrap()).expect("parse last");
        assert_eq!(first["eventId"], "evt-120");
        assert_eq!(last["eventId"], "evt-519");

        let _ = fs::remove_dir_all(&dir);
    }
}
