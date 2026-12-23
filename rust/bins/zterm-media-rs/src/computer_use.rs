//! Remote Computer Use IO shell: host policy persistence, human mouse/keyboard idle
//! tracking (`CGEventTap`), native approval popup, floating stop banner, non-intrusive
//! screenshot / AX tree observation, and lease-gated UI Automator + tagged CGEvent execution.

use crate::computer_use_policy::{
    decide_cu_admission, decide_cu_write_allowed, decide_human_is_active, decode_approval_outcome,
    CuAdmissionDecision, CuApprovalOutcome, CuOwnershipState, CuRequestedMode, UnattendedCuPolicy,
    DEFAULT_CU_LEASE_TTL_MS, DEFAULT_CU_PROMPT_TIMEOUT_SECS, DEFAULT_HUMAN_IDLE_THRESHOLD_SECS,
};
use crate::encoder_pool::{current_epoch_ms, AppState, OutboundWsTx};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::oneshot;
use zterm_protocol::RemoteWindowInputEvent;

fn default_true() -> bool {
    true
}
fn default_unattended_policy() -> String {
    "allow_silent".to_string()
}
fn default_idle_threshold() -> u64 {
    DEFAULT_HUMAN_IDLE_THRESHOLD_SECS
}
fn default_prompt_timeout() -> u32 {
    DEFAULT_CU_PROMPT_TIMEOUT_SECS
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputerUseConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_unattended_policy")]
    pub unattended_policy: String,
    #[serde(default = "default_idle_threshold")]
    pub human_idle_threshold_secs: u64,
    #[serde(default = "default_prompt_timeout")]
    pub prompt_timeout_secs: u32,
}

impl Default for ComputerUseConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            unattended_policy: default_unattended_policy(),
            human_idle_threshold_secs: DEFAULT_HUMAN_IDLE_THRESHOLD_SECS,
            prompt_timeout_secs: DEFAULT_CU_PROMPT_TIMEOUT_SECS,
        }
    }
}

fn parse_unattended_policy(raw: &str) -> UnattendedCuPolicy {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow_silent" | "silent" => UnattendedCuPolicy::AllowSilent,
        "allow_read_only" | "read_only" => UnattendedCuPolicy::AllowReadOnly,
        "require_prompt" | "prompt" => UnattendedCuPolicy::RequirePrompt,
        "deny" | "off" => UnattendedCuPolicy::Deny,
        _ => UnattendedCuPolicy::Deny,
    }
}

fn config_path() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("HOME").ok().filter(|s| !s.trim().is_empty()))?;
    Some(PathBuf::from(home).join(".zterm").join("computer-use.json"))
}

fn load_config() -> ComputerUseConfig {
    let Some(path) = config_path() else {
        return ComputerUseConfig::default();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return ComputerUseConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_config(cfg: &ComputerUseConfig) {
    let Some(path) = config_path() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(encoded) = serde_json::to_string_pretty(cfg) {
        let _ = std::fs::write(&path, encoded);
    }
}

#[derive(Clone)]
struct ActiveCuLease {
    lease_id: String,
    epoch: u64,
    owner_conn_id: u64,
    requester: String,
    reason: String,
    scope: String,
    mode: CuRequestedMode,
    granted_via: String,
    expires_at_ms: u64,
    owner_tx: OutboundWsTx,
}

struct CuInner {
    config: ComputerUseConfig,
    ownership: CuOwnershipState,
    epoch: u64,
    lease: Option<ActiveCuLease>,
    last_reason: String,
    last_remote_human_input_ms: u64,
    pending_approvals: HashMap<u64, oneshot::Sender<i32>>,
}

pub struct ComputerUseManager {
    inner: Mutex<CuInner>,
    next_req_id: AtomicU64,
    control_rev: Arc<AtomicU64>,
}

static GLOBAL_CU_MANAGER: OnceLock<Arc<ComputerUseManager>> = OnceLock::new();

extern "C" fn on_human_activity_cb(_epoch_ms: i64, _kind: u32) {
    if let Some(mgr) = GLOBAL_CU_MANAGER.get() {
        mgr.handle_physical_human_input();
    }
}

extern "C" fn on_approval_result_cb(req_id: u64, code: i32) {
    if let Some(mgr) = GLOBAL_CU_MANAGER.get() {
        mgr.resolve_approval(req_id, code);
    }
}

extern "C" fn on_banner_stop_cb() {
    if let Some(mgr) = GLOBAL_CU_MANAGER.get() {
        mgr.revoke_lease("banner_stop", CuOwnershipState::HumanReclaimed, true);
    }
}

fn state_label(s: CuOwnershipState) -> &'static str {
    match s {
        CuOwnershipState::HumanActive => "human_active",
        CuOwnershipState::TakeoverRequested => "takeover_requested",
        CuOwnershipState::AgentControlled => "agent_controlled",
        CuOwnershipState::AgentHandedOff => "agent_handed_off",
        CuOwnershipState::HumanReclaimed => "human_reclaimed",
    }
}

fn mode_label(m: CuRequestedMode) -> &'static str {
    match m {
        CuRequestedMode::ReadOnly => "read_only",
        CuRequestedMode::Control => "control",
    }
}

