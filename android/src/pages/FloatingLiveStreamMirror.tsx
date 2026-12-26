// @policy-table
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { getFloatingLiveSurface, subscribeFloatingLiveSurface } from '../lib/floating-live-surface-registry';
import type { RemoteWindowTouchSurfaceGeometry } from '../lib/remote-window-touch-action-types';
import type { RemoteWindowInputEventPayload } from '../lib/types';
import type { BusinessFloatingMode } from './WorkspaceFloatingWindowOverlay';
import { RemoteWindowVirtualControlsOverlay } from '../components/terminal/RemoteWindowVirtualControlsOverlay';
import type { VirtualMousePosition } from '../components/terminal/remote-window-virtual-mouse';
import { decideFloatingMirrorRender } from './floating-live-mirror-policy';

export interface FloatingLiveStreamMirrorProps {
  readonly paneKey: string;
  readonly mode: Exclude<BusinessFloatingMode, 'closed'>;
  readonly title: string;
  readonly onActiveWorkspace: boolean;
  readonly connectingLiveHost?: boolean;
  readonly onJumpToWorkspace?: () => void;
  readonly onRetryFloating?: () => void;
  readonly onCloseFloating?: () => void;
  readonly onMeasuredAspect?: (aspect: number) => void;
  readonly sendInput?: (sessionId: string, payload: RemoteWindowInputEventPayload) => unknown;
}

interface DrawableSource {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly destW: number;
  readonly destH: number;
  readonly aspect: number;
}

