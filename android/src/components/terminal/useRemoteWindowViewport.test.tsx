// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { RemoteWindowOverlay } from './RemoteWindowOverlay';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  applyRemoteWindowTargetCatalog,
  beginRemoteWindowTargetEnumeration,
  enterRemoteWindowFullscreen,
  initialRemoteWindowOverlayState,
  selectRemoteWindowTarget,
} from '../../lib/remote-window-overlay-runtime';
import {
  REMAINING_KEYBOARD_OVERLAY_MODE_TABLE,
  resolveRemainingKeyboardOverlayPx,
  useRemoteWindowViewport,
} from './useRemoteWindowViewport';
import { resolveZoomedContentRect } from './remote-window-overlay-geometry';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const target: RemoteWindowStreamTargetManifest = {
  streamTargetId: 'target',
  videoTarget: {
    kind: 'app-window',
    appBundleId: 'com.example.app',
    pid: 42,
    windowId: 'window',
    title: 'Example',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
  },
  inputTarget: { kind: 'app-window' },
  streamMode: 'interactive',
  focusPolicy: 'bring-to-focus',
  inputRoute: 'os-event',
  capture: {
    source: 'ScreenCaptureKit',
    coordinateSpace: 'macos-top-left-px',
    scale: 1,
    createdAt: '2026-08-19T00:00:00.000Z',
  },
};

function lockedState(fullscreen = false) {
  const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
  const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
    requestId: 'catalog',
    targets: [target],
  });
  const locked = selectRemoteWindowTarget(picker, target.streamTargetId);
  return fullscreen ? enterRemoteWindowFullscreen(locked) : locked;
}

