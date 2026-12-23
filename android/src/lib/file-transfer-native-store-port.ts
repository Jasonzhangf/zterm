// @policy-table
import { Capacitor } from '@capacitor/core';
import { writeFileTransferChunkBatches } from './file-transfer-throughput-runtime';

export interface FileTransferDownloadDestination {
  requestId: string;
  scopeId: string;
  fileName: string;
  downloadDir: string;
  targetPath: string;
  stagingPath: string;
}

export interface FileTransferDownloadIntent {
  scopeId: string;
  downloadDir: string;
}

export interface FileTransferNativeStorePort {
  mkdir(options: { path: string; recursive?: boolean }): Promise<void>;
  stat(options: {
    path: string;
  }): Promise<{ size: number; modified: number; uri: string; type: 'file' | 'directory' }>;
  writeFile(options: { path: string; data: string }): Promise<void>;
  writeFileChunks(options: {
    path: string;
    chunks: string[];
    append: boolean;
  }): Promise<{ bytesWritten: number }>;
  publishFile(options: {
    sourcePath: string;
    targetPath: string;
    expectedBytes: number;
  }): Promise<{ bytesPublished: number }>;
  deleteFile(options: { path: string }): Promise<void>;
  downloadUrlToFile?(options: {
    url: string;
    token?: string;
    fileName: string;
    destination: 'downloads' | 'cache' | 'media';
    mimeType?: string;
    totalBytes?: number;
    requestId?: string;
    targetPath?: string;
  }): Promise<{ path: string; uri: string; bytes: number; fileName: string }>;
  addListener?(
    eventName: 'fileDownloadProgress',
    listenerFunc: (event: {
      requestId?: string;
      fileName: string;
      receivedBytes: number;
      totalBytes: number;
    }) => void,
  ): Promise<{ remove(): Promise<void> }>;
}

export interface FileTransferDownloadPersistInput {
  requestId: string;
  fileName: string;
  totalBytes: number;
  chunksBase64: string[];
  destination: FileTransferDownloadDestination;
}

