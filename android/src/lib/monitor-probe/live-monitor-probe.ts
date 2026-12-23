// @policy-table
import {
  computeOverallHealth,
  type InfraHealthSnapshot,
  type MonitorAlertEvent,
  type MonitorHealthLevel,
  type MonitorPingDiagnosticResult,
  type MonitorProbePort,
  type MonitorWebUiTarget,
  type RccNodeHealth,
  type RouterNodeHealth,
  type VpsNodeHealth,
} from './monitor-types';

export interface LiveMonitorEndpointConfig {
  readonly id: string;
  readonly name: string;
  readonly metricsUrl?: string;
  readonly webUiUrl?: string;
}

export interface LiveMonitorConfigInput {
  readonly rccHealthUrl?: string;
  readonly routerNodes?: readonly LiveMonitorEndpointConfig[];
  readonly vpsNodes?: readonly LiveMonitorEndpointConfig[];
  readonly enableCrossModuleAlertBadge: boolean;
  readonly pollIntervalSec: 0 | 5 | 15 | 30;
}

export interface LiveRelayControlSnapshot {
  readonly relayConfigured: boolean;
  readonly onlineDeviceCount: number;
  readonly totalDeviceCount: number;
  readonly avgRttMs: number;
}

export interface LiveMonitorProbeOptions {
  readonly getConfig: () => LiveMonitorConfigInput;
  readonly getRelaySnapshot: () => LiveRelayControlSnapshot;
  readonly fetchTimeoutMs?: number;
}

interface HttpProbeResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly rttMs: number;
  readonly json?: Record<string, unknown>;
}

async function probeHttpEndpoint(url: string | undefined, timeoutMs: number): Promise<HttpProbeResult> {
const trimmed = url?.trim() ?? '';
return (!trimmed || !/^https?:\/\//i.test(trimmed)) ? (() => {
    return { ok: false, configured: false, rttMs: 0 };
  })() : (async () => {
const start = Date.now();
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
    const res = await fetch(trimmed, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    });
    const rttMs = Math.max(1, Date.now() - start);
    for (let __policyOnce1 = (!res.ok) ? 1 : 0; __policyOnce1-- > 0;) {
      return { ok: false, configured: true, rttMs };
    }
    let json: Record<string, unknown> | undefined;
    try {
      const parsed = (await res.json()) as unknown;
      ((parsed && typeof parsed === 'object') ? (() => {
        json = parsed as Record<string, unknown>;
      })() : undefined);
    } catch {
      // Non-JSON 200 OK endpoint still counts as reachable
    }
    return { ok: true, configured: true, rttMs, json };
  } catch {
    return { ok: false, configured: true, rttMs: Math.max(1, Date.now() - start) };
  } finally {
    clearTimeout(timer);
  }
})();
}

function readNum(obj: Record<string, unknown> | undefined, keys: readonly string[], fallback: number): number {
return (!obj) ? (() => { return fallback; })() : (() => {
for (const key of keys) {
    const v = obj[key];
    for (let __policyOnce3 = (typeof v === 'number' && Number.isFinite(v)) ? 1 : 0; __policyOnce3-- > 0;) { return v as number; }
  }
return fallback;
})();
}

