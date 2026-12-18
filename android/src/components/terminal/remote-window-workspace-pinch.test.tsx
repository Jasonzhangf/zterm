// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteWindowOverlay } from './RemoteWindowOverlay';
import { WorkspaceControlsProvider } from './WorkspaceControls';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

function makeTarget(id: string): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: {
      kind: 'app-window',
      appBundleId: 'com.apple.TextEdit',
      pid: 123,
      windowId: '101',
      title: 'TextEdit',
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 10, y: 40, width: 800, height: 560 },
    },
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
    },
  };
}

function mockSurfaceRect(surface: HTMLElement, width = 360, height = 520) {
  Object.defineProperty(surface, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      toJSON: () => ({}),
    }),
  });
}

function readScale(el: HTMLElement): number {
  const match = /scale\(([^)]+)\)/.exec(el.style.transform || '');
  return match ? Number.parseFloat(match[1]!) : 1;
}

async function flushSurfaceFrames() {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 40));
  });
}

afterEach(() => {
  cleanup();
});

describe('workspace multi-pane pinch fullscreen transition', () => {
  it('maximizes multi-pane on pinch out first, zooms only once fullscreen, unzooms cleanly to 1x, and restores multi-pane on next pinch in', async () => {
    const target = makeTarget('app-pinch-stage');
    const mediaStream = { id: 'media-stream-pinch-stage' } as MediaStream;
    const requestTargets = vi.fn(async () => ({ requestId: 'rw-pinch', targets: [target] }));
    const startStream = vi.fn(async (_sid: string, _t: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream,
    }));
    const onSetWorkspacePaneZoomed = vi.fn();

    const makeElement = (workspacePaneZoomed: boolean) => (
      <WorkspaceControlsProvider blocked={false} onLayout={vi.fn()}>
        <RemoteWindowOverlay
          workspacePane
          workspaceSplit
          workspaceQuad
          workspaceFocused
          workspaceSlotId="book/pinch"
          workspacePaneZoomed={workspacePaneZoomed}
          onSetWorkspacePaneZoomed={onSetWorkspacePaneZoomed}
          activeSessionId="session-pinch"
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'session-pinch', target }}
          requestTargets={requestTargets}
          startStream={startStream}
        />
      </WorkspaceControlsProvider>
    );

    const { rerender } = render(makeElement(false));
    await screen.findByTestId('remote-window-video');
    const surface = screen.getByTestId('remote-window-video-surface');
    const zoomLayer = screen.getByTestId('remote-window-zoom-layer');
    mockSurfaceRect(surface);
    await flushSurfaceFrames();

    // 1. Multi-pane pinch out past 1.15 -> maximize first, reset/keep scale at 1.0, latch extra spread.
    fireEvent.pointerDown(surface, { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 1, pointerType: 'touch', clientX: 80, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 2, pointerType: 'touch', clientX: 220, clientY: 100, button: 0, buttons: 1 });
    // Further spread during same latched gesture must NOT zoom into the video.
    fireEvent.pointerMove(surface, { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 2, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 1, pointerType: 'touch', clientX: 40, clientY: 100, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 2, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 0 });
    await flushSurfaceFrames();

    expect(onSetWorkspacePaneZoomed).toHaveBeenCalledTimes(1);
    expect(onSetWorkspacePaneZoomed).toHaveBeenCalledWith(true);
    expect(readScale(zoomLayer)).toBe(1);

    // Parent transitions workspacePaneZoomed -> true (fullscreen adaptation).
    onSetWorkspacePaneZoomed.mockClear();
    rerender(makeElement(true));
    await flushSurfaceFrames();

    // 2. Now already in fullscreen at 1.0: pinch out performs real video zoom (scale > 1).
    fireEvent.pointerDown(surface, { pointerId: 3, pointerType: 'touch', clientX: 100, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 4, pointerType: 'touch', clientX: 200, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 3, pointerType: 'touch', clientX: 60, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 4, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 3, pointerType: 'touch', clientX: 60, clientY: 100, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 4, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 0 });

    await waitFor(() => {
      expect(readScale(zoomLayer)).toBeGreaterThan(1.5);
    });
    expect(onSetWorkspacePaneZoomed).not.toHaveBeenCalled();

    // 3. While zoomed in fullscreen: pinch in zooms back down to 1.0 without collapsing multi-pane in same stroke.
    fireEvent.pointerDown(surface, { pointerId: 5, pointerType: 'touch', clientX: 60, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 6, pointerType: 'touch', clientX: 260, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 5, pointerType: 'touch', clientX: 130, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 6, pointerType: 'touch', clientX: 190, clientY: 100, button: 0, buttons: 1 });
    // Even over-pinching inward in the same gesture must stop cleanly at 1.0 without calling restore.
    fireEvent.pointerMove(surface, { pointerId: 5, pointerType: 'touch', clientX: 145, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 6, pointerType: 'touch', clientX: 175, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 5, pointerType: 'touch', clientX: 145, clientY: 100, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 6, pointerType: 'touch', clientX: 175, clientY: 100, button: 0, buttons: 0 });

    await waitFor(() => {
      expect(readScale(zoomLayer)).toBe(1);
    });
    expect(onSetWorkspacePaneZoomed).not.toHaveBeenCalled();

    // 4. Subsequent pinch in at base scale 1.0 restores multi-pane preview layout.
    fireEvent.pointerDown(surface, { pointerId: 7, pointerType: 'touch', clientX: 100, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerDown(surface, { pointerId: 8, pointerType: 'touch', clientX: 200, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 7, pointerType: 'touch', clientX: 120, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerMove(surface, { pointerId: 8, pointerType: 'touch', clientX: 180, clientY: 100, button: 0, buttons: 1 });
    fireEvent.pointerUp(surface, { pointerId: 7, pointerType: 'touch', clientX: 120, clientY: 100, button: 0, buttons: 0 });
    fireEvent.pointerUp(surface, { pointerId: 8, pointerType: 'touch', clientX: 180, clientY: 100, button: 0, buttons: 0 });
    await flushSurfaceFrames();

    expect(onSetWorkspacePaneZoomed).toHaveBeenCalledTimes(1);
    expect(onSetWorkspacePaneZoomed).toHaveBeenCalledWith(false);
  });
});
