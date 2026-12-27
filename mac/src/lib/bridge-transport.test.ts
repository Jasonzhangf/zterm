// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBridgeTransportController } from './bridge-transport';
import type { BridgeServerMessage, EditableHost } from '@zterm/shared';

const CLIENT_PING_INTERVAL_MS = 8000;
const CLIENT_PONG_TIMEOUT_MS = 14000;

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(_code?: number, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ reason } as CloseEvent);
  }

  triggerOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  triggerMessage(message: BridgeServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  static reset() {
    MockWebSocket.instances = [];
  }
}

function makeHost(overrides: Partial<EditableHost> = {}): EditableHost {
  return {
    name: 'local-daemon',
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName: 'zterm_mirror_lab',
    authToken: '',
    authType: 'password',
    password: '',
    privateKey: '',
    autoCommand: '',
    ...overrides,
  };
}

function readSent(ws: MockWebSocket) {
  return ws.sent.map((item) => JSON.parse(item));
}

describe('Mac bridge transport connection', () => {
  const originalWebSocket = globalThis.WebSocket;
  const controllers: ReturnType<typeof createBridgeTransportController>[] = [];
  const makeController = () => {
    const c = createBridgeTransportController();
    controllers.push(c);
    return c;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.reset();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    while (controllers.length > 0) {
      controllers.pop()!.dispose();
    }
    vi.useRealTimers();
    vi.unstubAllGlobals();
    globalThis.WebSocket = originalWebSocket;
    MockWebSocket.reset();
  });

  it('opens daemon websocket, completes ticket handshake, and sends client requests on the live socket', () => {
    const controller = makeController();
    const serverMessages: BridgeServerMessage[] = [];

    controller.connect(makeHost(), {
      onServerMessage: (message) => serverMessages.push(message),
    });

    expect(controller.getState()).toMatchObject({
      status: 'connecting',
      connectedSessionId: '',
      activeTarget: {
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'zterm_mirror_lab',
      },
    });
    expect(MockWebSocket.instances).toHaveLength(1);

    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();

    const muxHello = readSent(ws).at(-1);
    expect(muxHello).toMatchObject({
      type: 'mux-hello',
      payload: {
        version: 1,
      },
    });

    ws.triggerMessage({
      type: 'mux-ready',
      payload: {
        version: 1,
        daemonHostId: 'mac-studio',
      },
    } as unknown as BridgeServerMessage);

    expect(readSent(ws).at(-1)).toMatchObject({
      type: 'mux-channel-open',
      payload: {
        sessionName: 'zterm_mirror_lab',
        cols: 80,
        rows: 24,
      },
    });

    ws.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-1' },
    } as BridgeServerMessage);

    expect(controller.getState()).toMatchObject({
      status: 'connected',
      connectedSessionId: 'daemon-session-1',
      error: '',
    });
    expect(readSent(ws).at(-1)).toMatchObject({
      type: 'mux-channel-message',
      payload: {
        message: {
          type: 'schedule-list',
          payload: { sessionName: 'zterm_mirror_lab' },
        },
      },
    });

    controller.requestBufferHead();
    controller.requestBufferSync({
      knownRevision: 1,
      localStartIndex: 10,
      localEndIndex: 20,
      requestStartIndex: 10,
      requestEndIndex: 20,
    });
    controller.sendInput('printf client-ok\\r');

    const sent = readSent(ws);
    expect(sent.some((message) => message.type === 'mux-channel-message'
      && message.payload?.message?.type === 'buffer-head-request')).toBe(true);
    expect(sent.some((message) => message.type === 'mux-channel-message'
      && message.payload?.message?.type === 'buffer-sync-request'
      && message.payload?.message?.payload?.requestStartIndex === 10
      && message.payload?.message?.payload?.requestEndIndex === 20)).toBe(true);
    expect(sent.some((message) => message.type === 'mux-channel-message'
      && message.payload?.message?.type === 'input'
      && message.payload?.message?.payload === 'printf client-ok\\r')).toBe(true);
    expect(serverMessages.map((message) => message.type)).toContain('connected');
  });

  it('does not report stale websocket messages after reconnect replaces the active socket', () => {
    const controller = makeController();
    controller.connect(makeHost({ name: 'first' }));
    const firstWs = MockWebSocket.instances[0]!;

    controller.connect(makeHost({ name: 'second' }));
    const secondWs = MockWebSocket.instances[1]!;
    expect(firstWs.readyState).toBe(MockWebSocket.CLOSED);

    firstWs.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'stale-session' },
    } as BridgeServerMessage);
    expect(controller.getState()).toMatchObject({
      status: 'connecting',
      connectedSessionId: '',
      activeTarget: { name: 'second' },
    });

    secondWs.triggerOpen();
    const sessionOpen = readSent(secondWs).at(-1);
    secondWs.triggerMessage({
      type: 'session-ticket',
      payload: {
        openRequestId: sessionOpen.payload.openRequestId,
        sessionTransportToken: 'ticket-2',
        sessionName: 'zterm_mirror_lab',
      },
    } as BridgeServerMessage);
    secondWs.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'fresh-session' },
    } as BridgeServerMessage);

    expect(controller.getState()).toMatchObject({
      status: 'connected',
      connectedSessionId: 'fresh-session',
      activeTarget: { name: 'second' },
    });
  });

  it('projects an unexpected live websocket close as explicit error for reconnect recovery', () => {
    const controller = makeController();
    controller.connect(makeHost());
    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    const sessionOpen = readSent(ws).at(-1);
    ws.triggerMessage({
      type: 'session-ticket',
      payload: {
        openRequestId: sessionOpen.payload.openRequestId,
        sessionTransportToken: 'ticket-1',
        sessionName: 'zterm_mirror_lab',
      },
    } as BridgeServerMessage);
    ws.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-1' },
    } as BridgeServerMessage);

    ws.close(1006, 'daemon transport closed');

    expect(controller.getState()).toMatchObject({
      status: 'error',
      connectedSessionId: 'daemon-session-1',
      error: 'daemon transport closed',
    });
    expect(controller.getScheduleState()).toMatchObject({
      loading: false,
      error: 'daemon transport closed',
    });
  });

  it('closes a stale open websocket and schedules reconnect when heartbeat pong times out', () => {
    const controller = makeController();
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000;
    nowSpy.mockImplementation(() => now);
    try {
      controller.connect(makeHost());
      const ws = MockWebSocket.instances[0]!;
      ws.triggerOpen();
      ws.triggerMessage({
        type: 'mux-ready',
        payload: { version: 1, daemonHostId: 'mac-studio' },
      } as unknown as BridgeServerMessage);
      ws.triggerMessage({
        type: 'connected',
        payload: { sessionId: 'daemon-session-1' },
      } as BridgeServerMessage);

      ws.sent.length = 0;
      now += CLIENT_PONG_TIMEOUT_MS + 1;
      vi.advanceTimersByTime(CLIENT_PING_INTERVAL_MS);

      expect(ws.readyState).toBe(MockWebSocket.CLOSED);
      expect(controller.getState()).toMatchObject({
        status: 'error',
        connectedSessionId: 'daemon-session-1',
        error: 'Bridge heartbeat timed out',
      });

      vi.advanceTimersByTime(300);
      expect(MockWebSocket.instances).toHaveLength(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('closes stale socket and auto-reconnects on recoverable mux-channel-closed error', () => {
    const controller = makeController();
    controller.connect(makeHost());
    const firstWs = MockWebSocket.instances[0]!;
    firstWs.triggerOpen();
    firstWs.triggerMessage({
      type: 'mux-ready',
      payload: { version: 1, daemonHostId: 'mac-studio' },
    } as unknown as BridgeServerMessage);
    firstWs.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-1' },
    } as BridgeServerMessage);

    firstWs.triggerMessage({
      type: 'mux-channel-closed',
      payload: { channelId: 'ch-1', reason: 'channel died', code: 'channel_closed' },
    } as unknown as BridgeServerMessage);

    expect(firstWs.readyState).toBe(MockWebSocket.CLOSED);
    expect(controller.getState().status).toBe('error');

    vi.advanceTimersByTime(300);
    expect(MockWebSocket.instances).toHaveLength(2);
    const secondWs = MockWebSocket.instances[1]!;
    secondWs.triggerOpen();
    secondWs.triggerMessage({
      type: 'mux-ready',
      payload: { version: 1, daemonHostId: 'mac-studio' },
    } as unknown as BridgeServerMessage);
    secondWs.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-2' },
    } as BridgeServerMessage);

    expect(controller.getState()).toMatchObject({
      status: 'connected',
      connectedSessionId: 'daemon-session-2',
      error: '',
    });
    controller.sendInput('ok\r');
    expect(readSent(secondWs).some((m) => m.type === 'mux-channel-message' && m.payload?.message?.type === 'input')).toBe(true);
  });

  it('does not auto-reconnect on unauthorized or tmux_session_unavailable errors', () => {
    for (const [code, reason] of [
      ['unauthorized', 'Unauthorized'],
      ['tmux_session_unavailable', 'Session missing'],
    ] as const) {
      MockWebSocket.reset();
      const controller = makeController();
      controller.connect(makeHost());
      const ws = MockWebSocket.instances[0]!;
      ws.triggerOpen();
      ws.triggerMessage({
        type: 'mux-ready',
        payload: { version: 1, daemonHostId: 'mac-studio' },
      } as unknown as BridgeServerMessage);
      ws.triggerMessage({
        type: 'connected',
        payload: { sessionId: 'daemon-session-1' },
      } as BridgeServerMessage);

      ws.triggerMessage({
        type: 'mux-error',
        payload: { code, message: reason },
      } as unknown as BridgeServerMessage);

      expect(controller.getState().status).toBe('error');
      vi.advanceTimersByTime(60_000);
      controller.sendInput('try\r');
      expect(MockWebSocket.instances).toHaveLength(1);
    }
  });

  it('does not poison transport status on business errors like paste_image_failed', () => {
    const controller = makeController();
    controller.connect(makeHost());
    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({
      type: 'mux-ready',
      payload: { version: 1, daemonHostId: 'mac-studio' },
    } as unknown as BridgeServerMessage);
    ws.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-1' },
    } as BridgeServerMessage);

    ws.triggerMessage({
      type: 'error',
      payload: { code: 'paste_image_failed', message: 'no image' },
    } as unknown as BridgeServerMessage);

    expect(ws.readyState).toBe(MockWebSocket.OPEN);
    expect(controller.getState()).toMatchObject({
      status: 'connected',
      connectedSessionId: 'daemon-session-1',
      error: '',
    });
  });

  it('keeps retrying persistently after initial connect at capped 10s backoff until manual disconnect', () => {
    const controller = makeController();
    controller.connect(makeHost());
    let ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    ws.triggerMessage({
      type: 'mux-ready',
      payload: { version: 1, daemonHostId: 'mac-studio' },
    } as unknown as BridgeServerMessage);
    ws.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-1' },
    } as BridgeServerMessage);

    // Retry past legacy 6-attempt cap; backoff caps at 10_000ms.
    for (let i = 0; i < 10; i += 1) {
      const beforeCount = MockWebSocket.instances.length;
      ws.close(1006, 'lost');
      vi.advanceTimersByTime(10_000);
      expect(MockWebSocket.instances.length).toBe(beforeCount + 1);
      ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
    }

    // Manual disconnect halts persistent retries.
    const countBeforeDisconnect = MockWebSocket.instances.length;
    controller.disconnect();
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(countBeforeDisconnect);
    expect(controller.getState().status).toBe('idle');
    controller.dispose();
  });

  it('triggers immediate reconnect when user sends input after never-connected retries exhaust', () => {
    const controller = makeController();
    controller.connect(makeHost());
    const ws = MockWebSocket.instances[0]!;
    ws.close(1006, 'initial-fail');
    vi.advanceTimersByTime(300);
    expect(MockWebSocket.instances).toHaveLength(2);
    const secondWs = MockWebSocket.instances[1]!;
    secondWs.close(1006, 'initial-fail-2');
    vi.advanceTimersByTime(60_000);
    expect(MockWebSocket.instances).toHaveLength(2);

    controller.sendInput('wake\r');
    expect(MockWebSocket.instances).toHaveLength(3);
    controller.dispose();
  });

  it('wakes backoff immediately on online/system-wake and cleans up listeners on dispose', () => {
    let wakeListener: ((payload: { reason: string }) => void) | null = null;
    const unsubscribeWake = vi.fn(() => { wakeListener = null; });
    const prevZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      platform: 'mac',
      onSystemWake: vi.fn((cb: (payload: { reason: string }) => void) => {
        wakeListener = cb;
        return unsubscribeWake;
      }),
    };
    const controller = makeController();
    try {
      controller.connect(makeHost());
      const ws = MockWebSocket.instances[0]!;
      ws.triggerOpen();
      ws.triggerMessage({
        type: 'mux-ready',
        payload: { version: 1, daemonHostId: 'mac-studio' },
      } as unknown as BridgeServerMessage);
      ws.triggerMessage({
        type: 'connected',
        payload: { sessionId: 'daemon-session-1' },
      } as BridgeServerMessage);

      // Push backoff to a longer window (first 300ms, then 600ms, then 1200ms).
      ws.close(1006, 'drop-1');
      vi.advanceTimersByTime(300);
      MockWebSocket.instances[1]!.close(1006, 'drop-2');
      vi.advanceTimersByTime(600);
      MockWebSocket.instances[2]!.close(1006, 'drop-3');
      expect(MockWebSocket.instances).toHaveLength(3);

      // online event immediately cancels backoff and reconnects.
      window.dispatchEvent(new Event('online'));
      expect(MockWebSocket.instances).toHaveLength(4);

      // system-wake also wakes backoff immediately.
      MockWebSocket.instances[3]!.close(1006, 'drop-4');
      expect(MockWebSocket.instances).toHaveLength(4);
      wakeListener?.({ reason: 'resume' });
      expect(MockWebSocket.instances).toHaveLength(5);

      controller.dispose();
      expect(unsubscribeWake).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('online'));
      expect(MockWebSocket.instances).toHaveLength(5);
    } finally {
      (window as unknown as { ztermMac?: unknown }).ztermMac = prevZtermMac;
    }
  });

  it('runs a 1200ms fast liveness probe on system-wake/visibilitychange and reconnects zombie sockets only if silent', () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 10_000;
    nowSpy.mockImplementation(() => now);
    const prevVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    let wakeListener: ((payload: { reason: string }) => void) | null = null;
    const prevZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      platform: 'mac',
      onSystemWake: vi.fn((cb: (payload: { reason: string }) => void) => {
        wakeListener = cb;
        return () => { wakeListener = null; };
      }),
    };
    const controller = makeController();
    try {
      controller.connect(makeHost());
      const ws = MockWebSocket.instances[0]!;
      ws.triggerOpen();
      ws.triggerMessage({
        type: 'mux-ready',
        payload: { version: 1, daemonHostId: 'mac-studio' },
      } as unknown as BridgeServerMessage);
      ws.triggerMessage({
        type: 'connected',
        payload: { sessionId: 'daemon-session-1' },
      } as BridgeServerMessage);

      // Case 1: visibilitychange after >=2s silence sends ping; pong cancels zombie reconnect.
      ws.sent.length = 0;
      now += 2_500;
      document.dispatchEvent(new Event('visibilitychange'));
      expect(readSent(ws).some((m) => m.type === 'mux-ping')).toBe(true);
      now += 300;
      ws.triggerMessage({ type: 'mux-pong', payload: { sentAt: now - 300, receivedAt: now } } as unknown as BridgeServerMessage);
      vi.advanceTimersByTime(1_200);
      expect(ws.readyState).toBe(MockWebSocket.OPEN);
      expect(MockWebSocket.instances).toHaveLength(1);

      // Case 2: system-wake after >=2s silence with no pong detaches zombie and reconnects at 1200ms.
      ws.sent.length = 0;
      now += 2_500;
      wakeListener?.({ reason: 'unlock-screen' });
      expect(readSent(ws).some((m) => m.type === 'mux-ping')).toBe(true);
      vi.advanceTimersByTime(1_199);
      expect(ws.readyState).toBe(MockWebSocket.OPEN);
      vi.advanceTimersByTime(1);
      expect(ws.readyState).toBe(MockWebSocket.CLOSED);
      expect(MockWebSocket.instances).toHaveLength(2);
    } finally {
      controller.dispose();
      nowSpy.mockRestore();
      (window as unknown as { ztermMac?: unknown }).ztermMac = prevZtermMac;
      if (prevVisibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', prevVisibilityDescriptor);
      } else {
        delete (document as unknown as { visibilityState?: unknown }).visibilityState;
      }
    }
  });

  it('keeps manual disconnect as idle instead of reporting a transport error', () => {
    const controller = makeController();
    controller.connect(makeHost());
    const ws = MockWebSocket.instances[0]!;
    ws.triggerOpen();
    const sessionOpen = readSent(ws).at(-1);
    ws.triggerMessage({
      type: 'session-ticket',
      payload: {
        openRequestId: sessionOpen.payload.openRequestId,
        sessionTransportToken: 'ticket-1',
        sessionName: 'zterm_mirror_lab',
      },
    } as BridgeServerMessage);
    ws.triggerMessage({
      type: 'connected',
      payload: { sessionId: 'daemon-session-1' },
    } as BridgeServerMessage);

    controller.disconnect();

    expect(controller.getState()).toMatchObject({
      status: 'idle',
      connectedSessionId: '',
      error: '',
    });
  });
});
