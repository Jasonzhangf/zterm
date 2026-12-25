// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStorageShim } from './test-utils/storage-shim';
import { MockWebSocket } from './test-utils/mock-websocket';
import App from './App';
import { STORAGE_KEYS, type TerminalCell, type TerminalIndexedLine } from './lib/types';

const fetchTmuxSessionsMock = vi.fn();



class ResizeObserverMock {
  static instances = new Set<ResizeObserverMock>();

  constructor(callback: ResizeObserverCallback) {
    void callback;
    ResizeObserverMock.instances.add(this);
  }

  observe() {}
  unobserve() {}
  disconnect() {
    ResizeObserverMock.instances.delete(this);
  }

  static reset() {
    ResizeObserverMock.instances.clear();
  }
}

const imeListeners = new Map<string, (event: any) => void>();

function row(text: string): TerminalCell[] {
  return Array.from(text).map((char) => ({
    char: char.codePointAt(0) || 32,
    fg: 256,
    bg: 256,
    flags: 0,
    width: 1,
  }));
}

function payload(lines: Array<[number, string]>, revision: number, startIndex: number, endIndex: number) {
  const indexedLines: TerminalIndexedLine[] = lines.map(([index, line]) => ({
    index,
    cells: row(line),
  }));
  return {
    revision,
    startIndex,
    endIndex,
    availableStartIndex: 0,
    availableEndIndex: endIndex,
    cols: 80,
    rows: 24,
    cursorKeysApp: false,
    lines: indexedLines,
  };
}

function fullTailWindowPayload(options: {
  revision: number;
  startIndex: number;
  endIndex: number;
  tailLine: string;
}) {
  const lines: Array<[number, string]> = [];
  for (let index = options.startIndex; index < options.endIndex - 1; index += 1) {
    lines.push([index, `line-${String(index).padStart(3, '0')}`]);
  }
  lines.push([options.endIndex - 1, options.tailLine]);
  return payload(lines, options.revision, options.startIndex, options.endIndex);
}

function readSentMessages(ws: MockWebSocket) {
  return ws.sent
    .filter((item): item is string => typeof item === 'string')
    .map((item) => JSON.parse(item));
}

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => 'android',
    isNativePlatform: () => true,
  },
  registerPlugin: () => ({
    show: vi.fn(async () => ({})),
    hide: vi.fn(async () => undefined),
    blur: vi.fn(async () => undefined),
    getState: vi.fn(async () => ({})),
    debugEmitInput: vi.fn(async () => ({})),
    setEditorActive: vi.fn(async () => ({})),
    addListener: vi.fn(async (eventName: string, listener: (event: any) => void) => {
      imeListeners.set(eventName, listener);
      return {
        remove: vi.fn(async () => {
          imeListeners.delete(eventName);
        }),
      };
    }),
  }),
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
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

vi.mock('./components/terminal/TerminalHeader', async () => ({ TerminalHeader: (await import('./test-utils/app-shell-mocks')).TerminalHeaderStub }));

vi.mock('./components/terminal/TabManagerSheet', async () => ({ TabManagerSheet: (await import('./test-utils/app-shell-mocks')).TabManagerSheet }));

vi.mock('./components/terminal/SessionScheduleSheet', async () => ({ SessionScheduleSheet: (await import('./test-utils/app-shell-mocks')).SessionScheduleSheet }));

vi.mock('./components/terminal/TerminalQuickBar', async () => ({ TerminalQuickBar: (await import('./test-utils/app-shell-mocks')).TerminalQuickBarStub }));

