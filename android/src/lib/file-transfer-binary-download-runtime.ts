// @policy-table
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
return (input.resolvedPath !== 'lan' && input.resolvedPath !== 'tailscale') ? (() => {
      return { bytes: 0 };
    })() : (!input.host || !input.port) ? (() => {
      throw new Error('binary download requires daemon host and port');
    })() : (!input.store) ? (() => {
      throw new Error('binary download requires a download store');
    })() : (async () => {
const store = input.store!;
const expectedBytes = Number(options.totalBytes);
return (!Number.isInteger(expectedBytes) || expectedBytes < 0) ? (() => {
      throw new Error('binary download totalBytes must be a non-negative integer');
    })() : (async () => {
const url = new URL('/api/v1/files/download', `http://${input.host}:${input.port}`);
url.searchParams.set('path', options.remotePath);
((input.token) ? (() => {
      url.searchParams.set('token', input.token);
    })() : undefined);
return (options.signal?.aborted) ? (() => {
      throw new DOMException('Binary download aborted', 'AbortError');
    })() : (typeof store.downloadFromUrl === 'function') ? (async () => {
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
return (options.signal?.aborted) ? (() => {
        throw new DOMException('Binary download aborted', 'AbortError');
      })() : (nativeResult.bytes !== expectedBytes) ? (() => {
        throw new Error(
          `binary download size mismatch: received ${nativeResult.bytes}, expected ${expectedBytes}`,
        );
      })() : (async () => {
return { bytes: nativeResult.bytes };
})();
})() : (async () => {
const effectiveFetch: typeof fetch | undefined = input.fetch ?? (globalThis.fetch as typeof fetch | undefined);
return (typeof effectiveFetch !== 'function') ? (() => {
      throw new Error('fetch is unavailable');
    })() : (async () => {
const MAX_RESUME_RETRIES = 6;
let receivedBytes = 0;
const chunksBase64: string[] = [];
let attempt = 0;
__policyT1: while (true) {
      ((options.signal?.aborted) ? (() => {
        throw new DOMException('Binary download aborted', 'AbortError');
      })() : undefined);
      const reqHeaders: Record<string, string> = {};
      ((input.token) ? (() => {
        reqHeaders.authorization = `Bearer ${input.token}`;
      })() : undefined);
      ((receivedBytes > 0) ? (() => {
        reqHeaders.range = `bytes=${receivedBytes}-`;
      })() : undefined);

      let response: Response;
      try {
        response = await effectiveFetch(url, {
          headers: Object.keys(reqHeaders).length > 0 ? reqHeaders : undefined,
          signal: options.signal,
        });
      } catch (err) {
        ((options.signal?.aborted || attempt >= MAX_RESUME_RETRIES) ? (() => {
          throw err;
        })() : undefined);
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, Math.min(250 * attempt, 1500)));
        continue __policyT1;
      }

      ((options.signal?.aborted) ? (() => {
        throw new DOMException('Binary download aborted', 'AbortError');
      })() : undefined);
      ((!response.ok) ? (() => {
        throw new Error(`HTTP ${response.status}`);
      })() : undefined);

      // If server returned 200 OK instead of 206 Partial Content on a resumed request, reset buffer.
      ((receivedBytes > 0 && response.status === 200) ? (() => {
        receivedBytes = 0;
        chunksBase64.length = 0;
      })() : undefined);
      const supportsRangeResume =
        response.status === 206
        || (response.headers?.get?.('accept-ranges') || '').toLowerCase().includes('bytes');

      const reader = response.body?.getReader?.();
      for (let __policyOnce1 = (reader) ? 1 : 0; __policyOnce1-- > 0;) {
        const liveReader = reader!;
        let streamFailed = false;
        try {
          __policyT2: while (true) {
            ((options.signal?.aborted) ? (() => {
              throw new DOMException('Binary download aborted', 'AbortError');
            })() : undefined);
            const { done, value } = await liveReader.read();
            for (let __policyOnce10 = (done) ? 1 : 0; __policyOnce10-- > 0;) { break __policyT2; }
            const chunkValue = value!;
            ((chunkValue.byteLength > 0) ? (() => {
              chunksBase64.push(bytesToBase64(chunkValue));
              receivedBytes += chunkValue.byteLength;
              options.onProgress?.({ receivedBytes, expectedBytes });
              ((receivedBytes > expectedBytes) ? (() => {
                throw new Error(`binary download exceeded expected size: received ${receivedBytes}, expected ${expectedBytes}`);
              })() : undefined);
            })() : undefined);
          }
        } catch (err) {
          ((options.signal?.aborted || !supportsRangeResume || attempt >= MAX_RESUME_RETRIES) ? (() => {
            throw err;
          })() : undefined);
          streamFailed = true;
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.min(250 * attempt, 1500)));
        } finally {
          liveReader.releaseLock();
        }
        for (let __policyOnce13 = (streamFailed) ? 1 : 0; __policyOnce13-- > 0;) {
          continue __policyT1;
        }
        for (let __policyOnce14 = (receivedBytes < expectedBytes && supportsRangeResume && attempt < MAX_RESUME_RETRIES) ? 1 : 0; __policyOnce14-- > 0;) {
          attempt += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.min(250 * attempt, 1500)));
          continue __policyT1;
        }
        ((receivedBytes !== expectedBytes) ? (() => {
          throw new Error(`binary download size mismatch: received ${receivedBytes}, expected ${expectedBytes}`);
        })() : undefined);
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
      ((buf.byteLength > 0) ? (() => {
        chunksBase64.push(bytesToBase64(buf));
        receivedBytes += buf.byteLength;
        options.onProgress?.({ receivedBytes, expectedBytes });
      })() : undefined);
      ((receivedBytes > expectedBytes) ? (() => {
        throw new Error(`binary download exceeded expected size: received ${receivedBytes}, expected ${expectedBytes}`);
      })() : undefined);
      ((receivedBytes !== expectedBytes) ? (() => {
        throw new Error(`binary download size mismatch: received ${receivedBytes}, expected ${expectedBytes}`);
      })() : undefined);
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
