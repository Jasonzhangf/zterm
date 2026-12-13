// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceBook } from './useWorkspaceBook';

describe('useWorkspaceBook', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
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
