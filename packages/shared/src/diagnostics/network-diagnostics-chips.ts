import { bindTypedChips, chip, type CompositeChip } from '../fsm/chips';
import { decideRow } from '../fsm/table-engine';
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
> = bindTypedChips(
  'diagnostics.layer_status_rollup.chips',
  'layer_check_items',
  'layer_status_summary',
  [
    chip<
      typeof DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
      DiagnosticLayerRollupInput,
      {
        readonly layer: DiagnosticLayerId;
        readonly checks: DiagnosticCheckItem[];
        readonly passedCount: number;
        readonly allSkipped: boolean;
        readonly hasFail: boolean;
        readonly hasWarn: boolean;
      }
    >(
      'aggregate_layer_check_counts',
      'layer_check_items',
      'aggregated_layer_facts',
      'Pure',
      (_ctx, input) => ({
        layer: input.layer,
        checks: input.checks,
        passedCount: input.checks.filter((c) => c.ok).length,
        allSkipped:
          input.checks.length > 0
          && input.checks.every((c) => c.status === 'skipped'),
        hasFail: input.checks.some((c) => c.status === 'fail'),
        hasWarn: input.checks.some((c) => c.status === 'warn'),
      }),
    ),
    chip<
      typeof DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
      {
        readonly layer: DiagnosticLayerId;
        readonly checks: DiagnosticCheckItem[];
        readonly passedCount: number;
        readonly allSkipped: boolean;
        readonly hasFail: boolean;
        readonly hasWarn: boolean;
      },
      DiagnosticLayerSummary
    >(
      'decide_layer_rollup_status',
      'aggregated_layer_facts',
      'layer_status_summary',
      'Pure',
      (ctx, facts) => {
        const status = decideRow(
          ctx.table,
          (row) =>
            row.allSkipped === facts.allSkipped
            && (row.hasFail === undefined || row.hasFail === facts.hasFail)
            && (row.hasWarn === undefined || row.hasWarn === facts.hasWarn),
        ).status;
        return {
          layer: facts.layer,
          title: ctx.layerTitles[facts.layer],
          status,
          passedCount: facts.passedCount,
          totalCount: facts.checks.length,
          checks: facts.checks,
        };
      },
    ),
  ],
);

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
> = bindTypedChips(
  'diagnostics.dns_target_classify.chips',
  'dns_target_candidate',
  'dns_target_execution_plan',
  [
    chip<
      typeof DIAGNOSTIC_DNS_TARGET_TABLE,
      DiagnosticDnsTargetInput,
      {
        readonly host: string | null;
        readonly hasValidHost: boolean;
        readonly isIpLiteral: boolean;
        readonly hasCustomDnsLookup: boolean;
      }
    >(
      'parse_dns_target_host_and_ip_literal',
      'dns_target_candidate',
      'parsed_dns_target_facts',
      'Pure',
      (_ctx, input) => {
        const host = parseDiagnosticHostname(input.url);
        return {
          host,
          hasValidHost: host !== null,
          isIpLiteral: host !== null ? isDiagnosticIpLiteral(host) : false,
          hasCustomDnsLookup: input.hasCustomDnsLookup,
        };
      },
    ),
    chip<
      typeof DIAGNOSTIC_DNS_TARGET_TABLE,
      {
        readonly host: string | null;
        readonly hasValidHost: boolean;
        readonly isIpLiteral: boolean;
        readonly hasCustomDnsLookup: boolean;
      },
      DiagnosticDnsTargetOutput
    >(
      'decide_dns_target_probe_mode',
      'parsed_dns_target_facts',
      'dns_target_execution_plan',
      'Pure',
      (table, facts) => ({
        mode: decideRow(table,
          (row) =>
            row.hasValidHost === facts.hasValidHost
            && (row.isIpLiteral === undefined || row.isIpLiteral === facts.isIpLiteral)
            && (
              row.hasCustomDnsLookup === undefined
              || row.hasCustomDnsLookup === facts.hasCustomDnsLookup
            ),
        ).mode,
        host: facts.host,
      }),
    ),
  ],
);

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
> = bindTypedChips(
  'diagnostics.topology_summary.chips',
  'three_node_probe_facts',
  'topology_relationship_summary',
  [
    chip<
      typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
      DiagnosticTopologySummaryInput,
      {
        readonly input: DiagnosticTopologySummaryInput;
        readonly relayAndDirectBothDown: boolean;
        readonly daemonOfflineWithoutDirect: boolean;
        readonly hasReachableDirect: boolean;
        readonly hasRtcOrTurnChannel: boolean;
      }
    >(
      'derive_topology_reachability_predicates',
      'three_node_probe_facts',
      'topology_reachability_predicates',
      'Pure',
      (_ctx, input) => {
        const hasReachableDirect = input.reachableDirectProbes.length > 0;
        return {
          input,
          relayAndDirectBothDown: !input.relayHttpsOk && !hasReachableDirect,
          daemonOfflineWithoutDirect:
            input.relayDaemonObserved
            && !input.relayDaemonOnline
            && !hasReachableDirect,
          hasReachableDirect,
          hasRtcOrTurnChannel: input.p2pReady || input.turnReady,
        };
      },
    ),
    chip<
      typeof DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
      {
        readonly input: DiagnosticTopologySummaryInput;
        readonly relayAndDirectBothDown: boolean;
        readonly daemonOfflineWithoutDirect: boolean;
        readonly hasReachableDirect: boolean;
        readonly hasRtcOrTurnChannel: boolean;
      },
      DiagnosticTopologySummaryOutput
    >(
      'decide_and_format_topology_relationship',
      'topology_reachability_predicates',
      'topology_relationship_summary',
      'Pure',
      (table, facts) => {
        const kind = decideRow(table,
          (row) =>
            row.relayAndDirectBothDown === facts.relayAndDirectBothDown
            && (
              row.daemonOfflineWithoutDirect === undefined
              || row.daemonOfflineWithoutDirect === facts.daemonOfflineWithoutDirect
            )
            && (
              row.hasReachableDirect === undefined
              || row.hasReachableDirect === facts.hasReachableDirect
            )
            && (
              row.hasRtcOrTurnChannel === undefined
              || row.hasRtcOrTurnChannel === facts.hasRtcOrTurnChannel
            ),
        ).kind;

        const {
          daemonDisplayName,
          relayHttpsOk,
          relayHttpsRttMs,
          relayDaemonObserved,
          relayDaemonOnline,
          reachableDirectProbes,
          p2pReady,
          turnReady,
        } = facts.input;

        let relationshipSummary: string;
        switch (kind) {
          case 'all-unreachable':
            relationshipSummary = `本机到 Relay 与 ${daemonDisplayName} 直连均不通，请先检查本机网络或代理设置。`;
            break;
          case 'daemon-offline-on-relay':
            relationshipSummary = `本机 → Relay 正常 (${relayHttpsRttMs ?? '--'}ms)，但 Relay ↔ ${daemonDisplayName} 离线且无可用直连，请检查目标机器 Daemon。`;
            break;
          case 'direct-daemon-reachable': {
            const fastest = reachableDirectProbes.reduce((a, b) =>
              (a.rttMs ?? 9999) <= (b.rttMs ?? 9999) ? a : b,
            );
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
    ),
  ],
);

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
> = bindTypedChips(
  'diagnostics.report_upload_route.chips',
  'diagnostics_upload_targets',
  'diagnostics_upload_strategy',
  [
    chip<
      typeof DIAGNOSTIC_REPORT_UPLOAD_TABLE,
      DiagnosticReportUploadRouteInput,
      {
        readonly hasRelayWsCredentials: boolean;
        readonly hasReachableDaemonHttp: boolean;
        readonly hasHttpBaseUrl: boolean;
      }
    >(
      'inspect_upload_endpoints_and_layer2_reachability',
      'diagnostics_upload_targets',
      'normalized_upload_route_facts',
      'Pure',
      (_ctx, input) => ({
        hasRelayWsCredentials: Boolean(
          input.relayWsDevicesUrl?.trim() && input.relayWsAccessToken?.trim(),
        ),
        hasReachableDaemonHttp: input.checks.some(
          (c) => c.layer === 'server' && c.id.startsWith('daemon-') && c.ok,
        ),
        hasHttpBaseUrl: input.normalizedHttpBaseUrl.length > 0,
      }),
    ),
    chip<
      typeof DIAGNOSTIC_REPORT_UPLOAD_TABLE,
      {
        readonly hasRelayWsCredentials: boolean;
        readonly hasReachableDaemonHttp: boolean;
        readonly hasHttpBaseUrl: boolean;
      },
      DiagnosticReportUploadStrategy
    >(
      'decide_diagnostics_report_upload_strategy',
      'normalized_upload_route_facts',
      'diagnostics_upload_strategy',
      'Pure',
      (table, facts) =>
        decideRow(table,
          (row) =>
            row.hasRelayWsCredentials === facts.hasRelayWsCredentials
            && (
              row.hasReachableDaemonHttp === undefined
              || row.hasReachableDaemonHttp === facts.hasReachableDaemonHttp
            )
            && (
              row.hasHttpBaseUrl === undefined
              || row.hasHttpBaseUrl === facts.hasHttpBaseUrl
            ),
        ).strategy,
    ),
  ],
);
