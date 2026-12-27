import { describe, expect, it, vi } from 'vitest';
import {
  FILE_TRANSFER_HTTP_CHUNK_BYTES,
  buildFileTransferHttpDownloadUrl,
  buildFileTransferHttpUploadUrl,
  formatDirectDaemonHttpOrigin,
  streamFileDownloadOverHttp,
  streamFileUploadOverHttp,
} from './file-transfer-http-stream';
import {
  HTTP_DOWNLOAD_COMPLETION_RULES,
  HTTP_DOWNLOAD_RESPONSE_RULES,
  HTTP_DOWNLOAD_STREAM_ERROR_RULES,
  HTTP_ORIGIN_FORMAT_RULES,
  HTTP_UPLOAD_ERROR_RULES,
  HTTP_UPLOAD_RESPONSE_RULES,
  computeHttpTransferRetryDelayMs,
  decideHttpDownloadCompletion,
  decideHttpDownloadResponse,
  decideHttpDownloadStreamError,
  decideHttpOriginFormat,
  decideHttpUploadError,
  decideHttpUploadResponse,
} from './file-transfer-http-stream-policy';

describe('file transfer HTTP binary stream', () => {
  it('formats direct daemon origins without duplicating brackets', () => {
    expect(formatDirectDaemonHttpOrigin('192.168.1.9', 3333)).toBe('http://192.168.1.9:3333');
    expect(formatDirectDaemonHttpOrigin('fe80::1', 3333)).toBe('http://[fe80::1]:3333');
    expect(formatDirectDaemonHttpOrigin('[fe80::1]', 3333)).toBe('http://[fe80::1]:3333');
    expect(formatDirectDaemonHttpOrigin('', 3333)).toBeUndefined();
    expect(formatDirectDaemonHttpOrigin('host', 0)).toBeUndefined();
  });

  it('builds raw file URLs with upload and download parameters', () => {
    const upload = buildFileTransferHttpUploadUrl({
      baseUrl: 'http://127.0.0.1:3333',
      requestId: 'upload-1',
      fileName: 'report.pdf',
      targetDir: '/tmp/out',
      totalBytes: 1024,
      offset: 512,
      final: true,
      token: 'tok',
    });
    const parsedUpload = new URL(upload);
    expect(parsedUpload.pathname).toBe('/api/v1/remote-transfer');
    expect(parsedUpload.searchParams.get('mode')).toBe('upload-file');
    expect(parsedUpload.searchParams.get('offset')).toBe('512');
    expect(parsedUpload.searchParams.get('final')).toBe('1');
    expect(parsedUpload.searchParams.get('token')).toBe('tok');

    const download = new URL(buildFileTransferHttpDownloadUrl({
      baseUrl: 'http://127.0.0.1:3333',
      remotePath: '/remote/report.pdf',
      token: 'tok',
    }));
    expect(download.pathname).toBe('/api/v1/files/download');
    expect(download.searchParams.get('path')).toBe('/remote/report.pdf');
  });

  it('uploads raw byte chunks with offsets and finalizes without base64', async () => {
    const source = new TextEncoder().encode('0123456789abcdef');
    const bodies: Uint8Array[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      const offset = Number(parsed.searchParams.get('offset'));
      const final = parsed.searchParams.get('final') === '1';
      const body = init?.body as Uint8Array | undefined;
      if (body) bodies.push(new Uint8Array(body));
      const written = (body?.byteLength ?? 0);
      const total = Number(parsed.searchParams.get('totalBytes'));
      return new Response(JSON.stringify({
        ok: true,
        uploadId: 'upload-1',
        receivedBytes: offset + written,
        complete: final,
        bytes: final ? total : offset + written,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const progress: number[] = [];
    const result = await streamFileUploadOverHttp({
      baseUrl: 'http://127.0.0.1:3333',
      token: 'tok',
      requestId: 'upload-1',
      fileName: 'data.bin',
      targetDir: '/tmp',
      totalBytes: source.byteLength,
      chunkBytes: 7,
      readChunk: async (offset, length) => source.slice(offset, offset + length).buffer,
      onProgress: ({ transferredBytes }) => progress.push(transferredBytes),
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(result.bytes).toBe(source.byteLength);
    expect(bodies.map((body) => Array.from(body))).toEqual([
      [48, 49, 50, 51, 52, 53, 54],
      [55, 56, 57, 97, 98, 99, 100],
      [101, 102],
    ]);
    expect(progress).toEqual([7, 14, 16]);
    const calls = fetchMock.mock.calls.map(([url]) => new URL(url as string));
    expect(calls.map((url) => url.searchParams.get('offset'))).toEqual(['0', '7', '14']);
    expect(calls.map((url) => url.searchParams.get('final'))).toEqual(['0', '0', '1']);
  });

  it('retries upload from the persisted offset after HTTP 409', async () => {
    const source = new TextEncoder().encode('abcdefgh');
    let posts = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/status')) {
        return new Response(JSON.stringify({ uploadId: 'upload-2', receivedBytes: 4, complete: false }), { status: 200 });
      }
      posts += 1;
      if (posts === 2) {
        return new Response('offset conflict', { status: 409 });
      }
      const offset = Number(parsed.searchParams.get('offset'));
      const total = Number(parsed.searchParams.get('totalBytes'));
      const final = parsed.searchParams.get('final') === '1';
      return new Response(JSON.stringify({
        ok: true,
        uploadId: 'upload-2',
        complete: final,
        bytes: final ? total : offset + (init?.body as Uint8Array)?.byteLength,
      }), { status: 200 });
    });
    const result = await streamFileUploadOverHttp({
      baseUrl: 'http://127.0.0.1:3333',
      requestId: 'upload-2',
      fileName: 'data.bin',
      totalBytes: source.byteLength,
      chunkBytes: 4,
      readChunk: (offset, length) => source.slice(offset, offset + length),
      fetch: fetchMock as unknown as typeof fetch,
      maxRetries: 2,
    });
    expect(result.bytes).toBe(8);
    const postUrls = fetchMock.mock.calls
      .map(([url]) => new URL(url as string))
      .filter((url) => url.pathname.endsWith('/remote-transfer'))
      .map((url) => ({
        offset: url.searchParams.get('offset'),
        final: url.searchParams.get('final'),
      }));
    expect(postUrls).toEqual([
      { offset: '0', final: '0' },
      { offset: '4', final: '1' },
      { offset: '4', final: '1' },
    ]);
  });

  it('streams raw download chunks and resumes with Range after a stream failure', async () => {
    const source = new TextEncoder().encode('abcdefghij');
    const outputs: Uint8Array[] = [];
    let requests = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      requests += 1;
      const headers = new Headers(init?.headers);
      const range = headers.get('range');
      const start = range ? Number(/bytes=(\d+)-/.exec(range)?.[1] || 0) : 0;
      if (requests === 1) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(source.slice(0, 3));
            controller.error(new Error('connection reset'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(source.byteLength), 'accept-ranges': 'bytes' },
        });
      }
      return new Response(source.slice(start), {
        status: start > 0 ? 206 : 200,
        headers: {
          'content-length': String(source.byteLength - start),
          'content-range': `bytes ${start}-${source.byteLength - 1}/${source.byteLength}`,
          'accept-ranges': 'bytes',
        },
      });
    });
    const progress: number[] = [];
    const result = await streamFileDownloadOverHttp({
      baseUrl: 'http://127.0.0.1:3333',
      remotePath: '/remote/data.bin',
      expectedBytes: source.byteLength,
      onChunk: async (chunk) => {
        outputs.push(new Uint8Array(chunk));
      },
      onProgress: ({ transferredBytes }) => progress.push(transferredBytes),
      fetch: fetchMock as unknown as typeof fetch,
      maxRetries: 3,
    });
    expect(result.bytes).toBe(10);
    expect(requests).toBe(2);
    expect(new TextDecoder().decode(new Uint8Array(outputs.flatMap((chunk) => Array.from(chunk))))).toBe('abcdefghij');
    expect(progress.at(-1)).toBe(10);
  });

  it('uses the configured default raw chunk size', () => {
    expect(FILE_TRANSFER_HTTP_CHUNK_BYTES).toBe(512 * 1024);
  });

  it('evaluates HTTP transfer policy tables and reacts to swapped rules', () => {
    expect(computeHttpTransferRetryDelayMs(1)).toBe(250);
    expect(computeHttpTransferRetryDelayMs(10)).toBe(1500);

    const originFacts = { hasHost: true, validPort: true, isHttpScheme: false, needsBrackets: true };
    expect(decideHttpOriginFormat(originFacts)).toBe('bracket-ipv6');
    const swappedOrigin = HTTP_ORIGIN_FORMAT_RULES.map((row) => (
      row.needsBrackets === true ? { ...row, action: 'invalid' as const } : row
    ));
    expect(decideHttpOriginFormat(originFacts, swappedOrigin)).toBe('invalid');

    const uploadRespFacts = {
      responseOk: false,
      status: 409,
      canRetry: true,
      uploadIdMatches: false,
      isFinal: false,
      finalizeValid: false,
    };
    expect(decideHttpUploadResponse(uploadRespFacts)).toBe('retry-from-persisted');
    const swappedUploadResp = HTTP_UPLOAD_RESPONSE_RULES.map((row) => (
      row.status === 409 ? { ...row, action: 'throw-http' as const } : row
    ));
    expect(decideHttpUploadResponse(uploadRespFacts, swappedUploadResp)).toBe('throw-http');

    expect(decideHttpUploadError({ aborted: false, canRetry: true })).toBe('retry');
    const swappedUploadErr = HTTP_UPLOAD_ERROR_RULES.map((row) => ({ ...row, action: 'rethrow' as const }));
    expect(decideHttpUploadError({ aborted: false, canRetry: true }, swappedUploadErr)).toBe('rethrow');

    const dlRespFacts = {
      responseOk: true,
      offsetPositive: true,
      status: 200,
      hasTotalBytes: false,
      hasContentLength: true,
    };
    expect(decideHttpDownloadResponse(dlRespFacts)).toBe('throw-range-ignored');
    const swappedDlResp = HTTP_DOWNLOAD_RESPONSE_RULES.map((row) => (
      row.offsetPositive === true && row.status === 200 ? { ...row, action: 'proceed' as const } : row
    ));
    expect(decideHttpDownloadResponse(dlRespFacts, swappedDlResp)).toBe('proceed');

    expect(decideHttpDownloadStreamError({ aborted: false, supportsRangeResume: true, canRetry: true })).toBe('retry');
    const swappedDlErr = HTTP_DOWNLOAD_STREAM_ERROR_RULES.map((row) => ({ ...row, action: 'rethrow' as const }));
    expect(decideHttpDownloadStreamError({ aborted: false, supportsRangeResume: true, canRetry: true }, swappedDlErr)).toBe('rethrow');

    const dlDoneFacts = {
      streamFailed: false,
      hasTotalBytes: true,
      offsetLessThanTotal: true,
      offsetEqualsTotal: false,
      supportsRangeResume: true,
      canRetry: true,
    };
    expect(decideHttpDownloadCompletion(dlDoneFacts)).toBe('retry');
    const swappedDlDone = HTTP_DOWNLOAD_COMPLETION_RULES.map((row) => (
      row.offsetLessThanTotal === true ? { ...row, action: 'throw-mismatch' as const } : row
    ));
    expect(decideHttpDownloadCompletion(dlDoneFacts, swappedDlDone)).toBe('throw-mismatch');
  });
});