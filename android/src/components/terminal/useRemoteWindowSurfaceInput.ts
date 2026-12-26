// @policy-table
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
import { isAndroidRemoteTarget, readRemoteWindowGameMode, readRemoteWindowKeyboardMode } from '@zterm/shared';
import type {
  RemoteWindowInputEventPayload,
} from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { SurfaceTouchMode } from './useRemoteWindowTouchMode';
import { remoteWindowKeyText } from '../../lib/remote-window-input-mapping';
import {
  isMultiFingerPairGestureState,
  isPanLikeTouchMode,
} from '../../lib/remote-window-touch-action-types';
import {
  buildRemoteWindowClickInputEventRuntime,
  buildRemoteWindowPointerInputEventRuntime,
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
  REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS,
  type RemoteWindowTouchLocalEffect,
  type RemoteWindowTouchPairPointerSample,
  type RemoteWindowTouchPointerState,
  type RemoteWindowTouchSurfaceGeometry,
} from '../../lib/remote-window-touch-action-runtime';
import {
  REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
  REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
  REMOTE_WINDOW_FULLSCREEN_PAN_TAP_THRESHOLD_PX,
  type RemoteWindowInputMode,
} from './remote-window-overlay-constants';
import {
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
  type RemoteWindowVerticalAlign,
  type SurfacePointerGesture,
  type SurfacePointerPosition,
  type SurfaceSize,
} from './remote-window-overlay-helpers';
import {
  buildVirtualMouseClickEvent,
  buildVirtualMouseMoveEvent,
  buildVirtualMousePointerEvent,
  stepVirtualMousePosition,
  type VirtualMousePosition,
  type VirtualMouseTouchGesture,
} from './remote-window-virtual-mouse';
import {
  BROWSER_PINCH_PAGE_ZOOM_TABLE,
  decideSurfaceClassicDoubleTap,
  decideSurfaceLongPressAction,
  SURFACE_LONG_PRESS_MODE_TABLE,
  decideSurfacePinchDisposition,
  decideSurfaceSourceRectProjection,
  decideSurfaceWheelRoute,
  decideWorkspacePinchStageTransition,
  decidePinchFullscreenModeTransition,
  type CompositeCanvasLayout,
  type CompositeWindowSlot,
} from './remote-window-surface-input-policy';

export {
  BROWSER_PINCH_PAGE_ZOOM_TABLE,
  SURFACE_LONG_PRESS_MODE_TABLE,
  type CompositeCanvasLayout,
  type CompositeWindowSlot,
};