export interface FileTransferDownloadStore {
  createDestination(input: {
    requestId: string;
    scopeId: string;
    downloadDir: string;
    fileName: string;
  }): FileTransferDownloadDestination;
  persist(input: FileTransferDownloadPersistInput): Promise<void>;
  complete(input: {
    destination: FileTransferDownloadDestination;
    totalBytes: number;
  }): Promise<void>;
  abort(input: {
    destination: FileTransferDownloadDestination;
  }): Promise<void>;
  downloadFromUrl?(options: {
    requestId?: string;
    url: string;
    token?: string;
    fileName: string;
    destination: FileTransferDownloadDestination;
    totalBytes?: number;
    mimeType?: string;
    signal?: AbortSignal;
    onProgress?: (progress: { receivedBytes: number; expectedBytes: number }) => void;
  }): Promise<{ bytes: number; path?: string; uri?: string }>;
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function joinDownloadPath(parentPath: string, childName: string) {
  return parentPath.replace(/\/+$/, '') + '/' + childName;
}

export function createFileTransferDownloadStore(
  nativeStore: FileTransferNativeStorePort,
): FileTransferDownloadStore {
  const abort = async (input: {
    destination: FileTransferDownloadDestination;
  }) => {
    try {
      await nativeStore.deleteFile({
        path: input.destination.stagingPath,
      });
    } catch (error) {
      ((!/does not exist|not found|enoent/i.test(formatError(error))) ? (() => {
        throw error;
      })() : undefined);
    }
  };

  return {
    createDestination(input) {
      const targetPath = joinDownloadPath(input.downloadDir, input.fileName);
      return {
        requestId: input.requestId,
        scopeId: input.scopeId,
        fileName: input.fileName,
        downloadDir: input.downloadDir,
        targetPath,
        stagingPath: joinDownloadPath(
          input.downloadDir,
          `.zterm-download-${input.requestId}.part`,
        ),
      };
    },

    async persist(input) {
await nativeStore.mkdir({
        path: input.destination.downloadDir,
        recursive: true,
      });
return (input.totalBytes > 0 && input.chunksBase64.length === 0) ? (() => {
        throw new Error('download completed without file chunks');
      })() : (input.chunksBase64.length === 0) ? (async () => {
        await nativeStore.writeFile({
          path: input.destination.stagingPath,
          data: '',
        });
        return;
      })() : (async () => {
await writeFileTransferChunkBatches({
        chunksBase64: input.chunksBase64,
        writeBatch: async (chunksBase64, append) => {
          await nativeStore.writeFileChunks({
            path: input.destination.stagingPath,
            chunks: chunksBase64,
            append,
          });
        },
      });
})();
},

    async complete(input) {
      try {
        const staged = await nativeStore.stat({
          path: input.destination.stagingPath,
        });
        ((staged.size !== input.totalBytes) ? (() => {
          throw new Error(
            `download size mismatch: wrote ${staged.size} bytes, expected ${input.totalBytes}`,
          );
        })() : undefined);
        const published = await nativeStore.publishFile({
          sourcePath: input.destination.stagingPath,
          targetPath: input.destination.targetPath,
          expectedBytes: input.totalBytes,
        });
        ((published.bytesPublished !== input.totalBytes) ? (() => {
          throw new Error(
            `download publish size mismatch: published ${published.bytesPublished} bytes, expected ${input.totalBytes}`,
          );
        })() : undefined);
        const finalStat = await nativeStore.stat({
          path: input.destination.targetPath,
        });
        ((finalStat.size !== input.totalBytes) ? (() => {
          throw new Error(
            `download final size mismatch: wrote ${finalStat.size} bytes, expected ${input.totalBytes}`,
          );
        })() : undefined);
      } catch (error) {
        try {
          await abort(input);
        } catch (cleanupError) {
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}; cleanup failed: ${
              cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
            }`,
          );
        }
        throw error;
      }
    },

    abort,
    ...(Capacitor.isNativePlatform()
      && Capacitor.getPlatform() === 'android'
      && typeof nativeStore.downloadUrlToFile === 'function'
      ? {
          async downloadFromUrl(options: {
            requestId?: string;
            url: string;
            token?: string;
            fileName: string;
            destination: FileTransferDownloadDestination;
            totalBytes?: number;
            mimeType?: string;
            signal?: AbortSignal;
            onProgress?: (progress: { receivedBytes: number; expectedBytes: number }) => void;
          }) {
return (options.signal?.aborted) ? (() => {
              throw new DOMException('Binary download aborted', 'AbortError');
            })() : (async () => {
const progressHandle =
              options.onProgress && typeof nativeStore.addListener === 'function'
                ? await nativeStore.addListener('fileDownloadProgress', (event) => {
return (options.requestId && event.requestId && event.requestId !== options.requestId) ? (() => {
                      return;
                    })() : (!options.requestId && event.fileName !== options.fileName) ? (() => {
                      return;
                    })() : (() => {
const expectedBytes =
                      typeof options.totalBytes === 'number' && options.totalBytes >= 0
                        ? options.totalBytes
                        : Math.max(0, event.totalBytes);
options.onProgress?.({
                      receivedBytes: Math.max(0, event.receivedBytes),
                      expectedBytes,
                    });
})();
})
                : undefined;
try {
              const result = await nativeStore.downloadUrlToFile!({
                requestId: options.requestId,
                url: options.url,
                token: options.token,
                fileName: options.fileName,
                destination: 'downloads',
                targetPath: options.destination.stagingPath,
                mimeType: options.mimeType,
                totalBytes: options.totalBytes,
              });
              for (let __policyOnce5 = (options.signal?.aborted) ? 1 : 0; __policyOnce5-- > 0;) {
                try {
                  await abort({ destination: options.destination });
                } catch {
                  // Preserve abort error as primary outcome.
                }
                throw new DOMException('Binary download aborted', 'AbortError');
              }
              return {
                bytes: result.bytes,
                path: result.path,
                uri: result.uri,
              };
            } finally {
              for (let __policyOnce6 = (progressHandle) ? 1 : 0; __policyOnce6-- > 0;) {
                await progressHandle!.remove().catch(() => undefined);
              }
            }
})();
},
        }
      : {}),
  };
}
