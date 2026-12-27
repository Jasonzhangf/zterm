// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRemoteWindowAutoReconnect } from './useRemoteWindowAutoReconnect';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('does not start twice when a suspended retry timer runs before the resume callback', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  }));
  act(() => {
    vi.advanceTimersByTime(100);
    window.ZTermNativeLifecycle?.notifyForegroundResume();
  });
  expect(retry).toHaveBeenCalledTimes(1);
});

it('coalesces transport, ArkWeb and online recovery of the same failed stream before React commits', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const { rerender } = renderHook((ready: boolean) => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', appForegroundActive: ready, sessionTransportReady: ready,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  }), { initialProps: false });
  act(() => vi.advanceTimersByTime(86_400_000));
  expect(retry).not.toHaveBeenCalled();
  rerender(true);
  act(() => {
    window.ZTermNativeLifecycle?.notifyForegroundResume();
    window.dispatchEvent(new Event('online'));
  });
  expect(retry).toHaveBeenCalledTimes(1);
});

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
  const options = {
    state,
    activeSessionId: 'session',
    sessionTransportReady: true,
    receiverAttached: false,
    videoHasPlayed: false,
    onRetryTarget: retry,
  };
  const { rerender } = renderHook((appForegroundActive: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, appForegroundActive }), { initialProps: false });

  rerender(true);
  rerender(true);

  expect(retry).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledWith(target, targets, expect.any(Object));
});

it('handles ArkWeb resume without a DOM visibility edge and folds a duplicate notification', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  }));
  act(() => {
    window.ZTermNativeLifecycle?.notifyForegroundResume();
    window.ZTermNativeLifecycle?.notifyForegroundResume();
  });
  expect(retry).toHaveBeenCalledTimes(1);
});

it('does not retry a healthy receiver when native foreground resume repeats', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'streaming', streamId: 'live-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const options = {
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: true, videoHasPlayed: true, onRetryTarget: retry,
  };
  const { rerender } = renderHook((appForegroundActive: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, appForegroundActive }), { initialProps: false });

  rerender(true);

  expect(retry).not.toHaveBeenCalled();
});

it('does not resume the target when its owning session transport is unavailable', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const options = {
    state, activeSessionId: 'session', sessionTransportReady: false,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  };
  const { rerender } = renderHook((appForegroundActive: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, appForegroundActive }), { initialProps: false });

  rerender(true);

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

  for (const delay of [100, 500, 1500, 3000, 5000, 8000, 10_000, 10_000, 120_000]) {
    act(() => vi.advanceTimersByTime(delay));
  }

  expect(retry).toHaveBeenCalledTimes(8);
});

it('projects exhausted automatic retries as a manual recovery state', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const { result } = renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  }));

  for (const delay of [100, 500, 1500, 3000, 5000, 8000, 10_000, 10_000]) {
    act(() => vi.advanceTimersByTime(delay));
  }

  expect(retry).toHaveBeenCalledTimes(8);
  expect(result.current.silentRetryActive).toBe(false);
  expect(result.current.reconnectStatusText).toBe('自动重连已停止，可手动重试');
});

it('allows a new foreground recovery after automatic attempts are exhausted', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const target = { streamTargetId: 'editor' } as RemoteWindowStreamTargetManifest;
  const targets: RemoteWindowStreamTargetManifest[] = [];
  const state = {
    phase: 'targetLocked', target, targets,
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const options = {
    state,
    activeSessionId: 'session',
    sessionTransportReady: true,
    receiverAttached: false,
    videoHasPlayed: false,
    onRetryTarget: retry,
  };
  const { rerender } = renderHook((appForegroundActive: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, appForegroundActive }), { initialProps: false });

  for (const delay of [100, 500, 1500, 3000, 5000]) {
    act(() => vi.advanceTimersByTime(delay));
  }
  expect(retry).toHaveBeenCalledTimes(5);

  rerender(true);

  expect(retry).toHaveBeenCalledTimes(6);
});

