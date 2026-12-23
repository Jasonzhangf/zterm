// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

    // Pointer clicks forward to the original pane session/stream/target.
    fireEvent.pointerDown(mirrorCanvas, { pointerId: 7, pointerType: 'touch', clientX: 160, clientY: 90, button: 0 });
    fireEvent.pointerUp(mirrorCanvas, { pointerId: 7, pointerType: 'touch', clientX: 160, clientY: 90, button: 0 });
    expect(sendInput).toHaveBeenCalledWith('sess-1', expect.objectContaining({
      streamId: 'stream-1',
      targetId: 'win-1',
      event: expect.objectContaining({ kind: 'pointer', phase: 'down', normalizedX: 0.5, normalizedY: 0.5 }),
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
});
