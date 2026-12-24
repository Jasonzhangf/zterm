// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOpenTabRuntime } from './useOpenTabRuntime';
import { STORAGE_KEYS } from '../lib/types';
import { auditOpenTabsAgainstRemoteSessions as auditOpenTabsAgainstRemoteSessionsMock } from '../lib/remote-tab-audit';

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(() => Promise.resolve({ remove: vi.fn() })),
  },
}));

vi.mock('../lib/remote-tab-audit', () => ({
  auditOpenTabsAgainstRemoteSessions: vi.fn(async () => undefined),
}));

class NoopWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = NoopWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {}

  send() {}

  close() {
    this.readyState = NoopWebSocket.CLOSED;
    this.onclose?.();
  }
}

function buildSession(id: string, state: 'connected' | 'connecting' | 'reconnecting' | 'disconnected' | 'error' = 'connected') {
  return {
    id,
    hostId: `host-${id}`,
    connectionName: `conn-${id}`,
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName: `session-${id}`,
    authToken: `token-${id}`,
    title: `session-${id}`,
    ws: null,
    state,
    hasUnread: false,
    createdAt: id === 's1' ? 1 : 2,
    daemonHeadRevision: id === 's1' ? 1 : 9,
    daemonHeadEndIndex: id === 's1' ? 1 : 9,
    buffer: {
      lines: [],
      gapRanges: [],
      startIndex: 0,
      endIndex: 0,
      bufferHeadStartIndex: 0,
      bufferTailEndIndex: 0,
      cols: 80,
      rows: 24,
      cursorKeysApp: false,
      cursor: null,
      updateKind: 'replace' as const,
      revision: id === 's1' ? 1 : 9,
    },
  } as any;
}

function seedOpenTabs() {
  localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([
    {
      sessionId: 's1',
      hostId: 'host-s1',
      connectionName: 'conn-s1',
      bridgeHost: '127.0.0.1',
      bridgePort: 3333,
      sessionName: 'session-s1',
      authToken: 'token-s1',
      createdAt: 1,
    },
    {
      sessionId: 's2',
      hostId: 'host-s2',
      connectionName: 'conn-s2',
      bridgeHost: '127.0.0.1',
      bridgePort: 3333,
      sessionName: 'session-s2',
      authToken: 'token-s2',
      createdAt: 2,
    },
  ]));
  localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 's1');
}

