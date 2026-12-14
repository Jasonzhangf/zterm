import {
  useCallback,
  useEffect,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type {
  RemoteWindowInputEventPayload,
} from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { SurfaceTouchMode } from './useRemoteWindowTouchMode';
import { getRemoteWindowSourceRect } from '../../lib/remote-window-video-quality';
import {
  isMultiFingerPairGestureState,
  isPanLikeTouchMode,
} from '../../lib/remote-window-touch-action-types';
import {
  buildRemoteWindowClickInputEventRuntime,
  createRemoteWindowTouchPointerState,
  resolveRemoteWindowTouchLongPressRuntime,
  resolveRemoteWindowTouchPairPointerDownRuntime,
  resolveRemoteWindowTouchPairPointerMoveRuntime,
  resolveRemoteWindowTouchPairPointerUpRuntime,
  resolveRemoteWindowTouchPointerCancelRuntime,
  resolveRemoteWindowTouchPointerDownRuntime,
  resolveRemoteWindowTouchPointerMoveRuntime,
  resolveRemoteWindowTouchPointerUpRuntime,
  resolveRemoteWindowTouchSurfacePointRuntime,
  REMOTE_WINDOW_LONG_PRESS_MS,
  type RemoteWindowTouchLocalEffect,
  type RemoteWindowTouchPairPointerSample,
  type RemoteWindowTouchPointerState,
  type RemoteWindowTouchSurfaceGeometry,
} from '../../lib/remote-window-touch-action-runtime';
import {
  REMOTE_WINDOW_DOUBLE_TAP_MS,
  REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX,
  REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
  REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
  REMOTE_WINDOW_FULLSCREEN_PAN_TAP_THRESHOLD_PX,
  type RemoteWindowInputMode,
} from './remote-window-overlay-constants';
import {
  clampFullscreenViewport,
  clampNumber,
  initialFullscreenDisplayMode,
  pointerSampleFromReactEvent,
  releasePointerCaptureSafely,
  resolveAnchoredFullscreenViewportScale,
  resolveRemoteWindowDisplaySourceSize,
  resolveRenderedMediaContentRect,
  resolveZoomedContentRect,
  setPointerCaptureSafely,
  toOverlayTouchGesture,
  toRemoteWindowTouchGestureState,
  type SurfacePointerGesture,
  type SurfacePointerPosition,
  type SurfaceSize,
} from './remote-window-overlay-helpers';
import {
  buildVirtualMouseClickEvent,
  buildVirtualMouseMoveEvent,
  stepVirtualMousePosition,
  type VirtualMousePosition,
  type VirtualMouseTouchGesture,
} from './remote-window-virtual-mouse';

export interface FullscreenViewportState {
  scale: number;
  panX: number;
  panY: number;
}

export interface CompositeWindowSlot {
  windowId: string;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
}

export interface CompositeCanvasLayout {
  windows: CompositeWindowSlot[];
  canvasWidth: number;
  canvasHeight: number;
}

export interface UseRemoteWindowSurfaceInputParams {
  state: RemoteWindowOverlayState;
  browserPageZoomEnabled?: boolean;
  webpageZoomUnavailable?: boolean;
  remoteWindowInteractionEnabled: boolean;
  touchMode: SurfaceTouchMode;
  touchReady: boolean;
  setPicture: (state: 'unsupported' | 'operate') => void;
  compositeLayout: CompositeCanvasLayout | null;
  focusedWindowSlot: CompositeWindowSlot | null;
  focusedWindowSlotRef: MutableRefObject<CompositeWindowSlot | null>;
  overviewMediaStream: MediaStream | null;
  receiverFrameSize: { width: number; height: number } | null;
  baseSurfaceSize: SurfaceSize | null;
  bottomInsetPx: number;
  videoSurfaceRef: MutableRefObject<HTMLDivElement | null>;
  focusDisplayCanvasRef: MutableRefObject<HTMLCanvasElement | null>;
  fullscreenViewportRef: MutableRefObject<FullscreenViewportState>;
  fullscreenDisplayModeRef: MutableRefObject<'fit' | 'fill'>;
  inputModeRef: MutableRefObject<RemoteWindowInputMode>;
  touchScrollFractionRef: MutableRefObject<number>;
  touchScrollInvertedRef: MutableRefObject<boolean>;
  surfacePointersRef: MutableRefObject<Map<number, SurfacePointerPosition>>;
  surfaceGestureRef: MutableRefObject<SurfacePointerGesture | null>;
  surfaceLocalPanStartRef: MutableRefObject<{
    pointerId: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  } | null>;
  surfacePinchStartRef: MutableRefObject<{
    pointerId: number;
    startScale: number;
  } | null>;
  virtualMousePosRef: MutableRefObject<VirtualMousePosition>;
  virtualMouseGestureRef: MutableRefObject<VirtualMouseTouchGesture | null>;
  lastTapRef: MutableRefObject<{ atMs: number; clientX: number; clientY: number } | null>;
  longPressTimerRef: MutableRefObject<number | null>;
  settleGestureSequenceRef: MutableRefObject<() => void>;
  setVirtualMousePos: Dispatch<SetStateAction<VirtualMousePosition>>;
  setFullscreenViewport: Dispatch<SetStateAction<FullscreenViewportState>>;
  commitFullscreenViewport: () => void;
  clearLongPressTimer: () => void;
  clearSurfacePointerState: () => void;
  settleGestureSequence: () => void;
  dispatchRemoteWindowInputEvents: (events: Array<RemoteWindowInputEventPayload['event']>) => boolean;
  publishRemoteWindowInputContext: () => void;
  requestBoundVideoPlayback: () => void;
  handleDoubleTapZoom: (clientX: number, clientY: number) => void;
}

export const SURFACE_LONG_PRESS_MODE_TABLE = Object.freeze({
  actionPending: 'actionPending',
  pan: 'pan',
} as const);

export const BROWSER_PINCH_PAGE_ZOOM_TABLE = Object.freeze({
  in: { key: '+', code: 'Equal', shiftKey: true },
  out: { key: '-', code: 'Minus', shiftKey: false },
} as const);

export function useRemoteWindowSurfaceInput({
  state,
  browserPageZoomEnabled = false,
  webpageZoomUnavailable = false,
  remoteWindowInteractionEnabled,
  touchMode,
  touchReady,
  setPicture,
  compositeLayout,
  focusedWindowSlot,
  focusedWindowSlotRef,
  overviewMediaStream,
  receiverFrameSize,
  baseSurfaceSize,
  bottomInsetPx,
  videoSurfaceRef,
  focusDisplayCanvasRef,
  fullscreenViewportRef,
  fullscreenDisplayModeRef,
  inputModeRef,
  touchScrollFractionRef,
  touchScrollInvertedRef,
  surfacePointersRef,
  surfaceGestureRef,
  surfaceLocalPanStartRef,
  surfacePinchStartRef,
  virtualMousePosRef,
  virtualMouseGestureRef,
  lastTapRef,
  longPressTimerRef,
  settleGestureSequenceRef,
  setVirtualMousePos,
  setFullscreenViewport,
  commitFullscreenViewport,
  clearLongPressTimer,
  clearSurfacePointerState,
  settleGestureSequence,
  dispatchRemoteWindowInputEvents,
  publishRemoteWindowInputContext,
  requestBoundVideoPlayback,
  handleDoubleTapZoom,
}: UseRemoteWindowSurfaceInputParams) {
  const adjusting = touchMode === 'adjust';
  const localPan = useCallback(() => adjusting || (touchMode !== 'direct' && fullscreenViewportRef.current.scale > 1.01),
    [adjusting, touchMode, fullscreenViewportRef]);
  const resolveSurfaceInputGeometry = useCallback((): RemoteWindowTouchSurfaceGeometry | null => {
    if (state.phase !== 'targetLocked') {
      return null;
    }
    const surface = videoSurfaceRef.current;
    const surfaceRect = surface?.getBoundingClientRect();
    if (!surfaceRect || surfaceRect.width <= 0 || surfaceRect.height <= 0) {
      return null;
    }
    const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
      state.target,
      receiverFrameSize,
      compositeLayout ? focusedWindowSlot : null,
    );
    const viewport = fullscreenViewportRef.current;
    // Floating and fullscreen surfaces share the same intrinsic-ratio fit
    // projection. Remote resize is controlled independently below.
    const displayMode = state.mode === 'fullscreen'
      ? fullscreenDisplayModeRef.current
      : initialFullscreenDisplayMode;
    const displaySurface = state.mode === 'fullscreen' && baseSurfaceSize
      ? baseSurfaceSize
      : { width: surfaceRect.width, height: surfaceRect.height };
    const liveCanvas = !compositeLayout ? focusDisplayCanvasRef.current : null;
    const renderedContent = liveCanvas
      ? resolveRenderedMediaContentRect(
          surfaceRect,
          liveCanvas.getBoundingClientRect(),
          receiverFrameSize?.width || liveCanvas.width || displaySourceSize.width,
          receiverFrameSize?.height || liveCanvas.height || displaySourceSize.height,
        )
      : null;
    const content = renderedContent ?? resolveZoomedContentRect(displaySurface, displaySourceSize, viewport, displayMode).content;
    return {
      surfaceRect: {
        left: surfaceRect.left,
        top: surfaceRect.top,
        width: surfaceRect.width,
        height: surfaceRect.height,
      },
      contentRect: content,
      sourceRect: (() => {
        const base = getRemoteWindowSourceRect(state.target);
        if (compositeLayout) {
          if (focusedWindowSlot) {
            if (overviewMediaStream) {
              // 双流：主画面直接显示 focus 流（窗口全分辨率），触点映射到窗口屏幕坐标
              const compositeWindow = (state.target.compositeWindows ?? []).find(
                (item) => item.windowId === focusedWindowSlot.windowId,
              );
              const windowRect = compositeWindow?.windowBoundsTopLeftPx
                || (focusedWindowSlot.windowId === state.target.videoTarget.windowId
                  ? state.target.videoTarget.windowBoundsTopLeftPx
                  : null);
              if (windowRect) {
                return {
                  x: windowRect.x,
                  y: windowRect.y,
                  width: windowRect.width,
                  height: windowRect.height,
                };
              }
            }
            // 焦点窗口：主画面显示该窗口区域，触点映射到画布内该窗口坐标
            return {
              x: base.x + focusedWindowSlot.offsetX,
              y: base.y + focusedWindowSlot.offsetY,
              width: focusedWindowSlot.width,
              height: focusedWindowSlot.height,
            };
          }
          return {
            x: base.x,
            y: base.y,
            width: displaySourceSize.width,
            height: displaySourceSize.height,
          };
        }
        return base;
      })(),
      atlasNormCrop:
        compositeLayout
        && focusedWindowSlot
        && !overviewMediaStream
        && compositeLayout.canvasWidth > 0
        && compositeLayout.canvasHeight > 0
          ? {
              nx: focusedWindowSlot.offsetX / compositeLayout.canvasWidth,
              ny: focusedWindowSlot.offsetY / compositeLayout.canvasHeight,
              nw: focusedWindowSlot.width / compositeLayout.canvasWidth,
              nh: focusedWindowSlot.height / compositeLayout.canvasHeight,
            }
          : null,
    };
  }, [
    baseSurfaceSize,
    compositeLayout,
    focusDisplayCanvasRef,
    focusedWindowSlot,
    fullscreenDisplayModeRef,
    fullscreenViewportRef,
    overviewMediaStream,
    receiverFrameSize,
    state,
    videoSurfaceRef,
  ]);

  const resolveScrollInputEvent = useCallback((
    clientX: number,
    clientY: number,
    deltaX: number,
    deltaY: number,
  ): RemoteWindowInputEventPayload['event'] | null => {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
      return null;
    }
    if (deltaX === 0 && deltaY === 0) {
      return null;
    }
    const geometry = resolveSurfaceInputGeometry();
    const point = geometry ? resolveRemoteWindowTouchSurfacePointRuntime(geometry, clientX, clientY) : null;
    if (!point) {
      return null;
    }
    return {
      kind: 'scroll',
      unit: 'pixel',
      deltaX,
      deltaY,
      ...point,
    };
  }, [resolveSurfaceInputGeometry]);

  const emitRemoteWindowActionInput = useCallback((
    eventPayload: RemoteWindowInputEventPayload['event'],
  ) => {
    return dispatchRemoteWindowInputEvents([eventPayload]);
  }, [dispatchRemoteWindowInputEvents]);

  const applyRemoteWindowTouchLocalEffect = useCallback((effect: RemoteWindowTouchLocalEffect) => {
    const TOUCH_LOCAL_EFFECT_DISPATCH_TABLE: {
      readonly [K in RemoteWindowTouchLocalEffect['kind']]: (
        eff: Extract<RemoteWindowTouchLocalEffect, { kind: K }>,
      ) => void;
    } = {
      none: () => {},
      'two-finger-scroll-start': () => {},
      'two-finger-scroll-move': () => {},
      'two-finger-scroll-end': () => {},
      'local-pan-start': (eff) => {
        surfaceLocalPanStartRef.current = {
          pointerId: eff.pointerId,
          startPanX: fullscreenViewportRef.current.panX,
          startPanY: fullscreenViewportRef.current.panY,
          moved: false,
        };
      },
      'local-pan-move': (eff) => {
        const start = surfaceLocalPanStartRef.current;
        if (!start || start.pointerId !== eff.pointerId) return;
        start.moved = true;
        const surfaceRect = videoSurfaceRef.current?.getBoundingClientRect();
        if (state.phase === 'targetLocked' && surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0) {
          const displaySourceSize = resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current);
          setFullscreenViewport((current) => clampFullscreenViewport(
            {
              scale: current.scale,
              panX: start.startPanX + eff.deltaX,
              panY: start.startPanY + eff.deltaY,
            },
            { width: surfaceRect.width, height: surfaceRect.height },
            displaySourceSize,
            fullscreenDisplayModeRef.current,
            Math.max(0, bottomInsetPx),
          ));
          return;
        }
        setFullscreenViewport({
          scale: fullscreenViewportRef.current.scale,
          panX: start.startPanX + eff.deltaX,
          panY: start.startPanY + eff.deltaY,
        });
      },
      'local-pan-end': () => {
        surfaceLocalPanStartRef.current = null;
        commitFullscreenViewport();
      },
      'pinch-start': (eff) => {
        surfacePinchStartRef.current = {
          pointerId: eff.pointerId,
          startScale: fullscreenViewportRef.current.scale,
        };
      },
      'pinch-move': (eff) => {
        // Browser targets translate pinch into an explicit remote page-zoom
        // command before any local projection zoom, in both phone and tablet
        // control modes. Unsupported Hosts report the typed unavailable state.
        if (!adjusting && (browserPageZoomEnabled || webpageZoomUnavailable)) {
          if (!eff.commit || !remoteWindowInteractionEnabled || eff.scaleRatio === 1) return;
          if (webpageZoomUnavailable) {
            setPicture('unsupported');
            return;
          }
          const command = BROWSER_PINCH_PAGE_ZOOM_TABLE[eff.scaleRatio > 1 ? 'in' : 'out'];
          dispatchRemoteWindowInputEvents([
            { kind: 'key', phase: 'down', ...command, metaKey: true },
            { kind: 'key', phase: 'up', ...command, metaKey: true },
          ]);
          return;
        }
        if (touchMode === 'direct') {
          if (eff.commit) setPicture('unsupported');
          return;
        }
        if (surfacePointersRef.current.size < 2) {
          surfacePinchStartRef.current = null;
          return;
        }
        const currentScale = fullscreenViewportRef.current.scale;
        const start = eff.commit || surfacePinchStartRef.current?.pointerId !== eff.pointerId
          ? { pointerId: eff.pointerId, startScale: currentScale }
          : surfacePinchStartRef.current;
        surfacePinchStartRef.current = start;
        const nextScale = clampNumber(
          start.startScale * eff.scaleRatio,
          REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
          REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
        );
        const surfaceRect = videoSurfaceRef.current?.getBoundingClientRect();
        if (
          state.phase === 'targetLocked'
          && remoteWindowInteractionEnabled
          && surfaceRect
          && surfaceRect.width > 0
          && surfaceRect.height > 0
        ) {
          const displaySourceSize = resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current);
          setFullscreenViewport((current) => resolveAnchoredFullscreenViewportScale({
            surface: { width: surfaceRect.width, height: surfaceRect.height },
            source: displaySourceSize,
            current,
            nextScale,
            anchorClientX: eff.anchorClientX,
            anchorClientY: eff.anchorClientY,
            surfaceLeft: surfaceRect.left,
            surfaceTop: surfaceRect.top,
            displayMode: fullscreenDisplayModeRef.current,
            keyboardPanAllowancePx: Math.max(0, bottomInsetPx),
          }));
          return;
        }
        setFullscreenViewport((current) => ({ ...current, scale: nextScale }));
      },
      'pinch-end': () => {
        surfacePinchStartRef.current = null;
        if (!adjusting && (browserPageZoomEnabled || webpageZoomUnavailable)) return;
        commitFullscreenViewport();
      },
    };
    const handler = TOUCH_LOCAL_EFFECT_DISPATCH_TABLE[effect.kind] as (eff: RemoteWindowTouchLocalEffect) => void;
    handler(effect);
  }, [
    bottomInsetPx,
    browserPageZoomEnabled,
    webpageZoomUnavailable,
    adjusting,
    dispatchRemoteWindowInputEvents,
    commitFullscreenViewport,
    focusedWindowSlotRef,
    fullscreenDisplayModeRef,
    fullscreenViewportRef,
    receiverFrameSize,
    remoteWindowInteractionEnabled,
    setFullscreenViewport,
    setPicture,
    touchMode,
    state,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    surfacePointersRef,
    videoSurfaceRef,
  ]);

  const applyRemoteWindowTouchPointerResult = useCallback((
    result: {
      nextState: RemoteWindowTouchPointerState;
      remoteEvents: Array<RemoteWindowInputEventPayload['event']>;
      localEffect: RemoteWindowTouchLocalEffect;
    },
  ) => {
    surfaceGestureRef.current = toOverlayTouchGesture(
      result.nextState,
      fullscreenViewportRef.current,
      surfaceLocalPanStartRef.current,
    );
    applyRemoteWindowTouchLocalEffect(result.localEffect);
    if (result.remoteEvents.length > 0) {
      dispatchRemoteWindowInputEvents(result.remoteEvents);
    }
  }, [
    applyRemoteWindowTouchLocalEffect,
    dispatchRemoteWindowInputEvents,
    fullscreenViewportRef,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
  ]);

  const handleLongPressTimer = useCallback(() => {
    longPressTimerRef.current = null;
    const gesture = surfaceGestureRef.current;
    if (!gesture || inputModeRef.current !== 'touch' || surfacePointersRef.current.size > 1) {
      return;
    }
    if (gesture.mode === SURFACE_LONG_PRESS_MODE_TABLE.actionPending && !gesture.suppressTap) {
      const geometry = resolveSurfaceInputGeometry();
      if (!geometry) return;
      const rightClick = buildRemoteWindowClickInputEventRuntime({
        pointerId: gesture.pointerId,
        clientX: gesture.lastClientX,
        clientY: gesture.lastClientY,
        geometry,
        button: 'right',
      });
      if (rightClick) dispatchRemoteWindowInputEvents([rightClick]);
      surfaceGestureRef.current = {
        mode: 'actionLongPress',
        pointerId: gesture.pointerId,
        startClientX: gesture.startClientX,
        startClientY: gesture.startClientY,
        startAtMs: gesture.startAtMs,
      };
      return;
    }
    if (gesture.mode === SURFACE_LONG_PRESS_MODE_TABLE.pan) {
      const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
      if (runtimeGesture.mode !== 'localPan') return;
      const geometry = resolveSurfaceInputGeometry();
      if (!geometry) return;
      const result = resolveRemoteWindowTouchLongPressRuntime({ state: runtimeGesture, geometry });
      surfaceGestureRef.current = toOverlayTouchGesture(
        result.nextState,
        fullscreenViewportRef.current,
        surfaceLocalPanStartRef.current,
      );
      if (result.remoteEvents.length > 0) dispatchRemoteWindowInputEvents(result.remoteEvents);
    }
  }, [
    dispatchRemoteWindowInputEvents,
    fullscreenViewportRef,
    inputModeRef,
    longPressTimerRef,
    resolveSurfaceInputGeometry,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePointersRef,
  ]);

  const handleVideoSurfacePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (state.phase !== 'targetLocked' || !remoteWindowInteractionEnabled) {
      return;
    }
    if (event.pointerType === 'touch' && !touchReady) return;
    // A committed drag owns the remote button until its own up or cancellation.
    // Do not admit another pointer into the pair recognizer during that drag.
    if (surfaceGestureRef.current?.mode === 'actionDrag') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    requestBoundVideoPlayback();
    if (event.pointerType === 'mouse' && event.button > 2) {
      return;
    }
    if (!adjusting) publishRemoteWindowInputContext();
    if (touchMode === 'direct' && surfacePointersRef.current.size === 0) setPicture('operate');
    event.currentTarget.focus();
    setPointerCaptureSafely(event.currentTarget, event.pointerId);
    surfacePointersRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
    const pointers = Array.from(surfacePointersRef.current.entries());
    if (pointers.length >= 2 && event.pointerType === 'touch') {
      virtualMouseGestureRef.current = null;
      clearLongPressTimer();
      const currentGesture = surfaceGestureRef.current;
      const localPanBaseline = surfaceLocalPanStartRef.current;
      const upgradesAppliedLocalPan = Boolean(
        currentGesture
        && isPanLikeTouchMode(currentGesture.mode)
        && 'pointerId' in currentGesture
        && localPanBaseline
        && localPanBaseline.moved
        && localPanBaseline.pointerId === currentGesture.pointerId,
      );
      if (upgradesAppliedLocalPan) {
        surfaceLocalPanStartRef.current = null;
      }
      const [firstEntry, secondEntry] = pointers.slice(-2) as [
        [number, SurfacePointerPosition],
        [number, SurfacePointerPosition],
      ];
      const firstSample: RemoteWindowTouchPairPointerSample = {
        pointerId: firstEntry[0],
        pointerType: 'touch',
        clientX: firstEntry[1].clientX,
        clientY: firstEntry[1].clientY,
        timeMs: Date.now(),
      };
      const secondSample: RemoteWindowTouchPairPointerSample = {
        pointerId: secondEntry[0],
        pointerType: 'touch',
        clientX: secondEntry[1].clientX,
        clientY: secondEntry[1].clientY,
        timeMs: Date.now(),
      };
      const pairResult = resolveRemoteWindowTouchPairPointerDownRuntime({
        firstPointer: firstSample,
        secondPointer: secondSample,
        timeMs: event.timeStamp,
        pinchEnabled: true,
        scrollEnabled: !adjusting,
        skipObserve: upgradesAppliedLocalPan && !adjusting,
      });
      surfaceLocalPanStartRef.current = null;
      surfaceGestureRef.current = pairResult.nextState;
      if (pairResult.localEffect.kind !== 'none') {
        applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const geometry = resolveSurfaceInputGeometry();
    if (!geometry) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (touchMode === 'mouse' && event.pointerType === 'touch') {
      virtualMouseGestureRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        moved: false,
      };
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const result = resolveRemoteWindowTouchPointerDownRuntime({
      state: toRemoteWindowTouchGestureState(surfaceGestureRef.current),
      pointer: pointerSampleFromReactEvent(event),
      geometry,
      zoomedProjection: adjusting || (event.pointerType === 'touch' && localPan()),
      touchMode: inputModeRef.current === 'touch',
    });
    applyRemoteWindowTouchPointerResult(result);
    clearLongPressTimer();
    if (!adjusting && inputModeRef.current === 'touch' && event.pointerType === 'touch') {
      longPressTimerRef.current = window.setTimeout(handleLongPressTimer, REMOTE_WINDOW_LONG_PRESS_MS);
    }
    event.preventDefault();
    event.stopPropagation();
  }, [
    applyRemoteWindowTouchLocalEffect,
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    fullscreenViewportRef,
    handleLongPressTimer,
    localPan,
    adjusting,
    touchReady,
    touchMode,
    setPicture,
    inputModeRef,
    longPressTimerRef,
    publishRemoteWindowInputContext,
    remoteWindowInteractionEnabled,
    requestBoundVideoPlayback,
    resolveSurfaceInputGeometry,
    state,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePointersRef,
    virtualMouseGestureRef,
  ]);

  const handleVideoSurfacePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (state.phase !== 'targetLocked' || !remoteWindowInteractionEnabled) {
      return;
    }
    const previous = surfacePointersRef.current.get(event.pointerId);
    if (!previous) {
      return;
    }
    surfacePointersRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
    if (virtualMouseGestureRef.current?.pointerId === event.pointerId && inputModeRef.current === 'mouse') {
      const vm = virtualMouseGestureRef.current;
      const dx = event.clientX - vm.lastClientX;
      const dy = event.clientY - vm.lastClientY;
      vm.lastClientX = event.clientX;
      vm.lastClientY = event.clientY;
      if (Math.hypot(event.clientX - vm.startClientX, event.clientY - vm.startClientY) >= 4) vm.moved = true;
      const geometry = resolveSurfaceInputGeometry();
      if (geometry && vm.moved) {
        const nextPos = stepVirtualMousePosition(virtualMousePosRef.current, dx, dy, geometry);
        virtualMousePosRef.current = nextPos;
        setVirtualMousePos(nextPos);
        dispatchRemoteWindowInputEvents([buildVirtualMouseMoveEvent(nextPos, geometry)]);
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const gesture = surfaceGestureRef.current;
    if (!gesture) {
      return;
    }

    const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
    if (isMultiFingerPairGestureState(runtimeGesture)) {
      const first = surfacePointersRef.current.get(runtimeGesture.firstPointerId);
      const second = surfacePointersRef.current.get(runtimeGesture.secondPointerId);
      if (!first || !second) {
        surfaceGestureRef.current = null;
        surfacePinchStartRef.current = null;
        surfaceLocalPanStartRef.current = null;
        return;
      }
      const geometry = resolveSurfaceInputGeometry();
      if (!geometry) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const pairFirst: RemoteWindowTouchPairPointerSample = {
        pointerId: runtimeGesture.firstPointerId,
        pointerType: 'touch',
        clientX: first.clientX,
        clientY: first.clientY,
        timeMs: Date.now(),
      };
      const pairSecond: RemoteWindowTouchPairPointerSample = {
        pointerId: runtimeGesture.secondPointerId,
        pointerType: 'touch',
        clientX: second.clientX,
        clientY: second.clientY,
        timeMs: Date.now(),
      };
      const pairResult = resolveRemoteWindowTouchPairPointerMoveRuntime({
        state: runtimeGesture,
        pair: { first: pairFirst, second: pairSecond },
        geometry,
        timeMs: event.timeStamp,
        scrollFraction: touchScrollFractionRef.current,
        invertGestureDirection: touchScrollInvertedRef.current,
        pinchEnabled: true,
        scrollEnabled: !adjusting,
        panEnabled: adjusting,
      });
      surfaceGestureRef.current = pairResult.nextState;
      if (pairResult.remoteEvents.length > 0) {
        dispatchRemoteWindowInputEvents(pairResult.remoteEvents);
      }
      if (pairResult.localEffect.kind !== 'none') {
        applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (runtimeGesture.mode !== 'idle') {
      const geometry = resolveSurfaceInputGeometry();
      if (geometry) {
        const result = resolveRemoteWindowTouchPointerMoveRuntime({
          state: runtimeGesture,
          pointer: pointerSampleFromReactEvent(event),
          geometry,
          touchMode: inputModeRef.current === 'touch',
          scrollFraction: touchScrollFractionRef.current,
          invertGestureDirection: touchScrollInvertedRef.current,
        });
        if (result.nextState.mode !== 'actionPending' && result.nextState.mode !== 'idle' && result.nextState.mode !== 'localPan') {
          clearLongPressTimer();
        }
        applyRemoteWindowTouchPointerResult(result);
        if (result.consumed) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }

    if (gesture.mode === 'pan' && gesture.pointerId === event.pointerId) {
      const deltaX = event.clientX - gesture.startClientX;
      const deltaY = event.clientY - gesture.startClientY;
      if (Math.hypot(deltaX, deltaY) > REMOTE_WINDOW_FULLSCREEN_PAN_TAP_THRESHOLD_PX) {
        gesture.moved = true;
      }
      const surfaceRect = videoSurfaceRef.current?.getBoundingClientRect();
      if (surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0) {
        const displaySourceSize = resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current);
        setFullscreenViewport((current) => clampFullscreenViewport(
          {
            scale: current.scale,
            panX: gesture.startPanX + deltaX,
            panY: gesture.startPanY + deltaY,
          },
          { width: surfaceRect.width, height: surfaceRect.height },
          displaySourceSize,
          fullscreenDisplayModeRef.current,
          Math.max(0, bottomInsetPx),
        ));
      } else {
        setFullscreenViewport({
          scale: fullscreenViewportRef.current.scale,
          panX: gesture.startPanX + deltaX,
          panY: gesture.startPanY + deltaY,
        });
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
  }, [
    adjusting,
    applyRemoteWindowTouchLocalEffect,
    applyRemoteWindowTouchPointerResult,
    bottomInsetPx,
    clearLongPressTimer,
    dispatchRemoteWindowInputEvents,
    focusedWindowSlotRef,
    fullscreenDisplayModeRef,
    fullscreenViewportRef,
    inputModeRef,
    receiverFrameSize,
    remoteWindowInteractionEnabled,
    resolveSurfaceInputGeometry,
    setFullscreenViewport,
    setVirtualMousePos,
    state,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    surfacePointersRef,
    touchScrollFractionRef,
    touchScrollInvertedRef,
    videoSurfaceRef,
    virtualMouseGestureRef,
    virtualMousePosRef,
  ]);

  const handleVideoSurfacePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!surfacePointersRef.current.has(event.pointerId)) return;
    clearLongPressTimer();
    const gesture = surfaceGestureRef.current;
    if (gesture) {
      surfacePointersRef.current.set(event.pointerId, {
        clientX: event.clientX,
        clientY: event.clientY,
      });
    }
    if (virtualMouseGestureRef.current?.pointerId === event.pointerId) {
      const vm = virtualMouseGestureRef.current;
      virtualMouseGestureRef.current = null;
      surfacePointersRef.current.delete(event.pointerId);
      const geometry = resolveSurfaceInputGeometry();
      if (geometry && !vm.moved) emitRemoteWindowActionInput(buildVirtualMouseClickEvent(virtualMousePosRef.current, geometry, 'left'));
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!gesture) {
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      return;
    }
    if (gesture.mode === 'pan' && gesture.pointerId === event.pointerId) {
      if (!adjusting && !gesture.moved) {
        const geometry = resolveSurfaceInputGeometry();
        const clickPayload = geometry
          ? buildRemoteWindowClickInputEventRuntime({
              pointerId: gesture.pointerId,
              clientX: gesture.startClientX,
              clientY: gesture.startClientY,
              geometry,
            })
          : null;
        if (clickPayload) {
          emitRemoteWindowActionInput(clickPayload);
        }
      }
      commitFullscreenViewport();
      surfaceLocalPanStartRef.current = null;
      surfaceGestureRef.current = null;
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
    if (runtimeGesture.mode !== 'idle') {
      const geometry = resolveSurfaceInputGeometry();
      if (geometry) {
        const result = resolveRemoteWindowTouchPointerUpRuntime({
          state: runtimeGesture,
          pointer: pointerSampleFromReactEvent(event),
          geometry,
          scrollFraction: touchScrollFractionRef.current,
          invertGestureDirection: false,
          touchMode: inputModeRef.current === 'touch',
        });
        const isLeftClick = result.remoteEvents.some(
          (remoteEvent) => remoteEvent.kind === 'click' && remoteEvent.button === 'left',
        );
        if (
          isLeftClick
          && state.phase === 'targetLocked'
          && touchMode === 'classic'
          && event.pointerType === 'touch'
        ) {
          const now = event.timeStamp;
          const lastTap = lastTapRef.current;
          if (
            lastTap
            && now - lastTap.atMs <= REMOTE_WINDOW_DOUBLE_TAP_MS
            && Math.hypot(event.clientX - lastTap.clientX, event.clientY - lastTap.clientY) <= REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX
          ) {
            lastTapRef.current = null;
            const filtered: typeof result.remoteEvents = [];
            if (state.mode === 'fullscreen') {
              handleDoubleTapZoom(event.clientX, event.clientY);
            }
            applyRemoteWindowTouchPointerResult({ ...result, remoteEvents: filtered });
            releasePointerCaptureSafely(event.currentTarget, event.pointerId);
            if (result.consumed) {
              surfacePointersRef.current.delete(event.pointerId);
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          lastTapRef.current = {
            atMs: now,
            clientX: event.clientX,
            clientY: event.clientY,
          };
        }
        applyRemoteWindowTouchPointerResult(result);
        if (result.consumed) {
          surfacePointersRef.current.delete(event.pointerId);
          releasePointerCaptureSafely(event.currentTarget, event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }
    if (isMultiFingerPairGestureState(runtimeGesture)) {
      const first = surfacePointersRef.current.get(runtimeGesture.firstPointerId);
      const second = surfacePointersRef.current.get(runtimeGesture.secondPointerId);
      if (!first || !second) {
        surfaceGestureRef.current = null;
        surfacePinchStartRef.current = null;
        surfaceLocalPanStartRef.current = null;
        surfacePointersRef.current.delete(event.pointerId);
        releasePointerCaptureSafely(event.currentTarget, event.pointerId);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const geometry = resolveSurfaceInputGeometry();
      if (!geometry) {
        surfacePointersRef.current.delete(event.pointerId);
        releasePointerCaptureSafely(event.currentTarget, event.pointerId);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const pairFirst: RemoteWindowTouchPairPointerSample = {
        pointerId: runtimeGesture.firstPointerId,
        pointerType: 'touch',
        clientX: first.clientX,
        clientY: first.clientY,
        timeMs: Date.now(),
      };
      const pairSecond: RemoteWindowTouchPairPointerSample = {
        pointerId: runtimeGesture.secondPointerId,
        pointerType: 'touch',
        clientX: second.clientX,
        clientY: second.clientY,
        timeMs: Date.now(),
      };
      const remainingEntry = Array.from(surfacePointersRef.current.entries()).find(
        (entry) => entry[0] !== event.pointerId,
      ) || null;
      const remainingSample = remainingEntry
        ? {
            pointerId: remainingEntry[0],
            pointerType: 'touch' as const,
            clientX: remainingEntry[1].clientX,
            clientY: remainingEntry[1].clientY,
            timeMs: Date.now(),
          }
        : null;
      const pairResult = resolveRemoteWindowTouchPairPointerUpRuntime({
        state: runtimeGesture,
        pair: { first: pairFirst, second: pairSecond },
        geometry,
        remainingPointer: remainingSample,
        timeMs: event.timeStamp,
        scrollFraction: touchScrollFractionRef.current,
        invertGestureDirection: touchScrollInvertedRef.current,
        remainingPointerMode: localPan()
          ? 'local-pan'
          : 'remote-action',
      });
      if (pairResult.localEffect.kind !== 'none') {
        applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
      }
      if (pairResult.nextState.mode === 'localPan') {
        surfaceLocalPanStartRef.current = {
          pointerId: pairResult.nextState.pointerId,
          startPanX: fullscreenViewportRef.current.panX,
          startPanY: fullscreenViewportRef.current.panY,
          moved: false,
        };
      }
      if (pairResult.nextState.mode === 'idle') {
        surfaceLocalPanStartRef.current = null;
      }
      surfaceGestureRef.current = toOverlayTouchGesture(
        pairResult.nextState,
        fullscreenViewportRef.current,
        surfaceLocalPanStartRef.current,
      );
      if (pairResult.remoteEvents.length > 0) {
        dispatchRemoteWindowInputEvents(pairResult.remoteEvents);
      }
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    } else {
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
    }
  }, [
    applyRemoteWindowTouchLocalEffect,
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    commitFullscreenViewport,
    dispatchRemoteWindowInputEvents,
    emitRemoteWindowActionInput,
    fullscreenViewportRef,
    handleDoubleTapZoom,
    localPan,
    adjusting,
    touchMode,
    inputModeRef,
    lastTapRef,
    resolveSurfaceInputGeometry,
    state,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    surfacePointersRef,
    touchScrollFractionRef,
    touchScrollInvertedRef,
    virtualMouseGestureRef,
    virtualMousePosRef,
  ]);

  const handleVideoSurfacePointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!surfacePointersRef.current.has(event.pointerId)) return;
    clearLongPressTimer();
    const gesture = surfaceGestureRef.current;
    surfacePointersRef.current.delete(event.pointerId);
    releasePointerCaptureSafely(event.currentTarget, event.pointerId);
    const runtimeGesture = gesture ? toRemoteWindowTouchGestureState(gesture) : createRemoteWindowTouchPointerState();
    if (
      gesture
      && (
        ('pointerId' in gesture && gesture.pointerId === event.pointerId)
        || isMultiFingerPairGestureState(runtimeGesture)
      )
    ) {
      if (runtimeGesture.mode !== 'idle' && !isMultiFingerPairGestureState(runtimeGesture)) {
        const geometry = resolveSurfaceInputGeometry();
        if (geometry) {
          const result = resolveRemoteWindowTouchPointerCancelRuntime({
            state: runtimeGesture,
            pointer: pointerSampleFromReactEvent(event),
            geometry,
          });
          applyRemoteWindowTouchPointerResult(result);
          if (result.consumed) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
      }
      surfaceGestureRef.current = null;
      surfaceLocalPanStartRef.current = null;
      surfacePinchStartRef.current = null;
      surfacePointersRef.current.clear();
      event.preventDefault();
      event.stopPropagation();
    }
  }, [
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    resolveSurfaceInputGeometry,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    surfacePointersRef,
  ]);

  // The single gesture-owner settle path: classify-then-settle through the
  // existing touch-action runtime, then clear pointer obligations.
  settleGestureSequenceRef.current = () => {
    lastTapRef.current = null;
    virtualMouseGestureRef.current = null;
    const gesture = surfaceGestureRef.current;
    if (gesture) {
      const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
      if (runtimeGesture.mode !== 'idle') {
        const geometry = resolveSurfaceInputGeometry();
        if (geometry) {
          const pointerId = 'pointerId' in runtimeGesture ? runtimeGesture.pointerId : 0;
          const clientX = 'lastClientX' in runtimeGesture ? runtimeGesture.lastClientX : 0;
          const clientY = 'lastClientY' in runtimeGesture ? runtimeGesture.lastClientY : 0;
          const result = resolveRemoteWindowTouchPointerCancelRuntime({
            state: runtimeGesture,
            pointer: {
              pointerId,
              pointerType: 'touch',
              clientX,
              clientY,
              button: 0,
              buttons: 0,
              timeMs: Date.now(),
            },
            geometry,
          });
          applyRemoteWindowTouchPointerResult(result);
        }
      }
    }
    clearSurfacePointerState();
  };

  useEffect(() => {
    const handleWindowBlur = () => settleGestureSequence();
    window.addEventListener('blur', handleWindowBlur);
    return () => window.removeEventListener('blur', handleWindowBlur);
  }, [settleGestureSequence]);

  const handleVideoSurfaceLostPointerCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!surfacePointersRef.current.has(event.pointerId)) return;
    const gesture = surfaceGestureRef.current;
    if (!gesture) {
      return;
    }
    if ('pointerId' in gesture && gesture.pointerId !== event.pointerId) {
      return;
    }
    settleGestureSequence();
  }, [settleGestureSequence, surfaceGestureRef, surfacePointersRef]);

  const handleVideoSurfaceWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    if (!remoteWindowInteractionEnabled || adjusting) {
      return;
    }
    publishRemoteWindowInputContext();
    const scrollPayload = resolveScrollInputEvent(
      event.clientX,
      event.clientY,
      event.deltaX,
      event.deltaY,
    );
    if (!scrollPayload) {
      return;
    }
    emitRemoteWindowActionInput(scrollPayload);
    event.preventDefault();
    event.stopPropagation();
  }, [
    adjusting,
    emitRemoteWindowActionInput,
    publishRemoteWindowInputContext,
    remoteWindowInteractionEnabled,
    resolveScrollInputEvent,
  ]);

  const handleVideoSurfaceKey = useCallback((
    event: ReactKeyboardEvent<HTMLDivElement>,
    phase: 'down' | 'up',
  ) => {
    if (state.phase !== 'targetLocked' || !state.streamId || !remoteWindowInteractionEnabled) {
      return;
    }
    publishRemoteWindowInputContext();
    emitRemoteWindowActionInput({
      kind: 'key',
      phase,
      key: event.key,
      code: event.code,
      text: event.key.length === 1 ? event.key : undefined,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
    event.preventDefault();
    event.stopPropagation();
  }, [
    emitRemoteWindowActionInput,
    publishRemoteWindowInputContext,
    remoteWindowInteractionEnabled,
    state,
  ]);

  return {
    resolveSurfaceInputGeometry,
    emitRemoteWindowActionInput,
    handleVideoSurfacePointerDown,
    handleVideoSurfacePointerMove,
    handleVideoSurfacePointerUp,
    handleVideoSurfacePointerCancel,
    handleVideoSurfaceLostPointerCapture,
    handleVideoSurfaceWheel,
    handleVideoSurfaceKey,
  };
}
