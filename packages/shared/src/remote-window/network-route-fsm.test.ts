import { describe, expect, it } from 'vitest';
import {
  applyNetworkRouteEvent,
  classifyPathKindFromLabel,
  createInitialNetworkRouteMemory,
  deriveIceTransportPolicy,
  enabledNetworkRouteOperations,
  evaluateMediaStallRecovery,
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

  it('only falls back to FALLBACK_RELAY after 2 direct ICE failures and always records enteredStateAtMs', () => {
    let mem = createInitialNetworkRouteMemory('auto', 1_000);
    mem = applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;

    const f1 = applyNetworkRouteEvent(mem, { type: 'ICE_FAILED' }, { nowMs: 2_000 });
    expect(f1.plan?.nextState).toBe('PROBING_DIRECT_FIRST');
    expect(f1.plan?.iceTransportPolicy).toBe('all');
    expect(f1.plan?.reconnectControlTransport).toBe(true);

    const f2 = applyNetworkRouteEvent(f1.memory, { type: 'ICE_FAILED' }, { nowMs: 4_000 });
    expect(f2.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(f2.plan?.iceTransportPolicy).toBe('relay');
    expect(f2.memory.enteredStateAtMs).toBe(4_000);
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

    // Static VFR screen on Relay (bandwidthBps: 0, mediaStalled: false) after 30s+ stays alive!
    const staticRelay = applyNetworkRouteEvent(
      keepAlive.memory,
      { type: 'TELEMETRY_SAMPLE', rttMs: 90, lossPct: 0, bandwidthBps: 0, routeDegraded: false, mediaStalled: false },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS + 500 },
    );
    expect(staticRelay.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(staticRelay.plan?.restartStream).toBe(false);

    // Only when Relay media stalls (bandwidthBps === 0 && mediaStalled === true) after 30s does it probe direct
    const rec = applyNetworkRouteEvent(
      staticRelay.memory,
      { type: 'TELEMETRY_SAMPLE', rttMs: 90, lossPct: 2, bandwidthBps: 0, routeDegraded: true, mediaStalled: true },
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

  it('MEDIA_STALL_RECOVERY_RULES escalates from compact keyframe to takeover reconnect even when partial downlink bandwidthBps > 0', () => {
    expect(evaluateMediaStallRecovery({ framesDecodedDelta: 1, pliDelta: 2, freezeDelta: 1, stalledTicks: 3 })).toEqual({
      action: 'ResetStall',
      nextStalledTicks: 0,
      mediaStalled: false,
    });
    expect(evaluateMediaStallRecovery({ framesDecodedDelta: 0, pliDelta: 0, freezeDelta: 0, stalledTicks: 2 })).toEqual({
      action: 'StaticVfrHealthy',
      nextStalledTicks: 0,
      mediaStalled: false,
    });
    expect(evaluateMediaStallRecovery({ framesDecodedDelta: 0, pliDelta: 1, freezeDelta: 0, stalledTicks: 0 })).toEqual({
      action: 'Observe',
      nextStalledTicks: 1,
      mediaStalled: false,
    });
    expect(evaluateMediaStallRecovery({ framesDecodedDelta: 0, pliDelta: 1, freezeDelta: 0, stalledTicks: 1 })).toEqual({
      action: 'RequestLowBitrateKeyframe',
      nextStalledTicks: 2,
      mediaStalled: true,
    });
    expect(evaluateMediaStallRecovery({ framesDecodedDelta: 0, pliDelta: 1, freezeDelta: 0, stalledTicks: 3 })).toEqual({
      action: 'ReconnectTakeover',
      nextStalledTicks: 4,
      mediaStalled: true,
    });

    let mem = createInitialNetworkRouteMemory('auto', 1_000);
    mem = applyNetworkRouteEvent(mem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    mem = applyNetworkRouteEvent(
      mem,
      { type: 'ICE_CONNECTED', path: { kind: 'tailscale', label: 'Tailscale 100.66.1.82 <-> 100.86.84.63', rttMs: 55 } },
      { nowMs: 2_000 },
    ).memory;
    expect(mem.state).toBe('CONNECTED_DIRECT');

    // Partial undecoded packets arrive (bandwidthBps = 250_000 > 0) while decoder is stalled -> MUST count as degraded stall!
    let cur = mem;
    for (let i = 1; i < NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD; i += 1) {
      const step = applyNetworkRouteEvent(
        cur,
        { type: 'TELEMETRY_SAMPLE', rttMs: 55, lossPct: 0, bandwidthBps: 250_000, routeDegraded: false, mediaStalled: true },
        { nowMs: 2_000 + i * 1_000 },
      );
      expect(step.memory.state).toBe('DEGRADED_OBSERVING');
      expect(step.memory.degradedStreak).toBe(i);
      cur = step.memory;
    }
    const triggered = applyNetworkRouteEvent(
      cur,
      { type: 'TELEMETRY_SAMPLE', rttMs: 55, lossPct: 0, bandwidthBps: 250_000, routeDegraded: false, mediaStalled: true },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.DEGRADED_STREAK_CONFIRM_THRESHOLD * 1_000 },
    );
    expect(triggered.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(triggered.plan?.restartStream).toBe(true);
  });

  it('NETWORK_CHANGED immediately re-upgrades FALLBACK_RELAY to RECOVERY_PROBING and resets FAILED_EXHAUSTED', () => {
    const idle = createInitialNetworkRouteMemory('auto', 1_000);
    expect(applyNetworkRouteEvent(idle, { type: 'NETWORK_CHANGED', reason: 'wifi' }, { nowMs: 1_100 }).refusedReason).toBeTruthy();

    let mem = applyNetworkRouteEvent(idle, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    mem = applyNetworkRouteEvent(
      mem,
      { type: 'ICE_CONNECTED', path: { kind: 'relay', label: 'Relay (TURN)', rttMs: 90 } },
      { nowMs: 2_000 },
    ).memory;
    expect(mem.state).toBe('FALLBACK_RELAY');

    const upgraded = applyNetworkRouteEvent(mem, { type: 'NETWORK_CHANGED', reason: 'wifi-joined' }, { nowMs: 3_000 });
    expect(upgraded.plan?.nextState).toBe('RECOVERY_PROBING');
    expect(upgraded.plan?.iceTransportPolicy).toBe('all');
    expect(upgraded.plan?.restartStream).toBe(true);
    expect(upgraded.plan?.retryDelayMs).toBe(100);
    expect(upgraded.memory.relayRecoveryCooldownUntilMs).toBe(0);

    const exhausted = {
      ...mem,
      state: 'FAILED_EXHAUSTED' as const,
      attemptInPhase: 3,
      relayRecoveryCooldownUntilMs: 99_999,
    };
    const reset = applyNetworkRouteEvent(exhausted, { type: 'NETWORK_CHANGED', reason: 'online' }, { nowMs: 4_000 });
    expect(reset.plan?.nextState).toBe('PROBING_DIRECT_FIRST');
    expect(reset.plan?.reconnectControlTransport).toBe(true);
    expect(reset.plan?.restartStream).toBe(true);
    expect(reset.memory.attemptInPhase).toBe(0);
    expect(reset.memory.relayRecoveryCooldownUntilMs).toBe(0);
  });

  it('recovers LAN host and degraded Relay with prior direct path back to RECOVERY_PROBING without stalling to zero bps', () => {
    let lanMem = createInitialNetworkRouteMemory('auto', 1_000);
    lanMem = applyNetworkRouteEvent(lanMem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    lanMem = applyNetworkRouteEvent(
      lanMem,
      { type: 'ICE_CONNECTED', path: { kind: 'relay', label: 'Relay (TURN)', rttMs: 20 } },
      { nowMs: 2_000 },
    ).memory;
    expect(lanMem.state).toBe('FALLBACK_RELAY');

    // LAN host still trickling bytes on Relay MUST probe back to LAN once cooldown elapses
    const lanProbe = applyNetworkRouteEvent(
      lanMem,
      { type: 'TELEMETRY_SAMPLE', rttMs: 20, lossPct: 0, bandwidthBps: 500_000, routeDegraded: false },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS, hostIsLan: true },
    );
    expect(lanProbe.plan?.nextState).toBe('RECOVERY_PROBING');
    expect(lanProbe.plan?.iceTransportPolicy).toBe('all');
    expect(lanProbe.plan?.restartStream).toBe(true);

    // Non-LAN host with prior Tailscale path experiencing loss >= 5% on Relay probes recovery
    let wanMem = createInitialNetworkRouteMemory('auto', 1_000);
    wanMem = applyNetworkRouteEvent(wanMem, { type: 'USER_START' }, { nowMs: 1_000 }).memory;
    wanMem = applyNetworkRouteEvent(
      wanMem,
      { type: 'ICE_CONNECTED', path: { kind: 'tailscale', label: 'Tailscale 100.86.84.63', rttMs: 25 } },
      { nowMs: 1_500 },
    ).memory;
    wanMem = applyNetworkRouteEvent(wanMem, { type: 'ICE_FAILED' }, { nowMs: 2_000 }).memory;
    expect(wanMem.state).toBe('FALLBACK_RELAY');

    // Healthy Relay stays put
    const healthyRelay = applyNetworkRouteEvent(
      wanMem,
      { type: 'TELEMETRY_SAMPLE', rttMs: 25, lossPct: 1, bandwidthBps: 2_000_000, routeDegraded: false },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS, hostIsLan: false },
    );
    expect(healthyRelay.plan?.nextState).toBe('FALLBACK_RELAY');
    expect(healthyRelay.plan?.restartStream).toBe(false);

    // Degraded/lossy Relay with prior direct path probes recovery
    const lossyRelay = applyNetworkRouteEvent(
      healthyRelay.memory,
      { type: 'TELEMETRY_SAMPLE', rttMs: 25, lossPct: 12, bandwidthBps: 500_000, routeDegraded: false },
      { nowMs: 2_000 + NETWORK_ROUTE_CONSTANTS.RELAY_RECOVERY_INTERVAL_MS + 1_000, hostIsLan: false },
    );
    expect(lossyRelay.plan?.nextState).toBe('RECOVERY_PROBING');
    expect(lossyRelay.plan?.restartStream).toBe(true);
  });
});
