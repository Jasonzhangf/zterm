import { describe, expect, it } from 'vitest';
import {
  FILE_HUB_BEST_ROUTE_CHIP,
  FILE_HUB_BEST_ROUTE_TABLE,
  pruneExpiredFileHubManifest,
  removeFileHubManifestItem,
  upsertFileHubManifestItem,
  type FileHubItem,
} from './file-hub-chips.js';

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
});
