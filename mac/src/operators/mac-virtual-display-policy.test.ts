import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '@zterm/shared';
import {
  buildSizedVirtualDisplayTarget,
  isVirtualDisplayTarget,
  isVirtualDisplayTargetId,
  parseVirtualDisplayTargetId,
  resolvePreferredDisplayTarget,
  VIRTUAL_DISPLAY_BUNDLE_ID,
} from './mac-virtual-display-policy';

function makePhysicalDisplay(windowId: string, title: string): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: `app-window:0:${windowId}`,
    capture: { displayId: 1, displayBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 } },
    videoTarget: {
      kind: 'desktop-display',
      pid: 0,
      windowId,
      title,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
    },
    inputTarget: { kind: 'desktop-display', pid: 0, windowId },
  } as RemoteWindowStreamTargetManifest;
}

function makeVirtualTemplate(width = 600, height = 720): RemoteWindowStreamTargetManifest {
  const windowId = `display:virtual:${width}x${height}`;
  return {
    streamTargetId: `app-window:0:${windowId}`,
    capture: { displayId: 0, displayBoundsTopLeftPx: { x: 0, y: 0, width, height } },
    videoTarget: {
      kind: 'desktop-display',
      pid: 0,
      windowId,
      appBundleId: VIRTUAL_DISPLAY_BUNDLE_ID,
      title: '触控扩展屏',
      windowBoundsTopLeftPx: { x: 0, y: 0, width, height },
    },
    inputTarget: { kind: 'desktop-display', pid: 0, windowId },
  } as RemoteWindowStreamTargetManifest;
}

describe('mac-virtual-display-policy', () => {
  it('detects and parses virtual display target ids cleanly', () => {
    expect(isVirtualDisplayTargetId('app-window:0:display:virtual:800x1066')).toBe(true);
    expect(isVirtualDisplayTargetId('display:virtual:1080x1440')).toBe(true);
    expect(isVirtualDisplayTargetId('app-window:0:display:1')).toBe(false);
    expect(parseVirtualDisplayTargetId('app-window:0:display:virtual:800x1066')).toEqual({ width: 800, height: 1066 });
    expect(parseVirtualDisplayTargetId('display:1')).toBeNull();
    expect(parseVirtualDisplayTargetId('app-window:0:display:virtual:1280x800')).toBeNull();
    expect(isVirtualDisplayTarget(makeVirtualTemplate())).toBe(true);
    expect(isVirtualDisplayTarget(makePhysicalDisplay('display:1', 'Main'))).toBe(false);
  });

  it('synthesizes sized virtual display target from template and never falls back to physical main display', () => {
    const main = makePhysicalDisplay('display:1', 'Main');
    const template = makeVirtualTemplate(600, 720);
    const resolved = resolvePreferredDisplayTarget({
      targets: [main, template],
      preferredTargetId: 'app-window:0:display:virtual:800x1066',
      preferredAppBundleId: VIRTUAL_DISPLAY_BUNDLE_ID,
    });
    expect(resolved).not.toBeNull();
    expect(resolved?.streamTargetId).toBe('app-window:0:display:virtual:800x1066');
    expect(resolved?.videoTarget.windowId).toBe('display:virtual:800x1066');
    expect(resolved?.videoTarget.windowBoundsTopLeftPx).toMatchObject({ width: 800, height: 1066 });

    const sized = buildSizedVirtualDisplayTarget(template, 1080, 1440);
    expect(sized.streamTargetId).toBe('app-window:0:display:virtual:1080x1440');
    expect(sized.videoTarget.windowBoundsTopLeftPx).toMatchObject({ width: 1080, height: 1440 });
  });

  it('returns null when virtual display is preferred and host exposes no virtual template', () => {
    const main = makePhysicalDisplay('display:1', 'Main');
    const resolved = resolvePreferredDisplayTarget({
      targets: [main],
      preferredTargetId: 'app-window:0:display:virtual:800x1066',
      preferredAppBundleId: VIRTUAL_DISPLAY_BUNDLE_ID,
    });
    expect(resolved).toBeNull();
  });

  it('preserves secondary physical display and defaults to first physical display when unpreferred', () => {
    const main = makePhysicalDisplay('display:1', 'Main');
    const secondary = makePhysicalDisplay('display:2', 'Secondary');
    const template = makeVirtualTemplate(600, 720);

    expect(resolvePreferredDisplayTarget({
      targets: [main, secondary, template],
      preferredTargetId: 'app-window:0:display:2',
    })?.streamTargetId).toBe('app-window:0:display:2');

    expect(resolvePreferredDisplayTarget({
      targets: [template, main, secondary],
      preferredTargetId: null,
    })?.streamTargetId).toBe('app-window:0:display:1');
  });
});
