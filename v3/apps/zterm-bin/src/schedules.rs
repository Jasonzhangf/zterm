//! Persistent daemon-owned Session Schedules (`schedules.json`) with background firing.
//!
//! Uses `zterm-v3-l1-agent-delivery::recompute_next_fire_ms` on monotonic clock
//! and fires due entries directly into the isolated `--tmux-socket` even when no client is connected.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use zterm_v3_exec_source_backend::TmuxExecutor;
use zterm_v3_l1_agent_delivery::{
    recompute_next_fire_ms, ScheduleLeasePolicy, DEFAULT_SCHEDULE_LEASE_POLICY,
};

use crate::observability::EventRingBuffer;
use crate::store::{atomic_write_json, monotonic_ms, read_json_or_default};

const SCHEDULE_POLICY: ScheduleLeasePolicy = ScheduleLeasePolicy {
    lease: DEFAULT_SCHEDULE_LEASE_POLICY,
    min_sequence_step: 1,
    require_monotonic_revision: true,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateScheduleRequest {
    pub session_name: String,
    pub kind: String,
    #[serde(default)]
    pub interval_ms: Option<u64>,
    #[serde(default)]
    pub fire_at_ms: Option<u64>,
    pub text: String,
    #[serde(default = "default_true")]
    pub send_enter: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleEntry {
    pub id: String,
    pub session_name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fire_at_ms: Option<u64>,
    pub next_fire_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_fired_at_ms: Option<u64>,
    pub enabled: bool,
    pub text: String,
    pub send_enter: bool,
    pub fire_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct ScheduleDiskState {
    next_id: u64,
    schedules: Vec<ScheduleEntry>,
}

pub struct ScheduleStore {
    file_path: PathBuf,
    disk: Mutex<ScheduleDiskState>,
}

impl ScheduleStore {
    pub fn open(state_dir: &Path) -> Result<Self, String> {
        let file_path = state_dir.join("schedules.json");
        let mut disk: ScheduleDiskState = read_json_or_default(&file_path)?;
        let now_ms = monotonic_ms();
        // Recompute nextFireAtMs across daemon restarts for enabled interval schedules.
        for item in &mut disk.schedules {
            if item.enabled && item.kind == "interval" {
                let interval = item.interval_ms.unwrap_or(SCHEDULE_POLICY.lease.ttl_ms).max(100);
                item.next_fire_at_ms = recompute_next_fire_ms(
                    &SCHEDULE_POLICY,
                    item.last_fired_at_ms.unwrap_or(now_ms),
                    interval,
                    now_ms,
                );
            }
        }
        Ok(Self {
            file_path,
            disk: Mutex::new(disk),
        })
    }

    pub fn list(&self) -> (u16, &'static str, Value) {
        crate::store::json_locked_list(&self.disk, "SCHEDULE_LOCK_POISONED", |guard| {
            let enabled_count = guard.schedules.iter().filter(|s| s.enabled).count();
            json!({
                "ok": true,
                "nowMonoMs": monotonic_ms(),
                "enabledCount": enabled_count,
                "count": guard.schedules.len(),
                "schedules": guard.schedules,
            })
        })
    }

    pub fn create(&self, body: &[u8], events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let req: CreateScheduleRequest = match serde_json::from_slice(body) {
            Ok(val) => val,
            Err(err) => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_SCHEDULE_REQUEST", "message": err.to_string() }),
                );
            }
        };
        if req.session_name.trim().is_empty() || req.text.is_empty() {
            return (
                400,
                "Bad Request",
                json!({ "error": "INVALID_SCHEDULE_REQUEST", "message": "sessionName and text must be non-empty" }),
            );
        }
        let now_ms = monotonic_ms();
        let next_fire_at_ms = match req.kind.as_str() {
            "interval" => {
                let interval = req.interval_ms.unwrap_or(0);
                if interval < 50 {
                    return (
                        400,
                        "Bad Request",
                        json!({ "error": "INVALID_INTERVAL", "message": "intervalMs must be >= 50" }),
                    );
                }
                recompute_next_fire_ms(&SCHEDULE_POLICY, now_ms, interval, now_ms)
            }
            "once" => {
                let delay = req.fire_at_ms.unwrap_or(0);
                if delay > now_ms {
                    delay
                } else {
                    now_ms.saturating_add(delay.max(50))
                }
            }
            other => {
                return (
                    400,
                    "Bad Request",
                    json!({ "error": "INVALID_SCHEDULE_KIND", "message": format!("unsupported kind: {other}") }),
                );
            }
        };

        let mut guard = match self.disk.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "SCHEDULE_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        guard.next_id = guard.next_id.saturating_add(1);
        let id = format!("sch-{}", guard.next_id);
        let entry = ScheduleEntry {
            id: id.clone(),
            session_name: req.session_name.trim().to_owned(),
            kind: req.kind,
            interval_ms: req.interval_ms,
            fire_at_ms: req.fire_at_ms,
            next_fire_at_ms,
            last_fired_at_ms: None,
            enabled: true,
            text: req.text,
            send_enter: req.send_enter,
            fire_count: 0,
        };
        guard.schedules.push(entry.clone());
        if let Err(err) = atomic_write_json(&self.file_path, &*guard) {
            return (
                500,
                "Internal Server Error",
                json!({ "error": "SCHEDULE_PERSIST_FAILED", "message": err }),
            );
        }
        events.record(
            "schedule.created",
            "schedules",
            json!({ "id": id, "session": entry.session_name, "kind": entry.kind, "nextFireAtMs": entry.next_fire_at_ms }),
        );
        (200, "OK", json!({ "ok": true, "schedule": entry }))
    }

    pub fn toggle(&self, id: &str, events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let now_ms = monotonic_ms();
        let mut guard = match self.disk.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "SCHEDULE_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let Some(pos) = guard.schedules.iter().position(|s| s.id == id) else {
            return (404, "Not Found", json!({ "error": "SCHEDULE_NOT_FOUND", "id": id }));
        };
        let updated = {
            let entry = &mut guard.schedules[pos];
            entry.enabled = !entry.enabled;
            if entry.enabled && entry.kind == "interval" {
                let interval = entry.interval_ms.unwrap_or(1_000).max(50);
                entry.next_fire_at_ms = recompute_next_fire_ms(&SCHEDULE_POLICY, now_ms, interval, now_ms);
            }
            entry.clone()
        };
        if let Err(err) = atomic_write_json(&self.file_path, &*guard) {
            return (
                500,
                "Internal Server Error",
                json!({ "error": "SCHEDULE_PERSIST_FAILED", "message": err }),
            );
        }
        events.record("schedule.toggle", "schedules", json!({ "id": id, "enabled": updated.enabled }));
        (200, "OK", json!({ "ok": true, "schedule": updated }))
    }

    pub fn delete(&self, id: &str, events: &EventRingBuffer) -> (u16, &'static str, Value) {
        let mut guard = match self.disk.lock() {
            Ok(g) => g,
            Err(err) => {
                return (
                    500,
                    "Internal Server Error",
                    json!({ "error": "SCHEDULE_LOCK_POISONED", "message": err.to_string() }),
                );
            }
        };
        let before = guard.schedules.len();
        guard.schedules.retain(|s| s.id != id);
        if guard.schedules.len() == before {
            return (404, "Not Found", json!({ "error": "SCHEDULE_NOT_FOUND", "id": id }));
        }
        if let Err(err) = atomic_write_json(&self.file_path, &*guard) {
            return (
                500,
                "Internal Server Error",
                json!({ "error": "SCHEDULE_PERSIST_FAILED", "message": err }),
            );
        }
        events.record("schedule.deleted", "schedules", json!({ "id": id }));
        (200, "OK", json!({ "ok": true, "deletedId": id }))
    }

    pub fn tick_due(&self, tmux: &TmuxExecutor, events: &EventRingBuffer) {
        let now_ms = monotonic_ms();
        let mut due: Vec<(String, String, String, bool)> = Vec::new();
        {
            let Ok(mut guard) = self.disk.lock() else {
                return;
            };
            let mut mutated = false;
            for item in &mut guard.schedules {
                if item.enabled && now_ms >= item.next_fire_at_ms {
                    due.push((
                        item.id.clone(),
                        item.session_name.clone(),
                        item.text.clone(),
                        item.send_enter,
                    ));
                    item.last_fired_at_ms = Some(now_ms);
                    item.fire_count = item.fire_count.saturating_add(1);
                    if item.kind == "interval" {
                        let interval = item.interval_ms.unwrap_or(1_000).max(50);
                        item.next_fire_at_ms =
                            recompute_next_fire_ms(&SCHEDULE_POLICY, now_ms, interval, now_ms);
                    } else {
                        item.enabled = false;
                    }
                    mutated = true;
                }
            }
            if mutated {
                if let Err(err) = atomic_write_json(&self.file_path, &*guard) {
                    events.record("schedule.persist_error", "schedules", json!({ "error": err }));
                }
            }
        }
        for (id, session, text, send_enter) in due {
            let payload = if send_enter && !text.ends_with('\n') {
                format!("{text}\n")
            } else {
                text
            };
            match tmux.send_input(&session, &payload) {
                Ok(bytes) => {
                    events.record(
                        "schedule.fired",
                        "schedules",
                        json!({ "id": id, "session": session, "bytesSent": bytes }),
                    );
                }
                Err(err) => {
                    events.record(
                        "schedule.fire_failed",
                        "schedules",
                        json!({ "id": id, "session": session, "error": err.to_string() }),
                    );
                }
            }
        }
    }
}

pub fn spawn_schedule_runner(
    store: Arc<ScheduleStore>,
    tmux: TmuxExecutor,
    events: Arc<EventRingBuffer>,
    stop: Arc<AtomicBool>,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        while !stop.load(Ordering::Acquire) {
            store.tick_due(&tmux, &events);
            std::thread::sleep(Duration::from_millis(50));
        }
    })
}
