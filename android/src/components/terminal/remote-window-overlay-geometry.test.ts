import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { resolveSettledDisplaySourceSize } from './remote-window-overlay-geometry';

const makeTarget = (overrides: Partial<RemoteWindowStreamTargetManifest> = {}): RemoteWindowStreamTargetManifest => ({
  streamTargetId: 'app-window:10:200',
  streamMode: 'interactive',
  inputRoute: 'os-event',
  focusPolicy: 'no-focus-steal',
  capture: {
    source: 'ScreenCaptureKit',
    coordinateSpace: 'macos-top-left-px',
    displayBoundsTopLeftPx: { x: 0, y: 0, width: 1440, height: 900 },
    scale: 2,
    createdAt: '2026-12-19T00:00:00.000Z',
  },
  videoTarget: {
    kind: 'app-window',
    appBundleId: 'com.antigravity.app',
    pid: 10,
    windowId: '200',
    ownerName: 'Antigravity',
    title: 'Main',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 1000 },
  },
  inputTarget: {
    kind: 'app-window',
  },
  ...overrides,
});

describe('resolveSettledDisplaySourceSize', () => {
  it('never falls back to uncropped atlas receiverFrameSize while focusedWindowSlot is missing', () => {
    const size = resolveSettledDisplaySourceSize({
      target: makeTarget({ sourcePixelWidth: 800, sourcePixelHeight: 1000 }),
      receiverFrameSize: { width: 2560, height: 1440 },
      focusedWindowSlot: null,
      hasCompositeExpectation: true,
      hasDecodedFrame: true,
      lastCommittedSize: null,
    });
    expect(size).toEqual({ width: 800, height: 1000 });
  });

  it('holds lastCommittedSize during reconnect before first decoded frame arrives', () => {
    const size = resolveSettledDisplaySourceSize({
      target: makeTarget({ sourcePixelWidth: 800, sourcePixelHeight: 1000 }),
      receiverFrameSize: { width: 1200, height: 900 },
      focusedWindowSlot: null,
      hasCompositeExpectation: false,
      hasDecodedFrame: false,
      lastCommittedSize: { width: 812, height: 1020 },
    });
    expect(size).toEqual({ width: 812, height: 1020 });
  });

  it('commits focusedWindowSlot atomically once composite slot is settled', () => {
    const size = resolveSettledDisplaySourceSize({
      target: makeTarget({ sourcePixelWidth: 800, sourcePixelHeight: 1000 }),
      receiverFrameSize: { width: 2560, height: 1440 },
      focusedWindowSlot: { width: 960, height: 1200 },
      hasCompositeExpectation: true,
      hasDecodedFrame: true,
      lastCommittedSize: { width: 800, height: 1000 },
    });
    expect(size).toEqual({ width: 960, height: 1200 });
  });

  it('prefers cropRectTopLeftPx via resolveRemoteWindowSourceRect when sourcePixel dimensions are absent', () => {
    const target = makeTarget();
    target.videoTarget.cropRectTopLeftPx = { x: 0, y: 20, width: 800, height: 560 };
    const size = resolveSettledDisplaySourceSize({
      target,
      receiverFrameSize: null,
      focusedWindowSlot: null,
      hasCompositeExpectation: false,
      hasDecodedFrame: false,
      lastCommittedSize: null,
    });
    expect(size).toEqual({ width: 800, height: 560 });
  });

  it('honors authoritative initial receiverFrameSize before first decoded frame when nothing is committed yet', () => {
    const size = resolveSettledDisplaySourceSize({
      target: makeTarget(),
      receiverFrameSize: { width: 640, height: 360 },
      focusedWindowSlot: null,
      hasCompositeExpectation: false,
      hasDecodedFrame: false,
      lastCommittedSize: null,
    });
    expect(size).toEqual({ width: 640, height: 360 });
  });
});
