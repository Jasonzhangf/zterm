import {
  FILE_DOWNLOAD_START_ADMISSION_TABLE,
  FILE_PREVIEW_CHUNK_ADMISSION_TABLE,
  FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE,
  FILE_DOWNLOAD_COMPLETION_POLICY_TABLE,
} from './file-transfer-session-chips.tables.generated';
// @policy-table
import { type CompositeChip } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import type { TransferProgress } from './types';
import type {
  FileTransferDownloadDestination,
  FileTransferDownloadStore,
} from './file-transfer-native-store-port';

export const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

function charCodeAtZero(ch: string): number {
  return ch.charCodeAt(0);
}

export function decodeBase64Bytes(data: string): Uint8Array {
  return Uint8Array.from(atob(data), charCodeAtZero);
}

function appendDecodedChunk(
  state: { decoder: TextDecoder; text: string; lastIndex: number },
  chunk: string,
  index: number,
) {
  state.text += state.decoder.decode(decodeBase64Bytes(chunk), {
    stream: index < state.lastIndex,
  });
  return state;
}

export function decodeBase64Text(chunks: string[]): string {
  const decoder = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  });
  const acc = { decoder, text: '', lastIndex: chunks.length - 1 };
  chunks.reduce(appendDecodedChunk, acc);
  acc.text += decoder.decode();
  return acc.text;
}

function failTransfer(message: string): never {
  throw new Error(message);
}

function sumDecodedBytes(sum: number, chunk: string): number {
  return sum + decodeBase64Bytes(chunk).length;
}

function requireChunkEntry(
  chunks: Map<number, string>,
  index: number,
): string {
  const chunk = chunks.get(index);
  const ok = typeof chunk === 'string';
  const handlers: Record<'true' | 'false', string> = {
    get true() {
      return chunk as string;
    },
    get false() {
      return failTransfer(`incomplete text preview: missing chunk ${index}`);
    },
  };
  return handlers[String(ok) as 'true' | 'false'];
}

export function buildOrderedPreviewChunks(input: {
  chunks: Map<number, string>;
  expectedChunks: number | null;
  expectedBytes: number;
}): string[] {
  const fallbackCount = Number(input.expectedBytes !== 0) * input.chunks.size;
  const expectedChunks = input.expectedChunks ?? fallbackCount;
  const countInvalid =
    !Number.isInteger(expectedChunks) ||
    expectedChunks < 0 ||
    input.chunks.size !== expectedChunks;
  void (
    countInvalid &&
    failTransfer(
      `incomplete text preview: received ${input.chunks.size} of ${expectedChunks} chunks`,
    )
  );
  function pickChunk(_unused: unknown, index: number): string {
    return requireChunkEntry(input.chunks, index);
  }
  const orderedChunks = Array.from({ length: expectedChunks }, pickChunk);
  const observedBytes = orderedChunks.reduce(sumDecodedBytes, 0);
  void (
    observedBytes !== input.expectedBytes &&
    failTransfer(
      `text preview size mismatch: received ${observedBytes} bytes, expected ${input.expectedBytes}`,
    )
  );
  return orderedChunks;
}

export function updateTransferList(
  transfers: TransferProgress[],
  requestId: string,
  updater: { (current: TransferProgress): TransferProgress },
): TransferProgress[] {
  function applyUpdate(item: TransferProgress): TransferProgress {
    const matched = item.id === requestId;
    const branch: Record<'true' | 'false', TransferProgress> = {
      get true() {
        return updater(item);
      },
      get false() {
        return item;
      },
    };
    return branch[String(matched) as 'true' | 'false'];
  }
  return Array.from(transfers, applyUpdate);
}

function makeSessionChip<TTable, TIn, TOut>(
  id: string,
  op: Parameters<typeof evalV3ChipCold>[0],
  mapReq: { (ctx: TTable, input: TIn): Record<string, unknown> },
  mapRes: { (res: Record<string, unknown>): TOut },
): CompositeChip<TTable, TIn, TOut> {
  return Object.freeze({
    id,
    run(ctx: TTable, input: TIn): TOut {
      return mapRes(evalV3ChipCold(op, mapReq(ctx, input)));
    },
  }) as unknown as CompositeChip<TTable, TIn, TOut>;
}

// ---------------------------------------------------------------------------
// 1. File Download Start Admission (v3 Rust WASM PEP)
// ---------------------------------------------------------------------------

export type FileDownloadStartAdmissionAction =
  | 'reject-disposed'
  | 'reject-generation-changed'
  | 'reject-scope-changed'
  | 'start-binary-fast-path'
  | 'start-chunked-ws-download';