it('keeps the retry budget across an asynchronous starting to error cycle', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const target = { streamTargetId: 'editor' } as RemoteWindowStreamTargetManifest;
  const targets: RemoteWindowStreamTargetManifest[] = [];
  const makeState = (streamStatus: string) => ({
    phase: 'targetLocked', target, targets, streamStatus, streamId: 'failed-stream', streamHandoff: null,
  }) as unknown as RemoteWindowOverlayState;
  const { rerender } = renderHook(({ streamStatus }: { streamStatus: string }) => useRemoteWindowAutoReconnect({
    state: makeState(streamStatus), activeSessionId: 'session', receiverAttached: false,
    videoHasPlayed: false, onRetryTarget: retry,
  }), { initialProps: { streamStatus: 'error' } });

  act(() => vi.advanceTimersByTime(80));
  rerender({ streamStatus: 'starting' });
  rerender({ streamStatus: 'error' });
  act(() => vi.advanceTimersByTime(199));
  expect(retry).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(1));
  expect(retry).toHaveBeenCalledTimes(2);
});

it('recovers once per Android foreground transition without recursively notifying lifecycle', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const options = {
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  };
  const { rerender } = renderHook((appForegroundActive: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, appForegroundActive }), { initialProps: false });

  rerender(true);
  rerender(true);
  expect(retry).toHaveBeenCalledTimes(1);
  rerender(false);
  rerender(true);
  expect(retry).toHaveBeenCalledTimes(2);
});

it('preserves occupied-stream suppression on native foreground resume', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamErrorMessage: 'remote_window_stream_occupied',
    streamId: 'occupied-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const options = {
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: false, videoHasPlayed: false, onRetryTarget: retry,
  };
  const { rerender } = renderHook((appForegroundActive: boolean) =>
    useRemoteWindowAutoReconnect({ ...options, appForegroundActive }), { initialProps: false });

  rerender(true);

  expect(retry).not.toHaveBeenCalled();
});

it('keeps the scheduled error retry when the parent supplies a new inline retry callback', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const target = { streamTargetId: 'editor' } as RemoteWindowStreamTargetManifest;
  const targets: RemoteWindowStreamTargetManifest[] = [];
  const state = {
    phase: 'targetLocked', target, targets,
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const { rerender } = renderHook(({ revision }: { revision: number }) => useRemoteWindowAutoReconnect({
    state,
    activeSessionId: 'session',
    sessionTransportReady: true,
    onRetryTarget: (nextTarget, nextTargets, options) => retry(nextTarget, nextTargets, options, revision),
  }), { initialProps: { revision: 0 } });

  act(() => vi.advanceTimersByTime(50));
  rerender({ revision: 1 });
  act(() => vi.advanceTimersByTime(50));

  expect(retry).toHaveBeenCalledTimes(1);
});

it('probes active stream liveness 350ms after network change and rebuilds if stalled', async () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const probeLiveness = vi.fn(async () => false);
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'streaming', streamId: 'live-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state,
    activeSessionId: 'session',
    onProbeActiveStreamLiveness: probeLiveness,
    onRetryTarget: retry,
  }));

  act(() => {
    window.dispatchEvent(new Event('online'));
  });
  expect(probeLiveness).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(350);
    await Promise.resolve();
  });
  expect(probeLiveness).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledWith(
    { streamTargetId: 'editor' },
    [],
    expect.objectContaining({ iceTransportPolicy: 'all', ephemeralSmoothFallback: false }),
  );
});

it('keeps streaming in FALLBACK_RELAY across 30s when media is not stalled', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'streaming', streamId: 'relay-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state,
    activeSessionId: 'session',
    activeRoutePathLabel: 'Relay (TURN)',
    onRetryTarget: retry,
  }));

  act(() => {
    vi.advanceTimersByTime(30_000);
  });
  expect(retry).not.toHaveBeenCalled();
});

it('recovers a previously played failed stream immediately on foreground resume', () => {
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-after-play', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const { rerender } = renderHook((appForegroundActive: boolean) => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', appForegroundActive, sessionTransportReady: true,
    receiverAttached: true, videoHasPlayed: true, onRetryTarget: retry,
  }), { initialProps: false });

  rerender(true);
  expect(retry).toHaveBeenCalledTimes(1);
});

it('probes active stream liveness 150ms after foreground resume and recovers stalled streams', async () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const probeLiveness = vi.fn(async () => false);
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'streaming', streamId: 'live-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  const { rerender } = renderHook((appForegroundActive: boolean) => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', appForegroundActive,
    onProbeActiveStreamLiveness: probeLiveness, onRetryTarget: retry,
  }), { initialProps: false });

  rerender(true);
  expect(probeLiveness).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(149);
    await Promise.resolve();
  });
  expect(probeLiveness).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(1);
    await Promise.resolve();
  });
  expect(probeLiveness).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledWith(
    { streamTargetId: 'editor' },
    [],
    expect.objectContaining({ iceTransportPolicy: 'all', ephemeralSmoothFallback: false }),
  );
});

