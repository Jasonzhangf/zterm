// Runtime selection/ranking algorithms for multipath transfer; ordering and sizing tables live in multipath-file-transfer-policy.ts.
import {
  MULTIPATH_CHUNK_SIZE_BYTES,
  MULTIPATH_CHUNK_SIZE_TABLE,
  MULTIPATH_CONCURRENCY_TABLE,
  MULTIPATH_PATH_RANK_TABLE,
  type MultiPathChunkSizeRule,
  type MultiPathConcurrencyRule,
  type MultiPathEndpoint,
  type MultiPathKind,
  type MultiPathRankRule,
} from './multipath-file-transfer-policy';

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
  const fallback = chunkSizeTable[chunkSizeTable.length - 1]?.chunkSizeBytes ?? MULTIPATH_CHUNK_SIZE_BYTES;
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
