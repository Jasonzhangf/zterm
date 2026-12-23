// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useLiveStreamRuntimePort } from './LiveStreamRuntimeAdapter';

const session = vi.hoisted(() => ({ useSession: vi.fn() }));
vi.mock('./contexts/SessionContext', () => session);

it('hands a live modular selection to the workspace once and cannot launch a stale catalog on a different host', async () => {
  const anchor = { id: 'one', hostId: 'host', state: 'connected' };
  const target = { streamTargetId: 'app:42', videoTarget: { title: 'Editor', windowBoundsTopLeftPx: { width: 800, height: 600 } } };
  const oldStart = vi.fn(async () => ({ started: {} }));
  const state = { sessions: [anchor], activeSessionId: anchor.id };
  session.useSession.mockReturnValue({
    state, setActiveBodySubscriptionSuppressed: vi.fn(), requestRemoteWindowStreamStart: oldStart,
    requestRemoteWindowTargets: vi.fn().mockResolvedValueOnce({ targets: [target] }).mockResolvedValue({ targets: [] }),
  });
  const open = vi.fn();
  const { result, rerender, unmount } = renderHook(() => useLiveStreamRuntimePort(open));
  const port = result.current.streamRuntimePort;
  await waitFor(() => expect(port.getSnapshot().availableTargets).toHaveLength(1));
  await act(async () => port.startWindowStream('second', target.streamTargetId, 'quality'));
  expect(open).toHaveBeenCalledWith(anchor, target, 'quality');
  expect(oldStart).not.toHaveBeenCalled();
  state.sessions = [{ ...anchor, id: 'two', hostId: 'other' }];
  state.activeSessionId = 'two';
  rerender();
  await expect(port.startWindowStream('second', target.streamTargetId, 'quality')).rejects.toThrow('窗口');
  expect(open).toHaveBeenCalledTimes(1);
  unmount();
});
