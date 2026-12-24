// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { RemoteWindowVideoContent } from './RemoteWindowVideoContent';
import { RemoteWindowRuntimeStatusOverlays, useRemoteWindowRuntimeStatus } from './RemoteWindowRuntimeStatusOverlays';
import {
  REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS,
  REMOTE_WINDOW_RECONNECT_COPY_TABLE,
  decideRemoteWindowReconnectCopy,
} from './remote-window-recovery-state';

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
    expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed hasDecodedFrame />);
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('1');
    expect(screen.getByTestId('remote-window-video').style.visibility).toBe('visible');
    expect(screen.queryByTestId('remote-window-focus-display-canvas')).toBeNull();
    rerender(<RemoteWindowVideoContent {...common} videoHasPlayed hasDecodedFrame compositeSource />);
    expect(screen.getByTestId('remote-window-video').style.opacity).toBe('0');
    expect(screen.getByTestId('remote-window-video').style.visibility).toBe('hidden');
    expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');
  });

  it('renders explicit starting, error, and waiting truth after grace delay using plain copy', () => {
    vi.useFakeTimers();
    try {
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
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS); });
      expect(screen.getByTestId('remote-window-stage-status').textContent).toBe('正在连接…');
      rerender(<RemoteWindowVideoContent streamStarted={false} streamStatus="error" streamErrorMessage="capture failed" {...common} />);
      expect(screen.getByTestId('remote-window-stream-error').textContent).toContain('capture failed');
      rerender(<RemoteWindowVideoContent streamStarted={false} streamStatus="idle" {...common} />);
      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS); });
      expect(screen.getByTestId('remote-window-stage-status').textContent).toBe('正在连接…');
    } finally {
      vi.useRealTimers();
    }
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

  it('keeps connecting states silent for 4s and uses plain user copy without internal signaling or target jargon', () => {
    vi.useFakeTimers();
    try {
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
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
      expect(document.body.textContent).not.toContain('已完成信令协商');
      expect(document.body.textContent).not.toContain('1280x720');

      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS - 1); });
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();

      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByTestId('remote-window-stage-status').textContent).toBe('正在连接…');
      expect(document.body.textContent).not.toContain('已完成信令协商');

      rerender(<RemoteWindowVideoContent streamStarted streamStatus="awaiting-first-frame" {...common} />);
      expect(document.body.textContent).not.toContain('正在接收视频数据');

      // The stage chip disappears once frames actually play.
      rerender(<RemoteWindowVideoContent streamStarted streamStatus="streaming" {...common} videoHasPlayed />);
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders dedicated 2D frozen-frame canvas on top without WebGL canvas collision and hides copy for 4s', () => {
    vi.useFakeTimers();
    try {
      const frozenDisplayCanvasRef = { current: null };
      const common = {
        target,
        receiverAttached: false,
        overviewCropVisible: false,
        compositeSource: true,
        videoHasPlayed: false,
        hasDecodedFrame: false,
        frozenFrameAvailable: true,
        silentRetryActive: false,
        focusedVideoStyle: null,
        ...refs,
        frozenDisplayCanvasRef,
        onVideoLifecycle: vi.fn(),
      };
      render(<RemoteWindowVideoContent streamStarted={false} streamStatus="awaiting-first-data" {...common} />);
      expect(screen.getByTestId('remote-window-frozen-frame-canvas').style.opacity).toBe('1');
      expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('0');
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
      expect(screen.queryByTestId('remote-window-reconnect-delayed-status')).toBeNull();
      expect(document.body.textContent).not.toContain('已完成信令协商');

      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS); });
      expect(screen.getByTestId('remote-window-reconnect-delayed-status').textContent).toBe('正在重连…');
      expect(screen.getByTestId('remote-window-frozen-frame-canvas').style.opacity).toBe('1');
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps frozen scene completely silent for 4s and reveals delayed copy on top of the same frozen background', () => {
    vi.useFakeTimers();
    try {
      const common = {
        target,
        receiverAttached: false,
        overviewCropVisible: false,
        videoHasPlayed: false,
        hasDecodedFrame: false,
        frozenFrameAvailable: true,
        silentRetryActive: true,
        reconnectStatusText: '正在自动重连 (1)...',
        focusedVideoStyle: null,
        ...refs,
        onVideoLifecycle: vi.fn(),
      };
      const { rerender } = render(<RemoteWindowVideoContent streamStarted={false} streamStatus="starting" {...common} />);
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');
      expect(screen.queryByTestId('remote-window-stage-status')).toBeNull();
      expect(screen.queryByTestId('remote-window-reconnect-delayed-status')).toBeNull();

      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS - 1); });
      expect(screen.queryByTestId('remote-window-reconnect-delayed-status')).toBeNull();

      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.getByTestId('remote-window-reconnect-delayed-status').textContent).toBe('正在自动重连 (1)...');
      expect(screen.getByTestId('remote-window-video-wallpaper').style.opacity).toBe('0');
      expect(screen.getByTestId('remote-window-focus-display-canvas').style.opacity).toBe('1');

      // Once streaming resumes, delayed status disappears immediately.
      rerender(<RemoteWindowVideoContent {...common} streamStarted receiverAttached streamStatus="streaming" videoHasPlayed hasDecodedFrame />);
      expect(screen.queryByTestId('remote-window-reconnect-delayed-status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('delays background reconnect badge by 4s and cancels it when streaming recovers early', () => {
    vi.useFakeTimers();
    try {
      const startSelectedTargetRef = { current: vi.fn() };
      const streamRequestEpochRef = { current: 1 };
      const pendingNetworkPriorityPreferenceRef = { current: null };
      const lockedState = {
        phase: 'targetLocked',
        streamId: 'dead-1',
        streamStatus: 'starting',
        streamHandoff: null,
        target,
        targets: [target],
      } as unknown as Parameters<typeof useRemoteWindowRuntimeStatus>[0]['state'];
      const { result, rerender } = renderHook(
        ({ hasDecodedFrame, state }) => useRemoteWindowRuntimeStatus({
          activeSessionId: 'sess-1',
          state,
          hasDecodedFrame,
          startSelectedTargetRef,
          streamRequestEpochRef,
          pendingNetworkPriorityPreferenceRef,
        }),
        { initialProps: { hasDecodedFrame: false, state: lockedState } },
      );

      act(() => { result.current.handleBackgroundReconnect('dead-1', '网络重连中…'); });
      expect(startSelectedTargetRef.current).toHaveBeenCalledTimes(1);
      expect(result.current.backgroundReconnectMessage).toBeNull();

      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS - 1); });
      expect(result.current.backgroundReconnectMessage).toBeNull();

      act(() => { vi.advanceTimersByTime(1); });
      expect(result.current.backgroundReconnectMessage).toBe('网络重连中…');

      rerender({ hasDecodedFrame: true, state: { ...lockedState, streamStatus: 'streaming' } as typeof lockedState });
      expect(result.current.backgroundReconnectMessage).toBeNull();

      // Early recovery cancels pending timer before 4s.
      rerender({ hasDecodedFrame: false, state: lockedState });
      act(() => { result.current.handleBackgroundReconnect('dead-1', '网络重连中…'); });
      act(() => { vi.advanceTimersByTime(1000); });
      rerender({ hasDecodedFrame: true, state: { ...lockedState, streamStatus: 'streaming' } as typeof lockedState });
      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS); });
      expect(result.current.backgroundReconnectMessage).toBeNull();

      // scheduleBackgroundReconnectMessage honors the same 4s grace timer and cancels on recovery.
      rerender({ hasDecodedFrame: false, state: lockedState });
      act(() => { result.current.scheduleBackgroundReconnectMessage('网络重连中…'); });
      expect(result.current.backgroundReconnectMessage).toBeNull();
      act(() => { vi.advanceTimersByTime(REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS - 1); });
      expect(result.current.backgroundReconnectMessage).toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(result.current.backgroundReconnectMessage).toBe('网络重连中…');
      rerender({ hasDecodedFrame: true, state: { ...lockedState, streamStatus: 'streaming' } as typeof lockedState });
      expect(result.current.backgroundReconnectMessage).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('suppresses duplicate corner reconnect badge when showReconnectingBadge is false', () => {
    render(
      <RemoteWindowRuntimeStatusOverlays
        backgroundReconnectMessage="网络重连中…"
        showReconnectingBadge={false}
        networkPriorityPrompt={null}
        onChooseNetworkPriority={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('remote-window-reconnecting-corner-badge')).toBeNull();
  });

  it('evaluates reconnect copy policy table exhaustively and honors table swaps', () => {
    for (const row of REMOTE_WINDOW_RECONNECT_COPY_TABLE) {
      expect(decideRemoteWindowReconnectCopy(row)).toEqual(row);
    }
    const swapped = REMOTE_WINDOW_RECONNECT_COPY_TABLE.map((row) =>
      row.recovering && row.hasFrozenScene && row.silentRetryActive && !row.graceElapsed
        ? { ...row, showReconnectCopy: true }
        : row,
    );
    expect(decideRemoteWindowReconnectCopy({
      recovering: true,
      hasFrozenScene: true,
      silentRetryActive: true,
      graceElapsed: false,
    }, swapped).showReconnectCopy).toBe(true);
  });
});
