import { describe, expect, it, vi } from 'vitest';
import { createFileTransferSessionRuntime } from './file-transfer-session-runtime';
import type { FileTransferDownloadDestination } from './file-transfer-native-store-port';
import {
  FILE_TRANSFER_UPLOAD_RESUME_RETRY_DELAY_MS,
  FILE_TRANSFER_UPLOAD_RESUME_RETRY_LIMIT,
} from './file-transfer-throughput-runtime';
import type {
  FileTransferDownloadPersistInput,
  FileTransferDownloadStore,
} from './file-transfer-native-store-port';

function createDownloadStore(overrides: Partial<Pick<
  FileTransferDownloadStore,
  'persist' | 'complete' | 'abort'
>> = {}): FileTransferDownloadStore {
  return {
    createDestination: vi.fn((input: {
      requestId: string;
      scopeId: string;
      downloadDir: string;
      fileName: string;
    }) => ({
      ...input,
      targetPath: `${input.downloadDir}/${input.fileName}`,
      stagingPath: `${input.downloadDir}/.zterm-download-${input.requestId}.part`,
    })),
    persist: overrides.persist ?? vi.fn(async (_input: FileTransferDownloadPersistInput) => undefined),
    complete: overrides.complete ?? vi.fn(async () => undefined),
    abort: overrides.abort ?? vi.fn(async () => undefined),
  };
}

