// @policy-table
import {
  computeOverallHealth,
  type InfraHealthSnapshot,
  type MonitorAlertEvent,
  type MonitorFaultScenario,
  type MonitorPingDiagnosticResult,
  type MonitorProbePort,
  type RccNodeHealth,
  type RouterNodeHealth,
  type VpsNodeHealth,
} from './monitor-types';

export interface MockMonitorProbeOptions {
  readonly initialScenario?: MonitorFaultScenario;
  readonly now?: () => number;
}

export interface MockMonitorProbeAdapter extends MonitorProbePort {
  getScenario(): MonitorFaultScenario;
  injectFaultScenario(scenario: MonitorFaultScenario): InfraHealthSnapshot;
}

function buildScenarioNodes(
  scenario: MonitorFaultScenario,
  tick: number,
  nowMs: number,
  mutedAlertIds: ReadonlySet<string>,
): InfraHealthSnapshot {
  const jitter = tick % 3;

  const rccPrimary: RccNodeHealth =
    scenario === 'rcc-relay-critical'
      ? {
          id: 'rcc-homelab-01',
          name: 'RCC Homelab Hub',
          version: '1.8.2',
          uptimeSec: 172_800 + tick * 15,
          activeSessions: 6,
          relayRttMs: 420 + jitter * 18,
          cpuPct: 86,
          memPct: 78,
          health: 'critical',
        }
      : {
          id: 'rcc-homelab-01',
          name: 'RCC Homelab Hub',
          version: '1.8.2',
          uptimeSec: 172_800 + tick * 15,
          activeSessions: 4,
          relayRttMs: 22 + jitter * 2,
          cpuPct: 18 + jitter,
          memPct: 44,
          health: 'healthy',
        };

  const routerGateway: RouterNodeHealth =
    scenario === 'router-wan-degraded'
      ? {
          id: 'router-openwrt-ax6000',
          name: 'OpenWrt Main Gateway',
          wanStatus: 'degraded',
          rxMbps: 142.4,
          txMbps: 28.6,
          activeConns: 1840 + jitter * 25,
          tempCelsius: 74,
          packetLossPct: 4.8,
          health: 'degraded',
        }
      : {
          id: 'router-openwrt-ax6000',
          name: 'OpenWrt Main Gateway',
          wanStatus: 'up',
          rxMbps: 268.5 + jitter * 4,
          txMbps: 64.2 + jitter * 2,
          activeConns: 920 + jitter * 10,
          tempCelsius: 54,
          packetLossPct: 0.1,
          health: 'healthy',
        };

  const vpsEdge: VpsNodeHealth =
    scenario === 'vps-high-load'
      ? {
          id: 'vps-lax-relay-01',
          name: 'LAX Edge Relay VPS',
          region: 'us-west-lax',
          load1m: 3.85,
          cpuPct: 93,
          memPct: 88,
          diskPct: 79,
          tcpRttMs: 148 + jitter * 9,
          health: 'critical',
        }
      : {
          id: 'vps-lax-relay-01',
          name: 'LAX Edge Relay VPS',
          region: 'us-west-lax',
          load1m: 0.42,
          cpuPct: 24 + jitter,
          memPct: 51,
          diskPct: 46,
          tcpRttMs: 34 + jitter * 2,
          health: 'healthy',
        };

  const nodeIdByCategory = { router: routerGateway.id, vps: vpsEdge.id, rcc: rccPrimary.id } as const;
  const alertSpec = MOCK_MONITOR_SCENARIO_ALERT_SPEC_TABLE[scenario];
  const rawAlerts: MonitorAlertEvent[] = alertSpec
    ? [{
        id: alertSpec.id,
        severity: alertSpec.severity,
        nodeId: nodeIdByCategory[alertSpec.nodeCategory],
        nodeCategory: alertSpec.nodeCategory,
        summary: alertSpec.summary,
        occurredAtMs: nowMs,
        muted: mutedAlertIds.has(alertSpec.id),
      }]
    : [];

  const rccNodes = Object.freeze([Object.freeze(rccPrimary)]);
  const routers = Object.freeze([Object.freeze(routerGateway)]);
  const vpsNodes = Object.freeze([Object.freeze(vpsEdge)]);
  const alerts = Object.freeze(rawAlerts.map((alert) => Object.freeze(alert)));

  const overallHealth = computeOverallHealth([
    ...rccNodes.map((n) => n.health),
    ...routers.map((n) => n.health),
    ...vpsNodes.map((n) => n.health),
  ]);

  return Object.freeze({
    capturedAtMs: nowMs,
    overallHealth,
    rccNodes,
    routers,
    vpsNodes,
    alerts,
  });
}

