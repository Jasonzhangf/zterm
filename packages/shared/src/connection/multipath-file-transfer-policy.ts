// @policy-table
export type MultiPathKind = 'lan' | 'tailscale' | 'ipv4' | 'ipv6' | 'rtc-direct' | 'relay';

export interface MultiPathEndpoint {
  readonly id: string;
  readonly baseUrl: string;
  readonly kind: MultiPathKind;
  readonly token?: string;
  readonly rttMs?: number;
  readonly goodputBps?: number;
}

export interface MultiPathRankRule {
  readonly kind: MultiPathKind;
  readonly tierRank: number;
  readonly defaultGoodputMbps: number;
}

export interface MultiPathChunkSizeRule {
  readonly id: string;
  readonly kinds?: readonly MultiPathKind[];
  readonly minGoodputMbps?: number;
  readonly maxRttMs?: number;
  readonly chunkSizeBytes: number;
}

export interface MultiPathConcurrencyRule {
  readonly id: string;
  readonly kinds?: readonly MultiPathKind[];
  readonly minGoodputMbps?: number;
  readonly maxRttMs?: number;
  readonly workers: number;
}

export const MIB_BYTES = 1024 * 1024;
export const KIB_BYTES = 1024;

export const MULTIPATH_PATH_RANK_TABLE: readonly MultiPathRankRule[] = Object.freeze([
  { kind: 'lan', tierRank: 1, defaultGoodputMbps: 200 },
  { kind: 'tailscale', tierRank: 2, defaultGoodputMbps: 80 },
  { kind: 'ipv4', tierRank: 3, defaultGoodputMbps: 40 },
  { kind: 'ipv6', tierRank: 4, defaultGoodputMbps: 40 },
  { kind: 'rtc-direct', tierRank: 5, defaultGoodputMbps: 15 },
  { kind: 'relay', tierRank: 6, defaultGoodputMbps: 5 },
]);

export const MULTIPATH_CHUNK_SIZE_TABLE: readonly MultiPathChunkSizeRule[] = Object.freeze([
  { id: 'lan-fast', kinds: ['lan'], minGoodputMbps: 50, maxRttMs: 25, chunkSizeBytes: 4 * MIB_BYTES },
  { id: 'tailscale-fast', kinds: ['tailscale'], minGoodputMbps: 50, maxRttMs: 40, chunkSizeBytes: 4 * MIB_BYTES },
  { id: 'lan-default', kinds: ['lan'], chunkSizeBytes: 2 * MIB_BYTES },
  { id: 'tailscale-default', kinds: ['tailscale'], chunkSizeBytes: 2 * MIB_BYTES },
  { id: 'direct-ip-fast', kinds: ['ipv4', 'ipv6'], minGoodputMbps: 25, chunkSizeBytes: 2 * MIB_BYTES },
  { id: 'direct-ip-default', kinds: ['ipv4', 'ipv6'], chunkSizeBytes: 1 * MIB_BYTES },
  { id: 'rtc-direct', kinds: ['rtc-direct'], chunkSizeBytes: 512 * KIB_BYTES },
  { id: 'relay', kinds: ['relay'], chunkSizeBytes: 256 * KIB_BYTES },
  { id: 'fallback', chunkSizeBytes: 1 * MIB_BYTES },
]);

export const MULTIPATH_CONCURRENCY_TABLE: readonly MultiPathConcurrencyRule[] = Object.freeze([
  { id: 'lan-low-rtt', kinds: ['lan'], maxRttMs: 20, workers: 6 },
  { id: 'lan-standard', kinds: ['lan'], workers: 4 },
  { id: 'tailscale-fast', kinds: ['tailscale'], minGoodputMbps: 100, maxRttMs: 20, workers: 6 },
  { id: 'tailscale-standard', kinds: ['tailscale'], workers: 4 },
  { id: 'ipv4-standard', kinds: ['ipv4'], workers: 3 },
  { id: 'ipv6-standard', kinds: ['ipv6'], workers: 3 },
  { id: 'rtc-direct-standard', kinds: ['rtc-direct'], workers: 2 },
  { id: 'relay-standard', kinds: ['relay'], workers: 2 },
  { id: 'fallback', workers: 2 },
]);

