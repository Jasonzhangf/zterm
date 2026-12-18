// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import {
  createImagePasteWaiterRuntime,
  ensureSessionReadyForPasteRuntime,
  sendFileAttachRuntime,
  sendImagePasteRuntime,
} from './session-context-transfer-runtime';

vi.mock('../lib/dagpipe-native-client', () => ({
  isDagpipeNativeCapable: () => false,
  runDagpipePhase3Attachment: async () => ({ ok: true, outputs: {} }),
  runDagpipePhase3Screenshot: async () => ({ ok: true, outputs: {} }),
  runDagpipePhase3Upload: async () => ({ ok: true, outputs: {} }),
}));

function makeFile(name: string, size: number, type = 'image/png') {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    bytes[index] = index % 251;
  }
  return new File([bytes], name, { type });
}

function createUploadAckRuntime() {
  const handlers = new Set<(message: any) => void>();
  let latestRequestId = 'any';
  return {
    subscribe(handler: (message: any) => void) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    captureSentPayload(payload: unknown) {
      if (typeof payload !== 'string') return;
      try {
        const frame = JSON.parse(payload);
        const parsed = frame.type === 'mux-target-message' ? frame.payload.message : frame;
        if (parsed?.type === 'file-upload-start' && typeof parsed?.payload?.requestId === 'string') {
          latestRequestId = parsed.payload.requestId;
        }
      } catch {
        // ignore non-JSON
      }
    },
    progress(chunkCount: number) {
      handlers.forEach((handler) => handler({
        type: 'file-upload-progress',
        payload: { requestId: latestRequestId, chunkIndex: chunkCount, totalChunks: chunkCount },
      }));
    },
    complete() {
      handlers.forEach((handler) => handler({
        type: 'file-upload-complete',
        payload: { requestId: latestRequestId, filePath: '/staged', bytes: 0 },
      }));
    },
    finishAll() {
      this.progress(1);
      this.complete();
    },
  };
}

function finishUploadSoon(uploadAcks: ReturnType<typeof createUploadAckRuntime>, chunks = 1) {
  setTimeout(() => {
    uploadAcks.progress(chunks);
    uploadAcks.complete();
  }, 0);
}

