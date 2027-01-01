import { DIAGNOSTIC_LAYER_STATUS_ROLLUP_TABLE, DIAGNOSTIC_DNS_TARGET_TABLE, DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE, DIAGNOSTIC_REPORT_UPLOAD_TABLE } from './network-diagnostics-chips.tables.generated';
// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';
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

const evalDiagSessionChip = makeV3Chip<
  Record<string, unknown>,
  Record<string, unknown>
>('diagnostics_session_eval');

export function isDiagnosticIpLiteral(host: string): boolean {
  return (evalDiagSessionChip({ op: 'is-ip-literal', host }) as { isIpLiteral: boolean }).isIpLiteral;
}

export function parseDiagnosticHostname(rawUrl: string | null | undefined): string | null {
  return (evalDiagSessionChip({ op: 'parse-hostname', rawUrl: rawUrl ?? '' }) as { hostname: string | null }).hostname;
}

export function normalizeDiagnosticBaseUrl(rawUrl: string | null | undefined): string {
  return (evalDiagSessionChip({ op: 'normalize-base-url', rawUrl: rawUrl ?? '' }) as { url: string }).url;
}

export function extractDiagnosticCandidateIp(cand: string): string {
  return (evalDiagSessionChip({ op: 'extract-candidate-ip', candidate: cand }) as { ip: string }).ip;
}

export type DiagnosticLayerStatusRow = {
  readonly allSkipped: boolean;
  readonly hasFail: boolean | undefined;
  readonly hasWarn: boolean | undefined;
  readonly status: DiagnosticCheckStatus;
};

export interface DiagnosticLayerRollupInput {
  readonly layer: DiagnosticLayerId;
  readonly checks: DiagnosticCheckItem[];
}

export const DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT = Object.freeze({
  table: DIAGNOSTIC_LAYER_STATUS_ROLLUP_TABLE,
  layerTitles: DIAGNOSTIC_LAYER_TITLES,
});

function toCheckStatusSummary(check: DiagnosticCheckItem) {
  return { ok: check.ok, status: check.status };
}

function runLayerStatusRollup(
  ctx: typeof DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
  input: DiagnosticLayerRollupInput,
): DiagnosticLayerSummary {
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
      checks: Array.from(input.checks, toCheckStatusSummary),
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
}

export const DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
  DiagnosticLayerRollupInput,
  DiagnosticLayerSummary
> = createWasmCompositeChip('diagnostics_layer_status_rollup', runLayerStatusRollup);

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

export interface DiagnosticDnsTargetInput {
  readonly url: string;
  readonly hasCustomDnsLookup: boolean;
}

export interface DiagnosticDnsTargetOutput {
  readonly mode: DiagnosticDnsTargetMode;
  readonly host: string | null;
}

function runDnsTargetClassify(
  table: typeof DIAGNOSTIC_DNS_TARGET_TABLE,
  input: DiagnosticDnsTargetInput,
): DiagnosticDnsTargetOutput {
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
}

export const DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_DNS_TARGET_TABLE,
  DiagnosticDnsTargetInput,
  DiagnosticDnsTargetOutput
> = createWasmCompositeChip('diagnostics_dns_target_classify', runDnsTargetClassify);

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

const RELAY_ONLINE_SUFFIX: Readonly<Record<'true' | 'false', string>> = {
  true: ' · 双端已注册',
  false: ' · Daemon 未连 Relay',
};

function formatTopologyDirect(input: DiagnosticTopologySummaryInput, fastestIdx: number | null): string {
  const fastest = input.reachableDirectProbes[fastestIdx ?? 0]!;
  const relaySuffix = (input.relayDaemonObserved && RELAY_ONLINE_SUFFIX[String(Boolean(input.relayDaemonOnline)) as 'true' | 'false']) || '';
  const relayState = (input.relayHttpsOk && `在线 (${input.relayHttpsRttMs ?? '--'}ms)`) || '不可达';
  return `本机 → ${input.daemonDisplayName} 直连可达 (${fastest.host} · ${fastest.rttMs ?? '--'}ms)，Relay ${relayState}${relaySuffix}。`;
}

