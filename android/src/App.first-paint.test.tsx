// @vitest-environment jsdom

import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { DEFAULT_TERMINAL_CACHE_LINES } from './lib/mobile-config';
import { STORAGE_KEYS, type ServerMessage, type TerminalCell } from './lib/types';
import { useSessionRenderBufferSnapshot } from './lib/session-render-buffer-store';

const fetchTmuxSessionsMock = vi.fn();

const dagpipePlugin = vi.hoisted(() => ({
  runPhase6Composition: vi.fn(),
  runPhase6Control: vi.fn(),
}));

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return {
    ...actual,
    registerPlugin: (name: string, implementations?: Parameters<typeof actual.registerPlugin>[1]) => (
      name === 'DagpipeCore' ? dagpipePlugin : actual.registerPlugin(name, implementations)
    ),
  };
});

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];
  static controlInstances: MockWebSocket[] = [];

  readonly url: string;
  readonly transportRole: 'control' | 'session';
  readyState = MockWebSocket.CONNECTING;
  sent: Array<string | ArrayBuffer> = [];
  onopen: ((event?: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    const role = (() => {
      try {
        const parsed = new URL(url);
        const explicitRole = parsed.searchParams.get('ztermTransport');
        if (explicitRole === 'control' || explicitRole === 'session') {
          return explicitRole;
        }
        const normalizedUrl = parsed.toString();
        const hasExistingControlForTarget = MockWebSocket.controlInstances.some((socket) => socket.url === normalizedUrl);
        return hasExistingControlForTarget ? 'session' : 'control';
      } catch {
        const hasExistingControlForTarget = MockWebSocket.controlInstances.some((socket) => socket.url === url);
        return hasExistingControlForTarget ? 'session' : 'control';
      }
    })();
    this.transportRole = role;
    if (role === 'control') {
      MockWebSocket.controlInstances.push(this);
      queueMicrotask(() => {
        if (this.readyState === MockWebSocket.CONNECTING) {
          this.triggerOpen();
        }
      });
      return;
    }
    MockWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
    if (this.transportRole !== 'control' || typeof data !== 'string') {
      return;
    }
    const message = JSON.parse(data);
    if (message?.type !== 'session-open') {
      return;
    }
    const payload = message.payload || {};
    this.triggerMessage({
      type: 'session-ticket',
      payload: {
        openRequestId: payload.openRequestId,
        sessionTransportToken: `ticket-${payload.openRequestId}`,
        sessionName: payload.sessionName,
      },
    } as ServerMessage);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }

  triggerOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  triggerMessage(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  static reset() {
    MockWebSocket.instances = [];
    MockWebSocket.controlInstances = [];
  }
}

function encodeCells(cells: TerminalCell[]) {
  return cells.map((cell) => String.fromCodePoint(cell.char || 32)).join('');
}

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('./plugins/ScreenOrientationPlugin', async (importOriginal) => ({
  ...await importOriginal<typeof import('./plugins/ScreenOrientationPlugin')>(),
  ScreenOrientationPlugin: { setOrientation: vi.fn(async () => ({ orientation: 'portrait' })) },
}));

vi.mock('./hooks/useBridgeSettingsStorage', () => ({
  useBridgeSettingsStorage: () => ({
    settings: {
      servers: [],
      targetHost: '127.0.0.1',
      targetPort: 3333,
      targetAuthToken: '',
      terminalCacheLines: DEFAULT_TERMINAL_CACHE_LINES,
      terminalThemeId: 'default',
      terminalWidthMode: 'mirror-fixed',
    },
    setSettings: vi.fn(),
  }),
}));

vi.mock('./hooks/useHostStorage', () => ({
  useHostStorage: () => ({
    hosts: [],
    isLoaded: true,
    addHost: vi.fn(),
    upsertHost: (host: any) => ({
      ...host,
      id: host.id || `host:${host.bridgeHost}:${host.bridgePort}:${host.sessionName}`,
      createdAt: host.createdAt || Date.now(),
    }),
    updateHost: vi.fn(),
    deleteHost: vi.fn(),
  }),
}));

vi.mock('./hooks/useQuickActionStorage', () => ({
  useQuickActionStorage: () => ({
    quickActions: [],
    setQuickActions: vi.fn(),
  }),
}));

vi.mock('./hooks/useShortcutActionStorage', () => ({
  useShortcutActionStorage: () => ({
    shortcutActions: [],
    setShortcutActions: vi.fn(),
  }),
}));

vi.mock('./hooks/useSessionDraftStorage', () => ({
  useSessionDraftStorage: () => ({
    drafts: {},
    setDraft: vi.fn(),
    clearDraft: vi.fn(),
    pruneDrafts: vi.fn(),
  }),
}));

vi.mock('./hooks/useSessionHistoryStorage', () => ({
  useSessionHistoryStorage: () => ({
    sessionGroups: [],
    setSessionGroupSelection: vi.fn(),
    deleteSessionGroup: vi.fn(),
    pruneSessionGroupSelectionToRemoteTruth: vi.fn(),
  }),
}));

vi.mock('./hooks/useAppUpdate', () => ({
  useAppUpdate: () => ({
    preferences: { manifestUrl: '', autoCheckOnLaunch: false, ignoreUntilManualCheck: false, skippedVersionCode: undefined, lastCheckedAt: undefined, lastSeenVersionCode: undefined },
    runtimeVersionCode: 1011491,
    latestManifest: null,
    availableManifest: null,
    checking: false,
    installing: false,
    lastError: null,
    updateStage: 'idle',
    setPreferences: vi.fn(),
    checkForUpdates: vi.fn(),
    dismissAvailableManifest: vi.fn(),
    skipCurrentVersion: vi.fn(),
    ignoreUntilManualCheck: vi.fn(),
    resetIgnorePolicy: vi.fn(),
    startUpdate: vi.fn(),
  }),
}));

vi.mock('./lib/tmux-sessions', () => ({
  fetchTmuxSessions: (...args: unknown[]) => fetchTmuxSessionsMock(...args),
}));

vi.mock('./components/tmux/TmuxSessionPickerSheet', () => ({
  TmuxSessionPickerSheet: () => null,
}));

vi.mock('./pages/ConnectionsPage', () => ({
  ConnectionsPage: () => <div data-testid="connections-page" />,
}));

vi.mock('./pages/ConnectionPropertiesPage', () => ({
  ConnectionPropertiesPage: () => <div data-testid="connection-properties-page" />,
}));

vi.mock('./pages/SettingsPage', () => ({
  SettingsPage: () => <div data-testid="settings-page" />,
}));

vi.mock('./pages/TerminalPage', () => ({
  TerminalPage: ({
    sessions,
    activeSession,
    onSwitchSession,
    onTerminalViewportChange,
    sessionBufferStore,
  }: {
    sessions: any[];
    activeSession: any;
    onSwitchSession: (sessionId: string) => void;
    onTerminalViewportChange?: (sessionId: string, state: { mode: 'follow' | 'reading'; viewportEndIndex: number; viewportRows: number }) => void;
    sessionBufferStore?: { getSnapshot: (sessionId: string) => { buffer: { lines: any[]; bufferTailEndIndex: number; endIndex: number } } };
  }) => {
    const activeBufferSnapshot = useSessionRenderBufferSnapshot(sessionBufferStore as any, activeSession?.id || null);
    const liveBuffer = activeSession ? activeBufferSnapshot.buffer : activeSession?.buffer;

    useEffect(() => {
      if (!activeSession || !onTerminalViewportChange) {
        return;
      }
      onTerminalViewportChange(activeSession.id, {
        mode: 'follow',
        viewportEndIndex: Math.max(
          0,
          Math.floor(
            liveBuffer?.daemonHeadEndIndex
            || liveBuffer?.bufferTailEndIndex
            || liveBuffer?.endIndex
            || 0,
          ),
        ),
        viewportRows: 24,
      });
    }, [activeSession?.id, liveBuffer?.daemonHeadEndIndex, liveBuffer?.bufferTailEndIndex, liveBuffer?.endIndex, onTerminalViewportChange]);

    const activeLines = (liveBuffer?.lines || []).map(encodeCells).join('|');
    return (
      <div data-testid="terminal-page">
        <div data-testid="active-session-id">{activeSession?.id || 'missing'}</div>
        <div data-testid="active-session-lines">{activeLines}</div>
        {sessions.map((session) => (
          <button key={session.id} type="button" onClick={() => onSwitchSession(session.id)}>
            switch-{session.id}
          </button>
        ))}
      </div>
    );
  },
}));

describe('App first paint regression', () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    cleanup();
    const storageBacking = new Map<string, string>();
    const storageShim = {
      get length() {
        return storageBacking.size;
      },
      clear() {
        storageBacking.clear();
      },
      getItem(key: string) {
        return storageBacking.has(key) ? storageBacking.get(key)! : null;
      },
      key(index: number) {
        return Array.from(storageBacking.keys())[index] ?? null;
      },
      removeItem(key: string) {
        storageBacking.delete(key);
      },
      setItem(key: string, value: string) {
        storageBacking.set(key, String(value));
      },
    } as Storage;
    vi.stubGlobal('localStorage', storageShim);
    localStorage.clear();
    MockWebSocket.reset();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    fetchTmuxSessionsMock.mockReset();
    fetchTmuxSessionsMock.mockImplementation(async (target: { bridgeHost?: string; bridgePort?: number }) => {
      if (target?.bridgeHost === '127.0.0.1' && target?.bridgePort === 3333) {
        return ['zterm_mirror_lab', 'zterm_mirror_lab_2'];
      }
      return [];
    });
  });

  afterEach(async () => {
    await act(async () => cleanup());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.WebSocket = originalWebSocket;
  });

  it.each(['ios', 'web'])('starts the existing Web app path on %s without DagpipeCore', async (platform) => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(platform !== 'web');
    dagpipePlugin.runPhase6Composition.mockReset().mockRejectedValue(
      new Error(`"DagpipeCore" plugin is not implemented on ${platform}`),
    );
    dagpipePlugin.runPhase6Control.mockReset().mockRejectedValue(new Error('DagpipeCore unavailable'));

    await act(async () => { render(<App />); });

    expect(await screen.findByTestId('workspace-home')).toBeTruthy();
    expect(screen.queryByTestId('connections-page')).toBeNull();
    expect(screen.queryByText('应用初始化失败')).toBeNull();
    expect(dagpipePlugin.runPhase6Composition).not.toHaveBeenCalled();
    await act(async () => cleanup());
    expect(dagpipePlugin.runPhase6Control).not.toHaveBeenCalled();
  });

  it('shows the initialization failure when Android is missing DagpipeCore', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    const message = '"DagpipeCore" plugin is not implemented on android';
    dagpipePlugin.runPhase6Composition.mockReset().mockRejectedValue(new Error(message));
    dagpipePlugin.runPhase6Control.mockReset().mockRejectedValue(new Error(message));

    await act(async () => { render(<App />); });

    await waitFor(() => expect(screen.getByText('应用初始化失败')).toBeTruthy());
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByTestId('workspace-home')).toBeNull();
    expect(screen.queryByTestId('connections-page')).toBeNull();
    expect(dagpipePlugin.runPhase6Composition).toHaveBeenCalledTimes(1);
  });

  it('cold start drops current-process tab keys while routing stale page focus to the workspace home', async () => {
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([
      {
        sessionId: 'session-1',
        hostId: 'host-1',
        connectionName: 'Session 1',
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'session-1',
        createdAt: 1,
      },
    ]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'session-1');
    localStorage.setItem(STORAGE_KEYS.SAVED_TAB_LISTS, JSON.stringify([{ id: 'saved-list-1', tabs: [] }]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'connections' }));

    render(<App />);

    expect(await screen.findByTestId('workspace-home')).toBeTruthy();
    expect(screen.queryByTestId('connections-page')).toBeNull();
    expect(screen.queryByTestId('terminal-page')).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.SAVED_TAB_LISTS)).toBeNull();
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('does not let stale ACTIVE_PAGE focus open an empty terminal shell when tab storage is absent', async () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal', sessionId: 'session-2' }));

    render(<App />);

    expect(await screen.findByTestId('workspace-home')).toBeTruthy();
    expect(screen.queryByTestId('connections-page')).toBeNull();
    expect(screen.queryByTestId('terminal-page')).toBeNull();
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBeNull();
  });
});