export type FileDownloadStartAdmissionRow = {
  readonly disposed: boolean;
  readonly generationMismatch: boolean | undefined;
  readonly scopeMismatch: boolean | undefined;
  readonly canUseBinaryFastPath: boolean | undefined;
  readonly action: FileDownloadStartAdmissionAction;
};

export interface FileDownloadStartAdmissionInput {
  readonly disposed: boolean;
  readonly probeGeneration?: number;
  readonly openDownloadGeneration: number;
  readonly intentScopeId: string;
  readonly sessionScopeId: string;
  readonly hasResolvedDestination: boolean;
  readonly binaryDownloadEnabled: boolean;
  readonly hasFetchBinaryFile: boolean;
}

function mapStartReq(_t: typeof FILE_DOWNLOAD_START_ADMISSION_TABLE, i: FileDownloadStartAdmissionInput) {
  return {
    disposed: i.disposed,
    probe_generation: i.probeGeneration ?? null,
    open_download_generation: i.openDownloadGeneration,
    intent_scope_id: i.intentScopeId,
    session_scope_id: i.sessionScopeId,
    has_resolved_destination: i.hasResolvedDestination,
    binary_download_enabled: i.binaryDownloadEnabled,
    has_fetch_binary_file: i.hasFetchBinaryFile,
  };
}

function mapStartRes(r: Record<string, unknown>): FileDownloadStartAdmissionAction {
  return r.action as FileDownloadStartAdmissionAction;
}

export const FILE_DOWNLOAD_START_ADMISSION_CHIPS = makeSessionChip(
  'file_transfer.download_start_admit.chips',
  'download_start_admission',
  mapStartReq,
  mapStartRes,
);

// ---------------------------------------------------------------------------
// 2. Text Preview Chunk Admission (v3 Rust WASM PEP)
// ---------------------------------------------------------------------------

export type FilePreviewChunkAdmissionAction =
  | 'fail-invalid-bounds'
  | 'fail-conflicting-count'
  | 'fail-decode-error'
  | 'fail-exceeds-limit'
  | 'accept-preview-chunk';

export type FilePreviewChunkAdmissionRow = {
  readonly boundsValid: boolean;
  readonly countConsistent: boolean | undefined;
  readonly decodeValid: boolean | undefined;
  readonly withinByteBudget: boolean | undefined;
  readonly action: FilePreviewChunkAdmissionAction;
};

export interface FilePreviewChunkAdmissionInput {
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly dataBase64: string;
  readonly expectedChunks: number | null;
  readonly previousChunkBytes: number;
  readonly currentReceivedBytes: number;
  readonly maxPreviewBytes?: number;
}

export interface FilePreviewChunkAdmissionOutput {
  readonly action: FilePreviewChunkAdmissionAction;
  readonly chunkByteLength: number;
  readonly nextReceivedBytes: number;
  readonly errorMessage: string | null;
}

export const FILE_PREVIEW_CHUNK_COLD_SLOT = Object.freeze({
  table: FILE_PREVIEW_CHUNK_ADMISSION_TABLE,
  maxPreviewBytes: TEXT_PREVIEW_MAX_BYTES,
});

function mapPreviewReq(ctx: typeof FILE_PREVIEW_CHUNK_COLD_SLOT, i: FilePreviewChunkAdmissionInput) {
  return {
    chunk_index: i.chunkIndex,
    total_chunks: i.totalChunks,
    data_base64: i.dataBase64,
    expected_chunks: i.expectedChunks,
    previous_chunk_bytes: i.previousChunkBytes,
    current_received_bytes: i.currentReceivedBytes,
    max_preview_bytes: i.maxPreviewBytes ?? ctx.maxPreviewBytes,
  };
}

function mapPreviewRes(r: Record<string, unknown>): FilePreviewChunkAdmissionOutput {
  return {
    action: r.action as FilePreviewChunkAdmissionAction,
    chunkByteLength: r.chunk_byte_length as number,
    nextReceivedBytes: r.next_received_bytes as number,
    errorMessage: r.error_message as string | null,
  };
}

export const FILE_PREVIEW_CHUNK_ADMISSION_CHIPS = makeSessionChip(
  'file_transfer.preview_chunk_admit.chips',
  'preview_chunk_admission',
  mapPreviewReq,
  mapPreviewRes,
);

// ---------------------------------------------------------------------------
// 3. Binary/Base64 Download Chunk Admission (v3 Rust WASM PEP)
// ---------------------------------------------------------------------------

