// @policy-table
import {
  type CompositeChip,
} from '@zterm/shared';
import { bindWasmDecisionChips } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { TransferProgress } from './types';
import type {
  FileTransferDownloadDestination,
  FileTransferDownloadStore,
} from './file-transfer-native-store-port';

export const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

export function decodeBase64Bytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function decodeBase64Text(chunks: string[]): string {
  const decoder = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  });
  let text = '';
  chunks.forEach((chunk, index) => {
    text += decoder.decode(decodeBase64Bytes(chunk), {
      stream: index < chunks.length - 1,
    });
  });
  text += decoder.decode();
  return text;
}

export function buildOrderedPreviewChunks(input: {
  chunks: Map<number, string>;
  expectedChunks: number | null;
  expectedBytes: number;
}): string[] {
  const expectedChunks =
    input.expectedChunks ?? (input.expectedBytes === 0 ? 0 : input.chunks.size);
  !Number.isInteger(expectedChunks)
    || expectedChunks < 0
    || input.chunks.size !== expectedChunks
    ? (() => {
      throw new Error(
        `incomplete text preview: received ${input.chunks.size} of ${expectedChunks} chunks`,
      );
    })()
    : undefined;
  let observedBytes = 0;
  const orderedChunks: string[] = [];
  for (let index = 0; index < expectedChunks; index += 1) {
    const chunk = input.chunks.get(index);
    const safeChunk = typeof chunk === 'string'
      ? chunk
      : (() => { throw new Error(`incomplete text preview: missing chunk ${index}`); })();
    observedBytes += decodeBase64Bytes(safeChunk).length;
    orderedChunks.push(safeChunk);
  }
  observedBytes !== input.expectedBytes
    ? (() => {
      throw new Error(
        `text preview size mismatch: received ${observedBytes} bytes, expected ${input.expectedBytes}`,
      );
    })()
    : undefined;
  return orderedChunks;
}

export function updateTransferList(
  transfers: TransferProgress[],
  requestId: string,
  updater: (current: TransferProgress) => TransferProgress,
): TransferProgress[] {
  return transfers.map((item) => (item.id === requestId ? updater(item) : item));
}

// ---------------------------------------------------------------------------
// 1. File Download Start Admission (@table:decisions + CompositeChip)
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

// @table:decisions module=file_transfer_session_chips object=FileDownloadStartAdmission
export const FILE_DOWNLOAD_START_ADMISSION_TABLE: readonly FileDownloadStartAdmissionRow[] = Object.freeze([
  {
    disposed: true,
    generationMismatch: undefined,
    scopeMismatch: undefined,
    canUseBinaryFastPath: undefined,
    action: 'reject-disposed',
  },
  {
    disposed: false,
    generationMismatch: true,
    scopeMismatch: undefined,
    canUseBinaryFastPath: undefined,
    action: 'reject-generation-changed',
  },
  {
    disposed: false,
    generationMismatch: false,
    scopeMismatch: true,
    canUseBinaryFastPath: undefined,
    action: 'reject-scope-changed',
  },
  {
    disposed: false,
    generationMismatch: false,
    scopeMismatch: false,
    canUseBinaryFastPath: true,
    action: 'start-binary-fast-path',
  },
  {
    disposed: false,
    generationMismatch: false,
    scopeMismatch: false,
    canUseBinaryFastPath: false,
    action: 'start-chunked-ws-download',
  },]);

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

export const FILE_DOWNLOAD_START_ADMISSION_CHIPS: CompositeChip<
  typeof FILE_DOWNLOAD_START_ADMISSION_TABLE,
  FileDownloadStartAdmissionInput,
  FileDownloadStartAdmissionAction
> = bindWasmDecisionChips<
  typeof FILE_DOWNLOAD_START_ADMISSION_TABLE,
  FileDownloadStartAdmissionInput,
  {
    readonly disposed: boolean;
    readonly generationMismatch: boolean;
    readonly scopeMismatch: boolean;
    readonly canUseBinaryFastPath: boolean;
  },
  (typeof FILE_DOWNLOAD_START_ADMISSION_TABLE)[number],
  FileDownloadStartAdmissionAction
