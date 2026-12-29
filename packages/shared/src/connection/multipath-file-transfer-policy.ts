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
export const MULTIPATH_CHUNK_SIZE_BYTES = 16 * KIB_BYTES;
export const MULTIPATH_MAX_IN_FLIGHT_CHUNKS = 16;
// HTTP v2 defaults for daemons that predate the optional init limit fields.
export const MULTIPATH_UPLOAD_LIMITS = Object.freeze({
  maxTotalChunks: 65_536,
  maxTotalBytes: 8 * 1024 * MIB_BYTES,
});

export const MULTIPATH_PATH_RANK_TABLE: readonly MultiPathRankRule[] = Object.freeze([
  { kind: 'lan', tierRank: 1, defaultGoodputMbps: 200 },
  { kind: 'ipv4', tierRank: 2, defaultGoodputMbps: 40 },
  { kind: 'ipv6', tierRank: 2, defaultGoodputMbps: 40 },
  { kind: 'rtc-direct', tierRank: 3, defaultGoodputMbps: 15 },
  { kind: 'tailscale', tierRank: 4, defaultGoodputMbps: 80 },
  { kind: 'relay', tierRank: 5, defaultGoodputMbps: 5 },
]);

export const MULTIPATH_CHUNK_SIZE_TABLE: readonly MultiPathChunkSizeRule[] = Object.freeze([
  { id: 'lan-fast', kinds: ['lan'], minGoodputMbps: 50, maxRttMs: 25, chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'tailscale-fast', kinds: ['tailscale'], minGoodputMbps: 50, maxRttMs: 40, chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'lan-default', kinds: ['lan'], chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'tailscale-default', kinds: ['tailscale'], chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'direct-ip-fast', kinds: ['ipv4', 'ipv6'], minGoodputMbps: 25, chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'direct-ip-default', kinds: ['ipv4', 'ipv6'], chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'rtc-direct', kinds: ['rtc-direct'], chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'relay', kinds: ['relay'], chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
  { id: 'fallback', chunkSizeBytes: MULTIPATH_CHUNK_SIZE_BYTES },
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

export {
  rankMultiPathCandidates,
  resolveMultiPathChunkBounds,
  selectMultiPathChunkSize,
  selectMultiPathConcurrency,
} from './multipath-file-transfer-runtime';
