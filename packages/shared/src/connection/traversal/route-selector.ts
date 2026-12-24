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

export function selectBestTraversalRoute(options: SelectTraversalRouteOptions): TraversalRouteSelection {
  const scope = options.scope || {};
  const healthRecords: Array<TraversalRouteHealthRecord | null> = options.candidates.map(
    (candidate) => options.healthCache?.get(scope, candidate) ?? null,
  );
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
    candidates: options.candidates.map((candidate, index) => {
      const record = healthRecords[index];
      const measuredKey = candidate.id ?? candidate.endpoint;
      const measured = options.measuredRoutes
        ? (options.measuredRoutes[measuredKey] ?? options.measuredRoutes[candidate.path])
        : undefined;
      return {
        id: candidate.id ?? null,
        path: candidate.path,
        endpoint: candidate.endpoint,
        health: record
          ? {
            status: record.status,
            rttMs: record.rttMs ?? null,
            error: record.error ?? null,
          }
          : null,
        measured: measured
          ? {
            measuredGoodputKbps: measured.measuredGoodputKbps,
            lossPct: measured.lossPct,
            rttMs: measured.rttMs,
            probeAgeMs: measured.probeAgeMs,
            reachable: measured.reachable,
          }
          : null,
      };
    }),
    pathPriority: options.traversalPathPriority ?? null,
    networkKind: options.networkKind ?? null,
  });
  const diagnostics: TraversalRouteSelectionDiagnostic[] = outcome.diagnostics.map((item, index) => {
    const record = healthRecords[index];
    return {
      ...item,
      ...(record ? { health: record } : {}),
    };
  });
  const selected = outcome.selectedIndex === null
    ? null
    : options.candidates[outcome.selectedIndex] ?? null;
  return { selected, diagnostics };
}