import { beforeEach, describe, expect, it } from 'vitest';
import {
  extractSharedGroupLayoutRecord,
  loadMacSharedGroupLayout,
  saveMacSharedGroupLayout,
} from './shared-group-layout-memory';
import {
  createInitialWorkbenchState,
  splitPaneInDirection,
  syncRemoteTiledPanels,
  type MacRemoteStreamSlotMeta,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from './workbench-model';

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => { data.clear(); },
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}

function makeSlot(targetId: string, pid: number, windowId: number, title: string, nx: number): MacRemoteStreamSlotMeta {
  return { targetId, pid, windowId, title, nx, ny: 0, nw: 0.5, nh: 1 };
}

function makePrimaryWorkbench(): { state: MacWorkbenchState; paneId: string; tabId: string } {
  const base = createInitialWorkbenchState();
  const pane = base.workspace.panes[0]!;
  const tab: MacWorkbenchTab = {
    id: 'primary-tab',
    kind: 'remote-stream',
    title: 'Studio · Safari',
    persistedHostId: 'host-studio',
    remoteStreamTargetId: 'app-safari-1',
    remoteStreamAppName: 'Safari',
    remoteStreamAppBundleId: 'com.apple.Safari',
    remoteStreamSelectedApps: [
      { targetId: 'app-safari-1', appName: 'Safari', appBundleId: 'com.apple.Safari', title: 'Safari' },
      { targetId: 'app-iterm-1', appName: 'iTerm2', appBundleId: 'com.googlecode.iterm2', title: 'iTerm2' },
    ],
  };
  return {
    state: {
      ...base,
      workspace: {
        ...base.workspace,
        panes: [{ ...pane, tabs: [tab], activeTabId: tab.id }],
        activePaneId: pane.id,
      },
    },
    paneId: pane.id,
    tabId: tab.id,
  };
}

function treeGeometry(node: MacWorkbenchState['paneTreeRoot']): unknown {
  if (!node) return null;
  if (node.type === 'leaf') return { id: node.id, type: 'leaf', paneId: node.pane.id };
  return {
    id: node.id,
    type: 'split',
    direction: node.direction,
    ratio: node.ratio,
    first: treeGeometry(node.first),
    second: treeGeometry(node.second),
  };
}

describe('shared-group-layout-memory', () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it('persists custom split ratio/direction without stream callbacks mutating paneTreeRoot', () => {
    const { state: base, paneId, tabId } = makePrimaryWorkbench();
    const splitState = splitPaneInDirection(base, paneId, 'right', {
      id: 'follower-tab-1',
      kind: 'remote-stream',
      title: 'iTerm2',
      remoteStreamSourceKey: tabId,
      remoteStreamTargetId: 'app-iterm-1',
    });
    const customized: MacWorkbenchState = {
      ...splitState,
      paneTreeRoot: splitState.paneTreeRoot?.type === 'split'
        ? { ...splitState.paneTreeRoot, direction: 'column', ratio: 0.7 }
        : splitState.paneTreeRoot,
    };
    const treeBefore = treeGeometry(customized.paneTreeRoot);
    const synced = syncRemoteTiledPanels(customized, paneId, tabId, [
      makeSlot('app-safari-1', 10, 100, 'Safari', 0),
      makeSlot('app-iterm-1', 20, 200, 'iTerm2', 0.5),
    ]);
    expect(treeGeometry(synced.paneTreeRoot)).toEqual(treeBefore);

    const record = extractSharedGroupLayoutRecord(synced, tabId, 'host:host-studio', 12345);
    expect(record).not.toBeNull();
    saveMacSharedGroupLayout(record!, storage);

    const loaded = loadMacSharedGroupLayout('host:host-studio', storage);
    expect(loaded?.tree.type).toBe('split');
    if (loaded?.tree.type === 'split') {
      expect(loaded.tree.direction).toBe('column');
      expect(loaded.tree.ratio).toBeCloseTo(0.7, 3);
    }
  });

  it('rebinds existing followers in-place by canonical app identity across PID/windowId changes without wiping ratios', () => {
    const { state: base, paneId, tabId } = makePrimaryWorkbench();
    const splitState = splitPaneInDirection(base, paneId, 'right', {
      id: 'follower-tab-1',
      kind: 'remote-stream',
      title: 'iTerm2',
      remoteStreamSourceKey: tabId,
      remoteStreamTargetId: 'app-iterm-1',
    });
    const customized: MacWorkbenchState = {
      ...splitState,
      paneTreeRoot: splitState.paneTreeRoot?.type === 'split'
        ? { ...splitState.paneTreeRoot, direction: 'column', ratio: 0.35 }
        : splitState.paneTreeRoot,
    };
    const originalPaneIds = customized.workspace.panes.map((p) => p.id);

    const rebound = syncRemoteTiledPanels(customized, paneId, tabId, [
      makeSlot('app-safari-new', 110, 1100, 'Safari', 0),
      makeSlot('app-iterm-new', 220, 2200, 'iTerm2', 0.5),
    ]);
    expect(rebound.workspace.panes.map((p) => p.id)).toEqual(originalPaneIds);
    expect(rebound.paneTreeRoot?.type).toBe('split');
    if (rebound.paneTreeRoot?.type === 'split') {
      expect(rebound.paneTreeRoot.direction).toBe('column');
      expect(rebound.paneTreeRoot.ratio).toBeCloseTo(0.35, 3);
    }
    const followerTab = rebound.workspace.panes.flatMap((p) => p.tabs).find((t) => t.remoteStreamSourceKey === tabId);
    expect(followerTab?.remoteStreamTargetId).toBe('app-iterm-new');
  });
});