export interface FullscreenViewportState {
  scale: number;
  panX: number;
  panY: number;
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
  verticalAlign?: RemoteWindowVerticalAlign;
  bottomInsetPx: number;
  videoSurfaceRef: MutableRefObject<HTMLDivElement | null>;
  focusDisplayCanvasRef: MutableRefObject<HTMLCanvasElement | null>;
  videoElementRef?: MutableRefObject<HTMLVideoElement | null>;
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
    stageTransitionHandled?: boolean;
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
  workspacePaneZoomed?: boolean;
  onSetWorkspacePaneZoomed?: (zoomed: boolean) => void;
  pinchToFullscreenEnabled?: boolean;
  gameMode?: boolean;
  immersiveFullscreen?: boolean;
  onEnterFullscreen?: () => void;
  onEnterImmersiveFullscreen?: () => void;
  onExitImmersiveFullscreen?: () => void;
  onSetFullscreenDisplayMode?: (mode: 'fit' | 'fill') => void;
}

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
  verticalAlign = 'center',
  bottomInsetPx,
  videoSurfaceRef,
  focusDisplayCanvasRef,
  videoElementRef,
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
  workspacePaneZoomed = false,
  onSetWorkspacePaneZoomed,
  pinchToFullscreenEnabled = false,
  gameMode = false,
  immersiveFullscreen = false,
  onEnterFullscreen,
  onEnterImmersiveFullscreen,
  onExitImmersiveFullscreen,
  onSetFullscreenDisplayMode,
}: UseRemoteWindowSurfaceInputParams) {
  const adjusting = touchMode === 'adjust';
  const splitScrollSurface = baseSurfaceSize?.clipHeight !== undefined ? baseSurfaceSize : null;
  const directAndroidTouch = state.phase === 'targetLocked' && isAndroidRemoteTarget(state.target) && !adjusting;
  const localPan = useCallback(() => !directAndroidTouch && (adjusting || !!splitScrollSurface || (touchMode !== 'direct' && fullscreenViewportRef.current.scale > 1.01)),
    [adjusting, directAndroidTouch, touchMode, fullscreenViewportRef, splitScrollSurface]);
  const resolveSurfaceInputGeometry = useCallback((): RemoteWindowTouchSurfaceGeometry | null => {
return (state.phase !== 'targetLocked') ? (() => {
      return null;
    })() : (() => {
const surface = videoSurfaceRef.current;
const surfaceRect = surface?.getBoundingClientRect();
return (!surfaceRect || surfaceRect.width <= 0 || surfaceRect.height <= 0) ? (() => {
      return null;
    })() : (() => {
const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
      state.target,
      receiverFrameSize,
      compositeLayout ? focusedWindowSlot : null,
    );
const viewport = fullscreenViewportRef.current;
const displayMode = state.mode === 'fullscreen'
      ? fullscreenDisplayModeRef.current
      : initialFullscreenDisplayMode;
const displaySurface = state.mode === 'fullscreen' && baseSurfaceSize
      ? baseSurfaceSize
      : { width: surfaceRect.width, height: surfaceRect.height };
const liveMedia = !compositeLayout ? (focusDisplayCanvasRef.current ?? videoElementRef?.current ?? null) : null;
const liveMediaWidth = liveMedia
      ? (liveMedia instanceof HTMLVideoElement ? liveMedia.videoWidth : liveMedia.width)
      : 0;
const liveMediaHeight = liveMedia
      ? (liveMedia instanceof HTMLVideoElement ? liveMedia.videoHeight : liveMedia.height)
      : 0;
const renderedContent = liveMedia
      ? resolveRenderedMediaContentRect(
          surfaceRect,
          liveMedia.getBoundingClientRect(),
          receiverFrameSize?.width || liveMediaWidth || displaySourceSize.width,
          receiverFrameSize?.height || liveMediaHeight || displaySourceSize.height,
        )
      : null;
const content = renderedContent ?? resolveZoomedContentRect(displaySurface, displaySourceSize, viewport, displayMode, verticalAlign).content;
const projection = decideSurfaceSourceRectProjection({
      target: state.target,
      compositeLayout,
      focusedWindowSlot,
      hasOverviewMediaStream: Boolean(overviewMediaStream),
      displaySourceSize,
    });
return {
      surfaceRect: {
        left: surfaceRect.left,
        top: surfaceRect.top,
        width: surfaceRect.width,
        height: surfaceRect.height,
      },
      contentRect: content,
      sourceRect: projection.sourceRect,
      atlasNormCrop: projection.atlasNormCrop,
    };
})();
})();
}, [
    baseSurfaceSize,
    compositeLayout,
    focusDisplayCanvasRef,
    videoElementRef,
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
return (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) ? (() => {
      return null;
    })() : (deltaX === 0 && deltaY === 0) ? (() => {
      return null;
    })() : (() => {
const geometry = resolveSurfaceInputGeometry();
const point = geometry ? resolveRemoteWindowTouchSurfacePointRuntime(geometry, clientX, clientY) : null;
return (!point) ? (() => {
      return null;
    })() : (() => {
return {
      kind: 'scroll',
      unit: 'pixel',
      deltaX,
      deltaY,
      ...point,
    };
})();
})();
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
return (!start || start.pointerId !== eff.pointerId) ? (() => { return; })() : (() => {
start.moved = true;
setFullscreenViewport({
          scale: fullscreenViewportRef.current.scale,
          panX: start.startPanX + eff.deltaX,
          panY: start.startPanY + eff.deltaY,
        });
})();
},
      'local-pan-end': () => {
        surfaceLocalPanStartRef.current = null;
        commitFullscreenViewport();
      },
      'pinch-start': (eff) => {
        surfacePinchStartRef.current = {
          pointerId: eff.pointerId,
          startScale: fullscreenViewportRef.current.scale,
          stageTransitionHandled: false,
        };
      },
      'pinch-move': (eff) => {
const currentScale = fullscreenViewportRef.current.scale;
const pinchStart =
          eff.commit || surfacePinchStartRef.current?.pointerId !== eff.pointerId
            ? { pointerId: eff.pointerId, startScale: currentScale, stageTransitionHandled: false }
            : surfacePinchStartRef.current;
surfacePinchStartRef.current = pinchStart;
const stageTransition = decideWorkspacePinchStageTransition({
          eligible: Boolean(onSetWorkspacePaneZoomed && !adjusting && remoteWindowInteractionEnabled),
          stageTransitionHandled: Boolean(pinchStart.stageTransitionHandled),
          workspacePaneZoomed,
          startScale: pinchStart.startScale,
          currentScale,
          scaleRatio: eff.scaleRatio,
        });
return (stageTransition === 'ignore-latched-stage-transition'
          || stageTransition === 'hold-until-threshold') ? (() => {
          return;
        })() : (stageTransition === 'maximize-workspace-pane'
          || stageTransition === 'restore-workspace-multi-pane') ? (() => {
          surfacePinchStartRef.current = {
            pointerId: eff.pointerId,
            startScale: 1,
            stageTransitionHandled: true,
          };
          setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
          commitFullscreenViewport();
          onSetWorkspacePaneZoomed?.(stageTransition === 'maximize-workspace-pane');
          return;
        })() : (() => {
const pinchFullscreenAction = decidePinchFullscreenModeTransition({
          gameMode: Boolean(gameMode),
          eligible: Boolean(
            (pinchToFullscreenEnabled || gameMode)
            && !adjusting
            && remoteWindowInteractionEnabled
            && state.phase === 'targetLocked',
          ),
          stageTransitionHandled: Boolean(pinchStart.stageTransitionHandled),
          isFloating: state.phase === 'targetLocked' && state.mode === 'floating',
          immersiveFullscreen: Boolean(immersiveFullscreen),
          startScale: pinchStart.startScale,
          currentScale,
          scaleRatio: eff.scaleRatio,
        });
return (pinchFullscreenAction === 'ignore-latched'
          || pinchFullscreenAction === 'hold-until-threshold'
          || pinchFullscreenAction === 'hold-at-fullscreen') ? (() => {
          return;
        })() : (pinchFullscreenAction === 'enter-immersive-fullscreen') ? (() => {
          surfacePinchStartRef.current = {
            pointerId: eff.pointerId,
            startScale: 1,
            stageTransitionHandled: true,
          };
          setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
          commitFullscreenViewport();
          ((state.phase === 'targetLocked' && state.mode === 'floating') ? (() => { onEnterFullscreen?.(); })() : undefined);
          onEnterImmersiveFullscreen?.();
          return;
        })() : (pinchFullscreenAction === 'exit-immersive-fullscreen') ? (() => {
          surfacePinchStartRef.current = {
            pointerId: eff.pointerId,
            startScale: 1,
            stageTransitionHandled: true,
          };
          setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
          commitFullscreenViewport();
          onExitImmersiveFullscreen?.();
          return;
        })() : (() => {
const surfaceRect = videoSurfaceRef.current?.getBoundingClientRect();
const disposition = decideSurfacePinchDisposition({
          adjusting,
          browserPageZoomEnabled,
          webpageZoomUnavailable,
          commit: eff.commit,
          remoteWindowInteractionEnabled,
          scaleRatio: eff.scaleRatio,
          touchMode,
          activePointerCount: surfacePointersRef.current.size,
          isTargetLocked: state.phase === 'targetLocked',
          hasPositiveSurfaceRect: Boolean(
            surfaceRect && surfaceRect.width > 0 && surfaceRect.height > 0,
          ),
        });
__policySw1: {
const __policyDisc1 = (disposition);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('abort-insufficient-pointers');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
surfacePinchStartRef.current = null;
return;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('apply-anchored-viewport-scale');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('apply-unanchored-viewport-scale');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
            const nextScale = clampNumber(
              pinchStart.startScale * eff.scaleRatio,
              REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
              REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
            );
            for (let __policyOnce2 = (disposition === 'apply-anchored-viewport-scale'
              && state.phase === 'targetLocked'
              && surfaceRect) ? 1 : 0; __policyOnce2-- > 0;) {
              const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
                (state as Extract<typeof state, { phase: 'targetLocked' }>).target,
                receiverFrameSize,
                focusedWindowSlotRef.current,
              );
              const liveSurfaceRect = surfaceRect!;
              setFullscreenViewport((current) =>
                resolveAnchoredFullscreenViewportScale({
                  surface: splitScrollSurface ?? {
                    width: liveSurfaceRect.width,
                    height: liveSurfaceRect.height,
                  },
                  source: displaySourceSize,
                  current,
                  nextScale,
                  anchorClientX: eff.anchorClientX,
                  anchorClientY: eff.anchorClientY,
                  surfaceLeft: liveSurfaceRect.left,
                  surfaceTop: liveSurfaceRect.top,
                  displayMode: fullscreenDisplayModeRef.current,
                  keyboardPanAllowancePx: splitScrollSurface
                    ? 0
                    : Math.max(0, bottomInsetPx),
                  verticalAlign,
                }),
              );
              return;
            }
            setFullscreenViewport((current) => ({ ...current, scale: nextScale }));
            return;
          }
}
}
})();
})();
},
      'pinch-end': () => {
const handled = Boolean(surfacePinchStartRef.current?.stageTransitionHandled);
surfacePinchStartRef.current = null;
return (handled) ? (() => { return; })() : (!adjusting && (browserPageZoomEnabled || webpageZoomUnavailable)) ? (() => { return; })() : (() => {
commitFullscreenViewport();
})();
},
    };
    const handler = TOUCH_LOCAL_EFFECT_DISPATCH_TABLE[effect.kind] as (eff: RemoteWindowTouchLocalEffect) => void;
    handler(effect);
  }, [
    bottomInsetPx,
    splitScrollSurface,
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
    verticalAlign,
    state,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    surfacePointersRef,
    videoSurfaceRef,
    workspacePaneZoomed,
    onSetWorkspacePaneZoomed,
    pinchToFullscreenEnabled,
    gameMode,
    immersiveFullscreen,
    onEnterFullscreen,
    onEnterImmersiveFullscreen,
    onExitImmersiveFullscreen,
    onSetFullscreenDisplayMode,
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
    ((result.remoteEvents.length > 0) ? (() => {
      dispatchRemoteWindowInputEvents(result.remoteEvents);
    })() : undefined);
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
const vm = virtualMouseGestureRef.current;
const action = decideSurfaceLongPressAction({
      adjusting,
      activePointerCount: surfacePointersRef.current.size,
      inputMode: inputModeRef.current,
      gestureMode: gesture?.mode ?? null,
      suppressTap: Boolean(gesture && gesture.mode === 'actionPending' && gesture.suppressTap),
      panMoved: Boolean(gesture && gesture.mode === 'pan' && gesture.moved),
      hasVirtualMouseGesture: Boolean(vm),
      virtualMouseMoved: Boolean(vm?.moved),
      virtualMouseDraggingSelection: Boolean(vm?.draggingSelection),
    });
return (action === 'ignore') ? (() => {
      return;
    })() : (() => {
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => { return; })() : (action === 'start-virtual-mouse-drag-select' && vm) ? (() => {
      vm.draggingSelection = true;
      dispatchRemoteWindowInputEvents([
        buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'down', 'left', 1),
      ]);
      return;
    })() : (!gesture) ? (() => { return; })() : (() => {
const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
const result = resolveRemoteWindowTouchLongPressRuntime({ state: runtimeGesture, geometry });
((result.remoteEvents.length > 0) ? (() => {
      surfaceGestureRef.current = toOverlayTouchGesture(
        result.nextState,
        fullscreenViewportRef.current,
        surfaceLocalPanStartRef.current,
      );
      dispatchRemoteWindowInputEvents(result.remoteEvents);
    })() : undefined);
})();
})();
}, [
    adjusting,
    dispatchRemoteWindowInputEvents,
    fullscreenViewportRef,
    inputModeRef,
    longPressTimerRef,
    resolveSurfaceInputGeometry,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePointersRef,
    virtualMouseGestureRef,
    virtualMousePosRef,
  ]);

  const emitDirectAndroidPointer = useCallback((
    event: ReactPointerEvent<HTMLDivElement>,
    phase: 'down' | 'move' | 'up',
  ) => {
    const geometry = resolveSurfaceInputGeometry();
    const pointerEvent = geometry
      ? buildRemoteWindowPointerInputEventRuntime({
          pointer: pointerSampleFromReactEvent(event),
          geometry,
          phase,
          button: phase === 'move' ? 'none' : 'left',
          buttons: phase === 'up' ? 0 : 1,
        })
      : null;
    pointerEvent && dispatchRemoteWindowInputEvents([pointerEvent]);
  }, [dispatchRemoteWindowInputEvents, resolveSurfaceInputGeometry]);

  const handleDirectAndroidPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    requestBoundVideoPlayback();
    (window as unknown as { __ztermRemoteAudioPlayer?: { unlock?: (sr?: number) => void } })
      .__ztermRemoteAudioPlayer?.unlock?.(24000);
    publishRemoteWindowInputContext();
    setPicture('operate');
    event.currentTarget.focus();
    setPointerCaptureSafely(event.currentTarget, event.pointerId);
    surfacePointersRef.current.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
    clearLongPressTimer();
    emitDirectAndroidPointer(event, 'down');
    event.preventDefault();
    event.stopPropagation();
  }, [clearLongPressTimer, emitDirectAndroidPointer, publishRemoteWindowInputContext, requestBoundVideoPlayback, setPicture, surfacePointersRef]);

  const handleDirectAndroidPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    surfacePointersRef.current.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });
    emitDirectAndroidPointer(event, 'move');
    event.preventDefault();
    event.stopPropagation();
  }, [emitDirectAndroidPointer, surfacePointersRef]);

  const handleDirectAndroidPointerEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    clearLongPressTimer();
    emitDirectAndroidPointer(event, 'up');
    surfacePointersRef.current.delete(event.pointerId);
    releasePointerCaptureSafely(event.currentTarget, event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }, [clearLongPressTimer, emitDirectAndroidPointer, surfacePointersRef]);

  const handleVideoSurfacePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
