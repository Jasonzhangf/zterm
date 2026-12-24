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

  it('preserves both application slots when a reopened window reuses its sibling ID', () => {
    const editor = { kind: 'stream' as const, connectionRef: 'mac', targetRef: 'old', appBundleId: 'org.editor' };
    const browser = { ...editor, targetRef: 'live', appBundleId: 'org.browser' };
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const page = result.current.activePage;
    const seeded = {
      activePaneId: 'pane-a',
      panes: [
        { id: 'pane-a', size: 0.25, activeTabId: 'tab-a', tabs: [{ id: 'tab-a', sessionId: 'tab-a', content: editor }] },
        { id: 'pane-b', size: 0.25, activeTabId: 'tab-b', tabs: [{ id: 'tab-b', sessionId: 'tab-b', content: browser }] },
        { id: 'pane-c', size: 0.25, activeTabId: 'tab-c', tabs: [{ id: 'tab-c', sessionId: 'tab-c', content: { ...editor, targetRef: 'c', appBundleId: 'org.c' } }] },
        { id: 'pane-d', size: 0.25, activeTabId: 'tab-d', tabs: [{ id: 'tab-d', sessionId: 'tab-d', content: { ...editor, targetRef: 'd', appBundleId: 'org.d' } }] },
      ],
    };
    const quad = setQuadLayout(seeded, 'bottom');
    act(() => result.current.setLayout(page.id, quad));
    unmount();
    const selected = { ...editor, targetRef: 'live' };
    const reopened = renderHook(() => useWorkspaceBook([], null, selected));
    const panes = reopened.result.current.activePage.layout.panes;
    expect(panes[0].tabs[0].content).toMatchObject(selected);
    expect(panes[1].tabs[0].content).toMatchObject({ appBundleId: 'org.browser' });
    expect(panes[1].tabs[0].content).not.toMatchObject({ targetRef: 'live' });
  });

  it('opens the selected stream on its own host and reuses that exact tile without replacing a saved quad', () => {
    const selected = { kind: 'stream' as const, targetRef: 'app:3', connectionRef: 'mac' };
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const first = result.current.activePage;
    const seeded = {
      activePaneId: 'q-0',
      panes: [
        { id: 'q-0', size: 0.25, activeTabId: 't-0', tabs: [{ id: 't-0', sessionId: 't-0', content: { kind: 'stream' as const, targetRef: 'app:0', connectionRef: 'mac', appBundleId: 'org.0' } }] },
        { id: 'q-1', size: 0.25, activeTabId: 't-1', tabs: [{ id: 't-1', sessionId: 't-1', content: { kind: 'stream' as const, targetRef: 'app:1', connectionRef: 'mac', appBundleId: 'org.1' } }] },
        { id: 'q-2', size: 0.25, activeTabId: 't-2', tabs: [{ id: 't-2', sessionId: 't-2', content: selected }] },
        { id: 'q-3', size: 0.25, activeTabId: 't-3', tabs: [{ id: 't-3', sessionId: 't-3', content: { kind: 'stream' as const, targetRef: 'app:4', connectionRef: 'mac', appBundleId: 'org.4' } }] },
      ],
    };
    const quad = setQuadLayout(seeded, 'bottom');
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

  const editor = { kind: 'stream' as const, connectionRef: 'mac', targetRef: 'window-1',
    appBundleId: 'org.editor', ownerName: 'Editor', title: 'notes' };

  it('reuses an owner-only record without a title match', () => {
    const ownerOnly = { ...editor, appBundleId: undefined };
    const initial = renderHook(() => useWorkspaceBook([], null, ownerOnly));
    const page = initial.result.current.activePage.id;
    initial.unmount();
    const reopened = renderHook(() => useWorkspaceBook([], null, { ...editor, title: 'draft', targetRef: 'window-2' }));
    expect(reopened.result.current.activePage.id).toBe(page);
    expect(reopened.result.current.activePage.layout.panes[0]?.tabs[0]?.content)
      .toMatchObject({ targetRef: 'window-2', appBundleId: 'org.editor' });
  });

  it('never treats displays as one application', () => {
    const display = { kind: 'stream' as const, connectionRef: 'mac', appBundleId: 'com.zterm.desktop' };
    const first = renderHook(() => useWorkspaceBook([], null, { ...display, targetRef: 'app-window:0:display:1' }));
    const displayPage = first.result.current.activePage.id;
    first.unmount();
    const second = renderHook(() => useWorkspaceBook([], null, { ...display, targetRef: 'app-window:0:display:2' }));
    expect(second.result.current.activePage.id).not.toBe(displayPage);
  });

  it('rebinds a unique app in its original quad slot and persists only the new window metadata', () => {
    const { result, unmount } = renderHook(() => useWorkspaceBook());
    const page = result.current.activePage;
    const seeded = {
      activePaneId: 'r-0',
      panes: [
        { id: 'r-0', size: 0.25, activeTabId: 'rt-0', tabs: [{ id: 'rt-0', sessionId: 'rt-0', content: { kind: 'stream' as const, connectionRef: 'mac', targetRef: 'other-0', appBundleId: 'org.other0' } }] },
        { id: 'r-1', size: 0.25, activeTabId: 'rt-1', tabs: [{ id: 'rt-1', sessionId: 'rt-1', content: { kind: 'stream' as const, connectionRef: 'mac', targetRef: 'other-1', appBundleId: 'org.other1' } }] },
        { id: 'r-2', size: 0.25, activeTabId: 'rt-2', tabs: [{ id: 'rt-2', sessionId: 'rt-2', content: editor }] },
        { id: 'r-3', size: 0.25, activeTabId: 'rt-3', tabs: [{ id: 'rt-3', sessionId: 'rt-3', content: { kind: 'stream' as const, connectionRef: 'mac', targetRef: 'other-3', appBundleId: 'org.other3' } }] },
      ],
    };
    const quad = setQuadLayout(seeded, 'left');
    const slot = quad.panes[2]!.id;
    act(() => result.current.setLayout(page.id, quad));
    act(() => result.current.attachContent(page.id, slot, 'live', editor));
    const tab = result.current.activePage.layout.panes[2]!.activeTabId;
    unmount();
    const selected = { ...editor, targetRef: 'window-2', title: 'draft', ownerName: undefined };
    const reopened = renderHook(() => useWorkspaceBook([], null, selected));
    expect(reopened.result.current.book.pages).toHaveLength(1);
    expect(reopened.result.current.activePage.layout).toMatchObject({ quadLayout: 'left', activePaneId: slot });
    reopened.unmount();
    const restored = renderHook(() => useWorkspaceBook()).result.current;
    expect(restored.activePage.layout.panes[2]?.tabs).toEqual([{ id: tab, sessionId: tab, content: selected }]);
  });

  it('prefers the exact window across pages and never overwrites ambiguous same-app siblings', () => {
    const { result, unmount } = renderHook(() => useWorkspaceBook([], null, editor));
    const first = result.current.activePage;
    act(() => { result.current.createWorkspace(); });
    const second = result.current.activePage;
    act(() => result.current.attachContent(second.id, second.layout.activePaneId, 'live', { ...editor, targetRef: 'window-2' }));
    unmount();
    const exact = renderHook(() => useWorkspaceBook([], null, { ...editor, title: 'renamed' }));
    expect(exact.result.current.activePage.id).toBe(first.id);
    expect(exact.result.current.activePage.layout.panes[0]?.tabs[0]?.content).toMatchObject({ title: 'renamed' });
    const previous = exact.result.current.book.pages;
    exact.unmount();
    const third = renderHook(() => useWorkspaceBook([], null, { ...editor, targetRef: 'window-3' })).result.current;
    expect(third.book.pages.slice(0, -1)).toEqual(previous);
    expect(third.activePage.layout.panes[0]?.tabs[0]?.content).toMatchObject({ targetRef: 'window-3' });
  });

  it.each([
    { ...editor, connectionRef: 'other' },
    { ...editor, appBundleId: 'org.other' },
    { ...editor, targetRef: 'new', appBundleId: 'org.other' },
    { ...editor, targetRef: 'new', appBundleId: undefined, ownerName: undefined },
  ])('does not reuse by title, conflicting bundle or different host ($connectionRef, $targetRef, $appBundleId)', selected => {
    const initial = renderHook(() => useWorkspaceBook([], null, editor));
    const saved = initial.result.current.activePage;
    initial.unmount();
    const reopened = renderHook(() => useWorkspaceBook([], null, selected)).result.current;
    expect(reopened.activePage.id).not.toBe(saved.id);
    expect(reopened.book.pages.find(page => page.id === saved.id)).toEqual(saved);
  });

  it('keeps partial confirmations on the same window and clears missing identity when switching', () => {
    const { result, unmount } = renderHook(() => useWorkspaceBook([], null, { ...editor, kind: 'host-browser', appBundleId: undefined }));
    const { id, layout } = result.current.activePage;
    const tab = layout.panes[0]!.activeTabId;
    const content = () => result.current.activePage.layout.panes[0]?.tabs[0]?.content;
    act(() => result.current.confirmTarget(id, layout.activePaneId, tab, editor.targetRef, editor.title, editor.appBundleId));
    expect(content()).toEqual({ ...editor, kind: 'host-browser' });
    act(() => result.current.confirmTarget(id, layout.activePaneId, tab, editor.targetRef, 'changed'));
    expect(content()).toMatchObject({ appBundleId: editor.appBundleId, ownerName: editor.ownerName });
    act(() => result.current.confirmTarget(id, layout.activePaneId, tab, 'window-2', 'new', undefined, 'Player'));
    expect(content()).toEqual({ kind: 'host-browser', connectionRef: 'mac', targetRef: 'window-2', title: 'new', ownerName: 'Player' });
    act(() => result.current.confirmTarget(id, layout.activePaneId, tab, 'window-3'));
    unmount();
    expect(renderHook(() => useWorkspaceBook()).result.current.activePage.layout.panes[0]?.tabs[0]?.content)
      .toEqual({ kind: 'host-browser', connectionRef: 'mac', targetRef: 'window-3' });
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
    const seeded = {
      activePaneId: 'n-0',
      panes: [
        { id: 'n-0', size: 0.5, activeTabId: 'nt-0', tabs: [{ id: 'nt-0', sessionId: 'nt-0', content: { kind: 'stream' as const, targetRef: 'app:0', connectionRef: 'saved-host' } }] },
        { id: 'n-1', size: 0.5, activeTabId: 'nt-1', tabs: [{ id: 'nt-1', sessionId: 'nt-1', content: { kind: 'stream' as const, targetRef: 'app:3', connectionRef: 'saved-host' } }] },
      ],
    };
    const quad = setQuadLayout(seeded, 'left');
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

  it('resets cleanly to an empty book while preserving autoRestore when closing the last tab', () => {
    const { result } = renderHook(() => useWorkspaceBook());
    const id = result.current.activePage.id;
    const pane = result.current.activePage.layout.activePaneId;
    act(() => result.current.setAutoRestore(false));
    act(() => result.current.attachContent(id, pane, 's1', {
      kind: 'stream', connectionRef: 'host-a', targetRef: 'display:1', title: 'Desktop',
    }));
    expect(result.current.activePage.layout.panes[0]?.tabs).toHaveLength(1);

    act(() => result.current.closeWorkspace(id));
    expect(result.current.book.pages).toHaveLength(1);
    expect(result.current.book.pages[0]?.layout.panes[0]?.tabs).toEqual([]);
    expect(result.current.book.autoRestore).toBe(false);
  });
});
