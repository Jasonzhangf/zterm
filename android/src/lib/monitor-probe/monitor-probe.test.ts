import { describe, expect, it, vi } from 'vitest';
import { createLiveMonitorProbeAdapter, createMockMonitorProbeAdapter } from './index';
import { createMonitorShellModuleConfig } from '../../modules/monitor';
import { resolveShellViewportProfile, TypedEventBus } from '../shell-skeleton';

describe('monitor-probe / MockMonitorProbeAdapter & MonitorContractOperator', () => {
  it('produces nominal snapshots and transitions through fault scenarios with alert muting', async () => {
    let clock = 1_700_000_000_000;
    const probe = createMockMonitorProbeAdapter({ now: () => clock });

    const initial = probe.getSnapshot();
    expect(initial.overallHealth).toBe('healthy');
    expect(initial.rccNodes).toHaveLength(1);
    expect(initial.routers).toHaveLength(1);
    expect(initial.vpsNodes).toHaveLength(1);
    expect(initial.alerts).toHaveLength(0);

    const listener = vi.fn();
    const unsub = probe.subscribe(listener);

    clock += 5_000;
    const degraded = probe.injectFaultScenario('router-wan-degraded');
    expect(degraded.overallHealth).toBe('degraded');
    expect(degraded.alerts).toHaveLength(1);
    expect(degraded.alerts[0]?.id).toBe('alert-router-wan-loss');
    expect(listener).toHaveBeenCalledTimes(1);

    probe.setAlertMuted('alert-router-wan-loss', true);
    expect(probe.getSnapshot().alerts[0]?.muted).toBe(true);

    const pingRouter = await probe.runPingDiagnostic('router-openwrt-ax6000');
    expect(pingRouter.reachable).toBe(true);
    expect(pingRouter.packetLossPct).toBeCloseTo(4.8);

    const pingMissing = await probe.runPingDiagnostic('unknown-node');
    expect(pingMissing.reachable).toBe(false);

    unsub();
    probe.dispose();
  });

  it('integrates with MonitorContractOperator and projects corner trigger badges cleanly', async () => {
    const bus = new TypedEventBus();
    const probe = createMockMonitorProbeAdapter();
    const config = createMonitorShellModuleConfig({ probe });
    const operator = config.createOperator({
      eventBus: bus,
      getViewportProfile: () => resolveShellViewportProfile({ widthPx: 1180, heightPx: 820 }),
    });

    await operator.start();
    const initialProj = operator.getProjection('win-mon');
    expect(config.corners.tl.projectTrigger(initialProj).statusTone).toBe('ok');

    probe.injectFaultScenario('vps-high-load');
    const faultProj = operator.getProjection('win-mon');
    expect(faultProj.unmutedAlertCount).toBe(1);
    expect(config.corners.tl.projectTrigger(faultProj).statusTone).toBe('danger');
    expect(config.corners.tl.projectTrigger(faultProj).badgeCount).toBe(1);

    await operator.handleIntent('win-mon', { type: 'run-ping', nodeId: 'vps-lax-relay-01' });
    expect(operator.getProjection('win-mon').lastDiagnostic?.targetNodeId).toBe(
      'vps-lax-relay-01',
    );

    operator.dispose('test-done');
    probe.dispose();
  });

  it('LiveMonitorProbeAdapter reports degraded for unconfigured nodes and critical for unreachable HTTP endpoints', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      const target = String(url);
      if (target.includes('healthy')) {
        return new Response(JSON.stringify({ cpuPct: 22, memPct: 45, load1m: 0.4 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;

    try {
      const probe = createLiveMonitorProbeAdapter({
        getConfig: () => ({
          rccHealthUrl: 'http://127.0.0.1:9999/healthy',
          routerNodes: [{ id: 'r1', name: 'OpenWrt', webUiUrl: 'http://192.168.1.1' }],
          vpsNodes: [{ id: 'v1', name: 'VPS-HK', metricsUrl: 'http://10.0.0.2/fail' }],
          enableCrossModuleAlertBadge: true,
          pollIntervalSec: 15,
        }),
        getRelaySnapshot: () => ({
          relayConfigured: true,
          onlineDeviceCount: 2,
          totalDeviceCount: 2,
          avgRttMs: 18,
        }),
      });

      const snap = await probe.refreshNow();
      expect(snap.rccNodes[0]?.health).toBe('healthy');
      expect(snap.routers[0]?.health).toBe('degraded');
      expect(snap.vpsNodes[0]?.health).toBe('critical');
      expect(snap.overallHealth).toBe('critical');
      expect(snap.alerts.some((a) => a.nodeId === 'v1')).toBe(true);
      expect(snap.webUiTargets).toHaveLength(1);
      expect(snap.webUiTargets?.[0]?.webUiUrl).toBe('http://192.168.1.1');

      probe.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('LiveMonitorProbeAdapter leaves rccNodes empty when neither rccHealthUrl nor relay is configured', async () => {
    const probe = createLiveMonitorProbeAdapter({
      getConfig: () => ({
        routerNodes: [],
        vpsNodes: [],
        enableCrossModuleAlertBadge: true,
        pollIntervalSec: 15,
      }),
      getRelaySnapshot: () => ({
        relayConfigured: false,
        onlineDeviceCount: 0,
        totalDeviceCount: 0,
        avgRttMs: 0,
      }),
    });

    expect(probe.getSnapshot().rccNodes).toEqual([]);
    const refreshed = await probe.refreshNow();
    expect(refreshed.rccNodes).toEqual([]);
    expect(refreshed.routers).toEqual([]);
    expect(refreshed.vpsNodes).toEqual([]);
    probe.dispose();
  });
});
