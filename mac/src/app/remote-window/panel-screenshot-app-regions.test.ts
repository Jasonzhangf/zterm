import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '@zterm/shared';
import { resolvePanelScreenshotAppRegions } from './panel-screenshot-app-regions';

const display = { x: -1000, y: 200, width: 1000, height: 500 };
const first = makeTarget('first', { x: -900, y: 250, width: 200, height: 100 });
const second = makeTarget('second', { x: -550, y: 300, width: 250, height: 150 });
const desktop = makeTarget('display:7', display);
const video = {
  videoBox: { left: 0, top: 0, width: 500, height: 500 },
  visibleBox: { left: 0, top: 0, width: 500, height: 500 },
  frameSize: { width: 1000, height: 500 },
  fit: 'contain' as const,
};

function makeTarget(id: string, windowBoundsTopLeftPx: typeof display): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: { kind: 'app-window', title: id, appBundleId: 'fixture', pid: 1, windowId: id, windowBoundsTopLeftPx },
    inputTarget: { kind: 'app-window' },
    streamMode: 'view',
    focusPolicy: 'no-focus-steal',
    inputRoute: 'os-event',
    capture: {
      source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px',
      displayId: '7', displayBoundsTopLeftPx: display, scale: 1, createdAt: '',
    },
  };
}

describe('APP screenshot projection', () => {
  it('rejects desktop pixels even when overlapping APPs have valid catalog coordinates', () => {
    const covered = makeTarget('covered', first.videoTarget.windowBoundsTopLeftPx);
    expect(resolvePanelScreenshotAppRegions({
      ...video, activeTarget: desktop, tiledLayout: null, targets: [desktop, first, covered],
    })).toEqual([]);
  });

  it('offers only the streamed APP on a dedicated APP view', () => {
    expect(resolvePanelScreenshotAppRegions({
      ...video, activeTarget: second, tiledLayout: null, targets: [desktop, first, second],
      frameSize: { width: 500, height: 300 },
    })).toEqual([{ id: 'second', label: 'second', rect: { left: 0, top: 100, width: 500, height: 300 } }]);
  });

  it('removes the right-side encoder padding from a narrow macOS APP frame', () => {
    const bounds = { x: 12, y: 700, width: 420, height: 332 };
    const app = makeTarget('narrow', bounds);
    const [region] = resolvePanelScreenshotAppRegions({
      ...video,
      activeTarget: app,
      targets: [app],
      tiledLayout: null,
      videoBox: { left: 0, top: 0, width: 1920, height: 1080 },
      visibleBox: { left: 0, top: 0, width: 1920, height: 1080 },
      frameSize: { width: 3840, height: 2160 },
      fit: 'contain',
    });
    expect(region?.rect).toMatchObject({ left: 0, top: 0, height: 1080 });
    expect(region?.rect.width).toBeCloseTo(420 * (1080 / 332));
  });

  it('uses the visible slot identity when the pane displays a crop of the atlas', () => {
    expect(resolvePanelScreenshotAppRegions({
      ...video,
      activeTarget: first,
      targets: [desktop, first, second],
      videoBox: { left: -400, top: 25, width: 800, height: 300 },
      visibleBox: { left: 0, top: 25, width: 400, height: 300 },
      fit: 'fill',
      tiledLayout: { cols: 2, rows: 1, slots: [
        { targetId: 'first', pid: 1, windowId: 1, nx: 0, ny: 0, nw: 0.5, nh: 1 },
        { targetId: 'second', pid: 1, windowId: 2, nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
      ] },
    })).toEqual([{ id: 'second', label: 'second', rect: { left: 0, top: 25, width: 400, height: 300 } }]);
  });
});
