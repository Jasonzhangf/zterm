// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PLAYBACK_REARM_SCHEDULE_TABLE,
  decidePlaybackRearmSchedule,
  useRemoteWindowPlayback,
} from './useRemoteWindowPlayback';

afterEach(() => { cleanup(); vi.useRealTimers(); });

function stream(id: string, trackId = `${id}-track`): MediaStream {
  const track = Object.assign(new EventTarget(), {
    id: trackId,
    kind: 'video',
    readyState: 'live',
    muted: false,
  });
  return {
    id,
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
}

describe('useRemoteWindowPlayback owner', () => {
  it.each(['focus', 'overview'] as const)('only projects accepted frames from the active %s binding', async lane => {
    const video = document.createElement('video');
    const receiver = stream('codex');
    const binding = { streamId: 'codex', mediaPlanVersion: 2, lane, mediaEpoch: 1,
      mediaStream: receiver, trackId: 'codex-track' };
    let frame!: VideoFrameRequestCallback;
    video.requestVideoFrameCallback = fn => { frame = fn; return 1; };
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(async () => {});
    Object.defineProperties(video, {
      readyState: { value: 4 }, videoWidth: { value: 1280 }, videoHeight: { value: 720 },
    });
    const commitDecodedFrame = vi.fn(() => true).mockReturnValueOnce(false);
    const onDecodedFrameSize = vi.fn();
    const onFirstDecodedFrame = vi.fn();
    const projected = vi.fn();
    const focus = lane === 'focus';
    const props = {
      receiverMediaStream: focus ? receiver : null, overviewMediaStream: focus ? null : receiver,
      receiverPlaybackBinding: focus ? binding : null, overviewPlaybackBinding: focus ? null : binding,
      videoElementRef: { current: focus ? video : null }, overviewVideoElementRef: { current: focus ? null : video },
      streamStatus: 'streaming', onDecodedFrameSize, onFirstDecodedFrame, commitDecodedFrame,
    };
    const { result, rerender } = renderHook((streamId: string) => useRemoteWindowPlayback({ ...props, streamId }),
      { initialProps: 'codex' });
    await act(async () => { result.current.subscribeDecodedFrame(projected); });
    expect(result.current.videoHasPlayed).toBe(false);
    const send = () => act(() => frame(0, {} as VideoFrameCallbackMetadata));
    send();
    expect(projected).not.toHaveBeenCalled();
    expect(onDecodedFrameSize).not.toHaveBeenCalled();
    expect(onFirstDecodedFrame).not.toHaveBeenCalled();
    expect(result.current.hasDecodedFrame).toBe(false);
    send();
    expect(projected).toHaveBeenCalledTimes(1);
    expect(onFirstDecodedFrame).toHaveBeenCalledTimes(focus ? 1 : 0);
    expect(result.current.hasDecodedFrame).toBe(focus);
    rerender('chatgpt');
    send();
    expect(projected).toHaveBeenCalledTimes(1);
    expect(commitDecodedFrame).toHaveBeenCalledTimes(2);
    rerender('codex');
    send();
    expect(projected).toHaveBeenCalledTimes(2);
    expect(commitDecodedFrame).toHaveBeenLastCalledWith(expect.objectContaining({ frameId: 3, lane }));
    if (focus) {
      act(() => {
        result.current.invalidatePlayback();
        result.current.updateVisibility(false);
        result.current.restoreRetainedPlayback(true);
      });
      commitDecodedFrame.mockReturnValueOnce(false);
      send();
      expect(result.current.videoHasPlayed).toBe(false);
      expect(result.current.hasDecodedFrame).toBe(false);
      expect(projected).toHaveBeenCalledTimes(2);
      send();
      expect(result.current.hasDecodedFrame).toBe(true);
      expect(projected).toHaveBeenCalledTimes(3);
    }
  });

  it.each(['quiet', 'receive', 'present', 'recovered', 'returned', 'legacy', 'hung', 'legacy-quiet'] as const)(
    'monitors a live receiver past the resume window: %s', async scenario => {
      vi.useFakeTimers();
      const receiver = stream('running');
      const video = document.createElement('video');
      video.play = vi.fn(async () => {});
      let frame: VideoFrameRequestCallback | undefined;
      video.requestVideoFrameCallback = fn => { frame = fn; return 1; };
      video.cancelVideoFrameCallback = vi.fn();
      Object.defineProperties(video, {
        videoWidth: { value: 800 }, videoHeight: { value: 600 }, readyState: { value: 4 }, paused: { value: false },
      });
      let tick = 0;
      const read = vi.fn(async () => {
        if (scenario === 'hung' && tick === 16) await new Promise<void>(() => {});
        const delivered = scenario === 'present' || scenario === 'recovered' ? tick : 0;
        return { streamId: receiver.id, lane: 'focus' as const, mediaEpoch: 0, trackId: 'running-track',
          framesSent: scenario.startsWith('legacy') || scenario === 'returned' ? undefined : scenario === 'quiet' ? 1 : tick,
          packetsSent: scenario === 'legacy-quiet' ? 42 : tick, bytesReceived: delivered * 200,
          framesDecoded: delivered, sampledAtMs: Date.now() };
      });
      const onProjectionError = vi.fn();
      const videoElementRef = { current: video };
      const readMediaActivityRef = { current: read };
      const overviewVideoElementRef = { current: null };
      const { result } = renderHook(() => useRemoteWindowPlayback({
        receiverMediaStream: receiver, overviewMediaStream: null, streamStatus: 'streaming',
        streamId: receiver.id, videoElementRef, overviewVideoElementRef,
        onProjectionError, readMediaActivityRef,
      }));
      for (tick = 1; tick <= 27; tick++) {
        await act(async () => {
          if (scenario === 'returned' && tick === 16) {
            result.current.invalidatePlayback();
            result.current.restoreRetainedPlayback(true);
            expect(video.play).toHaveBeenCalledTimes(2);
          }
          if (tick <= 15 || (scenario === 'recovered' && tick >= 20)) {
            frame?.(tick, { presentedFrames: tick } as VideoFrameCallbackMetadata);
          }
          await vi.advanceTimersByTimeAsync(1000);
        });
      }
      expect(read).toHaveBeenCalled();
      if (scenario === 'returned') {
        expect(video.play).toHaveBeenCalledTimes(3);
        expect(onProjectionError).toHaveBeenCalledOnce();
      } else if (scenario === 'legacy' || scenario === 'hung') {
        expect(onProjectionError).toHaveBeenCalledOnce();
      } else if (scenario === 'receive' || scenario === 'present') {
        expect(onProjectionError).toHaveBeenCalledOnce();
        expect(onProjectionError.mock.calls[0][0]).toContain(scenario);
      } else {
        expect(onProjectionError).not.toHaveBeenCalled();
      }
      if (scenario === 'recovered') expect(video.play).toHaveBeenCalledTimes(2);
    },
  );
  it('reveals after play resolves when requestVideoFrameCallback is unavailable', async () => {
    const video = document.createElement('video');
    Object.defineProperty(video, 'requestVideoFrameCallback', {
      configurable: true,
      value: undefined,
    });
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('no-rvfc');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const { result } = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    await waitFor(() => expect(result.current.videoHasPlayed).toBe(true));
  });

  it('rearms the same live receiver on browser foreground lifecycle events', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    const callbacks: Array<() => void> = [];
    video.requestVideoFrameCallback = vi.fn((callback: () => void) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-live');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    const callbackCount = callbacks.length;
    act(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));

    await waitFor(() => expect(callbacks.length).toBeGreaterThan(callbackCount));
    expect(video.srcObject).toBe(receiver);
    expect(video.play).toHaveBeenCalledTimes(2);
  });

  it('rearms an active receiver on native resume when ArkWeb keeps visibility hidden', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    const callbacks: Array<() => void> = [];
    video.requestVideoFrameCallback = vi.fn((callback: () => void) => {
      callbacks.push(callback);
      return callbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('native-resume-live');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    await waitFor(() => expect(callbacks.length).toBeGreaterThan(0));
    const callbackCount = callbacks.length;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());

    await waitFor(() => expect(callbacks.length).toBeGreaterThan(callbackCount));
    expect(video.srcObject).toBe(receiver);
    expect(video.play).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });

  it('does not classify a quiet desktop as a failed stream after resume', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    video.requestVideoFrameCallback = vi.fn(() => 1);
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-stalled');
    const onProjectionError = vi.fn();
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
    }));

    act(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(onProjectionError).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps legacy playback without sender reports, continuous traffic %s', async continuous => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-static-active');
    const onProjectionError = vi.fn();
    let bytesReceived = 100;
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'resume-static-active-track',
        bytesReceived,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    act(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
    for (let index = 0; index < 14; index += 1) {
      if (continuous || index < 2) bytesReceived += 20;
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
      });
    }
    expect(readMediaActivityRef.current).toHaveBeenCalled();
    expect(onProjectionError).not.toHaveBeenCalled();
    expect(video.srcObject).toBe(receiver);
  });

  it.each([[0, false], [1200, false], [0, true]] as const)('reports stalled receive after a %d ms first read, initial burst %s', async (delay, burst) => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-no-receive');
    const onProjectionError = vi.fn();
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'resume-no-receive-track',
        framesSent: Date.now(),
        bytesReceived: burst && Date.now() >= firstPacketAt ? 200 : 100,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    const firstPacketAt = Date.now() + 2000;
    if (delay) {
      const sample = await readMediaActivityRef.current();
      readMediaActivityRef.current.mockClear().mockImplementationOnce(
        () => new Promise(resolve => setTimeout(() => resolve(sample), delay)),
      );
    }
    act(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
    for (let index = 0; index < 10; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(readMediaActivityRef.current).toHaveBeenCalledTimes(burst ? 5 : delay ? 4 : 3);
    expect(onProjectionError).toHaveBeenCalledTimes(1);
    expect(onProjectionError).toHaveBeenCalledWith('remote window video receive stopped after foreground resume');
    expect(video.srcObject).toBe(receiver);
  });

  it('probes keyframe and rearms playback instead of failing when a track is muted before media advances', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    video.requestVideoFrameCallback = vi.fn(() => 1);
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-muted');
    const track = receiver.getVideoTracks()[0] as MediaStreamTrack & { muted: boolean };
    track.muted = true;
    const onProjectionError = vi.fn();
    const requestKeyframe = vi.fn(() => true);
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'resume-muted-track',
        bytesReceived: null,
        framesSent: 0,
        requestKeyframe,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    act(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
    for (let index = 0; index < 4; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(requestKeyframe).toHaveBeenCalledTimes(1);
    expect(video.play).toHaveBeenCalled();
    expect(onProjectionError).not.toHaveBeenCalled();
  });

  it('restarts resumed stream after 2 samples when track stays muted with stalled bytes after resume', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resumed-muted-stalled');
    const track = receiver.getVideoTracks()[0] as MediaStreamTrack & { muted: boolean };
    track.muted = true;
    const onProjectionError = vi.fn();
    const requestKeyframe = vi.fn(() => true);
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'resumed-muted-stalled-track',
        bytesReceived: 1024,
        requestKeyframe,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());
    for (let index = 0; index < 5; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(requestKeyframe).toHaveBeenCalledTimes(1);
    expect(onProjectionError).toHaveBeenCalledWith('remote window video track remained muted after foreground resume');
  });

  it.each([
    { flag: { peerDisconnected: true }, label: 'peerDisconnected' },
    { flag: { peerChannelClosed: true }, label: 'peerChannelClosed' },
  ])('restarts after sustained $label after foreground resume', async ({ flag }) => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-dead-peer');
    const onProjectionError = vi.fn();
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'resume-dead-peer-track',
        bytesReceived: 100,
        sampledAtMs: Date.now(),
        ...flag,
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());
    for (let index = 0; index < 4; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).toHaveBeenCalledTimes(1);
    expect(onProjectionError).toHaveBeenCalledWith('remote window video peer disconnected after foreground resume');
  });

  it('restarts unresponsive peer on foreground resume when probe replies stop while live quiet desktop stays open', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('resume-unresponsive');
    const onProjectionError = vi.fn();
    const requestKeyframe = vi.fn(() => true);
    let replies = 1;
    let alive = false;
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'resume-unresponsive-track',
        bytesReceived: 100,
        framesSent: 50,
        peerProbeReplies: alive ? ++replies : replies,
        requestKeyframe,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    // Live quiet desktop where peer replies advance stays open.
    alive = true;
    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());
    for (let index = 0; index < 4; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).not.toHaveBeenCalled();

    // Dead peer where probe replies stall triggers keyframe at tick 1 (150ms immediate sample) and restart after 3 stalled samples.
    alive = false;
    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestKeyframe).not.toHaveBeenCalled();
    expect(onProjectionError).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(850);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestKeyframe).toHaveBeenCalledTimes(1);
    expect(onProjectionError).not.toHaveBeenCalled();

    for (let index = 0; index < 3; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).toHaveBeenCalledTimes(1);
    expect(onProjectionError).toHaveBeenCalledWith('remote window video peer unresponsive after foreground resume');
    view.unmount();
  });

  it('restarts on foreground network stall or peer disconnect without waiting for a hidden/visible resume', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('foreground-stall');
    const onProjectionError = vi.fn();
    let replies = 1;
    let alive = true;
    let disconnected = false;
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'foreground-stall-track',
        bytesReceived: 100,
        framesSent: 50,
        peerProbeReplies: alive ? ++replies : replies,
        ...(disconnected ? { peerDisconnected: true } : {}),
        requestKeyframe: vi.fn(() => true),
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: document.createElement('video') };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    // Advancing probe replies keep a quiet foreground stream alive.
    for (let index = 0; index < 3; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).not.toHaveBeenCalled();

    // Foreground network blackhole (stalled peerProbeReplies) restarts after 6 stalled intervals.
    alive = false;
    for (let index = 0; index < 7; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).toHaveBeenCalledWith('remote window video peer unresponsive');

    onProjectionError.mockClear();
    disconnected = true;
    act(() => window.ZTermNativeLifecycle?.notifyNetworkChange?.());
    for (let index = 0; index < 4; index += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).toHaveBeenCalledWith('remote window video peer disconnected after foreground resume');
    view.unmount();
  });

  it('reports an explicitly ended media track without waiting for frame inactivity', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('ended-track');
    const track = receiver.getTracks()[0] as MediaStreamTrack & { readyState: string };
    const onProjectionError = vi.fn();
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
    }));

    await act(async () => { await Promise.resolve(); });
    track.readyState = 'ended';
    act(() => { track.dispatchEvent(new Event('ended')); });
    expect(onProjectionError).toHaveBeenCalledWith('remote window video track ended');
  });

  it('does not rearm a receiver after its stream has failed', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    video.requestVideoFrameCallback = vi.fn(() => 1);
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('native-resume-failed');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const { rerender } = renderHook(
      ({ streamStatus }) => useRemoteWindowPlayback({
        receiverMediaStream: receiver,
        overviewMediaStream: null,
        streamStatus,
        streamId: receiver.id,
        videoElementRef,
        overviewVideoElementRef,
      }),
      { initialProps: { streamStatus: 'streaming' } },
    );
    await waitFor(() => expect(video.play).toHaveBeenCalledTimes(1));
    rerender({ streamStatus: 'error' });
    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());
    await new Promise((resolve) => window.setTimeout(resolve, 5));
    expect(video.play).toHaveBeenCalledTimes(1);
  });

  it('reports track attach, decoded first frame, and playing as separate telemetry facts', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    const frameCallbacks: Array<() => void> = [];
    video.requestVideoFrameCallback = vi.fn((callback: () => void) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    let resolvePlay!: () => void;
    video.play = vi.fn(() => new Promise<void>((resolve) => {
      resolvePlay = resolve;
    }));
    const onVideoDebug = vi.fn();
    const receiver = stream('telemetry');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const { result } = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onVideoDebug,
    }));

    await waitFor(() => expect(onVideoDebug).toHaveBeenCalled());
    expect(onVideoDebug.mock.calls[onVideoDebug.mock.calls.length - 1]?.[0]).toMatchObject({
      trackAttachedAt: expect.any(Number),
      decodedFirstFrameAt: null,
      playingAt: null,
    });
    act(() => resolvePlay());
    await waitFor(() => expect(onVideoDebug.mock.calls[onVideoDebug.mock.calls.length - 1]?.[0].playingAt).toEqual(expect.any(Number)));
    // hasDecodedFrame must stay false until a real decoded frame arrives via rVFC.
    expect(result.current.hasDecodedFrame).toBe(false);
    act(() => frameCallbacks[0]?.());
    await waitFor(() => expect(onVideoDebug.mock.calls[onVideoDebug.mock.calls.length - 1]?.[0].decodedFirstFrameAt).toEqual(expect.any(Number)));
    expect(result.current.hasDecodedFrame).toBe(true);
  });

  it('rejects a late frame reveal from the previous receiver epoch', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    const frameCallbacks: Array<() => void> = [];
    video.requestVideoFrameCallback = vi.fn((callback: () => void) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => new Promise<void>(() => {}));
    const first = stream('first');
    const second = stream('second');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const { result, rerender } = renderHook(
      ({ receiverMediaStream }) => useRemoteWindowPlayback({
        receiverMediaStream,
        overviewMediaStream: null,
        streamStatus: 'streaming',
        streamId: receiverMediaStream.id,
        videoElementRef,
        overviewVideoElementRef,
      }),
      { initialProps: { receiverMediaStream: first } },
    );

    await waitFor(() => expect(frameCallbacks.length).toBeGreaterThan(0));
    const staleFrame = frameCallbacks[0];
    rerender({ receiverMediaStream: second });
    await waitFor(() => expect(video.srcObject).toBe(second));
    const currentFrame = frameCallbacks[frameCallbacks.length - 1];
    act(() => staleFrame());
    expect(result.current.videoHasPlayed).toBe(false);
    act(() => currentFrame());
    expect(result.current.videoHasPlayed).toBe(true);
  });

  it('binds decoded geometry to the immutable stream track and rejects stale callbacks', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: () => void) => number;
    };
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    const frameCallbacks: Array<() => void> = [];
    video.requestVideoFrameCallback = vi.fn((callback: () => void) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => new Promise<void>(() => {}));
    const onDecodedFrameSize = vi.fn();
    const first = stream('first', 'first-track');
    const second = stream('second', 'second-track');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const { result, rerender } = renderHook(
      ({ receiverMediaStream }) => useRemoteWindowPlayback({
        receiverMediaStream,
        overviewMediaStream: null,
        streamStatus: 'streaming',
        streamId: receiverMediaStream.id,
        videoElementRef,
        overviewVideoElementRef,
        onDecodedFrameSize,
      }),
      { initialProps: { receiverMediaStream: first } },
    );

    await waitFor(() => expect(frameCallbacks.length).toBeGreaterThan(0));
    const staleFrame = frameCallbacks[0];
    rerender({ receiverMediaStream: second });
    await waitFor(() => expect(video.srcObject).toBe(second));
    const currentFrame = frameCallbacks[frameCallbacks.length - 1];

    act(() => staleFrame());
    expect(onDecodedFrameSize).not.toHaveBeenCalled();
    expect(result.current.videoHasPlayed).toBe(false);

    act(() => currentFrame());
    expect(onDecodedFrameSize).toHaveBeenCalledWith({ width: 1280, height: 720 });
    expect(result.current.videoHasPlayed).toBe(true);
  });

  it('publishes decoded frames only after current playback and dimensions are valid', async () => {
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: (now: number, metadata: unknown) => void) => number;
    };
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    const frameCallbacks: Array<(now: number, metadata: unknown) => void> = [];
    video.requestVideoFrameCallback = vi.fn((callback: (now: number, metadata: unknown) => void) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    video.play = vi.fn(() => new Promise<void>(() => {}));
    const receiver = stream('decoded-subscription');
    video.srcObject = receiver;
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const { result } = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    let decodedFrame: { video: HTMLVideoElement; lane: 'focus' | 'overview'; presentedFrames?: number } | null = null;
    act(() => {
      result.current.subscribeDecodedFrame((frame) => {
        decodedFrame = frame;
      });
    });
    await waitFor(() => expect(frameCallbacks.length).toBeGreaterThan(0));

    Object.defineProperty(video, 'readyState', { configurable: true, value: 1 });
    act(() => frameCallbacks[0]?.(0, { presentedFrames: 1 }));
    expect(decodedFrame).toBeNull();
    await waitFor(() => expect(frameCallbacks.length).toBeGreaterThan(1));

    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
    act(() => frameCallbacks[1]?.(1, { presentedFrames: 2 }));
    expect(decodedFrame).toEqual({ video, lane: 'focus', presentedFrames: 2 });
  });

  it('owns both focus and overview RVFC lanes and publishes lane-tagged decoded frames', async () => {
    const focusVideo = document.createElement('video');
    const overviewVideo = document.createElement('video');
    Object.defineProperties(focusVideo, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    Object.defineProperties(overviewVideo, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1920 },
      videoHeight: { configurable: true, value: 1080 },
    });
    const focusCallbacks: Array<(now: number, metadata: unknown) => void> = [];
    const overviewCallbacks: Array<(now: number, metadata: unknown) => void> = [];
    const focusRequest = vi.fn((callback: (now: number, metadata: unknown) => void) => {
      focusCallbacks.push(callback);
      return focusCallbacks.length;
    });
    const overviewRequest = vi.fn((callback: (now: number, metadata: unknown) => void) => {
      overviewCallbacks.push(callback);
      return overviewCallbacks.length;
    });
    focusVideo.requestVideoFrameCallback = focusRequest;
    focusVideo.cancelVideoFrameCallback = vi.fn();
    overviewVideo.requestVideoFrameCallback = overviewRequest;
    overviewVideo.cancelVideoFrameCallback = vi.fn();
    focusVideo.play = vi.fn(() => new Promise<void>(() => {}));
    overviewVideo.play = vi.fn(() => new Promise<void>(() => {}));
    const receiver = stream('focus-lane', 'focus-track');
    const overview = stream('overview-lane', 'overview-track');
    const videoElementRef = { current: focusVideo };
    const overviewVideoElementRef = { current: overviewVideo };
    const { result } = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: overview,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    const frames: Array<{ video: HTMLVideoElement; lane: 'focus' | 'overview'; presentedFrames?: number }> = [];
    act(() => {
      result.current.subscribeDecodedFrame((frame) => frames.push(frame));
    });
    await waitFor(() => {
      expect(focusCallbacks.length).toBeGreaterThan(0);
      expect(overviewCallbacks.length).toBeGreaterThan(0);
    });
    expect(focusRequest).toHaveBeenCalledTimes(1);
    expect(overviewRequest).toHaveBeenCalledTimes(1);

    act(() => {
      focusCallbacks[0]?.(0, { presentedFrames: 10 });
      overviewCallbacks[0]?.(0, { presentedFrames: 20 });
    });
    expect(frames).toEqual([
      { video: focusVideo, lane: 'focus', presentedFrames: 10 },
      { video: overviewVideo, lane: 'overview', presentedFrames: 20 },
    ]);
  });

  it('rearms the retained overview lane after playback invalidation', async () => {
    const focusVideo = document.createElement('video');
    const overviewVideo = document.createElement('video');
    Object.defineProperties(focusVideo, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    Object.defineProperties(overviewVideo, {
      readyState: { configurable: true, value: 2 },
      videoWidth: { configurable: true, value: 1920 },
      videoHeight: { configurable: true, value: 1080 },
    });
    let nextCallbackId = 0;
    const focusRequest = vi.fn(() => ++nextCallbackId);
    const overviewRequest = vi.fn(() => ++nextCallbackId);
    focusVideo.requestVideoFrameCallback = focusRequest;
    focusVideo.cancelVideoFrameCallback = vi.fn();
    overviewVideo.requestVideoFrameCallback = overviewRequest;
    overviewVideo.cancelVideoFrameCallback = vi.fn();
    focusVideo.play = vi.fn(() => new Promise<void>(() => {}));
    overviewVideo.play = vi.fn(() => new Promise<void>(() => {}));
    const receiver = stream('retained-focus', 'retained-focus-track');
    const overview = stream('retained-overview', 'retained-overview-track');
    const videoElementRef = { current: focusVideo };
    const overviewVideoElementRef = { current: overviewVideo };
    const { result } = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: overview,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    await waitFor(() => {
      expect(focusRequest).toHaveBeenCalledTimes(1);
      expect(overviewRequest).toHaveBeenCalledTimes(1);
    });

    act(() => {
      result.current.invalidatePlayback();
      result.current.restoreRetainedPlayback(false);
    });

    await waitFor(() => {
      expect(focusRequest).toHaveBeenCalledTimes(2);
      expect(overviewRequest).toHaveBeenCalledTimes(2);
    });
  });

  it('reports unavailable RVFC for the required overview projection lane', async () => {
    const focusVideo = document.createElement('video');
    const overviewVideo = document.createElement('video');
    const focusCallbacks: Array<(now: number, metadata: unknown) => void> = [];
    Object.defineProperties(focusVideo, {
      requestVideoFrameCallback: {
        configurable: true,
        value: vi.fn((callback: (now: number, metadata: unknown) => void) => {
          focusCallbacks.push(callback);
          return focusCallbacks.length;
        }),
      },
      cancelVideoFrameCallback: { configurable: true, value: vi.fn() },
      play: { configurable: true, value: vi.fn(() => new Promise<void>(() => {})) },
    });
    Object.defineProperties(overviewVideo, {
      requestVideoFrameCallback: { configurable: true, value: undefined },
      cancelVideoFrameCallback: { configurable: true, value: undefined },
      play: { configurable: true, value: vi.fn(() => new Promise<void>(() => {})) },
    });
    const onProjectionError = vi.fn();
    const receiver = stream('rvfc-focus', 'rvfc-focus-track');
    const overview = stream('rvfc-overview', 'rvfc-overview-track');
    const videoElementRef = { current: focusVideo };
    const overviewVideoElementRef = { current: overviewVideo };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: overview,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
    }));

    await waitFor(() => expect(onProjectionError).toHaveBeenCalledWith(
      'remote window decoded-frame callback is unavailable',
    ));
    expect(overviewVideo.play).not.toHaveBeenCalled();
  });

  it('reports overview autoplay rejection through the projection error path', async () => {
    const focusVideo = document.createElement('video');
    const overviewVideo = document.createElement('video');
    const focusCallbacks: Array<(now: number, metadata: unknown) => void> = [];
    Object.defineProperties(focusVideo, {
      requestVideoFrameCallback: {
        configurable: true,
        value: vi.fn((callback: (now: number, metadata: unknown) => void) => {
          focusCallbacks.push(callback);
          return focusCallbacks.length;
        }),
      },
      cancelVideoFrameCallback: { configurable: true, value: vi.fn() },
      play: { configurable: true, value: vi.fn(() => new Promise<void>(() => {})) },
    });
    Object.defineProperties(overviewVideo, {
      requestVideoFrameCallback: {
        configurable: true,
        value: vi.fn(() => 1),
      },
      cancelVideoFrameCallback: { configurable: true, value: vi.fn() },
      play: {
        configurable: true,
        value: vi.fn(() => Promise.reject(new Error('overview autoplay blocked'))),
      },
    });
    const onProjectionError = vi.fn();
    const receiver = stream('overview-reject-focus', 'overview-reject-focus-track');
    const overview = stream('overview-reject', 'overview-reject-track');
    const videoElementRef = { current: focusVideo };
    const overviewVideoElementRef = { current: overviewVideo };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: overview,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
    }));

    await waitFor(() => expect(onProjectionError).toHaveBeenCalledWith(
      'remote window overview playback was rejected: overview autoplay blocked',
    ));
  });

  it('reports unavailable RVFC for a required focus projection lane', async () => {
    const video = document.createElement('video');
    Object.defineProperties(video, {
      requestVideoFrameCallback: { configurable: true, value: undefined },
      cancelVideoFrameCallback: { configurable: true, value: undefined },
      play: { configurable: true, value: vi.fn(() => new Promise<void>(() => {})) },
    });
    const onProjectionError = vi.fn();
    const receiver = stream('rvfc-required-focus', 'rvfc-required-focus-track');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      receiverPlaybackBinding: {
        streamId: 'rvfc-required-focus-stream',
        mediaPlanVersion: 1,
        lane: 'focus',
        mediaEpoch: 0,
        mediaStream: receiver,
        trackId: 'rvfc-required-focus-track',
      },
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
    }));

    await waitFor(() => expect(onProjectionError).toHaveBeenCalledWith(
      'remote window decoded-frame callback is unavailable',
    ));
    expect(video.play).not.toHaveBeenCalled();
  });

  it('keeps visibility false when playback is explicitly invalidated', () => {
    const videoElementRef = { current: null };
    const overviewVideoElementRef = { current: null };
    const { result } = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: null,
      overviewMediaStream: null,
      streamStatus: null,
      streamId: null,
      videoElementRef,
      overviewVideoElementRef,
    }));
    act(() => {
      result.current.updateVisibility(true);
      result.current.invalidatePlayback();
      result.current.updateVisibility(false);
    });
    expect(result.current.videoHasPlayed).toBe(false);
  });

  it('clears video srcObject when stream detaches or hook unmounts', () => {
    const video = document.createElement('video');
    const overviewVideo = document.createElement('video');
    video.play = vi.fn(async () => {});
    overviewVideo.play = vi.fn(async () => {});
    video.requestVideoFrameCallback = vi.fn(() => 1);
    video.cancelVideoFrameCallback = vi.fn();
    overviewVideo.requestVideoFrameCallback = vi.fn(() => 2);
    overviewVideo.cancelVideoFrameCallback = vi.fn();
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: overviewVideo };
    const receiver = stream('release-focus');
    const overview = stream('release-overview');

    const initialProps: { main: MediaStream | null; ov: MediaStream | null } = {
      main: receiver,
      ov: overview,
    };
    const { rerender, unmount } = renderHook(
      ({ main, ov }: { main: MediaStream | null; ov: MediaStream | null }) => useRemoteWindowPlayback({
        receiverMediaStream: main,
        overviewMediaStream: ov,
        streamStatus: 'streaming',
        streamId: 'release-stream',
        videoElementRef,
        overviewVideoElementRef,
      }),
      { initialProps },
    );

    expect(video.srcObject).toBe(receiver);
    expect(overviewVideo.srcObject).toBe(overview);

    rerender({ main: null, ov: null });
    expect(video.srcObject).toBeNull();
    expect(overviewVideo.srcObject).toBeNull();

    rerender({ main: receiver, ov: overview });
    expect(video.srcObject).toBe(receiver);
    expect(overviewVideo.srcObject).toBe(overview);

    unmount();
    expect(video.srcObject).toBeNull();
    expect(overviewVideo.srcObject).toBeNull();
  });

  it('does not raise stall or muted errors while videoPaused is true for off-screen streams', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('paused-offscreen');
    const track = receiver.getTracks()[0] as MediaStreamTrack & { muted: boolean };
    track.muted = true;
    const onProjectionError = vi.fn();
    const readActivity = vi.fn(async () => ({
      streamId: receiver.id,
      lane: 'focus' as const,
      mediaEpoch: 1,
      trackId: track.id,
      sampledAtMs: 0,
      bytesReceived: 0,
      framesDecoded: 0,
      framesSent: 0,
      peerDisconnected: false,
      peerChannelClosed: false,
    }));
    const readMediaActivityRef = { current: readActivity };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoPaused: true,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(onProjectionError).not.toHaveBeenCalled();
    expect(readActivity).not.toHaveBeenCalled();
    view.unmount();
    vi.useRealTimers();
  });

  it('rearms on tick 1 and restarts on tick 2 when decoded surface becomes blank after native foreground resume', async () => {
    vi.useFakeTimers();
    await import('../../lib/native-lifecycle-channel');
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: (now: number, metadata: unknown) => void) => number;
    };
    let readyState = 2;
    let videoWidth = 1280;
    let videoHeight = 720;
    Object.defineProperties(video, {
      readyState: { configurable: true, get: () => readyState },
      videoWidth: { configurable: true, get: () => videoWidth },
      videoHeight: { configurable: true, get: () => videoHeight },
    });
    const frameCallbacks: Array<(now: number, metadata: unknown) => void> = [];
    video.requestVideoFrameCallback = vi.fn((cb) => {
      frameCallbacks.push(cb);
      return frameCallbacks.length;
    });
    video.cancelVideoFrameCallback = vi.fn();
    const playSpy = vi.fn(() => Promise.resolve());
    video.play = playSpy;

    const receiver = stream('resumed-blank-surface');
    const track = receiver.getTracks()[0] as MediaStreamTrack;
    const onProjectionError = vi.fn();
    const readActivity = vi.fn(async () => ({
      streamId: receiver.id,
      lane: 'focus' as const,
      mediaEpoch: 1,
      trackId: track.id,
      sampledAtMs: Date.now(),
      bytesReceived: 1000,
      framesDecoded: 10,
      framesSent: 10,
      peerDisconnected: false,
      peerChannelClosed: false,
    }));
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const readMediaActivityRef = { current: readActivity };
    const receiverPlaybackBinding = {
      streamId: receiver.id,
      lane: 'focus' as const,
      mediaPlanVersion: 2 as const,
      mediaEpoch: 1,
      mediaStream: receiver,
      trackId: track.id,
    };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      receiverPlaybackBinding,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    // Deliver initial decoded frame so decodedFirstFrameAt !== null.
    act(() => {
      frameCallbacks[0]?.(100, { presentedFrames: 1 });
    });
    // Simulate ArkWeb surface eviction on background -> foreground resume.
    readyState = 0;
    videoWidth = 0;
    videoHeight = 0;
    const playCallsBeforeResume = playSpy.mock.calls.length;

    act(() => {
      window.ZTermNativeLifecycle?.notifyForegroundResume();
    });
    // Tick 1: immediate health sample (150ms) -> rearmBoundPlayback.
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(playSpy.mock.calls.length).toBeGreaterThan(playCallsBeforeResume);
    expect(onProjectionError).not.toHaveBeenCalled();

    // Tick 2: next 1000ms interval -> restart via onProjectionError.
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onProjectionError).toHaveBeenCalledWith(
      'remote window video surface lost after foreground resume',
    );
    view.unmount();
    vi.useRealTimers();
  });

  it('coalesces simultaneous visibility, pageshow, focus, and native foreground resume rearms inside the 250ms cooldown window', async () => {
    vi.useFakeTimers();
    await import('../../lib/native-lifecycle-channel');
    const video = document.createElement('video') as HTMLVideoElement & {
      requestVideoFrameCallback: (callback: (now: number, metadata: unknown) => void) => number;
    };
    Object.defineProperties(video, {
      readyState: { configurable: true, get: () => 2 },
      videoWidth: { configurable: true, get: () => 1280 },
      videoHeight: { configurable: true, get: () => 720 },
    });
    video.requestVideoFrameCallback = vi.fn(() => 1);
    video.cancelVideoFrameCallback = vi.fn();
    const playSpy = vi.fn(() => Promise.resolve());
    video.play = playSpy;
    const receiver = stream('cooldown-stream');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));
    const initialPlays = playSpy.mock.calls.length;

    act(() => {
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('focus'));
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      vi.advanceTimersByTime(10);
    });
    expect(playSpy.mock.calls.length).toBe(initialPlays + 1);

    // Another burst within 250ms is coalesced away.
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      vi.advanceTimersByTime(100);
    });
    expect(playSpy.mock.calls.length).toBe(initialPlays + 1);

    // After 250ms elapses, a subsequent resume rearms normally (independent of the 150ms health probe).
    act(() => {
      vi.advanceTimersByTime(250);
    });
    const playsBeforePostCooldownResume = playSpy.mock.calls.length;
    act(() => {
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      vi.advanceTimersByTime(10);
    });
    expect(playSpy.mock.calls.length).toBe(playsBeforePostCooldownResume + 1);

    view.unmount();
    vi.useRealTimers();
  });

  it('decides playback rearm scheduling via WASM table and flips behavior on table swap', () => {
    expect(
      decidePlaybackRearmSchedule({
        blockedByHiddenDocument: false,
        timerPending: false,
        blockedByCooldown: true,
      }),
    ).toBe('skip');
    expect(
      decidePlaybackRearmSchedule({
        blockedByHiddenDocument: false,
        timerPending: false,
        blockedByCooldown: false,
      }),
    ).toBe('schedule');

    const swapped = PLAYBACK_REARM_SCHEDULE_TABLE.map((row) =>
      row.blockedByCooldown === true ? { ...row, action: 'schedule' as const } : row,
    );
    expect(
      decidePlaybackRearmSchedule(
        {
          blockedByHiddenDocument: false,
          timerPending: false,
          blockedByCooldown: true,
        },
        swapped,
      ),
    ).toBe('schedule');
  });

  it('probes keyframe, rearms, and restarts on tick 4 when bytesReceived advances with flat framesDecoded', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('rx-without-decode-fg');
    const onProjectionError = vi.fn();
    const requestKeyframe = vi.fn(() => true);
    let bytes = 1_000;
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'rx-without-decode-fg-track',
        bytesReceived: (bytes += 4_096),
        framesDecoded: 10,
        requestKeyframe,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    // Baseline sample (bytes=5096, framesDecoded=10)
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestKeyframe).not.toHaveBeenCalled();
    expect(onProjectionError).not.toHaveBeenCalled();

    // Tick 1 stall probes keyframe and rearms playback.
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(requestKeyframe).toHaveBeenCalledTimes(1);
    expect(onProjectionError).not.toHaveBeenCalled();

    // Ticks 2 & 3 continue observing without restarting.
    for (let i = 0; i < 2; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).not.toHaveBeenCalled();

    // Tick 4 restarts stream.
    await act(async () => {
      vi.advanceTimersByTime(1_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onProjectionError).toHaveBeenCalledTimes(1);
    expect(onProjectionError).toHaveBeenCalledWith('remote window video decode stalled while receiving data');
    view.unmount();
    vi.useRealTimers();
  });

  it('restarts on tick 4 after foreground resume when bytesReceived advances with flat framesDecoded and force-reattaches srcObject on probe', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('rx-without-decode-resumed');
    const onProjectionError = vi.fn();
    const requestKeyframe = vi.fn(() => true);
    let srcObjectClears = 0;
    let currentSrc: MediaStream | null = null;
    Object.defineProperty(video, 'srcObject', {
      configurable: true,
      get: () => currentSrc,
      set: (value: MediaStream | null) => {
        if (value === null && currentSrc === receiver) srcObjectClears += 1;
        currentSrc = value;
      },
    });
    let bytes = 1_000;
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'rx-without-decode-resumed-track',
        bytesReceived: (bytes += 4_096),
        framesDecoded: 10,
        requestKeyframe,
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    act(() => window.ZTermNativeLifecycle?.notifyForegroundResume());
    // Tick 0 (150ms baseline) + Tick 1 (550ms probe) + Tick 2 (950ms) + Tick 3 (1350ms) must not restart yet.
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      await Promise.resolve();
    });
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(400);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(requestKeyframe).toHaveBeenCalledTimes(1);
    expect(srcObjectClears).toBeGreaterThanOrEqual(1);
    expect(onProjectionError).not.toHaveBeenCalled();

    // Tick 4 (1750ms) restarts.
    await act(async () => {
      vi.advanceTimersByTime(400);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onProjectionError).toHaveBeenCalledTimes(1);
    expect(onProjectionError).toHaveBeenCalledWith('remote window video decode stalled after foreground resume');
    view.unmount();
    vi.useRealTimers();
  });

  it('never drops native foreground resume within 250ms of window focus or visibility hide', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('rx-native-resume-cooldown');
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
    }));

    const playsAfterMount = vi.mocked(video.play).mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(50);
    });
    const playsAfterFocus = vi.mocked(video.play).mock.calls.length;
    expect(playsAfterFocus).toBeGreaterThan(playsAfterMount);

    // Rapid hide -> native resume within 100ms must still rearm playback.
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(50);
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      vi.advanceTimersByTime(10);
    });
    expect(vi.mocked(video.play).mock.calls.length).toBeGreaterThan(playsAfterFocus);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    view.unmount();
    vi.useRealTimers();
  });

  it('does not trigger receive-without-decode for static quiet desktop or legacy peers without framesDecoded', async () => {
    vi.useFakeTimers();
    const video = document.createElement('video');
    video.play = vi.fn(() => Promise.resolve());
    const receiver = stream('rx-quiet-and-legacy');
    const onProjectionError = vi.fn();
    let bytes = 1_000;
    let includeFramesDecoded = true;
    const readMediaActivityRef = {
      current: vi.fn(async () => ({
        streamId: receiver.id,
        lane: 'focus' as const,
        mediaEpoch: 0,
        trackId: 'rx-quiet-and-legacy-track',
        bytesReceived: includeFramesDecoded ? 1_000 : (bytes += 4_096),
        ...(includeFramesDecoded ? { framesDecoded: 10 } : {}),
        sampledAtMs: Date.now(),
      })),
    };
    const videoElementRef = { current: video };
    const overviewVideoElementRef = { current: null };
    const view = renderHook(() => useRemoteWindowPlayback({
      receiverMediaStream: receiver,
      overviewMediaStream: null,
      streamStatus: 'streaming',
      streamId: receiver.id,
      videoElementRef,
      overviewVideoElementRef,
      onProjectionError,
      readMediaActivityRef,
    }));

    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).not.toHaveBeenCalled();

    includeFramesDecoded = false;
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(onProjectionError).not.toHaveBeenCalled();
    view.unmount();
    vi.useRealTimers();
  });
});
