// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRemoteWindowAutoReconnect } from './useRemoteWindowAutoReconnect';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';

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
