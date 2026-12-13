import { describe, expect, it } from 'vitest';
import {
  applyNetworkRouteEvent,
  classifyPathKindFromLabel,
  createInitialNetworkRouteMemory,
  deriveIceTransportPolicy,
  enabledNetworkRouteOperations,
  evaluateNetworkRouteTransition,
  NETWORK_ROUTE_CONSTANTS,
  rankTraversalCandidates,
  selectBestRouteCandidate,
} from './network-route-fsm';

describe('network-route-fsm operator', () => {
  it('never forces relay-only on daemon restart or control-plane drop', () => {
    let mem = createInitialNetworkRouteMemory('auto', 1_000);
    mem = applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    expect(mem.state).toBe('PROBING_DIRECT_FIRST');
    expect(deriveIceTransportPolicy(mem)).toBe('all');

    mem = applyNetworkRouteEvent(
      mem,
      { type: 'ICE_CONNECTED', path: { kind: 'lan', label: 'LAN 192.168.0.3 <-> 192.168.0.27', rttMs: 2 } },
      { nowMs: 1_200 },
    ).memory;
    expect(mem.state).toBe('CONNECTED_DIRECT');

    // Daemon restarts: control drop + offer timeout must stay in PROBING_DIRECT_FIRST (icePolicy=all)
    const r1 = applyNetworkRouteEvent(mem, { type: 'CONTROL_DROP', reason: 'daemon restart' }, { nowMs: 5_000 });
    expect(r1.plan?.nextState).toBe('PROBING_DIRECT_FIRST');
    expect(r1.plan?.iceTransportPolicy).toBe('all');
    expect(r1.plan?.reconnectControlTransport).toBe(true);

    const r2 = applyNetworkRouteEvent(r1.memory, { type: 'OFFER_TIMEOUT' }, { nowMs: 9_000 });
    expect(r2.plan?.nextState).toBe('PROBING_DIRECT_FIRST');
    expect(r2.plan?.iceTransportPolicy).toBe('all');
  });

  it('only falls back to FALLBACK_RELAY after 3 direct ICE failures and always records enteredStateAtMs', () => {
    let mem = createInitialNetworkRouteMemory('auto', 1_000);
    mem = applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;

    const f1 = applyNetworkRouteEvent(mem, { type: 'ICE_FAILED' }, { nowMs: 2_000 });
    expect(f1.plan?.nextState).toBe('PROBING_DIRECT_FIRST');
    expect(f1.plan?.iceTransportPolicy).toBe('all');
    expect(f1.plan?.reconnectControlTransport).toBe(true);

    const f2 = applyNetworkRouteEvent(f1.memory, { type: 'ICE_FAILED' }, { nowMs: 4_000 });
    expect(f2.plan?.nextState).toBe('PROBING_DIRECT_FIRST');
    expect(f2.plan?.iceTransportPolicy).toBe('all');

    const f3 = applyNetworkRouteEvent(f2.memory, { type: 'ICE_FAILED' }, { nowMs: 6_000 });
    expect(f3.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(f3.plan?.iceTransportPolicy).toBe('relay');
    expect(f3.memory.enteredStateAtMs).toBe(6_000);
  });

  it('auto-recovers from FALLBACK_RELAY after 30s without requiring manual diagnostics, and confirms good direct switch', () => {
    let mem = createInitialNetworkRouteMemory('auto', 1_000);
    mem = applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    mem = applyNetworkRouteEvent(
      mem,
      { type: 'ICE_CONNECTED', path: { kind: 'relay', label: 'Relay TURN 159.75.134.56', rttMs: 90 } },
      { nowMs: 2_000 },
    ).memory;
    expect(mem.state).toBe('FALLBACK_RELAY');
    expect(mem.enteredStateAtMs).toBe(2_000);

    // Before 30s: autoRecoverToDirect disabled
    const opsEarly = enabledNetworkRouteOperations(mem, { nowMs: 20_000 });
    expect(opsEarly.find((o) => o.op === 'autoRecoverToDirect')?.enabled).toBe(false);

    // At 32s (30s elapsed): keep-alive first — live moving Relay stream (bandwidthBps > 0) stays alive!
    const keepAlive = applyNetworkRouteEvent(
      mem,
      { type: 'TELEMETRY_SAMPLE', rttMs: 90, lossPct: 2, bandwidthBps: 4_000_000, routeDegraded: false },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS },
    );
    expect(keepAlive.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(keepAlive.plan?.restartStream).toBe(false);

    // Only when Relay media stalls (bandwidthBps === 0) after 30s does it probe direct
    const rec = applyNetworkRouteEvent(
      keepAlive.memory,
      { type: 'TELEMETRY_SAMPLE', rttMs: 90, lossPct: 2, bandwidthBps: 0, routeDegraded: true },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS + 1_000 },
    );
    expect(rec.plan?.nextState).toBe('RECOVERY_PROBING');
    expect(rec.plan?.iceTransportPolicy).toBe('all');
    expect(rec.plan?.restartStream).toBe(true);
    expect(rec.memory.postSwitchGuard).not.toBeNull();

    // High RTT on direct while still flowing (290 kbps, 4581ms RTT) stays alive instead of tearing down
    let directLive = applyNetworkRouteEvent(
      createInitialNetworkRouteMemory('auto', 1_000),
      { type: 'USER_START' },
      { nowMs: 1_000 },
    ).memory;
    directLive = applyNetworkRouteEvent(
      directLive,
      { type: 'ICE_CONNECTED', path: { kind: 'tailscale', label: 'Tailscale 100.86.84.63', rttMs: 30 } },
      { nowMs: 2_000 },
    ).memory;
    for (let i = 0; i < 10; i += 1) {
      const tick = applyNetworkRouteEvent(
        directLive,
        { type: 'TELEMETRY_SAMPLE', rttMs: 4_581, lossPct: 0, bandwidthBps: 290_000, routeDegraded: true },
        { nowMs: 3_000 + i * 2_000 },
      );
      expect(tick.plan?.nextState).toBe('CONNECTED_DIRECT');
      expect(tick.plan?.restartStream).toBe(false);
      directLive = tick.memory;
    }

    // Direct LAN connects -> enters POST_SWITCH_VERIFY
    const conn = applyNetworkRouteEvent(
      rec.memory,
      { type: 'ICE_CONNECTED', path: { kind: 'lan', label: 'LAN 192.168.0.3 <-> 192.168.0.27', rttMs: 2 } },
      { nowMs: 33_000 },
    );
    expect(conn.plan?.nextState).toBe('POST_SWITCH_VERIFY');

    // Good telemetry after observation window confirms CONNECTED_DIRECT
    let verified = conn.memory;
    for (let i = 0; i < 6; i += 1) {
      verified = applyNetworkRouteEvent(
        verified,
        { type: 'TELEMETRY_SAMPLE', rttMs: 2, lossPct: 0, bandwidthBps: 18_000_000, routeDegraded: false },
        { nowMs: 36_000 + i * 3_000 },
      ).memory;
    }
    expect(verified.state).toBe('CONNECTED_DIRECT');
    expect(verified.postSwitchGuard).toBeNull();
  });

  it('refuses illegal transitions with zero state mutation and locks manual policy', () => {
    const idle = createInitialNetworkRouteMemory('auto', 1_000);
    const refused = evaluateNetworkRouteTransition(idle, { type: 'USER_STOP' }, { nowMs: 1_500 });
    expect(refused.ok).toBe(false);

    const folded = applyNetworkRouteEvent(idle, { type: 'USER_STOP' }, { nowMs: 1_500 });
    expect(folded.memory).toBe(idle);
    expect(folded.refusedReason).toBeTruthy();

    let manual = applyNetworkRouteEvent(idle, { type: 'USER_START', policy: 'lan-direct' }, { nowMs: 2_000 }).memory;
    expect(manual.state).toBe('MANUAL_LOCKED');
    const ops = enabledNetworkRouteOperations(manual, { nowMs: 60_000 });
    expect(ops.find((o) => o.op === 'autoFallbackToRelay')?.enabled).toBe(false);
    expect(ops.find((o) => o.op === 'autoRecoverToDirect')?.enabled).toBe(false);
  });

  it('ranks candidates LAN > P2P > Tailscale > Relay and classifies labels accurately', () => {
    const mem = createInitialNetworkRouteMemory('auto', 1_000);
    const best = selectBestRouteCandidate(mem, [
      { id: 'relay', kind: 'relay', rttMs: 40, lossPct: 0, available: true },
      { id: 'ts', kind: 'tailscale', rttMs: 20, lossPct: 0, available: true },
      { id: 'p2p', kind: 'p2p', rttMs: 15, lossPct: 0, available: true },
      { id: 'lan', kind: 'lan', rttMs: 2, lossPct: 0, available: true },
    ]);
    expect(best?.id).toBe('lan');
    expect(classifyPathKindFromLabel('Tailscale · 100.86.84.63 -> 100.66.1.82')).toBe('tailscale');
    expect(classifyPathKindFromLabel('LAN 192.168.0.3 <-> 192.168.0.27')).toBe('lan');
    expect(classifyPathKindFromLabel('Relay (TURN) 159.75.134.56')).toBe('relay');
  });

  it('rankTraversalCandidates puts reachable Tailscale ahead of unreachable LAN and respects static priority table', () => {
    const offLan = rankTraversalCandidates([
      { id: 'lan', path: 'lan', host: '192.168.0.3', reachability: 'unreachable', rttMs: 3509 },
      { id: 'relay', path: 'rtc-relay', host: 'relay', reachability: 'reachable', rttMs: 83 },
      { id: 'ts', path: 'tailscale', host: '100.66.1.82', reachability: 'reachable', rttMs: 190 },
      { id: 'p2p', path: 'rtc-direct', host: 'p2p', reachability: 'unknown', rttMs: null },
    ]);
    expect(offLan.map((c) => c.path)).toEqual(['tailscale', 'rtc-relay', 'rtc-direct', 'lan']);

    const sameReachability = rankTraversalCandidates([
      { id: 'relay', path: 'rtc-relay', host: 'relay', reachability: 'unknown', rttMs: null },
      { id: 'ts', path: 'tailscale', host: '100.66.1.82', reachability: 'unknown', rttMs: null },
      { id: 'p2p', path: 'rtc-direct', host: 'p2p', reachability: 'unknown', rttMs: null },
      { id: 'lan', path: 'lan', host: '192.168.0.3', reachability: 'unknown', rttMs: null },
    ]);
    expect(sameReachability.map((c) => c.path)).toEqual(['lan', 'rtc-direct', 'tailscale', 'rtc-relay']);
  });

  it('keeps a direct pool intact and compares RTT within the dual-stack tier', () => {
    const ranked = rankTraversalCandidates([
      { id: 'v6', path: 'ipv6', rttMs: 90 },
      { id: 'v4', path: 'ipv4', rttMs: 20 },
      { id: 'ts', path: 'tailscale', rttMs: 150 },
    ], ['rtc-relay', 'ipv6']);
    expect(ranked.map((item) => item.id)).toEqual(['v4', 'v6', 'ts']);
  });

  it('immediately falls back to FALLBACK_RELAY when an active Tailscale stream drops with ICE_FAILED', () => {
    let mem = createInitialNetworkRouteMemory('auto', 1_000);
    mem = applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    mem = applyNetworkRouteEvent(
      mem,
      { type: 'ICE_CONNECTED', path: { kind: 'tailscale', label: 'Tailscale 100.66.1.82 <-> 100.86.84.63', rttMs: 60 } },
      { nowMs: 2_000 },
    ).memory;
    expect(mem.state).toBe('CONNECTED_DIRECT');

    const res = applyNetworkRouteEvent(mem, { type: 'ICE_FAILED', reason: 'DERP dropped' }, { nowMs: 10_000 });
    expect(res.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(res.plan?.iceTransportPolicy).toBe('relay');
    expect(res.plan?.restartStream).toBe(true);
    expect(res.plan?.reconnectControlTransport).toBe(false);
  });
});
