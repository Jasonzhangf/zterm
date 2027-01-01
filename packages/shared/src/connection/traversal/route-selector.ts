// @policy-table
import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';
import type { MeasuredRouteCandidateInput } from '../../diagnostics/network-diagnostics-chips';
import type {
  TraversalPlanCandidate,
  TraversalResolvedPath,
  TraversalRouteHealthRecord,
  TraversalRouteSelection,
  TraversalRouteSelectionDiagnostic,
} from './types';
import type {
  TraversalRouteHealthCache,
  TraversalRouteHealthScope,
} from './route-health-cache';

interface SelectTraversalRouteOptions {
  candidates: TraversalPlanCandidate[];
  healthCache?: Pick<TraversalRouteHealthCache, 'get'>;
  scope?: TraversalRouteHealthScope;
  traversalPathPriority?: TraversalResolvedPath[];
  networkKind?: 'wifi' | 'ethernet' | 'cellular' | 'unknown';
  measuredRoutes?: Readonly<Record<string, Omit<MeasuredRouteCandidateInput, 'id' | 'pathKind'>>>;
}

interface WasmRouteDiagnostic {
  candidateId?: string;
  path: TraversalResolvedPath;
  endpoint: string;
  selectable: boolean;
  score: number;
  tierCost: number;
  healthCost: number;
  reasons: string[];
}

interface WasmRouteSelection {
  selectedIndex: number | null;
  diagnostics: WasmRouteDiagnostic[];
}

function serializeHealthRecord(record: TraversalRouteHealthRecord | null) {
  return (record && {
    status: record.status,
    rttMs: record.rttMs ?? null,
    error: record.error ?? null,
  }) || null;
}

function serializeMeasuredRoute(measured: Omit<MeasuredRouteCandidateInput, 'id' | 'pathKind'> | undefined) {
  return (measured && {
    measuredGoodputKbps: measured.measuredGoodputKbps,
    lossPct: measured.lossPct,
    rttMs: measured.rttMs,
    probeAgeMs: measured.probeAgeMs,
    reachable: measured.reachable,
  }) || null;
}

export function selectBestTraversalRoute(options: SelectTraversalRouteOptions): TraversalRouteSelection {
  const scope = options.scope || {};
  function readHealth(candidate: TraversalPlanCandidate): TraversalRouteHealthRecord | null {
    return options.healthCache?.get(scope, candidate) ?? null;
  }
  const healthRecords: Array<TraversalRouteHealthRecord | null> = Array.from(options.candidates, readHealth);
  function toWasmCandidate(candidate: TraversalPlanCandidate, index: number) {
    const record = healthRecords[index] ?? null;
    const measuredKey = candidate.id ?? candidate.endpoint;
    const measured = (options.measuredRoutes && (options.measuredRoutes[measuredKey] ?? options.measuredRoutes[candidate.path])) || undefined;
    return {
      id: candidate.id ?? null,
      path: candidate.path,
      endpoint: candidate.endpoint,
      health: serializeHealthRecord(record),
      measured: serializeMeasuredRoute(measured),
    };
  }
  const outcome = evalNetworkWasm<
    {
      candidates: Array<{
        id: string | null;
        path: TraversalResolvedPath;
        endpoint: string;
        health: { status: string; rttMs: number | null; error: string | null } | null;
        measured: {
          measuredGoodputKbps: number;
          lossPct: number;
          rttMs: number;
          probeAgeMs: number;
          reachable: boolean;
        } | null;
      }>;
      pathPriority: TraversalResolvedPath[] | null;
      networkKind: string | null;
    },
    WasmRouteSelection
  >('route_selector_select_route', {
    candidates: Array.from(options.candidates, toWasmCandidate),
    pathPriority: options.traversalPathPriority ?? null,
    networkKind: options.networkKind ?? null,
  });
  function attachHealth(item: WasmRouteDiagnostic, index: number): TraversalRouteSelectionDiagnostic {
    const record = healthRecords[index];
    return {
      ...item,
      ...(record && { health: record }),
    };
  }
  const diagnostics: TraversalRouteSelectionDiagnostic[] = Array.from(outcome.diagnostics, attachHealth);
  const selected = (outcome.selectedIndex !== null && options.candidates[outcome.selectedIndex]) || null;
  return { selected, diagnostics };
}
