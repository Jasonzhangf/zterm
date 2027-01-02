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
    vi.spyOn(performance, 'now').mockReturnValue(1_000);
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

  it('holds frozen frame on 1800x2000 video vs 1800x1000 layout mismatch and resumes when aligned', () => {
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1800, configurable: true },
      videoHeight: { value: 2000, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const main = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? main : null)) as unknown as HTMLCanvasElement['getContext'];
    const thumb = document.createElement('canvas');
    Object.defineProperties(thumb, { clientWidth: { value: 160 }, clientHeight: { value: 120 } });
    const small = { clearRect: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
    thumb.getContext = vi.fn(() => small) as unknown as HTMLCanvasElement['getContext'];
    const windows = [
      { windowId: 'app-window:1:10', offsetX: 0, offsetY: 0, width: 900, height: 1000 },
      { windowId: 'app-window:2:20', offsetX: 900, offsetY: 0, width: 900, height: 1000 },
    ];
    const previewMap = new Map([['app-window:1:10', thumb]]);
    const onHoldStateChange = vi.fn();
    let draw!: (frame: RemoteWindowDecodedFrame) => void;

    const { rerender } = renderHook(
      (props: { canvasWidth: number; canvasHeight: number; layoutGeneration: number; switchPending?: boolean }) =>
        useRemoteWindowCompositeCanvas({
          layout: {
            windows: props.canvasHeight === 2000
              ? [
                  { windowId: 'app-window:1:10', offsetX: 0, offsetY: 0, width: 900, height: 1000 },
                  { windowId: 'app-window:2:20', offsetX: 900, offsetY: 0, width: 900, height: 1000 },
                ]
              : windows,
            canvasWidth: props.canvasWidth,
            canvasHeight: props.canvasHeight,
            atlasBoundsKnown: true,
            layoutGeneration: props.layoutGeneration,
          },
          focusedWindow: windows[0],
          overviewCropVisible: false,
          receiverMediaStream: receiver,
          overviewMediaStream: null,
          videoElementRef: { current: video },
          overviewVideoElementRef: { current: null },
          overviewCanvasRef: { current: null },
          focusDisplayCanvasRef: { current: focus },
          switchPending: props.switchPending,
          onHoldStateChange,
          thumbnailCanvasRefs: { current: new Map() },
          workspaceAtlasPreviews: previewMap,
          subscribeDecodedFrame: (callback) => { draw = callback; return () => {}; },
        }),
      { initialProps: { canvasWidth: 1800, canvasHeight: 1000, layoutGeneration: 1, switchPending: false } },
    );

    // Mismatched 1800x2000 video with 1800x1000 layout holds frozen (0 draws).
    act(() => draw({ video, lane: 'focus', presentedFrames: 1 }));
    expect(main.drawImage).not.toHaveBeenCalled();
    expect(small.drawImage).not.toHaveBeenCalled();
    expect(onHoldStateChange).toHaveBeenLastCalledWith(true);

    // Aligned 1800x1000 video resumes painting cleanly.
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1800 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1000 });
    act(() => draw({ video, lane: 'focus', presentedFrames: 2 }));
    expect(main.drawImage).toHaveBeenCalledTimes(1);
    expect(small.drawImage).toHaveBeenCalledTimes(1);
    expect(onHoldStateChange).toHaveBeenLastCalledWith(false);

    // Reverse mismatch: 1800x2000 layout arrives while video is still 1800x1000 -> hold.
    rerender({ canvasWidth: 1800, canvasHeight: 2000, layoutGeneration: 2, switchPending: false });
    act(() => draw({ video, lane: 'focus', presentedFrames: 3 }));
    expect(main.drawImage).toHaveBeenCalledTimes(1);
    expect(onHoldStateChange).toHaveBeenLastCalledWith(true);

    // Video catches up to 1800x2000 -> paints cleanly.
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1800 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 2000 });
    act(() => draw({ video, lane: 'focus', presentedFrames: 4 }));
    expect(main.drawImage).toHaveBeenCalledTimes(2);
    expect(onHoldStateChange).toHaveBeenLastCalledWith(false);
  });

  it('holds frozen on switchPending and on same-dimension layout promotion until a fresh frame arrives', () => {
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1800, configurable: true },
      videoHeight: { value: 1000, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const main = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? main : null)) as unknown as HTMLCanvasElement['getContext'];
    const slotA = { windowId: 'app-window:1:10', offsetX: 0, offsetY: 0, width: 900, height: 1000 };
    const slotB = { windowId: 'app-window:2:20', offsetX: 900, offsetY: 0, width: 900, height: 1000 };
    const slotBPromoted = { windowId: 'app-window:2:20', offsetX: 0, offsetY: 0, width: 900, height: 1000 };
    const slotADemoted = { windowId: 'app-window:1:10', offsetX: 900, offsetY: 0, width: 450, height: 500 };
    const previewMap = new Map<string, HTMLCanvasElement>();
    let draw!: (frame: RemoteWindowDecodedFrame) => void;

    const { rerender } = renderHook(
      (props: {
        windows: typeof slotA[];
        focused: typeof slotA;
        layoutGeneration: number;
        switchPending: boolean;
      }) =>
        useRemoteWindowCompositeCanvas({
          layout: {
            windows: props.windows,
            canvasWidth: 1800,
            canvasHeight: 1000,
            atlasBoundsKnown: true,
            layoutGeneration: props.layoutGeneration,
          },
          focusedWindow: props.focused,
          overviewCropVisible: false,
          receiverMediaStream: receiver,
          overviewMediaStream: null,
          videoElementRef: { current: video },
          overviewVideoElementRef: { current: null },
          overviewCanvasRef: { current: null },
          focusDisplayCanvasRef: { current: focus },
          switchPending: props.switchPending,
          thumbnailCanvasRefs: { current: new Map() },
          workspaceAtlasPreviews: previewMap,
          subscribeDecodedFrame: (callback) => { draw = callback; return () => {}; },
        }),
      {
        initialProps: {
          windows: [slotA, slotB],
          focused: slotA,
          layoutGeneration: 1,
          switchPending: false,
        },
      },
    );

    // Initial paint succeeds.
    act(() => draw({ video, lane: 'focus', presentedFrames: 10 }));
    expect(main.drawImage).toHaveBeenCalledTimes(1);

    // Switching while switchPending=true holds frozen on slotA.
    rerender({ windows: [slotA, slotB], focused: slotB, layoutGeneration: 1, switchPending: true });
    act(() => draw({ video, lane: 'focus', presentedFrames: 11 }));
    expect(main.drawImage).toHaveBeenCalledTimes(1);

    // Clearing switchPending with unchanged layout draws slotB immediately.
    rerender({ windows: [slotA, slotB], focused: slotB, layoutGeneration: 1, switchPending: false });
    expect(main.drawImage).toHaveBeenCalledTimes(2);

    // Same-dimension promotion (gen 1 -> gen 2) holds frozen on stale frame 11, then paints on frame 12.
    rerender({ windows: [slotBPromoted, slotADemoted], focused: slotBPromoted, layoutGeneration: 2, switchPending: false });
    act(() => draw({ video, lane: 'focus', presentedFrames: 11 }));
    expect(main.drawImage).toHaveBeenCalledTimes(2);
    act(() => draw({ video, lane: 'focus', presentedFrames: 12 }));
    expect(main.drawImage).toHaveBeenCalledTimes(3);
  });

  it('clears data-preview-ready and repaints all workspace atlas preview canvases on native foreground resume', async () => {
    await import('../../lib/native-lifecycle-channel');
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1800, configurable: true },
      videoHeight: { value: 1000, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const main = { drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? main : null)) as unknown as HTMLCanvasElement['getContext'];
    const p1 = document.createElement('canvas');
    const p2 = document.createElement('canvas');
    const p1Ctx = { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' };
    const p2Ctx = { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' };
    Object.defineProperties(p1, { clientWidth: { value: 200 }, clientHeight: { value: 120 } });
    Object.defineProperties(p2, { clientWidth: { value: 200 }, clientHeight: { value: 120 } });
    p1.getContext = vi.fn(() => p1Ctx) as unknown as HTMLCanvasElement['getContext'];
    p2.getContext = vi.fn(() => p2Ctx) as unknown as HTMLCanvasElement['getContext'];
    const slot1 = { windowId: 'w1', offsetX: 0, offsetY: 0, width: 900, height: 1000 };
    const slot2 = { windowId: 'w2', offsetX: 900, offsetY: 0, width: 900, height: 1000 };
    const previewMap = new Map<string, HTMLCanvasElement>([
      ['w1', p1],
      ['w2', p2],
    ]);
    let draw!: (frame: RemoteWindowDecodedFrame) => void;
    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows: [slot1, slot2], canvasWidth: 1800, canvasHeight: 1000, atlasBoundsKnown: true, layoutGeneration: 1 },
      focusedWindow: slot1,
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      workspaceAtlasPreviews: previewMap,
      subscribeDecodedFrame: (callback) => { draw = callback; return () => {}; },
    }));

    act(() => draw({ video, lane: 'focus', presentedFrames: 1 }));
    expect(p1.hasAttribute('data-preview-ready')).toBe(true);
    expect(p2.hasAttribute('data-preview-ready')).toBe(true);
    const p1DrawsBefore = p1Ctx.drawImage.mock.calls.length;
    const p2DrawsBefore = p2Ctx.drawImage.mock.calls.length;

    act(() => {
      window.ZTermNativeLifecycle?.notifyForegroundResume();
    });
    expect(p1.hasAttribute('data-preview-ready')).toBe(true);
    expect(p2.hasAttribute('data-preview-ready')).toBe(true);
    expect(p1Ctx.drawImage.mock.calls.length).toBeGreaterThan(p1DrawsBefore);
    expect(p2Ctx.drawImage.mock.calls.length).toBeGreaterThan(p2DrawsBefore);
  });

  it('skips redundant 2D thumbnail draw when preview canvas is driven by hubPreviewConsumer', () => {
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2 }, videoWidth: { value: 1920 }, videoHeight: { value: 1080 },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    const thumb = document.createElement('canvas');
    thumb.dataset.hubPreviewConsumer = 'true';
    Object.defineProperties(thumb, { clientWidth: { value: 160 }, clientHeight: { value: 120 } });
    const main = { drawImage: vi.fn() };
    const small = { clearRect: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn() };
    focus.getContext = vi.fn((id: string) => (id === '2d' ? main : null)) as unknown as HTMLCanvasElement['getContext'];
    thumb.getContext = vi.fn(() => small) as unknown as HTMLCanvasElement['getContext'];
    const windows = [
      { windowId: 'app-window:1:1', offsetX: 0, offsetY: 0, width: 5000, height: 5000 },
      { windowId: 'app-window:1:2', offsetX: 5000, offsetY: 0, width: 5000, height: 5000 },
    ];
    let draw!: (frame: RemoteWindowDecodedFrame) => void;
    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows, canvasWidth: 10000, canvasHeight: 10000 },
      focusedWindow: windows[0],
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      workspaceAtlasPreviews: new Map([['app-window:1:2', thumb]]),
      subscribeDecodedFrame: (callback) => { draw = callback; return () => {}; },
    }));

    act(() => draw({ video, lane: 'focus', presentedFrames: 1 }));
    expect(main.drawImage).toHaveBeenCalledTimes(1);
    expect(small.drawImage).not.toHaveBeenCalled();
  });

  it('does not advance lastPresentedFrames when focusRenderer.draw returns false and reports lost context after resume', async () => {
    vi.useFakeTimers();
    await import('../../lib/native-lifecycle-channel');
    const receiver = {} as MediaStream;
    const video = document.createElement('video');
    Object.defineProperties(video, {
      readyState: { value: 2, configurable: true },
      videoWidth: { value: 1800, configurable: true },
      videoHeight: { value: 1000, configurable: true },
    });
    video.srcObject = receiver;
    const focus = document.createElement('canvas');
    let lost = false;
    const gl = {
      VERTEX_SHADER: 1,
      FRAGMENT_SHADER: 2,
      COMPILE_STATUS: 3,
      LINK_STATUS: 4,
      ARRAY_BUFFER: 5,
      STATIC_DRAW: 6,
      FLOAT: 7,
      UNPACK_FLIP_Y_WEBGL: 8,
      TEXTURE0: 9,
      TEXTURE_2D: 10,
      TEXTURE_WRAP_S: 11,
      TEXTURE_WRAP_T: 12,
      TEXTURE_MIN_FILTER: 13,
      TEXTURE_MAG_FILTER: 14,
      CLAMP_TO_EDGE: 15,
      LINEAR: 16,
      RGBA: 17,
      UNSIGNED_BYTE: 18,
      TRIANGLES: 19,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      deleteBuffer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      deleteTexture: vi.fn(),
      useProgram: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      uniform1i: vi.fn(),
      uniform4f: vi.fn(),
      pixelStorei: vi.fn(),
      activeTexture: vi.fn(),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      viewport: vi.fn(),
      drawArrays: vi.fn(),
      isContextLost: vi.fn(() => lost),
    };
    focus.getContext = vi.fn((id: string) => (id === 'webgl2' ? gl : null)) as unknown as HTMLCanvasElement['getContext'];
    const slot = { windowId: 'w1', offsetX: 0, offsetY: 0, width: 1800, height: 1000 };
    const onProjectionError = vi.fn();
    let draw!: (frame: RemoteWindowDecodedFrame) => void;

    renderHook(() => useRemoteWindowCompositeCanvas({
      layout: { windows: [slot], canvasWidth: 1800, canvasHeight: 1000, atlasBoundsKnown: true, layoutGeneration: 1 },
      focusedWindow: slot,
      overviewCropVisible: false,
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      videoElementRef: { current: video },
      overviewVideoElementRef: { current: null },
      overviewCanvasRef: { current: null },
      focusDisplayCanvasRef: { current: focus },
      thumbnailCanvasRefs: { current: new Map() },
      onProjectionError,
      subscribeDecodedFrame: (callback) => { draw = callback; return () => {}; },
    }));

    act(() => draw({ video, lane: 'focus', presentedFrames: 5 }));
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);

    // Silent loss on frame 6 must NOT advance lastPresentedFrames.
    lost = true;
    act(() => draw({ video, lane: 'focus', presentedFrames: 6 }));
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);

    // Restoring before the 1500ms timer cancels failure and redraws frame 5, then frame 6 paints.
    lost = false;
    focus.dispatchEvent(new Event('webglcontextrestored'));
    expect(gl.drawArrays).toHaveBeenCalledTimes(2);
    act(() => draw({ video, lane: 'focus', presentedFrames: 6 }));
    expect(gl.drawArrays).toHaveBeenCalledTimes(3);
    expect(onProjectionError).not.toHaveBeenCalled();

    // If context remains lost after native foreground resume for 1500ms, report error.
    lost = true;
    act(() => {
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      vi.advanceTimersByTime(1500);
    });
    expect(onProjectionError).toHaveBeenCalledWith('remote window focus canvas WebGL context stayed lost after resume');
    vi.useRealTimers();
  });
});
