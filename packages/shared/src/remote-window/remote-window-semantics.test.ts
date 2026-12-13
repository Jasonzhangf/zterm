import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../connection/protocol';
import {
  buildRemoteWindowAppTargetGroups,
  buildRemoteWindowPreviewSlots,
  isDesktopDisplayTarget,
  resolveDefaultRemoteWindowTarget,
  resolveRemoteTiledViewerCropRect,
  resolveRemoteWindowNormalizedPoint,
  resolveRemoteWindowVideoProfile,
  resolveRenderedMediaContentRect,
  resolveAspectRect,
  resolveRemoteWindowCanvasPixelSize,
} from './remote-window-semantics';

describe('remote window canvas source resolution', () => {
  it('preserves native decoded pixels when the user selected native resolution', () => {
    expect(resolveRemoteWindowCanvasPixelSize(3840, 2160, false, true)).toEqual({
      width: 3840,
      height: 2160,
    });
  });

  it('keeps the existing bounded projection for scaled presets and picture-in-picture', () => {
    expect(resolveRemoteWindowCanvasPixelSize(3840, 2160, false)).toEqual({ width: 1920, height: 1080 });
    expect(resolveRemoteWindowCanvasPixelSize(3840, 2160, true, true)).toEqual({ width: 640, height: 360 });
  });
});

describe('remote window actual source display', () => {
  it.each([[1280, 700, 800, 600], [300, 500, 800, 560], [1600, 300, 400, 800]])(
    'keeps four source edges inside %sx%s for source %sx%s in fill', (width, height, sourceWidth, sourceHeight) => {
      const rect = resolveAspectRect({ width, height }, { width: sourceWidth, height: sourceHeight }, 'fill');
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.left + rect.width).toBeLessThanOrEqual(width);
      expect(rect.top + rect.height).toBeLessThanOrEqual(height);
      expect(rect.width / rect.height).toBeCloseTo(sourceWidth / sourceHeight, 6);
    },
  );
});

function makeTarget(
  id: string,
  kind: 'desktop' | 'app-window',
  bundleId?: string,
): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    inputTarget: { kind: kind === 'desktop' ? 'desktop-display' : 'macos-window', targetId: id },
    inputRoute: 'os-event',
    focusPolicy: 'bring-to-focus',
    videoTarget: {
      kind: kind as RemoteWindowStreamTargetManifest['videoTarget']['kind'],
      pid: kind === 'desktop' ? 0 : 1234,
      windowId: id,
      appBundleId: bundleId,
      ownerName: bundleId ? 'App' : 'Display',
      title: id,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
    },
  };
}

describe('remote-window-semantics', () => {
  it('defaults to desktop display target when no remembered target is present', () => {
    const app = makeTarget('app-1', 'app-window', 'com.apple.TextEdit');
    const desktop = makeTarget('desktop-1', 'desktop');
    expect(isDesktopDisplayTarget(desktop)).toBe(true);
    expect(resolveDefaultRemoteWindowTarget([app, desktop])).toBe(desktop);
    expect(resolveDefaultRemoteWindowTarget([app, desktop], 'app-1')).toBe(app);
  });

  it('groups app-window targets by bundleId', () => {
    const targets = [
      makeTarget('desktop-1', 'desktop'),
      makeTarget('w1', 'app-window', 'com.google.Chrome'),
      makeTarget('w2', 'app-window', 'com.google.Chrome'),
    ];
    const groups = buildRemoteWindowAppTargetGroups(targets);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.targets).toHaveLength(2);
  });

  it('maps letterboxed rendered media coords to source coords accurately', () => {
    const content = resolveRenderedMediaContentRect(
      { left: 0, top: 0 },
      { left: 0, top: 0, width: 1000, height: 1000 },
      1600,
      800,
    );
    expect(content).toEqual({ left: 0, top: 250, width: 1000, height: 500 });
    const pt = resolveRemoteWindowNormalizedPoint(
      { left: 0, top: 0, width: 1000, height: 1000 },
      content!,
      { x: 100, y: 200, width: 1600, height: 800 },
      500,
      500,
    );
    expect(pt).toEqual({ x: 900, y: 600, normalizedX: 0.5, normalizedY: 0.5 });
  });

  it('resolves video profile from quality preset, DPR, and surface size', () => {
    const profile = resolveRemoteWindowVideoProfile('balanced', { width: 1440, height: 900 }, { devicePixelRatio: 2 });
    expect(profile.maxFrameRateFps).toBe(30);
    expect(profile.maxCaptureWidth).toBe(3840);
    expect(profile.maxCaptureHeight).toBe(2160);
    // Balanced uses 85% of the 22 Mbps 4K/30 reference, scaled to 2880×1800.
    expect(profile.maxBitrateBps).toBe(11_687_500);
  });

  it('atomically computes tiled viewer crop rects and 1:1 preview slots', () => {
    const slots = [
      { targetId: 'a', pid: 1, windowId: 10, nx: 0, ny: 0, nw: 0.5, nh: 1 },
      { targetId: 'b', pid: 2, windowId: 20, nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
    ];
    expect(resolveRemoteTiledViewerCropRect({ slots, wantedTargetIds: ['a'] })).toEqual({ nx: 0, ny: 0, nw: 0.5, nh: 1 });
    expect(resolveRemoteTiledViewerCropRect({ slots, wantedTargetIds: ['b'] })).toEqual({ nx: 0.5, ny: 0, nw: 0.5, nh: 1 });
    expect(resolveRemoteTiledViewerCropRect({ slots, wantedTargetIds: ['a', 'b'] })).toBeNull();

    const preview2 = buildRemoteWindowPreviewSlots([
      { streamTargetId: 'a', videoTarget: { pid: 1, windowId: '10', ownerName: 'AppA', windowBoundsTopLeftPx: { width: 960, height: 1055 } } },
      { streamTargetId: 'b', videoTarget: { pid: 2, windowId: '20', ownerName: 'AppB', windowBoundsTopLeftPx: { width: 800, height: 600 } } },
    ]);
    expect(preview2).toHaveLength(2);
    expect(preview2[0]).toMatchObject({ targetId: 'a', nx: 0, ny: 0, nw: 0.5, nh: 1, origWidth: 960, origHeight: 1055, title: 'AppA' });
    expect(preview2[1]).toMatchObject({ targetId: 'b', nx: 0.5, ny: 0, nw: 0.5, nh: 1, origWidth: 800, origHeight: 600, title: 'AppB' });

    const preview4 = buildRemoteWindowPreviewSlots([
      { streamTargetId: 'a', videoTarget: { pid: 1, windowId: '10', ownerName: 'AppA' } },
      { streamTargetId: 'b', videoTarget: { pid: 2, windowId: '20', ownerName: 'AppB' } },
      { streamTargetId: 'c', videoTarget: { pid: 3, windowId: '30', ownerName: 'AppC' } },
      { streamTargetId: 'd', videoTarget: { pid: 4, windowId: '40', ownerName: 'AppD' } },
    ]);
    expect(preview4).toHaveLength(4);
    expect(preview4[0]).toMatchObject({ targetId: 'a', nx: 0, ny: 0, nw: 0.5, nh: 0.5 });
    expect(preview4[1]).toMatchObject({ targetId: 'b', nx: 0.5, ny: 0, nw: 0.5, nh: 0.5 });
    expect(preview4[2]).toMatchObject({ targetId: 'c', nx: 0, ny: 0.5, nw: 0.5, nh: 0.5 });
    expect(preview4[3]).toMatchObject({ targetId: 'd', nx: 0.5, ny: 0.5, nw: 0.5, nh: 0.5 });
  });
});
