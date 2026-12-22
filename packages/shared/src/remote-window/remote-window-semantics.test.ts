import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../connection/protocol';
import {
  applyVideoReceiverPlayoutBuffer,
  buildRemoteWindowAppTargetGroups,
  buildRemoteWindowPreviewSlots,
  classifyIceCandidateDirectTier,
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

  it('supports top vertical alignment without shifting centered left offset', () => {
    const centered = resolveAspectRect({ width: 412, height: 600 }, { width: 900, height: 900 }, 'fit');
    const topAligned = resolveAspectRect({ width: 412, height: 600 }, { width: 900, height: 900 }, 'fit', 'top');
    expect(centered.top).toBeCloseTo(94, 4);
    expect(topAligned).toEqual({ left: 0, top: 0, width: 412, height: 412 });
  });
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
    const balanced = resolveRemoteWindowVideoProfile('balanced', { width: 1440, height: 900 }, { devicePixelRatio: 2 });
    expect(balanced.maxFrameRateFps).toBe(60);
    expect(balanced.maxCaptureWidth).toBe(3840);
    expect(balanced.maxCaptureHeight).toBe(2160);
    // Balanced uses 75% of the 22 Mbps 4K/30 reference, scaled to 2880×1800@60.
    expect(balanced.maxBitrateBps).toBe(20_625_000);

    const sharp = resolveRemoteWindowVideoProfile('sharp', { width: 1920, height: 1080 }, { devicePixelRatio: 2 });
    expect(sharp.maxFrameRateFps).toBe(60);
    expect(sharp.maxBitrateBps).toBe(44_000_000);
    expect(sharp.preference).toBe('quality');

    // Non-game mode preserves explicit high refresh rates up to 144fps.
    const nonGame120 = resolveRemoteWindowVideoProfile('balanced', { width: 1920, height: 1080 }, {
      devicePixelRatio: 1,
      maxFrameRateFps: 120,
    });
    expect(nonGame120.maxFrameRateFps).toBe(120);

    const smooth = resolveRemoteWindowVideoProfile('smooth', { width: 1920, height: 1080 }, { devicePixelRatio: 2 });
    expect(smooth.maxFrameRateFps).toBe(60);
    expect(smooth.maxCaptureWidth).toBeLessThanOrEqual(1920);
    expect(smooth.maxCaptureHeight).toBeLessThanOrEqual(1080);
    expect(smooth.maxBitrateBps).toBeLessThanOrEqual(12_000_000);
    expect(smooth.preference).toBe('smooth');

    const explicit4kOnSmooth = resolveRemoteWindowVideoProfile('smooth', { width: 1920, height: 1080 }, {
      devicePixelRatio: 2,
      captureResolution: { width: 3840, height: 2160 },
      resolutionMode: '2160p',
    });
    expect(explicit4kOnSmooth.maxCaptureWidth).toBe(3840);
    expect(explicit4kOnSmooth.maxCaptureHeight).toBe(2160);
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

  it('shrinks playout/jitter buffer on LAN while preserving relay/tailscale buffering', () => {
    const lanReceiver = { playoutDelayHint: null as number | null, jitterBufferTarget: null as number | null };
    const relayReceiver = { playoutDelayHint: null as number | null, jitterBufferTarget: null as number | null };
    const defaultReceiver = { playoutDelayHint: null as number | null, jitterBufferTarget: null as number | null };

    expect(applyVideoReceiverPlayoutBuffer(lanReceiver, 'balanced', 'lan')).toBe(0.004);
    expect(lanReceiver.playoutDelayHint).toBe(0.004);
    expect(lanReceiver.jitterBufferTarget).toBe(4);

    expect(applyVideoReceiverPlayoutBuffer(lanReceiver, 'sharp', 'lan')).toBe(0.006);
    expect(applyVideoReceiverPlayoutBuffer(relayReceiver, 'balanced', 'relay')).toBe(0.055);
    expect(relayReceiver.jitterBufferTarget).toBe(55);

    expect(applyVideoReceiverPlayoutBuffer(defaultReceiver, 'balanced')).toBe(0.05);
    expect(defaultReceiver.jitterBufferTarget).toBe(50);
  });

  it('staggers non-same-subnet ICE candidates behind same-/24 LAN host candidates', () => {
    expect(
      classifyIceCandidateDirectTier(
        'candidate:1 1 udp 2122260223 192.168.99.214 53624 typ host',
        '192.168.99.120',
      ),
    ).toEqual({ tier: 'same-subnet-lan', delayMs: 0, ip: '192.168.99.214' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:2 1 udp 2122194687 192.168.100.86 50101 typ host',
        '192.168.99.120',
      ),
    ).toEqual({ tier: 'other-lan', delayMs: 60, ip: '192.168.100.86' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:2 1 udp 2122194687 192.168.100.86 50101 typ host',
        null,
      ),
    ).toEqual({ tier: 'other-lan', delayMs: 50, ip: '192.168.100.86' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:3 1 udp 1900000000 100.86.84.63 52272 typ host',
        '192.168.99.120',
      ),
    ).toEqual({ tier: 'tailscale', delayMs: 600, ip: '100.86.84.63' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:3 1 udp 1900000000 100.86.84.63 52272 typ host',
        null,
      ),
    ).toEqual({ tier: 'tailscale', delayMs: 600, ip: '100.86.84.63' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:4 1 udp 1686052607 183.23.150.225 52615 typ srflx raddr 0.0.0.0 rport 52615',
        '192.168.99.120',
      ),
    ).toEqual({ tier: 'srflx', delayMs: 80, ip: '183.23.150.225' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:4 1 udp 1686052607 183.23.150.225 52615 typ srflx raddr 0.0.0.0 rport 52615',
        null,
      ),
    ).toEqual({ tier: 'srflx', delayMs: 0, ip: '183.23.150.225' });

    expect(
      classifyIceCandidateDirectTier(
        'candidate:5 1 udp 41885439 159.75.134.56 54321 typ relay',
        '192.168.99.120',
      ),
    ).toEqual({ tier: 'relay', delayMs: 1500, ip: '159.75.134.56' });
  });
});
