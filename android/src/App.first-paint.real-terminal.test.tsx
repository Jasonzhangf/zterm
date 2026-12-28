// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { STORAGE_KEYS, type ServerMessage } from './lib/types';

const fetchTmuxSessionsMock = vi.fn();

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

class ResizeObserverMock {
  static instances = new Set<ResizeObserverMock>();

  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ResizeObserverMock.instances.add(this);
  }

  observe() {}
  unobserve() {}
  disconnect() {
    ResizeObserverMock.instances.delete(this);
  }

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }

  static triggerAll() {
    for (const instance of Array.from(ResizeObserverMock.instances)) {
      instance.trigger();
    }
  }

  static reset() {
    ResizeObserverMock.instances.clear();
  }
}

const backListeners = vi.hoisted(() => new Set<() => void>());
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (event: string, listener: () => void) => {
      if (event === 'backButton') backListeners.add(listener);
      return { remove: async () => { backListeners.delete(listener); } };
    }),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => 'web',
    isNativePlatform: () => false,
  },
  registerPlugin: () => ({
    show: vi.fn(async () => ({})),
    hide: vi.fn(async () => undefined),
    blur: vi.fn(async () => undefined),
    getState: vi.fn(async () => ({})),
    debugEmitInput: vi.fn(async () => ({})),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  }),
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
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