it('does not restart a live stream when 800ms foreground resume liveness probe passes', async () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const probeLiveness = vi.fn(async () => true);
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'streaming', streamId: 'live-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session',
    onProbeActiveStreamLiveness: probeLiveness, onRetryTarget: retry,
  }));

  act(() => {
    window.ZTermNativeLifecycle?.notifyForegroundResume();
  });
  await act(async () => {
    vi.advanceTimersByTime(800);
    await Promise.resolve();
  });
  expect(probeLiveness).toHaveBeenCalledTimes(1);
  expect(retry).not.toHaveBeenCalled();
});

it('shows distinct status copy when waiting for host control transport versus browser offline', () => {
  const originalOnLine = navigator.onLine;
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  try {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    const hostWait = renderHook(() => useRemoteWindowAutoReconnect({
      state, activeSessionId: 'session', sessionTransportReady: false,
      receiverAttached: false, videoHasPlayed: false, onRetryTarget: vi.fn(),
    }));
    expect(hostWait.result.current.reconnectStatusText).toBe('正在恢复主机连接...');
    hostWait.unmount();

    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const offline = renderHook(() => useRemoteWindowAutoReconnect({
      state, activeSessionId: 'session', sessionTransportReady: false,
      receiverAttached: false, videoHasPlayed: false, onRetryTarget: vi.fn(),
    }));
    expect(offline.result.current.reconnectStatusText).toBe('网络已断开，等待网络恢复后自动重连...');
  } finally {
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
  }
});

it('escalates recovery on attempt 3 via onEscalateRecovery instead of firing a duplicate stale retry', () => {
  vi.useFakeTimers();
  const retry = vi.fn();
  const escalate = vi.fn(() => true);
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  renderHook(() => useRemoteWindowAutoReconnect({
    state, activeSessionId: 'session', sessionTransportReady: true,
    receiverAttached: false, videoHasPlayed: false,
    onEscalateRecovery: escalate, onRetryTarget: retry,
  }));

  act(() => vi.advanceTimersByTime(80));
  act(() => vi.advanceTimersByTime(200));
  expect(retry).toHaveBeenCalledTimes(2);
  expect(escalate).not.toHaveBeenCalled();

  act(() => vi.advanceTimersByTime(400));
  expect(escalate).toHaveBeenCalledTimes(1);
  expect(escalate).toHaveBeenCalledWith(2);
  expect(retry).toHaveBeenCalledTimes(2);
});

it('proceeds with auto-reconnect when navigator.onLine is false if session transport is ready', () => {
  vi.useFakeTimers();
  const originalOnLine = navigator.onLine;
  const retry = vi.fn();
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  try {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const { result } = renderHook(() => useRemoteWindowAutoReconnect({
      state, activeSessionId: 'session', sessionTransportReady: true,
      activeRoutePathLabel: 'LAN 192.168.0.3', onRetryTarget: retry,
    }));
    expect(result.current.reconnectStatusText).toBe('正在自动重连 (1)...');
    act(() => vi.advanceTimersByTime(100));
    expect(retry).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
  }
});

it('does not show offline disconnect copy when navigator.onLine is false and direct route is available', () => {
  const originalOnLine = navigator.onLine;
  const state = {
    phase: 'targetLocked', target: { streamTargetId: 'editor' }, targets: [],
    streamStatus: 'error', streamId: 'failed-stream', streamHandoff: null,
  } as unknown as RemoteWindowOverlayState;
  try {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const byLabel = renderHook(() => useRemoteWindowAutoReconnect({
      state, activeSessionId: 'session', sessionTransportReady: false,
      activeRoutePathLabel: 'Tailscale · 100.86.84.63 -> 100.66.1.82', onRetryTarget: vi.fn(),
    }));
    expect(byLabel.result.current.reconnectStatusText).toBe('正在恢复主机连接...');
    byLabel.unmount();

    const byProp = renderHook(() => useRemoteWindowAutoReconnect({
      state, activeSessionId: 'session', sessionTransportReady: false,
      hasDirectIpRoute: true, onRetryTarget: vi.fn(),
    }));
    expect(byProp.result.current.reconnectStatusText).toBe('正在恢复主机连接...');
  } finally {
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
  }
});