return (state.phase !== 'targetLocked' || !remoteWindowInteractionEnabled) ? (() => {
      return;
    })() : (event.pointerType === 'touch' && !touchReady) ? (() => { return; })() : (directAndroidTouch && event.pointerType === 'touch') ? handleDirectAndroidPointerDown(event) : (surfaceGestureRef.current?.mode === 'actionDrag') ? (() => {
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
requestBoundVideoPlayback();
return (event.pointerType === 'mouse' && event.button > 2) ? (() => {
      return;
    })() : (() => {
((!adjusting) ? (() => { publishRemoteWindowInputContext(); })() : undefined);
((touchMode === 'direct' && surfacePointersRef.current.size === 0) ? (() => { setPicture('operate'); })() : undefined);
event.currentTarget.focus();
setPointerCaptureSafely(event.currentTarget, event.pointerId);
surfacePointersRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
const pointers = Array.from(surfacePointersRef.current.entries());
return (pointers.length >= 2 && event.pointerType === 'touch') ? (() => {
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
      ((upgradesAppliedLocalPan) ? (() => {
        surfaceLocalPanStartRef.current = null;
      })() : undefined);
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
      ((pairResult.localEffect.kind !== 'none') ? (() => {
        applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
      })() : undefined);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => {
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (touchMode === 'mouse' && event.pointerType === 'touch') ? (() => {
      virtualMouseGestureRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
        startAtMs: Date.now(),
        moved: false,
        draggingSelection: false,
      };
      clearLongPressTimer();
      ((!adjusting) ? (() => {
        longPressTimerRef.current = window.setTimeout(handleLongPressTimer, REMOTE_WINDOW_LONG_PRESS_MS);
      })() : undefined);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
const result = resolveRemoteWindowTouchPointerDownRuntime({
      state: toRemoteWindowTouchGestureState(surfaceGestureRef.current),
      pointer: pointerSampleFromReactEvent(event),
      geometry,
      zoomedProjection: adjusting || (event.pointerType === 'touch' && localPan()),
      touchMode: inputModeRef.current === 'touch',
    });
applyRemoteWindowTouchPointerResult(result);
clearLongPressTimer();
((!adjusting && inputModeRef.current === 'touch' && event.pointerType === 'touch') ? (() => {
      longPressTimerRef.current = window.setTimeout(handleLongPressTimer, REMOTE_WINDOW_LONG_PRESS_MS);
    })() : undefined);
event.preventDefault();
event.stopPropagation();
})();
})();
})();
})();
}, [
    applyRemoteWindowTouchLocalEffect,
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    directAndroidTouch,
    fullscreenViewportRef,
    handleDirectAndroidPointerDown,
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
return (state.phase !== 'targetLocked' || !remoteWindowInteractionEnabled) ? (() => {
      return;
    })() : (() => {
const previous = surfacePointersRef.current.get(event.pointerId);
return (!previous) ? (() => {
      return;
    })() : (directAndroidTouch && event.pointerType === 'touch') ? handleDirectAndroidPointerMove(event) : (() => {
surfacePointersRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
return (virtualMouseGestureRef.current?.pointerId === event.pointerId && inputModeRef.current === 'mouse') ? (() => {
      const vm = virtualMouseGestureRef.current;
      const dx = event.clientX - vm.lastClientX;
      const dy = event.clientY - vm.lastClientY;
      vm.lastClientX = event.clientX;
      vm.lastClientY = event.clientY;
      const geometry = resolveSurfaceInputGeometry();
      const dist = Math.hypot(event.clientX - vm.startClientX, event.clientY - vm.startClientY);
      ((!vm.moved && !vm.draggingSelection && dist >= 6) ? (() => {
        clearLongPressTimer();
        ((Date.now() - vm.startAtMs >= REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS && geometry) ? (() => {
          vm.draggingSelection = true;
          dispatchRemoteWindowInputEvents([
            buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'down', 'left', 1),
          ]);
        })() : (() => {
          vm.moved = true;
        })());
      })() : undefined);
      ((geometry && (vm.moved || vm.draggingSelection)) ? (() => {
        const nextPos = stepVirtualMousePosition(virtualMousePosRef.current, dx, dy, geometry);
        virtualMousePosRef.current = nextPos;
        setVirtualMousePos(nextPos);
        dispatchRemoteWindowInputEvents([
          buildVirtualMouseMoveEvent(nextPos, geometry, vm.draggingSelection ? 1 : 0),
        ]);
      })() : undefined);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
const gesture = surfaceGestureRef.current;
return (!gesture) ? (() => {
      return;
    })() : (() => {
const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
return (isMultiFingerPairGestureState(runtimeGesture)) ? (() => {
const first = surfacePointersRef.current.get(runtimeGesture.firstPointerId);
const second = surfacePointersRef.current.get(runtimeGesture.secondPointerId);
return (!first || !second) ? (() => {
        surfaceGestureRef.current = null;
        surfacePinchStartRef.current = null;
        surfaceLocalPanStartRef.current = null;
        return;
      })() : (() => {
const geometry = resolveSurfaceInputGeometry();
return (!geometry) ? (() => {
        event.preventDefault();
        event.stopPropagation();
        return;
      })() : (() => {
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
((pairResult.remoteEvents.length > 0) ? (() => {
        dispatchRemoteWindowInputEvents(pairResult.remoteEvents);
      })() : undefined);
((pairResult.localEffect.kind !== 'none') ? (() => {
        applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
      })() : undefined);
event.preventDefault();
event.stopPropagation();
return;
})();
})();
})() : (() => {
for (let __policyOnce1 = (runtimeGesture.mode !== 'idle') ? 1 : 0; __policyOnce1-- > 0;) {
      const geometry = resolveSurfaceInputGeometry();
      for (let __policyOnce2 = (geometry) ? 1 : 0; __policyOnce2-- > 0;) {
        const liveGeometry = geometry!;
        const result = resolveRemoteWindowTouchPointerMoveRuntime({
          state: runtimeGesture,
          pointer: pointerSampleFromReactEvent(event),
          geometry: liveGeometry,
          touchMode: inputModeRef.current === 'touch',
          scrollFraction: touchScrollFractionRef.current,
          invertGestureDirection: touchScrollInvertedRef.current,
        });
        (((result.nextState.mode !== 'actionPending' && result.nextState.mode !== 'idle' && result.nextState.mode !== 'localPan')
          || (result.nextState.mode === 'localPan' && result.nextState.moved)) ? (() => {
          clearLongPressTimer();
        })() : undefined);
        applyRemoteWindowTouchPointerResult(result);
        for (let __policyOnce16 = (result.consumed) ? 1 : 0; __policyOnce16-- > 0;) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }
return (gesture.mode === 'pan' && gesture.pointerId === event.pointerId) ? (() => {
      const deltaX = event.clientX - gesture.startClientX;
      const deltaY = event.clientY - gesture.startClientY;
      ((Math.hypot(deltaX, deltaY) > REMOTE_WINDOW_FULLSCREEN_PAN_TAP_THRESHOLD_PX) ? (() => {
        gesture.moved = true;
      })() : undefined);
      setFullscreenViewport({
        scale: fullscreenViewportRef.current.scale,
        panX: gesture.startPanX + deltaX,
        panY: gesture.startPanY + deltaY,
      });
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
})();
})();
})();
})();
})();
})();
}, [
    adjusting,
    applyRemoteWindowTouchLocalEffect,
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    directAndroidTouch,
    dispatchRemoteWindowInputEvents,
    fullscreenViewportRef,
    handleDirectAndroidPointerMove,
    inputModeRef,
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
return (!surfacePointersRef.current.has(event.pointerId)) ? (() => { return; })() : (directAndroidTouch && event.pointerType === 'touch') ? handleDirectAndroidPointerEnd(event) : (() => {
clearLongPressTimer();
const gesture = surfaceGestureRef.current;
((gesture) ? (() => {
      surfacePointersRef.current.set(event.pointerId, {
        clientX: event.clientX,
        clientY: event.clientY,
      });
    })() : undefined);
return (virtualMouseGestureRef.current?.pointerId === event.pointerId) ? (() => {
      const vm = virtualMouseGestureRef.current;
      virtualMouseGestureRef.current = null;
      surfacePointersRef.current.delete(event.pointerId);
      const geometry = resolveSurfaceInputGeometry();
      ((geometry) ? (() => {
        ((vm.draggingSelection) ? (() => {
          emitRemoteWindowActionInput(buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0));
        })() : (() => { ((!vm.moved) ? (() => {
          emitRemoteWindowActionInput(buildVirtualMouseClickEvent(virtualMousePosRef.current, geometry, 'left'));
        })() : undefined); })());
      })() : undefined);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (!gesture) ? (() => {
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      return;
    })() : (gesture.mode === 'pan' && gesture.pointerId === event.pointerId) ? (() => {
      ((!adjusting && !gesture.moved) ? (() => {
        const geometry = resolveSurfaceInputGeometry();
        const clickPayload = geometry
          ? buildRemoteWindowClickInputEventRuntime({
              pointerId: gesture.pointerId,
              clientX: gesture.startClientX,
              clientY: gesture.startClientY,
              geometry,
            })
          : null;
        ((clickPayload) ? (() => {
          emitRemoteWindowActionInput(clickPayload);
        })() : undefined);
      })() : undefined);
      commitFullscreenViewport();
      surfaceLocalPanStartRef.current = null;
      surfaceGestureRef.current = null;
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
for (let __policyOnce1 = (runtimeGesture.mode !== 'idle') ? 1 : 0; __policyOnce1-- > 0;) {
      const geometry = resolveSurfaceInputGeometry();
      for (let __policyOnce3 = (geometry) ? 1 : 0; __policyOnce3-- > 0;) {
        const liveGeometry = geometry!;
        const result = resolveRemoteWindowTouchPointerUpRuntime({
          state: runtimeGesture,
          pointer: pointerSampleFromReactEvent(event),
          geometry: liveGeometry,
          scrollFraction: touchScrollFractionRef.current,
          invertGestureDirection: false,
          touchMode: inputModeRef.current === 'touch',
        });
        const isLeftClick = result.remoteEvents.some(
          (remoteEvent) => remoteEvent.kind === 'click' && remoteEvent.button === 'left',
        );
        const doubleTapAction = decideSurfaceClassicDoubleTap({
          isLeftClick,
          isTargetLocked: state.phase === 'targetLocked',
          touchMode,
          pointerType: event.pointerType,
          isFullscreenMode: state.phase === 'targetLocked' && state.mode === 'fullscreen',
          nowMs: event.timeStamp,
          clientX: event.clientX,
          clientY: event.clientY,
          lastTap: lastTapRef.current,
        });

        for (let __policyOnce5 = (doubleTapAction === 'consume-double-tap-fullscreen-zoom'
          || doubleTapAction === 'consume-double-tap-non-fullscreen') ? 1 : 0; __policyOnce5-- > 0;) {
          lastTapRef.current = null;
          ((doubleTapAction === 'consume-double-tap-fullscreen-zoom') ? (() => {
            const doubleClickEvents = result.remoteEvents.map((remoteEvent) => (
              remoteEvent.kind === 'click' && remoteEvent.button === 'left'
                ? { ...remoteEvent, clickCount: 2 }
                : remoteEvent
            ));
            applyRemoteWindowTouchPointerResult({ ...result, remoteEvents: doubleClickEvents });
          })() : (() => {
            applyRemoteWindowTouchPointerResult({ ...result, remoteEvents: [] });
          })());
          releasePointerCaptureSafely(event.currentTarget, event.pointerId);
          ((result.consumed) ? (() => {
            surfacePointersRef.current.delete(event.pointerId);
          })() : undefined);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        ((doubleTapAction === 'record-first-tap-and-pass') ? (() => {
          lastTapRef.current = {
            atMs: event.timeStamp,
            clientX: event.clientX,
            clientY: event.clientY,
          };
        })() : undefined);
        applyRemoteWindowTouchPointerResult(result);
        for (let __policyOnce24 = (result.consumed) ? 1 : 0; __policyOnce24-- > 0;) {
          surfacePointersRef.current.delete(event.pointerId);
          releasePointerCaptureSafely(event.currentTarget, event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }
for (const __policyCond6 of [(isMultiFingerPairGestureState(runtimeGesture))]) { for (let __policyOnce6 = __policyCond6 ? 1 : 0; __policyOnce6-- > 0;) {
      const pairGesture = runtimeGesture as Extract<typeof runtimeGesture, { mode: 'twoFingerCandidate' | 'twoFingerScroll' | 'twoFingerPan' | 'pinch' }>;
      const first = surfacePointersRef.current.get(pairGesture.firstPointerId);
      const second = surfacePointersRef.current.get(pairGesture.secondPointerId);
      for (let __policyOnce25 = (!first || !second) ? 1 : 0; __policyOnce25-- > 0;) {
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
      for (let __policyOnce26 = (!geometry) ? 1 : 0; __policyOnce26-- > 0;) {
        surfacePointersRef.current.delete(event.pointerId);
        releasePointerCaptureSafely(event.currentTarget, event.pointerId);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const liveGeometry = geometry!;
      const liveFirst = first!;
      const liveSecond = second!;
      const pairFirst: RemoteWindowTouchPairPointerSample = {
        pointerId: pairGesture.firstPointerId,
        pointerType: 'touch',
        clientX: liveFirst.clientX,
        clientY: liveFirst.clientY,
        timeMs: Date.now(),
      };
      const pairSecond: RemoteWindowTouchPairPointerSample = {
        pointerId: pairGesture.secondPointerId,
        pointerType: 'touch',
        clientX: liveSecond.clientX,
        clientY: liveSecond.clientY,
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
        geometry: liveGeometry,
        remainingPointer: remainingSample,
        timeMs: event.timeStamp,
        scrollFraction: touchScrollFractionRef.current,
        invertGestureDirection: touchScrollInvertedRef.current,
        remainingPointerMode: localPan()
          ? 'local-pan'
          : 'remote-action',
        rightClickEnabled: !adjusting,
      });
      ((pairResult.localEffect.kind !== 'none') ? (() => {
        applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
      })() : undefined);
      ((pairResult.nextState.mode === 'localPan') ? (() => {
        surfaceLocalPanStartRef.current = {
          pointerId: pairResult.nextState.pointerId,
          startPanX: fullscreenViewportRef.current.panX,
          startPanY: fullscreenViewportRef.current.panY,
          moved: pairResult.nextState.moved,
        };
      })() : undefined);
      ((pairResult.nextState.mode === 'idle') ? (() => {
        surfaceLocalPanStartRef.current = null;
      })() : undefined);
      surfaceGestureRef.current = toOverlayTouchGesture(
        pairResult.nextState,
        fullscreenViewportRef.current,
        surfaceLocalPanStartRef.current,
      );
      ((pairResult.remoteEvents.length > 0) ? (() => {
        dispatchRemoteWindowInputEvents(pairResult.remoteEvents);
      })() : undefined);
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    } for (let __policyElse6 = __policyCond6 ? 0 : 1; __policyElse6-- > 0;) {
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
    } }
})();
})();
}, [
    applyRemoteWindowTouchLocalEffect,
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    commitFullscreenViewport,
    directAndroidTouch,
    dispatchRemoteWindowInputEvents,
    emitRemoteWindowActionInput,
    fullscreenViewportRef,
    handleDirectAndroidPointerEnd,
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
return (!surfacePointersRef.current.has(event.pointerId)) ? (() => { return; })() : (directAndroidTouch && event.pointerType === 'touch') ? handleDirectAndroidPointerEnd(event) : (() => {
clearLongPressTimer();
return (virtualMouseGestureRef.current?.pointerId === event.pointerId) ? (() => {
      const vm = virtualMouseGestureRef.current;
      virtualMouseGestureRef.current = null;
      surfacePointersRef.current.delete(event.pointerId);
      releasePointerCaptureSafely(event.currentTarget, event.pointerId);
      ((vm.draggingSelection) ? (() => {
        const geometry = resolveSurfaceInputGeometry();
        ((geometry) ? (() => {
          emitRemoteWindowActionInput(buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0));
        })() : undefined);
      })() : undefined);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
const gesture = surfaceGestureRef.current;
surfacePointersRef.current.delete(event.pointerId);
releasePointerCaptureSafely(event.currentTarget, event.pointerId);
const runtimeGesture = gesture ? toRemoteWindowTouchGestureState(gesture) : createRemoteWindowTouchPointerState();
for (let __policyOnce2 = (gesture
      && (
        ('pointerId' in gesture && gesture.pointerId === event.pointerId)
        || isMultiFingerPairGestureState(runtimeGesture)
      )) ? 1 : 0; __policyOnce2-- > 0;) {
      for (let __policyOnce4 = (runtimeGesture.mode !== 'idle' && !isMultiFingerPairGestureState(runtimeGesture)) ? 1 : 0; __policyOnce4-- > 0;) {
        const geometry = resolveSurfaceInputGeometry();
        for (let __policyOnce8 = (geometry) ? 1 : 0; __policyOnce8-- > 0;) {
          const liveGeometry = geometry!;
          const result = resolveRemoteWindowTouchPointerCancelRuntime({
            state: runtimeGesture,
            pointer: pointerSampleFromReactEvent(event),
            geometry: liveGeometry,
          });
          applyRemoteWindowTouchPointerResult(result);
          for (let __policyOnce32 = (result.consumed) ? 1 : 0; __policyOnce32-- > 0;) {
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
})();
})();
}, [
    applyRemoteWindowTouchPointerResult,
    clearLongPressTimer,
    directAndroidTouch,
    emitRemoteWindowActionInput,
    handleDirectAndroidPointerEnd,
    resolveSurfaceInputGeometry,
    surfaceGestureRef,
    surfaceLocalPanStartRef,
    surfacePinchStartRef,
    surfacePointersRef,
    virtualMouseGestureRef,
    virtualMousePosRef,
  ]);

  settleGestureSequenceRef.current = () => {
    lastTapRef.current = null;
    const vm = virtualMouseGestureRef.current;
    virtualMouseGestureRef.current = null;
    ((vm?.draggingSelection) ? (() => {
      const geometry = resolveSurfaceInputGeometry();
      ((geometry) ? (() => {
        emitRemoteWindowActionInput(buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0));
      })() : undefined);
    })() : undefined);
    const gesture = surfaceGestureRef.current;
    ((gesture) ? (() => {
      const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
      ((runtimeGesture.mode !== 'idle') ? (() => {
        const geometry = resolveSurfaceInputGeometry();
        ((geometry) ? (() => {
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
        })() : undefined);
      })() : undefined);
    })() : undefined);
    clearSurfacePointerState();
  };

  useEffect(() => {
    const handleWindowBlur = () => settleGestureSequence();
    window.addEventListener('blur', handleWindowBlur);
    return () => window.removeEventListener('blur', handleWindowBlur);
  }, [settleGestureSequence]);

  const handleVideoSurfaceLostPointerCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
return (!surfacePointersRef.current.has(event.pointerId)) ? (() => { return; })() : (() => {
const gesture = surfaceGestureRef.current;
return (!gesture) ? (() => {
      return;
    })() : ('pointerId' in gesture && gesture.pointerId !== event.pointerId) ? (() => {
      return;
    })() : (() => {
settleGestureSequence();
})();
})();
}, [settleGestureSequence, surfaceGestureRef, surfacePointersRef]);

  const handleVideoSurfaceWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
const wheelPlan = decideSurfaceWheelRoute({
      remoteWindowInteractionEnabled,
      adjusting,
      splitClipHeight: splitScrollSurface?.clipHeight,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
    });
return (wheelPlan.action === 'ignore-disabled-or-adjusting') ? (() => {
      return;
    })() : (wheelPlan.action === 'handle-ctrl-wheel-pinch') ? (() => {
event.preventDefault();
event.stopPropagation();
const scaleRatio = event.deltaY < 0 ? 1.2 : event.deltaY > 0 ? 0.8 : 1;
return (scaleRatio === 1) ? (() => { return; })() : (() => {
const action = decidePinchFullscreenModeTransition({
        gameMode: Boolean(gameMode),
        eligible: Boolean((pinchToFullscreenEnabled || gameMode) && !adjusting && remoteWindowInteractionEnabled && state.phase === 'targetLocked'),
        stageTransitionHandled: false,
        isFloating: state.phase === 'targetLocked' && state.mode === 'floating',
        immersiveFullscreen: Boolean(immersiveFullscreen),
        startScale: fullscreenViewportRef.current.scale,
        currentScale: fullscreenViewportRef.current.scale,
        scaleRatio,
      });
((action === 'enter-immersive-fullscreen') ? (() => {
        setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
        commitFullscreenViewport();
        ((state.phase === 'targetLocked' && state.mode === 'floating') ? (() => { onEnterFullscreen?.(); })() : undefined);
        onEnterImmersiveFullscreen?.();
      })() : (() => { ((action === 'exit-immersive-fullscreen') ? (() => {
        setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
        commitFullscreenViewport();
        onExitImmersiveFullscreen?.();
      })() : (() => { ((action === 'pass-through-local-zoom') ? (() => {
        const nextScale = clampNumber(fullscreenViewportRef.current.scale * scaleRatio, REMOTE_WINDOW_FULLSCREEN_MIN_SCALE, REMOTE_WINDOW_FULLSCREEN_MAX_SCALE);
        setFullscreenViewport((current) => ({ ...current, scale: nextScale }));
        commitFullscreenViewport();
      })() : undefined); })()); })());
return;
})();
})() : (wheelPlan.action === 'pan-split-scroll-surface') ? (() => {
      setFullscreenViewport((current) => ({
        ...current,
        panY: current.panY - wheelPlan.splitPanDeltaY,
      }));
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (() => {
publishRemoteWindowInputContext();
const scrollPayload = resolveScrollInputEvent(
      event.clientX,
      event.clientY,
      event.deltaX,
      event.deltaY,
    );
return (!scrollPayload) ? (() => {
      return;
    })() : (() => {
emitRemoteWindowActionInput(scrollPayload);
event.preventDefault();
event.stopPropagation();
})();
})();
}, [
    adjusting,
    commitFullscreenViewport,
    emitRemoteWindowActionInput,
    fullscreenViewportRef,
    gameMode,
    immersiveFullscreen,
    onEnterFullscreen,
    onEnterImmersiveFullscreen,
    onExitImmersiveFullscreen,
    pinchToFullscreenEnabled,
    publishRemoteWindowInputContext,
    remoteWindowInteractionEnabled,
    resolveScrollInputEvent,
    setFullscreenViewport,
    splitScrollSurface,
    state,
  ]);

  const handleVideoSurfaceKey = useCallback((
    event: ReactKeyboardEvent<HTMLDivElement>,
    phase: 'down' | 'up',
  ) => {
return (immersiveFullscreen && event.key === 'Escape') ? (() => {
      ((phase === 'down') ? (() => { onExitImmersiveFullscreen?.(); })() : undefined);
      event.preventDefault();
      event.stopPropagation();
      return;
    })() : (state.phase !== 'targetLocked' || !state.streamId || !remoteWindowInteractionEnabled) ? (() => {
      return;
    })() : (() => {
publishRemoteWindowInputContext();
emitRemoteWindowActionInput({
      kind: 'key',
      phase,
      key: event.key,
      code: event.code,
      text: phase === 'down' ? remoteWindowKeyText(event.key, event) : undefined,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      ...(readRemoteWindowKeyboardMode() === 'hardware' || readRemoteWindowGameMode()
        ? { hardwareKeycode: true }
        : {}),
    });
event.preventDefault();
event.stopPropagation();
})();
}, [
    emitRemoteWindowActionInput,
    immersiveFullscreen,
    onExitImmersiveFullscreen,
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