describe('useOpenTabRuntime explicit resume gating', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('WebSocket', NoopWebSocket);
    seedOpenTabs();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not double-resume a target that already has a connecting runtime shell', () => {
    const switchSession = vi.fn();
    const resumeActiveSessionTransport = vi.fn(() => true);

    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'explicit-resume',
      sessions: [buildSession('s1', 'connected'), buildSession('s2', 'connecting')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's2'),
      closeSession: vi.fn(),
      switchSession,
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport,
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState: vi.fn(),
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    act(() => {
      result.current.handleSwitchSession('s2');
    });

    expect(switchSession).toHaveBeenCalledTimes(1);
    expect(switchSession).toHaveBeenCalledWith('s2', { refreshSource: 'explicit-resume' });
    expect(resumeActiveSessionTransport).not.toHaveBeenCalled();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('s2');
  });

  it('keeps explicit resume for a disconnected target that needs transport reopen', () => {
    const switchSession = vi.fn();
    const resumeActiveSessionTransport = vi.fn(() => true);

    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'explicit-resume',
      sessions: [buildSession('s1', 'connected'), buildSession('s2', 'disconnected')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's2'),
      closeSession: vi.fn(),
      switchSession,
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport,
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState: vi.fn(),
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    act(() => {
      result.current.handleSwitchSession('s2');
    });

    expect(switchSession).toHaveBeenCalledTimes(1);
    expect(switchSession).toHaveBeenCalledWith('s2', { refreshSource: 'explicit-resume' });
    expect(resumeActiveSessionTransport).toHaveBeenCalledTimes(1);
    expect(resumeActiveSessionTransport).toHaveBeenCalledWith('s2');
  });

  it('passes open sessions and mux target manager into remote audits', async () => {
    const auditMock = vi.mocked(auditOpenTabsAgainstRemoteSessionsMock);
    auditMock.mockClear();
    localStorage.clear();
    const manageTmuxSessionsOnOpenTransport = vi.fn(async () => ['session-s1']);
    const baseOptions = {
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'explicit-resume' as const,
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's1'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      manageTmuxSessionsOnOpenTransport,
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState: vi.fn(),
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    };

    const { rerender } = renderHook(
      ({ sessions }) => useOpenTabRuntime({
        ...baseOptions,
        sessions,
      }),
      { initialProps: { sessions: [] as any[] } },
    );

    rerender({ sessions: [buildSession('s1', 'connected')] });

    await waitFor(() => expect(auditMock).toHaveBeenCalled());
    const [, deps] = auditMock.mock.calls[auditMock.mock.calls.length - 1]! as any;
    expect(deps).toEqual(expect.objectContaining({
      sessionsRef: expect.any(Object),
      prioritySessionIdsRef: expect.any(Object),
      manageTmuxSessionsOnOpenTransport,
    }));
    expect((deps as any).sessionsRef.current.map((session: any) => session.id)).toEqual(['s1']);
    expect((deps as any).prioritySessionIdsRef.current).toEqual([null, 's1']);
  });

  it('does not audit historical session groups during cold launch with no open tabs', async () => {
    const auditMock = vi.mocked(auditOpenTabsAgainstRemoteSessionsMock);
    auditMock.mockClear();
    localStorage.clear();

    renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync',
      sessions: [],
      sessionGroups: [{
        id: 'history-1',
        name: 'historical',
        bridgeHost: '100.75.122.121',
        bridgePort: 3333,
        daemonHostId: 'windows-office',
        authToken: 'token-history',
        sessionNames: ['zterm'],
        lastOpenedAt: Date.now(),
        missingSessionNames: [],
      }],
      runtimeActiveSessionId: null,
      createSession: vi.fn(() => 'session-created'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState: vi.fn(),
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(auditMock).not.toHaveBeenCalled();
  });

  it('runs legacy storage cleanup once across rerenders while preserving OPEN_TABS and ACTIVE_SESSION', () => {
    localStorage.setItem(STORAGE_KEYS.SAVED_TAB_LISTS, 'legacy');
    localStorage.setItem('zterm:closed-tab-reuse-keys', 'legacy');
    const removeItem = vi.spyOn(window.localStorage, 'removeItem');
    const options = {
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions: [] as any[],
      sessionGroups: [],
      runtimeActiveSessionId: null,
      createSession: vi.fn(() => 'session-created'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState: vi.fn(),
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    };

    const { rerender } = renderHook(() => useOpenTabRuntime(options));
    expect(removeItem).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).not.toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('s1');
    expect(localStorage.getItem(STORAGE_KEYS.SAVED_TAB_LISTS)).toBeNull();
    expect(localStorage.getItem('zterm:closed-tab-reuse-keys')).toBeNull();

    rerender();

    expect(removeItem).toHaveBeenCalledTimes(2);
  });

  it('restores persisted tabs even when exited from connections page and flushes synchronously on pagehide', () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'connections' }));
    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions: [buildSession('s1', 'connected'), buildSession('s2', 'connected')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 'session-created'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState: vi.fn(),
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    expect(result.current.openTabState.tabs.map((t) => t.sessionId)).toEqual(['s1', 's2']);
    expect(result.current.openTabState.activeSessionId).toBe('s1');

    localStorage.removeItem(STORAGE_KEYS.OPEN_TABS);
    localStorage.removeItem(STORAGE_KEYS.ACTIVE_SESSION);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pagehide'));

    const savedTabs = JSON.parse(localStorage.getItem(STORAGE_KEYS.OPEN_TABS) || '[]');
    expect(savedTabs.map((t: { sessionId: string }) => t.sessionId)).toEqual(['s1', 's2']);
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('s1');
  });

  it('keeps the terminal page when a background tab is closed', () => {
    const setPageState = vi.fn();
    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions: [buildSession('s1', 'connected'), buildSession('s2', 'connected')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's2'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState,
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    setPageState.mockClear();

    act(() => {
      result.current.handleCloseSession('s2', 'terminal-session-drawer-close-button');
    });

    const updater = setPageState.mock.calls.at(-1)?.[0] as (current: { kind: 'terminal' }) => { kind: 'terminal' };
    const currentState = { kind: 'terminal' } as const;
    expect(updater(currentState)).toBe(currentState);
  });

  it('closes the outgoing runtime before explicitly resuming the surviving active tab', () => {
    const closeSession = vi.fn();
    const switchSession = vi.fn();
    const setPageState = vi.fn();
    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions: [buildSession('s1', 'connected'), buildSession('s2', 'connected')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's2'),
      closeSession,
      switchSession,
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState,
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    act(() => {
      result.current.handleCloseSession('s1', 'terminal-session-drawer-close-button');
    });

    expect(closeSession).toHaveBeenCalledWith('s1');
    expect(switchSession).toHaveBeenCalledWith('s2', { refreshSource: 'explicit-resume' });
    expect(closeSession.mock.invocationCallOrder[0]).toBeLessThan(switchSession.mock.invocationCallOrder[0]);

    const updater = setPageState.mock.calls.at(-1)?.[0] as (current: { kind: 'terminal' }) => { kind: 'terminal' };
    expect(updater({ kind: 'terminal' })).toEqual({ kind: 'terminal' });
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('s2');
  });

  it('keeps the terminal page when the active tab is closed and tabs remain', () => {
    const setPageState = vi.fn();
    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions: [buildSession('s1', 'connected'), buildSession('s2', 'connected')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's2'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState,
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    setPageState.mockClear();

    act(() => {
      result.current.handleCloseSession('s1', 'terminal-session-drawer-close-button');
    });

    const updater = setPageState.mock.calls.at(-1)?.[0] as (current: { kind: 'terminal' }) => { kind: 'terminal' };
    expect(updater({ kind: 'terminal' })).toEqual({ kind: 'terminal' });
  });

  it('keeps the terminal page and clears active state when the last tab is closed', () => {
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([
      {
        sessionId: 's1',
        hostId: 'host-s1',
        connectionName: 'conn-s1',
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'session-s1',
        authToken: 'token-s1',
        createdAt: 1,
      },
    ]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 's1');

    const setPageState = vi.fn();
    const { result } = renderHook(() => useOpenTabRuntime({
      bridgeSettings: { servers: [] } as any,
      hosts: [],
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions: [buildSession('s1', 'connected')],
      sessionGroups: [],
      runtimeActiveSessionId: 's1',
      createSession: vi.fn(() => 's1'),
      closeSession: vi.fn(),
      switchSession: vi.fn(),
      moveSession: vi.fn(),
      renameSession: vi.fn(),
      reconnectSession: vi.fn(),
      resumeActiveSessionTransport: vi.fn(() => true),
      notifyTargetNetworkSignal: vi.fn(),
      reportTargetNetworkProbeError: vi.fn(),
      clearSessionDraft: vi.fn(),
      ensureTerminalPageVisible: vi.fn(),
      setPageState,
      pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
    }));

    act(() => {
      result.current.handleCloseSession('s1', 'terminal-session-drawer-close-button');
    });

    const updater = setPageState.mock.calls.at(-1)?.[0] as (current: { kind: 'terminal' }) => { kind: 'terminal' };
    expect(updater({ kind: 'terminal' })).toEqual({ kind: 'terminal' });
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBeNull();
  });

  it('cold-restores persisted TUI tabs even when __zterm_stream_control__ session already exists in runtime', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ sessions: ['humanagent-pi-93'] }),
    })));
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([
      {
        sessionId: 'tui-restored-1',
        hostId: 'host-mac-studio',
        connectionName: '100.66.1.82 · humanagent-pi-93',
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        daemonHostId: 'mac-studio',
        sessionName: 'humanagent-pi-93',
        authToken: '',
        createdAt: 100,
      },
    ]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'tui-restored-1');

    const createSession = vi.fn((_host, opts) => opts?.sessionId || 'tui-restored-1');
    const streamControl = buildSession('stream-ctrl-1', 'connected');
    streamControl.sessionName = '__zterm_stream_control__';
    const bridgeSettings = { servers: [] } as any;
    const hosts = [{
      id: 'host-mac-studio',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      daemonHostId: 'mac-studio',
      sessionName: 'humanagent-pi-93',
    }] as any;
    const sessions = [streamControl];
    const sessionGroups: any[] = [];
    const closeSession = vi.fn();
    const switchSession = vi.fn();
    const moveSession = vi.fn();
    const renameSession = vi.fn();
    const reconnectSession = vi.fn();
    const resumeActiveSessionTransport = vi.fn(() => true);
    const notifyTargetNetworkSignal = vi.fn();
    const reportTargetNetworkProbeError = vi.fn();
    const clearSessionDraft = vi.fn();
    const ensureTerminalPageVisible = vi.fn();
    const setPageState = vi.fn();
    const pruneSessionGroupSelectionToRemoteTruth = vi.fn();

    renderHook(() => useOpenTabRuntime({
      fromLiveShell: true,
      bridgeSettings,
      hosts,
      hostsLoaded: true,
      restoreSwitchReason: 'restore-sync' as const,
      sessions,
      sessionGroups,
      runtimeActiveSessionId: streamControl.id,
      createSession,
      closeSession,
      switchSession,
      moveSession,
      renameSession,
      reconnectSession,
      resumeActiveSessionTransport,
      notifyTargetNetworkSignal,
      reportTargetNetworkProbeError,
      clearSessionDraft,
      ensureTerminalPageVisible,
      setPageState,
      pruneSessionGroupSelectionToRemoteTruth,
    }));

    await waitFor(() => {
      expect(createSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionName: 'humanagent-pi-93' }),
        expect.objectContaining({ sessionId: 'tui-restored-1', connect: false }),
      );
    }, { timeout: 4000 });
  });
});
