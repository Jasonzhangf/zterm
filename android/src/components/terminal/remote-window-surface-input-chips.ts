import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { getRemoteWindowSourceRect } from '../../lib/remote-window-video-quality';
import type { SurfaceTouchMode } from './useRemoteWindowTouchMode';
import {
  REMOTE_WINDOW_DOUBLE_TAP_MS,
  REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX,
} from './remote-window-overlay-constants';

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

export const SURFACE_LONG_PRESS_MODE_TABLE = Object.freeze({
  actionPending: 'actionPending',
  pan: 'pan',
} as const);

export const BROWSER_PINCH_PAGE_ZOOM_TABLE = Object.freeze({
  in: { key: '+', code: 'Equal', shiftKey: true },
  out: { key: '-', code: 'Minus', shiftKey: false },
} as const);

// ---------------------------------------------------------------------------
// 1. Surface Source Rect & Atlas Crop Projection (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SurfaceSourceRectProjectionMode =
  | 'single-window-source'
  | 'dual-stream-focus-window-bounds'
  | 'single-stream-atlas-focus-slot'
  | 'composite-overview-canvas';

type SurfaceSourceRectRow = {
  readonly hasCompositeLayout: boolean;
  readonly hasFocusedSlot: boolean | undefined;
  readonly hasDualStreamWindowRect: boolean | undefined;
  readonly mode: SurfaceSourceRectProjectionMode;
};

// @table:decisions module=remote_window_surface_input_chips object=RemoteWindowSurfaceSourceProjection
export const SURFACE_SOURCE_RECT_TABLE: readonly SurfaceSourceRectRow[] = [
  {
    hasCompositeLayout: false,
    hasFocusedSlot: undefined,
    hasDualStreamWindowRect: undefined,
    mode: 'single-window-source',
  },
  {
    hasCompositeLayout: true,
    hasFocusedSlot: true,
    hasDualStreamWindowRect: true,
    mode: 'dual-stream-focus-window-bounds',
  },
  {
    hasCompositeLayout: true,
    hasFocusedSlot: true,
    hasDualStreamWindowRect: false,
    mode: 'single-stream-atlas-focus-slot',
  },
  {
    hasCompositeLayout: true,
    hasFocusedSlot: false,
    hasDualStreamWindowRect: undefined,
    mode: 'composite-overview-canvas',
  },
];

export interface SurfaceSourceRectInput {
  readonly target: RemoteWindowStreamTargetManifest;
  readonly compositeLayout: CompositeCanvasLayout | null;
  readonly focusedWindowSlot: CompositeWindowSlot | null;
  readonly hasOverviewMediaStream: boolean;
  readonly displaySourceSize: { readonly width: number; readonly height: number };
}

export interface SurfaceSourceRectOutput {
  readonly mode: SurfaceSourceRectProjectionMode;
  readonly sourceRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly atlasNormCrop: {
    readonly nx: number;
    readonly ny: number;
    readonly nw: number;
    readonly nh: number;
  } | null;
}

export const SURFACE_SOURCE_RECT_PROJECTION_CHIPS: CompositeChip<
  undefined,
  SurfaceSourceRectInput,
  SurfaceSourceRectOutput
