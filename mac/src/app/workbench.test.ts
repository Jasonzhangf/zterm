/**
 * Mac workbench pane state 真源测试。
 *
 * 跑法：临时复制到 packages/shared/src/_mac_workbench.test.ts，shared vitest 跑。
 * mac workspace 暂未装 vitest devDep，所以测试 fixture 集中在 shared 内跑。
 * 验证 pane 状态机接入 shared workspace-model 后行为正确。
 */

import { describe, expect, it } from 'vitest';
import {
  activateTab,
  appendEmptyTab,
  closeTab,
  createInitialWorkbenchState,
  openConnectionInWorkbench,
  openLocalTmuxInWorkbench,
  setLauncherOpen,
  splitActivePaneRight,
  splitPaneInDirection,
  resolveActiveTab,
  moveTabToPane,
  beginPendingSessionReplacement,
  syncRemoteTiledPanels,
  updateRemoteStreamTabTarget,
  detachSinglePanelFromHostGroup,
  listWorkbenchRemoteStreamScopes,
  resolveMacTabRemoteStreamScope,
  openStandaloneAppPanels,
  rejoinPanelToHostGroup,
  createWorkspaceRecordFromWorkbenchState,
  createWorkbenchStateFromWorkspaceRecord,
  type MacWorkbenchState,
} from './workbench';
import type { EditableHost } from '@zterm/shared';

