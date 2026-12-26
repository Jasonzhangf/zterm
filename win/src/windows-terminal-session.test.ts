import { buildTerminalMuxReady, buildTerminalMuxServerChannelMessage, buildTerminalMuxServerTargetMessage } from '../../packages/shared/src/connection/testing/mux-frames';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyBufferSyncToSessionBuffer, createSessionBufferState } from '@zterm/shared';
import {
  canRequestWindowsVisibleRange,
  createWindowsSessionControl,
  createWindowsTerminalSession,
  projectWindowsTerminalBuffer,
  type WindowsTerminalSnapshot,
} from './windows-terminal-session';

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static instances: MockWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { reason: string }) => void) | null = null;
  sent: string[] = [];
  closed = false;
  readyState = 0;

  constructor(readonly url: string) {
    MockWebSocket.instances.push(this);
  }

  send(value: string) {
    this.sent.push(value);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ reason: '' });
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  receive(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  static latest() {
    const socket = MockWebSocket.instances[MockWebSocket.instances.length - 1];
    if (!socket) throw new Error('no mock websocket');
    return socket;
  }
}

function expectControlRequest(socket: MockWebSocket, message: unknown): string {
  socket.open();
  expect(socket.sent.map((value) => JSON.parse(value))).toEqual([{
    type: 'mux-hello',
    payload: { version: 1, clientInstanceId: expect.any(String) },
  }]);
  const ready = buildTerminalMuxReady({ daemonHostId: 'host-1' });
  socket.receive(ready);
  socket.receive(ready);
  expect(socket.sent).toHaveLength(2);
  const request = JSON.parse(socket.sent[1]!);
  expect(request).toEqual({
    type: 'mux-target-message',
    payload: { requestId: expect.any(String), message },
  });
  return request.payload.requestId;
}

describe('windows session control owner', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lists, creates, and closes sessions through the daemon control protocol', async () => {
    const control = createWindowsSessionControl();
    const target = { bridgeHost: '127.0.0.1', bridgePort: 3333, authToken: 'token-a' };

    const listPromise = control.refresh(target);
    const listSocket = MockWebSocket.latest();
    expect(listSocket.url).toBe('ws://127.0.0.1:3333/?token=token-a');
    const listRequest = expectControlRequest(listSocket, { type: 'list-sessions' });
    listSocket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['stale'] } }, 'another-request'));
    listSocket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['default', 'alpha'] } }, listRequest));
    await expect(listPromise).resolves.toEqual(['alpha', 'default']);
    expect(control.getSnapshot().sessions).toEqual(['alpha', 'default']);
    expect(listSocket.closed).toBe(true);

    const createPromise = control.create(target, 'logs');
    const createSocket = MockWebSocket.latest();
    const createRequest = expectControlRequest(createSocket, { type: 'tmux-create-session', payload: { sessionName: 'logs' } });
    createSocket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['logs', 'default'] } }, createRequest));
    await expect(createPromise).resolves.toEqual(['default', 'logs']);

    const closePromise = control.close(target, 'logs');
    const closeSocket = MockWebSocket.latest();
    const closeRequest = expectControlRequest(closeSocket, { type: 'tmux-kill-session', payload: { sessionName: 'logs' } });
    closeSocket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['default'] } }, closeRequest));
    await expect(closePromise).resolves.toEqual(['default']);
  });

  it('surfaces daemon control errors explicitly', async () => {
    const control = createWindowsSessionControl();
    const promise = control.refresh({ bridgeHost: '127.0.0.1', bridgePort: 3333 });
    const socket = MockWebSocket.latest();
    const requestId = expectControlRequest(socket, { type: 'list-sessions' });
    socket.receive(buildTerminalMuxServerTargetMessage({ type: 'error', payload: { message: 'cannot list sessions' } }, requestId));

    await expect(promise).rejects.toThrow('cannot list sessions');
    expect(control.getSnapshot()).toMatchObject({ status: 'error', error: 'cannot list sessions' });
    expect(socket.closed).toBe(true);
  });

  it('rejects when the transport closes before the catalog reply', async () => {
    const control = createWindowsSessionControl();
    const promise = control.refresh({ bridgeHost: '127.0.0.1', bridgePort: 3333 });
    const socket = MockWebSocket.latest();
    expectControlRequest(socket, { type: 'list-sessions' });
    socket.onclose?.({ reason: 'Unauthorized' });
    await expect(promise).rejects.toThrow('Unauthorized');
  });

  it('closes an unanswered mux control socket at the deadline', async () => {
    vi.useFakeTimers();
    try {
      const control = createWindowsSessionControl();
      const promise = control.refresh({ bridgeHost: '127.0.0.1', bridgePort: 3333 });
      const socket = MockWebSocket.latest();
      const requestId = expectControlRequest(socket, { type: 'list-sessions' });
      const rejected = expect(promise).rejects.toThrow('Timed out waiting for list-sessions');
      await vi.advanceTimersByTimeAsync(10_000);
      await rejected;
      expect(socket.closed).toBe(true);
      socket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['late'] } }, requestId));
      expect(control.getSnapshot()).toMatchObject({ status: 'error', sessions: [] });
      expect(socket.sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles and closes on a WebSocket error after negotiation', async () => {
    const control = createWindowsSessionControl();
    const promise = control.refresh({ bridgeHost: '127.0.0.1', bridgePort: 3333 });
    const socket = MockWebSocket.latest();
    const requestId = expectControlRequest(socket, { type: 'list-sessions' });
    socket.onerror?.();
    await expect(promise).rejects.toThrow('WebSocket error while managing tmux sessions');
    expect(socket.closed).toBe(true);
    socket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['late'] } }, requestId));
    expect(control.getSnapshot()).toMatchObject({ status: 'error', sessions: [] });
    expect(socket.sent).toHaveLength(2);
  });
});

