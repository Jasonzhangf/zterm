import { describe, expect, it, vi } from 'vitest';
import { createLiveMonitorProbeAdapter } from './index';
import { createMonitorShellModuleConfig } from '../../modules/monitor';
import { resolveShellViewportProfile, TypedEventBus } from '../shell-skeleton';

describe('monitor-probe / LiveMonitorProbeAdapter & MonitorContractOperator', () => {
  it('reports degraded for unconfigured nodes, critical for unreachable HTTP endpoints, and supports alert muting and ping diagnostics', async () => {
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

      const listener = vi.fn();
      const unsub = probe.subscribe(listener);

      const snap = await probe.refreshNow();
      expect(snap.rccNodes[0]?.health).toBe('healthy');
      expect(snap.routers[0]?.health).toBe('degraded');
      expect(snap.vpsNodes[0]?.health).toBe('critical');
      expect(snap.overallHealth).toBe('critical');
      const alert = snap.alerts.find((a) => a.nodeId === 'v1');
      expect(alert).toBeTruthy();
      expect(snap.webUiTargets).toHaveLength(1);
      expect(snap.webUiTargets?.[0]?.webUiUrl).toBe('http://192.168.1.1');
      expect(listener).toHaveBeenCalled();

      if (alert) {
        probe.setAlertMuted(alert.id, true);
        expect(probe.getSnapshot().alerts.find((a) => a.id === alert.id)?.muted).toBe(true);
      }

      const pingMissing = await probe.runPingDiagnostic('unknown-node');
      expect(pingMissing.reachable).toBe(false);

      unsub();
      probe.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('integrates with MonitorContractOperator and projects corner trigger badges cleanly', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;

    try {
      const bus = new TypedEventBus();
      const probe = createLiveMonitorProbeAdapter({
        getConfig: () => ({
          rccHealthUrl: undefined,
          routerNodes: [],
          vpsNodes: [{ id: 'v1', name: 'VPS-LAX', metricsUrl: 'http://10.0.0.9/fail' }],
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

      const config = createMonitorShellModuleConfig({ probe });
      const operator = config.createOperator({
        eventBus: bus,
        getViewportProfile: () => resolveShellViewportProfile({ widthPx: 1180, heightPx: 820 }),
      });

      await operator.start();
      await operator.handleIntent('win-mon', { type: 'refresh-now' });
      const faultProj = operator.getProjection('win-mon');
      expect(faultProj.unmutedAlertCount).toBeGreaterThanOrEqual(1);
      expect(config.corners.tl.projectTrigger(faultProj).statusTone).toBe('danger');
      expect(config.corners.tl.projectTrigger(faultProj).badgeCount).toBeGreaterThanOrEqual(1);

      await operator.handleIntent('win-mon', { type: 'run-ping', nodeId: 'v1' });
      expect(operator.getProjection('win-mon').lastDiagnostic?.targetNodeId).toBe('v1');

      operator.dispose('test-done');
      probe.dispose();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
