// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppPageState } from './useAppPageState';
import { useWorkspaceEditorBack } from './useWorkspaceEditorBack';
import { openTerminalPage } from '../lib/page-state';
import { STORAGE_KEYS } from '../lib/types';

const appListenerMock = vi.hoisted(() => ({
  backButton: null as null | (() => void),
  exitApp: vi.fn(async () => undefined),
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (eventName: string, listener: () => void) => {
      if (eventName === 'backButton') {
        appListenerMock.backButton = listener;
      }
      return {
        remove: vi.fn(async () => {
          if (appListenerMock.backButton === listener) {
            appListenerMock.backButton = null;
          }
        }),
      };
    }),
    exitApp: appListenerMock.exitApp,
  },
}));

describe('useAppPageState', () => {
  beforeEach(() => {
    localStorage.clear();
    appListenerMock.backButton = null;
    appListenerMock.exitApp.mockClear();
  });

  const sessionS1 = {
    id: 's1',
    hostId: 'host-s1',
    connectionName: 'Mac Studio',
    bridgeHost: '100.66.1.82',
    bridgePort: 3333,
    sessionName: 'freehand',
    title: 'freehand',
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
  } as any;

  it('opens the create form from the picker in a restored workspace', () => {
    const { result } = renderHook(() => useAppPageState({
      hosts: [], sessions: [], runtimeActiveSessionId: null, restoreWorkspaceOnLaunch: true,
      addHost: vi.fn(), updateHost: vi.fn(), deleteHost: vi.fn(), ensureTerminalPageVisible: vi.fn(),
    }));
    expect(result.current.pageState.kind).toBe('terminal');
    act(() => result.current.handleAddConnection());
    expect(result.current.pageState.kind).toBe('connection-properties');
  });

  it('opens a blank create form after editing and cancels without saving', () => {
    const host = { id: 'existing-host', name: 'Existing', createdAt: 1 } as any;
    const addHost = vi.fn();
    const updateHost = vi.fn();
    const { result } = renderHook(() => useAppPageState({
      hosts: [host], sessions: [], runtimeActiveSessionId: null,
      addHost, updateHost, deleteHost: vi.fn(), ensureTerminalPageVisible: vi.fn(),
    }));

    act(() => result.current.handleEdit(host));
    expect(result.current.editingHost).toBe(host);
    act(() => result.current.handleCancelHostForm());
    act(() => result.current.handleAddConnection());
    expect(result.current.pageState).toEqual({ kind: 'connection-properties' });
    expect(result.current.editingHost).toBeUndefined();
    expect(result.current.editingDraft).toBeUndefined();
    act(() => result.current.handleCancelHostForm());
    expect(result.current.pageState).toEqual({ kind: 'connections' });
    expect(addHost).not.toHaveBeenCalled();
    expect(updateHost).not.toHaveBeenCalled();
  });

  it('returns from settings to connections on the Android back gesture', async () => {
    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [],
      runtimeActiveSessionId: null,
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
    }));

    act(() => result.current.handleOpenSettingsPage());
    expect(result.current.pageState.kind).toBe('settings');
    await waitFor(() => expect(appListenerMock.backButton).not.toBeNull());

    act(() => appListenerMock.backButton?.());

    expect(result.current.pageState.kind).toBe('connections');
    expect(appListenerMock.exitApp).not.toHaveBeenCalled();
  });

  it('restores the stream host list without letting a late runtime session change the page', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'stream', streamSessionId: 'control' }));
    const ensureTerminalPageVisible = vi.fn();
    const { result, rerender } = renderHook((sessions: typeof sessionS1[]) => useAppPageState({
      hosts: [], sessions, runtimeActiveSessionId: 's1',
      addHost: vi.fn(), updateHost: vi.fn(), deleteHost: vi.fn(), ensureTerminalPageVisible,
    }), { initialProps: [] as typeof sessionS1[] });
    const home = { kind: 'connections', entryMode: 'stream' };
    expect(result.current.pageState).toEqual(home);
    act(() => result.current.handleOpenSettingsPage());
    rerender([sessionS1]);
    expect(result.current.pageState.kind).toBe('settings');
    act(() => appListenerMock.backButton?.());
    expect(result.current.pageState).toEqual(home);
    expect(ensureTerminalPageVisible).not.toHaveBeenCalled();
    expect(appListenerMock.exitApp).not.toHaveBeenCalled();
  });

  it('preserves Android exit behavior when the current page does not own back navigation', async () => {
    const back = vi.fn();
    const editor = renderHook(() => useWorkspaceEditorBack(true, false, back));
    renderHook(() => useAppPageState({
      hosts: [],
      sessions: [],
      runtimeActiveSessionId: null,
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
    }));

    await waitFor(() => expect(appListenerMock.backButton).not.toBeNull());
    act(() => appListenerMock.backButton?.());
    expect(back).toHaveBeenCalledTimes(1);
    expect(appListenerMock.exitApp).not.toHaveBeenCalled();
    editor.unmount();
    act(() => appListenerMock.backButton?.());
    expect(appListenerMock.exitApp).toHaveBeenCalledTimes(1);
  });

  it('consumes Android system back on the terminal page so the drawer edge cannot exit the app', async () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));
    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [sessionS1],
      runtimeActiveSessionId: 's1',
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
    }));

    expect(result.current.pageState.kind).toBe('terminal');
    await waitFor(() => expect(appListenerMock.backButton).not.toBeNull());
    act(() => appListenerMock.backButton?.());

    expect(result.current.pageState.kind).toBe('terminal');
    expect(appListenerMock.exitApp).not.toHaveBeenCalled();
  });

  it('does not cold-restore the terminal page when no runtime session exists', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));

    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [],
      runtimeActiveSessionId: null,
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
    }));

    expect(result.current.pageState.kind).toBe('connections');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_PAGE) || '{}')).toEqual({
      kind: 'connections',
    });
  });

  it('keeps persisted terminal page only when a runtime session can own it', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));
    const ensureTerminalPageVisible = vi.fn();

    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [sessionS1],
      runtimeActiveSessionId: 's1',
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible,
    }));

    expect(result.current.pageState.kind).toBe('terminal');
    expect(ensureTerminalPageVisible).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_PAGE) || '{}')).toEqual({
      kind: 'terminal',
    });
  });

  it('persists the live terminal page kind when the last runtime session closes', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));

    const { result, rerender } = renderHook(
      ({ sessions, runtimeActiveSessionId }) => useAppPageState({
        hosts: [],
        sessions,
        runtimeActiveSessionId,
        addHost: vi.fn(),
        updateHost: vi.fn(),
        deleteHost: vi.fn(),
        ensureTerminalPageVisible: vi.fn(),
      }),
      {
        initialProps: {
          sessions: [sessionS1] as any[],
          runtimeActiveSessionId: 's1' as string | null,
        },
      },
    );

    expect(result.current.pageState.kind).toBe('terminal');

    // The last tab closes: the runtime session disappears while the empty
    // terminal page remains the live page (openTerminalPage() re-render).
    rerender({ sessions: [], runtimeActiveSessionId: null });
    act(() => result.current.setPageState(openTerminalPage()));

    expect(result.current.pageState.kind).toBe('terminal');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_PAGE) || '{}')).toEqual({
      kind: 'terminal',
    });
  });

  it('does not restore terminal when the active runtime id is stale', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));
    const ensureTerminalPageVisible = vi.fn();

    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [sessionS1],
      runtimeActiveSessionId: 'stale-session',
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible,
    }));

    expect(result.current.pageState.kind).toBe('connections');
    expect(ensureTerminalPageVisible).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_PAGE) || '{}')).toEqual({
      kind: 'connections',
    });
  });

  it('restores the terminal page on cold start once the persisted session is materialized', async () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 's1');
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([{
      sessionId: 's1',
      hostId: 'host-s1',
      connectionName: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'freehand',
      createdAt: 1,
    }]));
    const ensureTerminalPageVisible = vi.fn();

    const { result, rerender } = renderHook(
      ({ sessions, runtimeActiveSessionId }) => useAppPageState({
        hosts: [],
        sessions,
        runtimeActiveSessionId,
        addHost: vi.fn(),
        updateHost: vi.fn(),
        deleteHost: vi.fn(),
        ensureTerminalPageVisible,
      }),
      {
        initialProps: {
          sessions: [] as any[],
          runtimeActiveSessionId: null as string | null,
        },
      },
    );

    expect(result.current.pageState.kind).toBe('connections');
    expect(result.current.hadPersistedTerminalPage).toBe(true);

    rerender({ sessions: [sessionS1], runtimeActiveSessionId: 's1' });

    await waitFor(() => {
      expect(result.current.pageState.kind).toBe('terminal');
    });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_PAGE) || '{}')).toEqual({
      kind: 'terminal',
    });
    expect(ensureTerminalPageVisible).toHaveBeenCalledTimes(1);
  });

  it('does not treat the persisted active session as cold-start restore truth', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 's1');
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([{
      sessionId: 's1',
      hostId: 'host-s1',
      connectionName: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionName: 'freehand',
      createdAt: 1,
    }]));

    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [],
      runtimeActiveSessionId: null,
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
    }));

    expect(result.current.pageState.kind).toBe('connections');
  });

  it('syncs saved hosts to the server preset owner before returning to connections', () => {
    const addHost = vi.fn((host) => ({
      id: 'host-1',
      createdAt: 123,
      ...host,
    }));
    const syncSavedHostToServerPreset = vi.fn();
    const updateHost = vi.fn();

    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [],
      runtimeActiveSessionId: null,
      addHost,
      updateHost,
      deleteHost: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      syncSavedHostToServerPreset,
    }));

    const hostData = {
      name: 'macbookair',
      connectionName: 'macbookair',
      bridgeHost: '100.86.84.63',
      bridgePort: 3333,
      daemonHostId: 'macbook-air',
      sessionName: 'server',
      authToken: 'token',
      authType: 'password' as const,
      password: undefined,
      privateKey: undefined,
      autoCommand: '',
      tags: [],
      pinned: false,
      lastConnected: undefined,
    };

    act(() => result.current.handleAddConnection());
    expect(result.current.editingHost).toBeUndefined();
    act(() => {
      result.current.handleSaveHost(hostData);
    });

    expect(addHost).toHaveBeenCalledWith(hostData);
    expect(updateHost).not.toHaveBeenCalled();
    expect(syncSavedHostToServerPreset).toHaveBeenCalledWith(hostData);
    expect(result.current.pageState.kind).toBe('connections');
  });

  it('does not auto-jump to terminal when allowPersistedTerminalAutoJump is false', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));
    const ensureTerminalPageVisible = vi.fn();

    const { result } = renderHook(() => useAppPageState({
      hosts: [],
      sessions: [sessionS1],
      runtimeActiveSessionId: 's1',
      allowPersistedTerminalAutoJump: false,
      addHost: vi.fn(),
      updateHost: vi.fn(),
      deleteHost: vi.fn(),
      ensureTerminalPageVisible,
    }));

    expect(result.current.pageState.kind).toBe('connections');
    expect(ensureTerminalPageVisible).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.ACTIVE_PAGE) || '{}')).toEqual({
      kind: 'connections',
    });
  });
});
