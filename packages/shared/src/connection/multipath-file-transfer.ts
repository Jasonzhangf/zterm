import { withBearerAuthHeaders } from './auth-headers';
import {
  MULTIPATH_UPLOAD_LIMITS,
  MULTIPATH_CHUNK_SIZE_BYTES,
  MULTIPATH_CHUNK_SIZE_TABLE,
  MULTIPATH_CONCURRENCY_TABLE,
  MULTIPATH_MAX_IN_FLIGHT_CHUNKS,
  MULTIPATH_PATH_RANK_TABLE,
  rankMultiPathCandidates,
  resolveMultiPathChunkBounds,
  selectMultiPathChunkSize,
  selectMultiPathConcurrency,
  type MultiPathChunkSizeRule,
  type MultiPathConcurrencyRule,
  type MultiPathEndpoint,
  type MultiPathKind,
  type MultiPathRankRule,
} from './multipath-file-transfer-policy';

export {
  MULTIPATH_CHUNK_SIZE_BYTES,
  MULTIPATH_CHUNK_SIZE_TABLE,
  MULTIPATH_CONCURRENCY_TABLE,
  MULTIPATH_MAX_IN_FLIGHT_CHUNKS,
  MULTIPATH_PATH_RANK_TABLE,
  rankMultiPathCandidates,
  resolveMultiPathChunkBounds,
  selectMultiPathChunkSize,
  selectMultiPathConcurrency,
  type MultiPathChunkSizeRule,
  type MultiPathConcurrencyRule,
  type MultiPathEndpoint,
  type MultiPathKind,
  type MultiPathRankRule,
};

export interface MultiPathTransferProgress {
  readonly completedChunks: number;
  readonly totalChunks: number;
  readonly transferredBytes: number;
  readonly totalBytes: number;
  readonly activePaths: number;
}

export const MULTIPATH_TRANSFER_PROTOCOL_VERSION = 2;
export const MULTIPATH_REQUIRED_CAPABILITIES = ['chunked-resumable', 'finalize-idempotent'] as const;

export class TransferProtocolUnsupportedError extends Error {
  readonly protocolUnsupported = true;

  constructor(message: string) {
    super(message);
    this.name = 'TransferProtocolUnsupportedError';
  }
}

export interface ChunkedTransferInitResponse {
  readonly ok: boolean;
  readonly transferId: string;
  readonly chunkSize: number;
  readonly totalChunks: number;
  readonly maxTotalChunks?: number;
  readonly maxTotalBytes?: number;
  readonly completedChunks: readonly number[];
  readonly missingChunks: readonly number[];
  readonly receivedBytes: number;
  readonly protocolVersion: number;
  readonly capabilities: readonly string[];
}

export interface ChunkedTransferFinalizeResponse {
  readonly ok: boolean;
  readonly complete: boolean;
  readonly path: string;
  readonly fileName: string;
  readonly bytes: number;
}

export class MissingChunkQueue {
  private readonly total: number;
  private readonly pending: number[];
  private readonly inFlight = new Map<number, string>();
  private readonly completed = new Set<number>();

  constructor(totalChunks: number, initialCompleted: readonly number[] = []) {
    this.total = Math.max(0, Math.floor(totalChunks));
    initialCompleted
      .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < this.total)
      .forEach((idx) => {
        this.completed.add(idx);
      });
    this.pending = Array.from({ length: this.total }, (_, idx) => idx).filter(
      (idx) => !this.completed.has(idx),
    );
  }

  get totalChunks(): number {
    return this.total;
  }

  get completedCount(): number {
    return this.completed.size;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  isComplete(): boolean {
    return this.completed.size === this.total;
  }

  hasRemainingWork(): boolean {
    return this.pending.length > 0 || this.inFlight.size > 0;
  }

  claimNext(pathId: string): number | null {
    const next = this.pending.shift();
    return next === undefined
      ? null
      : (this.inFlight.set(next, pathId), next);
  }

  requeue(chunkIndex: number): void {
    const valid = Number.isInteger(chunkIndex) && chunkIndex >= 0 && chunkIndex < this.total;
    this.inFlight.delete(chunkIndex);
    const shouldRequeue = valid && !this.completed.has(chunkIndex) && !this.pending.includes(chunkIndex);
    void (shouldRequeue && this.pending.unshift(chunkIndex));
  }

  markCompleted(chunkIndex: number): boolean {
    this.inFlight.delete(chunkIndex);
    const already = this.completed.has(chunkIndex);
    const valid = Number.isInteger(chunkIndex) && chunkIndex >= 0 && chunkIndex < this.total;
    void (valid && !already && this.completed.add(chunkIndex));
    return valid && !already;
  }

  getCompletedChunks(): number[] {
    return Array.from(this.completed).sort((a, b) => a - b);
  }

  getMissingChunks(): number[] {
    return Array.from({ length: this.total }, (_, idx) => idx).filter(
      (idx) => !this.completed.has(idx),
    );
  }
}

