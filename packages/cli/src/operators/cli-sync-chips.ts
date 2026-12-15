import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';

// ---------------------------------------------------------------------------
// 1. CLI Sync Publish File Delta Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSyncPublishEntryDiffRow[]
// ---------------------------------------------------------------------------

export type CliSyncPublishEntryAction =
  | 'upload-changed-file'
  | 'skip-unchanged-file';

export interface CliSyncPublishEntryDiffRow {
  readonly force: boolean;
  readonly hasPrevEntry: boolean | undefined;
  readonly matchesPrevDigestAndSize: boolean | undefined;
  readonly action: CliSyncPublishEntryAction;
}

// @table:decisions module=cli_sync_chips object=CliSyncPublishFileDeltaPolicy
export const CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE: readonly CliSyncPublishEntryDiffRow[] =
  Object.freeze([
    {
      force: true,
      hasPrevEntry: undefined,
      matchesPrevDigestAndSize: undefined,
      action: 'upload-changed-file',
    },
    {
      force: false,
      hasPrevEntry: false,
      matchesPrevDigestAndSize: undefined,
      action: 'upload-changed-file',
    },
    {
      force: false,
      hasPrevEntry: true,
      matchesPrevDigestAndSize: false,
      action: 'upload-changed-file',
    },
    {
      force: false,
      hasPrevEntry: true,
      matchesPrevDigestAndSize: true,
      action: 'skip-unchanged-file',
    },
  ]);

export interface CliSyncPublishEntryDiffHotInput {
  readonly force: boolean;
  readonly hasPrevEntry: boolean;
  readonly prevSha256?: string | null;
  readonly currentSha256: string;
  readonly prevSize?: number | null;
  readonly currentSize: number;
}

interface ClassifiedCliSyncPublishEntryFacts {
  readonly force: boolean;
  readonly hasPrevEntry: boolean;
  readonly matchesPrevDigestAndSize: boolean;
}

export const CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS: CompositeChip<
  readonly CliSyncPublishEntryDiffRow[],
  CliSyncPublishEntryDiffHotInput,
  CliSyncPublishEntryAction
