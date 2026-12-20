// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRemoteWindowCompositeCanvas } from './useRemoteWindowCompositeCanvas';
import type { RemoteWindowDecodedFrame } from './useRemoteWindowPlayback';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useRemoteWindowCompositeCanvas projection owner', () => {
  it('keeps the complete atlas slot at its own aspect ratio until CSS fits the preview, without cropping the main canvas', () => {
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2 }, videoWidth: { value: 1920 }, videoHeight: { value: 1080 },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const thumb = document.createElement('canvas');
    Object.defineProperties(thumb, { clientWidth: { value: 160 }, clientHeight: { value: 120 } });
    const main = { drawImage: vi.fn() };
    const small = { clearRect: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? main : null)) as unknown as HTMLCanvasElement['getContext'];
    thumb.getContext = vi.fn(() => small) as unknown as HTMLCanvasElement['getContext'];
    const windows = ['app-window:123:11', 'app-window:123:12'].map((windowId, i) => ({
      windowId, offsetX: 5000 * i, offsetY: 0, width: 5000, height: 5000,
    }));
    let draw!: (frame: RemoteWindowDecodedFrame) => void;
    const options = {
      layout: { windows, canvasWidth: 10000, canvasHeight: 10000 },
      overviewCropVisible: false, receiverMediaStream: receiver, overviewMediaStream: null,
      videoElementRef: { current: video }, overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null }, focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() }, workspaceAtlasPreviews: new Map([['app-window:123:12', thumb]]),
      subscribeDecodedFrame: vi.fn((callback: typeof draw) => { draw = callback; return () => {}; }),
    };
    const { rerender } = renderHook((i) => useRemoteWindowCompositeCanvas({ ...options, focusedWindow: windows[i] }), { initialProps: 0 });
    expect(thumb.hasAttribute('data-preview-ready')).toBe(false);
    act(() => draw({ video, lane: 'focus', presentedFrames: 1 }));
    expect(small.drawImage).toHaveBeenCalledWith(video, 960, 0, 960, 540, 0, 15, 160, 90);
    expect(thumb.width).toBe(160);
    expect(thumb.height).toBe(120);
    expect(small.fillRect).toHaveBeenCalledWith(0, 0, 160, 120);
    expect(thumb.hasAttribute('data-preview-ready')).toBe(true);
    expect(thumb.dataset.paneSourceAspect).toBe(String(960 / 540));
    expect(focus.dataset.paneSourceAspect).toBe(String(960 / 540));
    const writes = new MutationObserver(() => {});
    writes.observe(thumb, { attributes: true });
    writes.observe(focus, { attributes: true });
    act(() => {
      for (let i = 1; i <= 30; i++) draw({ video, lane: 'focus', presentedFrames: i });
    });
    expect(writes.takeRecords()).toHaveLength(0);
    writes.disconnect();
    expect(main.drawImage).toHaveBeenCalledTimes(30);
    expect(small.drawImage).toHaveBeenCalledTimes(1);
    expect(small.fillRect).toHaveBeenCalledTimes(1);
    rerender(1);
    expect(main.drawImage).toHaveBeenLastCalledWith(video, 960, 0, 960, 540, 0, 0, 960, 540);
    rerender(0);
    expect(main.drawImage).toHaveBeenLastCalledWith(video, 0, 0, 960, 540, 0, 0, 960, 540);
    windows[1] = { ...windows[1], width: 2500 };
    rerender(1);
    expect(thumb.dataset.paneSourceAspect).toBe(String(480 / 540));
    expect(focus.dataset.paneSourceAspect).toBe(String(480 / 540));
    expect(options.subscribeDecodedFrame).toHaveBeenCalledTimes(1);
  });

  it('skips full-frame canvas copy for non-composite streams when layout is null', () => {
    const receiver = { getTracks: () => [] } as unknown as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 3840, configurable: true },
      videoHeight: { value: 2160, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const context = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? context : null)) as unknown as HTMLCanvasElement['getContext'];
    let subscriber: ((frame: RemoteWindowDecodedFrame) => void) | null = null;

    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: null,
      focusedWindow: null,
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      preserveSourceResolution: true,
      thumbnailCanvasRefs: { current: new Map() },
      subscribeDecodedFrame: (callback) => {
        subscriber = callback;
        return () => { subscriber = null; };
      },
    }));

    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 1 }));

    expect(context.drawImage).not.toHaveBeenCalled();
  });

  it('skips focus canvas drawImage when layout is null even across video resizes', () => {
    const receiver = { getTracks: () => [] } as unknown as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1280, configurable: true },
      videoHeight: { value: 720, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const context = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? context : null)) as unknown as HTMLCanvasElement['getContext'];
    let subscriber: ((frame: RemoteWindowDecodedFrame) => void) | null = null;

    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: null,
      focusedWindow: null,
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      subscribeDecodedFrame: (callback) => {
        subscriber = callback;
        return () => { subscriber = null; };
      },
    }));

    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 1 }));
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 786 });
    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 2 }));
    expect(context.drawImage).not.toHaveBeenCalled();
  });

  it('crops the visible focus canvas from the daemon canvas layout', () => {
    const receiver = { getTracks: () => [] } as unknown as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1920, configurable: true },
      videoHeight: { value: 1080, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const context = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? context : null)) as unknown as HTMLCanvasElement['getContext'];
    const focusedWindow = { windowId: 'focus', offsetX: 560, offsetY: 324, width: 800, height: 600 };
    let subscriber: ((frame: RemoteWindowDecodedFrame) => void) | null = null;

    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows: [focusedWindow], canvasWidth: 1920, canvasHeight: 1080 },
      focusedWindow,
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      subscribeDecodedFrame: (callback) => {
        subscriber = callback;
        return () => { subscriber = null; };
      },
    }));

    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 1 }));

    expect(focus.width).toBe(800);
    expect(focus.height).toBe(600);
    expect(context.drawImage).toHaveBeenCalledWith(video, 560, 324, 800, 600, 0, 0, 800, 600);
  });

  it('draws overview and thumbnails once per decoded frame with cached contexts', async () => {
    const requestAnimationFrame = vi.spyOn(window, 'requestAnimationFrame');
    const receiver = { getTracks: () => [] } as unknown as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1920, configurable: true },
      videoHeight: { value: 1080, configurable: true },
    });
    const overviewStream = { getTracks: () => [] } as unknown as MediaStream;
    video.srcObject = overviewStream;
    const requestVideoFrameCallback = vi.fn();
    Object.assign(video, { requestVideoFrameCallback });
    const overview = document.createElement('canvas');
    overview.width = 320;
    overview.height = 180;
    const thumbnail = document.createElement('canvas');
    thumbnail.width = 160;
    thumbnail.height = 90;
    const overviewContext = { clearRect: vi.fn(), drawImage: vi.fn() };
    const thumbnailContext = { clearRect: vi.fn(), drawImage: vi.fn() };
    overview.getContext = vi.fn(() => overviewContext) as unknown as HTMLCanvasElement['getContext'];
    thumbnail.getContext = vi.fn(() => thumbnailContext) as unknown as HTMLCanvasElement['getContext'];
    const slot = { windowId: 'window-1', offsetX: 10, offsetY: 20, width: 800, height: 600 };
    let unsubscribe: (() => void) | null = null;
    let subscriber: ((frame: RemoteWindowDecodedFrame) => void) | null = null;
    const hook = renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows: [slot], canvasWidth: 1920, canvasHeight: 1080 },
      focusedWindow: slot,
      overviewCropVisible: true,
      receiverMediaStream: receiver,
      overviewMediaStream: overviewStream,
      videoElementRef: { current: null },
      overviewVideoElementRef: { current: video },
      overviewCanvasRef: { current: overview },
      thumbnailCanvasRefs: { current: new Map([['window-1', thumbnail]]) },
      subscribeDecodedFrame: (callback) => {
        subscriber = callback;
        unsubscribe = () => {};
        return () => { unsubscribe = null; };
      },
    }));

    expect(requestAnimationFrame).not.toHaveBeenCalled();
    expect(requestVideoFrameCallback).not.toHaveBeenCalled();
    await waitFor(() => expect(subscriber).not.toBeNull());
    act(() => subscriber?.({ video, lane: 'overview', presentedFrames: 1 }));
    expect(overviewContext.drawImage).toHaveBeenCalledTimes(1);
    expect(thumbnailContext.drawImage).toHaveBeenCalledTimes(1);
    expect(thumbnailContext.clearRect).toHaveBeenCalledWith(0, 0, 160, 90);
    expect(overview.getContext).toHaveBeenCalledTimes(1);
    expect(thumbnail.getContext).toHaveBeenCalledTimes(1);

    act(() => subscriber?.({ video, lane: 'overview', presentedFrames: 1 }));
    expect(overviewContext.drawImage).toHaveBeenCalledTimes(1);
    expect(thumbnailContext.drawImage).toHaveBeenCalledTimes(1);
    act(() => subscriber?.({ video, lane: 'overview', presentedFrames: 2 }));
    expect(overviewContext.drawImage).toHaveBeenCalledTimes(2);
    expect(thumbnailContext.drawImage).toHaveBeenCalledTimes(2);
    expect(overview.getContext).toHaveBeenCalledTimes(1);
    expect(thumbnail.getContext).toHaveBeenCalledTimes(1);

    hook.unmount();
    expect(unsubscribe).toBeNull();
  });

  it('draws composite focus once for each unique decoded frame without a display-rAF loop', () => {
    const receiver = { getTracks: () => [] } as unknown as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1280, configurable: true },
      videoHeight: { value: 720, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const context = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? context : null)) as unknown as HTMLCanvasElement['getContext'];
    const slot = { windowId: 'focus', offsetX: 0, offsetY: 0, width: 1280, height: 720 };
    let subscriber: ((frame: RemoteWindowDecodedFrame) => void) | null = null;

    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows: [slot], canvasWidth: 1280, canvasHeight: 720 },
      focusedWindow: slot,
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      subscribeDecodedFrame: (callback) => {
        subscriber = callback;
        return () => { subscriber = null; };
      },
    }));

    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 4 }));
    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 4 }));
    act(() => subscriber?.({ video, lane: 'focus', presentedFrames: 5 }));
    expect(context.drawImage).toHaveBeenCalledTimes(2);
    expect((focus.getContext as ReturnType<typeof vi.fn>).mock.calls.filter(([id]) => id === '2d')).toHaveLength(1);
    expect(focus.width).toBe(1280);
    expect(focus.height).toBe(720);
    expect(subscriber).not.toBeNull();
  });

  it('does not register RVFC when focus drawing is subscribed to playback frames', () => {
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1280, configurable: true },
      videoHeight: { value: 720, configurable: true },
    });
    const requestVideoFrameCallback = vi.fn();
    Object.assign(video, { requestVideoFrameCallback });
    const focus = document.createElement('canvas');
    const context = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? context : null)) as unknown as HTMLCanvasElement['getContext'];

    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: null,
      focusedWindow: null,
      overviewCropVisible: false,
      receiverMediaStream: { getTracks: () => [] } as unknown as MediaStream,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      subscribeDecodedFrame: () => () => {},
    }));

    expect(requestVideoFrameCallback).not.toHaveBeenCalled();
  });

  it('does not report missing decoded-frame callback because playback owns RVFC capability', () => {
    const onProjectionError = vi.fn();
    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: null,
      focusedWindow: null,
      overviewCropVisible: false,
      receiverMediaStream: { getTracks: () => [] } as unknown as MediaStream,
      overviewMediaStream: null,
      videoElementRef: { current: document.createElement('video') },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: document.createElement('canvas') },
      thumbnailCanvasRefs: { current: new Map() },
      subscribeDecodedFrame: () => () => {},
      onProjectionError,
    }));
    expect(onProjectionError).not.toHaveBeenCalled();
  });

  it('does not schedule drawing without receiver truth', () => {
    const requestAnimationFrame = vi.spyOn(window, 'requestAnimationFrame');
    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows: [], canvasWidth: 1920, canvasHeight: 1080 },
      focusedWindow: null,
      overviewCropVisible: false,
      receiverMediaStream: null,
      overviewMediaStream: null,
      videoElementRef: { current: null },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      thumbnailCanvasRefs: { current: new Map() },
    }));
    expect(requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('staggers ready atlas thumbnail redraws to at most one tile per interval', () => {
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2 }, videoWidth: { value: 2700 }, videoHeight: { value: 2000 },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    focus.getContext = vi.fn((id: string) => (id === '2d' ? { drawImage: vi.fn() } : null)) as unknown as HTMLCanvasElement['getContext'];
    const thumbs = [0, 1, 2].map(() => {
      const c = document.createElement('canvas');
      Object.defineProperties(c, { clientWidth: { value: 160 }, clientHeight: { value: 120 } });
      return c;
    });
    const ctxs = thumbs.map((c) => {
      const ctx = { clearRect: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
      c.getContext = vi.fn(() => ctx) as unknown as HTMLCanvasElement['getContext'];
      return ctx;
    });
    const windows = thumbs.map((_, i) => ({
      windowId: `app-window:1:${i + 1}`, offsetX: i * 900, offsetY: 0, width: 900, height: 1000,
    }));
    const previewMap = new Map(windows.map((w, i) => [w.windowId, thumbs[i]]));
    let draw!: (frame: RemoteWindowDecodedFrame) => void;
    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows, canvasWidth: 2700, canvasHeight: 2000 },
      focusedWindow: windows[0],
      overviewCropVisible: false, receiverMediaStream: receiver, overviewMediaStream: null,
      videoElementRef: { current: video }, overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null }, focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() }, workspaceAtlasPreviews: previewMap,
      subscribeDecodedFrame: (callback) => { draw = callback; return () => {}; },
    }));

    // Frame 1 initializes all unready thumbnails.
    act(() => draw({ video, lane: 'focus', presentedFrames: 1 }));
    expect(ctxs.map((c) => c.drawImage.mock.calls.length)).toEqual([1, 1, 1]);

    // After 200ms only tile 0 redraws (not all 3 simultaneously).
    clock += 200;
    act(() => draw({ video, lane: 'focus', presentedFrames: 2 }));
    expect(ctxs.map((c) => c.drawImage.mock.calls.length)).toEqual([2, 1, 1]);

    // After another 200ms only tile 1 redraws.
    clock += 200;
    act(() => draw({ video, lane: 'focus', presentedFrames: 3 }));
    expect(ctxs.map((c) => c.drawImage.mock.calls.length)).toEqual([2, 2, 1]);

    // After another 200ms only tile 2 redraws.
    clock += 200;
    act(() => draw({ video, lane: 'focus', presentedFrames: 4 }));
    expect(ctxs.map((c) => c.drawImage.mock.calls.length)).toEqual([2, 2, 2]);
  });
});
