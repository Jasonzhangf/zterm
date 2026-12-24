import { describe, expect, it } from 'vitest';
import {
  isMacSessionTwoLayerV2,
  restoreMacSessionTwoLayer,
  serializeMacSessionTwoLayer,
} from './mac-session-layout-persistence';
import type { MacAppTabContainer, MacWorkbenchTab } from './workbench-model';

function makeStreamTab(overrides: Partial<MacWorkbenchTab> & { id: string }): MacWorkbenchTab {
  return {
    kind: 'remote-stream',
    title: overrides.id,
    persistedHostId: 'mac-studio',
    runtimeKey: 'remote-control:mac-studio',
    ...overrides,
  };
}

describe('mac-session-layout-persistence (two-layer save/restore)', () => {
  it('saves layout and content separately and restores multi-tab groups + standalone + fullscreen accurately', () => {
    const gPrimary = makeStreamTab({
      id: 'tab-a',
      title: 'Safari',
      remoteStreamSourceKind: 'group',
      remoteStreamIsolation: 'merged',
      remoteStreamGroupId: 'group:studio-1',
      remoteStreamTargetId: 'win-a',
      remoteStreamAppName: 'Safari',
      remoteStreamSelectedTargetIds: ['win-a', 'win-b', 'win-c'],
      remoteStreamSlot: { targetId: 'win-a', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1, title: 'Safari' },
    });
    const gFollowB = makeStreamTab({
      id: 'tab-b',
      title: 'Chrome',
      remoteStreamSourceKind: 'group',
      remoteStreamIsolation: 'merged',
      remoteStreamSourceKey: 'tab-a',
      remoteStreamGroupId: 'group:studio-1',
      remoteStreamTargetId: 'win-b',
      remoteStreamAppName: 'Chrome',
    });
    const gFollowC = makeStreamTab({
      id: 'tab-c',
      title: 'iTerm2',
      remoteStreamSourceKind: 'group',
      remoteStreamIsolation: 'merged',
      remoteStreamSourceKey: 'tab-a',
      remoteStreamGroupId: 'group:studio-1',
      remoteStreamTargetId: 'win-c',
      remoteStreamAppName: 'iTerm2',
    });
    const detachedX = makeStreamTab({
      id: 'tab-x',
      title: 'WeChat (独立)',
      remoteStreamSourceKind: 'standalone',
      remoteStreamIsolation: 'standalone',
      remoteStreamTargetId: 'win-x',
      remoteStreamAppName: 'WeChat',
      remoteStreamSelectedTargetIds: ['win-x'],
    });
    const fullscreenTab = makeStreamTab({
      id: 'tab-fs',
      title: 'Studio Fullscreen',
      remoteStreamSourceKind: 'fullscreen',
      remoteStreamMode: 'desktop',
      remoteStreamIsolation: 'standalone',
      remoteStreamTargetId: 'display:1',
    });
    const tuiTab: MacWorkbenchTab = {
      id: 'tab-tui',
      kind: 'connection',
      title: 'coder2 · main',
      persistedHostId: 'coder2',
      sessionName: 'main',
    };

    const appTabs: MacAppTabContainer[] = [
      {
        id: 'app-1',
        title: 'Studio 工作区',
        workspace: {
          activePaneId: 'p-a',
          panes: [
            { id: 'p-a', size: 0.25, tabs: [gPrimary], activeTabId: 'tab-a' },
            { id: 'p-b', size: 0.25, tabs: [gFollowB], activeTabId: 'tab-b' },
            { id: 'p-c', size: 0.25, tabs: [gFollowC], activeTabId: 'tab-c' },
            { id: 'p-x', size: 0.25, tabs: [detachedX], activeTabId: 'tab-x' },
          ],
        },
        paneTreeRoot: {
          id: 'split-root',
          type: 'split',
          direction: 'row',
          ratio: 0.72,
          first: { id: 'l-a', type: 'leaf', pane: { id: 'p-a', tabs: [gPrimary], activeTabId: 'tab-a' } },
          second: { id: 'l-x', type: 'leaf', pane: { id: 'p-x', tabs: [detachedX], activeTabId: 'tab-x' } },
        },
      },
      {
        id: 'app-2',
        title: '全屏桌面',
        workspace: {
          activePaneId: 'p-fs',
          panes: [{ id: 'p-fs', tabs: [fullscreenTab], activeTabId: 'tab-fs' }],
        },
      },
      {
        id: 'app-3',
        title: '终端',
        workspace: {
          activePaneId: 'p-tui',
          panes: [{ id: 'p-tui', tabs: [tuiTab], activeTabId: 'tab-tui' }],
        },
      },
    ];

    const saved = serializeMacSessionTwoLayer({ appTabs, activeAppTabId: 'app-2' });
    expect(isMacSessionTwoLayerV2(saved)).toBe(true);
    expect(saved.layout.appTabs).toHaveLength(3);
    expect(saved.layout.activeAppTabId).toBe('app-2');
    // Layer 1 layout tree contains zero stream fields
    expect(JSON.stringify(saved.layout)).not.toContain('remoteStream');

    const restored = restoreMacSessionTwoLayer(saved);
    expect(restored).not.toBeNull();
    expect(restored!.appTabs).toHaveLength(3);
    expect(restored!.activeAppTabId).toBe('app-2');

    const tab1 = restored!.appTabs[0]!;
    expect(tab1.paneTreeRoot?.type === 'split' ? tab1.paneTreeRoot.ratio : 0).toBe(0.72);
    const ra = tab1.workspace.panes[0]!.tabs[0]!;
    const rb = tab1.workspace.panes[1]!.tabs[0]!;
    const rc = tab1.workspace.panes[2]!.tabs[0]!;
    const rx = tab1.workspace.panes[3]!.tabs[0]!;
    // Ephemeral slot crop cleared on restart
    expect(ra.remoteStreamSlot).toBeUndefined();
    // 3 grouped panes stay linked to the same controller
    expect(ra.remoteStreamSourceKey).toBeUndefined();
    expect(ra.remoteStreamGroupId).toBe('group:studio-1');
    expect(ra.remoteStreamSelectedTargetIds).toEqual(['win-a', 'win-b', 'win-c']);
    expect(rb.remoteStreamSourceKey).toBe('tab-a');
    expect(rb.remoteStreamGroupId).toBe('group:studio-1');
    expect(rc.remoteStreamSourceKey).toBe('tab-a');
    // Detached pane stays standalone and isolated
    expect(rx.remoteStreamSourceKind).toBe('standalone');
    expect(rx.remoteStreamIsolation).toBe('standalone');
    expect(rx.remoteStreamSourceKey).toBeUndefined();
    expect(rx.remoteStreamGroupId).toBeUndefined();
    expect(rx.remoteStreamSelectedTargetIds).toEqual(['win-x']);

    // Fullscreen tab stays fullscreen and never hijacked by group
    const rfs = restored!.appTabs[1]!.workspace.panes[0]!.tabs[0]!;
    expect(rfs.remoteStreamSourceKind).toBe('fullscreen');
    expect(rfs.remoteStreamMode).toBe('desktop');
    expect(rfs.remoteStreamGroupId).toBeUndefined();
    expect(rfs.remoteStreamSourceKey).toBeUndefined();
  });

  it('migrates legacy v1 appTabs payload seamlessly', () => {
    const legacy = {
      activeAppTabId: 'app-legacy',
      appTabs: [
        {
          id: 'app-legacy',
          title: 'Legacy',
          workspace: {
            activePaneId: 'p1',
            panes: [
              {
                id: 'p1',
                activeTabId: 't1',
                tabs: [makeStreamTab({ id: 't1', remoteStreamSourceKind: 'group', remoteStreamTargetId: 'w1' })],
              },
              {
                id: 'p2',
                activeTabId: 't2',
                tabs: [makeStreamTab({ id: 't2', remoteStreamSourceKind: 'group', remoteStreamSourceKey: 't1', remoteStreamTargetId: 'w2' })],
              },
            ],
          },
        },
      ],
    };
    const restored = restoreMacSessionTwoLayer(legacy);
    expect(restored).not.toBeNull();
    const [p1, p2] = restored!.appTabs[0]!.workspace.panes;
    expect(p1!.tabs[0]!.remoteStreamSourceKey).toBeUndefined();
    expect(p1!.tabs[0]!.remoteStreamSelectedTargetIds).toEqual(['w1', 'w2']);
    expect(p2!.tabs[0]!.remoteStreamSourceKey).toBe('t1');
    expect(p2!.tabs[0]!.remoteStreamGroupId).toBe(p1!.tabs[0]!.remoteStreamGroupId);
  });

  it('persists floating role in two-layer layout while keeping geometry out of cloud sync', () => {
    const floatingTab: MacAppTabContainer = {
      id: 'app-float',
      title: '浮窗',
      floating: true,
      workspace: {
        activePaneId: 'p-float',
        panes: [{
          id: 'p-float',
          activeTabId: 't-float',
          tabs: [makeStreamTab({ id: 't-float', remoteStreamSourceKind: 'standalone', remoteStreamTargetId: 'win-float' })],
        }],
      },
    };
    const saved = serializeMacSessionTwoLayer({ appTabs: [floatingTab], activeAppTabId: 'app-float' });
    expect(saved.layout.appTabs[0]!.floating).toBe(true);
    const restored = restoreMacSessionTwoLayer(saved);
    expect(restored!.appTabs[0]!.floating).toBe(true);
  });

  it('keeps fullscreen-app mode and exact target id across save and restore', () => {
    const tab = makeStreamTab({
      id: 'tab-fullscreen-app',
      title: 'Safari (16:9)',
      remoteStreamSourceKind: 'standalone',
      remoteStreamIsolation: 'standalone',
      remoteStreamMode: 'fullscreen-app',
      remoteStreamTargetId: 'app-window:123:456',
      remoteStreamAppName: 'Safari',
    });
    const appTab: MacAppTabContainer = {
      id: 'app-fullscreen-app',
      title: 'Safari',
      workspace: {
        activePaneId: 'p-fa',
        panes: [{ id: 'p-fa', activeTabId: tab.id, tabs: [tab] }],
      },
    };
    const saved = serializeMacSessionTwoLayer({ appTabs: [appTab], activeAppTabId: appTab.id });
    expect(saved.content[appTab.id]!['p-fa']![0]).toEqual(expect.objectContaining({
      mode: 'fullscreen-app',
      targetId: 'app-window:123:456',
      sourceKind: 'standalone',
    }));
    const restored = restoreMacSessionTwoLayer(saved)!;
    const restoredTab = restored.appTabs[0]!.workspace.panes[0]!.tabs[0]!;
    expect(restoredTab.remoteStreamMode).toBe('fullscreen-app');
    expect(restoredTab.remoteStreamTargetId).toBe('app-window:123:456');
    expect(restoredTab.remoteStreamSourceKind).toBe('standalone');
    expect(restoredTab.remoteStreamAppName).toBe('Safari');
  });
});
