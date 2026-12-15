import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Terminal Mirror-Fixed Scale & Offset Bounds (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TerminalMirrorFixedBoundsMode =
  | 'non-mirror-fixed-identity'
  | 'unmeasured-surface-identity'
  | 'wide-grid-ratio-min-scale'
  | 'narrow-grid-autofit-clamped-min-scale';

type TerminalMirrorFixedBoundsRow = {
  readonly isMirrorFixed: boolean;
  readonly hasPositiveGeometry: boolean | undefined;
  readonly ratioLessThanOne: boolean | undefined;
  readonly mode: TerminalMirrorFixedBoundsMode;
};

// @table:decisions module=terminal_view_chips object=TerminalMirrorFixedScaleBounds
export const TERMINAL_MIRROR_FIXED_BOUNDS_TABLE: readonly TerminalMirrorFixedBoundsRow[] = [
  {
    isMirrorFixed: false,
    hasPositiveGeometry: undefined,
    ratioLessThanOne: undefined,
    mode: 'non-mirror-fixed-identity',
  },
  {
    isMirrorFixed: true,
    hasPositiveGeometry: false,
    ratioLessThanOne: undefined,
    mode: 'unmeasured-surface-identity',
  },
  {
    isMirrorFixed: true,
    hasPositiveGeometry: true,
    ratioLessThanOne: true,
    mode: 'wide-grid-ratio-min-scale',
  },
  {
    isMirrorFixed: true,
    hasPositiveGeometry: true,
    ratioLessThanOne: false,
    mode: 'narrow-grid-autofit-clamped-min-scale',
  },
];

export interface TerminalMirrorFixedBoundsInput {
  readonly widthMode: string;
  readonly viewportClientWidthPx: number;
  readonly logicalWidthPx: number;
}

export interface TerminalMirrorFixedBoundsOutput {
  readonly mode: TerminalMirrorFixedBoundsMode;
  readonly autoFitScale: number;
  readonly minScale: number;
  readonly maxHorizontalOffsetPx: number;
}

export const TERMINAL_MIRROR_FIXED_SCALE_BOUNDS_CHIPS: CompositeChip<
  undefined,
  TerminalMirrorFixedBoundsInput,
  TerminalMirrorFixedBoundsOutput
> = bindTypedChips(
  'terminal_view.mirror_fixed_scale_bounds.chips',
  'terminal_surface_width_geometry',
  'terminal_mirror_fixed_scale_bounds',
  [
    chip<
      undefined,
      TerminalMirrorFixedBoundsInput,
      {
        readonly isMirrorFixed: boolean;
        readonly hasPositiveGeometry: boolean;
        readonly ratio: number;
        readonly viewportClientWidthPx: number;
        readonly logicalWidthPx: number;
      }
    >(
      'compute_mirror_fixed_width_ratio',
      'terminal_surface_width_geometry',
      'normalized_mirror_fixed_geometry_facts',
      'Pure',
      (_ctx, input) => {
        const hasPositiveGeometry =
          input.viewportClientWidthPx > 0 && input.logicalWidthPx > 0;
        return {
          isMirrorFixed: input.widthMode === 'mirror-fixed',
          hasPositiveGeometry,
          ratio: hasPositiveGeometry
            ? input.viewportClientWidthPx / input.logicalWidthPx
            : 1,
          viewportClientWidthPx: input.viewportClientWidthPx,
          logicalWidthPx: input.logicalWidthPx,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly isMirrorFixed: boolean;
        readonly hasPositiveGeometry: boolean;
        readonly ratio: number;
        readonly viewportClientWidthPx: number;
        readonly logicalWidthPx: number;
      },
      TerminalMirrorFixedBoundsOutput
    >(
      'decide_mirror_fixed_scale_and_offset_bounds',
      'normalized_mirror_fixed_geometry_facts',
      'terminal_mirror_fixed_scale_bounds',
      'Pure',
      (_ctx, facts) => {
        const ratioLessThanOne = facts.ratio < 1;
        const row = decideRow(
          TERMINAL_MIRROR_FIXED_BOUNDS_TABLE,
          (candidate) =>
            candidate.isMirrorFixed === facts.isMirrorFixed
            && (
              candidate.hasPositiveGeometry === undefined
              || candidate.hasPositiveGeometry === facts.hasPositiveGeometry
            )
            && (
              candidate.ratioLessThanOne === undefined
              || candidate.ratioLessThanOne === ratioLessThanOne
            ),
        );
        const autoFitScale =
          row.mode === 'non-mirror-fixed-identity'
          || row.mode === 'unmeasured-surface-identity'
            ? 1
            : Math.min(2, Math.max(1, facts.ratio));
        const minScale =
          row.mode === 'wide-grid-ratio-min-scale'
            ? facts.ratio
            : row.mode === 'narrow-grid-autofit-clamped-min-scale'
              ? 0.4 / autoFitScale
              : 1;
        const maxHorizontalOffsetPx = Math.max(
          0,
          Math.round(
            facts.logicalWidthPx
              - facts.viewportClientWidthPx / Math.max(0.01, autoFitScale),
          ),
        );
        return {
          mode: row.mode,
          autoFitScale,
          minScale,
          maxHorizontalOffsetPx,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Terminal Follow-Mode Scroll Guard Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TerminalFollowScrollGuardAction =
  | 'pass-reading-mode'
  | 'clear-layout-drift-and-realign'
  | 'realign-pending-drift-target'
  | 'realign-pending-viewport-drift'
  | 'hold-unchanged-drift-guard'
  | 'cancel-broken-drift-guard'
  | 'consume-ignored-programmatic-scroll'
  | 'realign-non-upward-off-bottom'
  | 'pass-to-scroll-observer';

type TerminalFollowScrollGuardRow = {
  readonly isReadingMode: boolean;
  readonly hasRecentLayoutChange: boolean | undefined;
  readonly hasPendingDriftWithTarget: boolean | undefined;
  readonly hasPendingViewportRealign: boolean | undefined;
  readonly hasPendingDriftGuard: boolean | undefined;
  readonly scrollTopUnchanged: boolean | undefined;
  readonly ignoredProgrammaticScroll: boolean | undefined;
  readonly shouldRealignOffBottomNonUpward: boolean | undefined;
  readonly action: TerminalFollowScrollGuardAction;
  readonly handled: boolean;
};

// @table:decisions module=terminal_view_chips object=TerminalFollowScrollGuardPolicy
export const TERMINAL_FOLLOW_SCROLL_GUARD_TABLE: readonly TerminalFollowScrollGuardRow[] = [
  {
    isReadingMode: true,
    hasRecentLayoutChange: undefined,
    hasPendingDriftWithTarget: undefined,
    hasPendingViewportRealign: undefined,
    hasPendingDriftGuard: undefined,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: undefined,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'pass-reading-mode',
    handled: false,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: true,
    hasPendingDriftWithTarget: undefined,
    hasPendingViewportRealign: undefined,
    hasPendingDriftGuard: undefined,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: undefined,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'clear-layout-drift-and-realign',
    handled: true,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: true,
    hasPendingViewportRealign: undefined,
    hasPendingDriftGuard: undefined,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: undefined,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'realign-pending-drift-target',
    handled: true,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: false,
    hasPendingViewportRealign: true,
    hasPendingDriftGuard: undefined,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: undefined,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'realign-pending-viewport-drift',
    handled: true,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: false,
    hasPendingViewportRealign: false,
    hasPendingDriftGuard: true,
    scrollTopUnchanged: true,
    ignoredProgrammaticScroll: undefined,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'hold-unchanged-drift-guard',
    handled: true,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: false,
    hasPendingViewportRealign: false,
    hasPendingDriftGuard: true,
    scrollTopUnchanged: false,
    ignoredProgrammaticScroll: undefined,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'cancel-broken-drift-guard',
    handled: false,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: false,
    hasPendingViewportRealign: false,
    hasPendingDriftGuard: false,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: true,
    shouldRealignOffBottomNonUpward: undefined,
    action: 'consume-ignored-programmatic-scroll',
    handled: true,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: false,
    hasPendingViewportRealign: false,
    hasPendingDriftGuard: false,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: false,
    shouldRealignOffBottomNonUpward: true,
    action: 'realign-non-upward-off-bottom',
    handled: true,
  },
  {
    isReadingMode: false,
    hasRecentLayoutChange: false,
    hasPendingDriftWithTarget: false,
    hasPendingViewportRealign: false,
    hasPendingDriftGuard: false,
    scrollTopUnchanged: undefined,
    ignoredProgrammaticScroll: false,
    shouldRealignOffBottomNonUpward: false,
    action: 'pass-to-scroll-observer',
    handled: false,
  },
];

export interface TerminalFollowScrollGuardInput {
  readonly isReadingMode: boolean;
  readonly hasRecentLayoutChange: boolean;
  readonly hasPendingDriftGuard: boolean;
  readonly pendingBottomTarget: number | null;
  readonly hasPendingViewportRealign: boolean;
  readonly hostScrollTop: number;
  readonly lastSettledScrollTop: number;
  readonly consumeIgnoredProgrammaticScroll: () => boolean;
  readonly isStillAtBottom: boolean;
}

export interface TerminalFollowScrollGuardOutput {
  readonly action: TerminalFollowScrollGuardAction;
  readonly handled: boolean;
  readonly pendingBottomTarget: number | null;
}

export const TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS: CompositeChip<
  undefined,
  TerminalFollowScrollGuardInput,
  TerminalFollowScrollGuardOutput
> = bindTypedChips(
  'terminal_view.follow_scroll_guard.chips',
  'follow_scroll_guard_context',
  'follow_scroll_guard_decision',
  [
    chip<
      undefined,
      TerminalFollowScrollGuardInput,
      {
        readonly isReadingMode: boolean;
        readonly hasRecentLayoutChange: boolean;
        readonly hasPendingDriftWithTarget: boolean;
        readonly hasPendingViewportRealign: boolean;
        readonly hasPendingDriftGuard: boolean;
        readonly scrollTopUnchanged: boolean;
        readonly ignoredProgrammaticScroll: boolean;
        readonly shouldRealignOffBottomNonUpward: boolean;
        readonly pendingBottomTarget: number | null;
      }
    >(
      'evaluate_follow_scroll_guard_predicates',
      'follow_scroll_guard_context',
      'normalized_follow_scroll_guard_facts',
      'Pure',
      (_ctx, input) => {
        const hasPendingDriftWithTarget =
          input.hasPendingDriftGuard && input.pendingBottomTarget !== null;
        const earlyHandled =
          input.isReadingMode
          || input.hasRecentLayoutChange
          || hasPendingDriftWithTarget
          || input.hasPendingViewportRealign
          || input.hasPendingDriftGuard;
        const ignoredProgrammaticScroll = earlyHandled
          ? false
          : input.consumeIgnoredProgrammaticScroll();
        const observedScrollTop = Math.max(0, input.hostScrollTop);
        const upwardAwayFromSettledBottom =
          observedScrollTop < input.lastSettledScrollTop - 1;
        return {
          isReadingMode: input.isReadingMode,
          hasRecentLayoutChange: input.hasRecentLayoutChange,
          hasPendingDriftWithTarget,
          hasPendingViewportRealign: input.hasPendingViewportRealign,
          hasPendingDriftGuard: input.hasPendingDriftGuard,
          scrollTopUnchanged:
            Math.abs(input.hostScrollTop - input.lastSettledScrollTop) <= 1,
          ignoredProgrammaticScroll,
          shouldRealignOffBottomNonUpward:
            !upwardAwayFromSettledBottom && !input.isStillAtBottom,
          pendingBottomTarget: input.pendingBottomTarget,
        };
      },
    ),
    chip<
      undefined,
      {
        readonly isReadingMode: boolean;
        readonly hasRecentLayoutChange: boolean;
        readonly hasPendingDriftWithTarget: boolean;
        readonly hasPendingViewportRealign: boolean;
        readonly hasPendingDriftGuard: boolean;
        readonly scrollTopUnchanged: boolean;
        readonly ignoredProgrammaticScroll: boolean;
        readonly shouldRealignOffBottomNonUpward: boolean;
        readonly pendingBottomTarget: number | null;
      },
      TerminalFollowScrollGuardOutput
    >(
      'decide_follow_scroll_guard_action',
      'normalized_follow_scroll_guard_facts',
      'follow_scroll_guard_decision',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          TERMINAL_FOLLOW_SCROLL_GUARD_TABLE,
          (candidate) =>
            candidate.isReadingMode === facts.isReadingMode
            && (
              candidate.hasRecentLayoutChange === undefined
              || candidate.hasRecentLayoutChange === facts.hasRecentLayoutChange
            )
            && (
              candidate.hasPendingDriftWithTarget === undefined
              || candidate.hasPendingDriftWithTarget === facts.hasPendingDriftWithTarget
            )
            && (
              candidate.hasPendingViewportRealign === undefined
              || candidate.hasPendingViewportRealign === facts.hasPendingViewportRealign
            )
            && (
              candidate.hasPendingDriftGuard === undefined
              || candidate.hasPendingDriftGuard === facts.hasPendingDriftGuard
            )
            && (
              candidate.scrollTopUnchanged === undefined
              || candidate.scrollTopUnchanged === facts.scrollTopUnchanged
            )
            && (
              candidate.ignoredProgrammaticScroll === undefined
              || candidate.ignoredProgrammaticScroll === facts.ignoredProgrammaticScroll
            )
            && (
              candidate.shouldRealignOffBottomNonUpward === undefined
              || candidate.shouldRealignOffBottomNonUpward === facts.shouldRealignOffBottomNonUpward
            ),
        );
        return {
          action: row.action,
          handled: row.handled,
          pendingBottomTarget: facts.pendingBottomTarget,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Terminal Surface Click Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TerminalSurfaceClickAction =
  | 'ignore-missing-session'
  | 'ignore-preview-projection'
  | 'align-follow-and-focus-dom'
  | 'align-follow-and-activate-input';

type TerminalSurfaceClickRow = {
  readonly hasSession: boolean;
  readonly previewProjection: boolean | undefined;
  readonly allowDomFocus: boolean | undefined;
  readonly action: TerminalSurfaceClickAction;
};

// @table:decisions module=terminal_view_chips object=TerminalSurfaceClickDisposition
export const TERMINAL_SURFACE_CLICK_TABLE: readonly TerminalSurfaceClickRow[] = [
  {
    hasSession: false,
    previewProjection: undefined,
    allowDomFocus: undefined,
    action: 'ignore-missing-session',
  },
  {
    hasSession: true,
    previewProjection: true,
    allowDomFocus: undefined,
    action: 'ignore-preview-projection',
  },
  {
    hasSession: true,
    previewProjection: false,
    allowDomFocus: true,
    action: 'align-follow-and-focus-dom',
  },
  {
    hasSession: true,
    previewProjection: false,
    allowDomFocus: false,
    action: 'align-follow-and-activate-input',
  },
];

export interface TerminalSurfaceClickInput {
  readonly sessionId: string | null;
  readonly previewProjection: boolean;
  readonly allowDomFocus: boolean;
}

export const TERMINAL_SURFACE_CLICK_DISPOSITION_CHIPS: CompositeChip<
  undefined,
  TerminalSurfaceClickInput,
  TerminalSurfaceClickAction
> = bindTypedChips(
  'terminal_view.surface_click_disposition.chips',
  'terminal_surface_click_context',
  'terminal_surface_click_action',
  [
    chip<
      undefined,
      TerminalSurfaceClickInput,
      {
        readonly hasSession: boolean;
        readonly previewProjection: boolean;
        readonly allowDomFocus: boolean;
      }
    >(
      'inspect_surface_click_session_and_projection',
      'terminal_surface_click_context',
      'normalized_surface_click_facts',
      'Pure',
      (_ctx, input) => ({
        hasSession: Boolean(input.sessionId),
        previewProjection: input.previewProjection,
        allowDomFocus: input.allowDomFocus,
      }),
    ),
    chip<
      undefined,
      {
        readonly hasSession: boolean;
        readonly previewProjection: boolean;
        readonly allowDomFocus: boolean;
      },
      TerminalSurfaceClickAction
    >(
      'decide_surface_click_disposition',
      'normalized_surface_click_facts',
      'terminal_surface_click_action',
      'Pure',
      (_ctx, facts) =>
        decideRow(
          TERMINAL_SURFACE_CLICK_TABLE,
          (row) =>
            row.hasSession === facts.hasSession
            && (
              row.previewProjection === undefined
              || row.previewProjection === facts.previewProjection
            )
            && (
              row.allowDomFocus === undefined
              || row.allowDomFocus === facts.allowDomFocus
            ),
        ).action,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Terminal Surface Layer CSS Projection (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type TerminalSurfaceTouchActionMode =
  | 'mirror-fixed-gesture-capture'
  | 'copy-mode-vertical-pan'
  | 'default-native-scroll';

type TerminalSurfaceLayerStyleRow = {
  readonly isMirrorFixed: boolean;
  readonly copyModeActive: boolean;
  readonly mode: TerminalSurfaceTouchActionMode;
  readonly touchAction: 'none' | 'pan-y' | 'auto';
};

// @table:decisions module=terminal_view_chips object=TerminalSurfaceLayerStylePlan
export const TERMINAL_SURFACE_LAYER_STYLE_TABLE: readonly TerminalSurfaceLayerStyleRow[] = [
  {
    isMirrorFixed: true,
    copyModeActive: false,
    mode: 'mirror-fixed-gesture-capture',
    touchAction: 'none',
  },
  {
    isMirrorFixed: true,
    copyModeActive: true,
    mode: 'copy-mode-vertical-pan',
    touchAction: 'pan-y',
  },
  {
    isMirrorFixed: false,
    copyModeActive: true,
    mode: 'copy-mode-vertical-pan',
    touchAction: 'pan-y',
  },
  {
    isMirrorFixed: false,
    copyModeActive: false,
    mode: 'default-native-scroll',
    touchAction: 'auto',
  },
];

export interface TerminalSurfaceLayerStyleInput {
  readonly widthMode: string;
  readonly copyModeActive: boolean;
  readonly visualScaleValue: number;
  readonly horizontalShiftPx: number;
}

export interface TerminalSurfaceLayerStyleOutput {
  readonly mode: TerminalSurfaceTouchActionMode;
  readonly touchAction: 'none' | 'pan-y' | 'auto';
  readonly zoomCssValue: string;
  readonly zoomWillChange: 'transform' | undefined;
  readonly gridTransform: string | undefined;
  readonly gridWillChange: 'transform' | undefined;
}

export const TERMINAL_SURFACE_LAYER_STYLE_CHIPS: CompositeChip<
  undefined,
  TerminalSurfaceLayerStyleInput,
  TerminalSurfaceLayerStyleOutput
> = bindTypedChips(
  'terminal_view.surface_layer_style.chips',
  'terminal_surface_layer_props',
  'terminal_surface_layer_style_plan',
  [
    chip<
      undefined,
      TerminalSurfaceLayerStyleInput,
      {
        readonly isMirrorFixed: boolean;
        readonly copyModeActive: boolean;
        readonly visualScaleValue: number;
        readonly horizontalShiftPx: number;
      }
    >(
      'normalize_surface_layer_style_facts',
      'terminal_surface_layer_props',
      'normalized_surface_layer_facts',
      'Pure',
      (_ctx, input) => ({
        isMirrorFixed: input.widthMode === 'mirror-fixed',
        copyModeActive: input.copyModeActive,
        visualScaleValue: input.visualScaleValue,
        horizontalShiftPx: input.horizontalShiftPx,
      }),
    ),
    chip<
      undefined,
      {
        readonly isMirrorFixed: boolean;
        readonly copyModeActive: boolean;
        readonly visualScaleValue: number;
        readonly horizontalShiftPx: number;
      },
      TerminalSurfaceLayerStyleOutput
    >(
      'decide_surface_layer_css_projection',
      'normalized_surface_layer_facts',
      'terminal_surface_layer_style_plan',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          TERMINAL_SURFACE_LAYER_STYLE_TABLE,
          (candidate) =>
            candidate.isMirrorFixed === facts.isMirrorFixed
            && candidate.copyModeActive === facts.copyModeActive,
        );
        const scaledZoom =
          facts.isMirrorFixed && Math.abs(facts.visualScaleValue - 1) > 0.001;
        const shiftedGrid = facts.isMirrorFixed && facts.horizontalShiftPx !== 0;
        return {
          mode: row.mode,
          touchAction: row.touchAction,
          zoomCssValue: scaledZoom ? String(facts.visualScaleValue) : '1',
          zoomWillChange: scaledZoom ? 'transform' : undefined,
          gridTransform: shiftedGrid
            ? `translateX(-${facts.horizontalShiftPx}px)`
            : undefined,
          gridWillChange: shiftedGrid ? 'transform' : undefined,
        };
      },
    ),
  ],
);
