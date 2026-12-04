import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../connection/protocol';
import {
  buildRemoteWindowAppTargetGroups,
  isDesktopDisplayTarget,
  resolveDefaultRemoteWindowTarget,
  resolveRemoteWindowNormalizedPoint,
  resolveRemoteWindowVideoProfile,
  resolveRenderedMediaContentRect,
} from './remote-window-semantics';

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
    expect(profile.maxBitrateBps).toBe(6_250_000);
  });
});