interface PathHealthState {
  readonly endpoint: MultiPathEndpoint;
  consecutiveFailures: number;
  disabled: boolean;
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function buildUrlWithToken(baseUrl: string, path: string, token?: string, query?: ReadonlyArray<readonly [string, string]>): string {
  const url = new URL(path, `${normalizeBaseUrl(baseUrl)}/`);
  (query ?? []).forEach(([k, v]) => url.searchParams.set(k, v));
  void (token && url.searchParams.set('token', token));
  return url.toString();
}

function buildAuthHeaders(token?: string, extra?: Record<string, string>): Record<string, string> {
  return withBearerAuthHeaders('daemon_auth', token, extra);
}

function normalizeBytes(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  return ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
}

function computeCompletedBytes(queue: MissingChunkQueue, totalBytes: number, chunkSize: number): number {
  return queue
    .getCompletedChunks()
    .reduce((sum, idx) => sum + resolveMultiPathChunkBounds(totalBytes, chunkSize, idx).length, 0);
}

function throwIfAborted(signal?: AbortSignal): void {
  const aborted = Boolean(signal?.aborted);
  const fail = (): never => {
    throw new DOMException('Multi-path transfer aborted', 'AbortError');
  };
  void (aborted && fail());
}

function assertFetch(fetchImpl: typeof fetch | undefined): typeof fetch {
  const fail = (): never => {
    throw new Error('fetch is unavailable');
  };
  return typeof fetchImpl === 'function' ? fetchImpl : fail();
}

function assertNonEmptyPaths(paths: readonly MultiPathEndpoint[]): readonly MultiPathEndpoint[] {
  const fail = (): never => {
    throw new Error('at least one transfer path endpoint is required');
  };
  return paths.length > 0 ? paths : fail();
}

async function tryOrderedPaths<T>(
  states: readonly PathHealthState[],
  op: (endpoint: MultiPathEndpoint) => Promise<T>,
): Promise<{ readonly value: T; readonly endpoint: MultiPathEndpoint }> {
  const candidates = states.filter((s) => !s.disabled);
  const list = candidates.length > 0 ? candidates : states;
  const attempt = async (index: number, lastErr: unknown): Promise<{ readonly value: T; readonly endpoint: MultiPathEndpoint }> =>
    index >= list.length
      ? Promise.reject(lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'all transfer paths failed')))
      : op(list[index].endpoint)
          .then((value) => ({ value, endpoint: list[index].endpoint }))
          .catch((err) => {
            if (err instanceof TransferProtocolUnsupportedError) throw err;
            return attempt(index + 1, err);
          });
  return attempt(0, undefined);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ChunkCredit {
  acquire(): Promise<void>;
  release(): void;
}

