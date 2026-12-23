// @policy-table
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { getFloatingLiveSurface } from '../lib/floating-live-surface-registry';
import type { RemoteWindowInputEventPayload } from '../lib/types';
import type { BusinessFloatingMode } from './WorkspaceFloatingWindowOverlay';
import { decideFloatingMirrorRender } from './floating-live-mirror-policy';

export interface FloatingLiveStreamMirrorProps {
  readonly paneKey: string;
  readonly mode: Exclude<BusinessFloatingMode, 'closed'>;
  readonly title: string;
  readonly onActiveWorkspace: boolean;
  readonly onJumpToWorkspace?: () => void;
  readonly sendInput?: (sessionId: string, payload: RemoteWindowInputEventPayload) => unknown;
}

function readDrawableDimensions(
  drawable: HTMLVideoElement | HTMLCanvasElement | null,
): { width: number; height: number } | null {
  return !drawable
    ? null
    : drawable instanceof HTMLVideoElement
      ? (drawable.readyState >= 2 && drawable.videoWidth > 0 && drawable.videoHeight > 0
          ? { width: drawable.videoWidth, height: drawable.videoHeight }
          : null)
      : (drawable.width > 0 && drawable.height > 0
          ? { width: drawable.width, height: drawable.height }
          : null);
}

function computeContainedNormalizedPoint(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  return (rect.width <= 0 || rect.height <= 0)
    ? null
    : (() => {
        const srcW = canvas.width > 0 ? canvas.width : rect.width;
        const srcH = canvas.height > 0 ? canvas.height : rect.height;
        const scale = Math.min(rect.width / srcW, rect.height / srcH);
        const drawW = srcW * scale;
        const drawH = srcH * scale;
        const offsetX = rect.left + (rect.width - drawW) / 2;
        const offsetY = rect.top + (rect.height - drawH) / 2;
        const rawX = (clientX - offsetX) / Math.max(1, drawW);
        const rawY = (clientY - offsetY) / Math.max(1, drawH);
        return {
          x: Math.min(1, Math.max(0, rawX)),
          y: Math.min(1, Math.max(0, rawY)),
        };
      })();
}

export function FloatingLiveStreamMirror({
  paneKey,
  mode,
  title,
  onActiveWorkspace,
  onJumpToWorkspace,
  sendInput,
}: FloatingLiveStreamMirrorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hasDrawable, setHasDrawable] = useState<boolean>(() =>
    Boolean(readDrawableDimensions(getFloatingLiveSurface(paneKey)?.getDrawable() ?? null)),
  );
  const renderDecision = decideFloatingMirrorRender({
    mode,
    hasDrawable,
    onActiveWorkspace,
  });

  useEffect(() => {
    const syncDrawableFlag = () => {
      const dims = readDrawableDimensions(getFloatingLiveSurface(paneKey)?.getDrawable() ?? null);
      setHasDrawable((prev) => (prev === Boolean(dims) ? prev : Boolean(dims)));
    };
    syncDrawableFlag();
    return (!renderDecision.runRafBlit)
      ? undefined
      : (() => {
          let rafId: number | null = null;
          let cancelled = false;
          const blitFrame = () => {
            return cancelled
              ? undefined
              : (() => {
                  const canvas = canvasRef.current;
                  const drawable = getFloatingLiveSurface(paneKey)?.getDrawable() ?? null;
                  const dims = readDrawableDimensions(drawable);
                  setHasDrawable((prev) => (prev === Boolean(dims) ? prev : Boolean(dims)));
                  ((canvas && drawable && dims)
                    ? (() => {
                        ((canvas.width !== dims.width || canvas.height !== dims.height)
                          ? (() => {
                              canvas.width = dims.width;
                              canvas.height = dims.height;
                            })()
                          : undefined);
                        const ctx = canvas.getContext('2d');
                        ((ctx)
                          ? (() => {
                              try {
                                ctx.drawImage(drawable, 0, 0, canvas.width, canvas.height);
                              } catch {
                                // Hold previous painted frame on transient read error; never clear to black.
                              }
                            })()
                          : undefined);
                      })()
                    : undefined);
                  rafId = window.requestAnimationFrame(blitFrame);
                })();
          };
          rafId = window.requestAnimationFrame(blitFrame);
          return () => {
            cancelled = true;
            ((rafId !== null) ? window.cancelAnimationFrame(rafId) : undefined);
          };
        })();
  }, [paneKey, renderDecision.runRafBlit]);

  const dispatchPointer = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    phase: 'down' | 'up',
  ) => {
    const canvas = canvasRef.current;
    const provider = getFloatingLiveSurface(paneKey);
    const sessionCtx = provider?.getSessionContext() ?? null;
    const point = canvas ? computeContainedNormalizedPoint(canvas, event.clientX, event.clientY) : null;
    const mappedButton: 'left' | 'middle' | 'right' = event.button === 2
      ? 'right'
      : event.button === 1
        ? 'middle'
        : 'left';
    return (!renderDecision.interactive || !sendInput || !sessionCtx || !point)
      ? undefined
      : (() => {
          sendInput(sessionCtx.sessionId, {
            streamId: sessionCtx.streamId,
            targetId: sessionCtx.targetId,
            event: {
              kind: 'pointer',
              phase,
              pointerId: event.pointerId,
              button: mappedButton,
              buttons: phase === 'down' ? (mappedButton === 'right' ? 2 : mappedButton === 'middle' ? 4 : 1) : 0,
              x: Math.round(event.clientX),
              y: Math.round(event.clientY),
              normalizedX: point.x,
              normalizedY: point.y,
            },
          });
        })();
  };

  const handleWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const provider = getFloatingLiveSurface(paneKey);
    const sessionCtx = provider?.getSessionContext() ?? null;
    const point = canvas ? computeContainedNormalizedPoint(canvas, event.clientX, event.clientY) : null;
    return (!renderDecision.interactive || !sendInput || !sessionCtx || !point)
      ? undefined
      : (() => {
          sendInput(sessionCtx.sessionId, {
            streamId: sessionCtx.streamId,
            targetId: sessionCtx.targetId,
            event: {
              kind: 'scroll',
              unit: 'pixel',
              deltaX: event.deltaX,
              deltaY: event.deltaY,
              x: Math.round(event.clientX),
              y: Math.round(event.clientY),
              normalizedX: point.x,
              normalizedY: point.y,
            },
          });
        })();
  };

  return (
    <div
      data-testid="floating-live-mirror"
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: '#020617',
        overflow: 'hidden',
      }}
    >
      <canvas
        ref={canvasRef}
        data-testid="floating-live-mirror-canvas"
        aria-label={title}
        onPointerDown={(e) => dispatchPointer(e, 'down')}
        onPointerUp={(e) => dispatchPointer(e, 'up')}
        onWheel={handleWheel}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          touchAction: 'none',
        }}
      />
      {renderDecision.showFallbackBanner ? (
        <div
          data-testid="floating-live-mirror-fallback"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 12,
            background: 'rgba(2, 6, 23, 0.82)',
            color: '#e2e8f0',
            textAlign: 'center',
            fontSize: 12,
          }}
        >
          <span>{`${title} 在其他工作区标签中`}</span>
          {onJumpToWorkspace ? (
            <button
              type="button"
              data-testid="floating-live-mirror-jump-btn"
              onClick={onJumpToWorkspace}
              style={{
                height: 32,
                padding: '0 12px',
                borderRadius: 8,
                border: '1px solid rgba(148, 163, 184, 0.45)',
                background: '#1e293b',
                color: '#f8fafc',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              切回原标签继续查看
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
