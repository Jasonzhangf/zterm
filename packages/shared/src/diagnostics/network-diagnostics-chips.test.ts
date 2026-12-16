import { describe, expect, it } from 'vitest';
import {
  DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS,
  DIAGNOSTIC_DNS_TARGET_TABLE,
  DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS,
  DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
  DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS,
  DIAGNOSTIC_REPORT_UPLOAD_TABLE,
  DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS,
  DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
} from './network-diagnostics-chips';

describe('Wave 9D @zterm/shared 4-layer network diagnostics compile-time CompositeChip circuits', () => {
  it('compiles all 4 network diagnostics CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS,
      DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS,
      DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS,
      DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS,
    ];

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspected.execution.length).toBe(inspected.graph.nodes.length);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
    }
  });

  it('rolls up diagnostic layer statuses and classifies DNS targets', () => {
    const rollup = DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS.run(DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT, {
      layer: 'server',
      checks: [
        { id: 'c1', layer: 'server', label: 'A', status: 'pass', ok: true, rttMs: 12, detail: 'ok', testedAt: 1 },
        { id: 'c2', layer: 'server', label: 'B', status: 'warn', ok: false, rttMs: null, detail: 'warn', testedAt: 1 },
      ],
    });
    expect(rollup.status).toBe('warn');
    expect(rollup.passedCount).toBe(1);

    expect(
      DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS.run(DIAGNOSTIC_DNS_TARGET_TABLE, {
        url: '192.168.1.20:3333',
        hasCustomDnsLookup: true,
      }),
    ).toEqual({ mode: 'pass-ip-literal-bypass', host: '192.168.1.20' });

    expect(
      DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS.run(DIAGNOSTIC_DNS_TARGET_TABLE, {
        url: 'relay-node.internal',
        hasCustomDnsLookup: false,
      }),
    ).toEqual({ mode: 'probe-via-http-health', host: 'relay-node.internal' });
  });

  it('synthesizes 3-node topology summaries and report upload strategies', () => {
    const topo = DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS.run(DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE, {
      daemonDisplayName: 'MacStudio',
      relayHttpsOk: true,
      relayHttpsRttMs: 38,
      relayDaemonObserved: true,
      relayDaemonOnline: true,
      reachableDirectProbes: [],
      p2pReady: true,
      turnReady: true,
    });
    expect(topo.kind).toBe('relay-p2p-or-turn-reachable');
    expect(topo.relationshipSummary).toContain('WebRTC P2P 打洞 / Relay TURN 中继');

    expect(
      DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS.run(DIAGNOSTIC_REPORT_UPLOAD_TABLE, {
        checks: [
          { id: 'daemon-lan', layer: 'server', label: 'LAN', status: 'warn', ok: false, rttMs: 100, detail: '', testedAt: 1 },
        ],
        normalizedHttpBaseUrl: '192.168.1.20:3333',
        relayWsDevicesUrl: '/ws/devices',
        relayWsAccessToken: 'tok-123',
      }),
    ).toBe('relay-ws-first-then-http');
  });
});
