import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { REMOTE_WINDOW_FULLSCREEN_MAX_SCALE } from './remote-window-overlay-constants';
import {
  clampFullscreenViewport,
  initialFullscreenDisplayMode,
  initialFullscreenViewport,
  resolveAspectRect,
  resolveRemoteWindowDisplaySourceSize,
  type FullscreenDisplayMode,
  type FullscreenViewportState,
  type SurfaceSize,
} from './remote-window-overlay-helpers';
import type { RemoteWindowCompositeCanvasSlot } from './useRemoteWindowCompositeCanvas';
import {
  readRemoteWindowFullscreenDisplayMode,
  writeRemoteWindowFullscreenDisplayMode,
} from './remote-window-overlay-storage';

export interface RemoteWindowViewportDebugSnapshot {
  event: string;
  window: string;
  visualViewport: string;
  surface: string;
  overlay: string;
  updatedAt: number;
}

export interface UseRemoteWindowViewportOptions {
  state: RemoteWindowOverlayState;
  receiverFrameSize: SurfaceSize | null;
  focusedWindowSlotRef: RefObject<RemoteWindowCompositeCanvasSlot | null>;
  videoSurfaceRef: RefObject<HTMLDivElement | null>;
  floatingOverlayRef: RefObject<HTMLDivElement | null>;
  bottomInsetPx: number;
  bottomChromeInsetPx: number;
  quickBarDockRef?: RefObject<HTMLDivElement | null>;
  extraBottomDockHeightPx?: number;
  preImePaddingBottomPx?: number;
  pipActive?: boolean;
  onResetGestures: () => void;
}

// @table:decisions object=RemoteWindowOrientationProjection module=android-remote-window-viewport
const ORIENTATION_DISPLAY_POLICY = [
  { state: 'fullscreen', fact: 'portrait', op: 'restore_preference', mode: 'saved', edgeToEdge: false },
  { state: 'fullscreen', fact: 'landscape', op: 'adapt_source', mode: 'fill', edgeToEdge: true },
] as const;

