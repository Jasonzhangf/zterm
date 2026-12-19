import { describe, expect, it } from 'vitest';
import {
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  FILE_HUB_STORAGE_APP_ID,
  FILE_HUB_STORAGE_CAPABILITY,
  FILE_HUB_STORAGE_SELECTION_CHIP,
  FILE_HUB_STORAGE_SELECTION_TABLE,
  buildFileHubShareRelPath,
  extractStorageDeviceFromRelayDevice,
  mergeFileHubManifestWithShareEntries,
  mergeFileHubStorageDeviceOptions,
  parseAccountFileHubConfig,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  resolveFileHubShareDir,
  upsertFileHubManifestItem,
  type FileHubItem,
} from './file-hub-chips.js';
import type { RelayDirectoryDevice } from '../connection/relay-directory.js';

describe('file-hub best-route and manifest chips', () => {
  it('selects LAN P2P for single online LAN peer and T2S hub for multi-device or offline', () => {
    expect(
      FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
        preference: 'auto',
        targetScope: 'single-online',
        t2sAvailable: true,
        directPath: 'lan',
      }).route,
    ).toBe('direct-lan-p2p');

    expect(
      FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
        preference: 'auto',
        targetScope: 'multi-or-offline',
        t2sAvailable: true,
        directPath: 'lan',
      }).route,
    ).toBe('t2s-shared-hub');

    expect(
      FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
        preference: 'auto',
        targetScope: 'single-online',
        t2sAvailable: true,
        directPath: 'tailscale',
      }).route,
    ).toBe('direct-tailscale-p2p');

    expect(
      FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
        preference: 'direct',
        targetScope: 'multi-or-offline',
        t2sAvailable: true,
        directPath: 'tailscale',
      }).route,
    ).toBe('direct-tailscale-p2p');
  });

  it('upserts, prunes expired items, and removes items cleanly from hub manifest', () => {
    const activeItem: FileHubItem = {
      itemId: 'hub-1',
      fileName: 'report.pdf',
      bytes: 1024,
      sha256: 'abc',
      sourceDevice: 'mac-studio',
      targetDevices: ['*'],
      route: 't2s-shared-hub',
      storageKind: 't2s-hub',
      hubRelPath: 'files/hub-1-report.pdf',
      createdAt: '2026-12-17T00:00:00.000Z',
      expiresAt: '2026-12-20T00:00:00.000Z',
    };
    const expiredItem: FileHubItem = {
      ...activeItem,
      itemId: 'hub-old',
      expiresAt: '2026-12-10T00:00:00.000Z',
    };
    const now = Date.parse('2026-12-17T01:00:00.000Z');
    const seeded = upsertFileHubManifestItem(
      { schemaVersion: 'zterm-file-hub/v1', updatedAt: '2026-12-16T00:00:00.000Z', items: [expiredItem] },
      activeItem,
      now,
    );
    expect(pruneExpiredFileHubManifest(seeded, now).items.map((i) => i.itemId)).toEqual(['hub-1']);
    expect(removeFileHubManifestItem(seeded, 'hub-1', now).items).toHaveLength(0);
  });

  it('extracts daemon-registered storage devices, merges account options, and builds share paths', () => {
    const t2sDirectoryDevice: RelayDirectoryDevice = {
      deviceId: 't2s',
      deviceName: 't2s',
      platform: 'linux',
      appVersion: '0.1.6',
      client: { connected: false, lastSeenAt: '2026-12-18T00:00:00.000Z' },
      daemon: {
        hostId: 't2s',
        version: '0.1.6',
        presence: { connected: true, lastSeenAt: '2026-12-18T00:00:00.000Z' },
        endpoints: [],
        sessions: [],
        apps: [
          {
            appId: FILE_HUB_STORAGE_APP_ID,
            instanceId: 'storage-node',
            version: '0.1.6',
            protocolVersion: 1,
            status: 'online',
            capabilities: [FILE_HUB_STORAGE_CAPABILITY, 'nas-share'],
            metadata: {
              role: 'storage',
              storageKind: 'nas',
              defaultStorageRoot: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
              shareSubdir: 'share',
              mountHint: '~/Mounts/t2s-nvme11/zterm-hub',
              label: 'T2S NAS',
            },
            updatedAt: '2026-12-18T00:00:00.000Z',
          },
        ],
      },
    };

    const extracted = extractStorageDeviceFromRelayDevice(t2sDirectoryDevice);
    expect(extracted).toEqual({
      deviceId: 't2s',
      daemonHostId: 't2s',
      displayName: 'T2S NAS',
      storageKind: 'nas',
      defaultRootPath: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
      shareDirName: 'share',
      localMountPath: '~/Mounts/t2s-nvme11/zterm-hub',
      connected: true,
      source: 'daemon-registered',
    });

    const parsedConfig = parseAccountFileHubConfig({
      schemaVersion: 1,
      defaultStorageDeviceId: 't2s',
      defaultStorageRoot: '/tmp/zfsv3/nvme11/18675515367a/data/zterm-hub',
      shareDirName: '/share/',
      registeredStorageDevices: [
        {
          deviceId: 'backup-nas',
          displayName: 'Backup NAS',
          storageKind: 'nas',
          defaultRootPath: '/srv/backup-hub',
          shareDirName: 'share',
          source: 'account-configured',
        },
      ],
    });
    expect(parsedConfig.shareDirName).toBe('share');

    const merged = mergeFileHubStorageDeviceOptions([t2sDirectoryDevice], parsedConfig);
    expect(merged.map((d) => d.deviceId)).toEqual(['t2s', 'backup-nas']);
    expect(merged[0]!.connected).toBe(true);
    expect(resolveFileHubShareDir('/srv/zterm-hub/', '/share/')).toBe('/srv/zterm-hub/share');

    const existing: FileHubItem[] = [
      {
        itemId: 'hub-1',
        fileName: 'report.pdf',
        bytes: 100,
        sha256: 'aaa',
        sourceDevice: 'mac',
        targetDevices: ['*'],
        route: 't2s-shared-hub',
        storageKind: 't2s-hub',
        hubRelPath: 'share/report.pdf',
        createdAt: '2026-12-18T00:00:00.000Z',
      },
    ];
    expect(buildFileHubShareRelPath('notes.txt', existing, 'hub-abc123', 'share')).toBe('share/notes.txt');
    expect(buildFileHubShareRelPath('report.pdf', existing, 'hub-abc123', 'share')).toBe('share/report-abc123.pdf');

    expect(
      FILE_HUB_BEST_ROUTE_CHIP.run(FILE_HUB_BEST_ROUTE_TABLE, {
        preference: 'hub',
        targetScope: 'single-online',
        t2sAvailable: true,
        directPath: 'lan',
      }).route,
    ).toBe('t2s-shared-hub');

    expect(
      FILE_HUB_STORAGE_SELECTION_CHIP.run(FILE_HUB_STORAGE_SELECTION_TABLE, {
        hasExplicitMountOverride: false,
        hasAccountDefaultDevice: true,
        hasRegisteredStorageDevice: true,
        hasLocalMountHint: false,
      }),
    ).toBe('configured-storage-device');

    const mergedWithShare = mergeFileHubManifestWithShareEntries(
      existing,
      [
        { name: 'report.pdf', isDir: false, size: 100, mtimeMs: Date.parse('2026-12-18T00:00:00.000Z') },
        { name: 'legacy-build.apk', isDir: false, size: 4096, mtimeMs: Date.parse('2026-12-18T01:00:00.000Z') },
        { name: 'subfolder', isDir: true, size: 0, mtimeMs: Date.parse('2026-12-18T02:00:00.000Z') },
      ],
      { shareDirName: 'share', storageDeviceId: 't2s', storageRoot: '/srv/zterm-hub' },
    );
    expect(mergedWithShare.map((i) => i.itemId)).toEqual(['share:legacy-build.apk', 'hub-1']);
    expect(mergedWithShare[0]).toMatchObject({
      fileName: 'legacy-build.apk',
      bytes: 4096,
      hubRelPath: 'share/legacy-build.apk',
      storageDeviceId: 't2s',
      storageRoot: '/srv/zterm-hub',
    });
  });
});