describe('windows terminal session shared buffer binding', () => {
  function openCatalogChannel(socket: MockWebSocket): string {
    const requestId = expectControlRequest(socket, { type: 'list-sessions' });
    const catalog = {
      type: 'sessions' as const,
      payload: {
        sessions: ['default'],
        sessionCatalog: [{ name: 'default', backend: 'herdr' as const, stableId: 'opaque-default-pane' }],
      },
    };
    socket.receive(buildTerminalMuxServerTargetMessage(catalog, 'another-request'));
    expect(socket.sent).toHaveLength(2);
    socket.receive(buildTerminalMuxServerTargetMessage(catalog, requestId));
    const open = JSON.parse(socket.sent[2]!);
    expect(open).toMatchObject({
      type: 'mux-channel-open',
      payload: {
        channelId: expect.any(String), sessionName: 'default', bodySubscribed: true,
        backend: 'herdr', existingOnly: true, expectedSessionIdentity: 'opaque-default-pane',
      },
    });
    return open.payload.channelId;
  }

  function connectMux(socket: MockWebSocket): string {
    const channelId = openCatalogChannel(socket);
    socket.receive({ type: 'mux-channel-opened', payload: { channelId, sessionName: 'default', stableId: 'opaque-default-pane' } });
    socket.receive(buildTerminalMuxServerChannelMessage(channelId, {
      type: 'connected',
      payload: { sessionId: 'session-1' },
    }));
    return channelId;
  }

  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('crypto', { randomUUID: () => 'open-request-id' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('projects shared sparse-buffer truth without copying renderer semantics', () => {
    const initial = createSessionBufferState({ lines: [], cols: 80, rows: 24, cacheLines: 3000 });
    const next = applyBufferSyncToSessionBuffer(initial, {
      revision: 1,
      startIndex: 0,
      endIndex: 1,
      availableStartIndex: 0,
      availableEndIndex: 1,
      cols: 80,
      rows: 24,
      cursorKeysApp: false,
      lines: [{ i: 0, t: 'WINDOWS_SHARED_BUFFER_OK' }],
    }, 3000);

    const projection = projectWindowsTerminalBuffer(next);
    expect(projection.revision).toBe(1);
    expect(String.fromCodePoint(...projection.lines[0]!.filter((cell) => cell.width !== 0).map((cell) => cell.char))).toContain('WINDOWS_SHARED_BUFFER_OK');
    expect(projection.startIndex).toBe(0);
    expect(projection.endIndex).toBe(1);
  });

  it('accepts the connected frame from the generation it just opened', () => {
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: '127.0.0.1', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      const channelId = connectMux(socket);
      expect(session.getSnapshot()).toMatchObject({ status: 'connected', sessionId: 'session-1', error: '' });
      expect(socket.sent.map(raw => JSON.parse(raw))).toContainEqual({
        type: 'mux-channel-message',
        payload: { channelId, message: { type: 'buffer-head-request' } },
      });
    } finally {
      session.dispose();
    }
  });

  it('uses existing-only attachment when an older catalog lists names only', () => {
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'legacy.example', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      const requestId = expectControlRequest(socket, { type: 'list-sessions' });
      socket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['default'] } }, requestId));
      expect(JSON.parse(socket.sent[2]!)).toMatchObject({
        type: 'mux-channel-open', payload: { sessionName: 'default', existingOnly: true },
      });
      expect(JSON.parse(socket.sent[2]!).payload.expectedSessionIdentity).toBeUndefined();
    } finally {
      session.dispose();
    }
  });

  it('rejects a typed catalog entry without its stable identity', () => {
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'daemon.example', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      const requestId = expectControlRequest(socket, { type: 'list-sessions' });
      socket.receive(buildTerminalMuxServerTargetMessage({
        type: 'sessions',
        payload: { sessions: ['default'], sessionCatalog: [{ name: 'default', backend: 'tmux' }] },
      }, requestId));
      expect(socket.sent).toHaveLength(2);
      expect(socket.closed).toBe(true);
      expect(session.getSnapshot().error).toContain('Incomplete session identity');
    } finally {
      session.dispose();
    }
  });

  it.each([undefined, 'replacement-pane'])('rejects an opened channel with a missing or changed identity (%s)', (stableId) => {
    vi.useFakeTimers();
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'daemon.example', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      const channelId = openCatalogChannel(socket);
      socket.receive({ type: 'mux-channel-opened', payload: { channelId, sessionName: 'default', stableId } });
      socket.receive(buildTerminalMuxServerChannelMessage(channelId, {
        type: 'connected', payload: { sessionId: 'replacement-session' },
      }));
      expect(session.sendInput('echo wrong')).toBe(false);
      expect(session.getSnapshot()).toMatchObject({
        status: 'error', error: 'The daemon did not confirm the original session: default',
      });
      expect(socket.closed).toBe(true);
      vi.advanceTimersByTime(20_000);
      expect(MockWebSocket.latest()).toBe(socket);
    } finally {
      session.dispose();
      vi.useRealTimers();
    }
  });

  it('rejects an ambiguous name before opening a terminal channel', () => {
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'daemon.example', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      const requestId = expectControlRequest(socket, { type: 'list-sessions' });
      socket.receive(buildTerminalMuxServerTargetMessage({
        type: 'sessions',
        payload: {
          sessions: ['default'],
          sessionCatalog: [
            { name: 'default', backend: 'herdr', stableId: 'pane-a' },
            { name: 'default', backend: 'tmux', stableId: 'pane-b' },
          ],
        },
      }, requestId));
      expect(socket.sent).toHaveLength(2);
      expect(socket.closed).toBe(true);
      expect(session.getSnapshot()).toMatchObject({ status: 'error', error: 'Ambiguous session: default' });
    } finally {
      session.dispose();
    }
  });

  it('expires catalog resolution without opening a channel from a late reply', () => {
    vi.useFakeTimers();
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'daemon.example', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      const requestId = expectControlRequest(socket, { type: 'list-sessions' });
      vi.advanceTimersByTime(10_000);
      expect(socket.closed).toBe(true);
      socket.receive(buildTerminalMuxServerTargetMessage({ type: 'sessions', payload: { sessions: ['default'] } }, requestId));
      expect(socket.sent).toHaveLength(2);
      expect(session.getSnapshot()).toMatchObject({
        status: 'error', error: 'Timed out waiting for the daemon session catalog',
      });
    } finally {
      session.dispose();
      vi.useRealTimers();
    }
  });

  it('recovers a transport error while catalog resolution is pending', () => {
    vi.useFakeTimers();
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'daemon.example', bridgePort: 3333, sessionName: 'default' });
      const first = MockWebSocket.latest();
      expectControlRequest(first, { type: 'list-sessions' });
      first.onerror?.();
      expect(first.closed).toBe(true);
      vi.advanceTimersByTime(1_000);
      const second = MockWebSocket.latest();
      expect(second).not.toBe(first);
      connectMux(second);
      expect(session.getSnapshot().status).toBe('connected');
    } finally {
      session.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps the original identity on reconnect and stops if the daemon rejects it', () => {
    vi.useFakeTimers();
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: 'daemon.example', bridgePort: 3333, sessionName: 'default' });
      const first = MockWebSocket.latest();
      connectMux(first);
      first.close();
      vi.advanceTimersByTime(1_000);
      const second = MockWebSocket.latest();
      expect(second).not.toBe(first);
      second.open();
      second.receive(buildTerminalMuxReady({ daemonHostId: 'host-1' }));
      const open = JSON.parse(second.sent[1]!);
      expect(open).toMatchObject({
        type: 'mux-channel-open',
        payload: { backend: 'herdr', expectedSessionIdentity: 'opaque-default-pane', existingOnly: true },
      });
      second.receive({
        type: 'mux-channel-closed',
        payload: { channelId: open.payload.channelId, reason: 'Original pane was replaced', code: 'session_identity_mismatch' },
      });
      expect(second.closed).toBe(true);
      expect(session.getSnapshot()).toMatchObject({ status: 'error', error: 'Original pane was replaced' });
      vi.advanceTimersByTime(20_000);
      expect(MockWebSocket.latest()).toBe(second);
    } finally {
      session.dispose();
      vi.useRealTimers();
    }
  });

  it('sends terminal input through the negotiated mux channel', () => {
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: '127.0.0.1', bridgePort: 3333, sessionName: 'default' });
      const socket = MockWebSocket.latest();
      expect(session.sendInput('ls\n')).toBe(false);
      const channelId = connectMux(socket);
      socket.sent = [];

      expect(session.sendInput('ls\n')).toBe(true);
      expect(socket.sent).toEqual([JSON.stringify({
        type: 'mux-channel-message',
        payload: { channelId, message: { type: 'input', payload: 'ls\n' } },
      })]);
    } finally {
      session.dispose();
    }
  });
});

