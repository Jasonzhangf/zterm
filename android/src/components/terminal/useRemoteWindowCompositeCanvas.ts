import { useEffect, useRef, type RefObject } from 'react';
import type { RemoteWindowDecodedFrame } from './useRemoteWindowPlayback';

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
  thumbnailCanvasRefs: RefObject<Map<string, HTMLCanvasElement | null>>;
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
  thumbnailCanvasRefs,
  subscribeDecodedFrame,
  onProjectionError,
}: UseRemoteWindowCompositeCanvasOptions) {
  const focusProjectionRef = useRef({ layout, focusedWindow, overviewMediaStream, pipActive });
  focusProjectionRef.current = { layout, focusedWindow, overviewMediaStream, pipActive };

  useEffect(() => {
    if (!receiverMediaStream || !focusDisplayCanvasRef) {
      return;
    }
    const video = videoElementRef.current;
    if (!video) {
      return;
    }
    if (!subscribeDecodedFrame) {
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
      if (frame.video !== video || video.srcObject !== receiverMediaStream) return;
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
      const sourceW = cropFocus && cropWindow ? Math.max(1, Math.round(cropWindow.width)) : video.videoWidth;
      const sourceH = cropFocus && cropWindow ? Math.max(1, Math.round(cropWindow.height)) : video.videoHeight;
      // Cap the 2D canvas backing store to the actual rendered display pixels (max 1920px long edge,
      // or 640px in PiP) so Android WebView does not allocate/copy a 4K RGBA texture every frame.
      const maxEdge = projection.pipActive ? 640 : 1920;
      const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? Math.min(2, Math.max(1, window.devicePixelRatio))
        : 1;
      const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
      const renderedMaxEdge = rect && rect.width > 16 && rect.height > 16
        ? Math.min(maxEdge, Math.ceil(Math.max(rect.width, rect.height) * dpr))
        : maxEdge;
      const sourceMaxEdge = Math.max(sourceW, sourceH);
      const scaleDown = sourceMaxEdge > renderedMaxEdge ? renderedMaxEdge / sourceMaxEdge : 1;
      const targetW = Math.max(1, Math.round(sourceW * scaleDown));
      const targetH = Math.max(1, Math.round(sourceH * scaleDown));
      if (Math.abs(canvas.width - targetW) > 2 || Math.abs(canvas.height - targetH) > 2) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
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
          const scaleX = video.videoWidth / Math.max(1, cropLayout.canvasWidth);
          const scaleY = video.videoHeight / Math.max(1, cropLayout.canvasHeight);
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
        } else {
          cachedContext.drawImage(video, 0, 0, canvas.width, canvas.height);
        }
        lastPresentedFrames = presentedFrames;
      } catch (error) {
        onProjectionError?.(error instanceof Error ? error.message : 'remote window focus canvas draw failed');
        return;
      }
    };
    const unsubscribe = subscribeDecodedFrame(drawFocus);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [focusDisplayCanvasRef, onProjectionError, receiverMediaStream, subscribeDecodedFrame, videoElementRef]);

  useEffect(() => {
    if (!layout || !receiverMediaStream || !overviewMediaStream) {
      return;
    }
    const video = overviewVideoElementRef.current;
    if (!video) {
      return;
    }
    if (!subscribeDecodedFrame) {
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
      if (frame.video !== video || video.srcObject !== overviewMediaStream) return;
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
