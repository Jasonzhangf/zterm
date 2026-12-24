import { describe, expect, it } from 'vitest';
import type { StorageLike } from '@zterm/shared';
import {
  createWindowsWorkspaceState,
  openWindowsWorkspaceTab,
  resizeWindowsWorkspaceSplit,
  splitWindowsWorkspace,
  zoomWindowsWorkspacePane,
} from './windows-workspace';
import {
  WINDOWS_WORKSPACE_LAYOUT_STORAGE_KEY,
  persistWindowsWorkspace,
  readPersistedWindowsWorkspace,
} from './windows-workspace-persistence';

function createMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

describe('windows-workspace-persistence', () => {
  it('round-trips multi-pane split tree, split ratio, all tabs, active pane, and zoomed state', () => {
    const storage = createMemoryStorage();
    let state = createWindowsWorkspaceState();
    state = openWindowsWorkspaceTab(state, {
      bridgeHost: '100.66.1.10',
      bridgePort: 3333,
      sessionName: 'alpha',
      authToken: 'tok-a',
    });
    state = openWindowsWorkspaceTab(state, {
      bridgeHost: '100.66.1.10',
      bridgePort: 3333,
      sessionName: 'beta',
    });
    state = splitWindowsWorkspace(state, {
      bridgeHost: '100.66.1.11',
      bridgePort: 3334,
      sessionName: 'gamma',
    }, 'right');
    if (state.tree.type !== 'split') throw new Error('expected split root');
    state = resizeWindowsWorkspaceSplit(state, state.tree.id, 0.35);
    state = zoomWindowsWorkspacePane(state, state.activePaneId);

    persistWindowsWorkspace(state, storage);
    const restored = readPersistedWindowsWorkspace(storage);

    expect(restored.tree.type).toBe('split');
    if (restored.tree.type === 'split') {
      expect(restored.tree.ratio).toBeCloseTo(0.35, 4);
      expect(restored.tree.direction).toBe('row');
    }
    expect(restored.panes).toHaveLength(2);
    expect(restored.panes[0]!.tabs.map((t) => t.title)).toEqual(['alpha', 'beta']);
    expect(restored.panes[1]!.tabs.map((t) => t.title)).toEqual(['gamma']);
    expect(restored.activePaneId).toBe(state.activePaneId);
    expect(restored.zoomedPaneId).toBe(state.zoomedPaneId);
  });

  it('fails closed to a fresh workspace on missing or corrupt JSON', () => {
    const storage = createMemoryStorage();
    expect(readPersistedWindowsWorkspace(storage).panes).toHaveLength(1);

    storage.setItem(WINDOWS_WORKSPACE_LAYOUT_STORAGE_KEY, '{not-json');
    const fromCorrupt = readPersistedWindowsWorkspace(storage);
    expect(fromCorrupt.panes).toHaveLength(1);
    expect(fromCorrupt.panes[0]!.tabs[0]!.target).toBeNull();

    storage.setItem(WINDOWS_WORKSPACE_LAYOUT_STORAGE_KEY, JSON.stringify({ version: 99, tree: null }));
    const fromWrongVersion = readPersistedWindowsWorkspace(storage);
    expect(fromWrongVersion.panes).toHaveLength(1);
  });
});
