// @policy-pep
import type { FileTransferDownloadDestination, FileTransferDownloadStore } from './file-transfer-native-store-port';

export interface FileTransferBinaryDownloadOptions {
  requestId: string;
  remotePath: string;
  fileName: string;
  totalBytes: number;
  destination: FileTransferDownloadDestination;
  signal?: AbortSignal;
  onProgress?: (progress: {
    receivedBytes: number;
    expectedBytes: number;
  }) => void;
}

export interface FileTransferBinaryDownloadResult {
  bytes: number;
}

export function createFileTransferBinaryDownload(input: {
  resolvedPath?: string;
  host?: string;
  port?: number;
  token?: string;
  store?: FileTransferDownloadStore;
  fetch?: typeof fetch;
}) {
  function bytesToBase64(value: Uint8Array): string {
    let binary = '';
    const step = 0x4000;
    for (let i = 0; i < value.byteLength; i += step) {
      binary += String.fromCharCode(...value.subarray(i, Math.min(i + step, value.byteLength)));
    }
    return btoa(binary);
  }

  return async function runBinaryFileDownload(options: FileTransferBinaryDownloadOptions): Promise<FileTransferBinaryDownloadResult> {
if ((input.resolvedPath !== 'lan' && input.resolvedPath !== 'tailscale')) return { bytes: 0 };
if ((!input.host || !input.port)) throw new Error('binary download requires daemon host and port');
if ((!input.store)) throw new Error('binary download requires a download store');
return (async () => {
const store = input.store!;
const expectedBytes = Number(options.totalBytes);
if ((!Number.isInteger(expectedBytes) || expectedBytes < 0)) throw new Error('binary download totalBytes must be a non-negative integer');
return (async () => {
const url = new URL('/api/v1/files/download', `http://${input.host}:${input.port}`);
url.searchParams.set('path', options.remotePath);
if ((input.token)) {
  url.searchParams.set('token', input.token);
}
if ((options.signal?.aborted)) throw new DOMException('Binary download aborted', 'AbortError');
if ((typeof store.downloadFromUrl === 'function')) return (async () => {
const nativeResult = await store.downloadFromUrl!({
        requestId: options.requestId,
        url: url.toString(),
        token: input.token,
        fileName: options.fileName,
        destination: options.destination,
        totalBytes: expectedBytes,
        signal: options.signal,
        onProgress: options.onProgress,
      });
if ((options.signal?.aborted)) throw new DOMException('Binary download aborted', 'AbortError');
if ((nativeResult.bytes !== expectedBytes)) {
  throw new Error(
    `binary download size mismatch: received ${nativeResult.bytes}, expected ${expectedBytes}`,
  );
}
return (async () => {
return { bytes: nativeResult.bytes };
})();
})();
return (async () => {
const effectiveFetch: typeof fetch | undefined = input.fetch ?? (globalThis.fetch as typeof fetch | undefined);
if ((typeof effectiveFetch !== 'function')) throw new Error('fetch is unavailable');
return (async () => {
const MAX_RESUME_RETRIES = 6;
let receivedBytes = 0;
const chunksBase64: string[] = [];
let attempt = 0;
flowLabel1: while (true) {
            if ((options.signal?.aborted)) {
      throw new DOMException('Binary download aborted', 'AbortError');
      }
      const reqHeaders: Record<string, string> = {};
            if ((input.token)) {
      reqHeaders.authorization = `Bearer ${input.token}`;
      }
            if ((receivedBytes > 0)) {
      reqHeaders.range = `bytes=${receivedBytes}-`;
      }

      let response: Response;
      try {
        response = await effectiveFetch(url, {
          headers: Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
          signal: options.signal,
        });
      } catch (err) {
                if ((options.signal?.aborted || attempt >= MAX_RESUME_RETRIES)) {
        throw err;
        }
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, Math.min(250 * attempt, 1500)));
        continue flowLabel1;
      }

            if ((options.signal?.aborted)) {
      throw new DOMException('Binary download aborted', 'AbortError');
      }
            if ((!response.ok)) {
      throw new Error(`HTTP ${response.status}`);
      }

      // If server returned 200 OK instead of 206 Partial Content on a resumed request, reset buffer.
            if ((receivedBytes > 0 && response.status === 200)) {
      receivedBytes = 0;
      chunksBase64.length = 0;
      }
      const supportsRangeResume =
        response.status === 206
        || (response.headers?.get?.('accept-ranges') || '').toLowerCase().includes('bytes');

      const reader = response.body?.getReader?.();
            if ((reader)) {
        const liveReader = reader!;
        let streamFailed = false;
        try {
          flowLabel2: while (true) {
                        if ((options.signal?.aborted)) {
            throw new DOMException('Binary download aborted', 'AbortError');
            }
            const { done, value } = await liveReader.read();
                        if ((done)) {
              break flowLabel2; 
            }
            const chunkValue = value!;
                        if ((chunkValue.byteLength > 0)) {
            chunksBase64.push(bytesToBase64(chunkValue));
            receivedBytes += chunkValue.byteLength;
            options.onProgress?.({ receivedBytes, expectedBytes });
                        if ((receivedBytes > expectedBytes)) {
            throw new Error(`binary download exceeded expected size: received ${receivedBytes}, expected ${expectedBytes}`);
            }
            }
          }
        } catch (err) {
                    if ((options.signal?.aborted || !supportsRangeResume || attempt >= MAX_RESUME_RETRIES)) {
          throw err;
          }
          streamFailed = true;
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.min(250 * attempt, 1500)));
        } finally {
          liveReader.releaseLock();
        }
                if ((streamFailed)) {
          continue flowLabel1;
        }
                if ((receivedBytes < expectedBytes && supportsRangeResume && attempt < MAX_RESUME_RETRIES)) {
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.min(250 * attempt, 1500)));
          continue flowLabel1;
        }
                if ((receivedBytes !== expectedBytes)) {
        throw new Error(`binary download size mismatch: received ${receivedBytes}, expected ${expectedBytes}`);
        }
        await store.persist({
          requestId: options.requestId,
          fileName: options.fileName,
          totalBytes: expectedBytes,
          chunksBase64,
          destination: options.destination,
        });
        return { bytes: receivedBytes };
      }

      const buf = new Uint8Array(await response.arrayBuffer());
            if ((buf.byteLength > 0)) {
      chunksBase64.push(bytesToBase64(buf));
      receivedBytes += buf.byteLength;
      options.onProgress?.({ receivedBytes, expectedBytes });
      }
            if ((receivedBytes > expectedBytes)) {
      throw new Error(`binary download exceeded expected size: received ${receivedBytes}, expected ${expectedBytes}`);
      }
            if ((receivedBytes !== expectedBytes)) {
      throw new Error(`binary download size mismatch: received ${receivedBytes}, expected ${expectedBytes}`);
      }
      await store.persist({
        requestId: options.requestId,
        fileName: options.fileName,
        totalBytes: expectedBytes,
        chunksBase64,
        destination: options.destination,
      });
      return { bytes: receivedBytes };
    }
})();
})();
})();
})();
};
}
