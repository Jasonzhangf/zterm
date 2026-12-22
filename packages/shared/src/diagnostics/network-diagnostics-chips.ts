import { createWasmCompositeChip, type CompositeChip } from '../fsm/chips';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';
import type {
  DiagnosticCheckItem,
  DiagnosticCheckStatus,
  DiagnosticLayerId,
  DiagnosticLayerSummary,
} from './network-diagnostics';

export const DIAGNOSTIC_LAYER_TITLES: Readonly<Record<DiagnosticLayerId, string>> = {
  dns: '1. DNS 解析',
  server: '2. 服务器连接',
  channel: '3. 网络通道',
  application: '4. 上层逻辑',
};

export const DIAGNOSTIC_LAYER_ORDER: readonly DiagnosticLayerId[] = [
  'dns',
  'server',
  'channel',
  'application',
];

export const DIAGNOSTIC_ENDPOINT_KIND_TABLE: Readonly<
  Record<string, { readonly label: string; readonly directHttp: boolean }>
> = {
  lan: { label: 'LAN 局域网', directHttp: true },
  tailscale: { label: 'Tailscale', directHttp: true },
  ipv4: { label: '公网 IPv4', directHttp: true },
  ipv6: { label: '公网 IPv6', directHttp: true },
  'rtc-direct': { label: 'WebRTC P2P 打洞', directHttp: false },
  'relay-rtc': { label: 'Relay TURN 中继', directHttp: false },
};

export const CLIENT_PLATFORM_LABEL_TABLE: Readonly<
  Record<'mac' | 'android' | 'web', string>
> = {
  mac: 'Mac 客户端',
  android: 'Android 客户端',
  web: 'Web 客户端',
};

export function isDiagnosticIpLiteral(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

export function parseDiagnosticHostname(rawUrl: string | null | undefined): string | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

export function normalizeDiagnosticBaseUrl(rawUrl: string | null | undefined): string {
  return (rawUrl ?? '').trim().replace(/\/+$/, '');
}

export function extractDiagnosticCandidateIp(cand: string): string {
  const parts = cand.trim().split(/\s+/);
  return parts[4] || '';
}

// ---------------------------------------------------------------------------
// 1. Diagnostic Layer Status Rollup (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type DiagnosticLayerStatusRow = {
  readonly allSkipped: boolean;
  readonly hasFail: boolean | undefined;
  readonly hasWarn: boolean | undefined;
  readonly status: DiagnosticCheckStatus;
};

// @table:decisions module=network_diagnostics_chips object=DiagnosticLayerStatusRollup
export const DIAGNOSTIC_LAYER_STATUS_ROLLUP_TABLE: readonly DiagnosticLayerStatusRow[] = Object.freeze([
  {
    allSkipped: true,
    hasFail: undefined,
    hasWarn: undefined,
    status: 'skipped',
  },
  {
    allSkipped: false,
    hasFail: true,
    hasWarn: undefined,
    status: 'fail',
  },
  {
    allSkipped: false,
    hasFail: false,
    hasWarn: true,
    status: 'warn',
  },
  {
    allSkipped: false,
    hasFail: false,
    hasWarn: false,
    status: 'pass',
  },]);

export interface DiagnosticLayerRollupInput {
  readonly layer: DiagnosticLayerId;
  readonly checks: DiagnosticCheckItem[];
}

export const DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT = Object.freeze({
  table: DIAGNOSTIC_LAYER_STATUS_ROLLUP_TABLE,
  layerTitles: DIAGNOSTIC_LAYER_TITLES,
});

export const DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
  DiagnosticLayerRollupInput,
  DiagnosticLayerSummary
> = createWasmCompositeChip(
  'diagnostics_layer_status_rollup',
  (ctx, input): DiagnosticLayerSummary => {
    const outcome = evalNetworkWasm<{
      table: typeof DIAGNOSTIC_LAYER_STATUS_ROLLUP_TABLE;
      layerTitles: typeof DIAGNOSTIC_LAYER_TITLES;
      input: {
        layer: DiagnosticLayerId;
        checks: readonly { ok: boolean; status: DiagnosticCheckStatus }[];
      };
    }, {
      layer: DiagnosticLayerId;
      title: string;
      status: DiagnosticCheckStatus;
      passedCount: number;
      totalCount: number;
    }>('diagnostics_layer_status_rollup', {
      table: ctx.table,
      layerTitles: ctx.layerTitles,
      input: {
        layer: input.layer,
        checks: input.checks.map((check) => ({ ok: check.ok, status: check.status })),
      },
    });
    return {
      layer: outcome.layer,
      title: outcome.title,
      status: outcome.status,
      passedCount: outcome.passedCount,
      totalCount: outcome.totalCount,
      checks: input.checks,
    };
  },
);