vi.mock('./components/terminal/TerminalHeader', () => ({
  TerminalHeader: ({ sessions, activeSession, onSwitchSession }: { sessions: Array<{ id: string }>; activeSession?: { id: string } | null; onSwitchSession: (sessionId: string) => void }) => (
    <div data-testid="terminal-header" data-active-session-id={activeSession?.id || ''}>
      {sessions.map((session) => (
        <button key={session.id} type="button" onClick={() => onSwitchSession(session.id)}>
          switch-{session.id}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('./components/terminal/TabManagerSheet', () => ({
  TabManagerSheet: () => null,
}));

vi.mock('./components/terminal/SessionScheduleSheet', () => ({
  SessionScheduleSheet: () => null,
}));

vi.mock('./components/terminal/TerminalQuickBar', () => ({
  TerminalQuickBar: () => <div data-testid="terminal-quickbar" />,
}));

describe('App first paint regression with real TerminalPage/TerminalView', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalVisibilityState = Object.getOwnPropertyDescriptor(document, 'visibilityState');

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
    ResizeObserverMock.reset();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
    fetchTmuxSessionsMock.mockReset();
    fetchTmuxSessionsMock.mockImplementation(async (target: { bridgeHost?: string; bridgePort?: number }) => {
      if (target?.bridgeHost === '127.0.0.1' && target?.bridgePort === 3333) {
        return ['zterm_mirror_lab', 'zterm_mirror_lab_2'];
      }
      return [];
    });
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return 640;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return 408;
      },
    });
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this.textContent === 'W') {
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 6,
          bottom: 17,
          width: 6,
          height: 17,
          toJSON() {
            return {};
          },
        } as DOMRect;
      }
      if (this.textContent === '你') {
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 14,
          bottom: 17,
          width: 14,
          height: 17,
          toJSON() {
            return {};
          },
        } as DOMRect;
      }
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 640,
        bottom: 408,
        width: 640,
        height: 17,
        toJSON() {
          return {};
        },
      } as DOMRect;
    };
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    globalThis.WebSocket = originalWebSocket;
    globalThis.ResizeObserver = originalResizeObserver;
    if (originalVisibilityState) {
      Object.defineProperty(document, 'visibilityState', originalVisibilityState);
    }
    if (originalClientWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
    }
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    ResizeObserverMock.reset();
  });

  it('opens the exact modular selection directly without clearing running shell tabs or showing the home screen', async () => {
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([{
      sessionId: 'session-1', hostId: 'host-1', connectionName: 'Session 1', bridgeHost: '127.0.0.1',
      bridgePort: 3333, sessionName: 'session-1', createdAt: 1,
    }]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'session-1');
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'connections' }));
    const selected = { kind: 'stream' as const, connectionRef: 'disconnected-mac', targetRef: 'app:42', title: 'Editor' };
    render(<App initialStream={selected} />);
    expect(await screen.findByText(/找不到上次连接的主机/)).toBeTruthy();
    expect(screen.queryByTestId('workspace-home')).toBeNull();
    expect(localStorage.getItem('zterm:workspace-book')).toContain('app:42');
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toContain('session-1');
    const saved = localStorage.getItem('zterm:workspace-book');
    fireEvent.click(screen.getByRole('button', { name: '工作区菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '分区布局' }));
    fireEvent.click(screen.getByRole('button', { name: '退出布局' }));
    expect(screen.queryByText(/找不到上次连接的主机/)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toContain('session-1');
    expect(localStorage.getItem('zterm:workspace-book')).toBe(saved);
    fireEvent.click(screen.getByRole('button', { name: '恢复上次布局' }));
    expect(await screen.findByText(/找不到上次连接的主机/)).toBeTruthy();
    expect(localStorage.getItem('zterm:workspace-book')).toBe(saved);
  });

  it('returns through the picker and editor before Android Back exits the live layout', async () => {
    render(<App initialStream={{ kind: 'stream', connectionRef: 'missing', targetRef: 'app:1' }} />);
    fireEvent.click(await screen.findByRole('button', { name: '重新选择' }));
    expect(screen.getByTestId('connections-page')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回上一级' }));
    expect(screen.queryByTestId('connections-page')).toBeNull();
    expect(screen.getByTestId('workspace-layout-editor')).toBeTruthy();
    const back = () => act(() => { backListeners.forEach(listener => listener()); });
    back();
    expect(screen.queryByTestId('workspace-layout-editor')).toBeNull();
    expect(screen.getByText(/找不到上次连接的主机/)).toBeTruthy();
    back();
    expect(screen.getByText('确认返回主界面？')).toBeTruthy();
    expect(screen.queryByTestId('workspace-home')).toBeNull();
    back();
    expect(screen.queryByText('确认返回主界面？')).toBeNull();
    expect(screen.getByText(/找不到上次连接的主机/)).toBeTruthy();
    back();
    fireEvent.click(screen.getByRole('button', { name: '返回主界面' }));
    expect(screen.getByTestId('workspace-home')).toBeTruthy();
  });

  it('releases an empty layout on WebView Back and leaves its saved layout intact', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '＋ 新建标签' }));
    fireEvent.click(screen.getByRole('button', { name: '多窗口' }));
    fireEvent.click(screen.getByRole('button', { name: '应用' }));
    expect(screen.getAllByRole('button', { name: '添加内容' })).toHaveLength(1);
    const saved = localStorage.getItem('zterm:workspace-book');
    await waitFor(() => expect(history.state?.ztermWorkspaceEditor).toBe(true));
    act(() => history.back());
    expect(await screen.findByText('确认返回主界面？')).toBeTruthy();
    expect(screen.queryByTestId('workspace-home')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '返回主界面' }));
    expect(await screen.findByTestId('workspace-home')).toBeTruthy();
    expect(localStorage.getItem('zterm:workspace-book')).toBe(saved);
    fireEvent.click(screen.getByRole('button', { name: '恢复上次布局' }));
    expect(screen.getAllByRole('button', { name: '添加内容' })).toHaveLength(1);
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

    expect(await screen.findByTestId('terminal-stage-shell')).toBeTruthy();
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).not.toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('session-1');
    expect(localStorage.getItem(STORAGE_KEYS.SAVED_TAB_LISTS)).toBeNull();
  });

  it('routes stale ACTIVE_PAGE focus to the workspace home without reviving a terminal shell', async () => {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal', sessionId: 'session-2' }));

    render(<App />);

    expect(await screen.findByTestId('workspace-home')).toBeTruthy();
    expect(screen.queryByTestId('connections-page')).toBeNull();
    expect(screen.queryByTestId('terminal-stage-shell')).toBeNull();
    expect(screen.queryByTestId('terminal-header')).toBeNull();
    expect(screen.queryByText('switch-session-2')).toBeNull();
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBeNull();
  });
});
