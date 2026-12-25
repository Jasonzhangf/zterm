// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure CLI sync publish delta, pull disposition, prune and scheduler circuits.
//!
//! Migrated from `packages/cli/src/operators/cli-sync-chips.ts`.
//! Cold tables flow through the request; production code is zero handwritten
//! `if` / `match` and composes `pipeline_runtime::operators`.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::operators::lut;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default)]
pub struct CliSyncColdPolicy;

pub const DEFAULT_CLI_SYNC_COLD_POLICY: CliSyncColdPolicy = CliSyncColdPolicy;

fn decide_unique<F, O>(rows: &[F], pred: impl Fn(&F) -> bool, map: impl Fn(&F) -> O) -> Result<O, String> {
    lut::lookup_unique(rows, pred)
        .map(|row| map(row))
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// 1. CLI sync publish entry delta
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPublishEntryDiffRow {
    pub force: bool,
    #[serde(default)]
    pub has_prev_entry: Option<bool>,
    #[serde(default)]
    pub matches_prev_digest_and_size: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPublishEntryDiffHotInput {
    pub force: bool,
    pub has_prev_entry: bool,
    #[serde(default)]
    pub prev_sha256: Option<String>,
    pub current_sha256: String,
    #[serde(default)]
    pub prev_size: Option<i64>,
    pub current_size: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPublishEntryDiffRequest {
    #[serde(default)]
    pub table: Vec<CliSyncPublishEntryDiffRow>,
    #[serde(default)]
    pub input: CliSyncPublishEntryDiffHotInput,
}

#[derive(Debug, Clone)]
struct PublishEntryFacts {
    table: Vec<CliSyncPublishEntryDiffRow>,
    force: bool,
    has_prev_entry: bool,
    matches_prev_digest_and_size: bool,
}

fn classify_publish_entry(
    _: &CliSyncColdPolicy,
    request: CliSyncPublishEntryDiffRequest,
) -> Result<PublishEntryFacts, String> {
    let input = request.input;
    let matches_prev_digest_and_size = input.has_prev_entry
        && input.prev_sha256.as_deref() == Some(input.current_sha256.as_str())
        && input.prev_size == Some(input.current_size);
    Ok(PublishEntryFacts {
        table: request.table,
        force: input.force,
        has_prev_entry: input.has_prev_entry,
        matches_prev_digest_and_size,
    })
}

fn decide_publish_entry(
    _: &CliSyncColdPolicy,
    facts: PublishEntryFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.force == facts.force
                && lut::cell_eq(row.has_prev_entry, facts.has_prev_entry)
                && lut::cell_eq(
                    row.matches_prev_digest_and_size,
                    facts.matches_prev_digest_and_size,
                )
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_sync_publish_entry_diff_chips,
    CompositeChip< CliSyncColdPolicy, CliSyncPublishEntryDiffRequest, String, >,
    StaticChain::bind_chips(
        "cli_sync.publish_entry_diff",
        "sync_publish_entry_delta_facts",
        "sync_publish_entry_action",
        [
            Chip::new(
                "classify_sync_publish_entry_delta",
                "sync_publish_entry_delta_facts",
                "classified_sync_publish_entry_facts",
                Effect::Pure,
                classify_publish_entry,
            ),
            Chip::new(
                "decide_sync_publish_entry_action",
                "classified_sync_publish_entry_facts",
                "sync_publish_entry_action",
                Effect::Pure,
                decide_publish_entry,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. CLI sync pull entry disposition
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPullEntryDispositionRow {
    pub matches_preserve_pattern: bool,
    #[serde(default)]
    pub force: Option<bool>,
    #[serde(default)]
    pub local_file_matches_expected_size: Option<bool>,
    #[serde(default)]
    pub cached_entry_matches_stat_and_sha: Option<bool>,
    pub disposition: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPullEntryDispositionHotInput {
    pub matches_preserve_pattern: bool,
    pub force: bool,
    pub local_is_file: bool,
    #[serde(default)]
    pub local_size: Option<i64>,
    #[serde(default)]
    pub local_mtime_trunc_ms: Option<i64>,
    pub expected_size: i64,
    pub expected_sha256: String,
    #[serde(default)]
    pub cached_size: Option<i64>,
    #[serde(default)]
    pub cached_mtime_ms: Option<i64>,
    #[serde(default)]
    pub cached_sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPullEntryDispositionRequest {
    #[serde(default)]
    pub table: Vec<CliSyncPullEntryDispositionRow>,
    #[serde(default)]
    pub input: CliSyncPullEntryDispositionHotInput,
}

#[derive(Debug, Clone)]
struct PullEntryFacts {
    table: Vec<CliSyncPullEntryDispositionRow>,
    matches_preserve_pattern: bool,
    force: bool,
    local_file_matches_expected_size: bool,
    cached_entry_matches_stat_and_sha: bool,
}

fn classify_pull_entry(
    _: &CliSyncColdPolicy,
    request: CliSyncPullEntryDispositionRequest,
) -> Result<PullEntryFacts, String> {
    let input = request.input;
    let local_file_matches_expected_size =
        input.local_is_file && input.local_size == Some(input.expected_size);
    let cached_entry_matches_stat_and_sha = local_file_matches_expected_size
        && input.cached_size == Some(input.expected_size)
        && input.cached_mtime_ms == input.local_mtime_trunc_ms
        && input.cached_sha256.as_deref() == Some(input.expected_sha256.as_str());
    Ok(PullEntryFacts {
        table: request.table,
        matches_preserve_pattern: input.matches_preserve_pattern,
        force: input.force,
        local_file_matches_expected_size,
        cached_entry_matches_stat_and_sha,
    })
}

fn decide_pull_entry(
    _: &CliSyncColdPolicy,
    facts: PullEntryFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.matches_preserve_pattern == facts.matches_preserve_pattern
                && lut::cell_eq(row.force, facts.force)
                && lut::cell_eq(
                    row.local_file_matches_expected_size,
                    facts.local_file_matches_expected_size,
                )
                && lut::cell_eq(
                    row.cached_entry_matches_stat_and_sha,
                    facts.cached_entry_matches_stat_and_sha,
                )
        },
        |row| row.disposition.clone(),
    )
}

zterm_chips_typed!(
    pub cli_sync_pull_entry_disposition_chips,
    CompositeChip< CliSyncColdPolicy, CliSyncPullEntryDispositionRequest, String, >,
    StaticChain::bind_chips(
        "cli_sync.pull_entry_disposition",
        "sync_pull_entry_local_facts",
        "sync_pull_entry_disposition",
        [
            Chip::new(
                "classify_sync_pull_entry_local_facts",
                "sync_pull_entry_local_facts",
                "classified_sync_pull_entry_facts",
                Effect::Pure,
                classify_pull_entry,
            ),
            Chip::new(
                "decide_sync_pull_entry_disposition",
                "classified_sync_pull_entry_facts",
                "sync_pull_entry_disposition",
                Effect::Pure,
                decide_pull_entry,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. CLI sync pull prune
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPullPruneRow {
    pub present_in_manifest: bool,
    #[serde(default)]
    pub matches_preserve_pattern: Option<bool>,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPullPruneHotInput {
    pub present_in_manifest: bool,
    pub matches_preserve_pattern: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncPullPruneRequest {
    #[serde(default)]
    pub table: Vec<CliSyncPullPruneRow>,
    #[serde(default)]
    pub input: CliSyncPullPruneHotInput,
}

#[derive(Debug, Clone)]
struct PullPruneFacts {
    table: Vec<CliSyncPullPruneRow>,
    present_in_manifest: bool,
    matches_preserve_pattern: bool,
}

fn classify_pull_prune(
    _: &CliSyncColdPolicy,
    request: CliSyncPullPruneRequest,
) -> Result<PullPruneFacts, String> {
    Ok(PullPruneFacts {
        table: request.table,
        present_in_manifest: request.input.present_in_manifest,
        matches_preserve_pattern: request.input.matches_preserve_pattern,
    })
}

fn decide_pull_prune(
    _: &CliSyncColdPolicy,
    facts: PullPruneFacts,
) -> Result<String, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.present_in_manifest == facts.present_in_manifest
                && lut::cell_eq(row.matches_preserve_pattern, facts.matches_preserve_pattern)
        },
        |row| row.action.clone(),
    )
}

zterm_chips_typed!(
    pub cli_sync_pull_prune_chips,
    CompositeChip< CliSyncColdPolicy, CliSyncPullPruneRequest, String, >,
    StaticChain::bind_chips(
        "cli_sync.pull_prune_policy",
        "sync_pull_prune_facts",
        "sync_pull_prune_action",
        [
            Chip::new(
                "normalize_sync_pull_prune_facts",
                "sync_pull_prune_facts",
                "classified_sync_pull_prune_facts",
                Effect::Pure,
                classify_pull_prune,
            ),
            Chip::new(
                "decide_sync_pull_prune_action",
                "classified_sync_pull_prune_facts",
                "sync_pull_prune_action",
                Effect::Pure,
                decide_pull_prune,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. CLI sync OS scheduler backend
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncOsSchedulerBackendRow {
    pub skip_by_env: bool,
    #[serde(default)]
    pub is_darwin_platform: Option<bool>,
    pub backend: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncOsSchedulerBackendHotInput {
    #[serde(default)]
    pub skip_env_flag: Option<String>,
    pub platform: String,
    pub interval_minutes: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncOsSchedulerBackendRequest {
    #[serde(default)]
    pub table: Vec<CliSyncOsSchedulerBackendRow>,
    #[serde(default)]
    pub input: CliSyncOsSchedulerBackendHotInput,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CliSyncOsSchedulerBackendOutput {
    pub backend: String,
    pub launchd_interval_seconds: i64,
    pub crontab_interval_minutes: i64,
}

#[derive(Debug, Clone)]
struct SchedulerFacts {
    table: Vec<CliSyncOsSchedulerBackendRow>,
    skip_by_env: bool,
    is_darwin_platform: bool,
    launchd_interval_seconds: i64,
    crontab_interval_minutes: i64,
}

fn classify_os_scheduler(
    _: &CliSyncColdPolicy,
    request: CliSyncOsSchedulerBackendRequest,
) -> Result<SchedulerFacts, String> {
    let input = request.input;
    let launchd = ((input.interval_minutes * 60.0 + 0.5).floor() as i64).max(60);
    let crontab = ((input.interval_minutes + 0.5).floor() as i64).clamp(1, 59);
    Ok(SchedulerFacts {
        table: request.table,
        skip_by_env: input.skip_env_flag.as_deref() == Some("1"),
        is_darwin_platform: input.platform == "darwin",
        launchd_interval_seconds: launchd,
        crontab_interval_minutes: crontab,
    })
}

fn decide_os_scheduler(
    _: &CliSyncColdPolicy,
    facts: SchedulerFacts,
) -> Result<CliSyncOsSchedulerBackendOutput, String> {
    decide_unique(
        &facts.table,
        |row| {
            row.skip_by_env == facts.skip_by_env
                && lut::cell_eq(row.is_darwin_platform, facts.is_darwin_platform)
        },
        |row| CliSyncOsSchedulerBackendOutput {
            backend: row.backend.clone(),
            launchd_interval_seconds: facts.launchd_interval_seconds,
            crontab_interval_minutes: facts.crontab_interval_minutes,
        },
    )
}

zterm_chips_typed!(
    pub cli_sync_os_scheduler_backend_chips,
    CompositeChip< CliSyncColdPolicy, CliSyncOsSchedulerBackendRequest, CliSyncOsSchedulerBackendOutput, >,
    StaticChain::bind_chips(
        "cli_sync.os_scheduler_backend",
        "sync_os_scheduler_env_facts",
        "sync_os_scheduler_backend_plan",
        [
            Chip::new(
                "classify_sync_os_scheduler_env",
                "sync_os_scheduler_env_facts",
                "classified_sync_os_scheduler_facts",
                Effect::Pure,
                classify_os_scheduler,
            ),
            Chip::new(
                "decide_sync_os_scheduler_backend_plan",
                "classified_sync_os_scheduler_facts",
                "sync_os_scheduler_backend_plan",
                Effect::Pure,
                decide_os_scheduler,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    fn publish_rows() -> Vec<CliSyncPublishEntryDiffRow> {
        vec![
            CliSyncPublishEntryDiffRow { force: true, has_prev_entry: None, matches_prev_digest_and_size: None, action: "upload-changed-file".into() },
            CliSyncPublishEntryDiffRow { force: false, has_prev_entry: Some(false), matches_prev_digest_and_size: None, action: "upload-changed-file".into() },
            CliSyncPublishEntryDiffRow { force: false, has_prev_entry: Some(true), matches_prev_digest_and_size: Some(false), action: "upload-changed-file".into() },
            CliSyncPublishEntryDiffRow { force: false, has_prev_entry: Some(true), matches_prev_digest_and_size: Some(true), action: "skip-unchanged-file".into() },
        ]
    }

    #[test]
    fn decides_publish_delta_matrix() {
        let run = |force: bool, has_prev_entry: bool, prev_sha256: Option<&str>, prev_size: Option<i64>| {
            cli_sync_publish_entry_diff_chips()
                .run(
                    &DEFAULT_CLI_SYNC_COLD_POLICY,
                    CliSyncPublishEntryDiffRequest {
                        table: publish_rows(),
                        input: CliSyncPublishEntryDiffHotInput {
                            force,
                            has_prev_entry,
                            prev_sha256: prev_sha256.map(str::to_string),
                            current_sha256: "abc123".into(),
                            prev_size,
                            current_size: 512,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, true, Some("abc123"), Some(512)), "upload-changed-file");
        assert_eq!(run(false, false, None, None), "upload-changed-file");
        assert_eq!(run(false, true, Some("diff"), Some(512)), "upload-changed-file");
        assert_eq!(run(false, true, Some("abc123"), Some(512)), "skip-unchanged-file");
    }

    fn pull_rows() -> Vec<CliSyncPullEntryDispositionRow> {
        vec![
            CliSyncPullEntryDispositionRow { matches_preserve_pattern: true, force: None, local_file_matches_expected_size: None, cached_entry_matches_stat_and_sha: None, disposition: "skip-preserved-entry".into() },
            CliSyncPullEntryDispositionRow { matches_preserve_pattern: false, force: Some(true), local_file_matches_expected_size: None, cached_entry_matches_stat_and_sha: None, disposition: "download-entry".into() },
            CliSyncPullEntryDispositionRow { matches_preserve_pattern: false, force: Some(false), local_file_matches_expected_size: Some(false), cached_entry_matches_stat_and_sha: None, disposition: "download-entry".into() },
            CliSyncPullEntryDispositionRow { matches_preserve_pattern: false, force: Some(false), local_file_matches_expected_size: Some(true), cached_entry_matches_stat_and_sha: Some(true), disposition: "skip-cached-stat-match".into() },
            CliSyncPullEntryDispositionRow { matches_preserve_pattern: false, force: Some(false), local_file_matches_expected_size: Some(true), cached_entry_matches_stat_and_sha: Some(false), disposition: "verify-local-sha256".into() },
        ]
    }

    #[test]
    fn decides_pull_disposition_matrix() {
        let run = |preserve: bool, force: bool, local_size: Option<i64>, cached_size: Option<i64>| {
            cli_sync_pull_entry_disposition_chips()
                .run(
                    &DEFAULT_CLI_SYNC_COLD_POLICY,
                    CliSyncPullEntryDispositionRequest {
                        table: pull_rows(),
                        input: CliSyncPullEntryDispositionHotInput {
                            matches_preserve_pattern: preserve,
                            force,
                            local_is_file: true,
                            local_size,
                            local_mtime_trunc_ms: Some(1700000000000),
                            expected_size: 2048,
                            expected_sha256: "sha-ok".into(),
                            cached_size,
                            cached_mtime_ms: Some(1700000000000),
                            cached_sha256: Some("sha-ok".into()),
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, false, None, None), "skip-preserved-entry");
        assert_eq!(run(false, true, None, None), "download-entry");
        assert_eq!(run(false, false, Some(1), None), "download-entry");
        assert_eq!(run(false, false, Some(2048), Some(2048)), "skip-cached-stat-match");
    }

    fn prune_rows() -> Vec<CliSyncPullPruneRow> {
        vec![
            CliSyncPullPruneRow { present_in_manifest: true, matches_preserve_pattern: None, action: "retain-manifest-entry".into() },
            CliSyncPullPruneRow { present_in_manifest: false, matches_preserve_pattern: Some(true), action: "retain-preserved-path".into() },
            CliSyncPullPruneRow { present_in_manifest: false, matches_preserve_pattern: Some(false), action: "prune-deleted-upstream-file".into() },
        ]
    }

    #[test]
    fn decides_prune_matrix() {
        let run = |present: bool, preserve: bool| {
            cli_sync_pull_prune_chips()
                .run(
                    &DEFAULT_CLI_SYNC_COLD_POLICY,
                    CliSyncPullPruneRequest {
                        table: prune_rows(),
                        input: CliSyncPullPruneHotInput {
                            present_in_manifest: present,
                            matches_preserve_pattern: preserve,
                        },
                    },
                )
                .unwrap()
        };
        assert_eq!(run(true, false), "retain-manifest-entry");
        assert_eq!(run(false, true), "retain-preserved-path");
        assert_eq!(run(false, false), "prune-deleted-upstream-file");
    }

    fn scheduler_rows() -> Vec<CliSyncOsSchedulerBackendRow> {
        vec![
            CliSyncOsSchedulerBackendRow { skip_by_env: true, is_darwin_platform: None, backend: "skipped-by-env".into() },
            CliSyncOsSchedulerBackendRow { skip_by_env: false, is_darwin_platform: Some(true), backend: "darwin-launchd".into() },
            CliSyncOsSchedulerBackendRow { skip_by_env: false, is_darwin_platform: Some(false), backend: "posix-crontab".into() },
        ]
    }

    #[test]
    fn decides_scheduler_backend_and_intervals() {
        let run = |skip_env_flag: Option<&str>, platform: &str, interval_minutes: f64| {
            cli_sync_os_scheduler_backend_chips()
                .run(
                    &DEFAULT_CLI_SYNC_COLD_POLICY,
                    CliSyncOsSchedulerBackendRequest {
                        table: scheduler_rows(),
                        input: CliSyncOsSchedulerBackendHotInput {
                            skip_env_flag: skip_env_flag.map(str::to_string),
                            platform: platform.into(),
                            interval_minutes,
                        },
                    },
                )
                .unwrap()
        };
        let darwin = run(None, "darwin", 15.0);
        assert_eq!(darwin.backend, "darwin-launchd");
        assert_eq!(darwin.launchd_interval_seconds, 900);
        assert_eq!(darwin.crontab_interval_minutes, 15);
        assert_eq!(run(Some("1"), "darwin", 15.0).backend, "skipped-by-env");
        let linux = run(None, "linux", 90.0);
        assert_eq!(linux.backend, "posix-crontab");
        assert_eq!(linux.launchd_interval_seconds, 5400);
        assert_eq!(linux.crontab_interval_minutes, 59);
    }
}