// ---------------------------------------------------------------------------
// 2. DNS Target Pre-Classification (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 2. DNS Target Pre-Classification (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type DiagnosticDnsTargetMode =
  | 'fail-invalid-url'
  | 'pass-ip-literal-bypass'
  | 'probe-via-custom-lookup'
  | 'probe-via-http-health';

export type DiagnosticDnsTargetRow = {
  readonly hasValidHost: boolean;
  readonly isIpLiteral: boolean | undefined;
  readonly hasCustomDnsLookup: boolean | undefined;
  readonly mode: DiagnosticDnsTargetMode;
};

// @table:decisions module=network_diagnostics_chips object=DiagnosticDnsTargetPlan
export const DIAGNOSTIC_DNS_TARGET_TABLE: readonly DiagnosticDnsTargetRow[] = Object.freeze([
  {
    hasValidHost: false,
    isIpLiteral: undefined,
    hasCustomDnsLookup: undefined,
    mode: 'fail-invalid-url',
  },
  {
    hasValidHost: true,
    isIpLiteral: true,
    hasCustomDnsLookup: undefined,
    mode: 'pass-ip-literal-bypass',
  },
  {
    hasValidHost: true,
    isIpLiteral: false,
    hasCustomDnsLookup: true,
    mode: 'probe-via-custom-lookup',
  },
  {
    hasValidHost: true,
    isIpLiteral: false,
    hasCustomDnsLookup: false,
    mode: 'probe-via-http-health',
  },]);

export interface DiagnosticDnsTargetInput {
  readonly url: string;
  readonly hasCustomDnsLookup: boolean;
}

export interface DiagnosticDnsTargetOutput {
  readonly mode: DiagnosticDnsTargetMode;
  readonly host: string | null;
}

export const DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_DNS_TARGET_TABLE,
  DiagnosticDnsTargetInput,
  DiagnosticDnsTargetOutput
> = createWasmCompositeChip(
  'diagnostics_dns_target_classify',
  (table, input): DiagnosticDnsTargetOutput => {
    return evalNetworkWasm<{
      table: typeof DIAGNOSTIC_DNS_TARGET_TABLE;
      input: { host: string | null; hasCustomDnsLookup: boolean };
    }, DiagnosticDnsTargetOutput>('diagnostics_dns_target_classify', {
      table,
      input: {
        host: parseDiagnosticHostname(input.url),
        hasCustomDnsLookup: input.hasCustomDnsLookup,
      },
    });
  },
);

// ---------------------------------------------------------------------------
// 3. Three-Node Topology Relationship Summary (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 3. Three-Node Topology Relationship Summary (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type DiagnosticTopologyRelationshipKind =
  | 'all-unreachable'
  | 'daemon-offline-on-relay'
  | 'direct-daemon-reachable'
  | 'relay-p2p-or-turn-reachable'
  | 'relay-only-no-data-channel';

export type DiagnosticTopologyRelationshipRow = {
  readonly relayAndDirectBothDown: boolean;
  readonly daemonOfflineWithoutDirect: boolean | undefined;
  readonly hasReachableDirect: boolean | undefined;
  readonly hasRtcOrTurnChannel: boolean | undefined;
  readonly kind: DiagnosticTopologyRelationshipKind;
};

