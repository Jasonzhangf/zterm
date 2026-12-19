// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createImagePasteWaiterRuntime, sendImagePasteRuntime } from './session-context-transfer-runtime';
import type { FileTransferMessage } from '../lib/file-transfer-message-runtime';
import type { BridgeTransportSocket } from '../lib/traversal/types';
import type { Session } from '../lib/types';

const native = vi.hoisted(() => ({ capable: false, upload: vi.fn(async () => ({ ok: true, error: '' })) }));
vi.mock('../lib/dagpipe-native-client', () => ({
  isDagpipeNativeCapable: () => native.capable,
  runDagpipePhase3Upload: native.upload,
  runDagpipePhase3Attachment: vi.fn(),
  runDagpipePhase3Screenshot: vi.fn(),
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); native.capable = false; native.upload.mockReset(); });

function harness(runtime = createImagePasteWaiterRuntime()) {
  const ws = { readyState: WebSocket.OPEN, bufferedAmount: 0 } as BridgeTransportSocket;
  const handlers = new Set<(message: FileTransferMessage) => void>();
  const frames: any[] = [];
  const emit = (message: FileTransferMessage) => handlers.forEach((handler) => handler(message));
  let autoComplete = true;
  let autoPaste = true;
  const ensureSessionReadyForPaste = vi.fn(async () => { throw new Error('terminal channel must not be touched'); });
  const readTargetSocket = vi.fn(() => ws);
  const options = {
    sessionId: 'control',
    sessions: [{ id: 'control', sessionName: '__zterm_stream_control__' } as Session],
    file: new File([new Uint8Array(4)], 'image.png', { type: 'image/png' }),
    pasteTarget: { kind: 'remote-window' as const, streamId: 'stream', targetId: 'window' },
    imagePasteWaiterRuntime: runtime,
    imagePasteResultTimeoutMs: 50,
    ensureSessionReadyForPaste,
    readTargetSocket,
    subscribeFileTransferMessages(handler: (message: FileTransferMessage) => void) {
      handlers.add(handler);
      return () => { handlers.delete(handler); };
    },
    sendSocketPayload: vi.fn((_sid: string, _ws: BridgeTransportSocket, data: string | ArrayBuffer) => {
      const frame = JSON.parse(data as string);
      expect(frame.type).toBe('mux-target-message');
      const message = frame.payload.message;
      frames.push(message);
      const requestId = message.payload.requestId;
      if (message.type === 'file-upload-chunk') emit({ type: 'file-upload-progress', payload: { requestId, chunkIndex: message.payload.chunkIndex + 1, totalChunks: 1 } });
      if (message.type === 'file-upload-end' && autoComplete) emit({ type: 'file-upload-complete', payload: { requestId, filePath: '/staged', bytes: 4 } });
      if (message.type === 'paste-image-from-upload' && autoPaste) runtime.handleTargetReceipt(ws, { type: 'image-pasted', payload: { requestId, bytes: 4 } });
    }),
  };
  return { options, ws, runtime, frames, handlers, emit, set autoComplete(value: boolean) { autoComplete = value; }, set autoPaste(value: boolean) { autoPaste = value; } };
}

async function waitForFrame(h: ReturnType<typeof harness>, type: string) {
  await vi.waitFor(() => expect(h.frames.some((message) => message.type === type)).toBe(true), { interval: 1 });
  return h.frames.find((message) => message.type === type);
}

