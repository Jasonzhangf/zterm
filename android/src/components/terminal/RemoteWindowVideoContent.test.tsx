// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { RemoteWindowVideoContent } from './RemoteWindowVideoContent';

afterEach(cleanup);

const target: RemoteWindowStreamTargetManifest = {
  streamTargetId: 'target',
  videoTarget: {
    kind: 'app-window',
    appBundleId: 'com.example.app',
    pid: 42,
    windowId: 'window',
    title: 'Example',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 },
  },
  inputTarget: { kind: 'app-window' },
  streamMode: 'interactive',
  focusPolicy: 'bring-to-focus',
  inputRoute: 'os-event',
  capture: {
    source: 'ScreenCaptureKit',
    coordinateSpace: 'macos-top-left-px',
    scale: 1,
    createdAt: '2026-08-19T00:00:00.000Z',
  },
};

const refs = {
  overviewCanvasRef: { current: null },
  focusDisplayCanvasRef: { current: null },
  videoElementRef: { current: null },
  overviewVideoElementRef: { current: null },
};

describe('RemoteWindowVideoContent view owner', () => {
  it('renders attached media and emits media lifecycle intents', () => {
    const onVideoLifecycle = vi.fn();
    render(<RemoteWindowVideoContent
      streamStarted
      streamStatus="streaming"
      target={target}
      receiverAttached
      overviewCropVisible
      videoHasPlayed={false}
      
      focusedVideoStyle={null}
      {...refs}
      onVideoLifecycle={onVideoLifecycle}
    />);
    fireEvent.loadedMetadata(screen.getByTestId('remote-window-video'));
    fireEvent.canPlay(screen.getByTestId('remote-window-video'));
    expect(onVideoLifecycle).toHaveBeenNthCalledWith(1, 'loadedmetadata');
    expect(onVideoLifecycle).toHaveBeenNthCalledWith(2, 'canplay');
    expect(screen.getByTestId('remote-window-overview-crop')).toBeTruthy();
    const overviewCanvas = screen.getByTestId('remote-window-overview-crop');
    expect(overviewCanvas.style.objectFit).toBe('contain');
    expect(overviewCanvas.style.objectPosition).toBe('50% 50%');
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
  });

  it('renders live video directly without focus display canvas for non-composite streams', () => {
    render(<RemoteWindowVideoContent
      streamStarted
      streamStatus="streaming"
      target={target}
      receiverAttached
      overviewCropVisible={false}
      videoHasPlayed={false}
      focusedVideoStyle={null}
      {...refs}
      onVideoLifecycle={vi.fn()}
    />);
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
    const video = screen.getByTestId('remote-window-video');
    expect(video.style.objectFit).toBe('contain');
    expect(video.style.objectPosition).toBe('50% 50%');
    expect(video.style.opacity).toBe('0');
  });

  it('reveals live video or frozen/composite focus canvas according to render state', () => {
    const common = {
      streamStarted: true,
      streamStatus: 'streaming',
      target,
      receiverAttached: true,
      overviewCropVisible: false,
      focusedVideoStyle: null,
      ...refs,
      onVideoLifecycle: vi.fn(),
    };
    const { rerender } = render(<RemoteWindowVideoContent {...common} videoHasPlayed={false} frozenFrameAvailable={false} />);
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('0');
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed={false} frozenFrameAvailable />);
    expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('0');
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed frozenFrameAvailable={false} />);
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('1');
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed={false} hasDecodedFrame={false} />);
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('0');
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
    expect(screen.getByTestId('remote-window-stage-status')).toBeTruthy();
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed hasDecodedFrame />);
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('1');
    expect(screen.getByTestId('remote-window-video').style.visibility).toBe('visible');
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed hasDecodedFrame compositeSource />);
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('0');
    expect(screen.getByTestId('remote-window-video').style.visibility).toBe('hidden');
    expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');
  });

  it('renders explicit starting, error, and waiting truth', () => {
    const common = {
      target,
      receiverAttached: false,
      overviewCropVisible: false,
      videoHasPlayed: false,
      
      focusedVideoStyle: null,
      ...refs,
      onVideoLifecycle: vi.fn(),
    };
    const { rerender } = render(<RemoteWindowVideoContent streamStarted={false} streamStatus="starting" {...common} />);
    expect(screen.getByText('正在建立视频流')).toBeTruthy();
    rerender(<RemoteWindowVideoContent streamStarted={false} streamStatus="error" streamErrorMessage="capture failed" {...common} />);
    expect(screen.getByTestId('remote-window-stream-error').textContent).toContain('capture failed');
    rerender(<RemoteWindowVideoContent streamStarted={false} streamStatus="idle" {...common} />);
    expect(screen.getByText('等待视频流')).toBeTruthy();
  });

  it('holds the cached frozen frame with zero black screen or waiting text across transient recovery states', () => {
    const common = {
      target,
      receiverAttached: false,
      overviewCropVisible: false,
      videoHasPlayed: false,
      hasDecodedFrame: false,
      frozenFrameAvailable: true,
      silentRetryActive: true,
      focusedVideoStyle: null,
      ...refs,
      onVideoLifecycle: vi.fn(),
    };
    const { rerender } = render(<RemoteWindowVideoContent streamStarted streamStatus="starting" {...common} />);
    expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
    expect(screen.queryByTestId('remote-window-stream-error')).toBeNull();
    expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');

    rerender(<RemoteWindowVideoContent streamStarted streamStatus="awaiting-first-frame" {...common} />);
    expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
    expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');

    rerender(<RemoteWindowVideoContent streamStarted={false} streamStatus="error" streamErrorMessage="transient" {...common} />);
    expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
    expect(screen.queryByTestId('remote-window-stream-error')).toBeNull();
    expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');
  });

  it.each([
    { label: 'attached frozen media', streamStarted: true, receiverAttached: true },
    { label: 'unattached media', streamStarted: false, receiverAttached: false },
  ])('exposes a working manual retry after automatic retry exhaustion for $label', ({ streamStarted, receiverAttached }) => {
    const onRetryStream = vi.fn();
    render(<RemoteWindowVideoContent
      streamStarted={streamStarted}
      streamStatus="error"
      reconnectStatusText="自动重连已停止，可手动重试"
      silentRetryActive={false}
      onRetryStream={onRetryStream}
      target={target}
      receiverAttached={receiverAttached}
      overviewCropVisible={false}
      videoHasPlayed={false}
      focusedVideoStyle={null}
      {...refs}
      onVideoLifecycle={vi.fn()}
    />);

    const retry = screen.getByTestId('remote-window-retry-stream');
    expect(retry.textContent).toBe('立即重连');
    fireEvent.click(retry);
    expect(onRetryStream).toHaveBeenCalledTimes(1);
  });

  it('names the post-connect gap instead of reusing the idle text', () => {
    const common = {
      target,
      receiverAttached: true,
      overviewCropVisible: false,
      videoHasPlayed: false,
      focusedVideoStyle: null,
      ...refs,
      onVideoLifecycle: vi.fn(),
    };
    const { rerender } = render(<RemoteWindowVideoContent streamStarted streamStatus="awaiting-first-data" {...common} />);
    expect(screen.getByTestId('remote-window-stage-status').textContent).toBe('已完成信令协商，等待视频数据');
    rerender(<RemoteWindowVideoContent streamStarted streamStatus="awaiting-first-frame" {...common} />);
    expect(screen.getByTestId('remote-window-stage-status').textContent).toBe('正在接收视频数据，等待首帧');
    // The stage chip disappears once frames actually play.
    rerender(<RemoteWindowVideoContent streamStarted streamStatus="streaming" {...common} videoHasPlayed />);
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
  });
});
