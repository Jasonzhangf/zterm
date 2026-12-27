import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PRIMARY_ADMIN_USER_ID,
  migrateLegacyStoreToSqlite,
} from './migrate-store-to-sqlite';
import { RelaySqliteStore } from './sqlite-store';

const tempDirs: string[] = [];

function createFixtureDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zterm-migrate-sqlite-'));
  tempDirs.push(dir);
  return dir;
}

function seedLegacyFiles(dir: string) {
  const storeJsonPath = join(dir, 'store.json');
  const jasonId = DEFAULT_PRIMARY_ADMIN_USER_ID;
  const qqId = 'qq-account-id-1234';
  const aliceId = 'alice-id-5678';
  const smokeId = 'smoke-id-9999';

  writeFileSync(
    storeJsonPath,
    JSON.stringify({
      users: [
        { id: jasonId, username: 'jason', passwordSalt: 'SECRET_SALT_1', passwordHash: 'SECRET_HASH_1', createdAt: '2026-01-01T00:00:00.000Z' },
        { id: qqId, username: '2094423@qq.com', passwordSalt: 'SECRET_SALT_2', passwordHash: 'SECRET_HASH_2', createdAt: '2026-02-01T00:00:00.000Z' },
        { id: aliceId, username: 'alice', passwordSalt: 'SECRET_SALT_3', passwordHash: 'SECRET_HASH_3', createdAt: '2026-03-01T00:00:00.000Z' },
        { id: smokeId, username: 'zterm-relay-smoke', passwordSalt: 'SMOKE_SALT', passwordHash: 'SMOKE_HASH', createdAt: '2026-04-01T00:00:00.000Z' },
        { id: 'smoke-2', username: 'claw-smoke-1777999225', passwordSalt: 'S2', passwordHash: 'H2', createdAt: '2026-04-02T00:00:00.000Z' },
        { id: 'smoke-3', username: 'claw-smoke2-1777999253', passwordSalt: 'S3', passwordHash: 'H3', createdAt: '2026-04-03T00:00:00.000Z' },
        { id: 'smoke-4', username: 'jason-1777998759', passwordSalt: 'S4', passwordHash: 'H4', createdAt: '2026-04-04T00:00:00.000Z' },
      ],
      tokens: [
        { token: 'SECRET_TOKEN_JASON', refreshToken: 'SECRET_REFRESH_JASON', userId: jasonId, createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: '2026-01-01T00:00:00.000Z' },
        { token: 'SECRET_TOKEN_SMOKE', refreshToken: 'SECRET_REFRESH_SMOKE', userId: smokeId, createdAt: '2026-04-01T00:00:00.000Z', lastUsedAt: '2026-04-01T00:00:00.000Z' },
      ],
      devices: [
        {
          userId: jasonId,
          deviceId: 'mac-studio',
          deviceName: 'Mac Studio',
          platform: 'darwin',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
          lastSeenAt: '2026-05-01T00:00:00.000Z',
          daemonHostId: 'host-studio-jason',
          daemonVersion: '1.0.0',
          clientConnected: true,
          daemonConnected: true,
        },
        // Non-duplicate device owned by 2094423@qq.com -> transferred to jason.
        {
          userId: qqId,
          deviceId: 'android-phone',
          deviceName: 'OnePlus',
          platform: 'android',
          createdAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-05-02T00:00:00.000Z',
          lastSeenAt: '2026-05-02T00:00:00.000Z',
        },
        // Conflicting deviceId with DIFFERENT daemonHostId -> renamed safely.
        {
          userId: qqId,
          deviceId: 'mac-studio',
          deviceName: 'Mac Studio QQ',
          platform: 'darwin',
          createdAt: '2026-02-02T00:00:00.000Z',
          updatedAt: '2026-05-03T00:00:00.000Z',
          lastSeenAt: '2026-05-03T00:00:00.000Z',
          daemonHostId: 'host-studio-qq',
          daemonVersion: '1.1.0',
        },
        {
          userId: aliceId,
          deviceId: 'alice-laptop',
          deviceName: 'Alice MBP',
          platform: 'darwin',
          createdAt: '2026-03-01T00:00:00.000Z',
          updatedAt: '2026-03-02T00:00:00.000Z',
          lastSeenAt: '2026-03-02T00:00:00.000Z',
        },
        {
          userId: smokeId,
          deviceId: 'smoke-device',
          deviceName: 'Smoke',
          createdAt: '2026-04-01T00:00:00.000Z',
          updatedAt: '2026-04-01T00:00:00.000Z',
          lastSeenAt: '2026-04-01T00:00:00.000Z',
        },
      ],
      machines: [
        {
          machineId: 'mach-qq-conflict',
          ownerAccountId: qqId,
          deviceId: 'mac-studio',
          displayName: 'QQ Mac',
          status: 'active',
          deviceTokenHash: 'hash-qq-1',
          createdAt: '2026-02-02T00:00:00.000Z',
          updatedAt: '2026-02-02T00:00:00.000Z',
        },
        {
          machineId: 'mach-smoke',
          ownerAccountId: smokeId,
          deviceId: 'smoke-device',
          displayName: 'Smoke',
          status: 'active',
          deviceTokenHash: 'hash-smoke-1',
          createdAt: '2026-04-01T00:00:00.000Z',
          updatedAt: '2026-04-01T00:00:00.000Z',
        },
      ],
    }),
  );

  writeFileSync(
    join(dir, 'cli-slot-config.json'),
    JSON.stringify({
      schemaVersion: 1,
      accounts: [
        {
          userId: jasonId,
          slots: [
            {
              slot: 1,
              server: { deviceId: 'mac-studio', daemonHostId: 'host-studio-jason', displayName: 'Studio' },
              session: { backend: 'tmux', stableId: 'st-1', name: 'main' },
              widthMode: 'mirror-fixed',
            },
          ],
        },
        {
          userId: qqId,
          slots: [
            {
              slot: 1,
              server: { deviceId: 'android-phone', daemonHostId: '', displayName: 'Phone' },
              session: { backend: 'tmux', stableId: 'st-dup', name: 'dup' },
              widthMode: 'mirror-fixed',
            },
            {
              slot: 2,
              server: { deviceId: 'mac-studio', daemonHostId: 'host-studio-qq', displayName: 'Studio QQ' },
              session: { backend: 'tmux', stableId: 'st-2', name: 'qq-work' },
              widthMode: 'mirror-fixed',
            },
          ],
        },
        {
          userId: smokeId,
          slots: [],
        },
      ],
    }),
  );

  writeFileSync(
    join(dir, 'synced-layouts.json'),
    JSON.stringify({
      schemaVersion: 1,
      users: {
        [jasonId]: {
          layouts: [
            {
              schemaVersion: 1,
              id: 'layout-jason-1',
              name: 'Daily',
              primaryItemId: 'item-1',
              items: [
                {
                  id: 'item-1',
                  host: { daemonHostId: 'host-studio-jason', deviceId: 'mac-studio', hostname: 'Studio', displayName: 'Studio' },
                  target: { kind: 'window', appBundleId: 'com.apple.Terminal', appName: 'Terminal', windowTitle: 'A' },
                },
              ],
              version: 1,
              contentHash: 'hash-1',
              updatedAt: 1000,
            },
          ],
        },
        [qqId]: {
          layouts: [
            {
              schemaVersion: 1,
              id: 'layout-qq-1',
              name: 'daily',
              primaryItemId: 'item-1',
              items: [
                {
                  id: 'item-1',
                  host: { daemonHostId: 'host-studio-qq', deviceId: 'mac-studio', hostname: 'StudioQQ', displayName: 'StudioQQ' },
                  target: { kind: 'window', appBundleId: 'com.apple.Terminal', appName: 'Terminal', windowTitle: 'B' },
                },
              ],
              version: 1,
              contentHash: 'hash-2',
              updatedAt: 2000,
            },
          ],
        },
      },
    }),
  );

  writeFileSync(
    join(dir, 'file-hub-config.json'),
    JSON.stringify({
      schemaVersion: 1,
      users: {
        [qqId]: {
          schemaVersion: 1,
          defaultStorageDeviceId: 't2s',
          defaultStorageRoot: '/mnt/hub',
          shareDirName: 'share',
          localMountRoot: '',
          registeredStorageDevices: [],
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
      },
    }),
  );

  writeFileSync(
    join(dir, 'network-policy.json'),
    JSON.stringify({
      schemaVersion: 1,
      users: {
        [jasonId]: { schemaVersion: 1, primaryNetwork: 'lan', updatedAtMs: 1000 },
        [qqId]: { schemaVersion: 1, primaryNetwork: 'wan', updatedAtMs: 2500 },
      },
    }),
  );

  return { storeJsonPath, jasonId, qqId, aliceId, smokeId };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('migrateLegacyStoreToSqlite', () => {
  it('supports dry-run without writing sqlite or backup archive', () => {
    const dir = createFixtureDir();
    const { storeJsonPath } = seedLegacyFiles(dir);
    const sqlitePath = join(dir, 'relay.db');
    const backupDir = join(dir, 'backup');

    const summary = migrateLegacyStoreToSqlite({
      storeJsonPath,
      sqlitePath,
      backupDir,
      dryRun: true,
    });

    expect(summary.dryRun).toBe(true);
    expect(summary.usersMigrated).toBe(2);
    expect(summary.usersDropped).toBe(4);
    expect(summary.devicesMigrated).toBe(4);
    expect(summary.renamedConflicts).toHaveLength(1);
    expect(existsSync(sqlitePath)).toBe(false);
    expect(existsSync(backupDir)).toBe(false);
  });

  it('merges 2094423@qq.com into jason, archives dropped smoke accounts without secrets, and is idempotent', () => {
    const dir = createFixtureDir();
    const { storeJsonPath, jasonId, aliceId } = seedLegacyFiles(dir);
    const sqlitePath = join(dir, 'relay.db');
    const backupDir = join(dir, 'backup');

    const first = migrateLegacyStoreToSqlite({ storeJsonPath, sqlitePath, backupDir });
    const second = migrateLegacyStoreToSqlite({ storeJsonPath, sqlitePath, backupDir });

    expect(first.usersMigrated).toBe(2);
    expect(first.usersDropped).toBe(4);
    expect(first.mergedAccounts[0]).toMatchObject({
      sourceUsername: '2094423@qq.com',
      targetUsername: 'jason',
      devicesTransferred: 1,
      devicesRenamed: 1,
      machinesTransferred: 1,
    });
    expect(first.sqliteSummary).toEqual(second.sqliteSummary);

    // Dropped accounts archive must never contain secrets or tokens.
    expect(first.droppedAccountsPath).toBeTruthy();
    const droppedRaw = readFileSync(first.droppedAccountsPath!, 'utf8');
    expect(droppedRaw).not.toContain('SECRET_');
    expect(droppedRaw).not.toContain('SMOKE_SALT');
    expect(droppedRaw).not.toContain('SMOKE_HASH');
    expect(droppedRaw).not.toContain('passwordHash');
    expect(droppedRaw).not.toContain('passwordSalt');
    const droppedJson = JSON.parse(droppedRaw) as { droppedAccounts: Array<{ username: string; deviceCount: number }> };
    expect(droppedJson.droppedAccounts).toHaveLength(4);
    expect(droppedJson.droppedAccounts.find((a) => a.username === 'zterm-relay-smoke')?.deviceCount).toBe(1);

    const store = new RelaySqliteStore(sqlitePath, { resetPresenceOnOpen: false });
    try {
      const jason = store.getUserMapping(jasonId)!;
      expect(jason.role).toBe('admin');
      expect(jason.email).toBe('2094423@qq.com');

      const alice = store.getUserMapping(aliceId)!;
      expect(alice.role).toBe('user');

      // All 3 jason devices preserved (studio, android-phone, renamed conflicting studio), all offline after migration.
      const jasonDevices = store.listDevices(jasonId);
      expect(jasonDevices).toHaveLength(3);
      expect(jasonDevices.every((d) => !d.online)).toBe(true);
      const renamedId = first.renamedConflicts[0].renamedDeviceId;
      expect(jasonDevices.map((d) => d.deviceId).sort()).toEqual(['android-phone', 'mac-studio', renamedId].sort());

      // Machine remapped to jason and renamed deviceId.
      const machines = store.listMachines(jasonId);
      expect(machines).toHaveLength(1);
      expect(machines[0].deviceId).toBe(renamedId);

      // CLI slots merged: jason's slot 1 kept, qq's slot 2 added with renamed deviceId.
      const slots = store.readCliSlots(jasonId);
      expect(slots.configured).toBe(true);
      if (slots.configured) {
        expect(slots.slots.map((s) => s.slot)).toEqual([1, 2]);
        expect(slots.slots[0].server.deviceId).toBe('mac-studio');
        expect(slots.slots[1].server.deviceId).toBe(renamedId);
      }

      // Synced layouts merged with collision rename.
      const layouts = store.listSyncedLayouts(jasonId);
      expect(layouts).toHaveLength(2);
      expect(layouts.map((l) => l.name).sort()).toEqual(['Daily', 'daily (merged)']);

      // File hub config inherited from qq account.
      expect(store.readFileHubConfig(jasonId).defaultStorageDeviceId).toBe('t2s');

      // Network policy picked newer updatedAtMs (qq's wan @ 2500).
      expect(store.readNetworkPolicy(jasonId)?.primaryNetwork).toBe('wan');
    } finally {
      store.close();
    }
  });

  it('runs cleanly as a direct CLI with --dry-run printing JSON summary', () => {
    const dir = createFixtureDir();
    const { storeJsonPath } = seedLegacyFiles(dir);
    const sqlitePath = join(dir, 'cli-relay.db');
    const scriptPath = resolve(import.meta.dirname, 'migrate-store-to-sqlite.ts');
    const tsxBin = resolve(import.meta.dirname, '../../node_modules/.bin/tsx');
    const output = execFileSync(
      tsxBin,
      [scriptPath, '--store', storeJsonPath, '--sqlite', sqlitePath, '--dry-run'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(output) as { dryRun: boolean; usersMigrated: number; usersDropped: number };
    expect(parsed.dryRun).toBe(true);
    expect(parsed.usersMigrated).toBe(2);
    expect(parsed.usersDropped).toBe(4);
    expect(existsSync(sqlitePath)).toBe(false);
  });
});
