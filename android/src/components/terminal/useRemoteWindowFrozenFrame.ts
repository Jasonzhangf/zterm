// @policy-table
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  RemoteWindowFrozenFrameBuffer,
  sharedRemoteWindowFrozenFrameBuffer,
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

function buildClampedAtlasCrop(
  layout: FrozenFrameAtlasLayout,
  slot: FrozenFrameAtlasSlot,
  videoSize: SurfaceSize,
): FrozenFrameSourceRect {
  const scaleX = videoSize.width / Math.max(1, layout.canvasWidth);
  const scaleY = videoSize.height / Math.max(1, layout.canvasHeight);
  const sx = Math.max(0, Math.min(videoSize.width - 1, slot.offsetX * scaleX));
  const sy = Math.max(0, Math.min(videoSize.height - 1, slot.offsetY * scaleY));
  const sw = Math.max(1, Math.min(videoSize.width - sx, slot.width * scaleX));
  const sh = Math.max(1, Math.min(videoSize.height - sy, slot.height * scaleY));
  return { sx, sy, sw, sh };
}

function resolveAtlasFrozenFrameSourceCrop(
  layout: FrozenFrameAtlasLayout | null | undefined,
  slot: FrozenFrameAtlasSlot | null | undefined,
  videoSize: SurfaceSize | null,
): FrozenFrameSourceRect | null {
  return (layout && slot && videoSize && videoSize.width > 0 && videoSize.height > 0)
    ? buildClampedAtlasCrop(layout, slot, videoSize)
    : null;
}

function parsePreviewContentRect(canvas: HTMLCanvasElement): FrozenFrameSourceRect | null {
  const raw = canvas.dataset?.paneContentRect;
  const parts = raw ? raw.split(',').map((item) => Number(item)) : [];
  const valid = parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2]! > 0 && parts[3]! > 0;
  return !valid
    ? null
    : (() => {
        const sx = Math.max(0, Math.min(canvas.width, parts[0]!));
        const sy = Math.max(0, Math.min(canvas.height, parts[1]!));
        const sw = Math.max(1, Math.min(canvas.width - sx, parts[2]!));
        const sh = Math.max(1, Math.min(canvas.height - sy, parts[3]!));
        return { sx, sy, sw, sh };
      })();
}

