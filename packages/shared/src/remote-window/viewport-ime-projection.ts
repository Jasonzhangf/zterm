// @policy-pep
/**
 * Single canonical `@zterm/shared` entrypoint for keyboard viewport projection
 * and remote-window IME lift / clamp / auto-pan planning.
 *
 * All policy rules, cap ratios, physical-px normalization, remaining-overlay
 * selection, tap-anchor freshness handling, and auto-pan action selection
 * execute inside Rust WASM (`zterm-network::viewport_zoom_pan`).
 */

import { evalNetworkWasm } from './zterm-network-wasm';

export const REMOTE_WINDOW_TAP_ANCHOR_FRESHNESS_MS = 4000;

export type RemoteWindowTapAnchor =
  | number
  | { readonly normalizedY: number; readonly atMs: number }
  | null;

export interface KeyboardViewportProjectionInput {
  readonly reportedKeyboardInsetPx: number;
  readonly devicePixelRatio: number;
  readonly layoutViewportWidth: number;
  readonly stableLayoutViewportHeight: number;
  readonly currentLayoutViewportHeight: number;
  readonly rawShellHeight: number;
  readonly visualViewportHeight: number;
  readonly visualViewportOffsetTop: number;
  readonly hasVisualViewport: boolean;
  readonly isAndroid: boolean;
  readonly terminalKeyboardRequested: boolean;
  readonly viewportAlreadyResizedOverride?: boolean | null;
}

export type KeyboardShellHeightSource = 'stable-pre-ime' | 'current-layout';

export interface KeyboardViewportProjectionOutcome {
  readonly normalizedInsetPx: number;
  readonly keyboardOcclusionPx: number;
  readonly actualLayoutShrinkPx: number;
  readonly viewportAlreadyResized: boolean;
  readonly keyboardLiftPx: number;
  readonly shellHeight: number;
  readonly orientationViewportHeight: number;
  readonly isLandscape: boolean;
  readonly keepPreImeHeight: boolean;
  readonly heightSource: KeyboardShellHeightSource;
  readonly syncStableHeight: boolean;
  readonly imeActive: boolean;
}

export type RemoteWindowImeLiftAction =
  | 'skip'
  | 'reset-pan-y'
  | 'preserve-manual-pan-y'
  | 'apply-auto-pan';

export interface RemoteWindowImeLiftInput {
  readonly baseSurfaceHeight: number;
  readonly baseSurfaceClipHeight?: number;
  readonly currentSurfaceHeight: number;
  readonly baseRectTop: number;
  readonly baseRectHeight: number;
  readonly bottomInsetPx: number;
  readonly bottomChromeInsetPx: number;
  readonly keyboardOcclusionPx: number;
  readonly quickBarHeightPx: number;
  readonly extraBottomDockHeightPx: number;
  readonly persistentBottomDockReservePx: number;
  readonly tapAnchor?: RemoteWindowTapAnchor;
  readonly nowMs?: number;
  readonly tapFreshnessWindowMs?: number;
  readonly hasPrevAutoPan: boolean;
  readonly currentPanY: number;
  readonly prevAutoPanY: number;
  readonly widthFit: boolean;
  readonly fullscreenTargetLocked: boolean;
}

export interface RemoteWindowImeLiftPlan {
  readonly imeActive: boolean;
  readonly osAlreadyShrankWithoutLift: boolean;
  readonly keyboardLiftPx: number;
  readonly effectiveKeyboardOcclusionPx: number;
  readonly shrunkByOsPx: number;
  readonly remainingKeyboardOverlayPx: number;
  readonly safeQuickBarHeightPx: number;
  readonly totalLiftPx: number;
  readonly visibleBottomPx: number;
  readonly overlapPx: number;
  readonly effectiveLiftAllowancePx: number;
  readonly clampKeyboardAllowancePx: number;
  readonly action: RemoteWindowImeLiftAction;
  readonly requestedPanY: number;
  readonly manualPanActive: boolean;
}

interface NormalizedTapAnchor {
  readonly hasTapAnchor: boolean;
  readonly tapNormalizedY: number;
  readonly tapAgeMs: number;
}