function parseCanvasContentRect(canvas: HTMLCanvasElement): { sx: number; sy: number; sw: number; sh: number } | null {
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

function readDrawableSource(
  drawable: HTMLVideoElement | HTMLCanvasElement | null,
): DrawableSource | null {
  return !drawable
    ? null
    : drawable instanceof HTMLVideoElement
      ? (drawable.readyState >= 2 && drawable.videoWidth > 0 && drawable.videoHeight > 0
          ? {
              sx: 0,
              sy: 0,
              sw: drawable.videoWidth,
              sh: drawable.videoHeight,
              destW: drawable.videoWidth,
              destH: drawable.videoHeight,
              aspect: drawable.videoWidth / drawable.videoHeight,
            }
          : null)
      : (drawable.width > 0 && drawable.height > 0
          && (drawable.dataset?.previewCanvas !== 'true'
            || drawable.hasAttribute('data-preview-ready')
            || Boolean(drawable.dataset?.paneSourceAspect))
          ? (() => {
              const crop = parseCanvasContentRect(drawable);
              const sx = crop ? crop.sx : 0;
              const sy = crop ? crop.sy : 0;
              const sw = crop ? crop.sw : drawable.width;
              const sh = crop ? crop.sh : drawable.height;
              const destW = Math.max(1, Math.round(sw));
              const destH = Math.max(1, Math.round(sh));
              const parsedAspect = Number(drawable.dataset?.paneSourceAspect);
              const aspect = Number.isFinite(parsedAspect) && parsedAspect > 0
                ? parsedAspect
                : destW / Math.max(1, destH);
              return { sx, sy, sw, sh, destW, destH, aspect };
            })()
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
  connectingLiveHost = false,
  onJumpToWorkspace,
  onRetryFloating,
  onCloseFloating,
  onMeasuredAspect,
  sendInput,
}: FloatingLiveStreamMirrorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const virtualMousePosRef = useRef<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const [, setVirtualMousePos] = useState<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const activePointerIdRef = useRef<number | null>(null);
  const lastReportedAspectRef = useRef<number | null>(null);
  const onMeasuredAspectRef = useRef(onMeasuredAspect);
  onMeasuredAspectRef.current = onMeasuredAspect;
  const [inputOpen, setInputOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [hasDrawable, setHasDrawable] = useState<boolean>(() =>
    Boolean(readDrawableSource(getFloatingLiveSurface(paneKey)?.getDrawable() ?? null)),
  );
  const renderDecision = decideFloatingMirrorRender({
    mode,
    hasDrawable,
    onActiveWorkspace,
  });

  useEffect(() => {
    lastReportedAspectRef.current = null;
    activePointerIdRef.current = null;
  }, [paneKey]);

  useEffect(() => {
    ((inputOpen && renderDecision.interactive)
      ? (() => {
          inputRef.current?.focus();
        })()
      : undefined);
  }, [inputOpen, renderDecision.interactive]);

  useEffect(() => {
    const syncDrawableFlag = () => {
      const provider = getFloatingLiveSurface(paneKey);
      const source = readDrawableSource(provider?.getDrawable() ?? null);
      const nextAspect = source?.aspect ?? provider?.getSourceAspect?.() ?? null;
      setHasDrawable((prev) => (prev === Boolean(source) ? prev : Boolean(source)));
      ((typeof nextAspect === 'number' && Number.isFinite(nextAspect) && nextAspect > 0 && onMeasuredAspectRef.current)
        ? (() => {
            const prevAspect = lastReportedAspectRef.current;
            ((prevAspect === null || Math.abs(prevAspect - nextAspect) > 0.01)
              ? (() => {
                  lastReportedAspectRef.current = nextAspect;
                  onMeasuredAspectRef.current?.(nextAspect);
                })()
              : undefined);
          })()
        : undefined);
    };
    syncDrawableFlag();
    const unsubRegistry = subscribeFloatingLiveSurface(paneKey, syncDrawableFlag);
    const pollId = (!renderDecision.runRafBlit && (mode === 'window' || mode === 'expanded'))
      ? window.setInterval(syncDrawableFlag, 250)
      : null;
    return (!renderDecision.runRafBlit)
      ? () => {
          unsubRegistry();
          ((pollId !== null) ? window.clearInterval(pollId) : undefined);
        }
      : (() => {
          let rafId: number | null = null;
          let cancelled = false;
          const blitFrame = () => {
            return cancelled
              ? undefined
              : (() => {
                  const canvas = canvasRef.current;
                  const provider = getFloatingLiveSurface(paneKey);
                  const drawable = provider?.getDrawable() ?? null;
                  const source = readDrawableSource(drawable);
                  const nextAspect = source?.aspect ?? provider?.getSourceAspect?.() ?? null;
                  setHasDrawable((prev) => (prev === Boolean(source) ? prev : Boolean(source)));
                  ((typeof nextAspect === 'number' && Number.isFinite(nextAspect) && nextAspect > 0 && onMeasuredAspectRef.current)
                    ? (() => {
                        const prevAspect = lastReportedAspectRef.current;
                        ((prevAspect === null || Math.abs(prevAspect - nextAspect) > 0.01)
                          ? (() => {
                              lastReportedAspectRef.current = nextAspect;
                              onMeasuredAspectRef.current?.(nextAspect);
                            })()
                          : undefined);
                      })()
                    : undefined);
                  ((canvas && drawable && source)
                    ? (() => {
                        ((canvas.width !== source.destW || canvas.height !== source.destH)
                          ? (() => {
                              canvas.width = source.destW;
                              canvas.height = source.destH;
                            })()
                          : undefined);
                        const ctx = canvas.getContext('2d');
                        ((ctx)
                          ? (() => {
                              try {
                                ctx.drawImage(
                                  drawable,
                                  source.sx,
                                  source.sy,
                                  source.sw,
                                  source.sh,
                                  0,
                                  0,
                                  canvas.width,
                                  canvas.height,
                                );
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
            unsubRegistry();
            ((pollId !== null) ? window.clearInterval(pollId) : undefined);
            ((rafId !== null) ? window.cancelAnimationFrame(rafId) : undefined);
          };
        })();
  }, [mode, paneKey, renderDecision.runRafBlit]);

  const resolveFloatingSurfaceGeometry = useCallback((): RemoteWindowTouchSurfaceGeometry | null => {
    const canvas = canvasRef.current;
    const rect = canvas ? canvas.getBoundingClientRect() : null;
    const provider = getFloatingLiveSurface(paneKey);
    const source = readDrawableSource(provider?.getDrawable() ?? null);
    const srcW = source?.destW ?? (canvas && canvas.width > 0 ? canvas.width : rect?.width ?? 0);
    const srcH = source?.destH ?? (canvas && canvas.height > 0 ? canvas.height : rect?.height ?? 0);
    return (!rect || rect.width <= 0 || rect.height <= 0 || srcW <= 0 || srcH <= 0)
      ? null
      : (() => {
          const scale = Math.min(rect.width / srcW, rect.height / srcH);
          const drawW = srcW * scale;
          const drawH = srcH * scale;
          return {
            surfaceRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
            contentRect: {
              left: (rect.width - drawW) / 2,
              top: (rect.height - drawH) / 2,
              width: drawW,
              height: drawH,
            },
            sourceRect: { x: 0, y: 0, width: srcW, height: srcH },
            atlasNormCrop: null,
          };
        })();
  }, [paneKey]);

  const emitFloatingActionInput = useCallback((
    event: RemoteWindowInputEventPayload['event'],
    _lane?: 'reliable' | 'continuous',
  ) => {
    const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
    return (!renderDecision.interactive || !sendInput || !sessionCtx)
      ? undefined
      : (() => {
          sendInput(sessionCtx.sessionId, {
            streamId: sessionCtx.streamId,
            targetId: sessionCtx.targetId,
            event,
          });
        })();
  }, [paneKey, renderDecision.interactive, sendInput]);

  const publishFloatingInputContext = useCallback(() => {}, []);

  const sendTextToFloating = (text: string) => {
    const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
    return (!renderDecision.interactive || !sendInput || !sessionCtx || !text)
      ? undefined
      : (() => {
          sendInput(sessionCtx.sessionId, {
            streamId: sessionCtx.streamId,
            targetId: sessionCtx.targetId,
            event: {
              kind: 'key',
              phase: 'down',
              key: text,
              code: '',
              text,
            },
          });
        })();
  };

  const sendKeyToFloating = (key: string, code: string) => {
    const sessionCtx = getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
    return (!renderDecision.interactive || !sendInput || !sessionCtx)
      ? undefined
      : (() => {
          sendInput(sessionCtx.sessionId, {
            streamId: sessionCtx.streamId,
            targetId: sessionCtx.targetId,
            event: { kind: 'key', phase: 'down', key, code },
          });
          sendInput(sessionCtx.sessionId, {
            streamId: sessionCtx.streamId,
            targetId: sessionCtx.targetId,
            event: { kind: 'key', phase: 'up', key, code },
          });
        })();
  };

  const submitFloatingDraft = () => {
    return draft.length > 0
      ? (() => {
          sendTextToFloating(draft);
          setDraft('');
        })()
      : sendKeyToFloating('Enter', 'Enter');
  };

  const dispatchPointer = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    phase: 'down' | 'move' | 'up',
  ) => {
    event.stopPropagation();
    const canvas = canvasRef.current;
    const provider = getFloatingLiveSurface(paneKey);
    const sessionCtx = provider?.getSessionContext() ?? null;
    const point = canvas ? computeContainedNormalizedPoint(canvas, event.clientX, event.clientY) : null;
    const mappedButton: 'left' | 'middle' | 'right' = event.button === 2
      ? 'right'
      : event.button === 1
        ? 'middle'
        : 'left';
    const pressedMask = phase === 'up'
      ? 0
      : mappedButton === 'right'
        ? 2
        : mappedButton === 'middle'
          ? 4
          : 1;
    ((phase === 'down')
      ? (() => {
          activePointerIdRef.current = event.pointerId;
          event.currentTarget.setPointerCapture?.(event.pointerId);
        })()
      : (phase === 'up' && activePointerIdRef.current === event.pointerId)
        ? (() => {
            activePointerIdRef.current = null;
            event.currentTarget.releasePointerCapture?.(event.pointerId);
          })()
        : undefined);
    const allowMove = phase !== 'move' || activePointerIdRef.current === event.pointerId;
    return (!allowMove || !renderDecision.interactive || !sendInput || !sessionCtx || !point)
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
              buttons: pressedMask,
              x: Math.round(event.clientX),
              y: Math.round(event.clientY),
              normalizedX: point.x,
              normalizedY: point.y,
            },
          });
        })();
  };

  const handleWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    event.stopPropagation();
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

  const floatingBtnStyle = {
    height: 26,
    padding: '0 7px',
    borderRadius: 6,
    border: '1px solid rgba(148, 163, 184, 0.35)',
    background: 'rgba(15, 23, 42, 0.92)',
    color: '#e2e8f0',
    fontSize: 11,
    fontWeight: 600,
    flexShrink: 0,
    cursor: 'pointer',
  } as const;

  return (
    <div
      data-testid="floating-live-mirror"
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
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
        onPointerMove={(e) => dispatchPointer(e, 'move')}
        onPointerUp={(e) => dispatchPointer(e, 'up')}
        onPointerCancel={(e) => dispatchPointer(e, 'up')}
        onWheel={handleWheel}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          touchAction: 'none',
        }}
      />
      <RemoteWindowVirtualControlsOverlay
        active={renderDecision.interactive && !Boolean(getFloatingLiveSurface(paneKey)?.getSessionContext()?.targetId?.startsWith('android-display:'))}
        virtualMousePosRef={virtualMousePosRef}
        setVirtualMousePos={setVirtualMousePos}
        resolveSurfaceInputGeometry={resolveFloatingSurfaceGeometry}
        emitRemoteWindowActionInput={emitFloatingActionInput}
        publishRemoteWindowInputContext={publishFloatingInputContext}
        portalContainer={null}
      />
      {renderDecision.interactive && !inputOpen ? (
        <button
          type="button"
          data-testid="floating-mirror-input-toggle"
          aria-label="输入到浮窗"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setInputOpen(true);
          }}
          style={{
            position: 'absolute',
            left: 8,
            bottom: 8,
            height: 28,
            padding: '0 10px',
            borderRadius: 999,
            border: '1px solid rgba(56, 189, 248, 0.5)',
            background: 'rgba(15, 23, 42, 0.88)',
            color: '#e0f2fe',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            zIndex: 5,
          }}
        >
          输入
        </button>
      ) : null}
      {renderDecision.interactive && inputOpen ? (
        <div
          data-testid="floating-mirror-input-bar"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            left: 6,
            right: 40,
            bottom: 6,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: 4,
            borderRadius: 8,
            border: '1px solid rgba(148, 163, 184, 0.4)',
            background: 'rgba(15, 23, 42, 0.94)',
            zIndex: 6,
            overflowX: 'auto',
          }}
        >
          <input
            ref={inputRef}
            data-testid="floating-mirror-text-input"
            aria-label="输入到浮窗"
            placeholder="输入到浮窗..."
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              ((e.key === 'Enter')
                ? (() => {
                    e.preventDefault();
                    submitFloatingDraft();
                  })()
                : (e.key === 'Escape')
                  ? (() => {
                      e.preventDefault();
                      sendKeyToFloating('Escape', 'Escape');
                    })()
                  : undefined);
            }}
            style={{
              flex: 1,
              minWidth: 72,
              height: 26,
              padding: '0 8px',
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.35)',
              background: '#0f172a',
              color: '#f8fafc',
              fontSize: 12,
              outline: 'none',
            }}
          />
          <button
            type="button"
            data-testid="floating-mirror-send-btn"
            aria-label="发送到浮窗"
            onPointerDown={(e) => e.preventDefault()}
            onClick={submitFloatingDraft}
            style={{ ...floatingBtnStyle, borderColor: 'rgba(56, 189, 248, 0.55)', color: '#bae6fd' }}
          >
            发送
          </button>
          <button
            type="button"
            data-testid="floating-mirror-enter-btn"
            aria-label="浮窗回车"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendKeyToFloating('Enter', 'Enter')}
            style={floatingBtnStyle}
          >
            回车
          </button>
          <button
            type="button"
            data-testid="floating-mirror-bksp-btn"
            aria-label="浮窗退格"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendKeyToFloating('Backspace', 'Backspace')}
            style={floatingBtnStyle}
          >
            退格
          </button>
          <button
            type="button"
            data-testid="floating-mirror-esc-btn"
            aria-label="浮窗Esc"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => sendKeyToFloating('Escape', 'Escape')}
            style={floatingBtnStyle}
          >
            Esc
          </button>
          <button
            type="button"
            data-testid="floating-mirror-input-close"
            aria-label="收起浮窗输入"
            onClick={() => setInputOpen(false)}
            style={floatingBtnStyle}
          >
            收起
          </button>
        </div>
      ) : null}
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
          <span>{connectingLiveHost ? `${title} 正在连接浮窗画面…` : `${title} 在其他工作区标签中`}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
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
            {onRetryFloating ? (
              <button
                type="button"
                data-testid="floating-live-mirror-retry-btn"
                onClick={onRetryFloating}
                style={{
                  height: 32,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(56, 189, 248, 0.55)',
                  background: 'rgba(14, 165, 233, 0.22)',
                  color: '#bae6fd',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                重试
              </button>
            ) : null}
            {onCloseFloating ? (
              <button
                type="button"
                data-testid="floating-live-mirror-close-btn"
                onClick={onCloseFloating}
                style={{
                  height: 32,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(248, 113, 113, 0.55)',
                  background: 'rgba(239, 68, 68, 0.22)',
                  color: '#fecaca',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                关闭浮窗
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
