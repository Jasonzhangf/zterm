import { describe, expect, it, vi } from 'vitest';
import {
  runFourLayerNetworkDiagnostics,
  uploadFourLayerDiagnosticsReport,
} from './network-diagnostics';

describe('4-layer network diagnostics', () => {
  it.each([
    { name: 'live device snapshot without presence or endpoints', daemon: { connected: true }, expected: true },
    { name: 'live daemon false despite device online', daemon: { connected: false }, expected: false },
    { name: 'directory presence', daemon: { presence: { connected: true } }, expected: true },
    { name: 'directory false takes precedence over snapshot true', daemon: { presence: { connected: false }, connected: true }, expected: false },
    { name: 'legacy flat status', daemon: {}, daemonConnected: true, expected: true },
    { name: 'legacy flat false despite device online', daemon: {}, daemonConnected: false, expected: false },
    { name: 'snapshot false takes precedence over legacy true', daemon: { connected: false }, daemonConnected: true, expected: false },
    { name: 'device online alone does not prove daemon online', daemon: {}, expected: false },
  ])('reports daemon and TURN availability for $name', async ({ daemon, daemonConnected, expected }) => {
    const lastSeenAt = new Date(Date.now() - 4000).toISOString();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/devices')) {
        return new Response(JSON.stringify({ devices: [{
          deviceId: 'mac-studio',
          deviceName: 'Mac Studio',
          lastSeenAt: new Date(Date.now() - 60000).toISOString(),
          online: true,
          daemonConnected,
          daemon: { hostId: 'mac-studio', version: '0.1.6', lastSeenAt, ...daemon },
        }] }), { status: 200 });
      }
      if (url.endsWith('/updates/latest.json')) return new Response('{}', { status: 200 });
      throw new Error('Direct daemon HTTP unavailable');
    });
    const report = await runFourLayerNetworkDiagnostics({
      clientPlatform: 'android',
      targetLabel: 'Mac Studio',
      targetDaemonHostId: 'mac-studio',
      relayBaseUrl: 'https://relay.example.test',
      relayAccessToken: 'test-token',
      hasRelayAccount: true,
      hasTurnCredentials: true,
      relayIceServers: [{ urls: 'turn:relay.example.test:3478', username: 'u', credential: 'p' }],
      fetchImpl: fetchMock as typeof fetch,
      gatherIceCandidates: async (_servers, policy) => ({
        candidates: policy === 'relay'
          ? ['candidate:1 1 udp 16777215 198.51.100.10 50000 typ relay raddr 0.0.0.0 rport 0']
          : [],
        firstCandidateMs: 20,
        error: null,
      }),
    });

    expect(report.checks.find((check) => check.id === 'relay-to-daemon')?.ok).toBe(expected);
    expect(report.topology?.daemonNode.relayOnline).toBe(expected);
    expect(report.topology?.daemonNode.advertisedEndpoints).toEqual([]);
    expect(report.topology?.links.find((link) => link.id === 'link-client-daemon-turn')?.reachable).toBe(expected);
    expect(report.checks.find((check) => check.id === 'webrtc-turn-relay')?.ok).toBe(true);
    if ('connected' in daemon && !('presence' in daemon)) {
      expect(report.topology?.daemonNode.relayLastSeenAgoSec).toBe(4);
    }
  });

  it('runs all four layers (DNS, server, channel, application) and summarizes results', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/updates/latest.json')) {
        return new Response(JSON.stringify({ version: '1.0.0' }), { status: 200 });
      }
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const gatherMock = vi.fn(async (_servers: RTCIceServer[], policy: RTCIceTransportPolicy) => {
      if (policy === 'relay') {
        return {
          candidates: ['candidate:1 1 udp 16777215 198.51.100.10 50000 typ relay raddr 0.0.0.0 rport 0'],
          firstCandidateMs: 42,
          error: null,
        };
      }
      return {
        candidates: [
          'candidate:1 1 udp 2122260223 192.168.1.20 51000 typ host',
          'candidate:2 1 udp 1686052607 203.0.113.5 51001 typ srflx raddr 192.168.1.20 rport 51000',
        ],
        firstCandidateMs: 25,
        error: null,
      };
    });

    const report = await runFourLayerNetworkDiagnostics({
      clientPlatform: 'mac',
      targetLabel: 'Studio',
      relayBaseUrl: 'https://relay.example.com',
      daemonBaseUrl: 'http://100.77.11.8:8765',
      authToken: 'secret-token',
      hasRelayAccount: true,
      hasTurnCredentials: true,
      relayIceServers: [{ urls: 'turn:turn.example.com:3478', username: 'u', credential: 'p' }],
      activePhase: 'streaming',
      activeRoutePolicy: 'auto',
      activeStreamId: 'stream-1',
      latestStats: {
        rttMs: 28,
        packetLossPct: 0.2,
        fps: 30,
        width: 3840,
        height: 2160,
        pathLabel: 'LAN',
        diagnosis: '链路健康',
      },
      dnsLookup: async (hostname) => ({ ok: true, addresses: ['203.0.113.10'], rttMs: 8 }),
      fetchImpl: fetchMock as unknown as typeof fetch,
      gatherIceCandidates: gatherMock,
    });

    expect(report.schemaVersion).toBe('zterm-4layer-diag/v1');
    expect(report.layers.map((l) => l.layer)).toEqual(['dns', 'server', 'channel', 'application']);
    expect(report.layers[0].status).toBe('pass');
    expect(report.layers[1].status).toBe('pass');
    expect(report.layers[3].status).toBe('pass');
    expect(report.serverUploadUrl).toBe('http://100.77.11.8:8765');
    expect(report.topology).toBeDefined();
    expect(report.topology?.relayNode.reachable).toBe(true);
    expect(report.topology?.links.some((l) => l.segment === 'client-to-daemon' && l.reachable)).toBe(true);
  });

  it('inspects Relay <-> Daemon live status via /api/devices and populates 3-node topology', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/updates/latest.json')) {
        return new Response(JSON.stringify({ version: '1.0.0' }), { status: 200 });
      }
      if (url.endsWith('/api/devices')) {
        return new Response(JSON.stringify({
          ok: true,
          devices: [
            {
              deviceId: 'mac-studio',
              deviceName: 'Mac Studio',
              daemonHostId: 'mac-studio',
              daemonConnected: true,
              daemonLastSeenAt: new Date(Date.now() - 4000).toISOString(),
              daemonEndpoints: [
                { kind: 'lan', host: '192.168.0.3', port: 3333 },
                { kind: 'tailscale', host: '100.66.1.82', port: 3333 },
                { kind: 'rtc-direct', relayHostId: 'mac-studio' },
                { kind: 'relay-rtc', relayHostId: 'mac-studio' },
              ],
            },
          ],
        }), { status: 200 });
      }
      if (url.includes('192.168.0.3')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new Error('Failed to fetch');
    });

    const gatherMock = vi.fn(async (_servers: RTCIceServer[], policy: RTCIceTransportPolicy) => {
      if (policy === 'relay') {
        return {
          candidates: ['candidate:1 1 udp 16777215 159.75.134.56 50000 typ relay raddr 0.0.0.0 rport 0'],
          firstCandidateMs: 88,
          error: null,
        };
      }
      return {
        candidates: ['candidate:2 1 udp 1686052607 154.40.58.131 51001 typ srflx raddr 192.168.0.5 rport 51000'],
        firstCandidateMs: 14,
        error: null,
      };
    });

    const report = await runFourLayerNetworkDiagnostics({
      clientPlatform: 'android',
      targetLabel: 'Mac Studio',
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay',
      daemonBaseUrl: 'http://100.66.1.82:3333',
      relayAccessToken: 'relay-tok-1',
      targetDaemonHostId: 'mac-studio',
      hasRelayAccount: true,
      hasTurnCredentials: true,
      relayIceServers: [{ urls: 'turn:relay.codewhisper.cc:3479', username: 'u', credential: 'p' }],
      fetchImpl: fetchMock as unknown as typeof fetch,
      gatherIceCandidates: gatherMock,
    });

    expect(report.topology?.daemonNode.relayOnline).toBe(true);
    expect(report.topology?.daemonNode.advertisedEndpoints).toHaveLength(4);
    expect(report.topology?.links.some((l) => l.segment === 'relay-to-daemon' && l.reachable)).toBe(true);
    expect(report.topology?.links.some((l) => l.endpoint === '192.168.0.3' && l.reachable)).toBe(true);
    expect(report.topology?.links.some((l) => l.endpoint === '100.66.1.82' && !l.reachable)).toBe(true);
    expect(report.topology?.relationshipSummary).toContain('Mac Studio');
  });

  it('uploads report to /api/v1/diagnostics/report with Bearer auth token', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer tok-123');
      return new Response(JSON.stringify({ ok: true, id: 'diag-999', savedAt: '123456' }), { status: 200 });
    });

    const result = await uploadFourLayerDiagnosticsReport(
      {
        schemaVersion: 'zterm-4layer-diag/v1',
        generatedAt: '2026-12-08T00:00:00.000Z',
        clientPlatform: 'android',
        targetLabel: 'Mac Studio',
        serverUploadUrl: 'http://100.77.11.8:8765',
        layers: [],
        checks: [],
      },
      {
        serverBaseUrl: 'http://100.77.11.8:8765/',
        authToken: 'tok-123',
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result.ok).toBe(true);
    expect(result.id).toBe('diag-999');
    expect(result.serverUrl).toBe('http://100.77.11.8:8765/api/v1/diagnostics/report');
  });

  it('uploads report via Relay WebSocket when direct daemon HTTP is unreachable', async () => {
    const sentFrames: string[] = [];
    const origWebSocket = globalThis.WebSocket;
    class FakeWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
      constructor(public readonly url: string) {
        setTimeout(() => this.onopen?.(), 0);
      }
      send(data: string) {
        sentFrames.push(data);
      }
      close() {}
    }
    (globalThis as unknown as { WebSocket: typeof FakeWebSocket }).WebSocket = FakeWebSocket;
    const fetchMock = vi.fn(async () => {
      throw new Error('Failed to fetch');
    });

    try {
      const result = await uploadFourLayerDiagnosticsReport(
        {
          schemaVersion: 'zterm-4layer-diag/v1',
          generatedAt: '2026-12-08T00:00:00.000Z',
          clientPlatform: 'android',
          targetLabel: 'Mac Studio',
          serverUploadUrl: 'http://100.77.11.8:8765',
          layers: [],
          checks: [
            {
              id: 'daemon-http-tailscale',
              layer: 'server',
              label: '目标 Daemon',
              status: 'fail',
              ok: false,
              rttMs: null,
              detail: 'Failed to fetch',
              testedAt: Date.now(),
            },
          ],
        },
        {
          serverBaseUrl: 'http://100.77.11.8:8765',
          authToken: 'tok-123',
          relayWs: {
            wsDevicesUrl: 'wss://relay.example.com/ws/devices',
            accessToken: 'relay-token',
            deviceId: 'android-dev-1',
            deviceName: 'Pixel',
          },
          fetchImpl: fetchMock as unknown as typeof fetch,
        },
      );

      expect(result.ok).toBe(true);
      expect(result.serverUrl).toBe('wss://relay.example.com/ws/devices');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(sentFrames).toHaveLength(1);
      const frame = JSON.parse(sentFrames[0]);
      expect(frame.type).toBe('client-debug-snapshot');
      expect(frame.payload.deviceId).toBe('android-dev-1');
      expect(frame.payload.reason).toBe('four-layer-diagnostics-upload');
    } finally {
      (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = origWebSocket;
    }
  });

  it('matches nested Relay /api/devices daemon schema (device.daemon.hostId + endpoints + presence)', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/api/devices')) {
        return new Response(
          JSON.stringify({
            devices: [
              {
                deviceId: 'dev-mac-studio',
                deviceName: 'Mac Studio',
                daemon: {
                  hostId: 'mac-studio',
                  presence: { connected: true, lastSeenAt: new Date().toISOString() },
                  endpoints: [
                    { kind: 'tailscale', host: '100.66.1.82', port: 3333 },
                    { kind: 'rtc-direct', relayHostId: 'mac-studio' },
                    { kind: 'relay-rtc', relayHostId: 'mac-studio' },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const report = await runFourLayerNetworkDiagnostics({
      clientPlatform: 'mac',
      targetLabel: 'Mac Studio',
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay',
      daemonBaseUrl: 'http://192.168.0.3:3333',
      daemonCandidates: [
        { id: 'configured', label: 'Daemon (配置直连)', url: 'http://192.168.0.3:3333' },
        { id: 'preset-ts', label: 'Daemon (Mac Studio)', url: 'http://100.66.1.82:3333' },
      ],
      relayAccessToken: 'tok-1',
      targetDaemonHostId: null,
      fetchImpl: fetchMock as unknown as typeof fetch,
      gatherIceCandidates: async (_servers, policy) => {
        if (policy === 'relay') {
          return {
            candidates: ['candidate:1 1 udp 16777215 159.75.134.56 50000 typ relay raddr 0.0.0.0 rport 0'],
            firstCandidateMs: 80,
            error: null,
          };
        }
        return {
          candidates: ['candidate:2 1 udp 1686052607 113.80.82.147 51001 typ srflx raddr 192.168.0.5 rport 51000'],
          firstCandidateMs: 2,
          error: null,
        };
      },
    });

    const relayToDaemon = report.checks.find((c) => c.id === 'relay-to-daemon');
    expect(relayToDaemon?.ok).toBe(true);
    expect(report.topology?.daemonNode.hostId).toBe('mac-studio');
    expect(report.topology?.daemonNode.relayOnline).toBe(true);
  });
});