export function useRemoteWindowViewport({
  state,
  receiverFrameSize,
  focusedWindowSlotRef,
  videoSurfaceRef,
  floatingOverlayRef,
  bottomInsetPx,
  bottomChromeInsetPx,
  quickBarDockRef,
  extraBottomDockHeightPx = 0,
  preImePaddingBottomPx = 0,
  pipActive = false,
  onResetGestures,
}: UseRemoteWindowViewportOptions) {
  const [surfaceSize, setSurfaceSize] = useState<SurfaceSize | null>(null);
  const [quickBarHeightPx, setQuickBarHeightPx] = useState(0);
  const [landscapeFullscreen, setLandscapeFullscreen] = useState(false);
  const lockedBaseSurfaceSizeRef = useRef<SurfaceSize | null>(null);
  const lockedPaddingBottomRef = useRef<number>(0);
  const pipActiveRef = useRef(pipActive);
  pipActiveRef.current = pipActive;
  const isPipWindowActive = () => (
    pipActiveRef.current
    || (typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive))
  );
  const imeLiftActive = Math.max(0, Math.round(bottomInsetPx)) > Math.max(0, Math.round(bottomChromeInsetPx));
  if (!imeLiftActive && !pipActive && surfaceSize) {
    lockedBaseSurfaceSizeRef.current = surfaceSize;
    lockedPaddingBottomRef.current = landscapeFullscreen ? 0 : Math.max(0, Math.round(preImePaddingBottomPx));
  }
  const baseSurfaceSize = imeLiftActive && lockedBaseSurfaceSizeRef.current
    ? lockedBaseSurfaceSizeRef.current
    : surfaceSize;
  const [fullscreenViewport, setFullscreenViewportState] = useState<FullscreenViewportState>(initialFullscreenViewport);
  const [fullscreenDisplayMode, setFullscreenDisplayModeState] = useState<FullscreenDisplayMode>(
    () => readRemoteWindowFullscreenDisplayMode(),
  );
  const [viewportDebugSnapshot, setViewportDebugSnapshot] = useState<RemoteWindowViewportDebugSnapshot | null>(null);
  const fullscreenViewportRef = useRef(fullscreenViewport);
  const fullscreenDisplayModeRef = useRef<FullscreenDisplayMode>(fullscreenDisplayMode);
  const portraitDisplayModeRef = useRef(fullscreenDisplayMode);
  const measuredOrientationRef = useRef<'portrait' | 'landscape'>('portrait');
  const lastAutoImePanRef = useRef<{ key: string; panY: number } | null>(null);
  const pendingViewportRef = useRef<FullscreenViewportState | null>(null);
  const pendingViewportFrameRef = useRef<number | null>(null);

  const readSurfaceSize = useCallback((): SurfaceSize | null => {
    const rect = videoSurfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return surfaceSize;
    }
    return { width: rect.width, height: rect.height };
  }, [surfaceSize, videoSurfaceRef]);

  const setFullscreenViewport = useCallback((
    next: FullscreenViewportState | ((current: FullscreenViewportState) => FullscreenViewportState),
  ) => {
    const measuredSurfaceSize = readSurfaceSize();
    if (measuredSurfaceSize) {
      setSurfaceSize((current) => (
        current
        && current.width === measuredSurfaceSize.width
        && current.height === measuredSurfaceSize.height
          ? current
          : measuredSurfaceSize
      ));
    }
    const raw = typeof next === 'function' ? next(fullscreenViewportRef.current) : next;
    const displaySourceSize = state.phase === 'targetLocked'
      ? resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current)
      : null;
    const displayMode = state.phase === 'targetLocked' && state.mode === 'fullscreen'
      ? fullscreenDisplayModeRef.current
      : initialFullscreenDisplayMode;
    const clamped = clampFullscreenViewport(
      raw,
      measuredSurfaceSize,
      displaySourceSize,
      displayMode,
      bottomInsetPx,
    );
    fullscreenViewportRef.current = clamped;
    pendingViewportRef.current = clamped;
    if (pendingViewportFrameRef.current === null) {
      pendingViewportFrameRef.current = window.requestAnimationFrame(() => {
        pendingViewportFrameRef.current = null;
        const pending = pendingViewportRef.current;
        pendingViewportRef.current = null;
        if (pending) {
          setFullscreenViewportState(pending);
        }
      });
    }
  }, [bottomInsetPx, focusedWindowSlotRef, readSurfaceSize, receiverFrameSize, state]);

  const commitFullscreenViewport = useCallback(() => {
    if (pendingViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingViewportFrameRef.current);
      pendingViewportFrameRef.current = null;
    }
    const pending = pendingViewportRef.current;
    pendingViewportRef.current = null;
    if (pending) {
      setFullscreenViewportState(pending);
    }
  }, []);

  const resetFullscreenViewport = useCallback(() => {
    if (pendingViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingViewportFrameRef.current);
      pendingViewportFrameRef.current = null;
    }
    pendingViewportRef.current = null;
    fullscreenViewportRef.current = initialFullscreenViewport;
    setFullscreenViewportState(initialFullscreenViewport);
    lastAutoImePanRef.current = null;
    onResetGestures();
  }, [onResetGestures]);

  const handleDoubleTapZoom = useCallback((clientX: number, clientY: number) => {
    if (!readSurfaceSize()) {
      return;
    }
    setFullscreenViewport((current) => {
      if (current.scale > 1.01) {
        return { scale: 1, panX: 0, panY: 0 };
      }
      const scale = Math.min(REMOTE_WINDOW_FULLSCREEN_MAX_SCALE, current.scale * 2);
      const ratio = scale / current.scale;
      return {
        scale,
        panX: clientX - (clientX - current.panX) * ratio,
        panY: clientY - (clientY - current.panY) * ratio,
      };
    });
    commitFullscreenViewport();
  }, [commitFullscreenViewport, readSurfaceSize, setFullscreenViewport]);

  const setFullscreenDisplayMode = useCallback((next: FullscreenDisplayMode) => {
    fullscreenDisplayModeRef.current = next;
    portraitDisplayModeRef.current = next;
    setFullscreenDisplayModeState(next);
    writeRemoteWindowFullscreenDisplayMode(next);
  }, []);

  const bottomInsetPxRef = useRef(bottomInsetPx);
  bottomInsetPxRef.current = bottomInsetPx;
  const imeLiftActiveRef = useRef(imeLiftActive);
  imeLiftActiveRef.current = imeLiftActive;
  const stateRef = useRef(state);
  stateRef.current = state;
  const receiverFrameSizeRef = useRef(receiverFrameSize);
  receiverFrameSizeRef.current = receiverFrameSize;
  const lockedPhase = state.phase;
  const lockedMode = state.phase === 'targetLocked' ? state.mode : null;
  const lockedTargetId = state.phase === 'targetLocked' ? state.target.streamTargetId : '';
  const receiverFrameW = receiverFrameSize?.width ?? 0;
  const receiverFrameH = receiverFrameSize?.height ?? 0;

  useLayoutEffect(() => {
    if (lockedPhase !== 'targetLocked') {
      setSurfaceSize(null);
      return;
    }
    const surface = videoSurfaceRef.current;
    if (!surface) {
      return;
    }
    const viewport = window.visualViewport;
    const update = (event = 'layout') => {
      const currentState = stateRef.current;
      if (currentState.phase !== 'targetLocked') return;
      const rect = surface.getBoundingClientRect();
      const formatRect = (value: { left: number; top: number; width: number; height: number } | null) => (
        value ? `${Math.round(value.left)},${Math.round(value.top)} ${Math.round(value.width)}x${Math.round(value.height)}` : '-'
      );
      setViewportDebugSnapshot({
        event,
        window: `${window.innerWidth}x${window.innerHeight}`,
        visualViewport: viewport
          ? `${Math.round(viewport.offsetLeft)},${Math.round(viewport.offsetTop)} ${Math.round(viewport.width)}x${Math.round(viewport.height)} scale=${viewport.scale}`
          : '-',
        surface: formatRect(rect),
        overlay: formatRect(floatingOverlayRef.current?.getBoundingClientRect() || null),
        updatedAt: Date.now(),
      });
      if (rect.width <= 0 || rect.height <= 0) {
        return;
      }
      if (isPipWindowActive()) {
        return;
      }
      const next = { width: rect.width, height: rect.height };
      setSurfaceSize((current) => (
        current && current.width === next.width && current.height === next.height ? current : next
      ));
      const imeActiveNow = imeLiftActiveRef.current;
      if (!imeActiveNow) {
        lockedBaseSurfaceSizeRef.current = next;
        // The window is the orientation fact; a short surface caused by docks
        // or the keyboard is not a device rotation. ResizeObserver still owns
        // the actual surface dimensions used by the shared aspect operator.
        const orientation = window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
        if (currentState.mode === 'fullscreen' && measuredOrientationRef.current !== orientation) {
          measuredOrientationRef.current = orientation;
          const policy = ORIENTATION_DISPLAY_POLICY.find((row) => row.fact === orientation)!;
          const mode = policy.mode === 'saved' ? portraitDisplayModeRef.current : policy.mode;
          setLandscapeFullscreen(policy.edgeToEdge);
          fullscreenDisplayModeRef.current = mode;
          setFullscreenDisplayModeState(mode);
          if (pendingViewportFrameRef.current !== null) {
            window.cancelAnimationFrame(pendingViewportFrameRef.current);
            pendingViewportFrameRef.current = null;
          }
          pendingViewportRef.current = null;
          // Rotation changes the base fit rectangle. Keep the user's zoom;
          // the shared clamp below adjusts only the pan to the new bounds.
          lastAutoImePanRef.current = null;
        }
      }
      const effectiveBaseSurface = imeActiveNow && lockedBaseSurfaceSizeRef.current
        ? lockedBaseSurfaceSizeRef.current
        : next;
      const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
        currentState.target,
        receiverFrameSizeRef.current,
        focusedWindowSlotRef.current,
      );
      const displayMode = currentState.mode === 'fullscreen' ? fullscreenDisplayModeRef.current : initialFullscreenDisplayMode;
      const clamped = clampFullscreenViewport(
        fullscreenViewportRef.current,
        effectiveBaseSurface,
        displaySourceSize,
        displayMode,
        bottomInsetPxRef.current,
      );
      fullscreenViewportRef.current = clamped;
      setFullscreenViewportState((prev) => (
        prev.scale === clamped.scale && prev.panX === clamped.panX && prev.panY === clamped.panY
          ? prev
          : clamped
      ));
    };
    update('layout');
    let repaintFrame = 0;
    const scheduleStableUpdate = (event: string) => {
      window.cancelAnimationFrame(repaintFrame);
      repaintFrame = window.requestAnimationFrame(() => {
        update(event);
        repaintFrame = window.requestAnimationFrame(() => update(`${event}:settled`));
      });
    };
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(() => scheduleStableUpdate('resize-observer'));
    observer?.observe(surface);
    const handleResize = () => scheduleStableUpdate('resize');
    const handleOrientationChange = () => scheduleStableUpdate('orientationchange');
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleOrientationChange);
    viewport?.addEventListener('resize', handleResize);
    viewport?.addEventListener('scroll', handleResize);
    // After exiting PiP, Android's PiP-to-fullscreen expansion animation settles over ~250-450ms;
    // re-measure across the settle window so the restored surface never stays stuck at an intermediate width.
    const settleTimers = !pipActive
      ? [120, 280, 480].map((delay) => window.setTimeout(() => scheduleStableUpdate(`pip-settle-${delay}`), delay))
      : [];
    return () => {
      window.cancelAnimationFrame(repaintFrame);
      settleTimers.forEach((id) => window.clearTimeout(id));
      observer?.disconnect();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleOrientationChange);
      viewport?.removeEventListener('resize', handleResize);
      viewport?.removeEventListener('scroll', handleResize);
    };
  }, [floatingOverlayRef, focusedWindowSlotRef, fullscreenDisplayMode, lockedMode, lockedPhase, lockedTargetId, pipActive, receiverFrameH, receiverFrameW, videoSurfaceRef]);

  useEffect(() => () => {
    if (pendingViewportFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingViewportFrameRef.current);
    }
    pendingViewportFrameRef.current = null;
    pendingViewportRef.current = null;
  }, []);

  const lockedStreamKey = state.phase === 'targetLocked'
    ? `${state.target.streamTargetId}:${state.streamId ?? ''}`
    : '';
  useEffect(() => {
    lastAutoImePanRef.current = null;
    if (!lockedStreamKey) return;
    const reset = { scale: 1, panX: 0, panY: 0 };
    fullscreenViewportRef.current = reset;
    setFullscreenViewportState(reset);
    const rect = videoSurfaceRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      setSurfaceSize((current) => (
        current && current.width === rect.width && current.height === rect.height
          ? current
          : { width: rect.width, height: rect.height }
      ));
    }
  }, [lockedStreamKey, videoSurfaceRef]);

  const lockedStreamStatus = state.phase === 'targetLocked' ? state.streamStatus : null;
  useEffect(() => {
    if (state.phase !== 'targetLocked') return;
    const rect = videoSurfaceRef.current?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) {
      setSurfaceSize((current) => (
        current && current.width === rect.width && current.height === rect.height
          ? current
          : { width: rect.width, height: rect.height }
      ));
    }
  }, [fullscreenDisplayMode, lockedStreamStatus, receiverFrameSize, state.phase, videoSurfaceRef]);

  useLayoutEffect(() => {
    const dock = quickBarDockRef?.current;
    if (state.phase !== 'targetLocked' || state.mode !== 'fullscreen' || !dock) {
      setQuickBarHeightPx(0);
      return;
    }
    const measure = () => {
      const next = Math.max(0, Math.round(dock.getBoundingClientRect().height));
      setQuickBarHeightPx((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(dock);
      return () => observer.disconnect();
    }
    return undefined;
  }, [quickBarDockRef, state.phase, state.phase === 'targetLocked' ? state.mode : null]);

  useEffect(() => {
    const effectiveSurfaceSize = baseSurfaceSize ?? surfaceSize;
    if (state.phase !== 'targetLocked' || state.mode !== 'fullscreen' || !effectiveSurfaceSize) {
      lastAutoImePanRef.current = null;
      return;
    }
    const safeBottomInsetPx = Math.max(0, Math.round(bottomInsetPx));
    const safeChromeInsetPx = Math.max(0, Math.min(safeBottomInsetPx, Math.round(bottomChromeInsetPx)));
    const keyboardLiftPx = safeBottomInsetPx > safeChromeInsetPx
      ? Math.max(0, safeBottomInsetPx - safeChromeInsetPx)
      : 0;
    // When IME is closed, fullscreenOverlay physical paddingBottom already
    // reserves exact space for the quickbar/input docks; applying quickBarHeightPx
    // here as a second panY lift causes a ~90px empty gap above the quickbar.
    const safeQuickBarHeightPx = keyboardLiftPx > 0 && !landscapeFullscreen
      ? Math.max(0, Math.round(quickBarHeightPx), Math.round(extraBottomDockHeightPx))
      : 0;
    const totalLiftPx = keyboardLiftPx + safeQuickBarHeightPx;
    if (totalLiftPx <= 0) {
      const prevAutoPan = lastAutoImePanRef.current;
      lastAutoImePanRef.current = null;
      const shouldResetPanY = (prevAutoPan && Math.abs(fullscreenViewportRef.current.panY - prevAutoPan.panY) <= 1)
        || fullscreenViewportRef.current.scale <= 1.01;
      const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
        state.target,
        receiverFrameSize,
        focusedWindowSlotRef.current,
      );
      const restored = clampFullscreenViewport(
        shouldResetPanY
          ? { ...fullscreenViewportRef.current, panX: fullscreenViewportRef.current.scale <= 1.01 ? 0 : fullscreenViewportRef.current.panX, panY: 0 }
          : fullscreenViewportRef.current,
        effectiveSurfaceSize,
        displaySourceSize,
        fullscreenDisplayMode,
        0,
      );
      if (
        restored.panX !== fullscreenViewportRef.current.panX
        || restored.panY !== fullscreenViewportRef.current.panY
        || restored.scale !== fullscreenViewportRef.current.scale
      ) {
        fullscreenViewportRef.current = restored;
        setFullscreenViewportState(restored);
      }
      return;
    }
    const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
      state.target,
      receiverFrameSize,
      focusedWindowSlotRef.current,
    );
    const autoKey = [
      state.target.streamTargetId,
      fullscreenDisplayMode,
      displaySourceSize.width,
      displaySourceSize.height,
      effectiveSurfaceSize.width,
      effectiveSurfaceSize.height,
      safeBottomInsetPx,
      safeChromeInsetPx,
      safeQuickBarHeightPx,
    ].join('|');
    const baseRect = resolveAspectRect(effectiveSurfaceSize, displaySourceSize, fullscreenDisplayMode);
    // `effectiveSurfaceSize.height` was measured before the IME opened while
    // `lockedPaddingBottomRef.current` was applied as `paddingBottom` on
    // `fullscreenOverlay`. Add it back before subtracting `totalLiftPx` so the
    // quickbar/dock height is not subtracted twice when the IME opens.
    const unpaddedSurfaceHeight = effectiveSurfaceSize.height + lockedPaddingBottomRef.current;
    const visibleBottomPx = unpaddedSurfaceHeight - totalLiftPx;
    const overlapPx = Math.max(0, Math.round(baseRect.top + baseRect.height - visibleBottomPx));
    const effectiveLiftAllowancePx = Math.max(0, totalLiftPx - lockedPaddingBottomRef.current);
    const requestedPanY = overlapPx > 0 ? -Math.min(overlapPx, effectiveLiftAllowancePx) : 0;
    const current = fullscreenViewportRef.current;
    const lastAutoPan = lastAutoImePanRef.current;
    const manualPanActive = lastAutoPan
      ? Math.abs(current.panY - lastAutoPan.panY) > 1
      : Math.abs(current.panY) > 1;
    if (manualPanActive) {
      return;
    }
    const clamped = clampFullscreenViewport(
      { ...current, panY: requestedPanY },
      effectiveSurfaceSize,
      displaySourceSize,
      fullscreenDisplayMode,
      effectiveLiftAllowancePx,
    );
    lastAutoImePanRef.current = { key: autoKey, panY: clamped.panY };
    fullscreenViewportRef.current = clamped;
    setFullscreenViewportState(clamped);
  }, [baseSurfaceSize, bottomChromeInsetPx, bottomInsetPx, extraBottomDockHeightPx, focusedWindowSlotRef, fullscreenDisplayMode, landscapeFullscreen, quickBarHeightPx, receiverFrameSize, state, surfaceSize]);

  return {
    commitFullscreenViewport,
    fullscreenDisplayMode,
    fullscreenDisplayModeRef,
    fullscreenViewport,
    fullscreenViewportRef,
    handleDoubleTapZoom,
    resetFullscreenViewport,
    setFullscreenDisplayMode,
    setFullscreenViewport,
    baseSurfaceSize,
    landscapeFullscreen,
    surfaceSize,
    viewportDebugSnapshot,
  };
}
