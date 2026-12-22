import { describe, expect, it } from 'vitest';
import { createFileDownloadRuntime } from './file-transfer-resume';

const ITEM = {
  id: 'transfer-1',
  fileName: 'hello.txt',
  remotePath: '/tmp/hello.txt',
  localDir: '/tmp',
  totalBytes: 5,
};

const HELLO_B64 = 'aGVsbG8=';

describe('file-transfer-resume WASM policy', () => {
  it('accepts download proof, chunks, duplicate replay, and completion through chips', () => {
    const runtime = createFileDownloadRuntime();
    const request = runtime.start(ITEM);
    expect(request.startChunkIndex).toBe(0);
    const payload = {
      requestId: request.requestId,
      chunkIndex: 0,
      totalChunks: 1,
      fileName: ITEM.fileName,
      dataBase64: HELLO_B64,
    };
    expect(runtime.receive(payload)).toEqual({
      id: ITEM.id,
      totalChunks: 1,
      completedChunks: 1,
    });
    expect(runtime.receive(payload)).toBeNull();
    const complete = runtime.complete({
      requestId: request.requestId,
      fileName: ITEM.fileName,
      totalBytes: ITEM.totalBytes,
    });
    expect(complete?.chunks.get(0)).toBe(HELLO_B64);
    expect(runtime.isSaving(request.requestId)).toBe(true);
  });

  it('rejects invalid chunk ranges, prefix mismatch, and conflicting duplicates', () => {
    const runtime = createFileDownloadRuntime();
    const request = runtime.start(ITEM);
    expect(runtime.receive({
      requestId: request.requestId,
      chunkIndex: -1,
      totalChunks: 1,
      fileName: ITEM.fileName,
      dataBase64: HELLO_B64,
    })).toEqual({ id: ITEM.id, error: '下载分块序号或总数无效。' });

    const prefixRuntime = createFileDownloadRuntime();
    const prefixRequest = prefixRuntime.start(ITEM);
    expect(prefixRuntime.receive({
      requestId: prefixRequest.requestId,
      chunkIndex: 0,
      totalChunks: 1,
      fileName: ITEM.fileName,
      dataBase64: HELLO_B64,
      prefixSha256: 'wrong-prefix',
    })).toEqual({ id: ITEM.id, error: '下载前缀校验失败，请从头重试。' });

    const conflictRuntime = createFileDownloadRuntime();
    const conflictRequest = conflictRuntime.start({ ...ITEM, totalBytes: 10 });
    expect(conflictRuntime.receive({
      requestId: conflictRequest.requestId,
      chunkIndex: 0,
      totalChunks: 2,
      fileName: ITEM.fileName,
      dataBase64: HELLO_B64,
    })).toEqual({ id: ITEM.id, totalChunks: 2, completedChunks: 1 });
    expect(conflictRuntime.receive({
      requestId: conflictRequest.requestId,
      chunkIndex: 0,
      totalChunks: 2,
      fileName: ITEM.fileName,
      dataBase64: 'b3RoZXI=',
    })).toEqual({ id: ITEM.id, error: '下载分块内容冲突。' });
  });

  it('selects resume event through chip after pause', async () => {
    const runtime = createFileDownloadRuntime();
    const request = runtime.start({ ...ITEM, totalBytes: 10 });
    expect(runtime.receive({
      requestId: request.requestId,
      chunkIndex: 0,
      totalChunks: 2,
      fileName: ITEM.fileName,
      dataBase64: HELLO_B64,
    })).toEqual({ id: ITEM.id, totalChunks: 2, completedChunks: 1 });
    expect(runtime.pause(request.requestId)).toBe(true);
    const resumed = await runtime.resume(request.requestId);
    expect(resumed?.requestId).toBe(`${ITEM.id}-resume-1`);
    expect(resumed?.startChunkIndex).toBe(0);
  });
});
