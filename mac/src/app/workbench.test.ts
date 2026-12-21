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
  openStandaloneAppPanels,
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

  it('syncRemoteTiledPanels builds a 2-row x N-col grid and cleans up cleanly on exit', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'));
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;

    // 2 apps -> horizontal row (not full-width vertical stack)
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'a', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppA' },
      { targetId: 'b', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppB' },
    ]);
    expect(state.workspace.panes).toHaveLength(2);
    expect(state.paneTreeRoot?.type).toBe('split');
    if (state.paneTreeRoot?.type === 'split') {
      expect(state.paneTreeRoot.direction).toBe('row');
    }

    // 4 apps -> 2 rows x 2 cols (column of two rows)
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'a', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 0.5, origWidth: 960, origHeight: 1055, title: 'AppA' },
      { targetId: 'b', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 0.5, origWidth: 960, origHeight: 1055, title: 'AppB' },
      { targetId: 'c', pid: 3, windowId: 30, nx: 0, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 960, origHeight: 1055, title: 'AppC' },
      { targetId: 'd', pid: 4, windowId: 40, nx: 0.5, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 960, origHeight: 1055, title: 'AppD' },
    ]);
    expect(state.workspace.panes).toHaveLength(4);
    if (state.paneTreeRoot?.type === 'split') {
      expect(state.paneTreeRoot.direction).toBe('column');
      expect(state.paneTreeRoot.first.type).toBe('split');
      expect(state.paneTreeRoot.second.type).toBe('split');
      if (state.paneTreeRoot.first.type === 'split') expect(state.paneTreeRoot.first.direction).toBe('row');
      if (state.paneTreeRoot.second.type === 'split') expect(state.paneTreeRoot.second.direction).toBe('row');
    }

    // Exit preview -> clears all follower panels cleanly back to 1 pane
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, []);
    expect(state.workspace.panes).toHaveLength(1);
    expect(state.workspace.panes[0]!.tabs[0]!.remoteStreamSlot).toBeUndefined();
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

  it('syncRemoteTiledPanels consolidates redundant standalone panes on the same host when merged into a group', () => {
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

    // Merging win-1 + win-2 on sourcePane removes the separate standalone win-2 pane
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, [
      { targetId: 'win-1', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 1600, origHeight: 1000, title: 'AppOne' },
      { targetId: 'win-2', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 1600, origHeight: 1000, title: 'AppTwo' },
    ]);
    expect(state.workspace.panes).toHaveLength(2);
    expect(state.workspace.panes.filter((p) => p.tabs[0]!.remoteStreamSlot?.targetId === 'win-2')).toHaveLength(1);
    const followerTab = state.workspace.panes.find((p) => p.id !== sourcePane.id)!.tabs[0]!;
    expect(followerTab.remoteStreamSourceKey).toBe(sourceTab.id);
  });

  it('syncRemoteTiledPanels rebinds restored 4-window followers in place without recursive pane splitting even when canonical slot order shifts', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;

    const slots4 = [
      { targetId: 'win-1', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'One' },
      { targetId: 'win-2', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Two' },
      { targetId: 'win-3', pid: 3, windowId: 30, nx: 0, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Three' },
      { targetId: 'win-4', pid: 4, windowId: 40, nx: 0.5, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Four' },
    ];
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, slots4);
    expect(state.workspace.panes).toHaveLength(4);
    const originalPaneIds = state.workspace.panes.map((p) => p.id);

    // Simulate restart sanitization: clear runtime remoteStreamSlot on all panes while preserving remoteStreamSourceKey & remoteStreamTargetId.
    const restored: MacWorkbenchState = {
      ...state,
      workspace: {
        ...state.workspace,
        panes: state.workspace.panes.map((p) => ({
          ...p,
          tabs: p.tabs.map((t) => ({ ...t, remoteStreamSlot: undefined })),
        })),
      },
    };

    // Daemon sends slots in a shifted canonical order (win-2 first, win-1 second).
    const shiftedSlots = [slots4[1]!, slots4[0]!, slots4[2]!, slots4[3]!];
    const rebound = syncRemoteTiledPanels(restored, sourcePane.id, sourceTab.id, shiftedSlots);
    expect(rebound.workspace.panes).toHaveLength(4);
    expect(rebound.workspace.panes.map((p) => p.id)).toEqual(originalPaneIds);
    expect(rebound.workspace.panes[0]!.tabs[0]!.remoteStreamSlot?.targetId).toBe('win-1');
    expect(rebound.workspace.panes.map((p) => p.tabs[0]!.remoteStreamSlot?.targetId)).toEqual([
      'win-1',
      'win-2',
      'win-3',
      'win-4',
    ]);
  });

  it('syncRemoteTiledPanels heals already-duplicated recursive followers back to 4 panes', () => {
    let state: MacWorkbenchState = createInitialWorkbenchState();
    state = openConnectionInWorkbench(state, makeTarget('studio'), { kind: 'remote-stream' });
    const sourcePane = state.workspace.panes[0]!;
    const sourceTab = sourcePane.tabs[0]!;

    const slots4 = [
      { targetId: 'win-1', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'One' },
      { targetId: 'win-2', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Two' },
      { targetId: 'win-3', pid: 3, windowId: 30, nx: 0, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Three' },
      { targetId: 'win-4', pid: 4, windowId: 40, nx: 0.5, ny: 0.5, nw: 0.5, nh: 0.5, origWidth: 1600, origHeight: 1000, title: 'Four' },
    ];
    state = syncRemoteTiledPanels(state, sourcePane.id, sourceTab.id, slots4);

    // Inject duplicated unslotted followers mimicking prior recursive split bug
    const dupState: MacWorkbenchState = {
      ...state,
      workspace: {
        ...state.workspace,
        panes: [
          ...state.workspace.panes.map((p) => ({
            ...p,
            tabs: p.tabs.map((t) => ({ ...t, remoteStreamSlot: undefined })),
          })),
          {
            id: 'dup-pane-1',
            size: 1,
            tabs: [{
              id: 'dup-tab-1',
              kind: 'remote-stream',
              title: 'studio · Two (dup)',
              remoteStreamSourceKey: sourceTab.id,
              remoteStreamTargetId: 'win-2',
            }],
            activeTabId: 'dup-tab-1',
          },
        ],
      },
    };
    const healed = syncRemoteTiledPanels(dupState, sourcePane.id, sourceTab.id, slots4);
    expect(healed.workspace.panes).toHaveLength(4);
    expect(healed.workspace.panes.some((p) => p.id === 'dup-pane-1')).toBe(false);
    expect(healed.workspace.panes.map((p) => p.tabs[0]!.remoteStreamSlot?.targetId)).toEqual([
      'win-1',
      'win-2',
      'win-3',
      'win-4',
    ]);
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

  it('clears stale group fields and closes follower panes when switching a group tab to fullscreen', () => {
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

    state = updateRemoteStreamTabTarget(state, primaryPane.id, primaryTab.id, {
      targetId: 'display:1',
      sourceKind: 'fullscreen',
      mode: 'desktop',
      isolation: 'standalone',
    });
    expect(state.workspace.panes).toHaveLength(1);
    const updatedTab = state.workspace.panes[0]!.tabs[0]!;
    expect(updatedTab.remoteStreamSourceKind).toBe('fullscreen');
    expect(updatedTab.remoteStreamMode).toBe('desktop');
    expect(updatedTab.remoteStreamIsolation).toBe('standalone');
    expect(updatedTab.remoteStreamSelectedTargetIds).toBeUndefined();
    expect(updatedTab.remoteStreamSelectedApps).toBeUndefined();
  });
});