>(
  'file_transfer.download_start_admit.chips',
  'download_start_request',
  'download_start_admission',
  (_ctx, input) => ({
    disposed: input.disposed,
    generationMismatch:
      input.probeGeneration !== undefined
      && input.probeGeneration !== input.openDownloadGeneration,
    scopeMismatch: input.intentScopeId !== input.sessionScopeId,
    canUseBinaryFastPath:
      input.hasResolvedDestination
      && input.binaryDownloadEnabled
      && input.hasFetchBinaryFile,
  }),
  (row) => row.action,
);

// ---------------------------------------------------------------------------
// 2. Text Preview Chunk Admission (@table:decisions + CompositeChip)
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

// @table:decisions module=file_transfer_session_chips object=FilePreviewChunkAdmission
export const FILE_PREVIEW_CHUNK_ADMISSION_TABLE: readonly FilePreviewChunkAdmissionRow[] = Object.freeze([
  {
    boundsValid: false,
    countConsistent: undefined,
    decodeValid: undefined,
    withinByteBudget: undefined,
    action: 'fail-invalid-bounds',
  },
  {
    boundsValid: true,
    countConsistent: false,
    decodeValid: undefined,
    withinByteBudget: undefined,
    action: 'fail-conflicting-count',
  },
  {
    boundsValid: true,
    countConsistent: true,
    decodeValid: false,
    withinByteBudget: undefined,
    action: 'fail-decode-error',
  },
  {
    boundsValid: true,
    countConsistent: true,
    decodeValid: true,
    withinByteBudget: false,
    action: 'fail-exceeds-limit',
  },
  {
    boundsValid: true,
    countConsistent: true,
    decodeValid: true,
    withinByteBudget: true,
    action: 'accept-preview-chunk',
  },]);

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

interface NormalizedPreviewChunkFacts {
  readonly chunkIndex: number;
  readonly boundsValid: boolean;
  readonly countConsistent: boolean;
  readonly decodeValid: boolean;
  readonly decodeErrorMessage: string | null;
  readonly chunkByteLength: number;
  readonly nextReceivedBytes: number;
  readonly withinByteBudget: boolean;
}

export const FILE_PREVIEW_CHUNK_COLD_SLOT = Object.freeze({
  table: FILE_PREVIEW_CHUNK_ADMISSION_TABLE,
  maxPreviewBytes: TEXT_PREVIEW_MAX_BYTES,
});

export const FILE_PREVIEW_CHUNK_ADMISSION_CHIPS: CompositeChip<
  typeof FILE_PREVIEW_CHUNK_COLD_SLOT,
  FilePreviewChunkAdmissionInput,
  FilePreviewChunkAdmissionOutput
> = bindWasmDecisionChips<
  typeof FILE_PREVIEW_CHUNK_COLD_SLOT,
  FilePreviewChunkAdmissionInput,
  NormalizedPreviewChunkFacts,
  FilePreviewChunkAdmissionRow,
  FilePreviewChunkAdmissionOutput
