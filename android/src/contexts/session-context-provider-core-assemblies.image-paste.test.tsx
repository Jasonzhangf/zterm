// @vitest-environment jsdom

import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider, useSession } from './SessionContext';
import { RemoteWindowQuickBar } from '../components/terminal/TerminalQuickBar';
import type { Host } from '../lib/types';
import { isTerminalMuxClientFrame } from '@zterm/shared/protocol';

const pasteTarget = {
  kind: 'remote-window' as const,
  streamId: 'tablet-stream',
  targetId: 'app-window-42',
  pasteShortcut: 'cmd+v' as const,
};
const host = {
  id: 'tablet-host', name: 'test host', createdAt: 1,
  bridgeHost: '127.0.0.1', bridgePort: 3333,
  sessionName: '__zterm_stream_control__', authType: 'password', tags: [], pinned: false,
} satisfies Host;

// A protocol peer with no terminal channels, matching a stream-control session.
class TargetOnlyPeer {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: TargetOnlyPeer[] = [];
  readyState = 0;
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: any[] = [];
  pasteRequestId: string | null = null;
  target(message: unknown) { this.emit({ type: 'mux-target-message', payload: { message } }); }
  constructor(readonly url: string) { TargetOnlyPeer.instances.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  emit(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent); }
  send(raw: string) {
    const frame = JSON.parse(raw);
    this.sent.push(frame);
    if (frame.type === 'mux-hello') {
      this.emit({ type: 'mux-ready', payload: { version: 1, capabilities: {
        version: 1, channelEnvelope: true, targetMessages: true, boundedBodyScheduler: true,
      } } });
    }
    if (frame.type === 'mux-target-message') {
      expect(isTerminalMuxClientFrame(frame)).toBe(true);
      const message = frame.payload.message;
      const requestId = message.payload.requestId;
      if (message.type === 'file-upload-chunk') {
        this.target({ type: 'file-upload-progress', payload: { requestId, chunkIndex: message.payload.chunkIndex + 1, totalChunks: 1 } });
      }
      if (message.type === 'file-upload-end') {
        this.target({ type: 'file-upload-complete', payload: { requestId, bytes: 4, filePath: '/staged/proof.png' } });
      }
      if (message.type === 'paste-image-from-upload') this.pasteRequestId = requestId;
    }
  }
  close() { this.readyState = 3; this.onclose?.(); }
}

function ToolbarConsumer() {
  const { createSession, state, sendImagePaste } = useSession();
  useEffect(() => { createSession(host, { sessionId: 'tablet-control' }); }, [createSession]);
  return <>
    <div data-testid="connection-state">{state.sessions[0]?.state}</div>
    <RemoteWindowQuickBar
      activeSessionId="tablet-control"
      onImagePaste={(id, file, options) => sendImagePaste(id, file, { ...options, pasteTarget })}
    />
  </>;
}

