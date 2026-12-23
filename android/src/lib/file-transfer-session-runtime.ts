// @policy-table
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
import {
  FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS,
  FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE,
  FILE_DOWNLOAD_COMPLETION_VALIDATION_TABLE,
  FILE_DOWNLOAD_START_ADMISSION_CHIPS,
  FILE_DOWNLOAD_START_ADMISSION_TABLE,
  FILE_PREVIEW_CHUNK_ADMISSION_CHIPS,
  FILE_PREVIEW_CHUNK_COLD_SLOT,
  TEXT_PREVIEW_MAX_BYTES,
  buildOrderedPreviewChunks,
  decodeBase64Text,
  executePersistCompletedDownload,
  startBinaryFastPathDownloadExecution,
  updateTransferList,
  validateCompletedSessionDownload,
  type DownloadCompletionIntegrityInput,
} from './file-transfer-session-chips';

export {
  FILE_DOWNLOAD_COMPLETION_VALIDATION_TABLE,
  validateCompletedSessionDownload,
  type DownloadCompletionIntegrityInput,
};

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
  }>();

  function receiving(requestId: string) {
    const assembly = sessionDownloads.get(requestId);
    return disposed || assembly?.completionStarted ? undefined : assembly;
  }

  let openDownloadGeneration = 0;
  let disposing = false;
  const activeBinaryDownloadControllers = new Map<string, AbortController>();

  const clearPreviewAssembly = () => {
    activePreviewRequestId = null;
    previewChunks = new Map();
    previewChunkByteLengths = new Map();
    previewReceivedBytes = 0;
    previewExpectedChunks = null;
  };

  const failPreview = (requestId: string | null, fileName: string | null, error: string): true => {
    clearPreviewAssembly();
    state = { ...state, preview: { requestId, fileName, loading: false, text: null, error } };
    return true;
  };

  const findTransfer = (requestId: string) => state.transfers.find((item) => item.id === requestId);

  const registerTransferWaiter = (
    kind: 'download' | 'upload',
    requestId: string,
    defaultFailMsg: string,
    timeoutMs?: number,
    timeoutMsg?: string,
  ) =>
    new Promise<void>((resolve, reject) => {
const transfer = findTransfer(requestId);
return (transfer?.status === 'done') ? (() => {
        resolve();
        return;
      })() : (transfer?.status === 'error') ? (() => {
        reject(new Error(transfer.error || defaultFailMsg));
        return;
      })() : (() => {
const timer =
        timeoutMs !== undefined
          ? setTimeout(() => {
              pendingTransferWaiters.delete(requestId);
              reject(new Error(timeoutMsg || defaultFailMsg));
            }, timeoutMs)
          : undefined;
pendingTransferWaiters.set(requestId, { kind, resolve, reject, timer });
})();
});

  const settleTransferWaiter = (
    requestId: string,
    error?: Error,
    expectedKind?: 'download' | 'upload',
  ) => {
const waiter = pendingTransferWaiters.get(requestId);
return (!waiter) ? (() => { return; })() : (expectedKind && waiter.kind !== expectedKind) ? (() => { return; })() : (() => {
pendingTransferWaiters.delete(requestId);
((waiter.timer !== undefined) ? (() => { clearTimeout(waiter.timer); })() : undefined);
((error) ? (() => { waiter.reject(error); })() : (() => { waiter.resolve(); })());
})();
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

  const clearUploadProgressWaiters = (requestId: string, error?: Error) => {
const pending = uploadProgressWaiters.get(requestId);
return (!pending) ? (() => { return; })() : (() => {
uploadProgressWaiters.delete(requestId);
for (const waiter of pending) {
      clearTimeout(waiter.timer);
      ((error) ? (() => { waiter.reject(error); })() : (() => { waiter.resolve(); })());
    }
})();
};

  const resolveSatisfiedUploadProgressWaiters = (requestId: string) => {
const pending = uploadProgressWaiters.get(requestId);
return (!pending) ? (() => { return; })() : (() => {
const transfer = findTransfer(requestId);
return (!transfer) ? (() => { return; })() : (transfer.status === 'error') ? (() => {
      clearUploadProgressWaiters(requestId, new Error(transfer.error || 'upload failed'));
      return;
    })() : (transfer.status === 'done') ? (() => {
      clearUploadProgressWaiters(requestId);
      return;
    })() : (() => {
for (const waiter of Array.from(pending)) {
      ((transfer.transferredBytes >= waiter.minTransferredChunks) ? (() => {
        pending.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve();
      })() : undefined);
    }
((pending.size === 0) ? (() => {
      uploadProgressWaiters.delete(requestId);
    })() : undefined);
})();
})();
};

  const waitForUploadProgress = (
    requestId: string,
    minTransferredChunks: number,
    timeoutMs: number,
  ) => {
const transfer = findTransfer(requestId);
return (transfer?.status === 'error') ? (() => {
      return Promise.reject(new Error(transfer.error || 'upload failed'));
    })() : (transfer?.status === 'done' || (transfer?.transferredBytes ?? -1) >= minTransferredChunks) ? (() => {
      return Promise.resolve();
    })() : (() => {
return new Promise<void>((resolve, reject) => {
      const waiter: UploadProgressWaiter = {
        minTransferredChunks,
        resolve,
        reject,
        timer: setTimeout(() => {
          const pending = uploadProgressWaiters.get(requestId);
          pending?.delete(waiter);
          ((pending?.size === 0) ? (() => {
            uploadProgressWaiters.delete(requestId);
          })() : undefined);
          reject(new Error(`upload progress timeout at chunk ${minTransferredChunks}`));
        }, timeoutMs),
      };
      const pending = uploadProgressWaiters.get(requestId) ?? new Set<UploadProgressWaiter>();
      pending.add(waiter);
      uploadProgressWaiters.set(requestId, pending);
    });
})();
};

  const readUploadResumeChunk = (requestId: string): number | null => {
const totalChunks = uploadChunkCounts.get(requestId);
return (totalChunks === undefined) ? (() => { return null; })() : (() => {
const transfer = findTransfer(requestId);
return (transfer?.status === 'done') ? (() => { return totalChunks; })() : (!transfer || transfer.status === 'error') ? (() => { return null; })() : (() => {
const acknowledgedChunks = Number.isInteger(transfer.transferredBytes)
      ? transfer.transferredBytes
      : 0;
return Math.min(Math.max(acknowledgedChunks, 0), totalChunks);
})();
})();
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
return (disposed) ? (() => {
        throw new Error('file transfer session runtime is disposed');
      })() : (() => {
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
        ((waiter.kind === 'upload') ? (() => {
          settleTransferWaiter(requestId, new Error('file transfer sheet reopened'));
        })() : undefined);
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
})();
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
const precheck = FILE_DOWNLOAD_START_ADMISSION_CHIPS.run(FILE_DOWNLOAD_START_ADMISSION_TABLE, {
        disposed,
        probeGeneration: probe?.generation,
        openDownloadGeneration,
        intentScopeId: intent.scopeId,
        sessionScopeId,
        hasResolvedDestination: false,
        binaryDownloadEnabled,
        hasFetchBinaryFile: Boolean(deps?.fetchBinaryFile),
      });
return (precheck === 'reject-disposed') ? (() => {
        throw new Error('file transfer session runtime is disposed');
      })() : (() => {
const requestId = `fdl-${now()}-${randomId()}-${++requestSequence}`;
const sessionGenerationAtStart = sessionGeneration;
return (precheck === 'reject-generation-changed') ? (() => {
        throw new Error('download generation changed');
      })() : (precheck === 'reject-scope-changed') ? (() => {
        throw new Error('download scope changed');
      })() : (() => {
const downloadPath = remotePath === '/' ? `/${entry.name}` : `${remotePath}/${entry.name}`;
const resolvedDestination = deps?.downloadStore?.createDestination({
        requestId,
        scopeId: intent.scopeId,
        downloadDir: intent.downloadDir,
        fileName: entry.name,
      });
const route = FILE_DOWNLOAD_START_ADMISSION_CHIPS.run(FILE_DOWNLOAD_START_ADMISSION_TABLE, {
        disposed,
        probeGeneration: probe?.generation,
        openDownloadGeneration,
        intentScopeId: intent.scopeId,
        sessionScopeId,
        hasResolvedDestination: Boolean(resolvedDestination),
        binaryDownloadEnabled,
        hasFetchBinaryFile: Boolean(deps?.fetchBinaryFile),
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
        isCurrentSession: () =>
          sessionGeneration === sessionGenerationAtStart && sessionScopeId === intent.scopeId,
      };
return (route === 'start-binary-fast-path' && resolvedDestination && deps?.fetchBinaryFile) ? (() => {
        startBinaryFastPathDownloadExecution({
          requestId,
          downloadPath,
          fileName: entry.name,
          totalBytes: entry.size,
          resolvedDestination,
          activeBinaryDownloadControllers,
          isDisposing: () => disposing,
          isBinaryCurrent: () =>
            !disposed
            && sessionGeneration === sessionGenerationAtStart
            && sessionScopeId === intent.scopeId,
          downloadStore: deps.downloadStore,
          fetchBinaryFile: deps.fetchBinaryFile,
          onProgressBytes: (receivedBytes) => {
            state = {
              ...state,
              transfers: updateTransferList(state.transfers, requestId, (current) => ({
                ...current,
                transferredBytes: receivedBytes,
              })),
            };
            emitStateChange();
          },
          onCompleted: () => {
            state = {
              ...state,
              transfers: updateTransferList(state.transfers, requestId, (current) => ({
                ...current,
                transferredBytes: entry.size,
                status: 'done',
              })),
            };
            emitStateChange();
            settleTransferWaiter(requestId);
          },
          onFailed: (effectiveMessage, isCurrent) => {
            ((isCurrent) ? (() => {
              state = {
                ...state,
                transfers: updateTransferList(state.transfers, requestId, (current) => ({
                  ...current,
                  status: 'error',
                  error: effectiveMessage,
                })),
              };
              emitStateChange();
              settleTransferWaiter(requestId, new Error(effectiveMessage));
            })() : undefined);
          },
          deleteDownloadSession: () => {
            sessionDownloads.delete(requestId);
          },
        });
        return requestBase;
      })() : (() => {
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
})();
})();
})();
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
        waitForProgress: (minTransferredChunks: number, timeoutMs = 15000) =>
          waitForUploadProgress(requestId, minTransferredChunks, timeoutMs),
        waitForDone: (timeoutMs = 60000) =>
          registerTransferWaiter(
            'upload',
            requestId,
            'upload failed',
            timeoutMs,
            'upload complete timeout',
          ),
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
const listMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-list-response' }
            >;
return (activeListRequestId !== listMsg.payload.requestId) ? (() => {
              return false;
            })() : (() => {
activeListRequestId = null;
state = {
              ...state,
              remotePath: listMsg.payload.path,
              remoteParentPath: listMsg.payload.parentPath,
              remoteEntries: listMsg.payload.entries,
              remoteLoading: false,
              remoteError: null,
            };
return true;
})();
},
        },
        {
          on: 'file-list-error',
          handle: (rawMsg) => {
const errMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-list-error' }
            >;
return (activeListRequestId !== errMsg.payload.requestId) ? (() => {
              return false;
            })() : (() => {
activeListRequestId = null;
state = {
              ...state,
              remoteLoading: false,
              remoteError: errMsg.payload.error,
            };
return true;
})();
},
        },
        {
          on: 'file-download-chunk',
          handle: (rawMsg) => {
const chunkMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-download-chunk' }
            >;
return (activePreviewRequestId === chunkMsg.payload.requestId) ? (() => {
const previewDecision = FILE_PREVIEW_CHUNK_ADMISSION_CHIPS.run(FILE_PREVIEW_CHUNK_COLD_SLOT, {
                chunkIndex: chunkMsg.payload.chunkIndex,
                totalChunks: chunkMsg.payload.totalChunks,
                dataBase64: chunkMsg.payload.dataBase64,
                expectedChunks: previewExpectedChunks,
                previousChunkBytes:
                  previewChunkByteLengths.get(chunkMsg.payload.chunkIndex) ?? 0,
                currentReceivedBytes: previewReceivedBytes,
                maxPreviewBytes: TEXT_PREVIEW_MAX_BYTES,
              });
return (previewDecision.action !== 'accept-preview-chunk') ? (() => {
                return failPreview(
                  chunkMsg.payload.requestId,
                  chunkMsg.payload.fileName,
                  previewDecision.errorMessage || 'invalid text preview chunk',
                );
              })() : (() => {
previewExpectedChunks = chunkMsg.payload.totalChunks;
previewReceivedBytes = previewDecision.nextReceivedBytes;
previewChunkByteLengths.set(
                chunkMsg.payload.chunkIndex,
                previewDecision.chunkByteLength,
              );
previewChunks.set(chunkMsg.payload.chunkIndex, chunkMsg.payload.dataBase64);
return true;
})();
})() : (() => {
const chunkDownload = receiving(chunkMsg.payload.requestId);
const downloadDecision = FILE_DOWNLOAD_CHUNK_ADMISSION_CHIPS.run(FILE_DOWNLOAD_CHUNK_ADMISSION_TABLE, {
              hasActiveAssembly: Boolean(chunkDownload),
              chunkIndex: chunkMsg.payload.chunkIndex,
              totalChunks: chunkMsg.payload.totalChunks,
              dataBase64: chunkMsg.payload.dataBase64,
              expectedChunks: chunkDownload?.expectedChunks ?? null,
              existingChunkData: chunkDownload?.chunks.get(chunkMsg.payload.chunkIndex),
            });
return (downloadDecision.action === 'dedup-identical') ? (() => {
              return true;
            })() : (downloadDecision.action !== 'accept-download-chunk' || !chunkDownload) ? (() => {
              return false;
            })() : (() => {
chunkDownload.expectedChunks = chunkMsg.payload.totalChunks;
chunkDownload.chunks.set(chunkMsg.payload.chunkIndex, chunkMsg.payload.dataBase64);
chunkDownload.receivedBytes += downloadDecision.chunkByteLength;
state = {
              ...state,
              transfers: updateTransferList(
                state.transfers,
                chunkMsg.payload.requestId,
                (current) => ({
                  ...current,
                  transferredBytes: chunkDownload.receivedBytes,
                  status: 'transferring',
                }),
              ),
            };
return true;
})();
})();
},
        },
        {
          on: 'file-download-complete',
          handle: (rawMsg) => {
const doneMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-download-complete' }
            >;
return (activePreviewRequestId === doneMsg.payload.requestId) ? (() => {
              try {
                const orderedChunks = buildOrderedPreviewChunks({
                  chunks: previewChunks,
                  expectedChunks: previewExpectedChunks,
                  expectedBytes: doneMsg.payload.totalBytes,
                });
                state = {
                  ...state,
                  preview: {
                    requestId: doneMsg.payload.requestId,
                    fileName: doneMsg.payload.fileName,
                    loading: false,
                    text: decodeBase64Text(orderedChunks),
                    error: null,
                  },
                };
              } catch (error) {
                state = {
                  ...state,
                  preview: {
                    requestId: doneMsg.payload.requestId,
                    fileName: doneMsg.payload.fileName,
                    loading: false,
                    text: null,
                    error: error instanceof Error ? error.message : String(error),
                  },
                };
              }
              clearPreviewAssembly();
              return true;
            })() : (() => {
const completeDownload = receiving(doneMsg.payload.requestId);
return (!completeDownload) ? (() => {
              return false;
            })() : (() => {
completeDownload.completionStarted = true;
const expectedChunks = completeDownload.expectedChunks;
const orderedChunks =
              expectedChunks === 0 || expectedChunks === null
                ? []
                : Array.from({ length: expectedChunks }, (_, index) =>
                    completeDownload.chunks.get(index),
                  );
const requestPayload = doneMsg.payload;
const validationError = validateCompletedSessionDownload({
              expectedChunks,
              orderedChunks,
              trackedTotalBytes: completeDownload.totalBytes,
              trackedReceivedBytes: completeDownload.receivedBytes,
              reportedTotalBytes: requestPayload.totalBytes,
            });
return executePersistCompletedDownload({
              requestId: requestPayload.requestId,
              fileName: requestPayload.fileName,
              reportedTotalBytes: requestPayload.totalBytes,
              requestScopeId: completeDownload.scopeId,
              requestDestination: completeDownload.destination,
              orderedChunks,
              validationError,
              downloadStore: deps?.downloadStore,
              isDisposed: () => disposed,
              onSuccess: () => {
                state = {
                  ...state,
                  transfers: updateTransferList(
                    state.transfers,
                    requestPayload.requestId,
                    (current) => ({
                      ...current,
                      status: 'done',
                      transferredBytes: current.totalBytes,
                    }),
                  ),
                };
                settleTransferWaiter(requestPayload.requestId, undefined, 'download');
                clearDownloadAssembly(requestPayload.requestId, completeDownload);
                emitStateChange();
              },
              onFailure: (failure) => {
                state = {
                  ...state,
                  transfers: updateTransferList(
                    state.transfers,
                    requestPayload.requestId,
                    (current) => ({
                      ...current,
                      status: 'error',
                      error: failure.message,
                    }),
                  ),
                };
                settleTransferWaiter(requestPayload.requestId, failure, 'download');
                clearDownloadAssembly(requestPayload.requestId, completeDownload);
                emitStateChange();
              },
            });
})();
})();
},
        },
        {
          on: 'file-download-error',
          handle: (rawMsg) => {
const errMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-download-error' }
            >;
return (activePreviewRequestId === errMsg.payload.requestId) ? (() => {
              return failPreview(
                errMsg.payload.requestId,
                state.preview.fileName,
                errMsg.payload.error,
              );
            })() : (() => {
const failedDownload = receiving(errMsg.payload.requestId);
return (!failedDownload) ? (() => {
              return false;
            })() : (() => {
const failedDownloadDestination = failedDownload.destination;
const originalError = new Error(errMsg.payload.error);
failedDownload.completionStarted = true;
return (failedDownloadDestination && deps?.downloadStore) ? (() => {
              return (async () => {
                let effectiveError = originalError;
                try {
                  await deps.downloadStore!.abort({ destination: failedDownloadDestination });
                } catch (cleanupError) {
                  effectiveError = new Error(
                    `${originalError.message}; cleanup failed: ${
                      cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
                    }`,
                  );
                }
                state = {
                  ...state,
                  transfers: updateTransferList(
                    state.transfers,
                    errMsg.payload.requestId,
                    (current) => ({
                      ...current,
                      status: 'error',
                      error: effectiveError.message,
                    }),
                  ),
                };
                settleTransferWaiter(errMsg.payload.requestId, effectiveError, 'download');
                clearDownloadAssembly(errMsg.payload.requestId, failedDownload);
                return true;
              })();
            })() : (() => {
settleTransferWaiter(errMsg.payload.requestId, originalError, 'download');
state = {
              ...state,
              transfers: updateTransferList(
                state.transfers,
                errMsg.payload.requestId,
                (current) => ({
                  ...current,
                  status: 'error',
                  error: errMsg.payload.error,
                }),
              ),
            };
clearDownloadAssembly(errMsg.payload.requestId, failedDownload);
return true;
})();
})();
})();
},
        },
        {
          on: 'file-upload-progress',
          handle: (rawMsg) => {
            const progMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-upload-progress' }
            >;
            state = {
              ...state,
              transfers: updateTransferList(
                state.transfers,
                progMsg.payload.requestId,
                (current) => ({
                  ...current,
                  transferredBytes: progMsg.payload.chunkIndex,
                  status: 'transferring',
                }),
              ),
            };
            resolveSatisfiedUploadProgressWaiters(progMsg.payload.requestId);
            return true;
          },
        },
        {
          on: 'file-upload-complete',
          handle: (rawMsg) => {
            const doneMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-upload-complete' }
            >;
            settleTransferWaiter(doneMsg.payload.requestId, undefined, 'upload');
            state = {
              ...state,
              transfers: updateTransferList(
                state.transfers,
                doneMsg.payload.requestId,
                (current) => ({
                  ...current,
                  status: 'done',
                  transferredBytes: current.totalBytes,
                }),
              ),
            };
            clearUploadProgressWaiters(doneMsg.payload.requestId);
            return true;
          },
        },
        {
          on: 'file-upload-error',
          handle: (rawMsg) => {
            const errMsg = rawMsg as Extract<
              FileTransferSessionRuntimeMessage,
              { type: 'file-upload-error' }
            >;
            const failure = new Error(errMsg.payload.error || 'upload failed');
            settleTransferWaiter(errMsg.payload.requestId, failure, 'upload');
            state = {
              ...state,
              transfers: updateTransferList(
                state.transfers,
                errMsg.payload.requestId,
                (current) => ({
                  ...current,
                  status: 'error',
                  error: errMsg.payload.error,
                }),
              ),
            };
            clearUploadProgressWaiters(errMsg.payload.requestId, failure);
            return true;
          },
        },
      ];
      return evaluateFrameDispatchTable(FILE_TRANSFER_FRAME_DISPATCH_TABLE, msg);
    },

    markDownloadWriteError(requestId: string, error: string) {
      state = {
        ...state,
        transfers: updateTransferList(state.transfers, requestId, (current) => ({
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
        transfers: updateTransferList(state.transfers, requestId, (current) => ({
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
return (disposed) ? (() => {
        return;
      })() : (async () => {
disposed = true;
disposing = true;
const disposeError = new Error('file transfer session closed');
for (const [requestId, download] of Array.from(sessionDownloads.entries())) {
        const controller = activeBinaryDownloadControllers.get(requestId);
        ((controller && !controller.signal.aborted) ? (() => {
          controller.abort();
        })() : undefined);
        activeBinaryDownloadControllers.delete(requestId);
        let failure = disposeError;
        for (let __policyOnce10 = (download.destination && deps?.downloadStore) ? 1 : 0; __policyOnce10-- > 0;) {
          try {
            await deps!.downloadStore!.abort({ destination: download.destination! });
          } catch (cleanupError) {
            failure = new Error(
              `${disposeError.message}; cleanup failed: ${
                cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
              }`,
            );
          }
        }
        settleTransferWaiter(requestId, failure);
        clearDownloadAssembly(requestId, download);
      }
state = {
        ...state,
        transfers: state.transfers.map((item) =>
          item.status === 'transferring'
            ? { ...item, status: 'error' as const, error: disposeError.message }
            : item,
        ),
      };
emitStateChange();
stateListeners.clear();
disposing = false;
})();
},
  };
}

export type FileTransferSessionRuntime = ReturnType<typeof createFileTransferSessionRuntime>;
