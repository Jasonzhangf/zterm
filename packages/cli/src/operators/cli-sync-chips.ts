// @policy-table
import { matchPolicyTable, tableExpr as E } from '../../../shared/src/operators/table-match.js';

interface WasmCliSyncChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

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

export const CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS: WasmCliSyncChip<
  readonly CliSyncPublishEntryDiffRow[],
  CliSyncPublishEntryDiffHotInput,
  CliSyncPublishEntryAction
> = {
  run(table, input) {
    return matchPolicyTable<CliSyncPublishEntryAction>({
      table,
      input,
      factExprs: {
        force: E.get('input.force'),
        hasPrevEntry: E.get('input.hasPrevEntry'),
        matchesPrevDigestAndSize: E.and(
          E.get('input.hasPrevEntry'),
          E.eq(E.get('input.prevSha256'), E.get('input.currentSha256')),
          E.eq(E.get('input.prevSize'), E.get('input.currentSize')),
        ),
      },
      scalarField: 'action',
    });
  },
};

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

export const CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS: WasmCliSyncChip<
  readonly CliSyncPullEntryDispositionRow[],
  CliSyncPullEntryDispositionHotInput,
  CliSyncPullEntryDisposition
> = {
  run(table, input) {
    const localMatches = E.and(
      E.get('input.localIsFile'),
      E.eq(E.get('input.localSize'), E.get('input.expectedSize')),
    );
    return matchPolicyTable<CliSyncPullEntryDisposition>({
      table,
      input,
      factExprs: {
        matchesPreservePattern: E.get('input.matchesPreservePattern'),
        force: E.get('input.force'),
        localFileMatchesExpectedSize: localMatches,
        cachedEntryMatchesStatAndSha: E.and(
          localMatches,
          E.eq(E.get('input.cachedSize'), E.get('input.expectedSize')),
          E.eq(E.get('input.cachedMtimeMs'), E.get('input.localMtimeTruncMs')),
          E.eq(E.get('input.cachedSha256'), E.get('input.expectedSha256')),
        ),
      },
      scalarField: 'disposition',
    });
  },
};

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

export const CLI_SYNC_PULL_PRUNE_POLICY_CHIPS: WasmCliSyncChip<
  readonly CliSyncPullPruneRow[],
  CliSyncPullPruneHotInput,
  CliSyncPullPruneAction
> = {
  run(table, input) {
    return matchPolicyTable<CliSyncPullPruneAction>({
      table,
      input,
      factExprs: {
        presentInManifest: E.get('input.presentInManifest'),
        matchesPreservePattern: E.get('input.matchesPreservePattern'),
      },
      scalarField: 'action',
    });
  },
};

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

export const CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS: WasmCliSyncChip<
  readonly CliSyncOsSchedulerBackendRow[],
  CliSyncOsSchedulerBackendHotInput,
  CliSyncOsSchedulerBackendOutput
> = {
  run(table, input) {
    const launchdIntervalSeconds = E.max(
      E.floor(E.add(E.mul(E.get('input.intervalMinutes'), 60), 0.5)),
      60,
    );
    const crontabIntervalMinutes = E.max(
      E.min(E.floor(E.add(E.get('input.intervalMinutes'), 0.5)), 59),
      1,
    );
    return matchPolicyTable<CliSyncOsSchedulerBackendOutput>({
      table,
      input,
      factExprs: {
        skipByEnv: E.eq(E.get('input.skipEnvFlag'), '1'),
        isDarwinPlatform: E.eq(E.get('input.platform'), 'darwin'),
        launchdIntervalSeconds,
        crontabIntervalMinutes,
      },
      outputFields: ['backend'],
      outputExprs: { launchdIntervalSeconds, crontabIntervalMinutes },
    });
  },
};
