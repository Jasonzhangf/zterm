import { bindTypedChips, chip, decideRow, type CompositeChip } from '@zterm/shared';

// 1. Terminal Mirror-Fixed Scale & Offset Bounds (4-Slot CompositeChip)
export type TerminalMirrorFixedBoundsMode =
  | 'non-mirror-fixed-identity' | 'unmeasured-surface-identity'
  | 'wide-grid-ratio-min-scale' | 'narrow-grid-autofit-clamped-min-scale';

export interface TerminalMirrorFixedBoundsRow {
  readonly isMirrorFixed: boolean;
  readonly hasPositiveGeometry: boolean | undefined;
  readonly ratioLessThanOne: boolean | undefined;
  readonly mode: TerminalMirrorFixedBoundsMode;
}

// @table:decisions module=terminal_view_policy object=TerminalMirrorFixedScaleBounds
export const TERMINAL_MIRROR_FIXED_BOUNDS_TABLE: readonly TerminalMirrorFixedBoundsRow[] = Object.freeze([
  { isMirrorFixed: false, hasPositiveGeometry: undefined, ratioLessThanOne: undefined, mode: 'non-mirror-fixed-identity' },
  { isMirrorFixed: true, hasPositiveGeometry: false, ratioLessThanOne: undefined, mode: 'unmeasured-surface-identity' },
  { isMirrorFixed: true, hasPositiveGeometry: true, ratioLessThanOne: true, mode: 'wide-grid-ratio-min-scale' },
  { isMirrorFixed: true, hasPositiveGeometry: true, ratioLessThanOne: false, mode: 'narrow-grid-autofit-clamped-min-scale' },
]);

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

export const TERMINAL_MIRROR_FIXED_BOUNDS_CHIPS: CompositeChip<
  readonly TerminalMirrorFixedBoundsRow[],
  TerminalMirrorFixedBoundsInput,
  TerminalMirrorFixedBoundsOutput
> = bindTypedChips('terminal_view.mirror_fixed_bounds.chips', 'mirror_fixed_bounds_input', 'mirror_fixed_bounds_plan', [
  chip<readonly TerminalMirrorFixedBoundsRow[], TerminalMirrorFixedBoundsInput, {
    readonly isMirrorFixed: boolean;
    readonly hasPositiveGeometry: boolean;
    readonly ratio: number;
    readonly viewportClientWidthPx: number;
    readonly logicalWidthPx: number;
  }>(
    'classify_mirror_fixed_geometry', 'mirror_fixed_bounds_input', 'mirror_fixed_geometry_facts', 'Pure',
    (_table, input) => {
      const hasPositiveGeometry = input.viewportClientWidthPx > 0 && input.logicalWidthPx > 0;
      return {
        isMirrorFixed: input.widthMode === 'mirror-fixed',
        hasPositiveGeometry,
        ratio: hasPositiveGeometry ? input.viewportClientWidthPx / input.logicalWidthPx : 1,
        viewportClientWidthPx: input.viewportClientWidthPx,
        logicalWidthPx: input.logicalWidthPx,
      };
    },
  ),
  chip<readonly TerminalMirrorFixedBoundsRow[], {
    readonly isMirrorFixed: boolean;
    readonly hasPositiveGeometry: boolean;
    readonly ratio: number;
    readonly viewportClientWidthPx: number;
    readonly logicalWidthPx: number;
  }, TerminalMirrorFixedBoundsOutput>(
    'project_mirror_fixed_bounds', 'mirror_fixed_geometry_facts', 'mirror_fixed_bounds_plan', 'Pure',
    (table, facts) => {
      const ratioLessThanOne = facts.ratio < 1;
      const row = decideRow(table, (c) =>
        c.isMirrorFixed === facts.isMirrorFixed
        && (c.hasPositiveGeometry === undefined || c.hasPositiveGeometry === facts.hasPositiveGeometry)
        && (c.ratioLessThanOne === undefined || c.ratioLessThanOne === ratioLessThanOne),
      );
      const autoFitScale =
        row.mode === 'non-mirror-fixed-identity' || row.mode === 'unmeasured-surface-identity'
          ? 1
          : Math.min(2, Math.max(1, facts.ratio));
      const minScale =
        row.mode === 'wide-grid-ratio-min-scale'
          ? facts.ratio
          : row.mode === 'narrow-grid-autofit-clamped-min-scale'
            ? 0.4 / autoFitScale
            : 1;
      return {
        mode: row.mode,
        autoFitScale,
        minScale,
        maxHorizontalOffsetPx: Math.max(0, Math.round(facts.logicalWidthPx - facts.viewportClientWidthPx / Math.max(0.01, autoFitScale))),
      };
    },
  ),
]);