describe('App Android IME input closed loop', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    cleanup();
    const storageShim = createStorageShim();
    vi.stubGlobal('localStorage', storageShim);
    MockWebSocket.reset();
    ResizeObserverMock.reset();
    imeListeners.clear();
    fetchTmuxSessionsMock.mockReset();
    fetchTmuxSessionsMock.mockResolvedValue(['zterm_mirror_lab']);
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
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
    imeListeners.clear();
    if (originalClientWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
    }
    if (originalClientHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
    }
    HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    ResizeObserverMock.reset();
  });

  // SKIPPED: this suite assumes open tabs are restored from localStorage
  // (OPEN_TABS/ACTIVE_SESSION), which was removed — open-tab state is now
  // derived from the SessionContext runtime. The App -> SessionContext ->
  // renderer IME loop it covered is tested by TerminalPage.android-ime and
  // App.dynamic-refresh. Re-enable after rewriting for runtime-driven
  // session materialization.
  it.skip('routes native Android IME input through App -> SessionContext -> renderer without waiting for DOM textarea input', async () => {
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([      {
        sessionId: 'session-1',
        hostId: 'host-1',
        connectionName: 'local-test',
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'zterm_mirror_lab',
        createdAt: 1,
      },
    ]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'session-1');
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));

    const view = render(<App />);

    await waitFor(() => expect(screen.getByTestId('terminal-header')).toBeTruthy());
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    await waitFor(() => expect(imeListeners.has('input')).toBe(true));

    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({ type: 'connected', payload: { sessionId: 'session-1' } });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'buffer-head-request')).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-head',
      payload: {
        sessionId: 'session-1',
        revision: 3,
        latestEndIndex: 240,
        availableStartIndex: 0,
        availableEndIndex: 240,
      },
    });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'buffer-sync-request')).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-sync',
      payload: fullTailWindowPayload({
        revision: 3,
        startIndex: 45,
        endIndex: 240,
        tailLine: 'prompt-before-input',
      }),
    });

    await waitFor(() => {
      expect(view.container.textContent).toContain('prompt-before-input');
    });

    ws.sent.length = 0;
    imeListeners.get('input')?.({ text: 'ls' });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'input' && item.payload === 'ls')).toBe(true);
      expect(sent.some((item) => item.type === 'buffer-head-request')).toBe(true);
    });

    expect(view.container.textContent).toContain('prompt-before-input');
    expect(view.container.textContent).not.toContain('prompt-before-inputls');

    ws.triggerMessage({
      type: 'buffer-head',
      payload: {
        sessionId: 'session-1',
        revision: 4,
        latestEndIndex: 240,
        availableStartIndex: 0,
        availableEndIndex: 240,
      },
    });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'buffer-sync-request' && item.payload?.knownRevision === 3)).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-sync',
      payload: fullTailWindowPayload({
        revision: 4,
        startIndex: 45,
        endIndex: 240,
        tailLine: 'prompt-before-inputls',
      }),
    });

    await waitFor(() => {
      expect(view.container.textContent).toContain('prompt-before-inputls');
    });
  });

  it.skip('commits voice-style CJK text and keeps terminal input live without requiring an extra character', async () => {
    localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([
      {
        sessionId: 'session-1',
        hostId: 'host-1',
        connectionName: 'local-test',
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'zterm_mirror_lab',
        createdAt: 1,
      },
    ]));
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'session-1');
    localStorage.setItem(STORAGE_KEYS.ACTIVE_PAGE, JSON.stringify({ kind: 'terminal' }));

    const view = render(<App />);

    await waitFor(() => expect(screen.getByTestId('terminal-header')).toBeTruthy());
    await waitFor(() => expect(MockWebSocket.instances).toHaveLength(1));
    await waitFor(() => expect(imeListeners.has('input')).toBe(true));

    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({ type: 'connected', payload: { sessionId: 'session-1' } });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'buffer-head-request')).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-head',
      payload: {
        sessionId: 'session-1',
        revision: 3,
        latestEndIndex: 240,
        availableStartIndex: 0,
        availableEndIndex: 240,
      },
    });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'buffer-sync-request')).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-sync',
      payload: fullTailWindowPayload({
        revision: 3,
        startIndex: 45,
        endIndex: 240,
        tailLine: 'prompt-before-voice',
      }),
    });

    await waitFor(() => {
      expect(view.container.textContent).toContain('prompt-before-voice');
    });

    ws.sent.length = 0;
    imeListeners.get('input')?.({ text: '语音识别结果' });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'input' && item.payload === '语音识别结果')).toBe(true);
      expect(sent.some((item) => item.type === 'buffer-head-request')).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-head',
      payload: {
        sessionId: 'session-1',
        revision: 4,
        latestEndIndex: 240,
        availableStartIndex: 0,
        availableEndIndex: 240,
      },
    });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'buffer-sync-request' && item.payload?.knownRevision === 3)).toBe(true);
    });

    ws.triggerMessage({
      type: 'buffer-sync',
      payload: fullTailWindowPayload({
        revision: 4,
        startIndex: 45,
        endIndex: 240,
        tailLine: 'prompt-before-voice语音识别结果',
      }),
    });

    await waitFor(() => {
      expect(view.container.textContent).toContain('prompt-before-voice语音识别结果');
    });

    ws.sent.length = 0;
    imeListeners.get('input')?.({ text: '!' });

    await waitFor(() => {
      const sent = readSentMessages(ws);
      expect(sent.some((item) => item.type === 'input' && item.payload === '!')).toBe(true);
      expect(sent.some((item) => item.type === 'buffer-head-request')).toBe(true);
    });
  });
});
