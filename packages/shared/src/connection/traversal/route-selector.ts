import { DEFAULT_TRAVERSAL_PATH_PRIORITY, normalizeTraversalPathPriority } from './policy.ts';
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
}

const ROUTE_TIER_SPAN = 100;
const UNKNOWN_ROUTE_HEALTH_COST = 20;

const ROUTE_FAMILY_EQUIVALENTS_TABLE: Readonly<Partial<Record<TraversalResolvedPath, readonly TraversalResolvedPath[]>>> = {
  ipv4: ['ipv4', 'ipv6'],
  ipv6: ['ipv4', 'ipv6'],
};

const ROUTE_HEALTH_STATUS_COST_TABLE: Readonly<
  Record<
    TraversalRouteHealthRecord['status'],
    {
      baseCost: number;
      formatReasons: (record: TraversalRouteHealthRecord) => string[];
      rttBonus?: (rttMs: number) => number;
    }
  >
> = {
  'auth-failure': {
    baseCost: 900,
    formatReasons: (r) => [`health:auth-failure:${r.error || 'auth failed'}`],
  },
  failure: {
    baseCost: 500,
    formatReasons: (r) => [`health:failure:${r.error || 'failed'}`],
  },
  success: {
    baseCost: -1000,
    formatReasons: (r) =>
      typeof r.rttMs === 'number' && Number.isFinite(r.rttMs)
        ? ['health:recent-success', `rtt:${r.rttMs}`]
        : ['health:recent-success'],
    rttBonus: (rttMs) => Math.max(0, Math.min(100, Math.floor(rttMs / 10))),
  },
};

function routeTierIndex(path: TraversalResolvedPath, priority: TraversalResolvedPath[]): number {
  const family = ROUTE_FAMILY_EQUIVALENTS_TABLE[path] ?? [path];
  const indices = family.map((member) => priority.indexOf(member)).filter((idx) => idx >= 0);
  return indices.length > 0 ? Math.min(...indices) : priority.length;
}

function evaluateHealthCost(record: TraversalRouteHealthRecord | null, reasons: string[]): number {
  if (!record) {
    reasons.push('health:unknown');
    return UNKNOWN_ROUTE_HEALTH_COST;
  }
  const spec = ROUTE_HEALTH_STATUS_COST_TABLE[record.status];
  reasons.push(...spec.formatReasons(record));
  const bonus = spec.rttBonus && typeof record.rttMs === 'number' && Number.isFinite(record.rttMs)
    ? spec.rttBonus(record.rttMs)
    : 0;
  return spec.baseCost + bonus;
}

export function selectBestTraversalRoute(options: SelectTraversalRouteOptions): TraversalRouteSelection {
  const priority = normalizeTraversalPathPriority(
    options.traversalPathPriority || DEFAULT_TRAVERSAL_PATH_PRIORITY,
  ) as TraversalResolvedPath[];
  const scope = options.scope || {};

  const diagnostics: TraversalRouteSelectionDiagnostic[] = options.candidates.map((candidate) => {
    const reasons: string[] = [];
    const health = options.healthCache?.get(scope, candidate) || null;
    const basePathCost = routeTierIndex(candidate.path, priority) * ROUTE_TIER_SPAN;
    const healthCostValue = evaluateHealthCost(health, reasons);
    const score = basePathCost + healthCostValue;
    const selectable = !health || health.status === 'success';
    reasons.unshift(`path-cost:${basePathCost}`, `priority:${priority.indexOf(candidate.path)}`, `health-cost:${healthCostValue}`);
    return {
      candidateId: candidate.id,
      path: candidate.path,
      endpoint: candidate.endpoint,
      selectable,
      score,
      tierCost: basePathCost,
      healthCost: healthCostValue,
      reasons,
      ...(health ? { health } : {}),
    };
  });

  const selectableDiagnostics = diagnostics.filter((d) => d.selectable);
  const basePool = selectableDiagnostics.length > 0 ? selectableDiagnostics : diagnostics;
  const nonLanInPool = options.networkKind === 'cellular'
    ? basePool.filter((d) => d.path !== 'lan')
    : [];
  const selectionPool = nonLanInPool.length > 0 ? nonLanInPool : basePool;
  const selectedDiagnostic = [...selectionPool].sort(
    (l, r) =>
      (l.tierCost ?? l.score) - (r.tierCost ?? r.score)
      || l.healthCost! - r.healthCost!
      || priority.indexOf(l.path) - priority.indexOf(r.path)
      || l.endpoint.localeCompare(r.endpoint),
  )[0] || null;
  const selected = selectedDiagnostic
    ? options.candidates.find((c) => c.path === selectedDiagnostic.path && c.endpoint === selectedDiagnostic.endpoint && c.id === selectedDiagnostic.candidateId) || null
    : null;

  return { selected, diagnostics };
}
