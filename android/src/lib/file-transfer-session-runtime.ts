import {
  evaluateFrameDispatchTable,
  type FrameDispatchRow,
} from '@zterm/shared';
import type {
  FileDownloadChunkPayload,
  FileDownloadCompletePayload,
  FileDownloadErrorPayload,
  FileEntry,
  FileListErrorPayload,
  FileListResponsePayload,
  FileUploadChunkPayload,
  FileUploadEndPayload,
  FileUploadProgressPayload,
  FileUploadStartPayload,
  TransferProgress,
} from './types';
import type {
  FileTransferDownloadDestination,
  FileTransferDownloadIntent,
  FileTransferDownloadStore,
} from './file-transfer-native-store-port';
import {
  FILE_TRANSFER_UPLOAD_RESUME_RETRY_DELAY_MS,
  FILE_TRANSFER_UPLOAD_RESUME_RETRY_LIMIT,
  type UploadResumePolicy,
} from './file-transfer-throughput-runtime';

export interface FileTransferSessionRuntimeState {
  remotePath: string;
  remoteParentPath: string | null;
  remoteEntries: FileEntry[];
  remoteLoading: boolean;
  remoteError: string | null;
  transfers: TransferProgress[];
  preview: {
    requestId: string | null;
    fileName: string | null;
    loading: boolean;
    text: string | null;
    error: string | null;
  };
}

export type FileTransferSessionRuntimeMessage =
  | { type: 'file-list-response'; payload: FileListResponsePayload }
  | { type: 'file-list-error'; payload: FileListErrorPayload }
  | { type: 'file-download-chunk'; payload: FileDownloadChunkPayload }
  | { type: 'file-download-complete'; payload: FileDownloadCompletePayload }
  | { type: 'file-download-error'; payload: FileDownloadErrorPayload }
  | { type: 'file-upload-progress'; payload: FileUploadProgressPayload }
  | { type: 'file-upload-complete'; payload: { requestId: string; filePath?: string; bytes?: number } }
  | { type: 'file-upload-error'; payload: { requestId: string; error: string } };

export interface FileTransferDownloadProbe {
  generation: number;
}

export interface FileTransferSessionRuntimeDeps {
  now?: () => number;
  randomId?: () => string;
  binaryPath?: 'lan' | 'tailscale';
  downloadStore?: FileTransferDownloadStore;
  fetchBinaryFile?: (options: {
    requestId: string;
    remotePath: string;
    fileName: string;
    totalBytes: number;
    destination: FileTransferDownloadDestination;
    signal: AbortSignal;
    onProgress: (progress: {
      receivedBytes: number;
      expectedBytes: number;
    }) => void;
  }) => Promise<void>;
}

interface UploadProgressWaiter {
  minTransferredChunks: number;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

function createDefaultState(): FileTransferSessionRuntimeState {
  return {
    remotePath: '',
    remoteParentPath: null,
    remoteEntries: [],
    remoteLoading: false,
    remoteError: null,
    transfers: [],
    preview: {
      requestId: null,
      fileName: null,
      loading: false,
      text: null,
      error: null,
    },
  };
}

function decodeBase64Bytes(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function decodeBase64Text(chunks: string[]) {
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

function buildOrderedPreviewChunks(input: {
  chunks: Map<number, string>;
  expectedChunks: number | null;
  expectedBytes: number;
}) {
  const expectedChunks =
    input.expectedChunks ?? (input.expectedBytes === 0 ? 0 : input.chunks.size);
  if (
    !Number.isInteger(expectedChunks) ||
    expectedChunks < 0 ||
    input.chunks.size !== expectedChunks
  ) {
    throw new Error(
      `incomplete text preview: received ${input.chunks.size} of ${expectedChunks} chunks`,
    );
  }
  let observedBytes = 0;
  const orderedChunks: string[] = [];
  for (let index = 0; index < expectedChunks; index += 1) {
    const chunk = input.chunks.get(index);
    if (typeof chunk !== 'string') {
      throw new Error(`incomplete text preview: missing chunk ${index}`);
    }
    observedBytes += decodeBase64Bytes(chunk).length;
    orderedChunks.push(chunk);
  }
  if (observedBytes !== input.expectedBytes) {
    throw new Error(
      `text preview size mismatch: received ${observedBytes} bytes, expected ${input.expectedBytes}`,
    );
  }
  return orderedChunks;
}

function updateTransfer(
  transfers: TransferProgress[],
  requestId: string,
  updater: (current: TransferProgress) => TransferProgress,
) {
  return transfers.map((item) => (item.id === requestId ? updater(item) : item));
}

export interface DownloadCompletionIntegrityInput {
  readonly expectedChunks: number | null;
  readonly orderedChunks: ReadonlyArray<string | undefined>;
  readonly trackedTotalBytes: number;
  readonly trackedReceivedBytes: number;
  readonly reportedTotalBytes: number;
}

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
    message: (c: DownloadCompletionIntegrityInput) => `download source size changed: received ${c.reportedTotalBytes} bytes`,
  },
  {
    id: 'payloadSizeMismatch',
    when: (c: DownloadCompletionIntegrityInput) => c.trackedReceivedBytes !== c.reportedTotalBytes,
    message: (c: DownloadCompletionIntegrityInput) =>
      `download payload size mismatch: received ${c.trackedReceivedBytes} bytes, expected ${c.reportedTotalBytes}`,
  },
] as const);

