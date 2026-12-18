import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SyncedWindowGroupDraft } from '@zterm/shared/workspace/synced-layout';
import {
  RelayLayoutSyncStore,
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
} from './layout-sync-store';

function makeDraft(name = 'Studio Quartet', count = 2): SyncedWindowGroupDraft {
  const items = Array.from({ length: count }, (_, idx) => ({
    id: `item-${idx + 1}`,
    host: {
      daemonHostId: 'daemon-1',
      deviceId: 'dev-1',
      hostname: 'Studio.local',
      displayName: 'Studio',
    },
    target: {
      kind: 'window' as const,
      appBundleId: 'com.apple.Terminal',
      appName: 'Terminal',
      windowTitle: `Pane ${idx + 1}`,
    },
  }));
  return {
    name,
    primaryItemId: items[0].id,
    items,
  };
}

describe('RelayLayoutSyncStore', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function createStore(): { store: RelayLayoutSyncStore; filePath: string } {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-layout-sync-store-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'synced-layouts.json');
    return { store: new RelayLayoutSyncStore(filePath), filePath };
  }

  it('performs create, list, get, update, rename, and delete with atomic persistence', () => {
    const { store, filePath } = createStore();
    const created = store.createLayout('user-1', {
      draft: makeDraft('Morning Desk', 4),
      updatedByDeviceId: 'mac-1',
    });
    expect(created.version).toBe(1);
    expect(created.name).toBe('Morning Desk');
    expect(store.listLayouts('user-1')).toHaveLength(1);
    expect(store.listLayouts('user-2')).toHaveLength(0);

    const updated = store.updateLayout('user-1', created.id, {
      draft: makeDraft('Morning Desk Renamed', 5),
      expectedVersion: 1,
      updatedByDeviceId: 'android-1',
    });
    expect(updated.version).toBe(2);
    expect(updated.name).toBe('Morning Desk Renamed');
    expect(updated.items).toHaveLength(5);

    const reloaded = new RelayLayoutSyncStore(filePath);
    expect(reloaded.getLayout('user-1', created.id)).toEqual(updated);

    expect(reloaded.deleteLayout('user-1', created.id, { expectedVersion: 2 })).toEqual({
      deletedId: created.id,
    });
    expect(reloaded.listLayouts('user-1')).toHaveLength(0);
    expect(() => reloaded.getLayout('user-1', created.id)).toThrow(SyncedLayoutNotFoundError);
  });

  it('rejects duplicate names and stale expectedVersion with 409 SyncedLayoutConflictError', () => {
    const { store } = createStore();
    const first = store.createLayout('user-1', { draft: makeDraft('Shared Work', 2) });
    expect(() =>
      store.createLayout('user-1', { draft: makeDraft('  shared work  ', 1) }),
    ).toThrowError(SyncedLayoutConflictError);

    const updated = store.updateLayout('user-1', first.id, {
      draft: makeDraft('Shared Work', 3),
      expectedVersion: 1,
    });
    expect(updated.version).toBe(2);

    try {
      store.updateLayout('user-1', first.id, {
        draft: makeDraft('Shared Work', 4),
        expectedVersion: 1,
      });
      throw new Error('expected conflict');
    } catch (error) {
      expect(error).toBeInstanceOf(SyncedLayoutConflictError);
      expect((error as SyncedLayoutConflictError).code).toBe('version_conflict');
      expect((error as SyncedLayoutConflictError).current.version).toBe(2);
    }
  });
});
