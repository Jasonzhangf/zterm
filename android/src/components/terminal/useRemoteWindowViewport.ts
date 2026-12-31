import { ORIENTATION_DISPLAY_POLICY, REMAINING_KEYBOARD_OVERLAY_MODE_TABLE } from './useRemoteWindowViewport.tables.generated';
// @policy-pep
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import {
  isAndroidRemoteTarget,
  resolveGameModeCapturePolicy,
  resolveRemoteWindowImeLiftPlan,
  type RemoteWindowTapAnchor,
} from '@zterm/shared';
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
  actualLayoutShrinkPx?: number;
  orientationLandscape?: boolean;
  focusedWindowSlotSize?: SurfaceSize | null;
  lastTappedNormalizedYRef?: MutableRefObject<RemoteWindowTapAnchor>;
  quickBarDockRef?: RefObject<HTMLDivElement | null>;
  extraBottomDockHeightPx?: number;
  persistentBottomDockReservePx?: number;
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
  if (table === REMAINING_KEYBOARD_OVERLAY_MODE_TABLE) {
    return resolveRemoteWindowImeLiftPlan({
      baseSurfaceHeight: Math.max(input.effectiveKeyboardOcclusionPx, input.shrunkByOsPx),
      currentSurfaceHeight: Math.max(0, Math.max(input.effectiveKeyboardOcclusionPx, input.shrunkByOsPx) - input.shrunkByOsPx),
      baseRectTop: 0,
      baseRectHeight: 0,
      bottomInsetPx: input.keyboardLiftPx,
      bottomChromeInsetPx: 0,
      keyboardOcclusionPx: input.effectiveKeyboardOcclusionPx,
      quickBarHeightPx: 0,
      extraBottomDockHeightPx: 0,
      persistentBottomDockReservePx: 0,
      hasPrevAutoPan: false,
      currentPanY: 0,
      prevAutoPanY: 0,
      widthFit: false,
      fullscreenTargetLocked: false,
    }).remainingKeyboardOverlayPx;
  }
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

const PRE_IME_SURFACE_LOOKBACK_MS = 3000;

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

function resolveImeBaseSurfaceSize(
  locked: SurfaceSize | null,
  current: SurfaceSize | null,
  imeActive: boolean,
  actualLayoutShrinkPx: number,
): SurfaceSize | null {
  if (!current) return imeActive ? locked : null;
  if (!imeActive) return current;
  const synthesizedHeight = actualLayoutShrinkPx >= 24
    ? current.height + Math.round(actualLayoutShrinkPx)
    : current.height;
  return {
    width: current.width,
    height: Math.max(locked?.height ?? 0, current.height, synthesizedHeight),
  };
}