describe('useRemoteWindowViewport geometry owner', () => {
  it('keeps the whole quad primary visible even when the focused source is taller than the remaining space', () => {
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 1320, 1524);
    const options = {
      state: lockedState(true), workspaceSplit: true, workspaceQuad: true,
      focusedWindowSlotRef: { current: null }, videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null }, bottomChromeInsetPx: 0, bottomInsetPx: 0, onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook((frame) => useRemoteWindowViewport({
      ...options, receiverFrameSize: frame,
    }), { initialProps: { width: 900, height: 1000 } });
    for (const source of [{ width: 900, height: 1000 }, { width: 750, height: 1000 }]) {
      rerender(source);
      const view = result.current;
      expect(view.baseSurfaceSize).toEqual({ width: 1320, height: 1524 });
      const rect = resolveZoomedContentRect(view.baseSurfaceSize!, source, view.fullscreenViewport, view.fullscreenDisplayMode).content;
      expect(rect.width).toBeCloseTo(Math.min(1320, 1524 * source.width / source.height));
      expect(rect.top).toBeGreaterThanOrEqual(0);
      expect(rect.top + rect.height).toBeLessThanOrEqual(1524);
    }
  });
  it('scrolls a split stream locally, maps the tap to the revealed content and removes local scroll on unsplit', async () => {
    const sendInput = vi.fn();
    const startStream = vi.fn(async (_session: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId, mediaStream: { id: streamId } as MediaStream,
    }));
    const launch = { nonce: 1, sessionId: 'panel', target };
    const panel = (split: boolean) => <RemoteWindowOverlay workspacePane workspaceSlotId="book/panel" workspaceFocused workspaceSplit={split}
      activeSessionId="panel" sendInput={sendInput} startStream={startStream} pendingStreamLaunchIntent={launch}
      requestTargets={async () => ({ requestId: 'panel', targets: [target] })} />;
    const { rerender } = render(panel(true));
    const video = await screen.findByTestId('remote-window-video');
    const surface = screen.getByTestId('remote-window-video-surface');
    const content = screen.getByTestId('remote-window-video-content');
    const pan = screen.getByTestId('remote-window-pan-layer');
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 200));
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(content.style.width).toBe('400px'));
    expect(content.style.height).toBe('300px');
    const touch = { pointerId: 1, pointerType: 'touch', clientX: 200, clientY: 160, button: 0, buttons: 1 };
    fireEvent.pointerDown(surface, touch);
    fireEvent.pointerMove(surface, { ...touch, clientY: 10 });
    fireEvent.pointerUp(surface, { ...touch, clientY: 10, buttons: 0 });
    await waitFor(() => expect(pan.style.transform).toContain('-100px'));
    expect(sendInput).not.toHaveBeenCalled();
    fireEvent.pointerDown(surface, touch);
    fireEvent.pointerUp(surface, { ...touch, buttons: 0 });
    await waitFor(() => expect(sendInput).toHaveBeenCalled());
    const click = sendInput.mock.calls.find(([, payload]) => payload.event.kind === 'click');
    expect(click?.[1].event.normalizedY).toBeCloseTo(260 / 300, 3);
    rerender(panel(false));
    await waitFor(() => expect(content.style.height).toBe('200px'));
    expect(parseFloat(content.style.width)).toBeCloseTo(800 / 3, 2);
    expect(pan.style.transform).toBe('translate3d(0px, 0px, 0)');
    expect(screen.getByTestId('remote-window-video')).toBe(video);
    expect(startStream).toHaveBeenCalledOnce();
  });

  it('fits split panes by width and pans to both exact vertical limits without changing the measured pane', () => {
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 400, 200);
    const source = { width: 600, height: 900 };
    const options = {
      state: lockedState(true), receiverFrameSize: source,
      focusedWindowSlotRef: { current: null }, videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null }, bottomChromeInsetPx: 0, bottomInsetPx: 0, onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(({ split, frame }) => useRemoteWindowViewport({
      ...options, receiverFrameSize: frame, workspaceSplit: split,
    }), { initialProps: { split: true, frame: source } });
    const content = () => resolveZoomedContentRect(result.current.baseSurfaceSize!, source, result.current.fullscreenViewport).content;
    const pan = (panY: number, scale = 1) => act(() => {
      result.current.setFullscreenViewport({ scale, panX: 0, panY });
      result.current.commitFullscreenViewport();
    });
    expect(result.current.surfaceSize).toEqual({ width: 400, height: 200 });
    expect(content()).toEqual({ left: 0, top: 0, width: 400, height: 600 });
    pan(-1000);
    expect(content().top).toBe(-400);
    pan(1000);
    expect(content().top).toBe(0);
    pan(-1000, 2);
    expect(content().top + content().height).toBe(200);
    pan(-1000);
    rerender({ split: false, frame: source });
    expect(content().height).toBe(200);
    expect(content().top).toBe(0);
    rerender({ split: true, frame: { width: 1600, height: 600 } });
    pan(-1000);
    expect(result.current.fullscreenViewport.panY).toBe(0);
    expect(result.current.baseSurfaceSize).toEqual(result.current.surfaceSize);
    rerender({ split: false, frame: source });
    pan(-20, 2);
    rerender({ split: true, frame: source });
    expect(result.current.fullscreenViewport).toEqual({ scale: 1, panX: 0, panY: 0 });
    pan(-500, 3);
    rerender({ split: false, frame: source });
    expect(result.current.fullscreenViewport).toEqual({ scale: 2, panX: 0, panY: -20 });
  });

  it.each(['ime', 'pip', 'portrait-docks'] as const)('does not treat %s surface changes as rotation and applies the actual orientation after release', async (reason) => {
    window.localStorage.setItem('zterm:remote-window:fullscreen-display-mode-v2', 'fit');
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 1280);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 400, width: 800, height: 400, toJSON: () => ({}),
    });
    const options = {
      state: lockedState(true), receiverFrameSize: { width: 800, height: 600 },
      focusedWindowSlotRef: { current: null }, videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null }, bottomChromeInsetPx: 0, onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(({ blocked }) => useRemoteWindowViewport({
      ...options, bottomInsetPx: blocked && reason === 'ime' ? 600 : 0,
      pipActive: blocked && reason === 'pip',
    }), { initialProps: { blocked: true } });
    if (reason !== 'portrait-docks') {
      vi.stubGlobal('innerWidth', 1280);
      vi.stubGlobal('innerHeight', 800);
    }
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(result.current.viewportDebugSnapshot?.window).toBe(reason === 'portrait-docks' ? '800x1280' : '1280x800'));
    expect(result.current.fullscreenDisplayMode).toBe('fit');
    expect(result.current.landscapeFullscreen).toBe(false);
    rerender({ blocked: false });
    if (reason !== 'portrait-docks') {
      expect(result.current.landscapeFullscreen).toBe(true);
    }
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(result.current.landscapeFullscreen).toBe(true));
    expect(result.current.fullscreenDisplayMode).toBe('fill');
    expect(window.localStorage.getItem('zterm:remote-window:fullscreen-display-mode-v2')).toBe('fit');
    act(() => result.current.setFullscreenDisplayMode('fit'));
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(result.current.viewportDebugSnapshot?.event).toContain('resize'));
    expect(result.current.fullscreenDisplayMode).toBe('fit');
  });

  it('preserves explicit zoom through rotation and IME without changing the saved display preference', async () => {
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 1280);
    const surface = document.createElement('div');
    let width = 800;
    let height = 1100;
    surface.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) });
    const options = {
      state: lockedState(true), receiverFrameSize: { width: 800, height: 600 },
      focusedWindowSlotRef: { current: null }, videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null }, bottomChromeInsetPx: 0, onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(({ inset }) => useRemoteWindowViewport({ ...options, bottomInsetPx: inset }), { initialProps: { inset: 0 } });
    act(() => {
      result.current.setFullscreenViewport({ scale: 2, panX: 0, panY: 0 });
      result.current.commitFullscreenViewport();
    });
    expect(result.current.fullscreenViewport.scale).toBe(2);
    width = 1280;
    height = 700;
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(result.current.surfaceSize?.width).toBe(1280));
    expect(result.current.fullscreenViewport.scale).toBe(2);
    rerender({ inset: 300 });
    expect(result.current.fullscreenViewport.scale).toBe(2);
    expect(result.current.baseSurfaceSize).toEqual({ width: 1280, height: 700 });
    rerender({ inset: 0 });
    expect(result.current.fullscreenViewport.scale).toBe(2);
    width = 800;
    height = 1100;
    vi.stubGlobal('innerWidth', 800);
    vi.stubGlobal('innerHeight', 1280);
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(result.current.surfaceSize?.width).toBe(800));
    expect(result.current.fullscreenViewport.scale).toBe(2);
  });

  it('moves a fitted frame only by its overlap with a corner card and restores it on close', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 800);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
    const options = {
      state: lockedState(true), receiverFrameSize: { width: 800, height: 600 },
      focusedWindowSlotRef: { current: null }, videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null }, bottomChromeInsetPx: 0, bottomInsetPx: 0, onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook((height: number) =>
      useRemoteWindowViewport({ ...options, extraBottomDockHeightPx: height }), { initialProps: 0 });
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 800 }));
    rerender(160);
    expect(result.current.fullscreenViewport.panY).toBe(0);
    rerender(300);
    expect(result.current.fullscreenViewport).toEqual({ scale: 1, panX: 0, panY: -50 });
    rerender(0);
    expect(result.current.fullscreenViewport.panY).toBe(0);
  });

  it('lifts panY for docked bottom occlusion in landscapeFullscreen even when baseRect.top is zero', async () => {
    vi.stubGlobal('innerWidth', 900);
    vi.stubGlobal('innerHeight', 800);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 900, 800);
    const options = {
      state: lockedState(true), receiverFrameSize: { width: 900, height: 800 },
      focusedWindowSlotRef: { current: null }, videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null }, bottomChromeInsetPx: 0, bottomInsetPx: 0, onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook((height: number) =>
      useRemoteWindowViewport({ ...options, extraBottomDockHeightPx: height }), { initialProps: 0 });
    await waitFor(() => expect(result.current.landscapeFullscreen).toBe(true));
    rerender(320);
    expect(result.current.fullscreenViewport.panY).toBe(-320);
    rerender(0);
    expect(result.current.fullscreenViewport.panY).toBe(0);
  });

  it('measures the surface and owns deterministic double-tap/reset state', async () => {
    const surface = document.createElement('div');
    surface.getBoundingClientRect = vi.fn(() => ({
      x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, toJSON: () => ({}),
    }));
    const onResetGestures = vi.fn();
    const focusedWindowSlotRef = { current: null };
    const videoSurfaceRef = { current: surface };
    const floatingOverlayRef = { current: null };
    const state = lockedState(true);
    const receiverFrameSize = { width: 800, height: 600 };
    const { result } = renderHook(() => useRemoteWindowViewport({
      state,
      receiverFrameSize,
      focusedWindowSlotRef,
      videoSurfaceRef,
      floatingOverlayRef,
      bottomInsetPx: 0,
      bottomChromeInsetPx: 0,
      onResetGestures,
    }));

    await waitFor(() => expect(result.current.surfaceSize).toEqual({ width: 400, height: 800 }));
    act(() => result.current.handleDoubleTapZoom(200, 300));
    expect(result.current.fullscreenViewport.scale).toBe(2);
    act(() => result.current.resetFullscreenViewport());
    expect(result.current.fullscreenViewport).toEqual({ scale: 1, panX: 0, panY: 0 });
    expect(onResetGestures).toHaveBeenCalledTimes(1);
    expect(result.current.viewportDebugSnapshot?.surface).toContain('400x800');
  });

  it('applies IME chrome pan only in fullscreen', async () => {
    const surface = document.createElement('div');
    surface.getBoundingClientRect = vi.fn(() => ({
      x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, toJSON: () => ({}),
    }));
    const focusedWindowSlotRef = { current: null };
    const videoSurfaceRef = { current: surface };
    const floatingOverlayRef = { current: null };
    const onResetGestures = vi.fn();
    const state = lockedState(true);
    const receiverFrameSize = { width: 800, height: 600 };
    const { result } = renderHook(() => useRemoteWindowViewport({
      state,
      receiverFrameSize,
      focusedWindowSlotRef,
      videoSurfaceRef,
      floatingOverlayRef,
      bottomInsetPx: 300,
      bottomChromeInsetPx: 50,
      onResetGestures,
    }));
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBeLessThanOrEqual(0));
  });

  it('coalesces hot-path viewport writes into one display-frame commit', async () => {
    const surface = document.createElement('div');
    surface.getBoundingClientRect = vi.fn(() => ({
      x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, toJSON: () => ({}),
    }));
    let frameCallback: FrameRequestCallback | null = null;
    const requestAnimationFrame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frameCallback = callback;
      return 41;
    });
    const state = lockedState(true);
    const focusedWindowSlotRef = { current: null };
    const videoSurfaceRef = { current: surface };
    const floatingOverlayRef = { current: null };
    const receiverFrameSize = { width: 800, height: 600 };
    const onResetGestures = vi.fn();
    const { result } = renderHook(() => useRemoteWindowViewport({
      state,
      receiverFrameSize,
      focusedWindowSlotRef,
      videoSurfaceRef,
      floatingOverlayRef,
      bottomInsetPx: 0,
      bottomChromeInsetPx: 0,
      onResetGestures,
    }));
    await waitFor(() => expect(result.current.surfaceSize).toEqual({ width: 400, height: 800 }));
    requestAnimationFrame.mockClear();

    act(() => {
      result.current.setFullscreenViewport({ scale: 2, panX: 10, panY: 20 });
      result.current.setFullscreenViewport({ scale: 2, panX: 30, panY: 40 });
    });
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(result.current.fullscreenViewport.scale).toBe(1);
    expect(result.current.fullscreenViewportRef.current).toMatchObject({ scale: 2, panX: 30 });

    act(() => frameCallback?.(0));
    expect(result.current.fullscreenViewport).toMatchObject({ scale: 2, panX: 30 });
  });

  it('top-aligns quad primary video in portrait to remove gap below previews while centering landscape quad', async () => {
    vi.stubGlobal('innerWidth', 412);
    vi.stubGlobal('innerHeight', 915);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 412, 620);
    const source = { width: 900, height: 900 };
    const options = {
      state: lockedState(true),
      receiverFrameSize: source,
      workspaceSplit: true,
      workspaceQuad: true,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 0,
      bottomInsetPx: 0,
      onResetGestures: vi.fn(),
    };
    const { result } = renderHook(() => useRemoteWindowViewport(options));
    expect(result.current.verticalAlign).toBe('top');
    const portraitRect = resolveZoomedContentRect(
      result.current.baseSurfaceSize!,
      source,
      result.current.fullscreenViewport,
      result.current.fullscreenDisplayMode,
      result.current.verticalAlign,
    ).content;
    expect(portraitRect).toEqual({ left: 0, top: 0, width: 412, height: 412 });

    vi.stubGlobal('innerWidth', 915);
    vi.stubGlobal('innerHeight', 412);
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 620, 412);
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(result.current.verticalAlign).toBe('center'));
  });

  it('preserves manual upward lift across rerenders/docks and resets cleanly via resetFullscreenViewport', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 800);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
    const options = {
      state: lockedState(true),
      receiverFrameSize: { width: 800, height: 600 },
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 0,
      bottomInsetPx: 0,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook((height: number) =>
      useRemoteWindowViewport({ ...options, extraBottomDockHeightPx: height }), { initialProps: 0 });
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 800 }));
    expect(result.current.manualLiftPx).toBe(0);

    act(() => {
      result.current.liftFullscreenViewportBy(-140);
      result.current.commitFullscreenViewport();
    });
    expect(result.current.fullscreenViewport.panY).toBe(-140);
    expect(result.current.manualLiftPx).toBe(140);

    // Rerendering with dock height changes does not snap manual lift back to 0.
    rerender(80);
    rerender(0);
    expect(result.current.fullscreenViewport.panY).toBe(-140);
    expect(result.current.manualLiftPx).toBe(140);

    act(() => result.current.toggleFullscreenManualLift());
    expect(result.current.fullscreenViewport.panY).toBe(0);
    expect(result.current.manualLiftPx).toBe(0);

    act(() => result.current.toggleFullscreenManualLift());
    expect(result.current.fullscreenViewport.panY).toBe(-220);
    expect(result.current.manualLiftPx).toBe(220);

    act(() => result.current.resetFullscreenViewport());
    expect(result.current.fullscreenViewport).toEqual({ scale: 1, panX: 0, panY: 0 });
    expect(result.current.manualLiftPx).toBe(0);
  });

  it('lifts panY for built-in PC keyboard occlusion in quad (上多下大) layout, keeps lift under pan clamping, and restores on close', async () => {
    vi.stubGlobal('innerWidth', 412);
    vi.stubGlobal('innerHeight', 915);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 412, 620);
    const source = { width: 900, height: 1000 };
    const options = {
      state: lockedState(true),
      receiverFrameSize: source,
      workspaceSplit: true,
      workspaceQuad: true,
      workspacePaneZoomed: false,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 0,
      bottomInsetPx: 0,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (height: number) => useRemoteWindowViewport({ ...options, extraBottomDockHeightPx: height }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(result.current.verticalAlign).toBe('top'));
    expect(result.current.fullscreenViewport.panY).toBe(0);

    // baseRect height = 412 * (1000/900) = 457.78, visibleBottom = 620 - 340 = 280 -> overlap = 178
    rerender(340);
    expect(result.current.fullscreenViewport.panY).toBe(-178);

    // Clamping manual pan keeps the upward lift allowance while PC keyboard is open.
    act(() => {
      result.current.setFullscreenViewport({ scale: 1, panX: 0, panY: -178 });
      result.current.commitFullscreenViewport();
    });
    expect(result.current.fullscreenViewport.panY).toBe(-178);

    rerender(0);
    expect(result.current.fullscreenViewport.panY).toBe(0);
  });

  it('lifts panY for PC keyboard occlusion in 2-pane widthFit split and restores cleanly when closed', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 800);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    const source = { width: 400, height: 350 };
    const options = {
      state: lockedState(true),
      receiverFrameSize: source,
      workspaceSplit: true,
      workspaceQuad: false,
      workspacePaneZoomed: false,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 0,
      bottomInsetPx: 0,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (height: number) => useRemoteWindowViewport({ ...options, extraBottomDockHeightPx: height }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize?.height).toBe(350));
    expect(result.current.fullscreenViewport.panY).toBe(0);

    // clipHeight=300, totalLiftPx=180 -> visibleBottom=120, baseRect.height=350 -> overlap=230
    rerender(180);
    expect(result.current.fullscreenViewport.panY).toBe(-230);

    rerender(0);
    expect(result.current.fullscreenViewport.panY).toBe(0);
  });

  it('locks pre-IME base surface size across adjustResize race and lifts tapped input box above the keyboard', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 615);
    let currentRect = new DOMRect(0, 0, 400, 615);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => currentRect;
    const lastTappedNormalizedYRef = { current: 0.715 as number | null }; // 948 / 1326
    const baseOptions = {
      state: lockedState(true),
      receiverFrameSize: { width: 1160, height: 1326 },
      workspaceSplit: false,
      workspaceQuad: false,
      workspacePaneZoomed: false,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 48,
      bottomInsetPx: 48,
      lastTappedNormalizedYRef,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (keyboardOcclusionPx: number) => useRemoteWindowViewport({ ...baseOptions, keyboardOcclusionPx }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 615 }));

    // OS shrinks WebView 1 frame BEFORE keyboardOcclusionPx arrives.
    currentRect = new DOMRect(0, 0, 400, 335);
    act(() => { window.dispatchEvent(new Event('resize')); });
    await waitFor(() => expect(result.current.surfaceSize?.height).toBe(335));

    // keyboardOcclusionPx arrives while bottomInsetPx stays at chrome-only 48 (adjustResize).
    rerender(280);
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 615 }));
    // baseRect height = 400 * (1326/1160) = 457.24, top = (615 - 457.24)/2 = 78.88
    // tapY = 78.88 + 0.715 * 457.24 = 405.81, visibleBottom = 335, targetMaxY = 291 -> lift = -115
    expect(result.current.fullscreenViewport.panY).toBeLessThan(0);
    const baseRectHeight = 400 * (1326 / 1160);
    const baseRectTop = (615 - baseRectHeight) / 2;
    const tapYAfterLift = baseRectTop + 0.715 * baseRectHeight + result.current.fullscreenViewport.panY;
    expect(tapYAfterLift).toBeLessThanOrEqual(335);
    expect(tapYAfterLift).toBeGreaterThanOrEqual(24);

    // Keyboard closes and WebView restores to 615 -> panY resets cleanly to 0.
    currentRect = new DOMRect(0, 0, 400, 615);
    act(() => { window.dispatchEvent(new Event('resize')); });
    rerender(0);
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(0));
  });

  it('lifts overlay keyboard identically without surface shrink and restores on close', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 615);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 400, 615);
    const baseOptions = {
      state: lockedState(true),
      receiverFrameSize: { width: 1160, height: 1326 },
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 48,
      bottomInsetPx: 48,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (keyboardOcclusionPx: number) => useRemoteWindowViewport({ ...baseOptions, keyboardOcclusionPx }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 615 }));

    rerender(280);
    // baseRect bottom = 78.88 + 457.24 = 536.12, visibleBottom = 615 - 280 = 335 -> overlap = 201
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-201));

    rerender(0);
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(0));
  });

  it('preserves pre-IME baseSurfaceSize after >2s dwell when RESIZE_CONTENT shrinks before keyboardOcclusionPx arrives', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('innerWidth', 400);
      vi.stubGlobal('innerHeight', 615);
      let currentRect = new DOMRect(0, 0, 400, 615);
      const surface = document.createElement('div');
      surface.getBoundingClientRect = () => currentRect;
      const lastTappedNormalizedYRef = { current: 0.715 as number | null };
      const baseOptions = {
        state: lockedState(true),
        receiverFrameSize: { width: 1160, height: 1326 },
        workspaceSplit: false,
        workspaceQuad: false,
        workspacePaneZoomed: false,
        focusedWindowSlotRef: { current: null },
        videoSurfaceRef: { current: surface },
        floatingOverlayRef: { current: null },
        bottomChromeInsetPx: 48,
        bottomInsetPx: 48,
        lastTappedNormalizedYRef,
        onResetGestures: vi.fn(),
      };
      const { result, rerender } = renderHook(
        (keyboardOcclusionPx: number) => useRemoteWindowViewport({ ...baseOptions, keyboardOcclusionPx }),
        { initialProps: 0 },
      );
      expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 615 });

      // Simulate user reading the stream for 3s (> 800ms history prune window).
      act(() => { vi.advanceTimersByTime(3000); });

      // ArkWeb RESIZE_CONTENT shrinks surface 1 frame before keyboardOcclusionPx arrives.
      currentRect = new DOMRect(0, 0, 400, 335);
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
      });
      expect(result.current.surfaceSize?.height).toBe(335);

      rerender(280);
      expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 615 });
      expect(result.current.fullscreenViewport.panY).toBeLessThan(0);

      // Closing keyboard restores height and resets panY.
      currentRect = new DOMRect(0, 0, 400, 615);
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
      });
      rerender(0);
      expect(result.current.fullscreenViewport.panY).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps widthFit split keyboard lift intact across subsequent resize/pip-settle clamps without tripping manualPanActive', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 800);
    let currentRect = new DOMRect(0, 0, 400, 300);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => currentRect;
    const source = { width: 400, height: 350 };
    const options = {
      state: lockedState(true),
      receiverFrameSize: source,
      workspaceSplit: true,
      workspaceQuad: false,
      workspacePaneZoomed: false,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 0,
      bottomInsetPx: 0,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (height: number) => useRemoteWindowViewport({ ...options, extraBottomDockHeightPx: height }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize?.height).toBe(350));

    rerender(180);
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-230));

    // Trigger resize (simulating pip-settle-120) while widthFit keyboard lift is active.
    act(() => { window.dispatchEvent(new Event('resize')); });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-230));

    // Subsequent keyboard height increase must still auto-lift (manualPanActive not tripped).
    rerender(210);
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-260));

    rerender(0);
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(0));
  });

  it('subtracts persistentBottomDockReservePx from expanded dock and quickBar lifts without double-counting', async () => {
    vi.stubGlobal('innerWidth', 412);
    vi.stubGlobal('innerHeight', 915);
    const surface = document.createElement('div');
    // Surface already excludes the 56px persistent bottom dock reserve band (860 - 56 = 804).
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 412, 804);
    const quickBar = document.createElement('div');
    quickBar.getBoundingClientRect = () => new DOMRect(0, 636, 412, 168);
    const source = { width: 412, height: 804 };
    const baseOptions = {
      state: lockedState(true),
      receiverFrameSize: source,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 0,
      persistentBottomDockReservePx: 56,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      ({ bottomInsetPx, extraBottomDockHeightPx, quickBarMounted }: { bottomInsetPx: number; extraBottomDockHeightPx: number; quickBarMounted: boolean }) =>
        useRemoteWindowViewport({
          ...baseOptions,
          quickBarDockRef: { current: quickBarMounted ? quickBar : null },
          bottomInsetPx,
          extraBottomDockHeightPx,
        }),
      { initialProps: { bottomInsetPx: 0, extraBottomDockHeightPx: 0, quickBarMounted: false } },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize?.height).toBe(804));
    expect(result.current.fullscreenViewport.panY).toBe(0);

    // Collapsed dock + IME open (300px): lifts by 300px relative to the reserved surface.
    rerender({ bottomInsetPx: 300, extraBottomDockHeightPx: 0, quickBarMounted: false });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-300));

    // Expanded composer (146px, IME closed): subtracts 56px already reserved -> lifts 90px instead of 146px.
    rerender({ bottomInsetPx: 0, extraBottomDockHeightPx: 146, quickBarMounted: false });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-90));

    // Expanded quickBar (168px) + IME open (300px): lifts 300 + (168 - 56) = 412px with no double-counting.
    rerender({ bottomInsetPx: 300, extraBottomDockHeightPx: 168, quickBarMounted: true });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-412));
  });

  it('ignores nav-bar-inflated keyboardOcclusionPx on RESIZE_CONTENT and caps bottom-edge tap lift at overlapPx', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 580);
    let currentRect = new DOMRect(0, 0, 400, 580);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => currentRect;
    const lastTappedNormalizedYRef = { current: 0.92 as number | null };
    const baseOptions = {
      state: lockedState(true),
      receiverFrameSize: { width: 1160, height: 1326 },
      workspaceSplit: false,
      workspaceQuad: false,
      workspacePaneZoomed: false,
      focusedWindowSlotRef: { current: null },
      videoSurfaceRef: { current: surface },
      floatingOverlayRef: { current: null },
      bottomChromeInsetPx: 48,
      bottomInsetPx: 48,
      persistentBottomDockReservePx: 56,
      lastTappedNormalizedYRef,
      onResetGestures: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (keyboardOcclusionPx: number) => useRemoteWindowViewport({ ...baseOptions, keyboardOcclusionPx }),
      { initialProps: 0 },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 580 }));

    // ArkWeb RESIZE_CONTENT shrinks surface by 270px (580 -> 310) while HarmonyOS reports 340px (includes nav bar).
    currentRect = new DOMRect(0, 0, 400, 310);
    act(() => { window.dispatchEvent(new Event('resize')); });
    await waitFor(() => expect(result.current.surfaceSize?.height).toBe(310));
    rerender(340);

    // baseRect height = 400 * (1326/1160) = 457.24, top = 61.38, bottom = 518.62
    // visibleBottomPx = 310 (no phantom remainingKeyboardOverlayPx), overlapPx = round(518.62 - 310) = 209
    const baseRectHeight = 400 * (1326 / 1160);
    const baseRectTop = (580 - baseRectHeight) / 2;
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-209));
    expect(Math.round(baseRectTop + baseRectHeight + result.current.fullscreenViewport.panY)).toBeGreaterThanOrEqual(310);

    // Close keyboard -> panY resets cleanly to 0.
    currentRect = new DOMRect(0, 0, 400, 580);
    act(() => { window.dispatchEvent(new Event('resize')); });
    rerender(0);
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(0));
  });

  it('caps overlay IME bottom-edge tap lift at overlapPx while preserving mid-window clearance and skips lift when window fits', async () => {
    vi.stubGlobal('innerWidth', 400);
    vi.stubGlobal('innerHeight', 615);
    const surface = document.createElement('div');
    surface.getBoundingClientRect = () => new DOMRect(0, 0, 400, 615);
    const tallFrame = { width: 1160, height: 1326 };
    const shortFrame = { width: 400, height: 260 };
    const locked = lockedState(true);
    const focusedWindowSlotRef = { current: null };
    const videoSurfaceRef = { current: surface };
    const floatingOverlayRef = { current: null };
    const onResetGestures = vi.fn();
    const lastTappedNormalizedYRef = { current: 0.96 as number | null };
    const { result, rerender } = renderHook(
      ({ keyboardOcclusionPx, receiverFrameSize }: { keyboardOcclusionPx: number; receiverFrameSize: { width: number; height: number } }) =>
        useRemoteWindowViewport({
          state: locked,
          receiverFrameSize,
          focusedWindowSlotRef,
          videoSurfaceRef,
          floatingOverlayRef,
          bottomChromeInsetPx: 48,
          bottomInsetPx: keyboardOcclusionPx > 0 ? 48 + keyboardOcclusionPx : 48,
          keyboardOcclusionPx,
          lastTappedNormalizedYRef,
          onResetGestures,
        }),
      { initialProps: { keyboardOcclusionPx: 0, receiverFrameSize: tallFrame } },
    );
    await waitFor(() => expect(result.current.baseSurfaceSize).toEqual({ width: 400, height: 615 }));

    // Bottom-edge tap (0.96): baseRect bottom = 536.12, visibleBottom = 335 -> overlap = 201 (must not over-lift to -227).
    rerender({ keyboardOcclusionPx: 280, receiverFrameSize: tallFrame });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-201));

    // Mid-window tap (0.715): rawTapLift = 115 <= 201, retains 44px margin above visibleBottom.
    lastTappedNormalizedYRef.current = 0.715;
    rerender({ keyboardOcclusionPx: 279, receiverFrameSize: tallFrame });
    rerender({ keyboardOcclusionPx: 280, receiverFrameSize: tallFrame });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(-115));

    // Short window that already fits above visibleBottom (overlapPx = 0): bottom tap must not lift.
    lastTappedNormalizedYRef.current = 0.96;
    rerender({ keyboardOcclusionPx: 160, receiverFrameSize: shortFrame });
    await waitFor(() => expect(result.current.fullscreenViewport.panY).toBe(0));
  });

  it('evaluates remaining keyboard overlay via WASM table and flips behavior on table swap', () => {
    expect(
      resolveRemainingKeyboardOverlayPx({
        effectiveKeyboardOcclusionPx: 340,
        keyboardLiftPx: 0,
        shrunkByOsPx: 270,
      }),
    ).toBe(0);
    expect(
      resolveRemainingKeyboardOverlayPx({
        effectiveKeyboardOcclusionPx: 340,
        keyboardLiftPx: 40,
        shrunkByOsPx: 270,
      }),
    ).toBe(40);
    expect(
      resolveRemainingKeyboardOverlayPx({
        effectiveKeyboardOcclusionPx: 280,
        keyboardLiftPx: 280,
        shrunkByOsPx: 0,
      }),
    ).toBe(280);

    const swapped = REMAINING_KEYBOARD_OVERLAY_MODE_TABLE.map((row) =>
      row.osShrunkViewport === true && row.hasRemainingLift === false
        ? { ...row, mode: 'raw-difference' as const }
        : row,
    );
    expect(
      resolveRemainingKeyboardOverlayPx(
        {
          effectiveKeyboardOcclusionPx: 340,
          keyboardLiftPx: 0,
          shrunkByOsPx: 270,
        },
        swapped,
      ),
    ).toBe(70);
  });

  it('keeps pre-IME base height across delayed RESIZE_CONTENT keyboard signal and synthesizes height when mounted with IME open', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('innerWidth', 965);
      vi.stubGlobal('innerHeight', 925);
      let height = 900;
      const surface = document.createElement('div');
      surface.getBoundingClientRect = () => new DOMRect(0, 0, 740, height);
      const stableState = lockedState(true);
      const receiverFrameSize = { width: 900, height: 1200 };
      const focusedWindowSlotRef = { current: null };
      const videoSurfaceRef = { current: surface };
      const floatingOverlayRef = { current: null };
      const onResetGestures = vi.fn();
      const { result, rerender } = renderHook(
        ({ keyboardOcclusionPx }: { keyboardOcclusionPx: number }) => useRemoteWindowViewport({
          state: stableState,
          receiverFrameSize,
          focusedWindowSlotRef,
          videoSurfaceRef,
          floatingOverlayRef,
          bottomChromeInsetPx: 0,
          bottomInsetPx: 0,
          keyboardOcclusionPx,
          onResetGestures,
        }),
        { initialProps: { keyboardOcclusionPx: 0 } },
      );

      expect(result.current.baseSurfaceSize).toEqual({ width: 740, height: 900 });

      // Simulate HarmonyOS ArkWeb RESIZE_CONTENT shrinking the surface 1200ms before keyboardOcclusionPx arrives.
      height = 520;
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(1200);
      });
      rerender({ keyboardOcclusionPx: 380 });
      expect(result.current.baseSurfaceSize).toEqual({ width: 740, height: 900 });

      // Simulate mounting a pane while HarmonyOS IME is already open under RESIZE_CONTENT.
      const mountedSurface = document.createElement('div');
      mountedSurface.getBoundingClientRect = () => new DOMRect(0, 0, 740, 520);
      const mountedVideoSurfaceRef = { current: mountedSurface };
      const mountedFocusedSlotRef = { current: null };
      const mountedOverlayRef = { current: null };
      const mountedOnReset = vi.fn();
      const mounted = renderHook(() => useRemoteWindowViewport({
        state: stableState,
        receiverFrameSize,
        focusedWindowSlotRef: mountedFocusedSlotRef,
        videoSurfaceRef: mountedVideoSurfaceRef,
        floatingOverlayRef: mountedOverlayRef,
        bottomChromeInsetPx: 0,
        bottomInsetPx: 0,
        keyboardOcclusionPx: 380,
        onResetGestures: mountedOnReset,
      }));
      expect(mounted.result.current.baseSurfaceSize).toEqual({ width: 740, height: 900 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reproduces HarmonyOS folded portrait quad RESIZE_CONTENT with stale tap: keeps base height and lifts bottom input above dock', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T04:00:00.000Z'));
      vi.stubGlobal('innerWidth', 412);
      vi.stubGlobal('innerHeight', 580);
      let height = 580;
      const surface = document.createElement('div');
      surface.getBoundingClientRect = () => new DOMRect(0, 0, 412, height);
      const locked = lockedState(true);
      const receiverFrameSize = { width: 1160, height: 1464 };
      const focusedWindowSlotRef = { current: null };
      const videoSurfaceRef = { current: surface };
      const floatingOverlayRef = { current: null };
      const onResetGestures = vi.fn();
      const lastTappedNormalizedYRef = {
        current: { normalizedY: 0.28, atMs: Date.now() - 8000 } as number | { normalizedY: number; atMs: number } | null,
      };
      const { result, rerender } = renderHook(
        ({ keyboardOcclusionPx }: { keyboardOcclusionPx: number }) => useRemoteWindowViewport({
          state: locked,
          receiverFrameSize,
          focusedWindowSlotRef,
          videoSurfaceRef,
          floatingOverlayRef,
          bottomChromeInsetPx: 48,
          bottomInsetPx: 48,
          keyboardOcclusionPx,
          persistentBottomDockReservePx: 56,
          workspaceQuad: true,
          lastTappedNormalizedYRef,
          onResetGestures,
        }),
        { initialProps: { keyboardOcclusionPx: 0 } },
      );

      expect(result.current.baseSurfaceSize).toEqual({ width: 412, height: 580 });
      expect(result.current.verticalAlign).toBe('top');

      // ArkWeb RESIZE_CONTENT shrinks the viewport from 580 -> 260 while keyboard reports 320px.
      height = 260;
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
      });
      rerender({ keyboardOcclusionPx: 320 });
      expect(result.current.baseSurfaceSize).toEqual({ width: 412, height: 580 });
      // baseRect height = 412 * (1464/1160) = 520, visibleBottom = 260 -> overlap = 260 -> stale tap lifts full -260.
      expect(result.current.fullscreenViewport.panY).toBe(-260);
      expect(result.current.imeActive).toBe(true);

      // Fresh upper-half tap keeps top URL bar visible (panY = 0).
      lastTappedNormalizedYRef.current = { normalizedY: 0.12, atMs: Date.now() - 500 };
      rerender({ keyboardOcclusionPx: 319 });
      rerender({ keyboardOcclusionPx: 320 });
      expect(result.current.fullscreenViewport.panY).toBe(0);

      // Closing keyboard restores height and resets panY cleanly.
      height = 580;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      rerender({ keyboardOcclusionPx: 0 });
      expect(result.current.fullscreenViewport.panY).toBe(0);
      expect(result.current.imeActive).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers pre-IME height from actualLayoutShrinkPx when ResizeObserver fired before imeActive and tracks live pane width', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T05:30:00.000Z'));
      vi.stubGlobal('innerWidth', 394);
      vi.stubGlobal('innerHeight', 387);
      let rect = new DOMRect(0, 0, 394, 611);
      const surface = document.createElement('div');
      surface.getBoundingClientRect = () => rect;
      const locked = lockedState(true);
      const receiverFrameSize = { width: 1160, height: 1464 };
      const focusedWindowSlotRef = { current: null };
      const videoSurfaceRef = { current: surface };
      const floatingOverlayRef = { current: null };
      const onResetGestures = vi.fn();

      const { result, rerender } = renderHook(
        ({
          keyboardOcclusionPx,
          actualLayoutShrinkPx,
          orientationLandscape,
        }: {
          keyboardOcclusionPx: number;
          actualLayoutShrinkPx: number;
          orientationLandscape: boolean;
        }) => useRemoteWindowViewport({
          state: locked,
          receiverFrameSize,
          focusedWindowSlotRef,
          videoSurfaceRef,
          floatingOverlayRef,
          bottomChromeInsetPx: 48,
          bottomInsetPx: 48,
          keyboardOcclusionPx,
          actualLayoutShrinkPx,
          orientationLandscape,
          persistentBottomDockReservePx: 56,
          workspaceQuad: true,
          onResetGestures,
        }),
        {
          initialProps: {
            keyboardOcclusionPx: 0,
            actualLayoutShrinkPx: 0,
            orientationLandscape: false,
          },
        },
      );

      expect(result.current.baseSurfaceSize).toEqual({ width: 394, height: 611 });
      expect(result.current.verticalAlign).toBe('top');

      // Simulate race: width narrows (e.g. rail) and height shrinks >3s before keyboardOcclusionPx arrives.
      rect = new DOMRect(0, 0, 298, 331);
      act(() => {
        vi.advanceTimersByTime(4000);
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
      });
      rerender({
        keyboardOcclusionPx: 280,
        actualLayoutShrinkPx: 280,
        orientationLandscape: false,
      });

      // Live width 298 is preserved (no stale 394 right-edge clip) and pre-IME height recovers via actualLayoutShrinkPx.
      expect(result.current.baseSurfaceSize).toEqual({ width: 298, height: 611 });
      expect(result.current.verticalAlign).toBe('top');
      expect(result.current.fullscreenViewport.panY).toBeLessThan(0);
      expect(result.current.imeActive).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lifts fully when explicit keyboard request clears a fresh upper-half click anchor', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-31T05:35:00.000Z'));
      vi.stubGlobal('innerWidth', 394);
      vi.stubGlobal('innerHeight', 667);
      let height = 580;
      const surface = document.createElement('div');
      surface.getBoundingClientRect = () => new DOMRect(0, 0, 394, height);
      const locked = lockedState(true);
      const receiverFrameSize = { width: 1160, height: 1464 };
      const focusedWindowSlotRef = { current: null };
      const videoSurfaceRef = { current: surface };
      const floatingOverlayRef = { current: null };
      const onResetGestures = vi.fn();
      const lastTappedNormalizedYRef = {
        current: { normalizedY: 0.12, atMs: Date.now() - 300 } as number | { normalizedY: number; atMs: number } | null,
      };
      const { result, rerender } = renderHook(
        ({ keyboardOcclusionPx, actualLayoutShrinkPx }: { keyboardOcclusionPx: number; actualLayoutShrinkPx: number }) =>
          useRemoteWindowViewport({
            state: locked,
            receiverFrameSize,
            focusedWindowSlotRef,
            videoSurfaceRef,
            floatingOverlayRef,
            bottomChromeInsetPx: 48,
            bottomInsetPx: 48,
            keyboardOcclusionPx,
            actualLayoutShrinkPx,
            orientationLandscape: false,
            persistentBottomDockReservePx: 56,
            workspaceQuad: true,
            lastTappedNormalizedYRef,
            onResetGestures,
          }),
        { initialProps: { keyboardOcclusionPx: 0, actualLayoutShrinkPx: 0 } },
      );

      // Fresh upper-half tap keeps panY at 0 initially.
      height = 300;
      act(() => {
        window.dispatchEvent(new Event('resize'));
        vi.advanceTimersByTime(50);
      });
      rerender({ keyboardOcclusionPx: 280, actualLayoutShrinkPx: 280 });
      expect(result.current.fullscreenViewport.panY).toBe(0);

      // Explicit keyboard / input corner toggle clears tap anchor -> full overlap lift.
      lastTappedNormalizedYRef.current = null;
      rerender({ keyboardOcclusionPx: 279, actualLayoutShrinkPx: 279 });
      rerender({ keyboardOcclusionPx: 280, actualLayoutShrinkPx: 280 });
      expect(result.current.fullscreenViewport.panY).toBeLessThan(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