export const MOCK_MONITOR_SCENARIO_ALERT_SPEC_TABLE: Readonly<
  Record<string, { readonly id: string; readonly severity: 'warning' | 'critical'; readonly nodeCategory: 'router' | 'vps' | 'rcc'; readonly summary: string }>
> = Object.freeze({
  'router-wan-degraded': {
    id: 'alert-router-wan-loss',
    severity: 'warning',
    nodeCategory: 'router',
    summary: 'WAN packet loss elevated to 4.8% on OpenWrt Main Gateway',
  },
  'vps-high-load': {
    id: 'alert-vps-cpu-saturation',
    severity: 'critical',
    nodeCategory: 'vps',
    summary: 'LAX Edge Relay VPS CPU reached 93% with elevated TCP RTT',
  },
  'rcc-relay-critical': {
    id: 'alert-rcc-relay-stall',
    severity: 'critical',
    nodeCategory: 'rcc',
    summary: 'RCC Homelab Hub relay RTT exceeded 400ms threshold',
  },
});

export function createMockMonitorProbeAdapter(
  options: MockMonitorProbeOptions = {},
): MockMonitorProbeAdapter {
  const now = options.now ?? (() => Date.now());
  let scenario: MonitorFaultScenario = options.initialScenario ?? 'nominal';
  let tick = 0;
  let disposed = false;
  const mutedAlertIds = new Set<string>();
  const listeners = new Set<(snapshot: InfraHealthSnapshot) => void>();

  let currentSnapshot = buildScenarioNodes(scenario, tick, now(), mutedAlertIds);

  const emit = (nextSnapshot: InfraHealthSnapshot): InfraHealthSnapshot => {
    currentSnapshot = nextSnapshot;
    ((!disposed) ? (() => {
      for (const listener of Array.from(listeners)) {
        listener(currentSnapshot);
      }
    })() : undefined);
    return currentSnapshot;
  };

  return {
    getSnapshot(): InfraHealthSnapshot {
      return currentSnapshot;
    },

    getScenario(): MonitorFaultScenario {
      return scenario;
    },

    subscribe(listener: (snapshot: InfraHealthSnapshot) => void): () => void {
return (disposed) ? (() => {
        return () => {};
      })() : (() => {
listeners.add(listener);
return () => {
        listeners.delete(listener);
      };
})();
},

    async refreshNow(): Promise<InfraHealthSnapshot> {
return (disposed) ? (() => {
        return currentSnapshot;
      })() : (() => {
tick += 1;
return emit(buildScenarioNodes(scenario, tick, now(), mutedAlertIds));
})();
},

    async runPingDiagnostic(nodeId: string): Promise<MonitorPingDiagnosticResult> {
const checkedAtMs = now();
const rcc = currentSnapshot.rccNodes.find((item) => item.id === nodeId);
return (rcc) ? (() => {
        return Object.freeze({
          targetNodeId: nodeId,
          reachable: rcc.health !== 'critical',
          rttMs: rcc.relayRttMs,
          packetLossPct: rcc.health === 'critical' ? 12.5 : 0,
          checkedAtMs,
        });
      })() : (() => {
const router = currentSnapshot.routers.find((item) => item.id === nodeId);
return (router) ? (() => {
        return Object.freeze({
          targetNodeId: nodeId,
          reachable: router.wanStatus !== 'down',
          rttMs: router.wanStatus === 'degraded' ? 68 : 4,
          packetLossPct: router.packetLossPct,
          checkedAtMs,
        });
      })() : (() => {
const vps = currentSnapshot.vpsNodes.find((item) => item.id === nodeId);
return (vps) ? (() => {
        return Object.freeze({
          targetNodeId: nodeId,
          reachable: true,
          rttMs: vps.tcpRttMs,
          packetLossPct: vps.health === 'critical' ? 3.2 : 0,
          checkedAtMs,
        });
      })() : (() => {
return Object.freeze({
        targetNodeId: nodeId,
        reachable: false,
        rttMs: -1,
        packetLossPct: 100,
        checkedAtMs,
      });
})();
})();
})();
},

    setAlertMuted(alertId: string, muted: boolean): void {
return (disposed) ? (() => {
        return;
      })() : (() => {
((muted) ? (() => {
        mutedAlertIds.add(alertId);
      })() : (() => {
        mutedAlertIds.delete(alertId);
      })());
emit(buildScenarioNodes(scenario, tick, now(), mutedAlertIds));
})();
},

    injectFaultScenario(nextScenario: MonitorFaultScenario): InfraHealthSnapshot {
      scenario = nextScenario;
      tick += 1;
      return emit(buildScenarioNodes(scenario, tick, now(), mutedAlertIds));
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}