export function validateCompletedSessionDownload(input: DownloadCompletionIntegrityInput): string | null {
  for (const rule of FILE_DOWNLOAD_COMPLETION_VALIDATION_TABLE) {
    if (rule.when(input)) return rule.message(input);
  }
  return null;
}

export function createFileTransferSessionRuntime(deps?: FileTransferSessionRuntimeDeps) {
  const binaryDownloadEnabled = deps?.binaryPath === 'lan' || deps?.binaryPath === 'tailscale';
  let state = createDefaultState();
  let activeListRequestId: string | null = null;
  let sessionGeneration = 0;
  let sessionScopeId = '';
  let requestSequence = 0;
  let disposed = false;
  let activePreviewRequestId: string | null = null;
  let previewChunks = new Map<number, string>();
  let previewChunkByteLengths = new Map<number, number>();
  let previewReceivedBytes = 0;
  let previewExpectedChunks: number | null = null;
  const stateListeners = new Set<() => void>();
  const pendingTransferWaiters = new Map<string, {
    kind: 'download' | 'upload';
    resolve: () => void;
    reject: (error: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
  }>();
  const uploadProgressWaiters = new Map<string, Set<UploadProgressWaiter>>();
  const uploadChunkCounts = new Map<string, number>();
  const now = deps?.now ?? (() => Date.now());
  const randomId = deps?.randomId ?? (() => Math.random().toString(36).slice(2, 6));
  const sessionDownloads = new Map<string, {
    generation: number;
    scopeId: string;
    destination?: FileTransferDownloadDestination;
    fileName: string;
    totalBytes: number;
    chunks: Map<number, string>;
    expectedChunks: number | null;
    receivedBytes: number;
    completionStarted: boolean;
    status: 'receiving' | 'persisting' | 'done' | 'error';
    error?: string;
  }>();
  let openDownloadGeneration = 0;
  let disposing = false;
  const activeBinaryDownloadControllers = new Map<string, AbortController>();

  const failPreview = (requestId: string | null, fileName: string | null, error: string): true => {
    clearPreviewAssembly();
    state = { ...state, preview: { requestId, fileName, loading: false, text: null, error } };
    return true;
  };

  const clearPreviewAssembly = () => {
    activePreviewRequestId = null;
    previewChunks = new Map();
    previewChunkByteLengths = new Map();
    previewReceivedBytes = 0;
    previewExpectedChunks = null;
  };

  const registerTransferWaiter = (kind: 'download' | 'upload', requestId: string, defaultFailMsg: string, timeoutMs?: number, timeoutMsg?: string) =>
    new Promise<void>((resolve, reject) => {
      const transfer = findTransfer(requestId);
      if (transfer?.status === 'done') { resolve(); return; }
      if (transfer?.status === 'error') { reject(new Error(transfer.error || defaultFailMsg)); return; }
      const timer = timeoutMs !== undefined
        ? setTimeout(() => { pendingTransferWaiters.delete(requestId); reject(new Error(timeoutMsg || defaultFailMsg)); }, timeoutMs)
        : undefined;
      pendingTransferWaiters.set(requestId, { kind, resolve, reject, timer });
    });

  const settleTransferWaiter = (requestId: string, error?: Error, expectedKind?: 'download' | 'upload') => {
    const waiter = pendingTransferWaiters.get(requestId);
    if (!waiter) return;
    if (expectedKind && waiter.kind !== expectedKind) return;
    pendingTransferWaiters.delete(requestId);
    if (waiter.timer !== undefined) clearTimeout(waiter.timer);
    if (error) waiter.reject(error);
    else waiter.resolve();
  };

  const clearDownloadAssembly = (
    requestId: string,
    download: {
      chunks: Map<number, string>;
      expectedChunks: number | null;
      receivedBytes: number;
      completionStarted: boolean;
      destination?: FileTransferDownloadDestination;
    },
  ) => {
    download.chunks.clear();
    download.expectedChunks = null;
    download.receivedBytes = 0;
    download.completionStarted = false;
    download.destination = undefined;
    sessionDownloads.delete(requestId);
  };

  const findTransfer = (requestId: string) => state.transfers.find((item) => item.id === requestId);

  const clearUploadProgressWaiters = (requestId: string, error?: Error) => {
    const pending = uploadProgressWaiters.get(requestId);
    if (!pending) {
      return;
    }
    uploadProgressWaiters.delete(requestId);
    for (const waiter of pending) {
      clearTimeout(waiter.timer);
      if (error) {
        waiter.reject(error);
      } else {
        waiter.resolve();
      }
    }
  };

  const resolveSatisfiedUploadProgressWaiters = (requestId: string) => {
    const pending = uploadProgressWaiters.get(requestId);
    if (!pending) {
      return;
    }
    const transfer = findTransfer(requestId);
    if (!transfer) {
      return;
    }
    if (transfer.status === 'error') {
      clearUploadProgressWaiters(requestId, new Error(transfer.error || 'upload failed'));
      return;
    }
    if (transfer.status === 'done') {
      clearUploadProgressWaiters(requestId);
      return;
    }
    for (const waiter of Array.from(pending)) {
      if (transfer.transferredBytes >= waiter.minTransferredChunks) {
        pending.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    }
    if (pending.size === 0) {
      uploadProgressWaiters.delete(requestId);
    }
  };

  const waitForUploadProgress = (
    requestId: string,
    minTransferredChunks: number,
    timeoutMs: number,
  ) => {
    const transfer = findTransfer(requestId);
    if (transfer?.status === 'error') {
      return Promise.reject(new Error(transfer.error || 'upload failed'));
    }
    if (transfer?.status === 'done' || (transfer?.transferredBytes ?? -1) >= minTransferredChunks) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: UploadProgressWaiter = {
        minTransferredChunks,
        resolve,
        reject,
        timer: setTimeout(() => {
          const pending = uploadProgressWaiters.get(requestId);
          pending?.delete(waiter);
          if (pending?.size === 0) {
            uploadProgressWaiters.delete(requestId);
          }
          reject(new Error(`upload progress timeout at chunk ${minTransferredChunks}`));
        }, timeoutMs),
      };
      const pending = uploadProgressWaiters.get(requestId) ?? new Set<UploadProgressWaiter>();
      pending.add(waiter);
      uploadProgressWaiters.set(requestId, pending);
    });
  };

  const readUploadResumeChunk = (requestId: string): number | null => {
    const totalChunks = uploadChunkCounts.get(requestId);
    if (totalChunks === undefined) {
      return null;
    }
    const transfer = findTransfer(requestId);
    if (transfer?.status === 'done') {
      return totalChunks;
    }
    if (!transfer || transfer.status === 'error') {
      return null;
    }
    const acknowledgedChunks = Number.isInteger(transfer.transferredBytes)
      ? transfer.transferredBytes
      : 0;
    return Math.min(Math.max(acknowledgedChunks, 0), totalChunks);
  };

  const createUploadResumePolicy = (requestId: string): UploadResumePolicy => ({
    maxAttempts: FILE_TRANSFER_UPLOAD_RESUME_RETRY_LIMIT,
    delayMs: FILE_TRANSFER_UPLOAD_RESUME_RETRY_DELAY_MS,
    getResumeChunkIndex: () => readUploadResumeChunk(requestId),
  });

  const emitStateChange = () => {
    for (const listener of Array.from(stateListeners)) {
      listener();
    }
  };

  return {
    getState() {
      return state;
    },

    subscribe(listener: () => void) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },

    emitStateChange() {
      emitStateChange();
    },

    getCurrentDownloadGeneration() {
      return sessionGeneration;
    },

    open(initialRemotePath: string, scopeId = '') {
      if (disposed) {
        throw new Error('file transfer session runtime is disposed');
      }
      for (const requestId of activeBinaryDownloadControllers.keys()) {
        settleTransferWaiter(requestId, new Error('file transfer session reopened'));
      }
      for (const controller of activeBinaryDownloadControllers.values()) {
        controller.abort();
      }
      activeBinaryDownloadControllers.clear();
      sessionDownloads.clear();
      sessionGeneration += 1;
      for (const [requestId, waiter] of Array.from(pendingTransferWaiters.entries())) {
        if (waiter.kind === 'upload') {
          settleTransferWaiter(requestId, new Error('file transfer sheet reopened'));
        }
      }
      activeListRequestId = null;
      clearPreviewAssembly();
      for (const [requestId] of uploadProgressWaiters) {
        clearUploadProgressWaiters(requestId, new Error('file transfer sheet reopened'));
      }
      uploadChunkCounts.clear();
      state = {
        ...createDefaultState(),
        remotePath: initialRemotePath.trim(),
      };
      sessionScopeId = scopeId;
      openDownloadGeneration = sessionGeneration;
      emitStateChange();
      return state;
    },

    requestRemoteList(path: string, showHidden: boolean) {
      const requestId = `flist-${now()}-${randomId()}`;
      activeListRequestId = requestId;
      state = {
        ...state,
        remoteLoading: true,
        remoteError: null,
      };
      return {
        requestId,
        message: {
          type: 'file-list-request' as const,
          payload: { requestId, path, showHidden },
        },
      };
    },

    startDownload(
      entry: Pick<FileEntry, 'name' | 'size'>,
      remotePath: string,
      intent: FileTransferDownloadIntent,
      probe?: FileTransferDownloadProbe,
    ) {
      if (disposed) {
        throw new Error('file transfer session runtime is disposed');
      }
      const requestId = `fdl-${now()}-${randomId()}-${++requestSequence}`;
      const sessionGenerationAtStart = sessionGeneration;
      if (probe && (
        probe.generation !== openDownloadGeneration
      )) {
        throw new Error('download generation changed');
      }
      if (intent.scopeId !== sessionScopeId) {
        throw new Error('download scope changed');
      }
      const downloadPath = remotePath === '/' ? `/${entry.name}` : `${remotePath}/${entry.name}`;
      const resolvedDestination = deps?.downloadStore?.createDestination({
        requestId,
        scopeId: intent.scopeId,
        downloadDir: intent.downloadDir,
        fileName: entry.name,
      });
      sessionDownloads.set(requestId, {
        generation: sessionGeneration,
        scopeId: resolvedDestination?.scopeId ?? intent.scopeId,
        destination: resolvedDestination,
        fileName: entry.name,
        totalBytes: entry.size,
        chunks: new Map(),
        expectedChunks: entry.size === 0 ? 0 : null,
        receivedBytes: 0,
        completionStarted: false,
        status: 'receiving',
      });
      state = {
        ...state,
        transfers: [
          ...state.transfers,
          {
            id: requestId,
            fileName: entry.name,
            direction: 'download',
            totalBytes: entry.size,
            transferredBytes: 0,
            status: 'transferring',
          },
        ],
      };
      const requestBase: {
        requestId: string;
        waitForDone: () => Promise<void>;
        isCurrentSession: () => boolean;
        message?: {
          type: 'file-download-request';
          payload: {
            requestId: string;
            remotePath: string;
            fileName: string;
            totalBytes: number;
          };
        };
      } = {
        requestId,
        waitForDone: () => registerTransferWaiter('download', requestId, 'download failed'),
        isCurrentSession: () => (
          sessionGeneration === sessionGenerationAtStart
          && sessionScopeId === intent.scopeId
        ),
      };
      if (resolvedDestination && binaryDownloadEnabled && deps?.fetchBinaryFile) {
        const binaryController = new AbortController();
        activeBinaryDownloadControllers.set(requestId, binaryController);
        let binarySettled = false;
        const isBinaryCurrent = () => (
          !disposed
          && sessionGeneration === sessionGenerationAtStart
          && sessionScopeId === intent.scopeId
        );
        const releaseBinaryController = () => {
          if (activeBinaryDownloadControllers.get(requestId) === binaryController) {
            activeBinaryDownloadControllers.delete(requestId);
          }
        };
        const finishBinaryFailure = (error: unknown) => {
          if (binarySettled) {
            return;
          }
          binarySettled = true;
          releaseBinaryController();
          if (!binaryController.signal.aborted) {
            binaryController.abort();
          }
          const message = error instanceof Error ? error.message : String(error);
          return void (async () => {
            let effectiveMessage = message;
            if (resolvedDestination) {
              try {
                await deps.downloadStore?.abort({
                  destination: resolvedDestination,
                });
              } catch (cleanupError) {
                const cleanupMessage = cleanupError instanceof Error
                  ? cleanupError.message
                  : String(cleanupError);
                effectiveMessage = `${message}; cleanup failed: ${cleanupMessage}`;
              }
            }
            if (isBinaryCurrent()) {
              state = {
                ...state,
                transfers: updateTransfer(state.transfers, requestId, (current) => ({
                  ...current,
                  status: 'error',
                  error: effectiveMessage,
                })),
              };
              emitStateChange();
              settleTransferWaiter(requestId, new Error(effectiveMessage));
            }
            sessionDownloads.delete(requestId);
          })();
        };
        binaryController.signal.addEventListener('abort', () => {
          if (disposing) {
            return;
          }
          if (!binarySettled && !isBinaryCurrent()) {
            finishBinaryFailure(new DOMException('Binary download aborted', 'AbortError'));
          }
        });
        void deps.fetchBinaryFile({
          requestId,
          remotePath: downloadPath,
          fileName: entry.name,
          totalBytes: entry.size,
          destination: resolvedDestination,
          signal: binaryController.signal,
          onProgress: ({ receivedBytes }) => {
            if (!isBinaryCurrent()) {
              return;
            }
            state = {
              ...state,
              transfers: updateTransfer(state.transfers, requestId, (current) => ({
                ...current,
                transferredBytes: receivedBytes,
              })),
            };
            emitStateChange();
          },
        }).then(() => {
          binarySettled = true;
          releaseBinaryController();
          if (!isBinaryCurrent()) {
            if (resolvedDestination) {
              void deps.downloadStore?.abort({
                destination: resolvedDestination,
              });
            }
            sessionDownloads.delete(requestId);
            return;
          }
          void deps.downloadStore?.complete({
            destination: resolvedDestination,
            totalBytes: entry.size,
          }).then(() => {
            if (!isBinaryCurrent()) {
              sessionDownloads.delete(requestId);
              return;
            }
            state = {
              ...state,
              transfers: updateTransfer(state.transfers, requestId, (current) => ({
                ...current,
                transferredBytes: entry.size,
                status: 'done',
              })),
            };
            emitStateChange();
            settleTransferWaiter(requestId);
            sessionDownloads.delete(requestId);
          }).catch((completeError) => {
            binarySettled = false;
            finishBinaryFailure(completeError);
          });
        }).catch((error) => {
          if (!binarySettled) {
            finishBinaryFailure(error);
          }
        });
        return requestBase;
      }
      return {
        ...requestBase,
        message: {
          type: 'file-download-request' as const,
          payload: {
            requestId,
            remotePath: downloadPath,
            fileName: entry.name,
            totalBytes: entry.size,
          },
        },
      };
    },

    startPreview(entry: Pick<FileEntry, 'name' | 'size'>, remotePath: string) {
      const requestId = `fpv-${now()}-${randomId()}`;
      activePreviewRequestId = requestId;
      previewChunks = new Map();
      previewChunkByteLengths = new Map();
      previewReceivedBytes = 0;
      previewExpectedChunks = null;
      state = {
        ...state,
        preview: {
          requestId,
          fileName: entry.name,
          loading: true,
          text: null,
          error: null,
        },
      };
      return {
        requestId,
        message: {
          type: 'file-download-request' as const,
          payload: {
            requestId,
            remotePath: remotePath === '/' ? `/${entry.name}` : `${remotePath}/${entry.name}`,
            fileName: entry.name,
            totalBytes: entry.size,
          },
        },
      };
    },

    startUpload(entry: { name: string; size: number }, targetDir: string, chunkCount: number) {
      const requestId = `ful-${now()}-${randomId()}`;
      uploadChunkCounts.set(requestId, chunkCount);
      uploadProgressWaiters.set(requestId, new Set());
      const resumePolicy = createUploadResumePolicy(requestId);
      state = {
        ...state,
        transfers: [
          ...state.transfers,
          {
            id: requestId,
            fileName: entry.name,
            direction: 'upload',
            totalBytes: entry.size,
            transferredBytes: 0,
            status: 'transferring',
          },
        ],
      };
      return {
        requestId,
        startMessage: {
          type: 'file-upload-start' as const,
          payload: {
            requestId,
            targetDir,
            fileName: entry.name,
            fileSize: entry.size,
            chunkCount,
          } satisfies FileUploadStartPayload,
        },
        buildChunkMessage: (chunkIndex: number, dataBase64: string) => ({
          type: 'file-upload-chunk' as const,
          payload: {
            requestId,
            chunkIndex,
            dataBase64,
          } satisfies FileUploadChunkPayload,
        }),
        endMessage: {
          type: 'file-upload-end' as const,
          payload: { requestId } satisfies FileUploadEndPayload,
        },
        resumePolicy,
        waitForProgress: (minTransferredChunks: number, timeoutMs = 15000) => (
          waitForUploadProgress(requestId, minTransferredChunks, timeoutMs)
        ),
        waitForDone: (timeoutMs = 60000) => registerTransferWaiter('upload', requestId, 'upload failed', timeoutMs, 'upload complete timeout'),
      };
    },

    async applyMessage(msg: FileTransferSessionRuntimeMessage) {
      const FILE_TRANSFER_FRAME_DISPATCH_TABLE: readonly FrameDispatchRow<
        FileTransferSessionRuntimeMessage,
        undefined,
        boolean | Promise<boolean>
      >[] = [
      {
        on: 'file-list-response',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-list-response' }>;

          if (activeListRequestId !== msg.payload.requestId) {
            return false;
          }
          activeListRequestId = null;
          state = {
            ...state,
            remotePath: msg.payload.path,
            remoteParentPath: msg.payload.parentPath,
            remoteEntries: msg.payload.entries,
            remoteLoading: false,
            remoteError: null,
          };
          return true;
        },
      },
      {
        on: 'file-list-error',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-list-error' }>;

          if (activeListRequestId !== msg.payload.requestId) {
            return false;
          }
          activeListRequestId = null;
          state = {
            ...state,
            remoteLoading: false,
            remoteError: msg.payload.error,
          };
          return true;
        },
      },
      {
        on: 'file-download-chunk',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-download-chunk' }>;

          if (activePreviewRequestId === msg.payload.requestId) {
            if (
              !Number.isInteger(msg.payload.chunkIndex) ||
              msg.payload.chunkIndex < 0 ||
              !Number.isInteger(msg.payload.totalChunks) ||
              msg.payload.totalChunks < 0 ||
              msg.payload.chunkIndex >= msg.payload.totalChunks
            ) {
              return failPreview(msg.payload.requestId, msg.payload.fileName, `invalid text preview chunk ${msg.payload.chunkIndex}`);
            }
            if (
              previewExpectedChunks !== null &&
              previewExpectedChunks !== msg.payload.totalChunks
            ) {
              return failPreview(msg.payload.requestId, msg.payload.fileName, 'conflicting text preview chunk count');
            }
            previewExpectedChunks = msg.payload.totalChunks;
            let chunkBytes: Uint8Array;
            try {
              chunkBytes = decodeBase64Bytes(msg.payload.dataBase64);
            } catch (error) {
              clearPreviewAssembly();
              state = {
                ...state,
                preview: {
                  requestId: msg.payload.requestId,
                  fileName: msg.payload.fileName,
                  loading: false,
                  text: null,
                  error: `invalid text preview chunk ${msg.payload.chunkIndex}: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                },
              };
              return true;
            }
            const previousChunkBytes = previewChunkByteLengths.get(msg.payload.chunkIndex) ?? 0;
            previewReceivedBytes += chunkBytes.length - previousChunkBytes;
            if (previewReceivedBytes > TEXT_PREVIEW_MAX_BYTES) {
              return failPreview(msg.payload.requestId, msg.payload.fileName, 'text preview exceeds 512 KiB limit');
            }
            previewChunkByteLengths.set(msg.payload.chunkIndex, chunkBytes.length);
            previewChunks.set(msg.payload.chunkIndex, msg.payload.dataBase64);
            return true;
          }
          const chunkDownload = sessionDownloads.get(msg.payload.requestId);
          if (!chunkDownload || chunkDownload.status !== 'receiving') {
            return false;
          }
          if (
            !Number.isInteger(msg.payload.chunkIndex)
            || msg.payload.chunkIndex < 0
            || !Number.isInteger(msg.payload.totalChunks)
            || msg.payload.totalChunks < 1
            || msg.payload.chunkIndex >= msg.payload.totalChunks
          ) {
            return false;
          }
          if (
            chunkDownload.expectedChunks !== null
            && chunkDownload.expectedChunks !== msg.payload.totalChunks
          ) {
            return false;
          }
          chunkDownload.expectedChunks = msg.payload.totalChunks;
          const existingChunk = chunkDownload.chunks.get(msg.payload.chunkIndex);
          if (existingChunk !== undefined) {
            return existingChunk === msg.payload.dataBase64;
          }
          let chunkBytes: Uint8Array;
          try {
            chunkBytes = decodeBase64Bytes(msg.payload.dataBase64);
          } catch {
            return false;
          }
          chunkDownload.chunks.set(msg.payload.chunkIndex, msg.payload.dataBase64);
          chunkDownload.receivedBytes += chunkBytes.length;
          state = {
            ...state,
            transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
              ...current,
              transferredBytes: chunkDownload.receivedBytes,
              status: 'transferring',
            })),
          };
          return true;
        },
      },
      {
        on: 'file-download-complete',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-download-complete' }>;

          if (activePreviewRequestId === msg.payload.requestId) {
            try {
              const orderedChunks = buildOrderedPreviewChunks({
                chunks: previewChunks,
                expectedChunks: previewExpectedChunks,
                expectedBytes: msg.payload.totalBytes,
              });
              state = {
                ...state,
                preview: {
                  requestId: msg.payload.requestId,
                  fileName: msg.payload.fileName,
                  loading: false,
                  text: decodeBase64Text(orderedChunks),
                  error: null,
                },
              };
            } catch (error) {
              state = {
                ...state,
                preview: {
                  requestId: msg.payload.requestId,
                  fileName: msg.payload.fileName,
                  loading: false,
                  text: null,
                  error: error instanceof Error ? error.message : String(error),
                },
              };
            }
            clearPreviewAssembly();
            return true;
          }
          const completeDownload = sessionDownloads.get(msg.payload.requestId);
          if (!completeDownload || completeDownload.status !== 'receiving') {
            return false;
          }
          if (completeDownload.completionStarted) {
            return false;
          }
          completeDownload.completionStarted = true;
          completeDownload.status = 'persisting';
          const requestScopeId = completeDownload.scopeId;
          const requestDestination = completeDownload.destination;
          const expectedChunks = completeDownload.expectedChunks;
          const orderedChunks =
            expectedChunks === 0
              ? []
              : expectedChunks === null
                ? []
                : Array.from({ length: expectedChunks }, (_, index) => completeDownload.chunks.get(index));
          const requestPayload = msg.payload;
          const validationError = validateCompletedSessionDownload({
            expectedChunks,
            orderedChunks,
            trackedTotalBytes: completeDownload.totalBytes,
            trackedReceivedBytes: completeDownload.receivedBytes,
            reportedTotalBytes: requestPayload.totalBytes,
          });
          return (async () => {
          let failure: Error | null = null;
          let completionOwnedCleanup = false;
          try {
            if (validationError) {
              throw new Error(validationError);
            }
            if (!deps?.downloadStore) {
              throw new Error('download persistence capability unavailable');
            }
            if (!requestDestination) {
              throw new Error(`download destination missing for ${requestPayload.requestId}`);
            }
            if (requestDestination.scopeId !== requestScopeId) {
              throw new Error(`download scope changed for ${requestPayload.requestId}`);
            }
            await deps.downloadStore.persist({
              requestId: requestPayload.requestId,
              fileName: requestPayload.fileName,
              totalBytes: requestPayload.totalBytes,
              chunksBase64: orderedChunks as string[],
              destination: requestDestination,
            });
            completionOwnedCleanup = true;
            await deps.downloadStore.complete({
              destination: requestDestination,
              totalBytes: requestPayload.totalBytes,
            });
          } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error));
          }
          if (failure && !completionOwnedCleanup && requestDestination && deps?.downloadStore) {
            try {
              await deps.downloadStore.abort({ destination: requestDestination });
            } catch (cleanupError) {
              failure = new Error(
                `${failure.message}; cleanup failed: ${
                  cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                }`,
              );
            }
          }
          if (failure) {
            completeDownload.status = 'error';
            completeDownload.error = failure.message;
            state = {
              ...state,
              transfers: updateTransfer(state.transfers, requestPayload.requestId, (current) => ({
                ...current,
                status: 'error',
                error: failure?.message,
              })),
            };
            settleTransferWaiter(requestPayload.requestId, failure, 'download');
            clearDownloadAssembly(requestPayload.requestId, completeDownload);
          } else {
            completeDownload.status = 'done';
            state = {
              ...state,
              transfers: updateTransfer(state.transfers, requestPayload.requestId, (current) => ({
                ...current,
                status: 'done',
                transferredBytes: current.totalBytes,
              })),
            };
            settleTransferWaiter(requestPayload.requestId, undefined, 'download');
            clearDownloadAssembly(requestPayload.requestId, completeDownload);
          }
          emitStateChange();
          return true;
          })();
        },
      },
      {
        on: 'file-download-error',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-download-error' }>;

          if (activePreviewRequestId === msg.payload.requestId) {
            return failPreview(msg.payload.requestId, state.preview.fileName, msg.payload.error);
          }
          const failedDownload = sessionDownloads.get(msg.payload.requestId);
          if (!failedDownload || failedDownload.status !== 'receiving') {
            return false;
          }
          const failedDownloadDestination = failedDownload.destination;
          const originalError = new Error(msg.payload.error);
          failedDownload.status = 'error';
          failedDownload.error = originalError.message;
          if (failedDownloadDestination && deps?.downloadStore) {
            return (async () => {
              try {
                await deps.downloadStore!.abort({ destination: failedDownloadDestination });
              } catch (cleanupError) {
                const error = new Error(
                  `${originalError.message}; cleanup failed: ${
                    cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                  }`,
                );
                state = {
                  ...state,
                  transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
                    ...current,
                    status: 'error',
                    error: error.message,
                  })),
                };
                settleTransferWaiter(msg.payload.requestId, error, 'download');
                clearDownloadAssembly(msg.payload.requestId, failedDownload);
                return true;
              }
              settleTransferWaiter(msg.payload.requestId, originalError, 'download');
              state = {
                ...state,
                transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
                  ...current,
                  status: 'error',
                  error: msg.payload.error,
                })),
              };
              clearDownloadAssembly(msg.payload.requestId, failedDownload);
              return true;
            })();
          }
          settleTransferWaiter(msg.payload.requestId, originalError, 'download');
          state = {
            ...state,
            transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
              ...current,
              status: 'error',
              error: msg.payload.error,
            })),
          };
          clearDownloadAssembly(msg.payload.requestId, failedDownload);
          return true;
        },
      },
      {
        on: 'file-upload-progress',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-upload-progress' }>;

          state = {
            ...state,
            transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
              ...current,
              transferredBytes: msg.payload.chunkIndex,
              status: 'transferring',
            })),
          };
          resolveSatisfiedUploadProgressWaiters(msg.payload.requestId);
          return true;
        },
      },
      {
        on: 'file-upload-complete',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-upload-complete' }>;

          settleTransferWaiter(msg.payload.requestId, undefined, 'upload');
          state = {
            ...state,
            transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
              ...current,
              status: 'done',
              transferredBytes: current.totalBytes,
            })),
          };
          clearUploadProgressWaiters(msg.payload.requestId);
          return true;
        },
      },
      {
        on: 'file-upload-error',
        handle: (rawMsg) => {
          const msg = rawMsg as Extract<FileTransferSessionRuntimeMessage, { type: 'file-upload-error' }>;

          settleTransferWaiter(msg.payload.requestId, new Error(msg.payload.error || 'upload failed'), 'upload');
          state = {
            ...state,
            transfers: updateTransfer(state.transfers, msg.payload.requestId, (current) => ({
              ...current,
              status: 'error',
              error: msg.payload.error,
            })),
          };
          clearUploadProgressWaiters(
            msg.payload.requestId,
            new Error(msg.payload.error || 'upload failed'),
          );
          return true;
        },
      },
      ];
      return evaluateFrameDispatchTable(FILE_TRANSFER_FRAME_DISPATCH_TABLE, msg);
    },

    markDownloadWriteError(requestId: string, error: string) {
      state = {
        ...state,
        transfers: updateTransfer(state.transfers, requestId, (current) => ({
          ...current,
          status: 'error',
          error,
        })),
      };
      return state;
    },

    appendTransferError(transfer: TransferProgress) {
      state = {
        ...state,
        transfers: [...state.transfers, transfer],
      };
      return state;
    },

    getUploadResumeChunk(requestId: string): number | null {
      return readUploadResumeChunk(requestId);
    },

    markTransferError(requestId: string, error: string) {
      state = {
        ...state,
        transfers: updateTransfer(state.transfers, requestId, (current) => ({
          ...current,
          status: 'error',
          error,
        })),
      };
      settleTransferWaiter(requestId, new Error(error));
      return state;
    },

    setPreviewText(fileName: string, text: string) {
      clearPreviewAssembly();
      state = {
        ...state,
        preview: {
          requestId: null,
          fileName,
          loading: false,
          text,
          error: null,
        },
      };
      return state;
    },

    setPreviewError(fileName: string, error: string) {
      clearPreviewAssembly();
      state = {
        ...state,
        preview: {
          requestId: null,
          fileName,
          loading: false,
          text: null,
          error,
        },
      };
      return state;
    },

    clearPreview() {
      clearPreviewAssembly();
      state = {
        ...state,
        preview: createDefaultState().preview,
      };
      return state;
    },

    async dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      disposing = true;
      const disposeError = new Error('file transfer session closed');
      for (const [requestId, download] of Array.from(sessionDownloads.entries())) {
        const controller = activeBinaryDownloadControllers.get(requestId);
        if (controller && !controller.signal.aborted) {
          controller.abort();
        }
        activeBinaryDownloadControllers.delete(requestId);
        download.status = 'error';
        download.error = disposeError.message;
        if (download.destination && deps?.downloadStore) {
          try {
            await deps.downloadStore.abort({ destination: download.destination });
          } catch (cleanupError) {
            download.error = `${disposeError.message}; cleanup failed: ${
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            }`;
          }
        }
        settleTransferWaiter(requestId, new Error(download.error));
        clearDownloadAssembly(requestId, download);
      }
      state = {
        ...state,
        transfers: state.transfers.map((item) => (
          item.status === 'transferring'
            ? { ...item, status: 'error' as const, error: disposeError.message }
            : item
        )),
      };
      emitStateChange();
      stateListeners.clear();
      disposing = false;
    },
  };
}

export type FileTransferSessionRuntime = ReturnType<typeof createFileTransferSessionRuntime>;