function resolveOrientationProjectionPolicy(workspaceQuad: boolean, orientationLandscape?: boolean) {
  const isLandscape = typeof orientationLandscape === 'boolean'
    ? orientationLandscape
    : (typeof window !== 'undefined' && window.innerWidth > window.innerHeight);
  const orientation = isLandscape ? 'landscape' : 'portrait';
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
  actualLayoutShrinkPx = 0,
  orientationLandscape,
  focusedWindowSlotSize = null,
  lastTappedNormalizedYRef,
  quickBarDockRef,
  extraBottomDockHeightPx = 0,
  persistentBottomDockReservePx = 0,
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
    () => resolveOrientationProjectionPolicy(effectiveWorkspaceQuad, orientationLandscape).policy.verticalAlign,
  );
  const verticalAlignRef = useRef<RemoteWindowVerticalAlign>(verticalAlign);
  verticalAlignRef.current = verticalAlign;
  const safeActualLayoutShrinkPx = Math.max(0, Math.round(actualLayoutShrinkPx));
  const actualLayoutShrinkPxRef = useRef(safeActualLayoutShrinkPx);
  actualLayoutShrinkPxRef.current = safeActualLayoutShrinkPx;
  const orientationLandscapeRef = useRef(orientationLandscape);
  orientationLandscapeRef.current = orientationLandscape;
  const focusedWindowSlotW = focusedWindowSlotSize?.width ?? 0;
  const focusedWindowSlotH = focusedWindowSlotSize?.height ?? 0;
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
  const imeSignalFacts = resolveRemoteWindowImeLiftPlan({
    baseSurfaceHeight: 0,
    currentSurfaceHeight: 0,
    baseRectTop: 0,
    baseRectHeight: 0,
    bottomInsetPx,
    bottomChromeInsetPx,
    keyboardOcclusionPx: safeKeyboardOcclusionPx,
    quickBarHeightPx: 0,
    extraBottomDockHeightPx: 0,
    persistentBottomDockReservePx: 0,
    hasPrevAutoPan: false,
    currentPanY: 0,
    prevAutoPanY: 0,
    widthFit: false,
    fullscreenTargetLocked: false,
  });
  const imeLiftActive = imeSignalFacts.imeActive;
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
  if (imeLiftActive && !lockedBaseSurfaceSizeRef.current && surfaceSize && imeSignalFacts.osAlreadyShrankWithoutLift) {
    lockedBaseSurfaceSizeRef.current = {
      width: surfaceSize.width,
      height: surfaceSize.height + imeSignalFacts.effectiveKeyboardOcclusionPx,
    };
  }
  const rawBaseSurface = resolveImeBaseSurfaceSize(
    lockedBaseSurfaceSizeRef.current,
    surfaceSize,
    imeLiftActive,
    safeActualLayoutShrinkPx,
  );
  const rawBaseW = rawBaseSurface?.width ?? 0;
  const rawBaseH = rawBaseSurface?.height ?? 0;
  const baseSurfaceSize = useMemo<SurfaceSize | null>(
    () => (rawBaseW > 0 && rawBaseH > 0 ? { width: rawBaseW, height: rawBaseH } : null),
    [rawBaseW, rawBaseH],
  );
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
          const baseMeasuredSurface = resolveImeBaseSurfaceSize(
            lockedBaseSurfaceSizeRef.current,
            measuredSurfaceSize,
            imeLiftActive,
            safeActualLayoutShrinkPx,
          );
          const effectiveSurface = widthFit
            ? resolveSplitProjectionSurface(baseMeasuredSurface, displaySourceSize)
            : baseMeasuredSurface;
          const manualLiftAllowancePx = resolveFullscreenManualUpwardLiftAllowancePx(effectiveSurface, {
            widthFit,
            lockFullscreenViewport: lockFullscreenViewportRef.current,
          });
          const liftPlan = effectiveSurface
            ? resolveRemoteWindowImeLiftPlan({
                baseSurfaceHeight: effectiveSurface.height,
                baseSurfaceClipHeight: effectiveSurface.clipHeight ?? 0,
                currentSurfaceHeight: measuredSurfaceSize?.height ?? effectiveSurface.height,
                baseRectTop: 0,
                baseRectHeight: 0,
                bottomInsetPx,
                bottomChromeInsetPx,
                keyboardOcclusionPx: safeKeyboardOcclusionPx,
                quickBarHeightPx,
                extraBottomDockHeightPx,
                persistentBottomDockReservePx,
                hasPrevAutoPan: lastAutoImePanRef.current !== null,
                currentPanY: raw.panY,
                prevAutoPanY: lastAutoImePanRef.current?.panY ?? 0,
                widthFit,
                fullscreenTargetLocked: state.phase === 'targetLocked' && state.mode === 'fullscreen',
              })
            : null;
          const clampAllowancePx = liftPlan
            ? liftPlan.clampKeyboardAllowancePx
            : (widthFit ? 0 : Math.max(0, Math.round(bottomInsetPx)));
          return clampFullscreenViewport(
            raw,
            effectiveSurface,
            displaySourceSize,
            displayMode,
            clampAllowancePx > 0 ? clampAllowancePx : (widthFit ? 0 : bottomInsetPx),
            verticalAlignRef.current,
            manualLiftAllowancePx,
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
  }, [bottomChromeInsetPx, bottomInsetPx, extraBottomDockHeightPx, focusedWindowSlotRef, imeLiftActive, persistentBottomDockReservePx, quickBarHeightPx, readSurfaceSize, receiverFrameSize, safeActualLayoutShrinkPx, safeKeyboardOcclusionPx, state, widthFit]);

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
  const bottomChromeInsetPxRef = useRef(bottomChromeInsetPx);
  bottomChromeInsetPxRef.current = bottomChromeInsetPx;
  const keyboardOcclusionPxRef = useRef(safeKeyboardOcclusionPx);
  keyboardOcclusionPxRef.current = safeKeyboardOcclusionPx;
  const quickBarHeightPxRef = useRef(quickBarHeightPx);
  quickBarHeightPxRef.current = quickBarHeightPx;
  const extraBottomDockHeightPxRef = useRef(Math.max(0, Math.round(extraBottomDockHeightPx)));
  extraBottomDockHeightPxRef.current = Math.max(0, Math.round(extraBottomDockHeightPx));
  const persistentReserveRef = useRef(Math.max(0, Math.round(persistentBottomDockReservePx)));
  persistentReserveRef.current = Math.max(0, Math.round(persistentBottomDockReservePx));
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
      const { projection, policy } = resolveOrientationProjectionPolicy(effectiveWorkspaceQuad, orientationLandscapeRef.current);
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
      const effectiveBaseSurface = resolveImeBaseSurfaceSize(
              lockedBaseSurfaceSizeRef.current,
              next,
              imeLiftActive,
              actualLayoutShrinkPxRef.current,
            ) ?? next;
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
      const updateBaseRect = resolvedSurface
              ? resolveAspectRect(resolvedSurface, displaySourceSize, displayMode, verticalAlignRef.current)
              : { top: 0, height: 0 };
      const resolvedSurfaceHeight = resolvedSurface?.height ?? 0;
      const resolvedSurfaceClipHeight = resolvedSurface && 'clipHeight' in resolvedSurface && typeof resolvedSurface.clipHeight === 'number'
        ? resolvedSurface.clipHeight
        : 0;
      const updateLiftPlan = resolveRemoteWindowImeLiftPlan({
              baseSurfaceHeight: resolvedSurfaceHeight,
              baseSurfaceClipHeight: resolvedSurfaceClipHeight,
              currentSurfaceHeight: next.height,
              baseRectTop: updateBaseRect.top,
              baseRectHeight: updateBaseRect.height,
              bottomInsetPx: bottomInsetPxRef.current,
              bottomChromeInsetPx: bottomChromeInsetPxRef.current,
              keyboardOcclusionPx: keyboardOcclusionPxRef.current,
              quickBarHeightPx: quickBarHeightPxRef.current,
              extraBottomDockHeightPx: extraBottomDockHeightPxRef.current,
              persistentBottomDockReservePx: persistentReserveRef.current,
              hasPrevAutoPan: lastAutoImePanRef.current !== null,
              currentPanY: fullscreenViewportRef.current.panY,
              prevAutoPanY: lastAutoImePanRef.current?.panY ?? 0,
              widthFit,
              fullscreenTargetLocked: currentState.mode === 'fullscreen',
            });
      const clamped = clampFullscreenViewport(
              fullscreenViewportRef.current,
              resolvedSurface,
              displaySourceSize,
              displayMode,
              updateLiftPlan.clampKeyboardAllowancePx > 0
                ? updateLiftPlan.clampKeyboardAllowancePx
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
})(), [effectiveWorkspaceQuad, floatingOverlayRef, focusedWindowSlotH, focusedWindowSlotRef, focusedWindowSlotW, fullscreenDisplayMode, imeLiftActive, lockedMode, lockedPhase, lockedTargetId, orientationLandscape, pipActive, receiverFrameH, receiverFrameW, videoSurfaceRef, widthFit, workspacePaneZoomed, sourceWidth, sourceHeight]);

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
    const isFullscreenLocked = state.phase === 'targetLocked' && state.mode === 'fullscreen';
    const displaySourceSize = state.phase === 'targetLocked'
      ? resolveRemoteWindowDisplaySourceSize(
          state.target,
          receiverFrameSize,
          focusedWindowSlotRef.current,
        )
      : null;
    const baseRect = isFullscreenLocked && effectiveSurfaceSize && displaySourceSize
      ? resolveAspectRect(effectiveSurfaceSize, displaySourceSize, fullscreenDisplayMode, verticalAlign)
      : { top: 0, height: 0 };
    const prevAutoPan = lastAutoImePanRef.current;
    const current = fullscreenViewportRef.current;
    const plan = resolveRemoteWindowImeLiftPlan({
      baseSurfaceHeight: effectiveSurfaceSize?.height ?? 0,
      baseSurfaceClipHeight: effectiveSurfaceSize?.clipHeight ?? 0,
      currentSurfaceHeight: surfaceSize?.height ?? effectiveSurfaceSize?.height ?? 0,
      baseRectTop: baseRect.top,
      baseRectHeight: baseRect.height,
      bottomInsetPx,
      bottomChromeInsetPx,
      keyboardOcclusionPx: safeKeyboardOcclusionPx,
      quickBarHeightPx,
      extraBottomDockHeightPx,
      persistentBottomDockReservePx,
      tapAnchor: lastTappedNormalizedYRef?.current ?? null,
      hasPrevAutoPan: prevAutoPan !== null,
      currentPanY: current.panY,
      prevAutoPanY: prevAutoPan?.panY ?? 0,
      widthFit,
      fullscreenTargetLocked: isFullscreenLocked,
    });
    if (plan.action === 'skip' || !effectiveSurfaceSize || !displaySourceSize || state.phase !== 'targetLocked') {
      lastAutoImePanRef.current = null;
      return;
    }
    if (plan.totalLiftPx <= 0) {
      lastAutoImePanRef.current = null;
      const shouldResetPanY = plan.action === 'reset-pan-y';
      const restored = clampFullscreenViewport(
        {
          ...current,
          panX: current.scale <= 1.01 ? 0 : current.panX,
          panY: shouldResetPanY ? 0 : current.panY,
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
      if (restored.panX !== current.panX || restored.panY !== current.panY || restored.scale !== current.scale) {
        fullscreenViewportRef.current = restored;
        setFullscreenViewportState(restored);
      }
      return;
    }
    if (plan.action !== 'apply-auto-pan') {
      return;
    }
    const clamped = clampFullscreenViewport(
      { ...current, panY: plan.requestedPanY },
      effectiveSurfaceSize,
      displaySourceSize,
      fullscreenDisplayMode,
      plan.effectiveLiftAllowancePx,
      verticalAlign,
      resolveFullscreenManualUpwardLiftAllowancePx(effectiveSurfaceSize, {
        widthFit,
        lockFullscreenViewport: lockFullscreenViewportRef.current,
      }),
    );
    const autoKey = [
      state.target.streamTargetId,
      fullscreenDisplayMode,
      displaySourceSize.width,
      displaySourceSize.height,
      effectiveSurfaceSize.width,
      effectiveSurfaceSize.height,
      surfaceSize?.height ?? 0,
      Math.round(bottomInsetPx),
      Math.round(bottomChromeInsetPx),
      safeKeyboardOcclusionPx,
      plan.safeQuickBarHeightPx,
      verticalAlign,
    ].join('|');
    lastAutoImePanRef.current = { key: autoKey, panY: clamped.panY };
    fullscreenViewportRef.current = clamped;
    setFullscreenViewportState((prev) => (
      prev.scale === clamped.scale && prev.panX === clamped.panX && prev.panY === clamped.panY
        ? prev
        : clamped
    ));
  }, [baseSurfaceSize, bottomChromeInsetPx, bottomInsetPx, extraBottomDockHeightPx, focusedWindowSlotH, focusedWindowSlotRef, focusedWindowSlotW, fullscreenDisplayMode, lastTappedNormalizedYRef, persistentBottomDockReservePx, projectionSurface, quickBarHeightPx, receiverFrameSize, safeKeyboardOcclusionPx, state, surfaceSize, verticalAlign, widthFit]);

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
    imeActive: imeLiftActive,
    keyboardLiftPx: imeSignalFacts.keyboardLiftPx,
    landscapeFullscreen,
    verticalAlign,
    surfaceSize,
    viewportDebugSnapshot,
  };
}

export { ORIENTATION_DISPLAY_POLICY };