function formatTopologyP2pOrTurn(input: DiagnosticTopologySummaryInput): string {
  const parts: string[] = [];
  input.p2pReady && parts.push('WebRTC P2P 打洞');
  input.turnReady && parts.push('Relay TURN 中继');
  return `本机 → Relay 正常 (${input.relayHttpsRttMs ?? '--'}ms)，Relay ↔ ${input.daemonDisplayName} 在线；直连 IP 不可达，可通过 ${parts.join(' / ')} 接入。`;
}

interface TopologyFormatter {
  (input: DiagnosticTopologySummaryInput, fastestIdx: number | null): string;
}

function fmtAllUnreachable(input: DiagnosticTopologySummaryInput): string {
  return `本机到 Relay 与 ${input.daemonDisplayName} 直连均不通，请先检查本机网络或代理设置。`;
}

function fmtDaemonOffline(input: DiagnosticTopologySummaryInput): string {
  return `本机 → Relay 正常 (${input.relayHttpsRttMs ?? '--'}ms)，但 Relay ↔ ${input.daemonDisplayName} 离线且无可用直连，请检查目标机器 Daemon。`;
}

function fmtRelayOnly(input: DiagnosticTopologySummaryInput): string {
  const status = (input.relayHttpsOk && '通') || '不通';
  return `本机 → Relay ${status}，但无可用直连或 WebRTC/TURN 通道到达 ${input.daemonDisplayName}。`;
}

const TOPOLOGY_FORMATTERS: Readonly<Record<DiagnosticTopologyRelationshipKind, TopologyFormatter>> = {
  'all-unreachable': fmtAllUnreachable,
  'daemon-offline-on-relay': fmtDaemonOffline,
  'direct-daemon-reachable': formatTopologyDirect,
  'relay-p2p-or-turn-reachable': formatTopologyP2pOrTurn,
  'relay-only-no-data-channel': fmtRelayOnly,
};

function runTopologySummary(
  table: typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
  input: DiagnosticTopologySummaryInput,
): DiagnosticTopologySummaryOutput {
  const outcome = evalNetworkWasm<{
    table: typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE;
    input: DiagnosticTopologySummaryInput;
  }, { kind: DiagnosticTopologyRelationshipKind; fastestProbeIndex: number | null }>(
    'diagnostics_topology_summary',
    { table, input },
  );
  return {
    kind: outcome.kind,
    relationshipSummary: TOPOLOGY_FORMATTERS[outcome.kind](input, outcome.fastestProbeIndex),
  };
}

export const DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
  DiagnosticTopologySummaryInput,
  DiagnosticTopologySummaryOutput
> = createWasmCompositeChip('diagnostics_topology_summary', runTopologySummary);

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

export interface DiagnosticReportUploadRouteInput {
  readonly checks: readonly DiagnosticCheckItem[];
  readonly normalizedHttpBaseUrl: string;
  readonly relayWsDevicesUrl?: string | null;
  readonly relayWsAccessToken?: string | null;
}

function toCheckIdOk(check: DiagnosticCheckItem) {
  return { layer: check.layer, id: check.id, ok: check.ok };
}

function runReportUploadRoute(
  table: typeof DIAGNOSTIC_REPORT_UPLOAD_TABLE,
  input: DiagnosticReportUploadRouteInput,
): DiagnosticReportUploadStrategy {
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
      checks: Array.from(input.checks, toCheckIdOk),
      normalizedHttpBaseUrl: input.normalizedHttpBaseUrl,
      relayWsDevicesUrl: input.relayWsDevicesUrl ?? null,
      relayWsAccessToken: input.relayWsAccessToken ?? null,
    },
  }).strategy;
}

export const DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS: CompositeChip<
  typeof DIAGNOSTIC_REPORT_UPLOAD_TABLE,
  DiagnosticReportUploadRouteInput,
  DiagnosticReportUploadStrategy
> = createWasmCompositeChip('diagnostics_report_upload_route', runReportUploadRoute);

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

export { DIAGNOSTIC_LAYER_STATUS_ROLLUP_TABLE, DIAGNOSTIC_DNS_TARGET_TABLE, DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE, DIAGNOSTIC_REPORT_UPLOAD_TABLE };
