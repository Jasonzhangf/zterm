//! Locked, configurable network policy profile with SHA-256 verification and
//! non-negotiable `59658b28` (PR #649) low-latency floor invariants.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
#[cfg(not(target_arch = "wasm32"))]
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use thiserror::Error;

pub const BASELINE_LOCK_JSON: &str = include_str!("../policy-baseline.lock.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct IcePolicyConfig {
    pub public_p2p_delay_ms: u64,
    pub tailscale_delay_ms: u64,
    pub relay_delay_ms: u64,
    pub other_lan_delay_ms: u64,
    pub same_subnet_lan_priority: u64,
    pub other_lan_priority: u64,
    pub public_p2p_priority: u64,
    pub tailscale_host_priority: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PacerPolicyConfig {
    pub relay_burst_bytes: u32,
    pub wan_direct_burst_bytes: u32,
    pub lan_direct_burst_bytes: u32,
    pub relay_floor_bps: u64,
    pub wan_direct_floor_bps: u64,
    pub lan_direct_floor_bps: u64,
    pub relay_cap_bps: u64,
    pub wan_direct_cap_bps: u64,
    pub lan_direct_cap_bps: u64,
    pub relay_multiplier_pct: u32,
    pub wan_direct_multiplier_pct: u32,
    pub lan_direct_multiplier_pct: u32,
    pub relay_max_sleep_ms: u64,
    pub wan_direct_max_sleep_ms: u64,
    pub lan_direct_max_sleep_ms: u64,
    pub min_sleep_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuePolicyConfig {
    pub max_queued_frames: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct VtRatePolicyConfig {
    pub window_divisor_lan: u64,
    pub window_divisor_wan: u64,
    pub min_floor_lan_standard: u64,
    pub min_floor_lan_atlas: u64,
    pub min_floor_wan_standard: u64,
    pub min_floor_wan_atlas: u64,
    pub atlas_multiplier_pct: u64,
    pub atlas_cap_bytes: u64,
    pub compact_idr_max_bps: u32,
    pub compact_idr_window_ms: u32,
    pub compact_idr_min_bytes: u32,
    pub compact_idr_max_bytes: u32,
    pub compact_idr_multiplier_pct: u32,
    pub compact_idr_max_qp: u32,
}

impl VtRatePolicyConfig {
    /// Converts `window_divisor_*` to integer milliseconds (e.g. `4 -> 250ms`).
    pub fn window_ms(self, is_lan_direct: bool) -> u32 {
        let divisor = if is_lan_direct {
            self.window_divisor_lan
        } else {
            self.window_divisor_wan
        }
        .max(1);
        (1000 / divisor).max(1) as u32
    }

    /// Computes compact recovery IDR parameters from the locked/active profile.
    pub fn compute_compact_idr_plan(self, requested_bps: u32) -> CompactIdrPlan {
        let avg_bps = requested_bps.min(self.compact_idr_max_bps);
        let raw_bytes = (avg_bps as u64)
            .saturating_mul(self.compact_idr_multiplier_pct as u64)
            / 100
            / 8
            * (self.compact_idr_window_ms as u64)
            / 1000;
        let window_bytes = raw_bytes
            .clamp(self.compact_idr_min_bytes as u64, self.compact_idr_max_bytes as u64)
            as u32;
        CompactIdrPlan {
            avg_bps,
            window_bytes,
            window_ms: self.compact_idr_window_ms,
            max_qp: self.compact_idr_max_qp.min(51),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompactIdrPlan {
    pub avg_bps: u32,
    pub window_bytes: u32,
    pub window_ms: u32,
    pub max_qp: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProbePolicyConfig {
    pub wan_clean_ticks_required: u8,
    pub wan_step_num: u64,
    pub wan_step_add_bps: u64,
    pub wan_max_jitter_ms: u32,
    pub relay_clean_ticks_required: u8,
    pub relay_step_num: u64,
    pub relay_step_add_bps: u64,
    pub relay_max_jitter_ms: u32,
    pub lan_clean_ticks_required: u8,
    pub lan_step_num: u64,
    pub lan_step_add_bps: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartupPolicyConfig {
    pub wan_default_bps: u32,
    pub wan_default_fps: u32,
    pub wan_smooth_bps: u32,
    pub relay_default_bps: u32,
    pub relay_default_fps: u32,
    pub relay_smooth_bps: u32,
    pub relay_smooth_fps: u32,
    pub lan_default_bps: u32,
    pub lan_game_bps: u32,
    pub lan_default_fps: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkPolicyPayload {
    pub ice: IcePolicyConfig,
    pub pacer: PacerPolicyConfig,
    pub queue: QueuePolicyConfig,
    pub vt_rate: VtRatePolicyConfig,
    pub probe: ProbePolicyConfig,
    pub startup: StartupPolicyConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkPolicyLockFile {
    pub schema_version: u32,
    pub policy_version: String,
    pub baseline_commit: String,
    pub locked: bool,
    pub lock_sha256: String,
    pub profile: NetworkPolicyPayload,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NetworkPolicyOverrideFile {
    pub override_reason: String,
    pub scenario_scope: Vec<String>,
    #[serde(default)]
    pub allow_floor_override: bool,
    pub profile: NetworkPolicyPayload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PolicyLockStatus {
    LockedVerified,
    OverrideActive,
    OverrideRejectedFallbackToLocked,
}

impl PolicyLockStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::LockedVerified => "LOCKED_VERIFIED",
            Self::OverrideActive => "OVERRIDE_ACTIVE",
            Self::OverrideRejectedFallbackToLocked => "OVERRIDE_REJECTED_FALLBACK_TO_LOCKED",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveNetworkPolicy {
    pub schema_version: u32,
    pub policy_version: String,
    pub baseline_commit: String,
    pub lock_status: PolicyLockStatus,
    pub baseline_sha256: String,
    pub active_sha256: String,
    pub override_reason: Option<String>,
    pub scenario_scope: Vec<String>,
    pub rejected_reason: Option<String>,
    pub profile: NetworkPolicyPayload,
}

impl ActiveNetworkPolicy {
    pub fn short_sha256(&self) -> &str {
        let len = self.active_sha256.len().min(12);
        &self.active_sha256[..len]
    }
}

#[derive(Debug, Error)]
pub enum NetworkPolicyError {
    #[error("failed to parse policy JSON: {0}")]
    Parse(#[from] serde_json::Error),
    #[error("baseline policy must have locked=true")]
    NotLocked,
    #[error("baseline lock SHA-256 mismatch: expected {expected}, computed {computed}")]
    Sha256Mismatch { expected: String, computed: String },
    #[error("floor invariant violation(s): {0:?}")]
    FloorViolation(Vec<String>),
}

/// Computes the deterministic lowercase hex SHA-256 of the canonical JSON serialization.
pub fn compute_payload_sha256(profile: &NetworkPolicyPayload) -> String {
    let bytes = serde_json::to_vec(profile).expect("NetworkPolicyPayload serialization is infallible");
    let digest = Sha256::digest(&bytes);
    hex::encode(digest)
}

/// Enforces all 5 non-negotiable `59658b28` (PR #649) low-latency baseline invariants.
pub fn validate_floor_invariants(profile: &NetworkPolicyPayload) -> Result<(), Vec<String>> {
    let mut violations = Vec::new();
    if profile.queue.max_queued_frames < 16 {
        violations.push(format!(
            "queue.max_queued_frames={} < 16",
            profile.queue.max_queued_frames
        ));
    }
    if profile.vt_rate.window_divisor_wan < 4 {
        violations.push(format!(
            "vt_rate.window_divisor_wan={} < 4 (window must be <= 250ms)",
            profile.vt_rate.window_divisor_wan
        ));
    }
    if profile.vt_rate.min_floor_wan_atlas > 64_000 {
        violations.push(format!(
            "vt_rate.min_floor_wan_atlas={} > 64000",
            profile.vt_rate.min_floor_wan_atlas
        ));
    }
    if profile.vt_rate.compact_idr_window_ms > 250 {
        violations.push(format!(
            "vt_rate.compact_idr_window_ms={} > 250",
            profile.vt_rate.compact_idr_window_ms
        ));
    }
    if profile.vt_rate.compact_idr_max_bytes > 90_000 {
        violations.push(format!(
            "vt_rate.compact_idr_max_bytes={} > 90000",
            profile.vt_rate.compact_idr_max_bytes
        ));
    }
    if profile.pacer.relay_floor_bps > 900_000 {
        violations.push(format!(
            "pacer.relay_floor_bps={} > 900000",
            profile.pacer.relay_floor_bps
        ));
    }
    if profile.pacer.min_sleep_ms < 2 {
        violations.push(format!(
            "pacer.min_sleep_ms={} < 2",
            profile.pacer.min_sleep_ms
        ));
    }
    if profile.probe.wan_clean_ticks_required > 12 {
        violations.push(format!(
            "probe.wan_clean_ticks_required={} > 12",
            profile.probe.wan_clean_ticks_required
        ));
    }
    if profile.ice.public_p2p_delay_ms != 0 {
        violations.push(format!(
            "ice.public_p2p_delay_ms={} != 0",
            profile.ice.public_p2p_delay_ms
        ));
    }
    if profile.ice.tailscale_delay_ms > 1200 {
        violations.push(format!(
            "ice.tailscale_delay_ms={} > 1200",
            profile.ice.tailscale_delay_ms
        ));
    }
    if profile.ice.tailscale_delay_ms >= profile.ice.relay_delay_ms {
        violations.push(format!(
            "ice.tailscale_delay_ms={} >= relay_delay_ms={}",
            profile.ice.tailscale_delay_ms, profile.ice.relay_delay_ms
        ));
    }
    if profile.ice.public_p2p_priority <= profile.ice.tailscale_host_priority {
        violations.push(format!(
            "ice.public_p2p_priority={} <= tailscale_host_priority={}",
            profile.ice.public_p2p_priority, profile.ice.tailscale_host_priority
        ));
    }
    if violations.is_empty() {
        Ok(())
    } else {
        Err(violations)
    }
}

pub fn load_locked_baseline() -> Result<ActiveNetworkPolicy, NetworkPolicyError> {
    let lock_file: NetworkPolicyLockFile = serde_json::from_str(BASELINE_LOCK_JSON)?;
    if !lock_file.locked {
        return Err(NetworkPolicyError::NotLocked);
    }
    let computed = compute_payload_sha256(&lock_file.profile);
    if computed != lock_file.lock_sha256 {
        return Err(NetworkPolicyError::Sha256Mismatch {
            expected: lock_file.lock_sha256,
            computed,
        });
    }
    validate_floor_invariants(&lock_file.profile).map_err(NetworkPolicyError::FloorViolation)?;
    Ok(ActiveNetworkPolicy {
        schema_version: lock_file.schema_version,
        policy_version: lock_file.policy_version,
        baseline_commit: lock_file.baseline_commit,
        lock_status: PolicyLockStatus::LockedVerified,
        baseline_sha256: computed.clone(),
        active_sha256: computed,
        override_reason: None,
        scenario_scope: Vec::new(),
        rejected_reason: None,
        profile: lock_file.profile,
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub fn default_override_policy_path() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("ZTERM_NETWORK_POLICY_PATH") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(PathBuf::from(home).join(".zterm").join("network-policy.json"))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn load_active_network_policy_from_path(override_path: Option<&Path>) -> ActiveNetworkPolicy {
    let baseline = load_locked_baseline().expect("locked network policy baseline must verify SHA-256 and floor invariants");
    let Some(path) = override_path else {
        return baseline;
    };
    if !path.exists() {
        return baseline;
    }
    let raw = match std::fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) => {
            return ActiveNetworkPolicy {
                lock_status: PolicyLockStatus::OverrideRejectedFallbackToLocked,
                rejected_reason: Some(format!("failed to read {}: {err}", path.display())),
                ..baseline
            };
        }
    };
    let parsed: NetworkPolicyOverrideFile = match serde_json::from_str(&raw) {
        Ok(file) => file,
        Err(err) => {
            return ActiveNetworkPolicy {
                lock_status: PolicyLockStatus::OverrideRejectedFallbackToLocked,
                rejected_reason: Some(format!("invalid override JSON in {}: {err}", path.display())),
                ..baseline
            };
        }
    };
    if parsed.override_reason.trim().is_empty() {
        return ActiveNetworkPolicy {
            lock_status: PolicyLockStatus::OverrideRejectedFallbackToLocked,
            rejected_reason: Some("override_reason must be non-empty".to_string()),
            ..baseline
        };
    }
    if parsed.scenario_scope.is_empty() {
        return ActiveNetworkPolicy {
            lock_status: PolicyLockStatus::OverrideRejectedFallbackToLocked,
            rejected_reason: Some("scenario_scope must list at least one scenario ID".to_string()),
            ..baseline
        };
    }
    if !parsed.allow_floor_override {
        if let Err(violations) = validate_floor_invariants(&parsed.profile) {
            return ActiveNetworkPolicy {
                lock_status: PolicyLockStatus::OverrideRejectedFallbackToLocked,
                rejected_reason: Some(format!(
                    "floor invariants violated without allow_floor_override=true: {}",
                    violations.join("; ")
                )),
                ..baseline
            };
        }
    }
    let active_sha256 = compute_payload_sha256(&parsed.profile);
    ActiveNetworkPolicy {
        lock_status: PolicyLockStatus::OverrideActive,
        active_sha256,
        override_reason: Some(parsed.override_reason),
        scenario_scope: parsed.scenario_scope,
        rejected_reason: None,
        profile: parsed.profile,
        ..baseline
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn active_network_policy() -> &'static ActiveNetworkPolicy {
    static ACTIVE: OnceLock<ActiveNetworkPolicy> = OnceLock::new();
    ACTIVE.get_or_init(|| {
        let path = default_override_policy_path();
        load_active_network_policy_from_path(path.as_deref())
    })
}

#[cfg(target_arch = "wasm32")]
pub fn active_network_policy() -> &'static ActiveNetworkPolicy {
    static ACTIVE: OnceLock<ActiveNetworkPolicy> = OnceLock::new();
    ACTIVE.get_or_init(|| {
        load_locked_baseline()
            .expect("locked network policy baseline must verify SHA-256 and floor invariants")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_canonical_baseline_sha256_and_verify_lock() {
        let lock_file: NetworkPolicyLockFile =
            serde_json::from_str(BASELINE_LOCK_JSON).expect("valid baseline JSON");
        let computed = compute_payload_sha256(&lock_file.profile);
        assert!(validate_floor_invariants(&lock_file.profile).is_ok());
        assert_eq!(
            lock_file.lock_sha256, computed,
            "policy-baseline.lock.json lock_sha256 mismatch; expected computed={computed}"
        );
    }

    #[test]
    fn floor_invariants_reject_all_known_regressions() {
        let lock_file: NetworkPolicyLockFile = serde_json::from_str(BASELINE_LOCK_JSON).unwrap();

        let mut q4 = lock_file.profile;
        q4.queue.max_queued_frames = 4;
        assert!(validate_floor_invariants(&q4).is_err());

        let mut win1s = lock_file.profile;
        win1s.vt_rate.window_divisor_wan = 1;
        assert!(validate_floor_invariants(&win1s).is_err());

        let mut atlas180k = lock_file.profile;
        atlas180k.vt_rate.min_floor_wan_atlas = 180_000;
        assert!(validate_floor_invariants(&atlas180k).is_err());

        let mut relay1500k = lock_file.profile;
        relay1500k.pacer.relay_floor_bps = 1_500_000;
        assert!(validate_floor_invariants(&relay1500k).is_err());

        let mut ts_too_slow = lock_file.profile;
        ts_too_slow.ice.tailscale_delay_ms = 2000;
        assert!(validate_floor_invariants(&ts_too_slow).is_err());

        let mut p2p_delayed = lock_file.profile;
        p2p_delayed.ice.public_p2p_delay_ms = 100;
        assert!(validate_floor_invariants(&p2p_delayed).is_err());

        let mut ts_after_relay = lock_file.profile;
        ts_after_relay.ice.tailscale_delay_ms = lock_file.profile.ice.relay_delay_ms;
        assert!(validate_floor_invariants(&ts_after_relay).is_err());

        let mut probe20 = lock_file.profile;
        probe20.probe.wan_clean_ticks_required = 20;
        assert!(validate_floor_invariants(&probe20).is_err());
    }

    #[test]
    fn override_rejects_floor_regression_and_accepts_safe_override() {
        let lock_file: NetworkPolicyLockFile = serde_json::from_str(BASELINE_LOCK_JSON).unwrap();
        let dir = std::env::temp_dir().join(format!("zterm-net-cfg-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);

        // 1. Unsafe override without allow_floor_override must fall back to locked baseline.
        let bad_path = dir.join("bad.json");
        let mut bad_profile = lock_file.profile;
        bad_profile.queue.max_queued_frames = 4;
        let bad = NetworkPolicyOverrideFile {
            override_reason: "test regression".to_string(),
            scenario_scope: vec!["S2_WAN_DIRECT_FULLSCREEN".to_string()],
            allow_floor_override: false,
            profile: bad_profile,
        };
        std::fs::write(&bad_path, serde_json::to_string(&bad).unwrap()).unwrap();
        let loaded_bad = load_active_network_policy_from_path(Some(&bad_path));
        assert_eq!(
            loaded_bad.lock_status,
            PolicyLockStatus::OverrideRejectedFallbackToLocked
        );
        assert_eq!(loaded_bad.profile.queue.max_queued_frames, 16);

        // 2. Valid override with reason, scope, and invariants intact must activate.
        let ok_path = dir.join("ok.json");
        let mut ok_profile = lock_file.profile;
        ok_profile.probe.wan_clean_ticks_required = 5;
        let ok = NetworkPolicyOverrideFile {
            override_reason: "controlled faster ramp test".to_string(),
            scenario_scope: vec!["S2_WAN_DIRECT_FULLSCREEN".to_string()],
            allow_floor_override: false,
            profile: ok_profile,
        };
        std::fs::write(&ok_path, serde_json::to_string(&ok).unwrap()).unwrap();
        let loaded_ok = load_active_network_policy_from_path(Some(&ok_path));
        assert_eq!(loaded_ok.lock_status, PolicyLockStatus::OverrideActive);
        assert_eq!(loaded_ok.profile.probe.wan_clean_ticks_required, 5);
        assert_ne!(loaded_ok.active_sha256, loaded_ok.baseline_sha256);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