> = bindTypedChips(
  'cli_sync.publish_entry_diff.chips',
  'sync_publish_entry_delta_facts',
  'sync_publish_entry_action',
  [
    chip<
      readonly CliSyncPublishEntryDiffRow[],
      CliSyncPublishEntryDiffHotInput,
      ClassifiedCliSyncPublishEntryFacts
    >(
      'classify_sync_publish_entry_delta',
      'sync_publish_entry_delta_facts',
      'classified_sync_publish_entry_facts',
      'Pure',
      (_table, input) => ({
        force: input.force,
        hasPrevEntry: input.hasPrevEntry,
        matchesPrevDigestAndSize:
          input.hasPrevEntry
          && input.prevSha256 === input.currentSha256
          && input.prevSize === input.currentSize,
      }),
    ),
    chip<
      readonly CliSyncPublishEntryDiffRow[],
      ClassifiedCliSyncPublishEntryFacts,
      CliSyncPublishEntryAction
    >(
      'decide_sync_publish_entry_action',
      'classified_sync_publish_entry_facts',
      'sync_publish_entry_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.force === facts.force
            && (
              candidate.hasPrevEntry === undefined
              || candidate.hasPrevEntry === facts.hasPrevEntry
            )
            && (
              candidate.matchesPrevDigestAndSize === undefined
              || candidate.matchesPrevDigestAndSize === facts.matchesPrevDigestAndSize
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. CLI Sync Pull File Disposition Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSyncPullEntryDispositionRow[]
// ---------------------------------------------------------------------------

export type CliSyncPullEntryDisposition =
  | 'skip-preserved-entry'
  | 'download-entry'
  | 'skip-cached-stat-match'
  | 'verify-local-sha256';

export interface CliSyncPullEntryDispositionRow {
  readonly matchesPreservePattern: boolean;
  readonly force: boolean | undefined;
  readonly localFileMatchesExpectedSize: boolean | undefined;
  readonly cachedEntryMatchesStatAndSha: boolean | undefined;
  readonly disposition: CliSyncPullEntryDisposition;
}

// @table:decisions module=cli_sync_chips object=CliSyncPullFileDispositionPolicy
export const CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE: readonly CliSyncPullEntryDispositionRow[] =
  Object.freeze([
    {
      matchesPreservePattern: true,
      force: undefined,
      localFileMatchesExpectedSize: undefined,
      cachedEntryMatchesStatAndSha: undefined,
      disposition: 'skip-preserved-entry',
    },
    {
      matchesPreservePattern: false,
      force: true,
      localFileMatchesExpectedSize: undefined,
      cachedEntryMatchesStatAndSha: undefined,
      disposition: 'download-entry',
    },
    {
      matchesPreservePattern: false,
      force: false,
      localFileMatchesExpectedSize: false,
      cachedEntryMatchesStatAndSha: undefined,
      disposition: 'download-entry',
    },
    {
      matchesPreservePattern: false,
      force: false,
      localFileMatchesExpectedSize: true,
      cachedEntryMatchesStatAndSha: true,
      disposition: 'skip-cached-stat-match',
    },
    {
      matchesPreservePattern: false,
      force: false,
      localFileMatchesExpectedSize: true,
      cachedEntryMatchesStatAndSha: false,
      disposition: 'verify-local-sha256',
    },
  ]);

export interface CliSyncPullEntryDispositionHotInput {
  readonly matchesPreservePattern: boolean;
  readonly force: boolean;
  readonly localIsFile: boolean;
  readonly localSize?: number | null;
  readonly localMtimeTruncMs?: number | null;
  readonly expectedSize: number;
  readonly expectedSha256: string;
  readonly cachedSize?: number | null;
  readonly cachedMtimeMs?: number | null;
  readonly cachedSha256?: string | null;
}

interface ClassifiedCliSyncPullEntryFacts {
  readonly matchesPreservePattern: boolean;
  readonly force: boolean;
  readonly localFileMatchesExpectedSize: boolean;
  readonly cachedEntryMatchesStatAndSha: boolean;
}

export const CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS: CompositeChip<
  readonly CliSyncPullEntryDispositionRow[],
  CliSyncPullEntryDispositionHotInput,
  CliSyncPullEntryDisposition
> = bindTypedChips(
  'cli_sync.pull_entry_disposition.chips',
  'sync_pull_entry_local_facts',
  'sync_pull_entry_disposition',
  [
    chip<
      readonly CliSyncPullEntryDispositionRow[],
      CliSyncPullEntryDispositionHotInput,
      ClassifiedCliSyncPullEntryFacts
    >(
      'classify_sync_pull_entry_local_facts',
      'sync_pull_entry_local_facts',
      'classified_sync_pull_entry_facts',
      'Pure',
      (_table, input) => {
        const localFileMatchesExpectedSize =
          input.localIsFile && input.localSize === input.expectedSize;
        return {
          matchesPreservePattern: input.matchesPreservePattern,
          force: input.force,
          localFileMatchesExpectedSize,
          cachedEntryMatchesStatAndSha:
            localFileMatchesExpectedSize
            && input.cachedSize === input.expectedSize
            && input.cachedMtimeMs === input.localMtimeTruncMs
            && input.cachedSha256 === input.expectedSha256,
        };
      },
    ),
    chip<
      readonly CliSyncPullEntryDispositionRow[],
      ClassifiedCliSyncPullEntryFacts,
      CliSyncPullEntryDisposition
    >(
      'decide_sync_pull_entry_disposition',
      'classified_sync_pull_entry_facts',
      'sync_pull_entry_disposition',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.matchesPreservePattern === facts.matchesPreservePattern
            && (candidate.force === undefined || candidate.force === facts.force)
            && (
              candidate.localFileMatchesExpectedSize === undefined
              || candidate.localFileMatchesExpectedSize
                === facts.localFileMatchesExpectedSize
            )
            && (
              candidate.cachedEntryMatchesStatAndSha === undefined
              || candidate.cachedEntryMatchesStatAndSha
                === facts.cachedEntryMatchesStatAndSha
            ),
        ).disposition,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. CLI Sync Pull Prune Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSyncPullPruneRow[]
// ---------------------------------------------------------------------------

export type CliSyncPullPruneAction =
  | 'retain-manifest-entry'
  | 'retain-preserved-path'
  | 'prune-deleted-upstream-file';

export interface CliSyncPullPruneRow {
  readonly presentInManifest: boolean;
  readonly matchesPreservePattern: boolean | undefined;
  readonly action: CliSyncPullPruneAction;
}

// @table:decisions module=cli_sync_chips object=CliSyncPullPrunePolicy
export const CLI_SYNC_PULL_PRUNE_POLICY_TABLE: readonly CliSyncPullPruneRow[] =
  Object.freeze([
    {
      presentInManifest: true,
      matchesPreservePattern: undefined,
      action: 'retain-manifest-entry',
    },
    {
      presentInManifest: false,
      matchesPreservePattern: true,
      action: 'retain-preserved-path',
    },
    {
      presentInManifest: false,
      matchesPreservePattern: false,
      action: 'prune-deleted-upstream-file',
    },
  ]);

export interface CliSyncPullPruneHotInput {
  readonly presentInManifest: boolean;
  readonly matchesPreservePattern: boolean;
}

export const CLI_SYNC_PULL_PRUNE_POLICY_CHIPS: CompositeChip<
  readonly CliSyncPullPruneRow[],
  CliSyncPullPruneHotInput,
  CliSyncPullPruneAction
> = bindTypedChips(
  'cli_sync.pull_prune_policy.chips',
  'sync_pull_prune_facts',
  'sync_pull_prune_action',
  [
    chip<
      readonly CliSyncPullPruneRow[],
      CliSyncPullPruneHotInput,
      CliSyncPullPruneHotInput
    >(
      'normalize_sync_pull_prune_facts',
      'sync_pull_prune_facts',
      'classified_sync_pull_prune_facts',
      'Pure',
      (_table, input) => ({
        presentInManifest: input.presentInManifest,
        matchesPreservePattern: input.matchesPreservePattern,
      }),
    ),
    chip<
      readonly CliSyncPullPruneRow[],
      CliSyncPullPruneHotInput,
      CliSyncPullPruneAction
    >(
      'decide_sync_pull_prune_action',
      'classified_sync_pull_prune_facts',
      'sync_pull_prune_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.presentInManifest === facts.presentInManifest
            && (
              candidate.matchesPreservePattern === undefined
              || candidate.matchesPreservePattern === facts.matchesPreservePattern
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. CLI Sync OS Scheduler Backend Policy
//    Chip Spec §2.1 Cold Slot = readonly CliSyncOsSchedulerBackendRow[]
// ---------------------------------------------------------------------------

export type CliSyncOsSchedulerBackend =
  | 'skipped-by-env'
  | 'darwin-launchd'
  | 'posix-crontab';

export interface CliSyncOsSchedulerBackendRow {
  readonly skipByEnv: boolean;
  readonly isDarwinPlatform: boolean | undefined;
  readonly backend: CliSyncOsSchedulerBackend;
}

// @table:decisions module=cli_sync_chips object=CliSyncOsSchedulerBackendPolicy
export const CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE: readonly CliSyncOsSchedulerBackendRow[] =
  Object.freeze([
    {
      skipByEnv: true,
      isDarwinPlatform: undefined,
      backend: 'skipped-by-env',
    },
    {
      skipByEnv: false,
      isDarwinPlatform: true,
      backend: 'darwin-launchd',
    },
    {
      skipByEnv: false,
      isDarwinPlatform: false,
      backend: 'posix-crontab',
    },
  ]);

export interface CliSyncOsSchedulerBackendHotInput {
  readonly skipEnvFlag?: string | null;
  readonly platform: string;
  readonly intervalMinutes: number;
}

interface ClassifiedCliSyncOsSchedulerFacts {
  readonly skipByEnv: boolean;
  readonly isDarwinPlatform: boolean;
  readonly launchdIntervalSeconds: number;
  readonly crontabIntervalMinutes: number;
}

export interface CliSyncOsSchedulerBackendOutput {
  readonly backend: CliSyncOsSchedulerBackend;
  readonly launchdIntervalSeconds: number;
  readonly crontabIntervalMinutes: number;
}

export const CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS: CompositeChip<
  readonly CliSyncOsSchedulerBackendRow[],
  CliSyncOsSchedulerBackendHotInput,
  CliSyncOsSchedulerBackendOutput
> = bindTypedChips(
  'cli_sync.os_scheduler_backend.chips',
  'sync_os_scheduler_env_facts',
  'sync_os_scheduler_backend_plan',
  [
    chip<
      readonly CliSyncOsSchedulerBackendRow[],
      CliSyncOsSchedulerBackendHotInput,
      ClassifiedCliSyncOsSchedulerFacts
    >(
      'classify_sync_os_scheduler_env',
      'sync_os_scheduler_env_facts',
      'classified_sync_os_scheduler_facts',
      'Pure',
      (_table, input) => ({
        skipByEnv: input.skipEnvFlag === '1',
        isDarwinPlatform: input.platform === 'darwin',
        launchdIntervalSeconds: Math.max(60, Math.round(input.intervalMinutes * 60)),
        crontabIntervalMinutes: Math.max(
          1,
          Math.min(59, Math.round(input.intervalMinutes)),
        ),
      }),
    ),
    chip<
      readonly CliSyncOsSchedulerBackendRow[],
      ClassifiedCliSyncOsSchedulerFacts,
      CliSyncOsSchedulerBackendOutput
    >(
      'decide_sync_os_scheduler_backend_plan',
      'classified_sync_os_scheduler_facts',
      'sync_os_scheduler_backend_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.skipByEnv === facts.skipByEnv
            && (
              candidate.isDarwinPlatform === undefined
              || candidate.isDarwinPlatform === facts.isDarwinPlatform
            ),
        );
        return {
          backend: row.backend,
          launchdIntervalSeconds: facts.launchdIntervalSeconds,
          crontabIntervalMinutes: facts.crontabIntervalMinutes,
        };
      },
    ),
  ],
);
