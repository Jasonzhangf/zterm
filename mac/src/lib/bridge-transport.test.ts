// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBridgeTransportController } from './bridge-transport';
import type { BridgeServerMessage, EditableHost } from '@zterm/shared';

const CLIENT_PING_INTERVAL_MS = 10000;
const CLIENT_PONG_TIMEOUT_MS = 25000;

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

  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.reset();
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    globalThis.WebSocket = originalWebSocket;
    MockWebSocket.reset();
  });

  it('opens daemon websocket, completes ticket handshake, and sends client requests on the live socket', () => {
    const controller = createBridgeTransportController();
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
    const controller = createBridgeTransportController();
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
    const controller = createBridgeTransportController();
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
    const controller = createBridgeTransportController();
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

      vi.advanceTimersByTime(1_000);
      expect(MockWebSocket.instances).toHaveLength(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('closes stale socket and auto-reconnects on recoverable mux-channel-closed error', () => {
    const controller = createBridgeTransportController();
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

    vi.advanceTimersByTime(1_000);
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
      const controller = createBridgeTransportController();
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
    const controller = createBridgeTransportController();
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

  it('triggers immediate reconnect when user sends input after max reconnect attempts exhausted', () => {
    const controller = createBridgeTransportController();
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

    // Exhaust MAX_RECONNECT_ATTEMPTS (6)
    for (let i = 0; i < 6; i += 1) {
      ws.close(1006, 'lost');
      vi.advanceTimersByTime(20_000);
      ws = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
    }
    ws.close(1006, 'lost-final');
    const countAfterExhaustion = MockWebSocket.instances.length;
    vi.advanceTimersByTime(10_000);
    expect(MockWebSocket.instances).toHaveLength(countAfterExhaustion);
    expect(controller.getState().status).toBe('error');

    controller.sendInput('wake\r');
    expect(MockWebSocket.instances).toHaveLength(countAfterExhaustion + 1);
  });

  it('keeps manual disconnect as idle instead of reporting a transport error', () => {
    const controller = createBridgeTransportController();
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

  it('merges refreshed Relay endpoint and rotated authToken on reconnect after daemon reinstall', async () => {
    window.localStorage.setItem(
      'zterm:mac:relay-account:v1',
      JSON.stringify({
        relayBaseUrl: 'https://relay.example.test/relay/',
        username: 'jason',
        accessToken: 'tok-user',
        directory: {
          devices: [
            {
              deviceId: 'reinstall-box',
              deviceName: 'Reinstall Box',
              platform: 'linux',
              daemon: {
                hostId: 'reinstall-box',
                version: '0.1.6',
                presence: { connected: true },
                sessions: [{ name: 'main' }],
                endpoints: [
                  {
                    id: 'lan:192.168.0.99:3333',
                    kind: 'lan',
                    host: '192.168.0.99',
                    port: 3333,
                    authToken: 'rotated-token-v2',
                  },
                ],
              },
            },
          ],
        },
        updatedAt: Date.now(),
      }),
    );
    try {
      const controller = createBridgeTransportController();
      controller.connect(
        makeHost({
          name: 'Reinstall Box',
          bridgeHost: '192.168.0.10',
          bridgePort: 3333,
          authToken: 'stale-token-v1',
          daemonHostId: 'reinstall-box',
          relayHostId: 'reinstall-box',
        }),
      );
      await vi.advanceTimersByTimeAsync(200);
      const ws = MockWebSocket.instances.find((inst) => inst.url.includes('192.168.0.99:3333'));
      expect(ws?.url).toContain('192.168.0.99:3333');
      expect(MockWebSocket.instances.some((inst) => inst.url.includes('192.168.0.10:3333'))).toBe(false);
      ws!.triggerOpen();
      ws!.triggerMessage({
        type: 'mux-ready',
        payload: { version: 1, daemonHostId: 'reinstall-box' },
      } as unknown as BridgeServerMessage);
      const sentFrames = readSent(ws!);
      expect(
        ws!.url.includes('rotated-token-v2') || JSON.stringify(sentFrames).includes('rotated-token-v2'),
      ).toBe(true);
    } finally {
      window.localStorage.removeItem('zterm:mac:relay-account:v1');
    }
  });

  it('continues slow background reconnect attempts past MAX_RECONNECT_ATTEMPTS after a prior connection', async () => {
    const controller = createBridgeTransportController();
    controller.connect(makeHost());
    const initialWs = MockWebSocket.instances[0]!;
    initialWs.triggerOpen();
    initialWs.triggerMessage({
      type: 'connected',
      payload: { sessionId: 's-1', cols: 80, rows: 24 },
    } as unknown as BridgeServerMessage);

    // Simulate 8 consecutive drops (> MAX_RECONNECT_ATTEMPTS=6)
    for (let i = 0; i < 8; i += 1) {
      const latest = MockWebSocket.instances[MockWebSocket.instances.length - 1]!;
      latest.close(1006, 'daemon restarting');
      await vi.advanceTimersByTimeAsync(16_000);
    }

    expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(9);
  });
});
