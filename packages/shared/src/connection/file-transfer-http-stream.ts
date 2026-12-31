// Raw binary HTTP streaming helpers for file transfer.
// These bypass the base64 JSON wire path for direct daemon connections while
// keeping the existing WebSocket chunk protocol as the fallback transport.

import { applyBearerAuthHeader } from './auth-headers';
import {
  computeHttpTransferRetryDelayMs,
  decideHttpDownloadCompletion,
  decideHttpDownloadResponse,
  decideHttpDownloadStreamError,
  decideHttpOriginFormat,
  decideHttpUploadError,
  decideHttpUploadResponse,
} from './file-transfer-http-stream-policy';

export const FILE_TRANSFER_HTTP_CHUNK_BYTES = 512 * 1024;
export const FILE_TRANSFER_HTTP_MAX_RETRIES = 6;

export interface FileTransferHttpProgress {
  transferredBytes: number;
  totalBytes: number;
}

function applyOptionalSearchParams(
  url: URL,
  entries: ReadonlyArray<readonly [string, string | undefined]>,
): void {
  entries
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
    .forEach(([key, value]) => url.searchParams.set(key, value));
}

export function formatDirectDaemonHttpOrigin(
  host: string | undefined,
  port: number | undefined,
): string | undefined {
  const rawHost = host?.trim() || '';
  const action = decideHttpOriginFormat({
    hasHost: Boolean(rawHost),
    validPort: Number.isFinite(port) && (port ?? 0) > 0,
    isHttpScheme: /^https?:\/\//i.test(rawHost),
    needsBrackets: rawHost.includes(':') && !rawHost.startsWith('['),
  });
  switch (action) {
    case 'invalid':
      return undefined;
    case 'strip-slash':
      return rawHost.replace(/\/+$/, '');
    case 'bracket-ipv6':
      return `http://[${rawHost}]:${Math.floor(port!)}`;
    case 'plain-host':
      return `http://${rawHost}:${Math.floor(port!)}`;
  }
}

export function buildFileTransferHttpDownloadUrl(input: {
  baseUrl: string;
  remotePath: string;
  token?: string;
}): string {
  const url = new URL('/api/v1/files/download', input.baseUrl);
  url.searchParams.set('path', input.remotePath);
  applyOptionalSearchParams(url, [['token', input.token]]);
  return url.toString();
}