export function decideTerminalMirrorFixedScaleBounds(input: TerminalMirrorFixedBoundsInput): TerminalMirrorFixedBoundsOutput {
  return TERMINAL_MIRROR_FIXED_BOUNDS_CHIPS.run(TERMINAL_MIRROR_FIXED_BOUNDS_TABLE, input);
}

// 2. Terminal Follow-Mode Scroll Guard Policy (4-Slot CompositeChip)
export type TerminalFollowScrollGuardAction =
  | 'pass-reading-mode' | 'clear-layout-drift-and-realign' | 'realign-pending-drift-target'
  | 'realign-pending-viewport-drift' | 'hold-unchanged-drift-guard' | 'cancel-broken-drift-guard'
  | 'consume-ignored-programmatic-scroll' | 'realign-non-upward-off-bottom' | 'pass-to-scroll-observer';

export interface TerminalFollowScrollGuardRow {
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
}

// @table:decisions module=terminal_view_policy object=TerminalFollowScrollGuardPolicy
export const TERMINAL_FOLLOW_SCROLL_GUARD_TABLE: readonly TerminalFollowScrollGuardRow[] = Object.freeze([
  { isReadingMode: true, hasRecentLayoutChange: undefined, hasPendingDriftWithTarget: undefined, hasPendingViewportRealign: undefined, hasPendingDriftGuard: undefined, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: undefined, shouldRealignOffBottomNonUpward: undefined, action: 'pass-reading-mode', handled: false },
  { isReadingMode: false, hasRecentLayoutChange: true, hasPendingDriftWithTarget: undefined, hasPendingViewportRealign: undefined, hasPendingDriftGuard: undefined, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: undefined, shouldRealignOffBottomNonUpward: undefined, action: 'clear-layout-drift-and-realign', handled: true },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: true, hasPendingViewportRealign: undefined, hasPendingDriftGuard: undefined, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: undefined, shouldRealignOffBottomNonUpward: undefined, action: 'realign-pending-drift-target', handled: true },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: false, hasPendingViewportRealign: true, hasPendingDriftGuard: undefined, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: undefined, shouldRealignOffBottomNonUpward: undefined, action: 'realign-pending-viewport-drift', handled: true },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: false, hasPendingViewportRealign: false, hasPendingDriftGuard: true, scrollTopUnchanged: true, ignoredProgrammaticScroll: undefined, shouldRealignOffBottomNonUpward: undefined, action: 'hold-unchanged-drift-guard', handled: true },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: false, hasPendingViewportRealign: false, hasPendingDriftGuard: true, scrollTopUnchanged: false, ignoredProgrammaticScroll: undefined, shouldRealignOffBottomNonUpward: undefined, action: 'cancel-broken-drift-guard', handled: false },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: false, hasPendingViewportRealign: false, hasPendingDriftGuard: false, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: true, shouldRealignOffBottomNonUpward: undefined, action: 'consume-ignored-programmatic-scroll', handled: true },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: false, hasPendingViewportRealign: false, hasPendingDriftGuard: false, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: false, shouldRealignOffBottomNonUpward: true, action: 'realign-non-upward-off-bottom', handled: true },
  { isReadingMode: false, hasRecentLayoutChange: false, hasPendingDriftWithTarget: false, hasPendingViewportRealign: false, hasPendingDriftGuard: false, scrollTopUnchanged: undefined, ignoredProgrammaticScroll: false, shouldRealignOffBottomNonUpward: false, action: 'pass-to-scroll-observer', handled: false },
]);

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
  readonly TerminalFollowScrollGuardRow[],
  TerminalFollowScrollGuardInput,
  TerminalFollowScrollGuardOutput
