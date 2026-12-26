import { describe, expect, it } from 'vitest';
import {
  prepareTabForFloatingWindow,
  resolveFloatingContentAspect,
} from './mac-floating-window-policy';
import {
  clampFloatingAspectRatio,
  classifyFloatingOrientation,
  computeFloatingMinSize,
  computeFloatingWindowBounds,
  snapBoundsToAspectRatio,
} from '../../electron/floating-window-geometry';
import type { MacWorkbenchTab } from '../app/workbench';

describe('mac-floating-window-policy', () => {
  it('prioritizes slot > video > target-bounds > dom-rect > default', () => {
    const fromSlot = resolveFloatingContentAspect({
      slotWidth: 390,
      slotHeight: 844,
      videoWidth: 1920,
      videoHeight: 1080,
      targetWidth: 1280,
      targetHeight: 720,
      domWidth: 800,
      domHeight: 600,
    });
    expect(fromSlot.source).toBe('slot');
    expect(fromSlot.orientation).toBe('portrait');
    expect(fromSlot.aspectRatio).toBeCloseTo(390 / 844, 4);
    expect(fromSlot.label).toContain('竖屏');

    const fromVideo = resolveFloatingContentAspect({
      videoWidth: 1920,
      videoHeight: 1080,
      domWidth: 500,
      domHeight: 800,
    });
    expect(fromVideo.source).toBe('video');
    expect(fromVideo.orientation).toBe('landscape');
    expect(fromVideo.label).toBe('横屏 16:9');

    const fromTarget = resolveFloatingContentAspect({
      targetWidth: 1080,
      targetHeight: 1920,
      domWidth: 900,
      domHeight: 600,
    });
    expect(fromTarget.source).toBe('target-bounds');
    expect(fromTarget.orientation).toBe('portrait');
    expect(fromTarget.label).toBe('竖屏 9:16');

    const fromDom = resolveFloatingContentAspect({
      domWidth: 600,
      domHeight: 600,
    });
    expect(fromDom.source).toBe('dom-rect');
    expect(fromDom.orientation).toBe('square');
    expect(fromDom.label).toBe('方屏 1:1');

    const fallback = resolveFloatingContentAspect({
      domWidth: 10,
      domHeight: 10,
    });
    expect(fallback.source).toBe('default');
    expect(fallback.aspectRatio).toBeCloseTo(16 / 10, 4);
  });

  it('keeps portrait floating windows strictly portrait across bounds and min-size math', () => {
    const workArea = { x: 0, y: 25, width: 1440, height: 875 };
    const ratio = 9 / 19.5;
    expect(classifyFloatingOrientation(ratio)).toBe('portrait');

    const minSize = computeFloatingMinSize(ratio, 32, workArea);
    expect(minSize.minWidth).toBeLessThan(minSize.minHeight - 32);
    expect((minSize.minWidth / (minSize.minHeight - 32))).toBeCloseTo(ratio, 2);

    const bounds = computeFloatingWindowBounds({
      workArea,
      aspectRatio: ratio,
      chromeHeight: 32,
      preferredContentWidth: 390,
    });
    expect(bounds.width).toBeLessThan(bounds.height - 32);
    expect(bounds.x).toBeGreaterThanOrEqual(workArea.x);
    expect(bounds.y).toBeGreaterThanOrEqual(workArea.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);

    const snapped = snapBoundsToAspectRatio(
      { x: 100, y: 100, width: 900, height: 500 },
      ratio,
      32,
      workArea,
    );
    expect(snapped.width).toBeLessThan(snapped.height - 32);
    expect(snapped.width / (snapped.height - 32)).toBeCloseTo(ratio, 1);
  });

  it('clamps invalid aspect ratios cleanly', () => {
    expect(clampFloatingAspectRatio(0)).toBeCloseTo(16 / 10, 4);
    expect(clampFloatingAspectRatio(Number.NaN)).toBeCloseTo(16 / 10, 4);
    expect(clampFloatingAspectRatio(0.01)).toBe(0.25);
    expect(clampFloatingAspectRatio(100)).toBe(4.0);
  });

  it('promotes follower remote-stream tab to standalone when popped into a floating window', () => {
    const follower: MacWorkbenchTab = {
      id: 'tab-follower',
      kind: 'remote-stream',
      title: 'Phone App',
      persistedHostId: 'host-1',
      remoteStreamSourceKey: 'tab-primary',
      remoteStreamIsolation: 'merged',
      remoteStreamMode: 'fullscreen-app',
      remoteStreamSlot: {
        targetId: 'app-window:42',
        pid: 123,
        windowId: 42,
        nx: 0,
        ny: 0,
        nw: 0.5,
        nh: 1,
        origWidth: 390,
        origHeight: 844,
        title: 'Phone App',
      },
    };
    const prepared = prepareTabForFloatingWindow(follower);
    expect(prepared.remoteStreamSourceKey).toBeUndefined();
    expect(prepared.remoteStreamIsolation).toBe('standalone');
    expect(prepared.remoteStreamSlot).toBeUndefined();
    expect(prepared.remoteStreamTargetId).toBe('app-window:42');
    expect(prepared.remoteStreamMode).toBeUndefined();
  });

  it('never upscales floating bounds beyond preferredContentWidth or preferredContentHeight', () => {
    const workArea = { x: 0, y: 25, width: 1920, height: 1055 };
    const smallPortrait = computeFloatingWindowBounds({
      workArea,
      aspectRatio: 360 / 640,
      chromeHeight: 32,
      preferredContentWidth: 360,
      preferredContentHeight: 640,
    });
    expect(smallPortrait.width).toBeLessThanOrEqual(360);
    expect(smallPortrait.height).toBeLessThanOrEqual(672);

    const smallLandscape = computeFloatingWindowBounds({
      workArea,
      aspectRatio: 480 / 320,
      chromeHeight: 32,
      preferredContentWidth: 480,
      preferredContentHeight: 320,
    });
    expect(smallLandscape.width).toBeLessThanOrEqual(480);
    expect(smallLandscape.height).toBeLessThanOrEqual(352);

    const snapped = snapBoundsToAspectRatio(
      { x: 100, y: 100, width: 1200, height: 900 },
      480 / 320,
      32,
      workArea,
      480,
      320,
    );
    expect(snapped.width).toBeLessThanOrEqual(480);
    expect(snapped.height).toBeLessThanOrEqual(352);
  });
});
