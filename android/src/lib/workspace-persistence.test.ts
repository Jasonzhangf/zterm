// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
});
