import { describe, expect, it } from 'vitest';
import {
  CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS,
  CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE,
  CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS,
  CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE,
  CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS,
  CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE,
  CLI_SYNC_PULL_PRUNE_POLICY_CHIPS,
  CLI_SYNC_PULL_PRUNE_POLICY_TABLE,
  type CliSyncOsSchedulerBackendRow,
  type CliSyncPublishEntryDiffRow,
  type CliSyncPullEntryDispositionRow,
  type CliSyncPullPruneRow,
} from './cli-sync-chips';

describe('Wave 13 CLI Sync Chip Spec Conformance', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 4 CLI Sync circuits', () => {
    const tables = [
      CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE,
      CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE,
      CLI_SYNC_PULL_PRUNE_POLICY_TABLE,
      CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(3);
    }

    const circuits = [
      CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS,
      CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS,
      CLI_SYNC_PULL_PRUNE_POLICY_CHIPS,
      CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS,
    ];
    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes).toHaveLength(2);
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('evaluates CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS and proves Cold-Table swap control', () => {
    const unchangedInput = {
      force: false,
      hasPrevEntry: true,
      prevSha256: 'abc123',
      currentSha256: 'abc123',
      prevSize: 512,
      currentSize: 512,
    };
    expect(
      CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS.run(
        CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE,
        unchangedInput,
      ),
    ).toBe('skip-unchanged-file');

    const customTable: readonly CliSyncPublishEntryDiffRow[] = Object.freeze(
      CLI_SYNC_PUBLISH_ENTRY_DIFF_TABLE.map((row): CliSyncPublishEntryDiffRow =>
        row.matchesPrevDigestAndSize === true
          ? { ...row, action: 'upload-changed-file' }
          : row,
      ),
    );
    expect(
      CLI_SYNC_PUBLISH_ENTRY_DIFF_CHIPS.run(customTable, unchangedInput),
    ).toBe('upload-changed-file');
  });

  it('evaluates CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS and proves Cold-Table swap control', () => {
    const cachedMatchInput = {
      matchesPreservePattern: false,
      force: false,
      localIsFile: true,
      localSize: 2048,
      localMtimeTruncMs: 1700000000000,
      expectedSize: 2048,
      expectedSha256: 'sha-ok',
      cachedSize: 2048,
      cachedMtimeMs: 1700000000000,
      cachedSha256: 'sha-ok',
    };
    expect(
      CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS.run(
        CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE,
        cachedMatchInput,
      ),
    ).toBe('skip-cached-stat-match');

    const customTable: readonly CliSyncPullEntryDispositionRow[] = Object.freeze(
      CLI_SYNC_PULL_ENTRY_DISPOSITION_TABLE.map((row): CliSyncPullEntryDispositionRow =>
        row.cachedEntryMatchesStatAndSha === true
          ? { ...row, disposition: 'verify-local-sha256' }
          : row,
      ),
    );
    expect(
      CLI_SYNC_PULL_ENTRY_DISPOSITION_CHIPS.run(customTable, cachedMatchInput),
    ).toBe('verify-local-sha256');
  });

  it('evaluates CLI_SYNC_PULL_PRUNE_POLICY_CHIPS and proves Cold-Table swap control', () => {
    const deletedInput = {
      presentInManifest: false,
      matchesPreservePattern: false,
    };
    expect(
      CLI_SYNC_PULL_PRUNE_POLICY_CHIPS.run(
        CLI_SYNC_PULL_PRUNE_POLICY_TABLE,
        deletedInput,
      ),
    ).toBe('prune-deleted-upstream-file');

    const customTable: readonly CliSyncPullPruneRow[] = Object.freeze(
      CLI_SYNC_PULL_PRUNE_POLICY_TABLE.map((row): CliSyncPullPruneRow =>
        row.action === 'prune-deleted-upstream-file'
          ? { ...row, action: 'retain-preserved-path' }
          : row,
      ),
    );
    expect(
      CLI_SYNC_PULL_PRUNE_POLICY_CHIPS.run(customTable, deletedInput),
    ).toBe('retain-preserved-path');
  });

  it('evaluates CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS and proves Cold-Table swap control', () => {
    const darwinInput = {
      skipEnvFlag: null,
      platform: 'darwin',
      intervalMinutes: 15,
    };
    expect(
      CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS.run(
        CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE,
        darwinInput,
      ),
    ).toEqual({
      backend: 'darwin-launchd',
      launchdIntervalSeconds: 900,
      crontabIntervalMinutes: 15,
    });

    const customTable: readonly CliSyncOsSchedulerBackendRow[] = Object.freeze(
      CLI_SYNC_OS_SCHEDULER_BACKEND_TABLE.map((row): CliSyncOsSchedulerBackendRow =>
        row.isDarwinPlatform === true
          ? { ...row, backend: 'posix-crontab' }
          : row,
      ),
    );
    expect(
      CLI_SYNC_OS_SCHEDULER_BACKEND_CHIPS.run(customTable, darwinInput),
    ).toEqual({
      backend: 'posix-crontab',
      launchdIntervalSeconds: 900,
      crontabIntervalMinutes: 15,
    });
  });
});
