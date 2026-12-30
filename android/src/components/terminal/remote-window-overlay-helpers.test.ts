/**
 * Submodule tests: remote-window-overlay-helpers (client.remote_window_overlay).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  buildRemoteWindowAppTargetGroups,
  clampFloatingOffset,
  clampFullscreenViewport,
  computeRemoteWindowAspectResizeSize,
  dispatchRemoteWindowAspectResize,
  REMOTE_WINDOW_FOUR_CORNER_CONFIG,
  resolveRemoteWindowBottomDockLayout,
  resolveFloatingOverlayBounds,
  toFloatingOverlayClampRect,
  formatTargetKind,
  isRemoteWindowChromeTarget,
  formatRemoteWindowRouteLatency,
  resolveRemoteWindowRouteLabel,
  resolveAspectRect,
  resolveRenderedMediaContentRect,
  resolveZoomedContentRect,
  resolveRemoteWindowContainerViewport,
  resolveRemoteWindowTargetAspectRatio,
  resolveRemoteWindowTargetResizeSize,
  resolveRemoteWindowCloseDialogProjection,
  resolveRemoteWindowCloseResult,
  safeRemoteWindowGroupId,
} from './remote-window-overlay-helpers';
import {
  REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX,
  REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_RULES,
  probeRemoteWindowStatsSampleWithTimeout,
  resolveRemoteWindowPersistentBottomDockReservePx,
  type RemoteWindowPersistentBottomDockReserveInput,
} from './remote-window-overlay-projection';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

function appTarget(appBundleId: string): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: `app:${appBundleId}`, geometryPolicy: 'adapt',
    videoTarget: { kind: 'app-window', appBundleId, pid: 1, windowId: '1', title: 'Chrome', windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 } },
    inputTarget: { kind: 'app-window' }, streamMode: 'interactive', focusPolicy: 'bring-to-focus', inputRoute: 'os-event',
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: 'now' },
  };
}

describe('remote-window-overlay-helpers', () => {
  it('classifies Chrome targets for browser mode', () => {
    expect(isRemoteWindowChromeTarget(appTarget('com.google.Chrome'))).toBe(true);
    expect(isRemoteWindowChromeTarget(appTarget('com.google.Chrome.canary'))).toBe(true);
    expect(isRemoteWindowChromeTarget(appTarget('com.apple.Safari'))).toBe(false);
  });

  it('clamps offsets and numbers to bounds', () => {
    expect(clampFloatingOffset(150, 10, 100)).toBe(100);
    expect(clampFloatingOffset(5, 10, 100)).toBe(10);
    expect(clampFloatingOffset(50, 10, 100)).toBe(50);
  });

  it('clamps floating overlays to the visible stage without weakening the viewport safe top', () => {
    expect(resolveFloatingOverlayBounds({
      viewport: { left: 0, top: 0, right: 1280, bottom: 800 },
      container: { left: 0, top: 79, right: 1280, bottom: 800 },
      overlay: { width: 420, height: 522 },
      margin: 8,
      topSafeMargin: 48,
    })).toEqual({ minLeft: 8, maxLeft: 852, minTop: 87, maxTop: 270 });

    expect(resolveFloatingOverlayBounds({
      viewport: { left: 0, top: 0, right: 1280, bottom: 800 },
      container: { left: 0, top: 0, right: 1280, bottom: 800 },
      overlay: { width: 420, height: 300 },
      margin: 8,
      topSafeMargin: 48,
    }).minTop).toBe(48);
  });

  it('uses visualViewport offsetLeft and ignores a container that cannot hold the overlay', () => {
    expect(toFloatingOverlayClampRect(undefined)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    expect(resolveFloatingOverlayBounds({
      viewport: { left: 120, top: 16, right: 760, bottom: 736 },
      container: { left: 0, top: 0, right: 0, bottom: 0 },
      overlay: { width: 420, height: 300 },
      margin: 8,
      topSafeMargin: 48,
    })).toEqual({
      minLeft: 128,
      maxLeft: 332,
      minTop: 64,
      maxTop: 428,
    });
    expect(resolveFloatingOverlayBounds({
      viewport: { left: 0, top: 0, right: 1024, bottom: 768 },
      container: { left: 0, top: 0, right: 360, bottom: 225 },
      overlay: { width: 360, height: 225 },
      margin: 8,
      topSafeMargin: 48,
    })).toEqual({
      minLeft: 8,
      maxLeft: 656,
      minTop: 48,
      maxTop: 535,
    });
  });

  it('resolves aspect-fit rects from source to surface', () => {
    const rect = resolveAspectRect(
      { width: 100, height: 100 },
      { width: 200, height: 100 },
      'fit',
    );
    expect(rect.width).toBe(100);
    expect(rect.height).toBe(50);
    expect(rect.left).toBe(0);
    expect(rect.top).toBe(25);
  });

  it('derives pixel-exact rendered media content rect relative to surface with object-fit contain letterboxing', () => {
    // Media box is shifted down by 44px safe-top and lifted up by -120px quickbar panY.
    const rect = resolveRenderedMediaContentRect(
      { left: 0, top: 0 },
      { left: 0, top: 80, width: 400, height: 400 },
      1280,
      640,
    );
    expect(rect).toEqual({
      left: 0,
      top: 180,
      width: 400,
      height: 200,
    });
    // Pillarboxed portrait media inside wide box
    const portrait = resolveRenderedMediaContentRect(
      { left: 10, top: 20 },
      { left: 10, top: 60, width: 400, height: 200 },
      500,
      1000,
    );
    expect(portrait).toEqual({
      left: 150,
      top: 40,
      width: 100,
      height: 200,
    });
    // Zero-sized rect in jsdom falls back to null
    expect(resolveRenderedMediaContentRect({ left: 0, top: 0 }, { left: 0, top: 0, width: 0, height: 0 }, 1280, 720)).toBeNull();
  });

  it('preserves remote window horizontal width and adjusts vertical height to match container aspect ratio', () => {
    const target = appTarget('com.apple.TextEdit');
    target.videoTarget.windowBoundsTopLeftPx = { x: 0, y: 0, width: 900, height: 700 };
    target.videoTarget.cropRectTopLeftPx = { x: 0, y: 0, width: 900, height: 700 };
    expect(resolveRemoteWindowTargetResizeSize({
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      target,
    })).toEqual({ width: 900, height: 563 });
  });

  it('scales down proportionally only when preserving width would exceed display height', () => {
    const target = appTarget('com.apple.TextEdit');
    target.videoTarget.windowBoundsTopLeftPx = { x: 0, y: 0, width: 1200, height: 700 };
    target.videoTarget.cropRectTopLeftPx = { x: 0, y: 0, width: 1200, height: 700 };
    target.capture.displayBoundsTopLeftPx = { x: 0, y: 0, width: 1920, height: 1080 };
    const resized = resolveRemoteWindowTargetResizeSize({
      viewport: { width: 400, height: 800 },
      devicePixelRatio: 3,
      target,
    });
    expect(resized).not.toBeNull();
    if (!resized) throw new Error('expected resized target');
    expect(resized).toEqual({ width: 540, height: 1080 });
    expect(resized.width / resized.height).toBeCloseTo(400 / 800, 2);
    expect(resized.width).toBeLessThanOrEqual(1920);
    expect(resized.height).toBeLessThanOrEqual(1080);
  });

  it('subtracts the current window origin before clamping to the display bounds', () => {
    const target = appTarget('com.apple.TextEdit');
    target.videoTarget.windowBoundsTopLeftPx = { x: 200, y: 200, width: 900, height: 700 };
    target.videoTarget.cropRectTopLeftPx = { x: 200, y: 200, width: 900, height: 700 };
    target.capture.displayBoundsTopLeftPx = { x: 0, y: 0, width: 1920, height: 1080 };
    const resized = resolveRemoteWindowTargetResizeSize({
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      target,
    });
    expect(resized).not.toBeNull();
    if (!resized) throw new Error('expected resized target');
    // 可用宽高是 display 减去窗口原点：1720 x 880，按容器比例回缩后不越界。
    expect(resized.width).toBeLessThanOrEqual(1920 - 200);
    expect(resized.height).toBeLessThanOrEqual(1080 - 200);
    expect(resized.width / resized.height).toBeCloseTo(1280 / 800, 2);
  });

  it('returns null when the display has no drawable space at the target origin', () => {
    const target = appTarget('com.apple.TextEdit');
    target.videoTarget.windowBoundsTopLeftPx = { x: 1900, y: 1000, width: 900, height: 700 };
    target.videoTarget.cropRectTopLeftPx = { x: 1900, y: 1000, width: 900, height: 700 };
    target.capture.displayBoundsTopLeftPx = { x: 0, y: 0, width: 1920, height: 1080 };
    expect(resolveRemoteWindowTargetResizeSize({
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      target,
    })).toBeNull();
  });

  it('keeps all four edges visible in fill until actual source aspect matches', () => {
    const rect = resolveAspectRect(
      { width: 100, height: 100 },
      { width: 200, height: 100 },
      'fill',
    );
    expect(rect).toMatchObject({ width: 100, height: 50, left: 0, top: 25 });
    const clamped = clampFullscreenViewport(
      { scale: 2, panX: 0, panY: 0 },
      { width: 100, height: 100 },
      { width: 200, height: 100 },
      'fill',
    );
    expect(clamped.scale).toBe(2);
  });

  it('keeps tablet fill bottom reachable when the source is taller than the surface', () => {
    const surface = { width: 1180, height: 820 };
    const source = { width: 400, height: 800 };
    const clamped = clampFullscreenViewport(
      { scale: 2, panX: 0, panY: -99999 },
      surface,
      source,
      'fill',
    );
    const rect = resolveZoomedContentRect(surface, source, clamped, 'fill');
    expect(clamped.panY).toBeLessThan(0);
    expect(rect.content.top + rect.content.height).toBeCloseTo(surface.height, 1);
  });

  it('keeps fullscreen viewports clamped to the surface', () => {
    const clamped = clampFullscreenViewport(
      { scale: 8, panX: 9999, panY: -9999 },
      { width: 100, height: 100 },
      { width: 300, height: 300 },
    );
    expect(clamped.scale).toBeLessThanOrEqual(4);
    expect(clamped.panX).toBeGreaterThanOrEqual(-50);
  });

  it('projects a landscape window point-to-point inside a portrait surface', () => {
    const { content } = resolveZoomedContentRect(
      { width: 390, height: 844 },
      { width: 1600, height: 900 },
      { scale: 1, panX: 0, panY: 0 },
      'fit',
    );
    expect(content.width).toBeCloseTo(390, 1);
    expect(content.height).toBeCloseTo(219.375, 1);
    expect(content.left).toBeCloseTo(0, 1);
    expect(content.top).toBeCloseTo((844 - content.height) / 2, 1);
  });

  it('projects a standard 4:3 window inside the surface without crop', () => {
    const { content } = resolveZoomedContentRect(
      { width: 390, height: 844 },
      { width: 1024, height: 768 },
      { scale: 1, panX: 0, panY: 0 },
      'fit',
    );
    expect(content.width).toBeCloseTo(390, 1);
    expect(content.height).toBeCloseTo(292.5, 1);
    expect(content.left).toBeCloseTo(0, 1);
    expect(content.top).toBeCloseTo((844 - content.height) / 2, 1);
  });

  it('projects a narrow tall window centered inside a landscape surface', () => {
    const { content } = resolveZoomedContentRect(
      { width: 844, height: 390 },
      { width: 400, height: 1200 },
      { scale: 1, panX: 0, panY: 0 },
      'fit',
    );
    expect(content.width).toBeCloseTo(130, 1);
    expect(content.height).toBeCloseTo(390, 1);
    expect(content.left).toBeCloseTo((844 - content.width) / 2, 1);
    expect(content.top).toBeCloseTo(0, 1);
  });

  it('derives portrait/landscape contain viewports and target aspect ratios', () => {
    const portrait = resolveRemoteWindowContainerViewport({
      orientation: 'portrait',
      device: { width: 844, height: 390 },
    });
    expect(portrait).toEqual({ width: 390, height: 844 });
    expect(resolveRemoteWindowTargetAspectRatio({
      viewport: portrait,
      orientation: 'portrait',
    })).toBeCloseTo(390 / 844, 5);

    const landscape = resolveRemoteWindowContainerViewport({
      orientation: 'landscape',
      device: { width: 390, height: 844 },
      visualViewport: { width: 390, height: 844 },
    });
    expect(landscape).toEqual({ width: 844, height: 390 });
    expect(resolveRemoteWindowTargetAspectRatio({
      viewport: landscape,
      orientation: 'landscape',
    })).toBeCloseTo(844 / 390, 5);

    expect(resolveRemoteWindowContainerViewport({
      orientation: 'follow-device',
      device: { width: 390, height: 844 },
    })).toEqual({ width: 390, height: 844 });
  });

  it('applies orientation to the remote resize request dimensions', () => {
    expect(resolveRemoteWindowTargetResizeSize({
      viewport: { width: 390, height: 844 },
      devicePixelRatio: 1,
      orientation: 'landscape',
    })).toEqual({ width: 844, height: 390 });
    expect(resolveRemoteWindowTargetResizeSize({
      viewport: { width: 844, height: 390 },
      devicePixelRatio: 1,
      orientation: 'portrait',
    })).toEqual({ width: 390, height: 844 });
    expect(resolveRemoteWindowTargetResizeSize({
      viewport: { width: 390, height: 844 },
      devicePixelRatio: 1,
      orientation: 'follow-device',
    })).toEqual({ width: 390, height: 844 });
  });

  it('locks embedded and fullscreen contain geometry to the real-device ratios', () => {
    const embedded = resolveZoomedContentRect(
      { width: 347, height: 253 },
      { width: 932, height: 679 },
      { scale: 1, panX: 0, panY: 0 },
      'fit',
    ).content;
    expect(embedded.width).toBeCloseTo(347, 4);
    expect(embedded.height).toBeCloseTo(252.8036, 4);
    expect(embedded.left).toBeCloseTo(0, 4);
    expect(embedded.top).toBeCloseTo(0.0982, 4);

    const fullscreen = resolveZoomedContentRect(
      { width: 331, height: 515 },
      { width: 437, height: 679 },
      { scale: 1, panX: 0, panY: 0 },
      'fit',
    ).content;
    expect(fullscreen.width).toBeCloseTo(331, 4);
    expect(fullscreen.height).toBeCloseTo(514.2998, 4);
    expect(fullscreen.left).toBeCloseTo(0, 4);
    expect(fullscreen.top).toBeCloseTo(0.3501, 4);
  });

  it('keeps top-aligned quad content flush at top=0 at scale 1 and clamps pan/IME lift cleanly', () => {
    const surface = { width: 412, height: 600 };
    const source = { width: 900, height: 900 };
    const rest = resolveZoomedContentRect(surface, source, { scale: 1, panX: 0, panY: 0 }, 'fit', 'top').content;
    expect(rest).toEqual({ left: 0, top: 0, width: 412, height: 412 });

    const lifted = clampFullscreenViewport({ scale: 1, panX: 0, panY: -92 }, surface, source, 'fit', 120, 'top');
    expect(lifted.panY).toBe(-92);
    const manualLifted = clampFullscreenViewport({ scale: 1, panX: 0, panY: -260 }, surface, source, 'fit', 0, 'center', 280);
    expect(manualLifted.panY).toBe(-260);
    const clampedTop = clampFullscreenViewport({ scale: 1, panX: 0, panY: 120 }, surface, source, 'fit', 0, 'center', 280);
    expect(clampedTop.panY).toBe(0);
    const zoomed = clampFullscreenViewport({ scale: 2, panX: 0, panY: 999 }, surface, source, 'fit', 0, 'top');
    const zoomedRect = resolveZoomedContentRect(surface, source, zoomed, 'fit', 'top').content;
    expect(zoomedRect.top).toBeCloseTo(0, 4);
  });

  it('formats target kinds and groups app targets by bundle', () => {
    expect(formatTargetKind({ videoTarget: { kind: 'app-window' } } as never)).toBeTruthy();
    expect(safeRemoteWindowGroupId('a/b:c')).toBe('a-b-c');
  });

  it('builds app target groups with a composite group for multi-window apps', () => {
    const groups = buildRemoteWindowAppTargetGroups([
      { videoTarget: { kind: 'app-window', appBundleId: 'com.app', title: 'App', windowId: 'w1', pid: 1, windowBoundsTopLeftPx: { left: 0, top: 0, width: 100, height: 100 } }, streamTargetId: 's1' } as never,
      { videoTarget: { kind: 'app-window', appBundleId: 'com.app', title: 'App', windowId: 'w2', pid: 1, windowBoundsTopLeftPx: { left: 200, top: 0, width: 100, height: 100 } }, streamTargetId: 's2' } as never,
    ]);
    expect(groups.length).toBeGreaterThan(0);
    expect(groups.some((g) => g.targets.length >= 2)).toBe(true);
  });

  it('projects the remote-close dialog from the typed phase without changing behavior', () => {
    const actions = { onCancelConfirm: () => {}, onConfirm: () => {}, onExitLocal: () => {} };
    expect(resolveRemoteWindowCloseDialogProjection({ phase: 'idle' }, actions).open).toBe(false);

    const confirming = resolveRemoteWindowCloseDialogProjection({ phase: 'confirming' }, actions);
    expect(confirming).toMatchObject({ open: true, tone: 'warning', showCancel: true, busy: false });
    expect(confirming.onCancel).toBe(actions.onCancelConfirm);
    expect(confirming.onConfirm).toBe(actions.onConfirm);

    const closing = resolveRemoteWindowCloseDialogProjection({ phase: 'closing' }, actions);
    expect(closing).toMatchObject({ open: true, tone: 'warning', showCancel: false, busy: true });
    expect(closing.onConfirm).toBeUndefined();

    const unsupported = resolveRemoteWindowCloseDialogProjection(
      { phase: 'unsupported', message: '该远端目标不支持远程关闭。' },
      actions,
    );
    expect(unsupported).toMatchObject({ tone: 'warning', confirmLabel: '本地退出', showCancel: false });
    expect(unsupported.onConfirm).toBe(actions.onExitLocal);

    for (const phase of ['not_closed', 'unverified', 'failed'] as const) {
      const outcome = resolveRemoteWindowCloseDialogProjection({ phase, message: 'x' }, actions);
      expect(outcome).toMatchObject({ tone: 'error', showCancel: true, confirmLabel: '重试', cancelLabel: '本地退出' });
      expect(outcome.onCancel).toBe(actions.onExitLocal);
    }
  });

  it('maps typed remote-close results and failures onto close outcomes', () => {
    expect(resolveRemoteWindowCloseResult({ status: 'closed' })).toEqual({ kind: 'closed' });
    expect(resolveRemoteWindowCloseResult({ status: 'not_closed' })).toMatchObject({ kind: 'outcome', phase: 'not_closed' });
    expect(resolveRemoteWindowCloseResult({ status: 'unsupported', error: 'no route' })).toEqual({
      kind: 'outcome',
      phase: 'unsupported',
      message: 'no route',
    });
    expect(resolveRemoteWindowCloseResult({ status: 'failed', error: 'boom' })).toEqual({
      kind: 'outcome',
      phase: 'failed',
      message: 'boom',
    });
    expect(resolveRemoteWindowCloseResult(undefined)).toMatchObject({ kind: 'outcome', phase: 'unverified' });
  });

  it('renders route and network delay separately from frame delay', () => {
    expect(formatRemoteWindowRouteLatency({ routeLabel: '局域网直连', networkRttMs: 12, frameLatencyMs: null }))
      .toBe('局域网直连 · 12 ms');
    expect(formatRemoteWindowRouteLatency({ routeLabel: '中继', networkRttMs: 86.4, frameLatencyMs: 41.6 }))
      .toBe('中继 · 86 ms · 帧延迟 42 ms');
  });

  it('keeps the two delays apart when the route is not resolved yet', () => {
    // A known RTT without a route must not be dropped, and must not be
    // promoted into a route label.
    expect(formatRemoteWindowRouteLatency({ routeLabel: null, networkRttMs: 12, frameLatencyMs: null }))
      .toBe('网络 12 ms');
    expect(formatRemoteWindowRouteLatency({ routeLabel: null, networkRttMs: null, frameLatencyMs: 33 }))
      .toBe('帧延迟 33 ms');
  });

  it('renders nothing when every fact is unknown instead of showing zero', () => {
    expect(formatRemoteWindowRouteLatency(null)).toBeNull();
    expect(formatRemoteWindowRouteLatency({ routeLabel: null, networkRttMs: null, frameLatencyMs: null })).toBeNull();
    expect(formatRemoteWindowRouteLatency({ routeLabel: '  ', networkRttMs: null, frameLatencyMs: null })).toBeNull();
    expect(formatRemoteWindowRouteLatency({ routeLabel: null, networkRttMs: Number.NaN, frameLatencyMs: null })).toBeNull();
  });

  it('maps only known traversal paths to a route label', () => {
    expect(resolveRemoteWindowRouteLabel('lan')).toBe('局域网直连');
    expect(resolveRemoteWindowRouteLabel('rtc-relay')).toBe('中继');
    // An unresolved or unknown path must not become a fake route name.
    expect(resolveRemoteWindowRouteLabel(null)).toBeNull();
    expect(resolveRemoteWindowRouteLabel(undefined)).toBeNull();
    expect(resolveRemoteWindowRouteLabel('unknown-path')).toBeNull();
  });

  it('adjusts only remote window height in computeRemoteWindowAspectResizeSize while preserving width', () => {
    const target = appTarget('com.apple.TextEdit');
    target.videoTarget.windowBoundsTopLeftPx = { x: 100, y: 100, width: 1200, height: 800 };
    target.capture.displayBoundsTopLeftPx = { x: 0, y: 0, width: 3840, height: 2160 };
    expect(computeRemoteWindowAspectResizeSize({
      target,
      surfaceSize: { width: 720, height: 1080 },
      force: true,
      resizePolicy: 'resize-remote',
    })).toEqual({ width: 1200, height: 1800 });
    // PPI-aligned mode scales remote window width to match comfortable device font size
    expect(computeRemoteWindowAspectResizeSize({
      target,
      surfaceSize: { width: 412, height: 824 },
      force: true,
      resizePolicy: 'resize-remote-ppi',
      devicePixelRatio: 3,
    })).toEqual({ width: 536, height: 1072 });
  });

  it('deduplicates repeated resize requests for the same stream and stable target dimensions', () => {
    const target = {
      streamTargetId: 'app-1',
      geometryPolicy: 'adapt',
      streamMode: 'interactive',
      inputTarget: { kind: 'macos-window', targetId: 'app-1' },
      inputRoute: 'os-event',
      focusPolicy: 'bring-to-focus',
      videoTarget: {
        kind: 'app-window',
        pid: 123,
        windowId: 'app-1',
        title: 'TextEdit',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
      },
      capture: {
        displayBoundsTopLeftPx: { x: 0, y: 0, width: 3840, height: 2160 },
      },
    } as any;
    const state = {
      phase: 'targetLocked',
      mode: 'fullscreen',
      streamStarted: true,
      streamId: 's-1',
      target,
    } as any;
    const lastKeyRef = { current: null as string | null };
    const resizeTargetWindow = vi.fn(() => 'req-1');

    dispatchRemoteWindowAspectResize({
      state,
      activeSessionId: 'sess-1',
      surfaceSize: { width: 412, height: 824 },
      force: false,
      resizePolicy: 'resize-remote-ppi',
      lastKeyRef,
      resizeTargetWindow,
    });
    // A repeated projection must not dispatch the same source dimensions again.
    dispatchRemoteWindowAspectResize({
      state,
      activeSessionId: 'sess-1',
      surfaceSize: { width: 412, height: 824 },
      force: true,
      resizePolicy: 'resize-remote-ppi',
      lastKeyRef,
      resizeTargetWindow,
    });
    expect(resizeTargetWindow).toHaveBeenCalledTimes(1);
  });

  it.each(['preserve', 'unknown', 'view', 'pane', 'desktop', 'desktop-bundle', 'composite', 'preserve-policy', 'no-sender'] as const)(
    'does not resize a source with %s', (reason) => {
      const target = appTarget('com.apple.TextEdit');
      if (reason === 'preserve') target.geometryPolicy = 'preserve';
      if (reason === 'unknown') delete target.geometryPolicy;
      if (reason === 'view') target.streamMode = 'view';
      if (reason === 'pane') target.videoTarget.kind = 'iterm2-pane';
      if (reason === 'desktop') target.videoTarget.pid = 0;
      if (reason === 'desktop-bundle') target.videoTarget.appBundleId = 'com.zterm.desktop';
      if (reason === 'composite') target.compositeWindows = [
        { windowId: 'other', title: 'Other', ownerName: 'Safari', windowBoundsTopLeftPx: target.videoTarget.windowBoundsTopLeftPx },
      ];
      const sender = vi.fn();
      const lastKeyRef = { current: null as string | null };
      dispatchRemoteWindowAspectResize({
        state: { phase: 'targetLocked', mode: 'fullscreen', streamStarted: true, streamId: 'stream', target } as any,
        activeSessionId: 'session', surfaceSize: { width: 1280, height: 700 }, force: true,
        resizePolicy: reason === 'preserve-policy' ? 'preserve-remote' : 'resize-remote',
        lastKeyRef, resizeTargetWindow: reason === 'no-sender' ? undefined : sender,
      });
      expect(sender).not.toHaveBeenCalled();
      expect(lastKeyRef.current).toBeNull();
    },
  );

  it.each([[1600, 300], [300, 1600]])('uses the true stable %sx%s target aspect without orientation clamps', (width, height) => {
    const target = appTarget('com.apple.TextEdit');
    const size = computeRemoteWindowAspectResizeSize({ target, surfaceSize: { width, height }, force: true, displayOrientation: 'portrait' })!;
    expect(size.height).toBe(Math.round(size.width / (width / height)));
  });

  it('computes 4-corner bottom dock layout with mutual avoidance and IME lift', () => {
    const collapsed = resolveRemoteWindowBottomDockLayout({
      imeOpen: false,
      bottomInsetPx: 0,
      bottomChromeInsetPx: 0,
      quickBarExpanded: false,
      inputDockExpanded: false,
    });
    expect(collapsed.shortcutPillBottom).toBe(REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.cornerPillBottomPx);
    expect(collapsed.inputPillBottom).toBe(REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.cornerPillBottomPx);
    expect(collapsed.quickBarBottom).toBe(REMOTE_WINDOW_FOUR_CORNER_CONFIG.bottomDocks.dockBaseBottomPx);

    const bothExpandedWithIme = resolveRemoteWindowBottomDockLayout({
      imeOpen: true,
      bottomInsetPx: 300,
      bottomChromeInsetPx: 40,
      quickBarExpanded: true,
      inputDockExpanded: true,
    });
    expect(bothExpandedWithIme.imeLift).toBe(260);
    expect(bothExpandedWithIme.shortcutPillBottom).toBe(2);
    expect(bothExpandedWithIme.inputPillBottom).toBe(2);
    expect(bothExpandedWithIme.inputDockBottom).toBe(48);
    expect(bothExpandedWithIme.quickBarBottom).toBe(48 + 98 + 8);
  });

  it('resolves persistent bottom-dock reserve height declaratively across modes and supports table swap', () => {
    const base: RemoteWindowPersistentBottomDockReserveInput = {
      phase: 'targetLocked',
      mode: 'fullscreen',
      showBottomDock: true,
      pipActive: false,
      androidMinimalChrome: false,
      immersiveFullscreen: false,
      landscapeFullscreen: false,
      sideRailsActive: false,
      workspaceSplit: false,
      workspaceQuad: false,
      workspacePaneZoomed: false,
      workspacePreviewTile: false,
    };

    expect(resolveRemoteWindowPersistentBottomDockReservePx(base)).toBe(REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_PX);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, workspaceSplit: true, workspaceQuad: true })).toBe(56);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, workspaceSplit: true, workspacePaneZoomed: true })).toBe(56);

    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, phase: 'pickerOpen' })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, mode: 'floating' })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, showBottomDock: false })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, pipActive: true })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, androidMinimalChrome: true })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, immersiveFullscreen: true })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, landscapeFullscreen: true })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, sideRailsActive: true })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, workspaceSplit: true, workspaceQuad: true, workspacePreviewTile: true })).toBe(0);
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, workspaceSplit: true, workspaceQuad: false, workspacePaneZoomed: false })).toBe(0);

    // Table-swap behavioral verification: swapping the rule table changes the decision without code changes.
    const swappedTable = [
      { id: 'custom-quad', applies: (input: RemoteWindowPersistentBottomDockReserveInput) => input.workspaceQuad, reservePx: 72 },
      ...REMOTE_WINDOW_PERSISTENT_BOTTOM_DOCK_RESERVE_RULES,
    ];
    expect(resolveRemoteWindowPersistentBottomDockReservePx({ ...base, workspaceSplit: true, workspaceQuad: true }, swappedTable)).toBe(72);
    expect(resolveRemoteWindowPersistentBottomDockReservePx(base, swappedTable)).toBe(56);
  });

  it('bounds hung WebRTC stats liveness probes with a timeout instead of stalling foreground recovery', async () => {
    vi.useFakeTimers();
    try {
      const alivePromise = probeRemoteWindowStatsSampleWithTimeout(
        async () => ({ framesDecoded: 10 }),
        (sample) => sample.framesDecoded > 0,
        2500,
      );
      await expect(alivePromise).resolves.toBe(true);

      const hungPromise = probeRemoteWindowStatsSampleWithTimeout(
        () => new Promise<{ framesDecoded: number }>(() => {}),
        (sample) => sample.framesDecoded > 0,
        2500,
      );
      vi.advanceTimersByTime(2500);
      await expect(hungPromise).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