// @table:decisions module=network_diagnostics_chips object=DiagnosticTopologyRelationship
export const DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE: readonly DiagnosticTopologyRelationshipRow[] = Object.freeze([
  {
    relayAndDirectBothDown: true,
    daemonOfflineWithoutDirect: undefined,
    hasReachableDirect: undefined,
    hasRtcOrTurnChannel: undefined,
    kind: 'all-unreachable',
  },
  {
    relayAndDirectBothDown: false,
    daemonOfflineWithoutDirect: true,
    hasReachableDirect: undefined,
    hasRtcOrTurnChannel: undefined,
    kind: 'daemon-offline-on-relay',
  },
  {
    relayAndDirectBothDown: false,
    daemonOfflineWithoutDirect: false,
    hasReachableDirect: true,
    hasRtcOrTurnChannel: undefined,
    kind: 'direct-daemon-reachable',
  },
  {
    relayAndDirectBothDown: false,
    daemonOfflineWithoutDirect: false,
    hasReachableDirect: false,
    hasRtcOrTurnChannel: true,
    kind: 'relay-p2p-or-turn-reachable',
  },
  {
    relayAndDirectBothDown: false,
    daemonOfflineWithoutDirect: false,
    hasReachableDirect: false,
    hasRtcOrTurnChannel: false,
    kind: 'relay-only-no-data-channel',
  },]);

export interface DiagnosticTopologySummaryInput {
  readonly daemonDisplayName: string;
  readonly relayHttpsOk: boolean;
  readonly relayHttpsRttMs: number | null;
  readonly relayDaemonObserved: boolean;
  readonly relayDaemonOnline: boolean;
  readonly reachableDirectProbes: ReadonlyArray<{
    readonly host: string;
    readonly rttMs: number | null;
  }>;
  readonly p2pReady: boolean;
  readonly turnReady: boolean;
}

export interface DiagnosticTopologySummaryOutput {
  readonly kind: DiagnosticTopologyRelationshipKind;
  readonly relationshipSummary: string;
}

export const DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
  DiagnosticTopologySummaryInput,
  DiagnosticTopologySummaryOutput
> = createWasmCompositeChip(
  'diagnostics_topology_summary',
  (table, input): DiagnosticTopologySummaryOutput => {
    const outcome = evalNetworkWasm<{
      table: typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE;
      input: DiagnosticTopologySummaryInput;
    }, { kind: DiagnosticTopologyRelationshipKind; fastestProbeIndex: number | null }>(
      'diagnostics_topology_summary',
      { table, input },
    );
    const kind = outcome.kind;
    const {
      daemonDisplayName,
      relayHttpsOk,
      relayHttpsRttMs,
      relayDaemonObserved,
      relayDaemonOnline,
      reachableDirectProbes,
      p2pReady,
      turnReady,
    } = input;
    let relationshipSummary: string;
    switch (kind) {
      case 'all-unreachable':
        relationshipSummary = `本机到 Relay 与 ${daemonDisplayName} 直连均不通，请先检查本机网络或代理设置。`;
        break;
      case 'daemon-offline-on-relay':
        relationshipSummary = `本机 → Relay 正常 (${relayHttpsRttMs ?? '--'}ms)，但 Relay ↔ ${daemonDisplayName} 离线且无可用直连，请检查目标机器 Daemon。`;
        break;
      case 'direct-daemon-reachable': {
        const fastest = reachableDirectProbes[outcome.fastestProbeIndex ?? 0]!;
        const relaySuffix = relayDaemonObserved
          ? relayDaemonOnline
            ? ' · 双端已注册'
            : ' · Daemon 未连 Relay'
          : '';
        relationshipSummary = `本机 → ${daemonDisplayName} 直连可达 (${fastest.host} · ${fastest.rttMs ?? '--'}ms)，Relay ${relayHttpsOk ? `在线 (${relayHttpsRttMs ?? '--'}ms)` : '不可达'}${relaySuffix}。`;
        break;
      }
      case 'relay-p2p-or-turn-reachable': {
        const avail = [
          p2pReady ? 'WebRTC P2P 打洞' : null,
          turnReady ? 'Relay TURN 中继' : null,
        ]
          .filter(Boolean)
          .join(' / ');
        relationshipSummary = `本机 → Relay 正常 (${relayHttpsRttMs ?? '--'}ms)，Relay ↔ ${daemonDisplayName} 在线；直连 IP 不可达，可通过 ${avail} 接入。`;
        break;
      }
      case 'relay-only-no-data-channel':
        relationshipSummary = `本机 → Relay ${relayHttpsOk ? '通' : '不通'}，但无可用直连或 WebRTC/TURN 通道到达 ${daemonDisplayName}。`;
        break;
    }
    return { kind, relationshipSummary };
  },
);

