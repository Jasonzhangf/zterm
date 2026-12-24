// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceBook } from './useWorkspaceBook';

describe('useWorkspaceBook timely persistence & reopen restore', () => {
  const storageMap = new Map<string, string>();

  beforeEach(() => {
    storageMap.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => { storageMap.set(key, value); },
      removeItem: (key: string) => { storageMap.delete(key); },
    });
  });

  it('persists every created tab and active tab immediately and restores them identically after reopen', () => {
    const first = renderHook(() => useWorkspaceBook());
    const initialId = first.result.current.activePage.id;

    let secondId = '';
    let thirdId = '';
    act(() => {
      secondId = first.result.current.createWorkspace({
        id: 'ws-tab-2',
        layout: { panes: [{ id: 'pane-ws-tab-2', size: 1, tabs: [], activeTabId: '' }], activePaneId: 'pane-ws-tab-2' },
      });
      thirdId = first.result.current.createWorkspace({
        id: 'ws-tab-3',
        layout: { panes: [{ id: 'pane-ws-tab-3', size: 1, tabs: [], activeTabId: '' }], activePaneId: 'pane-ws-tab-3' },
      });
      first.result.current.selectWorkspace(secondId);
    });

    // Clear and trigger synchronous pagehide / visibilitychange flush
    storageMap.clear();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));

    first.unmount();

    const reopened = renderHook(() => useWorkspaceBook());
    expect(reopened.result.current.book.pages.map((p) => p.id)).toEqual([
      initialId,
      secondId,
      thirdId,
    ]);
    expect(reopened.result.current.activePage.id).toBe(secondId);
  });
});