describe('target image paste lifecycle', () => {
  it('waits for upload completion before paste and accepts a synchronous matching paste receipt', async () => {
    const h = harness();
    h.autoComplete = false;
    const result = sendImagePasteRuntime(h.options);
    const end = await waitForFrame(h, 'file-upload-end');
    expect(h.frames.some((message) => message.type === 'paste-image-from-upload')).toBe(false);
    h.emit({ type: 'file-upload-complete', payload: { requestId: 'another-upload', filePath: '/other', bytes: 4 } });
    await Promise.resolve();
    expect(h.frames.some((message) => message.type === 'paste-image-from-upload')).toBe(false);
    h.emit({ type: 'file-upload-complete', payload: { requestId: end.payload.requestId, filePath: '/staged', bytes: 4 } });
    await result;
    expect(h.options.ensureSessionReadyForPaste).not.toHaveBeenCalled();
    expect(h.handlers.size).toBe(0);
  });

  it('rejects overlapping images on one physical target and isolates errors across targets', async () => {
    const a = harness();
    const b = harness(a.runtime);
    a.autoPaste = b.autoPaste = false;
    const first = sendImagePasteRuntime(a.options);
    const second = sendImagePasteRuntime(b.options);
    const failure = expect(first).rejects.toThrow('media failed');
    const sentA = await waitForFrame(a, 'paste-image-from-upload');
    const sentB = await waitForFrame(b, 'paste-image-from-upload');
    await expect(sendImagePasteRuntime({ ...a.options, sessionId: 'another-tab' })).rejects.toThrow('already in progress');
    expect(a.frames.filter((message) => message.type === 'file-upload-start')).toHaveLength(1);
    expect(a.runtime.handleTargetReceipt(b.ws, { type: 'image-pasted', payload: { requestId: sentA.payload.requestId, bytes: 4 } })).toBe(false);
    a.runtime.handleTargetReceipt(a.ws, { type: 'error', payload: { code: 'paste_image_failed', message: 'media failed' } });
    await failure;
    a.runtime.handleTargetReceipt(b.ws, { type: 'image-pasted', payload: { requestId: sentB.payload.requestId, bytes: 4 } });
    await second;
    expect(a.handlers.size + b.handlers.size).toBe(0);
  });

  it('closes an upload on timeout, removes listeners, and rejects reuse vulnerable to a late uncorrelated error', async () => {
    const h = harness();
    h.autoPaste = false;
    const result = sendImagePasteRuntime(h.options);
    const failure = expect(result).rejects.toThrow('image paste result timeout');
    await waitForFrame(h, 'paste-image-from-upload');
    await failure;
    expect(h.handlers.size).toBe(0);
    expect(h.runtime.handleTargetReceipt(h.ws, { type: 'error', payload: { code: 'paste_image_failed', message: 'late failure' } })).toBe(false);
    await expect(sendImagePasteRuntime(h.options)).rejects.toThrow('new target connection is required');
    const recovered = harness(h.runtime);
    await sendImagePasteRuntime(recovered.options);
    expect(recovered.handlers.size).toBe(0);
  });

  it('stops after a correlated upload error and does not send a paste request', async () => {
    const h = harness();
    h.autoComplete = false;
    const result = sendImagePasteRuntime(h.options);
    const failure = expect(result).rejects.toThrow('disk full');
    const end = await waitForFrame(h, 'file-upload-end');
    h.emit({ type: 'file-upload-error', payload: { requestId: end.payload.requestId, error: 'disk full' } });
    await failure;
    expect(h.frames.some((message) => message.type === 'paste-image-from-upload')).toBe(false);
    expect(h.handlers.size).toBe(0);
  });

  it('does not send the paste request on a replaced target transport', async () => {
    const h = harness();
    h.autoComplete = false;
    const result = sendImagePasteRuntime(h.options);
    const failure = expect(result).rejects.toThrow('target connection changed');
    const end = await waitForFrame(h, 'file-upload-end');
    h.options.readTargetSocket.mockReturnValue({ ...h.ws } as BridgeTransportSocket);
    h.emit({ type: 'file-upload-complete', payload: { requestId: end.payload.requestId, filePath: '/staged', bytes: 4 } });
    await failure;
    expect(h.frames.some((message) => message.type === 'paste-image-from-upload')).toBe(false);
    expect(h.handlers.size).toBe(0);
  });

  it('runs the native gate before HTTP or mux dispatch and preserves its rejection', async () => {
    const h = harness();
    native.capable = true;
    native.upload.mockResolvedValue({ ok: false, error: 'native upload denied' });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    h.options.sessions[0]!.bridgeHost = '127.0.0.1';
    h.options.sessions[0]!.bridgePort = 3333;
    await expect(sendImagePasteRuntime(h.options)).rejects.toThrow('native upload denied');
    expect(fetch).not.toHaveBeenCalled();
    expect(h.options.sendSocketPayload).not.toHaveBeenCalled();
    expect(h.handlers.size).toBe(0);
  });

  it('does not start the paste timeout before upload completes so slow cellular uploads do not poison the target socket', async () => {
    const h = harness();
    h.autoComplete = false;
    h.options.imagePasteResultTimeoutMs = 30;
    const result = sendImagePasteRuntime(h.options);
    const end = await waitForFrame(h, 'file-upload-end');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(h.frames.some((message) => message.type === 'paste-image-from-upload')).toBe(false);
    h.emit({ type: 'file-upload-complete', payload: { requestId: end.payload.requestId, filePath: '/staged', bytes: 4 } });
    await result;
    expect(h.handlers.size).toBe(0);
    h.autoComplete = true;
    await sendImagePasteRuntime(h.options);
  });

  it('skips direct HTTP upload on rtc-direct/rtc-relay routes and uses WebSocket target upload immediately', async () => {
    const h = harness();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    h.options.sessions[0]!.bridgeHost = '192.168.0.3';
    h.options.sessions[0]!.bridgePort = 3333;
    h.options.sessions[0]!.resolvedPath = 'rtc-direct';
    await sendImagePasteRuntime(h.options);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.frames.some((message) => message.type === 'paste-image-from-upload')).toBe(true);
  });
});