describe('file-transfer-session-runtime', () => {
  const intent = { scopeId: '', downloadDir: '/local' };
  const empty = { name: 'empty', size: 0 };

  it('refuses missing chunks before saving and ignores later success', async () => {
    const store = createDownloadStore();
    const runtime = createFileTransferSessionRuntime({ downloadStore: store });
    const { requestId, waitForDone } = runtime.startDownload({ name: 'a', size: 1 }, '/', intent);
    await runtime.applyMessage({ type: 'file-download-chunk', payload: {
      requestId, fileName: 'a', chunkIndex: 0, totalChunks: 2, dataBase64: 'YQ==',
    } });
    const complete = () => runtime.applyMessage({
      type: 'file-download-complete', payload: { requestId, fileName: 'a', totalBytes: 1 },
    });
    await complete();
    await expect(waitForDone()).rejects.toThrow(/every chunk/);
    expect(await complete()).toBe(false);
    expect(store.persist).not.toHaveBeenCalled();
  });

  it.each(['persist', 'complete'] as const)('keeps a local failure during %s terminal', async (phase) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const store = createDownloadStore({ [phase]: vi.fn(() => { started(); return gate; }) });
    const runtime = createFileTransferSessionRuntime({ downloadStore: store });
    const { requestId, waitForDone } = runtime.startDownload(empty, '/', intent);
    const done = waitForDone().catch((error: Error) => error.message);
    const save = runtime.applyMessage({
      type: 'file-download-complete', payload: { requestId, fileName: empty.name, totalBytes: 0 },
    });
    await entered;
    expect(store[phase]).toHaveBeenCalledOnce();
    runtime.markTransferError(requestId, 'cancelled');
    release();
    await save;
    expect(await done).toBe('cancelled');
    expect(runtime.getState().transfers[0]).toMatchObject({ status: 'error', error: 'cancelled' });
    if (phase === 'persist') expect(store.complete).not.toHaveBeenCalled();
  });

  it('does not publish a disposed empty download after its pending write', async () => {
    let release!: () => void;
    const store = createDownloadStore({ persist: () => new Promise<void>((resolve) => { release = resolve; }) });
    const runtime = createFileTransferSessionRuntime({ downloadStore: store });
    const { requestId } = runtime.startDownload(empty, '/', intent);
    const save = runtime.applyMessage({
      type: 'file-download-complete', payload: { requestId, fileName: empty.name, totalBytes: 0 },
    });
    await runtime.dispose();
    release();
    await save;
    expect(store.complete).not.toHaveBeenCalled();
    expect(runtime.getState().transfers[0]?.status).toBe('error');
  });

  it('ignores stale, wrong direction and repeated upload results', async () => {
    const runtime = createFileTransferSessionRuntime({ now: () => 1, randomId: () => 'same' });
    const complete = (requestId: string) => runtime.applyMessage({
      type: 'file-upload-complete', payload: { requestId, bytes: 0, filePath: '/empty' },
    });
    const old = runtime.startUpload(empty, '/', 1);
    runtime.open('/');
    const upload = runtime.startUpload(empty, '/', 1);
    expect(await complete(old.requestId)).toBe(false);
    expect(await complete(runtime.startDownload(empty, '/', intent).requestId)).toBe(false);
    expect(await complete(upload.requestId)).toBe(true);
    expect(await complete(upload.requestId)).toBe(false);
    expect(await runtime.applyMessage({ type: 'file-upload-progress',
      payload: { requestId: upload.requestId, chunkIndex: 1, totalChunks: 1 } })).toBe(false);
    runtime.markTransferError(upload.requestId, 'late');
    expect(runtime.getState().transfers.map((item) => item.status)).toEqual(['done', 'transferring']);
  });

  it('fails a conflicting remote byte count even after all upload ACKs', async () => {
    const runtime = createFileTransferSessionRuntime();
    const { requestId, waitForDone } = runtime.startUpload({ name: 'x', size: 3 }, '/', 1);
    await runtime.applyMessage({ type: 'file-upload-progress', payload: { requestId, chunkIndex: 1, totalChunks: 1 } });
    await runtime.applyMessage({ type: 'file-upload-complete', payload: { requestId, bytes: 2, filePath: '/x' } });
    await expect(waitForDone()).rejects.toThrow(/size mismatch/);
    expect(await runtime.applyMessage({ type: 'file-upload-complete', payload: { requestId, bytes: 3, filePath: '/x' } })).toBe(false);
  });

  it('owns remote list request/response truth', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 100,
      randomId: () => 'abcd',
    });

    runtime.open('/remote/home');
    const request = runtime.requestRemoteList('/remote/home', false);

    expect(runtime.getState().remoteLoading).toBe(true);
    expect(request.message.payload.requestId).toBe('flist-100-abcd');

    await runtime.applyMessage({
      type: 'file-list-response',
      payload: {
        requestId: 'flist-100-abcd',
        path: '/remote/home',
        parentPath: '/remote',
        entries: [{ name: 'a.txt', type: 'file', size: 12, modified: 1 }],
      },
    });

    expect(runtime.getState().remoteLoading).toBe(false);
    expect(runtime.getState().remoteEntries).toHaveLength(1);
    expect(runtime.getState().remoteParentPath).toBe('/remote');
    expect(runtime.getState().remoteError).toBeNull();
  });

  it('keeps remote list errors as explicit browser truth instead of empty rows', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 110,
      randomId: () => 'errl',
    });

    runtime.open('');
    const request = runtime.requestRemoteList('', true);

    await runtime.applyMessage({
      type: 'file-list-error',
      payload: {
        requestId: request.requestId,
        error: 'tmux pane current path unavailable',
      },
    });

    expect(runtime.getState().remoteLoading).toBe(false);
    expect(runtime.getState().remoteEntries).toHaveLength(0);
    expect(runtime.getState().remoteError).toBe('tmux pane current path unavailable');
  });

  it('ignores stale remote list errors from an older request', async () => {
    let timestamp = 120;
    const runtime = createFileTransferSessionRuntime({
      now: () => timestamp,
      randomId: () => 'list',
    });

    runtime.open('/remote/old');
    const oldRequest = runtime.requestRemoteList('/remote/old', true);
    timestamp = 121;
    const newRequest = runtime.requestRemoteList('/remote/new', true);

    await expect(runtime.applyMessage({
      type: 'file-list-error',
      payload: {
        requestId: oldRequest.requestId,
        error: 'old directory disappeared',
      },
    })).resolves.toBe(false);

    expect(runtime.getState().remoteLoading).toBe(true);
    expect(runtime.getState().remoteError).toBeNull();

    await runtime.applyMessage({
      type: 'file-list-response',
      payload: {
        requestId: newRequest.requestId,
        path: '/remote/new',
        parentPath: '/remote',
        entries: [{ name: 'fresh.md', type: 'file', size: 1, modified: 1 }],
      },
    });

    expect(runtime.getState().remotePath).toBe('/remote/new');
    expect(runtime.getState().remoteEntries[0]?.name).toBe('fresh.md');
  });

  it('owns download chunk -> complete transfer progression', async () => {
    const store = createDownloadStore();
    const runtime = createFileTransferSessionRuntime({
      now: () => 200,
      randomId: () => 'wxyz',
      downloadStore: store,
    });

    runtime.open('/remote/home');
    const download = runtime.startDownload(
      { name: 'b.txt', size: 3 },
      '/remote/home',
      { scopeId: '', downloadDir: '/storage/emulated/0/Download' },
    );

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: download.requestId,
        fileName: 'b.txt',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'Zm9v',
      },
    });

    expect(runtime.getState().transfers[0]?.transferredBytes).toBe(3);

    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: download.requestId,
        fileName: 'b.txt',
        totalBytes: 3,
      },
    });

    expect(store.persist).toHaveBeenCalledWith(expect.objectContaining({
      requestId: download.requestId,
      chunksBase64: ['Zm9v'],
    }));
    expect(store.complete).toHaveBeenCalledTimes(1);
    expect(runtime.getState().transfers[0]?.status).toBe('done');
    expect(runtime.getState().transfers[0]?.transferredBytes).toBe(3);
  });

  it('keeps download transfer in error state when local write callback fails', async () => {
    const store = createDownloadStore({
      persist: vi.fn().mockRejectedValue(new Error('download size mismatch: wrote 0 bytes, expected 5')),
    });
    const runtime = createFileTransferSessionRuntime({
      now: () => 250,
      randomId: () => 'fail',
      downloadStore: store,
    });

    runtime.open('/remote/home');
    const download = runtime.startDownload(
      { name: 'photo.png', size: 5 },
      '/remote/home',
      { scopeId: '', downloadDir: '/storage/emulated/0/Download' },
    );

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: download.requestId,
        fileName: 'photo.png',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'aW1hZ2U=',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: download.requestId,
        fileName: 'photo.png',
        totalBytes: 5,
      },
    });

    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'error',
      error: 'download size mismatch: wrote 0 bytes, expected 5',
    });
    expect(store.abort).toHaveBeenCalledTimes(1);
  });

  it('downloads through the injected binary fast path and completes the native destination', async () => {
    const store = createDownloadStore();
    const fetchBinaryFile = vi.fn(async (options: { requestId: string; remotePath: string; destination: FileTransferDownloadDestination }) => {
      store.persist({
        requestId: options.requestId,
        fileName: 'photo.bin',
        totalBytes: 7,
        chunksBase64: [],
        destination: options.destination,
      });
    });
    const runtime = createFileTransferSessionRuntime({
      now: () => 300,
      randomId: () => 'bin',
      binaryPath: 'lan',
      downloadStore: store,
      fetchBinaryFile,
    });

    runtime.open('/remote/home');
    const download = runtime.startDownload(
      { name: 'photo.bin', size: 7 },
      '/remote/home',
      { scopeId: '', downloadDir: '/storage/emulated/0/Download' },
    );
    expect(download.message).toBeUndefined();

    await download.waitForDone();

    expect(fetchBinaryFile).toHaveBeenCalledWith(expect.objectContaining({
      remotePath: '/remote/home/photo.bin',
      totalBytes: 7,
    }));
    expect(store.complete).toHaveBeenCalledWith(expect.objectContaining({ totalBytes: 7 }));
    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'done',
      transferredBytes: 7,
    });
  });

  it('streams binary download progress into transfer state', async () => {
    const store = createDownloadStore();
    const fetchBinaryFile = vi.fn(async (options: { requestId: string; remotePath: string; destination: FileTransferDownloadDestination; signal: AbortSignal; onProgress: (progress: { receivedBytes: number; expectedBytes: number }) => void }) => {
      expect(options.signal.aborted).toBe(false);
      options.onProgress({ receivedBytes: 3, expectedBytes: 7 });
      store.persist({
        requestId: options.requestId,
        fileName: 'photo.bin',
        totalBytes: 7,
        chunksBase64: [],
        destination: options.destination,
      });
    });
    const runtime = createFileTransferSessionRuntime({
      now: () => 300,
      randomId: () => 'bin-progress',
      binaryPath: 'tailscale',
      downloadStore: store,
      fetchBinaryFile,
    });

    runtime.open('/remote/home');
    const download = runtime.startDownload(
      { name: 'photo.bin', size: 7 },
      '/remote/home',
      { scopeId: '', downloadDir: '/storage/emulated/0/Download' },
    );

    await download.waitForDone();

    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'done',
      transferredBytes: 7,
    });
  });

  it('aborts the binary download staging file when the fast path fails', async () => {
    const abort = vi.fn(async () => undefined);
    const store = createDownloadStore({ abort });
    const fetchBinaryFile = vi.fn(async () => {
      throw new Error('HTTP 500');
    });
    const runtime = createFileTransferSessionRuntime({
      now: () => 301,
      randomId: () => 'bin-abort',
      binaryPath: 'lan',
      downloadStore: store,
      fetchBinaryFile,
    });

    runtime.open('/remote/home', 'session-abort');
    const download = runtime.startDownload(
      { name: 'broken.bin', size: 7 },
      '/remote/home',
      {
        scopeId: 'session-abort',
        downloadDir: '/storage/emulated/0/Download/abort-path',
      },
    );

    await expect(download.waitForDone()).rejects.toThrow(/HTTP 500/i);
    expect(abort).toHaveBeenCalledWith({
      destination: expect.objectContaining({
        requestId: download.requestId,
        scopeId: 'session-abort',
        fileName: 'broken.bin',
        downloadDir: '/storage/emulated/0/Download/abort-path',
      }),
    });
    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'error',
      error: 'HTTP 500',
    });
  });

  it('aborts an in-flight binary download and settles its waiter on dispose', async () => {
    const abort = vi.fn(async () => undefined);
    const store = createDownloadStore({ abort });
    let capturedSignal: AbortSignal | undefined;
    const fetchBinaryFile = vi.fn(async (options: { signal: AbortSignal }) => {
      capturedSignal = options.signal;
      await new Promise<void>((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          reject(new DOMException('Binary download aborted', 'AbortError'));
        });
      });
    });
    const runtime = createFileTransferSessionRuntime({
      now: () => 302,
      randomId: () => 'bin-dispose',
      binaryPath: 'lan',
      downloadStore: store,
      fetchBinaryFile,
    });

    runtime.open('/remote/home', 'session-dispose');
    const download = runtime.startDownload(
      { name: 'slow.bin', size: 9 },
      '/remote/home',
      {
        scopeId: 'session-dispose',
        downloadDir: '/storage/emulated/0/Download/dispose-path',
      },
    );
    await Promise.resolve();
    expect(capturedSignal?.aborted).toBe(false);
    expect(await runtime.applyMessage({
      type: 'file-download-error',
      payload: { requestId: download.requestId, error: 'late mux failure' },
    })).toBe(false);
    expect(abort).not.toHaveBeenCalled();

    await runtime.dispose();

    expect(capturedSignal?.aborted).toBe(true);
    await expect(download.waitForDone()).rejects.toThrow(/file transfer session closed/i);
    expect(abort).toHaveBeenCalledWith({
      destination: expect.objectContaining({
        requestId: download.requestId,
        scopeId: 'session-dispose',
        fileName: 'slow.bin',
      }),
    });
    expect(runtime.getState().transfers[0]).toMatchObject({ status: 'error' });
  });

  it('keeps relay/rtc downloads on mux chunk fallback instead of invoking the direct HTTP fast path', async () => {
    const store = createDownloadStore();
    const fetchBinaryFile = vi.fn(async () => {
      throw new Error('direct HTTP fast path must not be used for relay/rtc');
    });
    const runtime = createFileTransferSessionRuntime({
      now: () => 211,
      randomId: () => 'rtc-gate',
      binaryPath: undefined,
      downloadStore: store,
      fetchBinaryFile,
    });

    runtime.open('/remote/home', 'session-rtc');
    const download = runtime.startDownload(
      { name: 'relay.bin', size: 3 },
      '/remote/home',
      {
        scopeId: 'session-rtc',
        downloadDir: '/storage/emulated/0/Download',
      },
    );

    expect(download.message?.type).toBe('file-download-request');
    expect(fetchBinaryFile).not.toHaveBeenCalled();

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: download.requestId,
        fileName: 'relay.bin',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'cmVs',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: download.requestId,
        fileName: 'relay.bin',
        totalBytes: 3,
      },
    });

    await download.waitForDone();
    expect(store.complete).toHaveBeenCalledTimes(1);
    expect(runtime.getState().transfers[0]).toMatchObject({ status: 'done' });
  });

  it('delegates the native download transaction to the request-bound store', async () => {
    const store = createDownloadStore();
    const runtime = createFileTransferSessionRuntime({
      now: () => 255,
      randomId: () => 'store',
      downloadStore: store,
    });

    runtime.open('/remote/home', 'session-a');
    const download = runtime.startDownload(
      { name: 'photo.png', size: 5 },
      '/remote/home',
      {
        scopeId: 'session-a',
        downloadDir: '/storage/emulated/0/Download/a',
      },
    );

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: download.requestId,
        fileName: 'photo.png',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'aW1hZ2U=',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: download.requestId,
        fileName: 'photo.png',
        totalBytes: 5,
      },
    });

    expect(store.persist).toHaveBeenCalledWith({
      requestId: download.requestId,
      fileName: 'photo.png',
      totalBytes: 5,
      chunksBase64: ['aW1hZ2U='],
      destination: expect.objectContaining({
        scopeId: 'session-a',
        targetPath: '/storage/emulated/0/Download/a/photo.png',
      }),
    });
    expect(store.complete).toHaveBeenCalledTimes(1);
    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'done',
      transferredBytes: 5,
    });
  });

  it('does not publish completion when the native store rejects final stat', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 256,
      randomId: () => 'stat',
      downloadStore: {
        createDestination: createDownloadStore().createDestination,
        persist: vi.fn().mockResolvedValue(undefined),
        complete: vi.fn().mockRejectedValue(new Error('final stat failed')),
        abort: vi.fn().mockResolvedValue(undefined),
      },
    });

    runtime.open('/remote/home', 'session-stat');
    const download = runtime.startDownload(
      { name: 'broken.bin', size: 3 },
      '/remote/home',
      {
        scopeId: 'session-stat',
        downloadDir: '/storage/emulated/0/Download/stat',
      },
    );

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: download.requestId,
        fileName: 'broken.bin',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'YWJj',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: download.requestId,
        fileName: 'broken.bin',
        totalBytes: 3,
      },
    });

    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'error',
      error: 'final stat failed',
    });
  });

  it('serializes duplicate completion and ignores a late completion after reopen', async () => {
    let releasePersist: (() => void) | undefined;
    const persist = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releasePersist = resolve;
        }),
    );
    const store = createDownloadStore({ persist });
    const runtime = createFileTransferSessionRuntime({
      now: () => 257,
      randomId: () => 'race',
      downloadStore: store,
    });

    runtime.open('/remote/home', 'session-old');
    const oldDownload = runtime.startDownload(
      { name: 'old.bin', size: 3 },
      '/remote/home',
      {
        scopeId: 'session-old',
        downloadDir: '/storage/emulated/0/Download/old',
      },
    );
    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: oldDownload.requestId,
        fileName: 'old.bin',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'b2xk',
      },
    });

    const firstComplete = runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: oldDownload.requestId,
        fileName: 'old.bin',
        totalBytes: 3,
      },
    });
    const duplicateComplete = runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: oldDownload.requestId,
        fileName: 'old.bin',
        totalBytes: 3,
      },
    });

    const oldDone = oldDownload.waitForDone();
    runtime.open('/remote/new', 'session-new');
    let oldDoneSettled = false;
    void oldDone.then(
      () => { oldDoneSettled = true; },
      () => { oldDoneSettled = true; },
    );
    await Promise.resolve();
    expect(oldDoneSettled).toBe(false);
    const newDownload = runtime.startDownload(
      { name: 'new.bin', size: 3 },
      '/remote/new',
      {
        scopeId: 'session-new',
        downloadDir: '/storage/emulated/0/Download/new',
      },
    );
    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: newDownload.requestId,
        fileName: 'new.bin',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'bmV3',
      },
    });

    releasePersist?.();
    await Promise.all([firstComplete, duplicateComplete]);
    await expect(oldDone).resolves.toBeUndefined();
    expect(store.persist).toHaveBeenCalledTimes(1);
    expect(store.persist).toHaveBeenCalledWith({
      requestId: oldDownload.requestId,
      fileName: 'old.bin',
      totalBytes: 3,
      chunksBase64: ['b2xk'],
      destination: expect.objectContaining({ scopeId: 'session-old' }),
    });
    expect(runtime.getState().transfers.find((item) => item.id === newDownload.requestId)).toMatchObject({
      status: 'transferring',
    });
    await expect(runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: oldDownload.requestId,
        fileName: 'old.bin',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'b2xk',
      },
    })).resolves.toBe(false);
    await expect(runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: oldDownload.requestId,
        fileName: 'old.bin',
        totalBytes: 3,
      },
    })).resolves.toBe(false);
  });

  it('rejects duplicate chunks and keeps out-of-order chunks ordered until completion', async () => {
    const store = createDownloadStore();
    const runtime = createFileTransferSessionRuntime({
      now: () => 258,
      randomId: () => 'order',
      downloadStore: store,
    });

    runtime.open('/remote/home', 'session-order');
    const download = runtime.startDownload(
      { name: 'ordered.bin', size: 6 },
      '/remote/home',
      {
        scopeId: 'session-order',
        downloadDir: '/storage/emulated/0/Download/order',
      },
    );
    const chunk = (chunkIndex: number, dataBase64: string) => runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: download.requestId,
        fileName: 'ordered.bin',
        chunkIndex,
        totalChunks: 2,
        dataBase64,
      },
    });

    await chunk(1, 'YmJi');
    await chunk(0, 'YWFh');
    await chunk(0, 'YWFh');
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: download.requestId,
        fileName: 'ordered.bin',
        totalBytes: 6,
      },
    });

    expect(store.persist).toHaveBeenCalledWith(expect.objectContaining({
      chunksBase64: ['YWFh', 'YmJi'],
    }));
    expect(store.persist).toHaveBeenCalledTimes(1);
    expect(runtime.getState().transfers[0]).toMatchObject({
      status: 'done',
      transferredBytes: 6,
    });
  });

  it('rejects invalid ACKs and never commits an upload without a byte receipt', async () => {
    const runtime = createFileTransferSessionRuntime();
    runtime.open('/');
    const { requestId } = runtime.startUpload({ name: 'x', size: 3 }, '/', 2);
    for (const [chunkIndex, totalChunks] of [[3, 2], [1, 5], [-1, 2], [0.5, 2]]) {
      expect(await runtime.applyMessage({ type: 'file-upload-progress',
        payload: { requestId, chunkIndex, totalChunks } })).toBe(false);
    }
    expect(runtime.getUploadResumeChunk(requestId)).toBe(0);
    await runtime.applyMessage({ type: 'file-upload-complete', payload: { requestId } } as never);
    expect(runtime.getState().transfers[0]?.status).toBe('error');
  });

  it('owns upload runtime truth independently from component state', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 300,
      randomId: () => 'zzzz',
    });

    runtime.open('/remote/home');
    const upload = runtime.startUpload({ name: 'c.txt', size: 8192 }, '/remote/home', 3);

    expect(upload.startMessage.payload.requestId).toBe('ful-300-zzzz-1');
    expect(runtime.getState().transfers[0]?.status).toBe('transferring');

    const firstProgress = upload.waitForProgress(1);
    await runtime.applyMessage({
      type: 'file-upload-progress',
      payload: {
        requestId: upload.requestId,
        chunkIndex: 1,
        totalChunks: 3,
      },
    });
    await expect(firstProgress).resolves.toBeUndefined();

    const secondProgress = upload.waitForProgress(2);
    await runtime.applyMessage({
      type: 'file-upload-progress',
      payload: {
        requestId: upload.requestId,
        chunkIndex: 2,
        totalChunks: 3,
      },
    });
    await expect(secondProgress).resolves.toBeUndefined();
    expect(runtime.getState().transfers[0]?.transferredBytes).toBe(2);

    const done = upload.waitForDone();
    await runtime.applyMessage({
      type: 'file-upload-complete',
      payload: { requestId: upload.requestId, filePath: '/remote/home/c.txt', bytes: 8192 },
    });
    await expect(done).resolves.toBeUndefined();
    expect(runtime.getState().transfers[0]?.status).toBe('done');
  });

  it('exposes the last acknowledged upload chunk as the resume point', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 320,
      randomId: () => 'rsme',
    });

    runtime.open('/remote/home');
    const upload = runtime.startUpload({ name: 'resume.bin', size: 3072 }, '/remote/home', 3);

    expect(upload.resumePolicy).toEqual({
      maxAttempts: FILE_TRANSFER_UPLOAD_RESUME_RETRY_LIMIT,
      delayMs: FILE_TRANSFER_UPLOAD_RESUME_RETRY_DELAY_MS,
      getResumeChunkIndex: expect.any(Function),
    });
    expect(upload.resumePolicy.getResumeChunkIndex()).toBe(0);
    expect(runtime.getUploadResumeChunk(upload.requestId)).toBe(0);

    await runtime.applyMessage({
      type: 'file-upload-progress',
      payload: {
        requestId: upload.requestId,
        chunkIndex: 1,
        totalChunks: 3,
      },
    });
    expect(runtime.getUploadResumeChunk(upload.requestId)).toBe(1);

    await runtime.applyMessage({
      type: 'file-upload-complete',
      payload: { requestId: upload.requestId, bytes: 3072, filePath: '/remote/home/resume.bin' },
    });
    expect(runtime.getUploadResumeChunk(upload.requestId)).toBe(3);
    expect(upload.resumePolicy.getResumeChunkIndex()).toBe(3);
    expect(runtime.getUploadResumeChunk('missing-upload')).toBeNull();
  });

  it('fails upload progress waiters when daemon returns an explicit upload error', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 310,
      randomId: () => 'err1',
    });

    runtime.open('/remote/home');
    const upload = runtime.startUpload({ name: 'broken.bin', size: 4096 }, '/remote/home', 2);
    const progress = upload.waitForProgress(1);

    await runtime.applyMessage({
      type: 'file-upload-error',
      payload: {
        requestId: upload.requestId,
        error: 'disk full',
      },
    });

    await expect(progress).rejects.toThrow(/disk full/);
    expect(runtime.getState().transfers[0]?.status).toBe('error');
  });

  it('owns markdown preview download independently from normal transfer progress', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 400,
      randomId: () => 'prev',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'README.md', size: 7 }, '/remote/home');

    expect(preview.requestId).toBe('fpv-400-prev');
    expect(runtime.getState().preview.loading).toBe(true);
    expect(runtime.getState().transfers).toHaveLength(0);

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'README.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'IyBUaXRsZQ==',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'README.md',
        totalBytes: 7,
      },
    });

    expect(runtime.getState().preview).toMatchObject({
      fileName: 'README.md',
      loading: false,
      text: '# Title',
      error: null,
    });
    expect(runtime.getState().transfers).toHaveLength(0);
  });

  it('decodes remote text preview chunks independently so padded base64 chunks still open', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 410,
      randomId: () => 'pad',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'note.md', size: 2 }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'note.md',
        chunkIndex: 0,
        totalChunks: 2,
        dataBase64: 'SA==',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'note.md',
        chunkIndex: 1,
        totalChunks: 2,
        dataBase64: 'aQ==',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'note.md',
        totalBytes: 2,
      },
    });

    expect(runtime.getState().preview).toMatchObject({
      fileName: 'note.md',
      loading: false,
      text: 'Hi',
      error: null,
    });
  });

  it('preserves a UTF-8 BOM in remote text previews', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 415,
      randomId: () => 'bom',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'bom.md', size: 10 }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'bom.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: '77u/IyBUaXRsZQ==',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'bom.md',
        totalBytes: 10,
      },
    });

    expect(runtime.getState().preview).toMatchObject({
      fileName: 'bom.md',
      loading: false,
      text: '\ufeff# Title',
      error: null,
    });
  });

  it('rejects incomplete remote text preview assemblies instead of publishing partial text', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 418,
      randomId: () => 'gap',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'gap.md', size: 2 }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'gap.md',
        chunkIndex: 1,
        totalChunks: 2,
        dataBase64: 'aQ==',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'gap.md',
        totalBytes: 2,
      },
    });

    expect(runtime.getState().preview.fileName).toBe('gap.md');
    expect(runtime.getState().preview.loading).toBe(false);
    expect(runtime.getState().preview.text).toBeNull();
    expect(runtime.getState().preview.error).toContain('incomplete text preview');
  });

  it('rejects remote text preview size mismatches before exposing editable text', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 419,
      randomId: () => 'size',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'size.md', size: 3 }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'size.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'aGk=',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'size.md',
        totalBytes: 3,
      },
    });

    expect(runtime.getState().preview.fileName).toBe('size.md');
    expect(runtime.getState().preview.loading).toBe(false);
    expect(runtime.getState().preview.text).toBeNull();
    expect(runtime.getState().preview.error).toContain('text preview size mismatch');
  });

  it('rejects invalid UTF-8 remote previews instead of producing replacement text', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 420,
      randomId: () => 'bad',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'broken.md', size: 1 }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'broken.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: '/w==',
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'broken.md',
        totalBytes: 1,
      },
    });

    expect(runtime.getState().preview.fileName).toBe('broken.md');
    expect(runtime.getState().preview.loading).toBe(false);
    expect(runtime.getState().preview.text).toBeNull();
    expect(runtime.getState().preview.error).toBeTruthy();
  });

  it('turns malformed base64 preview chunks into visible preview errors', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 425,
      randomId: () => 'b64',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'bad-base64.md', size: 1 }, '/remote/home');

    await expect(runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'bad-base64.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: '%',
      },
    })).resolves.toBe(true);

    expect(runtime.getState().preview.fileName).toBe('bad-base64.md');
    expect(runtime.getState().preview.loading).toBe(false);
    expect(runtime.getState().preview.text).toBeNull();
    expect(runtime.getState().preview.error).toContain('invalid text preview chunk 0');
  });

  it('rejects remote text preview chunks above the preview byte cap', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 430,
      randomId: () => 'huge',
    });
    const oversizedText = 'a'.repeat(512 * 1024 + 1);

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'grown.md', size: 1 }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'grown.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: Buffer.from(oversizedText, 'utf8').toString('base64'),
      },
    });

    expect(runtime.getState().preview.fileName).toBe('grown.md');
    expect(runtime.getState().preview.loading).toBe(false);
    expect(runtime.getState().preview.text).toBeNull();
    expect(runtime.getState().preview.error).toContain('512 KiB');
  });

  it('does not double count duplicate remote text preview chunks toward the byte cap', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 431,
      randomId: () => 'dup',
    });
    const text = 'a'.repeat(512 * 1024);
    const dataBase64 = Buffer.from(text, 'utf8').toString('base64');

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'duplicate.md', size: text.length }, '/remote/home');

    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'duplicate.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64,
      },
    });
    await runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'duplicate.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64,
      },
    });
    await runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'duplicate.md',
        totalBytes: text.length,
      },
    });

    expect(runtime.getState().preview.error).toBeNull();
    expect(runtime.getState().preview.text).toBe(text);
  });

  it('ignores late preview chunks after the preview is cleared', async () => {
    const runtime = createFileTransferSessionRuntime({
      now: () => 432,
      randomId: () => 'clear',
    });

    runtime.open('/remote/home');
    const preview = runtime.startPreview({ name: 'late.md', size: 4 }, '/remote/home');
    runtime.clearPreview();

    await expect(runtime.applyMessage({
      type: 'file-download-chunk',
      payload: {
        requestId: preview.requestId,
        fileName: 'late.md',
        chunkIndex: 0,
        totalChunks: 1,
        dataBase64: 'bGF0ZQ==',
      },
    })).resolves.toBe(false);
    await expect(runtime.applyMessage({
      type: 'file-download-complete',
      payload: {
        requestId: preview.requestId,
        fileName: 'late.md',
        totalBytes: 4,
      },
    })).resolves.toBe(false);

    expect(runtime.getState().preview).toMatchObject({
      requestId: null,
      fileName: null,
      loading: false,
      text: null,
      error: null,
    });
  });
});