impl ComputerUseManager {
    pub fn new(control_rev: Arc<AtomicU64>) -> Arc<Self> {
        let cfg = load_config();
        let mgr = Arc::new(Self {
            inner: Mutex::new(CuInner {
                config: cfg,
                ownership: CuOwnershipState::HumanActive,
                epoch: 0,
                lease: None,
                last_reason: String::new(),
                last_remote_human_input_ms: 0,
                pending_approvals: HashMap::new(),
            }),
            next_req_id: AtomicU64::new(1),
            control_rev,
        });
        let _ = GLOBAL_CU_MANAGER.set(Arc::clone(&mgr));
        zterm_capture_vt::cu_start_human_activity_monitor(
            zterm_input::ZTERM_INJECTED_EVENT_TAG,
            Some(on_human_activity_cb),
        );
        mgr
    }

    pub fn record_remote_human_input(&self) {
        let now = current_epoch_ms();
        let should_reclaim = {
            let mut guard = self.inner.lock().unwrap();
            guard.last_remote_human_input_ms = now;
            guard.lease.as_ref().is_some_and(|l| l.mode == CuRequestedMode::Control)
        };
        if should_reclaim {
            self.revoke_lease("remote_human_input", CuOwnershipState::HumanReclaimed, true);
        }
    }

    fn handle_physical_human_input(&self) {
        let has_control_lease = {
            let guard = self.inner.lock().unwrap();
            guard.lease.as_ref().is_some_and(|l| l.mode == CuRequestedMode::Control)
                || guard.ownership == CuOwnershipState::TakeoverRequested
        };
        if has_control_lease {
            self.revoke_lease("physical_human_input", CuOwnershipState::HumanReclaimed, true);
        }
    }

    fn resolve_approval(&self, req_id: u64, code: i32) {
        let sender = {
            let mut guard = self.inner.lock().unwrap();
            guard.pending_approvals.remove(&req_id)
        };
        if let Some(tx) = sender {
            let _ = tx.send(code);
        }
    }

    pub fn revoke_lease(
        &self,
        reason: &str,
        next_state: CuOwnershipState,
        notify_owner: bool,
    ) -> u64 {
        let (new_epoch, evicted, pending_ids) = {
            let mut guard = self.inner.lock().unwrap();
            guard.epoch = guard.epoch.wrapping_add(1).max(1);
            let new_epoch = guard.epoch;
            let evicted = guard.lease.take();
            guard.ownership = next_state;
            guard.last_reason = reason.to_string();
            let pending_ids: Vec<u64> = guard.pending_approvals.drain().map(|(id, tx)| {
                let _ = tx.send(CuApprovalOutcome::Deny as i32);
                id
            }).collect();
            (new_epoch, evicted, pending_ids)
        };
        for id in pending_ids {
            zterm_capture_vt::cu_dismiss_approval(id);
        }
        zterm_capture_vt::cu_set_control_banner(false, "", None);
        self.control_rev.fetch_add(1, Ordering::Relaxed);
        if notify_owner {
            if let Some(lease) = evicted {
                let _ = lease.owner_tx.send(json!({
                    "type": "remote-cu-event",
                    "payload": {
                        "event": state_label(next_state),
                        "leaseId": lease.lease_id,
                        "epoch": new_epoch,
                        "reason": reason,
                    }
                }));
            }
        }
        new_epoch
    }

    pub fn force_hide_banner(&self) {
        zterm_capture_vt::cu_set_control_banner(false, "", None);
    }

    pub fn on_ws_disconnect(&self, conn_id: u64) {
        let owns = {
            let guard = self.inner.lock().unwrap();
            guard.lease.as_ref().is_some_and(|l| l.owner_conn_id == conn_id)
        };
        if owns {
            self.revoke_lease("client_disconnected", CuOwnershipState::HumanActive, false);
        }
    }

    pub fn reap_expired(&self) {
        let expired = {
            let now = current_epoch_ms();
            let guard = self.inner.lock().unwrap();
            guard.lease.as_ref().is_some_and(|l| now >= l.expires_at_ms)
        };
        if expired {
            self.revoke_lease("lease_expired", CuOwnershipState::HumanActive, true);
        }
    }