describe('tablet toolbar target-only image paste through SessionProvider', () => {
  beforeEach(() => {
    TargetOnlyPeer.instances = [];
    localStorage.clear();
    vi.stubGlobal('WebSocket', TargetOnlyPeer);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Not Found', { status: 404 })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function pickImage() {
    render(<SessionProvider><ToolbarConsumer /></SessionProvider>);
    await waitFor(() => expect(TargetOnlyPeer.instances.length).toBeGreaterThan(0));
    const peer = TargetOnlyPeer.instances[0]!;
    act(() => peer.open());
    await waitFor(() => expect(screen.getByTestId('connection-state').textContent).toBe('connected'));
    fireEvent.click(screen.getByTestId('remote-window-quickbar-image'));
    fireEvent.change(screen.getByTestId('remote-window-quickbar-image-input'), {
      target: { files: [new File([new Uint8Array([137, 80, 78, 71])], 'proof.png', { type: 'image/png' })] },
    });
    return peer;
  }

  it('keeps uploading after upload ACK and resolves only the exact daemon paste receipt', async () => {
    const peer = await pickImage();
    await waitFor(() => expect(peer.pasteRequestId).toEqual(expect.any(String)));
    const uploads = peer.sent.filter((frame) => frame.type === 'mux-target-message').map((frame) => frame.payload.message);
    expect(uploads.map((message) => message.type)).toEqual(['file-upload-start', 'file-upload-chunk', 'file-upload-end', 'paste-image-from-upload']);
    expect(uploads[0].payload.pasteImage.pasteTarget).toEqual(pasteTarget);
    expect(uploads.every((message) => message.payload.requestId === peer.pasteRequestId)).toBe(true);
    expect(peer.sent.some((frame) => frame.type.startsWith('mux-channel-'))).toBe(false);
    expect(screen.queryByText('图片已粘贴')).toBeNull();
    act(() => peer.target({ type: 'image-pasted', payload: { requestId: 'other-upload', bytes: 4 } }));
    expect(screen.queryByText('图片已粘贴')).toBeNull();
    act(() => peer.target({ type: 'image-pasted', payload: { requestId: peer.pasteRequestId, bytes: 4 } }));
    await waitFor(() => expect(screen.getByText('图片已粘贴')).toBeTruthy());
  });

  it('shows the actual uncorrelated daemon paste error without claiming success', async () => {
    const peer = await pickImage();
    await waitFor(() => expect(peer.pasteRequestId).toEqual(expect.any(String)));
    act(() => peer.target({ type: 'error', payload: { code: 'paste_image_failed', message: 'media service is unavailable for remote-window paste' } }));
    await waitFor(() => expect(screen.getByText('传图失败：media service is unavailable for remote-window paste')).toBeTruthy());
    expect(screen.queryByText('图片已粘贴')).toBeNull();
    expect(peer.sent.some((frame) => frame.type.startsWith('mux-channel-'))).toBe(false);
  });

  it('preserves remote-window targeting and waits for the final HTTP paste receipt', async () => {
    let finish!: (response: Response) => void;
    let requestUrl!: URL;
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      requestUrl = new URL(url);
      return new Promise<Response>((resolve) => { finish = resolve; });
    }));
    const peer = await pickImage();
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(requestUrl.searchParams.get('streamId')).toBe(pasteTarget.streamId);
    expect(requestUrl.searchParams.get('targetId')).toBe(pasteTarget.targetId);
    expect(requestUrl.searchParams.get('pasteShortcut')).toBe('cmd+v');
    expect(screen.queryByText('图片已粘贴')).toBeNull();
    act(() => finish(Response.json({ ok: true, complete: true, bytes: 4, filePath: '/staged/proof.png', uploadId: requestUrl.searchParams.get('uploadId') })));
    await waitFor(() => expect(screen.getByText('图片已粘贴')).toBeTruthy());
    expect(peer.sent.some((frame) => frame.type.startsWith('mux-channel-'))).toBe(false);
  });

  it('shows the exact daemon HTTP paste error without claiming success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false, message: 'media service is unavailable for remote-window paste' }, { status: 500 })));
    await pickImage();
    await waitFor(() => expect(screen.getByText('传图失败：media service is unavailable for remote-window paste')).toBeTruthy());
    expect(screen.queryByText('图片已粘贴')).toBeNull();
  });

  it.each([
    { ok: false, complete: true, bytes: 4, filePath: '/staged/proof.png' },
    { ok: true, complete: false, bytes: 4, filePath: '/staged/proof.png' },
    { ok: true, complete: true, bytes: 3, filePath: '/staged/proof.png' },
    { ok: true, complete: true, bytes: 4, filePath: '/staged/proof.png', uploadId: 'other-upload' },
  ])('rejects HTTP 200 without the exact successful completion receipt: %j', async (receipt) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json({ uploadId: new URL(url).searchParams.get('uploadId'), ...receipt })));
    await pickImage();
    await waitFor(() => expect(screen.getByText('传图失败：HTTP transfer returned an invalid completion receipt')).toBeTruthy());
    expect(screen.queryByText('图片已粘贴')).toBeNull();
  });
});
