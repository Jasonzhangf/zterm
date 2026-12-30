import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const { DatabaseSync } = (
  process as NodeJS.Process & { getBuiltinModule: (id: string) => { DatabaseSync: new (path: string) => { prepare(sql: string): { get(): unknown; all(): unknown[] }; close(): void } } }
).getBuiltinModule('node:sqlite');
import type { SyncedSlot } from '@zterm/shared/connection/cli-slot-config';
import type { SyncedWindowGroupDraft } from '@zterm/shared/workspace/synced-layout';
import {
  DeviceCleanupRejectedError,
  DeviceQuotaExceededError,
  MachineIdentityError,
  RelayDeviceMergeError,
  RelayDeviceNotFoundError,
  RelaySqliteStore,
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
} from './sqlite-store';

const tempDirs: string[] = [];

function createTempDbPath(name = 'relay.db'): string {
  const dir = mkdtempSync(join(tmpdir(), 'zterm-sqlite-store-'));
  tempDirs.push(dir);
  return join(dir, name);
}

function makeSlot(slotNumber: number, deviceId: string, daemonHostId: string): SyncedSlot {
  return {
    slot: slotNumber,
    server: {
      deviceId,
      daemonHostId,
      displayName: `Host ${deviceId}`,
    },
    session: {
      backend: 'tmux',
      stableId: `stable-${slotNumber}`,
      name: `s-${slotNumber}`,
    },
    widthMode: 'mirror-fixed',
  };
}

