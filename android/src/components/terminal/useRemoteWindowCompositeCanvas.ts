import { useEffect, useRef, type RefObject } from 'react';
import { computeThumbnailCanvasDrawRect } from '@zterm/shared';
import type { RemoteWindowDecodedFrame } from './useRemoteWindowPlayback';
import { resolveRemoteWindowCanvasPixelSize } from './remote-window-overlay-helpers';
import {
  createFocusCanvasGpuRenderer,
  type FocusCanvasGpuRenderer,
} from './focus-canvas-gpu-renderer';

function publishSourceAspect(canvas: HTMLCanvasElement, width: number, height: number) {
  const aspect = String(width / height);
  if (canvas.dataset.paneSourceAspect !== aspect) canvas.dataset.paneSourceAspect = aspect;
}

export interface RemoteWindowCompositeCanvasSlot {
  windowId: string;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

export interface RemoteWindowCompositeCanvasLayout {
  windows: RemoteWindowCompositeCanvasSlot[];
  canvasWidth: number;
  canvasHeight: number;
}

export interface UseRemoteWindowCompositeCanvasOptions {
  layout: RemoteWindowCompositeCanvasLayout | null;
  focusedWindow: RemoteWindowCompositeCanvasSlot | null;
  overviewCropVisible: boolean;
  receiverMediaStream: MediaStream | null;
  overviewMediaStream: MediaStream | null;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  overviewVideoElementRef: RefObject<HTMLVideoElement | null>;
  overviewCanvasRef: RefObject<HTMLCanvasElement | null>;
  focusDisplayCanvasRef?: RefObject<HTMLCanvasElement | null>;
  pipActive?: boolean;
  preserveSourceResolution?: boolean;
  thumbnailCanvasRefs: RefObject<Map<string, HTMLCanvasElement | null>>;
  workspaceAtlasPreviews?: Pick<Map<string, HTMLCanvasElement>, 'get'>;
  subscribeDecodedFrame?: (callback: (frame: RemoteWindowDecodedFrame) => void) => () => void;
  onProjectionError?: (message: string) => void;
}

export function useRemoteWindowCompositeCanvas({
  layout,
  focusedWindow,
  overviewCropVisible,
  receiverMediaStream,
  overviewMediaStream,
  videoElementRef,
  overviewVideoElementRef,
  overviewCanvasRef,
  focusDisplayCanvasRef,
  pipActive = false,
  preserveSourceResolution = false,
  thumbnailCanvasRefs,
  workspaceAtlasPreviews,
  subscribeDecodedFrame,
  onProjectionError,
}: UseRemoteWindowCompositeCanvasOptions) {
  const focusProjectionRef = useRef({ layout, focusedWindow, overviewMediaStream, pipActive });
  focusProjectionRef.current = { layout, focusedWindow, overviewMediaStream, pipActive };
  const redrawDecodedFrame = useRef<(() => void) | null>(null);
  const thumbnailSizesRef = useRef<WeakMap<HTMLCanvasElement, { width: number; height: number }>>(new WeakMap());
  // Preview refs may be attached by siblings after the main canvas layout effect,
  // or thumbnail containers may resize independently of decoded video frames.
  useEffect(() => {
    if (workspaceAtlasPreviews && focusedWindow) redrawDecodedFrame.current?.();
  }, [workspaceAtlasPreviews, focusedWindow?.windowId, focusedWindow?.offsetX, focusedWindow?.offsetY,
    focusedWindow?.width, focusedWindow?.height, layout?.canvasWidth, layout?.canvasHeight]);

  useEffect(() => {
    if (!workspaceAtlasPreviews || !layout?.windows.length) return;
    const sizeCache = thumbnailSizesRef.current;
    const cacheNodeSize = (node: HTMLCanvasElement, rect?: { width: number; height: number }) => {
      const width = rect && rect.width > 0 ? rect.width : node.clientWidth;
      const height = rect && rect.height > 0 ? rect.height : node.clientHeight;
      if (width > 0 && height > 0) {
        sizeCache.set(node, { width, height });
      }
    };
    if (typeof ResizeObserver !== 'function') {
      for (const slot of layout.windows) {
        const node = workspaceAtlasPreviews.get(slot.windowId);
        if (node) cacheNodeSize(node);
      }
      return;
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLCanvasElement;
        cacheNodeSize(target, entry.contentRect);
      }
      redrawDecodedFrame.current?.();
    });
    for (const slot of layout.windows) {
      const node = workspaceAtlasPreviews.get(slot.windowId);
      if (node) {
        cacheNodeSize(node);
        observer.observe(node);
      }
    }
    return () => observer.disconnect();
  }, [workspaceAtlasPreviews, layout?.windows]);

  useEffect(() => {
    if (!receiverMediaStream || !focusDisplayCanvasRef || !subscribeDecodedFrame) {
      return;
    }
    let cancelled = false;
    let lastPresentedFrames: number | null = null;
    let lastThumbnailDrawAt = 0;
    let lastThumbnailFocusKey = '';
    let nextThumbnailIndex = 0;
    const THUMBNAIL_STEP_INTERVAL_MS = 180;
    let cachedCanvas: HTMLCanvasElement | null = null;
    let focusRenderer: FocusCanvasGpuRenderer | null = null;
    const thumbnailContexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const sizeCache = thumbnailSizesRef.current;
    const drawFocus = (frame: RemoteWindowDecodedFrame) => {
      if (cancelled) {
        return;
      }
      if (frame.lane !== 'focus') return;
      const video = videoElementRef.current;
      if (!video || frame.video !== video || video.srcObject !== receiverMediaStream) return;
      const presentedFrames = Number.isFinite(frame.presentedFrames)
        ? Number(frame.presentedFrames)
        : null;
      if (presentedFrames !== null && presentedFrames === lastPresentedFrames) {
        return;
      }
      const canvas = focusDisplayCanvasRef.current;
      if (!canvas || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return;
      }
      const projection = focusProjectionRef.current;
      const cropLayout = projection.layout;
      const cropWindow = projection.focusedWindow;
      const cropFocus = Boolean(cropLayout && cropWindow && !projection.overviewMediaStream);
      if (!cropFocus) return;
      const scaleX = video.videoWidth / Math.max(1, cropLayout?.canvasWidth ?? video.videoWidth);
      const scaleY = video.videoHeight / Math.max(1, cropLayout?.canvasHeight ?? video.videoHeight);
      const sourceW = cropFocus && cropWindow ? Math.max(1, Math.round(cropWindow.width * scaleX)) : video.videoWidth;
      const sourceH = cropFocus && cropWindow ? Math.max(1, Math.round(cropWindow.height * scaleY)) : video.videoHeight;
      const { width: targetW, height: targetH } = resolveRemoteWindowCanvasPixelSize(
        sourceW,
        sourceH,
        projection.pipActive,
        preserveSourceResolution,
      );
      // Even one stale pixel forces drawImage to resample the entire native crop.
      if (canvas.width !== targetW) canvas.width = targetW;
      if (canvas.height !== targetH) canvas.height = targetH;
      if (cachedCanvas !== canvas) {
        focusRenderer?.dispose();
        cachedCanvas = canvas;
        focusRenderer = createFocusCanvasGpuRenderer(canvas, {
          onContextRestored: () => {
            if (!cancelled) redrawDecodedFrame.current?.();
          },
        });
      }
      if (!focusRenderer || focusRenderer.backend === 'none') {
        onProjectionError?.('remote window focus canvas context is unavailable');
        return;
      }
      try {
        if (cropFocus && cropLayout && cropWindow) {
          focusRenderer.draw(video, {
            cropX: cropWindow.offsetX * scaleX,
            cropY: cropWindow.offsetY * scaleY,
            cropW: cropWindow.width * scaleX,
            cropH: cropWindow.height * scaleY,
          });
          publishSourceAspect(canvas, sourceW, sourceH);
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          const focusKey = `${cropWindow.windowId}:${cropWindow.offsetX}:${cropWindow.offsetY}`;
          const focusChanged = focusKey !== lastThumbnailFocusKey;
          const canStepReadyThumbnail = presentedFrames === null
            || lastThumbnailDrawAt === 0
            || focusChanged
            || (now - lastThumbnailDrawAt) >= THUMBNAIL_STEP_INTERVAL_MS;
          const drawSingleThumbnail = (windowSlot: RemoteWindowCompositeCanvasSlot, thumbnail: HTMLCanvasElement): boolean => {
            let thumbCtx = thumbnailContexts.get(thumbnail) ?? null;
            if (!thumbCtx) {
              thumbCtx = thumbnail.getContext('2d', { alpha: false }) ?? thumbnail.getContext('2d');
              if (thumbCtx) thumbnailContexts.set(thumbnail, thumbCtx);
            }
            if (!thumbCtx) return false;
            if (workspaceAtlasPreviews) {
              let cachedSize = sizeCache.get(thumbnail);
              if (!cachedSize || cachedSize.width <= 0 || cachedSize.height <= 0) {
                if (thumbnail.clientWidth > 0 && thumbnail.clientHeight > 0) {
                  cachedSize = { width: thumbnail.clientWidth, height: thumbnail.clientHeight };
                  sizeCache.set(thumbnail, cachedSize);
                }
              }
              const plan = computeThumbnailCanvasDrawRect({
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                layoutWidth: cropLayout.canvasWidth,
                layoutHeight: cropLayout.canvasHeight,
                slotOffsetX: windowSlot.offsetX,
                slotOffsetY: windowSlot.offsetY,
                slotWidth: windowSlot.width,
                slotHeight: windowSlot.height,
                containerWidth: cachedSize?.width ?? thumbnail.clientWidth,
                containerHeight: cachedSize?.height ?? thumbnail.clientHeight,
                devicePixelRatio: window.devicePixelRatio || 1,
                isAtlas: true,
              });
              if (plan.action !== 'draw-contain-cleared') return false;
              if (thumbnail.width !== plan.canvasWidth) thumbnail.width = plan.canvasWidth;
              if (thumbnail.height !== plan.canvasHeight) thumbnail.height = plan.canvasHeight;
              if (typeof thumbCtx.fillRect === 'function') {
                thumbCtx.fillStyle = '#0b0f17';
                thumbCtx.fillRect(0, 0, thumbnail.width, thumbnail.height);
              }
              thumbCtx.drawImage(
                video,
                plan.sx,
                plan.sy,
                plan.sw,
                plan.sh,
                plan.dx,
                plan.dy,
                plan.dw,
                plan.dh,
              );
              publishSourceAspect(thumbnail, plan.sw, plan.sh);
              if (!thumbnail.hasAttribute('data-preview-ready')) thumbnail.setAttribute('data-preview-ready', '');
              return true;
            }
            const slotSourceW = windowSlot.width * scaleX;
            const slotSourceH = windowSlot.height * scaleY;
            if (thumbnail.width <= 0 || thumbnail.height <= 0) {
              return false;
            }
            thumbCtx.clearRect(0, 0, thumbnail.width, thumbnail.height);
            const fitScale = Math.min(thumbnail.width / Math.max(1, slotSourceW), thumbnail.height / Math.max(1, slotSourceH));
            const drawW = slotSourceW * fitScale;
            const drawH = slotSourceH * fitScale;
            thumbCtx.drawImage(
              video,
              windowSlot.offsetX * scaleX,
              windowSlot.offsetY * scaleY,
              slotSourceW,
              slotSourceH,
              (thumbnail.width - drawW) / 2,
              (thumbnail.height - drawH) / 2,
              drawW,
              drawH,
            );
            return true;
          };
          const windowCount = cropLayout.windows.length;
          let drewAnyThumbnail = false;
          let drewReadyThumbnail = false;
          const readyEntries: Array<{ index: number; slot: RemoteWindowCompositeCanvasSlot; thumbnail: HTMLCanvasElement }> = [];
          for (let i = 0; i < windowCount; i += 1) {
            const windowSlot = cropLayout.windows[i];
            const suffixId = windowSlot.windowId.includes(':')
              ? (windowSlot.windowId.split(':').pop() ?? '')
              : '';
            const thumbnail = workspaceAtlasPreviews
              ? workspaceAtlasPreviews.get(windowSlot.windowId)
              : thumbnailCanvasRefs.current.get(windowSlot.windowId) ?? (suffixId ? thumbnailCanvasRefs.current.get(suffixId) : null);
            if (!thumbnail) continue;
            if (!thumbnail.hasAttribute('data-preview-ready')) {
              if (drawSingleThumbnail(windowSlot, thumbnail)) {
                drewAnyThumbnail = true;
              }
            } else {
              readyEntries.push({ index: i, slot: windowSlot, thumbnail });
            }
          }
          if (readyEntries.length > 0 && canStepReadyThumbnail) {
            if (presentedFrames === null || focusChanged) {
              for (const entry of readyEntries) {
                if (drawSingleThumbnail(entry.slot, entry.thumbnail)) {
                  drewAnyThumbnail = true;
                  drewReadyThumbnail = true;
                }
              }
            } else {
              const startIdx = nextThumbnailIndex % windowCount;
              const picked = readyEntries.find((e) => e.index >= startIdx) ?? readyEntries[0];
              if (drawSingleThumbnail(picked.slot, picked.thumbnail)) {
                nextThumbnailIndex = (picked.index + 1) % windowCount;
                drewAnyThumbnail = true;
                drewReadyThumbnail = true;
              }
            }
          }
          if (drewAnyThumbnail || drewReadyThumbnail) {
            lastThumbnailDrawAt = now;
            lastThumbnailFocusKey = focusKey;
          }
        }
        lastPresentedFrames = presentedFrames;
      } catch (error) {
        onProjectionError?.(error instanceof Error ? error.message : 'remote window focus canvas draw failed');
        return;
      }
    };
    const unsubscribe = subscribeDecodedFrame(drawFocus);
    redrawDecodedFrame.current = () => {
      const video = videoElementRef.current;
      if (video) drawFocus({ video, lane: 'focus' });
    };
    return () => {
      redrawDecodedFrame.current = null;
      cancelled = true;
      focusRenderer?.dispose();
      focusRenderer = null;
      cachedCanvas = null;
      unsubscribe();
    };
  }, [focusDisplayCanvasRef, onProjectionError, preserveSourceResolution, receiverMediaStream, subscribeDecodedFrame, videoElementRef, workspaceAtlasPreviews]);

  useEffect(() => {
    if (!layout || !receiverMediaStream || !overviewMediaStream || !subscribeDecodedFrame) {
      return;
    }
    let cancelled = false;
    let lastPresentedFrames: number | null = null;
    let overviewContext: CanvasRenderingContext2D | null = null;
    let overviewContextCanvas: HTMLCanvasElement | null = null;
    const thumbnailContexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
    const draw = (frame: RemoteWindowDecodedFrame) => {
      if (cancelled) {
        return;
      }
      if (frame.lane !== 'overview') return;
      const video = overviewVideoElementRef.current;
      if (!video || frame.video !== video || video.srcObject !== overviewMediaStream) return;
      const presentedFrames = Number.isFinite(frame.presentedFrames)
        ? Number(frame.presentedFrames)
        : null;
      if (presentedFrames !== null && presentedFrames === lastPresentedFrames) {
        return;
      }
      if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return;
      }
      try {
        const overview = overviewCanvasRef.current;
        if (overview) {
          if (overviewContextCanvas !== overview) {
            overviewContextCanvas = overview;
            overviewContext = overview.getContext('2d');
          }
          if (!overviewContext) {
            onProjectionError?.('remote window overview canvas 2D context is unavailable');
            return;
          }
          if (overview.width > 0 && overview.height > 0) {
            overviewContext.clearRect(0, 0, overview.width, overview.height);
            const source = focusedWindow && overviewCropVisible
              ? focusedWindow
              : { offsetX: 0, offsetY: 0, width: layout.canvasWidth, height: layout.canvasHeight };
            overviewContext.drawImage(
              video,
              source.offsetX,
              source.offsetY,
              source.width,
              source.height,
              0,
              0,
              overview.width,
              overview.height,
            );
          }
        }
        for (const windowSlot of layout.windows) {
          const thumbnail = thumbnailCanvasRefs.current.get(windowSlot.windowId);
          if (!thumbnail || thumbnail.width <= 0 || thumbnail.height <= 0) {
            continue;
          }
          const context = thumbnailContexts.get(thumbnail) ?? thumbnail.getContext('2d');
          if (!context) {
            onProjectionError?.('remote window thumbnail canvas 2D context is unavailable');
            return;
          }
          thumbnailContexts.set(thumbnail, context);
          context.clearRect(0, 0, thumbnail.width, thumbnail.height);
          const scale = Math.min(
            thumbnail.width / Math.max(1, windowSlot.width),
            thumbnail.height / Math.max(1, windowSlot.height),
          );
          const drawWidth = windowSlot.width * scale;
          const drawHeight = windowSlot.height * scale;
          context.drawImage(
            video,
            windowSlot.offsetX,
            windowSlot.offsetY,
            windowSlot.width,
            windowSlot.height,
            (thumbnail.width - drawWidth) / 2,
            (thumbnail.height - drawHeight) / 2,
            drawWidth,
            drawHeight,
          );
        }
      } catch (error) {
        onProjectionError?.(error instanceof Error ? error.message : 'remote window overview canvas draw failed');
        return;
      }
      lastPresentedFrames = presentedFrames;
    };
    const unsubscribe = subscribeDecodedFrame(draw);
    return () => {
      cancelled = true;
      unsubscribe();
      const overview = overviewCanvasRef.current;
      if (overview) {
        overview.width = 0;
        overview.height = 0;
      }
      overviewContext = null;
      overviewContextCanvas = null;
    };
  }, [
    focusedWindow,
    layout,
    onProjectionError,
    overviewCanvasRef,
    overviewCropVisible,
    overviewMediaStream,
    overviewVideoElementRef,
    receiverMediaStream,
    subscribeDecodedFrame,
    thumbnailCanvasRefs,
  ]);
}
