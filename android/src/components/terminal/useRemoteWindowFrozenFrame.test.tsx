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

  it('never overwrites a crisp frozen frame with a preview thumbnail or tiny degraded video frame', () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    const canvasRef = createRef<HTMLCanvasElement | null>();
    const destination = document.createElement('canvas');
    destination.width = 1080;
    destination.height = 1920;
    (canvasRef as { current: HTMLCanvasElement | null }).current = destination;

    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 1080, configurable: true },
      videoHeight: { value: 1920, configurable: true },
    });
    const videoRef = createRef<HTMLVideoElement | null>();
    (videoRef as { current: HTMLVideoElement | null }).current = video;

    const preview = document.createElement('canvas');
    preview.width = 180;
    preview.height = 220;
    preview.setAttribute('data-preview-ready', '1');
    const targetKey = 'app-window:crisp-guard-test';
    const previewCanvasMap = new Map<string, HTMLCanvasElement>([[targetKey, preview]]);

    const { result, rerender } = renderHook(
      ({ decoded, streaming, frameSize }: { decoded: boolean; streaming: boolean; frameSize: { width: number; height: number } }) =>
        useRemoteWindowFrozenFrame({
          canvasRef,
          previewCanvasMap,
          videoRef,
          targetKey,
          frameSize,
          cropped: false,
          decoded,
          streaming,
        }),
      { initialProps: { decoded: true, streaming: true, frameSize: { width: 1080, height: 1920 } } },
    );

    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 1080, height: 1920 });

    // Leaving streaming with video unready must NOT overwrite crisp frame with preview thumbnail.
    Object.defineProperty(video, 'readyState', { value: 0, configurable: true });
    rerender({ decoded: false, streaming: false, frameSize: { width: 1080, height: 1920 } });
    act(() => {
      expect(result.current.captureNow()).toBe(false);
    });
    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 1080, height: 1920 });

    // Tiny degraded decoded video frame (< 360px) must NOT overwrite crisp (>= 480px) frame.
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 240, configurable: true },
      videoHeight: { value: 320, configurable: true },
    });
    rerender({ decoded: true, streaming: true, frameSize: { width: 240, height: 320 } });
    act(() => {
      expect(result.current.captureNow()).toBe(false);
    });
    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 1080, height: 1920 });
    result.current.buffer.clear(targetKey);
  });

  it('uses previewCanvas only as initial fallback when no frozen frame exists yet', () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    const canvasRef = createRef<HTMLCanvasElement | null>();
    (canvasRef as { current: HTMLCanvasElement | null }).current = document.createElement('canvas');

    const preview = document.createElement('canvas');
    preview.width = 180;
    preview.height = 220;
    preview.setAttribute('data-preview-ready', '1');
    const targetKey = 'app-window:preview-initial-fallback-test';
    const previewCanvasMap = new Map<string, HTMLCanvasElement>([[targetKey, preview]]);

    const { result } = renderHook(() =>
      useRemoteWindowFrozenFrame({
        canvasRef,
        previewCanvasMap,
        targetKey,
        frameSize: null,
        cropped: false,
        decoded: false,
        streaming: false,
      }),
    );

    act(() => {
      expect(result.current.captureNow()).toBe(true);
    });
    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 180, height: 220 });
    result.current.buffer.clear(targetKey);
  });

  it('crops atlas frozen frames against decoded video dimensions instead of focused slot frameSize', () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    const canvasRef = createRef<HTMLCanvasElement | null>();
    (canvasRef as { current: HTMLCanvasElement | null }).current = document.createElement('canvas');

    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 1800, configurable: true },
      videoHeight: { value: 1000, configurable: true },
    });
    const videoRef = createRef<HTMLVideoElement | null>();
    (videoRef as { current: HTMLVideoElement | null }).current = video;

    const targetKey = 'app-window:atlas-full-slot-crop-test';
    const { result } = renderHook(() =>
      useRemoteWindowFrozenFrame({
        canvasRef,
        videoRef,
        targetKey,
        frameSize: { width: 900, height: 1000 },
        cropped: true,
        atlasLayout: { canvasWidth: 1800, canvasHeight: 1000 },
        focusedSlot: { offsetX: 0, offsetY: 0, width: 900, height: 1000 },
        decoded: true,
        streaming: true,
      }),
    );

    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 900, 1000, 0, 0, 900, 1000);
    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 900, height: 1000 });
    result.current.buffer.clear(targetKey);
  });

  it('scales ABR-downsampled atlas crop offsets and dimensions from decoded video size', () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    const canvasRef = createRef<HTMLCanvasElement | null>();
    (canvasRef as { current: HTMLCanvasElement | null }).current = document.createElement('canvas');

    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 1200, configurable: true },
      videoHeight: { value: 500, configurable: true },
    });
    const videoRef = createRef<HTMLVideoElement | null>();
    (videoRef as { current: HTMLVideoElement | null }).current = video;

    const targetKey = 'app-window:atlas-abr-scaled-crop-test';
    const { result } = renderHook(() =>
      useRemoteWindowFrozenFrame({
        canvasRef,
        videoRef,
        targetKey,
        frameSize: { width: 1200, height: 1000 },
        cropped: true,
        atlasLayout: { canvasWidth: 2400, canvasHeight: 1000 },
        focusedSlot: { offsetX: 1200, offsetY: 0, width: 1200, height: 1000 },
        decoded: true,
        streaming: true,
      }),
    );

    expect(drawImage).toHaveBeenCalledWith(video, 600, 0, 600, 500, 0, 0, 600, 500);
    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 600, height: 500 });
    result.current.buffer.clear(targetKey);
  });

  it('does not overwrite a crisp frozen frame when atlas video aspect mismatches layout aspect', () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    const canvasRef = createRef<HTMLCanvasElement | null>();
    (canvasRef as { current: HTMLCanvasElement | null }).current = document.createElement('canvas');

    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 1800, configurable: true },
      videoHeight: { value: 1000, configurable: true },
    });
    const videoRef = createRef<HTMLVideoElement | null>();
    (videoRef as { current: HTMLVideoElement | null }).current = video;

    const targetKey = 'app-window:atlas-aspect-mismatch-test';
    const { result, rerender } = renderHook(
      ({ atlasLayout }: { atlasLayout: { canvasWidth: number; canvasHeight: number } }) =>
        useRemoteWindowFrozenFrame({
          canvasRef,
          videoRef,
          targetKey,
          frameSize: { width: 900, height: 1000 },
          cropped: true,
          atlasLayout,
          focusedSlot: { offsetX: 0, offsetY: 0, width: 900, height: 1000 },
          decoded: true,
          streaming: true,
        }),
      { initialProps: { atlasLayout: { canvasWidth: 1800, canvasHeight: 1000 } } },
    );

    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 900, height: 1000 });
    drawImage.mockClear();

    Object.defineProperties(video, {
      videoWidth: { value: 900, configurable: true },
      videoHeight: { value: 1000, configurable: true },
    });
    rerender({ atlasLayout: { canvasWidth: 1800, canvasHeight: 1000 } });
    act(() => {
      expect(result.current.captureNow()).toBe(false);
    });
    expect(drawImage).not.toHaveBeenCalled();
    expect(result.current.buffer.getFrameSize(targetKey)).toEqual({ width: 900, height: 1000 });
    result.current.buffer.clear(targetKey);
  });
});