export function buildFileTransferHttpUploadUrl(input: {
  baseUrl: string;
  requestId: string;
  fileName: string;
  mimeType?: string;
  targetDir?: string;
  totalBytes: number;
  offset: number;
  final: boolean;
  revealInFileManager?: boolean;
  token?: string;
}): string {
  const url = new URL('/api/v1/remote-transfer', input.baseUrl);
  url.searchParams.set('mode', 'upload-file');
  url.searchParams.set('name', input.fileName);
  url.searchParams.set('mimeType', input.mimeType || 'application/octet-stream');
  url.searchParams.set('uploadId', input.requestId);
  url.searchParams.set('totalBytes', String(input.totalBytes));
  url.searchParams.set('offset', String(input.offset));
  url.searchParams.set('final', input.final ? '1' : '0');
  applyOptionalSearchParams(url, [
    ['targetDir', input.targetDir],
    ['revealInFileManager', input.revealInFileManager ? '1' : undefined],
    ['token', input.token],
  ]);
  return url.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeChunkBytes(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return new Uint8Array(value);
}

async function queryUploadedBytes(input: {
  baseUrl: string;
  token?: string;
  requestId: string;
  fetchImpl: typeof fetch;
}): Promise<number | null> {
  try {
    const url = new URL('/api/v1/remote-transfer/status', input.baseUrl);
    url.searchParams.set('uploadId', input.requestId);
    if (input.token) {
      url.searchParams.set('token', input.token);
    }
    const response = await input.fetchImpl(url.toString(), { method: 'GET' });
    if (!response.ok) {
      return null;
    }
    const body = await response.json() as { receivedBytes?: unknown };
    return typeof body.receivedBytes === 'number'
      && Number.isFinite(body.receivedBytes)
      && body.receivedBytes >= 0
      ? body.receivedBytes
      : null;
  } catch {
    return null;
  }
}

export interface FileTransferHttpUploadOptions {
  baseUrl: string;
  token?: string;
  requestId: string;
  fileName: string;
  targetDir?: string;
  mimeType?: string;
  totalBytes: number;
  readChunk: (offset: number, length: number) => Promise<ArrayBuffer | ArrayBufferView> | ArrayBuffer | ArrayBufferView;
  onProgress?: (progress: FileTransferHttpProgress) => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  chunkBytes?: number;
  maxRetries?: number;
  startOffset?: number;
}

export async function streamFileUploadOverHttp(
  options: FileTransferHttpUploadOptions,
): Promise<{ bytes: number }> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is unavailable');
  }
  const totalBytes = Number(options.totalBytes);
  if (!Number.isInteger(totalBytes) || totalBytes < 0) {
    throw new Error('file upload totalBytes must be a non-negative integer');
  }
  const chunkBytes = Math.max(1, Math.floor(options.chunkBytes ?? FILE_TRANSFER_HTTP_CHUNK_BYTES));
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? FILE_TRANSFER_HTTP_MAX_RETRIES));
  let offset = Math.max(0, Math.min(totalBytes, Math.floor(options.startOffset ?? 0)));
  let attempt = 0;
  let finalized = false;

  while (!finalized) {
    if (options.signal?.aborted) {
      throw new DOMException('File upload aborted', 'AbortError');
    }
    const end = Math.min(totalBytes, offset + chunkBytes);
    const isFinal = end >= totalBytes;
    const length = end - offset;
    const chunk = length > 0
      ? normalizeChunkBytes(await options.readChunk(offset, length))
      : new Uint8Array(0);
    if (chunk.byteLength !== length) {
      throw new Error(`upload chunk size mismatch at offset ${offset}: read ${chunk.byteLength}, expected ${length}`);
    }
    const url = buildFileTransferHttpUploadUrl({
      baseUrl: options.baseUrl,
      requestId: options.requestId,
      fileName: options.fileName,
      mimeType: options.mimeType,
      targetDir: options.targetDir,
      totalBytes,
      offset,
      final: isFinal,
      token: options.token,
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
    };
    applyBearerAuthHeader(headers, 'daemon_auth', options.token);

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: length > 0 ? chunk as unknown as BodyInit : undefined,
        signal: options.signal,
      });
      const receipt = response.ok
        ? await response.json() as {
            ok?: boolean;
            complete?: boolean;
            uploadId?: string;
            bytes?: number;
          }
        : undefined;
      const action = decideHttpUploadResponse({
        responseOk: response.ok,
        status: response.status,
        canRetry: attempt < maxRetries,
        uploadIdMatches: receipt?.uploadId === options.requestId,
        isFinal,
        finalizeValid: receipt?.ok === true && receipt?.complete === true && receipt?.bytes === totalBytes,
      });
      if (action === 'retry-from-persisted') {
        attempt += 1;
        const persisted = await queryUploadedBytes({
          baseUrl: options.baseUrl,
          token: options.token,
          requestId: options.requestId,
          fetchImpl,
        });
        if (persisted !== null && persisted <= totalBytes) {
          offset = persisted;
          options.onProgress?.({ transferredBytes: offset, totalBytes });
          continue;
        }
        throw new Error(`HTTP ${response.status}`);
      }
      if (action === 'throw-http') {
        throw new Error(`HTTP ${response.status}`);
      }
      if (action === 'throw-id-mismatch') {
        throw new Error('upload receipt request id mismatch');
      }
      if (action === 'throw-finalize') {
        throw new Error(`upload finalize failed: received ${receipt?.bytes ?? 'unknown'} of ${totalBytes} bytes`);
      }
      if (action === 'finalize') {
        offset = totalBytes;
        options.onProgress?.({ transferredBytes: offset, totalBytes });
        finalized = true;
      } else {
        offset = end;
        attempt = 0;
        options.onProgress?.({ transferredBytes: offset, totalBytes });
      }
    } catch (error) {
      if (decideHttpUploadError({ aborted: Boolean(options.signal?.aborted), canRetry: attempt < maxRetries }) === 'rethrow') {
        throw error;
      }
      attempt += 1;
      const persisted = await queryUploadedBytes({
        baseUrl: options.baseUrl,
        token: options.token,
        requestId: options.requestId,
        fetchImpl,
      });
      if (persisted !== null && persisted <= totalBytes) {
        offset = persisted;
        options.onProgress?.({ transferredBytes: offset, totalBytes });
      }
      await sleep(computeHttpTransferRetryDelayMs(attempt));
    }
  }

  return { bytes: totalBytes };
}

export interface FileTransferHttpDownloadOptions {
  baseUrl: string;
  token?: string;
  remotePath: string;
  expectedBytes?: number;
  startOffset?: number;
  onChunk: (chunk: Uint8Array) => Promise<void> | void;
  onProgress?: (progress: FileTransferHttpProgress) => void;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  maxRetries?: number;
}

