// @policy-table
/**
 * Layer 1 Atomic Capability — Infrastructure Health Monitor Probe Contract
 *
 * Provides pure domain snapshots and probe port definitions for RCC nodes,
 * OpenWrt routers, and VPS hosts. Completely independent of UI or other domains.
 */

export type MonitorHealthLevel = 'healthy' | 'degraded' | 'critical';

export type MonitorNodeCategory = 'all' | 'rcc' | 'router' | 'vps';

export type MonitorAlertSeverity = 'info' | 'warning' | 'critical';

export interface RccNodeHealth {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly uptimeSec: number;
  readonly activeSessions: number;
  readonly relayRttMs: number;
  readonly cpuPct: number;
  readonly memPct: number;
  readonly health: MonitorHealthLevel;
}

export interface RouterNodeHealth {
  readonly id: string;
  readonly name: string;
  readonly wanStatus: 'up' | 'degraded' | 'down';
  readonly rxMbps: number;
  readonly txMbps: number;
  readonly activeConns: number;
  readonly tempCelsius: number;
  readonly packetLossPct: number;
  readonly health: MonitorHealthLevel;
}

export interface VpsNodeHealth {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly load1m: number;
  readonly cpuPct: number;
  readonly memPct: number;
  readonly diskPct: number;
  readonly tcpRttMs: number;
  readonly health: MonitorHealthLevel;
}

export interface MonitorAlertEvent {
  readonly id: string;
  readonly severity: MonitorAlertSeverity;
  readonly nodeId: string;
  readonly nodeCategory: Exclude<MonitorNodeCategory, 'all'>;
  readonly summary: string;
  readonly occurredAtMs: number;
  readonly muted?: boolean;
}

export interface MonitorPingDiagnosticResult {
  readonly targetNodeId: string;
  readonly reachable: boolean;
  readonly rttMs: number;
  readonly packetLossPct: number;
  readonly checkedAtMs: number;
}

export interface MonitorWebUiTarget {
  readonly id: string;
  readonly name: string;
  readonly category: Exclude<MonitorNodeCategory, 'all'>;
  readonly webUiUrl: string;
}

export interface InfraHealthSnapshot {
  readonly capturedAtMs: number;
  readonly overallHealth: MonitorHealthLevel;
  readonly rccNodes: readonly RccNodeHealth[];
  readonly routers: readonly RouterNodeHealth[];
  readonly vpsNodes: readonly VpsNodeHealth[];
  readonly alerts: readonly MonitorAlertEvent[];
  readonly webUiTargets?: readonly MonitorWebUiTarget[];
}

export type MonitorFaultScenario =
  | 'nominal'
  | 'router-wan-degraded'
  | 'vps-high-load'
  | 'rcc-relay-critical';

export interface MonitorProbePort {
  getSnapshot(): InfraHealthSnapshot;
  subscribe(listener: (snapshot: InfraHealthSnapshot) => void): () => void;
  refreshNow(): Promise<InfraHealthSnapshot>;
  runPingDiagnostic(nodeId: string): Promise<MonitorPingDiagnosticResult>;
  setAlertMuted(alertId: string, muted: boolean): void;
  dispose(): void;
}

export function computeOverallHealth(
  levels: readonly MonitorHealthLevel[],
): MonitorHealthLevel {
return (levels.some((level) => level === 'critical')) ? (() => {
    return 'critical' as MonitorHealthLevel;
  })() : (levels.some((level) => level === 'degraded')) ? (() => {
    return 'degraded' as MonitorHealthLevel;
  })() : (() => {
return 'healthy' as MonitorHealthLevel;
})();
}
