// @policy-pep: route diagnostics projection/formatting only; route choice comes from route-selector PDP.
import type { RelayEndpointCandidate } from '../relay-directory';
import type {
  TraversalPlanCandidate,
  TraversalResolvedPath,
  TraversalRouteSelectionDiagnostic,
} from './types';
import type { TraversalRouteHealthCache } from './route-health-cache';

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
