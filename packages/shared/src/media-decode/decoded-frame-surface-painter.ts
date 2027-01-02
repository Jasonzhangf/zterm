import {
  createDecodedGpuCanvasPainter,
  type FocusCanvasGpuRenderer,
} from './decoded-frame-gpu-painter';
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
  readonly preferGpu?: boolean;
  readonly eventDriven?: boolean;
  readonly minIntervalMs?: number;
  readonly fitToClientBox?: boolean;
  readonly maxPixelDimension?: number;
  readonly pauseWhenDocumentHidden?: boolean;
  readonly onFrameAvailability?: (hasFrame: boolean) => void;
  readonly onAspect?: (aspect: number) => void;
  readonly fallbackProvider?: () => LegacyFallbackDrawableSource | null;
}

export interface DecodedCanvasConsumerHandle {
  readonly dispose: () => void;
  readonly paintOnce: () => boolean;
}

interface LastPaintedSignature {
  readonly generation: number;
  readonly frameSeq: number;
  readonly drawable: HTMLVideoElement | HTMLCanvasElement;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function resolveConsumerBackingSize(
  cropW: number,
  cropH: number,
  canvas: HTMLCanvasElement,
  options: { readonly fitToClientBox?: boolean; readonly maxPixelDimension?: number },
): { width: number; height: number } {
  const srcW = Math.max(1, Math.round(cropW));
  const srcH = Math.max(1, Math.round(cropH));
  let destW = srcW;
  let destH = srcH;
  if (options.fitToClientBox && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Math.min(2, Math.max(1, Number.isFinite(rawDpr) ? rawDpr : 1));
    const boxW = canvas.clientWidth * dpr;
    const boxH = canvas.clientHeight * dpr;
    const fitScale = Math.min(1, boxW / srcW, boxH / srcH);
    destW = srcW * fitScale;
    destH = srcH * fitScale;
  }
  const cap = options.maxPixelDimension;
  if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0) {
    const maxDim = Math.max(destW, destH);
    if (maxDim > cap) {
      const capScale = cap / maxDim;
      destW *= capScale;
      destH *= capScale;
    }
  }
  return {
    width: Math.max(1, Math.round(destW)),
    height: Math.max(1, Math.round(destH)),
  };
}

