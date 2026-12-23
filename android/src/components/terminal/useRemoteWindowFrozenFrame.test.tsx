// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRemoteWindowFrozenFrame } from './useRemoteWindowFrozenFrame';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useRemoteWindowFrozenFrame', () => {
  it('captures reactively, exposes synchronous captureNow(), captures on background entry, and paints via useLayoutEffect', () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    const canvasRef = createRef<HTMLCanvasElement | null>();
    const destination = document.createElement('canvas');
    destination.width = 800;
    destination.height = 600;
    (canvasRef as { current: HTMLCanvasElement | null }).current = destination;

    const videoRef = createRef<HTMLVideoElement | null>();
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 1280, configurable: true },
      videoHeight: { value: 720, configurable: true },
    });
    (videoRef as { current: HTMLVideoElement | null }).current = video;

    const { result, rerender } = renderHook(
      ({ decoded, appForegroundActive }: { decoded: boolean; appForegroundActive: boolean }) =>
        useRemoteWindowFrozenFrame({
          canvasRef,
          videoRef,
          targetKey: 'app-window:1',
          frameSize: { width: 1280, height: 720 },
          cropped: false,
          decoded,
          streaming: decoded,
          appForegroundActive,
        }),
      { initialProps: { decoded: false, appForegroundActive: true } },
    );

    expect(result.current.available).toBe(false);

    act(() => {
      expect(result.current.captureNow()).toBe(true);
    });
    expect(result.current.available).toBe(true);
    expect(drawImage).toHaveBeenCalled();

    // Background transition triggers an immediate capture.
    drawImage.mockClear();
    rerender({ decoded: true, appForegroundActive: true });
    const countAfterDecoded = drawImage.mock.calls.length;
    expect(countAfterDecoded).toBeGreaterThan(0);

    rerender({ decoded: true, appForegroundActive: false });
    expect(drawImage.mock.calls.length).toBeGreaterThan(countAfterDecoded);

    // Dropping decoded state paints the stored frame synchronously in useLayoutEffect.
    drawImage.mockClear();
    rerender({ decoded: false, appForegroundActive: true });
    expect(drawImage).toHaveBeenCalled();
  });

  it('paints to a dedicated 2D canvas even when sourceCanvasRef is a WebGL canvas returning null for 2d, and survives remount', () => {
    const drawImage = vi.fn();
    const webglSource = document.createElement('canvas');
    webglSource.width = 600;
    webglSource.height = 800;
    const frozenDest = document.createElement('canvas');
    frozenDest.width = 600;
    frozenDest.height = 800;

    vi.spyOn(webglSource, 'getContext').mockReturnValue(null);
    vi.spyOn(frozenDest, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
      return this === webglSource ? null : kind === '2d' ? ({ drawImage } as unknown as CanvasRenderingContext2D) : null;
    });

    const sourceCanvasRef = createRef<HTMLCanvasElement | null>();
    (sourceCanvasRef as { current: HTMLCanvasElement | null }).current = webglSource;
    const canvasRef = createRef<HTMLCanvasElement | null>();
    (canvasRef as { current: HTMLCanvasElement | null }).current = frozenDest;

    const targetKey = 'app-window:webgl-remount-test';
    const first = renderHook(() =>
      useRemoteWindowFrozenFrame({
        canvasRef,
        sourceCanvasRef,
        targetKey,
        frameSize: { width: 600, height: 800 },
        cropped: false,
        decoded: false,
        streaming: false,
      }),
    );

    act(() => {
      expect(first.result.current.captureNow()).toBe(true);
    });
    expect(first.result.current.available).toBe(true);
    first.unmount();

    drawImage.mockClear();
    const second = renderHook(() =>
      useRemoteWindowFrozenFrame({
        canvasRef,
        sourceCanvasRef,
        targetKey,
        frameSize: { width: 600, height: 800 },
        cropped: false,
        decoded: false,
        streaming: false,
      }),
    );
    expect(second.result.current.available).toBe(true);
    expect(drawImage).toHaveBeenCalled();
    second.result.current.buffer.clear(targetKey);
  });
});
