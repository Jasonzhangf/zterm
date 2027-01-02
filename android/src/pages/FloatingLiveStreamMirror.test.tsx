// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildMediaSourceKey,
  createDefaultVirtualControlsState,
  globalDecodedFrameSourceHub,
  remoteVirtualControlsSignalChannel,
  toggleVirtualControlCollapsed,
} from '@zterm/shared';
import { bindPaneAliasToDecodedSource, registerFloatingLiveSurface } from '../lib/floating-live-surface-registry';
import { FloatingLiveStreamMirror } from './FloatingLiveStreamMirror';
import {
  FLOATING_MIRROR_RENDER_POLICY_TABLE,
  decideFloatingMirrorRender,
} from './floating-live-mirror-policy';

describe('floating-live-mirror-policy', () => {
  it('evaluates every mode/drawable/workspace combination from the table and respects table swaps', () => {
    expect(decideFloatingMirrorRender({ mode: 'orb', hasDrawable: true, onActiveWorkspace: true })).toEqual({
      mode: 'orb',
      hasDrawable: true,
      onActiveWorkspace: true,
      runRafBlit: false,
      showFallbackBanner: false,
      interactive: false,
    });
    expect(decideFloatingMirrorRender({ mode: 'window', hasDrawable: false, onActiveWorkspace: false })).toEqual({
      mode: 'window',
      hasDrawable: false,
      onActiveWorkspace: false,
      runRafBlit: false,
      showFallbackBanner: true,
      interactive: false,
    });
    expect(decideFloatingMirrorRender({ mode: 'expanded', hasDrawable: false, onActiveWorkspace: true })).toEqual({
      mode: 'expanded',
      hasDrawable: false,
      onActiveWorkspace: true,
      runRafBlit: true,
      showFallbackBanner: false,
      interactive: true,
    });

    const swapped = FLOATING_MIRROR_RENDER_POLICY_TABLE.map((row) =>
      row.mode === 'orb' && row.hasDrawable && row.onActiveWorkspace
        ? { ...row, runRafBlit: true, interactive: true }
        : row,
    );
    expect(decideFloatingMirrorRender({ mode: 'orb', hasDrawable: true, onActiveWorkspace: true }, swapped)).toMatchObject({
      runRafBlit: true,
      interactive: true,
    });
  });
});

