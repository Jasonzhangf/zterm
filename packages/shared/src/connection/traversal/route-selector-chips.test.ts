import { describe, expect, it } from 'vitest';
import { TraversalRouteHealthCache } from './route-health-cache';
import { selectBestTraversalRoute } from './route-selector';
import type { TraversalPlanCandidate } from './types';

const candidates: TraversalPlanCandidate[] = [
  {
    id: 'direct:lan',
    kind: 'ws',
    path: 'lan',
    endpoint: '192.168.1.20:3333',
    url: 'ws://192.168.1.20:3333',
  },
  {
    id: 'rtc-direct:daemon-a',
    kind: 'rtc',
    path: 'rtc-direct',
    endpoint: 'rtc-direct:daemon-a',
    signalUrl: 'wss://relay.example.com/ws/client?hostId=daemon-a',
    iceServers: [],
    iceTransportPolicy: 'all',
  },
  {
    id: 'direct:tailscale',
    kind: 'ws',
    path: 'tailscale',
    endpoint: 'mac.tailnet.ts.net:3333',
    url: 'ws://mac.tailnet.ts.net:3333',
  },
];

describe('traversal route selector chips', () => {
  it('selects the input candidate object and applies default priority', () => {
    const selection = selectBestTraversalRoute({ candidates: [candidates[2]!, candidates[0]!] });
    expect(selection.selected).toBe(candidates[0]);
    expect(selection.diagnostics.map((item) => item.path)).toEqual(['tailscale', 'lan']);
  });

  it('evaluates health cost in wasm and preserves the cache record on diagnostics', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const scope = { accountId: 'u1', daemonHostId: 'daemon-a' };
    const failedRecord = cache.recordFailure(scope, candidates[0]!, 'LAN endpoint unreachable');
    const selection = selectBestTraversalRoute({
      candidates: [candidates[0]!, candidates[2]!],
      healthCache: cache,
      scope,
    });
    expect(selection.selected).toBe(candidates[2]);
    const lan = selection.diagnostics.find((item) => item.candidateId === 'direct:lan');
    expect(lan).toMatchObject({
      selectable: false,
      healthCost: 500,
      reasons: [
        'path-cost:0',
        'priority:0',
        'health-cost:500',
        'health:failure:LAN endpoint unreachable',
      ],
    });
    expect(lan?.health).toBe(failedRecord);
  });

  it('skips LAN on cellular when another route exists', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const selection = selectBestTraversalRoute({
      candidates,
      healthCache: cache,
      scope: { accountId: 'u1', daemonHostId: 'daemon-cellular' },
      networkKind: 'cellular',
    });
    expect(selection.selected).toBe(candidates[1]);
  });

  it('uses measured route scores inside the single wasm policy decision', () => {
    const selection = selectBestTraversalRoute({
      candidates,
      measuredRoutes: {
        'direct:lan': {
          measuredGoodputKbps: 100,
          lossPct: 5,
          rttMs: 200,
          probeAgeMs: 1000,
          reachable: true,
        },
        'direct:tailscale': {
          measuredGoodputKbps: 20_000,
          lossPct: 0,
          rttMs: 20,
          probeAgeMs: 1000,
          reachable: true,
        },
      },
    });
    expect(selection.selected).toBe(candidates[2]);
  });

  it('ignores unreachable measured routes and falls back to the normal policy selection', () => {
    const selection = selectBestTraversalRoute({
      candidates,
      measuredRoutes: {
        'direct:lan': {
          measuredGoodputKbps: 100,
          lossPct: 0,
          rttMs: 200,
          probeAgeMs: 1000,
          reachable: true,
        },
        'direct:tailscale': {
          measuredGoodputKbps: 20_000,
          lossPct: 0,
          rttMs: 20,
          probeAgeMs: 1000,
          reachable: false,
        },
      },
    });
    expect(selection.selected).toBe(candidates[0]);
  });
});