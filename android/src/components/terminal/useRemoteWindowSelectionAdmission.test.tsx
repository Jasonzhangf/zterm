// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRemoteWindowSelectionAdmission } from './useRemoteWindowSelectionAdmission';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest, RemoteWindowStreamTargetsResponsePayload } from '../../lib/types';

afterEach(cleanup);

it('uses the latest admission owner after an asynchronous target refresh', async () => {
  const target = { streamTargetId: 'target', videoTarget: { kind: 'app-window', appBundleId: 'app', pid: 1, windowId: 'window' } } as RemoteWindowStreamTargetManifest;
  let resolve!: (payload: RemoteWindowStreamTargetsResponsePayload) => void;
  const first = vi.fn();
  const latest = vi.fn();
  const options = {
    activeSessionId: 'session', state: { phase: 'pickerOpen', requestEpoch: 1, targets: [target], errors: [] } as RemoteWindowOverlayState,
    setState: vi.fn(), requestFreshTargets: vi.fn(() => new Promise<RemoteWindowStreamTargetsResponsePayload>((done) => { resolve = done; })),
    streamEnabled: true, streamRequestEpochRef: { current: 0 }, onAdmitted: first,
  };
  const { result, rerender } = renderHook(({ onAdmitted }) => useRemoteWindowSelectionAdmission({ ...options, onAdmitted }), { initialProps: { onAdmitted: first } });
  act(() => result.current(target));
  rerender({ onAdmitted: latest });
  await act(async () => resolve({ requestId: 'fresh', targets: [target] }));
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledWith(target, [target], 1);
});

it.each(['new-selection', 'execution-invalidated'] as const)('discards catalog results after %s without admitting stale work', async (supersededBy) => {
  const target = { streamTargetId: 'target', videoTarget: { kind: 'app-window', appBundleId: 'app', pid: 1, windowId: 'window' } } as RemoteWindowStreamTargetManifest;
  const pending: ((payload: RemoteWindowStreamTargetsResponsePayload) => void)[] = [];
  const onAdmitted = vi.fn();
  const setState = vi.fn();
  const streamRequestEpochRef = { current: 7 };
  const { result } = renderHook(() => useRemoteWindowSelectionAdmission({
    activeSessionId: 'session', state: { phase: 'pickerOpen', requestEpoch: 1, targets: [target], errors: [] },
    setState, requestFreshTargets: () => new Promise((resolve) => { pending.push(resolve); }),
    streamEnabled: true, streamRequestEpochRef, onAdmitted,
  }));
  act(() => result.current(target));
  if (supersededBy === 'new-selection') act(() => result.current(target));
  else streamRequestEpochRef.current += 1;
  await act(async () => pending[0]({ requestId: 'stale', targets: [target] }));
  expect(onAdmitted).not.toHaveBeenCalled();
  expect(setState).not.toHaveBeenCalled();
  if (supersededBy === 'new-selection') {
    await act(async () => pending[1]({ requestId: 'latest', targets: [target] }));
    expect(onAdmitted).toHaveBeenCalledTimes(1);
    expect(onAdmitted).toHaveBeenCalledWith(target, [target], 8);
    expect(streamRequestEpochRef.current).toBe(7);
  }
});
