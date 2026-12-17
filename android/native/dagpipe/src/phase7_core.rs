//! DAGpipe Phase 7 compile-time 4-slot `#[compile_chips(typed)]` circuits for
//! release promotion, client update lifecycle, and observability/debug sampling.
//! Zero dynamic JSON-DOM `Runtime::new` / `Registry` interpretation.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, Inspection, StaticChain};
use pipeline_runtime::CompileError;
use serde_json::{json, Map, Value};

pub const RELEASE_GRAPH_ID: &str = "release.runtime_promotion";
pub const RELEASE_GRAPH_VERSION: &str = "0.2";
pub const UPDATE_GRAPH_ID: &str = "release.update_lifecycle";
pub const DEBUG_GRAPH_ID: &str = "observability.debug";
pub const PHASE7_GRAPH_VERSION: &str = "0.1";

// ---------------------------------------------------------------------------
// 1. Release Runtime Promotion (`release.runtime_promotion.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct ReleasePromotionColdPolicy {
    pub started_state: &'static str,
    pub missing_expected_digest_err: &'static str,
    pub missing_artifact_digest_err: &'static str,
    pub digest_mismatch_err: &'static str,
}

pub const DEFAULT_RELEASE_PROMOTION_COLD_POLICY: ReleasePromotionColdPolicy =
    ReleasePromotionColdPolicy {
        started_state: "started",
        missing_expected_digest_err: "release policy requires expectedSha256",
        missing_artifact_digest_err: "release artifact digest missing",
        digest_mismatch_err: "release artifact digest mismatch",
    };

#[derive(Debug, Clone)]
pub struct ReleasePromotionHotInput {
    pub artifact_name: String,
    pub actual_sha256: String,
    pub expected_sha256: String,
}

#[derive(Debug, Clone)]
pub struct VerifiedReleaseArtifact {
    pub artifact_name: String,
}

