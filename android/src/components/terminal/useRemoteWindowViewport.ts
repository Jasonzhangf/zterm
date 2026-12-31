import { ORIENTATION_DISPLAY_POLICY, REMAINING_KEYBOARD_OVERLAY_MODE_TABLE, VIEWPORT_AUTO_PAN_RESET_TABLE } from './useRemoteWindowViewport.tables.generated';
// @policy-pep
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { isAndroidRemoteTarget, resolveGameModeCapturePolicy } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { REMOTE_WINDOW_FULLSCREEN_MAX_SCALE } from './remote-window-overlay-constants';
import {
  clampFullscreenViewport,
  initialFullscreenDisplayMode,
  initialFullscreenViewport,
  resolveAspectRect,
  resolveFullscreenManualUpwardLiftAllowancePx,
  resolveRemoteWindowDisplaySourceSize,
  resolveSplitProjectionSurface,
  type FullscreenDisplayMode,
  type FullscreenViewportState,
  type RemoteWindowVerticalAlign,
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
  keyboardOcclusionPx?: number;
  lastTappedNormalizedYRef?: MutableRefObject<number | null>;
  quickBarDockRef?: RefObject<HTMLDivElement | null>;
  extraBottomDockHeightPx?: number;
  persistentBottomDockReservePx?: number;
  persistentBottomDockReservePxRef?: RefObject<number>;
  pipActive?: boolean;
  workspaceSplit?: boolean;
  workspaceQuad?: boolean;
  workspacePaneZoomed?: boolean;
  gameMode?: boolean;
  onResetGestures: () => void;
}



export type RemainingKeyboardOverlayMode = 'zero' | 'clamped-partial-lift' | 'raw-difference';

export interface RemainingKeyboardOverlayModeRow {
  readonly hasOcclusion: boolean;
  readonly osShrunkViewport: boolean | undefined;
  readonly hasRemainingLift: boolean | undefined;
  readonly mode: RemainingKeyboardOverlayMode;
}

export interface RemainingKeyboardOverlayInput {
  readonly effectiveKeyboardOcclusionPx: number;
  readonly keyboardLiftPx: number;
  readonly shrunkByOsPx: number;
}

export function resolveRemainingKeyboardOverlayPx(
  input: RemainingKeyboardOverlayInput,
  table: readonly RemainingKeyboardOverlayModeRow[] = REMAINING_KEYBOARD_OVERLAY_MODE_TABLE,
): number {
  const rawDiff = Math.max(0, input.effectiveKeyboardOcclusionPx - input.shrunkByOsPx);
  const mode = decideWorkspaceExact(table, {
    hasOcclusion: input.effectiveKeyboardOcclusionPx > 0,
    osShrunkViewport: input.shrunkByOsPx >= 24,
    hasRemainingLift: input.keyboardLiftPx > 0,
  }).mode;
  const evaluators: Record<RemainingKeyboardOverlayMode, () => number> = {
    zero: () => 0,
    'clamped-partial-lift': () => Math.min(rawDiff, input.keyboardLiftPx),
    'raw-difference': () => rawDiff,
  };
  return evaluators[mode]();
}

export { REMAINING_KEYBOARD_OVERLAY_MODE_TABLE };

function resolveTapAnchoredLiftPanY(
  clampedTapNormY: number | null,
  baseRect: { top: number; height: number },
  visibleBottomPx: number,
  overlapPx: number,
  effectiveLiftAllowancePx: number,
): number {
  const tapY = baseRect.top + (clampedTapNormY ?? 1) * baseRect.height;
  const targetMaxY = Math.max(36, visibleBottomPx - 44);
  const maxWindowLift = Math.max(0, Math.min(overlapPx, effectiveLiftAllowancePx));
  const rawTapLift = tapY > targetMaxY ? Math.round(tapY - targetMaxY) : 0;
  const neededLift = tapY > targetMaxY ? Math.min(rawTapLift, maxWindowLift) : 0;
  const topSafeCap = Math.max(0, Math.round(tapY - 24));
  const safeLift = Math.min(neededLift, topSafeCap);
  return clampedTapNormY === null
    ? (maxWindowLift > 0 ? -maxWindowLift : 0)
    : (safeLift > 0 ? -safeLift : 0);
}

const PRE_IME_SURFACE_LOOKBACK_MS = 2000;

