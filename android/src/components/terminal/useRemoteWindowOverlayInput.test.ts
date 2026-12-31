// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { useRemoteWindowOverlayInput } from './useRemoteWindowOverlayInput';

const target = {
  streamTargetId: 'win-1',
  videoTarget: {
    kind: 'app-window',
    pid: 123,
    windowId: '1',
    appBundleId: 'com.google.antigravity',
    title: 'Antigravity',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 1160, height: 1464 },
  },
  inputTarget: { kind: 'app-window', pid: 123, windowId: '1' },
  inputRoute: 'os-event',
  capture: { coordinateSpace: 'window-px' },
} as unknown as RemoteWindowStreamTargetManifest;

describe('useRemoteWindowOverlayInput tap anchor', () => {
  it('records lastTappedNormalizedYRef on click only and ignores pointer up from drag/scroll', () => {
    const lastTappedNormalizedYRef = { current: null as number | { normalizedY: number; atMs: number } | null };
    const sendInput = vi.fn();
    const { result } = renderHook(() =>
      useRemoteWindowOverlayInput({
        sessionId: 's1',
        streamId: 'st1',
        target,
        sendInput,
        lastTappedNormalizedYRef,
      }),
    );

    act(() => {
      result.current.dispatchRemoteWindowInputEvents([
        { kind: 'pointer', phase: 'up', normalizedX: 0.5, normalizedY: 0.15 } as never,
      ]);
    });
    expect(lastTappedNormalizedYRef.current).toBeNull();

    act(() => {
      result.current.dispatchRemoteWindowInputEvents([
        { kind: 'click', button: 'left', normalizedX: 0.5, normalizedY: 0.82 } as never,
      ]);
    });
    expect(lastTappedNormalizedYRef.current).toMatchObject({ normalizedY: 0.82 });
    expect(typeof (lastTappedNormalizedYRef.current as { atMs: number }).atMs).toBe('number');
  });
});
