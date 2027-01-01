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
  onRevealWorkspaceAddBar?: () => void;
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
  onRevealWorkspaceAddBar,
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
if ((state.phase !== 'targetLocked')) return null;
const surface = videoSurfaceRef.current;
const surfaceRect = surface?.getBoundingClientRect();
if ((!surfaceRect || surfaceRect.width <= 0 || surfaceRect.height <= 0)) return null;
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
if ((!Number.isFinite(deltaX) || !Number.isFinite(deltaY))) return null;
if ((deltaX === 0 && deltaY === 0)) return null;
const geometry = resolveSurfaceInputGeometry();
const point = geometry ? resolveRemoteWindowTouchSurfacePointRuntime(geometry, clientX, clientY) : null;
return (!point) ? (null) : ({
      kind: 'scroll',
      unit: 'pixel',
      deltaX,
      deltaY,
      ...point,
    });
}, [resolveSurfaceInputGeometry]);

  const emitRemoteWindowActionInput = useCallback((
    eventPayload: RemoteWindowInputEventPayload['event'],
  ) => dispatchRemoteWindowInputEvents([eventPayload]), [dispatchRemoteWindowInputEvents]);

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
if ((!start || start.pointerId !== eff.pointerId)) return undefined;
start.moved = true;
setFullscreenViewport({
          scale: fullscreenViewportRef.current.scale,
          panX: start.startPanX + eff.deltaX,
          panY: start.startPanY + eff.deltaY,
        });
return undefined;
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
          eligible: Boolean((onSetWorkspacePaneZoomed || onRevealWorkspaceAddBar) && !adjusting && remoteWindowInteractionEnabled),
          stageTransitionHandled: Boolean(pinchStart.stageTransitionHandled),
          workspacePaneZoomed: onSetWorkspacePaneZoomed ? workspacePaneZoomed : true,
          startScale: pinchStart.startScale,
          currentScale,
          scaleRatio: eff.scaleRatio,
        });
if ((stageTransition === 'ignore-latched-stage-transition'
          || stageTransition === 'hold-until-threshold')) return undefined;
if ((stageTransition === 'reveal-workspace-add-bar')) {
surfacePinchStartRef.current = {
  pointerId: eff.pointerId,
  startScale: 1,
  stageTransitionHandled: true,
};
setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
commitFullscreenViewport();
onRevealWorkspaceAddBar?.();
return;
}
if ((stageTransition === 'maximize-workspace-pane'
          || stageTransition === 'restore-workspace-multi-pane')) {
surfacePinchStartRef.current = {
  pointerId: eff.pointerId,
  startScale: 1,
  stageTransitionHandled: true,
};
setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
commitFullscreenViewport();
onSetWorkspacePaneZoomed?.(stageTransition === 'maximize-workspace-pane');
if ((stageTransition === 'restore-workspace-multi-pane')) { onRevealWorkspaceAddBar?.(); }
return;
}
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
if ((pinchFullscreenAction === 'ignore-latched'
          || pinchFullscreenAction === 'hold-until-threshold'
          || pinchFullscreenAction === 'hold-at-fullscreen')) return undefined;