    pub async fn status_json(&self, state: &AppState) -> Value {
        let has_active_human_stream = !state.active_streams.lock().await.is_empty();
        let local_idle_secs = zterm_capture_vt::cu_human_idle_seconds();
        let now = current_epoch_ms();
        let guard = self.inner.lock().unwrap();
        let remote_idle_secs = if guard.last_remote_human_input_ms == 0 {
            u64::MAX
        } else {
            now.saturating_sub(guard.last_remote_human_input_ms) / 1000
        };
        let human_active = decide_human_is_active(
            local_idle_secs,
            remote_idle_secs,
            guard.config.human_idle_threshold_secs,
            has_active_human_stream,
        );
        let active_lease = guard.lease.as_ref().map(|l| {
            json!({
                "leaseId": l.lease_id,
                "epoch": l.epoch,
                "requester": l.requester,
                "reason": l.reason,
                "scope": l.scope,
                "mode": mode_label(l.mode),
                "grantedVia": l.granted_via,
                "expiresAtMs": l.expires_at_ms,
            })
        });
        json!({
            "enabled": guard.config.enabled,
            "unattendedPolicy": guard.config.unattended_policy,
            "humanIdleThresholdSecs": guard.config.human_idle_threshold_secs,
            "promptTimeoutSecs": guard.config.prompt_timeout_secs,
            "ownership": state_label(guard.ownership),
            "epoch": guard.epoch,
            "lastReason": guard.last_reason,
            "localIdleSecs": local_idle_secs,
            "remoteIdleSecs": if remote_idle_secs == u64::MAX { Value::Null } else { json!(remote_idle_secs) },
            "hasActiveHumanStream": has_active_human_stream,
            "humanActive": human_active,
            "activeLease": active_lease,
        })
    }

    pub async fn summary_json(&self, state: &AppState) -> Value {
        let s = self.status_json(state).await;
        json!({
            "enabled": s["enabled"],
            "unattendedPolicy": s["unattendedPolicy"],
            "humanIdleThresholdSecs": s["humanIdleThresholdSecs"],
            "ownership": s["ownership"],
            "humanActive": s["humanActive"],
            "localIdleSecs": s["localIdleSecs"],
            "epoch": s["epoch"],
            "activeLease": s["activeLease"],
        })
    }

    fn verify_write_lease(&self, lease_id: &str, epoch: u64) -> Result<(), (String, u64)> {
        let now = current_epoch_ms();
        let guard = self.inner.lock().unwrap();
        let is_agent_controlled = guard.ownership == CuOwnershipState::AgentControlled;
        let is_control_mode = guard.lease.as_ref().is_some_and(|l| l.mode == CuRequestedMode::Control);
        let lease_id_matches = guard.lease.as_ref().is_some_and(|l| l.lease_id == lease_id);
        let epoch_matches = guard.lease.as_ref().is_some_and(|l| l.epoch == epoch && guard.epoch == epoch);
        let not_expired = guard.lease.as_ref().is_some_and(|l| now < l.expires_at_ms);
        if decide_cu_write_allowed(
            is_agent_controlled,
            is_control_mode,
            lease_id_matches,
            epoch_matches,
            not_expired,
        ) {
            Ok(())
        } else {
            let reason = if guard.ownership == CuOwnershipState::HumanReclaimed {
                "human_reclaimed"
            } else if guard.lease.is_some() && !not_expired {
                "lease_expired"
            } else if !is_control_mode {
                "read_only_lease"
            } else {
                "invalid_lease"
            };
            Err((reason.to_string(), guard.epoch))
        }
    }

    fn grant_lease(
        &self,
        conn_id: u64,
        requester: String,
        reason: String,
        scope: String,
        mode: CuRequestedMode,
        granted_via: String,
        ttl_ms: u64,
        owner_tx: OutboundWsTx,
    ) -> Value {
        let lease = {
            let mut guard = self.inner.lock().unwrap();
            guard.epoch = guard.epoch.wrapping_add(1).max(1);
            let epoch = guard.epoch;
            let lease_id = format!("cu-{}-{}", epoch, current_epoch_ms());
            let expires_at_ms = current_epoch_ms().saturating_add(ttl_ms.clamp(10_000, 600_000));
            let lease = ActiveCuLease {
                lease_id,
                epoch,
                owner_conn_id: conn_id,
                requester,
                reason,
                scope,
                mode,
                granted_via,
                expires_at_ms,
                owner_tx,
            };
            guard.ownership = CuOwnershipState::AgentControlled;
            guard.last_reason = lease.granted_via.clone();
            guard.lease = Some(lease.clone());
            lease
        };
        if lease.mode == CuRequestedMode::Control {
            let banner = if lease.granted_via == "unattended_silent" {
                format!("ZTerm Agent 静默控制中 · {}（动键鼠立即停止）", lease.requester)
            } else {
                format!("ZTerm Agent 控制中 · {}", lease.requester)
            };
            zterm_capture_vt::cu_set_control_banner(true, &banner, Some(on_banner_stop_cb));
        }
        self.control_rev.fetch_add(1, Ordering::Relaxed);
        json!({
            "leaseId": lease.lease_id,
            "epoch": lease.epoch,
            "mode": mode_label(lease.mode),
            "grantedVia": lease.granted_via,
            "expiresAtMs": lease.expires_at_ms,
        })
    }