>(
  'file_transfer.preview_chunk_admit.chips',
  'preview_chunk_frame',
  'preview_chunk_admission',
  (ctx, input) => {
    const boundsValid =
      Number.isInteger(input.chunkIndex)
      && input.chunkIndex >= 0
      && Number.isInteger(input.totalChunks)
      && input.totalChunks >= 0
      && input.chunkIndex < input.totalChunks;
    const countConsistent =
      input.expectedChunks === null || input.expectedChunks === input.totalChunks;
    return !boundsValid || !countConsistent
      ? {
        chunkIndex: input.chunkIndex,
        boundsValid,
        countConsistent,
        decodeValid: false,
        decodeErrorMessage: null,
        chunkByteLength: 0,
        nextReceivedBytes: input.currentReceivedBytes,
        withinByteBudget: true,
      }
      : (() => {
        try {
          const decoded = decodeBase64Bytes(input.dataBase64);
          const nextReceivedBytes =
            input.currentReceivedBytes + decoded.length - input.previousChunkBytes;
          const budget = input.maxPreviewBytes ?? ctx.maxPreviewBytes;
          return {
            chunkIndex: input.chunkIndex,
            boundsValid: true,
            countConsistent: true,
            decodeValid: true,
            decodeErrorMessage: null,
            chunkByteLength: decoded.length,
            nextReceivedBytes,
            withinByteBudget: nextReceivedBytes <= budget,
          };
        } catch (error) {
          return {
            chunkIndex: input.chunkIndex,
            boundsValid: true,
            countConsistent: true,
            decodeValid: false,
            decodeErrorMessage: error instanceof Error ? error.message : String(error),
            chunkByteLength: 0,
            nextReceivedBytes: input.currentReceivedBytes,
            withinByteBudget: true,
          };
        }
      })();
  },
  (row, _ctx, facts) => {
    const errorMessage =
      row.action === 'fail-invalid-bounds'
        ? `invalid text preview chunk ${facts.chunkIndex}`
        : row.action === 'fail-conflicting-count'
          ? 'conflicting text preview chunk count'
          : row.action === 'fail-decode-error'
            ? `invalid text preview chunk ${facts.chunkIndex}: ${facts.decodeErrorMessage ?? ''}`
            : row.action === 'fail-exceeds-limit'
              ? 'text preview exceeds 512 KiB limit'
              : null;
    return {
      action: row.action,
      chunkByteLength: facts.chunkByteLength,
      nextReceivedBytes: facts.nextReceivedBytes,
      errorMessage,
    };
  },
);

// ---------------------------------------------------------------------------
// 3. Binary/Base64 Download Chunk Admission (@table:decisions + CompositeChip)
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

// @table:decisions module=file_transfer_session_chips object=FileDownloadChunkAdmission
export const FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE: readonly FileDownloadChunkAdmissionRow[] = Object.freeze([
  {
    hasActiveAssembly: false,
    boundsValid: undefined,
    countConsistent: undefined,
    isDuplicateChunk: undefined,
    duplicateMatches: undefined,
    decodeValid: undefined,
    action: 'reject-inactive',
  },
  {
    hasActiveAssembly: true,
    boundsValid: false,
    countConsistent: undefined,
    isDuplicateChunk: undefined,
    duplicateMatches: undefined,
    decodeValid: undefined,
    action: 'reject-invalid-bounds',
  },
  {
    hasActiveAssembly: true,
    boundsValid: true,
    countConsistent: false,
    isDuplicateChunk: undefined,
    duplicateMatches: undefined,
    decodeValid: undefined,
    action: 'reject-conflicting-count',
  },
  {
    hasActiveAssembly: true,
    boundsValid: true,
    countConsistent: true,
    isDuplicateChunk: true,
    duplicateMatches: true,
    decodeValid: undefined,
    action: 'dedup-identical',
  },
  {
    hasActiveAssembly: true,
    boundsValid: true,
    countConsistent: true,
    isDuplicateChunk: true,
    duplicateMatches: false,
    decodeValid: undefined,
    action: 'reject-conflicting-duplicate',
  },
  {
    hasActiveAssembly: true,
    boundsValid: true,
    countConsistent: true,
    isDuplicateChunk: false,
    duplicateMatches: undefined,
    decodeValid: false,
    action: 'reject-decode-error',
  },
  {
    hasActiveAssembly: true,
    boundsValid: true,
    countConsistent: true,
    isDuplicateChunk: false,
    duplicateMatches: undefined,
    decodeValid: true,
    action: 'accept-download-chunk',
  },]);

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

export const FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS: CompositeChip<
  typeof FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE,
  FileDownloadChunkAdmissionInput,
  FileDownloadChunkAdmissionOutput
> = bindWasmDecisionChips<
  typeof FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE,
  FileDownloadChunkAdmissionInput,
  {
    readonly hasActiveAssembly: boolean;
    readonly boundsValid: boolean;
    readonly countConsistent: boolean;
    readonly isDuplicateChunk: boolean;
    readonly duplicateMatches: boolean;
    readonly decodeValid: boolean;
    readonly chunkByteLength: number;
  },
  FileDownloadChunkAdmissionRow,
  FileDownloadChunkAdmissionOutput