function createChunkCredit(limit: number): ChunkCredit {
  const max = Math.max(1, Math.floor(limit));
  let available = max;
  const waiters: Array<() => void> = [];
  return {
    acquire: async () => {
      if (available > 0) {
        available -= 1;
        return;
      }
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
    release: () => {
      const next = waiters.shift();
      if (next) next();
      else available += 1;
    },
  };
}

function clampRequestedChunkSize(chunkSize: number): number {
  return Math.min(Math.max(1, Math.floor(chunkSize)), MULTIPATH_CHUNK_SIZE_BYTES);
}

function assertUploadSize(totalBytes: number, chunkSize: number, init?: ChunkedTransferInitResponse): void {
  const { maxTotalChunks, maxTotalBytes } = MULTIPATH_UPLOAD_LIMITS;
  const limit = Math.min(
    maxTotalBytes, init?.maxTotalBytes ?? maxTotalBytes,
    chunkSize * Math.min(maxTotalChunks, init?.maxTotalChunks ?? maxTotalChunks),
  );
  if (totalBytes > limit) {
    throw new RangeError(`upload of ${totalBytes} bytes exceeds ${limit} bytes at chunkSize ${chunkSize}`);
  }
  if (init && init.totalChunks !== Math.ceil(totalBytes / chunkSize)) {
    throw new TransferProtocolUnsupportedError(`unexpected totalChunks ${init.totalChunks} for ${totalBytes} bytes`);
  }
}

function assertResponseChunkSize(chunkSize: number): void {
  const valid = Number.isInteger(chunkSize) && chunkSize > 0 && chunkSize <= MULTIPATH_CHUNK_SIZE_BYTES;
  if (!valid) {
    throw new TransferProtocolUnsupportedError(
      `server requested chunkSize ${String(chunkSize)} outside allowed contract (1..${MULTIPATH_CHUNK_SIZE_BYTES})`,
    );
  }
}

function markPathSuccess(state: PathHealthState): void {
  state.consecutiveFailures = 0;
}

function markPathFailure(state: PathHealthState, maxPathFailures: number): void {
  state.consecutiveFailures += 1;
  void (state.consecutiveFailures >= maxPathFailures && (state.disabled = true));
}

function hasAnyHealthyPath(states: readonly PathHealthState[]): boolean {
  return states.some((s) => !s.disabled);
}

function countHealthyPaths(states: readonly PathHealthState[]): number {
  return states.filter((s) => !s.disabled).length;
}

function reportProgress(
  queue: MissingChunkQueue,
  totalBytes: number,
  chunkSize: number,
  states: readonly PathHealthState[],
  onProgress?: (progress: MultiPathTransferProgress) => void,
): void {
  onProgress?.({
    completedChunks: queue.completedCount,
    totalChunks: queue.totalChunks,
    transferredBytes: computeCompletedBytes(queue, totalBytes, chunkSize),
    totalBytes,
    activePaths: countHealthyPaths(states),
  });
}

function assertChunkSuccess(ok: boolean, status: number, label: string): void {
  const fail = (): never => {
    throw new Error(`${label} HTTP ${status}`);
  };
  void (!ok && fail());
}

function assertExactByteLength(actual: number, expected: number, chunkIndex: number): void {
  const fail = (): never => {
    throw new Error(`chunk ${chunkIndex} size mismatch: got ${actual}, expected ${expected}`);
  };
  void (actual !== expected && fail());
}

function assertQueueComplete(queue: MissingChunkQueue, label: string): void {
  const fail = (): never => {
    throw new Error(`${label} incomplete: ${queue.getMissingChunks().length} chunk(s) remaining`);
  };
  void (!queue.isComplete() && fail());
}

export interface MultiPathResumableUploadOptions {
  readonly paths: readonly MultiPathEndpoint[];
  readonly transferId: string;
  readonly fileName: string;
  readonly targetDir?: string;
  readonly totalBytes: number;
  readonly avoidOverwrite?: boolean;
  readonly chunkSize?: number;
  readonly readChunk: (offset: number, length: number) => Promise<ArrayBuffer | ArrayBufferView> | ArrayBuffer | ArrayBufferView;
  readonly computeSha256Hex?: (bytes: Uint8Array) => Promise<string> | string;
  readonly fileSha256?: string;
  readonly onProgress?: (progress: MultiPathTransferProgress) => void;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly maxRetriesPerChunk?: number;
  readonly maxPathFailures?: number;
  readonly rankTable?: readonly MultiPathRankRule[];
  readonly chunkSizeTable?: readonly MultiPathChunkSizeRule[];
  readonly concurrencyTable?: readonly MultiPathConcurrencyRule[];
  readonly retryBackoffMs?: number;
}

export interface MultiPathResumableUploadResult {
  readonly transferId: string;
  readonly path: string;
  readonly fileName: string;
  readonly bytes: number;
  readonly chunkSize: number;
  readonly totalChunks: number;
  readonly resumedChunks: number;
}

function assertTransferProtocol(response: ChunkedTransferInitResponse): void {
  const capabilities = Array.isArray(response.capabilities) ? response.capabilities : [];
  const missingCapabilities = MULTIPATH_REQUIRED_CAPABILITIES.filter(
    (capability) => !capabilities.includes(capability),
  );
  const supported = response.protocolVersion === MULTIPATH_TRANSFER_PROTOCOL_VERSION
    && missingCapabilities.length === 0;
  if (!supported) {
    throw new TransferProtocolUnsupportedError(
      `unsupported chunked transfer protocol (server version ${String(response.protocolVersion)}, missing capabilities: ${missingCapabilities.join(', ') || 'none'})`,
    );
  }
}

async function initTransferOnPath(input: {
  fetchImpl: typeof fetch;
  endpoint: MultiPathEndpoint;
  transferId: string;
  fileName: string;
  targetDir?: string;
  totalBytes: number;
  chunkSize: number;
  avoidOverwrite?: boolean;
  signal?: AbortSignal;
}): Promise<ChunkedTransferInitResponse> {
  const url = buildUrlWithToken(input.endpoint.baseUrl, '/api/v1/transfer/init', input.endpoint.token);
  const response = await input.fetchImpl(url, {
    method: 'POST',
    headers: buildAuthHeaders(input.endpoint.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      transferId: input.transferId,
      fileName: input.fileName,
      targetDir: input.targetDir ?? '',
      totalBytes: input.totalBytes,
      chunkSize: input.chunkSize,
      avoidOverwrite: Boolean(input.avoidOverwrite),
      protocolVersion: MULTIPATH_TRANSFER_PROTOCOL_VERSION,
      capabilities: [...MULTIPATH_REQUIRED_CAPABILITIES],
    }),
    signal: input.signal,
  });
  if (response.status === 404 || response.status === 426) {
    throw new TransferProtocolUnsupportedError(
      `chunked transfer protocol is unsupported by endpoint ${input.endpoint.id} (HTTP ${response.status})`,
    );
  }
  assertChunkSuccess(response.ok, response.status, 'transfer init');
  const parsed = (await response.json()) as ChunkedTransferInitResponse;
  assertTransferProtocol(parsed);
  return parsed;
}