export async function streamFileDownloadOverHttp(
  options: FileTransferHttpDownloadOptions,
): Promise<{ bytes: number }> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is unavailable');
  }
  const expectedBytes = options.expectedBytes;
  if (expectedBytes !== undefined && (!Number.isInteger(expectedBytes) || expectedBytes < 0)) {
    throw new Error('file download totalBytes must be a non-negative integer');
  }
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? FILE_TRANSFER_HTTP_MAX_RETRIES));
  let offset = Math.max(0, Math.floor(options.startOffset ?? 0));
  let totalBytes: number | undefined = expectedBytes;
  let attempt = 0;

  while (true) {
    if (options.signal?.aborted) {
      throw new DOMException('File download aborted', 'AbortError');
    }
    const headers: Record<string, string> = {};
    applyBearerAuthHeader(headers, 'daemon_auth', options.token);
    if (offset > 0) {
      headers.Range = `bytes=${offset}-`;
    }
    let response: Response;
    try {
      response = await fetchImpl(buildFileTransferHttpDownloadUrl({
        baseUrl: options.baseUrl,
        remotePath: options.remotePath,
        token: options.token,
      }), {
        method: 'GET',
        headers,
        signal: options.signal,
      });
    } catch (error) {
      if (decideHttpUploadError({ aborted: Boolean(options.signal?.aborted), canRetry: attempt < maxRetries }) === 'rethrow') {
        throw error;
      }
      attempt += 1;
      await sleep(computeHttpTransferRetryDelayMs(attempt));
      continue;
    }
    const contentLengthHeader = response.headers?.get?.('content-length');
    const responseLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
    const responseAction = decideHttpDownloadResponse({
      responseOk: response.ok,
      offsetPositive: offset > 0,
      status: response.status,
      hasTotalBytes: totalBytes !== undefined,
      hasContentLength: responseLength !== undefined && Number.isFinite(responseLength),
    });
    if (responseAction === 'throw-http') {
      throw new Error(`HTTP ${response.status}`);
    }
    if (responseAction === 'throw-range-ignored') {
      throw new Error('server ignored download range request');
    }
    if (responseAction === 'proceed-total-content-range') {
      const contentRange = response.headers?.get?.('content-range') || '';
      const totalMatch = /\/\s*(\d+)\s*$/.exec(contentRange);
      totalBytes = totalMatch ? Number(totalMatch[1]) : undefined;
    } else if (responseAction === 'proceed-total-content-length') {
      totalBytes = responseLength;
    }
    const supportsRangeResume =
      response.status === 206
      || (response.headers?.get?.('accept-ranges') || '').toLowerCase().includes('bytes');
    const reader = response.body?.getReader?.();
    let streamFailed = false;
    try {
      if (!reader) {
        const fallback = new Uint8Array(await response.arrayBuffer());
        if (fallback.byteLength > 0) {
          offset += fallback.byteLength;
          if (totalBytes !== undefined && offset > totalBytes) {
            throw new Error(`download exceeded expected size: ${offset} > ${totalBytes}`);
          }
          await options.onChunk(fallback);
          options.onProgress?.({ transferredBytes: offset, totalBytes: totalBytes ?? offset });
        }
      } else {
        while (true) {
          if (options.signal?.aborted) {
            throw new DOMException('File download aborted', 'AbortError');
          }
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
          if (chunk.byteLength === 0) {
            continue;
          }
          if (totalBytes !== undefined && offset + chunk.byteLength > totalBytes) {
            throw new Error(`download exceeded expected size: ${offset + chunk.byteLength} > ${totalBytes}`);
          }
          await options.onChunk(chunk);
          offset += chunk.byteLength;
          options.onProgress?.({ transferredBytes: offset, totalBytes: totalBytes ?? offset });
        }
      }
    } catch (error) {
      if (decideHttpDownloadStreamError({
        aborted: Boolean(options.signal?.aborted),
        supportsRangeResume,
        canRetry: attempt < maxRetries,
      }) === 'rethrow') {
        throw error;
      }
      streamFailed = true;
      attempt += 1;
    } finally {
      reader?.releaseLock?.();
    }
    const completionAction = decideHttpDownloadCompletion({
      streamFailed,
      hasTotalBytes: totalBytes !== undefined,
      offsetLessThanTotal: totalBytes !== undefined && offset < totalBytes,
      offsetEqualsTotal: totalBytes !== undefined && offset === totalBytes,
      supportsRangeResume,
      canRetry: attempt < maxRetries,
    });
    if (completionAction === 'retry') {
      if (!streamFailed) {
        attempt += 1;
      }
      await sleep(computeHttpTransferRetryDelayMs(attempt));
      continue;
    }
    if (completionAction === 'throw-mismatch') {
      throw new Error(`download size mismatch: received ${offset}, expected ${totalBytes}`);
    }
    return { bytes: offset };
  }
}