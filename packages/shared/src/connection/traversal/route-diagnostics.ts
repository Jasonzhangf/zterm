// @policy-pep: route diagnostics projection/formatting only; route choice comes from route-selector PDP.
import type { RelayEndpointCandidate } from '../relay-directory';
import type {
  TraversalResolvedPath,
  TraversalRouteSelectionDiagnostic } from './types';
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

export const TRAVERSAL_ROUTE_DIAGNOSTIC_LABEL_TABLE: Readonly<Record<TraversalResolvedPath, string>> =
  Object.freeze({
    lan: 'LAN',
    'rtc-direct': 'WebRTC',
    tailscale: 'Tailscale',
    ipv6: 'IPv6',
    ipv4: 'IPv4',
    'rtc-relay': 'Relay RTC' });