>(
  'file_transfer.download_chunk_admit.chips',
  'download_chunk_frame',
  'download_chunk_admission',
  (_ctx, input) => {
    return !input.hasActiveAssembly
      ? {
        hasActiveAssembly: false,
        boundsValid: false,
        countConsistent: false,
        isDuplicateChunk: false,
        duplicateMatches: false,
        decodeValid: false,
        chunkByteLength: 0,
      }
      : (() => {
        const boundsValid =
          Number.isInteger(input.chunkIndex)
          && input.chunkIndex >= 0
          && Number.isInteger(input.totalChunks)
          && input.totalChunks >= 1
          && input.chunkIndex < input.totalChunks;
        const countConsistent =
          input.expectedChunks === null || input.expectedChunks === input.totalChunks;
        const isDuplicateChunk = input.existingChunkData !== undefined;
        const duplicateMatches = isDuplicateChunk && input.existingChunkData === input.dataBase64;
        return !boundsValid || !countConsistent || isDuplicateChunk
          ? {
            hasActiveAssembly: true,
            boundsValid,
            countConsistent,
            isDuplicateChunk,
            duplicateMatches,
            decodeValid: false,
            chunkByteLength: 0,
          }
          : (() => {
            try {
              const decoded = decodeBase64Bytes(input.dataBase64);
              return {
                hasActiveAssembly: true,
                boundsValid: true,
                countConsistent: true,
                isDuplicateChunk: false,
                duplicateMatches: false,
                decodeValid: true,
                chunkByteLength: decoded.length,
              };
            } catch {
              return {
                hasActiveAssembly: true,
                boundsValid: true,
                countConsistent: true,
                isDuplicateChunk: false,
                duplicateMatches: false,
                decodeValid: false,
                chunkByteLength: 0,
              };
            }
          })();
      })();
  },
  (row, _ctx, facts) => ({
    action: row.action,
    chunkByteLength: facts.chunkByteLength,
  }),
);

// ---------------------------------------------------------------------------
// 4. File Download Completion Integrity (@table:decisions + CompositeChip)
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

// @table:decisions module=file_transfer_session_chips object=FileDownloadCompletionPolicy
export const FILE_DOWNLOAD_COMPLETION_POLICY_TABLE: readonly FileDownloadCompletionPolicyRow[] = Object.freeze([
  {
    missingChunks: true,
    sourceSizeChanged: undefined,
    payloadSizeMismatch: undefined,
    outcome: 'fail-missing-chunks',
  },
  {
    missingChunks: false,
    sourceSizeChanged: true,
    payloadSizeMismatch: undefined,
    outcome: 'fail-source-size-changed',
  },
  {
    missingChunks: false,
    sourceSizeChanged: false,
    payloadSizeMismatch: true,
    outcome: 'fail-payload-size-mismatch',
  },
  {
    missingChunks: false,
    sourceSizeChanged: false,
    payloadSizeMismatch: false,
    outcome: 'integrity-ok',
  },]);

export interface FileDownloadCompletionIntegrityOutput {
  readonly outcome: FileDownloadCompletionPolicyOutcome;
  readonly errorMessage: string | null;
}

export const FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS: CompositeChip<
  typeof FILE_DOWNLOAD_COMPLETION_POLICY_TABLE,
  DownloadCompletionIntegrityInput,
  FileDownloadCompletionIntegrityOutput
> = bindWasmDecisionChips<
  typeof FILE_DOWNLOAD_COMPLETION_POLICY_TABLE,
  DownloadCompletionIntegrityInput,
  {
    readonly missingChunks: boolean;
    readonly sourceSizeChanged: boolean;
    readonly payloadSizeMismatch: boolean;
    readonly trackedReceivedBytes: number;
    readonly reportedTotalBytes: number;
  },
  FileDownloadCompletionPolicyRow,
  FileDownloadCompletionIntegrityOutput
