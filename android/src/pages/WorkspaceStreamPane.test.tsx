// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { WORKSPACE_STREAM_SELECTION, WorkspaceStreamPane } from './WorkspaceStreamPane';

afterEach(() => { cleanup(); vi.useRealTimers(); });

function atlasTestHost(fault?: string) {
  const host = { id: 'host', daemonHostId: 'studio' };
  const targets = [1, 2, 3, 4].map(id => ({
    streamTargetId: 'app-' + id, workspaceAtlas: fault !== 'legacy' || id !== 2,
    workspaceAtlasSlots: fault !== 'no-slots' || id !== 2,
    workspaceTransactions: fault !== 'old-host',
    videoTarget: { kind: 'app-window', pid: id === 2 && fault === 'same-app' ? 1 : id,
      windowId: fault === 'desktop' && id === 2 ? 'display:3' : String(fault === 'duplicate' && id === 2 ? 11 : id + 10) },
    inputTarget: { kind: 'app-window' }, streamMode: 'interactive',
    compositeWindows: id === 2 && fault === 'composite' ? [{ windowId: 'other' }] : undefined,
  }));
  const requestTargets = vi.fn(async () => ({ targets }));
  const start = vi.fn((_session, _target, _stream, options) => options.workspacePreparation?.({ commit: vi.fn(), cancel: vi.fn() }));
  const failure = vi.fn();
  const ready = vi.fn();
  const prepared = vi.fn();
  const invalidate = vi.fn();
  const frames: Array<() => void> = [];
  const pane = (focus: string, members: string[], slots = members.map(id => Number(id.slice(-1)))) => <WorkspaceStreamPane {...{
    slot: 'book/atlas', content: { kind: 'stream', connectionRef: 'host', targetRef: focus },
    atlasTargets: members, atlasSlots: slots, atlasFocus: focus, workspaceHosts: [host],
    workspaceCandidate: true, onWorkspaceFailure: failure, onWorkspaceReady: ready, onWorkspacePrepared: prepared,
    workspaceControls: [{ ...host, id: 'ctl', state: 'connected' }], overlay: { requestTargets },
    renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
      const intent = props.pendingStreamLaunchIntent!;
      invalidate.mockImplementation(() => props.onWorkspaceFailure?.('目标已消失'));
      frames.push(() => props.onStreamPlaying?.('ctl', intent.target));
      return <button data-testid="launch" data-nonce={intent.nonce} data-focus={props.workspaceAtlasFocus}
        onDoubleClick={() => props.onStreamPlaying?.('ctl', intent.target)}
        onClick={() => props.startStream!('ctl', intent.target, 'wire', { videoProfile: {} as never, takeover: true, evictStreamId: 'old' })}>
        {intent.target.streamTargetId}</button>;
    },
    onRequestRemoteWindowStreamStart: start, select: vi.fn(),
  } as unknown as ComponentProps<typeof WorkspaceStreamPane>} />;
  return { requestTargets, start, pane, targets, failure, ready, frames, prepared, invalidate };
}

