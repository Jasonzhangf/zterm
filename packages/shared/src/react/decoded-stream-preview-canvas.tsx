import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  createDecodedCanvasConsumer,
  globalDecodedFrameSourceHub,
  type DecodedFrameSourceHub,
} from '../media-decode/index';

export interface DecodedStreamPreviewCanvasProps {
  readonly sourceKey: string;
  readonly hub?: DecodedFrameSourceHub;
  readonly minIntervalMs?: number;
  readonly preferGpu?: boolean;
  readonly mainStagePreview?: boolean;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly fallbackCanvasRef?: (canvas: HTMLCanvasElement | null) => void;
}

export function DecodedStreamPreviewCanvas({
  sourceKey,
  hub = globalDecodedFrameSourceHub,
  minIntervalMs = 120,
  preferGpu = false,
  mainStagePreview = false,
  className,
  style,
  fallbackCanvasRef,
}: DecodedStreamPreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fallbackRef = useRef(fallbackCanvasRef);
  fallbackRef.current = fallbackCanvasRef;
  const [hubActive, setHubActive] = useState<boolean>(() => hub.hasSource(sourceKey));

  const setNodeRef = useCallback((node: HTMLCanvasElement | null) => {
    canvasRef.current = node;
    fallbackRef.current?.(node);
  }, []);

  useEffect(() => {
    setHubActive(hub.hasSource(sourceKey));
    const consumer = createDecodedCanvasConsumer({
      hub,
      keyOrAlias: sourceKey,
      consumerKind: 'preview',
      getCanvas: () => canvasRef.current,
      eventDriven: true,
      preferGpu,
      minIntervalMs,
      fitToClientBox: true,
      maxPixelDimension: 480,
      onFrameAvailability: (hasFrame) => {
        const active = hub.hasSource(sourceKey);
        setHubActive((prev) => (prev === active ? prev : active));
        const canvas = canvasRef.current;
        if (canvas && hasFrame && active) {
          canvas.setAttribute('data-preview-ready', 'true');
        }
      },
      onAspect: (aspect) => {
        const canvas = canvasRef.current;
        if (canvas && Number.isFinite(aspect) && aspect > 0) {
          canvas.dataset.paneSourceAspect = String(aspect);
        }
      },
    });
    return () => {
      consumer.dispose();
    };
  }, [hub, minIntervalMs, preferGpu, sourceKey]);

  return (
    <canvas
      ref={setNodeRef}
      className={className}
      data-preview-canvas="true"
      data-main-stage-preview={mainStagePreview ? 'true' : undefined}
      data-hub-preview-consumer={hubActive ? 'true' : undefined}
      style={style}
    />
  );
}