function selectTallestPreImeSurface(
  history: Array<{ width: number; height: number; atMs: number }>,
  now: number,
  refWidth: number,
): SurfaceSize | null {
  const tallest = history
    .filter((entry) => now - entry.atMs <= PRE_IME_SURFACE_LOOKBACK_MS && (refWidth <= 0 || Math.abs(entry.width - refWidth) <= 4))
    .reduce<{ width: number; height: number; atMs: number } | null>(
      (best, entry) => (!best || entry.height > best.height ? entry : best),
      null,
    );
  return tallest ? { width: tallest.width, height: tallest.height } : null;
}

function decideViewportAutoPanReset(input: {
  hasPrevAutoPan: boolean;
  matchesPrevAutoPan: boolean;
}) {
  return decideWorkspaceExact(VIEWPORT_AUTO_PAN_RESET_TABLE, input).action;
}

function resolveOrientationProjectionPolicy(workspaceQuad: boolean) {
  const orientation = typeof window !== 'undefined' && window.innerWidth > window.innerHeight
    ? 'landscape'
    : 'portrait';
  const projection = workspaceQuad ? (`quad-${orientation}` as const) : orientation;
  return {
    projection,
    policy: decideWorkspaceExact(ORIENTATION_DISPLAY_POLICY, { fact: projection }),
  };
}

