// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceBook } from './useWorkspaceBook';
import { setQuadLayout } from '../lib/workspace-split-tree';
import { listWorkspaceLayouts, loadWorkspaceLayout, saveWorkspaceLayout } from '../lib/workspace-persistence';

describe('useWorkspaceBook', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });

  it('opens the selected stream on its own host and reuses that exact tile without replacing a saved quad', () => {
    const selected = { kind: 'stream' as const, targetRef: 'app:3', connectionRef: 'mac' };
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const first = result.current.activePage;
    const quad = setQuadLayout(first.layout, 'bottom');
    const tile = quad.panes[2]!.id;
    act(() => result.current.setLayout(first.id, quad));
    act(() => result.current.attachContent(first.id, tile, 'live', selected));
    act(() => result.current.setAutoRestore(false));
    unmount();
    const other = renderHook(() => useWorkspaceBook([], null, { ...selected, connectionRef: 'other' }));
    expect(other.result.current.book.pages).toHaveLength(2);
    expect(other.result.current.activePage.layout.panes[0].tabs[0].content?.connectionRef).toBe('other');
    other.unmount();
    const reopened = renderHook(() => useWorkspaceBook([], null, selected));
    expect(reopened.result.current.book.pages).toHaveLength(2);
    expect(reopened.result.current.book.autoRestore).toBe(false);
    expect(reopened.result.current.activePage).toMatchObject({ id: first.id, layout: { activePaneId: tile, quadLayout: 'bottom' } });
    expect(reopened.result.current.activePage.layout.panes).toHaveLength(4);
  });

  it('forgets only explicitly closed TUI bindings across pages and keeps empty split leaves after restart', () => {
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const first = result.current.activePage.id;
    const a = { id: 'tab-a', sessionId: 'a' };
    const b = { id: 'tab-b', sessionId: 'b', content: { kind: 'tui' as const, sessionId: 'b' } };
    const stream = { id: 'video', sessionId: 'video', content: { kind: 'stream' as const, connectionRef: 'mac', targetRef: 'app' } };
    act(() => result.current.setLayout(first, { activePaneId: 'left', panes: [
      { id: 'left', size: 0.6, tabs: [a, b], activeTabId: b.id },
      { id: 'right', size: 0.4, tabs: [stream], activeTabId: stream.id },
    ] }));
    act(() => { result.current.createWorkspace(); });
    const second = result.current.activePage;
    act(() => result.current.attachContent(second.id, second.layout.activePaneId, 'b', b.content));
    act(() => result.current.selectWorkspace(first));
    act(() => result.current.closeTui('b'));
    expect(result.current.activePage.layout.panes[0]?.activeTabId).toBe(a.id);
    act(() => result.current.closeTui('a'));
    unmount();
    const restored = renderHook(() => useWorkspaceBook()).result.current;
    expect(restored.activePage.layout.panes).toMatchObject([
      { id: 'left', tabs: [], activeTabId: '' }, { id: 'right', tabs: [stream] },
    ]);
    expect(restored.book.pages[1]?.layout.panes[0]?.tabs).toEqual([]);
  });

  it('loads an independent named layout into another tab and keeps each primary slot through restart', () => {
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const first = result.current.activePage;
    const quad = setQuadLayout(first.layout, 'left');
    const secondary = quad.panes[1]!.id;
    act(() => result.current.setLayout(first.id, quad));
    act(() => result.current.attachContent(first.id, secondary, 'live-session', {
      kind: 'stream', targetRef: 'app:3', connectionRef: 'saved-host',
    }));
    saveWorkspaceLayout('  办公  ', result.current.activePage.layout);
    expect(listWorkspaceLayouts()).toEqual(['办公']);
    act(() => { result.current.createWorkspace(); });
    const secondId = result.current.activePage.id;
    const loaded = loadWorkspaceLayout('办公')!;
    act(() => result.current.setLayout(secondId, setQuadLayout({ ...loaded, activePaneId: loaded.panes[0]!.id }, 'bottom')));
    expect(loadWorkspaceLayout('办公')?.quadLayout).toBe('left');
    unmount();
    const restored = renderHook(() => useWorkspaceBook()).result.current;
    expect(restored.activePage.layout).toMatchObject({ quadLayout: 'bottom', activePaneId: loaded.panes[0]!.id });
    expect(restored.book.pages[0]!.layout).toMatchObject({ quadLayout: 'left', activePaneId: secondary });
    expect(restored.book.pages[1]?.layout.panes[1]?.tabs[0]?.content).toEqual({ kind: 'stream', targetRef: 'app:3', connectionRef: 'saved-host' });
  });

  it('keeps independently selected workspace layouts', () => {
    const { result } = renderHook(() => useWorkspaceBook());
    const firstId = result.current.activePage.id;
    act(() => {
      result.current.setLayout(firstId, {
        panes: [{ id: 'first-pane', size: 1, tabs: [], activeTabId: '' }],
        activePaneId: 'first-pane',
      });
    });
    let secondId = '';
    act(() => { secondId = result.current.createWorkspace(); });
    act(() => {
      result.current.setLayout(secondId, {
        panes: [
          { id: 'second-a', size: 0.5, tabs: [], activeTabId: '' },
          { id: 'second-b', size: 0.5, tabs: [], activeTabId: '' },
        ],
        activePaneId: 'second-b',
      });
      result.current.selectWorkspace(firstId);
    });
    expect(result.current.activePage.layout.panes.map((pane) => pane.id)).toEqual(['first-pane']);
    act(() => { result.current.selectWorkspace(secondId); });
    expect(result.current.activePage.layout.panes.map((pane) => pane.id)).toEqual(['second-a', 'second-b']);
    expect(result.current.activePage.layout.activePaneId).toBe('second-b');
  });

  it('persists the selected page and restores it with each split layout intact', () => {
    const first = renderHook(() => useWorkspaceBook());
    let secondId = '';
    act(() => { secondId = first.result.current.createWorkspace(); });
    act(() => { first.result.current.selectWorkspace(secondId); });
    first.unmount();
    const restored = renderHook(() => useWorkspaceBook());
    expect(restored.result.current.activePage.id).toBe(secondId);
    expect(restored.result.current.activePage.layout.panes).toHaveLength(1);
  });

  it('keeps tab labels distinct after closing a middle page and adding another', () => {
    const { result } = renderHook(() => useWorkspaceBook());
    let middle = '';
    act(() => { middle = result.current.createWorkspace(); result.current.createWorkspace(); });
    act(() => { result.current.closeWorkspace(middle); result.current.createWorkspace(); });
    const titles = result.current.book.pages.map(page => page.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('starts empty with automatic restore enabled and remembers opting out', () => {
    const { result } = renderHook(() => useWorkspaceBook());
    expect(result.current.book.pages).toHaveLength(1);
    expect(result.current.activePage.layout.panes[0]?.tabs).toEqual([]);
    expect(result.current.book.autoRestore).toBe(true);
    act(() => result.current.setAutoRestore(false));
    expect(renderHook(() => useWorkspaceBook()).result.current.book.autoRestore).toBe(false);
  });

  it('keeps a confirmed title per pane, rejects background callbacks and restores it', () => {
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const id = result.current.activePage.id;
    const pane = result.current.activePage.layout.activePaneId;
    act(() => result.current.attachContent(id, pane, 's1', {
      kind: 'stream', connectionRef: 'studio', targetRef: 'editor',
    }));
    const tab = result.current.activePage.layout.panes[0]!.activeTabId;
    act(() => result.current.confirmTarget(id, pane, tab, 'editor', 'Editor · alpha'));
    expect(result.current.activePage.layout.panes[0]!.tabs[0]?.content).toMatchObject({ title: 'Editor · alpha' });
    act(() => result.current.createWorkspace());
    act(() => result.current.confirmTarget(id, pane, tab, 'late', 'Editor · late'));
    unmount();
    expect(renderHook(() => useWorkspaceBook()).result.current.book.pages[0]!.layout.panes[0]?.tabs[0]?.content)
      .toMatchObject({ targetRef: 'editor', title: 'Editor · alpha' });
  });

  it('attaches a selected stream reference to the originating pane without changing other panes', () => {
    const { result } = renderHook(() => useWorkspaceBook());
    const workspaceId = result.current.activePage.id;
    const paneId = result.current.activePage.layout.activePaneId;
    act(() => result.current.attachContent(workspaceId, paneId, 's1', {
      kind: 'stream', connectionRef: 'host-a', targetRef: 'display:stable-1',
    }));
    const tab = result.current.activePage.layout.panes[0]?.tabs[0] as { content?: unknown } | undefined;
    expect(tab?.content).toEqual({ kind: 'stream', connectionRef: 'host-a', targetRef: 'display:stable-1' });
    const first = result.current.activePage.layout.panes[0]!.activeTabId;
    act(() => result.current.confirmTarget(workspaceId, paneId, first, 'editor'));
    expect(result.current.activePage.layout.panes[0]!.tabs[0]?.content).toMatchObject({ targetRef: 'editor' });
    act(() => result.current.attachContent(workspaceId, paneId, 's1', {
      kind: 'host-browser', connectionRef: 'host-a', targetRef: 'safari',
    }));
    act(() => result.current.confirmTarget(workspaceId, paneId, first, 'late-editor'));
    expect(renderHook(() => useWorkspaceBook()).result.current.activePage.layout.panes[0]!.tabs[0]?.content)
      .toEqual({ kind: 'host-browser', connectionRef: 'host-a', targetRef: 'safari' });
  });
});