export function paintDecodedFrameToCanvas(
  canvas: HTMLCanvasElement,
  view: DecodedFrameView,
  targetSize?: { readonly width: number; readonly height: number },
): boolean {
  const destW = Math.max(1, Math.round(targetSize?.width ?? view.crop.sw));
  const destH = Math.max(1, Math.round(targetSize?.height ?? view.crop.sh));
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

const foregroundResumeListeners = new Set<() => void>();

export function notifyDecodedSurfaceForegroundResume(): void {
  for (const listener of foregroundResumeListeners) {
    try {
      listener();
    } catch {
      // Keep notifying other surface consumers if one fails.
    }
  }
}

export function subscribeDecodedSurfaceForegroundResume(listener: () => void): () => void {
  foregroundResumeListeners.add(listener);
  return () => {
    foregroundResumeListeners.delete(listener);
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
    preferGpu = false,
    eventDriven = false,
    minIntervalMs = 0,
    fitToClientBox = false,
    maxPixelDimension,
    pauseWhenDocumentHidden = true,
    onFrameAvailability,
    onAspect,
    fallbackProvider,
  } = options;

  const lease = hub.acquireLease(keyOrAlias, consumerKind);
  let disposed = false;
  let nativeResumeUnblocked = false;
  let lastAvailable: boolean | null = null;
  let lastAspect: number | null = null;
  let lastPainted: LastPaintedSignature | null = null;
  let lastPaintTimeMs = -Infinity;
  let rafId: number | null = null;
  let cachedGpuCanvas: HTMLCanvasElement | null = null;
  let gpuRenderer: FocusCanvasGpuRenderer | null = null;

  const disposeGpuRenderer = () => {
    if (gpuRenderer) {
      gpuRenderer.dispose();
      gpuRenderer = null;
    }
    cachedGpuCanvas = null;
  };

  const drawView = (canvas: HTMLCanvasElement, view: DecodedFrameView): boolean => {
    const targetSize = resolveConsumerBackingSize(view.crop.sw, view.crop.sh, canvas, {
      fitToClientBox,
      maxPixelDimension,
    });
    if (canvas.width !== targetSize.width || canvas.height !== targetSize.height) {
      canvas.width = targetSize.width;
      canvas.height = targetSize.height;
    }
    if (preferGpu) {
      if (cachedGpuCanvas !== canvas) {
        disposeGpuRenderer();
        cachedGpuCanvas = canvas;
        gpuRenderer = createDecodedGpuCanvasPainter(canvas);
      }
      if (gpuRenderer && gpuRenderer.backend !== 'none' && !gpuRenderer.isContextLost()) {
        try {
          const ok = gpuRenderer.draw(view.drawable, {
            cropX: view.crop.sx,
            cropY: view.crop.sy,
            cropW: view.crop.sw,
            cropH: view.crop.sh,
          });
          if (ok) return true;
        } catch {
          // Hold previous painted frame on transient read error; never clear to black.
          return false;
        }
      }
    }
    return paintDecodedFrameToCanvas(canvas, view, targetSize);
  };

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

  const isDuplicateFrame = (view: DecodedFrameView): boolean => (
    view.frameSeq > 0
    && lastPainted !== null
    && lastPainted.generation === view.generation
    && lastPainted.frameSeq === view.frameSeq
    && lastPainted.drawable === view.drawable
    && lastPainted.sx === view.crop.sx
    && lastPainted.sy === view.crop.sy
    && lastPainted.sw === view.crop.sw
    && lastPainted.sh === view.crop.sh
  );

  const paintFromView = (view: DecodedFrameView | null): boolean => {
    if (disposed) {
      return false;
    }
    if (pauseWhenDocumentHidden && !nativeResumeUnblocked && typeof document !== 'undefined' && document.hidden === true) {
      return false;
    }
    if (!view) {
      const fallback = fallbackProvider?.() ?? null;
      const fallbackView = readLegacyFallbackView(keyOrAlias, fallback);
      reportMeta(fallbackView, fallback?.getIntrinsicAspect?.() ?? null);
      const canvas = getCanvas();
      if (canvas && fallbackView) {
        return drawView(canvas, fallbackView);
      }
      return false;
    }
    reportMeta(view, null);
    if (isDuplicateFrame(view)) {
      return false;
    }
    if (minIntervalMs > 0 && lastPainted !== null && (nowMs() - lastPaintTimeMs) < minIntervalMs) {
      return false;
    }
    const canvas = getCanvas();
    if (!canvas) {
      return false;
    }
    const painted = drawView(canvas, view);
    if (painted) {
      lastPaintTimeMs = nowMs();
      lastPainted = {
        generation: view.generation,
        frameSeq: view.frameSeq,
        drawable: view.drawable,
        sx: view.crop.sx,
        sy: view.crop.sy,
        sw: view.crop.sw,
        sh: view.crop.sh,
      };
    }
    return painted;
  };

  let isInitialSubscribeCall = true;
  const unsubscribe = hub.subscribeFrame(keyOrAlias, (view) => {
    if (disposed) {
      return;
    }
    if (isInitialSubscribeCall) {
      isInitialSubscribeCall = false;
      if (!view && runRafSync && !eventDriven) {
        const fallback = fallbackProvider?.() ?? null;
        reportMeta(readLegacyFallbackView(keyOrAlias, fallback), fallback?.getIntrinsicAspect?.() ?? null);
        return;
      }
    }
    paintFromView(view);
  });

  const paintOnce = (): boolean => paintFromView(hub.readFrameView(keyOrAlias));

  const handleVisibilityChange = () => {
    if (disposed || typeof document === 'undefined') {
      return;
    }
    if (document.hidden) {
      nativeResumeUnblocked = false;
      return;
    }
    nativeResumeUnblocked = false;
    lastPainted = null;
    paintOnce();
  };
  if (pauseWhenDocumentHidden && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
  const unsubscribeNativeResume = pauseWhenDocumentHidden
    ? subscribeDecodedSurfaceForegroundResume(() => {
        if (disposed) {
          return;
        }
        nativeResumeUnblocked = true;
        lastPainted = null;
        paintOnce();
      })
    : () => undefined;

  const startRafLoop = () => {
    if (
      !runRafSync
      || (eventDriven && hub.hasSource(keyOrAlias))
      || typeof window === 'undefined'
      || typeof window.requestAnimationFrame !== 'function'
    ) {
      return;
    }
    const tick = () => {
      if (disposed) {
        return;
      }
      if (eventDriven && hub.hasSource(keyOrAlias)) {
        rafId = null;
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
      if (pauseWhenDocumentHidden && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      unsubscribeNativeResume();
      unsubscribe();
      disposeGpuRenderer();
      lease.release();
    },
  };
}
