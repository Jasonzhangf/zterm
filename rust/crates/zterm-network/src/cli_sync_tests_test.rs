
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

