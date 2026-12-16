import { describe, expect, it } from 'vitest';
import { createInitialNetworkRouteMemory } from './network-route-fsm';
import {
  NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS,
  NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT,
  NETWORK_ROUTE_ICE_POLICY_CHIPS,
  NETWORK_ROUTE_ICE_POLICY_TABLE,
  NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS,
  NETWORK_ROUTE_PATH_CLASSIFY_TABLE,
  NETWORK_ROUTE_TRANSITION_PLAN_CHIPS,
  NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT,
} from './network-route-fsm-chips';

describe('Wave 10D network-route-fsm compile-time CompositeChips', () => {
  it('projects ICE transport policy and effective policy across manual and auto-fallback states', () => {
    expect(
      NETWORK_ROUTE_ICE_POLICY_CHIPS.run(NETWORK_ROUTE_ICE_POLICY_TABLE, {
        state: 'IDLE',
        userPolicy: 'relay-only',
      }),
    ).toEqual({
      mode: 'relay-by-user-policy',
      iceTransportPolicy: 'relay',
      effectivePolicy: 'relay-only',
    });

    expect(
      NETWORK_ROUTE_ICE_POLICY_CHIPS.run(NETWORK_ROUTE_ICE_POLICY_TABLE, {
        state: 'FALLBACK_RELAY',
        userPolicy: 'auto',
      }),
    ).toEqual({
      mode: 'relay-by-auto-fallback',
      iceTransportPolicy: 'relay',
      effectivePolicy: 'relay-only',
    });

    expect(
      NETWORK_ROUTE_ICE_POLICY_CHIPS.run(NETWORK_ROUTE_ICE_POLICY_TABLE, {
        state: 'CONNECTED_DIRECT',
        userPolicy: 'auto',
      }),
    ).toEqual({
      mode: 'all-candidates-auto',
      iceTransportPolicy: 'all',
      effectivePolicy: 'auto',
    });
  });

  it('classifies relay, tailscale, lan, and p2p path labels deterministically', () => {
    expect(NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS.run(NETWORK_ROUTE_PATH_CLASSIFY_TABLE, 'TURN Relay Edge')).toBe('relay');
    expect(NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS.run(NETWORK_ROUTE_PATH_CLASSIFY_TABLE, '100.88.12.4:9443')).toBe('tailscale');
    expect(NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS.run(NETWORK_ROUTE_PATH_CLASSIFY_TABLE, '192.168.50.10')).toBe('lan');
    expect(NETWORK_ROUTE_PATH_LABEL_CLASSIFY_CHIPS.run(NETWORK_ROUTE_PATH_CLASSIFY_TABLE, '203.0.113.42')).toBe('p2p');
  });

  it('projects transition plans and ranks available route candidates with EWMA score adjustments', () => {
    const baseMem = createInitialNetworkRouteMemory('auto', 1000);
    const refused = NETWORK_ROUTE_TRANSITION_PLAN_CHIPS.run(NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT, {
      fromState: 'IDLE',
      eventType: 'USER_STOP',
      matched: true,
      refusedReason: 'already IDLE',
      reducedMemory: baseMem,
    });
    expect(refused).toEqual({ ok: false, reason: 'already IDLE' });

    const relayPlan = NETWORK_ROUTE_TRANSITION_PLAN_CHIPS.run(NETWORK_ROUTE_TRANSITION_PLAN_COLD_SLOT, {
      fromState: 'PROBING_DIRECT_FIRST',
      eventType: 'ICE_FAILED',
      matched: true,
      reducedMemory: { ...baseMem, state: 'FALLBACK_RELAY' },
      firstAction: { restartStream: true, retryDelayMs: 250, reason: 'fallback to relay' },
    });
    expect(relayPlan.ok).toBe(true);
    if (relayPlan.ok) {
      expect(relayPlan.plan.iceTransportPolicy).toBe('relay');
      expect(relayPlan.plan.offerTimeoutMs).toBe(5_000);
      expect(relayPlan.plan.watchdogTimeoutMs).toBe(8_000);
    }

    const best = NETWORK_ROUTE_CANDIDATE_SELECTION_CHIPS.run(NETWORK_ROUTE_CANDIDATE_SELECTION_COLD_SLOT, {
      pathScores: {
        lan: { ewmaRttMs: 4, ewmaLossPct: 0, bandwidthBps: 50_000_000, lastOkAtMs: 1000, lastFailAtMs: 0 },
      },
      candidates: [
        { id: 'relay-1', kind: 'relay', rttMs: 35, lossPct: 0, available: true },
        { id: 'lan-1', kind: 'lan', rttMs: 3, lossPct: 0, available: true },
      ],
    });
    expect(best?.id).toBe('lan-1');
  });
});
