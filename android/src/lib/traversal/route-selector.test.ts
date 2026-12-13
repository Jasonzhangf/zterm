import { describe, expect, it } from 'vitest';
import { rankTraversalCandidates } from '@zterm/shared';
import { TraversalRouteHealthCache } from './route-health-cache';
import { selectBestTraversalRoute } from './route-selector';
import { DEFAULT_TRAVERSAL_PATH_PRIORITY } from '../bridge-settings';
import type { TraversalPlanCandidate, TraversalResolvedPath } from './types';

const candidates = [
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
  {
    id: 'direct:ipv4',
    kind: 'ws',
    path: 'ipv4',
    endpoint: '203.0.113.10:3333',
    url: 'ws://203.0.113.10:3333',
  },
  {
    id: 'relay-rtc:daemon-a',
    kind: 'rtc',
    path: 'rtc-relay',
    endpoint: 'relay',
    signalUrl: 'wss://relay.example.com/ws/client?hostId=daemon-a',
    iceServers: [],
    iceTransportPolicy: 'relay',
  },
] satisfies TraversalPlanCandidate[];

describe('selectBestTraversalRoute', () => {
  const ipv6 = {
    id: 'direct:ipv6',
    kind: 'ws',
    path: 'ipv6',
    endpoint: '[2001:db8::1]:3333',
    url: 'ws://[2001:db8::1]:3333',
  } satisfies TraversalPlanCandidate;

  it.each([
    {
      name: 'default full pool',
      priority: undefined,
      expected: ['lan', 'rtc-direct', 'tailscale', 'rtc-relay', 'ipv4', 'ipv6'],
    },
    {
      name: 'partial priority with separated address families',
      priority: ['ipv6', 'rtc-relay', 'ipv4', 'ipv6'],
      expected: ['ipv6', 'ipv4', 'rtc-relay', 'lan', 'rtc-direct', 'tailscale'],
    },
  ] satisfies Array<{ name: string; priority?: TraversalResolvedPath[]; expected: TraversalResolvedPath[] }>)(
    'ranks and selects the same unknown routes in order for $name',
    ({ priority, expected }) => {
      let pool = [ipv6, ...candidates];
      const ranked = rankTraversalCandidates(pool, priority);
      for (const path of expected) {
        const { selected } = selectBestTraversalRoute({ candidates: pool, traversalPathPriority: priority });
        expect(selected?.path).toBe(path);
        pool = pool.filter((item) => item !== selected);
      }
      expect(ranked.map((item) => item.path)).toEqual(expected);
    },
  );

  it.each([
    [29, 21, 'ipv4', 'ipv6'], [1400, 1100, 'ipv4', 'ipv6'],
    [20, 20, 'ipv6', 'ipv6'], [undefined, 22, 'ipv4', 'ipv6'], [21, 29, 'ipv6', 'ipv4'],
  ] as const)('agrees on successful siblings %s / %s with %s first', (v4, v6, first, expected) => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const pool = [candidates[3]!, ipv6];
    const scope = { daemonHostId: `rtt-${v4}-${v6}-${first}` };
    cache.recordSuccess(scope, pool[0]!, v4);
    cache.recordSuccess(scope, ipv6, v6);
    const ranked = rankTraversalCandidates(pool.map(c => ({
      ...c, reachability: 'reachable' as const, rttMs: c.path === 'ipv4' ? v4 : v6,
    })), [first]);
    expect(ranked[0]?.path).toBe(expected);
    expect(selectBestTraversalRoute({ candidates: pool, traversalPathPriority: [first], healthCache: cache, scope }).selected?.path).toBe(expected);
  });

  it('uses one address tier and prefers a faster healthy sibling over the configured family', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const pool = [ipv6, candidates[3]!];
    cache.recordSuccess({}, ipv6, 120);
    cache.recordSuccess({}, candidates[3]!, 20);
    const selection = selectBestTraversalRoute({
      candidates: pool,
      traversalPathPriority: ['ipv6'],
      healthCache: cache,
    });
    expect(selection.diagnostics.map((item) => item.tierCost)).toEqual([0, 0]);
    expect(selection.selected?.path).toBe('ipv4');
  });

  it('keeps a relay-only pool even when direct paths have higher priority', () => {
    const relay = candidates[4]!;
    expect(rankTraversalCandidates([relay])).toEqual([relay]);
    expect(selectBestTraversalRoute({ candidates: [relay] }).selected).toBe(relay);
  });

  it('orders default Auto route priority as LAN -> rtc-direct -> Tailscale -> rtc-relay -> IPv4 -> IPv6', () => {
    expect(DEFAULT_TRAVERSAL_PATH_PRIORITY).toEqual([
      'lan',
      'rtc-direct',
      'tailscale',
      'rtc-relay',
      'ipv4',
      'ipv6',
    ]);

    const selection = selectBestTraversalRoute({
      candidates: [
        candidates[4]!,
        candidates[2]!,
      ],
    });

    expect(selection.selected).toMatchObject({ id: 'direct:tailscale', path: 'tailscale' });
  });

  it('defaults Auto selection to RTC direct before Tailscale and Relay when no LAN or direct IPv6/IPv4 route exists', () => {
    const selection = selectBestTraversalRoute({
      candidates: [
        candidates[4]!,
        candidates[1]!,
        candidates[2]!,
      ],
    });

    expect(selection.selected).toMatchObject({ id: 'rtc-direct:daemon-a', path: 'rtc-direct' });
    expect(new Set(selection.diagnostics.map((item) => item.path))).toEqual(new Set([
      'tailscale',
      'rtc-direct',
      'rtc-relay',
    ]));
  });

  it('prioritizes a LAN candidate over remote routes', () => {
    const selection = selectBestTraversalRoute({
      candidates,
    });

    expect(selection.selected).toMatchObject({ id: 'direct:lan', path: 'lan' });
  });

  it('selects Tailscale after the LAN candidate records an ordinary reachability failure', () => {
    const cache = new TraversalRouteHealthCache();
    const scope = { accountId: 'u1', daemonHostId: 'daemon-a' };
    cache.recordFailure(scope, candidates[0], 'LAN endpoint unreachable');

    const selection = selectBestTraversalRoute({
      candidates: [candidates[0], candidates[2]],
      healthCache: cache,
      scope,
    });

    expect(selection.selected).toMatchObject({ id: 'direct:tailscale', path: 'tailscale' });
    expect(selection.diagnostics.find((item) => item.candidateId === 'direct:lan')).toMatchObject({
      selectable: false,
      health: { status: 'failure', error: 'LAN endpoint unreachable' },
    });
    expect(selection.diagnostics.find((item) => item.candidateId === 'direct:tailscale')).toMatchObject({
      selectable: true,
    });
  });

  it('selects rtc-direct before Tailscale, Relay, and IPv4 by default', () => {
    const selection = selectBestTraversalRoute({
      candidates: candidates.filter((candidate) => candidate.id !== 'direct:lan'),
    });

    expect(selection.selected).toMatchObject({ id: 'rtc-direct:daemon-a', path: 'rtc-direct' });
    expect(selection.diagnostics.find((item) => item.candidateId === 'rtc-direct:daemon-a')?.reasons).toContain('health:unknown');
  });

  it('uses a recent successful rtc-direct lease before probing healthy Tailscale', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    cache.recordSuccess({ accountId: 'u1', daemonHostId: 'daemon-a' }, candidates[1], 35);

    const selection = selectBestTraversalRoute({
      candidates: candidates.filter((candidate) => candidate.id !== 'direct:lan'),
      healthCache: cache,
      scope: { accountId: 'u1', daemonHostId: 'daemon-a' },
      traversalPathPriority: ['rtc-direct', 'tailscale', 'ipv6', 'ipv4', 'rtc-relay'],
    });

    expect(selection.selected).toMatchObject({ id: 'rtc-direct:daemon-a', path: 'rtc-direct' });
    expect(selection.diagnostics.find((item) => item.candidateId === 'rtc-direct:daemon-a')).toMatchObject({
      selectable: true,
      health: { status: 'success', rttMs: 35 },
    });
  });

  it('rejects fresh unreachable and auth-failed candidates instead of treating relay as hidden fallback', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const nonLanCandidates = candidates.filter((candidate) => candidate.id !== 'direct:lan');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[0], 'timeout');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[1], 'timeout');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[2], '401 unauthorized', { authFailure: true });
    cache.recordSuccess({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[3], 180);

    const selection = selectBestTraversalRoute({
      candidates: nonLanCandidates,
      healthCache: cache,
      scope: { accountId: 'u1', daemonHostId: 'daemon-a' },
    });

    expect(selection.selected).toMatchObject({ id: 'relay-rtc:daemon-a', path: 'rtc-relay' });
    expect(selection.diagnostics.find((item) => item.candidateId === 'direct:tailscale')).toMatchObject({
      selectable: false,
    });
    expect(selection.diagnostics.find((item) => item.candidateId === 'direct:ipv4')).toMatchObject({
      selectable: false,
      health: { status: 'auth-failure' },
    });
  });

  it('expires stale Tailscale failure and lets direct be probed by policy score', () => {
    let now = 1000;
    const cache = new TraversalRouteHealthCache({ ttlMs: 50, now: () => now });
    const nonLanCandidates = candidates.filter((candidate) => candidate.id !== 'direct:lan');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, candidates[2], 'timeout');
    cache.recordSuccess({ accountId: 'u1', daemonHostId: 'daemon-a' }, candidates[1], 200);

    now = 1060;
    const selection = selectBestTraversalRoute({
      candidates: nonLanCandidates,
      healthCache: cache,
      scope: { accountId: 'u1', daemonHostId: 'daemon-a' },
      traversalPathPriority: ['rtc-direct', 'tailscale', 'ipv6', 'ipv4', 'rtc-relay'],
    });

    expect(selection.selected).toMatchObject({ id: 'rtc-direct:daemon-a', path: 'rtc-direct' });
    expect(selection.diagnostics.find((item) => item.candidateId === 'direct:tailscale')?.reasons).toContain('health:unknown');
  });

  it('keeps a healthy Tailscale tier ahead of a successful relay lease', () => {
    let now = 1000;
    const cache = new TraversalRouteHealthCache({
      ttlMs: 5 * 60_000,
      now: () => now,
    });
    const tailscale = candidates[2]!;
    const relay = candidates[4]!;
    const scope = { accountId: 'u1', daemonHostId: 'daemon-a' };
    cache.recordSuccess(scope, relay, 150);

    // A recent relay success is a tie-breaker inside its own tier only; it
    // must not promote relay above a healthy Tailscale tier.
    expect(selectBestTraversalRoute({
      candidates: [tailscale, relay],
      healthCache: cache,
      scope,
    }).selected).toMatchObject({ id: 'direct:tailscale' });

    now = 1500;
    const stillTailscale = selectBestTraversalRoute({
      candidates: [tailscale, relay],
      healthCache: cache,
      scope,
    });
    expect(stillTailscale.selected).toMatchObject({ id: 'direct:tailscale' });

    now = 2001;
    const recoveredSelection = selectBestTraversalRoute({
      candidates: [tailscale, relay],
      healthCache: cache,
      scope,
    });

    expect(recoveredSelection.selected).toMatchObject({ id: 'direct:tailscale' });
    expect(recoveredSelection.diagnostics.find((item) => item.candidateId === 'direct:tailscale')).toMatchObject({
      selectable: true,
    });

    cache.recordFailure(scope, tailscale, 'network changed');
    const nextSelection = selectBestTraversalRoute({
      candidates: [tailscale, relay],
      healthCache: cache,
      scope,
    });
    expect(nextSelection.selected).toMatchObject({ id: 'relay-rtc:daemon-a' });
  });

  it('reprobes the least-bad candidate when every route is currently unhealthy', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const nonLanCandidates = candidates.filter((candidate) => candidate.id !== 'direct:lan');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[0], 'timeout');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[1], 'timeout');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[2], 'timeout');
    cache.recordFailure({ accountId: 'u1', daemonHostId: 'daemon-a' }, nonLanCandidates[3], 'timeout');

    const selection = selectBestTraversalRoute({
      candidates: nonLanCandidates,
      healthCache: cache,
      scope: { accountId: 'u1', daemonHostId: 'daemon-a' },
      traversalPathPriority: ['tailscale', 'ipv4', 'rtc-relay'],
    });

    expect(selection.selected).toMatchObject({ id: 'direct:tailscale', path: 'tailscale' });
    expect(selection.diagnostics.every((item) => item.selectable === false)).toBe(true);
    expect(selection.diagnostics.find((item) => item.candidateId === 'rtc-direct:daemon-a')).toMatchObject({
      health: { status: 'failure', error: 'timeout' },
    });
  });

  it('keeps UDP direct ahead of Tailscale when neither route has a reusable lease', () => {
    const selection = selectBestTraversalRoute({
      candidates: candidates.filter((candidate) => candidate.id !== 'direct:lan' && candidate.id !== 'direct:ipv4'),
    });

    expect(selection.selected).toMatchObject({ id: 'rtc-direct:daemon-a', path: 'rtc-direct' });
  });

  it('uses a recent Tailscale lease instead of a lower tier when higher tiers are unavailable', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const tailscaleAndRelayCandidates = [candidates[2]!, candidates[4]!];
    cache.recordSuccess({ accountId: 'u1', daemonHostId: 'daemon-a' }, candidates[2], 80);

    const selection = selectBestTraversalRoute({
      candidates: tailscaleAndRelayCandidates,
      healthCache: cache,
      scope: { accountId: 'u1', daemonHostId: 'daemon-a' },
    });

    expect(selection.selected).toMatchObject({ id: 'direct:tailscale', path: 'tailscale' });
    expect(selection.selected?.path).not.toBe('rtc-relay');
  });

  it('orders same-tier successes with rtt > 100 by floored rttMs/10', () => {
    const cache = new TraversalRouteHealthCache({ now: () => 1000 });
    const scope = { accountId: 'u1', daemonHostId: 'daemon-a' };
    const slow: TraversalPlanCandidate = {
      id: 'direct:tailscale:slow',
      kind: 'ws',
      path: 'tailscale',
      endpoint: 'slow.tailnet.ts.net:3333',
      url: 'ws://slow.tailnet.ts.net:3333',
    };
    const fast: TraversalPlanCandidate = {
      ...candidates[2]!,
      id: 'direct:tailscale:fast',
    };
    cache.recordSuccess(scope, slow, 250);
    cache.recordSuccess(scope, fast, 150);

    const selection = selectBestTraversalRoute({
      candidates: [slow, fast],
      healthCache: cache,
      scope,
    });

    expect(selection.selected).toMatchObject({ id: 'direct:tailscale:fast', path: 'tailscale' });
    const diagnostics = Object.fromEntries(
      selection.diagnostics.map((item) => [item.candidateId, item]),
    );
    expect(diagnostics['direct:tailscale:fast']?.healthCost).toBe(-985);
    expect(diagnostics['direct:tailscale:slow']?.healthCost).toBe(-975);
  });
});
