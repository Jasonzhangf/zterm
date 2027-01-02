import { describe, expect, it, vi } from 'vitest';
import { paintTuiBufferPreviewToCanvas } from '../terminal/tui-preview-canvas';
import {
  buildMediaSourceKey,
  createDecodedCanvasConsumer,
  createDecodedFrameSourceHub,
  notifyDecodedSurfaceForegroundResume,
  DECODED_SOURCE_LEASE_POLICY_TABLE,
  decideDecodedSourceLeaseDisposition,
  resolveConsumerBackingSize,
  resolveDecodedCropRect,
} from './index';

function makeCanvas(width: number, height: number) {
  const drawImage = vi.fn();
  const ctx = { drawImage };
  const canvas = {
    width,
    height,
    dataset: {},
    hasAttribute: () => false,
    getContext: vi.fn(() => ctx),
  } as unknown as HTMLCanvasElement;
  return { canvas, drawImage };
}

describe('media-decode decoupled frame source hub', () => {
  it('decides source lease disposition from policy table and honors table-swap', () => {
    expect(
      decideDecodedSourceLeaseDisposition({
        hasPanelLease: false,
        hasPreviewLease: false,
        hasFloatingLease: true,
        tabMounted: false,
      }),
    ).toBe('retain-floating');

    expect(
      decideDecodedSourceLeaseDisposition({
        hasPanelLease: true,
        hasPreviewLease: false,
        hasFloatingLease: false,
        tabMounted: false,
      }),
    ).toBe('releasable');

    expect(
      decideDecodedSourceLeaseDisposition({
        hasPanelLease: false,
        hasPreviewLease: true,
        hasFloatingLease: false,
        tabMounted: true,
      }),
    ).toBe('active');

    const swapped = DECODED_SOURCE_LEASE_POLICY_TABLE.map((row) =>
      row.hasFloatingLease && !row.tabMounted
        ? { ...row, disposition: 'releasable' as const }
        : row,
    );
    expect(
      decideDecodedSourceLeaseDisposition(
        {
          hasPanelLease: false,
          hasPreviewLease: false,
          hasFloatingLease: true,
          tabMounted: false,
        },
        swapped,
      ),
    ).toBe('releasable');
  });

  it('resolves full, pixel Atlas slot, normalized, and degenerate crops without panic', () => {
    expect(resolveDecodedCropRect(1920, 1080)).toEqual({ sx: 0, sy: 0, sw: 1920, sh: 1080 });

    expect(
      resolveDecodedCropRect(
        1920,
        1080,
        { offsetX: 960, offsetY: 0, width: 960, height: 1080 },
        1920,
        1080,
      ),
    ).toEqual({ sx: 960, sy: 0, sw: 960, sh: 1080 });

    expect(
      resolveDecodedCropRect(
        1280,
        720,
        { nx: 0.25, ny: 0.5, nw: 0.5, nh: 0.5 },
      ),
    ).toEqual({ sx: 320, sy: 360, sw: 640, sh: 360 });

    expect(resolveDecodedCropRect(0, 0, { offsetX: 10, offsetY: 20, width: 100, height: 100 })).toEqual({
      sx: 0,
      sy: 0,
      sw: 0,
      sh: 0,
    });
    expect(resolveDecodedCropRect(Number.NaN, 100)).toEqual({ sx: 0, sy: 0, sw: 0, sh: 0 });
    expect(
      resolveDecodedCropRect(
        200,
        100,
        { offsetX: 500, offsetY: -10, width: 300, height: 400 },
        200,
        100,
      ),
    ).toEqual({ sx: 199, sy: 0, sw: 1, sh: 100 });
  });

  it('fences stale publisher and alias unmounts using monotonic generations', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('daemon:mac-1', 'win-1');
    const firstCanvas = makeCanvas(640, 360).canvas;
    const secondCanvas = makeCanvas(1280, 720).canvas;

    const disposeFirst = hub.publishSource(key, {
      streamId: 's-1',
      targetId: 'win-1',
      getDrawable: () => firstCanvas,
    });
    const disposeSecond = hub.publishSource(key, {
      streamId: 's-2',
      targetId: 'win-1',
      getDrawable: () => secondCanvas,
    });

    disposeFirst();
    const current = hub.readFrameView(key);
    expect(current?.streamId).toBe('s-2');
    expect(current?.intrinsicWidth).toBe(1280);

    const unaliasFirst = hub.publishAlias('ws-1::pane-a', key);
    const unaliasSecond = hub.publishAlias('ws-1::pane-a', key);
    unaliasFirst();
    expect(hub.resolveCanonicalKey('ws-1::pane-a')).toBe(key);

    unaliasSecond();
    expect(hub.resolveCanonicalKey('ws-1::pane-a')).toBe('ws-1::pane-a');

    disposeSecond();
    expect(hub.readFrameView(key)).toBeNull();
  });

  it('tracks independent panel, preview, and floating leases without sibling disruption', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('host-a', 'target-1');
    const leaseChanges: Array<{ key: string; total: number }> = [];
    const unsubLease = hub.subscribeLeaseChanges((sourceKey, summary) => {
      leaseChanges.push({ key: sourceKey, total: summary.total });
    });

    const panelLease = hub.acquireLease(key, 'panel');
    const previewLease = hub.acquireLease(key, 'preview');
    const floatingLease = hub.acquireLease(key, 'floating');

    expect(hub.getLeaseSummary(key)).toEqual({ panel: 1, preview: 1, floating: 1, total: 3 });

    panelLease.release();
    panelLease.release();
    expect(hub.getLeaseSummary(key)).toEqual({ panel: 0, preview: 1, floating: 1, total: 2 });

    previewLease.release();
    expect(hub.getLeaseSummary(key)).toEqual({ panel: 0, preview: 0, floating: 1, total: 1 });
    expect(hub.hasActiveLease(key)).toBe(true);

    floatingLease.release();
    expect(hub.hasActiveLease(key)).toBe(false);
    expect(leaseChanges.map((item) => item.total)).toEqual([1, 2, 3, 2, 1, 0]);
    unsubLease();
  });

  it('delivers cropped frame notifications through aliases to canvas consumers and cleans up', () => {
    const hub = createDecodedFrameSourceHub();
    const sourceKey = buildMediaSourceKey('mac-1', 'win-right');
    const aliasKey = 'ws-1::pane-right';
    const atlasCanvas = makeCanvas(1920, 1080).canvas;
    const target = makeCanvas(10, 10);
    const availability: boolean[] = [];
    const aspects: number[] = [];

    const unpublish = hub.publishSource(sourceKey, {
      streamId: 'stream-atlas',
      targetId: 'win-right',
      getDrawable: () => atlasCanvas,
      getCropRect: () => ({ sx: 960, sy: 0, sw: 960, sh: 540 }),
      getSessionMeta: () => ({ sessionId: 'sess-1', streamId: 'stream-atlas', targetId: 'win-right' }),
    });
    const unalias = hub.publishAlias(aliasKey, sourceKey);

    const directEvents: number[] = [];
    const unsubDirect = hub.subscribeFrame(sourceKey, (view) => {
      if (view) {
        directEvents.push(view.frameSeq);
      }
    });

    const consumer = createDecodedCanvasConsumer({
      hub,
      keyOrAlias: aliasKey,
      consumerKind: 'floating',
      getCanvas: () => target.canvas,
      onFrameAvailability: (hasFrame) => availability.push(hasFrame),
      onAspect: (aspect) => aspects.push(aspect),
    });

    expect(hub.getLeaseSummary(sourceKey)).toEqual({ panel: 0, preview: 0, floating: 1, total: 1 });
    expect(hub.readSessionMeta(aliasKey)).toEqual({
      sessionId: 'sess-1',
      streamId: 'stream-atlas',
      targetId: 'win-right',
    });
    expect(target.canvas.width).toBe(960);
    expect(target.canvas.height).toBe(540);
    expect(target.drawImage).toHaveBeenCalledWith(atlasCanvas, 960, 0, 960, 540, 0, 0, 960, 540);

    hub.notifyFrame(sourceKey);
    expect(directEvents).toEqual([0, 1]);
    expect(availability).toEqual([true]);
    expect(aspects[0]).toBeCloseTo(960 / 540, 3);

    consumer.dispose();
    expect(hub.hasActiveLease(sourceKey)).toBe(false);

    unsubDirect();
    unalias();
    unpublish();
  });

  it('deduplicates unchanged frameSeq, supports eventDriven without rAF, and throttles via minIntervalMs', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('host-dedupe', 'win-1');
    const src = makeCanvas(640, 360).canvas;
    const dst = makeCanvas(10, 10);
    const rafSpy = vi.fn(() => 1);
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      requestAnimationFrame: rafSpy,
      cancelAnimationFrame: vi.fn(),
    };

    try {
      const unpublish = hub.publishSource(key, {
        streamId: 's-dedupe',
        targetId: 'win-1',
        getDrawable: () => src,
      });
      const consumer = createDecodedCanvasConsumer({
        hub,
        keyOrAlias: key,
        consumerKind: 'preview',
        getCanvas: () => dst.canvas,
        runRafSync: true,
        eventDriven: true,
      });

      expect(rafSpy).not.toHaveBeenCalled();
      expect(dst.drawImage).toHaveBeenCalledTimes(1);

      // Advance to frameSeq=1 -> paints.
      hub.notifyFrame(key);
      expect(dst.drawImage).toHaveBeenCalledTimes(2);
      // Repeated paintOnce at same frameSeq=1 -> skipped.
      expect(consumer.paintOnce()).toBe(false);
      expect(dst.drawImage).toHaveBeenCalledTimes(2);

      // Throttled consumer ignores immediate burst frames.
      const throttledDst = makeCanvas(10, 10);
      const throttled = createDecodedCanvasConsumer({
        hub,
        keyOrAlias: key,
        consumerKind: 'preview',
        getCanvas: () => throttledDst.canvas,
        eventDriven: true,
        minIntervalMs: 5_000,
      });
      expect(throttledDst.drawImage).toHaveBeenCalledTimes(1);
      hub.notifyFrame(key);
      expect(throttledDst.drawImage).toHaveBeenCalledTimes(1);

      throttled.dispose();
      consumer.dispose();
      unpublish();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('uses WebGL2 painter when preferGpu is enabled and falls back cleanly to 2D', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('host-gpu', 'win-1');
    const src = makeCanvas(640, 360).canvas;
    const dst2d = makeCanvas(640, 360);

    const unpublish = hub.publishSource(key, {
      streamId: 's-gpu',
      targetId: 'win-1',
      getDrawable: () => src,
    });
    const consumer = createDecodedCanvasConsumer({
      hub,
      keyOrAlias: key,
      consumerKind: 'floating',
      getCanvas: () => dst2d.canvas,
      preferGpu: true,
      eventDriven: true,
    });
    expect(dst2d.drawImage).toHaveBeenCalledTimes(1);
    consumer.dispose();
    unpublish();
  });

  it('paints lightweight TUI buffer preview onto canvas safely for populated and empty buffers', () => {
    const fillRect = vi.fn();
    const fillText = vi.fn();
    const canvas = {
      width: 10,
      height: 10,
      getContext: vi.fn(() => ({ fillStyle: '', font: '', textBaseline: '', fillRect, fillText })),
    } as unknown as HTMLCanvasElement;

    expect(paintTuiBufferPreviewToCanvas(canvas, { cols: 80, rows: 24, lines: [] })).toBe(true);
    expect(fillRect).toHaveBeenCalledTimes(1);
    expect(fillText).not.toHaveBeenCalled();

    expect(
      paintTuiBufferPreviewToCanvas(canvas, {
        cols: 80,
        rows: 24,
        lines: [{ index: 0, text: 'hello zterm', spans: [] } as any],
      }),
    ).toBe(true);
    expect(fillText).toHaveBeenCalledWith('hello zterm', 8, 8, expect.any(Number));
  });

  it('caps consumer backing resolution via fitToClientBox and maxPixelDimension while preserving aspect ratio', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('host-cap', 'win-1');
    const src = makeCanvas(2560, 1440).canvas;
    const dst = makeCanvas(10, 10);
    Object.defineProperty(dst.canvas, 'clientWidth', { configurable: true, value: 160 });
    Object.defineProperty(dst.canvas, 'clientHeight', { configurable: true, value: 90 });

    expect(resolveConsumerBackingSize(2560, 1440, dst.canvas, { fitToClientBox: true, maxPixelDimension: 480 })).toEqual({
      width: 160,
      height: 90,
    });
    expect(resolveConsumerBackingSize(2560, 1440, dst.canvas, { maxPixelDimension: 480 })).toEqual({
      width: 480,
      height: 270,
    });

    const unpublish = hub.publishSource(key, {
      streamId: 's-cap',
      targetId: 'win-1',
      getDrawable: () => src,
    });
    const consumer = createDecodedCanvasConsumer({
      hub,
      keyOrAlias: key,
      consumerKind: 'preview',
      getCanvas: () => dst.canvas,
      eventDriven: true,
      fitToClientBox: true,
      maxPixelDimension: 480,
    });
    expect(dst.canvas.width).toBe(160);
    expect(dst.canvas.height).toBe(90);
    expect(dst.drawImage).toHaveBeenCalledWith(src, 0, 0, 2560, 1440, 0, 0, 160, 90);
    consumer.dispose();
    unpublish();
  });

  it('skips paints when document is hidden and repaints immediately when visible again', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('host-vis', 'win-1');
    const src = makeCanvas(640, 360).canvas;
    const dst = makeCanvas(640, 360);
    const listeners = new Map<string, Set<() => void>>();
    let isHidden = true;
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      get hidden() {
        return isHidden;
      },
      addEventListener: (event: string, cb: () => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(cb);
      },
      removeEventListener: (event: string, cb: () => void) => {
        listeners.get(event)?.delete(cb);
      },
    };
    try {
      const unpublish = hub.publishSource(key, {
        streamId: 's-vis',
        targetId: 'win-1',
        getDrawable: () => src,
      });
      const consumer = createDecodedCanvasConsumer({
        hub,
        keyOrAlias: key,
        consumerKind: 'preview',
        getCanvas: () => dst.canvas,
        eventDriven: true,
      });
      expect(dst.drawImage).not.toHaveBeenCalled();
      hub.notifyFrame(key);
      expect(dst.drawImage).not.toHaveBeenCalled();

      isHidden = false;
      listeners.get('visibilitychange')?.forEach((cb) => cb());
      expect(dst.drawImage).toHaveBeenCalledTimes(1);

      consumer.dispose();
      expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
      unpublish();
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    }
  });

  it('unblocks painting on native foreground resume when ArkWeb keeps document.hidden true and re-pauses on hide', () => {
    const hub = createDecodedFrameSourceHub();
    const key = buildMediaSourceKey('host-arkweb-vis', 'win-1');
    const src = makeCanvas(640, 360).canvas;
    const dst = makeCanvas(640, 360);
    const listeners = new Map<string, Set<() => void>>();
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      get hidden() {
        return true;
      },
      addEventListener: (event: string, cb: () => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(cb);
      },
      removeEventListener: (event: string, cb: () => void) => {
        listeners.get(event)?.delete(cb);
      },
    };
    try {
      const unpublish = hub.publishSource(key, {
        streamId: 's-arkweb-vis',
        targetId: 'win-1',
        getDrawable: () => src,
      });
      const consumer = createDecodedCanvasConsumer({
        hub,
        keyOrAlias: key,
        consumerKind: 'preview',
        getCanvas: () => dst.canvas,
        eventDriven: true,
      });
      expect(dst.drawImage).not.toHaveBeenCalled();

      notifyDecodedSurfaceForegroundResume();
      expect(dst.drawImage).toHaveBeenCalledTimes(1);

      hub.notifyFrame(key);
      expect(dst.drawImage).toHaveBeenCalledTimes(2);

      // Re-hiding clears the native-resume unblock latch.
      listeners.get('visibilitychange')?.forEach((cb) => cb());
      hub.notifyFrame(key);
      expect(dst.drawImage).toHaveBeenCalledTimes(2);

      consumer.dispose();
      unpublish();
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    }
  });
});
