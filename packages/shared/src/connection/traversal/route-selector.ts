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
}

const FAILURE_ROUTE_PENALTY = 500;
const AUTH_FAILURE_ROUTE_PENALTY = 900;
const SUCCESS_ROUTE_LEASE_BONUS = -1000;
const ROUTE_TIER_SPAN = 100;
const HEALTH_BONUS_SCALE = 10;

function routeTierIndex(path: TraversalResolvedPath, priority: TraversalResolvedPath[]) {
  // IPv4 and IPv6 are the same UDP-direct tier. Use the earliest position of
  // either family so both share a tier without reordering unrelated paths,
  // while DEFAULT_TRAVERSAL_PATH_PRIORITY orders ipv4 before ipv6 for tie-breaks.
  if (path === 'ipv4' || path === 'ipv6') {
    const ipv6Index = priority.indexOf('ipv6');
    const ipv4Index = priority.indexOf('ipv4');
    const familyIndex = ipv6Index >= 0 && ipv4Index >= 0
      ? Math.min(ipv6Index, ipv4Index)
      : ipv6Index >= 0
        ? ipv6Index
        : ipv4Index;
    return familyIndex >= 0 ? familyIndex : priority.length;
  }
  const index = priority.indexOf(path);
  return index >= 0 ? index : priority.length;
}

function pathCost(
  candidate: TraversalPlanCandidate,
  priority: TraversalResolvedPath[],
) {
  const tierCost = routeTierIndex(candidate.path, priority) * ROUTE_TIER_SPAN;
  return tierCost;
}

function healthCost(record: TraversalRouteHealthRecord | null, reasons: string[]) {
  if (!record) {
    reasons.push('health:unknown');
    return 20;
  }
  if (record.status === 'auth-failure') {
    reasons.push(`health:auth-failure:${record.error || 'auth failed'}`);
    return AUTH_FAILURE_ROUTE_PENALTY;
  }
  if (record.status === 'failure') {
    reasons.push(`health:failure:${record.error || 'failed'}`);
    return FAILURE_ROUTE_PENALTY;
  }
  reasons.push('health:recent-success');
  if (typeof record.rttMs === 'number' && Number.isFinite(record.rttMs)) {
    reasons.push(`rtt:${record.rttMs}`);
    return SUCCESS_ROUTE_LEASE_BONUS + Math.max(0, Math.min(100, Math.floor(record.rttMs / HEALTH_BONUS_SCALE)));
  }
  return SUCCESS_ROUTE_LEASE_BONUS;
}

export function selectBestTraversalRoute(options: SelectTraversalRouteOptions): TraversalRouteSelection {
  const priority = normalizeTraversalPathPriority(
    options.traversalPathPriority || DEFAULT_TRAVERSAL_PATH_PRIORITY,
  ) as TraversalResolvedPath[];
  const scope = options.scope || {};

  const diagnostics: TraversalRouteSelectionDiagnostic[] = options.candidates.map((candidate) => {
    const reasons: string[] = [];
    const health = options.healthCache?.get(scope, candidate) || null;
    const basePathCost = pathCost(candidate, priority);
    const healthCostValue = healthCost(health, reasons);
    // Tier order is the authoritative business decision; health/lease is
    // only a tie-breaker inside one tier.
    const score = basePathCost + healthCostValue;
    const selectable = !health || health.status === 'success';
    reasons.unshift(
      `path-cost:${basePathCost}`,
      `priority:${priority.indexOf(candidate.path)}`,
      `health-cost:${healthCostValue}`,
    );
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

  const selectableDiagnostics = diagnostics.filter((diagnostic) => diagnostic.selectable);
  const selectionPool = selectableDiagnostics.length > 0 ? selectableDiagnostics : diagnostics;
  // Tier order is the authoritative business decision; health only orders
  // candidates inside one tier and cannot promote a lower tier over a
  // healthy higher tier.
  const selectedDiagnostic = [...selectionPool]
    .sort(
      (left, right) =>
        (left.tierCost ?? left.score) - (right.tierCost ?? right.score)
        || left.healthCost! - right.healthCost!
        || priority.indexOf(left.path) - priority.indexOf(right.path)
        || left.endpoint.localeCompare(right.endpoint),
    )[0] || null;
  const selected = selectedDiagnostic
    ? options.candidates.find((candidate) =>
        candidate.path === selectedDiagnostic.path
        && candidate.endpoint === selectedDiagnostic.endpoint
        && candidate.id === selectedDiagnostic.candidateId) || null
    : null;

  return {
    selected,
    diagnostics,
  };
}
