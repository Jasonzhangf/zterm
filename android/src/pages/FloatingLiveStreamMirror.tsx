// @policy-pep
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import {
  createDecodedCanvasConsumer,
  globalDecodedFrameSourceHub,
} from '@zterm/shared';
import { getFloatingLiveSurface, subscribeFloatingLiveSurface } from '../lib/floating-live-surface-registry';
import {
  REMOTE_WINDOW_LONG_PRESS_MS,
  createRemoteWindowTouchPointerState,
  resolveRemoteWindowTouchLongPressRuntime,
  resolveRemoteWindowTouchPointerCancelRuntime,
  resolveRemoteWindowTouchPointerDownRuntime,
  resolveRemoteWindowTouchPointerMoveRuntime,
  resolveRemoteWindowTouchPointerUpRuntime,
  type RemoteWindowTouchPointerSample,
  type RemoteWindowTouchPointerState,
  type RemoteWindowTouchSurfaceGeometry,
} from '../lib/remote-window-touch-action-runtime';
import {
  readRemoteWindowTouchScrollFraction,
  readRemoteWindowTouchScrollInverted,
} from '../components/terminal/remote-window-overlay-storage';
import type { RemoteWindowInputEventPayload } from '../lib/types';
import type { BusinessFloatingMode } from './WorkspaceFloatingWindowOverlay';
import { RemoteWindowVirtualControlsOverlay } from '../components/terminal/RemoteWindowVirtualControlsOverlay';
import { VirtualMouseCursor, resolveVirtualCursorStageStyle, type VirtualMousePosition } from '../components/terminal/remote-window-virtual-mouse';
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
  readonly onFocusFloating?: () => void;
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
  if (!valid) return null;
  const sx = Math.max(0, Math.min(canvas.width, parts[0]!));
  const sy = Math.max(0, Math.min(canvas.height, parts[1]!));
  const sw = Math.max(1, Math.min(canvas.width - sx, parts[2]!));
  const sh = Math.max(1, Math.min(canvas.height - sy, parts[3]!));
  return { sx, sy, sw, sh };
}

function readDrawableSource(
  drawable: HTMLVideoElement | HTMLCanvasElement | null,
): DrawableSource | null {
  if (!drawable) return null;
  if (drawable instanceof HTMLVideoElement) {
    return drawable.readyState >= 2 && drawable.videoWidth > 0 && drawable.videoHeight > 0
      ? {
          sx: 0,
          sy: 0,
          sw: drawable.videoWidth,
          sh: drawable.videoHeight,
          destW: drawable.videoWidth,
          destH: drawable.videoHeight,
          aspect: drawable.videoWidth / drawable.videoHeight,
        }
      : null;
  }
  if (drawable.width > 0 && drawable.height > 0
    && (drawable.dataset?.previewCanvas !== 'true'
      || drawable.hasAttribute('data-preview-ready')
      || Boolean(drawable.dataset?.paneSourceAspect))) {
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
  }
  return null;
}

