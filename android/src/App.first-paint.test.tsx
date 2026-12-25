// @vitest-environment jsdom

import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorageShim } from './test-utils/storage-shim';
import { MockWebSocket } from './test-utils/mock-websocket';
import App from './App';
import { STORAGE_KEYS, type TerminalCell } from './lib/types';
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

vi.mock('./hooks/useBridgeSettingsStorage', async () => ({ useBridgeSettingsStorage: (await import('./test-utils/app-shell-mocks')).createBridgeSettingsStorageMock }));

vi.mock('./hooks/useHostStorage', async () => ({ useHostStorage: (await import('./test-utils/app-shell-mocks')).createHostStorageMock }));

vi.mock('./hooks/useQuickActionStorage', async () => ({ useQuickActionStorage: (await import('./test-utils/app-shell-mocks')).createQuickActionStorageMock }));

vi.mock('./hooks/useShortcutActionStorage', async () => ({ useShortcutActionStorage: (await import('./test-utils/app-shell-mocks')).createShortcutActionStorageMock }));

vi.mock('./hooks/useSessionDraftStorage', async () => ({ useSessionDraftStorage: (await import('./test-utils/app-shell-mocks')).createSessionDraftStorageMock }));

vi.mock('./hooks/useSessionHistoryStorage', async () => ({ useSessionHistoryStorage: (await import('./test-utils/app-shell-mocks')).createSessionHistoryStorageMock }));

vi.mock('./hooks/useAppUpdate', async () => ({ useAppUpdate: (await import('./test-utils/app-shell-mocks')).createAppUpdateMock }));

vi.mock('./lib/tmux-sessions', () => ({
  fetchTmuxSessions: (...args: unknown[]) => fetchTmuxSessionsMock(...args),
}));

vi.mock('./components/tmux/TmuxSessionPickerSheet', async () => ({ TmuxSessionPickerSheet: (await import('./test-utils/app-shell-mocks')).TmuxSessionPickerSheet }));

vi.mock('./pages/ConnectionsPage', async () => ({ ConnectionsPage: (await import('./test-utils/app-shell-mocks')).ConnectionsPage }));

vi.mock('./pages/ConnectionPropertiesPage', async () => ({ ConnectionPropertiesPage: (await import('./test-utils/app-shell-mocks')).ConnectionPropertiesPage }));

vi.mock('./pages/SettingsPage', async () => ({ SettingsPage: (await import('./test-utils/app-shell-mocks')).SettingsPage }));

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
    const storageShim = createStorageShim();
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

  it('cold start restores persisted tab keys and clears legacy SAVED_TAB_LISTS even when ACTIVE_PAGE is connections', async () => {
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

    expect(await screen.findByTestId('terminal-page')).toBeTruthy();
    expect(screen.getByTestId('active-session-id').textContent).toBe('session-1');
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).not.toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('session-1');
    expect(localStorage.getItem(STORAGE_KEYS.SAVED_TAB_LISTS)).toBeNull();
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
