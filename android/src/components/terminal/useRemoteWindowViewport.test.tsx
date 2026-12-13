// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import {
  applyRemoteWindowTargetCatalog,
  beginRemoteWindowTargetEnumeration,
  enterRemoteWindowFullscreen,
  initialRemoteWindowOverlayState,
  selectRemoteWindowTarget,
} from '../../lib/remote-window-overlay-runtime';
import { useRemoteWindowViewport } from './useRemoteWindowViewport';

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
});
