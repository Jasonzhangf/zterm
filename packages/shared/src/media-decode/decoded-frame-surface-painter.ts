import type { DecodedConsumerKind, DecodedFrameView } from './decoded-frame-source-types';
import type { DecodedFrameSourceHub } from './decoded-frame-source-hub';

export interface LegacyFallbackDrawableSource {
  readonly getDrawable: () => HTMLVideoElement | HTMLCanvasElement | null;
  readonly getCropRect?: (drawableW: number, drawableH: number) => {
    readonly sx: number;
    readonly sy: number;
    readonly sw: number;
    readonly sh: number;
  } | null;
  readonly getIntrinsicAspect?: () => number | null;
}

export interface DecodedCanvasConsumerOptions {
  readonly hub: DecodedFrameSourceHub;
  readonly keyOrAlias: string;
  readonly consumerKind: DecodedConsumerKind;
  readonly getCanvas: () => HTMLCanvasElement | null;
  readonly runRafSync?: boolean;
  readonly onFrameAvailability?: (hasFrame: boolean) => void;
  readonly onAspect?: (aspect: number) => void;
  readonly fallbackProvider?: () => LegacyFallbackDrawableSource | null;
}

export interface DecodedCanvasConsumerHandle {
  readonly dispose: () => void;
  readonly paintOnce: () => boolean;
}

export function paintDecodedFrameToCanvas(
  canvas: HTMLCanvasElement,
  view: DecodedFrameView,
): boolean {
  const destW = Math.max(1, Math.round(view.crop.sw));
  const destH = Math.max(1, Math.round(view.crop.sh));
  if (canvas.width !== destW || canvas.height !== destH) {
    canvas.width = destW;
    canvas.height = destH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return false;
  }
  try {
    ctx.drawImage(
      view.drawable,
      view.crop.sx,
      view.crop.sy,
      view.crop.sw,
      view.crop.sh,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    return true;
  } catch {
    // Hold previous painted frame on transient read error; never clear to black.
    return false;
  }
}

function readLegacyFallbackView(
  keyOrAlias: string,
  provider: LegacyFallbackDrawableSource | null,
): DecodedFrameView | null {
  if (!provider) {
    return null;
  }
  const drawable = provider.getDrawable();
  if (!drawable) {
    return null;
  }
  let width = 0;
  let height = 0;
  if (typeof HTMLVideoElement !== 'undefined' && drawable instanceof HTMLVideoElement) {
    if (drawable.readyState < 2 || drawable.videoWidth <= 0 || drawable.videoHeight <= 0) {
      return null;
    }
    width = drawable.videoWidth;
    height = drawable.videoHeight;
  } else {
    const maybeVideo = drawable as Partial<HTMLVideoElement>;
    if (typeof maybeVideo.videoWidth === 'number' && typeof maybeVideo.readyState === 'number') {
      if (maybeVideo.readyState < 2 || maybeVideo.videoWidth <= 0 || (maybeVideo.videoHeight ?? 0) <= 0) {
        return null;
      }
      width = maybeVideo.videoWidth;
      height = Number(maybeVideo.videoHeight);
    } else {
      const srcCanvas = drawable as HTMLCanvasElement;
      if (srcCanvas.width <= 0 || srcCanvas.height <= 0) {
        return null;
      }
      if (
        srcCanvas.dataset?.previewCanvas === 'true'
        && !srcCanvas.hasAttribute('data-preview-ready')
        && !srcCanvas.dataset?.paneSourceAspect
      ) {
        return null;
      }
      width = srcCanvas.width;
      height = srcCanvas.height;
    }
  }
  const customCrop = provider.getCropRect?.(width, height) ?? null;
  const sx = customCrop ? Math.max(0, Math.min(width, customCrop.sx)) : 0;
  const sy = customCrop ? Math.max(0, Math.min(height, customCrop.sy)) : 0;
  const sw = customCrop ? Math.max(1, Math.min(width - sx, customCrop.sw)) : width;
  const sh = customCrop ? Math.max(1, Math.min(height - sy, customCrop.sh)) : height;
  const rawAspect = provider.getIntrinsicAspect?.() ?? null;
  const aspect = typeof rawAspect === 'number' && Number.isFinite(rawAspect) && rawAspect > 0
    ? rawAspect
    : sw / Math.max(1, sh);
  return {
    sourceKey: keyOrAlias,
    streamId: '',
    targetId: '',
    drawable,
    crop: { sx, sy, sw, sh },
    intrinsicWidth: Math.max(1, Math.round(sw)),
    intrinsicHeight: Math.max(1, Math.round(sh)),
    aspect,
    frameSeq: 0,
    generation: 0,
  };
}

export function createDecodedCanvasConsumer(
  options: DecodedCanvasConsumerOptions,
): DecodedCanvasConsumerHandle {
  const {
    hub,
    keyOrAlias,
    consumerKind,
    getCanvas,
    runRafSync = false,
    onFrameAvailability,
    onAspect,
    fallbackProvider,
  } = options;

  const lease = hub.acquireLease(keyOrAlias, consumerKind);
  let disposed = false;
  let lastAvailable: boolean | null = null;
  let lastAspect: number | null = null;
  let rafId: number | null = null;

  const reportMeta = (view: DecodedFrameView | null, aspectOverride: number | null) => {
    const available = Boolean(view);
    if (onFrameAvailability && lastAvailable !== available) {
      lastAvailable = available;
      onFrameAvailability(available);
    }
    const nextAspect = view?.aspect ?? aspectOverride;
    if (onAspect && typeof nextAspect === 'number' && Number.isFinite(nextAspect) && nextAspect > 0) {
      if (lastAspect === null || Math.abs(lastAspect - nextAspect) > 0.01) {
        lastAspect = nextAspect;
        onAspect(nextAspect);
      }
    }
  };

  const paintFromView = (view: DecodedFrameView | null): boolean => {
    if (disposed) {
      return false;
    }
    if (!view) {
      const fallback = fallbackProvider?.() ?? null;
      const fallbackView = readLegacyFallbackView(keyOrAlias, fallback);
      reportMeta(fallbackView, fallback?.getIntrinsicAspect?.() ?? null);
      const canvas = getCanvas();
      if (canvas && fallbackView) {
        return paintDecodedFrameToCanvas(canvas, fallbackView);
      }
      return false;
    }
    reportMeta(view, null);
    const canvas = getCanvas();
    if (!canvas) {
      return false;
    }
    return paintDecodedFrameToCanvas(canvas, view);
  };

  let isInitialSubscribeCall = true;
  const unsubscribe = hub.subscribeFrame(keyOrAlias, (view) => {
    if (disposed) {
      return;
    }
    if (isInitialSubscribeCall) {
      isInitialSubscribeCall = false;
      if (!view && runRafSync) {
        const fallback = fallbackProvider?.() ?? null;
        reportMeta(readLegacyFallbackView(keyOrAlias, fallback), fallback?.getIntrinsicAspect?.() ?? null);
        return;
      }
    }
    paintFromView(view);
  });

  const paintOnce = (): boolean => paintFromView(hub.readFrameView(keyOrAlias));

  const startRafLoop = () => {
    if (!runRafSync || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    const tick = () => {
      if (disposed) {
        return;
      }
      paintOnce();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
  };

  startRafLoop();

  return {
    paintOnce,
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      unsubscribe();
      lease.release();
    },
  };
}
