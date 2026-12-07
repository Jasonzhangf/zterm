import { describe, expect, it } from 'vitest';
import {
  applyPaneDockDrop,
  openDedicatedRemoteStreamTab,
  openRemoteStreamAsAppTab,
  previewPaneDockLayout,
  promoteTabToAppTab,
  resolvePaneDropPreviewStyle,
  resolvePaneDropZone,
} from './pane-dock-operator';
import { createInitialWorkbenchState, createWebTab, setPaneContentTab, splitPaneInDirection } from '../workbench';

describe('pane-dock-operator', () => {
  it('classifies drop zones for left/right/up/down/center and computes 50% preview boxes', () => {
    const rect = { left: 0, top: 0, width: 1000, height: 600 };
    expect(resolvePaneDropZone(rect, 100, 300)).toBe('left');
    expect(resolvePaneDropZone(rect, 900, 300)).toBe('right');
    expect(resolvePaneDropZone(rect, 500, 80)).toBe('up');
    expect(resolvePaneDropZone(rect, 500, 520)).toBe('down');
    expect(resolvePaneDropZone(rect, 500, 300)).toBe('center');

    expect(resolvePaneDropPreviewStyle('left')).toEqual({ left: '0%', top: '0%', width: '50%', height: '100%' });
    expect(resolvePaneDropPreviewStyle('down')).toEqual({ left: '0%', top: '50%', width: '100%', height: '50%' });
  });

  it('opens a remote stream as a standalone App Tab and reuses it on repeat calls', () => {
    const base = createInitialWorkbenchState();
    const target = {
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'password' as const,
      tags: [],
      pinned: false,
    };
    const opened = openRemoteStreamAsAppTab(base, target, [], 'mac-studio');
    expect(opened.appTabs?.length).toBe(2);
    expect(opened.workspace.panes).toHaveLength(1);
    expect(opened.workspace.panes[0]?.tabs[0]?.kind).toBe('remote-stream');

    const reopened = openRemoteStreamAsAppTab(opened, target, [], 'mac-studio');
    expect(reopened.appTabs?.length).toBe(2);
  });

  it('promotes a pane tab into its own standalone App Tab and supports edge docking', () => {
    let state = createInitialWorkbenchState();
    const p1 = state.workspace.panes[0]!.id;
    const webTab = createWebTab('https://example.com', 'Web');
    state = setPaneContentTab(state, p1, webTab);
    const promoted = promoteTabToAppTab(state, p1, webTab.id);
    expect(promoted.appTabs?.length).toBe(2);
    expect(promoted.workspace.panes[0]?.tabs[0]?.id).toBe(webTab.id);

    const docked = applyPaneDockDrop(promoted, promoted.workspace.panes[0]!.id, webTab.id, promoted.workspace.panes[0]!.id, 'center');
    expect(docked.workspace.panes).toHaveLength(1);
  });

  it('opens separate dedicated App Tabs for desktop and 16:9 fullscreen apps without colliding', () => {
    const base = createInitialWorkbenchState();
    const target = {
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: 'tok',
      authType: 'password' as const,
      tags: [],
      pinned: false,
    };
    const withDesktop = openDedicatedRemoteStreamTab(base, target, [], {
      persistedHostId: 'mac-studio',
      mode: 'desktop',
    });
    expect(withDesktop.appTabs?.length).toBe(2);
    expect(withDesktop.workspace.panes[0]?.tabs[0]?.remoteStreamMode).toBe('desktop');

    const withAppA = openDedicatedRemoteStreamTab(withDesktop, target, [], {
      persistedHostId: 'mac-studio',
      mode: 'fullscreen-app',
      targetId: 'win-100',
      appTitle: 'Antigravity',
    });
    expect(withAppA.appTabs?.length).toBe(3);
    expect(withAppA.workspace.panes[0]?.tabs[0]?.remoteStreamMode).toBe('fullscreen-app');
    expect(withAppA.workspace.panes[0]?.tabs[0]?.remoteStreamTargetId).toBe('win-100');

    // Re-opening same fullscreen app reuses its tab instead of duplicating
    const reopenedAppA = openDedicatedRemoteStreamTab(withAppA, target, [], {
      persistedHostId: 'mac-studio',
      mode: 'fullscreen-app',
      targetId: 'win-100',
      appTitle: 'Antigravity',
    });
    expect(reopenedAppA.appTabs?.length).toBe(3);
  });

  it('previews exact merged final layout when dragging left pane onto bottom of right pane', () => {
    let state = createInitialWorkbenchState();
    const p1 = state.workspace.panes[0]!.id;
    const tabA = createWebTab('https://a.example', 'Panel A');
    state = setPaneContentTab(state, p1, tabA);
    state = splitPaneInDirection(state, p1, 'right', createWebTab('https://b.example', 'Panel B'));
    const p2 = state.workspace.panes[1]!.id;

    // Preview dragging Panel A (left) to the bottom of Panel B (right) -> [B / A] full width!
    const preview = previewPaneDockLayout(state, p1, tabA.id, p2, 'down');
    expect(preview).toHaveLength(2);
    const moved = preview!.find((r) => r.isMovedTarget);
    const sibling = preview!.find((r) => !r.isMovedTarget);
    expect(sibling).toMatchObject({ left: 0, top: 0, width: 1, height: 0.5, title: 'Panel B' });
    expect(moved).toMatchObject({ left: 0, top: 0.5, width: 1, height: 0.5, title: 'Panel A' });

    // Committing produces the exact same vertical split layout
    const committed = applyPaneDockDrop(state, p1, tabA.id, p2, 'down');
    expect(committed.paneTreeRoot?.type).toBe('split');
    if (committed.paneTreeRoot?.type === 'split') {
      expect(committed.paneTreeRoot.direction).toBe('column');
    }
  });

  it('supports dragging even an empty panel into a new split position', () => {
    let state = createInitialWorkbenchState();
    const p1 = state.workspace.panes[0]!.id;
    const emptyTabId = state.workspace.panes[0]!.tabs[0]!.id;
    state = splitPaneInDirection(state, p1, 'right');
    const p2 = state.workspace.panes[1]!.id;

    const preview = previewPaneDockLayout(state, p1, emptyTabId, p2, 'up');
    expect(preview).toHaveLength(2);
    expect(preview!.find((r) => r.isMovedTarget)).toMatchObject({ left: 0, top: 0, width: 1, height: 0.5 });
  });
});
