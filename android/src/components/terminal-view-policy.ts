import { TERMINAL_MIRROR_FIXED_BOUNDS_TABLE, TERMINAL_FOLLOW_SCROLL_GUARD_TABLE, TERMINAL_SURFACE_CLICK_TABLE, TERMINAL_SURFACE_LAYER_STYLE_TABLE, TERMINAL_FOLLOW_SCROLL_TARGET_TABLE } from './terminal-view-policy.tables.generated';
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


export interface TerminalFollowScrollGuardInput {
  readonly isReadingMode: boolean;
  readonly hasRecentLayoutChange: boolean;
  readonly hasPendingDriftGuard: boolean;
  readonly pendingBottomTarget: number | null;
  readonly hasPendingViewportRealign: boolean;
  readonly hostScrollTop: number;
  readonly lastSettledScrollTop: number;
  readonly consumeIgnoredProgrammaticScroll: { (): boolean };
  readonly isStillAtBottom: boolean;
}

export interface TerminalFollowScrollGuardOutput {
  readonly action: TerminalFollowScrollGuardAction;
  readonly handled: boolean;
  readonly pendingBottomTarget: number | null;
}

function resolveIgnoredProgrammaticScroll(
  earlyHandled: boolean,
  consumeIgnoredProgrammaticScroll: { (): boolean },
): boolean {
  const table: Record<'true' | 'false', { (): boolean }> = {
    true: function returnFalse() { return false; },
    false: consumeIgnoredProgrammaticScroll,
  };
  return table[String(earlyHandled) as 'true' | 'false']();
}

export const TERMINAL_FOLLOW_SCROLL_GUARD_CHIPS: WasmTerminalChip<readonly TerminalFollowScrollGuardRow[], TerminalFollowScrollGuardInput, TerminalFollowScrollGuardOutput> = {
  run(table, input) {
    const earlyHandled =
      input.isReadingMode
      || input.hasRecentLayoutChange
      || (input.hasPendingDriftGuard && input.pendingBottomTarget !== null)
      || input.hasPendingViewportRealign
      || input.hasPendingDriftGuard;
    const ignoredProgrammaticScroll = resolveIgnoredProgrammaticScroll(
      earlyHandled,
      input.consumeIgnoredProgrammaticScroll,
    );
    return evalNetworkWasm<
      { table: readonly TerminalFollowScrollGuardRow[]; input: TerminalFollowScrollGuardInput & { readonly ignoredProgrammaticScroll: boolean } },
      TerminalFollowScrollGuardOutput
    >('android_terminal_terminal_view_follow_scroll_guard', {
      table,
      input: { ...input, ignoredProgrammaticScroll },
    });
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

export { TERMINAL_MIRROR_FIXED_BOUNDS_TABLE, TERMINAL_FOLLOW_SCROLL_GUARD_TABLE, TERMINAL_SURFACE_CLICK_TABLE, TERMINAL_SURFACE_LAYER_STYLE_TABLE, TERMINAL_FOLLOW_SCROLL_TARGET_TABLE };
