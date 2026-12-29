import { describe, expect, it, vi } from 'vitest';
import {
  MissingChunkQueue,
  MULTIPATH_CHUNK_SIZE_TABLE,
  MULTIPATH_CONCURRENCY_TABLE,
  MULTIPATH_PATH_RANK_TABLE,
  MULTIPATH_CHUNK_SIZE_BYTES,
  MULTIPATH_MAX_IN_FLIGHT_CHUNKS,
  rankMultiPathCandidates,
  runMultiPathResumableDownload,
  runMultiPathResumableUpload,
  selectMultiPathChunkSize,
  selectMultiPathConcurrency,
  TransferProtocolUnsupportedError,
  type MultiPathEndpoint,
} from './multipath-file-transfer';

function makePayload(size: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, i) => (i * 37 + 13) % 251);
}

describe('multipath-file-transfer', () => {
  it('ranks paths and selects table-driven chunk size and concurrency', () => {
    const paths: MultiPathEndpoint[] = [
      { id: 'relay-1', baseUrl: 'http://relay:3333', kind: 'relay', rttMs: 120 },
      { id: 'ts-1', baseUrl: 'http://100.77.11.8:3333', kind: 'tailscale', rttMs: 12, goodputBps: 15_000_000 },
      { id: 'lan-slow', baseUrl: 'http://192.168.1.11:3333', kind: 'lan', rttMs: 30, goodputBps: 4_000_000 },
      { id: 'lan-fast', baseUrl: 'http://192.168.1.10:3333', kind: 'lan', rttMs: 3, goodputBps: 40_000_000 },
      { id: 'rtc-1', baseUrl: 'http://rtc:3333', kind: 'rtc-direct', rttMs: 25 },
      { id: 'v4-1', baseUrl: 'http://1.2.3.4:3333', kind: 'ipv4', rttMs: 40 },
    ];
    const ranked = rankMultiPathCandidates(paths, MULTIPATH_PATH_RANK_TABLE);
    expect(ranked.map((p) => p.id)).toEqual(['lan-fast', 'lan-slow', 'v4-1', 'rtc-1', 'ts-1', 'relay-1']);
    expect(MULTIPATH_CHUNK_SIZE_BYTES).toBe(16 * 1024);
    expect(MULTIPATH_MAX_IN_FLIGHT_CHUNKS).toBe(16);
    for (const endpoint of ranked) {
      expect(selectMultiPathChunkSize([endpoint], MULTIPATH_CHUNK_SIZE_TABLE)).toBe(16 * 1024);
    }
    expect(selectMultiPathConcurrency(ranked[0], MULTIPATH_CONCURRENCY_TABLE)).toBe(6);
    expect(selectMultiPathConcurrency(ranked[1], MULTIPATH_CONCURRENCY_TABLE)).toBe(4);
    expect(selectMultiPathConcurrency(ranked[2], MULTIPATH_CONCURRENCY_TABLE)).toBe(3);
    expect(selectMultiPathConcurrency(ranked[3], MULTIPATH_CONCURRENCY_TABLE)).toBe(2);
    expect(selectMultiPathConcurrency(ranked[4], MULTIPATH_CONCURRENCY_TABLE)).toBe(6);
    expect(selectMultiPathConcurrency(ranked[5], MULTIPATH_CONCURRENCY_TABLE)).toBe(2);
  });

  it.each([16384, 1024])('bounds uploads before init at 65536 chunks of %i bytes', async (chunkSize) => {
    const fetch = vi.fn(async () => new Response(null, { status: 404 }));
    const totalBytes = chunkSize * 65536;
    const options = {
      paths: [{ id: 'lan', baseUrl: 'http://lan', kind: 'lan' }] as const,
      transferId: 'limit', fileName: 'limit.bin', readChunk: vi.fn(), chunkSize, fetch,
    };
    await expect(runMultiPathResumableUpload({ ...options, totalBytes }))
      .rejects.toBeInstanceOf(TransferProtocolUnsupportedError);
    await expect(runMultiPathResumableUpload({ ...options, totalBytes: totalBytes + 1 }))
      .rejects.toThrow(RangeError);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(options.readChunk).not.toHaveBeenCalled();
  });

  it.each([
    [{ maxTotalBytes: 1023 }, RangeError],
    [{ maxTotalChunks: 1 }, RangeError],
    [{ totalChunks: 65537 }, TransferProtocolUnsupportedError],
  ] as const)('checks negotiated upload limits before reading: %j', async (limits, error) => {
    const readChunk = vi.fn();
    const fetch = vi.fn(async () => Response.json({
      ok: true, protocolVersion: 2, capabilities: ['chunked-resumable', 'finalize-idempotent'],
      chunkSize: 512, totalChunks: 2, completedChunks: [], ...limits,
    }));
    await expect(runMultiPathResumableUpload({
      paths: [{ id: 'lan', baseUrl: 'http://lan', kind: 'lan' }],
      transferId: 'negotiated', fileName: 'limit.bin', totalBytes: 1024, readChunk, fetch,
    })).rejects.toBeInstanceOf(error);
    expect(readChunk).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('steals remaining upload chunks onto Path B when Path A fails mid-transfer', async () => {
    const chunkSize = 1024;
    const payload = makePayload(chunkSize * 8 + 250);
    const totalChunks = 9;
    const stored = new Uint8Array(payload.length);
    const completed = new Set<number>();
    const pathCounts = new Map<string, number>();
    let pathAFailures = 0;

    const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const host = url.hostname;
      if (url.pathname === '/api/v1/transfer/init') {
        return new Response(
          JSON.stringify({
            ok: true,
            transferId: 'xfer-steal',
            chunkSize,
            totalChunks,
            completedChunks: Array.from(completed).sort((a, b) => a - b),
            missingChunks: Array.from({ length: totalChunks }, (_, i) => i).filter((i) => !completed.has(i)),
            receivedBytes: 0,
            protocolVersion: 2,
            capabilities: ['chunked-resumable', 'finalize-idempotent'],
          }),
          { status: 200 },
        );
      }
      const chunkMatch = /^\/api\/v1\/transfer\/[^/]+\/chunk\/(\d+)$/.exec(url.pathname);
      if (chunkMatch) {
        const idx = Number(chunkMatch[1]);
        if (host === 'path-a' && completed.size >= 2) {
          pathAFailures += 1;
          throw new Error('path-a link dropped');
        }
        const rawBody = init?.body;
        const bytes = rawBody instanceof ArrayBuffer ? new Uint8Array(rawBody) : new Uint8Array(rawBody as ArrayBufferLike);
        stored.set(bytes, idx * chunkSize);
        completed.add(idx);
        pathCounts.set(host, (pathCounts.get(host) ?? 0) + 1);
        return new Response(
          JSON.stringify({ ok: true, index: idx, completedChunks: Array.from(completed) }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/finalize')) {
        expect(completed.size).toBe(totalChunks);
        return new Response(
          JSON.stringify({
            ok: true,
            complete: true,
            path: '/tmp/stolen.bin',
            fileName: 'stolen.bin',
            bytes: payload.length,
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const result = await runMultiPathResumableUpload({
      paths: [
        { id: 'a', baseUrl: 'http://path-a:3333', kind: 'lan', rttMs: 2 },
        { id: 'b', baseUrl: 'http://path-b:3333', kind: 'tailscale', rttMs: 12 },
      ],
      transferId: 'xfer-steal',
      fileName: 'stolen.bin',
      totalBytes: payload.length,
      chunkSize,
      readChunk: (offset, length) => payload.slice(offset, offset + length),
      fetch: fakeFetch as unknown as typeof fetch,
      maxPathFailures: 1,
      retryBackoffMs: 0,
    });

    expect(pathAFailures).toBeGreaterThan(0);
    expect(pathCounts.get('path-b') ?? 0).toBeGreaterThan(0);
    expect(result.bytes).toBe(payload.length);
    expect(result.path).toBe('/tmp/stolen.bin');
    expect(stored).toEqual(payload);
  });

  it('skips already-completed chunks on upload resume', async () => {
    const chunkSize = 512;
    const payload = makePayload(chunkSize * 5);
    const uploadedIndices: number[] = [];
    const completed = new Set<number>([0, 2, 4]);

    const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/transfer/init') {
        return new Response(
          JSON.stringify({
            ok: true,
            transferId: 'xfer-resume',
            chunkSize,
            totalChunks: 5,
            completedChunks: [0, 2, 4],
            missingChunks: [1, 3],
            receivedBytes: 3 * chunkSize,
            protocolVersion: 2,
            capabilities: ['chunked-resumable', 'finalize-idempotent'],
          }),
          { status: 200 },
        );
      }
      const chunkMatch = /^\/api\/v1\/transfer\/[^/]+\/chunk\/(\d+)$/.exec(url.pathname);
      if (chunkMatch) {
        const idx = Number(chunkMatch[1]);
        uploadedIndices.push(idx);
        completed.add(idx);
        expect((init?.body as Uint8Array).byteLength).toBe(chunkSize);
        return new Response(JSON.stringify({ ok: true, index: idx }), { status: 200 });
      }
      if (url.pathname.endsWith('/finalize')) {
        return new Response(
          JSON.stringify({
            ok: true,
            complete: true,
            path: '/tmp/resume.bin',
            fileName: 'resume.bin',
            bytes: payload.length,
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const result = await runMultiPathResumableUpload({
      paths: [{ id: 'lan', baseUrl: 'http://lan:3333', kind: 'lan' }],
      transferId: 'xfer-resume',
      fileName: 'resume.bin',
      totalBytes: payload.length,
      chunkSize,
      readChunk: (offset, length) => payload.slice(offset, offset + length),
      fetch: fakeFetch as unknown as typeof fetch,
    });

    expect(uploadedIndices.sort((a, b) => a - b)).toEqual([1, 3]);
    expect(result.resumedChunks).toBe(3);
    expect(result.totalChunks).toBe(5);
  });

  it('downloads via parallel Range requests with Path A drop and O(1) sink assembly', async () => {
    const chunkSize = 700;
    const payload = makePayload(chunkSize * 7 + 123);
    const assembled = new Uint8Array(payload.length);
    const sinkOffsets: number[] = [];
    let servedByB = 0;
    let droppedA = 0;

    const fakeFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'Content-Length': String(payload.length), 'Accept-Ranges': 'bytes' },
        });
      }
      const rangeHeader = (init?.headers as Record<string, string>)?.Range ?? '';
      const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      expect(match).not.toBeNull();
      const start = Number(match![1]);
      const end = Number(match![2]);
      if (url.hostname === 'dl-a' && start >= chunkSize * 2) {
        droppedA += 1;
        throw new Error('dl-a disconnected');
      }
      if (url.hostname === 'dl-b') {
        servedByB += 1;
      }
      return new Response(payload.slice(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
          'Content-Length': String(end - start + 1),
        },
      });
    });

    const result = await runMultiPathResumableDownload({
      paths: [
        { id: 'a', baseUrl: 'http://dl-a:3333', kind: 'lan', rttMs: 2 },
        { id: 'b', baseUrl: 'http://dl-b:3333', kind: 'tailscale', rttMs: 10 },
      ],
      remotePath: '/remote/big.bin',
      chunkSize,
      writeChunkAt: (offset, chunk) => {
        sinkOffsets.push(offset);
        assembled.set(chunk, offset);
      },
      fetch: fakeFetch as unknown as typeof fetch,
      maxPathFailures: 1,
      retryBackoffMs: 0,
    });

    expect(droppedA).toBeGreaterThan(0);
    expect(servedByB).toBeGreaterThan(0);
    expect(result.bytes).toBe(payload.length);
    expect(result.totalChunks).toBe(8);
    expect(sinkOffsets.length).toBe(8);
    expect(assembled).toEqual(payload);
  });

  it('fails closed when the init endpoint speaks an unsupported chunked protocol', async () => {
    let initCalls = 0;
    const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/transfer/init') {
        initCalls += 1;
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      }
      return new Response('not found', { status: 404 });
    });
    await expect(runMultiPathResumableUpload({
      paths: [
        { id: 'lan-a', baseUrl: 'http://lan-a:3333', kind: 'lan' },
        { id: 'lan-b', baseUrl: 'http://lan-b:3333', kind: 'lan' },
      ],
      transferId: 'xfer-proto',
      fileName: 'proto.bin',
      totalBytes: 4,
      readChunk: (offset, length) => makePayload(length),
      fetch: fakeFetch as unknown as typeof fetch,
    })).rejects.toBeInstanceOf(TransferProtocolUnsupportedError);
    expect(initCalls).toBe(1);
  });

  it('fails closed when init response omits required capabilities', async () => {
    const fakeFetch = vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      transferId: 'xfer-caps',
      chunkSize: 16 * 1024,
      totalChunks: 1,
      completedChunks: [],
      missingChunks: [0],
      receivedBytes: 0,
      protocolVersion: 2,
      capabilities: ['chunked-resumable'],
    }), { status: 200 }));
    await expect(runMultiPathResumableUpload({
      paths: [{ id: 'lan-a', baseUrl: 'http://lan-a:3333', kind: 'lan' }],
      transferId: 'xfer-caps',
      fileName: 'caps.bin',
      totalBytes: 4,
      readChunk: (offset, length) => makePayload(length),
      fetch: fakeFetch as unknown as typeof fetch,
    })).rejects.toBeInstanceOf(TransferProtocolUnsupportedError);
  });

  it('MissingChunkQueue keeps work-stealing invariant idempotent', () => {
    const q = new MissingChunkQueue(4, [1]);
    expect(q.pendingCount).toBe(3);
    expect(q.claimNext('p1')).toBe(0);
    expect(q.claimNext('p2')).toBe(2);
    q.requeue(0);
    expect(q.claimNext('p2')).toBe(0);
    expect(q.markCompleted(0)).toBe(true);
    expect(q.markCompleted(0)).toBe(false);
    expect(q.markCompleted(2)).toBe(true);
    expect(q.claimNext('p1')).toBe(3);
    expect(q.markCompleted(3)).toBe(true);
    expect(q.isComplete()).toBe(true);
  });
});
