// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTerminalWorkspace } from '../../src/hooks/useTerminalWorkspace';
import type { Session } from '../../src/lib/types';
import { listSplitTreeLeaves } from '@zterm/shared';

function makeSession(id: string): Session {
  return {
    id,
    bridgeHost: 'localhost',
    bridgePort: 2222,
    sessionName: `session-${id}`,
    title: `session-${id}`,
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
    hostId: 'host-1',
    connectionName: 'test',
    authToken: 'test',
  };
}

describe('useTerminalWorkspace split-pane isolation', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('reveals layout when activating another pane or splitting while zoomed without losing sessions', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const { result } = renderHook(() => useTerminalWorkspace({ sessions, activeSessionId: 's1', viewportWidth: 320, maxSplitCount: 4 }));
    act(() => result.current.splitPane('pane-main', 'down'));
    const other = result.current.workspace.panes[1].id;
    act(() => result.current.togglePaneZoom('pane-main'));
    act(() => result.current.setActivePane(other));
    expect(result.current.zoomedPaneId).toBeNull();
    act(() => result.current.togglePaneZoom(other));
    act(() => result.current.splitPane(other, 'right'));
    expect(result.current.zoomedPaneId).toBeNull();
    expect(result.current.workspace.panes).toHaveLength(3);
    expect(result.current.workspace.panes.flatMap((pane) => pane.tabs.map((tab) => tab.sessionId)).sort()).toEqual(['s1', 's2']);
    expect(listSplitTreeLeaves(result.current.workspace.splitTree!).flatMap(({ pane }) => pane.tabs).every((tab) => tab.id && tab.sessionId)).toBe(true);
    act(() => result.current.setSplitCount(1));
    expect(result.current.workspace.panes[0].tabs.map((tab) => tab.sessionId).sort()).toEqual(['s1', 's2']);
  });

  it('keeps manual panes and focus across narrow viewports and permits further splits', () => {
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3')];
    const { result, rerender } = renderHook(({ width }) => useTerminalWorkspace({
      sessions, activeSessionId: 's1', viewportWidth: width, viewportHeight: 844, maxSplitCount: 4,
    }), { initialProps: { width: 900 } });
    act(() => result.current.setSplitCount(3));
    const panes = result.current.workspace.panes;
    act(() => result.current.setActivePane(panes[1].id));
    rerender({ width: 320 });
    expect(result.current.workspace.panes).toEqual(panes);
    expect(result.current.workspace.activePaneId).toBe(panes[1].id);
    expect(result.current.splitAvailable).toBe(true);
    act(() => result.current.setSplitCount(4));
    expect(result.current.workspace.panes).toHaveLength(4);
  });

  it('splits the selected leaf in both axes and restores ratios, tabs and focus after zoom and reload', () => {
    const sessions = [makeSession('s1'), makeSession('s2'), makeSession('s3')];
    const options = { sessions, activeSessionId: 's1', viewportWidth: 320, viewportHeight: 844, maxSplitCount: 4 };
    const { result, unmount } = renderHook(() => useTerminalWorkspace(options));
    act(() => result.current.splitPane('pane-main', 'down'));
    const secondPaneId = result.current.workspace.panes[1].id;
    act(() => result.current.splitPane('pane-main', 'right'));
    const tree = result.current.workspace.splitTree!;
    expect(tree.type).toBe('split');
    if (tree.type !== 'split') throw new Error('expected outer split');
    expect(tree.direction).toBe('column');
    expect(tree.first.type).toBe('split');
    act(() => result.current.resizeSplit(tree.id, 0.7));
    act(() => result.current.setActivePane(secondPaneId));
    const beforeZoom = result.current.workspace;
    act(() => result.current.togglePaneZoom(secondPaneId));
    expect(result.current.zoomedPaneId).toBe(secondPaneId);
    act(() => result.current.togglePaneZoom(secondPaneId));
    expect(result.current.zoomedPaneId).toBeNull();
    expect(result.current.workspace).toBe(beforeZoom);
    expect(listSplitTreeLeaves(beforeZoom.splitTree!).flatMap(({ pane }) => pane.tabs.map((tab) => tab.sessionId)).sort()).toEqual(['s1', 's2', 's3']);
    unmount();
    const restored = renderHook(() => useTerminalWorkspace(options));
    expect(restored.result.current.workspace.splitTree).toEqual(beforeZoom.splitTree);
    expect(restored.result.current.workspace.activePaneId).toBe(secondPaneId);
  });

  it('split from 1 pane with 2 tabs: each pane gets its own active tab', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const { result } = renderHook(() => useTerminalWorkspace({
      sessions,
      activeSessionId: 's1',
      viewportWidth: 900,
      viewportHeight: 844,
      maxSplitCount: 4,
    }));

    // Initially 1 pane with 2 tabs, s1 is active
    expect(result.current.workspace.panes).toHaveLength(1);
    expect(result.current.workspace.panes[0].tabs).toHaveLength(2);
    expect(result.current.workspace.activePaneId).toBe('pane-main');

    // Switch active tab to s2 (within the same pane)
    act(() => {
      result.current.switchTabInPane('pane-main', 'tab-s2');
    });
    expect(result.current.workspace.panes[0].activeTabId).toBe('tab-s2');
    expect(result.current.workspace.panes[0].tabs.find(t => t.id === 'tab-s2')?.sessionId).toBe('s2');

    // Now split: pane-main should keep s2 as active, pane-1 should get s1
    act(() => {
      result.current.setSplitCount(2);
    });

    const panes = result.current.workspace.panes;
    expect(panes).toHaveLength(2);

    // Pane 0 (pane-main): activeTabId should be tab-s2
    const pane0 = panes.find(p => p.id === 'pane-main')!;
    expect(pane0).toBeDefined();
    expect(pane0.activeTabId).toBe('tab-s2');
    expect(pane0.tabs.find(t => t.id === pane0.activeTabId)?.sessionId).toBe('s2');
    expect(pane0.tabs).toHaveLength(1); // Only s2

    // Pane 1 (pane-1): activeTabId should be tab-s1
    const pane1 = panes.find(p => p.id !== 'pane-main')!;
    expect(pane1).toBeDefined();
    expect(pane1.activeTabId).toBe('tab-s1');
    expect(pane1.tabs.find(t => t.id === pane1.activeTabId)?.sessionId).toBe('s1');
    expect(pane1.tabs).toHaveLength(1); // Only s1

    // activePaneId should be pane-main
    expect(result.current.workspace.activePaneId).toBe('pane-main');
  });

  it('split from 1 pane with 1 tab: new pane gets no session', () => {
    const sessions = [makeSession('s1')];
    const { result } = renderHook(() => useTerminalWorkspace({
      sessions,
      activeSessionId: 's1',
      viewportWidth: 900,
      viewportHeight: 844,
      maxSplitCount: 4,
    }));

    // 1 pane, 1 tab
    expect(result.current.workspace.panes).toHaveLength(1);
    expect(result.current.workspace.panes[0].tabs).toHaveLength(1);

    // Split to 2
    act(() => {
      result.current.setSplitCount(2);
    });

    const panes = result.current.workspace.panes;
    expect(panes).toHaveLength(2);

    // pane-main should have s1
    const pane0 = panes.find(p => p.id === 'pane-main')!;
    expect(pane0.tabs.find(t => t.id === pane0.activeTabId)?.sessionId).toBe('s1');
    expect(pane0.tabs).toHaveLength(1);

    // pane-1 should be an empty placeholder (no other session to split)
    const pane1 = panes.find(p => p.id !== 'pane-main')!;
    expect(pane1.tabs).toHaveLength(0); // splitOutTabToNewPane pushes an empty pane
  });
});