    pub async fn handle_ws_if_matching(
        &self,
        msg_type: &str,
        envelope: &Value,
        conn_id: u64,
        state: &Arc<AppState>,
        out_tx: &OutboundWsTx,
    ) -> bool {
        if !msg_type.starts_with("remote-cu-") {
            return false;
        }
        let payload = envelope.get("payload").unwrap_or(envelope);
        let request_id = payload
            .get("requestId")
            .or_else(|| envelope.get("requestId"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        match msg_type {
            "remote-cu-status-request" => {
                let status = self.status_json(state).await;
                let _ = out_tx.send(json!({
                    "type": "remote-cu-status-response",
                    "requestId": request_id,
                    "payload": { "ok": true, "requestId": request_id, "status": status },
                }));
            }
            "remote-cu-config-set" => {
                let cfg = {
                    let mut guard = self.inner.lock().unwrap();
                    if let Some(v) = payload.get("enabled").and_then(Value::as_bool) {
                        guard.config.enabled = v;
                    }
                    if let Some(v) = payload.get("unattendedPolicy").and_then(Value::as_str) {
                        let norm = match parse_unattended_policy(v) {
                            UnattendedCuPolicy::AllowSilent => "allow_silent",
                            UnattendedCuPolicy::AllowReadOnly => "allow_read_only",
                            UnattendedCuPolicy::RequirePrompt => "require_prompt",
                            UnattendedCuPolicy::Deny => "deny",
                        };
                        guard.config.unattended_policy = norm.to_string();
                    }
                    if let Some(v) = payload.get("humanIdleThresholdSecs").and_then(Value::as_u64) {
                        guard.config.human_idle_threshold_secs = v.clamp(60, 86_400);
                    }
                    if let Some(v) = payload.get("promptTimeoutSecs").and_then(Value::as_u64) {
                        guard.config.prompt_timeout_secs = (v as u32).clamp(10, 300);
                    }
                    let snap = guard.config.clone();
                    save_config(&snap);
                    snap
                };
                self.control_rev.fetch_add(1, Ordering::Relaxed);
                let _ = out_tx.send(json!({
                    "type": "remote-cu-config-result",
                    "requestId": request_id,
                    "payload": { "ok": true, "requestId": request_id, "config": cfg },
                }));
            }
            "remote-cu-claim-request" => {
                let requester = payload.get("requester").and_then(Value::as_str).unwrap_or("ZTerm CLI").to_string();
                let reason = payload.get("reason").and_then(Value::as_str).unwrap_or("远程桌面协助操作").to_string();
                let scope = payload.get("scope").and_then(Value::as_str).unwrap_or("macOS Desktop").to_string();
                let ttl_ms = payload.get("ttlMs").and_then(Value::as_u64).unwrap_or(DEFAULT_CU_LEASE_TTL_MS);
                let req_mode = match payload.get("mode").and_then(Value::as_str).unwrap_or("control") {
                    "read_only" | "read-only" | "observe" => CuRequestedMode::ReadOnly,
                    _ => CuRequestedMode::Control,
                };
                let has_active_human_stream = !state.active_streams.lock().await.is_empty();
                let local_idle_secs = zterm_capture_vt::cu_human_idle_seconds();
                let now = current_epoch_ms();
                let (enabled, unattended, threshold, prompt_timeout, remote_idle_secs) = {
                    let guard = self.inner.lock().unwrap();
                    let r_idle = if guard.last_remote_human_input_ms == 0 {
                        u64::MAX
                    } else {
                        now.saturating_sub(guard.last_remote_human_input_ms) / 1000
                    };
                    (
                        guard.config.enabled,
                        parse_unattended_policy(&guard.config.unattended_policy),
                        guard.config.human_idle_threshold_secs,
                        guard.config.prompt_timeout_secs,
                        r_idle,
                    )
                };
                let human_active = decide_human_is_active(local_idle_secs, remote_idle_secs, threshold, has_active_human_stream);
                let decision = decide_cu_admission(enabled, req_mode, human_active, unattended);
                match decision {
                    CuAdmissionDecision::Deny => {
                        let _ = out_tx.send(json!({
                            "type": "remote-cu-claim-result",
                            "requestId": request_id,
                            "payload": {
                                "ok": false,
                                "requestId": request_id,
                                "error": "denied_by_policy",
                                "humanActive": human_active,
                                "localIdleSecs": local_idle_secs,
                                "thresholdSecs": threshold,
                            }
                        }));
                    }
                    CuAdmissionDecision::AllowReadOnly => {
                        let lease = self.grant_lease(
                            conn_id, requester, reason, scope, CuRequestedMode::ReadOnly,
                            if req_mode == CuRequestedMode::ReadOnly { "read_only_free" } else { "unattended_read_only" }.to_string(),
                            ttl_ms, out_tx.clone(),
                        );
                        let _ = out_tx.send(json!({
                            "type": "remote-cu-claim-result",
                            "requestId": request_id,
                            "payload": { "ok": true, "requestId": request_id, "lease": lease, "humanActive": human_active, "localIdleSecs": local_idle_secs },
                        }));
                    }
                    CuAdmissionDecision::AllowSilent => {
                        let lease = self.grant_lease(
                            conn_id, requester, reason, scope, CuRequestedMode::Control,
                            "unattended_silent".to_string(), ttl_ms, out_tx.clone(),
                        );
                        let _ = out_tx.send(json!({
                            "type": "remote-cu-claim-result",
                            "requestId": request_id,
                            "payload": { "ok": true, "requestId": request_id, "lease": lease, "humanActive": human_active, "localIdleSecs": local_idle_secs },
                        }));
                    }
                    CuAdmissionDecision::PromptUser => {
                        let req_id = self.next_req_id.fetch_add(1, Ordering::Relaxed);
                        let (tx, rx) = oneshot::channel::<i32>();
                        {
                            let mut guard = self.inner.lock().unwrap();
                            guard.ownership = CuOwnershipState::TakeoverRequested;
                            guard.pending_approvals.insert(req_id, tx);
                        }
                        self.control_rev.fetch_add(1, Ordering::Relaxed);
                        zterm_capture_vt::cu_prompt_approval(
                            req_id, &requester, &reason, &scope, prompt_timeout, Some(on_approval_result_cb),
                        );
                        let wait = tokio::time::timeout(
                            std::time::Duration::from_secs((prompt_timeout as u64).saturating_add(5)),
                            rx,
                        ).await;
                        let code = match wait {
                            Ok(Ok(c)) => c,
                            _ => {
                                zterm_capture_vt::cu_dismiss_approval(req_id);
                                self.inner.lock().unwrap().pending_approvals.remove(&req_id);
                                CuApprovalOutcome::Timeout as i32
                            }
                        };
                        match decode_approval_outcome(code) {
                            CuApprovalOutcome::AllowControl => {
                                let lease = self.grant_lease(
                                    conn_id, requester, reason, scope, CuRequestedMode::Control,
                                    "user_approved".to_string(), ttl_ms, out_tx.clone(),
                                );
                                let _ = out_tx.send(json!({
                                    "type": "remote-cu-claim-result",
                                    "requestId": request_id,
                                    "payload": { "ok": true, "requestId": request_id, "lease": lease, "humanActive": human_active, "localIdleSecs": local_idle_secs },
                                }));
                            }
                            CuApprovalOutcome::AllowReadOnly => {
                                let lease = self.grant_lease(
                                    conn_id, requester, reason, scope, CuRequestedMode::ReadOnly,
                                    "user_approved_read_only".to_string(), ttl_ms, out_tx.clone(),
                                );
                                let _ = out_tx.send(json!({
                                    "type": "remote-cu-claim-result",
                                    "requestId": request_id,
                                    "payload": { "ok": true, "requestId": request_id, "lease": lease, "humanActive": human_active, "localIdleSecs": local_idle_secs },
                                }));
                            }
                            CuApprovalOutcome::Timeout => {
                                self.revoke_lease("approval_timeout", CuOwnershipState::HumanActive, false);
                                let _ = out_tx.send(json!({
                                    "type": "remote-cu-claim-result",
                                    "requestId": request_id,
                                    "payload": { "ok": false, "requestId": request_id, "error": "approval_timeout", "humanActive": human_active, "localIdleSecs": local_idle_secs },
                                }));
                            }
                            CuApprovalOutcome::Deny => {
                                self.revoke_lease("user_denied", CuOwnershipState::HumanActive, false);
                                let _ = out_tx.send(json!({
                                    "type": "remote-cu-claim-result",
                                    "requestId": request_id,
                                    "payload": { "ok": false, "requestId": request_id, "error": "user_denied", "humanActive": human_active, "localIdleSecs": local_idle_secs },
                                }));
                            }
                        }
                    }
                }
            }
            "remote-cu-heartbeat" => {
                let lease_id = payload.get("leaseId").and_then(Value::as_str).unwrap_or("");
                let epoch = payload.get("epoch").and_then(Value::as_u64).unwrap_or(0);
                let ttl_ms = payload.get("ttlMs").and_then(Value::as_u64).unwrap_or(DEFAULT_CU_LEASE_TTL_MS);
                let ok = {
                    let mut guard = self.inner.lock().unwrap();
                    let cur_epoch = guard.epoch;
                    if let Some(ref mut lease) = guard.lease {
                        if lease.lease_id == lease_id && lease.epoch == epoch && cur_epoch == epoch {
                            lease.expires_at_ms = current_epoch_ms().saturating_add(ttl_ms.clamp(10_000, 600_000));
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                };
                let _ = out_tx.send(json!({
                    "type": "remote-cu-heartbeat-ack",
                    "requestId": request_id,
                    "payload": { "ok": ok, "requestId": request_id },
                }));
            }
            "remote-cu-handoff-request" => {
                let reason = payload.get("reason").and_then(Value::as_str).unwrap_or("等待人类操作");
                let epoch = self.revoke_lease(reason, CuOwnershipState::AgentHandedOff, true);
                let _ = out_tx.send(json!({
                    "type": "remote-cu-handoff-result",
                    "requestId": request_id,
                    "payload": { "ok": true, "requestId": request_id, "epoch": epoch, "ownership": "agent_handed_off" },
                }));
            }
            "remote-cu-release-request" => {
                let epoch = self.revoke_lease("agent_released", CuOwnershipState::HumanActive, false);
                let _ = out_tx.send(json!({
                    "type": "remote-cu-release-result",
                    "requestId": request_id,
                    "payload": { "ok": true, "requestId": request_id, "epoch": epoch, "ownership": "human_active" },
                }));
            }
            "remote-cu-abort-request" => {
                let reason = payload.get("reason").and_then(Value::as_str).unwrap_or("remote_stop");
                let epoch = self.revoke_lease(reason, CuOwnershipState::HumanReclaimed, true);
                let _ = out_tx.send(json!({
                    "type": "remote-cu-abort-result",
                    "requestId": request_id,
                    "payload": { "ok": true, "requestId": request_id, "epoch": epoch, "ownership": "human_reclaimed" },
                }));
            }
            "remote-cu-screenshot-request" => {
                let display_id = payload.get("displayId").and_then(Value::as_u64).unwrap_or(0) as u32;
                let window_id = payload.get("windowId").and_then(Value::as_u64).unwrap_or(0) as u32;
                let pid = payload.get("pid").and_then(Value::as_i64).map(|v| v as i32);
                let max_edge = payload.get("maxEdge").and_then(Value::as_u64).unwrap_or(1280) as u32;
                let quality = payload.get("quality").and_then(Value::as_u64).unwrap_or(80) as u32;
                let format = payload.get("format").and_then(Value::as_str).unwrap_or("jpeg").to_string();
                let with_tree = payload.get("withTree").and_then(Value::as_bool).unwrap_or(false);
                let max_depth = payload.get("maxDepth").and_then(Value::as_u64).unwrap_or(6) as usize;
                let max_nodes = payload.get("maxNodes").and_then(Value::as_u64).unwrap_or(250) as usize;

                let shot_res = tokio::task::spawn_blocking(move || {
                    zterm_capture_vt::cu_capture_screenshot_json(display_id, window_id, max_edge, quality, &format)
                }).await;
                let mut resp = match shot_res {
                    Ok(Ok(raw)) => serde_json::from_str::<Value>(&raw).unwrap_or_else(|_| json!({ "ok": false, "error": "invalid_screenshot_json" })),
                    Ok(Err(e)) => json!({ "ok": false, "error": e }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                };
                if with_tree && resp.get("ok").and_then(Value::as_bool) == Some(true) {
                    let wid_opt = (window_id > 0).then_some(window_id);
                    let tree_res = tokio::task::spawn_blocking(move || {
                        zterm_input::snapshot_ui_tree(pid, wid_opt, max_depth, max_nodes)
                    }).await;
                    if let Ok(Ok(snap)) = tree_res {
                        resp["uiTree"] = ui_tree_to_json(&snap);
                    }
                }
                resp["requestId"] = json!(request_id);
                let _ = out_tx.send(json!({
                    "type": "remote-cu-screenshot-response",
                    "requestId": request_id,
                    "payload": resp,
                }));
            }
            "remote-cu-tree-request" => {
                let pid = payload.get("pid").and_then(Value::as_i64).map(|v| v as i32);
                let window_id = payload.get("windowId").and_then(Value::as_u64).filter(|&v| v > 0).map(|v| v as u32);
                let max_depth = payload.get("maxDepth").and_then(Value::as_u64).unwrap_or(6) as usize;
                let max_nodes = payload.get("maxNodes").and_then(Value::as_u64).unwrap_or(250) as usize;
                let tree_res = tokio::task::spawn_blocking(move || {
                    zterm_input::snapshot_ui_tree(pid, window_id, max_depth, max_nodes)
                }).await;
                let out = match tree_res {
                    Ok(Ok(snap)) => json!({ "ok": true, "requestId": request_id, "uiTree": ui_tree_to_json(&snap) }),
                    Ok(Err(e)) => json!({ "ok": false, "requestId": request_id, "error": e }),
                    Err(e) => json!({ "ok": false, "requestId": request_id, "error": e.to_string() }),
                };
                let _ = out_tx.send(json!({
                    "type": "remote-cu-tree-response",
                    "requestId": request_id,
                    "payload": out,
                }));
            }
            "remote-cu-act-request" => {
                let lease_id = payload.get("leaseId").and_then(Value::as_str).unwrap_or("");
                let epoch = payload.get("epoch").and_then(Value::as_u64).unwrap_or(0);
                let steps: Vec<Value> = if let Some(arr) = payload.get("actions").and_then(Value::as_array) {
                    arr.clone()
                } else if let Some(single) = payload.get("action") {
                    vec![single.clone()]
                } else {
                    vec![payload.clone()]
                };
                let mut results = Vec::new();
                let mut failed_error: Option<String> = None;
                let mut current_epoch = epoch;
                for step in steps {
                    if let Err((reason, cur_ep)) = self.verify_write_lease(lease_id, epoch) {
                        failed_error = Some(reason);
                        current_epoch = cur_ep;
                        break;
                    }
                    let step_res = execute_cu_step(step).await;
                    let step_ok = step_res.get("ok").and_then(Value::as_bool).unwrap_or(false);
                    results.push(step_res.clone());
                    if !step_ok {
                        failed_error = step_res.get("error").and_then(Value::as_str).map(str::to_string);
                        break;
                    }
                }
                let ok = failed_error.is_none();
                let _ = out_tx.send(json!({
                    "type": "remote-cu-act-response",
                    "requestId": request_id,
                    "payload": {
                        "ok": ok,
                        "requestId": request_id,
                        "epoch": current_epoch,
                        "results": results,
                        "error": failed_error,
                    },
                }));
            }
            _ => {
                let _ = out_tx.send(json!({
                    "type": "remote-window-error",
                    "requestId": request_id,
                    "payload": { "code": "unknown_cu_command", "message": msg_type, "requestId": request_id },
                }));
            }
        }
        true
    }
}

fn ui_tree_to_json(snap: &zterm_input::UiTreeSnapshot) -> Value {
    json!({
        "snapshotRev": snap.snapshot_rev,
        "pid": snap.pid,
        "windowId": snap.window_id,
        "ownerName": snap.owner_name,
        "windowTitle": snap.window_title,
        "windowBounds": snap.window_bounds,
        "truncated": snap.truncated,
        "nodes": snap.nodes.iter().map(|n| json!({
            "ref": n.r#ref,
            "role": n.role,
            "subrole": n.subrole,
            "title": n.title,
            "description": n.description,
            "value": n.value,
            "enabled": n.enabled,
            "focused": n.focused,
            "actions": n.actions,
            "bounds": n.bounds,
        })).collect::<Vec<_>>(),
    })
}

fn map_screen_coords(step: &Value) -> (f64, f64) {
    let raw_x = step.get("x").and_then(Value::as_f64).unwrap_or(0.0);
    let raw_y = step.get("y").and_then(Value::as_f64).unwrap_or(0.0);
    let space = step.get("space").and_then(Value::as_str).unwrap_or("screen");
    let lx = step.get("logicalX").and_then(Value::as_f64).unwrap_or(0.0);
    let ly = step.get("logicalY").and_then(Value::as_f64).unwrap_or(0.0);
    let lw = step.get("logicalWidth").and_then(Value::as_f64).unwrap_or(0.0);
    let lh = step.get("logicalHeight").and_then(Value::as_f64).unwrap_or(0.0);
    match space {
        "normalized" if lw > 0.0 && lh > 0.0 => (lx + raw_x * lw, ly + raw_y * lh),
        "image" => {
            let iw = step.get("imageWidth").and_then(Value::as_f64).unwrap_or(0.0);
            let ih = step.get("imageHeight").and_then(Value::as_f64).unwrap_or(0.0);
            if iw > 0.0 && ih > 0.0 && lw > 0.0 && lh > 0.0 {
                (lx + (raw_x / iw) * lw, ly + (raw_y / ih) * lh)
            } else {
                (raw_x, raw_y)
            }
        }
        _ => (raw_x, raw_y),
    }
}

async fn execute_cu_step(step: Value) -> Value {
    let kind = step.get("kind").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    match kind.as_str() {
        "press" | "confirm" | "show-menu" | "show_menu" | "raise" | "focus" | "set-value" | "set_value" => {
            let snapshot_rev = step.get("snapshotRev").and_then(Value::as_u64).unwrap_or(0);
            let ref_id = step.get("ref").and_then(Value::as_str).unwrap_or("").to_string();
            let value = step.get("value").and_then(Value::as_str).map(str::to_string);
            let k = kind.clone();
            match tokio::task::spawn_blocking(move || {
                zterm_input::perform_ax_action(snapshot_rev, &ref_id, &k, value.as_deref())
            }).await {
                Ok(Ok(r)) => json!({
                    "ok": r.ok,
                    "kind": kind,
                    "appliedAction": r.applied_action,
                    "fallbackUsed": r.fallback_used,
                    "bounds": r.bounds,
                    "error": r.error,
                }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "click" | "double-click" | "right-click" => {
            let (sx, sy) = map_screen_coords(&step);
            let button = if kind == "right-click" {
                "right"
            } else {
                step.get("button").and_then(Value::as_str).unwrap_or("left")
            }.to_string();
            let click_count = if kind == "double-click" {
                2
            } else {
                step.get("clickCount").and_then(Value::as_u64).unwrap_or(1) as u8
            };
            let ev = RemoteWindowInputEvent::Click {
                pointer_id: 1,
                button,
                x: sx,
                y: sy,
                normalized_x: 0.5,
                normalized_y: 0.5,
                click_count: Some(click_count),
                move_cursor: Some(true),
            };
            match tokio::task::spawn_blocking(move || zterm_input::inject_direct_cu_input(&ev, Some(sx), Some(sy))).await {
                Ok(Ok(())) => json!({ "ok": true, "kind": kind, "x": sx, "y": sy }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "move" => {
            let (sx, sy) = map_screen_coords(&step);
            let ev = RemoteWindowInputEvent::Pointer {
                phase: "move".to_string(),
                pointer_id: 1,
                button: "none".to_string(),
                buttons: 0,
                x: sx,
                y: sy,
                normalized_x: 0.5,
                normalized_y: 0.5,
                shift_key: None, alt_key: None, ctrl_key: None, meta_key: None,
            };
            match tokio::task::spawn_blocking(move || zterm_input::inject_direct_cu_input(&ev, Some(sx), Some(sy))).await {
                Ok(Ok(())) => json!({ "ok": true, "kind": kind, "x": sx, "y": sy }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "drag" => {
            let from = step.get("from").unwrap_or(&step);
            let to = step.get("to").unwrap_or(&step);
            let (fx, fy) = map_screen_coords(from);
            let (tx, ty) = map_screen_coords(to);
            match tokio::task::spawn_blocking(move || -> Result<(), String> {
                let down = RemoteWindowInputEvent::Pointer {
                    phase: "down".to_string(), pointer_id: 1, button: "left".to_string(), buttons: 1,
                    x: fx, y: fy, normalized_x: 0.5, normalized_y: 0.5,
                    shift_key: None, alt_key: None, ctrl_key: None, meta_key: None,
                };
                zterm_input::inject_direct_cu_input(&down, Some(fx), Some(fy))?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                let mv = RemoteWindowInputEvent::Pointer {
                    phase: "move".to_string(), pointer_id: 1, button: "left".to_string(), buttons: 1,
                    x: tx, y: ty, normalized_x: 0.5, normalized_y: 0.5,
                    shift_key: None, alt_key: None, ctrl_key: None, meta_key: None,
                };
                zterm_input::inject_direct_cu_input(&mv, Some(tx), Some(ty))?;
                std::thread::sleep(std::time::Duration::from_millis(30));
                let up = RemoteWindowInputEvent::Pointer {
                    phase: "up".to_string(), pointer_id: 1, button: "left".to_string(), buttons: 0,
                    x: tx, y: ty, normalized_x: 0.5, normalized_y: 0.5,
                    shift_key: None, alt_key: None, ctrl_key: None, meta_key: None,
                };
                zterm_input::inject_direct_cu_input(&up, Some(tx), Some(ty))
            }).await {
                Ok(Ok(())) => json!({ "ok": true, "kind": kind, "from": [fx, fy], "to": [tx, ty] }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "scroll" => {
            let (sx, sy) = map_screen_coords(&step);
            let dx = step.get("deltaX").and_then(Value::as_f64).unwrap_or(0.0);
            let dy = step.get("deltaY").and_then(Value::as_f64).unwrap_or(0.0);
            let ev = RemoteWindowInputEvent::Scroll {
                phase: None,
                gesture_id: None,
                unit: step.get("unit").and_then(Value::as_str).unwrap_or("line").to_string(),
                delta_x: dx,
                delta_y: dy,
                x: sx,
                y: sy,
                normalized_x: 0.5,
                normalized_y: 0.5,
                move_cursor: Some(true),
            };
            match tokio::task::spawn_blocking(move || zterm_input::inject_direct_cu_input(&ev, Some(sx), Some(sy))).await {
                Ok(Ok(())) => json!({ "ok": true, "kind": kind }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "type" => {
            let text = step.get("text").and_then(Value::as_str).unwrap_or("").to_string();
            let ev = RemoteWindowInputEvent::Key {
                phase: "down".to_string(),
                key: text.clone(),
                code: String::new(),
                text: Some(text),
                repeat: Some(false),
                hardware_keycode: None,
                shift_key: Some(false), alt_key: Some(false), ctrl_key: Some(false), meta_key: Some(false),
            };
            match tokio::task::spawn_blocking(move || zterm_input::inject_direct_cu_input(&ev, None, None)).await {
                Ok(Ok(())) => json!({ "ok": true, "kind": kind }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "key" | "hotkey" => {
            let code = step.get("code").and_then(Value::as_str).unwrap_or("").to_string();
            let key = step.get("key").and_then(Value::as_str).unwrap_or(&code).to_string();
            let shift_key = step.get("shift").and_then(Value::as_bool);
            let alt_key = step.get("alt").and_then(Value::as_bool);
            let ctrl_key = step.get("ctrl").and_then(Value::as_bool);
            let meta_key = step.get("meta").and_then(Value::as_bool);
            match tokio::task::spawn_blocking(move || -> Result<(), String> {
                let down = RemoteWindowInputEvent::Key {
                    phase: "down".to_string(), key: key.clone(), code: code.clone(), text: None,
                    repeat: Some(false), hardware_keycode: None, shift_key, alt_key, ctrl_key, meta_key,
                };
                zterm_input::inject_direct_cu_input(&down, None, None)?;
                let up = RemoteWindowInputEvent::Key {
                    phase: "up".to_string(), key, code, text: None,
                    repeat: Some(false), hardware_keycode: None, shift_key, alt_key, ctrl_key, meta_key,
                };
                zterm_input::inject_direct_cu_input(&up, None, None)
            }).await {
                Ok(Ok(())) => json!({ "ok": true, "kind": kind }),
                Ok(Err(e)) => json!({ "ok": false, "kind": kind, "error": e }),
                Err(e) => json!({ "ok": false, "kind": kind, "error": e.to_string() }),
            }
        }
        "sleep" => {
            let ms = step.get("ms").and_then(Value::as_u64).unwrap_or(100).min(10_000);
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            json!({ "ok": true, "kind": kind, "ms": ms })
        }
        other => json!({ "ok": false, "kind": other, "error": format!("unsupported_cu_action:{other}") }),
    }
}