function effectiveGoodputMbps(
  path: MultiPathEndpoint,
  rankTable: readonly MultiPathRankRule[],
): number {
  const measured =
    typeof path.goodputBps === 'number' && Number.isFinite(path.goodputBps) && path.goodputBps > 0
      ? (path.goodputBps * 8) / 1_000_000
      : undefined;
  const fallback = rankTable.find((row) => row.kind === path.kind)?.defaultGoodputMbps ?? 10;
  return measured ?? fallback;
}

function effectiveRttMs(path: MultiPathEndpoint): number {
  return typeof path.rttMs === 'number' && Number.isFinite(path.rttMs) && path.rttMs >= 0
    ? path.rttMs
    : Number.POSITIVE_INFINITY;
}

function lookupTierRank(kind: MultiPathKind, rankTable: readonly MultiPathRankRule[]): number {
  return rankTable.find((row) => row.kind === kind)?.tierRank ?? 99;
}

function matchesRule(
  rule: { readonly kinds?: readonly MultiPathKind[]; readonly minGoodputMbps?: number; readonly maxRttMs?: number },
  path: MultiPathEndpoint,
  goodputMbps: number,
  rttMs: number,
): boolean {
  const kindOk = rule.kinds === undefined || rule.kinds.includes(path.kind);
  const goodputOk = rule.minGoodputMbps === undefined || goodputMbps >= rule.minGoodputMbps;
  const rttOk = rule.maxRttMs === undefined || rttMs <= rule.maxRttMs;
  return kindOk && goodputOk && rttOk;
}

export function rankMultiPathCandidates(
  paths: readonly MultiPathEndpoint[],
  rankTable: readonly MultiPathRankRule[] = MULTIPATH_PATH_RANK_TABLE,
): readonly MultiPathEndpoint[] {
  return [...paths].sort((a, b) => {
    const tierDiff = lookupTierRank(a.kind, rankTable) - lookupTierRank(b.kind, rankTable);
    const goodputDiff = effectiveGoodputMbps(b, rankTable) - effectiveGoodputMbps(a, rankTable);
    const rttDiff = effectiveRttMs(a) - effectiveRttMs(b);
    const tieDiff = a.id.localeCompare(b.id);
    return tierDiff !== 0 ? tierDiff : goodputDiff !== 0 ? goodputDiff : rttDiff !== 0 ? rttDiff : tieDiff;
  });
}

export function selectMultiPathChunkSize(
  paths: readonly MultiPathEndpoint[],
  chunkSizeTable: readonly MultiPathChunkSizeRule[] = MULTIPATH_CHUNK_SIZE_TABLE,
  rankTable: readonly MultiPathRankRule[] = MULTIPATH_PATH_RANK_TABLE,
): number {
  const best = rankMultiPathCandidates(paths, rankTable)[0];
  const fallback = chunkSizeTable[chunkSizeTable.length - 1]?.chunkSizeBytes ?? MIB_BYTES;
  return best === undefined
    ? fallback
    : (
        chunkSizeTable.find((rule) =>
          matchesRule(rule, best, effectiveGoodputMbps(best, rankTable), effectiveRttMs(best)),
        )?.chunkSizeBytes ?? fallback
      );
}

export function selectMultiPathConcurrency(
  path: MultiPathEndpoint,
  concurrencyTable: readonly MultiPathConcurrencyRule[] = MULTIPATH_CONCURRENCY_TABLE,
  rankTable: readonly MultiPathRankRule[] = MULTIPATH_PATH_RANK_TABLE,
): number {
  const goodputMbps = effectiveGoodputMbps(path, rankTable);
  const rttMs = effectiveRttMs(path);
  const fallback = concurrencyTable[concurrencyTable.length - 1]?.workers ?? 2;
  return (
    concurrencyTable.find((rule) => matchesRule(rule, path, goodputMbps, rttMs))?.workers ?? fallback
  );
}

export function resolveMultiPathChunkBounds(
  totalBytes: number,
  chunkSize: number,
  chunkIndex: number,
): { readonly offset: number; readonly endInclusive: number; readonly length: number } {
  const offset = chunkIndex * chunkSize;
  const endExclusive = Math.min(totalBytes, offset + chunkSize);
  const length = Math.max(0, endExclusive - offset);
  return {
    offset,
    endInclusive: length > 0 ? endExclusive - 1 : offset,
    length,
  };
}