export type FileDownloadChunkAdmissionAction =
  | 'reject-inactive'
  | 'reject-invalid-bounds'
  | 'reject-conflicting-count'
  | 'dedup-identical'
  | 'reject-conflicting-duplicate'
  | 'reject-decode-error'
  | 'accept-download-chunk';

export type FileDownloadChunkAdmissionRow = {
  readonly hasActiveAssembly: boolean;
  readonly boundsValid: boolean | undefined;
  readonly countConsistent: boolean | undefined;
  readonly isDuplicateChunk: boolean | undefined;
  readonly duplicateMatches: boolean | undefined;
  readonly decodeValid: boolean | undefined;
  readonly action: FileDownloadChunkAdmissionAction;
};

export interface FileDownloadChunkAdmissionInput {
  readonly hasActiveAssembly: boolean;
  readonly chunkIndex: number;
  readonly totalChunks: number;
  readonly dataBase64: string;
  readonly expectedChunks: number | null;
  readonly existingChunkData: string | undefined;
}

export interface FileDownloadChunkAdmissionOutput {
  readonly action: FileDownloadChunkAdmissionAction;
  readonly chunkByteLength: number;
}

function mapDlChunkReq(_t: typeof FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE, i: FileDownloadChunkAdmissionInput) {
  return {
    has_active_assembly: i.hasActiveAssembly,
    chunk_index: i.chunkIndex,
    total_chunks: i.totalChunks,
    data_base64: i.dataBase64,
    expected_chunks: i.expectedChunks,
    existing_chunk_data: i.existingChunkData ?? null,
  };
}

function mapDlChunkRes(r: Record<string, unknown>): FileDownloadChunkAdmissionOutput {
  return {
    action: r.action as FileDownloadChunkAdmissionAction,
    chunkByteLength: r.chunk_byte_length as number,
  };
}

export const FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS = makeSessionChip(
  'file_transfer.download_chunk_admit.chips',
  'download_chunk_admission',
  mapDlChunkReq,
  mapDlChunkRes,
);

// ---------------------------------------------------------------------------
// 4. File Download Completion Integrity (v3 Rust WASM PEP)
// ---------------------------------------------------------------------------

export interface DownloadCompletionIntegrityInput {
  readonly expectedChunks: number | null;
  readonly orderedChunks: ReadonlyArray<string | undefined>;
  readonly trackedTotalBytes: number;
  readonly trackedReceivedBytes: number;
  readonly reportedTotalBytes: number;
}

export type FileDownloadCompletionPolicyOutcome =
  | 'fail-missing-chunks'
  | 'fail-source-size-changed'
  | 'fail-payload-size-mismatch'
  | 'integrity-ok';

export type FileDownloadCompletionPolicyRow = {
  readonly missingChunks: boolean;
  readonly sourceSizeChanged: boolean | undefined;
  readonly payloadSizeMismatch: boolean | undefined;
  readonly outcome: FileDownloadCompletionPolicyOutcome;
};

export interface FileDownloadCompletionIntegrityOutput {
  readonly outcome: FileDownloadCompletionPolicyOutcome;
  readonly errorMessage: string | null;
}

function toNullableChunk(chunk: string | undefined): string | null {
  return chunk ?? null;
}

function mapCompletionReq(_t: typeof FILE_DOWNLOAD_COMPLETION_POLICY_TABLE, i: DownloadCompletionIntegrityInput) {
  return {
    expected_chunks: i.expectedChunks,
    ordered_chunks: Array.from(i.orderedChunks, toNullableChunk),
    tracked_total_bytes: i.trackedTotalBytes,
    tracked_received_bytes: i.trackedReceivedBytes,
    reported_total_bytes: i.reportedTotalBytes,
  };
}

function mapCompletionRes(r: Record<string, unknown>): FileDownloadCompletionIntegrityOutput {
  return {
    outcome: r.outcome as FileDownloadCompletionPolicyOutcome,
    errorMessage: r.error_message as string | null,
  };
}

export const FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS = makeSessionChip(
  'file_transfer.download_complete_integrity.chips',
  'download_completion_policy',
  mapCompletionReq,
  mapCompletionRes,
);

function isMissingChunks(c: DownloadCompletionIntegrityInput): boolean {
  return (
    c.expectedChunks === null ||
    (c.expectedChunks > 0 && c.orderedChunks.includes(undefined)) ||
    (c.expectedChunks === 0 && c.reportedTotalBytes !== 0)
  );
}

function missingChunksMessage(): string {
  return 'download completed before every chunk was received';
}

function isSourceSizeChanged(c: DownloadCompletionIntegrityInput): boolean {
  return c.trackedTotalBytes !== c.reportedTotalBytes;
}

