import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { getRemoteWindowSourceRect } from '../../lib/remote-window-video-quality';
import type { SurfaceTouchMode } from './useRemoteWindowTouchMode';
import { REMOTE_WINDOW_DOUBLE_TAP_MS, REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX } from './remote-window-overlay-constants';

export interface CompositeWindowSlot { windowId: string; offsetX: number; offsetY: number; width: number; height: number; }
export interface CompositeCanvasLayout { windows: CompositeWindowSlot[]; canvasWidth: number; canvasHeight: number; }

export const SURFACE_LONG_PRESS_MODE_TABLE = Object.freeze({ actionPending: 'actionPending', pan: 'pan' } as const);
export const BROWSER_PINCH_PAGE_ZOOM_TABLE = Object.freeze({
  in: { key: '+', code: 'Equal', shiftKey: true },
  out: { key: '-', code: 'Minus', shiftKey: false },
} as const);

export type SurfaceSourceRectProjectionMode = 'single-window-source' | 'dual-stream-focus-window-bounds' | 'single-stream-atlas-focus-slot' | 'composite-overview-canvas';
export interface SurfaceSourceRectRow {
  readonly hasCompositeLayout: boolean;
  readonly hasFocusedSlot: boolean | undefined;
  readonly hasDualStreamWindowRect: boolean | undefined;
  readonly mode: SurfaceSourceRectProjectionMode;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfaceSourceProjection
export const SURFACE_SOURCE_RECT_TABLE: readonly SurfaceSourceRectRow[] = Object.freeze([
  { hasCompositeLayout: false, hasFocusedSlot: undefined, hasDualStreamWindowRect: undefined, mode: 'single-window-source' },
  { hasCompositeLayout: true, hasFocusedSlot: true, hasDualStreamWindowRect: true, mode: 'dual-stream-focus-window-bounds' },
  { hasCompositeLayout: true, hasFocusedSlot: true, hasDualStreamWindowRect: false, mode: 'single-stream-atlas-focus-slot' },
  { hasCompositeLayout: true, hasFocusedSlot: false, hasDualStreamWindowRect: undefined, mode: 'composite-overview-canvas' },
]);

export interface SurfaceSourceRectInput {
  readonly target: RemoteWindowStreamTargetManifest;
  readonly compositeLayout: CompositeCanvasLayout | null;
  readonly focusedWindowSlot: CompositeWindowSlot | null;
  readonly hasOverviewMediaStream: boolean;
  readonly displaySourceSize: { readonly width: number; readonly height: number };
}

export interface SurfaceSourceRectOutput {
  readonly mode: SurfaceSourceRectProjectionMode;
  readonly sourceRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly atlasNormCrop: { readonly nx: number; readonly ny: number; readonly nw: number; readonly nh: number } | null;
}

export const SURFACE_SOURCE_RECT_CHIPS: CompositeChip<readonly SurfaceSourceRectRow[], SurfaceSourceRectInput, SurfaceSourceRectOutput> =
  bindTypedChips('remote_window_surface.source_rect.chips', 'surface_source_facts', 'surface_source_projection', [
    chip('extract_surface_source_facts', 'surface_source_facts', 'classified_surface_source', 'Pure',
      (_t: readonly SurfaceSourceRectRow[], input: SurfaceSourceRectInput) => {
        const base = getRemoteWindowSourceRect(input.target);
        let dualStreamWindowRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null = null;
        if (input.compositeLayout && input.focusedWindowSlot && input.hasOverviewMediaStream) {
          const slotId = input.focusedWindowSlot.windowId;
          const cw = (input.target.compositeWindows ?? []).find((item) => item.windowId === slotId);
          const wr = cw?.windowBoundsTopLeftPx || (slotId === input.target.videoTarget.windowId ? input.target.videoTarget.windowBoundsTopLeftPx : null);
          if (wr) dualStreamWindowRect = { x: wr.x, y: wr.y, width: wr.width, height: wr.height };
        }
        return { base, compositeLayout: input.compositeLayout, focusedWindowSlot: input.focusedWindowSlot, hasOverviewMediaStream: input.hasOverviewMediaStream, dualStreamWindowRect, displaySourceSize: input.displaySourceSize };
      }),
    chip('project_surface_source_rect', 'classified_surface_source', 'surface_source_projection', 'Pure',
      (table: readonly SurfaceSourceRectRow[], f: { base: { x: number; y: number; width: number; height: number }; compositeLayout: CompositeCanvasLayout | null; focusedWindowSlot: CompositeWindowSlot | null; hasOverviewMediaStream: boolean; dualStreamWindowRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null; displaySourceSize: { readonly width: number; readonly height: number } }): SurfaceSourceRectOutput => {
        const row = decideRow(table, (c) =>
          c.hasCompositeLayout === Boolean(f.compositeLayout)
          && (c.hasFocusedSlot === undefined || c.hasFocusedSlot === Boolean(f.focusedWindowSlot))
          && (c.hasDualStreamWindowRect === undefined || c.hasDualStreamWindowRect === Boolean(f.dualStreamWindowRect)));
        const slot = f.focusedWindowSlot;
        const sourceRect = row.mode === 'dual-stream-focus-window-bounds' && f.dualStreamWindowRect ? f.dualStreamWindowRect
          : row.mode === 'single-stream-atlas-focus-slot' && slot ? { x: f.base.x + slot.offsetX, y: f.base.y + slot.offsetY, width: slot.width, height: slot.height }
          : row.mode === 'composite-overview-canvas' ? { x: f.base.x, y: f.base.y, width: f.displaySourceSize.width, height: f.displaySourceSize.height }
          : f.base;
        const l = f.compositeLayout;
        const atlasNormCrop = l && slot && !f.hasOverviewMediaStream && l.canvasWidth > 0 && l.canvasHeight > 0
          ? { nx: slot.offsetX / l.canvasWidth, ny: slot.offsetY / l.canvasHeight, nw: slot.width / l.canvasWidth, nh: slot.height / l.canvasHeight }
          : null;
        return { mode: row.mode, sourceRect, atlasNormCrop };
      }),
  ]);

export const decideSurfaceSourceRectProjection = (
  input: SurfaceSourceRectInput,
  table: readonly SurfaceSourceRectRow[] = SURFACE_SOURCE_RECT_TABLE,
): SurfaceSourceRectOutput => SURFACE_SOURCE_RECT_CHIPS.run(table, input);

export type SurfacePinchMoveDisposition =
  | 'abort-insufficient-pointers'
  | 'apply-anchored-viewport-scale'
  | 'apply-unanchored-viewport-scale';

export interface SurfacePinchMoveRow {
  readonly hasTwoPointers: boolean;
  readonly canAnchorViewport: boolean | undefined;
  readonly disposition: SurfacePinchMoveDisposition;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfacePinchDisposition
export const SURFACE_PINCH_DISPOSITION_TABLE: readonly SurfacePinchMoveRow[] = Object.freeze([
  { hasTwoPointers: false, canAnchorViewport: undefined, disposition: 'abort-insufficient-pointers' },
  { hasTwoPointers: true, canAnchorViewport: true, disposition: 'apply-anchored-viewport-scale' },
  { hasTwoPointers: true, canAnchorViewport: false, disposition: 'apply-unanchored-viewport-scale' },
]);

export interface SurfacePinchDispositionInput {
  readonly adjusting: boolean;
  readonly browserPageZoomEnabled: boolean;
  readonly webpageZoomUnavailable: boolean;
  readonly commit: boolean;
  readonly remoteWindowInteractionEnabled: boolean;
  readonly scaleRatio: number;
  readonly touchMode: SurfaceTouchMode;
  readonly activePointerCount: number;
  readonly isTargetLocked: boolean;
  readonly hasPositiveSurfaceRect: boolean;
}

export const SURFACE_PINCH_DISPOSITION_CHIPS: CompositeChip<readonly SurfacePinchMoveRow[], SurfacePinchDispositionInput, SurfacePinchMoveDisposition> =
  bindTypedChips('remote_window_surface.pinch_disposition.chips', 'pinch_facts', 'pinch_disposition', [
    chip('classify_surface_pinch', 'pinch_facts', 'classified_surface_pinch', 'Pure',
      (_t: readonly SurfacePinchMoveRow[], input: SurfacePinchDispositionInput) => ({
        hasTwoPointers: input.activePointerCount >= 2,
        canAnchorViewport: input.isTargetLocked && input.remoteWindowInteractionEnabled && input.hasPositiveSurfaceRect,
      })),
    chip('decide_surface_pinch', 'classified_surface_pinch', 'pinch_disposition', 'Pure',
      (table: readonly SurfacePinchMoveRow[], f: { hasTwoPointers: boolean; canAnchorViewport: boolean }): SurfacePinchMoveDisposition =>
        decideRow(table, (r) =>
          r.hasTwoPointers === f.hasTwoPointers
          && (r.canAnchorViewport === undefined || r.canAnchorViewport === f.canAnchorViewport)).disposition),
  ]);

export const decideSurfacePinchDisposition = (
  input: SurfacePinchDispositionInput,
  table: readonly SurfacePinchMoveRow[] = SURFACE_PINCH_DISPOSITION_TABLE,
): SurfacePinchMoveDisposition => SURFACE_PINCH_DISPOSITION_CHIPS.run(table, input);

export type ClassicDoubleTapAction = 'pass-through-remote-events' | 'record-first-tap-and-pass' | 'consume-double-tap-fullscreen-zoom' | 'consume-double-tap-non-fullscreen';
export interface ClassicDoubleTapRow {
  readonly eligibleClassicTouchClick: boolean;
  readonly withinDoubleTapWindow: boolean | undefined;
  readonly isFullscreenMode: boolean | undefined;
  readonly action: ClassicDoubleTapAction;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowClassicDoubleTapPolicy
export const SURFACE_CLASSIC_DOUBLE_TAP_TABLE: readonly ClassicDoubleTapRow[] = Object.freeze([
  { eligibleClassicTouchClick: false, withinDoubleTapWindow: undefined, isFullscreenMode: undefined, action: 'pass-through-remote-events' },
  { eligibleClassicTouchClick: true, withinDoubleTapWindow: false, isFullscreenMode: undefined, action: 'record-first-tap-and-pass' },
  { eligibleClassicTouchClick: true, withinDoubleTapWindow: true, isFullscreenMode: true, action: 'consume-double-tap-fullscreen-zoom' },
  { eligibleClassicTouchClick: true, withinDoubleTapWindow: true, isFullscreenMode: false, action: 'consume-double-tap-non-fullscreen' },
]);

export interface ClassicDoubleTapColdPolicy {
  readonly rules: readonly ClassicDoubleTapRow[];
  readonly doubleTapMs: number;
  readonly doubleTapSlopPx: number;
}

export const DEFAULT_CLASSIC_DOUBLE_TAP_POLICY: ClassicDoubleTapColdPolicy = Object.freeze({
  rules: SURFACE_CLASSIC_DOUBLE_TAP_TABLE,
  doubleTapMs: REMOTE_WINDOW_DOUBLE_TAP_MS,
  doubleTapSlopPx: REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX,
});

export interface ClassicDoubleTapInput {
  readonly isLeftClick: boolean;
  readonly isTargetLocked: boolean;
  readonly touchMode: SurfaceTouchMode;
  readonly pointerType: string;
  readonly isFullscreenMode: boolean;
  readonly nowMs: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly lastTap: { readonly atMs: number; readonly clientX: number; readonly clientY: number } | null;
}

export const SURFACE_CLASSIC_DOUBLE_TAP_CHIPS: CompositeChip<ClassicDoubleTapColdPolicy, ClassicDoubleTapInput, ClassicDoubleTapAction> =
  bindTypedChips('remote_window_surface.classic_double_tap.chips', 'double_tap_facts', 'double_tap_action', [
    chip('classify_double_tap', 'double_tap_facts', 'classified_double_tap', 'Pure',
      (cold: ClassicDoubleTapColdPolicy, input: ClassicDoubleTapInput) => {
        const eligibleClassicTouchClick = input.isLeftClick && input.isTargetLocked && input.touchMode === 'classic' && input.pointerType === 'touch';
        const withinDoubleTapWindow = Boolean(
          eligibleClassicTouchClick && input.lastTap
          && input.nowMs - input.lastTap.atMs <= cold.doubleTapMs
          && Math.hypot(input.clientX - input.lastTap.clientX, input.clientY - input.lastTap.clientY) <= cold.doubleTapSlopPx);
        return { eligibleClassicTouchClick, withinDoubleTapWindow, isFullscreenMode: input.isFullscreenMode };
      }),
    chip('decide_double_tap', 'classified_double_tap', 'double_tap_action', 'Pure',
      (cold: ClassicDoubleTapColdPolicy, f: { eligibleClassicTouchClick: boolean; withinDoubleTapWindow: boolean; isFullscreenMode: boolean }): ClassicDoubleTapAction =>
        decideRow(cold.rules, (r) =>
          r.eligibleClassicTouchClick === f.eligibleClassicTouchClick
          && (r.withinDoubleTapWindow === undefined || r.withinDoubleTapWindow === f.withinDoubleTapWindow)
          && (r.isFullscreenMode === undefined || r.isFullscreenMode === f.isFullscreenMode)).action),
  ]);

export const decideSurfaceClassicDoubleTap = (
  input: ClassicDoubleTapInput,
  policy: ClassicDoubleTapColdPolicy = DEFAULT_CLASSIC_DOUBLE_TAP_POLICY,
): ClassicDoubleTapAction => SURFACE_CLASSIC_DOUBLE_TAP_CHIPS.run(policy, input);

export type SurfaceWheelRouteAction = 'ignore-disabled-or-adjusting' | 'handle-ctrl-wheel-pinch' | 'pan-split-scroll-surface' | 'forward-remote-pixel-scroll';
export interface SurfaceWheelRouteRow { readonly activeForWheel: boolean; readonly isCtrlPinchWheel: boolean | undefined; readonly shouldPanSplitSurface: boolean | undefined; readonly action: SurfaceWheelRouteAction; }

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfaceWheelRoute
export const SURFACE_WHEEL_ROUTE_TABLE: readonly SurfaceWheelRouteRow[] = Object.freeze([
  { activeForWheel: false, isCtrlPinchWheel: undefined, shouldPanSplitSurface: undefined, action: 'ignore-disabled-or-adjusting' },
  { activeForWheel: true, isCtrlPinchWheel: true, shouldPanSplitSurface: undefined, action: 'handle-ctrl-wheel-pinch' },
  { activeForWheel: true, isCtrlPinchWheel: false, shouldPanSplitSurface: true, action: 'pan-split-scroll-surface' },
  { activeForWheel: true, isCtrlPinchWheel: false, shouldPanSplitSurface: false, action: 'forward-remote-pixel-scroll' },
]);

export interface SurfaceWheelRouteColdPolicy {
  readonly rules: readonly SurfaceWheelRouteRow[];
  readonly lineDeltaUnitPx: number;
}

export const DEFAULT_SURFACE_WHEEL_ROUTE_POLICY: SurfaceWheelRouteColdPolicy = Object.freeze({
  rules: SURFACE_WHEEL_ROUTE_TABLE,
  lineDeltaUnitPx: 16,
});

export interface SurfaceWheelRouteInput {
  readonly remoteWindowInteractionEnabled: boolean;
  readonly adjusting: boolean;
  readonly splitClipHeight?: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}

export interface SurfaceWheelRouteOutput { readonly action: SurfaceWheelRouteAction; readonly splitPanDeltaY: number; }

export const SURFACE_WHEEL_ROUTE_CHIPS: CompositeChip<SurfaceWheelRouteColdPolicy, SurfaceWheelRouteInput, SurfaceWheelRouteOutput> =
  bindTypedChips('remote_window_surface.wheel_route.chips', 'wheel_facts', 'wheel_route', [
    chip('classify_surface_wheel', 'wheel_facts', 'classified_surface_wheel', 'Pure',
      (cold: SurfaceWheelRouteColdPolicy, input: SurfaceWheelRouteInput) => {
        const hasSplitClip = typeof input.splitClipHeight === 'number';
        const unit = input.deltaMode === 2 && hasSplitClip ? input.splitClipHeight! : input.deltaMode === 1 ? cold.lineDeltaUnitPx : 1;
        return {
          activeForWheel: input.remoteWindowInteractionEnabled && !input.adjusting,
          isCtrlPinchWheel: input.ctrlKey,
          shouldPanSplitSurface: hasSplitClip && input.deltaY !== 0 && !input.ctrlKey,
          splitPanDeltaY: input.deltaY * unit,
        };
      }),
    chip('decide_surface_wheel', 'classified_surface_wheel', 'wheel_route', 'Pure',
      (cold: SurfaceWheelRouteColdPolicy, f: { activeForWheel: boolean; isCtrlPinchWheel: boolean; shouldPanSplitSurface: boolean; splitPanDeltaY: number }): SurfaceWheelRouteOutput => ({
        action: decideRow(cold.rules, (r) =>
          r.activeForWheel === f.activeForWheel
          && (r.isCtrlPinchWheel === undefined || r.isCtrlPinchWheel === f.isCtrlPinchWheel)
          && (r.shouldPanSplitSurface === undefined || r.shouldPanSplitSurface === f.shouldPanSplitSurface)).action,
        splitPanDeltaY: f.splitPanDeltaY,
      })),
  ]);

export const decideSurfaceWheelRoute = (
  input: SurfaceWheelRouteInput,
  policy: SurfaceWheelRouteColdPolicy = DEFAULT_SURFACE_WHEEL_ROUTE_POLICY,
): SurfaceWheelRouteOutput => SURFACE_WHEEL_ROUTE_CHIPS.run(policy, input);

export const WORKSPACE_PINCH_EXPAND_RATIO = 1.15;
export const WORKSPACE_PINCH_RESTORE_RATIO = 0.85;
export const WORKSPACE_PINCH_BASE_SCALE_EPSILON = 1.02;

export type WorkspacePinchStageAction =
  | 'pass-through-video-zoom'
  | 'ignore-latched-stage-transition'
  | 'hold-until-threshold'
  | 'maximize-workspace-pane'
  | 'restore-workspace-multi-pane';

export type WorkspacePinchDirection = 'expand' | 'shrink' | 'neutral';

export interface WorkspacePinchStageTransitionRow {
  readonly eligible: boolean;
  readonly stageTransitionHandled: boolean | undefined;
  readonly workspacePaneZoomed: boolean | undefined;
  readonly atBaseScale: boolean | undefined;
  readonly direction: WorkspacePinchDirection | undefined;
  readonly crossedThreshold: boolean | undefined;
  readonly action: WorkspacePinchStageAction;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowWorkspacePinchStageTransition
export const WORKSPACE_PINCH_STAGE_TRANSITION_TABLE: readonly WorkspacePinchStageTransitionRow[] = Object.freeze([
  { eligible: false, stageTransitionHandled: undefined, workspacePaneZoomed: undefined, atBaseScale: undefined, direction: undefined, crossedThreshold: undefined, action: 'pass-through-video-zoom' },
  { eligible: true, stageTransitionHandled: true, workspacePaneZoomed: undefined, atBaseScale: undefined, direction: undefined, crossedThreshold: undefined, action: 'ignore-latched-stage-transition' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'expand', crossedThreshold: true, action: 'maximize-workspace-pane' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: false, atBaseScale: false, direction: undefined, crossedThreshold: undefined, action: 'pass-through-video-zoom' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'shrink', crossedThreshold: true, action: 'restore-workspace-multi-pane' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'shrink', crossedThreshold: false, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'expand', crossedThreshold: undefined, action: 'pass-through-video-zoom' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { eligible: true, stageTransitionHandled: false, workspacePaneZoomed: true, atBaseScale: false, direction: undefined, crossedThreshold: undefined, action: 'pass-through-video-zoom' },
]);

export interface WorkspacePinchStageTransitionInput {
  readonly eligible: boolean;
  readonly stageTransitionHandled: boolean;
  readonly workspacePaneZoomed: boolean;
  readonly startScale: number;
  readonly currentScale: number;
  readonly scaleRatio: number;
}

export const WORKSPACE_PINCH_STAGE_TRANSITION_CHIPS: CompositeChip<
  readonly WorkspacePinchStageTransitionRow[],
  WorkspacePinchStageTransitionInput,
  WorkspacePinchStageAction
> = bindTypedChips(
  'remote_window_surface.workspace_pinch_stage.chips',
  'workspace_pinch_facts',
  'workspace_pinch_stage_action',
  [
    chip(
      'classify_workspace_pinch_stage',
      'workspace_pinch_facts',
      'classified_workspace_pinch_stage',
      'Pure',
      (_table: readonly WorkspacePinchStageTransitionRow[], input: WorkspacePinchStageTransitionInput) => {
        const direction: WorkspacePinchDirection =
          input.scaleRatio > 1 ? 'expand' : input.scaleRatio < 1 ? 'shrink' : 'neutral';
        const crossedThreshold =
          (direction === 'expand' && input.scaleRatio >= WORKSPACE_PINCH_EXPAND_RATIO)
          || (direction === 'shrink' && input.scaleRatio <= WORKSPACE_PINCH_RESTORE_RATIO);
        return {
          eligible: input.eligible,
          stageTransitionHandled: input.stageTransitionHandled,
          workspacePaneZoomed: input.workspacePaneZoomed,
          atBaseScale:
            input.startScale <= WORKSPACE_PINCH_BASE_SCALE_EPSILON
            && input.currentScale <= WORKSPACE_PINCH_BASE_SCALE_EPSILON,
          direction,
          crossedThreshold,
        };
      },
    ),
    chip(
      'decide_workspace_pinch_stage',
      'classified_workspace_pinch_stage',
      'workspace_pinch_stage_action',
      'Pure',
      (
        table: readonly WorkspacePinchStageTransitionRow[],
        f: {
          eligible: boolean;
          stageTransitionHandled: boolean;
          workspacePaneZoomed: boolean;
          atBaseScale: boolean;
          direction: WorkspacePinchDirection;
          crossedThreshold: boolean;
        },
      ): WorkspacePinchStageAction =>
        decideRow(
          table,
          (r) =>
            r.eligible === f.eligible
            && (r.stageTransitionHandled === undefined || r.stageTransitionHandled === f.stageTransitionHandled)
            && (r.workspacePaneZoomed === undefined || r.workspacePaneZoomed === f.workspacePaneZoomed)
            && (r.atBaseScale === undefined || r.atBaseScale === f.atBaseScale)
            && (r.direction === undefined || r.direction === f.direction)
            && (r.crossedThreshold === undefined || r.crossedThreshold === f.crossedThreshold),
        ).action,
    ),
  ],
);

export const decideWorkspacePinchStageTransition = (
  input: WorkspacePinchStageTransitionInput,
  table: readonly WorkspacePinchStageTransitionRow[] = WORKSPACE_PINCH_STAGE_TRANSITION_TABLE,
): WorkspacePinchStageAction => WORKSPACE_PINCH_STAGE_TRANSITION_CHIPS.run(table, input);

export type PinchFullscreenModeAction =
  | 'pass-through-local-zoom'
  | 'ignore-latched'
  | 'hold-until-threshold'
  | 'enter-immersive-fullscreen'
  | 'exit-immersive-fullscreen'
  | 'hold-at-fullscreen';

export interface PinchFullscreenModeTransitionRow {
  readonly gameMode: boolean | undefined;
  readonly eligible: boolean | undefined;
  readonly stageTransitionHandled: boolean | undefined;
  readonly isFloating: boolean | undefined;
  readonly atBaseScale: boolean | undefined;
  readonly immersiveFullscreen: boolean | undefined;
  readonly direction: WorkspacePinchDirection | undefined;
  readonly crossedThreshold: boolean | undefined;
  readonly action: PinchFullscreenModeAction;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowWorkspacePinchStageTransition
export const PINCH_FULLSCREEN_MODE_TRANSITION_TABLE: readonly PinchFullscreenModeTransitionRow[] = Object.freeze([
  { gameMode: undefined, eligible: undefined, stageTransitionHandled: true, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: undefined, direction: undefined, crossedThreshold: undefined, action: 'ignore-latched' },
  // Game mode: pinch ONLY enters/exits immersive fullscreen (desktop zoom past 1x strictly disabled)
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'expand', crossedThreshold: true, action: 'enter-immersive-fullscreen' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: false, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: true, action: 'exit-immersive-fullscreen' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: true, eligible: undefined, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: true, direction: 'expand', crossedThreshold: undefined, action: 'hold-at-fullscreen' },
  // Non-game mode: allow local desktop zoom (never pass pinch to remote)
  { gameMode: false, eligible: false, stageTransitionHandled: false, isFloating: undefined, atBaseScale: undefined, immersiveFullscreen: undefined, direction: undefined, crossedThreshold: undefined, action: 'pass-through-local-zoom' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'expand', crossedThreshold: true, action: 'enter-immersive-fullscreen' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: true, atBaseScale: undefined, immersiveFullscreen: undefined, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: false, immersiveFullscreen: undefined, direction: undefined, crossedThreshold: undefined, action: 'pass-through-local-zoom' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'expand', crossedThreshold: true, action: 'enter-immersive-fullscreen' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'expand', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'shrink', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: false, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: true, action: 'exit-immersive-fullscreen' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'shrink', crossedThreshold: false, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'neutral', crossedThreshold: undefined, action: 'hold-until-threshold' },
  { gameMode: false, eligible: true, stageTransitionHandled: false, isFloating: false, atBaseScale: true, immersiveFullscreen: true, direction: 'expand', crossedThreshold: undefined, action: 'pass-through-local-zoom' },
]);

export interface PinchFullscreenModeTransitionInput {
  readonly gameMode: boolean;
  readonly eligible: boolean;
  readonly stageTransitionHandled: boolean;
  readonly isFloating: boolean;
  readonly immersiveFullscreen: boolean;
  readonly startScale: number;
  readonly currentScale: number;
  readonly scaleRatio: number;
}

export const PINCH_FULLSCREEN_MODE_TRANSITION_CHIPS: CompositeChip<
  readonly PinchFullscreenModeTransitionRow[],
  PinchFullscreenModeTransitionInput,
  PinchFullscreenModeAction
> = bindTypedChips(
  'remote_window_surface.pinch_fullscreen_mode.chips',
  'pinch_fullscreen_facts',
  'pinch_fullscreen_action',
  [
    chip(
      'classify_pinch_fullscreen_mode',
      'pinch_fullscreen_facts',
      'classified_pinch_fullscreen_mode',
      'Pure',
      (_table: readonly PinchFullscreenModeTransitionRow[], input: PinchFullscreenModeTransitionInput) => {
        const direction: WorkspacePinchDirection =
          input.scaleRatio > 1 ? 'expand' : input.scaleRatio < 1 ? 'shrink' : 'neutral';
        const crossedThreshold =
          (direction === 'expand' && input.scaleRatio >= WORKSPACE_PINCH_EXPAND_RATIO)
          || (direction === 'shrink' && input.scaleRatio <= WORKSPACE_PINCH_RESTORE_RATIO);
        return {
          gameMode: input.gameMode,
          eligible: input.eligible,
          stageTransitionHandled: input.stageTransitionHandled,
          isFloating: input.isFloating,
          atBaseScale:
            input.startScale <= WORKSPACE_PINCH_BASE_SCALE_EPSILON
            && input.currentScale <= WORKSPACE_PINCH_BASE_SCALE_EPSILON,
          immersiveFullscreen: input.immersiveFullscreen,
          direction,
          crossedThreshold,
        };
      },
    ),
    chip(
      'decide_pinch_fullscreen_mode',
      'classified_pinch_fullscreen_mode',
      'pinch_fullscreen_action',
      'Pure',
      (
        table: readonly PinchFullscreenModeTransitionRow[],
        f: {
          gameMode: boolean;
          eligible: boolean;
          stageTransitionHandled: boolean;
          isFloating: boolean;
          atBaseScale: boolean;
          immersiveFullscreen: boolean;
          direction: WorkspacePinchDirection;
          crossedThreshold: boolean;
        },
      ): PinchFullscreenModeAction =>
        decideRow(
          table,
          (r) =>
            (r.gameMode === undefined || r.gameMode === f.gameMode)
            && (r.eligible === undefined || r.eligible === f.eligible)
            && (r.stageTransitionHandled === undefined || r.stageTransitionHandled === f.stageTransitionHandled)
            && (r.isFloating === undefined || r.isFloating === f.isFloating)
            && (r.atBaseScale === undefined || r.atBaseScale === f.atBaseScale)
            && (r.immersiveFullscreen === undefined || r.immersiveFullscreen === f.immersiveFullscreen)
            && (r.direction === undefined || r.direction === f.direction)
            && (r.crossedThreshold === undefined || r.crossedThreshold === f.crossedThreshold),
        ).action,
    ),
  ],
);

export const decidePinchFullscreenModeTransition = (
  input: PinchFullscreenModeTransitionInput,
  table: readonly PinchFullscreenModeTransitionRow[] = PINCH_FULLSCREEN_MODE_TRANSITION_TABLE,
): PinchFullscreenModeAction => PINCH_FULLSCREEN_MODE_TRANSITION_CHIPS.run(table, input);

export type SurfaceLongPressAction =
  | 'ignore'
  | 'start-touch-drag-select'
  | 'start-virtual-mouse-drag-select';

export interface SurfaceLongPressActionRow {
  readonly blocked: boolean;
  readonly inputMode: 'touch' | 'mouse' | undefined;
  readonly eligibleTouchPending: boolean | undefined;
  readonly eligibleTouchPan: boolean | undefined;
  readonly eligibleVirtualMouse: boolean | undefined;
  readonly action: SurfaceLongPressAction;
}

// @table:decisions module=remote_window_surface_input_policy object=RemoteWindowSurfaceLongPressPolicy
export const SURFACE_LONG_PRESS_ACTION_TABLE: readonly SurfaceLongPressActionRow[] = Object.freeze([
  { blocked: true, inputMode: undefined, eligibleTouchPending: undefined, eligibleTouchPan: undefined, eligibleVirtualMouse: undefined, action: 'ignore' },
  { blocked: false, inputMode: 'mouse', eligibleTouchPending: undefined, eligibleTouchPan: undefined, eligibleVirtualMouse: true, action: 'start-virtual-mouse-drag-select' },
  { blocked: false, inputMode: 'mouse', eligibleTouchPending: undefined, eligibleTouchPan: undefined, eligibleVirtualMouse: false, action: 'ignore' },
  { blocked: false, inputMode: 'touch', eligibleTouchPending: true, eligibleTouchPan: undefined, eligibleVirtualMouse: undefined, action: 'start-touch-drag-select' },
  { blocked: false, inputMode: 'touch', eligibleTouchPending: false, eligibleTouchPan: true, eligibleVirtualMouse: undefined, action: 'start-touch-drag-select' },
  { blocked: false, inputMode: 'touch', eligibleTouchPending: false, eligibleTouchPan: false, eligibleVirtualMouse: undefined, action: 'ignore' },
]);

export interface SurfaceLongPressActionInput {
  readonly adjusting: boolean;
  readonly activePointerCount: number;
  readonly inputMode: 'touch' | 'mouse';
  readonly gestureMode: string | null;
  readonly suppressTap: boolean;
  readonly panMoved: boolean;
  readonly hasVirtualMouseGesture: boolean;
  readonly virtualMouseMoved: boolean;
  readonly virtualMouseDraggingSelection: boolean;
}

export const SURFACE_LONG_PRESS_ACTION_CHIPS: CompositeChip<
  readonly SurfaceLongPressActionRow[],
  SurfaceLongPressActionInput,
  SurfaceLongPressAction
> = bindTypedChips(
  'remote_window_surface.long_press_action.chips',
  'surface_long_press_facts',
  'surface_long_press_action',
  [
    chip(
      'classify_surface_long_press',
      'surface_long_press_facts',
      'classified_surface_long_press',
      'Pure',
      (_table: readonly SurfaceLongPressActionRow[], input: SurfaceLongPressActionInput) => ({
        blocked: input.adjusting || input.activePointerCount > 1,
        inputMode: input.inputMode,
        eligibleTouchPending: input.gestureMode === 'actionPending' && !input.suppressTap,
        eligibleTouchPan: input.gestureMode === 'pan' && !input.panMoved,
        eligibleVirtualMouse:
          input.hasVirtualMouseGesture
          && !input.virtualMouseMoved
          && !input.virtualMouseDraggingSelection,
      }),
    ),
    chip(
      'decide_surface_long_press',
      'classified_surface_long_press',
      'surface_long_press_action',
      'Pure',
      (
        table: readonly SurfaceLongPressActionRow[],
        f: {
          blocked: boolean;
          inputMode: 'touch' | 'mouse';
          eligibleTouchPending: boolean;
          eligibleTouchPan: boolean;
          eligibleVirtualMouse: boolean;
        },
      ): SurfaceLongPressAction =>
        decideRow(
          table,
          (r) =>
            r.blocked === f.blocked
            && (r.inputMode === undefined || r.inputMode === f.inputMode)
            && (r.eligibleTouchPending === undefined || r.eligibleTouchPending === f.eligibleTouchPending)
            && (r.eligibleTouchPan === undefined || r.eligibleTouchPan === f.eligibleTouchPan)
            && (r.eligibleVirtualMouse === undefined || r.eligibleVirtualMouse === f.eligibleVirtualMouse),
        ).action,
    ),
  ],
);

export const decideSurfaceLongPressAction = (
  input: SurfaceLongPressActionInput,
  table: readonly SurfaceLongPressActionRow[] = SURFACE_LONG_PRESS_ACTION_TABLE,
): SurfaceLongPressAction => SURFACE_LONG_PRESS_ACTION_CHIPS.run(table, input);