> = bindTypedChips(
  'remote_window.surface_source_rect.chips',
  'surface_projection_context',
  'surface_source_rect_projection',
  [
    chip<
      undefined,
      SurfaceSourceRectInput,
      {
        readonly base: { x: number; y: number; width: number; height: number };
        readonly compositeLayout: CompositeCanvasLayout | null;
        readonly focusedWindowSlot: CompositeWindowSlot | null;
        readonly hasOverviewMediaStream: boolean;
        readonly dualStreamWindowRect: {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        } | null;
        readonly displaySourceSize: { readonly width: number; readonly height: number };
      }
    >(
      'extract_composite_and_dual_stream_bounds',
      'surface_projection_context',
      'extracted_surface_bounds_facts',
      'Pure',
      (_ctx, input) => {
        const base = getRemoteWindowSourceRect(input.target);
        let dualStreamWindowRect: {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        } | null = null;
        if (
          input.compositeLayout
          && input.focusedWindowSlot
          && input.hasOverviewMediaStream
        ) {
          const slotId = input.focusedWindowSlot.windowId;
          const compositeWindow = (input.target.compositeWindows ?? []).find(
            (item) => item.windowId === slotId,
          );
          const windowRect =
            compositeWindow?.windowBoundsTopLeftPx
            || (slotId === input.target.videoTarget.windowId
              ? input.target.videoTarget.windowBoundsTopLeftPx
              : null);
          if (windowRect) {
            dualStreamWindowRect = {
              x: windowRect.x,
              y: windowRect.y,
              width: windowRect.width,
              height: windowRect.height,
            };
          }
        }
        return {
          base,
          compositeLayout: input.compositeLayout,
          focusedWindowSlot: input.focusedWindowSlot,
          hasOverviewMediaStream: input.hasOverviewMediaStream,
          dualStreamWindowRect,
          displaySourceSize: input.displaySourceSize,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly base: { x: number; y: number; width: number; height: number };
        readonly compositeLayout: CompositeCanvasLayout | null;
        readonly focusedWindowSlot: CompositeWindowSlot | null;
        readonly hasOverviewMediaStream: boolean;
        readonly dualStreamWindowRect: {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        } | null;
        readonly displaySourceSize: { readonly width: number; readonly height: number };
      },
      SurfaceSourceRectOutput
    >(
      'decide_surface_source_rect_and_atlas_crop',
      'extracted_surface_bounds_facts',
      'surface_source_rect_projection',
      'Pure',
      (_ctx, facts) => {
        const hasCompositeLayout = Boolean(facts.compositeLayout);
        const hasFocusedSlot = Boolean(facts.focusedWindowSlot);
        const hasDualStreamWindowRect = Boolean(facts.dualStreamWindowRect);
        const row = decideRow(
          SURFACE_SOURCE_RECT_TABLE,
          (candidate) =>
            candidate.hasCompositeLayout === hasCompositeLayout
            && (
              candidate.hasFocusedSlot === undefined
              || candidate.hasFocusedSlot === hasFocusedSlot
            )
            && (
              candidate.hasDualStreamWindowRect === undefined
              || candidate.hasDualStreamWindowRect === hasDualStreamWindowRect
            ),
        );
        const slot = facts.focusedWindowSlot;
        const sourceRect =
          row.mode === 'dual-stream-focus-window-bounds' && facts.dualStreamWindowRect
            ? facts.dualStreamWindowRect
            : row.mode === 'single-stream-atlas-focus-slot' && slot
              ? {
                  x: facts.base.x + slot.offsetX,
                  y: facts.base.y + slot.offsetY,
                  width: slot.width,
                  height: slot.height,
                }
              : row.mode === 'composite-overview-canvas'
                ? {
                    x: facts.base.x,
                    y: facts.base.y,
                    width: facts.displaySourceSize.width,
                    height: facts.displaySourceSize.height,
                  }
                : facts.base;
        const layout = facts.compositeLayout;
        const atlasNormCrop =
          layout
          && slot
          && !facts.hasOverviewMediaStream
          && layout.canvasWidth > 0
          && layout.canvasHeight > 0
            ? {
                nx: slot.offsetX / layout.canvasWidth,
                ny: slot.offsetY / layout.canvasHeight,
                nw: slot.width / layout.canvasWidth,
                nh: slot.height / layout.canvasHeight,
              }
            : null;
        return {
          mode: row.mode,
          sourceRect,
          atlasNormCrop,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Surface Pinch Move Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SurfacePinchMoveDisposition =
  | 'ignore-browser-zoom-no-commit'
  | 'report-webpage-zoom-unsupported'
  | 'dispatch-browser-page-zoom-in'
  | 'dispatch-browser-page-zoom-out'
  | 'report-direct-touch-unsupported'
  | 'ignore-direct-touch-uncommitted'
  | 'abort-insufficient-pointers'
  | 'apply-anchored-viewport-scale'
  | 'apply-unanchored-viewport-scale';

type SurfacePinchMoveRow = {
  readonly isBrowserZoomMode: boolean;
  readonly canCommitBrowserZoom: boolean | undefined;
  readonly webpageZoomUnavailable: boolean | undefined;
  readonly zoomIn: boolean | undefined;
  readonly isDirectTouchMode: boolean | undefined;
  readonly commit: boolean | undefined;
  readonly hasTwoPointers: boolean | undefined;
  readonly canAnchorViewport: boolean | undefined;
  readonly disposition: SurfacePinchMoveDisposition;
};

// @table:decisions module=remote_window_surface_input_chips object=RemoteWindowSurfacePinchDisposition
export const SURFACE_PINCH_DISPOSITION_TABLE: readonly SurfacePinchMoveRow[] = [
  {
    isBrowserZoomMode: true,
    canCommitBrowserZoom: false,
    webpageZoomUnavailable: undefined,
    zoomIn: undefined,
    isDirectTouchMode: undefined,
    commit: undefined,
    hasTwoPointers: undefined,
    canAnchorViewport: undefined,
    disposition: 'ignore-browser-zoom-no-commit',
  },
  {
    isBrowserZoomMode: true,
    canCommitBrowserZoom: true,
    webpageZoomUnavailable: true,
    zoomIn: undefined,
    isDirectTouchMode: undefined,
    commit: undefined,
    hasTwoPointers: undefined,
    canAnchorViewport: undefined,
    disposition: 'report-webpage-zoom-unsupported',
  },
  {
    isBrowserZoomMode: true,
    canCommitBrowserZoom: true,
    webpageZoomUnavailable: false,
    zoomIn: true,
    isDirectTouchMode: undefined,
    commit: undefined,
    hasTwoPointers: undefined,
    canAnchorViewport: undefined,
    disposition: 'dispatch-browser-page-zoom-in',
  },
  {
    isBrowserZoomMode: true,
    canCommitBrowserZoom: true,
    webpageZoomUnavailable: false,
    zoomIn: false,
    isDirectTouchMode: undefined,
    commit: undefined,
    hasTwoPointers: undefined,
    canAnchorViewport: undefined,
    disposition: 'dispatch-browser-page-zoom-out',
  },
  {
    isBrowserZoomMode: false,
    canCommitBrowserZoom: undefined,
    webpageZoomUnavailable: undefined,
    zoomIn: undefined,
    isDirectTouchMode: true,
    commit: true,
    hasTwoPointers: undefined,
    canAnchorViewport: undefined,
    disposition: 'report-direct-touch-unsupported',
  },
  {
    isBrowserZoomMode: false,
    canCommitBrowserZoom: undefined,
    webpageZoomUnavailable: undefined,
    zoomIn: undefined,
    isDirectTouchMode: true,
    commit: false,
    hasTwoPointers: undefined,
    canAnchorViewport: undefined,
    disposition: 'ignore-direct-touch-uncommitted',
  },
  {
    isBrowserZoomMode: false,
    canCommitBrowserZoom: undefined,
    webpageZoomUnavailable: undefined,
    zoomIn: undefined,
    isDirectTouchMode: false,
    commit: undefined,
    hasTwoPointers: false,
    canAnchorViewport: undefined,
    disposition: 'abort-insufficient-pointers',
  },
  {
    isBrowserZoomMode: false,
    canCommitBrowserZoom: undefined,
    webpageZoomUnavailable: undefined,
    zoomIn: undefined,
    isDirectTouchMode: false,
    commit: undefined,
    hasTwoPointers: true,
    canAnchorViewport: true,
    disposition: 'apply-anchored-viewport-scale',
  },
  {
    isBrowserZoomMode: false,
    canCommitBrowserZoom: undefined,
    webpageZoomUnavailable: undefined,
    zoomIn: undefined,
    isDirectTouchMode: false,
    commit: undefined,
    hasTwoPointers: true,
    canAnchorViewport: false,
    disposition: 'apply-unanchored-viewport-scale',
  },
];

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

export const SURFACE_PINCH_DISPOSITION_CHIPS: CompositeChip<
  undefined,
  SurfacePinchDispositionInput,
  SurfacePinchMoveDisposition
> = bindTypedChips(
  'remote_window.surface_pinch_disposition.chips',
  'surface_pinch_move_context',
  'surface_pinch_move_disposition',
  [
    chip<
      undefined,
      SurfacePinchDispositionInput,
      {
        readonly isBrowserZoomMode: boolean;
        readonly canCommitBrowserZoom: boolean;
        readonly webpageZoomUnavailable: boolean;
        readonly zoomIn: boolean;
        readonly isDirectTouchMode: boolean;
        readonly commit: boolean;
        readonly hasTwoPointers: boolean;
        readonly canAnchorViewport: boolean;
      }
    >(
      'normalize_pinch_mode_and_surface_facts',
      'surface_pinch_move_context',
      'normalized_pinch_facts',
      'Pure',
      (_ctx, input) => ({
        isBrowserZoomMode:
          !input.adjusting
          && (input.browserPageZoomEnabled || input.webpageZoomUnavailable),
        canCommitBrowserZoom:
          input.commit
          && input.remoteWindowInteractionEnabled
          && input.scaleRatio !== 1,
        webpageZoomUnavailable: input.webpageZoomUnavailable,
        zoomIn: input.scaleRatio > 1,
        isDirectTouchMode: input.touchMode === 'direct',
        commit: input.commit,
        hasTwoPointers: input.activePointerCount >= 2,
        canAnchorViewport:
          input.isTargetLocked
          && input.remoteWindowInteractionEnabled
          && input.hasPositiveSurfaceRect,
      }),
    ),
    chip<
      undefined,
      {
        readonly isBrowserZoomMode: boolean;
        readonly canCommitBrowserZoom: boolean;
        readonly webpageZoomUnavailable: boolean;
        readonly zoomIn: boolean;
        readonly isDirectTouchMode: boolean;
        readonly commit: boolean;
        readonly hasTwoPointers: boolean;
        readonly canAnchorViewport: boolean;
      },
      SurfacePinchMoveDisposition
    >(
      'decide_surface_pinch_disposition',
      'normalized_pinch_facts',
      'surface_pinch_move_disposition',
      'Pure',
      (_ctx, facts) =>
        decideRow(
          SURFACE_PINCH_DISPOSITION_TABLE,
          (row) =>
            row.isBrowserZoomMode === facts.isBrowserZoomMode
            && (
              row.canCommitBrowserZoom === undefined
              || row.canCommitBrowserZoom === facts.canCommitBrowserZoom
            )
            && (
              row.webpageZoomUnavailable === undefined
              || row.webpageZoomUnavailable === facts.webpageZoomUnavailable
            )
            && (row.zoomIn === undefined || row.zoomIn === facts.zoomIn)
            && (
              row.isDirectTouchMode === undefined
              || row.isDirectTouchMode === facts.isDirectTouchMode
            )
            && (row.commit === undefined || row.commit === facts.commit)
            && (
              row.hasTwoPointers === undefined
              || row.hasTwoPointers === facts.hasTwoPointers
            )
            && (
              row.canAnchorViewport === undefined
              || row.canAnchorViewport === facts.canAnchorViewport
            ),
        ).disposition,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Classic Double-Tap Zoom Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type ClassicDoubleTapAction =
  | 'pass-through-remote-events'
  | 'record-first-tap-and-pass'
  | 'consume-double-tap-fullscreen-zoom'
  | 'consume-double-tap-non-fullscreen';

type ClassicDoubleTapRow = {
  readonly eligibleClassicTouchClick: boolean;
  readonly withinDoubleTapWindow: boolean | undefined;
  readonly isFullscreenMode: boolean | undefined;
  readonly action: ClassicDoubleTapAction;
};

// @table:decisions module=remote_window_surface_input_chips object=RemoteWindowClassicDoubleTapPolicy
export const SURFACE_CLASSIC_DOUBLE_TAP_TABLE: readonly ClassicDoubleTapRow[] = [
  {
    eligibleClassicTouchClick: false,
    withinDoubleTapWindow: undefined,
    isFullscreenMode: undefined,
    action: 'pass-through-remote-events',
  },
  {
    eligibleClassicTouchClick: true,
    withinDoubleTapWindow: false,
    isFullscreenMode: undefined,
    action: 'record-first-tap-and-pass',
  },
  {
    eligibleClassicTouchClick: true,
    withinDoubleTapWindow: true,
    isFullscreenMode: true,
    action: 'consume-double-tap-fullscreen-zoom',
  },
  {
    eligibleClassicTouchClick: true,
    withinDoubleTapWindow: true,
    isFullscreenMode: false,
    action: 'consume-double-tap-non-fullscreen',
  },
];

export interface ClassicDoubleTapInput {
  readonly isLeftClick: boolean;
  readonly isTargetLocked: boolean;
  readonly touchMode: SurfaceTouchMode;
  readonly pointerType: string;
  readonly isFullscreenMode: boolean;
  readonly nowMs: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly lastTap: {
    readonly atMs: number;
    readonly clientX: number;
    readonly clientY: number;
  } | null;
}

export const SURFACE_CLASSIC_DOUBLE_TAP_CHIPS: CompositeChip<
  undefined,
  ClassicDoubleTapInput,
  ClassicDoubleTapAction
> = bindTypedChips(
  'remote_window.surface_classic_double_tap.chips',
  'classic_tap_observation',
  'classic_double_tap_action',
  [
    chip<
      undefined,
      ClassicDoubleTapInput,
      {
        readonly eligibleClassicTouchClick: boolean;
        readonly withinDoubleTapWindow: boolean;
        readonly isFullscreenMode: boolean;
      }
    >(
      'evaluate_double_tap_slop_and_window',
      'classic_tap_observation',
      'normalized_double_tap_facts',
      'Pure',
      (_ctx, input) => {
        const eligibleClassicTouchClick =
          input.isLeftClick
          && input.isTargetLocked
          && input.touchMode === 'classic'
          && input.pointerType === 'touch';
        const withinDoubleTapWindow = Boolean(
          eligibleClassicTouchClick
          && input.lastTap
          && input.nowMs - input.lastTap.atMs <= REMOTE_WINDOW_DOUBLE_TAP_MS
          && Math.hypot(
            input.clientX - input.lastTap.clientX,
            input.clientY - input.lastTap.clientY,
          ) <= REMOTE_WINDOW_DOUBLE_TAP_SLOP_PX,
        );
        return {
          eligibleClassicTouchClick,
          withinDoubleTapWindow,
          isFullscreenMode: input.isFullscreenMode,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly eligibleClassicTouchClick: boolean;
        readonly withinDoubleTapWindow: boolean;
        readonly isFullscreenMode: boolean;
      },
      ClassicDoubleTapAction
    >(
      'decide_classic_double_tap_action',
      'normalized_double_tap_facts',
      'classic_double_tap_action',
      'Pure',
      (_ctx, facts) =>
        decideRow(
          SURFACE_CLASSIC_DOUBLE_TAP_TABLE,
          (row) =>
            row.eligibleClassicTouchClick === facts.eligibleClassicTouchClick
            && (
              row.withinDoubleTapWindow === undefined
              || row.withinDoubleTapWindow === facts.withinDoubleTapWindow
            )
            && (
              row.isFullscreenMode === undefined
              || row.isFullscreenMode === facts.isFullscreenMode
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Surface Wheel Event Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type SurfaceWheelRouteAction =
  | 'ignore-disabled-or-adjusting'
  | 'pan-split-scroll-surface'
  | 'forward-remote-pixel-scroll';

type SurfaceWheelRouteRow = {
  readonly activeForWheel: boolean;
  readonly shouldPanSplitSurface: boolean | undefined;
  readonly action: SurfaceWheelRouteAction;
};

// @table:decisions module=remote_window_surface_input_chips object=RemoteWindowSurfaceWheelRoute
export const SURFACE_WHEEL_ROUTE_TABLE: readonly SurfaceWheelRouteRow[] = [
  {
    activeForWheel: false,
    shouldPanSplitSurface: undefined,
    action: 'ignore-disabled-or-adjusting',
  },
  {
    activeForWheel: true,
    shouldPanSplitSurface: true,
    action: 'pan-split-scroll-surface',
  },
  {
    activeForWheel: true,
    shouldPanSplitSurface: false,
    action: 'forward-remote-pixel-scroll',
  },
];

export interface SurfaceWheelRouteInput {
  readonly remoteWindowInteractionEnabled: boolean;
  readonly adjusting: boolean;
  readonly splitClipHeight?: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}

export interface SurfaceWheelRouteOutput {
  readonly action: SurfaceWheelRouteAction;
  readonly splitPanDeltaY: number;
}

export const SURFACE_WHEEL_ROUTE_CHIPS: CompositeChip<
  undefined,
  SurfaceWheelRouteInput,
  SurfaceWheelRouteOutput
> = bindTypedChips(
  'remote_window.surface_wheel_route.chips',
  'surface_wheel_event_context',
  'surface_wheel_route_plan',
  [
    chip<
      undefined,
      SurfaceWheelRouteInput,
      {
        readonly activeForWheel: boolean;
        readonly shouldPanSplitSurface: boolean;
        readonly splitPanDeltaY: number;
      }
    >(
      'compute_split_surface_wheel_delta',
      'surface_wheel_event_context',
      'normalized_wheel_route_facts',
      'Pure',
      (_ctx, input) => {
        const hasSplitClip = typeof input.splitClipHeight === 'number';
        const unit =
          input.deltaMode === 2 && hasSplitClip
            ? input.splitClipHeight!
            : input.deltaMode === 1
              ? 16
              : 1;
        return {
          activeForWheel: input.remoteWindowInteractionEnabled && !input.adjusting,
          shouldPanSplitSurface: hasSplitClip && input.deltaY !== 0 && !input.ctrlKey,
          splitPanDeltaY: input.deltaY * unit,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly activeForWheel: boolean;
        readonly shouldPanSplitSurface: boolean;
        readonly splitPanDeltaY: number;
      },
      SurfaceWheelRouteOutput
    >(
      'decide_surface_wheel_route',
      'normalized_wheel_route_facts',
      'surface_wheel_route_plan',
      'Pure',
      (_ctx, facts) => ({
        action: decideRow(
          SURFACE_WHEEL_ROUTE_TABLE,
          (row) =>
            row.activeForWheel === facts.activeForWheel
            && (
              row.shouldPanSplitSurface === undefined
              || row.shouldPanSplitSurface === facts.shouldPanSplitSurface
            ),
        ).action,
        splitPanDeltaY: facts.splitPanDeltaY,
      }),
    ),
  ],
);
