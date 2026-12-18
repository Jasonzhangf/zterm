import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import {
  listMovableHostApps,
  resolveDisplayAppMoverMode,
} from './display-app-mover';

function makeTarget(
  id: string,
  overrides: Partial<RemoteWindowStreamTargetManifest> & {
    videoTarget?: Partial<RemoteWindowStreamTargetManifest['videoTarget']>;
  } = {},
): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    inputTarget: { kind: 'app-window' },
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-12-16T00:00:00Z',
    },
    ...overrides,
    videoTarget: {
      kind: 'app-window',
      appBundleId: 'com.google.antigravity',
      pid: 100,
      windowId: '200',
      title: 'Antigravity',
      ownerName: 'Antigravity',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
      ...overrides.videoTarget,
    },
  };
}

describe('display-app-mover', () => {
  it('hides mover for ordinary app windows and distinguishes physical vs virtual display defaults', () => {
    const app = makeTarget('app-window:100:200');
    expect(resolveDisplayAppMoverMode(app)).toMatchObject({
      visible: false,
      mode: 'hidden',
      defaultFullscreen: false,
    });

    const physical = makeTarget('app-window:0:display:8', {
      inputTarget: { kind: 'desktop-display' },
      videoTarget: {
        kind: 'app-window',
        pid: 0,
        windowId: 'display:8',
        appBundleId: 'com.zterm.desktop',
        title: '主显示器',
      },
    });
    expect(resolveDisplayAppMoverMode(physical)).toMatchObject({
      visible: true,
      mode: 'physical-display',
      defaultFullscreen: false,
      buttonLabel: '移入应用',
    });

    const virtual = makeTarget('app-window:0:display:virtual:1280x800', {
      inputTarget: { kind: 'desktop-display' },
      videoTarget: {
        kind: 'app-window',
        pid: 0,
        windowId: 'display:virtual:1280x800',
        appBundleId: 'com.zterm.virtual-display',
        title: '触控扩展屏',
      },
    });
    expect(resolveDisplayAppMoverMode(virtual)).toMatchObject({
      visible: true,
      mode: 'virtual-display',
      defaultFullscreen: true,
      buttonLabel: '移入全屏',
      itemActionLabel: '移入并全屏',
    });
  });

  it('filters out displays, zero-pid, composite targets, and duplicates from movable app list', () => {
    const app1 = makeTarget('app-window:100:200');
    const app1Dup = makeTarget('app-window:100:200-dup', {
      videoTarget: { pid: 100, windowId: '200' },
    });
    const app2 = makeTarget('app-window:466:71', {
      videoTarget: { pid: 466, windowId: '71', appBundleId: 'com.googlecode.iterm2', title: 'iTerm2' },
    });
    const composite = makeTarget('app-window:0:composite', {
      compositeWindows: [
        { pid: 100, windowId: '200', title: 'A', windowBoundsTopLeftPx: { x: 0, y: 0, width: 100, height: 100 } },
      ],
    });
    const display = makeTarget('app-window:0:display:8', {
      videoTarget: { pid: 0, windowId: 'display:8', appBundleId: 'com.zterm.desktop' },
    });
    expect(listMovableHostApps([display, app1, app1Dup, composite, app2]).map(t => t.streamTargetId))
      .toEqual(['app-window:100:200', 'app-window:466:71']);
  });
});
