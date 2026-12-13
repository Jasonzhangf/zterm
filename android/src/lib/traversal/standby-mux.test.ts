import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { expect, it, vi } from 'vitest';
import { monitorStandbyMux } from '@zterm/shared/connection/traversal/standby-mux';
import { buildTerminalMuxReady } from '@zterm/shared/protocol';
import { createBrowserTraversalPlatform } from './browser-platform';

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