function normalizeTapAnchor(anchor: RemoteWindowTapAnchor | undefined, nowMs: number): NormalizedTapAnchor {
  const isNumber = typeof anchor === 'number' && Number.isFinite(anchor);
  const isObj = typeof anchor === 'object' && anchor !== null && Number.isFinite(anchor.normalizedY);
  const rawY = isNumber ? anchor : (isObj ? anchor.normalizedY : 1);
  const clampedY = Math.max(0, Math.min(1, rawY));
  const ageMs = isObj && Number.isFinite(anchor.atMs)
    ? Math.max(0, nowMs - anchor.atMs)
    : -1;
  return {
    hasTapAnchor: isNumber || isObj,
    tapNormalizedY: clampedY,
    tapAgeMs: ageMs,
  };
}

export function resolveKeyboardViewportProjection(
  input: KeyboardViewportProjectionInput,
): KeyboardViewportProjectionOutcome {
  return evalNetworkWasm<KeyboardViewportProjectionInput, KeyboardViewportProjectionOutcome>(
    'viewport_keyboard_projection',
    {
      ...input,
      viewportAlreadyResizedOverride:
        typeof input.viewportAlreadyResizedOverride === 'boolean'
          ? input.viewportAlreadyResizedOverride
          : null,
    },
  );
}

export function resolveRemoteWindowImeLiftPlan(
  input: RemoteWindowImeLiftInput,
): RemoteWindowImeLiftPlan {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs)
    ? input.nowMs
    : Date.now();
  const anchor = normalizeTapAnchor(input.tapAnchor, nowMs);
  return evalNetworkWasm<Record<string, unknown>, RemoteWindowImeLiftPlan>(
    'viewport_ime_lift_plan',
    {
      baseSurfaceHeight: input.baseSurfaceHeight,
      baseSurfaceClipHeight: input.baseSurfaceClipHeight ?? 0,
      currentSurfaceHeight: input.currentSurfaceHeight,
      baseRectTop: input.baseRectTop,
      baseRectHeight: input.baseRectHeight,
      bottomInsetPx: input.bottomInsetPx,
      bottomChromeInsetPx: input.bottomChromeInsetPx,
      keyboardOcclusionPx: input.keyboardOcclusionPx,
      quickBarHeightPx: input.quickBarHeightPx,
      extraBottomDockHeightPx: input.extraBottomDockHeightPx,
      persistentBottomDockReservePx: input.persistentBottomDockReservePx,
      hasTapAnchor: anchor.hasTapAnchor,
      tapNormalizedY: anchor.tapNormalizedY,
      tapAgeMs: anchor.tapAgeMs,
      tapFreshnessWindowMs: input.tapFreshnessWindowMs ?? REMOTE_WINDOW_TAP_ANCHOR_FRESHNESS_MS,
      hasPrevAutoPan: input.hasPrevAutoPan,
      currentPanY: input.currentPanY,
      prevAutoPanY: input.prevAutoPanY,
      widthFit: input.widthFit,
      fullscreenTargetLocked: input.fullscreenTargetLocked,
    },
  );
}

export function resolveRemoteWindowImeActive(input: {
  readonly keyboardOcclusionPx?: number;
  readonly bottomInsetPx?: number;
  readonly bottomChromeInsetPx?: number;
}): boolean {
  return resolveRemoteWindowImeLiftPlan({
    baseSurfaceHeight: 0,
    currentSurfaceHeight: 0,
    baseRectTop: 0,
    baseRectHeight: 0,
    bottomInsetPx: input.bottomInsetPx ?? 0,
    bottomChromeInsetPx: input.bottomChromeInsetPx ?? 0,
    keyboardOcclusionPx: input.keyboardOcclusionPx ?? 0,
    quickBarHeightPx: 0,
    extraBottomDockHeightPx: 0,
    persistentBottomDockReservePx: 0,
    hasPrevAutoPan: false,
    currentPanY: 0,
    prevAutoPanY: 0,
    widthFit: false,
    fullscreenTargetLocked: false,
  }).imeActive;
}

export function isRemoteWindowTapAnchorFresh(
  anchor: RemoteWindowTapAnchor | undefined,
  nowMs: number = Date.now(),
  freshnessWindowMs: number = REMOTE_WINDOW_TAP_ANCHOR_FRESHNESS_MS,
): boolean {
  const norm = normalizeTapAnchor(anchor, nowMs);
  return norm.hasTapAnchor && (norm.tapAgeMs < 0 || norm.tapAgeMs <= freshnessWindowMs);
}
