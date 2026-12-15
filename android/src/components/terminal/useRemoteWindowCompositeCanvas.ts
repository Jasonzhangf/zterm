import { useEffect, useRef, type RefObject } from 'react';
import type { RemoteWindowDecodedFrame } from './useRemoteWindowPlayback';
import { resolveRemoteWindowCanvasPixelSize } from './remote-window-overlay-helpers';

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
  // Preview refs may be attached by siblings after the main canvas layout effect.
  useEffect(() => {
    if (workspaceAtlasPreviews && focusedWindow) redrawDecodedFrame.current?.();
  }, [workspaceAtlasPreviews, focusedWindow?.windowId, focusedWindow?.offsetX, focusedWindow?.offsetY,
    focusedWindow?.width, focusedWindow?.height, layout?.canvasWidth, layout?.canvasHeight]);

  useEffect(() => {
    if (!receiverMediaStream || !focusDisplayCanvasRef || !subscribeDecodedFrame) {
      return;
    }
    let cancelled = false;
    let lastPresentedFrames: number | null = null;
    let cachedCanvas: HTMLCanvasElement | null = null;
    let cachedContext: CanvasRenderingContext2D | null = null;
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
      if (workspaceAtlasPreviews && !cropFocus) return;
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
        cachedCanvas = canvas;
        cachedContext = canvas.getContext('2d', { alpha: false, desynchronized: true }) ?? canvas.getContext('2d');
      }
      if (!cachedContext) {
        onProjectionError?.('remote window focus canvas 2D context is unavailable');
        return;
      }
      try {
        if (cropFocus && cropLayout && cropWindow) {
          cachedContext.drawImage(
            video,
            cropWindow.offsetX * scaleX,
            cropWindow.offsetY * scaleY,
            cropWindow.width * scaleX,
            cropWindow.height * scaleY,
            0,
            0,
            canvas.width,
            canvas.height,
          );
          publishSourceAspect(canvas, sourceW, sourceH);
          for (const windowSlot of cropLayout.windows) {
            const suffixId = windowSlot.windowId.includes(':')
              ? (windowSlot.windowId.split(':').pop() ?? '')
              : '';
            const thumbnail = workspaceAtlasPreviews
              ? workspaceAtlasPreviews.get(windowSlot.windowId)
              : thumbnailCanvasRefs.current.get(windowSlot.windowId) ?? (suffixId ? thumbnailCanvasRefs.current.get(suffixId) : null);
            if (!thumbnail) continue;
            const sourceW = windowSlot.width * scaleX;
            const sourceH = windowSlot.height * scaleY;
            if (workspaceAtlasPreviews) {
              // Store the unpadded slot. CSS can reframe it even when a static
              // video produces no new decoded frame during a pane resize.
              const { clientWidth, clientHeight } = thumbnail;
              if (!clientWidth || !clientHeight || sourceW <= 0 || sourceH <= 0) continue;
              const ratio = Math.min(1, (window.devicePixelRatio || 1)
                * Math.max(clientWidth / sourceW, clientHeight / sourceH));
              const w = Math.max(1, Math.round(sourceW * ratio));
              const h = Math.max(1, Math.round(sourceH * ratio));
              if (thumbnail.width !== w) thumbnail.width = w;
              if (thumbnail.height !== h) thumbnail.height = h;
            }
            if (thumbnail.width <= 0 || thumbnail.height <= 0) {
              continue;
            }
            const thumbCtx = thumbnail.getContext('2d');
            if (!thumbCtx) continue;
            let drawW = thumbnail.width;
            let drawH = thumbnail.height;
            if (!workspaceAtlasPreviews) {
              thumbCtx.clearRect(0, 0, drawW, drawH);
              const fitScale = Math.min(drawW / Math.max(1, sourceW), drawH / Math.max(1, sourceH));
              drawW = sourceW * fitScale;
              drawH = sourceH * fitScale;
            }
            thumbCtx.drawImage(
              video,
              windowSlot.offsetX * scaleX,
              windowSlot.offsetY * scaleY,
              sourceW,
              sourceH,
              (thumbnail.width - drawW) / 2,
              (thumbnail.height - drawH) / 2,
              drawW,
              drawH,
            );
            if (workspaceAtlasPreviews) {
              publishSourceAspect(thumbnail, sourceW, sourceH);
              if (!thumbnail.hasAttribute('data-preview-ready')) thumbnail.setAttribute('data-preview-ready', '');
            }
          }
        } else {
          cachedContext.drawImage(video, 0, 0, canvas.width, canvas.height);
          publishSourceAspect(canvas, sourceW, sourceH);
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
    const thumbnailContexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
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
