// @policy-table
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  RemoteWindowFrozenFrameBuffer,
  type FrozenFrameSourceRect,
} from '../../lib/remote-window-frozen-frame-buffer';
import type { SurfaceSize } from './remote-window-overlay-helpers';

export interface FrozenFrameAtlasSlot {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
}

export interface FrozenFrameAtlasLayout {
  readonly canvasWidth: number;
  readonly canvasHeight: number;
}

function resolveAtlasFrozenFrameSourceCrop(
  layout: FrozenFrameAtlasLayout | null | undefined,
  slot: FrozenFrameAtlasSlot | null | undefined,
  frameSize: SurfaceSize | null,
): FrozenFrameSourceRect | null {
  return (layout && slot && frameSize)
    ? {
        sx: slot.offsetX * (frameSize.width / Math.max(1, layout.canvasWidth)),
        sy: slot.offsetY * (frameSize.height / Math.max(1, layout.canvasHeight)),
        sw: slot.width * (frameSize.width / Math.max(1, layout.canvasWidth)),
        sh: slot.height * (frameSize.height / Math.max(1, layout.canvasHeight)),
      }
    : null;
}

export function useRemoteWindowFrozenFrame({
  canvasRef, videoRef, targetKey, frameSize, cropped, sourceCrop, atlasLayout, focusedSlot, decoded, streaming, appForegroundActive = true,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  videoRef?: RefObject<HTMLVideoElement | null>;
  targetKey: string;
  frameSize: SurfaceSize | null;
  cropped: boolean;
  sourceCrop?: FrozenFrameSourceRect | null;
  atlasLayout?: FrozenFrameAtlasLayout | null;
  focusedSlot?: FrozenFrameAtlasSlot | null;
  decoded: boolean;
  streaming: boolean;
  appForegroundActive?: boolean;
}) {
  const [buffer] = useState(() => new RemoteWindowFrozenFrameBuffer());
  const [paintFailedKey, setPaintFailedKey] = useState<string | null>(null);
  const [capturedKey, setCapturedKey] = useState<string>('');
  void capturedKey;
  const resolvedSourceCrop = sourceCrop ?? (cropped ? resolveAtlasFrozenFrameSourceCrop(atlasLayout, focusedSlot, frameSize) : null);
  const hasStoredFrame = Boolean(targetKey && buffer.hasFrame(targetKey));
  const available = hasStoredFrame && paintFailedKey !== targetKey;
  const prevForegroundRef = useRef(appForegroundActive);
  const prevStreamingRef = useRef(streaming);
  const frameSizeRef = useRef<SurfaceSize | null>(frameSize);
  frameSizeRef.current = frameSize;
  const resolvedSourceCropRef = useRef<FrozenFrameSourceRect | null>(resolvedSourceCrop);
  resolvedSourceCropRef.current = resolvedSourceCrop;
  const croppedRef = useRef(cropped);
  croppedRef.current = cropped;

  const frameWidth = frameSize?.width ?? 0;
  const frameHeight = frameSize?.height ?? 0;

  const captureNow = useCallback((): boolean => {
    return (!targetKey)
      ? false
      : (() => {
          const video = videoRef?.current ?? null;
          const canvas = canvasRef.current;
          const currentFrameSize = frameSizeRef.current;
          const currentCrop = resolvedSourceCropRef.current;
          const isCropped = croppedRef.current;
          const usableVideo = Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
          const usableCanvas = Boolean(canvas && canvas.width > 0 && canvas.height > 0);
          const captureFromVideo = usableVideo && (!isCropped || Boolean(currentCrop && currentCrop.sw > 0 && currentCrop.sh > 0));
          const mediaSource = captureFromVideo ? video : (usableCanvas ? canvas : null);
          return (!mediaSource)
            ? false
            : (() => {
                const fallbackWidth = usableVideo ? video!.videoWidth : (canvas?.width ?? 0);
                const fallbackHeight = usableVideo ? video!.videoHeight : (canvas?.height ?? 0);
                const destWidth = captureFromVideo && currentCrop && currentCrop.sw > 0
                  ? Math.max(1, Math.round(currentCrop.sw))
                  : isCropped && usableCanvas
                    ? canvas!.width
                    : (currentFrameSize?.width ?? fallbackWidth);
                const destHeight = captureFromVideo && currentCrop && currentCrop.sh > 0
                  ? Math.max(1, Math.round(currentCrop.sh))
                  : isCropped && usableCanvas
                    ? canvas!.height
                    : (currentFrameSize?.height ?? fallbackHeight);
                const ok = buffer.captureFromCanvas(
                  targetKey,
                  mediaSource,
                  destWidth,
                  destHeight,
                  Date.now(),
                  captureFromVideo ? currentCrop : null,
                );
                ((ok)
                  ? (() => {
                      setCapturedKey((prev) => (prev === targetKey ? prev : targetKey));
                      setPaintFailedKey((prev) => (prev === targetKey ? null : prev));
                    })()
                  : undefined);
                return ok;
              })();
        })();
  }, [buffer, canvasRef, targetKey, videoRef]);

  useLayoutEffect(() => {
    return (!targetKey || decoded || !hasStoredFrame || !canvasRef.current)
      ? undefined
      : (() => {
          const painted = buffer.paintToCanvas(targetKey, canvasRef.current);
          setPaintFailedKey(painted ? null : targetKey);
        })();
  }, [buffer, canvasRef, decoded, hasStoredFrame, targetKey]);

  useEffect(() => {
    return (!targetKey || !decoded || frameWidth <= 0 || frameHeight <= 0)
      ? undefined
      : (() => {
          captureNow();
          return (!streaming)
            ? undefined
            : (() => {
                const timer = window.setInterval(captureNow, 2000);
                return () => window.clearInterval(timer);
              })();
        })();
  }, [captureNow, decoded, frameHeight, frameWidth, streaming, targetKey]);

  useEffect(() => {
    const enteringBackground = prevForegroundRef.current && appForegroundActive === false;
    prevForegroundRef.current = appForegroundActive;
    ((enteringBackground) ? (() => { captureNow(); })() : undefined);
  }, [appForegroundActive, captureNow]);

  useEffect(() => {
    const leavingStreaming = prevStreamingRef.current && !streaming;
    prevStreamingRef.current = streaming;
    ((leavingStreaming) ? (() => { captureNow(); })() : undefined);
  }, [captureNow, streaming]);

  useEffect(() => {
    const onVisibilityChange = () => {
      ((typeof document !== 'undefined' && document.visibilityState === 'hidden')
        ? (() => { captureNow(); })()
        : undefined);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [captureNow]);

  useEffect(() => () => {
    buffer.clearAll();
  }, [buffer]);

  return { buffer, available, captureNow };
}
