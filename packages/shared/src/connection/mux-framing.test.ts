import { describe, expect, it, vi } from 'vitest';
import {
  classifyOutboundMessageLayer,
  unwrapMuxServerFrame,
  wrapMuxOutboundJson,
} from './mux-framing';
import { openBridgeConnection } from './bridge-connection';

describe('five-layer mux framing separation', () => {
  it('classifies transport, control, stream, operation, and tui message types cleanly', () => {
    expect(classifyOutboundMessageLayer('mux-hello')).toBe('transport');
    expect(classifyOutboundMessageLayer('ping')).toBe('transport');
    expect(classifyOutboundMessageLayer('remote-window-targets-request')).toBe('control');
    expect(classifyOutboundMessageLayer('list-sessions')).toBe('control');
    expect(classifyOutboundMessageLayer('remote-window-stream-start-v2-request')).toBe('stream');
    expect(classifyOutboundMessageLayer('remote-window-stream-answer-v2')).toBe('stream');
    expect(classifyOutboundMessageLayer('remote-window-stream-ice-candidate')).toBe('stream');
    expect(classifyOutboundMessageLayer('remote-window-input')).toBe('operation');
    expect(classifyOutboundMessageLayer('remote-window-move-app-to-display-request')).toBe('operation');
    expect(classifyOutboundMessageLayer('remote-clipboard-set')).toBe('operation');
    expect(classifyOutboundMessageLayer('remote-audio-start')).toBe('operation');
    expect(classifyOutboundMessageLayer('virtual-mic-start')).toBe('operation');
    expect(classifyOutboundMessageLayer('buffer-head-request')).toBe('tui');
    expect(classifyOutboundMessageLayer('buffer-sync-request')).toBe('tui');
    expect(classifyOutboundMessageLayer('input')).toBe('tui');
    expect(classifyOutboundMessageLayer('resize')).toBe('tui');
  });

  it('routes control, stream, and operation messages on mux-target-message without a TUI channelId', () => {
    const targetMessages = [
      { type: 'remote-window-targets-request', payload: { requestId: 'r1' } },
      { type: 'remote-window-stream-start-v2-request', payload: { streamId: 's1' } },
      { type: 'remote-window-stream-answer-v2', payload: { streamId: 's1' } },
      { type: 'remote-window-stream-ice-candidate', payload: { streamId: 's1' } },
      { type: 'remote-window-input', payload: { streamId: 's1' } },
      { type: 'remote-window-move-app-to-display-request', payload: { requestId: 'm1', streamId: 's1', targetPid: 12, targetWindowId: 34, fullscreen: true } },
      { type: 'remote-clipboard-set', payload: { text: 'hello' } },
      { type: 'remote-audio-start' },
    ];
    for (const msg of targetMessages) {
      const wrapped = JSON.parse(wrapMuxOutboundJson(JSON.stringify(msg), 'ch-ignored'));
      expect(wrapped.type).toBe('mux-target-message');
      expect(wrapped.payload.channelId).toBeUndefined();
      expect(wrapped.payload.message.type).toBe(msg.type);
    }

    const tuiWrapped = JSON.parse(
      wrapMuxOutboundJson(JSON.stringify({ type: 'buffer-head-request' }), 'ch-tui-1'),
    );
    expect(tuiWrapped.type).toBe('mux-channel-message');
    expect(tuiWrapped.payload.channelId).toBe('ch-tui-1');
    expect(tuiWrapped.payload.message.type).toBe('buffer-head-request');
  });

  it('unwraps daemonHostId from mux-ready', () => {
    const frame = unwrapMuxServerFrame(JSON.stringify({
      type: 'mux-ready',
      payload: { version: 1, daemonHostId: 'mac-studio' },
    }));
    expect(frame).toEqual({ kind: 'ready', daemonHostId: 'mac-studio' });
  });

  it('connects control-only mode on mux-ready without opening any TUI channel', () => {
    const sent: string[] = [];
    class FakeWebSocket {
      static CLOSING = 2;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { reason?: string; code?: number }) => void) | null = null;
      send(data: string) {
        sent.push(data);
      }
      close() {
        this.readyState = 3;
      }
    }
    const origWs = globalThis.WebSocket;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    try {
      const onConnected = vi.fn();
      const ws = openBridgeConnection(
        { bridgeHost: '127.0.0.1', bridgePort: 3333, authToken: 'tok' },
        { type: 'connect', sessionName: 'main', cols: 80, rows: 24 },
        { onConnected },
        { mode: 'control-only' },
      ) as unknown as FakeWebSocket;
      ws.onopen?.();
      expect(sent.map((raw) => JSON.parse(raw).type)).toEqual(['mux-hello']);

      ws.onmessage?.({
        data: JSON.stringify({
          type: 'mux-ready',
          payload: { version: 1, daemonHostId: 'mac-studio' },
        }),
      });

      expect(onConnected).toHaveBeenCalledWith({
        sessionId: 'control',
        daemonHostId: 'mac-studio',
      });
      // Must never send mux-channel-open or list-sessions in control-only mode
      expect(sent.map((raw) => JSON.parse(raw).type)).toEqual(['mux-hello']);
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    }
  });

  it('invokes onConnected before onMessage when connected arrives on a mux channel', () => {
    const order: string[] = [];
    class FakeWebSocket {
      static CLOSING = 2;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { reason?: string; code?: number }) => void) | null = null;
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    const origWs = globalThis.WebSocket;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    try {
      const ws = openBridgeConnection(
        { bridgeHost: '127.0.0.1', bridgePort: 3333, authToken: 'tok' },
        { type: 'connect', sessionName: 'main', cols: 80, rows: 24 },
        {
          onConnected: () => order.push('onConnected'),
          onMessage: (message) => order.push(`onMessage:${message.type}`),
        },
      ) as unknown as FakeWebSocket;
      ws.onopen?.();
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'mux-ready',
          payload: { version: 1, daemonHostId: 'mac-studio' },
        }),
      });
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'connected',
          payload: { sessionId: 'daemon-1' },
        }),
      });
      expect(order).toEqual(['onConnected', 'onMessage:connected']);
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
    }
  });
});
