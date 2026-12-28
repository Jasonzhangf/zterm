// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveEffectiveQuadMainColumns, resolveQuadMainSplitCapacity } from '@zterm/shared';
import { listWorkspaceLayouts, loadWorkspaceLayout, persistWorkspace, readPersistedWorkspace, saveWorkspaceLayout } from './workspace-persistence';
import { STORAGE_KEYS } from './types';

describe('workspace-persistence', () => {
  beforeEach(() => {
    const storageBacking = new Map<string, string>();
    const storageShim = {
      get length() {
        return storageBacking.size;
      },
      clear() {
        storageBacking.clear();
      },
      getItem(key: string) {
        return storageBacking.has(key) ? storageBacking.get(key)! : null;
      },
      key(index: number) {
        return Array.from(storageBacking.keys())[index] ?? null;
      },
      removeItem(key: string) {
        storageBacking.delete(key);
      },
      setItem(key: string, value: string) {
        storageBacking.set(key, String(value));
      },
    } as Storage;
    vi.stubGlobal('localStorage', storageShim);
    localStorage.clear();
  });

  afterEach(() => {
    if (typeof localStorage?.clear === 'function') {
      localStorage.clear();
    }
  });

  it('whitelists stable layout fields and keeps a valid snapshot after an invalid overwrite', () => {
    const content = { kind: 'stream' as const, connectionRef: 'host', targetRef: 'app',
      appBundleId: ' org.editor ', ownerName: ' Editor ', password: 'secret', socket: 'live' };
    const tab = { id: 'slot', sessionId: 'runtime-only', content };
    const layout = { activePaneId: 'p', panes: [{ id: 'p', size: 1, activeTabId: tab.id, tabs: [tab] }] };
    expect(loadWorkspaceLayout('unknown')).toBeNull();
    expect(() => saveWorkspaceLayout(' ', layout)).toThrow();
    saveWorkspaceLayout('__proto__', layout);
    saveWorkspaceLayout('__proto__', layout);
    expect(listWorkspaceLayouts()).toEqual(['__proto__']);
    expect(() => saveWorkspaceLayout('__proto__', { ...layout, panes: [] })).toThrow();
    expect(loadWorkspaceLayout('__proto__')?.panes[0]?.tabs[0]).toEqual({
      id: 'slot', sessionId: 'slot', content: { kind: 'stream', connectionRef: 'host', targetRef: 'app',
        appBundleId: 'org.editor', ownerName: 'Editor' },
    });
    expect(localStorage.getItem(localStorage.key(0)!)).not.toMatch(/runtime-only|secret|live/);
  });

  it('treats pane count as the only split width truth and redistributes persisted pane sizes evenly', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.62, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-2', size: 0.23, activeTabId: 'tab-s2', tabs: [{ id: 'tab-s2', sessionId: 's2' }] },
        { id: 'pane-3', size: 0.15, activeTabId: 'tab-s3', tabs: [{ id: 'tab-s3', sessionId: 's3' }] },
      ],
      activePaneId: 'pane-2',
    }));

    const workspace = readPersistedWorkspace(['s1', 's2', 's3'], 's2');

    expect(workspace.activePaneId).toBe('pane-2');
    expect(workspace.panes).toHaveLength(3);
    expect(workspace.panes.map((pane) => pane.size)).toEqual([
      1 / 3,
      1 / 3,
      1 / 3,
    ]);
  });

  it('preserves a well-formed empty pane without manufacturing pane identity', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { id: 'pane-empty-explicit', size: 0.5, activeTabId: '', tabs: [] },
      ],
      activePaneId: 'pane-empty-explicit',
    }));

    const workspace = readPersistedWorkspace(['s1'], 's1');

    expect(workspace.activePaneId).toBe('pane-empty-explicit');
    expect(workspace.panes.map((pane) => pane.id)).toEqual(['pane-1', 'pane-empty-explicit']);
    expect(workspace.panes[1]).toEqual({
      id: 'pane-empty-explicit',
      size: 0.5,
      activeTabId: '',
      tabs: [],
    });
  });

  it('rejects malformed empty panes instead of inventing an id, size, or active tab', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 0.5, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
        { tabs: [] },
        { id: 'pane-empty-bad-active', size: 0.5, tabs: [] },
      ],
      activePaneId: 'pane-empty-bad-active',
    }));

    expect(() => readPersistedWorkspace(['s1'], 's1')).toThrow(
      /workspace pane 1 must declare explicit id and positive size/,
    );
  });

  it('rejects persisted panes whose activeTabId does not point at a declared tab', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        { id: 'pane-1', size: 1, activeTabId: 'tab-missing', tabs: [{ id: 'tab-s1', sessionId: 's1' }] },
      ],
      activePaneId: 'pane-1',
    }));

    expect(() => readPersistedWorkspace(['s1'], 's1')).toThrow(
      /workspace pane 0 activeTabId must reference a declared tab/,
    );
  });

  it('rejects persisted workspace states with no panes instead of manufacturing a default pane', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [],
      activePaneId: '',
    }));

    expect(() => readPersistedWorkspace(['s1'], 's1')).toThrow(
      /workspace state must declare at least one pane/,
    );
  });

  it('rejects persisted panes with any malformed tab instead of truncating to the valid tabs', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({
      panes: [
        {
          id: 'pane-1',
          size: 1,
          activeTabId: 'tab-s1',
          tabs: [
            { id: 'tab-s1', sessionId: 's1' },
            { id: 'tab-bad' },
          ],
        },
      ],
      activePaneId: 'pane-1',
    }));

    expect(() => readPersistedWorkspace(['s1'], 's1')).toThrow(
      /workspace pane 0 tab 1 must declare explicit id and sessionId/,
    );
  });

  it('rejects invalid workspace JSON instead of replacing persisted truth with a generated workspace', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, '{bad-json');

    expect(() => readPersistedWorkspace(['s1'], 's1')).toThrow(SyntaxError);
    expect(errorSpy).toHaveBeenCalledWith(
      '[workspace-persistence] Failed to parse workspace:',
      expect.any(SyntaxError),
    );
    errorSpy.mockRestore();
  });

  it('rejects unknown persisted workspace schema instead of replacing it with a generated workspace', () => {
    localStorage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify({ unexpected: true }));

    expect(() => readPersistedWorkspace(['s1'], 's1')).toThrow(
      /persisted workspace must match the workspace or legacy terminal layout schema/,
    );
  });

  it('does not log or throw when browser storage is unavailable in local harness mode', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {} as Storage);

    const workspace = readPersistedWorkspace(['s1', 's2'], 's2');

    expect(workspace.panes).toHaveLength(1);
    expect(workspace.panes[0]?.tabs.map((tab) => tab.sessionId)).toEqual(['s1', 's2']);
    expect(errorSpy).not.toHaveBeenCalled();

    persistWorkspace(workspace);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('round trips a workspace book without pruning unresolved pane references', async () => {
    const { persistWorkspaceBook, readPersistedWorkspaceBook } = await import('./workspace-persistence');
    const book = {
      version: 1 as const,
      activeWorkspaceId: 'work-b',
      autoRestore: true,
      pages: [
        {
          id: 'work-a',
          title: 'A',
          layout: {
            panes: [{ id: 'pane-a', size: 1, tabs: [{ id: 'tab-old', sessionId: 'offline-session' }], activeTabId: 'tab-old' }],
            activePaneId: 'pane-a',
          },
        },
        {
          id: 'work-b',
          title: 'B',
          layout: {
            panes: [
              { id: 'pane-b1', size: 0.5, tabs: [{ id: 'tab-live', sessionId: 'live-session' }], activeTabId: 'tab-live' },
              { id: 'pane-b2', size: 0.5, tabs: [], activeTabId: '' },
            ],
            activePaneId: 'pane-b2',
          },
        },
      ],
    };

    persistWorkspaceBook(book);

    expect(readPersistedWorkspaceBook()).toMatchObject(book);
  });

  it('persists up to 16 quad panes and supports rename, delete, and sync bindings', async () => {
    const {
      deleteWorkspaceLayout,
      readWorkspaceLayoutSyncBindings,
      renameWorkspaceLayout,
      upsertWorkspaceLayoutSyncBinding,
    } = await import('./workspace-persistence');
    const tenLayout = {
      activePaneId: 'pane-1',
      quadLayout: 'bottom' as const,
      panes: Array.from({ length: 10 }, (_, idx) => ({
        id: `pane-${idx + 1}`,
        size: 0.1,
        activeTabId: `tab-${idx + 1}`,
        tabs: [
          {
            id: `tab-${idx + 1}`,
            sessionId: `tab-${idx + 1}`,
            content: {
              kind: 'stream' as const,
              connectionRef: 'host-1',
              targetRef: `app-${idx + 1}`,
              title: `App ${idx + 1}`,
            },
          },
        ],
      })),
    };
    saveWorkspaceLayout('Ten Windows', tenLayout);
    upsertWorkspaceLayoutSyncBinding('Ten Windows', {
      cloudId: 'cloud-10',
      lastSyncedVersion: 1,
      lastSyncedHash: 'hash-1',
      syncedAt: 1000,
    });
    expect(loadWorkspaceLayout('Ten Windows')?.panes).toHaveLength(10);

    renameWorkspaceLayout('Ten Windows', 'Ten Windows v2');
    expect(loadWorkspaceLayout('Ten Windows')).toBeNull();
    expect(loadWorkspaceLayout('Ten Windows v2')?.panes).toHaveLength(10);
    expect(readWorkspaceLayoutSyncBindings()['Ten Windows v2']?.cloudId).toBe('cloud-10');

    expect(deleteWorkspaceLayout('Ten Windows v2')).toBe(true);
    expect(listWorkspaceLayouts()).toEqual([]);
    expect(readWorkspaceLayoutSyncBindings()['Ten Windows v2']).toBeUndefined();
  });

  it('resolves legacy IP and canonical daemon refs across table tiers without ambiguous fallback', async () => {
    const { resolveWorkspaceHostByConnectionRef } = await import('./workspace-persistence');
    const hosts = [
      {
        id: 'relay-device:mac-studio:mac-studio',
        createdAt: 1,
        name: 'Mac Studio',
        bridgeHost: '192.168.0.3',
        bridgePort: 3333,
        daemonHostId: 'mac-studio',
        relayDeviceId: 'mac-studio-dev',
        tailscaleHost: '100.66.1.82',
        sessionName: 'main',
        authType: 'password' as const,
        tags: [],
        pinned: false,
      },
      {
        id: 'dup-1',
        createdAt: 2,
        name: 'Dup 1',
        bridgeHost: '10.0.0.5',
        bridgePort: 3333,
        sessionName: 's1',
        authType: 'password' as const,
        tags: [],
        pinned: false,
      },
      {
        id: 'dup-2',
        createdAt: 3,
        name: 'Dup 2',
        bridgeHost: '10.0.0.5',
        bridgePort: 3333,
        sessionName: 's2',
        authType: 'password' as const,
        tags: [],
        pinned: false,
      },
    ];
    expect(resolveWorkspaceHostByConnectionRef(hosts, 'relay-device:mac-studio:mac-studio')?.id).toBe('relay-device:mac-studio:mac-studio');
    expect(resolveWorkspaceHostByConnectionRef(hosts, 'mac-studio')?.id).toBe('relay-device:mac-studio:mac-studio');
    expect(resolveWorkspaceHostByConnectionRef(hosts, 'mac-studio-dev')?.id).toBe('relay-device:mac-studio:mac-studio');
    expect(resolveWorkspaceHostByConnectionRef(hosts, '100.66.1.82')?.id).toBe('relay-device:mac-studio:mac-studio');
    expect(resolveWorkspaceHostByConnectionRef(hosts, '192.168.0.3:3333')?.id).toBe('relay-device:mac-studio:mac-studio');
    expect(resolveWorkspaceHostByConnectionRef(hosts, '10.0.0.5')).toBeUndefined();
    expect(resolveWorkspaceHostByConnectionRef(hosts, 'dup-2')?.id).toBe('dup-2');
    expect(resolveWorkspaceHostByConnectionRef([{
      id: 'bridge-preset:local-mac',
      createdAt: 4,
      name: 'Mac Studio',
      bridgeHost: '192.168.0.3',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      sessionName: '',
      authType: 'password' as const,
      tags: [],
      pinned: false,
    }], 'relay-device:mac-studio:mac-studio')?.id).toBe('bridge-preset:local-mac');
    expect(resolveWorkspaceHostByConnectionRef([{
      id: 'relay-device:dev-1:mac-studio',
      createdAt: 5,
      name: 'Mac Studio',
      bridgeHost: '',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      tailscaleHost: '100.66.1.82',
      sessionName: '',
      authType: 'password' as const,
      tags: [],
      pinned: false,
    }], 'bridge-preset:100.66.1.82:3333')?.id).toBe('relay-device:dev-1:mac-studio');
  });

  it('persists, normalizes, and round-trips quadMainColumns, quadMainPaneIds, atlasPolicyOverride, and streamIsolation without phone degradation mutation', () => {
    const layout = {
      activePaneId: 'p1',
      quadLayout: 'left' as const,
      quadMainColumns: 3 as const,
      quadMainPaneIds: ['p1', 'p2', 'p3', 'p2', 'missing-id'],
      atlasPolicyOverride: 'multi-primary-quarter' as const,
      panes: [
        { id: 'p1', size: 0.25, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 't1', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:1', title: 'One' } }] },
        { id: 'p2', size: 0.25, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 't2', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:2', title: 'Two', streamIsolation: 'solo' as const } }] },
        { id: 'p3', size: 0.25, activeTabId: 't3', tabs: [{ id: 't3', sessionId: 't3', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:3', title: 'Three' } }] },
        { id: 'p4', size: 0.25, activeTabId: 't4', tabs: [{ id: 't4', sessionId: 't4', content: { kind: 'stream' as const, connectionRef: 'Mac', targetRef: 'app:4', title: 'Four' } }] },
      ],
    };

    saveWorkspaceLayout('Tablet 3-Col', layout);
    const loaded = loadWorkspaceLayout('Tablet 3-Col')!;
    expect(loaded.quadMainColumns).toBe(3);
    expect(loaded.quadMainPaneIds).toEqual(['p1', 'p2', 'p3']);
    expect(loaded.atlasPolicyOverride).toBe('multi-primary-quarter');
    expect(loaded.panes[1]?.tabs[0]?.content).toMatchObject({ streamIsolation: 'solo' });

    // Opening on a narrow phone degrades only the projection, never the persisted fields.
    const phoneCap = resolveQuadMainSplitCapacity({
      stageWidth: 390,
      stageHeight: 844,
      quadLayout: loaded.quadLayout === 'auto' ? undefined : loaded.quadLayout,
      visibleSlotCount: loaded.panes.length,
    });
    expect(resolveEffectiveQuadMainColumns(loaded.quadMainColumns, phoneCap, loaded.panes.length)).toBe(1);
    expect(loaded.quadMainColumns).toBe(3);
    expect(loaded.quadMainPaneIds).toEqual(['p1', 'p2', 'p3']);

    // Direct workspace persistence round-trip & invalid value normalization
    persistWorkspace({
      ...loaded,
      quadMainColumns: 9 as unknown as 1 | 2 | 3,
      atlasPolicyOverride: 'bogus' as unknown as 'auto',
    });
    const reread = readPersistedWorkspace();
    expect(reread.quadMainColumns).toBeUndefined();
    expect(reread.quadMainPaneIds).toEqual(['p1', 'p2', 'p3']);
    expect(reread.atlasPolicyOverride).toBe('auto');

    // Single-pane layout preserves explicit atlasPolicyOverride
    persistWorkspace({
      activePaneId: 'solo',
      quadLayout: 'auto',
      atlasPolicyOverride: 'uniform-native',
      panes: [{ id: 'solo', size: 1, activeTabId: 't1', tabs: [{ id: 't1', sessionId: 't1', content: { kind: 'stream', connectionRef: 'Mac', targetRef: 'app:1' } }] }],
    });
    expect(readPersistedWorkspace().atlasPolicyOverride).toBe('uniform-native');
  });
});