function sourceSizeChangedMessage(c: DownloadCompletionIntegrityInput): string {
  return `download source size changed: received ${c.reportedTotalBytes} bytes`;
}

function isPayloadSizeMismatch(c: DownloadCompletionIntegrityInput): boolean {
  return c.trackedReceivedBytes !== c.reportedTotalBytes;
}

function payloadSizeMismatchMessage(c: DownloadCompletionIntegrityInput): string {
  return `download payload size mismatch: received ${c.trackedReceivedBytes} bytes, expected ${c.reportedTotalBytes}`;
}

export const FILE_DOWNLOAD_COMPLETION_VALIDATION_TABLE = Object.freeze([
  {
    id: 'missingChunks',
    when: isMissingChunks,
    message: missingChunksMessage,
  },
  {
    id: 'sourceSizeChanged',
    when: isSourceSizeChanged,
    message: sourceSizeChangedMessage,
  },
  {
    id: 'payloadSizeMismatch',
    when: isPayloadSizeMismatch,
    message: payloadSizeMismatchMessage,
  },
] as const);

export function validateCompletedSessionDownload(
  input: DownloadCompletionIntegrityInput,
): string | null {
  return FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS.run(
    FILE_DOWNLOAD_COMPLETION_POLICY_TABLE,
    input,
  ).errorMessage;
}

// ---------------------------------------------------------------------------
// Binary Fast-Path & Chunked Persistence Executors
// ---------------------------------------------------------------------------

function errorToMessage(error: unknown): string {
  const isErr = error instanceof Error;
  const pick: Record<'true' | 'false', string> = {
    get true() {
      return (error as Error).message;
    },
    get false() {
      return String(error);
    },
  };
  return pick[String(isErr) as 'true' | 'false'];
}

export function startBinaryFastPathDownloadExecution(options: {
  requestId: string;
  downloadPath: string;
  fileName: string;
  totalBytes: number;
  resolvedDestination: FileTransferDownloadDestination;
  activeBinaryDownloadControllers: Map<string, AbortController>;
  isDisposing: { (): boolean };
  isBinaryCurrent: { (): boolean };
  downloadStore?: FileTransferDownloadStore;
  fetchBinaryFile: {
    (params: {
      requestId: string;
      remotePath: string;
      fileName: string;
      totalBytes: number;
      destination: FileTransferDownloadDestination;
      signal: AbortSignal;
      onProgress: { (progress: { receivedBytes: number; expectedBytes: number }): void };
    }): Promise<void>;
  };
  onProgressBytes: { (receivedBytes: number): void };
  onCompleted: { (): void };
  onFailed: { (effectiveMessage: string, isCurrent: boolean): void };
  deleteDownloadSession: { (): void };
}) {
  const binaryController = new AbortController();
  options.activeBinaryDownloadControllers.set(options.requestId, binaryController);
  let binarySettled = false;

  function releaseBinaryController() {
    void (
      options.activeBinaryDownloadControllers.get(options.requestId) === binaryController &&
      options.activeBinaryDownloadControllers.delete(options.requestId)
    );
  }

  async function runFailureCleanup(message: string) {
    let effectiveMessage = message;
    try {
      await options.downloadStore?.abort({
        destination: options.resolvedDestination,
      });
    } catch (cleanupError) {
      effectiveMessage = `${message}; cleanup failed: ${errorToMessage(cleanupError)}`;
    }
    options.onFailed(effectiveMessage, options.isBinaryCurrent());
    options.deleteDownloadSession();
  }

  function finishBinaryFailure(error: unknown) {
    void (
      !binarySettled &&
      ((binarySettled = true),
      releaseBinaryController(),
      !binaryController.signal.aborted && binaryController.abort(),
      void runFailureCleanup(errorToMessage(error)))
    );
  }

  function handleAbortSignal() {
    const shouldFail =
      !options.isDisposing() && !binarySettled && !options.isBinaryCurrent();
    void (
      shouldFail &&
      finishBinaryFailure(new DOMException('Binary download aborted', 'AbortError'))
    );
  }

  binaryController.signal.addEventListener('abort', handleAbortSignal);

  function handleProgress(progress: { receivedBytes: number; expectedBytes: number }) {
    void (options.isBinaryCurrent() && options.onProgressBytes(progress.receivedBytes));
  }

  function handleCompleteResolved() {
    void (options.isBinaryCurrent() && options.onCompleted());
    options.deleteDownloadSession();
  }

  function handleCompleteRejected(completeError: unknown) {
    binarySettled = false;
    finishBinaryFailure(completeError);
  }

  function finalizeBinary() {
    return options.downloadStore
      ?.complete({
        destination: options.resolvedDestination,
        totalBytes: options.totalBytes,
      })
      .then(handleCompleteResolved)
      .catch(handleCompleteRejected);
  }

  function abortStaleBinary() {
    options.downloadStore?.abort({ destination: options.resolvedDestination });
    options.deleteDownloadSession();
  }

  function handleFetchResolved() {
    binarySettled = true;
    releaseBinaryController();
    const nextStep: Record<'true' | 'false', unknown> = {
      get true() {
        return finalizeBinary();
      },
      get false() {
        return abortStaleBinary();
      },
    };
    void nextStep[String(options.isBinaryCurrent()) as 'true' | 'false'];
  }

  function handleFetchRejected(error: unknown) {
    void (!binarySettled && finishBinaryFailure(error));
  }

  void options
    .fetchBinaryFile({
      requestId: options.requestId,
      remotePath: options.downloadPath,
      fileName: options.fileName,
      totalBytes: options.totalBytes,
      destination: options.resolvedDestination,
      signal: binaryController.signal,
      onProgress: handleProgress,
    })
    .then(handleFetchResolved)
    .catch(handleFetchRejected);
}

