import { useEffect, useState, type RefObject } from 'react';
import { RemoteWindowFrozenFrameBuffer } from '../../lib/remote-window-frozen-frame-buffer';
import type { SurfaceSize } from './remote-window-overlay-helpers';

export function useRemoteWindowFrozenFrame({
  canvasRef, targetKey, frameSize, cropped, decoded, streaming,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  targetKey: string;
  frameSize: SurfaceSize | null;
  cropped: boolean;
  decoded: boolean;
  streaming: boolean;
}) {
  const [buffer] = useState(() => new RemoteWindowFrozenFrameBuffer());
  const available = Boolean(targetKey && buffer.hasFrame(targetKey));
  useEffect(() => {
    if (!targetKey || !canvasRef.current) return;
    if (!decoded) {
      if (available) buffer.paintToCanvas(targetKey, canvasRef.current);
      return;
    }
    if (!frameSize) return;
    const capture = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const source = cropped ? canvas : frameSize;
      buffer.captureFromCanvas(targetKey, canvas, source.width, source.height);
    };
    capture();
    if (!streaming) return;
    const timer = window.setInterval(capture, 5000);
    return () => window.clearInterval(timer);
  }, [available, buffer, canvasRef, targetKey, frameSize, cropped, decoded, streaming]);
  useEffect(() => () => {
    buffer.clearAll();
  }, [buffer]);
  return { buffer, available };
}