// ---------------------------------------------------------------------------
// 4. Diagnostics Report Upload Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 4. Diagnostics Report Upload Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type DiagnosticReportUploadStrategy =
  | 'relay-ws-first-then-http'
  | 'http-first-then-relay-ws'
  | 'http-only'
  | 'unconfigured';

export type DiagnosticReportUploadRow = {
  readonly hasRelayWsCredentials: boolean;
  readonly hasReachableDaemonHttp: boolean | undefined;
  readonly hasHttpBaseUrl: boolean | undefined;
  readonly strategy: DiagnosticReportUploadStrategy;
};

// @table:decisions module=network_diagnostics_chips object=DiagnosticReportUploadRoute
export const DIAGNOSTIC_REPORT_UPLOAD_TABLE: readonly DiagnosticReportUploadRow[] = Object.freeze([
  {
    hasRelayWsCredentials: true,
    hasReachableDaemonHttp: false,
    hasHttpBaseUrl: undefined,
    strategy: 'relay-ws-first-then-http',
  },
  {
    hasRelayWsCredentials: true,
    hasReachableDaemonHttp: true,
    hasHttpBaseUrl: true,
    strategy: 'http-first-then-relay-ws',
  },
  {
    hasRelayWsCredentials: true,
    hasReachableDaemonHttp: true,
    hasHttpBaseUrl: false,
    strategy: 'relay-ws-first-then-http',
  },
  {
    hasRelayWsCredentials: false,
    hasReachableDaemonHttp: undefined,
    hasHttpBaseUrl: true,
    strategy: 'http-only',
  },
  {
    hasRelayWsCredentials: false,
    hasReachableDaemonHttp: undefined,
    hasHttpBaseUrl: false,
    strategy: 'unconfigured',
  },]);

export interface DiagnosticReportUploadRouteInput {
  readonly checks: readonly DiagnosticCheckItem[];
  readonly normalizedHttpBaseUrl: string;
  readonly relayWsDevicesUrl?: string | null;
  readonly relayWsAccessToken?: string | null;
}

export const DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_REPORT_UPLOAD_TABLE,
  DiagnosticReportUploadRouteInput,
  DiagnosticReportUploadStrategy
> = createWasmCompositeChip(
  'diagnostics_report_upload_route',
  (table, input): DiagnosticReportUploadStrategy => {
    return evalNetworkWasm<{
      table: typeof DIAGNOSTIC_REPORT_UPLOAD_TABLE;
      input: {
        checks: readonly { layer: string; id: string; ok: boolean }[];
        normalizedHttpBaseUrl: string;
        relayWsDevicesUrl?: string | null;
        relayWsAccessToken?: string | null;
      };
    }, { strategy: DiagnosticReportUploadStrategy }>('diagnostics_report_upload_route', {
      table,
      input: {
        checks: input.checks.map((check) => ({ layer: check.layer, id: check.id, ok: check.ok })),
        normalizedHttpBaseUrl: input.normalizedHttpBaseUrl,
        relayWsDevicesUrl: input.relayWsDevicesUrl ?? null,
        relayWsAccessToken: input.relayWsAccessToken ?? null,
      },
    }).strategy;
  },
);

// ---------------------------------------------------------------------------
// 5. Multi-Packet-Size Probe Matrix Verdict (WASM-backed)
// ---------------------------------------------------------------------------

export type PacketSizeProbeTier = 'small' | 'medium' | 'large' | 'mtu-edge';

export interface PacketSizeProbeProfile {
  readonly id: string;
  readonly tier: PacketSizeProbeTier;
  readonly label: string;
  readonly packetBytes: number;
  readonly targetKbps: number;
  readonly durationMs: number;
}