> = bindTypedChips('terminal_view.follow_scroll_guard.chips', 'follow_scroll_guard_input', 'follow_scroll_guard_plan', [
  chip<readonly TerminalFollowScrollGuardRow[], TerminalFollowScrollGuardInput, {
    readonly isReadingMode: boolean;
    readonly hasRecentLayoutChange: boolean;
    readonly hasPendingDriftWithTarget: boolean;
    readonly hasPendingViewportRealign: boolean;
    readonly hasPendingDriftGuard: boolean;
    readonly scrollTopUnchanged: boolean;
    readonly ignoredProgrammaticScroll: boolean;
    readonly shouldRealignOffBottomNonUpward: boolean;
    readonly pendingBottomTarget: number | null;
  }>(
    'classify_follow_scroll_guard_facts', 'follow_scroll_guard_input', 'follow_scroll_guard_facts', 'Pure',
    (_table, input) => {
      const hasPendingDriftWithTarget = input.hasPendingDriftGuard && input.pendingBottomTarget !== null;
      const earlyHandled =
        input.isReadingMode || input.hasRecentLayoutChange || hasPendingDriftWithTarget || input.hasPendingViewportRealign || input.hasPendingDriftGuard;
      const ignoredProgrammaticScroll = earlyHandled ? false : input.consumeIgnoredProgrammaticScroll();
      const observedScrollTop = Math.max(0, input.hostScrollTop);
      const upwardAwayFromSettledBottom = observedScrollTop < input.lastSettledScrollTop - 1;
      return {
        isReadingMode: input.isReadingMode,
        hasRecentLayoutChange: input.hasRecentLayoutChange,
        hasPendingDriftWithTarget,
        hasPendingViewportRealign: input.hasPendingViewportRealign,
        hasPendingDriftGuard: input.hasPendingDriftGuard,
        scrollTopUnchanged: Math.abs(input.hostScrollTop - input.lastSettledScrollTop) <= 1,
        ignoredProgrammaticScroll,
        shouldRealignOffBottomNonUpward: !upwardAwayFromSettledBottom && !input.isStillAtBottom,
        pendingBottomTarget: input.pendingBottomTarget,
      };
    },
  ),
  chip<readonly TerminalFollowScrollGuardRow[], {
    readonly isReadingMode: boolean;
    readonly hasRecentLayoutChange: boolean;
    readonly hasPendingDriftWithTarget: boolean;
    readonly hasPendingViewportRealign: boolean;
    readonly hasPendingDriftGuard: boolean;
    readonly scrollTopUnchanged: boolean;
    readonly ignoredProgrammaticScroll: boolean;
    readonly shouldRealignOffBottomNonUpward: boolean;
    readonly pendingBottomTarget: number | null;
  }, TerminalFollowScrollGuardOutput>(
    'decide_follow_scroll_guard_action', 'follow_scroll_guard_facts', 'follow_scroll_guard_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.isReadingMode === facts.isReadingMode
        && (c.hasRecentLayoutChange === undefined || c.hasRecentLayoutChange === facts.hasRecentLayoutChange)
        && (c.hasPendingDriftWithTarget === undefined || c.hasPendingDriftWithTarget === facts.hasPendingDriftWithTarget)
        && (c.hasPendingViewportRealign === undefined || c.hasPendingViewportRealign === facts.hasPendingViewportRealign)
        && (c.hasPendingDriftGuard === undefined || c.hasPendingDriftGuard === facts.hasPendingDriftGuard)
        && (c.scrollTopUnchanged === undefined || c.scrollTopUnchanged === facts.scrollTopUnchanged)
        && (c.ignoredProgrammaticScroll === undefined || c.ignoredProgrammaticScroll === facts.ignoredProgrammaticScroll)
        && (c.shouldRealignOffBottomNonUpward === undefined || c.shouldRealignOffBottomNonUpward === facts.shouldRealignOffBottomNonUpward),
      );
      return { action: row.action, handled: row.handled, pendingBottomTarget: facts.pendingBottomTarget };
    },
  ),
]);

export function decideTerminalFollowScrollGuard(input: TerminalFollowScrollGuardInput): TerminalFollowScrollGuardOutput {
  return TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS.run(TERMINAL_FOLLOW_SCROLL_GUARD_TABLE, input);
}

// 3. Terminal Surface Click Disposition (direct decideRow)
export type TerminalSurfaceClickAction =
  | 'ignore-missing-session' | 'ignore-preview-projection'
  | 'align-follow-and-focus-dom' | 'align-follow-and-activate-input';

export interface TerminalSurfaceClickRow {
  readonly hasSession: boolean;
  readonly previewProjection: boolean | undefined;
  readonly allowDomFocus: boolean | undefined;
  readonly action: TerminalSurfaceClickAction;
}