async function finalizeTransferOnPath(input: {
  fetchImpl: typeof fetch;
  endpoint: MultiPathEndpoint;
  transferId: string;
  fileSha256?: string;
  signal?: AbortSignal;
}): Promise<ChunkedTransferFinalizeResponse> {
  const url = buildUrlWithToken(
    input.endpoint.baseUrl,
    `/api/v1/transfer/${encodeURIComponent(input.transferId)}/finalize`,
    input.endpoint.token,
  );
  const extraHeaders: Record<string, string> = input.fileSha256
    ? { 'X-File-Sha256': input.fileSha256 }
    : {};
  const response = await input.fetchImpl(url, {
    method: 'POST',
    headers: buildAuthHeaders(input.endpoint.token, extraHeaders),
    signal: input.signal,
  });
  assertChunkSuccess(response.ok, response.status, 'transfer finalize');
  return (await response.json()) as ChunkedTransferFinalizeResponse;
}

export async function runMultiPathResumableUpload(
  options: MultiPathResumableUploadOptions,
): Promise<MultiPathResumableUploadResult> {
  const fetchImpl = assertFetch(options.fetch ?? globalThis.fetch);
  const rankTable = options.rankTable ?? MULTIPATH_PATH_RANK_TABLE;
  const chunkSizeTable = options.chunkSizeTable ?? MULTIPATH_CHUNK_SIZE_TABLE;
  const concurrencyTable = options.concurrencyTable ?? MULTIPATH_CONCURRENCY_TABLE;
  const ranked = rankMultiPathCandidates(assertNonEmptyPaths(options.paths), rankTable);
  const states: PathHealthState[] = ranked.map((endpoint) => ({
    endpoint,
    consecutiveFailures: 0,
    disabled: false,
  }));
  const requestedChunkSize = clampRequestedChunkSize(
    options.chunkSize ?? selectMultiPathChunkSize(ranked, chunkSizeTable, rankTable),
  );
  const chunkCredit = createChunkCredit(MULTIPATH_MAX_IN_FLIGHT_CHUNKS);
  const maxRetriesPerChunk = Math.max(1, options.maxRetriesPerChunk ?? 6);
  const maxPathFailures = Math.max(1, options.maxPathFailures ?? 2);
  const retryBackoffMs = Math.max(0, options.retryBackoffMs ?? 25);

  assertUploadSize(options.totalBytes, requestedChunkSize);
  const initResult = await tryOrderedPaths(states, (endpoint) =>
    initTransferOnPath({
      fetchImpl,
      endpoint,
      transferId: options.transferId,
      fileName: options.fileName,
      targetDir: options.targetDir,
      totalBytes: options.totalBytes,
      chunkSize: requestedChunkSize,
      avoidOverwrite: options.avoidOverwrite,
      signal: options.signal,
    }),
  );
  const chunkSize = initResult.value.chunkSize;
  assertResponseChunkSize(chunkSize);
  assertUploadSize(options.totalBytes, chunkSize, initResult.value);
  const totalChunks = initResult.value.totalChunks;
  const queue = new MissingChunkQueue(totalChunks, initResult.value.completedChunks);
  const resumedChunks = queue.completedCount;
  const chunkRetries = new Map<number, number>();
  let fatalError: unknown = null;

  reportProgress(queue, options.totalBytes, chunkSize, states, options.onProgress);

  const recordRetry = (chunkIndex: number, err: unknown): void => {
    const nextRetry = (chunkRetries.get(chunkIndex) ?? 0) + 1;
    chunkRetries.set(chunkIndex, nextRetry);
    const exhausted = nextRetry > maxRetriesPerChunk;
    void (exhausted ? (fatalError = fatalError ?? err) : queue.requeue(chunkIndex));
  };

  const runChunkUpload = async (state: PathHealthState, chunkIndex: number): Promise<void> => {
    await chunkCredit.acquire();
    try {
      const bounds = resolveMultiPathChunkBounds(options.totalBytes, chunkSize, chunkIndex);
      const chunkBytes = normalizeBytes(await options.readChunk(bounds.offset, bounds.length));
      assertExactByteLength(chunkBytes.byteLength, bounds.length, chunkIndex);
      const digest = options.computeSha256Hex ? await options.computeSha256Hex(chunkBytes) : undefined;
      const url = buildUrlWithToken(
        state.endpoint.baseUrl,
        `/api/v1/transfer/${encodeURIComponent(options.transferId)}/chunk/${chunkIndex}`,
        state.endpoint.token,
      );
      const extra: Record<string, string> = digest
        ? { 'Content-Type': 'application/octet-stream', 'X-Chunk-Sha256': digest }
        : { 'Content-Type': 'application/octet-stream' };
      const requestBody = new ArrayBuffer(chunkBytes.byteLength);
      new Uint8Array(requestBody).set(chunkBytes);
      const response = await fetchImpl(url, {
        method: 'PUT',
        headers: buildAuthHeaders(state.endpoint.token, extra),
        body: requestBody,
        signal: options.signal,
      });
      await response.text();
      assertChunkSuccess(response.ok, response.status, `chunk ${chunkIndex}`);
      markPathSuccess(state);
      queue.markCompleted(chunkIndex);
      reportProgress(queue, options.totalBytes, chunkSize, states, options.onProgress);
    } finally {
      chunkCredit.release();
    }
  };

  const runWorker = async (state: PathHealthState): Promise<void> => {
    const shouldStop = Boolean(options.signal?.aborted) || fatalError !== null || state.disabled;
    const chunkIndex = shouldStop ? null : queue.claimNext(state.endpoint.id);
    return shouldStop
      ? undefined
      : chunkIndex === null
        ? queue.hasRemainingWork() && hasAnyHealthyPath(states)
          ? (await sleep(10), runWorker(state))
          : undefined
        : (
            await runChunkUpload(state, chunkIndex).catch((err) => {
              markPathFailure(state, maxPathFailures);
              const isAbort = Boolean(options.signal?.aborted);
              void (isAbort ? (fatalError = fatalError ?? err) : recordRetry(chunkIndex, err));
              return retryBackoffMs > 0 && !isAbort ? sleep(retryBackoffMs) : undefined;
            }),
            runWorker(state)
          );
  };

  const workers = states.flatMap((state) =>
    Array.from(
      { length: selectMultiPathConcurrency(state.endpoint, concurrencyTable, rankTable) },
      () => runWorker(state),
    ),
  );
  await Promise.all(workers);

  throwIfAborted(options.signal);
  const throwFatal = (): never => {
    throw fatalError instanceof Error ? fatalError : new Error(String(fatalError));
  };
  void (fatalError !== null && throwFatal());
  assertQueueComplete(queue, 'multi-path upload');

  const finalized = await tryOrderedPaths(states, (endpoint) =>
    finalizeTransferOnPath({
      fetchImpl,
      endpoint,
      transferId: options.transferId,
      fileSha256: options.fileSha256,
      signal: options.signal,
    }),
  );

  return {
    transferId: options.transferId,
    path: finalized.value.path,
    fileName: finalized.value.fileName,
    bytes: finalized.value.bytes,
    chunkSize,
    totalChunks,
    resumedChunks,
  };
}