>(
  'file_transfer.download_complete_integrity.chips',
  'completed_download_facts',
  'download_completion_integrity',
  (_ctx, c) => ({
    missingChunks:
      c.expectedChunks === null
      || (c.expectedChunks > 0 && c.orderedChunks.some((chunk) => typeof chunk !== 'string'))
      || (c.expectedChunks === 0 && c.reportedTotalBytes !== 0),
    sourceSizeChanged: c.trackedTotalBytes !== c.reportedTotalBytes,
    payloadSizeMismatch: c.trackedReceivedBytes !== c.reportedTotalBytes,
    trackedReceivedBytes: c.trackedReceivedBytes,
    reportedTotalBytes: c.reportedTotalBytes,
  }),
  (row, _ctx, facts) => {
    const errorMessage =
      row.outcome === 'fail-missing-chunks'
        ? 'download completed before every chunk was received'
        : row.outcome === 'fail-source-size-changed'
          ? `download source size changed: received ${facts.reportedTotalBytes} bytes`
          : row.outcome === 'fail-payload-size-mismatch'
            ? `download payload size mismatch: received ${facts.trackedReceivedBytes} bytes, expected ${facts.reportedTotalBytes}`
            : null;
    return {
      outcome: row.outcome,
      errorMessage,
    };
  },
);

export const FILE_DOWNLOAD_COMPLETION_VALIDATION_TABLE = Object.freeze([
  {
    id: 'missingChunks',
    when: (c: DownloadCompletionIntegrityInput) =>
      c.expectedChunks === null
      || (c.expectedChunks > 0 && c.orderedChunks.some((chunk) => typeof chunk !== 'string'))
      || (c.expectedChunks === 0 && c.reportedTotalBytes !== 0),
    message: () => 'download completed before every chunk was received',
  },
  {
    id: 'sourceSizeChanged',
    when: (c: DownloadCompletionIntegrityInput) => c.trackedTotalBytes !== c.reportedTotalBytes,
    message: (c: DownloadCompletionIntegrityInput) =>
      `download source size changed: received ${c.reportedTotalBytes} bytes`,
  },
  {
    id: 'payloadSizeMismatch',
    when: (c: DownloadCompletionIntegrityInput) => c.trackedReceivedBytes !== c.reportedTotalBytes,
    message: (c: DownloadCompletionIntegrityInput) =>
      `download payload size mismatch: received ${c.trackedReceivedBytes} bytes, expected ${c.reportedTotalBytes}`,
  },
] as const);

export function validateCompletedSessionDownload(
  input: DownloadCompletionIntegrityInput,
): string | null {
  return FILE_DOWNLOAD_COMPLETION_INTEGRITY_CHIPS.run(FILE_DOWNLOAD_COMPLETION_POLICY_TABLE, input).errorMessage;
}

// ---------------------------------------------------------------------------
// Binary Fast-Path & Chunked Persistence Executors
// ---------------------------------------------------------------------------

