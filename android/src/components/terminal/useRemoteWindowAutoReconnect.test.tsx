// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRemoteWindowAutoReconnect } from './useRemoteWindowAutoReconnect';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it.each(['starting', 'awaiting-first-data', 'awaiting-first-frame', 'streaming'])('retains %s through online and transport changes', (streamStatus) => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus, streamId: 'live', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const options = {
    state, activeSessionId: 'session', onRetryTarget: retry,
  };
  const { rerender } = renderHook((active: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, sessionTransportReady: active }), { initialProps: true });
  rerender(false);
  act(() => vi.advanceTimersByTime(5000));
  rerender(true);
  expect(retry).not.toHaveBeenCalled();
  act(() => { window.dispatchEvent(new Event('online')); vi.advanceTimersByTime(60_000); });
  expect(retry).not.toHaveBeenCalled();
});

it('recovers the failed locked target once on the native foreground resume signal when receiver playback never started', () => {
  const retry = vi.fn();
  const target = { streamTargetId: 'editor' } as RemoteWindowStreamTargetManifest;
  const targets: RemoteWindowStreamTargetManifest[] = [];
  const state = {
    phase: 'targetLocked', target, targets,
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state,
    activeSessionId: 'session',
    sessionTransportReady: true,
    receiverAttached: false,
    videoHasPlayed: false,
    onRetryTarget: retry,
  }));

  act(() => window.dispatchEvent(new Event('zterm-native-foreground-resume')));
  act(() => window.dispatchEvent(new Event('zterm-native-foreground-resume')));

  expect(retry).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledWith(target, targets, expect.any(Object));
});

it('does not retry a healthy receiver when native foreground resume repeats', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'streaming', streamId: 'live-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: true, videoHasPlayed: true, onRetryTarget: retry,
  }));

  act(() => window.dispatchEvent(new Event('zterm-native-foreground-resume')));

  expect(retry).not.toHaveBeenCalled();
});

it('does not resume the target when its owning session transport is unavailable', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', sessionTransportReady: false,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  }));

  act(() => window.dispatchEvent(new Event('zterm-native-foreground-resume')));

  expect(retry).not.toHaveBeenCalled();
});

it('stops automatic retry after the configured bounded attempts', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  }));

  for (const delay of [100, 500, 1500, 3000, 5000, 120_000]) {
    act(() => vi.advanceTimersByTime(delay));
  }

  expect(retry).toHaveBeenCalledTimes(5);
});
