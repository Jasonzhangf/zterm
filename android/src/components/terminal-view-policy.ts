// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  evalNetworkWasm,
} from '@zterm/shared';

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

export const TERMINAL_MIRROR_FIXED_BOUNDS_CHIPS: WasmTerminalChip<readonly TerminalMirrorFixedBoundsRow[], TerminalMirrorFixedBoundsInput, TerminalMirrorFixedBoundsOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalMirrorFixedBoundsRow[]; input: TerminalMirrorFixedBoundsInput }, TerminalMirrorFixedBoundsOutput>('android_terminal_terminal_view_mirror_fixed_bounds', { table: table, input: input });
  },
};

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

export const TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS: WasmTerminalChip<readonly TerminalFollowScrollGuardRow[], TerminalFollowScrollGuardInput, TerminalFollowScrollGuardOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalFollowScrollGuardRow[]; input: TerminalFollowScrollGuardInput }, TerminalFollowScrollGuardOutput>('android_terminal_terminal_view_follow_scroll_guard', { table: table, input: (() => { const earlyHandled = input.isReadingMode || input.hasRecentLayoutChange || (input.hasPendingDriftGuard && input.pendingBottomTarget !== null) || input.hasPendingViewportRealign || input.hasPendingDriftGuard; const ignoredProgrammaticScroll = earlyHandled ? false : input.consumeIgnoredProgrammaticScroll(); return { ...input, ignoredProgrammaticScroll }; })() });
  },
};

export function decideTerminalFollowScrollGuard(input: TerminalFollowScrollGuardInput): TerminalFollowScrollGuardOutput {
  return TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS.run(TERMINAL_FOLLOW_SCROLL_GUARD_TABLE, input);
}

// 3. Terminal Surface Click Disposition (direct decideWorkspaceExact)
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
  return decideWorkspaceExact(TERMINAL_SURFACE_CLICK_TABLE, {
    hasSession,
    previewProjection: input.previewProjection,
    allowDomFocus: input.allowDomFocus,
  }).action;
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

export const TERMINAL_SURFACE_LAYER_STYLE_CHIPS: WasmTerminalChip<readonly TerminalSurfaceLayerStyleRow[], TerminalSurfaceLayerStyleInput, TerminalSurfaceLayerStyleOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalSurfaceLayerStyleRow[]; input: TerminalSurfaceLayerStyleInput }, TerminalSurfaceLayerStyleOutput>('android_terminal_terminal_view_surface_layer_style', { table: table, input: input });
  },
};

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

export const TERMINAL_FOLLOW_SCROLL_TARGET_CHIPS: WasmTerminalChip<readonly TerminalFollowScrollTargetRow[], TerminalFollowScrollTargetInput, TerminalFollowScrollTargetOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TerminalFollowScrollTargetRow[]; input: TerminalFollowScrollTargetInput }, TerminalFollowScrollTargetOutput>('android_terminal_terminal_view_follow_scroll_target', { table: table, input: input });
  },
};

interface WasmTerminalChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