describe('FloatingLiveStreamMirror', () => {
  let rafQueue: FrameRequestCallback[] = [];
  let nextRafId = 1;

  beforeEach(() => {
    rafQueue = [];
    nextRafId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return nextRafId++;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('blits frames via rAF without clearing to black, stops rAF in orb mode, and forwards pointer input', () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;
    let drawable: HTMLCanvasElement | null = sourceCanvas;

    const unregister = registerFloatingLiveSurface('ws-1::pane-a', {
      getDrawable: () => drawable,
      getSessionContext: () => ({ sessionId: 'sess-1', streamId: 'stream-1', targetId: 'win-1' }),
    });

    const drawImage = vi.fn();
    const clearRect = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      clearRect,
    } as unknown as CanvasRenderingContext2D);

    const sendInput = vi.fn();
    const { rerender } = render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-a"
        mode="window"
        title="App A"
        onActiveWorkspace
        sendInput={sendInput}
      />,
    );

    const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
    vi.spyOn(mirrorCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 180));

    act(() => {
      const cb = rafQueue.shift();
      cb?.(16);
    });
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(clearRect).not.toHaveBeenCalled();

    // Transiently missing drawable holds previous frame instead of clearing to black.
    drawable = null;
    act(() => {
      const cb = rafQueue.shift();
      cb?.(32);
    });
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(clearRect).not.toHaveBeenCalled();

    // Touch tap emits left click instead of raw pointer down/up.
    fireEvent.pointerDown(mirrorCanvas, { pointerId: 7, pointerType: 'touch', clientX: 160, clientY: 90, button: 0, buttons: 1 });
    fireEvent.pointerUp(mirrorCanvas, { pointerId: 7, pointerType: 'touch', clientX: 160, clientY: 90, button: 0, buttons: 0 });
    expect(sendInput).toHaveBeenCalledWith('sess-1', expect.objectContaining({
      streamId: 'stream-1',
      targetId: 'win-1',
      event: expect.objectContaining({ kind: 'click', button: 'left', normalizedX: 0.5, normalizedY: 0.5 }),
    }));

    // Orb mode stops scheduling rAF blits.
    const countBeforeOrb = rafQueue.length;
    rerender(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-a"
        mode="orb"
        title="App A"
        onActiveWorkspace
        sendInput={sendInput}
      />,
    );
    expect(rafQueue.length).toBe(countBeforeOrb);

    unregister();
  });

  it('shows a one-tap workspace jump button when floating pane belongs to another unmounted tab', () => {
    const onJumpToWorkspace = vi.fn();
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-other::pane-x"
        mode="window"
        title="Other App"
        onActiveWorkspace={false}
        onJumpToWorkspace={onJumpToWorkspace}
      />,
    );
    expect(screen.getByTestId('floating-live-mirror-fallback')).toBeTruthy();
    fireEvent.click(screen.getByTestId('floating-live-mirror-jump-btn'));
    expect(onJumpToWorkspace).toHaveBeenCalledTimes(1);
  });

  it('stops pointer propagation, forwards drag moves and wheel events, focuses floating owner, and renders zero duplicate input bars', () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;
    const unregister = registerFloatingLiveSurface('ws-1::pane-float', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({ sessionId: 'sess-float', streamId: 'stream-float', targetId: 'win-float' }),
    });
    const sendInput = vi.fn();
    const onFocusFloating = vi.fn();
    const parentPointerDown = vi.fn();
    render(
      <div onPointerDown={parentPointerDown}>
        <FloatingLiveStreamMirror
          paneKey="ws-1::pane-float"
          mode="window"
          title="Float App"
          onActiveWorkspace
          onFocusFloating={onFocusFloating}
          sendInput={sendInput}
        />
      </div>,
    );

    const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
    vi.spyOn(mirrorCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 180));

    fireEvent.pointerDown(mirrorCanvas, { pointerId: 9, clientX: 80, clientY: 45, button: 0 });
    fireEvent.pointerMove(mirrorCanvas, { pointerId: 9, clientX: 160, clientY: 90, button: 0 });
    fireEvent.pointerUp(mirrorCanvas, { pointerId: 9, clientX: 160, clientY: 90, button: 0 });
    expect(parentPointerDown).not.toHaveBeenCalled();
    expect(onFocusFloating).toHaveBeenCalled();
    expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'win-float',
      event: expect.objectContaining({ kind: 'pointer', phase: 'move', normalizedX: 0.5, normalizedY: 0.5 }),
    }));

    fireEvent.wheel(mirrorCanvas, { clientX: 160, clientY: 90, deltaX: 0, deltaY: 24 });
    expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'win-float',
      event: expect.objectContaining({ kind: 'scroll', unit: 'pixel', deltaY: 24 }),
    }));

    // Floating mirror must never render its own duplicate input bar or input toggle.
    expect(screen.queryByTestId('floating-mirror-input-toggle')).toBeNull();
    expect(screen.queryByTestId('floating-mirror-input-bar')).toBeNull();
    expect(screen.queryByTestId('floating-mirror-text-input')).toBeNull();

    unregister();
  });

  it('crops letterboxed atlas thumbnails using paneContentRect and reports exact sourceAspect', () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 640;
    sourceCanvas.dataset.paneContentRect = '160,0,320,640';
    sourceCanvas.dataset.paneSourceAspect = '0.5';

    const unregister = registerFloatingLiveSurface('ws-1::pane-atlas-portrait', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({ sessionId: 'sess-p', streamId: 'stream-p', targetId: 'win-p' }),
    });

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const onMeasuredAspect = vi.fn();
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-atlas-portrait"
        mode="window"
        title="Portrait App"
        onActiveWorkspace
        onMeasuredAspect={onMeasuredAspect}
      />,
    );

    const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
    act(() => {
      const cb = rafQueue.shift();
      cb?.(16);
    });

    expect(mirrorCanvas.width).toBe(320);
    expect(mirrorCanvas.height).toBe(640);
    expect(onMeasuredAspect).toHaveBeenCalledWith(0.5);
    expect(drawImage).toHaveBeenCalledWith(sourceCanvas, 160, 0, 320, 640, 0, 0, 320, 640);

    unregister();
  });

  it('skips unready 300x150 preview canvases, seeds aspect via getSourceAspect, and matches portrait solo video 1:1', () => {
    const blankPreviewCanvas = document.createElement('canvas');
    blankPreviewCanvas.width = 300;
    blankPreviewCanvas.height = 150;
    blankPreviewCanvas.dataset.previewCanvas = 'true';

    let drawable: HTMLCanvasElement | HTMLVideoElement | null = blankPreviewCanvas;
    let sourceAspect: number | null = 0.75;
    const unregister = registerFloatingLiveSurface('ws-1::pane-portrait-solo', {
      getDrawable: () => drawable,
      getSourceAspect: () => sourceAspect,
      getSessionContext: () => ({ sessionId: 'sess-s', streamId: 'stream-s', targetId: 'win-s' }),
    });

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const onMeasuredAspect = vi.fn();
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-portrait-solo"
        mode="window"
        title="Windows Portrait"
        onActiveWorkspace
        onMeasuredAspect={onMeasuredAspect}
      />,
    );

    expect(onMeasuredAspect).toHaveBeenCalledWith(0.75);
    expect(onMeasuredAspect).not.toHaveBeenCalledWith(2);
    act(() => {
      const cb = rafQueue.shift();
      cb?.(16);
    });
    expect(drawImage).not.toHaveBeenCalled();

    const portraitVideo = document.createElement('video');
    Object.defineProperties(portraitVideo, {
      readyState: { value: 4, configurable: true },
      videoWidth: { value: 600, configurable: true },
      videoHeight: { value: 800, configurable: true },
    });
    drawable = portraitVideo;
    sourceAspect = null;
    act(() => {
      const cb = rafQueue.shift();
      cb?.(32);
    });
    const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
    expect(mirrorCanvas.width).toBe(600);
    expect(mirrorCanvas.height).toBe(800);
    expect(drawImage).toHaveBeenCalledWith(portraitVideo, 0, 0, 600, 800, 0, 0, 600, 800);

    unregister();
  });

  it('shows the default virtual mouse floating ball inside the business floating window', () => {
    window.localStorage.clear();
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;
    const unregister = registerFloatingLiveSurface('ws-1::pane-float', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({ sessionId: 'sess-1', streamId: 'stream-1', targetId: 'win-1' }),
    });
    const { rerender } = render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-float"
        mode="window"
        title="App Float"
        onActiveWorkspace
        sendInput={vi.fn()}
      />,
    );
    expect(screen.getByTestId('virtual-mouse-collapsed-ball')).toBeTruthy();
    expect(screen.getByTestId('remote-window-virtual-space-layer').style.position).toBe('absolute');

    rerender(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-float"
        mode="orb"
        title="App Float"
        onActiveWorkspace
        sendInput={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('remote-window-virtual-space-layer')).toBeNull();
    unregister();
  });

  it('transitions a cross-tab floating mirror to live interactive rendering when its detached host registers and hides virtual mouse on android-display', () => {
    const onCloseFloating = vi.fn();
    const onRetryFloating = vi.fn();
    const sendInput = vi.fn();
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-other::pane-android"
        mode="window"
        title="Android"
        onActiveWorkspace={false}
        connectingLiveHost
        onRetryFloating={onRetryFloating}
        onCloseFloating={onCloseFloating}
        sendInput={sendInput}
      />,
    );

    expect(screen.getByTestId('floating-live-mirror-fallback').textContent).toContain('正在连接浮窗画面');
    fireEvent.click(screen.getByTestId('floating-live-mirror-retry-btn'));
    expect(onRetryFloating).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('floating-live-mirror-close-btn'));
    expect(onCloseFloating).toHaveBeenCalledTimes(1);

    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 720;
    sourceCanvas.height = 1312;
    let unregister = () => {};
    act(() => {
      unregister = registerFloatingLiveSurface('ws-other::pane-android', {
        getDrawable: () => sourceCanvas,
        getSessionContext: () => ({
          sessionId: 'sess-android',
          streamId: 'stream-android',
          targetId: 'android-display:0:display:0',
        }),
      });
    });

    expect(screen.queryByTestId('floating-live-mirror-fallback')).toBeNull();
    expect(screen.queryByTestId('virtual-mouse-collapsed-ball')).toBeNull();

    const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
    vi.spyOn(mirrorCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 180, 328));
    fireEvent.pointerDown(mirrorCanvas, { pointerId: 3, clientX: 90, clientY: 164, button: 0 });
    expect(sendInput).toHaveBeenCalledWith('sess-android', expect.objectContaining({
      streamId: 'stream-android',
      targetId: 'android-display:0:display:0',
      event: expect.objectContaining({ kind: 'pointer', phase: 'down' }),
    }));
    unregister();
  });

  it('recognizes vertical touch swipe as scroll, stationary 500ms long-press as drag selection, and preserves mouse drag', () => {
    vi.useFakeTimers();
    try {
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = 640;
      sourceCanvas.height = 360;
      const unregister = registerFloatingLiveSurface('ws-1::pane-touch', {
        getDrawable: () => sourceCanvas,
        getSessionContext: () => ({ sessionId: 'sess-t', streamId: 'stream-t', targetId: 'win-t' }),
      });
      const sendInput = vi.fn();
      render(
        <FloatingLiveStreamMirror
          paneKey="ws-1::pane-touch"
          mode="window"
          title="Touch App"
          onActiveWorkspace
          sendInput={sendInput}
        />,
      );
      const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
      vi.spyOn(mirrorCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 180));

      // Vertical touch swipe (even after 300ms delay) emits scroll with zero pointer down events.
      fireEvent.pointerDown(mirrorCanvas, { pointerId: 41, pointerType: 'touch', clientX: 160, clientY: 120, button: 0, buttons: 1 });
      act(() => { vi.advanceTimersByTime(300); });
      fireEvent.pointerMove(mirrorCanvas, { pointerId: 41, pointerType: 'touch', clientX: 160, clientY: 60, button: 0, buttons: 1 });
      fireEvent.pointerUp(mirrorCanvas, { pointerId: 41, pointerType: 'touch', clientX: 160, clientY: 60, button: 0, buttons: 0 });
      const swipeEvents = sendInput.mock.calls.map((call) => call[1].event);
      expect(swipeEvents.some((ev) => ev.kind === 'scroll' && ev.phase === 'start')).toBe(true);
      expect(swipeEvents.some((ev) => ev.kind === 'pointer')).toBe(false);

      // Stationary 520ms long-press then move emits left-button drag selection.
      sendInput.mockClear();
      fireEvent.pointerDown(mirrorCanvas, { pointerId: 42, pointerType: 'touch', clientX: 120, clientY: 90, button: 0, buttons: 1 });
      act(() => { vi.advanceTimersByTime(520); });
      fireEvent.pointerMove(mirrorCanvas, { pointerId: 42, pointerType: 'touch', clientX: 180, clientY: 110, button: 0, buttons: 1 });
      fireEvent.pointerUp(mirrorCanvas, { pointerId: 42, pointerType: 'touch', clientX: 180, clientY: 110, button: 0, buttons: 0 });
      expect(sendInput.mock.calls.map((call) => call[1].event)).toEqual([
        expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'move', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }),
      ]);

      // Mouse pointer drag continues emitting pointer down/move/up immediately.
      sendInput.mockClear();
      fireEvent.pointerDown(mirrorCanvas, { pointerId: 43, pointerType: 'mouse', clientX: 80, clientY: 45, button: 0, buttons: 1 });
      fireEvent.pointerMove(mirrorCanvas, { pointerId: 43, pointerType: 'mouse', clientX: 160, clientY: 90, button: 0, buttons: 1 });
      fireEvent.pointerUp(mirrorCanvas, { pointerId: 43, pointerType: 'mouse', clientX: 160, clientY: 90, button: 0, buttons: 0 });
      expect(sendInput.mock.calls.map((call) => call[1].event)).toEqual([
        expect.objectContaining({ kind: 'pointer', phase: 'down', button: 'left', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'move', buttons: 1 }),
        expect.objectContaining({ kind: 'pointer', phase: 'up', button: 'left', buttons: 0 }),
      ]);

      unregister();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps floating mirror virtual mouse isolated from global stage and renders one aligned cursor when expanded locally', () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 600;
    sourceCanvas.height = 800;
    const unregister = registerFloatingLiveSurface('ws-1::pane-vdisp', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({ sessionId: 'sess-vd', streamId: 'stream-vd', targetId: 'app-window:0:display:virtual:600x800' }),
    });
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-vdisp"
        mode="window"
        title="Virtual Display"
        onActiveWorkspace
        sendInput={vi.fn()}
      />,
    );

    // Expanding global virtual mouse must not expand the mirror overlay or show a duplicate cursor.
    act(() => {
      remoteVirtualControlsSignalChannel.publish(
        toggleVirtualControlCollapsed(createDefaultVirtualControlsState(), 'virtual-mouse'),
      );
    });
    expect(screen.queryByTestId('floating-mirror-virtual-mouse-stage')).toBeNull();
    expect(screen.queryAllByTestId('remote-window-virtual-mouse')).toHaveLength(0);

    // Expanding the floating mirror's own virtual mouse shows exactly one cursor inside its aligned stage.
    fireEvent.pointerDown(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 55, clientX: 60, clientY: 60 });
    fireEvent.pointerUp(screen.getByTestId('virtual-mouse-collapsed-ball'), { pointerId: 55, clientX: 60, clientY: 60 });
    expect(screen.getByTestId('floating-mirror-virtual-mouse-stage')).toBeTruthy();
    expect(screen.getAllByTestId('remote-window-virtual-mouse')).toHaveLength(1);

    unregister();
  });

  it('consumes cropped Atlas frames directly from globalDecodedFrameSourceHub via alias and releases floating lease on unmount', () => {
    const atlasCanvas = document.createElement('canvas');
    atlasCanvas.width = 1920;
    atlasCanvas.height = 1080;
    const sourceKey = buildMediaSourceKey('daemon:mac-studio', 'win-atlas-2');
    const aliasKey = 'ws-bg::pane-atlas-2';
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    const unpublish = globalDecodedFrameSourceHub.publishSource(sourceKey, {
      streamId: 'stream-atlas-9',
      targetId: 'win-atlas-2',
      getDrawable: () => atlasCanvas,
      getCropRect: () => ({ sx: 960, sy: 0, sw: 960, sh: 1080 }),
      getSessionMeta: () => ({
        sessionId: 'sess-hub-9',
        streamId: 'stream-atlas-9',
        targetId: 'win-atlas-2',
      }),
    });
    const unalias = bindPaneAliasToDecodedSource(aliasKey, sourceKey);
    const sendInput = vi.fn();

    const { unmount } = render(
      <FloatingLiveStreamMirror
        paneKey={aliasKey}
        mode="window"
        title="Atlas App"
        onActiveWorkspace={false}
        sendInput={sendInput}
      />,
    );

    expect(globalDecodedFrameSourceHub.getLeaseSummary(sourceKey)).toEqual({
      panel: 0,
      preview: 0,
      floating: 1,
      total: 1,
    });
    expect(screen.queryByTestId('floating-live-mirror-fallback')).toBeNull();
    const mirrorCanvas = screen.getByTestId('floating-live-mirror-canvas') as HTMLCanvasElement;
    expect(mirrorCanvas.width).toBe(960);
    expect(mirrorCanvas.height).toBe(1080);
    expect(drawImage).toHaveBeenCalledWith(atlasCanvas, 960, 0, 960, 1080, 0, 0, 960, 1080);

    vi.spyOn(mirrorCanvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 240, 270));
    fireEvent.pointerDown(mirrorCanvas, { pointerId: 12, pointerType: 'touch', clientX: 120, clientY: 135, button: 0, buttons: 1 });
    fireEvent.pointerUp(mirrorCanvas, { pointerId: 12, pointerType: 'touch', clientX: 120, clientY: 135, button: 0, buttons: 0 });
    expect(sendInput).toHaveBeenCalledWith('sess-hub-9', expect.objectContaining({
      streamId: 'stream-atlas-9',
      targetId: 'win-atlas-2',
      event: expect.objectContaining({ kind: 'click', button: 'left' }),
    }));

    unmount();
    expect(globalDecodedFrameSourceHub.hasActiveLease(sourceKey)).toBe(false);
    unalias();
    unpublish();
  });
});