export function useRemoteWindowFrozenFrame({
  canvasRef,
  sourceCanvasRef,
  previewCanvasMap,
  videoRef,
  targetKey,
  frameSize,
  cropped,
  sourceCrop,
  atlasLayout,
  focusedSlot,
  decoded,
  streaming,
  appForegroundActive = true,
  buffer: externalBuffer,
  clearOnUnmount = false,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  sourceCanvasRef?: RefObject<HTMLCanvasElement | null>;
  previewCanvasMap?: Pick<Map<string, HTMLCanvasElement>, 'get'>;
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
  buffer?: RemoteWindowFrozenFrameBuffer;
  clearOnUnmount?: boolean;
}) {
  const [fallbackBuffer] = useState(() => sharedRemoteWindowFrozenFrameBuffer);
  const buffer = externalBuffer ?? fallbackBuffer;
  const [paintFailedKey, setPaintFailedKey] = useState<string | null>(null);
  const [capturedKey, setCapturedKey] = useState<string>('');
  void capturedKey;
  const resolvedSourceCrop = sourceCrop ?? (cropped ? resolveAtlasFrozenFrameSourceCrop(atlasLayout, focusedSlot, frameSize) : null);
  const hasStoredFrame = Boolean(targetKey && buffer.hasFrame(targetKey));
  const available = hasStoredFrame && paintFailedKey !== targetKey;
  const prevForegroundRef = useRef(appForegroundActive);
  const prevStreamingRef = useRef(streaming);
  const sourceCropRef = useRef<FrozenFrameSourceRect | null>(sourceCrop ?? null);
  sourceCropRef.current = sourceCrop ?? null;
  const atlasLayoutRef = useRef<FrozenFrameAtlasLayout | null>(atlasLayout ?? null);
  atlasLayoutRef.current = atlasLayout ?? null;
  const focusedSlotRef = useRef<FrozenFrameAtlasSlot | null>(focusedSlot ?? null);
  focusedSlotRef.current = focusedSlot ?? null;
  const croppedRef = useRef(cropped);
  croppedRef.current = cropped;
  const decodedRef = useRef(decoded);
  decodedRef.current = decoded;

  void resolvedSourceCrop;
  const frameWidth = frameSize?.width ?? 0;
  const frameHeight = frameSize?.height ?? 0;

  const sourceCanvasRefHolder = useRef(sourceCanvasRef);
  sourceCanvasRefHolder.current = sourceCanvasRef;
  const previewCanvasMapRef = useRef(previewCanvasMap);
  previewCanvasMapRef.current = previewCanvasMap;

  const captureNow = useCallback((): boolean => {
    return (!targetKey)
      ? false
      : (() => {
          const video = videoRef?.current ?? null;
          const liveCanvas = sourceCanvasRefHolder.current?.current ?? null;
          const previewCanvas = previewCanvasMapRef.current?.get(targetKey) ?? null;
          const explicitSourceCrop = sourceCropRef.current;
          const currentAtlasLayout = atlasLayoutRef.current;
          const currentFocusedSlot = focusedSlotRef.current;
          const isCropped = croppedRef.current;
          const isDecoded = decodedRef.current;
          const existingSize = buffer.getFrameSize(targetKey);
          const allowUnverifiedInitial = !existingSize;
          const usableVideo = Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
          const videoSize = usableVideo ? { width: video!.videoWidth, height: video!.videoHeight } : null;
          const videoAspect = videoSize ? videoSize.width / Math.max(1, videoSize.height) : 0;
          const layoutAspect = currentAtlasLayout ? currentAtlasLayout.canvasWidth / Math.max(1, currentAtlasLayout.canvasHeight) : 0;
          const atlasAspectAligned = Boolean(
            currentAtlasLayout
            && videoSize
            && Math.abs(videoAspect - layoutAspect) / Math.max(0.01, layoutAspect) <= 0.15,
          );
          const videoCrop = explicitSourceCrop
            ?? (isCropped && atlasAspectAligned
              ? resolveAtlasFrozenFrameSourceCrop(currentAtlasLayout, currentFocusedSlot, videoSize)
              : null);
          const usablePreview = Boolean(
            previewCanvas
            && previewCanvas.width > 0
            && previewCanvas.height > 0
            && previewCanvas.hasAttribute('data-preview-ready'),
          );
          const usableLiveCanvas = Boolean(liveCanvas && liveCanvas.width > 0 && liveCanvas.height > 0);
          const canCaptureLive = isDecoded || allowUnverifiedInitial;
          const captureFromVideo = usableVideo && canCaptureLive && (!isCropped || Boolean(videoCrop && videoCrop.sw > 0 && videoCrop.sh > 0));
          const captureFromLiveCanvas = !captureFromVideo && usableLiveCanvas && canCaptureLive;
          const captureFromPreview = !captureFromVideo && !captureFromLiveCanvas && usablePreview && !existingSize;
          const mediaSource = captureFromVideo
            ? video
            : captureFromLiveCanvas
              ? liveCanvas
              : captureFromPreview
                ? previewCanvas
                : null;
          const previewCrop = captureFromPreview && previewCanvas
            ? parsePreviewContentRect(previewCanvas)
            : null;
          const activeCrop = captureFromVideo ? videoCrop : previewCrop;
          return (!mediaSource)
            ? false
            : (() => {
                const sourceWidth = captureFromVideo
                  ? videoSize!.width
                  : captureFromLiveCanvas
                    ? liveCanvas!.width
                    : (previewCanvas?.width ?? 0);
                const sourceHeight = captureFromVideo
                  ? videoSize!.height
                  : captureFromLiveCanvas
                    ? liveCanvas!.height
                    : (previewCanvas?.height ?? 0);
                const destWidth = activeCrop && activeCrop.sw > 0
                  ? Math.max(1, Math.round(activeCrop.sw))
                  : sourceWidth;
                const destHeight = activeCrop && activeCrop.sh > 0
                  ? Math.max(1, Math.round(activeCrop.sh))
                  : sourceHeight;
                const existingIsCrisp = Boolean(existingSize && Math.max(existingSize.width, existingSize.height) >= 480);
                const incomingIsTiny = Math.max(destWidth, destHeight) < 360;
                const downgradeBlocked = existingIsCrisp && incomingIsTiny;
                return (downgradeBlocked)
                  ? false
                  : (() => {
                      const ok = buffer.captureFromCanvas(
                        targetKey,
                        mediaSource,
                        destWidth,
                        destHeight,
                        Date.now(),
                        activeCrop,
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
        })();
  }, [buffer, targetKey, videoRef]);

  useLayoutEffect(() => {
    return (!targetKey || decoded || !hasStoredFrame || !canvasRef.current)
      ? undefined
      : (() => {
          const painted = buffer.paintToCanvas(targetKey, canvasRef.current);
          setPaintFailedKey(painted ? null : targetKey);
        })();
  }, [buffer, canvasRef, decoded, hasStoredFrame, streaming, targetKey]);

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
    ((clearOnUnmount) ? (() => { buffer.clearAll(); })() : undefined);
  }, [buffer, clearOnUnmount]);

  return { buffer, available, captureNow };
}
