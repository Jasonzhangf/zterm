import { describe, expect, it } from 'vitest';
import {
  TraversalRouteHealthCache,
  buildTraversalRouteHealthKey,
} from './route-health-cache';

type Candidate = Parameters<typeof buildTraversalRouteHealthKey>[1];

function candidate(id: string, endpoint = '10.0.0.2:8765'): Candidate {
  return { id, path: 'lan', endpoint } as unknown as Candidate;
}

describe('route-health-cache WASM policy', () => {
  it('builds legacy and generation-isolated keys', () => {
    expect(buildTraversalRouteHealthKey({ accountId: ' acct ' }, candidate('lan-1'))).toBe('acct::-::lan-1');
    expect(buildTraversalRouteHealthKey(
      { accountId: 'acct', daemonHostId: 'host', networkGeneration: 3.9 },
      candidate(''),
    )).toBe('acct::host::lan:10.0.0.2:8765::g3');
  });

  it('smooths RTT and applies failure TTL vs auth-failure TTL', () => {
    let now = 1_000;
    const cache = new TraversalRouteHealthCache({ now: () => now, ttlMs: 300_000 });
    const scope = { accountId: 'acct', daemonHostId: 'host', networkGeneration: 1 };
    const first = cache.recordSuccess(scope, candidate('lan-1'), 100);
    expect(first.rttMs).toBe(100);
    now = 2_000;
    const second = cache.recordSuccess(scope, candidate('lan-1'), 200);
    expect(second.rttMs).toBe(130);

    now = 3_001;
    cache.recordFailure(scope, candidate('lan-2'), ' temporary ');
    cache.recordFailure(scope, candidate('lan-3'), 'denied', { authFailure: true });
    now = 4_002;
    expect(cache.get(scope, candidate('lan-2'))).toBeNull();
    expect(cache.get(scope, candidate('lan-3'))?.status).toBe('auth-failure');
    expect(cache.list({ accountId: 'acct', daemonHostId: 'host' }).map((r) => r.key)).toEqual([
      'acct::host::lan-3::g1',
      'acct::host::lan-1::g1',
    ]);
  });
});
