// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyRemoteWindowStreamEvent, createInitialRemoteWindowStreamMemory } from '@zterm/shared';
import { stopRemoteWindowOverlayStreams } from './useRemoteWindowCloseFlow';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';

afterEach(cleanup);

describe('normal overlay stop outcomes', () => {
  it.each(['released', 'unverified', 'failed', undefined] as const)('settles a fulfilled stop from its %s cleanup receipt', async (status) => {
    const memory = applyRemoteWindowStreamEvent(createInitialRemoteWindowStreamMemory(0), {
      type: 'START_STREAM', targetId: 'target', streamId: 'focus',
    }, { nowMs: 0, hasTarget: true }).memory;
    const stop = vi.fn(async () => status === undefined ? undefined : ({ localStopped: true, cleanup: { status, remainingResources: [], errors: [] } }));
    const { result } = renderHook(() => {
      const [state, setState] = useState<RemoteWindowOverlayState>({ phase: 'closed', requestEpoch: 0, streamFsm: memory });
      return { state, stop: () => stopRemoteWindowOverlayStreams(state, setState, 'session', new Set(['focus']), stop) };
    });
    await act(async () => { result.current.stop(); });
    expect(result.current.state.streamFsm).toMatchObject({
      state: 'IDLE', streamId: null,
      lastTransitionReason: status === 'released' ? '远端已确认释放资源' : '清理确认超时，强制收口回 IDLE',
    });
    expect(stop.mock.calls).toEqual([['session', 'focus']]);
  });

  it('waits for every stream outcome even when one stop throws synchronously', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((done) => { resolve = done; });
    const error = new Error('stop failed');
    const stop = vi.fn((_session: string, stream: string) => {
      if (stream === 'focus') throw error;
      return pending;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const memory = applyRemoteWindowStreamEvent(createInitialRemoteWindowStreamMemory(0), {
        type: 'START_STREAM', targetId: 'target', streamId: 'focus',
      }, { nowMs: 0, hasTarget: true }).memory;
      const { result } = renderHook(() => {
        const [state, setState] = useState<RemoteWindowOverlayState>({ phase: 'closed', requestEpoch: 0, streamFsm: memory });
        return { state, stop: () => stopRemoteWindowOverlayStreams(state, setState, 'session', new Set(['focus', 'canvas']), stop) };
      });
      await act(async () => { result.current.stop(); });
      expect(stop.mock.calls).toEqual([['session', 'focus'], ['session', 'canvas']]);
      expect(result.current.state.streamFsm).toMatchObject({ state: 'CLEANUP_PENDING', streamId: 'focus' });
      await act(async () => { resolve(); });
      expect(result.current.state.streamFsm).toMatchObject({ state: 'IDLE', streamId: null });
      expect(log).toHaveBeenCalledWith('[RemoteWindowOverlay] remote stream stop failed:', error);
    } finally {
      log.mockRestore();
    }
  });
});