describe('session-context-transfer-runtime', () => {
  it('waits for paste readiness through client.daemon_connection without raw socket fallback', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;

    await expect(ensureSessionReadyForPasteRuntime({
      sessionId: 'session-1',
      timeoutMs: 10,
      sessions: [{ id: 'session-1', state: 'connected' } as any],
      daemonConnection: {
        readSessionResource: vi.fn(() => ({ socket: ws } as any)),
        readSessionSocket: vi.fn(() => ws),
        readOpenTargetSocket: vi.fn(() => ws),
        readOpenSessionSocket: vi.fn(() => ws),
        sendSessionMessage: vi.fn(),
        sendSessionRaw: vi.fn(),
      },
    })).resolves.toBe(ws);
  });

  it('rejects zero-byte image files before opening an upload wire', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const sendSocketPayload = vi.fn();
    const imagePasteWaiterRuntime = {
      wait: vi.fn(async () => undefined),
      resolve: vi.fn(),
      reject: vi.fn(),
      dispose: vi.fn(),
    } as any;

    await expect(sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('empty.png', 0),
      imagePasteWaiterRuntime,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: vi.fn(() => () => {}),
      sendSocketPayload,
    })).rejects.toThrow('Image must contain at least 1 byte');

    expect(sendSocketPayload).not.toHaveBeenCalled();
  });

  it('chunks image paste binary payloads so RTC relay does not send one oversized datachannel frame', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const uploadAcks = createUploadAckRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => uploadAcks.captureSentPayload(data));
    const imagePasteWaiterRuntime = {
      wait: vi.fn(async () => undefined),
      resolve: vi.fn(),
      reject: vi.fn(),
      dispose: vi.fn(),
    } as any;
    finishUploadSoon(uploadAcks, 5);

    await sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('proof.png', 70000),
      imagePasteWaiterRuntime,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: uploadAcks.subscribe,
      sendSocketPayload,
    });

    const wireFrames = sendSocketPayload.mock.calls
      .map((call) => call[2])
      .filter((payload) => typeof payload === 'string')
      .map((payload) => JSON.parse(payload as string));

    expect(wireFrames.filter((frame) => frame.type === 'file-upload-chunk')).toHaveLength(5);
    expect(wireFrames.map((frame) => frame.type)).toEqual([
      'file-upload-start',
      'file-upload-chunk',
      'file-upload-chunk',
      'file-upload-chunk',
      'file-upload-chunk',
      'file-upload-chunk',
      'file-upload-end',
      'paste-image-from-upload',
    ]);
    expect(JSON.parse(sendSocketPayload.mock.calls[0][2] as string)).toMatchObject({
      type: 'file-upload-start',
      payload: {
        fileSize: 70000,
        chunkCount: 5,
        pasteImage: {
          name: 'proof.png',
          mimeType: 'image/png',
          byteLength: 70000,
          pasteSequence: '\x16',
        },
      },
    });
  });

  it('accepts an open transfer transport even while the projected session state is still recovering', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;

    await expect(ensureSessionReadyForPasteRuntime({
      sessionId: 'session-1',
      timeoutMs: 10,
      sessions: [{ id: 'session-1', state: 'reconnecting' } as any],
      daemonConnection: {
        readOpenSessionSocket: vi.fn(() => ws),
      } as any,
    })).resolves.toBe(ws);
  });

  it('requests one bounded reconnect when transfer transport is unavailable and waits for recovery', async () => {
    const closedSocket = { readyState: WebSocket.CLOSED } as any;
    const openSocket = { readyState: WebSocket.OPEN } as any;
    let sockets = [closedSocket, closedSocket, openSocket];
    const requestReconnect = vi.fn();

    await expect(ensureSessionReadyForPasteRuntime({
      sessionId: 'session-1',
      timeoutMs: 300,
      sessions: [{ id: 'session-1', state: 'disconnected' } as any],
      daemonConnection: {
        readSessionResource: () => ({
          sessionId: 'session-1',
          terminalSocket: closedSocket,
          socket: closedSocket,
          channel: null,
        }),
        readOpenSessionSocket: vi.fn(() => sockets.shift() || openSocket),
      } as any,
      requestReconnect,
    })).resolves.toBe(openSocket);

    expect(requestReconnect).toHaveBeenCalledTimes(1);
    expect(requestReconnect).toHaveBeenCalledWith(
      'session-1',
      'transfer transport unavailable',
    );
  });

  it('reopens the terminal mux channel instead of rebuilding transport when the physical target socket is open', async () => {
    const physicalSocket = { readyState: WebSocket.OPEN } as any;
    let throwClosedChannel = true;
    const requestReopen = vi.fn((_sessionId: string, _reason: string) => {
      throwClosedChannel = false;
    });
    const requestReconnect = vi.fn();

    await expect(ensureSessionReadyForPasteRuntime({
      sessionId: 'session-1',
      timeoutMs: 300,
      sessions: [{ id: 'session-1', state: 'disconnected' } as any],
      daemonConnection: {
        readSessionResource: () => ({
          sessionId: 'session-1',
          terminalSocket: physicalSocket,
          socket: physicalSocket,
          channel: { state: 'closed' },
        }),
        readOpenSessionSocket: () => {
          if (throwClosedChannel) {
            throw new Error('image paste requires an open terminal mux channel');
          }
          return physicalSocket;
        },
      } as any,
      requestReopen,
      requestReconnect,
    })).resolves.toBe(physicalSocket);

    expect(requestReopen).toHaveBeenCalledTimes(1);
    expect(requestReopen).toHaveBeenCalledWith(
      'session-1',
      'transfer terminal channel unavailable',
    );
    expect(requestReconnect).not.toHaveBeenCalled();
  });

  it('serializes remote-window paste target without terminal Ctrl+V sequence', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const uploadAcks = createUploadAckRuntime();
    const imagePasteWaiterRuntime = createImagePasteWaiterRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => {
      uploadAcks.captureSentPayload(data);
      const message = JSON.parse(data).payload.message;
      if (message.type === 'paste-image-from-upload') imagePasteWaiterRuntime.handleTargetReceipt(ws, {
        type: 'image-pasted', payload: { requestId: message.payload.requestId, bytes: 4 },
      });
    });
    finishUploadSoon(uploadAcks);

    await sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('proof.png', 4),
      pasteTarget: {
        kind: 'remote-window',
        streamId: 'stream-1',
        targetId: 'target-1',
      },
      imagePasteWaiterRuntime,
      readTargetSocket: () => ws,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: uploadAcks.subscribe,
      sendSocketPayload,
    });

    const startFrame = JSON.parse(sendSocketPayload.mock.calls[0][2] as string).payload.message;
    expect(startFrame).toMatchObject({
      type: 'file-upload-start',
      payload: {
        fileSize: 4,
        chunkCount: 1,
        pasteImage: {
          name: 'proof.png',
          mimeType: 'image/png',
          byteLength: 4,
          pasteTarget: {
            kind: 'remote-window',
            streamId: 'stream-1',
            targetId: 'target-1',
          },
        },
      },
    });
    expect(startFrame.payload.pasteSequence).toBeUndefined();
  });

  it('rejects when the daemon reports a paste failure instead of resolving after wire send', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const uploadAcks = createUploadAckRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => uploadAcks.captureSentPayload(data));
    let rejectImagePaste!: (error: Error) => void;
    const imagePasteResult = new Promise<void>((_resolve, reject) => {
      rejectImagePaste = reject;
    });
    imagePasteResult.catch(() => {});
    const imagePasteWaiterRuntime = {
      wait: vi.fn(() => imagePasteResult),
      resolve: vi.fn(),
      reject: vi.fn(),
      dispose: vi.fn(),
    } as any;
    finishUploadSoon(uploadAcks);

    const pending = sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('proof.png', 4),
      imagePasteWaiterRuntime,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: uploadAcks.subscribe,
      sendSocketPayload,
    });
    setTimeout(() => rejectImagePaste(new Error('Failed to paste image: sips failed')), 0);

    await expect(pending).rejects.toThrow('Failed to paste image: sips failed');
  });

  it('rejects when the Herdr backend explicitly rejects file transfer', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const uploadAcks = createUploadAckRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => uploadAcks.captureSentPayload(data));
    let rejectImagePaste!: (error: Error) => void;
    const imagePasteResult = new Promise<void>((_resolve, reject) => {
      rejectImagePaste = reject;
    });
    imagePasteResult.catch(() => {});
    const imagePasteWaiterRuntime = {
      wait: vi.fn(() => imagePasteResult),
      resolve: vi.fn(),
      reject: vi.fn(),
      dispose: vi.fn(),
    } as any;
    finishUploadSoon(uploadAcks);

    const pending = sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('proof.png', 4),
      imagePasteWaiterRuntime,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: uploadAcks.subscribe,
      sendSocketPayload,
    });
    setTimeout(() => rejectImagePaste(
      new Error('paste image is not supported by the Herdr single-session terminal surface'),
    ), 0);

    await expect(pending).rejects.toThrow('Herdr single-session');
  });

  it('rejects with an explicit timeout when the daemon never returns image-pasted', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const uploadAcks = createUploadAckRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => uploadAcks.captureSentPayload(data));
    const imagePasteWaiterRuntime = createImagePasteWaiterRuntime();
    finishUploadSoon(uploadAcks);

    await expect(sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('proof.png', 4),
      imagePasteWaiterRuntime,
      imagePasteResultTimeoutMs: 5,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: uploadAcks.subscribe,
      sendSocketPayload,
    })).rejects.toThrow('image paste result timeout');
  });

  it('waiter store resolves and rejects only the currently pending image paste', async () => {
    const imagePasteWaiterRuntime = createImagePasteWaiterRuntime();
    const pending = imagePasteWaiterRuntime.wait('session-1', 1000);
    setTimeout(() => imagePasteWaiterRuntime.resolve('session-1'), 0);
    await pending;

    const rejected = imagePasteWaiterRuntime.wait('session-1', 1000);
    setTimeout(() => imagePasteWaiterRuntime.reject('session-1', 'daemon rejected'), 0);
    await expect(rejected).rejects.toThrow('daemon rejected');
  });

  it('chunks file attach binary payloads through the same transfer path', async () => {
    const ws = { readyState: WebSocket.OPEN } as any;
    const sendSocketPayload = vi.fn();

    await sendFileAttachRuntime({
      sessionId: 'session-1',
      file: makeFile('archive.bin', 50000, 'application/octet-stream'),
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      sendSocketPayload,
    });

    const binaryFrames = sendSocketPayload.mock.calls
      .map((call) => call[2])
      .filter((payload) => payload instanceof ArrayBuffer) as ArrayBuffer[];

    expect(binaryFrames.length).toBeGreaterThan(1);
    expect(binaryFrames.every((frame) => frame.byteLength <= 16 * 1024)).toBe(true);
    expect(binaryFrames.reduce((total, frame) => total + frame.byteLength, 0)).toBe(50000);
  });

  it('forwards clipboardOnly flag in file-upload-start pasteImage metadata', async () => {
    const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0 } as any;
    const sentPayloads: string[] = [];
    const uploadAcks = createUploadAckRuntime();
    finishUploadSoon(uploadAcks, 1);
    const imagePasteWaiterRuntime = createImagePasteWaiterRuntime();

    const pending = sendImagePasteRuntime({
      sessionId: 'session-1',
      file: makeFile('clipboard.txt', 16, 'text/plain'),
      clipboardOnly: true,
      imagePasteWaiterRuntime,
      readTargetSocket: () => ws,
      imagePasteResultTimeoutMs: 1000,
      ensureSessionReadyForPaste: vi.fn(async () => ws),
      subscribeFileTransferMessages: uploadAcks.subscribe,
      sendSocketPayload: (_sid, _ws, data) => {
        uploadAcks.captureSentPayload(data);
        if (typeof data === 'string') {
          sentPayloads.push(data);
          const parsed = JSON.parse(data).payload.message;
          if (parsed.type === 'paste-image-from-upload') {
            imagePasteWaiterRuntime.handleTargetReceipt(ws, {
              type: 'image-pasted', payload: { requestId: parsed.payload.requestId, bytes: 16 },
            });
          }
        }
      },
    });
    await pending;

    const startMsg = sentPayloads
      .map((raw) => JSON.parse(raw).payload.message)
      .find((msg) => msg.type === 'file-upload-start');
    expect(startMsg?.payload?.pasteImage?.clipboardOnly).toBe(true);
    expect(startMsg?.payload?.pasteImage?.mimeType).toBe('text/plain');
  });

  it('falls back to WebSocket upload when HTTP remote-transfer returns 404', async () => {
    const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0 } as any;
    const uploadAcks = createUploadAckRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => uploadAcks.captureSentPayload(data));
    const imagePasteWaiterRuntime = {
      wait: vi.fn(async () => undefined),
      resolve: vi.fn(),
      reject: vi.fn(),
      dispose: vi.fn(),
    } as any;
    finishUploadSoon(uploadAcks, 1);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Not Found', { status: 404 }),
    );
    try {
      await sendImagePasteRuntime({
        sessionId: 'session-1',
        file: makeFile('fallback.png', 32),
        sessions: [{ id: 'session-1', bridgeHost: '192.168.0.3', bridgePort: 3333, sessionName: 'main', resolvedPath: 'lan' } as any],
        imagePasteWaiterRuntime,
        ensureSessionReadyForPaste: vi.fn(async () => ws),
        subscribeFileTransferMessages: uploadAcks.subscribe,
        sendSocketPayload,
      });
    } finally {
      fetchSpy.mockRestore();
    }

    expect(sendSocketPayload).toHaveBeenCalled();
  });

  it('uploads >512KiB images via 512KiB resumable HTTP chunks without falling back to WebSocket', async () => {
    const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0 } as any;
    const sendSocketPayload = vi.fn();
    const totalBytes = 1_200_000;
    const seenUrls: URL[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      seenUrls.push(url);
      const uploadId = url.searchParams.get('uploadId')!;
      const isFinal = url.searchParams.get('final') === '1';
      if (!isFinal) {
        return Response.json({ ok: true, uploadId, complete: false });
      }
      return Response.json({
        ok: true,
        complete: true,
        uploadId,
        bytes: totalBytes,
        filePath: '/staged/chunked.png',
      });
    });

    try {
      await sendImagePasteRuntime({
        sessionId: 'session-1',
        file: makeFile('chunked.png', totalBytes),
        sessions: [{ id: 'session-1', bridgeHost: '192.168.0.3', bridgePort: 3333, sessionName: 'main', resolvedPath: 'lan' } as any],
        imagePasteWaiterRuntime: createImagePasteWaiterRuntime(),
        ensureSessionReadyForPaste: vi.fn(async () => ws),
        subscribeFileTransferMessages: () => () => {},
        sendSocketPayload,
      });
    } finally {
      fetchSpy.mockRestore();
    }

    expect(sendSocketPayload).not.toHaveBeenCalled();
    expect(seenUrls.map((u) => [u.searchParams.get('offset'), u.searchParams.get('final')])).toEqual([
      ['0', '0'],
      ['524288', '0'],
      ['1048576', '1'],
    ]);
  });

  it('resumes HTTP upload from persisted partial bytes when first request aborts after partial write', async () => {
    const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0 } as any;
    const sendSocketPayload = vi.fn();
    const totalBytes = 400_000;
    const requests: string[] = [];
    let attempt = 0;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      requests.push(`${url.pathname}?offset=${url.searchParams.get('offset')}&final=${url.searchParams.get('final')}`);
      if (url.pathname.endsWith('/status')) {
        return Response.json({ ok: true, receivedBytes: 262_144 });
      }
      attempt += 1;
      if (attempt === 1) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      return Response.json({
        ok: true,
        complete: true,
        uploadId: url.searchParams.get('uploadId'),
        bytes: totalBytes,
        filePath: '/staged/resumed.png',
      });
    });

    try {
      await sendImagePasteRuntime({
        sessionId: 'session-1',
        file: makeFile('resumed.png', totalBytes),
        sessions: [{ id: 'session-1', bridgeHost: '192.168.0.3', bridgePort: 3333, sessionName: 'main', resolvedPath: 'lan' } as any],
        imagePasteWaiterRuntime: createImagePasteWaiterRuntime(),
        ensureSessionReadyForPaste: vi.fn(async () => ws),
        subscribeFileTransferMessages: () => () => {},
        sendSocketPayload,
      });
    } finally {
      fetchSpy.mockRestore();
    }

    expect(sendSocketPayload).not.toHaveBeenCalled();
    expect(requests).toEqual([
      '/api/v1/remote-transfer?offset=null&final=null',
      '/api/v1/remote-transfer/status?offset=null&final=null',
      '/api/v1/remote-transfer?offset=262144&final=1',
    ]);
  });

  it('falls back to WebSocket immediately when first HTTP request fails and status probe fails', async () => {
    const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0 } as any;
    const uploadAcks = createUploadAckRuntime();
    const sendSocketPayload = vi.fn((_sid, _ws, data) => uploadAcks.captureSentPayload(data));
    const imagePasteWaiterRuntime = {
      wait: vi.fn(async () => undefined),
      resolve: vi.fn(),
      reject: vi.fn(),
      dispose: vi.fn(),
    } as any;
    finishUploadSoon(uploadAcks, 1);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network unreachable'));
    try {
      await sendImagePasteRuntime({
        sessionId: 'session-1',
        file: makeFile('unreachable.png', 32),
        sessions: [{ id: 'session-1', bridgeHost: '192.168.0.3', bridgePort: 3333, sessionName: 'main', resolvedPath: 'lan' } as any],
        imagePasteWaiterRuntime,
        ensureSessionReadyForPaste: vi.fn(async () => ws),
        subscribeFileTransferMessages: uploadAcks.subscribe,
        sendSocketPayload,
      });
    } finally {
      fetchSpy.mockRestore();
    }

    expect(sendSocketPayload).toHaveBeenCalled();
  });
});
