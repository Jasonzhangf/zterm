// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteWindowDecodedFrame } from './useRemoteWindowPlayback';
import { useSoloRailPreviewMirror } from './RemoteWindowSideGutterRails';

function makeVideoDrawable(): HTMLVideoElement {
  return {
    readyState: 4,
    videoWidth: 1280,
    videoHeight: 720,
  } as unknown as HTMLVideoElement;
}

describe('useSoloRailPreviewMirror', () => {
  it('skips redundant 2D draw when canvas is owned by hub preview consumer', () => {
    const listeners = new Set<(frame: RemoteWindowDecodedFrame) => void>();
    const hubOwnedCanvas = document.createElement('canvas');
    hubOwnedCanvas.dataset.hubPreviewConsumer = 'true';
    Object.defineProperty(hubOwnedCanvas, 'clientWidth', { configurable: true, value: 160 });
    Object.defineProperty(hubOwnedCanvas, 'clientHeight', { configurable: true, value: 90 });
    const hubGetContext = vi.spyOn(hubOwnedCanvas, 'getContext');

    const map = new Map<string, HTMLCanvasElement>([['win-1', hubOwnedCanvas]]);
    const { unmount } = renderHook(() =>
      useSoloRailPreviewMirror({
        canvasMap: map,
        targetRef: 'win-1',
        receiverMediaStream: {} as MediaStream,
        isAtlas: false,
        subscribeDecodedFrame: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      }),
    );

    const frame: RemoteWindowDecodedFrame = { video: makeVideoDrawable(), lane: 'focus' };
    listeners.forEach((cb) => cb(frame));
    expect(hubGetContext).not.toHaveBeenCalled();

    const fallbackCanvas = document.createElement('canvas');
    Object.defineProperty(fallbackCanvas, 'clientWidth', { configurable: true, value: 160 });
    Object.defineProperty(fallbackCanvas, 'clientHeight', { configurable: true, value: 90 });
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    vi.spyOn(fallbackCanvas, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    map.set('win-1', fallbackCanvas);

    listeners.forEach((cb) => cb(frame));
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(fallbackCanvas.hasAttribute('data-preview-ready')).toBe(true);
    unmount();
  });
});
