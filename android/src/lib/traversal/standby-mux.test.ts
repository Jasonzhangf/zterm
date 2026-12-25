import { buildTerminalMuxReady } from '../../../../packages/shared/src/connection/testing/mux-frames';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { expect, it, vi } from 'vitest';
import { monitorStandbyMux } from '@zterm/shared/connection/traversal/standby-mux';
import { createBrowserTraversalPlatform } from './browser-platform';
import { createClientDaemonTraversalSocket } from '../client-daemon-connection';

it('uses a confirmed route while a higher tier is still waiting for mux-ready', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let socket: ReturnType<typeof createClientDaemonTraversalSocket> | undefined;
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing loopback listener');
    const requests = new Set<string>();
    const clients = new Map<string, WebSocket>();
    server.on('connection', (peer, request) => {
      const path = request.url!;
      clients.set(path, peer);
      peer.on('message', (message) => {
        if (JSON.parse(message.toString()).type !== 'mux-hello') return;
        requests.add(path);
        if (requests.size === 2 && clients.get('/fast')?.readyState === WebSocket.OPEN) {
          clients.get('/fast')!.send(JSON.stringify(buildTerminalMuxReady({ daemonHostId: 'loopback' })));
          clients.delete('/fast');
        }
      });
    });
    const endpoint = `ws://127.0.0.1:${address.port}`;
    vi.stubGlobal('WebSocket', class extends WebSocket {
      constructor(url: string) {
        super(`${endpoint}/${new URL(url).hostname === '100.66.1.82' ? 'slow' : 'fast'}`);
      }
    });
    socket = createClientDaemonTraversalSocket({
      bridgeHost: '203.0.113.10', bridgePort: 3333, tailscaleHost: '100.66.1.82',
      ipv4Host: '203.0.113.10', transportMode: 'websocket', daemonHostId: 'loopback',
    }, { signalUrl: '', turnServerUrl: '', turnUsername: '', turnCredential: '', transportMode: 'websocket' },
    { requireMuxReadyConfirmation: true, monitorStandby: true });
    socket.onopen = () => socket!.raceMuxHello('loopback-session');
    socket.onmessage = () => socket!.confirmTransportReady();
    await vi.waitFor(() => expect(socket!.getDiagnostics().resolvedPath).toBe('ipv4'));
    expect(requests).toEqual(new Set(['/slow', '/fast']));
  } finally {
    socket?.close();
    vi.unstubAllGlobals();
    server.clients.forEach((peer) => peer.terminate());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('validates daemon identity on loopback without opening a terminal or sending media', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let monitor: ReturnType<typeof monitorStandbyMux> | undefined;
  const requests: string[] = [];
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing loopback listener');
    const endpoint = `127.0.0.1:${address.port}`;
    server.on('connection', (peer, request) => {
      peer.on('message', (message) => {
        requests.push(JSON.parse(message.toString()).type);
        peer.send(JSON.stringify(buildTerminalMuxReady({ daemonHostId: request.url === '/a' ? 'expected' : 'other' })));
      });
    });
    vi.stubGlobal('WebSocket', WebSocket);
    monitor = monitorStandbyMux(['a', 'b'].map((route) => ({
      kind: 'ws', path: 'ipv4', endpoint, url: `ws://${endpoint}/${route}`,
    })), createBrowserTraversalPlatform(), 'expected');
    await vi.waitFor(() => {
      expect(requests).toEqual(['mux-hello', 'mux-hello']);
      expect(monitor?.snapshot().map((entry) => entry.muxReady)).toEqual([true, false]);
      expect(server.clients.size).toBe(1);
    });
    monitor.stop();
    await vi.waitFor(() => expect(server.clients.size).toBe(0));
  } finally {
    monitor?.stop();
    vi.unstubAllGlobals();
    server.clients.forEach((peer) => peer.terminate());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('keeps an error sink while disposing a standby socket that is still connecting', () => {
  const instances: ConnectingSocket[] = [];
  class ConnectingSocket {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event?: unknown) => void) | null = null;
    onclose: (() => void) | null = null;

    constructor(_url: string) {
      instances.push(this);
    }

    send() {}

    close() {
      if (typeof this.onerror !== 'function') {
        throw new Error('standby socket closed without an error handler');
      }
      this.onerror(new Error('closed before connection was established'));
      this.readyState = 3;
    }
  }

  let monitor: ReturnType<typeof monitorStandbyMux> | undefined;
  try {
    vi.stubGlobal('WebSocket', ConnectingSocket);
    monitor = monitorStandbyMux(
      [{ kind: 'ws', path: 'ipv4', endpoint: 'ws://127.0.0.1:1', url: 'ws://127.0.0.1:1/a' }],
      createBrowserTraversalPlatform(),
      'expected',
    );
    expect(instances.length).toBeGreaterThan(0);
    expect(() => monitor!.stop()).not.toThrow();
    expect(instances.every((socket) => socket.readyState === 3)).toBe(true);
  } finally {
    monitor?.stop();
    vi.unstubAllGlobals();
  }
});