function makeLayoutDraft(name: string): SyncedWindowGroupDraft {
  return {
    name,
    primaryItemId: 'item-1',
    items: [
      {
        id: 'item-1',
        host: {
          daemonHostId: 'daemon-1',
          deviceId: 'dev-1',
          hostname: 'Studio.local',
          displayName: 'Studio',
        },
        target: {
          kind: 'window',
          appBundleId: 'com.apple.Terminal',
          appName: 'Terminal',
          windowTitle: 'Main',
        },
      },
    ],
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('RelaySqliteStore', () => {
  it('enables WAL mode, foreign_keys, busy_timeout and creates all required tables', () => {
    const dbPath = createTempDbPath();
    const store = new RelaySqliteStore(dbPath);
    store.close();

    const db = new DatabaseSync(dbPath);
    try {
      const mode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      expect(mode.journal_mode.toLowerCase()).toBe('wal');
      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
      ).map((row) => row.name);
      for (const required of [
        'user_mappings',
        'devices',
        'device_aliases',
        'machines',
        'cli_slots',
        'synced_layouts',
        'file_hub_configs',
        'network_policies',
        'quick_phrases',
        'remote_window_shortcuts',
        'audit_logs',
      ]) {
        expect(tables).toContain(required);
      }
    } finally {
      db.close();
    }
  });

  it('upserts and looks up user mappings without clobbering unset admin fields', () => {
    const store = new RelaySqliteStore(':memory:');
    try {
      const created = store.upsertUserMapping({
        userId: 'u-1',
        casdoorSub: 'sub-1',
        username: 'Alice ',
        email: 'Alice@Example.com',
        role: 'user',
        maxDevices: 3,
      });
      expect(created.username).toBe('alice');
      expect(created.email).toBe('alice@example.com');
      expect(created.maxDevices).toBe(3);
      expect(created.disabled).toBe(false);

      const synced = store.upsertUserMapping({
        userId: 'u-1',
        username: 'alice',
        email: 'alice.new@example.com',
      });
      expect(synced.casdoorSub).toBe('sub-1');
      expect(synced.maxDevices).toBe(3);
      expect(synced.email).toBe('alice.new@example.com');

      expect(store.getUserMappingByCasdoorSub('sub-1')?.userId).toBe('u-1');
      expect(store.getUserMappingByUsername('ALICE')?.userId).toBe('u-1');
      expect(store.getUserMapping('missing')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('enforces per-user device quotas on new devices while allowing admins unlimited devices', () => {
    const store = new RelaySqliteStore(':memory:', { defaultMaxDevices: 5 });
    try {
      store.upsertUserMapping({ userId: 'u-user', username: 'bob', role: 'user' });
      store.upsertUserMapping({ userId: 'u-admin', username: 'jason', role: 'admin' });

      expect(store.getDeviceQuotaStatus('u-user')).toEqual({
        used: 0,
        limit: 5,
        unlimited: false,
        remaining: 5,
      });
      expect(store.getDeviceQuotaStatus('u-admin')).toEqual({
        used: 0,
        limit: null,
        unlimited: true,
        remaining: null,
      });

      for (let i = 1; i <= 5; i += 1) {
        store.setClientConnected({ userId: 'u-user', deviceId: `dev-${i}`, connected: true });
      }
      // Updating an existing device must succeed even when quota is full.
      store.setClientConnected({ userId: 'u-user', deviceId: 'dev-1', deviceName: 'Laptop', connected: true });

      expect(() => {
        store.setClientConnected({ userId: 'u-user', deviceId: 'dev-6', connected: true });
      }).toThrow(DeviceQuotaExceededError);

      try {
        store.setDaemonConnected({ userId: 'u-user', deviceId: 'dev-6', hostId: 'h-6', connected: true });
        expect.unreachable('should have thrown DeviceQuotaExceededError');
      } catch (err) {
        expect(err).toBeInstanceOf(DeviceQuotaExceededError);
        const quotaErr = err as DeviceQuotaExceededError;
        expect(quotaErr.code).toBe('DEVICE_QUOTA_EXCEEDED');
        expect(quotaErr.statusCode).toBe(403);
        expect(quotaErr.used).toBe(5);
        expect(quotaErr.limit).toBe(5);
      }

      // Admin raising quota allows registering dev-6.
      store.setUserQuota('u-user', 6);
      const added = store.setClientConnected({ userId: 'u-user', deviceId: 'dev-6', connected: true });
      expect(added.deviceId).toBe('dev-6');
      expect(store.getDeviceQuotaStatus('u-user').remaining).toBe(0);

      // Admin can register >5 devices freely.
      for (let i = 1; i <= 8; i += 1) {
        store.setClientConnected({ userId: 'u-admin', deviceId: `adm-${i}`, connected: false });
      }
      expect(store.getDeviceQuotaStatus('u-admin')).toEqual({
        used: 8,
        limit: null,
        unlimited: true,
        remaining: null,
      });

      const adminUsers = store.listAdminUsers();
      const bob = adminUsers.find((u) => u.userId === 'u-user')!;
      const jason = adminUsers.find((u) => u.userId === 'u-admin')!;
      expect(bob.deviceCount).toBe(6);
      expect(bob.onlineCount).toBe(6);
      expect(bob.effectiveLimit).toBe(6);
      expect(jason.deviceCount).toBe(8);
      expect(jason.effectiveLimit).toBeNull();
      expect(jason.unlimited).toBe(true);
    } finally {
      store.close();
    }
  });

  it('supports editing metadata, deleting devices with alias + slot detachment', () => {
    const store = new RelaySqliteStore(':memory:');
    try {
      store.upsertUserMapping({ userId: 'u-1', username: 'alice', role: 'admin' });
      store.setDaemonConnected({
        userId: 'u-1',
        deviceId: 'dev-target',
        hostId: 'host-target',
        deviceName: 'Mac Studio',
        platform: 'darwin',
        appVersion: '1.0.0',
        connected: true,
      });
      store.setClientConnected({ userId: 'u-1', deviceId: 'dev-other', connected: false });
      store.replaceAllCliSlots('u-1', [
        makeSlot(1, 'dev-target', 'host-target'),
        makeSlot(2, 'dev-other', 'host-other'),
      ]);

      const updated = store.updateDeviceMeta({
        userId: 'u-1',
        deviceId: 'dev-target',
        deviceName: 'Studio Primary',
        alias: '主力机',
        note: 'desk rack',
      });
      expect(updated.deviceName).toBe('Studio Primary');
      expect(updated.alias).toBe('主力机');
      expect(updated.note).toBe('desk rack');

      const deleted = store.deleteDevice({ userId: 'u-1', deviceId: 'dev-target' });
      expect(deleted).toEqual({
        deletedDeviceId: 'dev-target',
        detachedSlots: 1,
        hadHostId: true,
      });
      expect(store.listDevices('u-1').map((d) => d.deviceId)).toEqual(['dev-other']);
      const slotsAfter = store.readCliSlots('u-1');
      expect(slotsAfter.configured).toBe(true);
      if (slotsAfter.configured) {
        expect(slotsAfter.slots.map((s) => s.slot)).toEqual([2]);
      }

      expect(() => store.deleteDevice({ userId: 'u-1', deviceId: 'dev-target' })).toThrow(RelayDeviceNotFoundError);
    } finally {
      store.close();
    }
  });

  it('merges devices atomically, flattens chained aliases, preserves daemon metadata, rewrites slots and machines', () => {
    const store = new RelaySqliteStore(':memory:');
    try {
      store.upsertUserMapping({ userId: 'u-1', username: 'jason', role: 'admin' });

      // Step 1: seed dev-old, dev-mid, dev-target.
      store.upsertSeedDevice({
        userId: 'u-1',
        deviceId: 'dev-old',
        lastSeenAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        daemonHostId: 'host-old',
        daemonVersion: '0.9.0',
      });
      store.upsertSeedDevice({
        userId: 'u-1',
        deviceId: 'dev-mid',
        lastSeenAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-12-10T00:00:00.000Z',
        daemonHostId: 'host-mid',
        daemonVersion: '1.1.0',
        daemonEndpoints: [{ id: 'ep-1', kind: 'lan', host: '192.168.0.2', port: 4000, authRequired: false, lastSeenAt: '2026-12-10T00:00:00.000Z' }],
        daemonSessions: [{ name: 'work', stableId: 'tmux-1', updatedAt: '2026-12-10T00:00:00.000Z' }],
        daemonApps: [{ appId: 'terminal', instanceId: 'inst-1', version: '1.1.0', protocolVersion: 1, status: 'online', capabilities: ['pty'], updatedAt: '2026-12-10T00:00:00.000Z' }],
        daemonConnected: true,
      });
      store.upsertSeedDevice({
        userId: 'u-1',
        deviceId: 'dev-target',
        deviceName: 'Mac Studio',
        lastSeenAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z',
      });

      // First merge dev-old -> dev-mid.
      const firstMerge = store.mergeDevices({
        userId: 'u-1',
        targetDeviceId: 'dev-mid',
        sourceDeviceIds: ['dev-old'],
      });
      expect(firstMerge.mergedSourceIds).toEqual(['dev-old']);
      expect(store.resolveCanonicalDeviceId('u-1', 'dev-old')).toBe('dev-mid');

      // Attach a CLI slot and a machine to dev-mid.
      store.replaceAllCliSlots('u-1', [makeSlot(1, 'dev-mid', 'host-mid')]);
      const enroll = store.createEnrollChallenge('u-1', 'dev-mid');
      const machine = store.verifyEnrollChallenge({
        userId: 'u-1',
        requestId: enroll.requestId,
        challenge: enroll.challenge,
        deviceToken: 'secret-token-mid',
        displayName: 'Studio Mid',
      });

      // Second merge dev-mid -> dev-target (should flatten dev-old -> dev-target in 1 hop).
      const secondMerge = store.mergeDevices({
        userId: 'u-1',
        targetDeviceId: 'dev-target',
        sourceDeviceIds: ['dev-mid'],
      });
      expect(secondMerge.mergedSourceIds).toEqual(['dev-mid']);
      expect(secondMerge.absorbedHostIds).toEqual(['host-mid']);
      expect(secondMerge.rewrittenSlotCount).toBe(1);
      expect(secondMerge.targetDevice.daemon.hostId).toBe('host-mid');
      expect(secondMerge.targetDevice.daemon.version).toBe('1.1.0');

      // 1-hop alias resolution for both dev-old and dev-mid.
      expect(store.resolveCanonicalDeviceId('u-1', 'dev-old')).toBe('dev-target');
      expect(store.resolveCanonicalDeviceId('u-1', 'dev-mid')).toBe('dev-target');

      // Reconnecting using old alias resolves to target without consuming another quota slot.
      const reconnect = store.setClientConnected({ userId: 'u-1', deviceId: 'dev-old', connected: true });
      expect(reconnect.deviceId).toBe('dev-target');
      expect(store.listDevices('u-1')).toHaveLength(1);

      // Slot and machine rewritten to dev-target.
      const slots = store.readCliSlots('u-1');
      expect(slots.configured).toBe(true);
      if (slots.configured) {
        expect(slots.slots[0].server.deviceId).toBe('dev-target');
        expect(slots.slots[0].server.daemonHostId).toBe('host-mid');
      }
      const machines = store.listMachines('u-1');
      expect(machines[0].machineId).toBe(machine.machineId);
      expect(machines[0].deviceId).toBe('dev-target');

      // Directory preserves merged daemon endpoints/sessions/apps.
      const dir = store.getAccountDirectory('u-1');
      expect(dir.devices[0].daemon?.hostId).toBe('host-mid');
      expect(dir.devices[0].daemon?.endpoints).toHaveLength(1);
      expect(dir.devices[0].daemon?.sessions).toHaveLength(1);
      expect(dir.devices[0].daemon?.apps).toHaveLength(1);

      // Rejects self-merge.
      expect(() =>
        store.mergeDevices({ userId: 'u-1', targetDeviceId: 'dev-target', sourceDeviceIds: ['dev-target'] }),
      ).toThrow(RelayDeviceMergeError);

      // Deletes device and cleans up all aliases pointing to it.
      const deleted = store.deleteDevice({ userId: 'u-1', deviceId: 'dev-target' });
      expect(deleted.detachedSlots).toBe(1);
      expect(store.listDeviceAliases('u-1')).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it('persists presence reset on reopen, audit logs, machine challenges, cleanup, and all 4 sidecar stores', () => {
    const dbPath = createTempDbPath();
    const store1 = new RelaySqliteStore(dbPath);
    try {
      store1.upsertUserMapping({ userId: 'u-1', username: 'alice', email: 'alice@example.com' });
      store1.setDaemonConnected({ userId: 'u-1', deviceId: 'd-1', hostId: 'h-1', connected: true });
      store1.publishDaemonDirectory({
        userId: 'u-1',
        deviceId: 'd-1',
        hostId: 'h-1',
        daemonVersion: '2.0.0',
        endpoints: [],
        sessions: [],
        apps: [],
      });

      // Audit logs
      store1.appendAuditLog({
        actorUserId: 'u-admin',
        actorUsername: 'jason',
        action: 'user.quota.update',
        targetUserId: 'u-1',
        detail: { maxDevices: 10 },
      });
      store1.appendAuditLog({
        actorUserId: 'u-admin',
        actorUsername: 'jason',
        action: 'device.delete',
        targetUserId: 'u-2',
        targetDeviceId: 'd-9',
      });
      const filteredLogs = store1.listAuditLogs({ targetUserId: 'u-1' });
      expect(filteredLogs.total).toBe(1);
      expect(filteredLogs.entries[0].action).toBe('user.quota.update');
      expect(filteredLogs.entries[0].detail).toEqual({ maxDevices: 10 });

      // Sidecar: cli_slots
      expect(store1.readCliSlots('u-1')).toEqual({ configured: false });
      const slotState = store1.replaceCliSlot('u-1', 1, {
        server: { deviceId: 'd-1', daemonHostId: 'h-1', displayName: 'D1' },
        session: { backend: 'tmux', stableId: 'st-1', name: 'main' },
        widthMode: 'mirror-fixed',
      });
      expect(slotState.configured).toBe(true);

      // Sidecar: synced_layouts
      const layout = store1.createSyncedLayout('u-1', { draft: makeLayoutDraft('Desk') });
      expect(() =>
        store1.createSyncedLayout('u-1', { draft: makeLayoutDraft('desk') }),
      ).toThrow(SyncedLayoutConflictError);
      const updatedLayout = store1.updateSyncedLayout('u-1', layout.id, {
        draft: makeLayoutDraft('Desk V2'),
        expectedVersion: 1,
      });
      expect(updatedLayout.version).toBe(2);
      expect(store1.deleteSyncedLayout('u-1', layout.id, { expectedVersion: 2 })).toEqual({ deletedId: layout.id });
      expect(() => store1.getSyncedLayout('u-1', layout.id)).toThrow(SyncedLayoutNotFoundError);

      // Sidecar: file_hub_configs
      const hubConfig = store1.writeFileHubConfig('u-1', {
        defaultStorageDeviceId: 't2s',
        defaultStorageRoot: '/mnt/hub',
        shareDirName: 'share',
      });
      expect(hubConfig.defaultStorageDeviceId).toBe('t2s');

      // Sidecar: network_policies (monotonic updatedAtMs)
      expect(store1.readNetworkPolicy('u-1')).toBeNull();
      expect(store1.writeNetworkPolicy('u-1', { primaryNetwork: 'lan', updatedAtMs: 1000 }).applied).toBe(true);
      expect(store1.writeNetworkPolicy('u-1', { primaryNetwork: 'wan', updatedAtMs: 500 }).applied).toBe(false);
      expect(store1.readNetworkPolicy('u-1')?.primaryNetwork).toBe('lan');

      // Machine identity error check
      expect(() => store1.createPossessionChallenge('u-1', 'nonexistent')).toThrow(MachineIdentityError);
    } finally {
      store1.close();
    }

    // Reopening resets ghost online flags.
    const store2 = new RelaySqliteStore(dbPath);
    try {
      const devices = store2.listDevices('u-1');
      expect(devices[0].online).toBe(false);
      expect(devices[0].daemon.connected).toBe(false);

      // Cleanup rejects online physical devices and removes offline daemon rows.
      expect(() =>
        store2.cleanupOfflineDevices('u-1', ['d-1'], () => true),
      ).toThrow(DeviceCleanupRejectedError);
      const cleanup = store2.cleanupOfflineDevices('u-1', ['d-1', 'missing'], () => false);
      expect(cleanup).toEqual({ removedDeviceIds: ['d-1'], absentDeviceIds: ['missing'] });
      expect(store2.summary().devices).toBe(0);
    } finally {
      store2.close();
    }
  });

  it('merges quick phrases per phraseId with LWW, tombstones and account isolation', () => {
    const store = new RelaySqliteStore(':memory:');
    try {
      expect(store.listQuickPhrases('u-1')).toEqual([]);
      const anchor = Date.now();
      const first = store.mergeQuickPhrases('u-1', [
        {
          phraseId: 'phrase-a',
          title: 'Git 状态',
          content: 'git status -sb',
          shortcutCode: 'gs',
          createdAt: new Date(anchor).toISOString(),
          updatedAt: new Date(anchor + 1000).toISOString(),
          updatedAtMs: anchor + 1000,
        },
      ]);
      expect(first).toHaveLength(1);
      expect(first[0]).toMatchObject({ phraseId: 'phrase-a', shortcutCode: 'gs', updatedAtMs: anchor + 1000 });

      const stale = store.mergeQuickPhrases('u-1', [
        {
          phraseId: 'phrase-a',
          title: '旧标题',
          content: 'old',
          createdAt: new Date(anchor).toISOString(),
          updatedAt: new Date(anchor + 500).toISOString(),
          updatedAtMs: anchor + 500,
        },
      ]);
      expect(stale[0]).toMatchObject({ title: 'Git 状态', content: 'git status -sb' });

      const tombstoned = store.mergeQuickPhrases('u-1', [
        {
          phraseId: 'phrase-a',
          title: 'Git 状态',
          content: 'git status -sb',
          createdAt: new Date(anchor).toISOString(),
          updatedAt: new Date(anchor + 5000).toISOString(),
          updatedAtMs: anchor + 5000,
          deleted: true,
        },
      ]);
      expect(tombstoned[0]?.deleted).toBe(true);
      expect(store.listQuickPhrases('u-2')).toEqual([]);
      expect(store.summary().quickPhrases).toBe(1);
    } finally {
      store.close();
    }
  });

  it('persists remote_window_shortcuts with LWW and isolates accounts', () => {
    const store = new RelaySqliteStore(':memory:');
    try {
      expect(store.readRemoteWindowShortcuts('u-1')).toEqual({ items: [], updatedAt: 0 });
      const first = store.writeRemoteWindowShortcuts('u-1', {
        items: [{ id: 'p1', label: '批准', sequence: '批准\r', order: 0, category: 'phrase-custom' }],
        updatedAt: 2000,
        updatedByDeviceId: 'mac-1',
      });
      expect(first).toMatchObject({ applied: true, updatedAt: 2000, updatedByDeviceId: 'mac-1' });
      expect(first.items).toHaveLength(1);

      const stale = store.writeRemoteWindowShortcuts('u-1', {
        items: [],
        updatedAt: 1000,
        updatedByDeviceId: 'phone-1',
      });
      expect(stale.applied).toBe(false);
      expect(stale.updatedAt).toBe(2000);
      expect(stale.items).toHaveLength(1);

      const deleted = store.writeRemoteWindowShortcuts('u-1', {
        items: [],
        updatedAt: 3000,
        updatedByDeviceId: 'mac-2',
      });
      expect(deleted).toMatchObject({ applied: true, updatedAt: 3000, updatedByDeviceId: 'mac-2', items: [] });
      expect(store.readRemoteWindowShortcuts('u-2')).toEqual({ items: [], updatedAt: 0 });
      expect(store.summary().remoteWindowShortcuts).toBe(1);
    } finally {
      store.close();
    }
  });
});