export function useRemoteWindowViewport({
  state,
  receiverFrameSize,
  focusedWindowSlotRef,
  videoSurfaceRef,
  floatingOverlayRef,
  bottomInsetPx,
  bottomChromeInsetPx,
  keyboardOcclusionPx = 0,
  lastTappedNormalizedYRef,
  quickBarDockRef,
  extraBottomDockHeightPx = 0,
  persistentBottomDockReservePx = 0,
  persistentBottomDockReservePxRef,
  pipActive = false,
  workspaceSplit = false,
  workspaceQuad = false,
  workspacePaneZoomed = false,
  gameMode = false,
  onResetGestures,
}: UseRemoteWindowViewportOptions) {
  const lockFullscreenViewport = resolveGameModeCapturePolicy(gameMode).lockFullscreenViewport;
  const lockFullscreenViewportRef = useRef(lockFullscreenViewport);
  lockFullscreenViewportRef.current = lockFullscreenViewport;
  const effectiveWorkspaceQuad = workspaceQuad && !workspacePaneZoomed;
  const [surfaceSize, setSurfaceSize] = useState<SurfaceSize | null>(null);
  const [quickBarHeightPx, setQuickBarHeightPx] = useState(0);
  const [landscapeFullscreen, setLandscapeFullscreen] = useState(false);
  const [verticalAlign, setVerticalAlign] = useState<RemoteWindowVerticalAlign>(
    () => resolveOrientationProjectionPolicy(effectiveWorkspaceQuad).policy.verticalAlign,
  );
  const verticalAlignRef = useRef<RemoteWindowVerticalAlign>(verticalAlign);
  verticalAlignRef.current = verticalAlign;
  const lockedBaseSurfaceSizeRef = useRef<SurfaceSize | null>(null);
  const preImeSurfaceHistoryRef = useRef<Array<{ width: number; height: number; atMs: number }>>([]);
  const prevImeLiftActiveRef = useRef(false);
  const pipActiveRef = useRef(pipActive);
  pipActiveRef.current = pipActive;
  const isPipWindowActive = () => (
    pipActiveRef.current
    || (typeof window !== 'undefined' && Boolean((window as unknown as { __ztermPipActive?: boolean }).__ztermPipActive))
  );
  const safeKeyboardOcclusionPx = Math.max(0, Math.round(keyboardOcclusionPx));
  const imeLiftActive = safeKeyboardOcclusionPx > 0
    || Math.max(0, Math.round(bottomInsetPx)) > Math.max(0, Math.round(bottomChromeInsetPx));
  const recordPreImeSurface = (size: SurfaceSize) => {
    const now = Date.now();
    const prevLocked = lockedBaseSurfaceSizeRef.current;
    const pruned = preImeSurfaceHistoryRef.current.filter((entry) => now - entry.atMs <= PRE_IME_SURFACE_LOOKBACK_MS);
    const shouldCarryPrevLocked = Boolean(
      prevLocked
      && Math.abs(prevLocked.width - size.width) <= 4
      && prevLocked.height > size.height + 24,
    );
    shouldCarryPrevLocked && prevLocked && pruned.push({ width: prevLocked.width, height: prevLocked.height, atMs: now });
    pruned.push({ width: size.width, height: size.height, atMs: now });
    preImeSurfaceHistoryRef.current = pruned.slice(-16);
  };
  const restoredPreImeSurface = imeLiftActive && !prevImeLiftActiveRef.current
    ? selectTallestPreImeSurface(
        preImeSurfaceHistoryRef.current,
        Date.now(),
        surfaceSize?.width ?? lockedBaseSurfaceSizeRef.current?.width ?? 0,
      )
    : null;
  lockedBaseSurfaceSizeRef.current = restoredPreImeSurface ?? lockedBaseSurfaceSizeRef.current;
  prevImeLiftActiveRef.current = imeLiftActive;
  if ((!imeLiftActive && !pipActive && surfaceSize)) {
    recordPreImeSurface(surfaceSize);
    lockedBaseSurfaceSizeRef.current = surfaceSize;
  }
  const osAlreadyShrankWithoutLift = safeKeyboardOcclusionPx > 0
    && Math.max(0, Math.round(bottomInsetPx) - Math.round(bottomChromeInsetPx)) < Math.round(safeKeyboardOcclusionPx * 0.5);
  if (imeLiftActive && !lockedBaseSurfaceSizeRef.current && surfaceSize && osAlreadyShrankWithoutLift) {
    lockedBaseSurfaceSizeRef.current = {
      width: surfaceSize.width,
      height: surfaceSize.height + safeKeyboardOcclusionPx,
    };
  }
  const baseSurfaceSize = imeLiftActive && lockedBaseSurfaceSizeRef.current
    ? lockedBaseSurfaceSizeRef.current
    : surfaceSize;
  // Only free splits extend the surface for vertical scrolling. Quad panes
  // and Android touch-screen targets always use 'fit' auto-fit bounds so
  // portrait phones are never cropped or swallowed by local scroll-panning.
  const isAndroidTarget = state.phase === 'targetLocked' && isAndroidRemoteTarget(state.target);
  const isAndroidTargetRef = useRef(isAndroidTarget);
  isAndroidTargetRef.current = isAndroidTarget;
  const widthFit = !isAndroidTarget && workspaceSplit && !workspaceQuad && !workspacePaneZoomed && !pipActive && state.phase === 'targetLocked' && state.mode === 'fullscreen';
  const splitSource = widthFit
    ? resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current)
    : null;
  const sourceWidth = splitSource?.width;
  const sourceHeight = splitSource?.height;
  const projectionSurface = useMemo(() => resolveSplitProjectionSurface(baseSurfaceSize,
    sourceWidth && sourceHeight ? { width: sourceWidth, height: sourceHeight } : null),
  [baseSurfaceSize, sourceWidth, sourceHeight]);
  const [fullscreenViewport, setFullscreenViewportState] = useState<FullscreenViewportState>(initialFullscreenViewport);
  const [fullscreenDisplayMode, setFullscreenDisplayModeState] = useState<FullscreenDisplayMode>(
    () => readRemoteWindowFullscreenDisplayMode(),
  );
  const [viewportDebugSnapshot, setViewportDebugSnapshot] = useState<RemoteWindowViewportDebugSnapshot | null>(null);
  const fullscreenViewportRef = useRef(fullscreenViewport);
  const fullscreenDisplayModeRef = useRef<FullscreenDisplayMode>(fullscreenDisplayMode);
  const portraitDisplayModeRef = useRef(fullscreenDisplayMode);
  const measuredOrientationRef = useRef('portrait');
  const lastAutoImePanRef = useRef<{ key: string; panY: number } | null>(null);
  const pendingViewportRef = useRef<FullscreenViewportState | null>(null);
  const pendingViewportFrameRef = useRef<number | null>(null);

  const readSurfaceSize = useCallback((): SurfaceSize | null => {
const rect = videoSurfaceRef.current?.getBoundingClientRect();
return (!rect || rect.width <= 0 || rect.height <= 0) ? (surfaceSize) : ({ width: rect.width, height: rect.height });
}, [surfaceSize, videoSurfaceRef]);

  const setFullscreenViewport = useCallback((
    next: FullscreenViewportState | ((current: FullscreenViewportState) => FullscreenViewportState),
  ) => {
    const measuredSurfaceSize = readSurfaceSize();
        if ((measuredSurfaceSize)) setSurfaceSize((current) => (
      current
      && current.width === measuredSurfaceSize.width
      && current.height === measuredSurfaceSize.height
        ? current
        : measuredSurfaceSize
    ));
    const raw = typeof next === 'function' ? next(fullscreenViewportRef.current) : next;
    const displaySourceSize = state.phase === 'targetLocked'
      ? resolveRemoteWindowDisplaySourceSize(state.target, receiverFrameSize, focusedWindowSlotRef.current)
      : null;
    const displayMode: FullscreenDisplayMode = isAndroidTargetRef.current
      ? 'fit'
      : (state.phase === 'targetLocked' && state.mode === 'fullscreen'
        ? fullscreenDisplayModeRef.current
        : initialFullscreenDisplayMode);
    const clamped = lockFullscreenViewportRef.current
      ? initialFullscreenViewport
      : (() => {
          const effectiveSurface = widthFit
            ? resolveSplitProjectionSurface(measuredSurfaceSize, displaySourceSize)
            : measuredSurfaceSize;
          const upwardLiftAllowancePx = resolveFullscreenManualUpwardLiftAllowancePx(effectiveSurface, {
            widthFit,
            lockFullscreenViewport: lockFullscreenViewportRef.current,
          });
          const effectiveKeyboardPanAllowancePx = Math.max(
            0,
            Math.round(bottomInsetPx),
            Math.round(extraBottomDockHeightPx),
          );
          return clampFullscreenViewport(
            raw,
            effectiveSurface,
            displaySourceSize,
            displayMode,
            effectiveKeyboardPanAllowancePx > 0
              ? effectiveKeyboardPanAllowancePx
              : (widthFit ? 0 : bottomInsetPx),
            verticalAlignRef.current,
            upwardLiftAllowancePx,
          );
        })();
    fullscreenViewportRef.current = clamped;
    pendingViewportRef.current = clamped;
        if ((pendingViewportFrameRef.current === null)) pendingViewportFrameRef.current = window.requestAnimationFrame(() => {
      pendingViewportFrameRef.current = null;
      const pending = pendingViewportRef.current;
      pendingViewportRef.current = null;
            if ((pending)) setFullscreenViewportState(pending);
    });
  }, [bottomInsetPx, extraBottomDockHeightPx, focusedWindowSlotRef, readSurfaceSize, receiverFrameSize, state, widthFit]);

  const commitFullscreenViewport = useCallback(() => {
        if ((pendingViewportFrameRef.current !== null)) {
    window.cancelAnimationFrame(pendingViewportFrameRef.current);
    pendingViewportFrameRef.current = null;
    }
    const pending = pendingViewportRef.current;
    pendingViewportRef.current = null;
        if ((pending)) setFullscreenViewportState(pending);
  }, []);

  const resetFullscreenViewport = useCallback(() => {
        if ((pendingViewportFrameRef.current !== null)) {
    window.cancelAnimationFrame(pendingViewportFrameRef.current);
    pendingViewportFrameRef.current = null;
    }
    pendingViewportRef.current = null;
    fullscreenViewportRef.current = initialFullscreenViewport;
    setFullscreenViewportState(initialFullscreenViewport);
    lastAutoImePanRef.current = null;
    onResetGestures();
  }, [onResetGestures]);

  useEffect(() => (!lockFullscreenViewport) ? undefined : (() => {
resetFullscreenViewport();
})(), [lockFullscreenViewport, resetFullscreenViewport]);

  const liftFullscreenViewportBy = useCallback((deltaPanY: number) => (!Number.isFinite(deltaPanY) || deltaPanY === 0) ? undefined : (() => {
lastAutoImePanRef.current = null;
setFullscreenViewport((current) => ({
      ...current,
      panY: current.panY + deltaPanY,
    }));
})(), [setFullscreenViewport]);

  const toggleFullscreenManualLift = useCallback(() => {
lastAutoImePanRef.current = null;
const measuredSurface = readSurfaceSize();
const allowance = resolveFullscreenManualUpwardLiftAllowancePx(measuredSurface, {
      widthFit,
      lockFullscreenViewport: lockFullscreenViewportRef.current,
    });
if ((allowance <= 0)) return undefined;
setFullscreenViewport((current) => (
      current.panY < -10
        ? {
            ...current,
            panX: current.scale <= 1.01 ? 0 : current.panX,
            panY: 0,
          }
        : {
            ...current,
            panY: -Math.min(allowance, 220),
          }
    ));
commitFullscreenViewport();
}, [commitFullscreenViewport, readSurfaceSize, setFullscreenViewport, widthFit]);

  const handleDoubleTapZoom = useCallback((clientX: number, clientY: number) => (!readSurfaceSize()) ? undefined : (lockFullscreenViewportRef.current) ? (() => {
      resetFullscreenViewport();
      return;
    })() : (() => {
setFullscreenViewport((current) => (current.scale > 1.01) ? ({ scale: 1, panX: 0, panY: 0 }) : (() => {
const scale = Math.min(REMOTE_WINDOW_FULLSCREEN_MAX_SCALE, current.scale * 2);
const ratio = scale / current.scale;
return {
        scale,
        panX: clientX - (clientX - current.panX) * ratio,
        panY: clientY - (clientY - current.panY) * ratio,
      };
})());
commitFullscreenViewport();
})(), [commitFullscreenViewport, readSurfaceSize, resetFullscreenViewport, setFullscreenViewport]);

  const setFullscreenDisplayMode = useCallback((next: FullscreenDisplayMode) => {
    fullscreenDisplayModeRef.current = next;
    portraitDisplayModeRef.current = next;
    setFullscreenDisplayModeState(next);
    writeRemoteWindowFullscreenDisplayMode(next);
  }, []);

  const bottomInsetPxRef = useRef(bottomInsetPx);
  bottomInsetPxRef.current = bottomInsetPx;
  const keyboardOcclusionPxRef = useRef(safeKeyboardOcclusionPx);
  keyboardOcclusionPxRef.current = safeKeyboardOcclusionPx;
  const extraBottomDockHeightPxRef = useRef(Math.max(0, Math.round(extraBottomDockHeightPx)));
  extraBottomDockHeightPxRef.current = Math.max(0, Math.round(extraBottomDockHeightPx));
  const stateRef = useRef(state);
  stateRef.current = state;
  const receiverFrameSizeRef = useRef(receiverFrameSize);
  receiverFrameSizeRef.current = receiverFrameSize;
  const lockedPhase = state.phase;
  const lockedMode = state.phase === 'targetLocked' ? state.mode : null;
  const lockedTargetId = state.phase === 'targetLocked' ? state.target.streamTargetId : '';
  const receiverFrameW = receiverFrameSize?.width ?? 0;
  const receiverFrameH = receiverFrameSize?.height ?? 0;
  const lockedStreamKey = state.phase === 'targetLocked'
    ? `${state.target.streamTargetId}:${state.streamId ?? ''}`
    : '';
  const beforeSplit = useRef<{ key: string; viewport: FullscreenViewportState } | null>(null);

  useLayoutEffect(() => {
if ((beforeSplit.current?.key !== lockedStreamKey)) { beforeSplit.current = null; }
if ((!lockedStreamKey || workspaceSplit === Boolean(beforeSplit.current))) return undefined;
{
  commitFullscreenViewport();
  const restored = beforeSplit.current?.viewport ?? initialFullscreenViewport;
  beforeSplit.current = workspaceSplit ? { key: lockedStreamKey, viewport: fullscreenViewportRef.current } : null;
  fullscreenViewportRef.current = restored;
  setFullscreenViewportState(restored);
  lastAutoImePanRef.current = null;
}
}, [commitFullscreenViewport, lockedStreamKey, workspaceSplit]);

  useLayoutEffect(() => (lockedPhase !== 'targetLocked') ? (() => {
      setSurfaceSize(null);
      return;
    })() : (() => {
const surface = videoSurfaceRef.current;
if ((!surface)) return undefined;
{
  const viewport = window.visualViewport;
  const update = (event = 'layout') => {
  const currentState = stateRef.current;
    if ((currentState.phase !== 'targetLocked')) return undefined;
  {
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
        if ((rect.width <= 0 || rect.height <= 0)) return undefined;
    if ((isPipWindowActive())) return undefined;
    {
      const next = { width: rect.width, height: rect.height };
      setSurfaceSize((current) => (
              current && current.width === next.width && current.height === next.height ? current : next
            ));
            if ((!imeLiftActive)) {
      recordPreImeSurface(next);
      lockedBaseSurfaceSizeRef.current = next;
      // The window is the orientation fact; a short surface caused by docks
      // or the keyboard is not a device rotation. ResizeObserver still owns
      // the actual surface dimensions used by the shared aspect operator.
      const { projection, policy } = resolveOrientationProjectionPolicy(effectiveWorkspaceQuad);
            if ((currentState.mode === 'fullscreen' && measuredOrientationRef.current !== projection)) {
      measuredOrientationRef.current = projection;
      const mode: FullscreenDisplayMode = isAndroidTargetRef.current
        ? 'fit'
        : (policy.mode === 'saved' ? portraitDisplayModeRef.current : policy.mode);
      setLandscapeFullscreen(policy.edgeToEdge);
      verticalAlignRef.current = policy.verticalAlign;
      setVerticalAlign(policy.verticalAlign);
      fullscreenDisplayModeRef.current = mode;
      setFullscreenDisplayModeState(mode);
            if ((pendingViewportFrameRef.current !== null)) {
      window.cancelAnimationFrame(pendingViewportFrameRef.current);
      pendingViewportFrameRef.current = null;
      }
      pendingViewportRef.current = null;
      // Rotation changes the base fit rectangle. Keep the user's zoom;
      // the shared clamp below adjusts only the pan to the new bounds.
      lastAutoImePanRef.current = null;
      }
      }
      const effectiveBaseSurface = imeLiftActive && lockedBaseSurfaceSizeRef.current
              ? lockedBaseSurfaceSizeRef.current
              : next;
      const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
              currentState.target,
              receiverFrameSizeRef.current,
              focusedWindowSlotRef.current,
            );
      const displayMode: FullscreenDisplayMode = isAndroidTargetRef.current
        ? 'fit'
        : (currentState.mode === 'fullscreen' ? fullscreenDisplayModeRef.current : initialFullscreenDisplayMode);
      const resolvedSurface = widthFit
              ? resolveSplitProjectionSurface(effectiveBaseSurface, displaySourceSize)
              : effectiveBaseSurface;
      const effectiveUpdateKeyboardAllowance = Math.max(
              0,
              Math.round(bottomInsetPxRef.current),
              Math.round(keyboardOcclusionPxRef.current) + Math.round(extraBottomDockHeightPxRef.current),
            );
      const clamped = clampFullscreenViewport(
              fullscreenViewportRef.current,
              resolvedSurface,
              displaySourceSize,
              displayMode,
              effectiveUpdateKeyboardAllowance > 0
                ? effectiveUpdateKeyboardAllowance
                : (widthFit ? 0 : bottomInsetPxRef.current),
              verticalAlignRef.current,
              resolveFullscreenManualUpwardLiftAllowancePx(resolvedSurface, {
                widthFit,
                lockFullscreenViewport: lockFullscreenViewportRef.current,
              }),
            );
      const prevAutoPan = lastAutoImePanRef.current;
      const wasAtAutoPan = Boolean(
              prevAutoPan && Math.abs(fullscreenViewportRef.current.panY - prevAutoPan.panY) <= 1,
            );
      wasAtAutoPan && prevAutoPan && (lastAutoImePanRef.current = { ...prevAutoPan, panY: clamped.panY });
      fullscreenViewportRef.current = clamped;
      setFullscreenViewportState((prev) => (
              prev.scale === clamped.scale && prev.panX === clamped.panX && prev.panY === clamped.panY
                ? prev
                : clamped
            ));
    }
  }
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
  const handleVisibilityChange = () => {
        if ((!document.hidden)) { scheduleStableUpdate('visibilitychange'); }
      };
  window.addEventListener('resize', handleResize);
  window.addEventListener('orientationchange', handleOrientationChange);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  viewport?.addEventListener('resize', handleResize);
  viewport?.addEventListener('scroll', handleResize);
  const settleTimers = !pipActive
        ? [120, 280, 480].map((delay) => window.setTimeout(() => scheduleStableUpdate(`pip-settle-${delay}`), delay))
        : [];
  return () => {
        window.cancelAnimationFrame(repaintFrame);
        settleTimers.forEach((id) => window.clearTimeout(id));
        observer?.disconnect();
        window.removeEventListener('resize', handleResize);
        window.removeEventListener('orientationchange', handleOrientationChange);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        viewport?.removeEventListener('resize', handleResize);
        viewport?.removeEventListener('scroll', handleResize);
      };
}
})(), [effectiveWorkspaceQuad, floatingOverlayRef, focusedWindowSlotRef, fullscreenDisplayMode, imeLiftActive, lockedMode, lockedPhase, lockedTargetId, pipActive, receiverFrameH, receiverFrameW, videoSurfaceRef, widthFit, workspacePaneZoomed, sourceWidth, sourceHeight]);

  useEffect(() => () => {
        if ((pendingViewportFrameRef.current !== null)) window.cancelAnimationFrame(pendingViewportFrameRef.current);
    pendingViewportFrameRef.current = null;
    pendingViewportRef.current = null;
  }, []);

  useEffect(() => {
lastAutoImePanRef.current = null;
if ((!lockedStreamKey)) return undefined;
{
  const reset = { scale: 1, panX: 0, panY: 0 };
  fullscreenViewportRef.current = reset;
  setFullscreenViewportState(reset);
  const rect = videoSurfaceRef.current?.getBoundingClientRect();
    if ((rect && rect.width > 0 && rect.height > 0)) setSurfaceSize((current) => (
    current && current.width === rect.width && current.height === rect.height
      ? current
      : { width: rect.width, height: rect.height }
  ));
}
}, [lockedStreamKey, videoSurfaceRef]);

  const lockedStreamStatus = state.phase === 'targetLocked' ? state.streamStatus : null;
  useEffect(() => (state.phase !== 'targetLocked') ? undefined : (() => {
const rect = videoSurfaceRef.current?.getBoundingClientRect();
if ((rect && rect.width > 0 && rect.height > 0)) setSurfaceSize((current) => (
    current && current.width === rect.width && current.height === rect.height
      ? current
      : { width: rect.width, height: rect.height }
  ));
})(), [fullscreenDisplayMode, lockedStreamStatus, receiverFrameSize, state.phase, videoSurfaceRef]);

  useLayoutEffect(() => {
const dock = quickBarDockRef?.current;
if ((state.phase !== 'targetLocked' || state.mode !== 'fullscreen' || !dock)) {
  setQuickBarHeightPx(0);
  return;
}
{
  const measure = () => {
        const next = Math.max(0, Math.round(dock.getBoundingClientRect().height));
        setQuickBarHeightPx((prev) => (prev === next ? prev : next));
      };
  measure();
    if ((typeof ResizeObserver === 'function')) {
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }
  return undefined;
}
}, [quickBarDockRef, state.phase, state.phase === 'targetLocked' ? state.mode : null]);

  useEffect(() => {
const effectiveSurfaceSize = widthFit ? projectionSurface : (baseSurfaceSize ?? surfaceSize);
const safeBottomInsetPx = Math.max(0, Math.round(bottomInsetPx));
const safeChromeInsetPx = Math.max(0, Math.min(safeBottomInsetPx, Math.round(bottomChromeInsetPx)));
const keyboardLiftPx = safeBottomInsetPx > safeChromeInsetPx
      ? Math.max(0, safeBottomInsetPx - safeChromeInsetPx)
      : 0;
const effectiveKeyboardOcclusionPx = Math.max(keyboardLiftPx, safeKeyboardOcclusionPx);
const rawReservePx = persistentBottomDockReservePxRef?.current ?? persistentBottomDockReservePx ?? 0;
const safeReservePx = Math.max(0, Math.round(rawReservePx));
const safeQuickBarHeightPx = Math.max(
      0,
      effectiveKeyboardOcclusionPx > 0 ? Math.max(0, Math.round(quickBarHeightPx) - safeReservePx) : 0,
      Math.max(0, Math.round(extraBottomDockHeightPx) - safeReservePx),
    );
const viewportHeight = effectiveSurfaceSize ? (effectiveSurfaceSize.clipHeight ?? effectiveSurfaceSize.height) : 0;
const baseVisibleHeight = effectiveSurfaceSize
      ? Math.min(viewportHeight, Math.round(surfaceSize?.height ?? viewportHeight))
      : 0;
const shrunkByOsPx = Math.max(0, Math.round(viewportHeight - baseVisibleHeight));
const remainingKeyboardOverlayPx = resolveRemainingKeyboardOverlayPx({
  effectiveKeyboardOcclusionPx,
  keyboardLiftPx,
  shrunkByOsPx,
});
const totalLiftPx = shrunkByOsPx + remainingKeyboardOverlayPx + safeQuickBarHeightPx;
const skipForWidthFit = widthFit && totalLiftPx <= 0 && lastAutoImePanRef.current === null;
if ((skipForWidthFit || state.phase !== 'targetLocked' || state.mode !== 'fullscreen' || !effectiveSurfaceSize)) {
  lastAutoImePanRef.current = null;
  return;
}
if ((totalLiftPx <= 0)) {
  const prevAutoPan = lastAutoImePanRef.current;
  lastAutoImePanRef.current = null;
  const resetAction = decideViewportAutoPanReset({
    hasPrevAutoPan: prevAutoPan !== null,
    matchesPrevAutoPan: prevAutoPan !== null && Math.abs(fullscreenViewportRef.current.panY - prevAutoPan.panY) <= 1,
  });
  const shouldResetPanY = resetAction === 'reset-pan-y';
  const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
    state.target,
    receiverFrameSize,
    focusedWindowSlotRef.current,
  );
  const restored = clampFullscreenViewport(
    {
      ...fullscreenViewportRef.current,
      panX: fullscreenViewportRef.current.scale <= 1.01 ? 0 : fullscreenViewportRef.current.panX,
      panY: shouldResetPanY ? 0 : fullscreenViewportRef.current.panY,
    },
    effectiveSurfaceSize,
    displaySourceSize,
    fullscreenDisplayMode,
    0,
    verticalAlign,
    resolveFullscreenManualUpwardLiftAllowancePx(effectiveSurfaceSize, {
      widthFit,
      lockFullscreenViewport: lockFullscreenViewportRef.current,
    }),
  );
    if ((restored.panX !== fullscreenViewportRef.current.panX
    || restored.panY !== fullscreenViewportRef.current.panY
    || restored.scale !== fullscreenViewportRef.current.scale)) {
  fullscreenViewportRef.current = restored;
  setFullscreenViewportState(restored);
  }
  return;
}
{
  const displaySourceSize = resolveRemoteWindowDisplaySourceSize(
        state.target,
        receiverFrameSize,
        focusedWindowSlotRef.current,
      );
  const rawTapNormY = lastTappedNormalizedYRef?.current;
  const hasTapAnchor = typeof rawTapNormY === 'number' && Number.isFinite(rawTapNormY);
  const clampedTapNormY = hasTapAnchor ? Math.max(0, Math.min(1, rawTapNormY)) : null;
  const autoKey = [
        state.target.streamTargetId,
        fullscreenDisplayMode,
        displaySourceSize.width,
        displaySourceSize.height,
        effectiveSurfaceSize.width,
        effectiveSurfaceSize.height,
        surfaceSize?.height ?? 0,
        safeBottomInsetPx,
        safeChromeInsetPx,
        safeKeyboardOcclusionPx,
        safeQuickBarHeightPx,
        clampedTapNormY === null ? '' : clampedTapNormY.toFixed(3),
      ].join('|');
  const baseRect = resolveAspectRect(effectiveSurfaceSize, displaySourceSize, fullscreenDisplayMode, verticalAlign);
  const visibleBottomPx = Math.max(0, baseVisibleHeight - remainingKeyboardOverlayPx - safeQuickBarHeightPx);
  const overlapPx = Math.max(0, Math.round(baseRect.top + baseRect.height - visibleBottomPx));
  const effectiveLiftAllowancePx = Math.max(totalLiftPx, overlapPx) + Math.max(0, effectiveSurfaceSize.height - viewportHeight);
  const requestedPanY = resolveTapAnchoredLiftPanY(
        clampedTapNormY,
        baseRect,
        visibleBottomPx,
        overlapPx,
        effectiveLiftAllowancePx,
      );
  const current = fullscreenViewportRef.current;
  const lastAutoPan = lastAutoImePanRef.current;
  const manualPanActive = lastAutoPan
        ? Math.abs(current.panY - lastAutoPan.panY) > 1
        : Math.abs(current.panY) > 1;
    if ((manualPanActive)) return undefined;
  {
    const clamped = clampFullscreenViewport(
          { ...current, panY: requestedPanY },
          effectiveSurfaceSize,
          displaySourceSize,
          fullscreenDisplayMode,
          effectiveLiftAllowancePx,
          verticalAlign,
          resolveFullscreenManualUpwardLiftAllowancePx(effectiveSurfaceSize, {
            widthFit,
            lockFullscreenViewport: lockFullscreenViewportRef.current,
          }),
        );
    lastAutoImePanRef.current = { key: `${autoKey}|${verticalAlign}`, panY: clamped.panY };
    fullscreenViewportRef.current = clamped;
    setFullscreenViewportState(clamped);
  }
}
}, [baseSurfaceSize, bottomChromeInsetPx, bottomInsetPx, extraBottomDockHeightPx, focusedWindowSlotRef, fullscreenDisplayMode, lastTappedNormalizedYRef, persistentBottomDockReservePx, projectionSurface, quickBarHeightPx, receiverFrameSize, safeKeyboardOcclusionPx, state, surfaceSize, verticalAlign, widthFit]);

  const isAutoImePan = lastAutoImePanRef.current !== null
    && Math.abs(fullscreenViewport.panY - lastAutoImePanRef.current.panY) <= 1;
  const manualLiftPx = !isAutoImePan && fullscreenViewport.panY < -1
    ? Math.round(-fullscreenViewport.panY)
    : 0;

  const effectiveDisplayMode: FullscreenDisplayMode = isAndroidTarget ? 'fit' : fullscreenDisplayMode;
  useEffect(() => {
    fullscreenDisplayModeRef.current = isAndroidTarget ? 'fit' : fullscreenDisplayModeRef.current;
  }, [isAndroidTarget]);

  return {
    commitFullscreenViewport,
    fullscreenDisplayMode: effectiveDisplayMode,
    fullscreenDisplayModeRef,
    fullscreenViewport,
    fullscreenViewportRef,
    handleDoubleTapZoom,
    liftFullscreenViewportBy,
    manualLiftPx,
    resetFullscreenViewport,
    setFullscreenDisplayMode,
    setFullscreenViewport,
    toggleFullscreenManualLift,
    baseSurfaceSize: projectionSurface,
    landscapeFullscreen,
    verticalAlign,
    surfaceSize,
    viewportDebugSnapshot,
  };
}

export { ORIENTATION_DISPLAY_POLICY, VIEWPORT_AUTO_PAN_RESET_TABLE };