// @table:decisions module=terminal_view_policy object=TerminalSurfaceClickDisposition
export const TERMINAL_SURFACE_CLICK_TABLE: readonly TerminalSurfaceClickRow[] = Object.freeze([
  { hasSession: false, previewProjection: undefined, allowDomFocus: undefined, action: 'ignore-missing-session' },
  { hasSession: true, previewProjection: true, allowDomFocus: undefined, action: 'ignore-preview-projection' },
  { hasSession: true, previewProjection: false, allowDomFocus: true, action: 'align-follow-and-focus-dom' },
  { hasSession: true, previewProjection: false, allowDomFocus: false, action: 'align-follow-and-activate-input' },
]);

export interface TerminalSurfaceClickInput {
  readonly sessionId: string | null;
  readonly previewProjection: boolean;
  readonly allowDomFocus: boolean;
}

export function decideTerminalSurfaceClickDisposition(input: TerminalSurfaceClickInput): TerminalSurfaceClickAction {
  const hasSession = Boolean(input.sessionId);
  return decideRow(TERMINAL_SURFACE_CLICK_TABLE, (r) =>
    r.hasSession === hasSession
    && (r.previewProjection === undefined || r.previewProjection === input.previewProjection)
    && (r.allowDomFocus === undefined || r.allowDomFocus === input.allowDomFocus),
  ).action;
}

// 4. Terminal Surface Layer CSS Projection (4-Slot CompositeChip)
export type TerminalSurfaceTouchActionMode =
  | 'mirror-fixed-gesture-capture' | 'copy-mode-vertical-pan' | 'default-native-scroll';

export interface TerminalSurfaceLayerStyleRow {
  readonly isMirrorFixed: boolean;
  readonly copyModeActive: boolean;
  readonly mode: TerminalSurfaceTouchActionMode;
  readonly touchAction: 'none' | 'pan-y' | 'auto';
}

// @table:decisions module=terminal_view_policy object=TerminalSurfaceLayerStylePlan
export const TERMINAL_SURFACE_LAYER_STYLE_TABLE: readonly TerminalSurfaceLayerStyleRow[] = Object.freeze([
  { isMirrorFixed: true, copyModeActive: false, mode: 'mirror-fixed-gesture-capture', touchAction: 'none' },
  { isMirrorFixed: true, copyModeActive: true, mode: 'copy-mode-vertical-pan', touchAction: 'pan-y' },
  { isMirrorFixed: false, copyModeActive: true, mode: 'copy-mode-vertical-pan', touchAction: 'pan-y' },
  { isMirrorFixed: false, copyModeActive: false, mode: 'default-native-scroll', touchAction: 'auto' },
]);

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
  readonly TerminalSurfaceLayerStyleRow[],
  TerminalSurfaceLayerStyleInput,
  TerminalSurfaceLayerStyleOutput
> = bindTypedChips('terminal_view.surface_layer_style.chips', 'surface_layer_style_input', 'surface_layer_style_plan', [
  chip<readonly TerminalSurfaceLayerStyleRow[], TerminalSurfaceLayerStyleInput, {
    readonly isMirrorFixed: boolean;
    readonly copyModeActive: boolean;
    readonly visualScaleValue: number;
    readonly horizontalShiftPx: number;
  }>(
    'classify_surface_layer_facts', 'surface_layer_style_input', 'surface_layer_facts', 'Pure',
    (_table, input) => ({
      isMirrorFixed: input.widthMode === 'mirror-fixed',
      copyModeActive: input.copyModeActive,
      visualScaleValue: input.visualScaleValue,
      horizontalShiftPx: input.horizontalShiftPx,
    }),
  ),
  chip<readonly TerminalSurfaceLayerStyleRow[], {
    readonly isMirrorFixed: boolean;
    readonly copyModeActive: boolean;
    readonly visualScaleValue: number;
    readonly horizontalShiftPx: number;
  }, TerminalSurfaceLayerStyleOutput>(
    'project_surface_layer_css', 'surface_layer_facts', 'surface_layer_style_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) => c.isMirrorFixed === facts.isMirrorFixed && c.copyModeActive === facts.copyModeActive);
      const scaledZoom = facts.isMirrorFixed && Math.abs(facts.visualScaleValue - 1) > 0.001;
      const shiftedGrid = facts.isMirrorFixed && facts.horizontalShiftPx !== 0;
      return {
        mode: row.mode,
        touchAction: row.touchAction,
        zoomCssValue: scaledZoom ? String(facts.visualScaleValue) : '1',
        zoomWillChange: scaledZoom ? 'transform' : undefined,
        gridTransform: shiftedGrid ? `translateX(-${facts.horizontalShiftPx}px)` : undefined,
        gridWillChange: shiftedGrid ? 'transform' : undefined,
      };
    },
  ),
]);

