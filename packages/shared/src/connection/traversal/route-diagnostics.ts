// @policy-table
import type { RelayEndpointCandidate } from '../relay-directory';
import { selectBestTraversalRoute } from './route-selector.ts';
import type {
  TraversalPlanCandidate,
  TraversalResolvedPath,
  TraversalRouteHealthRecord,
  TraversalRouteSelectionDiagnostic,
} from './types';
import type { TraversalRouteHealthCache, TraversalRouteHealthScope } from './route-health-cache';

export interface RouteDiagnosticsSummary {
  badge: string;
  selectedPath: TraversalResolvedPath | null;
  selectedCandidateId?: string;
  selectedEndpoint?: string;
  selectedRttLabel?: string;
  lastSuccessLabel?: string;
  lastErrorLabel?: string;
  attempts: TraversalRouteSelectionDiagnostic[];
}

export interface BuildRouteDiagnosticsOptions {
  accountId?: string;
  daemonHostId?: string;
  endpointCandidates?: RelayEndpointCandidate[];
  traversalPathPriority?: TraversalResolvedPath[];
  routeHealthCache?: Pick<TraversalRouteHealthCache, 'get' | 'list'>;
}

function asString(value?: string | null) {
  return (value || '').trim();
}

export const TRAVERSAL_ROUTE_DIAGNOSTIC_LABEL_TABLE: Readonly<Record<TraversalResolvedPath, string>> =
  Object.freeze({
    lan: 'LAN',
    'rtc-direct': 'WebRTC',
    tailscale: 'Tailscale',
    ipv6: 'IPv6',
    ipv4: 'IPv4',
    'rtc-relay': 'Relay RTC',
  });

function formatRouteLabel(path: TraversalResolvedPath) {
  return TRAVERSAL_ROUTE_DIAGNOSTIC_LABEL_TABLE[path];
}

function formatAgeLabel(updatedAt: number) {
const minutes = Math.floor(Math.max(0, Date.now() - updatedAt) / 60000);
return (minutes < 1) ? (() => { return 'just now'; })() : (minutes < 60) ? (() => { return `${minutes} min ago`; })() : (() => {
const hours = Math.floor(minutes / 60);
return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
})();
}

const buildWsCandidate = (
  path: Exclude<TraversalResolvedPath, 'rtc-direct' | 'rtc-relay'>,
) => (id: string, endpoint: RelayEndpointCandidate): TraversalPlanCandidate => {
  const endpointLabel =
    asString(endpoint.host) || asString(endpoint.wsUrl) || asString(endpoint.relayHostId) || id;
  return {
    id,
    kind: 'ws',
    path,
    endpoint: endpointLabel,
    url: asString(endpoint.wsUrl) || `ws://${endpointLabel}`,
  };
};

export const ENDPOINT_CANDIDATE_PROJECTION_TABLE: Readonly<
  Record<RelayEndpointCandidate['kind'], (id: string, endpoint: RelayEndpointCandidate) => TraversalPlanCandidate>
> = Object.freeze({
  'rtc-direct': (id, endpoint) => {
    const relayHostId = asString(endpoint.relayHostId) || id;
    return {
      id,
      kind: 'rtc',
      path: 'rtc-direct',
      endpoint: asString(endpoint.host) && endpoint.port ? `${asString(endpoint.host)}:${endpoint.port}` : relayHostId,
      signalUrl: asString(endpoint.wsUrl) || `wss://${relayHostId || 'relay.invalid'}`,
      iceServers: [],
      iceTransportPolicy: 'all',
    };
  },
  'relay-rtc': (id, endpoint) => {
    const relayHostId = asString(endpoint.relayHostId) || id;
    return {
      id,
      kind: 'rtc',
      path: 'rtc-relay',
      endpoint: relayHostId || id,
      signalUrl: asString(endpoint.wsUrl) || `wss://${relayHostId || 'relay.invalid'}`,
      iceServers: [],
      iceTransportPolicy: 'relay',
    };
  },
  lan: buildWsCandidate('ipv4'),
  tailscale: buildWsCandidate('tailscale'),
  ipv6: buildWsCandidate('ipv6'),
  ipv4: buildWsCandidate('ipv4'),
});

function buildTraversalRouteCandidates(endpointCandidates: RelayEndpointCandidate[]): TraversalPlanCandidate[] {
  const seen = new Set<string>();
  const candidates: TraversalPlanCandidate[] = [];

  __policyT1: for (const endpoint of endpointCandidates) {
    const id = asString(endpoint.id) || `${endpoint.kind}:${endpoint.host || endpoint.wsUrl || endpoint.relayHostId || 'route'}`;
    for (let __policyOnce1 = (!id || seen.has(id)) ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
    seen.add(id);
    ((Object.prototype.hasOwnProperty.call(ENDPOINT_CANDIDATE_PROJECTION_TABLE, endpoint.kind)) ? (() => {
      candidates.push(ENDPOINT_CANDIDATE_PROJECTION_TABLE[endpoint.kind](id, endpoint));
    })() : undefined);
  }

  return candidates;
}

function pickNewestRecord(records: TraversalRouteHealthRecord[], status: TraversalRouteHealthRecord['status']) {
  return records
    .filter((record) => record.status === status)
    .sort((left, right) => right.updatedAt - left.updatedAt || left.key.localeCompare(right.key))[0] || null;
}

export function buildRouteDiagnosticsSummary(options: BuildRouteDiagnosticsOptions): RouteDiagnosticsSummary | null {
const candidates = buildTraversalRouteCandidates(options.endpointCandidates || []);
return (candidates.length === 0) ? (() => {
    return null;
  })() : (() => {
const scope: TraversalRouteHealthScope = {
    accountId: options.accountId,
    daemonHostId: options.daemonHostId,
  };
const healthCache = options.routeHealthCache;
const selection = selectBestTraversalRoute({
    candidates,
    healthCache,
    scope,
    traversalPathPriority: options.traversalPathPriority,
  });
const records = healthCache?.list(scope) || [];
const selected = selection.selected;
const selectedDiagnostic = selection.diagnostics.find((item) =>
    item.candidateId === selected?.id
    && item.path === selected?.path
    && item.endpoint === selected?.endpoint,
  ) || null;
const selectedHealth = selectedDiagnostic?.health || null;
const latestSuccess = pickNewestRecord(records, 'success');
const latestFailure = pickNewestRecord(records, 'failure') || pickNewestRecord(records, 'auth-failure');
return {
    badge: selected ? `Route ${formatRouteLabel(selected.path)}` : 'Route unknown',
    selectedPath: selected?.path || null,
    selectedCandidateId: selected?.id,
    selectedEndpoint: selected?.endpoint,
    selectedRttLabel: selectedHealth?.status === 'success' && typeof selectedHealth.rttMs === 'number'
      ? `${selectedHealth.rttMs}ms`
      : undefined,
    lastSuccessLabel: latestSuccess ? formatAgeLabel(latestSuccess.updatedAt) : undefined,
    lastErrorLabel: latestFailure
      ? `${latestFailure.error || 'route failed'} · ${formatAgeLabel(latestFailure.updatedAt)}`
      : undefined,
    attempts: selection.diagnostics,
  };
})();
}
