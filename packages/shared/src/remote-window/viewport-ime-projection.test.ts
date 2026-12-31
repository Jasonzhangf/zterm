import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_TAP_ANCHOR_FRESHNESS_MS,
  isRemoteWindowTapAnchorFresh,
  resolveKeyboardViewportProjection,
  resolveRemoteWindowImeActive,
  resolveRemoteWindowImeLiftPlan,
} from '../index';

describe('viewport-ime-projection WASM single PDP', () => {
  it('protects stableLayoutViewportHeight on HarmonyOS (!isAndroid) while IME is active', () => {
    const out = resolveKeyboardViewportProjection({
      reportedKeyboardInsetPx: 320,
      devicePixelRatio: 3,
      layoutViewportWidth: 412,
      stableLayoutViewportHeight: 820,
      currentLayoutViewportHeight: 500,
      rawShellHeight: 500,
      visualViewportHeight: 500,
      visualViewportOffsetTop: 0,
      hasVisualViewport: true,
      isAndroid: false,
      terminalKeyboardRequested: true,
    });
    expect(out.keyboardOcclusionPx).toBe(320);
    expect(out.viewportAlreadyResized).toBe(true);
    expect(out.keyboardLiftPx).toBe(0);
    expect(out.syncStableHeight).toBe(false);
    expect(out.imeActive).toBe(true);
  });

  it('normalizes physical-pixel heights and caps unfolded foldable keyboards at 48%', () => {
    const physical = resolveKeyboardViewportProjection({
      reportedKeyboardInsetPx: 760,
      devicePixelRatio: 2,
      layoutViewportWidth: 393,
      stableLayoutViewportHeight: 900,
      currentLayoutViewportHeight: 900,
      rawShellHeight: 900,
      visualViewportHeight: 900,
      visualViewportOffsetTop: 0,
      hasVisualViewport: true,
      isAndroid: true,
      terminalKeyboardRequested: true,
    });
    expect(physical.normalizedInsetPx).toBe(380);
    expect(physical.keyboardLiftPx).toBe(380);

    const foldable = resolveKeyboardViewportProjection({
      reportedKeyboardInsetPx: 400,
      devicePixelRatio: 1,
      layoutViewportWidth: 780,
      stableLayoutViewportHeight: 740,
      currentLayoutViewportHeight: 740,
      rawShellHeight: 740,
      visualViewportHeight: 740,
      visualViewportOffsetTop: 0,
      hasVisualViewport: true,
      isAndroid: true,
      terminalKeyboardRequested: true,
      viewportAlreadyResizedOverride: false,
    });
    expect(foldable.keyboardOcclusionPx).toBe(355);
    expect(foldable.heightSource).toBe('stable-pre-ime');
  });

  it('lifts full overlap when folded portrait tap anchor is stale and keeps top visible on fresh upper tap', () => {
    const nowMs = 20_000;
    const stale = resolveRemoteWindowImeLiftPlan({
      baseSurfaceHeight: 580,
      currentSurfaceHeight: 260,
      baseRectTop: 0,
      baseRectHeight: 520,
      bottomInsetPx: 48,
      bottomChromeInsetPx: 48,
      keyboardOcclusionPx: 320,
      quickBarHeightPx: 56,
      extraBottomDockHeightPx: 56,
      persistentBottomDockReservePx: 56,
      tapAnchor: { normalizedY: 0.28, atMs: nowMs - REMOTE_WINDOW_TAP_ANCHOR_FRESHNESS_MS - 4000 },
      nowMs,
      hasPrevAutoPan: false,
      currentPanY: 0,
      prevAutoPanY: 0,
      widthFit: false,
      fullscreenTargetLocked: true,
    });
    expect(stale.imeActive).toBe(true);
    expect(stale.osAlreadyShrankWithoutLift).toBe(true);
    expect(stale.overlapPx).toBe(260);
    expect(stale.action).toBe('apply-auto-pan');
    expect(stale.requestedPanY).toBe(-260);
    expect(isRemoteWindowTapAnchorFresh({ normalizedY: 0.28, atMs: nowMs - 8000 }, nowMs)).toBe(false);

    const freshTop = resolveRemoteWindowImeLiftPlan({
      baseSurfaceHeight: 580,
      currentSurfaceHeight: 260,
      baseRectTop: 0,
      baseRectHeight: 520,
      bottomInsetPx: 48,
      bottomChromeInsetPx: 48,
      keyboardOcclusionPx: 320,
      quickBarHeightPx: 56,
      extraBottomDockHeightPx: 56,
      persistentBottomDockReservePx: 56,
      tapAnchor: { normalizedY: 0.12, atMs: nowMs - 500 },
      nowMs,
      hasPrevAutoPan: false,
      currentPanY: 0,
      prevAutoPanY: 0,
      widthFit: false,
      fullscreenTargetLocked: true,
    });
    expect(freshTop.requestedPanY).toBe(0);
    expect(resolveRemoteWindowImeActive({ keyboardOcclusionPx: 0, bottomInsetPx: 48, bottomChromeInsetPx: 48 })).toBe(false);
    expect(resolveRemoteWindowImeActive({ keyboardOcclusionPx: 280, bottomInsetPx: 48, bottomChromeInsetPx: 48 })).toBe(true);
  });

  it('preserves pre-IME portrait orientation on HarmonyOS Pura X and unfolded foldables when RESIZE_CONTENT shrinks height', () => {
    const puraX = resolveKeyboardViewportProjection({
      reportedKeyboardInsetPx: 280,
      devicePixelRatio: 3,
      layoutViewportWidth: 394,
      stableLayoutViewportHeight: 667,
      currentLayoutViewportHeight: 387,
      rawShellHeight: 387,
      visualViewportHeight: 387,
      visualViewportOffsetTop: 0,
      hasVisualViewport: true,
      isAndroid: false,
      terminalKeyboardRequested: true,
    });
    expect(puraX.orientationViewportHeight).toBe(667);
    expect(puraX.isLandscape).toBe(false);
    expect(puraX.actualLayoutShrinkPx).toBe(280);
    expect(puraX.viewportAlreadyResized).toBe(true);
    expect(puraX.imeActive).toBe(true);

    const unfoldedFoldable = resolveKeyboardViewportProjection({
      reportedKeyboardInsetPx: 280,
      devicePixelRatio: 3,
      layoutViewportWidth: 643,
      stableLayoutViewportHeight: 667,
      currentLayoutViewportHeight: 387,
      rawShellHeight: 387,
      visualViewportHeight: 387,
      visualViewportOffsetTop: 0,
      hasVisualViewport: true,
      isAndroid: false,
      terminalKeyboardRequested: true,
    });
    expect(unfoldedFoldable.orientationViewportHeight).toBe(667);
    expect(unfoldedFoldable.isLandscape).toBe(false);
    expect(unfoldedFoldable.actualLayoutShrinkPx).toBe(280);
  });
});