if ((pinchFullscreenAction === 'enter-immersive-fullscreen')) {
surfacePinchStartRef.current = {
  pointerId: eff.pointerId,
  startScale: 1,
  stageTransitionHandled: true,
};
setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
commitFullscreenViewport();
if ((state.phase === 'targetLocked' && state.mode === 'floating')) onEnterFullscreen?.();
onEnterImmersiveFullscreen?.();
return;
}
if ((pinchFullscreenAction === 'exit-immersive-fullscreen')) {
surfacePinchStartRef.current = {
  pointerId: eff.pointerId,
  startScale: 1,
  stageTransitionHandled: true,
};
setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
commitFullscreenViewport();
onExitImmersiveFullscreen?.();
return;
}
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
switchBlock1: switch ((disposition)) {
  case ('abort-insufficient-pointers'):
    {
      surfacePinchStartRef.current = null;
      return;
    }
  case ('apply-anchored-viewport-scale'):
  case ('apply-unanchored-viewport-scale'):
    {
      const nextScale = clampNumber(
                    pinchStart.startScale * eff.scaleRatio,
                    REMOTE_WINDOW_FULLSCREEN_MIN_SCALE,
                    REMOTE_WINDOW_FULLSCREEN_MAX_SCALE,
                  );
                  if ((disposition === 'apply-anchored-viewport-scale'
                    && state.phase === 'targetLocked'
                    && surfaceRect)) {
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
return undefined;
},
      'pinch-end': () => {
const handled = Boolean(surfacePinchStartRef.current?.stageTransitionHandled);
surfacePinchStartRef.current = null;
if ((handled)) return undefined;
if ((!adjusting && (browserPageZoomEnabled || webpageZoomUnavailable))) return undefined;
commitFullscreenViewport();
return undefined;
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
    onRevealWorkspaceAddBar,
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
        if ((result.remoteEvents.length > 0)) dispatchRemoteWindowInputEvents(result.remoteEvents);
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
if ((action === 'ignore')) return undefined;
const geometry = resolveSurfaceInputGeometry();
if ((!geometry)) return undefined;
if ((action === 'start-virtual-mouse-drag-select' && vm)) {
vm.draggingSelection = true;
dispatchRemoteWindowInputEvents([
  buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'down', 'left', 1),
]);
return;
}
if ((!gesture)) return undefined;
const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
const result = resolveRemoteWindowTouchLongPressRuntime({ state: runtimeGesture, geometry });
if ((result.remoteEvents.length > 0)) {
  surfaceGestureRef.current = toOverlayTouchGesture(
    result.nextState,
    fullscreenViewportRef.current,
    surfaceLocalPanStartRef.current,
  );
  dispatchRemoteWindowInputEvents(result.remoteEvents);
}
return undefined;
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
if (state.phase !== 'targetLocked' || !remoteWindowInteractionEnabled) return undefined;
if (event.pointerType === 'touch' && !touchReady) return undefined;
if (directAndroidTouch && event.pointerType === 'touch') return handleDirectAndroidPointerDown(event);
if (surfaceGestureRef.current?.mode === 'actionDrag') {
  event.preventDefault();
  event.stopPropagation();
  return;
}
requestBoundVideoPlayback();
if ((event.pointerType === 'mouse' && event.button > 2)) return undefined;
if ((!adjusting)) publishRemoteWindowInputContext();
if ((touchMode === 'direct' && surfacePointersRef.current.size === 0)) setPicture('operate');
if (event.pointerType !== 'touch') {
  event.currentTarget.focus();
}
setPointerCaptureSafely(event.currentTarget, event.pointerId);
surfacePointersRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
const pointers = Array.from(surfacePointersRef.current.entries());
if ((pointers.length >= 2 && event.pointerType === 'touch')) {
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
if ((upgradesAppliedLocalPan)) surfaceLocalPanStartRef.current = null;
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
if ((pairResult.localEffect.kind !== 'none')) applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
event.preventDefault();
event.stopPropagation();
return;
}
const geometry = resolveSurfaceInputGeometry();
if ((!geometry)) {
event.preventDefault();
event.stopPropagation();
return;
}
if ((touchMode === 'mouse' && event.pointerType === 'touch')) {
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
if ((!adjusting)) longPressTimerRef.current = window.setTimeout(handleLongPressTimer, REMOTE_WINDOW_LONG_PRESS_MS);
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
if ((!adjusting && inputModeRef.current === 'touch' && event.pointerType === 'touch')) longPressTimerRef.current = window.setTimeout(handleLongPressTimer, REMOTE_WINDOW_LONG_PRESS_MS);
event.preventDefault();
event.stopPropagation();
return undefined;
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
if ((state.phase !== 'targetLocked' || !remoteWindowInteractionEnabled)) return undefined;
const previous = surfacePointersRef.current.get(event.pointerId);
if (!previous) return undefined;
if (directAndroidTouch && event.pointerType === 'touch') return handleDirectAndroidPointerMove(event);
surfacePointersRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
if ((virtualMouseGestureRef.current?.pointerId === event.pointerId && inputModeRef.current === 'mouse')) {
const vm = virtualMouseGestureRef.current;
const dx = event.clientX - vm.lastClientX;
const dy = event.clientY - vm.lastClientY;
vm.lastClientX = event.clientX;
vm.lastClientY = event.clientY;
const geometry = resolveSurfaceInputGeometry();
const dist = Math.hypot(event.clientX - vm.startClientX, event.clientY - vm.startClientY);
if ((!vm.moved && !vm.draggingSelection && dist >= 6)) {
  clearLongPressTimer();
    if ((Date.now() - vm.startAtMs >= REMOTE_WINDOW_TOUCH_DRAG_HOLD_MS && geometry)) {
    vm.draggingSelection = true;
    dispatchRemoteWindowInputEvents([
      buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'down', 'left', 1),
    ]);
  }
  else vm.moved = true;
}
if ((geometry && (vm.moved || vm.draggingSelection))) {
  const nextPos = stepVirtualMousePosition(virtualMousePosRef.current, dx, dy, geometry);
  virtualMousePosRef.current = nextPos;
  setVirtualMousePos(nextPos);
  dispatchRemoteWindowInputEvents([
    buildVirtualMouseMoveEvent(nextPos, geometry, vm.draggingSelection ? 1 : 0),
  ]);
}
event.preventDefault();
event.stopPropagation();
return;
}
const gesture = surfaceGestureRef.current;
if ((!gesture)) return undefined;
const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
if ((isMultiFingerPairGestureState(runtimeGesture))) {
const first = surfacePointersRef.current.get(runtimeGesture.firstPointerId);
const second = surfacePointersRef.current.get(runtimeGesture.secondPointerId);
if ((!first || !second)) {
surfaceGestureRef.current = null;
surfacePinchStartRef.current = null;
surfaceLocalPanStartRef.current = null;
return;
}
const geometry = resolveSurfaceInputGeometry();
if ((!geometry)) {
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
if ((pairResult.remoteEvents.length > 0)) dispatchRemoteWindowInputEvents(pairResult.remoteEvents);
if ((pairResult.localEffect.kind !== 'none')) applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
event.preventDefault();
event.stopPropagation();
return;
}
if ((runtimeGesture.mode !== 'idle')) {
      const geometry = resolveSurfaceInputGeometry();
      if ((geometry)) {
        const liveGeometry = geometry!;
        const result = resolveRemoteWindowTouchPointerMoveRuntime({
          state: runtimeGesture,
          pointer: pointerSampleFromReactEvent(event),
          geometry: liveGeometry,
          touchMode: inputModeRef.current === 'touch',
          scrollFraction: touchScrollFractionRef.current,
          invertGestureDirection: touchScrollInvertedRef.current,
        });
                if (((result.nextState.mode !== 'actionPending' && result.nextState.mode !== 'idle' && result.nextState.mode !== 'localPan')
          || (result.nextState.mode === 'localPan' && result.nextState.moved))) clearLongPressTimer();
        applyRemoteWindowTouchPointerResult(result);
        if ((result.consumed)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }
if ((gesture.mode === 'pan' && gesture.pointerId === event.pointerId)) {
const deltaX = event.clientX - gesture.startClientX;
const deltaY = event.clientY - gesture.startClientY;
if ((Math.hypot(deltaX, deltaY) > REMOTE_WINDOW_FULLSCREEN_PAN_TAP_THRESHOLD_PX)) gesture.moved = true;
setFullscreenViewport({
  scale: fullscreenViewportRef.current.scale,
  panX: gesture.startPanX + deltaX,
  panY: gesture.startPanY + deltaY,
});
event.preventDefault();
event.stopPropagation();
return;
}
return undefined;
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
if (!surfacePointersRef.current.has(event.pointerId)) return undefined;
if (directAndroidTouch && event.pointerType === 'touch') return handleDirectAndroidPointerEnd(event);
clearLongPressTimer();
const gesture = surfaceGestureRef.current;
if ((gesture)) surfacePointersRef.current.set(event.pointerId, {
    clientX: event.clientX,
    clientY: event.clientY,
  });
if ((virtualMouseGestureRef.current?.pointerId === event.pointerId)) {
const vm = virtualMouseGestureRef.current;
virtualMouseGestureRef.current = null;
surfacePointersRef.current.delete(event.pointerId);
const geometry = resolveSurfaceInputGeometry();
if ((geometry)) if ((vm.draggingSelection)) emitRemoteWindowActionInput(buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0));
  else if ((!vm.moved)) emitRemoteWindowActionInput(buildVirtualMouseClickEvent(virtualMousePosRef.current, geometry, 'left'));
releasePointerCaptureSafely(event.currentTarget, event.pointerId);
event.preventDefault();
event.stopPropagation();
return;
}
if ((!gesture)) {
surfacePointersRef.current.delete(event.pointerId);
releasePointerCaptureSafely(event.currentTarget, event.pointerId);
return;
}
if ((gesture.mode === 'pan' && gesture.pointerId === event.pointerId)) {
if ((!adjusting && !gesture.moved)) {
  const geometry = resolveSurfaceInputGeometry();
  const clickPayload = geometry
    ? buildRemoteWindowClickInputEventRuntime({
        pointerId: gesture.pointerId,
        clientX: gesture.startClientX,
        clientY: gesture.startClientY,
        geometry,
      })
    : null;
    if ((clickPayload)) emitRemoteWindowActionInput(clickPayload);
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
if ((runtimeGesture.mode !== 'idle')) {
      const geometry = resolveSurfaceInputGeometry();
      if ((geometry)) {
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

        if ((doubleTapAction === 'consume-double-tap-fullscreen-zoom'
          || doubleTapAction === 'consume-double-tap-non-fullscreen')) {
          lastTapRef.current = null;
                    if ((doubleTapAction === 'consume-double-tap-fullscreen-zoom')) {
            const doubleClickEvents = result.remoteEvents.map((remoteEvent) => (
              remoteEvent.kind === 'click' && remoteEvent.button === 'left'
                ? { ...remoteEvent, clickCount: 2 }
                : remoteEvent
            ));
            applyRemoteWindowTouchPointerResult({ ...result, remoteEvents: doubleClickEvents });
          }
          else applyRemoteWindowTouchPointerResult({ ...result, remoteEvents: [] });
          releasePointerCaptureSafely(event.currentTarget, event.pointerId);
                    if ((result.consumed)) surfacePointersRef.current.delete(event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
                if ((doubleTapAction === 'record-first-tap-and-pass')) lastTapRef.current = {
            atMs: event.timeStamp,
            clientX: event.clientX,
            clientY: event.clientY,
          };
        applyRemoteWindowTouchPointerResult(result);
        if ((result.consumed)) {
          surfacePointersRef.current.delete(event.pointerId);
          releasePointerCaptureSafely(event.currentTarget, event.pointerId);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }
if ((isMultiFingerPairGestureState(runtimeGesture))) {
  const pairGesture = runtimeGesture as Extract<typeof runtimeGesture, { mode: 'twoFingerCandidate' | 'twoFingerScroll' | 'twoFingerPan' | 'pinch' }>;
  const first = surfacePointersRef.current.get(pairGesture.firstPointerId);
  const second = surfacePointersRef.current.get(pairGesture.secondPointerId);
  if ((!first || !second)) {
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
  if ((!geometry)) {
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
        if ((pairResult.localEffect.kind !== 'none')) applyRemoteWindowTouchLocalEffect(pairResult.localEffect);
        if ((pairResult.nextState.mode === 'localPan')) surfaceLocalPanStartRef.current = {
      pointerId: pairResult.nextState.pointerId,
      startPanX: fullscreenViewportRef.current.panX,
      startPanY: fullscreenViewportRef.current.panY,
      moved: pairResult.nextState.moved,
    };
        if ((pairResult.nextState.mode === 'idle')) surfaceLocalPanStartRef.current = null;
  surfaceGestureRef.current = toOverlayTouchGesture(
    pairResult.nextState,
    fullscreenViewportRef.current,
    surfaceLocalPanStartRef.current,
  );
        if ((pairResult.remoteEvents.length > 0)) dispatchRemoteWindowInputEvents(pairResult.remoteEvents);
  surfacePointersRef.current.delete(event.pointerId);
  releasePointerCaptureSafely(event.currentTarget, event.pointerId);
  event.preventDefault();
  event.stopPropagation();
} else releasePointerCaptureSafely(event.currentTarget, event.pointerId);
return undefined;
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
if (!surfacePointersRef.current.has(event.pointerId)) return undefined;
if (directAndroidTouch && event.pointerType === 'touch') return handleDirectAndroidPointerEnd(event);
clearLongPressTimer();
if ((virtualMouseGestureRef.current?.pointerId === event.pointerId)) {
const vm = virtualMouseGestureRef.current;
virtualMouseGestureRef.current = null;
surfacePointersRef.current.delete(event.pointerId);
releasePointerCaptureSafely(event.currentTarget, event.pointerId);
if ((vm.draggingSelection)) {
  const geometry = resolveSurfaceInputGeometry();
    if ((geometry)) emitRemoteWindowActionInput(buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0));
}
event.preventDefault();
event.stopPropagation();
return;
}
const gesture = surfaceGestureRef.current;
surfacePointersRef.current.delete(event.pointerId);
releasePointerCaptureSafely(event.currentTarget, event.pointerId);
const runtimeGesture = gesture ? toRemoteWindowTouchGestureState(gesture) : createRemoteWindowTouchPointerState();
if ((gesture
      && (
        ('pointerId' in gesture && gesture.pointerId === event.pointerId)
        || isMultiFingerPairGestureState(runtimeGesture)
      ))) {
      if ((runtimeGesture.mode !== 'idle' && !isMultiFingerPairGestureState(runtimeGesture))) {
        const geometry = resolveSurfaceInputGeometry();
        if ((geometry)) {
          const liveGeometry = geometry!;
          const result = resolveRemoteWindowTouchPointerCancelRuntime({
            state: runtimeGesture,
            pointer: pointerSampleFromReactEvent(event),
            geometry: liveGeometry,
          });
          applyRemoteWindowTouchPointerResult(result);
          if ((result.consumed)) {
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
return undefined;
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
        if ((vm?.draggingSelection)) {
      const geometry = resolveSurfaceInputGeometry();
            if ((geometry)) emitRemoteWindowActionInput(buildVirtualMousePointerEvent(virtualMousePosRef.current, geometry, 'up', 'left', 0));
    }
    const gesture = surfaceGestureRef.current;
        if ((gesture)) {
      const runtimeGesture = toRemoteWindowTouchGestureState(gesture);
            if ((runtimeGesture.mode !== 'idle')) {
        const geometry = resolveSurfaceInputGeometry();
                if ((geometry)) {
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
    const handleWindowBlur = () => {
      const pageHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const hasHeldRemoteDrag =
        surfaceGestureRef.current?.mode === 'actionDrag'
        || Boolean(virtualMouseGestureRef.current?.draggingSelection);
      if (!pageHidden && !hasHeldRemoteDrag && surfacePointersRef.current.size > 0) {
        return;
      }
      settleGestureSequence();
    };
    window.addEventListener('blur', handleWindowBlur);
    return () => window.removeEventListener('blur', handleWindowBlur);
  }, [settleGestureSequence, surfaceGestureRef, surfacePointersRef, virtualMouseGestureRef]);

  const handleVideoSurfaceLostPointerCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
if ((!surfacePointersRef.current.has(event.pointerId))) return undefined;
const gesture = surfaceGestureRef.current;
if ((!gesture)) return undefined;
if (('pointerId' in gesture && gesture.pointerId !== event.pointerId)) return undefined;
settleGestureSequence();
return undefined;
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
if ((wheelPlan.action === 'ignore-disabled-or-adjusting')) return undefined;
if ((wheelPlan.action === 'handle-ctrl-wheel-pinch')) {
event.preventDefault();
event.stopPropagation();
const scaleRatio = event.deltaY < 0 ? 1.2 : event.deltaY > 0 ? 0.8 : 1;
if ((scaleRatio === 1)) return undefined;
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
if ((action === 'enter-immersive-fullscreen')) {
  setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
  commitFullscreenViewport();
    if ((state.phase === 'targetLocked' && state.mode === 'floating')) onEnterFullscreen?.();
  onEnterImmersiveFullscreen?.();
}
else if ((action === 'exit-immersive-fullscreen')) {
    setFullscreenViewport({ scale: 1, panX: 0, panY: 0 });
    commitFullscreenViewport();
    onExitImmersiveFullscreen?.();
  }
  else if ((action === 'pass-through-local-zoom')) {
      const nextScale = clampNumber(fullscreenViewportRef.current.scale * scaleRatio, REMOTE_WINDOW_FULLSCREEN_MIN_SCALE, REMOTE_WINDOW_FULLSCREEN_MAX_SCALE);
      setFullscreenViewport((current) => ({ ...current, scale: nextScale }));
      commitFullscreenViewport();
    }
return;
}
if ((wheelPlan.action === 'pan-split-scroll-surface')) {
setFullscreenViewport((current) => ({
  ...current,
  panY: current.panY - wheelPlan.splitPanDeltaY,
}));
event.preventDefault();
event.stopPropagation();
return;
}
publishRemoteWindowInputContext();
const scrollPayload = resolveScrollInputEvent(
      event.clientX,
      event.clientY,
      event.deltaX,
      event.deltaY,
    );
if ((!scrollPayload)) return undefined;
emitRemoteWindowActionInput(scrollPayload);
event.preventDefault();
event.stopPropagation();
return undefined;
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
if ((immersiveFullscreen && event.key === 'Escape')) {
if ((phase === 'down')) onExitImmersiveFullscreen?.();
event.preventDefault();
event.stopPropagation();
return;
}
if ((state.phase !== 'targetLocked' || !state.streamId || !remoteWindowInteractionEnabled)) return undefined;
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
return undefined;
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
