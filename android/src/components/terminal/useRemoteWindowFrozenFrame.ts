import { useEffect, useState, type RefObject } from 'react';
import { RemoteWindowFrozenFrameBuffer } from '../../lib/remote-window-frozen-frame-buffer';
import type { SurfaceSize } from './remote-window-overlay-helpers';

export function useRemoteWindowFrozenFrame({
  canvasRef, videoRef, targetKey, frameSize, cropped, decoded, streaming,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  videoRef?: RefObject<HTMLVideoElement | null>;
  targetKey: string;
  frameSize: SurfaceSize | null;
  cropped: boolean;
  decoded: boolean;
  streaming: boolean;
}) {
  const [buffer] = useState(() => new RemoteWindowFrozenFrameBuffer());
  const available = Boolean(targetKey && buffer.hasFrame(targetKey));
  useEffect(() => {
    if (!targetKey) return;
    if (!decoded) {
      if (available && canvasRef.current) buffer.paintToCanvas(targetKey, canvasRef.current);
      return;
    }
    if (!frameSize) return;
    const capture = () => {
      const mediaSource = cropped ? canvasRef.current : (canvasRef.current ?? videoRef?.current);
      if (!mediaSource) return;
      if (mediaSource instanceof HTMLVideoElement && mediaSource.readyState < 2) return;
      const source = cropped && canvasRef.current ? canvasRef.current : frameSize;
      buffer.captureFromCanvas(targetKey, mediaSource, source.width, source.height);
    };
    capture();
    if (!streaming) return;
    const timer = window.setInterval(capture, 5000);
    return () => window.clearInterval(timer);
  }, [available, buffer, canvasRef, videoRef, targetKey, frameSize, cropped, decoded, streaming]);
  useEffect(() => () => {
    buffer.clearAll();
  }, [buffer]);
  return { buffer, available };
}
