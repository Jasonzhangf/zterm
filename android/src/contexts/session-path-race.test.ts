import { buildTerminalMuxReady } from '../../../packages/shared/src/connection/testing/mux-frames';
// @vitest-environment node
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { expect, it, vi } from 'vitest';
import { DEFAULT_BRIDGE_SETTINGS } from '../lib/bridge-settings';
import { buildTraversalSocketForHostRuntime } from './session-context-infra-runtime';

it('completes a real mux handshake while the directory and another open WebSocket are silent', async () => {
  vi.stubGlobal('WebSocket', WebSocket);
  const servers = ['lan', 'tailscale'].map(() => new WebSocketServer({ host: '127.0.0.1', port: 0 }));
  let socket: ReturnType<typeof buildTraversalSocketForHostRuntime> | undefined;
  try {
    await Promise.all(servers.map(server => once(server, 'listening')));
    const seen = new Set<number>();
    let standbyOpened!: () => void;
    const standby = new Promise<void>(resolve => { standbyOpened = resolve; });
    const both = new Promise<void>(resolve => {
      servers.forEach((server, i) => server.on('connection', ws => ws.on('message', data => {
        if (JSON.parse(data.toString()).type !== 'mux-hello') return;
        if (i === 0 && seen.has(i)) standbyOpened();
        seen.add(i);
        if (seen.size === 2) resolve();
      })));
    });
    const endpoints = (['lan', 'tailscale'] as const).map((kind, i) => ({
      kind, id: kind, host: '127.0.0.1', port: (servers[i]!.address() as { port: number }).port,
      authRequired: false, lastSeenAt: new Date().toISOString(),
    }));
    const ready = new Promise<void>((resolve, reject) => {
      socket = buildTraversalSocketForHostRuntime({
        host: { id: 'local', createdAt: 1, name: 'fixture', sessionName: 'fixture', bridgeHost: '',
          bridgePort: 3333, daemonHostId: 'fixture', relayHostId: 'fixture', transportMode: 'websocket',
          authToken: '', authType: 'password', tags: [], pinned: false, relayEndpointCandidates: endpoints },
        bridgeSettings: { ...DEFAULT_BRIDGE_SETTINGS, traversalRelay: {
          relayBaseUrl: 'https://example.invalid', accessToken: 'fixture', userId: 'fixture',
          username: 'fixture', deviceId: 'fixture', deviceName: 'fixture', platform: 'android',
          wsDevicesUrl: '', wsHostUrl: '', wsClientUrl: '', turnUrl: '', turnUsername: '', turnCredential: '', updatedAt: 1,
        } },
        transportRole: 'session',
      });
      socket.onopen = () => socket?.raceMuxHello?.('fixture');
      socket.onmessage = () => { socket?.confirmTransportReady?.(); resolve(); };
      socket.onclose = () => reject(new Error('closed before ready'));
    });
    await both;
    for (const ws of servers[1]!.clients) ws.send(JSON.stringify(buildTerminalMuxReady({ daemonHostId: 'fixture' })));
    await ready;
    expect(socket?.getDiagnostics().resolvedPath).toBe('tailscale');
    await standby;
  } finally {
    socket?.close();
    for (const server of servers) {
      for (const client of server.clients) client.terminate();
      server.close();
    }
    vi.unstubAllGlobals();
  }
});