export interface MultiPathResumableDownloadOptions {
  readonly paths: readonly MultiPathEndpoint[];
  readonly remotePath: string;
  readonly expectedBytes?: number;
  readonly chunkSize?: number;
  readonly initialCompletedChunks?: readonly number[];
  readonly writeChunkAt: (offset: number, chunk: Uint8Array, chunkIndex: number) => Promise<void> | void;
  readonly onChunkCompleted?: (chunkIndex: number, completedChunks: readonly number[]) => Promise<void> | void;
  readonly onProgress?: (progress: MultiPathTransferProgress) => void;
  readonly fetch?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly maxRetriesPerChunk?: number;
  readonly maxPathFailures?: number;
  readonly rankTable?: readonly MultiPathRankRule[];
  readonly chunkSizeTable?: readonly MultiPathChunkSizeRule[];
  readonly concurrencyTable?: readonly MultiPathConcurrencyRule[];
  readonly retryBackoffMs?: number;
}

export interface MultiPathResumableDownloadResult {
  readonly bytes: number;
  readonly chunkSize: number;
  readonly totalChunks: number;
  readonly resumedChunks: number;
}

async function queryDownloadTotalBytes(input: {
  fetchImpl: typeof fetch;
  endpoint: MultiPathEndpoint;
  remotePath: string;
  signal?: AbortSignal;
}): Promise<number> {
  const url = buildUrlWithToken(input.endpoint.baseUrl, '/api/v1/files/download', input.endpoint.token, [
    ['path', input.remotePath],
  ]);
  const response = await input.fetchImpl(url, {
    method: 'HEAD',
    headers: buildAuthHeaders(input.endpoint.token),
    signal: input.signal,
  });
  assertChunkSuccess(response.ok, response.status, 'download HEAD');
  const rawLen = response.headers?.get?.('content-length');
  const parsed = rawLen !== null && rawLen !== undefined ? Number(rawLen) : Number.NaN;
  const fail = (): never => {
    throw new Error('download HEAD missing valid Content-Length');
  };
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fail();
}