export const PACKET_SIZE_PROBE_PROFILE_TABLE: readonly PacketSizeProbeProfile[] = Object.freeze([
  { id: 'small-4m', tier: 'small', label: '小包 256B @ 4M', packetBytes: 256, targetKbps: 4000, durationMs: 1200 },
  { id: 'medium-4m', tier: 'medium', label: '中包 768B @ 4M', packetBytes: 768, targetKbps: 4000, durationMs: 1200 },
  { id: 'large-4m', tier: 'large', label: '大包 1150B @ 4M', packetBytes: 1150, targetKbps: 4000, durationMs: 1200 },
  { id: 'large-8m', tier: 'large', label: '大包 1150B @ 8M', packetBytes: 1150, targetKbps: 8000, durationMs: 1200 },
  { id: 'mtu-edge-4m', tier: 'mtu-edge', label: 'MTU 边缘 1380B @ 4M', packetBytes: 1380, targetKbps: 4000, durationMs: 1200 },
]);

export type PacketSizeMatrixVerdictKind =
  | 'healthy'
  | 'mtu-or-fragmentation-drop'
  | 'rate-cap-or-burst-overshoot'
  | 'route-jitter-instability'
  | 'underlying-link-loss';

export interface PacketSizeMatrixVerdictInput {
  readonly smallLossPct: number;
  readonly mediumLossPct: number;
  readonly largeLossPct: number;
  readonly mtuEdgeLossPct: number;
  readonly lowRateLossPct: number;
  readonly highRateLossPct: number;
  readonly jitterMs: number;
  readonly maxGapMs: number;
}

export interface PacketSizeMatrixVerdictOutcome {
  readonly kind: PacketSizeMatrixVerdictKind;
  readonly label: string;
  readonly detail: string;
}

export function evaluatePacketSizeMatrixVerdict(
  input: PacketSizeMatrixVerdictInput,
): PacketSizeMatrixVerdictOutcome {
  return evalNetworkWasm<
    { input: PacketSizeMatrixVerdictInput },
    PacketSizeMatrixVerdictOutcome
  >('diagnostics_packet_size_matrix_verdict', { input });
}

// ---------------------------------------------------------------------------
// 6. RFC 5780 NAT Diagnosis & Measurement-Driven Route Ranking (WASM-backed)
// ---------------------------------------------------------------------------

export type NatHolePunchDiagnosisKind =
  | 'direct-reachable'
  | 'stun-fake-ip-poisoned'
  | 'double-nat-or-restricted-drop'
  | 'symmetric-rotating-port'
  | 'full-cone-or-port-preserving'
  | 'relay-required';

export interface NatHolePunchDiagnosisInput {
  readonly directUdpSucceeded: boolean;
  readonly stunFakeIpDetected: boolean;
  readonly stunReachable: boolean;
  readonly portChangesByDest: boolean;
  readonly ipChangesByDest: boolean;
  readonly unsolicitedInboundDropped: boolean;
}

export interface NatHolePunchDiagnosisOutcome {
  readonly kind: NatHolePunchDiagnosisKind;
  readonly label: string;
  readonly detail: string;
}

export function evaluateNatHolePunchDiagnosis(
  input: NatHolePunchDiagnosisInput,
): NatHolePunchDiagnosisOutcome {
  return evalNetworkWasm<
    { input: NatHolePunchDiagnosisInput },
    NatHolePunchDiagnosisOutcome
  >('diagnostics_nat_hole_punch_diagnosis', { input });
}

export interface MeasuredRouteCandidateInput {
  readonly id: string;
  readonly pathKind: string;
  readonly measuredGoodputKbps: number;
  readonly lossPct: number;
  readonly rttMs: number;
  readonly probeAgeMs: number;
  readonly reachable: boolean;
}

export interface MeasuredRouteScoredCandidate {
  readonly id: string;
  readonly pathKind: string;
  readonly score: number;
  readonly fresh: boolean;
  readonly reachable: boolean;
  readonly measuredGoodputKbps: number;
  readonly lossPct: number;
  readonly rttMs: number;
}

export interface MeasuredRouteRankOutcome {
  readonly bestId?: string;
  readonly ranked: MeasuredRouteScoredCandidate[];
}

export function rankMeasuredRoutes(
  candidates: readonly MeasuredRouteCandidateInput[],
): MeasuredRouteRankOutcome {
  return evalNetworkWasm<
    { candidates: readonly MeasuredRouteCandidateInput[] },
    MeasuredRouteRankOutcome
  >('diagnostics_measured_route_rank', { candidates });
}
