// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildMediaSourceKey,
  createDecodedFrameSourceHub,
  createMediaDecoderPool,
  DECODER_BACKEND_POLICY_TABLE,
  decideDecoderBackend,
  type DecoderBackendPolicyRow,
} from './index';

function stubVideoFrameReady(video: HTMLVideoElement, width = 1280, height = 720): void {
  Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
  vi.spyOn(video, 'play').mockResolvedValue(undefined);
  vi.spyOn(video, 'pause').mockImplementation(() => undefined);
}

function makeFakeStream(id = 'ms-1'): MediaStream {
  return { id } as unknown as MediaStream;
}

describe('decideDecoderBackend', () => {
  it('routes according to DECODER_BACKEND_POLICY_TABLE', () => {
    expect(
      decideDecoderBackend({
        hasMediaStream: true,
        hasEncodedChunkSource: true,
        webCodecsSupported: true,
      }),
    ).toBe('webcodecs-video-decoder');
    expect(
      decideDecoderBackend({
        hasMediaStream: true,
        hasEncodedChunkSource: true,
        webCodecsSupported: false,
      }),
    ).toBe('html-video-webrtc');
    expect(
      decideDecoderBackend({
        hasMediaStream: true,
        hasEncodedChunkSource: false,
        webCodecsSupported: true,
      }),
    ).toBe('html-video-webrtc');
    expect(
      decideDecoderBackend({
        hasMediaStream: false,
        hasEncodedChunkSource: true,
        webCodecsSupported: false,
      }),
    ).toBe('none');
  });

  it('honors swapped policy table rows', () => {
    const swapped: readonly DecoderBackendPolicyRow[] = DECODER_BACKEND_POLICY_TABLE.map((row) =>
      row.hasMediaStream && row.hasEncodedChunkSource && row.webCodecsSupported
        ? { ...row, backend: 'html-video-webrtc' }
        : row,
    );
    expect(
      decideDecoderBackend(
        { hasMediaStream: true, hasEncodedChunkSource: true, webCodecsSupported: true },
        swapped,
      ),
    ).toBe('html-video-webrtc');
  });
});

describe('MediaDecoderPool', () => {
  afterEach(() => {
    document.querySelectorAll('div[data-zterm-decoder-host="true"]').forEach((el) => el.remove());
    vi.restoreAllMocks();
  });

  it('mounts off-tree decoder host without visibility:hidden or display:none', () => {
    const hub = createDecodedFrameSourceHub();
    const pool = createMediaDecoderPool(hub, document);
    const handle = pool.attachMediaStream('stream-1', makeFakeStream(), {
      hostKey: 'host-a',
      targetId: 'win-1',
      sessionId: 'sess-1',
    });
    const host = document.body.querySelector('div[data-zterm-decoder-host="true"]') as HTMLDivElement | null;
    expect(host).not.toBeNull();
    expect(host?.style.opacity).toBe('0.001');
    expect(host?.style.visibility).not.toBe('hidden');
    expect(host?.style.display).not.toBe('none');
    expect(handle.video.getAttribute('data-zterm-decoder-stream')).toBe('stream-1');
    expect(pool.getActiveStreamIds()).toEqual(['stream-1']);

    pool.disposeAll();
    expect(document.body.querySelector('div[data-zterm-decoder-host="true"]')).toBeNull();
    expect(pool.getActiveStreamIds()).toEqual([]);
  });

  it('reuses pooled video element on re-attach and updates atlas slot layout without recreating video', () => {
    const hub = createDecodedFrameSourceHub();
    const pool = createMediaDecoderPool(hub, document);
    const first = pool.attachMediaStream('stream-1', makeFakeStream('ms-1'), {
      hostKey: 'host-a',
      targetId: 'win-1',
    });
    const second = pool.attachMediaStream('stream-1', makeFakeStream('ms-1'), {
      hostKey: 'host-a',
      targetId: 'win-1',
      sessionId: 'sess-2',
    });
    expect(second.video).toBe(first.video);

    const updatedKeys = pool.updateStreamLayout('stream-1', {
      canvasWidth: 1280,
      canvasHeight: 720,
      windows: [
        { windowId: 'slot-a', offsetX: 0, offsetY: 0, width: 640, height: 720 },
        { windowId: 'slot-b', offsetX: 640, offsetY: 0, width: 640, height: 720 },
      ],
    });
    expect(updatedKeys).toContain(buildMediaSourceKey('host-a', 'slot-a'));
    expect(updatedKeys).toContain(buildMediaSourceKey('host-a', 'slot-b'));
    expect(updatedKeys).toContain(buildMediaSourceKey('host-a', 'win-1'));
    expect(hub.hasSource(buildMediaSourceKey('host-a', 'slot-a'))).toBe(true);
    expect(hub.hasSource(buildMediaSourceKey('host-a', 'slot-b'))).toBe(true);
    pool.disposeAll();
  });

  it('drives hub.notifyFrame via requestVideoFrameCallback directly from off-tree decoder', () => {
    const hub = createDecodedFrameSourceHub();
    const pool = createMediaDecoderPool(hub, document);
    let rvfcCb: (() => void) | null = null;
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName === 'video') {
        stubVideoFrameReady(el as HTMLVideoElement);
        (el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback = (cb: () => void) => {
          rvfcCb = cb;
          return 7;
        };
        (el as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }).cancelVideoFrameCallback = vi.fn();
      }
      return el;
    });

    const handle = pool.attachMediaStream('stream-rvfc', makeFakeStream(), {
      hostKey: 'host-a',
      targetId: 'win-1',
    });
    const sourceKey = buildMediaSourceKey('host-a', 'win-1');
    const seenSeqs: number[] = [];
    hub.subscribeFrame(sourceKey, (view) => {
      if (view) {
        seenSeqs.push(view.frameSeq);
      }
    });
    expect(rvfcCb).not.toBeNull();
    rvfcCb!();
    expect(seenSeqs[seenSeqs.length - 1]).toBe(1);
    handle.detach({ force: true });
    expect(pool.getVideoElement('stream-rvfc')).toBeNull();
  });

  it('retains decoder on non-forced detach while floating lease exists and releases on force detach', () => {
    const hub = createDecodedFrameSourceHub();
    const pool = createMediaDecoderPool(hub, document);
    pool.attachMediaStream('stream-float', makeFakeStream(), {
      hostKey: 'host-a',
      targetId: 'win-1',
    });
    const sourceKey = buildMediaSourceKey('host-a', 'win-1');
    const lease = hub.acquireLease(sourceKey, 'floating');

    expect(pool.detachStream('stream-float')).toBe(false);
    expect(pool.getEntrySnapshot('stream-float')?.detachedPendingLeaseRelease).toBe(true);
    expect(pool.getVideoElement('stream-float')).not.toBeNull();
    expect(hub.hasSource(sourceKey)).toBe(true);

    lease.release();
    expect(pool.getVideoElement('stream-float')).toBeNull();
    expect(hub.hasSource(sourceKey)).toBe(false);
    expect(pool.detachStream('stream-float')).toBe(false);

    pool.attachMediaStream('stream-force', makeFakeStream(), {
      hostKey: 'host-a',
      targetId: 'win-2',
    });
    const forceLease = hub.acquireLease(buildMediaSourceKey('host-a', 'win-2'), 'floating');
    expect(pool.detachStream('stream-force', { force: true })).toBe(true);
    expect(pool.getVideoElement('stream-force')).toBeNull();
    forceLease.release();
    expect(document.body.querySelector('div[data-zterm-decoder-host="true"]')).toBeNull();
  });
});
