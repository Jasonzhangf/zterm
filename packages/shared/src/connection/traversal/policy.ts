import type { TraversalResolvedPath } from './types';

export const DEFAULT_TRAVERSAL_PATH_PRIORITY: TraversalResolvedPath[] = [
  'lan',
  'rtc-direct',
  'tailscale',
  'rtc-relay',
  'ipv4',
  'ipv6',
];

export function normalizeTraversalPathPriority(input: unknown): TraversalResolvedPath[] {
  const requested = Array.isArray(input)
    ? input.filter((path): path is TraversalResolvedPath => DEFAULT_TRAVERSAL_PATH_PRIORITY.includes(path))
    : [];
  return [...new Set([...requested, ...DEFAULT_TRAVERSAL_PATH_PRIORITY])];
}

export function resolveTraversalPathPriority(input?: readonly TraversalResolvedPath[]) {
  const priority = normalizeTraversalPathPriority(input);
  const tiers = Object.fromEntries(priority.map((path, index) => [path, index + 1])) as Record<TraversalResolvedPath, number>;
  // Both families compete in the earliest requested tier. Use their individual
  // positions only after comparing health or probe latency within that tier.
  tiers.ipv4 = tiers.ipv6 = Math.min(tiers.ipv4, tiers.ipv6);
  const comparePeers = (a: TraversalResolvedPath, b: TraversalResolvedPath, left?: number | null, right?: number | null) => {
    const latency = (rtt?: number | null) => typeof rtt === 'number' && Number.isFinite(rtt) ? rtt : Infinity;
    return latency(left) - latency(right) || priority.indexOf(a) - priority.indexOf(b);
  };
  return { priority, tiers, comparePeers };
}
