// @vitest-environment jsdom
import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMediaSourceKey, globalDecodedFrameSourceHub } from '@zterm/shared';
import { MacRemoteWindowStage } from './MacRemoteWindowStage';
import { publishMacStageDecodedSource } from './mac-remote-window-stage-helpers';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';

function createMockTransport(): MacRemoteWindowTransportPort {
  return {
    connected: true,
    sendRawJson: vi.fn(() => true),
    onServerMessage: vi.fn(() => () => {}),
    onConnectionChange: vi.fn(() => () => {}),
  } as unknown as MacRemoteWindowTransportPort;
}

describe('MacRemoteWindowStage decode/display decoupling', () => {
  afterEach(() => {
    cleanup();
    globalDecodedFrameSourceHub.reset();
    vi.restoreAllMocks();
  });

  it('publishes decoded video source with normalized crop and releases panel lease on cleanup', () => {
    const videoEl = document.createElement('video');
    Object.defineProperty(videoEl, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 1920, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 1080, configurable: true });

    const dispose = publishMacStageDecodedSource({
      hostKey: 'mac-studio',
      streamId: 'stream-mac-1',
      targetId: 'win-mac-1',
      videoRef: { current: videoEl },
      normalizedCrop: { nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
    });

    const sourceKey = buildMediaSourceKey('mac-studio', 'win-mac-1');
    expect(globalDecodedFrameSourceHub.getLeaseSummary(sourceKey)).toEqual({
      panel: 1,
      preview: 0,
      floating: 0,
      total: 1,
    });
    const view = globalDecodedFrameSourceHub.readFrameView(sourceKey);
    expect(view?.drawable).toBe(videoEl);
    expect(view?.crop).toEqual({ sx: 960, sy: 0, sw: 960, sh: 1080 });

    dispose();
    expect(globalDecodedFrameSourceHub.hasActiveLease(sourceKey)).toBe(false);
    expect(globalDecodedFrameSourceHub.readFrameView(sourceKey)).toBeNull();
  });

  it('emits event-driven hub frame notifications on video loadeddata and cleans up listeners', () => {
    const videoEl = document.createElement('video');
    Object.defineProperty(videoEl, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 720, configurable: true });

    const dispose = publishMacStageDecodedSource({
      hostKey: 'mac-rvfc',
      streamId: 'stream-rvfc-1',
      targetId: 'win-rvfc-1',
      videoRef: { current: videoEl },
    });

    const sourceKey = buildMediaSourceKey('mac-rvfc', 'win-rvfc-1');
    const seenSeqs: number[] = [];
    const unsub = globalDecodedFrameSourceHub.subscribeFrame(sourceKey, (view) => {
      if (view) seenSeqs.push(view.frameSeq);
    });

    videoEl.dispatchEvent(new Event('loadeddata'));
    expect(seenSeqs).toEqual([0, 1]);

    dispose();
    videoEl.dispatchEvent(new Event('loadeddata'));
    expect(seenSeqs).toEqual([0, 1]);
    unsub();
  });

  it('keeps the single <video> DOM node alive across uncropped and cropped-aspect-box transitions', () => {
    const transport = createMockTransport();
    const { container, rerender } = render(
      <MacRemoteWindowStage
        open
        embedded
        persistKey="mac-decouple-test"
        transport={transport}
        onClose={vi.fn()}
      />,
    );

    const initialVideos = container.querySelectorAll('video');
    expect(initialVideos.length).toBe(1);
    const videoNode = initialVideos[0];

    rerender(
      <MacRemoteWindowStage
        open
        embedded
        persistKey="mac-decouple-test"
        transport={transport}
        slotCrop={{
          targetId: 'win-slot-1',
          pid: 123,
          windowId: 456,
          nx: 0,
          ny: 0,
          nw: 0.5,
          nh: 1,
          origWidth: 800,
          origHeight: 600,
          title: 'Slot 1',
        }}
        onClose={vi.fn()}
      />,
    );

    const croppedVideos = container.querySelectorAll('video');
    expect(croppedVideos.length).toBe(1);
    expect(croppedVideos[0]).toBe(videoNode);
  });
});