export async function executePersistCompletedDownload(options: {
  requestId: string;
  fileName: string;
  reportedTotalBytes: number;
  requestScopeId: string;
  requestDestination?: FileTransferDownloadDestination;
  orderedChunks: ReadonlyArray<string | undefined>;
  validationError: string | null;
  downloadStore?: FileTransferDownloadStore;
  isDisposed: { (): boolean };
  onSuccess: { (): void };
  onFailure: { (failure: Error): void };
}): Promise<boolean> {
  let failure: Error | null = null;
  let completionOwnedCleanup = false;
  let disposedAfterPersist = false;
  try {
    void (options.validationError && failTransfer(options.validationError));
    const downloadStore =
      options.downloadStore ??
      failTransfer('download persistence capability unavailable');
    const requestDestination =
      options.requestDestination ??
      failTransfer(`download destination missing for ${options.requestId}`);
    void (
      requestDestination.scopeId !== options.requestScopeId &&
      failTransfer(`download scope changed for ${options.requestId}`)
    );
    await downloadStore.persist({
      requestId: options.requestId,
      fileName: options.fileName,
      totalBytes: options.reportedTotalBytes,
      chunksBase64: options.orderedChunks as string[],
      destination: requestDestination,
    });
    disposedAfterPersist = options.isDisposed();
    const shouldComplete = !disposedAfterPersist;
    await (
      shouldComplete &&
      ((completionOwnedCleanup = true),
      downloadStore.complete({
        destination: requestDestination,
        totalBytes: options.reportedTotalBytes,
      }))
    );
  } catch (error) {
    const isErr = error instanceof Error;
    const toErr: Record<'true' | 'false', Error> = {
      get true() {
        return error as Error;
      },
      get false() {
        return new Error(String(error));
      },
    };
    failure = toErr[String(isErr) as 'true' | 'false'];
  }

  async function abortAfterFailure(failureBeforeCleanup: Error) {
    try {
      await options.downloadStore!.abort({
        destination: options.requestDestination!,
      });
    } catch (cleanupError) {
      failure = new Error(
        `${failureBeforeCleanup.message}; cleanup failed: ${errorToMessage(cleanupError)}`,
      );
    }
  }

  async function settleOutcome(): Promise<boolean> {
    const needAbort =
      failure !== null &&
      !completionOwnedCleanup &&
      options.requestDestination !== undefined &&
      options.downloadStore !== undefined;
    await (needAbort && abortAfterFailure(failure as Error));
    const stillAlive = !options.isDisposed();
    const hasFailure = failure !== null;
    void (stillAlive && hasFailure && options.onFailure(failure as Error));
    void (stillAlive && !hasFailure && options.onSuccess());
    return stillAlive;
  }

  const dropped = disposedAfterPersist || options.isDisposed();
  const finish: Record<'true' | 'false', Promise<boolean>> = {
    get true() {
      return Promise.resolve(false);
    },
    get false() {
      return settleOutcome();
    },
  };
  return finish[String(dropped) as 'true' | 'false'];
}

export {
  FILE_DOWNLOAD_START_ADMISSION_TABLE,
  FILE_PREVIEW_CHUNK_ADMISSION_TABLE,
  FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE,
  FILE_DOWNLOAD_COMPLETION_POLICY_TABLE,
};