function makeTarget(name: string): EditableHost {
  return {
    name,
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName: name,
    authType: 'password',
    tags: [],
    pinned: false,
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

describe('Mac workbench pane state', () => {
  it('initial state has one pane with one empty tab', () => {
    const state = createInitialWorkbenchState();
    expect(state.workspace.panes.length).toBe(1);
    expect(state.workspace.panes[0].tabs.length).toBe(1);
    expect(state.workspace.panes[0].tabs[0].kind).toBe('empty');
  });

  it('openConnectionInWorkbench replaces empty active tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('dev'));
    expect(state.workspace.panes.length).toBe(1);
    expect(state.workspace.panes[0].tabs[0].kind).toBe('connection');
    expect(state.workspace.panes[0].tabs[0].title).toBe('dev');
  });

  it('openConnectionInWorkbench appends when active pane has live tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    expect(state.workspace.panes[0].tabs.length).toBe(2);
  });

  it('openLocalTmuxInWorkbench replaces an empty active tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openLocalTmuxInWorkbench(state, 'rcc');
    expect(state.workspace.panes.length).toBe(1);
    expect(state.workspace.panes[0].tabs[0].kind).toBe('local-tmux');
    expect(state.workspace.panes[0].tabs[0].localSessionName).toBe('rcc');
  });

  it('openLocalTmuxInWorkbench appends when active pane has a live tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openLocalTmuxInWorkbench(state, 'zterm', { append: true });
    expect(state.workspace.panes[0].tabs.length).toBe(2);
    expect(state.workspace.panes[0].tabs[1].kind).toBe('local-tmux');
  });

  it('splitActivePaneRight adds an empty pane', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('dev'));
    state = splitActivePaneRight(state);
    expect(state.workspace.panes.length).toBe(2);
    expect(state.workspace.panes[1].tabs[0].kind).toBe('empty');
  });

  it('splitActivePaneRight allows splitting beyond 4 panes without artificial ceiling', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    state = splitActivePaneRight(state);
    expect(state.workspace.panes.length).toBe(6);
  });

  it('closeTab on last tab keeps the pane alive (>=1 pane rule)', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    const onlyTab = state.workspace.panes[0].tabs[0];
    state = closeTab(state, onlyTab.id);
    expect(state.workspace.panes.length).toBe(1);
  });

  it('closeTab drops the pane when removing last tab and other panes exist', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    const lastPane = state.workspace.panes[1];
    const lastTab = lastPane.tabs[0];
    state = closeTab(state, lastTab.id);
    expect(state.workspace.panes.length).toBe(1);
  });

  it('closeTab redirects activePaneId when removing the active pane', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    const activePane = state.workspace.panes.find((pane) => pane.id === state.workspace.activePaneId)!;
    state = closeTab(state, activePane.tabs[0].id);
    expect(state.workspace.panes.length).toBe(1);
    expect(state.workspace.panes.some((pane) => pane.id === state.workspace.activePaneId)).toBe(true);
    expect(state.workspace.activePaneId).not.toBe(activePane.id);
  });

  it('moveTabToPane moves connection tab between panes', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    state = splitActivePaneRight(state);
    const paneA = state.workspace.panes[0];
    const paneB = state.workspace.panes[1];
    state = moveTabToPane(state, paneA.id, paneA.tabs[1].id, paneB.id);
    expect(state.workspace.panes[0].tabs.length).toBe(1);
    expect(state.workspace.panes[0].tabs[0].title).toBe('a');
    expect(state.workspace.panes[1].tabs.length).toBe(1);
    expect(state.workspace.panes[1].tabs[0].title).toBe('b');
  });

  it('moveTabToPane leaves a source sentinel when moving the only live tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    const paneA = state.workspace.panes[0];
    const paneB = state.workspace.panes[1];

    state = moveTabToPane(state, paneA.id, paneA.tabs[0].id, paneB.id);

    expect(state.workspace.panes[0].tabs).toHaveLength(1);
    expect(state.workspace.panes[0].tabs[0].kind).toBe('empty');
    expect(state.workspace.panes[1].tabs).toHaveLength(1);
    expect(state.workspace.panes[1].tabs[0].title).toBe('a');
  });

  it('beginPendingSessionReplacement opens the chooser without removing the selected tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = splitActivePaneRight(state);
    state = openConnectionInWorkbench(state, makeTarget('b'));
    const activePane = state.workspace.panes.find((pane) => pane.id === state.workspace.activePaneId)!;
    const oldTabId = activePane.activeTabId;

    state = beginPendingSessionReplacement(state, activePane.id, oldTabId);

    const nextPane = state.workspace.panes.find((pane) => pane.id === activePane.id)!;
    expect(state.workspace.activePaneId).toBe(activePane.id);
    expect(state.launcherOpen).toBe(true);
    expect(state.pendingSessionReplacement).toEqual({ paneId: activePane.id, tabId: oldTabId });
    expect(nextPane.tabs).toHaveLength(1);
    expect(nextPane.tabs[0].kind).toBe('connection');
    expect(nextPane.activeTabId).toBe(oldTabId);
    expect(nextPane.tabs[0].id).toBe(oldTabId);
  });

  it('openConnectionInWorkbench consumes a pending replacement in its original pane', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    const pane = state.workspace.panes[0];
    state = beginPendingSessionReplacement(state, pane.id, pane.tabs[0].id);
    state = splitActivePaneRight(state);
    state = openConnectionInWorkbench(state, makeTarget('c'));

    expect(state.workspace.panes.find((candidate) => candidate.id === pane.id)?.tabs.map((tab) => tab.title)).toEqual(['c', 'b']);
    expect(state.workspace.panes[0].tabs.every((tab) => tab.kind !== 'empty')).toBe(true);
    expect(state.pendingSessionReplacement).toBeUndefined();
    expect(state.launcherOpen).toBe(false);
  });

  it('setLauncherOpen cancels pending replacement without mutating the tab', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    const pane = state.workspace.panes[0];
    state = beginPendingSessionReplacement(state, pane.id, pane.activeTabId);
    state = setLauncherOpen(state, false);

    expect(state.pendingSessionReplacement).toBeUndefined();
    expect(state.workspace.panes[0].tabs.map((tab) => tab.title)).toEqual(['a']);
    expect(state.workspace.panes[0].tabs[0].kind).toBe('connection');
  });

  it('resolveActiveTab returns connection tab when active', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('dev'));
    const active = resolveActiveTab(state);
    expect(active).not.toBeNull();
    expect(active?.title).toBe('dev');
  });

  it('appendEmptyTab adds a tab to active pane', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = appendEmptyTab(state);
    const pane = state.workspace.panes[0];
    expect(pane.tabs.length).toBe(2);
    expect(pane.tabs[1].kind).toBe('empty');
  });

  it('activateTab switches active tab inside its pane', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('a'));
    state = appendEmptyTab(state);
    state = openConnectionInWorkbench(state, makeTarget('b'), { append: true });
    const pane = state.workspace.panes[0];
    state = activateTab(state, pane.tabs[0].id);
    expect(state.workspace.panes[0].activeTabId).toBe(pane.tabs[0].id);
    expect(activateTab(state, 'stale-tab')).toBe(state);
  });

  it('setLauncherOpen toggles launcher state without touching panes', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = setLauncherOpen(state, true);
    expect(state.launcherOpen).toBe(true);
    const paneCount = state.workspace.panes.length;
    state = setLauncherOpen(state, false);
    expect(state.workspace.panes.length).toBe(paneCount);
  });

  it('syncRemoteTiledPanels never splits, closes, or mutates paneTreeRoot on stream slot updates', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;

    const singleTreeBefore = treeGeometry(state.paneTreeRoot);
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'a', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppA' },
      { targetId: 'b', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppB' },
    ]);
    expect(state.workspace.panes).toHaveLength(1);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(singleTreeBefore);
    expect(state.workspace.panes[0]!.tabs[0]!.remoteStreamSlot?.targetId).toBe('a');

    state = splitPaneInDirection(state, sourcePane.id, 'right', {
      id: 'follower-b',
      kind: 'remote-stream',
      title: 'AppB',
      runtimeKey: sourceTab.runtimeKey,
      persistedHostId: sourceTab.persistedHostId,
      draftTarget: sourceTab.draftTarget,
      remoteStreamSourceKey: sourceTab.id,
      remoteStreamTargetId: 'b',
    });
    const splitTreeBefore = treeGeometry(state.paneTreeRoot);
    expect(state.workspace.panes).toHaveLength(2);

    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'a', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppA' },
      { targetId: 'b', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppB' },
      { targetId: 'c', pid: 3, windowId: 30, nx: 0, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 960, origHeight: 1055, title: 'AppC' },
    ]);
    expect(state.workspace.panes).toHaveLength(2);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(splitTreeBefore);
    expect(state.workspace.panes[1]!.tabs[0]!.remoteStreamSlot?.targetId).toBe('b');

    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, []);
    expect(state.workspace.panes).toHaveLength(2);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(splitTreeBefore);
    expect(state.workspace.panes[0]!.tabs[0]!.remoteStreamSlot).toBeUndefined();
    expect(state.workspace.panes[1]!.tabs[0]!.remoteStreamSlot).toBeUndefined();
  });

  it('updateRemoteStreamTabTarget and openStandaloneAppPanels persist per-pane targets through workspace records', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;

    state = updateRemoteStreamTabTarget(state, sourcePane.id, sourceTab.id, {
      targetId: 'win-1',
      isolation: 'merged',
      selectedTargetIds: ['win-1', 'win-2'],
      title: 'studio · One',
    });
    state = openStandaloneAppPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'win-1', title: 'AppOne' },
      { targetId: 'win-2', title: 'AppTwo' },
      { targetId: 'win-3', title: 'AppThree' },
    ]);
    expect(state.workspace.panes).toHaveLength(3);
    expect(state.workspace.panes.map((p) => p.tabs[0]!.remoteStreamTargetId)).toEqual(['win-1', 'win-2', 'win-3']);
    expect(state.workspace.panes.every((p) => p.tabs[0]!.remoteStreamIsolation === 'standalone')).toBe(true);

    const record = createWorkspaceRecordFromWorkbenchState(state, { windowId: 'win-test', hosts: [] });
    const restored = createWorkbenchStateFromWorkspaceRecord(record, []);
    expect(restored.workspace.panes).toHaveLength(3);
    expect(restored.workspace.panes.map((p) => p.tabs[0]!.remoteStreamTargetId)).toEqual(['win-1', 'win-2', 'win-3']);
    expect(restored.workspace.panes.map((p) => p.tabs[0]!.remoteStreamSelectedTargetIds)).toEqual([['win-1'], ['win-2'], ['win-3']]);
    expect(restored.workspace.panes.every((p) => p.tabs[0]!.remoteStreamIsolation === 'standalone')).toBe(true);
  });

  it('syncRemoteTiledPanels never deletes standalone panes on the same host when a group updates', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;

    state = updateRemoteStreamTabTarget(state, sourcePane.id, sourceTab.id, {
      targetId: 'win-1',
      isolation: 'standalone',
      selectedTargetIds: ['win-1'],
      title: 'studio · One',
    });
    state = openStandaloneAppPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'win-1', title: 'AppOne' },
      { targetId: 'win-2', title: 'AppTwo' },
    ]);
    expect(state.workspace.panes).toHaveLength(2);
    const treeBefore = treeGeometry(state.paneTreeRoot);

    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'win-1', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 1600, origHeight: 1000, title: 'AppOne' },
      { targetId: 'win-2', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 1600, origHeight: 1000, title: 'AppTwo' },
    ]);
    expect(state.workspace.panes).toHaveLength(2);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(treeBefore);
    expect(state.workspace.panes.find((p) => p.id !== sourcePane.id)!.tabs[0]!.remoteStreamIsolation).toBe('standalone');
  });

  it('syncRemoteTiledPanels rebinds existing 4-window followers in place even when canonical slot order shifts', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;
    for (const id of ['win-2', 'win-3', 'win-4']) {
      state = splitPaneInDirection(state, sourcePane.id, 'right', {
        id: `tab-${id}`,
        kind: 'remote-stream',
        title: id,
        runtimeKey: sourceTab.runtimeKey,
        persistedHostId: sourceTab.persistedHostId,
        draftTarget: sourceTab.draftTarget,
        remoteStreamSourceKey: sourceTab.id,
        remoteStreamTargetId: id,
      });
    }
    state = updateRemoteStreamTabTarget(state, sourcePane.id, sourceTab.id, { targetId: 'win-1' });
    const slots4 = [
      { targetId: 'win-1', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'One' },
      { targetId: 'win-2', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Two' },
      { targetId: 'win-3', pid: 3, windowId: 30, nx: 0, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Three' },
      { targetId: 'win-4', pid: 4, windowId: 40, nx: 0.5, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Four' },
    ];
    const treeBefore = treeGeometry(state.paneTreeRoot);
    const originalPaneIds = state.workspace.panes.map((p) => p.id);

    const shiftedSlots = [slots4[1]!, slots4[0]!, slots4[2]!, slots4[3]!];
    const rebound = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, shiftedSlots);
    expect(rebound.workspace.panes).toHaveLength(4);
    expect(rebound.workspace.panes.map((p) => p.id)).toEqual(originalPaneIds);
    expect(treeGeometry(rebound.paneTreeRoot)).toEqual(treeBefore);
    expect(rebound.workspace.panes[0]!.tabs[0]!.remoteStreamSlot?.targetId).toBe('win-1');
    const reboundIds = new Set(rebound.workspace.panes.map((p) => p.tabs[0]!.remoteStreamSlot?.targetId));
    expect(reboundIds).toEqual(new Set(['win-1', 'win-2', 'win-3', 'win-4']));
  });

  it('syncRemoteTiledPanels never deletes extra follower panes when slot count shrinks', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;
    for (const id of ['win-2', 'win-3']) {
      state = splitPaneInDirection(state, sourcePane.id, 'right', {
        id: `tab-${id}`,
        kind: 'remote-stream',
        title: id,
        runtimeKey: sourceTab.runtimeKey,
        persistedHostId: sourceTab.persistedHostId,
        draftTarget: sourceTab.draftTarget,
        remoteStreamSourceKey: sourceTab.id,
        remoteStreamTargetId: id,
      });
    }
    state = updateRemoteStreamTabTarget(state, sourcePane.id, sourceTab.id, { targetId: 'win-1' });
    const treeBefore = treeGeometry(state.paneTreeRoot);
    const updated = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'win-1', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 1600, origHeight: 1000, title: 'One' },
      { targetId: 'win-2', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 1600, origHeight: 1000, title: 'Two' },
    ]);
    expect(updated.workspace.panes).toHaveLength(3);
    expect(treeGeometry(updated.paneTreeRoot)).toEqual(treeBefore);
    const clearedFollower = updated.workspace.panes.flatMap((p) => p.tabs).find((t) => t.id === 'tab-win-3');
    expect(clearedFollower).toBeDefined();
    expect(clearedFollower?.remoteStreamSlot).toBeUndefined();
  });

  it('persists canonical remoteStreamAppName, bundleId, and selectedApps across workspace serialization', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const pane = state.workspace.panes[0]!;
    const tab = pane.tabs[0]!;

    state = updateRemoteStreamTabTarget(state, pane.id, tab.id, {
      targetId: 'app-window:443:51',
      appName: 'Antigravity',
      appBundleId: 'com.google.antigravity',
      isolation: 'merged',
      selectedTargetIds: ['app-window:443:51', 'app-window:882:19'],
      selectedApps: [
        { targetId: 'app-window:443:51', appName: 'Antigravity', appBundleId: 'com.google.antigravity', title: 'zterm' },
        { targetId: 'app-window:882:19', appName: 'Gemini Desktop', appBundleId: 'com.gemini.desktop', title: 'Gemini' },
      ],
    });

    const record = createWorkspaceRecordFromWorkbenchState(state, { windowId: 'win-test', hosts: [makeTarget('studio')] });
    const rehydrated = createWorkbenchStateFromWorkspaceRecord(record, [makeTarget('studio')]);
    const restoredTab = rehydrated.workspace.panes[0]!.tabs[0]!;
    expect(restoredTab.remoteStreamAppName).toBe('Antigravity');
    expect(restoredTab.remoteStreamAppBundleId).toBe('com.google.antigravity');
    expect(restoredTab.remoteStreamSelectedApps).toEqual([
      { targetId: 'app-window:443:51', appName: 'Antigravity', appBundleId: 'com.google.antigravity', title: 'zterm' },
      { targetId: 'app-window:882:19', appName: 'Gemini Desktop', appBundleId: 'com.gemini.desktop', title: 'Gemini' },
    ]);
  });

  it('promotes sibling follower in place without closing panes when switching primary group tab to fullscreen, and rejoins cleanly', () => {
    const host = makeTarget('studio');
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, host, { kind: 'remote-stream', persistedHostId: host.id });
    const primaryPane = state.workspace.panes[0]!;
    const primaryTab = primaryPane.tabs[0]!;
    state = updateRemoteStreamTabTarget(state, primaryPane.id, primaryTab.id, {
      targetId: 'app-window:1:1',
      sourceKind: 'group',
      isolation: 'merged',
      selectedTargetIds: ['app-window:1:1', 'app-window:2:2'],
      selectedApps: [
        { targetId: 'app-window:1:1', appName: 'Safari', title: 'Safari' },
        { targetId: 'app-window:2:2', appName: 'iTerm2', title: 'iTerm2' },
      ],
    });
    state = splitPaneInDirection(state, primaryPane.id, 'right', {
      id: 'follower-1',
      kind: 'remote-stream',
      title: 'iTerm2',
      runtimeKey: primaryTab.runtimeKey,
      persistedHostId: host.id,
      draftTarget: host,
      remoteStreamSourceKey: primaryTab.id,
      remoteStreamSourceKind: 'group',
    });
    expect(state.workspace.panes).toHaveLength(2);
    const treeBefore = treeGeometry(state.paneTreeRoot);

    state = updateRemoteStreamTabTarget(state, primaryPane.id, primaryTab.id, {
      targetId: 'display:1',
      sourceKind: 'fullscreen',
      mode: 'desktop',
      isolation: 'standalone',
    });
    expect(state.workspace.panes).toHaveLength(2);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(treeBefore);
    const updatedTab = state.workspace.panes[0]!.tabs[0]!;
    expect(updatedTab.remoteStreamSourceKind).toBe('fullscreen');
    expect(updatedTab.remoteStreamMode).toBe('desktop');
    expect(updatedTab.remoteStreamIsolation).toBe('standalone');
    expect(updatedTab.remoteStreamSelectedTargetIds).toBeUndefined();
    expect(updatedTab.remoteStreamSelectedApps).toBeUndefined();
    const promotedFollower = state.workspace.panes[1]!.tabs[0]!;
    expect(promotedFollower.remoteStreamSourceKey).toBeUndefined();
    expect(promotedFollower.remoteStreamSourceKind).toBe('group');
    expect(promotedFollower.remoteStreamIsolation).toBe('merged');

    state = rejoinPanelToHostGroup(state, primaryPane.id, primaryTab.id, {
      targetId: 'app-window:1:1',
      appName: 'Safari',
      title: 'Safari',
    });
    expect(state.workspace.panes).toHaveLength(2);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(treeBefore);
    const rejoined = state.workspace.panes[0]!.tabs[0]!;
    expect(rejoined.remoteStreamSourceKind).toBe('group');
    expect(rejoined.remoteStreamIsolation).toBe('merged');
    expect(rejoined.remoteStreamSourceKey).toBe('follower-1');
  });

  it('detaches only 1 window from a 4-window group while keeping the other 3 together', () => {
    const host = makeTarget('studio');
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, host, { kind: 'remote-stream', persistedHostId: host.id });
    const primaryPane = state.workspace.panes[0]!;
    const primaryTab = primaryPane.tabs[0]!;
    state = updateRemoteStreamTabTarget(state, primaryPane.id, primaryTab.id, {
      targetId: 'win-a',
      appName: 'Safari',
      sourceKind: 'group',
      isolation: 'merged',
      selectedTargetIds: ['win-a', 'win-b', 'win-c', 'win-x'],
      selectedApps: [
        { targetId: 'win-a', appName: 'Safari', title: 'Safari' },
        { targetId: 'win-b', appName: 'Chrome', title: 'Chrome' },
        { targetId: 'win-c', appName: 'iTerm2', title: 'iTerm2' },
        { targetId: 'win-x', appName: 'WeChat', title: 'WeChat' },
      ],
    });
    const makeFollower = (id: string, targetId: string, title: string) => ({
      id,
      kind: 'remote-stream' as const,
      title,
      runtimeKey: primaryTab.runtimeKey,
      persistedHostId: host.id,
      draftTarget: host,
      remoteStreamSourceKey: primaryTab.id,
      remoteStreamSourceKind: 'group' as const,
      remoteStreamIsolation: 'merged' as const,
      remoteStreamTargetId: targetId,
      remoteStreamAppName: title,
    });
    state = splitPaneInDirection(state, state.workspace.panes[0]!.id, 'right', makeFollower('t-b', 'win-b', 'Chrome'));
    state = splitPaneInDirection(state, state.workspace.panes[0]!.id, 'down', makeFollower('t-c', 'win-c', 'iTerm2'));
    state = splitPaneInDirection(state, state.workspace.panes[1]!.id, 'down', makeFollower('t-x', 'win-x', 'WeChat'));
    const paneX = state.workspace.panes.find((p) => p.tabs.some((t) => t.id === 't-x'))!;
    const treeBefore = treeGeometry(state.paneTreeRoot);

    state = detachSinglePanelFromHostGroup(state, paneX.id, 't-x', {
      targetId: 'win-x',
      appName: 'WeChat',
      title: 'Studio · WeChat',
    });

    expect(state.workspace.panes).toHaveLength(4);
    expect(treeGeometry(state.paneTreeRoot)).toEqual(treeBefore);
    const allTabs = state.workspace.panes.flatMap((p) => p.tabs);
    const tabA = allTabs.find((t) => t.id === primaryTab.id)!;
    const tabB = allTabs.find((t) => t.id === 't-b')!;
    const tabC = allTabs.find((t) => t.id === 't-c')!;
    const tabX = allTabs.find((t) => t.id === 't-x')!;

    expect(tabX.remoteStreamSourceKind).toBe('standalone');
    expect(tabX.remoteStreamIsolation).toBe('standalone');
    expect(tabX.remoteStreamSourceKey).toBeUndefined();
    expect(tabX.remoteStreamGroupId).toBeUndefined();
    expect(tabX.remoteStreamSelectedTargetIds).toEqual(['win-x']);

    expect(tabA.remoteStreamSourceKind).toBe('group');
    expect(tabA.remoteStreamIsolation).toBe('merged');
    expect(tabA.remoteStreamSourceKey).toBeUndefined();
    expect(tabA.remoteStreamSelectedTargetIds).toEqual(['win-a', 'win-b', 'win-c']);
    expect(tabB.remoteStreamSourceKey).toBe(primaryTab.id);
    expect(tabC.remoteStreamSourceKey).toBe(primaryTab.id);
    expect(tabB.remoteStreamGroupId).toBe(tabA.remoteStreamGroupId);
    expect(tabC.remoteStreamGroupId).toBe(tabA.remoteStreamGroupId);

    const paneA = state.workspace.panes.find((p) => p.tabs.some((t) => t.id === primaryTab.id))!;
    state = detachSinglePanelFromHostGroup(state, paneA.id, primaryTab.id, {
      targetId: 'win-a',
      appName: 'Safari',
      title: 'Studio · Safari',
    });
    const afterTabs = state.workspace.panes.flatMap((p) => p.tabs);
    const afterA = afterTabs.find((t) => t.id === primaryTab.id)!;
    const afterB = afterTabs.find((t) => t.id === 't-b')!;
    const afterC = afterTabs.find((t) => t.id === 't-c')!;
    expect(afterA.remoteStreamSourceKind).toBe('standalone');
    expect(afterB.remoteStreamSourceKey).toBeUndefined();
    expect(afterB.remoteStreamSelectedTargetIds).toEqual(['win-b', 'win-c']);
    expect(afterC.remoteStreamSourceKey).toBe('t-b');
    const scopes = listWorkbenchRemoteStreamScopes(state, [host]);
    expect(scopes.has(resolveMacTabRemoteStreamScope(afterA.runtimeKey!, afterA))).toBe(true);
    expect(scopes.has(resolveMacTabRemoteStreamScope(afterB.runtimeKey!, afterB))).toBe(true);
    expect(resolveMacTabRemoteStreamScope(afterA.runtimeKey!, afterA))
      .not.toBe(resolveMacTabRemoteStreamScope(afterB.runtimeKey!, afterB));
  });
});