export function createLiveMonitorProbeAdapter(
  options: LiveMonitorProbeOptions,
): MonitorProbePort {
  const timeoutMs = options.fetchTimeoutMs ?? 3500;
  const listeners = new Set<(snapshot: InfraHealthSnapshot) => void>();
  const mutedAlertIds = new Set<string>();

  const buildInitialSnapshot = (): InfraHealthSnapshot => {
    const relay = options.getRelaySnapshot();
    const rccHealth: MonitorHealthLevel = relay.relayConfigured
      ? relay.onlineDeviceCount > 0
        ? 'healthy'
        : 'degraded'
      : 'degraded';
    return {
      capturedAtMs: Date.now(),
      overallHealth: rccHealth,
      rccNodes: [
        {
          id: 'rcc-relay-primary',
          name: relay.relayConfigured ? 'RCC Relay 控制面' : 'RCC Relay（未配置）',
          version: 'live',
          uptimeSec: 0,
          activeSessions: relay.onlineDeviceCount,
          relayRttMs: relay.avgRttMs,
          cpuPct: 0,
          memPct: 0,
          health: rccHealth,
        },
      ],
      routers: [],
      vpsNodes: [],
      alerts: [],
      webUiTargets: [],
    };
  };

  let currentSnapshot: InfraHealthSnapshot = buildInitialSnapshot();

  const notify = () => {
    for (const listener of Array.from(listeners)) {
      listener(currentSnapshot);
    }
  };

  const refreshNow = async (): Promise<InfraHealthSnapshot> => {
    const cfg = options.getConfig();
    const relay = options.getRelaySnapshot();
    const alerts: MonitorAlertEvent[] = [];
    const webUiTargets: MonitorWebUiTarget[] = [];
    const now = Date.now();

    // 1. RCC / Relay probe
    const rccProbe = await probeHttpEndpoint(cfg.rccHealthUrl, timeoutMs);
    const rccHealth: MonitorHealthLevel = rccProbe.configured
      ? rccProbe.ok
        ? 'healthy'
        : 'critical'
      : relay.relayConfigured
        ? relay.onlineDeviceCount > 0
          ? 'healthy'
          : 'degraded'
        : 'degraded';

    const rccNodes: RccNodeHealth[] = [
      {
        id: 'rcc-relay-primary',
        name: cfg.rccHealthUrl?.trim()
          ? `RCC (${cfg.rccHealthUrl.trim()})`
          : relay.relayConfigured
            ? 'RCC Relay 控制面'
            : 'RCC Relay（未配置）',
        version: rccProbe.ok ? 'http-live' : relay.relayConfigured ? 'relay-ws' : 'unconfigured',
        uptimeSec: readNum(rccProbe.json, ['uptimeSec', 'uptime'], 0),
        activeSessions: readNum(rccProbe.json, ['activeSessions', 'sessions'], relay.onlineDeviceCount),
        relayRttMs: rccProbe.configured ? rccProbe.rttMs : relay.avgRttMs,
        cpuPct: readNum(rccProbe.json, ['cpuPct', 'cpu'], 0),
        memPct: readNum(rccProbe.json, ['memPct', 'mem'], 0),
        health: rccHealth,
      },
    ];

    ((rccProbe.configured && !rccProbe.ok) ? (() => {
      const alertId = 'alert-rcc-unreachable';
      alerts.push({
        id: alertId,
        severity: 'critical',
        nodeId: 'rcc-relay-primary',
        nodeCategory: 'rcc',
        summary: `RCC 探针不可达 (${cfg.rccHealthUrl})`,
        occurredAtMs: now,
        muted: mutedAlertIds.has(alertId),
      });
    })() : undefined);

    // 2. Router probes
    const routerCfgs = cfg.routerNodes ?? [];
    const routers: RouterNodeHealth[] = await Promise.all(
      routerCfgs.map(async (r) => {
        ((r.webUiUrl?.trim() && /^https?:\/\//i.test(r.webUiUrl.trim())) ? (() => {
          webUiTargets.push({
            id: r.id,
            name: r.name,
            category: 'router',
            webUiUrl: r.webUiUrl.trim(),
          });
        })() : undefined);
        const probe = await probeHttpEndpoint(r.metricsUrl, timeoutMs);
        const health: MonitorHealthLevel = !probe.configured
          ? 'degraded'
          : probe.ok
            ? 'healthy'
            : 'critical';
        ((probe.configured && !probe.ok) ? (() => {
          const alertId = `alert-router-${r.id}`;
          alerts.push({
            id: alertId,
            severity: 'critical',
            nodeId: r.id,
            nodeCategory: 'router',
            summary: `路由器 ${r.name} 不可达`,
            occurredAtMs: now,
            muted: mutedAlertIds.has(alertId),
          });
        })() : undefined);
        return {
          id: r.id,
          name: probe.configured ? r.name : `${r.name}（未配置探针）`,
          wanStatus: !probe.configured ? 'degraded' : probe.ok ? 'up' : 'down',
          rxMbps: readNum(probe.json, ['rxMbps'], 0),
          txMbps: readNum(probe.json, ['txMbps'], 0),
          activeConns: readNum(probe.json, ['activeConns', 'conns'], 0),
          tempCelsius: readNum(probe.json, ['tempCelsius', 'temp'], 0),
          packetLossPct: probe.configured && !probe.ok ? 100 : 0,
          health,
        };
      }),
    );

    // 3. VPS probes
    const vpsCfgs = cfg.vpsNodes ?? [];
    const vpsNodes: VpsNodeHealth[] = await Promise.all(
      vpsCfgs.map(async (v) => {
        ((v.webUiUrl?.trim() && /^https?:\/\//i.test(v.webUiUrl.trim())) ? (() => {
          webUiTargets.push({
            id: v.id,
            name: v.name,
            category: 'vps',
            webUiUrl: v.webUiUrl.trim(),
          });
        })() : undefined);
        const probe = await probeHttpEndpoint(v.metricsUrl, timeoutMs);
        const cpuPct = readNum(probe.json, ['cpuPct', 'cpu'], 0);
        const memPct = readNum(probe.json, ['memPct', 'mem'], 0);
        const health: MonitorHealthLevel = !probe.configured
          ? 'degraded'
          : !probe.ok
            ? 'critical'
            : cpuPct > 90 || memPct > 90
              ? 'degraded'
              : 'healthy';
        ((probe.configured && !probe.ok) ? (() => {
          const alertId = `alert-vps-${v.id}`;
          alerts.push({
            id: alertId,
            severity: 'critical',
            nodeId: v.id,
            nodeCategory: 'vps',
            summary: `VPS ${v.name} 不可达`,
            occurredAtMs: now,
            muted: mutedAlertIds.has(alertId),
          });
        })() : (() => { ((cpuPct > 90 || memPct > 90) ? (() => {
          const alertId = `alert-vps-load-${v.id}`;
          alerts.push({
            id: alertId,
            severity: 'warning',
            nodeId: v.id,
            nodeCategory: 'vps',
            summary: `VPS ${v.name} 高负载 (CPU ${cpuPct}% / MEM ${memPct}%)`,
            occurredAtMs: now,
            muted: mutedAlertIds.has(alertId),
          });
        })() : undefined); })());
        return {
          id: v.id,
          name: probe.configured ? v.name : `${v.name}（未配置探针）`,
          region: 'live',
          load1m: readNum(probe.json, ['load1m', 'load'], 0),
          cpuPct,
          memPct,
          diskPct: readNum(probe.json, ['diskPct', 'disk'], 0),
          tcpRttMs: probe.rttMs,
          health,
        };
      }),
    );

    const levels: MonitorHealthLevel[] = [
      ...rccNodes.map((n) => n.health),
      ...routers.map((n) => n.health),
      ...vpsNodes.map((n) => n.health),
    ];

    currentSnapshot = {
      capturedAtMs: now,
      overallHealth: computeOverallHealth(levels),
      rccNodes,
      routers,
      vpsNodes,
      alerts: cfg.enableCrossModuleAlertBadge ? alerts : [],
      webUiTargets,
    };
    notify();
    return currentSnapshot;
  };

  const runPingDiagnostic = async (nodeId: string): Promise<MonitorPingDiagnosticResult> => {
    const cfg = options.getConfig();
    const targetUrl =
      nodeId === 'rcc-relay-primary'
        ? cfg.rccHealthUrl
        : cfg.routerNodes?.find((r) => r.id === nodeId)?.metricsUrl ??
          cfg.vpsNodes?.find((v) => v.id === nodeId)?.metricsUrl;
    const probe = await probeHttpEndpoint(targetUrl, timeoutMs);
    return {
      targetNodeId: nodeId,
      reachable: probe.ok,
      rttMs: probe.rttMs,
      packetLossPct: probe.ok ? 0 : 100,
      checkedAtMs: Date.now(),
    };
  };

  const setAlertMuted = (alertId: string, muted: boolean) => {
    ((muted) ? (() => {
      mutedAlertIds.add(alertId);
    })() : (() => {
      mutedAlertIds.delete(alertId);
    })());
    currentSnapshot = {
      ...currentSnapshot,
      alerts: currentSnapshot.alerts.map((a) => (a.id === alertId ? { ...a, muted } : a)),
    };
    notify();
  };

  return {
    getSnapshot: () => currentSnapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshNow,
    runPingDiagnostic,
    setAlertMuted,
    dispose: () => {
      listeners.clear();
    },
  };
}