it('registers before start and reports a later failure even after the first frame', async () => {
  const { pane, start, failure, ready, prepared, invalidate } = atlasTestHost();
  const control = { commit: vi.fn(), cancel: vi.fn() };
  start.mockImplementation((_session, _target, _stream, options) => options.workspacePreparation(control));
  render(pane('app-1', ['app-1', 'app-2']));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(prepared.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
  const owner = prepared.mock.calls[0][0];
  await expect(owner.commit()).rejects.toThrow();
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  invalidate();
  invalidate();
  fireEvent.doubleClick(button);
  expect(failure).toHaveBeenCalledOnce();
  expect(failure).toHaveBeenCalledWith('目标已消失');
  expect(ready).toHaveBeenCalledOnce();
  await expect(owner.commit()).rejects.toThrow();
  expect(control.commit).not.toHaveBeenCalled();
  await owner.cancel();
  expect(control.cancel).toHaveBeenCalledOnce();
});

it('cancels before transport creation without letting a delayed dispatch claim the candidate', async () => {
  const { pane, start, ready, prepared } = atlasTestHost();
  start.mockImplementationOnce(() => undefined);
  render(pane('app-1', ['app-1']));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  await prepared.mock.calls[0][0].cancel();
  expect(() => start.mock.calls[0][3].workspacePreparation({ commit: vi.fn(), cancel: vi.fn() })).toThrow();
  fireEvent.doubleClick(button);
  expect(ready).not.toHaveBeenCalled();
});

it('keeps single-window startup local on hosts without transaction support', async () => {
  const { pane, start, ready, prepared } = atlasTestHost('old-host');
  render(pane('app-1', ['app-1']));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(start.mock.calls[0][3]).not.toHaveProperty('workspacePreparation');
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  await expect(prepared.mock.calls[0][0].commit()).resolves.toBeUndefined();
});

it('keeps one group launch across focus changes, rebuilds membership and uses only the host catalog', async () => {
  const { pane, targets, start, requestTargets } = atlasTestHost();
  const ids = targets.map(t => t.streamTargetId);
  const view = render(pane('app-1', ids));
  const launch = await screen.findByTestId('launch');
  fireEvent.click(launch);
  expect(start).toHaveBeenCalledWith('ctl', targets[0], 'wire', expect.objectContaining({
    selectedTargets: targets, workspaceSlotId: 'book/atlas/candidate/wire', workspaceAtlasSlots: [1, 2, 3, 4],
  }));
  expect(start.mock.calls[0][3].evictStreamId).toBeUndefined();
  expect(start.mock.calls[0][3].takeover).toBeUndefined();
  const nonce = launch.dataset.nonce;
  view.rerender(pane('app-3', [...ids].reverse()));
  expect(screen.getByTestId('launch')).toBe(launch);
  expect(launch.dataset.nonce).toBe(nonce);
  expect(launch.dataset.focus).toBe('app-3');
  expect(requestTargets).toHaveBeenCalledOnce();
  view.rerender(pane('app-3', ['app-3', 'app-4']));
  fireEvent.click(await screen.findByTestId('launch'));
  expect(start.mock.calls.at(-1)?.[3].selectedTargets).toEqual(targets.slice(2));
  expect(requestTargets).toHaveBeenCalledTimes(2);
});

it('rejects the whole candidate when a saved window has closed', async () => {
  const { pane, start, failure } = atlasTestHost();
  const ids = ['closed', 'app-2'];
  const view = render(pane('closed', ids, [2,4]));
  await screen.findByRole('alert');
  expect(start).not.toHaveBeenCalled();
  view.rerender(pane('app-2', ids, [2,4]));
  await waitFor(() => expect(failure).toHaveBeenCalledWith(expect.stringContaining('2')));
  expect(screen.queryByTestId('launch')).toBeNull();
});

it('keeps sparse slot IDs and only confirms a candidate once the overlay plays', async () => {
  const { pane, start, ready } = atlasTestHost();
  const ids = ['app-1', 'app-3'];
  const view = render(pane('app-1', ids, [4, 2]));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(start.mock.calls[0][3].workspaceAtlasSlots).toEqual([4, 2]);
  expect(ready).not.toHaveBeenCalled();
  fireEvent.doubleClick(button);
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  view.rerender(pane('app-1', ids, [2, 4]));
  expect(await screen.findByTestId('launch')).not.toBe(button);
});

it.each([[0, 1], [1, 1], [2, 5], [3, 1.5]])('rejects invalid slots %i and %i', async (a, b) => {
  const { pane, failure, start } = atlasTestHost();
  render(pane('app-1', ['app-1', 'app-2'], [a, b]));
  await screen.findByRole('alert');
  await waitFor(() => expect(failure).toHaveBeenCalledOnce());
  expect(start).not.toHaveBeenCalled();
});

it('preserves every placement of two to four targets across fixed slots', async () => {
  const { pane, start, targets } = atlasTestHost();
  async function place(positions: number[]) {
    if (positions.length >= 2) {
      const ids = targets.slice(0, positions.length).map(target => target.streamTargetId);
      const view = render(pane(ids[0], ids, positions));
      fireEvent.click(await screen.findByTestId('launch'));
      expect(start.mock.calls.at(-1)?.[3].workspaceAtlasSlots).toEqual(positions);
      view.unmount();
    }
    for (const slot of [1, 2, 3, 4]) {
      if (!positions.includes(slot)) await place([...positions, slot]);
    }
  }
  await place([]);
  expect(start).toHaveBeenCalledTimes(60);
});

it('ignores a cancelled catalog read and a late first frame from a replaced candidate', async () => {
  const { pane, ready, failure, targets, requestTargets, frames } = atlasTestHost();
  let release!: (value: { targets: typeof targets }) => void;
  requestTargets.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const view = render(pane('app-1', ['app-1', 'app-2']));
  view.rerender(pane('app-3', ['app-3', 'app-4']));
  const button = await screen.findByTestId('launch');
  await act(async () => release({ targets: [] }));
  expect(failure).not.toHaveBeenCalled();
  expect(screen.getByTestId('launch')).toBe(button);
  expect(button.textContent).toBe('app-3');
  view.unmount();
  frames[0]();
  expect(ready).not.toHaveBeenCalled();
});

it.each([2, 4])('keeps distinct windows of the same app in one %i-window stream', async count => {
  const { pane, targets, start, requestTargets } = atlasTestHost('same-app');
  const windows = targets.slice(0, count);
  const ids = windows.map(t => t.streamTargetId);
  const view = render(pane(ids[0], ids));
  const launch = await screen.findByTestId('launch');
  fireEvent.click(launch);
  expect(start.mock.calls[0][3].selectedTargets).toEqual(windows);
  for (const id of [...ids.slice(1), ids[0]]) {
    view.rerender(pane(id, ids));
    expect(screen.getByTestId('launch')).toBe(launch);
    expect(launch.dataset.focus).toBe(id);
  }
  expect(requestTargets).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});

it.each(['legacy', 'no-slots', 'desktop', 'composite', 'duplicate'])('rejects %s groups without a single-target request', async fault => {
  const { pane, start, targets, failure } = atlasTestHost(fault);
  const ids = targets.map(t => t.streamTargetId);
  render(pane('app-1', ids));
  await screen.findByRole('alert');
  await waitFor(() => expect(failure).toHaveBeenCalledWith(expect.stringContaining('2')));
  expect(start).not.toHaveBeenCalled();
});

it('rejects a group on a host without workspace transaction support', async () => {
  const { pane, start } = atlasTestHost('old-host');
  render(pane('app-1', ['app-1', 'app-2']));
  expect((await screen.findByRole('alert')).textContent).toContain('主机不支持');
  expect(start).not.toHaveBeenCalled();
});

it.each(['change', 'conflict'])('honors a table %s before dispatching any stream start', async mode => {
  const { pane, start, ready } = atlasTestHost();
  const rows = WORKSPACE_STREAM_SELECTION;
  const first = rows[0];
  const reject = { ...first, op: 'reject' as const };
  if (mode === 'change') rows[0] = reject;
  else rows.push(reject);
  try {
    render(pane('app-1', ['app-1', 'app-2']));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(mode === 'change' ? first.issue : 'TABLE_RULE_AMBIGUOUS');
    expect(start).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  } finally {
    if (mode === 'change') rows[0] = first;
    else rows.pop();
  }
});

it('keeps the pending control authoritative beyond 12 seconds and accepts late recovery', async () => {
  vi.useFakeTimers();
  const host = { id: 'host', daemonHostId: 'studio' };
  const onPrepareStreamHost = vi.fn(() => 'ctl');
  const requestTargets = vi.fn(async () => ({ targets: [] }));
  const pane = (state: string, lastError?: string) => <WorkspaceStreamPane {...{
    slot: 'book/pane', content: { kind: 'stream', connectionRef: 'host', targetRef: 'window' },
    workspaceHosts: [host], workspaceControls: state ? [{ ...host, id: 'ctl', state, lastError }] : [],
    overlay: { requestTargets }, onPrepareStreamHost,
    renderRemoteWindow: vi.fn(), onRequestRemoteWindowStreamStart: vi.fn(), select: vi.fn(),
  } as unknown as ComponentProps<typeof WorkspaceStreamPane>} />;
  const view = render(pane(''));
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => vi.advanceTimersByTime(13000));
  expect(screen.getByRole('alert').textContent).toBe('连接主机超时');
  view.rerender(pane('connecting'));
  act(() => vi.advanceTimersByTime(20000));
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(pane('disconnected', '网络不可用'));
  expect(screen.getByRole('alert').textContent).toBe('网络不可用');
  await act(async () => view.rerender(pane('connected')));
  expect(requestTargets).toHaveBeenCalledWith('ctl');
  expect(screen.getByRole('alert').textContent).toContain('上次的窗口已关闭');
  expect(onPrepareStreamHost).toHaveBeenCalledTimes(1);
});