function computeContainedNormalizedPoint(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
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
  onFocusFloating,
  sendInput,
}: FloatingLiveStreamMirrorProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const virtualMousePosRef = useRef<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const [virtualMousePos, setVirtualMousePos] = useState<VirtualMousePosition>({ normX: 0.5, normY: 0.5 });
  const [floatingCursorNeeded, setFloatingCursorNeeded] = useState(false);
  const activePointerIdRef = useRef<number | null>(null);
  const touchGestureRef = useRef<RemoteWindowTouchPointerState>(createRemoteWindowTouchPointerState());
  const touchLongPressTimerRef = useRef<number | null>(null);
  const lastReportedAspectRef = useRef<number | null>(null);
  const onMeasuredAspectRef = useRef(onMeasuredAspect);
  onMeasuredAspectRef.current = onMeasuredAspect;
  const [hasDrawable, setHasDrawable] = useState<boolean>(() =>
    Boolean(globalDecodedFrameSourceHub.readFrameView(paneKey))
    || Boolean(readDrawableSource(getFloatingLiveSurface(paneKey)?.getDrawable() ?? null)),
  );
  const renderDecision = decideFloatingMirrorRender({
    mode,
    hasDrawable,
    onActiveWorkspace,
  });

  const readSessionContext = useCallback(() => {
    const meta = globalDecodedFrameSourceHub.readSessionMeta(paneKey);
    if (meta) {
      return {
        sessionId: meta.sessionId,
        streamId: meta.streamId,
        targetId: meta.targetId,
        ...(meta.pasteShortcut ? { pasteShortcut: meta.pasteShortcut } : {}),
      };
    }
    return getFloatingLiveSurface(paneKey)?.getSessionContext() ?? null;
  }, [paneKey]);

  const clearTouchLongPressTimer = useCallback(() => {
    (touchLongPressTimerRef.current !== null)
      && (window.clearTimeout(touchLongPressTimerRef.current), (touchLongPressTimerRef.current = null));
  }, []);

  useEffect(() => {
    lastReportedAspectRef.current = null;
    activePointerIdRef.current = null;
    clearTouchLongPressTimer();
    touchGestureRef.current = createRemoteWindowTouchPointerState();
    return () => {
      clearTouchLongPressTimer();
    };
  }, [clearTouchLongPressTimer, paneKey]);

  useEffect(() => {
    const reportAspect = (nextAspect: number) => {
      if (typeof nextAspect === 'number' && Number.isFinite(nextAspect) && nextAspect > 0 && onMeasuredAspectRef.current) {
        const prevAspect = lastReportedAspectRef.current;
        if (prevAspect === null || Math.abs(prevAspect - nextAspect) > 0.01) {
          lastReportedAspectRef.current = nextAspect;
          onMeasuredAspectRef.current?.(nextAspect);
        }
      }
    };
    const buildLegacyFallback = () => {
      const provider = getFloatingLiveSurface(paneKey);
      if (!provider) {
        return null;
      }
      return {
        getDrawable: () => provider.getDrawable(),
        getCropRect: (drawableW: number, drawableH: number) => {
          const drawable = provider.getDrawable();
          if (drawable instanceof HTMLCanvasElement) {
            const crop = parseCanvasContentRect(drawable);
            if (crop) {
              return crop;
            }
          }
          return { sx: 0, sy: 0, sw: drawableW, sh: drawableH };
        },
        getIntrinsicAspect: () => {
          const drawable = provider.getDrawable();
          if (drawable instanceof HTMLCanvasElement) {
            const parsed = Number(drawable.dataset?.paneSourceAspect);
            if (Number.isFinite(parsed) && parsed > 0) {
              return parsed;
            }
          }
          return provider.getSourceAspect?.() ?? null;
        },
      };
    };
    const consumer = createDecodedCanvasConsumer({
      hub: globalDecodedFrameSourceHub,
      keyOrAlias: paneKey,
      consumerKind: 'floating',
      getCanvas: () => canvasRef.current,
      runRafSync: renderDecision.runRafBlit,
      preferGpu: true,
      onFrameAvailability: (available) => {
        setHasDrawable((prev) => (prev === available ? prev : available));
      },
      onAspect: reportAspect,
      fallbackProvider: buildLegacyFallback,
    });
    const unsubRegistry = subscribeFloatingLiveSurface(paneKey, () => {
      consumer.paintOnce();
    });
    const pollId = !renderDecision.runRafBlit && (mode === 'window' || mode === 'expanded')
      ? window.setInterval(() => {
          consumer.paintOnce();
        }, 250)
      : null;
    return () => {
      unsubRegistry();
      if (pollId !== null) window.clearInterval(pollId);
      consumer.dispose();
    };
  }, [mode, paneKey, renderDecision.runRafBlit]);

  const resolveFloatingSurfaceGeometry = useCallback((): RemoteWindowTouchSurfaceGeometry | null => {
    const canvas = canvasRef.current;
    const rect = canvas ? canvas.getBoundingClientRect() : null;
    const hubView = globalDecodedFrameSourceHub.readFrameView(paneKey);
    const provider = hubView ? null : getFloatingLiveSurface(paneKey);
    const source = hubView ? null : readDrawableSource(provider?.getDrawable() ?? null);
    const srcW = hubView?.intrinsicWidth ?? source?.destW ?? (canvas && canvas.width > 0 ? canvas.width : rect?.width ?? 0);
    const srcH = hubView?.intrinsicHeight ?? source?.destH ?? (canvas && canvas.height > 0 ? canvas.height : rect?.height ?? 0);
    if (!rect || rect.width <= 0 || rect.height <= 0 || srcW <= 0 || srcH <= 0) return null;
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
  }, [paneKey]);

  const emitFloatingActionInput = useCallback((
    event: RemoteWindowInputEventPayload['event'],
    _lane?: 'reliable' | 'continuous',
  ) => {
    const sessionCtx = readSessionContext();
    if (!renderDecision.interactive || !sendInput || !sessionCtx) return undefined;
    sendInput(sessionCtx.sessionId, {
      streamId: sessionCtx.streamId,
      targetId: sessionCtx.targetId,
      event,
    });
  }, [readSessionContext, renderDecision.interactive, sendInput]);

  const publishFloatingInputContext = useCallback(() => {
    onFocusFloating?.();
  }, [onFocusFloating]);

  const isTouchGestureMode = (event: ReactPointerEvent<HTMLCanvasElement>): boolean => {
    const targetId = readSessionContext()?.targetId ?? '';
    return event.pointerType === 'touch' && !targetId.startsWith('android-display:');
  };

  const toTouchSample = (event: ReactPointerEvent<HTMLCanvasElement>): RemoteWindowTouchPointerSample => ({
    pointerId: event.pointerId,
    pointerType: event.pointerType || 'touch',
    clientX: event.clientX,
    clientY: event.clientY,
    button: event.button,
    buttons: event.buttons,
    timeMs: Date.now(),
  });

  const dispatchTouchPointer = (
    event: ReactPointerEvent<HTMLCanvasElement>,
    phase: 'down' | 'move' | 'up' | 'cancel',
  ) => {
    event.stopPropagation();
    const geometry = resolveFloatingSurfaceGeometry();
    if (!geometry) return;
    const sample = toTouchSample(event);
    const scrollFraction = readRemoteWindowTouchScrollFraction();
    const invertGestureDirection = readRemoteWindowTouchScrollInverted();

    if (phase === 'down') {
      onFocusFloating?.();
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const result = resolveRemoteWindowTouchPointerDownRuntime({
        state: touchGestureRef.current,
        pointer: sample,
        geometry,
        zoomedProjection: false,
        touchMode: true,
      });
      touchGestureRef.current = result.nextState;
      for (const remoteEvent of result.remoteEvents) emitFloatingActionInput(remoteEvent, 'reliable');
      clearTouchLongPressTimer();
      touchLongPressTimerRef.current = window.setTimeout(() => {
        touchLongPressTimerRef.current = null;
        const current = touchGestureRef.current;
        if (current.mode !== 'actionPending' || current.pointerId !== sample.pointerId) return;
        const liveGeometry = resolveFloatingSurfaceGeometry();
        if (!liveGeometry) return;
        const held = resolveRemoteWindowTouchLongPressRuntime({ state: current, geometry: liveGeometry });
        touchGestureRef.current = held.nextState;
        for (const remoteEvent of held.remoteEvents) emitFloatingActionInput(remoteEvent, 'reliable');
      }, REMOTE_WINDOW_LONG_PRESS_MS);
      return;
    }

    if (phase === 'move') {
      const current = touchGestureRef.current;
      if (current.mode === 'idle') return;
      const result = resolveRemoteWindowTouchPointerMoveRuntime({
        state: current,
        pointer: sample,
        geometry,
        touchMode: true,
        scrollFraction,
        invertGestureDirection,
      });
      if (result.nextState.mode !== 'actionPending') clearTouchLongPressTimer();
      touchGestureRef.current = result.nextState;
      if (result.consumed) event.preventDefault();
      for (const remoteEvent of result.remoteEvents) {
        emitFloatingActionInput(remoteEvent, remoteEvent.kind === 'scroll' ? 'continuous' : 'reliable');
      }
      return;
    }

    clearTouchLongPressTimer();
    const current = touchGestureRef.current;
    const result = phase === 'cancel'
      ? resolveRemoteWindowTouchPointerCancelRuntime({ state: current, pointer: sample, geometry })
      : resolveRemoteWindowTouchPointerUpRuntime({
          state: current,
          pointer: { ...sample, buttons: 0 },
          geometry,
          scrollFraction,
          invertGestureDirection,
          touchMode: true,
        });
    touchGestureRef.current = result.nextState;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    for (const remoteEvent of result.remoteEvents) emitFloatingActionInput(remoteEvent, 'reliable');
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
    if (phase === 'down') {
      onFocusFloating?.();
      activePointerIdRef.current = event.pointerId;
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } else if (phase === 'up' && activePointerIdRef.current === event.pointerId) {
      activePointerIdRef.current = null;
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    const allowMove = phase !== 'move' || activePointerIdRef.current === event.pointerId;
    if (!allowMove || !renderDecision.interactive || !sendInput || !sessionCtx || !point) return undefined;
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
  };

  const handleWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    event.stopPropagation();
    onFocusFloating?.();
    const canvas = canvasRef.current;
    const provider = getFloatingLiveSurface(paneKey);
    const sessionCtx = provider?.getSessionContext() ?? null;
    const point = canvas ? computeContainedNormalizedPoint(canvas, event.clientX, event.clientY) : null;
    if (!renderDecision.interactive || !sendInput || !sessionCtx || !point) return undefined;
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
  };

  return (
    <div
      data-testid="floating-live-mirror"
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        e.stopPropagation();
        onFocusFloating?.();
      }}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        background: '#020617',
        overflow: 'hidden',
      }}
    >
      <div
        data-testid="floating-live-mirror-stage"
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          width: '100%',
          overflow: 'hidden',
        }}
      >
        <canvas
          ref={canvasRef}
          data-testid="floating-live-mirror-canvas"
          aria-label={title}
          onPointerDown={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'down') : dispatchPointer(e, 'down')}
          onPointerMove={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'move') : dispatchPointer(e, 'move')}
          onPointerUp={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'up') : dispatchPointer(e, 'up')}
          onPointerCancel={(e) => isTouchGestureMode(e) ? dispatchTouchPointer(e, 'cancel') : dispatchPointer(e, 'up')}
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
          isolated
          onCursorNeededChange={setFloatingCursorNeeded}
          virtualMousePosRef={virtualMousePosRef}
          setVirtualMousePos={setVirtualMousePos}
          resolveSurfaceInputGeometry={resolveFloatingSurfaceGeometry}
          emitRemoteWindowActionInput={emitFloatingActionInput}
          publishRemoteWindowInputContext={publishFloatingInputContext}
          portalContainer={null}
        />
        {renderDecision.interactive && floatingCursorNeeded ? (
          <div
            data-testid="floating-mirror-virtual-mouse-stage"
            style={resolveVirtualCursorStageStyle(
              canvasRef.current?.getBoundingClientRect() ?? null,
              canvasRef.current && canvasRef.current.width > 0 && canvasRef.current.height > 0
                ? { width: canvasRef.current.width, height: canvasRef.current.height }
                : null,
            )}
          >
            <VirtualMouseCursor pos={virtualMousePos} />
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
    </div>
  );
}
