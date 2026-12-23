// @policy-table
import { useEffect, useState, type RefObject } from 'react';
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
  canvasRef, videoRef, targetKey, frameSize, cropped, sourceCrop, atlasLayout, focusedSlot, decoded, streaming,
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
}) {
  const [buffer] = useState(() => new RemoteWindowFrozenFrameBuffer());
  const [paintFailedKey, setPaintFailedKey] = useState<string | null>(null);
  const resolvedSourceCrop = sourceCrop ?? (cropped ? resolveAtlasFrozenFrameSourceCrop(atlasLayout, focusedSlot, frameSize) : null);
  const hasStoredFrame = Boolean(targetKey && buffer.hasFrame(targetKey));
  const available = hasStoredFrame && paintFailedKey !== targetKey;
  useEffect(() => {
return (!targetKey) ? (() => { return; })() : (!decoded) ? (() => {
      ((hasStoredFrame && canvasRef.current) ? (() => {
        const painted = buffer.paintToCanvas(targetKey, canvasRef.current);
        setPaintFailedKey(painted ? null : targetKey);
      })() : undefined);
      return;
    })() : (!frameSize) ? (() => { return; })() : (() => {
const capture = () => {
const video = videoRef?.current ?? null;
const usableVideo = Boolean(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
const captureFromVideo = usableVideo && (!cropped || Boolean(resolvedSourceCrop && resolvedSourceCrop.sw > 0 && resolvedSourceCrop.sh > 0));
const mediaSource = captureFromVideo ? video : canvasRef.current;
return (!mediaSource) ? (() => { return; })() : (() => {
const destWidth = captureFromVideo && resolvedSourceCrop && resolvedSourceCrop.sw > 0
  ? Math.max(1, Math.round(resolvedSourceCrop.sw))
  : cropped && canvasRef.current
    ? canvasRef.current.width
    : frameSize.width;
const destHeight = captureFromVideo && resolvedSourceCrop && resolvedSourceCrop.sh > 0
  ? Math.max(1, Math.round(resolvedSourceCrop.sh))
  : cropped && canvasRef.current
    ? canvasRef.current.height
    : frameSize.height;
const ok = buffer.captureFromCanvas(
  targetKey,
  mediaSource,
  destWidth,
  destHeight,
  Date.now(),
  captureFromVideo ? resolvedSourceCrop : null,
);
((ok) ? (() => { setPaintFailedKey((prev) => (prev === targetKey ? null : prev)); })() : undefined);
})();
};
capture();
return (!streaming) ? (() => { return; })() : (() => {
const timer = window.setInterval(capture, 5000);
return () => window.clearInterval(timer);
})();
})();
}, [buffer, canvasRef, cropped, decoded, frameSize, hasStoredFrame, resolvedSourceCrop, streaming, targetKey, videoRef]);
  useEffect(() => () => {
    buffer.clearAll();
  }, [buffer]);
  return { buffer, available };
}