export async function runMultiPathResumableDownload(
  options: MultiPathResumableDownloadOptions,
): Promise<MultiPathResumableDownloadResult> {
  const fetchImpl = assertFetch(options.fetch ?? globalThis.fetch);
  const rankTable = options.rankTable ?? MULTIPATH_PATH_RANK_TABLE;
  const chunkSizeTable = options.chunkSizeTable ?? MULTIPATH_CHUNK_SIZE_TABLE;
  const concurrencyTable = options.concurrencyTable ?? MULTIPATH_CONCURRENCY_TABLE;
  const ranked = rankMultiPathCandidates(assertNonEmptyPaths(options.paths), rankTable);
  const states: PathHealthState[] = ranked.map((endpoint) => ({
    endpoint,
    consecutiveFailures: 0,
    disabled: false,
  }));
  const totalBytes =
    options.expectedBytes !== undefined
      ? options.expectedBytes
      : (
          await tryOrderedPaths(states, (endpoint) =>
            queryDownloadTotalBytes({
              fetchImpl,
              endpoint,
              remotePath: options.remotePath,
              signal: options.signal,
            }),
          )
        ).value;
  const chunkSize = clampRequestedChunkSize(
    options.chunkSize ?? selectMultiPathChunkSize(ranked, chunkSizeTable, rankTable),
  );
  const chunkCredit = createChunkCredit(MULTIPATH_MAX_IN_FLIGHT_CHUNKS);
  const totalChunks = totalBytes === 0 ? 0 : Math.ceil(totalBytes / chunkSize);
  const queue = new MissingChunkQueue(totalChunks, options.initialCompletedChunks ?? []);
  const resumedChunks = queue.completedCount;
  const maxRetriesPerChunk = Math.max(1, options.maxRetriesPerChunk ?? 6);
  const maxPathFailures = Math.max(1, options.maxPathFailures ?? 2);
  const retryBackoffMs = Math.max(0, options.retryBackoffMs ?? 25);
  const chunkRetries = new Map<number, number>();
  let fatalError: unknown = null;

  reportProgress(queue, totalBytes, chunkSize, states, options.onProgress);

  const recordRetry = (chunkIndex: number, err: unknown): void => {
    const nextRetry = (chunkRetries.get(chunkIndex) ?? 0) + 1;
    chunkRetries.set(chunkIndex, nextRetry);
    const exhausted = nextRetry > maxRetriesPerChunk;
    void (exhausted ? (fatalError = fatalError ?? err) : queue.requeue(chunkIndex));
  };

  const runChunkDownload = async (state: PathHealthState, chunkIndex: number): Promise<void> => {
    await chunkCredit.acquire();
    try {
      const bounds = resolveMultiPathChunkBounds(totalBytes, chunkSize, chunkIndex);
      const url = buildUrlWithToken(state.endpoint.baseUrl, '/api/v1/files/download', state.endpoint.token, [
        ['path', options.remotePath],
      ]);
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: buildAuthHeaders(state.endpoint.token, {
          Range: `bytes=${bounds.offset}-${bounds.endInclusive}`,
        }),
        signal: options.signal,
      });
      assertChunkSuccess(response.ok, response.status, `download chunk ${chunkIndex}`);
      const rangeAccepted = response.status === 206 || (bounds.offset === 0 && bounds.length === totalBytes);
      const failRange = (): never => {
        throw new Error(`server ignored Range header on chunk ${chunkIndex} (status ${response.status})`);
      };
      void (!rangeAccepted && failRange());
      const bytes = new Uint8Array(await response.arrayBuffer());
      assertExactByteLength(bytes.byteLength, bounds.length, chunkIndex);
      await options.writeChunkAt(bounds.offset, bytes, chunkIndex);
      markPathSuccess(state);
      queue.markCompleted(chunkIndex);
      await options.onChunkCompleted?.(chunkIndex, queue.getCompletedChunks());
      reportProgress(queue, totalBytes, chunkSize, states, options.onProgress);
    } finally {
      chunkCredit.release();
    }
  };

  const runWorker = async (state: PathHealthState): Promise<void> => {
    const shouldStop = Boolean(options.signal?.aborted) || fatalError !== null || state.disabled;
    const chunkIndex = shouldStop ? null : queue.claimNext(state.endpoint.id);
    return shouldStop
      ? undefined
      : chunkIndex === null
        ? queue.hasRemainingWork() && hasAnyHealthyPath(states)
          ? (await sleep(10), runWorker(state))
          : undefined
        : (
            await runChunkDownload(state, chunkIndex).catch((err) => {
              markPathFailure(state, maxPathFailures);
              const isAbort = Boolean(options.signal?.aborted);
              void (isAbort ? (fatalError = fatalError ?? err) : recordRetry(chunkIndex, err));
              return retryBackoffMs > 0 && !isAbort ? sleep(retryBackoffMs) : undefined;
            }),
            runWorker(state)
          );
  };

  const workers = states.flatMap((state) =>
    Array.from(
      { length: selectMultiPathConcurrency(state.endpoint, concurrencyTable, rankTable) },
      () => runWorker(state),
    ),
  );
  await Promise.all(workers);

  throwIfAborted(options.signal);
  const throwFatal = (): never => {
    throw fatalError instanceof Error ? fatalError : new Error(String(fatalError));
  };
  void (fatalError !== null && throwFatal());
  assertQueueComplete(queue, 'multi-path download');

  return {
    bytes: totalBytes,
    chunkSize,
    totalChunks,
    resumedChunks,
  };
}