#[derive(Debug, Clone)]
pub struct InstalledReleaseRuntime {
    pub artifact_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StartedReleaseRuntimeReceipt {
    pub artifact_name: String,
    pub state: &'static str,
}

fn chip_verify_release_digest(
    cold: &ReleasePromotionColdPolicy,
    hot: ReleasePromotionHotInput,
) -> Result<VerifiedReleaseArtifact, String> {
    if hot.expected_sha256.is_empty() {
        return Err(cold.missing_expected_digest_err.into());
    }
    if hot.actual_sha256.is_empty() {
        return Err(cold.missing_artifact_digest_err.into());
    }
    if hot.actual_sha256 != hot.expected_sha256 {
        return Err(cold.digest_mismatch_err.into());
    }
    Ok(VerifiedReleaseArtifact {
        artifact_name: hot.artifact_name,
    })
}

fn chip_promote_and_install_runtime(
    _cold: &ReleasePromotionColdPolicy,
    verified: VerifiedReleaseArtifact,
) -> Result<InstalledReleaseRuntime, String> {
    Ok(InstalledReleaseRuntime {
        artifact_name: verified.artifact_name,
    })
}

fn chip_start_promoted_runtime(
    cold: &ReleasePromotionColdPolicy,
    installed: InstalledReleaseRuntime,
) -> Result<StartedReleaseRuntimeReceipt, String> {
    Ok(StartedReleaseRuntimeReceipt {
        artifact_name: installed.artifact_name,
        state: cold.started_state,
    })
}

#[compile_chips(typed)]
pub fn release_promotion_chips() -> impl CompositeChip<
    ReleasePromotionColdPolicy,
    ReleasePromotionHotInput,
    StartedReleaseRuntimeReceipt,
> {
    StaticChain::bind_chips(
        "release.runtime_promotion.chips",
        "release_request",
        "runtime_started",
        [
            Chip::new(
                "verify_release_digest",
                "release_request",
                "verified_artifact",
                Effect::Pure,
                chip_verify_release_digest,
            ),
            Chip::new(
                "promote_and_install_runtime",
                "verified_artifact",
                "installed_runtime",
                Effect::Pure,
                chip_promote_and_install_runtime,
            ),
            Chip::new(
                "start_promoted_runtime",
                "installed_runtime",
                "runtime_started",
                Effect::Pure,
                chip_start_promoted_runtime,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 2. Client Update Lifecycle (`release.update_lifecycle.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct UpdateLifecycleColdPolicy {
    pub installed_state: &'static str,
    pub missing_version_err: &'static str,
    pub update_unavailable_err: &'static str,
    pub missing_digest_err: &'static str,
}

pub const DEFAULT_UPDATE_LIFECYCLE_COLD_POLICY: UpdateLifecycleColdPolicy =
    UpdateLifecycleColdPolicy {
        installed_state: "installed",
        missing_version_err: "update check requires version",
        update_unavailable_err: "update is not available",
        missing_digest_err: "downloaded update digest missing",
    };

#[derive(Debug, Clone)]
pub struct UpdateLifecycleHotInput {
    pub version: String,
    pub sha256: String,
    pub allow_update: bool,
}

#[derive(Debug, Clone)]
pub struct CheckedUpdateCandidate {
    pub version: String,
    pub sha256: String,
    pub has_update: bool,
}

#[derive(Debug, Clone)]
pub struct VerifiedDownloadedUpdate {
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledClientUpdateReceipt {
    pub version: String,
    pub state: &'static str,
}

fn chip_check_update_version(
    cold: &UpdateLifecycleColdPolicy,
    hot: UpdateLifecycleHotInput,
) -> Result<CheckedUpdateCandidate, String> {
    if hot.version.is_empty() {
        return Err(cold.missing_version_err.into());
    }
    Ok(CheckedUpdateCandidate {
        version: hot.version,
        sha256: hot.sha256,
        has_update: hot.allow_update,
    })
}

fn chip_download_and_verify_update(
    cold: &UpdateLifecycleColdPolicy,
    checked: CheckedUpdateCandidate,
) -> Result<VerifiedDownloadedUpdate, String> {
    if !checked.has_update {
        return Err(cold.update_unavailable_err.into());
    }
    if checked.sha256.is_empty() {
        return Err(cold.missing_digest_err.into());
    }
    Ok(VerifiedDownloadedUpdate {
        version: checked.version,
    })
}

fn chip_install_client_update(
    cold: &UpdateLifecycleColdPolicy,
    verified: VerifiedDownloadedUpdate,
) -> Result<InstalledClientUpdateReceipt, String> {
    Ok(InstalledClientUpdateReceipt {
        version: verified.version,
        state: cold.installed_state,
    })
}

#[compile_chips(typed)]
pub fn update_lifecycle_chips() -> impl CompositeChip<
    UpdateLifecycleColdPolicy,
    UpdateLifecycleHotInput,
    InstalledClientUpdateReceipt,
> {
    StaticChain::bind_chips(
        "release.update_lifecycle.chips",
        "update_request",
        "client_update_installed",
        [
            Chip::new(
                "check_update_version",
                "update_request",
                "checked_update",
                Effect::Pure,
                chip_check_update_version,
            ),
            Chip::new(
                "download_and_verify_update",
                "checked_update",
                "verified_download",
                Effect::Pure,
                chip_download_and_verify_update,
            ),
            Chip::new(
                "install_client_update",
                "verified_download",
                "client_update_installed",
                Effect::Pure,
                chip_install_client_update,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// 3. Observability Debug Sampling (`observability.debug.chips`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct ObservabilityDebugColdPolicy {
    pub exported_state: &'static str,
    pub cleaned_state: &'static str,
    pub denied_err: &'static str,
}

pub const DEFAULT_OBSERVABILITY_DEBUG_COLD_POLICY: ObservabilityDebugColdPolicy =
    ObservabilityDebugColdPolicy {
        exported_state: "exported",
        cleaned_state: "cleaned",
        denied_err: "debug channel denied",
    };

#[derive(Debug, Clone)]
pub struct ObservabilityDebugHotInput {
    pub allow_debug: bool,
    pub sample_tag: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AuthorizedDebugSample {
    pub sample_tag: Option<String>,
}

#[derive(Debug, Clone)]
pub struct StoredDebugSample {
    pub sample_tag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservabilityDebugReceipt {
    pub sample_tag: Option<String>,
    pub export_state: &'static str,
    pub cleanup_state: &'static str,
}

fn chip_authorize_debug_channel(
    cold: &ObservabilityDebugColdPolicy,
    hot: ObservabilityDebugHotInput,
) -> Result<AuthorizedDebugSample, String> {
    if !hot.allow_debug {
        return Err(cold.denied_err.into());
    }
    Ok(AuthorizedDebugSample {
        sample_tag: hot.sample_tag,
    })
}

fn chip_sample_and_store_debug(
    _cold: &ObservabilityDebugColdPolicy,
    authorized: AuthorizedDebugSample,
) -> Result<StoredDebugSample, String> {
    Ok(StoredDebugSample {
        sample_tag: authorized.sample_tag,
    })
}

fn chip_export_and_cleanup_debug(
    cold: &ObservabilityDebugColdPolicy,
    stored: StoredDebugSample,
) -> Result<ObservabilityDebugReceipt, String> {
    Ok(ObservabilityDebugReceipt {
        sample_tag: stored.sample_tag,
        export_state: cold.exported_state,
        cleanup_state: cold.cleaned_state,
    })
}

#[compile_chips(typed)]
pub fn observability_debug_chips() -> impl CompositeChip<
    ObservabilityDebugColdPolicy,
    ObservabilityDebugHotInput,
    ObservabilityDebugReceipt,
> {
    StaticChain::bind_chips(
        "observability.debug.chips",
        "debug_request",
        "debug_receipt",
        [
            Chip::new(
                "authorize_debug_channel",
                "debug_request",
                "authorized_debug",
                Effect::Pure,
                chip_authorize_debug_channel,
            ),
            Chip::new(
                "sample_and_store_debug",
                "authorized_debug",
                "stored_debug",
                Effect::Pure,
                chip_sample_and_store_debug,
            ),
            Chip::new(
                "export_and_cleanup_debug",
                "stored_debug",
                "debug_receipt",
                Effect::Pure,
                chip_export_and_cleanup_debug,
            ),
        ],
    )
}

pub fn inspect_phase7_chips() -> [Inspection; 3] {
    [
        release_promotion_chips().inspect(),
        update_lifecycle_chips().inspect(),
        observability_debug_chips().inspect(),
    ]
}

pub fn compile_phase7_graphs() -> Result<Vec<String>, CompileError> {
    let _ = inspect_phase7_chips();
    Ok(vec![
        format!("{RELEASE_GRAPH_ID}@{RELEASE_GRAPH_VERSION}"),
        format!("{UPDATE_GRAPH_ID}@{PHASE7_GRAPH_VERSION}"),
        format!("{DEBUG_GRAPH_ID}@{PHASE7_GRAPH_VERSION}"),
    ])
}

fn get_obj<'a>(parent: &'a Map<String, Value>, key: &str) -> Option<&'a Map<String, Value>> {
    parent.get(key).and_then(Value::as_object)
}

pub fn run_phase7_release_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let artifact = get_obj(inputs, "arc.build_artifact").unwrap_or(&empty);
    let policy = get_obj(inputs, "arc.release_policy").unwrap_or(&empty);

    let hot = ReleasePromotionHotInput {
        artifact_name: artifact
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        actual_sha256: artifact
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        expected_sha256: policy
            .get("expectedSha256")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    };
    Ok(
        match release_promotion_chips().run(&DEFAULT_RELEASE_PROMOTION_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.runtime_started": {
                        "artifact": receipt.artifact_name,
                        "state": receipt.state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

pub fn run_phase7_update_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let check = get_obj(inputs, "arc.update_check").unwrap_or(&empty);
    let policy = get_obj(inputs, "arc.update_policy").unwrap_or(&empty);

    let hot = UpdateLifecycleHotInput {
        version: check
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        sha256: check
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        allow_update: policy
            .get("allowUpdate")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };
    Ok(
        match update_lifecycle_chips().run(&DEFAULT_UPDATE_LIFECYCLE_COLD_POLICY, hot) {
            Ok(receipt) => json!({
                "ok": true,
                "outputs": {
                    "arc.client_update_installed": {
                        "version": receipt.version,
                        "state": receipt.state,
                    }
                }
            }),
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}

pub fn run_phase7_debug_json(input_json: String) -> serde_json::Result<Value> {
    let request: Value = serde_json::from_str(&input_json)?;
    let empty = Map::new();
    let inputs = request
        .get("inputs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let sample_req = get_obj(inputs, "arc.debug_sample_request").unwrap_or(&empty);
    let policy = get_obj(inputs, "arc.debug_policy").unwrap_or(&empty);
    let raw_sample = sample_req.get("sample").cloned().unwrap_or(Value::Null);

    let hot = ObservabilityDebugHotInput {
        allow_debug: policy
            .get("allowDebug")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        sample_tag: raw_sample.as_str().map(str::to_string),
    };
    Ok(
        match observability_debug_chips().run(&DEFAULT_OBSERVABILITY_DEBUG_COLD_POLICY, hot) {
            Ok(receipt) => {
                let sample_out = receipt
                    .sample_tag
                    .map(Value::String)
                    .unwrap_or_else(|| raw_sample.clone());
                json!({
                    "ok": true,
                    "outputs": {
                        "arc.debug_export": {
                            "sample": sample_out,
                            "state": receipt.export_state,
                        },
                        "arc.debug_cleanup": {
                            "cleaned": true,
                            "sample": raw_sample,
                            "state": receipt.cleanup_state,
                        }
                    }
                })
            }
            Err(error) => json!({ "ok": false, "error": error }),
        },
    )
}