export function startBinaryFastPathDownloadExecution(options: {
  requestId: string;
  downloadPath: string;
  fileName: string;
  totalBytes: number;
  resolvedDestination: FileTransferDownloadDestination;
  activeBinaryDownloadControllers: Map<string, AbortController>;
  isDisposing: () => boolean;
  isBinaryCurrent: () => boolean;
  downloadStore?: FileTransferDownloadStore;
  fetchBinaryFile: (params: {
    requestId: string;
    remotePath: string;
    fileName: string;
    totalBytes: number;
    destination: FileTransferDownloadDestination;
    signal: AbortSignal;
    onProgress: (progress: { receivedBytes: number; expectedBytes: number }) => void;
  }) => Promise<void>;
  onProgressBytes: (receivedBytes: number) => void;
  onCompleted: () => void;
  onFailed: (effectiveMessage: string, isCurrent: boolean) => void;
  deleteDownloadSession: () => void;
}) {
  const binaryController = new AbortController();
  options.activeBinaryDownloadControllers.set(options.requestId, binaryController);
  let binarySettled = false;

  const releaseBinaryController = () => {
    options.activeBinaryDownloadControllers.get(options.requestId) === binaryController
      ? options.activeBinaryDownloadControllers.delete(options.requestId)
      : undefined;
  };

  const finishBinaryFailure = (error: unknown) => {
    return binarySettled ? undefined : (() => {
      binarySettled = true;
      releaseBinaryController();
      !binaryController.signal.aborted ? binaryController.abort() : undefined;
      const message = error instanceof Error ? error.message : String(error);
      return void (async () => {
        let effectiveMessage = message;
        try {
          await options.downloadStore?.abort({
            destination: options.resolvedDestination,
          });
        } catch (cleanupError) {
          const cleanupMessage =
            cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
          effectiveMessage = `${message}; cleanup failed: ${cleanupMessage}`;
        }
        options.onFailed(effectiveMessage, options.isBinaryCurrent());
        options.deleteDownloadSession();
      })();
    })();
  };

  binaryController.signal.addEventListener('abort', () => {
    options.isDisposing()
      ? undefined
      : !binarySettled && !options.isBinaryCurrent()
        ? finishBinaryFailure(new DOMException('Binary download aborted', 'AbortError'))
        : undefined;
  });

  void options
    .fetchBinaryFile({
      requestId: options.requestId,
      remotePath: options.downloadPath,
      fileName: options.fileName,
      totalBytes: options.totalBytes,
      destination: options.resolvedDestination,
      signal: binaryController.signal,
      onProgress: ({ receivedBytes }) => {
        options.isBinaryCurrent() ? options.onProgressBytes(receivedBytes) : undefined;
      },
    })
    .then(() => {
      binarySettled = true;
      releaseBinaryController();
      !options.isBinaryCurrent()
        ? (() => {
          void options.downloadStore?.abort({
            destination: options.resolvedDestination,
          });
          options.deleteDownloadSession();
        })()
        : (() => {
          void options.downloadStore
            ?.complete({
              destination: options.resolvedDestination,
              totalBytes: options.totalBytes,
            })
            .then(() => {
              options.isBinaryCurrent()
                ? (() => {
                  options.onCompleted();
                  options.deleteDownloadSession();
                })()
                : options.deleteDownloadSession();
            })
            .catch((completeError) => {
              binarySettled = false;
              finishBinaryFailure(completeError);
            });
        })();
    })
    .catch((error) => {
      !binarySettled ? finishBinaryFailure(error) : undefined;
    });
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
  isDisposed: () => boolean;
  onSuccess: () => void;
  onFailure: (failure: Error) => void;
}): Promise<boolean> {
  let failure: Error | null = null;
  let completionOwnedCleanup = false;
  let disposedAfterPersist = false;
  try {
    const validationError = options.validationError;
    validationError ? (() => { throw new Error(validationError); })() : undefined;
    const downloadStore = options.downloadStore
      ?? (() => { throw new Error('download persistence capability unavailable'); })();
    const requestDestination = options.requestDestination
      ?? (() => { throw new Error(`download destination missing for ${options.requestId}`); })();
    requestDestination.scopeId !== options.requestScopeId
      ? (() => { throw new Error(`download scope changed for ${options.requestId}`); })()
      : undefined;
    await downloadStore.persist({
      requestId: options.requestId,
      fileName: options.fileName,
      totalBytes: options.reportedTotalBytes,
      chunksBase64: options.orderedChunks as string[],
      destination: requestDestination,
    });
    disposedAfterPersist = options.isDisposed();
    disposedAfterPersist
      ? undefined
      : await (async () => {
        completionOwnedCleanup = true;
        await downloadStore.complete({
          destination: requestDestination,
          totalBytes: options.reportedTotalBytes,
        });
      })();
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  return disposedAfterPersist || options.isDisposed()
    ? false
    : await (async () => {
      const failureBeforeCleanup = failure;
      failureBeforeCleanup && !completionOwnedCleanup && options.requestDestination && options.downloadStore
        ? await (async () => {
          try {
            await options.downloadStore!.abort({ destination: options.requestDestination! });
          } catch (cleanupError) {
            failure = new Error(
              `${failureBeforeCleanup.message}; cleanup failed: ${
                cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
              }`,
            );
          }
        })()
        : undefined;
      return options.isDisposed()
        ? false
        : (() => {
          const finalFailure = failure;
          finalFailure ? options.onFailure(finalFailure) : options.onSuccess();
          return true;
        })();
    })();
}