export function decideTerminalSurfaceLayerStyle(input: TerminalSurfaceLayerStyleInput): TerminalSurfaceLayerStyleOutput {
  return TERMINAL_SURFACE_LAYER_STYLE_CHIPS.run(TERMINAL_SURFACE_LAYER_STYLE_TABLE, input);
}

// 5. Terminal Follow Scroll Target Resolution Policy (4-Slot CompositeChip for TerminalView.tsx)
export type TerminalFollowScrollTargetMode = 'cancel-no-host' | 'dom-scroll-bottom' | 'logical-render-bottom';

export interface TerminalFollowScrollTargetRow {
  readonly hasHost: boolean;
  readonly isMirrorFixedZoomed: boolean | undefined;
  readonly zoomScaleThreshold: number;
  readonly targetMode: TerminalFollowScrollTargetMode;
}

// @table:decisions module=terminal_view_policy object=TerminalFollowScrollTargetPolicy
export const TERMINAL_FOLLOW_SCROLL_TARGET_TABLE: readonly TerminalFollowScrollTargetRow[] = Object.freeze([
  { hasHost: false, isMirrorFixedZoomed: undefined, zoomScaleThreshold: 1, targetMode: 'cancel-no-host' },
  { hasHost: true, isMirrorFixedZoomed: true, zoomScaleThreshold: 1, targetMode: 'dom-scroll-bottom' },
  { hasHost: true, isMirrorFixedZoomed: false, zoomScaleThreshold: 1, targetMode: 'logical-render-bottom' },
]);

export interface TerminalFollowScrollTargetInput {
  readonly hasHost: boolean;
  readonly widthMode: string;
  readonly mirrorFixedVisualScale: number;
  readonly domScrollHeight: number;
  readonly domClientHeight: number;
  readonly logicalScrollTop: number;
}

export interface TerminalFollowScrollTargetOutput {
  readonly targetMode: TerminalFollowScrollTargetMode;
  readonly resolvedScrollTop: number;
}

export const TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS: CompositeChip<
  readonly TerminalFollowScrollTargetRow[],
  TerminalFollowScrollTargetInput,
  TerminalFollowScrollTargetOutput
> = bindTypedChips('terminal_view.follow_scroll_target.chips', 'follow_scroll_target_input', 'follow_scroll_target_plan', [
  chip<readonly TerminalFollowScrollTargetRow[], TerminalFollowScrollTargetInput, {
    readonly hasHost: boolean;
    readonly isMirrorFixedZoomed: boolean;
    readonly domBottomScrollTop: number;
    readonly logicalScrollTop: number;
  }>(
    'classify_follow_scroll_target_facts', 'follow_scroll_target_input', 'follow_scroll_target_facts', 'Pure',
    (table, input) => {
      const threshold = table[0]?.zoomScaleThreshold ?? 1;
      return {
        hasHost: input.hasHost,
        isMirrorFixedZoomed: input.widthMode === 'mirror-fixed' && input.mirrorFixedVisualScale > threshold,
        domBottomScrollTop: Math.max(0, input.domScrollHeight - input.domClientHeight),
        logicalScrollTop: input.logicalScrollTop,
      };
    },
  ),
  chip<readonly TerminalFollowScrollTargetRow[], {
    readonly hasHost: boolean;
    readonly isMirrorFixedZoomed: boolean;
    readonly domBottomScrollTop: number;
    readonly logicalScrollTop: number;
  }, TerminalFollowScrollTargetOutput>(
    'decide_follow_scroll_target_plan', 'follow_scroll_target_facts', 'follow_scroll_target_plan', 'Pure',
    (table, facts) => {
      const row = decideRow(table, (c) =>
        c.hasHost === facts.hasHost
        && (c.isMirrorFixedZoomed === undefined || c.isMirrorFixedZoomed === facts.isMirrorFixedZoomed),
      );
      return {
        targetMode: row.targetMode,
        resolvedScrollTop:
          row.targetMode === 'dom-scroll-bottom'
            ? facts.domBottomScrollTop
            : row.targetMode === 'logical-render-bottom'
              ? facts.logicalScrollTop
              : 0,
      };
    },
  ),
]);
