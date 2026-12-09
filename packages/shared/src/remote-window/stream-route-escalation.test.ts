import { describe, expect, it } from 'vitest';
import {
  listStreamRouteEscalationSteps,
  resolveStreamRouteEscalationStep,
} from './stream-route-escalation';

describe('stream-route-escalation', () => {
  it('exhausts auto -> transport-reconnect+auto -> extended-auto before last-resort relay-only', () => {
    const steps = listStreamRouteEscalationSteps('auto');
    expect(steps.map((s) => ({
      policy: s.iceTransportPolicy,
      route: s.effectiveRoutePolicy,
      reconnect: s.reconnectControlTransport,
    }))).toEqual([
      { policy: 'all', route: 'auto', reconnect: false },
      { policy: 'all', route: 'auto', reconnect: true },
      { policy: 'all', route: 'auto', reconnect: false },
      { policy: 'relay', route: 'relay-only', reconnect: false },
      { policy: 'relay', route: 'relay-only', reconnect: true },
    ]);
    expect(resolveStreamRouteEscalationStep(steps.length, 'auto')).toBeNull();
  });

  it('never strips LAN/direct candidates on the first retry during transient daemon restarts', () => {
    const step0 = resolveStreamRouteEscalationStep(0, 'auto')!;
    const step1 = resolveStreamRouteEscalationStep(1, 'auto')!;
    expect(step0.offerTimeoutMs).toBeLessThanOrEqual(4_000);
    expect(step0.watchdogTimeoutMs).toBeLessThanOrEqual(6_000);
    expect(step1.iceTransportPolicy).toBe('all');
    expect(step1.effectiveRoutePolicy).toBe('auto');
    expect(step1.reconnectControlTransport).toBe(true);
  });

  it('honors explicit relay-only and direct-only policies while still escalating transport reconnect', () => {
    const relaySteps = listStreamRouteEscalationSteps('relay-only');
    expect(relaySteps.every((s) => s.iceTransportPolicy === 'relay')).toBe(true);
    expect(relaySteps.some((s) => s.reconnectControlTransport)).toBe(true);

    const directSteps = listStreamRouteEscalationSteps('direct-only');
    expect(directSteps.every((s) => s.effectiveRoutePolicy === 'direct-only')).toBe(true);
    expect(directSteps.some((s) => s.reconnectControlTransport)).toBe(true);
  });
});
