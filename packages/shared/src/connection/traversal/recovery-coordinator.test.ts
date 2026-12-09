import { describe, expect, it, vi } from 'vitest';
import { runParallelRecoveryPreflight } from './recovery-coordinator';

describe('parallel recovery preflight (fast-ping + Relay negotiation)', () => {
  it('starts direct fast-ping and Relay negotiation concurrently and wins immediately on direct hit', async () => {
    const relayNegotiate = vi.fn(
      () =>
        new Promise<{ reachable: boolean; targetOnline: boolean; freshEndpoints: [] }>((resolve) => {
          setTimeout(() => resolve({ reachable: true, targetOnline: true, freshEndpoints: [] }), 500);
        }),
    );
    const directFastPing = vi.fn(async () => ({ ok: true, rttMs: 14, error: null }));

    const result = await runParallelRecoveryPreflight({
      directBaseUrl: 'http://192.168.1.10:8765',
      relayBaseUrl: 'https://relay.example.com',
      directFastPing,
      negotiateRelay: relayNegotiate,
    });

    expect(directFastPing).toHaveBeenCalledTimes(1);
    expect(relayNegotiate).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      winner: 'direct-fast-ping',
      directBaseUrl: 'http://192.168.1.10:8765',
      rttMs: 14,
    });
  });

  it('uses Relay-negotiated fresh endpoints and filters out private LAN IPs on cellular when direct ping fails', async () => {
    const result = await runParallelRecoveryPreflight({
      directBaseUrl: 'http://192.168.1.10:8765',
      relayBaseUrl: 'https://relay.example.com',
      networkKind: 'cellular',
      directFastPing: async () => ({ ok: false, rttMs: 800, error: 'timeout' }),
      negotiateRelay: async () => ({
        reachable: true,
        targetOnline: true,
        relayUrl: 'https://relay.example.com',
        freshEndpoints: [
          { path: 'lan', url: 'http://192.168.1.10:8765' },
          { path: 'tailscale', url: 'http://100.77.11.8:8765' },
          { path: 'relay', url: 'wss://relay.example.com/ws/client' },
        ],
      }),
    });

    expect(result.winner).toBe('relay-negotiated');
    if (result.winner === 'relay-negotiated') {
      expect(result.freshEndpoints.map((e) => e.path)).toEqual(['tailscale', 'relay']);
    }
  });

  it('fails fast with target-offline when Relay reports the daemon is offline instead of blind-probing', async () => {
    const result = await runParallelRecoveryPreflight({
      directBaseUrl: 'http://192.168.1.10:8765',
      relayBaseUrl: 'https://relay.example.com',
      directFastPing: async () => ({ ok: false, rttMs: 50, error: 'ECONNREFUSED' }),
      negotiateRelay: async () => ({
        reachable: true,
        targetOnline: false,
        freshEndpoints: [],
      }),
    });

    expect(result).toMatchObject({
      winner: 'failed',
      reason: 'target-offline',
    });
  });
});