describe('windows terminal visible range request gate', () => {
  it('waits for the first mirror buffer before requesting a visible range', () => {
    const emptyBuffer = createSessionBufferState({ lines: [], cols: 80, rows: 24, cacheLines: 3000 });
    const connecting: WindowsTerminalSnapshot = { status: 'connecting', error: '', sessionId: '', buffer: emptyBuffer };
    const connectedBeforeMirror: WindowsTerminalSnapshot = { status: 'connected', error: '', sessionId: 's1', buffer: emptyBuffer };
    const connectedAfterMirror: WindowsTerminalSnapshot = {
      status: 'connected',
      error: '',
      sessionId: 's1',
      buffer: {
        ...emptyBuffer,
        revision: 1,
        lines: [{
          i: 0,
          cells: [],
          width: 0,
          scrollable: false,
          erasable: false,
          continuation: false,
        }],
      },
    };

    expect(canRequestWindowsVisibleRange(connecting)).toBe(false);
    expect(canRequestWindowsVisibleRange(connectedBeforeMirror)).toBe(false);
    expect(canRequestWindowsVisibleRange(connectedAfterMirror)).toBe(true);
  });
});

describe('windows terminal session recovery & fast liveness probes', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('crypto', { randomUUID: () => 'open-request-id' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function openAndConnect(socket: MockWebSocket): string {
    socket.open();
    const ready = buildTerminalMuxReady({ daemonHostId: 'host-1' });
    socket.receive(ready);
    const catalogReq = JSON.parse(socket.sent[1]!);
    socket.receive(buildTerminalMuxServerTargetMessage({
      type: 'sessions',
      payload: {
        sessions: ['default'],
        sessionCatalog: [{ name: 'default', backend: 'herdr', stableId: 'pane-1' }],
      },
    }, catalogReq.payload.requestId));
    const open = JSON.parse(socket.sent[2]!);
    const channelId = open.payload.channelId as string;
    socket.receive({ type: 'mux-channel-opened', payload: { channelId, sessionName: 'default', stableId: 'pane-1' } });
    socket.receive(buildTerminalMuxServerChannelMessage(channelId, {
      type: 'connected',
      payload: { sessionId: 'session-1' },
    }));
    return channelId;
  }

  it('closes zombie socket and reconnects when heartbeat pong times out at 14s', () => {
    vi.useFakeTimers();
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000;
    nowSpy.mockImplementation(() => now);
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: '127.0.0.1', bridgePort: 3333, sessionName: 'default' });
      const first = MockWebSocket.latest();
      const channelId = openAndConnect(first);

      // Server pong at +7s keeps the connection alive.
      now += 7_000;
      first.receive(buildTerminalMuxServerChannelMessage(channelId, { type: 'pong' }));
      vi.advanceTimersByTime(8_000);
      expect(first.closed).toBe(false);

      // Silence past 14s closes the zombie socket and immediately reconnects.
      now += 14_001;
      vi.advanceTimersByTime(8_000);
      expect(first.closed).toBe(true);
      expect(MockWebSocket.instances).toHaveLength(2);
    } finally {
      session.dispose();
      nowSpy.mockRestore();
    }
  });

  it('retries persistently after initial connect at capped 10s backoff until manual disconnect', () => {
    vi.useFakeTimers();
    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: '127.0.0.1', bridgePort: 3333, sessionName: 'default' });
      let socket = MockWebSocket.latest();
      openAndConnect(socket);

      // Retry well past legacy 5-attempt cap; backoff caps at 10_000ms.
      for (let i = 0; i < 8; i += 1) {
        const before = MockWebSocket.instances.length;
        socket.close();
        vi.advanceTimersByTime(10_000);
        expect(MockWebSocket.instances).toHaveLength(before + 1);
        socket = MockWebSocket.latest();
      }

      const beforeDisconnect = MockWebSocket.instances.length;
      session.disconnect();
      vi.advanceTimersByTime(60_000);
      expect(MockWebSocket.instances).toHaveLength(beforeDisconnect);
      expect(session.getSnapshot().status).toBe('idle');
    } finally {
      session.dispose();
    }
  });

  it('wakes backoff on online, runs 1200ms visibilitychange probe, and cleans up listeners on dispose', () => {
    vi.useFakeTimers();
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 10_000;
    nowSpy.mockImplementation(() => now);
    const windowTarget = new EventTarget();
    const docTarget = new EventTarget();
    const removeWindowSpy = vi.spyOn(windowTarget, 'removeEventListener');
    const removeDocSpy = vi.spyOn(docTarget, 'removeEventListener');
    Object.defineProperty(docTarget, 'visibilityState', { configurable: true, get: () => 'visible' });
    vi.stubGlobal('window', windowTarget);
    vi.stubGlobal('document', docTarget);

    const session = createWindowsTerminalSession();
    try {
      session.connect({ bridgeHost: '127.0.0.1', bridgePort: 3333, sessionName: 'default' });
      const first = MockWebSocket.latest();
      const channelId = openAndConnect(first);

      // Case 1: visibilitychange after >=2s silence sends mux-ping; mux-pong cancels zombie reconnect.
      first.sent = [];
      now += 2_500;
      docTarget.dispatchEvent(new Event('visibilitychange'));
      expect(first.sent.some((raw) => raw.includes('"type":"mux-ping"'))).toBe(true);
      now += 200;
      first.receive({ type: 'mux-pong', payload: { sentAt: now - 200, receivedAt: now } });
      vi.advanceTimersByTime(1_200);
      expect(first.closed).toBe(false);
      expect(MockWebSocket.instances).toHaveLength(1);

      // Case 2: online after >=2s silence with no pong reconnects at 1200ms.
      first.sent = [];
      now += 2_500;
      windowTarget.dispatchEvent(new Event('online'));
      expect(first.sent.some((raw) => raw.includes('"type":"mux-ping"'))).toBe(true);
      vi.advanceTimersByTime(1_199);
      expect(first.closed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(first.closed).toBe(true);
      expect(MockWebSocket.instances).toHaveLength(2);

      // Case 3: online wakes backoff immediately.
      const second = MockWebSocket.latest();
      second.close();
      expect(MockWebSocket.instances).toHaveLength(2);
      windowTarget.dispatchEvent(new Event('online'));
      expect(MockWebSocket.instances).toHaveLength(3);

      session.dispose();
      expect(removeWindowSpy).toHaveBeenCalledWith('online', expect.any(Function));
      expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
      windowTarget.dispatchEvent(new Event('online'));
      expect(MockWebSocket.instances).toHaveLength(3);
    } finally {
      session.dispose();
      nowSpy.mockRestore();
    }
  });
});
