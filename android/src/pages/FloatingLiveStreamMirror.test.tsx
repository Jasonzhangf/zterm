// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultVirtualControlsState,
  remoteVirtualControlsSignalChannel,
  toggleVirtualControlCollapsed,
} from '@zterm/shared';
import { registerFloatingLiveSurface } from '../lib/floating-live-surface-registry';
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

  it('stops pointer/key propagation, forwards drag moves, and sends floating bar text/Enter/Esc directly to the detached pane session', () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;
    const unregister = registerFloatingLiveSurface('ws-1::pane-float', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({ sessionId: 'sess-float', streamId: 'stream-float', targetId: 'win-float' }),
    });
    const sendInput = vi.fn();
    const parentPointerDown = vi.fn();
    const parentKeyDown = vi.fn();
    render(
      <div onPointerDown={parentPointerDown} onKeyDown={parentKeyDown}>
        <FloatingLiveStreamMirror
          paneKey="ws-1::pane-float"
          mode="window"
          title="Float App"
          onActiveWorkspace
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
    expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'win-float',
      event: expect.objectContaining({ kind: 'pointer', phase: 'move', normalizedX: 0.5, normalizedY: 0.5 }),
    }));

    fireEvent.click(screen.getByTestId('floating-mirror-input-toggle'));
    const input = screen.getByTestId('floating-mirror-text-input');
    expect(input.tagName).toBe('TEXTAREA');
    expect(screen.queryByTestId('floating-mirror-enter-btn')).toBeNull();
    expect(screen.queryByTestId('floating-mirror-bksp-btn')).toBeNull();
    expect(screen.queryByTestId('floating-mirror-esc-btn')).toBeNull();
    fireEvent.change(input, { target: { value: 'hello float' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'win-float',
      event: expect.objectContaining({ kind: 'key', phase: 'down', text: 'hello float' }),
    }));

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'win-float',
      event: expect.objectContaining({ kind: 'key', phase: 'down', key: 'Escape', code: 'Escape' }),
    }));
    expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'win-float',
      event: expect.objectContaining({ kind: 'key', phase: 'up', key: 'Escape', code: 'Escape' }),
    }));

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

  it('auto-dispatches trailing Enter after ACK for non-empty submit, and cancels Enter when rejected', () => {
    vi.useFakeTimers();
    try {
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = 640;
      sourceCanvas.height = 360;
      const unregister = registerFloatingLiveSurface('ws-1::pane-ack', {
        getDrawable: () => sourceCanvas,
        getSessionContext: () => ({ sessionId: 'sess-win', streamId: 'stream-win', targetId: 'win-1' }),
      });

      const listeners = new Set<(msg: any) => void>();
      const onRemoteWindowMessage = (handler: (msg: any) => void) => {
        listeners.add(handler);
        return () => { listeners.delete(handler); };
      };
      const sendInput = vi.fn((_sid: string, payload: any) => payload.requestId || 'seq-1');

      render(
        <FloatingLiveStreamMirror
          paneKey="ws-1::pane-ack"
          mode="window"
          title="Windows App"
          onActiveWorkspace
          sendInput={sendInput}
          onRemoteWindowMessage={onRemoteWindowMessage}
        />,
      );

      fireEvent.click(screen.getByTestId('floating-mirror-input-toggle'));
      const input = screen.getByTestId('floating-mirror-text-input');
      fireEvent.change(input, { target: { value: 'hello world' } });
      fireEvent.click(screen.getByTestId('floating-mirror-send-btn'));

      const sentTextCall = sendInput.mock.calls.find((call) => call[1].event?.text === 'hello world');
      expect(sentTextCall).toBeTruthy();
      const seq = sentTextCall![1].requestId;
      expect(seq).toBeTruthy();

      act(() => {
        listeners.forEach((fn) => fn({
          type: 'remote-window-input-ack',
          control: { version: 1, sequence: seq, accepted: true, retryable: false, duplicate: false, receivedAtMs: Date.now() },
          payload: { streamId: 'stream-win', targetId: 'win-1' },
        }));
      });
      expect(sendInput.mock.calls.some((call) => call[1].event?.key === 'Enter')).toBe(false);

      act(() => { vi.advanceTimersByTime(1050); });
      const enterEvents = sendInput.mock.calls
        .filter((call) => call[1].event?.key === 'Enter')
        .map((call) => call[1].event.phase);
      expect(enterEvents).toEqual(['down', 'up']);

      // Rejection cancels trailing auto-Enter (including fallback timer).
      sendInput.mockClear();
      act(() => { vi.advanceTimersByTime(120); });
      fireEvent.change(input, { target: { value: 'rejected msg' } });
      fireEvent.click(screen.getByTestId('floating-mirror-send-btn'));
      const rejectedCall = sendInput.mock.calls.find((call) => call[1].event?.text === 'rejected msg');
      expect(rejectedCall).toBeTruthy();
      act(() => {
        listeners.forEach((fn) => fn({
          type: 'remote-window-input-ack',
          control: { version: 1, sequence: rejectedCall![1].requestId, accepted: false, retryable: false, duplicate: false, receivedAtMs: Date.now() },
          payload: { streamId: 'stream-win', targetId: 'win-1' },
        }));
      });
      act(() => { vi.advanceTimersByTime(2000); });
      expect(sendInput.mock.calls.some((call) => call[1].event?.key === 'Enter')).toBe(false);

      unregister();
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles beforeinput enter, HarmonyOS IME bridge with receiver restoration, and textInputFocused auto-summon', () => {
    vi.useFakeTimers();
    const prevIme = (window as any).ZTermHarmonyIme;
    const prevKeyboard = (window as any).ZTermHarmonyKeyboard;
    const prevInset = (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX;
    try {
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = 640;
      sourceCanvas.height = 360;
      const unregister = registerFloatingLiveSurface('ws-1::pane-harmony', {
        getDrawable: () => sourceCanvas,
        getSessionContext: () => ({ sessionId: 'sess-h', streamId: 'stream-h', targetId: 'win-h' }),
      });

      const originalIme = { onText: vi.fn(), onDelete: vi.fn(), onEnter: vi.fn() };
      (window as any).ZTermHarmonyIme = originalIme;

      const calls: string[] = [];
      const bridge = {
        show(this: unknown) {
          if (this !== bridge) throw new Error('lost receiver on show');
          calls.push('show');
        },
        hide(this: unknown) {
          if (this !== bridge) throw new Error('lost receiver on hide');
          calls.push('hide');
        },
        showRemoteIme(this: unknown) {
          if (this !== bridge) throw new Error('lost receiver on showRemoteIme');
          calls.push('showRemoteIme');
        },
      };
      (window as any).ZTermHarmonyKeyboard = bridge;
      (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;

      const listeners = new Set<(msg: any) => void>();
      const onRemoteWindowMessage = (handler: (msg: any) => void) => {
        listeners.add(handler);
        return () => { listeners.delete(handler); };
      };
      const sendInput = vi.fn();

      render(
        <FloatingLiveStreamMirror
          paneKey="ws-1::pane-harmony"
          mode="window"
          title="Windows Harmony"
          onActiveWorkspace
          sendInput={sendInput}
          onRemoteWindowMessage={onRemoteWindowMessage}
        />,
      );

      // Remote editable hit ack opens input bar, focuses input, and summons showRemoteIme preserving receiver.
      act(() => {
        listeners.forEach((fn) => fn({
          type: 'remote-window-input-ack',
          control: { version: 1, sequence: 'ime-focus-1', accepted: true, retryable: false, duplicate: false, receivedAtMs: Date.now() },
          payload: { streamId: 'stream-h', targetId: 'win-h', textInputFocused: true },
        }));
      });

      const input = screen.getByTestId('floating-mirror-text-input') as HTMLTextAreaElement;
      expect(document.activeElement).toBe(input);
      expect(calls).toEqual(['showRemoteIme']);
      act(() => { vi.advanceTimersByTime(150); });
      expect(calls).toEqual(['showRemoteIme', 'showRemoteIme']);

      // Harmony IME onText('hi\n') submits text and triggers trailing Enter via fallback when no ACK arrives.
      act(() => {
        (window as any).ZTermHarmonyIme.onText('hi\n');
      });
      expect(sendInput).toHaveBeenCalledWith('sess-h', expect.objectContaining({
        streamId: 'stream-h',
        targetId: 'win-h',
        event: expect.objectContaining({ kind: 'key', text: 'hi' }),
      }));
      act(() => { vi.advanceTimersByTime(1700); });
      expect(sendInput.mock.calls.some((call) => call[1].event?.key === 'Enter')).toBe(true);

      // beforeinput insertLineBreak submits current draft.
      sendInput.mockClear();
      fireEvent.change(input, { target: { value: 'line break' } });
      const biEvent = new Event('beforeinput', { bubbles: true, cancelable: true });
      Object.defineProperty(biEvent, 'inputType', { value: 'insertLineBreak' });
      Object.defineProperty(biEvent, 'isComposing', { value: false });
      act(() => { input.dispatchEvent(biEvent); });
      expect(biEvent.defaultPrevented).toBe(true);
      expect(sendInput).toHaveBeenCalledWith('sess-h', expect.objectContaining({
        event: expect.objectContaining({ kind: 'key', text: 'line break' }),
      }));

      // Harmony IME onEnter submits empty draft as Enter immediately.
      sendInput.mockClear();
      act(() => { vi.advanceTimersByTime(120); });
      act(() => { (window as any).ZTermHarmonyIme.onEnter(); });
      expect(sendInput.mock.calls.map((call) => call[1].event.key)).toEqual(['Enter', 'Enter']);

      // Closing input restores previous ZTermHarmonyIme handler.
      fireEvent.click(screen.getByTestId('floating-mirror-input-close'));
      expect((window as any).ZTermHarmonyIme).toBe(originalIme);
      expect(calls).toContain('hide');

      unregister();
    } finally {
      (window as any).ZTermHarmonyIme = prevIme;
      (window as any).ZTermHarmonyKeyboard = prevKeyboard;
      (window as any).__ZTERM_HARMONY_KEYBOARD_INSET_PX = prevInset;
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

  it('renders the expanded input bar below the video stage without overlapping the canvas', () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 1280;
    sourceCanvas.height = 720;
    const unregister = registerFloatingLiveSurface('ws-1::pane-layout', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({ sessionId: 'sess-l', streamId: 'stream-l', targetId: 'win-l' }),
    });
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-layout"
        mode="window"
        title="Aspect Mirror"
        onActiveWorkspace
        sendInput={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('floating-mirror-input-toggle'));
    const root = screen.getByTestId('floating-live-mirror');
    const stage = screen.getByTestId('floating-live-mirror-stage');
    const inputBar = screen.getByTestId('floating-mirror-input-bar');
    expect(root.style.display).toBe('flex');
    expect(root.style.flexDirection).toBe('column');
    expect(stage.contains(screen.getByTestId('floating-live-mirror-canvas'))).toBe(true);
    expect(stage.contains(inputBar)).toBe(false);
    expect(inputBar.style.position).not.toBe('absolute');

    unregister();
  });

  it('exposes unified composer actions (传图/文件/发送/收起) without 回车/退格/Esc buttons and wires image/file transfers', async () => {
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 640;
    sourceCanvas.height = 360;
    const unregister = registerFloatingLiveSurface('ws-1::pane-transfer', {
      getDrawable: () => sourceCanvas,
      getSessionContext: () => ({
        sessionId: 'sess-t',
        streamId: 'stream-t',
        targetId: 'win-t',
        pasteShortcut: 'cmd+v',
      }),
    });
    const onImagePaste = vi.fn().mockResolvedValue(undefined);
    const onFileAttach = vi.fn().mockResolvedValue(undefined);
    render(
      <FloatingLiveStreamMirror
        paneKey="ws-1::pane-transfer"
        mode="window"
        title="Transfer App"
        onActiveWorkspace
        sendInput={vi.fn()}
        onImagePaste={onImagePaste}
        onFileAttach={onFileAttach}
      />,
    );

    // Collapsed quick 传图 triggers the hoisted image picker directly.
    const imageInput = screen.getByTestId('floating-mirror-image-input') as HTMLInputElement;
    const imgClickSpy = vi.spyOn(imageInput, 'click');
    fireEvent.click(screen.getByTestId('floating-mirror-quick-image-btn'));
    expect(imgClickSpy).toHaveBeenCalledTimes(1);

    const pngFile = new File(['png'], 'shot.png', { type: 'image/png' });
    await act(async () => {
      fireEvent.change(imageInput, { target: { files: [pngFile] } });
    });
    expect(onImagePaste).toHaveBeenCalledWith('sess-t', pngFile, {
      pasteTarget: {
        kind: 'remote-window',
        streamId: 'stream-t',
        targetId: 'win-t',
        pasteShortcut: 'cmd+v',
      },
    });
    expect(screen.getByTestId('floating-mirror-collapsed-transfer-status').textContent).toBe('图片已粘贴');

    // Expanded composer shows unified actions and omits 回车 / 退格 / Esc buttons.
    fireEvent.click(screen.getByTestId('floating-mirror-input-toggle'));
    expect(screen.getByTestId('floating-mirror-text-input').tagName).toBe('TEXTAREA');
    expect(screen.getByTestId('floating-mirror-image-btn').textContent).toBe('传图');
    expect(screen.getByTestId('floating-mirror-file-btn').textContent).toBe('文件');
    expect(screen.getByTestId('floating-mirror-send-btn').textContent).toBe('发送');
    expect(screen.getByTestId('floating-mirror-input-close').textContent).toBe('收起');
    expect(screen.queryByTestId('floating-mirror-enter-btn')).toBeNull();
    expect(screen.queryByTestId('floating-mirror-bksp-btn')).toBeNull();
    expect(screen.queryByTestId('floating-mirror-esc-btn')).toBeNull();
    expect(screen.getByTestId('floating-mirror-upload-preview').textContent).toContain('✓ 已粘贴');

    // Expanded 传图 surfaces failure cleanly.
    onImagePaste.mockRejectedValueOnce(new Error('network down'));
    fireEvent.click(screen.getByTestId('floating-mirror-image-btn'));
    expect(imgClickSpy).toHaveBeenCalledTimes(2);
    const failFile = new File(['png'], 'fail.png', { type: 'image/png' });
    await act(async () => {
      fireEvent.change(imageInput, { target: { files: [failFile] } });
    });
    expect(screen.getByTestId('floating-mirror-transfer-status').textContent).toBe('传图失败：network down');

    // Expanded 文件 triggers file input and forwards pasteTarget.
    const fileInput = screen.getByTestId('floating-mirror-file-input') as HTMLInputElement;
    const fileClickSpy = vi.spyOn(fileInput, 'click');
    fireEvent.click(screen.getByTestId('floating-mirror-file-btn'));
    expect(fileClickSpy).toHaveBeenCalledTimes(1);
    const docFile = new File(['hello'], 'note.txt', { type: 'text/plain' });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [docFile] } });
    });
    expect(onFileAttach).toHaveBeenCalledWith('sess-t', docFile, {
      pasteTarget: {
        kind: 'remote-window',
        streamId: 'stream-t',
        targetId: 'win-t',
      },
    });
    expect(screen.getByTestId('floating-mirror-transfer-status').textContent).toBe('文件路径已粘贴：note.txt');

    unregister();
  });
});
